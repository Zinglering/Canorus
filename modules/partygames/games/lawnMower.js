// Port of LawnMoowerHandler.java: score five headings over a 31x31 grid of grass, avoiding fences, edges and
// the strip in front of rivals; flowers are worth triple. Falls back to the best cluster anywhere.

import { createCamera } from '../mod/camera';
import { wrap } from '../mod/util';
import { yawTo } from '../logic';

const R = 15;
const N = 31;
const OFFSETS = [-48, -24, 0, 24, 48];
const GOLD = /sunflower|dandelion|poppy|flower|orchid|allium|bluet|tulip|daisy|tall_grass|large_fern|lilac|rose_bush|peony|gold/;
const BORDER = /fence|wall|barrier|iron_bars/;

function readGrid(k, m) {
    const x0 = Math.floor(m.x) - R;
    const z0 = Math.floor(m.z) - R;
    const y = Math.floor(m.y);
    const grass = new Array(N * N).fill(0);
    const border = new Array(N * N).fill(false);
    let golden = 0;
    for (let gx = 0; gx < N; gx++) {
        for (let gz = 0; gz < N; gz++) {
            const i = gx * N + gz;
            for (let dy = 0; dy <= 1; dy++) {
                const b = k.block(x0 + gx, y + dy, z0 + gz);
                if (b === 'air') continue;
                if (GOLD.test(b)) {
                    grass[i] = 3;
                    golden++;
                    break;
                }
                if (b === 'short_grass' || b === 'fern' || b === 'bush') grass[i] = Math.max(grass[i], 1);
                else if (BORDER.test(b)) border[i] = true;
            }
            if (k.block(x0 + gx, y - 1, z0 + gz) === 'air' && k.block(x0 + gx, y - 2, z0 + gz) === 'air') border[i] = true;
        }
    }
    return { x0, z0, grass, border, golden };
}

// Grid index for a world position, or -1.
const at = (g, x, z) => {
    const gx = Math.floor(x) - g.x0;
    const gz = Math.floor(z) - g.z0;
    return gx >= 0 && gx < N && gz >= 0 && gz < N ? gx * N + gz : -1;
};

function shadows(g, rivals) {
    const out = new Array(N * N).fill(0);
    const mark = (x, z, value) => {
        const i = at(g, x, z);
        if (i >= 0) out[i] = Math.max(out[i], value);
    };
    rivals.forEach((p) => {
        const r = (Number(p.mc.getYRot()) * Math.PI) / 180;
        const fx = -Math.sin(r);
        const fz = Math.cos(r);
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) if (x * x + z * z <= 2.25) mark(p.x + x, p.z + z, 23.4);
        for (let d = 1; d <= 3.5; d += 0.75) for (let w = -1; w <= 1; w++) mark(p.x + fx * d - fz * w, p.z + fz * d + fx * w, 18);
    });
    return out;
}

export function coneScores(g, shade, m, yaw) {
    return OFFSETS.map((offset, i) => {
        const r = ((yaw + offset) * Math.PI) / 180;
        const dx = -Math.sin(r);
        const dz = Math.cos(r);
        let score = i === 2 ? 0.5 : 0;
        for (let d = 1.5; d <= 14; d += 0.8) {
            for (let spread = -0.1; spread <= 0.11; spread += 0.1) {
                const c = at(g, m.x + (dx - dz * spread) * d, m.z + (dz + dx * spread) * d);
                if (c < 0) {
                    score -= 12.5;
                    continue;
                }
                const weight = Math.max(0.2, 1 - d / 20);
                score += ((shade[c] > 0 ? 0 : g.grass[c]) - shade[c] - (g.border[c] ? 25 : 0)) * weight;
            }
        }
        return score;
    });
}

function clusterYaw(g, shade, m) {
    let score = 0;
    let yaw = null;
    const open = (i) => !g.border[i] && !shade[i];
    for (let gx = 1; gx < N - 1; gx++) {
        for (let gz = 1; gz < N - 1; gz++) {
            const i = gx * N + gz;
            const d = Math.hypot(gx - R, gz - R);
            if (!g.grass[i] || !open(i) || d < 2) continue;
            let sum = 0;
            for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) if (open((gx + x) * N + gz + z)) sum += g.grass[(gx + x) * N + gz + z];
            if (sum / (d + 2.5) > score) {
                score = sum / (d + 2.5);
                yaw = yawTo(g.x0 + gx + 0.5 - m.x, g.z0 + gz + 0.5 - m.z);
            }
        }
    }
    return yaw;
}

export const lawnMowerGame = {
    names: ['lawn moower', 'lawn mower', 'cow mower'],
    start: (k, s) => {
        s.grid = null;
        s.turn = null;
        s.turnAt = 0;
        s.camera = createCamera('STEERING');
    },
    frame: (k, s) => s.camera.frame(k),
    tick: (k, s) => {
        const m = k.me();
        if (!s.grid || k.tick % 3 === 0) s.grid = readGrid(k, m);
        const shade = shadows(s.grid, k.players().filter((p) => Math.hypot(p.x - m.x, p.z - m.z) <= 30));
        const scores = coneScores(s.grid, shade, m, m.yaw);
        let best = 2;
        scores.forEach((v, i) => v > scores[best] && (best = i));

        // A short reaction delay before committing to a hard turn towards flowers.
        let chosen = best;
        if (best !== 2 && s.grid.golden) {
            if (s.turn !== best) {
                s.turn = best;
                s.turnAt = Date.now() + 150 + Math.random() * 50;
            }
            if (Date.now() < s.turnAt) chosen = best === 0 ? 1 : best === 4 ? 3 : 2;
        } else s.turn = null;

        let yaw = m.yaw + OFFSETS[chosen];
        if (scores[best] <= 1.2) {
            const far = clusterYaw(s.grid, shade, m);
            if (far !== null) yaw = far;
        }
        const turn = Math.max(-26.25, Math.min(26.25, wrap(yaw - m.yaw)));
        s.camera.set(k, m.yaw + turn, 12);
        k.keys({ w: true });
    },
};
