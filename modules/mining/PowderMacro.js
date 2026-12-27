// V6 PowderMacro: Crystal Hollows Hard Stone & Treasure Chest macro with PacketInbox CRIT lock-pick aiming,
// smooth 2D elliptical sweep, hazard/stuck recovery, and AutoRefuel integration.

import { BaseProfile } from '../../config/BaseProfile';
import {
    ClientboundLevelParticlesPacket,
    CritParticle,
    MCVec3,
    getChatEventText,
    getLevelParticleData,
    isWorldReady,
    useHeldItem
} from '../../core/Compat';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';
import { AutoRefuel } from './AutoRefuel';

const CHEST_TYPES = [new BlockType('minecraft:chest'), new BlockType('minecraft:trapped_chest')];
const CHEST_COLOR = new RenderColor(250, 204, 21, 220);
const PARTICLE_COLOR = new RenderColor(56, 189, 248, 240);

function getBlockRegistryName(block) {
    if (!block) return '';
    try {
        const t = block.type || (typeof block.getType === 'function' ? block.getType() : null);
        if (!t) return '';
        return typeof t.getRegistryName === 'function' ? String(t.getRegistryName() || '') : '';
    } catch (error) {
        return '';
    }
}

function isChestReg(reg) {
    return reg === 'minecraft:chest' || reg === 'minecraft:trapped_chest';
}

function isAirOrLiquid(reg) {
    return (
        !reg ||
        reg === 'minecraft:air' ||
        reg === 'minecraft:cave_air' ||
        reg === 'minecraft:void_air' ||
        reg === 'minecraft:water' ||
        reg === 'minecraft:lava'
    );
}

const TUNNEL_MINEABLE_BLOCKS = new Set([
    'minecraft:stone',
    'minecraft:coal_ore',
    'minecraft:iron_ore',
    'minecraft:gold_ore',
    'minecraft:lapis_ore',
    'minecraft:redstone_ore',
    'minecraft:diamond_ore',
    'minecraft:emerald_ore',
    'minecraft:deepslate_coal_ore',
    'minecraft:deepslate_iron_ore',
    'minecraft:deepslate_gold_ore',
    'minecraft:deepslate_lapis_ore',
    'minecraft:deepslate_redstone_ore',
    'minecraft:deepslate_diamond_ore',
    'minecraft:deepslate_emerald_ore',
    'minecraft:gravel',
    'minecraft:dirt',
    'minecraft:sand',
    'minecraft:red_sand',
    'minecraft:clay',
    'minecraft:andesite',
    'minecraft:diorite',
    'minecraft:granite',
    'minecraft:mycelium',
    'minecraft:moss_block',
]);

const DENSE_STONE_BLOCKS = new Set([
    'minecraft:stone',
    'minecraft:andesite',
    'minecraft:diorite',
    'minecraft:granite',
    'minecraft:coal_ore',
    'minecraft:iron_ore',
    'minecraft:gold_ore',
    'minecraft:lapis_ore',
    'minecraft:redstone_ore',
    'minecraft:diamond_ore',
    'minecraft:emerald_ore',
    'minecraft:deepslate_coal_ore',
    'minecraft:deepslate_iron_ore',
    'minecraft:deepslate_gold_ore',
    'minecraft:deepslate_lapis_ore',
    'minecraft:deepslate_redstone_ore',
    'minecraft:deepslate_diamond_ore',
    'minecraft:deepslate_emerald_ore',
]);

// Fewer Hard Stone blocks than this in the 3x3 ahead (5 deep, 45 cells) means the area is already mined out.
const MIN_STONE_AHEAD = 8;
const STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const WALL_OFFSETS = [0, 22, -22, 45, -45, 68, -68, 90, -90, 115, -115, 140, -140, 160, -160, 180];

// Hard Stone in the 3x3 cross-section `step` blocks along (fx, fz).
function stoneInSlice(px, py, pz, fx, fz, step) {
    let count = 0;
    [-1, 0, 1].forEach((lat) => {
        [0, 1, 2].forEach((dy) => {
            const block = World.getBlockAt(Math.floor(px + fx * step - fz * lat), py + dy, Math.floor(pz + fz * step + fx * lat));
            if (DENSE_STONE_BLOCKS.has(getBlockRegistryName(block))) count++;
        });
    });
    return count;
}

function cellKey(x, z) {
    return Math.floor(x / 2) + ',' + Math.floor(z / 2);
}

function isTunnelObstacle(reg) {
    if (!reg || isChestReg(reg) || DENSE_STONE_BLOCKS.has(reg)) return false;
    if (reg === 'minecraft:water') return true;
    if (isAirOrLiquid(reg)) return false;
    if (
        reg.includes('stained_glass') ||
        reg.includes('stone_brick') ||
        reg.includes('prismarine') ||
        reg.includes('wool') ||
        reg.includes('terracotta') ||
        reg.includes('quartz') ||
        reg.includes('planks') ||
        reg.includes('_log') ||
        reg.includes('_wood') ||
        reg.includes('leaves') ||
        reg.includes('slab') ||
        reg.includes('stairs') ||
        reg.includes('fence') ||
        reg.includes('bricks') ||
        reg.includes('dirt') ||
        reg.includes('grass_block') ||
        reg.includes('podzol') ||
        reg.includes('mud')
    ) {
        return true;
    }
    return (
        reg === 'minecraft:bedrock' ||
        reg === 'minecraft:obsidian' ||
        reg === 'minecraft:barrier' ||
        reg === 'minecraft:cobblestone' ||
        reg === 'minecraft:mossy_cobblestone' ||
        reg === 'minecraft:iron_bars' ||
        reg === 'minecraft:clay'
    );
}

function isInsideNucleus(x, z) {
    return x >= 470 && x <= 556 && z >= 470 && z <= 556;
}

function isCritParticle(data) {
    if (!data) return false;
    if (CritParticle && (data.particleType === CritParticle || data.particle === CritParticle)) return true;
    const s = String(data.particleType || data.particle || '').toLowerCase();
    return s.includes('crit') && !s.includes('enchanted');
}

// Critically damped 2nd-order spring (C1 velocity-continuous, zero overshoot, frame-rate independent)
function stepCriticallyDampedSpring(cur, vel, target, omega, dt, maxSpeed) {
    const x = cur - target;
    const exp = Math.exp(-omega * dt);
    const c = vel + omega * x;
    const nextX = (x + c * dt) * exp;
    let nextVel = (vel - c * omega * dt) * exp;
    if (maxSpeed > 0 && Math.abs(nextVel) > maxSpeed) {
        nextVel = (nextVel < 0 ? -1 : 1) * maxSpeed;
        return { pos: cur + nextVel * dt, vel: nextVel };
    }
    return { pos: target + nextX, vel: nextVel };
}

// The user's Speed Multiplier, for every turn but the mining sweep: this macro has a spring of its own instead of the shared aim.
const userSpeed = () => RotationController.getConfig().speedMultiplier;

class PowderMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Powder Macro',
            subcategory: 'Mining',
            description: 'Mines Hard Stone in the Crystal Hollows and opens the treasure chests it finds.',
            tooltip: 'Keeps away from lava and drops.',
            theme: '#eab308',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.sweepWidth = 26;
        this.sweepHeight = 12;
        this.sweepSpeed = 4.2;
        this.topCompression = 0.9;
        this.tunnelPitch = 1;
        this.useStartingPitch = false;
        this.maxPitch = 18;
        this.openChests = true;
        this.greatExplorerClick = false;
        this.chestDrillSwap = false;
        this.chestDrillSlot = 2;
        this.spreeMode = false;
        this.spreeDurationSec = 38;
        this.spreeMaxChests = 10;
        this.chestRadius = 5;
        this.chestTimeoutMs = 6500;
        this.chestLookMult = 1.6;
        this.autoAbility = true;
        this.autoRefuel = true;
        this.requireCrystalHollows = true;
        this.holdShift = false;
        this.sprintWhileTunneling = false;
        this.avoidHazards = true;
        this.renderChestBox = true;

        this._baseYaw = 0;
        this._targetBaseYaw = 0;
        this._basePitch = 0;
        this._steerCheckTick = 0;
        this._ellipseStartMs = 0;
        this._ellipseDir = 1;
        this._ellipsePitchOffset = 0;
        this._figureEight = false;
        this._airWalkTicks = 0;
        this._wallSeekSince = 0;
        this._centerNudgeDir = 0;
        this._centerNudgeUntil = 0;
        this._savedRotation = null;
        this._lastRenderMs = 0;
        this._aimYawVel = 0;
        this._aimPitchVel = 0;
        this._lastTrackedYaw = 0;
        this._lastTrackedPitch = 0;
        this._chestAimTarget = null;
        this._activeChest = null;
        this._activeChestSince = 0;
        this._chestTicks = 0;
        this._chestClearTicks = 0;
        this._chestMoveHold = null;
        this._chestParticleTarget = null;
        this._chestParticleAt = 0;
        this._lastChestClickAt = 0;
        this._miningSlot = -1;
        this._swappedToChestDrill = false;
        this._chestDrillSwappedAt = 0;
        this._openedChests = new Set();
        this._chestsOpened = 0;
        this._spreeQueue = [];
        this._spreeFirstChestAt = 0;
        this._spreeClaiming = false;
        this._spreeTarget = null;
        this._spreeTargetSince = 0;
        this._spreeSavedYaw = null;
        this._spreeScanTick = 0;
        this._pfToken = null;
        this._pathInFlight = false;
        this._pathGen = 0;
        this._lastAbilityMs = 0;
        this._abilityPhase = 0;
        this._abilityWaitTicks = 0;
        this._leftClickHeld = false;
        this._pauseTicks = 0;
        this._lastProgressPos = null;
        this._lastProgressAt = 0;
        this._stuckSteerUntil = 0;
        this._stuckSteerDir = 1;
        this._backUpUntil = 0;
        this._protectedEscapeUntil = 0;
        this._lastChatUnstuckMs = 0;
        this._warnedArea = false;

        this.addSlider('Ellipse Width (Yaw)', 4, 55, 26, (v) => (this.sweepWidth = Math.max(4, Math.min(55, Number(v) || 26))), 'Horizontal yaw radius of the mining sweep.');
        this.addSlider('Ellipse Height (Pitch)', 1, 50, 12, (v) => (this.sweepHeight = Math.max(1, Math.min(50, Number(v) || 12))), 'Vertical pitch radius of the mining sweep.');
        this.addSlider('Ellipse Speed', 1.0, 20.0, 4.2, (v) => (this.sweepSpeed = Math.max(1.0, Math.min(20.0, Number(v) || 4.2))), 'Angular speed (rad/s) of the organic sweep.', { decimals: 1 });
        this.addSlider('Top Compression', 0.2, 1.5, 0.9, (v) => (this.topCompression = Math.max(0.2, Math.min(1.5, Number(v) || 0.9))), 'Scales the upper half of the sweep (0.85-1.0 stays on the wall instead of empty ceiling air).', { decimals: 2 });
        this.addToggle('Use Starting Pitch', (v) => (this.useStartingPitch = !!v), 'Centers the sweep on your pitch when enabled (disable to stay level at Tunnel Pitch).', false);
        this.addSlider('Tunnel Pitch (deg)', -25, 20, 1, (v) => (this.tunnelPitch = Math.max(-25, Math.min(20, Number(v)))), 'Center camera pitch angle (1 = wall/head level).');
        this.addSlider('Max Down Pitch (deg)', 0, 45, 18, (v) => (this.maxPitch = Math.max(0, Math.min(45, Number(v) || 18))), 'Hard downward pitch cap so it never looks down into the floor.');
        this.addToggle('Auto Open Chests', (v) => (this.openChests = !!v), 'Pauses tunneling to aim at Treasure Chest lock-pick CRIT particles.', true);
        this.addToggle('Right-Click Chests (GE20)', (v) => (this.greatExplorerClick = !!v), 'Right-clicks chests directly (enable ONLY if you have Great Explorer 20 instant-open).', false);
        this.addToggle('Chest Drill Swap', (v) => (this.chestDrillSwap = !!v), 'Swaps to your chest drill hotbar slot while claiming chests, with extra human delay between mining and sniping chests.', false);
        this.addSlider('Chest Drill Slot (1-9)', 1, 9, 2, (v) => (this.chestDrillSlot = Math.max(1, Math.min(9, Math.floor(Number(v) || 2)))), 'Hotbar slot (1-9) to swap to while opening Treasure Chests.');
        this.addToggle('Spree Mode', (v) => (this.spreeMode = !!v), 'Logs spawned chests while tunneling, then pathfinds back to claim them all before the 60s expiry and loops.', false);
        this.addSlider('Spree Duration (sec)', 15, 52, 38, (v) => (this.spreeDurationSec = Math.max(15, Math.min(52, Math.floor(Number(v) || 38)))), 'Seconds after the first chest spawns before sweeping back to claim all queued chests.');
        this.addSlider('Spree Max Chests', 3, 25, 10, (v) => (this.spreeMaxChests = Math.max(3, Math.min(25, Math.floor(Number(v) || 10)))), 'Starts the claim sweep early once this many chests are logged.');
        this.addSlider('Chest Scan Radius', 3, 8, 5, (v) => (this.chestRadius = Math.max(3, Math.min(8, Math.floor(Number(v) || 5)))), 'Block radius to detect spawned Treasure Chests.');
        this.addSlider('Chest Timeout (ms)', 3000, 12000, 6500, (v) => (this.chestTimeoutMs = Math.max(3000, Math.min(12000, Number(v) || 6500))), 'Gives up and resumes tunneling if a chest does not open in time.');
        this.addSlider('Chest Aim Speed Mult', 1.0, 3.0, 1.6, (v) => (this.chestLookMult = Math.max(1.0, Math.min(3.0, Number(v) || 1.6))), 'Rotation speed multiplier while tracking chest lock-pick particles.', { decimals: 2 });
        this.addToggle('Avoid Lava & Drops', (v) => (this.avoidHazards = !!v), 'Automatically turns away from lava or deep drops ahead while tunneling.', true);
        this.addToggle('Auto Pickaxe Ability', (v) => (this.autoAbility = !!v), 'Right-clicks when your pickaxe ability is ready (never while opening a chest).', true);
        this.addToggle('Auto Refuel Drill', (v) => (this.autoRefuel = !!v), 'Automatically triggers Auto Drill Refuel when your drill runs out of fuel.', true);
        this.addToggle('Require Crystal Hollows', (v) => (this.requireCrystalHollows = !!v), 'Only runs while inside Crystal Hollows.', true);
        this.addToggle('Hold Shift While Tunneling', (v) => (this.holdShift = !!v), 'Sneaks while tunneling for tighter control.', false);
        this.addToggle('Sprint While Tunneling', (v) => (this.sprintWhileTunneling = !!v), 'Holds sprint while walking forward through Hard Stone.', false);
        this.addToggle('Render Chest Box', (v) => (this.renderChestBox = !!v), 'Highlights active Treasure Chests and lock-pick particles in 3D.', true);

        this.on('tick', () => this._onTick());
        this.on('chat', (ev) => this._onChat(ev));
        this.packetInbox(
            ClientboundLevelParticlesPacket,
            (packet) => getLevelParticleData(packet),
            (data) => this._onParticle(data)
        );
        this.skyblockEvent('chestopen', () => this._onChestSolved());
        this.skyblockEvent('chestsolve', () => this._onChestSolved());
        this.skyblockEvent('chestspawn', () => {
            if (!this.enabled || !this.openChests || this.state === 'USING_ABILITY') return;
            if (this.spreeMode && !this._spreeClaiming) {
                this._scanAndLogSpreeChests(Date.now());
                return;
            }
            const found = this._findNearbyChest();
            if (found && !this._activeChest) {
                this._activateChest(found);
            }
        });
        this.skyblockEvent('emptydrill', () => {
            if (!this.enabled || !this.autoRefuel || AutoRefuel.isRefueling()) return;
            AutoRefuel.triggerRefuel('Powder Macro — drill empty');
        });
        this.render3D(() => this._render());
    }

    onEnable() {
        if (!isWorldReady()) {
            this.abort('world_not_ready');
            return;
        }
        if (!this.acquireRotation(40, () => this.abort('rotation_preempted'))) {
            this.abort('rotation_busy');
            return;
        }
        if (!this.acquireMovement(40, () => this.abort('movement_preempted'))) {
            this.abort('movement_busy');
            return;
        }
        this.requestUngrab();
        this._baseYaw = Number(Player.getYaw());
        this._targetBaseYaw = this._baseYaw;
        this._basePitch = this.useStartingPitch ? Math.max(-35, Math.min(this.maxPitch, Number(Player.getPitch()))) : this.tunnelPitch;
        this._steerCheckTick = 0;
        this._ellipseStartMs = Date.now();
        this._ellipseDir = 1;
        this._ellipsePitchOffset = 0;
        this._figureEight = false;
        this._airWalkTicks = 0;
        this._wallSeekSince = 0;
        this._centerNudgeDir = 0;
        this._centerNudgeUntil = 0;
        this._savedRotation = null;
        this._returnStartedAt = 0;
        this._lastTurnMs = 0;
        this._lastRenderMs = Date.now();
        this._aimYawVel = 0;
        this._aimPitchVel = 0;
        this._lastTrackedYaw = Number(Player.getYaw());
        this._lastTrackedPitch = Number(Player.getPitch());
        this._chestAimTarget = null;
        this._activeChest = null;
        this._activeChestSince = 0;
        this._chestTicks = 0;
        this._chestClearTicks = 0;
        this._chestMoveHold = null;
        this._chestParticleTarget = null;
        this._chestParticleAt = 0;
        this._lastChestClickAt = 0;
        this._miningSlot = Number(Player.getHeldItemIndex());
        this._swappedToChestDrill = false;
        this._chestDrillSwappedAt = 0;
        this._openedChests.clear();
        this._spreeQueue = [];
        this._spreeFirstChestAt = 0;
        this._spreeClaiming = false;
        this._spreeTarget = null;
        this._spreeTargetSince = 0;
        this._spreeSavedYaw = null;
        this._spreeScanTick = 0;
        this._releasePath();
        this._abilityPhase = 0;
        this._abilityWaitTicks = 0;
        this._leftClickHeld = false;
        this._pauseTicks = 0;
        this._lastProgressPos = { x: Number(Player.getX()), y: Number(Player.getY()), z: Number(Player.getZ()) };
        this._lastProgressAt = Date.now();
        this._stuckSteerUntil = 0;
        this._backUpUntil = 0;
        this._protectedEscapeUntil = 0;
        this._lastChatUnstuckMs = 0;
        this._warnedArea = false;
        this._walked = new Set();
        this._deadYaws = [];
        this._syncEllipsePhase();
        this.setState('TUNNELING');
        this.message('&aEnabled &7(facing yaw ' + Math.round(this._baseYaw) + '°)');
    }

    onDisable() {
        this._releasePath();
        this._restoreMiningDrill(Date.now(), false);
        this._activeChest = null;
        this._chestParticleTarget = null;
        this._chestParticleAt = 0;
        this._spreeQueue = [];
        this._spreeFirstChestAt = 0;
        this._spreeClaiming = false;
        this._spreeTarget = null;
        this.message('&cDisabled &7(' + this._chestsOpened + ' chests opened)');
    }

    _swapToChestDrill(now) {
        if (!this.chestDrillSwap) return false;
        const targetIdx = Math.max(0, Math.min(8, Math.floor(Number(this.chestDrillSlot) || 2) - 1));
        const curIdx = Number(Player.getHeldItemIndex());
        if (this._swappedToChestDrill && curIdx === targetIdx) {
            return false;
        }
        if (!this._swappedToChestDrill && Number.isFinite(curIdx) && curIdx >= 0 && curIdx <= 8 && curIdx !== targetIdx) {
            this._miningSlot = curIdx;
        }
        let tok = this._leases.hotbar;
        if (!tok || !HotbarController.isOwner(tok)) {
            this._leases.hotbar = null;
            tok = this.acquireHotbar(45);
        }
        if (!tok) return false;
        if (!HotbarController.selectSlot(tok, targetIdx)) return false;
        this._swappedToChestDrill = true;
        this._chestDrillSwappedAt = now || Date.now();
        v6Log('PowderMacro', 'swapped to chest drill slot ' + (targetIdx + 1) + ' (mining slot ' + (this._miningSlot + 1) + ')');
        return true;
    }

    _restoreMiningDrill(now, addDelay) {
        if (!this._swappedToChestDrill) {
            if (this._leases.hotbar && HotbarController.isOwner(this._leases.hotbar)) {
                this.releaseHotbar(false);
            } else {
                this._leases.hotbar = null;
            }
            return false;
        }
        const restoreIdx = this._miningSlot;
        this._swappedToChestDrill = false;
        if (Number.isFinite(restoreIdx) && restoreIdx >= 0 && restoreIdx <= 8) {
            let tok = this._leases.hotbar;
            if (!tok || !HotbarController.isOwner(tok)) {
                this._leases.hotbar = null;
                tok = this.acquireHotbar(45);
            }
            if (tok) HotbarController.selectSlot(tok, restoreIdx);
        }
        if (this._leases.hotbar && HotbarController.isOwner(this._leases.hotbar)) {
            this.releaseHotbar(false);
        } else {
            this._leases.hotbar = null;
        }
        if (addDelay !== false) {
            // Human beat after swapping back to mining drill before resuming left-click tunneling
            const humanDelay = 3 + Math.floor(Math.random() * 3);
            this._pauseTicks = Math.max(this._pauseTicks || 0, humanDelay);
        }
        v6Log('PowderMacro', 'restored mining drill slot ' + (restoreIdx + 1));
        return true;
    }

    _releasePath() {
        this._pathGen++;
        this._pathInFlight = false;
        if (this._pfToken) {
            try {
                PathfinderService.release(this._pfToken);
            } catch (error) {}
            this._pfToken = null;
        }
    }

    _findStandableSpotsNear(cx, cy, cz, radius) {
        const bx = Math.floor(cx);
        const by = Math.floor(cy);
        const bz = Math.floor(cz);
        const r = Math.max(1, radius || 3);
        const goals = [];
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                const hd = Math.hypot(dx, dz);
                if (hd < 0.8 || hd > r + 0.5) continue;
                for (let dy = -2; dy <= 2; dy++) {
                    const x = bx + dx;
                    const y = by + dy;
                    const z = bz + dz;
                    const floorReg = getBlockRegistryName(World.getBlockAt(x, y - 1, z));
                    if (!floorReg || isAirOrLiquid(floorReg)) continue;
                    const feetReg = getBlockRegistryName(World.getBlockAt(x, y, z));
                    const headReg = getBlockRegistryName(World.getBlockAt(x, y + 1, z));
                    if ((feetReg && !isAirOrLiquid(feetReg)) || feetReg === 'minecraft:lava') continue;
                    if ((headReg && !isAirOrLiquid(headReg)) || headReg === 'minecraft:lava') continue;
                    goals.push({ x, y, z, d: Math.hypot(dx, dy * 1.4, dz) });
                }
            }
        }
        goals.sort((a, b) => a.d - b.d);
        if (goals.length > 0) {
            return goals.slice(0, 12).map((g) => ({ x: g.x, y: g.y, z: g.z }));
        }
        return [{ x: bx, y: by, z: bz }];
    }

    _chestKey(c) {
        return c.x + ',' + c.y + ',' + c.z;
    }

    _markChestOpened(chest) {
        if (!chest) return;
        const key = this._chestKey(chest);
        this._openedChests.add(key);
        if (this._openedChests.size > 400) {
            const oldest = this._openedChests.values().next().value;
            if (oldest !== undefined) this._openedChests.delete(oldest);
        }
        if (this._spreeQueue.length > 0) {
            const next = [];
            for (let i = 0; i < this._spreeQueue.length; i++) {
                if (this._spreeQueue[i].key !== key) next.push(this._spreeQueue[i]);
            }
            this._spreeQueue = next;
        }
    }

    _logSpreeChest(cx, cy, cz, now) {
        const key = cx + ',' + cy + ',' + cz;
        if (this._openedChests.has(key)) return false;
        for (let i = 0; i < this._spreeQueue.length; i++) {
            if (this._spreeQueue[i].key === key) return false;
        }
        const ts = now || Date.now();
        this._spreeQueue.push({ x: cx, y: cy, z: cz, key, spawnedAt: ts, failed: false });
        if (!this._spreeFirstChestAt) {
            this._spreeFirstChestAt = ts;
            v6Log('PowderMacro', 'spree timer started! first chest (' + cx + ',' + cy + ',' + cz + ')');
        } else {
            v6Log('PowderMacro', 'spree logged chest #' + this._spreeQueue.length + ' (' + cx + ',' + cy + ',' + cz + ')');
        }
        return true;
    }

    _scanAndLogSpreeChests(now) {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const bx = Math.floor(px);
        const by = Math.floor(py);
        const bz = Math.floor(pz);
        const r = Math.max(this.chestRadius, 7);
        const blocks = World.getBlocksInBox(bx - r, by - 3, bz - r, bx + r, by + 4, bz + r, CHEST_TYPES);
        if (!blocks) return 0;
        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        let added = 0;
        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            if (this._logSpreeChest(Math.floor(b.x), Math.floor(b.y), Math.floor(b.z), now)) {
                added++;
            }
        }
        return added;
    }

    _pruneSpreeQueue(now) {
        if (this._spreeQueue.length === 0) {
            this._spreeFirstChestAt = 0;
            return;
        }
        const px = Number(Player.getX());
        const pz = Number(Player.getZ());
        const kept = [];
        let earliest = 0;
        for (let i = 0; i < this._spreeQueue.length; i++) {
            const c = this._spreeQueue[i];
            if (c.failed || this._openedChests.has(c.key)) continue;
            if (now - c.spawnedAt > 59000) continue;
            // Only validate block presence when within loaded nearby distance
            if (Math.hypot(c.x + 0.5 - px, c.z + 0.5 - pz) <= 48) {
                const reg = getBlockRegistryName(World.getBlockAt(c.x, c.y, c.z));
                if (!isChestReg(reg)) continue;
            }
            kept.push(c);
            if (!earliest || c.spawnedAt < earliest) earliest = c.spawnedAt;
        }
        this._spreeQueue = kept;
        this._spreeFirstChestAt = earliest;
    }

    _shouldStartSpreeClaim(now) {
        if (!this.spreeMode || this._spreeClaiming) return false;
        this._pruneSpreeQueue(now);
        if (this._spreeQueue.length === 0 || !this._spreeFirstChestAt) return false;
        const elapsedSec = (now - this._spreeFirstChestAt) / 1000;
        const remainingSec = 60 - elapsedSec;
        const estSweepSec = Math.max(10, this._spreeQueue.length * (this.greatExplorerClick ? 2.2 : 3.8));
        return (
            elapsedSec >= this.spreeDurationSec ||
            this._spreeQueue.length >= this.spreeMaxChests ||
            remainingSec <= estSweepSec
        );
    }

    _startSpreeClaim(now) {
        this._spreeClaiming = true;
        this._spreeTarget = null;
        this._spreeTargetSince = 0;
        this._spreeSavedYaw = this._baseYaw;
        this._releaseAllKeys();
        if (this._leases.rotation) RotationController.stop(this._leases.rotation);
        const elapsed = this._spreeFirstChestAt ? Math.round((now - this._spreeFirstChestAt) / 1000) : 0;
        v6Log('PowderMacro', 'starting spree claim sweep: ' + this._spreeQueue.length + ' chests, elapsed=' + elapsed + 's');
        this.message('&bSpree Claim: &fSweeping &e' + this._spreeQueue.length + ' &fchests &7(' + elapsed + 's elapsed)');
        this.setState('SPREE_TRAVELING');
    }

    _pickNextSpreeChest(px, py, pz, now) {
        this._pruneSpreeQueue(now);
        if (this._spreeQueue.length === 0) return null;

        // Always pick the strictly closest unclaimed chest
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < this._spreeQueue.length; i++) {
            const c = this._spreeQueue[i];
            const d = Math.hypot(c.x + 0.5 - px, c.y + 0.5 - (py + 1.2), c.z + 0.5 - pz);
            if (d < bestDist) {
                bestDist = d;
                best = c;
            }
        }
        return best;
    }

    _finishSpreeClaim(now) {
        this._releasePath();
        this._spreeClaiming = false;
        this._spreeTarget = null;
        this._spreeTargetSince = 0;
        this._spreeFirstChestAt = 0;
        if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) {
            this._leases.rotation = this.acquireRotation(40);
        }
        if (!this._leases.movement) {
            this._leases.movement = this.acquireMovement(40);
        }
        const preferredYaw = this._spreeSavedYaw !== null ? this._spreeSavedYaw : Number(Player.getYaw());
        this._baseYaw = this._pickBestWallYaw(preferredYaw);
        this._targetBaseYaw = this._baseYaw;
        const centerPitch = (this.useStartingPitch ? this._basePitch : this.tunnelPitch) + this._ellipsePitchOffset;
        this._savedRotation = { yaw: this._baseYaw, pitch: Math.max(-45, Math.min(this.maxPitch, centerPitch)) };
        this._lastProgressAt = now;
        this._airWalkTicks = 0;
        v6Log('PowderMacro', 'spree claim finished -> resuming tunneling yaw=' + Math.round(this._baseYaw));
        this.message('&aSpree complete! &7Resuming tunneling...');
        this._enterReturning(now);
    }

    _advanceAfterChest(now, defaultPauseTicks) {
        if (this.spreeMode && this._spreeClaiming) {
            this._pruneSpreeQueue(now);
            // Also catch any newly noticed nearby chest during the sweep
            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());
            const next = this._pickNextSpreeChest(px, py, pz, now);
            if (next) {
                const d = Math.hypot(next.x + 0.5 - px, next.y + 0.5 - (py + 1.2), next.z + 0.5 - pz);
                if (d <= 4.2) {
                    this._activateChest(next);
                    this._pauseTicks = 0;
                    this.setState('CHEST_LOCKPICK');
                    return;
                }
                this._spreeTarget = next;
                this._spreeTargetSince = now;
                this._pauseTicks = 0;
                this.setState('SPREE_TRAVELING');
                return;
            }
            this._pauseTicks = 0;
            this._finishSpreeClaim(now);
            return;
        }

        if (this.spreeMode && !this._spreeClaiming) {
            // Just quick-claimed a blocking chest mid-spree — jump straight back to tunneling!
            this._pauseTicks = 0;
            this._enterReturning(now);
            return;
        }

        if (this.openChests) {
            const nextChest = this._findNearbyChest();
            if (nextChest) {
                this._activateChest(nextChest);
                this._pauseTicks = this.greatExplorerClick ? 0 : 1;
                this.setState('CHEST_LOCKPICK');
                return;
            }
        }
        this._pauseTicks = defaultPauseTicks;
        this._enterReturning(now);
    }

    _activateChest(chest) {
        if (!this._activeChest) {
            this._savedRotation = { yaw: Number(Player.getYaw()), pitch: Number(Player.getPitch()) };
        }
        const now = Date.now();
        this._activeChest = chest;
        this._activeChestSince = now;
        this._chestAimTarget = { x: chest.x + 0.5, y: chest.y + 0.44, z: chest.z + 0.5 };
        this._chestTicks = 0;
        this._chestClearTicks = 0;
        this._chestMoveHold = null;
        this._chestParticleTarget = null;
        this._chestParticleAt = 0;
        this._lastChestClickAt = 0;
        if (this.chestDrillSwap) {
            const swapped = this._swapToChestDrill(now);
            if (swapped) {
                // Legit human beat after releasing left-click and swapping hotbar slot before aiming/sniping the chest
                const swapPause = 3 + Math.floor(Math.random() * 3);
                this._pauseTicks = Math.max(this._pauseTicks || 0, swapPause);
            }
        }
        v6Log('PowderMacro', 'adopt chest (' + chest.x + ',' + chest.y + ',' + chest.z + ') from state=' + this.state);
    }

    _enterReturning(now) {
        this._restoreMiningDrill(now || Date.now(), true);
        this._returnStartedAt = now || Date.now();
        this.setState('RETURNING');
    }

    _varyEllipsePattern() {
        if (Math.random() < 0.45) {
            this._ellipseDir = -this._ellipseDir;
        }
        if (Math.random() < 0.35) {
            this._figureEight = !this._figureEight;
        }
        this._ellipsePitchOffset = (Math.random() - 0.5) * 3.5;
    }

    _onChat(event) {
        if (!this.enabled) return;
        let msg = getChatEventText(event);
        if (!msg) {
            try {
                msg = ChatLib.removeFormatting(ChatLib.getChatMessage(event) || '');
            } catch (error) {}
        }
        if (!msg) return;
        const lower = msg.toLowerCase();
        if (
            !lower.includes('magical force surrounding this area') &&
            !lower.includes('cannot mine this close to an entrance')
        ) {
            return;
        }
        const now = Date.now();
        if (now - this._lastChatUnstuckMs < 1200) return;
        this._lastChatUnstuckMs = now;
        this._lastTurnMs = now;
        // Turn strictly 180 deg away from the protected structure and lock steering for 3s so it doesn't curve back in!
        this._baseYaw = (((this._baseYaw + 180) % 360) + 540) % 360 - 180;
        this._targetBaseYaw = this._baseYaw;
        this._protectedEscapeUntil = now + 3000;
        this._varyEllipsePattern();
        this._backUpUntil = now + 450;
        const centerPitch = (this.useStartingPitch ? this._basePitch : this.tunnelPitch) + this._ellipsePitchOffset;
        this._savedRotation = { yaw: this._baseYaw, pitch: Math.max(-45, Math.min(this.maxPitch, centerPitch)) };
        this._releaseAllKeys();
        this._lastProgressAt = now;
        v6Log('PowderMacro', 'protected-area chat unstuck -> 180 deg yaw=' + Math.round(this._baseYaw));
        this._enterReturning(now);
    }

    _syncEllipsePhase() {
        const curYaw = Number(Player.getYaw());
        const curPitch = Number(Player.getPitch());
        const centerPitch = (this.useStartingPitch ? this._basePitch : this.tunnelPitch) + this._ellipsePitchOffset;
        let dYaw = (((curYaw - this._baseYaw) % 360) + 540) % 360 - 180;
        let dPitch = curPitch - centerPitch;
        if (dPitch < 0 && this.topCompression > 0.01) {
            dPitch /= this.topCompression;
        }
        const rawAngle = Math.atan2(dPitch / Math.max(1, this.sweepHeight), dYaw / Math.max(1, this.sweepWidth));
        const angle = rawAngle * (this._ellipseDir < 0 ? -1 : 1);
        this._ellipseStartMs = Date.now() - (angle / Math.max(0.5, this.sweepSpeed)) * 1000;
    }

    _stepContinuousAim(targetYaw, targetPitch, omega, maxSpeed, dtSec) {
        if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) return;
        const dt = Math.max(0.001, Math.min(0.05, dtSec || 0.016));
        const curYaw = Number(Player.getYaw());
        const curPitch = Number(Player.getPitch());
        const diffYaw = (((targetYaw - curYaw) % 360) + 540) % 360 - 180;
        const clampedTargetPitch = Math.max(-89, Math.min(89, targetPitch));

        const yStep = stepCriticallyDampedSpring(curYaw, this._aimYawVel, curYaw + diffYaw, omega, dt, maxSpeed);
        const pStep = stepCriticallyDampedSpring(curPitch, this._aimPitchVel, clampedTargetPitch, omega * 1.05, dt, maxSpeed * 0.85);
        this._aimYawVel = yStep.vel;
        this._aimPitchVel = pStep.vel;
        const nextPitch = Math.max(-89, Math.min(89, pStep.pos));
        this._lastTrackedYaw = yStep.pos;
        this._lastTrackedPitch = nextPitch;
        RotationController.applyDirectAngles(this._leases.rotation, yStep.pos, nextPitch);
    }

    _updateChestRotation(dtSec) {
        if (!this._activeChest) return;
        const aim = this._chestAimTarget || {
            x: this._activeChest.x + 0.5,
            y: this._activeChest.y + 0.44,
            z: this._activeChest.z + 0.5,
        };
        const px = Number(Player.getX());
        const py = Number(Player.getY()) + 1.62;
        const pz = Number(Player.getZ());
        const dx = aim.x - px;
        const dy = aim.y - py;
        const dz = aim.z - pz;
        const hDist = Math.hypot(dx, dz);
        const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
        const targetPitch = -Math.atan2(dy, Math.max(0.001, hDist)) * (180 / Math.PI);

        const trackingParticle = !this.greatExplorerClick && this._chestParticleTarget && Date.now() - this._chestParticleAt < 1800;
        const mult = Math.max(0.5, (Number(this.chestLookMult) || 1.6) * userSpeed());
        const omega = (trackingParticle ? 13.5 : 11.5) * mult;
        const maxSpeed = Math.min(1200, Math.max(320, BaseProfile.getRotationSpeed() * 0.85 * mult));
        this._stepContinuousAim(targetYaw, targetPitch, omega, maxSpeed, dtSec);
    }

    _updateEllipseRotation(dtSec) {
        if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) return;
        // Smoothly curve _baseYaw toward _targetBaseYaw so the macro flows continuously into dense Hard Stone without stopping!
        const yawDeltaToTarget = (((this._targetBaseYaw - this._baseYaw) % 360) + 540) % 360 - 180;
        if (Math.abs(yawDeltaToTarget) > 0.1) {
            const slewAlpha = 1 - Math.exp(-4.5 * Math.max(0.001, Math.min(0.05, dtSec || 0.016)));
            this._baseYaw += yawDeltaToTarget * slewAlpha;
        }
        const elapsed = (Date.now() - this._ellipseStartMs) / 1000;
        const rawAngle = elapsed * this.sweepSpeed * (this._ellipseDir < 0 ? -1 : 1);
        // Subtle wrist-turnaround easing: slightly lingers at left/right edges, brisker across center
        const easedAngle = rawAngle - 0.14 * Math.sin(2 * rawAngle);
        // Gentle organic width & pitch drift so cycles never repeat identically
        const widthMod = 1.0 + 0.12 * Math.sin(elapsed * 0.67);
        const pitchDrift = 2.0 * Math.sin(elapsed * 0.41);

        const dYaw = Math.cos(easedAngle) * this.sweepWidth * widthMod;
        const vertWave = this._figureEight ? Math.sin(2 * easedAngle) * 0.85 : Math.sin(easedAngle);
        let dPitch = vertWave * this.sweepHeight;
        if (dPitch < 0) dPitch *= this.topCompression;

        const centerPitch = (this.useStartingPitch ? this._basePitch : this.tunnelPitch) + this._ellipsePitchOffset + pitchDrift;
        const targetYaw = this._baseYaw + dYaw;
        const targetPitch = Math.max(-55, Math.min(this.maxPitch, centerPitch + dPitch));

        this._stepContinuousAim(targetYaw, targetPitch, 15.0, 520, dtSec);
    }

    _updateWallSeekRotation(dtSec) {
        if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) return;
        const targetPitch = this.useStartingPitch ? this._basePitch : this.tunnelPitch;
        this._stepContinuousAim(this._baseYaw, targetPitch, 8.5 * userSpeed(), 360 * userSpeed(), dtSec);
    }

    _updateReturnRotation(dtSec) {
        if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) return;
        const curYaw = Number(Player.getYaw());
        const curPitch = Number(Player.getPitch());
        const centerPitch = this.useStartingPitch ? this._basePitch : this.tunnelPitch;
        const target = this._savedRotation || { yaw: this._baseYaw, pitch: centerPitch };

        const diffYaw = (((target.yaw - curYaw) % 360) + 540) % 360 - 180;
        const diffPitch = target.pitch - curPitch;
        const timedOut = this._returnStartedAt > 0 && Date.now() - this._returnStartedAt > 700;
        // Blend right back into tunneling seamlessly (spring carries momentum across the transition!)
        const closeEnough = Math.abs(diffYaw) < 20 && Math.abs(diffPitch) < 16;
        if (closeEnough || timedOut) {
            this._returnStartedAt = 0;
            this._syncEllipsePhase();
            this.setState('TUNNELING');
            return;
        }
        const mult = Math.max(0.5, (Number(this.chestLookMult) || 1.6) * userSpeed());
        const omega = 10.5 * mult;
        const maxSpeed = Math.min(1000, Math.max(280, BaseProfile.getRotationSpeed() * 0.75 * mult));
        this._stepContinuousAim(target.yaw, target.pitch, omega, maxSpeed, dtSec);
    }

    _onChestSolved() {
        if (!this.enabled) return;
        // If GE20 already optimistically closed this chest and resumed tunneling, ignore the late server confirmation!
        if (!this._activeChest && this.state !== 'CHEST_LOCKPICK') return;
        const now = Date.now();
        if (this._activeChest) {
            this._markChestOpened(this._activeChest);
            v6Log('PowderMacro', 'chest solved (' + this._activeChest.x + ',' + this._activeChest.y + ',' + this._activeChest.z + ') total=' + (this._chestsOpened + 1));
            this._activeChest = null;
        }
        this._chestAimTarget = null;
        this._chestParticleTarget = null;
        this._chestParticleAt = 0;
        this._chestsOpened++;
        this._lastProgressAt = now;
        this._varyEllipsePattern();

        this._advanceAfterChest(now, this.greatExplorerClick ? 1 : 3);
    }

    _onParticle(data) {
        if (!this.openChests || !data || !isCritParticle(data)) return;
        const px = Number(data.x);
        const py = Number(data.y);
        const pz = Number(data.z);
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;

        // If we don't have an active chest yet (and aren't mid-ability), adopt (or spree-log) the chest this CRIT particle belongs to
        if (!this._activeChest && this.state !== 'USING_ABILITY' && this.state !== 'SPREE_TRAVELING') {
            const bx = Math.floor(px);
            const by = Math.floor(py);
            const bz = Math.floor(pz);
            let matched = false;
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dz = -1; dz <= 1; dz++) {
                        const cx = bx + dx;
                        const cy = by + dy;
                        const cz = bz + dz;
                        const key = cx + ',' + cy + ',' + cz;
                        if (this._openedChests.has(key)) continue;
                        const blk = World.getBlockAt(cx, cy, cz);
                        if (!isChestReg(getBlockRegistryName(blk))) continue;
                        if (Math.abs(px - (cx + 0.5)) <= 0.85 && Math.abs(py - (cy + 0.5)) <= 0.85 && Math.abs(pz - (cz + 0.5)) <= 0.85) {
                            if (this.spreeMode && !this._spreeClaiming) {
                                this._logSpreeChest(cx, cy, cz, Date.now());
                            } else {
                                this._activateChest({ x: cx, y: cy, z: cz });
                            }
                            matched = true;
                            break;
                        }
                    }
                    if (matched) break;
                }
                if (matched) break;
            }
        }

        if (!this._activeChest) return;
        const cx = this._activeChest.x + 0.5;
        const cy = this._activeChest.y + 0.5;
        const cz = this._activeChest.z + 0.5;
        if (Math.abs(px - cx) <= 0.9 && Math.abs(py - cy) <= 0.9 && Math.abs(pz - cz) <= 0.9) {
            this._chestParticleTarget = { x: px, y: py, z: pz };
            this._chestParticleAt = Date.now();
        }
    }

    _findNearbyChest() {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const bx = Math.floor(px);
        const by = Math.floor(py);
        const bz = Math.floor(pz);
        const r = this.chestRadius;
        const blocks = World.getBlocksInBox(bx - r, by - 2, bz - r, bx + r, by + 3, bz + r, CHEST_TYPES);
        if (!blocks) return null;

        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            const cx = Math.floor(b.x);
            const cy = Math.floor(b.y);
            const cz = Math.floor(b.z);
            const key = cx + ',' + cy + ',' + cz;
            if (this._openedChests.has(key)) continue;
            const d = Math.hypot(cx + 0.5 - px, cy + 0.5 - (py + 1.2), cz + 0.5 - pz);
            if (d <= r + 1.0 && d < bestDist) {
                bestDist = d;
                best = { x: cx, y: cy, z: cz };
            }
        }
        return best;
    }

    _hasHazardAhead(yawDeg, checkDist, checkObstacles) {
        if (!this.avoidHazards) return false;
        const rad = (yawDeg * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const rx = Math.cos(rad);
        const rz = Math.sin(rad);
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());
        const maxStep = Number.isFinite(checkDist) ? checkDist : 3;
        const includeObstacles = checkObstacles !== false;
        const laterals = includeObstacles ? [-0.35, 0, 0.35] : [0];

        for (let step = 1; step <= maxStep; step++) {
            for (let li = 0; li < laterals.length; li++) {
                const lat = laterals[li];
                const tx = Math.floor(px + fx * step + rx * lat);
                const tz = Math.floor(pz + fz * step + rz * lat);

                if (includeObstacles && isInsideNucleus(tx, tz)) return true;

                // Check lava at floor, feet, or head
                for (let dy = -1; dy <= 1; dy++) {
                    const reg = getBlockRegistryName(World.getBlockAt(tx, py + dy, tz));
                    if (reg === 'minecraft:lava') return true;
                    // Check gemstones, structures, bedrock, and any non-Hard-Stone solid block in the 2-block tunnel
                    if (includeObstacles && dy >= 0 && isTunnelObstacle(reg)) return true;
                }

                // Check for deep drop (3+ air/liquid blocks below floor) on center ray
                if (lat === 0 && step <= 2) {
                    const floor1 = getBlockRegistryName(World.getBlockAt(tx, py - 1, tz));
                    const floor2 = getBlockRegistryName(World.getBlockAt(tx, py - 2, tz));
                    const floor3 = getBlockRegistryName(World.getBlockAt(tx, py - 3, tz));
                    if (isAirOrLiquid(floor1) && isAirOrLiquid(floor2) && isAirOrLiquid(floor3)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    _scoreDirection(yawDeg) {
        if (this._hasHazardAhead(yawDeg, 3, true)) return -9999;
        const rad = (yawDeg * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());
        let hardStoneCount = 0;
        for (let step = 1; step <= 6; step++) {
            const tx = Math.floor(px + fx * step);
            const tz = Math.floor(pz + fz * step);
            if (isInsideNucleus(tx, tz)) return -500;
            for (let dy = 0; dy <= 1; dy++) {
                const reg = getBlockRegistryName(World.getBlockAt(tx, py + dy, tz));
                if (TUNNEL_MINEABLE_BLOCKS.has(reg)) hardStoneCount++;
                else if (isTunnelObstacle(reg)) return hardStoneCount * 2 - (7 - step) * 4;
            }
        }
        return hardStoneCount * 3;
    }

    _pickBestClearYaw(curYaw) {
        const offsets = [45, -45, 90, -90, 135, -135, 180];
        let bestYaw = curYaw + 90;
        let bestScore = -1e9;
        for (let i = 0; i < offsets.length; i++) {
            const off = offsets[i];
            const cand = curYaw + off;
            const score = this._scoreDirection(cand) - Math.abs(off) * 0.04;
            if (score > bestScore) {
                bestScore = score;
                bestYaw = cand;
            }
        }
        return bestYaw;
    }

    _scoreDenseStoneCorridor(yawDeg, maxDepth) {
        if (this._hasHazardAhead(yawDeg, 2, true)) return -9999;
        const rad = (yawDeg * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const rx = Math.cos(rad);
        const rz = Math.sin(rad);
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());
        const depth = maxDepth || 11;
        const lats = [-1.0, 0, 1.0];
        let stoneScore = 0;
        let airPenalty = 0;
        for (let step = 1; step <= depth; step++) {
            const weight = 1.35 - (step / (depth + 2)) * 0.65; // Closer dense stone matters most
            for (let li = 0; li < lats.length; li++) {
                const tx = Math.floor(px + fx * step + rx * lats[li]);
                const tz = Math.floor(pz + fz * step + rz * lats[li]);
                if (isInsideNucleus(tx, tz)) return -500;
                for (let dy = 0; dy <= 2; dy++) {
                    const reg = getBlockRegistryName(World.getBlockAt(tx, py + dy, tz));
                    if (DENSE_STONE_BLOCKS.has(reg)) {
                        stoneScore += 4.0 * weight;
                    } else if (isAirOrLiquid(reg)) {
                        if (step <= 4) airPenalty += 1.2;
                    } else if (isTunnelObstacle(reg)) {
                        // Obstacle ahead in this direction -> penalize strongly so we curve around it early!
                        if (li === 0 || step <= 4) return stoneScore - (depth + 2 - step) * 14.0;
                        stoneScore -= 6.0 * weight;
                    }
                }
            }
        }
        return stoneScore - airPenalty;
    }

    // Continuously steers _targetBaseYaw along the densest Hard Stone vein ahead so the macro flows without stopping.
    _updateDenseStoneSteering() {
        const cur = this._targetBaseYaw;
        const straightScore = this._scoreDenseStoneCorridor(cur, 11);
        const fan = [0, 12, -12, 24, -24, 38, -38, 52, -52];
        let bestYaw = cur;
        let bestScore = straightScore + 12.0; // Mild forward hysteresis so it doesn't wiggle unnecessarily
        for (let i = 1; i < fan.length; i++) {
            const off = fan[i];
            const cand = cur + off;
            const sc = this._scoreDenseStoneCorridor(cand, 11) - Math.abs(off) * 0.35;
            if (sc > bestScore) {
                bestScore = sc;
                bestYaw = cand;
            }
        }
        if (bestYaw !== cur) {
            this._targetBaseYaw = bestYaw;
        }
    }

    _hasMineableAhead(yawDeg, maxDist) {
        const rad = (yawDeg * Math.PI) / 180;
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());
        let count = 0;
        STEPS.slice(0, maxDist || 5).forEach((step) => (count += stoneInSlice(px, py, pz, -Math.sin(rad), Math.cos(rad), step)));
        return count >= MIN_STONE_AHEAD;
    }

    // How much unmined stone lies this way, nearer counting more, ground we already walked counting against.
    _scoreWall(yawDeg) {
        const rad = (yawDeg * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());
        let score = 0;
        let stone = 0;
        STEPS.every((step) => {
            const x = px + fx * step;
            const z = pz + fz * step;
            if (isInsideNucleus(Math.floor(x), Math.floor(z))) return false;
            if (isTunnelObstacle(getBlockRegistryName(World.getBlockAt(Math.floor(x), py + 1, Math.floor(z))))) return false;
            const here = stoneInSlice(px, py, pz, fx, fz, step);
            stone += here;
            score += here / (1 + step * 0.12);
            if (step > 2 && this._walked.has(cellKey(x, z))) score -= 6;
            return true;
        });
        return stone >= MIN_STONE_AHEAD ? score : null;
    }

    _pickBestWallYaw(curYaw) {
        const now = Date.now();
        this._deadYaws = this._deadYaws.filter((d) => d.until > now);
        let bestYaw = null;
        let bestScore = -1e9;
        WALL_OFFSETS.forEach((off) => {
            const cand = curYaw + off;
            if (this._deadYaws.some((d) => Math.abs(((((cand - d.yaw) % 360) + 540) % 360) - 180) < 20)) return;
            if (this._hasHazardAhead(cand, 2, true)) return;
            const wall = this._scoreWall(cand);
            if (wall === null || wall - Math.abs(off) * 0.04 <= bestScore) return;
            bestScore = wall - Math.abs(off) * 0.04;
            bestYaw = cand;
        });
        return bestYaw !== null ? bestYaw : this._pickBestClearYaw(curYaw);
    }

    _startSeeking(now) {
        this._wallSeekSince = now;
        this._seekPos = null;
        this._seekProgressAt = now;
        this.setState('SEEKING_WALL');
    }

    _computeTunnelCenterNudge(now) {
        if (now < this._centerNudgeUntil) return this._centerNudgeDir;
        const rad = (this._baseYaw * Math.PI) / 180;
        const rx = Math.cos(rad);
        const rz = Math.sin(rad);
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());
        // Left shoulder vs right shoulder check (1 block sideways at chest height)
        const leftReg = getBlockRegistryName(World.getBlockAt(Math.floor(px - rx * 1.1), py + 1, Math.floor(pz - rz * 1.1)));
        const rightReg = getBlockRegistryName(World.getBlockAt(Math.floor(px + rx * 1.1), py + 1, Math.floor(pz + rz * 1.1)));
        const leftSolid = leftReg && !isAirOrLiquid(leftReg);
        const rightSolid = rightReg && !isAirOrLiquid(rightReg);
        if (leftSolid && !rightSolid) {
            this._centerNudgeDir = 1;
            this._centerNudgeUntil = now + 220;
            return 1;
        }
        if (rightSolid && !leftSolid) {
            this._centerNudgeDir = -1;
            this._centerNudgeUntil = now + 220;
            return -1;
        }
        this._centerNudgeDir = 0;
        return 0;
    }

    _isLookingAtChest(expectedChest) {
        try {
            const target = Player.lookingAt();
            if (!target) return false;
            if (!isChestReg(getBlockRegistryName(target))) return false;
            if (expectedChest && typeof target.getX === 'function') {
                return (
                    Math.floor(Number(target.getX())) === expectedChest.x &&
                    Math.floor(Number(target.getY())) === expectedChest.y &&
                    Math.floor(Number(target.getZ())) === expectedChest.z
                );
            }
            return true;
        } catch (error) {
            return false;
        }
    }

    _isBlockedViewToChest(chest, px, py, pz) {
        if (!chest) return false;
        try {
            const eyeY = py + 1.62;
            const dx = chest.x + 0.5 - px;
            const dy = chest.y + 0.44 - eyeY;
            const dz = chest.z + 0.5 - pz;
            const chestDist = Math.hypot(dx, dy, dz);
            const hDist = Math.hypot(dx, dz);
            const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
            const targetPitch = -Math.atan2(dy, Math.max(0.001, hDist)) * (180 / Math.PI);
            const curYaw = Number(Player.getYaw());
            const curPitch = Number(Player.getPitch());
            const dYaw = Math.abs((((targetYaw - curYaw) % 360) + 540) % 360 - 180);
            const dPitch = Math.abs(targetPitch - curPitch);
            // Only mine blockers once our crosshair is actually pointed at the chest
            if (dYaw > 14 || dPitch > 14) return false;

            const target = Player.lookingAt();
            if (!target || typeof target.getX !== 'function') return false;
            const reg = getBlockRegistryName(target);
            if (!reg || isChestReg(reg) || isAirOrLiquid(reg)) return false;
            if (!TUNNEL_MINEABLE_BLOCKS.has(reg) && !reg.includes('stained_glass') && reg !== 'minecraft:cobblestone') {
                return false;
            }
            const bx = Math.floor(Number(target.getX()));
            const by = Math.floor(Number(target.getY()));
            const bz = Math.floor(Number(target.getZ()));
            const blkDist = Math.hypot(bx + 0.5 - px, by + 0.5 - eyeY, bz + 0.5 - pz);
            return blkDist < chestDist + 0.15;
        } catch (error) {
            return false;
        }
    }

    _countChestRayBlockers(fromX, fromY, fromZ, chest) {
        const tx = chest.x + 0.5;
        const ty = chest.y + 0.44;
        const tz = chest.z + 0.5;
        const dx = tx - fromX;
        const dy = ty - fromY;
        const dz = tz - fromZ;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 0.25) return { blockers: 0, unbreakable: 0 };
        const steps = Math.min(24, Math.ceil(dist / 0.25));
        const seen = new Set();
        let blockers = 0;
        let unbreakable = 0;
        for (let i = 1; i < steps; i++) {
            const t = i / steps;
            const bx = Math.floor(fromX + dx * t);
            const by = Math.floor(fromY + dy * t);
            const bz = Math.floor(fromZ + dz * t);
            if (bx === chest.x && by === chest.y && bz === chest.z) continue;
            const key = bx + ',' + by + ',' + bz;
            if (seen.has(key)) continue;
            seen.add(key);
            const reg = getBlockRegistryName(World.getBlockAt(bx, by, bz));
            if (!reg || isAirOrLiquid(reg) || isChestReg(reg)) continue;
            blockers++;
            if (!TUNNEL_MINEABLE_BLOCKS.has(reg) && !reg.includes('stained_glass') && reg !== 'minecraft:cobblestone') {
                unbreakable++;
            }
        }
        return { blockers, unbreakable };
    }

    _pickChestVisibilityMove(chest, px, py, pz) {
        if (!chest || this._chestTicks > 24) return null;
        const eyeY = py + 1.62;
        const baseY = Math.floor(py);
        const cx = chest.x + 0.5;
        const cz = chest.z + 0.5;
        const curHDist = Math.hypot(cx - px, cz - pz);
        const curRay = this._countChestRayBlockers(px, eyeY, pz, chest);
        // Already have a clear, unobstructed line of sight at comfortable reach -> hold still (never circle!)
        if (curRay.blockers === 0 && curHDist >= 1.15 && curHDist <= 3.7) {
            this._chestMoveHold = null;
            return null;
        }
        if (this._chestMoveHold && this._chestTicks < this._chestMoveHold.untilTick) {
            return this._chestMoveHold;
        }
        const curYaw = Number(Player.getYaw());
        const rad = (curYaw * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const rx = Math.cos(rad);
        const rz = Math.sin(rad);

        const candidates = [
            { w: true, s: false, a: false, d: false, dx: fx, dz: fz },
            { w: false, s: false, a: true, d: false, dx: -rx, dz: -rz },
            { w: false, s: false, a: false, d: true, dx: rx, dz: rz },
            { w: false, s: true, a: false, d: false, dx: -fx, dz: -fz },
            { w: true, s: false, a: true, d: false, dx: (fx - rx) * 0.707, dz: (fz - rz) * 0.707 },
            { w: true, s: false, a: false, d: true, dx: (fx + rx) * 0.707, dz: (fz + rz) * 0.707 },
            { w: false, s: true, a: true, d: false, dx: (-fx - rx) * 0.707, dz: (-fz - rz) * 0.707 },
            { w: false, s: true, a: false, d: true, dx: (-fx + rx) * 0.707, dz: (-fz + rz) * 0.707 },
        ];

        let best = null;
        let bestScore = -1e9;
        const stepDists = [0.95, 1.65];

        for (let ci = 0; ci < candidates.length; ci++) {
            const c = candidates[ci];
            for (let si = 0; si < stepDists.length; si++) {
                const sd = stepDists[si];
                const nx = px + c.dx * sd;
                const nz = pz + c.dz * sd;
                const bnx = Math.floor(nx);
                const bnz = Math.floor(nz);

                // Ensure candidate spot is walkable and safe (no solid body blocks, no lava, no deep drop)
                const feetReg = getBlockRegistryName(World.getBlockAt(bnx, baseY, bnz));
                const headReg = getBlockRegistryName(World.getBlockAt(bnx, baseY + 1, bnz));
                if ((feetReg && !isAirOrLiquid(feetReg)) || feetReg === 'minecraft:lava') continue;
                if ((headReg && !isAirOrLiquid(headReg)) || headReg === 'minecraft:lava') continue;
                const fl1 = getBlockRegistryName(World.getBlockAt(bnx, baseY - 1, bnz));
                const fl2 = getBlockRegistryName(World.getBlockAt(bnx, baseY - 2, bnz));
                if (fl1 === 'minecraft:lava' || fl2 === 'minecraft:lava') continue;
                if (isAirOrLiquid(fl1) && isAirOrLiquid(fl2)) continue;

                const newHDist = Math.hypot(cx - nx, cz - nz);
                const ray = this._countChestRayBlockers(nx, eyeY, nz, chest);

                // Score: strongly prefer 0 blockers & 0 unbreakables, keep chest within ideal 1.6..3.6m reach
                let score = -ray.blockers * 100 - ray.unbreakable * 160;
                if (newHDist > 4.0) score -= (newHDist - 4.0) * 45;
                else if (newHDist < 1.3) score -= (1.3 - newHDist) * 40;
                else score -= Math.abs(newHDist - 2.5) * 8;
                // Slightly prefer shorter 1-step repositioning
                score -= si * 6;

                // Must actually improve visibility or fix bad distance
                const improvesRay = ray.blockers < curRay.blockers || ray.unbreakable < curRay.unbreakable;
                const fixesDist = (curHDist > 3.5 && newHDist < curHDist - 0.3) || (curHDist < 1.3 && newHDist > curHDist + 0.3);
                if (!improvesRay && !fixesDist && ray.blockers > 0) continue;

                if (score > bestScore) {
                    bestScore = score;
                    best = { w: c.w, s: c.s, a: c.a, d: c.d, untilTick: this._chestTicks + 5 };
                }
            }
        }

        this._chestMoveHold = best;
        return best;
    }

    _isLookingBelowFeetY() {
        try {
            const target = Player.lookingAt();
            if (!target || typeof target.getY !== 'function') return false;
            const by = Math.floor(Number(target.getY()));
            const py = Math.floor(Number(Player.getY()));
            return Number.isFinite(by) && Number.isFinite(py) && by < py;
        } catch (error) {
            return false;
        }
    }

    _computeChestAvoidance(now) {
        if (!this.spreeMode || this._spreeClaiming) return { strafe: 0, jump: false };
        const rad = (this._baseYaw * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const rx = Math.cos(rad);
        const rz = Math.sin(rad);
        const px = Number(Player.getX());
        const py = Math.floor(Number(Player.getY()));
        const pz = Number(Player.getZ());

        let chestAtFeet = false;
        let chestAtHead = false;
        let chestX = 0;
        let chestZ = 0;

        for (let step = 0.85; step <= 2.15; step += 0.65) {
            const tx = Math.floor(px + fx * step);
            const tz = Math.floor(pz + fz * step);
            const rFeet = getBlockRegistryName(World.getBlockAt(tx, py, tz));
            const rHead = getBlockRegistryName(World.getBlockAt(tx, py + 1, tz));
            if (isChestReg(rFeet)) {
                chestAtFeet = true;
                chestX = tx;
                chestZ = tz;
            }
            if (isChestReg(rHead)) {
                chestAtHead = true;
                chestX = tx;
                chestZ = tz;
            }
            if (chestAtFeet || chestAtHead) break;
        }

        if (!chestAtFeet && !chestAtHead) return { strafe: 0, jump: false };

        // Check if we can cleanly strafe left or right around the chest
        const lx = Math.floor(px + fx * 1.1 - rx * 1.15);
        const lz = Math.floor(pz + fz * 1.1 - rz * 1.15);
        const rxp = Math.floor(px + fx * 1.1 + rx * 1.15);
        const rzp = Math.floor(pz + fz * 1.1 + rz * 1.15);
        const leftOpen =
            isAirOrLiquid(getBlockRegistryName(World.getBlockAt(lx, py, lz))) &&
            isAirOrLiquid(getBlockRegistryName(World.getBlockAt(lx, py + 1, lz)));
        const rightOpen =
            isAirOrLiquid(getBlockRegistryName(World.getBlockAt(rxp, py, rzp))) &&
            isAirOrLiquid(getBlockRegistryName(World.getBlockAt(rxp, py + 1, rzp)));

        let strafe = 0;
        if (leftOpen && !rightOpen) strafe = -1;
        else if (rightOpen && !leftOpen) strafe = 1;
        else if (leftOpen && rightOpen) {
            // Side away from chest center
            const cross = (chestX + 0.5 - px) * rx + (chestZ + 0.5 - pz) * rz;
            strafe = cross >= 0 ? -1 : 1;
        }

        // If chest is at feet height and there is headroom above it, hop right over it
        const canJumpOver =
            chestAtFeet &&
            !chestAtHead &&
            isAirOrLiquid(getBlockRegistryName(World.getBlockAt(chestX, py + 1, chestZ))) &&
            isAirOrLiquid(getBlockRegistryName(World.getBlockAt(chestX, py + 2, chestZ)));

        // Gently curve tunnel yaw around a chest that can't be jumped over
        if (!canJumpOver && strafe !== 0 && now >= this._protectedEscapeUntil) {
            this._targetBaseYaw = (((this._baseYaw + strafe * 16) % 360) + 540) % 360 - 180;
        }

        return { strafe, jump: canJumpOver };
    }

    _findBlockingChestForTunnel(px, py, pz) {
        // 1. If we're directly looking at an unopened chest while stalled, claim it immediately!
        try {
            const target = Player.lookingAt();
            if (target && isChestReg(getBlockRegistryName(target)) && typeof target.getX === 'function') {
                const cx = Math.floor(Number(target.getX()));
                const cy = Math.floor(Number(target.getY()));
                const cz = Math.floor(Number(target.getZ()));
                if (!this._openedChests.has(cx + ',' + cy + ',' + cz)) {
                    return { x: cx, y: cy, z: cz };
                }
            }
        } catch (error) {}

        // 2. Check for an unopened chest directly under/at our feet or blocking our body (within 1.5 blocks)
        const bx = Math.floor(px);
        const by = Math.floor(py);
        const bz = Math.floor(pz);
        let best = null;
        let bestDist = Infinity;
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (let dz = -1; dz <= 1; dz++) {
                    const cx = bx + dx;
                    const cy = by + dy;
                    const cz = bz + dz;
                    const key = cx + ',' + cy + ',' + cz;
                    if (this._openedChests.has(key)) continue;
                    const reg = getBlockRegistryName(World.getBlockAt(cx, cy, cz));
                    if (!isChestReg(reg)) continue;
                    const d = Math.hypot(cx + 0.5 - px, cy + 0.5 - py, cz + 0.5 - pz);
                    if (d <= 1.85 && d < bestDist) {
                        bestDist = d;
                        best = { x: cx, y: cy, z: cz };
                    }
                }
            }
        }
        return best;
    }

    _setKeysSafe(keys) {
        this._leftClickHeld = keys.leftclick === true;
        MovementController.setKeys(this._leases.movement, keys);
    }

    _releaseAllKeys() {
        this._leftClickHeld = false;
        MovementController.setKeys(this._leases.movement, {
            w: false,
            s: false,
            a: false,
            d: false,
            space: false,
            sprint: false,
            shift: false,
            leftclick: false,
        });
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this.state !== 'SPREE_TRAVELING') {
            if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) {
                this._leases.rotation = this.acquireRotation(40);
                if (!this._leases.rotation) return;
            }
            if (!this._leases.movement) {
                this._leases.movement = this.acquireMovement(40);
                if (!this._leases.movement) return;
            }
        }
        if (Client.isInGui() && !Client.isInChat()) {
            this._leftClickHeld = false;
            if (this._leases.movement) MovementController.stop(this._leases.movement);
            return;
        }
        if (this.requireCrystalHollows && WorldInfo.getArea() !== 'Crystal Hollows') {
            this._leftClickHeld = false;
            this._releasePath();
            if (this._leases.movement) MovementController.stop(this._leases.movement);
            if (!this._warnedArea) {
                this._warnedArea = true;
                this.message('&eNot in Crystal Hollows — paused until you enter Crystal Hollows.');
            }
            return;
        }
        this._warnedArea = false;

        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            if (this._leases.movement) this._releaseAllKeys();
            return;
        }

        const now = Date.now();

        // STRICT SINGLE-STATE-PER-TICK DISPATCH (never executes two states or right-clicks while holding left-click)

        // STATE A: USING_ABILITY (releases left-click first, waits 2 ticks, right-clicks once, pauses 3 ticks, then resumes)
        if (this.state === 'USING_ABILITY') {
            this._releaseAllKeys();
            if (this._abilityWaitTicks > 0) {
                this._abilityWaitTicks--;
                return;
            }
            if (this._abilityPhase === 0) {
                // Guaranteed left-click has been released for >= 2 ticks before right-clicking
                if (!this._leftClickHeld && !this._isLookingAtChest()) {
                    this._lastAbilityMs = now;
                    useHeldItem();
                }
                this._abilityPhase = 1;
                this._abilityWaitTicks = 3;
                return;
            }
            this._abilityPhase = 0;
            this.setState('TUNNELING');
            return;
        }

        // STATE A2: SPREE_TRAVELING (pathfind rapidly between logged chests before the 60s expiry, then loop back to tunneling)
        if (this.state === 'SPREE_TRAVELING') {
            if (!this.spreeMode || !this.openChests) {
                this._finishSpreeClaim(now);
                return;
            }
            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());

            // Validate current target or pick the next optimal chest from the spree queue
            if (this._spreeTarget) {
                const t = this._spreeTarget;
                const expired = now - t.spawnedAt > 59000 || now - this._spreeTargetSince > 9000;
                const nearLoaded = Math.hypot(t.x + 0.5 - px, t.z + 0.5 - pz) <= 48;
                const gone = nearLoaded && !isChestReg(getBlockRegistryName(World.getBlockAt(t.x, t.y, t.z)));
                if (t.failed || this._openedChests.has(t.key) || expired || gone) {
                    if (expired || t.failed) {
                        v6Log('PowderMacro', 'spree skip chest (' + t.x + ',' + t.y + ',' + t.z + ') reason=' + (t.failed ? 'failed' : 'expired'));
                        t.failed = true;
                    }
                    this._releasePath();
                    this._spreeTarget = null;
                }
            }

            if (!this._spreeTarget) {
                const next = this._pickNextSpreeChest(px, py, pz, now);
                if (!next) {
                    this._finishSpreeClaim(now);
                    return;
                }
                this._spreeTarget = next;
                this._spreeTargetSince = now;
            }

            const target = this._spreeTarget;
            const d = Math.hypot(target.x + 0.5 - px, target.y + 0.5 - (py + 1.2), target.z + 0.5 - pz);
            if (d <= 4.2) {
                this._releasePath();
                if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) {
                    this._leases.rotation = this.acquireRotation(40);
                }
                if (!this._leases.movement) {
                    this._leases.movement = this.acquireMovement(40);
                }
                this._activateChest(target);
                this._pauseTicks = Math.max(this._pauseTicks, 0);
                this.setState('CHEST_LOCKPICK');
                return;
            }

            if (!this._pathInFlight) {
                this.releaseRotation();
                this.releaseMovement();
                if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 42);
                if (this._pfToken) {
                    const pGen = ++this._pathGen;
                    this._pathInFlight = true;
                    const session = this.getSessionToken();
                    const goals = this._findStandableSpotsNear(target.x, target.y, target.z, 2);
                    const trackedTarget = target;
                    PathfinderService.findPath(this._pfToken, goals, { arrivalRadius: 1.4, sprint: true })
                        .then((res) => {
                            if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
                            const status = res && res.status ? String(res.status) : 'arrived';
                            if (status === 'cancelled') return;
                            const curD = Math.hypot(
                                trackedTarget.x + 0.5 - Number(Player.getX()),
                                trackedTarget.y + 0.5 - (Number(Player.getY()) + 1.2),
                                trackedTarget.z + 0.5 - Number(Player.getZ())
                            );
                            if (status !== 'arrived' && curD > 4.4) {
                                v6Log('PowderMacro', 'spree path ' + status + ' for (' + trackedTarget.x + ',' + trackedTarget.y + ',' + trackedTarget.z + ') d=' + curD.toFixed(1));
                                trackedTarget.failed = true;
                            } else if (curD <= 4.6) {
                                // Arrived close enough to hand off cleanly to CHEST_LOCKPICK (which steps closer & mines blockers)
                                this._releasePath();
                                if (!this._leases.rotation || !RotationController.isOwner(this._leases.rotation)) {
                                    this._leases.rotation = this.acquireRotation(40);
                                }
                                if (!this._leases.movement) {
                                    this._leases.movement = this.acquireMovement(40);
                                }
                                this._activateChest(trackedTarget);
                                this._pauseTicks = Math.max(this._pauseTicks, 0);
                                this.setState('CHEST_LOCKPICK');
                            } else {
                                // Path resolved 'arrived' but still too far from the chest — skip so it never loops
                                v6Log('PowderMacro', 'spree path arrived too far d=' + curD.toFixed(1) + ' -> skipping chest');
                                trackedTarget.failed = true;
                            }
                        })
                        .catch((err) => {
                            if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
                            v6Log('PowderMacro', 'spree path failed for (' + trackedTarget.x + ',' + trackedTarget.y + ',' + trackedTarget.z + '): ' + String(err || ''));
                            trackedTarget.failed = true;
                        })
                        .finally(() => {
                            if (pGen !== this._pathGen || !this.isSessionValid(session)) return;
                            this._pathInFlight = false;
                        });
                }
            }
            return;
        }

        // STATE B: CHEST_LOCKPICK (left-click ALWAYS released unless mining an obstructing block; GE20 right-click only after >= 2 clear ticks)
        if (this.state === 'CHEST_LOCKPICK') {
            if (!this.openChests || !this._activeChest) {
                this._releaseAllKeys();
                this._advanceAfterChest(now, 0);
                return;
            }
            const blk = World.getBlockAt(this._activeChest.x, this._activeChest.y, this._activeChest.z);
            const stillChest = isChestReg(getBlockRegistryName(blk));
            const timedOut = now - this._activeChestSince > this.chestTimeoutMs;
            if (!stillChest || timedOut) {
                v6Log('PowderMacro', 'chest exit (' + this._activeChest.x + ',' + this._activeChest.y + ',' + this._activeChest.z + ') reason=' + (stillChest ? 'timeout' : 'gone'));
                this._markChestOpened(this._activeChest);
                this._activeChest = null;
                this._chestAimTarget = null;
                this._chestParticleTarget = null;
                this._chestParticleAt = 0;
                if (!stillChest) this._chestsOpened++;
                this._releaseAllKeys();
                this._advanceAfterChest(now, this.greatExplorerClick ? 1 : 3);
                return;
            }

            if (this.chestDrillSwap) {
                this._swapToChestDrill(now);
            }
            this._chestTicks++;
            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());
            const cx = this._activeChest.x + 0.5;
            const cy = this._activeChest.y + 0.5;
            const cz = this._activeChest.z + 0.5;
            const hDist = Math.hypot(cx - px, cz - pz);

            const lookingAtChest = this._isLookingAtChest(this._activeChest);
            // If a mineable block (Hard Stone / Ore / Gemstone / Cobble) is obstructing our view of the chest, mine it out of the way!
            const shouldMineBlocker = !lookingAtChest && this._isBlockedViewToChest(this._activeChest, px, py, pz);
            if (shouldMineBlocker) {
                this._chestClearTicks = 0;
            } else {
                this._chestClearTicks++;
            }

            let moveW = false;
            let moveS = false;
            let moveA = false;
            let moveD = false;

            if (lookingAtChest) {
                this._chestMoveHold = null;
                // Only step forward if we're out of comfortable click/lockpick reach
                if (hDist > 3.8 && !this._hasHazardAhead(Math.atan2(-(cx - px), cz - pz) * (180 / Math.PI), 2, false)) {
                    moveW = true;
                }
            } else {
                // Chest is NOT viewable: reposition (W/A/S/D) to a clear line-of-sight vantage point around corners/ledges
                const visMove = !shouldMineBlocker && this._chestTicks >= 2
                    ? this._pickChestVisibilityMove(this._activeChest, px, py, pz)
                    : null;
                if (visMove) {
                    moveW = visMove.w;
                    moveS = visMove.s;
                    moveA = visMove.a;
                    moveD = visMove.d;
                } else if (hDist > 3.2 && !this._hasHazardAhead(Math.atan2(-(cx - px), cz - pz) * (180 / Math.PI), 2, false)) {
                    moveW = true;
                }
            }

            this._setKeysSafe({
                w: moveW,
                s: moveS,
                a: moveA,
                d: moveD,
                sprint: false,
                shift: false,
                leftclick: shouldMineBlocker,
            });

            // With GE20 enabled (or while mining an obstructing block), ALWAYS aim dead-center at the chest hitbox (y + 0.44)
            const hasParticle = !this.greatExplorerClick && !shouldMineBlocker && this._chestParticleTarget && now - this._chestParticleAt < 1800;
            this._chestAimTarget = hasParticle ? this._chestParticleTarget : { x: cx, y: this._activeChest.y + 0.44, z: cz };

            // Optimistic Great Explorer 20 instant-open right-click: right-click ONCE while looking right at the chest,
            // immediately mark opened, and return to tunneling (or chain directly to the next chest) with zero server wait!
            // When Chest Drill Swap is enabled, enforce a realistic human settle delay after swapping before sniping the chest.
            const minClearTicks = this.chestDrillSwap ? 5 : 2;
            const drillSwapSettled = !this.chestDrillSwap || now - this._chestDrillSwappedAt >= 260;
            if (
                this.greatExplorerClick &&
                !shouldMineBlocker &&
                !this._leftClickHeld &&
                drillSwapSettled &&
                this._chestClearTicks >= minClearTicks &&
                hDist <= 4.2 &&
                now - this._lastChestClickAt > 250 &&
                lookingAtChest
            ) {
                this._lastChestClickAt = now;
                MovementController.rightClick(this._leases.movement);
                v6Log('PowderMacro', 'GE20 optimistic click (' + this._activeChest.x + ',' + this._activeChest.y + ',' + this._activeChest.z + ')');
                this._markChestOpened(this._activeChest);
                this._activeChest = null;
                this._chestAimTarget = null;
                this._chestParticleTarget = null;
                this._chestParticleAt = 0;
                this._chestsOpened++;
                this._lastProgressAt = now;
                this._varyEllipsePattern();
                this._advanceAfterChest(now, 0);
            }
            return;
        }

        // STATE C: RETURNING (smooth relaxed ease back into tunnel; left-click released while turning)
        if (this.state === 'RETURNING') {
            this._releaseAllKeys();
            if (this.openChests) {
                if (this.spreeMode && !this._spreeClaiming) {
                    this._scanAndLogSpreeChests(now);
                    if (this._shouldStartSpreeClaim(now)) {
                        this._returnStartedAt = 0;
                        this._startSpreeClaim(now);
                        return;
                    }
                } else {
                    const found = this._activeChest || this._findNearbyChest();
                    if (found) {
                        if (!this._activeChest) this._activateChest(found);
                        this._returnStartedAt = 0;
                        this._pauseTicks = Math.max(this._pauseTicks, 1);
                        this.setState('CHEST_LOCKPICK');
                        return;
                    }
                }
            } else if (this._activeChest) {
                this._activeChest = null;
            }
            // Hard tick-level safety net so RETURNING can never deadlock even if _render skips frames
            if (!this._returnStartedAt) {
                this._returnStartedAt = now;
            } else if (now - this._returnStartedAt > 650) {
                v6Log('PowderMacro', 'RETURNING timeout fallback -> TUNNELING');
                this._returnStartedAt = 0;
                this._syncEllipsePhase();
                this.setState('TUNNELING');
            }
            return;
        }

        // STATE C2: SEEKING_WALL (in an open cave with no Hard Stone in reach -> stop swinging at air and walk cleanly into the nearest Hard Stone wall!)
        if (this.state === 'SEEKING_WALL') {
            if (this.openChests) {
                if (this.spreeMode && !this._spreeClaiming) {
                    this._spreeScanTick = (this._spreeScanTick || 0) + 1;
                    if (this._spreeScanTick % 4 === 0) this._scanAndLogSpreeChests(now);
                    if (this._shouldStartSpreeClaim(now)) {
                        this._startSpreeClaim(now);
                        return;
                    }
                } else {
                    const found = this._activeChest || this._findNearbyChest();
                    if (found) {
                        if (!this._activeChest) this._activateChest(found);
                        this._releaseAllKeys();
                        this._pauseTicks = Math.max(this._pauseTicks, 1);
                        this.setState('CHEST_LOCKPICK');
                        return;
                    }
                }
            }
            if (this._hasMineableAhead(this._baseYaw, 4)) {
                this._airWalkTicks = 0;
                this._syncEllipsePhase();
                this.setState('TUNNELING');
                return;
            }
            const sx = Number(Player.getX());
            const sz = Number(Player.getZ());
            if (!this._seekPos || Math.hypot(sx - this._seekPos.x, sz - this._seekPos.z) >= 0.4) {
                this._seekPos = { x: sx, z: sz };
                this._seekProgressAt = now;
            }
            const stalled = now - this._seekProgressAt;
            // Pushing this way goes nowhere: rule it out for a while.
            if (stalled > 1500) {
                this._deadYaws.push({ yaw: this._baseYaw, until: now + 15000 });
                this._seekProgressAt = now;
            }
            if (stalled > 1500 || this._hasHazardAhead(this._baseYaw, 2, true) || now - this._wallSeekSince > 3500) {
                this._baseYaw = this._pickBestWallYaw(this._baseYaw);
                this._targetBaseYaw = this._baseYaw;
                this._wallSeekSince = now;
            }
            this._setKeysSafe({
                w: true,
                s: false,
                a: false,
                d: false,
                space: stalled > 300,
                sprint: !this.holdShift,
                shift: false,
                leftclick: false,
            });
            return;
        }

        // STATE D: TUNNELING (check transitions first — if transitioning, release left-click and return immediately!)
        if (this.state !== 'TUNNELING') {
            this.setState('TUNNELING');
            return;
        }

        if (this.openChests) {
            if (this.spreeMode && !this._spreeClaiming) {
                this._spreeScanTick = (this._spreeScanTick || 0) + 1;
                if (this._spreeScanTick % 4 === 0) {
                    this._scanAndLogSpreeChests(now);
                }
                if (this._shouldStartSpreeClaim(now)) {
                    this._startSpreeClaim(now);
                    return;
                }
            } else {
                const found = this._activeChest || this._findNearbyChest();
                if (found) {
                    if (!this._activeChest) this._activateChest(found);
                    this._releaseAllKeys();
                    this._pauseTicks = Math.max(this._pauseTicks, this.greatExplorerClick ? 1 : 2);
                    this.setState('CHEST_LOCKPICK');
                    return;
                }
            }
        }

        // Open-cave guard: if walking through empty air with no Hard Stone ahead for >0.5s, stop swinging at air and run to the nearest Hard Stone wall!
        if (this._hasMineableAhead(this._baseYaw, 5)) {
            this._airWalkTicks = 0;
        } else {
            this._airWalkTicks++;
            if (this._airWalkTicks >= 10) {
                this._airWalkTicks = 0;
                this._baseYaw = this._pickBestWallYaw(this._baseYaw);
                this._targetBaseYaw = this._baseYaw;
                this._releaseAllKeys();
                v6Log('PowderMacro', 'open cave -> seeking Hard Stone wall yaw=' + Math.round(this._baseYaw));
                this._startSeeking(now);
                return;
            }
        }

        if (this.autoAbility && now - this._lastAbilityMs > 5000 && !this._isLookingAtChest()) {
            const ability = String(WorldInfo.getPickaxeAbilityStatus() || '').toLowerCase();
            if (ability.includes('available') || ability.includes('ready')) {
                this._releaseAllKeys();
                this._abilityPhase = 0;
                this._abilityWaitTicks = 2;
                this.setState('USING_ABILITY');
                return;
            }
        }

        // Continuous live dense-stone path steering: smoothly curve into the densest Hard Stone ahead every 4 ticks
        // (paused for 3s after escaping a protected "magical force" structure so we don't curve back into it)
        this._steerCheckTick = (this._steerCheckTick || 0) + 1;
        if (this._steerCheckTick % 4 === 0 && now >= this._protectedEscapeUntil) {
            this._updateDenseStoneSteering();
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());

        this._walked.add(cellKey(px, pz));

        const blockedAhead = now - (this._lastTurnMs || 0) > 1500 && this._hasHazardAhead(this._baseYaw, 2, true);
        if (blockedAhead) {
            this._lastTurnMs = now;
            this._baseYaw = this._pickBestWallYaw(this._baseYaw);
            this._targetBaseYaw = this._baseYaw;
            const centerPitch = this.useStartingPitch ? this._basePitch : this.tunnelPitch;
            this._savedRotation = { yaw: this._baseYaw + this.sweepWidth * 0.5, pitch: centerPitch };
            this._releaseAllKeys();
            this._lastProgressAt = now;
            v6Log('PowderMacro', 'hazard turn -> yaw=' + Math.round(this._baseYaw));
            this._enterReturning(now);
            return;
        }

        if (!this._lastProgressPos) {
            this._lastProgressPos = { x: px, y: py, z: pz };
            this._lastProgressAt = now;
        } else {
            const moved = Math.hypot(px - this._lastProgressPos.x, pz - this._lastProgressPos.z);
            if (moved >= 0.4) {
                this._lastProgressPos = { x: px, y: py, z: pz };
                this._lastProgressAt = now;
            } else if (this.spreeMode && !this._spreeClaiming && this.openChests && now - this._lastProgressAt > 550) {
                // If a chest below us or directly in front of us is blocking movement during Spree Mode, just claim it out of the way!
                const blockerChest = this._findBlockingChestForTunnel(px, py, pz);
                if (blockerChest) {
                    v6Log('PowderMacro', 'spree quick-claim blocking chest (' + blockerChest.x + ',' + blockerChest.y + ',' + blockerChest.z + ')');
                    this._activateChest(blockerChest);
                    this._releaseAllKeys();
                    this._lastProgressAt = now;
                    this._pauseTicks = Math.max(this._pauseTicks, this.greatExplorerClick ? 0 : 1);
                    this.setState('CHEST_LOCKPICK');
                    return;
                }
            }
            if (moved < 0.4 && now - this._lastProgressAt > 1800) {
                this._lastTurnMs = now;
                this._stuckSteerDir = -this._stuckSteerDir;
                this._baseYaw = this._pickBestWallYaw(this._baseYaw);
                this._targetBaseYaw = this._baseYaw;
                this._varyEllipsePattern();
                this._stuckSteerUntil = now + 450;
                this._backUpUntil = now + 350;
                const centerPitch = (this.useStartingPitch ? this._basePitch : this.tunnelPitch) + this._ellipsePitchOffset;
                this._savedRotation = { yaw: this._baseYaw + this.sweepWidth, pitch: Math.max(-45, Math.min(this.maxPitch, centerPitch)) };
                this._releaseAllKeys();
                this._lastProgressAt = now;
                v6Log('PowderMacro', 'stuck recovery -> yaw=' + Math.round(this._baseYaw));
                this._enterReturning(now);
                return;
            }
        }

        if (now < this._backUpUntil) {
            this._setKeysSafe({
                w: false,
                s: true,
                a: false,
                d: false,
                sprint: false,
                shift: false,
                leftclick: false,
            });
            return;
        }

        const steeringAround = now < this._stuckSteerUntil;
        const chestAvoid = this._computeChestAvoidance(now);
        const centerNudge = steeringAround || chestAvoid.strafe !== 0 ? 0 : this._computeTunnelCenterNudge(now);
        const safeToMine = !this._isLookingBelowFeetY();
        this._setKeysSafe({
            w: true,
            s: false,
            a: (steeringAround && this._stuckSteerDir < 0) || chestAvoid.strafe < 0 || centerNudge < 0,
            d: (steeringAround && this._stuckSteerDir > 0) || chestAvoid.strafe > 0 || centerNudge > 0,
            space: chestAvoid.jump,
            sprint: this.sprintWhileTunneling && !this.holdShift,
            shift: this.holdShift,
            leftclick: safeToMine,
        });
    }

    onNewSession() {
        this._chestsOpened = 0;
    }

    getHudMetrics(elapsedMs) {
        const hours = Math.max(1000, Number(elapsedMs) || 1000) / 3600000;
        const opened = Number(this._chestsOpened || 0);
        const rate = elapsedMs >= 4000 ? Math.round(opened / hours) : 0;
        const rows = [{ label: 'Chests', value: opened + (rate > 0 ? ' (' + rate + '/hr)' : '') }];
        if (this.spreeMode) {
            const qLen = Array.isArray(this._spreeQueue) ? this._spreeQueue.length : 0;
            rows.push({ label: 'Spree Queue', value: qLen + ' queued' });
        }
        return rows;
    }

    _render() {
        if (!isWorldReady()) return;
        const now = Date.now();
        const dtSec = this._lastRenderMs ? (now - this._lastRenderMs) / 1000 : 0.016;
        this._lastRenderMs = now;

        // Unified C1 continuous-velocity aim driver: glides smoothly across tunneling, chest aiming, hotbar swaps, and return with zero hard stops!
        if (this.state === 'SPREE_TRAVELING' || (Client.isInGui() && !Client.isInChat())) {
            const curYaw = Number(Player.getYaw());
            const curPitch = Number(Player.getPitch());
            const safeDt = Math.max(0.008, Math.min(0.05, dtSec || 0.016));
            const dY = (((curYaw - this._lastTrackedYaw) % 360) + 540) % 360 - 180;
            const dP = curPitch - this._lastTrackedPitch;
            if (this.state === 'SPREE_TRAVELING') {
                // Inherit Pathfinder's live angular momentum so SPREE_TRAVELING -> CHEST_LOCKPICK has zero kink
                this._aimYawVel = Math.max(-240, Math.min(240, this._aimYawVel * 0.65 + (dY / safeDt) * 0.35));
                this._aimPitchVel = Math.max(-180, Math.min(180, this._aimPitchVel * 0.65 + (dP / safeDt) * 0.35));
            } else {
                this._aimYawVel = 0;
                this._aimPitchVel = 0;
            }
            this._lastTrackedYaw = curYaw;
            this._lastTrackedPitch = curPitch;
        } else {
            if (this.state === 'CHEST_LOCKPICK' && this._activeChest) {
                this._updateChestRotation(dtSec);
            } else if (this.state === 'RETURNING') {
                this._updateReturnRotation(dtSec);
            } else if (this.state === 'SEEKING_WALL') {
                this._updateWallSeekRotation(dtSec);
            } else if (this.state === 'TUNNELING') {
                this._updateEllipseRotation(dtSec);
            }
            // Instant per-frame floor protection while tunneling: never hold left-click on any block below your Y level
            if (this.state === 'TUNNELING' && this._leases.movement && this._isLookingBelowFeetY()) {
                MovementController.setKey(this._leases.movement, 'leftclick', false);
            }
        }
        if (!this.renderChestBox) return;
        if (this.spreeMode && this._spreeQueue.length > 0) {
            const queuedPts = [];
            const activeKey = this._activeChest ? this._chestKey(this._activeChest) : this._spreeTarget ? this._spreeTarget.key : '';
            for (let i = 0; i < this._spreeQueue.length; i++) {
                const c = this._spreeQueue[i];
                if (c.key === activeKey) continue;
                queuedPts.push(new MCVec3(c.x + 0.5, c.y + 0.44, c.z + 0.5));
            }
            if (queuedPts.length > 0) {
                EliteVisuals.drawGlowBox(queuedPts, 0.88, 0.88, 0.88, {
                    overrideRgb: [251, 146, 60],
                    lineWidth: 1.8,
                    esp: true,
                });
            }
            if (this._spreeTarget && !this._activeChest) {
                const st = this._spreeTarget;
                EliteVisuals.drawGlowBox([new MCVec3(st.x + 0.5, st.y + 0.44, st.z + 0.5)], 0.9, 0.9, 0.9, {
                    overrideRgb: [250, 204, 21],
                    lineWidth: 2.4,
                    esp: true,
                });
            }
        }
        if (!this._activeChest) return;
        const chestCenter = new MCVec3(this._activeChest.x + 0.5, this._activeChest.y + 0.44, this._activeChest.z + 0.5);
        EliteVisuals.drawGlowBox([chestCenter], 0.88, 0.88, 0.88, {
            overrideRgb: [250, 204, 21],
            lineWidth: 2.2,
            esp: false,
        });
        if (!this.greatExplorerClick && this._chestParticleTarget && now - this._chestParticleAt < 1800) {
            const p = this._chestParticleTarget;
            EliteVisuals.drawGlowBox([new MCVec3(p.x, p.y, p.z)], 0.22, 0.22, 0.22, {
                overrideRgb: [56, 217, 245],
                lineWidth: 1.8,
                core: true,
                esp: false,
            });
        }
    }
}

export const PowderMacro = new PowderMacroModule();
