// Fig Macro: runs from one Galatea fig tree to the next and chops each whole, jumping with the axe held so that sweep
// takes the logs around the one aimed at. The trees stand at the same places on every server, so where to stand and how
// to run between them is worked out in advance: data/fig_trees.json, made by tools/figlab/trees.mjs.

import { BaseProfile } from '../../config/BaseProfile';
import { getChatEventText, getRawPlayer, isPlayerOnGround, isWorldReady } from '../../core/Compat';
import { between } from '../../core/Humanize';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { MovementController, RotationController, normalizeAngle } from '../../core/Navigation';
import { FastEtherwarpService } from '../../navigation/FastEtherwarpService';
import { PathfinderService, isStraightWalkClear } from '../../navigation/PathfinderService';
import { getJumpLimits } from '../../navigation/SwiftService';
import { getArea } from '../../services/WorldInfo';

const WOOD = ['minecraft:stripped_spruce_wood', 'minecraft:stripped_spruce_log'];
// Trees with bees on them are protected: every swing is a 1,000 coin fine.
const BEES = ['minecraft:bee_nest', 'minecraft:honey_block', 'minecraft:honeycomb_block'];
const TREES_FILE = 'data/fig_trees.json';
const PROTECTED_FILE = 'fig_protected.json';
const PROTECTED_RADIUS = 14; // also keeps sweep from reaching into one from the tree next door
const SLICES = 6; // looking for bees takes 10 ms, so it is spread over that many ticks of the way there,
const BEES_FROM = 25; // this close, when the tree is loaded and has grown back for certain
const TOO_FAR = 130; // about as far as the server sends blocks
// A tree that fell is gone for 30 s, then grows back a log every other tick, and a moment after the last one it can be cut.
const GONE_MS = 30000;
const GROW_MS = 100;
const READY_MS = 2500;
const REGROW_MS = 43000; // all of that together
const PACE = 0.75; // blocks a tick when running to a tree, start and landing included
const FALLS_AT = 0.15; // a tree comes down by itself with this share of it still standing
const SWEEP = 13; // logs one hit takes, one every two ticks
const HIT_TICKS = 5; // how long the crosshair has to stay on a log to break it
const LOOK_FROM = 9; // this close the eyes go from the way ahead to the tree
const STEP_IN = 3; // the last blocks, sneaking
const TREE_TURN = 1.35; // how fast the view turns at a tree, against on the way. Slower cuts fewer trees; as fast on the way looks hectic and gains nothing.
const CALM = 2.9; // no looking at a log closer than this while running past it, or the view whips round
// How the next log is chosen, tried out in tools/figlab
const TURN_COST = 0.06; // ticks a degree of turning counts as
const FAST = 22; // degrees a tick from which on it looks hectic
const GAIN = 0.7; // how much more a big sweep is worth than a small one
const POOR = 5; // from this price on it is worth looking from the other spots on this tree
const MOVE_FOR = 1.8; // that much cheaper it has to be from there

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const point = (a) => ({ x: a[0], y: a[1], z: a[2] });
const blockName = (x, y, z) => String(World.getBlockAt(x, y, z)?.type?.getRegistryName?.() || 'minecraft:air');
const isWood = (b) => WOOD.includes(blockName(b.x, b.y, b.z));

// How far the eyes of a player with the feet at `from` are from where the line to point `to` enters its block `b`.
function rangeTo(from, to, b) {
    const d = { x: to.x - from.x, y: to.y - from.y - 1.62, z: to.z - from.z };
    const enter = (eye, by, lo) => (by > 0 ? (lo - eye) / by : by < 0 ? (lo + 1 - eye) / by : 0);
    return Math.max(0, enter(from.x, d.x, b.x), enter(from.y + 1.62, d.y, b.y), enter(from.z, d.z, b.z)) * Math.hypot(d.x, d.y, d.z);
}

// Is log `b` the first thing on the line from those eyes to a point in it? Leaves cannot be broken, so in the way means no.
function sees(from, to, b) {
    const eye = from.y + 1.62;
    const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - eye, to.z - from.z) / 0.1);
    let last = null;
    for (let i = 0; i <= steps; i++) {
        let x = Math.floor(from.x + ((to.x - from.x) * i) / steps);
        let y = Math.floor(eye + ((to.y - eye) * i) / steps);
        let z = Math.floor(from.z + ((to.z - from.z) * i) / steps);
        if (last && last.x === x && last.y === y && last.z === z) continue;
        if (x === b.x && y === b.y && z === b.z) return true;
        if (!/air$/.test(blockName(x, y, z))) return false;
        last = { x, y, z };
    }
    return false;
}

// Where the straight line from a to b comes closest to a point, seen from above.
function closest(a, b, p) {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    return { x: a.x + dx * t, z: a.z + dz * t };
}

// How far away a log has to be to look at it from a place on the way to `end`. We are slow at the end, so there it is less.
const roomAt = (place, end) => Math.max(1.2, Math.min(CALM, flat(place, end) * 3));

// How high the feet will be over the ground, tick by tick, with space held down, and room for `lift` blocks above.
function jumpAhead(y, vy, lift) {
    const out = [];
    for (let t = 0; t < 30; t++) {
        out.push(y);
        if (y <= 0.01 && vy <= 0) vy = 0.42 + 0.1 * getJumpLimits().level;
        y = Math.max(0, Math.min(lift, y + vy));
        if (y === lift) vy = 0;
        vy = (vy - 0.08) * 0.98;
    }
    return out;
}

// How high a jump can go at a spot before the head meets something.
function roomAbove(feet) {
    let clear = 0;
    while (clear < 7 && /air$/.test(blockName(Math.floor(feet.x), Math.floor(feet.y + 0.01) + 2 + clear, Math.floor(feet.z)))) clear++;
    return clear + 0.2;
}

function loadTrees() {
    const place = (s) => ({ x: s[0] + 0.5, y: s[1] + 1, z: s[2] + 0.5 });
    // `more` are spots for when nothing can be seen from the usual ones, `ways` leads from the first spot to the other
    // trees, by their number in this list.
    return JSON.parse(FileLib.read('Canorus', TREES_FILE)).trees.map((t) => ({ id: t.trunk.join(','), floor: point(t.spots[0]), spots: t.spots.map(place), more: t.more.map(place), logs: t.logs.map(point), ways: t.ways, falls: 0, regrownAt: 0, restUntil: 0 }));
}

class FigMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Fig Macro',
            subcategory: 'Foraging',
            description: 'Runs between the fig trees on Galatea and chops them whole, jumping and using sweep.',
            tooltip: 'Have an axe in your hotbar and enable near /warp galatea. Needs Jump Boost 2 or more.',
            theme: '#84cc16',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.reach = 4.5;
        this.sprint = true;
        this.useWarp = true;
        this.addSlider('Chop Reach', 3.0, 5.0, 4.5, (v) => (this.reach = Math.max(3, Math.min(5, Number(v) || 4.5))), 'How far away a log may be chopped from.', { decimals: 1 });
        this.addToggle('Sprint Between Trees', (v) => (this.sprint = !!v), 'Sprints while running to the next tree.', true);
        this.addToggle('Etherwarp Between Trees', (v) => (this.useWarp = !!v), 'Warps to a tree only when there is no way to run there.', true);

        this.on('tick', () => this._onTick());
        this.on('chat', (event) => {
            if (!this.enabled) return;
            const text = getChatEventText(event);
            if (text.includes('cut the protected Tree')) this._ban();
            // Messages lag behind, so it is only about this tree once we have been hitting it for a moment. Then wait a little more.
            if (this._tree && this._hitAt && Date.now() - this._hitAt > 300 && text.includes('while it is regenerating')) {
                v6Log('Fig', 'too early at ' + this._tree.id);
                this._tree.regrownAt = Date.now() + 700;
                this._target = null;
                this._hitAt = 0;
            }
            if (text.includes('of the Fig Tree')) {
                this._gifts++;
                v6Log('Fig', 'gift ' + this._gifts + ' ' + text.trim());
            }
        });
    }

    onEnable() {
        this._gifts = 0; // before any abort, or it reports the last run's again
        this._failed = 0; // trees in a row that would not come down,
        this._failedAt = 0; // and when that began
        if (!isWorldReady()) return this.abort('world_not_ready');
        if (getArea() !== 'Moonglade Marsh') return this._refuse('Go to the fig trees on Galatea first (/warp galatea).', 'not_on_galatea');
        if (!this._selectAxe()) return this._refuse('Put an axe in your hotbar first.', 'no_axe');
        try {
            this._protected = JSON.parse(FileLib.read('Canorus', PROTECTED_FILE) || '[]');
        } catch (error) {
            // Starting without the list would mean paying the same fines again.
            return this._refuse(PROTECTED_FILE + ' is damaged. Fix or delete it first.', 'bad_protected_file');
        }
        try {
            this._trees = loadTrees();
        } catch (error) {
            return this._refuse(TREES_FILE + ' is missing or damaged. Install Canorus again.', 'bad_tree_file');
        }
        if (this._trees.every((t) => flat(t.floor, this._me()) > TOO_FAR)) return this._refuse('Go to the fig trees first (/warp galatea).', 'too_far_away');
        this._pfToken = PathfinderService.acquire(this.name, 35);
        if (!this._pfToken) return this.abort('pathfinder_busy');
        this.requestUngrab();
        this._tree = null;
        this._from = null; // the tree we are still standing at
        this._target = null; // { log, at }: the log aimed at and the point in it
        this._aim = null; // the last log swung at
        this._moving = '';
        this._jumping = false;
        this._lookAt = 0;
        this._watched = -1;
        this._trees.forEach(() => this._watch());
        this._startedAt = Date.now();
        this.setState('SEARCHING');
        this.message('&aEnabled');
    }

    onDisable() {
        this._stopMoving();
        if (this._pfToken) PathfinderService.release(this._pfToken);
        this._pfToken = null;
        this._tree = null;
        const hours = (Date.now() - this._startedAt) / 3600000;
        if (this._gifts) this.message('&e' + this._gifts + ' tree gifts &7(' + Math.round(this._gifts / hours) + '/h)');
        this.message('&cDisabled');
    }

    _refuse(text, reason) {
        this.message('&c' + text);
        return this.abort(reason);
    }

    _selectAxe() {
        const inventory = Player.getInventory();
        const slot = [0, 1, 2, 3, 4, 5, 6, 7, 8].find((i) => /_axe$/.test(String(inventory?.getStackInSlot(i)?.type?.getRegistryName?.() || '')));
        if (slot !== undefined) Player.setHeldItemIndex(slot);
        return slot !== undefined;
    }

    // Backup for a protected tree without bees: remember it for good and stop, since the check for them missed one.
    _ban() {
        const me = this._me();
        if (this._aim) {
            this._protected.push({ x: this._aim.x, z: this._aim.z });
            FileLib.write('Canorus', PROTECTED_FILE, JSON.stringify(this._protected));
        }
        v6Log('Fig', 'FINED for ' + (this._aim ? this._aim.x + ',' + this._aim.y + ',' + this._aim.z : 'nothing') + ' standing ' + me.x + ',' + me.y + ',' + me.z);
        this.message('&cFined for a protected tree. It is remembered now, and the macro is off.');
        this.toggle(false);
    }

    // Is one of these places on or next to that tree?
    _touches(tree, places) {
        return places.length > 0 && tree.logs.some((log) => places.some((p) => flat(p, log) <= PROTECTED_RADIUS));
    }

    // Bees in slice `n` of the surroundings of a tree.
    _bees(tree, n) {
        const xs = tree.logs.map((b) => b.x);
        const ys = tree.logs.map((b) => b.y);
        const zs = tree.logs.map((b) => b.z);
        const r = PROTECTED_RADIUS;
        const x0 = Math.min(...xs) - r;
        const wide = (Math.max(...xs) + r + 1 - x0) / SLICES;
        const found = World.getBlocksInBox(Math.floor(x0 + n * wide), Math.min(...ys) - r, Math.min(...zs) - r, Math.floor(x0 + (n + 1) * wide), Math.max(...ys) + r, Math.max(...zs) + r, BEES.map((id) => new BlockType(id)));
        const indexed = found && typeof found.length === 'number';
        const out = [];
        for (let i = 0; i < (!found ? 0 : indexed ? found.length : Number(found.size())); i++) out.push(indexed ? found[i] : found.get(i));
        return out;
    }

    _me() {
        return { x: Number(Player.getX()), y: Number(Player.getY()), z: Number(Player.getZ()) };
    }

    // Looks at one tree a tick, in turn, to know when each of them will be whole again. Others chop here too.
    _watch() {
        this._watched = (this._watched + 1) % this._trees.length;
        const tree = this._trees[this._watched];
        if (/air$/.test(blockName(tree.floor.x, tree.floor.y, tree.floor.z))) return; // too far away to be loaded
        const share = tree.logs.filter(isWood).length / tree.logs.length;
        if (share === tree.share) return;
        const now = Date.now();
        const missing = (1 - share) * tree.logs.length * GROW_MS + READY_MS;
        if (share < 0.05 && !(tree.share < 0.05)) {
            // It all goes at once when it falls. If that was before we came it is back sooner, and we see that when it grows.
            tree.falls++;
            tree.regrownAt = now + GONE_MS + missing;
        } else if (share > tree.share && !(tree === this._tree && this._hitAt)) tree.regrownAt = now + missing;
        tree.changedAt = now;
        tree.share = share;
    }

    // The tree we can start on soonest, whether that is the running or the regrowing that takes longer.
    _soonest() {
        const now = Date.now();
        const me = this._me();
        const from = [this._tree, this._from].find((t) => t && flat(t.spots[0], me) < 10);
        const way = (t) => (from ? from.ways[this._trees.indexOf(t)] : null);
        const run = (t) => (t === from ? 0 : (way(t) ? way(t).length : 20 + 1.5 * Math.hypot(t.floor.x - me.x, (t.floor.y - me.y) * 3, t.floor.z - me.z)) / PACE);
        // One left half cut will do if nobody is at it, but a whole one a little further is better.
        return this._trees
            .filter((t) => t.restUntil < now && flat(t.floor, me) < TOO_FAR)
            .map((t) => ({ t, way: way(t), run: run(t), wait: (t.regrownAt - now) / 50 }))
            .map((c) => ({ t: c.t, way: c.way, ready: Math.max(c.run, c.wait), wait: c.wait, cost: Math.max(c.run, c.wait) + c.run * 0.3 + (c.wait > 0 || c.t.share > 0.97 ? 0 : 100) }))
            .sort((a, b) => a.cost - b.cost)
            .find((c) => (c.wait > 0 || c.t.share > 0.97 || (c.t.share > 0.3 && now - c.t.changedAt > 10000)) && !this._touches(c.t, this._protected));
    }

    // Off to the next tree at once. If it is not back by the time we get there we wait there, not here.
    _nextTree() {
        const now = Date.now();
        if (now < this._lookAt) return;
        const next = this._soonest();
        if (!next) {
            this._lookAt = now + 250;
            this.setState('WAITING');
            return;
        }
        const me = this._me();
        this._begin(next.t);
        v6Log('Fig', 'next ' + this._tree.id + (next.way ? ' along ' + next.way.length + ' blocks' : ' without a known way') + (next.wait > 0 ? ', back in ' + Math.round(next.wait / 20) + ' s' : ''));
        if (flat(this._stand, me) < 3 && me.y > this._stand.y - 1) this.setState('CHOPPING'); // already there, or about to land there
        else this._walk(next.way);
    }

    _begin(tree) {
        this._selectAxe(); // the hotbar may have been scrolled
        this._tree = tree;
        this._spots = tree.spots;
        this._more = tree.more;
        this._tries = 0;
        this._stand = tree.spots[0];
        this._standAt = Date.now(); // when we were last there or on the way
        this._sneaking = false;
        this._slice = 0; // no swinging before all of them are looked through
        this._hitAt = 0;
        this._falls = tree.falls;
        this._progressAt = Date.now();
        this._standing = tree.logs.length;
        tree.logs.forEach((b) => {
            b.joined = b.joined || tree.logs.filter((c) => c !== b && Math.max(Math.abs(c.x - b.x), Math.abs(c.y - b.y), Math.abs(c.z - b.z)) === 1);
            b.sweptUntil = 0;
            b.skipUntil = 0;
            b.misses = 0;
        });
    }

    // Done here: straight on to the next one, without a tick in between.
    _leave(why, ms) {
        if (!this._tree) return;
        v6Log('Fig', why + ', leaving ' + this._tree.id + ' with ' + this._tree.logs.filter(isWood).length + '/' + this._tree.logs.length + ' logs');
        if (why === 'felled') {
            this._tree.regrownAt = Date.now() + ms;
            this._failed = 0;
        } else this._tree.restUntil = Date.now() + ms;
        if (/nothing comes off|no spot left|cannot get there/.test(why)) {
            if (++this._failed === 1) this._failedAt = Date.now();
            // For over a minute, so it is not just the server lagging.
            if (this._failed >= 5 && Date.now() - this._failedAt > 60000) {
                this.message('&c' + this._failed + ' trees in a row could not be reached or would not come down, so the macro is off. It needs Jump Boost 2 or more, you have ' + getJumpLimits().level + '.');
                return this.toggle(false);
            }
        }
        if (flat(this._stand, this._me()) < 10) this._from = this._tree;
        this._tree = null;
        this._stopMoving();
        this._lookAt = 0;
        this._nextTree();
    }

    // Runs a trip and calls back only if it is still the current one.
    _trip(state, start, then) {
        this.setState(state);
        this._moving = state;
        const session = this.getSessionToken();
        const run = (this._run = (this._run || 0) + 1);
        const startedAt = Date.now();
        const done = (result) => {
            if (run !== this._run || !this.isSessionValid(session) || !this._tree) return;
            this._moving = '';
            v6Log('Fig', state + ' ok=' + !!result?.success + ' ' + (result?.reason || '') + ' ms=' + (Date.now() - startedAt));
            then(!!result?.success);
        };
        start().then(done, (error) => done({ success: false, reason: String(error) }));
    }

    // `way` is a path worked out in advance, there when we come from another tree.
    _walk(way) {
        this._way = way ? way.slice(-12).map((p) => ({ x: p[0] + 0.5, z: p[2] + 0.5 })) : [];
        this._way.forEach((p) => (p.room = roomAt(p, this._stand)));
        this._trip(
            'WALKING',
            () => PathfinderService.findPath(this._pfToken, [this._tree.floor], { path: way ? way.map(point) : null, arrivalRadius: 0.9, rotationSpeed: BaseProfile.getRotationSpeed(), sprint: this.sprint, blink: false, searchTimeoutMs: 3000, maxRecalculations: 2 }),
            (ok) => {
                if (ok) this.setState('CHOPPING');
                else if (this.useWarp) this._warp();
                else this._leave('cannot get there', 90000);
            }
        );
    }

    _warp() {
        this._ewToken = FastEtherwarpService.acquire(this.name, 50);
        if (!this._ewToken) return this._leave('cannot get there', 90000);
        this._trip(
            'WARPING',
            () => FastEtherwarpService.findPath(this._ewToken, [this._tree.floor], { goalRadius: 1 }),
            (ok) => {
                FastEtherwarpService.release(this._ewToken);
                this._ewToken = null;
                this._selectAxe();
                if (!ok) this._leave('cannot get there', 90000);
            }
        );
    }

    _stopMoving() {
        this._run = (this._run || 0) + 1; // whatever trip is running no longer counts
        if (this._moving === 'WALKING' && this._pfToken) PathfinderService.cancel(this._pfToken);
        if (this._ewToken) FastEtherwarpService.release(this._ewToken);
        this._ewToken = null;
        this._moving = '';
        this._target = null;
        this._jumping = false;
        this.releaseMovement();
        this.releaseRotation();
    }

    // The logs one hit on `hit` takes: itself and the nearest ones joined to it that are not spoken for yet.
    _sweep(hit, now) {
        const list = [hit];
        for (let i = 0; i < list.length && list.length < SWEEP; i++) {
            list[i].joined.forEach((b) => {
                if (list.length < SWEEP && b.there && b.sweptUntil < now && !list.includes(b)) list.push(b);
            });
        }
        return list;
    }

    // The next log to look at: the one that brings down most of the tree for the time it takes to turn there and hit it.
    // `heights` are the feet over the ground in the coming ticks, just [0] while standing; `wait` ticks go by before that.
    // Only logs in plain sight count.
    _pick(left, from, heights, wait, reach) {
        const now = Date.now();
        const standing = heights.length === 1;
        const yaw = Number(Player.getYaw());
        const pitch = Number(Player.getPitch());
        const eye = from.y + 1.62;
        const far = reach + 0.45; // the line to its middle enters a log about that much sooner
        const me = this._me();
        const ranked = [];
        left.forEach((b) => {
            if (b.sweptUntil >= now || b.skipUntil > now) return;
            const at = { x: b.x + between(0.35, 0.65), y: b.y + between(0.35, 0.65), z: b.z + between(0.35, 0.65) };
            // Out of reach anyway, or so close now or on the way that the view would spin round.
            const away = flat(from, at);
            if (away >= far) return;
            const by = closest(me, from, at);
            if (flat(by, at) < roomAt(by, from) || (this._moving && this._way.some((p) => flat(p, at) < p.room))) return;
            const up = at.y - eye;
            const span = Math.sqrt(far * far - away * away);
            const near = heights.map((h) => Math.abs(up - h) <= span);
            const first = near.indexOf(true);
            if (first < 0) return;
            const turn = Math.hypot(normalizeAngle((Math.atan2(from.x - at.x, at.z - from.z) * 180) / Math.PI - yaw), (Math.atan2(heights[first] - up, away) * 180) / Math.PI - pitch);
            const ready = Math.max(0, (turn < 5 ? 0 : 3.5 + (turn * turn) / 3000) - wait); // ticks until the crosshair is on it
            let start = standing ? 0 : -1; // from when on it stays in reach long enough
            for (let t = Math.ceil(ready), run = 0; start < 0 && t < near.length; t++) {
                run = near[t] ? run + 1 : 0;
                if (run === HIT_TICKS) start = t - HIT_TICKS + 1;
            }
            if (start < 0) return;
            // How far and how fast the view moves while we follow it up and down.
            let travel = 0;
            let fastest = 0;
            for (let t = 1; !standing && t < start + HIT_TICKS; t++) {
                let level = up - (heights[t] + heights[t - 1]) / 2;
                let step = ((Math.abs(heights[t] - heights[t - 1]) * away) / (away * away + level * level)) * 57.3;
                travel += step;
                fastest = Math.max(fastest, step);
            }
            let last = start;
            while (last + 1 < near.length && near[last + 1]) last++;
            const time = wait + Math.max(ready, start) + HIT_TICKS + (turn + travel) * TURN_COST + Math.max(0, fastest - FAST);
            ranked.push({ log: b, at, low: standing, seen: standing ? heights : heights.slice(start, start + HIT_TICKS), until: now + (wait + (standing ? ready + HIT_TICKS + 8 : last + 2)) * 50, cost: time / Math.pow(Math.min(this._need, this._sweep(b, now).length), GAIN) });
        });
        ranked.sort((a, c) => a.cost - c.cost);
        return ranked.find((r) => r.seen.every((h, i) => i % 2 || sees({ x: from.x, y: from.y + h, z: from.z }, r.at, r.log))) || null;
    }

    // The best log from a spot, staying on the ground there or jumping.
    _best(left, spot, me, onSpot) {
        const wait = onSpot ? 0 : (isPlayerOnGround() ? 2 : 10) + flat(me, spot) / 0.5;
        const there = flat(me, spot) < 0.35;
        const from = there ? { x: me.x, y: spot.y, z: me.z } : spot;
        const reach = this.reach - (there ? 0.1 : 0.4);
        const low = onSpot && this._jumping ? null : this._pick(left, from, [0], wait, reach);
        const inAir = onSpot && this._jumping;
        const heights = jumpAhead(inAir ? Math.max(0, me.y - spot.y) : 0, inAir && !isPlayerOnGround() ? Number(getRawPlayer()?.getDeltaMovement()?.y) || 0 : 0, roomAbove(from));
        const high = this._moving ? null : this._pick(left, from, heights, wait, reach);
        const best = low && high ? (low.cost < high.cost * 1.3 ? low : high) : low || high;
        return best && { spot, log: best.log, at: best.at, low: best.low, until: best.until, cost: best.cost };
    }

    _onTick() {
        if (!isWorldReady() || !this._pfToken) return;
        this._watch();
        if (Client.isInGui()) {
            this._standAt = this._progressAt = Date.now(); // the time in a menu does not count
            return this._stopMoving();
        }
        if (!this._tree) return this._nextTree();
        const now = Date.now();
        const me = this._me();
        const off = flat(this._stand, me);
        if (this._slice < SLICES && off < BEES_FROM && this._touches(this._tree, this._bees(this._tree, this._slice++))) return this._leave('bees', 3600000);
        if (!this._hitAt && this._tree.falls !== this._falls) return this._leave('someone was faster', 0);
        // Standing here waiting for it to grow while we could start on another one well before that.
        if (!this._hitAt && !this._moving && this._watched === 0 && this._tree.regrownAt > now + 3000) {
            const other = this._soonest();
            if (other && other.t !== this._tree && now + other.ready * 50 + 3000 < this._tree.regrownAt) return this._leave('another one is ready sooner', 0);
        }
        // The clocks stand still on the way, and the one for the tree also until it is back.
        if (this._moving) this._standAt = now;
        if (this._moving || this._tree.regrownAt > now) this._progressAt = now;
        if (this._moving && (this._moving !== 'WALKING' || off > LOOK_FROM || Math.abs(me.y - this._stand.y) > 3)) return;
        if (!this._moving && (off > 10 || me.y < this._stand.y - 1.5)) return this._walk(null); // knocked off, or a menu was open

        const back = this._tree.regrownAt <= now; // it looks it a moment before it can be cut
        this._tree.logs.forEach((b) => (b.there = back && isWood(b)));
        const left = this._tree.logs.filter((b) => b.there);
        if (left.length < this._standing) this._progressAt = now;
        this._standing = left.length;
        if (this._hitAt && left.length <= this._tree.logs.length * FALLS_AT) return this._leave('felled', REGROW_MS);
        if (now - this._progressAt > (this._hitAt ? 3000 : 6000)) return this._leave('nothing comes off', 60000);
        this._chop(left, me, off);
    }

    _chop(left, me, off) {
        const now = Date.now();
        const ground = isPlayerOnGround();
        // The last steps are ours, so that nothing lets go of the axe in between, but only in a clear line: that is where a known
        // way runs along it all the way to the end.
        const inLine = () => this._way.every((p) => flat(p, this._stand) > off || flat(closest(me, this._stand, p), p) < 1.2);
        if (this._moving && off < STEP_IN && (off < 1 || (this._way.length ? inLine() : isStraightWalkClear(me.x, me.z, this._stand.x, this._stand.z, this._stand.y)))) {
            this._run++;
            this._moving = '';
            PathfinderService.cancel(this._pfToken);
            this.setState('CHOPPING');
            this._sneaking = true;
        }

        if (off <= 1) this._standAt = now;
        else if (now - this._standAt > 2000) {
            v6Log('Fig', 'no way to the spot ' + JSON.stringify(this._stand));
            this._spots = this._spots.filter((s) => s !== this._stand);
            this._more = this._more.filter((s) => s !== this._stand);
            if (!this._spots.length) return this._leave('no spot left', 30000);
            this._stand = this._spots[0];
            this._standAt = now;
            this._target = null;
        }

        const target = this._target;
        if (target && !target.log.there) {
            // The ones joined to it go along by themselves now, one every two ticks: aim elsewhere meanwhile.
            this._sweep(target.log, now).forEach((b, i) => (b.sweptUntil = now + 300 + i * 100));
            this._target = null;
        } else if (target && now > target.until) {
            this._target = null;
            target.log.misses++; // not as easy as it looked: leave it alone, longer every time
            target.log.skipUntil = now + 1000 * Math.pow(2, target.log.misses);
        }
        // What still has to be hit for it to come down, over and above what is going already. Two to spare.
        this._need = left.filter((b) => b.sweptUntil < now).length - Math.floor(this._tree.logs.length * FALLS_AT) + 2;
        if (this._hitAt && this._need <= 0) return this._leave('felled', REGROW_MS);
        if (!this._target && now >= this._lookAt) {
            let next = this._best(left, this._stand, me, off < 1);
            const lookFrom = (spot) => {
                const other = spot === this._stand ? null : this._best(left, spot, me, false);
                if (other && (!next || other.cost * MOVE_FOR < next.cost)) next = other;
            };
            if (!this._moving && (!next || next.cost > POOR)) this._spots.forEach(lookFrom);
            // Nothing from any of them: one of the further ones a tick, as looking takes a while.
            if (!this._moving && !next && this._more.length) lookFrom(this._more[this._tries++ % this._more.length]);
            if (next) {
                this._target = next;
                this._stand = next.spot;
            } else if (this._moving || !this._more.length || this._tries % this._more.length === 0) this._lookAt = now + 200;
        }

        // The same owner gets the same lease, so this also works while the walker still holds it.
        const move = this.acquireMovement(35);
        const look = this.acquireRotation(35);
        if (!move || !look) return;
        if (this._target) {
            if (this._moving) PathfinderService.setRotate(this._pfToken, false);
            RotationController.updateVector(look, this._target.at, { speed: BaseProfile.getRotationSpeed() * TREE_TURN, smooth: true, continuous: true, locked: true });
            this._aim = this._target.log;
            if (!this._hitAt && this._slice === SLICES && rangeTo(me, this._target.at, this._target.log) < this.reach) this._hitAt = this._progressAt = now;
        } else if (this._tree.regrownAt > now) {
            // Waiting for it to grow back: eyes on where it is coming up.
            if (this._moving) PathfinderService.setRotate(this._pfToken, false);
            const trunk = this._tree.logs[0];
            RotationController.updateVector(look, { x: trunk.x + 0.5, y: this._stand.y + 3, z: trunk.z + 0.5 }, { speed: BaseProfile.getRotationSpeed() * TREE_TURN, glide: 13, continuous: true });
        }
        // Until we are there only with the crosshair on a log. It comes past plants on the way, and one we are about to step on
        // would break on our side only: we run through it, and the server puts us back.
        const axe = this._slice === SLICES && (!!this._target || !!this._hitAt) && (off < 1 || WOOD.includes(String(Player.lookingAt()?.type?.getRegistryName?.() || '')));
        if (this._moving) {
            MovementController.setKeys(move, { leftclick: axe });
            return;
        }
        // Speed carries on after letting go, so steer by where we would come to rest.
        const stand = this._stand;
        const v = getRawPlayer()?.getDeltaMovement?.() || { x: 0, z: 0 };
        const carry = ground ? 2.2 : 6;
        const rest = { x: stand.x - me.x - Number(v.x) * carry, z: stand.z - me.z - Number(v.z) * carry };
        const far = Math.hypot(rest.x, rest.z) || 1;
        const there = far < 0.35;
        // Sneaking neither goes up a block nor down one, so only where the way is level.
        const edge = /air$/.test(blockName(Math.floor(me.x + (rest.x / far) * 0.5), Math.floor(me.y - 0.5), Math.floor(me.z + (rest.z / far) * 0.5)));
        const level = Math.abs(stand.y - me.y) < 0.6 && !edge && !getRawPlayer()?.horizontalCollision;
        // Elsewhere a step back would go as much too far the other way, again and again, so slide to a stop first.
        const sliding = ground && !level && flat(stand, me) < 1 && Math.hypot(Number(v.x), Number(v.z)) > 0.05 && Number(v.x) * rest.x + Number(v.z) * rest.z < 0;
        // Space goes down once nothing is left to hit from the ground, and stays down until the tree is done.
        this._jumping = flat(stand, me) < 1 && (this._jumping ? !ground || !!this._target : ground && there && !!this._target && !this._target.low);
        if (there || sliding) MovementController.setKeys(move, { w: false, a: false, s: false, d: false });
        else MovementController.setWalkTowards(move, me.x + rest.x, me.z + rest.z, {});
        // Sneaking for the last steps and for small ones, since a normal step goes too far and it would pace up and down.
        // Getting up again moves the eyes, so that waits until they turn to another log anyway.
        if (this._jumping || (there && this._target !== target)) this._sneaking = false;
        else if (!there && ground && flat(stand, me) < 1) this._sneaking = true;
        MovementController.setKeys(move, { sprint: false, shift: this._sneaking && level, space: this._jumping, leftclick: axe });
    }
}

export const FigMacro = new FigMacroModule();
