// /networth: what a player owns and what it is worth, in the manner of SkyCrypt, with a search through every storage.
// The tooltip is Minecraft's own, with our price below it.

import { getMinecraft, safeJavaType } from '../core/Compat';
import { formatShortNum } from '../services/MacroStatsTracker';
import { loadNetworth, search } from '../services/Networth';
import { mix } from './Schemes';
import { Screen } from './Screen';
import { TextInput } from './TextInput';
import { FontSizes, RADIUS, RGB, THEME, clamp, color, cut, drawCentered, drawCircle, drawRight, drawRound, drawText, faded, getTextWidth } from './UiTheme';

const Holder = safeJavaType('com.chattriggers.ctjs.api.render.DrawContextHolder');
const Component = safeJavaType('net.minecraft.network.chat.Component');
const TooltipLine = safeJavaType('net.minecraft.client.gui.screens.inventory.tooltip.ClientTooltipComponent');
const Positioner = safeJavaType('net.minecraft.client.gui.screens.inventory.tooltip.DefaultTooltipPositioner');
const ItemUtils = safeJavaType('de.hysky.skyblocker.utils.ItemUtils');
const JavaList = safeJavaType('java.util.ArrayList');

const BODY = FontSizes.BODY;
const SLOT = 19;
const PAD = 6;
const TITLE = 18;
const FRESH = 60000; // opened again within this time, it shows what it has
const RARITIES = { COMMON: 0xffffff, UNCOMMON: 0x55ff55, RARE: 0x5555ff, EPIC: 0xaa00aa, LEGENDARY: 0xffaa00, MYTHIC: 0xff55ff, DIVINE: 0x55ffff, SPECIAL: 0xff5555, VERY_SPECIAL: 0xff5555, ULTIMATE: 0xaa0000, ADMIN: 0xaa0000 };

// The interface font has no stars and other signs of Hypixel's; the tooltip shows them.
const readable = (name) => name.replace(/[^\x20-\x7e\u00a0-\u024f]/g, '').replace(/\s+/g, ' ').trim();
const amount = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+$)/g, ',');

class NetworthScreen extends Screen {
    constructor() {
        super('Canorus Networth', 'Networth', 800, 460);
        this.page = 'overview';
        this.query = '';
        this.player = '';
        this.data = null;
        this.error = '';
        this.loading = false;
        this.search = new TextInput('', '', (text) => {
            this.query = String(text || '').trim();
            this.toTop('pages');
        }, true);
        this.search.placeholder = 'Search every storage';

        this.renderer.render2D(() => this.isOpen && this._tooltip(), { cached: true, allowInStreamerMode: true });
    }

    // Without a name: the player's own.
    show(name) {
        const player = String(name || Player.getName());
        if (player.toLowerCase() !== this.player.toLowerCase()) {
            this.player = player;
            this.data = null;
            this.page = 'overview';
        }
        this.search.text = this.search.value = this.query = '';
        if (!this.data || Date.now() - this.data.at > FRESH) this.load();
        this.open();
    }

    load() {
        const player = this.player;
        this.loading = true;
        this.error = '';
        loadNetworth(player, (error, data) => {
            if (player !== this.player) return; // somebody else was asked for meanwhile
            this.loading = false;
            this.error = error || '';
            if (data) this.data = data;
            this.found = null;
        });
    }

    sideWidth(width) {
        return this.data ? clamp(width * 0.2, 112, 156) : 0;
    }

    heading() {
        const d = this.data;
        const taken = Math.min(190, this.box.width * 0.28) + 72;
        if (!d) return { title: 'Networth', note: this.player, taken };
        if (this.query) {
            const f = this._found();
            const places = f.pages.length === 1 ? f.pages[0].page.title : f.pages.length + ' places';
            return { title: f.count ? amount(f.count) + ' found' : 'Nothing found', note: f.count ? places + ', worth ' + formatShortNum(f.value) + (f.inLore ? ', by description' : '') : '', taken };
        }
        const section = d.sections.find((x) => x.id === this.page);
        return section ? { title: section.title, note: formatShortNum(section.value), taken } : { title: 'Networth', note: this.player + ', ' + d.profile + ', level ' + d.level, taken };
    }

    draw(area) {
        this.hovered = null;
        const s = this.search;
        s.width = Math.min(190, area.width * 0.28);
        s.height = 20;
        s.x = this.headerRight - s.width;
        s.y = area.y - 28.5;
        s.draw(this.mx, this.my);
        this.hit(s.inputRect, (mx, my) => s.handleClick(mx, my), { silent: true });
        this.button({ x: s.x - 62, y: area.y - 27.5, width: 56, height: 18 }, this.loading ? 'Loading' : 'Refresh', null, () => this.load(), this.loading);
        const d = this.data;

        if (!d) {
            const x = area.x + 20;
            drawText(this.error ? 'That did not work' : 'Loading', x, area.y + 24, FontSizes.TITLE, THEME.text, true);
            drawText(cut(this.error || 'Reading the profile and the prices.', area.width - 40, BODY), x, area.y + 39, BODY, THEME.muted);
            return;
        }
        const side = this.sideWidth(area.width);
        this._sidebar({ x: area.x, y: area.y, width: side, height: area.height }, d);
        const r = { x: area.x + side + 18, y: area.y, width: area.width - side - 30, height: area.height - 10 };
        if (this.error) {
            drawText(cut(this.error + ' This is from before.', r.width - 6, BODY), r.x, r.y + 5, BODY, THEME.danger);
            r.y += 15;
            r.height -= 15;
        }
        const section = d.sections.find((x) => x.id === this.page);
        if (this.query) this._results(r);
        else if (section) this._pages(section.pages.map((page) => ({ page })), r);
        else this._overview(r, d);
    }

    _go(id) {
        this.page = id;
        this.search.text = this.search.value = this.query = '';
        this.toTop('pages');
    }

    _sidebar(r, d) {
        const rows = [{ id: 'overview', title: 'Overview', value: d.total }].concat(d.sections);
        let y = this.list('side', { x: r.x, y: r.y, width: r.width, height: r.height - 8 }, rows.length * 22);
        rows.forEach((s) => {
            const row = { x: r.x + 8, y, width: r.width - 16, height: 21 };
            const on = !this.query && s.id === this.page;
            const f = this.fade('page ' + s.id, this.over(row));
            if (on || f) drawRound(row.x, row.y, row.width, row.height, RADIUS.CONTROL + 1, on ? THEME.hover : faded('hover', f * 0.5));
            const value = formatShortNum(s.value);
            drawText(cut(s.title, row.width - getTextWidth(value, BODY) - 20, BODY, on), row.x + 8, y + 10.5, BODY, on || f ? THEME.text : THEME.muted, on);
            drawRight(value, row.x + row.width - 7, y + 10.5, BODY, on ? THEME.text : THEME.muted);
            this.hit(row, () => this._go(s.id));
            y += 22;
        });
        this.endList();
    }

    // ---- Overview ----
    _overview(r, d) {
        const two = r.width > 440;
        const w = two ? (r.width - 30) / 2 : r.width - 8;
        const ROW = 22;
        const top = this.list('overview', { x: r.x - 9, y: r.y, width: r.width + 17, height: r.height }, this.tall || 0);
        let y = top;
        if (d.hidden) {
            drawText(cut('The inventories are hidden. Turn on the inventory API in SkyBlock\'s settings.', r.width, BODY), r.x, y + 5, BODY, THEME.warning);
            y += 18;
        }
        const total = formatShortNum(d.total);
        drawText(total, r.x, y + 13, 26, THEME.text, true);
        drawText(amount(d.total) + ' coins', r.x + getTextWidth(total, 26, true) + 10, y + 18, BODY, THEME.muted);

        // One bar for everything: each part as long as its share, from the accent down to grey in the order of the list below.
        y += 38;
        const full = r.width - 8;
        const shade = (i) => color(mix(RGB.accent, RGB.border, Math.min(1, i / Math.max(1, Math.min(7, d.breakdown.length - 1)))));
        const share = d.breakdown.map((b) => Math.max(2, (b.value / d.total) * full));
        const scale = (full - (share.length - 1) * 1.5) / share.reduce((a, b) => a + b, 0);
        let at = r.x;
        share.forEach((part, i) => {
            const width = part * scale;
            drawRound(at, y, width, 12, 2.5, shade(i));
            at += width + 1.5;
        });
        y += 30;

        const start = y;
        const head = (title, x) => drawText(title, x, y, FontSizes.TITLE, THEME.text, true);
        head('Where it is', r.x);
        y += 13;
        d.breakdown.forEach((b, i) => {
            const row = { x: r.x - 8, y, width: w + 16, height: ROW };
            const f = b.id ? this.fade('part ' + b.id, this.over(row)) : 0;
            if (f) drawRound(row.x, y, row.width, ROW, RADIUS.CONTROL + 1, faded('hover', f * 0.5));
            const mid = y + ROW / 2;
            const part = (b.value / d.total) * 100;
            drawCircle(r.x + 3, mid, 3, shade(i));
            drawText(cut(b.title, w - 110, BODY), r.x + 14, mid, BODY, THEME.text);
            drawRight(formatShortNum(b.value), r.x + w - 36, mid, BODY, THEME.text);
            drawRight(part.toFixed(part < 10 ? 1 : 0) + '%', r.x + w, mid, BODY, THEME.muted);
            if (b.id) this.hit(row, () => this._go(b.id));
            y += ROW;
        });
        drawText(cut('Hypixel updates this every few minutes.', w, BODY), r.x, y + 10, BODY, THEME.muted);
        y += 26;
        const left = y;

        const x = two ? r.x + w + 22 : r.x;
        if (two) y = start;
        head('Most valuable', x);
        y += 13;
        d.best.forEach((b, i) => {
            const row = { x: x - 8, y, width: w + 16, height: ROW };
            const f = this.fade('best ' + i, this.over(row));
            if (f) drawRound(row.x, y, row.width, ROW, RADIUS.CONTROL + 1, faded('hover', f * 0.5));
            const mid = y + ROW / 2;
            this.icon(b.item.stack, x - 2, y + 3);
            const value = formatShortNum(b.item.price);
            const room = w - 22 - getTextWidth(value, BODY) - 12;
            const name = cut(readable(b.item.name), room, BODY);
            drawText(name, x + 20, mid, BODY, THEME.text);
            const used = getTextWidth(name, BODY) + 7;
            if (room - used > 40) drawText(cut(b.page.title, room - used, BODY), x + 20 + used, mid, BODY, THEME.muted);
            drawRight(value, x + w, mid, BODY, THEME.text);
            if (this.over(row)) this.hovered = b.item;
            this.hit(row, () => this._go(b.section.id));
            y += ROW;
        });
        this.tall = Math.max(left, y) - top + 4;
        this.endList();
    }

    // ---- Inventories ----
    // Looked up again only when the words or the profile change, not every frame.
    _found() {
        const key = this.query + '|' + this.data.at;
        if (!this.found || this.found.key !== key) this.found = Object.assign(search(this.data, this.query), { key });
        return this.found;
    }

    _results(r) {
        const f = this._found();
        if (f.count) this._pages(f.pages, r);
        else drawText(cut('No item has "' + this.query + '" in its name or description.', r.width, BODY), r.x, r.y + 6, BODY, THEME.muted);
    }

    // Pages side by side as far as there is room, each on its own card. With `hits` only those slots stay bright.
    _pages(list, area) {
        const rect = { x: area.x - 2, y: area.y, width: area.width + 10, height: area.height };
        const boxes = [];
        let x = 0;
        let y = 0;
        let tall = 0;
        list.forEach((entry) => {
            const p = entry.page;
            const width = Math.max(p.cols * SLOT + PAD * 2 - 1, 90);
            const height = TITLE + Math.ceil(p.items.length / p.cols) * SLOT + PAD - 1;
            if (x && x + width > area.width - 4) {
                x = 0;
                y += tall + 8;
                tall = 0;
            }
            boxes.push({ entry, x, y, width, height });
            x += width + 8;
            tall = Math.max(tall, height);
        });
        const top = this.list('pages', rect, y + tall + 4);
        boxes.forEach((b) => {
            const by = top + b.y;
            if (by > rect.y + rect.height || by + b.height < rect.y) return;
            this._page(b.entry, area.x + b.x, by, b.width, b.height);
        });
        this.endList();
    }

    _page(entry, x, y, width, height) {
        const p = entry.page;
        drawRound(x, y, width, height, RADIUS.CARD, THEME.raised);
        const value = formatShortNum(p.value);
        drawText(cut(p.title, width - PAD * 2 - getTextWidth(value, BODY) - 6, BODY, true), x + PAD, y + 9.5, BODY, THEME.text, true);
        drawRight(value, x + width - PAD, y + 9.5, BODY, THEME.muted);
        for (let i = 0; i < p.items.length; i++) {
            const slot = { x: x + PAD + (i % p.cols) * SLOT, y: y + TITLE + Math.floor(i / p.cols) * SLOT, width: SLOT - 1, height: SLOT - 1 };
            if (slot.y > this.clip.y + this.clip.height || slot.y + SLOT < this.clip.y) continue;
            const item = p.items[i];
            const hit = entry.hits && entry.hits[i];
            if (hit) drawRound(slot.x - 1, slot.y - 1, SLOT + 1, SLOT + 1, 4, THEME.accent);
            drawRound(slot.x, slot.y, SLOT - 1, SLOT - 1, 3, THEME.surface);
            if (!item) continue;
            if (RARITIES[item.rarity]) drawRound(slot.x, slot.y, SLOT - 1, SLOT - 1, 3, color(RARITIES[item.rarity], 0.22));
            if (!item.stack) drawCentered('?', slot.x + 9, slot.y + 9, BODY, THEME.muted);
            this.icon(item.stack, slot.x + 1, slot.y + 1, { count: !item.many, dim: entry.hits && !hit ? 'raised' : null, label: item.many ? formatShortNum(item.count).replace(/\.\d+/, '') : '' });
            if (this.over(slot)) this.hovered = item;
        }
    }

    // ---- The layer above the window and the items ----
    _tooltip() {
        const item = this.hovered;
        if (!item) return;
        const g = Holder.currentContext;
        const lines = new JavaList();
        const add = (component) => lines.add(TooltipLine.create(component.getVisualOrderText()));
        const say = (text) => add(Component.literal(text));
        if (item.stack) {
            add(item.stack.getHoverName());
            const lore = ItemUtils.getLore(item.stack);
            for (let i = 0; i < lore.size(); i++) add(lore.get(i));
        } else say(item.name);
        say('');
        if (item.many) say('\u00A77Amount: \u00A7f' + amount(item.count));
        say(item.price > 0 ? '\u00A77Value: \u00A76' + amount(item.price) + ' coins' : '\u00A77No price known');
        item.parts.slice(0, 7).forEach((p) => say('\u00A78 ' + p.name + ': \u00A77' + formatShortNum(p.price)));
        if (!item.counted) say('\u00A78Worn right now, counted under Inventory');
        g.nextStratum();
        g.tooltip(getMinecraft().font, lines, Math.floor(this.mx), Math.floor(this.my), Positioner.INSTANCE, null);
    }
}

export const NetworthGui = new NetworthScreen();
