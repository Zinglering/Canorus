// Canorus AutoReconnect: automatically reconnects to mc.hypixel.net after unexpected disconnects,
// rejoins SkyBlock (/play skyblock), warps back to Base Camp (/warp camp) for Glacite macros,
// and cleanly resumes the top-level macro that was running before the disconnect.

import { getChatEventText, isWorldReady, sendServerCommand } from '../../core/Compat';
import { MacroCoordinator, ModuleBase, v6Log } from '../../core/Lifecycle';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';

const STATE = {
    WATCHING: 'WATCHING',
    WAIT_RECONNECT: 'WAIT_RECONNECT',
    CONNECTING: 'CONNECTING',
    JOIN_SKYBLOCK: 'JOIN_SKYBLOCK',
    WARP_BACK: 'WARP_BACK',
    RESUME_MACRO: 'RESUME_MACRO',
};

const SERVER_ADDRESS = 'mc.hypixel.net';
// Said in chat right before the server moves us somewhere else without a disconnect: a restart, a timeout, a kick to the lobby.
const MOVED_AWAY = /^(Evacuating to |Your connection timed out to the server|An? \w+ occurred in your connection)/;

// Where a macro has to be to work, and the warp that goes there.
const HOMES = [
    { macro: 'glacite', warp: 'warp camp', isThere: () => isInGlaciteCampOrTunnels() },
    { macro: 'fig macro', warp: 'warp galatea', isThere: () => WorldInfo.getArea() === 'Moonglade Marsh' },
];

function homeOf(name) {
    const lower = String(name || '').toLowerCase();
    return HOMES.find((home) => lower.includes(home.macro));
}

function isInSkyblockArea() {
    if (!isWorldReady()) return false;
    const area = String(WorldInfo.getArea() || '').trim().toLowerCase();
    if (!area || area === 'unknown' || area.includes('limbo') || area.includes('lobby')) return false;
    return true;
}

function isInGlaciteCampOrTunnels() {
    if (!isWorldReady()) return false;
    const area = String(WorldInfo.getArea() || '').trim();
    const sub = String(WorldInfo.getSubArea() || '').trim().toLowerCase();
    if (area === 'Glacite Tunnels') return true;
    if (area === 'Dwarven Mines') {
        if (sub.includes('glacite') || sub.includes('base camp') || sub.includes('fossil')) return true;
        if ((!sub || sub === 'unknown') && Number(Player.getZ()) >= 150) return true;
    }
    return false;
}

class AutoReconnectModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Reconnect',
            subcategory: 'Other',
            description: 'Automatically reconnects to Hypixel after disconnects, rejoins SkyBlock, warps back to where the macro works, and resumes your macro.',
            tooltip: 'Recovers cleanly from disconnects, server restarts, and kicks while macroing.',
            theme: '#2ec4b6',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.reconnectDelaySec = 10;
        this.maxRetries = 8;
        this.autoWarpCamp = true;
        this.resumeMacro = true;

        this._state = STATE.WATCHING;
        this._trackedMacroName = null;
        this._trackedMacroLastSeenAt = 0;
        this._worldDownSince = 0;
        this._nextActionAt = 0;
        this._retries = 0;
        this._skyblockAttempts = 0;
        this._warpCampAttempts = 0;

        this.addSlider(
            'Reconnect Delay (s)',
            4,
            60,
            10,
            (v) => (this.reconnectDelaySec = Math.max(4, Math.min(60, Math.floor(Number(v) || 10)))),
            'Base delay in seconds (+0-5s jitter) before reconnecting after a disconnect.'
        );
        this.addSlider(
            'Max Retries',
            1,
            20,
            8,
            (v) => (this.maxRetries = Math.max(1, Math.min(20, Math.floor(Number(v) || 8)))),
            'Maximum reconnect attempts before giving up.'
        );
        this.addToggle(
            'Auto /warp camp (Glacite)',
            (v) => (this.autoWarpCamp = !!v),
            'Automatically warps to /warp camp before resuming a Glacite macro, and to /warp galatea before resuming the Fig Macro.',
            true
        );
        this.addToggle(
            'Auto Resume Macro',
            (v) => (this.resumeMacro = !!v),
            'Automatically re-enables the macro that was running prior to the disconnect.',
            true
        );

        // Being moved turns the macro off, so notice it in chat.
        this.on('chat', (event) => {
            const text = getChatEventText(event);
            // The answer to /play skyblock in Limbo, whichever macro sent it. All of them try again later.
            if (text.startsWith('Use /lobby first') && (this.isBusy() || MacroCoordinator.isAnyMacroRunning())) sendServerCommand('lobby');
            if (!MOVED_AWAY.test(text)) return;
            const top = MacroCoordinator.getTopLevelMacro();
            if (!top || !top.enabled || !homeOf(top.name)) return;
            v6Log('AutoReconnect', 'moved away while running ' + top.name + ' -> going back: ' + text);
            this.resume(top.name);
            this._state = STATE.JOIN_SKYBLOCK;
            this._nextActionAt = Date.now() + 10000; // the move itself takes a few seconds
        });

        // Must run on a persistent step/tick trigger that keeps firing even on the DisconnectedScreen!
        this._bgTrigger = register('step', () => this._onStep()).setFps(2);
        this.toggle(true);
    }

    onDisable() {
        this._state = STATE.WATCHING;
        this._worldDownSince = 0;
        this._retries = 0;
    }

    _resetToWatching() {
        this._state = STATE.WATCHING;
        this._worldDownSince = 0;
        this._nextActionAt = 0;
        this._retries = 0;
        this._skyblockAttempts = 0;
        this._warpCampAttempts = 0;
    }

    // Used by the Scheduler: a planned break must not look like a crash.
    forget() {
        this._resetToWatching();
        this._trackedMacroName = null;
    }

    // Connect if needed, get back to SkyBlock (and camp), then start the macro.
    resume(macroName) {
        this.forget();
        this._trackedMacroName = macroName;
        this._state = STATE.WAIT_RECONNECT;
        this._nextActionAt = Date.now();
    }

    isBusy() {
        return this._state !== STATE.WATCHING;
    }

    _onStep() {
        if (!this.enabled) return;
        const now = Date.now();
        const ready = isWorldReady();

        if (this._state === STATE.WATCHING) {
            if (ready) {
                this._worldDownSince = 0;
                const top = MacroCoordinator.getTopLevelMacro();
                if (top && top.enabled) {
                    this._trackedMacroName = top.name;
                    this._trackedMacroLastSeenAt = now;
                } else if (this._trackedMacroName && now - this._trackedMacroLastSeenAt > 12000) {
                    // User manually stopped the macro while still online — don't auto-reconnect later
                    this._trackedMacroName = null;
                }
                return;
            }

            // World is unloaded (disconnected or switching servers)
            if (!this._trackedMacroName) return;
            if (!this._worldDownSince) {
                this._worldDownSince = now;
                return;
            }
            // Wait 3.5s to distinguish a normal SkyBlock server transfer from an actual disconnect
            if (now - this._worldDownSince < 3500) return;

            const jitterMs = Math.floor(Math.random() * 5000);
            const delayMs = this.reconnectDelaySec * 1000 + jitterMs;
            this._nextActionAt = now + delayMs;
            this._retries = 0;
            this._skyblockAttempts = 0;
            this._warpCampAttempts = 0;
            this._state = STATE.WAIT_RECONNECT;
            v6Log('AutoReconnect', 'disconnect detected while running ' + this._trackedMacroName + ' -> reconnecting in ' + Math.round(delayMs / 1000) + 's');
            return;
        }

        if (this._state === STATE.WAIT_RECONNECT) {
            if (ready) {
                // Reconnected on its own or finished server switch
                this._state = STATE.JOIN_SKYBLOCK;
                this._nextActionAt = now + 4500;
                return;
            }
            if (now < this._nextActionAt) return;
            this._state = STATE.CONNECTING;
            this._attemptConnect(now);
            return;
        }

        if (this._state === STATE.CONNECTING) {
            if (ready) {
                v6Log('AutoReconnect', 'reconnected to Hypixel — waiting for lobby settle');
                this._state = STATE.JOIN_SKYBLOCK;
                this._nextActionAt = now + 4500;
                return;
            }
            if (now < this._nextActionAt) return;
            if (this._retries >= this.maxRetries) {
                v6Log('AutoReconnect', 'max retries reached — stopping');
                this._resetToWatching();
                this._trackedMacroName = null;
                return;
            }
            this._attemptConnect(now);
            return;
        }

        if (this._state === STATE.JOIN_SKYBLOCK) {
            if (!ready) {
                this._state = STATE.CONNECTING;
                this._nextActionAt = now + 8000;
                return;
            }
            if (now < this._nextActionAt) return;

            if (isInSkyblockArea()) {
                const home = homeOf(this._trackedMacroName);
                if (this.autoWarpCamp && home && !home.isThere()) {
                    this._state = STATE.WARP_BACK;
                    this._nextActionAt = now + 1800;
                } else {
                    this._state = STATE.RESUME_MACRO;
                    this._nextActionAt = now + 1800;
                }
                return;
            }

            this._skyblockAttempts++;
            if (this._skyblockAttempts > 6) {
                this._resetToWatching();
                return;
            }
            this.message('&eReconnected — joining SkyBlock (/play skyblock)...');
            sendServerCommand('play skyblock');
            this._nextActionAt = now + 6500;
            return;
        }

        if (this._state === STATE.WARP_BACK) {
            if (!ready) {
                this._state = STATE.CONNECTING;
                this._nextActionAt = now + 8000;
                return;
            }
            if (now < this._nextActionAt) return;

            const home = homeOf(this._trackedMacroName);
            if (home.isThere()) {
                this._state = STATE.RESUME_MACRO;
                this._nextActionAt = now + 2200;
                return;
            }

            this._warpCampAttempts++;
            if (this._warpCampAttempts > 5) {
                this._state = STATE.RESUME_MACRO;
                this._nextActionAt = now + 1500;
                return;
            }
            this.message('&bWarping back (/' + home.warp + ')...');
            sendServerCommand(home.warp);
            this._nextActionAt = now + 6000;
            return;
        }

        if (this._state === STATE.RESUME_MACRO) {
            if (!ready) {
                this._state = STATE.CONNECTING;
                this._nextActionAt = now + 8000;
                return;
            }
            if (now < this._nextActionAt) return;

            const nameToResume = this._trackedMacroName;
            this._resetToWatching();
            if (this.resumeMacro && nameToResume) {
                const mod = MacroCoordinator.get(nameToResume);
                if (mod && mod.isMacro && !mod.enabled) {
                    this.message('&aBack again — resuming &f' + nameToResume + '&a!');
                    showNotification('Auto Reconnect', 'Resumed ' + nameToResume, 'SUCCESS', 4000);
                    mod.toggle(true);
                }
            }
        }
    }

    _attemptConnect(now) {
        this._retries++;
        v6Log('AutoReconnect', 'connecting to ' + SERVER_ADDRESS + ' (attempt ' + this._retries + '/' + this.maxRetries + ')');
        try {
            Client.connect(SERVER_ADDRESS);
        } catch (error) {
            v6Log('AutoReconnect', 'connect error: ' + error);
        }
        this._nextActionAt = now + 15000;
    }
}

export const AutoReconnect = new AutoReconnectModule();
