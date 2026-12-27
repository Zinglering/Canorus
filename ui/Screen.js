// The window every Canorus screen is made of: backdrop, sidebar, header, close button, scrolling lists, buttons, tooltips, and one place for all clicks.
//
// A screen draws itself anew every frame in draw(area, mx, my). Whatever can be clicked is registered at the same moment with the rectangle it is
// drawn in and the list it is clipped to, so nothing that is scrolled out of sight can be hit.

import { getMinecraft, safeJavaType } from '../core/Compat';
import { createResourceTracker } from '../core/Resources';
import { Dropdown } from './Dropdown';
import { Slider } from './Slider';
import { TextInput } from './TextInput';
import {
    Appearance,
    FontSizes,
    RADIUS,
    THEME,
    blend,
    clamp,
    color,
    cut,
    drawBox,
    drawCentered,
    drawChevron,
    drawCircle,
    drawCross,
    drawRect,
    drawRight,
    drawRound,
    drawText,
    faded,
    getTextWidth,
    isInside,
    playClickSound,
    resetScissor,
    scissor,
    screenSize,
    setActiveGuiHost,
    takeTooltip,
    wrap
} from './UiTheme';

export const HEADER = 38;
const Holder = safeJavaType('com.chattriggers.ctjs.api.render.DrawContextHolder');
const LIGHTS = [0xff5f57, 0xfebc2e, 0x28c840];
const TIP_DELAY = 350;

export const groupHeight = (widgets) => widgets.reduce((sum, w) => sum + w.height + 2, 0);

export class Screen {
    constructor(name, title, width, height) {
        this.name = name;
        this.title = title;
        this.width = width;
        this.height = height;
        this.gui = new Gui();
        this.isOpen = false;
        this.hits = [];
        this.lists = {};
        this.fades = new Map();
        this.moved = { x: 0, y: 0 };

        this.renderer = createResourceTracker(name + ' render');
        this.icons = [];
        // Items of the game cannot be drawn between our own shapes, so there is a layer for them and one of ours above it.
        const layer = (fn, cached) => this.renderer.render2D(fn, { cached, allowInStreamerMode: true });
        layer(() => this._frame(), false);
        layer(() => this.isOpen && this._drawItems(), true);
        layer(() => this.isOpen && this._top(), false);
        this.life = createResourceTracker(name);
        this.life.on('gameUnload', () => this.close());
        this.life.onCleanup(() => this._closed());
        this.life.activate();

        this.gui.registerOpened(() => this._opened());
        this.gui.registerClosed(() => this._closed());
        this.gui.registerClicked((mx, my, button) => this._click(mx, my, button));
        this.gui.registerMouseDragged((mx, my, button) => this._drag(mx, my, button));
        this.gui.registerMouseReleased(() => this._release());
        this.gui.registerScrolled((mx, my, dir) => this._scroll(mx, my, dir));
    }

    // ---- For the screens to fill in ----
    draw() {}
    // Width of a darker column at the left, from the top edge down. 0 for none.
    sideWidth() {
        return 0;
    }
    // The large title, a few quiet words after it, and how much room at the right is taken.
    heading() {
        return { title: this.title, note: '', taken: 0 };
    }
    onOpen() {}
    onClose() {}
    widgets() {
        return [];
    }

    // ---- Opening and closing ----
    open() {
        this.gui.open();
    }

    close() {
        if (!this.isOpen) return;
        try {
            Client.currentGui.close();
        } catch (error) {}
        this._closed();
    }

    _opened() {
        // Resizing the window runs this again for a screen that is already open.
        if (this.isOpen) {
            this.hits = [];
            setActiveGuiHost(this.gui);
            return;
        }
        this.isOpen = true;
        this.openedAt = Date.now();
        this.lastFrame = Date.now();
        this.hits = [];
        this.fades.clear();
        this.drag = null;
        setActiveGuiHost(this.gui);
        this.onOpen();
        this.renderer.activate();
    }

    _closed() {
        if (!this.isOpen) return;
        this._release(); // a mouse button let go after this is not heard here any more
        this.isOpen = false;
        this.renderer.deactivate();
        TextInput.finalizeAllTyping({ playSound: false });
        Slider.finalizeAllTyping({ playSound: false });
        Dropdown.shown = null;
        setActiveGuiHost(null);
        this.onClose();
    }

    // ---- One frame ----
    _frame() {
        if (!this.isOpen) return;
        const now = Date.now();
        this.dt = Math.min(0.06, Math.max(0.001, (now - this.lastFrame) / 1000));
        this.lastFrame = now;
        this.hits = [];
        this.frame = (this.frame || 0) + 1;
        this.clip = null;
        const screen = screenSize();
        const mx = Number(Client.getMouseX());
        const my = Number(Client.getMouseY());
        // Under an open dropdown nothing else reacts.
        const overPopup = Dropdown.shown && isInside(mx, my, Dropdown.shown.popup);
        this.mx = overPopup ? -999 : mx;
        this.my = overPopup ? -999 : my;

        if (Appearance.blur) {
            try {
                Render2D.blurBackground();
            } catch (error) {}
        }
        drawRect(0, 0, screen.w, screen.h, THEME.scrim);

        const w = this.zoomed ? screen.w - 24 : Math.min(this.width, screen.w - 24);
        const h = this.zoomed ? screen.h - 24 : Math.min(this.height, screen.h - 24);
        const shown = Appearance.calm ? 1 : Math.min(1, (now - this.openedAt) / 160);
        const ease = 1 - Math.pow(1 - shown, 3);
        this.moved.x = clamp(this.moved.x, -(screen.w - w) / 2, (screen.w - w) / 2);
        this.moved.y = clamp(this.moved.y, -(screen.h - h) / 2, (screen.h - h) / 2);
        const x = Math.round((screen.w - w) / 2 + this.moved.x);
        const y = Math.round((screen.h - h) / 2 + this.moved.y + (1 - ease) * 8);
        this.box = { x, y, width: w, height: h };

        Render2D.save();
        if (ease < 1) Render2D.globalAlpha(ease);
        Render2D.drawDropShadow(x, y + 8, w, h, RADIUS.WINDOW, 34, 0, THEME.shadow);
        drawRound(x - 0.5, y - 0.5, w + 1, h + 1, RADIUS.WINDOW + 0.5, faded('borderStrong', 0.35));
        drawRound(x, y, w, h, RADIUS.WINDOW, THEME.surface);
        const side = this.sideWidth(w);
        if (side) Render2D.drawRoundedRectVaried(x, y, side, h, THEME.sunk, RADIUS.WINDOW, 0, 0, RADIUS.WINDOW);
        this.hit({ x, y, width: w, height: HEADER }, (px, py) => (this.drag = { window: true, x: px - this.moved.x, y: py - this.moved.y }), { silent: true });
        this._lights(x + 17, y + HEADER / 2);
        this.headerRight = x + w - 14;

        const head = this.heading();
        const tx = side ? x + side + 18 : x + 66;
        const room = this.headerRight - head.taken - tx;
        const title = cut(head.title, room, FontSizes.HEAD, true);
        const mid = y + HEADER / 2 + 1;
        drawText(title, tx, mid, FontSizes.HEAD, THEME.text, true);
        const used = getTextWidth(title, FontSizes.HEAD, true) + 9;
        if (head.note && room - used > 30) drawText(cut(head.note, room - used, FontSizes.BODY), tx + used, mid + 1.5, FontSizes.BODY, THEME.muted);

        this.icons = [];
        this.draw({ x, y: y + HEADER, width: w, height: h - HEADER }, this.mx, this.my);
        if (this.clip) this.endList();
        if (ease < 0.6) this.icons = []; // they cannot fade in with the window
        this.pointer = { x: mx, y: my, screen, now };
        Render2D.restore();
    }

    // An item of the game, 16 units wide. `more`: { dim, by } to push it back into that color, { label } for a number of our own, { count } for the game's.
    icon(stack, x, y, more) {
        this.icons.push(Object.assign({ stack, x, y, clip: this.clip }, more));
    }

    _drawItems() {
        const g = Holder.currentContext;
        const pose = g.pose();
        let clip = null;
        this.icons.forEach((icon) => {
            if (!icon.stack) return;
            if (icon.clip !== clip) {
                if (clip) g.disableScissor();
                clip = icon.clip;
                if (clip) g.enableScissor(Math.floor(clip.x), Math.floor(clip.y), Math.ceil(clip.x + clip.width), Math.ceil(clip.y + clip.height));
            }
            pose.pushMatrix();
            try {
                pose.translate(icon.x, icon.y);
                g.item(icon.stack, 0, 0);
                if (icon.count) g.itemDecorations(getMinecraft().font, icon.stack, 0, 0);
            } catch (error) {} // an item that cannot be drawn leaves its place empty
            pose.popMatrix();
        });
        if (clip) g.disableScissor();
    }

    // Whatever has to be above the items.
    _top() {
        for (let i = 0; i < this.icons.length; i++) {
            const icon = this.icons[i];
            if (!icon.dim && !icon.label) continue;
            if (icon.clip) scissor(icon.clip.x, icon.clip.y, icon.clip.width, icon.clip.height);
            if (icon.dim) drawRound(icon.x - 1, icon.y - 1, 18, 18, 3, faded(icon.dim, icon.by === undefined ? 0.78 : icon.by));
            else {
                drawRight(icon.label, icon.x + 17.5, icon.y + 13.5, 7, color(0x000000), true);
                drawRight(icon.label, icon.x + 17, icon.y + 13, 7, color(0xffffff), true);
            }
            if (icon.clip) resetScissor();
        }
        const p = this.pointer;
        if (!p) return; // the HUD editor draws a frame of its own
        if (Dropdown.shown) Dropdown.shown.drawPopup(p.x, p.y, p.screen);
        this._tip(takeTooltip(), p.x, p.y, p.screen, p.now);
    }

    // Red and yellow both lead back to the game, green makes the window as large as the screen and back.
    _lights(x, y) {
        const all = { x: x - 7, y: y - 8, width: 44, height: 16 };
        const over = this.over(all);
        const acts = [() => this.close(), () => this.close(), () => (this.zoomed = !this.zoomed)];
        for (let i = 0; i < 3; i++) {
            const cx = x + i * 14;
            drawCircle(cx, y, 4.25, over ? color(LIGHTS[i]) : faded('borderStrong', 0.55));
            const mark = color(0x000000, 0.6);
            if (over && i === 0) drawCross(cx, y, 1.75, mark);
            else if (over && i === 1) drawRect(cx - 2.25, y - 0.5, 4.5, 1, mark);
            else if (over) {
                drawChevron(cx, y - 1.5, 1.75, mark, true);
                drawChevron(cx, y + 1.5, 1.75, mark);
            }
            this.hit({ x: cx - 7, y: y - 8, width: 14, height: 16 }, acts[i]);
        }
    }

    _tip(text, mx, my, screen, now) {
        if (text !== this.tipText) {
            this.tipText = text;
            this.tipSince = now;
        }
        if (!text || Dropdown.shown || now - this.tipSince < TIP_DELAY) return;
        const lines = wrap(text, 220, FontSizes.BODY);
        const w = lines.reduce((most, line) => Math.max(most, getTextWidth(line, FontSizes.BODY)), 0) + 16;
        const h = lines.length * 11 + 9;
        const x = clamp(mx + 10, 4, screen.w - w - 4);
        const y = my + 14 + h > screen.h ? my - h - 6 : my + 14;
        Render2D.drawDropShadow(x, y + 2, w, h, RADIUS.CARD, 10, 0, THEME.shadow);
        drawBox(x, y, w, h, RADIUS.CARD, THEME.raised, THEME.borderStrong);
        for (let i = 0; i < lines.length; i++) drawText(lines[i], x + 8, y + 10 + i * 11, FontSizes.BODY, THEME.text);
    }

    // ---- Building blocks ----
    over(rect) {
        return isInside(this.mx, this.my, rect) && (!this.clip || isInside(this.mx, this.my, this.clip));
    }

    // 0 to 1, for a soft change on hover.
    fade(key, on) {
        const now = this.fades.get(key) || 0;
        const next = Appearance.calm ? (on ? 1 : 0) : clamp(now + (on ? this.dt : -this.dt) / 0.1, 0, 1);
        if (next) this.fades.set(key, next);
        else this.fades.delete(key);
        return next;
    }

    hit(rect, fn, opts) {
        this.hits.push({ rect, fn, clip: this.clip, any: !!(opts && opts.any), silent: !!(opts && opts.silent) });
    }

    // kind: 'main' for the one thing to do here, 'danger', or nothing for all others.
    button(rect, label, kind, fn, disabled) {
        const f = disabled ? 0 : this.fade('button ' + label + Math.round(rect.y), this.over(rect));
        const r = RADIUS.CONTROL;
        if (disabled) drawRound(rect.x, rect.y, rect.width, rect.height, r, faded('hover', 0.5));
        else if (kind === 'main') drawRound(rect.x, rect.y, rect.width, rect.height, r, blend('fill', 'fillHover', f));
        else if (kind === 'danger') drawRound(rect.x, rect.y, rect.width, rect.height, r, faded('danger', 0.14 + f * 0.1));
        else drawRound(rect.x, rect.y, rect.width, rect.height, r, blend('hover', 'border', f));
        const col = disabled ? THEME.borderStrong : kind === 'main' ? THEME.onFill : kind === 'danger' ? THEME.danger : THEME.text;
        drawCentered(cut(label, rect.width - 10, FontSizes.BODY, !!kind), rect.x + rect.width / 2, rect.y + rect.height / 2, FontSizes.BODY, col, !!kind);
        if (!disabled) this.hit(rect, fn);
    }

    // One of several views. As many lines as `width` asks for; returns the y below them, and `hoverTab` is the one under the mouse.
    tabs(x, y, names, selected, fn, width) {
        let at = x;
        let line = y;
        this.hoverTab = null;
        names.forEach((name) => {
            const w = getTextWidth(name, FontSizes.BODY, true) + 18;
            if (at > x && at + w > x + width) {
                at = x;
                line += 21;
            }
            const rect = { x: at, y: line, width: w, height: 19 };
            const on = name === selected;
            const f = this.fade('tab ' + name, this.over(rect));
            if (this.over(rect)) this.hoverTab = name;
            if (on || f) drawRound(rect.x, line, w, 19, 9.5, on ? THEME.border : faded('hover', f));
            drawCentered(name, at + w / 2, line + 9.5, FontSizes.BODY, on ? THEME.text : THEME.muted, on);
            this.hit(rect, () => fn(name));
            at += w + 2;
        });
        return line + 19;
    }

    // Opens a scrolling list and returns the y its content starts at. Everything until endList() is clipped to it.
    list(id, rect, contentHeight) {
        const s = this.lists[id] || (this.lists[id] = { at: 0, shown: 0 });
        s.rect = rect;
        s.frame = this.frame;
        s.content = contentHeight;
        s.max = Math.max(0, contentHeight - rect.height);
        s.at = clamp(s.at, 0, s.max);
        s.shown = Appearance.calm ? s.at : clamp(s.shown + (s.at - s.shown) * (1 - Math.exp(-22 * this.dt)), 0, s.max);
        if (Math.abs(s.at - s.shown) < 0.2) s.shown = s.at;
        this.clip = rect;
        this.current = s;
        scissor(rect.x, rect.y, rect.width, rect.height);
        return rect.y - s.shown;
    }

    endList() {
        const s = this.current;
        const rect = this.clip;
        resetScissor();
        this.clip = null;
        if (!s.max) return;
        const size = Math.max(18, (rect.height * rect.height) / s.content);
        const y = rect.y + (s.shown / s.max) * (rect.height - size);
        const bar = { x: rect.x + rect.width - 4, y, width: 4, height: size };
        const grip = { x: rect.x + rect.width - 7, y: rect.y, width: 9, height: rect.height };
        const f = this.fade('bar ' + rect.x, this.over(grip) || (this.drag && this.drag.list === s));
        drawRound(bar.x + 1, y, 2 + f, size, 1.5, blend('border', 'borderStrong', 0.4 + f * 0.6));
        this.hit(
            grip,
            (mx, my) => {
                if (my < y || my > y + size) s.at = clamp(((my - rect.y - size / 2) / (rect.height - size)) * s.max, 0, s.max);
                this.drag = { list: s, y: my, from: s.at, perUnit: s.max / Math.max(1, rect.height - size) };
            },
            { silent: true }
        );
    }

    toTop(id) {
        if (this.lists[id]) this.lists[id].at = this.lists[id].shown = 0;
    }

    // One control of a settings page, drawn at y. Returns its height.
    control(widget, x, y, width) {
        widget.x = x;
        widget.y = y;
        widget.width = width;
        widget.clip = this.clip;
        const rect = { x, y, width, height: widget.height };
        const visible = !this.clip || (y + widget.height > this.clip.y && y < this.clip.y + this.clip.height);
        if (visible) {
            const inside = !this.clip || isInside(this.mx, this.my, this.clip);
            widget.draw(inside ? this.mx : -999, inside ? this.my : -999);
            this.hit(rect, (mx, my, button) => widget.handleClick(mx, my, button), { any: true, silent: true });
        }
        return widget.height;
    }

    // Settings that belong together, one below the other. The one under the mouse lights up. Returns the height of all.
    group(widgets, x, y, width) {
        let at = y;
        for (let i = 0; i < widgets.length; i++) {
            const row = { x: x - 8, y: at, width: width + 16, height: widgets[i].height + 2 };
            const f = this.fade('row ' + widgets[i].title, this.over(row));
            if (f) drawRound(row.x, row.y, row.width, row.height, RADIUS.CONTROL + 1, faded('hover', f * 0.45));
            this.control(widgets[i], x, at + 1, width);
            at += row.height;
        }
        return at - y;
    }

    // ---- Input ----
    _click(mx, my, button) {
        if (!this.isOpen) return;
        const popup = Dropdown.shown;
        if (popup) {
            Dropdown.shown = null;
            popup.clickPopup(mx, my);
            return;
        }
        TextInput.handleGlobalClick(mx, my);
        Slider.handleGlobalClick(mx, my);
        for (let i = this.hits.length - 1; i >= 0; i--) {
            const h = this.hits[i];
            if ((button !== 0 && !h.any) || !isInside(mx, my, h.rect) || (h.clip && !isInside(mx, my, h.clip))) continue;
            if (!h.silent) playClickSound();
            h.fn(mx, my, button);
            return;
        }
    }

    _drag(mx, my, button) {
        if (!this.isOpen || button !== 0) return;
        const d = this.drag;
        if (d && d.window) {
            this.moved.x = mx - d.x;
            this.moved.y = my - d.y;
        } else if (d && d.list) {
            d.list.at = d.list.shown = clamp(d.from + (my - d.y) * d.perUnit, 0, d.list.max);
        } else this.widgets().forEach((w) => w.handleMouseDrag && w.handleMouseDrag(mx, my));
    }

    _release() {
        this.drag = null;
        this.widgets().forEach((w) => w.handleMouseRelease && w.handleMouseRelease());
    }

    _scroll(mx, my, dir) {
        if (!this.isOpen) return;
        if (Dropdown.shown) return Dropdown.shown.scrollPopup(dir);
        Object.keys(this.lists).forEach((id) => {
            const s = this.lists[id];
            if (s.max && s.frame === this.frame && isInside(mx, my, s.rect)) s.at = clamp(s.at + (dir > 0 ? -34 : 34), 0, s.max);
        });
    }
}
