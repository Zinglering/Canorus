// V6 CancelInteract: cancels unwanted block right-click packets when throwing Ender Pearls.

import { ServerboundUseItemOnPacket, isAirBlock } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';

const INTERACTION_WHITELIST = new Set([
    'minecraft:lever',
    'minecraft:chest',
    'minecraft:trapped_chest',
    'minecraft:stone_button',
    'minecraft:oak_button',
    'minecraft:spruce_button',
    'minecraft:birch_button',
    'minecraft:jungle_button',
    'minecraft:acacia_button',
    'minecraft:dark_oak_button',
    'minecraft:mangrove_button',
    'minecraft:cherry_button',
    'minecraft:bamboo_button',
    'minecraft:polished_blackstone_button',
    'minecraft:crimson_button',
    'minecraft:warped_button',
    'minecraft:pale_oak_button',
]);

class CancelInteractModule extends ModuleBase {
    constructor() {
        super({
            name: 'Cancel Interact',
            subcategory: 'Quality of Life',
            description: 'Cancels block interactions when throwing Ender Pearls.',
            tooltip: 'Allows pearl throws against non-interactive blocks.',
            theme: '#7c90db',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this._cancelUntilMs = 0;

        this.on('playerInteract', (action, pos) => this._onPlayerInteract(action, pos));
        this.on('packetSent', (_packet, event) => {
            if (Date.now() <= this._cancelUntilMs) cancel(event);
        }, { filteredClass: ServerboundUseItemOnPacket });
    }

    onDisable() {
        this._cancelUntilMs = 0;
    }

    _onPlayerInteract(action, pos) {
        if (!action || !String(action).includes('UseBlock') || !pos) return;
        const held = Player.getHeldItem();
        if (!held || String(held.type?.getRegistryName?.() || '').toLowerCase() !== 'minecraft:ender_pearl') return;
        const block = World.getBlockAt(pos.x, pos.y, pos.z);
        if (!block || isAirBlock(block)) return;
        const reg = String(block.type?.getRegistryName?.() || '').toLowerCase();
        if (!INTERACTION_WHITELIST.has(reg)) {
            this._cancelUntilMs = Date.now() + 50;
        }
    }
}

export const CancelInteract = new CancelInteractModule();
