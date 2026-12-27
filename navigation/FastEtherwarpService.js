// V6 FastEtherwarpService: single-owner, per-hop teleport-confirmed Etherwarp navigator.
// Fixes V5 blind 1-tick hop chaining, renderWorld Render3D misuse, raw applyToPlayer/packet writes,
// deferred stopExecution shift-key races, and unowned hotbar/rotation/movement mutations.

import { BaseProfile } from '../config/BaseProfile';
import {
    ClientboundPlayerPositionPacket,
    MCBlockPos,
    MCVec3,
    getPlayerPositionData,
    getRawPlayer,
    getRawWorld,
    isPlayerOnGround,
    isWorldReady,
    sendUseItemPacket,
    stripFormatting
} from '../core/Compat';
import { V6Promise } from '../core/Concurrency';
import { v6Log } from '../core/Lifecycle';
import { HotbarController, MovementController, RotationController, createLeaseManager } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';
import { GlaciteMapCache } from '../services/GlaciteMapCache';
import { getPing } from '../services/ServerInfo';
import { getArea, getCurrentMana } from '../services/WorldInfo';
import { findPresetHops } from './EtherwarpPresets';
import { SwiftService } from './SwiftService';

const DEFAULT_PRIORITY = 45;
const MINIMUM_MANA = 100;
const SNEAK_WAIT_TIMEOUT_TICKS = 20;
// V5 runs this same search with no time limit; this is only a guard against a callback that never comes.
const SEARCH_TIMEOUT_MS = 8000;
// The search takes one exact landing block, so when it finds no path a few neighbours are tried.
const MAX_ALTERNATE_GOALS = 3;
const SEARCH_BUDGET_MS = 10000;
const EXE_TIMEOUT_MS = 3000;
// The EXE hands back its closest landing when it can't finish, so check where the route actually ends.
const EXE_GOAL_SLACK = 4;

const whereAmI = () =>
    'at=' + [Player.getX(), Player.getY(), Player.getZ()].map((v) => Number(v).toFixed(2)).join(',') + ' ground=' + isPlayerOnGround() + ' sneak=' + Player.isSneaking() + ' slot=' + Player.getHeldItemIndex() + ' mana=' + getCurrentMana();

function endsAtGoal(path, goals) {
    const end = path[path.length - 1];
    return goals.some((g) => Math.hypot(end.x - (g.x ?? g[0]), end.y - (g.y ?? g[1]), end.z - (g.z ?? g[2])) <= EXE_GOAL_SLACK);
}
// shortcut: in the dumps, 10-hop warps arrived and 12-13 hop warps ran out of mana; raise this with a bigger mana pool.
const MAX_HOPS = 10;
const SKIP_MS = 5 * 60 * 1000;
// Hop angles only fit the spot they were worked out from, so land first; this is the longest wait (water, ladders).
const LANDING_TIMEOUT_MS = 1500;

// Failures depend on where you start and where you go, so both make the key (16-block cells).
function routeKey(goal) {
    return [Player.getX(), Player.getZ(), goal.x, goal.z].map((v) => Math.floor(Number(v) / 16)).join(',');
}

const EW_STATE = {
    IDLE: 'IDLE',
    LANDING: 'LANDING',
    SEARCHING: 'SEARCHING',
    PREPARING: 'PREPARING',
    AIMING_HOP: 'AIMING_HOP',
    AWAITING_TELEPORT: 'AWAITING_TELEPORT',
};

const MODERN_ETHERWARP_AREAS = {
    Hub: true,
    'Dwarven Mines': true,
    'Gold Mine': true,
    'The Park': true,
    Park: true,
    "Spider's Den": true,
    'Spider Den': true,
    'The End': true,
    End: true,
    'The Farming Islands': true,
    'The Barn': true,
    Galatea: true,
    'Moonglade Marsh': true, // what the tab list calls Galatea; the loader's own list lacks it
};

const PATH_COLORS = {
    pending: new RenderColor(0, 170, 255, 180),
    start: new RenderColor(80, 255, 140, 180),
    end: new RenderColor(255, 90, 90, 180),
};

export function getEtherwarpEyeHeight() {
    if (MODERN_ETHERWARP_AREAS[getArea()]) return 1.62 - 0.35;
    try {
        const nativeHeight = Number(PathManager.getCurrentEtherwarpEyeHeight());
        if (Number.isFinite(nativeHeight) && nativeHeight > 0) return nativeHeight;
    } catch (error) {}
    return 1.62 - 0.08;
}

export function isAtEtherwarpLanding(node) {
    if (!node || !isWorldReady()) return false;
    const x = Math.floor(Number(node.x));
    const y = Math.floor(Number(node.y));
    const z = Math.floor(Number(node.z));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    try {
        const center = PathManager.getEtherwarpLandingCenter(x, y, z);
        if (!center) return false;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        return Math.hypot(px - center[0], pz - center[2]) <= 0.65 && Math.abs(py - center[1]) <= 0.4;
    } catch (error) {
        return false;
    }
}

function getEtherwarpBlockShape(point) {
    const world = getRawWorld();
    if (!world || !point) return null;
    try {
        const pos = new MCBlockPos(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z));
        const shape = world.getBlockState(pos)?.getShape(world, pos);
        return shape && !shape.isEmpty() ? shape : null;
    } catch (error) {
        return null;
    }
}

function alternateLandings(goal) {
    const out = [];
    try {
        const res = PathManager.getEtherwarpLandingCandidates(goal.x, goal.y, goal.z, 3, 3, Math.floor(Number(Player.getX())), Math.floor(Number(Player.getY())), Math.floor(Number(Player.getZ())));
        const g = (res && res.goals) || [];
        for (let i = 0; i + 2 < g.length && out.length < MAX_ALTERNATE_GOALS; i += 3) {
            const c = { x: Number(g[i]), y: Number(g[i + 1]), z: Number(g[i + 2]) };
            if (c.x !== goal.x || c.y !== goal.y || c.z !== goal.z) out.push(c);
        }
    } catch (error) {
        v6Log('FastEtherwarp', 'landing candidates failed: ' + error);
    }
    return out;
}

// A preset route with its first hop aimed from here (skipping it when the second is already visible).
function presetRoute(goals) {
    const hops = findPresetHops(goals, Number(Player.getX()), Number(Player.getY()), Number(Player.getZ()));
    if (!hops) return null;
    for (let i = Math.min(1, hops.length - 1); i >= 0; i--) {
        const [x, y, z] = hops[i];
        const aim = GlaciteMapCache.solveEtherwarp([{ x, y, z }], getEtherwarpEyeHeight(), { maxRange: 60.5, maxHops: 1 });
        const hit = aim && aim.path[0];
        if (!hit || hit.x !== x || hit.y !== y || hit.z !== z) continue;
        const rest = hops.slice(i + 1);
        return {
            path: [{ x, y, z }].concat(rest.map((h) => ({ x: h[0], y: h[1], z: h[2] }))),
            angles: [aim.angles[0]].concat(rest.map((h) => ({ yaw: h[3], pitch: h[4] }))),
        };
    }
    return null;
}

function resolveClosestGoal(goal, radius) {
    const list = Array.isArray(goal) && (Array.isArray(goal[0]) || (goal[0] && typeof goal[0] === 'object')) ? goal : [goal];
    const px = Number(Player.getX());
    const py = Number(Player.getY());
    const pz = Number(Player.getZ());

    let bestGoal = null;
    let bestDist = Infinity;

    for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c) continue;
        const x = Math.floor(Array.isArray(c) ? Number(c[0]) : Number(c.x));
        const y = Math.floor(Array.isArray(c) ? Number(c[1]) : Number(c.y));
        const z = Math.floor(Array.isArray(c) ? Number(c[2]) : Number(c.z));
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

        let landing = { x, y, z };
        if (!PathManager.isValidEtherwarpLanding(x, y, z)) {
            const aboveReg = String(World.getBlockAt(x, y + 1, z)?.type?.getRegistryName?.() || '');
            if (aboveReg === 'minecraft:snow' && PathManager.isValidEtherwarpLanding(x, y + 1, z)) {
                landing.y++;
            } else if (PathManager.isValidEtherwarpLanding(x, y - 1, z)) {
                landing.y--;
            } else if (radius > 0) {
                const res = PathManager.getEtherwarpLandingCandidates(x, y, z, radius, radius, Math.floor(px), Math.floor(py), Math.floor(pz));
                if (!res?.goals || res.goals.length < 3) continue;
                landing = { x: Number(res.goals[0]), y: Number(res.goals[1]), z: Number(res.goals[2]) };
            } else {
                continue;
            }
        }

        const center = PathManager.getEtherwarpLandingCenter(landing.x, landing.y, landing.z) || [
            landing.x + 0.5,
            landing.y + 1,
            landing.z + 0.5,
        ];
        const dist = Math.hypot(px - center[0], py - center[1], pz - center[2]);
        if (dist < bestDist) {
            bestDist = dist;
            bestGoal = landing;
        }
    }
    return bestGoal;
}

class FastEtherwarpServiceImpl {
    constructor() {
        this._state = EW_STATE.IDLE;
        this._run = null;
        this._runToken = 0;

        this._swiftToken = null;
        this._moveToken = null;
        this._rotToken = null;
        this._hotbarToken = null;

        this._searchId = 0;
        this._searchStartedAt = 0;
        this._path = [];
        this._angles = [];
        this._renderGeometry = [];
        this._hopIndex = 0;
        this._hopCooldownTicks = 0;
        this._manaWaits = 0;
        this._sneakTicksWaited = 0;
        this._slotConfirmed = false;
        this._aimDeadlineMs = 0;
        this._hopDeadlineMs = 0;
        this._lastTeleportSeq = 0;
        this._hopSentTeleportSeq = 0;
        this._failedRoutes = {};

        this._lease = createLeaseManager('etherwarp', (event) => {
            if (event !== 'acquired') {
                this._abortRun('preempted_' + event);
            }
        });

        this._activeResources = createResourceTracker('FastEtherwarpActive');
        this._activeResources.on('tick', () => this._onTick());
        // Always bind Render3D to postRenderWorld via render3D()
        this._activeResources.render3D(() => this._onRender3D());
        this._activeResources.on(
            'actionBar',
            (text) => {
                if (this._run && stripFormatting(text).includes('NOT ENOUGH MANA')) {
                    // SUPER mode has already moved past the hop that failed, so it can't wait and resume.
                    if (!this._run.superFast && (this._manaWaits || 0) < 3) {
                        this._manaWaits = (this._manaWaits || 0) + 1;
                        this._hopCooldownTicks = 18;
                        this._state = EW_STATE.PREPARING;
                        v6Log('FastEtherwarp', 'low mana — pausing 0.9s for regen (' + this._manaWaits + '/3)');
                    } else {
                        this._finishRun(false, 'not_enough_mana');
                    }
                }
            },
            { criteria: '${text}' }
        );
        this._activeResources.packetInbox(
            ClientboundPlayerPositionPacket,
            (packet) => getPlayerPositionData(packet),
            () => {
                this._lastTeleportSeq++;
            }
        );

        this._lifecycleResources = createResourceTracker('FastEtherwarpLifecycle');
        this._lifecycleResources.on('worldUnload', () => this._handleUnload());
        this._lifecycleResources.onCleanup(() => this._handleUnload());
        this._lifecycleResources.activate();
    }

    acquire(ownerId, priority, onPreempted) {
        return this._lease.acquire(ownerId, Number.isFinite(priority) ? priority : DEFAULT_PRIORITY, onPreempted);
    }

    release(token) {
        if (!this._lease.isOwner(token)) return false;
        this._abortRun('released');
        return this._lease.release(token);
    }

    isOwner(token) {
        return this._lease.isOwner(token);
    }

    getOwner() {
        return this._lease.getOwner();
    }

    getState() {
        return this._state;
    }

    isActive() {
        return this._state !== EW_STATE.IDLE && this._run !== null;
    }

    _findEtherwarpSlot() {
        const aotv = HotbarController.findHotbarSlot('Aspect of the Void', false);
        if (aotv >= 0) return aotv;
        return HotbarController.findHotbarSlot('Aspect of the End', false);
    }

    findPath(token, goal, options) {
        if (!this._lease.isOwner(token)) {
            return V6Promise.reject(new Error('Caller does not own FastEtherwarpService lease'));
        }
        if (!isWorldReady()) {
            return V6Promise.reject(new Error('World not loaded'));
        }

        const opts = options || {};
        const goalRadius = Number.isFinite(opts.goalRadius) && opts.goalRadius >= 0 ? Math.floor(opts.goalRadius) : 2;
        const rawGoals = Array.isArray(goal) && (Array.isArray(goal[0]) || (goal[0] && typeof goal[0] === 'object')) ? goal : [goal];
        // Native PathManager is always primary (uses exact MC VoxelShapes for slabs/snow/stairs);
        // Rust GlaciteMapCache is only used as a fallback when goals are in unloaded chunks.
        const resolvedGoal = resolveClosestGoal(goal, goalRadius);
        const cachedFallback = !resolvedGoal ? GlaciteMapCache.solveEtherwarp(rawGoals, getEtherwarpEyeHeight()) : null;
        if (!resolvedGoal && !cachedFallback) {
            return V6Promise.reject(new Error('No valid etherwarp landing goal'));
        }

        if (resolvedGoal && isAtEtherwarpLanding(resolvedGoal)) {
            return V6Promise.resolve({ success: true, reason: 'already_at_goal', goal: resolvedGoal });
        }

        const key = resolvedGoal ? routeKey(resolvedGoal) : '';
        if (this._failedRoutes[key] > Date.now()) {
            return V6Promise.resolve({ success: false, reason: 'recently_failed', goal: resolvedGoal });
        }

        const ewSlot = this._findEtherwarpSlot();
        if (ewSlot < 0) {
            return V6Promise.reject(new Error('No Aspect of the Void/End in hotbar'));
        }

        if (this._run) this._abortRun('superseded');

        const ownerId = this._lease.getOwner() || 'FastEtherwarp';
        const prio = this._lease.getPriority();
        if (!this._acquireSubLeases(ownerId, prio)) {
            return V6Promise.reject(new Error('Failed to acquire navigation/hotbar leases'));
        }

        const runId = ++this._runToken;
        return new V6Promise((resolve) => {
            this._run = {
                id: runId,
                token,
                key,
                alternates: null,
                superFast: opts.superFast === true,
                startedAt: Date.now(),
                goal: resolvedGoal || cachedFallback.path[cachedFallback.path.length - 1],
                rawGoals,
                slot: ewSlot,
                restoreSlot: opts.restoreSlot !== false,
                render: opts.render !== false,
                maxRetries: Number.isFinite(opts.maxRetries) ? Math.max(0, Math.floor(opts.maxRetries)) : 2,
                retryCount: 0,
                onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : null,
                resolve,
            };

            this._whenLanded(() => this._launch(resolvedGoal, cachedFallback));
        });
    }

    // Works out the route from where the player is now and starts on it.
    _launch(resolvedGoal, cachedFallback) {
        const rawGoals = this._run.rawGoals;
        const preset = resolvedGoal ? presetRoute(rawGoals) : null;
        if (preset) {
            this._run.goal = preset.path[preset.path.length - 1];
            this._adoptSolvedPath(preset.path, preset.angles, 'preset');
        } else if (cachedFallback && !resolvedGoal) {
            const p = cachedFallback.path.slice();
            const a = cachedFallback.angles.slice();
            while (p.length > 1) {
                const prev = p[p.length - 2];
                const last = p[p.length - 1];
                if (Math.hypot(last.x - prev.x, last.y - prev.y, last.z - prev.z) < 10) {
                    p.pop();
                    a.pop();
                } else {
                    break;
                }
            }
            this._run.goal = p[p.length - 1];
            this._adoptSolvedPath(p, a, 'rust_cache');
        } else {
            this._run.goals = [resolvedGoal].concat(rawGoals.filter(Boolean));
            this._run.exe = GlaciteMapCache.startEtherwarp(this._run.goals, getEtherwarpEyeHeight(), { maxRange: 60.5, maxHops: MAX_HOPS });
            if (this._run.exe) this._awaitSearch();
            else this._beginSearch();
        }
    }

    // Equips and sneaks on the way down, and goes on once the player stands still.
    _whenLanded(then) {
        if (isPlayerOnGround()) return then();
        this._awaitSearch();
        this._run.afterLanding = then;
        this._run.landBy = Date.now() + LANDING_TIMEOUT_MS;
        this._state = EW_STATE.LANDING;
    }

    cancel(token) {
        if (!this._lease.isOwner(token)) return false;
        this._abortRun('cancelled');
        return true;
    }

    _acquireSubLeases(ownerId, prio) {
        const onLost = (by) => {
            if (this._run) this._abortRun('sublease_lost_' + by);
        };
        this._swiftToken = SwiftService.acquire(ownerId, prio, onLost);
        this._moveToken = MovementController.acquire(ownerId, prio, onLost);
        this._rotToken = RotationController.acquire(ownerId, prio, onLost);
        this._hotbarToken = HotbarController.acquire(ownerId, prio, onLost);

        if (!this._swiftToken || !this._moveToken || !this._rotToken || !this._hotbarToken) {
            this._releaseSubLeases(false);
            return false;
        }
        return true;
    }

    // Synchronous teardown: immediately releases shift/movement/rotation/hotbar with zero deferred ScheduleTask races
    _releaseSubLeases(restoreSlot) {
        if (this._swiftToken) {
            const t = this._swiftToken;
            this._swiftToken = null;
            SwiftService.release(t);
        }
        if (this._moveToken) {
            const t = this._moveToken;
            this._moveToken = null;
            MovementController.release(t);
        }
        if (this._rotToken) {
            const t = this._rotToken;
            this._rotToken = null;
            RotationController.release(t);
        }
        if (this._hotbarToken) {
            const t = this._hotbarToken;
            this._hotbarToken = null;
            HotbarController.release(t, restoreSlot === true);
        }
    }

    _buildRenderGeometry(path) {
        const out = [];
        for (let i = 0; i < path.length; i++) {
            const point = path[i];
            const shape = getEtherwarpBlockShape(point);
            const shapeBoxes = shape?.toAabbs?.();
            const boxes = [];
            const bounds = shape?.bounds?.();
            const boxCount = shapeBoxes ? Number(shapeBoxes.size?.() || 0) : 0;
            for (let j = 0; j < boxCount; j++) {
                boxes.push(shapeBoxes.get(j).move(point.x, point.y, point.z));
            }
            out.push({
                boxes,
                position: new MCVec3(point.x, point.y, point.z),
                center: bounds
                    ? new MCVec3(
                          point.x + (bounds.minX + bounds.maxX) / 2,
                          point.y + (bounds.minY + bounds.maxY) / 2,
                          point.z + (bounds.minZ + bounds.maxZ) / 2
                      )
                    : new MCVec3(point.x + 0.5, point.y + 0.5, point.z + 0.5),
                color: i === 0 ? PATH_COLORS.start : i === path.length - 1 ? PATH_COLORS.end : PATH_COLORS.pending,
            });
        }
        return out;
    }

    // Sneak and equip while a search runs, so the hop can start the moment it returns.
    _awaitSearch() {
        const runId = this._run.id;

        this._path = [];
        this._angles = [];
        this._renderGeometry = [];
        this._hopIndex = 0;
        this._slotConfirmed = false;
        this._sneakTicksWaited = 0;

        // Hold sneak & equip AOTV during search so eye height matches sneak origin
        if (this._moveToken) {
            MovementController.stop(this._moveToken);
            MovementController.setKey(this._moveToken, 'shift', true);
        }
        if (this._hotbarToken) {
            HotbarController.selectSlot(this._hotbarToken, this._run.slot, (ok) => {
                if (this._run && this._run.id === runId) this._slotConfirmed = ok;
            });
        }

        this._searchStartedAt = Date.now();
        this._state = EW_STATE.SEARCHING;
        if (!this._activeResources.isActive()) this._activeResources.activate();
    }

    _beginSearch() {
        if (!this._run || !this._swiftToken) return;
        const runId = this._run.id;
        this._run.exe = null;
        this._awaitSearch();

        const searchId = SwiftService.startEtherwarpSearch(this._swiftToken, this._run.goal, null, getEtherwarpEyeHeight(), (completedId) => {
            if (!this._run || this._run.id !== runId || completedId !== this._searchId) return;
            this._onSearchComplete(completedId);
        });

        if (!searchId) {
            this._retryOrFail('etherwarp_search_start_failed: ' + SwiftService.getLastError());
            return;
        }

        this._searchId = searchId;
    }

    _adoptSolvedPath(path, angles, sourceLabel) {
        if (!this._run) return;
        if (path.length > MAX_HOPS) {
            this._finishRun(false, 'too_many_hops_' + path.length);
            return;
        }
        const runId = this._run.id;
        if (this._moveToken) {
            MovementController.stop(this._moveToken);
            MovementController.setKey(this._moveToken, 'shift', true);
        }
        if (this._hotbarToken) {
            HotbarController.selectSlot(this._hotbarToken, this._run.slot, (ok) => {
                if (this._run && this._run.id === runId) this._slotConfirmed = ok;
            });
        }
        this._path = path;
        this._angles = angles;
        this._renderGeometry = this._buildRenderGeometry(this._path);
        this._hopIndex = 0;
        // No aiming time in SUPER mode, so give the server two ticks to see the slot and sneak first.
        this._hopCooldownTicks = this._run.superFast ? 2 : 0;
        this._manaWaits = 0;
        this._sneakTicksWaited = 0;
        this._state = EW_STATE.PREPARING;
        if (!this._activeResources.isActive()) this._activeResources.activate();
        v6Log('FastEtherwarp', 'search ok (' + sourceLabel + ') hops=' + this._path.length + ' goal=(' + this._run.goal.x + ',' + this._run.goal.y + ',' + this._run.goal.z + ')');
    }

    _onSearchComplete(searchId) {
        if (!this._run || this._state !== EW_STATE.SEARCHING) return;
        const result = SwiftService.getEtherwarpResult(this._swiftToken, searchId);
        if (!result || !result.path || !result.angles || result.angles.length < result.path.length) {
            // Only accept a Rust cached etherwarp path if its final landing actually gets within 22m of a target goal
            // (never warp onto a random pillar 60m away!)
            const cached = GlaciteMapCache.solveEtherwarp(this._run.rawGoals || [this._run.goal], getEtherwarpEyeHeight());
            if (cached && cached.path && cached.path.length > 0) {
                const last = cached.path[cached.path.length - 1];
                const goalsList = this._run.rawGoals || [this._run.goal];
                let minRem = Infinity;
                for (let gi = 0; gi < goalsList.length; gi++) {
                    const g = goalsList[gi];
                    if (!g) continue;
                    const gx = Array.isArray(g) ? Number(g[0]) : Number(g.x);
                    const gy = Array.isArray(g) ? Number(g[1]) : Number(g.y);
                    const gz = Array.isArray(g) ? Number(g[2]) : Number(g.z);
                    const d = Math.hypot(last.x - gx, last.y - gy, last.z - gz);
                    if (d < minRem) minRem = d;
                }
                if (minRem <= 22) {
                    this._run.goal = last;
                    this._adoptSolvedPath(cached.path, cached.angles, 'rust_cache');
                    return;
                }
            }
            const error = SwiftService.getLastError();
            const goal = this._run.goal;
            v6Log('FastEtherwarp', 'no path to (' + goal.x + ',' + goal.y + ',' + goal.z + ') after ' + (Date.now() - this._searchStartedAt) + 'ms eye=' + getEtherwarpEyeHeight() + ': ' + error);
            if (!this._run.alternates) this._run.alternates = alternateLandings(goal);
            if (this._run.alternates.length > 0 && Date.now() - this._run.startedAt < SEARCH_BUDGET_MS) {
                this._run.goal = this._run.alternates.shift();
                this._beginSearch();
                return;
            }
            this._finishRun(false, 'no_etherwarp_path: ' + error);
            return;
        }

        if (result.path.length === 0) {
            if (isAtEtherwarpLanding(this._run.goal)) {
                this._finishRun(true, 'already_at_goal');
            } else {
                this._retryOrFail('empty_etherwarp_hops');
            }
            return;
        }

        let from = { x: Number(Player.getX()), y: Number(Player.getY()), z: Number(Player.getZ()) };
        const lengths = result.path.map((p) => {
            const d = Math.round(Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z));
            from = p;
            return d;
        });
        v6Log('FastEtherwarp', 'searched in ' + result.timeMs + 'ms hopLengths=' + lengths.join('/'));
        this._adoptSolvedPath(result.path, result.angles, 'native');
    }

    _retryOrFail(reason) {
        if (!this._run) return;
        v6Log('FastEtherwarp', 'retry=' + this._run.retryCount + '/' + this._run.maxRetries + ' reason=' + String(reason || '') + ' ' + whereAmI());
        if (this._run.retryCount >= this._run.maxRetries) {
            this._finishRun(false, reason);
            return;
        }
        this._run.retryCount++;
        // A missed hop in SUPER mode means redoing the rest carefully, with each landing confirmed.
        this._run.superFast = false;
        this._whenLanded(() => this._beginSearch());
    }

    _resetInternal(restoreSlot) {
        this._state = EW_STATE.IDLE;
        this._searchId = 0;
        this._searchStartedAt = 0;
        this._path = [];
        this._angles = [];
        this._renderGeometry = [];
        this._hopIndex = 0;
        this._hopCooldownTicks = 0;
        this._manaWaits = 0;
        this._sneakTicksWaited = 0;
        this._slotConfirmed = false;
        this._aimDeadlineMs = 0;
        this._hopDeadlineMs = 0;
        this._activeResources.deactivate();
        this._releaseSubLeases(restoreSlot);
    }

    _finishRun(success, reason) {
        const finished = this._run;
        this._run = null;
        this._resetInternal(finished ? finished.restoreSlot : false);
        if (!finished) return;
        if (!success && finished.key && /^(search_timeout|too_many_hops|not_enough_mana|no_etherwarp_path)/.test(String(reason))) {
            this._failedRoutes[finished.key] = Date.now() + SKIP_MS;
        }
        v6Log('FastEtherwarp', 'finish ok=' + !!success + ' reason=' + String(reason || ''));

        if (finished.onComplete) {
            try {
                finished.onComplete(!!success, reason || '');
            } catch (error) {
                console.error('[V6 FastEtherwarp onComplete Error]: ' + error);
            }
        }
        finished.resolve({ success: !!success, reason: reason || '', goal: finished.goal });
    }

    _abortRun(reason) {
        if (!this._run) {
            this._resetInternal(false);
            return;
        }
        this._finishRun(false, reason || 'aborted');
    }

    _handleUnload() {
        this._abortRun('worldUnload');
        this._lease.forceReleaseAll('worldUnload');
    }

    _onTick() {
        if (!this._run || !isWorldReady()) {
            this._abortRun('world_not_ready');
            return;
        }

        if (Client.isInGui()) {
            this._finishRun(false, 'gui_opened');
            return;
        }

        if (this._state === EW_STATE.LANDING) {
            if (isPlayerOnGround() || Date.now() >= this._run.landBy) this._run.afterLanding();
            return;
        }

        if (this._state === EW_STATE.SEARCHING && this._run.exe) {
            const res = GlaciteMapCache.pollEtherwarp(this._run.exe);
            const waited = Date.now() - this._searchStartedAt;
            if (!res && waited < EXE_TIMEOUT_MS) return;
            if (res && res.path.length > 0 && endsAtGoal(res.path, this._run.goals)) {
                this._run.goal = res.path[res.path.length - 1];
                v6Log('FastEtherwarp', 'exe solved in ' + waited + 'ms');
                this._adoptSolvedPath(res.path, res.angles, 'exe');
            } else {
                v6Log('FastEtherwarp', 'exe found no route (' + waited + 'ms), using the built-in search');
                this._beginSearch();
            }
            return;
        }

        if (this._state === EW_STATE.SEARCHING) {
            if (Date.now() - this._searchStartedAt >= SEARCH_TIMEOUT_MS) this._finishRun(false, 'search_timeout');
            return;
        }

        if (this._state === EW_STATE.PREPARING) {
            if (Player.getHeldItemIndex() !== this._run.slot) {
                if (this._sneakTicksWaited === 0) {
                    const runId = this._run.id;
                    HotbarController.selectSlot(this._hotbarToken, this._run.slot, (ok) => {
                        if (this._run && this._run.id === runId) this._slotConfirmed = ok;
                    });
                }
                this._sneakTicksWaited++;
                if (this._sneakTicksWaited > SNEAK_WAIT_TIMEOUT_TICKS) {
                    this._finishRun(false, 'slot_switch_timeout');
                }
                return;
            }

            MovementController.setKey(this._moveToken, 'shift', true);
            if (!Player.isSneaking()) {
                this._sneakTicksWaited++;
                if (this._sneakTicksWaited > SNEAK_WAIT_TIMEOUT_TICKS) {
                    this._finishRun(false, 'sneak_confirm_timeout');
                }
                return;
            }

            if (this._hopCooldownTicks > 0) {
                this._hopCooldownTicks--;
                return;
            }

            this._dispatchHop(this._hopIndex);
            return;
        }

        if (this._state === EW_STATE.AIMING_HOP) {
            if (this._aimDeadlineMs > 0 && Date.now() >= this._aimDeadlineMs) {
                this._retryOrFail('hop_' + (this._hopIndex + 1) + '_aim_timeout');
            }
            return;
        }

        if (this._state === EW_STATE.AWAITING_TELEPORT) {
            const hopNode = this._path[this._hopIndex];
            const arrived = isAtEtherwarpLanding(hopNode);
            const serverAcked = this._lastTeleportSeq > this._hopSentTeleportSeq;

            if (arrived || (serverAcked && this._isNearNode(hopNode, 1.8))) {
                this._strayTicks = 0;
                if (this._hopIndex >= this._path.length - 1) {
                    this._finishRun(true, 'arrived');
                    return;
                }
                const pid = BaseProfile.getPresetId();
                const isRelaxed = pid === 'lax' || pid === 'stealth';
                // Minimum 2-4 ticks between hops normally; 10-12 ticks on relaxed (Lax/Stealth) profiles
                this._hopCooldownTicks = isRelaxed ? 10 + Math.floor(Math.random() * 3) : 2 + Math.floor(Math.random() * 3);
                this._hopIndex++;
                this._sneakTicksWaited = 0;
                this._state = EW_STATE.PREPARING;
                return;
            }

            // Moved, but not to where it was aimed: plan again from here at once. (SUPER mode has several hops in flight.)
            this._strayTicks = serverAcked && !this._run.superFast ? (this._strayTicks || 0) + 1 : 0;
            if (this._strayTicks > 3) {
                this._strayTicks = 0;
                this._retryOrFail('hop_' + (this._hopIndex + 1) + '_landed_elsewhere');
                return;
            }

            if (Date.now() >= this._hopDeadlineMs) {
                this._retryOrFail('hop_' + (this._hopIndex + 1) + '_teleport_timeout');
            }
        }
    }

    _isNearNode(node, maxDist) {
        if (!node) return false;
        return Math.hypot(Number(Player.getX()) - (node.x + 0.5), Number(Player.getZ()) - (node.z + 0.5)) <= maxDist;
    }

    _dispatchHop(index) {
        if (!this._run) return;
        const mana = getCurrentMana();
        if (mana !== null && mana < MINIMUM_MANA) {
            if ((this._manaWaits || 0) < 3) {
                this._manaWaits = (this._manaWaits || 0) + 1;
                this._hopCooldownTicks = 18;
                this._state = EW_STATE.PREPARING;
                v6Log('FastEtherwarp', 'mana=' + Math.round(mana) + ' < ' + MINIMUM_MANA + ' — pausing 0.9s for regen (' + this._manaWaits + '/3)');
                return;
            }
            this._finishRun(false, 'not_enough_mana');
            return;
        }

        const angles = this._angles[index];
        if (!angles || !Number.isFinite(angles.yaw) || !Number.isFinite(angles.pitch)) {
            this._finishRun(false, 'invalid_hop_angles');
            return;
        }

        if (this._run.superFast) {
            this._superHop(index, angles);
            return;
        }

        const runId = this._run.id;
        this._state = EW_STATE.AIMING_HOP;
        this._aimDeadlineMs = Date.now() + 2500;
        const pid = BaseProfile.getPresetId();
        const isRelaxed = pid === 'lax' || pid === 'stealth';

        RotationController.lookAtAngles(this._rotToken, angles.yaw, angles.pitch, {
            instant: false,
            smooth: true,
            speed: isRelaxed
                ? Math.max(680, BaseProfile.getRotationSpeed() * 1.9)
                : Math.max(950, BaseProfile.getRotationSpeed() * 2.1),
            responsiveness: isRelaxed ? 12.0 : 16.0,
            damping: isRelaxed ? 26.0 : 28.0,
            deadzone: 0,
            precision: 0.25,
            onComplete: () => {
                if (!this._run || this._run.id !== runId || this._state !== EW_STATE.AIMING_HOP) return;
                if (!isWorldReady() || Player.getHeldItemIndex() !== this._run.slot || !Player.isSneaking()) {
                    this._state = EW_STATE.PREPARING;
                    return;
                }

                // Finalize exact GCD-quantized angle on the etherwarp target and trigger use-item cleanly
                RotationController.applyDirectAngles(this._rotToken, angles.yaw, angles.pitch);
                this._hopSentTeleportSeq = this._lastTeleportSeq;
                const player = getRawPlayer();
                const yaw = player ? Number(player.getYRot()) : angles.yaw;
                const pitch = player ? Number(player.getXRot()) : angles.pitch;
                sendUseItemPacket(yaw, pitch);
                v6Log('FastEtherwarp', 'click hop=' + (index + 1) + '/' + this._path.length + ' yaw=' + yaw.toFixed(1) + ' pitch=' + pitch.toFixed(1) + ' ' + whereAmI());

                // A hop lands about one round trip after the click; without a ping reading, allow for a slow one.
                const pingMs = getPing();
                this._hopDeadlineMs = Date.now() + (pingMs > 0 ? Math.max(800, pingMs * 2 + 500) : 1500);
                this._state = EW_STATE.AWAITING_TELEPORT;
            },
        });
    }

    // Like V5: snap, click, and fire the next hop next tick; only the last landing is confirmed.
    _superHop(index, angles) {
        RotationController.applyDirectAngles(this._rotToken, angles.yaw, angles.pitch);
        this._hopSentTeleportSeq = this._lastTeleportSeq;
        const player = getRawPlayer();
        sendUseItemPacket(player ? Number(player.getYRot()) : angles.yaw, player ? Number(player.getXRot()) : angles.pitch);
        v6Log('FastEtherwarp', 'super click hop=' + (index + 1) + '/' + this._path.length);
        if (index < this._path.length - 1) {
            this._hopIndex++;
            return;
        }
        // Every hop before this one still has to land, so allow one round trip on top of the usual wait.
        this._hopDeadlineMs = Date.now() + Math.max(1500, (getPing() || 0) * 2 + 1000);
        this._state = EW_STATE.AWAITING_TELEPORT;
    }

    _onRender3D() {
        if (!this._run || !this._run.render || this._renderGeometry.length === 0) return;

        const centers = [];
        for (let i = 0; i < this._renderGeometry.length; i++) {
            const g = this._renderGeometry[i];
            centers.push(g.center);
            if (g.boxes.length > 0) Render3D.drawBoxes(g.boxes, g.color, 3, false);
            else Render3D.drawStyledBox(g.position, g.color, g.color, 3, false);
        }
        if (centers.length > 1) {
            Render3D.drawLines(centers, PATH_COLORS.pending, 3, false);
        }
    }
}

export const FastEtherwarpService = new FastEtherwarpServiceImpl();
