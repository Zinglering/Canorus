// A setting with several choices. A click shows them all in a list on top of everything else, which the screen draws last.

import {
    FontSizes,
    RADIUS,
    THEME,
    clamp,
    cut,
    drawBox,
    drawChevron,
    drawRound,
    drawText,
    emitTooltip,
    getTextWidth,
    isInside,
    playClickSound,
    resetScissor,
    scissor
} from './UiTheme';

const ROW = 18;
const MOST_ROWS = 9;

export class Dropdown {
    constructor(title, options, selected, callback) {
        this.title = String(title);
        this.options = options && options.length ? options.map((o) => String(o)) : ['Default'];
        this.x = 0;
        this.y = 0;
        this.width = 160;
        this.height = 24;
        this.index = clamp(Math.floor(Number(selected) || 0), 0, this.options.length - 1);
        this.callback = callback;
        this.description = null;
        this.popup = null;
        this._scroll = 0;
    }

    _box() {
        let w = 0;
        for (let i = 0; i < this.options.length; i++) w = Math.max(w, getTextWidth(this.options[i], FontSizes.BODY));
        const width = clamp(w + 28, 70, this.width * 0.58);
        return { x: this.x + this.width - width, y: this.y + 3, width, height: 18 };
    }

    draw(mx, my) {
        const box = this._box();
        const over = isInside(mx, my, this);
        if (over) emitTooltip(this.description);
        const mid = this.y + this.height / 2;
        drawText(cut(this.title, this.width - box.width - 10, FontSizes.BODY), this.x, mid, FontSizes.BODY, THEME.text);
        const open = Dropdown.shown === this;
        drawRound(box.x, box.y, box.width, box.height, RADIUS.CONTROL, over || open ? THEME.border : THEME.hover);
        drawText(cut(this.options[this.index], box.width - 24, FontSizes.BODY), box.x + 7, mid, FontSizes.BODY, THEME.text);
        drawChevron(box.x + box.width - 10, mid - 2.5, 2, THEME.muted, true);
        drawChevron(box.x + box.width - 10, mid + 2.5, 2, THEME.muted);
    }

    handleClick() {
        playClickSound();
        Dropdown.shown = this;
        this._scroll = clamp(this.index - 3, 0, Math.max(0, this.options.length - MOST_ROWS));
        this.popup = null;
        return true;
    }

    drawPopup(mx, my, screen) {
        const box = this._box();
        const rows = Math.min(MOST_ROWS, this.options.length);
        const h = rows * ROW + 6;
        const below = box.y + box.height + 2;
        const y = below + h > screen.h - 4 ? Math.max(4, box.y - h - 2) : below;
        this.popup = { x: box.x, y, width: box.width, height: h };
        Render2D.drawDropShadow(box.x, y + 2, box.width, h, RADIUS.CARD, 12, 0, THEME.shadow);
        drawBox(box.x, y, box.width, h, RADIUS.CARD, THEME.raised, THEME.borderStrong);
        scissor(box.x, y + 3, box.width, h - 6);
        for (let i = 0; i < rows; i++) {
            const at = i + this._scroll;
            const row = { x: box.x + 3, y: y + 3 + i * ROW, width: box.width - 6, height: ROW };
            const on = at === this.index;
            const over = isInside(mx, my, row);
            if (over) drawRound(row.x, row.y, row.width, row.height, RADIUS.CONTROL, THEME.fill);
            drawText(cut(this.options[at], row.width - 10, FontSizes.BODY, on), row.x + 5, row.y + ROW / 2, FontSizes.BODY, over ? THEME.onFill : on ? THEME.accent : THEME.text, on);
        }
        resetScissor();
        if (this.options.length > rows) {
            const size = (rows / this.options.length) * (h - 8);
            drawRound(box.x + box.width - 3.5, y + 4 + (this._scroll / (this.options.length - rows)) * (h - 8 - size), 2, size, 1, THEME.borderStrong);
        }
    }

    clickPopup(mx, my) {
        if (!this.popup || !isInside(mx, my, this.popup)) return;
        const at = this._scroll + Math.floor((my - this.popup.y - 3) / ROW);
        if (at < 0 || at >= this.options.length) return;
        playClickSound();
        this.index = at;
        if (this.callback) this.callback(at, this.options[at]);
    }

    scrollPopup(dir) {
        this._scroll = clamp(this._scroll + (dir > 0 ? -1 : 1), 0, Math.max(0, this.options.length - MOST_ROWS));
    }
}
Dropdown.shown = null;
