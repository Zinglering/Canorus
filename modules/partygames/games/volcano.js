// Port of VolcanoHandler.java: tiles decay white > yellow > orange > red > gone. Sneak on a healthy tile;
// otherwise step to a neighbour, jump to one, move to a bigger island, or grab whatever is closest.

import { createCamera } from '../mod/camera';
import { pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

export function tileWeight(name) {
    if (name === 'air' || name === 'lava') return 0;
    if (name === 'terracotta') return 1;
    const m = name.match(/^(\w+?)_(wool|terracotta|stained_glass)$/);
    if (m) return { white: 5, yellow: 4, orange: 3, red: 2, light_gray: 1, gray: 1, brown: 1 }[m[1]] || 3;
    return /^(stone|bedrock|obsidian|quartz_block)$/.test(name) ? 5 : 2;
}

const weight = (k, x, y, z) => tileWeight(k.block(x, y, z));
const head = (k, x, y, z) => k.passable(x, y + 1, z) && k.passable(x, y + 2, z);
const centre = (x, y, z) => ({ x: x + 0.5, y: y + 1, z: z + 0.5 });

function island(k, x, y, z) {
    const seen = new Set();
    if (weight(k, x, y, z) < 1) return seen;
    const queue = [[x, z]];
    seen.add(x + ',' + z);
    for (let i = 0; i < queue.length && seen.size < 120; i++) {
        const [cx, cz] = queue[i];
        [[cx + 1, cz], [cx - 1, cz], [cx, cz + 1], [cx, cz - 1]].forEach(([nx, nz]) => {
            if (seen.has(nx + ',' + nz) || weight(k, nx, y, nz) < 1) return;
            seen.add(nx + ',' + nz);
            queue.push([nx, nz]);
        });
    }
    return seen;
}

function square(px, pz, r) {
    const out = [];
    for (let x = px - r; x <= px + r; x++) for (let z = pz - r; z <= pz + r; z++) out.push({ x, z });
    return out;
}

function neighbourStep(k, m, y) {
    const px = Math.floor(m.x);
    const pz = Math.floor(m.z);
    const best = pick(square(px, pz, 1).filter((t) => t.x !== px || t.z !== pz), (t) => {
        const w = weight(k, t.x, y, t.z);
        return w >= 3 && head(k, t.x, y, t.z) ? w * 100 - Math.hypot(t.x + 0.5 - m.x, t.z + 0.5 - m.z) * 5 : null;
    });
    return best && centre(best.x, y, best.z);
}

function jumpTarget(k, m, y, others) {
    const best = pick(square(Math.floor(m.x), Math.floor(m.z), 5), (t) => {
        const w = weight(k, t.x, y, t.z);
        const d = Math.hypot(t.x + 0.5 - m.x, t.z + 0.5 - m.z);
        if (w < 4 || d < 1.45 || d > 4.45 || !head(k, t.x, y, t.z)) return null;
        for (let i = 1, n = Math.ceil(d / 0.5); i < n; i++) {
            if (!head(k, Math.floor(m.x + ((t.x + 0.5 - m.x) * i) / n), y, Math.floor(m.z + ((t.z + 0.5 - m.z) * i) / n))) return null;
        }
        const around = square(t.x, t.z, 1).filter((c) => (c.x !== t.x || c.z !== t.z) && weight(k, c.x, y, c.z) >= 2).length;
        const crowd = others.filter((o) => Math.hypot(o.x - t.x - 0.5, o.z - t.z - 0.5) <= 3.5).length;
        return w * 25 + around * 10 - d * 4 - crowd * 20;
    });
    return best && centre(best.x, y, best.z);
}

function migrate(k, m, y, others) {
    const px = Math.floor(m.x);
    const pz = Math.floor(m.z);
    const here = island(k, px, y, pz);
    // shortcut: every third tile only, flooding every candidate is too slow in JS.
    const best = pick(square(px, pz, 12).filter((t) => (t.x + t.z) % 3 === 0 && !here.has(t.x + ',' + t.z)), (t) => {
        const w = weight(k, t.x, y, t.z);
        const d = Math.hypot(t.x - px, t.z - pz);
        if (w < 3 || d < 2 || d > 12 || !head(k, t.x, y, t.z)) return null;
        const size = island(k, t.x, y, t.z).size;
        if (size < here.size + 4) return null;
        return size * 10 + w * 20 - d * 6 - others.filter((o) => Math.hypot(o.x - t.x, o.z - t.z) <= 5).length * 15;
    });
    return best && centre(best.x, y, best.z);
}

function rescue(k, m, y) {
    const best = pick(square(Math.floor(m.x), Math.floor(m.z), 14), (t) => {
        const w = weight(k, t.x, y, t.z);
        return w >= 3 && head(k, t.x, y, t.z) ? w * 1000 - Math.hypot(t.x + 0.5 - m.x, t.z + 0.5 - m.z) : null;
    });
    return best && centre(best.x, y, best.z);
}

export const volcanoGame = {
    names: ['volcano'],
    start: (k, s) => {
        s.target = null;
        s.since = 0;
        s.mode = 'anchor';
        s.anchor = null;
        s.look = null;
        s.camera = createCamera('STANDARD');
    },
    frame: (k, s) => {
        if (!s.look || k.pathing()) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        const y = Math.floor(m.y - 0.2);
        const x = Math.floor(m.x);
        const z = Math.floor(m.z);
        const stand = () => {
            s.target = null;
            s.mode = 'anchor';
            k.stopPath();
            if (s.anchor === null) s.anchor = m.yaw;
            const now = Date.now();
            s.look = { yaw: s.anchor + Math.sin(now / 1600) * 7.5, pitch: 24 + Math.cos(now / 1300) * 2.5 };
            k.keys({ shift: true });
        };
        if (weight(k, x, y, z) >= 4) {
            if (s.target && Math.hypot(s.target.x - m.x, s.target.z - m.z) <= 0.45) s.target = null;
            if (!s.target) return stand();
        }
        s.anchor = null;
        // A target is kept while it is safe. Choosing anew every tick made it turn back and forth until the ground was gone.
        const safe = s.target && weight(k, Math.floor(s.target.x), y, Math.floor(s.target.z));
        if (!s.target || safe < 3 || k.tick - s.since > 40) {
            const others = k.players();
            const set = (mode, target) => {
                s.mode = mode;
                s.target = target;
                s.since = k.tick;
                return !!target;
            };
            const step = neighbourStep(k, m, y);
            const good = step && weight(k, Math.floor(step.x), y, Math.floor(step.z)) >= 4;
            (good && set('step', step)) || set('jump', jumpTarget(k, m, y, others)) || set('step', step) || set('migrate', migrate(k, m, y, others)) || set('rescue', rescue(k, m, y));
        }
        if (!s.target) return k.keys({});
        const dx = s.target.x - m.x;
        const dz = s.target.z - m.z;
        const d = Math.hypot(dx, dz);
        if (m.ground && d <= 0.42 && weight(k, x, y, z) >= 4) return stand();
        s.look = { yaw: yawTo(dx, dz), pitch: Math.max(14, Math.min(32, 24 - d * 1.5)) };
        if (d > 4.5 && k.fails < 3) return k.go(s.target); // another island: that takes a planned way
        // The keys work whichever way we look, so it sets off at once and turns on the way.
        const hole = (r) => weight(k, Math.floor(m.x + (dx / d) * r), y, Math.floor(m.z + (dz / d) * r)) < 1;
        const facing = Math.abs(wrap(s.look.yaw - m.yaw)) < 40;
        k.walk(s.target, { sprint: facing && d > 1.2, jump: m.ground && d > 0.8 && (hole(0.35) || hole(0.6)) });
    },
};
