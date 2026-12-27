// Port of ChickenRingsHandler.java: fly through the middle of the nearest lime ring ahead, with height
// hysteresis and drift correction; once rings run out, head past the white glass finish.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';
import { createScan } from '../mod/scan';
import { deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const ahead = (r, up) => (k) => {
    const m = k.me();
    // Box stretched towards where we face, a few blocks behind.
    const fx = -Math.sin((m.yaw * Math.PI) / 180);
    const fz = Math.cos((m.yaw * Math.PI) / 180);
    const x = Math.floor(m.x + fx * (r - 10));
    const z = Math.floor(m.z + fz * (r - 10));
    const y = Math.floor(m.y);
    return { x0: x - r, x1: x + r, y0: y - up, y1: y + up, z0: z - r, z1: z + r };
};

// Centre of the connected blocks around a seed.
function cluster(k, seed, match, limit) {
    const min = Object.assign({}, seed);
    const max = Object.assign({}, seed);
    const seen = new Set([seed.x + ',' + seed.y + ',' + seed.z]);
    const queue = [seed];
    for (let i = 0; i < queue.length && i < limit; i++) {
        const c = queue[i];
        ['x', 'y', 'z'].forEach((a) => {
            min[a] = Math.min(min[a], c[a]);
            max[a] = Math.max(max[a], c[a]);
        });
        for (let x = -1; x <= 1; x++) {
            for (let y = -1; y <= 1; y++) {
                for (let z = -1; z <= 1; z++) {
                    const n = { x: c.x + x, y: c.y + y, z: c.z + z };
                    const key = n.x + ',' + n.y + ',' + n.z;
                    if (!seen.has(key) && match(k.block(n.x, n.y, n.z))) {
                        seen.add(key);
                        queue.push(n);
                    }
                }
            }
        }
    }
    return { x: (min.x + max.x + 1) / 2, y: (min.y + max.y + 1) / 2, z: (min.z + max.z + 1) / 2, minY: min.y };
}

const lime = (b) => b === 'lime_wool';
const glass = (b) => b === 'white_stained_glass' || b === 'white_stained_glass_pane';

// Not part of a ring already flown through or missed, and not behind us on the course.
export function usable(h, m, course, done) {
    if (done.some((d) => Math.hypot(h.x - d.x, h.y - d.y, h.z - d.z) < 7)) return false;
    if (!course) return true;
    const dx = h.x - m.x;
    const dz = h.z - m.z;
    return dx * course.x + dz * course.z > -0.1 * Math.hypot(dx, dz);
}

export const chickenRingsGame = {
    names: ['chicken rings'],
    start: (k, s) => {
        s.ring = null;
        s.seen = false;
        s.misses = 0;
        s.last = null;
        s.vel = { x: 0, y: 0, z: 0 };
        s.up = s.down = false;
        const start = k.me();
        const yaw = (start.yaw * Math.PI) / 180;
        s.done = [];
        s.from = start;
        s.course = { x: -Math.sin(yaw), z: Math.cos(yaw) };
        s.finishing = false;
        s.camera = createCamera('FAST_TRACK');
        s.rings = createScan(ahead(40, 26), (kk, x, y, z) => lime(kk.block(x, y, z)), 2);
        s.finish = createScan(ahead(40, 26), (kk, x, y, z) => glass(kk.block(x, y, z)), 2);
    },
    frame: (k, s) => s.ring && s.camera.frame(k),
    tick: (k, s) => {
        const m = k.me();
        if (s.last) {
            const d = { x: m.x - s.last.x, y: m.y - s.last.y, z: m.z - s.last.z };
            if (Math.abs(d.x) < 3 && Math.abs(d.y) < 2 && Math.abs(d.z) < 3) ['x', 'y', 'z'].forEach((a) => (s.vel[a] = (s.vel[a] + d[a]) / 2));
        }
        s.last = m;

        // Close to the ring's middle, or gone past it: never go back for it.
        if (s.ring && !s.finishing) {
            const dx = s.ring.x - m.x;
            const dz = s.ring.z - m.z;
            const flat = Math.hypot(dx, dz);
            if (flat < 2 || (flat < 12 && dx * s.course.x + dz * s.course.z < 0)) {
                const len = Math.hypot(s.ring.x - s.from.x, s.ring.z - s.from.z);
                if (len > 4) s.course = { x: (s.ring.x - s.from.x) / len, z: (s.ring.z - s.from.z) / len };
                s.from = s.ring;
                s.done.push({ x: s.ring.x, y: s.ring.y + 1, z: s.ring.z });
                s.ring = null;
            }
        }
        const nearest = (hits) => {
            // A bend sharper than a right angle leaves nothing ahead, so after a few empty sweeps look all round.
            const course = s.misses < 4 ? s.course : null;
            return pick(hits, (h) => {
                const d = Math.hypot(h.x - m.x, h.y - m.y, h.z - m.z);
                return d > 3 && usable(h, m, course, s.done) ? -d : null;
            });
        };
        const hits = s.rings.step(k);
        if (hits) {
            const seed = nearest(hits);
            if (seed) {
                const c = cluster(k, seed, lime, 200);
                s.ring = { x: c.x, y: c.y - 1, z: c.z };
                s.seen = true;
                s.misses = 0;
                s.finishing = false;
            } else s.misses++;
        }
        const near = () => s.ring && Math.hypot(s.ring.x - m.x, s.ring.z - m.z) < 4;
        if (s.misses >= 1 && s.seen) {
            const flags = s.finish.step(k);
            const seed = flags && nearest(flags);
            if (seed) {
                // Aim well past the flag so we cross it at speed.
                const c = cluster(k, seed, glass, 250);
                const d = Math.hypot(c.x - m.x, c.z - m.z) || 1;
                s.ring = { x: c.x + ((c.x - m.x) / d) * 10, y: Math.max(k.floorY + 4, c.minY - 10), z: c.z + ((c.z - m.z) / d) * 10 };
                s.misses = 0;
                s.finishing = true;
            }
        }
        if (s.misses > 0 && near()) s.ring = null;
        if (!s.ring) {
            s.up = s.down = false;
            return k.keys({ w: true });
        }

        const flat = Math.hypot(s.ring.x - m.x, s.ring.z - m.z);
        const yaw = yawTo(s.ring.x - m.x, s.ring.z - m.z);
        const pitch = -deg(Math.atan2(s.ring.y + 0.8 - (m.y + 1.2), Math.max(0.5, flat)));
        s.camera.set(k, yaw, Math.max(-20, Math.min(20, pitch)));

        const dy = s.ring.y - (m.y + s.vel.y * 4); // let go early so it does not overshoot
        if (s.up) s.up = dy > 0.5;
        else if (s.down) s.down = dy < -0.5;
        else {
            s.up = dy > S.ringSlack;
            s.down = dy < -S.ringSlack;
        }
        const r = (m.yaw * Math.PI) / 180;
        const lateral = (s.ring.x - (m.x + s.vel.x * 3)) * -Math.cos(r) + (s.ring.z - (m.z + s.vel.z * 3)) * -Math.sin(r);
        const turn = wrap(yaw - m.yaw);
        let right = lateral > 0.35 || (turn > 5 && lateral > -0.15);
        let left = lateral < -0.35 || (turn < -5 && lateral < 0.15);
        if (left && right) {
            left = lateral < 0;
            right = lateral > 0;
        }
        k.keys({ w: true, a: left, d: right, space: s.up, shift: s.down });
    },
};
