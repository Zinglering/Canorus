// Short commands party members can write in party chat: !warp, !ptme, !allinvite, !coords, !ping, !tps, !fps.

import { getChatEventText, sendServerCommand } from '../../core/Compat';
import { humanTicks } from '../../core/Humanize';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { ServerInfo } from '../../services/ServerInfo';

const PAUSE_MS = 3000;

// "Party > [MVP+] Name: !warp" -> { name, word }
export function readPartyCommand(line) {
    const m = String(line).match(/^Party > (?:\[[^\]]+\] )?(\w{1,16})(?: \S)?: [!.](\w+)\s*$/);
    return m ? { name: m[1], word: m[2].toLowerCase() } : null;
}

class PartyCommandsModule extends ModuleBase {
    constructor() {
        super({
            name: 'Party Commands',
            subcategory: 'Quality of Life',
            description: 'Answers !warp, !ptme, !allinvite, !coords, !ping, !tps and !fps in party chat.',
            tooltip: 'Anyone in your party can use them. Not answered while a macro runs.',
            theme: '#c084fc',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.nextAt = 0;
        const say = (text) => () => 'pc ' + text();
        const words = {};
        const add = (title, list, tooltip, on) => {
            const wordsOf = Object.keys(list);
            this.addToggle(title, (v) => wordsOf.forEach((w) => (words[w] = v ? list[w] : null)), tooltip, on);
        };
        add('Warp', { warp: () => 'p warp', w: () => 'p warp' }, '!warp warps the party to you.', true);
        add('Give Leader', { ptme: (name) => 'p transfer ' + name, pt: (name) => 'p transfer ' + name }, '!ptme makes whoever writes it the party leader.', false);
        add('All Invite', { allinvite: () => 'p settings allinvite', allinv: () => 'p settings allinvite' }, '!allinvite switches inviting for everybody on, or off again.', true);
        add('Coordinates', { coords: say(() => 'x: ' + Math.floor(Player.getX()) + ', y: ' + Math.floor(Player.getY()) + ', z: ' + Math.floor(Player.getZ())) }, '!coords tells the party where you are.', true);
        add('Ping, TPS and FPS', {
            ping: say(() => 'Ping: ' + Math.round(ServerInfo.getPing()) + ' ms'),
            tps: say(() => 'TPS: ' + Number(ServerInfo.getTPS()).toFixed(1)),
            fps: say(() => 'FPS: ' + Client.getFPS()),
        }, '!ping, !tps and !fps.', true);
        this.on('chat', (event) => {
            const c = readPartyCommand(getChatEventText(event));
            const make = c && Object.prototype.hasOwnProperty.call(words, c.word) && words[c.word];
            if (!make || Date.now() < this.nextAt || MacroCoordinator.isAnyMacroRunning()) return;
            this.nextAt = Date.now() + PAUSE_MS;
            this.scheduleTicks(humanTicks(8), () => sendServerCommand(make(c.name)));
        });
    }
}

export const PartyCommands = new PartyCommandsModule();
