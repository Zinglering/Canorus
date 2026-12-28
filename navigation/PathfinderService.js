// V6 PathfinderService: single-owner walking & flying navigator built on SwiftService,
// MovementController, RotationController, and PathSpline.
// Guarantees callback-after-reset ordering, bounded search/stuck timeouts, tick-only lookahead,
// single movement-key emission per tick, postRenderWorld drawing, and worldUnload teardown.

import { ParkourService } from './ParkourService';
import { BaseProfile } from '../config/BaseProfile';
import {
    MCBlockPos,
    MCVec3,
    getItemDisplayName,
    getRawPlayer,
    getRawWorld,
    isAirBlock,
    isPlayerOnGround,
    isWorldReady,
    sendUseItemPacket
} from '../core/Compat';
import { V6Promise } from '../core/Concurrency';
import { v6Log } from '../core/Lifecycle';
import { HotbarController, MovementController, RotationController, createLeaseManager, normalizeAngle } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';
import { WorldInfo } from '../services/WorldInfo';
import { createGaze, createKeyPicker, wrapDeg } from './HumanSteer';
import { createLookPoints, drawFloatingSpline, drawLookPoints, generateSpline } from './PathSpline';
import { snag } from './SnagWatch';
import { SwiftService, getJumpLimits } from './SwiftService';

const DEFAULT_PRIORITY = 30;
const SEARCH_TIMEOUT_MS = 20000;
const STUCK_TIMEOUT_MS = 2500;
const AOTE_MIN_GOAL_DIST = 22; // closer to the goal than this, just walk
const STUCK_MIN_PROGRESS = 0.35;
const NODE_REACH_RADIUS = 1.25;
const GOAL_REACH_RADIUS = 1.35;
const LOOKAHEAD_DISTANCE = 5.5;
const PREEMPTIVE_JUMP_DISTANCE = 1.35;
const STEER_LOOKAHEAD_DISTANCE = 1.35;
const NEAREST_NODE_WINDOW = 16;
const MAX_CHUNK_STEPS = 14;
const yawTo = (dx, dz) => -Math.atan2(dx, dz) * (180 / Math.PI);
// Persistent Dwarven Mines no-path bounding boxes (e.g. Goblin Burrows trap pit)
const STATIC_AVOID_BOXES = [
    { minX: -141, maxX: -135, minY: 144, maxY: 146, minZ: 136, maxZ: 141 },
];
const CHUNK_TRY_TIERS = [
    { scale: 1.0, angle: 0 },
    { scale: 0.72, angle: 0 },
    { scale: 0.72, angle: 0.42 },
    { scale: 0.72, angle: -0.42 },
    { scale: 0.46, angle: 0 },
    { scale: 0.46, angle: 0.55 },
    { scale: 0.46, angle: -0.55 },
];

const PF_STATE = {
    IDLE: 'IDLE',
    SEARCHING: 'SEARCHING',
    WALKING: 'WALKING',
    FLYING: 'FLYING',
};

// Hypixel disables AOTE/AOTV teleports inside Glacite Mineshafts, and in the tunnels they only throw us off the path: everything is walked there.
function isTeleportBlocked() {
    return /mineshaft|glacite|base camp|fossil/.test((String(WorldInfo.getArea() || '') + ' ' + String(WorldInfo.getSubArea() || '')).toLowerCase());
}

function findAoteHotbarSlot() {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
    for (let slot = 0; slot < 8; slot++) {
        const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
        if (name.includes('aspect of the end') || name.includes('aspect of the void')) return slot;
    }
    return -1;
}

// Verifies a clear 2-block-tall air corridor along the player's ACTUAL camera look ray (curYaw, curPitch),
// and confirms the landing zone stays near the planned path with solid ground underneath.
function isAoteLookRayClear(px, py, pz, yawDeg, pitchDeg, blinkDist, targetNode) {
    const dist = Math.max(6.0, Math.min(12.0, Number(blinkDist) || 8.0));
    const yawRad = (yawDeg * Math.PI) / 180;
    const pitchRad = (pitchDeg * Math.PI) / 180;
    const cosP = Math.cos(pitchRad);
    const dirX = -Math.sin(yawRad) * cosP;
    const dirY = -Math.sin(pitchRad);
    const dirZ = Math.cos(yawRad) * cosP;

    const startY = py + 1.1;
    const steps = Math.ceil(dist * 2.5);
    for (let s = 1; s <= steps; s++) {
        const d = (dist * s) / steps;
        const vx = Math.floor(px + dirX * d);
        const vy = Math.floor(startY + dirY * d);
        const vz = Math.floor(pz + dirZ * d);
        if (!isBlockWalkable(vx, vy, vz) || !isBlockWalkable(vx, vy + 1, vz)) return false;
    }

    const landX = px + dirX * dist;
    const landY = py + dirY * dist;
    const landZ = pz + dirZ * dist;
    if (hasDropBelow(landX, landY + 0.5, landZ, 4)) return false;
    if (targetNode) {
        const offPath = Math.hypot(landX - (targetNode.x + 0.5), landZ - (targetNode.z + 0.5));
        if (offPath > 3.2) return false;
    }
    return true;
}

function normalizeGoal(point) {
    if (!point) return null;
    const x = Array.isArray(point) ? Number(point[0]) : Number(point.x);
    const y = Array.isArray(point) ? Number(point[1]) : Number(point.y);
    const z = Array.isArray(point) ? Number(point[2]) : Number(point.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return { x, y, z };
}

function normalizeGoalList(goals) {
    if (!goals) return [];
    const list = Array.isArray(goals) && (Array.isArray(goals[0]) || (goals[0] && typeof goals[0] === 'object')) ? goals : [goals];
    const out = [];
    for (let i = 0; i < list.length; i++) {
        const g = normalizeGoal(list[i]);
        if (g) out.push(g);
    }
    return out;
}

function isBlockWalkable(x, y, z) {
    const world = getRawWorld();
    if (!world) return false;
    try {
        const pos = new MCBlockPos(x, y, z);
        const state = world.getBlockState(pos);
        if (!state) return false;
        return isAirBlock(state) || state.getCollisionShape(world, pos).isEmpty();
    } catch (error) {
        return false;
    }
}

// People walk the middle of a lane; the grid search hugs its sides. Moves flat-ground nodes toward the middle.
// shortcut: measures across one grid axis only, so diagonal tunnels are centred roughly.
function centerPath(path, keynodes) {
    if (!path || path.length < 6) return { path, keynodes };
    const canStand = (x, y, z) => !isBlockWalkable(x, y, z) && isBlockWalkable(x, y + 1, z) && isBlockWalkable(x, y + 2, z);
    const moved = new Map();
    const centred = path.map((n, i) => {
        // Both ends stay put: the start is where we are and the end is the goal.
        if (i < 2 || i >= path.length - 3) return n;
        const a = path[i - 2];
        const b = path[i + 2];
        if (a.y !== n.y || b.y !== n.y) return n;
        const sx = Math.abs(b.x - a.x) >= Math.abs(b.z - a.z) ? 0 : 1;
        const sz = 1 - sx;
        const room = (dir) => {
            let k = 0;
            while (k < 5 && canStand(n.x + sx * dir * (k + 1), n.y, n.z + sz * dir * (k + 1))) k++;
            return k;
        };
        const shift = Math.trunc((room(1) - room(-1)) / 2);
        if (!shift) return n;
        const c = { x: n.x + sx * shift, y: n.y, z: n.z + sz * shift };
        moved.set(n.x + ',' + n.y + ',' + n.z, c);
        return c;
    });
    return { path: centred, keynodes: (keynodes || []).map((k) => moved.get(k.x + ',' + k.y + ',' + k.z) || k) };
}

// True if a player could walk dead straight from a to b on one level: floor under and 2 air above the whole way,
// with a little extra width so the line keeps off walls and ledges instead of scraping them.
export function isStraightWalkClear(ax, az, bx, bz, feetY) {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.25));
    const seen = new Set();
    for (let i = 0; i <= steps; i++) {
        const x = ax + ((bx - ax) * i) / steps;
        const z = az + ((bz - az) * i) / steps;
        for (let c = 0; c < 4; c++) {
            const cx = Math.floor(x + (c & 1 ? 0.45 : -0.45));
            const cz = Math.floor(z + (c & 2 ? 0.45 : -0.45));
            const key = cx + ',' + cz;
            if (seen.has(key)) continue;
            seen.add(key);
            if (isBlockWalkable(cx, feetY - 1, cz) || !isBlockWalkable(cx, feetY, cz) || !isBlockWalkable(cx, feetY + 1, cz)) {
                return false;
            }
        }
    }
    return true;
}

// A known path from where we are: straight to the furthest part of it in the clear, so nobody walks back to its start.
function joinPath(path) {
    const px = Number(Player.getX());
    const pz = Number(Player.getZ());
    for (let i = Math.min(path.length - 2, 14); i > 0; i--) {
        const n = path[i];
        if (!isStraightWalkClear(px, pz, n.x + 0.5, n.z + 0.5, n.y + 1)) continue;
        // The line there as floor blocks, from a few steps ahead: mid-air we drift to the first one instead of hanging here.
        const far = Math.hypot(n.x + 0.5 - px, n.z + 0.5 - pz);
        const line = [];
        for (let d = 4; d < far; d++) line.push({ x: Math.floor(px + ((n.x + 0.5 - px) * d) / far), y: n.y, z: Math.floor(pz + ((n.z + 0.5 - pz) * d) / far) });
        return line.concat(path.slice(i));
    }
    return path;
}

function getBlockRegName(x, y, z) {
    try {
        const block = World.getBlockAt(Math.floor(x), Math.floor(y), Math.floor(z));
        const bType = block ? block.type : null;
        return String(bType && typeof bType.getRegistryName === 'function' ? bType.getRegistryName() : '').toLowerCase();
    } catch (error) {
        return '';
    }
}

function isSlabOrPartialFloor(x, y, z) {
    const name = getBlockRegName(x, y, z);
    return name.includes('slab') || name.includes('stair') || name.includes('trapdoor') || name.includes('snow');
}

// Returns true if there is an open drop of at least minDrop blocks directly below feet coordinate (x, feetY, z)
function hasDropBelow(x, feetY, z, minDrop) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const startY = Math.floor(feetY) - 1;
    const depth = Math.max(2, minDrop || 3);
    for (let d = 0; d < depth; d++) {
        if (!isBlockWalkable(bx, startY - d, bz)) return false;
    }
    return true;
}

// Escalating keys to get off whatever we're snagged on: attempt 1, 2, 3... each tries something different.
// Never presses toward a wall or a drop.
export function unstickKeys(attempt, yawDeg, px, py, pz) {
    const rad = (yawDeg * Math.PI) / 180;
    const open = (dx, dz) => {
        const x = px + dx * 0.8;
        const z = pz + dz * 0.8;
        // Head height is enough to check the side: a low ledge there is what the jump is for.
        return isBlockWalkable(Math.floor(x), Math.floor(py + 1.2), Math.floor(z)) && !hasDropBelow(x, py, z, 3);
    };
    const left = open(Math.cos(rad), Math.sin(rad));
    const right = open(-Math.cos(rad), -Math.sin(rad));
    const back = open(Math.sin(rad), -Math.cos(rad));
    const step = (attempt - 1) % 4;
    let goLeft = step === 0 || step === 2;
    if (goLeft && !left) goLeft = false;
    else if (!goLeft && !right) goLeft = true;
    return {
        w: step === 0,
        s: step >= 2 && back,
        a: goLeft && left,
        d: !goLeft && right,
        space: step !== 2,
        shift: false,
        sprint: false,
    };
}

// Swift/PathManager expects the solid support block Y for walk paths (toIntPoint adds +1 for feet air).
// Accepts either feet coordinates (air at y, solid at y-1) or support-block coordinates (solid at y, air at y+1),
// and handles bottom slabs cleanly without scanning down into hollow caverns beneath slab floors.
function resolveWalkSupportPoint(x, y, z) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const floorY = Math.floor(y);
    const fracY = y - floorY;

    // Standing directly on a bottom slab / stair / partial block (e.g. y = 148.5 on slab at 148)
    if (fracY >= 0.2 && fracY <= 0.85 && !isBlockWalkable(bx, floorY, bz) && isBlockWalkable(bx, floorY + 1, bz)) {
        return [bx, floorY, bz];
    }

    let by = Math.round(y);
    // If caller passed a solid block with walkable air directly above it, it's already a support block
    if (!isBlockWalkable(bx, by, bz) && isBlockWalkable(bx, by + 1, bz)) {
        return [bx, by, bz];
    }

    // Otherwise scan down from feet air to find the first solid block below
    for (let i = 0; i < 6; i++) {
        if (isBlockWalkable(bx, by, bz) && !isBlockWalkable(bx, by - 1, bz)) {
            return [bx, by - 1, bz];
        }
        by--;
    }
    return [bx, Math.round(y) - 1, bz];
}

// Resolves a caller-supplied goal coordinate to a support-block Y without corrupting unloaded chunks.
// If the chunk is loaded and (bx, by, bz) is air with solid directly below, steps down 1 (feet-Y -> support-Y).
// Otherwise preserves [bx, by, bz] as-is (V5/CommissionData waypoints already store support-block Y).
function resolveWalkGoalPoint(x, y, z) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (isBlockWalkable(bx, by, bz) && !isBlockWalkable(bx, by - 1, bz)) {
        return [bx, by - 1, bz];
    }
    return [bx, by, bz];
}

function resolveFlyPoint(x, y, z, verticalSearch) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const maxOffset = Number.isFinite(verticalSearch) ? verticalSearch : 4;
    try {
        if (PathManager.isFlyPositionClear(bx, by, bz)) return [bx, by, bz];
        for (let offset = 1; offset <= maxOffset; offset++) {
            if (PathManager.isFlyPositionClear(bx, by + offset, bz)) return [bx, by + offset, bz];
            if (PathManager.isFlyPositionClear(bx, by - offset, bz)) return [bx, by - offset, bz];
        }
    } catch (error) {}
    return [bx, by, bz];
}

// Returns the actual world top Y of a support block's collision shape (e.g. y+0.5 for bottom slab, y+1.0 for full/top slab).
function getBlockSurfaceTopY(x, y, z) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const world = getRawWorld();
    if (!world) return by + 1.0;
    try {
        const pos = new MCBlockPos(bx, by, bz);
        const state = world.getBlockState(pos);
        if (!state || isAirBlock(state)) return by;
        const shape = state.getCollisionShape(world, pos);
        if (!shape || shape.isEmpty()) return by;
        if (typeof shape.bounds === 'function') {
            const box = shape.bounds();
            if (box && Number.isFinite(Number(box.maxY))) {
                return by + Number(box.maxY);
            }
        }
        const name = getBlockRegName(bx, by, bz);
        const stStr = String(state);
        if (name.includes('slab') && stStr.includes('type=bottom')) return by + 0.5;
        if (name.includes('carpet')) return by + 0.0625;
        return by + 1.0;
    } catch (error) {
        return by + 1.0;
    }
}

function hasJumpHeadroom(px, py, pz) {
    const world = getRawWorld();
    if (!world) return true;
    try {
        const bx = Math.floor(Number.isFinite(px) ? px : Number(Player.getX()));
        const curY = Number.isFinite(py) ? py : Number(Player.getY());
        const bz = Math.floor(Number.isFinite(pz) ? pz : Number(Player.getZ()));
        // Check ceiling at actual head-jump clearance (handles standing on 0.5-height bottom slabs cleanly)
        const headClearY = Math.floor(curY + 2.05);
        return isBlockWalkable(bx, headClearY, bz);
    } catch (error) {
        return true;
    }
}

// Returns true ONLY if Minecraft's 0.6-block step-up lets the player walk onto (x, y, z) without jumping.
// Handles bottom slabs vs higher slabs, snow layers, and directional stairs (rejects upside-down & back/side stairs).
function canAutoStepBlock(px, py, pz, x, y, z) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    try {
        const topY = getBlockSurfaceTopY(bx, by, bz);
        const deltaY = topY - py;
        // Any step-up <= 0.6 blocks (bottom slab from full block, low snow, carpet, full block from bottom slab) auto-steps!
        if (deltaY <= 0.6) return true;
        // Some gear and places raise that past a full block, but a wall is still a wall.
        if (deltaY <= (Number(getRawPlayer()?.maxUpStep?.()) || 0)) return isBlockWalkable(bx, by + 1, bz) && isBlockWalkable(bx, by + 2, bz);
        // Any step-up > 1.05 blocks cannot be auto-stepped (even on stairs)
        if (deltaY > 1.05) return false;

        const name = getBlockRegName(bx, by, bz);
        if (!name || !name.includes('stair')) return false;

        const world = getRawWorld();
        if (!world) return false;
        const state = world.getBlockState(new MCBlockPos(bx, by, bz));
        if (!state) return false;
        const stStr = String(state).toLowerCase();
        // Upside-down stairs have a flat 1-block top wall — must jump!
        if (stStr.includes('half=top')) return false;

        const facingMatch = stStr.match(/facing=(\w+)/);
        if (!facingMatch) return false;
        const facingDir = facingMatch[1];
        const dx = bx + 0.5 - px;
        const dz = bz + 0.5 - pz;
        const approach = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'west' : 'east') : dz > 0 ? 'north' : 'south';
        const walkableApproach = { north: 'south', south: 'north', east: 'west', west: 'east' }[facingDir];
        return approach === walkableApproach;
    } catch (error) {
        return false;
    }
}

function isPlayerInFluid() {
    try {
        const mp = Player.asPlayerMP();
        if (mp && (mp.isInWater() || mp.isInLava())) return true;
    } catch (error) {}
    return false;
}

function getClosestFinalGoal(px, py, pz, goals) {
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < goals.length; i++) {
        const g = goals[i];
        const d = Math.hypot(g.x - px, g.y - py, g.z - pz);
        if (d < bestDist) {
            bestDist = d;
            best = g;
        }
    }
    return best ? { goal: best, dist: bestDist } : null;
}

// Finds loaded, standable intermediate floor blocks closer along the direction to a distant/unloaded goal.
function findChunkedIntermediateGoals(px, py, pz, goals, baseStepDist, tier, isFly) {
    const pick = getClosestFinalGoal(px, py, pz, goals);
    if (!pick) return [];
    const target = pick.goal;
    const totalDist = pick.dist;
    const stepDist = Math.max(14, baseStepDist * tier.scale);
    if (totalDist <= stepDist * 0.75) return [];

    const dx = target.x - px;
    const dy = target.y - py;
    const dz = target.z - pz;
    const hDist = Math.hypot(dx, dz);
    if (hDist < 4) return [];

    const frac = Math.min(0.82, stepDist / totalDist);
    const cosA = Math.cos(tier.angle);
    const sinA = Math.sin(tier.angle);
    const rdx = dx * cosA - dz * sinA;
    const rdz = dx * sinA + dz * cosA;
    const ix = px + rdx * frac;
    const iy = py + dy * frac;
    const iz = pz + rdz * frac;

    if (isFly) {
        return [resolveFlyPoint(ix, iy, iz, 5)];
    }

    const cx = Math.floor(ix);
    const cy = Math.floor(iy);
    const cz = Math.floor(iz);
    const offsets = [0, -3, 3, -6, 6];
    const candidates = [];

    for (let oxIdx = 0; oxIdx < offsets.length; oxIdx++) {
        for (let ozIdx = 0; ozIdx < offsets.length; ozIdx++) {
            const bx = cx + offsets[oxIdx];
            const bz = cz + offsets[ozIdx];
            // Scan vertically for a solid support block with 2 walkable blocks above
            for (let yOff = 14; yOff >= -18; yOff--) {
                const by = cy + yOff;
                if (by < 1) continue;
                if (!isBlockWalkable(bx, by, bz) && isBlockWalkable(bx, by + 1, bz) && isBlockWalkable(bx, by + 2, bz)) {
                    const reg = getBlockRegName(bx, by, bz);
                    if (reg.includes('lava') || reg.includes('fire') || reg === 'minecraft:air') continue;
                    const distToTarget = Math.hypot(target.x - (bx + 0.5), target.y - (by + 1), target.z - (bz + 0.5));
                    // Only accept intermediate points that actually move closer to the real destination
                    if (distToTarget >= totalDist - 4) continue;
                    const distToAnchor = Math.hypot(bx + 0.5 - ix, by + 1 - iy, bz + 0.5 - iz);
                    candidates.push({ pt: [bx, by, bz], score: distToAnchor + distToTarget * 0.15 });
                    break;
                }
            }
        }
    }

    candidates.sort((a, b) => a.score - b.score);
    const out = [];
    for (let i = 0; i < Math.min(10, candidates.length); i++) {
        out.push(candidates[i].pt);
    }
    return out;
}

class PathfinderServiceImpl {
    constructor() {
        this._state = PF_STATE.IDLE;
        this._run = null;
        this._runToken = 0;

        this._swiftToken = null;
        this._moveToken = null;
        this._rotToken = null;
        this._hotbarToken = null;

        this._searchId = 0;
        this._searchStartedAt = 0;
        this._path = [];
        this._pendingAoteSlot = -1;
        this._aoteRestoreTick = 0;
        this._lastAoteBlinkAt = 0;
        this._spline = [];
        this._lookPoints = [];
        this._nodeIndex = 0;
        this._splineIndex = 0;
        this._gaze = createGaze();
        this._face = null;
        this._keys = createKeyPicker();
        this._pace = 0.2; // blocks a tick, lately
        this._paceAt = null;
        this._recalcCount = 0;
        this._slabRerouteCount = 0;
        this._backupTicks = 0;
        this._stuckCount = 0;
        this._resolvedGoals = [];
        this._progressPos = null;
        this._progressAtMs = 0;
        this._netTrail = [];
        this._isChunkedLeg = false;
        this._chunkStepsTaken = 0;
        this._chunkTryIndex = 0;
        this._chunkStallCount = 0;
        this._chunkStartDist = Infinity;
        this._bgSearchId = 0;
        this._bgSearchIsChunked = false;
        this._bgSearchResolvedGoals = [];
        this._bgSearchStartedAt = 0;
        this._bgPrefetchCooldownAt = 0;

        this._config = {
            lookaheadDistance: LOOKAHEAD_DISTANCE,
            steerLookahead: STEER_LOOKAHEAD_DISTANCE,
            nodeReachRadius: NODE_REACH_RADIUS,
            goalReachRadius: GOAL_REACH_RADIUS,
            stuckTimeoutMs: STUCK_TIMEOUT_MS,
            stuckMinProgress: STUCK_MIN_PROGRESS,
            maxRecalculations: 4,
            chunkedFallback: false,
            chunkStepDistance: 44,
            sprintEnabled: true,
            autoJump: true,
            preemptiveJumpDist: PREEMPTIVE_JUMP_DISTANCE,
            aoteBlinkEnabled: true,
            aoteMinDist: 10,
            aoteCooldownMs: 450,
            renderPath: true,
            renderLookPoints: true,
        };

        this._lease = createLeaseManager('pathfinder', (event) => {
            if (event !== 'acquired') {
                this._abortRun('preempted_' + event);
            }
        });

        this._activeResources = createResourceTracker('PathfinderActive');
        this._activeResources.on('tick', () => this._onTick());
        this._activeResources.render3D(() => this._onRender3D());

        this._lifecycleResources = createResourceTracker('PathfinderLifecycle');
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
        return ParkourService.isActive() || (this._state !== PF_STATE.IDLE && this._run !== null);
    }

    configure(patch) {
        if (!patch || typeof patch !== 'object') return;
        const c = this._config;
        if (Number.isFinite(patch.lookaheadDistance)) c.lookaheadDistance = Math.max(1.5, Math.min(12.0, Number(patch.lookaheadDistance)));
        if (Number.isFinite(patch.steerLookahead)) c.steerLookahead = Math.max(0.6, Math.min(4.0, Number(patch.steerLookahead)));
        if (Number.isFinite(patch.nodeReachRadius)) c.nodeReachRadius = Math.max(0.5, Math.min(3.0, Number(patch.nodeReachRadius)));
        if (Number.isFinite(patch.goalReachRadius)) c.goalReachRadius = Math.max(0.6, Math.min(4.0, Number(patch.goalReachRadius)));
        if (Number.isFinite(patch.stuckTimeoutMs)) c.stuckTimeoutMs = Math.max(800, Math.min(8000, Number(patch.stuckTimeoutMs)));
        if (Number.isFinite(patch.stuckMinProgress)) c.stuckMinProgress = Math.max(0.1, Math.min(1.5, Number(patch.stuckMinProgress)));
        if (Number.isFinite(patch.maxRecalculations)) c.maxRecalculations = Math.max(1, Math.min(12, Math.floor(Number(patch.maxRecalculations))));
        if (patch.chunkedFallback !== undefined) c.chunkedFallback = !!patch.chunkedFallback;
        if (Number.isFinite(patch.chunkStepDistance)) c.chunkStepDistance = Math.max(18, Math.min(80, Math.floor(Number(patch.chunkStepDistance))));
        if (patch.sprintEnabled !== undefined) c.sprintEnabled = !!patch.sprintEnabled;
        if (patch.autoJump !== undefined) c.autoJump = !!patch.autoJump;
        if (Number.isFinite(patch.preemptiveJumpDist)) c.preemptiveJumpDist = Math.max(0.6, Math.min(3.0, Number(patch.preemptiveJumpDist)));
        if (patch.aoteBlinkEnabled !== undefined) c.aoteBlinkEnabled = !!patch.aoteBlinkEnabled;
        if (Number.isFinite(patch.aoteMinDist)) c.aoteMinDist = Math.max(6, Math.min(30, Math.floor(Number(patch.aoteMinDist))));
        if (Number.isFinite(patch.aoteCooldownMs)) c.aoteCooldownMs = Math.max(200, Math.min(2000, Math.floor(Number(patch.aoteCooldownMs))));
        if (patch.renderPath !== undefined) c.renderPath = !!patch.renderPath;
        if (patch.renderLookPoints !== undefined) c.renderLookPoints = !!patch.renderLookPoints;
    }

    getConfig() {
        return Object.assign({}, this._config);
    }

    findPath(token, goals, options) {
        if (!this._lease.isOwner(token)) {
            return V6Promise.reject(new Error('Caller does not own PathfinderService lease'));
        }
        if (!isWorldReady()) {
            return V6Promise.reject(new Error('World not loaded'));
        }

        const goalList = normalizeGoalList(goals);
        if (goalList.length === 0) {
            return V6Promise.reject(new Error('No valid pathfinder goals'));
        }

        const opts = options || {};
        // Parkour mode: gap jumps and climbs, planned and driven by ParkourService.
        if (opts.parkour) {
            if (this._run) this._abortRun('superseded');
            const g = goalList[0];
            return new V6Promise((resolve) => {
                this._parkourToken = token;
                ParkourService.start(
                    { x: g.x + 0.5, y: g.y + 1, z: g.z + 0.5, radius: opts.arrivalRadius },
                    (success, reason) => {
                        if (typeof opts.onComplete === 'function') opts.onComplete(success, reason);
                        resolve({ success, reason });
                    },
                    this._lease.getPriority()
                );
            });
        }
        ParkourService.stop('superseded');
        // Always cancel any prior active run cleanly before starting a new search
        if (this._run) {
            this._abortRun('superseded');
        }

        const ownerId = this._lease.getOwner() || 'Pathfinder';
        const prio = this._lease.getPriority();

        if (!this._acquireSubLeases(ownerId, prio)) {
            return V6Promise.reject(new Error('Failed to acquire Swift/Movement/Rotation leases'));
        }

        const runId = ++this._runToken;
        return new V6Promise((resolve) => {
            this._run = {
                id: runId,
                token,
                goals: goalList,
                fly: opts.fly === true,
                sprint: opts.sprint !== undefined ? opts.sprint !== false : this._config.sprintEnabled,
                sneakNearGoal: opts.sneakNearGoal === true,
                path: Array.isArray(opts.path) && opts.path.length > 1 ? opts.path : null, // worked out in advance, floor blocks
                chunked: opts.chunked === true,
                blink: opts.blink !== false, // may teleport along with an AOTE in the hotbar
                rotate: opts.rotate !== false,
                lookAt: typeof opts.lookAt === 'function' ? opts.lookAt : null, // (last node) -> the point to look at while walking up to it, or null
                until: typeof opts.until === 'function' ? opts.until : null, // close enough to go on with whatever comes next?
                render: opts.render !== undefined ? opts.render !== false : this._config.renderPath,
                arrivalRadius: Number.isFinite(opts.arrivalRadius) && opts.arrivalRadius > 0 ? opts.arrivalRadius : this._config.goalReachRadius,
                maxRecalculations: Number.isFinite(opts.maxRecalculations) ? Math.max(0, Math.floor(opts.maxRecalculations)) : this._config.maxRecalculations,
                searchTimeoutMs: Number.isFinite(opts.searchTimeoutMs) && opts.searchTimeoutMs > 0 ? opts.searchTimeoutMs : SEARCH_TIMEOUT_MS,
                stuckTimeoutMs: Number.isFinite(opts.stuckTimeoutMs) && opts.stuckTimeoutMs > 0 ? opts.stuckTimeoutMs : this._config.stuckTimeoutMs,
                rotationSpeed: Number.isFinite(opts.rotationSpeed) && opts.rotationSpeed > 0 ? opts.rotationSpeed : BaseProfile.getRotationSpeed(),
                onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : null,
                resolve,
            };

            this._recalcCount = 0;
            this._escaped = false;
            this._isChunkedLeg = false;
            this._chunkStepsTaken = 0;
            this._chunkTryIndex = 0;
            this._chunkStallCount = 0;
            this._chunkStartDist = Infinity;
            if (this._swiftToken) {
                SwiftService.clearTransientAvoidPoints(this._swiftToken);
                this._applyAvoidBoxes(opts.avoidBoxes);
            }
            const g0 = goalList[0];
            v6Log(
                'Pathfinder',
                'start owner=' +
                    ownerId +
                    ' goals=' +
                    goalList.length +
                    (g0 ? ' g0=(' + Math.round(g0.x) + ',' + Math.round(g0.y) + ',' + Math.round(g0.z) + ')' : '') +
                    ' from=(' +
                    Math.round(Number(Player.getX())) +
                    ',' +
                    Math.round(Number(Player.getY())) +
                    ',' +
                    Math.round(Number(Player.getZ())) +
                    ')'
            );
            this._beginSearch(0);
        });
    }

    cancel(token) {
        if (!this._lease.isOwner(token)) return false;
        this._abortRun('cancelled');
        return true;
    }

    // Hands the aim to the caller (or back) while the walk goes on; the keys follow whichever way it looks.
    setRotate(token, on) {
        if (!this._lease.isOwner(token) || !this._run) return false;
        this._run.rotate = on === true;
        return true;
    }

    // Live mid-stride goal update: computes a new path in the background while the player keeps moving!
    updateGoals(token, goals) {
        if (!this._lease.isOwner(token) || !this._run || !isWorldReady()) return false;
        const goalList = normalizeGoalList(goals);
        if (goalList.length === 0) return false;
        this._run.goals = goalList;
        this._chunkTryIndex = 0;
        if (this._state === PF_STATE.WALKING || this._state === PF_STATE.FLYING) {
            this._bgPrefetchCooldownAt = 0;
            this._startBackgroundSearch(null, false);
            return true;
        }
        if (this._state === PF_STATE.SEARCHING) {
            this._beginSearch(0);
            return true;
        }
        return false;
    }

    _acquireSubLeases(ownerId, prio) {
        const onLost = (by) => {
            if (this._run) this._abortRun('sublease_lost_' + by);
        };
        this._swiftToken = SwiftService.acquire(ownerId, prio, onLost);
        this._moveToken = MovementController.acquire(ownerId, prio, onLost);
        this._rotToken = RotationController.acquire(ownerId, prio, onLost);

        if (!this._swiftToken || !this._moveToken || !this._rotToken) {
            this._releaseSubLeases();
            return false;
        }
        return true;
    }

    _releaseSubLeases() {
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
            HotbarController.release(t, true);
        }
        this._aoteHeldForRun = false;
        this._pendingAoteSlot = -1;
    }

    _applyAvoidBoxes(extraBoxes) {
        if (!this._swiftToken || (this._run && this._run.fly)) return;
        const boxes = Array.isArray(extraBoxes) && extraBoxes.length > 0 ? STATIC_AVOID_BOXES.concat(extraBoxes) : STATIC_AVOID_BOXES;
        for (let i = 0; i < boxes.length; i++) {
            const b = boxes[i];
            if (!b) continue;
            const minX = Math.floor(Math.min(b.minX, b.maxX));
            const maxX = Math.floor(Math.max(b.minX, b.maxX));
            const minY = Math.floor(Math.min(b.minY, b.maxY));
            const maxY = Math.floor(Math.max(b.minY, b.maxY));
            const minZ = Math.floor(Math.min(b.minZ, b.maxZ));
            const maxZ = Math.floor(Math.max(b.minZ, b.maxZ));
            // Stamp overlapping high-penalty avoid points (radius 2) across the full box so Swift always routes around it
            for (let x = minX + 1; x <= maxX; x += 3) {
                for (let z = minZ + 1; z <= maxZ; z += 3) {
                    for (let y = minY; y <= maxY; y += 2) {
                        SwiftService.addTransientAvoidPoint(this._swiftToken, x, y, z, 2, 500, 12);
                    }
                }
            }
        }
    }

    _beginSearch(seed, customEnds, isChunked, escape) {
        if (!this._run || !this._swiftToken) return;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());

        const startPoint = this._run.fly ? resolveFlyPoint(px, py, pz, 4) : resolveWalkSupportPoint(px, py, pz);
        const start = [startPoint];
        let ends;
        if (Array.isArray(customEnds) && customEnds.length > 0) {
            ends = customEnds;
            this._isChunkedLeg = isChunked === true;
        } else {
            ends = [];
            for (let i = 0; i < this._run.goals.length; i++) {
                const g = this._run.goals[i];
                ends.push(this._run.fly ? resolveFlyPoint(g.x, g.y, g.z, 3) : resolveWalkGoalPoint(g.x, g.y, g.z));
            }
            this._isChunkedLeg = false;
        }
        this._resolvedGoals = ends;
        this._backupTicks = 0;

        if (this._moveToken) MovementController.stop(this._moveToken);
        if (this._rotToken) RotationController.stop(this._rotToken);

        this._path = [];
        this._pendingAoteSlot = -1;
        this._spline = [];
        this._lookPoints = [];
        this._nodeIndex = 0;
        this._splineIndex = 0;
        this._gaze.reset();
        this._face = null;

        // Off at once along a known path. Should that go wrong, the next search is a normal one.
        if (this._run.path) {
            const path = joinPath(this._run.path);
            this._run.path = null;
            if (!this._activeResources.isActive()) this._activeResources.activate();
            this._followPath({ path, keynodes: path });
            return;
        }

        const searchId = SwiftService.startPathSearch(this._swiftToken, start, ends, {
            fly: this._run.fly,
            variantSeed: seed || 0,
            escape: escape === true,
        });
        if (!searchId) {
            this._finishRun(false, 'search_start_failed: ' + SwiftService.getLastError());
            return;
        }

        this._searchId = searchId;
        this._searchStartedAt = Date.now();
        this._bgSearchId = 0;
        this._bgSearchResolvedGoals = [];
        this._state = PF_STATE.SEARCHING;
        if (!this._activeResources.isActive()) this._activeResources.activate();
    }

    _getMovingSearchOrigin() {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        // Anchor background search slightly ahead on our current path so it joins seamlessly mid-stride
        if (this._path.length > 0 && this._nodeIndex < this._path.length) {
            const lookIdx = Math.min(this._path.length - 1, this._nodeIndex + 3);
            const anchor = this._path[lookIdx];
            if (anchor && Math.hypot(anchor.x + 0.5 - px, anchor.z + 0.5 - pz) <= 6.0) {
                return this._run.fly ? [anchor.x, anchor.y, anchor.z] : [anchor.x, anchor.y, anchor.z];
            }
        }
        return this._run.fly ? resolveFlyPoint(px, py, pz, 4) : resolveWalkSupportPoint(px, py, pz);
    }

    // Launches a non-blocking background Swift search while the player keeps walking/sprinting on the current path.
    _startBackgroundSearch(customEnds, isChunked) {
        if (!this._run || !this._swiftToken) return false;
        const startPoint = this._getMovingSearchOrigin();
        let ends;
        if (Array.isArray(customEnds) && customEnds.length > 0) {
            ends = customEnds;
        } else {
            ends = [];
            for (let i = 0; i < this._run.goals.length; i++) {
                const g = this._run.goals[i];
                ends.push(this._run.fly ? resolveFlyPoint(g.x, g.y, g.z, 3) : resolveWalkGoalPoint(g.x, g.y, g.z));
            }
        }
        const searchId = SwiftService.startPathSearch(this._swiftToken, [startPoint], ends, {
            fly: this._run.fly,
            variantSeed: this._chunkTryIndex || 0,
        });
        if (!searchId) return false;
        this._bgSearchId = searchId;
        this._bgSearchIsChunked = isChunked === true;
        this._bgSearchResolvedGoals = ends;
        this._bgSearchStartedAt = Date.now();
        return true;
    }

    _tryNextBackgroundChunkSearch() {
        if (!this._run || !(this._config.chunkedFallback || this._run.chunked) || this._chunkStepsTaken >= MAX_CHUNK_STEPS) return false;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const pick = getClosestFinalGoal(px, py, pz, this._run.goals);
        if (!pick || pick.dist <= 16) return false;

        while (this._chunkTryIndex < CHUNK_TRY_TIERS.length) {
            const tier = CHUNK_TRY_TIERS[this._chunkTryIndex++];
            const intermediate = findChunkedIntermediateGoals(
                px,
                py,
                pz,
                this._run.goals,
                this._config.chunkStepDistance,
                tier,
                this._run.fly
            );
            if (intermediate.length > 0) {
                this._chunkStartDist = pick.dist;
                return this._startBackgroundSearch(intermediate, true);
            }
        }
        return false;
    }

    _hotSwapPath(result, resolvedGoals, isChunked) {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const isFly = this._run.fly === true;

        const lane = isFly ? result : centerPath(result.path, result.keynodes);
        this._path = lane.path;
        this._spline = generateSpline(lane.keynodes.length >= 2 ? lane.keynodes : lane.path, 4);
        this._lookPoints = createLookPoints(this._path, 1.2, 8);
        this._resolvedGoals = resolvedGoals;
        this._isChunkedLeg = isChunked;
        if (isChunked) this._chunkStepsTaken++;
        else this._chunkTryIndex = 0;

        // Snap nodeIndex & splineIndex to nearest point ahead of player so hot-swap never pulls backward
        let bestIdx = 0;
        let bestScore = Infinity;
        const limit = Math.min(this._path.length - 1, 14);
        for (let i = 0; i <= limit; i++) {
            const n = this._path[i];
            const nFeetY = isFly ? n.y : n.y + 1;
            const sc = Math.hypot(n.x + 0.5 - px, n.z + 0.5 - pz) + Math.abs(nFeetY - py) * 1.4;
            if (sc < bestScore) {
                bestScore = sc;
                bestIdx = i;
            }
        }
        this._nodeIndex = Math.min(this._path.length - 1, bestIdx);
        this._splineIndex = 0;
        this._recalcCount = 0;
        this._progressPos = { x: px, y: py, z: pz };
        this._progressAtMs = Date.now();
    }

    _tickBackgroundSearch() {
        const now = Date.now();
        if (this._bgSearchId) {
            if (SwiftService.isSearching(this._swiftToken, this._bgSearchId)) {
                if (now - this._bgSearchStartedAt >= 3000) {
                    this._bgSearchId = 0;
                    this._bgSearchResolvedGoals = [];
                    this._bgPrefetchCooldownAt = now + 700;
                }
                return;
            }

            const finishedId = this._bgSearchId;
            const wasChunked = this._bgSearchIsChunked;
            const resolved = this._bgSearchResolvedGoals;
            this._bgSearchId = 0;
            this._bgSearchResolvedGoals = [];

            const result = SwiftService.getPathResult(this._swiftToken, finishedId);
            if (result && result.path && result.path.length > 0) {
                this._hotSwapPath(result, resolved, wasChunked);
                this._bgPrefetchCooldownAt = now + 450;
                return;
            }

            this._bgPrefetchCooldownAt = now + 800;
            return;
        }

        // While walking a chunked leg, prefetch the next leg/final path well before reaching the end so we NEVER stop!
        if (this._isChunkedLeg && this._path.length > 0 && now >= this._bgPrefetchCooldownAt) {
            const px = Number(Player.getX());
            const pz = Number(Player.getZ());
            const legEnd = this._path[this._path.length - 1];
            const remDist = Math.hypot(legEnd.x + 0.5 - px, legEnd.z + 0.5 - pz);
            if (remDist <= 16.0 || this._nodeIndex >= Math.floor(this._path.length * 0.55)) {
                this._chunkTryIndex = 0;
                this._startBackgroundSearch(null, false);
            }
        }
    }

    // Attempts to path to a closer loaded intermediate block along the route when a full path fails.
    _tryNextChunkedSearch() {
        if (!this._run || !(this._config.chunkedFallback || this._run.chunked) || this._chunkStepsTaken >= MAX_CHUNK_STEPS) return false;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const pick = getClosestFinalGoal(px, py, pz, this._run.goals);
        if (!pick || pick.dist <= 16) return false;

        while (this._chunkTryIndex < CHUNK_TRY_TIERS.length) {
            const tier = CHUNK_TRY_TIERS[this._chunkTryIndex++];
            const intermediate = findChunkedIntermediateGoals(
                px,
                py,
                pz,
                this._run.goals,
                this._config.chunkStepDistance,
                tier,
                this._run.fly
            );
            if (intermediate.length > 0) {
                this._chunkStartDist = pick.dist;
                this._beginSearch(this._chunkTryIndex, intermediate, true);
                return true;
            }
        }
        return false;
    }

    _handleLegCompleted(reason) {
        if (!this._isChunkedLeg) {
            this._finishRun(true, reason || 'arrived');
            return;
        }
        if (this._isAtFinalGoal()) {
            this._finishRun(true, 'arrived');
            return;
        }
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const pick = getClosestFinalGoal(px, py, pz, this._run.goals);
        const nowDist = pick ? pick.dist : Infinity;
        if (nowDist >= this._chunkStartDist - 4) {
            this._chunkStallCount++;
            if (this._chunkStallCount >= 2) {
                this._finishRun(false, 'chunked_no_progress');
                return;
            }
        } else {
            this._chunkStallCount = 0;
        }

        this._chunkStepsTaken++;
        this._isChunkedLeg = false;
        this._chunkTryIndex = 0;
        this._recalcCount = 0;
        if (this._chunkStepsTaken >= MAX_CHUNK_STEPS) {
            this._finishRun(false, 'chunked_max_steps');
            return;
        }
        // Now closer & with newly loaded chunks -> attempt direct search to final goal!
        this._beginSearch(0);
    }

    _resetInternal() {
        this._state = PF_STATE.IDLE;
        this._searchId = 0;
        this._searchStartedAt = 0;
        this._path = [];
        this._pendingAoteSlot = -1;
        this._aoteRestoreTick = 0;
        this._lastAoteBlinkAt = 0;
        this._spline = [];
        this._lookPoints = [];
        this._nodeIndex = 0;
        this._splineIndex = 0;
        this._gaze.reset();
        this._face = null;
        this._nearSince = 0;
        this._recalcCount = 0;
        this._slabRerouteCount = 0;
        this._backupTicks = 0;
        this._stuckCount = 0;
        this._resolvedGoals = [];
        this._progressPos = null;
        this._progressAtMs = 0;
        this._netTrail = [];
        this._isChunkedLeg = false;
        this._chunkStepsTaken = 0;
        this._chunkTryIndex = 0;
        this._chunkStallCount = 0;
        this._chunkStartDist = Infinity;
        this._bgSearchId = 0;
        this._bgSearchIsChunked = false;
        this._bgSearchResolvedGoals = [];
        this._bgSearchStartedAt = 0;
        this._bgPrefetchCooldownAt = 0;
        this._activeResources.deactivate();
        this._releaseSubLeases();
    }

    // Callback-after-reset ordering: tears down state BEFORE invoking resolve/onComplete
    // so callers chaining a new findPath() inside their callback are never wiped.
    _finishRun(success, reason) {
        const finished = this._run;
        this._run = null;
        this._resetInternal();
        if (!finished) return;

        const goal = finished.goals[0] || null;
        v6Log(
            'Pathfinder',
            'finish ok=' +
                !!success +
                ' reason=' +
                (reason || 'ok') +
                (goal ? ' g0=(' + Math.round(goal.x) + ',' + Math.round(goal.y) + ',' + Math.round(goal.z) + ')' : '')
        );
        if (finished.onComplete) {
            try {
                finished.onComplete(!!success, reason || '');
            } catch (error) {
                console.error('[V6 Pathfinder onComplete Error]: ' + error);
            }
        }
        finished.resolve({ success: !!success, reason: reason || '', goal });
    }

    _abortRun(reason) {
        ParkourService.stop(reason || 'aborted');
        if (!this._run) {
            this._resetInternal();
            return;
        }
        this._finishRun(false, reason || 'aborted');
    }

    _handleUnload() {
        this._abortRun('worldUnload');
        this._lease.forceReleaseAll('worldUnload');
    }

    _isAtFinalGoal() {
        if (!this._run) return false;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const r = this._run.arrivalRadius;
        for (let i = 0; i < this._run.goals.length; i++) {
            const g = this._run.goals[i];
            if (Math.hypot(Math.floor(g.x) + 0.5 - px, Math.floor(g.z) + 0.5 - pz) <= r && Math.abs(g.y - py) <= 2.2) {
                return true;
            }
        }
        return false;
    }

    _isAtAnyGoal() {
        if (!this._run) return false;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const r = this._isChunkedLeg ? Math.max(2.5, this._run.arrivalRadius) : this._run.arrivalRadius;
        const isFly = this._run.fly === true;
        // Flying past the spot in a jump is not being there: letting go of the keys then drops us wherever we happen to be.
        if (!isFly && !isPlayerOnGround() && !isPlayerInFluid()) return false;

        if (this._resolvedGoals.length > 0) {
            for (let i = 0; i < this._resolvedGoals.length; i++) {
                const g = this._resolvedGoals[i];
                const goalFeetY = isFly ? g[1] : g[1] + 1;
                if (Math.hypot(g[0] + 0.5 - px, g[2] + 0.5 - pz) <= r && Math.abs(goalFeetY - py) <= 2.5) {
                    return true;
                }
            }
            // If we're already on the final path node and within arrival slack, count as arrived instead of stalling
            if (this._path.length > 0 && this._nodeIndex >= this._path.length - 1) {
                const last = this._path[this._path.length - 1];
                const lastFeetY = isFly ? last.y : last.y + 1;
                if (Math.hypot(last.x + 0.5 - px, last.z + 0.5 - pz) <= Math.max(2.6, r + 0.6) && Math.abs(lastFeetY - py) <= 2.5) {
                    return true;
                }
            }
            return false;
        }

        return this._isAtFinalGoal();
    }

    _onTick() {
        if (!this._run || !isWorldReady()) {
            this._abortRun('world_not_ready');
            return;
        }

        if (Client.isInGui() && !Client.isInChat()) {
            if (this._moveToken) MovementController.stop(this._moveToken);
            this._progressAtMs = Date.now();
            return;
        }

        if (this._state === PF_STATE.SEARCHING) {
            this._tickSearching();
            return;
        }

        if (this._isAtAnyGoal()) {
            // With something to reach for, near the spot is not enough: go on until it is in reach, half a second at most.
            if (!this._nearSince) this._nearSince = Date.now();
            const last = this._path[this._path.length - 1];
            const short = this._face && this._run.until && last && Math.hypot(last.x + 0.5 - Number(Player.getX()), last.z + 0.5 - Number(Player.getZ())) > 0.4;
            if (!short || Date.now() - this._nearSince > 500) {
                // At speed, one tick can go from out of reach right onto the spot.
                this._handleLegCompleted(this._face && this._run.until && this._run.until() ? 'in_reach' : 'arrived');
                return;
            }
        } else this._nearSince = 0;

        if (this._checkStuck()) {
            this._handleStuck();
            return;
        }

        // Poll & prefetch background paths mid-stride so chunk hops and moving targets never pause movement
        this._tickBackgroundSearch();

        if (this._state === PF_STATE.FLYING) this._tickFlying();
        else if (this._state === PF_STATE.WALKING) this._tickWalking();
    }

    _avoidImpossibleSlabDrop(badDrop) {
        if (!badDrop || !this._swiftToken) return;
        SwiftService.addTransientAvoidPoint(this._swiftToken, badDrop.x, badDrop.y, badDrop.z, 2, 140, 6);
        SwiftService.addTransientAvoidPoint(this._swiftToken, badDrop.x, badDrop.lowerY + 1, badDrop.z, 2, 140, 6);
    }

    _tickSearching() {
        if (SwiftService.isSearching(this._swiftToken, this._searchId)) {
            if (Date.now() - this._searchStartedAt >= this._run.searchTimeoutMs) {
                if (this._tryNextChunkedSearch()) return;
                this._finishRun(false, 'search_timeout');
            }
            return;
        }

        const result = SwiftService.getPathResult(this._swiftToken, this._searchId);
        if (!result || !result.path || result.path.length === 0) {
            if (this._isAtFinalGoal()) {
                this._finishRun(true, 'already_at_goal');
                return;
            }
            if (this._tryNextChunkedSearch()) {
                return;
            }
            // Down a hole, perhaps: one leg with our own jumps, and on from there.
            if (!this._run.fly && !this._escaped && getJumpLimits().level > 0) {
                this._escaped = true;
                this._chunkStartDist = Infinity;
                this._beginSearch(1, this._resolvedGoals, true, true);
                return;
            }
            if (!this._isChunkedLeg && this._recalcCount < this._run.maxRecalculations) {
                this._recalcCount++;
                this._beginSearch(this._recalcCount);
                return;
            }
            this._finishRun(false, 'no_path: ' + SwiftService.getLastError());
            return;
        }

        this._slabRerouteCount = 0;
        this._followPath(this._run.fly === true ? result : centerPath(result.path, result.keynodes));
    }

    _followPath(lane) {
        this._path = lane.path;
        this._spline = generateSpline(lane.keynodes.length >= 2 ? lane.keynodes : lane.path, 4);
        this._lookPoints = createLookPoints(this._path, 1.2, 8);
        this._nodeIndex = 0;
        this._progressPos = { x: Number(Player.getX()), y: Number(Player.getY()), z: Number(Player.getZ()) };
        this._progressAtMs = Date.now();
        this._netTrail = [];
        this._state = this._run.fly ? PF_STATE.FLYING : PF_STATE.WALKING;
    }

    _checkStuck() {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const now = Date.now();
        if (this._backupTicks > 0) return false; // mid-unstick
        if (!this._progressPos) {
            this._progressPos = { x: px, y: py, z: pz };
            this._progressAtMs = now;
            this._netTrail = [{ t: now, x: px, y: py, z: pz }];
            return false;
        }
        if (!this._run.fly && snag.isStuck(now)) return true;
        // Pressed against something and going nowhere: no need to wait out the full timeout.
        const raw = getRawPlayer();
        if (raw && raw.horizontalCollision && now - this._progressAtMs >= 700) return true;
        const isFly = this._run && this._run.fly;
        const onGround = isPlayerOnGround();

        // 1. Sliding 2.0s net-displacement window: catches back-and-forth jittering / oscillating in place
        // that would otherwise keep resetting the 0.35m step check!
        if (!this._netTrail) this._netTrail = [];
        this._netTrail.push({ t: now, x: px, y: py, z: pz });
        const netWindowMs = Math.max(1600, Math.min(2400, this._run.stuckTimeoutMs || 2000));
        while (this._netTrail.length > 1 && now - this._netTrail[0].t > netWindowMs + 250) {
            this._netTrail.shift();
        }
        if (this._netTrail.length >= 25 && now - this._netTrail[0].t >= netWindowMs) {
            const oldest = this._netTrail[0];
            const netHoriz = Math.hypot(px - oldest.x, pz - oldest.z);
            const netVert = isFly || onGround ? Math.abs(py - oldest.y) : 0;
            const netDisp = isFly ? Math.hypot(netHoriz, netVert) : Math.max(netHoriz, netVert >= 1.2 ? netVert : 0);
            if (netDisp < 1.35) {
                this._netTrail = [];
                return true;
            }
        }

        // 2. Stationary stall check: measure horizontal progress (plus settled ground Y change) so jumping in place NEVER resets stuck!
        const horizMoved = Math.hypot(px - this._progressPos.x, pz - this._progressPos.z);
        const vertMoved = isFly || onGround ? Math.abs(py - this._progressPos.y) : 0;
        const moved = isFly ? Math.hypot(horizMoved, vertMoved) : Math.max(horizMoved, vertMoved >= 0.8 ? vertMoved : 0);
        if (moved >= this._config.stuckMinProgress) {
            this._progressPos = { x: px, y: py, z: pz };
            this._progressAtMs = now;
            return false;
        }
        return now - this._progressAtMs >= this._run.stuckTimeoutMs;
    }

    _handleStuck() {
        const now = Date.now();
        // Counted by place, not by path: a new path to the next target must not start the ladder over.
        this._stuckCount = snag.attempt(now, Number(Player.getX()), Number(Player.getZ()));
        if (this._stuckCount > 6) {
            this._finishRun(false, 'stuck_recalc_exhausted');
            return;
        }
        v6Log('Pathfinder', 'stuck #' + this._stuckCount + ' at=' + [Player.getX(), Player.getY(), Player.getZ()].map(Math.round));
        this._netTrail = [];
        this._progressPos = null;
        if (this._run.fly) {
            this._beginSearch(this._stuckCount);
            return;
        }
        // First try just wriggling free; from the second time, also mark the spot and route around it.
        const blocked = this._path[this._nodeIndex];
        if (this._stuckCount >= 2 && blocked && this._swiftToken) {
            SwiftService.addTransientAvoidPoint(this._swiftToken, blocked.x, blocked.y + 1, blocked.z, 2, 140, 6);
        }
        this._unstickKeys = unstickKeys(this._stuckCount, Number(Player.getYaw()), Number(Player.getX()), Number(Player.getY()), Number(Player.getZ()));
        this._backupTicks = 8;
        snag.hold(now, this._unstickKeys, 400);
    }

    _advanceNodeIndex() {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const isFly = this._run && this._run.fly;
        const len = this._path.length;
        if (len === 0) return;

        // Snap forward to the nearest node in a lookahead window (wider right after AOTE blink so we never walk backward)
        const justBlinked = Date.now() - this._lastAoteBlinkAt < 1200;
        const scanWin = justBlinked ? 36 : NEAREST_NODE_WINDOW;
        const windowEnd = Math.min(len - 1, this._nodeIndex + scanWin);
        let bestIdx = this._nodeIndex;
        let bestScore = Infinity;
        for (let i = this._nodeIndex; i <= windowEnd; i++) {
            const n = this._path[i];
            const nFeetY = isFly ? n.y : n.y + 1;
            const hDist = Math.hypot(n.x + 0.5 - px, n.z + 0.5 - pz);
            const yDist = Math.abs(nFeetY - py);
            const score = hDist + yDist * 1.5;
            if (score < bestScore) {
                bestScore = score;
                bestIdx = i;
            }
        }
        if (bestIdx > this._nodeIndex) {
            const nearest = this._path[bestIdx];
            const nFeetY = isFly ? nearest.y : nearest.y + 1;
            const maxH = justBlinked ? 5.5 : 3.0;
            const maxY = justBlinked ? 3.5 : 2.2;
            if (Math.hypot(nearest.x + 0.5 - px, nearest.z + 0.5 - pz) <= maxH && Math.abs(nFeetY - py) <= maxY) {
                this._nodeIndex = bestIdx;
            }
        }

        while (this._nodeIndex < len - 1) {
            const node = this._path[this._nodeIndex];
            const nodeFeetY = isFly ? node.y : node.y + 1;
            const hDist = Math.hypot(node.x + 0.5 - px, node.z + 0.5 - pz);
            const yDist = Math.abs(nodeFeetY - py);
            if (hDist <= this._config.nodeReachRadius && yDist <= 2.2) {
                this._nodeIndex++;
            } else {
                break;
            }
        }
    }

    _sampleSplinePointAtDistance(pts, startIdx, distAhead, isFly) {
        const len = pts.length;
        let remaining = distAhead;
        let prev = pts[startIdx];
        for (let i = startIdx + 1; i < len; i++) {
            const curr = pts[i];
            const seg = Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);
            if (seg >= remaining && seg > 1e-4) {
                const t = remaining / seg;
                return {
                    x: prev.x + (curr.x - prev.x) * t + 0.5,
                    y: prev.y + (curr.y - prev.y) * t + (isFly ? 1.0 : 2.62),
                    z: prev.z + (curr.z - prev.z) * t + 0.5,
                };
            }
            remaining -= seg;
            prev = curr;
        }
        const last = pts[len - 1];
        return { x: last.x + 0.5, y: last.y + (isFly ? 1.0 : 2.62), z: last.z + 0.5 };
    }

    _sampleSplineLookTarget(px, py, pz, isFly) {
        const pts = this._spline.length >= 2 ? this._spline : this._path;
        const len = pts.length;
        if (len === 0) return null;

        // Advance spline index to closest point ahead of player (wider right after AOTE blink)
        const splineWin = Date.now() - this._lastAoteBlinkAt < 1200 ? 64 : 24;
        const searchEnd = Math.min(len - 1, this._splineIndex + splineWin);
        let bestIdx = this._splineIndex;
        let bestDist = Infinity;
        for (let i = this._splineIndex; i <= searchEnd; i++) {
            const p = pts[i];
            const d = Math.hypot(p.x + 0.5 - px, p.z + 0.5 - pz);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        this._splineIndex = bestIdx;

        // Multi-distance weighted spline average: erases 1-block diagonal zig-zags while anticipating macro turns smoothly
        // Half a second ahead at least: at four times the speed the usual few blocks are gone in an instant.
        const baseLook = Math.max(3.0, this._config.lookaheadDistance || BaseProfile.getPathLookahead() || LOOKAHEAD_DISTANCE, this._pace * 10);
        const pNear = this._sampleSplinePointAtDistance(pts, bestIdx, baseLook * 0.75, isFly);
        const pMid = this._sampleSplinePointAtDistance(pts, bestIdx, baseLook, isFly);
        const pFar = this._sampleSplinePointAtDistance(pts, bestIdx, baseLook * 1.45, isFly);

        return {
            x: pNear.x * 0.22 + pMid.x * 0.46 + pFar.x * 0.32,
            y: pNear.y * 0.22 + pMid.y * 0.46 + pFar.y * 0.32,
            z: pNear.z * 0.22 + pMid.z * 0.46 + pFar.z * 0.32,
        };
    }

    // On the last stretch people look at what they came for and not at the floor in front of them. Asked for four times a second.
    _faceTarget(px, pz, steerYaw) {
        if (!this._run.lookAt || this._isChunkedLeg) return (this._face = null);
        this._faceTick = ((this._faceTick || 0) + 1) % 5;
        if (this._faceTick !== 1 && this._face !== null) return this._face;
        let left = 0;
        for (let i = this._nodeIndex + 1; i < this._path.length && left < 30; i++) left += Math.hypot(this._path[i].x - this._path[i - 1].x, this._path[i].z - this._path[i - 1].z);
        if (left > Math.max(7, this._pace * 14)) return (this._face = null);
        const point = this._run.lookAt(this._path[this._path.length - 1]);
        // Not over the shoulder while there is still a way to go.
        const turn = point ? Math.abs(wrapDeg(yawTo(point.x - px, point.z - pz) - steerYaw)) : 180;
        return (this._face = point && (turn < 75 || left < 3) ? point : null);
    }

    // steerYaw: the way the next few steps go. Without it (flying) the view just follows the path.
    _updateLookaheadRotation(steerYaw) {
        if (!this._run.rotate || !this._rotToken || this._path.length === 0) return;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const isFly = this._run.fly === true;
        if (this._face && !isFly) {
            const f = this._face;
            const flat = Math.hypot(f.x - px, f.z - pz);
            const yaw = flat > 0.4 ? yawTo(f.x - px, f.z - pz) : Number(Player.getYaw());
            RotationController.updateAngles(this._rotToken, yaw, -(Math.atan2(f.y - py - 1.62, flat) * 180) / Math.PI, { speed: this._run.rotationSpeed, glide: 12, continuous: true });
            return;
        }

        const rawTarget = this._sampleSplineLookTarget(px, py, pz, isFly);
        if (!rawTarget) return;

        // Use current path node floor Y when airborne/jumping so hopping never nods the camera up and down
        const curNode = this._path[this._nodeIndex];
        const stableFeetY = !isFly && !isPlayerOnGround() && curNode ? curNode.y + 1 : py;
        const eyeY = stableFeetY + 1.62;
        const dx = rawTarget.x - px;
        const dz = rawTarget.z - pz;
        const hDist = Math.max(0.5, Math.hypot(dx, dz));
        const clampedY = isFly ? rawTarget.y : Math.max(eyeY - hDist * 0.42, Math.min(eyeY + hDist * 0.42, rawTarget.y));
        const dy = clampedY - eyeY;

        const rawYaw = -(Math.atan2(dx, dz) * (180 / Math.PI));
        const rawPitch = Math.max(-35, Math.min(35, -(Math.atan2(dy, hDist) * (180 / Math.PI))));

        const look = this._gaze.aim(rawYaw, rawPitch, steerYaw === undefined ? rawYaw : steerYaw);
        // Quicker hands the faster we go, or every bend is taken too wide.
        RotationController.updateAngles(this._rotToken, look.yaw, look.pitch, {
            speed: this._run.rotationSpeed,
            glide: Math.min(17, 7.5 + this._pace * 10.5),
            continuous: true,
            precision: Math.max(0.15, RotationController.getConfig().precision),
        });
    }

    // Detects when the player has fallen below or been knocked far off the active walking path.
    // Returns 'FALLING_OFF' while still mid-air, 'LANDED_OFF' once grounded/in water (ready to repath), or null.
    _detectFallOffPath(px, py, pz, onGround, inFluid) {
        const len = this._path.length;
        if (len === 0) return null;
        // Grace period right after an AOTE blink so forward teleporting never false-triggers a repath
        if (Date.now() - this._lastAoteBlinkAt < 800) return null;
        const start = Math.max(0, this._nodeIndex - 2);
        const end = Math.min(len - 1, this._nodeIndex + 20);
        let minNodeFeetY = Infinity;
        let minHorizDist = Infinity;
        for (let i = start; i <= end; i++) {
            const n = this._path[i];
            const feetY = n.y + 1;
            if (feetY < minNodeFeetY) minNodeFeetY = feetY;
            const hd = Math.hypot(n.x + 0.5 - px, n.z + 0.5 - pz);
            if (hd < minHorizDist) minHorizDist = hd;
        }

        // Player dropped > 2.2 blocks below the lowest expected node in the upcoming window -> accidental fall!
        if (py < minNodeFeetY - 2.2) {
            return onGround || inFluid ? 'LANDED_OFF' : 'FALLING_OFF';
        }
        // Player drifted/knocked far horizontally off the path once grounded
        if ((onGround || inFluid) && minHorizDist > 5.5) {
            return 'LANDED_OFF';
        }
        return null;
    }

    _getWalkSteerTarget(px, py, pz) {
        const len = this._path.length;
        if (len === 0) return null;
        let prev = this._path[this._nodeIndex];
        // At least five ticks away. Nearer than that we are past it before the keys are down, and turn back for it.
        const ahead = Math.max(this._config.steerLookahead, this._pace * 5);

        // Cut straight across open flat ground (like a person) instead of tracing the grid path's zig-zags.
        const feetY = prev.y + 1;
        if (Math.abs(py - feetY) <= 0.6) {
            let straight = null;
            for (let i = this._nodeIndex + 1; i < len; i++) {
                const n = this._path[i];
                if (n.y !== prev.y || Math.hypot(n.x + 0.5 - px, n.z + 0.5 - pz) > Math.max(6, this._pace * 14)) break;
                if (isStraightWalkClear(px, pz, n.x + 0.5, n.z + 0.5, feetY)) straight = n;
            }
            if (straight && Math.hypot(straight.x + 0.5 - px, straight.z + 0.5 - pz) >= ahead) {
                return straight;
            }
        }

        for (let i = this._nodeIndex; i < len; i++) {
            const n = this._path[i];
            // Stop lookahead early at a multi-block cliff drop (>= 2 blocks)
            if (i > this._nodeIndex && n.y <= prev.y - 2) {
                return prev;
            }
            // No further than we can walk to in a straight line.
            if (i > this._nodeIndex && !this._isRoughWalkClear(px, py, pz, n)) return prev;
            if (Math.hypot(n.x + 0.5 - px, n.z + 0.5 - pz) >= ahead) return n;
            prev = n;
        }
        return this._path[len - 1];
    }

    // The same as isStraightWalkClear over ground that goes up and down by a block: each cell of the line has a floor within a step of the last.
    _isRoughWalkClear(px, py, pz, n) {
        const dx = n.x + 0.5 - px;
        const dz = n.z + 0.5 - pz;
        const dist = Math.hypot(dx, dz);
        const steps = Math.max(1, Math.ceil(dist / 0.4));
        const sx = dist > 0.1 ? (-dz / dist) * 0.32 : 0;
        const sz = dist > 0.1 ? (dx / dist) * 0.32 : 0;
        for (let side = -1; side <= 1; side += 2) {
            let y = Math.floor(py + 0.3) - 1; // the floor block we stand on
            for (let i = 1; i <= steps; i++) {
                const x = Math.floor(px + (dx * i) / steps + sx * side);
                const z = Math.floor(pz + (dz * i) / steps + sz * side);
                const floor = [y, y + 1, y - 1, y - 2].find((f) => !isBlockWalkable(x, f, z) && isBlockWalkable(x, f + 1, z) && isBlockWalkable(x, f + 2, z));
                if (floor === undefined) return false;
                y = floor;
            }
            if (Math.abs(y - n.y) > 1) return false;
        }
        return true;
    }

    // In the air with a boosted jump: the part of the path we come down on by ourselves, so nothing is pressed while that is fine.
    _getAirTarget(px, py, pz) {
        const vx = Number(Player.getMotionX() || 0);
        const vz = Number(Player.getMotionZ() || 0);
        let best = this._path[this._nodeIndex];
        let bestMiss = Infinity;
        for (let i = this._nodeIndex; i < Math.min(this._path.length, this._nodeIndex + 16); i++) {
            const n = this._path[i];
            if (i > this._nodeIndex && (n.y > py + 0.2 || n.y < this._path[i - 1].y - 2)) break; // not over it yet, or a ledge first
            const miss = Math.hypot(n.x + 0.5 - px - vx * 6, n.z + 0.5 - pz - vz * 6);
            if (miss < bestMiss) {
                bestMiss = miss;
                best = n;
            }
        }
        return { node: best, miss: bestMiss };
    }

    _hasJumpableStepAhead(px, py, pz) {
        const len = this._path.length;
        const scanEnd = Math.min(len - 1, this._nodeIndex + 2);
        // Scale jump lead distance with horizontal speed so standstill jumps don't peak early and high-speed sprints don't clip ledges
        const hSpeed = Math.hypot(Number(Player.getMotionX() || 0), Number(Player.getMotionZ() || 0));
        const baseLead = this._config.preemptiveJumpDist || PREEMPTIVE_JUMP_DISTANCE;
        const dynamicLead = Math.max(0.85, Math.min(1.75, baseLead * (0.72 + Math.min(1.0, hSpeed / 0.28) * 0.45)));
        const curYaw = Number(Player.getYaw());

        for (let i = this._nodeIndex; i <= scanEnd; i++) {
            const ahead = this._path[i];
            const dx = ahead.x + 0.5 - px;
            const dz = ahead.z + 0.5 - pz;
            const aheadDist = Math.hypot(dx, dz);
            if (aheadDist > dynamicLead) continue;

            // Don't jump early for a step that's still around a sharp corner (> 65 deg off heading)
            if (aheadDist > 0.45) {
                const stepYaw = -(Math.atan2(dx, dz) * (180 / Math.PI));
                if (Math.abs(normalizeAngle(stepYaw - curYaw)) > 65) continue;
            }

            // Use real collision top-Y (handles bottom slabs at +0.5, top/double slabs at +1.0, snow layers, stairs)
            const surfaceTopY = getBlockSurfaceTopY(ahead.x, ahead.y, ahead.z);
            const deltaY = surfaceTopY - py;
            if (deltaY > 0.6 && deltaY <= getJumpLimits().up + 0.32 && !canAutoStepBlock(px, py, pz, ahead.x, ahead.y, ahead.z)) {
                // Ensure destination step has 2-block standing headroom so we don't bonk into a 1-block gap
                if (isBlockWalkable(ahead.x, ahead.y + 1, ahead.z) && isBlockWalkable(ahead.x, ahead.y + 2, ahead.z)) {
                    return true;
                }
            }
        }
        return false;
    }

    _isBlockedByStepWall(px, py, pz, steerNode) {
        const rawPlayer = getRawPlayer();
        if (!rawPlayer || !rawPlayer.horizontalCollision) return false;
        const dx = steerNode.x + 0.5 - px;
        const dz = steerNode.z + 0.5 - pz;
        const len = Math.hypot(dx, dz);
        if (len < 0.1) return false;

        const ux = dx / len;
        const uz = dz / len;
        // Probe 3 rays across player hitbox width (center + left/right 0.26) so corner-snags still jump cleanly
        const sideOffsets = [0, 0.26, -0.26];
        const fy = Math.floor(py + 0.15);
        for (let i = 0; i < sideOffsets.length; i++) {
            const off = sideOffsets[i];
            const fx = Math.floor(px + ux * 0.72 - uz * off);
            const fz = Math.floor(pz + uz * 0.72 + ux * off);
            if (isBlockWalkable(fx, fy, fz)) continue;
            if (canAutoStepBlock(px, py, pz, fx, fy, fz)) continue;
            const topY = getBlockSurfaceTopY(fx, fy, fz);
            if (topY - py <= getJumpLimits().up + 0.32 && isBlockWalkable(fx, fy + 1, fz) && isBlockWalkable(fx, fy + 2, fz)) {
                return true;
            }
        }
        return false;
    }

    _tickWalking() {
        // Still getting out of the last snag, begun by the path before this one or by the macro itself.
        const out = this._backupTicks > 0 ? null : snag.held(Date.now());
        if (out) {
            MovementController.setKeys(this._moveToken, out);
            return;
        }
        if (this._backupTicks > 0) {
            this._backupTicks--;
            MovementController.setKeys(this._moveToken, this._unstickKeys);
            if (this._backupTicks === 0) {
                this._progressPos = null;
                if (this._stuckCount >= 2) this._beginSearch(this._stuckCount);
            }
            return;
        }

        this._advanceNodeIndex();
        const node = this._path[this._nodeIndex];
        if (!node) {
            this._handleLegCompleted('path_end');
            return;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const onGround = isPlayerOnGround();
        const inFluid = isPlayerInFluid();
        const moved = this._paceAt ? Math.hypot(px - this._paceAt.x, pz - this._paceAt.z) : 0;
        this._paceAt = { x: px, z: pz };
        if (moved < 3) this._pace += (moved - this._pace) * 0.3; // more than that was a teleport

        // Detect accidental falls / knockoffs immediately instead of jumping into a cliff wall forever
        const fallStatus = this._detectFallOffPath(px, py, pz, onGround, inFluid);
        if (fallStatus === 'FALLING_OFF') {
            // Still falling -> stop pushing forward/sprinting so we land cleanly, don't burn stuck timer mid-air
            this._progressAtMs = Date.now();
            MovementController.setKeys(this._moveToken, {
                w: false,
                s: false,
                a: false,
                d: false,
                space: false,
                shift: false,
                sprint: false,
            });
            return;
        }
        if (fallStatus === 'LANDED_OFF') {
            // Landed below/off the path -> immediately compute a fresh path from our actual landing block!
            this._bgSearchId = 0;
            this._bgSearchResolvedGoals = [];
            this._isChunkedLeg = false;
            this._chunkTryIndex = 0;
            this._backupTicks = 0;
            if (this._recalcCount < this._run.maxRecalculations) {
                this._recalcCount++;
                this._beginSearch(this._recalcCount);
            } else {
                this._finishRun(false, 'fell_off_path');
            }
            return;
        }

        const nextNode = this._nodeIndex + 1 < this._path.length ? this._path[this._nodeIndex + 1] : null;
        const nodeFeetY = node.y + 1;
        // Only treat multi-block drops (>= 2 blocks) as planned drops — normal 1-block stairs/slopes stay full speed!
        const isPlannedDrop = nodeFeetY < py - 1.4 || (nextNode && nextNode.y <= node.y - 2);
        const isAirborneDrop = !onGround && !inFluid && nodeFeetY < py - 1.2;

        // During a multi-block drop, steer directly onto the landing node; otherwise steer smoothly ahead
        const steerNode = isPlannedDrop ? node : this._getWalkSteerTarget(px, py, pz) || node;
        const targetX = steerNode.x + 0.5;
        const targetZ = steerNode.z + 0.5;

        const lastNode = this._path[this._path.length - 1];
        const goalDist = Math.hypot(lastNode.x + 0.5 - px, lastNode.z + 0.5 - pz);
        const horizToSteer = Math.hypot(targetX - px, targetZ - pz);
        const steerYaw = yawTo(targetX - px, targetZ - pz);

        // Once centered over the landing block mid-fall, release WASD so we drop straight onto the pad without overshooting!
        if (isAirborneDrop && horizToSteer <= 0.38) {
            this._updateLookaheadRotation(steerYaw);
            MovementController.setKeys(this._moveToken, {
                w: false,
                s: false,
                a: false,
                d: false,
                space: false,
                shift: false,
                sprint: false,
            });
            return;
        }

        const face = this._faceTarget(px, pz, steerYaw);
        if (face && (onGround || inFluid) && this._run.until && this._run.until()) {
            this._finishRun(true, 'in_reach');
            return;
        }

        // Going down a step at speed is a short fall too; that needs no other keys than walking.
        const flying = Number(Player.getMotionY() || 0) > 0.15 || py > nodeFeetY + 1.4;
        const land = !onGround && !inFluid && flying && getJumpLimits().level > 0 ? this._getAirTarget(px, py, pz) : null;
        // Coming down on the path anyway: then W stays down, like a person running down a hill.
        if (land && land.miss > 0.9) {
            this._updateLookaheadRotation(steerYaw);
            MovementController.setAirSteer(this._moveToken, land.node.x + 0.5, land.node.z + 0.5);
            return;
        }

        const stepUpNeeded =
            this._config.autoJump &&
            onGround &&
            !isPlannedDrop &&
            (this._hasJumpableStepAhead(px, py, pz) || this._isBlockedByStepWall(px, py, pz, steerNode));
        const shouldJump = inFluid || (stepUpNeeded && hasJumpHeadroom(px, py, pz));
        const shouldSneak = this._run.sneakNearGoal && goalDist <= 1.25;

        this._updateLookaheadRotation(steerYaw);

        const dx = targetX - px;
        const dz = targetZ - pz;
        const relYaw = wrapDeg(steerYaw - Number(Player.getYaw()));

        // Only slow down for real multi-block cliff drops or macro 90-deg turns (3-block chord, never 1-block grid diagonals!)
        let nearLedgeOrTurn = isPlannedDrop || isAirborneDrop;
        if (!nearLedgeOrTurn && horizToSteer > 0.25) {
            const dirX = dx / horizToSteer;
            const dirZ = dz / horizToSteer;
            if (hasDropBelow(px + dirX * 1.1, py, pz + dirZ * 1.1, 4)) {
                nearLedgeOrTurn = true;
            }
        }
        if (!nearLedgeOrTurn && this._nodeIndex + 6 < this._path.length) {
            const mid = this._path[this._nodeIndex + 3];
            const far = this._path[this._nodeIndex + 6];
            const v1x = mid.x - node.x;
            const v1z = mid.z - node.z;
            const v2x = far.x - mid.x;
            const v2z = far.z - mid.z;
            const l1 = Math.hypot(v1x, v1z);
            const l2 = Math.hypot(v2x, v2z);
            if (l1 > 1.5 && l2 > 1.5 && (v1x * v2x + v1z * v2z) / (l1 * l2) < 0.25) {
                nearLedgeOrTurn = true;
            }
        }

        const now = Date.now();
        const go = this._keys.pick(now, relYaw, this._run.rotate && !this._face);
        const shouldSprint = this._run.sprint && !(shouldJump && getJumpLimits().level > 0) && go.w && !shouldSneak && !nearLedgeOrTurn && goalDist > 1.8;
        const wanted = Object.assign({ space: shouldJump, shift: shouldSneak, sprint: shouldSprint }, go);
        MovementController.setKeys(this._moveToken, wanted);
        snag.note(now, px, pz, wanted);

        // Pull out AOTE when far enough, and put it away cleanly once close enough to the destination
        this._ensureAoteHeld(goalDist);

        // Occasional AOTE blink along clear corridors (paced by aoteCooldownMs), then put away on approach
        this._tickAoteBlink(px, py, pz, goalDist, onGround, inFluid, nearLedgeOrTurn || shouldSneak || shouldJump);
    }

    _putAwayAote() {
        this._aoteHeldForRun = false;
        this._pendingAoteSlot = -1;
        if (this._hotbarToken) {
            const t = this._hotbarToken;
            this._hotbarToken = null;
            HotbarController.release(t, true);
        }
    }

    _ensureAoteHeld(goalDist) {
        if (!this._config.aoteBlinkEnabled || (this._run && (this._run.fly || !this._run.blink)) || isTeleportBlocked()) {
            if (this._aoteHeldForRun) this._putAwayAote();
            return -1;
        }
        const putAwayDist = Math.max(AOTE_MIN_GOAL_DIST, this._config.aoteMinDist);
        const pullOutDist = putAwayDist + 8;
        const mana = WorldInfo.getCurrentMana();
        const lowMana = mana !== null && mana < 50;
        if (lowMana) {
            if (this._aoteHeldForRun) this._putAwayAote();
            return -1;
        }
        if (this._aoteHeldForRun && goalDist < putAwayDist) {
            this._putAwayAote();
            return -1;
        }
        const remainingNodes = this._path.length - this._nodeIndex;
        if (!this._aoteHeldForRun && (goalDist < pullOutDist || remainingNodes < 14)) {
            return -1;
        }
        const slot = findAoteHotbarSlot();
        if (slot < 0) return -1;
        if (!this._hotbarToken) {
            const ownerId = this._lease.getOwner() || 'Pathfinder';
            const hbPrio = Math.max(55, this._lease.getPriority() + 15);
            this._hotbarToken = HotbarController.acquire(ownerId, hbPrio);
        }
        if (!this._hotbarToken) return -1;
        this._aoteHeldForRun = true;
        if (Player.getHeldItemIndex() !== slot) {
            HotbarController.selectSlot(this._hotbarToken, slot);
        }
        return slot;
    }

    _tickAoteBlink(px, py, pz, goalDist, onGround, inFluid, unsafeNow) {
        if (isTeleportBlocked()) return;
        const now = Date.now();
        // If we switched to AOTE last tick, fire Instant Transmission right now (no sneak, and keep holding AOTE)
        if (this._pendingAoteSlot >= 0) {
            const slot = this._pendingAoteSlot;
            this._pendingAoteSlot = -1;
            if (!unsafeNow && !Player.isSneaking() && Player.getHeldItemIndex() === slot) {
                const rawPlayer = getRawPlayer();
                const curYaw = rawPlayer && typeof rawPlayer.getYRot === 'function' ? Number(rawPlayer.getYRot()) : Number(Player.getYaw());
                const curPitch = rawPlayer && typeof rawPlayer.getXRot === 'function' ? Number(rawPlayer.getXRot()) : Number(Player.getPitch());
                sendUseItemPacket(curYaw, curPitch);
                this._lastAoteBlinkAt = now;
                this._nextAoteBlinkAt = now + this._config.aoteCooldownMs + Math.floor(Math.random() * 200);
            }
            return;
        }

        if (!this._config.aoteBlinkEnabled || unsafeNow || inFluid) return;
        if (!onGround) return;
        if (goalDist < Math.max(AOTE_MIN_GOAL_DIST, this._config.aoteMinDist)) return;
        if (now < (this._nextAoteBlinkAt || 0)) return;

        const mana = WorldInfo.getCurrentMana();
        if (mana !== null && mana < 50) {
            if (this._aoteHeldForRun) this._putAwayAote();
            return;
        }

        const slot = findAoteHotbarSlot();
        if (slot < 0) return;

        // Find a path node ~8..11 blocks ahead along our current forward gaze
        const len = this._path.length;
        let blinkNode = null;
        for (let i = this._nodeIndex + 6; i < Math.min(len, this._nodeIndex + 16); i++) {
            const cand = this._path[i];
            const d = Math.hypot(cand.x + 0.5 - px, cand.y + 1 - py, cand.z + 0.5 - pz);
            if (d >= 7.5 && d <= 12.0) {
                blinkNode = cand;
                if (d >= 8.5) break;
            }
        }
        if (!blinkNode) return;

        // Only blink when our crosshair is ALREADY naturally aligned with the straight path ahead
        const rawPlayer = getRawPlayer();
        const curYaw = rawPlayer && typeof rawPlayer.getYRot === 'function' ? Number(rawPlayer.getYRot()) : Number(Player.getYaw());
        const curPitch = rawPlayer && typeof rawPlayer.getXRot === 'function' ? Number(rawPlayer.getXRot()) : Number(Player.getPitch());
        const dx = blinkNode.x + 0.5 - px;
        const dy = blinkNode.y + 1.5 - (py + 1.62);
        const dz = blinkNode.z + 0.5 - pz;
        const horiz = Math.hypot(dx, dz);
        const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
        const targetPitch = Math.atan2(-dy, horiz) * (180 / Math.PI);
        const yawErr = Math.abs((((targetYaw - curYaw) % 360) + 540) % 360 - 180);
        const pitchErr = Math.abs(targetPitch - curPitch);
        if (yawErr > 9 || pitchErr > 11) return;

        const blinkDist = Math.hypot(dx, dy, dz);
        if (!isAoteLookRayClear(px, py, pz, curYaw, curPitch, blinkDist, blinkNode)) return;

        // Already holding AOTE -> fire immediately; otherwise select AOTE once and fire next tick
        if (Player.getHeldItemIndex() === slot) {
            sendUseItemPacket(curYaw, curPitch);
            this._lastAoteBlinkAt = now;
            this._nextAoteBlinkAt = now + this._config.aoteCooldownMs + Math.floor(Math.random() * 200);
            return;
        }

        const heldSlot = this._ensureAoteHeld(goalDist);
        if (heldSlot === slot) {
            this._pendingAoteSlot = slot;
        }
    }

    _tickFlying() {
        this._advanceNodeIndex();
        const node = this._path[this._nodeIndex];
        if (!node) {
            this._handleLegCompleted('path_end');
            return;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const targetX = node.x + 0.5;
        const targetY = node.y;
        const targetZ = node.z + 0.5;

        this._updateLookaheadRotation();

        const dx = targetX - px;
        const dz = targetZ - pz;
        const dy = targetY - py;
        const relYaw = normalizeAngle(-(Math.atan2(dx, dz) * (180 / Math.PI)) - Number(Player.getYaw()));
        const pressW = relYaw >= -67.5 && relYaw <= 67.5;

        MovementController.setKeys(this._moveToken, {
            w: pressW,
            s: relYaw <= -112.5 || relYaw >= 112.5,
            a: relYaw <= -22.5 && relYaw >= -157.5,
            d: relYaw >= 22.5 && relYaw <= 157.5,
            space: dy > 0.35,
            shift: dy < -0.35,
            sprint: this._run.sprint && pressW,
        });
    }

    _onRender3D() {
        if (!this._run || !this._run.render || !this._config.renderPath || this._path.length < 2) return;
        const splineOffset = this._run.fly ? 0.5 : 2.62;
        const last = this._path[this._path.length - 1];
        if (this._spline.length >= 2) drawFloatingSpline(this._spline, splineOffset, last);
        if (!this._run.fly && this._config.renderLookPoints && this._lookPoints.length > 0) drawLookPoints(this._lookPoints);
    }
}

export const PathfinderService = new PathfinderServiceImpl();
