// Backup route finder for Glacite Mineshafts, used when the native pathfinder returns no path.
// A* over feet positions: walk (also slantwise), jump up (higher with Jump Boost) and over gaps, drop, and (at a higher cost) mine through.

export const AIR = 0;
export const MINEABLE = 1;
export const SOLID = 2;
export const HAZARD = 3;
export const CLIMB = 4; // ladders and vines

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SLANTS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const GAP_COST = 5; // a jump over a hole can miss, so a way round of a few steps is better
const MAX_DROP = 32;
const SAFE_DROP = 12; // deeper falls cost extra, so they are taken only when there is no other way
const MINE_COST = 6;
const HEURISTIC_WEIGHT = 1.4; // more: finds a way sooner, but not always the best one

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
    const reach = options.reach || null; // (up, headroom) -> blocks a running jump carries; none: no jumps over gaps
    const weight = options.weight || HEURISTIC_WEIGHT;
    const cache = new Map();
    const idOf = (x, y, z) => ((x + 32768) * 65536 + z + 32768) * 1024 + y + 128;
    const cell = (x, y, z) => {
        const k = idOf(x, y, z);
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
    const passable = (x, y, z) => cell(x, y, z) === AIR || cell(x, y, z) === CLIMB;
    const open2 = (x, z, y) => cell(x, y, z) === AIR && cell(x, y + 1, z) === AIR;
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
    const bestCost = new Map([[idOf(start[0], start[1], start[2]), 0]]);
    let closest = first;
    let closestH = estimate(first.x, first.y, first.z);
    let expanded = 0;

    const add = (from, x, y, z, cost, mine) => {
        const g = from.g + cost + mine.length * MINE_COST;
        const k = idOf(x, y, z);
        // A step the follower already failed at is not offered again.
        if (options.banned && options.banned.size && options.banned.has(from.x + ',' + from.y + ',' + from.z + '>' + x + ',' + y + ',' + z)) return;
        const old = bestCost.get(k);
        if (old !== undefined && old <= g) return;
        bestCost.set(k, g);
        push(open, { x, y, z, g, f: g + estimate(x, y, z) * weight, parent: from, mine });
    };

    const expand = (n) => {
        const { x, y, z } = n;

        // Up or down a ladder.
        if (cell(x, y, z) === CLIMB || cell(x, y - 1, z) === CLIMB) {
            if (cell(x, y - 1, z) === CLIMB) add(n, x, y - 1, z, 1, []);
            const up = cell(x, y + 1, z);
            if (cell(x, y, z) === CLIMB && (up === CLIMB || up === AIR)) add(n, x, y + 1, z, 1, []);
        }

        // Hanging on a ladder we can only step off it: no jumping, no digging.
        const hangs = (cell(x, y, z) === CLIMB || cell(x, y - 1, z) === CLIMB) && !isFloor(x, y - 1, z);
        for (let i = 0; i < DIRS.length; i++) {
            const nx = x + DIRS[i][0];
            const nz = z + DIRS[i][1];
            if (hangs && !(passable(nx, y, nz) && passable(nx, y + 1, nz))) continue;

            let mine = [];
            const onLadder = cell(nx, y, nz) === CLIMB || cell(nx, y - 1, nz) === CLIMB;
            if ((isFloor(nx, y - 1, nz) || onLadder) && clear([[nx, y + 1, nz], [nx, y, nz]], mine)) add(n, nx, y, nz, 1, mine);

            for (let h = 1; h <= (cell(x, y, z) === CLIMB ? 1 : maxJump) && !hangs; h++) { // a ladder takes the force out of a jump
                mine = [];
                // Head room above us rises with the jump; if it is blocked, higher jumps are too.
                const rise = [];
                for (let k = 2; k <= h + 1; k++) rise.push([x, y + k, z]);
                if (!clear(rise, [])) break;
                if (isFloor(nx, y + h - 1, nz) && clear(rise.concat([[nx, y + h + 1, nz], [nx, y + h, nz]]), mine)) {
                    // A high jump flies past an opening of two blocks: it fits only for an instant. A detour is better, if there is one.
                    const tight = maxJump > 1 && h > 1 && cell(nx, y + h + 2, nz) !== AIR && cell(x, y + h + 2, z) === AIR;
                    add(n, nx, y + h, nz, 1 + h + (tight ? 25 : 0), mine);
                }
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

        // Slantwise, only where there is room for the shoulders on both sides.
        for (let i = 0; i < SLANTS.length; i++) {
            const nx = x + SLANTS[i][0];
            const nz = z + SLANTS[i][1];
            if (!open2(nx, nz, y) || !open2(nx, z, y) || !open2(x, nz, y)) continue;
            if (isFloor(nx, y - 1, nz)) {
                if (isFloor(nx, y - 1, z) || isFloor(x, y - 1, nz)) add(n, nx, y, nz, 1.414, []);
            }
        }
        if (reach && isFloor(x, y - 1, z)) gaps(n);
    };

    // Over a hole to the first floor beyond it, in the eight directions.
    const gaps = (n) => {
        const { x, y, z } = n;
        const all = DIRS.concat(SLANTS);
        for (let i = 0; i < all.length; i++) {
            const dx = all[i][0];
            const dz = all[i][1];
            const unit = Math.hypot(dx, dz);
            if (isFloor(x + dx, y - 1, z + dz) || cell(x + dx, y, z + dz) !== AIR) continue;
            // How high we may fly without a knock on the head, over ourselves and all the way.
            let room = maxJump + 2;
            const lower = (cx, cz) => {
                let k = 1;
                while (k < room && cell(cx, y + 1 + k, cz) === AIR) k++;
                room = Math.min(room, k);
            };
            lower(x, z);
            for (let k = 1; k * unit <= 6; k++) {
                const cx = x + dx * k;
                const cz = z + dz * k;
                if (cell(cx, y + 1, cz) !== AIR) break;
                if (dx && dz && (!open2(cx - dx, cz, y) || !open2(cx, cz - dz, y))) break;
                lower(cx, cz);
                if (k === 1) continue;
                let landed = false;
                for (let up = Math.min(1, maxJump); up >= -3 && !landed; up--) {
                    if (!isFloor(cx, y + up - 1, cz) || cell(cx, y + up, cz) !== AIR || cell(cx, y + up + 1, cz) !== AIR) continue;
                    landed = true;
                    if (k * unit <= reach(up, room - 1) - 0.3) add(n, cx, y + up, cz, GAP_COST + k * unit, []);
                }
                if (landed || cell(cx, y, cz) !== AIR) break;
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
                if (n.g > bestCost.get(idOf(n.x, n.y, n.z))) continue;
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
