// Bazaar Flipper: buy orders at the top bid, turned into sell offers just below the lowest ask, spread over all order slots.
// What to flip and how much of it is worked out in services/BazaarFlipPlan.js; this file watches the orders and clicks.
//
// One pass: load prices -> open "Bazaar Orders" -> do what an order needs, one thing at a time, looking again after each (claim
// coins, flip a filled order, replace a beaten one) -> list goods from the inventory -> fill free slots with new orders -> wait.
// Only orders in our own book are touched. Orders placed by hand or by the co-op just count as used slots.

import { ConfigStore } from '../../config/ConfigStore';
import {
    closeCurrentContainer,
    getChatEventText,
    getItemDisplayName,
    isInSignGui,
    isWorldReady,
    stripFormatting
} from '../../core/Compat';
import { V6Promise, httpRequest } from '../../core/Concurrency';
import { humanMs } from '../../core/Humanize';
import { v6Log } from '../../core/Lifecycle';
import { MenuMacro, bagItems, coins, countItem, find, freeSlots, inLore, key, menuItems, plain, skip, title } from '../../core/MenuMacro';
import { allocate, eaten, evaluate, summarizeHistory, topAsk, topBid, unitsAhead } from '../../services/BazaarFlipPlan';
import { formatShortNum } from '../../services/MacroStatsTracker';
import { WorldInfo } from '../../services/WorldInfo';

const BAZAAR_URL = 'https://api.hypixel.net/v2/skyblock/bazaar';
const ITEMS_URL = 'https://api.hypixel.net/v2/resources/skyblock/items';
const HISTORY_URL = 'https://sky.coflnet.com/api/bazaar/'; // public prices of the last week, asked for by item id only
const HISTORY_MS = 4 * 3600000;
const HISTORY_ITEMS = 70;

const PER_PASS = 4; // new orders in one go, then the running ones get a look
const PATIENCE_H = 0.05; // units ahead of ours that sell within this time do not matter
const HOUR = 3600000;
const MIN = 60000;
const STACK_16 = ['ENDER_PEARL', 'SNOW_BALL', 'EGG', 'SIGN', 'BUCKET'];
const STACK_1 = ['CAKE', 'CARROT_STICK', 'POTION'];
// Items with an id of their own, such as Hot Potato Books, do not stack either, though the list does not call them unstackable.
const stackOf = (it) => (it.unstackable || it.has_uuid || STACK_1.includes(it.material) ? 1 : STACK_16.includes(it.material) ? 16 : 64);


const round1 = (v) => Math.round(v * 10) / 10;
const inOrders = () => title().includes('bazaar orders');
const inOptions = () => title().includes('order options');
class BazaarFlipperModule extends MenuMacro {
    constructor() {
        super({
            name: 'Bazaar Flipper',
            subcategory: 'Bazaar',
            description: 'Flips up to 28 Bazaar items at once: buy orders into sell offers, picked by margin, by how fast they really trade, and by what your purse can use best.',
            tooltip: 'Needs a Booster Cookie. Stand anywhere safe. Leaves orders you placed yourself alone.',
            theme: '#eab308',
            isMacro: true,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.orderLimit = 21;
        this.pursePct = 90;
        this.minMargin = 2.5;
        this.maxPart = 12;
        this.minProfit = 40000;
        this.clickDelay = 380;
        this.maxLoss = 3;
        this.stopLoss = 5;
        this.windDown = false;
        this.blacklist = [];

        this.addSlider('Order Limit', 2, 28, 21, (v) => (this.orderLimit = Math.round(Number(v) || 21)), 'Most orders at once: 14, 21 or 28, depending on your Bazaar Flipper upgrade.');
        this.addSlider('Purse Use %', 5, 100, 90, (v) => (this.pursePct = Number(v) || 90), 'How much of your purse may be tied up in buy orders.');
        this.addSlider('Max Per Item %', 3, 50, 12, (v) => (this.maxPart = Number(v) || 12), 'Most of your money in a single item. Lower spreads the risk wider.');
        this.addSlider('Min Margin %', 0.5, 30, 2.5, (v) => (this.minMargin = Number(v) || 2.5), 'Smallest profit after tax for an item to be considered.', { decimals: 1 });
        this.addSlider('Min Profit Per Order (k)', 5, 1000, 40, (v) => (this.minProfit = (Number(v) || 40) * 1000), 'Smaller orders are not worth their slot.');
        this.addSlider('Max Loss When Stuck %', 0, 20, 3, (v) => (this.maxLoss = Number(v) || 0), 'After 3 hours without selling, an offer may go this far below what it cost.', { decimals: 1 });
        this.addSlider('Stop Buying At Loss %', 1, 30, 5, (v) => (this.stopLoss = Number(v) || 5), 'No new buy orders once this session has lost this share of your money.');
        this.addSlider('Click Delay (ms)', 200, 1500, 380, (v) => (this.clickDelay = Number(v) || 380), 'Average time between two clicks. It varies like a person\'s.');
        this.addTextInput('Never Flip', 'Stock of Stonks', (v) => (this.blacklist = String(v || '').split(',').map(key).filter((n) => n)), 'Item names to leave out, separated by commas.');
        this.addToggle('Wind Down', (v) => (this.windDown = !!v), 'Buys nothing new, cancels open buy orders, sells what is left and then stops.', false);

        this.items = null; // id -> { name, single }
        this.byName = {};
        this.history = {};
        this.historyFails = 0;
        this.beats = {}; // id -> how often others beat the best price while we watched
        this.last = {};
        this.products = null;
        this.pricesAt = 0;
        this.book = null;
        this.steps = [];

        this.on('tick', () => this._tick());
        this.on('chat', (event) => this._onChat(getChatEventText(event)));
        this.on('worldUnload', () => {
            this.steps = [];
            this.idleSince = Date.now();
            this.nextPassAt = Date.now() + 15000;
        });
    }

    // ---- The book: our own orders and goods, kept over restarts so that no cost price is ever lost ----------------------

    _load() {
        let book = null;
        this.bookKey = this._bookKey();
        try {
            book = JSON.parse(String(ConfigStore.getValue(this.name, this.bookKey, 'null')));
        } catch (error) {}
        this.book = Object.assign({ lots: [], bag: {}, fills: {}, pending: [], limit: 0, limitAt: 0, profit: 0, savedAt: Date.now() }, book || {});
        if (Date.now() - this.book.limitAt > 24 * HOUR) this.book.limit = 0; // an upgrade raises it
        // Yesterday's fills say less about today.
        const fade = Math.pow(0.5, Math.max(0, Date.now() - this.book.savedAt) / (24 * HOUR));
        Object.keys(this.book.fills).forEach((id) => {
            const f = this.book.fills[id];
            Object.keys(f).forEach((k) => (f[k] *= fade));
            if (f.buyHours + f.sellHours < 0.05) delete this.book.fills[id];
        });
    }

    _save() {
        this.book.savedAt = Date.now();
        ConfigStore.setValue(this.name, this.bookKey, JSON.stringify(this.book, (k, v) => (k === 'row' ? undefined : v)));
    }

    _limit() {
        return Math.min(this.orderLimit, this.book.limit || 28);
    }

    _tax() {
        const limit = this.book.limit || this.orderLimit; // the same upgrade gives slots and lowers the tax
        return limit >= 28 ? 0.01 : limit >= 21 ? 0.01125 : 0.0125;
    }

    // What an offer must cost at least to give back what the goods cost.
    _floor(cost, listedAt) {
        const stuck = listedAt && Date.now() - listedAt > 3 * HOUR;
        return Math.ceil(((cost * (stuck ? 1 - this.maxLoss / 100 : 1.002)) / (1 - this._tax())) * 10) / 10;
    }

    _toBag(id, name, qty, cost, since) {
        if (qty <= 0) return;
        const b = this.book.bag[id] || { name, qty: 0, cost: 0, since: since || Date.now() };
        b.cost = (b.cost * b.qty + cost * qty) / (b.qty + qty);
        b.qty += qty;
        this.book.bag[id] = b;
        this._save();
    }

    _drop(lot) {
        this.book.lots = this.book.lots.filter((l) => l !== lot);
        this._save();
    }

    // ---- Start, stop, pace ------------------------------------------------------------------------------------------------

    onEnable() {
        if (!isWorldReady()) return this.abort('world_not_ready');
        if (!this._bookKey()) {
            this.message('&cNo profile in the tab list. Be on SkyBlock first.');
            return this.abort('not_on_skyblock');
        }
        this.requestUngrab();
        this._load();
        this.steps = [];
        this.busy = false;
        this.blank = 0;
        this.saidFull = false;
        this.skip = {};
        this.failed = 0;
        this.placed = 0;
        this.queue = [];
        this.idleSince = Date.now(); // a late answer to the last session may still open the Bazaar
        this.historyFails = 0;
        this.historyPause = 0;
        this.placeAfter = 0;
        this.openCount = this.book.lots.length;
        this.sessionProfit = 0;
        this.startedAt = Date.now();
        this.nextPassAt = 0;
        this.nextFetchAt = 0;
        this.fetchedAt = 0;
        this.estimate = 0;
        this.status = 'Starting';
        this.message('&aOn. Purse: &6' + formatShortNum(WorldInfo.getPurse()) + '&a, ' + this.book.lots.length + ' orders in the book.');
    }

    onDisable() {
        this.steps = [];
        this.busy = false;
        if (title()) closeCurrentContainer();
        if (!this.book) return;
        this._save();
        this.message('&cOff. &fProfit this session: &a' + formatShortNum(this.sessionProfit || 0) + '&f. ' + this.book.lots.length + ' orders stay open and are picked up again next time.');
    }

    _tick() {
        if (!isWorldReady() || !this.book) return;
        const now = Date.now();
        if (!this.busy && now >= this.nextFetchAt) this._refresh();
        const step = this.steps[0];
        if (!step) {
            if (now < this.nextPassAt || now - this.fetchedAt > 90000) return;
            if (Client.isInGui()) {
                // An answer that came late opens our menu once more. Any other menu, or the chat, is the player's.
                if (now - this.idleSince < 40000 && (isInSignGui() || /bazaar|➜|order options|confirm (buy|sell)|how (many|much) do you|what price/.test(title()))) closeCurrentContainer();
                return;
            }
            return this._startPass();
        }
        this._runStep(now);
    }

    _failedTask(error) {
        const soft = !!(error && error.soft);
        v6Log('Flipper', (this.task || 'pass') + ' failed: ' + (error && error.message) + (soft ? '' : ' ' + (error && error.stack)));
        if (this.taskId) this.skip[this.taskId] = Date.now() + 10 * MIN;
        this.taskId = null;
        this.steps = [];
        if (error && error.mild && this.queue && this.queue.length) return this._nextBuy();
        closeCurrentContainer();
        this.idleSince = Date.now();
        this.failed++;
        // Lag or a server restart passes. The orders must not stand alone for the rest of the day because of it.
        if (this.failed === 8) this.message('&eThe Bazaar does not answer (' + (error && error.message) + '). Trying again every 5 minutes.');
        this.nextPassAt = Date.now() + (this.failed >= 8 ? 5 * MIN : humanMs(2500 * this.failed));
    }

    _startPass() {
        const book = this._bookKey();
        if (!book) return (this.nextPassAt = Date.now() + 5000); // between two servers, or not on SkyBlock
        if (book !== this.bookKey) {
            this.message('&cThis is another profile. Stopped, the orders of the other one stay in its book.');
            return this.toggle(false);
        }
        this.placed = 0;
        this.actions = 0;
        this._openOrders();
    }

    _refresh() {
        this.busy = true;
        if (!this.products) this.status = 'Reading prices';
        const session = this.getSessionToken();
        const done = (ok) => {
            if (!this.isSessionValid(session)) return;
            this.busy = false;
            this.nextFetchAt = Date.now() + 20000;
            if (ok) this.fetchedAt = Date.now();
        };
        this._fetch().then(
            () => done(true),
            (error) => {
                v6Log('Flipper', 'prices failed: ' + (error && (error.statusCode || error.message || error)));
                done(false);
            }
        );
    }

    // ---- Prices -------------------------------------------------------------------------------------------------------------

    _fetch() {
        const items = this.items ? null : httpRequest({ url: ITEMS_URL, json: true, timeout: 20000 });
        const bazaar = httpRequest({ url: BAZAAR_URL, json: true, timeout: 20000 });
        const got = (data) => {
            if (!data || !data.success) throw new Error('no prices');
            if (data.lastUpdated !== this.pricesAt) this._watch(data);
            return this._loadHistory();
        };
        if (!items) return bazaar.then(got);
        return items
            .then((data) => {
                const out = {};
                const seen = {};
                for (let i = 0; i < data.items.length; i++) {
                    const it = data.items[i];
                    const name = plain(it.name);
                    if (!it.id || !name) continue;
                    out[it.id] = { name, stack: stackOf(it) };
                    seen[name.toLowerCase()] = (seen[name.toLowerCase()] || []).concat(it.id);
                }
                this.items = out;
                this.byName = seen;
                return bazaar;
            })
            .then(got);
    }

    _watch(data) {
        const gap = (data.lastUpdated - this.pricesAt) / HOUR;
        const hours = gap < 0.1 ? gap : 0; // after a longer break only the starting point is new
        const mine = {};
        this.book.lots.forEach((l) => (mine[l.id + l.side + l.price] = true));
        Object.keys(data.products).forEach((id) => {
            if (!this.items[id]) return;
            const bid = topBid(data.products[id]);
            const ask = topAsk(data.products[id]);
            const before = this.last[id];
            if (before && hours) {
                const b = this.beats[id] || (this.beats[id] = { buy: 0, sell: 0, hours: 0, ateBuy: 0, ateSell: 0 });
                const old = this.products[id];
                const now = data.products[id];
                const q = now.quick_status || {};
                b.hours += hours;
                // No more than an hour's worth at once: somebody pulling a giant order is not a sale.
                b.ateBuy += Math.min(eaten(old && old.sell_summary, now.sell_summary, 'buy'), Number(q.sellMovingWeek) / 168);
                b.ateSell += Math.min(eaten(old && old.buy_summary, now.buy_summary, 'sell'), Number(q.buyMovingWeek) / 168);
                // What went on two hours ago matters less than the last minutes.
                if (b.hours > 2) Object.keys(b).forEach((k) => (b[k] *= 0.5));
                if (bid > before[0] + 0.05 && !mine[id + 'buy' + bid]) b.buy++;
                if (ask < before[1] - 0.05 && !mine[id + 'sell' + ask]) b.sell++;
            }
            this.last[id] = [bid, ask];
        });
        this.products = data.products;
        this.pricesAt = data.lastUpdated;
    }

    // The week's prices of the items most likely to be picked, a few at a time, so that a freak price is known for what it is.
    _loadHistory() {
        const now = Date.now();
        if (now < this.historyPause) return null;
        const biggest = (this._worth() * this.maxPart) / 100;
        const wanted = this.book.lots
            .concat(
                this._candidates(true)
                    .map((c) => Object.assign(c, { most: Math.floor(Math.min(c.fits, biggest / c.bid, c.speed * 1.5)) }))
                    .filter((c) => c.most >= 1 && c.unit * c.most >= this.minProfit)
                    .sort((a, b) => (b.unit * b.most) / (b.most / b.speed + 0.12) - (a.unit * a.most) / (a.most / a.speed + 0.12))
                    .slice(0, HISTORY_ITEMS)
            )
            .filter((c) => !this.history[c.id] || now - this.history[c.id].at > HISTORY_MS)
            .slice(0, 24);
        if (!wanted.length) return null;
        this.historyFails = 0;
        this.status = 'Reading price history';
        let left = V6Promise.resolve();
        const one = (c) =>
            httpRequest({ url: HISTORY_URL + encodeURIComponent(c.id) + '/history/week', json: true, timeout: 8000 }).then(
                (rows) => {
                    const pairs = [];
                    for (let i = rows.length - 1; i >= 0; i--) pairs.push([Number(rows[i].buy), Number(rows[i].sell)]);
                    this.history[c.id] = { at: Date.now(), sum: summarizeHistory(pairs, 2, this._tax()) };
                    this.historyFails = 0;
                },
                () => {
                    if (++this.historyFails >= 3) this.historyPause = Date.now() + 5 * MIN;
                }
            );
        for (let i = 0; i < wanted.length; i += 4) {
            const group = wanted.slice(i, i + 4);
            left = left.then(() => (this.historyFails >= 3 ? null : V6Promise.all(group.map(one))));
        }
        return left;
    }

    _opts() {
        return { tax: this._tax(), minRoi: this.minMargin / 100, maxRoi: 1, minPrice: 50, minPerHour: 3, share: 0.6, holdHours: 1.5, minProfit: this.minProfit, maxPart: this.maxPart / 100 };
    }

    // An order that is already in may earn less than a new one has to, or it would be cancelled over every wobble.
    _judge(id, running) {
        const h = this.history[id];
        const opts = this._opts();
        if (running) opts.minRoi *= 0.6;
        const product = this.products[id];
        return product ? evaluate(product, { history: h && h.sum, beats: this.beats[id], fills: this.book.fills[id] }, opts) : null;
    }

    _candidates(withUnknown) {
        const now = Date.now();
        const held = {};
        bagItems().forEach((it) => it && (held[key(getItemDisplayName(it))] = true));
        this.book.lots.forEach((l) => (held[key(l.name)] = true));
        Object.keys(this.book.bag).forEach((id) => (held[key(this.book.bag[id].name)] = true));
        (this.others || []).forEach((name) => (held[name] = true));
        const room = Math.max(0, freeSlots() - 2);
        const out = [];
        Object.keys(this.products).forEach((id) => {
            const item = this.items[id];
            if (!item || item.stack === 1 || Math.max(this.skip[id] || 0, this.skip[id + 'again'] || 0) > now) return; // one per slot fills the inventory at once
            const name = item.name.toLowerCase();
            // Two products of the same name: the search cannot tell them apart.
            if (held[name] || this.byName[name].filter((x) => this.products[x]).length > 1) return;
            if (this.blacklist.some((b) => name.includes(b))) return;
            const known = !!(this.history[id] && this.history[id].sum);
            if (!withUnknown && !known && now >= this.historyPause) return;
            const c = this._judge(id);
            // Without its history a fat margin may just be a freak price.
            if (c && (withUnknown || known || c.now < 0.15)) out.push(Object.assign(c, { id, name: item.name, fits: room * item.stack }));
        });
        return out;
    }

    // ---- The orders menu ----------------------------------------------------------------------------------------------------------

    _openOrders() {
        this._do('look', null, [this._command('managebazaarorders', () => inOrders() && !!find('Close')), this._then('look', () => this._look())]);
    }

    _rows() {
        return menuItems()
            .map((s) => {
                const m = s.name.match(/^(BUY|SELL) (.+)$/);
                if (!m) return null;
                const amount = inLore(s.item, /^(?:Order|Offer) amount: ([\d,]+)x/i);
                const filled = inLore(s.item, /^Filled: ([\d,.]+[kmb]?)\/([\d,.]+[kmb]?)/i);
                const price = inLore(s.item, /^Price per unit: ([\d,.]+) coins/i);
                const goods = inLore(s.item, /^You have ([\d,]+) items? to claim/i);
                const total = amount ? coins(amount[1]) : 0;
                const full = !!inLore(s.item, /^Filled: .* 100%/i);
                return {
                    slot: s.slot,
                    side: m[1].toLowerCase(),
                    name: key(m[2]),
                    total,
                    filled: full ? total : filled ? coins(filled[1]) : 0,
                    full,
                    price: price ? coins(price[1]) : 0,
                    goods: goods ? coins(goods[1]) : 0,
                    money: !!inLore(s.item, /^You have .* coins to claim/i),
                };
            })
            .filter((r) => r && r.price > 0);
    }

    _rowOf(lot) {
        return () => {
            const r = inOrders() && this._rows().find((x) => x.side === lot.side && x.name === key(lot.name) && Math.abs(x.price - lot.price) < 0.06);
            return r ? { slot: r.slot, item: Player.getContainer().getItems()[r.slot] } : null;
        };
    }

    // Matches the menu with the book. An order that stays gone was finished or cancelled by hand.
    _sync(rows) {
        const now = Date.now();
        const left = rows.slice();
        const takeRow = (side, name, test) => {
            const i = left.findIndex((r) => r.side === side && r.name === key(name) && test(r));
            return i < 0 ? null : left.splice(i, 1)[0];
        };
        const at = (price) => (r) => Math.abs(r.price - price) < 0.06;
        this.book.lots.forEach((lot) => {
            lot.row = takeRow(lot.side, lot.name, at(lot.price));
            // The answer to a flip got lost, but the menu shows the offer.
            if (!lot.row && lot.flipTo) {
                lot.row = takeRow('sell', lot.name, at(lot.flipTo));
                if (lot.row) this._flipped(lot, lot.flipTo, lot.row.total);
            }
            if (lot.row) this._learn(lot, now);
        });
        // The same for orders: noted down before the last click, so one that was placed is never forgotten.
        this.book.pending = this.book.pending.filter((p) => {
            const row = takeRow(p.side, p.name, (r) => r.total === p.qty && Math.abs(r.price / p.price - 1) < 0.02);
            if (row) this._placed(p, row.price).row = row;
            return !row && now - p.at < 2 * MIN;
        });
        const gone = this.book.lots.filter((l) => !l.row);
        if (gone.length >= 3 && gone.length > this.book.lots.length * 0.7) {
            // Nearly all at once: perhaps the menu was not complete yet. Still so at the third look: the player cleared them by hand.
            if (++this.blank < 3) return false;
            this.message('&e' + gone.length + ' of my orders are gone, so you took them out yourself. Starting afresh.');
        }
        this.blank = 0;
        gone.forEach((lot) => {
            if (now - lot.at < 20000) return;
            if (!lot.goneAt) lot.goneAt = now;
            if (now - lot.goneAt < 30000) return;
            this._drop(lot);
            // Goods that came back from it. A sold offer leaves none, and what the player owns himself stays his.
            const most = lot.side === 'buy' ? lot.qty - (lot.claimed || 0) : lot.cancelling ? lot.qty - (lot.sold || 0) : 0;
            const have = countItem(lot.name) - ((this.book.bag[lot.id] || {}).qty || 0);
            this._toBag(lot.id, lot.name, Math.min(have, most), lot.cost, lot.listedAt);
        });
        this.others = left.map((r) => r.name);
        this.openCount = rows.length;
        this._save();
        return true;
    }

    // How fast our own orders really fill. Hours nobody watched count only as far as they are counted, and old ones fade.
    _learn(lot, now) {
        lot.goneAt = 0;
        const f = this.book.fills[lot.id] || (this.book.fills[lot.id] = { bought: 0, buyHours: 0, sold: 0, sellHours: 0 });
        const units = lot.side === 'buy' ? 'bought' : 'sold';
        const hours = lot.side === 'buy' ? 'buyHours' : 'sellHours';
        const gap = Math.max(1e-6, (now - (lot.seenAt || lot.at)) / HOUR);
        const part = Math.min(1, 0.25 / gap);
        f[units] += Math.max(0, lot.row.filled - (lot.filled || 0)) * part;
        f[hours] += gap * part;
        if (f[hours] > 3) {
            f[units] /= 2;
            f[hours] /= 2;
        }
        lot.filled = lot.row.filled;
        lot.seenAt = now;
    }

    _placed(p, price) {
        const now = Date.now();
        const lot = { id: p.id, name: p.name, side: p.side, qty: p.qty, price, cost: p.side === 'buy' ? price : p.cost, at: now, seenAt: now, listedAt: p.listedAt || now, filled: 0, sold: 0 };
        this.book.lots.push(lot);
        if (p.side === 'sell') delete this.book.bag[p.id];
        this.failed = 0;
        this._save();
        return lot;
    }

    _pend(p) {
        this.book.pending = this.book.pending.filter((x) => x.id !== p.id || x.side !== p.side).concat(Object.assign(p, { at: Date.now() }));
        this._save();
    }

    _unpend(p) {
        this.book.pending = this.book.pending.filter((x) => x !== p);
    }

    _flipped(lot, price, qty) {
        const now = Date.now();
        Object.assign(lot, { side: 'sell', cost: lot.price, price, qty, at: now, listedAt: now, seenAt: now, filled: 0, sold: 0, claimed: 0, flipTo: 0 });
        this.failed = 0;
        this._save();
    }

    _beaten(lot) {
        const product = this.products[lot.id];
        // Another order of our own in front is no competition.
        const own = this.book.lots.reduce((s, l) => s + (l !== lot && l.id === lot.id && l.side === lot.side && (lot.side === 'buy' ? l.price > lot.price : l.price < lot.price) ? l.qty - (l.filled || 0) : 0), 0);
        const ahead = unitsAhead(product, lot.side, lot.price) - own;
        const q = (product && product.quick_status) || {};
        const perHour = Number((lot.side === 'buy' ? q.sellMovingWeek : q.buyMovingWeek) || 0) / 168;
        return this.pricesAt > lot.at + 5000 && ahead > Math.max(perHour * PATIENCE_H, (lot.qty - lot.filled) * 0.05);
    }

    // One look at the orders: does the most useful thing there is to do, or goes on to selling and buying.
    _look() {
        if (!this._sync(this._rows())) return this._rest(12000);
        const now = Date.now();
        const lots = this.book.lots.filter((l) => l.row && (this.skip[l.id + l.side] || 0) <= now);
        const again = () => this._openOrders();
        if (++this.actions > 40) return this._rest();

        const paid = lots.find((l) => l.row.money);
        if (paid) return this._claim(paid, again);
        const full = lots.find((l) => l.side === 'buy' && l.row.full);
        if (full) {
            // Through the inventory if there is room, to list with the game's own "-0.1" button.
            const bag = this.book.bag[full.id];
            const fits = full.row.goods <= freeSlots() * this.items[full.id].stack && countItem(full.name) === (bag ? bag.qty : 0);
            return fits ? this._take(full) : this._flip(full, again);
        }

        const bad = lots
            .map((lot) => ({ lot, why: this._trouble(lot, now) }))
            .filter((x) => x.why)
            .sort((a, b) => b.lot.qty * b.lot.price - a.lot.qty * a.lot.price)[0];
        if (bad) return this._cancel(bad.lot, bad.why, again);
        return this._sellBag();
    }

    _trouble(lot, now) {
        if (lot.side === 'buy' && this.windDown) return 'winding down';
        if (now < this.placeAfter) return null; // it could not be placed again
        if (lot.side === 'buy') {
            if (this.blacklist.some((b) => key(lot.name).includes(b))) return 'on the Never Flip list';
            if (this.items[lot.id] && this.items[lot.id].stack === 1) return 'does not stack';
            const c = this._judge(lot.id, true);
            if (!c) return now - lot.at > 2 * MIN ? 'no longer worth it' : null;
            if (this._beaten(lot)) return 'outbid';
            if (now - lot.at > 3 * HOUR && lot.filled < lot.qty * 0.5) return 'too slow';
            return null;
        }
        // Its goods have to fit back into the inventory.
        const item = this.items[lot.id];
        if (!item || !this._beaten(lot)) return null;
        const left = lot.qty - lot.filled;
        if (left > 36 * item.stack && !lot.told) {
            lot.told = true;
            this.message('&eSomebody sells ' + lot.name + ' cheaper, but ' + left + ' of them do not fit into an inventory. That offer has to wait, or you move it by hand.');
        }
        if (left > freeSlots() * item.stack) return null;
        const next = round1(topAsk(this.products[lot.id]) - 0.1);
        return next < lot.price && next >= this._floor(lot.cost, lot.listedAt) ? 'undercut' : null;
    }

    _claim(lot, next) {
        this.status = 'Claiming ' + lot.name;
        this._do('claim ' + lot.name, lot.id + lot.side, [
            this._then('ready', () => (this.ack = null)),
            this._click(this._rowOf(lot), 'LEFT', null, this._acked(/Claimed|nothing to claim|space required/i)),
            this._then('claimed', () => {
                if (/space required/i.test(this.ack)) throw skip('inventory full');
                this.failed = 0;
            }),
            // The menu is drawn anew a moment after the chat line.
            { label: 'menu', run: (step, now) => now - step.at > 2500 || !this._rows().some((r) => r.side === lot.side && r.name === key(lot.name) && r.money && Math.abs(r.price - lot.price) < 0.06) },
            this._then('next', next),
        ]);
    }

    // Takes the goods of a filled buy order and lists them right away, in the slot it leaves.
    _take(lot) {
        this.status = 'Claiming ' + lot.name;
        this._do('take ' + lot.name, lot.id + lot.side, [
            this._then('ready', () => (this.ack = null)),
            this._click(this._rowOf(lot), 'LEFT', null, this._acked(/Claimed|nothing to claim|space required/i)),
            // The chat line, which books them, can be faster than the goods.
            { label: 'goods', run: (step, now) => now - step.at > 5000 || (!!this.book.bag[lot.id] && countItem(lot.name) >= this.book.bag[lot.id].qty) },
            this._then('list', () => {
                if (this.book.lots.includes(lot)) return this._openOrders(); // not all of it fitted
                this.failed = 0;
                this.openCount--;
                return this._sellBag(lot.id);
            }),
        ]);
    }

    // Without room for the goods a filled order becomes a sell offer directly. That way the price goes on a sign.
    _flip(lot, next) {
        this.status = 'Flipping ' + lot.name;
        let price = 0;
        this._do('flip ' + lot.name, lot.id + lot.side, [
            this._click(this._rowOf(lot), 'RIGHT', null, inOptions),
            this._click('Flip Order', 'LEFT', (item) => {
                const best = inLore(item, /^- ([\d,.]+) coins each/i);
                price = Math.max(this._floor(lot.price), round1((best ? coins(best[1]) : topAsk(this.products[lot.id])) - 0.1));
                this.ack = null;
                lot.flipTo = price;
                this._save();
            }, isInSignGui),
            this._sign(() => price.toFixed(1)),
            { label: 'flipped', run: () => this._acked(/Order Flipped/i)() },
            this._then('book', () => {
                const n = this.ack.match(/Flipped! ([\d,]+)x/i);
                this._flipped(lot, price, n ? coins(n[1]) : lot.qty - (lot.claimed || 0));
                this.message('&fFlipped &b' + lot.qty.toLocaleString() + 'x ' + lot.name + '&f: ' + formatShortNum(lot.cost) + ' -> &e' + formatShortNum(price) + '&f, &a+' + formatShortNum((price * (1 - this._tax()) - lot.cost) * lot.qty) + '&f when sold.');
                next();
            }),
        ]);
    }

    _cancel(lot, why, next) {
        this.status = 'Moving ' + lot.name;
        v6Log('Flipper', 'cancel ' + lot.side + ' ' + lot.name + ' at ' + lot.price + ' ' + lot.filled + '/' + lot.qty + ': ' + why);
        const steps = [];
        let before = 0;
        let back = 0;
        if (lot.row.goods > 0) {
            if (lot.row.goods > freeSlots() * this.items[lot.id].stack) {
                this.skip[lot.id + lot.side] = Date.now() + 2 * MIN;
                return next();
            }
            steps.push(
                this._click(this._rowOf(lot), 'LEFT', () => (this.ack = null), this._acked(/Claimed|nothing to claim|space required/i)),
                this._then('claimed', () => {
                    if (/space required/i.test(this.ack)) throw skip('inventory full');
                })
            );
        }
        steps.push(
            // Right click: left would claim whatever came in this very second.
            this._click(this._rowOf(lot), 'RIGHT', null, inOptions),
            this._click('Cancel Order', 'LEFT', () => {
                this.ack = null;
                lot.cancelling = true;
                before = countItem(lot.name);
            }, this._acked(/Cancelled!|goods to claim|space required/i)),
            this._then('cancelled', () => {
                lot.cancelling = false;
                if (/goods to claim|space required/i.test(this.ack)) return this._openOrders(); // more came in: look again
                this.failed = 0;
                this._drop(lot);
                const n = this.ack.match(/Refunded ([\d,]+)x/i);
                if (lot.side === 'sell') this._toBag(lot.id, lot.name, (back = n ? coins(n[1]) : lot.qty - (lot.sold || 0)), lot.cost, lot.listedAt);
                if (why === 'outbid') this.again = { id: lot.id, qty: lot.qty - (lot.claimed || 0) };
                else if (lot.side === 'buy') this.skip[lot.id + 'again'] = Date.now() + 20 * MIN; // what we got of it is still sold
                this.openCount--;
                return null;
            }),
            // The chat line can be faster than the goods.
            { label: 'goods', run: (step, now) => countItem(lot.name) >= before + back || now - step.at > 5000 },
            this._then('again', () => {
                // Straight back to the front with it, before others do the same.
                if (lot.side === 'sell') return this._sellBag(lot.id);
                return this._rebid(next);
            })
        );
        this._do('cancel ' + lot.name, lot.id + lot.side, steps);
    }

    _rebid(next) {
        const a = this.again;
        this.again = null;
        // With enough of it to sell already, the slot is worth more to another item.
        const bag = a && this.book.bag[a.id];
        if (a && ((bag && bag.qty >= a.qty * 0.35) || this.book.lots.some((l) => l.id === a.id && l.side === 'sell'))) return next();
        const c = a && !this._tooDeep() && Date.now() > this.placeAfter ? this._judge(a.id, true) : null;
        if (!c) return next();
        const qty = Math.min(a.qty, Math.floor(this._money() / c.bid));
        if (qty < 1 || c.unit * qty < this.minProfit * 0.5) return next();
        return this._buy(Object.assign(c, { id: a.id, name: this.items[a.id].name, qty }), next);
    }

    // ---- Selling and buying ----------------------------------------------------------------------------------------------------------

    _openProduct(name) {
        const page = () => !!find('Create Buy Order') && !!find('Create Sell Offer');
        return [
            // Only results for this very search: the menu of the item before may still be open.
            this._command('bz ' + name, () => title().startsWith('bazaar') && !!find(name)),
            this._click(() => (title().startsWith('bazaar') ? find(name) : null), 'LEFT', null, page),
        ];
    }

    // `note` writes the order down with the price on the button, before the click that places it.
    _confirm(button, done, note) {
        return this._click(() => (title().includes('confirm') ? find(button) : null), 'LEFT', (item) => {
            const m = inLore(item, /^Price per unit: ([\d,.]+) coins/i);
            this.ack = null;
            note(m ? coins(m[1]) : 0);
        }, done);
    }

    _sellBag(first) {
        // A few pieces of an order that is still filling can wait for the rest of it.
        const small = (id) => this.book.lots.some((l) => l.id === id && l.side === 'buy' && this.book.bag[id].qty < l.qty * 0.35);
        const ids = Object.keys(this.book.bag).filter((id) => (this.skip[id] || 0) <= Date.now() && !small(id));
        const id = first && ids.includes(first) ? first : ids[0];
        if (!id) return this._buyMore();
        const b = this.book.bag[id];
        const have = countItem(b.name);
        const now = Date.now();
        if (have > b.qty) {
            // "Create Sell Offer" takes all of it, and the rest is not ours to sell.
            if (!b.told) this.message('&eYou have ' + (have - b.qty) + 'x ' + b.name + ' of your own in the inventory. Put it away, then I can sell the ' + b.qty + 'x from the flip.');
            b.told = true;
            this.skip[id] = now + 3 * MIN;
            return this._sellBag();
        }
        if (have < b.qty) {
            // On its way, or gone by hand: only believe it after a while.
            if (!b.shortAt) b.shortAt = now;
            if (now - b.shortAt < 90000) {
                this.skip[id] = now + 5000;
                return this._sellBag();
            }
            if (have) b.qty = have;
            else delete this.book.bag[id];
            this._save();
            return this._sellBag();
        }
        b.shortAt = 0;
        if (this.openCount >= this._limit() || now < this.placeAfter) return this._rest();

        this.status = 'Listing ' + b.name;
        let price = 0;
        let qty = 0;
        let note = null;
        const floor = this._floor(b.cost, b.since);
        const read = (item) => {
            const n = inLore(item, /^Selling: ([\d,]+)x/i);
            qty = n ? coins(n[1]) : have;
            if (qty !== have) throw skip('would sell ' + qty + ' instead of ' + have + ' ' + b.name);
        };
        const best = () => {
            const s = find('Best Offer -0.1');
            const m = s && inLore(s.item, /^Unit price: ([\d,.]+) coins/i);
            return m ? coins(m[1]) : 0;
        };
        const steps = this._openProduct(b.name).concat([
            this._click('Create Sell Offer', 'LEFT', null, () => !!find('Best Offer -0.1')),
            this._then('price', () => {
                const top = best();
                const cheap = top < floor;
                price = cheap ? floor : top;
                const rest = this.steps.slice(1);
                this.steps = this.steps.slice(0, 1).concat(cheap ? [this._click('Custom Price', 'LEFT', read, isInSignGui), this._sign(() => price.toFixed(1))] : [this._click('Best Offer -0.1', 'LEFT', (item) => (read(item), (price = best() || price)))], rest);
            }),
            this._confirm('Sell Offer', this._acked(/Sell Offer Setup|maximum of|on cooldown/i), (shown) => {
                price = shown || price;
                this._pend((note = { id, name: b.name, side: 'sell', qty, price, cost: b.cost, listedAt: b.since }));
            }),
            this._then('listed', () => {
                this._unpend(note);
                if (!/Sell Offer Setup/i.test(this.ack)) return this._rest();
                this._placed(note, price);
                this.openCount++;
                this.message('&fListed &b' + qty.toLocaleString() + 'x ' + b.name + '&f at &e' + formatShortNum(price) + '&f, &a+' + formatShortNum((price * (1 - this._tax()) - b.cost) * qty) + '&f when sold.');
                return this._openOrders();
            }),
        ]);
        return this._do('sell ' + b.name, id, steps);
    }

    _tooDeep() {
        return this.windDown || this.sessionProfit < -(this._worth() * this.stopLoss) / 100;
    }

    // Purse, goods and open orders together.
    _worth() {
        const bag = this.book.bag;
        return WorldInfo.getPurse() + this.book.lots.reduce((s, l) => s + (l.qty - (l.sold || l.claimed || 0)) * (l.side === 'buy' ? l.price : l.cost), 0) + Object.keys(bag).reduce((s, id) => s + bag[id].qty * bag[id].cost, 0);
    }

    // What may still go into buy orders.
    _money() {
        const worth = this._worth();
        const purse = WorldInfo.getPurse();
        return Math.max(0, Math.min(purse * 0.98, (worth * this.pursePct) / 100 - (worth - purse)));
    }

    _buyMore() {
        if (this.windDown && !this.book.lots.length && !Object.keys(this.book.bag).length) {
            this.message('&aEverything is sold.');
            return this.toggle(false);
        }
        const free = this._limit() - this.openCount;
        if (free <= 0 || this._tooDeep() || Date.now() < this.placeAfter) return this._rest();
        const money = this._money();
        if (freeSlots() <= 2) {
            if (!this.saidFull) this.message('&eFree some inventory slots: orders are only as big as what fits in there.');
            this.saidFull = true;
            return this._rest();
        }
        const opts = this._opts();
        opts.biggest = (this._worth() * this.maxPart) / 100;
        const plan = money > 0 ? allocate(this._candidates(false), money, free, opts) : [];
        this.queue = plan.slice(0, PER_PASS);
        this.estimate = plan.reduce((s, c) => s + c.perHour, 0);
        return this._nextBuy();
    }

    _nextBuy() {
        const c = this.queue.shift();
        if (c && Date.now() >= this.placeAfter) return this._buy(c, () => this._nextBuy());
        // Came in with a full hand: look after the running orders, then go on buying.
        return this.placed >= PER_PASS ? this._rest(3000) : this._rest();
    }

    _buy(c, next) {
        this.status = 'Buying ' + c.name;
        let price = 0;
        let note = null;
        const check = (item) => {
            const m = inLore(item, /^(?:Unit price|Price per unit): ([\d,.]+) coins/i);
            price = m ? coins(m[1]) : 0;
            if (inLore(item, /can't afford/i)) throw skip('cannot afford ' + c.name, true);
            // Far off the plan means the price moved or it is a different item altogether.
            if (!(price > c.bid * 0.9 && price < c.bid * (1 + Math.min(0.03, c.now * 0.3)))) throw skip(c.name + ' costs ' + price + ', planned ' + c.bid, true);
        };
        this._do('buy ' + c.name, c.id, this._openProduct(c.name).concat([
            this._click('Create Buy Order', 'LEFT', null, () => !!find('Custom Amount')),
            this._click('Custom Amount', 'LEFT', (item) => {
                const m = inLore(item, /^Buy up to ([\d,]+)x/i);
                if (m) c.qty = Math.min(c.qty, coins(m[1]));
            }, isInSignGui),
            this._sign(() => c.qty),
            this._click('Top Order +0.1', 'LEFT', check),
            this._confirm('Buy Order', this._acked(/Buy Order Setup|maximum of|on cooldown|enough coins|afford/i), (shown) => {
                price = shown || price;
                this._pend((note = { id: c.id, name: c.name, side: 'buy', qty: c.qty, price }));
            }),
            this._then('ordered', () => {
                this._unpend(note);
                if (/Buy Order Setup/i.test(this.ack)) {
                    this._placed(note, price);
                    this.openCount++;
                    this.placed++;
                    this.message('&fOrdered &b' + c.qty.toLocaleString() + 'x ' + c.name + '&f at &e' + formatShortNum(price) + ' &7(margin ' + (c.now * 100).toFixed(1) + '%, sells ' + formatShortNum(c.bought) + '/h)');
                }
                next();
            }),
        ]));
    }

    _rest(ms) {
        this.steps = [];
        this.taskId = null;
        this.failed = 0;
        this.idleSince = Date.now();
        if (title()) closeCurrentContainer();
        this.status = 'Watching ' + this.book.lots.length + ' orders';
        this.nextPassAt = Date.now() + humanMs(ms || 18000);
    }

    // ---- Chat ----------------------------------------------------------------------------------------------------------------------------

    _onChat(raw) {
        const text = stripFormatting(String(raw || '')).trim();
        if (!text.startsWith('[Bazaar]') || !this.book) return;
        if (!/Submitting|escrow|Claiming order|Cancelling order|was filled/i.test(text)) this.ack = text;
        const max = text.match(/maximum of (\d+) Bazaar orders/i);
        if (max) {
            this.book.limit = Number(max[1]);
            this.book.limitAt = Date.now();
            this.openCount = this.book.limit;
            this._save();
        }
        if (/on cooldown/i.test(text)) this.placeAfter = Date.now() + 45000;
        if (/was filled/i.test(text)) this.nextPassAt = Math.min(this.nextPassAt, Date.now() + humanMs(2500));

        const goods = text.match(/Claimed ([\d,]+)x (.+) worth .* bought for ([\d,.]+[kmb]?) each/i);
        if (goods) {
            const n = coins(goods[1]);
            const from = this.book.lots.filter((l) => l.side === 'buy' && key(l.name) === key(goods[2]) && Math.abs(l.price / coins(goods[3]) - 1) < 0.02)[0];
            if (!from) return;
            from.claimed = (from.claimed || 0) + n;
            this._toBag(from.id, from.name, n, from.cost);
            if (from.claimed >= from.qty) this._drop(from);
            return;
        }

        const sale = text.match(/Claimed ([\d,.]+[kmb]?) coins from selling ([\d,]+)x (.+) at ([\d,.]+[kmb]?) each/i);
        if (!sale) return;
        const qty = coins(sale[2]);
        const price = coins(sale[4]);
        const near = (l) => Math.abs(l.price - price);
        const lot = this.book.lots.filter((l) => l.side === 'sell' && key(l.name) === key(sale[3])).sort((a, b) => near(a) - near(b))[0];
        if (!lot) return;
        const profit = coins(sale[1]) - lot.cost * qty;
        this.sessionProfit += profit;
        this.book.profit += profit;
        lot.sold = (lot.sold || 0) + qty;
        this.message('&fSold &b' + qty.toLocaleString() + 'x ' + lot.name + '&f: ' + (profit < 0 ? '&c' : '&a+') + formatShortNum(profit) + '&f. Session: &a' + formatShortNum(this.sessionProfit) + '&f.');
        if (lot.sold >= lot.qty) this._drop(lot);
        else this._save();
    }

    // ---- What the HUD card shows ----

    getHudStatus() {
        return this.status;
    }

    getHudProfit() {
        return { total: this.sessionProfit || 0, perHour: ((this.sessionProfit || 0) * HOUR) / Math.max(3 * MIN, Date.now() - this.startedAt) };
    }

    getHudMetrics() {
        if (!this.book) return [];
        const buys = this.book.lots.filter((l) => l.side === 'buy').length;
        return [
            { label: 'Orders', value: buys + ' buy, ' + (this.book.lots.length - buys) + ' sell' },
            { label: 'Purse and orders', value: formatShortNum(this._worth()) },
            { label: 'All time', value: (this.book.profit < 0 ? '' : '+') + formatShortNum(this.book.profit) },
        ];
    }
}

export const BazaarFlipper = new BazaarFlipperModule();
