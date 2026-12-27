// Precomputed etherwarp routes (data/etherwarp_presets.json, built by tools/build_etherwarp_presets.js).
import { v6Log } from '../core/Lifecycle';

// How far from a route's starting block you may stand; the first hop is re-aimed from where you are.
const START_RADIUS = 8;

let routes = null;

function load() {
    if (routes) return routes;
    routes = [];
    try {
        const data = JSON.parse(FileLib.read('Canorus', 'data/etherwarp_presets.json')).routes;
        for (const key in data) {
            const ends = key.split('>').map((part) => part.split(',').map(Number));
            routes.push({ from: ends[0], to: ends[1], hops: data[key] });
        }
    } catch (error) {
        v6Log('FastEtherwarp', 'no etherwarp presets: ' + error);
    }
    return routes;
}

// Hops ([x, y, z, yaw, pitch]) from the nearest preset start to any of the goal blocks, or null.
export function findPresetHops(goals, x, y, z) {
    let best = null;
    let bestDist = START_RADIUS;
    for (const r of load()) {
        if (!goals.some((g) => (g.x ?? g[0]) === r.to[0] && (g.y ?? g[1]) === r.to[1] && (g.z ?? g[2]) === r.to[2])) continue;
        const d = Math.hypot(x - r.from[0] - 0.5, y - r.from[1] - 1, z - r.from[2] - 0.5);
        if (d <= bestDist) {
            best = r.hops;
            bestDist = d;
        }
    }
    return best;
}
