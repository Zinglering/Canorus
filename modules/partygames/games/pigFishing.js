// Port of PigFishingHandler.java: stand on a redstone lamp, then cast at the nearest visible pig with
// lead, and reel after the bobber has had time to hook it.

import { S } from '../mod/settings';
import { getRawPlayer } from '../../../core/Compat';
import { createCamera } from '../mod/camera';
import { pick, wrap } from '../mod/util';
import { aimAt, PROJECTILES, yawTo } from '../logic';

const hooked = () => !!getRawPlayer().fishing;

function findLamp(k, m) {
    return k.nearest(
        k.find((n) => n === 'redstone_lamp', 6, 2, 2)
            .filter((p) => k.passable(p.x, p.y + 1, p.z))
            .map((p) => ({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }))
    );
}

export const pigFishingGame = {
    names: ['pig fishing'],
    start: (k, s) => {
        s.placed = false;
        s.lamp = null;
        s.state = 'ready';
        s.cast = s.hook = s.reel = 0;
        s.flight = 8;
        s.look = null;
        s.camera = createCamera('FAST_TRACK');
    },
    frame: (k, s) => {
        if (!s.look || !s.placed) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        const t = k.tick;
        if (!s.placed) {
            if (k.block(Math.floor(m.x), Math.floor(m.y - 0.2), Math.floor(m.z)) === 'redstone_lamp') s.placed = true;
            else if (s.lamp && Math.hypot(m.x - s.lamp.x, m.z - s.lamp.z) <= 0.4) s.placed = true;
            else {
                if (!s.lamp || t % 20 === 0) {
                    const r = (m.yaw * Math.PI) / 180;
                    // No lamp found: step 2.5 ahead, as the original does.
                    s.lamp = findLamp(k, m) || s.lamp || { x: Math.floor(m.x - Math.sin(r) * 2.5) + 0.5, y: m.y, z: Math.floor(m.z + Math.cos(r) * 2.5) + 0.5 };
                }
                if (Math.hypot(m.x - s.lamp.x, m.z - s.lamp.z) > 2) return k.go(s.lamp, { parkour: false });
                return k.settle(s.lamp.x, s.lamp.z);
            }
        }
        k.keys({});
        k.hold((i) => i === 'fishing_rod');

        if (s.state !== 'ready' && t - s.cast > S.pigReel + 27) {
            k.use();
            s.state = 'ready';
            return;
        }
        if (s.state === 'cooldown') {
            if (t - s.reel >= 4) s.state = 'ready';
            return;
        }
        if (s.state === 'cast') {
            if (t - s.cast >= s.flight || hooked()) {
                s.state = 'hooked';
                s.hook = t;
            }
            return;
        }
        if (s.state === 'hooked') {
            if (t - s.hook >= S.pigReel) {
                k.use();
                s.state = 'cooldown';
                s.reel = t;
            }
            return;
        }
        const eye = k.eye();
        const chest = (p) => ({ x: p.x, y: p.y + 0.45, z: p.z });
        const pig = pick(k.entities('pig'), (p) => {
            const d = Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
            return d <= 23 && k.clearLine(eye, chest(p)) ? -d : null;
        });
        s.look = null;
        if (!pig) return;
        const aim = aimAt(eye, chest(pig), pig.vel, PROJECTILES.bobber);
        s.look = aim || { yaw: yawTo(pig.x - eye.x, pig.z - eye.z), pitch: -20 };
        if (!aim) return;
        s.flight = Math.max(3, Math.ceil(aim.ticks));
        if (Math.abs(wrap(aim.yaw - m.yaw)) <= 3 && Math.abs(aim.pitch - m.pitch) <= 3) {
            k.use();
            s.state = 'cast';
            s.cast = t;
        }
    },
};
