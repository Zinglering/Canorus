// The launcher (G): every macro on a card. A click starts or stops it, a right click opens its settings. The same key stops whatever runs.

import { scheduleTicks } from '../core/Concurrency';
import { MacroCoordinator } from '../core/Lifecycle';
import { KeybindStore } from '../core/Resources';
import { hudStatus } from '../modules/visuals/HUD';
import { showNotification } from '../services/NotificationManager';
import { V6Gui } from './CanorusGui';
import { categoryIcon, drawHotmLogo } from './GameIcons';
import { Screen } from './Screen';
import { FontSizes, RADIUS, THEME, blend, cut, drawCircle, drawRound, drawText, emitTooltip, getTextWidth } from './UiTheme';

const BODY = FontSizes.BODY;
const ORDER = ['Mining', 'Farming', 'Foraging', 'Combat', 'Bazaar', 'Skills', 'Rift', 'Party Games', 'Murder Mystery', 'Utilities', 'Quality of Life', 'Other'];
const CARD = 40;

class LauncherScreen extends Screen {
    constructor() {
        super('Canorus Launcher', 'Launcher', 740, 430);
        this.category = 'All';
        KeybindStore.create('Start Macro', Keyboard.KEY_G, 'Canorus', () => {
            if (this.isOpen) return this.close();
            const all = MacroCoordinator.getAll().filter((m) => m.isMacro && m.enabled);
            const running = all.some((m) => !m.parentOwner) ? all.filter((m) => !m.parentOwner) : all;
            if (!running.length) return this.open();
            MacroCoordinator.stopAllMacros('start_keybind_stop');
            return showNotification('Macro stopped', running.map((m) => m.name).join(', '), 'WARNING', 3500);
        });
    }

    onOpen() {
        this.toTop('cards');
        this.macros = MacroCoordinator.getAll()
            .filter((m) => m.isMacro)
            .sort((a, b) => a.name.localeCompare(b.name));
        const has = (c) => this.macros.some((m) => (m.subcategory || 'Other') === c);
        this.categories = ['All'].concat(ORDER.filter(has));
    }

    draw(area) {
        this.button({ x: this.headerRight - 60, y: area.y - 28, width: 60, height: 19 }, 'Settings', null, () => {
            this.close();
            scheduleTicks(1, () => V6Gui.open(), { owner: 'Canorus Launcher', scope: 'world' });
        });
        const x = area.x + 16;
        const w = area.width - 32;
        let y = area.y;

        const top = MacroCoordinator.getTopLevelMacro();
        if (top && top.enabled) {
            drawRound(x, y, w, 32, RADIUS.CARD, THEME.raised);
            drawCircle(x + 14, y + 16, 2.5, THEME.success);
            drawText(top.name, x + 24, y + 16, FontSizes.TITLE, THEME.text, true);
            const at = x + 24 + getTextWidth(top.name, FontSizes.TITLE, true) + 9;
            drawText(cut(hudStatus(top), x + w - 74 - at, BODY), at, y + 16.5, BODY, THEME.muted);
            this.button({ x: x + w - 62, y: y + 6, width: 56, height: 20 }, 'Stop', 'danger', () => MacroCoordinator.stopAllMacros('launcher_stop'));
            y += 42;
        }
        y = this.tabs(x, y, this.categories, this.category, (c) => {
            this.category = c;
            this.toTop('cards');
        }, w) + 10;

        const shown = this.macros.filter((m) => this.category === 'All' || (m.subcategory || 'Other') === this.category);
        const cols = w > 560 ? 3 : 2;
        const cw = (w - (cols - 1) * 7) / cols;
        const rect = { x: x - 2, y, width: w + 13, height: area.y + area.height - y - 24 };
        const start = this.list('cards', rect, Math.ceil(shown.length / cols) * (CARD + 7));
        for (let i = 0; i < shown.length; i++) {
            const m = shown[i];
            const box = { x: x + (i % cols) * (cw + 7), y: start + Math.floor(i / cols) * (CARD + 7), width: cw, height: CARD };
            if (box.y > rect.y + rect.height || box.y + CARD < rect.y) continue;
            const over = this.over(box);
            const f = this.fade('card ' + m.name, over);
            drawRound(box.x, box.y, cw, CARD, RADIUS.CARD, blend('raised', 'hover', f));
            if (m.name !== 'HOTM Optimizer' || !drawHotmLogo(box.x + 12, box.y + 12, 16)) {
                this.icon(categoryIcon(m.subcategory), box.x + 12, box.y + 12);
            }
            drawText(cut(m.name, cw - 48, FontSizes.TITLE, true), box.x + 38, box.y + 14.5, FontSizes.TITLE, THEME.text, true);
            const state = m.enabled ? 'Running, click to stop' : over ? 'Click to start' : m.subcategory || 'Other';
            drawText(cut(state, cw - 48, BODY), box.x + 38, box.y + 27, BODY, m.enabled ? THEME.success : THEME.muted);
            if (over) emitTooltip(m.description);
            this.hit(
                box,
                (mx, my, button) => {
                    if (button > 1 || (button === 0 && m.enabled && m.parentOwner)) return;
                    this.close();
                    // The next tick, so that nothing starts while a menu is still open.
                    scheduleTicks(1, () => (button === 1 ? V6Gui.openToModule(m.name) : m.requestToggleFromUser()), { owner: 'Canorus Launcher', scope: 'world' });
                },
                { any: true }
            );
        }
        this.endList();
        drawText('A right click opens its settings.', x, area.y + area.height - 11, BODY, THEME.muted);
    }
}

export const MacroLauncherGui = new LauncherScreen();
V6Gui.openLauncher = () => MacroLauncherGui.open();
