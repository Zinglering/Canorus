// Notices when the player is stuck: keys are held but it gets nowhere, or it presses left and right in turns on the spot.
// It watches the player and not a path, because macros drop their path for a new one several times a second, and a check that starts over
// with each of them never comes to a result. No game imports, so tools/test_snag.mjs can run it.

const WINDOW_MS = 900;
const SAME_PLACE = 3; // blocks
const FORGET_MS = 10000;

export function createSnagWatch() {
    let trail = [];
    let held = null; // { keys, until }
    let count = 0;
    let at = null; // where and when it was stuck last
    let side = 0; // -1 left, 1 right: the last one pressed
    let sideAt = 0;

    const watch = {
        // Call every tick with the keys that were pressed to get somewhere.
        note(now, x, z, keys) {
            const last = trail[trail.length - 1];
            if (last && now - last.t > 400) trail = [];
            trail.push({ t: now, x, z, side: keys.a ? -1 : keys.d ? 1 : 0, moving: !!(keys.w || keys.a || keys.s || keys.d) });
            while (trail.length > 1 && now - trail[0].t > WINDOW_MS + 100) trail.shift();
        },
        isStuck(now) {
            if (trail.length < 8 || now - trail[0].t < WINDOW_MS) return false;
            let moving = 0;
            let flips = 0;
            let away = 0;
            let was = 0;
            for (let i = 0; i < trail.length; i++) {
                const p = trail[i];
                if (p.moving) moving++;
                if (p.side && was && p.side !== was) flips++;
                if (p.side) was = p.side;
                away = Math.max(away, Math.hypot(p.x - trail[0].x, p.z - trail[0].z));
            }
            if (moving < trail.length * 0.8) return false;
            return away < 0.5 || (flips >= 3 && away < 1.2);
        },
        // How many times it was stuck around here lately, this time included.
        attempt(now, x, z) {
            if (!at || now - at.t > FORGET_MS || Math.hypot(x - at.x, z - at.z) > SAME_PLACE) count = 0;
            at = { t: now, x, z };
            return ++count;
        },
        // One way out, held for a while whoever is steering by then.
        hold(now, keys, ms) {
            held = { keys, until: now + ms };
            trail = [];
        },
        held(now) {
            if (held && now >= held.until) held = null;
            return held ? held.keys : null;
        },
        // Left straight to right is what trembling looks like: in between it goes straight ahead for a moment.
        steady(now, keys) {
            const want = keys.a ? -1 : keys.d ? 1 : 0;
            if (want && side && want !== side && now - sideAt < 250) return Object.assign({}, keys, { a: false, d: false, w: keys.w || !keys.s });
            if (want) {
                side = want;
                sideAt = now;
            }
            return keys;
        },
        reset() {
            trail = [];
            held = null;
            count = 0;
            at = null;
        },
    };
    return watch;
}

// The one everybody shares.
export const snag = createSnagWatch();
