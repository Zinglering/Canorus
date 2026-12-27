// V6 ScribeNuker: looks at nearby Rift Scribe coal blocks via BlockPicker + RotationController + postRenderWorld ESP.

import { BaseProfile } from '../../config/BaseProfile';
import { MCVec3, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { RotationController } from '../../core/Navigation';
import { BlockPicker, MODULE_BLOCK_PICK_OPTIONS } from '../../services/BlockPicker';

const COAL_BLOCK = new BlockType('minecraft:coal_block');
const ESP_COLOR = new RenderColor(0, 220, 255, 255);

class ScribeNukerModule extends ModuleBase {
    constructor() {
        super({
            name: 'Scribe Nuker',
            subcategory: 'Rift',
            description: 'Breaks the Scribe blocks around you in the Rift.',
            tooltip: 'Marks its target and turns to it.',
            theme: '#06b6d4',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.pickAlgorithm = 'Global Default';
        this.range = 12;
        this.retryDelayMs = 1000;
        this.instantLook = true;
        this.renderBoxes = true;
        this._retryAt = new Map();
        this._blocks = [];
        this._lastBlock = null;

        this.addDropdown('Block Picker', MODULE_BLOCK_PICK_OPTIONS, 0, (_i, lbl) => (this.pickAlgorithm = String(lbl || 'Global Default')), 'Algorithm used to pick the next Scribe coal block.');
        this.addSlider('Scan Range', 5, 20, 12, (v) => (this.range = Math.max(5, Math.min(20, Math.floor(Number(v) || 12)))), 'Maximum scan radius for Scribe coal blocks.');
        this.addSlider('Retry Cooldown (ms)', 300, 3000, 1000, (v) => (this.retryDelayMs = Math.max(300, Math.min(3000, Number(v) || 1000))), 'Cooldown before aiming at the same block again.');
        this.addToggle('Instant Snap', (v) => (this.instantLook = !!v), 'Snap immediately instead of using smooth RotationController curve.', true);
        this.addToggle('Render Coal ESP', (v) => (this.renderBoxes = !!v), 'Draws wireframe boxes on all detected coal blocks.', true);

        this.on('tick', () => this._onTick());
        this.render3D(() => {
            if (this.renderBoxes && isWorldReady() && this._blocks.length > 0) {
                Render3D.drawWireFrameBoxes(this._blocks, ESP_COLOR, 2, false);
            }
        });
    }

    onEnable() {
        this._retryAt.clear();
        this._blocks = [];
        this._lastBlock = null;
        if (!this.acquireRotation(40, () => this.abort('rotation_preempted'))) {
            this.abort('rotation_busy');
        }
    }

    onDisable() {
        this._retryAt.clear();
        this._blocks = [];
        this._lastBlock = null;
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui() || !this._leases.rotation) {
            this._blocks = [];
            return;
        }

        const now = Date.now();
        this._retryAt.forEach((until, key) => {
            if (until <= now) this._retryAt.delete(key);
        });

        const ex = Number(Player.getX());
        const ey = Number(Player.getY()) + 1.62;
        const ez = Number(Player.getZ());
        const px = Math.floor(ex);
        const py = Math.floor(Number(Player.getY()));
        const pz = Math.floor(ez);
        const r = this.range;
        const minY = Math.max(py - r, 67);
        const maxY = Math.min(py + r, 73);
        if (minY > maxY) {
            this._blocks = [];
            return;
        }

        const blocks = World.getBlocksInBox(px - r, minY, pz - r, px + r, maxY, pz + r, [COAL_BLOCK]);
        this._blocks = [];
        if (!blocks) return;

        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        const candidates = [];

        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            if (b.y === 69 && b.x >= 18 && b.x <= 27 && b.z >= -50 && b.z <= -48) continue;
            const dSq = (b.x + 0.5 - ex) * (b.x + 0.5 - ex) + (b.y + 0.5 - ey) * (b.y + 0.5 - ey) + (b.z + 0.5 - ez) * (b.z + 0.5 - ez);
            if (dSq >= r * r) continue;
            this._blocks.push(new MCVec3(b.x, b.y, b.z));

            const key = b.x + ',' + b.y + ',' + b.z;
            if (this._retryAt.has(key)) continue;
            candidates.push({ x: Math.floor(b.x), y: Math.floor(b.y), z: Math.floor(b.z) });
        }

        if (candidates.length === 0) return;
        const picked = BlockPicker.pickBlock(candidates, {
            algorithm: this.pickAlgorithm,
            reach: r,
            lastBlock: this._lastBlock,
            avoidFeetBlock: false,
            minYOffset: -12,
            maxYOffset: 12,
        });
        if (!picked) return;

        const aim = picked.aimPoint || { x: picked.x + 0.5, y: picked.y + 0.5, z: picked.z + 0.5 };
        RotationController.lookAtVector(this._leases.rotation, aim, {
            instant: this.instantLook,
            speed: BaseProfile.getRotationSpeed() * 1.5,
            smooth: !this.instantLook,
        });
        this._lastBlock = picked;
        this._retryAt.set(picked.x + ',' + picked.y + ',' + picked.z, now + this.retryDelayMs);
    }
}

export const ScribeNuker = new ScribeNukerModule();
