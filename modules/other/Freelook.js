// V6 Freelook: third-person independent camera using CameraGrabController leases.

import { CameraType, getRawPlayer, isWorldReady } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { CameraGrabController, normalizeAngle } from '../../core/Navigation';

class FreelookModule extends ModuleBase {
    constructor() {
        super({
            name: 'Freelook',
            subcategory: 'Quality of Life',
            description: 'Look around independently while the camera stays with your player.',
            tooltip: 'Client-side third-person freelook with automatic perspective restore.',
            theme: '#5fb0ff',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.distance = 4.0;
        this.addSlider(
            'Camera Distance',
            2,
            8,
            4,
            (value) => {
                this.distance = Math.max(2, Math.min(8, Number(value) || 4));
                if (this.enabled) Client.setFreelookDistance(this.distance);
            },
            'Third-person freelook distance in blocks.'
        );
    }

    onEnable() {
        const player = getRawPlayer();
        if (!isWorldReady() || !player) {
            this.abort('world_not_ready');
            return;
        }

        const freecam = MacroCoordinator.get('Freecam');
        if (freecam && freecam.enabled) freecam.toggle(false);

        if (!this.acquireCameraType(30, CameraType.THIRD_PERSON_BACK, () => this.abort('camera_preempted'))) {
            this.abort('camera_busy');
            return;
        }
        this._leases.forceGrab = true;
        CameraGrabController.requestForceGrab(this.name);

        Client.setCameraRotation(normalizeAngle(Number(player.getYRot())), Number(player.getXRot()));
        Client.setFreelookDistance(this.distance);
        Client.setFreelook(true);
        this.message('&aEnabled');
    }

    onDisable() {
        Client.setFreelook(false);
        Client.clearCameraRotation();
        this.message('&cDisabled');
    }
}

export const Freelook = new FreelookModule();
