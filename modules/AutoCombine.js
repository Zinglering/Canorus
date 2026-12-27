// V6 AutoCombine: explicit GuiSession state machine for combining Enchanted Books in /anvil.

import { getItemDisplayName, getItemLore, stripFormatting } from '../core/Compat';
import { GuiSession, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';

const BASE_BOOK_LEVELS = ['I', 'II', 'III', 'IV'];
const EXTENDED_BOOK_LEVELS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

const STATE = {
    OPEN_ANVIL: 'OPEN_ANVIL',
    WAIT_ANVIL: 'WAIT_ANVIL',
    SEARCH_PAIR: 'SEARCH_PAIR',
    WAIT_ACTION: 'WAIT_ACTION',
    FIRST_BOOK: 'FIRST_BOOK',
    SECOND_BOOK: 'SECOND_BOOK',
    COMBINE_BOOKS: 'COMBINE_BOOKS',
    EXTRACT_BOOK: 'EXTRACT_BOOK',
};

function loreContains(item, needle) {
    if (!item) return false;
    const lore = getItemLore(item);
    for (let i = 0; i < lore.length; i++) {
        if (lore[i].includes(needle)) return true;
    }
    return false;
}

class AutoCombineModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Combine',
            subcategory: 'Other',
            description: 'Combines the enchanted books in your inventory in the anvil.',
            tooltip: 'Only combines books that match.',
            theme: '#f1a64b',
            isMacro: true,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.enableLevelTenBooks = false;
        this.actionDelayTicks = 3;
        this.first = null;
        this.second = null;
        this.pendingDelay = 0;
        this.retryCount = 0;

        this.addToggle(
            'Support Level 10 Books',
            (value) => {
                this.enableLevelTenBooks = !!value;
            },
            'Combines books up to level 10. Keep disabled for standard level 5 books.',
            false
        );
        this.addSlider(
            'Action Delay (ticks)',
            1,
            10,
            3,
            (value) => {
                this.actionDelayTicks = Math.max(1, Math.floor(Number(value) || 3));
            },
            'Ticks to wait between anvil clicks.'
        );

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this.first = null;
        this.second = null;
        this.pendingDelay = 0;
        this.retryCount = 0;
        this.openFails = 0;
        if (!this.acquireGui(40, () => this.abort('gui_preempted'))) {
            this.message('&cCould not acquire GUI session.');
            this.abort('gui_busy');
            return;
        }
        this.requestUngrab();
        this.setState(STATE.OPEN_ANVIL);
        this.message('&aEnabled');
    }

    onDisable() {
        this.first = null;
        this.second = null;
        this.pendingDelay = 0;
        this.message('&cDisabled');
    }

    _getAnvilSnapshot() {
        const snap = getContainerSnapshot();
        if (!snap || snap.title !== 'Anvil') return null;
        return snap;
    }

    _parseBookLine(line) {
        if (!line) return null;
        const levels = this.enableLevelTenBooks ? EXTENDED_BOOK_LEVELS : BASE_BOOK_LEVELS;
        const cleaned = stripFormatting(line).trim();
        const match = cleaned.match(new RegExp('^(.*)\\s(' + levels.join('|') + ')$'));
        if (!match) return null;
        const type = match[1].trim();
        if (!type) return null;
        return { type, level: levels.indexOf(match[2]) + 1 };
    }

    _findNextPair(snap) {
        const groups = new Map();
        for (let slot = 30; slot < snap.size; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            if (!getItemDisplayName(item).includes('Enchanted Book')) continue;

            const lore = getItemLore(item);
            let bookData = null;
            for (let i = 0; i < lore.length; i++) {
                bookData = this._parseBookLine(lore[i]);
                if (bookData) break;
            }
            if (!bookData) continue;

            const key = bookData.type + '|' + bookData.level;
            if (!groups.has(key)) {
                groups.set(key, { type: bookData.type, level: bookData.level, books: [] });
            }
            groups.get(key).books.push({ slot, item });
        }

        const maxPairLevel = this.enableLevelTenBooks ? 9 : 4;
        const sorted = Array.from(groups.values()).sort((a, b) => a.level - b.level || a.type.localeCompare(b.type));
        for (let i = 0; i < sorted.length; i++) {
            if (sorted[i].level <= maxPairLevel && sorted[i].books.length >= 2) {
                return [sorted[i].books[0], sorted[i].books[1]];
            }
        }
        return null;
    }

    _onTick() {
        if (this.pendingDelay > 0) {
            this.pendingDelay--;
            return;
        }
        if (this.state === STATE.WAIT_ANVIL || this.state === STATE.WAIT_ACTION) {
            if (this.isStateTimedOut(5000)) {
                this._handleRetry('Timed out waiting for anvil update');
            }
            return;
        }

        if (this.state === STATE.OPEN_ANVIL) {
            const snap = this._getAnvilSnapshot();
            if (snap) {
                this.setState(STATE.SEARCH_PAIR);
                return;
            }
            const token = this.getSessionToken();
            this.setState(STATE.WAIT_ANVIL);
            ChatLib.command('anvil');
            GuiSession.waitForScreen(this._leases.gui, { titlePrefix: 'Anvil', timeoutMs: 4000 })
                .then(() => {
                    if (!this.isSessionValid(token)) return;
                    this.openFails = 0;
                    this.pendingDelay = this.actionDelayTicks;
                    this.setState(STATE.SEARCH_PAIR);
                })
                .catch(() => {
                    if (!this.isSessionValid(token)) return;
                    if (++this.openFails >= 3) {
                        this.message('&c/anvil did not open 3 times (booster cookie needed?), stopping.');
                        this.toggle(false);
                        return;
                    }
                    this._handleRetry('Anvil menu did not open');
                });
            return;
        }

        const snap = this._getAnvilSnapshot();
        if (!snap) {
            this.setState(STATE.OPEN_ANVIL);
            return;
        }

        if (this.state === STATE.SEARCH_PAIR) {
            const pair = this._findNextPair(snap);
            if (!pair) {
                this.message('&eNo combineable pair found.');
                GuiSession.close(this._leases.gui).catch(() => {});
                this.toggle(false);
                return;
            }
            this.first = pair[0];
            this.second = pair[1];
            this.setState(STATE.FIRST_BOOK);
            return;
        }

        if (this.state === STATE.FIRST_BOOK) {
            if (!loreContains(snap.items[22], 'left and right')) {
                this._handleRetry('Anvil not ready for first book');
                return;
            }
            this._performClick(snap.containerId, this.first.slot, true, STATE.SECOND_BOOK);
            return;
        }

        if (this.state === STATE.SECOND_BOOK) {
            if (!loreContains(snap.items[22], 'left and right')) {
                this._handleRetry('Anvil not ready for second book');
                return;
            }
            this._performClick(snap.containerId, this.second.slot, true, STATE.COMBINE_BOOKS);
            return;
        }

        if (this.state === STATE.COMBINE_BOOKS) {
            if (!loreContains(snap.items[22], 'Cost')) {
                this._handleRetry('Combine button not ready');
                return;
            }
            this._performClick(snap.containerId, 22, false, STATE.EXTRACT_BOOK);
            return;
        }

        if (this.state === STATE.EXTRACT_BOOK) {
            if (!snap.items[13] || !loreContains(snap.items[22], 'Claim the result')) {
                this._handleRetry('Result book not ready');
                return;
            }
            this._performClick(snap.containerId, 13, true, STATE.SEARCH_PAIR, true);
        }
    }

    _performClick(containerId, slot, shift, nextState, resetPair) {
        const token = this.getSessionToken();
        this.setState(STATE.WAIT_ACTION);
        GuiSession.clickSlot(this._leases.gui, slot, {
            expectedContainerId: containerId,
            shift: shift === true,
            button: 'LEFT',
            timeoutMs: 3000,
        })
            .then(() => {
                if (!this.isSessionValid(token)) return;
                this.retryCount = 0;
                if (resetPair) {
                    this.first = null;
                    this.second = null;
                }
                this.pendingDelay = this.actionDelayTicks;
                this.setState(nextState);
            })
            .catch(() => {
                if (!this.isSessionValid(token)) return;
                this._handleRetry('Anvil click timed out');
            });
    }

    _handleRetry(reason) {
        this.retryCount++;
        if (this.retryCount > 4) {
            this.message('&c' + reason + ' — resetting anvil.');
            this.retryCount = 0;
            this.first = null;
            this.second = null;
            GuiSession.close(this._leases.gui).catch(() => {});
            this.pendingDelay = 6;
            this.setState(STATE.OPEN_ANVIL);
            return;
        }
        this.pendingDelay = 4;
        if (this.state === STATE.WAIT_ANVIL || this.state === STATE.WAIT_ACTION) {
            this.setState(STATE.SEARCH_PAIR);
        }
    }
}

export const AutoCombine = new AutoCombineModule();
