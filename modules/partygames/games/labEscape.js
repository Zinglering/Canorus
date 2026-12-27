// Port of LabEscapeHandler.java: dig straight down, switching to the right tool after an optional delay.

import { S } from '../mod/settings';
import { createCamera } from '../mod/camera';

// Sandstone is excluded from the shovel list: the original matched it on "sand".
const SHOVEL = /dirt|^sand$|red_sand$|gravel|clay|soul|snow|mycelium|grass|podzol/;
const AXE = /_wood|_log|planks|fence|gate|chest|bookshelf|crafting|pumpkin|melon|door|(oak|spruce|birch|jungle|acacia)_(slab|stairs)/;

export function toolFor(block) {
    if (SHOVEL.test(block)) return 'shovel';
    return AXE.test(block) ? 'axe' : 'pickaxe';
}

export const labEscapeGame = {
    names: ['lab escape'],
    start: (k, s) => {
        s.done = false;
        s.block = null;
        s.tool = null;
        s.switchAt = 0;
        s.camera = createCamera('GENTLE', -89.5, 90);
    },
    frame: (k, s) => s.camera.frame(k),
    chat: (k, s, message) => {
        const text = message.toLowerCase();
        if (text.includes('reached the cake') && text.includes(String(Player.getName()).toLowerCase())) {
            s.done = true;
            k.keys({});
        }
    },
    tick: (k, s) => {
        if (s.done) return k.keys({});
        const m = k.me();
        s.camera.set(k, m.yaw, 90);
        const x = Math.floor(m.x);
        const z = Math.floor(m.z);
        const y = Math.floor(m.y);
        const air = (b) => b === 'air' || b === 'cave_air';
        let block = k.block(x, y - 1, z);
        if (air(block)) {
            const inside = k.block(x, y, z);
            const below = k.block(x, y - 2, z);
            if (!air(inside) && inside !== 'bedrock') block = inside;
            else if (!air(below) && below !== 'bedrock') block = below;
        }
        if (block.endsWith('cake')) {
            s.done = true;
            return k.keys({});
        }
        if (air(block) || block === 'bedrock') return k.keys({});

        const tool = toolFor(block);
        // "_axe" does not match "_pickaxe".
        const slot = k.slotOf((i) => i.endsWith('_' + tool));
        if (slot >= 0 && slot !== Number(Player.getHeldItemIndex())) {
            if (block !== s.block || s.tool !== tool) {
                s.block = block;
                s.tool = tool;
                s.switchAt = Date.now() + S.labDelay;
                if (S.labDelay > 0) return k.keys({});
            }
            if (Date.now() < s.switchAt) return k.keys({});
            Player.setHeldItemIndex(slot);
        }
        s.block = block;
        s.tool = tool;
        k.keys({ leftclick: true });
    },
};
