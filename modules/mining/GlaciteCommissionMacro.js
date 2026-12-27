// V6 GlaciteCommissionMacro: Autonomous Glacite Tunnels Commission Macro.
// Supports all 7 Glacite Tunnels mining commissions (Glacite, Umber, Tungsten, Peridot, Aquamarine, Onyx, Citrine),
// automatic Cold management (/warp camp), Royal Pigeon / Base Camp Emissary claiming, Auto Refuel, and Auto Sell.

import { BaseProfile } from '../../config/BaseProfile';
import { ConfigStore } from '../../config/ConfigStore';
import {
    MCBlockPos,
    getChatEventText,
    getItemDisplayName,
    getItemLore,
    getRawWorld,
    isAirBlock,
    isWorldReady,
    sendServerCommand,
    stripFormatting
} from '../../core/Compat';
import { closeCurrentContainer, getContainerSnapshot } from '../../core/GuiSession';
import { humanTicks } from '../../core/Humanize';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { FastEtherwarpService } from '../../navigation/FastEtherwarpService';
import { PathfinderService } from '../../navigation/PathfinderService';
import { BlockPicker } from '../../services/BlockPicker';
import { EliteVisuals } from '../../services/EliteVisuals';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';
import { AutoSell, countOccupiedMainInvSlots } from '../other/AutoSell';
import { AutoRefuel, readDrillFuel } from './AutoRefuel';
import { GemstoneMacro } from './GemstoneMacro';
import { GLACITE_EMISSARY_LOCATION, GLACITE_VALID_SUBAREAS, matchGlaciteCommission } from './GlaciteData';
import { GlaciteMineshaftMacro } from './GlaciteMineshaftMacro';
import { MiningBot } from './MiningBot';
import { PrioritySortGui } from '../../ui/PrioritySortGui';

const GLACITE_PRIORITY_ITEMS = [
    { id: 'Umber', label: 'Umber Collector', desc: 'High-value Umber veins', color: '#d97706' },
    { id: 'Tungsten', label: 'Tungsten Collector', desc: 'High-value Tungsten veins', color: '#94a3b8' },
    { id: 'Peridot', label: 'Peridot Gemstone', desc: 'Peridot Gemstone Collector', color: '#22c55e' },
    { id: 'Aquamarine', label: 'Aquamarine Gemstone', desc: 'Aquamarine Gemstone Collector', color: '#38bdf8' },
    { id: 'Onyx', label: 'Onyx Gemstone', desc: 'Onyx Gemstone Collector', color: '#64748b' },
    { id: 'Citrine', label: 'Citrine Gemstone', desc: 'Citrine Gemstone Collector', color: '#eab308' },
    { id: 'Glacite', label: 'Glacite Collector', desc: 'Glacite Packed Ice veins', color: '#60a5fa' },
];
const DEFAULT_GLACITE_PRIORITY = ['Umber', 'Tungsten', 'Peridot', 'Aquamarine', 'Onyx', 'Citrine', 'Glacite'];

const GEMSTONE_MATERIALS = new Set(['Peridot', 'Aquamarine', 'Onyx', 'Citrine']);

const CAMP_ENTRANCE_HOPS = {
    Onyx: [[-13, 120, 227]],
    Peridot: [[-16, 145, 236]],
    Citrine: [[-16, 145, 236]],
    Aquamarine: [[-3, 147, 239]],
    Umber: [[12, 120, 253]],
    Tungsten: [[12, 120, 253]],
    Glacite: [[12, 120, 253]],
};

const MATERIAL_VERIFY_REGS = {
    Glacite: ['minecraft:packed_ice'],
    Umber: ['minecraft:terracotta', 'minecraft:brown_terracotta', 'minecraft:smooth_red_sandstone'],
    Tungsten: ['minecraft:clay', 'minecraft:infested_cobblestone'],
    Peridot: ['minecraft:green_stained_glass', 'minecraft:green_stained_glass_pane'],
    Aquamarine: ['minecraft:blue_stained_glass', 'minecraft:blue_stained_glass_pane'],
    Onyx: ['minecraft:black_stained_glass', 'minecraft:black_stained_glass_pane'],
    Citrine: ['minecraft:brown_stained_glass', 'minecraft:brown_stained_glass_pane'],
};

const MATERIAL_VERIFY_TYPES = {};
const _verifyKeys = Object.keys(MATERIAL_VERIFY_REGS);
for (let _vi = 0; _vi < _verifyKeys.length; _vi++) {
    const _k = _verifyKeys[_vi];
    const _arr = [];
    for (let _bi = 0; _bi < MATERIAL_VERIFY_REGS[_k].length; _bi++) {
        try {
            _arr.push(new BlockType(MATERIAL_VERIFY_REGS[_k][_bi]));
        } catch (error) {}
    }
    MATERIAL_VERIFY_TYPES[_k] = _arr;
}

function countLoadedTargetBlocksNear(wp, material, boxRadius) {
    const types = MATERIAL_VERIFY_TYPES[material];
    if (!types || types.length === 0 || !wp) return -1;
    const px = Number(Player.getX());
    const pz = Number(Player.getZ());
    const vx = Math.floor(wp[0]);
    const vy = Math.floor(wp[1]);
    const vz = Math.floor(wp[2]);
    // Distant chunks (>88m) may not be loaded — return -1 (unknown)
    if (Math.hypot(vx - px, vz - pz) > 88) return -1;
    const r = Number.isFinite(boxRadius) && boxRadius > 0 ? Math.floor(boxRadius) : 4;
    try {
        const found = World.getBlocksInBox(vx - r, vy - 2, vz - r, vx + r, vy + Math.max(3, r), vz + r, types);
        if (!found) return 0;
        return typeof found.length === 'number' ? found.length : typeof found.size === 'function' ? Number(found.size()) : 0;
    } catch (error) {
        return -1;
    }
}

// The block to look at while walking up to a vein: the nearest one with an open side, seen from where the walk ends. Clay before cobblestone.
function pickVeinBlock(node, material) {
    const types = MATERIAL_VERIFY_TYPES[material];
    if (!types || types.length === 0) return null;
    const world = getRawWorld();
    const eye = { x: node.x + 0.5, y: node.y + 2.62, z: node.z + 0.5 };
    const search = (list) => {
        const found = World.getBlocksInBox(node.x - 4, node.y - 1, node.z - 4, node.x + 4, node.y + 5, node.z + 4, list);
        const count = !found ? 0 : typeof found.length === 'number' ? found.length : Number(found.size());
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < count; i++) {
            const b = typeof found.length === 'number' ? found[i] : found.get(i);
            const x = Math.floor(b.x);
            const y = Math.floor(b.y);
            const z = Math.floor(b.z);
            const d = dist3(eye.x, eye.y, eye.z, x + 0.5, y + 0.5, z + 0.5);
            if (d >= bestDist || y < node.y + 1) continue;
            const open = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]].some((s) => isPosPassable(world, x + s[0], y + s[1], z + s[2]));
            if (!open) continue;
            best = { x, y, z };
            bestDist = d;
        }
        return best;
    };
    return (material === 'Tungsten' && search(types.slice(0, 1))) || search(types);
}

function compareScoredVeins(a, b) {
    return b.score - a.score;
}

const STATE = {
    IDLE: 'IDLE',
    CHOOSING: 'CHOOSING',
    TRAVELING: 'TRAVELING',
    MINING: 'MINING',
    MINESHAFT: 'MINESHAFT',
    CLAIMING: 'CLAIMING',
    WAITING_GUI_CLOSE: 'WAITING_GUI_CLOSE',
    WAITING_COLD: 'WAITING_COLD',
};

const TRAVEL_MODES = ['Walk', 'Fast Etherwarp', 'SUPER Fast Etherwarp'];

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

function compareByDist(a, b) {
    return a.d - b.d;
}

// GlaciteData waypoints are solid vein-block coordinates (often inside walls/pillars).
// Expands each vein waypoint to nearby standable support-block floor spots (solid at y, 2 air above)
// within mining reach so native PathfinderService always receives valid walkable goals.
function expandVeinGoalsToStandable(waypoints) {
    const world = getRawWorld();
    if (!world || !Array.isArray(waypoints) || waypoints.length === 0) return waypoints || [];
    const seen = new Set();
    const out = [];

    for (let wi = 0; wi < waypoints.length; wi++) {
        const wp = waypoints[wi];
        const vx = Math.floor(wp[0]);
        const vy = Math.floor(wp[1]);
        const vz = Math.floor(wp[2]);
        const localSpots = [];

        for (let dx = -3; dx <= 3; dx++) {
            for (let dz = -3; dz <= 3; dz++) {
                if (dx * dx + dz * dz > 11) continue;
                for (let dy = -3; dy <= 1; dy++) {
                    const sx = vx + dx;
                    const sy = vy + dy;
                    const sz = vz + dz;
                    if (isPosPassable(world, sx, sy, sz)) continue;
                    if (!isPosPassable(world, sx, sy + 1, sz) || !isPosPassable(world, sx, sy + 2, sz)) continue;
                    const d = Math.hypot(dx, dy + 1.62, dz);
                    if (d > 4.4) continue;
                    // Prefer standing 1.5-3.0 blocks back on the open side facing the vein (not right on top of it)
                    const horiz = Math.hypot(dx, dz);
                    const standoffCost = Math.abs(horiz - 2.2) + Math.abs(dy + 1) * 0.6;
                    localSpots.push({ x: sx, y: sy, z: sz, d: standoffCost });
                }
            }
        }

        if (localSpots.length > 0) {
            localSpots.sort(compareByDist);
            const take = Math.min(3, localSpots.length);
            for (let s = 0; s < take; s++) {
                const sp = localSpots[s];
                const key = sp.x + ',' + sp.y + ',' + sp.z;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push([sp.x, sp.y, sp.z]);
            }
        } else {
            // Unloaded chunk or open top fallback: preserve raw waypoint
            const key = vx + ',' + vy + ',' + vz;
            if (!seen.has(key)) {
                seen.add(key);
                out.push([vx, vy, vz]);
            }
        }
    }

    return out.length > 0 ? out : waypoints;
}

function findHotbarSlotByKeywords(keywords) {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
    for (let slot = 0; slot < 9; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack) continue;
        const name = getItemDisplayName(stack).toLowerCase();
        if (!name) continue;
        for (let k = 0; k < keywords.length; k++) {
            if (name.includes(keywords[k])) return slot;
        }
    }
    return -1;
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

class GlaciteCommissionMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Glacite Commission Macro',
            subcategory: 'Mining',
            description: 'Does commissions in the Glacite Tunnels, for every kind of gemstone and ore there.',
            tooltip: 'Warps to camp when it gets too cold. Claims with a Royal Pigeon or at the emissary.',
            theme: '#38bdf8',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.bindToggleKey();

        this.travelMode = 'Walk';
        this.coldThreshold = 50;
        this.useRoyalPigeon = true;
        this.avoidanceRadius = 10;
        this.autoWarpCamp = true;
        this.veinStallSec = 4;
        this.claimDelayTicks = 6;
        this.commTimeoutMinutes = 5;
        this.autoRefuelDrill = true;
        this.autoSellFullInv = true;
        this.autoEnterMineshaft = true;
        this.notifyOnComplete = true;

        this._commissions = [];
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._pauseTicks = 0;
        this._completedCount = 0;
        this._pfToken = null;
        this._ewToken = null;
        this._travelInFlight = false;
        this._travelPurpose = null;
        this._travelGen = 0;
        this._claimGuiOpenedAt = 0;
        this._claimedInGui = false;
        this._guiCloseWaitTicks = 0;
        this._npcRotPending = false;
        this._npcRotStartedAt = 0;
        this._lastAreaWarpAt = 0;
        this._outOfAreaTicks = 0;
        this._pathFailCount = 0;
        this._veinScanningSince = 0;
        this._veinMovingSince = 0;
        this._visitedVeins = new Map();
        this._lastCompletedName = null;
        this._ignoreTabUntil = 0;
        this._syncedFromGui = false;
        this._failedTasks = new Map();
        this._fuelCheckTick = 0;
        this._sellCheckTick = 0;
        this._noCommLogAt = 0;
        const savedOrder = ConfigStore.getValue(this.name, 'priorityOrder', DEFAULT_GLACITE_PRIORITY);
        this._priorityOrder = Array.isArray(savedOrder) && savedOrder.length > 0 ? savedOrder.slice() : DEFAULT_GLACITE_PRIORITY.slice();

        this.addAction(
            'Priority Sort',
            'Configure',
            () => this._openPrioritySort(),
            'Open the Priority Sort menu to rank which Glacite commissions are picked first.'
        );
        this.addDropdown(
            'Travel Mode',
            TRAVEL_MODES,
            0,
            (_i, lbl) => (this.travelMode = String(lbl || 'Walk')),
            'How the macro travels between Glacite Tunnels veins.'
        );
        this.addSlider(
            'Cold Warp Threshold',
            10,
            90,
            50,
            (v) => (this.coldThreshold = Math.max(10, Math.min(90, Math.floor(Number(v) || 50)))),
            'Warps to /warp camp to warm up whenever Cold exceeds this value.'
        );
        this.addToggle(
            'Use Royal Pigeon',
            (v) => (this.useRoyalPigeon = !!v),
            'Claims commissions instantly via Royal Pigeon in hotbar instead of walking to Base Camp Emissary.',
            true
        );
        this.addSlider(
            'Avoidance Radius',
            0,
            30,
            10,
            (v) => (this.avoidanceRadius = Math.max(0, Math.min(30, Math.floor(Number(v) || 0)))),
            'Skips veins with another player within this radius.'
        );
        this.addToggle(
            'Auto Warp Base Camp',
            (v) => (this.autoWarpCamp = !!v),
            'Automatically warps back to /warp camp (and /play skyblock from Lobby/Limbo) if kicked or outside Glacite Tunnels. Never warps after normal commissions.',
            true
        );
        this.addSlider(
            'Vein Relocate Delay (s)',
            2,
            12,
            4,
            (v) => (this.veinStallSec = Math.max(2, Math.min(12, Math.floor(Number(v) || 4)))),
            'Seconds with no blocks in reach before moving to another vein.'
        );
        this.addSlider(
            'Claim Click Delay (ticks)',
            1,
            12,
            6,
            (v) => (this.claimDelayTicks = Math.max(1, Math.min(12, Math.floor(Number(v) || 6)))),
            'Ticks to wait between commission claim clicks.'
        );
        this.addSlider(
            'Commission Timeout (min)',
            2,
            15,
            5,
            (v) => (this.commTimeoutMinutes = Math.max(2, Math.min(15, Math.floor(Number(v) || 5)))),
            'Failsafe: if a commission is not finished within this many minutes, /warp camp and restart.'
        );
        this.addToggle(
            'Auto Refuel Drill',
            (v) => (this.autoRefuelDrill = !!v),
            'Automatically triggers Auto Drill Refuel when your drill runs out of fuel.',
            true
        );
        this.addToggle(
            'Auto Sell Full Inv',
            (v) => (this.autoSellFullInv = !!v),
            'Automatically triggers Auto Sell when your main inventory fills up.',
            true
        );
        this.addToggle(
            'Auto Enter Mineshafts',
            (v) => (this.autoEnterMineshaft = !!v),
            'Automatically enters spawned Glacite Mineshaft portals, claims Frozen Corpses via Glacite Mineshaft Macro, and returns to commissions.',
            true
        );
        this.addToggle(
            'Notify On Complete',
            (v) => (this.notifyOnComplete = !!v),
            'Shows a toast notification whenever a Glacite commission completes.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('chat', (event) => this._onChat(event));
        this.on('step', () => this._syncTabCommissions(), { delay: 1 });
        this.on('worldUnload', () => this._resetForWorldChange(45));
        this.skyblockEvent('death', () => this._resetForWorldChange(25));
        this.skyblockEvent('serverchange', () => this._resetForWorldChange(45));
        this.skyblockEvent('emptydrill', () => {
            if (!this.enabled || !this.autoRefuelDrill || AutoRefuel.isRefueling()) return;
            AutoRefuel.triggerRefuel('Glacite Commission Macro — drill empty');
        });
        this.skyblockEvent('commissioncomplete', () => {
            if (!this.enabled) return;
            this._completedCount++;
            if (this.notifyOnComplete) {
                showNotification('Glacite Commission Complete', 'Claiming reward (' + this._completedCount + ' done)', 'SUCCESS', 3500);
            }
            this._beginClaiming();
        });
        this.render3D(() => this._render());
    }

    onEnable() {
        this._resetRuntime();
        this.requestUngrab();
        this.setState(STATE.CHOOSING);
        this.message('&aEnabled &7(' + this.travelMode + ' | Cold < ' + this.coldThreshold + ')');
        this._syncTabCommissions();
    }

    onDisable() {
        this._stopSubsystems();
        this._resetRuntime();
        this.message('&cDisabled &7(' + this._completedCount + ' done)');
    }

    _resetRuntime() {
        this._commissions = [];
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._pauseTicks = 0;
        this._travelInFlight = false;
        this._travelPurpose = null;
        this._travelGen = (this._travelGen || 0) + 1;
        this._claimGuiOpenedAt = 0;
        this._claimedInGui = false;
        this._guiCloseWaitTicks = 0;
        this._npcRotPending = false;
        this._npcRotStartedAt = 0;
        this._outOfAreaTicks = 0;
        this._pathFailCount = 0;
        this._veinScanningSince = 0;
        this._veinMovingSince = 0;
        this._visitedVeins = new Map();
        this._lastCompletedName = null;
        this._ignoreTabUntil = 0;
        this._syncedFromGui = false;
        if (this._failedTasks) this._failedTasks.clear();
    }

    _releaseTravelTokens() {
        this._travelGen = (this._travelGen || 0) + 1;
        this._travelInFlight = false;
        this._travelPurpose = null;
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        if (this._ewToken) {
            FastEtherwarpService.release(this._ewToken);
            this._ewToken = null;
        }
    }

    _isGemstoneTask(task) {
        return !!(task && GEMSTONE_MATERIALS.has(task.material));
    }

    _getActiveMiner() {
        return this._isGemstoneTask(this._currentTask) ? GemstoneMacro : MiningBot;
    }

    _stopSubsystems() {
        this._npcRotPending = false;
        if (MiningBot.enabled && MiningBot.parentOwner === this.name) {
            MiningBot.toggle(false);
        }
        if (GemstoneMacro.enabled && GemstoneMacro.parentOwner === this.name) {
            GemstoneMacro.toggle(false);
        }
        if (GlaciteMineshaftMacro.enabled && GlaciteMineshaftMacro.parentOwner === this.name) {
            GlaciteMineshaftMacro.toggle(false);
        }
        this._releaseTravelTokens();
        this.releaseRotation();
        this.releaseMovement();
        this.releaseHotbar(false);
        this.releaseGui();
    }

    _resetForWorldChange(delayTicks) {
        if (!this.enabled) return;
        // Never interrupt an active GlaciteMineshaftMacro handoff during shaft entry/exit world loads!
        if (this.state === STATE.MINESHAFT) return;
        const keepState =
            this.state === STATE.WAITING_COLD || this.state === STATE.CLAIMING ? this.state : STATE.CHOOSING;
        this._stopSubsystems();
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._veinScanningSince = 0;
        if (this._failedTasks) this._failedTasks.clear();
        this._pauseTicks = Math.max(10, delayTicks || 40);
        this.setState(keepState);
    }

    _syncTabCommissions() {
        if (!isWorldReady()) return;
        const fresh = WorldInfo.readCommissions();
        if (fresh.length === 0) return;

        const now = Date.now();
        if (this._ignoreTabUntil && now < this._ignoreTabUntil) {
            if (this._syncedFromGui) return;
            const stillHasDone = fresh.some((c) => c.progress >= 1);
            if (stillHasDone) return;
            if (this._lastCompletedName) {
                const doneLower = String(this._lastCompletedName).toLowerCase();
                if (fresh.some((c) => String(c.name || '').toLowerCase() === doneLower)) return;
            }
            this._ignoreTabUntil = 0;
            this._lastCompletedName = null;
        } else {
            this._syncedFromGui = false;
            this._ignoreTabUntil = 0;
        }
        this._commissions = fresh;
    }

    _getPriorityRank(material) {
        const idx = this._priorityOrder.indexOf(material);
        return idx >= 0 ? idx : 99;
    }

    _openPrioritySort() {
        PrioritySortGui.open({
            title: 'Glacite Priority Sort',
            items: GLACITE_PRIORITY_ITEMS,
            currentOrder: this._priorityOrder,
            defaultOrder: DEFAULT_GLACITE_PRIORITY,
            onChange: (nextOrder) => {
                this._priorityOrder = nextOrder.slice();
                ConfigStore.setValue(this.name, 'priorityOrder', this._priorityOrder);
                ConfigStore.flush();
            },
        });
    }

    _equipMiningTool() {
        const slot = findHotbarSlotByKeywords(['drill', 'gauntlet', 'pickaxe', 'pickonimbus']);
        if (slot < 0) return false;
        if (Player.getHeldItemIndex() !== slot) {
            const tok = this._leases.hotbar || this.acquireHotbar(45);
            if (tok) HotbarController.selectSlot(tok, slot);
        }
        return true;
    }

    _getAvoidancePlayers() {
        if (this.avoidanceRadius <= 0 || !isWorldReady()) return [];
        const players = World.getAllPlayers();
        if (!players) return [];
        const selfUuid = typeof Player.getUUID === 'function' ? String(Player.getUUID() || '') : '';
        const isIdx = typeof players.length === 'number';
        const len = isIdx ? players.length : typeof players.size === 'function' ? Number(players.size()) : 0;
        const out = [];
        for (let i = 0; i < len; i++) {
            const p = isIdx ? players[i] : players.get(i);
            if (!p) continue;
            const uuidObj = typeof p.getUUID === 'function' ? p.getUUID() : null;
            if (String(uuidObj || '') === selfUuid) continue;
            const ver = uuidObj && typeof uuidObj.version === 'function' ? Number(uuidObj.version()) : -1;
            if (ver === 4) {
                out.push({ x: Number(p.getX()), y: Number(p.getY()), z: Number(p.getZ()) });
            }
        }
        return out;
    }

    _filterSafeWaypoints(waypoints, avoid) {
        if (!Array.isArray(waypoints) || waypoints.length === 0) return [];
        if (this.avoidanceRadius <= 0 || !avoid || avoid.length === 0) return waypoints.slice();
        const r = this.avoidanceRadius;
        const safe = [];
        for (let i = 0; i < waypoints.length; i++) {
            const wp = waypoints[i];
            let occupied = false;
            for (let j = 0; j < avoid.length; j++) {
                const e = avoid[j];
                if (dist3(e.x, e.y, e.z, wp[0], wp[1], wp[2]) < r) {
                    occupied = true;
                    break;
                }
            }
            if (!occupied) safe.push(wp);
        }
        return safe;
    }

    _handoffToMineshaft() {
        this.message('&dMineshaft detected! &7Stopping Commission Macro and launching Glacite Mineshaft Macro...');
        v6Log('GlaciteComm', 'full handoff -> stopping GlaciteCommissionMacro and launching GlaciteMineshaftMacro');
        // FULLY disable GlaciteCommissionMacro so its listeners/mining/claim timers cannot interfere!
        this.toggle(false);
        GlaciteMineshaftMacro.startForCommission(() => {
            if (!this.enabled) {
                this.toggle(true);
            }
        });
    }

    _onChat(event) {
        if (!this.enabled) return;
        let msg = getChatEventText(event);
        if (!msg) {
            try {
                msg = ChatLib.removeFormatting(ChatLib.getChatMessage(event) || '');
            } catch (error) {}
        }
        if (!msg) return;
        const lower = msg.toLowerCase();
        if (lower.includes('found a glacite mineshaft portal') || lower.includes('mineshaft portal spawned nearby')) {
            showNotification('Glacite Mineshaft!', 'A Mineshaft portal spawned nearby!', 'WARNING', 5000);
            v6Log('GlaciteComm', 'mineshaft portal detected autoEnter=' + this.autoEnterMineshaft);
            if (this.autoEnterMineshaft) {
                this._handoffToMineshaft();
                return;
            }
            this.message('&dMineshaft portal spawned! &7Relocating to a fresh vein...');
            if (this.state === STATE.MINING) {
                if (this._activeWaypoint) this._markVeinVisited(this._activeWaypoint, 60000);
                this._markVeinVisited([Number(Player.getX()), Number(Player.getY()), Number(Player.getZ())], 60000);
                this._stopSubsystems();
                this._pauseTicks = humanTicks(10);
                this.setState(STATE.CHOOSING);
            }
        }
    }

    _filterPopulatedWaypoints(waypoints, material) {
        if (!Array.isArray(waypoints) || waypoints.length === 0) return [];
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const scored = [];
        let maxLoadedCount = 0;

        for (let i = 0; i < waypoints.length; i++) {
            const wp = waypoints[i];
            const count = countLoadedTargetBlocksNear(wp, material, 4);
            if (count === 0) continue; // Skip completely empty loaded veins
            if (count > maxLoadedCount) maxLoadedCount = count;
            const effBlocks = count > 0 ? Math.min(24, count) : 8; // Unloaded distant chunks get neutral 8-block estimate
            const travelCost = dist3(px, py, pz, wp[0], wp[1], wp[2]) + Math.abs(wp[1] - py) * 2.0;
            // Favor fuller veins with more mineable blocks without ignoring reachable nearby veins
            const score = effBlocks * 2.5 - travelCost;
            scored.push({ wp, count, score });
        }

        if (scored.length === 0) return waypoints.slice();

        // Drop sparse < 3-block scraps whenever fuller veins exist
        let filtered = scored;
        if (maxLoadedCount >= 6) {
            const minBlocks = Math.max(4, Math.floor(maxLoadedCount * 0.35));
            const rich = scored.filter((s) => s.count < 0 || s.count >= minBlocks);
            if (rich.length > 0) filtered = rich;
        } else if (maxLoadedCount >= 3) {
            const decent = scored.filter((s) => s.count < 0 || s.count >= 3);
            if (decent.length > 0) filtered = decent;
        }

        filtered.sort(compareScoredVeins);
        const topCount = Math.min(8, filtered.length);
        const out = [];
        for (let i = 0; i < topCount; i++) {
            out.push(filtered[i].wp);
        }
        return out;
    }

    _markVeinVisited(wp, durationMs) {
        if (!wp || !this._visitedVeins) return;
        const key = Math.floor(wp[0]) + ',' + Math.floor(wp[1]) + ',' + Math.floor(wp[2]);
        this._visitedVeins.set(key, {
            x: Number(wp[0]),
            y: Number(wp[1]),
            z: Number(wp[2]),
            until: Date.now() + (durationMs || 180000),
        });
    }

    _filterUnvisitedWaypoints(waypoints) {
        if (!Array.isArray(waypoints) || waypoints.length === 0) return [];
        if (!this._visitedVeins || this._visitedVeins.size === 0) return waypoints.slice();
        const now = Date.now();
        const activeVisited = [];
        this._visitedVeins.forEach((entry, key) => {
            if (!entry || entry.until <= now) {
                this._visitedVeins.delete(key);
            } else {
                activeVisited.push(entry);
            }
        });
        if (activeVisited.length === 0) return waypoints.slice();

        const fresh = waypoints.filter((wp) => {
            for (let i = 0; i < activeVisited.length; i++) {
                const v = activeVisited[i];
                if (dist3(wp[0], wp[1], wp[2], v.x, v.y, v.z) <= 10) return false;
            }
            return true;
        });
        if (fresh.length > 0) return fresh;
        // All veins visited recently — clear cooldowns so we wrap around cleanly
        this._visitedVeins.clear();
        return waypoints.slice();
    }

    _pickClosestWaypoint(waypoints) {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let best = waypoints[0];
        let bestCost = Infinity;
        for (let i = 0; i < waypoints.length; i++) {
            const wp = waypoints[i];
            // Weight vertical elevation difference 2x so we clear same-level veins before climbing/dropping tiers
            const cost = dist3(px, py, pz, wp[0], wp[1], wp[2]) + Math.abs(wp[1] - py) * 2.0;
            if (cost < bestCost) {
                bestCost = cost;
                best = wp;
            }
        }
        return best;
    }

    _ensureInGlaciteArea() {
        if (!this.autoWarpCamp) return true;
        const area = String(WorldInfo.getArea() || '').trim();
        const sub = String(WorldInfo.getSubArea() || '').trim();
        const subLower = sub.toLowerCase();
        const validSub =
            GLACITE_VALID_SUBAREAS.includes(sub) ||
            area === 'Glacite Tunnels' ||
            subLower.includes('glacite') ||
            subLower.includes('base camp') ||
            subLower.includes('fossil') ||
            ((!sub || sub === 'Unknown') && area === 'Dwarven Mines' && Number(Player.getZ()) >= 150);
        if ((area === 'Dwarven Mines' || area === 'Glacite Tunnels') && validSub) {
            this._outOfAreaTicks = 0;
            return true;
        }
        this._outOfAreaTicks++;
        if (this._outOfAreaTicks < 25) return false;

        if (this.state !== STATE.CHOOSING && this.state !== STATE.WAITING_COLD) {
            this._stopSubsystems();
            this._currentTask = null;
            this._activeWaypoint = null;
            this.setState(STATE.CHOOSING);
        }

        const now = Date.now();
        if (now - this._lastAreaWarpAt > 7500) {
            this._lastAreaWarpAt = now;
            const lower = area.toLowerCase();
            if (!area || lower === 'unknown' || lower.includes('limbo') || lower.includes('lobby')) {
                this.message('&eWarped out (' + (area || 'Lobby') + ') — running /play skyblock...');
                sendServerCommand('play skyblock');
            } else {
                this.message('&eNot in Glacite Tunnels (' + (sub || area) + ') — running /warp camp...');
                sendServerCommand('warp camp');
            }
            this._pauseTicks = humanTicks(45);
        }
        return false;
    }

    _travelToGoals(waypoints, purpose, onDone) {
        if (!Array.isArray(waypoints) || waypoints.length === 0) {
            onDone(false, 'no_waypoints');
            return;
        }
        this._activeWaypoint = this._pickClosestWaypoint(waypoints);
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const arrivalCheck = purpose === 'EMISSARY' ? 2.6 : 4.5;
        if (dist3(px, py, pz, this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]) <= arrivalCheck) {
            onDone(true);
            return;
        }

        this._stopSubsystems();
        const navGoals = purpose === 'TASK' || purpose === 'VEIN_RELOCATE' ? expandVeinGoalsToStandable(waypoints) : waypoints;
        const travelGen = ++this._travelGen;
        this._travelInFlight = true;
        this._travelPurpose = purpose;
        const session = this.getSessionToken();

        const runWalk = () => {
            if (!this.isSessionValid(session) || travelGen !== this._travelGen) return;
            this.releaseRotation();
            this.releaseMovement();
            if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 50);
            if (!this._pfToken) {
                this._travelInFlight = false;
                onDone(false, 'pf_lease_denied');
                return;
            }
            // Up to a vein in one go: the eyes are on it before we are there, and mining begins as soon as it is in reach.
            const material = purpose === 'EMISSARY' || !this._currentTask ? null : this._currentTask.material;
            this._facing = null;
            PathfinderService.findPath(this._pfToken, navGoals, {
                arrivalRadius: purpose === 'EMISSARY' ? 2.2 : 2.5,
                chunked: true,
                lookAt: material
                    ? (node) => {
                          this._facing = pickVeinBlock(node, material);
                          return this._facing ? { x: this._facing.x + 0.5, y: this._facing.y + 0.5, z: this._facing.z + 0.5 } : null;
                      }
                    : null,
                until: () => {
                    const b = this._facing;
                    if (!b) return false;
                    const reach = Math.min(4.2, Number((this._isGemstoneTask(this._currentTask) ? GemstoneMacro : MiningBot).reach) || 4.2);
                    return dist3(Number(Player.getX()), Number(Player.getY()) + 1.62, Number(Player.getZ()), b.x + 0.5, b.y + 0.5, b.z + 0.5) <= reach - 0.2 && BlockPicker.hasLineOfSight(b);
                },
            })
                .then((res) => {
                    if (travelGen !== this._travelGen) return;
                    this._releaseTravelTokens();
                    if (!this.isSessionValid(session)) return;
                    if (res && res.success) {
                        this._activeWaypoint = this._pickClosestWaypoint(waypoints);
                        onDone(true);
                        return;
                    }
                    const closest = this._pickClosestWaypoint(waypoints);
                    const curD = closest
                        ? dist3(Number(Player.getX()), Number(Player.getY()), Number(Player.getZ()), closest[0], closest[1], closest[2])
                        : Infinity;
                    const closeEnough = purpose === 'EMISSARY' ? curD <= 4.0 : curD <= 7.0;
                    if (closeEnough && closest) this._activeWaypoint = closest;
                    onDone(closeEnough, res && res.reason ? String(res.reason) : 'no_path');
                })
                .catch((err) => {
                    if (travelGen !== this._travelGen) return;
                    this._releaseTravelTokens();
                    if (this.isSessionValid(session)) onDone(false, err && err.message ? String(err.message) : 'path_error');
                });
        };

        // Only use Fast Etherwarp when traveling TO a distant new commission (never when relocating between veins
        // and never on short hops.)
        const isGemTask = this._isGemstoneTask(this._currentTask);
        const goalDist = dist3(px, py, pz, this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]);
        const minEwDist = isGemTask ? 34 : 28;
        const allowEtherwarp = this.travelMode.includes('Etherwarp') && purpose === 'TASK' && goalDist >= minEwDist;
        if (allowEtherwarp) {
            if (!this._ewToken) this._ewToken = FastEtherwarpService.acquire(this.name, 50);
            if (this._ewToken) {
                FastEtherwarpService.findPath(this._ewToken, navGoals, {
                    goalRadius: isGemTask ? 5 : 3,
                    restoreSlot: false,
                    superFast: this.travelMode.startsWith('SUPER'),
                })
                    .then((res) => {
                        if (!this.isSessionValid(session) || travelGen !== this._travelGen) return;
                        if (this._ewToken) {
                            FastEtherwarpService.release(this._ewToken);
                            this._ewToken = null;
                        }
                        if (res && res.success) {
                            const closest = this._pickClosestWaypoint(waypoints);
                            const curD = closest
                                ? dist3(
                                      Number(Player.getX()),
                                      Number(Player.getY()),
                                      Number(Player.getZ()),
                                      closest[0],
                                      closest[1],
                                      closest[2]
                                  )
                                : Infinity;
                            // Walk the final approach right up to the vein so we land cleanly in mining reach
                            if (curD > 2.8) {
                                runWalk();
                            } else {
                                if (closest) this._activeWaypoint = closest;
                                this._releaseTravelTokens();
                                onDone(true);
                            }
                        } else {
                            runWalk();
                        }
                    })
                    .catch(() => {
                        if (travelGen !== this._travelGen) return;
                        if (this._ewToken) {
                            FastEtherwarpService.release(this._ewToken);
                            this._ewToken = null;
                        }
                        runWalk();
                    });
                return;
            }
        }

        runWalk();
    }

    _beginClaiming() {
        const finishedName = this._currentTask ? this._currentTask.name : null;
        this._stopSubsystems();
        this._lastCompletedName = finishedName;
        this._commissions = [];
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._claimGuiOpenedAt = 0;
        this._claimedInGui = false;
        const now = Date.now();
        this._ignoreTabUntil = now + 4500;
        v6Log('GlaciteComm', 'commission finished (' + (finishedName || 'unknown') + ') -> claiming in place');
        this._pauseTicks = humanTicks(4);
        this.setState(STATE.CLAIMING);
    }

    _startMiningAtSpot() {
        if (!this._currentTask) {
            this.setState(STATE.CHOOSING);
            return;
        }
        if (Client.isInGui()) {
            this.setState(STATE.WAITING_GUI_CLOSE);
            return;
        }
        this._equipMiningTool();
        this._releaseTravelTokens();
        this.releaseHotbar(false);
        this.releaseMovement();
        this.releaseRotation();

        this._veinScanningSince = 0;
        this._veinMovingSince = 0;
        this._minesSince = Date.now();
        this.setState(STATE.MINING);

        if (this._isGemstoneTask(this._currentTask)) {
            if (MiningBot.enabled && MiningBot.parentOwner === this.name) {
                MiningBot.toggle(false);
            }
            GemstoneMacro.setTargetGemstone(this._currentTask.material);
            if (!GemstoneMacro.enabled) {
                GemstoneMacro.toggle(true, { parentOwner: this.name });
            }
        } else {
            if (GemstoneMacro.enabled && GemstoneMacro.parentOwner === this.name) {
                GemstoneMacro.toggle(false);
            }
            MiningBot.setTargetMaterial(this._currentTask.material || 'Glacite');
            MiningBot.setMovementOverrides({ activeMiningMove: 'needed', approachRadius: 6 });
            if (!MiningBot.enabled) {
                MiningBot.toggle(true, { parentOwner: this.name });
            }
        }
        // Begin with the block we are already looking at: the miners like what is next to the last one.
        if (this._facing) this._getActiveMiner()._lastBroken = this._facing;
        this._facing = null;
    }

    _hasAnyCompletedCommission() {
        const now = Date.now();
        if (this._syncedFromGui && this._ignoreTabUntil && now < this._ignoreTabUntil) return false;
        for (let i = 0; i < this._commissions.length; i++) {
            if (this._commissions[i].progress >= 1) return true;
        }
        return false;
    }

    _handleChoosing() {
        if (!this._ensureInGlaciteArea()) return;
        this._syncTabCommissions();
        if (this._commissions.length === 0) return;

        for (let i = 0; i < this._commissions.length; i++) {
            const c = this._commissions[i];
            if (c.progress >= 1) {
                this._currentTask = { name: c.name };
                this._beginClaiming();
                return;
            }
        }

        const tasks = [];
        for (let i = 0; i < this._commissions.length; i++) {
            const c = this._commissions[i];
            if (c.progress >= 1) continue;
            const matched = matchGlaciteCommission(c.name);
            if (matched && matched.waypoints.length > 0) tasks.push(matched);
        }

        if (tasks.length === 0) {
            const now = Date.now();
            if (now - this._noCommLogAt > 6000) {
                this._noCommLogAt = now;
                this.message('&eNo supported Glacite mining commissions found in TabList.');
            }
            this._pauseTicks = humanTicks(30);
            return;
        }

        const nowMs = Date.now();
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        tasks.sort((a, b) => {
            const aFail = (this._failedTasks.get(a.name.toLowerCase()) || 0) > nowMs ? 1 : 0;
            const bFail = (this._failedTasks.get(b.name.toLowerCase()) || 0) > nowMs ? 1 : 0;
            if (aFail !== bFail) return aFail - bFail;
            const aRank = this._getPriorityRank(a.material);
            const bRank = this._getPriorityRank(b.material);
            if (aRank !== bRank) return aRank - bRank;
            const wa = this._pickClosestWaypoint(a.waypoints);
            const wb = this._pickClosestWaypoint(b.waypoints);
            return dist3(px, py, pz, wa[0], wa[1], wa[2]) - dist3(px, py, pz, wb[0], wb[1], wb[2]);
        });

        const avoid = this._getAvoidancePlayers();
        let chosen = null;
        let chosenWps = null;
        for (let i = 0; i < tasks.length; i++) {
            const safe = this._filterSafeWaypoints(tasks[i].waypoints, avoid);
            if (safe.length > 0) {
                chosen = tasks[i];
                const unvisited = this._filterUnvisitedWaypoints(safe);
                chosenWps = this._filterPopulatedWaypoints(unvisited, chosen.material);
                break;
            }
        }
        if (!chosen) {
            chosen = tasks[0];
            const unvisited = this._filterUnvisitedWaypoints(chosen.waypoints);
            chosenWps = this._filterPopulatedWaypoints(unvisited, chosen.material);
        }

        this._currentTask = chosen;
        this._taskStartedAt = Date.now();
        this.message('&bStarting Glacite commission: &e' + chosen.name + ' &7(' + chosen.material + ', ' + chosenWps.length + ' veins)');
        v6Log('GlaciteComm', 'start ' + chosen.name + ' mat=' + chosen.material + ' wps=' + chosenWps.length);
        this.setState(STATE.TRAVELING);

        const session = this.getSessionToken();
        this._travelToGoals(chosenWps, 'TASK', (success, reason) => {
            if (!this.isSessionValid(session)) return;
            if (!success) {
                this._pathFailCount++;
                if (this._pathFailCount >= 2) {
                    this._failedTasks.set(chosen.name.toLowerCase(), Date.now() + 20000);
                    this._pathFailCount = 0;
                    this.message('&eRepeated path failures for ' + chosen.name + ' — running /warp camp to reset...');
                    v6Log('GlaciteComm', 'repeated path fail (' + (reason || 'no_path') + ') -> /warp camp');
                    sendServerCommand('warp camp');
                    this._currentTask = null;
                    this._pauseTicks = humanTicks(40);
                    this.setState(STATE.CHOOSING);
                    return;
                }
                this.message('&ePath failed for ' + chosen.name + ' &7(' + (reason || 'no_path') + ')&e, retrying...');
                this._currentTask = null;
                this._pauseTicks = humanTicks(20);
                this.setState(STATE.CHOOSING);
                return;
            }
            this._pathFailCount = 0;
            this._startMiningAtSpot();
        });
    }

    _handleTravelingTick() {
        if (!this._travelInFlight || !this._currentTask || !this._activeWaypoint) return;
        if (this._travelPurpose !== 'TASK' && this._travelPurpose !== 'VEIN_RELOCATE') return;
        this._travelCheckTick = (this._travelCheckTick || 0) + 1;
        if (this._travelCheckTick % 8 !== 0) return;

        const wp = this._activeWaypoint;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const d = dist3(px, py, pz, wp[0], wp[1], wp[2]);
        // Only check once the target vein's chunk is loaded (<= 64m) and we haven't already arrived (> 5m)
        if (d > 64 || d <= 5) return;

        const remaining = countLoadedTargetBlocksNear(wp, this._currentTask.material, 4);
        if (remaining < 0 || remaining >= 3) return;

        // Target vein is already depleted before we even arrived -> mark visited and reroute mid-stride!
        this._markVeinVisited(wp, 180000);
        this._releaseTravelTokens();

        const avoid = this._getAvoidancePlayers();
        const safe = this._filterSafeWaypoints(this._currentTask.waypoints, avoid);
        const unvisited = this._filterUnvisitedWaypoints(safe.length > 0 ? safe : this._currentTask.waypoints);
        const populated = this._filterPopulatedWaypoints(unvisited, this._currentTask.material);
        const candidates = populated.filter((cand) => {
            return dist3(cand[0], cand[1], cand[2], wp[0], wp[1], wp[2]) > 8;
        });
        const nextWps = candidates.length > 0 ? candidates : populated;
        if (nextWps.length === 0) {
            this._currentTask = null;
            this.setState(STATE.CHOOSING);
            return;
        }

        this.message('&eTarget ' + this._currentTask.material + ' vein already depleted (' + remaining + ' blocks) — rerouting mid-path...');
        v6Log('GlaciteComm', 'mid-travel depleted (' + remaining + ' blocks) -> reroute nextWps=' + nextWps.length);
        const session = this.getSessionToken();
        this._travelToGoals(nextWps, 'VEIN_RELOCATE', (success) => {
            if (!this.isSessionValid(session)) return;
            if (success) {
                this._pathFailCount = 0;
                this._startMiningAtSpot();
            } else {
                this._currentTask = null;
                this._pauseTicks = humanTicks(20);
                this.setState(STATE.CHOOSING);
            }
        });
    }

    _handleMiningTick() {
        if (this._hasAnyCompletedCommission()) {
            this._beginClaiming();
            return;
        }

        if (this.autoRefuelDrill && !AutoRefuel.isRefueling() && !Client.isInGui()) {
            this._fuelCheckTick = (this._fuelCheckTick || 0) + 1;
            if (this._fuelCheckTick % 40 === 0) {
                const inv = Player.getInventory();
                if (inv && typeof inv.getStackInSlot === 'function') {
                    const heldIdx = Player.getHeldItemIndex();
                    const heldStack = heldIdx >= 0 && heldIdx < 9 ? inv.getStackInSlot(heldIdx) : null;
                    const fuel = readDrillFuel(heldStack);
                    if (fuel && fuel.current <= 0) {
                        AutoRefuel.triggerRefuel('Glacite Commission Macro — drill fuel 0');
                        return;
                    }
                }
            }
        }

        const miner = this._getActiveMiner();
        if (!miner.enabled && !Client.isInGui()) {
            this._startMiningAtSpot();
            return;
        }

        // Relocate to another vein immediately once the local vein is depleted (or miner fails on remaining stray blocks).
        // Not in the first moment: we arrive on the run, and the miner picks nothing before we stand.
        if (Date.now() - this._minesSince < 800) return;
        if (miner.enabled && this._currentTask && this._currentTask.waypoints.length > 1) {
            const now = Date.now();
            const isGem = this._isGemstoneTask(this._currentTask);
            const isDepleted = !isGem && typeof MiningBot.isVeinDepleted === 'function' && MiningBot.isVeinDepleted();
            const isScanning = miner.state === 'SCANNING' || isDepleted;
            const isMovingVein = !isScanning && miner.state === 'MOVING_VEIN';
            let shouldRelocate = false;

            if (isDepleted) {
                // Miner already knows no mineable blocks remain here -> relocate immediately without pacing!
                shouldRelocate = true;
            } else if (isScanning) {
                this._veinMovingSince = 0;
                if (!this._veinScanningSince) this._veinScanningSince = now;
                if (now - this._veinScanningSince >= 100) shouldRelocate = true;
            } else if (isMovingVein) {
                this._veinScanningSince = 0;
                if (!this._veinMovingSince) this._veinMovingSince = now;
                if (now - this._veinMovingSince >= 2000) shouldRelocate = true;
            } else {
                this._veinScanningSince = 0;
                this._veinMovingSince = 0;
            }

            if (shouldRelocate) {
                this._veinScanningSince = 0;
                this._veinMovingSince = 0;
                if (this._activeWaypoint) this._markVeinVisited(this._activeWaypoint, 180000);
                this._markVeinVisited([Number(Player.getX()), Number(Player.getY()), Number(Player.getZ())], 180000);

                const avoid = this._getAvoidancePlayers();
                const safe = this._filterSafeWaypoints(this._currentTask.waypoints, avoid);
                const unvisited = this._filterUnvisitedWaypoints(safe.length > 0 ? safe : this._currentTask.waypoints);
                const populated = this._filterPopulatedWaypoints(unvisited, this._currentTask.material);
                const candidates = populated.filter((wp) => {
                    return !this._activeWaypoint || dist3(wp[0], wp[1], wp[2], this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]) > 8;
                });
                const nextWps = candidates.length > 0 ? candidates : populated;
                this.message('&eVein depleted — walking to next ' + this._currentTask.material + ' vein (' + nextWps.length + ' fresh)...');
                v6Log('GlaciteComm', 'relocate ' + this._currentTask.material + ' reason=' + miner.state + ' nextWps=' + nextWps.length);
                this.setState(STATE.TRAVELING);
                const session = this.getSessionToken();
                // Always walk between veins (gemstones, tungsten, umber, glacite)
                this._travelToGoals(nextWps, 'VEIN_RELOCATE', (success) => {
                    if (!this.isSessionValid(session)) return;
                    if (success) {
                        this._pathFailCount = 0;
                        this._startMiningAtSpot();
                    } else {
                        this._currentTask = null;
                        this._pauseTicks = humanTicks(20);
                        this.setState(STATE.CHOOSING);
                    }
                });
            }
        } else {
            this._veinScanningSince = 0;
            this._veinMovingSince = 0;
        }
    }

    _syncCommissionsFromGui(snap) {
        if (!snap || !snap.items) return;
        const parsed = [];
        const maxSlot = Math.min(snap.containerSlotCount || 36, snap.size);
        for (let slot = 0; slot < maxSlot; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            if (!getItemDisplayName(item).startsWith('Commission #')) continue;
            const lore = getItemLore(item);
            if (!lore || lore.length === 0) continue;
            let commName = null;
            let progress = 0;
            for (let j = 0; j < lore.length; j++) {
                const line = String(lore[j] || '').trim();
                const lower = line.toLowerCase();
                if (!commName && matchGlaciteCommission(line)) {
                    commName = line;
                }
                if (line.includes('COMPLETED') || lower.includes('click to claim')) {
                    progress = 1;
                } else {
                    const pct = line.match(/(\d+(?:\.\d+)?)%/);
                    if (pct) progress = Math.min(0.99, Number(pct[1]) / 100);
                }
            }
            if (commName) parsed.push({ name: commName, progress });
        }
        if (parsed.length > 0) {
            this._commissions = parsed;
            this._syncedFromGui = true;
            this._ignoreTabUntil = Date.now() + 7000;
        }
    }

    _hasLoadedCommissionSlots(snap) {
        if (!snap || !snap.items) return false;
        const maxSlot = Math.min(snap.containerSlotCount || 36, snap.size);
        for (let slot = 0; slot < maxSlot; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            if (getItemDisplayName(item).startsWith('Commission #')) return true;
        }
        return false;
    }

    _findCompletedCommissionSlot(snap) {
        if (!snap || !snap.items) return -1;
        const maxSlot = Math.min(snap.containerSlotCount || 36, snap.size);
        for (let slot = 0; slot < maxSlot; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            if (!getItemDisplayName(item).startsWith('Commission #')) continue;
            const lore = getItemLore(item);
            for (let j = 0; j < lore.length; j++) {
                const line = String(lore[j] || '');
                if (line.includes('COMPLETED') || line.toLowerCase().includes('click to claim')) return slot;
            }
        }
        return -1;
    }

    _handleClaiming() {
        if (Client.isInGui()) {
            const snap = getContainerSnapshot();
            if (!snap || !snap.title.includes('Commissions')) return;
            if (!this._hasLoadedCommissionSlots(snap)) return;
            if (!this._claimGuiOpenedAt) this._claimGuiOpenedAt = Date.now();

            const doneSlot = this._findCompletedCommissionSlot(snap);
            if (doneSlot >= 0) {
                const container = Player.getContainer();
                if (container) {
                    container.click(doneSlot, false, 'LEFT');
                    this._claimedInGui = true;
                    this._commissions = [];
                    this.message('&aClaimed Glacite commission (&e' + this._completedCount + ' total&a)');
                    this._pauseTicks = Math.max(16, this.claimDelayTicks * 2 + 6);
                }
                return;
            }

            if (!this._claimedInGui && Date.now() - this._claimGuiOpenedAt < 1200) return;

            this._syncCommissionsFromGui(snap);
            this._claimGuiOpenedAt = 0;
            this._claimedInGui = false;
            this._guiCloseWaitTicks = 0;
            closeCurrentContainer();
            this._pauseTicks = humanTicks(10);
            this.setState(STATE.WAITING_GUI_CLOSE);
            return;
        }
        this._claimGuiOpenedAt = 0;

        // 1. Royal Pigeon instant claim
        if (this.useRoyalPigeon) {
            const pigeonSlot = findHotbarSlotByKeywords(['royal pigeon']);
            if (pigeonSlot >= 0) {
                if (Player.getHeldItemIndex() !== pigeonSlot) {
                    const tok = this._leases.hotbar || this.acquireHotbar(45);
                    if (tok) HotbarController.selectSlot(tok, pigeonSlot);
                    this._pauseTicks = 3;
                } else {
                    MovementController.rightClick();
                    this._pauseTicks = humanTicks(12);
                }
                return;
            }
        }

        // 2. Travel to Base Camp Emissary [2, 121, 237] and left-click
        const wp = GLACITE_EMISSARY_LOCATION;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const hDist = Math.hypot(wp[0] + 0.5 - px, wp[2] + 0.5 - pz);
        const yDiff = Math.abs(wp[1] - py);

        if (hDist <= 3.2 && yDiff <= 2.5) {
            if (this._travelInFlight) this._releaseTravelTokens();
            this._equipMiningTool();
            const npcAim = { x: wp[0] + 0.5, y: wp[1] + 1.62, z: wp[2] + 0.5 };
            if (this._leases.rotation && !RotationController.isOwner(this._leases.rotation)) this._leases.rotation = null;
            const rotTok = this._leases.rotation || this.acquireRotation(45);
            if (!rotTok) return;
            RotationController.updateVector(rotTok, npcAim, {
                speed: Math.min(1800, Math.max(900, BaseProfile.getRotationSpeed() * 2.5)),
                smooth: true,
                responsiveness: 20.0,
                damping: 34.0,
                deadzone: 0.05,
                precision: 0.4,
                continuous: true,
            });
            const dx = npcAim.x - px;
            const dy = npcAim.y - (py + 1.62);
            const dz = npcAim.z - pz;
            const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
            const targetPitch = Math.atan2(-dy, Math.hypot(dx, dz)) * (180 / Math.PI);
            const yawErr = Math.abs((((targetYaw - Number(Player.getYaw())) % 360) + 540) % 360 - 180);
            const pitchErr = Math.abs(targetPitch - Number(Player.getPitch()));
            if (yawErr <= 4 && pitchErr <= 3) {
                this.releaseRotation();
                MovementController.leftClick();
                this._pauseTicks = humanTicks(6);
            }
            return;
        }

        if (this._travelInFlight) return;
        const session = this.getSessionToken();
        this._travelToGoals([wp], 'EMISSARY', (success) => {
            if (!this.isSessionValid(session)) return;
            if (!success) {
                this.message('&eFailed to reach Base Camp Emissary — running /warp camp...');
                sendServerCommand('warp camp');
                this._pauseTicks = humanTicks(45);
            }
        });
    }

    _onTick() {
        if (!isWorldReady()) return;

        // If we entered a Glacite Mineshaft (even directly via portal), fully stop Commission Macro and hand off!
        if (this.autoEnterMineshaft) {
            const areaLower = String(WorldInfo.getArea() || '').toLowerCase();
            const subLower = String(WorldInfo.getSubArea() || '').toLowerCase();
            if (areaLower.includes('mineshaft') || subLower.includes('mineshaft')) {
                this._handoffToMineshaft();
                return;
            }
        }

        // Cold guard runs even during pause ticks
        const cold = readColdLevel();
        if (this.state === STATE.WAITING_COLD) {
            if (cold > 0) return;
            this.message('&aWarmed up (Cold 0) — resuming Glacite commissions!');
            this._pauseTicks = 0;
            this.setState(STATE.CHOOSING);
            return;
        } else if (cold >= this.coldThreshold && this.state !== STATE.CLAIMING && this.state !== STATE.WAITING_GUI_CLOSE) {
            this._stopSubsystems();
            this._currentTask = null;
            this._activeWaypoint = null;
            this.message('&bCold reached ' + cold + ' (threshold ' + this.coldThreshold + ') — running /warp camp to warm up...');
            sendServerCommand('warp camp');
            this._pauseTicks = humanTicks(40);
            this.setState(STATE.WAITING_COLD);
            return;
        }

        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            return;
        }

        if (!this._ensureInGlaciteArea()) return;

        // AutoSell full inv check
        if (
            this.autoSellFullInv &&
            !Client.isInGui() &&
            !AutoSell.isSelling() &&
            !AutoRefuel.isRefueling() &&
            this.state !== STATE.CLAIMING &&
            this.state !== STATE.WAITING_GUI_CLOSE
        ) {
            this._sellCheckTick = (this._sellCheckTick || 0) + 1;
            if (this._sellCheckTick % 40 === 0) {
                const occupied = countOccupiedMainInvSlots();
                const threshold = Number.isFinite(AutoSell.minFullSlots) ? AutoSell.minFullSlots : 24;
                if (occupied >= threshold) {
                    AutoSell.triggerSell('Glacite Commission Macro — ' + occupied + '/27 full');
                    return;
                }
            }
        }

        // Commission timeout failsafe (resets task & re-picks without warping camp)
        if (
            this._currentTask &&
            this._taskStartedAt > 0 &&
            this.state !== STATE.CLAIMING &&
            this.state !== STATE.WAITING_GUI_CLOSE &&
            Date.now() - this._taskStartedAt >= (this.commTimeoutMinutes || 5) * 60000
        ) {
            this.message('&eFailsafe: &f' + this._currentTask.name + ' &eexceeded ' + this.commTimeoutMinutes + 'm — switching task...');
            this._failedTasks.set(this._currentTask.name.toLowerCase(), Date.now() + 90000);
            this._stopSubsystems();
            this._commissions = [];
            this._currentTask = null;
            this._taskStartedAt = 0;
            this._activeWaypoint = null;
            this._pauseTicks = humanTicks(15);
            this.setState(STATE.CHOOSING);
            return;
        }

        if (this.state === STATE.IDLE) {
            this.setState(STATE.CHOOSING);
            return;
        }
        if (this.state === STATE.CHOOSING) {
            this._handleChoosing();
            return;
        }
        if (this.state === STATE.TRAVELING) {
            this._handleTravelingTick();
            return;
        }
        if (this.state === STATE.MINING) {
            this._handleMiningTick();
            return;
        }
        if (this.state === STATE.CLAIMING) {
            this._handleClaiming();
            return;
        }
        if (this.state === STATE.WAITING_GUI_CLOSE) {
            if (!Client.isInGui()) {
                this._guiCloseWaitTicks = 0;
                this._equipMiningTool();
                this.setState(STATE.CHOOSING);
            } else {
                this._guiCloseWaitTicks++;
                if (this._guiCloseWaitTicks >= 4) {
                    this._guiCloseWaitTicks = 0;
                    closeCurrentContainer();
                }
            }
        }
    }

    onNewSession() {
        this._completedCount = 0;
    }

    getHudMetrics(elapsedMs) {
        const hours = Math.max(1000, Number(elapsedMs) || 1000) / 3600000;
        const done = Number(this._completedCount || 0);
        const rate = elapsedMs >= 4000 ? Math.round(done / hours) : 0;
        const rows = [{ label: 'Comms', value: done + (rate > 0 ? ' (' + rate + '/hr)' : '') }];
        if (this._currentTask && this._currentTask.name) {
            rows.push({ label: 'Task', value: String(this._currentTask.name) });
        }
        return rows;
    }

    _render() {
        if (!isWorldReady() || !this._activeWaypoint || this.state !== STATE.TRAVELING) return;
        const wp = this._activeWaypoint;
        const lbl = this._travelPurpose === 'EMISSARY' ? 'CAMP EMISSARY' : this._currentTask ? this._currentTask.name : 'VEIN';
        EliteVisuals.drawWaypointBeacon(wp[0], wp[1], wp[2], lbl, [56, 189, 248]);
    }
}

export const GlaciteCommissionMacro = new GlaciteCommissionMacroModule();
