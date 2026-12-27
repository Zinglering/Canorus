// A line of text. With `live` its callback hears every change, which is what a search wants; settings hear only the finished text.

import { ScriptKey, isMacOS } from '../core/Compat';
import { createResourceTracker } from '../core/Resources';
import {
    FontSizes,
    RADIUS,
    THEME,
    TypingState,
    clamp,
    cut,
    drawBox,
    drawRect,
    drawRound,
    drawText,
    emitTooltip,
    getTextWidth,
    getTypedCharacter,
    isGuiHostOpen,
    isInside,
    playClickSound,
    resetScissor,
    scissor,
    setTextInputArea,
    startTextInput,
    stopTextInput
} from './UiTheme';

let activeTextInput = null;
const textInputKeyTracker = createResourceTracker('V6TextInputKeyDispatcher');

textInputKeyTracker.guiKey(
    () => activeTextInput !== null && activeTextInput.isTyping && isGuiHostOpen(),
    (char, keyCode, _gui, event) => {
        if (!activeTextInput || !activeTextInput.isTyping) return false;
        const handled = activeTextInput.handleKeyType(char, keyCode);
        if (handled) cancel(event);
        return handled;
    },
    60
);
textInputKeyTracker.onCleanup(() => {
    if (activeTextInput) activeTextInput.handleInputFinish({ playSound: false });
    activeTextInput = null;
});

function setFocusedTextInput(input) {
    if (activeTextInput && activeTextInput !== input) {
        activeTextInput.handleInputFinish({ playSound: false });
    }
    activeTextInput = input || null;
    if (activeTextInput) {
        if (!textInputKeyTracker.isActive()) textInputKeyTracker.activate();
    } else {
        if (textInputKeyTracker.isActive()) textInputKeyTracker.deactivate();
    }
}

export class TextInput {
    constructor(title, defaultValue, callback, live) {
        this.title = String(title === undefined || title === null ? '' : title);
        this.x = 0;
        this.y = 0;
        this.width = 100;
        this.height = 24;
        this.live = live === true;
        this.value = defaultValue === undefined || defaultValue === null ? '' : String(defaultValue);
        this.callback = typeof callback === 'function' ? callback : null;

        this.isTyping = false;
        this.text = this.value;
        this.cursorIndex = this.text.length;
        this.scrollX = 0;
        this.textX = 0;

        this.description = null;
        this.placeholder = '';
        this.fill = 'hover';
        this.inputRect = { x: 0, y: 0, width: 0, height: 0 };
    }

    draw(mouseX, mouseY) {
        if (isInside(mouseX, mouseY, this)) emitTooltip(this.description);
        const mid = this.y + this.height / 2;
        let box = { x: this.x, y: mid - 9, width: this.width, height: 18 };
        if (this.title) {
            const w = Math.max(90, this.width * 0.55);
            box = { x: this.x + this.width - w, y: mid - 9, width: w, height: 18 };
            drawText(cut(this.title, this.width - w - 8, FontSizes.BODY), this.x, mid, FontSizes.BODY, THEME.text);
        }
        this.inputRect = box;
        if (this.isTyping) setTextInputArea(box);
        const over = isInside(mouseX, mouseY, box);
        if (this.isTyping) drawBox(box.x, box.y, box.width, box.height, RADIUS.CONTROL, THEME.hover, THEME.accent);
        else drawRound(box.x, box.y, box.width, box.height, RADIUS.CONTROL, THEME[over ? 'border' : this.fill]);

        const room = box.width - 14;
        const cursor = getTextWidth(this.text.slice(0, this.cursorIndex), FontSizes.BODY);
        if (this.isTyping && cursor < this.scrollX) this.scrollX = cursor;
        if (this.isTyping && cursor > this.scrollX + room) this.scrollX = cursor - room;
        this.scrollX = clamp(this.scrollX, 0, Math.max(0, getTextWidth(this.text, FontSizes.BODY) - room + 1));
        this.textX = box.x + 7 - this.scrollX;

        const clip = this.clip; // the list this field is in, if any: a scissor replaces the one before
        const top = clip ? Math.max(box.y, clip.y) : box.y;
        const bottom = clip ? Math.min(box.y + box.height, clip.y + clip.height) : box.y + box.height;
        scissor(box.x + 6, top, room + 2, Math.max(0, bottom - top));
        if (this.text) drawText(this.text, this.textX, mid, FontSizes.BODY, THEME.text);
        else if (!this.isTyping && this.placeholder) drawText(this.placeholder, box.x + 7, mid, FontSizes.BODY, THEME.muted);
        if (this.isTyping && Date.now() % 1000 < 520) drawRect(this.textX + cursor, mid - 5, 0.75, 10, THEME.text);
        resetScissor();
        if (clip) scissor(clip.x, clip.y, clip.width, clip.height);
    }

    getCursorIndexFromMouseX(mouseX) {
        if (!this.text || this.text.length === 0) return 0;
        const relativeX = Math.max(0, mouseX - this.textX);
        let prevWidth = 0;
        for (let i = 0; i < this.text.length; i++) {
            const nextWidth = getTextWidth(this.text.slice(0, i + 1), FontSizes.BODY);
            const charWidth = nextWidth - prevWidth;
            if (relativeX <= prevWidth + charWidth / 2) return i;
            prevWidth = nextWidth;
        }
        return this.text.length;
    }

    handleClick(mouseX, mouseY) {
        if (isInside(mouseX, mouseY, this.inputRect)) {
            if (!this.isTyping) {
                setFocusedTextInput(this);
                this.isTyping = true;
                TypingState.isTyping = true;
                startTextInput(this.inputRect);
                playClickSound();
            }
            this.cursorIndex = this.getCursorIndexFromMouseX(mouseX);
            return true;
        }
        if (this.isTyping) {
            this.handleInputFinish();
            return true;
        }
        return false;
    }

    handleKeyType(char, keyCode) {
        if (!this.isTyping) return false;

        if (keyCode === ScriptKey.ENTER || keyCode === ScriptKey.ESCAPE) {
            if (keyCode === ScriptKey.ESCAPE) this.text = this.live ? '' : this.value;
            this.cursorIndex = this.text.length;
            this.handleInputFinish();
            return true;
        }
        const before = this.text;
        const used = this._edit(char, keyCode);
        if (this.live && this.text !== before && this.callback) this.callback(this.text);
        return used;
    }

    _edit(char, keyCode) {

        const ctrlDown = Keyboard.isKeyDown(Keyboard.KEY_LCONTROL) || Keyboard.isKeyDown(Keyboard.KEY_RCONTROL);
        const commandDown = isMacOS && (Keyboard.isKeyDown(Keyboard.KEY_LMETA) || Keyboard.isKeyDown(Keyboard.KEY_RMETA));
        const shortcutDown = ctrlDown || commandDown;

        if (shortcutDown && keyCode === ScriptKey.V) {
            try {
                const pasted = String(Client.paste() || '').replace(/[\r\n]+/g, ' ');
                if (pasted.length > 0) {
                    this.text = this.text.slice(0, this.cursorIndex) + pasted + this.text.slice(this.cursorIndex);
                    this.cursorIndex += pasted.length;
                }
            } catch (error) {
                console.error('[V6 TextInput Paste Error]: ' + error);
            }
            return true;
        }

        if (keyCode === ScriptKey.LEFT) {
            if (this.cursorIndex > 0) this.cursorIndex -= 1;
            return true;
        }

        if (keyCode === ScriptKey.RIGHT) {
            if (this.cursorIndex < this.text.length) this.cursorIndex += 1;
            return true;
        }

        if (keyCode === ScriptKey.BACKSPACE) {
            if (this.cursorIndex > 0) {
                this.text = this.text.slice(0, this.cursorIndex - 1) + this.text.slice(this.cursorIndex);
                this.cursorIndex -= 1;
            }
            return true;
        }

        if (shortcutDown) return true;

        // normalizeTypedChar handles 26.2 vs 26.3 space and shift characters centrally
        const typed = getTypedCharacter(char, keyCode);
        if (typed && typed.codePointAt(0) >= ScriptKey.SPACE) {
            this.text = this.text.slice(0, this.cursorIndex) + typed + this.text.slice(this.cursorIndex);
            this.cursorIndex += typed.length;
            return true;
        }

        return false;
    }

    handleInputFinish(options) {
        const opts = options || {};
        const playSound = opts.playSound !== false;
        const wasTyping = this.isTyping;

        this.isTyping = false;
        if (wasTyping) stopTextInput();
        if (activeTextInput === this) {
            activeTextInput = null;
            if (textInputKeyTracker.isActive()) textInputKeyTracker.deactivate();
        }
        TypingState.isTyping = !!activeTextInput;

        this.value = this.text;
        if (this.callback) this.callback(this.value);
        if (playSound && wasTyping) playClickSound();
    }

    static finalizeAllTyping(options) {
        if (activeTextInput && activeTextInput.isTyping) {
            activeTextInput.handleInputFinish(options);
        }
    }

    static handleGlobalClick(mouseX, mouseY) {
        if (!activeTextInput || !activeTextInput.isTyping) return false;
        if (isInside(mouseX, mouseY, activeTextInput.inputRect)) return false;
        activeTextInput.handleInputFinish({ playSound: false });
        return true;
    }
}
