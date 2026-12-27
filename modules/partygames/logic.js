// Pure Party Games / Murder Mystery logic: no game imports (tools/test_partygames.mjs runs it in node).

export const PROJECTILES = {
    arrow: { speed: 3.0, gravity: 0.05, drag: 0.99 },
    egg: { speed: 1.5, gravity: 0.03, drag: 0.99 },
    bobber: { speed: 1.5, gravity: 0.04, drag: 0.92 },
    rocket: { speed: 1.25, gravity: 0, drag: 1 },
};

export const yawTo = (dx, dz) => -Math.atan2(dx, dz) * (180 / Math.PI);

// Height and time of a projectile after travelling horizontal distance h at elevation angle a (radians).
function fly(h, a, p) {
    let vh = p.speed * Math.cos(a);
    let vy = p.speed * Math.sin(a);
    let x = 0;
    let y = 0;
    for (let t = 1; t <= 200; t++) {
        if (x + vh >= h) {
            const f = (h - x) / vh;
            return { y: y + vy * f, ticks: t - 1 + f };
        }
        x += vh;
        y += vy;
        vh *= p.drag;
        vy = vy * p.drag - p.gravity;
    }
    return null;
}

// Flattest elevation that hits (h, dy). Returns { pitch (Minecraft degrees), ticks } or null.
export function elevation(h, dy, p) {
    let lo = -1.5;
    let hi = 0.8; // about 46 degrees: the low arc
    const top = fly(h, hi, p);
    if (!top || top.y < dy) return null;
    for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        const r = fly(h, mid, p);
        if (!r || r.y < dy) lo = mid;
        else hi = mid;
    }
    const r = fly(h, hi, p);
    return { pitch: -hi * (180 / Math.PI), ticks: r.ticks };
}

// Aim from the eye at a target moving with velocity vel; shooter = own velocity carried by the projectile.
export function aimAt(eye, target, vel, p, shooter) {
    let ticks = 0;
    let out = null;
    for (let i = 0; i < 4; i++) {
        const dx = target.x + ((vel && vel.x) || 0) * ticks - (shooter ? shooter.x * ticks : 0) - eye.x;
        const dy = target.y + ((vel && vel.y) || 0) * ticks - eye.y;
        const dz = target.z + ((vel && vel.z) || 0) * ticks - (shooter ? shooter.z * ticks : 0) - eye.z;
        const e = elevation(Math.hypot(dx, dz), dy, p);
        if (!e) return null;
        ticks = e.ticks;
        out = { yaw: yawTo(dx, dz), pitch: e.pitch, ticks };
    }
    return out;
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// Breadth-first over floor cells. Returns the path to the best-scoring reachable cell (excluding the start).
// score(x, z, depth) -> number or null; higher wins.
export function bestPath(start, passable, score, limit) {
    const queue = [{ x: start.x, z: start.z, depth: 0, parent: null }];
    const seen = new Set([start.x + ',' + start.z]);
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < queue.length && i < (limit || 800); i++) {
        const n = queue[i];
        if (n.parent) {
            const s = score(n.x, n.z, n.depth);
            if (s !== null && s > bestScore) {
                bestScore = s;
                best = n;
            }
        }
        for (const pair of DIRS) {
            // not "const [a, b] of": Rhino repeats the first pair
            const ox = pair[0];
            const oz = pair[1];
            const x = n.x + ox;
            const z = n.z + oz;
            const k = x + ',' + z;
            if (seen.has(k) || !passable(x, z, n.depth + 1)) continue;
            seen.add(k);
            queue.push({ x, z, depth: n.depth + 1, parent: n });
        }
    }
    const path = [];
    for (let n = best; n && n.parent; n = n.parent) path.unshift({ x: n.x, z: n.z });
    return path;
}

export function reachableArea(x, z, isFree, limit) {
    if (!isFree(x, z)) return 0;
    const queue = [[x, z]];
    const seen = new Set([x + ',' + z]);
    for (let i = 0; i < queue.length && queue.length < limit; i++) {
        for (const pair of DIRS) {
            // not "const [a, b] of": Rhino repeats the first pair
            const ox = pair[0];
            const oz = pair[1];
            const nx = queue[i][0] + ox;
            const nz = queue[i][1] + oz;
            const k = nx + ',' + nz;
            if (seen.has(k) || !isFree(nx, nz)) continue;
            seen.add(k);
            queue.push([nx, nz]);
        }
    }
    return queue.length;
}

// Dodging: first step towards a cell that no bomb hits while we stand there or pass through.
// bombs = [{x, z, ticks}], about 3.6 ticks per block at sprint speed.
export function dodgeStep(start, passable, bombs, radius) {
    const hit = (x, z, t) => bombs.some((b) => Math.abs(b.ticks - t) < 6 && Math.hypot(x + 0.5 - b.x, z + 0.5 - b.z) < radius);
    const everHit = (x, z, after) => bombs.some((b) => b.ticks > after && Math.hypot(x + 0.5 - b.x, z + 0.5 - b.z) < radius);
    if (!everHit(start.x, start.z, -1)) return null;
    const path = bestPath(
        start,
        (x, z, d) => passable(x, z) && !hit(x, z, d * 3.6),
        (x, z, d) => (everHit(x, z, d * 3.6) ? null : -d),
        400
    );
    return path.length ? path[0] : null;
}

// Open-water column furthest from anything that is not water. cells = Map "x,z" -> isWater.
export function clearestCell(cells, max) {
    let best = null;
    cells.forEach((water, key) => {
        if (!water) return;
        const [x, z] = key.split(',').map(Number);
        let r = 0;
        grow: while (r < (max || 5)) {
            for (let ox = -r - 1; ox <= r + 1; ox++) {
                for (let oz = -r - 1; oz <= r + 1; oz++) if (!cells.get(x + ox + ',' + (z + oz))) break grow;
            }
            r++;
        }
        if (!best || r > best.clearance) best = { x, z, clearance: r };
    });
    return best;
}

// --- Workshop ----------------------------------------------------------------
// Shaped recipes are rows of a 3x3 grid, '.' = empty. Keys are 26.2 item ids.
const R = {};
const recipe = (out, count, rows, keys) => (R[out] = { count, rows, keys });
const MATERIALS = { wooden: 'planks', stone: 'cobblestone', iron: 'iron_ingot', golden: 'gold_ingot', diamond: 'diamond' };
for (const tier in MATERIALS) {
    const M = MATERIALS[tier];
    const k = { m: M, s: 'stick' };
    recipe(tier + '_sword', 1, ['m', 'm', 's'], k);
    recipe(tier + '_pickaxe', 1, ['mmm', '.s.', '.s.'], k);
    recipe(tier + '_axe', 1, ['mm', 'ms', '.s'], k);
    recipe(tier + '_shovel', 1, ['m', 's', 's'], k);
    recipe(tier + '_hoe', 1, ['mm', '.s', '.s'], k);
    if (tier !== 'wooden' && tier !== 'stone') {
        recipe(tier + '_helmet', 1, ['mmm', 'm.m'], k);
        recipe(tier + '_chestplate', 1, ['m.m', 'mmm', 'mmm'], k);
        recipe(tier + '_leggings', 1, ['mmm', 'm.m', 'm.m'], k);
        recipe(tier + '_boots', 1, ['m.m', 'm.m'], k);
    }
}
const p = { p: 'planks' };
recipe('planks', 4, ['l'], { l: 'log' });
recipe('stick', 4, ['p', 'p'], p);
recipe('torch', 4, ['c', 's'], { c: 'coal', s: 'stick' });
recipe('crafting_table', 1, ['pp', 'pp'], p);
recipe('chest', 1, ['ppp', 'p.p', 'ppp'], p);
recipe('furnace', 1, ['ccc', 'c.c', 'ccc'], { c: 'cobblestone' });
recipe('ladder', 3, ['s.s', 'sss', 's.s'], { s: 'stick' });
recipe('oak_fence', 3, ['psp', 'psp'], { p: 'planks', s: 'stick' });
recipe('oak_sign', 3, ['ppp', 'ppp', '.s.'], { p: 'planks', s: 'stick' });
recipe('oak_door', 3, ['pp', 'pp', 'pp'], p);
recipe('oak_boat', 1, ['p.p', 'ppp'], p);
recipe('bowl', 4, ['p.p', '.p.'], p);
recipe('bread', 1, ['www'], { w: 'wheat' });
recipe('red_bed', 1, ['www', 'ppp'], { w: 'wool', p: 'planks' });
recipe('paper', 3, ['ccc'], { c: 'sugar_cane' });
recipe('sugar', 1, ['c'], { c: 'sugar_cane' });
recipe('book', 1, ['cc', 'cl'], { c: 'paper', l: 'leather' });
recipe('bookshelf', 1, ['ppp', 'bbb', 'ppp'], { p: 'planks', b: 'book' });
recipe('glass_pane', 16, ['ggg', 'ggg'], { g: 'glass' });
recipe('bow', 1, ['.sx', 's.x', '.sx'], { s: 'stick', x: 'string' });
recipe('arrow', 4, ['f', 's', 'e'], { f: 'flint', s: 'stick', e: 'feather' });
recipe('fishing_rod', 1, ['..s', '.sx', 's.x'], { s: 'stick', x: 'string' });
recipe('flint_and_steel', 1, ['i.', '.f'], { i: 'iron_ingot', f: 'flint' });
recipe('shears', 1, ['.i', 'i.'], { i: 'iron_ingot' });
recipe('bucket', 1, ['i.i', '.i.'], { i: 'iron_ingot' });
recipe('compass', 1, ['.i.', 'iri', '.i.'], { i: 'iron_ingot', r: 'redstone' });
recipe('clock', 1, ['.g.', 'grg', '.g.'], { g: 'gold_ingot', r: 'redstone' });
const i = { i: 'iron_ingot' };
const g = { g: 'gold_ingot' };
const c = { c: 'cobblestone' };
const rail = { i: 'iron_ingot', s: 'stick', t: 'redstone_torch' };
recipe('bricks', 1, ['bb', 'bb'], { b: 'brick' });
recipe('sandstone', 1, ['ss', 'ss'], { s: 'sand' });
recipe('glowstone', 1, ['dd', 'dd'], { d: 'glowstone_dust' });
recipe('hay_block', 1, ['www', 'www', 'www'], { w: 'wheat' });
recipe('white_carpet', 3, ['ww'], { w: 'wool' });
recipe('painting', 1, ['sss', 'sws', 'sss'], { s: 'stick', w: 'wool' });
recipe('item_frame', 1, ['sss', 'sls', 'sss'], { s: 'stick', l: 'leather' });
recipe('cauldron', 1, ['i.i', 'i.i', 'iii'], i);
recipe('minecart', 1, ['i.i', 'iii'], i);
recipe('rail', 16, ['i.i', 'isi', 'i.i'], rail);
recipe('powered_rail', 6, ['g.g', 'gsg', 'grg'], { g: 'gold_ingot', s: 'stick', r: 'redstone' });
recipe('detector_rail', 6, ['i.i', 'ipi', 'iri'], { i: 'iron_ingot', p: 'stone_pressure_plate', r: 'redstone' });
recipe('activator_rail', 6, ['isi', 'iti', 'isi'], rail);
recipe('hopper', 1, ['i.i', 'ihi', '.i.'], { i: 'iron_ingot', h: 'chest' });
recipe('piston', 1, ['ppp', 'cic', 'crc'], { p: 'planks', c: 'cobblestone', i: 'iron_ingot', r: 'redstone' });
recipe('lever', 1, ['s', 'c'], { s: 'stick', c: 'cobblestone' });
recipe('stone_button', 1, ['s'], { s: 'stone' });
recipe('oak_button', 1, ['p'], p);
recipe('stone_pressure_plate', 1, ['ss'], { s: 'stone' });
recipe('oak_pressure_plate', 1, ['pp'], p);
recipe('redstone_torch', 1, ['r', 's'], { r: 'redstone', s: 'stick' });
recipe('repeater', 1, ['trt', 'sss'], { t: 'redstone_torch', r: 'redstone', s: 'stone' });
recipe('note_block', 1, ['ppp', 'prp', 'ppp'], { p: 'planks', r: 'redstone' });
recipe('jukebox', 1, ['ppp', 'pdp', 'ppp'], { p: 'planks', d: 'diamond' });
recipe('tnt', 1, ['gsg', 'sgs', 'gsg'], { g: 'gunpowder', s: 'sand' });
recipe('anvil', 1, ['bbb', '.i.', 'iii'], { b: 'iron_block', i: 'iron_ingot' });
recipe('enchanting_table', 1, ['.b.', 'dod', 'ooo'], { b: 'book', d: 'diamond', o: 'obsidian' });
recipe('iron_door', 3, ['ii', 'ii', 'ii'], i);
recipe('iron_bars', 16, ['iii', 'iii'], i);
recipe('oak_trapdoor', 2, ['ppp', 'ppp'], p);
recipe('iron_trapdoor', 1, ['ii', 'ii'], i);
recipe('oak_fence_gate', 1, ['sps', 'sps'], { s: 'stick', p: 'planks' });
recipe('oak_stairs', 4, ['p..', 'pp.', 'ppp'], p);
recipe('cobblestone_stairs', 4, ['c..', 'cc.', 'ccc'], c);
recipe('oak_slab', 6, ['ppp'], p);
recipe('cobblestone_slab', 6, ['ccc'], c);
recipe('stone_slab', 6, ['sss'], { s: 'stone' });
recipe('cobblestone_wall', 6, ['ccc', 'ccc'], c);
recipe('heavy_weighted_pressure_plate', 1, ['ii'], i);
recipe('light_weighted_pressure_plate', 1, ['gg'], g);
recipe('dispenser', 1, ['ccc', 'cbc', 'crc'], { c: 'cobblestone', b: 'bow', r: 'redstone' });
recipe('dropper', 1, ['ccc', 'c.c', 'crc'], { c: 'cobblestone', r: 'redstone' });
recipe('redstone_lamp', 1, ['.r.', 'rgr', '.r.'], { r: 'redstone', g: 'glowstone' });
recipe('tripwire_hook', 2, ['i', 's', 'p'], { i: 'iron_ingot', s: 'stick', p: 'planks' });
recipe('flower_pot', 1, ['b.b', '.b.'], { b: 'brick' });
recipe('armor_stand', 1, ['sss', '.s.', 'sls'], { s: 'stick', l: 'stone_slab' });
recipe('glass_bottle', 3, ['g.g', '.g.'], { g: 'glass' });
['chest', 'furnace', 'hopper', 'tnt'].forEach((x) => recipe(x + '_minecart', 1, ['x', 'm'], { x, m: 'minecart' }));
recipe('trapped_chest', 1, ['ct'], { c: 'chest', t: 'tripwire_hook' });
const hide = { m: 'leather' };
recipe('leather_helmet', 1, ['mmm', 'm.m'], hide);
recipe('leather_chestplate', 1, ['m.m', 'mmm', 'mmm'], hide);
recipe('leather_leggings', 1, ['mmm', 'm.m', 'm.m'], hide);
recipe('leather_boots', 1, ['m.m', 'm.m'], hide);
[['coal', 'coal'], ['iron', 'iron_ingot'], ['gold', 'gold_ingot'], ['diamond', 'diamond'], ['emerald', 'emerald'], ['redstone', 'redstone'], ['lapis', 'lapis_lazuli']].forEach(([out, from]) =>
    recipe(out + '_block', 1, ['mmm', 'mmm', 'mmm'], { m: from })
);
export const RECIPES = R;

export const SMELTS = { iron_ingot: 'iron_ore', gold_ingot: 'gold_ore', glass: 'sand', stone: 'cobblestone', brick: 'clay_ball' };

const ALIASES = {
    'wood sword': 'wooden_sword', 'gold sword': 'golden_sword', workbench: 'crafting_table', 'wooden planks': 'planks',
    bed: 'red_bed', door: 'oak_door', fence: 'oak_fence', sign: 'oak_sign', boat: 'oak_boat', 'clay brick': 'brick',
    'brick block': 'bricks', 'hay bale': 'hay_block', carpet: 'white_carpet', 'enchantment table': 'enchanting_table',
    button: 'stone_button', 'wooden button': 'oak_button', 'pressure plate': 'stone_pressure_plate',
    'wooden pressure plate': 'oak_pressure_plate', 'redstone repeater': 'repeater', rails: 'rail',
    trapdoor: 'oak_trapdoor', 'fence gate': 'oak_fence_gate', 'wooden stairs': 'oak_stairs', 'stone stairs': 'cobblestone_stairs',
    'wooden slab': 'oak_slab', 'block of coal': 'coal_block', 'block of iron': 'iron_block', 'block of gold': 'gold_block',
    'block of diamond': 'diamond_block', 'block of emerald': 'emerald_block', 'block of redstone': 'redstone_block',
    'lapis lazuli block': 'lapis_block', 'leather cap': 'leather_helmet', 'leather tunic': 'leather_chestplate',
    'leather pants': 'leather_leggings',
};

// Longest item name mentioned in a chat line, or null.
export function parseOrder(message) {
    const text = ' ' + String(message).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/ +/g, ' ') + ' ';
    const names = {};
    Object.keys(R).concat(Object.keys(SMELTS)).forEach((id) => (names[id.replace(/_/g, ' ')] = id));
    Object.assign(names, ALIASES);
    for (const tier of ['wooden', 'golden']) {
        Object.keys(names).forEach((n) => n.startsWith(tier + ' ') && (names[n.replace('wooden ', 'wood ').replace('golden ', 'gold ')] = names[n]));
    }
    let best = null;
    Object.keys(names).forEach((n) => {
        if (text.includes(' ' + n + ' ') && (!best || n.length > best.length)) best = n;
    });
    return best ? names[best] : null;
}

// Everything needed for one `target`, using what is already held. { gather, smelts, crafts } in execution order.
export function planCraft(target, have) {
    const stock = Object.assign({}, have || {});
    const gather = {};
    const smelts = [];
    const crafts = [];
    const need = (item, count, depth) => {
        const used = Math.min(stock[item] || 0, count);
        stock[item] = (stock[item] || 0) - used;
        let left = count - used;
        if (left <= 0) return;
        if (depth > 8) throw new Error('recipe loop at ' + item);
        if (SMELTS[item]) {
            need(SMELTS[item], left, depth + 1);
            smelts.push({ input: SMELTS[item], output: item, count: left });
            return;
        }
        const r = R[item];
        if (!r) {
            gather[item] = (gather[item] || 0) + left;
            return;
        }
        const times = Math.ceil(left / r.count);
        const inputs = {};
        r.rows.forEach((row) => row.split('').forEach((c) => c !== '.' && (inputs[r.keys[c]] = (inputs[r.keys[c]] || 0) + 1)));
        Object.keys(inputs).forEach((i) => need(i, inputs[i] * times, depth + 1));
        for (let t = 0; t < times; t++) crafts.push({ output: item, rows: r.rows, keys: r.keys });
        stock[item] = (stock[item] || 0) + times * r.count - left;
    };
    delete stock[target];
    need(target, 1, 0);
    return { gather, smelts, crafts };
}

// --- Murder Mystery ------------------------------------------------------------
// One decision per tick instead of competing cooldowns.
export function mmDecide(s) {
    if (s.role === 'murderer') return s.victim ? 'hunt' : s.gold ? 'gold' : 'wander';
    if (s.killer && s.armed && s.killerVisible && !s.innocentInLine) return 'shoot';
    if (s.killer && !s.armed && s.killerDist < (s.fleeing ? 16 : 10)) return 'flee';
    if (s.killer && s.armed) return 'chase';
    return s.gold ? 'gold' : 'wander';
}
