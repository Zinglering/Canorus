// The one card on the screen while a macro runs: its name, what it is doing, what it earns. A macro can hand in its own words and numbers:
//   getHudStatus()  -> text, instead of the name of its state
//   getHudProfit()  -> { total, perHour }, instead of what the tracker sees
//   getHudMetrics(elapsedMs) -> [{ label, value }], further rows; counts in it go back to 0 in onNewSession()
// Where it stands, how big and how see-through it is belongs to the look: Appearance in ui/UiTheme.js, moved with ui/HudEditor.js.

import { isWorldReady } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { MovementController } from '../../core/Navigation';
import { MacroStatsTracker, formatEta, formatShortNum } from '../../services/MacroStatsTracker';
import { ServerInfo } from '../../services/ServerInfo';
import { WorldInfo } from '../../services/WorldInfo';
import { HUDSpace } from '../../ui/HudSpace';
import { Appearance, FontSizes, RADIUS, THEME, clamp, cut, drawCentered, drawRight, drawRound, drawText, faded, getTextWidth, screenSize } from '../../ui/UiTheme';
import { Scheduler } from '../other/MacroScheduler';

const PAD = 9;
const ROW = 12;
const BODY = FontSizes.BODY;

// A fault in one macro's numbers must not take the card down.
function ask(macro, method, arg) {
    try {
        const fn = macro && macro[method];
        return typeof fn === 'function' ? fn.call(macro, arg) : null;
    } catch (error) {
        return null;
    }
}

const words = (state) => {
    const text = String(state || 'Running').replace(/_/g, ' ').toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
};

export const hudStatus = (macro) => String(ask(macro, 'getHudStatus') || words(macro.state));

class HUDModule extends ModuleBase {
    constructor() {
        super({
            name: 'Canorus HUD',
            subcategory: 'Visuals',
            description: 'Shows the running macro, what it is doing, its profit and how long it has been going.',
            tooltip: 'Move and resize it on the Appearance page.',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.addToggle('Show Profit & XP Stats', (v) => (this.showProfitXp = !!v), 'Profit, XP, powder and what the macro itself reports.', true);
        this.addToggle('Show Sack Drops', (v) => (this.showSackDrops = !!v), 'The two best items that went into your sacks this session.', true);
        this.addToggle('Show Runtime Timer', (v) => (this.showTimer = !!v), 'How long this session has been going.', true);
        this.addToggle('Show Telemetry Footer', (v) => (this.showStats = !!v), 'Server TPS, ping and area.', true);
        this.addToggle('Compact Idle Pill', (v) => (this.showWhenIdle = !!v), 'A small line while no macro is running.', true);
        this.addToggle('Show Live Keycap Deck', (v) => (this.showKeycaps = !!v), 'The keys the macro is holding.', false);

        this.rect = { x: 0, y: 0, width: 0, height: 0 };
        this.render2D(() => this._render());
        this.toggle(true);
    }

    onDisable() {
        HUDSpace.width = HUDSpace.height = 0;
    }

    _rows(top) {
        const s = MacroStatsTracker.getSnapshot();
        const rows = [];
        const nameLower = String(top && top.name ? top.name : '').toLowerCase();
        const isMiningMacro =
            nameLower.includes('mining') ||
            nameLower.includes('gemstone') ||
            nameLower.includes('powder') ||
            nameLower.includes('commission') ||
            nameLower.includes('glacite') ||
            nameLower.includes('excavator') ||
            nameLower.includes('scatha');

        // A macro that knows its own profit is right: money that comes in inside a menu never reaches the tracker.
        const own = ask(top, 'getHudProfit');
        const total = own ? own.total : s.profitRealized;
        const perHour = own ? own.perHour : s.profitPerHour;
        if (own || total) {
            rows.push({ label: 'Profit', value: (total < 0 ? '' : '+') + formatShortNum(total), tone: total < 0 ? 'danger' : 'success' });
            rows.push({ label: 'Per hour', value: perHour ? formatShortNum(perHour) : '-' });
        }

        if (s.xpRealized > 0) {
            const skill = s.skillName && s.skillName !== 'Skill' ? s.skillName + ' XP' : 'XP';
            rows.push({ label: skill, value: '+' + formatShortNum(s.xpRealized) + (s.xpPerHour > 0 ? ' (' + formatShortNum(s.xpPerHour) + '/h)' : '') });
        }

        // 3. XP to Next Level + ETA
        if (s.xpLevelMaxed) {
            rows.push({ label: 'Next Level', value: 'Maxed' });
        } else if (s.xpToNext !== null) {
            const etaPart = s.xpEtaSec > 0 ? ' · ' + formatEta(s.xpEtaSec) : '';
            rows.push({ label: 'Next level', value: formatShortNum(s.xpToNext) + ' XP' + etaPart });
        }

        // 4. Powder / hr (shown for mining/powder macros or whenever powder is earned)
        if (s.powderTotal > 0 || nameLower.includes('powder') || isMiningMacro) {
            if (s.powderTotal > 0 || nameLower.includes('powder')) {
                const pwdRate = s.powderPerHour > 0 ? formatShortNum(s.powderPerHour) + '/h' : '--/h';
                rows.push({
                    label: s.dominantPowderLabel,
                    value: '+' + formatShortNum(s.powderTotal) + ' (' + pwdRate + ')'
                });
            }
        }

        // 5. HOTM 7 ETA (if < 7) or Next HOTM Tier ETA (7..9) when earning HOTM XP
        if (isMiningMacro) {
            if (s.hotmLevel > 0 && s.hotmLevel < 7) {
                const remStr = formatShortNum(s.hotm7Remaining) + ' XP';
                const etaStr = s.hotm7EtaSec > 0 ? formatEta(s.hotm7EtaSec) + ' (' + remStr + ')' : remStr + ' left';
                rows.push({ label: 'HOTM 7 ETA', value: etaStr });
            } else if (s.hotmLevel >= 7 && s.hotmLevel < 10 && (s.hotmSessionXp > 0 || nameLower.includes('commission'))) {
                const nextTier = s.hotmLevel + 1;
                const remStr = formatShortNum(s.hotmNextRemaining) + ' XP';
                const etaStr = s.hotmNextEtaSec > 0 ? formatEta(s.hotmNextEtaSec) + ' (' + remStr + ')' : remStr + ' left';
                rows.push({ label: 'HOTM ' + nextTier + ' ETA', value: etaStr });
            } else if (s.hotmSessionXp > 0) {
                const hotmRate = s.hotmXpPerHour > 0 ? ' (' + formatShortNum(s.hotmXpPerHour) + '/h)' : '';
                rows.push({ label: 'HOTM XP', value: '+' + formatShortNum(s.hotmSessionXp) + hotmRate });
            } else if (s.hotmLevel === 0 && nameLower.includes('commission')) {
                rows.push({ label: 'HOTM Sync', value: 'Open /hotm once', tone: 'muted' });
            }
        }

        // 6. Live Top Sack Contributions (so you can see what's going into your sacks in real time)
        if (this.showSackDrops) {
            const topSack = MacroStatsTracker.getTopSackItems(2);
            for (let i = 0; i < topSack.length; i++) {
                const it = topSack[i];
                const shortName = it.name.length > 18 ? it.name.slice(0, 17) + '…' : it.name;
                const valStr = it.value > 0 ? ' (' + formatShortNum(it.value) + ')' : '';
                rows.push({
                    label: 'Sack · ' + shortName,
                    value: '+' + formatShortNum(it.qty) + valStr, tone: 'muted',
                });
            }
        }


        const extra = ask(top, 'getHudMetrics', s.elapsedMs);
        for (let i = 0; extra && i < extra.length; i++) {
            if (extra[i] && extra[i].label && extra[i].value !== undefined) rows.push({ label: String(extra[i].label), value: String(extra[i].value), tone: extra[i].tone });
        }
        return rows;
    }

    // What there is to show right now, before any of it is drawn.
    _content() {
        const top = MacroCoordinator.getTopLevelMacro();
        const ping = Math.round(Number(ServerInfo.getPing() || 0));
        const foot = Number(ServerInfo.getTPS() || 20).toFixed(1) + ' TPS, ' + ping + ' ms, ' + String(WorldInfo.getArea() || 'SkyBlock');
        const plan = Scheduler.getHudRow();
        if (!top || !top.enabled) return { title: 'Canorus', status: plan ? plan.label + ' ' + plan.value : 'Idle', rows: [], foot: this.showStats ? foot : '', idle: true, resting: !!plan };
        const total = Math.floor(MacroStatsTracker.getSnapshot().elapsedMs / 1000);
        const two = (n) => (n < 10 ? '0' + n : String(n));
        const h = Math.floor(total / 3600);
        const time = (h ? h + ':' + two(Math.floor((total % 3600) / 60)) : Math.floor(total / 60)) + ':' + two(total % 60);
        const rows = this.showProfitXp ? this._rows(top) : [];
        if (plan) rows.push(plan);
        return { title: top.name, time: this.showTimer ? time : '', status: hudStatus(top), rows, foot: this.showStats ? foot : '' };
    }

    _innerWidth(c, keys) {
        let inner = 1;
        const fit = (w) => (inner = Math.max(inner, w));
        fit(getTextWidth(c.title, FontSizes.TITLE, true) + (c.time ? getTextWidth(c.time, BODY) + 14 : 0) + (c.idle ? getTextWidth(c.status, BODY) + 14 : 0));
        if (!c.idle) fit(Math.min(190, getTextWidth(c.status, BODY)));
        fit(getTextWidth(c.foot, BODY));
        c.rows.forEach((r) => fit(getTextWidth(r.label, BODY) + 16 + getTextWidth(r.value, BODY)));
        if (keys) fit(134);
        c.status = cut(c.status, Math.max(136, Math.ceil(inner / 8) * 8), BODY);
        return inner;
    }

    // Draws the card at its place. The editor calls this too, with `always`, so there is something to move while no macro runs.
    drawCard(always) {
        // Gathering the numbers and measuring them is the costly part; ten times a second is plenty.
        const now = Date.now();
        if (!this.content || now - this.contentAt > 100 || always) {
            this.content = this._content();
            this.contentAt = now;
            this.content.inner = 0;
        }
        const c = this.content;
        if (c.idle && !c.resting && !this.showWhenIdle && !always) {
            HUDSpace.width = HUDSpace.height = 0;
            return;
        }
        const keys = this.showKeycaps && !c.idle;
        if (!c.inner) c.inner = this._innerWidth(c, keys);
        // Steps of 8, so the edge does not tremble with every digit.
        const w = Math.max(c.idle ? 0 : 136, Math.ceil(c.inner / 8) * 8) + PAD * 2;
        const h = 8 + 13 + (c.idle ? 0 : ROW) + (c.rows.length ? c.rows.length * ROW + 5 : 0) + (c.foot ? ROW + 3 : 0) + (keys ? 32 : 0) + 6;

        const scale = Appearance.hudScale / 100;
        const screen = screenSize();
        const x = clamp(Appearance.hudRight ? screen.w - Appearance.hudX - w * scale : Appearance.hudX, 0, Math.max(0, screen.w - w * scale));
        const y = clamp(Appearance.hudBottom ? screen.h - Appearance.hudY - h * scale : Appearance.hudY, 0, Math.max(0, screen.h - h * scale));
        this.rect = { x, y, width: w * scale, height: h * scale };
        HUDSpace.width = w * scale;
        HUDSpace.height = h * scale;

        Render2D.save();
        Render2D.translate(x, y);
        Render2D.scale(scale, scale);
        const alpha = Appearance.hudOpacity / 100;
        drawRound(0, 0, w, h, RADIUS.CARD, faded('surface', alpha));
        const right = w - PAD;
        let at = 8 + 5;
        drawText(c.title, PAD, at, FontSizes.TITLE, THEME.text, true);
        if (c.time) drawRight(c.time, right, at, BODY, THEME.muted);
        if (c.idle) drawRight(c.status, right, at, BODY, THEME.muted);
        else drawText(c.status, PAD, (at += ROW + 1), BODY, THEME.accent);
        if (c.rows.length) {
            at += 5;
            for (let i = 0; i < c.rows.length; i++) {
                const r = c.rows[i];
                at += ROW;
                drawText(r.label, PAD, at, BODY, THEME.muted);
                const tone = r.tone;
                drawRight(r.value, right, at, BODY, tone === 'success' ? THEME.success : tone === 'danger' ? THEME.danger : tone === 'warning' ? THEME.warning : tone === 'muted' ? THEME.muted : THEME.text);
            }
        }
        if (c.foot) {
            at += ROW + 3;
            drawText(c.foot, PAD, at, BODY, THEME.muted);
        }
        if (keys) this._keys(PAD, at + 11);
        Render2D.restore();
    }

    _keys(x, y) {
        const k = MovementController.getInputSnapshot();
        const key = (dx, dy, w, label, on) => {
            drawRound(x + dx, y + dy, w, 12, RADIUS.CONTROL - 1, on ? THEME.accent : THEME.hover);
            drawCentered(label, x + dx + w / 2, y + dy + 6, BODY, on ? THEME.onAccent : THEME.muted);
        };
        key(18, 0, 16, 'W', k.w);
        key(0, 14, 16, 'A', k.a);
        key(18, 14, 16, 'S', k.s);
        key(36, 14, 16, 'D', k.d);
        key(60, 0, 74, 'Sneak', k.shift);
        key(60, 14, 36, 'Left', k.leftclick);
        key(98, 14, 36, 'Right', k.rightclick);
    }

    _render() {
        if (isWorldReady() && !this.editing) this.drawCard();
    }
}

export const HUD = new HUDModule();
