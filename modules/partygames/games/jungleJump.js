// Port of JungleJumpHandler.java: lock on to the course's plates and gold, visit checkpoints in order with
// the parkour pathfinder, wait after a fall until teleported back.

import { createScan } from '../mod/scan';
import { pick } from '../mod/util';
import { cluster, dist3, flatKey } from './floorIsLava';

const wet = (k, x, y, z) => k.block(x, y, z) === 'water';

const stands = (k, x, y, z) => !k.passable(x, y - 1, z) && k.passable(x, y, z) && k.passable(x, y + 1, z);

// True when no full-height wall separates this spot from the middle of our own lane.
function ownLane(k, s, anchor, along, lat, y) {
    for (let l = Math.sign(lat); l && l !== lat; l += Math.sign(lat)) {
        const x = Math.floor(anchor.x + s.fwd.x * along - s.fwd.z * l);
        const z = Math.floor(anchor.z + s.fwd.z * along + s.fwd.x * l);
        if (!k.passable(x, y, z) && !k.passable(x, y + 1, z)) return false;
    }
    return true;
}

function corridor(s) {
    return (k) => {
        const a = s.spawn;
        const b = { x: a.x + s.fwd.x * 180, z: a.z + s.fwd.z * 180 };
        const y = Math.floor(k.me().y);
        return {
            x0: Math.floor(Math.min(a.x, b.x) - 8),
            x1: Math.floor(Math.max(a.x, b.x) + 8),
            y0: Math.max(k.floorY, y - 16),
            y1: y + 28,
            z0: Math.floor(Math.min(a.z, b.z) - 8),
            z1: Math.floor(Math.max(a.z, b.z) + 8),
        };
    };
}

function classify(s) {
    return (k, x, y, z) => {
        const b = k.block(x, y, z);
        const plate = b.endsWith('_pressure_plate');
        if (!plate && b !== 'gold_block') return null;
        const sy = plate ? y : y + 1;
        const dx = x + 0.5 - s.spawn.x;
        const dz = z + 0.5 - s.spawn.z;
        const along = dx * s.fwd.x + dz * s.fwd.z;
        const lat = Math.round(dx * -s.fwd.z + dz * s.fwd.x);
        if (!stands(k, x, sy, z) || !ownLane(k, s, s.spawn, along, lat, sy)) return null;
        const kind = !plate ? 'block' : b === 'light_weighted_pressure_plate' ? 'gold' : b === 'heavy_weighted_pressure_plate' ? 'iron' : b === 'stone_pressure_plate' ? 'stone' : 'wood';
        return { kind, x: x + 0.5, y: sy, z: z + 0.5 };
    };
}

function lock(s, finish) {
    s.finish = finish;
    const dx = finish.x - s.spawn.x;
    const dz = finish.z - s.spawn.z;
    const len = Math.hypot(dx, dz);
    if (len > 4) s.fwd = { x: dx / len, z: dz / len };
}

function plan(k, s, hits) {
    const kinds = (name, r) => cluster(hits.filter((h) => h.kind === name), r);
    const far = (list, min) => pick(list, (p) => (dist3(s.spawn, p) > min ? dist3(s.spawn, p) : null));
    let checkpoints = [];
    const gold = kinds('gold', 4.5);
    const goldEnd = far(gold, 40);
    if (goldEnd) {
        lock(s, goldEnd);
        checkpoints = gold.filter((g) => g !== goldEnd && dist3(g, goldEnd) > 5);
    } else checkpoints = gold;
    if (!s.finish) {
        const end = far(kinds('block', 5), 6);
        if (end) lock(s, end);
    }
    checkpoints = checkpoints.concat(kinds('iron', 4.5));
    const alt = kinds('wood', 4.5);
    const valid = (alt.length ? alt : kinds('stone', 4.5)).filter((c) => dist3(s.spawn, c) > 6);
    if (valid.length) {
        const end = far(valid, -1);
        if (!s.finish && (dist3(s.spawn, end) >= 75 || valid.length >= 2)) {
            lock(s, end);
            checkpoints = checkpoints.concat(valid.filter((c) => c !== end && dist3(c, end) > 5));
        } else checkpoints = checkpoints.concat(valid);
    }
    const ordered = [];
    let from = s.spawn;
    while (checkpoints.length) {
        const next = pick(checkpoints, (c) => -dist3(from, c));
        ordered.push(next);
        checkpoints.splice(checkpoints.indexOf(next), 1);
        from = next;
    }
    ordered.filter((c) => Math.hypot(s.spawn.x - c.x, s.spawn.z - c.z) < 3.5 && Math.abs(s.spawn.y - c.y) < 2).forEach((c) => s.visited.add(flatKey(c)));
    if (ordered.length) s.checkpoints = ordered;
}

// Nothing marked in range yet: aim about 26 blocks down the lane.
function forward(k, s, m, near) {
    const py = Math.floor(m.y);
    const base = (m.x - s.spawn.x) * s.fwd.x + (m.z - s.spawn.z) * s.fwd.z;
    let best = null;
    let score = -Infinity;
    for (let d = near ? 3 : 10; d <= (near || 48); d += near ? 1 : 2) {
        const along = Math.round(base + d);
        for (let lat = -6; lat <= 6; lat++) {
            const x = Math.floor(s.spawn.x + s.fwd.x * along - s.fwd.z * lat);
            const z = Math.floor(s.spawn.z + s.fwd.z * along + s.fwd.x * lat);
            for (let y = py + 8; y >= py - 8; y--) {
                if (!stands(k, x, y, z) || !ownLane(k, s, s.spawn, along, lat, y)) continue;
                const value = d * 1.4 - Math.abs(d - 26) * 0.6 - Math.abs(lat) * 0.7 - Math.abs(y - py) * 0.4;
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

function reset(k, s, m) {
    const r = (m.yaw * Math.PI) / 180;
    const fx = -Math.sin(r);
    const fz = Math.cos(r);
    s.spawn = { x: m.x, y: m.y, z: m.z };
    s.fwd = Math.abs(fx) >= Math.abs(fz) ? { x: Math.sign(fx) || 1, z: 0 } : { x: 0, z: Math.sign(fz) || 1 };
    s.checkpoints = [];
    s.visited = new Set();
    s.finish = null;
    s.fallback = null;
    s.safeY = m.y;
    s.scan = createScan(corridor(s), classify(s));
}

const mark = (s, m, r) => s.checkpoints.filter((c) => Math.hypot(m.x - c.x, m.z - c.z) <= r && Math.abs(m.y - c.y) <= 2.2).forEach((c) => s.visited.add(flatKey(c)));

export const jungleJumpGame = {
    names: ['jungle jump'],
    start: (k, s) => {
        const m = k.me();
        reset(k, s, m);
        s.last = m;
        s.done = false;
        s.fell = false;
    },
    chat: (k, s, message) => {
        if (message.toLowerCase().includes('checkpoint')) mark(s, k.me(), 4.5);
    },
    tick: (k, s) => {
        if (s.done) return k.keys({});
        const m = k.me();
        if (dist3(m, s.spawn) > 200) reset(k, s, m);
        const teleported = dist3(m, s.last) > 8;
        s.last = m;
        const x = Math.floor(m.x);
        const z = Math.floor(m.z);
        const inWater = wet(k, x, Math.floor(m.y), z) || wet(k, x, Math.floor(m.y - 0.5), z);
        if (teleported) {
            k.stopPath();
            s.fallback = null;
            s.fell = false;
            s.safeY = m.y;
            if (!s.finish && !s.checkpoints.length) reset(k, s, m);
            else mark(s, m, 3.5);
        } else if (inWater || m.y < s.safeY - 7) {
            if (!s.fell) {
                s.fell = true;
                s.fallback = null;
                k.stopPath();
            }
        } else if (m.ground) {
            if (s.fell) {
                s.fell = false;
                mark(s, m, 3.5);
            }
            s.safeY = m.y;
        }
        if (s.fell) return k.keys({});

        const hits = s.scan.step(k);
        if (hits) plan(k, s, hits);
        if (s.finish && Math.hypot(m.x - s.finish.x, m.z - s.finish.z) < 1.8 && Math.abs(m.y - s.finish.y) < 1.8) {
            s.done = true;
            return k.keys({});
        }
        mark(s, m, 2.2);
        let goal = s.checkpoints.find((c) => !s.visited.has(flatKey(c))) || s.finish;
        if (!goal) {
            if (!s.fallback || Math.hypot(m.x - s.fallback.x, m.z - s.fallback.z) < 5 || !k.pathing()) s.fallback = forward(k, s, m);
            goal = s.fallback;
        }
        if (!goal || k.pathing()) return;
        // No way to the goal: a spot close ahead, then a plain running jump. Falling costs less here than standing still.
        if (k.fails >= 5) {
            if (!s.leapAt) s.leapAt = k.tick;
            if (k.tick - s.leapAt > 40) {
                s.leapAt = 0;
                k.fails = 0;
                return;
            }
            const d = Math.hypot(goal.x - m.x, goal.z - m.z) || 1;
            const off = k.lookAt({ x: goal.x, y: k.eye().y, z: goal.z });
            const ahead = (r) => k.passable(Math.floor(m.x + ((goal.x - m.x) / d) * r), Math.floor(m.y - 0.6), Math.floor(m.z + ((goal.z - m.z) / d) * r));
            const wall = !k.passable(Math.floor(m.x + ((goal.x - m.x) / d) * 0.6), Math.floor(m.y + 0.1), Math.floor(m.z + ((goal.z - m.z) / d) * 0.6));
            return k.keys(off > 15 ? {} : { w: true, sprint: true, space: m.ground && (ahead(0.45) || wall) });
        }
        if (k.fails >= 2) goal = forward(k, s, m, 14) || goal;
        k.go(goal);
    },
};
