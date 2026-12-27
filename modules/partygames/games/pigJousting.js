// Port of PigJoustingHandler.java: pick the nearest or weakest rider, track a drifting point on their body
// per frame with led velocity, and swing at 75-130 ms.

import { S } from '../mod/settings';
import { deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const health = (e) => {
    const hp = Number(e.mc.getHealth());
    const max = Number(e.mc.getMaxHealth());
    return hp > 0 && max > 0 ? Math.min(1, hp / max) : 1;
};

function score(k, m, e) {
    const d = Math.hypot(e.x - m.x, e.y - m.y, e.z - m.z);
    if (e.y - m.y > 5 || d > 45) return null;
    let value = k.canSee(e) ? d : d + 14;
    if (d <= 11) value -= (1 - health(e)) * 5;
    return -value;
}

export const pigJoustingGame = {
    names: ['pig jousting'],
    start: (k, s) => {
        s.target = null;
        s.vel = { x: 0, z: 0 };
        s.last = null;
        s.nextHit = 0;
        s.anchor = { x: 0, y: 1.25, z: 0 };
        s.want = { x: 0, y: 1.25, z: 0 };
        s.pickAt = 0;
        s.frameAt = 0;
        s.rem = { yaw: 0, pitch: 0 };
    },
    frame: (k, s) => {
        const now = Date.now();
        const dt = Math.min(0.08, (now - s.frameAt) / 1000);
        s.frameAt = now;
        const t = s.target;
        if (!t || dt < 0.001 || !t.mc.isAlive()) return;
        if (now >= s.pickAt) {
            s.pickAt = now + 250 + Math.random() * 200;
            s.want = { x: (Math.random() - 0.5) * 0.32, y: 1.05 + Math.random() * 0.5, z: (Math.random() - 0.5) * 0.32 };
        }
        const lerp = Math.min(1, dt * 5.5);
        ['x', 'y', 'z'].forEach((a) => (s.anchor[a] += (s.want[a] - s.anchor[a]) * lerp));
        const sec = now / 1000;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const ox = clamp(s.anchor.x + Math.sin(sec * 1.6) * 0.09 + Math.sin(sec * 3.3) * 0.04, -0.24, 0.24);
        const oy = clamp(s.anchor.y + Math.cos(sec * 1.2) * 0.12 + Math.sin(sec * 2.7) * 0.05, 0.85, 1.68);
        const oz = clamp(s.anchor.z + Math.cos(sec * 1.8) * 0.09 + Math.cos(sec * 3.5) * 0.04, -0.24, 0.24);

        const m = k.me();
        const dx = Number(t.mc.getX()) + s.vel.x * 1.4 + ox - m.x;
        const dy = Number(t.mc.getY()) + oy - (m.y + 1.5);
        const dz = Number(t.mc.getZ()) + s.vel.z * 1.4 + oz - m.z;
        const yawDiff = wrap(yawTo(dx, dz) - m.yaw);
        const pitchDiff = clamp(-deg(Math.atan2(dy, Math.max(0.1, Math.hypot(dx, dz)))), -25, 88) - m.pitch;
        const off = Math.hypot(yawDiff, pitchDiff);
        if (off < 0.02) return;
        const rate = off > 25 ? 450 + Math.min(300, (off - 25) * 5) : 120 + 330 * (off / 25) * (off / 25);
        const step = Math.min(off, rate * dt);
        const f = k.sensitivity() * 0.6 + 0.2;
        const unit = f * f * f * 8 * 0.15;
        const rawYaw = (yawDiff / off) * step + s.rem.yaw;
        const rawPitch = (pitchDiff / off) * step + s.rem.pitch;
        const yaw = Math.round(rawYaw / unit) * unit;
        const pitch = Math.round(rawPitch / unit) * unit;
        s.rem = { yaw: rawYaw - yaw, pitch: rawPitch - pitch };
        k.turnBy(yaw, clamp(m.pitch + pitch, -25, 88) - m.pitch);
    },
    tick: (k, s) => {
        const m = k.me();
        const riders = k.players();
        const best = pick(riders, (e) => score(k, m, e));
        let current = s.target && riders.find((e) => e.id === s.target.id);
        if (current && score(k, m, current) === null) current = null;
        if (!current) current = best;
        else if (best && best.id !== current.id && score(k, m, best) > score(k, m, current) + 1.5) current = best;
        if (!current) {
            s.target = null;
            return;
        }
        if (s.target && s.target.id === current.id && s.last) {
            const vx = current.x - s.last.x;
            const vz = current.z - s.last.z;
            if (Math.hypot(vx, vz) < 1.5) s.vel = { x: s.vel.x * 0.45 + vx * 0.55, z: s.vel.z * 0.45 + vz * 0.55 };
        } else s.vel = { x: 0, z: 0 };
        s.target = current;
        s.last = { x: current.x, z: current.z };

        k.hold((i) => i.endsWith('_sword'));
        const d = Math.hypot(current.x - m.x, current.y - m.y, current.z - m.z);
        const yawError = Math.abs(wrap(yawTo(current.x - m.x, current.z - m.z) - m.yaw));
        const mouseOver = current.mc === Client.getMinecraft().crosshairPickEntity;
        if ((mouseOver || (d <= 4 && (k.canSee(current) || d <= 3.2) && yawError <= 22)) && Date.now() >= s.nextHit) {
            k.click();
            s.nextHit = Date.now() + S.joustDelay + Math.random() * 56;
        }
    },
};
