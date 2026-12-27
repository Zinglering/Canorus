// V6 GlaciteMineshaftMacro: Enters spawned Glacite Mineshaft portals, explores the shaft,
// pathfinds to Frozen Corpses (Lapis, Tungsten, Umber, Vanguard), claims them with legit
// client left/right clicks, and warps back to /warp camp when done (integrates with GlaciteCommissionMacro).

import { BaseProfile } from '../../config/BaseProfile';
import {
    ArmorStandEntity,
    MCBlockPos,
    MCVec3,
    getChatEventText,
    getEntityHelmetInfo,
    getItemDisplayName,
    getRawPlayer,
    getRawWorld,
    isAirBlock,
    isEntityInvisible,
    isPlayerOnGround,
    isWorldReady,
    moveMinecraftCursorToSlot,
    sendServerCommand,
    stripFormatting,
    useHeldItem
} from '../../core/Compat';
import { getContainerSnapshot } from '../../core/GuiSession';
import { humanTicks } from '../../core/Humanize';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { createDrive, createReach } from '../../navigation/ParkourDrive';
import { PathfinderService } from '../../navigation/PathfinderService';
import { getJumpLimits } from '../../navigation/SwiftService';
import { DiagnosticLogger } from '../../services/DiagnosticLogger';
import { EliteVisuals } from '../../services/EliteVisuals';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';
import { MiningBot, findVerifiedAimPoint } from './MiningBot';
import { createGemGoal, groupVeins, shaftGem } from './ShaftGems';
import { AIR, CLIMB, HAZARD, MINEABLE, SOLID, createRouteSearch } from './ShaftPath';

const STATE = {
    IDLE: 'IDLE',
    ENTERING_PORTAL: 'ENTERING_PORTAL',
    WAITING_ENTRY: 'WAITING_ENTRY',
    SCANNING_SHAFT: 'SCANNING_SHAFT',
    PATHING_CORPSE: 'PATHING_CORPSE',
    ROUTING: 'ROUTING',
    CLAIMING_CORPSE: 'CLAIMING_CORPSE',
    EXPLORING_SHAFT: 'EXPLORING_SHAFT',
    COMBAT_DODGE: 'COMBAT_DODGE',
    EXITING: 'EXITING',
    MINING_GEMS: 'MINING_GEMS',
};

// Exits that mean "the corpses are finished", after which a gemstone shaft is cleared and mined.
// Digging costs a lot more than walking, so a careful search looks at the whole shaft first. Rather a good way at once than the best one later.
const GEM_WEIGHT = 4;
const GEM_NODES = 8000;
const CORPSES_DONE = ['all_corpses_looted', 'no_more_corpses', 'exploration_complete', 'timeout'];
const CLEAR_RANGE = 48;
const CLEAR_MS = 30000; // hunting longer than this eats the Cold budget
const GEM_SHAFT_CORPSE_MS = 60000; // then stop on corpses and start mining

const MINESHAFT_ENEMY_REGEX = /glacite\s+(caver|mage|bowman|mutt|maniac|walker)|frozen\s+adventurer/i;

const WITHER_BLADE_KEYS = ['hyperion', 'astraea', 'valkyrie', 'scylla'];
const RANGED_RC_KEYS = [
    'spirit sceptre',
    'glacial scythe',
    'frozen scythe',
    'midas staff',
    'yeti sword',
    'aurora staff',
    'fire veil',
    'flower of truth',
    'bouquet of lies',
    'juju shortbow',
    'terminator',
    'shortbow',
    'bow',
];
const MELEE_KEYS = [
    'dark claymore',
    "giant's sword",
    'shadow fury',
    'livid dagger',
    'felthorn reaper',
    'daedalus',
    'aspect of the dragons',
    'bouquet',
    'sword',
    'katana',
    'reaper falchion',
    'axe of the shredded',
    'blade',
    'claymore',
    'dagger',
    'gauntlet',
];

function classifyHotbarWeapon(slotOverride) {
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return { slot: -1, kind: 'melee' };

        const inspectSlot = (s) => {
            const name = getItemDisplayName(inv.getStackInSlot(s)).toLowerCase();
            if (!name) return null;
            for (let i = 0; i < WITHER_BLADE_KEYS.length; i++) {
                if (name.includes(WITHER_BLADE_KEYS[i])) return { slot: s, kind: 'wither', name };
            }
            for (let i = 0; i < RANGED_RC_KEYS.length; i++) {
                if (name.includes(RANGED_RC_KEYS[i])) return { slot: s, kind: 'ranged', name };
            }
            for (let i = 0; i < MELEE_KEYS.length; i++) {
                if (name.includes(MELEE_KEYS[i])) return { slot: s, kind: 'melee', name };
            }
            return { slot: s, kind: 'melee', name };
        };

        if (Number.isFinite(slotOverride) && slotOverride >= 1 && slotOverride <= 9) {
            const picked = inspectSlot(slotOverride - 1);
            if (picked) return picked;
        }

        let bestRanged = null;
        let bestMelee = null;
        for (let s = 0; s < 9; s++) {
            const name = getItemDisplayName(inv.getStackInSlot(s)).toLowerCase();
            if (!name || name.includes('drill') || name.includes('pickaxe') || name.includes('pigeon') || name.includes('abiphone')) {
                continue;
            }
            for (let i = 0; i < WITHER_BLADE_KEYS.length; i++) {
                if (name.includes(WITHER_BLADE_KEYS[i])) return { slot: s, kind: 'wither', name };
            }
            if (!bestRanged) {
                for (let i = 0; i < RANGED_RC_KEYS.length; i++) {
                    if (name.includes(RANGED_RC_KEYS[i])) {
                        bestRanged = { slot: s, kind: 'ranged', name };
                        break;
                    }
                }
            }
            if (!bestMelee) {
                for (let i = 0; i < MELEE_KEYS.length; i++) {
                    if (name.includes(MELEE_KEYS[i])) {
                        bestMelee = { slot: s, kind: 'melee', name };
                        break;
                    }
                }
            }
        }
        if (bestRanged) return bestRanged;
        if (bestMelee) return bestMelee;
    } catch (error) {}
    return { slot: -1, kind: 'melee' };
}

function getPlayerHealthRatio() {
    try {
        const raw = getRawPlayer();
        if (raw && typeof raw.getHealth === 'function' && typeof raw.getMaxHealth === 'function') {
            const hp = Number(raw.getHealth());
            const max = Number(raw.getMaxHealth());
            if (Number.isFinite(hp) && Number.isFinite(max) && max > 0) return hp / max;
        }
    } catch (error) {}
    return 1;
}

const SHAFT_MINEABLE_EXACT = new Set([
    'minecraft:packed_ice',
    'minecraft:ice',
    'minecraft:blue_ice',
    'minecraft:snow',
    'minecraft:snow_block',
    'minecraft:stone',
    'minecraft:cobblestone',
    'minecraft:infested_cobblestone',
    'minecraft:clay',
    'minecraft:terracotta',
    'minecraft:brown_terracotta',
    'minecraft:smooth_red_sandstone',
    'minecraft:prismarine',
    'minecraft:prismarine_bricks',
    'minecraft:dark_prismarine',
    'minecraft:polished_diorite',
    'minecraft:andesite',
    'minecraft:diorite',
    'minecraft:granite',
]);

function isShaftMineableReg(reg) {
    if (!reg) return false;
    if (SHAFT_MINEABLE_EXACT.has(reg)) return true;
    return reg.includes('stained_glass') || reg.includes('_wool') || reg.includes('_ore');
}

function getBlockRegAt(x, y, z) {
    try {
        const b = World.getBlockAt(x, y, z);
        const t = b ? b.type : null;
        return t && typeof t.getRegistryName === 'function' ? String(t.getRegistryName() || '').toLowerCase() : '';
    } catch (error) {
        return '';
    }
}

function findMiningToolSlot() {
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
        const keywords = ['drill', 'gauntlet', 'pickaxe', 'pickonimbus'];
        for (let slot = 0; slot < 9; slot++) {
            const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
            if (!name) continue;
            for (let k = 0; k < keywords.length; k++) {
                if (name.includes(keywords[k])) return slot;
            }
        }
    } catch (error) {}
    return -1;
}

// The portal's name tag is not always what takes the click, so try around it.
const PORTAL_AIM_OFFSETS = [0.4, -0.6, -1.6, 1.2];

const CORPSE_COLORS = {
    Lapis: new RenderColor(56, 189, 248, 220),
    Tungsten: new RenderColor(203, 213, 225, 220),
    Umber: new RenderColor(217, 119, 6, 220),
    Vanguard: new RenderColor(250, 204, 21, 240),
    Unknown: new RenderColor(168, 85, 247, 210),
};

function hasLineOfSightToPoint(tx, ty, tz, from) {
    const world = getRawWorld();
    if (!world) return true;
    const px = from ? from.x : Number(Player.getX());
    const py = (from ? from.y : Number(Player.getY())) + 1.55;
    const pz = from ? from.z : Number(Player.getZ());
    const dx = tx - px;
    const dy = ty - py;
    const dz = tz - pz;
    const total = Math.hypot(dx, dy, dz);
    if (total < 0.6) return true;
    const ux = dx / total;
    const uy = dy / total;
    const uz = dz / total;
    const limit = total - 0.45;
    for (let s = 0.6; s <= limit; s += 0.45) {
        const bx = Math.floor(px + ux * s);
        const by = Math.floor(py + uy * s);
        const bz = Math.floor(pz + uz * s);
        if (!isPosPassable(world, bx, by, bz)) return false;
    }
    return true;
}

function dist3(ax, ay, az, bx, by, bz) {
    return Math.hypot(ax - bx, ay - by, az - bz);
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

function shaftCellAt(x, y, z) {
    const world = getRawWorld();
    const reg = getBlockRegAt(x, y, z);
    if (reg.includes('lava')) return HAZARD;
    if (reg.endsWith('ladder') || reg.includes('vine')) return CLIMB;
    if (isPosPassable(world, x, y, z)) return AIR;
    return isShaftMineableReg(reg) ? MINEABLE : SOLID;
}

const isSolidAt = (x, y, z) => {
    const c = shaftCellAt(x, y, z);
    return c === MINEABLE || c === SOLID;
};

// How high the block is: 1 for a full one, less for slabs and snow layers, 0 for nothing in the way.
function topAt(x, y, z) {
    if (!isSolidAt(x, y, z)) return 0;
    const world = getRawWorld();
    const pos = new MCBlockPos(x, y, z);
    const shape = world.getBlockState(pos).getCollisionShape(world, pos);
    return shape.isEmpty() ? 0 : Number(shape.bounds().maxY);
}

// The feet block we stand in: the one above the floor, slabs and snow layers included. Over an edge it is the one under a shoulder.
function standingCell() {
    const x = Number(Player.getX());
    const y = Math.ceil(Number(Player.getY()) - 0.01);
    const z = Number(Player.getZ());
    const under = [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3], [0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]]
        .map((o) => [Math.floor(x + o[0]), y, Math.floor(z + o[1])])
        .find((c) => isSolidAt(c[0], y - 1, c[2]) && !isSolidAt(c[0], y, c[2]));
    return under || [Math.floor(x), y, Math.floor(z)];
}

// How fast, high and steep we go right now: gear, pets and potions change it.
function readBody() {
    const player = getRawPlayer();
    const speed = Number(player.getSpeed()) / (player.isSprinting() ? 1.3 : 1);
    return { speed: speed > 0 ? speed : 0.1, jump: getJumpLimits().level, step: Number(player.maxUpStep()) || 0.6 };
}

// Saves the blocks around a failed route so it can be replayed offline: node tools/replay_shaft.mjs
function saveShaftSnapshot(start, target) {
    const min = [0, 1, 2].map((i) => Math.min(start[i], target[i]) - (i === 1 ? 10 : 24));
    const size = [0, 1, 2].map((i) => Math.min(i === 1 ? 64 : 80, Math.abs(start[i] - target[i]) + (i === 1 ? 24 : 48)));
    const palette = [];
    const index = new Map();
    const runs = [];
    for (let x = 0; x < size[0]; x++) {
        for (let y = 0; y < size[1]; y++) {
            for (let z = 0; z < size[2]; z++) {
                const key = getBlockRegAt(min[0] + x, min[1] + y, min[2] + z) + '|' + shaftCellAt(min[0] + x, min[1] + y, min[2] + z) + '|' + topAt(min[0] + x, min[1] + y, min[2] + z);
                let id = index.get(key);
                if (id === undefined) {
                    id = palette.push(key) - 1;
                    index.set(key, id);
                }
                const last = runs[runs.length - 1];
                if (last && last[0] === id) last[1]++;
                else runs.push([id, 1]);
            }
        }
    }
    FileLib.write('Canorus/dumps', 'shaft_snapshot.json', JSON.stringify({ start, target, min, size, palette, runs }));
}

function compareByDist(a, b) {
    return a.d - b.d;
}

// Vanilla entity reach is 3 blocks, measured from the eye to the armor stand's hitbox (not its feet).
function isInClickReach(x, y, z, lift, from) {
    if (lift === undefined) lift = 0; // no default parameters: the game drops them
    const px = from ? from.x : Number(Player.getX());
    const eyeY = (from ? from.y : Number(Player.getY())) + 1.62 + lift;
    const pz = from ? from.z : Number(Player.getZ());
    const nx = Math.max(x - 0.25, Math.min(x + 0.25, px));
    const ny = Math.max(y, Math.min(y + 1.975, eyeY));
    const nz = Math.max(z - 0.25, Math.min(z + 0.25, pz));
    return dist3(px, eyeY, pz, nx, ny, nz) <= 2.7;
}

// Is there ground a couple of steps toward (x, z)? Keeps a straight charge out of chasms.
function hasFloorToward(x, z) {
    const world = getRawWorld();
    const px = Number(Player.getX());
    const py = Math.floor(Number(Player.getY()));
    const pz = Number(Player.getZ());
    const len = Math.hypot(x - px, z - pz) || 1;
    // every() rather than a loop: each step gets fresh variables in the game's engine.
    return [1, 2].every((step) => {
        const bx = Math.floor(px + ((x - px) / len) * Math.min(step, len));
        const bz = Math.floor(pz + ((z - pz) / len) * Math.min(step, len));
        return !isPosPassable(world, bx, py - 1, bz) || !isPosPassable(world, bx, py - 2, bz) || !isPosPassable(world, bx, py - 3, bz);
    });
}

// Clickable from the ground, or (only for a corpse above us) from the top of a jump.
function canClaimFrom(c) {
    return isInClickReach(c.x, c.y, c.z) || (c.y > Number(Player.getY()) && isInClickReach(c.x, c.y, c.z, 1.1));
}

// Close enough to be worth looking and clicking, whatever the reach estimate says; the server has the final word.
function isNearCorpse(c) {
    return dist3(Number(Player.getX()), Number(Player.getY()) + 1.62, Number(Player.getZ()), c.x, c.y + 1.1, c.z) <= 4;
}

function findStandableSpotsNear(tx, ty, tz, radius, preferredDist) {
    if (preferredDist === undefined) preferredDist = 2.0; // no default parameters: the game drops them
    const world = getRawWorld();
    if (!world) return [[Math.floor(tx), Math.floor(ty) - 1, Math.floor(tz)]];
    const bx = Math.floor(tx);
    const by = Math.floor(ty);
    const bz = Math.floor(tz);
    const r = Math.max(2, Math.min(4, Math.floor(radius || 3)));
    const spots = [];

    for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
            for (let dy = -2; dy <= 1; dy++) {
                const sx = bx + dx;
                const sy = by + dy;
                const sz = bz + dz;
                if (isPosPassable(world, sx, sy, sz)) continue;
                if (!isPosPassable(world, sx, sy + 1, sz) || !isPosPassable(world, sx, sy + 2, sz)) continue;
                const d = Math.hypot(sx + 0.5 - tx, sy + 1 - ty, sz + 0.5 - tz);
                if (d < 0.7 || d > 3.6) continue;
                spots.push({ x: sx, y: sy, z: sz, d: Math.abs(d - preferredDist) });
            }
        }
    }

    spots.sort(compareByDist);
    const out = [];
    for (let i = 0; i < Math.min(6, spots.length); i++) {
        out.push([spots[i].x, spots[i].y, spots[i].z]);
    }
    return out.length > 0 ? out : [[bx, by - 1, bz]];
}

function hasItemInInventory(keywordLower) {
    try {
        const inv = Player.getInventory();
        if (!inv) return false;
        const size = typeof inv.getSize === 'function' ? Number(inv.getSize()) : 36;
        for (let slot = 0; slot < size; slot++) {
            const stack = typeof inv.getStackInSlot === 'function' ? inv.getStackInSlot(slot) : null;
            if (!stack) continue;
            const name = getItemDisplayName(stack).toLowerCase();
            if (name && name.includes(keywordLower)) return true;
        }
    } catch (error) {}
    return false;
}

function classifyCorpseFromHelmet(helmet) {
    if (!helmet || !helmet.hasHelmet) return null;
    const text = (String(helmet.name || '') + ' ' + String(helmet.reg || '')).toLowerCase();
    if (text.includes('vanguard') || text.includes('skeleton')) return 'Vanguard';
    if (text.includes('lapis') || text.includes('blue')) return 'Lapis';
    if (text.includes('mineral') || text.includes('tungsten') || text.includes('iron')) return 'Tungsten';
    if (text.includes('yog') || text.includes('umber') || text.includes('orange') || text.includes('leather')) return 'Umber';
    return 'Unknown';
}

function readColdLevel() {
    const sb = WorldInfo.getScoreboardLines();
    for (let i = 0; i < sb.length; i++) {
        const clean = String(sb[i] || '').replace(/[^\x20-\x7E]/g, ' ');
        const m = clean.match(/Cold:\s*-?(\d+)/i);
        if (m) return Math.max(0, Number(m[1]) || 0);
    }
    const tab = WorldInfo.getTabLines();
    for (let i = 0; i < tab.length; i++) {
        const clean = String(tab[i] || '').replace(/[^\x20-\x7E]/g, ' ');
        const m = clean.match(/Cold:\s*-?(\d+)/i);
        if (m) return Math.max(0, Number(m[1]) || 0);
    }
    return 0;
}

function parseTabCorpses() {
    const tab = WorldInfo.getTabLines();
    let inSection = false;
    const out = [];
    for (let i = 0; i < tab.length; i++) {
        const line = stripFormatting(tab[i] || '').trim();
        const lower = line.toLowerCase();
        if (lower.includes('frozen corpses')) {
            inSection = true;
            continue;
        }
        if (!inSection) continue;
        if (!line) {
            if (out.length > 0) break;
            continue;
        }
        const m = line.match(/^(Lapis|Tungsten|Umber|Vanguard)\s*:\s*(NOT LOOTED|LOOTED)/i);
        if (m) {
            const rawType = m[1].toLowerCase();
            const type =
                rawType === 'lapis'
                    ? 'Lapis'
                    : rawType === 'tungsten'
                    ? 'Tungsten'
                    : rawType === 'umber'
                    ? 'Umber'
                    : 'Vanguard';
            out.push({ type, looted: m[2].toUpperCase() === 'LOOTED' });
        } else if (out.length > 0 && !lower.includes('corpse')) {
            break;
        }
    }
    return out;
}

function isInMineshaftArea() {
    if (!isWorldReady()) return false;
    const area = String(WorldInfo.getArea() || '').toLowerCase();
    const sub = String(WorldInfo.getSubArea() || '').toLowerCase();
    return area.includes('mineshaft') || sub.includes('mineshaft');
}

class GlaciteMineshaftMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Glacite Mineshaft Macro',
            subcategory: 'Mining',
            description: 'Enters Glacite Mineshafts, walks to the frozen corpses, claims them and warps back.',
            tooltip: 'Works on its own in a mineshaft, or is started by the other Glacite macros.',
            theme: '#a855f7',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.bindToggleKey();

        this.claimLapis = true;
        this.claimTungsten = true;
        this.claimUmber = true;
        this.claimVanguard = true;
        this.exitColdThreshold = 82;
        this.maxShaftSeconds = 95;
        this.mineBlockedCorpses = true;
        this.dodgeAndKillEnemies = true;
        this.combatWeaponSlot = 0;
        this.enemyEngageRange = 12;
        this.escapeHpPercent = 40;
        this.partyWarpOnEntry = true;
        this.autoWarpCampOnDone = true;
        this.renderCorpses = true;
        this.mineGems = true;
        this._gem = null;
        this._badSteps = new Set();

        this._shaftEnteredAt = 0;
        this._entryOrigin = null;
        this._portalStartedAt = 0;
        this._portalTarget = null;
        this._portalClicks = 0;
        this._leftShaftAt = 0;
        this._activeCorpse = null;
        this._claimStartedAt = 0;
        this._routeAttempts = 0;
        this._route = null;
        this._onlyCloseUntil = 0;
        this._lastClickAt = 0;
        this._clickLeft = false;
        this._lastAbilityMs = 0;
        this._nudgeTicks = 0;
        this._nudgeLast = null;
        this._claimedKeys = new Set();
        this._retryAt = new Map();
        this._failCounts = new Map();
        this._snapshotSaved = false;
        this._wanted = null;
        this._lastHopAt = 0;
        this._visitedExploreSpots = [];
        this._exploreStepCount = 0;
        this._corpsesClaimed = 0;
        this._enemiesKilled = 0;
        this._lastEnemyList = [];
        this._combatStartedAt = 0;
        this._combatLastAttackAt = 0;
        this._combatStrafeDir = 1;
        this._combatStrafeFlipAt = 0;
        this._combatTargetPos = null;
        this._combatPrevTargetPos = null;
        this._pfToken = null;
        this._pathInFlight = false;
        this._pathGen = 0;
        this._pauseTicks = 0;
        this._exitSentAt = 0;
        this._pendingExitWarpAt = 0;
        this._pWarpAt = 0;
        this._lastCorpseScanList = [];
        this._scanWaitTicks = 0;
        this._resumeCallback = null;

        this.addToggle('Claim Lapis Corpses', (v) => (this.claimLapis = !!v), 'Claims free Lapis Frozen Corpses (no key required).', true);
        this.addToggle('Claim Tungsten Corpses', (v) => (this.claimTungsten = !!v), 'Claims Tungsten Corpses whenever you have a Tungsten Key in inventory.', true);
        this.addToggle('Claim Umber Corpses', (v) => (this.claimUmber = !!v), 'Claims Umber Corpses whenever you have an Umber Key in inventory.', true);
        this.addToggle('Claim Vanguard Corpses', (v) => (this.claimVanguard = !!v), 'Claims Vanguard Corpses whenever you have a Skeleton Key in inventory.', true);
        this.addToggle('Dodge & Kill Enemies', (v) => (this.dodgeAndKillEnemies = !!v), 'Actively dodges Glacite Cavers/Mages/Bowmen/Mutts and kites them safely without getting hit.', true);
        this.addSlider('Combat Weapon Slot', 0, 9, 0, (v) => (this.combatWeaponSlot = Math.max(0, Math.min(9, Math.floor(Number(v) || 0)))), 'Hotbar slot (1-9) for your Mineshaft weapon, or 0 for Auto-Detect (prefers Wither Blade -> Ranged -> Melee).');
        this.addSlider('Enemy Engage Range', 6, 20, 12, (v) => (this.enemyEngageRange = Math.max(6, Math.min(20, Math.floor(Number(v) || 12)))), 'Distance (blocks) at which the macro switches to dodge & kill mode.');
        this.addSlider('Emergency Escape HP %', 15, 75, 40, (v) => (this.escapeHpPercent = Math.max(15, Math.min(75, Math.floor(Number(v) || 40)))), 'Immediately runs /warp camp if your health drops below this percentage.');
        this.addSlider('Exit Cold Threshold', 40, 95, 82, (v) => (this.exitColdThreshold = Math.max(40, Math.min(95, Math.floor(Number(v) || 82)))), 'Exits the Mineshaft via /warp camp if Cold reaches this level.');
        this.addSlider('Max Shaft Time (s)', 30, 240, 95, (v) => (this.maxShaftSeconds = Math.max(30, Math.min(240, Math.floor(Number(v) || 95)))), 'Safety timeout before exiting the Mineshaft.');
        this.addToggle('Mine Blocks To Corpse', (v) => (this.mineBlockedCorpses = !!v), 'Automatically mines Glacite/Gemstone/Umber/Tungsten blocks obstructing a buried or walled-off Frozen Corpse.', true);
        this.addToggle('Clear & Mine Gemstone Shafts', (v) => (this.mineGems = !!v), 'In a gemstone shaft: after the corpses, kills the mobs and mines every vein until Cold reaches the exit threshold.', true);
        this.addToggle('Party Warp On Entry', (v) => (this.partyWarpOnEntry = !!v), 'Runs /p warp ~2.6-4.0s after entering a Mineshaft so party members join naturally.', true);
        this.addToggle('Auto /warp camp When Done', (v) => (this.autoWarpCampOnDone = !!v), 'Warps back to Dwarven Base Camp with a short natural delay once all claimable corpses are looted.', true);
        this.addToggle('Render Corpse ESP', (v) => (this.renderCorpses = !!v), 'Draws 3D boxes on unclaimed Frozen Corpses inside Mineshafts.', true);

        this.on('tick', () => this._onTick());
        this.on('chat', (event) => this._onChat(event));
        this.on('worldLoad', () => this._onWorldLoad());
        this.skyblockEvent('death', () => {
            if (!this.enabled) return;
            this._finishAndExit('died');
        });
        this.render3D(() => this._render());
    }

    _resetRuntime() {
        this._shaftEnteredAt = 0;
        this._entryOrigin = null;
        this._portalStartedAt = 0;
        this._portalTarget = null;
        this._portalClicks = 0;
        this._leftShaftAt = 0;
        this._activeCorpse = null;
        this._claimStartedAt = 0;
        this._routeAttempts = 0;
        this._route = null;
        this._onlyCloseUntil = 0;
        this._lastClickAt = 0;
        this._clickLeft = false;
        this._lastAbilityMs = 0;
        this._nudgeTicks = 0;
        this._nudgeLast = null;
        this._claimedKeys.clear();
        this._retryAt.clear();
        this._wanted = null;
        this._visitedExploreSpots = [];
        this._exploreStepCount = 0;
        this._pathInFlight = false;
        this._pathGen = (this._pathGen || 0) + 1;
        this._pauseTicks = 0;
        this._exitSentAt = 0;
        this._pendingExitWarpAt = 0;
        this._pWarpAt = 0;
        this._lastCorpseScanList = [];
        this._lastEnemyList = [];
        this._combatStartedAt = 0;
        this._combatLastAttackAt = 0;
        this._combatTargetPos = null;
        this._combatPrevTargetPos = null;
        this._lastCombatPathAt = 0;
        this._scanWaitTicks = 0;
        this._stopGemMining();
        this._gem = null;
    }

    _releasePath() {
        this._pathGen = (this._pathGen || 0) + 1;
        this._pathInFlight = false;
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
    }

    startForCommission(onResumeCallback) {
        if (!this.enabled) {
            this.toggle(true);
        }
        this._resumeCallback = typeof onResumeCallback === 'function' ? onResumeCallback : null;
    }

    _invokeResumeIfNeeded() {
        const cb = this._resumeCallback;
        this._resumeCallback = null;
        if (typeof cb === 'function') {
            try {
                cb();
            } catch (error) {}
        }
    }

    onEnable() {
        this._resetRuntime();
        this.requestUngrab();
        if (isInMineshaftArea()) {
            this._onEnteredMineshaft();
        } else {
            this._portalStartedAt = Date.now();
            this.setState(STATE.ENTERING_PORTAL);
            this.message('&dEnabled — looking for Glacite Mineshaft portal to enter...');
        }
    }

    onDisable() {
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        this.releaseHotbar(false);
        this._resetRuntime();
        this._resumeCallback = null;
        this.message('&cDisabled &7(' + this._corpsesClaimed + ' corpses claimed)');
    }

    _onWorldLoad() {
        if (!this.enabled) return;
        this._stopGemMining();
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        if (this.state === STATE.ENTERING_PORTAL || this.state === STATE.WAITING_ENTRY) {
            this._pauseTicks = humanTicks(25);
            this.setState(STATE.WAITING_ENTRY);
        } else if (this.state === STATE.EXITING) {
            this._pauseTicks = humanTicks(20);
        }
    }

    _onEnteredMineshaft() {
        this._shaftEnteredAt = Date.now();
        this._entryOrigin = {
            x: Number(Player.getX()),
            y: Number(Player.getY()),
            z: Number(Player.getZ()),
        };
        this._claimedKeys.clear();
        this._gem = null;
        this._badSteps = new Set();
        this._retryAt.clear();
        this._failCounts = new Map();
        this._snapshotSaved = false;
        this._wanted = null;
        this._visitedExploreSpots = [this._entryOrigin];
        this._exploreStepCount = 0;
        this._scanWaitTicks = 0;
        // Wait 35 ticks (~1.75s) for Mineshaft chunks, Tab List, and Frozen Corpse entities to finish loading
        this._pauseTicks = humanTicks(35);
        this._pWarpAt = this.partyWarpOnEntry ? Date.now() + 2600 + Math.floor(Math.random() * 1400) : 0;
        this.setState(STATE.SCANNING_SHAFT);
        this.message('&dEntered Glacite Mineshaft — waiting for chunks & scanning for Frozen Corpses...');
        v6Log('MineshaftMacro', 'entered mineshaft at (' + Math.round(this._entryOrigin.x) + ',' + Math.round(this._entryOrigin.y) + ',' + Math.round(this._entryOrigin.z) + ')');
    }

    _corpseKey(c) {
        return Math.round(c.x) + ',' + Math.round(c.y) + ',' + Math.round(c.z);
    }

    _canClaimType(type) {
        if (type === 'Lapis') return this.claimLapis;
        if (type === 'Tungsten') return this.claimTungsten && hasItemInInventory('tungsten key');
        if (type === 'Umber') return this.claimUmber && hasItemInInventory('umber key');
        if (type === 'Vanguard') return this.claimVanguard && hasItemInInventory('skeleton key');
        // Unknown helmet: attempt if Lapis is enabled (safe free right-click)
        return this.claimLapis;
    }

    _hasRemainingClaimableInTab() {
        const list = parseTabCorpses();
        if (list.length === 0) return null; // Unknown (tab hasn't loaded yet)
        for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (!entry.looted && this._canClaimType(entry.type)) return true;
        }
        return false;
    }

    _tryClickPortalConfirmGui() {
        const snap = getContainerSnapshot();
        if (!snap || !snap.items || snap.size <= 0) return false;
        const titleLower = String(snap.title || '').toLowerCase();
        const maxSlot = Math.min(snap.containerSlotCount || 54, snap.size);
        let targetSlot = -1;

        for (let slot = 0; slot < maxSlot; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            const name = getItemDisplayName(item).toLowerCase();
            if (!name) continue;
            if (
                name.includes('enter mineshaft') ||
                name.includes('enter glacite') ||
                name.includes('enter the mineshaft') ||
                (titleLower.includes('mineshaft') && (name.includes('enter') || name.includes('confirm')))
            ) {
                targetSlot = slot;
                break;
            }
        }
        if (targetSlot < 0) return false;

        try {
            const container = Player.getContainer();
            if (!container || typeof container.click !== 'function') return false;
            moveMinecraftCursorToSlot(targetSlot);
            container.click(targetSlot, false, 'LEFT');
            v6Log('MineshaftMacro', 'clicked portal confirm GUI slot=' + targetSlot + ' title="' + snap.title + '"');
            this._lastClickAt = Date.now();
            this._pauseTicks = humanTicks(12);
            this.setState(STATE.WAITING_ENTRY);
            this._portalStartedAt = Date.now();
            return true;
        } catch (error) {
            return false;
        }
    }

    _findPortalEntity() {
        if (!isWorldReady()) return null;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let best = null;
        let bestDist = Infinity;

        if (ArmorStandEntity) {
            const stands = World.getAllEntitiesOfType(ArmorStandEntity);
            if (stands) {
                const isIdx = typeof stands.length === 'number';
                const len = isIdx ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;
                for (let i = 0; i < len; i++) {
                    const e = isIdx ? stands[i] : stands.get(i);
                    if (!e) continue;
                    const rawName = typeof e.getName === 'function' ? stripFormatting(String(e.getName() || '')) : '';
                    const lower = rawName.toLowerCase();
                    if (
                        !lower.includes('mineshaft') &&
                        !lower.includes('click to enter') &&
                        !lower.includes('enter portal') &&
                        !lower.includes('glacite portal')
                    ) {
                        continue;
                    }
                    const ex = Number(e.getX());
                    const ey = Number(e.getY());
                    const ez = Number(e.getZ());
                    const d = dist3(px, py, pz, ex, ey, ez);
                    if (d <= 32 && d < bestDist) {
                        bestDist = d;
                        best = { x: ex, y: ey, z: ez, name: rawName };
                    }
                }
            }
        }
        if (best) return best;

        // Fallback: look for a nearby end_gateway / nether_portal block spawned by the Mineshaft portal
        const bx = Math.floor(px);
        const by = Math.floor(py);
        const bz = Math.floor(pz);
        for (let dx = -12; dx <= 12; dx++) {
            for (let dz = -12; dz <= 12; dz++) {
                for (let dy = -4; dy <= 5; dy++) {
                    try {
                        const b = World.getBlockAt(bx + dx, by + dy, bz + dz);
                        const reg = b && b.type && typeof b.type.getRegistryName === 'function' ? String(b.type.getRegistryName() || '').toLowerCase() : '';
                        if (reg === 'minecraft:end_gateway' || reg === 'minecraft:nether_portal') {
                            const d = dist3(px, py, pz, bx + dx + 0.5, by + dy + 0.5, bz + dz + 0.5);
                            if (d < bestDist) {
                                bestDist = d;
                                best = { x: bx + dx + 0.5, y: by + dy + 0.5, z: bz + dz + 0.5, name: reg };
                            }
                        }
                    } catch (error) {}
                }
            }
        }
        return best;
    }

    _scanVisibleCorpses() {
        if (!ArmorStandEntity || !isWorldReady()) return [];
        const stands = World.getAllEntitiesOfType(ArmorStandEntity);
        if (!stands) return [];
        const isIdx = typeof stands.length === 'number';
        const len = isIdx ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const found = [];

        for (let i = 0; i < len; i++) {
            const e = isIdx ? stands[i] : stands.get(i);
            if (!e) continue;
            if (isEntityInvisible(e)) continue;
            const helmet = getEntityHelmetInfo(e);
            const type = helmet.hasHelmet ? classifyCorpseFromHelmet(helmet) || 'Unknown' : 'Unknown';
            const ex = Number(e.getX());
            const ey = Number(e.getY());
            const ez = Number(e.getZ());
            if (ey < 1) continue; // a stand buried above the bedrock is not a corpse anyone can reach
            const item = { x: ex, y: ey, z: ez, type, d: dist3(px, py, pz, ex, ey, ez) };
            const key = this._corpseKey(item);
            if (this._claimedKeys.has(key) || Date.now() < (this._retryAt.get(key) || 0)) continue;
            if (!this._canClaimType(type)) continue;
            found.push(item);
        }

        found.sort(compareByDist);
        this._lastCorpseScanList = found;
        return found;
    }

    _scanMineshaftEnemies(maxRange) {
        if (!ArmorStandEntity || !isWorldReady()) return [];
        const stands = World.getAllEntitiesOfType(ArmorStandEntity);
        if (!stands) return [];
        const isIdx = typeof stands.length === 'number';
        const len = isIdx ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const limit = Number.isFinite(maxRange) ? maxRange : this.enemyEngageRange;
        const enemies = [];

        for (let i = 0; i < len; i++) {
            const e = isIdx ? stands[i] : stands.get(i);
            if (!e) continue;
            const rawName = typeof e.getName === 'function' ? stripFormatting(String(e.getName() || '')) : '';
            if (!rawName || !MINESHAFT_ENEMY_REGEX.test(rawName)) continue;
            // Skip dead mob nametags (0/xxx HP)
            if (/\b0\s*\/\s*[\d.,kmb]+/i.test(rawName)) continue;

            const ex = Number(e.getX());
            const ey = Number(e.getY()) - 1.15; // Nametag floats above mob's torso
            const ez = Number(e.getZ());
            const d = dist3(px, py, pz, ex, ey, ez);
            if (d > limit) continue;
            // After giving up on a mob we couldn't reach, only fight what is right on us.
            if (this._clearingAll()) {
                if (this._gem.skip.some((s) => Math.hypot(s.x - ex, s.z - ez) < 4)) continue;
            } else if (d > 4.5 && Date.now() < this._onlyCloseUntil) continue;

            const isRangedMob = /mage|bowman/i.test(rawName);
            const cleanLabel = rawName.replace(/\[Lv\d+\]\s*/i, '').replace(/\s+[\d.,kmb]+\/[\d.,kmb]+.*$/i, '').trim();
            const los = hasLineOfSightToPoint(ex, ey + 0.6, ez);
            // Ignore mobs hidden behind solid walls unless they are right next to us (<= 5.5m) or we are already after them
            if (!los && d > 5.5 && this.state !== STATE.COMBAT_DODGE && !this._clearingAll()) continue;
            enemies.push({
                x: ex,
                y: ey,
                z: ez,
                d,
                los,
                isRangedMob,
                name: cleanLabel || 'Glacite Mob',
            });
        }

        enemies.sort(compareByDist);
        this._lastEnemyList = enemies;
        return enemies;
    }

    _computeSafeDodgeKeys(enemies, weaponKind) {
        const world = getRawWorld();
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const yawRad = (Number(Player.getYaw()) * Math.PI) / 180;
        const fwdX = -Math.sin(yawRad);
        const fwdZ = Math.cos(yawRad);
        const rightX = -Math.cos(yawRad);
        const rightZ = -Math.sin(yawRad);

        const primary = enemies[0];
        const dPrimary = primary.d;

        // Flip strafe direction periodically so Bowman arrows & Mage frost bolts miss
        const now = Date.now();
        if (now >= this._combatStrafeFlipAt) {
            this._combatStrafeDir = -this._combatStrafeDir;
            this._combatStrafeFlipAt = now + 550 + Math.floor(Math.random() * 450);
        }

        // Compute desired stand-off distance band by weapon class
        // Melee only reaches about 3 blocks, so it has to stand well inside that.
        let minSafeDist = 1.6;
        let idealDist = 2.3;
        let maxEngageDist = 2.8;
        if (weaponKind === 'wither') {
            minSafeDist = 4.6;
            idealDist = 6.2;
            maxEngageDist = 8.2;
        } else if (weaponKind === 'ranged') {
            minSafeDist = 6.5;
            idealDist = 9.5;
            maxEngageDist = 12.5;
        }

        // Evaluate 8 movement key combos for wall safety + enemy repulsion + distance band
        const candidates = [
            { w: false, s: true, a: false, d: false, fx: -1, rx: 0 },
            { w: false, s: true, a: true, d: false, fx: -0.71, rx: -0.71 },
            { w: false, s: true, a: false, d: true, fx: -0.71, rx: 0.71 },
            { w: false, s: false, a: true, d: false, fx: 0, rx: -1 },
            { w: false, s: false, a: false, d: true, fx: 0, rx: 1 },
            { w: true, s: false, a: true, d: false, fx: 0.71, rx: -0.71 },
            { w: true, s: false, a: false, d: true, fx: 0.71, rx: 0.71 },
            { w: true, s: false, a: false, d: false, fx: 1, rx: 0 },
        ];

        let best = candidates[0];
        let bestScore = -Infinity;

        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            const vx = fwdX * c.fx + rightX * c.rx;
            const vz = fwdZ * c.fx + rightZ * c.rx;
            const nx = px + vx * 1.45;
            const nz = pz + vz * 1.45;
            const bx = Math.floor(nx);
            const by = Math.floor(py);
            const bz = Math.floor(nz);

            // Reject directions blocked by a wall or dropping into a deep chasm
            let open = true;
            if (world) {
                const bodyClear = isPosPassable(world, bx, by + 1, bz) && isPosPassable(world, bx, by + 2, bz);
                // Under Jump Boost a hop flies far out of the fight, so a ledge counts as a wall.
                const stepUpClear = !bodyClear && getJumpLimits().level === 0 && isPosPassable(world, bx, by + 2, bz) && isPosPassable(world, bx, by + 3, bz);
                const floorNear =
                    !isPosPassable(world, bx, by - 1, bz) ||
                    !isPosPassable(world, bx, by - 2, bz) ||
                    !isPosPassable(world, bx, by, bz);
                if ((!bodyClear && !stepUpClear) || !floorNear) open = false;
            }

            let score = open ? 20 : -40;
            // Repulsion from ALL nearby enemies so we never back into a second mob!
            for (let ei = 0; ei < enemies.length; ei++) {
                const en = enemies[ei];
                const newD = Math.hypot(nx - en.x, nz - en.z);
                if (newD < minSafeDist) {
                    score -= (minSafeDist - newD) * 14;
                } else if (ei === 0) {
                    score -= Math.abs(newD - idealDist) * 2.4;
                }
            }

            // Reward preferred strafe direction to dodge ranged projectiles cleanly
            if ((this._combatStrafeDir > 0 && c.d) || (this._combatStrafeDir < 0 && c.a)) {
                score += primary.isRangedMob ? 3.8 : 1.6;
            }

            // Don't walk forward if already inside minSafeDist
            if (dPrimary < minSafeDist && c.w) score -= 18;
            // Encourage closing in if too far to hit
            if (dPrimary > maxEngageDist && c.w) score += 6;

            if (score > bestScore) {
                bestScore = score;
                best = c;
            }
        }

        const shouldJump = getJumpLimits().level === 0 && dPrimary < minSafeDist + 0.8 && (best.s || best.a || best.d);
        return {
            w: best.w,
            s: best.s,
            a: best.a,
            d: best.d,
            space: shouldJump,
            sprint: best.w || best.a || best.d,
            shift: false,
            leftclick: false,
        };
    }

    _handleCombatDodgeTick(now) {
        const enemies = this._scanMineshaftEnemies(this._clearingAll() ? CLEAR_RANGE : this.enemyEngageRange + 3);
        if (enemies.length === 0) {
            this._releasePath();
            if (this._leases.movement) MovementController.stop(this._leases.movement);
            // A mob that ducks out of sight for a moment is not gone: without this wait it re-engages in a loop.
            if (!this._combatEmptySince || now - this._combatEmptySince > 3000) this._combatEmptySince = now;
            if (now - this._combatEmptySince < 1200) return;
            this._combatEmptySince = 0;
            this.releaseRotation();
            this.releaseMovement();
            const toolSlot = findMiningToolSlot();
            if (toolSlot >= 0 && Player.getHeldItemIndex() !== toolSlot) {
                const hb = this._leases.hotbar || this.acquireHotbar(54);
                if (hb) HotbarController.selectSlot(hb, toolSlot);
            }
            this._combatTargetPos = null;
            this._combatPrevTargetPos = null;
            this._enemiesKilled++;
            this.setState(STATE.SCANNING_SHAFT);
            return;
        }

        this._combatEmptySince = 0;

        // Emergency escape if health drops low or swarmed by 3+ mobs point-blank
        const hpRatio = getPlayerHealthRatio();
        let pointBlankCount = 0;
        for (let i = 0; i < enemies.length; i++) {
            if (enemies[i].d <= 3.4) pointBlankCount++;
        }
        if (hpRatio * 100 <= this.escapeHpPercent || pointBlankCount >= 3) {
            this.message('&c[Mineshaft] Danger! HP ' + Math.round(hpRatio * 100) + '% — escaping via /warp camp!');
            this._finishAndExit('combat_escape');
            return;
        }

        // Walking over to a far mob is progress, not a failed fight.
        if (this._clearingAll() && enemies[0].d < this._combatBest - 1) {
            this._combatBest = enemies[0].d;
            this._combatStartedAt = now;
        }

        // Can't land a hit (or can't finish it off): that is no reason to leave the shaft.
        if (now - Math.max(this._combatStartedAt, this._combatLastAttackAt) > 6000 || now - this._combatStartedAt > 18000) {
            v6Log('MineshaftMacro', 'giving up on ' + enemies[0].name + ' d=' + enemies[0].d.toFixed(1));
            this._onlyCloseUntil = now + 25000;
            if (this._gem) this._gem.skip.push({ x: enemies[0].x, z: enemies[0].z });
            this._releasePath();
            this.releaseRotation();
            this.releaseMovement();
            this.setState(STATE.SCANNING_SHAFT);
            return;
        }

        const target = enemies[0];
        const weapon = classifyHotbarWeapon(this.combatWeaponSlot);
        if (weapon.slot >= 0 && Player.getHeldItemIndex() !== weapon.slot) {
            const hb = this._leases.hotbar || this.acquireHotbar(54);
            if (hb) HotbarController.selectSlot(hb, weapon.slot);
        }

        const engageCutoff = weapon.kind === 'ranged' ? 12.5 : weapon.kind === 'wither' ? 7.8 : 3.0;
        // The mob position comes from its name tag, so for melee judge reach by the flat distance.
        const flat = Math.hypot(target.x - Number(Player.getX()), target.z - Number(Player.getZ()));
        const rise = target.y - Number(Player.getY());
        const gap = weapon.kind === 'melee' && Math.abs(rise) <= 2.5 ? flat : target.d;

        // If target is out of safe weapon reach OR behind a corner/ledge (beyond point-blank / non-Wither AoE),
        // use PathfinderService to close in — throttled so it never spams 0.1s arrived bursts right next to a mob!
        const needPathToMob = gap > engageCutoff || (!target.los && weapon.kind !== 'wither' && target.d > 3.6);

        // Melee with the mob in plain view: run straight at it, and only fall back to a path if that gets nowhere.
        const straight =
            needPathToMob && weapon.kind === 'melee' && target.los && Math.abs(rise) <= 2.5 && flat <= 10 && now >= (this._directBlockedUntil || 0) && hasFloorToward(target.x, target.z);
        if (straight) {
            if (!this._direct || now - this._direct.at > 200) this._direct = { at: now, since: now, best: flat };
            this._direct.at = now;
            if (flat < this._direct.best - 0.3) {
                this._direct.best = flat;
                this._direct.since = now;
            } else if (now - this._direct.since > 1000) {
                this._directBlockedUntil = now + 3000;
                this._direct = null;
                return;
            }
            this._releasePath();
            const rot = this._leases.rotation || this.acquireRotation(54);
            const mov = this._leases.movement || this.acquireMovement(54);
            if (!rot || !mov) return;
            this._aimAt(rot, target.x, target.y + 0.55, target.z);
            const jump = getJumpLimits().level === 0 && rise > 0.6 && isPlayerOnGround();
            MovementController.setWalkTowards(mov, target.x, target.z, { sprint: true, sneak: false, jump });
            return;
        }

        if (needPathToMob) {
            if (!this._pathInFlight && now - (this._lastCombatPathAt || 0) >= 600) {
                this._lastCombatPathAt = now;
                this.releaseRotation();
                this.releaseMovement();
                if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 54);
                if (this._pfToken) {
                    const pGen = ++this._pathGen;
                    this._pathInFlight = true;
                    const session = this.getSessionToken();
                    const desiredRadius = !target.los
                        ? 1.5
                        : weapon.kind === 'melee' ? 1.2 : Math.max(2.4, Math.min(3.8, engageCutoff - 0.8));
                    const goals = findStandableSpotsNear(target.x, target.y, target.z, 3);
                    PathfinderService.findPath(this._pfToken, goals, { arrivalRadius: desiredRadius, sprint: true })
                        .catch(() => {})
                        .finally(() => {
                            if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
                            this._pathInFlight = false;
                        });
                }
            }
            if (this._pathInFlight || gap > engageCutoff) return;
        }

        // Target is in weapon reach with clear LOS -> stop pathing and switch to wall-aware dodge + kiting!
        if (this._pathInFlight) {
            this._releasePath();
        }

        const rotTok = this._leases.rotation || this.acquireRotation(54);
        const movTok = this._leases.movement || this.acquireMovement(54);
        if (!rotTok || !movTok) return;

        // Estimate enemy velocity for smooth lead aiming
        let leadX = target.x;
        let leadY = target.y + 0.55;
        let leadZ = target.z;
        if (this._combatPrevTargetPos) {
            const dvx = target.x - this._combatPrevTargetPos.x;
            const dvz = target.z - this._combatPrevTargetPos.z;
            if (Math.hypot(dvx, dvz) < 1.2) {
                leadX += dvx * 2.2;
                leadZ += dvz * 2.2;
            }
        }
        this._combatPrevTargetPos = { x: target.x, y: target.y, z: target.z };

        // Wither Blade aims slightly downward toward the ground between player & mob for Wither Impact AoE
        const aimPoint =
            weapon.kind === 'wither'
                ? { x: leadX, y: Math.min(leadY, Number(Player.getY()) + 0.2), z: leadZ }
                : { x: leadX, y: leadY, z: leadZ };

        RotationController.updateVector(rotTok, aimPoint, {
            speed: Math.min(1800, Math.max(900, BaseProfile.getRotationSpeed() * 2.1)),
            smooth: true,
            deadzone: 0.25,
            continuous: true,
        });

        // Wall-aware evasive movement
        const keys = this._computeSafeDodgeKeys(enemies, weapon.kind);
        MovementController.setKeys(movTok, keys);

        // Fire attack when crosshair is aligned and within safe weapon range
        const px = Number(Player.getX());
        const py = Number(Player.getY()) + 1.62;
        const pz = Number(Player.getZ());
        const dx = aimPoint.x - px;
        const dy = aimPoint.y - py;
        const dz = aimPoint.z - pz;
        const tyaw = Math.atan2(-dx, dz) * (180 / Math.PI);
        const tpitch = Math.atan2(-dy, Math.hypot(dx, dz)) * (180 / Math.PI);
        const yawErr = Math.abs((((tyaw - Number(Player.getYaw())) % 360) + 540) % 360 - 180);
        const pitchErr = Math.abs(tpitch - Number(Player.getPitch()));

        if (weapon.kind === 'wither') {
            if (target.d <= 8.5 && yawErr <= 28 && now - this._combatLastAttackAt >= 180) {
                this._combatLastAttackAt = now;
                MovementController.rightClick(movTok);
            }
        } else if (weapon.kind === 'ranged') {
            if (target.d <= 14.5 && yawErr <= 12 && pitchErr <= 12 && now - this._combatLastAttackAt >= 200) {
                this._combatLastAttackAt = now;
                MovementController.rightClick(movTok);
            }
        } else {
            // Safe max-reach melee kite hit
            if (gap <= 3.3 && yawErr <= 22 && pitchErr <= 24 && now - this._combatLastAttackAt >= 170) {
                this._combatLastAttackAt = now;
                MovementController.leftClick(movTok);
            }
        }
    }

    _findExploreTarget() {
        const world = getRawWorld();
        if (!world) return null;
        const px = Math.floor(Number(Player.getX()));
        const py = Math.floor(Number(Player.getY()));
        const pz = Math.floor(Number(Player.getZ()));
        const origin = this._entryOrigin || { x: px, y: py, z: pz };

        const spots = [];
        // Own level outward, so a cave pocket far below doesn't win over the corridor we are in.
        const levels = [0];
        for (let i = 1; i <= 16; i++) {
            levels.push(-i);
            if (i <= 8) levels.push(i);
        }

        // Fine 2-block grid so we always catch narrow downhill Mineshaft corridors
        for (let dx = -34; dx <= 34; dx += 2) {
            for (let dz = -34; dz <= 34; dz += 2) {
                const hd = Math.hypot(dx, dz);
                if (hd < 6 || hd > 34) continue;
                const sx = px + dx;
                const sz = pz + dz;
                let visited = false;
                for (let vi = 0; vi < this._visitedExploreSpots.length; vi++) {
                    const v = this._visitedExploreSpots[vi];
                    if (Math.hypot(sx - v.x, sz - v.z) < 9) {
                        visited = true;
                        break;
                    }
                }
                if (visited) continue;

                for (let li = 0; li < levels.length; li++) {
                    const sy = py + levels[li];
                    if (isPosPassable(world, sx, sy, sz)) continue;
                    if (!isPosPassable(world, sx, sy + 1, sz) || !isPosPassable(world, sx, sy + 2, sz)) continue;
                    const w = this._wanted;
                    const score = w
                        ? -dist3(sx, sy + 1, sz, w.x, w.y, w.z)
                        : Math.hypot(sx - origin.x, sz - origin.z) * 1.4 - hd * 0.25 - Math.abs(levels[li]) * 0.6;
                    spots.push({ pos: [sx, sy, sz], score });
                    break;
                }
            }
        }
        spots.sort((a, b) => b.score - a.score);
        return spots.length > 0 ? spots.slice(0, 8).map((s) => s.pos) : null;
    }

    // Alternates left/right so whichever the server accepts for this target lands.
    _clickTarget(movTok, now) {
        this._lastClickAt = now;
        this._clickLeft = !this._clickLeft;
        if (this._clickLeft) MovementController.leftClick(movTok);
        else MovementController.rightClick(movTok);
    }

    // Casts the pickaxe ability when ready: swaps to the drill first, right-clicks on a later tick.
    _usePickaxeAbility(now) {
        if (now - this._lastAbilityMs < 5000) return false;
        if (!/\b(available|ready)\b/i.test(String(WorldInfo.getPickaxeAbilityStatus() || ''))) return false;
        const slot = findMiningToolSlot();
        if (slot < 0) return false;
        if (Player.getHeldItemIndex() !== slot) {
            const hb = this._leases.hotbar || this.acquireHotbar(52);
            if (!hb) return false;
            HotbarController.selectSlot(hb, slot);
            return true;
        }
        // Not through MovementController: taking its lease here would cancel the walk in progress.
        useHeldItem();
        this._lastAbilityMs = now;
        return true;
    }

    // Turns toward a point and returns how far off (degrees) the view still is.
    _aimAt(rotTok, x, y, z) {
        const dx = x - Number(Player.getX());
        const dy = y - (Number(Player.getY()) + 1.62);
        const dz = z - Number(Player.getZ());
        const horiz = Math.hypot(dx, dz);
        // Straight above/below there is no meaningful yaw; chasing one spins in circles.
        const yaw = horiz < 0.6 ? Number(Player.getYaw()) : Math.atan2(-dx, dz) * (180 / Math.PI);
        const pitch = Math.atan2(-dy, horiz) * (180 / Math.PI);
        RotationController.updateAngles(rotTok, yaw, pitch, {
            speed: Math.min(1400, Math.max(700, BaseProfile.getRotationSpeed() * 1.8)),
            smooth: true,
            deadzone: 0.2,
            continuous: true,
        });
        const yawErr = Math.abs((((yaw - Number(Player.getYaw())) % 360) + 540) % 360 - 180);
        return Math.max(yawErr, Math.abs(pitch - Number(Player.getPitch())));
    }

    // Walks straight at a click target for the last few blocks. False = too far/high, right under it, or 3s without getting there.
    _walkCloser(x, y, z) {
        const px = Number(Player.getX());
        const pz = Number(Player.getZ());
        const horiz = Math.hypot(x - px, z - pz);
        if (horiz < 0.7 || horiz > 5 || Math.abs(y - Number(Player.getY())) > 3 || this._nudgeTicks >= 60) return false;
        const rotTok = this._leases.rotation || this.acquireRotation(52);
        const movTok = this._leases.movement || this.acquireMovement(52);
        if (!rotTok || !movTok) return true;
        const stuck = this._nudgeTicks > 5 && this._nudgeLast && Math.hypot(px - this._nudgeLast.x, pz - this._nudgeLast.z) < 0.03;
        this._nudgeTicks++;
        this._nudgeLast = { x: px, z: pz };
        RotationController.updateVector(rotTok, { x, y: y + 1.1, z }, {
            speed: Math.min(1200, Math.max(600, BaseProfile.getRotationSpeed() * 1.6)),
            smooth: true,
            deadzone: 0.2,
            continuous: true,
        });
        MovementController.setWalkTowards(movTok, x, z, { sprint: false, sneak: false, jump: stuck && y > Number(Player.getY()) + 0.5 });
        return true;
    }

    _onChat(event) {
        if (!this.enabled) return;
        const msg = getChatEventText(event);
        if (!msg) return;
        const lower = msg.toLowerCase();

        if (
            lower.includes('corpse loot!') ||
            lower.includes('you looted a') ||
            lower.includes('already been looted') ||
            lower.includes('already looted')
        ) {
            if (this._activeCorpse) {
                const c = this._activeCorpse;
                this._claimedKeys.add(this._corpseKey(c));
                this._wanted = null;
                if (!lower.includes('already')) {
                    this._corpsesClaimed++;
                    showNotification('Corpse Claimed!', c.type + ' Corpse looted (' + this._corpsesClaimed + ' total)', 'SUCCESS', 3000);
                }
                v6Log('MineshaftMacro', 'claimed ' + c.type + ' corpse at (' + Math.round(c.x) + ',' + Math.round(c.y) + ',' + Math.round(c.z) + ')');
                this._activeCorpse = null;
                this._routeAttempts = 0;
                this.releaseRotation();
                this.releaseMovement();
                this._pauseTicks = humanTicks(6);
                this.setState(STATE.SCANNING_SHAFT);
            }
        } else if (
            lower.includes('you need a') ||
            lower.includes('requires a') ||
            lower.includes("don't have a")
        ) {
            if (this._activeCorpse) {
                this._claimedKeys.add(this._corpseKey(this._activeCorpse));
                this._activeCorpse = null;
                this.releaseRotation();
                this.releaseMovement();
                this._pauseTicks = humanTicks(4);
                this.setState(STATE.SCANNING_SHAFT);
            }
        }
    }

    _finishAndExit(reason) {
        if (this._startGemPhase(reason)) return;
        this._stopGemMining();
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        this._activeCorpse = null;
        v6Log('MineshaftMacro', 'exit reason=' + String(reason || 'done') + ' claimed=' + this._corpsesClaimed);
        // Saved every exit so an unattended run can be diagnosed afterwards.
        DiagnosticLogger.dumpLatest('mineshaft.log');

        if (isInMineshaftArea() && this.autoWarpCampOnDone) {
            const isEmergency = reason === 'combat_escape' || reason === 'low_hp' || reason === 'died';
            const delayMs = isEmergency ? 200 : 1400 + Math.floor(Math.random() * 1100);
            this.message('&bMineshaft done (' + String(reason || 'all corpses claimed') + ') — warping /warp camp in ' + (delayMs / 1000).toFixed(1) + 's...');
            this._pendingExitWarpAt = Date.now() + delayMs;
            this._exitSentAt = 0;
            this._pWarpAt = 0;
            this._pauseTicks = 0;
            this.setState(STATE.EXITING);
            return;
        }

        // Already outside mineshaft or auto-warp disabled -> disable cleanly and resume commissions if handed off
        const resume = this._resumeCallback;
        this._resumeCallback = null;
        this.setState(STATE.IDLE);
        this.toggle(false);
        if (typeof resume === 'function') {
            try {
                resume();
            } catch (error) {}
        }
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            // Waiting (chunk load, retry delay) must not blind us to mobs.
            const threatened =
                this.dodgeAndKillEnemies &&
                this.state !== STATE.EXITING &&
                isInMineshaftArea() &&
                this._scanMineshaftEnemies(this.enemyEngageRange).length > 0;
            if (!threatened) return;
            this._pauseTicks = 0;
        }
        if (Client.isInGui() && !Client.isInChat()) {
            // Handle the Mineshaft portal confirmation GUI before pausing on generic GUIs!
            if (this.state === STATE.ENTERING_PORTAL || this.state === STATE.WAITING_ENTRY) {
                if (this._tryClickPortalConfirmGui()) return;
            }
            if (this._leases.movement) MovementController.stop(this._leases.movement);
            return;
        }

        const now = Date.now();

        // STATE 1: ENTERING_PORTAL — walk to & right-click the spawned Mineshaft portal in Glacite Tunnels
        if (this.state === STATE.ENTERING_PORTAL) {
            if (isInMineshaftArea()) {
                this._onEnteredMineshaft();
                return;
            }
            if (now - this._portalStartedAt > 30000) {
                this.message('&eCould not enter Mineshaft portal in time — returning to commissions.');
                this._finishAndExit('portal_timeout');
                return;
            }

            if (!this._portalTarget) {
                this._portalTarget = this._findPortalEntity();
            }
            if (!this._portalTarget) {
                return;
            }

            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());
            const pt = this._portalTarget;

            // Close sideways but far above or below is not there yet: path to it.
            if (isInClickReach(pt.x, pt.y, pt.z) || (Math.hypot(pt.x - px, pt.z - pz) < 1.5 && Math.abs(pt.y - py) < 2)) {
                if (this._pathInFlight) this._releasePath();
                const rotTok = this._leases.rotation || this.acquireRotation(52);
                const movTok = this._leases.movement || this.acquireMovement(52);
                if (!rotTok || !movTok) return;
                // Standing on top of it and clicks not landing: sneak back (sneak can't fall off a ledge).
                if (this._portalClicks >= 3 && pt.y < py && Math.hypot(pt.x - px, pt.z - pz) < 0.8) {
                    MovementController.setKeys(movTok, { w: false, a: false, d: false, s: true, shift: true, space: false, sprint: false });
                } else {
                    MovementController.stop(movTok);
                }
                const offset = PORTAL_AIM_OFFSETS[Math.floor(this._portalClicks / 2) % PORTAL_AIM_OFFSETS.length];
                if (this._aimAt(rotTok, pt.x, pt.y + offset, pt.z) <= 12 && now - this._lastClickAt > 500) {
                    this._portalClicks++;
                    this._clickTarget(movTok, now);
                }
                return;
            }

            if (!this._pathInFlight && !this._walkCloser(pt.x, pt.y, pt.z)) {
                this.releaseRotation();
                this.releaseMovement();
                if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 52);
                if (this._pfToken) {
                    const pGen = ++this._pathGen;
                    this._pathInFlight = true;
                    const session = this.getSessionToken();
                    const goals = findStandableSpotsNear(pt.x, pt.y, pt.z, 3, 1.2);
                    PathfinderService.findPath(this._pfToken, goals, { arrivalRadius: 1.2 })
                        .catch(() => {})
                        .finally(() => {
                            if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
                            this._pathInFlight = false;
                            this._nudgeTicks = 0;
                        });
                }
            }
            return;
        }

        // STATE 2: WAITING_ENTRY — wait for server warp into Glacite Mineshafts
        if (this.state === STATE.WAITING_ENTRY) {
            if (isInMineshaftArea()) {
                this._onEnteredMineshaft();
                return;
            }
            if (now - this._portalStartedAt > 8000) {
                this.setState(STATE.ENTERING_PORTAL);
                this._portalTarget = null;
            }
            return;
        }

        // STATE 3: EXITING — wait natural human delay, send /warp camp, then resume commissions once back in camp
        if (this.state === STATE.EXITING) {
            if (!isInMineshaftArea()) {
                // Resuming mid-transfer makes the next macro path through unloaded chunks.
                if (!this._leftShaftAt) this._leftShaftAt = now;
                if (now - this._leftShaftAt < 4000) return;
                this.message('&aReturned from Mineshaft &7(' + this._corpsesClaimed + ' corpses claimed).');
                const resume = this._resumeCallback;
                this._resumeCallback = null;
                this.toggle(false);
                if (typeof resume === 'function') {
                    try {
                        resume();
                    } catch (error) {}
                }
                return;
            }
            if (this._pendingExitWarpAt > 0) {
                if (now >= this._pendingExitWarpAt) {
                    this._pendingExitWarpAt = 0;
                    this._exitSentAt = now;
                    sendServerCommand('warp camp');
                }
                return;
            }
            if (this._exitSentAt > 0 && now - this._exitSentAt > 6500) {
                this._exitSentAt = now;
                sendServerCommand('warp camp');
            }
            return;
        }

        // Delayed /p warp after entering Mineshaft (2.6-4.0s human delay)
        if (this._pWarpAt > 0 && now >= this._pWarpAt && isInMineshaftArea()) {
            this._pWarpAt = 0;
            sendServerCommand('p warp');
        }

        // Inside-shaft safety guards (Cold & max time)
        if (!isInMineshaftArea()) {
            this._finishAndExit('left_shaft');
            return;
        }
        const cold = readColdLevel();
        if (cold >= this.exitColdThreshold) {
            this._finishAndExit('cold_' + cold);
            return;
        }
        // In a gemstone shaft, corpses only get so long.
        if (!this._gem && this.state !== STATE.CLAIMING_CORPSE && this._shaftEnteredAt > 0 && now - this._shaftEnteredAt >= GEM_SHAFT_CORPSE_MS && this._startGemPhase('timeout')) return;

        // Once gemstone mining, Cold is the limit, not the corpse timer.
        if (!this._gem && this._shaftEnteredAt > 0 && now - this._shaftEnteredAt >= this.maxShaftSeconds * 1000) {
            this._finishAndExit('timeout');
            return;
        }

        // STATE 3.5: COMBAT_DODGE — dodge & safely kill instakill Mineshaft enemies
        if (this.state === STATE.COMBAT_DODGE) {
            this._handleCombatDodgeTick(now);
            return;
        }

        // Proactive Threat Guard: interrupt scanning/pathing/mining/claiming whenever a Glacite enemy is in range!
        // The HP escape is its own safety net: it runs with Dodge & Kill switched off too.
        const hpRatio = getPlayerHealthRatio();
        if (hpRatio * 100 <= this.escapeHpPercent) {
            this.message('&c[Mineshaft] Low HP (' + Math.round(hpRatio * 100) + '%) — escaping via /warp camp!');
            this._finishAndExit('low_hp');
            return;
        }
        if (this.dodgeAndKillEnemies) {
            const threats = this._scanMineshaftEnemies(this.enemyEngageRange);
            if (threats.length > 0) {
                this._engage(threats[0], now);
                return;
            }
        }

        if (this.state === STATE.MINING_GEMS) {
            this._tickGemMining(now);
            return;
        }

        // Claiming clicks on its own; a drill swap there would only get in the way.
        if (this.state === STATE.SCANNING_SHAFT && this._gem) {
            this._tickGemPhase(now);
            return;
        }
        if (this.state !== STATE.CLAIMING_CORPSE && this._usePickaxeAbility(now)) return;

        // STATE 4: SCANNING_SHAFT — pick nearest visible claimable corpse, or explore deeper if Tab says more exist
        if (this.state === STATE.SCANNING_SHAFT) {
            const tabHasMore = this._hasRemainingClaimableInTab();
            if (tabHasMore === false) {
                this._finishAndExit('all_corpses_looted');
                return;
            }

            const corpses = this._scanVisibleCorpses();
            if (corpses.length > 0) {
                this._activeCorpse = corpses[0];
                this._scanWaitTicks = 0;
                this._startPathingToCorpse(this._activeCorpse);
                return;
            }

            this._scanWaitTicks++;
            if (this._scanWaitTicks < 10) return;
            this._scanWaitTicks = 0;

            // With no tab list there is no way to know we're done, so cap the wandering.
            if (tabHasMore === null && this._exploreStepCount >= 12) {
                this._finishAndExit('exploration_complete');
                return;
            }

            let exploreGoals = this._findExploreTarget();
            if (!exploreGoals && this._visitedExploreSpots.length > 0) {
                // Been everywhere in range: go round again.
                this._visitedExploreSpots = [];
                exploreGoals = this._findExploreTarget();
            }
            if (!exploreGoals) {
                // Give newly loaded Mineshaft chunks up to 8s to finish streaming before concluding there are no corridors/corpses
                if (this._shaftEnteredAt > 0 && now - this._shaftEnteredAt < 8000) {
                    this._pauseTicks = humanTicks(15);
                    return;
                }
                this._finishAndExit('no_more_corpses');
                return;
            }
            this._exploreStepCount++;
            const best = exploreGoals[0];
            this._visitedExploreSpots.push({ x: best[0], y: best[1], z: best[2] });
            this._startExploringTo(exploreGoals);
            return;
        }

        // STATE 5: EXPLORING_SHAFT — while walking deeper, immediately interrupt if a claimable corpse renders!
        if (this.state === STATE.EXPLORING_SHAFT) {
            const corpses = this._gem ? [] : this._scanVisibleCorpses();
            if (corpses.length > 0) {
                this._releasePath();
                this._activeCorpse = corpses[0];
                this._startPathingToCorpse(this._activeCorpse);
                return;
            }
            if (!this._pathInFlight) {
                this.setState(STATE.SCANNING_SHAFT);
            }
            return;
        }

        // STATE 6: PATHING_CORPSE — wait for PathfinderService to arrive near corpse
        if (this.state === STATE.PATHING_CORPSE) {
            if (!this._activeCorpse) {
                this.setState(STATE.SCANNING_SHAFT);
                return;
            }
            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());
            const c = this._activeCorpse;
            if (isPlayerOnGround() && canClaimFrom(c)) {
                this._releasePath();
                this.releaseRotation();
                this.releaseMovement();
                this._claimStartedAt = now;
                this._lastClickAt = 0;
                this.setState(STATE.CLAIMING_CORPSE);
                return;
            }
            if (!this._pathInFlight) {
                if (this._walkCloser(c.x, c.y, c.z)) return;
                if (isNearCorpse(c)) {
                    this._startClaiming(now);
                    return;
                }
                this.releaseRotation();
                this.releaseMovement();
                if (this._routeAttempts < 3) {
                    this._routeToCorpse(now);
                } else {
                    this._skipCorpse();
                }
            }
            return;
        }

        // STATE 6B: ROUTING — follow our own route (walk, jump, drop, mine)
        if (this.state === STATE.ROUTING) {
            this._tickRoute(now);
            return;
        }

        // STATE 7: CLAIMING_CORPSE — aim smoothly at corpse & right-click until chat confirms looted
        if (this.state === STATE.CLAIMING_CORPSE) {
            if (!this._activeCorpse) {
                this.setState(STATE.SCANNING_SHAFT);
                return;
            }
            const blocked = now - this._claimStartedAt > 1500 && !hasLineOfSightToPoint(this._activeCorpse.x, this._activeCorpse.y + 1.1, this._activeCorpse.z);
            if (blocked && this._routeAttempts < 3) {
                this._routeToCorpse(now);
                return;
            }
            if (now - this._claimStartedAt > 4500) {
                this._skipCorpse();
                return;
            }

            const rotTok = this._leases.rotation || this.acquireRotation(52);
            const movTok = this._leases.movement || this.acquireMovement(52);
            if (!rotTok || !movTok) return;

            const c = this._activeCorpse;
            const reachable = isInClickReach(c.x, c.y, c.z);
            const onGround = isPlayerOnGround();
            if (onGround && !canClaimFrom(c) && !isNearCorpse(c)) {
                // Knocked or drifted out of reach: walk back instead of hopping at it.
                this._startPathingToCorpse(c);
                return;
            }
            // Too high from the ground: one hop at a time, clicking near the top.
            const hop = onGround && !reachable && canClaimFrom(c) && now - this._lastHopAt > 800;
            if (hop) this._lastHopAt = now;
            // Sneaking until we stand, or what is left of the run carries us off the ledge. Not for the click: it lowers the eyes, and the aim is off.
            const v = getRawPlayer().getDeltaMovement();
            const rolling = onGround && !hop && Math.hypot(Number(v.x), Number(v.z)) > 0.05;
            MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, space: hop, sprint: false, shift: rolling, leftclick: false });
            // Looking at it but short of it: creep in. Sneaking, so it cannot walk off a ledge.
            if (!reachable && !hop && Math.hypot(c.x - Number(Player.getX()), c.z - Number(Player.getZ())) > 0.9) {
                MovementController.setWalkTowards(movTok, c.x, c.z, { sprint: false, sneak: true, jump: false });
            }
            if (this._aimAt(rotTok, c.x, c.y + 1.1, c.z) <= 14 && !Player.isSneaking() && now - this._lastClickAt > 500) {
                // Corpses are looted with a right click only.
                this._lastClickAt = now;
                MovementController.rightClick(movTok);
                v6Log('MineshaftMacro', 'right-clicked corpse from ' + dist3(Number(Player.getX()), Number(Player.getY()) + 1.62, Number(Player.getZ()), c.x, c.y + 1.1, c.z).toFixed(2) + ' reach=' + reachable);
            }
        }
    }

    _engage(target, now) {
        this._stopGemMining();
        this._releasePath();
        if (this._route && this._route.goal.vein) this._route.goal.vein.tries--;
        this._route = null;
        this._routeAttempts = 0; // interrupted is not failed
        if (this._leases.movement) MovementController.stop(this._leases.movement);
        this._combatStartedAt = now;
        this._combatLastAttackAt = 0;
        this._combatBest = target.d;
        this._combatPrevTargetPos = null;
        this._combatStrafeFlipAt = now + 500;
        this.setState(STATE.COMBAT_DODGE);
        v6Log('MineshaftMacro', 'engaging ' + target.name + ' at d=' + target.d.toFixed(1));
        this._handleCombatDodgeTick(now);
    }

    // Before the first vein, every loaded mob in the shaft gets hunted down.
    _clearingAll() {
        return !!this._gem && !this._gem.started && this.dodgeAndKillEnemies && Date.now() < this._gem.clearUntil;
    }

    _startGemPhase(reason) {
        if (this._gem || !this.mineGems || !CORPSES_DONE.includes(String(reason)) || !isInMineshaftArea()) return false;
        const type = shaftGem(WorldInfo.getScoreboardLines());
        if (!type) return false;
        this._gem = { material: type[0], glass: 'minecraft:' + type[1] + '_stained_glass', veins: null, vein: null, skip: [], started: false, rescans: 0, clearUntil: Date.now() + CLEAR_MS };
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        this._activeCorpse = null;
        this._route = null;
        this.setState(STATE.SCANNING_SHAFT);
        this.message('&dCorpses done — clearing mobs, then mining ' + type[0] + ' until Cold ' + this.exitColdThreshold + '.');
        return true;
    }

    _isGem(b) {
        return getBlockRegAt(b.x, b.y, b.z).startsWith(this._gem.glass);
    }

    _scanGemVeins() {
        const x = Math.floor(Number(Player.getX()));
        const y = Math.floor(Number(Player.getY()));
        const z = Math.floor(Number(Player.getZ()));
        const found = World.getBlocksInBox(x - 48, y - 32, z - 48, x + 48, y + 32, z + 48, [new BlockType(this._gem.glass), new BlockType(this._gem.glass + '_pane')]);
        const len = !found ? 0 : typeof found.length === 'number' ? found.length : Number(found.size());
        const blocks = [];
        for (let i = 0; i < len; i++) blocks.push(typeof found.length === 'number' ? found[i] : found.get(i));
        return groupVeins(blocks.map((b) => ({ x: Math.floor(b.x), y: Math.floor(b.y), z: Math.floor(b.z) })));
    }

    // Between veins: hunt what is left of the mobs, then go to the nearest vein.
    _tickGemPhase(now) {
        const gem = this._gem;
        if (this._clearingAll()) {
            const enemies = this._scanMineshaftEnemies(CLEAR_RANGE);
            if (enemies.length > 0) {
                this._engage(enemies[0], now);
                return;
            }
        }
        gem.started = true;

        const eye = [Number(Player.getX()), Number(Player.getY()) + 1.62, Number(Player.getZ())];
        const away = (b) => dist3(eye[0], eye[1], eye[2], b.x + 0.5, b.y + 0.5, b.z + 0.5);
        if (!gem.veins) gem.veins = this._scanGemVeins();
        gem.veins.forEach((v) => {
            v.blocks = v.blocks.filter((b) => this._isGem(b)).sort((a, b) => away(a) - away(b));
            // As long as the vein gets smaller we are getting somewhere.
            if (v.blocks.length < v.left) v.tries = 0;
            v.left = v.blocks.length;
        });
        const left = gem.veins.filter((v) => v.blocks.length > 0 && v.tries < 3 && !v.far).sort((a, b) => away(a.blocks[0]) - away(b.blocks[0]));
        if (left.length === 0) {
            // More of the shaft may have loaded since the first look.
            if (gem.rescans++ < 1) {
                const tried = gem.veins.filter((v) => v.tries >= 3);
                gem.veins = this._scanGemVeins().filter((v) => !tried.some((t) => v.blocks.some((b) => t.blocks.some((o) => o.x === b.x && o.y === b.y && o.z === b.z))));
                this._pauseTicks = humanTicks(20);
                return;
            }
            this._finishAndExit('gemstones_done');
            return;
        }

        const vein = left[0];
        gem.vein = vein;
        const first = vein.blocks[0];
        if (!vein.walk && this._gemInReach(vein)) {
            this._startGemMining(now);
            return;
        }

        vein.tries++;
        v6Log('MineshaftMacro', 'vein of ' + vein.blocks.length + ' at ' + first.x + ',' + first.y + ',' + first.z + ' try=' + vein.tries);
        this._startRoute({ vein }, now);
    }

    // Can the mining bot hit one of them from exactly here? Its own check, so we never stop in front of a wall.
    _gemInReach(vein) {
        const x = Number(Player.getX());
        const y = Number(Player.getY()) + 1.62;
        const z = Number(Player.getZ());
        const low = Math.floor(Number(Player.getY())) - 2; // the mining bot does not look further down
        return vein.blocks.some((b) => b.y >= low && dist3(x, y, z, b.x + 0.5, b.y + 0.5, b.z + 0.5) <= MiningBot.reach + 0.6 && this._isGem(b) && !!findVerifiedAimPoint(b.x, b.y, b.z, MiningBot.reach - 0.1, null, null));
    }

    _startGemMining(now) {
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        this.releaseHotbar(false);
        this._gem.since = now;
        this._gem.noWay = 0;
        MiningBot.setTargetMaterial(this._gem.material);
        MiningBot.setMovementOverrides({ activeMiningMove: 'needed', approachRadius: 7 });
        if (!MiningBot.enabled) MiningBot.toggle(true, { parentOwner: this.name });
        this.setState(STATE.MINING_GEMS);
    }

    _tickGemMining(now) {
        const vein = this._gem.vein;
        const mined = !vein.blocks.some((b) => this._isGem(b));
        const last = Math.max(this._gem.since, Number(MiningBot._lastBreakMs || 0));
        const stalled = now - this._gem.since > 700 && !MiningBot._pathing && (MiningBot.isVeinDepleted() || now - last > 12000);
        if (!mined && !stalled && MiningBot.enabled) return;
        if (!mined) {
            vein.walk = this._gemInReach(vein); // in sight, and still it got nowhere: work it from another side
        }
        this._stopGemMining();
        this.setState(STATE.SCANNING_SHAFT);
    }

    _stopGemMining() {
        if (MiningBot.enabled && MiningBot.parentOwner === this.name) {
            MiningBot.setMovementOverrides(null);
            MiningBot.toggle(false);
        }
    }

    _startClaiming(now) {
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        this._claimStartedAt = now;
        this._lastClickAt = 0;
        this.setState(STATE.CLAIMING_CORPSE);
    }

    // Our own route first: it knows how high and far we jump. The native search only gets a turn when that finds no way.
    _startPathingToCorpse(corpse) {
        if (this._routeAttempts < 3) this._routeToCorpse(Date.now());
        else this._walkToCorpse(corpse);
    }

    _walkToCorpse(corpse) {
        this.releaseRotation();
        this.releaseMovement();
        this.setState(STATE.PATHING_CORPSE);
        this._nudgeTicks = 0;
        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 52);
        if (!this._pfToken) {
            this._claimedKeys.add(this._corpseKey(corpse));
            this._activeCorpse = null;
            this.setState(STATE.SCANNING_SHAFT);
            return;
        }
        const pGen = ++this._pathGen;
        this._pathInFlight = true;
        const session = this.getSessionToken();
        const goals = findStandableSpotsNear(corpse.x, corpse.y, corpse.z, 3, 1.2);
        v6Log('MineshaftMacro', 'pathing to ' + corpse.type + ' corpse at (' + Math.round(corpse.x) + ',' + Math.round(corpse.y) + ',' + Math.round(corpse.z) + ')');
        PathfinderService.findPath(this._pfToken, goals, { arrivalRadius: 1.2, chunked: true })
            .catch(() => {})
            .finally(() => {
                if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
                this._pathInFlight = false;
                this._nudgeTicks = 0;
            });
    }

    // goal: { corpse }, { vein } or { spot: [x, y, z] } to explore.
    _startRoute(goal, now) {
        this._releasePath();
        this.releaseRotation();
        this.releaseMovement();
        this._route = { goal, search: null, path: null, since: now };
        this.setState(STATE.ROUTING);
    }

    _planRoute(r) {
        const goal = r.goal;
        const c = goal.corpse;
        const spot = goal.spot;
        const vein = goal.vein;
        const start = standingCell();
        const body = readBody();
        const target = c ? [Math.floor(c.x), Math.floor(c.y), Math.floor(c.z)] : vein ? [vein.blocks[0].x, vein.blocks[0].y, vein.blocks[0].z] : [spot[0], spot[1] + 1, spot[2]];
        const sees = vein ? createGemGoal(vein.blocks, (x, y, z) => isPosPassable(getRawWorld(), x, y, z), MiningBot.reach - 0.4) : null;
        const leave = vein && vein.walk;
        if (vein) vein.walk = false;
        const isGoal = c
            ? (x, y, z) => {
                  const from = { x: x + 0.5, y, z: z + 0.5 };
                  return isInClickReach(c.x, c.y, c.z, 0, from) && hasLineOfSightToPoint(c.x, c.y + 1.1, c.z, from);
              }
            : vein
              ? (x, y, z) => isSolidAt(x, y - 1, z) && (!leave || dist3(x, y, z, start[0], start[1], start[2]) >= 2) && sees(x, y, z)
              : (x, y, z) => dist3(x, y, z, target[0], target[1], target[2]) <= 3;
        r.early = !leave;
        Object.assign(r, { start, target, body, search: createRouteSearch({ start, target, isGoal, banned: this._badSteps, cellAt: shaftCellAt, canMine: this.mineBlockedCorpses, maxJump: getJumpLimits().up, reach: createReach(body), weight: vein ? GEM_WEIGHT : 0, maxNodes: vein ? GEM_NODES : 0 }) });
    }

    _routeToCorpse(now) {
        this._routeAttempts++;
        this._startRoute({ corpse: this._activeCorpse }, now);
    }

    _endRoute() {
        const goal = this._route && this._route.goal;
        this._route = null;
        this.releaseRotation();
        this.releaseMovement();
        if (goal && goal.vein && this._gemInReach(goal.vein)) this._startGemMining(Date.now());
        else if (goal && goal.corpse && isNearCorpse(goal.corpse)) this._startClaiming(Date.now());
        else if (goal && goal.corpse && this._routeAttempts < 4) {
            this._routeAttempts = 4;
            this._walkToCorpse(goal.corpse);
        } else if (goal && goal.corpse) this._skipCorpse();
        else this.setState(STATE.SCANNING_SHAFT);
    }

    _tickRoute(now) {
        const r = this._route;
        if (!r) {
            this.setState(STATE.SCANNING_SHAFT);
            return;
        }
        const c = r.goal.corpse;
        if (!c) {
            const corpses = this._gem ? [] : this._scanVisibleCorpses();
            if (corpses.length > 0) {
                this._route = null;
                this._activeCorpse = corpses[0];
                this._startPathingToCorpse(this._activeCorpse);
                return;
            }
        } else if (isPlayerOnGround() && canClaimFrom(c) && hasLineOfSightToPoint(c.x, c.y + 1.1, c.z)) {
            this._route = null;
            this.releaseRotation();
            this.releaseMovement();
            this._claimStartedAt = now;
            this._lastClickAt = 0;
            this.setState(STATE.CLAIMING_CORPSE);
            return;
        }

        // In the air, on the run or sneaking we would plan from a block we are about to leave. On a ladder there is no ground to wait for.
        if (!r.search) {
            const v = getRawPlayer().getDeltaMovement();
            const settled = isPlayerOnGround() && !Player.isSneaking() && Math.hypot(Number(v.x), Number(v.z)) < 0.03;
            if (!settled && now - r.since < 800) return;
            this._planRoute(r);
        }
        // On the way there it already comes into reach.
        const vein = r.goal.vein;
        if (vein && r.path && r.early && isPlayerOnGround() && this._gemInReach(vein)) {
            this._route = null;
            this._startGemMining(now);
            return;
        }

        if (!r.path) {
            // Spread the search over ticks so the game doesn't freeze: up to 12ms of each one.
            const sliceEnd = Date.now() + 12;
            let found = null;
            do {
                found = r.search.step(200);
            } while (!found && Date.now() < sliceEnd);
            if (!found) return;
            v6Log('MineshaftMacro', 'route ' + found.path.length + ' steps partial=' + found.partial + ' looked=' + found.expanded + ' exhausted=' + found.exhausted);
            if (found.partial && c && !this._snapshotSaved) {
                this._snapshotSaved = true;
                try {
                    saveShaftSnapshot(r.start, r.target);
                } catch (error) {
                    v6Log('MineshaftMacro', 'snapshot failed: ' + error);
                }
            }
            // No steps needed means the corpse is claimable from the middle of this block, and we are off it.
            if (found.path.length === 0 && (c || vein) && !found.partial) {
                r.centre = true;
                found.path.push({ x: Math.floor(Number(Player.getX())), y: Math.floor(Number(Player.getY()) + 0.5), z: Math.floor(Number(Player.getZ())), mine: [] });
                if (c) v6Log('MineshaftMacro', 'centring at y=' + Number(Player.getY()).toFixed(2) + ' corpse y=' + c.y.toFixed(2) + ' reach=' + canClaimFrom(c) + ' los=' + hasLineOfSightToPoint(c.x, c.y + 1.1, c.z));
            }
            if (vein && found.partial) {
                if (found.exhausted) vein.tries = 3;
                else vein.far = true; // looked long enough from here; the second scan gives it another chance from where we are then
                this._gem.noWay = (this._gem.noWay || 0) + 1;
                if (this._gem.noWay >= 5) {
                    this._finishAndExit('gemstones_done'); // cut off from the rest: do not stand here thinking about every single one
                    return;
                }
                found.path = [];
            }
            if (found.path.length === 0) {
                this._endRoute();
                return;
            }
            r.path = found.path;
            r.partial = found.partial;
            r.since = now;
            return;
        }

        const rotTok = this._leases.rotation || this.acquireRotation(52);
        const movTok = this._leases.movement || this.acquireMovement(52);
        if (!rotTok || !movTok) return;

        // Only the middle of our own block is missing: over there on tiptoe.
        if (r.centre) {
            const n = r.path[0];
            if (Math.hypot(n.x + 0.5 - Number(Player.getX()), n.z + 0.5 - Number(Player.getZ())) <= 0.15 || now - r.since > 3000) {
                this._endRoute();
                return;
            }
            this._aimAt(rotTok, n.x + 0.5, n.y + 1.4, n.z + 0.5);
            MovementController.setWalkTowards(movTok, n.x + 0.5, n.z + 0.5, { sprint: false, sneak: true, jump: false });
            return;
        }

        if (!r.drive) {
            r.nodes = [{ x: r.start[0], y: r.start[1], z: r.start[2], mine: [] }].concat(r.path);
            // Asked for hundreds of times a tick, so each block is looked up once.
            const known = new Map();
            r.known = known;
            const top = (x, y, z) => {
                const k = ((x + 32768) * 65536 + z + 32768) * 1024 + y + 128;
                let h = known.get(k);
                if (h === undefined) known.set(k, (h = topAt(x, y, z)));
                return h;
            };
            r.drive = createDrive({ path: r.nodes, top, climb: (x, y, z) => shaftCellAt(x, y, z) === CLIMB, body: r.body });
        }
        const node = r.nodes[r.drive.index()];
        const block = node && isPlayerOnGround() ? node.mine.find((b) => shaftCellAt(b[0], b[1], b[2]) === MINEABLE) : null;
        let state = 'going';
        if (block) {
            r.known.clear(); // it is about to be gone
            const toolSlot = findMiningToolSlot();
            if (toolSlot >= 0 && Player.getHeldItemIndex() !== toolSlot) {
                const hb = this._leases.hotbar || this.acquireHotbar(52);
                if (hb) HotbarController.selectSlot(hb, toolSlot);
            }
            const aimed = this._aimAt(rotTok, block[0] + 0.5, block[1] + 0.5, block[2] + 0.5) <= 12;
            MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, space: false, sprint: false, shift: false, leftclick: aimed });
            if (r.mining !== block.join()) {
                r.mining = block.join();
                r.since = now;
            }
            if (now - r.since > 6000) state = 'stuck'; // it does not break
        } else {
            const player = getRawPlayer();
            const v = player.getDeltaMovement();
            const step = r.drive.tick({
                x: Number(Player.getX()),
                y: Number(Player.getY()),
                z: Number(Player.getZ()),
                vx: Number(v.x),
                vy: Number(v.y),
                vz: Number(v.z),
                yaw: Number(Player.getYaw()),
                ground: isPlayerOnGround(),
            });
            state = step.state;
            RotationController.updateAngles(rotTok, step.yaw, step.pitch, { speed: BaseProfile.getRotationSpeed() * 1.4, glide: 18, continuous: true });
            MovementController.setKeys(movTok, Object.assign({ leftclick: false }, step.keys));
        }
        if (state === 'going') return;

        if (state === 'done') {
            // End of a partial route: more of the shaft may be loaded now, so plan again from here.
            if (r.partial && (!c || this._routeAttempts < 3)) {
                if (c) this._routeToCorpse(now);
                else if (r.path.length < 4) this._endRoute();
                else this._startRoute(r.goal, now);
            } else {
                this._endRoute();
            }
            return;
        }

        const from = r.nodes[r.drive.index() - 1];
        this._badSteps.add([from.x, from.y, from.z].join() + '>' + [node.x, node.y, node.z].join());
        v6Log('MineshaftMacro', 'route ' + state + ' at step ' + r.drive.index() + ' node=' + node.x + ',' + node.y + ',' + node.z + ' player=' + [Player.getX(), Player.getY(), Player.getZ()].map((n) => Number(n).toFixed(2)) + ' body=' + JSON.stringify(r.body) + ' path=' + r.nodes.map((n) => n.x + '/' + n.y + '/' + n.z).join(' '));
        if (c && !this._snapshotSaved) {
            this._snapshotSaved = true;
            try {
                saveShaftSnapshot(r.start, r.target);
            } catch (error) {
                v6Log('MineshaftMacro', 'snapshot failed: ' + error);
            }
        }
        // Plan again from wherever we ended up before giving up on the goal.
        if (c && this._routeAttempts < 3) this._routeToCorpse(now);
        else this._endRoute();
    }

    // Couldn't get it from here: explore toward it and try again from somewhere else.
    _skipCorpse() {
        if (this._activeCorpse) {
            this._wanted = this._activeCorpse;
            // A corpse that keeps failing waits longer each time, so the others get a turn.
            const key = this._corpseKey(this._activeCorpse);
            const fails = (this._failCounts.get(key) || 0) + 1;
            this._failCounts.set(key, fails);
            this._retryAt.set(key, Date.now() + 20000 * fails);
            if (fails >= 2) this._wanted = null; // stop steering exploration into the same dead end
            // Twice from right beside it and no loot: already looted or unclickable, so stop coming back.
            if (fails >= 2 && isNearCorpse(this._activeCorpse)) this._claimedKeys.add(key);
            const c = this._activeCorpse;
            v6Log('MineshaftMacro', 'will retry ' + c.type + ' corpse, was at (' + [Player.getX(), Player.getY(), Player.getZ()].map((n) => Number(n).toFixed(2)) + ') corpse (' + [c.x, c.y, c.z].map((n) => n.toFixed(2)) + ')');
            // Saved straight away so a miss can be diagnosed while the shaft is still running.
            DiagnosticLogger.dumpLatest('mineshaft.log');
        }
        this._activeCorpse = null;
        this._routeAttempts = 0;
        this.releaseRotation();
        this.releaseMovement();
        this.setState(STATE.SCANNING_SHAFT);
    }

    _startExploringTo(spots) {
        this.releaseRotation();
        this.releaseMovement();
        this.setState(STATE.EXPLORING_SHAFT);
        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 52);
        if (!this._pfToken) {
            this.setState(STATE.SCANNING_SHAFT);
            return;
        }
        const pGen = ++this._pathGen;
        this._pathInFlight = true;
        const session = this.getSessionToken();
        const done = (res) => {
            if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
            this._pathInFlight = false;
            if (res && res.success) return;
            // The native pathfinder gives up on some shaft layouts: take our own route instead.
            const reason = String((res && (res.reason || res.message)) || 'unknown');
            v6Log('MineshaftMacro', 'explore walk failed: ' + reason);
            if (reason === 'released' || reason === 'superseded' || reason.startsWith('preempted')) return;
            this._startRoute({ spot: spots[0] }, Date.now());
        };
        PathfinderService.findPath(this._pfToken, spots, { arrivalRadius: 3.0, chunked: true }).then(done, done);
    }

    getHudMetrics() {
        const rows = [{ label: 'Corpses', value: String(this._corpsesClaimed) }];
        if (this._enemiesKilled > 0 || this.state === STATE.COMBAT_DODGE) {
            rows.push({
                label: 'Shaft Mobs',
                value: this._enemiesKilled + ' cleared' + (this._lastEnemyList.length > 0 ? ' (' + this._lastEnemyList.length + ' near)' : ''),
            });
        }
        return rows;
    }

    _render() {
        if (!this.renderCorpses || !isWorldReady() || !isInMineshaftArea()) return;
        const rgbMap = {
            Lapis: [56, 189, 248],
            Tungsten: [203, 213, 225],
            Umber: [245, 158, 11],
            Vanguard: [250, 204, 21],
            Unknown: [168, 85, 247],
        };
        for (let i = 0; i < this._lastCorpseScanList.length; i++) {
            const c = this._lastCorpseScanList[i];
            EliteVisuals.drawEntityAura(c.x, c.y, c.z, 0.72, 1.9, {
                overrideRgb: rgbMap[c.type] || rgbMap.Unknown,
                label: c.type.toUpperCase() + ' CORPSE',
                esp: true,
            });
        }
        for (let i = 0; i < this._lastEnemyList.length; i++) {
            const en = this._lastEnemyList[i];
            EliteVisuals.drawEntityAura(en.x, en.y, en.z, 0.78, 1.95, {
                overrideRgb: [239, 68, 68],
                label: en.name.toUpperCase(),
                esp: true,
            });
        }
    }
}

export const GlaciteMineshaftMacro = new GlaciteMineshaftMacroModule();
