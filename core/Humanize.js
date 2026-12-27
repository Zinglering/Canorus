// Small random variation so camera turns and clicks don't look machine-perfect.

export const between = (min, max) => min + Math.random() * (max - min);

export const humanMs = (ms) => ms * between(0.85, 1.35);

export const humanTicks = (ticks) => Math.round(ticks * between(0.85, 1.5));

// Per-turn style. Very fast turns (parkour steering) are deliberate, so they stay straight and immediate.
export function turnStyle(enabled, speed) {
    if (!enabled) return { pace: 1, arc: 0, skew: 0, reactMs: 0 };
    if (speed >= 600) return { pace: 1, arc: 0, skew: between(-0.06, 0.06), reactMs: 0 };
    return { pace: between(0.88, 1.15), arc: between(-0.35, 0.35), skew: between(-0.12, 0.12), reactMs: between(15, 60) };
}

// Bends the heading by up to `arc` radians; the bend fades near the target, so it always lands.
export function arcDirection(dx, dy, dist, arc) {
    if (isNaN(dist) || dist <= 1e-4) return { x: 0, y: 0 };
    const a = arc * Math.min(1, dist / 25);
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { x: (dx * c - dy * s) / dist, y: (dx * s + dy * c) / dist };
}
