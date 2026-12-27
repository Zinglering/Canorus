// V6 Scheduler: NOT a toggle. It arms itself automatically the moment any top-level macro is turned on,
// runs a randomized work session, stops the macros and disconnects for a randomized break, then hands
// over to AutoReconnect to get back and restart the same macro. Shown as its own card under the macro card (right side).

import { ConfigStore } from '../../config/ConfigStore';
import { MCComponent, getMinecraft, isWorldReady } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { showNotification } from '../../services/NotificationManager';
import { AutoReconnect } from './AutoReconnect';

const STATE = {
    IDLE: 'Idle',
    RUNNING: 'Running',
    RESTING: 'Resting',
    RETURNING: 'Returning',
    PAUSED: 'Paused',
};

const STATE_KEY = 'schedulerState';

function formatDuration(ms) {
    const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
    if (m > 0) return m + 'm ' + (s < 10 ? '0' : '') + s + 's';
    return s + 's';
}

class SchedulerModule extends ModuleBase {
    constructor() {
        super({
            name: 'Scheduler',
            subcategory: 'Other',
            description: 'Takes breaks for you: leaves the server after a while, comes back and carries on.',
            tooltip: 'Off unless you turn it on.',
            theme: '#7c8cff',
            showEnabledToggle: true,
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.macroTimeMin = 80;
        this.macroTimeMax = 140;
        this.breakTimeMin = 50;
        this.breakTimeMax = 100;
        this.disconnectOnBreak = true;
        this.showCard = true;

        this.schedState = STATE.IDLE;
        this.trackedMacros = [];
        this.timerEnd = 0;
        this.sessionTotalMs = 0;
        this.breakDurationMs = 0;
        this.pausedRemainingMs = 0;
        this._loaded = false;

        this.addSlider(
            'Macro Duration Min (m)',
            1,
            240,
            80,
            (v) => {
                this.macroTimeMin = Math.max(1, Math.floor(Number(v) || 80));
            },
            'Shortest work session before a break.'
        );
        this.addSlider(
            'Macro Duration Max (m)',
            1,
            240,
            140,
            (v) => {
                this.macroTimeMax = Math.max(1, Math.floor(Number(v) || 140));
            },
            'Longest work session before a break.'
        );
        this.addSlider(
            'Break Duration Min (m)',
            1,
            180,
            50,
            (v) => {
                this.breakTimeMin = Math.max(1, Math.floor(Number(v) || 50));
            },
            'Shortest break length.'
        );
        this.addSlider(
            'Break Duration Max (m)',
            1,
            180,
            100,
            (v) => {
                this.breakTimeMax = Math.max(1, Math.floor(Number(v) || 100));
            },
            'Longest break length.'
        );
        this.addToggle(
            'Disconnect On Break',
            (v) => {
                this.disconnectOnBreak = !!v;
            },
            'Leave the server during breaks and rejoin SkyBlock afterwards (off = just pause macros).',
            true
        );
        this.addToggle(
            'Show Scheduler Card',
            (v) => {
                this.showCard = !!v;
            },
            'Shows the Scheduler card below the macro card on the right.',
            true
        );

        this.on('step', () => this._tick(), { delay: 1 });

        // Disabled by default (only runs if explicitly toggled ON by user)
        ConfigStore.setValue(this.name, STATE_KEY, { state: STATE.IDLE, trackedMacros: [], timerEnd: 0 });
    }

    onEnable() {}

    // ---------- persistence ----------
    _ensureLoaded() {
        if (this._loaded) return;
        this._loaded = true;
        const data = ConfigStore.getValue(this.name, STATE_KEY, null);
        if (!data || typeof data !== 'object') return;
        const values = [STATE.IDLE, STATE.RUNNING, STATE.RESTING, STATE.RETURNING, STATE.PAUSED];
        const saved = values.indexOf(data.state) !== -1 ? data.state : STATE.IDLE;
        this.schedState = saved === STATE.PAUSED ? STATE.IDLE : saved;
        this.trackedMacros = Array.isArray(data.trackedMacros) ? data.trackedMacros.filter((v) => typeof v === 'string') : [];
        this.timerEnd = Number.isFinite(data.timerEnd) ? data.timerEnd : 0;
        this.sessionTotalMs = Number.isFinite(data.sessionTotalMs) ? data.sessionTotalMs : 0;
        this.breakDurationMs = Number.isFinite(data.breakDurationMs) ? data.breakDurationMs : 0;
        // A saved RUNNING session means we were reloaded mid-session: macros are off now, so wait for the user.
        if (this.schedState === STATE.RUNNING) {
            this.pausedRemainingMs = Math.max(0, this.timerEnd - Date.now());
            this.timerEnd = 0;
            this.schedState = this.pausedRemainingMs > 0 ? STATE.PAUSED : STATE.IDLE;
        }
    }

    _save() {
        ConfigStore.setValue(this.name, STATE_KEY, {
            state: this.schedState,
            trackedMacros: this.trackedMacros,
            timerEnd: this.timerEnd,
            sessionTotalMs: this.sessionTotalMs,
            breakDurationMs: this.breakDurationMs,
        });
    }

    // ---------- helpers ----------
    _getSchedulableMacros() {
        const mods = MacroCoordinator.getAll();
        const out = [];
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === this || !m.isMacro || !m.enabled || m.parentOwner) continue;
            out.push(m.name);
        }
        return out;
    }

    _randomDuration(minMinutes, maxMinutes) {
        const lo = Math.min(minMinutes, maxMinutes);
        const hi = Math.max(minMinutes, maxMinutes);
        return (lo + Math.random() * (hi - lo)) * 60000;
    }

    _disconnect(reason) {
        try {
            const mc = getMinecraft();
            const handler = mc && typeof mc.getConnection === 'function' ? mc.getConnection() : null;
            if (!handler) return;
            const text = MCComponent.literal(String(reason || ''));
            handler.getConnection().disconnect(text);
        } catch (error) {
            console.error('[V6 Scheduler] disconnect error: ' + error);
        }
    }

    _stopTracked() {
        for (let i = 0; i < this.trackedMacros.length; i++) {
            const mod = MacroCoordinator.get(this.trackedMacros[i]);
            if (mod && mod.isMacro && mod.enabled) mod.abort('scheduler_break');
        }
    }

    // ---------- state machine ----------
    _tick() {
        if (!this.enabled) {
            if (this.schedState !== STATE.IDLE) {
                this.schedState = STATE.IDLE;
                this.trackedMacros = [];
                this.timerEnd = 0;
                this._save();
            }
            return;
        }
        this._ensureLoaded();
        switch (this.schedState) {
            case STATE.IDLE:
                this._handleIdle();
                break;
            case STATE.RUNNING:
                this._handleRunning();
                break;
            case STATE.PAUSED:
                this._handlePaused();
                break;
            case STATE.RESTING:
                this._handleResting();
                break;
            case STATE.RETURNING:
                this._handleReturning();
                break;
        }
    }

    _handleIdle() {
        if (!isWorldReady()) return;
        const enabled = this._getSchedulableMacros();
        if (enabled.length === 0) return;
        this.trackedMacros = enabled;
        this._beginSession();
        this.message('&aArmed for &f' + enabled.join(', ') + '&a — break in &f' + formatDuration(this.timerEnd - Date.now()) + '&a.');
    }

    _handleRunning() {
        const now = Date.now();
        const enabled = this._getSchedulableMacros();
        // A break waits until a mineshaft run is over.
        if (now >= this.timerEnd && enabled.length > 0 && enabled.indexOf('Glacite Mineshaft Macro') === -1) {
            this.trackedMacros = enabled; // what is running now is what gets restarted
            this._endSession();
            return;
        }
        // AutoReconnect deals with unexpected disconnects.
        if (!isWorldReady()) return;

        if (enabled.length === 0) {
            this.pausedRemainingMs = Math.max(0, this.timerEnd - now);
            this.timerEnd = 0;
            this.schedState = STATE.PAUSED;
            this._save();
            return;
        }

        let changed = enabled.length !== this.trackedMacros.length;
        for (let i = 0; !changed && i < enabled.length; i++) {
            if (this.trackedMacros.indexOf(enabled[i]) === -1) changed = true;
        }
        if (changed) {
            this.trackedMacros = enabled;
            this._save();
        }
    }

    _handlePaused() {
        if (!isWorldReady()) return;
        const enabled = this._getSchedulableMacros();
        if (enabled.length === 0) return;
        this.trackedMacros = enabled;
        this.timerEnd = Date.now() + this.pausedRemainingMs;
        this.sessionTotalMs = Math.max(this.sessionTotalMs, this.pausedRemainingMs);
        this.pausedRemainingMs = 0;
        this.schedState = STATE.RUNNING;
        this._save();
    }

    _handleResting() {
        if (Date.now() < this.timerEnd) return;
        if (this.trackedMacros.length === 0) {
            this.schedState = STATE.IDLE;
            this.timerEnd = 0;
            this._save();
            return;
        }
        this._beginReturn();
    }

    _handleReturning() {
        if (isWorldReady() && this._getSchedulableMacros().length > 0) {
            this._beginSession();
            return;
        }
        if (!AutoReconnect.isBusy()) {
            this.message('&cCould not restart the macro after the break.');
            this.schedState = STATE.IDLE;
            this._save();
        }
    }

    _beginSession() {
        this.schedState = STATE.RUNNING;
        this.timerEnd = Date.now() + this._randomDuration(this.macroTimeMin, this.macroTimeMax);
        this.sessionTotalMs = Math.max(1, this.timerEnd - Date.now());
        this._save();
    }

    _endSession() {
        this.breakDurationMs = this._randomDuration(this.breakTimeMin, this.breakTimeMax);
        const breakText = formatDuration(this.breakDurationMs);
        AutoReconnect.forget();
        this._stopTracked();
        this.message('&eSession over — resting for &f' + breakText + '&e.');
        showNotification('Scheduler Break', 'Resting for ' + breakText + '.', 'INFO', 4000);

        this.schedState = STATE.RESTING;
        this.timerEnd = Date.now() + this.breakDurationMs;
        this.sessionTotalMs = this.breakDurationMs;
        this._save();

        if (this.disconnectOnBreak) this._disconnect('Scheduler: Resting for ' + breakText);
    }

    _beginReturn() {
        this.schedState = STATE.RETURNING;
        this._save();
        AutoReconnect.resume(this.trackedMacros[0]);
    }

    // ---------- card ----------
    _timeLeftText() {
        if (this.schedState === STATE.PAUSED) return formatDuration(this.pausedRemainingMs) + ' (paused)';
        if (this.schedState === STATE.RETURNING) return 'Returning';
        return formatDuration(this.timerEnd - Date.now());
    }

    // For the HUD card: when the next break is, or when this one ends.
    getHudRow() {
        if (!this.showCard || !this.enabled) return null;
        if (this.schedState === STATE.IDLE || this.schedState === STATE.PAUSED) return null;
        const label = this.schedState === STATE.RESTING ? 'Break ends in' : this.schedState === STATE.RETURNING ? 'Schedule' : 'Next break in';
        return { label, value: this._timeLeftText(), tone: 'muted' };
    }
}

export const Scheduler = new SchedulerModule();
