// The one surface the minigames use to see the world and press buttons.

import {
    getEntityHelmetInfo,
    getItemRegistryName,
    getRawPlayer,
    getRawWorld,
    isPlayerOnGround,
    MCBlockPos,
    stripFormatting,
    useHeldItem
} from '../../core/Compat';
import { MovementController, RotationController } from '../../core/Navigation';
import { blockName } from '../../navigation/ParkourService';
import { PathfinderService } from '../../navigation/PathfinderService';
import { aimAt, yawTo } from './logic';
import { CAMERA } from './mod/camera';

const EquipmentSlot = Java.type('net.minecraft.world.entity.EquipmentSlot');
const NO_KEYS = { w: false, a: false, s: false, d: false, space: false, shift: false, sprint: false, leftclick: false, rightclick: false };
const strip = (id) => String(id || '').replace(/^minecraft:/, '');
const lastPart = (s) => s.substring(Math.max(s.lastIndexOf('.'), s.lastIndexOf(':')) + 1);
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

export function createKit(owner) {
    const kit = {
        tick: 0,
        _move: null,
        _rot: null,
        _pf: null,
        _entities: [],
        _entityTick: -1,
        _last: new Map(),
        _busy: false,
        _used: 0,
        fails: 0, // paths in a row that led nowhere

        // --- self ------------------------------------------------------------
        me() {
            const v = getRawPlayer().getDeltaMovement();
            return {
                x: Number(Player.getX()),
                y: Number(Player.getY()),
                z: Number(Player.getZ()),
                yaw: Number(Player.getYaw()),
                pitch: Number(Player.getPitch()),
                ground: isPlayerOnGround(),
                vx: Number(v.x),
                vy: Number(v.y),
                vz: Number(v.z),
            };
        },
        eye() {
            const m = kit.me();
            return { x: m.x, y: m.y + (Player.isSneaking() ? 1.27 : 1.62), z: m.z };
        },
        ping() {
            try {
                const info = Client.getConnection().getPlayerInfo(getRawPlayer().getUUID());
                return info ? Number(info.getLatency()) : 100;
            } catch (e) {
                return 100;
            }
        },

        // --- world -----------------------------------------------------------
        block: blockName,
        solid(x, y, z) {
            const b = blockName(x, y, z);
            return b !== 'air' && b !== 'water' && b !== 'lava' && b !== 'cobweb' && !b.endsWith('grass') && !b.endsWith('_plate');
        },
        // All positions within the box (around the player) whose block name passes test.
        find(test, r, down, up, step) {
            const m = kit.me();
            const out = [];
            const s = step || 1;
            for (let y = Math.floor(m.y) - down; y <= Math.floor(m.y) + up; y++) {
                for (let x = Math.floor(m.x) - r; x <= Math.floor(m.x) + r; x += s) {
                    for (let z = Math.floor(m.z) - r; z <= Math.floor(m.z) + r; z += s) {
                        const name = blockName(x, y, z);
                        if (name !== 'air' && test(name)) out.push({ x, y, z, name });
                    }
                }
            }
            return out;
        },
        dist(p) {
            const m = kit.me();
            return Math.hypot(p.x - m.x, p.y - m.y, p.z - m.z);
        },
        nearest(list) {
            let best = null;
            let bestD = Infinity;
            list.forEach((p) => {
                const d = kit.dist(p);
                if (d < bestD) {
                    best = p;
                    bestD = d;
                }
            });
            return best;
        },

        // --- entities ----------------------------------------------------------
        entities(type) {
            if (kit._entityTick !== kit.tick) {
                kit._entityTick = kit.tick;
                const self = getRawPlayer();
                const seen = new Map();
                const out = [];
                const all = World.getAllEntities();
                for (let i = 0; i < all.length; i++) {
                    const mc = all[i].toMC();
                    if (!mc || mc === self || !mc.isAlive()) continue;
                    const id = Number(mc.getId());
                    const x = Number(mc.getX());
                    const y = Number(mc.getY());
                    const z = Number(mc.getZ());
                    const prev = kit._last.get(id);
                    const age = prev ? Math.max(1, kit.tick - prev.tick) : 1;
                    const vel = prev ? { x: (x - prev.x) / age, y: (y - prev.y) / age, z: (z - prev.z) / age } : { x: 0, y: 0, z: 0 };
                    seen.set(id, { x, y, z, tick: kit.tick });
                    const custom = mc.getCustomName();
                    out.push({
                        id,
                        x,
                        y,
                        z,
                        vel,
                        mc,
                        ct: all[i],
                        type: lastPart(String(mc.getType())),
                        name: stripFormatting(String(mc.getName().getString())),
                        rawName: custom ? String(custom) : '',
                        invisible: !!mc.isInvisible(),
                    });
                }
                kit._last = seen;
                kit._entities = out;
            }
            return type ? kit._entities.filter((e) => e.type === type) : kit._entities;
        },
        helmet(e) {
            return getEntityHelmetInfo(e.mc); // e.ct would always read as bare-headed
        },
        // Real players only: Hypixel NPCs use version 2 UUIDs.
        players() {
            return kit.entities('player').filter((e) => !e.invisible && e.mc.getUUID().version() === 4 && !e.mc.isSpectator());
        },
        canSee(e) {
            return !!getRawPlayer().hasLineOfSight(e.mc);
        },

        // --- aim -----------------------------------------------------------------
        // Turns towards the angles; returns the remaining error in degrees.
        aim(yaw, pitch, speed) {
            // The pathfinder owns the camera while a path runs.
            if (kit._busy || !kit._controls()) return 180;
            RotationController.updateAngles(kit._rot, yaw, pitch, { speed: (speed || 22) * 20 * CAMERA.speed, smooth: true }); // callers give degrees per tick, the controller wants per second
            return Math.hypot(wrap(yaw - Number(Player.getYaw())), pitch - Number(Player.getPitch()));
        },
        lookAt(p, speed) {
            const e = kit.eye();
            const dx = p.x - e.x;
            const dz = p.z - e.z;
            return kit.aim(yawTo(dx, dz), -Math.atan2(p.y - e.y, Math.hypot(dx, dz)) * (180 / Math.PI), speed);
        },
        // Projectile aim with target lead. Returns the error in degrees (180 when out of range).
        shootAt(target, vel, projectile, shooter, speed) {
            const a = aimAt(kit.eye(), target, vel, projectile, shooter);
            return a ? kit.aim(a.yaw, a.pitch, speed || 30) : 180;
        },

        // --- keys ----------------------------------------------------------------
        keys(map) {
            kit.stopPath();
            if (kit._controls()) MovementController.setKeys(kit._move, Object.assign({}, NO_KEYS, map));
        },
        halt() {
            kit.keys({});
        },
        // Walk towards a point without turning the camera.
        walk(p, opts) {
            kit.stopPath();
            if (!kit._controls()) return;
            const o = opts || {};
            MovementController.setWalkTowards(kit._move, p.x, p.z, { jump: !!o.jump, sprint: o.sprint !== false, sneak: !!o.sneak });
        },
        // Walk onto the middle of a block and stay, sneaking out the last bit so ice and momentum do not carry you off.
        settle(x, z) {
            const m = kit.me();
            const d = Math.hypot(x - m.x, z - m.z);
            if (d < 0.2) return kit.keys({ shift: Math.hypot(m.vx, m.vz) > 0.03 });
            kit.walk({ x, z }, { sprint: d > 2.5, sneak: d < 1 });
        },
        click() {
            if (kit._move) MovementController.leftClick(kit._move);
        },
        rightClick() {
            if (kit._move) MovementController.rightClick(kit._move);
        },
        use() {
            useHeldItem();
        },

        // --- used by the ported handlers ----------------------------------------
        floorY: -64,
        rotation() {
            return { yaw: Number(Player.getYaw()), pitch: Number(Player.getPitch()) };
        },
        sensitivity() {
            return Number(Client.getMinecraft().options.sensitivity().get());
        },
        // Relative turn, so the model never spins the long way round. No-op while a path owns the camera.
        turnBy(yaw, pitch) {
            if (kit._busy || !kit._controls()) return;
            RotationController.stop(kit._rot); // or an earlier aim() keeps pulling back
            const p = getRawPlayer();
            p.setYRot(p.getYRot() + yaw);
            p.setXRot(p.getXRot() + pitch);
        },
        // No collision box and no fluid.
        passable(x, y, z) {
            const world = getRawWorld();
            if (!world) return true;
            const pos = new MCBlockPos(x, y, z);
            const state = world.getBlockState(pos);
            return state.getCollisionShape(world, pos).isEmpty() && state.getFluidState().isEmpty();
        },
        clearLine(a, b) {
            const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.25));
            for (let i = 0; i <= steps; i++) {
                const t = i / steps;
                if (!kit.passable(Math.floor(a.x + (b.x - a.x) * t), Math.floor(a.y + (b.y - a.y) * t), Math.floor(a.z + (b.z - a.z) * t))) return false;
            }
            return true;
        },
        // Item ids an entity wears or holds, space separated.
        equipment(e) {
            if (!EquipmentSlot || typeof e.mc.getItemBySlot !== 'function') return '';
            return [EquipmentSlot.MAINHAND, EquipmentSlot.OFFHAND, EquipmentSlot.HEAD, EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET]
                .map((slot) => String(e.mc.getItemBySlot(slot).getItem()))
                .join(' ');
        },

        // --- hotbar --------------------------------------------------------------
        itemAt(slot) {
            const stack = Player.getInventory().getStackInSlot(slot);
            return stack ? strip(getItemRegistryName(stack)) : 'air';
        },
        slotOf(test) {
            for (let i = 0; i < 9; i++) if (test(kit.itemAt(i))) return i;
            return -1;
        },
        hold(test) {
            const slot = kit.slotOf(test);
            if (slot < 0) return false;
            if (Player.getHeldItemIndex() !== slot) Player.setHeldItemIndex(slot);
            return true;
        },

        // --- paths ---------------------------------------------------------------
        // goal is a feet position. Parkour mode unless opts.parkour is false. Re-plans only when the goal moves.
        go(goal, opts) {
            const o = opts || {};
            const key = Math.floor(goal.x) + ',' + Math.floor(goal.y) + ',' + Math.floor(goal.z);
            if (kit._busy && kit._goalKey === key) return;
            if (kit.tick - kit._used < 10) return;
            kit._used = kit.tick;
            if (!kit._pf) kit._pf = PathfinderService.acquire(owner, 60);
            if (!kit._pf) return;
            // Hand movement and camera to the pathfinder until the path ends.
            kit._drop();
            kit._goalKey = key;
            kit._busy = true;
            const id = (kit._goalId = (kit._goalId || 0) + 1);
            PathfinderService.findPath(
                kit._pf,
                { x: Math.floor(goal.x), y: Math.floor(goal.y) - 1, z: Math.floor(goal.z) },
                { parkour: o.parkour !== false, arrivalRadius: o.radius }
            ).then(
                (result) => {
                    if (kit._goalId !== id) return;
                    kit._busy = false;
                    kit.fails = result && result.success === false ? kit.fails + 1 : 0;
                },
                () => {
                    if (kit._goalId !== id) return;
                    kit._busy = false;
                    kit.fails++;
                }
            );
        },
        pathing() {
            return kit._busy;
        },
        stopPath() {
            if (!kit._busy || !kit._pf) return;
            kit._busy = false;
            kit._goalId++;
            PathfinderService.cancel(kit._pf);
        },

        // --- lifecycle -------------------------------------------------------------
        _controls() {
            if (!kit._move) kit._move = MovementController.acquire(owner, 45);
            if (!kit._rot) kit._rot = RotationController.acquire(owner, 45);
            return !!(kit._move && kit._rot);
        },
        _drop() {
            if (kit._move) MovementController.release(kit._move);
            if (kit._rot) RotationController.release(kit._rot);
            kit._move = kit._rot = null;
        },
        acquire() {
            return kit._controls();
        },
        release() {
            kit._busy = false;
            if (kit._pf) PathfinderService.release(kit._pf);
            kit._drop();
            kit._pf = null;
            kit._last = new Map();
        },
        world: getRawWorld,
    };
    return kit;
}
