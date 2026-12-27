// V6 MiningBot: V5-grade SkyBlock vein miner with switchable BlockPicker algorithms,
// true raycast-verified visible face aiming, vein walking + PathfinderService relocation,
// Precision Miner particle tracking, stall/block-change recovery, and clean 2-tick ability activation.

import { BaseProfile } from '../../config/BaseProfile';
import {
    ClientboundLevelParticlesPacket,
    ClipContext,
    MCBlockPos,
    MCVec3,
    getItemDisplayName,
    getItemLore,
    getLevelParticleData,
    getRawPlayer,
    getRawWorld,
    isAirBlock,
    isPlayerOnGround,
    isWorldReady,
    readVec3,
    useHeldItem
} from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController, normalizeAngle } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { BlockPicker, MODULE_AIM_POINT_OPTIONS, MODULE_BLOCK_PICK_OPTIONS } from '../../services/BlockPicker';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';

const MATERIAL_GROUPS = {
    Mithril: ['minecraft:prismarine', 'minecraft:prismarine_bricks', 'minecraft:dark_prismarine', 'minecraft:light_blue_wool', 'minecraft:gray_wool', 'minecraft:cyan_terracotta'],
    Titanium: ['minecraft:polished_diorite'],
    Gemstones: [
        'minecraft:red_stained_glass', 'minecraft:red_stained_glass_pane',
        'minecraft:orange_stained_glass', 'minecraft:orange_stained_glass_pane',
        'minecraft:yellow_stained_glass', 'minecraft:yellow_stained_glass_pane',
        'minecraft:lime_stained_glass', 'minecraft:lime_stained_glass_pane',
        'minecraft:light_blue_stained_glass', 'minecraft:light_blue_stained_glass_pane',
        'minecraft:purple_stained_glass', 'minecraft:purple_stained_glass_pane',
        'minecraft:magenta_stained_glass', 'minecraft:magenta_stained_glass_pane',
        'minecraft:white_stained_glass', 'minecraft:white_stained_glass_pane',
        'minecraft:black_stained_glass', 'minecraft:black_stained_glass_pane',
        'minecraft:blue_stained_glass', 'minecraft:blue_stained_glass_pane',
        'minecraft:brown_stained_glass', 'minecraft:brown_stained_glass_pane',
        'minecraft:green_stained_glass', 'minecraft:green_stained_glass_pane',
    ],
    Glacite: ['minecraft:packed_ice'],
    Umber: ['minecraft:terracotta', 'minecraft:brown_terracotta', 'minecraft:smooth_red_sandstone'],
    Tungsten: ['minecraft:clay', 'minecraft:infested_cobblestone'],
    Peridot: ['minecraft:green_stained_glass', 'minecraft:green_stained_glass_pane'],
    Aquamarine: ['minecraft:blue_stained_glass', 'minecraft:blue_stained_glass_pane'],
    Onyx: ['minecraft:black_stained_glass', 'minecraft:black_stained_glass_pane'],
    Citrine: ['minecraft:brown_stained_glass', 'minecraft:brown_stained_glass_pane'],
    Ores: [
        'minecraft:coal_ore', 'minecraft:iron_ore', 'minecraft:gold_ore', 'minecraft:diamond_ore',
        'minecraft:emerald_ore', 'minecraft:lapis_ore', 'minecraft:redstone_ore', 'minecraft:nether_quartz_ore',
        'minecraft:coal_block', 'minecraft:iron_block', 'minecraft:gold_block', 'minecraft:diamond_block',
    ],
    'Hard Stone': ['minecraft:stone', 'minecraft:andesite', 'minecraft:diorite', 'minecraft:granite'],
    Ruby: ['minecraft:red_stained_glass', 'minecraft:red_stained_glass_pane'],
    Amber: ['minecraft:orange_stained_glass', 'minecraft:orange_stained_glass_pane'],
    Topaz: ['minecraft:yellow_stained_glass', 'minecraft:yellow_stained_glass_pane'],
    Jade: ['minecraft:lime_stained_glass', 'minecraft:lime_stained_glass_pane'],
    Sapphire: ['minecraft:light_blue_stained_glass', 'minecraft:light_blue_stained_glass_pane'],
    Amethyst: ['minecraft:purple_stained_glass', 'minecraft:purple_stained_glass_pane'],
    Jasper: ['minecraft:magenta_stained_glass', 'minecraft:magenta_stained_glass_pane'],
    Opal: ['minecraft:white_stained_glass', 'minecraft:white_stained_glass_pane'],
};

const GROUP_NAMES = Object.keys(MATERIAL_GROUPS);
const MATERIAL_BLOCK_TYPES = {};
for (let gi = 0; gi < GROUP_NAMES.length; gi++) {
    const gName = GROUP_NAMES[gi];
    const regs = MATERIAL_GROUPS[gName];
    const btArr = [];
    for (let bi = 0; bi < regs.length; bi++) {
        try {
            btArr.push(new BlockType(regs[bi]));
        } catch (error) {}
    }
    MATERIAL_BLOCK_TYPES[gName] = btArr;
}
const CLAY = [new BlockType('minecraft:clay')];
const GRAY_MITHRIL_BLOCK_TYPES = [new BlockType('minecraft:gray_wool'), new BlockType('minecraft:cyan_terracotta')];
const TARGET_COLOR = new RenderColor(56, 189, 248, 220);
const APPROACH_COLOR = new RenderColor(250, 204, 21, 190);
const PRECISION_COLOR = new RenderColor(74, 222, 128, 230);

const CARDINAL_FACES = [
    { nx: 0, ny: 1, nz: 0, axis: 'y', side: 1 },
    { nx: 0, ny: -1, nz: 0, axis: 'y', side: -1 },
    { nx: 1, ny: 0, nz: 0, axis: 'x', side: 1 },
    { nx: -1, ny: 0, nz: 0, axis: 'x', side: -1 },
    { nx: 0, ny: 0, nz: 1, axis: 'z', side: 1 },
    { nx: 0, ny: 0, nz: -1, axis: 'z', side: -1 },
];

const FACE_GRID_UV = [0.5, 0.22, 0.78];

function getEyePos() {
    const raw = getRawPlayer();
    const eye = readVec3(raw?.getEyePosition?.());
    if (eye) return eye;
    return { x: Number(Player.getX()), y: Number(Player.getY()) + 1.62, z: Number(Player.getZ()) };
}

function isPosPassable(world, x, y, z) {
    if (!world) return false;
    try {
        const pos = new MCBlockPos(x, y, z);
        const state = world.getBlockState(pos);
        return !state || isAirBlock(state) || state.getCollisionShape(world, pos).isEmpty();
    } catch (error) {
        return false;
    }
}

function rayHitPointOnExactBlock(world, rawPlayer, eye, aimX, aimY, aimZ, bx, by, bz, maxReach) {
    const dx = aimX - eye.x;
    const dy = aimY - eye.y;
    const dz = aimZ - eye.z;
    const dist = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dist) || dist < 1e-4 || dist > maxReach) return null;
    if (!world || !rawPlayer || !ClipContext) return { x: aimX, y: aimY, z: aimZ, dist };
    try {
        const from = new MCVec3(eye.x, eye.y, eye.z);
        // Extend ray slightly past target point so face-surface coordinates register cleanly
        const ext = Math.min(maxReach, dist + 0.08);
        const scale = ext / dist;
        const to = new MCVec3(eye.x + dx * scale, eye.y + dy * scale, eye.z + dz * scale);
        const hit = world.clip(new ClipContext(from, to, ClipContext.Block.OUTLINE, ClipContext.Fluid.NONE, rawPlayer));
        if (!hit || String(hit.getType?.() || '') !== 'BLOCK') return null;
        const pos = hit.getBlockPos?.();
        if (!pos) return null;
        if (Number(pos.getX()) !== bx || Number(pos.getY()) !== by || Number(pos.getZ()) !== bz) return null;
        const loc = hit.getLocation?.();
        if (loc) {
            const hx = Number(loc.x());
            const hy = Number(loc.y());
            const hz = Number(loc.z());
            const hitDist = Math.hypot(hx - eye.x, hy - eye.y, hz - eye.z);
            if (hitDist <= maxReach) {
                return { x: hx, y: hy, z: hz, dist: hitDist };
            }
            return null;
        }
        return { x: aimX, y: aimY, z: aimZ, dist };
    } catch (error) {
        return { x: aimX, y: aimY, z: aimZ, dist };
    }
}

function rayHitsExactBlock(world, rawPlayer, eye, aimX, aimY, aimZ, bx, by, bz, maxReach) {
    return rayHitPointOnExactBlock(world, rawPlayer, eye, aimX, aimY, aimZ, bx, by, bz, maxReach) !== null;
}

// Re-evaluates all exposed front-facing faces of (bx, by, bz) on a 3x3 grid and returns the
// exact visible point with best face clearance so the camera aims directly where the block is visible.
function findBestVisibleFacePoint(bx, by, bz, maxReach, excludedPoints) {
    const world = getRawWorld();
    const rawPlayer = getRawPlayer();
    const eye = getEyePos();
    const excluded = Array.isArray(excludedPoints) ? excludedPoints : excludedPoints ? [excludedPoints] : [];

    const isExcluded = (px, py, pz) => {
        for (let i = 0; i < excluded.length; i++) {
            const e = excluded[i];
            if (e && Math.hypot(px - e.x, py - e.y, pz - e.z) < 0.16) return true;
        }
        return false;
    };

    let bestPoint = null;
    let bestScore = -Infinity;

    for (let f = 0; f < CARDINAL_FACES.length; f++) {
        const face = CARDINAL_FACES[f];
        // Skip faces completely buried behind another solid block
        if (!isPosPassable(world, bx + face.nx, by + face.ny, bz + face.nz)) continue;

        const faceCenterX = bx + 0.5 + face.nx * 0.5;
        const faceCenterY = by + 0.5 + face.ny * 0.5;
        const faceCenterZ = bz + 0.5 + face.nz * 0.5;
        // Skip faces pointing away from the player's eyes
        const dot = (eye.x - faceCenterX) * face.nx + (eye.y - faceCenterY) * face.ny + (eye.z - faceCenterZ) * face.nz;
        if (dot <= 0.02) continue;

        const faceHits = [];
        for (let ui = 0; ui < FACE_GRID_UV.length; ui++) {
            for (let vi = 0; vi < FACE_GRID_UV.length; vi++) {
                const u = FACE_GRID_UV[ui];
                const v = FACE_GRID_UV[vi];
                let sx;
                let sy;
                let sz;
                if (face.axis === 'x') {
                    sx = bx + (face.side > 0 ? 0.97 : 0.03);
                    sy = by + u;
                    sz = bz + v;
                } else if (face.axis === 'y') {
                    sx = bx + u;
                    sy = by + (face.side > 0 ? 0.97 : 0.03);
                    sz = bz + v;
                } else {
                    sx = bx + u;
                    sy = by + v;
                    sz = bz + (face.side > 0 ? 0.97 : 0.03);
                }

                if (isExcluded(sx, sy, sz)) continue;
                const hit = rayHitPointOnExactBlock(world, rawPlayer, eye, sx, sy, sz, bx, by, bz, maxReach);
                if (!hit) continue;
                const isCenter = ui === 0 && vi === 0;
                const isMidEdge = ui === 0 || vi === 0;
                faceHits.push({
                    x: hit.x,
                    y: hit.y,
                    z: hit.z,
                    dist: hit.dist,
                    centerBonus: isCenter ? 3.0 : isMidEdge ? 1.2 : 0.0,
                });
            }
        }

        if (faceHits.length === 0) continue;
        // Strongly prefer faces with many unobstructed samples (wide-open face) and center points
        const faceOpenness = faceHits.length * 1.1;
        for (let h = 0; h < faceHits.length; h++) {
            const cand = faceHits[h];
            const score = faceOpenness + cand.centerBonus - cand.dist * 0.35;
            if (score > bestScore) {
                bestScore = score;
                bestPoint = { x: cand.x, y: cand.y, z: cand.z };
            }
        }
    }

    // Fallback: check block center directly in case of non-full/pane blocks
    if (!bestPoint && !isExcluded(bx + 0.5, by + 0.5, bz + 0.5)) {
        const centerHit = rayHitPointOnExactBlock(world, rawPlayer, eye, bx + 0.5, by + 0.5, bz + 0.5, bx, by, bz, maxReach);
        if (centerHit) bestPoint = { x: centerHit.x, y: centerHit.y, z: centerHit.z };
    }

    return bestPoint;
}

export function findVerifiedAimPoint(bx, by, bz, maxReach, preferredPoint, excludedPoints) {
    const world = getRawWorld();
    const rawPlayer = getRawPlayer();
    const eye = getEyePos();
    const excluded = Array.isArray(excludedPoints) ? excludedPoints : excludedPoints ? [excludedPoints] : [];

    if (preferredPoint && excluded.length === 0) {
        const hit = rayHitPointOnExactBlock(world, rawPlayer, eye, preferredPoint.x, preferredPoint.y, preferredPoint.z, bx, by, bz, maxReach);
        if (hit) return { x: hit.x, y: hit.y, z: hit.z };
    }

    return findBestVisibleFacePoint(bx, by, bz, maxReach, excluded);
}

function findMiningToolSlot() {
    const inv = Player.getInventory();
    if (!inv) return -1;
    const keywords = ['drill', 'gauntlet', 'pickaxe', 'pickonimbus'];
    for (let slot = 0; slot < 9; slot++) {
        const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
        if (!name) continue;
        for (let k = 0; k < keywords.length; k++) {
            if (name.includes(keywords[k])) return slot;
        }
    }
    return -1;
}

function findBlueCheeseHotbarSlot() {
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
        for (let slot = 0; slot < 9; slot++) {
            const stack = inv.getStackInSlot(slot);
            if (!stack) continue;
            const lore = getItemLore(stack);
            for (let j = 0; j < lore.length; j++) {
                if (String(lore[j] || '').toLowerCase().includes('blue cheese')) return slot;
            }
        }
    } catch (error) {}
    return -1;
}

function hasForwardStepObstacle(px, py, pz, tx, tz) {
    const world = getRawWorld();
    if (!world || !isPlayerOnGround()) return false;
    const dx = tx - px;
    const dz = tz - pz;
    const len = Math.hypot(dx, dz);
    if (len < 0.15) return false;
    const fx = Math.floor(px + (dx / len) * 0.8);
    const fy = Math.floor(py);
    const fz = Math.floor(pz + (dz / len) * 0.8);
    return !isPosPassable(world, fx, fy, fz) && isPosPassable(world, fx, fy + 1, fz) && isPosPassable(world, fx, fy + 2, fz);
}

function getBlockRegistryAt(x, y, z) {
    try {
        const b = World.getBlockAt(x, y, z);
        const bType = b ? b.type : null;
        return String(bType && typeof bType.getRegistryName === 'function' ? bType.getRegistryName() : '').toLowerCase();
    } catch (error) {
        return '';
    }
}

function isHazardousBlock(world, x, y, z) {
    if (!world) return false;
    const reg = getBlockRegistryAt(x, y, z);
    return reg.includes('lava') || reg.includes('fire');
}

// Same test BlockPicker uses to skip the support block.
function isUnderFeet(block, px, py, pz) {
    const fy = Math.floor(py);
    return block.x === Math.floor(px) && block.z === Math.floor(pz) && (block.y === fy - 1 || block.y === fy - 2);
}

function isStepAheadSafe(px, py, pz, tx, tz) {
    const world = getRawWorld();
    if (!world) return false;
    const dx = tx - px;
    const dz = tz - pz;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) return false;
    const fx = Math.floor(px + (dx / len) * 0.85);
    const fy = Math.floor(py);
    const fz = Math.floor(pz + (dz / len) * 0.85);
    if (isHazardousBlock(world, fx, fy, fz) || isHazardousBlock(world, fx, fy - 1, fz)) return false;
    // Avoid stepping into drops deeper than 1 block or solid walls at head height
    if (!isPosPassable(world, fx, fy + 1, fz)) return false;
    const hasSupport = !isPosPassable(world, fx, fy - 1, fz) || !isPosPassable(world, fx, fy - 2, fz);
    return hasSupport;
}

// Evaluates whether a 2D directional micro-step (dirX, dirZ unit vector) is clear of walls, hazards, and drops.
function isMicroStepSafe(px, py, pz, dirX, dirZ, sneaking) {
    const world = getRawWorld();
    if (!world) return false;
    const fx = Math.floor(px + dirX * 0.78);
    const fy = Math.floor(py);
    const fz = Math.floor(pz + dirZ * 0.78);
    if (isHazardousBlock(world, fx, fy, fz) || isHazardousBlock(world, fx, fy - 1, fz)) return false;
    if (!isPosPassable(world, fx, fy, fz) || !isPosPassable(world, fx, fy + 1, fz)) return false;
    const hasSupport = !isPosPassable(world, fx, fy - 1, fz) || !isPosPassable(world, fx, fy - 2, fz);
    // When not sneaking, strictly require floor support; when sneaking, still prefer support so we don't jam against ledge edges
    return sneaking ? hasSupport || !isPosPassable(world, fx, fy - 3, fz) : hasSupport;
}

// Finds standable solid floor blocks (2 air blocks above) within mining reach of a target ore block
// so PathfinderService always receives valid walkable goals even when the ore is inside a vertical wall.
export function findStandableSpotsNearBlock(bx, by, bz, reach) {
    const world = getRawWorld();
    if (!world) return [];
    const px = Number(Player.getX());
    const py = Number(Player.getY());
    const pz = Number(Player.getZ());
    const r = Math.min(4, Math.max(2, Math.floor(reach)));
    const spots = [];

    for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
            for (let dy = -3; dy <= 1; dy++) {
                const sx = bx + dx;
                const sy = by + dy;
                const sz = bz + dz;
                if (isPosPassable(world, sx, sy, sz)) continue;
                if (!isPosPassable(world, sx, sy + 1, sz) || !isPosPassable(world, sx, sy + 2, sz)) continue;
                // Eye position standing on (sx, sy, sz) is (sx + 0.5, sy + 2.62, sz + 0.5)
                const eyeToBlock = Math.hypot(bx + 0.5 - (sx + 0.5), by + 0.5 - (sy + 2.62), bz + 0.5 - (sz + 0.5));
                if (eyeToBlock > reach - 0.3) continue;
                const playerDist = Math.hypot(sx + 0.5 - px, sy + 1 - py, sz + 0.5 - pz);
                spots.push({ x: sx, y: sy, z: sz, d: playerDist });
            }
        }
    }

    spots.sort((a, b) => a.d - b.d);
    const out = [];
    for (let i = 0; i < Math.min(8, spots.length); i++) {
        out.push([spots[i].x, spots[i].y, spots[i].z]);
    }
    return out;
}

const FAST_SPEED = 0.2; // the speed attribute: 0.1 is a plain player, 0.2 is 200% speed

class MiningBotModule extends ModuleBase {
    constructor() {
        super({
            name: 'Mining Bot',
            subcategory: 'Mining',
            description: 'Mines the vein around you and walks to the next one.',
            tooltip: 'Follows Precision Miner particles.',
            theme: '#38bdf8',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.materialGroup = 'Mithril';
        this.pickAlgorithm = 'Global Default';
        this.aimPointMode = 'Visible Face';
        this.reach = 4.2;
        this.veinMovement = true;
        this.activeMiningMove = true;
        this.sneakMode = 'At High Speed';
        this.sneakHoldTicks = 40;
        this.idealMiningDist = 2.3;
        this.moveRhythmTicks = 55;
        this.approachRadius = 18;
        this.usePathfinderForFar = true;
        this.precisionMiner = true;
        this.preferTitanium = true;
        this.prioritizeGrayMithril = false;
        this.verifyLineOfSight = true;
        this.avoidFeetBlock = true;
        this.autoEquipTool = true;
        this.rotSpeedMult = 1.0;
        this.stallTimeoutTicks = 70;
        this.autoAbility = true;
        this.blueCheeseSwap = true;
        this.abilityCooldownSec = 5;
        this.renderTarget = true;

        this._target = null;
        this._targetReg = '';
        this._approachTarget = null;
        this._lastBroken = null;
        this._lastAbilityMs = 0;
        this._abilityStage = 0;
        this._abilityPrevSlot = -1;
        this._abilityBcSlot = -1;
        this._releaseClickTicks = 0;
        this._targetTicks = 0;
        this._missLookTicks = 0;
        this._failedAims = [];
        this._reaimAttempts = 0;
        this._snapDirectTicks = 0;
        this._titCheckTick = 0;
        this._deferredTitaniumKey = null;
        this._precisionAim = null;
        this._failedBlocks = new Map();
        this._consecutiveFailedBlocks = 0;
        this._visStepCooldownTicks = 0;
        this._pfToken = null;
        this._pathing = false;
        this._lastPathMs = 0;
        this._approachLastPos = null;
        this._approachStallTicks = 0;
        this._moveCooldownTicks = 0;
        this._moveBurstTicks = 0;
        this._moveDir = null; // { dx, dz } unit vector
        this._moveCycle = 0;
        this._sneakHoldLeft = 0;
        this._overrideActiveMiningMove = null;
        this._overrideApproachRadius = null;

        this.addDropdown('Target Material', GROUP_NAMES, 0, (_i, lbl) => {
            this.materialGroup = String(lbl || 'Mithril');
            this._clearCurrentTarget();
        }, 'Material group to scan and mine.');
        this.addDropdown('Block Picker', MODULE_BLOCK_PICK_OPTIONS, 0, (_i, lbl) => {
            this.pickAlgorithm = String(lbl || 'Global Default');
            this._clearCurrentTarget();
        }, 'Block selection algorithm override for Mining Bot.');
        this.addDropdown('Aim Point Mode', MODULE_AIM_POINT_OPTIONS, 3, (_i, lbl) => {
            this.aimPointMode = String(lbl || 'Visible Face');
        }, 'Preferred point on each block to aim toward (Visible Face recommended).');
        this.addSlider('Mine Reach', 3.0, 5.2, 4.2, (v) => (this.reach = Math.max(3, Math.min(5.2, Number(v) || 4.2))), 'Maximum mining reach in blocks.', { decimals: 1 });
        this.addToggle('Vein Movement', (v) => (this.veinMovement = !!v), 'Automatically walks and paths toward nearby veins whenever no blocks are in reach.', true);
        this.addToggle('Active Mining Movement', (v) => (this.activeMiningMove = !!v), 'Dynamically shifts and steps forward, backward, and sideways while mining to keep optimal spacing.', true);
        this.addDropdown('Sneak Mode', ['While Moving', 'Always While Mining', 'At High Speed', 'Off'], 2, (_i, lbl) => {
            this.sneakMode = String(lbl || 'At High Speed');
        }, 'Controls shifting while mining: While Moving on every step along the vein, Always all the time, At High Speed on every step once you are faster than 200%.');
        this.addSlider('Sneak Hold Duration (ticks)', 15, 120, 40, (v) => (this.sneakHoldTicks = Math.max(15, Math.min(120, Math.floor(Number(v) || 40)))), 'How long to stay crouched after shifting while mining (20 ticks = 1s) so it holds smoothly instead of quick tapping.');
        this.addSlider('Ideal Mining Distance', 1.5, 3.3, 2.3, (v) => (this.idealMiningDist = Math.max(1.5, Math.min(3.3, Number(v) || 2.3))), 'Preferred standoff distance from the block being mined (steps back if closer, forward if further).', { decimals: 1 });
        this.addSlider('Move Rhythm (ticks)', 12, 60, 55, (v) => (this.moveRhythmTicks = Math.max(12, Math.min(60, Math.floor(Number(v) || 55)))), 'How often to trigger short forward/back/strafe micro-repositioning steps while mining.');
        this.addSlider('Approach Scan Radius', 6, 32, 18, (v) => (this.approachRadius = Math.max(6, Math.min(32, Math.floor(Number(v) || 18)))), 'How far to scan for nearby veins to walk toward.');
        this.addToggle('Pathfind Distant Veins', (v) => (this.usePathfinderForFar = !!v), 'Uses PathfinderService when the next vein is further than 6.5 blocks or vertically offset.', true);
        this.addToggle('Precision Miner Particles', (v) => (this.precisionMiner = !!v), 'Tracks Precision Miner CRIT / HAPPY_VILLAGER particles for +30% mining speed.', true);
        this.addToggle('Prioritize Titanium', (v) => (this.preferTitanium = !!v), 'When mining Mithril, immediately prioritizes Titanium blocks in reach.', true);
        this.addToggle('Prioritize Gray Mithril', (v) => (this.prioritizeGrayMithril = !!v), 'Prefers gray wool & cyan terracotta Mithril (breaks fastest to spawn Titanium).', false);
        this.addToggle('Strict Visible Face Check', (v) => (this.verifyLineOfSight = !!v), 'Ray-clips every block face before targeting so you never mine into an obstructing block.', true);
        this.addToggle('Avoid Feet Block', (v) => (this.avoidFeetBlock = !!v), 'Never mines the support block directly underneath your feet.', true);
        this.addToggle('Auto Equip Drill/Pickaxe', (v) => (this.autoEquipTool = !!v), 'Automatically selects your Drill, Gauntlet, or Pickaxe from hotbar.', true);
        this.addSlider('Rotation Speed Mult', 0.5, 2.5, 1.0, (v) => (this.rotSpeedMult = Math.max(0.5, Math.min(2.5, Number(v) || 1.0))), 'How fast the Mining Bot turns, against the usual speed.', { decimals: 2 });
        this.addSlider('Stall Timeout (ticks)', 30, 160, 70, (v) => (this.stallTimeoutTicks = Math.max(30, Math.min(160, Math.floor(Number(v) || 70)))), 'Re-picks aim point or skips a block if it has not broken within this many ticks.');
        this.addToggle('Auto Pickaxe Ability', (v) => (this.autoAbility = !!v), 'Cleanly releases left-click and right-clicks whenever pickaxe ability is available.', true);
        this.addToggle('Blue Cheese Omelette Swap', (v) => (this.blueCheeseSwap = !!v), 'Swaps to a hotbar drill with Blue Cheese Goblin Omelette before casting pickaxe ability, then swaps back.', true);
        this.addSlider('Ability Check Interval (s)', 2, 15, 5, (v) => (this.abilityCooldownSec = Math.max(2, Math.min(15, Number(v) || 5))), 'Minimum seconds between pickaxe ability triggers.');
        this.addToggle('Render Target Box', (v) => (this.renderTarget = !!v), 'Draws 3D highlight boxes on the active mining / approach block.', true);

        this.on('tick', () => this._onTick());
        this.packetInbox(
            ClientboundLevelParticlesPacket,
            (packet) => getLevelParticleData(packet),
            (data) => this._onParticle(data)
        );
        this.render3D(() => this._render());
    }

    setTargetMaterial(groupName) {
        if (MATERIAL_GROUPS[groupName] && this.materialGroup !== groupName) {
            this.materialGroup = groupName;
            this._clearCurrentTarget();
        }
    }

    setPrioritizeTitanium(value) {
        const next = !!value;
        if (this.preferTitanium !== next) {
            this.preferTitanium = next;
            this._clearCurrentTarget();
        }
    }

    setPrioritizeGrayMithril(value) {
        const next = !!value;
        if (this.prioritizeGrayMithril !== next) {
            this.prioritizeGrayMithril = next;
            this._clearCurrentTarget();
        }
    }

    _clearCurrentTarget() {
        this._target = null;
        this._targetReg = '';
        this._targetTicks = 0;
        this._missLookTicks = 0;
        this._failedAims = [];
        this._reaimAttempts = 0;
        this._snapDirectTicks = 0;
        this._precisionAim = null;
    }

    setMovementOverrides(opts) {
        const cfg = opts || {};
        if (typeof cfg.activeMiningMove === 'boolean' || cfg.activeMiningMove === 'needed') {
            this._overrideActiveMiningMove = cfg.activeMiningMove;
        } else {
            this._overrideActiveMiningMove = null;
        }
        this._overrideApproachRadius = Number.isFinite(cfg.approachRadius) ? Math.max(4, Math.min(30, cfg.approachRadius)) : null;
    }

    onEnable() {
        this._clearCurrentTarget();
        this._approachTarget = null;
        this._lastBroken = null;
        this._abilityStage = 0;
        this._abilityPrevSlot = -1;
        this._abilityBcSlot = -1;
        this._releaseClickTicks = 0;
        this._titCheckTick = 0;
        this._pathing = false;
        this._lastPathMs = 0;
        this._moveCooldownTicks = 6;
        this._moveBurstTicks = 0;
        this._moveDir = null;
        this._moveCycle = 0;
        this._sneakHoldLeft = 0;
        this._deferredTitaniumKey = null;
        this._failedBlocks.clear();
        this._consecutiveFailedBlocks = 0;
        this._lastBreakMs = Date.now();
        this._visStepCooldownTicks = 0;
        this.requestUngrab();
        this.setState('MINING');
        const extra = this.materialGroup === 'Mithril' && this.preferTitanium ? ' + Titanium Priority' : '';
        this.message('&aEnabled — mining ' + this.materialGroup + extra + ' (' + BlockPicker.resolveAlgorithm(this.pickAlgorithm) + ')');
    }

    onDisable() {
        this._clearCurrentTarget();
        this._approachTarget = null;
        this._lastBroken = null;
        this._abilityStage = 0;
        this._abilityPrevSlot = -1;
        this._abilityBcSlot = -1;
        this._pathing = false;
        this._moveBurstTicks = 0;
        this._moveDir = null;
        this._sneakHoldLeft = 0;
        this._overrideActiveMiningMove = null;
        this._overrideApproachRadius = null;
        this._deferredTitaniumKey = null;
        this._failedBlocks.clear();
        this._consecutiveFailedBlocks = 0;
        this._lastBreakMs = Date.now();
        this._visStepCooldownTicks = 0;
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        this.message('&cDisabled');
    }

    isVeinDepleted() {
        return this.state === 'SCANNING' || this._consecutiveFailedBlocks >= 2;
    }

    _onParticle(data) {
        if (!this.precisionMiner || !data || !this._target) return;
        const typeStr = String(data.type || '').toLowerCase();
        if (!typeStr.includes('crit') && !typeStr.includes('happy_villager')) return;
        const t = this._target;
        const d = Math.hypot(data.x - (t.x + 0.5), data.y - (t.y + 0.5), data.z - (t.z + 0.5));
        if (d > 1.05) return;
        const eye = getEyePos();
        if (!rayHitsExactBlock(getRawWorld(), getRawPlayer(), eye, data.x, data.y, data.z, t.x, t.y, t.z, this.reach)) return;
        this._precisionAim = {
            x: data.x,
            y: data.y,
            z: data.z,
            tx: t.x,
            ty: t.y,
            tz: t.z,
            expiresAt: Date.now() + 900,
        };
    }

    _getAllowedSet() {
        const list = MATERIAL_GROUPS[this.materialGroup] || MATERIAL_GROUPS.Mithril;
        const set = new Set();
        for (let i = 0; i < list.length; i++) set.add(list[i]);
        if (this.materialGroup === 'Mithril') {
            set.add('minecraft:polished_diorite');
        }
        return set;
    }

    _pruneFailedBlocks(now) {
        this._failedBlocks.forEach((until, key) => {
            if (until <= now) this._failedBlocks.delete(key);
        });
    }

    _collectBlocks(blockTypes, radius, minYOff, maxYOff, excludeKey) {
        const bx = Math.floor(Number(Player.getX()));
        const by = Math.floor(Number(Player.getY()));
        const bz = Math.floor(Number(Player.getZ()));
        const r = Math.ceil(radius);
        const blocks = World.getBlocksInBox(bx - r, by + minYOff, bz - r, bx + r, by + maxYOff, bz + r, blockTypes);
        if (!blocks) return [];
        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        const out = [];
        const now = Date.now();
        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            const x = Math.floor(b.x);
            const y = Math.floor(b.y);
            const z = Math.floor(b.z);
            const key = x + ',' + y + ',' + z;
            if (excludeKey && key === excludeKey) continue;
            const blockedUntil = this._failedBlocks.get(key);
            if (blockedUntil && blockedUntil > now) continue;
            out.push({ x, y, z });
        }
        return out;
    }

    _pickReachableFrom(candidates) {
        if (!candidates || candidates.length === 0) return null;
        const ranked = BlockPicker.rankBlocks(candidates, {
            algorithm: this.pickAlgorithm,
            aimPointMode: this.aimPointMode,
            reach: this.reach,
            limit: 12,
            lastBlock: this._lastBroken,
            requireLineOfSight: false,
            avoidFeetBlock: this.avoidFeetBlock,
        });
        const pyFloor = Math.floor(Number(Player.getY()));
        for (let i = 0; i < ranked.length; i++) {
            const cand = ranked[i];
            if (!this.verifyLineOfSight) return cand;
            // Tighten reach for high overhead ceiling blocks so we don't stare straight up at unreachable glass panes
            const effReach = cand.y >= pyFloor + 4 ? Math.min(this.reach, 4.15) : this.reach;
            const aim = findVerifiedAimPoint(cand.x, cand.y, cand.z, effReach, cand.aimPoint, null);
            if (aim) {
                cand.aimPoint = aim;
                return cand;
            }
        }
        return null;
    }

    _findReachableBlock(excludeKey) {
        const r = Math.ceil(this.reach) + 1;
        const skipKey = excludeKey !== undefined ? excludeKey : this._deferredTitaniumKey;
        if (this.materialGroup === 'Mithril') {
            if (this.preferTitanium) {
                const tit = this._pickReachableFrom(this._collectBlocks(MATERIAL_BLOCK_TYPES.Titanium, r, -2, r, skipKey));
                if (tit) {
                    tit.isTitanium = true;
                    return tit;
                }
            }
            if (this.prioritizeGrayMithril) {
                const gray = this._pickReachableFrom(this._collectBlocks(GRAY_MITHRIL_BLOCK_TYPES, r, -2, r, skipKey));
                if (gray) return gray;
            }
            const mithril = this._pickReachableFrom(this._collectBlocks(MATERIAL_BLOCK_TYPES.Mithril, r, -2, r, skipKey));
            if (mithril) return mithril;

            if (!this.preferTitanium) {
                const fallbackTit = this._pickReachableFrom(this._collectBlocks(MATERIAL_BLOCK_TYPES.Titanium, r, -2, r, skipKey));
                if (fallbackTit) {
                    fallbackTit.isTitanium = true;
                    return fallbackTit;
                }
            }
            return null;
        }

        // Tungsten comes from clay and from cobblestone. Clay always first, even if that means a few steps; cobblestone only where there is none.
        if (this.materialGroup === 'Tungsten') {
            const clay = this._pickReachableFrom(this._collectBlocks(CLAY, r, -2, r, skipKey));
            if (clay) return clay;
            if (this._clayNearby().length > 0) return null;
        }

        const blockTypes = MATERIAL_GROUPS[this.materialGroup] ? MATERIAL_BLOCK_TYPES[this.materialGroup] : MATERIAL_BLOCK_TYPES.Mithril;
        return this._pickReachableFrom(this._collectBlocks(blockTypes, r, -2, r, skipKey));
    }

    _isBlockVerticallyReachableFromNearbyFloor(bx, by, bz) {
        const py = Math.floor(Number(Player.getY()));
        const maxEyeReach = Math.max(3.2, Number(this.reach || 4.5) - 0.15);
        // Quick pass: already within vertical eye reach from current Y
        if (by + 0.5 - (py + 1.62) <= maxEyeReach && by >= py - 2) return true;
        const world = getRawWorld();
        if (!world) return by - py <= 3;
        // Check if there is any standable floor within 2 blocks horizontally of (bx, bz) high enough to reach (bx, by, bz)
        const minStandY = Math.ceil(by + 0.5 - maxEyeReach - 1.62);
        const maxStandY = Math.min(by + 1, py + 4);
        for (let dx = -2; dx <= 2; dx++) {
            for (let dz = -2; dz <= 2; dz++) {
                const sx = bx + dx;
                const sz = bz + dz;
                for (let sy = Math.max(py - 2, minStandY); sy <= maxStandY; sy++) {
                    if (isPosPassable(world, sx, sy, sz)) continue;
                    if (!isPosPassable(world, sx, sy + 1, sz) || !isPosPassable(world, sx, sy + 2, sz)) continue;
                    const d = Math.hypot(bx + 0.5 - (sx + 0.5), by + 0.5 - (sy + 1 + 1.62), bz + 0.5 - (sz + 0.5));
                    if (d <= maxEyeReach) return true;
                }
            }
        }
        return false;
    }

    // How long a block nobody can get to is left out. With clay longer: one after the other out of reach must not keep us from mining at all.
    _skipMs() {
        this._clay = null;
        return this.materialGroup === 'Tungsten' ? 60000 : 5000;
    }

    // Clay we could walk to. What could not be reached or mined is left out for a while, so this cannot hold us up for good.
    _clayNearby() {
        // Once a second: this is a wide look around.
        if (!this._clay || Date.now() - this._clayAt > 1000) {
            const r = this._overrideApproachRadius !== null ? this._overrideApproachRadius : this.approachRadius;
            this._clay = this._collectBlocks(CLAY, r, -4, 6).filter((b) => this._isBlockVerticallyReachableFromNearbyFloor(b.x, b.y, b.z));
            this._clayAt = Date.now();
        }
        return this._clay;
    }

    _findApproachBlock() {
        const r = this._overrideApproachRadius !== null ? this._overrideApproachRadius : this.approachRadius;
        const isGem =
            this.materialGroup === 'Gemstones' ||
            this.materialGroup === 'Peridot' ||
            this.materialGroup === 'Aquamarine' ||
            this.materialGroup === 'Onyx' ||
            this.materialGroup === 'Citrine';
        const maxY = isGem ? 4 : 6;
        const types =
            this.materialGroup === 'Mithril' && this.preferTitanium
                ? MATERIAL_BLOCK_TYPES.Titanium.concat(MATERIAL_BLOCK_TYPES.Mithril)
                : MATERIAL_BLOCK_TYPES[this.materialGroup] || MATERIAL_BLOCK_TYPES.Mithril;
        let candidates = this._collectBlocks(types, r, -4, maxY);
        if (isGem && candidates.length > 0) {
            const reachable = [];
            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                if (this._isBlockVerticallyReachableFromNearbyFloor(c.x, c.y, c.z)) {
                    reachable.push(c);
                }
            }
            candidates = reachable;
        }
        if (this.materialGroup === 'Tungsten') {
            const clay = this._clayNearby();
            if (clay.length > 0) candidates = clay;
        }
        if (candidates.length === 0) return null;

        // If Titanium is preferred on Mithril, approach reachable/nearby Titanium first
        if (this.materialGroup === 'Mithril' && this.preferTitanium) {
            const titCands = this._collectBlocks(MATERIAL_BLOCK_TYPES.Titanium, r, -4, 6);
            if (titCands.length > 0) {
                const titPick = BlockPicker.pickBlock(titCands, {
                    algorithm: 'Nearest Distance',
                    reach: r + 4,
                    avoidFeetBlock: false,
                    minYOffset: -4,
                    maxYOffset: 6,
                });
                if (titPick) {
                    titPick.isTitanium = true;
                    return titPick;
                }
            }
        }

        return BlockPicker.pickBlock(candidates, {
            algorithm: 'Nearest Distance',
            reach: r + 4,
            avoidFeetBlock: false,
            minYOffset: -4,
            maxYOffset: maxY,
        });
    }

    // With a lot of speed one step at full pace shoots across the whole vein, so those are taken sneaking.
    _isFast() {
        return this.sneakMode === 'At High Speed' && Number(getRawPlayer().getSpeed()) > FAST_SPEED;
    }

    _sneaksOnMove() {
        return this.sneakMode === 'At High Speed' ? this._isFast() : this.sneakMode !== 'Off';
    }

    _canSneakInReach(aimPoint) {
        if (!aimPoint || !this._sneaksOnMove()) return false;
        const eye = getEyePos();
        const sneakY = Player.isSneaking() ? eye.y : eye.y - 0.35;
        return Math.hypot(aimPoint.x - eye.x, aimPoint.y - sneakY, aimPoint.z - eye.z) <= this.reach - 0.15;
    }

    _wouldStayInReach(px, py, pz, dirX, dirZ, aimPoint, sneaking) {
        if (!aimPoint) return false;
        const step = 0.65;
        const nx = px + dirX * step;
        const nz = pz + dirZ * step;
        const eyeY = py + (sneaking ? 1.27 : 1.62);
        return Math.hypot(aimPoint.x - nx, aimPoint.y - eyeY, aimPoint.z - nz) <= this.reach - 0.35;
    }

    _wouldKeepTargetVisible(px, py, pz, dirX, dirZ, aimPoint, sneaking) {
        if (!aimPoint || !this._target) return false;
        const step = sneaking ? 0.45 : 0.7;
        const nx = px + dirX * step;
        const nz = pz + dirZ * step;
        const eyeY = py + (sneaking ? 1.27 : 1.62);
        const dist = Math.hypot(aimPoint.x - nx, aimPoint.y - eyeY, aimPoint.z - nz);
        if (dist > this.reach - 0.35) return false;
        const world = getRawWorld();
        const rawPlayer = getRawPlayer();
        return rayHitsExactBlock(world, rawPlayer, { x: nx, y: eyeY, z: nz }, aimPoint.x, aimPoint.y, aimPoint.z, this._target.x, this._target.y, this._target.z, this.reach);
    }

    // Evaluates safe sneak micro-steps and returns the one that best improves visibility & standoff distance to the target block.
    _pickVisibilityStep(px, py, pz, ux, uz, rx, rz, aim, sneaking, preferForward) {
        const candidates = preferForward
            ? [
                  { dx: ux, dz: uz },
                  { dx: ux * 0.7 + rx * 0.7, dz: uz * 0.7 + rz * 0.7 },
                  { dx: ux * 0.7 - rx * 0.7, dz: uz * 0.7 - rz * 0.7 },
                  { dx: rx, dz: rz },
                  { dx: -rx, dz: -rz },
              ]
            : [
                  { dx: -ux, dz: -uz },
                  { dx: -ux * 0.7 + rx * 0.7, dz: -uz * 0.7 + rz * 0.7 },
                  { dx: -ux * 0.7 - rx * 0.7, dz: -uz * 0.7 - rz * 0.7 },
                  { dx: rx, dz: rz },
                  { dx: -rx, dz: -rz },
              ];
        const step = sneaking ? 0.45 : 0.7;
        const eyeY = py + (sneaking ? 1.27 : 1.62);
        const world = getRawWorld();
        const rawPlayer = getRawPlayer();
        const tx = this._target.x + 0.5;
        const tz = this._target.z + 0.5;
        let best = null;
        let bestScore = -Infinity;
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (!isMicroStepSafe(px, py, pz, c.dx, c.dz, sneaking)) continue;
            const nx = px + c.dx * step;
            const nz = pz + c.dz * step;
            const d3 = Math.hypot(aim.x - nx, aim.y - eyeY, aim.z - nz);
            if (d3 > this.reach - 0.3) continue;
            const visible = rayHitsExactBlock(world, rawPlayer, { x: nx, y: eyeY, z: nz }, aim.x, aim.y, aim.z, this._target.x, this._target.y, this._target.z, this.reach);
            if (!visible) continue;
            const nextHDist = Math.hypot(tx - nx, tz - nz);
            const score = 10 - Math.abs(nextHDist - this.idealMiningDist) * 2.2 - i * 0.15;
            if (score > bestScore) {
                bestScore = score;
                best = c;
            }
        }
        return best;
    }

    // Smoothly sneaks and steps backwards, forwards, or sideways while mining to keep ideal spacing and maximize block visibility (never jumps!).
    _applyMiningMovement(aim) {
        const tok = this._leases.movement;
        if (!tok) return;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const tx = this._target.x + 0.5;
        const tz = this._target.z + 0.5;
        const dx = tx - px;
        const dz = tz - pz;
        const hDist = Math.hypot(dx, dz);
        const canSneak = this._canSneakInReach(aim);
        const alwaysSneak = this.sneakMode === 'Always While Mining' && canSneak;
        // Fast, every step is a sneaking one; the step is only picked if the block stays in sight from down there.
        const shiftOnMove = canSneak || this._isFast();

        const activeMove = this._overrideActiveMiningMove !== null ? this._overrideActiveMiningMove : this.activeMiningMove;
        const neededOnly = activeMove === 'needed';
        if (!activeMove || hDist < 0.08) {
            this._moveBurstTicks = 0;
            this._moveDir = null;
            MovementController.setKeys(tok, {
                w: false,
                s: false,
                a: false,
                d: false,
                space: false,
                sprint: false,
                shift: alwaysSneak,
                leftclick: true,
            });
            return;
        }

        const ux = dx / hDist;
        const uz = dz / hDist;
        const rx = -uz;
        const rz = ux;

        // 1. Committed smooth sneak step: never oscillate A/D every tick!
        let desiredDir = null;
        let useShift = shiftOnMove;

        const minComfort = neededOnly ? 1.25 : this.idealMiningDist - 0.55;
        const maxComfort = neededOnly ? Math.max(3.3, this.reach - 0.85) : this.idealMiningDist + 0.65;

        if (this._visStepCooldownTicks > 0) this._visStepCooldownTicks--;

        if (this._moveBurstTicks > 0 && this._moveDir) {
            this._moveBurstTicks--;
            if (
                isMicroStepSafe(px, py, pz, this._moveDir.dx, this._moveDir.dz, shiftOnMove) &&
                this._wouldKeepTargetVisible(px, py, pz, this._moveDir.dx, this._moveDir.dz, aim, shiftOnMove)
            ) {
                desiredDir = this._moveDir;
                useShift = shiftOnMove;
            } else {
                this._moveBurstTicks = 0;
                this._moveDir = null;
                this._visStepCooldownTicks = 10;
            }
        } else if (this._visStepCooldownTicks <= 0) {
            let picked = null;
            if (this._missLookTicks >= 4) {
                // Crosshair is obstructed -> commit to one smooth sneak step (8 ticks) to open line of sight
                picked = this._pickVisibilityStep(px, py, pz, ux, uz, rx, rz, aim, shiftOnMove, false);
            } else if (hDist < minComfort) {
                picked = this._pickVisibilityStep(px, py, pz, ux, uz, rx, rz, aim, shiftOnMove, false);
            } else if (hDist > maxComfort) {
                picked = this._pickVisibilityStep(px, py, pz, ux, uz, rx, rz, aim, shiftOnMove, true);
            }
            if (picked) {
                this._moveDir = picked;
                this._moveBurstTicks = 7;
                this._visStepCooldownTicks = 12;
                desiredDir = picked;
                useShift = shiftOnMove;
            }
        }

        // 2. Active micro-burst rhythm (skipped in 'needed' mode so it only moves when spacing/visibility requires it)
        if (!desiredDir && !neededOnly && this._moveBurstTicks <= 0) {
            if (this._moveCooldownTicks > 0) {
                this._moveCooldownTicks--;
            } else {
                this._moveCycle = (this._moveCycle + 1) % 6;
                // Varied natural candidate order: forward/back + left/right + diagonals
                const patterns = [
                    { dx: -ux * 0.8 + rx * 0.6, dz: -uz * 0.8 + rz * 0.6 }, // back-right
                    { dx: ux * 0.8 - rx * 0.6, dz: uz * 0.8 - rz * 0.6 },   // forward-left
                    { dx: -ux, dz: -uz },                                    // straight back
                    { dx: rx, dz: rz },                                      // strafe right
                    { dx: ux, dz: uz },                                      // straight forward
                    { dx: -rx, dz: -rz },                                    // strafe left
                ];
                let picked = null;
                for (let tries = 0; tries < patterns.length; tries++) {
                    const raw = patterns[(this._moveCycle + tries) % patterns.length];
                    const len = Math.hypot(raw.dx, raw.dz);
                    if (len < 1e-3) continue;
                    const ndx = raw.dx / len;
                    const ndz = raw.dz / len;
                    // Avoid moving even closer if already near minimum, or further if near outer reach
                    const proj = ndx * ux + ndz * uz;
                    if (proj > 0.35 && hDist < this.idealMiningDist - 0.15) continue;
                    if (proj < -0.35 && hDist > this.idealMiningDist + 0.35) continue;
                    if (
                        isMicroStepSafe(px, py, pz, ndx, ndz, shiftOnMove) &&
                        this._wouldKeepTargetVisible(px, py, pz, ndx, ndz, aim, shiftOnMove)
                    ) {
                        picked = { dx: ndx, dz: ndz };
                        break;
                    }
                }
                if (picked) {
                    this._moveDir = picked;
                    this._moveBurstTicks = 10 + (this._moveCycle % 5) * 2; // 10..18 ticks of smooth movement
                    desiredDir = picked;
                    useShift = shiftOnMove;
                }
                const jitter = ((this._moveCycle * 7) % 9) - 4;
                this._moveCooldownTicks = Math.max(8, this.moveRhythmTicks + jitter);
            }
        }

        // Maintain sustained, realistic crouch duration instead of brief shift-tapping
        if (!shiftOnMove) {
            this._sneakHoldLeft = 0;
        } else if (desiredDir && useShift) {
            const holdJitter = ((this._moveCycle * 5) % 13) - 6;
            const targetHold = Math.max(15, this.sneakHoldTicks + holdJitter);
            if (this._sneakHoldLeft < targetHold) this._sneakHoldLeft = targetHold;
        } else if (this._sneakHoldLeft > 0) {
            this._sneakHoldLeft--;
        }

        const holdShiftNow = alwaysSneak || (shiftOnMove && canSneak && this._sneakHoldLeft > 0);

        if (desiredDir) {
            MovementController.setWalkTowards(tok, px + desiredDir.dx * 2.0, pz + desiredDir.dz * 2.0, {
                sprint: false,
                jump: false,
                sneak: useShift || holdShiftNow,
            });
            MovementController.setKey(tok, 'leftclick', true);
        } else {
            MovementController.setKeys(tok, {
                w: false,
                s: false,
                a: false,
                d: false,
                space: false,
                sprint: false,
                shift: holdShiftNow,
                leftclick: true,
            });
        }
    }

    _ensureDirectLeases() {
        if (this._leases.rotation && !RotationController.isOwner(this._leases.rotation)) {
            this._leases.rotation = null;
        }
        if (this._leases.movement && !MovementController.isOwner(this._leases.movement)) {
            this._leases.movement = null;
        }
        const rotTok = this._leases.rotation || this.acquireRotation(46);
        const movTok = this._leases.movement || this.acquireMovement(46);
        return !!(rotTok && movTok);
    }

    _stopPathing() {
        if (this._pathing && this._pfToken) {
            PathfinderService.cancel(this._pfToken);
        }
        this._pathing = false;
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (Client.isInGui() && !Client.isInChat()) {
            if (this._leases.movement) MovementController.stop(this._leases.movement);
            return;
        }

        const now = Date.now();
        this._pruneFailedBlocks(now);

        // Clean multi-tick pickaxe ability sequence with optional Blue Cheese Goblin Omelette swap
        if (this._abilityStage > 0) {
            if (this._leases.movement) MovementController.setKey(this._leases.movement, 'leftclick', false);
            if (this._abilityStage === 1) {
                if (this._abilityBcSlot >= 0 && this._abilityBcSlot !== this._abilityPrevSlot) {
                    const hb = this._leases.hotbar || this.acquireHotbar(48);
                    if (hb) HotbarController.selectSlot(hb, this._abilityBcSlot);
                }
                this._abilityStage = 2;
                return;
            }
            if (this._abilityStage === 2) {
                const mov = this._leases.movement || this.acquireMovement(48);
                if (mov) useHeldItem();
                this._lastAbilityMs = now;
                if (this._abilityBcSlot >= 0 && this._abilityPrevSlot >= 0 && this._abilityBcSlot !== this._abilityPrevSlot) {
                    this._abilityStage = 3;
                } else {
                    this._abilityStage = 0;
                    this._abilityPrevSlot = -1;
                    this._abilityBcSlot = -1;
                }
                return;
            }
            if (this._abilityStage === 3) {
                if (this._abilityPrevSlot >= 0) {
                    const hb = this._leases.hotbar || this.acquireHotbar(48);
                    if (hb) HotbarController.selectSlot(hb, this._abilityPrevSlot);
                }
                this._abilityStage = 0;
                this._abilityPrevSlot = -1;
                this._abilityBcSlot = -1;
                this.releaseHotbar(false);
                return;
            }
        }

        // Auto-equip mining tool if enabled (never freeze _onTick if hotbar lease is temporarily busy)
        if (this.autoEquipTool && !this._pathing) {
            const toolSlot = findMiningToolSlot();
            if (toolSlot >= 0 && Player.getHeldItemIndex() !== toolSlot) {
                const hb = this._leases.hotbar || this.acquireHotbar(46);
                if (hb) {
                    HotbarController.selectSlot(hb, toolSlot);
                    return;
                }
            }
        }

        if (this.autoAbility && (!this._pathing || Player.getHeldItemIndex() === findMiningToolSlot()) && now - this._lastAbilityMs > this.abilityCooldownSec * 1000) {
            const ability = String(WorldInfo.getPickaxeAbilityStatus() || '').toLowerCase();
            if (ability.includes('available') || ability.includes('ready')) {
                if (this._leases.movement) MovementController.setKey(this._leases.movement, 'leftclick', false);
                this._abilityPrevSlot = Number(Player.getHeldItemIndex());
                this._abilityBcSlot = this.blueCheeseSwap ? findBlueCheeseHotbarSlot() : -1;
                this._abilityStage = this._abilityBcSlot >= 0 && this._abilityBcSlot !== this._abilityPrevSlot ? 1 : 2;
                return;
            }
        }

        // Pause mining cleanly when a block transforms in-place (e.g. Mithril -> Titanium)
        if (this._releaseClickTicks > 0) {
            this._releaseClickTicks--;
            if (this._leases.movement) MovementController.setKey(this._leases.movement, 'leftclick', false);
            return;
        }

        // While PathfinderService is walking to a distant vein, poll for a reachable block only when grounded (never midair!)
        const onGround = isPlayerOnGround();
        if (this._pathing) {
            if (!PathfinderService.isActive()) {
                this._pathing = false;
            } else {
                const immediate = onGround ? this._findReachableBlock() : null;
                if (immediate) {
                    this._stopPathing();
                    this._approachTarget = null;
                    this._target = immediate;
                    this._targetReg = getBlockRegistryAt(immediate.x, immediate.y, immediate.z);
                    this._targetTicks = 0;
                    this._missLookTicks = 0;
                } else {
                    this.setState('MOVING_VEIN');
                    return;
                }
            }
        }

        // Validate current target block & check for in-place block transformation
        const allowed = this._getAllowedSet();
        if (this._target) {
            const curReg = getBlockRegistryAt(this._target.x, this._target.y, this._target.z);
            const targetKey = this._target.x + ',' + this._target.y + ',' + this._target.z;
            if (!allowed.has(curReg)) {
                this._lastBroken = this._target;
                this._lastBreakMs = now;
                this._consecutiveFailedBlocks = 0;
                // Finished mining another block -> unlock any deferred Titanium so it gets mined next!
                if (this._deferredTitaniumKey && targetKey !== this._deferredTitaniumKey) {
                    this._deferredTitaniumKey = null;
                }
                this._clearCurrentTarget();
            } else if (this._targetReg && this._targetReg !== curReg) {
                // Block transformed in-place (e.g. Mithril -> Titanium): mine 1 other block first before breaking this Titanium
                const becameTitanium = curReg === 'minecraft:polished_diorite';
                if (becameTitanium) {
                    const otherBlock = this._findReachableBlock(targetKey);
                    if (otherBlock) {
                        this._deferredTitaniumKey = targetKey;
                        this._lastBroken = this._target;
                        this._clearCurrentTarget();
                        this._target = otherBlock;
                        this._targetReg = getBlockRegistryAt(otherBlock.x, otherBlock.y, otherBlock.z);
                        this._target.isTitanium = this._targetReg === 'minecraft:polished_diorite';
                        return;
                    }
                    // No other reachable block exists -> keep holding left-click and mine Titanium directly
                    this._deferredTitaniumKey = null;
                }
                this._targetReg = curReg;
                this._target.isTitanium = becameTitanium;
                this._targetTicks = 0;
                this._missLookTicks = 0;
                this._precisionAim = null;
                if (becameTitanium && !this.preferTitanium && this.materialGroup === 'Mithril') {
                    this._clearCurrentTarget();
                }
                return;
            } else if (onGround) {
                const verified = findVerifiedAimPoint(this._target.x, this._target.y, this._target.z, this.reach, this._target.aimPoint, null);
                if (!verified) {
                    this._clearCurrentTarget();
                } else {
                    this._target.aimPoint = verified;
                }
            }
        }

        // Immediately switch to freshly spawned Titanium every 4 ticks when grounded & mining Mithril (never midair!)
        if (onGround && this._target && this.preferTitanium && this.materialGroup === 'Mithril' && !this._target.isTitanium) {
            this._titCheckTick++;
            if (this._titCheckTick >= 4) {
                this._titCheckTick = 0;
                const tit = this._pickReachableFrom(
                    this._collectBlocks(MATERIAL_BLOCK_TYPES.Titanium, Math.ceil(this.reach) + 1, -2, Math.ceil(this.reach) + 1, this._deferredTitaniumKey)
                );
                if (tit) {
                    tit.isTitanium = true;
                    this._target = tit;
                    this._targetReg = 'minecraft:polished_diorite';
                    this._targetTicks = 0;
                    this._missLookTicks = 0;
                    this._precisionAim = null;
                }
            }
        }

        // Never acquire a new block target while midair — wait until grounded so jumps don't pick unreachable blocks!
        if (!this._target && onGround) {
            let next = this._findReachableBlock();
            if (!next && this._deferredTitaniumKey) {
                // Only the deferred Titanium remains in reach -> clear deferral and mine it
                this._deferredTitaniumKey = null;
                next = this._findReachableBlock(null);
            }
            if (next) {
                const sameSpotAsLast =
                    this._lastBroken &&
                    this._lastBroken.x === next.x &&
                    this._lastBroken.y === next.y &&
                    this._lastBroken.z === next.z;
                const nextReg = getBlockRegistryAt(next.x, next.y, next.z);
                // If the block we just finished breaking immediately respawned as Titanium, mine 1 other block first if available
                if (sameSpotAsLast && nextReg === 'minecraft:polished_diorite') {
                    const titKey = next.x + ',' + next.y + ',' + next.z;
                    const alt = this._findReachableBlock(titKey);
                    if (alt) {
                        this._deferredTitaniumKey = titKey;
                        next = alt;
                    } else {
                        this._approachTarget = null;
                        this._target = next;
                        this._targetReg = nextReg;
                        this._target.isTitanium = true;
                        this._targetTicks = 0;
                        this._missLookTicks = 0;
                        this._precisionAim = null;
                        return;
                    }
                }
                const chosenReg = getBlockRegistryAt(next.x, next.y, next.z);
                this._approachTarget = null;
                this._target = next;
                this._targetReg = chosenReg;
                this._target.isTitanium = chosenReg === 'minecraft:polished_diorite';
                this._targetTicks = 0;
                this._missLookTicks = 0;
                this._precisionAim = null;
            }
        }

        // CASE 1: We have a verified reachable block -> stand still, aim cleanly, and mine!
        if (this._target) {
            if (!this._ensureDirectLeases()) return;

            this._targetTicks++;
            const looking = Player.lookingAt();
            const isLookingAtTarget =
                looking &&
                typeof looking.getX === 'function' &&
                Math.floor(Number(looking.getX())) === this._target.x &&
                Math.floor(Number(looking.getY())) === this._target.y &&
                Math.floor(Number(looking.getZ())) === this._target.z;

            if (isLookingAtTarget || !onGround) this._missLookTicks = 0;
            else this._missLookTicks++;

            // Re-evaluate visible faces quickly if crosshair misses the target (8 ticks), block stalls, or no block broke for 10s
            const missedCrosshair = this._missLookTicks >= 8;
            const stalledOnBlock = this._targetTicks >= this.stallTimeoutTicks;
            const noBreakWatchdog = this._lastBreakMs > 0 && now - this._lastBreakMs >= 10000;
            if (missedCrosshair || stalledOnBlock || noBreakWatchdog) {
                if (this._target.aimPoint) this._failedAims.push(this._target.aimPoint);
                const visiblePoint = !noBreakWatchdog
                    ? findBestVisibleFacePoint(
                          this._target.x,
                          this._target.y,
                          this._target.z,
                          this.reach,
                          this._failedAims
                      )
                    : null;

                if (visiblePoint && this._reaimAttempts < 1) {
                    this._reaimAttempts++;
                    this._target.aimPoint = visiblePoint;
                    this._missLookTicks = 0;
                    this._targetTicks = Math.min(this._targetTicks, Math.floor(this.stallTimeoutTicks * 0.5));
                    this._precisionAim = null;
                    this._snapDirectTicks = 6;
                    // Aim cleanly at the newly verified visible face point without violent speed spikes
                    RotationController.updateVector(this._leases.rotation, visiblePoint, {
                        speed: Math.min(680, BaseProfile.getRotationSpeed() * Math.max(1.15, this.rotSpeedMult * 1.15)),
                        smooth: true,
                        responsiveness: 9.5,
                        damping: 22.0,
                        deadzone: 0.08,
                        continuous: true,
                    });
                } else {
                    const key = this._target.x + ',' + this._target.y + ',' + this._target.z;
                    this._failedBlocks.set(key, now + 60000);
                    this._consecutiveFailedBlocks++;
                    this._lastBreakMs = now;
                    this._clearCurrentTarget();
                    return;
                }
            }

            let aim = this._target.aimPoint || findBestVisibleFacePoint(this._target.x, this._target.y, this._target.z, this.reach, this._failedAims) || BlockPicker.resolveAimPoint(this._target, this.aimPointMode);
            if (
                this.precisionMiner &&
                this._precisionAim &&
                this._precisionAim.expiresAt > now &&
                this._precisionAim.tx === this._target.x &&
                this._precisionAim.ty === this._target.y &&
                this._precisionAim.tz === this._target.z
            ) {
                aim = this._precisionAim;
            }

            this.setState('MINING');
            const directSnap = this._snapDirectTicks > 0;
            if (directSnap) this._snapDirectTicks--;
            RotationController.updateVector(this._leases.rotation, aim, {
                glide: directSnap ? 0 : 24, // from block to block in one swing
                speed: directSnap
                    ? Math.min(680, BaseProfile.getRotationSpeed() * Math.max(1.15, this.rotSpeedMult * 1.15))
                    : BaseProfile.getRotationSpeed() * this.rotSpeedMult,
                smooth: true,
                responsiveness: directSnap ? 9.5 : undefined,
                damping: directSnap ? 22.0 : undefined,
                deadzone: directSnap ? 0.08 : 0.25,
                continuous: true,
            });

            this._applyMiningMovement(aim);
            this._approachStallTicks = 0;
            this._approachLastPos = null;
            return;
        }

        // CASE 2: No reachable blocks -> Vein Movement (walk or pathfind to standable floor next to the nearest vein!)
        if (this.veinMovement) {
            if (!this._approachTarget) {
                if (onGround) {
                    this._approachTarget = this._findApproachBlock();
                    this._approachStallTicks = 0;
                    this._approachLastPos = null;
                }
            } else if (onGround) {
                const reg = getBlockRegistryAt(this._approachTarget.x, this._approachTarget.y, this._approachTarget.z);
                if (!allowed.has(reg)) {
                    this._approachTarget = this._findApproachBlock();
                    this._approachStallTicks = 0;
                    this._approachLastPos = null;
                }
            }

            if (this._approachTarget) {
                const px = Number(Player.getX());
                const py = Number(Player.getY());
                const pz = Number(Player.getZ());
                const tx = this._approachTarget.x + 0.5;
                const ty = this._approachTarget.y + 0.5;
                const tz = this._approachTarget.z + 0.5;
                const hDist = Math.hypot(tx - px, tz - pz);
                const yDiff = Math.abs(this._approachTarget.y - py);

                // The block we stand on can't be mined (Avoid Feet Block) or walked to: step beside it.
                if (this.avoidFeetBlock && isUnderFeet(this._approachTarget, px, py, pz)) {
                    const side = [[1, 0], [-1, 0], [0, 1], [0, -1]]
                        .map(([dx, dz]) => ({ x: this._approachTarget.x + 0.5 + dx, z: this._approachTarget.z + 0.5 + dz }))
                        .find((s) => isStepAheadSafe(px, py, pz, s.x, s.z));
                    if (side && this._ensureDirectLeases()) {
                        this.setState('MOVING_VEIN');
                        MovementController.setWalkTowards(this._leases.movement, side.x, side.z, { sprint: false, jump: false, sneak: false });
                        MovementController.setKey(this._leases.movement, 'leftclick', false);
                        return;
                    }
                    if (!side) {
                        this._failedBlocks.set(this._approachTarget.x + ',' + this._approachTarget.y + ',' + this._approachTarget.z, now + this._skipMs());
                        this._approachTarget = null;
                        return;
                    }
                }

                // Track whether direct close-walking is making progress; if snagged on a wall/pit, escalate to PathfinderService
                if (this._approachLastPos) {
                    const moved = Math.hypot(px - this._approachLastPos.x, pz - this._approachLastPos.z);
                    if (moved < 0.05) this._approachStallTicks++;
                    else this._approachStallTicks = 0;
                }
                this._approachLastPos = { x: px, y: py, z: pz };

                const needPathfinder =
                    this.usePathfinderForFar &&
                    (hDist > 5.5 || yDiff > 2.0 || this._approachStallTicks >= 12 || !isStepAheadSafe(px, py, pz, tx, tz));

                if (needPathfinder && now - this._lastPathMs >= 150) {
                    const standSpots = findStandableSpotsNearBlock(this._approachTarget.x, this._approachTarget.y, this._approachTarget.z, this.reach);
                    if (standSpots.length === 0) {
                        this._failedBlocks.set(this._approachTarget.x + ',' + this._approachTarget.y + ',' + this._approachTarget.z, now + this._skipMs());
                        this._approachTarget = null;
                        this._approachStallTicks = 0;
                        return;
                    }

                    this.releaseMovement();
                    this.releaseRotation();
                    if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 48);
                    if (this._pfToken) {
                        this.setState('MOVING_VEIN');
                        const runId = (this._pathRunId = (this._pathRunId || 0) + 1);
                        this._pathing = true;
                        this._lastPathMs = now;
                        this._approachStallTicks = 0;
                        const session = this.getSessionToken();
                        const goalBlock = this._approachTarget;
                        PathfinderService.findPath(this._pfToken, standSpots, {
                            arrivalRadius: 1.8,
                            lookAt: () => ({ x: goalBlock.x + 0.5, y: goalBlock.y + 0.5, z: goalBlock.z + 0.5 }),
                            until: () => !!findVerifiedAimPoint(goalBlock.x, goalBlock.y, goalBlock.z, this.reach - 0.3, null, null),
                        })
                            .then((res) => {
                                if (runId !== this._pathRunId || !this.isSessionValid(session)) return;
                                if (res && res.success) {
                                    this._lastBroken = goalBlock; // begin with the one we look at
                                    // There, and still out of reach: the next one at once, instead of standing in front of it.
                                    if (res.reason !== 'in_reach' && !findVerifiedAimPoint(goalBlock.x, goalBlock.y, goalBlock.z, this.reach, null, null)) {
                                        this._failedBlocks.set(goalBlock.x + ',' + goalBlock.y + ',' + goalBlock.z, Date.now() + this._skipMs());
                                        this._approachTarget = null;
                                    }
                                }
                                if (!res || !res.success) {
                                    this._failedBlocks.set(goalBlock.x + ',' + goalBlock.y + ',' + goalBlock.z, Date.now() + this._skipMs());
                                    this._approachTarget = null;
                                }
                            })
                            .catch(() => {})
                            .finally(() => {
                                if (runId !== this._pathRunId || !this.isSessionValid(session)) return;
                                this._pathing = false;
                                this._lastPathMs = Date.now();
                            });
                        return;
                    }
                }

                // Close clear vein approach: look smoothly at the vein and walk/step-jump directly toward it!
                if (this._ensureDirectLeases()) {
                    this.setState('MOVING_VEIN');
                    RotationController.updateVector(this._leases.rotation, { x: tx, y: ty, z: tz }, {
                        speed: BaseProfile.getRotationSpeed() * this.rotSpeedMult,
                        smooth: true,
                        deadzone: 0.6,
                        continuous: true,
                    });
                    const aimYaw = -(Math.atan2(tx - px, tz - pz) * (180 / Math.PI));
                    const yawErr = Math.abs(normalizeAngle(aimYaw - Number(Player.getYaw())));
                    const closeSneak = hDist <= 4.0 && this._sneaksOnMove();
                    const jumpNeeded = !closeSneak && hasForwardStepObstacle(px, py, pz, tx, tz) && this._approachTarget.y >= Math.floor(py) + 1;
                    MovementController.setWalkTowards(this._leases.movement, tx, tz, {
                        sprint: !closeSneak && hDist > 4.5 && yawErr <= 30,
                        jump: jumpNeeded,
                        sneak: closeSneak,
                    });
                    MovementController.setKey(this._leases.movement, 'leftclick', false);
                    return;
                }
            }
        }

        // CASE 3: Nothing in reach or approach radius -> stop mining keys and report SCANNING
        if (this._leases.movement) MovementController.stop(this._leases.movement);
        this.setState('SCANNING');
    }

    _render() {
        if (!this.renderTarget || !isWorldReady()) return;
        if (this._target) {
            const isTit = this._target.isTitanium === true;
            EliteVisuals.drawSmoothTargetBox('mining_target', this._target.x, this._target.y, this._target.z, {
                overrideRgb: isTit ? [251, 191, 36] : null,
                label: isTit ? 'TITANIUM' : null,
            });
            if (this.precisionMiner && this._precisionAim && this._precisionAim.expiresAt > Date.now()) {
                const pPos = new MCVec3(this._precisionAim.x, this._precisionAim.y, this._precisionAim.z);
                Render3D.drawSizedBoxes([pPos], 0.24, 0.24, 0.24, new RenderColor(52, 211, 153, 120), false, 1, false);
                Render3D.drawSizedBoxes([pPos], 0.14, 0.14, 0.14, PRECISION_COLOR, true, 2, false);
            }
        } else if (this._approachTarget) {
            EliteVisuals.drawSmoothTargetBox('mining_approach', this._approachTarget.x, this._approachTarget.y, this._approachTarget.z, {
                overrideRgb: [250, 204, 21],
                label: 'NEXT VEIN',
            });
        }
    }
}

export const MiningBot = new MiningBotModule();
