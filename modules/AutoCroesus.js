// V6 AutoCroesus: Minecraft 26.2 port of AutoCroesus for Hypixel SkyBlock Dungeon Hub.
// Automatically interacts with Croesus, scans all pages for unopened dungeon runs, ranks chests
// by live Bazaar/BIN profit, rerolls Bedrock chests with Kismet Feathers, uses Dungeon Chest Keys
// on profitable secondary chests, and renders a live 2D profit overlay.

import { BaseProfile } from '../config/BaseProfile';
import {
    ArmorStandEntity,
    PlayerEntity,
    getItemDisplayName,
    getItemLore,
    isWorldReady,
    moveMinecraftCursorToSlot,
    stripFormatting
} from '../core/Compat';
import { closeCurrentContainer, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase, v6Log } from '../core/Lifecycle';
import { MovementController, RotationController, normalizeAngle } from '../core/Navigation';
import { showNotification } from '../services/NotificationManager';
import { HUDSpace } from '../ui/HudSpace';
import { Appearance, FontSizes, RADIUS, THEME, cut, drawBox, drawRight, drawText, screenSize } from '../ui/UiTheme';
import { CroesusPrices, decodeNumeral, formatCoins } from './AutoCroesusPrices';

const CHEST_SLOTS = [10, 11, 12, 13, 14, 15, 16, 19, 20, 21, 22, 23, 24, 25, 28, 29, 30, 31, 32, 33, 34, 37, 38, 39, 40, 41, 42, 43];
const RUN_GUI_REGEX = /^(?:Master\s+)?Catacombs\s*-\s*([FloorVI\d\s]+)$/i;
const CHEST_GUI_REGEX = /^(Wood|Gold|Diamond|Emerald|Obsidian|Bedrock)(?:\s+Chest)?$/i;

function getItemReg(item) {
    if (!item) return '';
    try {
        const t = item.type || (typeof item.getType === 'function' ? item.getType() : null);
        if (t && typeof t.getRegistryName === 'function') return String(t.getRegistryName() || '').toLowerCase();
        if (typeof item.getRegistryName === 'function') return String(item.getRegistryName() || '').toLowerCase();
    } catch (error) {}
    return '';
}

function findCroesusNpc() {
    const stands = World.getAllEntitiesOfType(ArmorStandEntity);
    if (!stands) return null;
    const isIdx = typeof stands.length === 'number';
    const len = isIdx ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;
    let croesusStand = null;
    for (let i = 0; i < len; i++) {
        const s = isIdx ? stands[i] : stands.get(i);
        if (!s) continue;
        const name = stripFormatting(typeof s.getName === 'function' ? s.getName() : '').trim().toLowerCase();
        if (name === 'croesus' || name.includes('croesus')) {
            croesusStand = s;
            break;
        }
    }
    if (!croesusStand) return null;

    const sx = Number(croesusStand.getX());
    const sy = Number(croesusStand.getY());
    const sz = Number(croesusStand.getZ());

    const players = World.getAllEntitiesOfType(PlayerEntity);
    if (!players) return croesusStand;
    const pIdx = typeof players.length === 'number';
    const pLen = pIdx ? players.length : typeof players.size === 'function' ? Number(players.size()) : 0;
    let best = null;
    let bestDist = 2.5;
    for (let i = 0; i < pLen; i++) {
        const p = pIdx ? players[i] : players.get(i);
        if (!p) continue;
        const uuid = typeof p.getUUID === 'function' ? p.getUUID() : null;
        if (!uuid || typeof uuid.version !== 'function' || uuid.version() !== 2) continue;
        const d = Math.hypot(Number(p.getX()) - sx, Number(p.getZ()) - sz);
        if (d <= bestDist && Math.abs(Number(p.getY()) - sy) <= 2.5) {
            bestDist = d;
            best = p;
        }
    }
    return best || croesusStand;
}

function getCurrentCroesusPage(snap) {
    if (!snap || !snap.items || snap.size < 54) return null;
    const nextItem = snap.items[53];
    const prevItem = snap.items[45];
    if (nextItem && getItemDisplayName(nextItem).trim().toLowerCase() === 'next page') {
        const lore = getItemLore(nextItem);
        for (let i = 0; i < lore.length; i++) {
            const m = String(lore[i] || '').match(/Page\s+(\d+)/i);
            if (m) return Math.max(1, parseInt(m[1], 10) - 1);
        }
    }
    if (prevItem && getItemDisplayName(prevItem).trim().toLowerCase() === 'previous page') {
        const lore = getItemLore(prevItem);
        for (let i = 0; i < lore.length; i++) {
            const m = String(lore[i] || '').match(/Page\s+(\d+)/i);
            if (m) return parseInt(m[1], 10) + 1;
        }
    }
    return 1;
}

function sortChestData(chestData) {
    chestData.sort((a, b) => {
        if (a.hasAlwaysBuy !== b.hasAlwaysBuy) return a.hasAlwaysBuy ? -1 : 1;
        return b.profit - a.profit;
    });
}

class AutoCroesusModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Croesus',
            subcategory: 'Utilities',
            description: 'Opens your unopened dungeon chests at Croesus when they are worth it, with live prices, Kismets and chest keys.',
            tooltip: 'Stand near Croesus in the Dungeon Hub.',
            theme: '#f59e0b',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.minClickDelayMs = 350;
        this.showOverlay = true;
        this.useChestKeys = true;
        this.chestKeyMinProfitK = 200;
        this.useKismets = false;
        this.kismetMinProfitK = 2000;
        this.kismetFloorsStr = 'F7,M4,M5,M6,M7';
        this.useSellOrder = true;
        this.dryRun = false;

        this._pendingClickSlot = null;
        this._hoveredClickSlot = null;
        this._lastClickAt = 0;
        this._lastNpcClickAt = 0;
        this._waitingForCroesus = false;
        this._waitingForRun = false;
        this._waitingForChest = false;
        this._lastPageClicked = null;
        this._waitingOnPage = null;
        this._claimInfo = null; // { floor, page, runSlot, chestSlot, skipKismet }
        this._tryingKismet = false;
        this._canKismet = true;
        this._skippedIndexes = new Set();
        this._currChestData = null;
        this._chestsClaimed = 0;
        this._totalProfit = 0;
        this._priceFetchStarted = false;

        this.addSlider(
            'Min Click Delay (ms)',
            150,
            1000,
            350,
            (v) => (this.minClickDelayMs = Math.max(150, Math.min(1000, Math.floor(Number(v) || 350)))),
            'Minimum delay between GUI clicks.'
        );
        this.addToggle(
            'Chest Profit Overlay',
            (v) => (this.showOverlay = !!v),
            'Shows live per-chest profit breakdown while inside a Croesus run GUI.',
            true
        );
        this.addToggle(
            'Use Dungeon Chest Keys',
            (v) => (this.useChestKeys = !!v),
            'Automatically opens a second profitable chest with a Dungeon Chest Key.',
            true
        );
        this.addSlider(
            'Min Chest Key Profit (k)',
            0,
            5000,
            200,
            (v) => (this.chestKeyMinProfitK = Math.max(0, Math.min(5000, Math.floor(Number(v) || 0)))),
            'Minimum profit (in thousands of coins) to spend a Dungeon Chest Key on the 2nd best chest.'
        );
        this.addToggle(
            'Use Kismet Feathers',
            (v) => (this.useKismets = !!v),
            'Rerolls Bedrock Chests on configured floors when profit is below threshold (unless an Always-Buy item is present).',
            false
        );
        this.addSlider(
            'Min Kismet Profit (k)',
            100,
            20000,
            2000,
            (v) => (this.kismetMinProfitK = Math.max(100, Math.min(20000, Math.floor(Number(v) || 2000)))),
            'Reroll Bedrock Chest if profit (in thousands) is below this value.'
        );
        this.addTextInput(
            'Kismet Floors',
            this.kismetFloorsStr,
            (v) => (this.kismetFloorsStr = String(v || '').trim()),
            'Comma-separated floors to Kismet reroll (e.g. F7,M4,M5,M6,M7).'
        );
        this.addToggle(
            'Use Sell Order Prices',
            (v) => (this.useSellOrder = !!v),
            'Values Bazaar items at Sell Order price (disable for Insta-Sell price).',
            true
        );
        this.addToggle(
            'Dry Run (No Click)',
            (v) => (this.dryRun = !!v),
            'Parses & displays chest profits without clicking any slots.',
            false
        );

        this.on('tick', () => this._onTick());
        this.render2D(() => this._renderOverlay());
    }

    _getKismetFloorList() {
        const parts = String(this.kismetFloorsStr || '').split(',');
        const out = [];
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i].trim().toUpperCase();
            if (/^[FM][1-7]$/.test(p)) out.push(p);
        }
        return out;
    }

    _resetState() {
        this._pendingClickSlot = null;
        this._hoveredClickSlot = null;
        this._lastClickAt = 0;
        this._lastNpcClickAt = 0;
        this._waitingForCroesus = false;
        this._waitingForRun = false;
        this._waitingForChest = false;
        this._lastPageClicked = null;
        this._waitingOnPage = null;
        this._claimInfo = null;
        this._tryingKismet = false;
        this._canKismet = true;
        this._skippedIndexes.clear();
        this._currChestData = null;
        this._priceFetchStarted = false;
    }

    onEnable() {
        this.requestUngrab();
        this._resetState();
        this._chestsClaimed = 0;
        this._totalProfit = 0;
        this.stateSince = Date.now();
        this.setState('STARTING');

        if (CroesusPrices.isStale(1800000)) {
            this._priceFetchStarted = true;
            this.setState('UPDATING_PRICES');
            this.message('&eUpdating Bazaar, SkyBlock Items & Lowest BIN prices...');
            const session = this.getSessionToken();
            CroesusPrices.updatePrices()
                .then((res) => {
                    if (!this.isSessionValid(session)) return;
                    this._priceFetchStarted = false;
                    this.message('&aPrices loaded &7(' + res.bzCount + ' BZ, ' + res.binCount + ' BIN). Starting Croesus claim...');
                    this.setState('OPENING_CROESUS');
                })
                .catch((err) => {
                    if (!this.isSessionValid(session)) return;
                    this._priceFetchStarted = false;
                    if (CroesusPrices.isReady()) {
                        this.message('&eAPI refresh failed (' + err + ') — using cached prices.');
                        this.setState('OPENING_CROESUS');
                    } else {
                        this.message('&cFailed to fetch prices: ' + err);
                        this.abort('price_fetch_failed');
                    }
                });
        } else {
            this.setState('OPENING_CROESUS');
            this.message('&aEnabled &7(using cached prices)');
        }
    }

    onDisable() {
        this.releaseRotation();
        this.releaseMovement();
        const claimed = this._chestsClaimed;
        const prof = this._totalProfit;
        this._resetState();
        this.message('&cDisabled &7(' + claimed + ' chests | est. ' + (prof >= 0 ? '+' : '') + formatCoins(prof) + ')');
    }

    _queueSlotClick(slotIndex) {
        if (!Number.isFinite(slotIndex) || slotIndex < 0) return;
        this._pendingClickSlot = slotIndex;
        this._hoveredClickSlot = null;
    }

    _processPendingClick(snap) {
        if (this._pendingClickSlot === null) return false;
        const now = Date.now();
        if (now - this._lastClickAt < this.minClickDelayMs) return true;
        const container = Player.getContainer();
        if (!container || !snap || snap.size <= this._pendingClickSlot) return true;

        const slot = this._pendingClickSlot;
        if (this.dryRun) {
            this.message('&7[Dry Run] Would click slot &e' + slot);
            this._pendingClickSlot = null;
            this._lastClickAt = now;
            return true;
        }

        // Hover cursor over slot first so tooltip/highlight sits over the item
        if (this._hoveredClickSlot !== slot) {
            this._hoveredClickSlot = slot;
            moveMinecraftCursorToSlot(slot);
            return true;
        }

        moveMinecraftCursorToSlot(slot);
        container.click(slot, false, 'LEFT');
        this._pendingClickSlot = null;
        this._hoveredClickSlot = null;
        this._lastClickAt = now;
        return true;
    }

    _findUnopenedRun(snap, page) {
        if (!snap || !snap.items) return null;
        const kismetFloors = this._getKismetFloorList();

        for (let i = 0; i < CHEST_SLOTS.length; i++) {
            const slot = CHEST_SLOTS[i];
            const extIdx = slot + (page - 1) * 54;
            if (this._skippedIndexes.has(extIdx)) continue;

            const item = snap.items[slot];
            if (!item) return null; // Ordered — no runs after first empty slot

            const reg = getItemReg(item);
            if (!reg.includes('player_head') && !reg.includes('skull')) continue;

            const lore = getItemLore(item);
            let unopened = false;
            let floor = null;
            const title = getItemDisplayName(item).trim().toLowerCase();
            const prefix = title.includes('master mode') ? 'M' : 'F';

            for (let j = 0; j < lore.length; j++) {
                const l = String(lore[j] || '').trim();
                const lower = l.toLowerCase();
                if (lower.includes('no chests opened yet')) unopened = true;
                if (!floor) {
                    const fm = l.match(/Floor\s+([IVX]+|\d+)/i);
                    if (fm) {
                        let num = parseInt(fm[1], 10);
                        if (isNaN(num)) num = decodeNumeral(fm[1]);
                        if (num) floor = prefix + num;
                    }
                }
            }

            if (!unopened) continue;
            if (!floor) {
                this._skippedIndexes.add(extIdx);
                continue;
            }
            if (!this._canKismet && this.useKismets && kismetFloors.includes(floor)) {
                this._skippedIndexes.add(extIdx);
                continue;
            }
            return { slot, floor };
        }
        return null;
    }

    _tryOpenCroesusNpc() {
        const now = Date.now();
        if (this._waitingForCroesus && now - this._lastNpcClickAt < 2500) return;

        const npc = findCroesusNpc();
        if (!npc) {
            this.message('&cCould not find Croesus nearby. Stand next to Croesus in the Dungeon Hub.');
            this.abort('croesus_not_found');
            return;
        }

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const nx = Number(npc.getX());
        const ny = Number(npc.getY()) + 1.4;
        const nz = Number(npc.getZ());
        const dist = Math.hypot(nx - px, ny - (py + 1.62), nz - pz);
        if (dist > 4.6) {
            this.message('&cToo far from Croesus (' + dist.toFixed(1) + 'm). Walk closer and try again.');
            this.abort('croesus_too_far');
            return;
        }

        const rotTok = this._leases.rotation || this.acquireRotation(45);
        const movTok = this._leases.movement || this.acquireMovement(45);
        if (!rotTok || !movTok) return;

        RotationController.updateVector(rotTok, { x: nx, y: ny, z: nz }, {
            speed: Math.min(1200, Math.max(600, BaseProfile.getRotationSpeed() * 1.8)),
            smooth: true,
            responsiveness: 14.0,
            damping: 26.0,
            deadzone: 0.4,
            continuous: true,
        });

        const dx = nx - px;
        const dy = ny - (py + 1.62);
        const dz = nz - pz;
        const targetYaw = Math.atan2(-dx, dz) * (180 / Math.PI);
        const targetPitch = Math.atan2(-dy, Math.hypot(dx, dz)) * (180 / Math.PI);
        const yawErr = Math.abs(normalizeAngle(targetYaw - Number(Player.getYaw())));
        const pitchErr = Math.abs(targetPitch - Number(Player.getPitch()));

        if (yawErr <= 4 && pitchErr <= 3 && now - this._lastNpcClickAt >= 1200) {
            this._lastNpcClickAt = now;
            this._waitingForCroesus = true;
            this.releaseRotation();
            MovementController.rightClick(movTok);
            this.releaseMovement();
            this.setState('WAITING_CROESUS');
        }
    }

    _handleCroesusMainMenu(snap) {
        this._waitingForCroesus = false;
        if (this._waitingForRun) return;
        if (!this._claimInfo) this._currChestData = null;

        const page = getCurrentCroesusPage(snap);
        if (page === null) return;
        if (this._waitingOnPage !== null && page !== this._waitingOnPage) return;
        this._waitingOnPage = null;

        // Returning to a run (e.g. for a Dungeon Chest Key or after Kismet)
        if (this._claimInfo && this._claimInfo.runSlot !== null) {
            if (page !== this._claimInfo.page) {
                if (this._lastPageClicked === page) return;
                this._lastPageClicked = page;
                this._waitingOnPage = page + 1;
                this._queueSlotClick(53);
                return;
            }
            this._lastPageClicked = null;
            this._waitingForRun = true;
            this._queueSlotClick(this._claimInfo.runSlot);
            this.setState('OPENING_RUN');
            return;
        }

        const nextRun = this._findUnopenedRun(snap, page);
        if (nextRun) {
            this._claimInfo = {
                floor: nextRun.floor,
                page,
                runSlot: nextRun.slot,
                chestSlot: null,
                skipKismet: false,
            };
            this._waitingForRun = true;
            this._queueSlotClick(nextRun.slot);
            this.setState('OPENING_RUN');
            v6Log('AutoCroesus', 'open run floor=' + nextRun.floor + ' page=' + page + ' slot=' + nextRun.slot);
            return;
        }

        const nextArrow = snap.items[53];
        if (nextArrow && getItemReg(nextArrow).includes('arrow')) {
            if (this._lastPageClicked === page) return;
            this._lastPageClicked = page;
            this._waitingOnPage = page + 1;
            this._queueSlotClick(53);
            this.setState('NEXT_PAGE');
            return;
        }

        // All pages exhausted -> Done!
        this.message('&aAll Croesus chests looted! &7(' + this._chestsClaimed + ' claimed, est. ' + (this._totalProfit >= 0 ? '+' : '') + formatCoins(this._totalProfit) + ')');
        showNotification('Auto Croesus Complete', this._chestsClaimed + ' chests looted (' + formatCoins(this._totalProfit) + ' profit)', 'SUCCESS', 4000);
        closeCurrentContainer();
        this.toggle(false);
    }

    _handleRunGui(snap) {
        if (this._waitingForChest) return;
        this._waitingForRun = false;
        this._lastPageClicked = null;
        this._waitingOnPage = null;

        // Secondary chest key claim
        if (this._claimInfo && this._claimInfo.chestSlot !== null) {
            this._waitingForChest = true;
            this._queueSlotClick(this._claimInfo.chestSlot);
            this._claimInfo.chestSlot = null;
            this.setState('CLAIMING_KEY_CHEST');
            return;
        }

        const chestData = [];
        const maxScan = Math.min(27, snap.size);
        for (let i = 0; i < maxScan; i++) {
            const item = snap.items[i];
            if (!item) continue;
            const parsed = CroesusPrices.parseChestItem(item, i, this.useSellOrder);
            if (!parsed) continue;
            if (!parsed.ok) {
                this.message('&eSkipped ' + parsed.chestName + ' Chest: &7' + parsed.error);
                v6Log('AutoCroesus', 'skip run parse error: ' + parsed.error);
                if (this._claimInfo) {
                    this._skippedIndexes.add(this._claimInfo.runSlot + (this._claimInfo.page - 1) * 54);
                    this._claimInfo = null;
                    this._queueSlotClick(30); // Go Back arrow
                }
                return;
            }
            chestData.push(parsed);
        }

        if (chestData.length === 0) return;
        sortChestData(chestData);
        this._currChestData = chestData;

        if (this.dryRun) {
            this.setState('DRY_RUN');
            return;
        }

        // Kismet Feather check on Bedrock Chest
        const bedrock = chestData.find((c) => c.chestName === 'Bedrock') || null;
        const kismetFloors = this._getKismetFloorList();
        if (
            this.useKismets &&
            this._canKismet &&
            bedrock &&
            !bedrock.hasAlwaysBuy &&
            this._claimInfo &&
            !this._claimInfo.skipKismet &&
            kismetFloors.includes(this._claimInfo.floor) &&
            bedrock.profit < this.kismetMinProfitK * 1000
        ) {
            this.message('&dRerolling Bedrock Chest &7(' + formatCoins(bedrock.profit) + ' < ' + formatCoins(this.kismetMinProfitK * 1000) + ')...');
            this._tryingKismet = true;
            this._waitingForChest = true;
            this._queueSlotClick(bedrock.slot);
            this.setState('KISMET_REROLL');
            return;
        }

        const best = chestData[0];
        this.message('&aClaiming &f' + best.chestName + ' Chest &7(profit: ' + (best.profit >= 0 ? '&a+' : '&c') + formatCoins(best.profit) + '&7)');
        this._chestsClaimed++;
        this._totalProfit += best.profit;

        // Optional Dungeon Chest Key on 2nd best chest
        if (
            this.useChestKeys &&
            chestData.length >= 2 &&
            this._claimInfo &&
            (chestData[1].hasAlwaysBuy || chestData[1].profit >= this.chestKeyMinProfitK * 1000)
        ) {
            const second = chestData[1];
            this.message('&6Queueing Chest Key on &f' + second.chestName + ' Chest &7(profit: +' + formatCoins(second.profit) + ')');
            this._claimInfo.chestSlot = second.slot;
            this._chestsClaimed++;
            this._totalProfit += second.profit;
        }

        if (this._claimInfo) {
            this._skippedIndexes.add(this._claimInfo.runSlot + (this._claimInfo.page - 1) * 54);
        }
        this._waitingForChest = true;
        this._queueSlotClick(best.slot);
        this.setState('CLAIMING_CHEST');
    }

    _handleChestGui(snap, chestName) {
        if (!this._waitingForChest || snap.size < 32) return;

        let openSlot = -1;
        let kismetSlot = -1;
        let backSlot = -1;
        for (let i = 0; i < snap.size; i++) {
            const it = snap.items[i];
            if (!it) continue;
            const n = getItemDisplayName(it).trim().toLowerCase();
            if (openSlot < 0 && n === 'open reward chest') openSlot = i;
            else if (kismetSlot < 0 && n === 'reroll chest') kismetSlot = i;
            else if (backSlot < 0 && n === 'go back') backSlot = i;
        }
        // Wait until chest items have finished populating from the server
        if (openSlot < 0 && kismetSlot < 0) return;
        this._waitingForChest = false;

        if (this._tryingKismet && chestName.toLowerCase() === 'bedrock' && this._claimInfo && !this._claimInfo.skipKismet) {
            this._tryingKismet = false;
            const kSlot = kismetSlot >= 0 ? kismetSlot : 50;
            const kismetItem = snap.items[kSlot];
            const kismetName = getItemDisplayName(kismetItem).trim().toLowerCase();
            const kismetLore = getItemLore(kismetItem).join(' ').toLowerCase();

            if (!kismetItem || kismetName !== 'reroll chest' || kismetLore.includes('bring a kismet feather')) {
                this._canKismet = false;
                this.message('&cOut of Kismet Feathers — skipping remaining Kismet floors.');
                if (this._claimInfo) {
                    this._skippedIndexes.add(this._claimInfo.runSlot + (this._claimInfo.page - 1) * 54);
                    this._claimInfo = null;
                }
                closeCurrentContainer();
                return;
            }
            if (kismetLore.includes('already rerolled')) {
                this._claimInfo.skipKismet = true;
                this._waitingForRun = true;
                this._queueSlotClick(backSlot >= 0 ? backSlot : 49); // Back to run menu
                return;
            }

            this._claimInfo.skipKismet = true;
            this._queueSlotClick(kSlot); // Click Reroll Chest
            return;
        }

        // Click Open Reward Chest button (dynamically located, fallback slot 31)
        this._queueSlotClick(openSlot >= 0 ? openSlot : 31);
        if (this._claimInfo && this._claimInfo.chestSlot === null) {
            this._claimInfo = null;
        }
    }

    _onTick() {
        if (!isWorldReady() || this._priceFetchStarted) return;

        if (!Client.isInGui()) {
            this._currChestData = null;
            this._pendingClickSlot = null;
            this._hoveredClickSlot = null;
            this._waitingForRun = false;
            this._waitingForChest = false;
            this._tryOpenCroesusNpc();
            return;
        }

        const snap = getContainerSnapshot();
        if (!snap || !snap.items || snap.size < 27) return;

        if (this._processPendingClick(snap)) return;

        const title = String(snap.title || '').trim();
        if (title === 'Croesus') {
            this._handleCroesusMainMenu(snap);
            return;
        }
        if (RUN_GUI_REGEX.test(title)) {
            this._handleRunGui(snap);
            return;
        }
        const chestMatch = title.match(CHEST_GUI_REGEX);
        if (chestMatch) {
            this._handleChestGui(snap, chestMatch[1]);
        }
    }

    _renderOverlay() {
        if (!this.showOverlay || !this._currChestData || this._currChestData.length === 0 || !Client.isInGui()) return;
        const snap = getContainerSnapshot();
        if (!snap || !RUN_GUI_REGEX.test(String(snap.title || '').trim())) return;

        const w = 230;
        // Below the HUD card if that stands in the same corner, beside it if there is too little room below.
        const corner = !Appearance.hudRight && !Appearance.hudBottom && HUDSpace.height > 0;
        const below = corner ? Appearance.hudY + HUDSpace.height + 8 : 14;
        const beside = below > screenSize().h * 0.35;
        const x = beside ? Appearance.hudX + HUDSpace.width + 8 : 14;
        const y = beside ? 14 : below;
        const rows = [];
        this._currChestData.forEach((c) => {
            rows.push({ left: c.chestName + (c.hasAlwaysBuy ? ' (take)' : ''), right: (c.profit >= 0 ? '+' : '') + formatCoins(c.profit), col: c.profit >= 0 ? THEME.success : THEME.danger, bold: true });
            c.items.slice(0, 4).forEach((it) => rows.push({ left: it.displayName, right: formatCoins(it.totalValue), col: THEME.muted }));
        });
        const most = Math.floor((screenSize().h - y - 44) / 12);
        const h = 30 + Math.min(most, rows.length) * 12;
        drawBox(x, y, w, h, RADIUS.CARD, THEME.surface, THEME.border);
        drawText('Chest profits', x + 9, y + 13, FontSizes.TITLE, THEME.text, true);
        for (let i = 0; i < Math.min(most, rows.length); i++) {
            const r = rows[i];
            const at = y + 28 + i * 12;
            drawText(cut(r.left, w - 80, FontSizes.BODY, r.bold), x + 9 + (r.bold ? 0 : 8), at, FontSizes.BODY, r.bold ? THEME.text : THEME.muted, r.bold);
            drawRight(r.right, x + w - 9, at, FontSizes.BODY, r.col, r.bold);
        }
    }

    getHudProfit() {
        const ms = Date.now() - (this.stateSince || (this.stateSince = Date.now()));
        return { total: this._totalProfit, perHour: ms > 180000 ? (this._totalProfit * 3600000) / ms : 0 };
    }
}

export const AutoCroesus = new AutoCroesusModule();
