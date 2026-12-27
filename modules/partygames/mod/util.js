// Bits the ported handlers share.

export const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
export const deg = (r) => (r * 180) / Math.PI;
export const rad = (d) => (d * Math.PI) / 180;
export const cell = (x, z) => x + ',' + z;

// World direction (x, z) as forward/right components for the given yaw.
export function relative(yaw, x, z) {
    const r = rad(yaw);
    return { forward: -x * Math.sin(r) + z * Math.cos(r), right: -x * Math.cos(r) - z * Math.sin(r) };
}

// WASD towards a heading that is `angle` degrees off where we look.
export function bandKeys(angle) {
    const side = Math.abs(angle);
    return {
        w: side <= 67.5,
        s: side > 112.5,
        d: (angle > 25 && angle <= 112.5) || (angle > 112.5 && angle < 155),
        a: (angle < -25 && angle >= -112.5) || (angle < -112.5 && angle > -155),
    };
}

// Keeps a value recomputed only every n ticks: scans are expensive in ChatTriggers.
export function every(k, s, name, n, fn) {
    if (!s[name] || k.tick - s[name].tick >= n) s[name] = { tick: k.tick, value: fn() };
    return s[name].value;
}

export const pick = (list, score) => {
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < list.length; i++) {
        const v = score(list[i]);
        if (v !== null && v > bestScore) {
            bestScore = v;
            best = list[i];
        }
    }
    return best;
};
