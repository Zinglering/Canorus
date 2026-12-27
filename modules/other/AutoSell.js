// V6 AutoSell: autonomous Hypixel SkyBlock inventory seller supporting Bazaar (/bz Sell Inventory Now + optional Sell Sacks Now)
// and Booster Cookie NPC Trades (/trades) with hotbar/equipment protection, full-inventory auto-trigger, and macro pause/resume.

import {
    closeCurrentContainer,
    getItemDisplayName,
    getItemLore,
    getItemRegistryName,
    isWorldReady,
    sendServerCommand
} from '../../core/Compat';
import { findSlotInSnapshot, getContainerSnapshot } from '../../core/GuiSession';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { showNotification } from '../../services/NotificationManager';

const SELL_MODES = ['Both (BZ + Trades)', 'Bazaar Only (/bz)', 'Trades Only (/trades)'];
const DEFAULT_TRASH_FILTER = 'Mithril, Titanium, Rune, Glacite, Goblin, Cobblestone, Stone, Hard Stone, Rough, Flawed, Treasurite, Starfall';

// Never NPC-sell tools, weapons, utility items, or drill fuel in /trades
const PROTECTED_KEYWORDS = [
    'drill',
    'pickaxe',
    'gauntlet',
    'aspect',
    'abiphone',
    'pigeon',
    'skyblock menu',
    'quiver',
    'sack',
    'backpack',
    'bag',
    'wand',
    'sword',
    'bow',
    'axe',
    'hoe',
    'rod',
    'hyperion',
    'terminator',
    'juju',
    'talisman',
    'ring',
    'artifact',
    'relic',
    'pet',
    'volta',
    'oil barrel',
    'biofuel',
    'sunflower oil',
    'goblin egg',
    'tasty',
    'minecart',
];

const STATE = {
    IDLE: 'IDLE',
    OPEN_BZ: 'OPEN_BZ',
    WAIT_BZ: 'WAIT_BZ',
    BZ_CONFIRM_INV: 'BZ_CONFIRM_INV',
    BZ_REOPEN_FOR_SACKS: 'BZ_REOPEN_FOR_SACKS',
    BZ_SELL_SACKS: 'BZ_SELL_SACKS',
    BZ_CONFIRM_SACKS: 'BZ_CONFIRM_SACKS',
    CLOSE_BZ: 'CLOSE_BZ',
    OPEN_TRADES: 'OPEN_TRADES',
    WAIT_TRADES: 'WAIT_TRADES',
    SELL_TRADES_LOOP: 'SELL_TRADES_LOOP',
    FINISH: 'FINISH',
};

function hasNothingToSellLore(stack) {
    if (!stack) return true;
    const lore = getItemLore(stack);
    for (let i = 0; i < lore.length; i++) {
        const line = String(lore[i] || '').toLowerCase().trim();
        if (line.includes("don't have anything") || line.includes('nothing to sell') || /you earn:\s*0(?:\.0+)?\s*coins/.test(line)) {
            return true;
        }
    }
    return false;
}

function isConfirmScreenTitle(title) {
    const t = String(title || '').toLowerCase();
    return t.includes('are you sure') || t.includes('confirm');
}

function findBzConfirmSlot(snap, kind) {
    if (!snap || !Array.isArray(snap.items)) return -1;
    const patterns =
        kind === 'sacks'
            ? ['selling whole sacks', 'sell sacks', 'confirm']
            : ['selling whole inventory', 'sell inventory', 'confirm'];
    for (let p = 0; p < patterns.length; p++) {
        const idx = findSlotInSnapshot(snap, patterns[p], { exact: false });
        if (idx >= 0) return idx;
    }
    // Fallback: Hypixel's green confirm button in "Are you sure?" is slot 11
    if (snap.items[11]) {
        const n = getItemDisplayName(snap.items[11]).toLowerCase();
        if (n && !n.includes('cancel') && !n.includes('go back')) return 11;
    }
    return -1;
}

function clickContainerSlot(slot, shift, button) {
    const container = Player.getContainer();
    if (!container || slot < 0) return false;
    try {
        container.click(slot, !!shift, button || 'LEFT');
        return true;
    } catch (error) {
        return false;
    }
}

export function countOccupiedMainInvSlots() {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return 0;
    let count = 0;
    for (let slot = 9; slot < 36; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack) continue;
        const reg = getItemRegistryName(stack);
        const name = getItemDisplayName(stack);
        if ((reg && reg !== 'minecraft:air') || (name && name.length > 0)) count++;
    }
    return count;
}

function isProtectedItemName(lowerName) {
    for (let i = 0; i < PROTECTED_KEYWORDS.length; i++) {
        if (lowerName.includes(PROTECTED_KEYWORDS[i])) return true;
    }
    return false;
}

class AutoSellModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Sell',
            subcategory: 'Utilities',
            description: 'Sells your drops on the Bazaar or to the cookie menu when your inventory is full.',
            tooltip: 'Pauses the macro, keeps your tools and hotbar, and carries on. /v6sell does it at once.',
            theme: '#10b981',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.sellMode = SELL_MODES[0];
        this.autoOnFullInv = true;
        this.minFullSlots = 24;
        this.sellSacksInBz = true;
        this.trashFilter = DEFAULT_TRASH_FILTER;
        this.protectHotbar = true;
        this.clickDelayTicks = 8;
        this.pauseResumeMacros = true;

        this._sellState = STATE.IDLE;
        this._waitTicks = 0;
        this._stateStartedAt = 0;
        this._lastTriggerAt = 0;
        this._pausedMacro = null;
        this._soldCount = 0;
        this._checkTick = 0;

        this.addDropdown(
            'Sell Mode',
            SELL_MODES,
            0,
            (_i, label) => {
                this.sellMode = String(label || SELL_MODES[0]);
            },
            'Sell via Bazaar (/bz), Booster Cookie NPC Trades (/trades), or both in sequence.'
        );
        this.addToggle(
            'Auto Sell On Full Inv',
            (v) => {
                this.autoOnFullInv = !!v;
            },
            'Automatically triggers selling when main inventory slots fill past Min Full Slots.',
            true
        );
        this.addSlider(
            'Min Full Slots',
            18,
            27,
            24,
            (v) => {
                this.minFullSlots = Math.max(18, Math.min(27, Math.floor(Number(v) || 24)));
            },
            'Occupied main inventory slots (out of 27) that trigger Auto Sell.'
        );
        this.addToggle(
            'Sell Sacks In BZ',
            (v) => {
                this.sellSacksInBz = !!v;
            },
            'Also clicks "Sell Sacks Now" when opening Bazaar.',
            true
        );
        this.addTextInput(
            'Trash Filter (Trades)',
            DEFAULT_TRASH_FILTER,
            (v) => {
                this.trashFilter = String(v || '').trim();
            },
            'Comma-separated item name keywords to NPC-sell in /trades (tools/weapons/fuel are always protected).'
        );
        this.addToggle(
            'Protect Hotbar Slots',
            (v) => {
                this.protectHotbar = !!v;
            },
            'Never clicks hotbar slots (1-9) during /trades selling.',
            true
        );
        this.addSlider(
            'Click Delay (ticks)',
            4,
            20,
            8,
            (v) => {
                this.clickDelayTicks = Math.max(4, Math.min(20, Math.floor(Number(v) || 8)));
            },
            'Ticks to pause between GUI clicks (8 ticks ≈ 400ms).'
        );
        this.addToggle(
            'Pause & Resume Macros',
            (v) => {
                this.pauseResumeMacros = !!v;
            },
            'Temporarily pauses active macros while selling and resumes them afterward.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('worldUnload', () => {
            if (this._sellState !== STATE.IDLE) {
                this._finish(false, 'World unloaded during Auto Sell.');
            }
        });
    }

    onEnable() {
        this._resetRuntime();
        this.setState('READY');
        this.message('&aAuto Sell armed (&f' + this.sellMode + '&a)');
    }

    onDisable() {
        if (this._sellState !== STATE.IDLE) {
            if (Client.isInGui()) closeCurrentContainer();
            this._resetRuntime();
        }
        this.message('&cAuto Sell disabled');
    }

    isSelling() {
        return this._sellState !== STATE.IDLE;
    }

    _resetRuntime() {
        this._sellState = STATE.IDLE;
        this._waitTicks = 0;
        this._stateStartedAt = 0;
        this._pausedMacro = null;
        this._soldCount = 0;
        this._checkTick = 0;
    }

    _setSellState(next, waitTicks) {
        this._sellState = next;
        this._waitTicks = Math.max(0, Math.floor(waitTicks || 0));
        this._stateStartedAt = Date.now();
        this.setState(next);
    }

    _matchesTrashFilter(displayName) {
        const lower = String(displayName || '').toLowerCase().trim();
        if (!lower || isProtectedItemName(lower)) return false;
        const terms = String(this.trashFilter || '').split(',');
        for (let i = 0; i < terms.length; i++) {
            const t = terms[i].trim().toLowerCase();
            if (t && lower.includes(t)) return true;
        }
        return false;
    }

    _findNextTrashSlotInSnapshot(snap) {
        if (!snap || !Array.isArray(snap.items)) return -1;
        const start = snap.containerSlotCount;
        const end = this.protectHotbar ? Math.max(start, snap.size - 9) : snap.size;
        for (let i = start; i < end; i++) {
            const stack = snap.items[i];
            if (!stack) continue;
            const name = getItemDisplayName(stack);
            if (this._matchesTrashFilter(name)) return i;
        }
        return -1;
    }

    _shouldRunBz() {
        return this.sellMode !== 'Trades Only (/trades)';
    }

    _shouldRunTrades() {
        return this.sellMode !== 'Bazaar Only (/bz)';
    }

    triggerSell(reason) {
        if (!isWorldReady()) return false;
        if (!this.enabled) this.toggle(true);
        if (this._sellState !== STATE.IDLE) return false;
        const now = Date.now();
        if (now - this._lastTriggerAt < 5000) return false;
        this._lastTriggerAt = now;
        this._soldCount = 0;

        this._pausedMacro = null;
        if (this.pauseResumeMacros) {
            const top = MacroCoordinator.getTopLevelMacro();
            if (top && top !== this && top.enabled) {
                this._pausedMacro = top;
                top.toggle(false);
            }
        }

        this.message('&eAuto Sell triggered' + (reason ? ' (' + reason + ')' : '') + '...');
        if (Client.isInGui()) closeCurrentContainer();

        if (this._shouldRunBz()) {
            this._setSellState(STATE.OPEN_BZ, 4);
        } else {
            this._setSellState(STATE.OPEN_TRADES, 4);
        }
        return true;
    }

    _finish(success, detail) {
        if (Client.isInGui()) closeCurrentContainer();
        const resumeMacro = this._pausedMacro;
        const soldCount = this._soldCount;
        this._resetRuntime();
        this.setState(this.enabled ? 'READY' : 'IDLE');

        if (success) {
            const msg = soldCount > 0 ? 'Sold ' + soldCount + ' batch(es) successfully!' : 'Auto Sell completed.';
            this.message('&a' + msg);
            showNotification('Auto Sell', msg, 'SUCCESS', 3000);
        } else {
            this.message('&eAuto Sell stopped: &7' + (detail || 'done'));
        }

        if (resumeMacro && !resumeMacro.enabled) {
            this.scheduleTicks(12, () => {
                if (!isWorldReady() || resumeMacro.enabled) return;
                resumeMacro.toggle(true);
            });
        }
    }

    _onTick() {
        if (!isWorldReady()) return;

        if (this._sellState === STATE.IDLE) {
            if (!this.autoOnFullInv || Client.isInGui()) return;
            this._checkTick++;
            if (this._checkTick % 40 === 0) {
                const occupied = countOccupiedMainInvSlots();
                if (occupied >= this.minFullSlots) {
                    this.triggerSell(occupied + '/27 slots full');
                }
            }
            return;
        }

        if (this._waitTicks > 0) {
            this._waitTicks--;
            return;
        }

        const elapsed = Date.now() - this._stateStartedAt;

        switch (this._sellState) {
            case STATE.OPEN_BZ: {
                sendServerCommand('bz');
                this._setSellState(STATE.WAIT_BZ, this.clickDelayTicks);
                break;
            }

            case STATE.WAIT_BZ: {
                const snap = getContainerSnapshot();
                if (snap && snap.title.toLowerCase().includes('bazaar')) {
                    const sellInvSlot = findSlotInSnapshot(snap, 'Sell Inventory Now', { exact: false });
                    if (sellInvSlot >= 0 && !hasNothingToSellLore(snap.items[sellInvSlot])) {
                        clickContainerSlot(sellInvSlot, false, 'LEFT');
                        this._setSellState(STATE.BZ_CONFIRM_INV, this.clickDelayTicks);
                        return;
                    }
                    if (this.sellSacksInBz) {
                        this._setSellState(STATE.BZ_SELL_SACKS, this.clickDelayTicks);
                        return;
                    }
                    this._setSellState(STATE.CLOSE_BZ, 4);
                    return;
                }
                if (elapsed > 5000) {
                    if (this._shouldRunTrades()) {
                        this._setSellState(STATE.OPEN_TRADES, 4);
                    } else {
                        this._finish(false, 'Bazaar menu timed out.');
                    }
                }
                break;
            }

            case STATE.BZ_CONFIRM_INV: {
                const snap = getContainerSnapshot();
                if (snap && isConfirmScreenTitle(snap.title)) {
                    const confirmSlot = findBzConfirmSlot(snap, 'inventory');
                    if (confirmSlot >= 0) {
                        clickContainerSlot(confirmSlot, false, 'LEFT');
                        this._soldCount++;
                        this._setSellState(this.sellSacksInBz ? STATE.BZ_REOPEN_FOR_SACKS : STATE.CLOSE_BZ, this.clickDelayTicks + 4);
                        return;
                    }
                }
                if (elapsed > 1800) {
                    this._setSellState(this.sellSacksInBz ? STATE.BZ_REOPEN_FOR_SACKS : STATE.CLOSE_BZ, 4);
                }
                break;
            }

            case STATE.BZ_REOPEN_FOR_SACKS: {
                const snap = getContainerSnapshot();
                if (snap && snap.title.toLowerCase().includes('bazaar')) {
                    this._setSellState(STATE.BZ_SELL_SACKS, this.clickDelayTicks);
                    return;
                }
                if (!Client.isInGui() && elapsed > 300) {
                    sendServerCommand('bz');
                    this._setSellState(STATE.BZ_SELL_SACKS, this.clickDelayTicks + 4);
                    return;
                }
                if (elapsed > 3500) {
                    if (Client.isInGui()) closeCurrentContainer();
                    sendServerCommand('bz');
                    this._setSellState(STATE.BZ_SELL_SACKS, this.clickDelayTicks + 4);
                }
                break;
            }

            case STATE.BZ_SELL_SACKS: {
                const snap = getContainerSnapshot();
                if (snap && snap.title.toLowerCase().includes('bazaar')) {
                    const sackSlot = findSlotInSnapshot(snap, 'Sell Sacks Now', { exact: false });
                    if (sackSlot >= 0 && !hasNothingToSellLore(snap.items[sackSlot])) {
                        clickContainerSlot(sackSlot, false, 'LEFT');
                        this._setSellState(STATE.BZ_CONFIRM_SACKS, this.clickDelayTicks);
                        return;
                    }
                    this._setSellState(STATE.CLOSE_BZ, 4);
                    return;
                }
                if (elapsed > 4500) {
                    this._setSellState(STATE.CLOSE_BZ, 4);
                }
                break;
            }

            case STATE.BZ_CONFIRM_SACKS: {
                const snap = getContainerSnapshot();
                if (snap && isConfirmScreenTitle(snap.title)) {
                    const confirmSlot = findBzConfirmSlot(snap, 'sacks');
                    if (confirmSlot >= 0) {
                        clickContainerSlot(confirmSlot, false, 'LEFT');
                        this._soldCount++;
                        this._setSellState(STATE.CLOSE_BZ, this.clickDelayTicks + 4);
                        return;
                    }
                }
                if (elapsed > 1800) {
                    this._setSellState(STATE.CLOSE_BZ, 4);
                }
                break;
            }

            case STATE.CLOSE_BZ: {
                if (Client.isInGui()) closeCurrentContainer();
                if (this._shouldRunTrades()) {
                    this._setSellState(STATE.OPEN_TRADES, this.clickDelayTicks);
                } else {
                    this._setSellState(STATE.FINISH, 2);
                }
                break;
            }

            case STATE.OPEN_TRADES: {
                sendServerCommand('trades');
                this._setSellState(STATE.WAIT_TRADES, this.clickDelayTicks);
                break;
            }

            case STATE.WAIT_TRADES: {
                const snap = getContainerSnapshot();
                if (snap && snap.title.toLowerCase().includes('trades')) {
                    this._setSellState(STATE.SELL_TRADES_LOOP, 4);
                    return;
                }
                if (elapsed > 4500) {
                    // No Booster Cookie or /trades unavailable -> finish gracefully
                    this._finish(this._soldCount > 0, 'Trades menu did not open (Booster Cookie required).');
                }
                break;
            }

            case STATE.SELL_TRADES_LOOP: {
                const snap = getContainerSnapshot();
                if (!snap || !snap.title.toLowerCase().includes('trades')) {
                    this._setSellState(STATE.FINISH, 2);
                    return;
                }
                const nextSlot = this._findNextTrashSlotInSnapshot(snap);
                if (nextSlot >= 0) {
                    clickContainerSlot(nextSlot, false, 'LEFT');
                    this._soldCount++;
                    this._waitTicks = this.clickDelayTicks;
                    this._stateStartedAt = Date.now();
                    return;
                }
                this._setSellState(STATE.FINISH, 4);
                break;
            }

            case STATE.FINISH: {
                this._finish(true);
                break;
            }
        }
    }
}

export const AutoSell = new AutoSellModule();
