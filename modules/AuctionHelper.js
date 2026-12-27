// V6 AuctionHelper: passive GUI helper using GuiSession click deduplication for 2-day BIN creation & confirm.

import { GuiSession, findSlotInSnapshot, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';

class AuctionHelperModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auction Helper',
            subcategory: 'Other',
            description: 'Sets BIN auction duration to 2 days and confirms BIN creation.',
            tooltip: 'Passive helper — toggle individual options below.',
            theme: '#6ab0f3',
            showEnabledToggle: false,
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.auto2Day = false;
        this.quickCreate = false;
        this._selectingDuration = false;
        this._lastBinConfirmAt = 0;
        this._clickInFlight = false;
        this._lastActionKey = '';
        this._lastActionAt = 0;

        this.addToggle(
            'Auto 2 Day',
            (value) => {
                this.auto2Day = !!value;
                if (!this.auto2Day) this._selectingDuration = false;
                this._syncEnabledState();
            },
            'Automatically changes default 6-hour BIN duration to 2 Days.',
            false
        );
        this.addToggle(
            'Quick Create',
            (value) => {
                this.quickCreate = !!value;
                this._syncEnabledState();
            },
            'Auto-clicks Confirm BIN Auction and returns from BIN Auction View.',
            false
        );

        this.on('tick', () => this._onTick());
        this.on('guiClosed', () => {
            this._clickInFlight = false;
            this._lastActionKey = '';
        });
    }

    _syncEnabledState() {
        const shouldBeOn = this.auto2Day || this.quickCreate;
        if (shouldBeOn && !this.enabled) this.toggle(true);
        else if (!shouldBeOn && this.enabled) this.toggle(false);
    }

    onDisable() {
        this._selectingDuration = false;
        this._clickInFlight = false;
        this._lastActionKey = '';
    }

    _tryClick(snap, targetName, onDone) {
        if (this._clickInFlight) return false;
        const slot = findSlotInSnapshot(snap, targetName, { exact: false });
        if (slot < 0) return false;

        const actionKey = snap.containerId + ':' + slot + ':' + targetName;
        if (this._lastActionKey === actionKey && Date.now() - this._lastActionAt < 400) {
            return false;
        }

        const guiToken = this.acquireGui(20);
        if (!guiToken) return false;

        const runId = (this._clickRunId = (this._clickRunId || 0) + 1);
        this._clickInFlight = true;
        this._lastActionKey = actionKey;
        this._lastActionAt = Date.now();
        const sessionToken = this.getSessionToken();

        GuiSession.clickSlot(guiToken, slot, {
            expectedContainerId: snap.containerId,
            button: 'LEFT',
            timeoutMs: 1500,
        })
            .then(() => {
                if (runId === this._clickRunId && this.isSessionValid(sessionToken) && typeof onDone === 'function') onDone();
            })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._clickRunId || !this.isSessionValid(sessionToken)) return;
                this._clickInFlight = false;
                this.releaseGui();
            });
        return true;
    }

    _onTick() {
        if (!Client.isInGui() || this._clickInFlight) return;
        const snap = getContainerSnapshot();
        if (!snap) return;

        if (this.auto2Day) {
            if (snap.title === 'Create BIN Auction') {
                if (
                    this._tryClick(snap, 'Duration: 6 Hours', () => {
                        this._selectingDuration = true;
                    })
                ) {
                    return;
                }
            } else if (this._selectingDuration) {
                if (
                    this._tryClick(snap, '2 Days', () => {
                        this._selectingDuration = false;
                    })
                ) {
                    return;
                }
            }
        }

        if (!this.quickCreate) return;
        if (snap.title === 'Confirm BIN Auction') {
            this._tryClick(snap, 'Confirm BIN Auction', () => {
                this._lastBinConfirmAt = Date.now();
            });
        } else if (snap.title === 'BIN Auction View' && Date.now() - this._lastBinConfirmAt < 1500) {
            this._tryClick(snap, 'Go Back', () => {
                this._lastBinConfirmAt = 0;
            });
        }
    }
}

export const AuctionHelper = new AuctionHelperModule();
