// V6 ForagingBot: seeks & breaks nearby logs using BlockPicker + PathfinderService + NukerController + RotationController.

import { BaseProfile } from '../../config/BaseProfile';
import { MCVec3, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { BlockPicker, MODULE_AIM_POINT_OPTIONS, MODULE_BLOCK_PICK_OPTIONS } from '../../services/BlockPicker';
import { NukerController } from '../../services/NukerController';

const LOG_PRESETS = {
    'All Logs': ['minecraft:oak_log', 'minecraft:birch_log', 'minecraft:spruce_log', 'minecraft:dark_oak_log', 'minecraft:acacia_log', 'minecraft:jungle_log'],
    Oak: ['minecraft:oak_log'],
    Birch: ['minecraft:birch_log'],
    Spruce: ['minecraft:spruce_log'],
    'Dark Oak': ['minecraft:dark_oak_log'],
    Acacia: ['minecraft:acacia_log'],
    Jungle: ['minecraft:jungle_log'],
};
const LOG_PRESET_NAMES = Object.keys(LOG_PRESETS);
const LOG_BLOCK_TYPES = {};
for (let i = 0; i < LOG_PRESET_NAMES.length; i++) {
    const k = LOG_PRESET_NAMES[i];
    const arr = [];
    for (let j = 0; j < LOG_PRESETS[k].length; j++) {
        try {
            arr.push(new BlockType(LOG_PRESETS[k][j]));
        } catch (error) {}
    }
    LOG_BLOCK_TYPES[k] = arr;
}
const TARGET_COLOR = new RenderColor(74, 222, 128, 180);

class ForagingBotModule extends ModuleBase {
    constructor() {
        super({
            name: 'Foraging Bot',
            subcategory: 'Foraging',
            description: 'Walks to trees nearby and breaks their logs.',
            tooltip: 'Choose the kind of wood, the reach and how it turns.',
            theme: '#22c55e',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.logFilter = 'All Logs';
        this.pickAlgorithm = 'Global Default';
        this.aimPointMode = 'Global Default';
        this.searchRadius = 16;
        this.reach = 4.5;
        this.arrivalRadius = 2.5;
        this.useRotations = true;
        this.sprintWhilePathing = true;
        this.renderTarget = true;

        this._target = null;
        this._lastBroken = null;
        this._nukerToken = null;
        this._pfToken = null;
        this._pathing = false;
        this._nextPathMs = 0;

        this.addDropdown('Wood Type', LOG_PRESET_NAMES, 0, (_i, lbl) => (this.logFilter = String(lbl || 'All Logs')), 'Restrict chopping to a specific wood type or all logs.');
        this.addDropdown('Block Picker', MODULE_BLOCK_PICK_OPTIONS, 0, (_i, lbl) => (this.pickAlgorithm = String(lbl || 'Global Default')), 'Algorithm used to select which log block to chop next.');
        this.addDropdown('Aim Point Mode', MODULE_AIM_POINT_OPTIONS, 0, (_i, lbl) => (this.aimPointMode = String(lbl || 'Global Default')), 'Where on each log block to aim.');
        this.addSlider('Search Radius', 6, 40, 16, (v) => (this.searchRadius = Math.max(6, Math.floor(Number(v) || 16))), 'Radius to scan for tree logs.');
        this.addSlider('Chop Reach', 3.0, 5.5, 4.5, (v) => (this.reach = Math.max(3, Math.min(5.5, Number(v) || 4.5))), 'Maximum distance to chop a log.', { decimals: 1 });
        this.addSlider('Path Arrival Radius', 1.5, 4.5, 2.5, (v) => (this.arrivalRadius = Math.max(1.5, Math.min(4.5, Number(v) || 2.5))), 'Stop walking once within this many blocks of the tree.', { decimals: 1 });
        this.addToggle('Look At Logs', (v) => (this.useRotations = !!v), 'Smoothly rotates toward each log before breaking it.', true);
        this.addToggle('Sprint Between Trees', (v) => (this.sprintWhilePathing = !!v), 'Sprints while pathfinding to the next tree.', true);
        this.addToggle('Render Target Box', (v) => (this.renderTarget = !!v), 'Highlights the targeted log block in 3D.', true);

        this.on('tick', () => this._onTick());
        this.render3D(() => this._render());
    }

    onEnable() {
        this._target = null;
        this._lastBroken = null;
        this._pathing = false;
        this._nextPathMs = 0;
        this._unreachable = new Map();
        this._nukerToken = NukerController.acquire(this.name, 40, () => this.abort('nuker_preempted'));
        if (!this._nukerToken) {
            this.abort('nuker_busy');
            return;
        }
        this.requestUngrab();
        this.setState('SCANNING');
        this.message('&aEnabled (' + this.logFilter + ' | ' + BlockPicker.resolveAlgorithm(this.pickAlgorithm) + ')');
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

    _scanLogs(radius) {
        const px = Math.floor(Number(Player.getX()));
        const py = Math.floor(Number(Player.getY()));
        const pz = Math.floor(Number(Player.getZ()));
        const types = LOG_BLOCK_TYPES[this.logFilter] || LOG_BLOCK_TYPES['All Logs'];
        const blocks = World.getBlocksInBox(px - radius, py - 2, pz - radius, px + radius, py + 5, pz + radius, types);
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

        const closeList = this._scanLogs(Math.ceil(this.reach));
        const close =
            closeList.length > 0
                ? BlockPicker.pickBlock(closeList, {
                      algorithm: this.pickAlgorithm,
                      aimPointMode: this.aimPointMode,
                      reach: this.reach,
                      lastBlock: this._lastBroken,
                  })
                : null;

        if (close) {
            this._target = close;
            this.setState('CHOPPING');
            if (this._pathing && this._pfToken) {
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
            }
            if (this.useRotations) {
                const rotTok = this._leases.rotation || this.acquireRotation(35);
                if (rotTok) {
                    const aim = close.aimPoint || BlockPicker.resolveAimPoint(close, this.aimPointMode);
                    RotationController.updateVector(rotTok, aim, {
                        speed: BaseProfile.getRotationSpeed(),
                        smooth: true,
                        continuous: false,
                    });
                }
            }
            if (!NukerController.isBusy()) {
                this._lastBroken = close;
                NukerController.queueBreak(this._nukerToken, { x: close.x, y: close.y, z: close.z });
            }
            return;
        }

        if (this._pathing || Date.now() < this._nextPathMs) return;
        const farList = this._scanLogs(this.searchRadius);
        const reachable = farList.filter((b) => (this._unreachable.get(b.x + ',' + b.y + ',' + b.z) || 0) <= Date.now());
        const far =
            reachable.length > 0
                ? BlockPicker.pickBlock(reachable, {
                      algorithm: 'Nearest Distance',
                      reach: this.searchRadius + 4,
                      minYOffset: -4,
                      maxYOffset: 6,
                  })
                : null;
        if (!far) {
            this._target = null;
            this.setState('SCANNING');
            this._nextPathMs = Date.now() + 400; // the wide scan is too big to run every tick
            return;
        }
        this._target = far;
        this.releaseRotation();
        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 35);
        if (!this._pfToken) return;

        this.setState('PATHING');
        const runId = (this._pathRunId = (this._pathRunId || 0) + 1);
        this._pathing = true;
        const session = this.getSessionToken();
        PathfinderService.findPath(this._pfToken, { x: far.x, y: far.y, z: far.z }, {
            arrivalRadius: this.arrivalRadius,
            sprint: this.sprintWhilePathing,
        })
            .then((result) => {
                // leave a log we could not reach alone for a while instead of retrying it forever
                if (result && result.success === false) this._unreachable.set(far.x + ',' + far.y + ',' + far.z, Date.now() + 30000);
            })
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

export const ForagingBot = new ForagingBotModule();
