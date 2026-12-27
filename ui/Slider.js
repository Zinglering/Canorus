// A number setting: name and value on one line, the track over the full width below. The value can be typed.

import { ScriptKey } from '../core/Compat';
import { createResourceTracker } from '../core/Resources';
import {
    Appearance,
    FontSizes,
    RADIUS,
    THEME,
    TypingState,
    blend,
    clamp,
    color,
    cut,
    drawBox,
    drawCentered,
    drawKnob,
    drawRound,
    drawText,
    emitTooltip,
    getTextWidth,
    getTypedCharacter,
    isGuiHostOpen,
    isInside,
    playClickSound,
    setTextInputArea,
    startTextInput,
    stopTextInput
} from './UiTheme';

let activeSlider = null;
const sliderKeyTracker = createResourceTracker('V6SliderKeyDispatcher');

sliderKeyTracker.guiKey(
    () => activeSlider !== null && activeSlider.isTyping && isGuiHostOpen(),
    (char, keyCode, _gui, event) => {
        if (!activeSlider || !activeSlider.isTyping) return false;
        const handled = activeSlider.handleKeyType(char, keyCode);
        if (handled) cancel(event);
        return handled;
    },
    50
);
sliderKeyTracker.onCleanup(() => {
    if (activeSlider) activeSlider.handleInputFinish({ playSound: false });
    activeSlider = null;
});

function setFocusedSlider(slider) {
    if (activeSlider && activeSlider !== slider) {
        activeSlider.handleInputFinish({ playSound: false });
    }
    activeSlider = slider || null;
    if (activeSlider) {
        if (!sliderKeyTracker.isActive()) sliderKeyTracker.activate();
    } else {
        if (sliderKeyTracker.isActive()) sliderKeyTracker.deactivate();
    }
}

export class Slider {
    constructor(title, min, max, x, y, width, height, value, callback, isRange) {
        this.title = String(title ?? '');
        this.x = Number.isFinite(x) ? x : 0;
        this.y = Number.isFinite(y) ? y : 0;
        this.width = Number.isFinite(width) ? width : 100;
        this.height = Number.isFinite(height) ? height : 5;
        this.isRange = isRange === true;

        this.min = Number.isFinite(Number(min)) ? Number(min) : 0;
        this.max = Number.isFinite(Number(max)) ? Number(max) : 100;
        if (this.max < this.min) {
            const temp = this.min;
            this.min = this.max;
            this.max = temp;
        }

        const initial = value === undefined ? 50 : value;
        if (this.isRange) {
            const rawRange = initial && typeof initial === 'object' ? initial : { low: this.min, high: initial };
            const parsedLow = Number(rawRange.low);
            const parsedHigh = Number(rawRange.high);
            const safeLow = Number.isNaN(parsedLow) ? this.min : parsedLow;
            const safeHigh = Number.isNaN(parsedHigh) ? this.max : parsedHigh;
            const clampedLow = clamp(safeLow, this.min, this.max);
            const clampedHigh = clamp(safeHigh, this.min, this.max);
            this.value = {
                low: Math.min(clampedLow, clampedHigh),
                high: Math.max(clampedLow, clampedHigh),
            };
        } else {
            const parsedValue = Number(initial);
            this.value = Number.isNaN(parsedValue) ? this.min : clamp(parsedValue, this.min, this.max);
        }

        this.step = this.getStepFromPrecision([this.min, this.max, initial]);
        const stepStr = String(this.step);
        const dotIdx = stepStr.indexOf('.');
        this.precision = dotIdx === -1 ? 0 : Math.max(0, stepStr.length - dotIdx - 1);

        this.dragging = false;
        this.draggingHandle = null;
        this.isTyping = false;
        this.typingHandle = null;

        this.inputValue = String((this.isRange ? this.value.low : this.value).toFixed(this.precision));
        this.height = 24;
        this.callback = typeof callback === 'function' ? callback : null;
        this.description = null;
        this.valueRects = {};
        this.sliderRect = { x: 0, y: 0, width: 0, height: 0 };
        this._at = null; // where the handles are drawn, they glide to the value
        this._over = 0;
        this._last = Date.now();
    }

    getRangeSpan() {
        return this.max - this.min || 1;
    }

    draw(mouseX, mouseY) {
        const now = Date.now();
        const dt = Math.min(60, now - this._last);
        this._last = now;
        if (isInside(mouseX, mouseY, this)) emitTooltip(this.description);

        const line = this.y + this.height / 2;
        const keys = this.isRange ? ['high', 'low'] : ['value'];
        let right = this.x + this.width;
        this.valueRects = {};
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const typing = this.isTyping && this.typingHandle === k;
            const text = typing ? this.inputValue + (now % 1000 < 520 ? '|' : ' ') : (this.isRange ? this.value[k] : this.value).toFixed(this.precision);
            const w = Math.max(30, getTextWidth(text, FontSizes.BODY) + 10);
            const box = { x: right - w, y: line - 8, width: w, height: 16 };
            this.valueRects[k] = box;
            if (typing) setTextInputArea(box);
            if (typing) drawBox(box.x, box.y, w, 16, RADIUS.CONTROL, THEME.hover, THEME.accent);
            else if (isInside(mouseX, mouseY, box)) drawRound(box.x, box.y, w, 16, RADIUS.CONTROL, THEME.hover);
            drawCentered(text, box.x + w / 2, line, FontSizes.BODY, THEME.text);
            right = box.x - 4;
        }
        const start = this.x + this.width * 0.48;
        drawText(cut(this.title, this.width * 0.48 - 12, FontSizes.BODY), this.x, line, FontSizes.BODY, THEME.text);

        const track = { x: start, y: line - 1.5, width: Math.max(20, right - 6 - start), height: 3 };
        this.sliderRect = track;
        const part = (v) => clamp((v - this.min) / this.getRangeSpan(), 0, 1);
        const want = this.isRange ? [part(this.value.low), part(this.value.high)] : [0, part(this.value)];
        const glide = Appearance.calm || !this._at ? 1 : 1 - Math.exp(-0.025 * dt);
        this._at = want.map((v, i) => (this._at ? this._at[i] + (v - this._at[i]) * glide : v));
        const over = this.dragging || (mouseX >= track.x - 4 && mouseX <= track.x + track.width + 4 && mouseY >= track.y - 5 && mouseY <= track.y + 8);
        this._over = clamp(this._over + (over ? dt : -dt) / 100, 0, 1);

        const from = track.x + track.width * this._at[0];
        const to = track.x + track.width * this._at[1];
        const mid = track.y + 1.5;
        drawRound(track.x, track.y, track.width, 3, 1.5, blend('border', 'borderStrong', 0.4));
        drawRound(from, track.y, Math.max(3, to - from), 3, 1.5, THEME.accent);
        const ends = this.isRange ? [from, to] : [to];
        for (let i = 0; i < ends.length; i++) {
            drawKnob(ends[i], mid, 4 + this._over * 0.75, color(0xffffff));
        }
    }

    handleClick(mouseX, mouseY) {
        const inputHandle = this.isRange
            ? isInside(mouseX, mouseY, this.valueRects.low)
                ? 'low'
                : isInside(mouseX, mouseY, this.valueRects.high)
                  ? 'high'
                  : null
            : isInside(mouseX, mouseY, this.valueRects.value)
              ? 'value'
              : null;

        if (inputHandle) {
            if (!this.isTyping || this.typingHandle !== inputHandle) {
                if (this.isTyping) this.handleInputFinish({ playSound: false });
                setFocusedSlider(this);
                this.isTyping = true;
                this.typingHandle = inputHandle;
                TypingState.isTyping = true;
                this.inputValue = '';
                startTextInput(this.valueRects[inputHandle]);
            }
            return true;
        }

        if (this.isTyping) {
            this.handleInputFinish();
            if (!this.checkSliderClick(mouseX, mouseY)) return true;
        }

        if (this.checkSliderClick(mouseX, mouseY)) {
            this.dragging = true;
            if (this.isRange) {
                const progress = clamp((mouseX - this.sliderRect.x) / Math.max(1, this.sliderRect.width), 0, 1);
                const val = this.min + this.getRangeSpan() * progress;
                const distLow = Math.abs(val - this.value.low);
                const distHigh = Math.abs(val - this.value.high);
                this.draggingHandle = this.value.low === this.value.high ? null : distLow < distHigh ? 'low' : 'high';
            }
            this.updateValue(mouseX);
            playClickSound();
            return true;
        }

        return false;
    }

    checkSliderClick(mouseX, mouseY) {
        const r = this.sliderRect;
        return mouseX >= r.x && mouseX <= r.x + r.width && mouseY >= r.y - 5 && mouseY <= r.y + r.height + 5;
    }

    handleMouseDrag(mouseX, mouseY) {
        if (!this.dragging) return false;
        this.updateValue(mouseX);
        return true;
    }

    handleMouseRelease() {
        this.dragging = false;
        this.draggingHandle = null;
    }

    handleKeyType(char, keyCode) {
        if (!this.isTyping) return false;

        if (keyCode === ScriptKey.ENTER || keyCode === ScriptKey.ESCAPE) {
            if (keyCode === ScriptKey.ESCAPE) this.inputValue = ''; // leaves the value as it was
            this.handleInputFinish();
            return true;
        }

        if (keyCode === ScriptKey.BACKSPACE) {
            this.inputValue = this.inputValue.slice(0, -1);
            return true;
        }

        const charString = String(char || '');
        const typedChar = charString && charString.codePointAt(0) >= ScriptKey.SPACE ? getTypedCharacter(charString, keyCode) : '';
        if (/[0-9.\-]/.test(typedChar)) {
            const nextInputValue = this.inputValue + typedChar;
            if (typedChar === '.' && this.inputValue.includes('.')) return true;
            if (typedChar === '-' && this.inputValue.length > 0) return true;

            if (this.precision > 0 && typedChar !== '.') {
                const parts = nextInputValue.split('.');
                if (parts.length === 2 && parts[1].length > this.precision) return true;
            }

            const tentativeValue = Number.parseFloat(nextInputValue);
            if (!Number.isNaN(tentativeValue)) {
                if (tentativeValue > this.max) return true;
                if (tentativeValue < this.min && this.min >= 0 && tentativeValue < 0) return true;
            }

            this.inputValue = nextInputValue;
            return true;
        }

        return true;
    }

    handleInputFinish(options) {
        if (!this.isTyping) return;
        const opts = options || {};
        const playSound = opts.playSound !== false;

        stopTextInput();
        const typedValue = Number.parseFloat(this.inputValue);
        const handle = this.typingHandle;

        this.isTyping = false;
        this.typingHandle = null;
        if (activeSlider === this) {
            activeSlider = null;
            if (sliderKeyTracker.isActive()) sliderKeyTracker.deactivate();
        }
        TypingState.isTyping = false;

        if (Number.isNaN(typedValue)) return;

        const lowBound = this.isRange && handle === 'high' ? this.value.low : this.min;
        const highBound = this.isRange && handle === 'low' ? this.value.high : this.max;
        const finalValue = Number.parseFloat(clamp(typedValue, lowBound, highBound).toFixed(this.precision));

        if (this.isRange && handle) this.value[handle] = finalValue;
        else this.value = finalValue;

        if (this.callback) this.callback(this.value);
        if (playSound) playClickSound();
    }

    updateValue(mouseX) {
        const progress = clamp((mouseX - this.sliderRect.x) / Math.max(1, this.sliderRect.width), 0, 1);
        const rawValue = this.min + this.getRangeSpan() * progress;
        const steppedValue = Math.round(rawValue / this.step) * this.step;
        const finalValue = Number.parseFloat(clamp(steppedValue, this.min, this.max).toFixed(this.precision));

        if (this.isRange) {
            if (this.draggingHandle === null) {
                if (finalValue < this.value.low) this.draggingHandle = 'low';
                else if (finalValue > this.value.high) this.draggingHandle = 'high';
            }
            if (this.draggingHandle === 'low') this.value.low = Math.min(finalValue, this.value.high);
            else if (this.draggingHandle === 'high') this.value.high = Math.max(finalValue, this.value.low);
        } else {
            this.value = finalValue;
        }

        if (this.callback) this.callback(this.value);
    }

    handleScroll(mouseX, mouseY, dir) {
        const r = this.sliderRect;
        if (!this.checkSliderClick(mouseX, mouseY)) return false;

        const step = dir > 0 ? this.step : -this.step;
        if (this.isRange) {
            const progress = clamp((mouseX - r.x) / Math.max(1, r.width), 0, 1);
            const val = this.min + this.getRangeSpan() * progress;
            const distLow = Math.abs(val - this.value.low);
            const distHigh = Math.abs(val - this.value.high);

            if (distLow < distHigh || (distLow === distHigh && step < 0)) {
                this.value.low = clamp(Number.parseFloat((this.value.low + step).toFixed(this.precision)), this.min, this.value.high);
            } else {
                this.value.high = clamp(Number.parseFloat((this.value.high + step).toFixed(this.precision)), this.value.low, this.max);
            }
        } else {
            this.value = clamp(Number.parseFloat((this.value + step).toFixed(this.precision)), this.min, this.max);
        }

        if (this.callback) this.callback(this.value);
        return true;
    }

    getStepFromPrecision(values) {
        const numbers = [];
        const collect = (input) => {
            if (Array.isArray(input)) {
                for (let i = 0; i < input.length; i++) collect(input[i]);
                return;
            }
            if (input && typeof input === 'object') {
                if (Object.prototype.hasOwnProperty.call(input, 'low')) collect(input.low);
                if (Object.prototype.hasOwnProperty.call(input, 'high')) collect(input.high);
                return;
            }
            const parsed = Number.parseFloat(input);
            if (!Number.isNaN(parsed)) numbers.push(parsed);
        };
        collect(values);
        if (numbers.length === 0) return 1;

        let maxPrecision = 0;
        for (let i = 0; i < numbers.length; i++) {
            const num = numbers[i];
            const fixed = num.toString();
            if (fixed.includes('e') || fixed.includes('E')) {
                const normalized = num.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
                const idx = normalized.indexOf('.');
                if (idx !== -1) maxPrecision = Math.max(maxPrecision, normalized.length - idx - 1);
            } else {
                const idx = fixed.indexOf('.');
                if (idx !== -1) maxPrecision = Math.max(maxPrecision, fixed.length - idx - 1);
            }
        }
        return maxPrecision <= 0 ? 1 : Math.pow(10, -maxPrecision);
    }

    static finalizeAllTyping(options) {
        if (activeSlider && activeSlider.isTyping) {
            activeSlider.handleInputFinish(options);
        }
    }

    static handleGlobalClick(mouseX, mouseY) {
        if (!activeSlider || !activeSlider.isTyping) return false;
        const inputRect = activeSlider.valueRects[activeSlider.typingHandle];
        if (inputRect && isInside(mouseX, mouseY, inputRect)) return false;
        Slider.finalizeAllTyping({ playSound: false });
        return true;
    }
}
