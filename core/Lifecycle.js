// Unified ModuleBase lifecycle, single top-level MacroCoordinator,
// fail-closed worldUnload teardown, and central LimboRecovery state machine.

import { ConfigStore } from '../config/ConfigStore';
import { ScriptKey, isWorldReady } from './Compat';
import { cancelTasksByOwner, scheduleTicks as enqueueTicks } from './Concurrency';
import { GuiSession } from './GuiSession';
import { CameraGrabController, HotbarController, MovementController, RotationController } from './Navigation';
import { KeybindStore, SkyblockEventBus, createResourceTracker } from './Resources';

let _streamerChatFilter = null;

export function setStreamerChatFilter(fn) {
    _streamerChatFilter = typeof fn === 'function' ? fn : null;
}

// 1. Central MacroCoordinator (enforces single top-level macro + parent->child tree)
class MacroCoordinatorImpl {
    constructor() {
        this._modules = new Map();
        this._topLevelMacro = null;
        this._lastMacroName = null;
        this._childOwners = new Map(); // childName -> parentName
    }

    register(mod) {
        this._modules.set(mod.name, mod);
    }

    get(name) {
        return this._modules.get(name) || null;
    }

    getAll() {
        return Array.from(this._modules.values());
    }

    getTopLevelMacro() {
        return this._topLevelMacro;
    }

    getLastMacroName() {
        return this._lastMacroName;
    }

    isAnyMacroRunning() {
        if (this._topLevelMacro && this._topLevelMacro.enabled) return true;
        const mods = this.getAll();
        for (let i = 0; i < mods.length; i++) {
            if (mods[i].isMacro && mods[i].enabled) return true;
        }
        return false;
    }

    isFailsafeMacroRunning() {
        const mods = this.getAll();
        for (let i = 0; i < mods.length; i++) {
            if (mods[i].isMacro && mods[i].enabled && !mods[i].ignoreFailsafes) return true;
        }
        return false;
    }

    onMacroEnabling(mod, parentName) {
        if (parentName) {
            this._childOwners.set(mod.name, parentName);
            this._syncEngineFlag();
            return;
        }

        if (this._topLevelMacro && this._topLevelMacro !== mod && this._topLevelMacro.enabled) {
            this._topLevelMacro.abort('preempted_by_' + mod.name);
        }
        this._topLevelMacro = mod;
        this._lastMacroName = mod.name;
        this._syncEngineFlag();
    }

    onMacroDisabled(mod) {
        const ownedChildren = [];
        this._childOwners.forEach((parentName, childName) => {
            if (parentName === mod.name) ownedChildren.push(childName);
        });
        for (let i = 0; i < ownedChildren.length; i++) {
            const child = this._modules.get(ownedChildren[i]);
            this._childOwners.delete(ownedChildren[i]);
            if (child && child.enabled) child.abort('parent_disabled');
        }

        this._childOwners.delete(mod.name);
        if (this._topLevelMacro === mod) {
            this._topLevelMacro = null;
        }
        this._syncEngineFlag();
    }

    stopAllMacros(reason) {
        const mods = this.getAll();
        for (let i = 0; i < mods.length; i++) {
            if (mods[i].isMacro && mods[i].enabled) {
                mods[i].abort(reason || 'stop_all');
            }
        }
    }

    _syncEngineFlag() {
        try {
            Client.setMacroEnabled(this.isAnyMacroRunning());
        } catch (error) {}
    }
}

export const MacroCoordinator = new MacroCoordinatorImpl();

// 2. Single central LimboRecovery state machine (replaces per-module limbo timers)
const LIMBO_STATES = {
    IDLE: 'IDLE',
    LEAVING: 'LEAVING',
    JOINING_SKYBLOCK: 'JOINING_SKYBLOCK',
    SETTLING: 'SETTLING',
};

class LimboRecoveryImpl {
    constructor() {
        this.enabled = false;
        this._state = LIMBO_STATES.IDLE;
        this._targetMacroName = null;
        this._deadlineMs = 0;
        this._ticksInState = 0;
        this._worldReloaded = false;

        this._tickTrigger = register('tick', () => this._onTick()).unregister();
        this._worldLoadTrigger = register('worldLoad', () => {
            if (this._state !== LIMBO_STATES.IDLE) this._worldReloaded = true;
        }).unregister();

        this._unsubLimbo = SkyblockEventBus.subscribe('limbo', () => this._onLimboEvent());
    }

    setEnabled(val) {
        this.enabled = !!val;
        if (!this.enabled) this.cancel();
    }

    cancel() {
        this._state = LIMBO_STATES.IDLE;
        this._targetMacroName = null;
        this._deadlineMs = 0;
        this._ticksInState = 0;
        this._worldReloaded = false;
        if (this._tickTrigger.isRegistered()) this._tickTrigger.unregister();
        if (this._worldLoadTrigger.isRegistered()) this._worldLoadTrigger.unregister();
    }

    _onLimboEvent() {
        const active = MacroCoordinator.getTopLevelMacro();
        if (!active || !active.enabled) return;

        const name = active.name;
        active.abort('limbo');

        if (!this.enabled) return;
        this._targetMacroName = name;
        this._enterState(LIMBO_STATES.LEAVING, 10000);
        if (!this._tickTrigger.isRegistered()) this._tickTrigger.register();
        if (!this._worldLoadTrigger.isRegistered()) this._worldLoadTrigger.register();
        ChatLib.command('l');
    }

    _enterState(nextState, timeoutMs) {
        this._state = nextState;
        this._ticksInState = 0;
        this._worldReloaded = false;
        this._deadlineMs = Date.now() + timeoutMs;
    }

    _onTick() {
        if (this._state === LIMBO_STATES.IDLE) {
            this.cancel();
            return;
        }
        if (Date.now() >= this._deadlineMs) {
            this.cancel();
            return;
        }

        this._ticksInState++;

        if (this._state === LIMBO_STATES.LEAVING) {
            if (this._worldReloaded && isWorldReady() && this._ticksInState >= 20) {
                this._enterState(LIMBO_STATES.JOINING_SKYBLOCK, 15000);
                ChatLib.command('play skyblock');
            }
            return;
        }

        if (this._state === LIMBO_STATES.JOINING_SKYBLOCK) {
            if (this._worldReloaded && isWorldReady()) {
                this._enterState(LIMBO_STATES.SETTLING, 5000);
            }
            return;
        }

        if (this._state === LIMBO_STATES.SETTLING) {
            if (this._ticksInState >= 40 && isWorldReady()) {
                const mod = MacroCoordinator.get(this._targetMacroName);
                this.cancel();
                if (mod && !mod.enabled) mod.toggle(true);
            }
        }
    }

    _dispose() {
        this.cancel();
        if (this._unsubLimbo) {
            this._unsubLimbo();
            this._unsubLimbo = null;
        }
    }
}

export const LimboRecovery = new LimboRecoveryImpl();

// 3. Shared worldUnload teardown for modules with autoDisableOnWorldUnload: true
const autoDisableOnUnloadModules = new Set();

let lifecycleLogger = null;
export function setLifecycleLogger(fn) {
    lifecycleLogger = typeof fn === 'function' ? fn : null;
}

function emitLifecycleLog(kind, moduleName, detail) {
    if (!lifecycleLogger) return;
    try {
        lifecycleLogger(kind, moduleName, detail);
    } catch (error) {}
}

export function v6Log(tag, detail) {
    emitLifecycleLog('trace', String(tag || 'V6'), String(detail || ''));
}

register('worldUnload', () => {
    Array.from(autoDisableOnUnloadModules).forEach((mod) => {
        if (mod.enabled) mod.abort('worldUnload');
    });
});

register('gameUnload', () => {
    LimboRecovery._dispose();
    MacroCoordinator.stopAllMacros('gameUnload');
    autoDisableOnUnloadModules.clear();
});

// 4. Unified ModuleBase
export class ModuleBase {
    constructor(opts) {
        const config = opts || {};
        this.name = String(config.name || 'UnnamedModule');
        this.subcategory = String(config.subcategory || 'Other');
        this.description = String(config.description || '');
        this.tooltip = config.tooltip || null;
        this.theme = config.theme || '#e6c4ba';
        this.showEnabledToggle = config.showEnabledToggle !== false;
        this.isMacro = config.isMacro === true;
        // Macros fail closed on worldUnload by default unless explicitly opted out
        this.autoDisableOnWorldUnload =
            config.autoDisableOnWorldUnload !== undefined ? !!config.autoDisableOnWorldUnload : this.isMacro;
        this.ignoreFailsafes = config.ignoreFailsafes === true;

        this.enabled = false;
        this.parentOwner = null;
        this.state = 'IDLE';
        this.stateEnteredAt = 0;
        this.settings = [];

        this._sessionToken = 0;
        this._resources = createResourceTracker(this.name);
        this._leases = {
            rotation: null,
            movement: null,
            hotbar: null,
            gui: null,
            cameraType: null,
            ungrabbed: false,
            forceGrab: false,
        };
        this._toggleKey = null;
        this._toggleKeyTitle = null;

        MacroCoordinator.register(this);
        if (this.autoDisableOnWorldUnload) autoDisableOnUnloadModules.add(this);
    }

    // Monotonic session token (never reset to 0)
    getSessionToken() {
        return this._sessionToken;
    }

    isSessionValid(token) {
        return this.enabled && token === this._sessionToken;
    }

    // Explicit state machine helpers
    setState(nextState) {
        if (this.state === nextState) return;
        const previous = this.state;
        if (typeof this.onStateExit === 'function') {
            try {
                this.onStateExit(previous, nextState);
            } catch (error) {
                console.error('[V6 onStateExit Error] ' + this.name + ': ' + error);
            }
        }
        this.state = nextState;
        this.stateEnteredAt = Date.now();
        emitLifecycleLog('state', this.name, previous + ' -> ' + nextState);
        if (typeof this.onStateEnter === 'function') {
            try {
                this.onStateEnter(nextState, previous);
            } catch (error) {
                console.error('[V6 onStateEnter Error] ' + this.name + ': ' + error);
            }
        }
    }

    getStateAgeMs() {
        return this.stateEnteredAt > 0 ? Date.now() - this.stateEnteredAt : 0;
    }

    isStateTimedOut(timeoutMs) {
        return Number.isFinite(timeoutMs) && timeoutMs > 0 && this.getStateAgeMs() >= timeoutMs;
    }

    // Tracked resource registration shortcuts
    on(eventName, callback, options) {
        return this._resources.on(eventName, callback, options);
    }

    packetInbox(packetClass, extractor, handler, options) {
        return this._resources.packetInbox(packetClass, extractor, handler, options);
    }

    render2D(callback, options) {
        return this._resources.render2D(callback, options);
    }

    render3D(callback) {
        return this._resources.render3D(callback);
    }

    skyblockEvent(eventName, callback) {
        return this._resources.skyblockEvent(eventName, callback);
    }

    guiKey(predicate, handler, priority) {
        return this._resources.guiKey(predicate, handler, priority);
    }

    when(predicate, eventName, callback, options) {
        return this._resources.when(predicate, eventName, callback, options);
    }

    scheduleTicks(delayTicks, fn, options) {
        const token = this._sessionToken;
        const opts = Object.assign({}, options || {}, { owner: this.name });
        // Use aliased enqueueTicks: Rhino class methods bind their own name in scope and shadow same-named imports
        return enqueueTicks(
            delayTicks,
            () => {
                if (!this.isSessionValid(token)) return;
                fn();
            },
            opts
        );
    }

    bindToggleKey(title, defaultKeyCode) {
        // Macros are launched exclusively via the unified "Start Macro" launcher keybind,
        // keeping Minecraft's Controls menu clean and preventing accidental single-key starts.
        if (this.isMacro) return this;
        this._toggleKeyTitle = title || 'Toggle ' + this.name;
        this._toggleKey = KeybindStore.create(
            this._toggleKeyTitle,
            defaultKeyCode ?? Keyboard.KEY_NONE,
            'v6_' + this.subcategory.toLowerCase(),
            () => this.requestToggleFromUser()
        );
        return this;
    }

    setToggleKey(keyCode) {
        if (!this._toggleKey) return;
        const code = keyCode === ScriptKey.ESCAPE ? Keyboard.KEY_NONE : keyCode;
        this._toggleKey.setKeyCode(code);
        KeybindStore.saveKey(this._toggleKeyTitle, code);
    }

    getToggleKeyName() {
        const code = this._toggleKey?.getKeyCode?.();
        return code === undefined || code === null || code <= 0 ? 'Unbound' : String(this._toggleKey.getKeyName());
    }

    hasToggleKey() {
        return this._toggleKey !== null;
    }

    message(text) {
        const str = String(text ?? '');
        emitLifecycleLog('msg', this.name, str);
        if (_streamerChatFilter) {
            try {
                if (_streamerChatFilter() === true) return;
            } catch (error) {}
        }
        ChatLib.chat('&6[Canorus] &7[' + this.name + '] &f' + str);
    }

    addToggle(title, callback, tooltip, defaultValue) {
        const key = String(title || 'Toggle');
        const initial = !!ConfigStore.getValue(this.name, key, !!defaultValue);
        const descriptor = {
            type: 'toggle',
            key,
            title: key,
            tooltip: tooltip || null,
            value: initial,
            setValue: (nextVal) => {
                const boolVal = !!nextVal;
                descriptor.value = boolVal;
                ConfigStore.setValue(this.name, key, boolVal);
                if (typeof callback === 'function') callback(boolVal);
            },
        };
        this.settings.push(descriptor);
        if (typeof callback === 'function') callback(initial);
        return descriptor;
    }

    addSlider(title, min, max, defaultValue, callback, tooltip, options) {
        const key = String(title || 'Slider');
        const opts = options || {};
        const lo = Number.isFinite(Number(min)) ? Number(min) : 0;
        const hi = Number.isFinite(Number(max)) ? Number(max) : 100;
        const rawSaved = ConfigStore.getValue(this.name, key, defaultValue);
        const initial = Number.isFinite(Number(rawSaved)) ? Math.max(lo, Math.min(hi, Number(rawSaved))) : lo;
        const descriptor = {
            type: 'slider',
            key,
            title: key,
            min: lo,
            max: hi,
            decimals: Number.isFinite(opts.decimals) ? opts.decimals : 0,
            tooltip: tooltip || null,
            value: initial,
            setValue: (nextVal) => {
                const num = Number(nextVal);
                if (!Number.isFinite(num)) return;
                const clamped = Math.max(lo, Math.min(hi, num));
                descriptor.value = clamped;
                ConfigStore.setValue(this.name, key, clamped);
                if (typeof callback === 'function') callback(clamped);
            },
        };
        this.settings.push(descriptor);
        if (typeof callback === 'function') callback(initial);
        return descriptor;
    }

    addTextInput(title, defaultValue, callback, tooltip) {
        const key = String(title || 'Input');
        const initial = String(ConfigStore.getValue(this.name, key, defaultValue ?? ''));
        const descriptor = {
            type: 'text',
            key,
            title: key,
            tooltip: tooltip || null,
            value: initial,
            setValue: (nextVal) => {
                const str = nextVal === undefined || nextVal === null ? '' : String(nextVal);
                descriptor.value = str;
                ConfigStore.setValue(this.name, key, str);
                if (typeof callback === 'function') callback(str);
            },
        };
        this.settings.push(descriptor);
        if (typeof callback === 'function') callback(initial);
        return descriptor;
    }

    addDropdown(title, optionList, defaultIndex, callback, tooltip) {
        const key = String(title || 'Option');
        const choices = Array.isArray(optionList) && optionList.length > 0 ? optionList.map((o) => String(o)) : ['Default'];
        const rawSaved = ConfigStore.getValue(this.name, key, defaultIndex ?? 0);
        const initial = Number.isFinite(Number(rawSaved)) ? Math.max(0, Math.min(choices.length - 1, Math.floor(Number(rawSaved)))) : 0;
        const descriptor = {
            type: 'dropdown',
            key,
            title: key,
            options: choices,
            tooltip: tooltip || null,
            value: initial,
            setValue: (nextIdx) => {
                const idx = Math.max(0, Math.min(choices.length - 1, Math.floor(Number(nextIdx) || 0)));
                descriptor.value = idx;
                ConfigStore.setValue(this.name, key, idx);
                if (typeof callback === 'function') callback(idx, choices[idx]);
            },
        };
        this.settings.push(descriptor);
        if (typeof callback === 'function') callback(initial, choices[initial]);
        return descriptor;
    }

    addAction(title, buttonLabel, callback, tooltip) {
        const key = String(title || 'Action');
        const descriptor = {
            type: 'action',
            key,
            title: key,
            buttonLabel: String(buttonLabel || 'Open'),
            tooltip: tooltip || null,
            trigger: () => {
                if (typeof callback === 'function') callback();
            },
        };
        this.settings.push(descriptor);
        return descriptor;
    }

    // Owned single-resource lease helpers (automatically released on disable/abort)
    acquireRotation(priority, onPreempted) {
        const token = RotationController.acquire(this.name, priority, (by) => {
            this._leases.rotation = null;
            if (typeof onPreempted === 'function') onPreempted(by);
        });
        if (token) this._leases.rotation = token;
        return token;
    }

    releaseRotation() {
        if (!this._leases.rotation) return;
        const tok = this._leases.rotation;
        this._leases.rotation = null;
        RotationController.release(tok);
    }

    acquireMovement(priority, onPreempted) {
        const token = MovementController.acquire(this.name, priority, (by) => {
            this._leases.movement = null;
            if (typeof onPreempted === 'function') onPreempted(by);
        });
        if (token) this._leases.movement = token;
        return token;
    }

    releaseMovement() {
        if (!this._leases.movement) return;
        const tok = this._leases.movement;
        this._leases.movement = null;
        MovementController.release(tok);
    }

    acquireHotbar(priority, onPreempted) {
        const token = HotbarController.acquire(this.name, priority, (by) => {
            this._leases.hotbar = null;
            if (typeof onPreempted === 'function') onPreempted(by);
        });
        if (token) this._leases.hotbar = token;
        return token;
    }

    releaseHotbar(restoreOriginal) {
        if (!this._leases.hotbar) return;
        const tok = this._leases.hotbar;
        this._leases.hotbar = null;
        HotbarController.release(tok, restoreOriginal === true);
    }

    acquireGui(priority, onPreempted) {
        const token = GuiSession.acquire(this.name, priority, (by) => {
            this._leases.gui = null;
            if (typeof onPreempted === 'function') onPreempted(by);
        });
        if (token) this._leases.gui = token;
        return token;
    }

    releaseGui() {
        if (!this._leases.gui) return;
        const tok = this._leases.gui;
        this._leases.gui = null;
        GuiSession.release(tok);
    }

    requestUngrab() {
        this._leases.ungrabbed = true;
        CameraGrabController.requestUngrab(this.name);
    }

    releaseUngrab() {
        if (!this._leases.ungrabbed) return;
        this._leases.ungrabbed = false;
        CameraGrabController.releaseUngrab(this.name);
    }

    acquireCameraType(priority, cameraType, onPreempted) {
        const token = CameraGrabController.acquireCameraType(this.name, priority, cameraType, (by) => {
            this._leases.cameraType = null;
            if (typeof onPreempted === 'function') onPreempted(by);
        });
        if (token) this._leases.cameraType = token;
        return token;
    }

    releaseCameraType() {
        if (!this._leases.cameraType) return;
        const tok = this._leases.cameraType;
        this._leases.cameraType = null;
        CameraGrabController.releaseCameraType(tok);
    }

    _releaseAllLeases() {
        this.releaseRotation();
        this.releaseMovement();
        this.releaseHotbar(false);
        this.releaseGui();
        this.releaseCameraType();
        this.releaseUngrab();
        if (this._leases.forceGrab) {
            this._leases.forceGrab = false;
            CameraGrabController.releaseForceGrab(this.name);
        }
    }

    requestToggleFromUser() {
        if (this.enabled && this.parentOwner) {
            return false;
        }
        LimboRecovery.cancel();
        const on = this.toggle(!this.enabled);
        if (this._remembered()) ConfigStore.setValue(this.name, '__on', on);
        return on;
    }

    // Visuals and Quality of Life stay the way the user left them. Not the two that take the camera away from the player.
    _remembered() {
        return ['Visuals', 'Quality of Life'].includes(this.subcategory) && !this.isMacro && this.name !== 'Freecam' && this.name !== 'Freelook';
    }

    restoreFromLastTime() {
        if (this._remembered()) this.toggle(!!ConfigStore.getValue(this.name, '__on', this.enabled));
    }

    abort(reason) {
        return this.toggle(false, { reason: reason || 'aborted' });
    }

    toggle(value, options) {
        const opts = options || {};
        const nextEnabled = typeof value === 'boolean' ? value : !this.enabled;
        if (this.enabled === nextEnabled) return this.enabled;

        if (nextEnabled) {
            this._sessionToken++;
            this.enabled = true;
            this.parentOwner = opts.parentOwner || null;
            this.state = 'IDLE';
            this.stateEnteredAt = Date.now();

            if (this.isMacro) {
                MacroCoordinator.onMacroEnabling(this, this.parentOwner);
            }

            try {
                this.onEnable(opts);
            } catch (error) {
                console.error('[V6 onEnable Error] ' + this.name + ': ' + error + (error?.stack ? '\n' + error.stack : ''));
                this.message('&cFailed to enable: ' + String(error));
                this.abort('enable_error');
                return false;
            }

            if (!this.enabled) return false;
            this._resources.activate();
            emitLifecycleLog('enable', this.name, this.parentOwner ? 'parent=' + this.parentOwner : 'direct');
            return true;
        }

        // Fail-closed teardown order: bump token -> stop triggers/tasks -> release leases -> onDisable -> coordinator
        emitLifecycleLog('disable', this.name, opts.reason || 'disabled');
        this._sessionToken++;
        this.enabled = false;
        this._resources.deactivate();
        cancelTasksByOwner(this.name);
        this._releaseAllLeases();

        try {
            this.onDisable(opts.reason || 'disabled');
        } catch (error) {
            console.error('[V6 onDisable Error] ' + this.name + ': ' + error + (error?.stack ? '\n' + error.stack : ''));
        }

        this.state = 'IDLE';
        this.stateEnteredAt = 0;
        this.parentOwner = null;

        if (this.isMacro) {
            MacroCoordinator.onMacroDisabled(this);
        }
        return false;
    }

    onEnable() {}
    onDisable() {}
}
