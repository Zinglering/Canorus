// V6 AutoForge: claims completed Dwarven Forge slots and starts new forge items via GuiSession.

import { BaseProfile } from '../../config/BaseProfile';
import { getItemDisplayName, getItemLore, isWorldReady } from '../../core/Compat';
import { GuiSession, findSlotInSnapshot, getContainerSnapshot } from '../../core/GuiSession';
import { ModuleBase } from '../../core/Lifecycle';

const FORGE_SLOTS = [10, 11, 12, 13, 14, 15, 16];

const STATE = {
    WAIT_FORGE: 'WAIT_FORGE',
    CLAIM_READY: 'CLAIM_READY',
    START_EMPTY: 'START_EMPTY',
    SELECT_PROCESS: 'SELECT_PROCESS',
    SELECT_ITEM: 'SELECT_ITEM',
    CONFIRM_FORGE: 'CONFIRM_FORGE',
    WAIT_ACK: 'WAIT_ACK',
};

function itemLoreIncludes(item, needle) {
    const lore = getItemLore(item);
    const target = String(needle || '').toLowerCase();
    for (let i = 0; i < lore.length; i++) {
        if (lore[i].toLowerCase().includes(target)) return true;
    }
    return false;
}

class AutoForgeModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Forge',
            subcategory: 'Other',
            description: 'Automatically claims finished Forge items and restarts empty slots.',
            tooltip: 'Open the Forge menu with your desired item name configured to auto-claim & refill.',
            theme: '#f97316',
            isMacro: true,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.targetItem = 'Refined Titanium';
        this.processCategory = 'Refining';
        this.clickDelayTicks = 3;
        this.autoClaimCompleted = true;
        this.autoStartEmpty = true;
        this._delayTicks = 0;

        this.addTextInput(
            'Item To Forge',
            'Refined Titanium',
            (v) => {
                this.targetItem = String(v || '').trim();
            },
            'Exact item name to start in empty Forge slots.'
        );
        this.addDropdown(
            'Forge Process',
            ['Refining', 'Forging', 'Tools', 'Gear', 'Reforge Stones', 'Drill Parts', 'Perfect Gemstones', 'Pets', 'Other'],
            0,
            (_idx, label) => {
                this.processCategory = String(label || 'Refining');
            },
            'Category inside the Select Process menu.'
        );
        this.addSlider('Click Delay (ticks)', 1, 12, 3, (v) => (this.clickDelayTicks = Math.max(1, Math.floor(Number(v) || 3))), 'Minimum tick delay between Forge GUI clicks.');
        this.addToggle('Auto Claim Completed', (v) => (this.autoClaimCompleted = !!v), 'Automatically claims finished Forge slots.', true);
        this.addToggle('Auto Start Empty Slots', (v) => (this.autoStartEmpty = !!v), 'Automatically refills empty Forge slots with Item To Forge.', true);

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this._delayTicks = 0;
        if (!this.acquireGui(40, () => this.abort('gui_preempted'))) {
            this.abort('gui_busy');
            return;
        }
        this.setState(STATE.WAIT_FORGE);
        this.message('&aEnabled — open the Forge menu to claim & start ' + this.targetItem);
    }

    onDisable() {
        this._delayTicks = 0;
        this.message('&cDisabled');
    }

    _click(snap, slot, nextState) {
        const token = this.getSessionToken();
        this.setState(STATE.WAIT_ACK);
        GuiSession.clickSlot(this._leases.gui, slot, {
            expectedContainerId: snap.containerId,
            button: 'LEFT',
            timeoutMs: 3000,
        })
            .then(() => {
                if (!this.isSessionValid(token)) return;
                this._delayTicks = Math.max(this.clickDelayTicks, BaseProfile.getGuiDelayTicks());
                this.setState(nextState);
            })
            .catch(() => {
                if (!this.isSessionValid(token)) return;
                this._delayTicks = 4;
                this.setState(STATE.WAIT_FORGE);
            });
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._delayTicks > 0) {
            this._delayTicks--;
            return;
        }
        if (this.state === STATE.WAIT_ACK) {
            if (this.isStateTimedOut(4000)) this.setState(STATE.WAIT_FORGE);
            return;
        }

        if (!Client.isInGui()) {
            if (this.state === STATE.SELECT_ITEM && this.isStateTimedOut(2000)) this.setState(STATE.WAIT_FORGE);
            return;
        }
        const snap = getContainerSnapshot();
        if (!snap) return;

        if (snap.title === 'The Forge') {
            if (this.autoClaimCompleted) {
                for (let i = 0; i < FORGE_SLOTS.length; i++) {
                    const slot = FORGE_SLOTS[i];
                    const item = snap.items[slot];
                    if (!item) continue;
                    if (itemLoreIncludes(item, 'Click to claim')) {
                        this._click(snap, slot, STATE.WAIT_FORGE);
                        return;
                    }
                }
            }
            if (!this.autoStartEmpty || !this.targetItem) return;
            for (let i = 0; i < FORGE_SLOTS.length; i++) {
                const slot = FORGE_SLOTS[i];
                const item = snap.items[slot];
                if (!item) continue;
                const name = getItemDisplayName(item).toLowerCase();
                if (name.includes('empty slot') || itemLoreIncludes(item, 'Click to select')) {
                    this._click(snap, slot, STATE.SELECT_PROCESS);
                    return;
                }
            }
            this.message('&aAll Forge slots active!');
            GuiSession.close(this._leases.gui).catch(() => {});
            this.toggle(false);
            return;
        }

        if (snap.title === 'Select Process') {
            const slot = findSlotInSnapshot(snap, this.processCategory, { exact: false });
            if (slot >= 0) this._click(snap, slot, STATE.SELECT_ITEM);
            return;
        }

        if (snap.title.startsWith('Confirm Process')) {
            const confirmSlot = findSlotInSnapshot(snap, 'Confirm', { exact: false });
            if (confirmSlot >= 0) this._click(snap, confirmSlot, STATE.WAIT_FORGE);
            return;
        }

        // Only right after picking a category, otherwise any menu holding the item gets clicked
        if (this.state !== STATE.SELECT_ITEM) return;
        const itemSlot = findSlotInSnapshot(snap, this.targetItem, { exact: false });
        if (itemSlot >= 0) {
            this._click(snap, itemSlot, STATE.CONFIRM_FORGE);
        }
    }
}

export const AutoForge = new AutoForgeModule();
