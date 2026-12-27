// V6 ScathaMacro: mines a straight 1x2 bedrock-level tunnel in Crystal Hollows & attacks spawned Worms/Scathas.

import { BaseProfile } from '../../config/BaseProfile';
import { getChatEventText, isWorldReady, stripFormatting, useHeldItem } from '../../core/Compat';
import { humanMs } from '../../core/Humanize';
import { ModuleBase } from '../../core/Lifecycle';
import { MovementController, RotationController } from '../../core/Navigation';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';

const DIR_OPTIONS = ['Auto (Snap Facing)', 'South (0°)', 'West (90°)', 'North (180°)', 'East (-90°)'];
const DIR_YAWS = [null, 0, 90, 180, -90];

class ScathaMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Scatha Macro',
            subcategory: 'Mining',
            description: 'Digs a tunnel at bedrock and fights the Worms and Scathas that appear.',
            tooltip: 'Set the direction, the pitch and how it fights below.',
            theme: '#f43f5e',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.dirMode = 0;
        this.tunnelPitch = 18;
        this.autoKillWorms = true;
        this.wormRange = 10;
        this.attackCooldownMs = 160;
        this.sprintWhileTunneling = false;
        this.autoAbility = true;
        this.notifyOnWorm = true;
        this.onlyCrystalHollows = true;

        this._tunnelYaw = 0;
        this._lastAttackMs = 0;
        this._lastAbilityMs = 0;
        this._wormDetected = false;

        this.addDropdown('Tunnel Direction', DIR_OPTIONS, 0, (idx) => (this.dirMode = Math.max(0, Math.min(DIR_YAWS.length - 1, Number(idx) || 0))), 'Cardinal tunnel yaw direction.');
        this.addSlider('Tunnel Pitch (deg)', -10, 40, 18, (v) => (this.tunnelPitch = Math.max(-10, Math.min(40, Number(v)))), 'Camera pitch while walking through already open tunnel.');
        this.addToggle('Auto Kill Worms/Scathas', (v) => (this.autoKillWorms = !!v), 'Automatically turns and attacks spawned Worms/Scathas.', true);
        this.addSlider('Worm Detect Range', 4, 18, 10, (v) => (this.wormRange = Math.max(4, Math.min(18, Number(v) || 10))), 'Maximum distance to target a spawned Worm/Scatha.');
        this.addSlider('Attack Cooldown (ms)', 80, 400, 160, (v) => (this.attackCooldownMs = Math.max(80, Math.min(400, Number(v) || 160))), 'Milliseconds between melee hits on Worms.');
        this.addToggle('Sprint While Tunneling', (v) => (this.sprintWhileTunneling = !!v), 'Holds sprint while digging the tunnel.', false);
        this.addToggle('Auto Pickaxe Ability', (v) => (this.autoAbility = !!v), 'Uses pickaxe ability whenever ready.', true);
        this.addToggle('Notify On Worm Spawn', (v) => (this.notifyOnWorm = !!v), 'Shows a toast notification when a Worm spawns.', true);
        this.addToggle('Crystal Hollows Only', (v) => (this.onlyCrystalHollows = !!v), 'Only runs while inside Crystal Hollows.', true);

        this.on('tick', () => this._onTick());
        this.on('chat', (event) => {
            const text = getChatEventText(event);
            if (text.includes('You hear the sound of something approaching')) {
                this._wormDetected = true;
                if (this.notifyOnWorm) showNotification('Worm Spawned!', 'Switching to Worm combat.', { durationMs: 3000 });
            }
        });
    }

    onEnable() {
        if (!isWorldReady()) {
            this.abort('world_not_ready');
            return;
        }
        if (!this.acquireRotation(45, () => this.abort('rotation_preempted'))) {
            this.abort('rotation_busy');
            return;
        }
        if (!this.acquireMovement(45, () => this.abort('movement_preempted'))) {
            this.abort('movement_busy');
            return;
        }
        this.requestUngrab();
        const fixedYaw = DIR_YAWS[this.dirMode];
        this._tunnelYaw = fixedYaw !== null && fixedYaw !== undefined ? fixedYaw : Math.round(Number(Player.getYaw()) / 90) * 90;
        this._wormDetected = false;
        const rad = (this._tunnelYaw * Math.PI) / 180;
        this._dir = { x: Math.round(-Math.sin(rad)), z: Math.round(Math.cos(rad)) };
        // The lane is the middle of the column we started in.
        this._lane = { x: Math.floor(Number(Player.getX())) + 0.5, z: Math.floor(Number(Player.getZ())) + 0.5 };
        this._best = -Infinity;
        this._mining = '';
        this._progressAt = Date.now();
        this.setState('TUNNELING');
        this.message('&aEnabled — tunneling along yaw ' + this._tunnelYaw + '°');
    }

    onDisable() {
        this._wormDetected = false;
        this.message('&cDisabled');
    }

    // Block d steps down the lane, dy above our feet.
    _blockAt(d, dy) {
        const x = Math.floor(this._dir.x ? Number(Player.getX()) + this._dir.x * d : this._lane.x);
        const y = Math.floor(Number(Player.getY()) + 0.2) + dy;
        const z = Math.floor(this._dir.z ? Number(Player.getZ()) + this._dir.z * d : this._lane.z);
        return { x, y, z, d, name: String(World.getBlockAt(x, y, z)?.type?.getRegistryName?.() || '') };
    }

    // Lava at feet, head or around them, or no floor right in front.
    _lavaAhead() {
        const lava = [1, 2, 3].some((d) => [-1, 0, 1, 2].some((dy) => this._blockAt(d, dy).name.includes('lava')));
        return lava || [-1, -2].every((dy) => this._blockAt(1, dy).name.endsWith('air'));
    }

    // Nearest block still in the 1x2 tunnel ahead, head height first.
    _nextBlock() {
        let found = null;
        [1, 2, 3, 4].some((d) =>
            [1, 0].some((dy) => {
                const block = this._blockAt(d, dy);
                if (block.name === '' || block.name.endsWith('air') || block.name.endsWith('water')) return false;
                found = block;
                return true;
            })
        );
        return found;
    }

    _findNearbyWorm() {
        const all = World.getAllEntities();
        if (!all) return null;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const isIndexed = typeof all.length === 'number';
        const len = isIndexed ? all.length : typeof all.size === 'function' ? Number(all.size()) : 0;

        for (let i = 0; i < len; i++) {
            const e = isIndexed ? all[i] : all.get(i);
            if (!e || e.isDead?.()) continue;
            const name = stripFormatting(e.getName?.() || '').toLowerCase();
            if (!name.includes('worm') && !name.includes('scatha')) continue;
            const dist = Math.hypot(Number(e.getX()) - px, Number(e.getY()) - py, Number(e.getZ()) - pz);
            if (dist <= this.wormRange) return e;
        }
        return null;
    }

    _onTick() {
        if (!isWorldReady() || !this._leases.rotation || !this._leases.movement) return;
        if (Client.isInGui() && !Client.isInChat()) {
            MovementController.stop(this._leases.movement);
            this._progressAt = Date.now();
            return;
        }
        if (this.onlyCrystalHollows && WorldInfo.getArea() !== 'Crystal Hollows') {
            MovementController.stop(this._leases.movement);
            return;
        }

        if (this.autoAbility && Date.now() - this._lastAbilityMs > 5000) {
            const ability = String(WorldInfo.getPickaxeAbilityStatus() || '').toLowerCase();
            if (ability.includes('available') || ability.includes('ready')) {
                this._lastAbilityMs = Date.now();
                useHeldItem();
            }
        }

        const worm = this.autoKillWorms ? this._findNearbyWorm() : null;
        if (worm) {
            this._progressAt = Date.now();
            this.setState('KILLING_WORM');
            RotationController.updateVector(
                this._leases.rotation,
                { x: Number(worm.getX()), y: Number(worm.getY()) + 0.5, z: Number(worm.getZ()) },
                { speed: BaseProfile.getRotationSpeed(), smooth: true, continuous: true }
            );
            MovementController.setKeys(this._leases.movement, { w: false, s: false, a: false, d: false, sprint: false, leftclick: false });
            if (Date.now() >= this._lastAttackMs) {
                this._lastAttackMs = Date.now() + humanMs(this.attackCooldownMs); // time of the next swing
                MovementController.leftClick(this._leases.movement);
            }
            return;
        }

        this._wormDetected = false;
        if (this._lavaAhead()) return this._stopBecause('Lava or a drop ahead');
        this.setState('TUNNELING');
        const block = this._nextBlock();
        if (block && block.d === 1 && block.name.endsWith('bedrock')) return this._stopBecause('Bedrock in the tunnel');

        const px = Number(Player.getX());
        const pz = Number(Player.getZ());
        const along = px * this._dir.x + pz * this._dir.z;
        if (along > this._best + 0.5) {
            this._best = along;
            this._progressAt = Date.now();
        } else if (Date.now() - this._progressAt > 10000) {
            return this._stopBecause('Not getting any further');
        }

        const look = { speed: BaseProfile.getRotationSpeed(), smooth: true, deadzone: 0.5, continuous: true };
        if (block) RotationController.updateVector(this._leases.rotation, { x: block.x + 0.5, y: block.y + 0.5, z: block.z + 0.5 }, look);
        else RotationController.updateAngles(this._leases.rotation, this._tunnelYaw, this.tunnelPitch, look);

        const click = this._pressFor(block);

        // Stand still while the next step is blocked, otherwise walk the middle of the lane.
        if (block && block.d === 1) {
            MovementController.setKeys(this._leases.movement, { w: false, s: false, a: false, d: false, sprint: false, leftclick: click });
            return;
        }
        const aheadX = this._dir.x ? px + this._dir.x * 2 : this._lane.x;
        const aheadZ = this._dir.z ? pz + this._dir.z * 2 : this._lane.z;
        MovementController.setWalkTowards(this._leases.movement, aheadX, aheadZ, { sprint: this.sprintWhileTunneling, jump: false });
        MovementController.setKey(this._leases.movement, 'leftclick', click);
    }

    // The game only starts mining on a fresh press, so let go for one tick on each new block (or one that won't break).
    _pressFor(block) {
        const key = block ? block.x + ',' + block.y + ',' + block.z : '';
        if (key === this._mining && Date.now() - this._mineSince < 3000) return !!block;
        this._mining = key;
        this._mineSince = Date.now();
        return false;
    }

    _stopBecause(reason) {
        MovementController.stop(this._leases.movement);
        this.message('&c' + reason + ', stopping.');
        this.toggle(false);
    }
}

export const ScathaMacro = new ScathaMacroModule();
