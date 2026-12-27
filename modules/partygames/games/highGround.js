// Port of HighGroundHandler.java: climb to the highest red wool, hold its middle while sneaking, and knock
// rivals off without following them over the edge.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';
import { createScan, around } from '../mod/scan';
import { deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const RED = 'red_wool';

function onRed(k, x, y, z) {
    return [[0, 0], [0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]].some(([ox, oz]) =>
        [Math.floor(y - 0.2), Math.floor(y) - 1, Math.floor(y - 0.5)].some((by) => k.block(Math.floor(x + ox), by, Math.floor(z + oz)) === RED)
    );
}

function summit(hits) {
    if (!hits.length) return null;
    const top = hits.reduce((a, h) => Math.max(a, h.y), -Infinity);
    const level = hits.filter((h) => h.y === top);
    return {
        x: level.reduce((a, h) => a + h.x + 0.5, 0) / level.length,
        y: top + 1,
        z: level.reduce((a, h) => a + h.z + 0.5, 0) / level.length,
    };
}

function summitKeys(angle, sneak, sprint) {
    const side = Math.abs(angle);
    const w = side <= 75;
    const s = side > 115;
    return { w, s, d: angle > 30 && angle <= 155, a: angle < -30 && angle >= -155, shift: sneak, sprint: sprint && !sneak && w };
}

export const highGroundGame = {
    names: ['high ground'],
    start: (k, s) => {
        s.top = null;
        s.look = null;
        s.enemy = null;
        s.stuck = 0;
        s.near = Infinity;
        s.nearAt = 0;
        s.nextHit = 0;
        s.camera = createCamera('FAST_TRACK');
        s.scan = createScan(around(32, 6, 24), (kk, x, y, z) => kk.block(x, y, z) === RED);
    },
    frame: (k, s) => {
        if (!s.look || k.pathing()) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        if (!['stick', 'slime', 'cod', 'salmon'].some((n) => k.hold((i) => i === n || i.startsWith(n + '_')))) k.hold((i) => i.endsWith('_sword') || i === 'fishing_rod');
        if (!s.top) {
            const hits = s.scan.step(k, 8000);
            if (hits) s.top = summit(hits);
        }
        s.look = null;

        if (onRed(k, m.x, m.y, m.z)) {
            s.stuck = 0;
            s.near = Infinity;
            s.nearAt = k.tick;
            const centre = s.top || m;
            const enemy = pick(k.players(), (p) => {
                const us = Math.hypot(p.x - m.x, p.z - m.z);
                const mid = Math.hypot(p.x - centre.x, p.z - centre.z);
                const dy = p.y - centre.y;
                if (mid > 6.2 || us > 6.5 || dy < -2.3 || dy > 3.5) return null;
                return (onRed(k, p.x, p.y, p.z) ? 25 : 5) - us * 4.5 + mid * 1.8 + (p.id === s.enemy ? 6 : 0);
            });
            s.enemy = enemy ? enemy.id : null;
            if (!enemy) {
                if (s.top && Math.hypot(s.top.x - m.x, s.top.z - m.z) > 1.6) {
                    s.look = { yaw: yawTo(s.top.x - m.x, s.top.z - m.z), pitch: 5 };
                    return k.keys({ w: true, shift: true });
                }
                return k.keys({ shift: true });
            }
            const dx = enemy.x - m.x;
            const dz = enemy.z - m.z;
            const dy = enemy.y + 1.05 - (m.y + 1.62);
            const flat = Math.hypot(dx, dz);
            const yaw = yawTo(dx, dz);
            const pitch = Math.max(-55, Math.min(55, -deg(Math.atan2(dy, Math.max(0.25, flat)))));
            s.look = { yaw, pitch };
            if (s.top && Math.hypot(s.top.x - m.x, s.top.z - m.z) > 2.2) {
                k.keys(summitKeys(wrap(yawTo(s.top.x - m.x, s.top.z - m.z) - m.yaw), true, false));
            } else if (flat > 2.65 && flat <= 5.2 && onRed(k, m.x + (dx / flat) * 1.1, m.y, m.z + (dz / flat) * 1.1)) {
                k.keys(summitKeys(wrap(yaw - m.yaw), false, true));
            } else k.keys({ shift: true });
            const aligned = Math.abs(wrap(yaw - m.yaw)) <= 24 && Math.abs(pitch - m.pitch) <= 26;
            if (flat <= S.meleeReach && Math.hypot(flat, dy) <= 3.7 && aligned && Date.now() >= s.nextHit) {
                k.click();
                s.nextHit = Date.now() + S.meleeDelay + Math.random() * 70;
            }
            return;
        }

        if (!s.top) return k.keys({});
        // No closer for a second and a half: a ledge too high to jump straight at. Go round it.
        const left = Math.hypot(s.top.x - m.x, s.top.z - m.z) + Math.max(0, s.top.y - m.y) * 2;
        if (left < s.near - 0.5) {
            s.near = left;
            s.nearAt = k.tick;
        }
        if (k.pathing()) {
            if (k.tick - s.nearAt < 120) return;
            s.near = Infinity;
            s.nearAt = k.tick;
        } else if (k.tick - s.nearAt > 30) {
            if (k.fails < 2) return k.go(s.top, { radius: 2.5 });
            // No way found either: walk along the ledge for a while, then try again.
            const side = Math.floor(k.tick / 60) % 2 ? 1 : -1;
            if (k.tick - s.nearAt > 70) {
                k.fails = 0;
                s.near = Infinity;
                s.nearAt = k.tick;
            }
            return k.walk({ x: m.x - (s.top.z - m.z) * side, z: m.z + (s.top.x - m.x) * side }, { jump: true });
        }
        const dx = s.top.x - m.x;
        const dz = s.top.z - m.z;
        const dy = s.top.y - m.y;
        const yaw = yawTo(dx, dz);
        s.look = { yaw, pitch: Math.max(-20, Math.min(10, -deg(Math.atan2(dy, Math.max(1, Math.hypot(dx, dz)))))) };
        const turn = wrap(yaw - m.yaw);
        const w = Math.abs(turn) <= 105;
        let a = turn < -55;
        let d = turn > 55;
        const speed = Math.hypot(m.vx, m.vz);
        const r = (m.yaw * Math.PI) / 180;
        const blocked = !k.passable(Math.floor(m.x - Math.sin(r) * 0.65), Math.floor(m.y), Math.floor(m.z + Math.cos(r) * 0.65));
        s.stuck = speed < 0.05 && w ? s.stuck + 1 : 0;
        let space = blocked || (dy > 0.35 && speed < 0.16) || s.stuck >= 2;
        if (s.stuck >= 6) {
            space = true;
            a = Math.floor(s.stuck / 5) % 2 === 0;
            d = !a;
        }
        k.keys({ w, a, d, space, sprint: true });
    },
};
