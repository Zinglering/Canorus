// V6 AgaricusCapTriggerbot: clicks red mushroom Agaricus Caps in The Rift while holding Wand of Farming.

import { getItemDisplayName, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { MovementController } from '../../core/Navigation';
import { WorldInfo } from '../../services/WorldInfo';

class AgaricusCapModule extends ModuleBase {
    constructor() {
        super({
            name: 'Agaricus Cap Triggerbot',
            subcategory: 'Rift',
            description: 'Breaks Agaricus Caps in the Rift when you look at them.',
            tooltip: 'Hold the Wand of Farming.',
            theme: '#fb7185',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.cooldownMs = 1000;
        this.requireWand = true;
        this.riftOnly = true;
        this.includeBrown = false;
        this._readyAtMs = 0;

        this.addSlider('Click Cooldown (ms)', 200, 2500, 1000, (v) => (this.cooldownMs = Math.max(200, Math.min(2500, Number(v) || 1000))), 'Minimum delay between automatic mushroom clicks.');
        this.addToggle('Require Wand of Farming', (v) => (this.requireWand = !!v), 'Only clicks while holding Wand of Farming.', true);
        this.addToggle('Rift Area Only', (v) => (this.riftOnly = !!v), 'Restricts triggerbot to The Rift.', true);
        this.addToggle('Include Brown Mushrooms', (v) => (this.includeBrown = !!v), 'Also triggers on brown_mushroom blocks.', false);

        this.on('tick', () => this._onTick());
    }

    onEnable() {
        this._readyAtMs = 0;
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui()) return;
        const now = Date.now();
        if (now < this._readyAtMs) return;
        if (this.riftOnly && WorldInfo.getArea() !== 'The Rift') return;
        if (this.requireWand && !getItemDisplayName(Player.getHeldItem()).includes('Wand of Farming')) return;

        const target = Player.lookingAt();
        const reg = String(target?.type?.getRegistryName?.() || '');
        const match = reg === 'minecraft:red_mushroom' || (this.includeBrown && reg === 'minecraft:brown_mushroom');
        if (!match) return;

        MovementController.leftClick();
        this._readyAtMs = now + this.cooldownMs;
    }
}

export const AgaricusCapTriggerbot = new AgaricusCapModule();
