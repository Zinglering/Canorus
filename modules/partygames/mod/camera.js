// Port of SmoothPartyCamera.java: a Bezier sweep for big turns, then exponential tracking, in mouse-sized steps.

const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

// bezier threshold, retarget threshold, min ms, max ms, ms per degree, track rate, max degrees per second
export const PROFILES = {
    STANDARD: [5, 22, 90, 300, 3.2, 12, 420],
    FAST_TRACK: [6, 24, 80, 240, 2.2, 16, 560],
    PATHING: [8, 26, 100, 280, 2.8, 11, 380],
    STEERING: [14, 32, 100, 240, 2.6, 10.5, 320],
    GENTLE: [4, 24, 120, 320, 3, 10, 360],
};

// Player setting, 1 = normal.
export const CAMERA = { speed: 1 };

export function createCamera(profile, minPitch, maxPitch) {
    if (minPitch === undefined) minPitch = -89.5; // no default parameters: the game drops them
    if (maxPitch === undefined) maxPitch = 89.5; // no default parameters: the game drops them
    const [bezierAt, retargetAt, minMs, maxMs, msPerDeg, trackRate, maxRate] = PROFILES[profile];
    const clamp = (p) => Math.max(minPitch, Math.min(maxPitch, p));
    let target = null;
    let curve = null;
    let last = 0;
    let fed = 0;
    let remYaw = 0;
    let remPitch = 0;

    const sweep = (k, yaw, pitch, distance) => {
        const m = k.rotation();
        curve = {
            yaw: wrap(m.yaw),
            pitch: clamp(m.pitch),
            dy: wrap(yaw - m.yaw),
            dp: clamp(pitch) - clamp(m.pitch),
            start: Date.now(),
            ms: Math.max(minMs, Math.min(maxMs, distance * msPerDeg)) / CAMERA.speed,
        };
    };

    return {
        reset() {
            target = curve = null;
            last = remYaw = remPitch = 0;
        },
        set(k, yaw, pitch) {
            const now = Date.now();
            // Someone else held the camera for a while: start over instead of snapping to a stale sweep.
            if (now - fed > 250) {
                target = curve = null;
                last = remYaw = remPitch = 0;
            }
            fed = now;
            const next = { yaw: wrap(yaw), pitch: clamp(pitch) };
            const m = k.rotation();
            const distance = Math.hypot(wrap(next.yaw - m.yaw), next.pitch - m.pitch);
            const shift = target ? Math.hypot(wrap(next.yaw - target.yaw), next.pitch - target.pitch) : 0;
            const first = !target;
            target = next;
            if (curve) {
                if (shift > retargetAt) sweep(k, next.yaw, next.pitch, distance);
                else {
                    curve.dy += wrap(next.yaw - curve.yaw - curve.dy); // never flip direction mid-sweep
                    curve.dp = next.pitch - curve.pitch;
                }
            } else if (first ? distance > bezierAt : shift > retargetAt) sweep(k, next.yaw, next.pitch, distance);
        },
        // Call every render frame.
        frame(k) {
            if (!target) return;
            const now = Date.now();
            let dt = last ? (now - last) / 1000 : 0.016;
            if (dt < 0.0005) return;
            dt = Math.min(dt, 0.05);
            last = now;
            const m = k.rotation();
            let stepYaw;
            let stepPitch;
            if (curve) {
                const t = (now - curve.start) / curve.ms;
                let y = curve.yaw + curve.dy;
                let p = curve.pitch + curve.dp;
                if (t >= 1) curve = null;
                else {
                    const b1 = 3 * (1 - t) * (1 - t) * t;
                    const b2 = 3 * (1 - t) * t * t;
                    const b3 = t * t * t;
                    y = curve.yaw + curve.dy * (b1 * 0.25 + b2 * 0.75 + b3);
                    p = curve.pitch + curve.dp * (b1 * 0.15 + b2 * 0.85 + b3);
                }
                const cap = maxRate * CAMERA.speed * dt * 2; // a stalled frame must not jump the whole sweep
                stepYaw = Math.max(-cap, Math.min(cap, wrap(y - m.yaw)));
                stepPitch = Math.max(-cap, Math.min(cap, clamp(p) - m.pitch));
            } else {
                const yawDiff = wrap(target.yaw - m.yaw);
                const pitchDiff = target.pitch - m.pitch;
                if (Math.abs(yawDiff) < 0.04 && Math.abs(pitchDiff) < 0.04) return;
                const alpha = 1 - Math.exp(-trackRate * CAMERA.speed * dt);
                const max = maxRate * CAMERA.speed * dt;
                stepYaw = Math.max(-max, Math.min(max, yawDiff * alpha));
                stepPitch = Math.max(-max * 0.85, Math.min(max * 0.85, pitchDiff * alpha));
            }
            const f = k.sensitivity() * 0.6 + 0.2;
            const unit = f * f * f * 8 * 0.15;
            const totalYaw = stepYaw + remYaw;
            const totalPitch = stepPitch + remPitch;
            const yaw = Math.round(totalYaw / unit) * unit;
            const pitch = Math.round(totalPitch / unit) * unit;
            remYaw = totalYaw - yaw;
            remPitch = totalPitch - pitch;
            if (yaw || pitch) k.turnBy(yaw, clamp(m.pitch + pitch) - m.pitch);
        },
    };
}
