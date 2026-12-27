// Short messages at the bottom right. They slide in, wait, and go; a click takes them away.

import { createResourceTracker } from '../core/Resources';
import { HUDSpace } from '../ui/HudSpace';
import { Appearance, FontSizes, RADIUS, THEME, drawCircle, drawCross, drawRound, drawText, getTextWidth, isInside, screenSize, wrap } from '../ui/UiTheme';

const BODY = FontSizes.BODY;
const MARGIN = 14;
const PAD = 11; // the same above the title and below the last line
const LINE = 11.5;
const SLIDE = 180;
const TONES = { SUCCESS: 'success', ERROR: 'danger', DANGER: 'danger', WARNING: 'warning', INFO: 'accent', 'CHECK-IN': 'accent' };
const tone = (type) => {
    const name = TONES[type];
    return name === 'danger' ? THEME.danger : name === 'warning' ? THEME.warning : name === 'accent' ? THEME.accent : THEME.success;
};

class NotificationManagerService {
    constructor() {
        this.items = [];
        this._resources = createResourceTracker('NotificationManager');
        this._resources.render2D(() => this._render());
        this._resources.on('guiMouseClick', (mx, my, button) => {
            const hit = button === 0 && this.items.find((n) => n.rect && isInside(mx, my, n.rect));
            if (hit) this._end(hit);
        });
        this._resources.onCleanup(() => (this.items = []));
    }

    add(title, description, type, duration) {
        const text = description instanceof Error ? description.message : description;
        const lines = text ? wrap(String(text), 200, BODY).slice(0, 5) : [];
        const width = Math.ceil(Math.max(150, getTextWidth(title, FontSizes.TITLE, true) + 46, lines.reduce((w, l) => Math.max(w, getTextWidth(l, BODY)), 0) + 38));
        const n = {
            title: String(title === undefined || title === null ? '' : title),
            lines,
            type,
            width,
            height: PAD * 2 + 7 + (lines.length ? 2.5 + lines.length * LINE : 0),
            at: Date.now(),
            until: duration === 'sticky' ? 0 : Date.now() + (duration > 0 ? duration : 5000),
            endAt: 0,
            rect: null,
        };
        n.startExit = () => this._end(n);
        this.items.unshift(n);
        if (this.items.length > 5) this._end(this.items[5]);
        this.items = this.items.slice(0, 6);
        if (!this._resources.isActive()) this._resources.activate();
        return n;
    }

    _end(n) {
        if (!n.endAt) n.endAt = Date.now();
    }

    resetAll() {
        this.items = [];
        this._resources.deactivate();
    }

    _render() {
        const now = Date.now();
        const s = screenSize();
        // Nothing is drawn in streamer mode: what ran out meanwhile goes without being shown again.
        this.items = this.items.filter((n) => (n.endAt ? now - n.endAt < SLIDE : !n.until || now - n.until < 1000));
        if (!this.items.length) return this._resources.deactivate();
        // Above the HUD card if that stands in the same corner.
        let bottom = s.h - MARGIN - (Appearance.hudRight && Appearance.hudBottom ? HUDSpace.height + 8 : 0);
        for (let i = 0; i < this.items.length; i++) {
            const n = this.items[i];
            if (n.until && now > n.until) this._end(n);
            const part = n.endAt ? 1 - (now - n.endAt) / SLIDE : Math.min(1, (now - n.at) / SLIDE);
            const shown = Appearance.calm ? 1 : 1 - Math.pow(1 - Math.max(0, part), 3);
            bottom -= n.height;
            n.y = n.y === undefined || Appearance.calm ? bottom : n.y + (bottom - n.y) * 0.25;
            // On whole pixels, or the letters blur.
            const x = Math.round((s.w - MARGIN - n.width + (1 - shown) * 24) * 2) / 2;
            const y = Math.round(n.y * 2) / 2;
            n.rect = { x, y, width: n.width, height: n.height };
            Render2D.save();
            Render2D.globalAlpha(shown);
            const mid = y + PAD + 3.5; // capitals are 7 high
            Render2D.drawDropShadow(x, y + 5, n.width, n.height, RADIUS.CARD, 18, 0, THEME.shadow);
            drawRound(x, y, n.width, n.height, RADIUS.CARD, THEME.raised);
            drawCircle(x + 14, mid, 2.75, tone(n.type));
            drawText(n.title, x + 24, mid, FontSizes.TITLE, THEME.text, true);
            if (Client.isInGui()) drawCross(x + n.width - 13, mid, 2.25, THEME.muted); // only there is a mouse to click it with
            for (let l = 0; l < n.lines.length; l++) drawText(n.lines[l], x + 24, mid + 14 + l * LINE, BODY, THEME.muted);
            Render2D.restore();
            bottom -= 8;
        }
        return null;
    }
}

export const NotificationManager = new NotificationManagerService();

export function showNotification(title, description, type, duration) {
    return NotificationManager.add(title, description, type || 'SUCCESS', duration);
}
