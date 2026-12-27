// Port of CannonPaintingHandler.java: find the wood-framed wool canvas, learn our paint colour from our own
// eggs landing, and spray everything that is not yet ours, enemy colours first, sector by sector.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';
import { createScan } from '../mod/scan';
import { wrap } from '../mod/util';
import { elevation, PROJECTILES, yawTo } from '../logic';

const WOOD = /_planks$|_log$|_wood$|_fence$|^(oak|spruce|birch|jungle|acacia|dark_oak)_slab$/;
const isWool = (n) => n.endsWith('_wool');
const AXES = ['x', 'y', 'z'];
const key = (p) => p.x + ',' + p.y + ',' + p.z;

// Connected flat wool patches, scored by size, blank area and wooden frame.
export function bestCanvas(wool, blockAt) {
    let best = null;
    const all = new Map(wool.map((p) => [key(p), p]));
    AXES.forEach((axis) => {
        const [u, v] = AXES.filter((a) => a !== axis);
        const seen = new Set();
        all.forEach((start, k0) => {
            if (seen.has(k0)) return;
            seen.add(k0);
            const patch = [start];
            let white = 0;
            let frame = 0;
            for (let i = 0; i < patch.length && patch.length < 4000; i++) {
                const c = patch[i];
                if (blockAt(c.x, c.y, c.z) === 'white_wool') white++;
                [[u, 1], [u, -1], [v, 1], [v, -1]].forEach(([a, d]) => {
                    const n = { x: c.x, y: c.y, z: c.z };
                    n[a] += d;
                    const nk = key(n);
                    if (all.has(nk)) {
                        if (!seen.has(nk)) {
                            seen.add(nk);
                            patch.push(all.get(nk));
                        }
                        return;
                    }
                    const framed = [0, 1, -1].some((o) => {
                        const q = { x: n.x, y: n.y, z: n.z };
                        q[axis] += o;
                        return WOOD.test(blockAt(q.x, q.y, q.z));
                    });
                    if (framed) frame++;
                });
            }
            if (patch.length < 25) return;
            const score = patch.length + white * 3 + frame * 45 + (frame >= 16 ? 2000 : 0);
            if (!best || score > best.score) best = { score, blocks: patch };
        });
    });
    return best && best.blocks;
}

function bounds(blocks) {
    const min = {};
    const max = {};
    AXES.forEach((a) => {
        min[a] = blocks.reduce((m, b) => Math.min(m, b[a]), Infinity);
        max[a] = blocks.reduce((m, b) => Math.max(m, b[a]), -Infinity);
    });
    return { min, max };
}

function inSector(s, b) {
    const { min, max } = s.box;
    const mid = (a) => Math.floor((min[a] + max[a]) / 2);
    const flat = max.y - min.y <= 1;
    const low = flat ? b.x <= mid('x') : b.x <= mid('x') || b.z <= mid('z');
    const high = flat ? b.x > mid('x') : b.x > mid('x') || b.z > mid('z');
    const up = flat ? b.z <= mid('z') : b.y >= mid('y');
    if (s.sector === 0) return AXES.every((a) => Math.abs(b[a] - mid(a)) <= (flat ? 6 : 5));
    if (s.sector === 1) return up && low;
    if (s.sector === 2) return up && high;
    if (s.sector === 3) return !up && low;
    if (s.sector === 4) return !up && high;
    return true;
}

function choose(k, s) {
    s.sector = (s.sector + 1) % 6;
    const any = (list) => list[Math.floor(Math.random() * list.length)];
    const names = s.canvas.map((b) => [b, k.block(b.x, b.y, b.z)]);
    const notMine = names.filter(([, n]) => n !== s.mine);
    const fresh = notMine.filter(([b]) => inSector(s, b) && !s.shots.some((q) => Math.abs(b.x - q.x) <= 3 && Math.abs(b.y - q.y) <= 2 && Math.abs(b.z - q.z) <= 3));
    const enemy = fresh.filter(([, n]) => isWool(n) && n !== 'white_wool');
    const pool = enemy.length ? enemy : fresh.length ? fresh : notMine.length ? notMine : names;
    return any(pool)[0];
}

export const cannonPaintingGame = {
    names: ['cannon painting', 'cannon painters'],
    start: (k, s) => {
        s.canvas = null;
        s.mine = null;
        s.votes = {};
        s.shots = [];
        s.sector = 0;
        s.target = null;
        s.look = null;
        s.next = 0;
        s.camera = createCamera('FAST_TRACK');
        s.scan = createScan(
            (kk) => {
                const m = kk.me();
                const x = Math.floor(m.x);
                const y = Math.floor(m.y);
                const z = Math.floor(m.z);
                return { x0: x - 40, x1: x + 40, y0: Math.max(kk.floorY, y - 24), y1: y + 34, z0: z - 40, z1: z + 40 };
            },
            (kk, x, y, z) => isWool(kk.block(x, y, z))
        );
    },
    frame: (k, s) => {
        if (!s.look) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const now = Date.now();
        // shortcut: only eggs already in the hotbar are used.
        k.hold((i) => i === 'egg' || i.endsWith('_hoe') || i.endsWith('_horse_armor'));
        const hits = s.scan.step(k, 8000);
        if (hits) {
            const found = bestCanvas(hits, k.block);
            if (found && (!s.canvas || found.length > s.canvas.length)) {
                s.canvas = found;
                s.box = bounds(found);
                s.target = null;
            }
        }
        if (!s.canvas) return;

        // Two of our shots turning blocks the same colour tells us which one is ours.
        s.shots = s.shots.filter((q) => {
            const age = now - q.at;
            if (age > 1600) return false;
            const n = k.block(q.x, q.y, q.z);
            if (age < 250 || !isWool(n) || n === 'white_wool' || n === q.was) return true;
            s.votes[n] = (s.votes[n] || 0) + 1;
            if (s.votes[n] >= 2 && (!s.mine || s.votes[n] > s.votes[s.mine])) s.mine = n;
            return false;
        });

        if (!s.target) s.target = choose(k, s);
        const eye = k.eye();
        const dx = s.target.x + 0.5 - eye.x;
        const dz = s.target.z + 0.5 - eye.z;
        const shot = elevation(Math.hypot(dx, dz), s.target.y + 0.5 - eye.y, PROJECTILES.egg);
        if (!shot) {
            s.target = null;
            return;
        }
        s.look = { yaw: yawTo(dx, dz), pitch: shot.pitch };
        const m = k.me();
        if (now < s.next || Math.abs(wrap(s.look.yaw - m.yaw)) > 4 || Math.abs(s.look.pitch - m.pitch) > 4) return;
        k.use();
        if (s.shots.length < 24) s.shots.push({ x: s.target.x, y: s.target.y, z: s.target.z, was: k.block(s.target.x, s.target.y, s.target.z), at: now });
        s.next = now + S.paintDelay + Math.random() * 65;
        s.target = null;
    },
};
