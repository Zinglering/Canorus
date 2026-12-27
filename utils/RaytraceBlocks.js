// V6 voxel raytracer built on Compat.isAirBlock() (handles air, cave_air, void_air on MC 26.2+).

import { getRawPlayer, isAirBlock, isWorldReady, readVec3 } from '../core/Compat';

export class Vector3 {
    constructor(x, y, z) {
        this.x = Number.isFinite(x) ? x : 0;
        this.y = Number.isFinite(y) ? y : 0;
        this.z = Number.isFinite(z) ? z : 0;
    }

    getComponents() {
        return [this.x, this.y, this.z];
    }

    add(other) {
        if (other instanceof Vector3) {
            return new Vector3(this.x + other.x, this.y + other.y, this.z + other.z);
        }
        if (Array.isArray(other)) {
            return new Vector3(this.x + other[0], this.y + other[1], this.z + other[2]);
        }
        return new Vector3(this.x + Number(other.x || 0), this.y + Number(other.y || 0), this.z + Number(other.z || 0));
    }

    getLength() {
        return Math.hypot(this.x, this.y, this.z);
    }

    normalize() {
        const len = this.getLength();
        if (len === 0) return new Vector3(0, 0, 0);
        return new Vector3(this.x / len, this.y / len, this.z / len);
    }

    multiply(factor) {
        return new Vector3(this.x * factor, this.y * factor, this.z * factor);
    }
}

export function getPlayerEyeCoords(sneakOffset) {
    const player = getRawPlayer();
    if (!player) return null;
    if (sneakOffset === true) {
        return [Number(Player.getX()), Number(Player.getY()) + 1.27, Number(Player.getZ())];
    }
    const eye = readVec3(player.getEyePosition?.());
    if (!eye) return null;
    return [eye.x, eye.y, eye.z];
}

export function getPlayerLookVec() {
    const player = getRawPlayer();
    if (!player) return null;
    const look = readVec3(typeof player.getViewVector === 'function' ? player.getViewVector(1.0) : null);
    if (!look) return null;
    return new Vector3(look.x, look.y, look.z);
}

function toTriple(pos) {
    if (!pos) return null;
    if (Array.isArray(pos) && pos.length >= 3) {
        const x = Number(pos[0]);
        const y = Number(pos[1]);
        const z = Number(pos[2]);
        return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
    }
    const vec = readVec3(pos);
    return vec ? [vec.x, vec.y, vec.z] : null;
}

function toVector3(dir) {
    if (!dir) return null;
    if (dir instanceof Vector3) return dir;
    if (Array.isArray(dir) && dir.length >= 3) return new Vector3(Number(dir[0]), Number(dir[1]), Number(dir[2]));
    const vec = readVec3(dir);
    return vec ? new Vector3(vec.x, vec.y, vec.z) : null;
}

export function traverseVoxels(start, end, options) {
    const opts = options || {};
    const blockCheckFunc = typeof opts.blockCheckFunc === 'function' ? opts.blockCheckFunc : null;
    const returnWhenTrue = opts.returnWhenTrue === true;
    const stopWhenNotAir = opts.stopWhenNotAir === true;
    const returnIntersection = opts.returnIntersection === true;

    if (!isWorldReady()) return returnWhenTrue ? null : [];

    const s = toTriple(start);
    const e = toTriple(end);
    if (!s || !e) return returnWhenTrue ? null : [];

    const dx = e[0] - s[0];
    const dy = e[1] - s[1];
    const dz = e[2] - s[2];
    const direction = [dx, dy, dz];
    const step = [Math.sign(dx), Math.sign(dy), Math.sign(dz)];
    const tDelta = [
        dx === 0 ? Number.MAX_VALUE : Math.abs(1 / dx),
        dy === 0 ? Number.MAX_VALUE : Math.abs(1 / dy),
        dz === 0 ? Number.MAX_VALUE : Math.abs(1 / dz),
    ];

    const tMax = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        if (tDelta[i] === Number.MAX_VALUE) {
            tMax[i] = Number.MAX_VALUE;
        } else {
            const voxel = Math.floor(s[i]);
            const distToBoundary = step[i] > 0 ? voxel + 1 - s[i] : s[i] - voxel;
            tMax[i] = distToBoundary * tDelta[i];
        }
    }

    const currentPos = [Math.floor(s[0]), Math.floor(s[1]), Math.floor(s[2])];
    const endPos = [Math.floor(e[0]), Math.floor(e[1]), Math.floor(e[2])];
    let intersectionPoint = [s[0], s[1], s[2]];

    const path = [];
    let iters = 0;
    const maxIters = Math.min(1000, Math.ceil(Math.abs(dx) + Math.abs(dy) + Math.abs(dz)) + 10);

    while (iters < maxIters) {
        iters++;

        const currentBlock = World.getBlockAt(currentPos[0], currentPos[1], currentPos[2]);
        if (!currentBlock || !currentBlock.type) {
            return returnWhenTrue ? null : path;
        }

        if (blockCheckFunc && blockCheckFunc(currentBlock)) {
            if (returnWhenTrue) {
                const hit = [currentPos[0], currentPos[1], currentPos[2]];
                return returnIntersection ? { hit, intersection: intersectionPoint } : hit;
            }
        }

        if (stopWhenNotAir && !isAirBlock(currentBlock)) {
            const hit = [currentPos[0], currentPos[1], currentPos[2]];
            if (returnIntersection) return { hit, intersection: intersectionPoint };
            return returnWhenTrue ? hit : [hit];
        }

        path.push([currentPos[0], currentPos[1], currentPos[2]]);

        if (currentPos[0] === endPos[0] && currentPos[1] === endPos[1] && currentPos[2] === endPos[2]) break;

        let minIndex = 0;
        if (tMax[1] < tMax[minIndex]) minIndex = 1;
        if (tMax[2] < tMax[minIndex]) minIndex = 2;

        if (returnIntersection) {
            const t = tMax[minIndex];
            intersectionPoint = [s[0] + t * dx, s[1] + t * dy, s[2] + t * dz];
        }

        tMax[minIndex] += tDelta[minIndex];
        currentPos[minIndex] += step[minIndex];
    }

    return returnWhenTrue ? null : path;
}

export function raytraceBlocks(startPos, directionVector, distance, blockCheckFunc, returnWhenTrue, stopWhenNotAir) {
    const dist = Number.isFinite(distance) && distance > 0 ? distance : 60;
    const retTrue = returnWhenTrue === true;
    const stopNonAir = stopWhenNotAir !== false;

    const start = toTriple(startPos) || getPlayerEyeCoords(false);
    const dir = toVector3(directionVector) || getPlayerLookVec();
    if (!start || !dir) return retTrue ? null : [];

    const normalized = dir.normalize();
    if (normalized.getLength() === 0) return retTrue ? null : [];

    const endVec = normalized.multiply(dist).add(new Vector3(start[0], start[1], start[2]));
    return traverseVoxels(start, endVec.getComponents(), {
        blockCheckFunc,
        returnWhenTrue: retTrue,
        stopWhenNotAir: stopNonAir,
        returnIntersection: false,
    });
}
