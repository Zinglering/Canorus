// Which Bazaar flips to run, and how much of each: pure numbers, no game in here (tools/test_bzflip.mjs runs it on real data).
//
// A flip is one order slot used twice: a buy order (filled by people who sell instantly), then a sell offer (filled by people
// who buy instantly). Per unit it takes 1/sold + 1/bought hours, so the slower side decides: many sellers and few buyers is a
// slow flip however good its margin looks. The numbers marked (measured) come from 6,669 moments of a week of real prices,
// 130 items, December 2026: margins mostly last, while a lopsided market did not move the price either way.

const MAX_ORDER = 71680;
const REACT_H = 0.03; // from being beaten to being the best again, in hours
const ROUND_H = 0.12; // what every buy + sell round loses to noticing and clicking, in hours
const PRIOR_H = 0.5; // what we see ourselves outweighs the weekly numbers after this many hours
const FRONT = { buy: 0.65, sell: 0.45 }; // the part of the weekly trades that reaches the best orders (measured, 937 items)

export function erf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x < 0 ? -y : y;
}

const round1 = (v) => Math.round(v * 10) / 10;
const median = (list) => {
    const s = list.slice().sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

// The API names its sides after what an instant trade gets: sell_summary are the buy orders, buy_summary the sell offers.
export const topBid = (product) => (product && product.sell_summary && product.sell_summary[0] ? Number(product.sell_summary[0].pricePerUnit) : 0);
export const topAsk = (product) => (product && product.buy_summary && product.buy_summary[0] ? Number(product.buy_summary[0].pricePerUnit) : 0);

// How many units on the book come before ours.
export function unitsAhead(product, side, price) {
    const list = (product && (side === 'buy' ? product.sell_summary : product.buy_summary)) || [];
    let sum = 0;
    for (let i = 0; i < list.length; i++) {
        const p = Number(list[i].pricePerUnit);
        if (side === 'buy' ? p > price + 0.05 : p < price - 0.05) sum += Number(list[i].amount);
    }
    return sum;
}

// Units taken from the best orders of one side between two looks at the book: the live answer to "is anybody buying this?".
// An order that is gone from the front but stands elsewhere with the same size was only moved by its owner.
export function eaten(before, after, side) {
    if (!before || !after || !before.length || !after.length) return 0;
    const best = Number(after[0].pricePerUnit);
    let sum = 0;
    for (let i = 0; i < before.length && i < 8; i++) {
        const price = Number(before[i].pricePerUnit);
        const amount = Number(before[i].amount);
        let same = null;
        let moved = false;
        for (let j = 0; j < after.length && j < 8; j++) {
            if (Number(after[j].pricePerUnit) === price) same = after[j];
            if (Number(after[j].amount) === amount) moved = true;
        }
        if (same) return sum + Math.max(0, amount - Number(same.amount));
        if (side === 'buy' ? price < best : price > best) return sum;
        if (!moved) sum += amount;
    }
    return sum;
}

// A week of [ask, bid] pairs, oldest first and `stepHours` apart, boiled down to what is normal for the item.
export function summarizeHistory(rows, stepHours, tax) {
    const good = rows.filter((r) => r[0] > 0 && r[1] > 0);
    if (good.length < 12) return null;
    const recent = good.slice(-24);
    const moves = [];
    for (let i = 1; i < good.length; i++) moves.push(Math.abs(Math.log((good[i][0] + good[i][1]) / (good[i - 1][0] + good[i - 1][1]))));
    return {
        ask: median(recent.map((r) => r[0])),
        bid: median(recent.map((r) => r[1])),
        roi: median(recent.map((r) => (r[0] * (1 - tax)) / r[1] - 1)),
        // Mean, not median: the rare jumps are the risk. 1.25 turns a mean move into a standard deviation.
        sigma: Math.max(0.003, (1.25 * moves.reduce((s, m) => s + m, 0)) / moves.length / Math.sqrt(stepHours)),
    };
}

// How often per hour somebody beats the best price, before we have watched it: busy markets are fought over more (measured).
const usualBeats = (turnover) => Math.max(1.5, Math.min(24, 3 + 9 * Math.log(Math.max(1, turnover / 5e6)) / Math.LN10));

// info: { history, beats: { buy, sell, hours, ateBuy, ateSell }, fills: { bought, buyHours, sold, sellHours } }, each of them optional.
export function evaluate(product, info, opts) {
    const q = product.quick_status || {};
    const bidNow = topBid(product);
    const askNow = topAsk(product);
    if (!bidNow || !askNow) return null;
    const bid = round1(bidNow + 0.1);
    const ask = round1(askNow - 0.1);
    const now = (ask * (1 - opts.tax)) / bid - 1;
    const sold = Number(q.sellMovingWeek || 0) / 168;
    const bought = Number(q.buyMovingWeek || 0) / 168;
    if (now < opts.minRoi || now > opts.maxRoi || bid < opts.minPrice || Math.min(sold, bought) < opts.minPerHour) return null;

    // What is left of today's margin after some hours (measured): most of it, pulled towards what is normal for the item.
    const h = info.history;
    let roi = 0.8 * now;
    if (h) {
        // Somebody bids far more than usual, waits to be outbid and then sells his own stock to us: not with me.
        if (bid > h.bid * 1.15) return null;
        const real = (Math.min(ask, h.ask * 1.15) * (1 - opts.tax)) / bid - 1;
        roi = 0.81 * real + 0.15 * Math.max(0, Math.min(1, h.roi)) - 0.12 * Math.max(0, Math.log(bid / h.bid));
    }
    if (roi < opts.minRoi * 0.7) return null;

    const beats = info.beats || { buy: 0, sell: 0, hours: 0, ateBuy: 0, ateSell: 0 };
    const live = (ate, week, front) => (ate + week * front * PRIOR_H) / (beats.hours + PRIOR_H);
    const soldNow = live(beats.ateBuy, sold, FRONT.buy);
    const boughtNow = live(beats.ateSell, bought, FRONT.sell);
    const usual = usualBeats(bid * Math.min(sold, bought));
    const share = (count) => opts.share / (1 + ((count + usual * PRIOR_H) / (beats.hours + PRIOR_H)) * REACT_H);
    const f = info.fills || { bought: 0, buyHours: 0, sold: 0, sellHours: 0 };
    const buyRate = (f.bought + soldNow * share(beats.buy) * PRIOR_H) / (f.buyHours + PRIOR_H);
    const sellRate = (f.sold + boughtNow * share(beats.sell) * PRIOR_H) / (f.sellHours + PRIOR_H);
    const speed = 1 / (1 / buyRate + 1 / sellRate);

    // The chance that the margin outlasts the price's usual wobble over the time we hold it, as an error function.
    const sigma = h ? h.sigma : 0.03;
    const sure = erf(roi / (sigma * Math.sqrt(2 * opts.holdHours)));
    return { bid, ask, now, roi, sold: soldNow, bought: boughtNow, buyRate, sellRate, speed, sure, balance: Math.min(soldNow, boughtNow) / Math.max(soldNow, boughtNow), unit: roi * bid * sure, known: !!h };
}

const rateOf = (c, qty) => (c.unit * qty) / (qty / c.speed + ROUND_H);

// Splits the money over at most `slots` flips. More of one flip earns less and less extra per hour, because it only fills so
// fast. So the money goes where the next coin earns most, and `worth`, the same for all, is found by halving: what a coin
// must earn per hour to be spent at all. That is why one dear item does not eat a purse that 14 good flips can use better.
export function allocate(candidates, money, slots, opts) {
    const biggest = opts.biggest || money * opts.maxPart;
    const quantity = (c, worth) => {
        const most = Math.min(MAX_ORDER, c.fits, biggest / c.bid, c.speed * opts.holdHours);
        const best = worth > 0 ? c.speed * (Math.sqrt((c.unit * ROUND_H) / (worth * c.bid)) - ROUND_H) : most;
        const qty = Math.floor(Math.min(most, best));
        return qty >= 1 && c.unit * qty >= opts.minProfit ? qty : 0;
    };
    const pick = (worth) => {
        const list = [];
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            const qty = quantity(c, worth);
            if (!qty) continue;
            const perHour = rateOf(c, qty);
            const net = perHour - worth * c.bid * qty;
            if (net > 0) list.push({ c, qty, perHour, net });
        }
        list.sort((a, b) => b.net - a.net);
        return list.slice(0, slots);
    };
    const cost = (list) => list.reduce((s, o) => s + o.qty * o.c.bid, 0);
    let chosen = pick(0);
    if (cost(chosen) > money) {
        let low = 0;
        let high = 1000;
        for (let i = 0; i < 50; i++) {
            const mid = low ? Math.sqrt(low * high) : high / 1000;
            if (cost(pick(mid)) > money) low = mid;
            else high = mid;
            if (!low && high < 1e-9) break;
        }
        chosen = pick(high);
        // Whole units and a full set of slots can leave money over: the best that still fits gets it.
        let left = money - cost(chosen);
        const spare = pick(0).filter((o) => !chosen.some((x) => x.c === o.c));
        for (let i = 0; i < spare.length && chosen.length < slots; i++) {
            const o = spare[i];
            o.qty = Math.min(o.qty, Math.floor(left / o.c.bid));
            if (o.qty < 1 || o.c.unit * o.qty < opts.minProfit) continue;
            o.perHour = rateOf(o.c, o.qty);
            left -= o.qty * o.c.bid;
            chosen.push(o);
        }
    }
    return chosen.sort((a, b) => b.perHour - a.perHour).map((o) => Object.assign({}, o.c, { qty: o.qty, perHour: o.perHour }));
}
