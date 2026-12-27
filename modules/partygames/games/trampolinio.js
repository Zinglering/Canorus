// Port of TrampolinioHandler.java: farm yellow (+3) clusters, grab a booster only when it is right
// beside us, and once launched above Y 50 line up on red (+10). Steering is air control only, never jump.

import { yawTo } from '../logic';

const RED_MIN_Y = 50;
const BOOSTER_RANGE = 3;

function classify(k, e) {
    let tag = e.name.toLowerCase();
    if (e.type === 'armor_stand') {
        tag += ' ' + k.helmet(e).reg + ' ' + String(e.mc.getMainHandItem().getItem());
    } else if (e.type === 'item') {
        tag += ' ' + String(e.mc.getItem().getItem());
    } else if (e.type !== 'falling_block' && !e.type.endsWith('_display')) {
        return null;
    }
    if (/cobweb|boost/.test(tag)) return 'booster';
    if (/red_wool|\+10\b/.test(tag)) return 'red';
    if (/yellow_wool|\+3\b/.test(tag)) return 'yellow';
    if (/lime_wool|green_wool|\+1\b/.test(tag)) return 'green';
    return null;
}

export const trampolinioGame = {
    names: ['trampolinio'],
    start: (k, s) => {
        s.centre = null;
        s.logged = false;
    },
    tick: (k, s) => {
        const m = k.me();
        const targets = [];
        let booster = null;
        k.entities().forEach((e) => {
            if (e.type === 'player' || Math.hypot(e.x - m.x, e.z - m.z) > 36 || Math.abs(e.y - m.y) > 34) return;
            const kind = classify(k, e);
            if (!kind) return;
            // A helmet sits about 1.4 above the armour stand's feet.
            const t = { x: e.x, y: e.y + (e.type === 'armor_stand' ? 1.4 : 0.2), z: e.z, kind };
            if (kind === 'booster') booster = t;
            else if (!targets.some((o) => o.kind === kind && Math.hypot(o.x - t.x, o.z - t.z) < 0.85 && Math.abs(o.y - t.y) < 2.2)) targets.push(t);
        });

        // One dump of what is floating, so the classification can be checked against the real game.
        if (!s.logged && k.tick % 20 === 0) {
            s.logged = true;
            const seen = k.entities().filter((e) => e.type !== 'player').slice(0, 40);
            const rows = seen.map((e) => [e.type, e.name, k.helmet(e).reg, classify(k, e), Math.round(e.x - m.x), Math.round(e.y - m.y), Math.round(e.z - m.z)]);
            FileLib.append('Canorus', 'dumps/partygames.txt', JSON.stringify({ game: 'trampolinio', y: Math.round(m.y), rows }) + '\n');
        }

        if (targets.length >= 3) {
            const cx = targets.reduce((a, t) => a + t.x, 0) / targets.length;
            const cz = targets.reduce((a, t) => a + t.z, 0) / targets.length;
            s.centre = s.centre ? { x: s.centre.x * 0.85 + cx * 0.15, z: s.centre.z * 0.85 + cz * 0.15 } : { x: cx, z: cz };
        }

        const flat = (t) => Math.hypot(t.x - m.x, t.z - m.z);
        const boosted = m.y > RED_MIN_Y;
        const yellow = (descending) => {
            let best = null;
            let score = -Infinity;
            targets.forEach((t) => {
                if (t.kind !== 'yellow') return;
                const cluster = targets.filter((o) => o !== t && o.kind === 'yellow' && Math.hypot(o.x - t.x, o.z - t.z) <= 4.5).length;
                const value = 60 + cluster * 10 - flat(t) * 2.2 + (descending && m.y >= t.y - 0.5 ? 12 : 0);
                if (value > score) {
                    score = value;
                    best = t;
                }
            });
            return best;
        };

        let target = null;
        if (boosted) {
            const reds = targets.filter((t) => t.kind === 'red' && !(m.vy < -0.25 && m.y < t.y - 2));
            target = reds.sort((a, b) => flat(a) - flat(b))[0] || yellow(true);
        } else if (booster && flat(booster) <= BOOSTER_RANGE) target = booster;
        else target = yellow(false);

        const dest = target || (s.centre && { x: s.centre.x, y: m.y + 1.5, z: s.centre.z });
        if (!dest) return k.keys({});
        const precise = !!target && target.kind === 'red';
        const horizontal = flat(dest);
        if (horizontal > 0.4) {
            const pitch = -Math.atan2(dest.y - (m.y + 1.62), Math.max(0.8, horizontal)) * (180 / Math.PI);
            k.aim(yawTo(dest.x - m.x, dest.z - m.z), Math.max(-40, Math.min(35, pitch)), 30);
        }

        // Steer towards the target minus our own momentum, so we stop on it instead of sailing past.
        const damp = precise ? (horizontal < 5 ? 3.2 : 1.4) : horizontal < 4.5 ? 2.2 : 0.7;
        let x = dest.x - m.x - m.vx * damp;
        let z = dest.z - m.z - m.vz * damp;
        // Do not rise into someone above us on a yellow.
        if (target && target.kind === 'yellow' && m.vy > -0.15) {
            k.players().forEach((p) => {
                const up = p.y - m.y;
                const d = Math.hypot(m.x - p.x, m.z - p.z);
                if (up > 0.3 && up < 6 && d < 2.2 && d > 0.05) {
                    x += ((m.x - p.x) / d) * (2.2 - d) * 1.4;
                    z += ((m.z - p.z) / d) * (2.2 - d) * 1.4;
                }
            });
        }
        const mag = Math.hypot(x, z);
        if (mag < (precise ? 0.12 : 0.18) && horizontal < (precise ? 0.28 : 0.45)) return k.keys({});

        const r = (m.yaw * Math.PI) / 180;
        const fwd = (-Math.sin(r) * x + Math.cos(r) * z) / Math.max(1e-4, mag);
        const right = (-Math.cos(r) * x - Math.sin(r) * z) / Math.max(1e-4, mag);
        const keys = {
            w: fwd > 0.15,
            s: precise ? fwd < -0.22 && horizontal < 4 : fwd < -0.35 && horizontal < 2.5,
            d: right > (precise ? 0.18 : 0.22),
            a: right < (precise ? -0.18 : -0.22),
        };
        if (!keys.w && !keys.s && !keys.d && !keys.a) keys[right >= 0 ? 'd' : 'a'] = true;
        keys.sprint = keys.w && !keys.s && horizontal > (precise ? 2.6 : 2);
        k.keys(keys);
    },
};
