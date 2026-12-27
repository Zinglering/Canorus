// Port of SpiderMazeHandler.java: A* through the maze to any iron pressure plate, keeping off walls,
// first avoiding cobwebs entirely and only then crossing them.

import { createFollower } from '../mod/path';
import { createScan, around } from '../mod/scan';

const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const PLATE = 'heavy_weighted_pressure_plate';

function push(heap, node) {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].f <= heap[i].f) break;
        const t = heap[p];
        heap[p] = heap[i];
        heap[i] = t;
        i = p;
    }
}

function pop(heap) {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
            let c = 2 * i + 1;
            if (c >= heap.length) break;
            if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++;
            if (heap[i].f <= heap[c].f) break;
            const t = heap[c];
            heap[c] = heap[i];
            heap[i] = t;
            i = c;
        }
    }
    return top;
}

// world = { block(x,y,z), passable(x,y,z) }. Returns feet positions or null.
export function solveMaze(world, start, goals, avoidWeb) {
    const names = new Map();
    const block = (x, y, z) => {
        const key = x + ',' + y + ',' + z;
        let n = names.get(key);
        if (n === undefined) names.set(key, (n = world.block(x, y, z)));
        return n;
    };
    const free = (x, y, z) => {
        const b = block(x, y, z);
        if (b === 'cobweb') return !avoidWeb;
        return b === 'air' || b.endsWith('_plate') || world.passable(x, y, z);
    };
    const walkable = (x, y, z) => {
        const ground = block(x, y - 1, z);
        return ground !== 'air' && ground !== 'cobweb' && !ground.endsWith('_plate') && !world.passable(x, y - 1, z) && free(x, y, z) && free(x, y + 1, z);
    };
    const open = (x, y, z) => free(x, y, z) && free(x, y + 1, z);
    // Walls next to a tile make it worse, so the route stays mid-corridor.
    const penalty = (x, y, z) =>
        CARDINAL.reduce((p, [a, b]) => p + (open(x + a, y, z + b) ? 0 : 0.85), 0) + DIAGONAL.reduce((p, [a, b]) => p + (open(x + a, y, z + b) ? 0 : 0.45), 0);
    const web = (x, y, z) => (!avoidWeb && (block(x, y, z) === 'cobweb' || block(x, y + 1, z) === 'cobweb') ? 45 : 0);
    const h = (x, y, z) =>
        goals.reduce((best, g) => {
            const dx = Math.abs(x - g.x);
            const dz = Math.abs(z - g.z);
            return Math.min(best, Math.max(dx, dz) + 0.414 * Math.min(dx, dz) + Math.abs(y - g.y) * 1.2);
        }, Infinity);

    let { x: sx, y: sy, z: sz } = start;
    for (let dy = 0; dy >= -2; dy--) {
        if (!world.passable(sx, sy + dy - 1, sz)) {
            sy += dy;
            break;
        }
    }
    const heap = [{ x: sx, y: sy, z: sz, g: 0, f: h(sx, sy, sz), parent: null }];
    const best = new Map([[sx + ',' + sy + ',' + sz, 0]]);
    const closed = new Set();
    const add = (cur, x, y, z, cost) => {
        const key = x + ',' + y + ',' + z;
        if (closed.has(key)) return;
        const g = cur.g + cost + penalty(x, y, z) + web(x, y, z);
        if (best.has(key) && best.get(key) <= g) return;
        best.set(key, g);
        push(heap, { x, y, z, g, f: g + h(x, y, z), parent: cur });
    };
    while (heap.length && closed.size < 25000) {
        const cur = pop(heap);
        const key = cur.x + ',' + cur.y + ',' + cur.z;
        if (closed.has(key)) continue;
        closed.add(key);
        const goal = goals.find((g) => Math.abs(cur.x - g.x) <= 1 && Math.abs(cur.z - g.z) <= 1 && Math.abs(cur.y - g.y) <= 1);
        if (goal) {
            const path = [{ x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 }];
            for (let n = cur; n; n = n.parent) path.unshift({ x: n.x + 0.5, y: n.y, z: n.z + 0.5 });
            return path;
        }
        CARDINAL.forEach(([a, b]) => {
            const x = cur.x + a;
            const z = cur.z + b;
            for (let dy = 0; dy >= -1; dy--) {
                if (walkable(x, cur.y + dy, z)) {
                    add(cur, x, cur.y + dy, z, dy ? 1.2 : 1);
                    break;
                }
            }
            if (free(cur.x, cur.y + 2, cur.z) && walkable(x, cur.y + 1, z)) add(cur, x, cur.y + 1, z, 1.35);
        });
        DIAGONAL.forEach(([a, b]) => {
            if (walkable(cur.x + a, cur.y, cur.z + b) && walkable(cur.x + a, cur.y, cur.z) && walkable(cur.x, cur.y, cur.z + b)) add(cur, cur.x + a, cur.y, cur.z + b, 1.414);
        });
    }
    return null;
}

export const spiderMazeGame = {
    names: ['spider maze'],
    start: (k, s) => {
        s.plates = [];
        s.ticks = 0;
        s.follow = createFollower();
        s.scan = createScan(around(65, 3, 6), (kk, x, y, z) => kk.block(x, y, z) === PLATE);
    },
    frame: (k, s) => s.follow.frame(k),
    tick: (k, s) => {
        const m = k.me();
        if (!s.plates.length) {
            const found = s.scan.step(k);
            if (found) s.plates = found;
            return k.keys({});
        }
        const there = s.plates.some((p) => Math.hypot(p.x + 0.5 - m.x, p.z + 0.5 - m.z) < 0.85 && Math.abs(p.y - m.y) < 1.8);
        if (there) {
            s.follow.stop();
            return k.keys({});
        }
        if (!s.follow.busy() || ++s.ticks % 100 === 0) {
            const at = { x: Math.floor(m.x), y: Math.floor(m.y), z: Math.floor(m.z) };
            const path = solveMaze(k, at, s.plates, true) || solveMaze(k, at, s.plates, false);
            if (!path) return k.keys({});
            s.follow.set(path);
        }
        s.follow.tick(k, { radius: 0.75, brake: false });
    },
};
