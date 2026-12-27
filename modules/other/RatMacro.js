// V6 RatMacro: hunts Hub Rats using RatESP entity detection + PathfinderService + MovementController.

import { BaseProfile } from '../../config/BaseProfile';
import { isWorldReady } from '../../core/Compat';
import { humanMs } from '../../core/Humanize';
import { ModuleBase } from '../../core/Lifecycle';
import { MovementController, RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { getLoadedRats } from '../visuals/RatESP';

class RatMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Rat Macro',
            subcategory: 'Other',
            description: 'Hunts the rats in the Hub.',
            tooltip: 'Walks to them and attacks.',
            theme: '#facc15',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.attackRange = 3.6;
        this.searchRadius = 64;
        this.attackCooldownMs = 160;
        this.repathCooldownMs = 600;
        this.sprintWhilePathing = true;
        this._pfToken = null;
        this._pathing = false;
        this._lastAttackMs = 0;
        this._lastPathMs = 0;

        this.addSlider('Attack Range', 2.5, 6.0, 3.6, (v) => (this.attackRange = Math.max(2.5, Math.min(6.0, Number(v) || 3.6))), 'Distance at which to swing at Rats.', { decimals: 1 });
        this.addSlider('Search Radius', 16, 128, 64, (v) => (this.searchRadius = Math.max(16, Math.floor(Number(v) || 64))), 'Maximum distance to pursue loaded Rats.');
        this.addSlider('Attack Cooldown (ms)', 100, 500, 160, (v) => (this.attackCooldownMs = Math.max(100, Number(v) || 160)), 'Milliseconds between melee hits on Rats.');
        this.addSlider('Repath Cooldown (ms)', 250, 1500, 600, (v) => (this.repathCooldownMs = Math.max(250, Number(v) || 600)), 'Delay between path recalculations while chasing a moving Rat.');
        this.addToggle('Sprint While Chasing', (v) => (this.sprintWhilePathing = !!v), 'Sprints while pathfinding toward Rats.', true);

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this._pathing = false;
        this._lastAttackMs = 0;
        this._lastPathMs = 0;
        this.requestUngrab();
        this.setState('SCANNING');
        this.message('&aEnabled');
    }

    onDisable() {
        this._pathing = false;
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        this.message('&cDisabled');
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui()) return;
        const rats = getLoadedRats();
        if (rats.length === 0) {
            this.setState('SCANNING');
            return;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < rats.length; i++) {
            const r = rats[i];
            const d = Math.hypot(Number(r.getX()) - px, Number(r.getY()) - py, Number(r.getZ()) - pz);
            if (d <= this.searchRadius && d < bestDist) {
                bestDist = d;
                best = r;
            }
        }
        if (!best) return;

        const rx = Number(best.getX());
        const ry = Number(best.getY());
        const rz = Number(best.getZ());

        if (bestDist <= this.attackRange) {
            this.setState('ATTACKING');
            if (this._pathing && this._pfToken) {
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
            }
            const rotTok = this._leases.rotation || this.acquireRotation(35);
            if (rotTok) {
                RotationController.updateVector(rotTok, { x: rx, y: ry + 0.3, z: rz }, { speed: BaseProfile.getRotationSpeed(), smooth: true, continuous: true });
            }
            if (Date.now() >= this._lastAttackMs) {
                this._lastAttackMs = Date.now() + humanMs(this.attackCooldownMs); // time of the next swing
                const movTok = this._leases.movement || this.acquireMovement(35);
                MovementController.leftClick(movTok);
            }
            return;
        }

        if (this._pathing || Date.now() - this._lastPathMs < this.repathCooldownMs) return;
        this.releaseRotation();
        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 35);
        if (!this._pfToken) return;

        this.setState('PATHING');
        const runId = (this._pathRunId = (this._pathRunId || 0) + 1);
        this._pathing = true;
        this._lastPathMs = Date.now();
        const session = this.getSessionToken();
        PathfinderService.findPath(this._pfToken, { x: rx, y: ry, z: rz }, { arrivalRadius: 2.0, sprint: this.sprintWhilePathing })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._pathRunId || !this.isSessionValid(session)) return;
                this._pathing = false;
                this._lastPathMs = Date.now();
            });
    }
}

export const RatMacro = new RatMacroModule();
