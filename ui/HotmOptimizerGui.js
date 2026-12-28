// Interactive 2-step GUI for the Canorus HOTM Optimizer.
// Step 1: Pick your Mining Activity / Script (with Back to Launcher + Scan /hotm).
// Step 2: Pick Sub-Choices (stat focus, coins/hr, commissions/hr, ability, budget) + Live 10x7 Tree Grid & Apply.

import { scheduleTicks } from '../core/Concurrency';
import {
    ABILITY_CHOICES,
    ACTIVITIES,
    ALL_PERKS,
    OPT_MODES,
    PERKS_BY_ID,
    getSubchoicesForActivity,
} from '../modules/mining/HotmData';
import { parsePerkList } from '../modules/mining/HotmOptimizer';
import { V6Gui } from './CanorusGui';
import { drawHotmLogo } from './GameIcons';
import { Screen } from './Screen';
import {
    FontSizes,
    RADIUS,
    THEME,
    blend,
    color,
    cut,
    drawBox,
    drawCentered,
    drawCircle,
    drawRound,
    drawText,
    emitTooltip,
    getTextWidth,
} from './UiTheme';

const BODY = FontSizes.BODY;
const SMALL = Math.max(7, BODY - 1);

// Signed 32-bit Java colors (Rhino requires signed ints via UiTheme's color())
const COL_BLUE = color(0x2b6cb0);
const COL_WHITE = color(0xffffff);
const COL_WARN = color(0xf6ad55);
const COL_RED = color(0xf56565);
const COL_LOCKED_T = color(0x775555);
const COL_NODE_OFF = color(0x262930);
const COL_NODE_OVER = color(0x1c1d22);
const COL_NODE_SKIP = color(0x5a2228);
const COL_NODE_COTM_ON = color(0x7c2d2d);
const COL_NODE_COTM_OFF = color(0x3a2426);
const COL_NODE_ACT = color(0xb7791f);
const COL_NODE_ON = color(0x1f7a68);
const COL_NODE_FORCE = color(0x63b3ed);
const COL_NODE_DIM_TXT = color(0x555a66);
const COL_EMPTY = color(0xffffff, 0.08);

const ACTIVITY_DESC = {
    'Dwarven Commissions': 'Mithril & Titanium speed, Efficient Miner, commissions/hr',
    'Glacite Commissions': 'Glacite Tunnels speed, Cold Resistance, Mineshaft spawns',
    'Crystal Hollows Gemstones': 'Pristine, Gem Lover, Mining Fortune & Speed',
    'Glacite Gemstones': 'Glacite Tunnels gems, Pristine, Cold Resistance',
    'Glacite Mineshafts': 'Surveyor, Dead Man\'s Chest, Vanguard Seeker, corpses',
    'Powder Grinding': 'Mole, Great Explorer, Powder Buff',
    Excavator: 'Suspicious Scrap, No Stone Unturned, Powder Buff',
    'Scatha Mining': 'Mole, Miner\'s Blessing, Magic Find & Speed',
    'Mining Bot (Ores)': 'Mining Speed, Mining Fortune, Efficient Miner, Metal Head',
};

function fmtShort(n) {
    const v = Math.floor(Number(n) || 0);
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
    return String(v);
}

const PERK_AT = {};
for (let i = 0; i < ALL_PERKS.length; i++) {
    const p = ALL_PERKS[i];
    PERK_AT[p.tier + ':' + p.col] = p;
}

class HotmOptimizerScreen extends Screen {
    constructor() {
        super('HOTM Optimizer', 'HOTM Optimizer', 780, 470);
        this.controller = null;
        this.step = 'pick_activity'; // 'pick_activity' | 'configure'
        this.rightTab = 'Tree Grid'; // 'Tree Grid' | 'Unlock Order'
        this.confirmingApply = false;
        this.plan = null;
    }

    bindController(ctrl) {
        this.controller = ctrl;
    }

    onOpen() {
        this.step = 'pick_activity';
        this.confirmingApply = false;
        this.toTop('left_cfg');
        this.toTop('order_list');
        this.recompute();
    }

    recompute() {
        if (!this.controller) return;
        this.plan = this.controller.computePlanSilent();
        this.confirmingApply = false;
    }

    _drawChipGroup(label, items, activeItem, x, y, width, onPick) {
        drawText(label, x, y + 5, FontSizes.TITLE, THEME.text, true);
        y += 16;
        let cx = x;
        let cy = y;
        const h = 18;
        const gap = 4;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const tw = Math.ceil(getTextWidth(item, SMALL)) + 12;
            const bw = Math.min(width, Math.max(44, tw));
            if (cx + bw > x + width && cx > x) {
                cx = x;
                cy += h + gap;
            }
            const box = { x: cx, y: cy, width: bw, height: h };
            const active = item === activeItem;
            const over = this.over(box);
            const bg = active ? COL_BLUE : blend('raised', 'hover', this.fade('chip_' + label + '_' + item, over));
            drawRound(box.x, box.y, box.width, box.height, 4, bg);
            drawCentered(cut(item, bw - 6, SMALL), box.x + bw / 2, box.y + h / 2, SMALL, active ? COL_WHITE : THEME.text);
            this.hit(box, () => {
                onPick(item);
                this.recompute();
            });
            cx += bw + gap;
        }
        return cy + h + 10;
    }

    _toggleRule(perk, kind) {
        if (!this.controller || !perk || perk.id === 'mining_speed' || perk.id === 'core_of_the_mountain') return;
        const skipSet = parsePerkList(this.controller.skipPerks);
        const forceSet = parsePerkList(this.controller.forcePerks);

        if (kind === 'force') {
            if (forceSet.has(perk.id)) forceSet.delete(perk.id);
            else {
                forceSet.add(perk.id);
                skipSet.delete(perk.id);
            }
        } else {
            if (skipSet.has(perk.id)) skipSet.delete(perk.id);
            else {
                skipSet.add(perk.id);
                forceSet.delete(perk.id);
            }
        }

        const toCsv = (set) =>
            Array.from(set)
                .map((id) => (PERKS_BY_ID[id] ? PERKS_BY_ID[id].name : id))
                .join(', ');
        this.controller.setRuleLists(toCsv(skipSet), toCsv(forceSet));
        this.recompute();
    }

    _drawActivityPicker(x, y, w, h) {
        const ctrl = this.controller;
        drawText('Choose what you want to optimize your HOTM tree for:', x, y + 6, FontSizes.TITLE, THEME.text, true);
        y += 22;

        const cols = 3;
        const gap = 8;
        const cw = Math.floor((w - gap * (cols - 1)) / cols);
        const ch = 66;

        for (let i = 0; i < ACTIVITIES.length; i++) {
            const act = ACTIVITIES[i];
            const col = i % cols;
            const row = Math.floor(i / cols);
            const box = { x: x + col * (cw + gap), y: y + row * (ch + gap), width: cw, height: ch };
            const active = ctrl.activity === act;
            const over = this.over(box);
            const f = this.fade('act_' + act, over);
            const bg = active ? COL_BLUE : blend('raised', 'hover', f);
            drawRound(box.x, box.y, box.width, box.height, RADIUS.CARD, bg);

            drawHotmLogo(box.x + 10, box.y + 12, 16);
            drawText(cut(act, cw - 38, FontSizes.TITLE, true), box.x + 32, box.y + 20, FontSizes.TITLE, active ? COL_WHITE : THEME.text, true);
            drawText(cut(ACTIVITY_DESC[act] || '', cw - 20, SMALL), box.x + 10, box.y + 42, SMALL, active ? COL_WHITE : THEME.muted);
            drawText('Click to pick stat focus ->', box.x + 10, box.y + 55, SMALL, active ? COL_WHITE : THEME.accent || THEME.muted);

            this.hit(box, () => {
                ctrl.setActivity(act);
                this.step = 'configure';
                this.toTop('left_cfg');
                this.toTop('order_list');
                this.recompute();
            });
        }

        drawText('Tip: Next screen lets you pick stat priorities (All-Rounded, Coins/hr, Max Speed, Commissions/hr, Powder/hr, Pristine, Cold Res) & preview the full tree.', x, y + Math.ceil(ACTIVITIES.length / cols) * (ch + gap) + 12, SMALL, THEME.muted);
    }

    _drawTreeGrid(x, y, w, h) {
        const ctrl = this.controller;
        const plan = this.plan;
        const skipSet = parsePerkList(ctrl.skipPerks);
        const forceSet = parsePerkList(ctrl.forcePerks);
        const unlockedSet = new Set(plan ? plan.unlockOrder : []);
        const maxTier = plan ? plan.maxTier : (ctrl.scannedState ? ctrl.scannedState.tier : 10);

        const cellGap = 3;
        const labelW = 24;
        const cellW = Math.floor((w - labelW - cellGap * 6) / 7);
        const cellH = Math.floor((h - cellGap * 9) / 10);

        for (let r = 0; r < 10; r++) {
            const tier = 10 - r;
            const ry = y + r * (cellH + cellGap);
            const tierColor = tier <= maxTier ? THEME.success : COL_LOCKED_T;
            drawCentered('T' + tier, x + labelW / 2, ry + cellH / 2, SMALL, tierColor);

            for (let col = 1; col <= 7; col++) {
                const perk = PERK_AT[tier + ':' + col];
                const cx = x + labelW + (col - 1) * (cellW + cellGap);
                const box = { x: cx, y: ry, width: cellW, height: cellH };

                if (!perk) {
                    drawRound(box.x, box.y, box.width, box.height, 3, COL_EMPTY);
                    continue;
                }

                const isUnlocked = unlockedSet.has(perk.id);
                const isActiveAb = plan && plan.activeAbility === perk.id;
                const isSkipped = skipSet.has(perk.id);
                const isForced = forceSet.has(perk.id);
                const overTier = tier > maxTier;
                const over = this.over(box);

                let bg = COL_NODE_OFF;
                if (overTier) bg = COL_NODE_OVER;
                else if (isSkipped) bg = COL_NODE_SKIP;
                else if (perk.id === 'core_of_the_mountain') bg = isUnlocked ? COL_NODE_COTM_ON : COL_NODE_COTM_OFF;
                else if (isActiveAb) bg = COL_NODE_ACT;
                else if (isUnlocked) bg = COL_NODE_ON;

                if (over) drawBox(box.x, box.y, box.width, box.height, 3, bg, COL_WHITE);
                else if (isForced) drawBox(box.x, box.y, box.width, box.height, 3, bg, COL_NODE_FORCE);
                else drawRound(box.x, box.y, box.width, box.height, 3, bg);

                const lvl = plan && plan.levels ? plan.levels[perk.id] || 0 : 0;
                const shortLabel = isUnlocked
                    ? perk.isAbility
                        ? isActiveAb
                            ? 'ACT'
                            : 'BRG'
                        : perk.max > 1
                          ? String(lvl)
                          : 'ON'
                    : isSkipped
                      ? 'X'
                      : perk.name.slice(0, 3);
                const txtColor = overTier ? COL_NODE_DIM_TXT : isUnlocked || isSkipped ? COL_WHITE : THEME.muted;
                drawCentered(shortLabel, box.x + box.width / 2, box.y + box.height / 2, SMALL, txtColor);

                if (over) {
                    const status = overTier
                        ? 'Locked (Above HOTM Tier ' + maxTier + ')'
                        : isSkipped
                          ? 'SKIPPED (Right-click to unskip)'
                          : isUnlocked
                            ? perk.isAbility
                                ? isActiveAb
                                    ? 'Active Pickaxe Ability'
                                    : 'Unlocked as Bridge Ability'
                                : 'Planned Level ' + lvl + '/' + perk.max + ' (' + perk.powder + ')'
                            : 'Not Selected (' + perk.powder + ')';
                    emitTooltip('[T' + tier + '] ' + perk.name + ' — ' + status + ' | L-Click: Force-Keep, R-Click: Skip');
                }

                this.hit(
                    box,
                    (_mx, _my, button) => {
                        if (button === 0) this._toggleRule(perk, 'force');
                        else if (button === 1) this._toggleRule(perk, 'skip');
                    },
                    { any: true }
                );
            }
        }
    }

    _drawUnlockOrder(x, y, w, h) {
        const plan = this.plan;
        if (!plan || !plan.unlockOrder || plan.unlockOrder.length === 0) {
            drawCentered('Scan /hotm to compute your optimal unlock order.', x + w / 2, y + h / 2, BODY, THEME.muted);
            return;
        }
        const rowH = 21;
        const rect = { x, y, width: w, height: h };
        const start = this.list('order_list', rect, plan.unlockOrder.length * (rowH + 3));
        for (let i = 0; i < plan.unlockOrder.length; i++) {
            const id = plan.unlockOrder[i];
            const p = PERKS_BY_ID[id];
            if (!p) continue;
            const ry = start + i * (rowH + 3);
            if (ry > rect.y + rect.height || ry + rowH < rect.y) continue;

            drawRound(x + 2, ry, w - 12, rowH, 4, THEME.raised);
            const lvl = plan.levels[id] || 1;
            const tag =
                id === 'core_of_the_mountain'
                    ? 'Kept (Lv ' + lvl + ')'
                    : p.isAbility
                      ? id === plan.activeAbility
                          ? 'Active Ability'
                          : 'Bridge'
                      : 'Lv ' + lvl + '/' + p.max;
            const tagCol =
                id === 'core_of_the_mountain'
                    ? COL_RED
                    : p.isAbility
                      ? id === plan.activeAbility
                          ? COL_WARN
                          : THEME.muted
                      : THEME.success;

            drawText((i + 1) + '. [T' + p.tier + '] ' + p.name, x + 8, ry + rowH / 2, SMALL, THEME.text);
            const tw = getTextWidth(tag, SMALL);
            drawText(tag, x + w - 18 - tw, ry + rowH / 2, SMALL, tagCol);
        }
        this.endList();
    }

    draw(area) {
        const ctrl = this.controller;
        if (!ctrl) return;

        // Top-right header buttons: Back Arrow + Scan /hotm + Settings
        const backLabel = this.step === 'configure' ? '<- Activities' : '<- Launcher';
        this.button({ x: this.headerRight - 230, y: area.y - 28, width: 80, height: 19 }, backLabel, null, () => {
            if (this.step === 'configure') {
                this.step = 'pick_activity';
                this.confirmingApply = false;
            } else {
                this.close();
                if (typeof V6Gui.openLauncher === 'function') {
                    scheduleTicks(1, () => V6Gui.openLauncher(), { owner: 'HOTM Optimizer', scope: 'world' });
                }
            }
        });
        this.button({ x: this.headerRight - 144, y: area.y - 28, width: 78, height: 19 }, 'Scan /hotm', null, () => {
            this.close();
            scheduleTicks(1, () => ctrl.startFullScan(true), { owner: 'HOTM Optimizer', scope: 'world' });
        });
        this.button({ x: this.headerRight - 60, y: area.y - 28, width: 60, height: 19 }, 'Settings', null, () => {
            this.close();
            scheduleTicks(1, () => V6Gui.openToModule(ctrl.name), { owner: 'HOTM Optimizer', scope: 'world' });
        });

        const x = area.x + 14;
        const w = area.width - 28;
        let y = area.y + 2;

        // Top Scanned Stats Banner
        drawRound(x, y, w, 26, RADIUS.CARD, THEME.raised);
        const st = ctrl.scannedState;
        if (st) {
            drawCircle(x + 12, y + 13, 3, THEME.success);
            const statLine =
                'HOTM Tier ' + st.tier +
                '  |  Tokens: ' + st.totalTokens +
                '  |  COTM Lv ' + st.cotmLevel +
                '  |  Mithril: ' + fmtShort(st.totalPowder.mithril) +
                '  |  Gemstone: ' + fmtShort(st.totalPowder.gemstone) +
                '  |  Glacite: ' + fmtShort(st.totalPowder.glacite);
            drawText(cut(statLine, w - 28, SMALL), x + 22, y + 13, SMALL, THEME.text);
        } else {
            drawCircle(x + 12, y + 13, 3, COL_WARN);
            drawText('Not scanned yet — click "Scan /hotm" above to read your real Tier (1-10), tokens & powder.', x + 22, y + 13, SMALL, COL_WARN);
        }
        y += 33;

        const bodyH = area.y + area.height - y - 10;

        if (this.step === 'pick_activity') {
            this._drawActivityPicker(x, y, w, bodyH);
            return;
        }

        // Step 2: Sub-Choices on Left + Live Tree Preview & Apply on Right
        const leftW = 304;
        const rightX = x + leftW + 12;
        const rightW = w - leftW - 12;

        const leftRect = { x: x - 2, y, width: leftW + 8, height: bodyH };
        let ly = this.list('left_cfg', leftRect, 540);

        // Selected Activity header banner
        drawRound(x, ly, leftW - 8, 28, RADIUS.CONTROL, THEME.raised);
        drawHotmLogo(x + 8, ly + 6, 16);
        drawText(cut(ctrl.activity, leftW - 44, FontSizes.TITLE, true), x + 30, ly + 14, FontSizes.TITLE, THEME.text, true);
        ly += 36;

        // Sub-choices tailored specifically for the selected mining script
        const subchoices = getSubchoicesForActivity(ctrl.activity);
        drawText('Optimize For (' + ctrl.activity + ')', x, ly + 5, FontSizes.TITLE, THEME.text, true);
        ly += 16;
        for (let i = 0; i < subchoices.length; i++) {
            const sub = subchoices[i];
            const active = ctrl.priority === sub.id || ctrl.priority === sub.label;
            const rowBox = { x, y: ly, width: leftW - 8, height: 28 };
            const over = this.over(rowBox);
            const bg = active ? COL_BLUE : blend('raised', 'hover', this.fade('pr_' + ctrl.activity + '_' + sub.id, over));
            drawRound(rowBox.x, rowBox.y, rowBox.width, rowBox.height, 4, bg);
            drawText('- ' + cut(sub.label, rowBox.width - 20, SMALL, true), rowBox.x + 8, rowBox.y + 9, SMALL, active ? COL_WHITE : THEME.text, true);
            drawText(cut(sub.desc || '', rowBox.width - 18, SMALL), rowBox.x + 12, rowBox.y + 20, SMALL, active ? COL_WHITE : THEME.muted);
            if (over) emitTooltip(sub.label + ': ' + sub.desc);
            this.hit(rowBox, () => {
                ctrl.setPriority(sub.id);
                this.recompute();
            });
            ly += 31;
        }
        ly += 6;

        ly = this._drawChipGroup('Pickaxe Ability', ABILITY_CHOICES, ctrl.preferredAbility, x, ly, leftW - 8, (v) => ctrl.setPreferredAbility(v));
        ly = this._drawChipGroup('Powder Budget Mode', OPT_MODES, ctrl.mode, x, ly, leftW - 8, (v) => ctrl.setMode(v));

        const skipCount = parsePerkList(ctrl.skipPerks).size;
        const forceCount = parsePerkList(ctrl.forcePerks).size;
        drawText('Grid Rules (L-Click Force / R-Click Skip)', x, ly + 5, SMALL, THEME.text, true);
        ly += 15;
        drawText('Forced: ' + forceCount + '  |  Skipped: ' + skipCount, x, ly + 5, SMALL, THEME.muted);
        if (skipCount > 0 || forceCount > 0) {
            this.button({ x: x + leftW - 88, y: ly - 3, width: 78, height: 17 }, 'Clear Rules', null, () => {
                ctrl.setRuleLists('', '');
                this.recompute();
            });
        }
        this.endList();

        // Right Column: Live Tree Grid / Unlock Order + Apply Footer
        const tabY = y;
        const tabs = ['Tree Grid', 'Unlock Order'];
        let tx = rightX;
        for (let i = 0; i < tabs.length; i++) {
            const t = tabs[i];
            const tw = Math.ceil(getTextWidth(t, SMALL)) + 16;
            const active = this.rightTab === t;
            const box = { x: tx, y: tabY, width: tw, height: 18 };
            drawRound(box.x, box.y, box.width, box.height, 4, active ? COL_BLUE : THEME.raised);
            drawCentered(t, box.x + tw / 2, box.y + 9, SMALL, active ? COL_WHITE : THEME.muted);
            this.hit(box, () => (this.rightTab = t));
            tx += tw + 6;
        }

        if (this.plan) {
            const meta =
                'Tokens: ' + this.plan.tokensUsed + '/' + this.plan.tokenBudget +
                '  |  Ability: ' + (this.plan.activeAbility ? PERKS_BY_ID[this.plan.activeAbility].name : 'None');
            drawText(cut(meta, rightW - (tx - rightX), SMALL), tx + 6, tabY + 9, SMALL, THEME.muted);
        }

        const footerH = 44;
        const panelY = tabY + 24;
        const panelH = bodyH - 24 - footerH - 6;

        if (this.rightTab === 'Tree Grid') {
            this._drawTreeGrid(rightX, panelY, rightW, panelH);
        } else {
            this._drawUnlockOrder(rightX, panelY, rightW, panelH);
        }

        const fy = panelY + panelH + 6;
        drawRound(rightX, fy, rightW, footerH, RADIUS.CARD, THEME.raised);
        if (this.plan) {
            const pUsed =
                'Used: ' + fmtShort(this.plan.powderSpent.mithril) + ' M | ' +
                fmtShort(this.plan.powderSpent.gemstone) + ' G | ' +
                fmtShort(this.plan.powderSpent.glacite) + ' Gl';
            const pLeft =
                'Left: ' + fmtShort(this.plan.powderRemaining.mithril) + ' M | ' +
                fmtShort(this.plan.powderRemaining.gemstone) + ' G | ' +
                fmtShort(this.plan.powderRemaining.glacite) + ' Gl';
            drawText(cut(pUsed, rightW - 150, SMALL), rightX + 8, fy + 13, SMALL, THEME.text);
            drawText(cut(pLeft, rightW - 150, SMALL), rightX + 8, fy + 29, SMALL, THEME.muted);
        }

        if (ctrl.isApplying()) {
            this.button({ x: rightX + rightW - 108, y: fy + 11, width: 100, height: 22 }, 'Stop Apply', 'danger', () => {
                ctrl.stopApply('Stopped from GUI');
            });
        } else if (!this.confirmingApply) {
            this.button({ x: rightX + rightW - 114, y: fy + 11, width: 106, height: 22 }, 'Apply Build', null, () => {
                if (!ctrl.scannedState) {
                    this.close();
                    scheduleTicks(1, () => ctrl.startFullScan(true), { owner: 'HOTM Optimizer', scope: 'world' });
                    return;
                }
                this.confirmingApply = true;
            });
        } else {
            this.button({ x: rightX + rightW - 152, y: fy + 11, width: 92, height: 22 }, 'Confirm Wipe', 'danger', () => {
                const planToRun = this.plan;
                this.confirmingApply = false;
                this.close();
                scheduleTicks(1, () => ctrl.applyPlan(planToRun), { owner: 'HOTM Optimizer', scope: 'world' });
            });
            this.button({ x: rightX + rightW - 56, y: fy + 11, width: 48, height: 22 }, 'Cancel', null, () => {
                this.confirmingApply = false;
            });
        }
    }
}

export const HotmOptimizerGui = new HotmOptimizerScreen();
