// V6 ProfileHider: replaces your username client-side across HUD/chat with automatic unload cleanup.

import { isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';

class ProfileHiderModule extends ModuleBase {
    constructor() {
        super({
            name: 'Profile Hider',
            subcategory: 'Visuals',
            description: 'Replaces your name on your own screen, for pictures and streams.',
            tooltip: 'Nobody else sees a difference.',
            theme: '#64748b',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.customName = 'Player';

        this.addTextInput(
            'Display Name',
            'Player',
            (v) => {
                this.customName = String(v || '').trim() || 'Player';
                if (this.enabled) this._apply();
            },
            'Replacement username shown locally.'
        );

        this.on('tick', () => this._apply());
    }

    onEnable() {
        this._apply();
    }

    onDisable() {
        try {
            Client.setNameReplacement(null, null);
        } catch (error) {}
    }

    _apply() {
        if (!isWorldReady()) return;
        const realName = Player.getName?.();
        if (!realName) return;
        try {
            Client.setNameReplacement(String(realName), this.customName || 'Player');
        } catch (error) {}
    }
}

export const ProfileHider = new ProfileHiderModule();
