// V6 BazaarNpcMacro: V5-grade autonomous Bazaar-to-NPC flipper powered by the Rust canorus-compute
// portfolio optimizer. Automatically reads live SkyBlock Purse, Hypixel Bazaar & NPC prices,
// and hands all market data to Rust to compute the profit-maximizing order plan (up to 14 orders).

import { ConfigStore } from '../../config/ConfigStore';
import {
    closeCurrentContainer,
    getChatEventText,
    getItemDisplayName,
    getItemIdentityKey,
    getItemLore,
    getSkyblockItemId,
    isInSignGui,
    isWorldReady,
    sendServerCommand,
    stripFormatting
} from '../../core/Compat';
import { Promise as V6Promise, httpRequest } from '../../core/Concurrency';
import { humanMs } from '../../core/Humanize';
import { ModuleBase } from '../../core/Lifecycle';
import { ComputeBridge } from '../../services/ComputeBridge';
import { WorldInfo } from '../../services/WorldInfo';

const BAZAAR_URL = 'https://api.hypixel.net/v2/skyblock/bazaar';
const ITEMS_URL = 'https://api.hypixel.net/v2/resources/skyblock/items';
const ITEMS_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_ORDER_ITEMS = 4096;
const NPC_DAILY_LIMIT = 500000000;
const NPC_CLEANUP_LIMIT = 490000000;
const MAX_API_PRICE_INCREASE = 0.05;
const MIN_API_PRICE_SLACK = 1;
const GUI_TIMEOUT = 10000;
const STUCK_RETRY_DELAY = 1000;
const COMMAND_CAPACITY = 10;
const COMMAND_RESTORE_TIME = 1050;


function clean(value) {
    return stripFormatting(value)
        .trim()
        .replace(/^[^a-z0-9]+/i, '')
        .toLowerCase();
}

function formatCoins(value) {
    const n = Number(value || 0);
    if (!Number.isFinite(n)) return '0';
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
}

function readItemArray(rawList) {
    if (!rawList) return [];
    const isIndexed = typeof rawList.length === 'number';
    const len = isIndexed ? rawList.length : typeof rawList.size === 'function' ? Number(rawList.size()) : 0;
    const out = [];
    for (let i = 0; i < len; i++) {
        out.push(isIndexed ? rawList[i] : rawList.get(i));
    }
    return out;
}

function getGuiNameSafe() {
    if (!Client.isInGui()) return '';
    const container = Player.getContainer();
    if (!container) return '';
    return stripFormatting(typeof container.getName === 'function' ? container.getName() : '');
}

function clickContainerSlot(slot, shift, button) {
    const container = Player.getContainer();
    if (!container || slot < 0) return false;
    const items = readItemArray(typeof container.getItems === 'function' ? container.getItems() : null);
    if (slot >= items.length) return false;
    container.click(slot, shift === true, button || 'LEFT');
    return true;
}

class BazaarNpcModule extends ModuleBase {
    constructor() {
        super({
            name: 'Bazaar to NPC',
            subcategory: 'Bazaar',
            description: 'Buys items on the Bazaar with buy orders and sells them to an NPC for more.',
            tooltip: 'Reads your purse and live prices and picks up to 14 orders. Needs a Booster Cookie.',
            theme: '#eab308',
            isMacro: true,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.clickDelay = 350;
        this.maxBuyOrders = 14;
        this.purseUsagePct = 95;
        this.itemNameBlacklist = [];

        this.realisedProfit = 0;
        this.realisedProfitStartedAt = 0;
        this.realisedProfitElapsedMs = 0;
        this.claimedCosts = new Map();
        this.pendingClaim = null;
        this.pendingSale = null;

        this.commandTokens = COMMAND_CAPACITY;
        this.commandRefillAt = Date.now();
        this.cleanupOnEnable = false;
        this.cleanupInventory = null;
        this.cleanupFinished = false;
        this.requestToken = 0;
        this.lastRustSummary = { spend: 0, profitHr: 0, avgMarginPct: 0, engine: 'Rust' };
        this.lastPurse = 0;
        this.optimizeNpcCap = true;
        this.minNpcMarginPct = 0.6;

        this.addSlider(
            'Click Delay (ms)',
            80,
            1500,
            350,
            (ms) => {
                this.clickDelay = Math.max(80, Math.floor(Number(ms) || 350));
            },
            'Delay between Bazaar and Trades menu clicks.'
        );
        this.addSlider(
            'Order Limit',
            1,
            28,
            14,
            (limit) => {
                this.maxBuyOrders = Math.max(1, Math.min(28, Math.round(Number(limit) || 14)));
            },
            'Maximum concurrent Bazaar buy orders (default 14).'
        );
        this.addSlider(
            'Purse Allocation (%)',
            10,
            100,
            95,
            (pct) => {
                this.purseUsagePct = Math.max(10, Math.min(100, Math.floor(Number(pct) || 95)));
            },
            'Percentage of your live SkyBlock Purse the Rust optimizer can allocate across orders.'
        );
        this.addToggle(
            'Optimize 500M NPC Cap',
            (v) => {
                this.optimizeNpcCap = !!v;
            },
            'Maximizes total daily profit from Hypixel\'s 500M daily NPC sell limit (prioritizes high profit-per-NPC-coin margin instead of burning 500M cap on 1% flips).',
            true
        );
        this.addSlider(
            'Min NPC Margin %',
            0.5,
            25,
            0.6,
            (pct) => {
                this.minNpcMarginPct = Math.max(0.5, Math.min(25, Number(pct) || 0.6));
            },
            'Minimum profit % of NPC sell price (default 0.6% so fast staples stay eligible; the Rust solver automatically favors higher-margin items when your purse can hit the 500M cap).'
        );
        this.addTextInput(
            'Item Name Blacklist',
            '',
            (value) => {
                const raw = String(value || '').split(',');
                const out = [];
                for (let i = 0; i < raw.length; i++) {
                    const c = clean(raw[i]);
                    if (c) out.push(c);
                }
                this.itemNameBlacklist = out;
            },
            'Comma-separated item names to exclude from Rust analysis.'
        );

        this.on('tick', () => this._tick());
        this.on('chat', (event) => this._onChat(event));
        this._reset();
    }

    _dailyTrackerKey() {
        const name = String(Player.getName() || 'default').toLowerCase();
        return 'npcDaily_' + name;
    }

    _getDailyTracker() {
        const key = this._dailyTrackerKey();
        const today = Math.floor(Date.now() / 86400000);
        const saved = ConfigStore.getValue(this.name, key, null);
        if (!saved || saved.day !== today || !Number.isFinite(Number(saved.soldCoins))) {
            const fresh = { day: today, soldCoins: 0 };
            ConfigStore.setValue(this.name, key, fresh);
            return fresh;
        }
        return saved;
    }

    _addDailySoldCoins(coins) {
        if (!Number.isFinite(coins) || coins <= 0) return;
        const tracker = this._getDailyTracker();
        tracker.soldCoins = Number(tracker.soldCoins || 0) + coins;
        ConfigStore.setValue(this.name, this._dailyTrackerKey(), tracker);
    }

    startCleanup() {
        if (this.enabled) {
            this.message('&eMacro is already running — switching to Cleanup mode.');
            this.cleanupMode = true;
            this.orderQueue = [];
            this.orderCheckQueue = [];
            this.cancelQuantity = 0;
            this.requestToken++;
            this._openOrders();
            return;
        }
        this.cleanupOnEnable = true;
        this.toggle(true);
    }

    onEnable() {
        const cleanupMode = this.cleanupOnEnable;
        const cleanupInventory = this.cleanupInventory;
        this.cleanupOnEnable = false;
        this.cleanupInventory = null;
        this._reset();
        const tracker = this._getDailyTracker();

        const inv = Player.getInventory();
        if (!inv) {
            this._fail('Could not snapshot your inventory.');
            return;
        }
        const invItems = readItemArray(typeof inv.getItems === 'function' ? inv.getItems() : null);
        if (!cleanupMode) {
            for (let i = 0; i < Math.min(36, invItems.length); i++) {
                const it = invItems[i];
                if (!it) continue;
                const sz = Number(typeof it.getStackSize === 'function' ? it.getStackSize() : 0);
                if (sz > 0 && !clean(getItemDisplayName(it)).startsWith('skyblock menu')) {
                    this._fail('Empty your inventory before enabling Bazaar to NPC.');
                    return;
                }
            }
        }

        this.requestUngrab();
        this.cleanupMode = cleanupMode || tracker.soldCoins >= NPC_CLEANUP_LIMIT;
        this.startingInventory = cleanupMode && cleanupInventory ? cleanupInventory : this._inventorySnapshot(invItems);
        this.lastCheckedInventory = this.startingInventory;
        this.inventoryReady = true;
        this.realisedProfitStartedAt = Date.now();
        this.lastPurse = WorldInfo.getPurse();
        this.setState(this.cleanupMode ? 'CLEANUP' : 'OPENING_ORDERS');
        this.message(
            this.cleanupMode
                ? '&aCleanup started — claiming & cancelling all remaining buy orders.'
                : '&aEnabled — Purse: &6' + formatCoins(this.lastPurse) + '&f | Limit: &b' + this.maxBuyOrders + ' orders &7(' + (ComputeBridge.isConnected() ? 'Rust Optimizer' : 'JS Fallback') + ')'
        );
        this._openOrders();
    }

    onDisable() {
        if (this.realisedProfitStartedAt) {
            this.realisedProfitElapsedMs += Date.now() - this.realisedProfitStartedAt;
        }
        this.realisedProfitStartedAt = 0;
        const cleanupFinished = this.cleanupFinished;
        if (!cleanupFinished && this.inventoryReady) this.cleanupInventory = this.startingInventory;
        else if (cleanupFinished) this.cleanupInventory = null;
        this.requestToken++;
        closeCurrentContainer();
        this._reset();
        this.cleanupFinished = false;
        this.message(cleanupFinished ? '&aCleanup complete; no buy orders remain.' : '&cDisabled — run &e/v6 bzcleanup &cto claim & cancel remaining orders.');
    }

    _reset() {
        this.action = null;
        this.status = 'Idle';
        this.target = null;
        this.orderQueue = [];
        this.orderCheckQueue = [];
        this.activeTargets = [];
        this.claimedTargets = new Set();
        this.refillIds = new Set();
        this.skippedIds = new Map();
        this.consecutiveSkips = 0;
        this.claimOnly = false;
        this.openBuyOrders = [];
        this.openOrderCount = 0;
        this.existingOrdersScanned = false;
        this.orderPricesChecked = false;
        this.orderSlotsChecked = false;
        this.orderLimitReached = false;
        this.cancelQuantity = 0;
        this.bazaarData = null;
        this.itemData = null;
        this.startingInventory = new Map();
        this.lastCheckedInventory = new Map();
        this.confirmSlot = -1;
        this.nextActionAt = 0;
        this.deadline = 0;
        this.retryAction = null;
        this.retryAt = 0;
        this.sellEmptySince = 0;
        this.nextTradesRetryAt = 0;
        this.orderCooldownUntil = 0;
        this.orderMissingSince = 0;
        this.cleanupMode = false;
        this.inventoryReady = false;
        this.requestToken = (this.requestToken || 0) + 1;
    }

    _checkNpcLimit() {
        if (this.cleanupMode) return false;
        const tracker = this._getDailyTracker();
        if (tracker.soldCoins < NPC_CLEANUP_LIMIT) return false;
        this.message('&eNPC sales reached 490M/500M daily cap — cleaning up buy orders and stopping.');
        this.cleanupMode = true;
        this.orderQueue = [];
        this.orderCheckQueue = [];
        this.cancelQuantity = 0;
        this.requestToken++;
        this._openOrders();
        return true;
    }

    _setAction(actionFn, status, delay, timeout, retryFn) {
        this.action = actionFn || null;
        this.status = String(status || 'Idle');
        this.setState(this.status.toUpperCase().replace(/[^A-Z0-9]+/g, '_'));
        const d = Number.isFinite(delay) ? delay : this.clickDelay;
        const t = timeout === undefined ? GUI_TIMEOUT : timeout;
        this.nextActionAt = Date.now() + humanMs(d);
        this.deadline = t > 0 ? Date.now() + t : 0;
        this.retryAction = typeof retryFn === 'function' ? retryFn : null;
        this.retryAt = this.retryAction ? Date.now() + STUCK_RETRY_DELAY : 0;
    }

    _runCommand(command) {
        const now = Date.now();
        const restored = Math.floor((now - this.commandRefillAt) / COMMAND_RESTORE_TIME);
        if (restored > 0) {
            this.commandTokens = Math.min(COMMAND_CAPACITY, this.commandTokens + restored);
            this.commandRefillAt =
                this.commandTokens === COMMAND_CAPACITY ? now : this.commandRefillAt + restored * COMMAND_RESTORE_TIME;
        }
        if (this.commandTokens <= 0) return COMMAND_RESTORE_TIME - (now - this.commandRefillAt);
        this.commandTokens--;
        sendServerCommand(command);
        return 0;
    }

    _clickAndWait(slot, nextFn, status, delay, timeout) {
        const gui = clean(getGuiNameSafe());
        const cont = Player.getContainer();
        const stack = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        const item = clean(getItemDisplayName(stack));
        const doClick = () => {
            const curCont = Player.getContainer();
            const curStack = curCont && typeof curCont.getStackInSlot === 'function' ? curCont.getStackInSlot(slot) : null;
            if (clean(getGuiNameSafe()) === gui && clean(getItemDisplayName(curStack)) === item) {
                clickContainerSlot(slot, false, 'LEFT');
            }
        };
        this._setAction(nextFn, status, delay, timeout, doClick);
        doClick();
    }

    _commandAndWait(command, nextFn, status, delay, timeout) {
        const prevGui = getGuiNameSafe();
        const run = () => {
            const wait = this._runCommand(command);
            if (wait > 0) {
                this._setAction(run, status, wait, 0);
                return;
            }
            this._setAction(waitForGui, status, delay || 0, timeout === undefined ? GUI_TIMEOUT : timeout, retry);
        };
        const waitForGui = () => {
            nextFn.call(this);
            if (this.action === waitForGui || !this.retryAction) return;
            const nextRetry = this.retryAction;
            this.retryAction = () => {
                const curAct = this.action;
                if (typeof nextRetry === 'function') nextRetry.call(this);
                if (this.action === curAct && getGuiNameSafe() === prevGui) run();
            };
            this.retryAt = Date.now() + STUCK_RETRY_DELAY;
        };
        const retry = () => {
            waitForGui();
            if (this.action === waitForGui && this.retryAction === retry) run();
        };
        run();
    }

    _tick() {
        if (!isWorldReady()) return;
        const now = Date.now();
        if (this._checkNpcLimit()) return;
        if (this.deadline && now >= this.deadline) {
            this._restart('Timed out while ' + this.status.toLowerCase() + '.');
            return;
        }
        if (this.retryAction && now >= this.retryAt) {
            this.retryAt = now + STUCK_RETRY_DELAY;
            this.nextActionAt = now + this.clickDelay;
            const retryFn = this.retryAction;
            retryFn.call(this);
            return;
        }
        if (now < this.nextActionAt) return;
        if (typeof this.action === 'function') {
            const fn = this.action;
            fn.call(this);
        }
    }

    _fetchPrices(adoptOnly, resumeChecks) {
        const token = ++this.requestToken;
        this._setAction(null, 'Analyzing Bazaar (Rust)', 0, 35000);

        const failed = (err) => {
            if (this.enabled && token === this.requestToken) {
                const detail = err && err.statusCode ? 'HTTP ' + err.statusCode : err && err.message ? err.message : String(err || 'unknown');
                this._fail('Could not load Hypixel Bazaar/Items API (' + detail + ').');
            }
        };

        const now = Date.now();
        const hasFreshItems = this._cachedItemData && this._cachedItemData.success && now - (this._cachedItemDataAt || 0) < ITEMS_CACHE_TTL_MS;
        const bazaarReq = httpRequest({ url: BAZAAR_URL, method: 'GET', json: true, timeout: 20000 });
        const itemsReq = hasFreshItems
            ? V6Promise.resolve(this._cachedItemData)
            : httpRequest({ url: ITEMS_URL, method: 'GET', json: true, timeout: 20000 });

        V6Promise.all([bazaarReq, itemsReq])
            .then((responses) => {
                const bazaar = responses[0];
                const items = responses[1];
                if (!this.enabled || token !== this.requestToken) return;
                if (items && items.success) {
                    this._cachedItemData = items;
                    this._cachedItemDataAt = Date.now();
                }
                this.bazaarData = bazaar;
                this.itemData = items;
                this._adoptOpenOrders(bazaar, items);
                if (adoptOnly) {
                    this._setAction(this._inspectOrder, 'Checking existing flips', this.clickDelay);
                    return;
                }
                this.orderQueue = this._optimizeWithRust(bazaar, items);
                this.refillIds.clear();
                if (this.orderQueue.length === 0) {
                    if (this.activeTargets.length === 0) {
                        this._setAction(this._openOrders, 'Waiting for profitable items', 60000, 0);
                        return;
                    }
                    if (resumeChecks) {
                        this._setAction(this._inspectOrder, 'Checking orders', this.clickDelay, 0);
                        return;
                    }
                    this._setAction(this._openOrders, 'Checking orders', this.clickDelay, 0);
                    return;
                }

                this.message(
                    '&b[' +
                        this.lastRustSummary.engine +
                        '] &fSelected &a' +
                        this.orderQueue.length +
                        '&f optimal order' +
                        (this.orderQueue.length === 1 ? '' : 's') +
                        ' | Spend: &6' +
                        formatCoins(this.lastRustSummary.spend) +
                        '&f | Est: &a' +
                        formatCoins(this.lastRustSummary.profitHr) +
                        '/hr'
                );
                this._placeNextOrder();
            })
            .catch(failed);
    }

    _optimizeWithRust(bazaar, itemData) {
        if (!bazaar || !bazaar.success || !itemData || !itemData.success) return [];

        const rawPurse = WorldInfo.getPurse();
        this.lastPurse = rawPurse;
        const usablePurse = Math.floor(rawPurse * (this.purseUsagePct / 100));
        const freeSlots = Math.max(0, this.maxBuyOrders - this.openOrderCount);
        const npcRemaining = Math.max(0, NPC_CLEANUP_LIMIT - (this._getDailyTracker().soldCoins || 0));
        if (freeSlots <= 0 || npcRemaining < 100) return [];
        if (usablePurse < 100) {
            const sbLines = WorldInfo.getScoreboardLines();
            this.message(
                '&ePurse is too low (&6' +
                    formatCoins(rawPurse) +
                    '&e) to place new buy orders. &7(SB lines: ' +
                    sbLines.length +
                    (sbLines.length > 0 ? ' | ' + sbLines.join(' ; ').slice(0, 120) : '') +
                    ')'
            );
            return [];
        }

        const itemsById = {};
        const rawItems = itemData.items || [];
        for (let i = 0; i < rawItems.length; i++) {
            const it = rawItems[i];
            if (it && it.id && it.name && Number(it.npc_sell_price) > 0) {
                itemsById[it.id] = it;
            }
        }

        const activeNames = new Set();
        for (let i = 0; i < this.openBuyOrders.length; i++) activeNames.add(clean(this.openBuyOrders[i].name));
        for (let i = 0; i < this.activeTargets.length; i++) activeNames.add(clean(this.activeTargets[i].name));

        const now = Date.now();
        const rawCandidates = [];
        const products = bazaar.products || {};
        const productIds = Object.keys(products);

        for (let i = 0; i < productIds.length; i++) {
            const id = productIds[i];
            const item = itemsById[id];
            if (!item) continue;
            const itemNameClean = clean(item.name);
            if (!itemNameClean || activeNames.has(itemNameClean)) continue;
            if ((this.skippedIds.get(id) || 0) > now) continue;

            let blocked = false;
            for (let b = 0; b < this.itemNameBlacklist.length; b++) {
                if (itemNameClean.includes(this.itemNameBlacklist[b])) {
                    blocked = true;
                    break;
                }
            }
            if (blocked) continue;

            const prod = products[id];
            const summary = prod && Array.isArray(prod.sell_summary) ? prod.sell_summary : [];
            if (summary.length === 0) continue;

            let topBuy = 0;
            let secondBuy = 0;
            for (let s = 0; s < summary.length; s++) {
                const p = Number(summary[s].pricePerUnit);
                if (!Number.isFinite(p) || p <= 0) continue;
                if (p > topBuy) {
                    secondBuy = topBuy;
                    topBuy = p;
                } else if (p > secondBuy && p < topBuy) {
                    secondBuy = p;
                }
            }
            if (topBuy <= 0) continue;
            if (secondBuy <= 0) secondBuy = topBuy;

            const npcPrice = Number(item.npc_sell_price);
            if (npcPrice <= topBuy + 0.15) continue;

            const qs = prod.quick_status || {};
            rawCandidates.push({
                id,
                name: item.name,
                npcPrice,
                topBuy,
                secondBuy,
                sellWeek: Number(qs.sellMovingWeek || 0),
                sellVolume: Number(qs.sellVolume || 0),
                buyOrders: Number(qs.sellOrders || summary.length || 1),
                isRefill: this.refillIds.has(id),
            });
        }

        if (rawCandidates.length === 0) return [];

        // Hand full market dataset to the native Rust canorus-compute optimizer (500M daily NPC cap aware)
        const rustPlan = ComputeBridge.optimizeBzNpcSync(
            usablePurse,
            this.maxBuyOrders,
            this.openOrderCount,
            MAX_ORDER_ITEMS,
            npcRemaining,
            rawCandidates,
            {
                minMarginPct: this.minNpcMarginPct,
                optimizeNpcCap: this.optimizeNpcCap,
            }
        );

        if (rustPlan && Array.isArray(rustPlan.orders)) {
            const seenNames = new Set();
            const out = [];
            let sumOrderProfit = 0;
            let sumNpcBurn = 0;
            for (let i = 0; i < rustPlan.orders.length; i++) {
                const o = rustPlan.orders[i];
                const src = rawCandidates[o.idx];
                if (!src) continue;
                const cname = clean(src.name);
                if (seenNames.has(cname)) continue;
                seenNames.add(cname);
                sumOrderProfit += Number(o.estProfit || 0);
                sumNpcBurn += Number(src.npcPrice || 0) * Number(o.qty || 0);
                out.push({
                    id: src.id,
                    name: src.name,
                    npcPrice: src.npcPrice,
                    orderPrice: o.orderPrice,
                    expectedOrderPrice: o.orderPrice,
                    quantity: o.qty,
                    profit: o.estProfit,
                    profitHr: o.estProfitHr,
                    profitPercent: o.roiPct,
                });
            }
            this.lastRustSummary = {
                spend: rustPlan.totalSpend || 0,
                profitHr: rustPlan.totalEstProfitHr || 0,
                avgMarginPct: sumNpcBurn > 0 ? (sumOrderProfit / sumNpcBurn) * 100 : 0,
                engine: 'Rust',
            };
            return out;
        }

        // Transparent JS fallback if Rust binary is unavailable (also 500M NPC cap aware)
        const scored = [];
        for (let i = 0; i < rawCandidates.length; i++) {
            const c = rawCandidates[i];
            const orderPrice = Math.ceil((c.topBuy + 0.1) * 10) / 10;
            const unitProfit = c.npcPrice - orderPrice;
            if (unitProfit <= 0.05 || c.sellWeek < 168) continue;
            const roiPct = (unitProfit / c.npcPrice) * 100;
            if (roiPct < (this.optimizeNpcCap ? this.minNpcMarginPct : 0.5)) continue;
            const halfHourVol = Math.max(1, Math.floor(c.sellWeek / (7 * 24 * 2)));
            const maxQty = Math.min(MAX_ORDER_ITEMS, halfHourVol, Math.floor(usablePurse / orderPrice), Math.floor(npcRemaining / c.npcPrice));
            if (maxQty <= 0) continue;
            const estProfitHr = unitProfit * maxQty * 2;
            const capScore = this.optimizeNpcCap
                ? estProfitHr * Math.pow(Math.max(0.005, roiPct / 100), 1.35)
                : estProfitHr / Math.max(1, orderPrice * maxQty);
            scored.push({
                id: c.id,
                name: c.name,
                npcPrice: c.npcPrice,
                orderPrice,
                expectedOrderPrice: orderPrice,
                quantity: maxQty,
                unitProfit,
                profitPercent: roiPct,
                isRefill: c.isRefill,
                score: capScore,
            });
        }
        scored.sort((a, b) => Number(b.isRefill) - Number(a.isRefill) || b.score - a.score);

        // Slot-quality gate (mirrors Rust): skip orders that barely earn anything for the slot they lock up
        const minOrderProfit = Math.max(2000, usablePurse * 0.0015);
        const worthIt = [];
        for (let i = 0; i < scored.length; i++) {
            if (scored[i].unitProfit * scored[i].quantity >= minOrderProfit) worthIt.push(scored[i]);
        }
        scored.length = 0;
        for (let i = 0; i < worthIt.length; i++) scored.push(worthIt[i]);

        let remPurse = usablePurse;
        let totalSpend = 0;
        let totalProfitHr = 0;
        const out = [];
        const seenNames = new Set();
        for (let i = 0; i < scored.length && out.length < freeSlots; i++) {
            const s = scored[i];
            const cname = clean(s.name);
            if (seenNames.has(cname)) continue;
            const qty = Math.min(s.quantity, Math.floor(remPurse / s.orderPrice));
            if (qty <= 0) continue;
            seenNames.add(cname);
            remPurse -= qty * s.orderPrice;
            totalSpend += qty * s.orderPrice;
            const prof = qty * s.unitProfit;
            totalProfitHr += prof * 2;
            out.push({
                id: s.id,
                name: s.name,
                npcPrice: s.npcPrice,
                orderPrice: s.orderPrice,
                expectedOrderPrice: s.orderPrice,
                quantity: qty,
                profit: prof,
                profitHr: prof * 2,
                profitPercent: s.profitPercent,
            });
        }
        this.lastRustSummary = { spend: totalSpend, profitHr: totalProfitHr, engine: 'JS' };
        return out;
    }

    _resolveExistingOrderItem(order, byId, byName, bazaarProducts) {
        if (order.id && byId.has(order.id)) return byId.get(order.id);
        const matches = byName.get(clean(order.name)) || [];
        if (matches.length === 0) return null;
        if (matches.length === 1) return matches[0];

        let best = null;
        let bestScore = -1e18;
        for (let i = 0; i < matches.length; i++) {
            const candidate = matches[i];
            const inBz = !!(bazaarProducts && bazaarProducts[candidate.id]);
            const npc = Number(candidate.npc_sell_price || 0);
            let score = (inBz ? 1000 : 0) + (npc > 0 ? 500 : 0);
            if (inBz && Number.isFinite(order.price) && order.price > 0) {
                const prod = bazaarProducts[candidate.id];
                const summary = prod && Array.isArray(prod.sell_summary) ? prod.sell_summary : [];
                let topBuy = 0;
                for (let s = 0; s < summary.length; s++) {
                    const p = Number(summary[s].pricePerUnit);
                    if (Number.isFinite(p) && p > topBuy) topBuy = p;
                }
                if (topBuy > 0) {
                    score -= Math.abs(topBuy - order.price) / Math.max(1, order.price);
                }
            }
            if (score > bestScore) {
                bestScore = score;
                best = candidate;
            }
        }
        return best || matches[0];
    }

    _adoptOpenOrders(bazaar, itemData) {
        const hasApi = !!(bazaar && bazaar.success && itemData && itemData.success);
        const bazaarProducts = hasApi ? bazaar.products || {} : null;
        const byId = new Map();
        const byName = new Map();
        if (hasApi) {
            const rawItems = itemData.items || [];
            for (let i = 0; i < rawItems.length; i++) {
                const item = rawItems[i];
                if (!item || !item.id || !item.name) continue;
                byId.set(item.id, item);
                const nm = clean(item.name);
                if (!nm) continue;
                if (!byName.has(nm)) byName.set(nm, []);
                byName.get(nm).push(item);
            }
        }

        const unmatched = this.activeTargets.slice();
        let adopted = 0;
        for (let i = 0; i < this.openBuyOrders.length; i++) {
            const order = this.openBuyOrders[i];
            const cleanOrdName = clean(order.name);
            if (!cleanOrdName || !Number.isFinite(order.price) || order.price <= 0) continue;
            const qty = Number.isFinite(order.amount) && order.amount > 0 ? order.amount : 1;

            let existingIdx = -1;
            for (let u = 0; u < unmatched.length; u++) {
                if (clean(unmatched[u].name) === cleanOrdName && Math.abs(unmatched[u].orderPrice - order.price) <= 0.001) {
                    existingIdx = u;
                    break;
                }
            }

            const item = hasApi ? this._resolveExistingOrderItem(order, byId, byName, bazaarProducts) : null;
            const npcPrice = item && Number(item.npc_sell_price) > 0 ? Number(item.npc_sell_price) : 0;
            const unitProfit = npcPrice > 0 ? npcPrice - order.price : 0;
            const profitPercent = npcPrice > 0 ? (unitProfit / npcPrice) * 100 : 0;

            if (existingIdx !== -1) {
                const existing = unmatched[existingIdx];
                if (hasApi && item) {
                    if (!existing.id) existing.id = item.id;
                    if (!existing.npcPrice || existing.npcPrice <= 0) existing.npcPrice = npcPrice;
                    if (existing.npcPrice > 0) {
                        const up = existing.npcPrice - existing.orderPrice;
                        existing.profit = up * existing.quantity;
                        existing.profitHr = up * existing.quantity * 2;
                        existing.profitPercent = (up / existing.npcPrice) * 100;
                    }
                }
                unmatched.splice(existingIdx, 1);
                continue;
            }

            this.activeTargets.push({
                id: item ? item.id : order.id || '',
                name: item ? item.name : order.name,
                npcPrice,
                orderPrice: order.price,
                expectedOrderPrice: order.price,
                quantity: qty,
                profit: unitProfit * qty,
                profitHr: unitProfit * qty * 2,
                profitPercent,
                existingFlip: true,
            });
            adopted++;
        }
        if (adopted > 0) {
            this.message('Adopted &b' + adopted + '&f existing buy order' + (adopted === 1 ? '' : 's') + ' as active flip' + (adopted === 1 ? '' : 's') + '.');
        }
    }

    _placeNextOrder() {
        const cooldown = this.orderCooldownUntil - Date.now();
        if (cooldown > 0) {
            this._setAction(this._placeNextOrder, 'Bazaar cooldown', cooldown, 0);
            return;
        }

        this.target = this.orderQueue.shift() || null;
        if (!this.target) {
            if (this.orderCheckQueue.length > 0) {
                this._setAction(this._checkNextOrder, 'Checking next order', this.clickDelay, 0);
                return;
            }
            if (this.activeTargets.length === 0) {
                this._setAction(this._openOrders, 'Waiting for profitable items', 60000, 0);
                return;
            }
            this._setAction(this._openOrders, 'Checking orders', this.clickDelay, 0);
            return;
        }

        this.message(
            'Ordering &b' +
                this.target.quantity.toLocaleString() +
                'x ' +
                this.target.name +
                '&f @ &e' +
                this.target.orderPrice.toFixed(1) +
                ' &7(+' +
                formatCoins(this.target.profit) +
                ' | ' +
                this.target.profitPercent.toFixed(1) +
                '%)'
        );
        this._commandAndWait('bz ' + this.target.name, this._openProduct, 'Opening product');
    }

    _openProduct() {
        if (!clean(getGuiNameSafe()).includes('bazaar')) return;
        const slot = this._findSlot(this.target.name, true);
        if (slot === -1) return;
        this._clickAndWait(slot, this._chooseBuyOrder, 'Selecting buy order');
    }

    _chooseBuyOrder() {
        const slot = this._findSlot('Create Buy Order', true);
        if (slot === -1) return;
        this._clickAndWait(slot, this._chooseAmount, 'Selecting amount');
    }

    _chooseAmount() {
        const slot = this._findSlot('Custom Amount', true);
        if (slot === -1) return;
        const cont = Player.getContainer();
        const stack = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        const loreLines = getItemLore(stack);
        for (let i = 0; i < loreLines.length; i++) {
            if (/^buy up to [\d,]+x\.?$/i.test(loreLines[i])) {
                const m = loreLines[i].match(/[\d,]+/);
                const limit = m ? Number(m[0].replace(/,/g, '')) : 0;
                if (limit > 0) this.target.quantity = Math.min(this.target.quantity, limit);
                break;
            }
        }
        this._clickAndWait(slot, this._enterAmount, 'Entering amount');
    }

    _enterAmount() {
        if (!isInSignGui()) return;
        const submit = () => {
            if (!isInSignGui()) return;
            Client.setSignLine(0, String(this.target.quantity));
            try {
                Client.currentGui.close();
            } catch (e) {}
        };
        this._setAction(this._choosePrice, 'Selecting price', this.clickDelay, GUI_TIMEOUT, submit);
        submit();
    }

    _choosePrice() {
        const slot = this._findSlot('Top Order +0.1', true);
        if (slot === -1) return;
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        const lines = getItemLore(item);
        for (let i = 0; i < lines.length; i++) {
            if (/can't afford/i.test(lines[i])) {
                this._retryPrices("Can't afford " + this.target.name + ' — refreshing Rust plan.');
                return;
            }
        }
        const price = this._unitPrice(item);
        if (!this._isSafePrice(price)) {
            this._retryPrices('Price moved too far from Rust estimate or is no longer profitable.');
            return;
        }
        this.target.orderPrice = price;
        this.target.profit = (this.target.npcPrice - price) * this.target.quantity;
        this.target.profitPercent = ((this.target.npcPrice - price) / this.target.npcPrice) * 100;
        this._clickAndWait(slot, this._confirmOrder, 'Confirming order');
    }

    _confirmOrder() {
        if (!clean(getGuiNameSafe()).includes('confirm buy order')) return;
        const slot = this._findSlot('Buy Order', true);
        if (slot === -1) return;
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        const price = this._unitPrice(item);
        if (!this._isSafePrice(price)) {
            this._retryPrices('Confirmation price shifted beyond safety slack.');
            return;
        }
        this.target.orderPrice = price;
        this.target.profit = (this.target.npcPrice - price) * this.target.quantity;
        this.target.profitPercent = ((this.target.npcPrice - price) / this.target.npcPrice) * 100;
        this.confirmSlot = slot;
        this._clickAndWait(slot, this._awaitOrderCreated, 'Creating order', 500);
    }

    _awaitOrderCreated() {
        if (!Client.isInGui()) return;
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(this.confirmSlot) : null;
        if (clean(getItemDisplayName(item)) !== 'warning') return;
        this._setAction(this._waitForWarning, 'Waiting for Bazaar warning');
    }

    _waitForWarning() {
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(this.confirmSlot) : null;
        const name = clean(getItemDisplayName(item));
        if (!name || name === 'warning') return;
        this._clickAndWait(this.confirmSlot, this._awaitOrderCreated, 'Creating order', 500);
    }

    _openOrders(claimOnly) {
        if (claimOnly === true) this.claimOnly = true;
        this.claimedTargets = new Set();
        this.orderCheckQueue = [];
        this.orderPricesChecked = this.claimOnly;
        this.orderSlotsChecked = this.claimOnly;
        this._commandAndWait('managebazaarorders', this._inspectOrder, 'Opening Bazaar orders');
    }

    _claimItems(slot) {
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        this.pendingClaim = { price: this._unitPrice(item) };
        clickContainerSlot(slot, false, 'LEFT');
    }

    _inspectOrder() {
        if (!clean(getGuiNameSafe()).includes('bazaar orders')) return;

        this._scanOpenOrders();
        if (this.cleanupMode) {
            this._cleanupOrders();
            return;
        }
        this._adoptOpenOrders(this.bazaarData, this.itemData);
        if (!this.existingOrdersScanned) {
            this.existingOrdersScanned = true;
            if (this.openBuyOrders.length > 0 && (!this.bazaarData || !this.itemData)) {
                this._fetchPrices(true, false);
                return;
            }
        }

        const openTargets = [];
        const usedOrderSlots = new Set();
        let claimable = null;
        let completed = null;
        const cont = Player.getContainer();

        for (let i = 0; i < this.activeTargets.length; i++) {
            const target = this.activeTargets[i];
            const slot = this._findOrderSlot(target, usedOrderSlots);
            if (slot === -1) continue;
            usedOrderSlots.add(slot);
            openTargets.push(target);
            const stack = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
            const orderLore = getItemLore(stack);
            let hasToClaim = false;
            let is100 = false;
            for (let l = 0; l < orderLore.length; l++) {
                if (/^you have [\d,]+ items? to claim!$/i.test(orderLore[l])) hasToClaim = true;
                if (/^filled: .+ 100%!$/i.test(orderLore[l])) is100 = true;
            }
            if (!this.claimedTargets.has(target) && hasToClaim) {
                if (!claimable) claimable = { target, slot };
                if (!completed && is100) completed = { target, slot };
            }
        }

        this.activeTargets = openTargets;
        if (completed) {
            const hasNew = this._hasInventoryIncrease();
            if (this._inventoryFull()) {
                if (hasNew) {
                    this._setAction(this._openTrades, 'Inventory full', 500);
                    return;
                }
                this._fail('Inventory is full with non-macro items.');
                return;
            }
            this.target = completed.target;
            if (completed.target.id) this.refillIds.add(completed.target.id);
            this.orderQueue = [];
            this.claimedTargets.add(completed.target);
            this._claimItems(completed.slot);
            this._setAction(this._inspectOrder, 'Claiming filled order', Math.max(250, this.clickDelay), 0);
            return;
        }

        if (!this.orderLimitReached && !this.orderSlotsChecked && this.openOrderCount < this.maxBuyOrders) {
            this.orderSlotsChecked = true;
            if (this.orderQueue.length > 0) {
                this._placeNextOrder();
                return;
            }
            this._fetchPrices(false, true);
            return;
        }

        if (!this.orderPricesChecked) {
            this.orderPricesChecked = true;
            const counts = new Map();
            for (let i = 0; i < this.openBuyOrders.length; i++) {
                const nm = clean(this.openBuyOrders[i].name);
                counts.set(nm, (counts.get(nm) || 0) + 1);
            }
            let duplicate = null;
            for (let i = 0; i < this.activeTargets.length; i++) {
                if ((counts.get(clean(this.activeTargets[i].name)) || 0) > 1) {
                    duplicate = this.activeTargets[i];
                    break;
                }
            }
            this.orderCheckQueue = duplicate ? [duplicate] : this.activeTargets.slice();
            this._checkNextOrder();
            return;
        }

        const hasNewItems = this._hasInventoryIncrease();
        if (this._inventoryFull()) {
            if (hasNewItems) {
                this._setAction(this._openTrades, 'Inventory full', 500);
                return;
            }
            this._fail('Inventory is full with non-macro items.');
            return;
        }
        if (claimable) {
            this.target = claimable.target;
            this.claimedTargets.add(claimable.target);
            this._claimItems(claimable.slot);
            this._setAction(this._inspectOrder, 'Claiming items', Math.max(250, this.clickDelay), 0);
            return;
        }
        if (hasNewItems) {
            this._setAction(this._openTrades, 'Selling claimed items', 500);
            return;
        }
        this.orderQueue = [];
        this.claimOnly = false;
        this._setAction(this._openOrders, 'Checking orders', this.clickDelay, 0);
    }

    _cleanupOrders() {
        const cont = Player.getContainer();
        const items = readItemArray(cont && typeof cont.getItems === 'function' ? cont.getItems() : null);
        const upperSize = Math.max(0, items.length - 36);
        const buySlots = [];
        for (let slot = 0; slot < upperSize; slot++) {
            if (clean(getItemDisplayName(items[slot])).startsWith('buy ')) buySlots.push(slot);
        }

        const hasNewItems = this._hasInventoryIncrease();
        const invFull = this._inventoryFull();
        if (invFull && hasNewItems) {
            this._setAction(this._openTrades, 'Inventory full', 500);
            return;
        }

        let claimSlot = -1;
        for (let i = 0; i < buySlots.length; i++) {
            const s = buySlots[i];
            const lines = getItemLore(items[s]);
            for (let l = 0; l < lines.length; l++) {
                if (/^you have [\d,]+ items? to claim!$/i.test(lines[l])) {
                    claimSlot = s;
                    break;
                }
            }
            if (claimSlot !== -1) break;
        }

        if (claimSlot !== -1 && invFull) {
            this._fail('Inventory is full, cannot claim remaining items for cleanup.');
            return;
        }
        if (claimSlot !== -1) {
            this._claimItems(claimSlot);
            this._setAction(this._inspectOrder, 'Claiming cleanup items', Math.max(250, this.clickDelay), 0);
            return;
        }
        if (buySlots.length > 0) {
            this.pendingClaim = { price: this._unitPrice(items[buySlots[0]]) };
            this._clickAndWait(buySlots[0], this._cancelCleanupOrder, 'Opening buy order');
            return;
        }
        if (hasNewItems) {
            this._setAction(this._openTrades, 'Selling cleanup items', 500);
            return;
        }
        this.cleanupFinished = true;
        this.toggle(false);
    }

    _cancelCleanupOrder() {
        if (!clean(getGuiNameSafe()).includes('order options')) return;
        const slot = this._findSlot('Cancel Order', true);
        if (slot !== -1) this._clickAndWait(slot, this._inspectOrder, 'Cancelling buy order', 500);
    }

    _checkNextOrder() {
        this.target = this.orderCheckQueue.shift() || null;
        if (!this.target) {
            this._commandAndWait('managebazaarorders', this._inspectOrder, 'Checking filled orders');
            return;
        }
        this._commandAndWait('bz ' + this.target.name, this._openOrderCheck, 'Checking outbids');
    }

    _openOrderCheck() {
        if (!clean(getGuiNameSafe()).includes('bazaar')) return;
        const slot = this._findSlot(this.target.name, true);
        if (slot === -1) return;
        this._clickAndWait(slot, this._checkProductOrder, 'Checking outbids');
    }

    _checkProductOrder() {
        const slot = this._findSlot('Create Buy Order', true);
        if (slot === -1) return;
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        const topPrice = this._topBuyOrderPrice(item);
        if (!Number.isFinite(topPrice)) return;

        let duplicateCount = 0;
        const cleanTarget = clean(this.target.name);
        for (let i = 0; i < this.openBuyOrders.length; i++) {
            if (clean(this.openBuyOrders[i].name) === cleanTarget) duplicateCount++;
        }
        if (duplicateCount < 2 && topPrice <= this.target.orderPrice + 0.001) {
            this._setAction(this._checkNextOrder, 'Checking next order', this.clickDelay, 0);
            return;
        }

        this.target.expectedOrderPrice = Math.ceil((topPrice + 0.1) * 10) / 10;
        this.cancelQuantity = 0;
        this.orderMissingSince = 0;
        this.message(
            duplicateCount > 1
                ? '&eFound ' + duplicateCount + ' ' + this.target.name + ' orders — cancelling duplicates.'
                : '&e' + this.target.name + ' outbid at ' + topPrice.toFixed(1) + ' — relisting.'
        );
        this._commandAndWait('managebazaarorders', this._openOutbidOrder, 'Opening outbid order');
    }

    _openOutbidOrder() {
        if (!clean(getGuiNameSafe()).includes('bazaar orders')) return;
        const slot = this._findOrderSlot(this.target, new Set());
        if (slot === -1) {
            if (!this.orderMissingSince) this.orderMissingSince = Date.now();
            if (Date.now() - this.orderMissingSince < STUCK_RETRY_DELAY * 2) return;
            this.orderMissingSince = 0;
            this._finishOrderCancellation();
            return;
        }
        this.orderMissingSince = 0;
        if (this._inventoryFull()) {
            if (this._hasInventoryIncrease()) {
                this._setAction(this._openTrades, 'Inventory full', 500);
                return;
            }
            this._fail('Inventory is full with non-macro items.');
            return;
        }
        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        this.pendingClaim = { price: this._unitPrice(item) };
        this._clickAndWait(slot, this._cancelOutbidOrder, 'Opening outbid order');
    }

    _cancelOutbidOrder() {
        const gui = clean(getGuiNameSafe());
        if (gui.includes('bazaar orders')) {
            if (this._findOrderSlot(this.target, new Set()) !== -1) return;
            this._openOutbidOrder();
            return;
        }
        if (!gui.includes('order options')) return;
        const slot = this._findSlot('Cancel Order', true);
        if (slot === -1) return;

        const cont = Player.getContainer();
        const item = cont && typeof cont.getStackInSlot === 'function' ? cont.getStackInSlot(slot) : null;
        const lines = getItemLore(item);
        let qty = 0;
        for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(/([\d,]+)x missing items?/i);
            if (m && m[1]) {
                qty = Number(m[1].replace(/,/g, ''));
                break;
            }
        }
        if (!Number.isFinite(qty) || qty <= 0) {
            this._fail('Could not read remaining quantity before relisting.');
            return;
        }

        this.cancelQuantity += qty;
        const nm = clean(this.target.name);
        this.activeTargets = this.activeTargets.filter((a) => clean(a.name) !== nm);
        this.orderCheckQueue = this.orderCheckQueue.filter((a) => clean(a.name) !== nm);
        this.orderQueue = this.orderQueue.filter((a) => clean(a.name) !== nm);
        this._clickAndWait(slot, this._afterOrderCancelled, 'Cancelling outbid order', 500);
    }

    _afterOrderCancelled() {
        if (!clean(getGuiNameSafe()).includes('bazaar orders')) return;
        if (this._findOrderSlot(this.target, new Set()) !== -1) {
            this._openOutbidOrder();
            return;
        }
        this._finishOrderCancellation();
    }

    _finishOrderCancellation() {
        const target = this.target;
        if (this._hasInventoryIncrease()) {
            this._setAction(this._openTrades, 'Selling claimed items', 500, 0);
            return;
        }
        if (this.cancelQuantity <= 0 || !target) {
            this._checkNextOrder();
            return;
        }
        const usablePurse = Math.floor(WorldInfo.getPurse() * (this.purseUsagePct / 100));
        const qty = Math.min(MAX_ORDER_ITEMS, this.cancelQuantity, Math.floor(usablePurse / target.expectedOrderPrice));
        this.cancelQuantity = 0;
        const hasNpc = Number.isFinite(target.npcPrice) && target.npcPrice > 0;
        const unitProfit = hasNpc ? target.npcPrice - target.expectedOrderPrice : -1;
        const roiPct = hasNpc ? (unitProfit / target.npcPrice) * 100 : -1;

        if (hasNpc && qty > 0 && unitProfit > 0.05 && roiPct >= 0.5) {
            target.quantity = qty;
            target.profit = unitProfit * qty;
            target.profitPercent = roiPct;
            this.orderQueue.unshift(target);
            this.message('Relisting &b' + qty.toLocaleString() + 'x ' + target.name + '&f @ &e' + target.expectedOrderPrice.toFixed(1));
            this._placeNextOrder();
            return;
        }
        if (target.id) this.skippedIds.set(target.id, Date.now() + 60000);
        this.message('&eSkipping ' + target.name + ' — no longer profitable at new top bid (slot freed for Rust).');
        this._checkNextOrder();
    }

    _openTrades() {
        this.sellEmptySince = 0;
        this.nextTradesRetryAt = Date.now() + STUCK_RETRY_DELAY;
        this._commandAndWait('trades', this._sellItems, 'Opening Trades');
    }

    _sellItems() {
        const now = Date.now();
        if (getGuiNameSafe() !== 'Trades') {
            if (!this.retryAction && now >= this.nextTradesRetryAt) {
                this.status = 'Reopening Trades';
                this.nextTradesRetryAt = now + (this._runCommand('trades') || STUCK_RETRY_DELAY);
            }
            return;
        }
        this.retryAction = null;
        this.deadline = 0;
        this.nextTradesRetryAt = now + STUCK_RETRY_DELAY;
        const cont = Player.getContainer();
        const items = readItemArray(cont && typeof cont.getItems === 'function' ? cont.getItems() : null);
        if (items.length < 90) return;

        if (this.pendingSale) {
            const rem = this._inventorySnapshot(items.slice(54)).get(this.pendingSale.key) || 0;
            if (rem >= this.pendingSale.quantity && now - this.pendingSale.at < STUCK_RETRY_DELAY) {
                this.nextActionAt = now + this.clickDelay;
                return;
            }
            this.pendingSale = null;
        }

        const slot = this._findNewSellSlot(items);
        if (slot !== -1) {
            if ((this._getDailyTracker().soldCoins || 0) >= NPC_DAILY_LIMIT) {
                this._fail('NPC 500M daily limit reached.');
                return;
            }
            const key = getItemIdentityKey(items[slot]);
            this.pendingSale = {
                at: now,
                key,
                quantity: this._inventorySnapshot(items.slice(54)).get(key) || 0,
            };
            this.sellEmptySince = 0;
            clickContainerSlot(slot, false, 'LEFT');
            this.status = 'Selling to NPC';
            this.setState('SELLING_NPC');
            this.nextActionAt = Date.now() + this.clickDelay;
            return;
        }

        if (!this.sellEmptySince) this.sellEmptySince = now;
        if (now - this.sellEmptySince < 1000) {
            this.status = 'Finishing NPC sales';
            this.nextActionAt = now + Math.max(250, this.clickDelay);
            return;
        }

        this.lastCheckedInventory = this._inventorySnapshot();
        const nextFn = this.cleanupMode
            ? this._openOrders
            : this.cancelQuantity > 0
              ? this._finishOrderCancellation
              : this.orderQueue.length > 0
                ? this._placeNextOrder
                : this._openOrders;
        this._setAction(nextFn, 'Resuming Bazaar', 500, 0);
    }

    _recordClaim(message) {
        const m = message.match(/^\[Bazaar\] Claimed ([\d,]+)x (.+) worth .* coins bought for ([\d,.]+)([kmb]?) each!$/i);
        if (!m || !this.pendingClaim) return;
        const qty = Number(m[1].replace(/,/g, ''));
        const nm = clean(m[2]);
        const price = m[4] ? this.pendingClaim.price : Number(m[3].replace(/,/g, ''));
        this.pendingClaim = null;
        if (!Number.isFinite(price) || price <= 0 || qty <= 0) return;
        if (!this.claimedCosts.has(nm)) this.claimedCosts.set(nm, []);
        this.claimedCosts.get(nm).push({ quantity: qty, price });
    }

    _recordSale(message, coins) {
        const m = message.match(/^You sold (.+) x([\d,]+) for [\d,.]+ Coins!$/);
        if (!m) return;
        const nm = clean(m[1]);
        const qty = Number(m[2].replace(/,/g, ''));
        const lots = this.claimedCosts.get(nm) || [];
        if (lots.length === 0) return;
        let remaining = qty;
        let cost = 0;
        for (let i = 0; i < lots.length; i++) {
            const lot = lots[i];
            const sold = Math.min(remaining, lot.quantity);
            cost += sold * lot.price;
            lot.quantity -= sold;
            remaining -= sold;
        }
        this.claimedCosts.set(
            nm,
            lots.filter((l) => l.quantity > 0)
        );
        if (remaining === 0) this.realisedProfit += coins - cost;
    }

    _onChat(event) {
        const message = getChatEventText(event).trim();
        if (!message) return;

        const sold = message.match(/^You sold .+ for ([\d,.]+) Coins!$/);
        if (sold) {
            const coins = Number(sold[1].replace(/,/g, ''));
            this._addDailySoldCoins(coins);
            this._recordSale(message, coins);
            if (this.enabled) this._checkNpcLimit();
        }
        this._recordClaim(message);

        if (!this.enabled || this.cleanupMode) return;
        if (/^\[Bazaar\] You reached your maximum of [\d,]+ Bazaar orders!$/.test(message)) {
            this.orderLimitReached = true;
            this.orderQueue = [];
            this.message('&eMaximum Bazaar orders reached — monitoring active orders.');
            this._setAction(this._openOrders, 'Checking orders', this.clickDelay, 0);
            return;
        }
        if (message.includes('[Bazaar] Placing orders is on cooldown for up to 1 minute!')) {
            if (this.action === this._awaitOrderCreated && this.target) this.orderQueue.unshift(this.target);
            this.orderCooldownUntil = Date.now() + 20000;
            this.message('&eOrder cooldown active — checking existing orders for 20s.');
            this._setAction(this._openOrders, 'Bazaar cooldown', this.clickDelay, 0);
            return;
        }
        if (this.action !== this._awaitOrderCreated) return;
        if (message.includes('[Bazaar] Buy Order Setup!')) {
            this.consecutiveSkips = 0;
            this.target.expectedOrderPrice = this.target.orderPrice;
            this.activeTargets.push(this.target);
            this._setAction(this._placeNextOrder, 'Placing next order', this.clickDelay, 0);
        } else if (/not enough coins|couldn't afford|cannot afford/i.test(message)) {
            this.orderQueue = [];
            if (this.activeTargets.length === 0) {
                this._fail('Not enough coins in Purse for any order.');
                return;
            }
            this.message('&ePurse allocated — monitoring placed orders.');
            this._setAction(this._openOrders, 'Checking orders', this.clickDelay, 0);
        }
    }

    _findSlot(name, exact) {
        const cont = Player.getContainer();
        const items = readItemArray(cont && typeof cont.getItems === 'function' ? cont.getItems() : null);
        const upperSize = Math.max(0, items.length - 36);
        const target = clean(name);
        for (let slot = 0; slot < upperSize; slot++) {
            const nm = clean(getItemDisplayName(items[slot]));
            if ((exact && nm === target) || (!exact && nm.includes(target))) return slot;
        }
        return -1;
    }

    _scanOpenOrders() {
        const cont = Player.getContainer();
        const items = readItemArray(cont && typeof cont.getItems === 'function' ? cont.getItems() : null);
        const upperSize = Math.max(0, items.length - 36);
        const buyOrders = [];
        let count = 0;
        for (let slot = 0; slot < upperSize; slot++) {
            const stack = items[slot];
            const cleanName = clean(getItemDisplayName(stack));
            const match = cleanName.match(/^(buy|sell) (.+)$/);
            if (!match) continue;
            count++;
            if (match[1] !== 'buy') continue;
            const orderLore = getItemLore(stack);
            let amount = 0;
            for (let l = 0; l < orderLore.length; l++) {
                if (/^order amount:\s*[\d,]+x/i.test(orderLore[l])) {
                    const m = orderLore[l].match(/[\d,]+/);
                    if (m) amount = Number(m[0].replace(/,/g, ''));
                    break;
                }
            }
            buyOrders.push({
                id: getSkyblockItemId(stack),
                name: getItemDisplayName(stack).trim().replace(/^BUY\s+/i, ''),
                amount,
                price: this._unitPrice(stack),
            });
        }
        this.openBuyOrders = buyOrders;
        if (count < this.openOrderCount) this.orderLimitReached = false;
        this.openOrderCount = count;
    }

    _topBuyOrderPrice(item) {
        const lines = getItemLore(item);
        let maxP = NaN;
        for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(/^- ([\d,.]+) coins? each\b/i);
            if (!m) continue;
            const p = Number(m[1].replace(/,/g, ''));
            if (Number.isFinite(p) && (!Number.isFinite(maxP) || p > maxP)) maxP = p;
        }
        return maxP;
    }

    _findOrderSlot(target, excluded) {
        const cont = Player.getContainer();
        const items = readItemArray(cont && typeof cont.getItems === 'function' ? cont.getItems() : null);
        const upperSize = Math.max(0, items.length - 36);
        const targetName = clean(target.name);
        let fallback = -1;
        for (let slot = 0; slot < upperSize; slot++) {
            if (excluded.has(slot)) continue;
            const nm = clean(getItemDisplayName(items[slot]));
            if (!nm.startsWith('buy ') || nm.slice(4) !== targetName) continue;
            if (fallback === -1) fallback = slot;
            const price = this._unitPrice(items[slot]);
            if (Number.isFinite(price) && Math.abs(price - target.orderPrice) <= 0.001) return slot;
        }
        return fallback;
    }

    _inventorySnapshot(optItems) {
        let items = optItems;
        if (!items) {
            const inv = Player.getInventory();
            items = readItemArray(inv && typeof inv.getItems === 'function' ? inv.getItems() : null);
        }
        const snap = new Map();
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (!it) continue;
            const key = getItemIdentityKey(it);
            if (!key) continue;
            const sz = Number(typeof it.getStackSize === 'function' ? it.getStackSize() : 0);
            snap.set(key, (snap.get(key) || 0) + sz);
        }
        return snap;
    }

    _hasInventoryIncrease() {
        const cur = this._inventorySnapshot();
        let increased = false;
        cur.forEach((count, key) => {
            if (count > (this.lastCheckedInventory.get(key) || 0)) increased = true;
        });
        return increased;
    }

    _inventoryFull() {
        const inv = Player.getInventory();
        const items = readItemArray(inv && typeof inv.getItems === 'function' ? inv.getItems() : null);
        if (items.length < 36) return false;
        for (let i = 0; i < 36; i++) {
            if (items[i] == null) return false;
        }
        return true;
    }

    _findNewSellSlot(items) {
        const groups = new Map();
        for (let slot = 54; slot < items.length; slot++) {
            const item = items[slot];
            if (!item) continue;
            const key = getItemIdentityKey(item);
            if (!key) continue;
            if (!groups.has(key)) groups.set(key, []);
            const lines = getItemLore(item);
            let sellable = false;
            for (let l = 0; l < lines.length; l++) {
                if (lines[l].includes('Sell Price')) {
                    sellable = true;
                    break;
                }
            }
            groups.get(key).push({
                slot,
                size: Number(typeof item.getStackSize === 'function' ? item.getStackSize() : 0),
                sellable,
            });
        }

        let foundSlot = -1;
        groups.forEach((stacks, key) => {
            if (foundSlot !== -1) return;
            let reserved = 0;
            const baseline = this.startingInventory.get(key) || 0;
            stacks.sort((a, b) => Number(a.sellable) - Number(b.sellable) || a.size - b.size);
            for (let i = 0; i < stacks.length; i++) {
                const st = stacks[i];
                if (reserved < baseline) {
                    reserved += st.size;
                    continue;
                }
                if (st.sellable) {
                    foundSlot = st.slot;
                    return;
                }
            }
        });
        return foundSlot;
    }

    _unitPrice(item) {
        const lines = getItemLore(item);
        for (let i = 0; i < lines.length; i++) {
            if (/^(?:price per unit|unit price):\s*[\d,.]+/i.test(lines[i])) {
                const m = lines[i].match(/[\d,.]+/);
                if (m) return Number(m[0].replace(/,/g, ''));
            }
        }
        return NaN;
    }

    _isSafePrice(price) {
        if (!this.target || !Number.isFinite(price) || price <= 0) return false;
        const unitProfit = this.target.npcPrice - price;
        if (unitProfit <= 0.05) return false;
        const roiPct = (unitProfit / this.target.npcPrice) * 100;
        if (roiPct < 0.4) return false;
        const expected = Number(this.target.expectedOrderPrice);
        const slack = Math.max(MIN_API_PRICE_SLACK, expected * MAX_API_PRICE_INCREASE);
        return Number.isFinite(expected) && price <= expected + slack;
    }

    _retryPrices(reason) {
        this.message('&e' + reason);
        if (this.target && this.target.id) this.skippedIds.set(this.target.id, Date.now() + 60000);
        if (++this.consecutiveSkips >= 3) {
            this.consecutiveSkips = 0;
            this.orderQueue = [];
            this.message('&eSkipped 3 items in a row — claiming & selling filled orders.');
            this._openOrders(true);
            return;
        }
        this._setAction(this._placeNextOrder, 'Skipping item', 500, 0);
    }

    _restart(reason) {
        const startingInventory = this.startingInventory;
        const lastCheckedInventory = this.lastCheckedInventory;
        const cleanupMode = this.cleanupMode;
        this.message('&e' + reason + ' Restarting...');
        closeCurrentContainer();
        this._reset();
        this.startingInventory = startingInventory;
        this.lastCheckedInventory = lastCheckedInventory;
        this.cleanupMode = cleanupMode;
        this.inventoryReady = true;
        this._openOrders();
    }

    _fail(reason) {
        this.message('&c' + reason);
        this.toggle(false);
    }

    getHudStatus() {
        return this.status;
    }

    getHudProfit() {
        const ms = this.realisedProfitElapsedMs + (this.realisedProfitStartedAt ? Date.now() - this.realisedProfitStartedAt : 0);
        return { total: this.realisedProfit, perHour: (this.realisedProfit * 3600000) / Math.max(180000, ms) };
    }

    getHudMetrics() {
        return [
            { label: 'Orders', value: this.activeTargets.length + ' of ' + this.maxBuyOrders },
            { label: 'Sold to NPC today', value: formatCoins(this._getDailyTracker().soldCoins || 0) + ' of 500M' },
        ];
    }
}

export const BazaarNpcMacro = new BazaarNpcModule();
