// Keys for the menus people open all day. Which key does what is set in the game's own Controls, under Canorus.

import { sendServerCommand } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { KeybindStore } from '../../core/Resources';

const MENUS = { Pets: 'pets', Wardrobe: 'wardrobe', Storage: 'storage', Equipment: 'equipment', Craft: 'craft', Bazaar: 'bz', 'Auction House': 'ah' };
const PAUSE_MS = 400;

class CommandKeysModule extends ModuleBase {
    constructor() {
        super({
            name: 'Command Keys',
            subcategory: 'Quality of Life',
            description: 'Opens pets, wardrobe, storage and more with one key, plus three commands of your own.',
            tooltip: 'Set the keys in the game\'s Options, Controls, under Canorus.',
            theme: '#fdba74',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.nextAt = 0;
        const key = (title, command) => KeybindStore.create('Canorus ' + title, Keyboard.KEY_NONE, 'Canorus', () => this._send(command()));
        Object.keys(MENUS).forEach((title) => key(title, () => MENUS[title]));
        const own = {};
        for (let i = 1; i <= 3; i++) {
            const n = i;
            this.addTextInput('Own Command ' + n, '', (v) => (own[n] = String(v || '')), 'For example: warp hub');
            key('Own Command ' + n, () => own[n]);
        }
    }

    _send(command) {
        if (!this.enabled || !command || Client.isInGui() || Date.now() < this.nextAt || MacroCoordinator.isAnyMacroRunning()) return;
        this.nextAt = Date.now() + PAUSE_MS;
        sendServerCommand(command);
    }
}

export const CommandKeys = new CommandKeysModule();
