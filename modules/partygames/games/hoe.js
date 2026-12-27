// Port of HoeHoeHoeHandler.java, with its tuning. One change: it only clicks when the crosshair is
// really on a claimable tile, so the server never rejects a click.

import { getRawPlayer } from '../../../core/Compat';
import { yawTo } from '../logic';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const NEUTRAL = ['grass_block', 'dirt', 'coarse_dirt', 'podzol', 'mycelium'];
const COLORS = ['light blue', 'light gray', 'lime', 'orange', 'red', 'blue', 'yellow', 'green', 'purple', 'cyan', 'pink', 'magenta', 'black', 'white', 'gray', 'brown'];
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

// "You can only hoe next to ORANGE wool!" / "YOU ARE LIME!" -> "orange_wool"
function parseColor(text) {
    const m = String(text).toLowerCase().match(/(?:you are|hoe next to|your colou?r is|team:?)\s+(.*)/);
    const color = m && COLORS.find((c) => m[1].startsWith(c));
    return color ? color.replace(' ', '_') + '_wool' : null;
}

export const hoeGame = {
    names: ['hoe hoe hoe'],
    start: (k, s) => {
        s.color = null;
        s.blacklist = new Map();
        s.attempts = 0;
    },
    chat: (k, s, message) => {
        s.color = parseColor(message) || s.color;
    },
    tick: (k, s) => {
        if (!k.hold((i) => i.endsWith('_hoe'))) return k.keys({}); // countdown: no hoe yet
        const m = k.me();
        const y = Math.floor(m.y - 0.2);
        const px = Math.floor(m.x);
        const pz = Math.floor(m.z);
        const key = (x, z) => x + ',' + z;
        if (!s.color && s.clicked) {
            const n = k.block(s.clicked.x, y, s.clicked.z);
            if (n.endsWith('_wool')) s.color = n;
        }
        const passable = (x, z) => !k.solid(x, y + 1, z) && !k.solid(x, y + 2, z);
        const neutral = (x, z) => NEUTRAL.includes(k.block(x, y, z)) && passable(x, z);

        // The 65x65 grid is only rescanned a few times a second.
        if (k.tick % 4 === 0 || !s.neutral) {
            s.neutral = [];
            s.friendly = [];
            for (let x = px - 32; x <= px + 32; x++) {
                for (let z = pz - 32; z <= pz + 32; z++) {
                    const n = k.block(x, y, z);
                    if (n === s.color) s.friendly.push({ x, z });
                    else if (NEUTRAL.includes(n) && passable(x, z)) s.neutral.push({ x, z });
                }
            }
        }
        const now = Date.now();
        const flat = (p) => Math.hypot(p.x + 0.5 - m.x, p.z + 0.5 - m.z);
        const reach = (p) => Math.hypot(p.x + 0.5 - m.x, y + 0.5 - (m.y + 1.62), p.z + 0.5 - m.z);
        const angleTo = (p) => yawTo(p.x + 0.5 - m.x, p.z + 0.5 - m.z);
        const nearestOf = (list) => list.reduce((best, p) => (!best || flat(p) < flat(best) ? p : best), null);

        let target = null;
        let waypoint = null;
        let candidates = [];
        if (!s.friendly.length) {
            // Opening stake: under the feet, else the closest free tile.
            target = waypoint = neutral(px, pz) ? { x: px, z: pz } : nearestOf(s.neutral);
            candidates = target ? [target] : [];
        } else {
            const seen = new Set();
            s.friendly.forEach((f) =>
                DIRS.forEach(([ox, oz]) => {
                    const x = f.x + ox;
                    const z = f.z + oz;
                    if (seen.has(key(x, z))) return;
                    seen.add(key(x, z));
                    if (neutral(x, z)) candidates.push({ x, z });
                })
            );
            if (!candidates.length) return k.keys({}); // walled in or nothing left
            const open = candidates.filter((c) => !(s.blacklist.get(key(c.x, c.z)) > now));
            const valid = open.length ? open : candidates;

            // Where to run: 3.5 to 7.5 blocks out, away from our own land, where free tiles are dense.
            const move = () => {
                const cx = s.friendly.reduce((a, f) => a + f.x, 0) / s.friendly.length;
                const cz = s.friendly.reduce((a, f) => a + f.z, 0) / s.friendly.length;
                let best = null;
                let score = -Infinity;
                valid.forEach((c) => {
                    const d = flat(c);
                    const distance = d >= 3.5 && d <= 7.5 ? 50 - Math.abs(d - 5) * 5 : d > 7.5 ? 20 - (d - 7.5) * 2 : d * 5;
                    let dense = 0;
                    for (let i = 0; i < s.neutral.length && dense < 30; i++) {
                        if (Math.abs(s.neutral[i].x - c.x) <= 6 && Math.abs(s.neutral[i].z - c.z) <= 6) dense++;
                    }
                    const value = distance + Math.hypot(c.x - cx, c.z - cz) * 2.5 + dense * 1.5;
                    if (value > score) {
                        score = value;
                        best = c;
                    }
                });
                return best;
            };

            const enemy = k.players().reduce((best, p) => (k.dist(p) < 25 && (!best || k.dist(p) < k.dist(best)) ? p : best), null);
            const from = (p, c) => Math.hypot(c.x + 0.5 - p.x, c.z + 0.5 - p.z);
            if (enemy && from(enemy, { x: px, z: pz }) >= 3 && from(enemy, { x: px, z: pz }) <= 18) {
                // Cut the rival off if we can win the race there, else pivot away.
                let cut = null;
                let utility = -Infinity;
                valid.forEach((c) => {
                    const mine = flat(c);
                    const theirs = from(enemy, c);
                    const value = (mine < theirs - 0.5 ? (16 - theirs) * 3 : -30) - mine * 1.5;
                    if (value > utility) {
                        utility = value;
                        cut = c;
                    }
                });
                waypoint = cut && flat(cut) < from(enemy, cut) - 0.5 ? cut : move();
            } else {
                if (!s.waypoint || flat(s.waypoint) <= 1.8 || ++s.repath >= 20) {
                    s.waypoint = move();
                    s.repath = 0;
                }
                waypoint = s.waypoint;
            }

            // What to click: in reach, close to where we already look and where we are heading.
            let score = -Infinity;
            valid.forEach((c) => {
                if (reach(c) > 3.5) return;
                const yaw = angleTo(c);
                let value = 70 - Math.abs(wrap(yaw - m.yaw));
                if (waypoint) value += (45 - Math.abs(wrap(yaw - angleTo(waypoint)))) * 0.5;
                if (flat(c) >= 0.9 && flat(c) <= 2.8) value += 30;
                if (value > score) {
                    score = value;
                    target = c;
                }
            });
        }

        // A tile that does not take for 15 ticks is skipped for a while.
        if (target) {
            const k2 = key(target.x, target.z);
            if (k2 === s.last) {
                if (++s.attempts > 15) {
                    s.blacklist.set(k2, now + 3500);
                    s.attempts = 0;
                    target = null;
                }
            } else {
                s.last = k2;
                s.attempts = 0;
            }
        }

        const nav = target && reach(target) > 2.2 ? target : waypoint || target;
        if (!nav) return k.keys({});

        // Camera on the tile; keys move towards the waypoint independently of where we look.
        const moveYaw = angleTo(nav);
        if (target) {
            const d = flat(target);
            const pitch = -Math.atan2(y + 1 - (m.y + 1.62), Math.max(0.4, d)) * (180 / Math.PI);
            k.aim(angleTo(target), Math.max(28, Math.min(85, pitch)), 30);
        } else k.aim(moveYaw, 32, 18);

        const rel = wrap(moveYaw - m.yaw);
        const side = Math.abs(rel);
        const forward = side <= 70;
        k.keys({
            w: forward,
            s: side > 115,
            d: rel > 25 && rel <= 115,
            a: rel < -25 && rel >= -115,
            sprint: forward,
        });

        if (target && k.tick % 2 === 0) {
            const hit = getRawPlayer().pick(3.8, 1, false);
            if (!hit || String(hit.getType()) !== 'BLOCK') return;
            const pos = hit.getBlockPos();
            const x = Number(pos.getX());
            const z = Number(pos.getZ());
            if (Number(pos.getY()) === y && candidates.some((c) => c.x === x && c.z === z)) {
                s.clicked = { x, z };
                k.rightClick();
            }
        }
    },
};
