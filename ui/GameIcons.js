// The picture of each category: the item from the game itself.

import { safeJavaType } from '../core/Compat';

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
