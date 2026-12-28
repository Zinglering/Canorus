// Canorus HOTM Optimizer Module:
// GUI-first Heart of the Mountain optimizer with full Tier 1-10 auto-scroll scanning,
// activity + stat-focus configuration, live interactive tree preview, and safe click-by-click apply.

import {
    closeCurrentContainer,
    getChatEventText,
    getItemDisplayName,
    getItemLore,
    getItemRegistryName,
    isWorldReady,
    sendServerCommand,
    stripFormatting,
} from '../../core/Compat';
import { httpRequest, scheduleTicks } from '../../core/Concurrency';
import { getContainerSnapshot } from '../../core/GuiSession';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotmOptimizerGui } from '../../ui/HotmOptimizerGui';
import {
    ABILITY_CHOICES,
    ACTIVITIES,
    OPT_MODES,
    PERKS_BY_ID,
    PRIORITIES,
    getNextLevelCost,
    getPerkActivityScore,
    getSubchoicesForActivity,
} from './HotmData';
import { optimizeHotmTree } from './HotmOptimizer';

const NAME = 'HOTM Optimizer';
const COTM_ID = 'core_of_the_mountain';

const APPLY_STATE = {
    IDLE: 'IDLE',
    SCAN_OPEN: 'SCAN_OPEN',
    SCAN_SCROLL_UP: 'SCAN_SCROLL_UP',
    OPEN_MENU: 'OPEN_MENU',
    SCAN_BEFORE_RESET: 'SCAN_BEFORE_RESET',
    CLICK_RESET: 'CLICK_RESET',
    CONFIRM_RESET: 'CONFIRM_RESET',
    WAIT_POST_RESET: 'WAIT_POST_RESET',
    UNLOCK_PERKS: 'UNLOCK_PERKS',
    SELECT_ABILITY: 'SELECT_ABILITY',
    LEVEL_PERKS: 'LEVEL_PERKS',
};

function fmtNum(n) {
    return Math.floor(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function parseIntLoose(str) {
    const cleaned = String(str || '').replace(/,/g, '').trim();
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) ? n : 0;
}

function isHotmTitle(title) {
    const t = String(title || '').toLowerCase();
    return t.includes('heart of the mountain');
}

function isResetConfirmTitle(title) {
    const t = String(title || '').toLowerCase();
    return t.includes('reset heart of the mountain') || t.includes('confirm');
}

function inspectPerkStack(stack) {
    if (!stack) return { present: false, unlocked: false, level: 0, max: 0, selected: false, cannotAfford: false };
    const reg = String(getItemRegistryName(stack) || '').toLowerCase();
    const lore = getItemLore(stack).map((l) => stripFormatting(l));

    // In Hypixel SkyBlock HOTM, coal / coal_block is ALWAYS locked; emerald / diamond / redstone_block is ALWAYS unlocked.
    const isCoal = reg.includes('coal');
    if (isCoal) {
        return { present: true, unlocked: false, level: 0, max: 0, selected: false, cannotAfford: false, reg };
    }

    let level = 0;
    let max = 0;
    let selected = false;
    let cannotAfford = false;

    for (let i = 0; i < lore.length; i++) {
        const line = lore[i];
        const lm = line.match(/Level\s+(\d+)(?:\s*\/\s*(\d+))?/i);
        if (lm) {
            level = parseInt(lm[1], 10) || 0;
            if (lm[2]) max = parseInt(lm[2], 10) || 0;
        }
        if (/\bSELECTED\b/.test(line)) selected = true;
        if (/Cannot afford|Not enough|You don't have enough/i.test(line)) cannotAfford = true;
    }

    const loreUnlocked = lore.some((l) => /\b(ENABLED|DISABLED|MAX LEVEL|CLICK TO DISABLE|CLICK TO ENABLE|SELECTED)\b/i.test(l));
    const isUnlockedItem =
        reg.includes('emerald') ||
        reg.includes('diamond') ||
        reg.includes('redstone');
    const unlocked = isUnlockedItem || level > 0 || loreUnlocked;
    if (unlocked && level === 0 && typeof stack.getStackSize === 'function') {
        const sc = Number(stack.getStackSize()) || 0;
        if (sc >= 1) level = sc;
    }
    return { present: true, unlocked, level, max, selected, cannotAfford, reg };
}

function readVisibleRowTiers(snapshot) {
    const rowToTier = {};
    const tierToRow = {};
    let maxUnlockedTier = 0;

    if (!snapshot || !snapshot.items) return { rowToTier, tierToRow, maxUnlockedTier };

    for (let row = 0; row < 5; row++) {
        const slot = row * 9;
        const stack = snapshot.items[slot];
        if (!stack) continue;
        const name = stripFormatting(getItemDisplayName(stack));
        const reg = String(getItemRegistryName(stack) || '').toLowerCase();
        const lore = getItemLore(stack).map((l) => stripFormatting(l));

        let tier = 0;
        const nm = name.match(/Tier\s+(\d+)/i);
        if (nm) tier = parseInt(nm[1], 10) || 0;
        if (!tier && typeof stack.getStackSize === 'function') {
            tier = Number(stack.getStackSize()) || 0;
        }

        if (tier >= 1 && tier <= 10) {
            rowToTier[row] = tier;
            tierToRow[tier] = row;
            const isUnlockedPane =
                reg.includes('lime') ||
                reg.includes('green') ||
                lore.some((l) => /UNLOCKED/i.test(l) && !/NOT/i.test(l));
            if (isUnlockedPane && tier > maxUnlockedTier) {
                maxUnlockedTier = tier;
            }
        }
    }

    return { rowToTier, tierToRow, maxUnlockedTier };
}

function parseHotmMenuState(snapshot, prevState) {
    const state = Object.assign(
        {
            tier: 1,
            unspentTokens: 0,
            reimbursedTokens: 0,
            totalTokens: 0,
            unspentPowder: { mithril: 0, gemstone: 0, glacite: 0 },
            reimbursedPowder: { mithril: 0, gemstone: 0, glacite: 0 },
            totalPowder: { mithril: 0, gemstone: 0, glacite: 0 },
            cotmLevel: 0,
            resetCooldownText: null,
            lastScannedAt: Date.now(),
            source: 'menu',
        },
        prevState || {}
    );

    if (!snapshot || !snapshot.items) return state;

    const { rowToTier, maxUnlockedTier } = readVisibleRowTiers(snapshot);
    if (maxUnlockedTier > state.tier) state.tier = maxUnlockedTier;

    let foundResetButton = false;
    for (let slot = 45; slot < Math.min(54, snapshot.items.length); slot++) {
        const stack = snapshot.items[slot];
        if (!stack) continue;
        const name = stripFormatting(getItemDisplayName(stack)).toLowerCase();
        const lore = getItemLore(stack).map((l) => stripFormatting(l));

        if (name.includes('reset heart of the mountain')) {
            foundResetButton = true;
            let rTokens = 0;
            let rMithril = 0;
            let rGemstone = 0;
            let rGlacite = 0;
            let cooldown = null;

            for (let i = 0; i < lore.length; i++) {
                const line = lore[i];
                const tm = line.match(/([\d,]+)\s+Token of the Mountain/i);
                if (tm) rTokens = parseIntLoose(tm[1]);
                const mm = line.match(/([\d,]+)\s+Mithril Powder/i);
                if (mm) rMithril = parseIntLoose(mm[1]);
                const gm = line.match(/([\d,]+)\s+Gemstone Powder/i);
                if (gm) rGemstone = parseIntLoose(gm[1]);
                const glm = line.match(/([\d,]+)\s+Glacite Powder/i);
                if (glm) rGlacite = parseIntLoose(glm[1]);
                if (/cooldown|reset again in/i.test(line)) cooldown = line.trim();
            }

            state.reimbursedTokens = rTokens;
            state.reimbursedPowder = { mithril: rMithril, gemstone: rGemstone, glacite: rGlacite };
            state.resetCooldownText = cooldown;
        } else if (name.includes('heart of the mountain')) {
            for (let i = 0; i < lore.length; i++) {
                const line = lore[i];
                const tierM = line.match(/Tier\s+(\d+)/i);
                if (tierM) {
                    const parsedTier = parseInt(tierM[1], 10) || 0;
                    if (parsedTier >= 1 && parsedTier <= 10) state.tier = Math.max(state.tier, parsedTier);
                }
                const tokM = line.match(/Token of the Mountain:\s*([\d,]+)/i);
                if (tokM) state.unspentTokens = parseIntLoose(tokM[1]);
                const mm = line.match(/Mithril Powder:\s*([\d,]+)/i);
                if (mm) state.unspentPowder.mithril = parseIntLoose(mm[1]);
                const gm = line.match(/Gemstone Powder:\s*([\d,]+)/i);
                if (gm) state.unspentPowder.gemstone = parseIntLoose(gm[1]);
                const glm = line.match(/Glacite Powder:\s*([\d,]+)/i);
                if (glm) state.unspentPowder.glacite = parseIntLoose(glm[1]);
            }
        }
    }

    // When the tree is already reset, the Reset button disappears from the bottom bar -> 0 reimbursed!
    if (!foundResetButton) {
        state.reimbursedTokens = 0;
        state.reimbursedPowder = { mithril: 0, gemstone: 0, glacite: 0 };
        state.resetCooldownText = null;
    }

    for (let row = 0; row < 5; row++) {
        if (rowToTier[row] === 5) {
            const cotmStack = snapshot.items[row * 9 + 4];
            if (cotmStack) {
                const info = inspectPerkStack(cotmStack);
                const stackCount = typeof cotmStack.getStackSize === 'function' ? Number(cotmStack.getStackSize()) || 0 : 0;
                const cotmLvl = info.level || (info.unlocked ? stackCount : 0);
                if (cotmLvl > 0) state.cotmLevel = Math.max(state.cotmLevel || 0, cotmLvl);
            }
        }
    }

    state.totalTokens = Math.max(1, state.unspentTokens + state.reimbursedTokens);
    state.totalPowder = {
        mithril: state.unspentPowder.mithril + state.reimbursedPowder.mithril,
        gemstone: state.unspentPowder.gemstone + state.reimbursedPowder.gemstone,
        glacite: state.unspentPowder.glacite + state.reimbursedPowder.glacite,
    };
    state.lastScannedAt = Date.now();
    state.source = 'menu';
    return state;
}

// Inspect a perk's lore to see how Hypixel labels the +10 bulk upgrade button (Shift-Click vs Right-Click).
function detectBulkClickMode(stack) {
    if (!stack) return { shift: true, button: 'LEFT' };
    const lore = getItemLore(stack).map((l) => stripFormatting(l).toLowerCase());
    for (let i = 0; i < lore.length; i++) {
        const line = lore[i];
        if (!line.includes('10')) continue;
        if (line.includes('right-click') || line.includes('right click')) {
            return { shift: line.includes('shift'), button: 'RIGHT' };
        }
        if (line.includes('shift')) {
            return { shift: true, button: 'LEFT' };
        }
    }
    return { shift: true, button: 'LEFT' };
}

// Build a balanced 2-phase leveling schedule per powder pool:
// Phase A (Fast 10x Bulk): Round-robin +10 bulk upgrades weighted by perk importance
//   (top-priority perks get 2x (+10) per round, others 1x (+10) per round) so all perks
//   rise evenly AND fast using the 10x button.
// Phase B (Weighted Drip-Fill): Remaining 1-9 levels per perk are drip-filled evenly by importance.
function buildLevelSchedule(plan) {
    const steps = [];
    const pools = ['mithril', 'gemstone', 'glacite'];

    for (let pi = 0; pi < pools.length; pi++) {
        const pool = pools[pi];
        const entries = plan.unlockOrder
            .filter((id) => {
                const p = PERKS_BY_ID[id];
                return p && id !== COTM_ID && p.powder === pool && (plan.levels[id] || 1) > 1;
            })
            .map((id) => ({
                id,
                perk: PERKS_BY_ID[id],
                score: getPerkActivityScore(id, plan.activity, plan.priority),
                simLvl: 1,
                target: plan.levels[id] || 1,
            }))
            .sort((a, b) => b.score - a.score);

        if (entries.length === 0) continue;
        const topCutoff = Math.max(1, Math.ceil(entries.length / 3));

        // Phase A: Balanced weighted round-robin 10x bulk passes
        let anyBulk = true;
        while (anyBulk) {
            anyBulk = false;
            const roundSteps = [];
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const chunks = i < topCutoff ? 2 : 1;
                for (let c = 0; c < chunks; c++) {
                    if (e.target - e.simLvl >= 10) {
                        const nextGoal = Math.min(e.target, e.simLvl + 10);
                        roundSteps.push({ id: e.id, tier: e.perk.tier, pool, bulk10: true, goalLvl: nextGoal });
                        e.simLvl = nextGoal;
                        anyBulk = true;
                    }
                }
            }
            // Sort each round by tier ascending to minimize unnecessary scrolling while keeping balanced distribution
            roundSteps.sort((a, b) => a.tier - b.tier);
            for (let k = 0; k < roundSteps.length; k++) steps.push(roundSteps[k]);
        }

        // Phase B: Weighted drip-fill for remaining 1-9 levels
        let anyDrip = true;
        while (anyDrip) {
            anyDrip = false;
            const roundSteps = [];
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const weight = i < topCutoff ? 2 : 1;
                for (let w = 0; w < weight; w++) {
                    if (e.simLvl < e.target) {
                        e.simLvl += 1;
                        roundSteps.push({ id: e.id, tier: e.perk.tier, pool, bulk10: false, goalLvl: e.simLvl });
                        anyDrip = true;
                    }
                }
            }
            roundSteps.sort((a, b) => a.tier - b.tier);
            for (let k = 0; k < roundSteps.length; k++) steps.push(roundSteps[k]);
        }
    }

    return steps;
}

// Build residual top-up steps using the real live unspent powder read from the HOTM icon.
// Only spends residual powder on high-value perks (score >= 45) for the chosen activity/sub-choice,
// never wasting leftover powder on low-value bridge perks.
function buildResidualTopupSteps(plan, currentLevels, liveUnspentPowder, exhaustedPools) {
    const pools = ['mithril', 'gemstone', 'glacite'];
    const extraLevels = {};
    const simLevels = Object.assign({}, currentLevels);

    for (let pi = 0; pi < pools.length; pi++) {
        const pool = pools[pi];
        if (exhaustedPools[pool]) continue;
        let rem = Math.max(0, Math.floor(liveUnspentPowder[pool] || 0));
        if (rem <= 0) continue;

        const candidates = plan.unlockOrder
            .filter((id) => {
                const p = PERKS_BY_ID[id];
                if (!p || id === COTM_ID || p.powder !== pool || p.max <= 1) return false;
                // Only invest residual powder in genuinely valuable perks for this build (skip low-value bridges)
                return getPerkActivityScore(id, plan.activity, plan.priority) >= 45;
            })
            .map((id) => ({
                id,
                perk: PERKS_BY_ID[id],
                score: getPerkActivityScore(id, plan.activity, plan.priority),
                perLvl: getPerkActivityScore(id, plan.activity, plan.priority) / Math.max(1, PERKS_BY_ID[id].max),
            }));

        if (candidates.length === 0) continue;

        let guard = 0;
        while (guard++ < 500) {
            let best = null;
            let bestRatio = -1;
            let bestCost = 0;
            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                const cur = simLevels[c.id] || 1;
                if (cur >= c.perk.max) continue;
                const cost = getNextLevelCost(c.perk, cur + 1);
                if (cost <= 0 || cost > rem) continue;
                const ratio = c.perLvl / cost;
                if (ratio > bestRatio) {
                    bestRatio = ratio;
                    best = c;
                    bestCost = cost;
                }
            }
            if (!best) break;
            simLevels[best.id] = (simLevels[best.id] || 1) + 1;
            extraLevels[best.id] = simLevels[best.id];
            rem -= bestCost;
        }
    }

    const extraIds = Object.keys(extraLevels);
    if (extraIds.length === 0) return [];

    // Convert extra levels into 10x bulk + weighted drip steps starting from currentLevels
    const steps = [];
    for (let pi = 0; pi < pools.length; pi++) {
        const pool = pools[pi];
        const entries = extraIds
            .filter((id) => PERKS_BY_ID[id] && PERKS_BY_ID[id].powder === pool)
            .map((id) => ({
                id,
                perk: PERKS_BY_ID[id],
                score: getPerkActivityScore(id, plan.activity, plan.priority),
                simLvl: currentLevels[id] || 1,
                target: extraLevels[id],
            }))
            .sort((a, b) => b.score - a.score);

        if (entries.length === 0) continue;
        const topCutoff = Math.max(1, Math.ceil(entries.length / 3));

        let anyBulk = true;
        while (anyBulk) {
            anyBulk = false;
            const roundSteps = [];
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                if (e.target - e.simLvl >= 10) {
                    const nextGoal = Math.min(e.target, e.simLvl + 10);
                    roundSteps.push({ id: e.id, tier: e.perk.tier, pool, bulk10: true, goalLvl: nextGoal });
                    e.simLvl = nextGoal;
                    anyBulk = true;
                }
            }
            roundSteps.sort((a, b) => a.tier - b.tier);
            for (let k = 0; k < roundSteps.length; k++) steps.push(roundSteps[k]);
        }

        let anyDrip = true;
        while (anyDrip) {
            anyDrip = false;
            const roundSteps = [];
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const weight = i < topCutoff ? 2 : 1;
                for (let w = 0; w < weight; w++) {
                    if (e.simLvl < e.target) {
                        e.simLvl += 1;
                        roundSteps.push({ id: e.id, tier: e.perk.tier, pool, bulk10: false, goalLvl: e.simLvl });
                        anyDrip = true;
                    }
                }
            }
            roundSteps.sort((a, b) => a.tier - b.tier);
            for (let k = 0; k < roundSteps.length; k++) steps.push(roundSteps[k]);
        }
    }

    return steps;
}

class HotmOptimizerModule extends ModuleBase {
    constructor() {
        super({
            name: NAME,
            subcategory: 'Mining',
            description: 'Visual HOTM optimizer: pick your mining script & stat priority, preview your connected tree, and safely apply it.',
            tooltip: 'Click to open the HOTM Optimizer GUI.',
            theme: '#7c4dff',
            showEnabledToggle: true,
            isMacro: true,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });

        this.activity = ACTIVITIES[4];
        this.priority = PRIORITIES[0];
        this.mode = OPT_MODES[0];
        this.preferredAbility = ABILITY_CHOICES[0];
        this.skipPerks = 'Quick Forge, Subterranean Fisher';
        this.forcePerks = '';
        this.clickDelayMs = 280;
        this.hypixelApiKey = '';

        this._activityDesc = this.addDropdown('Main Activity', ACTIVITIES, 4, (_i, label) => (this.activity = label), 'Mining script/activity to optimize your HOTM tree for.');
        this._priorityDesc = this.addDropdown('Optimize For', PRIORITIES, 0, (_i, label) => (this.priority = label), 'Stat focus: Balanced, Coins/Hr, Max Speed, Commissions/XP, Powder/Hr, Pristine/Fortune, Mineshaft/Corpses, Cold Resistance.');
        this._modeDesc = this.addDropdown('Optimization Mode', OPT_MODES, 0, (_i, label) => (this.mode = label), 'Optimize for your current powder or plan a maxed end-goal.');
        this._abilityDesc = this.addDropdown('Pickaxe Ability', ABILITY_CHOICES, 0, (_i, label) => (this.preferredAbility = label), 'Choose which single pickaxe ability to prioritize.');
        this._skipDesc = this.addTextInput('Skip Perks', this.skipPerks, (v) => (this.skipPerks = v), 'Comma-separated perks to ban.');
        this._forceDesc = this.addTextInput('Force-Keep Perks', this.forcePerks, (v) => (this.forcePerks = v), 'Comma-separated utility perks to always include.');
        this.addSlider('Click Delay (ms)', 180, 900, 280, (v) => (this.clickDelayMs = v), 'Fast click interval (auto-pauses 5s if Hypixel throttles).');
        this.addTextInput('Hypixel API Key', '', (v) => (this.hypixelApiKey = v), 'Optional API key for offline planning via /hotmopt api <username>.');

        this.scannedState = null;
        this.lastPlan = null;
        this._applyState = APPLY_STATE.IDLE;
        this._applyCtx = null;
        this._scanReopenGui = false;
        this._scanScrollSteps = 0;
        this._nextActionAt = 0;
        this._passiveScanTick = 0;

        HotmOptimizerGui.bindController(this);

        register('tick', () => this._onTick(Date.now()));
        register('chat', (event) => this._onChat(event));
        register('command', (sub, arg1) => this._handleCommand(sub, arg1)).setName('hotmopt');
    }

    _onChat(event) {
        if (!this.isApplying() || !this._applyCtx) return;
        let raw = getChatEventText(event);
        if (!raw) {
            try {
                raw = ChatLib.removeFormatting(ChatLib.getChatMessage(event) || '');
            } catch (e) {}
        }
        if (!raw) return;
        const msg = String(raw).toLowerCase();

        if (msg.includes('menu has been throttled') || msg.includes('please slow down')) {
            const now = Date.now();
            // Only log & extend once per throttle burst — true 5.0s pause so throttle fully clears, then back to fast clicks!
            if (now >= (this._applyCtx.throttledUntil || 0) - 500) {
                this._applyCtx.throttledUntil = now + 5200;
                this._nextActionAt = Math.max(this._nextActionAt, this._applyCtx.throttledUntil);
                this._applyCtx.retries = 0;
                this.message('&eMenu throttled — pausing 5.2s, then resuming fast clicks...');
            }
        } else if (msg.includes('already purchased this')) {
            this._applyCtx.alreadyPurchased = true;
            this._applyCtx.retries = 0;
        } else if (msg.includes("don't have enough") && msg.includes('powder')) {
            if (msg.includes('mithril')) this._applyCtx.exhaustedPools.mithril = true;
            else if (msg.includes('gemstone')) this._applyCtx.exhaustedPools.gemstone = true;
            else if (msg.includes('glacite')) this._applyCtx.exhaustedPools.glacite = true;
            this._applyCtx.retries = 0;
        }
    }

    // ---- GUI controller setters (persist cleanly to ConfigStore via setting descriptors) ----
    setActivity(label) {
        const idx = ACTIVITIES.indexOf(label);
        if (idx >= 0) this._activityDesc.setValue(idx);
        const subs = getSubchoicesForActivity(this.activity);
        if (!subs.some((s) => s.id === this.priority || s.label === this.priority)) {
            this.priority = subs[0] ? subs[0].id : 'Balanced';
        }
    }

    setPriority(label) {
        this.priority = String(label || 'Balanced');
        const idx = PRIORITIES.indexOf(this.priority);
        if (idx >= 0) this._priorityDesc.setValue(idx);
    }

    setMode(label) {
        const idx = OPT_MODES.indexOf(label);
        if (idx >= 0) this._modeDesc.setValue(idx);
    }

    setPreferredAbility(label) {
        const idx = ABILITY_CHOICES.indexOf(label);
        if (idx >= 0) this._abilityDesc.setValue(idx);
    }

    setRuleLists(skipCsv, forceCsv) {
        this._skipDesc.setValue(String(skipCsv || ''));
        this._forceDesc.setValue(String(forceCsv || ''));
    }

    isApplying() {
        return (
            this._applyState !== APPLY_STATE.IDLE &&
            this._applyState !== APPLY_STATE.SCAN_OPEN &&
            this._applyState !== APPLY_STATE.SCAN_SCROLL_UP
        );
    }

    openGui() {
        HotmOptimizerGui.open();
    }

    computePlanSilent() {
        const st = this.scannedState || {
            tier: 10,
            totalTokens: 21,
            cotmLevel: 10,
            totalPowder: { mithril: 0, gemstone: 0, glacite: 0 },
        };
        const plan = optimizeHotmTree({
            maxTier: st.tier,
            tokenBudget: st.totalTokens,
            cotmLevel: st.cotmLevel,
            powder: st.totalPowder,
            activity: this.activity,
            priority: this.priority,
            mode: this.mode,
            preferredAbility: this.preferredAbility,
            bannedPerks: this.skipPerks,
            forcedPerks: this.forcePerks,
        });
        this.lastPlan = plan;
        return plan;
    }

    startFullScan(reopenGui) {
        this._scanReopenGui = reopenGui !== false;
        this._scanScrollSteps = 0;
        this._applyState = APPLY_STATE.SCAN_OPEN;
        this._nextActionAt = 0;
        // Reset scanned tier before full scan so we always measure accurately from 1..10
        if (this.scannedState) this.scannedState.tier = 1;
        sendServerCommand('hotm');
    }

    applyPlan(plan) {
        this._startApply(plan || this.computePlanSilent());
    }

    stopApply(reason) {
        this._stopApply(reason);
    }

    onEnable() {
        // Clicking HOTM Optimizer in the Launcher opens the visual GUI (never spams chat).
        // If we haven't scanned yet, scan /hotm across all 10 tiers first and then open the GUI!
        if (!this.scannedState) {
            this.abort('opening_scan');
            this.startFullScan(true);
            return;
        }
        this.abort('opening_gui');
        scheduleTicks(1, () => HotmOptimizerGui.open(), { owner: NAME, scope: 'world' });
    }

    onDisable(reason) {
        if (this._applyState !== APPLY_STATE.IDLE && reason !== 'opening_gui' && reason !== 'opening_scan') {
            this._applyState = APPLY_STATE.IDLE;
            this._applyCtx = null;
        }
    }

    handleHotmSubcommand(sub, arg1) {
        return this._handleCommand(sub, arg1);
    }

    _handleCommand(sub, arg1) {
        const cmd = String(sub || 'gui').toLowerCase();
        if (cmd === 'stop' || cmd === 'abort' || cmd === 'cancel') {
            this._stopApply('Cancelled by user.');
            return;
        }
        if (cmd === 'scan') {
            this.startFullScan(true);
            return;
        }
        if (cmd === 'api') {
            const ign = String(arg1 || Player.getName() || '').trim();
            if (!ign) {
                this.message('&cUsage: /hotmopt api <username>');
                return;
            }
            this._fetchOfflineFromApi(ign);
            return;
        }
        if (cmd === 'confirm' || cmd === 'apply') {
            this._startApply(this.lastPlan || this.computePlanSilent());
            return;
        }
        // Default: open the visual GUI
        HotmOptimizerGui.open();
    }

    _fetchOfflineFromApi(ign) {
        this.message('&7Fetching SkyBlock HOTM data for &f' + ign + '&7...');
        httpRequest({ url: 'https://api.mojang.com/users/profiles/minecraft/' + encodeURIComponent(ign), json: true, timeout: 8000 })
            .then((mojang) => {
                if (!mojang || !mojang.id) throw new Error('Player not found on Mojang API');
                const uuid = mojang.id;
                if (!this.hypixelApiKey) {
                    throw new Error('Set "Hypixel API Key" in HOTM Optimizer settings to use offline API planning.');
                }
                return httpRequest({
                    url: 'https://api.hypixel.net/v2/skyblock/profiles?uuid=' + uuid,
                    headers: { 'API-Key': this.hypixelApiKey.trim() },
                    json: true,
                    timeout: 10000,
                }).then((res) => ({ uuid, res }));
            })
            .then(({ uuid, res }) => {
                const profiles = (res && res.profiles) || [];
                const active = profiles.find((p) => p.selected) || profiles[0];
                if (!active || !active.members || !active.members[uuid]) throw new Error('No SkyBlock profile found');
                const member = active.members[uuid];
                const mining = member.mining_core || {};
                const xp = Number(mining.experience || 0);
                const thresholds = [0, 3000, 12000, 37000, 97000, 197000, 347000, 557000, 847000, 1247000];
                let tier = 1;
                for (let t = thresholds.length - 1; t >= 0; t--) {
                    if (xp >= thresholds[t]) {
                        tier = t + 1;
                        break;
                    }
                }
                const cotmLevel = Number((mining.nodes && mining.nodes.special_0) || 0);
                const tierTokens = [0, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19][tier] || 1;
                const cotmBonus = (cotmLevel >= 1 ? 1 : 0) + (cotmLevel >= 5 ? 1 : 0) + (cotmLevel >= 7 ? 1 : 0) + (cotmLevel >= 10 ? 1 : 0);
                const mithril = Number(mining.powder_mithril || 0) + Number(mining.powder_spent_mithril || 0);
                const gemstone = Number(mining.powder_gemstone || 0) + Number(mining.powder_spent_gemstone || 0);
                const glacite = Number(mining.powder_glacite || 0) + Number(mining.powder_spent_glacite || 0);

                this.scannedState = {
                    tier,
                    unspentTokens: tierTokens + cotmBonus,
                    reimbursedTokens: 0,
                    totalTokens: tierTokens + cotmBonus,
                    unspentPowder: { mithril, gemstone, glacite },
                    reimbursedPowder: { mithril: 0, gemstone: 0, glacite: 0 },
                    totalPowder: { mithril, gemstone, glacite },
                    cotmLevel,
                    resetCooldownText: null,
                    lastScannedAt: Date.now(),
                    source: 'hypixel-api:' + ign,
                };
                HotmOptimizerGui.open();
            })
            .catch((err) => {
                this.message('&cAPI fetch failed: ' + err);
            });
    }

    _startApply(plan) {
        if (!plan || !plan.validation || !plan.validation.valid) {
            this.message('&cCannot apply an invalid plan.');
            return;
        }
        if (this.scannedState && this.scannedState.resetCooldownText) {
            this.message('&cReset is on cooldown: &f' + this.scannedState.resetCooldownText);
            return;
        }

        this._applyCtx = {
            plan,
            unlockIdx: 0,
            levelSteps: buildLevelSchedule(plan),
            levelStepIdx: 0,
            liveLevels: Object.assign({}, plan.levels),
            topupPasses: 0,
            exhaustedPools: { mithril: false, gemstone: false, glacite: false },
            throttledUntil: 0,
            lastClickedKey: null,
            retries: 0,
            startedAt: Date.now(),
            shortfalls: [],
        };
        this._applyState = APPLY_STATE.OPEN_MENU;
        this._nextActionAt = 0;
        this.message('&aApplying &e' + plan.activity + ' &7(' + plan.priority + ') &abuild... Run &c/hotmopt stop &ato abort.');
    }

    _stopApply(reason) {
        if (this._applyState !== APPLY_STATE.IDLE) {
            this._applyState = APPLY_STATE.IDLE;
            this._applyCtx = null;
            this.message('&eStopped HOTM Optimizer: &f' + (reason || 'stopped'));
        }
    }

    _onTick(now) {
        if (!isWorldReady()) return;

        if (this._applyState === APPLY_STATE.IDLE) {
            if (++this._passiveScanTick % 8 === 0) {
                const snap = getContainerSnapshot();
                if (snap && isHotmTitle(snap.title)) {
                    this.scannedState = parseHotmMenuState(snap, this.scannedState);
                }
            }
            return;
        }

        if (now < this._nextActionAt) return;

        if (this._applyState === APPLY_STATE.SCAN_OPEN || this._applyState === APPLY_STATE.SCAN_SCROLL_UP) {
            this._tickFullScan(now);
            return;
        }

        this._tickApply(now);
    }

    _tickFullScan(now) {
        const snap = getContainerSnapshot();
        if (this._applyState === APPLY_STATE.SCAN_OPEN) {
            if (snap && isHotmTitle(snap.title)) {
                this.scannedState = parseHotmMenuState(snap, this.scannedState);
                this._applyState = APPLY_STATE.SCAN_SCROLL_UP;
                this._nextActionAt = now + 220;
                return;
            }
            if (++this._scanScrollSteps > 15) {
                this._applyState = APPLY_STATE.IDLE;
                if (this._scanReopenGui) HotmOptimizerGui.open();
            } else {
                this._nextActionAt = now + 250;
            }
            return;
        }

        if (this._applyState === APPLY_STATE.SCAN_SCROLL_UP) {
            if (!snap || !isHotmTitle(snap.title)) {
                this._applyState = APPLY_STATE.IDLE;
                if (this._scanReopenGui) HotmOptimizerGui.open();
                return;
            }
            this.scannedState = parseHotmMenuState(snap, this.scannedState);
            const { rowToTier } = readVisibleRowTiers(snap);
            const visibleTiers = Object.keys(rowToTier).map((k) => rowToTier[k]);
            const maxVis = visibleTiers.length ? Math.max.apply(null, visibleTiers) : 10;

            // Keep scrolling up until Tier 10 is visible (max 4 clicks) so we detect true HOTM Tier 6..10
            if (maxVis < 10 && snap.items[8] && this._scanScrollSteps < 4) {
                this._scanScrollSteps++;
                Player.getContainer().click(8, false, 'LEFT');
                this._nextActionAt = now + 320;
                return;
            }

            // Full scan complete! Close /hotm and open our visual GUI
            this._applyState = APPLY_STATE.IDLE;
            closeCurrentContainer();
            if (this._scanReopenGui) {
                scheduleTicks(2, () => HotmOptimizerGui.open(), { owner: NAME, scope: 'world' });
            }
        }
    }

    _scrollToTier(snapshot, targetTier, now) {
        const { rowToTier, tierToRow } = readVisibleRowTiers(snapshot);
        if (tierToRow[targetTier] !== undefined) return tierToRow[targetTier];

        const visibleTiers = Object.keys(rowToTier).map((k) => rowToTier[k]);
        if (visibleTiers.length === 0) return -1;
        const maxVis = Math.max.apply(null, visibleTiers);
        const minVis = Math.min.apply(null, visibleTiers);

        const needUp = targetTier > maxVis;
        const needDown = targetTier < minVis;
        let scrollSlot = needUp ? 8 : needDown ? 53 : -1;

        // Verify the arrow is at that slot; if not, locate "Scroll Up" / "Scroll Down" dynamically
        const wantText = needUp ? 'scroll up' : 'scroll down';
        if (scrollSlot >= 0) {
            const st = snapshot.items[scrollSlot];
            const nm = st ? stripFormatting(getItemDisplayName(st)).toLowerCase() : '';
            if (!nm.includes('scroll')) {
                scrollSlot = -1;
                for (let s = 0; s < Math.min(54, snapshot.items.length); s++) {
                    const cand = snapshot.items[s];
                    if (!cand) continue;
                    if (stripFormatting(getItemDisplayName(cand)).toLowerCase().includes(wantText)) {
                        scrollSlot = s;
                        break;
                    }
                }
            }
        }

        if (scrollSlot >= 0 && snapshot.items[scrollSlot]) {
            // Right-click jumps straight to bottom (Tier 1) or top (Tier 10) in one click!
            const jumpAll = (needDown && targetTier <= 2) || (needUp && targetTier >= 9);
            Player.getContainer().click(scrollSlot, false, jumpAll ? 'RIGHT' : 'LEFT');
            this._nextActionAt = now + Math.max(this.clickDelayMs, 350);
        }
        return -1;
    }

    _tickApply(now) {
        const ctx = this._applyCtx;
        if (!ctx) {
            this._applyState = APPLY_STATE.IDLE;
            return;
        }

        const snap = getContainerSnapshot();

        if (this._applyState === APPLY_STATE.OPEN_MENU) {
            if (snap && isHotmTitle(snap.title)) {
                this.scannedState = parseHotmMenuState(snap, this.scannedState);
                this._applyState = APPLY_STATE.SCAN_BEFORE_RESET;
                this._nextActionAt = now + 250;
                return;
            }
            sendServerCommand('hotm');
            this._nextActionAt = now + 1200;
            return;
        }

        if (this._applyState === APPLY_STATE.SCAN_BEFORE_RESET) {
            if (!snap || !isHotmTitle(snap.title)) {
                this._applyState = APPLY_STATE.OPEN_MENU;
                return;
            }
            this.scannedState = parseHotmMenuState(snap, this.scannedState);
            if (this.scannedState.reimbursedTokens <= 0) {
                this._applyState = APPLY_STATE.UNLOCK_PERKS;
                this._nextActionAt = now + this.clickDelayMs;
                return;
            }
            if (this.scannedState.resetCooldownText) {
                this._stopApply('Reset on cooldown: ' + this.scannedState.resetCooldownText);
                return;
            }
            this._applyState = APPLY_STATE.CLICK_RESET;
            this._nextActionAt = now + this.clickDelayMs;
            return;
        }

        if (this._applyState === APPLY_STATE.CLICK_RESET) {
            if (!snap || !isHotmTitle(snap.title)) {
                this._applyState = APPLY_STATE.OPEN_MENU;
                return;
            }
            let resetSlot = -1;
            for (let slot = 45; slot < Math.min(54, snap.items.length); slot++) {
                const st = snap.items[slot];
                if (!st) continue;
                const nm = stripFormatting(getItemDisplayName(st)).toLowerCase();
                if (nm.includes('reset heart of the mountain') || nm.includes('reset')) {
                    resetSlot = slot;
                    break;
                }
            }
            if (resetSlot < 0) {
                this._stopApply('Could not find Reset Heart of the Mountain button in bottom bar.');
                return;
            }
            Player.getContainer().click(resetSlot, false, 'LEFT');
            this._applyState = APPLY_STATE.CONFIRM_RESET;
            this._nextActionAt = now + 500;
            return;
        }

        if (this._applyState === APPLY_STATE.CONFIRM_RESET) {
            if (!snap) {
                this._nextActionAt = now + 300;
                return;
            }
            if (isResetConfirmTitle(snap.title)) {
                for (let slot = 0; slot < snap.containerSlotCount; slot++) {
                    const st = snap.items[slot];
                    if (!st) continue;
                    const nm = stripFormatting(getItemDisplayName(st)).toLowerCase();
                    if (!nm.includes('reset heart of the mountain') && !nm.includes('confirm')) continue;
                    const reg = String(getItemRegistryName(st) || '').toLowerCase();
                    const lore = getItemLore(st).map((l) => stripFormatting(l).toLowerCase());
                    const ready = reg.includes('barrier') || lore.some((l) => l.includes('click to confirm'));
                    if (ready) {
                        Player.getContainer().click(slot, false, 'LEFT');
                        ctx.retries = 0;
                        this._applyState = APPLY_STATE.WAIT_POST_RESET;
                        this._nextActionAt = now + 900;
                        return;
                    }
                    // Still counting down ("Make sure to read!!!") — wait patiently without burning retries
                    this._nextActionAt = now + 350;
                    return;
                }
            }
            if (++ctx.retries > 30) {
                this._stopApply('Timed out waiting for Reset confirmation screen.');
            } else {
                this._nextActionAt = now + 350;
            }
            return;
        }

        if (this._applyState === APPLY_STATE.WAIT_POST_RESET) {
            if (!snap || !isHotmTitle(snap.title)) {
                sendServerCommand('hotm');
                this._nextActionAt = now + 1200;
                return;
            }
            const fresh = parseHotmMenuState(snap, this.scannedState);
            this.scannedState = fresh;
            if (fresh.reimbursedTokens === 0 && fresh.unspentTokens >= ctx.plan.tokensUsed) {
                ctx.retries = 0;
                this._applyState = APPLY_STATE.UNLOCK_PERKS;
                this._nextActionAt = now + this.clickDelayMs;
                return;
            }
            if (++ctx.retries > 12) {
                this._stopApply('Reset did not refund expected tokens (' + fresh.unspentTokens + '/' + ctx.plan.tokensUsed + ').');
            } else {
                this._nextActionAt = now + 450;
            }
            return;
        }

        if (this._applyState === APPLY_STATE.UNLOCK_PERKS) {
            if (!snap || !isHotmTitle(snap.title)) {
                this._stopApply('HOTM menu closed during perk unlocking.');
                return;
            }
            while (ctx.unlockIdx < ctx.plan.unlockOrder.length && ctx.plan.unlockOrder[ctx.unlockIdx] === COTM_ID) {
                ctx.unlockIdx++;
            }
            if (ctx.unlockIdx >= ctx.plan.unlockOrder.length) {
                ctx.retries = 0;
                this._applyState = APPLY_STATE.SELECT_ABILITY;
                this._nextActionAt = now + this.clickDelayMs;
                return;
            }

            const perkId = ctx.plan.unlockOrder[ctx.unlockIdx];
            const perk = PERKS_BY_ID[perkId];
            const row = this._scrollToTier(snap, perk.tier, now);
            if (row < 0) return;

            const slot = row * 9 + perk.col;
            const info = inspectPerkStack(snap.items[slot]);
            if (info.unlocked || ctx.alreadyPurchased) {
                ctx.alreadyPurchased = false;
                ctx.unlockIdx++;
                ctx.retries = 0;
                ctx.throttleCount = 0;
                this._nextActionAt = now + Math.max(250, Math.floor(this.clickDelayMs * 0.6));
                return;
            }

            if (++ctx.retries > 12) {
                this._stopApply('Failed to unlock ' + perk.name + ' (server did not confirm).');
                return;
            }
            Player.getContainer().click(slot, false, 'LEFT');
            this._nextActionAt = now + Math.max(this.clickDelayMs, 260);
            return;
        }

        if (this._applyState === APPLY_STATE.SELECT_ABILITY) {
            if (!ctx.plan.activeAbility) {
                this._applyState = APPLY_STATE.LEVEL_PERKS;
                return;
            }
            if (!snap || !isHotmTitle(snap.title)) {
                this._stopApply('HOTM menu closed while selecting pickaxe ability.');
                return;
            }
            const ab = PERKS_BY_ID[ctx.plan.activeAbility];
            const row = this._scrollToTier(snap, ab.tier, now);
            if (row < 0) return;

            const slot = row * 9 + ab.col;
            const info = inspectPerkStack(snap.items[slot]);
            if (info.selected || ++ctx.retries > 5) {
                ctx.retries = 0;
                this._applyState = APPLY_STATE.LEVEL_PERKS;
                this._nextActionAt = now + this.clickDelayMs;
                return;
            }
            Player.getContainer().click(slot, false, 'RIGHT');
            this._nextActionAt = now + Math.max(this.clickDelayMs, 350);
            return;
        }

        if (this._applyState === APPLY_STATE.LEVEL_PERKS) {
            if (!snap || !isHotmTitle(snap.title)) {
                this._stopApply('HOTM menu closed during leveling.');
                return;
            }

            // Skip any remaining steps whose powder pool was already reported exhausted by Hypixel
            while (
                ctx.levelStepIdx < ctx.levelSteps.length &&
                ctx.exhaustedPools[ctx.levelSteps[ctx.levelStepIdx].pool]
            ) {
                ctx.levelStepIdx++;
            }

            if (ctx.levelStepIdx >= ctx.levelSteps.length) {
                // Check real live unspent powder from the HOTM icon in the bottom bar for a smart residual top-up!
                const liveState = parseHotmMenuState(snap, this.scannedState);
                this.scannedState = liveState;
                if (ctx.topupPasses < 2) {
                    const topupSteps = buildResidualTopupSteps(
                        ctx.plan,
                        ctx.liveLevels,
                        liveState.unspentPowder,
                        ctx.exhaustedPools
                    );
                    if (topupSteps.length > 0) {
                        ctx.topupPasses++;
                        ctx.levelSteps = topupSteps;
                        ctx.levelStepIdx = 0;
                        ctx.lastClickedKey = null;
                        ctx.retries = 0;
                        this.message(
                            '&bSpending residual powder on top perks &7(' +
                            fmtNum(liveState.unspentPowder.mithril) + ' M | ' +
                            fmtNum(liveState.unspentPowder.gemstone) + ' G | ' +
                            fmtNum(liveState.unspentPowder.glacite) + ' Gl)...'
                        );
                        this._nextActionAt = now + 260;
                        return;
                    }
                }

                const rem = liveState.unspentPowder;
                this.message(
                    '&aHOTM build applied & verified! &7Leftover: &2' +
                    fmtNum(rem.mithril) + ' M &7| &d' +
                    fmtNum(rem.gemstone) + ' G &7| &b' +
                    fmtNum(rem.glacite) + ' Gl'
                );
                this._applyState = APPLY_STATE.IDLE;
                this._applyCtx = null;
                return;
            }

            const step = ctx.levelSteps[ctx.levelStepIdx];
            const perk = PERKS_BY_ID[step.id];
            const row = this._scrollToTier(snap, perk.tier, now);
            if (row < 0) return;

            const slot = row * 9 + perk.col;
            const info = inspectPerkStack(snap.items[slot]);

            if (!info.unlocked) {
                ctx.levelStepIdx++;
                ctx.retries = 0;
                return;
            }
            if (info.level > 0) ctx.liveLevels[step.id] = info.level;
            if (info.level >= step.goalLvl) {
                ctx.levelStepIdx++;
                ctx.retries = 0;
                ctx.lastClickedKey = null;
                this._nextActionAt = now + 110;
                return;
            }
            if (info.cannotAfford) {
                if (step.bulk10 && step.goalLvl - info.level >= 2) {
                    // Can't afford 10x bulk click -> fall back to single-clicks for this chunk
                    step.bulk10 = false;
                    ctx.retries = 0;
                } else {
                    ctx.exhaustedPools[step.pool] = true;
                    ctx.levelStepIdx++;
                    ctx.retries = 0;
                    return;
                }
            }

            const wantBulk = step.bulk10 && step.goalLvl - info.level >= 10;
            const key = step.id + ':' + info.level + ':' + (wantBulk ? '10' : '1');
            if (ctx.lastClickedKey === key) {
                if (++ctx.retries > 4) {
                    if (step.bulk10) {
                        step.bulk10 = false;
                        ctx.retries = 0;
                        ctx.lastClickedKey = null;
                    } else {
                        ctx.levelStepIdx++;
                        ctx.retries = 0;
                        ctx.lastClickedKey = null;
                    }
                    return;
                }
            } else {
                ctx.lastClickedKey = key;
                ctx.retries = 0;
            }

            if (wantBulk) {
                const mode = detectBulkClickMode(snap.items[slot]);
                Player.getContainer().click(slot, mode.shift, mode.button);
            } else {
                Player.getContainer().click(slot, false, 'LEFT');
            }
            this._nextActionAt = now + Math.max(this.clickDelayMs, 260);
        }
    }
}

export const HotmOptimizer = new HotmOptimizerModule();
v6Log(NAME, 'Loaded HOTM Optimizer module');
