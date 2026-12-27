// V6 KloonHackingMacro: solves Rift Kloon hacking rows & picks matching terminal color via GuiSession.

import { getItemLore } from '../core/Compat';
import { GuiSession, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';

const TERMINALS = [
    { color: 'RED', x: -69, y: 65, z: -63 },
    { color: 'ORANGE', x: -44, y: 71, z: -62 },
    { color: 'YELLOW', x: -39, y: 71, z: -95 },
    { color: 'GREEN', x: -62, y: 71, z: -83 },
    { color: 'AQUA', x: -33, y: 70, z: -134.5 },
    { color: 'BLUE', x: -66.5, y: 72, z: -119 },
    { color: 'PURPLE', x: -89, y: 73, z: -115 },
    { color: 'PINK', x: -110, y: 73, z: -107 },
];

class KloonHackingModule extends ModuleBase {
    constructor() {
        super({
            name: 'Kloon Hacking Macro',
            subcategory: 'Rift',
            description: 'Solves the hacking terminals in the Rift.',
            tooltip: 'Also picks the color at the end.',
            theme: '#4cd964',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.solveHackingRows = true;
        this.solveColorPicker = true;
        this.colorClickCooldownMs = 500;
        this.terminalRadius = 8;
        this._clickedRows = new Set();
        this._lastColorClick = 0;
        this._clickInFlight = false;

        this.addToggle('Solve Hacking Rows', (v) => (this.solveHackingRows = !!v), 'Automatically clicks matching rows in the Hacking terminal menu.', true);
        this.addToggle('Auto Pick Terminal Color', (v) => (this.solveColorPicker = !!v), 'Automatically selects the terminal color based on your Rift coordinates.', true);
        this.addSlider('Color Click Cooldown (ms)', 200, 1500, 500, (v) => (this.colorClickCooldownMs = Math.max(200, Number(v) || 500)), 'Delay between color picker clicks.');
        this.addSlider('Terminal Match Radius', 4, 16, 8, (v) => (this.terminalRadius = Math.max(4, Number(v) || 8)), 'Distance in blocks from a Kloon terminal coordinate to auto-match its color.');

        this.on('tick', () => this._onTick());
        this.on('guiClosed', () => this._reset());
    }

    _reset() {
        this._clickedRows.clear();
        this._lastColorClick = 0;
        this._clickInFlight = false;
        this.releaseGui();
    }

    onEnable() {
        this._reset();
    }

    onDisable() {
        this._reset();
    }

    _clickContainerSlot(snap, slot, button, onDone) {
        const guiToken = this.acquireGui(30);
        if (!guiToken) return;
        const runId = (this._clickRunId = (this._clickRunId || 0) + 1);
        this._clickInFlight = true;
        const sessionToken = this.getSessionToken();

        GuiSession.clickSlot(guiToken, slot, {
            expectedContainerId: snap.containerId,
            button: button || 'LEFT',
            timeoutMs: 1200,
        })
            .then(() => {
                if (runId === this._clickRunId && this.isSessionValid(sessionToken) && typeof onDone === 'function') onDone();
            })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._clickRunId || !this.isSessionValid(sessionToken)) return;
                this._clickInFlight = false;
                this.releaseGui();
            });
    }

    _onTick() {
        if (!Client.isInGui() || this._clickInFlight) return;
        const snap = getContainerSnapshot();
        if (!snap) return;

        if (this.solveHackingRows && (snap.title === 'Hacking' || snap.title === 'Hacking (As seen on CSI)')) {
            for (let row = 0; row < 5; row++) {
                const targetItem = snap.items[2 + row];
                const slot = 11 + 10 * row;
                const rowItem = snap.items[slot];
                const targetSize = targetItem ? Number(targetItem.getStackSize()) : 0;
                const rowSize = rowItem ? Number(rowItem.getStackSize()) : 0;

                if (!targetSize || rowSize !== targetSize) {
                    this._clickedRows.delete(row);
                    continue;
                }
                if (!this._clickedRows.has(row)) {
                    this._clickedRows.add(row);
                    this._clickContainerSlot(snap, slot, 'MIDDLE');
                    return;
                }
            }
            return;
        }

        if (!this.solveColorPicker || snap.title !== 'Hacked Terminal Color Picker' || Date.now() - this._lastColorClick < this.colorClickCooldownMs) return;

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let matchedTerminal = null;
        for (let i = 0; i < TERMINALS.length; i++) {
            const t = TERMINALS[i];
            if (Math.hypot(px - t.x, py - t.y, pz - t.z) < this.terminalRadius) {
                matchedTerminal = t;
                break;
            }
        }
        if (!matchedTerminal) return;

        for (let slot = 0; slot < snap.size; slot++) {
            const item = snap.items[slot];
            if (!item) continue;
            const lore = getItemLore(item);
            let found = false;
            for (let j = 0; j < lore.length; j++) {
                if (lore[j].includes(matchedTerminal.color)) {
                    found = true;
                    break;
                }
            }
            if (found) {
                this._lastColorClick = Date.now();
                this._clickContainerSlot(snap, slot, 'LEFT');
                return;
            }
        }
    }
}

export const KloonHackingMacro = new KloonHackingModule();
