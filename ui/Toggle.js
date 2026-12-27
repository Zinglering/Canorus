// A setting that is on or off.

import { Appearance, FontSizes, THEME, blend, clamp, cut, drawKnob, drawRound, drawText, emitTooltip, isInside, playClickSound } from './UiTheme';

const W = 24;
const H = 13;

export class Toggle {
    constructor(title, value, callback) {
        this.title = String(title);
        this.x = 0;
        this.y = 0;
        this.width = 160;
        this.height = 24;
        this.value = !!value;
        this.callback = callback;
        this.description = null;
        this._at = this.value ? 1 : 0;
        this._last = Date.now();
    }

    draw(mx, my) {
        const now = Date.now();
        const step = Appearance.calm ? 1 : Math.min(60, now - this._last) / 130;
        this._last = now;
        this._at = clamp(this._at + (this.value ? step : -step), 0, 1);
        if (isInside(mx, my, this)) emitTooltip(this.description);
        const mid = this.y + this.height / 2;
        drawText(cut(this.title, this.width - W - 12, FontSizes.BODY), this.x, mid, FontSizes.BODY, THEME.text);
        const x = this.x + this.width - W;
        drawRound(x, mid - H / 2, W, H, H / 2, blend('border', 'toggle', this._at));
        drawKnob(x + H / 2 + (W - H) * this._at, mid, H / 2 - 1.25, THEME.knob);
    }

    handleClick() {
        playClickSound();
        this.value = !this.value;
        if (this.callback) this.callback(this.value);
        return true;
    }
}
