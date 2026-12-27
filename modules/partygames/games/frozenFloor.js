// Port of FrozenFloorHandler.java: stay well inside the donut of ice (recovering from knockback and slides),
// circle it, dodge, and snowball whoever is closest to an edge with target lead.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';
import { createFollower } from '../mod/path';
import { pick, wrap } from '../mod/util';
import { elevation, PROJECTILES, yawTo } from '../logic';

const R = 24;
const N = R * 2 + 1;
const DECAY = 0.91;
const NOT_FLOOR = /^(air|water|lava|short_grass|snow)$|carpet/;

const floorAt = (k, x, y, z) => !NOT_FLOOR.test(k.block(x, y, z));

// Manhattan distance to the nearest hole for every cell.
export function edgeDistances(solid, size) {
    const dist = solid.map((v) => (v ? Infinity : 0));
    const queue = [];
    dist.forEach((d, i) => d === 0 && queue.push(i));
    for (let h = 0; h < queue.length; h++) {
        const i = queue[h];
        const x = (i / size) | 0;
        const z = i % size;
        [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]].forEach(([nx, nz]) => {
            const n = nx * size + nz;
            if (nx < 0 || nz < 0 || nx >= size || nz >= size || dist[n] <= dist[i] + 1) return;
            dist[n] = dist[i] + 1;
            queue.push(n);
        });
    }
    return dist;
}

const cellAt = (g, x, z) => {
    const ix = Math.floor(x) - (g.ox - R);
    const iz = Math.floor(z) - (g.oz - R);
    return ix >= 0 && iz >= 0 && ix < N && iz < N ? ix * N + iz : -1;
};
const solidAt = (g, x, z) => {
    const i = cellAt(g, x, z);
    return i >= 0 && g.solid[i];
};
const edgeAt = (g, x, z) => {
    const i = cellAt(g, x, z);
    return i >= 0 ? g.edge[i] : 0;
};

// Donut centre from the connected floor under us.
function calibrate(k, s, m) {
    const px = Math.floor(m.x);
    const pz = Math.floor(m.z);
    let seed = null;
    for (let r = 0; r <= 4 && !seed; r++) {
        for (let dx = -r; dx <= r && !seed; dx++) {
            for (let dz = -r; dz <= r && !seed; dz++) if (floorAt(k, px + dx, s.floor, pz + dz)) seed = [px + dx, pz + dz];
        }
    }
    const queue = seed ? [seed] : [];
    const seen = new Set(seed ? [seed.join()] : []);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < queue.length; i++) {
        const [x, z] = queue[i];
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
        [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]].forEach(([nx, nz]) => {
            if (Math.abs(nx - seed[0]) > 42 || Math.abs(nz - seed[1]) > 42 || seen.has(nx + ',' + nz)) return;
            seen.add(nx + ',' + nz);
            if (floorAt(k, nx, s.floor, nz)) queue.push([nx, nz]);
        });
    }
    const found = queue.length >= 35;
    const cx = found ? (minX + maxX + 1) / 2 : px + 0.5;
    const cz = found ? (minZ + maxZ + 1) / 2 : pz + 0.5;
    return { found, cx, cz, ox: found ? Math.round(cx) : px, oz: found ? Math.round(cz) : pz, solid: [], edge: [] };
}

function refresh(k, s, g) {
    const solid = [];
    let count = 0;
    let inner = Infinity;
    let outer = 0;
    for (let ix = 0; ix < N; ix++) {
        for (let iz = 0; iz < N; iz++) {
            const x = g.ox - R + ix;
            const z = g.oz - R + iz;
            const is = floorAt(k, x, s.floor, z);
            solid.push(is);
            if (!is) continue;
            count++;
            const r = Math.hypot(x + 0.5 - g.cx, z + 0.5 - g.cz);
            inner = Math.min(inner, r);
            outer = Math.max(outer, r);
        }
    }
    g.solid = solid;
    g.edge = edgeDistances(solid, N);
    g.count = count;
    g.inner = count ? Math.max(0, inner - 0.5) : 4;
    g.outer = count ? outer : 15;
    g.maxEdge = g.edge.reduce((a, d, i) => (solid[i] && d > a ? d : a), 1);
}

export function overVoid(g, x, z, vx, vz, ticks) {
    for (let t = 1; t <= ticks; t++) {
        x += vx;
        z += vz;
        vx *= DECAY;
        vz *= DECAY;
        if (t >= 2 && !solidAt(g, x, z)) return true;
    }
    return false;
}

function bestTile(g, score) {
    let best = null;
    let top = -Infinity;
    for (let ix = 0; ix < N; ix++) {
        for (let iz = 0; iz < N; iz++) {
            const i = ix * N + iz;
            if (!g.solid[i]) continue;
            const x = g.ox - R + ix + 0.5;
            const z = g.oz - R + iz + 0.5;
            const v = score(x, z, g.edge[i]);
            if (v > top) {
                top = v;
                best = { x, z };
            }
        }
    }
    return best;
}

function drive(k, m, x, z, sprint) {
    const mag = Math.hypot(x, z);
    if (mag < 0.08) return k.keys({});
    const r = (m.yaw * Math.PI) / 180;
    const fwd = (x / mag) * -Math.sin(r) + (z / mag) * Math.cos(r);
    const right = (x / mag) * -Math.cos(r) + (z / mag) * -Math.sin(r);
    const w = fwd > 0.25;
    k.keys({ w, s: fwd < -0.25, d: right > 0.25, a: right < -0.25, sprint: sprint && w });
}

function move(k, s, g, m) {
    const danger = g.maxEdge >= 4 ? 2 : 1;
    let rx = m.x - g.cx;
    let rz = m.z - g.cz;
    let r = Math.hypot(rx, rz);
    if (r < 0.01) {
        rx = r = 1;
        rz = 0;
    }
    const tangent = () => ({ x: (-rz / r) * s.strafe, z: (rx / r) * s.strafe });
    let tan = tangent();
    const projected = overVoid(g, m.x, m.z, m.vx, m.vz, 7);
    const hole = g.found && g.inner >= 1.5 && r < g.inner + Math.min(2.2, Math.max(1, g.outer - g.inner) * 0.32);
    let x = 0;
    let z = 0;

    if (s.knock > 0 || projected || edgeAt(g, m.x, m.z) <= danger || hole) {
        const safe = bestTile(g, (cx, cz, ed) => ed * 24 - Math.hypot(cx - m.x, cz - m.z) * 1.1);
        s.goal = safe;
        if (safe) {
            const len = Math.hypot(safe.x - m.x, safe.z - m.z);
            if (len > 0.25) {
                x += ((safe.x - m.x) / len) * 1.65;
                z += ((safe.z - m.z) / len) * 1.65;
            } else {
                if (edgeAt(g, m.x + tan.x * 2, m.z + tan.z * 2) < danger) {
                    s.strafe = -s.strafe;
                    tan = tangent();
                }
                x += tan.x * 1.1;
                z += tan.z * 1.1;
            }
        }
        const speed = Math.hypot(m.vx, m.vz);
        if (speed > 0.05 && (projected || s.knock > 0)) {
            x -= (m.vx / speed) * 1.15;
            z -= (m.vz / speed) * 1.15;
        }
        const kb = Math.hypot(s.kb.x, s.kb.z);
        if (s.knock > 0 && kb > 0.01) {
            x -= (s.kb.x / kb) * 0.85;
            z -= (s.kb.z / kb) * 0.85;
        }
        s.follow.stop();
        return drive(k, m, x, z, false);
    }

    const stale = !s.goal || Math.hypot(s.goal.x - m.x, s.goal.z - m.z) < 2 || edgeAt(g, s.goal.x, s.goal.z) < Math.max(2, g.maxEdge - 1);
    if (stale) {
        if (--s.switchIn <= 0) {
            s.strafe = -s.strafe;
            s.switchIn = 22 + Math.floor(Math.random() * 24);
        }
        s.goal = bestTile(g, (cx, cz, ed) => {
            const d = Math.hypot(cx - m.x, cz - m.z);
            return d < 2.2 ? -Infinity : ed * 22 + (((cx - m.x) * tan.x + (cz - m.z) * tan.z) / d) * 4.5 - Math.abs(d - 5.5) * 1.4;
        });
        s.follow.stop();
    }
    const far = s.goal ? Math.hypot(s.goal.x - m.x, s.goal.z - m.z) : 0;
    if (far > 4.5 && !s.follow.busy()) s.follow.set([{ x: m.x, y: m.y, z: m.z }, { x: s.goal.x, y: m.y, z: s.goal.z }]);
    if (s.follow.busy() && !s.follow.tick(k, { radius: 1.4, ice: true, brake: false })) return;

    if (s.goal && far > 0.15) {
        x = ((s.goal.x - m.x) / far) * 1.35;
        z = ((s.goal.z - m.z) / far) * 1.35;
    }
    const gx = edgeAt(g, m.x + 1.5, m.z) - edgeAt(g, m.x - 1.5, m.z);
    const gz = edgeAt(g, m.x, m.z + 1.5) - edgeAt(g, m.x, m.z - 1.5);
    const grad = Math.hypot(gx, gz);
    if (grad > 0.1) {
        x += (gx / grad) * 0.55;
        z += (gz / grad) * 0.55;
    }
    const safeStep = (px, pz) => edgeAt(g, m.x + px * 2.5, m.z + pz * 2.5) > danger;
    k.entities('snowball').forEach((e) => {
        const dx = m.x - e.x;
        const dz = m.z - e.z;
        const d = Math.hypot(dx, dz);
        const speed = Math.hypot(e.vel.x, e.vel.z);
        if (d <= 0.5 || d >= 10 || speed <= 0.2 || Math.abs(e.y - m.y - 1) >= 2.5 || (dx * e.vel.x + dz * e.vel.z) / (d * speed) <= 0.75) return;
        let px = -e.vel.z / speed;
        let pz = e.vel.x / speed;
        if (!safeStep(px, pz)) {
            px = -px;
            pz = -pz;
        }
        if (safeStep(px, pz)) {
            x += px * 1.25;
            z += pz * 1.25;
        }
    });
    k.players().forEach((p) => {
        const d = Math.hypot(m.x - p.x, m.z - p.z);
        if (d > 0.5 && d < 6.5 && safeStep((m.x - p.x) / d, (m.z - p.z) / d)) {
            x += ((m.x - p.x) / d) * 0.75;
            z += ((m.z - p.z) / d) * 0.75;
        }
    });
    if (Math.hypot(x, z) < 0.25) {
        x = tan.x * 1.1;
        z = tan.z * 1.1;
    }
    drive(k, m, x, z, edgeAt(g, m.x, m.z) >= 4 && Math.hypot(m.vx, m.vz) < 0.24 && !overVoid(g, m.x, m.z, x * 0.3, z * 0.3, 6));
}

function selectTarget(k, s, g, m) {
    const eye = k.eye();
    return pick(k.players(), (p) => {
        const d = Math.hypot(p.x - m.x, p.z - m.z);
        if (Math.abs(p.y - (s.floor + 1)) > 5 || d < 2 || d > 24 || !k.clearLine(eye, { x: p.x, y: p.y + 1.1, z: p.z })) return null;
        const dx = (p.x - m.x) / d;
        const dz = (p.z - m.z) / d;
        // Bonus when the knockback would push them off.
        const push = [[1.6, 55], [3, 36], [4.5, 18]].find(([n]) => !solidAt(g, p.x + dx * n, p.z + dz * n));
        return (6 - Math.min(6, edgeAt(g, p.x, p.z))) * 22 + (push && g.count ? push[1] : 0) + (d >= 4 && d <= 22 ? 20 : 5) - d * 0.75 + (p.id === s.target ? 10 : 0);
    });
}

export const frozenFloorGame = {
    names: ['frozen floor'],
    start: (k, s) => {
        s.floor = null;
        s.grid = null;
        s.last = null;
        s.prev = { x: 0, z: 0 };
        s.wasGround = true;
        s.knock = 0;
        s.kb = { x: 0, z: 0 };
        s.strafe = 1;
        s.switchIn = 35;
        s.goal = null;
        s.target = null;
        s.vels = new Map();
        s.nextThrow = 0;
        s.look = null;
        s.ticks = 0;
        s.follow = createFollower();
        s.camera = createCamera('FAST_TRACK');
    },
    frame: (k, s) => {
        if (!s.look) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        // shortcut: only snowballs already in the hotbar are used.
        const armed = k.hold((i) => i === 'snowball');

        const count = s.grid ? s.grid.count : 0;
        if (m.ground || s.floor === null || count < 10) {
            const y = Math.floor(m.y - 0.15);
            const found = [0, -1, -2].map((d) => y + d).find((v) => floorAt(k, Math.floor(m.x), v, Math.floor(m.z)));
            if (found !== undefined && found !== s.floor) {
                s.floor = found;
                s.grid = s.goal = null;
                s.follow.stop();
            } else if (s.floor === null) s.floor = y;
        }
        const off = s.grid && s.grid.found && (Math.abs(m.x - s.grid.ox) > R - 6 || Math.abs(m.z - s.grid.oz) > R - 6);
        if (!s.grid || !s.grid.found || off) {
            if (!s.grid || k.tick % 5 === 0) {
                s.grid = calibrate(k, s, m);
                refresh(k, s, s.grid);
            }
        } else if (++s.ticks % 5 === 0) refresh(k, s, s.grid); // shortcut: ice breaks, but a re-read every tick is too slow in JS
        const g = s.grid;

        if (s.last && (Math.hypot(m.vx - s.prev.x, m.vz - s.prev.z) > 0.22 || (s.wasGround && m.vy > 0.2))) {
            s.knock = 10;
            s.kb = { x: m.vx - s.prev.x, z: m.vz - s.prev.z };
        }
        if (s.knock > 0) s.knock--;
        s.last = m;
        s.prev = { x: m.vx, z: m.vz };
        s.wasGround = m.ground;

        const enemy = selectTarget(k, s, g, m);
        s.target = enemy ? enemy.id : null;
        move(k, s, g, m);

        s.look = null;
        if (!enemy) {
            const r = Math.hypot(m.x - g.cx, m.z - g.cz);
            if (g.found && r > 0.5) s.look = { yaw: yawTo((-(m.z - g.cz) / r) * s.strafe, ((m.x - g.cx) / r) * s.strafe), pitch: 6 };
            return;
        }
        const old = s.vels.get(enemy.id) || enemy.vel;
        const jump = Math.hypot(enemy.vel.x, enemy.vel.z) > 1.5;
        const v = { x: jump ? 0 : old.x * 0.35 + enemy.vel.x * 0.65, y: old.y * 0.35 + enemy.vel.y * 0.65, z: jump ? 0 : old.z * 0.35 + enemy.vel.z * 0.65 };
        s.vels.set(enemy.id, v);

        const eye = k.eye();
        let x = enemy.x;
        let y = enemy.y + 1.08;
        let z = enemy.z;
        for (let i = 0; i < 2; i++) {
            const flat = Math.hypot(x - eye.x, z - eye.z);
            const t = Math.max(0.5, Math.min(20, flat / (1.5 * 0.94)));
            x = enemy.x + v.x * t;
            z = enemy.z + v.z * t;
            y = enemy.y + (flat > 10 ? 1.24 : 1.08) + Math.max(-0.5, Math.min(0.6, v.y * t * 0.5));
        }
        const flat = Math.hypot(x - eye.x, z - eye.z);
        const shot = elevation(flat, y - eye.y, PROJECTILES.egg); // snowballs fly like eggs
        if (!shot) return;
        s.look = { yaw: yawTo(x - eye.x, z - eye.z), pitch: shot.pitch };
        if (!armed || Date.now() < s.nextThrow) return;
        if (Math.abs(wrap(s.look.yaw - m.yaw)) <= (flat < 6 ? 13 : 8.5) && Math.abs(s.look.pitch - m.pitch) <= (flat < 6 ? 11 : 7.5)) {
            const close = edgeAt(g, enemy.x, enemy.z) <= 2;
            s.nextThrow = Date.now() + (close ? S.frozenDelay * 0.8 + Math.random() * 28 : S.frozenDelay + Math.random() * 38);
            k.use();
        }
    },
};
