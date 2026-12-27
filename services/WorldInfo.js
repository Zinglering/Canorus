// V6 WorldInfo: TabList, Scoreboard area/subArea, world day, pests, commissions, and mana
// with worldUnload/worldLoad cache invalidation, Java-list indexed loops, and PacketInbox mana tracking.

import {
    ClientboundSystemChatPacket,
    MCBlockPos,
    getRawPlayer,
    getRawWorld,
    getSystemChatData,
    isAirBlock,
    isWorldReady,
    stripFormatting
} from '../core/Compat';
import { createResourceTracker } from '../core/Resources';

const AREA_CACHE_MS = 1000;
const SUBAREA_CACHE_MS = 1000;
const PICKAXE_ABILITY_CACHE_MS = 200;

function readJavaStringList(rawList) {
    if (!rawList) return [];
    const isIndexed = typeof rawList.length === 'number';
    const len = isIndexed ? rawList.length : typeof rawList.size === 'function' ? Number(rawList.size()) : 0;
    const out = [];
    for (let i = 0; i < len; i++) {
        const entry = isIndexed ? rawList[i] : rawList.get(i);
        const raw = entry && typeof entry.getName === 'function' ? entry.getName() : entry;
        out.push(stripFormatting(raw).trim());
    }
    return out;
}

class WorldInfoService {
    constructor() {
        this._currentArea = 'unknown';
        this._areaLastChecked = 0;
        this._currentSubArea = 'Unknown';
        this._subAreaLastChecked = 0;
        this._pickaxeAbility = '';
        this._pickaxeAbilityExpiresAt = 0;
        this._currentMana = null;
        this._tabLinesCache = null;
        this._tabLinesCachedAt = 0;
        this._sbLinesCache = null;
        this._sbLinesCachedAt = 0;

        this._resources = createResourceTracker('WorldInfo');
        this._resources.on('worldUnload', () => this.invalidateAll());
        this._resources.on('worldLoad', () => this.invalidateAll());

        this._resources.packetInbox(
            ClientboundSystemChatPacket,
            (packet) => {
                const data = getSystemChatData(packet);
                if (!data || !data.overlay || !data.text) return null;
                return data.text;
            },
            (actionBar) => {
                const match = actionBar.match(/([\d,]+)\/([\d,]+)(?:\u270E|\uE003)\s*/);
                if (match) {
                    const parsed = Number(match[1].replace(/,/g, ''));
                    if (Number.isFinite(parsed)) this._currentMana = parsed;
                }
            }
        );

        this._resources.activate();
    }

    invalidateAll() {
        this._currentArea = 'unknown';
        this._areaLastChecked = 0;
        this._currentSubArea = 'Unknown';
        this._subAreaLastChecked = 0;
        this._pickaxeAbility = '';
        this._pickaxeAbilityExpiresAt = 0;
        this._currentMana = null;
        this._tabLinesCache = null;
        this._tabLinesCachedAt = 0;
        this._sbLinesCache = null;
        this._sbLinesCachedAt = 0;
    }

    getTabLines() {
        if (!isWorldReady()) return [];
        const now = Date.now();
        if (this._tabLinesCache && now - this._tabLinesCachedAt < 150) return this._tabLinesCache;
        try {
            const parsed = readJavaStringList(TabList.getNames());
            this._tabLinesCache = parsed;
            this._tabLinesCachedAt = now;
            return parsed;
        } catch (error) {
            return [];
        }
    }

    getScoreboardLines() {
        if (!isWorldReady()) return [];
        const now = Date.now();
        if (this._sbLinesCache && now - this._sbLinesCachedAt < 150) return this._sbLinesCache;
        const lines = [];
        try {
            const raw = Scoreboard.getLines();
            const parsed = readJavaStringList(raw);
            for (let i = 0; i < parsed.length; i++) {
                if (parsed[i]) lines.push(parsed[i]);
            }
        } catch (error) {}
        if (lines.length > 0) {
            this._sbLinesCache = lines;
            this._sbLinesCachedAt = now;
            return lines;
        }
        try {
            const raw2 = Scoreboard.getLines(false);
            const parsed2 = readJavaStringList(raw2);
            for (let i = 0; i < parsed2.length; i++) {
                if (parsed2[i]) lines.push(parsed2[i]);
            }
        } catch (error) {}
        this._sbLinesCache = lines;
        this._sbLinesCachedAt = now;
        return lines;
    }

    getArea() {
        if (!isWorldReady()) return 'unknown';
        const now = Date.now();
        if (now - this._areaLastChecked < AREA_CACHE_MS) return this._currentArea;

        this._areaLastChecked = now;
        this._currentArea = 'unknown';

        const lines = this.getTabLines();
        for (let i = 0; i < lines.length; i++) {
            const idx = lines[i].indexOf('Area:');
            if (idx === -1) continue;
            const parsed = lines[i].slice(idx + 5).trim();
            if (parsed.length > 0) {
                this._currentArea = parsed;
                return parsed;
            }
        }
        return this._currentArea;
    }

    getSubArea() {
        if (!isWorldReady()) return 'Unknown';
        const now = Date.now();
        if (now - this._subAreaLastChecked < SUBAREA_CACHE_MS) return this._currentSubArea;

        this._subAreaLastChecked = now;
        this._currentSubArea = 'Unknown';

        const lines = this.getScoreboardLines();
        for (let i = 0; i < lines.length; i++) {
            const text = lines[i];
            if (text.includes('\uE067')) {
                const parts = text.split('\uE067');
                const detected = parts[1] ? parts[1].trim() : '';
                if (detected.length > 0) {
                    this._currentSubArea = detected;
                    return detected;
                }
            }
        }

        for (let i = 0; i < lines.length - 1; i++) {
            if (!lines[i].includes('Rift Dimension')) continue;
            const match = lines[i + 1].match(/^[^A-Za-z0-9]*([A-Za-z][A-Za-z '-]*)$/);
            if (match && match[1] && match[1] !== 'Motes') {
                this._currentSubArea = match[1];
                return match[1];
            }
        }
        return this._currentSubArea;
    }

    getPickaxeAbilityStatus() {
        if (!isWorldReady()) return '';
        const now = Date.now();
        if (now < this._pickaxeAbilityExpiresAt) return this._pickaxeAbility;

        const lines = this.getTabLines();
        this._pickaxeAbility = '';
        for (let i = 0; i < lines.length - 1; i++) {
            if (!lines[i].includes('Pickaxe Ability')) continue;
            this._pickaxeAbility = lines[i + 1];
            break;
        }
        this._pickaxeAbilityExpiresAt = now + PICKAXE_ABILITY_CACHE_MS;
        return this._pickaxeAbility;
    }

    getDay() {
        const world = getRawWorld();
        if (!world || typeof world.getOverworldClockTime !== 'function') return 0;
        return Math.floor(Number(world.getOverworldClockTime()) / 24000);
    }

    getCurrentMana() {
        return this._currentMana;
    }

    _parsePurseFromLines(lines) {
        for (let i = 0; i < lines.length; i++) {
            // Strip formatting AND Hypixel's invisible/emoji anti-duplicate scoreboard symbols
            const ascii = String(lines[i] || '')
                .replace(/\u00A7[0-9a-fk-or]/gi, '')
                .replace(/[^\x20-\x7E]/g, '')
                .trim();
            const match = ascii.match(/(?:Purse|Piggy)\s*:\s*([\d,]+(?:\.\d+)?)([kmb])?/i);
            if (match && match[1]) {
                let val = Number(match[1].replace(/,/g, ''));
                const suffix = (match[2] || '').toLowerCase();
                if (suffix === 'k') val *= 1e3;
                else if (suffix === 'm') val *= 1e6;
                else if (suffix === 'b') val *= 1e9;
                if (Number.isFinite(val) && val >= 0) return val;
            }
        }
        return -1;
    }

    getPurse() {
        if (!isWorldReady()) return 0;
        const fromBoard = this._parsePurseFromLines(this.getScoreboardLines());
        if (fromBoard >= 0) return fromBoard;

        // Secondary fallback: read Scoreboard raw entries via String(entry) in case getName() differs
        try {
            const rawList = Scoreboard.getLines();
            if (rawList) {
                const isIndexed = typeof rawList.length === 'number';
                const len = isIndexed ? rawList.length : typeof rawList.size === 'function' ? Number(rawList.size()) : 0;
                const strLines = [];
                for (let i = 0; i < len; i++) {
                    const entry = isIndexed ? rawList[i] : rawList.get(i);
                    strLines.push(stripFormatting(String(entry || '')));
                }
                const fromRaw = this._parsePurseFromLines(strLines);
                if (fromRaw >= 0) return fromRaw;
            }
        } catch (error) {}

        // Tertiary fallback: check TabList in case Purse is displayed there
        const fromTab = this._parsePurseFromLines(this.getTabLines());
        if (fromTab >= 0) return fromTab;
        return 0;
    }

    findTabIndex(lines, exactTitle, startIndex) {
        const from = Number.isFinite(startIndex) && startIndex >= 0 ? Math.floor(startIndex) : 0;
        for (let i = from; i < lines.length; i++) {
            if (lines[i] === exactTitle) return i;
        }
        return -1;
    }

    findTabIndexIncludes(lines, substring, startIndex) {
        const from = Number.isFinite(startIndex) && startIndex >= 0 ? Math.floor(startIndex) : 0;
        for (let i = from; i < lines.length; i++) {
            if (lines[i].includes(substring)) return i;
        }
        return -1;
    }

    readScoreboardCommissions() {
        const lines = this.getScoreboardLines();
        const result = [];
        for (let i = 0; i < lines.length; i++) {
            const rawLine = String(lines[i] || '').replace(/[^\x20-\x7E]/g, '').trim();
            if (!rawLine || !rawLine.includes(':')) continue;
            const colonIdx = rawLine.indexOf(':');
            const name = rawLine.slice(0, colonIdx).trim();
            const progText = rawLine.slice(colonIdx + 1).trim();
            if (!name || name.length < 4) continue;
            if (!progText.includes('DONE') && !progText.includes('%')) continue;
            // Skip non-commission scoreboard stats like "Mithril Powder: ..." or "Heat: 0%"
            const lowerName = name.toLowerCase();
            if (lowerName.includes('powder') || lowerName.includes('heat') || lowerName.includes('cold') || lowerName.includes('event') || lowerName.includes('purse') || lowerName.includes('bits')) {
                continue;
            }
            let progress = NaN;
            if (progText.includes('DONE')) progress = 1;
            else if (progText.includes('%')) progress = Number.parseFloat(progText.replace(/[ %]/g, '')) / 100;
            if (Number.isFinite(progress)) result.push({ name, progress });
        }
        return result;
    }

    readCommissions() {
        const byName = new Map();

        // 1. Read TabList commissions
        const lines = this.getTabLines();
        const start = this.findTabIndex(lines, 'Commissions:', 0);
        if (start !== -1) {
            const endIdx = this.findTabIndex(lines, 'Powders:', start + 1);
            const limit = endIdx === -1 ? lines.length : endIdx;
            for (let i = start + 1; i < limit; i++) {
                const rawLine = lines[i];
                if (!rawLine || !rawLine.includes(':')) break;
                const parts = rawLine.split(':');
                const name = parts[0] ? parts[0].trim() : '';
                const progText = parts[1] ? parts[1].trim() : '';
                if (!name || (!progText.includes('DONE') && !progText.includes('%'))) break;
                let progress = NaN;
                if (progText.includes('DONE')) progress = 1;
                else if (progText.includes('%')) progress = Number.parseFloat(progText.replace(/[ %]/g, '')) / 100;
                if (Number.isFinite(progress)) byName.set(name.toLowerCase(), { name, progress });
            }
        }

        // 2. Also read Scoreboard commissions (updates faster than TabList if enabled in Hypixel /sbmenu or mods)
        const sbComms = this.readScoreboardCommissions();
        for (let i = 0; i < sbComms.length; i++) {
            const c = sbComms[i];
            const key = c.name.toLowerCase();
            const existing = byName.get(key);
            if (!existing || c.progress > existing.progress) {
                byName.set(key, c);
            }
        }

        return Array.from(byName.values());
    }

    readVisitors() {
        const lines = this.getTabLines();
        const start = this.findTabIndexIncludes(lines, 'Visitors:', 0);
        if (start === -1) return [];
        const visitors = [];
        for (let i = start + 1; i < lines.length && visitors.length < 5; i++) {
            const text = lines[i];
            if (!text || text.includes('Next Visitor')) break;
            const name = text.replace(/\s*NEW!$/i, '').trim();
            if (name) visitors.push(name);
        }
        return visitors.reverse();
    }

    readPests() {
        const lines = this.getTabLines();
        const start = this.findTabIndexIncludes(lines, 'Pests:', 0);
        if (start === -1) return { alivePestCount: 0, infestedPlots: [] };

        let alivePestCount = 0;
        const infestedPlots = [];
        for (let i = start + 1; i < lines.length; i++) {
            const text = lines[i];
            if (text.includes('Pest Traps:')) break;
            const alive = text.match(/^Alive:\s*(\d+)/);
            const plots = text.match(/^Plots:\s*(.*)/);
            if (alive) alivePestCount = Number(alive[1]);
            if (plots) {
                const nums = plots[1].match(/\d+/g) || [];
                for (let j = 0; j < nums.length; j++) infestedPlots.push(Number(nums[j]));
            }
        }
        return { alivePestCount, infestedPlots };
    }

    getPestCooldown() {
        const lines = this.getTabLines();
        const start = this.findTabIndexIncludes(lines, 'Pests:', 0);
        if (start === -1) return 0;
        for (let i = start + 1; i < lines.length; i++) {
            const match = lines[i].match(/^Cooldown:\s*(?:(\d+)m\s*)?(?:(\d+)s)?$/);
            if (match) return Number(match[1] || 0) * 60 + Number(match[2] || 0);
        }
        return 0;
    }

    getGardenPestStatus() {
        let gardenPests = null;
        let currentPlot = null;
        let currentPlotPests = null;
        const lines = this.getScoreboardLines();
        for (let i = 0; i < lines.length; i++) {
            const text = lines[i];
            if (text.includes('The Garden')) {
                const m = text.match(/\bx\s*(\d+)\s*$/);
                gardenPests = m ? Number(m[1]) : 0;
            }
            const plotMatch = text.match(/\bPlot\s*-\s*(\d+)\b(?:.*?\bx\s*(\d+))?/);
            if (plotMatch) {
                currentPlot = Number(plotMatch[1]);
                currentPlotPests = plotMatch[2] ? Number(plotMatch[2]) : 0;
            }
        }
        return { gardenPests, currentPlot, currentPlotPests };
    }

    isPlayerHorizontallyCollided(ignoreBottomSlab) {
        const player = getRawPlayer();
        const world = getRawWorld();
        if (!player || !world) return false;

        const rawBox = typeof player.getBoundingBox === 'function' ? player.getBoundingBox() : null;
        const box = rawBox && typeof rawBox.inflate === 'function' ? rawBox.inflate(0.01, 0, 0.01) : null;
        if (!box) return false;

        // Offset minY slightly above feet so the floor block under the player never false-triggers collision
        const blocks = World.getBlocksInBox(
            Math.floor(box.minX),
            Math.floor(box.minY + 0.15),
            Math.floor(box.minZ),
            Math.floor(box.maxX),
            Math.floor(box.maxY - 0.05),
            Math.floor(box.maxZ)
        );
        if (!blocks) return false;

        const isIndexed = typeof blocks.length === 'number';
        const len = isIndexed ? blocks.length : typeof blocks.size === 'function' ? Number(blocks.size()) : 0;
        for (let i = 0; i < len; i++) {
            const block = isIndexed ? blocks[i] : blocks.get(i);
            if (!block || isAirBlock(block)) continue;
            const pos = new MCBlockPos(Math.floor(block.x), Math.floor(block.y), Math.floor(block.z));
            const state = world.getBlockState(pos);
            if (!state || isAirBlock(state)) continue;
            const bType = block.type;
            const regName = String(bType && typeof bType.getRegistryName === 'function' ? bType.getRegistryName() : '').toLowerCase();
            if (!regName || regName.includes('carpet')) continue;
            if (ignoreBottomSlab && (regName.includes('farmland') || (regName.includes('slab') && String(state).includes('type=bottom')))) {
                continue;
            }
            if (!state.getCollisionShape(world, pos).isEmpty()) return true;
        }
        return false;
    }
}

export const WorldInfo = new WorldInfoService();

const readArea = () => WorldInfo.getArea();
const readSubArea = () => WorldInfo.getSubArea();
const readDay = () => WorldInfo.getDay();
const readCurrentMana = () => WorldInfo.getCurrentMana();

export { readArea as getArea, readSubArea as getSubArea, readDay as getDay, readCurrentMana as getCurrentMana };
