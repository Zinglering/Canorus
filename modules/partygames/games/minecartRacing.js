// Port of MinecartRacingHandler.java: full-draw shots at the nearest wool of our colour ahead and above,
// solved from where the cart will be at release, with a simulated arrow to reject blocked shots.

import { S } from '../mod/settings';
import { getRawPlayer } from '../../../core/Compat';
import { createCamera } from '../mod/camera';
import { yawTo } from '../logic';

const MIN_DIST = 6;
const MAX_DIST = 85;
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const COLORS = ['light blue', 'light gray', 'silver', 'orange', 'magenta', 'yellow', 'lime', 'pink', 'gray', 'grey', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black', 'white'];

// Height of a full-power arrow once it has flown `distance` horizontally.
export function arrowHeight(pitch, distance) {
    const r = (pitch * Math.PI) / 180;
    let vh = Math.cos(r) * 3;
    let vy = -Math.sin(r) * 3;
    let h = 0;
    let y = 0;
    for (let tick = 0; tick < 65; tick++) {
        if (h + vh >= distance && vh > 1e-6) return y + (vy * (distance - h)) / vh;
        h += vh;
        y += vy;
        vh *= 0.99;
        vy = vy * 0.99 - 0.05;
    }
    return y;
}

export function arrowPitch(distance, height) {
    let low = -85;
    let high = 45;
    for (let i = 0; i < 18; i++) {
        const mid = (low + high) / 2;
        if (arrowHeight(mid, distance) > height) low = mid;
        else high = mid;
    }
    return (low + high) / 2;
}

const spawn = (s, eye, ticks) => ({ x: eye.x + s.vel.x * ticks, y: eye.y - 0.1 + s.vel.y * ticks, z: eye.z + s.vel.z * ticks });

function solve(s, eye, t, remaining) {
    const from = spawn(s, eye, Math.min(remaining, 14) + 1);
    const pitch = arrowPitch(Math.hypot(t.x - from.x, t.z - from.z), t.y - from.y);
    return { yaw: wrap(yawTo(t.x - from.x, t.z - from.z)), pitch: Math.max(-85, Math.min(85, pitch)) };
}

function clearShot(k, from, aim, t) {
    const ry = (aim.yaw * Math.PI) / 180;
    const rp = (aim.pitch * Math.PI) / 180;
    let vx = -Math.sin(ry) * Math.cos(rp) * 3;
    let vy = -Math.sin(rp) * 3;
    let vz = Math.cos(ry) * Math.cos(rp) * 3;
    let x = from.x;
    let y = from.y;
    let z = from.z;
    const range = Math.hypot(t.x - from.x, t.z - from.z);
    for (let tick = 0; tick < 55; tick++) {
        for (let step = 1; step <= 5; step++) {
            const bx = Math.floor(x + vx * step * 0.2);
            const by = Math.floor(y + vy * step * 0.2);
            const bz = Math.floor(z + vz * step * 0.2);
            if (bx === Math.floor(t.x) && by === Math.floor(t.y) && bz === Math.floor(t.z)) return true;
            if (!k.passable(bx, by, bz)) return false;
        }
        x += vx;
        y += vy;
        z += vz;
        vx *= 0.99;
        vz *= 0.99;
        vy = vy * 0.99 - 0.05;
        if (Math.hypot(x - from.x, z - from.z) > range + 2) break;
    }
    return false;
}

const forwardOf = (s, eye, t) => (t.x - eye.x) * s.dir.x + (t.z - eye.z) * s.dir.z;

function findTarget(k, s, m, eye) {
    const ticks = Math.max(0, S.cartCharge - 2 - s.charge);
    const near = Math.max(MIN_DIST, MIN_DIST + Math.hypot(s.vel.x, s.vel.z) * ticks);
    const seen = new Set();
    let best = null;
    let bestForward = Infinity;
    for (let f = Math.floor(near); f <= MAX_DIST; f++) {
        if (best && f > bestForward + 2) break;
        for (let r = -12; r <= 12; r++) {
            const x = Math.floor(m.x + s.dir.x * f - s.dir.z * r);
            const z = Math.floor(m.z + s.dir.z * f + s.dir.x * r);
            for (let y = Math.floor(eye.y) + 1; y <= Math.floor(eye.y) + 14; y++) {
                const key = x + ',' + y + ',' + z;
                if (seen.has(key)) continue;
                seen.add(key);
                if (k.block(x, y, z) !== s.color || s.shot.has(key)) continue;
                const t = { x: x + 0.5, y: y + 0.5, z: z + 0.5, key };
                const forward = forwardOf(s, eye, t);
                if (forward < near || forward > MAX_DIST || forward >= bestForward) continue;
                if (!clearShot(k, spawn(s, eye, ticks + 1), solve(s, eye, t, ticks), t)) continue;
                bestForward = forward;
                best = t;
            }
        }
    }
    return best;
}

function stillGood(k, s, eye, t) {
    if (k.block(Math.floor(t.x), Math.floor(t.y), Math.floor(t.z)) !== s.color) return false;
    const forward = forwardOf(s, eye, t);
    if (forward < MIN_DIST - 0.5 || forward > MAX_DIST || t.y <= eye.y) return false;
    const remaining = Math.max(0, S.cartCharge - s.charge);
    return clearShot(k, spawn(s, eye, remaining + 1), solve(s, eye, t, remaining), t);
}

// The wool in the hotbar says which colour is ours.
const heldColor = (k) => {
    for (const slot of [1, 2, 3, 4, 5, 6, 7, 8, 0]) if (k.itemAt(slot).endsWith('_wool')) return k.itemAt(slot);
    return null;
};

export const minecartRacingGame = {
    names: ['minecart racing'],
    start: (k, s) => {
        s.color = null;
        s.prev = null;
        s.vel = { x: 0, y: 0, z: 0 };
        s.dir = null;
        s.target = null;
        s.charge = 0;
        s.wait = 0;
        s.shot = new Map();
        s.aiming = false;
        s.camera = createCamera('FAST_TRACK');
    },
    chat: (k, s, message) => {
        const text = message.toLowerCase();
        const at = text.indexOf('you are');
        const color = at >= 0 && COLORS.find((c) => text.indexOf(c, at) >= 0);
        if (color) s.color = (color === 'silver' ? 'light_gray' : color === 'grey' ? 'gray' : color.replace(' ', '_')) + '_wool';
    },
    frame: (k, s) => s.aiming && s.camera.frame(k),
    tick: (k, s) => {
        if (k.slotOf((i) => i === 'bow') < 0) {
            s.charge = 0;
            s.target = null;
            s.aiming = false;
            return k.keys({});
        }
        k.hold((i) => i === 'bow');
        const held = heldColor(k);
        if (held && held !== s.color) {
            s.color = held;
            s.target = null;
            s.wait = 0;
            s.shot.clear();
        }

        const m = k.me();
        const eye = { x: m.x, y: m.y + 1.62, z: m.z };
        const cart = getRawPlayer().getVehicle();
        const at = cart ? { x: Number(cart.getX()), y: Number(cart.getY()), z: Number(cart.getZ()) } : m;
        if (s.prev) {
            const d = { x: at.x - s.prev.x, y: at.y - s.prev.y, z: at.z - s.prev.z };
            const speed = Math.hypot(d.x, d.z);
            if (speed > 0.03 && speed < 3) {
                s.vel = { x: s.vel.x * 0.4 + d.x * 0.6, y: s.vel.y * 0.4 + d.y * 0.6, z: s.vel.z * 0.4 + d.z * 0.6 };
                const norm = Math.hypot(s.vel.x, s.vel.z);
                if (norm > 0.02) s.dir = { x: s.vel.x / norm, z: s.vel.z / norm };
            }
        }
        s.prev = { x: at.x, y: at.y, z: at.z };
        const dir = s.dir || { x: -Math.sin((m.yaw * Math.PI) / 180), z: Math.cos((m.yaw * Math.PI) / 180) };
        const moving = s.dir;
        s.dir = dir;
        const now = Date.now();
        s.shot.forEach((until, key) => now > until && s.shot.delete(key));

        const lookAhead = () => {
            s.charge = 0;
            s.aiming = true;
            s.camera.set(k, yawTo(dir.x, dir.z), -14);
        };
        const done = () => (s.dir = moving);

        if (s.wait > 0) {
            s.wait--;
            lookAhead();
            k.keys({ w: true });
            return done();
        }
        if (!s.color) {
            k.keys({ w: true });
            return done();
        }
        if (s.target && !stillGood(k, s, eye, s.target)) s.target = null;
        // A full scan is thousands of blocks, so only every third tick.
        if (!s.target && k.tick % 3 === 0) s.target = findTarget(k, s, m, eye);
        if (!s.target) {
            lookAhead();
            k.keys({ w: true });
            return done();
        }

        s.charge++;
        const aim = solve(s, eye, s.target, Math.max(0, S.cartCharge - s.charge));
        s.aiming = true;
        s.camera.set(k, aim.yaw, aim.pitch);
        const distance = Math.hypot(s.target.x - eye.x, s.target.y - eye.y, s.target.z - eye.z);
        const allowed = Math.max(0.65, Math.min(1.85, (Math.atan2(0.35, Math.max(2, distance)) * 180) / Math.PI));
        const aligned = Math.abs(wrap(aim.yaw - m.yaw)) <= allowed && Math.abs(aim.pitch - m.pitch) <= allowed;
        let release = false;
        if (s.charge >= S.cartCharge && aligned) {
            if (clearShot(k, spawn(s, eye, 1), aim, s.target)) {
                release = true;
                s.wait = Math.max(4, Math.min(20, Math.ceil(distance / 3) + 1));
                s.charge = 0;
                s.shot.set(s.target.key, now + 2200);
            }
            s.target = null;
        } else if (s.charge >= S.cartCharge + 12) s.target = null;
        k.keys({ w: true, rightclick: !release });
        done();
    },
};
