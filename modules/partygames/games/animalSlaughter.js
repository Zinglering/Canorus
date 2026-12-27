// Port of AnimalSlaughterHandler.java: kill the most valuable green animal per swing and distance, never
// touching the red (penalty) ones, or swinging through them.

import { S } from '../mod/settings';
import { getRawPlayer } from '../../../core/Compat';
import { createCamera } from '../mod/camera';
import { deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const KINDS = {
    cow: { points: 5, hits: 3, aim: 0.85 },
    mooshroom: { points: 5, hits: 3, aim: 0.85 },
    pig: { points: 3, hits: 2, aim: 0.6 },
    chicken: { points: 1, hits: 1, aim: 0.35 },
    sheep: { points: 1, hits: 1, aim: 0.6 },
    rabbit: { points: 1, hits: 1, aim: 0.35 },
};

// Component toString keeps the colour as "color=red"; older formatting keeps the section code.
const RED = /§[c4]|color=(red|dark_red)\b/i;
export const isPenalty = (e) => RED.test(e.rawName) || /-\s*\d|-%|penalty|danger|trap/i.test(e.rawName ? e.name : '');

export function score(points, hits, dist, damaged, current) {
    let base = points / Math.max(1, hits) / Math.pow(Math.max(1.5, dist), 1.55);
    if (points >= 5) base *= 1.4;
    else if (points >= 3) base *= 1.22;
    else if (dist > 4) base *= 0.72;
    if (damaged && points >= 3) base *= dist <= 10 ? 1.4 : 1.15;
    return current ? base * 1.2 : base;
}

function swingBlocked(eye, target, traps) {
    const seg = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const len = seg.x * seg.x + seg.y * seg.y + seg.z * seg.z;
    if (len < 1e-6) return false;
    return traps.some((e) => {
        const w = e.type === 'chicken' ? 0.5 : 0.9;
        const h = e.type === 'chicken' ? 0.7 : 1.3;
        const my = e.y + h * 0.5;
        const t = ((e.x - eye.x) * seg.x + (my - eye.y) * seg.y + (e.z - eye.z) * seg.z) / len;
        if (t < 0 || t > 1.08) return false;
        return Math.hypot(e.x - eye.x - seg.x * t, e.z - eye.z - seg.z * t) <= w * 0.5 + 0.45 && Math.abs(my - eye.y - seg.y * t) <= h * 0.6 + 0.45;
    });
}

function steer(k, m, yaw, dy, sprint) {
    const turn = wrap(yaw - m.yaw);
    const side = Math.abs(turn);
    const w = side <= 72;
    k.keys({
        w,
        s: side > 115,
        d: turn > 28 && side <= 115,
        a: turn < -28 && side <= 115,
        space: !!getRawPlayer().horizontalCollision || (dy > 0.55 && m.ground),
        sprint: sprint && w,
    });
}

export const animalSlaughterGame = {
    names: ['animal slaughter'],
    start: (k, s) => {
        s.traps = new Set();
        s.centre = null;
        s.target = null;
        s.hitTarget = null;
        s.hitAt = 0;
        s.quadrant = 0;
        s.patrol = 0;
        s.look = null;
        s.camera = createCamera('FAST_TRACK');
    },
    frame: (k, s) => {
        if (!s.look || k.pathing()) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        k.hold((i) => i.endsWith('_sword'));
        if (!s.centre) s.centre = { x: m.x, z: m.z };
        const stands = k.entities('armor_stand').filter(isPenalty);
        const near = k.entities().filter((e) => KINDS[e.type] && Math.abs(e.y - m.y) <= 10 && Math.hypot(e.x - m.x, e.z - m.z) <= 50);
        near.forEach((e) => {
            const marked = isPenalty(e) || stands.some((a) => Math.abs(a.x - e.x) <= 1.25 && Math.abs(a.z - e.z) <= 1.25 && a.y - e.y >= -0.8 && a.y - e.y <= 2.8);
            if (marked) s.traps.add(e.id);
        });
        if (near.length >= 3) {
            const cx = near.reduce((a, e) => a + e.x, 0) / near.length;
            const cz = near.reduce((a, e) => a + e.z, 0) / near.length;
            s.centre = { x: s.centre.x * 0.9 + cx * 0.1, z: s.centre.z * 0.9 + cz * 0.1 };
        }
        const animal = pick(near.filter((e) => !s.traps.has(e.id)), (e) => {
            const kind = KINDS[e.type];
            const hp = Number(e.mc.getHealth());
            const max = Number(e.mc.getMaxHealth());
            const damaged = Number(e.mc.hurtTime) > 0 || (hp > 0 && hp < max - 0.5);
            let hits = kind.hits;
            if (hp > 0 && max > 0 && hits > 1) hits = Math.max(1, Math.ceil((hp / max) * hits));
            return score(kind.points, hits, Math.hypot(e.x - m.x, e.z - m.z), damaged, e.id === s.target);
        });
        s.target = animal ? animal.id : null;

        if (!animal) {
            let goal = s.centre;
            if (Math.hypot(s.centre.x - m.x, s.centre.z - m.z) <= 4.5) {
                if (++s.patrol >= 35) {
                    s.patrol = 0;
                    s.quadrant = (s.quadrant + 1) % 4;
                }
                const a = s.quadrant * Math.PI * 0.5 + 0.4;
                goal = { x: s.centre.x + Math.cos(a) * 7.5, z: s.centre.z + Math.sin(a) * 7.5 };
            }
            const yaw = yawTo(goal.x - m.x, goal.z - m.z);
            s.look = { yaw, pitch: 8 };
            return steer(k, m, yaw, 0, true);
        }

        const eye = k.eye();
        const at = { x: animal.x, y: animal.y + KINDS[animal.type].aim, z: animal.z };
        const flat = Math.hypot(at.x - m.x, at.z - m.z);
        const yaw = yawTo(at.x - m.x, at.z - m.z);
        const pitch = Math.max(-75, Math.min(75, -deg(Math.atan2(at.y - eye.y, Math.max(0.2, flat)))));
        s.look = { yaw, pitch };
        const blocked = swingBlocked(eye, at, near.filter((e) => s.traps.has(e.id)));
        if (blocked && flat <= 4) return steer(k, m, yaw + 75, animal.y - m.y, true);
        // Path only when something is in the way; open ground is steered directly.
        if (flat > 2.8 && !k.clearLine({ x: m.x, y: m.y + 0.6, z: m.z }, { x: animal.x, y: animal.y + 0.6, z: animal.z })) return k.go(animal, { parkour: false, radius: 2.4 });
        steer(k, m, yaw, animal.y - m.y, flat > 1.3);
        if (blocked) return;

        const hovered = Client.getMinecraft().crosshairPickEntity;
        const over = !!hovered && Number(hovered.getId()) === animal.id;
        if (hovered && s.traps.has(Number(hovered.getId()))) return;
        const reach = (flat <= S.meleeReach && Math.hypot(flat, at.y - eye.y) <= 3.7) || over;
        const aligned = (Math.abs(wrap(yaw - m.yaw)) <= 22 && Math.abs(pitch - m.pitch) <= 22) || over;
        if (!reach || !aligned) return;
        const chicken = animal.type === 'chicken';
        if (!chicken && Number(animal.mc.hurtTime) > 3) return;
        if (Date.now() - s.hitAt < (!chicken && animal.id === s.hitTarget ? S.animalDelay : 100)) return;
        k.click();
        s.hitAt = Date.now();
        s.hitTarget = animal.id;
    },
};
