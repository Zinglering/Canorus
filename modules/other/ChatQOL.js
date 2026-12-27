// V6 ChatQOL: duplicate chat message stacking (x2, x3, ...) cleanly scoped to ModuleBase lifecycle.

import { MCComponent, stripFormatting } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';

// Lines that say nothing new, from a week of real chat. Macros still get to read them, they are only not shown.
const NOISE = {
    lobby: [/(joined|slid into|spooked into|sled into) the lobby!/, /^\s*➤ You have reached your Hype limit/, /^You have \d+ unclaimed (leveling|achievement) rewards!/, /^\s*Click here to view them!$/, /found an? .*Mystery Box!$/, /^\[WATCHDOG ANNOUNCEMENT\]/, /^Watchdog has banned/, /^Staff have banned/, /^Blacklisted modifications are/],
    warp: [/^Warping\.\.\.$/, /^Warping you to/, /^Sending to server /, /^You are playing on profile: /, /^Profile ID: /, /^Request join for /, /^Finding player\.\.\.$/, /^You laid an egg!$/],
    combat: [/^Your .+ hit \d+ enem(y|ies) for [\d,.]+ damage\.$/, /^There are blocks in the way!$/, /^This ability is on cooldown for \d+s\.$/, /^You do not have enough mana to do this!$/, /^Your Slayer Kill gave you/, /^\s*Granted you \+[\d.,]+x? /],
    bazaar: [/^\[Bazaar\] (Putting goods in escrow|Cancelling order|Submitting (sell offer|buy order)|Claiming order|Executing instant (sell|buy))\.\.\./],
};

export const isNoise = (kinds, line) => Object.keys(NOISE).some((kind) => kinds[kind] && NOISE[kind].some((r) => r.test(line)));

class ChatQOLModule extends ModuleBase {
    constructor() {
        super({
            name: 'Chat QOL',
            subcategory: 'Quality of Life',
            description: 'Hides chat lines nobody needs and counts repeated ones (x2, x3, ...).',
            tooltip: 'Macros still see everything.',
            theme: '#9ec5fe',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this._lastMessage = null;
        this._repeatCount = 1;

        this.hide = {};
        this.addToggle('Count Repeats', (v) => (this.stack = !!v), 'The same line again only gets a counter.', true);
        this.addToggle('Hide Lobby Lines', (v) => (this.hide.lobby = !!v), 'People joining the lobby, reward reminders and Watchdog announcements.', true);
        this.addToggle('Hide Warp Lines', (v) => (this.hide.warp = !!v), 'Warping, sending to server, profile id.', true);
        this.addToggle('Hide Combat Lines', (v) => (this.hide.combat = !!v), 'Ability damage, cooldowns, mana and blocks in the way.', false);
        this.addToggle('Hide Bazaar Steps', (v) => (this.hide.bazaar = !!v), 'Putting goods in escrow, submitting, claiming.', true);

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
        if (isNoise(this.hide, stripFormatting(raw))) {
            cancel(event);
            return;
        }
        if (!this.stack) return;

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
