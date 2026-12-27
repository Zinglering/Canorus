// Single-owner priority lease controllers for Rotations, Movement, Hotbar, and Camera/Grab.

import {
    ClientboundPlayerPositionPacket,
    WindowCompat,
    getMinecraft,
    getPlayerPositionData,
    getRawPlayer,
    isWorldReady,
    readVec3,
    setClientAttackKeyDown,
    setClientShiftKeyDown,
    stripFormatting
} from './Compat';
import { createPacketInbox, scheduleMain } from './Concurrency';
import { createKeyPicker, wrapDeg } from '../navigation/HumanSteer';
import { arcDirection, between, turnStyle } from './Humanize';

// Generic priority lease manager shared by all single-owner controllers
export function createLeaseManager(resourceName, onReleaseOrChange) {
    let nextToken = 1;
    let current = null;

    return {
        resourceName,

        acquire(ownerId, priority, onPreempted) {
            const owner = String(ownerId || 'anonymous');
            const prio = Number.isFinite(priority) ? priority : 0;

            if (current && current.owner === owner) {
                current.priority = prio;
                current.onPreempted = typeof onPreempted === 'function' ? onPreempted : current.onPreempted;
                return current.token;
            }

            if (current && prio <= current.priority) {
                return null;
            }

            const previous = current;
            const token = nextToken++;
            current = {
                token,
                owner,
                priority: prio,
                onPreempted: typeof onPreempted === 'function' ? onPreempted : null,
            };

            if (previous) {
                if (typeof onReleaseOrChange === 'function') onReleaseOrChange('preempted', previous, current);
                if (previous.onPreempted) {
                    try {
                        previous.onPreempted(owner);
                    } catch (error) {
                        console.error('[V6 Lease Preempt Error] ' + resourceName + ': ' + error);
                    }
                }
            } else if (typeof onReleaseOrChange === 'function') {
                onReleaseOrChange('acquired', null, current);
            }

            return token;
        },

        isOwner(token) {
            return !!(current && token !== null && token !== undefined && current.token === token);
        },

        getOwner() {
            return current ? current.owner : null;
        },

        getPriority() {
            return current ? current.priority : -Infinity;
        },

        release(token) {
            if (!current || current.token !== token) return false;
            const previous = current;
            current = null;
            if (typeof onReleaseOrChange === 'function') onReleaseOrChange('released', previous, null);
            return true;
        },

        releaseByOwner(ownerId) {
            if (!current || current.owner !== String(ownerId)) return false;
            return this.release(current.token);
        },

        forceReleaseAll(reason) {
            if (!current) return;
            const previous = current;
            current = null;
            if (typeof onReleaseOrChange === 'function') onReleaseOrChange(reason || 'reset', previous, null);
            if (previous.onPreempted) {
                try {
                    previous.onPreempted(reason || 'reset');
                } catch (error) {
                    console.error('[V6 Lease Reset Error] ' + resourceName + ': ' + error);
                }
            }
        },
    };
}

// Angle & GCD math (encapsulated strictly inside RotationController)
export function normalizeAngle(angle) {
    return (((angle % 360) + 540) % 360) - 180;
}

export function clampPitch(pitch) {
    return Math.max(-90, Math.min(90, pitch));
}

export function angleDifference(target, current) {
    return normalizeAngle(target - current);
}

export function calculateMouseGCD() {
    try {
        const mc = getMinecraft();
        const opts = mc ? mc.options : null;
        const sensOpt = opts && typeof opts.sensitivity === 'function' ? opts.sensitivity() : null;
        const sens = sensOpt ? Number(sensOpt.get()) : NaN;
        if (!Number.isFinite(sens)) return 0.15;
        const scaled = sens * 0.6 + 0.2;
        const gcd = scaled * scaled * scaled * 1.2;
        return Number.isFinite(gcd) && gcd > 1e-5 ? gcd : 0.15;
    } catch (error) {
        return 0.15;
    }
}

function applyGCDQuantized(delta, previous, gcd, min, max) {
    if (!Number.isFinite(delta) || !Number.isFinite(gcd) || gcd <= 0) return previous;
    let result = previous + Math.round(delta / gcd) * gcd;
    if (max !== null && max !== undefined && result > max) result -= gcd;
    if (min !== null && min !== undefined && result < min) result += gcd;
    return result;
}

function computeAnglesToPoint(eyePos, target, holdYaw) {
    const dx = target.x - eyePos.x;
    const dy = target.y - eyePos.y;
    const dz = target.z - eyePos.z;
    const horiz = Math.hypot(dx, dz);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return null;
    // Straight above/below, yaw swings wildly with tiny movements; keep the current one.
    const yaw = horiz < 0.2 && Number.isFinite(holdYaw) ? holdYaw : Math.atan2(-dx, dz) * (180 / Math.PI);
    const pitch = clampPitch(Math.atan2(-dy, horiz) * (180 / Math.PI));
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return null;
    return { yaw, pitch };
}

// How far through the current tick we are, 0 to 1. The value renderWorld passes is the length of the frame instead, and
// with that every aim moves once a tick, however many frames are drawn.
function tickProgress() {
    const pt = Number(getMinecraft()?.getDeltaTracker?.()?.getGameTimeDeltaPartialTick?.(true));
    return Number.isFinite(pt) ? Math.max(0, Math.min(1, pt)) : 1.0;
}

function extractEntityAimPoint(entity, partialTick) {
    if (!entity) return null;
    try {
        const mcEntity = typeof entity.toMC === 'function' ? entity.toMC() : entity;
        if (!mcEntity) return null;
        if (typeof mcEntity.isRemoved === 'function' && mcEntity.isRemoved()) return null;
        const pt = Number.isFinite(partialTick) ? Math.max(0, Math.min(1, partialTick)) : 1.0;

        // Compute entity bounding height for chest-level aim
        let height = 1.8;
        const box = mcEntity.getBoundingBox?.();
        if (box) {
            const h = Number(box.maxY) - Number(box.minY);
            if (Number.isFinite(h) && h > 0.1) height = h;
        }
        const yOffset = height * (height >= 2.5 ? 0.52 : 0.65);

        // Prefer frame-interpolated position so high-FPS tracking is silky smooth with zero 20Hz stepping
        if (typeof mcEntity.getPosition === 'function') {
            const pos = readVec3(mcEntity.getPosition(pt));
            if (pos) return { x: pos.x, y: pos.y + yOffset, z: pos.z };
        }
        if (typeof mcEntity.getX === 'function') {
            const curX = Number(mcEntity.getX());
            const curY = Number(mcEntity.getY());
            const curZ = Number(mcEntity.getZ());
            const prevX = Number.isFinite(Number(mcEntity.xo)) ? Number(mcEntity.xo) : curX;
            const prevY = Number.isFinite(Number(mcEntity.yo)) ? Number(mcEntity.yo) : curY;
            const prevZ = Number.isFinite(Number(mcEntity.zo)) ? Number(mcEntity.zo) : curZ;
            return {
                x: prevX + (curX - prevX) * pt,
                y: prevY + (curY - prevY) * pt + yOffset,
                z: prevZ + (curZ - prevZ) * pt,
            };
        }
    } catch (error) {}
    return null;
}

// 1. Single-owner RotationController
const DEFAULT_ROTATION_SPEED = 400; // deg/s
const SWING_RATE = 30; // per second: a turn of 30 degrees takes about a fifth of a second
const SWING_SHORT = 20; // more for a short one, which takes a hand half as long
const SWING_MAX = 60;
const SWING_GAIN = 12000; // degrees a second, gained every second
const DEFAULT_PRECISION = 0.15;
const LOCK_RATE = 14; // how briskly a locked aim turns to a new block: within a few degrees after 0.3 s

export const ROTATION_CURVE_MODES = [
    'Overdamped Smooth',
    'Linear Constant',
    'Ease Out Cubic',
    'Sigmoid S-Curve',
    'Instant Snap',
    'Variable Distance',
];

class RotationControllerImpl {
    constructor() {
        this._request = null;
        this._requestId = 0;
        this._lastFrameMs = 0;
        this._gcdInitialized = false;
        this._lastYaw = 0;
        this._lastPitch = 0;
        this._smoothYaw = 0;
        this._smoothPitch = 0;
        this._yawVel = 0;
        this._pitchVel = 0;
        this._leadYaw = 0;
        this._leadPitch = 0;
        this._swingAt = null;
        this._initialDist = 1;

        this._config = {
            curveMode: 'Variable Distance',
            speedMultiplier: 1.0,
            maxSpeed: 1200,
            responsiveness: 5.5,
            damping: 24.0,
            deadzone: 0.35,
            precision: DEFAULT_PRECISION,
            pitchScale: 0.85,
            gcdQuantize: true,
            maxPitchClamp: 90,
            pauseInGui: true,
            humanize: true,
        };

        this._lease = createLeaseManager('rotation', () => {
            this._clearRequest();
        });

        this._renderTrigger = register('renderWorld', () => this._onRenderFrame()).unregister();

        // Resync GCD state whenever server sends a position/rotation packet
        this._teleportInbox = createPacketInbox(
            ClientboundPlayerPositionPacket,
            (packet) => getPlayerPositionData(packet),
            () => {
                this.resyncFromPlayer();
            }
        );
        this._teleportInbox.start();
    }

    configure(patch) {
        if (!patch || typeof patch !== 'object') return;
        if (typeof patch.curveMode === 'string' && ROTATION_CURVE_MODES.includes(patch.curveMode)) {
            this._config.curveMode = patch.curveMode;
        }
        if (Number.isFinite(patch.speedMultiplier)) {
            this._config.speedMultiplier = Math.max(0.25, Math.min(3.0, Number(patch.speedMultiplier)));
        }
        if (Number.isFinite(patch.maxSpeed)) {
            this._config.maxSpeed = Math.max(60, Math.min(1800, Number(patch.maxSpeed)));
        }
        if (Number.isFinite(patch.responsiveness)) {
            this._config.responsiveness = Math.max(1.5, Math.min(18.0, Number(patch.responsiveness)));
        }
        if (Number.isFinite(patch.damping)) {
            this._config.damping = Math.max(5.0, Math.min(50.0, Number(patch.damping)));
        }
        if (Number.isFinite(patch.deadzone)) {
            this._config.deadzone = Math.max(0, Math.min(5.0, Number(patch.deadzone)));
        }
        if (Number.isFinite(patch.precision)) {
            this._config.precision = Math.max(0.05, Math.min(3.0, Number(patch.precision)));
        }
        if (Number.isFinite(patch.pitchScale)) {
            this._config.pitchScale = Math.max(0.25, Math.min(1.5, Number(patch.pitchScale)));
        }
        if (patch.gcdQuantize !== undefined) this._config.gcdQuantize = !!patch.gcdQuantize;
        if (Number.isFinite(patch.maxPitchClamp)) {
            this._config.maxPitchClamp = Math.max(30, Math.min(90, Number(patch.maxPitchClamp)));
        }
        if (patch.pauseInGui !== undefined) this._config.pauseInGui = !!patch.pauseInGui;
        if (patch.humanize !== undefined) this._config.humanize = !!patch.humanize;
    }

    getConfig() {
        return Object.assign({}, this._config);
    }

    acquire(ownerId, priority, onPreempted) {
        return this._lease.acquire(ownerId, priority, onPreempted);
    }

    release(token) {
        return this._lease.release(token);
    }

    isOwner(token) {
        return this._lease.isOwner(token);
    }

    getOwner() {
        return this._lease.getOwner();
    }

    isActive() {
        return this._request !== null;
    }

    resyncFromPlayer() {
        const player = getRawPlayer();
        if (!player) {
            this._gcdInitialized = false;
            return;
        }
        this._lastYaw = Number(player.getYRot());
        this._lastPitch = clampPitch(Number(player.getXRot()));
        this._smoothYaw = this._lastYaw;
        this._smoothPitch = this._lastPitch;
        this._lock = null;
        this._gcdInitialized = Number.isFinite(this._lastYaw) && Number.isFinite(this._lastPitch);
    }

    stop(token) {
        if (!this._lease.isOwner(token)) return false;
        this._clearRequest();
        return true;
    }

    lookAtAngles(token, yaw, pitch, options) {
        if (!this._lease.isOwner(token)) return false;
        if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return false;
        return this._startRequest(token, { type: 'angles', yaw, pitch: clampPitch(pitch) }, options);
    }

    // Updates an active angle target in-place without resetting angular velocity or frame clock
    updateAngles(token, yaw, pitch, options) {
        if (!this._lease.isOwner(token)) return false;
        if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return false;
        const clamped = clampPitch(pitch);
        if (this._request && this._request.token === token && this._request.target.type === 'angles') {
            this._request.target.yaw = yaw;
            this._request.target.pitch = clamped;
            if (options) {
                if (options.glide !== undefined) this._request.glide = options.glide;
                if (Number.isFinite(options.speed) && options.speed > 0) this._request.speed = this._scaled(options.speed);
                if (Number.isFinite(options.precision) && options.precision > 0) this._request.precision = options.precision;
                if (options.smooth !== undefined) this._request.smooth = options.smooth === true;
                if (Number.isFinite(options.responsiveness) && options.responsiveness > 0) {
                    this._request.responsiveness = options.responsiveness;
                }
                if (Number.isFinite(options.damping) && options.damping > 0) {
                    this._request.damping = options.damping;
                }
                if (Number.isFinite(options.deadzone) && options.deadzone >= 0) {
                    this._request.deadzone = options.deadzone;
                }
            }
            if (!this._renderTrigger.isRegistered()) this._renderTrigger.register();
            return true;
        }
        return this._startRequest(token, { type: 'angles', yaw, pitch: clamped }, options);
    }

    // Directly applies GCD-quantized (yaw, pitch) without spring/bezier lag (for continuous parametric patterns like ellipses)
    applyDirectAngles(token, yaw, pitch) {
        if (!this._lease.isOwner(token)) return false;
        if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return false;
        const player = Player.getPlayer();
        if (!player) return false;

        this._request = null;
        this._yawVel = 0;
        this._pitchVel = 0;

        const curYaw = Number(player.getYRot());
        const curPitch = Number(player.getXRot());
        if (!Number.isFinite(curYaw) || !Number.isFinite(curPitch)) return false;

        const pitchLimit = this._config.maxPitchClamp || 89.5;
        const clampedTargetPitch = Math.max(-pitchLimit, Math.min(pitchLimit, pitch));
        let nextYaw;
        let nextPitch;
        if (this._config.gcdQuantize) {
            const gcd = calculateMouseGCD();
            nextYaw = applyGCDQuantized(angleDifference(yaw, curYaw), curYaw, gcd, null, null);
            nextPitch = applyGCDQuantized(clampedTargetPitch - curPitch, curPitch, gcd, -pitchLimit, pitchLimit);
        } else {
            nextYaw = curYaw + angleDifference(yaw, curYaw);
            nextPitch = clampedTargetPitch;
        }
        if (Number.isFinite(nextYaw) && Number.isFinite(nextPitch)) {
            this._lastYaw = nextYaw;
            this._lastPitch = nextPitch;
            player.setYRot(nextYaw);
            player.setXRot(nextPitch);
        }
        return true;
    }

    lookAtVector(token, point, options) {
        if (!this._lease.isOwner(token)) return false;
        const vec = readVec3(point);
        if (!vec) return false;
        return this._startRequest(token, { type: 'vector', point: vec }, options);
    }

    // Updates an active vector target in-place without resetting angular velocity or frame clock
    updateVector(token, point, options) {
        if (!this._lease.isOwner(token)) return false;
        const vec = readVec3(point);
        if (!vec) return false;
        if (this._request && this._request.token === token && this._request.target.type === 'vector') {
            this._request.target.point = vec;
            if (options) {
                if (options.locked !== undefined) this._request.locked = options.locked === true;
                if (options.glide !== undefined) this._request.glide = options.glide;
                if (Number.isFinite(options.speed) && options.speed > 0) this._request.speed = this._scaled(options.speed);
                if (Number.isFinite(options.precision) && options.precision > 0) this._request.precision = options.precision;
                if (options.smooth !== undefined) this._request.smooth = options.smooth === true;
                if (Number.isFinite(options.responsiveness) && options.responsiveness > 0) {
                    this._request.responsiveness = options.responsiveness;
                }
                if (Number.isFinite(options.damping) && options.damping > 0) {
                    this._request.damping = options.damping;
                }
                if (Number.isFinite(options.deadzone) && options.deadzone >= 0) {
                    this._request.deadzone = options.deadzone;
                }
            }
            if (!this._renderTrigger.isRegistered()) this._renderTrigger.register();
            return true;
        }
        return this._startRequest(token, { type: 'vector', point: vec }, options);
    }

    trackEntity(token, entity, options) {
        if (!this._lease.isOwner(token)) return false;
        if (!extractEntityAimPoint(entity, 1.0)) return false;
        return this._startRequest(token, { type: 'entity', entity }, options);
    }

    // Updates an active entity tracker in-place without resetting angular momentum or sub-GCD accumulator
    updateEntity(token, entity, options) {
        if (!this._lease.isOwner(token)) return false;
        if (!extractEntityAimPoint(entity, 1.0)) return false;
        if (this._request && this._request.token === token && this._request.target.type === 'entity') {
            this._request.target.entity = entity;
            if (options) {
                if (Number.isFinite(options.speed) && options.speed > 0) this._request.speed = this._scaled(options.speed);
                if (Number.isFinite(options.precision) && options.precision > 0) this._request.precision = options.precision;
                if (options.smooth !== undefined) this._request.smooth = options.smooth === true;
                if (Number.isFinite(options.responsiveness) && options.responsiveness > 0) {
                    this._request.responsiveness = options.responsiveness;
                }
                if (Number.isFinite(options.damping) && options.damping > 0) {
                    this._request.damping = options.damping;
                }
                if (Number.isFinite(options.deadzone) && options.deadzone >= 0) {
                    this._request.deadzone = options.deadzone;
                }
            }
            if (!this._renderTrigger.isRegistered()) this._renderTrigger.register();
            return true;
        }
        return this._startRequest(token, { type: 'entity', entity }, options);
    }

    // The speed a caller asks for, times the user's Speed Multiplier. Callers pass theirs without it.
    _scaled(speed) {
        return Math.min(this._config.maxSpeed, speed * this._config.speedMultiplier);
    }

    _startRequest(token, target, options) {
        const opts = options || {};
        const cfg = this._config;
        const baseSpeed = Number.isFinite(opts.speed) && opts.speed > 0 ? opts.speed : DEFAULT_ROTATION_SPEED;
        // Still turning, or let go of a moment ago by whoever aimed before: go on at that speed, a hand does not stop between two targets.
        const moving = !!this._request || Date.now() - this._clearedAt < 200;
        this._requestId++;
        this._request = {
            id: this._requestId,
            token,
            target,
            speed: this._scaled(baseSpeed),
            precision: Number.isFinite(opts.precision) && opts.precision > 0 ? Math.max(opts.precision, cfg.precision * 0.5) : cfg.precision,
            instant: opts.instant === true || cfg.curveMode === 'Instant Snap',
            continuous: opts.continuous === true || target.type === 'entity',
            smooth: opts.smooth !== undefined ? opts.smooth === true : cfg.curveMode !== 'Linear Constant',
            locked: opts.locked === true && target.type === 'vector',
            glide: opts.glide > 0 ? opts.glide : 0, // follows softly at this rate per second, whatever curve is set
            curveMode: typeof opts.curveMode === 'string' && ROTATION_CURVE_MODES.includes(opts.curveMode) ? opts.curveMode : cfg.curveMode,
            responsiveness: Number.isFinite(opts.responsiveness) && opts.responsiveness > 0 ? opts.responsiveness : cfg.responsiveness,
            damping: Number.isFinite(opts.damping) && opts.damping > 0 ? opts.damping : cfg.damping,
            deadzone: Number.isFinite(opts.deadzone) && opts.deadzone >= 0 ? Number(opts.deadzone) : cfg.deadzone,
            onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : null,
            completedFired: false,
            startedAt: Date.now(),
            started: false,
        };
        Object.assign(this._request, turnStyle(cfg.humanize && !this._request.instant, this._request.speed));
        // The other curves have no speed to go on with.
        this._request.started = moving && (this._request.locked || this._request.glide > 0 || (!this._request.instant && ['Overdamped Smooth', 'Variable Distance'].includes(this._request.curveMode)));
        if (!this._request.started) {
            this._yawVel = 0;
            this._pitchVel = 0;
        }
        this._initialDist = 0;
        this._lock = null;
        this._lastFrameMs = Date.now();
        this.resyncFromPlayer();
        if (!this._renderTrigger.isRegistered()) this._renderTrigger.register();
        return true;
    }

    _clearRequest() {
        if (this._request) {
            this._clearedAt = Date.now();
            this._clearedLocked = this._request.locked;
        }
        this._request = null;
        this._lock = null;
        this._initialDist = 0;
        if (!this._fading() && this._renderTrigger.isRegistered()) this._renderTrigger.unregister();
    }

    // A locked aim let go in the middle of a turn: the view runs out in a moment instead of stopping dead, and the next aim
    // goes on from there.
    _fading() {
        return !!this._clearedLocked && Date.now() - this._clearedAt < 150;
    }

    _fadeOut() {
        const now = Date.now();
        const dt = Math.min(0.05, (now - this._lastFrameMs) / 1000);
        this._lastFrameMs = now;
        this.resyncFromPlayer();
        if (!this._gcdInitialized || !isWorldReady() || Client.isInGui()) return;
        this._smoothYaw += this._yawVel * dt;
        this._smoothPitch = clampPitch(this._smoothPitch + this._pitchVel * dt);
        this._yawVel *= Math.exp(-15 * dt);
        this._pitchVel *= Math.exp(-15 * dt);
        this._applyQuantized(getRawPlayer(), this._smoothYaw, this._smoothPitch);
    }

    _resolveTargetAngles(req, player) {
        if (req.target.type === 'angles') {
            return { yaw: req.target.yaw, pitch: req.target.pitch };
        }
        const pt = tickProgress();
        let eye = null;
        try {
            if (typeof player.getEyePosition === 'function') {
                eye = readVec3(player.getEyePosition(pt)) || readVec3(player.getEyePosition());
            }
        } catch (error) {
            eye = readVec3(player.getEyePosition?.());
        }
        if (!eye) return null;
        this._eye = eye;

        if (req.target.type === 'vector') {
            return computeAnglesToPoint(eye, req.target.point, this._smoothYaw);
        }
        if (req.target.type === 'entity') {
            const aim = extractEntityAimPoint(req.target.entity, pt);
            if (!aim) return null;
            return computeAnglesToPoint(eye, aim, this._smoothYaw);
        }
        return null;
    }

    _applyQuantized(player, desiredYaw, desiredPitch) {
        if (!this._gcdInitialized) this.resyncFromPlayer();
        if (!this._gcdInitialized) return false;

        const pitchLimit = this._config.maxPitchClamp || 90;
        const clampedTargetPitch = Math.max(-pitchLimit, Math.min(pitchLimit, clampPitch(desiredPitch)));
        let nextYaw;
        let nextPitch;

        if (this._config.gcdQuantize) {
            const gcd = calculateMouseGCD();
            nextYaw = applyGCDQuantized(angleDifference(desiredYaw, this._lastYaw), this._lastYaw, gcd, null, null);
            nextPitch = applyGCDQuantized(clampedTargetPitch - this._lastPitch, this._lastPitch, gcd, -pitchLimit, pitchLimit);
        } else {
            nextYaw = this._lastYaw + angleDifference(desiredYaw, this._lastYaw);
            nextPitch = clampedTargetPitch;
        }
        if (!Number.isFinite(nextYaw) || !Number.isFinite(nextPitch)) return false;

        if (nextYaw !== this._lastYaw || nextPitch !== this._lastPitch) {
            this._lastYaw = nextYaw;
            this._lastPitch = nextPitch;
            player.setYRot(nextYaw);
            player.setXRot(nextPitch);
        }
        return true;
    }

    // Locked: once on a block the view turns exactly along with our own movement, so it never trails behind it in a jump.
    // Towards a new block it keeps the speed it had and a critically damped spring closes the gap: no snap, no overshoot.
    // `passed` is the real time since the last frame, `dt` the same but at most 0.05 s.
    _followLocked(req, player, target, dt, passed) {
        const at = req.target.point;
        const height = Number(player.getEyeHeight?.()) || 0;
        const last = this._lock && this._lock.height === height ? this._lock : null; // sneaking moves the eyes at once
        let same = last && last.x === at.x && last.y === at.y && last.z === at.z;
        let before = last ? (same ? last : computeAnglesToPoint(last.eye, at, this._smoothYaw)) : null;
        // Teleported, or right under the block: no movement of ours, so ease into it like into a new one.
        if (before && Math.hypot(angleDifference(target.yaw, before.yaw), target.pitch - before.pitch) > 1 + 1200 * dt) {
            same = false;
            before = null;
        }
        // How fast the block itself moves across the view, because we move.
        const slideYaw = before ? angleDifference(target.yaw, before.yaw) / passed : 0;
        const slidePitch = before ? (target.pitch - before.pitch) / passed : 0;
        const spring = same
            ? last.spring
            : {
                  yaw: angleDifference(this._smoothYaw, before ? before.yaw : target.yaw),
                  pitch: this._smoothPitch - (before ? before.pitch : target.pitch),
                  yawVel: this._yawVel - slideYaw,
                  pitchVel: this._pitchVel - slidePitch,
                  rate: 0,
              };
        // The spring is at its fastest at rate / e of the turn, so a wide turn gets a softer one to stay within the speed,
        // what our own movement already takes of it included.
        const left = Math.max(req.speed * 0.4, req.speed - Math.hypot(slideYaw, slidePitch));
        if (!same) spring.rate = Math.min(LOCK_RATE * between(0.85, 1.15), (left * Math.E) / Math.max(1, Math.hypot(spring.yaw, spring.pitch)));
        const fade = Math.exp(-spring.rate * dt);
        const yawPush = spring.yawVel + spring.rate * spring.yaw;
        const pitchPush = spring.pitchVel + spring.rate * spring.pitch;
        spring.yaw = (spring.yaw + yawPush * dt) * fade;
        spring.pitch = (spring.pitch + pitchPush * dt) * fade;
        spring.yawVel = (spring.yawVel - spring.rate * yawPush * dt) * fade;
        spring.pitchVel = (spring.pitchVel - spring.rate * pitchPush * dt) * fade;

        this._smoothYaw += angleDifference(target.yaw + spring.yaw, this._smoothYaw);
        this._smoothPitch = clampPitch(target.pitch + spring.pitch);
        this._yawVel = slideYaw + spring.yawVel;
        this._pitchVel = slidePitch + spring.pitchVel;
        this._lock = { x: at.x, y: at.y, z: at.z, height, eye: this._eye, yaw: target.yaw, pitch: target.pitch, spring };
        this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
    }

    _fireComplete(req) {
        const callback = req.onComplete;
        const shouldFire = !!(callback && (!req.continuous || !req.completedFired));
        const reqId = req.id;
        const reqToken = req.token;
        if (!req.continuous) {
            this._clearRequest();
        } else {
            req.completedFired = true;
        }
        if (shouldFire) {
            scheduleMain(() => {
                if (!this._lease.isOwner(reqToken)) return;
                if (this._request && this._request.id !== reqId) return;
                callback();
            }, 0);
        }
    }

    // One swing of the hand: starts gently, is fastest early on, slows down into the target. A critically damped spring, so a wide turn is faster than
    // a small one and hardly takes longer. Sideways and up run at slightly different rates each time, which bends the way there.
    _swing(req, player, yaw, pitch, dyaw, dpitch, dist, dtSec) {
        const tolerance = req.glide ? Math.max(req.precision, 0.5) : Math.max(req.precision, req.deadzone || 0);
        if (dist <= tolerance && Math.hypot(this._yawVel, this._pitchVel) < 4) {
            this._yawVel = this._pitchVel = 0;
            this._fireComplete(req);
            return;
        }
        // A block or a mob that moves across the view: go along with it, or we trail behind it for as long as it moves.
        const last = this._swingAt;
        this._swingAt = { id: req.id, yaw, pitch };
        const slideYaw = last ? angleDifference(yaw, last.yaw) / dtSec : 0;
        const slidePitch = last ? (pitch - last.pitch) / dtSec : 0;
        const follows = req.continuous && !req.glide && req.target.type !== 'angles' && !!last && last.id === req.id && Math.hypot(slideYaw, slidePitch) < 400;
        const blend = 1 - Math.exp(-15 * dtSec);
        this._leadYaw = follows ? this._leadYaw + (slideYaw - this._leadYaw) * blend : 0;
        this._leadPitch = follows ? this._leadPitch + (slidePitch - this._leadPitch) * blend : 0;
        if (dist <= tolerance) this._initialDist = 0; // there: the next turn starts afresh
        const base = req.glide || SWING_RATE + SWING_SHORT * Math.exp(-this._initialDist / 20);
        const rate = Math.min(SWING_MAX, base * req.pace * Math.pow(req.speed / DEFAULT_ROTATION_SPEED, 0.75));
        const top = Math.min(this._config.maxSpeed, req.speed * (req.glide ? 1.6 : 2.2)) * dtSec;
        const spring = (gap, vel, r) => {
            const push = r * gap - vel;
            const fade = Math.exp(-r * dtSec);
            const step = gap - (gap + push * dtSec) * fade;
            const next = (vel + r * push * dtSec) * fade;
            const way = Math.sign(gap);
            // A hand needs a moment to get up to speed.
            const fastest = Math.max(0, vel * way) + SWING_GAIN * req.pace * dtSec;
            if (next * way > fastest) return { step: way * Math.min(top, Math.abs(step), fastest * dtSec), vel: way * Math.min(fastest, top / dtSec) };
            const most = Math.max(-top, Math.min(top, step));
            return { step: most, vel: most === step ? next : most / dtSec };
        };
        const y = spring(dyaw - this._leadYaw * dtSec, this._yawVel - this._leadYaw, rate * (1 + req.skew));
        const p = spring(dpitch - this._leadPitch * dtSec, this._pitchVel - this._leadPitch, rate * (1 - req.skew) * Math.sqrt(this._config.pitchScale));
        this._yawVel = y.vel + this._leadYaw;
        this._pitchVel = p.vel + this._leadPitch;
        this._smoothYaw += y.step + this._leadYaw * dtSec;
        this._smoothPitch = clampPitch(this._smoothPitch + p.step + this._leadPitch * dtSec);
        this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
        // Whoever clicks when it is done must not click while the view still flies past.
        if (dist <= tolerance && (req.continuous || Math.hypot(this._yawVel, this._pitchVel) < rate * tolerance * 1.5)) this._fireComplete(req);
    }

    _onRenderFrame() {
        const req = this._request;
        if (!req) {
            if (this._fading()) this._fadeOut();
            else this._clearRequest();
            return;
        }
        if (!isWorldReady() || (this._config.pauseInGui && Client.isInGui())) {
            this._lastFrameMs = Date.now();
            this._lock = null;
            this._yawVel = this._pitchVel = 0; // a menu is open: afterwards from a standstill
            return;
        }

        const player = getRawPlayer();
        if (!player) {
            this._clearRequest();
            return;
        }

        const targetAngles = this._resolveTargetAngles(req, player);
        if (!targetAngles) {
            this._clearRequest();
            return;
        }

        const now = Date.now();
        const passed = Math.max(0.001, (now - (this._lastFrameMs || now)) / 1000);
        const dtSec = Math.min(0.05, passed);
        this._lastFrameMs = now;

        if (!this._gcdInitialized || !Number.isFinite(this._smoothYaw) || !Number.isFinite(this._smoothPitch) || !Number.isFinite(this._yawVel) || !Number.isFinite(this._pitchVel)) {
            this._yawVel = 0;
            this._pitchVel = 0;
            this.resyncFromPlayer();
        } else {
            // If camera was moved externally (e.g. server teleport or V5 handoff), resync accumulator immediately
            const liveYaw = typeof player.getYRot === 'function' ? Number(player.getYRot()) : Number(Player.getYaw());
            const livePitch = typeof player.getXRot === 'function' ? Number(player.getXRot()) : Number(Player.getPitch());
            if (Math.abs(angleDifference(liveYaw, this._smoothYaw)) > 12 || Math.abs(livePitch - this._smoothPitch) > 12) {
                this.resyncFromPlayer();
            }
        }
        if (!this._gcdInitialized) return;
        if (req.locked) {
            this._followLocked(req, player, targetAngles, dtSec, passed);
            return;
        }
        const pitchLimit = this._config.maxPitchClamp || 90;
        const clampedTargetPitch = Math.max(-pitchLimit, Math.min(pitchLimit, clampPitch(targetAngles.pitch)));
        // Drive smooth integrator from continuous sub-GCD accumulator (_smoothYaw/_smoothPitch) so high-FPS frames never stall!
        const dyaw = angleDifference(targetAngles.yaw, this._smoothYaw);
        const dpitch = clampedTargetPitch - this._smoothPitch;
        const dist = Math.hypot(dyaw, dpitch);
        if (this._initialDist <= 0 || dist > this._initialDist) this._initialDist = Math.max(1, dist);

        // brief reaction before a big flick; small corrections start at once
        if (!req.started) {
            if (!req.glide && dist > 15 && now - req.startedAt < req.reactMs) return;
            req.started = true;
        }

        const curve = req.curveMode || this._config.curveMode;
        if (req.glide || (curve === 'Variable Distance' && !req.instant)) {
            this._swing(req, player, targetAngles.yaw, clampedTargetPitch, dyaw, dpitch, dist, dtSec);
            return;
        }
        const effSpeed = Math.min(this._config.maxSpeed, req.speed * req.pace);
        const pitchScale = this._config.pitchScale || 0.88;
        const dz = req.deadzone || 0;

        if (req.instant || curve === 'Instant Snap' || (curve === 'Linear Constant' && dist <= req.precision)) {
            this._smoothYaw = targetAngles.yaw;
            this._smoothPitch = clampedTargetPitch;
            this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
            this._fireComplete(req);
            return;
        }

        if (curve === 'Linear Constant') {
            if (dist <= Math.max(req.precision, dz)) {
                this._smoothYaw = targetAngles.yaw;
                this._smoothPitch = clampedTargetPitch;
                this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
                this._fireComplete(req);
                return;
            }
            const maxYawStep = effSpeed * dtSec;
            const maxPitchStep = effSpeed * pitchScale * dtSec;
            const ratio = Math.min(1, maxYawStep / Math.max(1e-4, dist));
            this._smoothYaw += dyaw * ratio;
            const rawPitchDelta = dpitch * ratio;
            const clampedPitchDelta = Math.max(-maxPitchStep, Math.min(maxPitchStep, rawPitchDelta));
            this._smoothPitch = clampPitch(this._smoothPitch + clampedPitchDelta);
            this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
            return;
        }

        if (curve === 'Ease Out Cubic' || curve === 'Sigmoid S-Curve') {
            const effDyaw = Math.abs(dyaw) <= dz ? 0 : dyaw - Math.sign(dyaw) * dz;
            const effDpitch = Math.abs(dpitch) <= dz ? 0 : dpitch - Math.sign(dpitch) * dz;
            const progress = Math.max(0, Math.min(1, 1 - dist / Math.max(1, this._initialDist)));
            let gain = 1.0;
            if (curve === 'Ease Out Cubic') {
                const rem = 1 - progress;
                gain = Math.max(0.18, 0.25 + 0.95 * rem * rem);
            } else {
                const bell = 4 * progress * (1 - progress);
                gain = Math.max(0.22, 0.25 + 0.95 * bell);
            }
            const stepSpeed = effSpeed * gain;
            const yawStep = Math.sign(effDyaw) * Math.min(Math.abs(effDyaw), stepSpeed * dtSec);
            const pitchStep = Math.sign(effDpitch) * Math.min(Math.abs(effDpitch), stepSpeed * pitchScale * dtSec);
            if (yawStep !== 0 || pitchStep !== 0) {
                this._smoothYaw += yawStep;
                this._smoothPitch = clampPitch(this._smoothPitch + pitchStep);
                this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
            }
            const tol = Math.max(req.precision, dz);
            if (dist <= tol || (Math.abs(dyaw) <= tol && Math.abs(dpitch) <= tol)) {
                this._fireComplete(req);
            }
            return;
        }

        // Default: 'Overdamped Smooth' — consistent velocity across short & long angles (no slow crawl close-up, no violent whip far away)
        const effDyaw = Math.abs(dyaw) <= dz ? 0 : dyaw - Math.sign(dyaw) * dz;
        const effDpitch = Math.abs(dpitch) <= dz ? 0 : dpitch - Math.sign(dpitch) * dz;
        const effDist = Math.hypot(effDyaw, effDpitch);

        // Sublinear speed profile: maintains crisp ~55-75% speed on small 5-20 deg hops and caps cleanly on far turns
        const respScale = Math.max(0.65, Math.min(1.5, (req.responsiveness || 8.0) / 8.0));
        const angleFactor = effDist <= 0.001 ? 0 : Math.min(1.0, 0.45 + 0.55 * Math.sqrt(Math.min(effDist, 45) / 45));
        // Gentle cap on very large (>70 deg) sweeps so far blocks don't snap violently faster than nearby blocks
        const farDamp = effDist > 60 ? Math.max(0.72, 1.0 - ((effDist - 60) / 180) * 0.28) : 1.0;
        const targetSpeed = Math.min(effSpeed, effSpeed * angleFactor * farDamp * respScale);

        const { x: ux, y: uy } = arcDirection(effDyaw, effDpitch, effDist, req.arc);
        const desiredYawVel = ux * targetSpeed;
        const desiredPitchVel = uy * targetSpeed * pitchScale;

        const velAlpha = 1 - Math.exp(-Math.max(12, req.damping || 20) * dtSec);
        this._yawVel += (desiredYawVel - this._yawVel) * velAlpha;
        this._pitchVel += (desiredPitchVel - this._pitchVel) * velAlpha;

        // Clamp step to never cross past the target (0% overshoot)
        let yawDelta = this._yawVel * dtSec;
        let pitchDelta = this._pitchVel * dtSec;
        if (effDyaw === 0) {
            yawDelta = 0;
            this._yawVel *= Math.exp(-req.damping * dtSec);
        } else if (Math.sign(yawDelta) === Math.sign(effDyaw) && Math.abs(yawDelta) > Math.abs(effDyaw)) {
            yawDelta = effDyaw;
            this._yawVel = 0;
        }
        if (effDpitch === 0) {
            pitchDelta = 0;
            this._pitchVel *= Math.exp(-req.damping * dtSec);
        } else if (Math.sign(pitchDelta) === Math.sign(effDpitch) && Math.abs(pitchDelta) > Math.abs(effDpitch)) {
            pitchDelta = effDpitch;
            this._pitchVel = 0;
        }

        if (yawDelta !== 0 || pitchDelta !== 0) {
            this._smoothYaw += yawDelta;
            this._smoothPitch = clampPitch(this._smoothPitch + pitchDelta);
            this._applyQuantized(player, this._smoothYaw, this._smoothPitch);
        }

        const tol = Math.max(req.precision, dz);
        if (dist <= tol || (Math.abs(dyaw) <= tol && Math.abs(dpitch) <= tol)) {
            if (!req.continuous) {
                this._yawVel = 0;
                this._pitchVel = 0;
            }
            this._fireComplete(req);
        }
    }

    _handleWorldUnload() {
        this._gcdInitialized = false;
        this._clearRequest();
        this._lease.forceReleaseAll('worldUnload');
    }

    _handleGameUnload() {
        this._teleportInbox.stop();
        this._handleWorldUnload();
    }
}

export const RotationController = new RotationControllerImpl();

// 2. Single-owner MovementController (fail-closed on GUI open and worldUnload)
const MOVEMENT_KEYS = ['w', 'a', 's', 'd', 'space', 'shift', 'sprint', 'leftclick', 'rightclick'];

class MovementControllerImpl {
    constructor() {
        this._heldKeys = {};
        this._lastLeftClickMs = 0;
        this._lastRightClickMs = 0;
        this._airKeys = createKeyPicker();
        this._lease = createLeaseManager('movement', () => {
            this._releaseAllKeys();
        });

        this._guardTrigger = register('tick', () => {
            if (!this._lease.getOwner()) return;
            if (!isWorldReady() || (Client.isInGui() && !Client.isInChat())) {
                this._releaseAllKeys();
            }
        }).unregister();
    }

    _syncGuard() {
        const hasOwner = this._lease.getOwner() !== null;
        if (hasOwner && !this._guardTrigger.isRegistered()) this._guardTrigger.register();
        else if (!hasOwner && this._guardTrigger.isRegistered()) this._guardTrigger.unregister();
    }

    acquire(ownerId, priority, onPreempted) {
        const token = this._lease.acquire(ownerId, priority, onPreempted);
        this._syncGuard();
        return token;
    }

    release(token) {
        const released = this._lease.release(token);
        this._syncGuard();
        return released;
    }

    isOwner(token) {
        return this._lease.isOwner(token);
    }

    getOwner() {
        return this._lease.getOwner();
    }

    _applyKeyState(key, pressed) {
        const was = !!this._heldKeys[key];
        this._heldKeys[key] = pressed;
        if (key === 'leftclick') {
            // Keep Minecraft's real options.keyAttack held continuously like physical M1,
            // and only fire Client.setKey on actual press/release edges (never 20Hz re-press spam!)
            setClientAttackKeyDown(pressed);
            if (pressed !== was) {
                Client.setKey('leftclick', pressed);
            }
            return;
        }
        if (key === 'shift') {
            setClientShiftKeyDown(pressed);
            // Re-assert Client.setKey('shift', true) if Minecraft's input poll cleared sneaking
            if (pressed !== was || (pressed && !Player.isSneaking())) {
                Client.setKey('shift', pressed);
            }
            return;
        }
        if (pressed !== was) {
            Client.setKey(key, pressed);
        }
    }

    _releaseAllKeys() {
        for (let i = 0; i < MOVEMENT_KEYS.length; i++) {
            const key = MOVEMENT_KEYS[i];
            if (this._heldKeys[key]) {
                try {
                    if (key === 'leftclick') setClientAttackKeyDown(false);
                    if (key === 'shift') setClientShiftKeyDown(false);
                    Client.setKey(key, false);
                } catch (error) {}
                this._heldKeys[key] = false;
            }
        }
        try {
            setClientAttackKeyDown(false);
            setClientShiftKeyDown(false);
            Client.stopMovement();
        } catch (error) {}
    }

    stop(token) {
        if (!this._lease.isOwner(token)) return false;
        this._releaseAllKeys();
        return true;
    }

    setKey(token, key, down) {
        if (!this._lease.isOwner(token)) return false;
        if (!isWorldReady() || (Client.isInGui() && !Client.isInChat())) {
            this._releaseAllKeys();
            return false;
        }
        this._applyKeyState(key, !!down);
        return true;
    }

    setKeys(token, keyMap) {
        if (!this._lease.isOwner(token)) return false;
        if (!isWorldReady() || (Client.isInGui() && !Client.isInChat())) {
            this._releaseAllKeys();
            return false;
        }
        const map = keyMap || {};
        for (let i = 0; i < MOVEMENT_KEYS.length; i++) {
            const key = MOVEMENT_KEYS[i];
            if (Object.prototype.hasOwnProperty.call(map, key)) {
                this._applyKeyState(key, !!map[key]);
            }
        }
        return true;
    }

    setWalkTowards(token, targetX, targetZ, options) {
        if (!this._lease.isOwner(token)) return false;
        if (!isWorldReady() || (Client.isInGui() && !Client.isInChat())) {
            this._releaseAllKeys();
            return false;
        }

        const opts = options || {};
        const dx = targetX - Number(Player.getX());
        const dz = targetZ - Number(Player.getZ());
        const relYaw = normalizeAngle(-(Math.atan2(dx, dz) * (180 / Math.PI)) - Number(Player.getYaw()));

        const w = relYaw >= -67.5 && relYaw <= 67.5;
        const s = relYaw <= -112.5 || relYaw >= 112.5;
        const a = relYaw <= -22.5 && relYaw >= -157.5;
        const d = relYaw >= 22.5 && relYaw <= 157.5;

        const keyState = { w, a, s, d };
        if (opts.jump !== undefined) keyState.space = !!opts.jump;
        if (opts.sprint !== undefined) keyState.sprint = !!opts.sprint;
        if (opts.sneak !== undefined) keyState.shift = !!opts.sneak;
        return this.setKeys(token, keyState);
    }

    // Under Jump Boost the momentum carries far past a step, so steer by where the drift will end (call every airborne tick).
    // Small misses are left alone, and once it steers it goes on until the landing fits: that is a held key, not a row of taps.
    setAirSteer(token, targetX, targetZ) {
        const x = Number(Player.getX());
        const z = Number(Player.getZ());
        const now = Date.now();
        const last = this._airLast && now - this._airLast.t < 150 ? this._airLast : null;
        const ex = targetX - x - (last ? (x - last.x) * 6 : 0);
        const ez = targetZ - z - (last ? (z - last.z) * 6 : 0);
        const miss = Math.hypot(ex, ez);
        const steering = miss > (last && last.steering ? 0.2 : 0.45);
        this._airLast = { x, z, t: now, steering };
        const keys = steering ? this._airKeys.pick(now, wrapDeg(-Math.atan2(ex, ez) * (180 / Math.PI) - Number(Player.getYaw())), false) : { w: false, a: false, s: false, d: false };
        return this.setKeys(token, Object.assign({ space: false, sprint: false, shift: false }, keys));
    }

    leftClick(token) {
        if (token !== undefined ? !this._lease.isOwner(token) : this._lease.getOwner() !== null) return false;
        if (!isWorldReady() || Client.isInGui()) return false;
        this._lastLeftClickMs = Date.now();
        Client.leftClick();
        return true;
    }

    rightClick(token) {
        if (token !== undefined ? !this._lease.isOwner(token) : this._lease.getOwner() !== null) return false;
        if (!isWorldReady() || Client.isInGui()) return false;
        this._lastRightClickMs = Date.now();
        Client.rightClick();
        return true;
    }

    getInputSnapshot() {
        const now = Date.now();
        return {
            w: !!this._heldKeys.w,
            a: !!this._heldKeys.a,
            s: !!this._heldKeys.s,
            d: !!this._heldKeys.d,
            space: !!this._heldKeys.space,
            shift: !!this._heldKeys.shift,
            sprint: !!this._heldKeys.sprint,
            leftclick: !!this._heldKeys.leftclick || now - this._lastLeftClickMs < 180,
            rightclick: !!this._heldKeys.rightclick || now - this._lastRightClickMs < 180,
        };
    }

    _handleWorldUnload() {
        this._releaseAllKeys();
        this._lease.forceReleaseAll('worldUnload');
        this._syncGuard();
    }

    _handleGameUnload() {
        this._handleWorldUnload();
    }
}

export const MovementController = new MovementControllerImpl();

// 3. Single-owner HotbarController with synchronous slot switch + confirmed verification
class HotbarControllerImpl {
    constructor() {
        this._originalSlot = null;
        this._pending = null;
        this._lease = createLeaseManager('hotbar', (event) => {
            this._cancelPending(false);
            if (event === 'acquired') {
                const idx = Player.getHeldItemIndex();
                this._originalSlot = Number.isFinite(idx) && idx >= 0 && idx <= 8 ? idx : null;
            } else if (event === 'released' || event === 'reset' || event === 'worldUnload') {
                this._originalSlot = null;
            }
        });

        this._tickTrigger = register('tick', () => this._onTick()).unregister();
    }

    acquire(ownerId, priority, onPreempted) {
        return this._lease.acquire(ownerId, priority, onPreempted);
    }

    release(token, restoreOriginal) {
        if (!this._lease.isOwner(token)) return false;
        const orig = this._originalSlot;
        this._cancelPending(false);
        if (restoreOriginal === true && orig !== null && isWorldReady()) {
            try {
                if (Player.getHeldItemIndex() !== orig) Player.setHeldItemIndex(orig);
            } catch (error) {}
        }
        return this._lease.release(token);
    }

    isOwner(token) {
        return this._lease.isOwner(token);
    }

    getOwner() {
        return this._lease.getOwner();
    }

    findHotbarSlot(name, exact) {
        const inv = Player.getInventory();
        if (!inv) return -1;
        const needle = String(name || '').toLowerCase();
        if (!needle) return -1;
        const limit = Math.min(Number(inv.getSize?.() || 0), 9);
        for (let slot = 0; slot < limit; slot++) {
            const stack = inv.getStackInSlot(slot);
            if (!stack) continue;
            const display = stripFormatting(stack.getName?.() ?? '').toLowerCase();
            if (!display) continue;
            if (exact === true ? display === needle : display.includes(needle)) return slot;
        }
        return -1;
    }

    selectSlot(token, slot, onConfirmed, timeoutTicks) {
        if (!this._lease.isOwner(token)) return false;
        if (!isWorldReady() || !Number.isFinite(slot) || slot < 0 || slot > 8) {
            if (typeof onConfirmed === 'function') onConfirmed(false);
            return false;
        }

        const targetSlot = Math.floor(slot);
        this._cancelPending(false);

        if (Player.getHeldItemIndex() === targetSlot) {
            if (typeof onConfirmed === 'function') onConfirmed(true);
            return true;
        }

        Player.setHeldItemIndex(targetSlot);
        if (Player.getHeldItemIndex() === targetSlot) {
            if (typeof onConfirmed === 'function') onConfirmed(true);
            return true;
        }

        const maxTicks = Number.isFinite(timeoutTicks) && timeoutTicks > 0 ? Math.floor(timeoutTicks) : 10;
        this._pending = {
            token,
            targetSlot,
            ticksLeft: maxTicks,
            onConfirmed: typeof onConfirmed === 'function' ? onConfirmed : null,
        };
        if (!this._tickTrigger.isRegistered()) this._tickTrigger.register();
        return true;
    }

    selectByName(token, name, options) {
        const opts = options || {};
        const slot = this.findHotbarSlot(name, opts.exact === true);
        if (slot < 0) {
            if (typeof opts.onConfirmed === 'function') opts.onConfirmed(false);
            return -1;
        }
        this.selectSlot(token, slot, opts.onConfirmed, opts.timeoutTicks);
        return slot;
    }

    _cancelPending(result) {
        const p = this._pending;
        this._pending = null;
        if (this._tickTrigger.isRegistered()) this._tickTrigger.unregister();
        if (p && p.onConfirmed) {
            try {
                p.onConfirmed(!!result);
            } catch (error) {
                console.error('[V6 Hotbar Callback Error]: ' + error);
            }
        }
    }

    _onTick() {
        const p = this._pending;
        if (!p) {
            if (this._tickTrigger.isRegistered()) this._tickTrigger.unregister();
            return;
        }
        if (!isWorldReady() || !this._lease.isOwner(p.token)) {
            this._cancelPending(false);
            return;
        }
        if (Player.getHeldItemIndex() === p.targetSlot) {
            this._cancelPending(true);
            return;
        }
        p.ticksLeft--;
        if (p.ticksLeft <= 0) {
            this._cancelPending(false);
        }
    }

    _handleWorldUnload() {
        this._cancelPending(false);
        this._lease.forceReleaseAll('worldUnload');
    }

    _handleGameUnload() {
        this._handleWorldUnload();
    }
}

export const HotbarController = new HotbarControllerImpl();

// 4. Single-owner CameraGrabController (unifies mouse ungrab, forced grab, and CameraType)
class CameraGrabControllerImpl {
    constructor() {
        this._ungrabOwners = new Set();
        this._forceGrabOwners = new Set();
        this._cameraTypeBeforeLease = null;

        this._cameraLease = createLeaseManager('cameraType', (event) => {
            if (event === 'released' || event === 'reset' || event === 'worldUnload') {
                this._restoreCameraType();
            }
        });
    }

    _applyGrabState() {
        const mc = getMinecraft();
        const mouse = mc?.mouseHandler;
        const shouldUngrab = this._ungrabOwners.size > 0 && this._forceGrabOwners.size === 0;

        try {
            Client.setUngrabbed(shouldUngrab);
            Client.setInputLocked(shouldUngrab);
        } catch (error) {}

        if (shouldUngrab) {
            WindowCompat.setLinuxCursorUngrabbed(true);
            // Let go now: otherwise the next menu does it and throws the cursor to the middle of the window.
            try {
                if (mouse) mouse.releaseMouse();
            } catch (error) {}
        } else {
            WindowCompat.setLinuxCursorUngrabbed(false);
            if (mouse && !Client.isInGui() && typeof mouse.grabMouse === 'function') {
                try {
                    mouse.grabMouse();
                } catch (error) {}
            }
        }
    }

    requestUngrab(ownerId) {
        this._ungrabOwners.add(String(ownerId || 'anonymous'));
        this._applyGrabState();
    }

    releaseUngrab(ownerId) {
        if (this._ungrabOwners.delete(String(ownerId || 'anonymous'))) {
            this._applyGrabState();
        }
    }

    requestForceGrab(ownerId) {
        this._forceGrabOwners.add(String(ownerId || 'anonymous'));
        this._applyGrabState();
    }

    releaseForceGrab(ownerId) {
        if (this._forceGrabOwners.delete(String(ownerId || 'anonymous'))) {
            this._applyGrabState();
        }
    }

    acquireCameraType(ownerId, priority, cameraType, onPreempted) {
        const hadOwner = this._cameraLease.getOwner() !== null;
        const token = this._cameraLease.acquire(ownerId, priority, onPreempted);
        if (!token) return null;
        const opts = getMinecraft()?.options;
        if (!hadOwner && opts && typeof opts.getCameraType === 'function') {
            this._cameraTypeBeforeLease = opts.getCameraType();
        }
        if (opts && cameraType && typeof opts.setCameraType === 'function') {
            opts.setCameraType(cameraType);
        }
        return token;
    }

    releaseCameraType(token) {
        return this._cameraLease.release(token);
    }

    getCameraTypeOwner() {
        return this._cameraLease.getOwner();
    }

    getUngrabOwners() {
        return Array.from(this._ungrabOwners);
    }

    getForceGrabOwners() {
        return Array.from(this._forceGrabOwners);
    }

    _restoreCameraType() {
        if (this._cameraTypeBeforeLease === null) return;
        const prev = this._cameraTypeBeforeLease;
        this._cameraTypeBeforeLease = null;
        try {
            const opts = getMinecraft()?.options;
            if (opts && typeof opts.setCameraType === 'function') opts.setCameraType(prev);
        } catch (error) {}
    }

    // Macros that go on after a server change keep the cursor free; the others give it back when they are switched off.
    _handleWorldUnload() {
        this._forceGrabOwners.clear();
        this._applyGrabState();
        this._cameraLease.forceReleaseAll('worldUnload');
    }

    _handleGameUnload() {
        this._ungrabOwners.clear();
        this._handleWorldUnload();
    }
}

export const CameraGrabController = new CameraGrabControllerImpl();

register('worldUnload', () => {
    RotationController._handleWorldUnload();
    MovementController._handleWorldUnload();
    HotbarController._handleWorldUnload();
    CameraGrabController._handleWorldUnload();
});

register('gameUnload', () => {
    RotationController._handleGameUnload();
    MovementController._handleGameUnload();
    HotbarController._handleGameUnload();
    CameraGrabController._handleGameUnload();
});
