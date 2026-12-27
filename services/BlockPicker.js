// V6 BlockPicker: switchable block-selection algorithms and aim-point resolvers
// shared by MiningBot, NukerMacro, ForagingBot, PowderMacro, GemstoneMacro, and Rift nukers.

import {
    ClipContext,
    MCBlockPos,
    MCVec3,
    getRawPlayer,
    getRawWorld,
    isAirBlock,
    isWorldReady,
    readVec3
} from '../core/Compat';
import { angleDifference, clampPitch } from '../core/Navigation';
import { ComputeBridge } from './ComputeBridge';

export const BLOCK_PICK_ALGORITHMS = [
    'Mining Continuity',
    'Cluster Density',
    'Nearest Distance',
    'Crosshair Angle',
    'Vein Continuity',
    'Top Down',
    'Bottom Up',
    'Exposed Faces',
    'Line of Sight',
];

export const MODULE_BLOCK_PICK_OPTIONS = ['Global Default'].concat(BLOCK_PICK_ALGORITHMS);

export const AIM_POINT_MODES = [
    'Block Center',
    'Closest Face',
    'Visible Face',
    'Eye-Level Clamped',
];

export const MODULE_AIM_POINT_OPTIONS = ['Global Default'].concat(AIM_POINT_MODES);

const FACE_OFFSETS = [
    { dx: 0.5, dy: 0.96, dz: 0.5, nx: 0, ny: 1, nz: 0 },
    { dx: 0.5, dy: 0.04, dz: 0.5, nx: 0, ny: -1, nz: 0 },
    { dx: 0.5, dy: 0.5, dz: 0.04, nx: 0, ny: 0, nz: -1 },
    { dx: 0.5, dy: 0.5, dz: 0.96, nx: 0, ny: 0, nz: 1 },
    { dx: 0.04, dy: 0.5, dz: 0.5, nx: -1, ny: 0, nz: 0 },
    { dx: 0.96, dy: 0.5, dz: 0.5, nx: 1, ny: 0, nz: 0 },
];

const CARDINAL_NEIGHBORS = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
];

function getEyePos() {
    const raw = getRawPlayer();
    const eye = raw && typeof raw.getEyePosition === 'function' ? readVec3(raw.getEyePosition()) : null;
    if (eye) return eye;
    return {
        x: Number(Player.getX()),
        y: Number(Player.getY()) + 1.62,
        z: Number(Player.getZ()),
    };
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

function countExposedFaces(world, bx, by, bz) {
    if (!world) return 0;
    let exposed = 0;
    for (let i = 0; i < CARDINAL_NEIGHBORS.length; i++) {
        const n = CARDINAL_NEIGHBORS[i];
        if (isPosPassable(world, bx + n[0], by + n[1], bz + n[2])) {
            exposed++;
        }
    }
    return exposed;
}

function isRayUnobstructed(world, rawPlayer, eye, targetX, targetY, targetZ, bx, by, bz) {
    if (!world || !rawPlayer || !ClipContext) return true;
    try {
        const dx = targetX - eye.x;
        const dy = targetY - eye.y;
        const dz = targetZ - eye.z;
        const dist = Math.hypot(dx, dy, dz);
        if (!Number.isFinite(dist) || dist < 1e-4) return false;
        const scale = (dist + 0.08) / dist;
        const from = new MCVec3(eye.x, eye.y, eye.z);
        const to = new MCVec3(eye.x + dx * scale, eye.y + dy * scale, eye.z + dz * scale);
        const ctx = new ClipContext(from, to, ClipContext.Block.OUTLINE, ClipContext.Fluid.NONE, rawPlayer);
        const hit = world.clip(ctx);
        if (!hit) return false;
        const typeStr = typeof hit.getType === 'function' ? String(hit.getType() || '') : '';
        if (typeStr !== 'BLOCK') return false;
        const hitPos = typeof hit.getBlockPos === 'function' ? hit.getBlockPos() : null;
        if (!hitPos) return false;
        return (
            Number(hitPos.getX()) === bx &&
            Number(hitPos.getY()) === by &&
            Number(hitPos.getZ()) === bz
        );
    } catch (error) {
        return true;
    }
}

function angularCostFromPlayer(eye, px, py, pz, curYaw, curPitch) {
    const dx = px - eye.x;
    const dy = py - eye.y;
    const dz = pz - eye.z;
    const horiz = Math.hypot(dx, dz);
    const yaw = Math.atan2(-dx, dz) * (180 / Math.PI);
    const pitch = clampPitch(Math.atan2(-dy, horiz) * (180 / Math.PI));
    return Math.abs(angleDifference(yaw, curYaw)) + Math.abs(pitch - curPitch);
}

class BlockPickerService {
    constructor() {
        this._config = {
            algorithm: 'Mining Continuity',
            aimPointMode: 'Block Center',
            requireLineOfSight: false,
            avoidFeetBlock: true,
            clusterRadius: 2.5,
            distanceWeight: 0.45,
            angleWeight: 0.35,
            veinContinuityBonus: 3.0,
            minYOffset: -2,
            maxYOffset: 5,
            useRustRanking: true,
        };
    }

    configure(patch) {
        if (!patch || typeof patch !== 'object') return;
        if (typeof patch.algorithm === 'string' && BLOCK_PICK_ALGORITHMS.includes(patch.algorithm)) {
            this._config.algorithm = patch.algorithm;
        }
        if (typeof patch.aimPointMode === 'string' && AIM_POINT_MODES.includes(patch.aimPointMode)) {
            this._config.aimPointMode = patch.aimPointMode;
        }
        if (patch.requireLineOfSight !== undefined) this._config.requireLineOfSight = !!patch.requireLineOfSight;
        if (patch.avoidFeetBlock !== undefined) this._config.avoidFeetBlock = !!patch.avoidFeetBlock;
        if (Number.isFinite(patch.clusterRadius)) this._config.clusterRadius = Math.max(1.0, Math.min(5.0, Number(patch.clusterRadius)));
        if (Number.isFinite(patch.distanceWeight)) this._config.distanceWeight = Math.max(0, Math.min(3.0, Number(patch.distanceWeight)));
        if (Number.isFinite(patch.angleWeight)) this._config.angleWeight = Math.max(0, Math.min(3.0, Number(patch.angleWeight)));
        if (Number.isFinite(patch.veinContinuityBonus)) {
            this._config.veinContinuityBonus = Math.max(0, Math.min(10.0, Number(patch.veinContinuityBonus)));
        }
        if (Number.isFinite(patch.minYOffset)) this._config.minYOffset = Math.max(-8, Math.min(2, Math.floor(Number(patch.minYOffset))));
        if (Number.isFinite(patch.maxYOffset)) this._config.maxYOffset = Math.max(0, Math.min(10, Math.floor(Number(patch.maxYOffset))));
        if (patch.useRustRanking !== undefined) this._config.useRustRanking = !!patch.useRustRanking;
    }

    getConfig() {
        return Object.assign({}, this._config);
    }

    resolveAlgorithm(override) {
        if (typeof override === 'string' && override !== 'Global Default' && BLOCK_PICK_ALGORITHMS.includes(override)) {
            return override;
        }
        return this._config.algorithm;
    }

    resolveAimMode(override) {
        if (typeof override === 'string' && override !== 'Global Default' && AIM_POINT_MODES.includes(override)) {
            return override;
        }
        return this._config.aimPointMode;
    }

    hasLineOfSight(block) {
        if (!block || !isWorldReady()) return true;
        const world = getRawWorld();
        const rawPlayer = getRawPlayer();
        const eye = getEyePos();
        const bx = Math.floor(block.x);
        const by = Math.floor(block.y);
        const bz = Math.floor(block.z);
        if (isRayUnobstructed(world, rawPlayer, eye, bx + 0.5, by + 0.5, bz + 0.5, bx, by, bz)) return true;
        for (let i = 0; i < FACE_OFFSETS.length; i++) {
            const f = FACE_OFFSETS[i];
            if (isRayUnobstructed(world, rawPlayer, eye, bx + f.dx, by + f.dy, bz + f.dz, bx, by, bz)) return true;
        }
        return false;
    }

    resolveAimPoint(block, modeOverride) {
        if (!block) return null;
        const bx = Math.floor(block.x);
        const by = Math.floor(block.y);
        const bz = Math.floor(block.z);
        const mode = this.resolveAimMode(modeOverride);

        if (mode === 'Block Center') {
            return { x: bx + 0.5, y: by + 0.5, z: bz + 0.5 };
        }

        const eye = getEyePos();

        if (mode === 'Eye-Level Clamped') {
            const clampedY = Math.max(by + 0.15, Math.min(by + 0.85, eye.y));
            return { x: bx + 0.5, y: clampedY, z: bz + 0.5 };
        }

        if (mode === 'Closest Face') {
            let bestPoint = { x: bx + 0.5, y: by + 0.5, z: bz + 0.5 };
            let bestDist = Infinity;
            for (let i = 0; i < FACE_OFFSETS.length; i++) {
                const f = FACE_OFFSETS[i];
                const fx = bx + f.dx;
                const fy = by + f.dy;
                const fz = bz + f.dz;
                const d = Math.hypot(fx - eye.x, fy - eye.y, fz - eye.z);
                if (d < bestDist) {
                    bestDist = d;
                    bestPoint = { x: fx, y: fy, z: fz };
                }
            }
            return bestPoint;
        }

        // 'Visible Face' — pick closest unobstructed face first; fall back to center probes for thin glass panes
        const world = getRawWorld();
        const rawPlayer = getRawPlayer();
        let bestVisible = null;
        let bestVisDist = Infinity;
        for (let i = 0; i < FACE_OFFSETS.length; i++) {
            const f = FACE_OFFSETS[i];
            const fx = bx + f.dx;
            const fy = by + f.dy;
            const fz = bz + f.dz;
            if (!isRayUnobstructed(world, rawPlayer, eye, fx, fy, fz, bx, by, bz)) continue;
            const d = Math.hypot(fx - eye.x, fy - eye.y, fz - eye.z);
            if (d < bestVisDist) {
                bestVisDist = d;
                bestVisible = { x: fx, y: fy, z: fz };
            }
        }
        if (bestVisible) return bestVisible;
        const centerProbes = [
            { x: bx + 0.5, y: by + 0.5, z: bz + 0.5 },
            { x: bx + 0.5, y: by + 0.25, z: bz + 0.5 },
            { x: bx + 0.5, y: by + 0.75, z: bz + 0.5 },
        ];
        for (let ci = 0; ci < centerProbes.length; ci++) {
            const cp = centerProbes[ci];
            if (isRayUnobstructed(world, rawPlayer, eye, cp.x, cp.y, cp.z, bx, by, bz)) {
                return cp;
            }
        }
        return { x: bx + 0.5, y: by + 0.5, z: bz + 0.5 };
    }

    rankBlocks(candidates, options) {
        if (!Array.isArray(candidates) || candidates.length === 0 || !isWorldReady()) return [];

        const opts = options || {};
        const algo = this.resolveAlgorithm(opts.algorithm);
        const aimMode = this.resolveAimMode(opts.aimPointMode);
        const requireLOS = opts.requireLineOfSight !== undefined ? !!opts.requireLineOfSight : this._config.requireLineOfSight;
        const avoidFeet = opts.avoidFeetBlock !== undefined ? !!opts.avoidFeetBlock : this._config.avoidFeetBlock;
        const reach = Number.isFinite(opts.reach) && opts.reach > 0 ? Number(opts.reach) : 6.0;
        const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : 1;
        const lastBlock = opts.lastBlock || null;
        const minYOff = Number.isFinite(opts.minYOffset) ? opts.minYOffset : this._config.minYOffset;
        const maxYOff = Number.isFinite(opts.maxYOffset) ? opts.maxYOffset : this._config.maxYOffset;

        const eye = getEyePos();
        const feetX = Math.floor(Number(Player.getX()));
        const feetY = Math.floor(Number(Player.getY()));
        const feetZ = Math.floor(Number(Player.getZ()));
        const rawPlayer = getRawPlayer();
        const world = getRawWorld();
        const curYaw = rawPlayer && typeof rawPlayer.getYRot === 'function' ? Number(rawPlayer.getYRot()) : Number(Player.getYaw());
        const curPitch = rawPlayer && typeof rawPlayer.getXRot === 'function' ? Number(rawPlayer.getXRot()) : Number(Player.getPitch());

        // Filter candidates by reach, Y bounds, and feet-block protection
        const filtered = [];
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (!c) continue;
            const bx = Math.floor(c.x);
            const by = Math.floor(c.y);
            const bz = Math.floor(c.z);
            if (avoidFeet && bx === feetX && bz === feetZ && (by === feetY - 1 || by === feetY - 2)) {
                continue;
            }
            const yRel = by - feetY;
            if (yRel < minYOff || yRel > maxYOff) continue;

            const dist = Math.hypot(bx + 0.5 - eye.x, by + 0.5 - eye.y, bz + 0.5 - eye.z);
            if (dist > reach) continue;
            filtered.push({
                x: bx,
                y: by,
                z: bz,
                dist,
                bonus: Number.isFinite(c.bonus) ? Number(c.bonus) : 0,
            });
        }

        if (filtered.length === 0) return [];

        // Fast native Rust path for Cluster Density when candidate set is large (blend with crosshair/vein continuity so it never snaps back & forth)
        if (algo === 'Cluster Density' && this._config.useRustRanking && filtered.length >= 12 && ComputeBridge.isConnected()) {
            const ranked = ComputeBridge.rankBlocksSync(eye.x, eye.y, eye.z, reach, filtered);
            if (ranked && ranked.length > 0) {
                const reweighted = [];
                const angleW = this._config.angleWeight;
                const veinBonus = this._config.veinContinuityBonus;
                for (let i = 0; i < ranked.length; i++) {
                    const r = ranked[i];
                    const angCost = angularCostFromPlayer(eye, r.x + 0.5, r.y + 0.5, r.z + 0.5, curYaw, curPitch);
                    let adj = r.score - (angCost / 45.0) * (angleW * 1.4);
                    if (lastBlock && veinBonus > 0) {
                        const dLast = Math.hypot(r.x - lastBlock.x, r.y - lastBlock.y, r.z - lastBlock.z);
                        if (dLast <= 1.8) adj += veinBonus * 1.1;
                        else if (dLast <= 3.0) adj += veinBonus * 0.45;
                    }
                    reweighted.push({ x: r.x, y: r.y, z: r.z, score: adj });
                }
                reweighted.sort((a, b) => b.score - a.score);

                const out = [];
                for (let i = 0; i < reweighted.length; i++) {
                    const r = reweighted[i];
                    if (requireLOS && !this.hasLineOfSight(r)) continue;
                    out.push({
                        x: r.x,
                        y: r.y,
                        z: r.z,
                        dist: Math.hypot(r.x + 0.5 - eye.x, r.y + 0.5 - eye.y, r.z + 0.5 - eye.z),
                        score: r.score,
                        aimPoint: this.resolveAimPoint(r, aimMode),
                    });
                    if (out.length >= limit) break;
                }
                if (out.length > 0) return out;
            }
        }

        const clusterR2 = this._config.clusterRadius * this._config.clusterRadius;
        const distW = this._config.distanceWeight;
        const angleW = this._config.angleWeight;
        const veinBonus = this._config.veinContinuityBonus;
        const needCluster = algo === 'Cluster Density';
        const needExposed = algo === 'Exposed Faces';
        const needLosScore = algo === 'Line of Sight';

        const scored = [];
        for (let i = 0; i < filtered.length; i++) {
            const c = filtered[i];
            const angCost = angularCostFromPlayer(eye, c.x + 0.5, c.y + 0.5, c.z + 0.5, curYaw, curPitch);
            const normAngle = angCost / 45.0; // ~0..4
            let score = c.bonus;

            if (algo === 'Mining Continuity') {
                // Keeps a smooth human mining rhythm: strongly favors blocks right next to the last mined block
                // or closest to the current crosshair, with a gentle same-layer flow tie-breaker.
                score = c.bonus * 0.6 - normAngle * (3.2 + angleW * 1.2) - c.dist * (0.25 + distW * 0.25);
                if (lastBlock) {
                    const dLast = Math.hypot(c.x - lastBlock.x, c.y - lastBlock.y, c.z - lastBlock.z);
                    if (dLast <= 1.15) score += 7.5 + veinBonus * 1.4;
                    else if (dLast <= 1.85) score += 5.2 + veinBonus * 1.0;
                    else if (dLast <= 2.75) score += 2.4 + veinBonus * 0.45;
                    else score -= (dLast - 2.5) * 1.1;
                    if (c.y === lastBlock.y && dLast <= 2.75) score += 0.8;
                }
            } else if (needCluster) {
                let neighbors = 0;
                for (let j = 0; j < filtered.length; j++) {
                    if (j === i) continue;
                    const o = filtered[j];
                    const dx = o.x - c.x;
                    const dy = o.y - c.y;
                    const dz = o.z - c.z;
                    if (dx * dx + dy * dy + dz * dz <= clusterR2) neighbors++;
                }
                score += neighbors * 1.15 - c.dist * distW - normAngle * (angleW * 0.5);
            } else if (algo === 'Nearest Distance') {
                score += -c.dist * (1.2 + distW) - normAngle * (angleW * 0.25);
            } else if (algo === 'Crosshair Angle') {
                score += -normAngle * (2.5 + angleW) - c.dist * (distW * 0.5);
            } else if (algo === 'Vein Continuity') {
                score += -c.dist * distW - normAngle * (angleW * 0.4);
                if (lastBlock) {
                    const dLast = Math.hypot(c.x - lastBlock.x, c.y - lastBlock.y, c.z - lastBlock.z);
                    if (dLast <= 1.8) score += veinBonus * 2.0;
                    else if (dLast <= 3.0) score += veinBonus;
                    else score -= dLast * 0.35;
                }
            } else if (algo === 'Top Down') {
                score += c.y * 2.2 - c.dist * distW - normAngle * (angleW * 0.2);
            } else if (algo === 'Bottom Up') {
                score += -c.y * 2.2 - c.dist * distW - normAngle * (angleW * 0.2);
            } else if (needExposed) {
                const exposed = countExposedFaces(world, c.x, c.y, c.z);
                score += exposed * 1.8 - c.dist * distW - normAngle * (angleW * 0.3);
            } else if (needLosScore) {
                const visible = this.hasLineOfSight(c);
                score += (visible ? 12.0 : -12.0) - c.dist * distW - normAngle * angleW;
            }

            // Small continuity tie-breaker even on non-vein modes when bonus > 0
            if (algo !== 'Vein Continuity' && algo !== 'Mining Continuity' && lastBlock && veinBonus > 0) {
                const dLast = Math.hypot(c.x - lastBlock.x, c.y - lastBlock.y, c.z - lastBlock.z);
                if (dLast <= 1.8) score += veinBonus * 0.25;
            }

            scored.push({
                x: c.x,
                y: c.y,
                z: c.z,
                dist: c.dist,
                score,
            });
        }

        scored.sort((a, b) => b.score - a.score);

        const out = [];
        for (let i = 0; i < scored.length; i++) {
            const item = scored[i];
            if (requireLOS && !this.hasLineOfSight(item)) continue;
            item.aimPoint = this.resolveAimPoint(item, aimMode);
            out.push(item);
            if (out.length >= limit) break;
        }
        return out;
    }

    pickBlock(candidates, options) {
        const opts = Object.assign({}, options || {}, { limit: 1 });
        const ranked = this.rankBlocks(candidates, opts);
        return ranked.length > 0 ? ranked[0] : null;
    }
}

export const BlockPicker = new BlockPickerService();
