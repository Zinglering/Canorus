// Port of FloorIsLavaHandler.java: find the course's pressure plates and finish, visit checkpoints in order,
// and move with the Canorus parkour pathfinder.

import { createScan } from '../mod/scan';
import { pick } from '../mod/util';

export function cluster(points, radius) {
    const groups = [];
    points.forEach((p) => {
        const g = groups.find((c) => Math.hypot(c.x - p.x, c.z - p.z) <= radius && Math.abs(c.y - p.y) <= 2);
        if (!g) return groups.push({ x: p.x, y: p.y, z: p.z, n: 1 });
        g.x = (g.x * g.n + p.x) / (g.n + 1);
        g.z = (g.z * g.n + p.z) / (g.n + 1);
        g.n++;
    });
    return groups;
}

export const flatKey = (p) => Math.floor(p.x) + ',' + Math.floor(p.z);
export const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// A strip running forward from spawn, wide enough for the course.
const strip = (s) => (k) => {
    const a = s.spawn;
    const b = { x: a.x + s.fwd.x * 140, z: a.z + s.fwd.z * 140 };
    const y = Math.floor(k.me().y);
    return {
        x0: Math.floor(Math.min(a.x, b.x) - 7),
        x1: Math.floor(Math.max(a.x, b.x) + 7),
        y0: Math.max(k.floorY, y - 14),
        y1: y + 24,
        z0: Math.floor(Math.min(a.z, b.z) - 7),
        z1: Math.floor(Math.max(a.z, b.z) + 7),
    };
};

function classify(k, x, y, z) {
    const b = k.block(x, y, z);
    if (b === 'air') return null;
    const open = () => k.passable(x, y + 1, z) && k.passable(x, y + 2, z);
    const at = (kind, up) => ({ kind, x: x + 0.5, y: y + up, z: z + 0.5 });
    if (b === 'light_weighted_pressure_plate') return at('gold', 0);
    if (b === 'heavy_weighted_pressure_plate') return at('iron', 0);
    if (b.endsWith('_pressure_plate')) return at('other', 0);
    if (b === 'chiseled_stone_bricks' && open()) return at('chiseled', 1);
    if ((b === 'gold_block' || b === 'emerald_block') && open()) return at('strip', 1);
    return null;
}

function plan(s, hits) {
    const kinds = (name) => cluster(hits.filter((h) => h.kind === name), 4);
    const furthest = (list, min) => pick(list, (p) => (dist3(s.spawn, p) > min ? dist3(s.spawn, p) : null));
    let checkpoints = [];
    let finish = null;
    const gold = kinds('gold');
    if (gold.length) {
        finish = furthest(gold, -1);
        checkpoints = gold.filter((g) => g !== finish && dist3(g, finish) > 5);
    }
    checkpoints = checkpoints.concat(kinds('iron'));
    const other = kinds('other');
    if (!finish && !checkpoints.length && other.length) {
        finish = furthest(other, -1);
        checkpoints = other.filter((p) => p !== finish);
    }
    if (!finish) finish = pick(kinds('chiseled'), (c) => (dist3(s.spawn, c) >= 12 ? (c.x - s.spawn.x) * s.fwd.x + (c.z - s.spawn.z) * s.fwd.z : null));
    if (!finish) finish = furthest(kinds('strip'), 8);

    // Visit order: nearest next, starting from spawn.
    const ordered = [];
    let from = s.spawn;
    while (checkpoints.length) {
        const next = pick(checkpoints, (c) => -dist3(from, c));
        ordered.push(next);
        checkpoints.splice(checkpoints.indexOf(next), 1);
        from = next;
    }
    ordered.filter((c) => Math.hypot(s.spawn.x - c.x, s.spawn.z - c.z) < 3.5 && Math.abs(s.spawn.y - c.y) < 2).forEach((c) => s.visited.add(flatKey(c)));
    s.finish = finish || s.finish;
    if (ordered.length) s.checkpoints = ordered;
}

// With nothing marked in sight, make for the furthest standable spot down the course.
function forward(k, s, m) {
    const py = Math.floor(m.y);
    let best = null;
    let score = -Infinity;
    for (let d = 8; d <= 42; d += 2) {
        for (let lat = -12; lat <= 12; lat += 2) {
            const x = Math.floor(m.x + s.fwd.x * d - s.fwd.z * lat);
            const z = Math.floor(m.z + s.fwd.z * d + s.fwd.x * lat);
            for (let y = py + 8; y >= py - 8; y--) {
                if (k.passable(x, y - 1, z) || k.block(x, y - 1, z) === 'lava' || !k.passable(x, y, z) || !k.passable(x, y + 1, z)) continue;
                const value = d * 2 - Math.abs(lat) * 0.65 - Math.abs(y - py) * 0.4;
                if (value > score) {
                    score = value;
                    best = { x: x + 0.5, y, z: z + 0.5 };
                }
                break;
            }
        }
    }
    return best;
}

export const floorIsLavaGame = {
    names: ['the floor is lava', 'floor is lava'],
    start: (k, s) => {
        const m = k.me();
        const r = (m.yaw * Math.PI) / 180;
        s.spawn = { x: m.x, y: m.y, z: m.z };
        s.fwd = { x: -Math.sin(r), z: Math.cos(r) };
        s.checkpoints = [];
        s.visited = new Set();
        s.finish = null;
        s.fallback = null;
        s.done = false;
        s.last = m;
        s.scan = createScan(strip(s), classify);
    },
    chat: (k, s, message) => {
        if (!message.toLowerCase().includes('checkpoint')) return;
        const m = k.me();
        s.checkpoints.filter((c) => Math.hypot(m.x - c.x, m.z - c.z) <= 4.5).forEach((c) => s.visited.add(flatKey(c)));
    },
    tick: (k, s) => {
        if (s.done) return k.keys({});
        const m = k.me();
        // Sent back to a checkpoint: forget the old path.
        if (dist3(m, s.last) > 8) {
            k.stopPath();
            s.fallback = null;
        }
        s.last = m;
        const hits = s.scan.step(k);
        if (hits) plan(s, hits);
        if (s.finish && Math.hypot(m.x - s.finish.x, m.z - s.finish.z) < 1.6 && Math.abs(m.y - s.finish.y) < 1.8) {
            s.done = true;
            return k.keys({});
        }
        s.checkpoints.filter((c) => Math.hypot(m.x - c.x, m.z - c.z) <= 2.2 && Math.abs(m.y - c.y) <= 2.2).forEach((c) => s.visited.add(flatKey(c)));
        let goal = s.checkpoints.find((c) => !s.visited.has(flatKey(c))) || s.finish;
        if (!goal) {
            if (!s.fallback || Math.hypot(m.x - s.fallback.x, m.z - s.fallback.z) < 4.5 || !k.pathing()) s.fallback = forward(k, s, m);
            goal = s.fallback;
        }
        if (goal) k.go(goal);
    },
};
