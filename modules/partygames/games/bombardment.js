// Port of BombardmentHandler.java: predict where each falling bomb lands, then search the island in space
// and time for a route and a resting tile that no blast reaches.

import { S } from '../mod/settings';
import { createFollower } from '../mod/path';

const TICKS_PER_BLOCK = 3.6;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

function scanIsland(k, m) {
    const tiles = new Map();
    const px = Math.floor(m.x);
    const py = Math.floor(m.y);
    const pz = Math.floor(m.z);
    const wet = (x, y, z) => {
        const b = k.block(x, y, z);
        return b === 'water' || b === 'lava';
    };
    const stands = (x, y, z) => !wet(x, y - 1, z) && !k.passable(x, y - 1, z) && k.passable(x, y, z) && k.passable(x, y + 1, z);
    const edge = (x, y, z) =>
        DIRS.slice(0, 4).some(([a, b]) => {
            const g = k.block(x + a, y - 1, z + b);
            return g === 'air' || g === 'water' || wet(x + a, y - 2, z + b);
        });
    for (let x = px - 22; x <= px + 22; x++) {
        for (let z = pz - 22; z <= pz + 22; z++) {
            for (let y = py - 2; y <= py + 2; y++) {
                if (!stands(x, y, z)) continue;
                tiles.set(x + ',' + z, { x, y, z, edge: edge(x, y, z) });
                break;
            }
        }
    }
    return tiles;
}

export function predict(k, tiles, pos, vel, floor) {
    let { x, y, z } = pos;
    let vx = vel.x;
    let vy = Math.hypot(vel.x, vel.z) < 1e-4 && Math.abs(vel.y) < 1e-4 ? -0.25 : vel.y;
    let vz = vel.z;
    for (let t = 1; t <= 90; t++) {
        vy = (vy - 0.04) * 0.98;
        vx *= 0.98;
        vz *= 0.98;
        x += vx;
        y += vy;
        z += vz;
        const tile = tiles.get(Math.floor(x) + ',' + Math.floor(z));
        const by = Math.floor(y);
        const solid = !k.passable(Math.floor(x), by, Math.floor(z));
        if (y <= (tile ? tile.y : floor) + 0.2 || (by <= floor + 6 && solid)) return { x, z, ticks: t };
    }
    return { x, z, ticks: 90 };
}

export function danger(bombs, x, z) {
    return bombs.reduce((total, b) => {
        const d = Math.hypot(b.x - x, b.z - z);
        const soon = 1 + Math.max(0, (50 - b.ticks) / 25);
        if (d < S.blast) return total + (800 / (d * d + 0.05)) * soon;
        if (d < S.blast + 3.5) return total + (200 / (d * d)) * soon;
        return d < 12 ? total + 50 / (d * d) : total;
    }, 0);
}

export function plan(tiles, bombs, m) {
    let start = tiles.get(Math.floor(m.x) + ',' + Math.floor(m.z));
    if (!start) {
        let best = Infinity;
        tiles.forEach((t) => {
            const d = Math.hypot(t.x + 0.5 - m.x, t.z + 0.5 - m.z);
            if (d < best) {
                best = d;
                start = t;
            }
        });
    }
    if (!start) return null;
    const rest = (t) =>
        bombs.reduce((cost, b) => {
            const d = Math.hypot(b.x - t.x - 0.5, b.z - t.z - 0.5);
            const safe = S.blast + 0.85;
            if (d <= safe) return cost + (1200 / (d * d + 0.25)) * (1 + Math.max(0, (60 - b.ticks) / 20));
            return d < safe + 4 ? cost + 80 / (d * d) : cost;
        }, t.edge ? 45 : 0);
    const transit = (x, z, at) =>
        bombs.reduce((risk, b) => {
            const d = Math.hypot(b.x - x, b.z - z);
            if (d > S.blast + 0.65) return risk;
            const dt = at - b.ticks;
            if (dt >= -14 && dt <= 10) return risk + 4500 + (1 - d / (S.blast + 0.65)) * 2500;
            return risk + (dt < -14 ? 5 : 24);
        }, 0);

    // shortcut: a sorted array instead of a heap; at most 1400 expansions.
    const open = [{ tile: start, cost: 0, at: 0, parent: null }];
    const best = new Map([[start.x + ',' + start.z, 0]]);
    let goal = open[0];
    let goalScore = rest(start);
    for (let expanded = 0; open.length && expanded < 1400; ) {
        const cur = open.pop();
        if (cur.cost > best.get(cur.tile.x + ',' + cur.tile.z) + 1e-6) continue;
        expanded++;
        const score = cur.cost * 0.45 + rest(cur.tile);
        if (score < goalScore) {
            goalScore = score;
            goal = cur;
        }
        for (const pair of DIRS) {
            // not "const [a, b] of": Rhino repeats the first pair
            const dx = pair[0];
            const dz = pair[1];
            const x = cur.tile.x + dx;
            const z = cur.tile.z + dz;
            const next = tiles.get(x + ',' + z);
            if (!next || Math.abs(next.y - cur.tile.y) > 1) continue;
            if (dx && dz && !(tiles.has(x + ',' + cur.tile.z) && tiles.has(cur.tile.x + ',' + z))) continue;
            const step = dx && dz ? Math.SQRT2 : 1;
            const at = cur.at + step * TICKS_PER_BLOCK;
            const cost = cur.cost + step + transit(x + 0.5, z + 0.5, at) + (next.edge ? 18 : 0);
            const key = x + ',' + z;
            if (best.has(key) && best.get(key) <= cost) continue;
            best.set(key, cost);
            let lo = 0;
            let hi = open.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (open[mid].cost > cost) lo = mid + 1;
                else hi = mid;
            }
            open.splice(lo, 0, { tile: next, cost, at, parent: cur });
        }
    }
    const path = [];
    for (let n = goal; n; n = n.parent) path.unshift({ x: n.tile.x + 0.5, y: n.tile.y, z: n.tile.z + 0.5 });
    return path;
}

const isBomb = (e, y) => {
    if (e.y < y - 1.5) return false;
    if (e.type === 'tnt' || e.type.endsWith('fireball') || /coal|bomb/i.test(e.name)) return true;
    return e.type === 'falling_block' && String(e.mc.getBlockState()).includes('coal');
};

export const bombardmentGame = {
    names: ['bombardment'],
    start: (k, s) => {
        s.tiles = new Map();
        s.level = null;
        s.safe = null;
        s.ticks = 0;
        s.follow = createFollower();
    },
    frame: (k, s) => s.follow.frame(k),
    tick: (k, s) => {
        const m = k.me();
        const y = Math.floor(m.y);
        if (!s.tiles.size || Math.abs(y - s.level) > 1 || ++s.ticks % 20 === 0) {
            s.tiles = scanIsland(k, m);
            s.level = y;
        }
        if (!s.tiles.size) return k.keys({});
        const bombs = k.entities()
            .filter((e) => isBomb(e, m.y))
            .map((e) => predict(k, s.tiles, e, e.vel, y));

        const here = danger(bombs, m.x, m.z);
        const there = s.safe ? danger(bombs, s.safe.x, s.safe.z) : 999;
        if (!s.safe || (!s.follow.busy() && here > 1) || there > 2 || (bombs.length && k.tick % 6 === 0)) {
            const path = plan(s.tiles, bombs, m);
            if (path) {
                const to = path[path.length - 1];
                const better = !s.safe || there > 2 || here > 1 || (Math.hypot(to.x - s.safe.x, to.z - s.safe.z) > 1.5 && danger(bombs, to.x, to.z) < there * 0.75);
                if (better) {
                    s.safe = to;
                    if (path.length >= 2) s.follow.set(path, to);
                    else s.follow.stop();
                }
            }
        }
        if (s.follow.busy()) s.follow.tick(k, { radius: 0.45, brake: false });
        else k.keys({});
    },
};
