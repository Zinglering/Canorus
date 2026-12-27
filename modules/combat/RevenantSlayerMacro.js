// V6 RevenantSlayerMacro: Autonomous Revenant Horror Slayer macro.
// Farms Crypt Ghouls & Revenant minibosses in Hub Crypts, fights Revenant/Atoned Horror bosses
// with optional Wand Heal & Power Orb support, and auto-claims/restarts via Auto-Slayer or Maddox Batphone.

import { getChatEventText, getItemDisplayName, getItemLore, isWorldReady, moveMinecraftCursorToSlot, sendServerCommand, stripFormatting } from '../../core/Compat';
import { closeCurrentContainer, getContainerSnapshot } from '../../core/GuiSession';
import { humanTicks } from '../../core/Humanize';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotbarController, MovementController } from '../../core/Navigation';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';
import { CombatBot } from './CombatBot';
import { CRYPT_PATROL_ZONES, isInsideCrypts } from './CryptMacro';

const STATE = {
    IDLE: 'IDLE',
    CHECK_QUEST: 'CHECK_QUEST',
    SPAWNING: 'SPAWNING',
    FIGHTING_BOSS: 'FIGHTING_BOSS',
    CLAIM_AND_START: 'CLAIM_AND_START',
    WAITING_AUTO_SLAYER: 'WAITING_AUTO_SLAYER',
};

const TIER_LABELS = ['Tier I', 'Tier II', 'Tier III', 'Tier IV', 'Tier V'];
const TIER_ROMAN = ['I', 'II', 'III', 'IV', 'V'];

const SPAWN_FILTER_T1_T4 = 'Deformed Revenant, Revenant Champion, Revenant Sycophant, Golden Ghoul, Crypt Ghoul';
const SPAWN_FILTER_T5 =
    'Atoned Revenant, Atoned Champion, Deformed Revenant, Revenant Champion, Revenant Sycophant, Golden Ghoul, Crypt Ghoul';
const BOSS_FILTER = 'Revenant Horror, Atoned Horror';

function findHotbarSlotByKeywords(keywords) {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
    for (let slot = 0; slot < 9; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack) continue;
        const name = getItemDisplayName(stack).toLowerCase();
        if (!name) continue;
        for (let k = 0; k < keywords.length; k++) {
            if (name.includes(keywords[k])) return slot;
        }
    }
    return -1;
}

function hasInventoryItemByKeywords(keywords) {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return false;
    for (let slot = 0; slot < 36; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack) continue;
        const name = getItemDisplayName(stack).toLowerCase();
        if (!name) continue;
        for (let k = 0; k < keywords.length; k++) {
            if (name.includes(keywords[k])) return true;
        }
    }
    return false;
}

function extractChatClickCommand(event) {
    try {
        const msg = event && event.message ? event.message : null;
        if (!msg) return null;

        const visited = [];
        const stack = [msg];
        while (stack.length > 0 && visited.length < 40) {
            const node = stack.pop();
            if (!node) continue;
            visited.push(node);

            const style = typeof node.getStyle === 'function' ? node.getStyle() : null;
            const clickEvent = style && typeof style.getClickEvent === 'function' ? style.getClickEvent() : null;
            if (clickEvent) {
                let cmd = null;
                if (typeof clickEvent.command === 'function') cmd = String(clickEvent.command() || '');
                else if (typeof clickEvent.getValue === 'function') cmd = String(clickEvent.getValue() || '');
                else if (typeof clickEvent.value === 'function') cmd = String(clickEvent.value() || '');
                if (cmd && cmd.startsWith('/cb ')) return cmd.slice(1).trim();
            }

            if (typeof node.getSiblings === 'function') {
                const sibs = node.getSiblings();
                if (sibs) {
                    const isIdx = typeof sibs.length === 'number';
                    const len = isIdx ? sibs.length : typeof sibs.size === 'function' ? Number(sibs.size()) : 0;
                    for (let i = 0; i < len; i++) {
                        stack.push(isIdx ? sibs[i] : sibs.get(i));
                    }
                }
            }
        }
    } catch (error) {}
    return null;
}

function readSlayerScoreboardState() {
    const lines = WorldInfo.getScoreboardLines();
    if (!lines || lines.length === 0) return 'UNKNOWN';
    let hasQuest = false;
    for (let i = 0; i < lines.length; i++) {
        const clean = String(lines[i] || '')
            .replace(/[^\x20-\x7E]/g, ' ')
            .toLowerCase();
        if (clean.includes('slay the boss')) return 'BOSS_ACTIVE';
        if (clean.includes('boss slain')) return 'BOSS_SLAIN';
        if (
            clean.includes('revenant') ||
            clean.includes('zombie slayer') ||
            clean.includes('slayer quest') ||
            clean.includes('combat xp') ||
            /\(\d[\d,]*\/\d[\d,]*\)/.test(clean)
        ) {
            hasQuest = true;
        }
    }
    return hasQuest ? 'SPAWNING' : 'NONE';
}

function getPlayerHpRatio() {
    try {
        const hp = Number(Player.getHP());
        const mp = Player.asPlayerMP();
        const maxHp = mp && typeof mp.getMaxHP === 'function' ? Number(mp.getMaxHP()) : 20;
        if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return 1;
        return hp / maxHp;
    } catch (error) {
        return 1;
    }
}

class RevenantSlayerMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Revenant Slayer',
            subcategory: 'Combat',
            description: 'Does Revenant Horror quests in the Hub crypts: spawns the boss, kills it, claims it and starts the next one.',
            tooltip: 'Switches to your boss gear, wand and orb. Restarts with Auto-Slayer or Maddox.',
            theme: '#dc2626',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.bindToggleKey();

        this.tierIndex = 3; // Tier IV default
        this.autoSlayerPerk = true;
        this.spawnAttackMode = 'Melee';
        this.bossAttackMode = 'Melee';
        this.spawnWeaponSlot = 1;
        this.bossWeaponSlot = 1;
        this.autoWandHeal = true;
        this.wandSlot = 0;
        this.healHpPercent = 65;
        this.autoDeployOrb = false;
        this.orbSlot = 0;
        this.stayUnderground = true;
        this.autoWarpHub = true;
        this.notifyBoss = true;

        this._pauseTicks = 0;
        this._bossesKilled = 0;
        this._autoSlayerWaitUntil = 0;
        this._batphoneCalledAt = 0;
        this._lastGuiClickAt = 0;
        this._lastWandAt = 0;
        this._orbDeployedForBoss = false;
        this._lastAreaWarpAt = 0;
        this._outOfHubTicks = 0;
        this._noQuestTicks = 0;
        this._savedCombatFilter = null;
        this._savedCombatPriority = null;

        this.addDropdown(
            'Slayer Tier',
            TIER_LABELS,
            3,
            (idx) => {
                this.tierIndex = Math.max(0, Math.min(4, Number(idx) || 0));
            },
            'Revenant Horror tier to start via Maddox Batphone.'
        );
        this.addToggle(
            'Auto-Slayer Perk',
            (v) => (this.autoSlayerPerk = !!v),
            'Waits briefly for Hypixel Auto-Slayer after boss kill before falling back to Maddox Batphone.',
            true
        );
        this.addDropdown(
            'Spawn Attack Mode',
            ['Melee', 'Right-Click Ability'],
            0,
            (_i, lbl) => (this.spawnAttackMode = String(lbl || 'Melee')),
            'Attack mode while killing Crypt Ghouls & minibosses.'
        );
        this.addDropdown(
            'Boss Attack Mode',
            ['Melee', 'Right-Click Ability'],
            0,
            (_i, lbl) => (this.bossAttackMode = String(lbl || 'Melee')),
            'Attack mode while fighting Revenant/Atoned Horror.'
        );
        this.addSlider(
            'Spawn Weapon Slot',
            0,
            9,
            1,
            (v) => (this.spawnWeaponSlot = Math.max(0, Math.min(9, Math.floor(Number(v) || 0)))),
            'Hotbar slot (1-9) used while spawning the boss (0 = keep current).'
        );
        this.addSlider(
            'Boss Weapon Slot',
            0,
            9,
            1,
            (v) => (this.bossWeaponSlot = Math.max(0, Math.min(9, Math.floor(Number(v) || 0)))),
            'Hotbar slot (1-9) used while fighting the boss (0 = keep current).'
        );
        this.addToggle(
            'Auto Wand Heal',
            (v) => (this.autoWandHeal = !!v),
            'Uses Healing Wand when HP drops below threshold during boss fight.',
            true
        );
        this.addSlider(
            'Wand Hotbar Slot',
            0,
            9,
            0,
            (v) => (this.wandSlot = Math.max(0, Math.min(9, Math.floor(Number(v) || 0)))),
            'Hotbar slot (1-9) containing Wand of Atonement/Restoration (0 = auto-detect).'
        );
        this.addSlider(
            'Heal Below HP (%)',
            25,
            90,
            65,
            (v) => (this.healHpPercent = Math.max(25, Math.min(90, Math.floor(Number(v) || 65)))),
            'HP percentage threshold to trigger Healing Wand.'
        );
        this.addToggle(
            'Auto Deploy Power Orb',
            (v) => (this.autoDeployOrb = !!v),
            'Deploys Mana/Over/Plasmaflux Power Orb when the boss spawns.',
            false
        );
        this.addSlider(
            'Power Orb Slot',
            0,
            9,
            0,
            (v) => (this.orbSlot = Math.max(0, Math.min(9, Math.floor(Number(v) || 0)))),
            'Hotbar slot (1-9) containing Power Orb (0 = auto-detect).'
        );
        this.addToggle(
            'Stay Underground In Crypts',
            (v) => (this.stayUnderground = !!v),
            'Keeps combat inside the underground Hub Crypts (Y <= 65).',
            true
        );
        this.addToggle(
            'Auto Warp Crypts',
            (v) => (this.autoWarpHub = !!v),
            'Automatically warps back to Hub / Crypts if warped out.',
            true
        );
        this.addToggle(
            'Notify Boss Events',
            (v) => (this.notifyBoss = !!v),
            'Shows toast notifications on boss spawn & boss kill.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('chat', (event) => this._onChat(event));
        this.on('worldUnload', () => this._resetForWorldChange(45));
        this.skyblockEvent('death', () => this._resetForWorldChange(35));
    }

    onEnable() {
        this._pauseTicks = 0;
        this._bossesKilled = 0;
        this._autoSlayerWaitUntil = 0;
        this._batphoneCalledAt = 0;
        this._lastGuiClickAt = 0;
        this._lastWandAt = 0;
        this._orbDeployedForBoss = false;
        this._outOfHubTicks = 0;
        this._noQuestTicks = 0;
        this._savedCombatFilter = CombatBot.targetFilter;
        this._savedCombatPriority = Array.isArray(CombatBot.priorityKeywords) ? CombatBot.priorityKeywords.slice() : [];
        this.requestUngrab();
        this.setState(STATE.CHECK_QUEST);
        this.message('&aEnabled &7(' + TIER_LABELS[this.tierIndex] + ' | ' + (this.autoSlayerPerk ? 'Auto-Slayer' : 'Batphone') + ')');
    }

    onDisable() {
        this._stopCombat();
        if (this._savedCombatFilter !== null) {
            CombatBot.targetFilter = this._savedCombatFilter;
            this._savedCombatFilter = null;
        }
        if (this._savedCombatPriority !== null) {
            CombatBot.priorityKeywords = this._savedCombatPriority;
            this._savedCombatPriority = null;
        }
        CombatBot.setRuntimePatrolZones(null);
        CombatBot.setRuntimePatrolEnabled(null);
        CombatBot.setRuntimeAttackMode(null);
        CombatBot.setRuntimeBossMode(null);
        CombatBot.setRuntimeBoundaryCheck(null);
        this.releaseHotbar(false);
        this.releaseMovement();
        this.releaseRotation();
        this.message('&cDisabled &7(' + this._bossesKilled + ' bosses slain)');
    }

    _stopCombat() {
        if (CombatBot.enabled && CombatBot.parentOwner === this.name) {
            CombatBot.toggle(false);
        }
    }

    _resetForWorldChange(delayTicks) {
        if (!this.enabled) return;
        this._stopCombat();
        this._orbDeployedForBoss = false;
        this._batphoneCalledAt = 0;
        this._pauseTicks = Math.max(15, delayTicks || 40);
        this.setState(STATE.CHECK_QUEST);
    }

    _selectHotbarSlot(slotIdx) {
        if (slotIdx < 0 || slotIdx > 8) return false;
        if (Player.getHeldItemIndex() === slotIdx) return true;
        const tok = this._leases.hotbar || this.acquireHotbar(46);
        if (!tok) return false;
        HotbarController.selectSlot(tok, slotIdx);
        return true;
    }

    _equipWeapon(slotSetting) {
        if (slotSetting >= 1 && slotSetting <= 9) {
            this._selectHotbarSlot(slotSetting - 1);
        }
    }

    _startSpawningCombat() {
        this._orbDeployedForBoss = false;
        this.releaseHotbar(false);
        this.releaseMovement();
        this.releaseRotation();

        CombatBot.targetFilter = this.tierIndex >= 4 ? SPAWN_FILTER_T5 : SPAWN_FILTER_T1_T4;
        CombatBot.priorityKeywords =
            this.tierIndex >= 4
                ? ['atoned revenant', 'atoned champion', 'deformed revenant', 'revenant champion', 'revenant sycophant', 'golden ghoul']
                : ['deformed revenant', 'revenant champion', 'revenant sycophant', 'golden ghoul'];
        CombatBot.setRuntimePatrolZones(CRYPT_PATROL_ZONES);
        CombatBot.setRuntimePatrolEnabled(true);
        CombatBot.setRuntimeAttackMode(this.spawnAttackMode);
        CombatBot.setRuntimeBossMode(false);
        CombatBot.setRuntimeBoundaryCheck(this.stayUnderground ? isInsideCrypts : null);
        this._equipWeapon(this.spawnWeaponSlot);
        this.releaseHotbar(false);

        this.setState(STATE.SPAWNING);
        if (!CombatBot.enabled) {
            CombatBot.toggle(true, { parentOwner: this.name });
        } else {
            CombatBot.forceRescan();
        }
    }

    _startBossCombat() {
        this.releaseHotbar(false);
        this.releaseMovement();
        this.releaseRotation();

        CombatBot.targetFilter = BOSS_FILTER;
        CombatBot.priorityKeywords = ['atoned horror', 'revenant horror'];
        // Wait right at the boss spawn spot instead of patrolling away while the Horror spawns!
        CombatBot.setRuntimePatrolZones(null);
        CombatBot.setRuntimePatrolEnabled(false);
        CombatBot.setRuntimeAttackMode(this.bossAttackMode);
        CombatBot.setRuntimeBossMode(true);
        CombatBot.setRuntimeBoundaryCheck(this.stayUnderground ? isInsideCrypts : null);
        this._equipWeapon(this.bossWeaponSlot);
        this.releaseHotbar(false);

        this.setState(STATE.FIGHTING_BOSS);
        if (this.notifyBoss) {
            showNotification('Revenant Boss!', 'Boss spawned — engaging target.', 'WARNING', 3000);
        }
        if (!CombatBot.enabled) {
            CombatBot.toggle(true, { parentOwner: this.name });
        } else {
            CombatBot.forceRescan();
        }
    }

    _onChat(event) {
        if (!this.enabled) return;
        const msg = getChatEventText(event);
        if (!msg) return;
        const lower = msg.toLowerCase();

        // Auto-open Maddox Batphone menu via its [OPEN MENU] /cb <uuid> click command
        if (this.state === STATE.CLAIM_AND_START && (lower.includes('open menu') || lower.includes('maddox'))) {
            const cmd = extractChatClickCommand(event);
            if (cmd) {
                v6Log('Revenant Slayer', 'exec Maddox click cmd: /' + cmd);
                sendServerCommand(cmd);
                this._pauseTicks = humanTicks(8);
                return;
            }
        }

        if (lower.includes('nice! slayer boss slain')) {
            this._bossesKilled++;
            this._orbDeployedForBoss = false;
            if (this.notifyBoss) {
                showNotification('Boss Slain!', 'Revenant Horror defeated (' + this._bossesKilled + ' total)', 'SUCCESS', 3000);
            }
            if (this.autoSlayerPerk) {
                this._autoSlayerWaitUntil = Date.now() + 2600;
                this.setState(STATE.WAITING_AUTO_SLAYER);
            } else if (this.state !== STATE.CLAIM_AND_START) {
                this._stopCombat();
                this._batphoneCalledAt = 0;
                this.setState(STATE.CLAIM_AND_START);
            }
            return;
        }

        if (lower.includes('slayer quest complete')) {
            // Do not reset CLAIM_AND_START or double-count when claiming inside Maddox GUI
            if (this.state !== STATE.CLAIM_AND_START && this.autoSlayerPerk) {
                this._autoSlayerWaitUntil = Date.now() + 2600;
                this.setState(STATE.WAITING_AUTO_SLAYER);
            }
            return;
        }

        if (lower.includes('slayer quest started')) {
            if (Client.isInGui()) closeCurrentContainer();
            this._pauseTicks = humanTicks(6);
            this._startSpawningCombat();
            return;
        }

        if (lower.includes('slayer quest failed')) {
            this._stopCombat();
            this._orbDeployedForBoss = false;
            this._batphoneCalledAt = 0;
            this._pauseTicks = humanTicks(20);
            this.setState(STATE.CLAIM_AND_START);
        }
    }

    _ensureInHub() {
        if (!this.autoWarpHub) return true;
        const area = String(WorldInfo.getArea() || '').trim();
        if (area === 'Hub') {
            this._outOfHubTicks = 0;
            return true;
        }
        this._outOfHubTicks++;
        if (this._outOfHubTicks < 25) return false;

        this._stopCombat();
        const now = Date.now();
        if (now - this._lastAreaWarpAt > 7000) {
            this._lastAreaWarpAt = now;
            const lower = area.toLowerCase();
            if (!area || lower === 'unknown' || lower.includes('limbo') || lower.includes('lobby')) {
                this.message('&eWarped out (' + (area || 'Lobby') + ') — running /play skyblock...');
                sendServerCommand('play skyblock');
            } else {
                this.message('&eNot in Hub (' + area + ') — running /warp crypt...');
                sendServerCommand('warp crypt');
            }
            this._pauseTicks = humanTicks(45);
        }
        return false;
    }

    _tryBossSupportItems() {
        if (Client.isInGui()) return;
        const now = Date.now();

        // 1. Deploy Power Orb once per boss
        if (this.autoDeployOrb && !this._orbDeployedForBoss) {
            const slot = this.orbSlot >= 1 && this.orbSlot <= 9 ? this.orbSlot - 1 : findHotbarSlotByKeywords(['plasmaflux', 'overflux', 'mana flux', 'radiant power orb']);
            if (slot >= 0) {
                this._orbDeployedForBoss = true;
                const prev = this.bossWeaponSlot >= 1 ? this.bossWeaponSlot - 1 : Player.getHeldItemIndex();
                const tok = this._leases.hotbar || this.acquireHotbar(55);
                if (tok) {
                    HotbarController.selectSlot(tok, slot);
                    this.scheduleTicks(2, () => {
                        if (!this.enabled) return;
                        Client.rightClick();
                        this.scheduleTicks(2, () => {
                            if (!this.enabled) return;
                            if (prev >= 0 && prev < 9) HotbarController.selectSlot(tok, prev);
                            this.releaseHotbar(false);
                        });
                    });
                }
                return;
            }
        }

        // 2. Auto Wand Heal when HP < threshold
        if (this.autoWandHeal && now - this._lastWandAt > 6500) {
            const ratio = getPlayerHpRatio();
            if (ratio * 100 < this.healHpPercent) {
                const slot = this.wandSlot >= 1 && this.wandSlot <= 9 ? this.wandSlot - 1 : findHotbarSlotByKeywords(['wand of atonement', 'wand of restoration', 'wand of mending', 'wand of healing']);
                if (slot >= 0) {
                    this._lastWandAt = now;
                    const prev = this.bossWeaponSlot >= 1 ? this.bossWeaponSlot - 1 : Player.getHeldItemIndex();
                    const tok = this._leases.hotbar || this.acquireHotbar(55);
                    if (tok) {
                        HotbarController.selectSlot(tok, slot);
                        this.scheduleTicks(2, () => {
                            if (!this.enabled) return;
                            Client.rightClick();
                            this.scheduleTicks(2, () => {
                                if (!this.enabled) return;
                                if (prev >= 0 && prev < 9) HotbarController.selectSlot(tok, prev);
                                this.releaseHotbar(false);
                            });
                        });
                    }
                }
            }
        }
    }

    _hoverAndClickSlot(container, slot, title, pauseAfterTicks, now) {
        const key = title + ':' + slot;
        if (this._hoveredSlotKey !== key) {
            this._hoveredSlotKey = key;
            moveMinecraftCursorToSlot(slot);
            this._pauseTicks = 2;
            return;
        }
        this._hoveredSlotKey = null;
        moveMinecraftCursorToSlot(slot);
        container.click(slot, false, 'LEFT');
        this._lastGuiClickAt = now;
        this._pauseTicks = pauseAfterTicks;
    }

    _handleClaimAndStart() {
        const now = Date.now();
        this._stopCombat();

        // 1. Handle open Maddox / Slayer GUI
        if (Client.isInGui()) {
            const snap = getContainerSnapshot();
            if (!snap || !snap.items) return;
            if (now - this._lastGuiClickAt < 450) return;

            const title = String(snap.title || '').toLowerCase();
            const container = Player.getContainer();
            if (!container) return;

            const maxSlot = Math.min(snap.containerSlotCount || 54, snap.size);

            // Confirm screen
            if (title.includes('confirm')) {
                for (let s = 0; s < maxSlot; s++) {
                    const name = getItemDisplayName(snap.items[s]).toLowerCase();
                    if (name.includes('confirm')) {
                        this._hoverAndClickSlot(container, s, title, 10, now);
                        return;
                    }
                }
                return;
            }

            // Revenant Horror tier selection screen
            if (title.includes('revenant horror')) {
                const roman = TIER_ROMAN[this.tierIndex] || 'IV';
                const exactName = ('revenant horror ' + roman).toLowerCase();
                for (let s = 0; s < maxSlot; s++) {
                    const name = getItemDisplayName(snap.items[s]).toLowerCase().trim();
                    if (name === exactName) {
                        this._hoverAndClickSlot(container, s, title, 10, now);
                        return;
                    }
                }
                return;
            }

            // Main Slayer menu: claim completed quest first, otherwise click Revenant Horror
            if (title.includes('slayer')) {
                for (let s = 0; s < maxSlot; s++) {
                    const item = snap.items[s];
                    if (!item) continue;
                    const name = getItemDisplayName(item).toLowerCase();
                    const lore = getItemLore(item);
                    let hasClaim = name.includes('slayer quest complete');
                    if (!hasClaim && Array.isArray(lore)) {
                        for (let j = 0; j < lore.length; j++) {
                            const ll = String(lore[j] || '').toLowerCase();
                            if (ll.includes('click to collect') || ll.includes('slayer quest complete')) {
                                hasClaim = true;
                                break;
                            }
                        }
                    }
                    if (hasClaim) {
                        this._hoverAndClickSlot(container, s, title, 12, now);
                        return;
                    }
                }

                for (let s = 0; s < maxSlot; s++) {
                    const name = getItemDisplayName(snap.items[s]).toLowerCase();
                    if (name.includes('revenant horror')) {
                        this._hoverAndClickSlot(container, s, title, 10, now);
                        return;
                    }
                }
            }
            return;
        }
        this._hoveredSlotKey = null;

        // 2. If scoreboard already shows an active quest, resume immediately
        const sb = readSlayerScoreboardState();
        if (sb === 'BOSS_ACTIVE') {
            this._startBossCombat();
            return;
        }
        if (sb === 'SPAWNING') {
            this._startSpawningCombat();
            return;
        }

        // 3. Call Maddox (priority: 1) Maddox Batphone in hotbar, 2) /call maddox if Abiphone in inventory)
        if (now - this._batphoneCalledAt < 5500) return;
        const batSlot = findHotbarSlotByKeywords(['maddox', 'batphone']);
        if (batSlot >= 0) {
            if (Player.getHeldItemIndex() !== batSlot) {
                this._selectHotbarSlot(batSlot);
                this._pauseTicks = 3;
                return;
            }
            this._batphoneCalledAt = now;
            Client.rightClick();
            this._pauseTicks = humanTicks(12);
            return;
        }

        if (hasInventoryItemByKeywords(['abiphone'])) {
            this._batphoneCalledAt = now;
            sendServerCommand('call maddox');
            this._pauseTicks = humanTicks(20);
            return;
        }

        this.message('&cNo Maddox Batphone in hotbar or Abiphone in inventory — cannot call Maddox.');
        this._pauseTicks = humanTicks(80);
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            return;
        }
        if (!this._ensureInHub()) return;

        const sb = readSlayerScoreboardState();
        if (sb === 'UNKNOWN') return;

        if (this.state === STATE.CHECK_QUEST || this.state === STATE.IDLE) {
            if (sb === 'BOSS_ACTIVE') {
                this._noQuestTicks = 0;
                this._startBossCombat();
            } else if (sb === 'SPAWNING') {
                this._noQuestTicks = 0;
                this._startSpawningCombat();
            } else if (sb === 'BOSS_SLAIN') {
                this._noQuestTicks = 0;
                this._batphoneCalledAt = 0;
                this.setState(STATE.CLAIM_AND_START);
            } else {
                this._noQuestTicks++;
                if (this._noQuestTicks >= 20) {
                    this._noQuestTicks = 0;
                    this._batphoneCalledAt = 0;
                    this.setState(STATE.CLAIM_AND_START);
                }
            }
            return;
        }

        if (this.state === STATE.WAITING_AUTO_SLAYER) {
            if (sb === 'SPAWNING') {
                this._noQuestTicks = 0;
                this._startSpawningCombat();
                return;
            }
            if (sb === 'BOSS_ACTIVE') {
                this._noQuestTicks = 0;
                this._startBossCombat();
                return;
            }
            if (Date.now() >= this._autoSlayerWaitUntil) {
                this._stopCombat();
                this._batphoneCalledAt = 0;
                this.setState(STATE.CLAIM_AND_START);
            }
            return;
        }

        if (this.state === STATE.SPAWNING) {
            if (sb === 'BOSS_ACTIVE') {
                this._noQuestTicks = 0;
                this._startBossCombat();
                return;
            }
            if (sb === 'BOSS_SLAIN') {
                this._noQuestTicks = 0;
                if (this.autoSlayerPerk) {
                    this._autoSlayerWaitUntil = Date.now() + 2600;
                    this.setState(STATE.WAITING_AUTO_SLAYER);
                } else {
                    this._stopCombat();
                    this._batphoneCalledAt = 0;
                    this.setState(STATE.CLAIM_AND_START);
                }
                return;
            }
            if (sb === 'NONE') {
                // Debounce 2s (40 ticks) so brief Hypixel scoreboard flickers never falsely call Maddox
                this._noQuestTicks++;
                if (this._noQuestTicks >= 40) {
                    this._noQuestTicks = 0;
                    this._stopCombat();
                    this._batphoneCalledAt = 0;
                    this.setState(STATE.CLAIM_AND_START);
                }
                return;
            }
            this._noQuestTicks = 0;
            if (!CombatBot.enabled && !Client.isInGui()) {
                this._startSpawningCombat();
            }
            return;
        }

        if (this.state === STATE.FIGHTING_BOSS) {
            if (sb === 'BOSS_SLAIN') {
                this._orbDeployedForBoss = false;
                if (this.autoSlayerPerk) {
                    this._autoSlayerWaitUntil = Date.now() + 2600;
                    this.setState(STATE.WAITING_AUTO_SLAYER);
                } else {
                    this._stopCombat();
                    this._batphoneCalledAt = 0;
                    this.setState(STATE.CLAIM_AND_START);
                }
                return;
            }
            if (sb === 'SPAWNING') {
                this._startSpawningCombat();
                return;
            }
            this._tryBossSupportItems();
            if (!CombatBot.enabled && !Client.isInGui()) {
                this._startBossCombat();
            }
            return;
        }

        if (this.state === STATE.CLAIM_AND_START) {
            this._handleClaimAndStart();
        }
    }
}

export const RevenantSlayerMacro = new RevenantSlayerMacroModule();
