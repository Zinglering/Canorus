// Port of RPG16Handler.java: splash-aim rockets ahead of the best target without hitting ourselves, strafe
// with double jumps, dodge flying pigs, and hunt from high ground when nobody is in sight.

import { S } from '../mod/settings';
import { getRawPlayer } from '../../../core/Compat';
import { createCamera } from '../mod/camera';
import { deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const ROCKET = 1.25;

export function priority(dist, seen, heightAdvantage, cluster, current) {
    let score = seen ? 85 : 0;
    if (dist >= 6 && dist <= 20) score += 35 - Math.abs(dist - 12) * 1.1;
    else if (dist < 6) score += 18 - (6 - dist) * 2.5;
    else score += Math.max(-25, 22 - (dist - 20) * 1.4);
    if (heightAdvantage > 0.5) score += Math.min(28, heightAdvantage * 5);
    return score + cluster * 30 + (current ? 10 : 0);
}

const solid = (k, x, y, z) => !k.passable(x, y, z);

function splashPoint(k, m, e) {
    const t = Math.min(22, Math.hypot(e.x - m.x, e.z - m.z) / ROCKET);
    const x = e.x + e.vel.x * t * 0.85;
    const z = e.z + e.vel.z * t * 0.85;
    let y = e.y + 0.5;
    // Aim at the ground under them: the blast does the rest.
    for (let by = Math.floor(e.y); by >= Math.floor(e.y) - 4; by--) {
        if (solid(k, Math.floor(x), by - 1, Math.floor(z)) && !solid(k, Math.floor(x), by, Math.floor(z))) {
            y = by + 0.45;
            break;
        }
    }
    return { x, y, z };
}

// Yaw to move towards to get out of an incoming pig's way, or null.
function pigDodge(k, m) {
    let yaw = null;
    let closest = Infinity;
    k.entities('pig').forEach((p) => {
        const dist = Math.hypot(p.x - m.x, p.z - m.z);
        if (dist > 22) return;
        const speed = Math.hypot(p.vel.x, p.vel.z);
        let threat = dist < 3.6 && Math.abs(p.y - m.y) < 3;
        for (let t = 1; t <= 14 && !threat && speed > 0.25; t++) {
            threat = Math.hypot(p.x + p.vel.x * t - m.x, p.z + p.vel.z * t - m.z) <= 3.4 && Math.abs(p.y + p.vel.y * t - m.y - 0.8) <= 2.6;
        }
        if (!threat || dist >= closest) return;
        closest = dist;
        if (speed > 0.15) {
            let x = -p.vel.z / speed;
            let z = p.vel.x / speed;
            if (x * (m.x - p.x) + z * (m.z - p.z) < 0) {
                x = -x;
                z = -z;
            }
            yaw = yawTo(x, z);
        } else yaw = yawTo(m.x - p.x, m.z - p.z);
    });
    return yaw;
}

// Press, release for a tick or two, press again: the second rising edge is the double jump.
function jumpKey(s, m, urgent, want) {
    const now = Date.now();
    if (s.phase === 2) {
        if (m.ground && now - s.armed >= 250) s.phase = 0;
        else return false;
    }
    if (s.phase === 1) {
        if (s.gap > 0) {
            s.gap--;
            return false;
        }
        s.phase = 2;
        return true;
    }
    if (m.ground && (urgent || want || s.jumpWait === 0)) {
        s.phase = 1;
        s.gap = 1 + Math.floor(Math.random() * 2);
        s.armed = now;
        s.jumpWait = 14 + Math.floor(Math.random() * 8);
        return true;
    }
    return false;
}

function drive(k, m, yaw, jump, sprint) {
    const turn = wrap(yaw - m.yaw);
    const side = Math.abs(turn);
    const w = side <= 67.5;
    k.keys({
        w,
        s: side > 112.5,
        d: turn > 22.5 && turn <= 157.5,
        a: turn < -22.5 && turn >= -157.5,
        space: jump,
        sprint: sprint && w,
    });
}

function highGround(k, m) {
    const px = Math.floor(m.x);
    const py = Math.floor(m.y);
    const pz = Math.floor(m.z);
    const spots = [];
    for (let dx = -16; dx <= 16; dx += 3) {
        for (let dz = -16; dz <= 16; dz += 3) {
            const d = Math.hypot(dx, dz);
            if (d < 4.5 || d > 18) continue;
            for (let dy = 6; dy >= 1; dy--) {
                const x = px + dx;
                const y = py + dy;
                const z = pz + dz;
                if (!solid(k, x, y - 1, z) || solid(k, x, y, z) || solid(k, x, y + 1, z)) continue;
                spots.push({ x: x + 0.5, y, z: z + 0.5, score: dy * 4 - d * 0.25 });
                break;
            }
        }
    }
    return pick(spots, (p) => p.score);
}

export const rpg16Game = {
    names: ['rpg-16', 'rpg 16'],
    start: (k, s) => {
        s.centre = null;
        s.target = null;
        s.lastSeen = null;
        s.goal = null;
        s.strafe = 1;
        s.strafeTicks = 0;
        s.strafePeriod = 24;
        s.jumpWait = 0;
        s.phase = 0;
        s.gap = 0;
        s.armed = 0;
        s.fired = 0;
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
        if (!s.centre) s.centre = { x: m.x, z: m.z };
        k.hold((i) => i.endsWith('_hoe') || i.endsWith('_horse_armor') || i === 'blaze_rod' || i === 'firework_rocket');
        const collided = !!getRawPlayer().horizontalCollision;
        if (++s.strafeTicks >= s.strafePeriod || collided) {
            s.strafeTicks = 0;
            s.strafePeriod = 18 + Math.floor(Math.random() * 16);
            s.strafe = -s.strafe;
        }
        if (s.jumpWait > 0) s.jumpWait--;
        if (m.ground && s.phase === 2 && Date.now() - s.armed >= 250) s.phase = 0;
        const dodge = pigDodge(k, m);
        const eye = k.eye();
        const enemies = k.players().filter((p) => Math.hypot(p.x - m.x, p.z - m.z) <= 60 && Math.abs(p.y - m.y) <= 25);
        if (enemies.length >= 2) {
            const cx = enemies.reduce((a, p) => a + p.x, 0) / enemies.length;
            const cz = enemies.reduce((a, p) => a + p.z, 0) / enemies.length;
            s.centre = { x: s.centre.x * 0.92 + cx * 0.08, z: s.centre.z * 0.92 + cz * 0.08 };
        }
        const sees = (p) => k.clearLine(eye, { x: p.x, y: p.y + 0.35, z: p.z }) || k.clearLine(eye, { x: p.x, y: p.y + 1.1, z: p.z });
        const best = pick(
            enemies.map((p) => Object.assign({ seen: sees(p) }, p)),
            (p) => {
                const cluster = enemies.filter((o) => o.id !== p.id && Math.hypot(o.x - p.x, o.z - p.z) <= 4.5 && Math.abs(o.y - p.y) <= 3).length;
                return priority(Math.hypot(p.x - m.x, p.z - m.z), p.seen, m.y - p.y, cluster, p.id === s.target);
            }
        );
        s.target = best ? best.id : null;
        if (best) s.lastSeen = { x: best.x, y: best.y, z: best.z };

        if (best && best.seen) {
            k.stopPath();
            s.goal = null;
            const aim = splashPoint(k, m, best);
            const d = { x: aim.x - eye.x, y: aim.y - eye.y, z: aim.z - eye.z };
            const flat = Math.hypot(d.x, d.z);
            const len = Math.hypot(flat, d.y);
            const yaw = yawTo(d.x, d.z);
            const pitch = Math.max(-75, Math.min(75, -deg(Math.atan2(d.y, Math.max(0.25, flat)))));
            s.look = { yaw, pitch };
            const near = { x: eye.x + (d.x / len) * 3.5, y: eye.y + (d.y / len) * 3.5, z: eye.z + (d.z / len) * 3.5 };
            const unsafe = len < 3.8 || !k.clearLine(eye, near);
            const range = Math.hypot(best.x - m.x, best.z - m.z);
            let move = yaw + s.strafe * (range < 10.5 ? 102 : 76);
            let sprint = true;
            if (dodge !== null) move = dodge;
            else if (unsafe) move = yaw + s.strafe * 85;
            else if (range < 6.5) {
                move = yaw + 180 + s.strafe * 35;
                sprint = false;
            } else if (range > 20) move = yaw + s.strafe * 32;
            const jump = jumpKey(s, m, dodge !== null, s.jumpWait === 0 && (collided || Math.random() < 0.3));
            drive(k, m, move, jump, sprint);
            if (!unsafe && Math.abs(wrap(yaw - m.yaw)) <= S.rpgAim && Math.abs(pitch - m.pitch) <= S.rpgAim && Date.now() - s.fired >= S.rpgDelay) {
                k.use();
                s.fired = Date.now();
            }
            return;
        }

        if (dodge !== null) {
            s.look = null;
            return drive(k, m, dodge, jumpKey(s, m, true, true), true);
        }
        if (!s.goal || Math.hypot(s.goal.x - m.x, s.goal.z - m.z) < 2.8) {
            const high = highGround(k, m);
            if (high && (!s.lastSeen || Math.random() < 0.45)) s.goal = high;
            else if (s.lastSeen && Math.hypot(s.lastSeen.x - m.x, s.lastSeen.z - m.z) > 4) s.goal = s.lastSeen;
            else {
                s.patrol = (s.patrol + 1) % 6;
                const a = s.patrol * (Math.PI / 3) + 0.3;
                s.goal = { x: s.centre.x + Math.cos(a) * 14, y: m.y, z: s.centre.z + Math.sin(a) * 14 };
            }
        }
        const yaw = yawTo(s.goal.x - m.x, s.goal.z - m.z);
        s.look = { yaw, pitch: 6 };
        const open = Math.abs(s.goal.y - m.y) < 1 && k.clearLine({ x: m.x, y: m.y + 0.6, z: m.z }, { x: s.goal.x, y: s.goal.y + 0.6, z: s.goal.z });
        if (!open) {
            k.go(s.goal, { parkour: false, radius: 1.8 });
            // The path gave up: pick somewhere else next tick.
            if (!k.pathing() && k.tick % 40 === 0) s.goal = null;
            return;
        }
        drive(k, m, yaw, jumpKey(s, m, false, collided || (s.jumpWait === 0 && Math.random() < 0.22)), true);
    },
};
