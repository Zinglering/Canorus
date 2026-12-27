// Auction Flipper: buys the underpriced BINs our own flip server (flipapi/) finds, and lists them again for what they are worth.
//
// Flips come once a minute, all together, and go to whoever is first. So between two batches the macro claims, lists and collects,
// and it is back with its hands free shortly before the next batch.
// Every purchase is written into the book before the click that pays for it. Only what is in the book is ever sold or collected.

import { ConfigStore } from '../../config/ConfigStore';
import { closeCurrentContainer, getChatEventText, getItemCustomDataString, getItemDisplayName, isInSignGui, isWorldReady, stripFormatting } from '../../core/Compat';
import { httpRequest, streamLines } from '../../core/Concurrency';
import { humanMs } from '../../core/Humanize';
import { v6Log } from '../../core/Lifecycle';
import { MenuMacro, bagItems, coins, find, freeSlots, inLore, key, menuItems, skip, title } from '../../core/MenuMacro';
import { formatShortNum } from '../../services/MacroStatsTracker';
import { WorldInfo } from '../../services/WorldInfo';

const MIN = 60000;
const HOUR = 60 * MIN;
const FRESH_MS = 8000; // an older flip is somebody else's by now
const QUIET_MS = 40000; // so long after a batch there is time for other things
const LOOK_MS = 5 * MIN;

const letters = (text) => key(text).replace(/[^a-z0-9]/g, '');
const like = (regex) => () => menuItems().find((s) => regex.test(s.name)) || null;
const inView = () => title() === 'bin auction view';
const inCreate = () => title() === 'create bin auction';
const inConfirm = () => title().startsWith('confirm');
const shownItem = () => (inView() ? menuItems().find((s) => s.slot === 13) || null : null);
// Hypixel's cut: 1 to 2.5% for listing, 1% for collecting a million or more.
const afterTax = (price) => price * (1 - (price < 10e6 ? 0.01 : price < 100e6 ? 0.02 : 0.025) - (price >= 1e6 ? 0.01 : 0));

// Tells one item from another of the same name. Things without an id of their own go by their name.
const identity = (item) => {
    // Only the item's own: a pet's inner data has a quoted "uuid" as well.
    const m = getItemCustomDataString(item).match(/(?:^|[{,])\s*uuid:\s*["']([0-9a-f]{8}-[0-9a-f-]{27})/i);
    return m ? m[1].toLowerCase() : 'name:' + letters(getItemDisplayName(item));
};
const bagHas = (id) => bagItems().some((it) => it && identity(it) === id);

class AuctionFlipperModule extends MenuMacro {
    constructor() {
        super({
            name: 'Auction Flipper',
            subcategory: 'Bazaar',
            description: 'Buys underpriced BIN auctions found by your own flip server and lists them again for what they are worth.',
            tooltip: 'Needs the flip server from the flipapi folder and a Booster Cookie. Only shows flips until Auto Buy is on.',
            theme: '#f59e0b',
            isMacro: true,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.autoBuy = false;
        this.sniper = false;
        this.maxPrice = 10e6;
        this.budget = 50e6;
        this.minProfit = 300000;
        this.minPercent = 10;
        this.minVolume = 3;
        this.maxOpen = 7;
        this.maxLoss = 10;
        this.buyDelay = 150;
        this.clickDelay = 380;
        this.server = 'http://127.0.0.1:8787';
        this.serverToken = '';
        this.blacklist = [];

        this.addToggle('Auto Buy', (v) => (this.autoBuy = !!v), 'Off: flips are only shown in chat. On: they are bought and listed again.', false);
        this.addSlider('Max Price (M)', 0.1, 500, 10, (v) => (this.maxPrice = (Number(v) || 10) * 1e6), 'Most to pay for one item.', { decimals: 1 });
        this.addSlider('Budget (M)', 1, 2000, 50, (v) => (this.budget = (Number(v) || 50) * 1e6), 'Most coins tied up in unsold flips at once.');
        this.addSlider('Min Profit (k)', 10, 10000, 300, (v) => (this.minProfit = (Number(v) || 300) * 1000), 'Smallest expected profit after tax.');
        this.addSlider('Min Profit %', 1, 100, 10, (v) => (this.minPercent = Number(v) || 10), 'Smallest expected profit compared to the price.');
        this.addSlider('Min Sales A Day', 0, 50, 3, (v) => (this.minVolume = Number(v) || 0), 'How often such an item must sell. Rare items can sit for days.');
        this.addSlider('Max Open Flips', 1, 14, 7, (v) => (this.maxOpen = Math.round(Number(v) || 7)), 'Leave some of your auction slots for yourself.');
        this.addSlider('Max Loss When Unsold %', 0, 50, 10, (v) => (this.maxLoss = Number(v) || 0), 'An item that found no buyer may be listed again this far below what it cost.');
        this.addToggle('Trust Asking Prices', (v) => (this.sniper = !!v), 'Also buys items nobody is known to have paid that much for. Risky.', false);
        this.addSlider('Buy Click Delay (ms)', 50, 1000, 150, (v) => (this.buyDelay = Number(v) || 150), 'Average reaction time while buying.');
        this.addSlider('Click Delay (ms)', 200, 1500, 380, (v) => (this.clickDelay = Number(v) || 380), 'Average reaction time for everything else.');
        this.addTextInput('Never Buy', '', (v) => (this.blacklist = String(v || '').split(',').map(key).filter((n) => n)), 'Item names to leave out, separated by commas.');
        this.addTextInput('Server Address', this.server, (v) => (this.server = String(v || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:8787'), 'Address of your flip server. Takes effect when the macro is turned on.');
        this.addTextInput('Server Token', '', (v) => (this.serverToken = String(v || '').trim()), 'FLIP_TOKEN of your server. Empty when you reach it through SSH.');

        this.book = null;
        this.steps = [];
        this.queue = [];

        this.on('tick', () => this._tick());
        this.on('chat', (event) => this._onChat(getChatEventText(event)));
        this.on('worldUnload', () => {
            this.steps = [];
            this.queue = [];
            this.menuAt = Date.now() + 5000; // an answer may still be on its way
            this.nextAt = Date.now() + 15000;
        });
    }

    // ---- Start and stop -------------------------------------------------------------------------------------------------------

    onEnable() {
        if (!isWorldReady()) return this.abort('world_not_ready');
        this.bookKey = this._bookKey();
        if (!this.bookKey) {
            this.message('&cNo profile in the tab list. Be on SkyBlock first.');
            return this.abort('not_on_skyblock');
        }
        let book = null;
        try {
            book = JSON.parse(String(ConfigStore.getValue(this.name, this.bookKey, 'null')));
        } catch (error) {}
        this.book = Object.assign({ lots: [], profit: 0 }, book || {});
        this.requestUngrab();
        this.steps = [];
        this.queue = [];
        this.failed = 0;
        this.batchAt = 0;
        this.nextAt = 0;
        this.nextLook = 0;
        this.menuAt = 0;
        this.sessionProfit = 0;
        this.bought = 0;
        this.missed = 0;
        this.seen = 0;
        this.offline = '';
        this.startedAt = Date.now();
        this.status = 'Connecting';
        this.message('&aOn, ' + (this.autoBuy ? 'buying up to &6' + formatShortNum(this.maxPrice) + '&a each' : 'only showing flips (Auto Buy is off)') + '. ' + this.book.lots.length + ' flips in the book.');
        this._connect();
    }

    onDisable() {
        if (this.stream) this.stream.close();
        this.stream = null;
        const ours = this.steps.length > 0;
        this.steps = [];
        this.queue = [];
        if (ours && title()) closeCurrentContainer();
        if (!this.book) return;
        this._save();
        this.message('&cOff. &fBought ' + this.bought + ', too late for ' + this.missed + '. Profit this session: &a' + formatShortNum(this.sessionProfit) + '&f. ' + this.book.lots.length + ' flips stay in the book.');
    }

    _save() {
        ConfigStore.setValue(this.name, this.bookKey, JSON.stringify(this.book));
    }

    _drop(lot) {
        this.book.lots = this.book.lots.filter((l) => l !== lot);
        this._save();
    }

    _set(lot, state) {
        lot.state = state;
        lot.tries = 0;
        this._save();
    }

    // ---- The server ---------------------------------------------------------------------------------------------------------------

    _headers() {
        return this.serverToken ? { Authorization: 'Bearer ' + this.serverToken } : {};
    }

    _connect() {
        const session = this.getSessionToken();
        this.stream = streamLines({
            // Everything, so that the settings here count at once; the batch also tells when the next one is due.
            url: this.server + '/api/flips/stream?minProfit=1&minPercent=0&finder=median,sniper',
            headers: this._headers(),
            readTimeout: 40000,
            onOpen: () => {
                if (!this.isSessionValid(session)) return;
                if (this.offline) this.message('&aConnected to the flip server again.');
                this.offline = '';
                this.status = 'Waiting for flips';
            },
            onLine: (line) => {
                if (this.isSessionValid(session) && line.startsWith('data: ')) this._onFlip(JSON.parse(line.slice(6)));
            },
            onEnd: (why) => {
                if (!this.isSessionValid(session)) return;
                if (!this.offline) this.message('&cNo connection to the flip server at ' + this.server + ' (' + (why === 'HTTP 401' ? 'wrong token' : why) + '). Trying again.');
                this.offline = why;
                this.status = 'No flip server';
                this.reconnectAt = Date.now() + 5000;
            },
        });
    }

    _onFlip(f) {
        const now = Date.now();
        this.batchAt = now;
        this.seen++;
        if (!this._wanted(f)) return;
        if (!this.autoBuy) {
            this.message('&fFlip: &b' + f.itemName + ' &6' + formatShortNum(f.startingBid) + '&f -> &e' + formatShortNum(f.target) + '&f, &a+' + formatShortNum(f.profit) + ' &7(' + f.percent + '%, ' + f.volume + ' a day) ' + f.command);
            return;
        }
        f.at = now;
        this.queue.push(f);
        this.queue.sort((a, b) => b.profit - a.profit);
    }

    _wanted(f) {
        if (f.finder !== 'median' && !this.sniper) return false;
        // Without known sales there is no number of sales a day either.
        if (f.finder === 'median' && f.volume < this.minVolume) return false;
        if (f.profit < this.minProfit || f.percent < this.minPercent || f.startingBid > this.maxPrice) return false;
        return !this.blacklist.some((b) => key(f.itemName).includes(b));
    }

    _tied() {
        return this.book.lots.reduce((s, l) => s + l.cost, 0);
    }

    _nextFlip(now) {
        while (this.queue.length) {
            const f = this.queue.shift();
            if (now - f.at > FRESH_MS || !this.autoBuy) continue;
            if (this.book.lots.length >= this.maxOpen || freeSlots() < 2) continue;
            if (this._tied() + f.startingBid > this.budget || f.startingBid > WorldInfo.getPurse()) continue;
            if (this.book.lots.some((l) => l.uuid === f.uuid)) continue;
            return f;
        }
        return null;
    }

    // ---- What to do next --------------------------------------------------------------------------------------------------------------

    _tick() {
        if (!isWorldReady() || !this.book) return;
        const now = Date.now();
        if (this.offline && now >= this.reconnectAt) {
            this.reconnectAt = now + 60000;
            this._connect();
        }
        if (this.steps.length) return this._runStep(now);
        if (now < this.nextAt) return;
        if (Client.isInGui()) {
            // An answer that came late opens our menu once more. Any other menu, or the chat, is the player's.
            if (now - this.menuAt < 15000 && (isInSignGui() || /auction/.test(title()))) closeCurrentContainer();
            return;
        }
        const flip = this._nextFlip(now);
        if (flip) return this._buy(flip);
        if (this.batchAt && (now - this.batchAt) % MIN > QUIET_MS) return;

        const profile = this._bookKey();
        if (!profile) return (this.nextAt = now + 5000); // between two servers, or not on SkyBlock
        if (profile !== this.bookKey) {
            this.message('&cThis is another profile. Stopped, the flips of the other one stay in its book.');
            return this.toggle(false);
        }
        const ready = this.book.lots.filter((l) => (l.waitUntil || 0) <= now);
        const paid = ready.find((l) => l.state === 'paying' || l.state === 'bought');
        if (paid) return this._claim(paid);
        const lot = ready.find((l) => l.state === 'bag');
        if (lot) return this._list(lot);
        if (now >= this.nextLook && this.book.lots.some((l) => l.state === 'listing' || l.state === 'listed')) return this._look();
        if (!this.offline) this.status = this.book.lots.length ? 'Selling ' + this.book.lots.length + ' flips' : 'Waiting for flips';
    }

    _begin(task, lot, steps) {
        this._do(task, null, steps);
        this.lot = lot;
    }

    _finish(ms) {
        this.steps = [];
        this.lot = null;
        this.failed = 0;
        this.menuAt = Date.now();
        if (title()) closeCurrentContainer();
        this.nextAt = Date.now() + humanMs(ms || 500);
    }

    _failedTask(error) {
        const soft = !!(error && error.soft);
        v6Log('AuctionFlipper', this.task + ' failed: ' + (error && error.message) + (soft ? '' : ' ' + (error && error.stack)));
        const lot = this.lot;
        if (error && error.mild) return this._finish(150); // somebody was faster: on to the next flip
        const failed = this.failed + 1;
        this._finish(2500 * Math.min(failed, 10));
        this.failed = failed;
        if (!lot || !this.book.lots.includes(lot)) return;
        lot.tries = (lot.tries || 0) + 1;
        lot.waitUntil = Date.now() + Math.min(lot.tries, 10) * 20000;
        if (lot.tries === 5) this.message('&e' + lot.name + ' does not go through (' + (error && error.message) + '). I keep trying now and then.');
        this._save();
    }

    // Clicks its way through menus until `done`. `pick` names the button for the menu that is open.
    _walk(label, done, pick) {
        return {
            label,
            limit: 15000,
            run: (step, now) => {
                if (done()) return true;
                const slot = pick();
                if (!slot) return ((step.seen = 0), false);
                if (step.title === title() && now - step.clicked < 1800) return false;
                if (!step.seen) step.seen = now + humanMs(this.clickDelay);
                if (now < step.seen) return false;
                step.title = title();
                step.clicked = now;
                step.seen = 0;
                Player.getContainer().click(slot.slot, false, 'LEFT');
                return false;
            },
        };
    }

    // ---- Buying ----------------------------------------------------------------------------------------------------------------------------

    _buy(f) {
        this.status = 'Buying ' + f.itemName;
        const started = Date.now();
        let ident = null;
        let lot = null;
        const button = () => (inView() ? find('Buy Item Right Now') : null);
        const samePrice = (item) => {
            const m = inLore(item, /(?:Price|Cost): ([\d,]+) coins/i);
            return m ? coins(m[1]) === f.startingBid : null;
        };
        this._begin('buy ' + f.itemName, null, [
            Object.assign(this._command('viewauction ' + f.uuid, () => !!shownItem()), { limit: 4000 }),
            {
                label: 'the buy button',
                run: (step, now) => {
                    if (button()) return true;
                    if (now - step.at > 600) throw this._late(f);
                    return false;
                },
            },
            this._click(button, 'LEFT', (item) => {
                const shown = shownItem();
                if (!shown || letters(shown.name) !== letters(f.itemName)) throw skip('shows ' + (shown && shown.name) + ' instead of ' + f.itemName);
                if (!samePrice(item)) throw skip('the price of ' + f.itemName + ' is not ' + f.startingBid);
                ident = identity(shown.item);
                // Without an id of its own it could not be told from the player's.
                if (bagHas(ident)) throw skip('there is a ' + f.itemName + ' in the inventory already', true);
            }, inConfirm),
            this._click(() => (inConfirm() ? like(/^confirm/i)() : null), 'LEFT', (item) => {
                if (samePrice(item) === false) throw skip('the last screen shows another price for ' + f.itemName);
                this.ack = null;
                lot = { uuid: f.uuid, name: f.itemName, key: f.key, base: f.base, count: f.count, cost: f.startingBid, target: f.target, ident, state: 'paying', at: Date.now() };
                this.book.lots.push(lot);
                this.lot = lot;
                this._save();
            }, () => !!this.ack, true),
            this._then('paid', () => {
                // Perhaps just another chat line: it stays in the book, and _claim finds out.
                if (!/^You purchased/i.test(this.ack)) throw this._late(f);
                this._set(lot, 'bought');
                this.bought++;
                this.message('&fBought &b' + f.itemName + '&f for &6' + formatShortNum(f.startingBid) + '&f in ' + ((Date.now() - started) / 1000).toFixed(1) + ' s, worth &e' + formatShortNum(f.target) + '&f.');
                this._finish();
            }),
        ]);
        this.taskDelay = this.buyDelay;
    }

    _late(f) {
        this.missed++;
        return skip('too late for ' + f.itemName + (this.ack ? ' (' + this.ack + ')' : ''), true);
    }

    // Fetches a bought item. Also finds out what became of a purchase that got no answer.
    _claim(lot) {
        this.status = 'Claiming ' + lot.name;
        // A late answer can show another auction.
        const shown = () => !!shownItem() && identity(shownItem().item) === lot.ident;
        const button = () => (shown() ? like(/^(collect|claim)/i)() : null);
        this._begin('claim ' + lot.name, lot, [
            this._command('viewauction ' + lot.uuid, shown),
            {
                label: 'the collect button',
                run: (step, now) => {
                    if (button()) return true;
                    if (now - step.at < 1500) return false;
                    lot.looks = (lot.looks || 0) + 1;
                    if (bagHas(lot.ident)) this._set(lot, 'bag');
                    else if (lot.looks < 3) lot.waitUntil = now + 10000;
                    else {
                        if (lot.state === 'bought') this.message('&e' + lot.name + ' is not there to collect any more, so I leave it to you.');
                        this._drop(lot);
                    }
                    this._finish();
                    return false;
                },
            },
            this._click(button, 'LEFT', () => (this.ack = null), this._acked(/^You claimed/i)),
            {
                // The chat line can be faster than the item.
                label: 'the item',
                run: () => {
                    if (!bagHas(lot.ident)) return false;
                    this._set(lot, 'bag');
                    this._finish();
                    return false;
                },
            },
        ]);
    }

    // ---- Selling -------------------------------------------------------------------------------------------------------------------------------

    // Never below what it cost, unless it found no buyer before.
    _price(lot, worth) {
        const least = lot.cost * (lot.unsold ? 1 - this.maxLoss / 100 : 1);
        let price = Math.max(worth, least);
        while (afterTax(price) < least) price *= 1.005;
        return Math.ceil(price);
    }

    _list(lot) {
        if (lot.tries >= 5) lot.placed = false;
        if (!bagHas(lot.ident) && !lot.placed) {
            this.message('&e' + lot.name + ' is no longer in your inventory, so I take it off my list.');
            return this._drop(lot);
        }
        this.status = 'Listing ' + lot.name;
        const query = ['key=' + encodeURIComponent(lot.key), 'base=' + encodeURIComponent(lot.base), 'seller=' + String(Player.getUUID()).replace(/-/g, '')].join('&');
        let price = 0;
        const inHouse = () => title().includes('auction house');
        const slot13 = () => (inCreate() ? menuItems().find((s) => s.slot === 13) || null : null);
        const empty = () => /^click an item/i.test((slot13() || { name: '' }).name);
        const priceShown = () => {
            const s = inCreate() ? like(/^item price/i)() : null;
            return s ? coins(s.name) : 0;
        };
        const twoDays = () => inCreate() && !!like(/^duration: (2 days|48 hours)/i)();
        const confirm = this._click(() => (inConfirm() ? like(/^confirm/i)() : null), 'LEFT', (item) => {
            const m = inLore(item, /Item price: ([\d,]+) coins/i);
            if (m && coins(m[1]) !== price) throw skip('the last screen shows another price for ' + lot.name);
        }, () => !!this.ack, true);
        this._begin('list ' + lot.name, lot, [
            {
                label: 'what it is worth now',
                limit: 12000,
                run: (step) => {
                    if (!step.asked) {
                        step.asked = true;
                        httpRequest({ url: this.server + '/api/estimate?' + query, headers: this._headers(), json: true, timeout: 5000 }).then(
                            // One coin below the cheapest other one
                            (e) => (step.worth = Math.floor(e.unit * lot.count) - (e.unit === e.lowestBin ? 1 : 0)),
                            // Right after buying, the flip's own price is still good. Days later it is not.
                            () => (step.worth = lot.unsold ? null : lot.target - 1)
                        );
                    }
                    if (step.worth === undefined) return false;
                    if (step.worth === null) throw skip('the flip server does not answer');
                    price = this._price(lot, step.worth);
                    return true;
                },
            },
            this._command('ah', () => inHouse() && !!find('Auctions Browser')),
            this._walk('open Create Auction', inCreate, () => {
                if (inHouse()) return find('Manage Auctions') || find('Create Auction');
                if (title() === 'manage auctions') return find('Create Auction');
                return title() === 'create auction' ? like(/^switch to bin/i)() : null;
            }),
            // Something may still lie there from before: that goes back into the inventory first.
            this._walk('empty the slot', empty, () => (empty() ? null : slot13())),
            {
                label: 'put the item in',
                run: (step, now) => {
                    if (slot13() && !empty()) return true;
                    if (!inCreate() || now - (step.clicked || 0) < 1800) return false;
                    if (!step.seen) step.seen = now + humanMs(this.clickDelay);
                    if (now < step.seen) return false;
                    const items = Player.getContainer().getItems();
                    for (let i = items.length - 36; i < items.length; i++) {
                        if (!items[i] || identity(items[i]) !== lot.ident) continue;
                        step.clicked = now;
                        lot.placed = true; // from here on it may be in that slot and not in the inventory
                        this._save();
                        Player.getContainer().click(i, false, 'LEFT');
                        return false;
                    }
                    throw skip(lot.name + ' is not in the inventory');
                },
            },
            this._click(() => (inCreate() ? like(/^item price/i)() : null), 'LEFT', null, isInSignGui),
            this._sign(() => price),
            { label: 'the price', run: () => priceShown() === price },
            this._walk('two days', twoDays, () => (inCreate() ? like(/^duration/i)() : title() === 'auction duration' ? find('2 Days') : null)),
            this._click(() => (inCreate() ? find('Create BIN Auction') : null), 'LEFT', () => {
                if (priceShown() !== price || !twoDays()) throw skip('the price or the duration changed');
                this.ack = null;
                lot.price = price;
                lot.missing = 0;
                this._set(lot, 'listing');
            }, () => inConfirm() || !!this.ack),
            // The Auction Helper's Quick Create may be faster with this one.
            { label: 'confirm', run: (step, now) => !!this.ack || confirm.run(step, now) },
            this._then('listed', () => {
                // No clear answer: _look finds out whether it is up.
                if (!/^BIN Auction started/i.test(this.ack)) throw skip(this.ack);
                this._set(lot, 'listed');
                this.message('&fListed &b' + lot.name + '&f at &e' + formatShortNum(price) + '&f, ' + this._signed(afterTax(price) - lot.cost) + '&f when sold.');
                this._finish();
            }),
        ]);
    }

    _signed(profit) {
        return (profit < 0 ? '&c' : '&a+') + formatShortNum(profit);
    }

    // Goes through "Manage Auctions": collects what was sold, takes back what was not.
    _look() {
        this.status = 'Looking after the auctions';
        const own = () => title() === 'manage auctions';
        let none = false;
        this._begin('look', null, [
            this._command('ah', () => title().includes('auction house') && !!find('Auctions Browser')),
            this._walk('Manage Auctions', () => own() || none, () => {
                if (!title().includes('auction house')) return null;
                none = !find('Manage Auctions'); // the button is not there without any auction
                return find('Manage Auctions');
            }),
            // The rows come a moment after the buttons.
            { label: 'rows', run: (step, now) => now - step.at > 500 },
            this._then('sort out', () => this._sort(own() ? menuItems().filter((s) => inLore(s.item, /^Seller:/)) : [])),
        ]);
    }

    _sort(rows) {
        const now = Date.now();
        const left = rows.map((s) => {
            const sold = inLore(s.item, /^Sold for: ([\d,]+) coins/i);
            const asks = inLore(s.item, /^Buy it now: ([\d,]+) coins/i);
            return { slot: s.slot, item: s.item, ident: identity(s.item), price: sold ? coins(sold[1]) : asks ? coins(asks[1]) : 0, sold: !!sold, ended: !sold && !inLore(s.item, /^(Ends|Can buy) in:/i) };
        });
        let todo = null;
        this.book.lots.filter((l) => l.state === 'listing' || l.state === 'listed').forEach((lot) => {
            const i = left.findIndex((r) => r.ident === lot.ident && (r.price === lot.price || (r.ended && !r.price)));
            if (i >= 0) {
                const row = left.splice(i, 1)[0];
                lot.missing = 0;
                lot.state = 'listed';
                if (!todo && (row.sold || row.ended)) todo = { lot, row };
                return;
            }
            // Gone: never listed, taken back, or collected by hand. The menu may also have been incomplete.
            if (bagHas(lot.ident)) lot.collecting ? this._collected(lot) : (lot.state = 'bag');
            else if ((lot.missing = (lot.missing || 0) + 1) < 3) return;
            else if (lot.collecting) this._collected(lot);
            else if (lot.state === 'listing') lot.state = 'bag'; // it never went up and still lies in the create menu
            else {
                this.message('&e' + lot.name + ' is no longer among your auctions, so you must have collected it yourself.');
                this.book.lots = this.book.lots.filter((l) => l !== lot);
            }
        });
        this._save();
        this.nextLook = now + (this.book.lots.some((l) => l.missing && l.state !== 'bag') ? 20000 : humanMs(LOOK_MS));
        if (!todo) return this._finish();
        return this._collect(todo.lot, todo.row);
    }

    _collect(lot, row) {
        this.nextLook = 0; // there may be more
        this.status = 'Collecting ' + lot.name;
        const button = () => (inView() ? like(/^collect/i)() : null);
        this._begin('collect ' + lot.name, lot, [
            this._click(() => (title() === 'manage auctions' ? row : null), 'LEFT', null, inView),
            this._click(button, 'LEFT', () => {
                const shown = shownItem();
                if (!shown || identity(shown.item) !== lot.ident) throw skip('opened another auction');
                if (row.sold && !inLore(shown.item, /^This is your own auction/i)) throw skip('not our own auction');
                this.ack = null;
                lot.collecting = row.sold ? 'sold' : 'ended';
                this._save();
            }, () => !inView() || this._acked(/^You (collected|claimed)/i)()),
            this._then('collected', () => {
                // Without the chat line it only counts once it is gone from the list, see _sort.
                if (this._acked(/^You (collected|claimed)/i)()) this._collected(lot);
                this._finish();
            }),
        ]);
    }

    _collected(lot) {
        if (lot.collecting === 'ended') {
            // Comes back into the inventory a moment later, _list looks for it there.
            lot.unsold = (lot.unsold || 0) + 1;
            lot.waitUntil = Date.now() + 5000;
            lot.placed = false;
            lot.collecting = null;
            return this._set(lot, 'bag');
        }
        const profit = afterTax(lot.price) - lot.cost;
        this.sessionProfit += profit;
        this.book.profit += profit;
        this._drop(lot);
        return this.message('&fSold &b' + lot.name + '&f: ' + this._signed(profit) + '&f. Session: ' + this._signed(this.sessionProfit) + '&f.');
    }

    // ---- Chat -----------------------------------------------------------------------------------------------------------------------------------

    _onChat(raw) {
        const text = stripFormatting(String(raw || '')).trim();
        if (!this.book) return;
        if (/^(You purchased|You claimed|You collected|BIN Auction started|There was an error|This auction|You cannot|You can't|You don't have|Cannot|Can't|The auction|Your auction|You have reached|You already)/i.test(text)) this.ack = text;
        const paid = text.match(/^You purchased (.+) for ([\d,]+) coins/i);
        const late = paid && this.book.lots.find((l) => l.state === 'paying' && letters(l.name) === letters(paid[1]) && l.cost === coins(paid[2]));
        if (late && !this.steps.length) this._set(late, 'bought');
        const sold = text.match(/^\[Auction\] .+ bought (.+) for ([\d,]+) coins/i);
        if (sold && this.book.lots.some((l) => l.state === 'listed' && letters(l.name) === letters(sold[1]) && l.price === coins(sold[2]))) this.nextLook = Date.now() + humanMs(3000);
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
        return [
            { label: 'Bought / too late', value: this.bought + ' / ' + this.missed },
            { label: 'Tied up', value: formatShortNum(this._tied()) + ' in ' + this.book.lots.length },
            { label: 'All time', value: (this.book.profit < 0 ? '' : '+') + formatShortNum(this.book.profit) },
        ];
    }
}

export const AuctionFlipper = new AuctionFlipperModule();
