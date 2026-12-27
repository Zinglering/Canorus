// V6 NukerController: 100% main-thread, single-owner lease-protected block breaking controller.
// Eliminates off-thread setTimeout sequenced packets, sends ABORT_DESTROY_BLOCK on cancellation,
// and cleans up deterministically on worldUnload and gameUnload.

import {
    Direction,
    MCBlockPos,
    ServerboundPlayerActionPacketAction,
    getRawPlayer,
    getRawWorld,
    isWorldReady,
    readVec3,
    sendPlayerActionPacket,
    sendSwingPacket
} from '../core/Compat';
import { createLeaseManager } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';

const DEFAULT_MAX_REACH = 6;
const CARDINAL_DIRECTIONS = [
    Direction.UP,
    Direction.DOWN,
    Direction.NORTH,
    Direction.SOUTH,
    Direction.EAST,
    Direction.WEST,
];

function toBlockPosTuple(coords) {
    if (!coords) return null;
    if (Array.isArray(coords) && coords.length >= 3) {
        return [Math.floor(coords[0]), Math.floor(coords[1]), Math.floor(coords[2])];
    }
    const x = typeof coords.getX === 'function' ? coords.getX() : coords.x;
    const y = typeof coords.getY === 'function' ? coords.getY() : coords.y;
    const z = typeof coords.getZ === 'function' ? coords.getZ() : coords.z;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return [Math.floor(x), Math.floor(y), Math.floor(z)];
}

export function createMCBlockPos(coords) {
    const tuple = toBlockPosTuple(coords);
    return tuple ? new MCBlockPos(tuple[0], tuple[1], tuple[2]) : null;
}

export function closestFaceDirection(coords) {
    const player = getRawPlayer();
    const eye = readVec3(player?.getEyePosition?.());
    const tuple = toBlockPosTuple(coords);
    if (!eye || !tuple) return Direction.UP;

    let bestFace = Direction.UP;
    let bestDistSq = Infinity;
    for (let i = 0; i < CARDINAL_DIRECTIONS.length; i++) {
        const face = CARDINAL_DIRECTIONS[i];
        const fx = tuple[0] + 0.5 + face.getStepX() * 0.5;
        const fy = tuple[1] + 0.5 + face.getStepY() * 0.5;
        const fz = tuple[2] + 0.5 + face.getStepZ() * 0.5;
        const dx = eye.x - fx;
        const dy = eye.y - fy;
        const dz = eye.z - fz;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestFace = face;
        }
    }
    return bestFace;
}

export function isBlockWithinReach(coords, maxReach) {
    const player = getRawPlayer();
    const eye = readVec3(player?.getEyePosition?.());
    const tuple = toBlockPosTuple(coords);
    if (!eye || !tuple) return false;
    const limit = Number.isFinite(maxReach) && maxReach > 0 ? maxReach : DEFAULT_MAX_REACH;
    const cx = Math.max(tuple[0], Math.min(eye.x, tuple[0] + 1));
    const cy = Math.max(tuple[1], Math.min(eye.y, tuple[1] + 1));
    const cz = Math.max(tuple[2], Math.min(eye.z, tuple[2] + 1));
    return Math.hypot(eye.x - cx, eye.y - cy, eye.z - cz) <= limit;
}

function getBlockBreakProgressPerTick(mcPos) {
    const world = getRawWorld();
    const player = getRawPlayer();
    if (!world || !player || !mcPos) return 0;
    try {
        const state = world.getBlockState(mcPos);
        return state ? Number(state.getDestroyProgress(player, world, mcPos)) || 0 : 0;
    } catch (error) {
        return 0;
    }
}

class NukerControllerService {
    constructor() {
        this._queue = [];
        this._activeBreak = null;
        this._swingTicksLeft = 0;

        this._lease = createLeaseManager('nuker', (event) => {
            if (event !== 'acquired') {
                this._abortCurrentBreak(true);
                this._queue = [];
                this._swingTicksLeft = 0;
                this._syncTick();
            }
        });

        this._tickResources = createResourceTracker('NukerControllerTick');
        this._tickResources.on('tick', () => this._onTick());

        this._lifecycleResources = createResourceTracker('NukerControllerLifecycle');
        this._lifecycleResources.on('worldUnload', () => this._handleWorldUnload());
        this._lifecycleResources.onCleanup(() => this._handleWorldUnload());
        this._lifecycleResources.activate();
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

    isBusy() {
        return this._activeBreak !== null || this._queue.length > 0 || this._swingTicksLeft > 0;
    }

    queueBreak(token, coords, options) {
        if (!this._lease.isOwner(token) || !isWorldReady()) return false;
        const tuple = toBlockPosTuple(coords);
        if (!tuple) return false;
        const opts = options || {};
        this._queue.push({
            tuple,
            vanilla: opts.vanilla === true,
            reach: Number.isFinite(opts.reach) && opts.reach > 0 ? opts.reach : DEFAULT_MAX_REACH,
            swingTicks: Number.isFinite(opts.swingTicks) && opts.swingTicks > 0 ? Math.floor(opts.swingTicks) : 1,
            onBreakComplete: typeof opts.onBreakComplete === 'function' ? opts.onBreakComplete : null,
        });
        this._syncTick();
        return true;
    }

    cancelAll(token) {
        if (!this._lease.isOwner(token)) return false;
        this._abortCurrentBreak(true);
        this._queue = [];
        this._swingTicksLeft = 0;
        this._syncTick();
        return true;
    }

    _syncTick() {
        const needed = this.isBusy();
        if (needed && !this._tickResources.isActive()) this._tickResources.activate();
        else if (!needed && this._tickResources.isActive()) this._tickResources.deactivate();
    }

    _abortCurrentBreak(sendAbortPacket) {
        if (!this._activeBreak) return;
        const current = this._activeBreak;
        this._activeBreak = null;
        if (sendAbortPacket && isWorldReady()) {
            try {
                sendPlayerActionPacket(
                    ServerboundPlayerActionPacketAction.ABORT_DESTROY_BLOCK,
                    current.mcPos,
                    closestFaceDirection(current.tuple)
                );
            } catch (error) {}
        }
    }

    _onTick() {
        if (!isWorldReady() || !this._lease.getOwner()) {
            this._abortCurrentBreak(false);
            this._queue = [];
            this._swingTicksLeft = 0;
            this._syncTick();
            return;
        }

        if (this._activeBreak) {
            const cur = this._activeBreak;
            if (!isBlockWithinReach(cur.tuple, cur.reach)) {
                this._abortCurrentBreak(true);
            } else {
                cur.progress += getBlockBreakProgressPerTick(cur.mcPos);
                if (cur.progress >= 1) {
                    sendPlayerActionPacket(
                        ServerboundPlayerActionPacketAction.STOP_DESTROY_BLOCK,
                        cur.mcPos,
                        closestFaceDirection(cur.tuple)
                    );
                    this._activeBreak = null;
                    if (cur.onBreakComplete) {
                        try {
                            cur.onBreakComplete(cur.tuple);
                        } catch (error) {}
                    }
                }
                sendSwingPacket();
            }
            this._syncTick();
            return;
        }

        if (this._queue.length > 0) {
            const next = this._queue.shift();
            if (isBlockWithinReach(next.tuple, next.reach)) {
                const mcPos = new MCBlockPos(next.tuple[0], next.tuple[1], next.tuple[2]);
                const facing = closestFaceDirection(next.tuple);
                const progressPerTick = next.vanilla ? getBlockBreakProgressPerTick(mcPos) : 0;
                if (!next.vanilla || progressPerTick > 0) {
                    sendPlayerActionPacket(ServerboundPlayerActionPacketAction.START_DESTROY_BLOCK, mcPos, facing);
                    sendSwingPacket();
                    if (next.vanilla) {
                        this._activeBreak = {
                            mcPos,
                            tuple: next.tuple,
                            reach: next.reach,
                            progress: 0,
                            onBreakComplete: next.onBreakComplete,
                        };
                    } else {
                        this._swingTicksLeft = Math.max(0, next.swingTicks - 1);
                    }
                }
            }
            this._syncTick();
            return;
        }

        if (this._swingTicksLeft > 0) {
            this._swingTicksLeft--;
            sendSwingPacket();
        }
        this._syncTick();
    }

    _handleWorldUnload() {
        this._abortCurrentBreak(false);
        this._queue = [];
        this._swingTicksLeft = 0;
        this._lease.forceReleaseAll('worldUnload');
        this._syncTick();
    }
}

export const NukerController = new NukerControllerService();
