// Port of SuperSheepHandler.java: steer into the longest clear heading among nine, swing across a rival
// flying alongside to box them in, and jump only when every heading is shut.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';
import { wrap } from '../mod/util';

const OFFSETS = [-40, -25, -15, -7.5, 0, 7.5, 15, 25, 40];
const FAR = 12;

const dir = (yaw) => ({ x: -Math.sin((yaw * Math.PI) / 180), z: Math.cos((yaw * Math.PI) / 180) });

function danger(k, x, z, floor, m) {
    if (x === Math.floor(m.x) && z === Math.floor(m.z)) return false;
    const ground = k.block(x, floor, z);
    if (ground === 'air' || ground === 'water' || ground === 'lava') return true;
    for (let dy = 0; dy <= 2; dy++) {
        const b = k.block(x, floor + dy, z);
        if (b.endsWith('_wool') || b.endsWith('_pane') || (dy > 0 && !k.passable(x, floor + dy, z))) return true;
    }
    return false;
}

// Distance to the first danger along a heading.
function clearance(k, yaw, floor, m, max) {
    const d = dir(yaw);
    for (let t = 0.8; t <= max; t += 0.4) if (danger(k, Math.floor(m.x + d.x * t), Math.floor(m.z + d.z * t), floor, m)) return t;
    return max;
}

function trapYaw(k, m, floor) {
    for (const p of k.players()) {
        const dx = p.x - m.x;
        const dz = p.z - m.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 9 || d2 > 121 || Math.abs(wrap(Number(p.mc.getYRot()) - m.yaw)) > 35) continue;
        const f = dir(m.yaw);
        const ahead = dx * f.x + dz * f.z;
        const side = dx * f.z - dz * f.x;
        if (ahead < -2 || ahead > 3.5 || Math.abs(side) < 1.8 || Math.abs(side) > 6.5) continue;
        const yaw = m.yaw + (side > 0 ? 26 : -26);
        if (clearance(k, yaw, floor, m, 6.5) >= 6.5) return yaw;
    }
    return null;
}

export const superSheepGame = {
    names: ['super sheep'],
    start: (k, s) => {
        s.yaw = null;
        s.cooldown = 0;
        s.pitch = { from: 1, to: 2, at: 0, ms: 2000 };
        s.camera = createCamera('STEERING');
    },
    frame: (k, s) => {
        if (s.yaw === null) return;
        const now = Date.now();
        const p = s.pitch;
        if (now - p.at >= p.ms) {
            p.from = p.to;
            p.to = -2.5 + Math.random() * 7.5;
            p.at = now;
            p.ms = 1400 + Math.random() * 1800;
        }
        const t = Math.max(0, Math.min(1, (now - p.at) / p.ms));
        s.camera.set(k, s.yaw, p.from + (p.to - p.from) * t * t * (3 - 2 * t));
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        if (s.yaw === null) s.yaw = m.yaw;
        const py = Math.floor(m.y);
        // The sheep's own trail lies where it stands and is not the floor.
        const found = [0, -1, -2, -3].find((dy) => {
            const b = k.block(Math.floor(m.x), py + dy, Math.floor(m.z));
            return b !== 'air' && b !== 'water' && b !== 'lava' && !b.endsWith('_wool') && !b.endsWith('_pane');
        });
        const floor = found === undefined ? py - 1 : py + found;
        const trap = trapYaw(k, m, floor);
        const free = OFFSETS.map((o) => clearance(k, m.yaw + o, floor, m, FAR));
        let best = 4;
        let top = -Infinity;
        OFFSETS.forEach((o, i) => {
            let score = free[i] + (Math.abs(o) < 1 ? 1.8 : Math.abs(o) <= 15 ? 1 : -0.4);
            if (free[i] >= 5.5) {
                const d = dir(m.yaw + o);
                for (const side of [-1.5, 1.5]) {
                    if (!danger(k, Math.floor(m.x + d.x * 4.5 - d.z * side), Math.floor(m.z + d.z * 4.5 + d.x * side), floor, m)) score += 0.5;
                }
            }
            if (trap !== null && Math.abs(wrap(m.yaw + o - trap)) <= 12 && free[i] >= 6) score += 4.5;
            if (score > top) {
                top = score;
                best = i;
            }
        });
        s.yaw += Math.max(-S.sheepTurn, Math.min(S.sheepTurn, wrap(m.yaw + OFFSETS[best] - s.yaw)));

        let jump = false;
        if (s.cooldown > 0) s.cooldown--;
        else if (free[4] >= 0.8 && free[4] <= 1.45 && Math.max.apply(null, free) <= 2.2) {
            jump = true;
            s.cooldown = 12;
        }
        k.keys({ space: jump });
    },
};
