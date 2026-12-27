// V6 SwiftService: single-owner, monotonic searchId-tagged wrapper over native PathManager.
// Prevents concurrent callers from cancelling, clearing, or consuming each other's searches.

import { JavaArray, JavaInteger, MCBlockPos, getRawPlayer, getRawWorld, isWorldReady } from '../core/Compat';
import { scheduleMain } from '../core/Concurrency';
import { createLeaseManager } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';
import { AIR, HAZARD, SOLID, createRouteSearch } from '../modules/mining/ShaftPath';

const intArrayClass = JavaArray.newInstance(JavaInteger.TYPE, 0).getClass();

function readPointTriples(values) {
    if (!values || typeof values.length !== 'number') return [];
    const points = [];
    for (let i = 0; i + 2 < values.length; i += 3) {
        points.push({
            x: Number(values[i]),
            y: Number(values[i + 1]),
            z: Number(values[i + 2]),
        });
    }
    return points;
}

function readAnglePairs(values) {
    if (!values || typeof values.length !== 'number') return [];
    const angles = [];
    for (let i = 0; i + 1 < values.length; i += 2) {
        angles.push({
            yaw: Number(values[i]),
            pitch: Number(values[i + 1]),
        });
    }
    return angles;
}

function readIntArraySafely(getter) {
    try {
        const arr = getter();
        if (!arr || typeof arr.length !== 'number') return [];
        const out = [];
        for (let i = 0; i < arr.length; i++) {
            const n = Number(arr[i]);
            out.push(Number.isFinite(n) ? n : 0);
        }
        return out;
    } catch (error) {
        return [];
    }
}

function readStringSafely(getter) {
    try {
        const value = getter();
        return typeof value === 'string' ? value : value ? String(value) : '';
    } catch (error) {
        return '';
    }
}

function toIntTriple(point, isFly) {
    if (!point) return null;
    const rawX = Array.isArray(point) ? Number(point[0]) : Number(point.x);
    const rawY = Array.isArray(point) ? Number(point[1]) : Number(point.y);
    const rawZ = Array.isArray(point) ? Number(point[2]) : Number(point.z);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawZ)) return null;
    return [Math.floor(rawX), isFly ? Math.floor(rawY) : Math.floor(rawY) + 1, Math.floor(rawZ)];
}

function toJavaPointArray(points, isFly) {
    if (!Array.isArray(points) || points.length === 0) return null;
    const javaArray = JavaArray.newInstance(intArrayClass, points.length);
    for (let i = 0; i < points.length; i++) {
        const parsed = toIntTriple(points[i], isFly);
        if (!parsed) return null;
        const triple = JavaArray.newInstance(JavaInteger.TYPE, 3);
        triple[0] = parsed[0];
        triple[1] = parsed[1];
        triple[2] = parsed[2];
        javaArray[i] = triple;
    }
    return javaArray;
}

// How high we can jump and how far we will drop, in blocks, from the Jump Boost effect.
let jumpCache = null;
let jumpCacheUntil = 0;
export function getJumpLimits() {
    // Asked several times a tick while walking; the effect hardly ever changes.
    if (Date.now() < jumpCacheUntil) return jumpCache;
    jumpCacheUntil = Date.now() + 1000;
    let level = 0;
    try {
        const player = getRawPlayer();
        for (const it = player.getActiveEffects().iterator(); it.hasNext(); ) {
            const effect = it.next();
            if (String(effect.getDescriptionId()).includes('jump_boost')) level = Number(effect.getAmplifier()) + 1;
        }
    } catch (error) {}
    // Absurd levels are the "cannot jump" trick, not a boost.
    if (!(level > 0 && level <= 10)) level = 0;
    // Jump apex in blocks: 1.25, 1.8, 2.5, 3.3, 4.2 for levels 0-4.
    jumpCache = { level, up: [1, 1, 2, 3, 4][Math.min(level, 4)], drop: 3 + level };
    return jumpCache;
}

function routeCellAt(x, y, z) {
    const world = getRawWorld();
    const pos = new MCBlockPos(x, y, z);
    const state = world.getBlockState(pos);
    if (!state.getCollisionShape(world, pos).isEmpty()) return SOLID;
    // Turning a state into text is slow, so only do it for fluids.
    return !state.getFluidState().isEmpty() && String(state).includes('lava') ? HAZARD : AIR;
}

// shortcut: farther goals skip Jump Boost planning, raise these if it should plan longer climbs.
const BOOSTED_MAX_NODES = 2500;
const BOOSTED_MAX_DISTANCE = 32;
const BOOSTED_MS_PER_TICK = 6;
const BOOSTED_WAIT_MS = 400; // the native search runs alongside, and nobody wants to stand around for longer than this

// The native search only knows one-block jumps, so with Jump Boost we plan the walk ourselves.
function createBoostedSearch(start, ends, limits) {
    return createRouteSearch({
        start,
        target: ends[0],
        isGoal: (x, y, z) => ends.some((e) => e[0] === x && e[2] === z && Math.abs(e[1] - y) <= 1),
        cellAt: routeCellAt,
        canMine: false,
        maxJump: limits.up,
        maxDrop: limits.drop,
        maxNodes: BOOSTED_MAX_NODES,
    });
}

class SwiftServiceImpl {
    constructor() {
        this._searchId = 0;
        this._activeSearchId = 0;
        this._cachedResult = null;
        this._cachedSearchId = 0;

        this._lease = createLeaseManager('swift', (event) => {
            if (event !== 'acquired') {
                this._cancelNative();
            }
        });

        this._resources = createResourceTracker('SwiftService');
        this._resources.on('worldUnload', () => this._handleUnload());
        this._resources.onCleanup(() => this._handleUnload());
        this._resources.activate();
    }

    acquire(ownerId, priority, onPreempted) {
        return this._lease.acquire(ownerId, priority, onPreempted);
    }

    release(token) {
        return this._lease.release(token);
    }

    isOwner(token) {
        return this._lease.isOwner(token);
    }

    getOwner() {
        return this._lease.getOwner();
    }

    _cancelNative() {
        this._boosted = null;
        this._activeSearchId = 0;
        this._cachedResult = null;
        this._cachedSearchId = 0;
        try {
            PathManager.cancelSearch();
            PathManager.clear();
        } catch (error) {}
    }

    _handleUnload() {
        this._cancelNative();
        this._lease.forceReleaseAll('worldUnload');
    }

    startPathSearch(token, startPoints, endPoints, options) {
        if (!this._lease.isOwner(token) || !isWorldReady()) return 0;
        const opts = options || {};
        const isFly = opts.fly === true;
        const computeLimit = Number.isFinite(opts.maxCompute) && opts.maxCompute > 0 ? Math.floor(opts.maxCompute) : 900000;
        const seed = Number.isFinite(opts.variantSeed) ? Math.floor(opts.variantSeed) : 0;

        const startArray = toJavaPointArray(startPoints, isFly);
        const endArray = toJavaPointArray(endPoints, isFly);
        if (!startArray || !endArray) return 0;

        this._cachedResult = null;
        this._cachedSearchId = 0;
        this._boosted = null;

        const startNative = () => {
            PathManager.setSearchVariantSeed(seed);
            return isFly
                ? PathManager.findFlyPath(startArray, endArray, computeLimit)
                : PathManager.findPath(startArray, endArray, computeLimit);
        };

        try {
            PathManager.cancelSearch();
            // A retry (seed > 0) goes native, which knows about the spots to avoid.
            const limits = getJumpLimits();
            const from = toIntTriple(startPoints[0], false);
            const ends = endPoints.map((p) => toIntTriple(p, false));
            const near = Math.hypot(ends[0][0] - from[0], ends[0][2] - from[2]) <= BOOSTED_MAX_DISTANCE;
            if (!isFly && seed === 0 && limits.level > 0 && near) {
                startNative();
                this._boosted = { search: createBoostedSearch(from, ends, limits), until: Date.now() + BOOSTED_WAIT_MS };
                this._activeSearchId = ++this._searchId;
                return this._activeSearchId;
            }
            // Out of a hole the native search sees no way out of: as far as our own jumps get us.
            if (opts.escape === true) {
                this._boosted = { search: createBoostedSearch(from, ends, limits), until: Date.now() + 2500, escape: true };
                this._activeSearchId = ++this._searchId;
                return this._activeSearchId;
            }
            if (!startNative()) return 0;
            this._searchId++;
            this._activeSearchId = this._searchId;
            return this._activeSearchId;
        } catch (error) {
            console.error('[V6 SwiftService Search Error]: ' + error);
            return 0;
        }
    }

    startEtherwarpSearch(token, goal, searchOpts, eyeHeight, onComplete) {
        if (!this._lease.isOwner(token) || !isWorldReady() || !goal) return 0;
        const gx = Math.floor(Number(goal.x));
        const gy = Math.floor(Number(goal.y));
        const gz = Math.floor(Number(goal.z));
        if (!Number.isFinite(gx) || !Number.isFinite(gy) || !Number.isFinite(gz)) return 0;

        const opts = searchOpts || {};
        this._cachedResult = null;
        this._cachedSearchId = 0;
        this._boosted = null;

        const searchId = ++this._searchId;
        this._activeSearchId = searchId;

        try {
            PathManager.cancelSearch();
            const started = PathManager.findEtherwarpPath(
                gx,
                gy,
                gz,
                opts.maxIterations || 100000,
                opts.threadCount || 0,
                opts.yawStep || 3.0,
                opts.pitchStep || 2.0,
                opts.newNodeCost || 100.0,
                opts.heuristicWeight || 1.0,
                opts.rayLength || 61.0,
                opts.rewireEpsilon || 1e-9,
                Number.isFinite(eyeHeight) ? eyeHeight : Number(PathManager.getCurrentEtherwarpEyeHeight()),
                () => {
                    // Marshal native completion callback onto main thread and verify searchId
                    scheduleMain(() => {
                        if (!this._lease.isOwner(token) || this._activeSearchId !== searchId) return;
                        if (typeof onComplete === 'function') onComplete(searchId);
                    }, 0);
                }
            );
            if (!started) {
                this._activeSearchId = 0;
                return 0;
            }
            return searchId;
        } catch (error) {
            this._activeSearchId = 0;
            console.error('[V6 SwiftService Etherwarp Error]: ' + error);
            return 0;
        }
    }

    isSearching(token, searchId) {
        if (!this._lease.isOwner(token)) return false;
        if (searchId !== undefined && searchId !== this._activeSearchId) return false;
        try {
            if (this._boosted) {
                const until = Date.now() + BOOSTED_MS_PER_TICK;
                let found = null;
                while (!found && Date.now() < until) found = this._boosted.search.step(25);
                const late = Date.now() > this._boosted.until;
                if (!found && !late) return true;
                const escape = this._boosted.escape;
                this._boosted = null;
                // Too far or unreachable for our search: the native one has it.
                if (!found || found.path.length === 0 || (found.partial && !(escape && found.path.length >= 4))) return escape ? false : !!PathManager.isSearching();
                PathManager.cancelSearch();
                // Path nodes are floor blocks; the route search works in feet blocks.
                const path = found.path.map((n) => ({ x: n.x, y: n.y - 1, z: n.z }));
                this._cachedResult = { searchId: this._activeSearchId, path, keynodes: path, timeMs: 0, nodesExplored: 0, selectedStartIndex: 0, pathFlags: [], keynodeFlags: [], pathSignature: '' };
                this._cachedSearchId = this._activeSearchId;
                return false;
            }
            return !!PathManager.isSearching();
        } catch (error) {
            return false;
        }
    }

    getPathResult(token, searchId) {
        if (!this._lease.isOwner(token) || searchId !== this._activeSearchId) return null;
        try {
            if (this._cachedResult && this._cachedSearchId === searchId) return this._cachedResult;
            if (!PathManager.hasPath()) return null;

            const pathArr = PathManager.getPathArray();
            const keyArr = PathManager.getKeyNodesArray();
            if (!pathArr || !keyArr) return null;

            const result = {
                searchId,
                path: readPointTriples(pathArr),
                keynodes: readPointTriples(keyArr),
                timeMs: Number(PathManager.getLastTimeMs() || 0),
                nodesExplored: Number(PathManager.getNodesExplored() || 0),
                selectedStartIndex: typeof PathManager.getSelectedStartIndex() === 'number' ? PathManager.getSelectedStartIndex() : -1,
                pathFlags: readIntArraySafely(() => PathManager.getPathFlagsArray()),
                keynodeFlags: readIntArraySafely(() => PathManager.getKeyNodeFlagsArray()),
                pathSignature: readStringSafely(() => PathManager.getPathSignature()),
            };
            this._cachedResult = result;
            this._cachedSearchId = searchId;
            return result;
        } catch (error) {
            return null;
        }
    }

    getEtherwarpResult(token, searchId) {
        if (!this._lease.isOwner(token) || searchId !== this._activeSearchId) return null;
        try {
            if (!PathManager.hasEtherwarpPath()) return null;
            return {
                searchId,
                path: readPointTriples(PathManager.getEtherwarpPathArray()),
                angles: readAnglePairs(PathManager.getEtherwarpAnglesArray()),
                timeMs: Number(PathManager.getEtherwarpLastTimeMs() || 0),
            };
        } catch (error) {
            return null;
        }
    }

    getLastError() {
        try {
            return String(PathManager.getLastError() || '');
        } catch (error) {
            return '';
        }
    }

    addTransientAvoidPoint(token, x, y, z, radius, penalty, ttlSearches) {
        if (!this._lease.isOwner(token)) return false;
        const px = Number(x);
        const py = Number(y);
        const pz = Number(z);
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return false;
        try {
            PathManager.addTransientAvoidPoint(
                Math.floor(px),
                Math.floor(py),
                Math.floor(pz),
                Math.max(1, Math.floor(Number.isFinite(radius) ? radius : 2)),
                Number.isFinite(penalty) ? penalty : 36,
                Math.max(1, Math.floor(Number.isFinite(ttlSearches) ? ttlSearches : 2))
            );
            return true;
        } catch (error) {
            return false;
        }
    }

    clearTransientAvoidPoints(token) {
        if (!this._lease.isOwner(token)) return false;
        try {
            PathManager.clearTransientAvoidPoints();
            return true;
        } catch (error) {
            return false;
        }
    }

    cancel(token, searchId) {
        if (!this._lease.isOwner(token)) return false;
        if (searchId !== undefined && this._activeSearchId !== 0 && searchId !== this._activeSearchId) return false;
        this._cancelNative();
        return true;
    }
}

export const SwiftService = new SwiftServiceImpl();
