// Port of AvalancheHandler.java: get under the nearest overhead slab, sneak-brake there, and knock away
// anyone in melee range. The original path executor is replaced by the Canorus pathfinder.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';
import { bandKeys, deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const isSlab = (b) => b.endsWith('_slab') || b.endsWith('_stairs');

function findSlab(k, m) {
    const px = Math.floor(m.x);
    const py = Math.floor(m.y);
    const pz = Math.floor(m.z);
    let best = null;
    let bestD = Infinity;
    for (let y = py + 2; y <= py + 5; y++) {
        for (let x = px - 20; x <= px + 20; x++) {
            for (let z = pz - 20; z <= pz + 20; z++) {
                const d = Math.hypot(x + 0.5 - m.x, z + 0.5 - m.z);
                if (d < bestD && isSlab(k.block(x, y, z)) && k.passable(x, py, z) && k.passable(x, py + 1, z)) {
                    bestD = d;
                    best = { x: x + 0.5, y: py, z: z + 0.5 };
                }
            }
        }
    }
    return best;
}

function underIt(k, m, t) {
    if (Math.floor(m.x) !== Math.floor(t.x) || Math.floor(m.z) !== Math.floor(t.z) || Math.hypot(t.x - m.x, t.z - m.z) > 0.35) return false;
    for (let y = Math.floor(m.y) + 2; y <= Math.floor(m.y) + 5; y++) if (isSlab(k.block(Math.floor(m.x), y, Math.floor(m.z)))) return true;
    return false;
}

export const avalancheGame = {
    names: ['avalanche'],
    start: (k, s) => {
        s.slab = null;
        s.look = null;
        s.nextHit = 0;
        s.camera = createCamera('FAST_TRACK');
    },
    frame: (k, s) => {
        if (k.pathing() || !s.look) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        if (!s.slab || k.tick % 10 === 0) {
            const next = findSlab(k, m);
            if (!next) s.slab = null;
            else if (!s.slab || Math.hypot(s.slab.x - next.x, s.slab.z - next.z) > 1) s.slab = next;
        }
        s.look = null;
        if (!s.slab) return k.keys({});

        const distance = Math.hypot(s.slab.x - m.x, s.slab.z - m.z);
        const speed = Math.hypot(m.vx, m.vz);
        if (distance > 2.2) return k.go(s.slab, { parkour: false });
        if (k.pathing()) k.stopPath();

        const under = underIt(k, m, s.slab);
        let keys = {};
        if (!under || distance > 0.12) {
            const heading = yawTo(s.slab.x - m.x, s.slab.z - m.z);
            keys = Object.assign(bandKeys(wrap(heading - m.yaw)), { shift: under || distance <= 0.5 });
            if (!under) s.look = { yaw: heading, pitch: 4 };
        } else keys = { shift: speed > 0.02 };
        k.keys(keys);

        if (!under || distance > 0.55) return;
        // Never chase: only players already within knock-away range.
        const enemy = pick(k.players(), (p) => {
            const d = Math.hypot(p.x - m.x, p.z - m.z);
            return d < 3.75 && Math.abs(p.y - m.y) <= 2.2 ? -d : null;
        });
        if (!enemy) return;
        const flat = Math.hypot(enemy.x - m.x, enemy.z - m.z);
        const dy = enemy.y + 1.05 - (m.y + 1.62);
        const yaw = yawTo(enemy.x - m.x, enemy.z - m.z);
        const pitch = Math.max(-55, Math.min(55, -deg(Math.atan2(dy, Math.max(0.25, flat)))));
        s.look = { yaw, pitch };
        const aligned = Math.abs(wrap(yaw - m.yaw)) <= 26 && Math.abs(pitch - m.pitch) <= 28;
        if (flat <= S.meleeReach && Math.hypot(flat, dy) <= 3.7 && aligned && Date.now() >= s.nextHit) {
            k.click();
            s.nextHit = Date.now() + S.meleeDelay + Math.random() * 70;
        }
    },
};
