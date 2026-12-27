// Canorus AutoCroesusPrices: Native Java HTTP price fetcher (Hypixel Bazaar v2, SkyBlock Items v2,
// and dynamic Lowest BIN generated directly from official Hypixel Auctions v2 — zero Moulberry dependency).

import {
    Executors,
    JavaBufferedReader,
    JavaFile,
    JavaGZIPInputStream,
    JavaInputStreamReader,
    JavaStandardCharsets,
    JavaURL,
    extractSkyblockIdFromItemBytes,
    getItemDisplayName,
    getItemLore,
    stripFormatting
} from '../core/Compat';
import { V6Promise, executeAsync, scheduleMain } from '../core/Concurrency';
import { v6Log } from '../core/Lifecycle';

const CACHE_DIR = 'CanorusConfig';
const BZ_CACHE_FILE = 'croesus_bz.json';
const ITEMS_CACHE_FILE = 'croesus_items.json';
const BIN_CACHE_FILE = 'croesus_bin.json';
const LOWESTBIN_EXPORT_FILE = 'lowestbin.json';
const LISTS_FILE = 'croesus_lists.json';

const PET_TIER_INDEX = {
    COMMON: 0,
    UNCOMMON: 1,
    RARE: 2,
    EPIC: 3,
    LEGENDARY: 4,
    MYTHIC: 5,
};

const DEFAULT_ALWAYS_BUY = [
    'NECRON_HANDLE',
    'DARK_CLAYMORE',
    'FIRST_MASTER_STAR',
    'SECOND_MASTER_STAR',
    'THIRD_MASTER_STAR',
    'FOURTH_MASTER_STAR',
    'FIFTH_MASTER_STAR',
    'SHADOW_FURY',
    'SHADOW_WARP_SCROLL',
    'IMPLOSION_SCROLL',
    'WITHER_SHIELD_SCROLL',
    'DYE_LIVID',
    'DYE_NECRON',
    'GIANT_SWORD',
];

const DEFAULT_WORTHLESS = [
    'DUNGEON_DISC_5',
    'DUNGEON_DISC_4',
    'DUNGEON_DISC_3',
    'DUNGEON_DISC_2',
    'DUNGEON_DISC_1',
    'MAXOR_THE_FISH',
    'STORM_THE_FISH',
    'GOLDOR_THE_FISH',
    'ENCHANTMENT_ULTIMATE_NO_PAIN_NO_GAIN_1',
    'ENCHANTMENT_ULTIMATE_NO_PAIN_NO_GAIN_2',
    'ENCHANTMENT_ULTIMATE_NO_PAIN_NO_GAIN_3',
    'ENCHANTMENT_ULTIMATE_NO_PAIN_NO_GAIN_4',
    'ENCHANTMENT_ULTIMATE_NO_PAIN_NO_GAIN_5',
    'ENCHANTMENT_ULTIMATE_COMBO_1',
    'ENCHANTMENT_ULTIMATE_COMBO_2',
    'ENCHANTMENT_ULTIMATE_COMBO_3',
    'ENCHANTMENT_ULTIMATE_COMBO_4',
    'ENCHANTMENT_ULTIMATE_COMBO_5',
    'ENCHANTMENT_ULTIMATE_BANK_1',
    'ENCHANTMENT_ULTIMATE_BANK_2',
    'ENCHANTMENT_ULTIMATE_BANK_3',
    'ENCHANTMENT_ULTIMATE_BANK_4',
    'ENCHANTMENT_ULTIMATE_BANK_5',
    'ENCHANTMENT_ULTIMATE_JERRY_1',
    'ENCHANTMENT_ULTIMATE_JERRY_2',
    'ENCHANTMENT_ULTIMATE_JERRY_3',
    'ENCHANTMENT_ULTIMATE_JERRY_4',
    'ENCHANTMENT_ULTIMATE_JERRY_5',
    'ENCHANTMENT_FEATHER_FALLING_6',
    'ENCHANTMENT_FEATHER_FALLING_7',
    'ENCHANTMENT_FEATHER_FALLING_8',
    'ENCHANTMENT_FEATHER_FALLING_9',
    'ENCHANTMENT_FEATHER_FALLING_10',
    'ENCHANTMENT_INFINITE_QUIVER_6',
    'ENCHANTMENT_INFINITE_QUIVER_7',
    'ENCHANTMENT_INFINITE_QUIVER_8',
    'ENCHANTMENT_INFINITE_QUIVER_9',
    'ENCHANTMENT_INFINITE_QUIVER_10',
];

const ITEM_REPLACEMENTS = {
    'Shiny Wither Boots': 'WITHER_BOOTS',
    'Shiny Wither Leggings': 'WITHER_LEGGINGS',
    'Shiny Wither Chestplate': 'WITHER_CHESTPLATE',
    'Shiny Wither Helmet': 'WITHER_HELMET',
    "Shiny Necron's Handle": 'NECRON_HANDLE',
    'Wither Shard': 'SHARD_WITHER',
    'Thorn Shard': 'SHARD_THORN',
    'Apex Dragon Shard': 'SHARD_APEX_DRAGON',
    'Power Dragon Shard': 'SHARD_POWER_DRAGON',
    'Scarf Shard': 'SHARD_SCARF',
    'Necron Dye': 'DYE_NECRON',
    'Livid Dye': 'DYE_LIVID',
};

const ULTIMATE_ENCHANTS = new Set([
    'BANK',
    'BOBBIN_TIME',
    'CHIMERA',
    'COMBO',
    'DUPLEX',
    'FATAL_TEMPO',
    'FLASH',
    'HABANERO_TACTICS',
    'INFERNO',
    'LAST_STAND',
    'LEGION',
    'NO_PAIN_NO_GAIN',
    'ONE_FOR_ALL',
    'REFRIGERATE',
    'REND',
    'SOUL_EATER',
    'SWARM',
    'THE_ONE',
    'ULTIMATE_JERRY',
    'ULTIMATE_WISE',
    'WISDOM',
]);

const NUMERAL_VALUES = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

export function decodeNumeral(numeral) {
    const str = String(numeral || '').trim().toUpperCase();
    if (!/^[IVXLCDM]+$/.test(str)) return null;
    let sum = 0;
    for (let i = 0; i < str.length; i++) {
        const curr = NUMERAL_VALUES[str.charAt(i)];
        const next = i < str.length - 1 ? NUMERAL_VALUES[str.charAt(i + 1)] : 0;
        if (curr < next) {
            sum += next - curr;
            i++;
            continue;
        }
        sum += curr;
    }
    return sum;
}

export function formatCoins(num) {
    const n = Number(num);
    if (!Number.isFinite(n)) return '0';
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + (abs / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1) + 'k';
    return sign + Math.round(abs).toString();
}

function ensureCacheDir() {
    try {
        const dir = new JavaFile('./config/ChatTriggers/modules', CACHE_DIR);
        if (!dir.exists()) dir.mkdirs();
    } catch (error) {}
}

function readJsonCache(fileName) {
    try {
        if (!FileLib.exists(CACHE_DIR, fileName)) return null;
        const raw = FileLib.read(CACHE_DIR, fileName);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch (error) {
        return null;
    }
}

function writeJsonCache(fileName, obj) {
    try {
        ensureCacheDir();
        FileLib.write(CACHE_DIR, fileName, JSON.stringify(obj), true);
    } catch (error) {}
}

function fetchJsonSync(urlStr) {
    let conn = null;
    let reader = null;
    try {
        const url = new JavaURL(urlStr);
        conn = url.openConnection();
        conn.setConnectTimeout(12000);
        conn.setReadTimeout(20000);
        conn.setRequestProperty('User-Agent', 'V6-AutoCroesus/1.0');
        conn.setRequestProperty('Accept-Encoding', 'gzip');
        const code = Number(conn.getResponseCode());
        if (code < 200 || code >= 300) {
            throw new Error('HTTP ' + code + ' from ' + urlStr);
        }
        let stream = conn.getInputStream();
        const encoding = String(conn.getContentEncoding() || '').toLowerCase();
        if (encoding.includes('gzip')) {
            stream = new JavaGZIPInputStream(stream);
        }
        reader = new JavaBufferedReader(new JavaInputStreamReader(stream, JavaStandardCharsets.UTF_8));
        const chunks = [];
        let line;
        while ((line = reader.readLine()) !== null) {
            chunks.push(String(line));
        }
        return JSON.parse(chunks.join('\n'));
    } finally {
        try {
            if (reader) reader.close();
        } catch (e1) {}
        try {
            if (conn) conn.disconnect();
        } catch (e2) {}
    }
}

function processAuctionPageIntoBinMap(auctions, targetMap) {
    if (!Array.isArray(auctions)) return;
    for (let i = 0; i < auctions.length; i++) {
        const a = auctions[i];
        if (!a || a.bin !== true) continue;
        const price = Number(a.starting_bid);
        if (!Number.isFinite(price) || price <= 0) continue;

        let id = null;
        const rawName = stripFormatting(a.item_name || '').trim();
        if (rawName.indexOf('[Lvl ') === 0) {
            const pm = rawName.match(/^\[Lvl\s+\d+\]\s+(.+)$/i);
            if (pm) {
                const petName = pm[1]
                    .replace(/[^\w\s'-]/g, '')
                    .trim()
                    .toUpperCase()
                    .replace(/\s+/g, '_');
                const tierIdx = PET_TIER_INDEX[String(a.tier || '').toUpperCase()];
                if (petName && tierIdx !== undefined) {
                    id = petName + ';' + tierIdx;
                }
            }
        } else if (a.item_bytes) {
            id = extractSkyblockIdFromItemBytes(a.item_bytes);
        }

        if (!id) continue;
        const prev = targetMap[id];
        if (prev === undefined || price < prev) {
            targetMap[id] = price;
        }
    }
}

function fetchAuctionPagePartial(pageIdx) {
    const partial = {};
    try {
        const resp = fetchJsonSync('https://api.hypixel.net/v2/skyblock/auctions?page=' + pageIdx);
        if (resp && resp.success && Array.isArray(resp.auctions)) {
            processAuctionPageIntoBinMap(resp.auctions, partial);
        }
    } catch (error) {
        v6Log('AutoCroesus', 'auction page ' + pageIdx + ' skipped: ' + error);
    }
    return partial;
}

function submitAuctionPageFuture(pool, pageIdx) {
    return pool.submit(new java.util.concurrent.Callable({
        call: function () {
            return fetchAuctionPagePartial(pageIdx);
        },
    }));
}

// Dynamically builds a Moulberry-format { "<SKYBLOCK_ID>": lowestBinPrice } map
// directly from official Hypixel SkyBlock Auctions v2 (zero third-party APIs).
function buildDynamicLowestBinSync() {
    const firstPage = fetchJsonSync('https://api.hypixel.net/v2/skyblock/auctions?page=0');
    if (!firstPage || !firstPage.success || !Array.isArray(firstPage.auctions)) {
        throw new Error('Hypixel Auctions v2 API returned failure');
    }
    const binMap = {};
    processAuctionPageIntoBinMap(firstPage.auctions, binMap);

    const totalPages = Math.min(80, Math.max(1, Math.floor(Number(firstPage.totalPages) || 1)));
    if (totalPages > 1) {
        const workers = Math.min(6, totalPages - 1);
        const pool = Executors.newFixedThreadPool(workers);
        const futures = [];
        try {
            for (let p = 1; p < totalPages; p++) {
                futures.push(submitAuctionPageFuture(pool, p));
            }
            for (let i = 0; i < futures.length; i++) {
                const partial = futures[i].get();
                if (!partial) continue;
                const keys = Object.keys(partial);
                for (let k = 0; k < keys.length; k++) {
                    const id = keys[k];
                    const price = partial[id];
                    const prev = binMap[id];
                    if (prev === undefined || price < prev) {
                        binMap[id] = price;
                    }
                }
            }
        } finally {
            try {
                pool.shutdownNow();
            } catch (e) {}
        }
    }
    return binMap;
}

class CroesusPriceServiceImpl {
    constructor() {
        this.alwaysBuy = new Set(DEFAULT_ALWAYS_BUY);
        this.worthless = new Set(DEFAULT_WORTHLESS);
        this._bzValues = {};
        this._binValues = {};
        this._nameToId = new Map();
        this._idToItem = new Map();
        this._lastUpdatedAt = 0;
        this._updating = false;

        this._loadFromDisk();
    }

    _loadFromDisk() {
        const lists = readJsonCache(LISTS_FILE);
        if (lists && Array.isArray(lists.alwaysBuy)) {
            this.alwaysBuy = new Set(lists.alwaysBuy.map((s) => String(s).trim().toUpperCase()).filter(Boolean));
        }
        if (lists && Array.isArray(lists.worthless)) {
            this.worthless = new Set(lists.worthless.map((s) => String(s).trim().toUpperCase()).filter(Boolean));
        }
        const bz = readJsonCache(BZ_CACHE_FILE);
        if (bz && typeof bz === 'object') {
            this._bzValues = bz.values || bz;
            if (Number.isFinite(bz.updatedAt)) this._lastUpdatedAt = Math.max(this._lastUpdatedAt, bz.updatedAt);
        }
        const bin = readJsonCache(BIN_CACHE_FILE);
        if (bin && typeof bin === 'object') {
            this._binValues = bin.values || bin;
        }
        const items = readJsonCache(ITEMS_CACHE_FILE);
        if (Array.isArray(items)) {
            this._indexItems(items);
        }
    }

    _saveLists() {
        writeJsonCache(LISTS_FILE, {
            alwaysBuy: Array.from(this.alwaysBuy),
            worthless: Array.from(this.worthless),
        });
    }

    _indexItems(itemsList) {
        this._nameToId.clear();
        this._idToItem.clear();
        for (let i = 0; i < itemsList.length; i++) {
            const it = itemsList[i];
            if (!it || !it.id) continue;
            const id = String(it.id);
            const name = stripFormatting(it.name || '').trim();
            this._idToItem.set(id, { id, name, tier: it.tier || 'COMMON' });
            if (name && !id.startsWith('STARRED_') && !this._nameToId.has(name.toLowerCase())) {
                this._nameToId.set(name.toLowerCase(), id);
            }
        }
    }

    isReady() {
        return Object.keys(this._bzValues).length > 0 && Object.keys(this._binValues).length > 0 && this._nameToId.size > 0;
    }

    isStale(maxAgeMs) {
        const age = Number.isFinite(maxAgeMs) ? maxAgeMs : 1800000;
        return !this.isReady() || Date.now() - this._lastUpdatedAt > age;
    }

    isUpdating() {
        return this._updating;
    }

    toggleAlwaysBuy(rawId) {
        const id = String(rawId || '').trim().toUpperCase();
        if (!id) return { ok: false };
        if (this.alwaysBuy.has(id)) {
            this.alwaysBuy.delete(id);
            this._saveLists();
            return { ok: true, added: false, id };
        }
        this.alwaysBuy.add(id);
        this._saveLists();
        return { ok: true, added: true, id };
    }

    toggleWorthless(rawId) {
        const id = String(rawId || '').trim().toUpperCase();
        if (!id) return { ok: false };
        if (this.worthless.has(id)) {
            this.worthless.delete(id);
            this._saveLists();
            return { ok: true, added: false, id };
        }
        this.worthless.add(id);
        this._saveLists();
        return { ok: true, added: true, id };
    }

    resetLists() {
        this.alwaysBuy = new Set(DEFAULT_ALWAYS_BUY);
        this.worthless = new Set(DEFAULT_WORTHLESS);
        this._saveLists();
    }

    updatePrices() {
        if (this._updating) {
            return V6Promise.reject(new Error('already_updating'));
        }
        this._updating = true;
        return new V6Promise((resolve, reject) => {
            const started = executeAsync(() => {
                try {
                    const bzResp = fetchJsonSync('https://api.hypixel.net/v2/skyblock/bazaar');
                    if (!bzResp || !bzResp.success || !bzResp.products) {
                        throw new Error('Hypixel Bazaar API returned failure');
                    }
                    const itemsResp = fetchJsonSync('https://api.hypixel.net/v2/resources/skyblock/items');
                    if (!itemsResp || !itemsResp.success || !Array.isArray(itemsResp.items)) {
                        throw new Error('Hypixel Items API returned failure');
                    }
                    const binResp = buildDynamicLowestBinSync();
                    if (!binResp || typeof binResp !== 'object' || Object.keys(binResp).length === 0) {
                        throw new Error('Dynamic Lowest BIN generation returned empty map');
                    }

                    const bzMap = {};
                    const prodKeys = Object.keys(bzResp.products);
                    for (let i = 0; i < prodKeys.length; i++) {
                        const itemId = prodKeys[i];
                        const info = bzResp.products[itemId];
                        if (!info || !info.quick_status) continue;
                        let sellOrderValue = Number(info.quick_status.buyPrice) || 0;
                        if (Array.isArray(info.buy_summary) && info.buy_summary.length > 0) {
                            const n = Math.min(5, info.buy_summary.length);
                            let sum = 0;
                            for (let j = 0; j < n; j++) sum += Number(info.buy_summary[j].pricePerUnit) || 0;
                            sellOrderValue = sum / n;
                        }
                        let instaSellValue = Number(info.quick_status.sellPrice) || 0;
                        if (Array.isArray(info.sell_summary) && info.sell_summary.length > 0) {
                            const n = Math.min(5, info.sell_summary.length);
                            let sum = 0;
                            for (let j = 0; j < n; j++) sum += Number(info.sell_summary[j].pricePerUnit) || 0;
                            instaSellValue = sum / n;
                        }
                        const qs = info.quick_status;
                        bzMap[itemId] = {
                            sellOrderValue,
                            instaSellValue,
                            buyMovingWeek: Number(qs.buyMovingWeek) || 0,
                            sellMovingWeek: Number(qs.sellMovingWeek) || 0,
                            buyVolume: Number(qs.buyVolume) || 0,
                            sellVolume: Number(qs.sellVolume) || 0,
                        };
                    }

                    const slimItems = [];
                    for (let i = 0; i < itemsResp.items.length; i++) {
                        const it = itemsResp.items[i];
                        if (it && it.id && it.name) {
                            slimItems.push({
                                id: it.id,
                                name: it.name,
                                tier: it.tier || 'COMMON',
                                npc: Number(it.npc_sell_price) || 0,
                            });
                        }
                    }

                    const now = Date.now();
                    writeJsonCache(BZ_CACHE_FILE, { updatedAt: now, values: bzMap });
                    writeJsonCache(ITEMS_CACHE_FILE, slimItems);
                    writeJsonCache(BIN_CACHE_FILE, { updatedAt: now, values: binResp });
                    writeJsonCache(LOWESTBIN_EXPORT_FILE, binResp);

                    scheduleMain(() => {
                        this._bzValues = bzMap;
                        this._binValues = binResp;
                        this._indexItems(slimItems);
                        this._lastUpdatedAt = now;
                        this._updating = false;
                        v6Log('AutoCroesus', 'prices updated bz=' + prodKeys.length + ' items=' + slimItems.length + ' bin=' + Object.keys(binResp).length);
                        resolve({ bzCount: prodKeys.length, itemCount: slimItems.length, binCount: Object.keys(binResp).length });
                    });
                } catch (error) {
                    scheduleMain(() => {
                        this._updating = false;
                        v6Log('AutoCroesus', 'price update error: ' + error);
                        reject(error);
                    });
                }
            });
            if (!started) {
                this._updating = false;
                reject(new Error('worker_pool_unavailable'));
            }
        });
    }

    getSellPrice(sbId, useSellOrder) {
        const id = String(sbId || '').trim().toUpperCase();
        if (!id) return null;
        if (this.worthless.has(id)) return 0;

        const bz = this._bzValues[id];
        if (bz) {
            return useSellOrder !== false ? Number(bz.sellOrderValue) || 0 : Number(bz.instaSellValue) || 0;
        }
        if (Object.prototype.hasOwnProperty.call(this._binValues, id)) {
            return Number(this._binValues[id]) || 0;
        }
        return null;
    }

    _parseLootLine(cleanLine, rawLine) {
        const text = String(cleanLine || '').trim();
        if (!text) return null;

        // 1. Enchanted Book (Name Tier)
        const bookMatch = text.match(/^Enchanted Book\s*\(([\w '\-]+?)\s+([IVX]+|\d+)\)$/i);
        if (bookMatch) {
            const bookName = bookMatch[1].trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
            let tier = parseInt(bookMatch[2], 10);
            if (isNaN(tier)) tier = decodeNumeral(bookMatch[2]);
            if (tier) {
                const rawStr = String(rawLine || '');
                const isUlt = ULTIMATE_ENCHANTS.has(bookName) || rawStr.includes('§d§l');
                const sbId = ('ENCHANTMENT_' + (isUlt ? 'ULTIMATE_' : '') + bookName + '_' + tier).replace('ULTIMATE_ULTIMATE_', 'ULTIMATE_');
                return { id: sbId, qty: 1, displayName: text };
            }
        }

        // 2. Dungeon Essence (e.g. "Wither Essence x32")
        const essMatch = text.match(/^(\w+)\s+Essence\s*x(\d+)$/i);
        if (essMatch) {
            const essType = essMatch[1].toUpperCase();
            const qty = parseInt(essMatch[2], 10) || 1;
            return { id: 'ESSENCE_' + essType, qty, displayName: text };
        }

        // 3. Pet (e.g. "[Lvl 1] Spirit")
        const petMatch = text.match(/^\[Lvl\s+\d+\]\s+(.+)$/i);
        if (petMatch) {
            const petName = petMatch[1].trim().toUpperCase().replace(/\s+/g, '_');
            const rawStr = String(rawLine || '');
            let tier = 3; // Default Epic
            if (rawStr.includes('§6')) tier = 4; // Legendary
            else if (rawStr.includes('§5')) tier = 3; // Epic
            else if (rawStr.includes('§9')) tier = 2; // Rare
            else if (rawStr.includes('§a')) tier = 1; // Uncommon
            else if (rawStr.includes('§f')) tier = 0; // Common
            return { id: petName + ';' + tier, qty: 1, displayName: text };
        }

        // 4. Hardcoded replacements (Shiny items, Shards, Dyes)
        if (Object.prototype.hasOwnProperty.call(ITEM_REPLACEMENTS, text)) {
            return { id: ITEM_REPLACEMENTS[text], qty: 1, displayName: text };
        }

        // 5. SkyBlock Items API exact name lookup
        const foundId = this._nameToId.get(text.toLowerCase());
        if (foundId) {
            return { id: foundId, qty: 1, displayName: text };
        }

        return null;
    }

    parseChestItem(item, slotIndex, useSellOrder) {
        if (!item) return null;
        const cleanTitle = getItemDisplayName(item).trim();
        const titleMatch = cleanTitle.match(/^(Wood|Gold|Diamond|Emerald|Obsidian|Bedrock)(?:\s+Chest)?$/i);
        if (!titleMatch) return null;

        const chestName = titleMatch[1].charAt(0).toUpperCase() + titleMatch[1].slice(1).toLowerCase();
        const cleanLore = getItemLore(item);
        if (!Array.isArray(cleanLore) || cleanLore.length < 3) return null;

        let rawLore = [];
        try {
            if (typeof item.getLore === 'function') {
                const rl = item.getLore();
                if (rl) {
                    const len = typeof rl.length === 'number' ? rl.length : typeof rl.size === 'function' ? Number(rl.size()) : 0;
                    for (let i = 0; i < len; i++) {
                        rawLore.push(String(typeof rl.length === 'number' ? rl[i] : rl.get(i)));
                    }
                }
            }
        } catch (error) {}

        // Find Contents start & Cost index robustly (26.2 lore has no §5§o prefix)
        let contentsStart = -1;
        let costIdx = -1;
        for (let i = 0; i < cleanLore.length; i++) {
            const l = String(cleanLore[i] || '').trim();
            const lower = l.toLowerCase();
            if (contentsStart < 0 && lower === 'contents') {
                contentsStart = i + 1;
            }
            if (costIdx < 0 && lower === 'cost') {
                costIdx = i;
            }
        }
        if (contentsStart < 0) contentsStart = 1;
        if (costIdx < 0 || costIdx + 1 >= cleanLore.length) {
            return { ok: false, chestName, slot: slotIndex, error: 'Could not find Cost line' };
        }

        // Parse cost
        const costLine = String(cleanLore[costIdx + 1] || '').trim();
        let cost = 0;
        if (costLine.toUpperCase() !== 'FREE') {
            const cm = costLine.match(/([\d,]+)\s*Coins/i);
            if (!cm) {
                return { ok: false, chestName, slot: slotIndex, error: 'Could not parse cost: "' + costLine + '"' };
            }
            cost = parseInt(cm[1].replace(/,/g, ''), 10) || 0;
        }

        // Parse loot lines between contentsStart and costIdx (stopping at first blank line)
        const parsedItems = [];
        let totalValue = 0;
        let hasAlwaysBuy = false;

        for (let i = contentsStart; i < costIdx; i++) {
            const line = String(cleanLore[i] || '').trim();
            if (!line) break;
            const rawLine = i < rawLore.length ? rawLore[i] : line;
            const parsed = this._parseLootLine(line, rawLine);
            if (!parsed) {
                return { ok: false, chestName, slot: slotIndex, error: 'Unknown item: "' + line + '"' };
            }
            const unitPrice = this.getSellPrice(parsed.id, useSellOrder);
            if (unitPrice === null) {
                return { ok: false, chestName, slot: slotIndex, error: 'No price for ' + parsed.id + ' ("' + line + '")' };
            }
            if (this.alwaysBuy.has(parsed.id)) hasAlwaysBuy = true;
            const lineVal = unitPrice * parsed.qty;
            totalValue += lineVal;
            parsedItems.push({
                id: parsed.id,
                qty: parsed.qty,
                unitValue: unitPrice,
                totalValue: lineVal,
                displayName: parsed.displayName,
            });
        }

        parsedItems.sort((a, b) => b.totalValue - a.totalValue);
        return {
            ok: true,
            chestName,
            slot: slotIndex,
            cost,
            value: totalValue,
            profit: totalValue - cost,
            hasAlwaysBuy,
            items: parsedItems,
        };
    }
}

export const CroesusPrices = new CroesusPriceServiceImpl();
