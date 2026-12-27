// Canorus BookFlipMacro ("Enchanted Book Flipper"):
// Powered by the native Rust COMPUTE_BOOK_FLIPS engine. Tracks Level 1 insta-sold volume
// (Buy Order fill rate), Level 5 insta-bought volume (Sell Offer fill rate), Level 1 vs Level 5
// prices (16x books), and your live purse to allocate capital across the highest expected
// profit/hr Enchanted Books — automatically placing Buy Orders, claiming fills, combining
// 1 -> 2 -> 3 -> 4 -> 5 in /av Anvil, and listing Level 5 Sell Offers on Bazaar!

import {
    closeCurrentContainer,
    getChatEventText,
    getItemDisplayName,
    getItemLore,
    getSkyblockItemId,
    isWorldReady,
    moveMinecraftCursorToSlot,
    sendServerCommand,
    stripFormatting
} from '../../core/Compat';
import { getContainerSnapshot } from '../../core/GuiSession';
import { humanTicks } from '../../core/Humanize';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { MovementController, RotationController } from '../../core/Navigation';
import { BazaarSession } from '../../services/BazaarSession';
import { ComputeBridge } from '../../services/ComputeBridge';
import { formatShortNum } from '../../services/MacroStatsTracker';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';
import { CroesusPrices } from '../AutoCroesusPrices';

const STATE = {
    IDLE: 'IDLE',
    WARPING_ISLAND: 'WARPING_ISLAND',
    FETCH_PLAN: 'FETCH_PLAN',
    PLACE_ORDERS: 'PLACE_ORDERS',
    WAIT_CYCLE: 'WAIT_CYCLE',
    CLAIM_ORDERS: 'CLAIM_ORDERS',
    CANCEL_ORDER: 'CANCEL_ORDER',
    COMBINE_ANVIL: 'COMBINE_ANVIL',
    STASH_CHEST: 'STASH_CHEST',
    PULL_CHEST: 'PULL_CHEST',
    SELL_LVL5: 'SELL_LVL5',
};

const DAILY_LIMIT_FILE = 'book_flip_daily_limit.json';

function getUtcDayKey() {
    const d = new Date();
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
}

function loadDailySellTracker() {
    const today = getUtcDayKey();
    try {
        const raw = FileLib.read('CanorusConfig', DAILY_LIMIT_FILE);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.day === today && Number.isFinite(Number(parsed.used))) {
                return { day: today, used: Math.max(0, Number(parsed.used)) };
            }
        }
    } catch (error) {}
    return { day: today, used: 0 };
}

function saveDailySellTracker(day, used) {
    try {
        FileLib.write('CanorusConfig', DAILY_LIMIT_FILE, JSON.stringify({ day, used: Math.max(0, Math.round(used)) }), true);
    } catch (error) {}
}

function parseManageOrderItem(item, slotIdx) {
    if (!item) return null;
    const dName = stripFormatting(getItemDisplayName(item)).trim();
    const m = dName.match(/^(BUY|SELL)\s+(.+?)\s+(I|II|III|IV|V)$/i);
    if (!m) return null;
    const side = m[1].toUpperCase();
    const base = m[2].trim();
    const roman = m[3].toUpperCase();
    const tier = ROMAN_TO_TIER[roman] || 0;
    const itemName = base + ' ' + roman;

    const lore = getItemLore(item);
    let totalQty = 0;
    let filledQty = 0;
    let unitPrice = 0;
    let claimable = false;
    let undercutByLore = false;

    if (Array.isArray(lore)) {
        for (let i = 0; i < lore.length; i++) {
            const line = stripFormatting(String(lore[i] || '')).trim();
            const lower = line.toLowerCase();
            if (lower.includes('click to claim') || lower.includes('filled!') || lower.includes('items to claim') || lower.includes('coins to claim')) {
                claimable = true;
            }
            if (lower.includes('outdated') || lower.includes('beaten') || lower.includes('better offer') || lower.includes('higher order')) {
                undercutByLore = true;
            }
            const fMatch = line.match(/Filled:\s*([\d,]+)\s*\/\s*([\d,]+)/i);
            if (fMatch) {
                filledQty = Number(fMatch[1].replace(/,/g, '')) || 0;
                totalQty = Number(fMatch[2].replace(/,/g, '')) || 0;
            }
            const amtMatch = line.match(/(?:Order|Offer)\s+amount:\s*([\d,]+)x?/i);
            if (amtMatch && totalQty <= 0) {
                totalQty = Number(amtMatch[1].replace(/,/g, '')) || 0;
            }
            const pMatch = line.match(/Price per unit:\s*([\d,.]+)/i);
            if (pMatch) {
                unitPrice = Number(pMatch[1].replace(/,/g, '')) || 0;
            }
        }
    }

    const remainingQty = totalQty > 0 ? Math.max(0, totalQty - filledQty) : 1;
    // Check live Bazaar cache for undercut (if we know the enchant BZ ID)
    let undercutByBz = false;
    try {
        const bzMap = CroesusPrices ? CroesusPrices._bzValues : null;
        if (bzMap && unitPrice > 0) {
            const normBase = base.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
            const idDirect = 'ENCHANTMENT_' + normBase + '_' + tier;
            const idUlt = 'ENCHANTMENT_ULTIMATE_' + normBase + '_' + tier;
            const entry = bzMap[idDirect] || bzMap[idUlt] || null;
            if (entry) {
                if (side === 'BUY' && entry.instaSellValue > unitPrice + 0.15) undercutByBz = true;
                if (side === 'SELL' && entry.sellOrderValue > 0 && entry.sellOrderValue < unitPrice - 0.15) undercutByBz = true;
            }
        }
    } catch (error) {}

    return {
        slot: slotIdx,
        side,
        base,
        roman,
        tier,
        itemName,
        key: side + '|' + itemName.toLowerCase(),
        totalQty: totalQty || remainingQty,
        filledQty,
        remainingQty,
        unitPrice,
        claimable,
        isUndercut: undercutByLore || undercutByBz,
    };
}

function isOnPrivateIsland() {
    const area = String(WorldInfo.getArea() || '').trim().toLowerCase();
    return area === 'private island' || area.includes('your island');
}

function findNearbyChests(radius) {
    if (!isWorldReady()) return [];
    const r = Math.max(2, Math.min(5, Math.floor(radius || 4)));
    const px = Math.floor(Number(Player.getX()));
    const py = Math.floor(Number(Player.getY()));
    const pz = Math.floor(Number(Player.getZ()));
    const out = [];
    const seen = new Set();
    for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
            for (let dy = -2; dy <= 3; dy++) {
                const bx = px + dx;
                const by = py + dy;
                const bz = pz + dz;
                try {
                    const blk = World.getBlockAt(bx, by, bz);
                    const reg = blk && blk.type && typeof blk.type.getRegistryName === 'function'
                        ? String(blk.type.getRegistryName() || '').toLowerCase()
                        : '';
                    if (reg === 'minecraft:chest' || reg === 'minecraft:trapped_chest') {
                        const d = Math.hypot(bx + 0.5 - Number(Player.getX()), by + 0.5 - (Number(Player.getY()) + 1.5), bz + 0.5 - Number(Player.getZ()));
                        if (d <= 4.6) {
                            const key = bx + ',' + by + ',' + bz;
                            if (!seen.has(key)) {
                                seen.add(key);
                                out.push({ x: bx, y: by, z: bz, key, d });
                            }
                        }
                    }
                } catch (error) {}
            }
        }
    }
    out.sort((a, b) => a.d - b.d);
    return out;
}

const ROMAN_TO_TIER = { I: 1, II: 2, III: 3, IV: 4, V: 5 };
const TIER_TO_ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };

// SkyBlock Custom Anvil GUI slot indices (54-slot chest container)
const ANVIL_LEFT_SLOT = 29;
const ANVIL_RIGHT_SLOT = 33;
const ANVIL_COMBINE_SLOT = 22;
const ANVIL_OUTPUT_SLOT = 13;

function parseEnchantedBookInfo(item) {
    if (!item) return null;
    const rawName = getItemDisplayName(item);
    const sbId = String(getSkyblockItemId(item) || '').toUpperCase();
    const isBook = sbId === 'ENCHANTED_BOOK' || (rawName && rawName.toLowerCase().includes('enchanted book'));
    if (!isBook) return null;

    const tryMatchLine = (raw) => {
        const clean = stripFormatting(String(raw || ''))
            .replace(/[^\x20-\x7E]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!clean) return null;
        // Handles "Looting I", "Ultimate Wise IV", "Turbo-Cane I", "Enchanted Book (Looting I)"
        const paren = clean.match(/\(([A-Za-z' -]+?)\s+(I|II|III|IV|V)\)/);
        const m = paren || clean.match(/^([A-Za-z' -]+?)\s+(I|II|III|IV|V)$/);
        if (!m) return null;
        const base = m[1].trim();
        if (!base || base.toLowerCase() === 'enchanted book') return null;
        const tier = ROMAN_TO_TIER[m[2]];
        if (tier >= 1 && tier <= 5) {
            return {
                base,
                roman: m[2],
                tier,
                fullName: base + ' ' + m[2],
            };
        }
        return null;
    };

    const fromName = tryMatchLine(rawName);
    if (fromName) return fromName;

    const lore = getItemLore(item);
    if (!Array.isArray(lore) || lore.length === 0) return null;
    for (let i = 0; i < Math.min(6, lore.length); i++) {
        const parsed = tryMatchLine(lore[i]);
        if (parsed) return parsed;
    }
    return null;
}

function countFreeMainInvSlots() {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return 0;
    let free = 0;
    // Slots 9..35 are main inventory (keep hotbar 0..8 untouched)
    for (let slot = 9; slot < 36; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack || !getItemDisplayName(stack)) free++;
    }
    return free;
}

function scanInventoryBooks() {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return [];
    const books = [];
    for (let slot = 0; slot < 36; slot++) {
        const stack = inv.getStackInSlot(slot);
        const info = parseEnchantedBookInfo(stack);
        if (info) {
            books.push({
                invSlot: slot,
                base: info.base,
                roman: info.roman,
                tier: info.tier,
                fullName: info.fullName,
            });
        }
    }
    return books;
}

function findCombinablePairInBooks(books) {
    // Group by base + tier (tiers 1..4) — combine highest ready tier first to free inventory space fast!
    const groups = new Map();
    for (let i = 0; i < books.length; i++) {
        const b = books[i];
        if (b.tier < 1 || b.tier > 4) continue;
        const key = b.base.toLowerCase() + '|' + b.tier;
        let arr = groups.get(key);
        if (!arr) {
            arr = [];
            groups.set(key, arr);
        }
        arr.push(b);
    }
    let bestPair = null;
    let bestTier = 0;
    groups.forEach((arr) => {
        if (arr.length >= 2 && arr[0].tier > bestTier) {
            bestTier = arr[0].tier;
            bestPair = [arr[0], arr[1]];
        }
    });
    return bestPair;
}

function findLvl5Book(books) {
    for (let i = 0; i < books.length; i++) {
        if (books[i].tier === 5) return books[i];
    }
    return null;
}

class BookFlipMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Enchanted Book Flipper',
            subcategory: 'Bazaar',
            description: 'Buys level 1 enchanted books, combines them to level 5 and sells those on the Bazaar.',
            tooltip: 'Picks the book that earns the most per hour with your purse.',
            theme: '#f59e0b',
            isMacro: true,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.pursePct = 80;
        this.maxBookOrders = 6;
        this.minRoiPct = 4;
        this.minProfitPerCraft = 25000;
        this.marketSharePct = 35;
        this.checkIntervalSec = 6;
        this.stepDelayTicks = 5;
        this.warpToIsland = true;
        this.useIslandChests = true;
        this.autoRelistUndercut = true;
        this.conjoinDuplicateOrders = true;
        this.cleanupMode = false;
        this.dailySellCapM = 500;
        this.optimizeDailyCap = true;

        const dailyInit = loadDailySellTracker();
        this._dailySellDay = dailyInit.day;
        this._dailySellUsed = dailyInit.used;

        this._plan = null;
        this._orderQueue = [];
        this._conjoinAccumulator = new Map(); // itemNameLower -> { base, itemName, qty, estUnit }
        this._cancelTarget = null;
        this._cancelStep = 0;
        this._cancelStartedAt = 0;
        this._lastRelistAt = new Map(); // orderKey -> timestamp (prevents spam-cancelling)
        this._activeOrderBases = new Set();
        this._busyAsync = false;
        this._pauseTicks = 0;
        this._nextCheckAt = 0;
        this._lastPriceRefreshAt = 0;
        this._warpIslandAt = 0;
        this._claimStep = 0;
        this._claimStartedAt = 0;
        this._startupSync = false;
        this._anvilStep = 0;
        this._anvilStartedAt = 0;
        this._anvilWaitTicks = 0;
        this._chestStep = 0;
        this._chestTarget = null;
        this._chestStartedAt = 0;
        this._chestIndex = 0;
        this._stashedBookCount = 0;
        this._ordersPlaced = 0;
        this._lvl5Crafted = 0;
        this._lvl5Sold = 0;

        this.addSlider(
            'Purse Budget %',
            10,
            95,
            80,
            (v) => (this.pursePct = Math.max(10, Math.min(95, Math.floor(Number(v) || 80)))),
            'Percentage of your current purse the Rust optimizer can allocate to Book Buy Orders.'
        );
        this.addSlider(
            'Max Book Orders',
            1,
            12,
            6,
            (v) => (this.maxBookOrders = Math.max(1, Math.min(12, Math.floor(Number(v) || 6)))),
            'Maximum concurrent Enchanted Book types to buy-order & craft at once.'
        );
        this.addSlider(
            'Min ROI %',
            1,
            50,
            4,
            (v) => (this.minRoiPct = Math.max(1, Math.min(50, Number(v) || 4))),
            'Minimum Return On Investment (%) per Level 5 book craft.'
        );
        this.addSlider(
            'Min Profit / Craft (k)',
            5,
            500,
            25,
            (v) => (this.minProfitPerCraft = Math.max(5, Math.min(500, Number(v) || 25)) * 1000),
            'Minimum net coin profit (in thousands) per Level 5 book after Bazaar tax.'
        );
        this.addSlider(
            'Market Share %',
            10,
            80,
            35,
            (v) => (this.marketSharePct = Math.max(10, Math.min(80, Math.floor(Number(v) || 35)))),
            'Estimated share of weekly insta-sell & insta-buy flow used to calculate expected profit/hr.'
        );
        this.addSlider(
            'Order Check Interval (s)',
            3,
            60,
            6,
            (v) => (this.checkIntervalSec = Math.max(3, Math.min(60, Math.floor(Number(v) || 6)))),
            'How often to open /bz Manage Orders to claim filled Buy Orders and Sell Offers.'
        );
        this.addSlider(
            'GUI Step Delay (ticks)',
            2,
            12,
            5,
            (v) => (this.stepDelayTicks = Math.max(2, Math.min(12, Math.floor(Number(v) || 5)))),
            'Ticks between legit GUI clicks in Bazaar and Anvil.'
        );
        this.addToggle(
            'Warp To Private Island',
            (v) => (this.warpToIsland = !!v),
            'Automatically runs /is if you are not on your Private Island when running the Book Flipper.',
            true
        );
        this.addToggle(
            'Use Nearby Island Chests',
            (v) => (this.useIslandChests = !!v),
            'Uses nearby chests on your Private Island as overflow book storage when inventory fills up.',
            true
        );
        this.addToggle(
            'Auto Relist Undercut',
            (v) => (this.autoRelistUndercut = !!v),
            'Cancels undercut Buy Orders / Sell Offers and re-places them with the exact remaining unfilled quantity.',
            true
        );
        this.addToggle(
            'Conjoin Duplicate Orders',
            (v) => (this.conjoinDuplicateOrders = !!v),
            'Automatically cancels multiple Buy Orders for the same book and merges their remaining quantities into one single order.',
            true
        );
        this.addSlider(
            'Daily BZ Sell Cap (M)',
            50,
            500,
            500,
            (v) => (this.dailySellCapM = Math.max(50, Math.min(500, Math.floor(Number(v) || 500)))),
            'Hypixel daily Bazaar sell volume cap in millions (500M). Stops ordering new books before exceeding your remaining daily cap.'
        );
        this.addToggle(
            'Optimize For 500M Cap',
            (v) => (this.optimizeDailyCap = !!v),
            'Prioritizes high profit-per-sell-cap margin books so you extract maximum total daily coins from the 500M Bazaar sell limit.',
            true
        );
        this.addToggle(
            'Cleanup Mode',
            (v) => (this.cleanupMode = !!v),
            'Stops starting new books, buys only the exact missing Level 1 books needed to finish existing partial books into Level 5 Sell Offers, and stops when all orders clear.',
            false
        );

        this.on('tick', () => this._onTick());
        this.on('chat', (event) => this._onChat(event));
    }

    _syncDailySellDay() {
        const today = getUtcDayKey();
        if (this._dailySellDay !== today) {
            this._dailySellDay = today;
            this._dailySellUsed = 0;
            saveDailySellTracker(today, 0);
        }
    }

    _recordDailySellVolume(coins) {
        this._syncDailySellDay();
        const add = Number(coins || 0);
        if (!Number.isFinite(add) || add <= 0) return;
        this._dailySellUsed += add;
        saveDailySellTracker(this._dailySellDay, this._dailySellUsed);
    }

    _getRemainingDailySell() {
        this._syncDailySellDay();
        const cap = Math.max(50, this.dailySellCapM) * 1000000;
        return Math.max(0, cap - this._dailySellUsed);
    }

    _onChat(event) {
        if (!this.enabled) return;
        const msg = String(getChatEventText(event) || '').toLowerCase();
        if (msg.includes('slow down there')) {
            this._pauseTicks = Math.max(this._pauseTicks, 12);
            return;
        }
        if (
            msg.includes('daily sell limit') ||
            msg.includes('reached your daily') ||
            (msg.includes('bazaar') && msg.includes('limit') && msg.includes('500'))
        ) {
            this._syncDailySellDay();
            this._dailySellUsed = Math.max(50, this.dailySellCapM) * 1000000;
            saveDailySellTracker(this._dailySellDay, this._dailySellUsed);
            this._orderQueue = [];
            this.message('&c[BZ Daily Cap] Hit Hypixel 500M daily Bazaar sell limit! Pausing new Buy Orders until reset.');
            showNotification('BZ Daily Sell Cap Hit', '500M daily Bazaar sell limit reached — paused new orders.', 'WARNING', 5500);
            if (Client.isInGui()) closeCurrentContainer();
            this._nextCheckAt = Date.now() + 60000;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        if (this.state === STATE.CANCEL_ORDER && (msg.includes('goods to claim') || msg.includes('coins to claim'))) {
            // Hypixel refuses to cancel an order until partial goods/coins are claimed first -> claim then retry!
            if (Client.isInGui()) closeCurrentContainer();
            this._cancelTarget = null;
            this._cancelStep = 0;
            this._claimStep = 0;
            this._pauseTicks = humanTicks(10);
            this.setState(STATE.CLAIM_ORDERS);
            return;
        }
        if (this.state !== STATE.CLAIM_ORDERS) return;
        if (msg.includes('inventory is full') || msg.includes('enough space') || msg.includes('free up space')) {
            if (Client.isInGui()) closeCurrentContainer();
            this._claimStep = 0;
            this._pauseTicks = humanTicks(8);
            const books = scanInventoryBooks();
            if (findCombinablePairInBooks(books)) {
                this._anvilStep = 0;
                this.setState(STATE.COMBINE_ANVIL);
            } else {
                this._nextCheckAt = Date.now() + 8000;
                this.setState(STATE.WAIT_CYCLE);
            }
        }
    }

    onEnable() {
        if (!isWorldReady()) {
            this.abort('world_not_ready');
            return;
        }
        this.requestUngrab();
        this._plan = null;
        this._orderQueue = [];
        this._conjoinAccumulator.clear();
        this._cancelTarget = null;
        this._cancelStep = 0;
        this._lastRelistAt.clear();
        this._activeOrderBases.clear();
        this._busyAsync = false;
        this._pauseTicks = 0;
        this._nextCheckAt = 0;
        this._claimStep = 0;
        this._startupSync = true;
        this._anvilStep = 0;
        this._chestStep = 0;
        this._chestTarget = null;
        this._chestIndex = 0;
        this._stashedBookCount = 0;
        this._warpIslandAt = 0;
        this._ordersPlaced = 0;
        this._lvl5Crafted = 0;
        this._lvl5Sold = 0;

        // If not on Private Island, warp to /is first so nearby chests are available!
        if (this.warpToIsland && !isOnPrivateIsland()) {
            this._warpIslandAt = Date.now();
            this.setState(STATE.WARPING_ISLAND);
            this.message('&bNot on Private Island — warping to /is...');
            sendServerCommand('is');
            this._pauseTicks = humanTicks(30);
            return;
        }
        this._beginPostIslandStartup();
    }

    _beginPostIslandStartup() {
        // If you already have combinable books in your inventory, combine them first (frees space for order claims!)
        const invBooks = scanInventoryBooks();
        if (findCombinablePairInBooks(invBooks)) {
            this.setState(STATE.COMBINE_ANVIL);
            this.message('&aEnabled — combining books already in your inventory via /av first...');
            return;
        }
        // Otherwise check existing /bz Manage Orders from previous runs (syncs active orders & claims fills first!)
        this.setState(STATE.CLAIM_ORDERS);
        this.message('&aEnabled — checking existing Bazaar orders first...');
    }

    onDisable() {
        this._busyAsync = false;
        BazaarSession.cancel();
        this.releaseRotation();
        this.releaseMovement();
        if (Client.isInGui()) closeCurrentContainer();
        this.message(
            '&cDisabled &7(Orders: ' +
                this._ordersPlaced +
                ' · Lvl5 Crafted: ' +
                this._lvl5Crafted +
                ' · Sold: ' +
                this._lvl5Sold +
                ')'
        );
    }

    _clickSlotSafe(slotIdx, shift) {
        try {
            const container = Player.getContainer();
            if (!container || typeof container.click !== 'function') return false;
            moveMinecraftCursorToSlot(slotIdx);
            container.click(slotIdx, !!shift, 'LEFT');
            return true;
        } catch (error) {
            return false;
        }
    }

    _runRustPlan() {
        if (!ComputeBridge.isConnected()) {
            this.message('&cRust compute engine offline — run /oss compute restart.');
            this.toggle(false);
            return;
        }
        const rawPurse = Number(WorldInfo.getPurse() || 0);
        const budget = rawPurse > 10000 ? rawPurse * (this.pursePct / 100) : 50000000;
        const remainingDailySell = this._getRemainingDailySell();
        if (remainingDailySell < 100000) {
            this.message('&e[BZ Daily Cap] Daily Bazaar sell limit ($' + this.dailySellCapM + 'M) reached — holding off on new Buy Orders.');
            showNotification('BZ Daily Cap Reached', 'Remaining sell cap < $100k — waiting for daily reset.', 'WARNING', 5000);
            this._nextCheckAt = Date.now() + 60000;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        const plan = ComputeBridge.computeBookFlipsSync({
            purse: budget,
            maxOrders: this.maxBookOrders,
            minRoi: this.minRoiPct,
            minProfit: this.minProfitPerCraft,
            marketShare: this.marketSharePct / 100,
            remainingDailySell,
            capOptWeight: this.optimizeDailyCap ? 1.0 : 0.0,
        });
        if (!plan || !Array.isArray(plan.books) || plan.books.length === 0) {
            this.message('&eNo profitable Lvl 1 -> 5 books matched your purse/ROI/500M-cap filters — retrying in 30s.');
            this._nextCheckAt = Date.now() + 30000;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }

        this._plan = plan;
        this._orderQueue = [];
        this.message(
            '&aRust Plan: &f' +
                plan.books.length +
                ' books &7| Spend: &e$' +
                formatShortNum(plan.totalSpend) +
                ' &7| Cap Left: &b$' +
                formatShortNum(remainingDailySell) +
                ' &7| Est: &a$' +
                formatShortNum(plan.totalEstProfitHr) +
                '/hr'
        );
        for (let i = 0; i < plan.books.length; i++) {
            const b = plan.books[i];
            v6Log(
                'BookFlip',
                b.base +
                    ' qty=' +
                    b.orderQty +
                    ' profit=' +
                    Math.round(b.profit) +
                    ' margin=' +
                    Number(b.marginPct || 0).toFixed(1) +
                    '% estHr=' +
                    Math.round(b.estProfitHr)
            );
            ChatLib.chat(
                '  &6• &f' +
                    b.base +
                    ' &7(' +
                    b.orderQty +
                    'x Lvl1) &a+$' +
                    formatShortNum(b.profit) +
                    '/craft &7(' +
                    Number(b.marginPct || b.roi).toFixed(1) +
                    '% margin · &e$' +
                    formatShortNum(b.estProfitHr) +
                    '/hr&7)'
            );
            if (!this._activeOrderBases.has(b.base.toLowerCase())) {
                this._orderQueue.push(b);
            }
        }
        this.setState(this._orderQueue.length > 0 ? STATE.PLACE_ORDERS : STATE.WAIT_CYCLE);
        this._nextCheckAt = Date.now() + this.checkIntervalSec * 1000;
    }

    _queueMissingCleanupOrders() {
        // Compute exact missing Lvl 1 books needed to finish any partial Lvl 1..4 books in inventory into Lvl 5 (16 equiv)
        const books = scanInventoryBooks();
        const equivByBase = new Map(); // lower -> { base, equiv }
        for (let i = 0; i < books.length; i++) {
            const b = books[i];
            if (b.tier < 1 || b.tier > 4) continue;
            const weight = 1 << (b.tier - 1); // T1=1, T2=2, T3=4, T4=8
            const k = b.base.toLowerCase();
            const prev = equivByBase.get(k);
            if (prev) prev.equiv += weight;
            else equivByBase.set(k, { base: b.base, equiv: weight });
        }

        let queued = 0;
        const bzMap = CroesusPrices ? CroesusPrices._bzValues : null;
        equivByBase.forEach((entry, k) => {
            // Skip if we already have an open BUY order for this book
            if (this._activeOrderBases.has(k)) return;
            const rem = entry.equiv % 16;
            if (rem <= 0) return;
            const missing = 16 - rem;
            let unitEst = 50000;
            if (bzMap) {
                const normBase = entry.base.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
                const be = bzMap['ENCHANTMENT_' + normBase + '_1'] || bzMap['ENCHANTMENT_ULTIMATE_' + normBase + '_1'];
                if (be && be.instaSellValue > 0) unitEst = be.instaSellValue;
            }
            this._orderQueue.push({
                base: entry.base,
                orderQty: missing,
                orderSpend: missing * unitEst,
            });
            this.message('&e[Cleanup] Ordering exact &f' + missing + 'x ' + entry.base + ' I &eto finish into Lvl 5!');
            queued++;
        });
        return queued;
    }

    _handleFetchPlan(now) {
        if (this.cleanupMode) {
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        if (this._busyAsync) return;
        const stale = !CroesusPrices.isReady() || now - this._lastPriceRefreshAt > 60000;
        if (!stale) {
            this._runRustPlan();
            return;
        }
        this._busyAsync = true;
        const session = this.getSessionToken();
        CroesusPrices.updatePrices()
            .then(() => {
                if (!this.isSessionValid(session)) return;
                this._busyAsync = false;
                this._lastPriceRefreshAt = Date.now();
                this._runRustPlan();
            })
            .catch((err) => {
                if (!this.isSessionValid(session)) return;
                this._busyAsync = false;
                this.message('&ePrice refresh failed (' + err + ') — using cached Bazaar data.');
                this._runRustPlan();
            });
    }

    _handlePlaceOrders() {
        if (this._busyAsync || BazaarSession.isActive()) return;
        if (this._orderQueue.length === 0) {
            this._nextCheckAt = Date.now() + this.checkIntervalSec * 1000;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        const next = this._orderQueue.shift();
        const queryName = next.base + ' I';
        this._busyAsync = true;
        const session = this.getSessionToken();
        this.message('&bPlacing Buy Order: &f' + next.orderQty + 'x ' + queryName + ' &7(est. $' + formatShortNum(next.orderSpend) + ')');
        BazaarSession.createBuyOrder(queryName, next.orderQty, Math.max(5000, next.orderSpend * 1.18), {
            ownerId: this.name,
            stepDelayTicks: this.stepDelayTicks,
        })
            .then(() => {
                if (!this.isSessionValid(session)) return;
                this._busyAsync = false;
                this._ordersPlaced++;
                this._activeOrderBases.add(next.base.toLowerCase());
                this._pauseTicks = humanTicks(12);
            })
            .catch((err) => {
                if (!this.isSessionValid(session)) return;
                this._busyAsync = false;
                this.message('&eSkipped ' + queryName + ': &7' + String(err && err.message ? err.message : err));
                this._pauseTicks = humanTicks(12);
            });
    }

    _handleClaimOrders(now) {
        if (this._claimStep === 0) {
            this._claimStartedAt = now;
            this._claimStep = 1;
            sendServerCommand('bz');
            this._pauseTicks = humanTicks(12);
            return;
        }
        if (now - this._claimStartedAt > 12000) {
            if (Client.isInGui()) closeCurrentContainer();
            this._claimStep = 0;
            this._nextCheckAt = now + this.checkIntervalSec * 1000;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        const snap = getContainerSnapshot();
        if (!snap) return;

        if (this._claimStep === 1) {
            // Find "Manage Orders" button in main Bazaar GUI
            const limit = Math.min(snap.containerSlotCount || 54, snap.size);
            for (let i = 0; i < limit; i++) {
                const it = snap.items[i];
                if (!it) continue;
                if (getItemDisplayName(it).toLowerCase().includes('manage orders')) {
                    this._clickSlotSafe(i);
                    this._claimStep = 2;
                    this._pauseTicks = humanTicks(10);
                    return;
                }
            }
            return;
        }

        if (this._claimStep === 2) {
            if (!snap.title.toLowerCase().includes('order')) return;
            const freeSlots = countFreeMainInvSlots();
            const limit = Math.min(snap.containerSlotCount || 54, snap.size);
            let skippedBuyDueToFull = false;

            // Parse ALL open orders in Manage Orders (including from previous runs)
            const liveBases = new Set();
            const parsedOrders = [];
            for (let i = 0; i < limit; i++) {
                const parsed = parseManageOrderItem(snap.items[i], i);
                if (!parsed) continue;
                liveBases.add(parsed.base.toLowerCase());
                parsedOrders.push(parsed);
            }
            this._activeOrderBases = liveBases;

            // 1. Claim any filled / partially-filled orders first (always claim SELL coins; respect freeSlots for BUY)
            for (let i = 0; i < parsedOrders.length; i++) {
                const ord = parsedOrders[i];
                if (!ord.claimable) continue;
                if (ord.side === 'BUY' && freeSlots <= 2) {
                    skippedBuyDueToFull = true;
                    continue;
                }
                this._clickSlotSafe(ord.slot, false);
                this._pauseTicks = Math.max(8, this.stepDelayTicks + 6);
                return;
            }

            // 2. Conjoin duplicate BUY orders for the same book into ONE single combined order!
            if (this.conjoinDuplicateOrders) {
                const buyGroups = new Map();
                for (let i = 0; i < parsedOrders.length; i++) {
                    const ord = parsedOrders[i];
                    if (ord.side !== 'BUY' || ord.remainingQty <= 0) continue;
                    const k = ord.itemName.toLowerCase();
                    let grp = buyGroups.get(k);
                    if (!grp) {
                        grp = [];
                        buyGroups.set(k, grp);
                    }
                    grp.push(ord);
                }
                let dupTarget = null;
                buyGroups.forEach((grp, k) => {
                    if (dupTarget) return;
                    // Cancel if >= 2 duplicates exist, OR if we already started conjoining this book and 1 more remains!
                    if (grp.length >= 2 || (this._conjoinAccumulator.has(k) && grp.length >= 1)) {
                        dupTarget = grp[0];
                    }
                });
                if (dupTarget) {
                    this.message(
                        '&bConjoining duplicate order: &f' +
                            dupTarget.itemName +
                            ' &7(' +
                            dupTarget.remainingQty +
                            ' left) -> cancelling to merge...'
                    );
                    this._cancelTarget = { order: dupTarget, reason: 'conjoin' };
                    this._cancelStep = 0;
                    this._cancelStartedAt = now;
                    this.setState(STATE.CANCEL_ORDER);
                    return;
                }
                // All duplicates for accumulated book(s) are now cancelled -> queue ONE single conjoined order!
                if (this._conjoinAccumulator.size > 0) {
                    this._conjoinAccumulator.forEach((acc) => {
                        if (acc.qty > 0) {
                            this.message('&aPlacing single conjoined Buy Order: &f' + acc.qty + 'x ' + acc.itemName);
                            this._orderQueue.unshift({
                                base: acc.base,
                                orderQty: acc.qty,
                                orderSpend: acc.qty * Math.max(100, acc.estUnit),
                            });
                        }
                    });
                    this._conjoinAccumulator.clear();
                    closeCurrentContainer();
                    this._claimStep = 0;
                    this._pauseTicks = humanTicks(8);
                    this.setState(STATE.PLACE_ORDERS);
                    return;
                }
            }

            // 3. Relist undercut BUY / SELL orders with the exact remaining unfilled quantity left!
            if (this.autoRelistUndercut) {
                for (let i = 0; i < parsedOrders.length; i++) {
                    const ord = parsedOrders[i];
                    if (!ord.isUndercut || ord.remainingQty <= 0) continue;
                    if (ord.side === 'SELL' && freeSlots <= 1) continue;
                    const lastAt = this._lastRelistAt.get(ord.key) || 0;
                    if (now - lastAt < 35000) continue;
                    this._lastRelistAt.set(ord.key, now);
                    this.message(
                        '&eUndercut ' +
                            ord.side +
                            ' order: &f' +
                            ord.itemName +
                            ' &7(' +
                            ord.remainingQty +
                            ' left) — cancelling & relisting...'
                    );
                    this._cancelTarget = { order: ord, reason: 'relist' };
                    this._cancelStep = 0;
                    this._cancelStartedAt = now;
                    this.setState(STATE.CANCEL_ORDER);
                    return;
                }
            }

            // Nothing left to claim/conjoin/relist -> close Bazaar
            closeCurrentContainer();
            this._claimStep = 0;
            this._pauseTicks = humanTicks(8);

            const wasStartup = this._startupSync;
            this._startupSync = false;

            const books = scanInventoryBooks();
            if (findCombinablePairInBooks(books)) {
                if (skippedBuyDueToFull) {
                    this.message('&eInventory full — combining claimed books in /av before claiming the rest...');
                }
                this._anvilStep = 0;
                this.setState(STATE.COMBINE_ANVIL);
                return;
            }
            if (skippedBuyDueToFull && this.useIslandChests && isOnPrivateIsland()) {
                const chests = findNearbyChests(4);
                if (chests.length > 0) {
                    this.message('&eInventory full of unpaired books — stashing extras in nearby island chest...');
                    this._chestStep = 0;
                    this._chestTarget = chests[this._chestIndex % chests.length];
                    this.setState(STATE.STASH_CHEST);
                    return;
                }
            }
            if (findLvl5Book(books)) {
                this.setState(STATE.SELL_LVL5);
                return;
            }
            if (wasStartup) {
                if (this._activeOrderBases.size > 0) {
                    this.message('&bFound &f' + this._activeOrderBases.size + ' &bexisting book order(s) in Manage Orders.');
                }
                if (!this.cleanupMode && this._activeOrderBases.size < this.maxBookOrders) {
                    this.setState(STATE.FETCH_PLAN);
                    return;
                }
            }
            if (this.cleanupMode) {
                const queued = this._queueMissingCleanupOrders();
                if (queued > 0) {
                    this.setState(STATE.PLACE_ORDERS);
                    return;
                }
                // Check if completely done (no open orders, no books in inventory, no stashed books)
                if (this._activeOrderBases.size === 0 && books.length === 0 && this._stashedBookCount <= 0) {
                    this.message('&a[Cleanup Mode] All books crafted, listed, and claimed — stopping cleanly!');
                    showNotification('Book Cleanup Done', 'All existing books turned into Sell Offers & claimed!', 'SUCCESS', 5000);
                    this.toggle(false);
                    return;
                }
            }
            this._nextCheckAt = now + this.checkIntervalSec * 1000;
            this.setState(STATE.WAIT_CYCLE);
        }
    }

    _handleCancelOrder(now) {
        if (!this._cancelTarget || now - this._cancelStartedAt > 10000) {
            if (Client.isInGui()) closeCurrentContainer();
            this._cancelTarget = null;
            this._cancelStep = 0;
            this._claimStep = 0;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        const snap = getContainerSnapshot();
        if (!snap) return;
        const limit = Math.min(snap.containerSlotCount || 54, snap.size);
        const target = this._cancelTarget;
        const ord = target.order;

        if (this._cancelStep === 0) {
            // Click the order inside Manage Orders to open its Order Options screen (or claim if partially filled)
            this._clickSlotSafe(ord.slot, false);
            this._cancelStep = 1;
            this._pauseTicks = Math.max(7, this.stepDelayTicks + 4);
            return;
        }

        if (this._cancelStep === 1) {
            // Find and click "Cancel Order" inside Order Options
            for (let i = 0; i < limit; i++) {
                const it = snap.items[i];
                if (!it) continue;
                const dName = getItemDisplayName(it).toLowerCase();
                if (dName.includes('cancel order') || dName.includes('cancel offer')) {
                    this._clickSlotSafe(i, false);
                    this._cancelStep = 2;
                    this._pauseTicks = Math.max(8, this.stepDelayTicks + 5);
                    return;
                }
            }
            return;
        }

        if (this._cancelStep === 2) {
            // Order cancelled! Record remaining quantity for conjoin or relist
            if (target.reason === 'conjoin' && ord.side === 'BUY') {
                const k = ord.itemName.toLowerCase();
                const prev = this._conjoinAccumulator.get(k);
                if (prev) {
                    prev.qty += ord.remainingQty;
                } else {
                    this._conjoinAccumulator.set(k, {
                        base: ord.base,
                        itemName: ord.itemName,
                        qty: ord.remainingQty,
                        estUnit: ord.unitPrice > 0 ? ord.unitPrice : 50000,
                    });
                }
                this._cancelTarget = null;
                this._cancelStep = 0;
                // Re-scan Manage Orders to cancel the remaining duplicate(s) and then place the single conjoined order!
                this._claimStep = 0;
                if (Client.isInGui()) closeCurrentContainer();
                this._pauseTicks = humanTicks(8);
                this.setState(STATE.CLAIM_ORDERS);
                return;
            }

            if (target.reason === 'relist') {
                if (Client.isInGui()) closeCurrentContainer();
                this._cancelTarget = null;
                this._cancelStep = 0;
                this._claimStep = 0;
                this._pauseTicks = humanTicks(10);
                if (ord.side === 'BUY' && ord.remainingQty > 0) {
                    this._orderQueue.unshift({
                        base: ord.base,
                        orderQty: ord.remainingQty,
                        orderSpend: ord.remainingQty * Math.max(100, ord.unitPrice > 0 ? ord.unitPrice * 1.15 : 50000),
                    });
                    this.setState(STATE.PLACE_ORDERS);
                } else if (ord.side === 'SELL') {
                    // Cancelled Sell Offer returned the Level 5 book to inventory -> relist immediately!
                    this.setState(STATE.SELL_LVL5);
                } else {
                    this.setState(STATE.WAIT_CYCLE);
                }
            }
        }
    }

    _handleCombineAnvil(now) {
        if (this._anvilWaitTicks > 0) {
            this._anvilWaitTicks--;
            return;
        }
        if (this._anvilStep === 0) {
            this._anvilStartedAt = now;
            this._anvilStep = 1;
            sendServerCommand('av');
            this._anvilWaitTicks = 12;
            return;
        }
        if (now - this._anvilStartedAt > 15000) {
            if (Client.isInGui()) closeCurrentContainer();
            this._anvilStep = 0;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }

        const snap = getContainerSnapshot();
        if (!snap || !snap.title.toLowerCase().includes('anvil')) return;

        // Player inventory starts at snap.containerSlotCount (usually 54 in SkyBlock custom Anvil)
        const invStart = snap.containerSlotCount || 54;
        const books = [];
        for (let slot = invStart; slot < snap.size; slot++) {
            const info = parseEnchantedBookInfo(snap.items[slot]);
            if (info) {
                books.push({ containerSlot: slot, base: info.base, tier: info.tier, fullName: info.fullName });
            }
        }

        if (this._anvilStep === 1) {
            const pair = findCombinablePairInBooks(books);
            if (!pair) {
                closeCurrentContainer();
                this._anvilStep = 0;
                this._pauseTicks = humanTicks(10);
                if (this._startupSync) {
                    this.setState(STATE.CLAIM_ORDERS);
                } else {
                    this.setState(STATE.WAIT_CYCLE);
                }
                return;
            }
            // Shift-click first book straight into Anvil Left Slot (29)
            this._clickSlotSafe(pair[0].containerSlot, true);
            this._anvilStep = 2;
            this._anvilWaitTicks = this.stepDelayTicks;
            return;
        }

        if (this._anvilStep === 2) {
            const leftInfo = parseEnchantedBookInfo(snap.items[ANVIL_LEFT_SLOT]);
            if (!leftInfo) {
                this._anvilStep = 1;
                return;
            }
            // Find matching second book for the exact book sitting in Anvil Left Slot!
            let matchSlot = -1;
            for (let i = 0; i < books.length; i++) {
                const b = books[i];
                if (b.tier === leftInfo.tier && b.base.toLowerCase() === leftInfo.base.toLowerCase()) {
                    matchSlot = b.containerSlot;
                    break;
                }
            }
            if (matchSlot < 0) {
                // Return stray book from left slot and restart
                this._clickSlotSafe(ANVIL_LEFT_SLOT, true);
                this._anvilStep = 1;
                this._anvilWaitTicks = this.stepDelayTicks;
                return;
            }
            // Shift-click matching second book straight into Anvil Right Slot (33)
            this._clickSlotSafe(matchSlot, true);
            this._anvilStep = 3;
            this._anvilWaitTicks = this.stepDelayTicks;
            return;
        }

        if (this._anvilStep === 3) {
            // Verify both input slots are populated before clicking Combine (22)
            if (!parseEnchantedBookInfo(snap.items[ANVIL_LEFT_SLOT]) || !parseEnchantedBookInfo(snap.items[ANVIL_RIGHT_SLOT])) {
                this._anvilStep = 1;
                return;
            }
            this._clickSlotSafe(ANVIL_COMBINE_SLOT, false);
            this._anvilStep = 4;
            this._anvilWaitTicks = this.stepDelayTicks + 3;
            return;
        }

        if (this._anvilStep === 4) {
            // Shift-click combined book from output slot (13) straight back into inventory
            const outItem = snap.items[ANVIL_OUTPUT_SLOT];
            const outInfo = parseEnchantedBookInfo(outItem);
            this._clickSlotSafe(ANVIL_OUTPUT_SLOT, true);
            if (outInfo && outInfo.tier === 5) {
                this._lvl5Crafted++;
                showNotification('Lvl 5 Book Crafted', outInfo.fullName + ' ready to sell!', 'SUCCESS', 3000);
            }
            this._anvilStep = 1;
            this._anvilStartedAt = now;
            this._anvilWaitTicks = this.stepDelayTicks + 2;
        }
    }

    _handleSellLvl5() {
        if (this._busyAsync || BazaarSession.isActive()) return;
        const books = scanInventoryBooks();
        const lvl5 = findLvl5Book(books);
        if (!lvl5) {
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        this._busyAsync = true;
        const session = this.getSessionToken();
        this.message('&aListing Sell Offer: &f' + lvl5.fullName + ' &7(Best Offer -0.1)');
        BazaarSession.createSellOffer(lvl5.fullName, 0, {
            ownerId: this.name,
            stepDelayTicks: this.stepDelayTicks,
        })
            .then(() => {
                if (!this.isSessionValid(session)) return;
                this._busyAsync = false;
                this._lvl5Sold++;
                this._activeOrderBases.delete(lvl5.base.toLowerCase());
                // Estimate gross Sell Offer value to track against Hypixel's 500M daily Bazaar sell limit
                let estSell = 0;
                const bzMap = CroesusPrices ? CroesusPrices._bzValues : null;
                if (bzMap) {
                    const normBase = lvl5.base.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
                    const be = bzMap['ENCHANTMENT_' + normBase + '_5'] || bzMap['ENCHANTMENT_ULTIMATE_' + normBase + '_5'];
                    if (be && be.sellOrderValue > 0) estSell = be.sellOrderValue;
                }
                if (estSell <= 0 && this._plan && Array.isArray(this._plan.books)) {
                    for (let bi = 0; bi < this._plan.books.length; bi++) {
                        if (String(this._plan.books[bi].base || '').toLowerCase() === lvl5.base.toLowerCase()) {
                            estSell = Number(this._plan.books[bi].lvl5Sell || 0);
                            break;
                        }
                    }
                }
                if (estSell > 0) this._recordDailySellVolume(estSell);
                this._pauseTicks = humanTicks(12);
            })
            .catch((err) => {
                if (!this.isSessionValid(session)) return;
                this._busyAsync = false;
                this.message('&eSell Offer failed for ' + lvl5.fullName + ': &7' + String(err && err.message ? err.message : err));
                this._pauseTicks = humanTicks(20);
                this.setState(STATE.WAIT_CYCLE);
            });
    }

    _handleChestStorage(now, mode) {
        // mode: 'STASH' (inv -> chest) | 'PULL' (chest -> inv for combinable matches)
        if (this._chestStep === 0) {
            if (!this._chestTarget) {
                const chests = findNearbyChests(4);
                if (chests.length === 0) {
                    this.setState(STATE.WAIT_CYCLE);
                    return;
                }
                this._chestTarget = chests[this._chestIndex % chests.length];
            }
            this._chestStartedAt = now;
            this._chestStep = 1;
            const rotTok = this._leases.rotation || this.acquireRotation(50);
            const movTok = this._leases.movement || this.acquireMovement(50);
            if (!rotTok || !movTok) return;
            const t = this._chestTarget;
            const session = this.getSessionToken();
            // returns a boolean, not a promise; the chest timeout below covers a turn that never finishes
            const turning = RotationController.lookAtVector(rotTok, { x: t.x + 0.5, y: t.y + 0.48, z: t.z + 0.5 }, {
                precision: 2.5,
                onComplete: () => {
                    if (!this.isSessionValid(session)) return;
                    MovementController.rightClick(movTok);
                    this._chestStep = 2;
                    this._pauseTicks = humanTicks(8);
                },
            });
            if (!turning) {
                this.releaseRotation();
                this.releaseMovement();
                this._chestStep = 0;
                this.setState(STATE.WAIT_CYCLE);
            }
            return;
        }

        if (now - this._chestStartedAt > 12000) {
            if (Client.isInGui()) closeCurrentContainer();
            this.releaseRotation();
            this.releaseMovement();
            this._chestStep = 0;
            this.setState(STATE.WAIT_CYCLE);
            return;
        }

        if (this._chestStep === 1) return;

        const snap = getContainerSnapshot();
        if (!snap || snap.containerSlotCount <= 0) return;

        const chestSlots = snap.containerSlotCount;
        if (mode === 'STASH') {
            // Stop stashing once we have >= 12 free inventory slots
            if (countFreeMainInvSlots() >= 12) {
                closeCurrentContainer();
                this.releaseRotation();
                this.releaseMovement();
                this._chestStep = 0;
                this._pauseTicks = humanTicks(8);
                this.setState(STATE.WAIT_CYCLE);
                return;
            }
            // Check if this chest has any empty slot left; if full, rotate to next nearby chest
            let chestHasSpace = false;
            for (let i = 0; i < chestSlots; i++) {
                if (!snap.items[i] || !getItemDisplayName(snap.items[i])) {
                    chestHasSpace = true;
                    break;
                }
            }
            if (!chestHasSpace) {
                closeCurrentContainer();
                this.releaseRotation();
                this.releaseMovement();
                this._chestIndex++;
                this._chestTarget = null;
                this._chestStep = 0;
                this._pauseTicks = humanTicks(8);
                this.setState(STATE.WAIT_CYCLE);
                return;
            }
            // Shift-click a single Lvl 1..4 book from player inventory into chest
            for (let s = chestSlots; s < snap.size; s++) {
                const info = parseEnchantedBookInfo(snap.items[s]);
                if (info && info.tier >= 1 && info.tier <= 4) {
                    this._clickSlotSafe(s, true);
                    this._stashedBookCount++;
                    this._pauseTicks = this.stepDelayTicks;
                    return;
                }
            }
            closeCurrentContainer();
            this.releaseRotation();
            this.releaseMovement();
            this._chestStep = 0;
            this._pauseTicks = humanTicks(8);
            this.setState(STATE.WAIT_CYCLE);
            return;
        }

        // PULL mode: withdraw any book from chest that matches a book in inventory OR has a pair in the chest
        if (countFreeMainInvSlots() <= 2) {
            closeCurrentContainer();
            this.releaseRotation();
            this.releaseMovement();
            this._chestStep = 0;
            this._pauseTicks = humanTicks(8);
            this.setState(STATE.WAIT_CYCLE);
            return;
        }
        const invKeys = new Set();
        for (let s = chestSlots; s < snap.size; s++) {
            const info = parseEnchantedBookInfo(snap.items[s]);
            if (info && info.tier >= 1 && info.tier <= 4) {
                invKeys.add(info.base.toLowerCase() + '|' + info.tier);
            }
        }
        const chestCounts = new Map();
        const chestBooks = [];
        for (let i = 0; i < chestSlots; i++) {
            const info = parseEnchantedBookInfo(snap.items[i]);
            if (info && info.tier >= 1 && info.tier <= 4) {
                const k = info.base.toLowerCase() + '|' + info.tier;
                chestCounts.set(k, (chestCounts.get(k) || 0) + 1);
                chestBooks.push({ slot: i, key: k });
            }
        }
        for (let i = 0; i < chestBooks.length; i++) {
            const cb = chestBooks[i];
            if (invKeys.has(cb.key) || (chestCounts.get(cb.key) || 0) >= 2) {
                this._clickSlotSafe(cb.slot, true);
                this._stashedBookCount = Math.max(0, this._stashedBookCount - 1);
                this._pauseTicks = this.stepDelayTicks;
                return;
            }
        }
        if (chestBooks.length === 0) this._stashedBookCount = 0;
        closeCurrentContainer();
        this.releaseRotation();
        this.releaseMovement();
        this._chestStep = 0;
        this._pauseTicks = humanTicks(8);
        this.setState(STATE.WAIT_CYCLE);
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            return;
        }
        const now = Date.now();

        if (this.state === STATE.WARPING_ISLAND) {
            if (isOnPrivateIsland()) {
                this.message('&aArrived on Private Island!');
                this._beginPostIslandStartup();
                return;
            }
            if (now - this._warpIslandAt > 7500) {
                this._warpIslandAt = now;
                sendServerCommand('is');
                this._pauseTicks = humanTicks(30);
            }
            return;
        }

        // Guard: if kicked/warped off Private Island while idle, warp back to /is
        if (this.warpToIsland && this.state === STATE.WAIT_CYCLE && !isOnPrivateIsland()) {
            this._warpIslandAt = now;
            this.setState(STATE.WARPING_ISLAND);
            this.message('&eNot on Private Island — warping back to /is...');
            sendServerCommand('is');
            this._pauseTicks = humanTicks(30);
            return;
        }

        if (this.state === STATE.STASH_CHEST) {
            this._handleChestStorage(now, 'STASH');
            return;
        }
        if (this.state === STATE.PULL_CHEST) {
            this._handleChestStorage(now, 'PULL');
            return;
        }

        if (this.state === STATE.FETCH_PLAN) {
            this._handleFetchPlan(now);
            return;
        }
        if (this.state === STATE.PLACE_ORDERS) {
            this._handlePlaceOrders();
            return;
        }
        if (this.state === STATE.CLAIM_ORDERS) {
            this._handleClaimOrders(now);
            return;
        }
        if (this.state === STATE.CANCEL_ORDER) {
            this._handleCancelOrder(now);
            return;
        }
        if (this.state === STATE.COMBINE_ANVIL) {
            this._handleCombineAnvil(now);
            return;
        }
        if (this.state === STATE.SELL_LVL5) {
            this._handleSellLvl5();
            return;
        }

        // WAIT_CYCLE: prioritize combining books -> selling crafted Lvl 5s -> claiming filled orders -> replanning
        if (this.state === STATE.WAIT_CYCLE) {
            if (this._busyAsync || BazaarSession.isActive() || Client.isInGui()) return;

            const books = scanInventoryBooks();
            if (findCombinablePairInBooks(books)) {
                this._anvilStep = 0;
                this.setState(STATE.COMBINE_ANVIL);
                return;
            }
            if (findLvl5Book(books)) {
                this.setState(STATE.SELL_LVL5);
                return;
            }
            if (this.useIslandChests && isOnPrivateIsland() && this._stashedBookCount > 0 && countFreeMainInvSlots() >= 6) {
                const chests = findNearbyChests(4);
                if (chests.length > 0) {
                    this._chestStep = 0;
                    this._chestTarget = chests[this._chestIndex % chests.length];
                    this.setState(STATE.PULL_CHEST);
                    return;
                }
            }
            if (now >= this._nextCheckAt) {
                // In Cleanup Mode, NEVER start new books — only claim/conjoin/relist & order missing pieces for existing books!
                if (!this.cleanupMode && this._activeOrderBases.size < this.maxBookOrders && now - this._lastPriceRefreshAt > 90000) {
                    this.setState(STATE.FETCH_PLAN);
                } else {
                    this._claimStep = 0;
                    this.setState(STATE.CLAIM_ORDERS);
                }
            }
        }
    }

    getHudMetrics() {
        const rows = [];
        if (this.cleanupMode) {
            rows.push({
                label: 'Mode',
                value: 'CLEANUP (' + this._activeOrderBases.size + ' active)',
            });
        } else if (this._plan) {
            rows.push({
                label: 'Book Plan',
                value: this._plan.books.length + ' books · $' + formatShortNum(this._plan.totalEstProfitHr) + '/hr',
            });
        }
        rows.push({
            label: 'Lvl 5 Crafted',
            value: this._lvl5Crafted + ' crafted · ' + this._lvl5Sold + ' listed',
        });
        this._syncDailySellDay();
        rows.push({
            label: 'BZ Daily Cap',
            value: '$' + formatShortNum(this._dailySellUsed) + ' / $' + this.dailySellCapM + 'M',
        });
        return rows;
    }
}

export const BookFlipMacro = new BookFlipMacroModule();
