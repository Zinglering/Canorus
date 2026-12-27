// V6 CommissionData: Dwarven Mines commission waypoints, Emissary/King locations,
// and Slayer mob filters ported directly from V5.

export const EMISSARY_LOCATIONS = [
    [129, 194, 194], // King (index 0 — used when emissaries are not unlocked)
    [42, 134, 22],
    [171, 149, 31],
    [-73, 152, -11],
    [-133, 173, -51],
    [-38, 199, -132],
    [58, 197, -9],
];

export const SLAYER_MOB_FILTERS = {
    'Goblin Slayer': 'Goblin, Weakling, Knifethrower, Fireslinger',
    'Glacite Walker Slayer': 'Ice Walker, Glacite Walker',
    'Mines Slayer': 'Ice Walker, Glacite Walker',
    'Treasure Hoarder Puncher': 'Treasure Hunter, Treasure Hoarder',
};

export const COMMISSION_DATA = [
    {
        names: ['Royal Mines Titanium', 'Royal Mines Mithril'],
        type: 'MINING',
        cost: 5,
        waypoints: [
            [141, 151, 24],
            [173, 149, 70],
            [166, 148, 90],
        ],
    },
    {
        names: ['Cliffside Veins Mithril', 'Cliffside Veins Titanium'],
        type: 'MINING',
        cost: 10,
        waypoints: [
            [46, 134, 11],
            [25, 128, 27],
            [10, 127, 37],
        ],
    },
    {
        names: ['Upper Mines Titanium', 'Upper Mines Mithril'],
        type: 'MINING',
        cost: 15,
        waypoints: [
            [-78, 187, -74],
            [-92, 162, -72],
            [-113, 166, -75],
            [-125, 170, -76],
        ],
    },
    {
        names: ["Rampart's Quarry Titanium", "Rampart's Quarry Mithril"],
        type: 'MINING',
        cost: 15,
        waypoints: [
            [-87, 146, -14],
            [-118, 149, -31],
            [-116, 149, -25],
        ],
    },
    {
        names: ['Lava Springs Mithril', 'Lava Springs Titanium'],
        type: 'MINING',
        cost: 20,
        waypoints: [
            [50, 197, -26],
            [42, 197, -20],
        ],
    },
    {
        names: ['Titanium Miner', 'Mithril Miner'],
        type: 'MINING',
        cost: 12,
        useAllMiningWaypoints: true,
        waypoints: [],
    },
    {
        names: ['Goblin Slayer'],
        type: 'SLAYER',
        cost: 30,
        waypoints: [
            [-130, 145, 147],
            [-118, 145, 142],
            [-142, 144, 150],
        ],
    },
    {
        names: ['Glacite Walker Slayer', 'Mines Slayer'],
        type: 'SLAYER',
        cost: 25,
        waypoints: [
            [0, 127, 157],
            [12, 127, 156],
            [-12, 127, 156],
            [0, 127, 169],
        ],
    },
    {
        names: ['Treasure Hoarder Puncher'],
        type: 'SLAYER',
        cost: 25,
        waypoints: [
            [-117, 204, -56],
            [-108, 205, -52],
        ],
    },
];

export function getAllDwarvenMiningWaypoints() {
    const out = [];
    for (let i = 0; i < COMMISSION_DATA.length; i++) {
        const entry = COMMISSION_DATA[i];
        if (entry.type === 'MINING' && !entry.useAllMiningWaypoints) {
            for (let j = 0; j < entry.waypoints.length; j++) {
                out.push(entry.waypoints[j]);
            }
        }
    }
    return out;
}

export function matchCommissionEntry(name) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    for (let i = 0; i < COMMISSION_DATA.length; i++) {
        const entry = COMMISSION_DATA[i];
        if (entry.names.includes(clean)) {
            const wps = entry.useAllMiningWaypoints ? getAllDwarvenMiningWaypoints() : entry.waypoints.slice();
            return {
                name: clean,
                type: entry.type,
                cost: entry.cost,
                waypoints: wps,
                isTitanium: clean.toLowerCase().includes('titanium'),
                slayerFilter: SLAYER_MOB_FILTERS[clean] || null,
            };
        }
    }
    return null;
}

export function inferFallbackMaterial(text) {
    const lower = String(text || '').toLowerCase();
    if (lower.includes('titanium')) return 'Titanium';
    if (lower.includes('mithril')) return 'Mithril';
    if (lower.includes('glacite')) return 'Glacite';
    if (lower.includes('umber')) return 'Umber';
    if (lower.includes('tungsten')) return 'Tungsten';
    if (
        lower.includes('gemstone') ||
        lower.includes('ruby') ||
        lower.includes('amber') ||
        lower.includes('jade') ||
        lower.includes('sapphire') ||
        lower.includes('amethyst') ||
        lower.includes('topaz') ||
        lower.includes('aquamarine') ||
        lower.includes('citrine') ||
        lower.includes('onyx') ||
        lower.includes('peridot')
    ) {
        return 'Gemstones';
    }
    return null;
}
