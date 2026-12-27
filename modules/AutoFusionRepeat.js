// V6 AutoFusionRepeat: repeats the previous fusion using GuiSession acks instead of per-tick click spam.

import { GuiSession, findSlotInSnapshot, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';

class AutoFusionRepeatModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Fusion Repeat',
            subcategory: 'Other',
            description: 'Repeats the previous fusion automatically while the Fusion menu is open.',
            tooltip: 'Clicks Repeat Previous Fusion, then Fusion, waiting for server confirmation.',
            theme: '#c77dff',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.delayTicks = 2;
        this.clickTimeoutMs = 1800;
        this.clickConfirmFusion = true;
        this._cooldownTicks = 0;
        this._clickInFlight = false;

        this.addSlider(
            'Click Delay (ticks)',
            1,
            15,
            2,
            (value) => {
                this.delayTicks = Math.max(1, Math.floor(Number(value) || 2));
            },
            'Ticks to wait after each confirmed fusion click.'
        );
        this.addSlider(
            'Click Timeout (ms)',
            600,
            4000,
            1800,
            (v) => (this.clickTimeoutMs = Math.max(600, Number(v) || 1800)),
            'Timeout waiting for container acknowledgement after each click.'
        );
        this.addToggle(
            'Auto Click Fusion Confirm',
            (v) => (this.clickConfirmFusion = !!v),
            'Also clicks the Fusion confirm button when Repeat Previous Fusion is not shown.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('guiClosed', () => {
            this._clickInFlight = false;
            this.releaseGui();
        });
    }

    onEnable() {
        this._cooldownTicks = 0;
        this._clickInFlight = false;
    }

    onDisable() {
        this._cooldownTicks = 0;
        this._clickInFlight = false;
    }

    _onTick() {
        if (this._clickInFlight || !Client.isInGui()) return;
        if (this._cooldownTicks > 0) {
            this._cooldownTicks--;
            return;
        }

        const snap = getContainerSnapshot();
        if (!snap) return;

        let slot = findSlotInSnapshot(snap, 'Repeat Previous Fusion', { exact: false });
        if (slot < 0 && this.clickConfirmFusion) {
            slot = findSlotInSnapshot(snap, 'Fusion', { exact: true });
        }
        if (slot < 0) return;

        const guiToken = this.acquireGui(25);
        if (!guiToken) return;

        const runId = (this._clickRunId = (this._clickRunId || 0) + 1);
        this._clickInFlight = true;
        const sessionToken = this.getSessionToken();

        GuiSession.clickSlot(guiToken, slot, {
            expectedContainerId: snap.containerId,
            button: 'LEFT',
            timeoutMs: this.clickTimeoutMs,
        })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._clickRunId || !this.isSessionValid(sessionToken)) return;
                this._clickInFlight = false;
                this.releaseGui();
                this._cooldownTicks = this.delayTicks;
            });
    }
}

export const AutoFusionRepeat = new AutoFusionRepeatModule();
