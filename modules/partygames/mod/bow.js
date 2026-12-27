// Port of BallisticBowSolver.solveBallisticAim and BowAimUtil.update.

const SPEED = 3.0;
const GRAVITY = 0.05;
const DRAG = 0.99;
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const yawOf = (dx, dz) => wrap((Math.atan2(-dx, dz) * 180) / Math.PI);
const deg = (r) => (r * 180) / Math.PI;

export function solveAim(eye, pos, vel, acc, passable) {
    const centre = pos.y + 1.1;
    const dx = pos.x - eye.x;
    const dz = pos.z - eye.z;
    const distance = Math.hypot(dx, centre - eye.y, dz);
    const moving = Math.hypot(vel.x, vel.z) >= 0.035;
    const drag = 1 - distance / (100 * SPEED);
    const ticks = Math.max(0.5, Math.min(24, drag > 0.05 ? Math.log(drag) / Math.log(DRAG) : distance / (SPEED * 0.88)));
    const open = (x, z) => passable(Math.floor(x), Math.floor(centre), Math.floor(z)) || passable(Math.floor(x), Math.floor(centre) + 1, Math.floor(z));

    let px = pos.x;
    let py = centre;
    let pz = pos.z;
    if (moving) {
        const lead = (ticks + 1.5) * 1.3;
        const half = 0.5 * ticks * ticks;
        const x = pos.x + vel.x * lead + acc.x * half;
        const z = pos.z + vel.z * lead + acc.z * half;
        if (open(x, z)) {
            px = x;
            pz = z;
            py = centre + Math.max(-1.5, Math.min(1.5, vel.y * ticks + acc.y * half));
        }
    }

    const flat = Math.max(0.2, Math.hypot(px - eye.x, pz - eye.z));
    let yaw = yawOf(px - eye.x, pz - eye.z);
    let pitch = -deg(Math.atan2(py - eye.y + 0.025 * ticks * ticks, flat));
    const ry = (yaw * Math.PI) / 180;
    const rp = (pitch * Math.PI) / 180;
    let vx = -Math.sin(ry) * Math.cos(rp) * SPEED;
    let vz = Math.cos(ry) * Math.cos(rp) * SPEED;
    let vy = -Math.sin(rp) * SPEED;
    let x = eye.x;
    let y = eye.y;
    let z = eye.z;
    let clear = true;
    let reached = false;
    let flight = ticks;
    // Fly the arrow in half ticks, correcting the pitch where it crosses the target.
    for (let t = 0; t < Math.ceil(ticks) + 4 && clear && !reached; t++) {
        for (let step = 0; step < 2; step++) {
            x += vx * 0.5;
            y += vy * 0.5;
            z += vz * 0.5;
            if (Math.hypot(x - eye.x, z - eye.z) >= flat) {
                flight = t + (step + 1) * 0.5;
                if (Math.abs(y - py) > 0.04) pitch = Math.max(-89, Math.min(89, pitch + deg(Math.atan2(y - py, flat)) * 0.85));
                reached = true;
                break;
            }
            if (Math.hypot(x - eye.x, y - eye.y, z - eye.z) > 0.6 && Math.hypot(x - px, y - py, z - pz) > 0.8 && !passable(Math.floor(x), Math.floor(y), Math.floor(z))) {
                clear = false;
                break;
            }
        }
        vx *= DRAG;
        vz *= DRAG;
        vy = vy * DRAG - GRAVITY;
    }

    if (moving && Math.abs(flight - ticks) > 0.4) {
        const lead = (flight + 1.5) * 1.3;
        const lx = pos.x + vel.x * lead + acc.x * 0.5 * flight * flight;
        const lz = pos.z + vel.z * lead + acc.z * 0.5 * flight * flight;
        if (open(lx, lz)) yaw = yawOf(lx - eye.x, lz - eye.z);
    }
    return { yaw, pitch: Math.max(-89, Math.min(89, pitch)), clear };
}

// Draws, holds until on target, releases, rests three ticks. Returns true while the use key should be down.
export function createBow() {
    let charge = 0;
    let cooldown = 0;
    let target = null;
    let last = null;
    let vel = { x: 0, y: 0, z: 0 };
    let acc = { x: 0, y: 0, z: 0 };
    let still = 0;
    const bow = {
        aim: null,
        update(k, entity, eye, draw) {
            if (draw === undefined) draw = 26; // no default parameters: the game drops them
            if (cooldown > 0) {
                cooldown--;
                return false;
            }
            if (!entity) {
                charge = 0;
                target = last = bow.aim = null;
                return false;
            }
            const same = target === entity.id && last;
            target = entity.id;
            if (!k.hold((i) => i === 'bow')) return false;
            if (same) {
                const d = { x: entity.x - last.x, y: entity.y - last.y, z: entity.z - last.z };
                if (Math.hypot(d.x, d.z) > 0.005) {
                    const prev = vel;
                    vel = { x: 0.7 * d.x + 0.3 * vel.x, y: 0.7 * d.y + 0.3 * vel.y, z: 0.7 * d.z + 0.3 * vel.z };
                    const cap = (v, m) => Math.max(-m, Math.min(m, v));
                    acc = { x: cap(vel.x - prev.x, 0.15), y: cap(vel.y - prev.y, 0.25), z: cap(vel.z - prev.z, 0.15) };
                    still = 0;
                } else if (still < 5) {
                    still++;
                    vel = { x: vel.x * 0.88, y: vel.y * 0.88, z: vel.z * 0.88 };
                } else vel = { x: 0, y: 0, z: 0 };
            } else {
                vel = { x: entity.vel.x, y: entity.vel.y, z: entity.vel.z };
                acc = { x: 0, y: 0, z: 0 };
                still = 0;
            }
            last = { x: entity.x, y: entity.y, z: entity.z };
            bow.aim = solveAim(eye, entity, vel, acc, k.passable);
            charge++;
            const m = k.rotation();
            const aligned = Math.abs(wrap(bow.aim.yaw - m.yaw)) <= 3.2 && Math.abs(bow.aim.pitch - m.pitch) <= 3.5;
            if (charge >= draw && (aligned || charge >= draw + 12)) {
                charge = 0;
                cooldown = 3;
                return false;
            }
            return true;
        },
    };
    return bow;
}
