// V6 AutoHarp: solves Melody's Harp via GuiSession with customizable click button, timing, and timeout.

import { GuiSession, getContainerSnapshot } from '../../core/GuiSession';
import { ModuleBase } from '../../core/Lifecycle';

const NOTE_SLOTS = [37, 38, 39, 40, 41, 42, 43];
const CLICK_MODES = ['MIDDLE', 'LEFT', 'RIGHT'];

class AutoHarpModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Harp',
            subcategory: 'Foraging',
            description: 'Plays the songs of Melody\'s Harp while its menu is open.',
            tooltip: 'Set the delay and the way it clicks below.',
            theme: '#22c55e',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });

        this.delayTicks = 3;
        this.clickButton = 'MIDDLE';
        this.clickTimeoutMs = 600;
        this.enableAheadLook = true;
        this._notes = [];
        for (let i = 0; i < NOTE_SLOTS.length; i++) {
            this._notes.push({ slot: NOTE_SLOTS[i], clicked: false, cooldown: 0 });
        }

        this.addDropdown('Click Button', CLICK_MODES, 0, (_i, lbl) => (this.clickButton = String(lbl || 'MIDDLE')), 'Mouse button packet used to press Harp notes (MIDDLE avoids picking up items).');
        this.addSlider('Repeat Delay (ms)', 0, 500, 150, (v) => (this.delayTicks = Math.max(0, Math.round(Number(v || 0) / 50))), 'Tick delay before re-clicking stacked consecutive notes.');
        this.addSlider('Click Timeout (ms)', 250, 1500, 600, (v) => (this.clickTimeoutMs = Math.max(250, Math.min(1500, Number(v) || 600))), 'Maximum wait for each Harp slot click acknowledgement.');
        this.addToggle('Detect Stacked Notes', (v) => (this.enableAheadLook = !!v), 'Inspects the row above to re-arm stacked consecutive wool notes quickly.', true);

        this.on('tick', () => this._onTick());
        this.on('guiClosed', () => this._resetNotes());
    }

    _resetNotes() {
        for (let i = 0; i < this._notes.length; i++) {
            this._notes[i].clicked = false;
            this._notes[i].cooldown = 0;
        }
        this.releaseGui();
    }

    onEnable() {
        this._resetNotes();
    }

    onDisable() {
        this._resetNotes();
    }

    _onTick() {
        if (!Client.isInGui()) return;
        const snap = getContainerSnapshot();
        if (!snap || !snap.title.includes('Harp')) return;

        for (let i = 0; i < this._notes.length; i++) {
            const note = this._notes[i];
            if (note.cooldown > 0) note.cooldown--;

            const item = snap.items[note.slot];
            const reg = String(item?.type?.getRegistryName?.() || '').toLowerCase();
            if (!reg || reg.includes('terracotta')) {
                note.clicked = false;
                note.cooldown = 0;
                continue;
            }
            if (!reg.includes('quartz') || note.clicked || note.cooldown > 0) continue;

            const aboveItem = snap.items[note.slot - 9];
            const aboveReg = String(aboveItem?.type?.getRegistryName?.() || '').toLowerCase();
            if (this.enableAheadLook && aboveReg.includes('wool')) {
                note.cooldown = this.delayTicks;
            } else {
                note.clicked = true;
            }

            this._clickNote(snap.containerId, note.slot);
            return;
        }
    }

    _clickNote(containerId, slot) {
        const guiToken = this.acquireGui(35);
        if (!guiToken) return;
        const runId = (this._clickRunId = (this._clickRunId || 0) + 1);
        const sessionToken = this.getSessionToken();
        GuiSession.clickSlot(guiToken, slot, {
            expectedContainerId: containerId,
            button: this.clickButton,
            timeoutMs: this.clickTimeoutMs,
            instant: true,
        })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._clickRunId || !this.isSessionValid(sessionToken)) return;
                this.releaseGui();
            });
    }
}

export const AutoHarp = new AutoHarpModule();
