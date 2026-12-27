// Runs ParkourCore against the live world: plans in small time slices, then drives the keys and camera each tick.
// Used through PathfinderService.findPath(token, goal, { parkour: true }).

import { getRawPlayer, getRawWorld, isPlayerOnGround, isWorldReady, MCBlockPos } from '../core/Compat';
import { v6Log } from '../core/Lifecycle';
import { MovementController, RotationController } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';
import { createPlanner, steer } from './ParkourCore';

const EMPTY = { h: 0 };
const isPlayerInFluid = () => !!(getRawPlayer().isInWater() || getRawPlayer().isInLava());
const PLAN_MS = 12;
export const parkourOptions = { turnSpeed: 720 };

export function blockName(x, y, z) {
    const world = getRawWorld();
    if (!world) return 'air';
    const block = world.getBlockState(new MCBlockPos(x, y, z)).getBlock();
    // "Block{minecraft:lime_wool}" -> "lime_wool"
    const s = String(block);
    return s.substring(s.indexOf(':') + 1, s.length - 1);
}

export const liveWorld = {
    info(x, y, z) {
        const world = getRawWorld();
        if (!world) return EMPTY;
        const pos = new MCBlockPos(x, y, z);
        const state = world.getBlockState(pos);
        const name = blockName(x, y, z);
        if (name === 'air') return EMPTY;
        const shape = state.getCollisionShape(world, pos);
        const h = shape.isEmpty() ? 0 : Number(shape.bounds().maxY);
        return {
            h,
            hazard: name === 'lava' || name === 'fire' || name === 'soul_fire' || name === 'cactus' || name === 'magma_block',
            web: name === 'cobweb',
            water: name === 'water',
        };
    },
};

export function liveEffects() {
    const effects = { speed: 0, jump: 0 };
    const player = getRawPlayer();
    if (!player) return effects;
    const active = player.getActiveEffects().iterator();
    while (active.hasNext()) {
        const e = active.next();
        const id = String(e.getDescriptionId());
        if (id.endsWith('.speed')) effects.speed = Number(e.getAmplifier()) + 1;
        if (id.endsWith('.jump_boost')) effects.jump = Number(e.getAmplifier()) + 1;
    }
    return effects;
}

export const yawTo = (dx, dz) => -Math.atan2(dx, dz) * (180 / Math.PI);

class ParkourServiceImpl {
    constructor() {
        this._run = null;
        this._res = createResourceTracker('Parkour');
        this._res.on('tick', () => this._tick());
        this._res.on('worldUnload', () => this.stop('world_unload'));
    }

    isActive() {
        return this._run !== null;
    }

    getPath() {
        return this._run ? this._run.path : [];
    }

    // goal = {x, y, z, radius?}. onDone(success, reason) is called exactly once.
    start(goal, onDone, priority) {
        this.stop('superseded');
        const move = MovementController.acquire('Parkour', priority || 50);
        const rot = RotationController.acquire('Parkour', priority || 50);
        if (!move || !rot) {
            if (move) MovementController.release(move);
            if (rot) RotationController.release(rot);
            if (onDone) onDone(false, 'controls_busy');
            return false;
        }
        this._run = { goal, onDone, move, rot, path: [], i: 1, search: null, blocked: new Map(), fails: 0, still: 0, air: 0 };
        this._res.activate();
        this._replan();
        return true;
    }

    stop(reason) {
        this._finish(false, reason || 'cancelled');
    }

    _finish(success, reason) {
        const run = this._run;
        if (!run) return;
        this._run = null;
        this._res.deactivate();
        MovementController.release(run.move);
        RotationController.release(run.rot);
        v6Log('Parkour', 'done ' + success + ' ' + reason);
        if (run.onDone) run.onDone(success, reason);
    }

    _replan() {
        const run = this._run;
        const blocked = new Set();
        // An edge is only given up on after it has failed twice.
        run.blocked.forEach((count, edge) => count >= 2 && blocked.add(edge));
        const planner = createPlanner(liveWorld, liveEffects());
        run.search = planner.search({ x: Player.getX(), y: Player.getY(), z: Player.getZ() }, run.goal, blocked);
        run.path = [];
    }

    _failEdge() {
        const run = this._run;
        const a = run.path[run.i - 1];
        const b = run.path[run.i];
        if (a && b) run.blocked.set(a.key + '>' + b.key, (run.blocked.get(a.key + '>' + b.key) || 0) + 1);
        run.still = 0;
        if (++run.fails > 8) return this._finish(false, 'gave_up');
        this._replan();
    }

    _tick() {
        const run = this._run;
        if (!run || !isWorldReady() || Client.isInGui()) return;
        const player = getRawPlayer();
        const onGround = isPlayerOnGround();

        if (run.search) {
            MovementController.setKeys(run.move, { w: false, a: false, s: false, d: false, space: false, sprint: false, shift: onGround });
            const r = run.search.step(PLAN_MS);
            if (!r.done) return;
            run.search = null;
            if (r.path.length < 2) return this._finish(r.complete, r.complete ? 'arrived' : 'no_path');
            run.path = r.path;
            run.complete = r.complete;
            run.i = 1;
            run.still = 0;
            run.backed = run.hopped = run.chained = 0;
        }

        const v = player.getDeltaMovement();
        const p = {
            x: Number(Player.getX()),
            y: Number(Player.getY()),
            z: Number(Player.getZ()),
            vx: Number(v.x),
            vy: Number(v.y),
            vz: Number(v.z),
            yaw: Number(Player.getYaw()),
            ground: onGround,
            fluid: isPlayerInFluid(),
        };
        let from;
        let to;
        let out;
        // On to the next edge in the same tick: one tick on the ground costs the speed that a chained jump lives on.
        for (;;) {
            from = run.path[run.i - 1];
            to = run.path[run.i];
            out = steer(run, p, from, to, run.complete && run.i === run.path.length - 1, liveWorld);
            if (!out.arrived) break;
            run.still = 0;
            if (++run.i < run.path.length) continue;
            if (run.complete) return this._finish(true, 'arrived');
            return this._replan();
        }
        if ((p.ground || p.fluid) && p.y < Math.min(from.fy, to.fy) - 1) return this._failEdge(); // fell off
        if (++run.still > 60) return this._failEdge();

        // Degrees per second: a jump cannot start until the camera has come round.
        RotationController.updateAngles(run.rot, out.yaw, 12, { speed: parkourOptions.turnSpeed, smooth: true });
        MovementController.setKeys(run.move, out.keys);
    }
}

export const ParkourService = new ParkourServiceImpl();
