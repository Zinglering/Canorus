// The picture of each category: the item from the game itself.

import { safeJavaType } from '../core/Compat';
import { color, drawRect } from './UiTheme';

const Items = safeJavaType('net.minecraft.world.item.Items');
const ItemStack = safeJavaType('net.minecraft.world.item.ItemStack');
const NAMES = {
    Home: 'COMPASS', Mining: 'DIAMOND_PICKAXE', Farming: 'WHEAT', Foraging: 'OAK_SAPLING', Combat: 'IRON_SWORD', Bazaar: 'GOLD_INGOT', Skills: 'EXPERIENCE_BOTTLE',
    Rift: 'AMETHYST_SHARD', 'Party Games': 'FIREWORK_ROCKET', 'Murder Mystery': 'BOW', Utilities: 'REDSTONE', Visuals: 'ENDER_EYE', 'Quality of Life': 'FEATHER', Other: 'BOOK', Appearance: 'PAINTING',
};
const made = {};

export function categoryIcon(category) {
    const name = NAMES[category] || NAMES.Other;
    if (!made[name]) made[name] = new ItemStack(Items[name]);
    return made[name];
}

// Crisp 8x8 pixel-art Heart of the Mountain crystal-mountain icon drawn directly on Skia Render2D.
const HOTM_PIXELS = [
    '..SSSS..',
    '.SDDDDS.',
    'DDPWWPDD',
    'DPWLLWPD',
    'DPVLLVPD',
    'DDPVVPDD',
    '.DDPPDD.',
    '..DDDD..',
];
const HOTM_PALETTE = {
    S: color(0xe2e8f0), // snow cap
    D: color(0x23272e), // dark mountain rock
    P: color(0x6b21a8), // deep amethyst border
    V: color(0x9333ea), // violet crystal
    L: color(0xc084fc), // bright lavender crystal
    W: color(0xf5d0fe), // crystal highlight
};

export function drawHotmLogo(x, y, size) {
    const cell = size / 8;
    for (let r = 0; r < 8; r++) {
        const row = HOTM_PIXELS[r];
        for (let c = 0; c < 8; c++) {
            const ch = row[c];
            if (ch === '.') continue;
            drawRect(x + c * cell, y + r * cell, cell + 0.25, cell + 0.25, HOTM_PALETTE[ch]);
        }
    }
    return true;
}
