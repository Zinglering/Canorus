// Follows a planned way over rough ground with any body: running where it is clear, stopping before edges, jumping up walls and over holes, and in
// the air steering by where it will come down. No game imports: tools/test_drive.mjs runs it in a saved mineshaft.
//
// path: [{ x, y, z }] feet blocks, the first one is where we stand. top(x, y, z): how high the block there is, 0 for nothing in the way, 1 for a full
// one. Snow layers and slabs lie in between: standing on one, our feet are lower than the feet block says.
// climb(x, y, z), optional: is there a ladder?
// body: { speed: 0.1 is a plain player, jump: level of Jump Boost, step: how high it walks up by itself }

import { createKeyPicker, wrapDeg } from './HumanSteer';

const COAST = 2.2; // how far a speed still carries on the ground once the keys are up
const yawTo = (dx, dz) => -Math.atan2(dx, dz) * (180 / Math.PI);

// Ticks until feet at y with speed vy come down to height `to`; -1 if they never get that high.
export function fallTicks(y, vy, to) {
    let apex = y;
    for (let n = 1; n < 120; n++) {
        y += vy;
        vy = (vy - 0.08) * 0.98;
        apex = Math.max(apex, y);
        if (vy <= 0 && y <= to) return apex >= to ? n : -1;
    }
    return 120;
}

// How far a jump from a standstill carries when it lands `up` blocks higher, with `room` blocks free overhead.
export function createReach(body) {
    const memo = {};
    return (up, room) => {
        const key = up + '|' + room;
        if (memo[key] !== undefined) return memo[key];
        let vy = 0.42 + 0.1 * body.jump;
        let y = 0;
        let x = 0;
        let vx = 0.2 + body.speed * 1.27;
        let best = 0;
        for (let n = 0; n < 100; n++) {
            const next = Math.min(y + vy, room);
            if (next < y + vy) vy = 0;
            y = next;
            x += vx;
            vx = n === 0 ? vx * 0.546 : vx * 0.91;
            vx += 0.0255;
            vy = (vy - 0.08) * 0.98;
            if (vy <= 0 && y <= up) break;
            if (y >= up) best = x;
        }
        return (memo[key] = Math.min(best, 6));
    };
}

export function createDrive(options) {
    const { path, top, body } = options;
    const climb = options.climb || (() => false);
    const solid = (x, y, z) => top(x, y, z) > 0;
    const feetAt = (x, y, z) => y - 1 + (top(x, y - 1, z) || 1);
    const feetOf = (n) => feetAt(n.x, n.y, n.z);
    const picker = createKeyPicker();
    let index = 1;
    let still = 0;
    let backTo = 0; // the step we have to start over from the middle of its block
    let aimed = 1; // the node we last ran for
    let steering = false;
    let tick = 0;

    const free = (x, y, z) => !solid(x, y, z) && !solid(x, y + 1, z);
    const kindOf = (i) => {
        const a = path[i - 1];
        const b = path[i];
        const up = feetOf(b) - feetOf(a);
        if (a.x === b.x && a.z === b.z) return 'climb';
        if (Math.max(Math.abs(b.x - a.x), Math.abs(b.z - a.z)) > 1) return 'gap';
        if (up > body.step) return 'up';
        return up < -1.2 ? 'drop' : 'walk';
    };
    // Straight from here to that node, both shoulders over floor all the way, no step higher than we walk up.
    const clearTo = (p, n) => {
        const dx = n.x + 0.5 - p.x;
        const dz = n.z + 0.5 - p.z;
        const dist = Math.hypot(dx, dz);
        const steps = Math.ceil(dist / 0.3);
        const sx = dist > 0.1 ? (-dz / dist) * 0.31 : 0;
        const sz = dist > 0.1 ? (dx / dist) * 0.31 : 0;
        for (let side = -1; side <= 1; side += 2) {
            let y = Math.ceil(p.y - 0.01); // on a slab or on snow: the block above it
            let feet = p.y;
            for (let i = 1; i <= steps; i++) {
                const x = Math.floor(p.x + (dx * i) / steps + sx * side);
                const z = Math.floor(p.z + (dz * i) / steps + sz * side);
                const at = [y, y + 1, y - 1, y + 2].find((f) => solid(x, f - 1, z) && free(x, f, z) && feetAt(x, f, z) - feet <= body.step && feetAt(x, f, z) - feet >= -1.2);
                if (at === undefined) return false;
                y = at;
                feet = feetAt(x, y, z);
            }
            if (Math.abs(y - n.y) > 0.5) return false;
        }
        return true;
    };
    const holeBeside = (n, wide) => {
        for (let ox = -wide; ox <= wide; ox++) {
            for (let oz = -wide; oz <= wide; oz++) {
                if (free(n.x + ox, n.y, n.z + oz) && !solid(n.x + ox, n.y - 1, n.z + oz) && !solid(n.x + ox, n.y - 2, n.z + oz)) return true;
            }
        }
        return false;
    };

    // Could we walk in under the top of this wall?
    const hollow = (a, b) => {
        for (let y = a.y; y < b.y - 1; y++) if (free(b.x, y, b.z)) return true;
        return false;
    };

    return {
        index: () => index,
        // p: { x, y, z, vx, vy, vz, yaw, ground }. Returns { yaw, pitch, keys, state: 'going' | 'done' | 'fell' | 'stuck' }.
        tick(p) {
            tick++;
            const now = tick * 50;
            const keys = { w: false, a: false, s: false, d: false, space: false, shift: false, sprint: false };
            const out = (yaw, pitch, state) => ({ yaw, pitch, keys, state: state || 'going' });
            const press = (yaw, turning) => Object.assign(keys, picker.pick(now, wrapDeg(yaw - p.yaw), turning));

            // The furthest of the next nodes we stand on.
            for (let i = Math.min(path.length - 1, index + 9); i >= index; i--) {
                const n = path[i];
                const near = Math.hypot(n.x + 0.5 - p.x, n.z + 0.5 - p.z);
                if ((p.ground || kindOf(i) === 'climb') && Math.abs(feetOf(n) - p.y) <= (kindOf(i) === 'climb' ? 0.8 : 0.45) && near <= (i === path.length - 1 ? 0.35 : kindOf(i + 1) === 'walk' ? 0.7 : 0.4)) {
                    index = i + 1;
                    still = 0;
                    break;
                }
            }
            if (index >= path.length) return out(p.yaw, 10, 'done');
            // Cutting a bend passes beside the nodes: on foot, whatever is nearest now is where we are.
            if (p.ground) {
                let near = Infinity;
                let at = index;
                for (let i = index; i < Math.min(path.length, index + 12) && kindOf(i) === 'walk'; i++) {
                    const d = Math.hypot(path[i].x + 0.5 - p.x, path[i].z + 0.5 - p.z) + Math.abs(feetOf(path[i]) - p.y);
                    if (d < near) {
                        near = d;
                        at = i;
                    }
                }
                if (at > index && (near < 1.6 || (near < 5 && clearTo(p, path[at])))) {
                    index = at;
                    still = 0;
                }
            }
            still++;
            const from = path[index - 1];
            const to = path[index];
            const kind = kindOf(index);
            const toY = feetOf(to);
            let lowest = feetOf(from);
            for (let i = index; i <= Math.max(index, Math.min(aimed + 1, path.length - 1)); i++) lowest = Math.min(lowest, feetOf(path[i]));
            if (p.ground && p.y < lowest - 1.2) return out(p.yaw, 10, 'fell');
            if (still > 70) return out(p.yaw, 10, 'stuck');

            const dx = to.x + 0.5 - p.x;
            const dz = to.z + 0.5 - p.z;
            const dist = Math.hypot(dx, dz);
            const speed = Math.hypot(p.vx, p.vz);
            const along = yawTo(to.x - from.x, to.z - from.z);
            const toward = dist > 0.6 ? yawTo(dx, dz) : along;

            // ---- A ladder: held up by it, not on the ground
            if (kind === 'climb') {
                // On top of a ladder we stand on its thin edge: off that, to the open side, or each side in turn where there is none.
                const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
                const side = sides.find((s) => free(to.x + s[0], to.y, to.z + s[1])) || sides[Math.floor(still / 12) % 4];
                const off = p.ground && to.y < p.y - 0.4 ? 0.18 : 0;
                const cx = dx + side[0] * off;
                const cz = dz + side[1] * off;
                if (Math.hypot(cx, cz) > (off ? 0.05 : 0.15) && speed < 0.12) press(yawTo(cx, cz), false);
                keys.space = to.y > p.y;
                return out(p.yaw, keys.space ? -30 : 30);
            }

            // ---- Off a ladder: up to the height of the opening, then in. Pushing into the wall above it would carry us on up.
            const [bx, bz] = [Math.floor(p.x), Math.floor(p.z)];
            if (!p.ground && (kind === 'walk' || kind === 'gap') && (climb(bx, Math.floor(p.y), bz) || climb(bx, Math.floor(p.y) - 1, bz))) {
                if (p.y < toY - 0.01) keys.space = true;
                if (p.y < toY + 0.25) press(toward, false);
                return out(toward, 0);
            }

            // ---- In the air
            const stepDown = kind === 'walk' && p.y - toY < 1.3 && p.vy < 0.1;
            if (!p.ground && !stepDown) {
                const n = fallTicks(p.y, p.vy, toY);
                // Still below the top of the wall: keep pushing into it, or we fall back down on this side.
                if (kind === 'up' && p.y < toY - 0.05 && hollow(from, to)) {
                    // A ledge with nothing under it: straight up first, right beside it, or we end up below it. From there one push is enough.
                    const cx = from.x + 0.5 + Math.sign(to.x - from.x) * 0.16 - p.x - p.vx * 6;
                    const cz = from.z + 0.5 + Math.sign(to.z - from.z) * 0.16 - p.z - p.vz * 6;
                    if (p.y + p.vy > toY + 0.02) press(along, false);
                    else if (Math.hypot(cx, cz) > 0.05) press(yawTo(cx, cz), false);
                    return out(along, 0);
                }
                if (n < 0 || (kind === 'up' && p.y < toY - 0.05)) {
                    press(toward, false);
                    return out(toward, 0);
                }
                const glide = (1 - Math.pow(0.91, n)) / 0.09;
                const ex = dx - p.vx * glide;
                const ez = dz - p.vz * glide;
                steering = Math.hypot(ex, ez) > (steering ? 0.12 : 0.3);
                if (steering) press(yawTo(ex, ez), false);
                return out(kind === 'walk' ? toward : along, 25);
            }

            // ---- Up a wall or over a hole
            if ((kind === 'up' && p.y < toY - 0.4) || (kind === 'gap' && dist > 0.9)) {
                const offX = from.x + 0.5 - p.x;
                const offZ = from.z + 0.5 - p.z;
                const ux = (to.x - from.x) / (Math.hypot(to.x - from.x, to.z - from.z) || 1);
                const uz = (to.z - from.z) / (Math.hypot(to.x - from.x, to.z - from.z) || 1);
                const sideways = Math.abs(offX * -uz + offZ * ux);
                const behind = offX * ux + offZ * uz; // how far we are still short of the middle of the block
                const aimed = Math.abs(wrapDeg(along - p.yaw));
                // Came down on a ledge half way up: on from there. Sneaking would not let us back off it.
                if (kind === 'up' && p.y > feetOf(from) + 0.5) {
                    if (aimed <= 25) keys.w = keys.space = true;
                    return out(along, 0);
                }
                // Onto the right spot first, carefully: sneaking does not fall off.
                if (sideways > 0.2 || behind > 0.3 || behind < (kind === 'gap' ? -0.45 : hollow(from, to) ? -0.2 : -0.3)) {
                    if (speed * COAST < Math.hypot(offX, offZ)) press(yawTo(offX, offZ), false);
                    keys.shift = true;
                    return out(along, 15);
                }
                if (aimed > (kind === 'gap' ? 7 : 25)) {
                    keys.shift = true;
                    return out(along, 15);
                }
                keys.w = kind === 'gap' || !hollow(from, to);
                keys.space = true;
                keys.sprint = kind === 'gap';
                return out(along, kind === 'up' ? 0 : 15);
            }

            if (kind === 'drop') {
                // Off the edge at a walk. In the air it is steered down the hole.
                if (Math.abs(wrapDeg(toward - p.yaw)) > 50) {
                    keys.shift = true;
                    return out(toward, 35);
                }
                const middle = yawTo(dx, dz);
                // One block wide: a run carries us over it. Sneak to the very edge, then one short press.
                const narrow = [[1, 0], [-1, 0], [0, 1], [0, -1]].some((s) => (s[0] !== from.x - to.x || s[1] !== from.z - to.z) && !free(to.x + s[0], from.y, to.z + s[1])) || solid(to.x * 2 - from.x, from.y - 1, to.z * 2 - from.z);
                if (narrow && dist > 0.45 && still < 40) {
                    if (speed * COAST < dist - 0.1) press(middle, false);
                    keys.shift = true;
                    return out(toward, 35);
                }
                if (speed < 0.12) press(middle, !narrow);
                return out(toward, 35);
            }

            // ---- On foot: to the furthest node in a straight line
            let j = index;
            for (let i = index; i < path.length && kindOf(i) === 'walk' && i < index + 24; i++) {
                if (clearTo(p, path[i])) j = i;
            }
            aimed = j;
            // Caught on a corner: back to the middle of the block before, from there the next one is open.
            if (still === 12 && speed < 0.12) backTo = index;
            if (backTo === index && Math.hypot(from.x + 0.5 - p.x, from.z + 0.5 - p.z) < 0.15) backTo = 0;
            const round = backTo === index;
            const goal = round ? from : path[j];
            const gx = goal.x + 0.5 - p.x;
            const gz = goal.z + 0.5 - p.z;
            const left = Math.hypot(gx, gz);
            const yaw = left > 0.5 ? yawTo(gx, gz) : along;
            const last = j === path.length - 1;
            // Down into a hole of one block: too fast and we are over it before we fall.
            const pit = left < 3 && feetOf(goal) < p.y - 0.4 && [1, 2].some((k) => !free(Math.floor(goal.x + 0.5 + (gx / left) * k), goal.y, Math.floor(goal.z + 0.5 + (gz / left) * k)));
            const stop = round || last || pit || kindOf(j + 1) !== 'walk' || holeBeside(goal, speed > 0.3 ? 2 : 1);
            const upStep = toY > p.y + body.step && dist < 1.4;
            // One tick of running is a third of a block and more for a fast body, so the last bit before an edge is done sneaking.
            if (stop && left <= speed * COAST + 0.2 + body.speed * 1.5) {
                // Sneaking does not go down a step either: then one short press, and let it roll.
                const down = feetOf(goal) < p.y - 0.4;
                // To the very edge sneaking, then that press goes straight down.
                if (pit && left > 0.45 && still < 40) {
                    if (speed * COAST < left - 0.1) press(yawTo(gx, gz), false);
                    keys.shift = true;
                    return out(left > 1 ? yaw : along, 30);
                }
                if (left > (round ? 0.1 : 0.25) && (down ? speed < 0.12 : speed * COAST < left - 0.1)) press(yawTo(gx, gz), false);
                keys.shift = p.ground && !down;
                return out(left > 1 ? yaw : along, 15);
            }
            press(yaw, true);
            // Off to the side of a narrow way: do not run while the view is still coming round.
            const off = Math.abs(wrapDeg(yaw - p.yaw));
            if (holeBeside(path[index], 1) && off > 25) keys.shift = true;
            keys.sprint = keys.w && !keys.shift && left > 4 && off < 30;
            keys.space = upStep && keys.w;
            return out(yaw, 12);
        },
    };
}
