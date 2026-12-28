// Heart of the Mountain (HOTM) 10-tier tree data, exact connections, powder cost math,
// and activity scoring weights for the Canorus HOTM Optimizer.

export const ACTIVITIES = [
    'Dwarven Commissions',
    'Glacite Commissions',
    'Crystal Hollows Gemstones',
    'Glacite Gemstones',
    'Glacite Mineshafts',
    'Powder Grinding',
    'Excavator',
    'Scatha Mining',
    'Mining Bot (Ores)',
];

// Tailored sub-choices for each specific mining script (accurate descriptions + exact perk boost maps).
export const ACTIVITY_SUBCHOICES = {
    'Dwarven Commissions': [
        { id: 'Balanced', label: 'All-Rounded (Balanced)', desc: 'Mix of Mining Speed, Efficient Miner, Titanium & Mithril Powder', boost: {} },
        { id: 'Coins / Hr', label: 'Coins / Hr (Fortune & Titanium)', desc: 'Trades commission speed for Mining Fortune, Titanium, Old-School & Metal Head', boost: { mining_fortune: 1.55, titanium_insanium: 1.5, old_school: 1.45, fortunate_mineman: 1.45, metal_head: 1.45 } },
        { id: 'Commissions / Hr', label: 'Commissions / Hr (Max Speed)', desc: 'Maxes Mining Speed, Speedy Mineman, Efficient Miner & Titanium Insanium', boost: { mining_speed: 1.4, speedy_mineman: 1.45, efficient_miner: 1.45, titanium_insanium: 1.4, professional: 1.25 } },
        { id: 'Mithril Powder / Hr', label: 'Mithril Powder / Hr', desc: 'Maxes Powder Buff, Efficient Miner, Daily Powder & Mining Speed', boost: { powder_buff: 1.6, efficient_miner: 1.35, daily_powder: 1.4, mining_speed: 1.25 } },
        { id: 'Titanium Focus', label: 'Titanium Focus', desc: 'Maxes Titanium Insanium, Efficient Miner & Mining Speed', boost: { titanium_insanium: 1.65, efficient_miner: 1.4, mining_speed: 1.3, mining_fortune: 1.2 } },
        { id: 'Mining XP / Wisdom', label: 'Mining XP / Wisdom', desc: 'Maxes Seasoned Mineman, Efficient Miner & Mining Speed', boost: { seasoned_mineman: 1.65, efficient_miner: 1.4, mining_speed: 1.3, speedy_mineman: 1.3 } },
    ],
    'Glacite Commissions': [
        { id: 'Balanced', label: 'All-Rounded (Balanced)', desc: 'Mix of Glacite Speed, Cold Resistance, Mineshaft spawns & Powder', boost: {} },
        { id: 'Coins / Hr', label: 'Coins / Hr (Glacite & Corpse Profit)', desc: 'Trades commission speed for Mining Fortune, Gem Lover, Rags to Riches & Corpses', boost: { mining_fortune: 1.5, gem_lover: 1.45, rags_to_riches: 1.5, dead_mans_chest: 1.5, gifts_from_the_departed: 1.45, mining_master: 1.45, vanguard_seeker: 1.45 } },
        { id: 'Commissions / Hr', label: 'Commissions / Hr (Max Speed)', desc: 'Maxes Mining Speed, Speedy Mineman, Efficient Miner & Strong Arm', boost: { mining_speed: 1.4, speedy_mineman: 1.45, efficient_miner: 1.4, strong_arm: 1.45, eager_adventurer: 1.35 } },
        { id: 'Mineshaft Spawns', label: 'Mineshaft Spawn Focus', desc: 'Maxes Surveyor, Mineshaft Mayhem, Eager Adventurer & Speed', boost: { surveyor: 1.6, mineshaft_mayhem: 1.5, eager_adventurer: 1.4, dead_mans_chest: 1.35, vanguard_seeker: 1.35 } },
        { id: 'Cold Resistance', label: 'Cold Resistance (Stay Longer)', desc: 'Maxes Keep It Cool, Warm Heart & Lonesome Miner', boost: { keep_it_cool: 1.6, warm_heart: 1.6, lonesome_miner: 1.35, eager_adventurer: 1.25 } },
        { id: 'Glacite Powder / Hr', label: 'Glacite Powder / Hr', desc: 'Maxes Powder Buff, No Stone Unturned, Surveyor & Speed', boost: { powder_buff: 1.6, no_stone_unturned: 1.5, surveyor: 1.35, mining_speed: 1.25 } },
    ],
    'Crystal Hollows Gemstones': [
        { id: 'Balanced', label: 'All-Rounded (Coins + Speed)', desc: 'Optimal Pristine, Gem Lover, Mining Fortune & Mining Speed', boost: {} },
        { id: 'Coins / Hr', label: 'Max Coins / Hr (Pristine + Fortune)', desc: 'Maxes Mining Master, Gem Lover, Mining Fortune, Old-School & Gemstone Infusion', boost: { mining_master: 1.55, gem_lover: 1.5, mining_fortune: 1.4, old_school: 1.35, fortunate_mineman: 1.4, gemstone_infusion: 1.5, front_loaded: 1.35 } },
        { id: 'Max Speed', label: 'Max Gemstone Speed', desc: 'Maxes Mining Speed, Speedy Mineman, Professional & Mining Speed Boost', boost: { mining_speed: 1.45, speedy_mineman: 1.5, professional: 1.45, mining_speed_boost: 1.4, precision_mining: 1.3 } },
        { id: 'Gemstone Spread', label: 'Gemstone Spread (Ruby / Jasper)', desc: 'Maxes Steady Hand, Mining Master, Gem Lover & Fortune', boost: { steady_hand: 1.6, mining_master: 1.45, gem_lover: 1.4, mining_fortune: 1.3 } },
    ],
    'Glacite Gemstones': [
        { id: 'Balanced', label: 'All-Rounded (Coins + Cold Res)', desc: 'Optimal Pristine, Gem Lover, Fortune, Speed & Cold Resistance', boost: {} },
        { id: 'Coins / Hr', label: 'Max Coins / Hr (Pristine + Fortune)', desc: 'Maxes Mining Master, Gem Lover, Rags to Riches, Fortune & Gemstone Infusion', boost: { mining_master: 1.55, gem_lover: 1.5, rags_to_riches: 1.5, mining_fortune: 1.4, fortunate_mineman: 1.4, gemstone_infusion: 1.5 } },
        { id: 'Max Speed', label: 'Max Gemstone Speed', desc: 'Maxes Mining Speed, Speedy Mineman, Professional & Eager Adventurer', boost: { mining_speed: 1.45, speedy_mineman: 1.5, professional: 1.4, eager_adventurer: 1.45 } },
        { id: 'Cold Resistance', label: 'Cold Resistance (Longer Sessions)', desc: 'Maxes Keep It Cool, Warm Heart, Mining Master & Gem Lover', boost: { keep_it_cool: 1.6, warm_heart: 1.6, mining_master: 1.3, gem_lover: 1.3 } },
    ],
    'Glacite Mineshafts': [
        { id: 'Balanced', label: 'All-Rounded (Corpses + Profit)', desc: 'Mix of Surveyor, Dead Man\'s Chest, Gifts from the Departed & Vanguard', boost: {} },
        { id: 'Coins / Hr', label: 'Max Coins / Hr (Corpse Loot)', desc: 'Maxes Dead Man\'s Chest, Gifts from the Departed, Vanguard Seeker & Crystalline', boost: { dead_mans_chest: 1.55, gifts_from_the_departed: 1.55, vanguard_seeker: 1.5, crystalline: 1.45, rags_to_riches: 1.4, mining_master: 1.35 } },
        { id: 'Vanguard & Crystal', label: 'Vanguard & Crystal Hunting', desc: 'Maxes Vanguard Seeker, Crystalline, Surveyor & Mineshaft Mayhem', boost: { vanguard_seeker: 1.65, crystalline: 1.6, surveyor: 1.55, mineshaft_mayhem: 1.5 } },
        { id: 'Shaft Clear Speed', label: 'Shaft Clear Speed', desc: 'Maxes Eager Adventurer, Mining Speed, Speedy Mineman, Keep It Cool & Warm Heart', boost: { eager_adventurer: 1.55, mining_speed: 1.4, speedy_mineman: 1.45, keep_it_cool: 1.45, warm_heart: 1.45 } },
        { id: 'Glacite Powder / Hr', label: 'Glacite Powder / Hr', desc: 'Maxes Powder Buff, Surveyor, Dead Man\'s Chest & No Stone Unturned', boost: { powder_buff: 1.6, surveyor: 1.45, dead_mans_chest: 1.4, no_stone_unturned: 1.5 } },
    ],
    'Powder Grinding': [
        { id: 'Balanced', label: 'All-Rounded (Chests + Powder)', desc: 'Optimal Mole, Great Explorer & Powder Buff', boost: {} },
        { id: 'Max Powder / Hr', label: 'Max Powder / Hr', desc: 'Maxes Powder Buff, Great Explorer, Mole & Daily Powder', boost: { powder_buff: 1.65, great_explorer: 1.6, mole: 1.5, daily_powder: 1.4 } },
        { id: 'Hard Stone Spread', label: 'Max Hard Stone Spread', desc: 'Maxes Mole, Mining Speed, Efficient Miner & Great Explorer', boost: { mole: 1.65, mining_speed: 1.45, efficient_miner: 1.4, great_explorer: 1.35 } },
        { id: 'Chest Loot', label: 'Coins / Hr (Chest Loot)', desc: 'Maxes Great Explorer, Mole, Mining Fortune & Powder Buff', boost: { great_explorer: 1.6, mole: 1.45, mining_fortune: 1.45, powder_buff: 1.35 } },
    ],
    Excavator: [
        { id: 'Balanced', label: 'All-Rounded (Scrap + Powder)', desc: 'Mix of No Stone Unturned, Powder Buff & Glacite Tunnels speed', boost: {} },
        { id: 'Coins / Hr', label: 'Coins / Hr (Scrap & Fossil Profit)', desc: 'Maxes No Stone Unturned, Gifts from the Departed, Dead Man\'s Chest & Vanguard', boost: { no_stone_unturned: 1.65, gifts_from_the_departed: 1.55, dead_mans_chest: 1.5, vanguard_seeker: 1.5, surveyor: 1.4 } },
        { id: 'Suspicious Scrap', label: 'Max Suspicious Scrap', desc: 'Maxes No Stone Unturned, Surveyor, Keep It Cool & Warm Heart', boost: { no_stone_unturned: 1.7, surveyor: 1.45, keep_it_cool: 1.4, warm_heart: 1.4 } },
        { id: 'Glacite Powder', label: 'Max Glacite Powder', desc: 'Maxes Powder Buff, No Stone Unturned, Gifts & Dead Man\'s Chest', boost: { powder_buff: 1.7, no_stone_unturned: 1.5, gifts_from_the_departed: 1.45, dead_mans_chest: 1.45 } },
    ],
    'Scatha Mining': [
        { id: 'Balanced', label: 'All-Rounded (Spawns + Magic Find)', desc: 'Optimal Mole, Miner\'s Blessing & Mining Speed', boost: {} },
        { id: 'Coins / Hr', label: 'Coins / Hr (Pet Drops & Magic Find)', desc: 'Maxes Miner\'s Blessing, Lonesome Miner, Luck of the Cave & Mole', boost: { miners_blessing: 1.75, lonesome_miner: 1.55, luck_of_the_cave: 1.45, mole: 1.4 } },
        { id: 'Tunnel Speed', label: 'Max Tunnel Speed (More Spawns)', desc: 'Maxes Mole, Mining Speed, Speedy Mineman & Professional', boost: { mole: 1.65, mining_speed: 1.5, speedy_mineman: 1.5, professional: 1.4 } },
    ],
    'Mining Bot (Ores)': [
        { id: 'Balanced', label: 'All-Rounded (Ore Speed + Fortune)', desc: 'Mix of Mining Speed, Mining Fortune, Efficient Miner & Ore Fortune', boost: {} },
        { id: 'Ore Fortune', label: 'Max Coins / Hr (Ore Fortune)', desc: 'Maxes Mining Fortune, Old-School, Fortunate Mineman, Metal Head & Block Head', boost: { mining_fortune: 1.55, old_school: 1.5, fortunate_mineman: 1.5, metal_head: 1.5, block_head: 1.45 } },
        { id: 'Ore Speed', label: 'Max Ore Speed & Spread', desc: 'Maxes Mining Speed, Speedy Mineman, Efficient Miner, Strong Arm & Sheer Force', boost: { mining_speed: 1.5, speedy_mineman: 1.55, efficient_miner: 1.5, strong_arm: 1.45, sheer_force: 1.55, mining_speed_boost: 1.35 } },
        { id: 'Dwarven Metals', label: 'Dwarven Metals (Tungsten / Umber)', desc: 'Maxes Strong Arm, Metal Head, Mining Fortune, Efficient Miner & Cold Res', boost: { strong_arm: 1.65, metal_head: 1.65, mining_fortune: 1.4, efficient_miner: 1.4, keep_it_cool: 1.45, warm_heart: 1.45 } },
        { id: 'Mining XP / Wisdom', label: 'Mining XP / Wisdom', desc: 'Maxes Seasoned Mineman, Efficient Miner & Mining Speed', boost: { seasoned_mineman: 1.7, efficient_miner: 1.45, mining_speed: 1.35, speedy_mineman: 1.35 } },
    ],
};

export function getSubchoicesForActivity(activity) {
    return ACTIVITY_SUBCHOICES[activity] || ACTIVITY_SUBCHOICES['Crystal Hollows Gemstones'];
}

export const PRIORITIES = [
    'Balanced',
    'Coins / Hr',
    'Max Speed',
    'Commissions / Hr',
    'Ore Fortune',
    'Ore Speed',
    'Mithril Powder / Hr',
    'Glacite Powder / Hr',
    'Cold Resistance',
];

export const OPT_MODES = ['Current Powder', 'Maxed End-Goal'];

export const ABILITY_CHOICES = [
    'Auto Best',
    'Mining Speed Boost',
    'Pickobolus',
    'Maniac Miner',
    'Gemstone Infusion',
    'Sheer Force',
    'None',
];

// All 48 HOTM nodes (perks + pickaxe abilities + Core of the Mountain).
// costFn(nextLevel): powder cost to upgrade from (nextLevel - 1) to nextLevel.
// statFn(level): approximate primary stat gain magnitude at `level` (used for diminishing returns).
// powder: 'mithril' | 'gemstone' | 'glacite' | 'none'
// isAbility: true for active pickaxe abilities (only one can be active at a time).
// tokenCost: 1 for normal perks/abilities, 0 for Core of the Mountain (kept on reset).
const RAW_PERKS = [
    // Tier 1
    { id: 'mining_speed', name: 'Mining Speed', tier: 1, col: 4, max: 50, powder: 'mithril', exp: 3, statPerLvl: 20, tokenCost: 1, stat: 'mining_speed' },

    // Tier 2
    { id: 'mining_speed_boost', name: 'Mining Speed Boost', tier: 2, col: 2, max: 1, powder: 'none', isAbility: true, tokenCost: 1, stat: 'ability_speed_boost' },
    { id: 'precision_mining', name: 'Precision Mining', tier: 2, col: 3, max: 1, powder: 'none', tokenCost: 1, stat: 'mining_speed_pct' },
    { id: 'mining_fortune', name: 'Mining Fortune', tier: 2, col: 4, max: 50, powder: 'mithril', exp: 3, statPerLvl: 5, tokenCost: 1, stat: 'mining_fortune' },
    { id: 'titanium_insanium', name: 'Titanium Insanium', tier: 2, col: 5, max: 50, powder: 'mithril', exp: 3.1, statPerLvl: 0.1, tokenCost: 1, stat: 'titanium' },
    { id: 'pickobolus', name: 'Pickobolus', tier: 2, col: 6, max: 1, powder: 'none', isAbility: true, tokenCost: 1, stat: 'ability_pickobolus' },

    // Tier 3
    { id: 'luck_of_the_cave', name: 'Luck of the Cave', tier: 3, col: 2, max: 45, powder: 'mithril', exp: 3.07, statPerLvl: 1, tokenCost: 1, stat: 'cave_luck' },
    { id: 'efficient_miner', name: 'Efficient Miner', tier: 3, col: 4, max: 100, powder: 'mithril', exp: 2.6, statPerLvl: 3, tokenCost: 1, stat: 'mining_spread' },
    { id: 'quick_forge', name: 'Quick Forge', tier: 3, col: 6, max: 20, powder: 'mithril', exp: 3.2, statPerLvl: 1, tokenCost: 1, stat: 'forge_speed' },

    // Tier 4
    { id: 'sky_mall', name: 'Sky Mall', tier: 4, col: 1, max: 1, powder: 'none', tokenCost: 1, stat: 'sky_mall' },
    { id: 'old_school', name: 'Old-School', tier: 4, col: 2, max: 20, powder: 'gemstone', exp: 4, statPerLvl: 5, tokenCost: 1, stat: 'mining_fortune' },
    { id: 'professional', name: 'Professional', tier: 4, col: 3, max: 140, powder: 'gemstone', exp: 2.3, statPerLvl: 5, tokenCost: 1, stat: 'mining_speed' },
    { id: 'mole', name: 'Mole', tier: 4, col: 4, max: 200, powder: 'gemstone', exp: 2.17883, statPerLvl: 5, tokenCost: 1, stat: 'hardstone_spread' },
    { id: 'gem_lover', name: 'Gem Lover', tier: 4, col: 5, max: 20, powder: 'gemstone', exp: 4, statPerLvl: 20, tokenCost: 1, stat: 'gemstone_fortune' },
    { id: 'seasoned_mineman', name: 'Seasoned Mineman', tier: 4, col: 6, max: 100, powder: 'gemstone', exp: 2.3, statPerLvl: 0.1, tokenCost: 1, stat: 'mining_wisdom' },
    { id: 'front_loaded', name: 'Front Loaded', tier: 4, col: 7, max: 1, powder: 'none', tokenCost: 1, stat: 'front_loaded' },

    // Tier 5
    { id: 'daily_grind', name: 'Daily Grind', tier: 5, col: 2, max: 1, powder: 'none', tokenCost: 1, stat: 'daily_grind' },
    { id: 'core_of_the_mountain', name: 'Core of the Mountain', tier: 5, col: 4, max: 10, powder: 'none', tokenCost: 0, isCotm: true, stat: 'cotm' },
    { id: 'daily_powder', name: 'Daily Powder', tier: 5, col: 6, max: 1, powder: 'none', tokenCost: 1, stat: 'daily_powder' },

    // Tier 6
    { id: 'tunnel_vision', name: 'Tunnel Vision', tier: 6, col: 1, max: 1, powder: 'none', tokenCost: 1, stat: 'tunnel_vision' },
    { id: 'block_head', name: 'Block Head', tier: 6, col: 2, max: 20, powder: 'gemstone', exp: 4, statPerLvl: 5, tokenCost: 1, stat: 'block_fortune' },
    { id: 'subterranean_fisher', name: 'Subterranean Fisher', tier: 6, col: 3, max: 40, powder: 'gemstone', exp: 3.07, statPerLvl: 1, tokenCost: 1, stat: 'fishing' },
    { id: 'keep_it_cool', name: 'Keep It Cool', tier: 6, col: 4, max: 50, powder: 'gemstone', exp: 3.07, statPerLvl: 0.4, tokenCost: 1, stat: 'cold_resistance' },
    { id: 'lonesome_miner', name: 'Lonesome Miner', tier: 6, col: 5, max: 45, powder: 'gemstone', exp: 3.07, statPerLvl: 0.5, tokenCost: 1, stat: 'combat_stats' },
    { id: 'great_explorer', name: 'Great Explorer', tier: 6, col: 6, max: 20, powder: 'gemstone', exp: 4, statPerLvl: 4, tokenCost: 1, stat: 'treasure_chest' },
    { id: 'maniac_miner', name: 'Maniac Miner', tier: 6, col: 7, max: 1, powder: 'none', isAbility: true, tokenCost: 1, stat: 'ability_maniac_miner' },

    // Tier 7
    { id: 'speedy_mineman', name: 'Speedy Mineman', tier: 7, col: 2, max: 50, powder: 'gemstone', exp: 3.2, statPerLvl: 40, tokenCost: 1, stat: 'mining_speed' },
    { id: 'powder_buff', name: 'Powder Buff', tier: 7, col: 4, max: 50, powder: 'gemstone', exp: 3.2, statPerLvl: 1, tokenCost: 1, stat: 'powder_gain' },
    { id: 'fortunate_mineman', name: 'Fortunate Mineman', tier: 7, col: 6, max: 50, powder: 'gemstone', exp: 3.2, statPerLvl: 3, tokenCost: 1, stat: 'mining_fortune' },

    // Tier 8
    { id: 'miners_blessing', name: "Miner's Blessing", tier: 8, col: 1, max: 1, powder: 'none', tokenCost: 1, stat: 'magic_find' },
    { id: 'no_stone_unturned', name: 'No Stone Unturned', tier: 8, col: 2, max: 50, powder: 'glacite', exp: 3.05, statPerLvl: 0.5, tokenCost: 1, stat: 'suspicious_scrap' },
    { id: 'strong_arm', name: 'Strong Arm', tier: 8, col: 3, max: 100, powder: 'glacite', exp: 2.3, statPerLvl: 5, tokenCost: 1, stat: 'tungsten_umber' },
    { id: 'steady_hand', name: 'Steady Hand', tier: 8, col: 4, max: 100, powder: 'glacite', exp: 2.6, statPerLvl: 0.1, tokenCost: 1, stat: 'gemstone_spread' },
    { id: 'warm_heart', name: 'Warm Heart', tier: 8, col: 5, max: 50, powder: 'glacite', exp: 3.1, statPerLvl: 0.4, tokenCost: 1, stat: 'cold_resistance' },
    { id: 'surveyor', name: 'Surveyor', tier: 8, col: 6, max: 20, powder: 'glacite', exp: 4, statPerLvl: 0.75, tokenCost: 1, stat: 'mineshaft_chance' },
    { id: 'mineshaft_mayhem', name: 'Mineshaft Mayhem', tier: 8, col: 7, max: 1, powder: 'none', tokenCost: 1, stat: 'mineshaft_mayhem' },

    // Tier 9
    { id: 'metal_head', name: 'Metal Head', tier: 9, col: 2, max: 20, powder: 'glacite', exp: 4, statPerLvl: 5, tokenCost: 1, stat: 'dwarven_metal_fortune' },
    { id: 'rags_to_riches', name: 'Rags to Riches', tier: 9, col: 4, max: 50, powder: 'glacite', exp: 3.05, statPerLvl: 4, tokenCost: 1, stat: 'mineshaft_fortune' },
    { id: 'eager_adventurer', name: 'Eager Adventurer', tier: 9, col: 6, max: 100, powder: 'glacite', exp: 2.3, statPerLvl: 4, tokenCost: 1, stat: 'mineshaft_speed' },

    // Tier 10
    { id: 'gemstone_infusion', name: 'Gemstone Infusion', tier: 10, col: 1, max: 1, powder: 'none', isAbility: true, tokenCost: 1, stat: 'ability_gemstone_infusion' },
    { id: 'crystalline', name: 'Crystalline', tier: 10, col: 2, max: 50, powder: 'glacite', exp: 3.3, statPerLvl: 0.5, tokenCost: 1, stat: 'crystal_mineshaft' },
    { id: 'gifts_from_the_departed', name: 'Gifts from the Departed', tier: 10, col: 3, max: 100, powder: 'glacite', exp: 2.45, statPerLvl: 0.2, tokenCost: 1, stat: 'corpse_loot' },
    { id: 'mining_master', name: 'Mining Master', tier: 10, col: 4, max: 10, powder: 'glacite', exp: 5, offset: 7, statPerLvl: 0.1, tokenCost: 1, stat: 'pristine' },
    { id: 'dead_mans_chest', name: "Dead Man's Chest", tier: 10, col: 5, max: 50, powder: 'glacite', exp: 3.2, statPerLvl: 1, tokenCost: 1, stat: 'extra_corpse' },
    { id: 'vanguard_seeker', name: 'Vanguard Seeker', tier: 10, col: 6, max: 50, powder: 'glacite', exp: 3.1, statPerLvl: 1, tokenCost: 1, stat: 'vanguard_chance' },
    { id: 'sheer_force', name: 'Sheer Force', tier: 10, col: 7, max: 1, powder: 'none', isAbility: true, tokenCost: 1, stat: 'ability_sheer_force' },
];

// Exact undirected connections from the 10-tier HOTM graph.
// Key rule: Daily Grind (T5 col 2) does NOT connect upward to Block Head (T6 col 2).
// Core of the Mountain (T5 col 4) is the bridge upward to Keep It Cool (T6 col 4).
const RAW_EDGES = [
    // Tier 1 <-> Tier 2 (Mining Speed ONLY connects straight up to Mining Fortune!)
    ['mining_speed', 'mining_fortune'],

    // Tier 2 horizontal chain (must be adjacent horizontally!)
    ['mining_speed_boost', 'precision_mining'],
    ['precision_mining', 'mining_fortune'],
    ['mining_fortune', 'titanium_insanium'],
    ['titanium_insanium', 'pickobolus'],

    // Tier 2 <-> Tier 3
    ['mining_speed_boost', 'luck_of_the_cave'],
    ['mining_fortune', 'efficient_miner'],
    ['pickobolus', 'quick_forge'],

    // Tier 3 <-> Tier 4
    ['luck_of_the_cave', 'old_school'],
    ['efficient_miner', 'mole'],
    ['quick_forge', 'seasoned_mineman'],

    // Tier 4 horizontal chain
    ['sky_mall', 'old_school'],
    ['old_school', 'professional'],
    ['professional', 'mole'],
    ['mole', 'gem_lover'],
    ['gem_lover', 'seasoned_mineman'],
    ['seasoned_mineman', 'front_loaded'],

    // Tier 4 <-> Tier 5
    ['old_school', 'daily_grind'],
    ['mole', 'core_of_the_mountain'],
    ['seasoned_mineman', 'daily_powder'],

    // Tier 5 <-> Tier 6 (Daily Grind does NOT connect to Block Head!)
    ['core_of_the_mountain', 'keep_it_cool'],
    ['daily_powder', 'great_explorer'],

    // Tier 6 horizontal chain
    ['tunnel_vision', 'block_head'],
    ['block_head', 'subterranean_fisher'],
    ['subterranean_fisher', 'keep_it_cool'],
    ['keep_it_cool', 'lonesome_miner'],
    ['lonesome_miner', 'great_explorer'],
    ['great_explorer', 'maniac_miner'],

    // Tier 6 <-> Tier 7
    ['block_head', 'speedy_mineman'],
    ['keep_it_cool', 'powder_buff'],
    ['great_explorer', 'fortunate_mineman'],

    // Tier 7 <-> Tier 8
    ['speedy_mineman', 'no_stone_unturned'],
    ['powder_buff', 'steady_hand'],
    ['fortunate_mineman', 'surveyor'],

    // Tier 8 horizontal chain
    ['miners_blessing', 'no_stone_unturned'],
    ['no_stone_unturned', 'strong_arm'],
    ['strong_arm', 'steady_hand'],
    ['steady_hand', 'warm_heart'],
    ['warm_heart', 'surveyor'],
    ['surveyor', 'mineshaft_mayhem'],

    // Tier 8 <-> Tier 9
    ['no_stone_unturned', 'metal_head'],
    ['steady_hand', 'rags_to_riches'],
    ['surveyor', 'eager_adventurer'],

    // Tier 9 <-> Tier 10
    ['metal_head', 'crystalline'],
    ['rags_to_riches', 'mining_master'],
    ['eager_adventurer', 'vanguard_seeker'],

    // Tier 10 horizontal chain
    ['gemstone_infusion', 'crystalline'],
    ['crystalline', 'gifts_from_the_departed'],
    ['gifts_from_the_departed', 'mining_master'],
    ['mining_master', 'dead_mans_chest'],
    ['dead_mans_chest', 'vanguard_seeker'],
    ['vanguard_seeker', 'sheer_force'],
];

export function normalizePerkName(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/[\u00A7]./g, '')
        .replace(/[^a-z0-9]/g, '');
}

export const PERKS_BY_ID = {};
export const PERKS_BY_KEY = {};
export const ADJACENCY = {};

RAW_PERKS.forEach((p) => {
    const perk = Object.assign({}, p);
    PERKS_BY_ID[perk.id] = perk;
    PERKS_BY_KEY[normalizePerkName(perk.name)] = perk;
    PERKS_BY_KEY[normalizePerkName(perk.id)] = perk;
    ADJACENCY[perk.id] = [];
});

// Common spelling aliases users might type
const ALIASES = {
    oldschool: 'old_school',
    old_schooled: 'old_school',
    oldschooled: 'old_school',
    seasonedminemen: 'seasoned_mineman',
    speedyminemen: 'speedy_mineman',
    fortunateminemen: 'fortunate_mineman',
    deadmanschest: 'dead_mans_chest',
    minersblessing: 'miners_blessing',
    cotm: 'core_of_the_mountain',
    msb: 'mining_speed_boost',
};
Object.keys(ALIASES).forEach((alias) => {
    if (PERKS_BY_ID[ALIASES[alias]]) PERKS_BY_KEY[alias] = PERKS_BY_ID[ALIASES[alias]];
});

RAW_EDGES.forEach(([a, b]) => {
    if (!ADJACENCY[a] || !ADJACENCY[b]) throw new Error('Invalid HOTM edge: ' + a + ' <-> ' + b);
    if (!ADJACENCY[a].includes(b)) ADJACENCY[a].push(b);
    if (!ADJACENCY[b].includes(a)) ADJACENCY[b].push(a);
});

export const ALL_PERKS = RAW_PERKS.map((p) => PERKS_BY_ID[p.id]);
export const ALL_EDGES = RAW_EDGES;

export function findPerkByName(name) {
    const key = normalizePerkName(name);
    if (!key) return null;
    if (PERKS_BY_KEY[key]) return PERKS_BY_KEY[key];
    for (let i = 0; i < ALL_PERKS.length; i++) {
        const nk = normalizePerkName(ALL_PERKS[i].name);
        if (nk.includes(key) || key.includes(nk)) return ALL_PERKS[i];
    }
    return null;
}

// Powder cost to go from (nextLevel - 1) to nextLevel.
// Official Hypixel SkyBlock Wiki formula: floor((nextLevel + 1)^exp) (or (nextLevel + 7)^5 for Mining Master).
export function getNextLevelCost(perkOrId, nextLevel) {
    const perk = typeof perkOrId === 'string' ? PERKS_BY_ID[perkOrId] : perkOrId;
    if (!perk || perk.powder === 'none' || nextLevel <= 1 || nextLevel > perk.max) return 0;
    const offset = perk.offset || 1;
    return Math.floor(Math.pow(nextLevel + offset, perk.exp));
}

export function getTotalPowderCost(perkOrId, targetLevel) {
    const perk = typeof perkOrId === 'string' ? PERKS_BY_ID[perkOrId] : perkOrId;
    if (!perk || perk.powder === 'none' || targetLevel <= 1) return 0;
    const clamped = Math.min(perk.max, targetLevel);
    let sum = 0;
    for (let lvl = 2; lvl <= clamped; lvl++) {
        sum += getNextLevelCost(perk, lvl);
    }
    return sum;
}

// Base activity perk scores (value of having the perk unlocked & maxed relative to others).
// Scales from 0 (irrelevant) to 100 (must-have core perk).
const ACTIVITY_SCORES = {
    'Dwarven Commissions': {
        mining_speed: 95,
        efficient_miner: 95,
        titanium_insanium: 90,
        mining_fortune: 55,
        mining_speed_boost: 85,
        pickobolus: 75,
        precision_mining: 55,
        luck_of_the_cave: 45,
        quick_forge: 30,
        sky_mall: 80,
        old_school: 45,
        professional: 70,
        mole: 30,
        gem_lover: 25,
        seasoned_mineman: 65,
        front_loaded: 25,
        daily_grind: 45,
        core_of_the_mountain: 100,
        daily_powder: 50,
        tunnel_vision: 15,
        block_head: 20,
        keep_it_cool: 15,
        great_explorer: 15,
        maniac_miner: 40,
        speedy_mineman: 90,
        powder_buff: 70,
        fortunate_mineman: 45,
        miners_blessing: 35,
        steady_hand: 15,
        metal_head: 85,
        rags_to_riches: 20,
        eager_adventurer: 15,
        mining_master: 15,
    },
    'Glacite Commissions': {
        mining_speed: 90,
        efficient_miner: 90,
        mining_fortune: 55,
        titanium_insanium: 20,
        mining_speed_boost: 85,
        pickobolus: 65,
        precision_mining: 50,
        sky_mall: 80,
        old_school: 40,
        professional: 70,
        mole: 25,
        gem_lover: 40,
        seasoned_mineman: 60,
        daily_grind: 40,
        core_of_the_mountain: 100,
        daily_powder: 45,
        keep_it_cool: 95,
        lonesome_miner: 50,
        speedy_mineman: 92,
        powder_buff: 80,
        fortunate_mineman: 45,
        no_stone_unturned: 70,
        strong_arm: 85,
        steady_hand: 60,
        warm_heart: 92,
        surveyor: 85,
        mineshaft_mayhem: 80,
        metal_head: 75,
        rags_to_riches: 60,
        eager_adventurer: 75,
        crystalline: 60,
        gifts_from_the_departed: 55,
        mining_master: 50,
        dead_mans_chest: 65,
        vanguard_seeker: 70,
        sheer_force: 60,
        gemstone_infusion: 45,
    },
    'Crystal Hollows Gemstones': {
        mining_speed: 95,
        mining_fortune: 98,
        efficient_miner: 25,
        mining_speed_boost: 95,
        precision_mining: 55,
        sky_mall: 65,
        old_school: 85,
        professional: 88,
        mole: 30,
        gem_lover: 100,
        seasoned_mineman: 35,
        front_loaded: 55,
        core_of_the_mountain: 100,
        block_head: 35,
        keep_it_cool: 20,
        lonesome_miner: 30,
        speedy_mineman: 92,
        powder_buff: 60,
        fortunate_mineman: 95,
        steady_hand: 85,
        metal_head: 30,
        rags_to_riches: 40,
        gemstone_infusion: 92,
        mining_master: 100,
        sheer_force: 30,
    },
    'Glacite Gemstones': {
        mining_speed: 92,
        mining_fortune: 98,
        efficient_miner: 25,
        mining_speed_boost: 88,
        precision_mining: 50,
        sky_mall: 65,
        old_school: 82,
        professional: 85,
        gem_lover: 100,
        seasoned_mineman: 35,
        front_loaded: 45,
        core_of_the_mountain: 100,
        keep_it_cool: 90,
        lonesome_miner: 35,
        speedy_mineman: 92,
        powder_buff: 65,
        fortunate_mineman: 95,
        no_stone_unturned: 45,
        steady_hand: 85,
        warm_heart: 88,
        surveyor: 65,
        mineshaft_mayhem: 75,
        rags_to_riches: 82,
        eager_adventurer: 60,
        gemstone_infusion: 95,
        crystalline: 70,
        mining_master: 100,
        dead_mans_chest: 45,
        vanguard_seeker: 55,
    },
    'Glacite Mineshafts': {
        mining_speed: 85,
        mining_fortune: 90,
        efficient_miner: 45,
        mining_speed_boost: 82,
        pickobolus: 55,
        sky_mall: 75,
        old_school: 70,
        professional: 75,
        gem_lover: 88,
        seasoned_mineman: 40,
        core_of_the_mountain: 100,
        keep_it_cool: 95,
        lonesome_miner: 50,
        speedy_mineman: 85,
        powder_buff: 82,
        fortunate_mineman: 85,
        no_stone_unturned: 80,
        strong_arm: 65,
        steady_hand: 65,
        warm_heart: 92,
        surveyor: 98,
        mineshaft_mayhem: 95,
        metal_head: 60,
        rags_to_riches: 95,
        eager_adventurer: 92,
        crystalline: 92,
        gifts_from_the_departed: 96,
        mining_master: 95,
        dead_mans_chest: 98,
        vanguard_seeker: 98,
        gemstone_infusion: 80,
        sheer_force: 45,
    },
    'Powder Grinding': {
        mining_speed: 70,
        mining_fortune: 35,
        efficient_miner: 40,
        pickobolus: 55,
        mining_speed_boost: 45,
        sky_mall: 75,
        professional: 55,
        mole: 100,
        gem_lover: 20,
        seasoned_mineman: 45,
        daily_grind: 45,
        core_of_the_mountain: 100,
        daily_powder: 65,
        great_explorer: 100,
        powder_buff: 100,
        block_head: 45,
        speedy_mineman: 65,
        fortunate_mineman: 35,
        no_stone_unturned: 55,
        surveyor: 40,
    },
    Excavator: {
        mining_speed: 60,
        mining_fortune: 50,
        efficient_miner: 35,
        sky_mall: 65,
        core_of_the_mountain: 100,
        keep_it_cool: 75,
        powder_buff: 100,
        no_stone_unturned: 100,
        warm_heart: 70,
        surveyor: 85,
        mineshaft_mayhem: 80,
        rags_to_riches: 55,
        eager_adventurer: 60,
        dead_mans_chest: 85,
        gifts_from_the_departed: 90,
        vanguard_seeker: 85,
        crystalline: 60,
    },
    'Scatha Mining': {
        mining_speed: 75,
        mining_fortune: 55,
        efficient_miner: 30,
        luck_of_the_cave: 30,
        mining_speed_boost: 60,
        sky_mall: 70,
        professional: 65,
        mole: 95,
        gem_lover: 30,
        seasoned_mineman: 40,
        core_of_the_mountain: 100,
        great_explorer: 80,
        powder_buff: 80,
        lonesome_miner: 45,
        speedy_mineman: 65,
        miners_blessing: 95,
        block_head: 55,
    },
    'Mining Bot (Ores)': {
        mining_speed: 96,
        mining_fortune: 98,
        efficient_miner: 95,
        titanium_insanium: 70,
        mining_speed_boost: 90,
        pickobolus: 75,
        precision_mining: 60,
        sky_mall: 75,
        old_school: 92,
        professional: 80,
        mole: 35,
        gem_lover: 30,
        seasoned_mineman: 45,
        core_of_the_mountain: 100,
        block_head: 90,
        speedy_mineman: 95,
        powder_buff: 55,
        fortunate_mineman: 95,
        metal_head: 95,
        strong_arm: 85,
        sheer_force: 92,
    },
};

export function getPerkActivityScore(perkId, activity, priority) {
    const table = ACTIVITY_SCORES[activity] || ACTIVITY_SCORES['Crystal Hollows Gemstones'];
    let score = table[perkId] || 10; // Small baseline so bridge perks remain slightly positive

    const p = PERKS_BY_ID[perkId];
    if (!p) return 0;

    // Apply the exact tailored boost map for the chosen activity + sub-choice
    const subchoices = getSubchoicesForActivity(activity);
    const chosen = subchoices.find((s) => s.id === priority || s.label === priority);
    if (chosen && chosen.boost && chosen.boost[perkId]) {
        score *= chosen.boost[perkId];
    }
    return score;
}
