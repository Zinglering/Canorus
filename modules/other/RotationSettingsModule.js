// V6 Rotation Settings: global customization panel for RotationController curves, speeds, damping, deadzone, and pitch scaling.

import { BaseProfile } from '../../config/BaseProfile';
import { ModuleBase } from '../../core/Lifecycle';
import { ROTATION_CURVE_MODES, RotationController } from '../../core/Navigation';

class RotationSettingsModuleImpl extends ModuleBase {
    constructor() {
        super({
            name: 'Rotation Settings',
            subcategory: 'Utilities',
            description: 'How macros turn the camera: speed, smoothing and limits.',
            tooltip: 'Applies to every macro right away.',
            theme: '#38bdf8',
            showEnabledToggle: false,
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.addDropdown(
            'Rotation Curve',
            ROTATION_CURVE_MODES,
            0,
            (_idx, label) => RotationController.configure({ curveMode: String(label || 'Overdamped Smooth') }),
            'Angular motion profile used for all camera turns.'
        );
        this.addSlider(
            'Speed Multiplier',
            0.3,
            2.5,
            1.0,
            (v) => RotationController.configure({ speedMultiplier: Number(v) }),
            'Global multiplier applied to all module & pathfinder rotation speeds.',
            { decimals: 2 }
        );
        this.addSlider(
            'Max Rotation Speed',
            120,
            1500,
            900,
            (v) => RotationController.configure({ maxSpeed: Number(v) }),
            'Hard upper cap in degrees/sec for camera turns.'
        );
        this.addSlider(
            'Smooth Responsiveness',
            2.0,
            15.0,
            5.5,
            (v) => RotationController.configure({ responsiveness: Number(v) }),
            'How aggressively Overdamped Smooth ramps velocity toward the target angle.',
            { decimals: 1 }
        );
        this.addSlider(
            'Angular Damping',
            6.0,
            40.0,
            22.0,
            (v) => RotationController.configure({ damping: Number(v) }),
            'Higher damping gives tighter settling; lower gives softer glide.',
            { decimals: 1 }
        );
        this.addSlider(
            'Pitch Speed Ratio',
            0.3,
            1.5,
            0.85,
            (v) => RotationController.configure({ pitchScale: Number(v) }),
            'Vertical pitch speed relative to horizontal yaw speed.',
            { decimals: 2 }
        );
        this.addSlider(
            'Deadzone (deg)',
            0.0,
            4.0,
            0.0,
            (v) => RotationController.configure({ deadzone: Number(v) }),
            'Minimum global angle difference before rotating.',
            { decimals: 1 }
        );
        this.addSlider(
            'Arrival Precision (deg)',
            0.05,
            2.0,
            0.15,
            (v) => RotationController.configure({ precision: Number(v) }),
            'Angular tolerance considered aligned with target.',
            { decimals: 2 }
        );
        this.addSlider(
            'Max Pitch Clamp',
            45,
            90,
            90,
            (v) => RotationController.configure({ maxPitchClamp: Number(v) }),
            'Limits how far up or down automated camera rotations can tilt.'
        );
        this.addToggle(
            'Human Motion',
            (v) => RotationController.configure({ humanize: !!v }),
            'Curved turns, uneven speed and a short reaction before big flicks.',
            true
        );
        this.addToggle(
            'Mouse GCD Quantization',
            (v) => RotationController.configure({ gcdQuantize: !!v }),
            'Aligns rotation steps to your current Minecraft mouse sensitivity grid.',
            true
        );
        this.addToggle(
            'Pause Rotations In GUI',
            (v) => RotationController.configure({ pauseInGui: !!v }),
            'Freezes automated camera movement while any container or menu is open.',
            true
        );

        BaseProfile.onChange((preset) => {
            if (!preset || !preset.rotation) return;
            RotationController.configure({
                speedMultiplier: preset.rotation.speedMultiplier,
                curveMode: preset.rotation.curveMode,
                responsiveness: preset.rotation.responsiveness,
                deadzone: preset.rotation.deadzone,
            });
        });
    }
}

export const RotationSettingsModule = new RotationSettingsModuleImpl();
