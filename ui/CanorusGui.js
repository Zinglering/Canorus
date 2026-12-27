// The main menu (Right-Shift or /canorus): categories, the modules of one of them, and the settings of one module. Home and Appearance take the
// whole width.

import { BaseProfile, PACING_PRESETS, PRESET_ORDER } from '../config/BaseProfile';
import { ConfigStore } from '../config/ConfigStore';
import { scheduleTicks } from '../core/Concurrency';
import { MacroCoordinator } from '../core/Lifecycle';
import { KeybindStore, createResourceTracker } from '../core/Resources';
import { FailsafeManager } from '../failsafes/FailsafeManager';
import { AlertUtils } from '../services/AlertUtils';
import { showNotification } from '../services/NotificationManager';
import { ServerInfo } from '../services/ServerInfo';
import { StreamerMode } from '../services/StreamerMode';
import { WorldInfo } from '../services/WorldInfo';
import { HUD, hudStatus } from '../modules/visuals/HUD';
import { Dropdown } from './Dropdown';
import { categoryIcon } from './GameIcons';
import { HudEditor } from './HudEditor';
import { SCHEMES, buildScheme } from './Schemes';
import { Screen, groupHeight } from './Screen';
import { Slider } from './Slider';
import { TextInput } from './TextInput';
import { Toggle } from './Toggle';
import {
    Appearance,
    FontSizes,
    RADIUS,
    THEME,
    applyAppearance,
    clamp,
    color,
    cut,
    drawCentered,
    drawCircle,
    drawRect,
    drawRound,
    drawText,
    emitTooltip,
    faded,
    getTextWidth,
    playClickSound,
    wrap
} from './UiTheme';

const BODY = FontSizes.BODY;
const ORDER = ['Mining', 'Farming', 'Foraging', 'Combat', 'Bazaar', 'Skills', 'Rift', 'Party Games', 'Murder Mystery', 'Utilities', 'Visuals', 'Other'];
const ROW = 25;
const GAP = 16;

class ActionControl {
    constructor(screen, title, label, callback) {
        Object.assign(this, { screen, title, label, callback, x: 0, y: 0, width: 100, height: 24, description: null });
    }

    draw() {
        const w = Math.max(60, getTextWidth(this.label, BODY) + 18);
        const box = { x: this.x + this.width - w, y: this.y + 3, width: w, height: 18 };
        if (this.screen.over(this)) emitTooltip(this.description);
        drawText(cut(this.title, this.width - w - 8, BODY), this.x, this.y + 12, BODY, THEME.text);
        drawRound(box.x, box.y, w, 18, RADIUS.CONTROL, this.screen.over(box) ? THEME.border : THEME.hover);
        drawCentered(this.label, box.x + w / 2, this.y + 12, BODY, THEME.text);
    }

    handleClick() {
        playClickSound();
        this.callback();
        return true;
    }
}

class MainScreen extends Screen {
    constructor() {
        super('Canorus Menu', 'Canorus', 800, 460);
        this.page = 'Home';
        this.query = '';
        this.selected = null;
        this.binding = null; // a module, or 'stop' for the emergency key
        this.controls = {};
        this.filtered = [];
        this.filterKey = '';

        this.search = new TextInput('', '', (text) => {
            this.query = String(text || '').trim().toLowerCase();
            this.toTop('modules');
        }, true);
        this.search.placeholder = 'Search';
        this.search.fill = 'surface';

        this.keys = createResourceTracker('Canorus Menu keys');
        this.keys.guiKey(
            () => this.isOpen && this.binding !== null,
            (_char, keyCode, _gui, event) => {
                const what = this.binding;
                this.binding = null;
                this.keys.deactivate();
                if (what === 'stop') {
                    const code = keyCode === Keyboard.KEY_ESCAPE ? Keyboard.KEY_NONE : keyCode;
                    this.stopKey.setKeyCode(code);
                    KeybindStore.saveKey('Canorus Emergency Stop', code);
                } else if (what) what.setToggleKey(keyCode);
                playClickSound();
                cancel(event);
                return true;
            },
            90
        );
        this.menuKey = KeybindStore.create('Canorus Menu', Keyboard.KEY_RSHIFT, 'Canorus', () => (this.isOpen ? this.close() : this.open()));
        this.stopKey = KeybindStore.create('Canorus Emergency Stop', Keyboard.KEY_NONE, 'Canorus', () => {
            MacroCoordinator.stopAllMacros('emergency_stop_key');
            if (AlertUtils.isAlerting()) AlertUtils.disableReaction();
            showNotification('Emergency stop', 'All running macros were stopped.', 'WARNING', 2500);
        });
    }

    onOpen() {
        this.binding = null;
        this.clearWidgetCache(); // profiles, commands and the setup change settings too
    }

    onClose() {
        this.binding = null;
        this.keys.deactivate();
        ConfigStore.flush();
    }

    openToModule(name) {
        const mod = MacroCoordinator.get(name);
        if (mod) {
            this.page = mod.subcategory || 'Other';
            this.selected = mod.name;
            this.search.text = this.search.value = this.query = '';
            this.toTop('modules');
            this.toTop('settings');
        }
        this.open();
    }

    // A click anywhere gives up waiting for a key, or the next letter typed would be taken for it.
    _click(mx, my, button) {
        if (this.binding !== null) {
            this.binding = null;
            this.keys.deactivate();
        }
        super._click(mx, my, button);
    }

    // After settings were changed from somewhere else: the controls take their values anew.
    clearWidgetCache() {
        this.controls = {};
    }

    _pages() {
        const mods = MacroCoordinator.getAll();
        if (this.pageCount !== mods.length) {
            this.pageCount = mods.length;
            this.counts = {};
            for (let i = 0; i < mods.length; i++) {
                const c = mods[i].subcategory || 'Other';
                this.counts[c] = (this.counts[c] || 0) + 1;
            }
            const rest = Object.keys(this.counts).filter((c) => !ORDER.includes(c)).sort();
            this.pages = ORDER.filter((c) => this.counts[c]).concat(rest);
        }
        return this.pages;
    }

    _modules() {
        const mods = MacroCoordinator.getAll();
        const key = mods.length + '|' + this.page + '|' + this.query;
        if (key === this.filterKey) return this.filtered;
        this.filterKey = key;
        const q = this.query;
        this.filtered = mods.filter((m) => (q ? (m.name + ' ' + m.subcategory + ' ' + m.description).toLowerCase().includes(q) : (m.subcategory || 'Other') === this.page));
        // A hit in the name counts more than one in the description.
        this.filtered.sort((a, b) => (q ? Number(b.name.toLowerCase().includes(q)) - Number(a.name.toLowerCase().includes(q)) : 0) || a.name.localeCompare(b.name));
        return this.filtered;
    }

    _controlsOf(mod) {
        const known = this.controls[mod.name];
        if (known && known.count === mod.settings.length) return known.list;
        const list = mod.settings
            .map((d) => {
                let w = null;
                if (d.type === 'toggle') w = new Toggle(d.title, d.value, (v) => d.setValue(v));
                else if (d.type === 'dropdown') w = new Dropdown(d.title, d.options, d.value, (i) => d.setValue(i));
                else if (d.type === 'text') w = new TextInput(d.title, d.value, (v) => d.setValue(v));
                else if (d.type === 'action') w = new ActionControl(this, d.title, d.buttonLabel || 'Open', () => d.trigger());
                else if (d.type === 'slider') {
                    w = new Slider(d.title, d.min, d.max, 0, 0, 100, 5, d.value, (v) => d.setValue(v), false);
                    if (Number.isFinite(d.decimals) && d.decimals >= 0) {
                        w.precision = Math.min(3, Math.floor(d.decimals));
                        w.step = w.precision ? Number(Math.pow(10, -w.precision).toFixed(w.precision)) : 1;
                    }
                }
                if (w) w.description = d.tooltip || null;
                return w;
            })
            .filter((w) => w);
        this.controls[mod.name] = { count: mod.settings.length, list };
        return list;
    }

    // Whatever may be dragged right now.
    widgets() {
        if (this.page === 'Appearance' && !this.query) return this.look ? this.look.all : [];
        const mod = this.selected && MacroCoordinator.get(this.selected);
        return mod ? this._controlsOf(mod) : [];
    }

    sideWidth(width) {
        return clamp(width * 0.18, 106, 138);
    }

    heading() {
        const status = Number(ServerInfo.getTPS() || 0).toFixed(1) + ' TPS, ' + Math.round(ServerInfo.getPing() || 0) + ' ms';
        const found = this.query ? this._modules().length : 0;
        return this.query ? { title: 'Search', note: found === 1 ? '1 module' : found + ' modules', taken: 0 } : { title: this.page, note: this.page === 'Home' ? (WorldInfo.getArea() || 'SkyBlock') + ', ' + status : '', taken: 0 };
    }

    draw(area) {
        const side = this.sideWidth(area.width);
        this._sidebar({ x: area.x, y: area.y, width: side, height: area.height });
        const rest = { x: area.x + side, y: area.y, width: area.width - side, height: area.height };
        if (this.query) return this._browse(rest);
        if (this.page === 'Home') return this._home(rest);
        if (this.page === 'Appearance') return this._appearance(rest);
        return this._browse(rest);
    }

    _sidebar(r) {
        const s = this.search;
        s.width = r.width - 20;
        s.height = 20;
        s.x = r.x + 10;
        s.y = r.y;
        s.draw(this.mx, this.my);
        this.hit(s.inputRect, (mx, my) => s.handleClick(mx, my), { silent: true });

        const entries = ['Home'].concat(this._pages(), ['Appearance']);
        const rect = { x: r.x, y: r.y + 28, width: r.width, height: r.height - 36 };
        let y = this.list('side', rect, entries.length * 22 + 16);
        for (let i = 0; i < entries.length; i++) {
            const name = entries[i];
            if (i === 1 || i === entries.length - 1) y += 8;
            const row = { x: r.x + 8, y, width: r.width - 16, height: 21 };
            const on = name === this.page && !this.query;
            const f = this.fade('page ' + name, this.over(row));
            if (on || f) drawRound(row.x, row.y, row.width, row.height, RADIUS.CONTROL + 1, on ? THEME.hover : faded('hover', f * 0.5));
            this.icon(categoryIcon(name), row.x + 5, y + 2.5, { dim: on ? null : 'sunk', by: 0.45 * (1 - f) });
            drawText(cut(name, row.width - 32, BODY, on), row.x + 27, y + 10.5, BODY, on || f ? THEME.text : THEME.muted, on);
            this.hit(row, () => {
                this.page = name;
                this.search.text = this.search.value = this.query = '';
                this.toTop('modules');
            });
            y += 22;
        }
        this.endList();
    }

    // ---- Modules and their settings ----
    _browse(r) {
        const mods = this._modules();
        const listWidth = clamp(r.width * 0.33, 116, 210);
        const rect = { x: r.x + 4, y: r.y, width: listWidth, height: r.height - 10 };
        if (!mods.length) {
            drawText('No module fits "' + this.query + '".', r.x + 18, r.y + 10, BODY, THEME.muted);
            return;
        }
        const picked = mods.find((m) => m.name === this.selected) || mods[0];
        const top = this.list('modules', rect, mods.length * (ROW + 1));
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            const row = { x: r.x + 10, y: top + i * (ROW + 1), width: listWidth - 14, height: ROW };
            if (row.y > rect.y + rect.height || row.y + ROW < rect.y) continue;
            const on = m === picked;
            const f = this.fade('mod ' + m.name, this.over(row));
            if (on || f) drawRound(row.x, row.y, row.width, row.height, RADIUS.CONTROL + 1, on ? THEME.hover : faded('hover', f * 0.5));
            drawText(cut(m.name, row.width - (m.enabled ? 28 : 16), BODY, on), row.x + 8, row.y + ROW / 2, BODY, on || f || m.enabled ? THEME.text : THEME.muted, on);
            if (m.enabled) drawCircle(row.x + row.width - 10, row.y + ROW / 2, 2.25, THEME.success);
            this.hit(row, () => {
                if (this.selected !== m.name) this.toTop('settings');
                this.selected = m.name;
            });
        }
        this.endList();
        if (this.selected !== picked.name) this.toTop('settings');
        this.selected = picked.name;
        const panel = { x: r.x + listWidth + 8, y: r.y, width: r.width - listWidth - 18, height: r.height - 10 };
        drawRound(panel.x, panel.y, panel.width, panel.height, RADIUS.CARD, THEME.raised);
        this._settings(picked, { x: panel.x + GAP, y: panel.y + 13, width: panel.width - GAP * 2, height: panel.height - 18 });
    }

    _settings(mod, r) {
        const canSwitch = mod.isMacro || mod.showEnabledToggle;
        let right = r.x + r.width;
        let y = r.y;
        if (canSwitch) {
            const label = mod.isMacro ? (mod.enabled ? 'Stop' : 'Start') : mod.enabled ? 'Turn off' : 'Turn on';
            right -= 58;
            this.button({ x: right, y, width: 58, height: 19 }, label, mod.enabled ? (mod.isMacro ? 'danger' : null) : 'main', () => {
                // A macro starts in the game, not in a menu.
                if (mod.isMacro && !mod.enabled) {
                    this.close();
                    scheduleTicks(1, () => mod.requestToggleFromUser(), { owner: 'Canorus Menu', scope: 'world' });
                } else mod.requestToggleFromUser();
            }, mod.enabled && !!mod.parentOwner); // started by another macro: that one has to be stopped
        }
        if (mod.hasToggleKey()) {
            const label = this.binding === mod ? 'Press a key' : 'Key: ' + mod.getToggleKeyName();
            const kw = getTextWidth(label, BODY) + 16;
            right -= kw + 5;
            this.button({ x: right, y, width: kw, height: 19 }, label, null, () => this._bind(mod));
        }
        drawText(cut(mod.name, right - r.x - 8, 12, true), r.x, y + 9.5, 12, THEME.text, true);
        y += 28;
        const about = wrap(mod.description || '', r.width, BODY).slice(0, 3);
        for (let i = 0; i < about.length; i++) drawText(about[i], r.x, y + i * 12, BODY, THEME.muted);
        y += about.length * 12 + 5;

        const list = this._controlsOf(mod);
        if (!list.length) return drawText('This module has no settings.', r.x, y + 10, BODY, THEME.muted);
        const rect = { x: r.x - 8, y, width: r.width + 18, height: r.y + r.height - y + 4 };
        this.group(list, r.x, this.list('settings', rect, groupHeight(list) + 6) + 2, r.width);
        this.endList();
        return null;
    }

    _bind(what) {
        this.binding = what;
        this.keys.activate();
    }

    // ---- Home ----
    _home(r) {
        const x = r.x + 18;
        const w = r.width - 36;
        const quick = this._quick();
        const running = MacroCoordinator.getAll().filter((m) => m.enabled && m.isMacro && !m.parentOwner);
        let y = this.list('home', { x: r.x + 6, y: r.y, width: r.width - 10, height: r.height - 8 }, this.homeHeight || 0);
        const top = y;
        y = this._now(running, x, y, w) + 24;

        this._heading('Profile', '', x, y);
        const label = (id) => PACING_PRESETS[id].label;
        const active = BaseProfile.getPresetId();
        y = this.tabs(x - 9, y + 11, PRESET_ORDER.map(label), label(active), (name) => {
            const id = PRESET_ORDER.find((p) => label(p) === name);
            BaseProfile.setPreset(id);
            this.clearWidgetCache();
            showNotification('Profile applied', name + ' now applies to turning, mining, walking and commissions.', 'SUCCESS', 3000);
        }, w + 9) + 13;
        // What the one under the mouse would be like, or else the one in use.
        const p = PACING_PRESETS[PRESET_ORDER.find((id) => label(id) === this.hoverTab) || active];
        const about = wrap(p.description, Math.min(w, 420), BODY).slice(0, 2);
        for (let i = 0; i < 2; i++) if (about[i]) drawText(about[i], x, y + i * 12, BODY, THEME.muted);
        y += 40;

        this._heading('Quick settings', '', x, y);
        y += 12;
        // Two columns where there is room, or the switches are too far from their names.
        const two = w > 440;
        const cw = two ? (w - 36) / 2 : w;
        const half = two ? Math.ceil(quick.length / 2) : quick.length;
        const tall = this.group(quick.slice(0, half), x, y, cw);
        if (two) this.group(quick.slice(half), x + cw + 36, y, cw);
        y += tall + 8;
        this.homeHeight = y - top;
        this.endList();
    }

    // What runs right now, with its numbers. Returns the y below it.
    _now(running, x, y, w) {
        const first = running[0];
        if (!first) {
            drawRound(x - 8, y, w + 16, 46, RADIUS.CARD, THEME.raised);
            drawText('Nothing is running', x + 6, y + 17, FontSizes.TITLE, THEME.text, true);
            drawText(cut('G opens the launcher anywhere in the game.', w - 100, BODY), x + 6, y + 30, BODY, THEME.muted);
            this.button({ x: x + w - 86, y: y + 13, width: 82, height: 20 }, 'Pick a macro', 'main', () => {
                this.close();
                scheduleTicks(1, () => this.openLauncher(), { owner: 'Canorus Menu', scope: 'world' });
            });
            return y + 46;
        }
        // The same words and numbers as on the HUD, twice a second.
        if (!this.now || Date.now() - this.nowAt > 500) {
            this.now = HUD._content();
            this.nowAt = Date.now();
        }
        const c = this.now;
        const cols = Math.max(2, Math.floor(w / 104));
        const rows = (c.rows || []).slice(0, cols);
        const height = (rows.length ? 84 : 46) + (running.length - 1) * 24;
        drawRound(x - 8, y, w + 16, height, RADIUS.CARD, THEME.raised);
        this.icon(categoryIcon(first.subcategory), x + 5, y + 15);
        drawText(cut(first.name, w - 140, 12, true), x + 30, y + 17, 12, THEME.text, true);
        drawText(cut(c.time ? c.time + ', ' + hudStatus(first) : hudStatus(first), w - 110, BODY), x + 30, y + 31, BODY, THEME.muted);
        this.button({ x: x + w - 60, y: y + 13, width: 56, height: 20 }, 'Stop', 'danger', () => first.requestToggleFromUser());
        rows.forEach((row, i) => {
            const cx = x + 6 + (i * (w - 6)) / cols;
            const room = w / cols - 10;
            drawText(cut(row.value, room, 11, true), cx, y + 57, 11, row.tone === 'success' ? THEME.success : row.tone === 'danger' ? THEME.danger : THEME.text, true);
            drawText(cut(row.label, room, BODY), cx, y + 70, BODY, THEME.muted);
        });
        for (let i = 1; i < running.length; i++) {
            const m = running[i];
            const mid = y + (rows.length ? 84 : 46) + (i - 1) * 24 + 8;
            drawText(cut(m.name, w - 90, BODY), x + 30, mid, BODY, THEME.text);
            this.button({ x: x + w - 60, y: mid - 9, width: 56, height: 18 }, 'Stop', null, () => m.requestToggleFromUser());
        }
        return y + height;
    }

    _heading(title, note, x, y) {
        drawText(title, x, y, FontSizes.TITLE, THEME.text, true);
        if (note) drawText(note, x + getTextWidth(title, FontSizes.TITLE, true) + 10, y, BODY, THEME.muted);
    }

    _quick() {
        if (!this.quick) {
            // Set in the module as well, which is where it is saved.
            const keep = (key, v) => {
                const mod = MacroCoordinator.get('Failsafes');
                const setting = mod && mod.settings.find((d) => d.key === key);
                if (setting) setting.setValue(v);
                delete this.controls.Failsafes;
            };
            const safe = new Toggle('Failsafes', false, (v) => {
                FailsafeManager.configure({ masterEnabled: v });
                keep('Master Failsafes', v);
            });
            safe.description = 'The main switch for everything that stops a macro when something looks wrong.';
            const streamer = new Toggle('Streamer mode', false, () => StreamerMode.toggle());
            streamer.description = 'Hides everything Canorus draws and writes in chat.';
            const focus = new Toggle('Bring the game to the front on an alert', false, (v) => {
                AlertUtils.configure({ focusWindow: v });
                keep('Focus Window on Alert', v);
            });
            this.quick = [safe, streamer, focus, new ActionControl(this, 'Emergency stop key', '', () => this._bind('stop'))];
        }
        this.quick[3].label = this.binding === 'stop' ? 'Press a key' : String(this.stopKey.getKeyName ? this.stopKey.getKeyName() : 'None');
        this.quick[0].value = FailsafeManager.getConfig().masterEnabled !== false;
        this.quick[1].value = !!StreamerMode.isEnabled();
        this.quick[2].value = !!AlertUtils.getConfig().focusWindow;
        return this.quick;
    }

    // ---- Appearance ----
    _look() {
        if (!this.look) {
            const slide = (title, min, max, key) => {
                const s = new Slider(title, min, max, 0, 0, 100, 5, Appearance[key], (v) => applyAppearance({ [key]: v }), false);
                s.key = key;
                return s;
            };
            const on = (title, note, key) => {
                const t = new Toggle(title, Appearance[key], (v) => applyAppearance({ [key]: v }));
                t.description = note;
                t.key = key;
                return t;
            };
            const hue = {
                held: false,
                set: (mx) => applyAppearance({ hue: Math.round(clamp((mx - hue.rect.x) / hue.rect.width, 0, 1) * 359) }),
                handleMouseDrag: (mx) => hue.held && hue.set(mx),
                handleMouseRelease: () => (hue.held = false),
            };
            const rows = [slide('HUD size (%)', 70, 160, 'hudScale'), slide('HUD background (%)', 0, 100, 'hudOpacity'), on('Blur the game behind menus', 'Turn this off if menus cost you frames.', 'blur'), on('Reduce motion', 'No fading and sliding.', 'calm')];
            this.look = { hue, rows, all: rows.concat(hue) };
        }
        this.look.rows.forEach((w) => {
            if (!w.dragging && !w.isTyping) w.value = Appearance[w.key];
        });
        return this.look;
    }

    _appearance(r) {
        const look = this._look();
        const x = r.x + 18;
        const w = r.width - 36;
        const names = Object.keys(SCHEMES);
        const cols = w > 460 ? 4 : 3;
        const cw = (w - (cols - 1) * 8) / cols;
        const rows = Math.ceil(names.length / cols);
        const height = 24 + rows * 58 + 26 + 40 + 24 + groupHeight(look.rows) + 40;
        let y = this.list('look', { x: r.x + 1, y: r.y + 2, width: r.width - 2, height: r.height - 4 }, height) + 6;

        this._heading('Color scheme', '', x, y + 8);
        y += 22;
        this.samples = this.samples || {};
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            const c = this.samples[name] || (this.samples[name] = buildScheme(name, -1));
            const box = { x: x + (i % cols) * (cw + 8), y: y + Math.floor(i / cols) * 58, width: cw, height: 50 };
            const on = Appearance.scheme === name;
            // Each card is painted in its own colors, so what you see is what you get.
            const edge = on ? 1.5 : this.over(box) ? 1 : 0.5;
            drawRound(box.x - edge, box.y - edge, cw + edge * 2, 50 + edge * 2, RADIUS.CARD + edge, on ? THEME.text : this.over(box) ? THEME.borderStrong : THEME.border);
            drawRound(box.x, box.y, cw, 50, RADIUS.CARD, color(c.surface));
            Render2D.drawRoundedRectVaried(box.x, box.y, 18, 50, color(c.sunk), RADIUS.CARD, 0, 0, RADIUS.CARD);
            for (let l = 0; l < 3; l++) drawRound(box.x + 5, box.y + 14 + l * 9, 8, 2.5, 1.25, color(l ? c.border : c.muted));
            drawText(cut(name, cw - 34, BODY, true), box.x + 26, box.y + 16, BODY, color(c.text), true);
            drawRound(box.x + 26, box.y + 30, 24, 8, 4, color(c.fill));
            drawRound(box.x + 54, box.y + 32.5, Math.max(8, cw - 66), 3, 1.5, color(c.border));
            this.hit(box, () => applyAppearance({ scheme: name, hue: -1 }));
        }
        y += rows * 58 + 4;

        this._heading('Accent', Appearance.hue < 0 ? 'the scheme\'s own' : 'your own', x, y + 8);
        if (Appearance.hue >= 0) this.button({ x: x + w - 110, y, width: 110, height: 17 }, 'Use the scheme\'s', null, () => applyAppearance({ hue: -1 }));
        y += 24;
        const bar = { x, y, width: w - 6, height: 9 };
        look.hue.rect = bar;
        drawRound(bar.x - 4, bar.y, 12, bar.height, 4.5, color(this._hueColor(0)));
        drawRound(bar.x + bar.width - 8, bar.y, 12, bar.height, 4.5, color(this._hueColor(355)));
        for (let i = 0; i < 72; i++) drawRect(bar.x + (i * bar.width) / 72, bar.y, bar.width / 72 + 0.3, bar.height, color(this._hueColor(i * 5)));
        if (Appearance.hue >= 0) {
            const at = bar.x + (Appearance.hue / 359) * bar.width;
            drawCircle(at, bar.y + 4.5, 7, THEME.text);
            drawCircle(at, bar.y + 4.5, 5.5, THEME.accent);
        }
        this.hit({ x: bar.x - 4, y: bar.y - 4, width: bar.width + 8, height: 17 }, (mx) => {
            look.hue.held = true;
            look.hue.set(mx);
        }, { silent: true });
        y += 24;

        this._heading('HUD and menus', '', x, y + 8);
        this.button({ x: x + w - 80, y, width: 80, height: 17 }, 'Move the HUD', null, () => {
            this.close();
            scheduleTicks(1, () => HudEditor.open(), { owner: 'Canorus Menu', scope: 'world' });
        });
        y += 20;
        this.group(look.rows, x, y + 2, w);
        this.endList();
    }

    _hueColor(hue) {
        this.hues = this.hues || {};
        return this.hues[hue] || (this.hues[hue] = buildScheme('Apple Dark', hue).accent);
    }
}

export const CanorusGui = new MainScreen();
export const V6Gui = CanorusGui;
