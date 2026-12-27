// While a macro runs the camera leaves the player's head and watches from outside: from an open spot that shows the player and what they work
// on, and from behind while they walk. It glides from one spot to the next. The macro itself notices nothing of it.

import { CameraType, MCBlockPos, MCVec3, getMinecraft, getRawPlayer, getRawWorld, isWorldReady, readVec3 } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { MovementController, RotationController } from '../../core/Navigation';

const DISTANCES = [6.5, 5, 3.8, 2.8];
const HEIGHTS = [25, 45, 10]; // degrees above the player
const TURNS = 18; // spots around the player on every ring
const PER_TICK = 30; // spots looked at in one tick
const BAD_TICKS = 8; // out of sight for this long: look for another spot
const GRACE_MS = 3000; // one macro often hands over to the next
const RUNNING = 0.2; // blocks a tick
const WALKING = 0.1;

const away = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

// How far one can see from a towards b, in blocks.
export function sight(open, a, b) {
    const length = away(a, b);
    const steps = Math.ceil(length / 0.3);
    for (let i = 1; i <= steps; i++) {
        const p = mix(a, b, i / steps);
        if (!open(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) return (length * (i - 1)) / steps;
    }
    return length;
}

// Room for a camera, so that no wall fills half the picture.
const hasRoom = (open, c) => [[0, 0, 0], [0.4, 0, 0], [-0.4, 0, 0], [0, 0.4, 0], [0, -0.4, 0], [0, 0, 0.4], [0, 0, -0.4]].every((o) => open(Math.floor(c.x + o[0]), Math.floor(c.y + o[1]), Math.floor(c.z + o[2])));

// Can the player be seen from here, and their work (null: nothing in particular)? The block they work on is itself in the way, so its near side counts.
export function shows(open, camera, chest, work) {
    if (sight(open, camera, chest) < away(camera, chest) - 0.01) return false;
    return !work || sight(open, camera, work) >= away(camera, work) - 1;
}

// How good the picture from an open spot is; the higher the better. `from`: where the camera is now, or null.
export function rate(camera, chest, work, facing, from) {
    const d = away(camera, chest);
    const flat = Math.hypot(camera.x - chest.x, camera.z - chest.z) || 0.01;
    // Best from the side and a little behind: then neither hides the other.
    const cos = ((camera.x - chest.x) * facing.x + (camera.z - chest.z) * facing.z) / flat;
    const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    const above = (Math.atan2(camera.y - chest.y, flat) * 180) / Math.PI;
    let score = -Math.abs(angle - 110) / 45 - Math.abs(above - 25) / 30 - Math.abs(d - 5.5) * 0.45;
    if (work) {
        const a = away(camera, work);
        const between = (Math.acos(Math.max(-1, Math.min(1, ((chest.x - camera.x) * (work.x - camera.x) + (chest.y - camera.y) * (work.y - camera.y) + (chest.z - camera.z) * (work.z - camera.z)) / (d * a || 1)))) * 180) / Math.PI;
        if (between > 50) return -Infinity; // does not fit into one picture
    }
    if (from) score -= away(camera, from) * 0.08;
    return score;
}

// Looks through the spots around the player, some at a time. step(n) gives undefined while it is at it, then the best spot or null.
export function createSearch(open, chest, work, facing, from) {
    let i = 0;
    let best = null;
    let bestScore = -Infinity;
    const all = DISTANCES.length * HEIGHTS.length * TURNS;
    return {
        step(count) {
            for (let end = i + count; i < end && i < all; i++) {
                const turn = ((i % TURNS) * 2 * Math.PI) / TURNS;
                const height = (HEIGHTS[Math.floor(i / TURNS) % HEIGHTS.length] * Math.PI) / 180;
                const d = DISTANCES[Math.floor(i / TURNS / HEIGHTS.length)];
                const c = { x: chest.x + Math.cos(turn) * Math.cos(height) * d, y: chest.y + Math.sin(height) * d, z: chest.z + Math.sin(turn) * Math.cos(height) * d };
                const score = rate(c, chest, work, facing, from);
                if (score > bestScore && hasRoom(open, c) && shows(open, c, chest, work)) {
                    best = c;
                    bestScore = score;
                }
            }
            return i < all ? undefined : best;
        },
    };
}

// Behind and above somebody who walks along `heading`, closer where a wall is in the way.
export function chase(open, head, heading) {
    const want = { x: head.x - heading.x * 4.5, y: head.y + 1.6, z: head.z - heading.z * 4.5 };
    const length = away(head, want);
    const seen = sight(open, head, want);
    return mix(head, want, Math.max(0, seen < length ? seen - 0.4 : seen) / length);
}

// The way from one spot to another. Straight, or past the player if something stands between: both spots see them.
export function route(open, from, to, chest) {
    if (sight(open, from, to) >= away(from, to) - 0.01) return [to];
    return [mix(chest, from, Math.min(1, 1.6 / (away(chest, from) || 1))), mix(chest, to, Math.min(1, 1.6 / (away(chest, to) || 1))), to];
}

// Something that moves with weight: sets off gently, slows down in time and does not swing past.
export function createGlide(at) {
    const v = { x: 0, y: 0, z: 0 };
    const p = { x: at.x, y: at.y, z: at.z };
    return {
        at: p,
        move(to, rate, dt) {
            const fade = Math.exp(-rate * dt);
            ['x', 'y', 'z'].forEach((k) => {
                const gap = p[k] - to[k];
                const push = v[k] + rate * gap;
                p[k] = to[k] + (gap + push * dt) * fade;
                v[k] = (v[k] - rate * push * dt) * fade;
            });
        },
    };
}

const blockAt = (t) => ({ x: Number(t.x) + 0.5, y: Number(t.y) + 0.5, z: Number(t.z) + 0.5 });

// The block or mob a running macro is busy with.
function currentWork() {
    const mods = MacroCoordinator.getAll();
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i];
        if (!m.enabled || !m.isMacro) continue;
        const t = m._target || m._targetBlock;
        if (!t) continue;
        const block = t.log || t;
        if (typeof block.x === 'number') return blockAt(block);
        if (typeof t.getX === 'function') return { x: Number(t.getX()), y: Number(t.getY()) + 1, z: Number(t.getZ()) };
    }
    return null;
}

class PerspectiveModule extends ModuleBase {
    constructor() {
        super({
            name: 'Perspective',
            subcategory: 'Visuals',
            description: 'While a macro runs, the camera glides to a good spot outside that shows you and what you are working on.',
            tooltip: 'Follows from behind while you walk. Freecam and Freelook take over when you use them.',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.glideRate = 2.6;
        this.addSlider('Camera Speed', 0.5, 2, 1, (v) => (this.glideRate = 2.6 * Number(v)), 'How quickly the camera glides to its next spot.', { decimals: 1 });
        this.live = false;
        this.on('tick', () => this._tick());
        this.on('renderWorld', () => this._frame());
        this.on('worldUnload', () => this._stop());
    }

    onDisable() {
        this._stop();
    }

    _start(eye) {
        const p = getRawPlayer();
        if (!this.acquireCameraType(20, CameraType.THIRD_PERSON_BACK, () => this._stop())) return;
        this.live = true;
        this.camera = createGlide(eye);
        const yaw = (Number(p.getYRot()) * Math.PI) / 180;
        this.focus = createGlide({ x: eye.x - Math.sin(yaw) * 3, y: eye.y, z: eye.z + Math.cos(yaw) * 3 });
        this.heading = { x: -Math.sin(yaw), z: Math.cos(yaw) };
        this.pace = 0;
        this.last = null;
        this.spot = null;
        this.way = [];
        this.search = null;
        this.bad = 0;
        this.walking = false;
        this.frameAt = Date.now();
        this._show();
        Client.setFreecam(true);
        Client.reloadWorldRenderer();
    }

    _stop() {
        if (!this.live) return;
        this.live = false;
        Client.setFreecam(false);
        Client.clearCameraRotation();
        Client.setCameraPosition(null);
        this.releaseCameraType();
        if (isWorldReady()) Client.reloadWorldRenderer();
    }

    // Blocks are asked for again and again within a tick, so each is looked up once.
    _open() {
        const world = getRawWorld();
        const known = new Map();
        return (x, y, z) => {
            const k = ((x + 32768) * 65536 + z + 32768) * 1024 + y + 128;
            let v = known.get(k);
            if (v === undefined) {
                const pos = new MCBlockPos(x, y, z);
                const state = world.getBlockState(pos);
                v = !!state.getCollisionShape(world, pos).isEmpty() && !!state.getFluidState().isEmpty();
                known.set(k, v);
            }
            return v;
        };
    }

    _tick() {
        if (!this.enabled) return; // a tick that was due when we were turned off
        const now = Date.now();
        // Only while a macro really has the player in hand; one that waits for a menu to open does not count.
        if (MacroCoordinator.isAnyMacroRunning() && (MovementController.getOwner() || RotationController.getOwner())) this.busyAt = now;
        const taken = ['Freecam', 'Freelook'].some((n) => (MacroCoordinator.get(n) || {}).enabled);
        const player = getRawPlayer();
        if (!isWorldReady() || !player || taken || now - (this.busyAt || 0) > GRACE_MS) return this._stop();
        const eye = readVec3(player.getEyePosition());
        if (!this.live) this._start(eye);
        if (!this.live) return;

        const open = this._open();
        const chest = { x: eye.x, y: eye.y - 0.4, z: eye.z };
        const before = this.last || eye;
        this.last = eye;
        const dx = eye.x - before.x;
        const dz = eye.z - before.z;
        const moved = Math.hypot(dx, dz);
        if (moved > 8) {
            // Warped: there is no way to glide there.
            this.last = eye;
            this.camera = createGlide(chase(open, eye, this.heading));
            this.focus = createGlide(eye);
            this.way = [];
            this.spot = null;
            this.search = null;
            this.pace = 0;
            return;
        }
        this.pace += (moved - this.pace) * 0.15;
        this.walking = this.pace > (this.walking ? WALKING : RUNNING);
        if (moved > 0.05) {
            const x = this.heading.x + (dx / moved - this.heading.x) * 0.15;
            const z = this.heading.z + (dz / moved - this.heading.z) * 0.15;
            const n = Math.hypot(x, z);
            if (n > 0.05) this.heading = { x: x / n, z: z / n };
        }

        const work = currentWork();
        this.work = work;
        if (this.walking) {
            this.spot = null;
            this.search = null;
            this.way = [chase(open, eye, this.heading)];
            return;
        }

        const yaw = (Number(player.getYRot()) * Math.PI) / 180;
        const facing = work && Math.hypot(work.x - eye.x, work.z - eye.z) > 0.6 ? { x: (work.x - eye.x) / Math.hypot(work.x - eye.x, work.z - eye.z), z: (work.z - eye.z) / Math.hypot(work.x - eye.x, work.z - eye.z) } : { x: -Math.sin(yaw), z: Math.cos(yaw) };
        if (this.spot) {
            const d = away(this.spot, chest);
            this.bad = d < 1.8 || d > 10 || !shows(open, this.spot, chest, work) ? this.bad + 1 : 0;
        }
        if (!this.search && (!this.spot || this.bad >= BAD_TICKS) && now >= (this.searchAt || 0)) this.search = createSearch(open, chest, work, facing, this.camera.at);
        if (!this.search) return;
        const found = this.search.step(PER_TICK);
        if (found === undefined) return;
        this.search = null;
        this.bad = 0;
        this.searchAt = now + 500;
        this.spot = found;
        // Nowhere to see it from, in a tunnel for example: over the shoulder.
        this.way = found ? route(open, this.camera.at, found, chest) : [chase(open, eye, facing)];
    }

    _frame() {
        if (!this.live) return;
        const now = Date.now();
        const dt = Math.min(0.05, (now - this.frameAt) / 1000);
        this.frameAt = now;
        const player = getRawPlayer();
        if (!player || !isWorldReady()) return;
        const eye = readVec3(player.getEyePosition(Number(getMinecraft().getDeltaTracker().getGameTimeDeltaPartialTick(true))));
        while (this.way.length > 1 && away(this.camera.at, this.way[0]) < 1.2) this.way.shift();
        if (this.way.length) this.camera.move(this.way[0], this.glideRate * (this.walking || this.way.length > 1 ? 2 : 1), dt);
        // Between the player and their work, nearer to the player; ahead of them on the way.
        const chest = { x: eye.x, y: eye.y - 0.4, z: eye.z };
        const at = this.walking ? { x: chest.x + this.heading.x * 2, y: chest.y, z: chest.z + this.heading.z * 2 } : this.work ? mix(chest, this.work, 0.45) : chest;
        this.focus.move(at, this.walking ? 9 : 5, dt);
        this._show();
    }

    _show() {
        const c = this.camera.at;
        const dx = this.focus.at.x - c.x;
        const dy = this.focus.at.y - c.y;
        const dz = this.focus.at.z - c.z;
        Client.setCameraPosition(new MCVec3(c.x, c.y, c.z));
        Client.setCameraRotation((-Math.atan2(dx, dz) * 180) / Math.PI, (-Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI);
    }
}

export const Perspective = new PerspectiveModule();
