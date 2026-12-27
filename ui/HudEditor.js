// Puts the HUD card where the user wants it: drag it, it snaps to edges and center lines, the wheel changes its size.

import { HUD } from '../modules/visuals/HUD';
import { Screen } from './Screen';
import { Appearance, FontSizes, RADIUS, THEME, applyAppearance, clamp, drawBox, drawCentered, drawRect, faded, getTextWidth, isInside, screenSize } from './UiTheme';

const SNAP = 5;
const EDGE = 14;

class HudEditorScreen extends Screen {
    constructor() {
        super('Canorus HUD Editor', 'Move the HUD', 0, 0);
    }

    onOpen() {
        HUD.editing = true;
    }

    onClose() {
        HUD.editing = false;
        applyAppearance({ hudX: Appearance.hudX, hudY: Appearance.hudY, hudRight: Appearance.hudRight, hudBottom: Appearance.hudBottom, hudScale: Appearance.hudScale });
    }

    _frame() {
        if (!this.isOpen) return;
        this.dt = 0.016;
        this.hits = [];
        const s = screenSize();
        this.mx = Number(Client.getMouseX());
        this.my = Number(Client.getMouseY());
        drawRect(0, 0, s.w, s.h, faded('bg', 0.45));
        if (this.snapX !== undefined) drawRect(this.snapX, 0, 0.5, s.h, THEME.accent);
        if (this.snapY !== undefined) drawRect(0, this.snapY, s.w, 0.5, THEME.accent);
        HUD.drawCard(true);
        const r = HUD.rect;
        const over = isInside(this.mx, this.my, r);
        const line = over || this.drag ? THEME.accent : THEME.borderStrong;
        drawRect(r.x - 2, r.y - 2, r.width + 4, 0.75, line);
        drawRect(r.x - 2, r.y + r.height + 1.5, r.width + 4, 0.75, line);
        drawRect(r.x - 2, r.y - 2, 0.75, r.height + 4, line);
        drawRect(r.x + r.width + 1.5, r.y - 2, 0.75, r.height + 4, line);
        this.hit(r, (mx, my) => (this.drag = { hud: true, x: mx - r.x, y: my - r.y }), { silent: true });

        const text = 'Drag the card. Turn the wheel to resize it: ' + Appearance.hudScale + '%';
        const w = getTextWidth(text, FontSizes.BODY) + 24;
        const x = (s.w - w) / 2;
        const y = s.h * 0.62;
        drawBox(x, y, w, 52, RADIUS.WINDOW, THEME.surface, THEME.border);
        drawCentered(text, s.w / 2, y + 13, FontSizes.BODY, THEME.text);
        this.button({ x: s.w / 2 - 84, y: y + 26, width: 80, height: 18 }, 'Reset', null, () => Object.assign(Appearance, { hudX: EDGE, hudY: EDGE, hudRight: false, hudBottom: false, hudScale: 100 }));
        this.button({ x: s.w / 2 + 4, y: y + 26, width: 80, height: 18 }, 'Done', 'main', () => this.close());
    }

    _drag(mx, my) {
        if (!this.drag) return;
        const s = screenSize();
        const r = HUD.rect;
        // One axis at a time: where the card would land, and the line it sticks to if one is near.
        const place = (want, size, room) => {
            const spots = [
                [EDGE, EDGE],
                [(room - size) / 2, room / 2],
                [room - size - EDGE, room - EDGE],
            ];
            for (let i = 0; i < spots.length; i++) if (Math.abs(want - spots[i][0]) < SNAP) return spots[i];
            return [clamp(want, 0, room - size), undefined];
        };
        const h = place(mx - this.drag.x, r.width, s.w);
        const v = place(my - this.drag.y, r.height, s.h);
        this.snapX = h[1];
        this.snapY = v[1];
        // Kept as the distance to the nearer edge, so it stays there in another window size and when the card grows.
        const right = h[0] + r.width / 2 > s.w / 2;
        const bottom = v[0] + r.height / 2 > s.h / 2;
        Object.assign(Appearance, { hudRight: right, hudBottom: bottom, hudX: Math.round(right ? s.w - h[0] - r.width : h[0]), hudY: Math.round(bottom ? s.h - v[0] - r.height : v[0]) });
    }

    _release() {
        this.drag = null;
        this.snapX = this.snapY = undefined;
    }

    _scroll(mx, my, dir) {
        Appearance.hudScale = clamp(Appearance.hudScale + (dir > 0 ? 5 : -5), 70, 160);
    }
}

export const HudEditor = new HudEditorScreen();
