// V6 LivingMetalNuker: mines Living Metal lapis ore chains in The Rift using BlockPicker + NukerController + PathfinderService.

import { BaseProfile } from '../../config/BaseProfile';
import { MCVec3, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { BlockPicker, MODULE_AIM_POINT_OPTIONS, MODULE_BLOCK_PICK_OPTIONS } from '../../services/BlockPicker';
import { NukerController } from '../../services/NukerController';

const LAPIS_BLOCK_TYPE = new BlockType('minecraft:lapis_ore');
const TARGET_COLOR = new RenderColor(0, 220, 255, 255);

class LivingMetalNukerModule extends ModuleBase {
    constructor() {
        super({
            name: 'Living Metal Nuker',
            subcategory: 'Rift',
            description: 'Mines the Living Metal around you in the Rift.',
            tooltip: 'Can turn and walk to the next one.',
            theme: '#38bdf8',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.pickAlgorithm = 'Global Default';
        this.aimPointMode = 'Global Default';
        this.reach = 4.5;
        this.searchRadius = 10;
        this.useRotations = false;
        this.useMovement = false;
        this.renderTarget = true;

        this._target = null;
        this._lastBroken = null;
        this._nukerToken = null;
        this._pfToken = null;
        this._pathing = false;
        this._nextPathMs = 0;

        this.addDropdown('Block Picker', MODULE_BLOCK_PICK_OPTIONS, 0, (_i, lbl) => (this.pickAlgorithm = String(lbl || 'Global Default')), 'Algorithm used to select the next Living Metal ore.');
        this.addDropdown('Aim Point Mode', MODULE_AIM_POINT_OPTIONS, 0, (_i, lbl) => (this.aimPointMode = String(lbl || 'Global Default')), 'Target aim point when Rotations are enabled.');
        this.addSlider('Mine Reach', 3.0, 5.5, 4.5, (v) => (this.reach = Math.max(3, Math.min(5.5, Number(v) || 4.5))), 'Maximum break reach in blocks.', { decimals: 1 });
        this.addSlider('Search Radius', 6, 20, 10, (v) => (this.searchRadius = Math.max(6, Math.min(20, Math.floor(Number(v) || 10)))), 'Radius to scan when Movement is enabled.');
        this.addToggle('Rotations', (v) => (this.useRotations = !!v), 'Look at the lapis ore while breaking it.', false);
        this.addToggle('Movement', (v) => (this.useMovement = !!v), 'Walk toward out-of-reach Living Metal ores.', false);
        this.addToggle('Render Target Box', (v) => (this.renderTarget = !!v), 'Highlights the active Living Metal ore.', true);

        this.on('tick', () => this._onTick());
        this.render3D(() => this._render());
    }

    onEnable() {
        this._target = null;
        this._lastBroken = null;
        this._pathing = false;
        this._nextPathMs = 0;
        this._nukerToken = NukerController.acquire(this.name, 40, () => this.abort('nuker_preempted'));
        if (!this._nukerToken) {
            this.abort('nuker_busy');
            return;
        }
        this.message('&aEnabled');
    }

    onDisable() {
        this._target = null;
        this._lastBroken = null;
        this._pathing = false;
        if (this._nukerToken) {
            NukerController.release(this._nukerToken);
            this._nukerToken = null;
        }
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        this.message('&cDisabled');
    }

    _scanLapis(radius) {
        const px = Math.floor(Number(Player.getX()));
        const py = Math.floor(Number(Player.getY()));
        const pz = Math.floor(Number(Player.getZ()));
        const blocks = World.getBlocksInBox(px - radius, py - 2, pz - radius, px + radius, py + 3, pz + radius, [LAPIS_BLOCK_TYPE]);
        if (!blocks) return [];

        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        const out = [];
        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            out.push({ x: Math.floor(b.x), y: Math.floor(b.y), z: Math.floor(b.z) });
        }
        return out;
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui() || !this._nukerToken) return;

        const closeList = this._scanLapis(Math.ceil(this.reach));
        const inReach =
            closeList.length > 0
                ? BlockPicker.pickBlock(closeList, {
                      algorithm: this.pickAlgorithm,
                      aimPointMode: this.aimPointMode,
                      reach: this.reach,
                      lastBlock: this._lastBroken,
                  })
                : null;

        if (inReach) {
            this._target = inReach;
            if (this._pathing && this._pfToken) {
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
            }
            if (this.useRotations) {
                const rotTok = this._leases.rotation || this.acquireRotation(35);
                if (rotTok) {
                    const aim = inReach.aimPoint || BlockPicker.resolveAimPoint(inReach, this.aimPointMode);
                    RotationController.updateVector(rotTok, aim, {
                        speed: BaseProfile.getRotationSpeed(),
                        smooth: true,
                        continuous: false,
                    });
                }
            }
            if (!NukerController.isBusy()) {
                this._lastBroken = inReach;
                NukerController.queueBreak(this._nukerToken, { x: inReach.x, y: inReach.y, z: inReach.z });
            }
            return;
        }

        if (!this.useMovement || this._pathing || Date.now() < this._nextPathMs) return;
        const farList = this._scanLapis(this.searchRadius);
        const far =
            farList.length > 0
                ? BlockPicker.pickBlock(farList, {
                      algorithm: 'Nearest Distance',
                      reach: this.searchRadius + 4,
                  })
                : null;
        if (!far) {
            this._target = null;
            return;
        }
        this._target = far;
        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 35);
        if (!this._pfToken) return;

        this.releaseRotation(); // the pathfinder needs the camera
        const runId = (this._pathRunId = (this._pathRunId || 0) + 1);
        this._pathing = true;
        const session = this.getSessionToken();
        PathfinderService.findPath(this._pfToken, { x: far.x, y: far.y, z: far.z }, { arrivalRadius: 2.5 })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._pathRunId || !this.isSessionValid(session)) return;
                this._pathing = false;
                this._nextPathMs = Date.now() + 400;
            });
    }

    _render() {
        if (!this.renderTarget || !this._target || !isWorldReady()) return;
        Render3D.drawWireFrameBox(new MCVec3(this._target.x, this._target.y, this._target.z), TARGET_COLOR, 2, false);
    }
}

export const LivingMetalNuker = new LivingMetalNukerModule();
