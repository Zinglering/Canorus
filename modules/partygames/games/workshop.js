// Port of WorkshopHandler.java: read the order (item frame or chat), punch the shelves for materials, smelt,
// craft and hand it to the foreman.

import { S } from '../mod/settings';
import { getRawPlayer } from '../../../core/Compat';
import { deg, pick, wrap } from '../mod/util';
import { parseOrder, planCraft, RECIPES, SMELTS, yawTo } from '../logic';

const SHELF = {
    log: /_log$/,
    cobblestone: /^(cobblestone|stone)$/,
    coal: /^coal_ore$/,
    iron_ore: /^iron_ore$/,
    gold_ore: /^gold_ore$/,
    diamond: /^diamond_ore$/,
    emerald: /^emerald_ore$/,
    redstone: /^redstone_ore$/,
    lapis_lazuli: /^lapis_ore$/,
    string: /^cobweb$/,
    flint: /^gravel$/,
    sand: /^sand$/,
    clay_ball: /^clay$/,
    wheat: /^hay_block$/,
    sugar_cane: /^sugar_cane$/,
    book: /^bookshelf$/,
    glowstone_dust: /^glowstone$/,
    wool: /_wool$/,
    obsidian: /^obsidian$/,
};
const FENCE = /barrier|_wall$|_fence$|_fence_gate$/;

// Wood, planks and wool of any colour count as one material.
export const generic = (id) => {
    const n = String(id).replace('minecraft:', '');
    return n.endsWith('_planks') ? 'planks' : n.endsWith('_log') ? 'log' : n.endsWith('_wool') ? 'wool' : n;
};
const idOf = (stack) => (stack ? generic(stack.type.getRegistryName()) : null);

function inventory() {
    const inv = Player.getInventory();
    const out = {};
    for (let i = 0; i < 36; i++) {
        const stack = inv.getStackInSlot(i);
        if (stack) out[idOf(stack)] = (out[idOf(stack)] || 0) + Number(stack.getStackSize());
    }
    return out;
}

const centre = (p) => ({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
const tile = (p) => p.x + ',' + p.y + ',' + p.z;

function walkable(k, x, y, z) {
    const below = k.block(x, y - 1, z);
    return !k.passable(x, y - 1, z) && !FENCE.test(below) && k.passable(x, y, z) && k.passable(x, y + 1, z);
}

// Floor tiles reachable from where we stand, with their walking distance.
function flood(k, from, max) {
    const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
    const seen = new Map([[tile(start), { p: start, steps: 0 }]]);
    const queue = [start];
    for (let i = 0; i < queue.length && i < max; i++) {
        const c = queue[i];
        const steps = seen.get(tile(c)).steps + 1;
        [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dz]) => {
            for (let dy = 1; dy >= -2; dy--) {
                const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
                if (Math.abs(n.x - start.x) > 14 || Math.abs(n.z - start.z) > 14 || Math.abs(n.y - start.y) > 8) continue;
                if (seen.has(tile(n))) break;
                if (walkable(k, n.x, n.y, n.z)) {
                    seen.set(tile(n), { p: n, steps });
                    queue.push(n);
                    break;
                }
            }
        });
    }
    return seen;
}

function visible(k, eye, b) {
    const points = [[0.5, 0.5, 0.5], [0.5, 0.8, 0.5], [0.08, 0.5, 0.5], [0.92, 0.5, 0.5], [0.5, 0.5, 0.08], [0.5, 0.5, 0.92]];
    return points.some(([ox, oy, oz]) => {
        const d = { x: b.x + ox - eye.x, y: b.y + oy - eye.y, z: b.z + oz - eye.z };
        const steps = Math.ceil(Math.hypot(d.x, d.y, d.z) * 4);
        for (let i = 1; i < steps; i++) {
            const x = Math.floor(eye.x + (d.x * i) / steps);
            const y = Math.floor(eye.y + (d.y * i) / steps);
            const z = Math.floor(eye.z + (d.z * i) / steps);
            if (x === b.x && y === b.y && z === b.z) return true;
            if (!k.passable(x, y, z)) return false;
        }
        return true;
    });
}

// The cheapest reachable tile from which the block can be hit.
function standFor(k, room, floor, b) {
    const spots = [];
    floor.forEach(({ p, steps }) => {
        if (Math.abs(p.x - b.x) > 4 || Math.abs(p.z - b.z) > 4 || b.y - p.y < -1 || b.y - p.y > 3) return;
        if (p.x === b.x && p.z === b.z) return;
        const reach = Math.hypot(b.x - p.x, b.y + 0.5 - p.y - 1.62, b.z - p.z);
        if (reach <= 4.1) spots.push({ p, cost: steps + reach * 0.05 });
    });
    spots.sort((a, c) => a.cost - c.cost);
    const found = spots.find((s) => visible(k, { x: s.p.x + 0.5, y: s.p.y + 1.62, z: s.p.z + 0.5 }, b));
    return found && { block: b, x: found.p.x + 0.5, y: found.p.y, z: found.p.z + 0.5, cost: found.cost };
}

function calibrate(k, s, m) {
    s.spawn = { x: m.x, y: m.y, z: m.z };
    const floor = flood(k, m, 2500);
    s.cells = k.find((n) => n === 'crafting_table' || n === 'furnace' || Object.keys(SHELF).some((key) => SHELF[key].test(n)), 14, 1, 9)
        // Only what our own floor can reach: other booths look the same.
        .filter((b) => Array.from(floor.values()).some(({ p }) => Math.abs(p.x - b.x) <= 4 && Math.abs(p.z - b.z) <= 4));
    s.broken = new Set();
}

function walkTo(k, m, spot) {
    const d = Math.hypot(spot.x - m.x, spot.z - m.z);
    if (d < 2 && Math.abs(spot.y - m.y) < 0.6) return k.walk(spot, { sprint: false, jump: m.ground && spot.y - m.y > 0.4 });
    k.go(spot, { parkour: false });
}

// Turn to a point; true once within tolerance.
function aimAt(k, p, tolerance) {
    const eye = k.eye();
    const yaw = yawTo(p.x - eye.x, p.z - eye.z);
    const pitch = Math.max(-85, Math.min(85, -deg(Math.atan2(p.y - eye.y, Math.max(0.1, Math.hypot(p.x - eye.x, p.z - eye.z))))));
    k.aim(yaw, pitch, 30);
    const m = k.me();
    return Math.abs(wrap(yaw - m.yaw)) <= tolerance && Math.abs(pitch - m.pitch) <= tolerance;
}

// Walk up to a station and right click it.
function openStation(k, s, m, name) {
    if (!s.station || s.station.name !== name) {
        const floor = flood(k, m, 2500);
        const options = s.cells.filter((b) => b.name === name).map((b) => standFor(k, s, floor, b)).filter(Boolean);
        const best = pick(options, (o) => -o.cost);
        if (!best) return;
        s.station = Object.assign({ name }, best);
        s.settle = 0;
    }
    const c = centre(s.station.block);
    const eye = k.eye();
    if (Math.hypot(c.x - eye.x, c.y - eye.y, c.z - eye.z) > 3.8 || !visible(k, eye, s.station.block)) return walkTo(k, m, s.station);
    k.keys({});
    s.settle = aimAt(k, c, 4.5) ? s.settle + 1 : 0;
    if (s.settle >= 2 && s.wait === 0) {
        k.rightClick();
        s.wait = 10;
        s.settle = 0;
    }
}

function gather(k, s, m, want) {
    if (Client.isInGui() && !Client.isInChat()) return Client.currentGui.close();
    for (let i = 0; i < 9; i++) {
        if (k.itemAt(i) === 'air') {
            Player.setHeldItemIndex(i);
            break;
        }
    }
    const still = s.target && want.indexOf(s.target.key) >= 0 && SHELF[s.target.key].test(k.block(s.target.block.x, s.target.block.y, s.target.block.z));
    if (!still) {
        const floor = flood(k, m, 2500);
        const options = [];
        want.forEach((key) => {
            if (!SHELF[key]) return;
            s.cells
                .filter((b) => !s.broken.has(tile(b)) && SHELF[key].test(k.block(b.x, b.y, b.z)))
                .forEach((b) => options.push({ key, b }));
        });
        // shortcut: line of sight is only checked for the 24 nearest blocks, the rest cost too much in JS.
        const near = options.sort((a, c) => k.dist(a.b) - k.dist(c.b)).slice(0, 24);
        const best = pick(near.map((o) => Object.assign({ key: o.key }, standFor(k, s, floor, o.b))).filter((o) => o.block), (o) => -o.cost);
        if (!best) {
            s.broken.clear();
            return k.keys({});
        }
        s.target = best;
        s.punches = 0;
        s.settle = 0;
        s.walking = 0;
    }
    const c = centre(s.target.block);
    const eye = k.eye();
    const give = () => {
        s.broken.add(tile(s.target.block));
        s.target = null;
    };
    if (Math.hypot(c.x - eye.x, c.y - eye.y, c.z - eye.z) > 4 || !visible(k, eye, s.target.block)) {
        if (++s.walking > 80) return give();
        return walkTo(k, m, s.target);
    }
    k.keys({});
    s.settle = aimAt(k, c, 3.5) ? s.settle + 1 : 0;
    if (s.settle >= 3 && s.wait === 0) {
        k.click();
        s.wait = 8;
        s.settle = s.walking = 0;
        if (++s.punches >= 4) give();
    }
}

const click = (s, slot, shift, button) => {
    Player.getContainer().click(slot, !!shift, button || 'LEFT');
    s.wait = S.workshopDelay + Math.floor(Math.random() * 3);
};
const carried = () => {
    const stack = getRawPlayer().containerMenu.getCarried();
    return stack.isEmpty() ? null : generic(stack.getItem());
};
function findSlot(from, to, want) {
    const container = Player.getContainer();
    for (let i = from; i < to; i++) if (idOf(container.getStackInSlot(i)) === want) return i;
    return -1;
}

// Furnace slots: 0 input, 1 fuel, 2 output, 3+ ours.
function smelt(k, s, job) {
    const container = Player.getContainer();
    if (container.getStackInSlot(2)) return click(s, 2, true);
    if (container.getStackInSlot(0)) return (s.wait = 4);
    const slot = findSlot(3, 39, job.input);
    if (slot < 0) return Client.currentGui.close();
    click(s, slot, true);
}

// Crafting slots: 0 output, 1-9 grid, 10+ ours. One click per tick, checked against what is on screen.
function craft(s, step) {
    const container = Player.getContainer();
    const grid = [];
    step.rows.forEach((row, r) => row.split('').forEach((c, col) => c !== '.' && (grid[r * 3 + col] = step.keys[c])));
    const cursor = carried();
    const stash = () => {
        for (let i = 10; i < 46; i++) if (!container.getStackInSlot(i)) return click(s, i);
    };
    for (let g = 0; g < 9; g++) {
        const want = grid[g] || null;
        const have = idOf(container.getStackInSlot(1 + g));
        if (have === want) continue;
        if (have) return click(s, 1 + g, true); // wrong or leftover item
        if (cursor === want) return click(s, 1 + g, false, 'RIGHT');
        if (cursor) return stash();
        const slot = findSlot(10, 46, want);
        if (slot < 0) return Client.currentGui.close();
        return click(s, slot);
    }
    if (cursor) return stash();
    if (container.getStackInSlot(0)) click(s, 0, true);
}

function frameOrder(k) {
    const frames = k.entities('item_frame').concat(k.entities('glow_item_frame'));
    const shown = frames
        .filter((e) => Math.hypot(e.x - k.me().x, e.z - k.me().z) <= 14 && !e.mc.getItem().isEmpty())
        .map((e) => ({ y: e.y, id: generic(e.mc.getItem().getItem()) }))
        .filter((f) => RECIPES[f.id] || SMELTS[f.id]);
    const lowest = pick(shown, (f) => -f.y);
    return lowest && lowest.id;
}

export const workshopGame = {
    names: ['workshop'],
    start: (k, s) => {
        s.order = null;
        s.done = 0;
        s.wait = 0;
        s.spawn = null;
        s.station = null;
        s.target = null;
    },
    chat: (k, s, message) => {
        if (message.startsWith('[')) return;
        if (/order complete|completed an order|delivered|thanks for the|finished crafting|orders completed/i.test(message)) {
            if (s.order) s.done++;
            s.order = null;
            return;
        }
        if (!/craft|foreman|bring me|make me|i need|wants|order|request/i.test(message)) return;
        const item = parseOrder(message);
        if (item) s.order = item;
    },
    tick: (k, s) => {
        const m = k.me();
        if (s.wait > 0) s.wait--;
        if (!s.spawn || Math.hypot(m.x - s.spawn.x, m.z - s.spawn.z) > 28) {
            calibrate(k, s, m);
            s.station = s.target = null;
        }
        if (s.done >= 5) return k.keys({});
        if (!s.order && k.tick % 10 === 0) s.order = frameOrder(k);
        if (!s.order) return k.keys({});
        const gui = Client.isInGui() && !Client.isInChat();
        const size = gui ? getRawPlayer().containerMenu.slots.size() : 0;
        const have = inventory();

        if (have[s.order] && !carried()) {
            if (gui) return Client.currentGui.close();
            const foreman = k.nearest(k.entities('villager'));
            if (!foreman) return k.keys({});
            k.hold((i) => generic(i) === s.order);
            if (Math.hypot(foreman.x - m.x, foreman.z - m.z) > 3.5) return walkTo(k, m, foreman);
            k.keys({});
            if (aimAt(k, { x: foreman.x, y: foreman.y + 1.35, z: foreman.z }, 6) && s.wait === 0) {
                k.rightClick();
                s.wait = 10;
            }
            return;
        }

        // Items already in the grid or on the cursor still count.
        if (size === 46) {
            for (let i = 1; i <= 9; i++) {
                const id = idOf(Player.getContainer().getStackInSlot(i));
                if (id) have[id] = (have[id] || 0) + 1;
            }
        }
        if (carried()) have[carried()] = (have[carried()] || 0) + 1;
        const plan = planCraft(s.order, have);
        let want = Object.keys(plan.gather);
        // Coal sits in the furnace fuel slot: take it from there instead of mining it.
        if (want.indexOf('coal') >= 0 && size === 39 && idOf(Player.getContainer().getStackInSlot(1)) === 'coal') {
            if (s.wait === 0) click(s, 1, true);
            return;
        }
        if (want.indexOf('coal') >= 0 && !s.cells.some((b) => SHELF.coal.test(k.block(b.x, b.y, b.z)))) {
            want = want.filter((w) => w !== 'coal');
            if (!want.length) return openStation(k, s, m, 'furnace');
        }
        if (want.length) return gather(k, s, m, want);

        const job = plan.smelts[0] || plan.crafts[0];
        if (!job) return k.keys({});
        const smelting = !!plan.smelts[0];
        if (gui && size !== (smelting ? 39 : 46)) return Client.currentGui.close();
        if (!gui) return openStation(k, s, m, smelting ? 'furnace' : 'crafting_table');
        k.keys({});
        if (s.wait > 0) return;
        if (smelting) smelt(k, s, job);
        else craft(s, job);
    },
};
