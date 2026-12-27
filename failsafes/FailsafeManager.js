// V6 FailsafeManager: immutable in-memory config, monotonic timestamp grace periods (zero setTimeout),
// true time-based intensity decay, macro-lifecycle-gated failsafe activation, and tick-based reaction scheduling.

import { isWorldReady } from '../core/Compat';
import { cancelTasksByOwner, scheduleTicks } from '../core/Concurrency';
import { MacroCoordinator } from '../core/Lifecycle';
import { createResourceTracker } from '../core/Resources';
import { AlertUtils } from '../services/AlertUtils';
import { showNotification } from '../services/NotificationManager';

const INTENSITY_DECAY_PER_SEC = 4;
const ALERT_INTENSITY_THRESHOLD = 100;

class FailsafeManagerService {
    constructor() {
        this._failsafes = [];
        this._active = false;
        this._graceUntilMs = 0;
        this._intensity = 0;
        this._intensityUpdatedAt = Date.now();
        this._alertThreshold = ALERT_INTENSITY_THRESHOLD;

        this._config = {
            masterEnabled: true,
            reactionDelayMs: 600,
            playerProximityDistance: 3,
            playSoundOnCheck: true,
            intensityDecayPerSec: INTENSITY_DECAY_PER_SEC,
            enabled: {
                'Chat Mention': true,
                'Player Grief': true,
                Rotation: true,
                'Slot Change': true,
                TP: true,
                Velocity: true,
            },
        };

        this._coordResources = createResourceTracker('FailsafeCoordinator');
        this._coordResources.on('tick', () => this._syncActivation());
        this._coordResources.on('worldUnload', () => this._onWorldUnload());
        this._coordResources.on('worldLoad', () => this.extendGrace(1500));
        this._coordResources.skyblockEvent('serverchange', () => this.extendGrace(2000));
        this._coordResources.skyblockEvent('death', () => this.extendGrace(2000));
        this._coordResources.skyblockEvent('warp', () => this.extendGrace(2000));
        this._coordResources.onCleanup(() => this._deactivateAll());
        this._coordResources.activate();
    }

    registerFailsafe(failsafe) {
        if (!failsafe || this._failsafes.indexOf(failsafe) !== -1) return;
        this._failsafes.push(failsafe);
        if (this._active && typeof failsafe.activate === 'function') {
            failsafe.activate();
        }
    }

    configure(partial) {
        if (!partial || typeof partial !== 'object') return;
        const nextEnabled = Object.assign({}, this._config.enabled, typeof partial.enabled === 'object' ? partial.enabled : {});
        if (typeof partial.teleport === 'boolean') nextEnabled.TP = partial.teleport;
        if (typeof partial.rotation === 'boolean') nextEnabled.Rotation = partial.rotation;
        if (typeof partial.velocity === 'boolean') nextEnabled.Velocity = partial.velocity;
        if (typeof partial.slotChange === 'boolean') nextEnabled['Slot Change'] = partial.slotChange;
        if (typeof partial.chatMention === 'boolean') nextEnabled['Chat Mention'] = partial.chatMention;
        if (typeof partial.playerGrief === 'boolean') nextEnabled['Player Grief'] = partial.playerGrief;

        const nextMaster =
            typeof partial.masterEnabled === 'boolean'
                ? partial.masterEnabled
                : typeof partial.enabled === 'boolean'
                ? partial.enabled
                : this._config.masterEnabled;

        if (Number.isFinite(partial.alertThreshold)) {
            this._alertThreshold = Math.max(25, Math.min(300, Number(partial.alertThreshold)));
        }

        this._config = {
            masterEnabled: nextMaster,
            reactionDelayMs: Number.isFinite(partial.reactionDelayMs)
                ? Math.max(0, partial.reactionDelayMs)
                : this._config.reactionDelayMs,
            playerProximityDistance: Number.isFinite(partial.playerProximityDistance)
                ? Math.max(1, partial.playerProximityDistance)
                : this._config.playerProximityDistance,
            playSoundOnCheck:
                typeof partial.playSoundOnCheck === 'boolean' ? partial.playSoundOnCheck : this._config.playSoundOnCheck,
            intensityDecayPerSec: Number.isFinite(partial.intensityDecayPerSec)
                ? Math.max(1, Math.min(30, Number(partial.intensityDecayPerSec)))
                : this._config.intensityDecayPerSec,
            enabled: nextEnabled,
        };
        AlertUtils.setSoundEnabled(this._config.playSoundOnCheck);
        this._syncActivation();
    }

    getConfig() {
        return this._config;
    }

    isFailsafeEnabled(name) {
        if (!this._config.masterEnabled) return false;
        return this._config.enabled[name] !== false;
    }

    isActive() {
        return this._config.masterEnabled && this._active && isWorldReady() && MacroCoordinator.isFailsafeMacroRunning();
    }

    isInGracePeriod() {
        return Date.now() < this._graceUntilMs;
    }

    extendGrace(durationMs) {
        const ms = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000;
        const target = Date.now() + ms;
        if (target > this._graceUntilMs) this._graceUntilMs = target;
    }

    getReactionDelayTicks() {
        const ms = Math.max(0, (this._config.reactionDelayMs || 600) - 50);
        return Math.max(1, Math.round(ms / 50));
    }

    _updateIntensityDecay() {
        const now = Date.now();
        const elapsedSec = Math.max(0, (now - this._intensityUpdatedAt) / 1000);
        this._intensityUpdatedAt = now;
        if (this._intensity > 0 && elapsedSec > 0) {
            const decay = Number.isFinite(this._config.intensityDecayPerSec)
                ? this._config.intensityDecayPerSec
                : INTENSITY_DECAY_PER_SEC;
            this._intensity = Math.max(0, this._intensity - elapsedSec * decay);
        }
    }

    getIntensity() {
        this._updateIntensityDecay();
        return Math.round(this._intensity * 10) / 10;
    }

    incrementIntensity(amount) {
        this._updateIntensityDecay();
        const add = Number.isFinite(amount) && amount > 0 ? amount : 0;
        this._intensity += add;
        return this._intensity;
    }

    resetIntensity() {
        this._intensity = 0;
        this._intensityUpdatedAt = Date.now();
    }

    scheduleReaction(fn) {
        if (typeof fn !== 'function') return null;
        const scheduledAt = Date.now();
        return scheduleTicks(
            this.getReactionDelayTicks(),
            () => {
                if (!this.isActive() || this.isInGracePeriod() || scheduledAt < this._graceUntilMs) return;
                fn();
            },
            { owner: 'FailsafeManager', scope: 'world' }
        );
    }

    emitTrigger(type, severity, description, pressure) {
        if (!this.isActive()) return;
        const sev = String(severity || 'medium').toUpperCase();
        ChatLib.chat('&c&l[Canorus Failsafe - ' + type + '] &f' + description);

        const totalIntensity = this.incrementIntensity(pressure);
        const toastType = sev === 'VERY HIGH' || sev === 'HIGH' ? 'DANGER' : 'WARNING';
        showNotification(type + ' Failsafe (' + sev + ')', description, toastType, 5000);

        if (totalIntensity >= this._alertThreshold) {
            AlertUtils.triggerReaction({
                headline: 'Canorus FAILSAFE: ' + type.toUpperCase() + ' DETECTED!',
                stopMacros: true,
            });
            this.resetIntensity();
        }
    }

    _syncActivation() {
        const shouldBeActive = this._config.masterEnabled && isWorldReady() && MacroCoordinator.isFailsafeMacroRunning();
        if (shouldBeActive && !this._active) {
            this._active = true;
            for (let i = 0; i < this._failsafes.length; i++) {
                if (typeof this._failsafes[i].activate === 'function') this._failsafes[i].activate();
            }
        } else if (!shouldBeActive && this._active) {
            this._deactivateAll();
        }
    }

    _deactivateAll() {
        this._active = false;
        cancelTasksByOwner('FailsafeManager');
        this.resetIntensity();
        for (let i = 0; i < this._failsafes.length; i++) {
            if (typeof this._failsafes[i].deactivate === 'function') this._failsafes[i].deactivate();
        }
    }

    _onWorldUnload() {
        this.extendGrace(1500);
        cancelTasksByOwner('FailsafeManager');
        this.resetIntensity();
        for (let i = 0; i < this._failsafes.length; i++) {
            if (typeof this._failsafes[i].reset === 'function') this._failsafes[i].reset();
        }
    }
}

export const FailsafeManager = new FailsafeManagerService();
