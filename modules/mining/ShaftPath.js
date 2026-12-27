// Backup route finder for Glacite Mineshafts, used when the native pathfinder returns no path.
// A* over feet positions: walk, jump (higher with Jump Boost), drop, and (at a higher cost) mine through.

export const AIR = 0;
export const MINEABLE = 1;
export const SOLID = 2;
export const HAZARD = 3;
export const CLIMB = 4; // ladders and vines

// shortcut: no diagonals, parkour gaps or pillaring up; add the move here if a shaft needs one.
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const MAX_DROP = 32;
const SAFE_DROP = 12; // deeper falls cost extra, so they are taken only when there is no other way
const MINE_COST = 6;
const HEURISTIC_WEIGHT = 1.4;

function push(heap, node) {
    let i = heap.push(node) - 1;
    while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].f <= node.f) break;
        heap[i] = heap[p];
        i = p;
    }
    heap[i] = node;
}

function pop(heap) {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length === 0) return top;
    let i = 0;
    for (;;) {
        let c = i * 2 + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++;
        if (heap[c].f >= last.f) break;
        heap[i] = heap[c];
        i = c;
    }
    heap[i] = last;
    return top;
}

/**
 * start: [x, y, z] feet block. target: [x, y, z]. isGoal(x, y, z) says whether standing there is good enough.
 * Call step(n) each tick: null while searching, then { path, partial }. A partial path ends as close as it could get.
 */
export function createRouteSearch(options) {
    const { start, target, isGoal, cellAt } = options;
    const canMine = options.canMine !== false;
    const maxNodes = options.maxNodes || 150000;
    const maxJump = options.maxJump || 1;
    const maxDrop = options.maxDrop || MAX_DROP;
    const cache = new Map();
    const cell = (x, y, z) => {
        const k = x + ',' + y + ',' + z;
        let v = cache.get(k);
        if (v === undefined) {
            v = cellAt(x, y, z);
            cache.set(k, v);
        }
        return v;
    };
    const estimate = (x, y, z) => Math.hypot(x - target[0], y - target[1], z - target[2]);
    const isFloor = (x, y, z) => {
        const c = cell(x, y, z);
        return c === MINEABLE || c === SOLID;
    };
    // Adds what must be mined to pass through these cells; false if it can't be done.
    const clear = (cells, mine) => {
        for (let i = 0; i < cells.length; i++) {
            const [x, y, z] = cells[i];
            const c = cell(x, y, z);
            if (c === AIR || c === CLIMB) continue;
            if (c !== MINEABLE || !canMine) return false;
            mine.push(cells[i]);
        }
        return true;
    };

    const first = { x: start[0], y: start[1], z: start[2], g: 0, f: 0, parent: null, mine: [] };
    const open = [first];
    const bestCost = new Map([[start.join(','), 0]]);
    let closest = first;
    let closestH = estimate(first.x, first.y, first.z);
    let expanded = 0;

    const add = (from, x, y, z, cost, mine) => {
        const g = from.g + cost + mine.length * MINE_COST;
        const k = x + ',' + y + ',' + z;
        // A step the follower already failed at is not offered again.
        if (options.banned && options.banned.has(from.x + ',' + from.y + ',' + from.z + '>' + k)) return;
        const old = bestCost.get(k);
        if (old !== undefined && old <= g) return;
        bestCost.set(k, g);
        push(open, { x, y, z, g, f: g + estimate(x, y, z) * HEURISTIC_WEIGHT, parent: from, mine });
    };

    const expand = (n) => {
        const { x, y, z } = n;

        // Up or down a ladder.
        if (cell(x, y, z) === CLIMB || cell(x, y - 1, z) === CLIMB) {
            if (cell(x, y - 1, z) === CLIMB) add(n, x, y - 1, z, 1, []);
            const up = cell(x, y + 1, z);
            if (cell(x, y, z) === CLIMB && (up === CLIMB || up === AIR)) add(n, x, y + 1, z, 1, []);
        }

        for (let i = 0; i < DIRS.length; i++) {
            const nx = x + DIRS[i][0];
            const nz = z + DIRS[i][1];

            let mine = [];
            const onLadder = cell(nx, y, nz) === CLIMB || cell(nx, y - 1, nz) === CLIMB || cell(x, y - 1, z) === CLIMB;
            if ((isFloor(nx, y - 1, nz) || onLadder) && clear([[nx, y + 1, nz], [nx, y, nz]], mine)) add(n, nx, y, nz, 1, mine);

            for (let h = 1; h <= maxJump; h++) {
                mine = [];
                // Head room above us rises with the jump; if it is blocked, higher jumps are too.
                const rise = [];
                for (let k = 2; k <= h + 1; k++) rise.push([x, y + k, z]);
                if (!clear(rise, [])) break;
                if (isFloor(nx, y + h - 1, nz) && clear(rise.concat([[nx, y + h + 1, nz], [nx, y + h, nz]]), mine)) add(n, nx, y + h, nz, 1 + h, mine);
            }

            // Off a ledge: fall to the first floor.
            mine = [];
            if (!isFloor(nx, y - 1, nz) && cell(nx, y - 1, nz) === AIR && clear([[nx, y + 1, nz], [nx, y, nz]], mine)) {
                for (let ny = y - 1; ny >= y - maxDrop && cell(nx, ny, nz) === AIR; ny--) {
                    if (isFloor(nx, ny - 1, nz)) {
                        add(n, nx, ny, nz, 1 + (y - ny) * 0.5 + Math.max(0, y - ny - SAFE_DROP) * 3, mine);
                        break;
                    }
                }
            }

            // Dig a stair downwards.
            mine = [];
            if (cell(nx, y - 1, nz) === MINEABLE && isFloor(nx, y - 2, nz) && clear([[nx, y + 1, nz], [nx, y, nz], [nx, y - 1, nz]], mine)) {
                add(n, nx, y - 1, nz, 2, mine);
            }
        }
    };

    const build = (node) => {
        const path = [];
        for (let n = node; n.parent; n = n.parent) path.push({ x: n.x, y: n.y, z: n.z, mine: n.mine });
        return path.reverse();
    };

    return {
        step(budget) {
            for (let i = 0; i < budget; i++) {
                if (open.length === 0 || expanded >= maxNodes) return { path: build(closest), partial: true, expanded, exhausted: open.length === 0 };
                const n = pop(open);
                if (n.g > bestCost.get(n.x + ',' + n.y + ',' + n.z)) continue;
                expanded++;
                if (isGoal(n.x, n.y, n.z)) return { path: build(n), partial: false, expanded, exhausted: false };
                const h = estimate(n.x, n.y, n.z);
                if (h < closestH) {
                    closestH = h;
                    closest = n;
                }
                expand(n);
            }
            return null;
        },
    };
}
