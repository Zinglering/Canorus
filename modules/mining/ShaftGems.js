// Gemstone side of a Mineshaft: which gem this shaft is, and how its blocks group into veins.

// Scoreboard shaft code -> [MiningBot material, stained glass colour].
export const SHAFT_GEMS = {
    RUBY: ['Ruby', 'red'],
    AMBE: ['Amber', 'orange'],
    TOPA: ['Topaz', 'yellow'],
    JADE: ['Jade', 'lime'],
    SAPP: ['Sapphire', 'light_blue'],
    AMET: ['Amethyst', 'purple'],
    JASP: ['Jasper', 'magenta'],
    OPAL: ['Opal', 'white'],
    AQUA: ['Aquamarine', 'blue'],
    CITR: ['Citrine', 'brown'],
    ONYX: ['Onyx', 'black'],
    PERI: ['Peridot', 'green'],
};

// The date line ends in the shaft code, e.g. "12/23/26 m78DA PERI_2". null = not a gemstone shaft.
export function shaftGem(lines) {
    let gem = null;
    lines.some((line) => {
        const m = String(line).match(/\b([A-Z]{4})_\d\b/);
        if (m) gem = SHAFT_GEMS[m[1]] || null;
        return !!m;
    });
    return gem;
}

// Blocks within 3 of each other (on every axis) are one vein.
export function groupVeins(blocks) {
    const veins = [];
    const near = (a, b) => Math.abs(a.x - b.x) <= 3 && Math.abs(a.y - b.y) <= 3 && Math.abs(a.z - b.z) <= 3;
    blocks.forEach((block) => {
        const touching = veins.filter((v) => v.blocks.some((o) => near(o, block)));
        const vein = touching.shift() || { blocks: [], tries: 0 };
        if (vein.blocks.length === 0) veins.push(vein);
        vein.blocks.push(block);
        touching.forEach((other) => {
            other.blocks.forEach((o) => vein.blocks.push(o));
            veins.splice(veins.indexOf(other), 1);
        });
    });
    return veins;
}

// Where a vein can be worked from: standing there, one of its blocks is in reach with nothing in between, or right beside us once we have dug that far.
export function createGemGoal(blocks, isOpen, reach) {
    const isGem = new Set(blocks.map((b) => b.x + ',' + b.y + ',' + b.z));
    const lo = { x: Infinity, y: Infinity, z: Infinity };
    const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
    blocks.forEach((b) =>
        ['x', 'y', 'z'].forEach((k) => {
            lo[k] = Math.min(lo[k], b[k]);
            hi[k] = Math.max(hi[k], b[k]);
        })
    );
    // From the eye to the middle of the block: only gems may be on the way.
    const inSight = (ex, ey, ez, b, dist) => {
        const steps = Math.ceil(dist / 0.1);
        for (let i = 1; i < steps; i++) {
            const x = Math.floor(ex + ((b.x + 0.5 - ex) * i) / steps);
            const y = Math.floor(ey + ((b.y + 0.5 - ey) * i) / steps);
            const z = Math.floor(ez + ((b.z + 0.5 - ez) * i) / steps);
            if (isGem.has(x + ',' + y + ',' + z)) return true;
            if (!isOpen(x, y, z)) return false;
        }
        return true;
    };
    return (x, y, z) => {
        if (x < lo.x - 5 || x > hi.x + 5 || z < lo.z - 5 || z > hi.z + 5 || y < lo.y - 7 || y > hi.y + 5) return false;
        const ex = x + 0.5;
        const ey = y + 1.62;
        const ez = z + 0.5;
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            if (Math.abs(b.x - x) + Math.abs(b.z - z) === 1 && (b.y === y || b.y === y + 1)) return true;
            if (b.y < y - 2) continue; // the mining bot does not look further down
            const dist = Math.hypot(b.x + 0.5 - ex, b.y + 0.5 - ey, b.z + 0.5 - ez);
            if (dist <= reach && inSight(ex, ey, ez, b, dist)) return true;
        }
        return false;
    };
}
