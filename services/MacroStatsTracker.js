// Canorus MacroStatsTracker: live session profit (realized + /hr estimate), skill XP (realized, /hr,
// XP to next level + ETA), powder/hr (Mithril/Gemstone/Glacite), and HOTM level / Time to HOTM 7.

import { ConfigStore } from '../config/ConfigStore';
import {
    ClientboundSystemChatPacket,
    getChatEventText,
    getItemDisplayName,
    getItemLore,
    getItemRegistryName,
    getSkyblockItemId,
    getSystemChatData,
    getSystemChatHoverTexts,
    isWorldReady,
    stripFormatting
} from '../core/Compat';
import { MacroCoordinator } from '../core/Lifecycle';
import { createResourceTracker } from '../core/Resources';
import { CroesusPrices } from '../modules/AutoCroesusPrices';
import { WorldInfo } from './WorldInfo';

// Official Hypixel SkyBlock HOTM XP required per tier (index = current tier -> XP needed for next tier)
const HOTM_XP_FOR_NEXT = {
    1: 3000,
    2: 9000,
    3: 25000,
    4: 60000,
    5: 100000,
    6: 150000,
    7: 210000,
    8: 290000,
    9: 400000,
};

// NPC floor / fallback prices per unit when Bazaar cache hasn't been fetched yet
const FALLBACK_UNIT_PRICES = {
    // Gemstones (NPC prices: Rough 3, Flawed 240, Fine 19,200, Flawless 1,536,000)
    ROUGH_RUBY_GEM: 3, FLAWED_RUBY_GEM: 240, FINE_RUBY_GEM: 19200, FLAWLESS_RUBY_GEM: 1536000,
    ROUGH_AMBER_GEM: 3, FLAWED_AMBER_GEM: 240, FINE_AMBER_GEM: 19200, FLAWLESS_AMBER_GEM: 1536000,
    ROUGH_SAPPHIRE_GEM: 3, FLAWED_SAPPHIRE_GEM: 240, FINE_SAPPHIRE_GEM: 19200, FLAWLESS_SAPPHIRE_GEM: 1536000,
    ROUGH_JADE_GEM: 3, FLAWED_JADE_GEM: 240, FINE_JADE_GEM: 19200, FLAWLESS_JADE_GEM: 1536000,
    ROUGH_AMETHYST_GEM: 3, FLAWED_AMETHYST_GEM: 240, FINE_AMETHYST_GEM: 19200, FLAWLESS_AMETHYST_GEM: 1536000,
    ROUGH_TOPAZ_GEM: 3, FLAWED_TOPAZ_GEM: 240, FINE_TOPAZ_GEM: 19200, FLAWLESS_TOPAZ_GEM: 1536000,
    ROUGH_JASPER_GEM: 3, FLAWED_JASPER_GEM: 240, FINE_JASPER_GEM: 19200, FLAWLESS_JASPER_GEM: 1536000,
    ROUGH_OPAL_GEM: 3, FLAWED_OPAL_GEM: 240, FINE_OPAL_GEM: 19200, FLAWLESS_OPAL_GEM: 1536000,
    ROUGH_ONYX_GEM: 3, FLAWED_ONYX_GEM: 240, FINE_ONYX_GEM: 19200, FLAWLESS_ONYX_GEM: 1536000,
    ROUGH_AQUAMARINE_GEM: 3, FLAWED_AQUAMARINE_GEM: 240, FINE_AQUAMARINE_GEM: 19200, FLAWLESS_AQUAMARINE_GEM: 1536000,
    ROUGH_CITRINE_GEM: 3, FLAWED_CITRINE_GEM: 240, FINE_CITRINE_GEM: 19200, FLAWLESS_CITRINE_GEM: 1536000,
    ROUGH_PERIDOT_GEM: 3, FLAWED_PERIDOT_GEM: 240, FINE_PERIDOT_GEM: 19200, FLAWLESS_PERIDOT_GEM: 1536000,
    // Dwarven / Glacite / Hollows materials
    MITHRIL_ORE: 8, ENCHANTED_MITHRIL: 1280, REFINED_MITHRIL: 204800,
    TITANIUM_ORE: 20, ENCHANTED_TITANIUM: 3200, REFINED_TITANIUM: 51200,
    HARD_STONE: 1, ENCHANTED_HARD_STONE: 576, CONCENTRATED_STONE: 331776,
    UMBER: 12, ENCHANTED_UMBER: 1920, REFINED_UMBER: 307200,
    TUNGSTEN: 12, ENCHANTED_TUNGSTEN: 1920, REFINED_TUNGSTEN: 307200,
    GLACITE: 12, ENCHANTED_GLACITE: 1920,
    SLUDGE_JUICE: 1800,
    GOBLIN_EGG: 2500, GOBLIN_EGG_BLUE: 180000, GOBLIN_EGG_GREEN: 4000, GOBLIN_EGG_RED: 12000, GOBLIN_EGG_YELLOW: 6000,
    PREHISTORIC_EGG: 200000,
    WISHING_COMPASS: 1500,
    ASCENSION_ROPE: 4000,
    JUNGLE_HEART: 120000,
    OIL_BARREL: 60000,
    TREASURITE: 12000,
    CONTROL_SWITCH: 150000, ELECTRON_TRANSMITTER: 150000, FTX_3070: 150000,
    ROBOTRON_REFLECTOR: 150000, SUPERLITE_MOTOR: 150000, SYNTHETIC_HEART: 150000,
};

const GEM_TIERS = ['ROUGH', 'FLAWED', 'FINE', 'FLAWLESS', 'PERFECT'];
const GEM_TYPES = [
    'RUBY', 'AMBER', 'SAPPHIRE', 'JADE', 'AMETHYST', 'TOPAZ',
    'JASPER', 'OPAL', 'ONYX', 'AQUAMARINE', 'CITRINE', 'PERIDOT',
];

function parseCompactNumber(str) {
    const clean = String(str || '').replace(/,/g, '').trim();
    const m = clean.match(/^([+-]?\d+(?:\.\d+)?)([kmb])?$/i);
    if (!m) return NaN;
    let val = Number(m[1]);
    const suf = (m[2] || '').toLowerCase();
    if (suf === 'k') val *= 1e3;
    else if (suf === 'm') val *= 1e6;
    else if (suf === 'b') val *= 1e9;
    return Number.isFinite(val) ? val : NaN;
}

export function formatShortNum(n) {
    const val = Number(n);
    if (!Number.isFinite(val)) return '0';
    const abs = Math.abs(val);
    const sign = val < 0 ? '-' : '';
    if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + (abs / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1) + 'k';
    return sign + Math.round(abs).toString();
}

export function formatEta(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    if (!Number.isFinite(s) || s <= 0) return '<1m';
    if (s > 999 * 3600) return '>999h';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const remS = s % 60;
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + (remS < 10 ? '0' : '') + remS + 's';
    return remS + 's';
}

const SACK_NAME_TO_ID = {
    'mithril': 'MITHRIL_ORE',
    'enchanted mithril': 'ENCHANTED_MITHRIL',
    'refined mithril': 'REFINED_MITHRIL',
    'titanium': 'TITANIUM_ORE',
    'enchanted titanium': 'ENCHANTED_TITANIUM',
    'refined titanium': 'REFINED_TITANIUM',
    'hard stone': 'HARD_STONE',
    'enchanted hard stone': 'ENCHANTED_HARD_STONE',
    'concentrated stone': 'CONCENTRATED_STONE',
    'umber': 'UMBER',
    'enchanted umber': 'ENCHANTED_UMBER',
    'refined umber': 'REFINED_UMBER',
    'tungsten': 'TUNGSTEN',
    'enchanted tungsten': 'ENCHANTED_TUNGSTEN',
    'refined tungsten': 'REFINED_TUNGSTEN',
    'glacite': 'GLACITE',
    'enchanted glacite': 'ENCHANTED_GLACITE',
    'sludge juice': 'SLUDGE_JUICE',
    'goblin egg': 'GOBLIN_EGG',
    'blue goblin egg': 'GOBLIN_EGG_BLUE',
    'green goblin egg': 'GOBLIN_EGG_GREEN',
    'red goblin egg': 'GOBLIN_EGG_RED',
    'yellow goblin egg': 'GOBLIN_EGG_YELLOW',
    'wishing compass': 'WISHING_COMPASS',
    'ascension rope': 'ASCENSION_ROPE',
    'treasurite': 'TREASURITE',
    'coal': 'COAL',
    'enchanted coal': 'ENCHANTED_COAL',
    'iron ingot': 'IRON_INGOT',
    'enchanted iron': 'ENCHANTED_IRON',
    'gold ingot': 'GOLD_INGOT',
    'enchanted gold': 'ENCHANTED_GOLD',
    'diamond': 'DIAMOND',
    'enchanted diamond': 'ENCHANTED_DIAMOND',
    'emerald': 'EMERALD',
    'enchanted emerald': 'ENCHANTED_EMERALD',
    'redstone': 'REDSTONE',
    'enchanted redstone': 'ENCHANTED_REDSTONE',
    'lapis lazuli': 'INK_SACK:4',
    'enchanted lapis lazuli': 'ENCHANTED_LAPIS_LAZULI',
    'cobblestone': 'COBBLESTONE',
    'enchanted cobblestone': 'ENCHANTED_COBBLESTONE',
    'obsidian': 'OBSIDIAN',
    'enchanted obsidian': 'ENCHANTED_OBSIDIAN',
    'rotten flesh': 'ROTTEN_FLESH',
    'enchanted rotten flesh': 'ENCHANTED_ROTTEN_FLESH',
    'ender pearl': 'ENDER_PEARL',
    'enchanted ender pearl': 'ENCHANTED_ENDER_PEARL',
    'glacite jewel': 'GLACITE_JEWEL',
    'suspicious scrap': 'SUSPICIOUS_SCRAP',
    'fossil dust': 'FOSSIL_DUST',
};

function resolveGemstoneIdFromName(name) {
    const upper = String(name || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    for (let t = 0; t < GEM_TIERS.length; t++) {
        const tier = GEM_TIERS[t];
        if (!upper.includes(tier)) continue;
        for (let g = 0; g < GEM_TYPES.length; g++) {
            const gem = GEM_TYPES[g];
            if (upper.includes(gem)) return tier + '_' + gem + '_GEM';
        }
    }
    return null;
}

function resolveSackItemId(rawName) {
    const clean = String(rawName || '')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return null;
    const gemId = resolveGemstoneIdFromName(clean);
    if (gemId) return gemId;
    const lower = clean.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SACK_NAME_TO_ID, lower)) {
        return SACK_NAME_TO_ID[lower];
    }
    try {
        const nameMap = CroesusPrices ? CroesusPrices._nameToId : null;
        if (nameMap instanceof Map) {
            const found = nameMap.get(lower);
            if (found) return found;
        }
    } catch (error) {}
    // Fallback heuristic: "Enchanted X" -> ENCHANTED_X
    const norm = clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return norm || null;
}

// Bazaar-only / resource-only unit pricing: NEVER falls back to Auction House BIN
// so drills, armor, abiphones, or tools can never be miscounted as farmed profit.
function getBazaarUnitPrice(sbId) {
    if (!sbId) return 0;
    const key = String(sbId).toUpperCase();
    try {
        const bzMap = CroesusPrices ? CroesusPrices._bzValues : null;
        if (bzMap && Object.prototype.hasOwnProperty.call(bzMap, key)) {
            const entry = bzMap[key];
            const val = Number(entry && entry.instaSellValue ? entry.instaSellValue : 0);
            if (Number.isFinite(val) && val > 0) {
                const floor = FALLBACK_UNIT_PRICES[key] || 0;
                return Math.max(val, floor);
            }
        }
    } catch (error) {}
    return FALLBACK_UNIT_PRICES[key] || 0;
}

function getDisplayNameForId(sbId, fallbackName) {
    if (fallbackName) return String(fallbackName).trim();
    try {
        const idMap = CroesusPrices ? CroesusPrices._idToItem : null;
        if (idMap instanceof Map) {
            const info = idMap.get(String(sbId).toUpperCase());
            if (info && info.name) return String(info.name);
        }
    } catch (error) {}
    return String(sbId || '')
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

class MacroStatsTrackerService {
    constructor() {
        this._activeMacroName = null;
        this._lastMacroName = null;
        this._stoppedAt = 0;
        this._beforeShaft = null; // the macro that went into the mineshaft
        this._sessionStartedAt = 0;

        // Profit tracking
        this._itemProfitRealized = 0;
        this._sackProfitRealized = 0;
        this._purseProfitRealized = 0;
        this._sawSacksMsg = false;
        this._sackMsgCount = 0;
        this._sackItems = new Map(); // sbId -> { id, name, qty, value, unitPrice }
        this._invItems = new Map(); // sbId -> { id, name, qty, value, unitPrice }
        this._lastSackHover = '';
        this._wasInGui = false;
        this._guiClosedAt = 0;
        this._lastPurse = -1;
        this._invSnapshot = new Map();
        this._invInitialized = false;
        this._pendingChatItems = []; // { id, qty, expiresAt } fallback only when [Sacks] chat is disabled
        this._tickCounter = 0;

        // Skill XP tracking (from Hypixel action bar)
        this._skillName = '';
        this._xpRealized = 0;
        this._xpToNextLevel = null;
        this._xpLevelMaxed = false;
        this._lastActionBarCurXp = -1;
        this._lastActionBarSkill = '';
        this._lastActionBarGainAt = 0;
        this._lastActionBarRaw = '';

        // Powder tracking (Mithril / Gemstone / Glacite)
        this._powderBaseline = { mithril: -1, gemstone: -1, glacite: -1 };
        this._powderGained = { mithril: 0, gemstone: 0, glacite: 0 };
        this._powderChatPending = { mithril: 0, gemstone: 0, glacite: 0 };
        this._lastChestPowder = { mithril: 0, gemstone: 0, glacite: 0, at: 0 };

        // HOTM tracking (persisted in ConfigStore so level/XP survives reloads)
        this._hotmLevel = Number(ConfigStore.getValue('MacroStats', 'hotmLevel', 0)) || 0;
        this._hotmCurXp = Number(ConfigStore.getValue('MacroStats', 'hotmCurXp', 0)) || 0;
        this._hotmSessionXp = 0;

        this._priceKickoffDone = false;

        this._resources = createResourceTracker('MacroStatsTracker');
        this._resources.on('tick', () => this._onTick());
        this._resources.on('chat', (event) => this._onChat(event));
        this._resources.on('worldUnload', () => {
            this._invInitialized = false;
            this._lastPurse = -1;
            this._powderBaseline = { mithril: -1, gemstone: -1, glacite: -1 };
        });

        this._resources.packetInbox(
            ClientboundSystemChatPacket,
            (packet) => {
                const data = getSystemChatData(packet);
                if (!data || !data.text) return null;
                if (data.overlay) return { kind: 'actionbar', text: data.text };
                if (data.text.includes('[Sacks]')) {
                    const hovers = getSystemChatHoverTexts(packet);
                    if (hovers.length > 0) return { kind: 'sacks', hovers };
                }
                return null;
            },
            (msg) => {
                if (!msg) return;
                if (msg.kind === 'actionbar') this._parseActionBarXp(msg.text);
                else if (msg.kind === 'sacks') this._parseSacksHovers(msg.hovers);
            }
        );

        this._resources.on('tick', () => {
            const top = MacroCoordinator.getTopLevelMacro();
            this.syncActiveMacro(top && top.enabled ? top.name : null);
        });
        this._resources.activate();
    }

    syncActiveMacro(macroName) {
        const name = macroName ? String(macroName) : null;
        if (name === this._activeMacroName) return;
        const prev = this._activeMacroName;
        this._activeMacroName = name;
        if (!name) {
            this._lastMacroName = prev;
            this._stoppedAt = Date.now();
        }
        if (name) {
            // Going into a mineshaft and back, or a quick restart, is the same session.
            const from = prev || (Date.now() - this._stoppedAt < 60000 ? this._lastMacroName : null);
            const shaft = 'Glacite Mineshaft Macro';
            if (from && (name === from || name === shaft || (from === shaft && name === this._beforeShaft))) {
                if (from !== shaft && name === shaft) this._beforeShaft = from;
                if (!prev) {
                    // What was sold or bought during the pause is not this macro's profit.
                    this._lastPurse = -1;
                    this._invInitialized = false;
                }
            } else {
                this._beforeShaft = null;
                this.resetSession();
                // What a macro counts itself starts over with the time it is divided by.
                const macro = MacroCoordinator.get(name);
                if (macro && macro.onNewSession) macro.onNewSession();
            }
            if (!this._priceKickoffDone) {
                this._priceKickoffDone = true;
                try {
                    if (CroesusPrices && typeof CroesusPrices.isReady === 'function' && !CroesusPrices.isReady()) {
                        CroesusPrices.updatePrices().catch(() => {});
                    }
                } catch (error) {}
            }
        }
    }

    resetSession() {
        this._sessionStartedAt = Date.now();
        this._itemProfitRealized = 0;
        this._sackProfitRealized = 0;
        this._purseProfitRealized = 0;
        this._sackMsgCount = 0;
        this._sackItems = new Map();
        this._invItems = new Map();
        this._lastSackHover = '';
        this._lastPurse = -1;
        this._invSnapshot = new Map();
        this._invInitialized = false;
        this._pendingChatItems = [];
        this._xpRealized = 0;
        this._lastActionBarCurXp = -1;
        this._lastActionBarRaw = '';
        this._powderBaseline = { mithril: -1, gemstone: -1, glacite: -1 };
        this._powderGained = { mithril: 0, gemstone: 0, glacite: 0 };
        this._powderChatPending = { mithril: 0, gemstone: 0, glacite: 0 };
        this._lastChestPowder = { mithril: 0, gemstone: 0, glacite: 0, at: 0 };
        this._hotmSessionXp = 0;
    }

    _saveHotmProgress() {
        ConfigStore.setValue('MacroStats', 'hotmLevel', this._hotmLevel);
        ConfigStore.setValue('MacroStats', 'hotmCurXp', this._hotmCurXp);
    }

    _parseActionBarXp(rawText) {
        if (!rawText) return;
        const clean = stripFormatting(rawText);
        // Format A: +123.4 Mining (1,234,567/2,000,000)
        const mFrac = clean.match(/\+([\d,]+(?:\.\d+)?)\s+([A-Za-z]+)\s*\(([\d,]+(?:\.\d+)?)\/([\d,]+(?:\.\d+)?)\)/);
        if (mFrac) {
            const gain = Number(mFrac[1].replace(/,/g, ''));
            const skill = mFrac[2];
            const cur = Number(mFrac[3].replace(/,/g, ''));
            const req = Number(mFrac[4].replace(/,/g, ''));
            if (Number.isFinite(cur) && Number.isFinite(req)) {
                this._skillName = skill;
                this._xpLevelMaxed = req <= 0;
                this._xpToNextLevel = req > 0 ? Math.max(0, req - cur) : 0;

                if (this._activeMacroName) {
                    if (this._lastActionBarSkill === skill && this._lastActionBarCurXp >= 0) {
                        const delta = cur - this._lastActionBarCurXp;
                        if (delta > 0 && delta < 500000) {
                            this._xpRealized += delta;
                        } else if (delta < 0 && Number.isFinite(gain) && gain > 0) {
                            // Leveled up (cur wrapped around)
                            this._xpRealized += gain;
                        }
                    } else if (Number.isFinite(gain) && gain > 0 && clean !== this._lastActionBarRaw) {
                        this._xpRealized += gain;
                    }
                }
                this._lastActionBarSkill = skill;
                this._lastActionBarCurXp = cur;
                this._lastActionBarRaw = clean;
                this._lastActionBarGainAt = Date.now();
            }
            return;
        }

        // Format B: +123.4 Mining (45.2%)
        const mPct = clean.match(/\+([\d,]+(?:\.\d+)?)\s+([A-Za-z]+)\s*\(([\d.]+)%\)/);
        if (mPct) {
            const gain = Number(mPct[1].replace(/,/g, ''));
            const skill = mPct[2];
            const now = Date.now();
            this._skillName = skill;
            if (this._activeMacroName && Number.isFinite(gain) && gain > 0) {
                if (clean !== this._lastActionBarRaw || now - this._lastActionBarGainAt >= 900) {
                    this._xpRealized += gain;
                    this._lastActionBarGainAt = now;
                }
            }
            this._lastActionBarSkill = skill;
            this._lastActionBarRaw = clean;
        }
    }

    _recordGain(targetMap, sbId, displayName, qty, unitPrice) {
        const key = String(sbId).toUpperCase();
        const prev = targetMap.get(key);
        const val = qty * unitPrice;
        if (prev) {
            prev.qty += qty;
            prev.value += val;
            prev.unitPrice = unitPrice;
        } else {
            targetMap.set(key, {
                id: key,
                name: getDisplayNameForId(key, displayName),
                qty,
                value: val,
                unitPrice,
            });
        }
    }

    _parseSacksHovers(hovers) {
        if (!Array.isArray(hovers) || hovers.length === 0) return;
        this._sawSacksMsg = true;
        this._sackMsgCount++;
        this._lastSackHover = hovers.join('\n---\n');
        if (!this._activeMacroName) return;

        // Deduplicate identical hover strings across sibling components in the same [Sacks] line
        const seenBlocks = new Set();
        for (let hi = 0; hi < hovers.length; hi++) {
            const block = String(hovers[hi] || '');
            if (!block || seenBlocks.has(block)) continue;
            seenBlocks.add(block);

            const lines = block.split(/\r?\n/);
            for (let li = 0; li < lines.length; li++) {
                const line = lines[li].trim();
                // Matches "+320 Rough Peridot Gemstone (Gemstones Sack)" or "+1,240 Glacite (Mining Sack)"
                const m = line.match(/^\+([\d,]+)\s+(.+?)(?:\s*\([^)]*Sack[^)]*\))?$/i);
                if (!m) continue;
                const qty = Number(m[1].replace(/,/g, ''));
                if (!Number.isFinite(qty) || qty <= 0) continue;
                const cleanName = m[2].replace(/\s*\([^)]*\)\s*$/, '').trim();
                const sbId = resolveSackItemId(cleanName);
                if (!sbId) continue;
                const unitPrice = getBazaarUnitPrice(sbId);
                this._recordGain(this._sackItems, sbId, cleanName, qty, unitPrice);
                if (unitPrice > 0) {
                    this._sackProfitRealized += qty * unitPrice;
                }
            }
        }
    }

    _onChat(event) {
        let msg = getChatEventText(event);
        if (!msg) {
            try {
                msg = ChatLib.removeFormatting(ChatLib.getChatMessage(event) || '');
            } catch (error) {}
        }
        if (!msg) return;
        const clean = stripFormatting(msg).trim();
        if (!clean) return;

        // 1. HOTM Tier up / Tier info
        const hotmTierMatch = clean.match(/Heart of the Mountain Tier\s+(\d+)/i);
        if (hotmTierMatch) {
            const lvl = Number(hotmTierMatch[1]);
            if (lvl >= 1 && lvl <= 10) {
                if (lvl > this._hotmLevel) {
                    this._hotmLevel = lvl;
                    this._hotmCurXp = 0;
                    this._saveHotmProgress();
                }
            }
        }

        // 2. HOTM XP gained (+400 Heart of the Mountain XP)
        const hotmXpMatch = clean.match(/\+([\d,]+)\s+Heart of the Mountain\s+(?:XP|Exp)/i);
        if (hotmXpMatch) {
            const xp = Number(hotmXpMatch[1].replace(/,/g, ''));
            if (Number.isFinite(xp) && xp > 0) {
                if (this._activeMacroName) this._hotmSessionXp += xp;
                if (this._hotmLevel >= 1 && this._hotmLevel < 10) {
                    this._hotmCurXp += xp;
                    const req = HOTM_XP_FOR_NEXT[this._hotmLevel] || 0;
                    if (req > 0 && this._hotmCurXp >= req) {
                        this._hotmCurXp -= req;
                        this._hotmLevel++;
                    }
                    this._saveHotmProgress();
                }
            }
        }

        if (!this._activeMacroName) return;

        // 3. Pristine gemstone proc (fallback ONLY if [Sacks] chat notifications are disabled)
        const pristineMatch = clean.match(/PRISTINE!\s+You found\s+[^\w]*([A-Za-z ]+Gemstone)\s+x([\d,]+)/i);
        if (pristineMatch) {
            if (!this._sawSacksMsg) {
                const gemId = resolveGemstoneIdFromName(pristineMatch[1]);
                const qty = Number(pristineMatch[2].replace(/,/g, ''));
                if (gemId && Number.isFinite(qty) && qty > 0) {
                    this._pendingChatItems.push({ id: gemId, qty, expiresAt: Date.now() + 1400 });
                }
            }
            return;
        }

        // 4. Treasure chest rewards (powder + Crystal Serendipity 2x proc + gemstones)
        if (/SERENDIPITOUS!|Crystal Serendipity attribute doubled/i.test(clean)) {
            const nowMs = Date.now();
            if (this._lastChestPowder.at > 0 && nowMs - this._lastChestPowder.at <= 2500) {
                this._powderChatPending.mithril += this._lastChestPowder.mithril;
                this._powderChatPending.gemstone += this._lastChestPowder.gemstone;
                this._powderChatPending.glacite += this._lastChestPowder.glacite;
                this._lastChestPowder = { mithril: 0, gemstone: 0, glacite: 0, at: 0 };
            }
            return;
        }

        const powderReward = clean.match(/(Mithril|Gemstone|Glacite)\s+Powder\s*(?:x|\+)\s*([\d,]+)/i) ||
            clean.match(/\+([\d,]+)\s+(Mithril|Gemstone|Glacite)\s+Powder/i);
        if (powderReward) {
            const isFirstType = /^(Mithril|Gemstone|Glacite)$/i.test(powderReward[1]);
            const pType = (isFirstType ? powderReward[1] : powderReward[2]).toLowerCase();
            const pQty = Number((isFirstType ? powderReward[2] : powderReward[1]).replace(/,/g, ''));
            if (Number.isFinite(pQty) && pQty > 0 && Object.prototype.hasOwnProperty.call(this._powderChatPending, pType)) {
                this._powderChatPending[pType] += pQty;
                const nowMs = Date.now();
                if (nowMs - this._lastChestPowder.at > 1500) {
                    this._lastChestPowder = { mithril: 0, gemstone: 0, glacite: 0, at: nowMs };
                }
                this._lastChestPowder[pType] += pQty;
                this._lastChestPowder.at = nowMs;
            }
            return;
        }

        const chestGem = clean.match(/^\s*[^\w]*([A-Za-z ]+Gemstone)\s+x([\d,]+)/i);
        if (chestGem && !this._sawSacksMsg) {
            const gemId = resolveGemstoneIdFromName(chestGem[1]);
            const qty = Number(chestGem[2].replace(/,/g, ''));
            if (gemId && Number.isFinite(qty) && qty > 0) {
                this._pendingChatItems.push({ id: gemId, qty, expiresAt: Date.now() + 1400 });
            }
        }
    }

    _scanHotmGuiIfOpen() {
        try {
            if (!Client.isInGui()) return;
            const container = Player.getContainer();
            if (!container) return;
            const title = stripFormatting(String(container.getName() || ''));
            if (!title.toLowerCase().includes('heart of the mountain')) return;

            let maxLimeTier = 0;
            let inProgressTier = 0;
            let inProgressCurXp = -1;

            // Left column (slots 0, 9, 18, 27, 36) holds Tier 1..10 glass panes:
            // lime = unlocked, yellow = currently grinding towards that tier (lore has X/Y XP)
            const tierSlots = [0, 9, 18, 27, 36];
            for (let ti = 0; ti < tierSlots.length; ti++) {
                const item = container.getStackInSlot(tierSlots[ti]);
                if (!item) continue;
                const name = getItemDisplayName(item);
                const reg = getItemRegistryName(item);
                const tm = name.match(/Tier\s+(\d+)/i);
                if (!tm) continue;
                const tierNum = Number(tm[1]);
                if (!Number.isFinite(tierNum) || tierNum < 1 || tierNum > 10) continue;

                if (reg.includes('lime_stained')) {
                    if (tierNum > maxLimeTier) maxLimeTier = tierNum;
                } else if (reg.includes('yellow_stained')) {
                    inProgressTier = tierNum;
                    const lore = getItemLore(item);
                    if (Array.isArray(lore)) {
                        for (let li = 0; li < lore.length; li++) {
                            const pm = String(lore[li] || '').match(/([\d,]+)\s*\/\s*([\d,]+)/);
                            if (pm) {
                                inProgressCurXp = Number(pm[1].replace(/,/g, ''));
                                break;
                            }
                        }
                    }
                }
            }

            if (inProgressTier >= 2 && inProgressTier <= 10) {
                this._hotmLevel = inProgressTier - 1;
                if (inProgressCurXp >= 0) this._hotmCurXp = inProgressCurXp;
                this._saveHotmProgress();
                return;
            }
            if (maxLimeTier > this._hotmLevel) {
                this._hotmLevel = maxLimeTier;
                this._saveHotmProgress();
            }
        } catch (error) {}
    }

    _sampleInventoryDelta() {
        // Never sample while a container/GUI is open (prevents AutoSell/AutoRefuel/slot moves from faking profit)
        if (Client.isInGui()) {
            this._wasInGui = true;
            return;
        }
        const inv = Player.getInventory();
        if (!inv) return;
        const current = new Map();
        for (let slot = 0; slot < 36; slot++) {
            const item = inv.getStackInSlot(slot);
            if (!item) continue;
            let sbId = getSkyblockItemId(item);
            if (!sbId) {
                const dName = getItemDisplayName(item);
                sbId = resolveGemstoneIdFromName(dName) || '';
            }
            if (!sbId) continue;
            const key = String(sbId).toUpperCase();
            // Only track Bazaar/resource items in inventory delta (never drills, armor, or BIN gear)
            if (getBazaarUnitPrice(key) <= 0) continue;
            const count = typeof item.getStackSize === 'function' ? Number(item.getStackSize() || 0) : 1;
            if (count > 0) current.set(key, (current.get(key) || 0) + count);
        }

        if (!this._invInitialized || this._wasInGui) {
            this._invSnapshot = current;
            this._invInitialized = true;
            if (this._wasInGui) {
                this._wasInGui = false;
                this._guiClosedAt = Date.now();
            }
            return;
        }

        // Compute NET Bazaar-item inventory delta across all keys so Personal Compactor
        // (-576 HARD_STONE + 1 ENCHANTED_HARD_STONE) cancels out to ~0 instead of double-counting!
        const allKeys = new Set();
        current.forEach((_v, k) => allKeys.add(k));
        this._invSnapshot.forEach((_v, k) => allKeys.add(k));

        let netDeltaValue = 0;
        const gainedMap = new Map();
        allKeys.forEach((key) => {
            const prev = this._invSnapshot.get(key) || 0;
            const cur = current.get(key) || 0;
            const delta = cur - prev;
            if (delta === 0) return;
            const price = getBazaarUnitPrice(key);
            if (price <= 0) return;
            netDeltaValue += delta * price;
            if (delta > 0) gainedMap.set(key, delta);
        });
        this._invSnapshot = current;

        // Only credit positive net value gained (ignores selling/dropping while preventing compaction inflation)
        if (netDeltaValue > 0) {
            this._itemProfitRealized += netDeltaValue;
            gainedMap.forEach((delta, key) => {
                const price = getBazaarUnitPrice(key);
                this._recordGain(this._invItems, key, null, delta, price);
            });
        }

        // Reconcile pending chat drops (fallback ONLY when [Sacks] notifications are disabled)
        const now = Date.now();
        const stillPending = [];
        for (let i = 0; i < this._pendingChatItems.length; i++) {
            const p = this._pendingChatItems[i];
            if (this._sawSacksMsg) continue;
            const invGain = gainedMap.get(p.id) || 0;
            if (invGain > 0) {
                const matched = Math.min(invGain, p.qty);
                p.qty -= matched;
                gainedMap.set(p.id, invGain - matched);
            }
            if (p.qty <= 0) continue;
            if (now >= p.expiresAt) {
                const price = getBazaarUnitPrice(p.id);
                if (price > 0) {
                    this._itemProfitRealized += p.qty * price;
                    this._recordGain(this._sackItems, p.id, null, p.qty, price);
                }
            } else {
                stillPending.push(p);
            }
        }
        this._pendingChatItems = stillPending;
    }

    _samplePurseDelta() {
        const purse = Number(WorldInfo.getPurse() || 0);
        if (purse <= 0) return;
        // Skip purse spikes while in a GUI or right after closing Bazaar/NPC sell GUI (avoids double-counting sold items)
        if (Client.isInGui() || Date.now() - this._guiClosedAt < 2500) {
            this._lastPurse = purse;
            return;
        }
        if (this._lastPurse < 0) {
            this._lastPurse = purse;
            return;
        }
        const delta = purse - this._lastPurse;
        this._lastPurse = purse;
        // Count reasonable direct coin drops (mob coins, chest coins, commission coins)
        if (delta > 0 && delta < 5000000) {
            this._purseProfitRealized += delta;
        }
    }

    _samplePowdersFromTab() {
        const lines = WorldInfo.getTabLines();
        if (!lines || lines.length === 0) return;
        const parsed = { mithril: -1, gemstone: -1, glacite: -1 };
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!line || !line.includes(':')) continue;
            const m = line.match(/(Mithril|Gemstone|Glacite)(?:\s+Powder)?:\s*([\d,.]+[kmb]?)/i);
            if (m) {
                const key = m[1].toLowerCase();
                const val = parseCompactNumber(m[2]);
                if (Number.isFinite(val) && val >= 0) parsed[key] = val;
            }
        }

        const keys = ['mithril', 'gemstone', 'glacite'];
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const cur = parsed[k];
            if (cur < 0) {
                // No TabList reading available — flush any chat-parsed powder directly
                if (this._powderChatPending[k] > 0) {
                    this._powderGained[k] += this._powderChatPending[k];
                    this._powderChatPending[k] = 0;
                }
                continue;
            }
            if (this._powderBaseline[k] < 0) {
                this._powderBaseline[k] = cur;
                continue;
            }
            const delta = cur - this._powderBaseline[k];
            if (delta > 0 && delta < 5000000) {
                this._powderGained[k] += delta;
                this._powderBaseline[k] = cur;
                this._powderChatPending[k] = 0;
            } else if (delta < 0) {
                // Player spent powder; rebase without subtracting session gain
                this._powderBaseline[k] = cur;
            }
        }
    }

    _onTick() {
        if (!isWorldReady()) return;
        this._tickCounter++;

        // Always allow passive HOTM GUI capture even when idle
        if (this._tickCounter % 15 === 0) {
            this._scanHotmGuiIfOpen();
        }

        if (!this._activeMacroName) return;

        if (this._tickCounter % 10 === 0) {
            this._sampleInventoryDelta();
            this._samplePurseDelta();
        }
        if (this._tickCounter % 20 === 0) {
            this._samplePowdersFromTab();
        }
    }

    getHotm7XpRemaining() {
        if (this._hotmLevel >= 7) return 0;
        if (this._hotmLevel <= 0) return -1;
        let rem = Math.max(0, (HOTM_XP_FOR_NEXT[this._hotmLevel] || 0) - this._hotmCurXp);
        for (let lvl = this._hotmLevel + 1; lvl < 7; lvl++) {
            rem += HOTM_XP_FOR_NEXT[lvl] || 0;
        }
        return rem;
    }

    getTopSackItems(limit) {
        const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 5;
        const arr = [];
        this._sackItems.forEach((entry) => arr.push(entry));
        arr.sort((a, b) => b.value - a.value || b.qty - a.qty);
        return arr.slice(0, max);
    }

    getBreakdown() {
        const sackArr = [];
        this._sackItems.forEach((entry) => sackArr.push(entry));
        sackArr.sort((a, b) => b.value - a.value || b.qty - a.qty);

        const invArr = [];
        this._invItems.forEach((entry) => invArr.push(entry));
        invArr.sort((a, b) => b.value - a.value || b.qty - a.qty);

        return {
            macroName: this._activeMacroName,
            sawSacksMsg: this._sawSacksMsg,
            sackMsgCount: this._sackMsgCount,
            sackTotal: this._sackProfitRealized,
            invTotal: this._itemProfitRealized,
            purseTotal: this._purseProfitRealized,
            sackItems: sackArr,
            invItems: invArr,
            lastSackHover: this._lastSackHover,
        };
    }

    getSnapshot() {
        const elapsedMs = this._sessionStartedAt > 0 ? Math.max(1000, Date.now() - this._sessionStartedAt) : 1000;
        const hours = elapsedMs / 3600000;
        const rateStable = elapsedMs >= 4000;

        const profitRealized = this._itemProfitRealized + this._sackProfitRealized + this._purseProfitRealized;
        const profitPerHour = rateStable ? profitRealized / hours : 0;

        const xpRealized = this._xpRealized;
        const xpPerHour = rateStable ? xpRealized / hours : 0;
        const xpToNext = this._xpToNextLevel;
        const xpEtaSec = xpToNext !== null && xpToNext > 0 && xpPerHour > 0 ? (xpToNext / xpPerHour) * 3600 : -1;

        const mPow = this._powderGained.mithril + this._powderChatPending.mithril;
        const gPow = this._powderGained.gemstone + this._powderChatPending.gemstone;
        const glPow = this._powderGained.glacite + this._powderChatPending.glacite;
        const totalPowder = mPow + gPow + glPow;
        const powderPerHour = rateStable ? totalPowder / hours : 0;

        let dominantPowderLabel = 'Powder';
        if (gPow >= mPow && gPow >= glPow && gPow > 0) dominantPowderLabel = 'Gem Powder';
        else if (glPow >= mPow && glPow >= gPow && glPow > 0) dominantPowderLabel = 'Glacite Pwd';
        else if (mPow > 0) dominantPowderLabel = 'Mithril Pwd';

        const hotmXpPerHour = rateStable ? this._hotmSessionXp / hours : 0;
        const hotm7Rem = this.getHotm7XpRemaining();
        const hotm7EtaSec = hotm7Rem > 0 && hotmXpPerHour > 0 ? (hotm7Rem / hotmXpPerHour) * 3600 : -1;
        const hotmNextReq = this._hotmLevel >= 1 && this._hotmLevel < 10 ? HOTM_XP_FOR_NEXT[this._hotmLevel] || 0 : 0;
        const hotmNextRem = hotmNextReq > 0 ? Math.max(0, hotmNextReq - this._hotmCurXp) : 0;
        const hotmNextEtaSec = hotmNextRem > 0 && hotmXpPerHour > 0 ? (hotmNextRem / hotmXpPerHour) * 3600 : -1;

        return {
            elapsedMs,
            profitRealized,
            profitPerHour,
            skillName: this._skillName || 'Skill',
            xpRealized,
            xpPerHour,
            xpToNext,
            xpLevelMaxed: this._xpLevelMaxed,
            xpEtaSec,
            powderTotal: totalPowder,
            powderPerHour,
            dominantPowderLabel,
            powders: { mithril: mPow, gemstone: gPow, glacite: glPow },
            hotmLevel: this._hotmLevel,
            hotmSessionXp: this._hotmSessionXp,
            hotmXpPerHour,
            hotm7Remaining: hotm7Rem,
            hotm7EtaSec,
            hotmNextRemaining: hotmNextRem,
            hotmNextEtaSec,
        };
    }
}

export const MacroStatsTracker = new MacroStatsTrackerService();
