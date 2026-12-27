// Stateless spline & look-point generator + postRenderWorld drawing helpers (no shared global cache).

import { MCBlockPos, MCVec3, getRawWorld, isWorldReady } from '../core/Compat';
import { ComputeBridge } from '../services/ComputeBridge';
import { EliteVisuals } from '../services/EliteVisuals';

const MIN_LOOK_POINT_SPACING_SQ = 0.8 * 0.8;
const MAX_GAP_DISTANCE = 12;
const OUTWARD_OFFSET_STRENGTH = 1.2;

export function generateSpline(nodes, tolerance) {
    if (!nodes || nodes.length < 2) return [];
    const tol = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 10;

    if (nodes.length >= 16 && ComputeBridge.isConnected()) {
        const res = ComputeBridge.computeSplineSync(nodes, tol, 1.2, 8);
        if (res && res.spline.length >= 2) return res.spline;
    }

    const raw = [];
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        raw.push({
            x: Number(node.x !== undefined ? node.x : node[0]),
            y: Number(node.y !== undefined ? node.y : node[1]),
            z: Number(node.z !== undefined ? node.z : node[2]),
        });
    }

    const simplified = [raw[0]];
    for (let i = 1; i < raw.length - 1; i++) {
        const previous = simplified[simplified.length - 1];
        const point = raw[i];
        if (Math.hypot(point.x - previous.x, point.y - previous.y, point.z - previous.z) > tol) {
            simplified.push(point);
        }
    }
    simplified.push(raw[raw.length - 1]);

    const path = [];
    for (let i = 0; i < simplified.length - 1; i++) {
        const start = simplified[i];
        const end = simplified[i + 1];
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const dz = end.z - start.z;
        const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.4));
        for (let step = 0; step < steps; step++) {
            path.push({
                x: start.x + (dx * step) / steps,
                y: start.y + (dy * step) / steps,
                z: start.z + (dz * step) / steps,
            });
        }
    }
    path.push(simplified[simplified.length - 1]);
    return path;
}

function isPointInsideBlock(point) {
    try {
        const world = getRawWorld();
        if (!world) return false;
        const pos = new MCBlockPos(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z));
        const state = world.getBlockState(pos);
        return !!state && !state.getCollisionShape(world, pos).isEmpty();
    } catch (error) {
        return false;
    }
}

function adjustLookPoint(point, node) {
    if (!isPointInsideBlock(point)) return point;
    const unoffset = { x: node.x, y: point.y, z: node.z };
    if (!isPointInsideBlock(unoffset)) return unoffset;
    const lowered = { x: node.x, y: point.y - 0.5, z: node.z };
    return isPointInsideBlock(lowered) ? unoffset : lowered;
}

function appendLookPoint(points, point) {
    const last = points.length > 0 ? points[points.length - 1] : null;
    if (!last) {
        points.push(point);
        return;
    }
    const dx = point.x - last.x;
    const dz = point.z - last.z;
    if (dx * dx + dz * dz < MIN_LOOK_POINT_SPACING_SQ) points[points.length - 1] = point;
    else points.push(point);
}

export function createLookPoints(path, minInterval, maxInterval) {
    if (!path || path.length < 2) return [];
    const minInt = Number.isFinite(minInterval) && minInterval > 0 ? minInterval : 1.2;
    const maxInt = Number.isFinite(maxInterval) && maxInterval > 0 ? maxInterval : 8;

    const points = [{ x: path[0].x, y: path[0].y + 2.62, z: path[0].z }];
    let lastPlaced = path[0];
    let lastDirection = null;

    for (let i = 1; i < path.length - 1; i++) {
        const current = path[i];
        const distance = Math.hypot(current.x - lastPlaced.x, current.y - lastPlaced.y, current.z - lastPlaced.z);
        const previous = path[Math.max(0, i - 4)];
        const next = path[Math.min(path.length - 1, i + 4)];
        const before = { x: current.x - previous.x, z: current.z - previous.z };
        const after = { x: next.x - current.x, z: next.z - current.z };
        const beforeLen = Math.hypot(before.x, before.z);
        const afterLen = Math.hypot(after.x, after.z);

        let curvature = 0;
        let offsetX = 0;
        let offsetZ = 0;

        if (beforeLen > 0.05 && afterLen > 0.05) {
            const dot = (before.x * after.x + before.z * after.z) / (beforeLen * afterLen);
            curvature = Math.min(Math.acos(Math.max(-1, Math.min(1, dot))) / (Math.PI / 2.5), 1);
            const dir = before.x * after.z - before.z * after.x > 0 ? 1 : -1;
            const fwdX = before.x / beforeLen + after.x / afterLen;
            const fwdZ = before.z / beforeLen + after.z / afterLen;
            const fwdLen = Math.hypot(fwdX, fwdZ);
            if (fwdLen > 0.01) {
                offsetX = -(fwdZ / fwdLen) * dir * curvature * OUTWARD_OFFSET_STRENGTH;
                offsetZ = (fwdX / fwdLen) * dir * curvature * OUTWARD_OFFSET_STRENGTH;
            }
        }

        if (distance < maxInt - curvature * (maxInt - minInt)) continue;
        const fwdX = current.x - lastPlaced.x;
        const fwdZ = current.z - lastPlaced.z;
        const fwdLen = Math.hypot(fwdX, fwdZ);
        if (lastDirection && fwdLen > 0.1 && distance < MAX_GAP_DISTANCE) {
            const dot = (fwdX * lastDirection.x + fwdZ * lastDirection.z) / fwdLen;
            if (dot < 0.4) continue;
        }

        appendLookPoint(points, adjustLookPoint({ x: current.x + offsetX, y: current.y + 2.62, z: current.z + offsetZ }, current));
        lastPlaced = current;
        if (fwdLen > 0.1) lastDirection = { x: fwdX / fwdLen, z: fwdZ / fwdLen };
    }

    const end = path[path.length - 1];
    appendLookPoint(points, { x: end.x, y: end.y + 2.62, z: end.z });
    return points;
}

export function drawLookPoints(lookPoints) {
    if (!isWorldReady() || !Array.isArray(lookPoints) || lookPoints.length === 0) return;
    const px = Number(Player.getX());
    const pz = Number(Player.getZ());
    const positions = [];
    for (let i = 0; i < lookPoints.length; i++) {
        const pt = lookPoints[i];
        if (Math.abs(pt.x - px) < 64 && Math.abs(pt.z - pz) < 64) {
            positions.push(new MCVec3(pt.x, pt.y + 0.2, pt.z));
        }
    }
    if (positions.length > 0) {
        const pal = EliteVisuals.getPalette();
        Render3D.drawSizedBoxes(positions, 0.26, 0.26, 0.26, pal.halo3D, true, 1.2, true);
    }
}

export function drawFloatingSpline(path, yOffset, destination, opts) {
    if (!isWorldReady() || !Array.isArray(path) || path.length < 2) return;
    EliteVisuals.drawNeonPath(path, yOffset, destination, opts);
}
