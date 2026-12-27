// V6 PestKiller: flies/walks to Garden pests via PathfinderService, equips Vacuum via HotbarController, and clears them.

import { BaseProfile } from '../../config/BaseProfile';
import { getItemDisplayName, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { WorldInfo } from '../../services/WorldInfo';
import { getLoadedPests } from '../visuals/PestESP';

class PestKillerModule extends ModuleBase {
    constructor() {
        super({
            name: 'Pest Killer',
            subcategory: 'Farming',
            description: 'Goes to the pests in your Garden and vacuums them up.',
            tooltip: 'Flies if you can, walks if not.',
            theme: '#ef4444',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.flyMode = true;
        this.vacuumRange = 5.5;
        this.maxSearchDist = 96;
        this.autoEquipVacuum = true;
        this.aimSpeedMult = 1.1;
        this.repathCooldownMs = 700;
        this._pfToken = null;
        this._pathing = false;
        this._lastPathMs = 0;

        this.addToggle('Fly To Pests', (v) => (this.flyMode = !!v), 'Use fly pathfinding when hunting pests.', true);
        this.addSlider('Vacuum Range', 3.0, 9.0, 5.5, (v) => (this.vacuumRange = Math.max(3, Number(v) || 5.5)), 'Distance at which to hold vacuum right-click.', { decimals: 1 });
        this.addSlider('Max Search Radius', 16, 160, 96, (v) => (this.maxSearchDist = Math.max(16, Math.floor(Number(v) || 96))), 'Maximum distance to target loaded Garden pests.');
        this.addToggle('Auto Equip Vacuum', (v) => (this.autoEquipVacuum = !!v), 'Automatically switches hotbar to your Vacuum when in range.', true);
        this.addSlider('Aim Speed Mult', 0.6, 2.5, 1.1, (v) => (this.aimSpeedMult = Math.max(0.6, Math.min(2.5, Number(v) || 1.1))), 'Rotation speed multiplier while tracking pests.', { decimals: 2 });
        this.addSlider('Repath Cooldown (ms)', 250, 2000, 700, (v) => (this.repathCooldownMs = Math.max(250, Number(v) || 700)), 'Minimum wait between pathfinder requests to moving pests.');

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this._pathing = false;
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

    _equipVacuum() {
        if (getItemDisplayName(Player.getHeldItem()).toLowerCase().includes('vacuum')) return true;
        const inv = Player.getInventory();
        if (!inv) return false;
        for (let slot = 0; slot < 9; slot++) {
            if (getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase().includes('vacuum')) {
                const tok = this._leases.hotbar || this.acquireHotbar(40);
                if (tok) HotbarController.selectSlot(tok, slot);
                return true;
            }
        }
        return false;
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui()) return;
        if (WorldInfo.getArea() !== 'Garden') {
            this.releaseMovement();
            this.releaseRotation();
            return;
        }

        const pests = getLoadedPests();
        if (pests.length === 0) {
            this.releaseMovement();
            this.releaseRotation();
            this.setState('CLEAR');
            return;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < pests.length; i++) {
            const p = pests[i];
            const d = Math.hypot(Number(p.getX()) - px, Number(p.getY()) - py, Number(p.getZ()) - pz);
            if (d <= this.maxSearchDist && d < bestDist) {
                bestDist = d;
                best = p;
            }
        }
        if (!best) return;

        const tx = Number(best.getX());
        const ty = Number(best.getY());
        const tz = Number(best.getZ());

        if (bestDist <= this.vacuumRange) {
            this.setState('VACUUMING');
            if (this._pathing && this._pfToken) {
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
            }
            if (this.autoEquipVacuum && !this._equipVacuum()) return; // don't right-click some other item
            const rotTok = this._leases.rotation || this.acquireRotation(40);
            if (rotTok) {
                RotationController.updateVector(rotTok, { x: tx, y: ty + 0.4, z: tz }, { speed: BaseProfile.getRotationSpeed() * this.aimSpeedMult, smooth: true, continuous: true });
            }
            const movTok = this._leases.movement || this.acquireMovement(40);
            if (movTok) {
                MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, rightclick: true });
            }
            return;
        }

        this.releaseMovement();
        this.releaseRotation();
        if (this._pathing || Date.now() - this._lastPathMs < this.repathCooldownMs) return;

        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 40);
        if (!this._pfToken) return;

        this.setState('PATHING');
        const runId = (this._pathRunId = (this._pathRunId || 0) + 1);
        this._pathing = true;
        this._lastPathMs = Date.now();
        const session = this.getSessionToken();
        PathfinderService.findPath(this._pfToken, { x: tx, y: ty, z: tz }, { fly: this.flyMode, arrivalRadius: Math.max(2, this.vacuumRange - 1) })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._pathRunId || !this.isSessionValid(session)) return;
                this._pathing = false;
                this._lastPathMs = Date.now();
            });
    }
}

export const PestKiller = new PestKillerModule();
