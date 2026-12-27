// V6 LeftClickEtherwarp: triggers sneak + right-click etherwarp on left-click while holding AOTV/AOTE.
// Uses MovementController lease so shift is always released cleanly on GUI open, unload, or disable.

import { getItemDisplayName } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { MovementController } from '../../core/Navigation';

class LeftClickEtherwarpModule extends ModuleBase {
    constructor() {
        super({
            name: 'Leftclick Etherwarp',
            subcategory: 'Quality of Life',
            description: 'Etherwarps when you left-click with an Aspect of the Void or End.',
            tooltip: 'Sneaks for a moment and right-clicks for you.',
            theme: '#a855f7',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.waitDurationMs = 50;
        this.allowAote = true;
        this.onlyOnGround = false;
        this._clickStartMs = 0;

        this.addSlider(
            'Sneak Delay (ms)',
            20,
            180,
            50,
            (value) => {
                this.waitDurationMs = Math.max(20, Math.floor(Number(value) || 50));
            },
            'Delay between pressing sneak and triggering right-click.'
        );
        this.addToggle('Allow Aspect of the End', (v) => (this.allowAote = !!v), 'Also triggers when holding an Etherwarp-tuned Aspect of the End.', true);
        this.addToggle('Only While Grounded', (v) => (this.onlyOnGround = !!v), 'Skips etherwarp if you are currently airborne.', false);

        this.on('tick', () => this._onTick());
        this.on('clicked', (_x, _y, button, isPressed) => this._onClick(button, isPressed));
    }

    onDisable() {
        this._clickStartMs = 0;
        this.releaseMovement();
    }

    _hasAspectHeld() {
        const name = getItemDisplayName(Player.getHeldItem());
        if (name.includes('Aspect of the Void')) return true;
        return this.allowAote && name.includes('Aspect of the End');
    }

    _onClick(button, isPressed) {
        if (!isPressed || button !== 0 || Client.isInGui()) return;
        if (!this._hasAspectHeld()) return;
        if (this.onlyOnGround && !Player.asPlayerMP?.()?.onGround?.()) return;

        const token = this.acquireMovement(15);
        if (!token) return;
        MovementController.setKey(token, 'shift', true);
        this._clickStartMs = Date.now();
    }

    _onTick() {
        if (this._clickStartMs <= 0) return;
        if (Client.isInGui() || !this._hasAspectHeld()) {
            this._clickStartMs = 0;
            this.releaseMovement();
            return;
        }
        if (Date.now() - this._clickStartMs >= this.waitDurationMs) {
            this._clickStartMs = 0;
            MovementController.rightClick(this._leases.movement);
            this.releaseMovement();
        }
    }
}

export const LeftClickEtherwarp = new LeftClickEtherwarpModule();
