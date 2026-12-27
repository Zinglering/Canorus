// V6 CommissionMacro: autonomous Dwarven Mines & Glacite commission runner.
// Paths/etherwarps to area veins, mines Mithril (with Titanium prioritized on Titanium tasks),
// handles Slayer commissions via CombatBot, avoids occupied veins, and claims via Royal Pigeon or Emissary/King.

import { BaseProfile } from '../../config/BaseProfile';
import { ConfigStore } from '../../config/ConfigStore';
import { MCVec3, getItemDisplayName, getItemLore, isWorldReady, sendServerCommand, stripFormatting } from '../../core/Compat';
import { closeCurrentContainer, getContainerSnapshot } from '../../core/GuiSession';
import { humanTicks } from '../../core/Humanize';
import { ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { FastEtherwarpService } from '../../navigation/FastEtherwarpService';
import { PathfinderService } from '../../navigation/PathfinderService';
import { EliteVisuals } from '../../services/EliteVisuals';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';
import { CombatBot } from '../combat/CombatBot';
import { AutoSell, countOccupiedMainInvSlots } from '../other/AutoSell';
import { AutoRefuel, readDrillFuel } from './AutoRefuel';
import {
    EMISSARY_LOCATIONS,
    inferFallbackMaterial,
    matchCommissionEntry
} from './CommissionData';
import { MiningBot } from './MiningBot';
import { PrioritySortGui } from '../../ui/PrioritySortGui';

const DWARVEN_PRIORITY_ITEMS = [
    { id: 'Titanium', label: 'Titanium Commissions', desc: 'All area & general Titanium tasks', color: '#e2e8f0' },
    { id: 'Mithril', label: 'Mithril Commissions', desc: 'All area & general Mithril tasks', color: '#2ec4b6' },
    { id: 'Goblin Slayer', label: 'Goblin Slayer', desc: 'Kill Goblins in Goblin Burrows', color: '#22c55e' },
    { id: 'Glacite Walker Slayer', label: 'Glacite Walker Slayer', desc: 'Kill Glacite Walkers on Great Ice Wall', color: '#38bdf8' },
    { id: 'Mines Slayer', label: 'Mines Slayer', desc: 'Kill any Dwarven Mines mobs', color: '#f43f5e' },
    { id: 'Treasure Hoarder', label: 'Treasure Hoarder Puncher', desc: 'Kill Treasure Hoarders', color: '#f59e0b' },
];
const DEFAULT_DWARVEN_PRIORITY = ['Titanium', 'Mithril', 'Goblin Slayer', 'Glacite Walker Slayer', 'Mines Slayer', 'Treasure Hoarder'];

const STATE = {
    IDLE: 'IDLE',
    CHOOSING: 'CHOOSING',
    TRAVELING: 'TRAVELING',
    MINING: 'MINING',
    SLAYER: 'SLAYER',
    V5_HANDOFF: 'V5_HANDOFF',
    CLAIMING: 'CLAIMING',
    WAITING_GUI_CLOSE: 'WAITING_GUI_CLOSE',
};

const TRAVEL_MODES = ['Walk', 'Fast Etherwarp'];
const PRIORITY_MODES = ['Priority Sort', 'V5 Optimal Cost', 'Titanium First', 'Mithril First', 'Slayer First'];
const V5_HANDOFF_COMMISSIONS = {
    'Glacite Walker Slayer': true,
    'Mines Slayer': true,
};
const GOBLIN_FORBIDDEN_BOXES = [
    { minX: -141, maxX: -135, minY: 144, maxY: 146, minZ: 136, maxZ: 141 },
];
const SLAYER_BOUNDARY_CHECKS = {
    'Goblin Slayer': (x, y, z) => y > 127 && !(z > 153 && x < -157) && !(z < 148 && x > -77),
    'Treasure Hoarder Puncher': (x, y, z) => y >= 199 && y <= 212,
};
const WAYPOINT_COLOR = new RenderColor(76, 223, 210, 210);

function dist3(ax, ay, az, bx, by, bz) {
    return Math.hypot(ax - bx, ay - by, az - bz);
}

function findHotbarSlotByKeywords(keywords) {
    const inv = Player.getInventory();
    if (!inv) return -1;
    for (let slot = 0; slot < 9; slot++) {
        const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
        if (!name) continue;
        for (let k = 0; k < keywords.length; k++) {
            if (name.includes(keywords[k])) return slot;
        }
    }
    return -1;
}

class CommissionMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Commission Macro',
            subcategory: 'Mining',
            description: 'Does Dwarven Mines commissions: walks to the spot, mines or fights, and claims the reward.',
            tooltip: 'Claims with a Royal Pigeon, at an emissary or at the King.',
            theme: '#4cdfd2',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.bindToggleKey();

        this.travelMode = TRAVEL_MODES[0];
        this.useEtherwarp = false;
        this.etherwarpMinDist = 12;
        this.etherwarpGoalRadius = 3;
        this.priorityMode = PRIORITY_MODES[0];
        this.avoidanceRadius = 10;
        this.goblinWeaponSlot = 1;
        this.useRoyalPigeon = true;
        this.emissariesUnlocked = true;
        this.autoWarpDwarven = true;
        this.warpForgeOnPathFail = true;
        this.warpForgeOnFarPath = true;
        this.forgeWarpMinDist = 300;
        this.prioritizeGrayForDwarven = true;
        this.skipSlayer = false;
        this.useV5ForGoblinGlacite = false; // V5 is no longer loaded next to Canorus
        this.hopOnNoSpots = false;
        this.autoClaimMenu = true;
        this.claimDelayTicks = 3;
        this.veinStallSec = 4;
        this.commTimeoutMinutes = 4;
        this.autoRefuelDrill = true;
        this.autoSellFullInv = true;
        this.notifyOnComplete = true;

        this._commissions = [];
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._pauseTicks = 0;
        this._pfToken = null;
        this._ewToken = null;
        this._travelInFlight = false;
        this._travelPurpose = null; // 'TASK' | 'EMISSARY'
        this._claimingClickInFlight = false;
        this._npcRotPending = false;
        this._npcRotStartedAt = 0;
        this._npcAimTicks = 0;
        this._guiCloseWaitTicks = 0;
        this._lastAreaWarpAt = 0;
        this._outOfAreaTicks = 0;
        this._lastWarpForgeAt = 0;
        this._warpForgeCooldownUntil = 0;
        this._pathFailCount = 0;
        this._veinScanningSince = 0;
        this._avoidBreachSince = 0;
        this._lastAvoidRepathAt = 0;
        this._lastCompletedName = null;
        this._ignoreTabUntil = 0;
        this._syncedFromGui = false;
        this._completedCount = 0;
        this._failedTasks = new Map();
        this._v5HandoffTaskName = null;
        this._v5HandoffStartedAt = 0;

        this.addToggle('Use Etherwarp', (v) => (this.useEtherwarp = !!v), 'Uses FastEtherwarpService (AOTV/AOTE) to warp between commission veins & Emissaries, falling back to walking if needed.', false);
        this.addDropdown('Travel Mode', TRAVEL_MODES, 0, (_i, lbl) => (this.travelMode = String(lbl || 'Walk')), 'How the macro travels between commission veins and Emissaries.');
        this.addSlider('Etherwarp Min Dist', 6, 40, 12, (v) => (this.etherwarpMinDist = Math.max(6, Math.min(40, Math.floor(Number(v) || 12)))), 'Minimum distance in blocks before using Etherwarp instead of walking.');
        this.addSlider('Etherwarp Goal Radius', 1, 5, 3, (v) => (this.etherwarpGoalRadius = Math.max(1, Math.min(5, Math.floor(Number(v) || 3)))), 'Landing search radius around each waypoint for valid Etherwarp blocks.');
        const savedOrder = ConfigStore.getValue(this.name, 'priorityOrder', DEFAULT_DWARVEN_PRIORITY);
        this._priorityOrder = Array.isArray(savedOrder) && savedOrder.length > 0 ? savedOrder.slice() : DEFAULT_DWARVEN_PRIORITY.slice();

        this.addAction(
            'Priority Sort',
            'Configure',
            () => this._openPrioritySort(),
            'Open the Priority Sort menu to rank which Dwarven Mines commissions are picked first.'
        );
        this.addDropdown('Commission Priority', PRIORITY_MODES, 0, (_i, lbl) => (this.priorityMode = String(lbl || 'Priority Sort')), 'Order in which supported active commissions are chosen.');
        this.addSlider('Avoidance Radius', 0, 30, 10, (v) => (this.avoidanceRadius = Math.max(0, Math.min(30, Math.floor(Number(v) || 0)))), 'Skips/repaths away from veins with other players or Crystal Sentries within this radius.');
        this.addSlider('Goblin Weapon Slot', 1, 8, 1, (v) => (this.goblinWeaponSlot = Math.max(1, Math.min(8, Math.floor(Number(v) || 1)))), 'Hotbar slot (1-8) equipped for Goblin Slayer commissions.');
        this.addToggle('Use Royal Pigeon', (v) => (this.useRoyalPigeon = !!v), 'Claims commissions instantly via Royal Pigeon in hotbar instead of walking to an Emissary.', true);
        this.addToggle('Emissaries Unlocked', (v) => (this.emissariesUnlocked = !!v), 'Walks to the nearest Emissary when claiming without Pigeon (disable to always walk to King).', true);
        this.addToggle('Auto Warp Dwarven Mines', (v) => (this.autoWarpDwarven = !!v), 'Automatically runs /warpforge if started outside Dwarven Mines.', true);
        this.addToggle('Warp Forge On Path Fail', (v) => (this.warpForgeOnPathFail = !!v), 'Runs /warp forge and re-paths automatically whenever a path fails because the destination is too far away.', true);
        this.addToggle('Warp Forge On Far Path', (v) => (this.warpForgeOnFarPath = !!v), 'Proactively runs /warp forge BEFORE pathfinding when the destination is very far and Forge is closer.', true);
        this.addSlider('Forge Warp Distance', 300, 500, 300, (v) => (this.forgeWarpMinDist = Math.max(300, Math.min(500, Math.floor(Number(v) || 300)))), 'Distance (blocks, min 300) beyond which the macro warps to Forge first if Forge is closer.');
        this.addToggle('Prioritize Gray Mithril', (v) => (this.prioritizeGrayForDwarven = !!v), 'Prefers fast-breaking gray Mithril during Mithril & Titanium commissions (spawns Titanium faster).', true);
        this.addToggle('Skip Slayer Commissions', (v) => (this.skipSlayer = !!v), 'Only runs mining commissions and ignores Goblin/Ice Walker/Treasure Hoarder Slayer.', false);
        this.addToggle('Hop Lobby If All Occupied', (v) => (this.hopOnNoSpots = !!v), 'Warps to Hub and back if every vein for your commissions has a player within Avoidance Radius.', false);
        this.addToggle('Auto Claim In Menu', (v) => (this.autoClaimMenu = !!v), 'Automatically clicks completed slots inside the Commissions menu.', true);
        this.addSlider('Claim Click Delay (ticks)', 1, 12, 3, (v) => (this.claimDelayTicks = Math.max(1, Math.min(12, Math.floor(Number(v) || 3)))), 'Ticks to wait between commission claim clicks.');
        this.addSlider('Vein Relocate Delay (s)', 2, 12, 4, (v) => (this.veinStallSec = Math.max(2, Math.min(12, Math.floor(Number(v) || 4)))), 'Seconds with no blocks in reach before moving to another vein waypoint.');
        this.addSlider('Commission Timeout (min)', 2, 15, 4, (v) => (this.commTimeoutMinutes = Math.max(2, Math.min(15, Math.floor(Number(v) || 4)))), 'Failsafe: if a commission is not finished within this many minutes, /warp forge and restart Commission Macro.');
        this.addToggle('Auto Refuel Drill', (v) => (this.autoRefuelDrill = !!v), 'Automatically pauses Commission Macro, buys fuel if needed, refuels your drill, and resumes when fuel runs out.', true);
        this.addToggle('Auto Sell Full Inv', (v) => (this.autoSellFullInv = !!v), 'Automatically pauses Commission Macro, runs Auto Sell (/bz + /trades), and resumes when your inventory fills up.', true);
        this.addToggle('Notify On Complete', (v) => (this.notifyOnComplete = !!v), 'Shows a toast notification whenever a commission completes.', true);

        this.on('tick', () => this._onTick());
        this.on('step', () => this._syncTabCommissions(), { delay: 1 });
        this.on('worldUnload', () => this._resetForWorldChange(50));
        this.skyblockEvent('death', () => this._resetForWorldChange(20));
        this.skyblockEvent('serverchange', () => this._resetForWorldChange(50));
        this.skyblockEvent('emptydrill', () => {
            if (!this.enabled || !this.autoRefuelDrill || AutoRefuel.isRefueling()) return;
            AutoRefuel.triggerRefuel('Commission Macro — drill empty');
        });
        this.skyblockEvent('commissioncomplete', () => {
            if (!this.enabled) return;
            this._completedCount++;
            if (this.notifyOnComplete) {
                showNotification('Commission Complete', 'Claiming reward (' + this._completedCount + ' done)', 'SUCCESS', 3500);
            }
            this._beginClaiming();
        });
        this.render3D(() => this._render());

        BaseProfile.onChange((preset) => {
            if (!preset || !preset.commission) return;
            const c = preset.commission;
            if (Number.isFinite(c.forgeWarpMinDist)) this.forgeWarpMinDist = c.forgeWarpMinDist;
            if (Number.isFinite(c.veinStallSec)) this.veinStallSec = c.veinStallSec;
            if (Number.isFinite(c.claimDelayTicks)) this.claimDelayTicks = c.claimDelayTicks;
        });
    }

    onEnable() {
        this._resetRuntime();
        this.requestUngrab();
        this.setState(STATE.CHOOSING);
        this.message('&aEnabled (' + this.travelMode + ' | ' + this.priorityMode + ')');
        this._syncTabCommissions();
    }

    onDisable() {
        this._stopSubsystems();
        this._resetRuntime();
        this.message('&cDisabled');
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
        this._claimingClickInFlight = false;
        this._npcRotPending = false;
        this._npcRotStartedAt = 0;
        this._npcAimTicks = 0;
        this._lastAreaWarpAt = 0;
        this._outOfAreaTicks = 0;
        this._lastWarpForgeAt = 0;
        this._warpForgeCooldownUntil = 0;
        this._pathFailCount = 0;
        this._veinScanningSince = 0;
        this._avoidBreachSince = 0;
        this._lastAvoidRepathAt = 0;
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

    _stopSubsystems() {
        this._npcRotPending = false;
        if (MiningBot.enabled && MiningBot.parentOwner === this.name) {
            MiningBot.toggle(false);
        }
        if (CombatBot.enabled && CombatBot.parentOwner === this.name) {
            CombatBot.toggle(false);
        }
        this._stopV5Handoff();
        this._releaseTravelTokens();
        this.releaseRotation();
        this.releaseMovement();
        this.releaseHotbar(false);
        this.releaseGui();
    }

    _resetForWorldChange(delayTicks) {
        if (!this.enabled) return;
        this._stopSubsystems();
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._veinScanningSince = 0;
        this._avoidBreachSince = 0;
        if (this._failedTasks) this._failedTasks.clear();
        this._pauseTicks = Math.max(10, delayTicks || 40);
        this.setState(STATE.CHOOSING);
    }

    _syncTabCommissions() {
        if (!isWorldReady()) return;
        const fresh = WorldInfo.readCommissions();
        if (fresh.length === 0) return;

        const now = Date.now();
        if (this._ignoreTabUntil && now < this._ignoreTabUntil) {
            // Once we read the authoritative post-claim commissions from the GUI, never let stale
            // TabList data (which can still show 95% or DONE for several seconds) overwrite them!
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

    _getAvoidanceEntities() {
        if (this.avoidanceRadius <= 0 || !isWorldReady()) return [];
        const players = World.getAllPlayers();
        if (!players) return [];
        const selfUuid = typeof Player.getUUID === 'function' ? String(Player.getUUID() || '') : '';
        const isIndexed = typeof players.length === 'number';
        const len = isIndexed ? players.length : typeof players.size === 'function' ? Number(players.size()) : 0;
        const out = [];
        for (let i = 0; i < len; i++) {
            const p = isIndexed ? players[i] : players.get(i);
            if (!p) continue;
            const uuidObj = typeof p.getUUID === 'function' ? p.getUUID() : null;
            if (String(uuidObj || '') === selfUuid) continue;
            const ver = uuidObj && typeof uuidObj.version === 'function' ? Number(uuidObj.version()) : -1;
            const rawName = typeof p.getName === 'function' ? p.getName() : '';
            const name = stripFormatting(rawName || '');
            if (ver === 4 || name.includes('Crystal Sentry')) {
                out.push({ x: Number(p.getX()), y: Number(p.getY()), z: Number(p.getZ()) });
            }
        }
        return out;
    }

    _filterSafeWaypoints(waypoints, avoidEntities) {
        if (!Array.isArray(waypoints) || waypoints.length === 0) return [];
        if (this.avoidanceRadius <= 0 || !avoidEntities || avoidEntities.length === 0) return waypoints.slice();
        const r = this.avoidanceRadius;
        const safe = [];
        for (let i = 0; i < waypoints.length; i++) {
            const wp = waypoints[i];
            let occupied = false;
            for (let j = 0; j < avoidEntities.length; j++) {
                const e = avoidEntities[j];
                if (dist3(e.x, e.y, e.z, wp[0], wp[1], wp[2]) < r) {
                    occupied = true;
                    break;
                }
            }
            if (!occupied) safe.push(wp);
        }
        return safe;
    }

    _pickClosestWaypoint(waypoints) {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let best = waypoints[0];
        let bestD = Infinity;
        for (let i = 0; i < waypoints.length; i++) {
            const wp = waypoints[i];
            const d = dist3(px, py, pz, wp[0], wp[1], wp[2]);
            if (d < bestD) {
                bestD = d;
                best = wp;
            }
        }
        return best;
    }

    _getTaskCategory(task) {
        if (!task) return 'Mithril';
        const nameLower = String(task.name || '').toLowerCase();
        if (nameLower.includes('goblin')) return 'Goblin Slayer';
        if (nameLower.includes('glacite walker')) return 'Glacite Walker Slayer';
        if (nameLower.includes('treasure hoarder')) return 'Treasure Hoarder';
        if (nameLower.includes('mines slayer') || task.type === 'SLAYER') return 'Mines Slayer';
        if (task.isTitanium || nameLower.includes('titanium')) return 'Titanium';
        return 'Mithril';
    }

    _openPrioritySort() {
        PrioritySortGui.open({
            title: 'Commission Priority Sort',
            items: DWARVEN_PRIORITY_ITEMS,
            currentOrder: this._priorityOrder,
            defaultOrder: DEFAULT_DWARVEN_PRIORITY,
            onChange: (nextOrder) => {
                this._priorityOrder = nextOrder.slice();
                ConfigStore.setValue(this.name, 'priorityOrder', this._priorityOrder);
                ConfigStore.flush();
                this.priorityMode = 'Priority Sort';
            },
        });
    }

    _scoreTask(task) {
        if (this.priorityMode === 'Priority Sort') {
            const cat = this._getTaskCategory(task);
            const rank = this._priorityOrder.indexOf(cat);
            return (rank >= 0 ? rank : 99) * 1000 + task.cost;
        }
        if (this.priorityMode === 'Titanium First') {
            return task.isTitanium ? task.cost - 100 : task.cost;
        }
        if (this.priorityMode === 'Mithril First') {
            return task.type === 'MINING' && !task.isTitanium ? task.cost - 100 : task.cost;
        }
        if (this.priorityMode === 'Slayer First') {
            return task.type === 'SLAYER' ? task.cost - 100 : task.cost;
        }
        return task.cost;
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

    _equipSlayerTool(taskName) {
        if (taskName === 'Goblin Slayer') {
            const slot = Math.max(0, Math.min(7, this.goblinWeaponSlot - 1));
            if (Player.getHeldItemIndex() !== slot) {
                const tok = this._leases.hotbar || this.acquireHotbar(45);
                if (tok) HotbarController.selectSlot(tok, slot);
            }
            return true;
        }
        return this._equipMiningTool();
    }

    _travelToGoals(waypoints, purpose, onDone) {
        if (!Array.isArray(waypoints) || waypoints.length === 0) {
            onDone(false);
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
                onDone(false);
                return;
            }
            PathfinderService.findPath(this._pfToken, waypoints, {
                arrivalRadius: purpose === 'EMISSARY' ? 2.2 : 2.5,
                chunked: true,
            })
                .then((res) => {
                    if (travelGen !== this._travelGen) return;
                    this._releaseTravelTokens();
                    if (!this.isSessionValid(session)) return;
                    if (res && res.success) {
                        onDone(true);
                        return;
                    }
                    // If pathfinder ended right next to the destination (e.g. block on waypoint or edge snag), treat as arrived!
                    const closest = this._pickClosestWaypoint(waypoints);
                    const curD = closest
                        ? dist3(Number(Player.getX()), Number(Player.getY()), Number(Player.getZ()), closest[0], closest[1], closest[2])
                        : Infinity;
                    const closeEnough = purpose === 'EMISSARY' ? curD <= 4.0 : curD <= 7.5;
                    onDone(closeEnough, res && res.reason ? String(res.reason) : 'no_path');
                })
                .catch((err) => {
                    if (travelGen !== this._travelGen) return;
                    this._releaseTravelTokens();
                    if (this.isSessionValid(session)) onDone(false, err && err.message ? String(err.message) : 'path_error');
                });
        };

        const closestDist = dist3(px, py, pz, this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]);

        const startTravel = () => {
            if (!this.isSessionValid(session) || travelGen !== this._travelGen) return;
            const curX = Number(Player.getX());
            const curY = Number(Player.getY());
            const curZ = Number(Player.getZ());
            this._activeWaypoint = this._pickClosestWaypoint(waypoints);
            const curDist = dist3(curX, curY, curZ, this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]);
            const shouldEtherwarp = (this.useEtherwarp || this.travelMode === 'Fast Etherwarp') && curDist >= this.etherwarpMinDist;

            if (shouldEtherwarp) {
                if (!this._ewToken) this._ewToken = FastEtherwarpService.acquire(this.name, 50);
                if (this._ewToken) {
                    FastEtherwarpService.findPath(this._ewToken, waypoints, {
                        goalRadius: purpose === 'EMISSARY' ? Math.min(2, this.etherwarpGoalRadius) : this.etherwarpGoalRadius,
                        restoreSlot: false,
                    })
                        .then((res) => {
                            if (!this.isSessionValid(session) || travelGen !== this._travelGen) return;
                            if (res && res.success) {
                                if (this._ewToken) {
                                    FastEtherwarpService.release(this._ewToken);
                                    this._ewToken = null;
                                }
                                const curD = dist3(
                                    Number(Player.getX()),
                                    Number(Player.getY()),
                                    Number(Player.getZ()),
                                    this._activeWaypoint[0],
                                    this._activeWaypoint[1],
                                    this._activeWaypoint[2]
                                );
                                if (purpose === 'EMISSARY' && curD > 3.2) {
                                    runWalk();
                                } else {
                                    this._releaseTravelTokens();
                                    onDone(true);
                                }
                            } else {
                                if (this._ewToken) {
                                    FastEtherwarpService.release(this._ewToken);
                                    this._ewToken = null;
                                }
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
        };

        // Proactive /warp forge shortcut when destination is very far and Forge spawn (0, 149, -68) is meaningfully closer
        const now = Date.now();
        if (this.warpForgeOnFarPath && WorldInfo.getArea() === 'Dwarven Mines' && closestDist >= this.forgeWarpMinDist && now - this._lastWarpForgeAt > 8000) {
            const forgeX = 0;
            const forgeY = 149;
            const forgeZ = -68;
            const playerToForge = dist3(px, py, pz, forgeX, forgeY, forgeZ);
            let bestFromForge = Infinity;
            for (let i = 0; i < waypoints.length; i++) {
                const wp = waypoints[i];
                const d = dist3(forgeX, forgeY, forgeZ, wp[0], wp[1], wp[2]);
                if (d < bestFromForge) bestFromForge = d;
            }
            if (playerToForge > 25 && bestFromForge + 20 < closestDist) {
                const waitMs = Math.max(0, (this._warpForgeCooldownUntil || 0) - now);
                if (waitMs > 0) {
                    const waitTicks = Math.ceil(waitMs / 50);
                    this._lastWarpForgeAt = now + waitMs;
                    this.message('&eWaiting ' + (waitMs / 1000).toFixed(1) + 's after Goblin combat before /warp forge...');
                    this.scheduleTicks(waitTicks, () => {
                        if (!this.isSessionValid(session) || travelGen !== this._travelGen) return;
                        this._lastWarpForgeAt = Date.now();
                        this.message('&ePath is very far (' + Math.round(closestDist) + ' blk) — running /warp forge first...');
                        sendServerCommand('warp forge');
                        this.scheduleTicks(35, () => startTravel());
                    });
                    return;
                }
                this._lastWarpForgeAt = now;
                this.message('&ePath is very far (' + Math.round(closestDist) + ' blk) — running /warp forge first...');
                sendServerCommand('warp forge');
                this.scheduleTicks(35, () => startTravel());
                return;
            }
        }

        startTravel();
    }

    _handlePathFailure(label, returnState, waypoints, reason) {
        this._pathFailCount++;
        const now = Date.now();
        let distToClosest = Infinity;
        if (Array.isArray(waypoints) && waypoints.length > 0) {
            const closest = this._pickClosestWaypoint(waypoints);
            distToClosest = dist3(Number(Player.getX()), Number(Player.getY()), Number(Player.getZ()), closest[0], closest[1], closest[2]);
        }

        // After 2 failures on the same task, temporarily deprioritize it (20s) so another active commission can run instead of looping
        if (this._pathFailCount >= 2 && label && returnState === STATE.CHOOSING) {
            this._failedTasks.set(String(label).toLowerCase(), now + 20000);
        }

        const reasonTag = reason ? ' &7(' + reason + ')' : '';
        const inDwarven = WorldInfo.getArea() === 'Dwarven Mines';
        const shouldWarp =
            this.warpForgeOnPathFail &&
            inDwarven &&
            distToClosest > 20 &&
            now - this._lastWarpForgeAt > 12000 &&
            (distToClosest > 55 || this._pathFailCount >= 2);

        if (shouldWarp) {
            const waitMs = Math.max(0, (this._warpForgeCooldownUntil || 0) - now);
            this._pathFailCount = 0;
            this._stopSubsystems();
            this._activeWaypoint = null;
            if (returnState === STATE.CHOOSING) this._currentTask = null;
            if (waitMs > 0) {
                const waitTicks = Math.ceil(waitMs / 50);
                this._lastWarpForgeAt = now + waitMs;
                this.message('&eWaiting ' + (waitMs / 1000).toFixed(1) + 's after Goblin combat before /warp forge...');
                this._pauseTicks = waitTicks + 45;
                this.setState(returnState);
                this.scheduleTicks(waitTicks, () => {
                    if (!this.enabled) return;
                    this._lastWarpForgeAt = Date.now();
                    sendServerCommand('warp forge');
                });
                return;
            }
            this._lastWarpForgeAt = now;
            this.message('&ePath failed for ' + label + reasonTag + ' &e— running /warp forge and re-pathing...');
            sendServerCommand('warp forge');
            this._pauseTicks = humanTicks(45);
            this.setState(returnState);
            return;
        }

        this.message('&ePath failed for ' + label + reasonTag + '&e, retrying...');
        if (returnState === STATE.CHOOSING) this._currentTask = null;
        this._pauseTicks = humanTicks(20);
        this.setState(returnState);
    }

    _beginClaiming() {
        const finishedName = this._currentTask ? this._currentTask.name : null;
        this._stopSubsystems();
        this._lastCompletedName = finishedName;
        // Wait 6s out of combat before allowing /warp forge after finishing Goblin Slayer
        if (finishedName === 'Goblin Slayer') {
            this._warpForgeCooldownUntil = Date.now() + 6000;
        }
        // Clear cached commissions immediately so stale pre-claim entries can never be re-picked
        this._commissions = [];
        this._currentTask = null;
        this._taskStartedAt = 0;
        this._activeWaypoint = null;
        this._claimGuiOpenedAt = 0;
        this._claimedInGui = false;
        this._ignoreTabUntil = Date.now() + 4500;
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
        // Release all parent movement/rotation/pathfinder leases before MiningBot acquires them
        this._releaseTravelTokens();
        this.releaseHotbar(false);
        this.releaseMovement();
        this.releaseRotation();

        const botMat = this._currentTask.fallbackMaterial || 'Mithril';
        const isTitaniumTask = this._currentTask.isTitanium === true;
        const isDwarven = botMat === 'Mithril';

        MiningBot.setTargetMaterial(isTitaniumTask ? 'Mithril' : botMat);
        if (isDwarven) {
            MiningBot.setPrioritizeTitanium(isTitaniumTask);
            MiningBot.setPrioritizeGrayMithril(this.prioritizeGrayForDwarven);
        }
        this._veinScanningSince = 0;
        this.setState(STATE.MINING);
        if (!MiningBot.enabled) {
            MiningBot.toggle(true, { parentOwner: this.name });
        }
    }

    _getV5CommissionMacro() {
        return null;
    }

    _stopV5Handoff() {
        if (!this._v5HandoffTaskName) return;
        this._v5HandoffTaskName = null;
        this._v5HandoffStartedAt = 0;
        const v5Comm = this._getV5CommissionMacro();
        if (v5Comm && v5Comm.enabled) {
            try {
                v5Comm.toggle(false);
            } catch (error) {}
        }
    }

    _shouldUseV5FullHandoff(taskName) {
        return !!(this.useV5ForGoblinGlacite && taskName && V5_HANDOFF_COMMISSIONS[taskName] && this._getV5CommissionMacro());
    }

    _startV5FullHandoff(taskName) {
        const v5Comm = this._getV5CommissionMacro();
        if (!v5Comm) return false;
        this._stopSubsystems();
        this._v5HandoffTaskName = taskName;
        this._v5HandoffStartedAt = Date.now();
        this.setState(STATE.V5_HANDOFF);
        this.message('&bFull handoff to V5 Commission Macro for &e' + taskName + ' &b(will revert to V6 when done)');
        try {
            if (!v5Comm.enabled) v5Comm.toggle(true);
            return true;
        } catch (error) {
            this.message('&cV5 Commission Macro handoff failed (' + error + '), continuing in V6.');
            this._v5HandoffTaskName = null;
            this._v5HandoffStartedAt = 0;
            return false;
        }
    }

    _handleV5HandoffTick() {
        const v5Comm = this._getV5CommissionMacro();
        if (this._hasAnyCompletedCommission()) {
            this.message('&aCommission complete — reverting back to V6 Commission Macro!');
            this._beginClaiming();
            return;
        }

        // If V5 already completed & claimed the handed-off commission, it will no longer appear in TabList
        if (this._v5HandoffTaskName && Date.now() - this._v5HandoffStartedAt > 4000 && this._commissions.length > 0) {
            let stillActive = false;
            const targetLower = this._v5HandoffTaskName.toLowerCase();
            for (let i = 0; i < this._commissions.length; i++) {
                const cName = String(this._commissions[i].name || '').toLowerCase();
                if (cName === targetLower || (targetLower.includes('glacite') && cName.includes('glacite')) || (targetLower.includes('goblin') && cName.includes('goblin'))) {
                    stillActive = true;
                    break;
                }
            }
            if (!stillActive) {
                this.message('&aV5 finished &e' + this._v5HandoffTaskName + ' &a— reverting back to V6 Commission Macro!');
                this._stopV5Handoff();
                this._currentTask = null;
                this._activeWaypoint = null;
                this.setState(STATE.CHOOSING);
                return;
            }
        }

        // If V5 was stopped externally, revert cleanly back to V6
        if (!v5Comm || (!v5Comm.enabled && Date.now() - this._v5HandoffStartedAt > 1500)) {
            this.message('&eV5 Commission Macro stopped — reverting back to V6.');
            this._stopV5Handoff();
            this._currentTask = null;
            this.setState(STATE.CHOOSING);
        }
    }

    _startSlayerAtSpot() {
        if (!this._currentTask || !this._currentTask.slayerFilter) {
            this.setState(STATE.CHOOSING);
            return;
        }
        this._equipSlayerTool(this._currentTask.name);
        this._releaseTravelTokens();
        this.releaseHotbar(false);
        this.releaseMovement();
        this.releaseRotation();

        CombatBot.targetFilter = this._currentTask.slayerFilter;
        CombatBot.setRuntimePatrolZones(this._currentTask.waypoints || null);
        CombatBot.setRuntimeAttackMode(this._currentTask.name === 'Treasure Hoarder Puncher' ? 'Melee' : null);
        CombatBot.setRuntimeAvoidBoxes(this._currentTask.name === 'Goblin Slayer' ? GOBLIN_FORBIDDEN_BOXES : null);
        CombatBot.setRuntimeBoundaryCheck(SLAYER_BOUNDARY_CHECKS[this._currentTask.name] || null);
        this.setState(STATE.SLAYER);
        if (!CombatBot.enabled) {
            CombatBot.toggle(true, { parentOwner: this.name });
        }
    }

    _ensureInDwarvenMines() {
        if (!this.autoWarpDwarven) return true;
        const area = String(WorldInfo.getArea() || '').trim();
        if (area === 'Dwarven Mines' || area === 'Glacite Tunnels') {
            this._outOfAreaTicks = 0;
            return true;
        }
        this._outOfAreaTicks = (this._outOfAreaTicks || 0) + 1;
        // Wait ~1.25s (25 ticks) to avoid false triggers during brief scoreboard/tablist reloads
        if (this._outOfAreaTicks < 25) return false;

        if (this.state !== STATE.CHOOSING) {
            this._stopSubsystems();
            this._currentTask = null;
            this._activeWaypoint = null;
            this._veinScanningSince = 0;
            this.setState(STATE.CHOOSING);
        }

        const now = Date.now();
        if (now - this._lastAreaWarpAt > 7000) {
            this._lastAreaWarpAt = now;
            const lower = area.toLowerCase();
            const isLobbyOrLimbo = !area || lower === 'unknown' || lower.includes('limbo') || lower.includes('lobby');
            if (isLobbyOrLimbo) {
                this.message('&eWarped out (' + (area || 'Lobby/Limbo') + ') — rejoining SkyBlock via /play skyblock...');
                sendServerCommand('play skyblock');
            } else {
                this.message('&eWarped out (' + area + ') — rewarping to /warp forge and resuming...');
                sendServerCommand('warp forge');
            }
            this._pauseTicks = humanTicks(45);
        }
        return false;
    }

    _handleChoosing() {
        if (!this._ensureInDwarvenMines()) return;
        const area = WorldInfo.getArea();

        this._syncTabCommissions();
        if (this._commissions.length === 0) return;

        // 1. Check if any commission is DONE -> claim immediately
        for (let i = 0; i < this._commissions.length; i++) {
            const c = this._commissions[i];
            if (c.progress >= 1) {
                this._currentTask = { name: c.name };
                this._beginClaiming();
                return;
            }
        }

        // 2. Glacite Tunnels fallback (mine matching material directly)
        if (area === 'Glacite Tunnels') {
            for (let i = 0; i < this._commissions.length; i++) {
                const c = this._commissions[i];
                const mat = inferFallbackMaterial(c.name);
                if (mat) {
                    this._currentTask = {
                        name: c.name,
                        type: 'MINING',
                        isTitanium: mat === 'Titanium',
                        fallbackMaterial: mat === 'Titanium' ? 'Mithril' : mat,
                        waypoints: [],
                    };
                    this._startMiningAtSpot();
                    return;
                }
            }
            return;
        }

        // 3. Match active Dwarven Mines commissions against COMMISSION_DATA waypoints
        const tasks = [];
        for (let i = 0; i < this._commissions.length; i++) {
            const c = this._commissions[i];
            if (c.progress >= 1) continue;
            const matched = matchCommissionEntry(c.name);
            if (!matched) continue;
            if (this.skipSlayer && matched.type === 'SLAYER') continue;
            tasks.push(matched);
        }

        if (tasks.length === 0) {
            this.message('&eNo supported Dwarven commissions found in TabList.');
            this._pauseTicks = humanTicks(40);
            return;
        }

        const nowMs = Date.now();
        tasks.sort((a, b) => {
            const aFail = (this._failedTasks.get(String(a.name || '').toLowerCase()) || 0) > nowMs ? 1 : 0;
            const bFail = (this._failedTasks.get(String(b.name || '').toLowerCase()) || 0) > nowMs ? 1 : 0;
            if (aFail !== bFail) return aFail - bFail;
            return this._scoreTask(a) - this._scoreTask(b);
        });

        const avoidEntities = this._getAvoidanceEntities();
        let chosen = null;
        let chosenWaypoints = null;

        for (let i = 0; i < tasks.length; i++) {
            const safe = this._filterSafeWaypoints(tasks[i].waypoints, avoidEntities);
            if (safe.length > 0) {
                chosen = tasks[i];
                chosenWaypoints = safe;
                break;
            }
        }

        if (!chosen) {
            if (this.hopOnNoSpots) {
                this.message('&eAll commission veins occupied — hopping lobby...');
                sendServerCommand('hub');
                this._resetForWorldChange(80);
                return;
            }
            // Fall back to best task's waypoints rather than standing idle
            chosen = tasks[0];
            chosenWaypoints = chosen.waypoints.slice();
        }

        this._currentTask = chosen;
        this._taskStartedAt = Date.now();

        // Full handoff to V5 Commission Macro for Glacite/Ice Walker Slayer (reverts to V6 on completion)
        if (this._shouldUseV5FullHandoff(chosen.name)) {
            if (this._startV5FullHandoff(chosen.name)) return;
        }

        this.message('&bStarting commission: &e' + chosen.name + ' &7(' + chosenWaypoints.length + ' spots)');
        this.setState(STATE.TRAVELING);

        const session = this.getSessionToken();
        this._travelToGoals(chosenWaypoints, 'TASK', (success, reason) => {
            if (!this.isSessionValid(session)) return;
            if (!success) {
                this._handlePathFailure(chosen.name, STATE.CHOOSING, chosenWaypoints, reason);
                return;
            }
            this._pathFailCount = 0;
            if (chosen.type === 'SLAYER') this._startSlayerAtSpot();
            else this._startMiningAtSpot();
        });
    }

    _hasAnyCompletedCommission() {
        const now = Date.now();
        if (this._syncedFromGui && this._ignoreTabUntil && now < this._ignoreTabUntil) return false;
        for (let i = 0; i < this._commissions.length; i++) {
            if (this._commissions[i].progress >= 1) return true;
        }
        return false;
    }

    _handleMiningTick() {
        // Check if current (or any other) commission completed in TabList
        if (this._hasAnyCompletedCommission()) {
            this._beginClaiming();
            return;
        }

        // Proactively catch 0-fuel drill lore during mining even if the empty chat line was missed
        if (this.autoRefuelDrill && !AutoRefuel.isRefueling() && !Client.isInGui()) {
            this._fuelCheckTick = (this._fuelCheckTick || 0) + 1;
            if (this._fuelCheckTick % 40 === 0) {
                const inv = Player.getInventory();
                if (inv && typeof inv.getStackInSlot === 'function') {
                    const heldIdx = Player.getHeldItemIndex();
                    const heldStack = heldIdx >= 0 && heldIdx < 9 ? inv.getStackInSlot(heldIdx) : null;
                    const fuel = readDrillFuel(heldStack);
                    if (fuel && fuel.current <= 0) {
                        AutoRefuel.triggerRefuel('Commission Macro — drill fuel 0');
                        return;
                    }
                }
            }
        }

        // Keep MiningBot running if not in GUI
        if (!MiningBot.enabled && !Client.isInGui()) {
            this._startMiningAtSpot();
            return;
        }

        // If MiningBot has no blocks in reach for veinStallSec seconds, relocate to another safe waypoint!
        if (MiningBot.enabled && MiningBot.state === 'SCANNING' && this._currentTask && this._currentTask.waypoints.length > 1) {
            const now = Date.now();
            if (!this._veinScanningSince) {
                this._veinScanningSince = now;
            } else if (now - this._veinScanningSince >= this.veinStallSec * 1000) {
                this._veinScanningSince = 0;
                const avoid = this._getAvoidanceEntities();
                const candidates = this._filterSafeWaypoints(this._currentTask.waypoints, avoid).filter((wp) => {
                    return !this._activeWaypoint || dist3(wp[0], wp[1], wp[2], this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]) > 4;
                });
                const nextWps = candidates.length > 0 ? candidates : this._currentTask.waypoints;
                this.message('&eVein depleted — relocating to next spot for &f' + this._currentTask.name);
                this.setState(STATE.TRAVELING);
                const session = this.getSessionToken();
                this._travelToGoals(nextWps, 'TASK', (success) => {
                    if (!this.isSessionValid(session)) return;
                    if (success) {
                        this._pathFailCount = 0;
                        this._startMiningAtSpot();
                    } else {
                        this._handlePathFailure(this._currentTask ? this._currentTask.name : 'vein', STATE.CHOOSING, nextWps);
                    }
                });
            }
        } else {
            this._veinScanningSince = 0;
        }
    }

    _handleSlayerTick() {
        if (this._hasAnyCompletedCommission()) {
            this._beginClaiming();
            return;
        }
        if (!CombatBot.enabled && !Client.isInGui()) {
            this._startSlayerAtSpot();
        }
    }

    _handleTravelingAvoidance() {
        if (this.state !== STATE.TRAVELING || this._travelPurpose !== 'TASK' || this.avoidanceRadius <= 0 || !this._activeWaypoint || !this._currentTask) {
            this._avoidBreachSince = 0;
            return;
        }
        const avoid = this._getAvoidanceEntities();
        let breached = false;
        for (let i = 0; i < avoid.length; i++) {
            const e = avoid[i];
            if (dist3(e.x, e.y, e.z, this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]) < this.avoidanceRadius) {
                breached = true;
                break;
            }
        }
        if (!breached) {
            this._avoidBreachSince = 0;
            return;
        }
        const now = Date.now();
        if (!this._avoidBreachSince) {
            this._avoidBreachSince = now;
            return;
        }
        if (now - this._avoidBreachSince < 5000 || now - this._lastAvoidRepathAt < 2500) return;

        const alt = this._filterSafeWaypoints(this._currentTask.waypoints, avoid).filter(
            (wp) => dist3(wp[0], wp[1], wp[2], this._activeWaypoint[0], this._activeWaypoint[1], this._activeWaypoint[2]) > 4
        );
        if (alt.length === 0) return;
        this._avoidBreachSince = 0;
        this._lastAvoidRepathAt = now;
        this.message('&eSpot occupied — repathing to an open vein...');
        const session = this.getSessionToken();
        this._travelToGoals(alt, 'TASK', (success) => {
            if (!this.isSessionValid(session)) return;
            if (success) {
                if (this._currentTask.type === 'SLAYER') this._startSlayerAtSpot();
                else this._startMiningAtSpot();
            } else {
                this.setState(STATE.CHOOSING);
            }
        });
    }

    _syncCommissionsFromGui(snap) {
        if (!snap || !snap.items) return;
        const parsed = [];
        const maxSlot = Math.min(snap.containerSlotCount || 36, snap.size);
        for (let slot = 0; slot < maxSlot; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            const title = getItemDisplayName(item);
            if (!title.startsWith('Commission #')) continue;
            const lore = getItemLore(item);
            if (!lore || lore.length === 0) continue;
            let commName = null;
            let progress = 0;
            for (let j = 0; j < lore.length; j++) {
                const line = String(lore[j] || '').trim();
                const lower = line.toLowerCase();
                if (!commName && matchCommissionEntry(line)) {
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
            const title = getItemDisplayName(item);
            if (!title.startsWith('Commission #')) continue;
            const lore = getItemLore(item);
            for (let j = 0; j < lore.length; j++) {
                const line = String(lore[j] || '');
                if (line.includes('COMPLETED') || line.toLowerCase().includes('click to claim')) return slot;
            }
        }
        return -1;
    }

    _handleClaiming() {
        // 1. If Commissions menu is open, wait until Commission # slots actually populate before checking/closing!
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
                    this.message('&aClaimed completed commission (&e' + this._completedCount + ' total&a)');
                    this._pauseTicks = Math.max(16, this.claimDelayTicks * 2 + 6);
                }
                return;
            }

            // If we haven't claimed anything yet, wait up to 1.2s in case Hypixel is still syncing COMPLETED lore
            if (!this._claimedInGui && Date.now() - this._claimGuiOpenedAt < 1200) {
                return;
            }

            // All completed commissions claimed -> read updated commissions from GUI, close menu cleanly, and resume!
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

        // 2. Royal Pigeon instant claim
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

        // 3. Otherwise travel to nearest Emissary (or King Emmor at index 0 if Emissaries aren't unlocked)
        const locs = this.emissariesUnlocked ? EMISSARY_LOCATIONS.slice(1) : [EMISSARY_LOCATIONS[0]];
        const closest = this._pickClosestWaypoint(locs);
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const hDist = Math.hypot(closest[0] + 0.5 - px, closest[2] + 0.5 - pz);
        const yDiff = Math.abs(closest[1] - py);

        // Find live Emissary/King NPC near the player or closest waypoint (safe Rhino calls, no ?.())
        let npcAim = { x: closest[0] + 0.5, y: closest[1] + 1.62, z: closest[2] + 0.5 };
        let foundEmissaryOrKing = false;
        let npcDistToPlayer = dist3(px, py + 1.62, pz, npcAim.x, npcAim.y, npcAim.z);
        const entities = World.getAllEntities();
        if (entities) {
            const isIndexed = typeof entities.length === 'number';
            const len = isIndexed ? entities.length : typeof entities.size === 'function' ? Number(entities.size()) : 0;
            let bestNpcDist = 5.0;
            for (let i = 0; i < len; i++) {
                const e = isIndexed ? entities[i] : entities.get(i);
                if (!e) continue;
                if (typeof e.isDead === 'function' && e.isDead()) continue;
                const rawNm = typeof e.getName === 'function' ? e.getName() : '';
                const nm = stripFormatting(rawNm).toLowerCase();
                if (!nm.includes('emissary') && !nm.includes('king')) continue;
                const ex = Number(e.getX());
                const ey = Number(e.getY());
                const ez = Number(e.getZ());
                const distToWp = dist3(ex, ey, ez, closest[0] + 0.5, closest[1], closest[2] + 0.5);
                const distToMe = dist3(ex, ey, ez, px, py, pz);
                const matchDist = Math.min(distToWp, distToMe);
                if (matchDist < bestNpcDist) {
                    bestNpcDist = matchDist;
                    foundEmissaryOrKing = true;
                    const cls = typeof e.getClassName === 'function' ? String(e.getClassName() || '').toLowerCase() : '';
                    const isStand = cls.includes('armorstand');
                    // Aim directly at NPC eye level (~1.62 above feet)
                    npcAim = { x: ex, y: isStand ? Math.max(closest[1] + 1.55, ey - 0.55) : ey + 1.62, z: ez };
                    npcDistToPlayer = dist3(px, py + 1.62, pz, npcAim.x, npcAim.y, npcAim.z);
                }
            }
        }

        const withinClickRange =
            (foundEmissaryOrKing && npcDistToPlayer <= 3.2) || (!foundEmissaryOrKing && hDist <= 3.1 && yDiff <= 2.5);

        if (withinClickRange) {
            // If we're still walking the last couple blocks, stop immediately so we snap & click right away!
            if (this._travelInFlight) {
                this._releaseTravelTokens();
                this._travelInFlight = false;
            }

            // Equip drill/pickaxe before clicking so right/left click never triggers an unrelated hotbar item
            this._equipMiningTool();

            const now = Date.now();
            if (this._npcRotPending && (!RotationController.isActive() || now - this._npcRotStartedAt > 1200)) {
                this._npcRotPending = false;
            }

            if (this._leases.rotation && !RotationController.isOwner(this._leases.rotation)) this._leases.rotation = null;
            const rotTok = this._leases.rotation || this.acquireRotation(45);
            if (!rotTok) return;

            // Fast, crisp snap directly to the Emissary/King chest
            RotationController.updateVector(rotTok, npcAim, {
                speed: Math.min(1800, Math.max(900, BaseProfile.getRotationSpeed() * 2.8)),
                smooth: true,
                responsiveness: 22.0,
                damping: 36.0,
                deadzone: 0.05,
                precision: 0.4,
                continuous: true,
            });
            this._npcRotPending = true;
            if (!this._npcRotStartedAt) this._npcRotStartedAt = now;

            // Check crosshair angular alignment to NPC chest and click immediately once on-target
            const dx = npcAim.x - px;
            const dy = npcAim.y - (py + 1.62);
            const dz = npcAim.z - pz;
            const horiz = Math.hypot(dx, dz);
            const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
            const targetPitch = Math.atan2(-dy, horiz) * (180 / Math.PI);
            let yawErr = (((targetYaw - Number(Player.getYaw())) % 360) + 540) % 360 - 180;
            yawErr = Math.abs(yawErr);
            const pitchErr = Math.abs(targetPitch - Number(Player.getPitch()));

            if (yawErr <= 4 && pitchErr <= 3) {
                this._npcAimTicks = 0;
                this._npcRotPending = false;
                this._npcRotStartedAt = 0;
                this.releaseRotation();
                // Left-click talks to Emissary/King in Hypixel SkyBlock without triggering Drill/AOTV right-click abilities
                MovementController.leftClick();
                this._pauseTicks = humanTicks(6);
            }
            return;
        }

        if (this._travelInFlight) return;

        this._npcAimTicks = 0;
        this._npcRotPending = false;
        this._npcRotStartedAt = 0;
        const session = this.getSessionToken();
        this._travelToGoals(locs, 'EMISSARY', (success) => {
            if (!this.isSessionValid(session)) return;
            if (!success) {
                this._handlePathFailure('Emissary', STATE.CLAIMING, locs);
                return;
            }
            this._pathFailCount = 0;
        });
    }

    _handlePassiveMenuClaim() {
        if (!this.autoClaimMenu || !Client.isInGui()) return false;
        const snap = getContainerSnapshot();
        if (!snap || !snap.title.includes('Commissions')) return false;
        const doneSlot = this._findCompletedCommissionSlot(snap);
        if (doneSlot >= 0) {
            const container = Player.getContainer();
            if (container) {
                container.click(doneSlot, false, 'LEFT');
                this._pauseTicks = Math.max(8, this.claimDelayTicks * 2);
            }
            return true;
        }
        return false;
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            return;
        }

        // Continuously guard against being warped out (Hub / Private Island / Limbo / Lobby) in ANY state
        if (!this._ensureInDwarvenMines()) return;

        // Auto-trigger AutoSell whenever main inventory fills up during Commission Macro (even if Auto Sell wasn't manually toggled on)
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
                    AutoSell.triggerSell('Commission Macro — ' + occupied + '/27 full');
                    return;
                }
            }
        }

        // Failsafe: if a commission takes longer than commTimeoutMinutes (default 4m), /warp forge and restart fresh
        if (
            this._currentTask &&
            this._taskStartedAt > 0 &&
            this.state !== STATE.CLAIMING &&
            this.state !== STATE.WAITING_GUI_CLOSE &&
            Date.now() - this._taskStartedAt >= (this.commTimeoutMinutes || 4) * 60000
        ) {
            const timedOutName = this._currentTask.name || 'commission';
            this.message('&eFailsafe: &f' + timedOutName + ' &eexceeded ' + (this.commTimeoutMinutes || 4) + 'm — running /warp forge and restarting...');
            this._stopSubsystems();
            this._commissions = [];
            this._currentTask = null;
            this._taskStartedAt = 0;
            this._activeWaypoint = null;
            this._lastCompletedName = null;
            this._ignoreTabUntil = 0;
            this._syncedFromGui = false;
            sendServerCommand('warp forge');
            this._pauseTicks = humanTicks(50);
            this.setState(STATE.CHOOSING);
            return;
        }

        if (this.state !== STATE.CLAIMING && this.state !== STATE.WAITING_GUI_CLOSE && this.state !== STATE.V5_HANDOFF && this._handlePassiveMenuClaim()) return;

        if (this.state === STATE.V5_HANDOFF) {
            this._handleV5HandoffTick();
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
            this._handleTravelingAvoidance();
            return;
        }
        if (this.state === STATE.MINING) {
            this._handleMiningTick();
            return;
        }
        if (this.state === STATE.SLAYER) {
            this._handleSlayerTick();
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
        const lbl = this._travelPurpose === 'EMISSARY' ? 'EMISSARY' : this._currentTask ? this._currentTask.name : 'WAYPOINT';
        EliteVisuals.drawWaypointBeacon(wp[0], wp[1], wp[2], lbl);
    }
}

export const CommissionMacro = new CommissionMacroModule();
