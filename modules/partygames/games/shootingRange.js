// Port of ShootingRangeHandler.java: golden skeleton first, then golden or TNT mobs, then skeletons, with
// target lead and arrow drop.

import { S } from '../mod/settings';
import { createBow } from '../mod/bow';
import { createCamera } from '../mod/camera';

const MOB = /zombie|skeleton|husk|stray|drowned|creeper|spider|silverfish|witch|bat$|slime|magma_cube|piglin/;

export const shootingRangeGame = {
    names: ['shooting range'],
    start: (k, s) => {
        s.target = null;
        s.lost = 0;
        s.bow = createBow();
        s.camera = createCamera('FAST_TRACK');
        s.aimed = null;
    },
    frame: (k, s) => {
        if (s.target === null || !s.bow.aim) return;
        s.camera.set(k, s.bow.aim.yaw, s.bow.aim.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const eye = k.eye();
        const mobs = k.entities().filter((e) => MOB.test(e.type) && Math.hypot(e.x - eye.x, e.y - eye.y, e.z - eye.z) <= 85);
        const seen = (e) => k.clearLine(eye, { x: e.x, y: e.y + 1, z: e.z });
        const info = (e) => {
            const tag = (e.rawName + ' ' + k.equipment(e)).toLowerCase();
            const gold = tag.includes('gold') || tag.includes('§6');
            const skeleton = /skeleton|stray/.test(e.type);
            return { gold, skeleton, tier: gold && skeleton ? 4 : gold || tag.includes('tnt') ? 3 : skeleton ? 2 : 1 };
        };
        const best = () => {
            let found = null;
            let score = -Infinity;
            mobs.filter(seen).forEach((e) => {
                const i = info(e);
                let value = i.skeleton ? 60 : 10;
                if (i.gold && i.skeleton) value = 400;
                else if (i.gold) {
                    // An explosive kill takes its neighbours with it.
                    value = 240 + 22 * mobs.filter((o) => o !== e && Math.hypot(o.x - e.x, o.y - e.y, o.z - e.z) <= 6.5).length;
                }
                value -= Math.hypot(e.x - eye.x, e.y - eye.y, e.z - eye.z) * 0.12;
                if (value > score) {
                    score = value;
                    found = e;
                }
            });
            return found;
        };

        let current = mobs.find((e) => e.id === s.target) || null;
        if (!current) current = best();
        else {
            const tier = info(current).tier;
            const better = tier < 4 && best();
            if (better && info(better).tier > tier) current = better;
            // Keep the lock through up to 8 ticks of obstruction.
            if (seen(current)) s.lost = 0;
            else if (++s.lost > 8) {
                current = best();
                s.lost = 0;
            }
        }
        s.target = current ? current.id : null;
        k.keys({ rightclick: s.bow.update(k, current, eye, S.rangeCharge) });
    },
};
