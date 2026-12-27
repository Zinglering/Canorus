// V6 InventoryWalk: keeps physical movement keys active in non-chat GUIs safely on the main thread.
// Replaces V5's Netty-thread KeyBind.setState() mutations with PacketInbox + main-thread tick sync.

import { ClientboundOpenScreenPacket, ServerboundContainerClickPacket, getMinecraft } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { TypingState } from '../../ui/UiTheme';

class InventoryWalkModule extends ModuleBase {
    constructor() {
        super({
            name: 'Inventory Walk',
            subcategory: 'Quality of Life',
            description: 'Lets you walk while a menu is open.',
            tooltip: 'Stops for a moment when you click, and while you type.',
            theme: '#38bdf8',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this._clicked = false;
        this._lastClickMs = 0;
        this._keybinds = null;

        this.on('tick', () => this._onTick());
        this.on('packetSent', () => {
            this._clicked = true;
            this._lastClickMs = Date.now();
        }, { filteredClass: ServerboundContainerClickPacket });
        this.packetInbox(
            ClientboundOpenScreenPacket,
            () => true,
            () => {
                this._clicked = false;
            }
        );
    }

    _ensureKeybinds() {
        if (this._keybinds) return this._keybinds;
        const opts = getMinecraft().options;
        this._keybinds = [
            new KeyBind(opts.keyUp),
            new KeyBind(opts.keyLeft),
            new KeyBind(opts.keyRight),
            new KeyBind(opts.keyDown),
            new KeyBind(opts.keyJump),
            new KeyBind(opts.keySprint),
            new KeyBind(opts.keyShift),
        ];
        return this._keybinds;
    }

    _releaseAll() {
        if (!this._keybinds) return;
        for (let i = 0; i < this._keybinds.length; i++) {
            this._keybinds[i].setState(false);
        }
    }

    onDisable() {
        this._clicked = false;
        this._lastClickMs = 0;
        this._releaseAll();
    }

    _onTick() {
        if (!Client.isInGui()) {
            this._clicked = false;
            return;
        }
        if (Client.isInChat() || TypingState.isTyping) {
            this._releaseAll();
            return;
        }

        const binds = this._ensureKeybinds();
        const allowMove = !this._clicked || Date.now() - this._lastClickMs > 400;
        for (let i = 0; i < binds.length; i++) {
            const kb = binds[i];
            kb.setState(allowMove && !!kb.isPhysicalKeyDown());
        }
    }
}

export const InventoryWalk = new InventoryWalkModule();
