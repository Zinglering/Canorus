// Port of DiveHandler.java: pick the nearest open water column, run off facing it, then steer the fall
// against our own momentum.

import { createCamera } from '../mod/camera';
import { yawTo } from '../logic';

function findWater(k, m) {
    const px = Math.floor(m.x);
    const pz = Math.floor(m.z);
    const top = Math.floor(m.y - 6);
    // Capped so void columns do not stall the tick.
    const bottom = Math.max(k.floorY, top - 80);
    const water = [];
    const solid = [];
    for (let x = px - 20; x <= px + 20; x++) {
        for (let z = pz - 20; z <= pz + 20; z++) {
            for (let y = top; y >= bottom; y--) {
                if (k.block(x, y, z) === 'water') {
                    water.push({ x, y, z });
                    break;
                }
                if (!k.passable(x, y, z)) {
                    solid.push({ x, y, z });
                    break;
                }
            }
        }
    }
    let best = null;
    let score = -Infinity;
    water.forEach((w) => {
        let clearance = 3;
        solid.forEach((o) => {
            if (Math.abs(o.y - w.y) <= 3) clearance = Math.min(clearance, Math.hypot(w.x - o.x, w.z - o.z));
        });
        const value = -Math.hypot(w.x + 0.5 - m.x, w.z + 0.5 - m.z) * 5 + clearance * 1.2;
        if (value > score) {
            score = value;
            best = { x: w.x + 0.5, y: w.y + 0.9, z: w.z + 0.5 };
        }
    });
    return best;
}

function columnIsWater(k, p, fromY) {
    for (let y = Math.floor(fromY - 1); y >= k.floorY; y--) {
        const x = Math.floor(p.x);
        const z = Math.floor(p.z);
        if (k.block(x, y, z) === 'water') return true;
        if (!k.passable(x, y, z)) return false;
    }
    return false;
}

export const diveGame = {
    names: ['dive'],
    start: (k, s) => {
        s.state = 'platform';
        s.target = null;
        s.spawnY = null;
        s.scans = 0;
        s.last = null;
        s.camera = createCamera('GENTLE');
    },
    frame: (k, s) => s.camera.frame(k),
    tick: (k, s) => {
        const m = k.me();
        const moved = s.last && Math.hypot(m.x - s.last.x, m.z - s.last.z) < 2 ? { x: m.x - s.last.x, z: m.z - s.last.z } : { x: 0, z: 0 };
        s.last = m;
        if (s.spawnY === null) s.spawnY = m.y;
        if (s.state !== 'platform') s.camera.set(k, m.yaw, 89);
        if (!s.target || (++s.scans % 8 === 0 && !columnIsWater(k, s.target, m.y))) s.target = findWater(k, m);

        const feet = k.block(Math.floor(m.x), Math.floor(m.y), Math.floor(m.z));
        const below = k.block(Math.floor(m.x), Math.floor(m.y - 0.5), Math.floor(m.z));
        if (feet === 'water' || below === 'water' || (s.spawnY - m.y > 30 && m.ground)) {
            s.state = 'landed';
            return k.keys({});
        }
        const reset = () => {
            s.state = 'platform';
            s.target = null;
        };
        if (s.state === 'landed') {
            if (m.y >= s.spawnY - 4) reset();
            return;
        }
        if (s.state === 'falling' && m.y >= s.spawnY - 3) reset();
        if (s.state === 'platform') {
            if (s.spawnY - m.y > 2.5) s.state = 'falling';
            else if (s.target) {
                s.camera.set(k, yawTo(s.target.x - m.x, s.target.z - m.z), 89);
                return k.keys({ w: true, space: true, sprint: true });
            } else return;
        }
        if (!s.target) return k.keys({});

        // Aim for where we would end up in 7.5 ticks, not where we are.
        const fast = Math.hypot(m.vx, m.vz) > 0.001;
        const x = s.target.x - (m.x + (fast ? m.vx : moved.x) * 7.5);
        const z = s.target.z - (m.z + (fast ? m.vz : moved.z) * 7.5);
        const r = (m.yaw * Math.PI) / 180;
        const forward = -x * Math.sin(r) + z * Math.cos(r);
        const right = -x * Math.cos(r) - z * Math.sin(r);
        k.keys({ w: forward > 0.08, s: forward < -0.08, d: right > 0.08, a: right < -0.08 });
    },
};
