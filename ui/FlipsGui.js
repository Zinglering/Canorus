// Flip finder: what the calculator found, sorted, with the steps of the selected flip and a button that places its buy orders.

import { sendServerCommand } from '../core/Compat';
import { scheduleTicks } from '../core/Concurrency';
import { CroesusPrices } from '../modules/AutoCroesusPrices';
import { BazaarSession } from '../services/BazaarSession';
import { ComputeBridge } from '../services/ComputeBridge';
import { formatShortNum } from '../services/MacroStatsTracker';
import { showNotification } from '../services/NotificationManager';
import { WorldInfo } from '../services/WorldInfo';
import { Screen } from './Screen';
import { FontSizes, RADIUS, THEME, clamp, cut, drawRight, drawRound, drawText, faded, getTextWidth, wrap } from './UiTheme';

const BODY = FontSizes.BODY;
const ROW = 32;
const TABS = { All: 'ALL', 'Bazaar to NPC': 'BZ_NPC', 'Order flips': 'BZ_SPREAD', 'Craft for bazaar': 'BZ_BZ', 'Craft for auction': 'BZ_AH' };
const KINDS = { BZ_NPC: 'Sell to NPC', BZ_SPREAD: 'Order flip', BZ_BZ: 'Craft, bazaar', BZ_AH: 'Craft, auction' };
const SORT_MODES = ['Score', 'Profit', 'ROI %'];
const SORT_NAMES = ['Best overall', 'Profit', 'Margin'];

// "+303167/ea · 64x" becomes "64x, 303.2k each".
const amount = (f) => String(f.unit || '-').replace(/^\+?([\d.]+)\/ea · (\d+)x$/, (all, each, count) => count + 'x, ' + formatShortNum(Number(each)) + ' each');
const grouped = (text) => String(text || '').replace(/\d+(\.\d+)?/g, (n) => (Number(n) < 1000 ? n : String(Math.round(Number(n))).replace(/\B(?=(\d{3})+$)/g, ','))).replace(/ -> /g, ' + ').replace(/ @ /g, ' at ');

class FlipsScreen extends Screen {
    constructor() {
        super('Canorus Flips', 'Flip finder', 740, 430);
        this._tab = 'All';
        this._activeTab = 'ALL';
        this._sortIdx = 0;
        this._selectedFlip = null;
        this._data = null;
        this._error = '';
        this._refreshing = false;
        this._executingFlip = false;
    }

    onOpen() {
        this._runRustCompute();
        if (!this._data && !this._refreshing) this._refreshPrices();
    }

    _runRustCompute() {
        if (!ComputeBridge.isConnected()) {
            this._error = 'The calculator is not running. Type /canorus compute restart.';
            return;
        }
        const res = ComputeBridge.computeFlipsSync();
        if (res && res.categories) {
            this._data = res;
            this._error = '';
            const list = this._getFilteredList();
            if (list.length > 0) this._selectedFlip = list[0];
        } else {
            this._error = '';
        }
    }

    _refreshPrices() {
        if (this._refreshing) return;
        this._refreshing = true;
        this._error = '';
        CroesusPrices.updatePrices()
            .then(() => {
                this._refreshing = false;
                this._runRustCompute();
            })
            .catch((err) => {
                this._refreshing = false;
                this._error = 'Prices could not be loaded: ' + String(err && err.message ? err.message : err);
            });
    }

    _parseFlipOrders(flip) {
        if (!flip) return [];
        if (flip.cat === 'BZ_NPC' || flip.cat === 'BZ_SPREAD') {
            const m = String(flip.unit || '').match(/(\d+)x/i);
            const qty = m ? Math.max(1, Number(m[1])) : 64;
            return [{ name: flip.name, qty, budget: Math.max(1000, Number(flip.buy || 0) * 1.18) }];
        }
        // Craft recipe: "448x Enchanted Cobblestone (180000) + 1x Enchanted Redstone Block (52000)"
        const orders = [];
        const parts = String(flip.recipe || '').split(' + ');
        for (let i = 0; i < parts.length; i++) {
            const m = parts[i].trim().match(/^(\d+)x\s+(.+?)\s*\(([\d.]+)\)$/i);
            if (!m) continue;
            const qty = Math.max(1, Number(m[1]));
            const name = m[2].trim();
            const estCost = Number(m[3]) || Number(flip.buy || 100000);
            orders.push({ name, qty, budget: Math.max(1000, estCost * 1.2) });
        }
        return orders;
    }

    _executeFlip(flip) {
        if (!flip || this._executingFlip) return;
        const orders = this._parseFlipOrders(flip);
        if (orders.length === 0) {
            ChatLib.chat('&c[Canorus Flip] Could not parse buy orders for &f' + flip.name);
            return;
        }
        this._executingFlip = true;
        this.close();
        ChatLib.chat(
            '&6[Canorus Flip] &aExecuting &f' +
                flip.name +
                ' &7(' +
                orders.length +
                ' BZ Buy Order' +
                (orders.length > 1 ? 's' : '') +
                ', est. &a+$' +
                formatShortNum(flip.profit) +
                '&7)...'
        );

        let idx = 0;
        const runNext = () => {
            if (!this._executingFlip) return;
            if (idx >= orders.length) {
                this._executingFlip = false;
                const nextHint =
                    flip.cat === 'BZ_NPC'
                        ? 'Claim order & sell to NPC!'
                        : flip.cat === 'BZ_SPREAD'
                          ? 'Claim order & create Sell Offer!'
                          : flip.cat === 'BZ_AH'
                            ? 'Claim orders, craft ' + flip.name + ' & list on AH!'
                            : 'Claim orders, craft ' + flip.name + ' & sell on BZ!';
                ChatLib.chat('&6[Canorus Flip] &aAll orders placed! &f' + nextHint);
                showNotification('Flip Orders Placed', flip.name + ' — ' + nextHint, 'SUCCESS', 5000);
                return;
            }
            const cur = orders[idx++];
            ChatLib.chat(
                '&6[Canorus Flip] &7(' + idx + '/' + orders.length + ') Ordering &f' + cur.qty + 'x ' + cur.name + '&7...'
            );
            BazaarSession.createBuyOrder(cur.name, cur.qty, cur.budget, {
                ownerId: 'OSSMFlipExec',
                stepDelayTicks: 4,
            })
                .then(() => {
                    if (!this._executingFlip) return;
                    scheduleTicks(10, () => runNext(), { owner: 'OSSMFlipExec', scope: 'world' });
                })
                .catch((err) => {
                    this._executingFlip = false;
                    ChatLib.chat('&c[Canorus Flip] Stopped on ' + cur.name + ': &7' + String(err && err.message ? err.message : err));
                });
        };
        // Wait 4 ticks for FlipsGui to finish closing cleanly before opening /bz
        scheduleTicks(4, () => runNext(), { owner: 'OSSMFlipExec', scope: 'world' });
    }

    _getFilteredList() {
        if (!this._data || !this._data.categories) return [];
        const raw = this._data.categories[this._activeTab];
        if (!Array.isArray(raw)) return [];
        const list = raw.slice();
        const mode = SORT_MODES[this._sortIdx] || 'Score';
        if (mode === 'Profit') {
            list.sort((a, b) => Number(b.profit || 0) - Number(a.profit || 0));
        } else if (mode === 'ROI %') {
            list.sort((a, b) => Number(b.roi || 0) - Number(a.roi || 0));
        } else {
            list.sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
        }
        return list;
    }

    draw(area) {
        const right = this.headerRight;
        this.button({ x: right - 64, y: area.y - 28, width: 64, height: 19 }, this._refreshing ? 'Loading' : 'Refresh', null, () => this._refreshPrices(), this._refreshing);
        const sort = 'Sort: ' + SORT_NAMES[this._sortIdx];
        const sw = getTextWidth(sort, BODY) + 18;
        this.button({ x: right - 70 - sw, y: area.y - 28, width: sw, height: 19 }, sort, null, () => {
            this._sortIdx = (this._sortIdx + 1) % SORT_MODES.length;
            this.toTop('flips');
        });

        const x = area.x + 14;
        const w = area.width - 28;
        const under = this.tabs(x, area.y, Object.keys(TABS), this._tab, (name) => {
            this._tab = name;
            this._activeTab = TABS[name];
            this.toTop('flips');
            this._selectedFlip = this._getFilteredList()[0] || null;
        }, w);

        const stale = this._error && this._getFilteredList().length; // old flips stay, but not without a word
        if (stale) drawText(cut(this._error + ' These are the last known flips.', w, BODY), x, under + 12, BODY, THEME.danger);
        const y = under + (stale ? 24 : 9);
        const h = area.y + area.height - y;
        const side = clamp(w * 0.38, 180, 270);
        const list = this._getFilteredList();
        if (!list.length) {
            const text = this._error ? ['Something went wrong', this._error] : this._refreshing ? ['Loading prices', 'This takes a few seconds.'] : ['No flips here', 'Refresh to load the latest prices, or look at another tab.'];
            drawText(text[0], x, y + 20, FontSizes.TITLE, this._error ? THEME.danger : THEME.text, true);
            wrap(text[1], w, BODY).forEach((line, i) => drawText(line, x, y + 35 + i * 12, BODY, THEME.muted));
            return;
        }

        const rect = { x: area.x, y, width: area.width - side - 8, height: h - 10 };
        const top = this.list('flips', rect, list.length * (ROW + 2));
        const from = Math.max(0, Math.floor((rect.y - top) / (ROW + 2)));
        for (let i = from; i < list.length; i++) {
            const f = list[i];
            const row = { x: area.x + 9, y: top + i * (ROW + 2), width: rect.width - 14, height: ROW };
            if (row.y > rect.y + rect.height) break;
            const on = this._selectedFlip && this._selectedFlip.id === f.id && this._selectedFlip.cat === f.cat;
            const over = this.fade('flip ' + f.cat + f.id, this.over(row));
            if (on || over) drawRound(row.x, row.y, row.width, ROW, RADIUS.CARD, on ? THEME.hover : faded('hover', over * 0.5));
            const profit = '+' + formatShortNum(f.profit);
            drawRight(profit, row.x + row.width - 9, row.y + 11, FontSizes.TITLE, THEME.success, true);
            drawRight(Number(f.roi || 0).toFixed(1) + '% margin', row.x + row.width - 9, row.y + 23, BODY, THEME.muted);
            drawText(cut(f.name, row.width - 90, FontSizes.TITLE, true), row.x + 9, row.y + 11, FontSizes.TITLE, THEME.text, true);
            drawText(cut(KINDS[f.cat] + ', ' + amount(f), row.width - 90, BODY), row.x + 9, row.y + 23, BODY, THEME.muted);
            this.hit(row, () => (this._selectedFlip = f));
        }
        this.endList();
        drawRound(area.x + area.width - side - 8, y, side - 2, h - 10, RADIUS.CARD, THEME.raised);
        if (this._selectedFlip) this._details(this._selectedFlip, { x: area.x + area.width - side + 4, y: y + 12, width: side - 26, height: h - 34 });
    }

    _details(f, r) {
        let y = r.y;
        wrap(f.name, r.width, FontSizes.TITLE).slice(0, 2).forEach((line) => {
            drawText(line, r.x, y + 5, FontSizes.TITLE, THEME.text, true);
            y += 13;
        });
        drawText(KINDS[f.cat] || '', r.x, y + 4, BODY, THEME.muted);
        y += 18;
        const rows = [['Costs', formatShortNum(f.buy)], ['Sells for', formatShortNum(f.sell)], ['Profit', '+' + formatShortNum(f.profit), THEME.success], ['Margin', Number(f.roi || 0).toFixed(1) + '%'], ['Amount', amount(f)]];
        if (f.vol > 0) rows.push(['Sold per week', formatShortNum(f.vol)]);
        rows.forEach((row) => {
            drawText(row[0], r.x, y + 4, BODY, THEME.muted);
            drawRight(cut(row[1], r.width * 0.65, BODY), r.x + r.width, y + 4, BODY, row[2] || THEME.text);
            y += 14;
        });
        y += 12;
        drawText('Steps', r.x, y, BODY, THEME.text, true);
        y += 13;
        const purse = Number(WorldInfo.getPurse() || 0);
        const single = f.cat === 'BZ_NPC' || f.cat === 'BZ_SPREAD'; // crafts are several orders, and you may own part of it
        const dear = purse > 0 && Number(f.buy || 0) > purse;
        const bottom = r.y + r.height - (dear ? 62 : 48);
        const lines = grouped(f.recipe).split(' + ').reduce((all, step) => all.concat(wrap(step, r.width, BODY)), []);
        for (let i = 0; i < lines.length && y < bottom; i++) {
            drawText(lines[i], r.x, y, BODY, THEME.muted);
            y += 11;
        }
        if (dear) drawText('Costs more than your purse (' + formatShortNum(purse) + ').', r.x, r.y + r.height - 52, BODY, THEME.warning);
        const go = { x: r.x, y: r.y + r.height - 44, width: r.width, height: 21 };
        if (this._executingFlip) {
            this.button(go, 'Cancel the running flip', 'danger', () => {
                this._executingFlip = false;
                BazaarSession.cancel();
                ChatLib.chat('&e[Canorus Flip] Cancelled the running flip.');
            });
        } else this.button(go, 'Place the buy orders', 'main', () => this._executeFlip(f), dear && single);
        const half = (r.width - 6) / 2;
        this.button({ x: r.x, y: r.y + r.height - 18, width: half, height: 18 }, 'Open bazaar', null, () => {
            this.close();
            sendServerCommand(single ? 'bz ' + f.name : 'bz');
        });
        const auction = f.cat === 'BZ_AH';
        this.button({ x: r.x + half + 6, y: r.y + r.height - 18, width: half, height: 18 }, auction ? 'Search auctions' : 'Copy steps', null, () => {
            if (auction) {
                this.close();
                sendServerCommand('ahs ' + f.name);
            } else {
                Client.copy(f.name + ': ' + f.recipe);
                showNotification('Copied', f.name, 'INFO', 2000);
            }
        });
    }
}

export const FlipsGui = new FlipsScreen();
