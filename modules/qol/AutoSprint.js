// Holds the sprint key while you play yourself. Macros press their own keys.

import { getMinecraft } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { MovementController } from '../../core/Navigation';

class AutoSprintModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Sprint',
            subcategory: 'Quality of Life',
            description: 'Always sprints when you walk forward.',
            tooltip: 'Pauses in menus and while a macro runs.',
            theme: '#38bdf8',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.holding = false;
        this.on('tick', () => this._tick());
    }

    onDisable() {
        this._release();
    }

    _tick() {
        if (!this.enabled) return; // the loader still runs a tick that was due when we were turned off
        // The walker runs without a macro too, for /oss goto.
        if (Client.isInGui() || MovementController.getOwner() || MacroCoordinator.isAnyMacroRunning()) return this._release();
        const key = getMinecraft().options.keySprint;
        this.holding = true;
        // Only when it is up: with the game's own "Sprint: Toggle" every press switches it.
        if (!key.isDown()) key.setDown(true);
    }

    _release() {
        if (!this.holding) return;
        this.holding = false;
        const key = getMinecraft().options.keySprint;
        if (!key.isDown() || (MovementController.getOwner() && MovementController.getInputSnapshot().sprint)) return;
        key.setDown(false);
        if (key.isDown()) key.setDown(true);
    }
}

export const AutoSprint = new AutoSprintModule();
