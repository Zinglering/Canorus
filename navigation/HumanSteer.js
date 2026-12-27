// Which movement keys a person would hold to get somewhere, given how far off to the side it lies. No game imports: tools/test_walk.mjs runs it.
//
// People walk with W and steer with the mouse. They add A or D for a while when that is not enough, and do not swap keys over a degree more or
// less. So a choice stays until it is clearly wrong, and a moment at least.

const HOLD_MS = 170;

export function createKeyPicker() {
    let sector = null; // eighths of a turn to the right: 0 ahead, 2 right, 4 back, -2 left
    let since = 0;
    let used = 0;

    return {
        // rel: degrees from where we look to where we want to go, right is positive. turning: the camera is on its way there by itself.
        pick(now, rel, turning) {
            if (now - used > 400) sector = null;
            used = now;
            const off = sector === null ? 180 : Math.abs(wrapDeg(rel - sector * 45));
            // With the camera coming round, W alone is good for a wide slice, and there is no need to walk backwards.
            const ahead = Math.abs(rel) <= (sector === 0 ? 40 : 14);
            const keep = sector === 0 && turning ? ahead : off <= 36;
            if (!keep && (sector === null || now - since >= HOLD_MS || off > 75)) {
                let next = Math.round(rel / 45);
                if (turning && Math.abs(rel) <= 40) next = 0;
                if (next === -4) next = 4;
                if (next !== sector) {
                    sector = next;
                    since = now;
                }
            } else if (turning && sector !== 0 && ahead && now - since >= HOLD_MS) {
                sector = 0;
                since = now;
            }
            // Behind us: stand for the moment the view needs to turn round.
            if (turning && Math.abs(sector) >= 3) return { w: false, a: false, s: false, d: false };
            const s = sector;
            return { w: Math.abs(s) <= 1, s: Math.abs(s) >= 3, a: s <= -1 && s >= -3, d: s >= 1 && s <= 3 };
        },
        reset() {
            sector = null;
        },
    };
}

export const wrapDeg = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

// Where to point the camera while walking. It rests while it is about right, as a hand on a mouse does, and then goes all the way.
export function createGaze() {
    let yaw = null;
    let pitch = 0;
    let moving = false;
    return {
        // want: the direction further ahead, steer: the direction of the next few steps. W must keep us on the way, so the first gives in.
        aim(wantYaw, wantPitch, steerYaw) {
            const lean = Math.max(-18, Math.min(18, wrapDeg(wantYaw - steerYaw)));
            const target = steerYaw + lean;
            if (yaw === null) moving = true;
            const off = yaw === null ? 180 : Math.abs(wrapDeg(target - yaw));
            if (off > 5) moving = true;
            else if (off < 1) moving = false;
            if (moving) yaw = yaw === null ? target : yaw + wrapDeg(target - yaw);
            if (Math.abs(wantPitch - pitch) > 6 || Math.abs(wantPitch) > 25) pitch = wantPitch;
            return { yaw, pitch };
        },
        reset() {
            yaw = null;
            pitch = 0;
            moving = false;
        },
    };
}
