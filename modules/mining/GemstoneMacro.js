// V6 GemstoneMacro: traverses saved gemstone route waypoints via FastEtherwarpService / PathfinderService
// and mines veins with switchable BlockPicker algorithms and pane/full-block preferences.

import { BaseProfile } from '../../config/BaseProfile';
import {
    ClientboundLevelParticlesPacket,
    MCVec3,
    getItemLore,
    getLevelParticleData,
    isWorldReady,
    useHeldItem
} from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { FastEtherwarpService } from '../../navigation/FastEtherwarpService';
import { PathfinderService } from '../../navigation/PathfinderService';
import { BlockPicker, MODULE_AIM_POINT_OPTIONS, MODULE_BLOCK_PICK_OPTIONS } from '../../services/BlockPicker';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';
import { RouteWalker } from '../skills/RouteWalker';

const GEM_COLOR = new RenderColor(232, 121, 249, 210);
const PRECISION_COLOR = new RenderColor(74, 222, 128, 230);
const PANE_MODES = ['Both (Equal)', 'Full Blocks First', 'Panes First', 'Full Blocks Only'];

function findBlueCheeseHotbarSlot() {
    try {
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
        for (let slot = 0; slot < 9; slot++) {
            const stack = inv.getStackInSlot(slot);
            if (!stack) continue;
            const lore = getItemLore(stack);
            for (let j = 0; j < lore.length; j++) {
                if (String(lore[j] || '').toLowerCase().includes('blue cheese')) return slot;
            }
        }
    } catch (error) {}
    return -1;
}

const GEMSTONE_COLOR_PREFIX = {
    peridot: 'minecraft:green_stained_glass',
    aquamarine: 'minecraft:blue_stained_glass',
    onyx: 'minecraft:black_stained_glass',
    citrine: 'minecraft:brown_stained_glass',
    ruby: 'minecraft:red_stained_glass',
    amber: 'minecraft:orange_stained_glass',
    topaz: 'minecraft:yellow_stained_glass',
    jade: 'minecraft:lime_stained_glass',
    sapphire: 'minecraft:light_blue_stained_glass',
    amethyst: 'minecraft:purple_stained_glass',
    jasper: 'minecraft:magenta_stained_glass',
    opal: 'minecraft:white_stained_glass',
};

function getBlockReg(block) {
    if (!block) return '';
    try {
        const t = block.type || (typeof block.getType === 'function' ? block.getType() : null);
        if (!t || typeof t.getRegistryName !== 'function') return '';
        return String(t.getRegistryName() || '').toLowerCase();
    } catch (error) {
        return '';
    }
}

class GemstoneMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Gemstone Macro',
            subcategory: 'Mining',
            description: 'Moves along a saved route and mines the gemstones at each stop.',
            tooltip: 'Load a route with /v6route load <name> first.',
            theme: '#e879f9',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.pickAlgorithm = 'Global Default';
        this.aimPointMode = 'Global Default';
        this.paneMode = 'Both (Equal)';
        this.useEtherwarp = true;
        this.reach = 4.5;
        this.dwellTicks = 4;
        this.autoAbility = true;
        this.blueCheeseSwap = true;
        this.precisionMiner = true;
        this.requireLOS = true;
        this.rotSpeedMult = 1.0;
        this.stallTimeoutTicks = 65;
        this.renderTarget = true;

        this._wpIndex = 0;
        this._moving = false;
        this._dwellLeft = 0;
        this._targetBlock = null;
        this._targetTicks = 0;
        this._lastBroken = null;
        this._lastAbilityMs = 0;
        this._abilityStage = 0; // 0=idle, 1=wait/swap, 2=rightclick, 3=restore
        this._abilityPrevSlot = -1;
        this._abilityBcSlot = -1;
        this._precisionAim = null;
        this._failedBlocks = new Map();
        this._pfToken = null;
        this._ewToken = null;
        this._targetGemstone = null;

        this.addDropdown('Block Picker', MODULE_BLOCK_PICK_OPTIONS, 0, (_i, lbl) => {
            this.pickAlgorithm = String(lbl || 'Global Default');
            this._targetBlock = null;
        }, 'Block selection algorithm override for Gemstone veins.');
        this.addDropdown('Aim Point Mode', MODULE_AIM_POINT_OPTIONS, 0, (_i, lbl) => (this.aimPointMode = String(lbl || 'Global Default')), 'Aim target point on each Gemstone block.');
        this.addDropdown('Glass / Pane Priority', PANE_MODES, 0, (_i, lbl) => {
            this.paneMode = String(lbl || 'Both (Equal)');
            this._targetBlock = null;
        }, 'Choose whether to mine full glass blocks, panes, or prioritize one first.');
        this.addSlider('Mine Reach', 3.0, 5.5, 4.5, (v) => (this.reach = Math.max(3, Math.min(5.5, Number(v) || 4.5))), 'Maximum gemstone mining reach in blocks.', { decimals: 1 });
        this.addSlider('Rotation Speed Mult', 0.5, 2.5, 1.0, (v) => (this.rotSpeedMult = Math.max(0.5, Math.min(2.5, Number(v) || 1.0))), 'How fast the Gemstone Macro turns, against the usual speed.', { decimals: 2 });
        this.addSlider('Waypoint Settle (ticks)', 0, 20, 4, (v) => (this.dwellTicks = Math.max(0, Math.min(20, Math.floor(Number(v) || 0)))), 'Ticks to pause after arriving at a waypoint before moving on if empty.');
        this.addToggle('Etherwarp Between Nodes', (v) => (this.useEtherwarp = !!v), 'Use FastEtherwarpService instead of walking between waypoints.', true);
        this.addToggle('Auto Pickaxe Ability', (v) => (this.autoAbility = !!v), 'Triggers pickaxe ability cleanly (2-tick release -> right-click) when ready.', true);
        this.addToggle('Blue Cheese Omelette Swap', (v) => (this.blueCheeseSwap = !!v), 'Swaps to a hotbar item with Blue Cheese Goblin Omelette before activating pickaxe ability, then swaps back.', true);
        this.addToggle('Precision Miner', (v) => (this.precisionMiner = !!v), 'Aims at Precision Miner CRIT particles on the active gemstone.', true);
        this.addToggle('Require Line of Sight', (v) => (this.requireLOS = !!v), 'Only mines gemstones with direct raycast line of sight.', true);
        this.addToggle('Render Target Box', (v) => (this.renderTarget = !!v), 'Draws a wireframe box around the targeted Gemstone.', true);

        this.on('tick', () => this._onTick());
        this.packetInbox(
            ClientboundLevelParticlesPacket,
            (packet) => getLevelParticleData(packet),
            (data) => this._onParticle(data)
        );
        this.render3D(() => this._render());
    }

    setTargetGemstone(name) {
        const key = String(name || '').trim().toLowerCase();
        this._targetGemstone = GEMSTONE_COLOR_PREFIX[key] ? key : null;
        this._targetBlock = null;
        this._lastBroken = null;
    }

    onEnable() {
        const managed = !!this.parentOwner;
        if (!managed && (!RouteWalker.waypoints || RouteWalker.waypoints.length === 0)) {
            this.message('&cNo waypoints loaded. Add or load a route with /v6route first.');
            this.abort('no_route');
            return;
        }
        this._wpIndex = 0;
        this._moving = false;
        this._dwellLeft = 0;
        this._targetBlock = null;
        this._targetTicks = 0;
        this._lastBroken = null;
        this._abilityStage = 0;
        this._abilityPrevSlot = -1;
        this._abilityBcSlot = -1;
        this._precisionAim = null;
        this._failedBlocks.clear();
        this.requestUngrab();
        this.setState('MINING');
        if (!managed) {
            this.message('&aEnabled (' + RouteWalker.waypoints.length + ' waypoints | ' + BlockPicker.resolveAlgorithm(this.pickAlgorithm) + ')');
        }
    }

    onDisable() {
        const managed = !!this.parentOwner;
        this._moving = false;
        this._targetBlock = null;
        this._targetTicks = 0;
        this._lastBroken = null;
        this._abilityStage = 0;
        this._precisionAim = null;
        this._failedBlocks.clear();
        this._targetGemstone = null;
        this.releaseHotbar(false);
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        if (this._ewToken) {
            FastEtherwarpService.release(this._ewToken);
            this._ewToken = null;
        }
        if (!managed) this.message('&cDisabled');
    }

    _isGemBlock(reg) {
        if (!reg) return false;
        if (this._targetGemstone) {
            const prefix = GEMSTONE_COLOR_PREFIX[this._targetGemstone];
            if (prefix) {
                if (reg === prefix + '_pane') return this.paneMode !== 'Full Blocks Only';
                return reg === prefix;
            }
        }
        if (reg.includes('stained_glass_pane')) return this.paneMode !== 'Full Blocks Only';
        return reg.includes('stained_glass');
    }

    _onParticle(data) {
        if (!this.precisionMiner || !this._targetBlock || !data) return;
        const pStr = String(data.particleType || data.particle || '').toLowerCase();
        if (!pStr.includes('crit') && !pStr.includes('happy_villager')) return;
        const px = Number(data.x);
        const py = Number(data.y);
        const pz = Number(data.z);
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
        const tb = this._targetBlock;
        if (Math.abs(px - (tb.x + 0.5)) <= 0.75 && Math.abs(py - (tb.y + 0.5)) <= 0.75 && Math.abs(pz - (tb.z + 0.5)) <= 0.75) {
            this._precisionAim = { x: px, y: py, z: pz, tx: tb.x, ty: tb.y, tz: tb.z, expiresAt: Date.now() + 900 };
        }
    }

    _pruneFailedBlocks(now) {
        this._failedBlocks.forEach((until, key) => {
            if (until <= now) this._failedBlocks.delete(key);
        });
    }

    _findBestGem() {
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const bx = Math.floor(px);
        const by = Math.floor(py);
        const bz = Math.floor(pz);
        const r = Math.ceil(this.reach);
        const blocks = World.getBlocksInBox(bx - r, by - 2, bz - r, bx + r, by + r + 1, bz + r);
        if (!blocks) return null;

        // In standalone route mode, prioritize gemstones obstructing the line to the next waypoint
        let nextWp = null;
        if (!this.parentOwner && RouteWalker.waypoints && RouteWalker.waypoints.length > 1) {
            nextWp = RouteWalker.waypoints[(this._wpIndex + 1) % RouteWalker.waypoints.length];
        }

        const now = Date.now();
        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        const candidates = [];
        for (let i = 0; i < len; i++) {
            const b = isIndexed ? blocks[i] : blocks.get(i);
            if (!b) continue;
            const reg = getBlockReg(b);
            if (!this._isGemBlock(reg)) continue;
            const fx = Math.floor(b.x);
            const fy = Math.floor(b.y);
            const fz = Math.floor(b.z);
            if ((this._failedBlocks.get(fx + ',' + fy + ',' + fz) || 0) > now) continue;

            const isPane = reg.includes('stained_glass_pane');
            let bonus = 0;
            if (this.paneMode === 'Full Blocks First' && !isPane) bonus = 8;
            else if (this.paneMode === 'Panes First' && isPane) bonus = 8;

            if (nextWp) {
                const vx = Number(nextWp.x) + 0.5 - px;
                const vy = Number(nextWp.y) + 1.2 - (py + 1.62);
                const vz = Number(nextWp.z) + 0.5 - pz;
                const vLenSq = vx * vx + vy * vy + vz * vz;
                if (vLenSq > 4) {
                    const ux = fx + 0.5 - px;
                    const uy = fy + 0.5 - (py + 1.62);
                    const uz = fz + 0.5 - pz;
                    const t = Math.max(0, Math.min(1, (ux * vx + uy * vy + uz * vz) / vLenSq));
                    const perpDist = Math.hypot(ux - vx * t, uy - vy * t, uz - vz * t);
                    if (perpDist <= 1.25) bonus += 14;
                }
            }
            candidates.push({ x: fx, y: fy, z: fz, bonus });
        }
        if (candidates.length === 0) return null;

        return BlockPicker.pickBlock(candidates, {
            algorithm: this.pickAlgorithm,
            aimPointMode: this.aimPointMode === 'Global Default' ? 'Visible Face' : this.aimPointMode,
            reach: this.reach,
            lastBlock: this._lastBroken,
            requireLineOfSight: this.requireLOS ? true : undefined,
        });
    }

    _onTick() {
        if (!isWorldReady() || this._moving || Client.isInGui()) return;
        const now = Date.now();
        this._pruneFailedBlocks(now);

        // Clean multi-tick pickaxe ability + optional Blue Cheese Goblin Omelette swap (never clicks same tick as left-click)
        if (this._abilityStage > 0) {
            if (this._leases.movement) MovementController.setKey(this._leases.movement, 'leftclick', false);
            if (this._abilityStage === 1) {
                if (this._abilityBcSlot >= 0 && Player.getHeldItemIndex() !== this._abilityBcSlot) {
                    const hb = this._leases.hotbar || this.acquireHotbar(48);
                    if (hb) HotbarController.selectSlot(hb, this._abilityBcSlot);
                }
                this._abilityStage = 2;
                return;
            }
            if (this._abilityStage === 2) {
                if (this._leases.movement) useHeldItem();
                this._lastAbilityMs = now;
                this._abilityStage = this._abilityBcSlot >= 0 ? 3 : 0;
                return;
            }
            if (this._abilityStage === 3) {
                if (this._abilityPrevSlot >= 0 && Player.getHeldItemIndex() !== this._abilityPrevSlot) {
                    const hb = this._leases.hotbar || this.acquireHotbar(48);
                    if (hb) HotbarController.selectSlot(hb, this._abilityPrevSlot);
                }
                this.releaseHotbar(false);
                this._abilityStage = 0;
                this._abilityBcSlot = -1;
                this._abilityPrevSlot = -1;
                return;
            }
        }

        if (this.autoAbility && this._leases.movement && now - this._lastAbilityMs > 5000) {
            const ability = String(WorldInfo.getPickaxeAbilityStatus() || '').toLowerCase();
            if (ability.includes('available') || ability.includes('ready')) {
                MovementController.setKey(this._leases.movement, 'leftclick', false);
                this._abilityPrevSlot = Player.getHeldItemIndex();
                const bcSlot = this.blueCheeseSwap ? findBlueCheeseHotbarSlot() : -1;
                this._abilityBcSlot = bcSlot >= 0 && bcSlot !== this._abilityPrevSlot ? bcSlot : -1;
                this._abilityStage = 1;
                return;
            }
        }

        if (this._targetBlock) {
            const reg = getBlockReg(World.getBlockAt(this._targetBlock.x, this._targetBlock.y, this._targetBlock.z));
            if (!this._isGemBlock(reg)) {
                this._lastBroken = this._targetBlock;
                this._targetBlock = null;
                this._targetTicks = 0;
                this._precisionAim = null;
            } else {
                this._targetTicks++;
                if (this._targetTicks >= this.stallTimeoutTicks) {
                    this._failedBlocks.set(this._targetBlock.x + ',' + this._targetBlock.y + ',' + this._targetBlock.z, now + 3500);
                    this._targetBlock = null;
                    this._targetTicks = 0;
                    this._precisionAim = null;
                }
            }
        }
        if (!this._targetBlock) {
            this._targetBlock = this._findBestGem();
            this._targetTicks = 0;
            this._precisionAim = null;
        }

        if (this._targetBlock) {
            this.setState('MINING_VEIN');
            const rotTok = this._leases.rotation || this.acquireRotation(40);
            const movTok = this._leases.movement || this.acquireMovement(40);
            if (rotTok) {
                let aim = this._targetBlock.aimPoint || BlockPicker.resolveAimPoint(this._targetBlock, this.aimPointMode === 'Global Default' ? 'Visible Face' : this.aimPointMode);
                if (
                    this.precisionMiner &&
                    this._precisionAim &&
                    this._precisionAim.expiresAt > now &&
                    this._precisionAim.tx === this._targetBlock.x &&
                    this._precisionAim.ty === this._targetBlock.y &&
                    this._precisionAim.tz === this._targetBlock.z
                ) {
                    aim = this._precisionAim;
                }
                RotationController.updateVector(rotTok, aim, {
                    speed: BaseProfile.getRotationSpeed() * this.rotSpeedMult,
                    glide: 23, // from gem to gem in one swing
                    smooth: true,
                    deadzone: 0.45,
                    continuous: true,
                });
            }
            if (movTok) MovementController.setKey(movTok, 'leftclick', true);
            return;
        }

        // Managed mode (e.g. driven by GlaciteCommissionMacro): release left-click and report SCANNING
        // so the parent macro handles relocating to the next vein.
        if (this.parentOwner) {
            if (this._leases.movement) MovementController.setKey(this._leases.movement, 'leftclick', false);
            this.setState('SCANNING');
            return;
        }

        if (this._dwellLeft > 0) {
            this._dwellLeft--;
            return;
        }

        // Vein cleared -> move to next waypoint
        this.releaseMovement();
        this.releaseRotation();
        const wps = RouteWalker.waypoints;
        if (!wps || wps.length === 0) return;

        this._wpIndex = (this._wpIndex + 1) % wps.length;
        const nextWp = wps[this._wpIndex];
        const session = this.getSessionToken();
        const runId = (this._moveRunId = (this._moveRunId || 0) + 1);
        this._moving = true;
        this.setState('MOVING_WAYPOINT');

        const wpDist = Math.hypot(
            Number(nextWp.x) - Number(Player.getX()),
            Number(nextWp.y) - Number(Player.getY()),
            Number(nextWp.z) - Number(Player.getZ())
        );

        // Don't etherwarp between nearby gemstone nodes (< 22 blocks) — walk smoothly instead
        if (this.useEtherwarp && wpDist >= 22) {
            if (!this._ewToken) this._ewToken = FastEtherwarpService.acquire(this.name, 45);
            if (!this._ewToken) {
                this._moving = false;
                return;
            }
            FastEtherwarpService.findPath(this._ewToken, nextWp)
                .catch(() => {})
                .finally(() => {
                    if (runId !== this._moveRunId || !this.isSessionValid(session)) return;
                    this._moving = false;
                    this._dwellLeft = this.dwellTicks;
                });
            return;
        }

        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 45);
        if (!this._pfToken) {
            this._moving = false;
            return;
        }
        PathfinderService.findPath(this._pfToken, nextWp)
            .catch(() => {})
            .finally(() => {
                if (runId !== this._moveRunId || !this.isSessionValid(session)) return;
                this._moving = false;
                this._dwellLeft = this.dwellTicks;
            });
    }

    _render() {
        if (!this.renderTarget || !this._targetBlock || !isWorldReady()) return;
        EliteVisuals.drawSmoothTargetBox('gemstone_target', this._targetBlock.x, this._targetBlock.y, this._targetBlock.z, {
            overrideRgb: [232, 121, 249],
        });
    }
}

export const GemstoneMacro = new GemstoneMacroModule();
