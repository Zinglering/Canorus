// V6 FishingHelper: auto-reel on '!!!' armor stand, recast, optional Slugfish wait & GuiSession pet swap.

import { ArmorStandEntity, getRawPlayer, isWorldReady, stripFormatting } from '../../core/Compat';
import { humanMs } from '../../core/Humanize';
import { GuiSession } from '../../core/GuiSession';
import { ModuleBase } from '../../core/Lifecycle';
import { MovementController } from '../../core/Navigation';

const STATE = {
    WAIT_BITE: 'WAIT_BITE',
    RECAST: 'RECAST',
    OPEN_PETS: 'OPEN_PETS',
    WAIT_PETS: 'WAIT_PETS',
};

class FishingHelperModule extends ModuleBase {
    constructor() {
        super({
            name: 'Fishing Helper',
            subcategory: 'Skills',
            description: 'Reels in on a bite and casts again.',
            tooltip: 'Can wait for Slugfish and swap pets.',
            theme: '#0ea5e9',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.petSwapRecast = false;
        this.petSlot = 10;
        this.slugfishMode = false;
        this.slugfishWaitSec = 20;
        this.recastDelayTicks = 3;
        this.reelDelayTicks = 1;
        this.bobberTimeoutSec = 35;
        this.autoRecastOnTimeout = true;

        this._cooldownTicks = 0;
        this._bobberCastAt = 0;
        this._biteDelayLeft = -1;

        this.addSlider('Recast Delay (ticks)', 1, 15, 3, (v) => (this.recastDelayTicks = Math.max(1, Math.floor(Number(v) || 3))), 'Ticks to wait after reeling in before casting again.');
        this.addSlider('Bite Reaction (ticks)', 0, 8, 1, (v) => (this.reelDelayTicks = Math.max(0, Math.floor(Number(v) || 0))), 'Ticks to wait after !!! appears before reeling in.');
        this.addToggle('Auto Recast On Timeout', (v) => (this.autoRecastOnTimeout = !!v), 'Automatically recasts if no bite occurs within Bobber Timeout.', true);
        this.addSlider('Bobber Timeout (s)', 10, 90, 35, (v) => (this.bobberTimeoutSec = Math.max(10, Math.floor(Number(v) || 35))), 'Seconds before recasting a stalled bobber.');
        this.addToggle(
            'Pet Swap After Recast',
            (v) => {
                this.petSwapRecast = !!v;
            },
            'Opens /pets and clicks the configured pet slot after recasting.',
            false
        );
        this.addSlider(
            'Pet Menu Slot',
            10,
            43,
            10,
            (v) => {
                this.petSlot = Math.max(10, Math.min(43, Math.floor(Number(v) || 10)));
            },
            'Slot index inside /pets menu.'
        );
        this.addToggle(
            'Slugfish Mode',
            (v) => {
                this.slugfishMode = !!v;
            },
            'Waits Slugfish Wait Seconds before reeling in.',
            false
        );
        this.addSlider(
            'Slugfish Wait (s)',
            0,
            30,
            20,
            (v) => {
                this.slugfishWaitSec = Math.max(0, Math.min(30, Math.floor(Number(v) || 0)));
            },
            'Minimum bobber age in seconds before reeling.'
        );

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this._cooldownTicks = 0;
        this._bobberCastAt = 0;
        this._biteDelayLeft = -1;
        this.setState(STATE.RECAST);
        this.message('&aEnabled');
    }

    onDisable() {
        this._cooldownTicks = 0;
        this.message('&cDisabled');
    }

    _hasBiteIndicator() {
        const stands = World.getAllEntitiesOfType(ArmorStandEntity);
        if (!stands) return false;
        const isIndexed = typeof stands.length === 'number';
        const len = isIndexed ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;
        for (let i = 0; i < len; i++) {
            const s = isIndexed ? stands[i] : stands.get(i);
            if (!s) continue;
            if (stripFormatting(s.getName?.() || '').trim() !== '!!!') continue;
            // ignore other players' bites: the marker sits on your own bobber
            const hook = getRawPlayer()?.fishing;
            if (!hook || Math.hypot(Number(s.getX()) - Number(hook.getX()), Number(s.getZ()) - Number(hook.getZ())) < 1.5) return true;
        }
        return false;
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._cooldownTicks > 0) {
            this._cooldownTicks--;
            return;
        }

        if (this.state === STATE.WAIT_PETS) {
            if (this.isStateTimedOut(4000)) {
                this.releaseGui();
                this.setState(STATE.WAIT_BITE);
            }
            return;
        }

        if (this.state === STATE.WAIT_BITE) {
            if (Client.isInGui()) return;
            const elapsedMs = this._bobberCastAt > 0 ? Date.now() - this._bobberCastAt : 0;
            const waitSec = this.bobberTimeoutSec + (this.slugfishMode ? this.slugfishWaitSec : 0);
            if (this.autoRecastOnTimeout && elapsedMs >= waitSec * 1000) {
                MovementController.rightClick();
                this._cooldownTicks = this.recastDelayTicks;
                this._biteDelayLeft = -1;
                this.setState(STATE.RECAST);
                return;
            }
            if (this.slugfishMode && elapsedMs < this.slugfishWaitSec * 1000) return;

            if (this._biteDelayLeft > 0) {
                this._biteDelayLeft--;
                return;
            }
            if (this._biteDelayLeft === 0) {
                this._biteDelayLeft = -1;
                MovementController.rightClick();
                this._cooldownTicks = this.recastDelayTicks;
                this.setState(STATE.RECAST);
                return;
            }

            if (!this._hasBiteIndicator()) return;
            if (this.reelDelayTicks > 0) {
                this._biteDelayLeft = this.reelDelayTicks + Math.floor(Math.random() * 4); // nobody reacts identically twice
                return;
            }
            MovementController.rightClick();
            this._cooldownTicks = this.recastDelayTicks;
            this.setState(STATE.RECAST);
            return;
        }

        if (this.state === STATE.RECAST) {
            if (Client.isInGui()) return;
            MovementController.rightClick();
            this._bobberCastAt = Date.now();
            if (this.petSwapRecast) {
                this._cooldownTicks = 3;
                this.setState(STATE.OPEN_PETS);
            } else {
                this._cooldownTicks = 4;
                this.setState(STATE.WAIT_BITE);
            }
            return;
        }

        if (this.state === STATE.OPEN_PETS) {
            const guiToken = this.acquireGui(40);
            if (!guiToken) {
                this.setState(STATE.WAIT_BITE);
                return;
            }
            const token = this.getSessionToken();
            this.setState(STATE.WAIT_PETS);
            ChatLib.command('pets');
            GuiSession.waitForScreen(guiToken, { titlePrefix: 'Pets', timeoutMs: 2500 })
                .then((snap) => {
                    if (!this.isSessionValid(token)) return null;
                    return GuiSession.clickSlot(guiToken, this.petSlot, {
                        expectedContainerId: snap.containerId,
                        button: 'LEFT',
                        timeoutMs: 2000,
                    });
                })
                .then(() => {
                    if (!this.isSessionValid(token)) return null;
                    return GuiSession.close(guiToken, 1200);
                })
                .catch(() => {})
                .finally(() => {
                    if (!this.isSessionValid(token)) return;
                    this.releaseGui();
                    this._cooldownTicks = 4;
                    this.setState(STATE.WAIT_BITE);
                });
        }
    }
}

export const FishingHelper = new FishingHelperModule();
