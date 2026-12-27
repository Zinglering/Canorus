// What macros that click through server menus have in common: reading the menu, and working off a list of steps, one per tick.

import { getItemDisplayName, getItemLore, isInSignGui, sendServerCommand, stripFormatting } from './Compat';
import { humanMs } from './Humanize';
import { ModuleBase } from './Lifecycle';
import { WorldInfo } from '../services/WorldInfo';

const STEP_MS = 7000;
const RETRY_MS = 1800;

export const plain = (text) => stripFormatting(String(text || '')).replace(/^[^A-Za-z0-9]+/, '').trim();
export const key = (text) => plain(text).toLowerCase();
export const coins = (text) => {
    const m = String(text).replace(/,/g, '').match(/([\d.]+)\s*([kmb]?)/i);
    return m ? Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1) : NaN;
};
export const inLore = (item, regex) => {
    const lore = getItemLore(item);
    for (let i = 0; i < lore.length; i++) {
        const m = String(lore[i]).match(regex);
        if (m) return m;
    }
    return null;
};

export function menuItems() {
    const menu = Client.isInGui() ? Player.getContainer() : null;
    const items = menu ? menu.getItems() : null;
    const out = [];
    if (!items) return out;
    for (let slot = 0; slot < items.length - 36; slot++) {
        if (!items[slot]) continue;
        const name = plain(getItemDisplayName(items[slot]));
        if (name) out.push({ slot, name, item: items[slot] });
    }
    return out;
}
export const title = () => (Client.isInGui() && Player.getContainer() ? plain(Player.getContainer().getName()).toLowerCase() : '');
export const find = (name) => menuItems().find((s) => s.name.toLowerCase() === name.toLowerCase());

export function bagItems() {
    const inv = Player.getInventory();
    const items = inv ? inv.getItems() : null;
    const out = [];
    for (let i = 0; items && i < 36; i++) out.push(items[i] || null);
    return out;
}
export const freeSlots = () => bagItems().filter((it) => !it).length;
export const countItem = (name) => bagItems().reduce((n, it) => n + (it && key(getItemDisplayName(it)) === key(name) ? Number(it.getStackSize()) : 0), 0);

// Something about this one item, not a fault of the macro. `mild`: only its price moved, so the next item can follow at once.
export const skip = (why, mild) => Object.assign(new Error(why), { soft: true, mild: !!mild });

export class MenuMacro extends ModuleBase {
    _bookKey() {
        const profile = WorldInfo.getTabLines().map((l) => String(l).match(/^\s*Profile: (\w+)/)).find((m) => m);
        return profile ? 'book_' + String(Player.getName()).toLowerCase() + '_' + profile[1].toLowerCase() : null;
    }

    _runStep(now) {
        const step = this.steps[0];
        if (!step.at) step.at = now;
        try {
            if (now - step.at > (step.limit || STEP_MS)) throw skip('stuck at "' + step.label + '" in "' + title() + '"');
            if (step.run(step, now) && this.steps[0] === step) this.steps.shift();
        } catch (error) {
            this._failedTask(error);
        }
    }

    _do(task, id, steps) {
        this.task = task;
        this.taskId = id;
        this.taskDelay = 0;
        this.ack = null;
        this.steps = steps;
    }

    _command(command, ready) {
        return {
            label: '/' + command,
            limit: 9000,
            run: (step, now) => {
                if (ready()) return true;
                if (now >= (step.next || 0)) {
                    step.next = now + 3000;
                    sendServerCommand(command);
                }
                return false;
            },
        };
    }

    // Waits for a button, lets a person's reaction time pass, clicks, and clicks again if the menu did not react.
    // `once`: for the click that spends money. It is never repeated, no answer means finding out what happened.
    _click(name, button, check, done, once) {
        return {
            label: 'click ' + (typeof name === 'function' ? 'the right row or button' : name),
            run: (step, now) => {
                if (step.clicked && (done ? done() : title() !== step.title)) return true;
                if (step.clicked && (once || now - step.clicked < RETRY_MS)) return false;
                const slot = typeof name === 'function' ? name() : find(name);
                if (!slot) {
                    step.seen = 0;
                    return false;
                }
                if (!step.seen) step.seen = now + humanMs(this.taskDelay || this.clickDelay);
                if (now < step.seen) return false;
                if (check) check(slot.item);
                step.title = title();
                step.clicked = now;
                Player.getContainer().click(slot.slot, false, button || 'LEFT');
                return false;
            },
        };
    }

    _sign(text) {
        return {
            label: 'sign',
            run: (step, now) => {
                if (!isInSignGui()) return !!step.done;
                if (!step.seen) step.seen = now + humanMs(this.clickDelay * 1.4);
                if (now < step.seen) return false;
                Client.setSignLine(0, String(text()));
                Client.currentGui.close();
                step.done = true;
                step.seen = now + RETRY_MS;
                return false;
            },
        };
    }

    _then(label, fn) {
        return { label, run: () => (fn(), true) };
    }

    _acked(regex) {
        return () => !!this.ack && regex.test(this.ack);
    }
}
