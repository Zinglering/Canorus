// V6 VisitorMacro: accepts or declines Garden Visitor offers cleanly via GuiSession.

import { BaseProfile } from '../../config/BaseProfile';
import { getItemLore, isWorldReady } from '../../core/Compat';
import { GuiSession, findSlotInSnapshot, getContainerSnapshot } from '../../core/GuiSession';
import { ModuleBase } from '../../core/Lifecycle';

class VisitorMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Visitor Helper',
            subcategory: 'Farming',
            description: 'Accepts Garden visitor offers you can pay for and declines the others.',
            tooltip: 'Works inside the visitor menu.',
            theme: '#4ade80',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.autoAccept = true;
        this.declineIfMissing = false;
        this.clickDelayTicks = 3;
        this.notifyOnAction = false;
        this._inFlight = false;
        this._delayTicks = 0;

        this.addToggle('Auto Accept Affordable', (v) => (this.autoAccept = !!v), 'Automatically clicks Accept Offer when you have the required items.', true);
        this.addToggle('Decline If Missing Items', (v) => (this.declineIfMissing = !!v), 'Automatically clicks Refuse Offer if you lack required items.', false);
        this.addSlider('Click Delay (ticks)', 1, 15, 3, (v) => (this.clickDelayTicks = Math.max(1, Math.floor(Number(v) || 3))), 'Tick delay after clicking a Visitor offer button.');
        this.addToggle('Chat Log Actions', (v) => (this.notifyOnAction = !!v), 'Prints a chat message when accepting or declining a Visitor.', false);

        this.on('tick', () => this._onTick());
        this.on('guiClosed', () => {
            this._inFlight = false;
            this.releaseGui();
        });
    }

    onDisable() {
        this._inFlight = false;
        this._delayTicks = 0;
    }

    _onTick() {
        if (!isWorldReady() || !Client.isInGui() || this._inFlight) return;
        if (this._delayTicks > 0) {
            this._delayTicks--;
            return;
        }

        const snap = getContainerSnapshot();
        if (!snap) return;

        const acceptSlot = findSlotInSnapshot(snap, 'Accept Offer', { exact: false });
        if (acceptSlot < 0) return;

        const acceptLore = getItemLore(snap.items[acceptSlot]);
        let canAccept = false;
        for (let i = 0; i < acceptLore.length; i++) {
            if (acceptLore[i].toLowerCase().includes('click to give')) {
                canAccept = true;
                break;
            }
        }

        let targetSlot = -1;
        let actionLabel = '';
        if (canAccept && this.autoAccept) {
            targetSlot = acceptSlot;
            actionLabel = 'Accepted';
        } else if (!canAccept && this.declineIfMissing) {
            targetSlot = findSlotInSnapshot(snap, 'Refuse Offer', { exact: false });
            actionLabel = 'Declined';
        }
        if (targetSlot < 0) return;

        const guiToken = this.acquireGui(35);
        if (!guiToken) return;

        this._inFlight = true;
        const session = this.getSessionToken();
        GuiSession.clickSlot(guiToken, targetSlot, {
            expectedContainerId: snap.containerId,
            button: 'LEFT',
            timeoutMs: 2500,
        })
            .then(() => {
                if (this.notifyOnAction && this.isSessionValid(session)) {
                    this.message('&a' + actionLabel + ' visitor offer: &f' + snap.title);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!this.isSessionValid(session)) return;
                this._inFlight = false;
                this.releaseGui();
                this._delayTicks = Math.max(this.clickDelayTicks, BaseProfile.getGuiDelayTicks());
            });
    }
}

export const VisitorMacro = new VisitorMacroModule();
