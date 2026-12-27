// Every command with what it does. The ones that need nothing typed can be run from here.

import { Screen } from './Screen';
import { FontSizes, RADIUS, THEME, clamp, cut, drawRight, drawRound, drawText, faded, getTextWidth, wrap } from './UiTheme';

const BODY = FontSizes.BODY;

export const OSSM_COMMANDS = [
    {
        id: 'oss',
        usage: '/oss',
        aliases: '/ossm, /v6',
        category: 'CORE',
        summary: 'Opens the menu.',
        args: [],
        examples: ['/oss', '/ossm'],
        runnable: true,
    },
    {
        id: 'help',
        usage: '/oss help',
        aliases: '/ossm help',
        category: 'CORE',
        summary: 'Opens this list.',
        args: [],
        examples: ['/oss help'],
        runnable: false,
    },
    {
        id: 'networth',
        usage: '/networth [player]',
        aliases: null,
        category: 'CORE',
        summary: 'Shows what you own and what it is worth, and searches all your storages for an item.',
        args: [{ name: '[player]', desc: 'Somebody else. Without a name it shows you.' }],
        examples: ['/networth'],
        runnable: true,
    },
    {
        id: 'profile',
        usage: '/oss profile <name>',
        aliases: '/oss preset <name>',
        category: 'CORE',
        summary: 'Switches to another profile: how fast and how careful all macros behave.',
        args: [
            { name: '<name>', desc: 'Profile ID: lax, balanced, grinder, stealth, comm_rush, or turbo.' },
        ],
        examples: ['/oss profile balanced', '/oss profile stealth', '/oss profile turbo'],
        runnable: false,
    },
    {
        id: 'toggle',
        usage: '/oss toggle <module>',
        aliases: '/oss t <module>',
        category: 'MACROS',
        summary: 'Turns a module on or off. A part of its name is enough.',
        args: [
            { name: '<module>', desc: 'Full or partial module name (e.g. powder, glacite, combat, esp).' },
        ],
        examples: ['/oss toggle powder', '/oss toggle glacite commission', '/oss t combat'],
        runnable: false,
    },
    {
        id: 'stop',
        usage: '/oss stop',
        aliases: '/ossm stop',
        category: 'CORE',
        summary: 'Stops every running macro at once.',
        args: [],
        examples: ['/oss stop'],
        runnable: true,
    },
    {
        id: 'streamer',
        usage: '/oss streamer [test]',
        aliases: '/v6 streamer',
        category: 'CORE',
        summary: 'Turns streamer mode on or off: nothing of Canorus is drawn or written in chat.',
        args: [
            { name: '[test]', desc: 'Optional: runs a live human-typing simulation in chat (/call maddox).' },
        ],
        examples: ['/oss streamer', '/oss streamer test'],
        runnable: true,
    },
    {
        id: 'refuel',
        usage: '/oss refuel',
        aliases: '/v6refuel',
        category: 'MACROS',
        summary: 'Refuels your drill now.',
        args: [],
        examples: ['/oss refuel'],
        runnable: true,
    },
    {
        id: 'sell',
        usage: '/oss sell',
        aliases: '/v6sell',
        category: 'MACROS',
        summary: 'Sells the items you chose from your inventory now.',
        args: [],
        examples: ['/oss sell'],
        runnable: true,
    },
    {
        id: 'bzcleanup',
        usage: '/oss bzcleanup',
        aliases: '/v6 bzcleanup',
        category: 'MACROS',
        summary: 'Cleans up the orders of the Bazaar to NPC macro.',
        args: [],
        examples: ['/oss bzcleanup'],
        runnable: true,
    },
    {
        id: 'croesus',
        usage: '/oss croesus [action] [item]',
        aliases: '/v6croesus',
        category: 'CROESUS',
        summary: 'Claims dungeon chests at Croesus, refreshes prices, or changes which items count.',
        args: [
            { name: '[action]', desc: 'Optional: go (toggle), api (refresh prices), alwaysbuy, worthless, or reset.' },
            { name: '[item]', desc: 'Optional item ID when toggling alwaysbuy or worthless lists.' },
        ],
        examples: ['/oss croesus', '/oss croesus api', '/oss croesus alwaysbuy NECRON_HANDLE'],
        runnable: false,
    },
    {
        id: 'goto',
        usage: '/oss goto <x> <y> <z>',
        aliases: '/v6debug goto',
        category: 'NAV',
        summary: 'Walks to a block.',
        args: [
            { name: '<x> <y> <z>', desc: 'Numeric world coordinates to navigate to on foot.' },
        ],
        examples: ['/oss goto 512 135 512'],
        runnable: false,
    },
    {
        id: 'fly',
        usage: '/oss fly <x> <y> <z>',
        aliases: '/v6debug fly',
        category: 'NAV',
        summary: 'Flies to a block.',
        args: [
            { name: '<x> <y> <z>', desc: 'Numeric world coordinates to fly toward.' },
        ],
        examples: ['/oss fly 0 120 0'],
        runnable: false,
    },
    {
        id: 'ew',
        usage: '/oss ew <x> <y> <z>',
        aliases: '/v6debug ew',
        category: 'NAV',
        summary: 'Etherwarps to a block, with as many jumps as it takes.',
        args: [
            { name: '<x> <y> <z>', desc: 'Numeric target coordinates for Fast Etherwarp.' },
        ],
        examples: ['/oss ew -42 128 310'],
        runnable: false,
    },
    {
        id: 'status',
        usage: '/oss status',
        aliases: '/v6debug',
        category: 'DEBUG',
        summary: 'Writes in chat what is running and how everything is doing.',
        args: [],
        examples: ['/oss status'],
        runnable: true,
    },
    {
        id: 'dump',
        usage: '/oss dump [action]',
        aliases: '/v6dump',
        category: 'DEBUG',
        summary: 'Saves a log to Canorus/dumps/latest.log, for finding out what went wrong.',
        args: [
            { name: '[action]', desc: 'Optional: latest (default save), status (buffer counts), or clear.' },
        ],
        examples: ['/oss dump', '/oss dump status', '/oss dump clear'],
        runnable: true,
    },
    {
        id: 'compute',
        usage: '/oss compute [restart]',
        aliases: '/v6debug compute',
        category: 'DEBUG',
        summary: 'Shows how the calculator is doing, or restarts it.',
        args: [
            { name: '[restart]', desc: 'Optional: restarts the Rust compute sidecar binary.' },
        ],
        examples: ['/oss compute', '/oss compute restart'],
        runnable: true,
    },
    {
        id: 'alert',
        usage: '/oss alert',
        aliases: '/v6debug alert',
        category: 'DEBUG',
        summary: 'Shows the alert banner once, so you know what it looks like.',
        args: [],
        examples: ['/oss alert'],
        runnable: true,
    },
    {
        id: 'notify',
        usage: '/oss notify',
        aliases: '/v6debug notify',
        category: 'DEBUG',
        summary: 'Shows a sample notification.',
        args: [],
        examples: ['/oss notify'],
        runnable: true,
    },
];

const word = (text) => text.charAt(0) + text.slice(1).toLowerCase();

class HelpScreen extends Screen {
    constructor() {
        super('Canorus Help', 'Commands', 680, 400);
        this.selected = OSSM_COMMANDS[0];
        this.runner = null;
    }

    setRunner(fn) {
        this.runner = fn;
    }

    draw(area) {
        const side = clamp(area.width * 0.42, 170, 280);
        const rect = { x: area.x + 3, y: area.y, width: side, height: area.height - 10 };
        const top = this.list('commands', rect, OSSM_COMMANDS.length * 22);
        for (let i = 0; i < OSSM_COMMANDS.length; i++) {
            const c = OSSM_COMMANDS[i];
            const row = { x: area.x + 9, y: top + i * 22, width: side - 16, height: 21 };
            const on = c === this.selected;
            const f = this.fade(c.id, this.over(row));
            if (on || f) drawRound(row.x, row.y, row.width, row.height, RADIUS.CONTROL, on ? THEME.hover : faded('hover', f * 0.5));
            const kind = word(c.category);
            drawText(cut(c.usage, row.width - getTextWidth(kind, BODY) - 26, BODY, on), row.x + 8, row.y + 10, BODY, on || f ? THEME.text : THEME.muted, on);
            drawRight(kind, row.x + row.width - 8, row.y + 10, BODY, THEME.muted);
            this.hit(row, () => {
                this.selected = c;
                this.toTop('command');
            });
        }
        this.endList();
        drawRound(area.x + side + 8, area.y, area.width - side - 18, area.height - 10, RADIUS.CARD, THEME.raised);

        const c = this.selected;
        const run = c.runnable && this.runner;
        const x = area.x + side + 24;
        const w = area.width - side - 50;
        const parts = [];
        const add = (text, size, col, bold, gap) => wrap(text, w, size).forEach((line, i) => parts.push({ line, size, col, bold, gap: i ? 0 : gap || 0 }));
        add(c.usage, FontSizes.HEAD, THEME.text, true);
        if (c.aliases) add('Also: ' + c.aliases, BODY, THEME.muted, false, 3);
        add(c.summary, BODY, THEME.text, false, 8);
        if (c.args.length) add('What to type', BODY, THEME.text, true, 10);
        c.args.forEach((a) => {
            add(a.name, BODY, THEME.accent, false, 3);
            add(a.desc, BODY, THEME.muted, false);
        });
        add('Examples', BODY, THEME.text, true, 10);
        c.examples.forEach((e) => add(e, BODY, THEME.muted, false));
        const room = { x: x - 4, y: area.y + 10, width: w + 14, height: area.height - (run ? 60 : 30) };
        let y = this.list('command', room, parts.reduce((sum, p) => sum + p.gap + (p.size === BODY ? 13 : 17), 6)) + 8;
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            y += p.gap;
            drawText(p.line, x, y, p.size, p.col, p.bold);
            y += p.size === BODY ? 13 : 17;
        }
        this.endList();
        if (run) {
            this.button({ x: x + w - 90, y: area.y + area.height - 43, width: 90, height: 21 }, 'Run it', 'main', () => {
                this.close();
                this.runner(c.id);
            });
        }
    }
}

export const CommandHelpGui = new HelpScreen();
