// Port of AnvilSpleefHandler.java: when an anvil is coming down on our column (or the floor is gone),
// move to the safest nearby block; step there directly, or use the parkour pathfinder across gaps.

import { createCamera } from '../mod/camera';
import { yawTo } from '../logic';

const RING4 = [[0, 1], [0, -1], [1, 0], [-1, 0]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

const solid = (k, x, y, z) => !k.passable(x, y, z) && k.block(x, y, z) !== 'water';
const open = (k, x, y, z) => k.passable(x, y, z) && k.passable(x, y + 1, z);
const under = (anvils, x, z) => anvils.some((a) => Math.hypot(a.x - x, a.z - z) <= 0.88);
const nearestAnvil = (anvils, x, z) => anvils.reduce((d, a) => Math.min(d, Math.hypot(a.x - x, a.z - z)), 999);
const valid = (k, anvils, x, y, z) => solid(k, x, y - 1, z) && open(k, x, y, z) && !under(anvils, x + 0.5, z + 0.5);

function anvilsAround(k, m) {
    const out = k.entities('falling_block').filter((e) => e.y >= m.y + 0.5 && e.y <= m.y + 35);
    const px = Math.floor(m.x);
    const py = Math.floor(m.y);
    const pz = Math.floor(m.z);
    for (let x = px - 1; x <= px + 1; x++) {
        for (let z = pz - 1; z <= pz + 1; z++) {
            for (let y = py + 2; y <= py + 22; y++) {
                if (!k.block(x, y, z).endsWith('anvil')) continue;
                out.push({ x: x + 0.5, y, z: z + 0.5 });
                break;
            }
        }
    }
    return out;
}

// Solid neighbours: a roomy spot gives the next dodge more choices.
function roomy(k, x, y, z) {
    let n = 0;
    for (const pair of RING4.concat(DIAG)) {
        // not "const [a, b] of": Rhino repeats the first pair
        const a = pair[0];
        const b = pair[1];
        if (solid(k, x + a, y - 1, z + b)) n++;
    }
    return n;
}

export function findSafe(k, anvils, m) {
    const px = Math.floor(m.x);
    const py = Math.floor(m.y);
    const pz = Math.floor(m.z);
    let best = null;
    let score = -Infinity;
    const offer = (x, z, value) => {
        if (value <= score) return;
        score = value;
        best = { x: x + 0.5, y: py, z: z + 0.5 };
    };
    const near = (x, z, base) => offer(x, z, base + roomy(k, x, py, z) * 5 + Math.min(nearestAnvil(anvils, x + 0.5, z + 0.5), 5) * 4);
    RING4.forEach(([a, b]) => valid(k, anvils, px + a, py, pz + b) && near(px + a, pz + b, 100));
    DIAG.forEach(([a, b]) => {
        if (valid(k, anvils, px + a, py, pz + b) && (solid(k, px + a, py - 1, pz) || solid(k, px, py - 1, pz + b))) near(px + a, pz + b, 90);
    });
    if (best && score > 115) return best;

    const clear = (tx, tz) => {
        const steps = Math.ceil(Math.hypot(tx - m.x, tz - m.z) / 0.5);
        for (let i = 1; i < steps; i++) if (!open(k, Math.floor(m.x + ((tx - m.x) * i) / steps), py, Math.floor(m.z + ((tz - m.z) * i) / steps))) return false;
        return true;
    };
    const ring = (r, fn) => {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) if (Math.max(Math.abs(dx), Math.abs(dz)) === r) fn(px + dx, pz + dz, Math.hypot(px + dx + 0.5 - m.x, pz + dz + 0.5 - m.z));
        }
    };
    for (let r = 2; r <= 10 && !(r > 5 && best); r++) {
        ring(r, (x, z, d) => {
            if (!valid(k, anvils, x, py, z) || d < 1.4 || d > 10.5 || (d <= 4.5 && !clear(x + 0.5, z + 0.5))) return;
            offer(x, z, roomy(k, x, py, z) * 10 + Math.min(nearestAnvil(anvils, x + 0.5, z + 0.5), 6) * 6 - d * 3.5);
        });
    }
    // Nothing clear of anvils: the spot furthest from one.
    for (let r = 1; r <= 6 && !best; r++) {
        ring(r, (x, z, d) => {
            if (solid(k, x, py - 1, z) && open(k, x, py, z)) offer(x, z, nearestAnvil(anvils, x + 0.5, z + 0.5) * 10 - d * 2);
        });
    }
    return best;
}

export const anvilSpleefGame = {
    names: ['anvil spleef'],
    start: (k, s) => {
        s.safe = null;
        s.parkour = false;
        s.camera = createCamera('STANDARD');
    },
    frame: (k, s) => {
        if (!s.safe || s.parkour) return;
        const m = k.me();
        if (Math.hypot(s.safe.x - m.x, s.safe.z - m.z) < 0.15) return;
        s.camera.set(k, yawTo(s.safe.x - m.x, s.safe.z - m.z), 26);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        const py = Math.floor(m.y);
        const anvils = anvilsAround(k, m);
        const done = () => {
            s.safe = null;
            s.parkour = false;
            k.keys({});
        };
        if (!under(anvils, m.x, m.z) && !s.safe && solid(k, Math.floor(m.x), py - 1, Math.floor(m.z))) return done();
        const bad = !s.safe || under(anvils, s.safe.x, s.safe.z) || !solid(k, Math.floor(s.safe.x), s.safe.y - 1, Math.floor(s.safe.z));
        if (bad) {
            s.safe = findSafe(k, anvils, m);
            s.parkour = false;
            k.stopPath();
        }
        if (!s.safe) return k.keys({});
        const dx = s.safe.x - m.x;
        const dz = s.safe.z - m.z;
        const d = Math.hypot(dx, dz);
        if (m.ground && d <= 0.42) return done();
        const gap = k.passable(Math.floor(m.x + (dx / d) * 0.55), Math.floor(m.y - 0.5), Math.floor(m.z + (dz / d) * 0.55));
        if (d > 1.45 || gap || s.parkour) {
            s.parkour = true;
            return k.go(s.safe);
        }
        k.walk(s.safe, { sprint: false });
    },
};
