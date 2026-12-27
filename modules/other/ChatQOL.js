// V6 ChatQOL: duplicate chat message stacking (x2, x3, ...) cleanly scoped to ModuleBase lifecycle.

import { MCComponent } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';

class ChatQOLModule extends ModuleBase {
    constructor() {
        super({
            name: 'Chat QOL',
            subcategory: 'Other',
            description: 'Stacks consecutive duplicate chat messages with a counter (x2, x3, ...).',
            tooltip: 'Reduces chat clutter by collapsing repeated messages.',
            theme: '#9ec5fe',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this._lastMessage = null;
        this._repeatCount = 1;

        this.on('chat', (event) => this._onChat(event));
    }

    onEnable() {
        this._lastMessage = null;
        this._repeatCount = 1;
    }

    onDisable() {
        this._lastMessage = null;
        this._repeatCount = 1;
    }

    _onChat(event) {
        const msgObj = event?.message;
        if (!msgObj || typeof msgObj.getUnformattedText !== 'function') return;
        const raw = String(msgObj.getUnformattedText() || '');
        if (!raw.trim()) return;

        if (this._lastMessage !== null && raw.toLowerCase() === this._lastMessage.toLowerCase()) {
            cancel(event);
            this._repeatCount++;
            const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            ChatLib.deleteChat(new RegExp('^' + escaped + '( §7\\(x\\d+\\))?$'));
            const chatHud = Client.getChatGui();
            if (!chatHud) return;
            const stacked = msgObj.copy().append(MCComponent.literal(' §7(x' + this._repeatCount + ')'));
            chatHud.addClientSystemMessage(stacked);
            return;
        }

        this._lastMessage = raw;
        this._repeatCount = 1;
    }
}

export const ChatQOL = new ChatQOLModule();
