// V6 FarmingMacro: unified Garden farming macro supporting S-Shape, Vertical Row, Cocoa Beans, and Melon/Pumpkin AD patterns.
// Single MovementController + RotationController owner, fail-closed on GUI open or worldUnload.

import { BaseProfile } from '../../config/BaseProfile';
import { isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { MovementController, RotationController } from '../../core/Navigation';
import { WorldInfo } from '../../services/WorldInfo';

const MODES = ['S-Shape (A/D + W)', 'Vertical (W/S)', 'Cocoa Beans', 'Melon/Pumpkin (A/D)'];

class FarmingMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Farming Macro',
            subcategory: 'Farming',
            description: 'Farms Garden crops in S-shape, vertical, cocoa and melon or pumpkin lanes.',
            tooltip: 'Turns around at the end of a lane and can warp back at the end of the plot.',
            theme: '#22c55e',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.bindToggleKey();

        this.cropMode = MODES[0];
        this.targetYaw = 0;
        this.targetPitch = 0;
        this.useCustomAngles = false;
        this.customYaw = 0;
        this.customPitch = 0;
        this.stuckFlipTicks = 10;
        this.flipsBeforeRewarp = 3;
        this.autoRewarp = true;
        this.rewarpCooldownMs = 5000;
        this.holdAttack = true;
        this.sprintEnabled = false;
        this.gardenOnly = true;

        this._direction = 1; // 1 = left/forward, -1 = right/back
        this._stuckTicks = 0;
        this._laneFlipCount = 0;
        this._lastPos = null;
        this._lastRewarpMs = 0;
        this._lockAngles = true;

        this.addDropdown(
            'Farm Pattern',
            MODES,
            0,
            (_idx, label) => {
                this.cropMode = String(label || MODES[0]);
            },
            'Movement pattern for your Garden farm layout.'
        );
        this.addToggle(
            'Lock Camera Angles',
            (v) => {
                this._lockAngles = !!v;
            },
            'Maintains locked camera yaw & pitch throughout farming.',
            true
        );
        this.addToggle(
            'Use Custom Yaw/Pitch',
            (v) => {
                this.useCustomAngles = !!v;
            },
            'Uses the Custom Yaw & Pitch sliders below instead of your starting look direction.',
            false
        );
        this.addSlider('Custom Yaw (deg)', -180, 180, 0, (v) => (this.customYaw = Number(v) || 0), 'Target yaw angle when Use Custom Yaw/Pitch is enabled.', { decimals: 1 });
        this.addSlider('Custom Pitch (deg)', -90, 90, 0, (v) => (this.customPitch = Number(v) || 0), 'Target pitch angle when Use Custom Yaw/Pitch is enabled.', { decimals: 1 });
        this.addSlider('Lane Flip Stuck Ticks', 4, 30, 10, (v) => (this.stuckFlipTicks = Math.max(4, Math.floor(Number(v) || 10))), 'Ticks stopped against a lane wall before reversing direction.');
        this.addToggle(
            'Auto /warp garden',
            (v) => {
                this.autoRewarp = !!v;
            },
            'Automatically warps back to Garden spawn when stuck at the end of a plot.',
            true
        );
        this.addSlider('Flips Before Rewarp', 1, 8, 3, (v) => (this.flipsBeforeRewarp = Math.max(1, Math.floor(Number(v) || 3))), 'Consecutive stuck flips before triggering /warp garden.');
        this.addSlider('Rewarp Cooldown (ms)', 2000, 15000, 5000, (v) => (this.rewarpCooldownMs = Math.max(2000, Number(v) || 5000)), 'Minimum delay between automatic Garden rewarps.');
        this.addToggle('Hold Left-Click', (v) => (this.holdAttack = !!v), 'Automatically holds break/attack while moving down lanes.', true);
        this.addToggle('Hold Sprint', (v) => (this.sprintEnabled = !!v), 'Holds sprint while farming forward.', false);
        this.addToggle('Garden Area Only', (v) => (this.gardenOnly = !!v), 'Stops movement automatically if you leave the Garden.', true);

        this.on('tick', () => this._onTick());
        this.on('worldLoad', () => {
            this._direction = 1;
            this._stuckTicks = 0;
            this._laneFlipCount = 0;
            this._lastPos = null;
        });
    }

    onEnable() {
        if (!isWorldReady()) {
            this.abort('world_not_ready');
            return;
        }
        if (!this.acquireMovement(45, () => this.abort('movement_preempted'))) {
            this.abort('movement_busy');
            return;
        }
        if (this._lockAngles) {
            this.acquireRotation(45, () => this.abort('rotation_preempted'));
        }
        this.requestUngrab();

        this.targetYaw = this.useCustomAngles ? this.customYaw : Number(Player.getYaw());
        this.targetPitch = this.useCustomAngles ? this.customPitch : Number(Player.getPitch());
        this._direction = 1;
        this._stuckTicks = 0;
        this._laneFlipCount = 0;
        this._lastPos = { x: Number(Player.getX()), y: Number(Player.getY()), z: Number(Player.getZ()) };
        this.setState('FARMING');
        this.message('&aEnabled (' + this.cropMode + ')');
    }

    onDisable() {
        this._stuckTicks = 0;
        this._lastPos = null;
        this.message('&cDisabled');
    }

    _onTick() {
        if (!isWorldReady() || !this._leases.movement) return;
        if (Client.isInGui() && !Client.isInChat()) {
            MovementController.stop(this._leases.movement);
            return;
        }
        if (this.gardenOnly && WorldInfo.getArea() !== 'Garden') {
            MovementController.stop(this._leases.movement);
            return;
        }

        if (this._lockAngles && this._leases.rotation) {
            const yawGoal = this.useCustomAngles ? this.customYaw : this.targetYaw;
            const pitchGoal = this.useCustomAngles ? this.customPitch : this.targetPitch;
            RotationController.lookAtAngles(this._leases.rotation, yawGoal, pitchGoal, {
                speed: BaseProfile.getRotationSpeed(),
                smooth: true,
                deadzone: 0.4,
                continuous: false,
            });
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const moved = this._lastPos ? Math.hypot(px - this._lastPos.x, pz - this._lastPos.z) : 1;
        this._lastPos = { x: px, y: py, z: pz };

        if (moved < 0.04) {
            this._stuckTicks++;
        } else {
            this._stuckTicks = 0;
            this._laneFlipCount = 0;
        }

        if (this._stuckTicks >= this.stuckFlipTicks + (this._flipPause || 0)) {
            this._flipPause = Math.floor(Math.random() * 7); // uneven pause before turning round
            this._stuckTicks = 0;
            this._direction = -this._direction;
            this._laneFlipCount++;
            if (this.autoRewarp && this._laneFlipCount >= this.flipsBeforeRewarp && Date.now() - this._lastRewarpMs >= this.rewarpCooldownMs) {
                this._laneFlipCount = 0;
                this._lastRewarpMs = Date.now();
                MovementController.stop(this._leases.movement);
                ChatLib.command('warp garden');
                return;
            }
        }

        const keys = {
            w: false,
            s: false,
            a: false,
            d: false,
            space: false,
            shift: false,
            sprint: this.sprintEnabled,
            leftclick: this.holdAttack,
        };

        if (this.cropMode === MODES[0]) {
            // S-Shape: hold A/D + W
            keys.w = true;
            keys.a = this._direction > 0;
            keys.d = this._direction < 0;
        } else if (this.cropMode === MODES[1]) {
            // Vertical W/S rows
            keys.w = this._direction > 0;
            keys.s = this._direction < 0;
        } else if (this.cropMode === MODES[2]) {
            // Cocoa Beans: W/S with slight strafe
            keys.w = this._direction > 0;
            keys.s = this._direction < 0;
            keys.a = this._stuckTicks > 4;
        } else {
            // Melon/Pumpkin A/D
            keys.a = this._direction > 0;
            keys.d = this._direction < 0;
            keys.w = this._stuckTicks > 3;
        }

        MovementController.setKeys(this._leases.movement, keys);
    }
}

export const FarmingMacro = new FarmingMacroModule();
