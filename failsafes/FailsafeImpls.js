// V6 Failsafe implementations: all 6 failsafes built strictly on PacketInbox (zero off-thread
// Player/World/disk access), monotonic grace periods (zero setTimeout), Compat helpers, and ResourceTracker.

import {
    ClientboundPlayerPositionPacket,
    ClientboundSetEntityMotionPacket,
    ClientboundSetHeldSlotPacket,
    ClientboundSystemChatPacket,
    ServerboundChatCommandPacket,
    ServerboundUseItemPacket,
    getChatCommandText,
    getEntityMotionData,
    getHeldSlotPacketIndex,
    getItemDisplayName,
    getPlayerPositionData,
    getRawPlayer,
    getSystemChatData,
    isWorldReady
} from '../core/Compat';
import { angleDifference } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';
import { FailsafeManager } from './FailsafeManager';

class BaseFailsafe {
    constructor(name) {
        this.name = name;
        this._resources = createResourceTracker('Failsafe_' + name);
        this._localGraceUntilMs = 0;
        FailsafeManager.registerFailsafe(this);
    }

    isReady() {
        if (!FailsafeManager.isActive()) return false;
        if (!FailsafeManager.isFailsafeEnabled(this.name)) return false;
        if (FailsafeManager.isInGracePeriod()) return false;
        return Date.now() >= this._localGraceUntilMs;
    }

    setLocalGrace(durationMs) {
        const target = Date.now() + (Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000);
        if (target > this._localGraceUntilMs) this._localGraceUntilMs = target;
    }

    activate() {
        this._resources.activate();
    }

    deactivate() {
        this._resources.deactivate();
        this.reset();
    }

    reset() {
        this._localGraceUntilMs = 0;
    }
}

// 1. ChatMentionFailsafe (resolves Player.getName() lazily, PacketInbox on SystemChatPacket)
const HIGH_CHAT_KEYWORDS = ['wdr', 'report', 'macro', 'cheat', 'exploit', 'hack', 'bot'];

class ChatMentionFailsafeImpl extends BaseFailsafe {
    constructor() {
        super('Chat Mention');
        this._resources.packetInbox(
            ClientboundSystemChatPacket,
            (packet) => {
                const data = getSystemChatData(packet);
                if (!data || data.overlay || !data.text) return null;
                return data.text;
            },
            (text) => this._onChatLine(text)
        );
    }

    _onChatLine(text) {
        if (!this.isReady()) return;
        const colonIdx = text.indexOf(':');
        if (colonIdx === -1) return;
        const header = text.slice(0, colonIdx).toLowerCase();
        const selfName = String(Player.getName() || '').trim().toLowerCase();
        // Ignore our own chat messages so we never self-trigger
        if (selfName.length > 0 && header.includes(selfName)) return;
        const body = text.slice(colonIdx + 1).trim().toLowerCase();
        if (!body) return;

        let matched = null;
        for (let i = 0; i < HIGH_CHAT_KEYWORDS.length; i++) {
            if (body.includes(HIGH_CHAT_KEYWORDS[i])) {
                matched = HIGH_CHAT_KEYWORDS[i];
                break;
            }
        }
        if (!matched && selfName.length > 0 && body.includes(selfName)) {
            matched = selfName;
        }
        if (!matched) return;

        FailsafeManager.emitTrigger('Chat Mention', 'high', 'Mentioned "' + matched + '" in chat: ' + text, 30);
    }
}

// 2. PlayerGriefFailsafe (respects grace period, breaks on first nearby player match, indexed Java list loop)
class PlayerGriefFailsafeImpl extends BaseFailsafe {
    constructor() {
        super('Player Grief');
        this._lastInsideMs = 0;
        this._lastBlockedMs = 0;
        this._lastNearbyMs = 0;
        this._whitelist = new Set();
        this._resources.on('step', () => this._onStep(), { delay: 1 });
    }

    setWhitelist(names) {
        this._whitelist.clear();
        if (!Array.isArray(names)) return;
        for (let i = 0; i < names.length; i++) {
            const n = String(names[i] || '').trim().toLowerCase();
            if (n) this._whitelist.add(n);
        }
    }

    reset() {
        this._localGraceUntilMs = 0;
        this._lastInsideMs = 0;
        this._lastBlockedMs = 0;
        this._lastNearbyMs = 0;
    }

    _onStep() {
        if (!this.isReady() || !isWorldReady()) return;
        const now = Date.now();
        if (now - this._lastInsideMs >= 5000 || now - this._lastBlockedMs >= 4000) this._checkInside(now);
        if (now - this._lastNearbyMs >= 3000) this._checkNearby(now);
    }

    _checkInside(now) {
        const look = Player.lookingAt();
        if (!look || !(look instanceof PlayerMP)) return;
        const uuid = typeof look.getUUID === 'function' ? look.getUUID() : null;
        if (uuid && typeof uuid.version === 'function' && Number(uuid.version()) === 2) return;
        const lookedName = typeof look.getName === 'function' ? String(look.getName() || '') : '';
        if (!lookedName || this._whitelist.has(lookedName.toLowerCase())) return;

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const lx = Number(look.getX());
        const ly = Number(look.getY());
        const lz = Number(look.getZ());

        if (Math.trunc(lx) === Math.trunc(px) && Math.trunc(ly) === Math.trunc(py) && Math.trunc(lz) === Math.trunc(pz)) {
            if (now - this._lastInsideMs >= 5000) {
                this._lastInsideMs = now;
                FailsafeManager.emitTrigger('Player Grief', 'very high', lookedName + ' is standing inside you!', 120);
            }
            return;
        }

        const dist = Math.hypot(lx - px, ly - py, lz - pz);
        if (dist <= 4.5 && now - this._lastBlockedMs >= 4000) {
            this._lastBlockedMs = now;
            FailsafeManager.emitTrigger('Player Grief', 'medium', lookedName + ' is blocking your crosshair (' + dist.toFixed(1) + 'm)!', 35);
        }
    }

    _checkNearby(now) {
        const maxDist = FailsafeManager.getConfig().playerProximityDistance || 3;
        const maxDistSq = maxDist * maxDist;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const selfName = String(Player.getName() || '');

        const players = World.getAllPlayers();
        if (!players) return;
        const isIndexed = typeof players.length === 'number';
        const len = isIndexed ? players.length : typeof players.size === 'function' ? Number(players.size()) : 0;

        for (let i = 0; i < len; i++) {
            const p = isIndexed ? players[i] : players.get(i);
            if (!p) continue;
            const pName = String(p.getName?.() || '');
            if (!pName || pName === selfName || p.getUUID?.()?.version?.() === 2) continue;
            if (this._whitelist.has(pName.toLowerCase())) continue;

            const dx = Number(p.getX()) - px;
            const dy = Number(p.getY()) - py;
            const dz = Number(p.getZ()) - pz;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq <= maxDistSq && distSq > 1) {
                this._lastNearbyMs = now;
                FailsafeManager.emitTrigger(
                    'Player Grief',
                    'medium',
                    pName + ' is ' + Math.sqrt(distSq).toFixed(1) + ' blocks away.',
                    20
                );
                break;
            }
        }
    }
}

// 3. RotationFailsafe (PacketInbox, respects packet.relatives(), tick-scheduled reaction)
const ROTATION_TIERS = [
    { limit: 5, pressure: 10, severity: 'low' },
    { limit: 20, pressure: 20, severity: 'medium' },
    { limit: 40, pressure: 50, severity: 'high' },
    { limit: Infinity, pressure: 100, severity: 'very high' },
];

class RotationFailsafeImpl extends BaseFailsafe {
    constructor() {
        super('Rotation');
        this._recentRotations = [];
        this._resources.packetInbox(
            ClientboundPlayerPositionPacket,
            (packet) => getPlayerPositionData(packet),
            (posData) => this._onPositionPacket(posData)
        );
    }

    reset() {
        this._localGraceUntilMs = 0;
        this._recentRotations = [];
    }

    _onPositionPacket(data) {
        if (!this.isReady() || !data) return;

        const currX = Number(Player.getX());
        const currY = Number(Player.getY());
        const currZ = Number(Player.getZ());
        const currYaw = Number(Player.getYaw());
        const currPitch = Number(Player.getPitch());

        const toX = data.relatives.x ? currX + data.x : data.x;
        const toY = data.relatives.y ? currY + data.y : data.y;
        const toZ = data.relatives.z ? currZ + data.z : data.z;
        const toYaw = data.relatives.yRot ? currYaw + data.yaw : data.yaw;
        const toPitch = data.relatives.xRot ? currPitch + data.pitch : data.pitch;

        const posDist = Math.hypot(toX - currX, toY - currY, toZ - currZ);
        if (posDist >= 0.001) return;

        const yawDiff = Math.abs(angleDifference(toYaw, currYaw));
        const pitchDiff = Math.abs(toPitch - currPitch);
        const total = yawDiff + pitchDiff;
        if (total < 0.01) return;

        const now = Date.now();
        this._recentRotations.push({ at: now, amount: total });
        let cumulative = 0;
        const kept = [];
        for (let i = 0; i < this._recentRotations.length; i++) {
            const entry = this._recentRotations[i];
            if (now - entry.at <= 1000) {
                kept.push(entry);
                cumulative += entry.amount;
            }
        }
        this._recentRotations = kept;
        const effective = Math.max(total, cumulative);

        FailsafeManager.scheduleReaction(() => {
            if (!this.isReady()) return;
            let tier = ROTATION_TIERS[ROTATION_TIERS.length - 1];
            for (let i = 0; i < ROTATION_TIERS.length; i++) {
                if (effective < ROTATION_TIERS[i].limit) {
                    tier = ROTATION_TIERS[i];
                    break;
                }
            }
            const extra = cumulative > total + 0.1 ? ' (1s total: ' + cumulative.toFixed(1) + ' deg)' : '';
            FailsafeManager.emitTrigger(
                'Rotation',
                tier.severity,
                'Server rotated view by ' + total.toFixed(1) + ' deg' + extra + ' (Yaw ' + currYaw.toFixed(1) + ' -> ' + toYaw.toFixed(1) + ')',
                tier.pressure
            );
        });
    }
}

// 4. SlotChangeFailsafe (PacketInbox + Barrier/Bedrock & held-item tamper check)
class SlotChangeFailsafeImpl extends BaseFailsafe {
    constructor() {
        super('Slot Change');
        this._lastSlot = -1;
        this._lastItemName = '';
        this._lastBarrierAlertMs = 0;
        this._lastTamperAlertMs = 0;
        this._resources.packetInbox(
            ClientboundSetHeldSlotPacket,
            (packet) => getHeldSlotPacketIndex(packet),
            (newSlotZeroIdx) => this._onHeldSlotPacket(newSlotZeroIdx)
        );
        this._resources.skyblockEvent('pickonimbusbroke', () => this.setLocalGrace(1500));
        this._resources.on('tick', () => this._onTick());
    }

    reset() {
        this._localGraceUntilMs = 0;
        this._lastSlot = -1;
        this._lastItemName = '';
        this._lastBarrierAlertMs = 0;
        this._lastTamperAlertMs = 0;
    }

    _onTick() {
        if (!this.isReady() || !isWorldReady()) return;
        const now = Date.now();

        // Check hotbar for unusual admin-check items (Barrier / Bedrock)
        if (now - this._lastBarrierAlertMs >= 5000) {
            try {
                const inv = Player.getInventory();
                if (inv && typeof inv.getStackInSlot === 'function') {
                    for (let slot = 0; slot < 9; slot++) {
                        const stack = inv.getStackInSlot(slot);
                        if (!stack) continue;
                        const reg = typeof stack.getRegistryName === 'function' ? String(stack.getRegistryName() || '').toLowerCase() : '';
                        if (reg === 'minecraft:barrier' || reg === 'minecraft:bedrock') {
                            this._lastBarrierAlertMs = now;
                            FailsafeManager.emitTrigger(
                                'Slot Change',
                                'very high',
                                'Unusual item (' + reg + ') detected in hotbar slot ' + (slot + 1) + '!',
                                120
                            );
                            return;
                        }
                    }
                }
            } catch (error) {}
        }

        const curSlot = Number(Player.getHeldItemIndex());
        const curName = getItemDisplayName(Player.getHeldItem()).trim();
        if (
            curSlot === this._lastSlot &&
            this._lastItemName &&
            curName !== this._lastItemName &&
            !Client.isInGui() &&
            now - this._lastTamperAlertMs >= 3000
        ) {
            this._lastTamperAlertMs = now;
            FailsafeManager.emitTrigger(
                'Slot Change',
                'high',
                'Held item in slot ' + (curSlot + 1) + ' changed unexpectedly (' + this._lastItemName + ' -> ' + (curName || 'Empty') + ')',
                45
            );
        }
        this._lastSlot = curSlot;
        this._lastItemName = curName;
    }

    _onHeldSlotPacket(newSlotZeroIdx) {
        if (!this.isReady() || !Number.isFinite(newSlotZeroIdx)) return;
        const fromSlot = Number(Player.getHeldItemIndex()) + 1;
        const toSlot = newSlotZeroIdx + 1;
        if (fromSlot === toSlot) return;

        FailsafeManager.scheduleReaction(() => {
            if (!this.isReady()) return;
            FailsafeManager.emitTrigger('Slot Change', 'high', 'Server changed held slot from ' + fromSlot + ' to ' + toSlot, 50);
        });
    }
}

// 5. TeleportFailsafe (PacketInbox, 60-tick lagback history, expanded command suppression, TP+Rotation pressure)
const TELEPORT_TIERS = [
    { threshold: 1, pressure: 5, severity: 'low' },
    { threshold: 2, pressure: 10, severity: 'medium' },
    { threshold: 3, pressure: 20, severity: 'high' },
    { threshold: Infinity, pressure: 50, severity: 'very high' },
];
const WARP_COMMAND_SET = new Set(['warp', 'hub', 'is', 'island', 'l', 'lobby', 'skyblock']);

class TeleportFailsafeImpl extends BaseFailsafe {
    constructor() {
        super('TP');
        this._lastRightClickMs = 0;
        this._lastWarpCmdMs = 0;
        this._posHistory = [];

        this._resources.on('tick', () => this._recordPos());

        this._resources.on(
            'packetSent',
            () => {
                this._lastRightClickMs = Date.now();
            },
            { filteredClass: ServerboundUseItemPacket }
        );

        this._resources.on(
            'packetSent',
            (packet) => {
                const cmd = getChatCommandText(packet).toLowerCase().replace(/^\//, '').trim();
                const head = cmd.split(/\s+/)[0] || '';
                if (cmd.includes('warp') || WARP_COMMAND_SET.has(head)) {
                    this._lastWarpCmdMs = Date.now();
                }
            },
            { filteredClass: ServerboundChatCommandPacket }
        );

        this._resources.packetInbox(
            ClientboundPlayerPositionPacket,
            (packet) => getPlayerPositionData(packet),
            (posData) => this._onPositionPacket(posData)
        );
    }

    reset() {
        this._localGraceUntilMs = 0;
        this._lastRightClickMs = 0;
        this._lastWarpCmdMs = 0;
        this._posHistory = [];
    }

    _recordPos() {
        if (!isWorldReady()) return;
        this._posHistory.push({
            x: Number(Player.getX()),
            y: Number(Player.getY()),
            z: Number(Player.getZ()),
        });
        if (this._posHistory.length > 60) this._posHistory.shift();
    }

    _isLagbackPosition(x, y, z) {
        // Check if destination matches a position we legitimately stood at 2..60 ticks ago
        const end = this._posHistory.length - 2;
        for (let i = 0; i < end; i++) {
            const p = this._posHistory[i];
            if (Math.hypot(p.x - x, p.y - y, p.z - z) <= 0.85) return true;
        }
        return false;
    }

    _isTeleportItemHeld() {
        const name = getItemDisplayName(Player.getHeldItem()).toLowerCase();
        return !!(name.includes('aspect of the') && !name.includes('dragons'));
    }

    _onPositionPacket(data) {
        if (!this.isReady() || !data) return;

        const now = Date.now();
        if (now - this._lastWarpCmdMs < 3000) {
            this.setLocalGrace(750);
            return;
        }

        const fromX = Number(Player.getX());
        const fromY = Number(Player.getY());
        const fromZ = Number(Player.getZ());
        const currYaw = Number(Player.getYaw());
        const currPitch = Number(Player.getPitch());

        const toX = data.relatives.x ? fromX + data.x : data.x;
        const toY = data.relatives.y ? fromY + data.y : data.y;
        const toZ = data.relatives.z ? fromZ + data.z : data.z;
        const toYaw = data.relatives.yRot ? currYaw + data.yaw : data.yaw;
        const toPitch = data.relatives.xRot ? currPitch + data.pitch : data.pitch;

        const dx = toX - fromX;
        const dy = toY - fromY;
        const dz = toZ - fromZ;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 0.1) return;

        // Suppress server lagbacks / rubberbands back to a recent position in our 60-tick trail
        if (this._isLagbackPosition(toX, toY, toZ)) {
            this.setLocalGrace(750);
            FailsafeManager.extendGrace(500);
            return;
        }

        const yawDiff = Math.abs(angleDifference(toYaw, currYaw));
        const pitchDiff = Math.abs(toPitch - currPitch);

        // Suppress expected AOTE/AOTV teleports along player look direction
        if (now - this._lastRightClickMs < 1000 && this._isTeleportItemHeld()) {
            const lookX = -Math.sin((currYaw * Math.PI) / 180) * Math.cos((currPitch * Math.PI) / 180);
            const lookY = -Math.sin((currPitch * Math.PI) / 180);
            const lookZ = Math.cos((currYaw * Math.PI) / 180) * Math.cos((currPitch * Math.PI) / 180);
            const dot = (dx * lookX + dy * lookY + dz * lookZ) / dist;
            if ((yawDiff < 30 && pitchDiff < 30) || dot > 0.85) {
                this.setLocalGrace(500);
                return;
            }
        }

        const rotDiff = yawDiff + pitchDiff;
        FailsafeManager.scheduleReaction(() => {
            if (!this.isReady()) return;
            let tier = TELEPORT_TIERS[TELEPORT_TIERS.length - 1];
            for (let i = 0; i < TELEPORT_TIERS.length; i++) {
                if (dist < TELEPORT_TIERS[i].threshold) {
                    tier = TELEPORT_TIERS[i];
                    break;
                }
            }
            const rotBonus = rotDiff >= 15 ? Math.min(50, Math.round(rotDiff * 0.6)) : 0;
            const totalPressure = tier.pressure + rotBonus;
            const severity = totalPressure >= 50 ? 'very high' : totalPressure >= 20 ? 'high' : tier.severity;
            const rotNote = rotBonus > 0 ? ' + rot ' + rotDiff.toFixed(0) + ' deg' : '';
            FailsafeManager.emitTrigger(
                'TP',
                severity,
                'Teleported ' +
                    dist.toFixed(1) +
                    ' blocks' +
                    rotNote +
                    ' (' +
                    fromX.toFixed(1) +
                    ',' +
                    fromY.toFixed(1) +
                    ',' +
                    fromZ.toFixed(1) +
                    ' -> ' +
                    toX.toFixed(1) +
                    ',' +
                    toY.toFixed(1) +
                    ',' +
                    toZ.toFixed(1) +
                    ')',
                totalPressure
            );
        });
    }
}

// 6. VelocityFailsafe (PacketInbox, Number.isFinite speed guard, Compat.getItemDisplayName)
const VELOCITY_TIERS = [
    { threshold: 0.5, pressure: 10, severity: 'low' },
    { threshold: 1.0, pressure: 20, severity: 'medium' },
    { threshold: 2.0, pressure: 50, severity: 'high' },
    { threshold: Infinity, pressure: 100, severity: 'very high' },
];

class VelocityFailsafeImpl extends BaseFailsafe {
    constructor() {
        super('Velocity');
        this._resources.packetInbox(
            ClientboundSetEntityMotionPacket,
            (packet) => getEntityMotionData(packet),
            (motion) => this._onMotionPacket(motion)
        );
    }

    _onMotionPacket(motion) {
        if (!this.isReady() || !motion || !Number.isFinite(motion.speed)) return;
        const rawPlayer = getRawPlayer();
        if (!rawPlayer) return;
        if (typeof rawPlayer.getId === 'function' && Number(rawPlayer.getId()) !== motion.entityId) return;

        if (Number(rawPlayer.hurtTime || 0) > 0) {
            this.setLocalGrace(1000);
            return;
        }

        const heldName = getItemDisplayName(Player.getHeldItem());
        if (heldName.includes('Grappling')) return;

        const blockBelow = World.getBlockAt(
            Math.floor(Number(Player.getX())),
            Math.floor(Number(Player.getY())) - 1,
            Math.floor(Number(Player.getZ()))
        );
        const blockReg = String(blockBelow?.type?.getRegistryName?.() || '').toLowerCase();
        if (blockReg.includes('slime_block')) return;

        const rounded = Math.round(motion.speed);
        if (blockReg && !blockReg.includes('air') && (rounded === 0 || rounded === 1)) {
            this.setLocalGrace(1000);
            return;
        }

        const speed = motion.speed;
        FailsafeManager.scheduleReaction(() => {
            if (!this.isReady()) return;
            let tier = VELOCITY_TIERS[VELOCITY_TIERS.length - 1];
            for (let i = 0; i < VELOCITY_TIERS.length; i++) {
                if (speed < VELOCITY_TIERS[i].threshold) {
                    tier = VELOCITY_TIERS[i];
                    break;
                }
            }
            FailsafeManager.emitTrigger('Velocity', tier.severity, 'Server velocity impulse: ' + speed.toFixed(2), tier.pressure);
        });
    }
}

export const ChatMentionFailsafe = new ChatMentionFailsafeImpl();
export const PlayerGriefFailsafe = new PlayerGriefFailsafeImpl();
export const RotationFailsafe = new RotationFailsafeImpl();
export const SlotChangeFailsafe = new SlotChangeFailsafeImpl();
export const TeleportFailsafe = new TeleportFailsafeImpl();
export const VelocityFailsafe = new VelocityFailsafeImpl();
