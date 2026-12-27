// V6 Freecam: smooth client-side free camera using CameraGrabController leases.

import { CameraType, MCVec3, getMinecraft, getRawPlayer, isWorldReady } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { CameraGrabController, normalizeAngle } from '../../core/Navigation';

class FreecamModule extends ModuleBase {
    constructor() {
        super({
            name: 'Freecam',
            subcategory: 'Quality of Life',
            description: 'Detach camera and fly freely around the world.',
            tooltip: 'Uses WASD + Space/Shift to fly camera independently of your player.',
            theme: '#5fb0ff',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.moveSpeed = 0.4;
        this._cameraPos = null;
        this._vx = 0;
        this._vy = 0;
        this._vz = 0;
        this._lastRenderAt = 0;
        this._keybinds = null;

        this.addSlider(
            'Move Speed',
            5,
            30,
            10,
            (value) => {
                this.moveSpeed = Math.max(0.1, Number(value || 10) / 25);
            },
            'Freecam flying speed.'
        );

        this.on('renderWorld', () => this._onRender());
    }

    _ensureKeybinds() {
        if (this._keybinds) return this._keybinds;
        const opts = getMinecraft().options;
        this._keybinds = [
            new KeyBind(opts.keyUp),
            new KeyBind(opts.keyDown),
            new KeyBind(opts.keyLeft),
            new KeyBind(opts.keyRight),
            new KeyBind(opts.keyJump),
            new KeyBind(opts.keyShift),
        ];
        return this._keybinds;
    }

    onEnable() {
        const player = getRawPlayer();
        if (!isWorldReady() || !player) {
            this.abort('world_not_ready');
            return;
        }
        const freelook = MacroCoordinator.get('Freelook');
        if (freelook && freelook.enabled) freelook.toggle(false);

        if (!this.acquireCameraType(35, CameraType.THIRD_PERSON_BACK, () => this.abort('camera_preempted'))) {
            this.abort('camera_busy');
            return;
        }
        this._leases.forceGrab = true;
        CameraGrabController.requestForceGrab(this.name);

        const yaw = normalizeAngle(Number(player.getYRot()));
        const pitch = Number(player.getXRot());
        this._cameraPos = {
            x: Number(player.getX()),
            y: Number(player.getY()) + 1.62,
            z: Number(player.getZ()),
        };
        this._vx = 0;
        this._vy = 0;
        this._vz = 0;
        this._lastRenderAt = Date.now();

        Client.setCameraRotation(yaw, pitch);
        Client.setFreecam(true);
        Client.setCameraPosition(new MCVec3(this._cameraPos.x, this._cameraPos.y, this._cameraPos.z));
        Client.reloadWorldRenderer();
        this.message('&aEnabled');
    }

    onDisable() {
        this._cameraPos = null;
        this._vx = 0;
        this._vy = 0;
        this._vz = 0;
        Client.setFreecam(false);
        Client.clearCameraRotation();
        Client.setCameraPosition(null);
        if (isWorldReady()) Client.reloadWorldRenderer();
        this.message('&cDisabled');
    }

    _onRender() {
        if (!this._cameraPos || !isWorldReady()) return;
        const player = getRawPlayer();
        if (!player) return;

        const binds = this._ensureKeybinds();
        const inGui = Client.isInGui();
        const yaw = (Number(Client.getCameraYaw() ?? player.getYRot()) * Math.PI) / 180;
        const sinYaw = Math.sin(yaw);
        const cosYaw = Math.cos(yaw);

        let mx = 0;
        let my = 0;
        let mz = 0;
        if (!inGui) {
            if (binds[0].isPhysicalKeyDown()) {
                mx -= sinYaw;
                mz += cosYaw;
            }
            if (binds[1].isPhysicalKeyDown()) {
                mx += sinYaw;
                mz -= cosYaw;
            }
            if (binds[2].isPhysicalKeyDown()) {
                mx += cosYaw;
                mz += sinYaw;
            }
            if (binds[3].isPhysicalKeyDown()) {
                mx -= cosYaw;
                mz -= sinYaw;
            }
            if (binds[4].isPhysicalKeyDown()) my += 1;
            if (binds[5].isPhysicalKeyDown()) my -= 1;
        }

        const mag = Math.hypot(mx, my, mz) || 1;
        const hasInput = mx !== 0 || my !== 0 || mz !== 0;
        const tx = hasInput ? (mx / mag) * this.moveSpeed : 0;
        const ty = hasInput ? (my / mag) * this.moveSpeed : 0;
        const tz = hasInput ? (mz / mag) * this.moveSpeed : 0;

        const now = Date.now();
        const dtFrames = Math.min(5, Math.max(0.1, (now - (this._lastRenderAt || now)) / 10));
        this._lastRenderAt = now;
        const smooth = 1 - Math.pow(hasInput ? 0.65 : 0.85, dtFrames);

        this._vx += (tx - this._vx) * smooth;
        this._vy += (ty - this._vy) * smooth;
        this._vz += (tz - this._vz) * smooth;

        if (Math.hypot(this._vx, this._vy, this._vz) >= 0.0005) {
            this._cameraPos.x += this._vx * dtFrames;
            this._cameraPos.y += this._vy * dtFrames;
            this._cameraPos.z += this._vz * dtFrames;
        }
        Client.setCameraPosition(new MCVec3(this._cameraPos.x, this._cameraPos.y, this._cameraPos.z));
    }
}

export const Freecam = new FreecamModule();
