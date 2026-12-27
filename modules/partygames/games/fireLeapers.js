// Port of FireLeapersHandler.java: group flame particles into waves along X, measure each wave's speed and
// jump so the apex meets it, allowing for jump boost.

import { S } from '../mod/settings';
import { liveEffects } from '../../../navigation/ParkourService';

const COSMETIC = /heart|note|villager|spell|effect|slime|water|portal|enchant|block|barrier|drip|snow/;

export function jumpLeadMs(boost) {
    let vy = 0.42 + 0.1 * Math.max(0, boost);
    let y = 0;
    let clear = 3;
    let apex = 5;
    let cleared = false;
    for (let t = 1; t <= 30; t++) {
        y += vy;
        if (!cleared && y >= 1.15) {
            clear = t;
            cleared = true;
        }
        const next = (vy - 0.08) * 0.98;
        if (vy > 0 && next <= 0) {
            apex = t;
            break;
        }
        vy = next;
    }
    return Math.max(clear * 50 + 85, apex * 50 * 0.65) + 40;
}

// How long a jump lasts.
export function airMs(boost) {
    let vy = 0.42 + 0.1 * Math.max(0, boost);
    let y = 0;
    let t = 0;
    do {
        y += vy;
        vy = (vy - 0.08) * 0.98;
        t++;
    } while (y > 0 && t < 60);
    return t * 50;
}

const behind = (s, x, px) => (s.dir === 1 ? x <= px + 0.35 : s.dir === -1 ? x >= px - 0.35 : false);

function feed(s, x, z, distance, now) {
    const wave = s.waves.find((w) => Math.abs(w.x - x) < 3.8);
    if (!wave) {
        if (distance >= 0.5 && distance < 28 && s.waves.length < 4) {
            s.waves.push({ x, first: distance, dist: distance, born: now, seen: now, at: now, sample: distance, speed: 0.008, count: 1, minZ: z, maxZ: z, jumped: false });
        }
        return;
    }
    wave.x = wave.x * 0.45 + x * 0.55;
    wave.minZ = Math.min(wave.minZ, z);
    wave.maxZ = Math.max(wave.maxZ, z);
    wave.count++;
    wave.seen = now;
    wave.dist = Math.min(wave.dist, distance);
    if (now - wave.at < 45) return;
    const instant = (wave.sample - wave.dist) / (now - wave.at);
    if (instant > 0.002 && instant < 0.08) wave.speed = wave.count <= 4 ? instant : wave.speed * 0.45 + instant * 0.55;
    if (now - wave.born >= 100) {
        const average = (wave.first - wave.dist) / (now - wave.born);
        if (average > 0.002 && average < 0.08) wave.speed = wave.speed * 0.65 + average * 0.35;
    }
    wave.sample = wave.dist;
    wave.at = now;
}

export const fireLeapersGame = {
    names: ['fire leapers'],
    start: (k, s) => {
        s.waves = [];
        s.dir = 0;
        s.jumpedAt = 0;
        s.landedAt = 0;
        s.wasGround = true;
        s.triggered = false;
        s.others = [];
    },
    particle: (k, s, p) => {
        if (p.x === undefined || COSMETIC.test(String(p.particleType).toLowerCase())) return;
        const m = k.me();
        if (s.dir === 0 && Math.abs(p.x - m.x) > 4.5) s.dir = p.x > m.x ? 1 : -1;
        if (behind(s, p.x, m.x) || Math.abs(p.y - m.y) > 2.2) return;
        if (Math.hypot(p.x - m.x, p.z - m.z) < 0.65) return;
        // Ignore other players' cosmetic trails.
        if (s.others.some((o) => Math.hypot(p.x - o.x, p.z - o.z) < 2.5 && Math.abs(p.y - o.y) < 2.5)) return;
        const distance = Math.abs(p.x - m.x);
        if (distance >= 0.35 && distance <= 28) feed(s, p.x, p.z, distance, Date.now());
    },
    tick: (k, s) => {
        const m = k.me();
        const now = Date.now();
        if (k.tick % 10 === 1) s.others = k.players();
        if (s.dir === 0) {
            const pit = (dx) => {
                const b = k.block(Math.floor(m.x + dx), Math.floor(m.y - 4), Math.floor(m.z));
                return b === 'lava' || b === 'air';
            };
            if (pit(8) && !pit(-8)) s.dir = 1;
            else if (pit(-8) && !pit(8)) s.dir = -1;
        }
        if (m.ground && !s.wasGround) {
            s.landedAt = now;
            s.waves = s.waves.filter((w) => !w.jumped);
        }
        s.wasGround = m.ground;
        if (m.ground && now - s.jumpedAt > 500 && now - s.landedAt >= 50) s.triggered = false;

        for (let i = 0; i < s.waves.length; i++) {
            for (let j = s.waves.length - 1; j > i; j--) {
                const a = s.waves[i];
                const b = s.waves[j];
                if (Math.abs(a.x - b.x) >= 3.8) continue;
                a.x = (a.x * a.count + b.x * b.count) / (a.count + b.count);
                a.first = Math.max(a.first, b.first);
                a.born = Math.min(a.born, b.born);
                a.minZ = Math.min(a.minZ, b.minZ);
                a.maxZ = Math.max(a.maxZ, b.maxZ);
                a.count += b.count;
                a.seen = Math.max(a.seen, b.seen);
                a.dist = Math.min(a.dist, b.dist);
                a.speed = Math.max(a.speed, b.speed);
                a.jumped = a.jumped || b.jumped;
                s.waves.splice(j, 1);
            }
        }
        s.waves = s.waves.filter((w) => now - w.seen <= 220 && !behind(s, w.x, m.x));
        if (!m.ground) return k.keys({});

        const lead = jumpLeadMs(liveEffects().jump) + S.fireOffset;
        const due =
            !s.triggered &&
            s.waves.some((w) => {
                if (w.jumped || w.count < 4 || w.maxZ - w.minZ < 2.2) return false;
                const d = Math.abs(w.x - m.x);
                if (w.first < 3 || w.first - d < 0.65 || w.speed <= 0.002) return false;
                const speed = Math.max(0.005, w.speed);
                return d >= 0.55 && ((d / speed <= lead && d / speed >= 35) || d <= Math.max(1.55, Math.min(12.5, speed * lead)));
            });
        let jump = false;
        if (due && now - s.jumpedAt > 500 && now - s.landedAt >= 50) {
            jump = true;
            s.jumpedAt = now;
            s.triggered = true;
            s.waves.forEach((w) => {
                // Only what arrives before we are down again: jump boost makes that a second, and the next wave still needs its own jump.
                if (Math.abs(w.x - m.x) / Math.max(0.005, w.speed) <= airMs(liveEffects().jump)) w.jumped = true;
            });
        }
        k.keys({ space: jump });
    },
};
