// V6 JerryBoxMacro: opens Jerry Boxes cleanly using HotbarController + GuiSession + MovementController.

import { BaseProfile } from '../../config/BaseProfile';
import { getItemDisplayName, isWorldReady } from '../../core/Compat';
import { GuiSession, getContainerSnapshot } from '../../core/GuiSession';
import { ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController } from '../../core/Navigation';

const OPEN_BUTTON_SLOT = 22;

const STATE = {
    USE_BOX: 'USE_BOX',
    WAIT_OPEN: 'WAIT_OPEN',
    CLICK_OPEN: 'CLICK_OPEN',
    CLOSE_MENU: 'CLOSE_MENU',
};

class JerryBoxModule extends ModuleBase {
    constructor() {
        super({
            name: 'Jerry Box Macro',
            subcategory: 'Skills',
            description: 'Opens the Jerry Boxes in your hotbar.',
            tooltip: 'Right-clicks, confirms and repeats.',
            theme: '#84cc16',
            isMacro: true,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.delayTicks = 6;
        this.autoSwapHotbar = true;
        this.stopWhenEmpty = true;
        this.guiTimeoutMs = 2500;
        this._cooldownTicks = 0;

        this.addSlider(
            'Action Delay (ticks)',
            1,
            12,
            6,
            (v) => {
                this.delayTicks = Math.max(1, Math.floor(Number(v) || 6));
            },
            'Ticks between open steps.'
        );
        this.addToggle('Auto Swap Hotbar Slots', (v) => (this.autoSwapHotbar = !!v), 'Automatically switches to the next hotbar slot containing Jerry Boxes.', true);
        this.addToggle('Stop When Out Of Boxes', (v) => (this.stopWhenEmpty = !!v), 'Disables the macro once no Jerry Boxes remain in hotbar.', true);
        this.addSlider('Menu Timeout (ms)', 1000, 5000, 2500, (v) => (this.guiTimeoutMs = Math.max(1000, Number(v) || 2500)), 'Milliseconds to wait for the Jerry Box menu to open.');

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this._cooldownTicks = 0;
        if (!this.acquireGui(40, () => this.abort('gui_preempted'))) {
            this.abort('gui_busy');
            return;
        }
        if (!this.acquireHotbar(40, () => this.abort('hotbar_preempted'))) {
            this.abort('hotbar_busy');
            return;
        }
        this.requestUngrab();
        this.setState(STATE.USE_BOX);
        this.message('&aEnabled');
    }

    onDisable() {
        this._cooldownTicks = 0;
        this.message('&cDisabled');
    }

    _findJerryBoxSlot() {
        const inv = Player.getInventory();
        if (!inv) return -1;
        for (let slot = 0; slot < 9; slot++) {
            if (getItemDisplayName(inv.getStackInSlot(slot)).includes('Jerry Box')) return slot;
        }
        return -1;
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._cooldownTicks > 0) {
            this._cooldownTicks--;
            return;
        }
        if (this.state === STATE.WAIT_OPEN || this.state === STATE.CLICK_OPEN || this.state === STATE.CLOSE_MENU) {
            if (this.isStateTimedOut(this.guiTimeoutMs + 1000)) this.setState(STATE.USE_BOX);
            return;
        }

        const snap = Client.isInGui() ? getContainerSnapshot() : null;
        if (snap && snap.title.includes('Open a Jerry Box') && snap.items[OPEN_BUTTON_SLOT]) {
            this._clickOpenButton(snap);
            return;
        }
        if (Client.isInGui() && !Client.isInChat()) {
            this._cooldownTicks = this.delayTicks;
            return;
        }

        const heldName = getItemDisplayName(Player.getHeldItem());
        if (!heldName.includes('Jerry Box')) {
            const slot = this.autoSwapHotbar ? this._findJerryBoxSlot() : -1;
            if (slot < 0) {
                if (this.stopWhenEmpty) {
                    this.message('&cOut of Jerry Boxes.');
                    this.toggle(false);
                }
                return;
            }
            HotbarController.selectSlot(this._leases.hotbar, slot);
            this._cooldownTicks = 2;
            return;
        }

        const token = this.getSessionToken();
        this.setState(STATE.WAIT_OPEN);
        MovementController.rightClick();
        GuiSession.waitForScreen(this._leases.gui, {
            matcher: (s) => s.title.includes('Open a Jerry Box') && !!s.items[OPEN_BUTTON_SLOT],
            timeoutMs: this.guiTimeoutMs,
        })
            .then((opened) => {
                if (!this.isSessionValid(token)) return;
                this._clickOpenButton(opened);
            })
            .catch(() => {
                if (!this.isSessionValid(token)) return;
                this._cooldownTicks = this.delayTicks;
                this.setState(STATE.USE_BOX);
            });
    }

    _clickOpenButton(snap) {
        const token = this.getSessionToken();
        this.setState(STATE.CLICK_OPEN);
        GuiSession.clickSlot(this._leases.gui, OPEN_BUTTON_SLOT, {
            expectedContainerId: snap.containerId,
            button: 'MIDDLE',
            timeoutMs: 2000,
        })
            .then(() => {
                if (!this.isSessionValid(token)) return null;
                this.setState(STATE.CLOSE_MENU);
                return GuiSession.close(this._leases.gui, 1200);
            })
            .catch(() => {})
            .finally(() => {
                if (!this.isSessionValid(token)) return;
                this._cooldownTicks = Math.max(this.delayTicks, BaseProfile.getGuiDelayTicks());
                this.setState(STATE.USE_BOX);
            });
    }
}

export const JerryBoxMacro = new JerryBoxModule();
