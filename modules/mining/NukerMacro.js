// V6 NukerMacro: configurable block nuker with switchable BlockPicker algorithms routed through NukerController.

import { MCVec3, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { BlockPicker, MODULE_BLOCK_PICK_OPTIONS } from '../../services/BlockPicker';
import { NukerController } from '../../services/NukerController';

const PRESETS = {
    'Hard Stone': ['minecraft:stone', 'minecraft:andesite', 'minecraft:diorite', 'minecraft:granite', 'minecraft:cobblestone'],
    Mycelium: ['minecraft:mycelium'],
    'Red Sand': ['minecraft:red_sand'],
    Mithril: ['minecraft:prismarine', 'minecraft:prismarine_bricks', 'minecraft:dark_prismarine', 'minecraft:light_blue_wool', 'minecraft:gray_wool'],
    'Glowing Mushrooms': ['minecraft:red_mushroom', 'minecraft:brown_mushroom'],
    'Nether Wart / Crops': ['minecraft:nether_wart', 'minecraft:wheat', 'minecraft:carrots', 'minecraft:potatoes'],
    Logs: ['minecraft:oak_log', 'minecraft:birch_log', 'minecraft:spruce_log', 'minecraft:dark_oak_log', 'minecraft:acacia_log', 'minecraft:jungle_log'],
};

const PRESET_NAMES = Object.keys(PRESETS);
const PRESET_BLOCK_TYPES = {};
for (let pi = 0; pi < PRESET_NAMES.length; pi++) {
    const pName = PRESET_NAMES[pi];
    const regs = PRESETS[pName];
    const arr = [];
    for (let bi = 0; bi < regs.length; bi++) {
        try {
            arr.push(new BlockType(regs[bi]));
        } catch (error) {}
    }
    PRESET_BLOCK_TYPES[pName] = arr;
}
const BOX_COLOR = new RenderColor(249, 115, 22, 190);

class NukerMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Block Nuker',
            subcategory: 'Mining',
            description: 'Breaks the blocks around you.',
            tooltip: 'Hard Stone, Mycelium, Red Sand, Mithril, mushrooms, crops and logs.',
            theme: '#f97316',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.preset = 'Hard Stone';
        this.pickAlgorithm = 'Global Default';
        this.range = 4.5;
        this.blocksPerTick = 2;
        this.vanillaMode = false;
        this.swingTicks = 1;
        this.requireLOS = false;
        this.avoidFeetBlock = true;
        this.minYOffset = 0;
        this.maxYOffset = 4;
        this.renderBoxes = true;
        this._nukerToken = null;
        this._lastQueued = [];
        this._lastBlock = null;

        this.addDropdown('Block Preset', PRESET_NAMES, 0, (_i, lbl) => (this.preset = String(lbl || 'Hard Stone')), 'Block types to target.');
        this.addDropdown('Block Picker', MODULE_BLOCK_PICK_OPTIONS, 0, (_i, lbl) => (this.pickAlgorithm = String(lbl || 'Global Default')), 'Sorting algorithm for choosing which blocks to nuke first.');
        this.addSlider('Range', 2.0, 5.5, 4.5, (v) => (this.range = Math.max(2, Math.min(5.5, Number(v) || 4.5))), 'Scan radius in blocks.', { decimals: 1 });
        this.addSlider('Blocks / Tick', 1, 6, 2, (v) => (this.blocksPerTick = Math.max(1, Math.min(6, Math.floor(Number(v) || 2)))), 'Maximum blocks queued per tick.');
        this.addSlider('Min Y Offset', -3, 1, 0, (v) => (this.minYOffset = Math.floor(Number(v))), 'Lowest Y relative to player feet to nuke.');
        this.addSlider('Max Y Offset', 1, 6, 4, (v) => (this.maxYOffset = Math.floor(Number(v))), 'Highest Y relative to player feet to nuke.');
        this.addSlider('Swing Ticks', 1, 5, 1, (v) => (this.swingTicks = Math.max(1, Math.min(5, Math.floor(Number(v) || 1)))), 'Arm swing duration per queued break.');
        this.addToggle('Vanilla Progress Mode', (v) => (this.vanillaMode = !!v), 'Waits for vanilla block destroy progress instead of instant dig packets.', false);
        this.addToggle('Require Line of Sight', (v) => (this.requireLOS = !!v), 'Skips blocks hidden behind solid walls.', false);
        this.addToggle('Avoid Feet Block', (v) => (this.avoidFeetBlock = !!v), 'Never nukes the block directly under your feet.', true);
        this.addToggle('Render Queued Boxes', (v) => (this.renderBoxes = !!v), 'Draws wireframe boxes on queued blocks.', true);

        this.on('tick', () => this._onTick());
        this.render3D(() => this._render());
    }

    onEnable() {
        this._lastQueued = [];
        this._lastBlock = null;
        this._nukerToken = NukerController.acquire(this.name, 40, () => this.abort('nuker_preempted'));
        if (!this._nukerToken) {
            this.abort('nuker_busy');
            return;
        }
        this.setState('NUKING');
        this.message('&aEnabled (' + this.preset + ' | ' + BlockPicker.resolveAlgorithm(this.pickAlgorithm) + ')');
    }

    onDisable() {
        this._lastQueued = [];
        this._lastBlock = null;
        if (this._nukerToken) {
            NukerController.release(this._nukerToken);
            this._nukerToken = null;
        }
        this.message('&cDisabled');
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui() || !this._nukerToken) return;
        const blockTypes = PRESET_BLOCK_TYPES[this.preset] || PRESET_BLOCK_TYPES['Hard Stone'];

        const ex = Number(Player.getX());
        const by = Math.floor(Number(Player.getY()));
        const bx = Math.floor(ex);
        const bz = Math.floor(Number(Player.getZ()));
        const r = Math.ceil(this.range);

        const blocks = World.getBlocksInBox(bx - r, by + this.minYOffset, bz - r, bx + r, by + this.maxYOffset, bz + r, blockTypes);
        if (!blocks) return;

        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        const candidates = [];
        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            candidates.push({ x: Math.floor(b.x), y: Math.floor(b.y), z: Math.floor(b.z) });
        }

        const chosen = BlockPicker.rankBlocks(candidates, {
            algorithm: this.pickAlgorithm,
            reach: this.range,
            limit: this.blocksPerTick,
            lastBlock: this._lastBlock,
            requireLineOfSight: this.requireLOS ? true : undefined,
            avoidFeetBlock: this.avoidFeetBlock,
            minYOffset: this.minYOffset,
            maxYOffset: this.maxYOffset,
        });

        const queued = [];
        for (let i = 0; i < chosen.length; i++) {
            const pt = { x: chosen[i].x, y: chosen[i].y, z: chosen[i].z };
            NukerController.queueBreak(this._nukerToken, pt, {
                vanilla: this.vanillaMode,
                reach: this.range + 0.5,
                swingTicks: this.swingTicks,
            });
            this._lastBlock = pt;
            queued.push(new MCVec3(pt.x, pt.y, pt.z));
        }
        this._lastQueued = queued;
    }

    _render() {
        if (!this.renderBoxes || !isWorldReady() || this._lastQueued.length === 0) return;
        Render3D.drawWireFrameBoxes(this._lastQueued, BOX_COLOR, 2, false);
    }
}

export const NukerMacro = new NukerMacroModule();
