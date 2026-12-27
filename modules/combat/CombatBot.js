// V6 CombatBotBase & CombatBot: extensible combat engine with seamless PathfinderService -> direct pursuit,
// ranged Right-Click Ability line-of-sight snipe & cycle, priority mob targeting, and optional patrol zones.

import { BaseProfile } from '../../config/BaseProfile';
import {
    ArmorStandEntity,
    ClipContext,
    MCBlockPos,
    MCVec3,
    MobEntity,
    PlayerEntity,
    getItemDisplayName,
    getRawPlayer,
    getRawWorld,
    isAirBlock,
    isPlayerOnGround,
    isWorldReady,
    stripFormatting
} from '../../core/Compat';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController, clampPitch, normalizeAngle } from '../../core/Navigation';
import { PathfinderService, unstickKeys } from '../../navigation/PathfinderService';
import { snag } from '../../navigation/SnagWatch';
import { ComputeBridge } from '../../services/ComputeBridge';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';

const TARGET_COLOR = new RenderColor(255, 70, 70, 180);
const PATROL_LINE_COLOR = new RenderColor(56, 189, 248, 170);
const PATROL_ACTIVE_COLOR = new RenderColor(74, 222, 128, 200);
const MOB_NAMETAG_REGEX = /\[Lv\d+\]|❤|☠|revenant|atoned|ghoul/i;
const OPTIMISTIC_ALLOW_REGEX = /crypt ghoul|golden ghoul/i;
const BOSS_MINIBOSS_REGEX = /horror|atoned|champion|deformed|sycophant|broodfather|tarantula beast|tarantula vermin|mutant tarantula|packmaster|sven follower|sven alpha|pack enforcer|voidgloom|voidling|voidcrazed|inferno|flare demon|kindleheart|burningsoul|riftstalker|bloodfiend|vampire|slayer|miniboss/i;
const RANGED_SHOT_COOLDOWN_MS = 1200;
const UNREACHABLE_MOB_COOLDOWN_MS = 6000;
const MIN_AIM_HOLD_TICKS = 3;
const SNIPE_TIMEOUT_MS = 1100;
const IDLE_LOCKUP_TIMEOUT_MS = 1800;

export function hasLineOfSight(eyeX, eyeY, eyeZ, target) {
    const world = getRawWorld();
    const rawPlayer = getRawPlayer();
    if (!world || !rawPlayer || !ClipContext) return true;
    try {
        const from = new MCVec3(eyeX, eyeY, eyeZ);
        const to = new MCVec3(target.x, target.y, target.z);
        const hit = world.clip(new ClipContext(from, to, ClipContext.Block.COLLIDER, ClipContext.Fluid.NONE, rawPlayer));
        if (!hit) return true;
        const hitType = typeof hit.getType === 'function' ? String(hit.getType() || '') : '';
        if (hitType === 'MISS') return true;
        const loc = typeof hit.getLocation === 'function' ? hit.getLocation() : null;
        if (!loc) return false;
        const hitDist = Math.hypot(Number(loc.x()) - eyeX, Number(loc.y()) - eyeY, Number(loc.z()) - eyeZ);
        const targetDist = Math.hypot(target.x - eyeX, target.y - eyeY, target.z - eyeZ);
        return hitDist >= targetDist - 0.6;
    } catch (error) {
        return true;
    }
}

export function getAimErrors(eyeX, eyeY, eyeZ, target) {
    const dx = target.x - eyeX;
    const dy = target.y - eyeY;
    const dz = target.z - eyeZ;
    const horiz = Math.hypot(dx, dz);
    const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
    const targetPitch = clampPitch(Math.atan2(-dy, horiz) * (180 / Math.PI));
    const yawErr = Math.abs(normalizeAngle(targetYaw - Number(Player.getYaw())));
    const pitchErr = Math.abs(targetPitch - Number(Player.getPitch()));
    return { yawErr, pitchErr };
}

export function getEntityId(entity) {
    try {
        if (!entity) return -1;
        const mc = typeof entity.toMC === 'function' ? entity.toMC() : null;
        if (mc && typeof mc.getId === 'function') return Number(mc.getId());
    } catch (error) {}
    return -1;
}

export function isLivingEntityAlive(entity) {
    if (!entity) return false;
    try {
        if (typeof entity.isDead === 'function' && entity.isDead()) return false;
        const mc = typeof entity.toMC === 'function' ? entity.toMC() : null;
        if (!mc) return false;
        if (typeof mc.isRemoved === 'function' && mc.isRemoved()) return false;
        if (typeof mc.isAlive === 'function' && !mc.isAlive()) return false;
        if (typeof mc.getHealth === 'function' && Number(mc.getHealth()) <= 0) return false;
        return true;
    } catch (error) {
        return false;
    }
}

export function getEntityVelocity(entity) {
    try {
        const mc = entity && typeof entity.toMC === 'function' ? entity.toMC() : null;
        if (mc) {
            // Prefer exact tick-to-tick displacement (xo/yo/zo -> x/y/z) because remote mob deltaMovement is often 0 on client!
            const ex = Number(entity.getX());
            const ey = Number(entity.getY());
            const ez = Number(entity.getZ());
            const xo = Number(mc.xo);
            const yo = Number(mc.yo);
            const zo = Number(mc.zo);
            if (Number.isFinite(xo) && Number.isFinite(yo) && Number.isFinite(zo)) {
                const vx = ex - xo;
                const vy = ey - yo;
                const vz = ez - zo;
                if (Math.hypot(vx, vz) <= 1.25 && Math.abs(vy) <= 1.25) {
                    return { vx, vy, vz };
                }
            }
            if (typeof mc.getDeltaMovement === 'function') {
                const dm = mc.getDeltaMovement();
                if (dm) {
                    const vx = Number(dm.x());
                    const vy = Number(dm.y());
                    const vz = Number(dm.z());
                    if (Number.isFinite(vx) && Number.isFinite(vz) && Math.hypot(vx, vz) <= 1.25) {
                        return { vx, vy: Number.isFinite(vy) ? vy : 0, vz };
                    }
                }
            }
        }
    } catch (error) {}
    return { vx: 0, vy: 0, vz: 0 };
}

export function getPredictedAimCenter(entity, leadTicks) {
    const base = getEntityAimCenter(entity);
    const t = Number.isFinite(leadTicks) ? Math.max(0, Math.min(5, leadTicks)) : 0;
    if (t <= 0) return base;
    const vel = getEntityVelocity(entity);
    const dx = Math.max(-1.2, Math.min(1.2, vel.vx * t));
    const dy = Math.max(-0.5, Math.min(0.5, vel.vy * t * 0.5));
    const dz = Math.max(-1.2, Math.min(1.2, vel.vz * t));
    return {
        x: base.x + dx,
        y: base.y + dy,
        z: base.z + dz,
    };
}

export function getEntityAimCenter(entity) {
    try {
        const mc = entity && typeof entity.toMC === 'function' ? entity.toMC() : null;
        const box = mc && typeof mc.getBoundingBox === 'function' ? mc.getBoundingBox() : null;
        if (box) {
            const minY = Number(box.minY);
            const maxY = Number(box.maxY);
            return {
                x: (Number(box.minX) + Number(box.maxX)) / 2,
                y: minY + (maxY - minY) * 0.65,
                z: (Number(box.minZ) + Number(box.maxZ)) / 2,
            };
        }
    } catch (error) {}
    return {
        x: Number(entity.getX()),
        y: Number(entity.getY()) + 1.0,
        z: Number(entity.getZ()),
    };
}

// Zero-allocation slab ray-vs-AABB intersection test (~15 float ops, no Java/world calls).
// Confirms the player's current look ray actually intersects the target entity's hitbox within maxReach.
export function willCrosshairHitEntity(eyeX, eyeY, eyeZ, yawDeg, pitchDeg, entity, maxReach) {
    if (!entity) return false;
    let minX;
    let minY;
    let minZ;
    let maxX;
    let maxY;
    let maxZ;
    try {
        const mc = typeof entity.toMC === 'function' ? entity.toMC() : null;
        const box = mc && typeof mc.getBoundingBox === 'function' ? mc.getBoundingBox() : null;
        if (box) {
            // +0.1 vanilla entity pick-radius inflation
            minX = Number(box.minX) - 0.1;
            minY = Number(box.minY) - 0.1;
            minZ = Number(box.minZ) - 0.1;
            maxX = Number(box.maxX) + 0.1;
            maxY = Number(box.maxY) + 0.1;
            maxZ = Number(box.maxZ) + 0.1;
        } else {
            const ex = Number(entity.getX());
            const ey = Number(entity.getY());
            const ez = Number(entity.getZ());
            minX = ex - 0.4;
            maxX = ex + 0.4;
            minY = ey - 0.1;
            maxY = ey + 1.95;
            minZ = ez - 0.4;
            maxZ = ez + 0.4;
        }
    } catch (error) {
        return false;
    }

    const yawRad = yawDeg * 0.017453292519943295;
    const pitchRad = pitchDeg * 0.017453292519943295;
    const cosP = Math.cos(pitchRad);
    const dx = -Math.sin(yawRad) * cosP;
    const dy = -Math.sin(pitchRad);
    const dz = Math.cos(yawRad) * cosP;

    let tMin = 0.0;
    let tMax = maxReach;

    // X slab
    if (Math.abs(dx) < 1e-7) {
        if (eyeX < minX || eyeX > maxX) return false;
    } else {
        const inv = 1.0 / dx;
        let t1 = (minX - eyeX) * inv;
        let t2 = (maxX - eyeX) * inv;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return false;
    }

    // Y slab
    if (Math.abs(dy) < 1e-7) {
        if (eyeY < minY || eyeY > maxY) return false;
    } else {
        const inv = 1.0 / dy;
        let t1 = (minY - eyeY) * inv;
        let t2 = (maxY - eyeY) * inv;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return false;
    }

    // Z slab
    if (Math.abs(dz) < 1e-7) {
        if (eyeZ < minZ || eyeZ > maxZ) return false;
    } else {
        const inv = 1.0 / dz;
        let t1 = (minZ - eyeZ) * inv;
        let t2 = (maxZ - eyeZ) * inv;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return false;
    }

    return tMax >= 0.0 && tMin <= maxReach;
}

function isBlockPassable(x, y, z) {
    const world = getRawWorld();
    if (!world) return false;
    try {
        const pos = new MCBlockPos(x, y, z);
        const state = world.getBlockState(pos);
        return !state || isAirBlock(state) || state.getCollisionShape(world, pos).isEmpty();
    } catch (error) {
        return false;
    }
}

function getEntityHealthValue(entity) {
    try {
        const mc = entity && typeof entity.toMC === 'function' ? entity.toMC() : null;
        if (mc && typeof mc.getHealth === 'function') {
            const hp = Number(mc.getHealth());
            if (Number.isFinite(hp)) return hp;
        }
    } catch (error) {}
    return -1;
}

function isEntityHurtFlashing(entity) {
    try {
        const mc = entity && typeof entity.toMC === 'function' ? entity.toMC() : null;
        if (!mc) return false;
        if (Number(mc.hurtTime) > 0) return true;
    } catch (error) {}
    return false;
}

function hasDropBelowPoint(x, feetY, z, minDrop) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const startY = Math.floor(feetY) - 1;
    const depth = Math.max(2, minDrop || 3);
    for (let d = 0; d < depth; d++) {
        if (!isBlockPassable(bx, startY - d, bz)) return false;
    }
    return true;
}

// Checks whether walking directly from (px, py, pz) toward (tx, tz) crosses an open chasm/cliff (>= 3 blocks deep).
function hasDirectPursuitDrop(px, py, pz, tx, tz) {
    const dx = tx - px;
    const dz = tz - pz;
    const hDist = Math.hypot(dx, dz);
    if (hDist < 1.2) return false;
    const steps = Math.min(5, Math.max(2, Math.ceil(hDist / 1.4)));
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        if (hasDropBelowPoint(px + dx * t, py, pz + dz * t, 3)) return true;
    }
    return false;
}

function shouldJumpDirectStep(px, py, pz, tx, tz) {
    if (!isPlayerOnGround()) return false;
    const raw = getRawPlayer();
    if (!raw || !raw.horizontalCollision) return false;
    const dx = tx - px;
    const dz = tz - pz;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) return false;
    const fx = Math.floor(px + (dx / len) * 0.75);
    const fy = Math.floor(py + 0.2);
    const fz = Math.floor(pz + (dz / len) * 0.75);
    return !isBlockPassable(fx, fy, fz) && isBlockPassable(fx, fy + 1, fz) && isBlockPassable(fx, fy + 2, fz);
}

function isAoteSlot(slot) {
    if (!Number.isFinite(slot) || slot < 0 || slot > 8) return false;
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return false;
        const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
        return name.includes('aspect of the end') || name.includes('aspect of the void');
    } catch (error) {
        return false;
    }
}

function isEmptyHotbarSlot(slot) {
    if (!Number.isFinite(slot) || slot < 0 || slot > 8) return true;
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return true;
        const stack = inv.getStackInSlot(slot);
        return !stack || !getItemDisplayName(stack);
    } catch (error) {
        return true;
    }
}

function findFallbackWeaponSlot() {
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
        const weaponKeywords = [
            'hyperion', 'valkyrie', 'astraea', 'scylla', 'claymore', 'giant', 'reaper', 'falchion',
            'livid', 'shadow fury', 'bol', 'bouquet', 'felthorn', 'terminator', 'juju', 'spirit sceptre',
            'midas', 'yeti', 'daedalus', 'sword', 'axe', 'katana', 'blade', 'scythe', 'sceptre', 'staff', 'bow',
        ];
        for (let slot = 0; slot < 9; slot++) {
            const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
            if (!name || name.includes('aspect of the end') || name.includes('aspect of the void')) continue;
            for (let k = 0; k < weaponKeywords.length; k++) {
                if (name.includes(weaponKeywords[k])) return slot;
            }
        }
        for (let slot = 0; slot < 9; slot++) {
            if (!isEmptyHotbarSlot(slot) && !isAoteSlot(slot)) return slot;
        }
    } catch (error) {}
    return -1;
}

export class CombatBotBase extends ModuleBase {
    constructor(options) {
        const cfg = options || {};
        super({
            name: cfg.name || 'Combat Bot',
            subcategory: cfg.subcategory || 'Combat',
            description: cfg.description || 'Seeks and attacks matching mobs using PathfinderService and smooth rotations.',
            tooltip: cfg.tooltip || 'Configure Target Mob Name, attack range, and weapon mode.',
            theme: cfg.theme || '#ef4444',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.targetFilter = cfg.defaultFilter !== undefined ? String(cfg.defaultFilter) : 'Zealot';
        this.priorityKeywords = Array.isArray(cfg.priorityKeywords) ? cfg.priorityKeywords.map((k) => String(k).toLowerCase()) : [];
        this.patrolZones = Array.isArray(cfg.patrolZones) ? cfg.patrolZones : [];
        this.showFilterSetting = cfg.showFilterSetting !== false;

        this.attackMode = cfg.defaultAttackMode || 'Melee';
        this.attackRange = Number.isFinite(cfg.defaultAttackRange) ? cfg.defaultAttackRange : 4.0;
        this.searchRadius = Number.isFinite(cfg.defaultSearchRadius) ? cfg.defaultSearchRadius : 64;
        this.aimHoldTicks = MIN_AIM_HOLD_TICKS;
        this.attackCooldownMs = 150;
        this.meleeCps = 6.5;
        this.rangedStandoff = 1.8;
        this.rangedSnapMult = 1.55;
        this.rangedShotCooldownMs = RANGED_SHOT_COOLDOWN_MS;
        this.snipeTimeoutMs = SNIPE_TIMEOUT_MS;
        this.sprintWhileChasing = true;
        this.bossMode = false;
        this.renderTarget = true;
        this.patrolEnabled = this.patrolZones.length > 0;
        this.renderPatrol = this.patrolZones.length > 0;

        this._target = null;
        this._pfToken = null;
        this._pathing = false;
        this._pathRunId = 0;
        this._patrolling = false;
        this._patrolIndex = -1;
        this._pathGoal = null;
        this._inDirectPursuit = false;
        this._meleeApproaching = false;
        this._aimingAtTarget = false;
        this._lastAttackMs = 0;
        this._nextMeleeClickAt = 0;
        this._meleeAttackActive = false;
        this._postKillPauseUntil = 0;
        this._weaponSlot = -1;
        this._weaponSwapWaitTicks = 0;
        this._attackingTargetId = -1;
        this._attackingTargetHp = -1;
        this._attackingSinceMs = 0;
        this._runtimeAttackMode = null;
        this._runtimeBossMode = null;
        this._lastPathMs = 0;
        this._scanTick = 0;
        this._aimHoldTargetId = -1;
        this._aimHoldTicks = 0;
        this._snipeTargetId = -1;
        this._snipeStartedAtMs = 0;
        this._lastMovePos = null;
        this._lastMovedAtMs = 0;
        this._strafeDir = 1;
        this._strafeTicks = 0;
        this._runtimePatrolZones = null;
        this._runtimePatrolEnabled = null;
        this._runtimeAvoidBoxes = null;
        this._runtimeBoundaryCheck = null;
        this._recentShots = new Map();
        this._unreachableMobs = new Map();
        this._pendingKills = new Map();
        this._targetIsBossLike = false;
        this._targetAllowOptimism = false;
        this._killHotspots = [];

        if (this.showFilterSetting) {
            this.addTextInput(
                'Target Mob Name',
                this.targetFilter,
                (v) => {
                    this.targetFilter = String(v || '').trim();
                },
                'Substring of entity name to hunt (comma-separated allowed).'
            );
        }

        const defaultModeIdx = this.attackMode === 'Right-Click Ability' ? 1 : 0;
        this.addDropdown(
            'Attack Mode',
            ['Melee', 'Right-Click Ability'],
            defaultModeIdx,
            (_i, label) => {
                this.attackMode = String(label || 'Melee');
            },
            'Melee pursuit or ranged Right-Click Ability snipe & cycle.'
        );
        this.addSlider(
            'Attack Range',
            3,
            48,
            this.attackRange,
            (v) => {
                this.attackRange = Math.max(2.5, Math.min(48, Number(v) || 4));
            },
            'Max range to attack (raise to 20-40 for ranged Right-Click abilities).'
        );
        this.addSlider(
            'Search Radius',
            12,
            256,
            this.searchRadius,
            (v) => {
                this.searchRadius = Math.max(12, Math.min(256, Math.floor(Number(v) || 64)));
            },
            'Maximum scan radius for target mobs.'
        );
        this.addSlider(
            'Aim Hold Ticks',
            3,
            10,
            this.aimHoldTicks,
            (v) => {
                this.aimHoldTicks = Math.max(3, Math.min(10, Math.floor(Number(v) || 3)));
            },
            'Minimum ticks looking at a target before clicking (3 minimum for server aim sync).'
        );
        this.addSlider(
            'Melee CPS',
            4,
            12,
            this.meleeCps,
            (v) => {
                this.meleeCps = Math.max(4, Math.min(12, Number(v) || 6.5));
            },
            'Target left-clicks per second in Melee mode (natural human variance, default ~6.5 CPS).',
            { decimals: 1 }
        );
        this.addSlider(
            'Attack Cooldown (ms)',
            80,
            600,
            this.attackCooldownMs,
            (v) => {
                this.attackCooldownMs = Math.max(80, Math.min(600, Number(v) || 150));
            },
            'Minimum milliseconds between ranged ability right-clicks.'
        );
        this.addSlider(
            'Ranged Standoff Dist',
            1.5,
            4.5,
            this.rangedStandoff,
            (v) => {
                this.rangedStandoff = Math.max(1.5, Math.min(4.5, Number(v) || 1.8));
            },
            'Minimum horizontal distance kept from mobs in Right-Click Ability mode.',
            { decimals: 1 }
        );
        this.addSlider(
            'Ranged Snap Speed Mult',
            1.2,
            3.0,
            this.rangedSnapMult,
            (v) => {
                this.rangedSnapMult = Math.max(1.2, Math.min(3.0, Number(v) || 1.9));
            },
            'Rotation speed multiplier when snapping to visible ranged targets.',
            { decimals: 2 }
        );
        this.addSlider(
            'Ranged Cycle Cooldown (ms)',
            400,
            3000,
            this.rangedShotCooldownMs,
            (v) => {
                this.rangedShotCooldownMs = Math.max(400, Math.min(3000, Number(v) || 1200));
            },
            'Delay before re-targeting the same mob after firing a ranged shot.'
        );
        this.addSlider(
            'Snipe Timeout (ms)',
            600,
            2500,
            this.snipeTimeoutMs,
            (v) => {
                this.snipeTimeoutMs = Math.max(600, Math.min(2500, Number(v) || 1100));
            },
            'Aborts a blocked snipe attempt and cycles to the next target after this duration.'
        );
        this.addToggle(
            'Sprint While Chasing',
            (v) => {
                this.sprintWhileChasing = !!v;
            },
            'Holds sprint while pursuing targets.',
            true
        );
        this.addToggle(
            'Boss Mode',
            (v) => {
                this.bossMode = !!v;
            },
            'Continuous fluid boss tracking + backs up and kites slightly to stay out of the boss\'s face (auto-activates on long fights).',
            false
        );
        this.addToggle(
            'Render Target Box',
            (v) => {
                this.renderTarget = !!v;
            },
            'Draws a 3D wireframe highlight box on the active target.',
            true
        );

        if (this.patrolZones.length > 0) {
            this.addToggle(
                'Patrol Zones When Idle',
                (v) => {
                    this.patrolEnabled = !!v;
                },
                'Moves between configured patrol zones whenever no mobs are found.',
                true
            );
            this.addToggle(
                'Render Patrol Zones',
                (v) => {
                    this.renderPatrol = !!v;
                },
                'Draws patrol zone markers and loop path in the world.',
                true
            );
        }

        this.on('tick', () => this._onTick());
        this.on('worldUnload', () => {
            this._killHotspots = [];
        });
        this.render3D(() => this._render());
    }

    onEnable() {
        this._target = null;
        this._pathing = false;
        this._pathRunId++;
        this._patrolling = false;
        this._patrolIndex = -1;
        this._pathGoal = null;
        this._inDirectPursuit = false;
        this._meleeApproaching = false;
        this._aimingAtTarget = false;
        this._lastAttackMs = 0;
        this._nextMeleeClickAt = 0;
        this._meleeAttackActive = false;
        this._postKillPauseUntil = 0;
        this._weaponSwapWaitTicks = 0;
        const curSlot = isWorldReady() ? Player.getHeldItemIndex() : -1;
        this._weaponSlot = curSlot >= 0 && curSlot <= 8 && !isAoteSlot(curSlot) ? curSlot : findFallbackWeaponSlot();
        this._lastPathMs = 0;
        this._scanTick = 0;
        this._aimHoldTargetId = -1;
        this._aimHoldTicks = 0;
        this._snipeTargetId = -1;
        this._snipeStartedAtMs = 0;
        this._lastMovePos = null;
        this._lastMovedAtMs = Date.now();
        this._strafeDir = 1;
        this._strafeTicks = 0;
        this._recentShots.clear();
        this._unreachableMobs.clear();
        this._pendingKills.clear();
        this._targetIsBossLike = false;
        this._targetAllowOptimism = false;
        this.requestUngrab();
        this.setState('SCANNING');
        this.message('&aEnabled — hunting: &f' + (this.targetFilter || '(none)'));
    }

    setRuntimePatrolZones(zones) {
        if (Array.isArray(zones) && zones.length > 0) {
            const out = [];
            for (let i = 0; i < zones.length; i++) {
                const z = zones[i];
                if (Array.isArray(z) && z.length >= 3) out.push({ x: Number(z[0]), y: Number(z[1]), z: Number(z[2]) });
                else if (z && Number.isFinite(z.x) && Number.isFinite(z.y) && Number.isFinite(z.z)) out.push({ x: z.x, y: z.y, z: z.z });
            }
            this._runtimePatrolZones = out.length > 0 ? out : null;
        } else {
            this._runtimePatrolZones = null;
        }
        this._patrolIndex = -1;
    }

    setRuntimeAttackMode(mode) {
        this._runtimeAttackMode = mode ? String(mode) : null;
    }

    setRuntimeBossMode(flag) {
        this._runtimeBossMode = typeof flag === 'boolean' ? flag : null;
    }

    setRuntimePatrolEnabled(flag) {
        this._runtimePatrolEnabled = typeof flag === 'boolean' ? flag : null;
    }

    _isBossEngagement(now) {
        if (this._runtimeBossMode === true || this.bossMode === true || this._targetIsBossLike) return true;
        return this._attackingSinceMs > 0 && now - this._attackingSinceMs >= 1200;
    }

    setRuntimeAvoidBoxes(boxes) {
        this._runtimeAvoidBoxes = Array.isArray(boxes) && boxes.length > 0 ? boxes : null;
    }

    setRuntimeBoundaryCheck(fn) {
        this._runtimeBoundaryCheck = typeof fn === 'function' ? fn : null;
    }

    _isAllowedByBounds(x, y, z) {
        if (this._isInsideAvoidBox(x, y, z)) return false;
        if (this._runtimeBoundaryCheck) {
            try {
                if (!this._runtimeBoundaryCheck(x, y, z)) return false;
            } catch (error) {}
        }
        return true;
    }

    _isInsideAvoidBox(x, y, z) {
        if (!Array.isArray(this._runtimeAvoidBoxes) || this._runtimeAvoidBoxes.length === 0) return false;
        for (let i = 0; i < this._runtimeAvoidBoxes.length; i++) {
            const b = this._runtimeAvoidBoxes[i];
            if (!b) continue;
            if (x >= b.minX - 0.5 && x <= b.maxX + 1.5 && y >= b.minY - 0.5 && y <= b.maxY + 1.5 && z >= b.minZ - 0.5 && z <= b.maxZ + 1.5) {
                return true;
            }
        }
        return false;
    }

    _getEffectiveAttackMode() {
        return this._runtimeAttackMode || this.attackMode;
    }

    _recordKillHotspot(x, y, z) {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
        if (!this._isAllowedByBounds(x, y, z)) return;
        const now = Date.now();
        for (let i = 0; i < this._killHotspots.length; i++) {
            const h = this._killHotspots[i];
            if (Math.abs(h.y - y) <= 3.0 && Math.hypot(h.x - x, h.z - z) <= 7.5) {
                h.x = h.x * 0.75 + x * 0.25;
                h.y = h.y * 0.75 + y * 0.25;
                h.z = h.z * 0.75 + z * 0.25;
                h.hits++;
                h.lastAt = now;
                return;
            }
        }
        if (this._killHotspots.length >= 16) {
            let evictIdx = 0;
            let lowestScore = Infinity;
            for (let i = 0; i < this._killHotspots.length; i++) {
                const h = this._killHotspots[i];
                const ageMin = (now - h.lastAt) / 60000;
                const sc = h.hits - ageMin * 0.4;
                if (sc < lowestScore) {
                    lowestScore = sc;
                    evictIdx = i;
                }
            }
            this._killHotspots.splice(evictIdx, 1);
        }
        this._killHotspots.push({ x: Math.round(x), y: Math.floor(y), z: Math.round(z), hits: 1, lastAt: now });
    }

    _getActivePatrolZones() {
        const baseZones =
            Array.isArray(this._runtimePatrolZones) && this._runtimePatrolZones.length > 0
                ? this._runtimePatrolZones
                : this.patrolZones;

        if (!Array.isArray(this._killHotspots) || this._killHotspots.length === 0) {
            return baseZones;
        }

        // Prioritize dynamically learned kill hotspots (hits >= 2, or >= 1 if no static zones)
        const minHits = baseZones.length > 0 ? 2 : 1;
        const learned = [];
        for (let i = 0; i < this._killHotspots.length; i++) {
            const h = this._killHotspots[i];
            if (h.hits >= minHits && this._isAllowedByBounds(h.x, h.y, h.z)) {
                learned.push(h);
            }
        }
        if (learned.length === 0) return baseZones;
        learned.sort((a, b) => b.hits - a.hits || b.lastAt - a.lastAt);

        const merged = [];
        for (let i = 0; i < learned.length; i++) {
            merged.push({ x: Math.round(learned[i].x), y: Math.floor(learned[i].y), z: Math.round(learned[i].z) });
        }
        for (let i = 0; i < baseZones.length; i++) {
            const bz = baseZones[i];
            let dup = false;
            for (let j = 0; j < merged.length; j++) {
                if (Math.abs(merged[j].y - bz.y) <= 3 && Math.hypot(merged[j].x - bz.x, merged[j].z - bz.z) <= 5.5) {
                    dup = true;
                    break;
                }
            }
            if (!dup) merged.push(bz);
        }
        return merged;
    }

    _syncWeaponSlot() {
        if (!isWorldReady() || this._pathing || this._weaponSwapWaitTicks > 0) return;
        const cur = Player.getHeldItemIndex();
        if (cur >= 0 && cur <= 8 && !isAoteSlot(cur) && !isEmptyHotbarSlot(cur)) {
            this._weaponSlot = cur;
        }
    }

    _ensureWeaponEquipped() {
        if (!isWorldReady()) return false;
        if (this._weaponSwapWaitTicks > 0) {
            this._weaponSwapWaitTicks--;
            return false;
        }
        const cur = Player.getHeldItemIndex();
        if (!isAoteSlot(cur)) {
            if (cur >= 0 && cur <= 8 && !isEmptyHotbarSlot(cur)) this._weaponSlot = cur;
            return true;
        }
        let targetSlot = this._weaponSlot;
        if (targetSlot < 0 || targetSlot > 8 || isAoteSlot(targetSlot)) {
            targetSlot = findFallbackWeaponSlot();
            this._weaponSlot = targetSlot;
        }
        if (targetSlot < 0 || targetSlot === cur) return false;
        const tok = this._leases.hotbar || this.acquireHotbar(58);
        if (tok) {
            HotbarController.selectSlot(tok, targetSlot);
            this.releaseHotbar(false);
        } else {
            try {
                Player.setHeldItemIndex(targetSlot);
            } catch (error) {}
        }
        this._meleeAttackActive = false;
        this._weaponSwapWaitTicks = 2;
        v6Log(this.name, 'restored weapon slot ' + targetSlot + ' (was AOTE slot ' + cur + ')');
        return false;
    }

    onDisable() {
        this._target = null;
        this._pathing = false;
        this._pathRunId++;
        this._patrolling = false;
        this._patrolIndex = -1;
        this._pathGoal = null;
        this._inDirectPursuit = false;
        this._meleeAttackActive = false;
        this._nextMeleeClickAt = 0;
        this._runtimeAttackMode = null;
        this._runtimeBossMode = null;
        this._aimHoldTargetId = -1;
        this._aimHoldTicks = 0;
        this._snipeTargetId = -1;
        this._snipeStartedAtMs = 0;
        this._lastMovePos = null;
        this._lastMovedAtMs = Date.now();
        this._runtimePatrolZones = null;
        this._runtimePatrolEnabled = null;
        this._runtimeAvoidBoxes = null;
        this._runtimeBoundaryCheck = null;
        this._recentShots.clear();
        this._unreachableMobs.clear();
        this._pendingKills.clear();
        this._targetIsBossLike = false;
        this._targetAllowOptimism = false;
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        this.message('&cDisabled');
    }

    _matchesFilter(name) {
        if (!this.targetFilter || !name) return false;
        const lower = name.toLowerCase();
        const terms = this.targetFilter.split(',');
        for (let i = 0; i < terms.length; i++) {
            const t = terms[i].trim().toLowerCase();
            if (t && lower.includes(t)) return true;
        }
        return false;
    }

    _isPriorityName(name) {
        if (this.priorityKeywords.length === 0 || !name) return false;
        const lower = name.toLowerCase();
        for (let i = 0; i < this.priorityKeywords.length; i++) {
            if (lower.includes(this.priorityKeywords[i])) return true;
        }
        return false;
    }

    _collectCandidateMobs() {
        const out = [];
        const selfName = String(Player.getName() || '').toLowerCase();

        const mobs = World.getAllEntitiesOfType(MobEntity);
        if (mobs) {
            const isIndexed = typeof mobs.length === 'number';
            const len = isIndexed ? mobs.length : typeof mobs.size === 'function' ? Number(mobs.size()) : 0;
            for (let i = 0; i < len; i++) {
                const m = isIndexed ? mobs[i] : mobs.get(i);
                if (!isLivingEntityAlive(m)) continue;
                const rawName = typeof m.getName === 'function' ? m.getName() : '';
                out.push({
                    entity: m,
                    id: getEntityId(m),
                    x: Number(m.getX()),
                    y: Number(m.getY()),
                    z: Number(m.getZ()),
                    name: stripFormatting(rawName || '').trim(),
                });
            }
        }

        const players = World.getAllEntitiesOfType(PlayerEntity);
        if (players) {
            const isIndexed = typeof players.length === 'number';
            const len = isIndexed ? players.length : typeof players.size === 'function' ? Number(players.size()) : 0;
            for (let i = 0; i < len; i++) {
                const p = isIndexed ? players[i] : players.get(i);
                if (!isLivingEntityAlive(p)) continue;
                const rawName = typeof p.getName === 'function' ? p.getName() : '';
                const name = stripFormatting(rawName || '').trim();
                if (!name || name.toLowerCase() === selfName) continue;
                const uuid = typeof p.getUUID === 'function' ? p.getUUID() : null;
                if (!uuid || typeof uuid.version !== 'function' || uuid.version() !== 2) continue;
                out.push({
                    entity: p,
                    id: getEntityId(p),
                    x: Number(p.getX()),
                    y: Number(p.getY()),
                    z: Number(p.getZ()),
                    name,
                });
            }
        }
        return out;
    }

    _collectMatchingMobs(px, py, pz) {
        const maxSq = this.searchRadius * this.searchRadius;
        const candidates = this._collectCandidateMobs();
        if (candidates.length === 0) return [];

        const standsRaw = World.getAllEntitiesOfType(ArmorStandEntity);
        const standEntries = [];
        if (standsRaw) {
            const isIndexed = typeof standsRaw.length === 'number';
            const len = isIndexed ? standsRaw.length : typeof standsRaw.size === 'function' ? Number(standsRaw.size()) : 0;
            for (let i = 0; i < len; i++) {
                const stand = isIndexed ? standsRaw[i] : standsRaw.get(i);
                if (!stand || (typeof stand.isDead === 'function' && stand.isDead())) continue;
                const rawStandName = typeof stand.getName === 'function' ? stand.getName() : '';
                const raw = stripFormatting(rawStandName || '').trim();
                if (!raw || !MOB_NAMETAG_REGEX.test(raw) || !this._matchesFilter(raw)) continue;
                const standBossLike = BOSS_MINIBOSS_REGEX.test(raw);
                const standOptimistic = !standBossLike && OPTIMISTIC_ALLOW_REGEX.test(raw);
                standEntries.push({
                    x: Number(stand.getX()),
                    y: Number(stand.getY()),
                    z: Number(stand.getZ()),
                    priority: this._isPriorityName(raw) || standBossLike ? 0 : 1,
                    isBossLike: standBossLike,
                    allowOptimism: standOptimistic,
                });
            }
        }

        // Offload very large ArmorStand <-> Mob spatial matching to Rust ComputeBridge when connected
        if (ComputeBridge.isConnected() && standEntries.length > 0 && candidates.length >= 50) {
            const mobPayload = [];
            const byId = new Map();
            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                byId.set(c.id, c);
                mobPayload.push({
                    id: c.id,
                    x: c.x,
                    y: c.y,
                    z: c.z,
                    direct: this._matchesFilter(c.name),
                    priority: this._isPriorityName(c.name) ? 0 : 1,
                });
            }
            const rustResult = ComputeBridge.matchMobsSync(px, py, pz, this.searchRadius, mobPayload, standEntries);
            if (Array.isArray(rustResult)) {
                const mapped = [];
                for (let i = 0; i < rustResult.length; i++) {
                    const r = rustResult[i];
                    const c = byId.get(r.id);
                    if (c) {
                        let rustBoss = r.priority === 0 || BOSS_MINIBOSS_REGEX.test(c.name);
                        let rustOpt = !rustBoss && OPTIMISTIC_ALLOW_REGEX.test(c.name);
                        for (let si = 0; si < standEntries.length; si++) {
                            const st = standEntries[si];
                            const yDiff = st.y - c.y;
                            if (yDiff >= -0.5 && yDiff <= 3.8 && Math.hypot(c.x - st.x, c.z - st.z) <= 2.4) {
                                if (st.isBossLike) rustBoss = true;
                                if (st.allowOptimism) rustOpt = true;
                            }
                        }
                        mapped.push({
                            entity: c.entity,
                            id: c.id,
                            x: c.x,
                            y: c.y,
                            z: c.z,
                            distSq: r.distSq,
                            priority: rustBoss ? 0 : r.priority,
                            isBossLike: rustBoss,
                            allowOptimism: !rustBoss && rustOpt,
                        });
                    }
                }
                return mapped;
            }
        }

        const matchedById = new Map();

        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (!c.name || !this._matchesFilter(c.name)) continue;
            const dSq = (c.x - px) * (c.x - px) + (c.y - py) * (c.y - py) + (c.z - pz) * (c.z - pz);
            const directBoss = BOSS_MINIBOSS_REGEX.test(c.name);
            const directOptimistic = !directBoss && OPTIMISTIC_ALLOW_REGEX.test(c.name);
            if (dSq <= maxSq) {
                matchedById.set(c.id, {
                    entity: c.entity,
                    id: c.id,
                    x: c.x,
                    y: c.y,
                    z: c.z,
                    distSq: dSq,
                    priority: this._isPriorityName(c.name) || directBoss ? 0 : 1,
                    isBossLike: directBoss,
                    allowOptimism: directOptimistic,
                });
            }
        }

        for (let i = 0; i < standEntries.length; i++) {
            const st = standEntries[i];
            let owner = null;
            let ownerDist = 2.4;
            for (let j = 0; j < candidates.length; j++) {
                const c = candidates[j];
                const hDist = Math.hypot(c.x - st.x, c.z - st.z);
                const yDiff = st.y - c.y;
                if (hDist <= ownerDist && yDiff >= -0.5 && yDiff <= 3.8) {
                    ownerDist = hDist;
                    owner = c;
                }
            }
            if (!owner) continue;

            const dSq = (owner.x - px) * (owner.x - px) + (owner.y - py) * (owner.y - py) + (owner.z - pz) * (owner.z - pz);
            if (dSq <= maxSq) {
                const existing = matchedById.get(owner.id);
                const mergedBossLike = !!(st.isBossLike || (existing && existing.isBossLike));
                const mergedOptimism = !mergedBossLike && !!(st.allowOptimism || (existing && existing.allowOptimism));
                if (!existing || st.priority < existing.priority || (mergedBossLike && !existing.isBossLike) || (mergedOptimism && !existing.allowOptimism)) {
                    matchedById.set(owner.id, {
                        entity: owner.entity,
                        id: owner.id,
                        x: owner.x,
                        y: owner.y,
                        z: owner.z,
                        distSq: dSq,
                        priority: existing ? Math.min(existing.priority, st.priority) : st.priority,
                        isBossLike: mergedBossLike,
                        allowOptimism: mergedOptimism,
                    });
                }
            }
        }

        const list = Array.from(matchedById.values());
        list.sort((a, b) => a.priority - b.priority || a.distSq - b.distSq);
        return list;
    }

    _pruneRecentShots(now) {
        this._recentShots.forEach((until, id) => {
            if (until <= now) this._recentShots.delete(id);
        });
        this._unreachableMobs.forEach((until, id) => {
            if (until <= now) this._unreachableMobs.delete(id);
        });
        this._pendingKills.forEach((until, id) => {
            if (until <= now) this._pendingKills.delete(id);
        });
    }

    _findNearestTarget(skipRecent) {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const eyeY = py + 1.62;
        const curYaw = Number(Player.getYaw());
        const matches = this._collectMatchingMobs(px, py, pz);
        if (matches.length === 0) return null;

        const now = Date.now();
        // Filter to reachable, in-bounds, non-pending-kill candidates first
        const valid = [];
        for (let i = 0; i < matches.length; i++) {
            const m = matches[i];
            if ((this._unreachableMobs.get(m.id) || 0) > now) continue;
            if ((this._pendingKills.get(m.id) || 0) > now) continue;
            if (!this._isAllowedByBounds(m.x, m.y, m.z)) continue;
            valid.push(m);
        }
        if (valid.length === 0) return null;

        // Smart scoring: heavily prefer same-floor, clear-LOS, safe-floor, clustered mobs over mobs on ledges/behind walls
        let bestEntry = null;
        let bestScore = Infinity;
        let fallbackEntry = null;
        let fallbackScore = Infinity;

        for (let i = 0; i < valid.length; i++) {
            const m = valid[i];
            const hDist = Math.hypot(m.x - px, m.z - pz);
            const yDiff = Math.abs(m.y - py);
            const dist3d = Math.hypot(hDist, yDiff);

            // Base score: horizontal distance + moderate vertical penalty + priority bonus (prefer priority mobs within ~18m without ignoring close mobs)
            let score = m.priority * 18 + hDist + yDiff * 3.0;

            // Bonus for clear line-of-sight & safe walkable floor nearby
            if (dist3d <= 18 && yDiff <= 3.0) {
                const aim = getEntityAimCenter(m.entity);
                if (hasLineOfSight(px, eyeY, pz, aim)) {
                    score -= 6.5;
                    if (hDist <= 10 && !hasDirectPursuitDrop(px, py, pz, m.x, m.z)) {
                        score -= 3.0;
                    }
                }
            }

            // Gentle bonus for mobs already in front of our crosshair (less 180-deg whipping)
            if (hDist > 0.5) {
                const targetYaw = -(Math.atan2(m.x - px, m.z - pz) * (180 / Math.PI));
                const yawErr = Math.abs(normalizeAngle(targetYaw - curYaw));
                score += (yawErr / 180) * 2.2;
            }

            // Pack/cluster bonus: prefer mobs grouped with other targets nearby
            let neighbors = 0;
            for (let j = 0; j < valid.length; j++) {
                if (j === i) continue;
                const o = valid[j];
                if (Math.abs(o.y - m.y) <= 2.5 && Math.hypot(o.x - m.x, o.z - m.z) <= 5.5) {
                    neighbors++;
                    if (neighbors >= 3) break;
                }
            }
            score -= neighbors * 1.5;

            if (score < fallbackScore) {
                fallbackScore = score;
                fallbackEntry = m;
            }
            if (!skipRecent || (this._recentShots.get(m.id) || 0) <= now) {
                if (score < bestScore) {
                    bestScore = score;
                    bestEntry = m;
                }
            }
        }
        const chosen = bestEntry || fallbackEntry;
        if (!chosen) return null;
        const chosenName = typeof chosen.entity.getName === 'function' ? stripFormatting(chosen.entity.getName() || '') : '';
        this._targetIsBossLike = chosen.isBossLike === true || chosen.priority === 0 || BOSS_MINIBOSS_REGEX.test(chosenName);
        this._targetAllowOptimism = !this._targetIsBossLike && chosen.allowOptimism === true;
        return chosen.entity;
    }

    _findVisibleRangedTarget(px, py, pz, now) {
        const matches = this._collectMatchingMobs(px, py, pz);
        if (matches.length === 0) return { visible: null, fallback: null };

        const eyeY = py + 1.62;
        const rangeSq = this.attackRange * this.attackRange;
        let fallbackUnshot = null;
        let fallbackReachable = null;

        for (let i = 0; i < matches.length; i++) {
            const m = matches[i];
            if (!this._isAllowedByBounds(m.x, m.y, m.z)) continue;
            const unreachable = (this._unreachableMobs.get(m.id) || 0) > now;
            const onCooldown = (this._recentShots.get(m.id) || 0) > now;
            if (!unreachable) {
                if (!fallbackReachable) fallbackReachable = m.entity;
                if (!onCooldown && !fallbackUnshot) fallbackUnshot = m.entity;
            }
            if (onCooldown || m.distSq > rangeSq) continue;

            // Even a mob on an unreachable ledge can still be sniped if it is in clear line-of-sight
            const aim = getEntityAimCenter(m.entity);
            if (hasLineOfSight(px, eyeY, pz, aim)) {
                return { visible: m.entity, fallback: fallbackUnshot || fallbackReachable };
            }
        }
        return { visible: null, fallback: fallbackUnshot || fallbackReachable };
    }

    _pickNearestPatrolIndex(px, py, pz) {
        const zones = this._getActivePatrolZones();
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < zones.length; i++) {
            const z = zones[i];
            const d = Math.hypot(z.x - px, z.y - py, z.z - pz);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    _tickPatrol(px, py, pz) {
        if (this._runtimePatrolEnabled === false) {
            this.setState('WAITING_SPAWN');
            return;
        }
        const zones = this._getActivePatrolZones();
        const hasHotspots = Array.isArray(this._killHotspots) && this._killHotspots.length > 0;
        const allowPatrol =
            hasHotspots ||
            (this._runtimePatrolZones && this._runtimePatrolZones.length > 0) ||
            (this.patrolEnabled && zones.length > 0);
        if (!allowPatrol || zones.length === 0) {
            this.setState('SCANNING');
            return;
        }

        if (this._patrolIndex < 0 || this._patrolIndex >= zones.length) {
            this._patrolIndex = this._pickNearestPatrolIndex(px, py, pz);
        }

        const zone = zones[this._patrolIndex];
        const distToZone = Math.hypot(zone.x + 0.5 - px, zone.z + 0.5 - pz);
        if (distToZone <= 4.2 && Math.abs(zone.y - py) <= 3.0) {
            this._patrolIndex = (this._patrolIndex + 1) % zones.length;
            const nextZone = zones[this._patrolIndex];
            this._pathGoal = { x: nextZone.x, y: nextZone.y, z: nextZone.z };
            // Seamless mid-stride patrol transition: update Pathfinder goals while STILL moving!
            if (this._pathing && this._pfToken && PathfinderService.isActive()) {
                PathfinderService.updateGoals(this._pfToken, this._pathGoal);
                this._lastPathMs = Date.now();
                this.setState('PATROLLING');
                return;
            }
        }

        if (this._pathing) {
            this.setState('PATROLLING');
            return;
        }
        if (Date.now() - this._lastPathMs < 250) return;

        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 35);
        if (!this._pfToken) return;

        const nextZone = zones[this._patrolIndex];
        const runId = ++this._pathRunId;
        this._patrolling = true;
        this._pathing = true;
        this._pathGoal = { x: nextZone.x, y: nextZone.y, z: nextZone.z };
        this._lastPathMs = Date.now();
        this.setState('PATROLLING');
        v6Log(this.name, 'patrol idx=' + this._patrolIndex + ' wp=(' + nextZone.x + ',' + nextZone.y + ',' + nextZone.z + ')');

        const session = this.getSessionToken();
        PathfinderService.findPath(this._pfToken, this._pathGoal, { arrivalRadius: 2.5 })
            .then((res) => {
                if (runId !== this._pathRunId || !this.isSessionValid(session) || !res) return;
                if (res.success || (res.reason && res.reason !== 'cancelled' && res.reason !== 'superseded')) {
                    const activeZones = this._getActivePatrolZones();
                    if (activeZones.length > 0) this._patrolIndex = (this._patrolIndex + 1) % activeZones.length;
                }
            })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._pathRunId) return;
                this._pathing = false;
                this._patrolling = false;
                if (this.isSessionValid(session)) this._lastPathMs = Date.now();
            });
    }

    forceRescan() {
        this._scanTick = 0;
        this._target = null;
        this._targetIsBossLike = false;
        this._targetAllowOptimism = false;
        this._inDirectPursuit = false;
        this._meleeAttackActive = false;
        this._meleeApproaching = false;
        this._pathGoal = null;
        this._lastPathMs = 0;
        this._pathRunId++;
        if ((this._pathing || this._patrolling) && this._pfToken) {
            PathfinderService.cancel(this._pfToken);
        }
        this._pathing = false;
        this._patrolling = false;
        this.releaseMovement();
        this.releaseRotation();
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui()) return;

        const now = Date.now();
        this._scanTick++;
        this._pruneRecentShots(now);
        if (this._giveUp) {
            this._giveUp = false;
            this._target = null;
            this._inDirectPursuit = false;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const isRanged = this._getEffectiveAttackMode() === 'Right-Click Ability';
        if (isRanged) this._meleeAttackActive = false;

        // Reconcile stale pathing flag immediately if PathfinderService finished or was preempted
        if (this._pathing && !PathfinderService.isActive()) {
            this._pathing = false;
            this._patrolling = false;
        }
        this._syncWeaponSlot();

        // Anti-lockup watchdog: never stand frozen in one spot > IDLE_LOCKUP_TIMEOUT_MS (ignore while actively attacking a mob)
        if (!this._lastMovePos) {
            this._lastMovePos = { x: px, y: py, z: pz };
            this._lastMovedAtMs = now;
        } else if (
            this.state === 'ATTACKING' ||
            Math.hypot(px - this._lastMovePos.x, py - this._lastMovePos.y, pz - this._lastMovePos.z) >= 0.35
        ) {
            this._lastMovePos = { x: px, y: py, z: pz };
            this._lastMovedAtMs = now;
        } else if (now - this._lastMovedAtMs >= IDLE_LOCKUP_TIMEOUT_MS) {
            this._lastMovedAtMs = now;
            const stuckId = getEntityId(this._target);
            v6Log(this.name, 'anti-lockup stuckId=' + stuckId + ' state=' + this.state + ' pos=(' + px.toFixed(1) + ',' + py.toFixed(1) + ',' + pz.toFixed(1) + ')');
            if (stuckId >= 0) this._unreachableMobs.set(stuckId, now + UNREACHABLE_MOB_COOLDOWN_MS);
            this._target = null;
            this._pathGoal = null;
            this._inDirectPursuit = false;
            this._aimHoldTicks = 0;
            this._snipeTargetId = -1;
            this._lastPathMs = 0;
            if (this._pathing && this._pfToken) {
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
                this._patrolling = false;
            }
            this.releaseMovement();
            this.releaseRotation();
            const activeZones = this._getActivePatrolZones();
            if (activeZones.length > 0) {
                this._patrolIndex = this._patrolIndex >= 0 ? (this._patrolIndex + 1) % activeZones.length : this._pickNearestPatrolIndex(px, py, pz);
                this._tickPatrol(px, py, pz);
                return;
            }
        }

        // Ranged Right-Click Ability mode: fast-snap visible mobs in range while staying in motion, fire, cycle immediately
        if (isRanged) {
            const curId = getEntityId(this._target);
            const curValid = isLivingEntityAlive(this._target) && (this._recentShots.get(curId) || 0) <= now;
            let visibleTarget = null;

            if (curValid) {
                const aim = getEntityAimCenter(this._target);
                const d = Math.hypot(aim.x - px, aim.y - (py + 1.62), aim.z - pz);
                if (d <= this.attackRange && hasLineOfSight(px, py + 1.62, pz, aim)) {
                    visibleTarget = this._target;
                }
            }

            if (!visibleTarget && (!curValid || this._patrolling || this._scanTick % 3 === 0)) {
                const scan = this._findVisibleRangedTarget(px, py, pz, now);
                if (scan.visible) {
                    visibleTarget = scan.visible;
                    this._target = scan.visible;
                } else if (!curValid) {
                    this._target = scan.fallback;
                    if (this._target) {
                        this._pathGoal = null;
                        this._lastPathMs = 0;
                        if (this._pathing && this._pfToken) {
                            PathfinderService.cancel(this._pfToken);
                            this._pathing = false;
                            this._patrolling = false;
                        }
                    }
                }
            }

            if (visibleTarget) {
                const targetId = getEntityId(visibleTarget);
                if (this._snipeTargetId !== targetId) {
                    this._snipeTargetId = targetId;
                    this._snipeStartedAtMs = now;
                } else if (now - this._snipeStartedAtMs >= this.snipeTimeoutMs) {
                    // Timeout snipe attempt if blocked/jittering so we never freeze staring at one mob
                    if (targetId >= 0) this._recentShots.set(targetId, now + this.rangedShotCooldownMs);
                    this._snipeTargetId = -1;
                    this._aimHoldTargetId = -1;
                    this._aimHoldTicks = 0;
                    this._target = null;
                    visibleTarget = null;
                }
            }

            if (visibleTarget) {
                this._target = visibleTarget;
                this._patrolling = false;
                this._inDirectPursuit = true;
                if (this._pathing && this._pfToken) {
                    PathfinderService.cancel(this._pfToken);
                    this._pathing = false;
                    this._pathGoal = null;
                }

                const tx = Number(visibleTarget.getX());
                const tz = Number(visibleTarget.getZ());
                const hDist = Math.hypot(tx - px, tz - pz);
                const aim = getEntityAimCenter(visibleTarget);
                if (this._leases.rotation && !RotationController.isOwner(this._leases.rotation)) this._leases.rotation = null;
                if (this._leases.movement && !MovementController.isOwner(this._leases.movement)) this._leases.movement = null;
                const rotTok = this._leases.rotation || this.acquireRotation(40);
                const movTok = this._leases.movement || this.acquireMovement(40);

                const snapSpeed = Math.min(950, BaseProfile.getRotationSpeed() * this.rangedSnapMult);
                if (rotTok) {
                    const snipeErrs = getAimErrors(px, py + 1.62, pz, aim);
                    if (snipeErrs.yawErr > 3.5 || snipeErrs.pitchErr > 3.0) {
                        RotationController.updateEntity(rotTok, visibleTarget, {
                            speed: snapSpeed,
                            smooth: true,
                            responsiveness: 11.0,
                            damping: 24.0,
                            deadzone: 0.6,
                            continuous: true,
                        });
                    } else {
                        RotationController.stop(rotTok);
                    }
                }

                // Stay moving smoothly while sniping: back off if < rangedStandoff, otherwise glide toward patrol point or close in gently
                if (movTok) {
                    const zones = this._getActivePatrolZones();
                    const allowPatrol = (this._runtimePatrolZones && this._runtimePatrolZones.length > 0) || (this.patrolEnabled && zones.length > 0);
                    if (hDist < this.rangedStandoff) {
                        this._walk(movTok, px - (tx - px), pz - (tz - pz), { sprint: false, jump: false });
                    } else if (allowPatrol && zones.length > 0) {
                        if (this._patrolIndex < 0 || this._patrolIndex >= zones.length) {
                            this._patrolIndex = this._pickNearestPatrolIndex(px, py, pz);
                        }
                        let pzTarget = zones[this._patrolIndex];
                        if (Math.hypot(pzTarget.x + 0.5 - px, pzTarget.z + 0.5 - pz) <= 3.5) {
                            this._patrolIndex = (this._patrolIndex + 1) % zones.length;
                            pzTarget = zones[this._patrolIndex];
                        }
                        const jumpStep = shouldJumpDirectStep(px, py, pz, pzTarget.x + 0.5, pzTarget.z + 0.5);
                        this._walk(movTok, pzTarget.x + 0.5, pzTarget.z + 0.5, { sprint: false, jump: jumpStep });
                    } else if (hDist > 5.0) {
                        const jumpStep = shouldJumpDirectStep(px, py, pz, tx, tz);
                        this._walk(movTok, tx, tz, { sprint: false, jump: jumpStep });
                    } else {
                        MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, space: false, sprint: false });
                    }
                }

                const errs = getAimErrors(px, py + 1.62, pz, aim);
                const tol = hDist > 6 ? 7 : 18;
                const targetId = getEntityId(visibleTarget);
                this.setState('SNIPING');

                if (errs.yawErr <= tol && errs.pitchErr <= tol) {
                    if (this._aimHoldTargetId === targetId) {
                        this._aimHoldTicks++;
                    } else {
                        this._aimHoldTargetId = targetId;
                        this._aimHoldTicks = 1;
                    }
                } else {
                    this._aimHoldTargetId = targetId;
                    this._aimHoldTicks = 0;
                }

                // Wait at least aimHoldTicks (minimum 3) locked on target so server rotation syncs before firing
                const curMana = WorldInfo.getCurrentMana();
                const hasMana = curMana === null || curMana >= 30;
                if (
                    movTok &&
                    hasMana &&
                    this._ensureWeaponEquipped() &&
                    this._aimHoldTicks >= Math.max(MIN_AIM_HOLD_TICKS, this.aimHoldTicks) &&
                    now - this._lastAttackMs >= this.attackCooldownMs
                ) {
                    this._lastAttackMs = now;
                    MovementController.rightClick(movTok);
                    if (targetId >= 0) this._recentShots.set(targetId, now + this.rangedShotCooldownMs);
                    this._aimHoldTargetId = -1;
                    this._aimHoldTicks = 0;
                    this._snipeTargetId = -1;

                    const nextScan = this._findVisibleRangedTarget(px, py, pz, now);
                    this._target = nextScan.visible || nextScan.fallback;
                    this._pathGoal = null;
                    this._lastPathMs = 0;
                }
                return;
            }
        }

        // Target acquisition & throttled re-check while pathing / patrolling
        let targetChanged = false;
        if (!isLivingEntityAlive(this._target)) {
            if (this._target) {
                const deadId = getEntityId(this._target);
                if (deadId >= 0) this._pendingKills.delete(deadId);
                try {
                    this._recordKillHotspot(Number(this._target.getX()), Number(this._target.getY()), Number(this._target.getZ()));
                } catch (error) {}
                this._target = null;
                this._targetIsBossLike = false;
                this._targetAllowOptimism = false;
                this._meleeAttackActive = false;
                this._meleeApproaching = false;
            }
            if (!this._patrolling || this._scanTick % 3 === 0) {
                const found = this._findNearestTarget(isRanged);
                if (found) {
                    this._target = found;
                    targetChanged = true;
                } else {
                    this._target = null;
                }
            }
        } else if (!this._inDirectPursuit && this._scanTick % 4 === 0) {
            const nearer = this._findNearestTarget(isRanged);
            if (nearer && nearer !== this._target) {
                const curDist = Math.hypot(Number(this._target.getX()) - px, Number(this._target.getY()) - py, Number(this._target.getZ()) - pz);
                const newDist = Math.hypot(Number(nearer.getX()) - px, Number(nearer.getY()) - py, Number(nearer.getZ()) - pz);
                if (newDist + 2.0 < curDist || (newDist <= 8.0 && curDist > 11.0)) {
                    this._target = nearer;
                    targetChanged = true;
                }
            }
        }

        if (targetChanged) {
            const wasPatrolling = this._patrolling;
            this._patrolling = false;
            if (wasPatrolling && this._pathing && this._pfToken) {
                // Immediately cancel patrol path so we never keep running toward an old patrol point when a mob appears
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
                this._pathGoal = null;
                this._lastPathMs = 0;
            } else if (this._target && this._pathing && this._pfToken && PathfinderService.isActive()) {
                // Seamlessly retarget Pathfinder mid-stride when switching between mobs
                const ntx = Number(this._target.getX());
                const nty = Number(this._target.getY());
                const ntz = Number(this._target.getZ());
                this._pathGoal = { x: ntx, y: nty, z: ntz };
                this._lastPathMs = now;
                this.setState('PATHING');
                PathfinderService.updateGoals(this._pfToken, this._pathGoal);
            } else {
                this._pathGoal = null;
                this._lastPathMs = 0;
            }
        }

        if (!this._target) {
            this._inDirectPursuit = false;
            this._meleeAttackActive = false;
            this.releaseMovement();
            this.releaseRotation();
            this._tickPatrol(px, py, pz);
            return;
        }

        const tx = Number(this._target.getX());
        const ty = Number(this._target.getY());
        const tz = Number(this._target.getZ());
        const hDist = Math.hypot(tx - px, tz - pz);
        const yDiff = Math.abs(ty - py);
        const dist = Math.hypot(tx - px, ty - py, tz - pz);

        const enterDirectDist = isRanged ? 7.5 : Math.max(this.attackRange + 4.5, 8.5);
        const stayDirectDist = enterDirectDist + 2.5;
        const aimCenter = getEntityAimCenter(this._target);
        // Require actual LOS even at close range (only skip for <= 1.6m direct body contact) + guard against cliffs/chasms
        const clearDirectLos = dist <= 1.6 || hasLineOfSight(px, py + 1.62, pz, aimCenter);
        const crossesAvoidBox = this._isInsideAvoidBox(tx, ty, tz) || this._isInsideAvoidBox((px + tx) * 0.5, (py + ty) * 0.5, (pz + tz) * 0.5);
        const safeDirectFloor = !crossesAvoidBox && (hDist <= 2.2 || !hasDirectPursuitDrop(px, py, pz, tx, tz));
        const canDirectPursuit = this._inDirectPursuit
            ? dist <= stayDirectDist && yDiff <= 2.6 && clearDirectLos && safeDirectFloor
            : dist <= enterDirectDist && yDiff <= 2.2 && clearDirectLos && safeDirectFloor;

        if (canDirectPursuit) {
            this._inDirectPursuit = true;
            this._patrolling = false;
            if (this._pathing && this._pfToken) {
                PathfinderService.cancel(this._pfToken);
                this._pathing = false;
                this._pathGoal = null;
            }
            const weaponReady = this._ensureWeaponEquipped();

            if (this._leases.rotation && !RotationController.isOwner(this._leases.rotation)) this._leases.rotation = null;
            if (this._leases.movement && !MovementController.isOwner(this._leases.movement)) this._leases.movement = null;
            const rotTok = this._leases.rotation || this.acquireRotation(38);
            const movTok = this._leases.movement || this.acquireMovement(38);

            const isBoss = this._isBossEngagement(now);
            const inStrikeZone = !isBoss && !isRanged && dist <= this.attackRange + 2.5;
            const mobVel = getEntityVelocity(this._target);
            const aimLeadTicks = isRanged ? 1.5 : inStrikeZone ? 2.2 : 1.8;
            const predictedAim = getPredictedAimCenter(this._target, aimLeadTicks);
            const moveLeadTicks = Math.min(4.0, Math.max(1.0, hDist * 0.45));
            const interceptX = tx + Math.max(-1.6, Math.min(1.6, mobVel.vx * moveLeadTicks));
            const interceptZ = tz + Math.max(-1.6, Math.min(1.6, mobVel.vz * moveLeadTicks));

            if (rotTok) {
                // Smooth, fast critically-damped human flick: crisp enough to connect at God Pot speed
                // without harsh 1-frame teleport snapping.
                RotationController.updateVector(rotTok, predictedAim, {
                    speed: inStrikeZone
                        ? 1250
                        : isBoss
                          ? 1100
                          : Math.min(950, Math.max(680, BaseProfile.getRotationSpeed() * 1.45)),
                    smooth: true,
                    responsiveness: inStrikeZone ? 14.5 : isBoss ? 12.5 : 9.5,
                    damping: inStrikeZone ? 26.0 : isBoss ? 24.0 : 21.0,
                    deadzone: inStrikeZone ? 0.25 : 0.45,
                    continuous: true,
                });
            }

            if (movTok) {
                const ux = hDist > 0.05 ? (tx - px) / hDist : 0;
                const uz = hDist > 0.05 ? (tz - pz) / hDist : 1;

                if (isRanged) {
                    const desiredStandOff = Math.max(this.rangedStandoff + 0.8, Math.min(this.attackRange * 0.65, 4.5));
                    if (hDist < this.rangedStandoff) {
                        this._walk(movTok, px - ux * 2.0, pz - uz * 2.0, { sprint: false, jump: false });
                    } else if (hDist > desiredStandOff) {
                        const jumpStep = shouldJumpDirectStep(px, py, pz, interceptX, interceptZ);
                        this._walk(movTok, interceptX, interceptZ, {
                            sprint: this.sprintWhileChasing && hDist > desiredStandOff + 2.5,
                            jump: jumpStep,
                        });
                    } else {
                        MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, space: false, sprint: false });
                    }
                } else {
                    // Clean melee spacing using velocity-predicted intercept (prevents tail-chasing / circling!):
                    // - Bosses/minibosses: sneak whenever within 4.5m, back straight up if < 2.35m, hold steady in range.
                    // - Normal mobs (Crypt/Golden Ghoul): walk directly to intercept point, no orbiting!
                    const maxApproach = Math.min(this.attackRange - 0.4, isBoss ? 3.25 : 2.85);
                    const coastStop = Math.max(1.8, maxApproach - 0.5);
                    const backOffDist = isBoss ? 2.35 : 1.45;
                    const sneakClose = isBoss && hDist <= 4.5;

                    if (hDist > maxApproach) this._meleeApproaching = true;
                    else if (hDist <= coastStop) this._meleeApproaching = false;

                    if (this._meleeApproaching) {
                        const jumpStep = !sneakClose && shouldJumpDirectStep(px, py, pz, interceptX, interceptZ);
                        this._walk(movTok, interceptX, interceptZ, {
                            sprint: !sneakClose && this.sprintWhileChasing && hDist > 4.4,
                            jump: jumpStep,
                            sneak: sneakClose,
                        });
                    } else if (hDist < backOffDist) {
                        // Back straight up (tiny gentle drift for bosses, NO fast orbiting) while sneaking for bosses/minibosses
                        let bx = -ux;
                        let bz = -uz;
                        if (isBoss) {
                            this._strafeTicks++;
                            if (this._strafeTicks >= 60) {
                                this._strafeTicks = 0;
                                this._strafeDir = -this._strafeDir;
                            }
                            const rx = -uz * this._strafeDir;
                            const rz = ux * this._strafeDir;
                            bx = -ux + rx * 0.15;
                            bz = -uz + rz * 0.15;
                            const bLen = Math.hypot(bx, bz) || 1;
                            bx /= bLen;
                            bz /= bLen;
                        }
                        const stepX = px + bx * 1.4;
                        const stepZ = pz + bz * 1.4;
                        const backWall = !isBlockPassable(Math.floor(px + bx * 0.9), Math.floor(py + 0.5), Math.floor(pz + bz * 0.9));
                        if (!backWall && !hasDropBelowPoint(stepX, py, stepZ, 3)) {
                            this._walk(movTok, stepX, stepZ, {
                                sprint: false,
                                jump: false,
                                sneak: sneakClose,
                            });
                        } else {
                            MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, space: false, sprint: false, shift: sneakClose });
                        }
                    } else {
                        // Cleanly in range: hold steady (sneaking for bosses/minibosses, no circling!)
                        MovementController.setKeys(movTok, { w: false, s: false, a: false, d: false, space: false, sprint: false, shift: sneakClose });
                    }
                }
            }

            if (dist <= this.attackRange && movTok && clearDirectLos && weaponReady) {
                this.setState('ATTACKING');
                const aimErrs = getAimErrors(px, py + 1.62, pz, aimCenter);
                const curTargetId = getEntityId(this._target);

                // Attack-progress watchdog: check BOTH vanilla HP drop AND mc.hurtTime > 0 (Hypixel SkyBlock NPCs keep vanilla HP at 20.0 while taking hits!)
                const curHp = getEntityHealthValue(this._target);
                const tookHit = isEntityHurtFlashing(this._target);
                if (this._attackingTargetId !== curTargetId) {
                    this._attackingTargetId = curTargetId;
                    this._attackingTargetHp = curHp;
                    this._attackingSinceMs = now;
                } else if (tookHit || (curHp >= 0 && this._attackingTargetHp >= 0 && curHp < this._attackingTargetHp - 0.1)) {
                    if (curHp >= 0) this._attackingTargetHp = curHp;
                    this._attackingSinceMs = now;
                } else if (now - this._attackingSinceMs >= 3500) {
                    if (curTargetId >= 0) this._unreachableMobs.set(curTargetId, now + UNREACHABLE_MOB_COOLDOWN_MS);
                    this._meleeAttackActive = false;
                    this._target = null;
                    this._inDirectPursuit = false;
                    this._attackingTargetId = -1;
                    this._attackingSinceMs = 0;
                    this.setState('SCANNING');
                    return;
                }

                if (isRanged) {
                    this._meleeAttackActive = false;
                    if (aimErrs.yawErr <= 12 && aimErrs.pitchErr <= 12) {
                        if (this._aimHoldTargetId === curTargetId) {
                            this._aimHoldTicks++;
                        } else {
                            this._aimHoldTargetId = curTargetId;
                            this._aimHoldTicks = 1;
                        }
                    } else {
                        this._aimHoldTargetId = curTargetId;
                        this._aimHoldTicks = 0;
                    }
                    const curMana = WorldInfo.getCurrentMana();
                    const hasMana = curMana === null || curMana >= 30;
                    if (hasMana && this._aimHoldTicks >= Math.max(MIN_AIM_HOLD_TICKS, this.aimHoldTicks) && now - this._lastAttackMs >= this.attackCooldownMs) {
                        this._lastAttackMs = now;
                        MovementController.rightClick(movTok);
                        if (curTargetId >= 0) this._recentShots.set(curTargetId, now + this.rangedShotCooldownMs);
                        this._aimHoldTargetId = -1;
                        this._aimHoldTicks = 0;
                    }
                } else {
                    // Melee mode: continuous 10-12 CPS left-clicking whenever in range, clear LOS, and really looking at it
                    if (aimErrs.yawErr <= 20 && aimErrs.pitchErr <= 25) {
                        this._meleeAttackActive = true;
                        this._tryMeleeClick(now);
                    } else {
                        this._meleeAttackActive = false;
                    }
                }
            } else {
                this._meleeAttackActive = false;
                this._attackingTargetId = -1;
                this._attackingSinceMs = 0;
                this._aimHoldTargetId = -1;
                this._aimHoldTicks = 0;
                this.setState('PURSUING');
            }
            return;
        }

        // Far target: hand off smoothly to PathfinderService and live-update goals WHILE MOVING as the mob wanders!
        this._inDirectPursuit = false;
        this._meleeAttackActive = false;
        this._patrolling = false;
        this.releaseMovement();
        this.releaseRotation();

        const goalDrifted =
            this._pathGoal === null || Math.hypot(tx - this._pathGoal.x, ty - this._pathGoal.y, tz - this._pathGoal.z) >= 2.2;
        if (this._pathing && this._pfToken && PathfinderService.isActive()) {
            this.setState('PATHING');
            if (goalDrifted && now - this._lastPathMs >= 420) {
                this._pathGoal = { x: tx, y: ty, z: tz };
                this._lastPathMs = now;
                PathfinderService.updateGoals(this._pfToken, this._pathGoal);
            }
            return;
        }
        if (!this._pathing && now - this._lastPathMs < 200) return;

        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 35);
        if (!this._pfToken) return;

        this.setState('PATHING');
        const runId = ++this._pathRunId;
        this._pathing = true;
        this._pathGoal = { x: tx, y: ty, z: tz };
        this._lastPathMs = now;
        const targetEntityId = getEntityId(this._target);
        v6Log(this.name, 'pathToMob id=' + targetEntityId + ' dist=' + dist.toFixed(1) + 'm goal=(' + tx.toFixed(1) + ',' + ty.toFixed(1) + ',' + tz.toFixed(1) + ')');
        const session = this.getSessionToken();
        PathfinderService.findPath(this._pfToken, this._pathGoal, { arrivalRadius: Math.max(2.0, Math.min(6.0, this.attackRange - 0.5)) })
            .then((res) => {
                if (!this.isSessionValid(session) || !res || res.success) return;
                const reason = String(res.reason || '');
                if (reason === 'cancelled' || reason === 'superseded' || reason === 'released') return;
                v6Log(this.name, 'blacklistMob id=' + targetEntityId + ' reason=' + reason);
                // Mob had no valid path: blacklist immediately (even if a tick already started retrying it)
                if (targetEntityId >= 0) {
                    this._unreachableMobs.set(targetEntityId, Date.now() + UNREACHABLE_MOB_COOLDOWN_MS);
                }
                if (getEntityId(this._target) === targetEntityId) {
                    this._target = null;
                    this._pathGoal = null;
                    if (this._pathing && this._pfToken) {
                        PathfinderService.cancel(this._pfToken);
                        this._pathing = false;
                    }
                }
            })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._pathRunId) return;
                this._pathing = false;
                if (this.isSessionValid(session)) this._lastPathMs = 0;
            });
    }

    // Every step of the chase. Stuck on something: one way out, held to the end. The third time in the same place this mob is left alone.
    _walk(movTok, x, z, opts) {
        const now = Date.now();
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const out = snag.held(now);
        if (out) return MovementController.setKeys(movTok, out);
        const yaw = Number(Player.getYaw());
        const rel = ((((-Math.atan2(x - px, z - pz) * 180) / Math.PI - yaw) % 360) + 540) % 360 - 180;
        const side = Math.abs(rel);
        const wanted = { w: side <= 67.5, s: side >= 112.5, a: rel <= -22.5 && rel >= -157.5, d: rel >= 22.5 && rel <= 157.5 };
        snag.note(now, px, pz, wanted);
        if (snag.isStuck(now)) {
            const count = snag.attempt(now, px, pz);
            v6Log(this.name, 'stuck #' + count + ' while chasing at=' + [px, py, pz].map(Math.round));
            snag.hold(now, unstickKeys(count, yaw, px, py, pz), 400);
            const id = getEntityId(this._target);
            if (count >= 3 && id >= 0) {
                this._unreachableMobs.set(id, now + UNREACHABLE_MOB_COOLDOWN_MS);
                this._giveUp = true; // at the next tick: this one still works with the target
            }
            return true;
        }
        const keys = snag.steady(now, wanted);
        return MovementController.setKeys(movTok, Object.assign({}, keys, { space: !!opts.jump, sprint: !!opts.sprint && keys.w, shift: !!opts.sneak }));
    }

    _tryMeleeClick(now) {
        if (!this._meleeAttackActive || Client.isInGui()) return;
        const movTok = this._leases.movement;
        if (!movTok || !isLivingEntityAlive(this._target)) return;
        if (now < this._nextMeleeClickAt) return;
        // Hard AOTE/AOTV guard: never left-click a mob while holding AOTE/AOTV
        if (isAoteSlot(Player.getHeldItemIndex())) {
            this._meleeAttackActive = false;
            return;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const tx = Number(this._target.getX());
        const ty = Number(this._target.getY());
        const tz = Number(this._target.getZ());
        if (Math.hypot(tx - px, ty - py, tz - pz) > this.attackRange + 0.35) return;

        const isBoss = this._isBossEngagement(now);
        const useOptimism = !isBoss && this._targetAllowOptimism === true;
        // For optimistic hit-as-kill (STRICTLY Crypt Ghoul / Golden Ghoul only), verify via zero-alloc ray-AABB test
        // that the crosshair ray actually intersects the target's hitbox before swinging & moving on!
        if (useOptimism) {
            const curYaw = Number(Player.getYaw());
            const curPitch = Number(Player.getPitch());
            if (!willCrosshairHitEntity(px, py + 1.62, pz, curYaw, curPitch, this._target, this.attackRange + 0.2)) {
                return;
            }
        }

        this._lastAttackMs = now;
        const baseCps = Number.isFinite(this.meleeCps) ? this.meleeCps : 6.5;
        // Casual organic click cadence: ±1.5 CPS variance + occasional brief breath so it never looks robotic/spammy
        const cps = Math.max(3.5, Math.min(13, baseCps + (Math.random() * 3.0 - 1.5)));
        const microPause = Math.random() < 0.16 ? 55 + Math.floor(Math.random() * 75) : 0;
        this._nextMeleeClickAt = now + Math.round(1000 / cps) + microPause;
        MovementController.leftClick(movTok);

        // Optimistic 1-shot handoff STRICTLY for Crypt Ghoul & Golden Ghoul (never bosses/minibosses/other mobs)
        if (useOptimism) {
            const hitId = getEntityId(this._target);
            if (hitId >= 0) this._pendingKills.set(hitId, now + 550);
            this._recordKillHotspot(tx, ty, tz);
            this._target = null;
            this._targetIsBossLike = false;
            this._targetAllowOptimism = false;
            this._meleeAttackActive = false;
            this._meleeApproaching = false;
            this._attackingTargetId = -1;
            this._attackingSinceMs = 0;
        }
    }

    _render() {
        if (!isWorldReady()) return;
        // Drive continuous 10-12 CPS melee clicking at frame precision (not quantized to 50ms ticks)
        if (this._meleeAttackActive && this.state === 'ATTACKING') {
            this._tryMeleeClick(Date.now());
        }
        if (this.renderTarget && this._target && !(typeof this._target.isDead === 'function' && this._target.isDead())) {
            const tx = Number(this._target.getX());
            const ty = Number(this._target.getY());
            const tz = Number(this._target.getZ());
            const dist = Math.hypot(tx - Number(Player.getX()), ty - Number(Player.getY()), tz - Number(Player.getZ()));
            EliteVisuals.drawEntityAura(tx, ty, tz, 0.85, 1.9, {
                label: this.state + ' • ' + dist.toFixed(1) + 'm',
            });
        }
        if (this.renderPatrol && this.patrolZones.length > 0) {
            const pal = EliteVisuals.getPalette();
            const loopPts = [];
            for (let i = 0; i < this.patrolZones.length; i++) {
                const z = this.patrolZones[i];
                loopPts.push(new MCVec3(z.x + 0.5, z.y + 0.65, z.z + 0.5));
            }
            if (loopPts.length >= 2) {
                loopPts.push(loopPts[0]);
                Render3D.drawLines(loopPts, pal.halo3D, 5, false);
                Render3D.drawLines(loopPts, pal.wire3D, 2, false);
            }
            if (this._patrolIndex >= 0 && this._patrolIndex < this.patrolZones.length) {
                const cur = this.patrolZones[this._patrolIndex];
                EliteVisuals.drawWaypointBeacon(cur.x, cur.y, cur.z, 'ZONE ' + (this._patrolIndex + 1));
            }
        }
    }
}

export const CombatBot = new CombatBotBase({
    name: 'Combat Bot',
    subcategory: 'Combat',
    description: 'Walks to mobs with the name you give it and attacks them.',
    tooltip: 'Set the name of the mob, the range and the weapon below.',
    theme: '#ef4444',
    defaultFilter: 'Zealot',
    defaultAttackMode: 'Melee',
    defaultAttackRange: 4,
    defaultSearchRadius: 64,
});
