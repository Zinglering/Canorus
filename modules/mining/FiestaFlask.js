// Drinks a Fiesta Flask from the hotbar while a mining macro runs and no flask effect is left.
// The time left is tracked here (counting only during a Mining Fiesta, as the effect pauses otherwise);
// when it reads empty, the tab footer and then /effects are checked before anything is drunk.

import {
    closeCurrentContainer,
    getItemDisplayName,
    getItemLore,
    isWorldReady,
    sendServerCommand,
    useHeldItem
} from '../../core/Compat';
import { httpRequest } from '../../core/Concurrency';
import { findSlotInSnapshot, getContainerSnapshot } from '../../core/GuiSession';
import { MacroCoordinator, ModuleBase, v6Log } from '../../core/Lifecycle';
import { ConfigStore } from '../../config/ConfigStore';
import { WorldInfo } from '../../services/WorldInfo';

const NAME = 'Fiesta Flask';
const DURATION_MS = 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const ELECTION_URL = 'https://api.hypixel.net/v2/resources/skyblock/election';

export function isFiestaElection(body) {
    const mayor = body && body.mayor;
    if (!mayor) return false;
    const perks = (mayor.perks || []).concat(mayor.minister && mayor.minister.perk ? [mayor.minister.perk] : []);
    return perks.some((p) => String(p && p.name) === 'Mining Fiesta');
}

// "Remaining: 59:51" (or h:mm:ss) in the /effects lore. Unreadable counts as a full hour, so nothing is wasted.
export function remainingMs(lore) {
    for (let i = 0; i < lore.length; i++) {
        const m = String(lore[i]).match(/Remaining:\s*(\d[\d:]*\d)/);
        if (m) return m[1].split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000;
    }
    return DURATION_MS;
}

// Tab footer line, e.g. "Fiesta Flask I 59m". 0 means the footer does not list a flask.
export function footerFlaskMs(footer) {
    const line = String(footer || '')
        .replace(/\u00A7./g, '')
        .match(/Fiesta Flask[^\n]*/);
    if (!line) return 0;
    let ms = 0;
    line[0].replace(/(\d+)\s*([hms])/g, (all, n, unit) => (ms += n * { h: 3600000, m: 60000, s: 1000 }[unit]));
    return ms || DURATION_MS;
}

class FiestaFlaskModule extends ModuleBase {
    constructor() {
        super({
            name: NAME,
            subcategory: 'Mining',
            description: 'Drinks a Fiesta Flask from your hotbar during a Mining Fiesta when none is active.',
            tooltip: 'Checks /effects before drinking.',
            theme: '#e6a23c',
            showEnabledToggle: false,
        });
        this.auto = true;
        this.addToggle('Auto Fiesta Flask', (v) => (this.auto = v), 'Only during Mining Fiesta, while a mining macro runs.', true);

        this.leftMs = Number(ConfigStore.getValue(NAME, 'leftMs', 0)) || 0;
        this.fiesta = false;
        this.fiestaCheckedAt = 0;
        this.lastTickAt = 0;
        this.retryAt = 0;
        this.drink = null;
        this.check = null;
        this.heldFlasks = 0;

        register('tick', () => this._onTick(Date.now()));
        register('command', (action, minutes) => {
            if (String(action) === 'active') this._setLeft(Math.min(60, Number(minutes) || 60) * 60000);
            else if (String(action) === 'clear') this._setLeft(0);
            this.retryAt = 0;
            this.message('Time left: ' + Math.ceil(this.leftMs / 60000) + 'm, Mining Fiesta: ' + this.fiesta);
        }).setName('flask');
    }

    _setLeft(ms) {
        this.leftMs = Math.max(0, ms);
        ConfigStore.setValue(NAME, 'leftMs', this.leftMs);
    }

    _checkFiesta(now) {
        if (this.fiestaCheckedAt && now - this.fiestaCheckedAt < RETRY_MS) return;
        this.fiestaCheckedAt = now;
        httpRequest({ url: ELECTION_URL, json: true, timeout: 8000 }).then(
            (body) => (this.fiesta = isFiestaElection(body)),
            (error) => v6Log(NAME, 'election check failed: ' + error)
        );
    }

    _findFlasks() {
        const inv = Player.getInventory();
        let count = 0;
        let slot = -1;
        for (let i = 0; inv && i < 36; i++) {
            const stack = inv.getStackInSlot(i);
            if (!stack || !getItemDisplayName(stack).toLowerCase().includes('fiesta flask')) continue;
            count += Number(stack.getStackSize?.() || 1);
            if (slot < 0 && i < 9) slot = i;
        }
        return { count, slot };
    }

    _onTick(now) {
        const elapsed = this.lastTickAt ? Math.min(now - this.lastTickAt, 1000) : 0;
        this.lastTickAt = now;
        const area = isWorldReady() ? String(WorldInfo.getArea() || 'unknown') : 'unknown';
        if (area === 'unknown') {
            if (this.drink) this.releaseHotbar(false);
            this.drink = null;
            this.check = null;
            this.heldFlasks = 0;
            return;
        }
        this._checkFiesta(now);
        if (this.fiesta && this.leftMs > 0) this._setLeft(this.leftMs - elapsed);
        if (this.check) return this._tickCheck(now);
        if (Client.isInGui()) {
            this.heldFlasks = 0;
            return;
        }

        const flasks = this._findFlasks();
        if (this.drink) return this._tickDrink(now, flasks);

        // One flask gone from the hand with no menu open: it was drunk by hand.
        if (this.heldFlasks && flasks.count === this.heldFlasks - 1) this._setLeft(DURATION_MS);
        const held = Player.getInventory()?.getStackInSlot(Player.getHeldItemIndex());
        const holding = !!held && getItemDisplayName(held).toLowerCase().includes('fiesta flask');
        this.heldFlasks = holding ? flasks.count : 0;

        if (!this.auto || !this.fiesta || this.leftMs > 0 || now < this.retryAt || flasks.slot < 0 || holding) return;
        if (MacroCoordinator.getTopLevelMacro()?.subcategory !== 'Mining') return;
        const shown = footerFlaskMs(TabList.getFooter());
        if (shown) return this._setLeft(shown);
        this.check = { at: now, readAt: 0, title: '' };
        sendServerCommand('effects');
    }

    _tickCheck(now) {
        const c = this.check;
        const snap = getContainerSnapshot();
        const title = snap ? snap.title : '';
        // The Close button marks a filled menu; a new title marks the next page.
        const ready = /active effects/i.test(title) && title !== c.title && findSlotInSnapshot(snap, 'close') >= 0;
        if (!ready) {
            c.readAt = 0;
            if (now - c.at < 5000) return;
            if (/active effects/i.test(title)) closeCurrentContainer();
            this.check = null;
            this.retryAt = now + RETRY_MS;
            this.message('Could not read /effects, not drinking. Retrying in 10m.');
            return;
        }
        if (!c.readAt) c.readAt = now;
        if (now - c.readAt < 500) return;

        const found = findSlotInSnapshot(snap, 'fiesta flask');
        const next = findSlotInSnapshot(snap, 'next page');
        if (found < 0 && next >= 0) {
            c.title = title;
            c.at = now;
            c.readAt = 0;
            Player.getContainer().click(next, false, 'LEFT');
            return;
        }
        closeCurrentContainer();
        this.check = null;
        if (found >= 0) {
            this._setLeft(remainingMs(getItemLore(snap.items[found])));
            this.message('Flask already active, ' + Math.ceil(this.leftMs / 60000) + 'm left.');
            return;
        }
        const flasks = this._findFlasks();
        if (flasks.slot >= 0) this._startDrink(now, flasks);
    }

    _startDrink(now, flasks) {
        // Mining macros re-equip the drill every tick; holding the hotbar above them stops that.
        if (!this.acquireHotbar(60)) {
            this.retryAt = now + RETRY_MS;
            this.message('Hotbar is busy, not drinking. Retrying in 10m.');
            return;
        }
        this.drink = { slot: flasks.slot, back: Player.getHeldItemIndex(), count: flasks.count, at: now, used: false };
        Player.setHeldItemIndex(flasks.slot);
    }

    _tickDrink(now, flasks) {
        const d = this.drink;
        const age = now - d.at;
        if (!d.used && flasks.count >= d.count) {
            // The server needs a couple of ticks to see the slot change; a macro may also have swapped back.
            if (age < 150) return;
            if (Player.getHeldItemIndex() !== d.slot) {
                // Never retry quickly here: every retry opens /effects again.
                this.releaseHotbar(false);
                this.drink = null;
                this.retryAt = now + RETRY_MS;
                this.message('Something switched away from the flask, not drinking. Retrying in 10m.');
                return;
            }
            useHeldItem();
            d.used = true;
            return;
        }
        if (flasks.count < d.count) {
            this._setLeft(DURATION_MS);
            this.message('Drank a Fiesta Flask (' + flasks.count + ' left).');
        } else if (age < 3000) {
            return;
        } else {
            this.retryAt = now + RETRY_MS;
            this.message('Flask was not used (one may already be active). Retrying in 10m.');
        }
        Player.setHeldItemIndex(d.back);
        this.releaseHotbar(false);
        this.drink = null;
    }
}

export const FiestaFlask = new FiestaFlaskModule();
