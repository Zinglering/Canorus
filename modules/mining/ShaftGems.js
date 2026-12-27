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
