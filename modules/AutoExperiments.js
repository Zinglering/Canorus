// V6 port of AutoExperiments built strictly on V6/core (Compat, GuiSession, Navigation, Lifecycle).

import {
    getBackingContainerItem,
    getItemDisplayName,
    getItemIdentityKey,
    getItemLore,
    hasItemGlint,
    isWorldReady
} from '../core/Compat';
import { GuiSession, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';
import { MovementController } from '../core/Navigation';

const SLOTS = {
    CHRONOMATRON: 29,
    ULTRASEQUENCER: 33,
    SUPERPAIRS: 22,
    RENEW: 31,
    CONTROL: 49,
    BOTTLE_MENU: 50,
    GRAND_BOTTLE: 12,
    TITANIC_BOTTLE: 14,
};

const STATES = {
    WAITING: 'WAITING',
    DECIDING: 'DECIDING',
    ULTRASEQUENCER: 'ULTRASEQUENCER',
    CHRONOMATRON: 'CHRONOMATRON',
    SUPERPAIRS: 'SUPERPAIRS',
    EXPERIMENT_OVER: 'EXPERIMENT_OVER',
    REOPENING: 'REOPENING',
    BUYING_XP: 'BUYING_XP',
    SUPERPAIRS_REWARDS: 'SUPERPAIRS_REWARDS',
};

const GUI_LEASE_PRIORITY = 10;
const CLICK_TIMEOUT_MS = 3000;
const REOPEN_TIMEOUT_MS = 4000;

function loreContains(item, needle) {
    const lore = getItemLore(item);
    const target = String(needle || '').toLowerCase();
    for (let i = 0; i < lore.length; i++) {
        if (lore[i].toLowerCase().includes(target)) return true;
    }
    return false;
}

class AutoExperimentsModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Experiments',
            subcategory: 'Skills',
            description: 'Solves Chronomatron, Ultrasequencer and Superpairs.',
            tooltip: 'Open the Experimentation Table and it starts.',
            isMacro: false,
            autoDisableOnWorldUnload: true,
        });

        this.actionDelay = 250;
        this.serumCountValue = 0;
        this.getMaxXpEnabled = false;
        this.automaticSuperpairs = true;
        this.ignoreEnchantingXp = false;
        this.bindToggleKey();

        this.addSlider(
            'Action Delay (ms)',
            100,
            1000,
            250,
            (value) => {
                this.actionDelay = Math.max(100, Math.floor(Number(value) || 250));
            },
            'Minimum delay between experiment table clicks.'
        );
        this.addSlider(
            'Metaphysical Serums',
            0,
            3,
            0,
            (value) => {
                this.serumCountValue = Math.max(0, Math.min(3, Math.floor(Number(value) || 0)));
            },
            'Number of Metaphysical Serums consumed (reduces required click depth).'
        );
        this.addToggle(
            'Auto Superpairs',
            (value) => {
                this.automaticSuperpairs = !!value;
            },
            'Automatically starts and solves Superpairs after addons.',
            true
        );
        this.addToggle(
            'Get Max XP',
            (value) => {
                this.getMaxXpEnabled = !!value;
            },
            'Continues Chronomatron/Ultrasequencer to max bonus clicks.',
            false
        );
        this.addToggle(
            'Ignore Enchanting XP',
            (value) => {
                this.ignoreEnchantingXp = !!value;
            },
            'Skips Enchanting XP bottle pairs in Superpairs.',
            false
        );

        this.ultrasequencerOrder = new Map();
        this.chronomatronOrder = [];
        this.ultraPatternCaptured = false;
        this.clicks = 0;
        this.lastSlot49Item = null;
        this.lastClickTime = 0;
        this.buyXpTargetLevel = 0;
        this.boughtXP = false;
        this.maxEnchanting = false;
        this.superpairsRewardsClaimed = false;
        this.superpairsCards = new Map();
        this.superpairsPendingSlot = null;
        this.superpairsCurrentKey = null;
        this._busy = false;
        this._guiToken = null;

        this.on('tick', () => this.onTick());
    }

    configure(opts) {
        const cfg = opts || {};
        if (Number.isFinite(cfg.actionDelay)) this.actionDelay = Math.max(50, Math.min(2000, cfg.actionDelay));
        if (Number.isFinite(cfg.serumCountValue)) this.serumCountValue = Math.max(0, Math.min(3, Math.floor(cfg.serumCountValue)));
        if (typeof cfg.getMaxXpEnabled === 'boolean') this.getMaxXpEnabled = cfg.getMaxXpEnabled;
        if (typeof cfg.automaticSuperpairs === 'boolean') this.automaticSuperpairs = cfg.automaticSuperpairs;
        if (typeof cfg.ignoreEnchantingXp === 'boolean') this.ignoreEnchantingXp = cfg.ignoreEnchantingXp;
    }

    log(msg) {
        ChatLib.chat('&b[V6 AutoExperiments] &f' + msg);
    }

    onEnable() {
        this.reset();
    }

    onDisable() {
        this.reset();
        this._releaseGuiToken();
    }

    reset() {
        this.ultrasequencerOrder.clear();
        this.chronomatronOrder = [];
        this.ultraPatternCaptured = false;
        this.clicks = 0;
        this.lastSlot49Item = null;
        this.lastClickTime = Date.now();
        this.buyXpTargetLevel = 0;
        this.boughtXP = false;
        this.maxEnchanting = false;
        this.superpairsRewardsClaimed = false;
        this.superpairsCards.clear();
        this.superpairsPendingSlot = null;
        this.superpairsCurrentKey = null;
        this._busy = false;
        this.setState(STATES.WAITING);
    }

    _ensureGuiToken() {
        if (this._guiToken && GuiSession.isOwner(this._guiToken)) return this._guiToken;
        const token = this.acquireGui(GUI_LEASE_PRIORITY, () => {
            this._guiToken = null;
            this._busy = false;
            this.setState(STATES.WAITING);
        });
        this._guiToken = token;
        return token;
    }

    _releaseGuiToken() {
        this._guiToken = null;
        this.releaseGui();
    }

    _canClick(minDelayMs) {
        if (this._busy) return false;
        const delay = Number.isFinite(minDelayMs) ? minDelayMs : this.actionDelay;
        return Date.now() - (this.lastClickTime || 0) >= delay;
    }

    _performClick(snap, slot, button, onSuccess) {
        if (this._busy || !snap || snap.containerId === null) return false;
        const guiToken = this._ensureGuiToken();
        if (!guiToken) return false;

        const sessionToken = this.getSessionToken();
        this._busy = true;
        this.lastClickTime = Date.now();

        GuiSession.clickSlot(guiToken, slot, {
            button: button || 'MIDDLE',
            expectedContainerId: snap.containerId,
            timeoutMs: CLICK_TIMEOUT_MS,
        })
            .then((nextSnap) => {
                if (!this.isSessionValid(sessionToken)) return;
                this._busy = false;
                this.lastClickTime = Date.now();
                if (typeof onSuccess === 'function') onSuccess(nextSnap);
            })
            .catch(() => {
                if (!this.isSessionValid(sessionToken)) return;
                this._busy = false;
                this.lastClickTime = Date.now();
            });

        return true;
    }

    _performClose(onClosed) {
        if (this._busy) return false;
        const guiToken = this._ensureGuiToken();
        if (!guiToken) return false;

        const sessionToken = this.getSessionToken();
        this._busy = true;

        GuiSession.close(guiToken, 2000)
            .then(() => {
                if (!this.isSessionValid(sessionToken)) return;
                this._busy = false;
                this.lastClickTime = Date.now();
                if (typeof onClosed === 'function') onClosed();
            })
            .catch(() => {
                if (!this.isSessionValid(sessionToken)) return;
                this._busy = false;
                this.setState(STATES.WAITING);
                this._releaseGuiToken();
            });

        return true;
    }

    onTick() {
        if (!isWorldReady() || this._busy) return;

        if (this.state === STATES.REOPENING) {
            if (this.isStateTimedOut(REOPEN_TIMEOUT_MS + 2000)) {
                this.setState(STATES.WAITING);
                this._releaseGuiToken();
            }
            return;
        }

        const snap = getContainerSnapshot();
        if (!snap || !snap.title) {
            if (this.state !== STATES.WAITING) {
                this.setState(STATES.WAITING);
            }
            if (this._guiToken) this._releaseGuiToken();
            return;
        }

        const nextState = this.detectState(snap.title);
        if (nextState === STATES.WAITING) {
            if (this.state !== STATES.WAITING) this.setState(STATES.WAITING);
            if (this._guiToken) this._releaseGuiToken();
            return;
        }

        if (nextState !== this.state) {
            this._transitionToExperimentState(nextState);
        }

        if (!this._ensureGuiToken()) return;

        switch (this.state) {
            case STATES.EXPERIMENT_OVER:
                this.log('&aExperiment completed! Reopening...');
                this.startReopenSequence();
                break;
            case STATES.DECIDING:
                this.handleDeciding(snap);
                break;
            case STATES.ULTRASEQUENCER:
                this.handleUltrasequencer(snap);
                break;
            case STATES.CHRONOMATRON:
                this.handleChronomatron(snap);
                break;
            case STATES.BUYING_XP:
                this.handleBuyingXp(snap);
                break;
            case STATES.SUPERPAIRS:
                if (this.automaticSuperpairs) this.handleSuperpairs(snap);
                break;
            case STATES.SUPERPAIRS_REWARDS:
                if (this.automaticSuperpairs) this.handleSuperpairsRewards(snap);
                break;
        }
    }

    detectState(title) {
        if (title === 'Experiment Over') return STATES.EXPERIMENT_OVER;
        if (title.startsWith('Chronomatron (')) return STATES.CHRONOMATRON;
        if (title.startsWith('Ultrasequencer (')) return STATES.ULTRASEQUENCER;
        if (title.startsWith('Superpairs (')) return STATES.SUPERPAIRS;
        if (title === 'Superpairs Rewards') return STATES.SUPERPAIRS_REWARDS;
        if (title === 'Bottles of Enchanting') return STATES.BUYING_XP;
        if (title === 'Experimentation Table' || title.endsWith('Stakes')) return STATES.DECIDING;
        return STATES.WAITING;
    }

    _transitionToExperimentState(newState) {
        this.setState(newState);
        this.lastClickTime = Date.now();

        if (newState === STATES.CHRONOMATRON) {
            this.chronomatronOrder = [];
            this.clicks = 0;
        } else if (newState === STATES.ULTRASEQUENCER) {
            this.ultraPatternCaptured = false;
            this.ultrasequencerOrder.clear();
            this.clicks = 0;
            this.lastSlot49Item = null;
        } else if (newState === STATES.SUPERPAIRS) {
            this.superpairsCards.clear();
            this.superpairsPendingSlot = null;
            this.superpairsCurrentKey = null;
        } else if (newState === STATES.DECIDING) {
            this.lastSlot49Item = null;
        }
    }

    handleDeciding(snap) {
        if (!this._canClick()) return;
        const items = snap.items;

        if (this.renewRequired(items)) {
            this.renewExperiments(snap);
            return;
        }

        if (this.buyXpTargetLevel > 0) {
            this._performClick(snap, SLOTS.BOTTLE_MENU, 'MIDDLE');
            return;
        }

        if (this.onCooldown(items[SLOTS.SUPERPAIRS])) {
            this._performClose(() => {
                this.reset();
                this._releaseGuiToken();
                this.log('&aExperiments complete.');
            });
            return;
        }

        if (this.isStakeSelection('Chronomatron', snap.title)) {
            this.selectHighestStake(snap, [24, 23, 22, 21, 20]);
            return;
        }
        if (this.isStakeSelection('Ultrasequencer', snap.title)) {
            this.selectHighestStake(snap, [23, 22, 21]);
            return;
        }
        if (this.isStakeSelection('Superpairs', snap.title)) {
            if (this.automaticSuperpairs) this.selectSuperpairsStake(snap);
            return;
        }

        if (!this.isCompleted(items[21])) {
            this._performClick(snap, SLOTS.CHRONOMATRON, 'MIDDLE');
            return;
        }
        if (!this.isCompleted(items[23])) {
            this._performClick(snap, SLOTS.ULTRASEQUENCER, 'MIDDLE');
            return;
        }
        if (!this.automaticSuperpairs) return;

        this._performClick(snap, SLOTS.SUPERPAIRS, 'MIDDLE', () => {
            this.log('Superpairs ready');
        });
    }

    handleUltrasequencer(snap) {
        const items = snap.items;
        const maxDepth = this.getMaxDepth(7, 9, 20);
        const control = this.getControlState(items);
        if (!control) return;

        if (control.isGlow && control.wasClockLastFrame) {
            this.ultraPatternCaptured = false;
            this.ultrasequencerOrder.clear();
            this.clicks = 0;
        }

        if (control.isGlow) {
            const captured = this.captureUltrasequencerOrder(items);
            if (captured.size > this.ultrasequencerOrder.size) {
                this.ultrasequencerOrder = captured;
                this.ultraPatternCaptured = true;
                this.clicks = 0;
                if (this.ultrasequencerOrder.size > maxDepth) {
                    this.startReopenSequence();
                    return;
                }
            }
        }

        if (control.isClock && this.ultraPatternCaptured && this._canClick() && this.ultrasequencerOrder.has(this.clicks)) {
            const targetSlot = this.ultrasequencerOrder.get(this.clicks);
            this._performClick(snap, targetSlot, 'MIDDLE', () => {
                this.clicks++;
            });
            return;
        }

        this.lastSlot49Item = control.name;
    }

    handleChronomatron(snap) {
        const items = snap.items;
        const maxDepth = this.getMaxDepth(9, 12, 15);
        const control = this.getControlState(items);
        if (!control) return;

        const guiRound = this.getChronomatronRound(items);
        const expectedLen = Math.min(maxDepth, guiRound || this.chronomatronOrder.length + 1);

        if (guiRound && guiRound - 1 === maxDepth) {
            this.startReopenSequence();
            return;
        }

        if (control.isClock && this.chronomatronOrder.length < expectedLen) {
            this.clicks = 0;
            const upper = Math.min(44, items.length - 1);
            for (let i = 9; i <= upper; i++) {
                if (items[i] && hasItemGlint(items[i])) {
                    this.chronomatronOrder.push(i);
                    break;
                }
            }
        } else if (control.isClock && this.chronomatronOrder.length > this.clicks && this._canClick()) {
            this._performClick(snap, this.chronomatronOrder[this.clicks], 'LEFT', () => {
                this.clicks++;
            });
            return;
        }

        if (control.isGlow && this.clicks >= this.chronomatronOrder.length && this.chronomatronOrder.length > 0) {
            this.clicks = 0;
        }
        this.lastSlot49Item = control.name;
    }

    handleSuperpairs(snap) {
        const items = snap.items.slice();
        if (getItemDisplayName(items[4]) === 'Remaining Clicks: 0') {
            this.startReopenSequence();
            return;
        }

        // Read backing container slots so client overlay mods cannot mask revealed cards
        const upper = Math.min(44, items.length - 1);
        for (let slot = 9; slot <= upper; slot++) {
            const backing = getBackingContainerItem(slot);
            if (backing) items[slot] = backing;
        }

        let proceedSlot = -1;
        for (let slot = 9; slot <= upper; slot++) {
            if (loreContains(items[slot], 'Click any to proceed!')) {
                proceedSlot = slot;
                break;
            }
        }
        if (proceedSlot !== -1) {
            if (this._canClick(Math.max(this.actionDelay, 1000))) {
                this._performClick(snap, proceedSlot, 'MIDDLE');
            }
            return;
        }

        if (this.superpairsPendingSlot !== null) {
            const pendingItem = items[this.superpairsPendingSlot];
            if (!pendingItem || this.isSuperpairsHidden(pendingItem)) {
                if (
                    pendingItem &&
                    getItemDisplayName(pendingItem) !== '?' &&
                    this._canClick(Math.max(this.actionDelay, 1000))
                ) {
                    this._performClick(snap, this.superpairsPendingSlot, 'MIDDLE');
                }
                return;
            }

            const powerup = this.isSuperpairsPowerup(pendingItem);
            const ignored = powerup || (this.ignoreEnchantingXp && getItemDisplayName(pendingItem).includes('Enchanting Exp'));
            const key = ignored ? null : this.getSuperpairsKey(pendingItem);
            if (!powerup) this.superpairsCurrentKey = key;
            this.superpairsCards.set(this.superpairsPendingSlot, key);
            this.superpairsPendingSlot = null;
        }

        if (!this._canClick()) return;
        for (let slot = 9; slot <= upper; slot++) {
            if (getItemDisplayName(items[slot]) === '?') return;
        }

        const hiddenSlots = [];
        const knownByKey = new Map();
        let knownPairSlot = null;
        let choosingSecondCard = false;

        for (let slot = 9; slot <= upper; slot++) {
            if (slot === this.superpairsPendingSlot || !this.isSuperpairsHidden(items[slot])) continue;
            hiddenSlots.push(slot);
            if (getItemDisplayName(items[slot]) === 'Click a second button!') choosingSecondCard = true;

            const key = this.superpairsCards.get(slot);
            if (!key) continue;
            if (knownByKey.has(key) && knownPairSlot === null) knownPairSlot = slot;
            else knownByKey.set(key, slot);
        }

        let nextSlot = choosingSecondCard ? null : knownPairSlot;
        if (choosingSecondCard && this.superpairsCurrentKey && knownByKey.has(this.superpairsCurrentKey)) {
            nextSlot = knownByKey.get(this.superpairsCurrentKey);
        }

        if (nextSlot === null) {
            for (let i = 0; i < hiddenSlots.length; i++) {
                if (!this.superpairsCards.has(hiddenSlots[i])) {
                    nextSlot = hiddenSlots[i];
                    break;
                }
            }
        }
        if (nextSlot === null && hiddenSlots.length > 0) nextSlot = hiddenSlots[0];

        if (nextSlot !== null) {
            this._performClick(snap, nextSlot, 'MIDDLE', () => {
                this.superpairsPendingSlot = nextSlot;
            });
        }
    }

    handleSuperpairsRewards(snap) {
        if (this.superpairsRewardsClaimed) {
            this.superpairsRewardsClaimed = false;
            this.startReopenSequence();
            return;
        }

        const rewardItem = snap.items[13];
        if (!rewardItem) return;

        if (this._canClick() && loreContains(rewardItem, 'Click to claim rewards')) {
            this.log('&a[Superpairs] Claiming rewards...');
            this._performClick(snap, 13, 'LEFT', () => {
                // Claiming rewards closes the GUI server-side; reopen the table right away
                this.superpairsRewardsClaimed = false;
                this.startReopenSequence();
            });
        }
    }

    handleBuyingXp(snap) {
        if (this.buyXpTargetLevel <= 0) return;
        const items = snap.items;

        const currentLevel = this.extractXpLevel(items[SLOTS.GRAND_BOTTLE]);
        if (currentLevel >= this.buyXpTargetLevel) {
            this.buyXpTargetLevel = 0;
            if (this.boughtXP) {
                this.boughtXP = false;
                this.startReopenSequence();
                return;
            }
            this._performClose(() => {
                this.setState(STATES.WAITING);
                this._releaseGuiToken();
                this.log('&cNot enough bits!');
            });
            return;
        }

        const slot = this.buyXpTargetLevel <= 100 ? SLOTS.GRAND_BOTTLE : SLOTS.TITANIC_BOTTLE;
        if (items[slot] && this._canClick()) {
            this._performClick(snap, slot, 'MIDDLE', () => {
                this.boughtXP = true;
                this.lastClickTime = Date.now() + 1000;
            });
        }
    }

    startReopenSequence() {
        const guiToken = this._ensureGuiToken();
        if (!guiToken) return;

        const sessionToken = this.getSessionToken();
        this.setState(STATES.REOPENING);
        this._busy = true;

        // 1. Deduplicated close + wait for !Client.isInGui()
        GuiSession.close(guiToken, 2000)
            .then(() => {
                if (!this.isSessionValid(sessionToken)) return;
                this.ultrasequencerOrder.clear();
                this.chronomatronOrder = [];
                this.ultraPatternCaptured = false;
                this.clicks = 0;
                this.lastSlot49Item = null;
                this.superpairsCards.clear();
                this.superpairsPendingSlot = null;
                this.superpairsCurrentKey = null;

                const delayTicks = Math.max(4, Math.ceil(this.actionDelay / 50));
                this.scheduleTicks(delayTicks, () => {
                    if (!this.isSessionValid(sessionToken) || !GuiSession.isOwner(guiToken)) return;

                    // If the server opened a follow-up screen (e.g. Experiment Over / Superpairs Rewards), handle it instead of clicking
                    if (Client.isInGui()) {
                        this._busy = false;
                        this.lastClickTime = Date.now();
                        this.setState(STATES.WAITING);
                        return;
                    }

                    this.log('&aReopening Experimentation Table...');

                    const moveToken = this.acquireMovement(GUI_LEASE_PRIORITY);
                    if (moveToken) {
                        MovementController.rightClick(moveToken);
                        this.releaseMovement();
                    }

                    // 2. Wait for the reopened Experimentation Table screen with bounded timeout
                    GuiSession.waitForScreen(guiToken, {
                        minPopulated: 1,
                        timeoutMs: REOPEN_TIMEOUT_MS,
                    })
                        .then(() => {
                            if (!this.isSessionValid(sessionToken)) return;
                            this._busy = false;
                            this.lastClickTime = Date.now();
                            this.setState(STATES.WAITING);
                        })
                        .catch(() => {
                            if (!this.isSessionValid(sessionToken)) return;
                            this._busy = false;
                            this.setState(STATES.WAITING);
                            this._releaseGuiToken();
                        });
                });
            })
            .catch(() => {
                if (!this.isSessionValid(sessionToken)) return;
                this._busy = false;
                this.setState(STATES.WAITING);
                this._releaseGuiToken();
            });
    }

    getMaxDepth(normalDepth, maxEnchantingDepth, maxXpDepth) {
        if (this.getMaxXpEnabled) return maxXpDepth;
        return (this.maxEnchanting ? maxEnchantingDepth : normalDepth) - this.serumCountValue;
    }

    getControlState(items) {
        const item = items[SLOTS.CONTROL];
        if (!item) return null;
        const name = getItemDisplayName(item);
        return {
            name,
            isGlow: name === 'Remember the pattern!',
            isClock: name.startsWith('Timer:'),
            wasClockLastFrame: typeof this.lastSlot49Item === 'string' && this.lastSlot49Item.startsWith('Timer:'),
        };
    }

    captureUltrasequencerOrder(items) {
        const order = new Map();
        const upper = Math.min(44, items.length - 1);
        for (let i = 9; i <= upper; i++) {
            const stack = getBackingContainerItem(i) || items[i];
            if (!stack || !this.isDye(stack)) continue;
            const rawCount = typeof stack.getStackSize === 'function' ? Number(stack.getStackSize()) : 0;
            const nameNum = Number.parseInt(getItemDisplayName(stack).trim(), 10);
            const count = Number.isFinite(rawCount) && rawCount >= 1 ? rawCount : nameNum;
            if (Number.isFinite(count) && count >= 1) {
                order.set(count - 1, i);
            }
        }
        return order;
    }

    selectHighestStake(snap, slots) {
        for (let i = 0; i < slots.length; i++) {
            const slot = slots[i];
            if (snap.items[slot] && !this.isLocked(snap.items[slot])) {
                if (slot === 24) this.maxEnchanting = true;
                return this._performClick(snap, slot, 'MIDDLE');
            }
        }
        return false;
    }

    selectSuperpairsStake(snap) {
        const stakeSlots = [32, 31, 30, 23, 22, 21];
        for (let i = 0; i < stakeSlots.length; i++) {
            const slot = stakeSlots[i];
            const item = snap.items[slot];
            if (!item || this.isLocked(item)) continue;

            const lore = getItemLore(item);
            const lastLine = lore.length > 0 ? lore[lore.length - 1] : '';

            if (lastLine.includes('Click to play!')) {
                return this._performClick(snap, slot, 'MIDDLE');
            }
            if (lastLine.includes('Not enough experience!')) {
                const requiredXp = this.extractStakeCost(item);
                if (requiredXp > 0) {
                    this.buyXpTargetLevel = requiredXp;
                    this.log('&eNeed more XP for Superpairs. Reopening to buy bottles...');
                    this.startReopenSequence();
                    return true;
                }
            }
        }
        return false;
    }

    extractStakeCost(item) {
        const lore = getItemLore(item);
        for (let i = 0; i < lore.length; i++) {
            const match = lore[i].match(/Starting\s+cost:\s*(\d+)\s*XP\s*Levels?/i);
            if (match) return Number.parseInt(match[1], 10);
        }
        return 0;
    }

    renewRequired(items) {
        const item = items[SLOTS.RENEW];
        if (!item) return false;
        return getItemDisplayName(item).includes('Renew Experiments');
    }

    renewExperiments(snap) {
        const lore = getItemLore(snap.items[SLOTS.RENEW]);
        for (let i = 0; i < lore.length; i++) {
            const lower = lore[i].toLowerCase();
            if (lower.includes('click to purchase')) {
                this._performClick(snap, SLOTS.RENEW, 'MIDDLE');
                return;
            }
            if (lower.includes('cannot afford this!')) {
                this.buyXpTargetLevel = this.extractRenewCost(snap.items[SLOTS.RENEW]);
                this._performClick(snap, SLOTS.BOTTLE_MENU, 'MIDDLE');
                return;
            }
        }
    }

    isStakeSelection(game, title) {
        return title.includes(game) && title.includes('Stakes');
    }

    extractRenewCost(item) {
        const lore = getItemLore(item);
        for (let i = 0; i < lore.length; i++) {
            const match = lore[i].match(/(\d+)\s*XP\s*Levels?/i);
            if (match) return Number.parseInt(match[1], 10);
        }
        return 0;
    }

    extractXpLevel(item) {
        const lore = getItemLore(item);
        for (let i = 0; i < lore.length; i++) {
            const match = lore[i].match(/Your\s+Exp\s+Level:\s*(\d+)/i);
            if (match) return Number.parseInt(match[1], 10);
        }
        return 0;
    }

    getChronomatronRound(items) {
        const name = getItemDisplayName(items[4]);
        if (!name) return null;
        const match = name.match(/Round:\s*(\d+)/i);
        return match ? Number.parseInt(match[1], 10) : null;
    }

    isSuperpairsHidden(item) {
        const name = getItemDisplayName(item);
        return (
            name === '?' ||
            name === 'Click any button!' ||
            name === 'Click a second button!' ||
            name === 'Next button is instantly rewarded!'
        );
    }

    isSuperpairsPowerup(item) {
        return loreContains(item, 'powerup');
    }

    getSuperpairsKey(item) {
        if (!item) return '';
        return getItemIdentityKey(item) + '|' + getItemDisplayName(item) + '|' + getItemLore(item).join(';');
    }

    isDye(item) {
        const name = getItemDisplayName(item);
        return name.length > 0 && /^\d+$/.test(name);
    }

    isLocked(item) {
        if (!item) return true;
        return loreContains(item, 'Enchanting level too low!');
    }

    isCompleted(item) {
        if (!item) return true;
        return loreContains(item, 'Experiment completed') || loreContains(item, 'Add-on locked!');
    }

    onCooldown(item) {
        if (!item) return false;
        return loreContains(item, 'Experiments on cooldown!');
    }
}

export const AutoExperiments = new AutoExperimentsModule();
