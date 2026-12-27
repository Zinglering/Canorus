// Puts a list in order: what is higher comes first. Used by the commission macros.

import { scheduleTicks } from '../core/Concurrency';
import { Screen } from './Screen';
import { FontSizes, RADIUS, THEME, blend, cut, drawChevron, drawRound, drawText, faded } from './UiTheme';

const BODY = FontSizes.BODY;
const ROW = 32;

class PriorityScreen extends Screen {
    constructor() {
        super('Canorus Priority', 'Order', 440, 400);
        this._items = [];
        this._defaultOrder = [];
    }

    // opts: { title, items: [{ id, label, desc }], currentOrder: string[], defaultOrder: string[], onChange(order), onBack() }
    open(opts) {
        const cfg = opts || {};
        this.title = String(cfg.title || 'Order');
        this._onChange = typeof cfg.onChange === 'function' ? cfg.onChange : null;
        this._onBack = typeof cfg.onBack === 'function' ? cfg.onBack : null;

        const catalog = Array.isArray(cfg.items) ? cfg.items : [];
        const byId = new Map();
        for (let i = 0; i < catalog.length; i++) {
            if (catalog[i] && catalog[i].id) byId.set(catalog[i].id, catalog[i]);
        }
        const defaultIds = Array.isArray(cfg.defaultOrder) && cfg.defaultOrder.length > 0
            ? cfg.defaultOrder.slice()
            : catalog.map((it) => it.id);
        this._defaultOrder = defaultIds;

        const curIds = Array.isArray(cfg.currentOrder) ? cfg.currentOrder : defaultIds;
        const ordered = [];
        const seen = new Set();
        for (let i = 0; i < curIds.length; i++) {
            const id = curIds[i];
            if (byId.has(id) && !seen.has(id)) {
                seen.add(id);
                ordered.push(byId.get(id));
            }
        }
        for (let i = 0; i < defaultIds.length; i++) {
            const id = defaultIds[i];
            if (byId.has(id) && !seen.has(id)) {
                seen.add(id);
                ordered.push(byId.get(id));
            }
        }
        this._items = ordered;
        this.height = Math.min(440, 30 + 28 + ordered.length * (ROW + 4) + 40);
        this.gui.open();
    }

    _emitOrder() {
        if (this._onChange) {
            this._onChange(this._items.map((it) => it.id));
        }
    }

    _moveItem(idx, delta) {
        const next = idx + delta;
        if (idx < 0 || idx >= this._items.length || next < 0 || next >= this._items.length) return;
        const tmp = this._items[idx];
        this._items[idx] = this._items[next];
        this._items[next] = tmp;
        this._emitOrder();
    }

    _resetToDefault() {
        const byId = new Map();
        for (let i = 0; i < this._items.length; i++) byId.set(this._items[i].id, this._items[i]);
        const next = [];
        for (let i = 0; i < this._defaultOrder.length; i++) {
            const it = byId.get(this._defaultOrder[i]);
            if (it) next.push(it);
        }
        if (next.length === this._items.length) {
            this._items = next;
            this._emitOrder();
        }
    }

    // However it is closed, it leads back to where it was opened, unless the game shows another menu by then.
    onClose() {
        const back = this._onBack;
        this._onBack = null;
        if (back) scheduleTicks(1, () => !Client.isInGui() && back(), { owner: 'Canorus Priority', scope: 'world' });
    }

    draw(area) {
        const x = area.x + 14;
        const w = area.width - 28;
        drawText('The highest one that is available is done first.', x, area.y + 5, BODY, THEME.muted);
        const rect = { x: x - 2, y: area.y + 18, width: w + 12, height: area.height - 58 };
        const top = this.list('order', rect, this._items.length * (ROW + 4));
        for (let i = 0; i < this._items.length; i++) {
            const it = this._items[i];
            const row = { x, y: top + i * (ROW + 4), width: w, height: ROW };
            drawRound(row.x, row.y, w, ROW, RADIUS.CARD, blend('raised', 'hover', this.fade(it.id, this.over(row))));
            drawText(String(i + 1), x + 10, row.y + ROW / 2, BODY, THEME.muted);
            drawText(cut(it.label, w - 90, FontSizes.TITLE, true), x + 28, row.y + (it.desc ? 11 : ROW / 2), FontSizes.TITLE, THEME.text, true);
            if (it.desc) drawText(cut(it.desc, w - 90, BODY), x + 28, row.y + 23, BODY, THEME.muted);
            [-1, 1].forEach((dir) => {
                if (i + dir < 0 || i + dir >= this._items.length) return;
                const b = { x: x + w - (dir < 0 ? 46 : 24), y: row.y + 7, width: 18, height: 18 };
                drawRound(b.x, b.y, 18, 18, RADIUS.CONTROL, faded('borderStrong', this.fade(it.id + dir, this.over(b)) * 0.5));
                drawChevron(b.x + 9, b.y + 9, 3, THEME.text, dir < 0);
                this.hit(b, () => this._moveItem(i, dir));
            });
        }
        this.endList();
        const y = area.y + area.height - 30;
        this.button({ x, y, width: 90, height: 20 }, 'Reset', null, () => this._resetToDefault());
        this.button({ x: x + w - 90, y, width: 90, height: 20 }, 'Done', 'main', () => this.close());
    }
}

export const PrioritySortGui = new PriorityScreen();
