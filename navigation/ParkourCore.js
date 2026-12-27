// Pure parkour physics and planner: no game imports, so tools/test_parkour.mjs can run it in node.
// world.info(x, y, z) -> { h, hazard, web, water }  h = collision top inside the block (0 none, 0.5 slab, 1 full, 1.5 fence)

const HALF = 0.3;
const HEIGHT = 1.8;
const COST_WALK = 3.6; // ticks per block at sprint speed

// Forward speed on the tick of takeoff: from standing, after a run across one block, after a longer run, and straight out of the jump before.
// Only the last one clears 4 blocks on the flat: the air does not brake like the ground does.
const TAKEOFF = { short: 0.12, chain: 0.2575 };

// Vanilla vertical and sprint-jump motion with no obstacles. Entry k is the state after k ticks. running: false, true, 'short' or 'chain'.
export function jumpEnvelope(effects, running) {
    const speed = 1 + 0.2 * ((effects && effects.speed) || 0);
    let vx = TAKEOFF[running] || (running ? 0.1532 * speed : 0);
    let vy = 0.42 + 0.1 * ((effects && effects.jump) || 0);
    let x = 0;
    let y = 0;
    const out = [{ x: 0, y: 0 }];
    for (let t = 1; t <= 80 && y > -6; t++) {
        if (t === 1) vx += 0.2 + 0.1274 * speed; // sprint-jump boost plus ground acceleration
        else vx += 0.0255;
        x += vx;
        y += vy;
        out.push({ x, y });
        vx *= t === 1 ? 0.546 : 0.91;
        vy = (vy - 0.08) * 0.98;
        if (Math.abs(vy) < 0.003) vy = 0;
    }
    return out;
}

// Furthest the player can travel horizontally and still come down onto height dy. Null if it cannot be reached.
export function jumpReach(envelope, dy) {
    if (!envelope.some((p) => p.y >= dy)) return null;
    let apexSeen = false;
    for (let k = 1; k < envelope.length; k++) {
        if (envelope[k].y < envelope[k - 1].y) apexSeen = true;
        if (apexSeen && envelope[k].y <= dy) return { dist: envelope[k - 1].x, ticks: k };
    }
    return null;
}

function heightAt(envelope, x) {
    for (let k = 1; k < envelope.length; k++) {
        if (envelope[k].x >= x) {
            const a = envelope[k - 1];
            const b = envelope[k];
            return a.y + (b.y - a.y) * ((x - a.x) / (b.x - a.x || 1));
        }
    }
    return envelope[envelope.length - 1].y;
}

export function createPlanner(world, effects) {
    const running = jumpEnvelope(effects, true);
    const standing = jumpEnvelope(effects, false);
    const short = jumpEnvelope(effects, 'short');
    const chained = jumpEnvelope(effects, 'chain');
    const apex = running.reduce((m, p) => Math.max(m, p.y), 0);
    const maxReach = Math.ceil((jumpReach(chained, -3) || { dist: 5 }).dist + 1.2);
    const cache = new Map();
    const stands = new Map();
    const num = (x, y, z) => ((x + 32768) * 65536 + (z + 32768)) * 512 + y + 128;

    function info(x, y, z) {
        const k = num(x, y, z);
        let v = cache.get(k);
        if (v === undefined) {
            v = world.info(x, y, z);
            cache.set(k, v);
        }
        return v;
    }

    // Is the player box clear with feet at (x, fy, z)?
    function clear(x, fy, z) {
        for (let bx = Math.floor(x - HALF); bx <= Math.floor(x + HALF); bx++) {
            for (let bz = Math.floor(z - HALF); bz <= Math.floor(z + HALF); bz++) {
                for (let by = Math.floor(fy) - 1; by <= Math.floor(fy + HEIGHT - 0.001); by++) {
                    const b = info(bx, by, bz);
                    if (b.hazard && by + 1 > fy + 0.001 && by < fy + HEIGHT) return false;
                    if (b.h > 0 && by + b.h > fy + 0.001 && by < fy + HEIGHT) return false;
                }
            }
        }
        return true;
    }

    // Surface height you stand on in cell (x, y, z) where y = floor(feet). Null if the cell is not standable.
    function standY(x, y, z) {
        const k = num(x, y, z);
        let v = stands.get(k);
        if (v === undefined) {
            v = standCheck(x, y, z);
            stands.set(k, v);
        }
        return v;
    }

    function standCheck(x, y, z) {
        const here = info(x, y, z);
        const below = info(x, y - 1, z);
        let fy = null;
        if (here.h > 0 && here.h < 1) fy = y + here.h;
        else if (here.h === 0 && below.h >= 1) fy = y - 1 + below.h;
        else if (here.water) fy = y;
        if (fy === null || below.hazard || here.hazard || Math.floor(fy) !== y) return null;
        return clear(x + 0.5, fy, z + 0.5) ? fy : null;
    }

    // take and land: how far past the middle of its block the player may stand when leaving, and before the middle when landing.
    // Returns how far past the middle of the target it can come down, or null if the jump cannot be made.
    function jumpClear(from, tx, ty, tz, env, reach, take, land) {
        const dx = tx - from.x;
        const dz = tz - from.z;
        const d = Math.hypot(dx, dz);
        const ux = dx / d;
        const uz = dz / d;
        const start = Math.min(take, d / 2);
        const need = Math.max(0.2, d - start - Math.min(land, d / 2));
        if (need > reach.dist) return null;
        const sx = from.x + 0.5 + ux * start;
        const sz = from.z + 0.5 + uz * start;
        const steps = Math.ceil(need / 0.35) + 1;
        const end = env[reach.ticks - 1];
        for (let i = 1; i <= steps; i++) {
            const f = i / steps;
            // Air braking shortens the flight: the height profile keeps its shape, the distance is scaled.
            const y = from.fy + heightAt(env, end.x * f);
            if (!clear(sx + ux * need * f, Math.max(y, f === 1 ? ty : y), sz + uz * need * f)) return null;
        }
        return start + reach.dist - d;
    }

    function neighbors(node, blocked) {
        const out = [];
        const push = (x, y, z, fy, move, cost, extra) => {
            const key = x + ',' + y + ',' + z;
            if (blocked && blocked.has(node.key + '>' + key)) return;
            const here = info(x, y, z);
            // Coming out of a jump is a state of its own: from there a longer one is possible.
            const m = { x, y, z, fy, key, state: key, move, cost: cost + (here.web ? 20 : 0) + (here.water ? 4 : 0), back: 0, over: 0 };
            if (extra) {
                m.back = extra.back;
                m.over = extra.over;
                if (m.over > 0.1) m.state = key + '|' + Math.round(Math.atan2(x - node.x, z - node.z) * 2.5) + (m.over > 0.35 ? 'far' : '');
            }
            out.push(m);
        };
        for (let ox = -1; ox <= 1; ox++) {
            for (let oz = -1; oz <= 1; oz++) {
                if (!ox && !oz) continue;
                const x = node.x + ox;
                const z = node.z + oz;
                if (ox && oz) {
                    // no corner cutting
                    if (!clear(node.x + ox + 0.5, node.fy + 0.02, node.z + 0.5) || !clear(node.x + 0.5, node.fy + 0.02, node.z + oz + 0.5)) continue;
                }
                const len = ox && oz ? 1.414 : 1;
                for (let dy = Math.floor(apex) + 1; dy >= -3; dy--) {
                    const y = node.y + dy;
                    const fy = standY(x, y, z);
                    if (fy === null) continue;
                    const rise = fy - node.fy;
                    if (rise > apex - 0.05) continue;
                    if (rise <= 0.6 && rise >= -0.6) {
                        if (clear(x + 0.5, Math.max(fy, node.fy), z + 0.5)) push(x, y, z, fy, 'walk', COST_WALK * len);
                    } else if (rise > 0) {
                        if (clear(node.x + 0.5, fy, node.z + 0.5) && clear(x + 0.5, fy, z + 0.5)) push(x, y, z, fy, 'jump', 9 * len);
                    } else if (clear(x + 0.5, node.fy, z + 0.5)) {
                        push(x, y, z, fy, 'drop', COST_WALK * len - rise * 2);
                    }
                    break;
                }
            }
        }
        for (let ox = -maxReach; ox <= maxReach; ox++) {
            for (let oz = -maxReach; oz <= maxReach; oz++) {
                const d = Math.hypot(ox, oz);
                if (d < 1.9 || d > maxReach) continue;
                const x = node.x + ox;
                const z = node.z + oz;
                // A jump is only worth testing if the ground between is not simply walkable.
                let gap = false;
                for (let i = 1; i < d && !gap; i++) {
                    gap = standY(node.x + Math.round((ox * i) / d), node.y, node.z + Math.round((oz * i) / d)) === null;
                }
                if (!gap) continue;
                for (let dy = Math.floor(apex); dy >= -3; dy--) {
                    const y = node.y + dy;
                    const fy = standY(x, y, z);
                    if (fy === null) continue;
                    const ux = ox / d;
                    const uz = oz / d;
                    const edge = 0.5 / Math.max(Math.abs(ux), Math.abs(uz));
                    const along = node.dx * ox + node.dz * oz;
                    const momentum = along > 0.8 * d * Math.hypot(node.dx, node.dz);
                    // Level ground behind, with room to jump on it.
                    let behind = 0;
                    while (behind < 4) {
                        const bx = node.x - Math.round(ux * (behind + 1));
                        const bz = node.z - Math.round(uz * (behind + 1));
                        if (standY(bx, node.y, bz) !== node.fy) break;
                        behind++;
                    }
                    const ways = [momentum ? ['jump', running, 0, edge + 0.2, 0] : ['jump', standing, 0, edge + 0.2, 0]];
                    if (!momentum) ways.push(behind ? ['runjump', running, 1, edge + 0.2, 14] : ['runjump', short, 0.45, edge + 0.2, 12]);
                    if (node.over > 0.1 && along > 0.93 * d * Math.hypot(node.dx, node.dz)) ways.push(['chain', chained, 0, Math.min(edge + 0.35, node.over + 0.15), 2]);
                    if (behind >= 2 && clear(node.x + 0.5, node.fy + 1.26, node.z + 0.5) && clear(node.x - Math.round(ux * 2) + 0.5, node.fy + 1.26, node.z - Math.round(uz * 2) + 0.5)) ways.push(['hop', chained, Math.min(behind, 3), edge + 0.25, 44]);
                    // Pixel work: better than calling it impossible, and given up after it has failed twice.
                    ways.push(['runjump', behind ? running : short, behind ? 1 : 0.45, edge + 0.29, 90]);
                    let furthest = -1;
                    for (let w = 0; w < ways.length; w++) {
                        if (furthest >= 0 && w === ways.length - 1) break;
                        const way = ways[w];
                        const reach = jumpReach(way[1], fy - node.fy);
                        const over = reach ? jumpClear(node, x, fy, z, way[1], reach, way[3], w === ways.length - 1 ? edge + 0.29 : edge + 0.2) : null;
                        // A costlier way is worth keeping only if it lands far enough along to jump on from.
                        if (over === null || (furthest >= 0 && !(over > 0.35 && furthest <= 0.35))) continue;
                        furthest = Math.max(over, 0);
                        // Penalise jumps near the limit so a safer route wins when it is not much longer.
                        const risk = d / (reach.dist + 1.5);
                        push(x, y, z, fy, way[0], reach.ticks + way[4] + (risk > 0.8 ? 16 : 4), { back: way[2], over: Math.min(edge + 0.2, over) });
                    }
                }
            }
        }
        return out;
    }

    // Time-sliced A*. goal = {x,y,z,radius}. Call step(ms) until it returns a result.
    function search(start, goal, blocked) {
        let sy = null;
        for (let dy = 0; dy >= -6 && sy === null; dy--) {
            for (const pair of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
                // not "const [a, b] of": Rhino repeats the first pair
                const ox = pair[0];
                const oz = pair[1];
                const x = Math.floor(start.x) + ox;
                const z = Math.floor(start.z) + oz;
                const y = Math.floor(start.y + 0.01) + dy;
                const fy = standY(x, y, z);
                if (fy !== null) {
                    sy = { x, y, z, fy, key: x + ',' + y + ',' + z, state: 'start', over: 0, g: 0, parent: null, move: 'start', dx: 0, dz: 0 };
                    break;
                }
            }
        }
        const radius = goal.radius || 0.8;
        const h = (n) => (Math.hypot(n.x + 0.5 - goal.x, n.z + 0.5 - goal.z) + Math.abs(n.fy - goal.y)) * COST_WALK * 1.3;
        const heap = [];
        const best = new Map();
        const closed = new Set();
        const push = (n) => {
            heap.push(n);
            let i = heap.length - 1;
            while (i > 0) {
                const p = (i - 1) >> 1;
                if (heap[p].f <= heap[i].f) break;
                const t = heap[p];
                heap[p] = heap[i];
                heap[i] = t;
                i = p;
            }
        };
        const pop = () => {
            const top = heap[0];
            const last = heap.pop();
            if (heap.length) {
                heap[0] = last;
                let i = 0;
                for (;;) {
                    let c = i * 2 + 1;
                    if (c >= heap.length) break;
                    if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++;
                    if (heap[i].f <= heap[c].f) break;
                    const t = heap[c];
                    heap[c] = heap[i];
                    heap[i] = t;
                    i = c;
                }
            }
            return top;
        };
        const path = (n, complete) => {
            const nodes = [];
            for (; n; n = n.parent) nodes.unshift(n);
            return { done: true, complete, path: nodes };
        };
        let closest = null;
        let expanded = 0;
        if (sy) {
            sy.f = h(sy);
            push(sy);
            best.set(sy.state, 0);
        }
        return {
            step(budgetMs) {
                const end = Date.now() + budgetMs;
                while (heap.length && expanded < 6000) {
                    const n = pop();
                    if (closed.has(n.state)) continue;
                    closed.add(n.state);
                    expanded++;
                    if (Math.hypot(n.x + 0.5 - goal.x, n.z + 0.5 - goal.z) <= radius && Math.abs(n.fy - goal.y) <= 1.2) return path(n, true);
                    const next = neighbors(n, blocked);
                    // A partial path may only end somewhere that leads on.
                    if (next.some((m) => !closed.has(m.state)) && (!closest || h(n) < h(closest))) closest = n;
                    for (const m of next) {
                        const g = n.g + m.cost;
                        if (closed.has(m.state) || (best.has(m.state) && best.get(m.state) <= g)) continue;
                        best.set(m.state, g);
                        m.g = g;
                        m.f = g + h(m);
                        m.parent = n;
                        m.dx = m.x - n.x;
                        m.dz = m.z - n.z;
                        push(m);
                    }
                    if (Date.now() >= end) return { done: false };
                }
                if (closest && closest.parent) return path(closest, false);
                return { done: true, complete: false, path: [] };
            },
        };
    }

    return { search, standY, clear, neighbors, running, standing };
}

const turnTo = (dx, dz) => -Math.atan2(dx, dz) * (180 / Math.PI);
const angleGap = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

// The keys that push along world direction (x, z) while the camera points at yaw.
function keysToward(keys, yaw, x, z) {
    const rel = ((((turnTo(x, z) - yaw) % 360) + 540) % 360) - 180;
    keys.w = Math.abs(rel) <= 67.5;
    keys.s = Math.abs(rel) >= 112.5;
    keys.a = rel <= -22.5 && rel >= -157.5;
    keys.d = rel >= 22.5 && rel <= 157.5;
}

// How far along (ux, uz) from (cx, cz) the player comes down on height fy, running forward and, with jump, leaving the ground this tick.
function landing(p, cx, cz, ux, uz, fy, jump) {
    let a = (p.x - cx) * ux + (p.z - cz) * uz;
    let v = p.vx * ux + p.vz * uz;
    let y = p.y;
    let vy = jump ? 0.42 : p.vy;
    for (let t = 0; t < 40; t++) {
        const ground = jump && t === 0;
        if (vy < 0 && y + vy <= fy) return a;
        v += ground ? 0.3274 : 0.0255;
        a += v;
        y += vy;
        v *= ground ? 0.546 : 0.91;
        vy = (vy - 0.08) * 0.98;
    }
    return a;
}

// One tick of following the path edge from -> to. p = {x, y, z, vx, vy, vz, yaw, ground, fluid}.
// state carries {i, backed} between ticks. Returns {yaw, keys, arrived}.
export function steer(state, p, from, to, last, world) {
    const dx = to.x + 0.5 - p.x;
    const dz = to.z + 0.5 - p.z;
    const dist = Math.hypot(dx, dz);
    const speed = Math.hypot(p.vx, p.vz);
    const jumping = to.move !== 'walk' && to.move !== 'drop' && to.move !== 'start';
    const landed = p.ground || p.fluid;
    const keys = { w: false, a: false, s: false, d: false, space: false, shift: false, sprint: false };
    // Look along the planned edge: it does not flip when the player passes over the target.
    const along = turnTo(to.x - from.x, to.z - from.z);
    let yaw = dist > 1.2 ? turnTo(dx, dz) : along;

    // The tick of landing still slides on, up to a quarter block past the edge, and a chained jump may start from there.
    const onward = state.path && state.path[state.i + 1] && state.path[state.i + 1].move === 'chain';
    const reached = landed && dist < (to.move === 'walk' ? 0.55 : onward ? 1.1 : 0.7) && Math.abs(p.y - to.fy) < 0.7;
    // The last spot must be stopped on, not slid across.
    if (reached && (!last || speed < 0.08)) return { yaw, keys, arrived: true };
    if (reached) {
        keys.shift = true;
        return { yaw, keys, arrived: false };
    }

    const next = state.path && state.path[state.i + 1];
    if (!landed) {
        // The next jump follows straight on, or this is the hop that leads up to one: come down near the far edge with space held.
        const hop = to.move === 'hop' && state.hopped === state.i && state.chained !== state.i;
        const ahead = hop ? to : next && next.move === 'chain' ? next : null;
        if (ahead && ahead !== to ? p.vy < 0.2 : hop) {
            const base = hop ? from : to;
            const len = Math.hypot(ahead.x - base.x, ahead.z - base.z);
            const ux = (ahead.x - base.x) / len;
            const uz = (ahead.z - base.z) / len;
            const edge = 0.5 / Math.max(Math.abs(ux), Math.abs(uz));
            const over = landing(p, base.x + 0.5, base.z + 0.5, ux, uz, base.fy, false) - edge;
            const side = (p.x - base.x - 0.5) * -uz + (p.z - base.z - 0.5) * ux;
            const drift = (p.vx * -uz + p.vz * ux) * 5 + side;
            const along2 = over > 0.24 ? -1 : 1;
            keysToward(keys, p.yaw, ux * along2 + uz * Math.max(-1, Math.min(1, drift * 3)), uz * along2 - ux * Math.max(-1, Math.min(1, drift * 3)));
            keys.space = p.vy < 0;
            if (p.vy < 0 && p.y + p.vy * 2 < base.fy + 0.1) keys.w = true;
            if (keys.w) keys.s = false;
            keys.sprint = keys.w;
            return { yaw: turnTo(ux, uz), keys, arrived: false };
        }
        // Where would we come down with no more input? Push towards whatever is left over.
        let y = p.y;
        let vy = p.vy;
        let n = 0;
        while (n < 30 && (vy > 0 || y > to.fy)) {
            y += vy;
            vy = (vy - 0.08) * 0.98;
            n++;
        }
        const glide = (1 - Math.pow(0.91, n)) / 0.09;
        const ex = dx - p.vx * glide;
        const ez = dz - p.vz * glide;
        if (Math.hypot(ex, ez) > 0.12) keysToward(keys, p.yaw, ex, ez);
        keys.sprint = keys.w;
        return { yaw, keys, arrived: false };
    }

    const under = (x, z) => world.info(Math.floor(x), Math.floor(p.y - 0.1), Math.floor(z)).h > 0;
    const supported = (x, z) => [-0.29, 0.29].some((ox) => [-0.29, 0.29].some((oz) => under(x + ox, z + oz)));

    const len = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    const ux = (to.x - from.x) / len;
    const uz = (to.z - from.z) / len;
    const edge = 0.5 / Math.max(Math.abs(ux), Math.abs(uz));
    // Out of the jump before, straight into the next.
    if ((to.move === 'chain' || (to.move === 'hop' && state.hopped === state.i)) && state.chained !== state.i) {
        state.chained = state.i;
        if (landing(p, from.x + 0.5, from.z + 0.5, ux, uz, to.fy, true) > len - edge - 0.3) {
            keys.w = keys.sprint = keys.space = true;
            return { yaw: along, keys, arrived: false };
        }
        if (to.move === 'hop') state.hopped = state.backed = -1; // too short: once more from the back
    }

    // A running jump was planned with momentum: step back along the jump line first.
    const back = to.back || 0.45; // a chained jump that lost its rhythm starts over from its own block
    if ((to.move === 'runjump' || to.move === 'hop' || to.move === 'chain') && state.backed !== state.i) {
        const bx = from.x + 0.5 - ux * back - p.x;
        const bz = from.z + 0.5 - uz * back - p.z;
        if (Math.hypot(bx, bz) > (back < 1 ? 0.12 : 0.3)) {
            keysToward(keys, p.yaw, bx, bz);
            if (back < 1 || !supported(p.x + p.vx * 3, p.z + p.vz * 3)) keys.shift = true;
            return { yaw: along, keys, arrived: false };
        }
        state.backed = state.i;
    }

    if (jumping) {
        yaw = turnTo(dx, dz);
        // Sneak while turning: it stops us sliding off the block.
        if (angleGap(yaw, p.yaw) > 8) {
            keys.shift = true;
            return { yaw, keys, arrived: false };
        }
        keys.w = true;
        keys.sprint = true;
        if (to.move === 'hop') {
            // The hop must end near the edge: go as soon as it reaches that far.
            if (landing(p, from.x + 0.5, from.z + 0.5, ux, uz, from.fy, true) - edge > 0.1) {
                keys.space = true;
                state.hopped = state.i;
                state.chained = -1;
            }
            return { yaw, keys, arrived: false };
        }
        // Jump shortly before the ground runs out. Two ticks early survives a late key press, if the jump can spare them.
        const spare = landing(p, from.x + 0.5, from.z + 0.5, ux, uz, to.fy, true) > len - edge - 0.15;
        const lead = Math.max(0.2, speed * (spare ? 2 : 1) + (spare ? 0 : 0.1274));
        const stepUp = to.fy > from.fy + 0.6 && Math.hypot(to.x - from.x, to.z - from.z) < 1.6;
        keys.space = !supported(p.x + (dx / dist) * lead, p.z + (dz / dist) * lead) || (stepUp && dist < 1.3);
    } else {
        // Cancel the sideways part of our momentum so corners are not overshot.
        const tx = dx / (dist || 1) * 0.25 - p.vx;
        const tz = dz / (dist || 1) * 0.25 - p.vz;
        keysToward(keys, p.yaw, tx, tz);
        keys.sprint = keys.w && angleGap(turnTo(dx, dz), p.yaw) < 30 && (!last || dist > 1.5);
        keys.shift = to.move !== 'drop' && !supported(p.x + p.vx * 2, p.z + p.vz * 2);
        if (keys.shift) keys.sprint = false;
    }
    if (p.fluid && to.fy >= p.y - 0.2) keys.space = true;
    return { yaw, keys, arrived: false };
}
