// Tracked registry for CTJS triggers, Render2D/Render3D handles, SkyblockEvents,
// centralized guiKey dispatch, and single-writer KeybindStore.

import { InputConstants, getChatEventText, getMinecraft, isWorldReady, sanitizeKeybindCategory } from './Compat';
import { cancelTasksByOwner, createPacketInbox } from './Concurrency';

// 1. Single-writer KeybindStore (eliminates keybinds.json race on gameUnload)
const KEYBIND_FOLDER = 'CanorusConfig';
const KEYBIND_FILE = 'keybinds.json';

function bindMouse(title, name) {
    const mappings = getMinecraft().options.keyMappings;
    for (let i = 0; i < mappings.length; i++) {
        if (String(mappings[i].getName()) !== title) continue;
        mappings[i].setKey(InputConstants.getKey(name));
        net.minecraft.client.KeyMapping.resetMapping();
        return;
    }
}

class KeybindStoreImpl {
    constructor() {
        this._savedMap = null;
        this._registered = [];
    }

    _ensureLoaded() {
        if (this._savedMap !== null) return;
        try {
            if (FileLib.exists(KEYBIND_FOLDER, KEYBIND_FILE)) {
                const raw = FileLib.read(KEYBIND_FOLDER, KEYBIND_FILE);
                this._savedMap = raw ? JSON.parse(raw) : {};
            } else {
                this._savedMap = {};
            }
        } catch (error) {
            this._savedMap = {};
        }
    }

    create(title, defaultKeyCode, category, onPress) {
        this._ensureLoaded();
        const savedCode =
            typeof this._savedMap[title] === 'number' ? this._savedMap[title] : defaultKeyCode ?? Keyboard.KEY_NONE;
        const safeCategory = sanitizeKeybindCategory(category);
        const kb = new KeyBind(title, savedCode, safeCategory);
        if (typeof this._savedMap[title] === 'string') bindMouse(title, this._savedMap[title]);
        if (typeof onPress === 'function') {
            kb.registerKeyPress(() => {
                try {
                    onPress();
                } catch (error) {
                    console.error('[V6 KeyBind Error] ' + title + ': ' + error);
                }
            });
        }
        this._registered.push({ title, keybind: kb });
        return kb;
    }

    saveKey(title, keyCode) {
        this._ensureLoaded();
        this._savedMap[title] = keyCode;
        this.flush();
    }

    flush() {
        this._ensureLoaded();
        for (let i = 0; i < this._registered.length; i++) {
            const entry = this._registered[i];
            try {
                // A mouse button by its name, as its number would be read as a key.
                const name = String(entry.keybind.getDescription());
                this._savedMap[entry.title] = name.startsWith('key.mouse') ? name : entry.keybind.getKeyCode();
            } catch (error) {}
        }
        try {
            FileLib.write(KEYBIND_FOLDER, KEYBIND_FILE, JSON.stringify(this._savedMap, null, 2), true);
        } catch (error) {
            try {
                if (FileLib.exists(KEYBIND_FOLDER, KEYBIND_FILE)) FileLib.delete(KEYBIND_FOLDER, KEYBIND_FILE);
                FileLib.append(KEYBIND_FOLDER, KEYBIND_FILE, JSON.stringify(this._savedMap, null, 2));
            } catch (writeError) {
                console.error('[V6 KeybindStore Write Error]: ' + writeError);
            }
        }
    }
}

export const KeybindStore = new KeybindStoreImpl();

// 2. Unsubscribable SkyblockEvents bus (auto-unregisters underlying chat trigger when idle)
const SKYBLOCK_STARTSWITH = {
    ' \u2620 You ': 'death',
    'Oh no! Your': 'pickonimbusbroke',
    'You uncovered a treasure': 'chestspawn',
    'You have successfully picked': 'chestsolve',
    'Inventory full?': 'fullinventory',
    'This ability is on cooldown': 'abilitycooldown',
    'You need the Cookie Buff': 'noboostercookie',
    'CHEST LOCKPICKED': 'chestopen',
    'You were spawned in Limbo': 'limbo',
};

const SKYBLOCK_INCLUDES = {
    'sending to server': 'serverchange',
    'warping...': 'warp',
    'is empty! refuel it': 'emptydrill',
    'too little fuel to keep mining': 'emptydrill',
    'is now available!': 'abilityready',
    'you used your': 'abilityused',
    'expired!': 'abilitygone',
    "can't use this while": 'incombat',
    "can't fast travel while": 'incombat',
    'commission complete! visit the king to claim': 'commissioncomplete',
    "you haven't unlocked this fast travel destination": 'fasttravellocked',
    'teleported you to the barn!': 'barnteleport',
    'teleported you to plot': 'plotteleport',
    'your tool has 0 durability left': 'wynndurability',
    'is available to turn in! type /quests to claim it.': 'fishquestready',
    "you don't have enough ": 'sprayonatorunavailable',
};

const SKYBLOCK_STARTSWITH_KEYS = Object.keys(SKYBLOCK_STARTSWITH);
const SKYBLOCK_INCLUDES_KEYS = Object.keys(SKYBLOCK_INCLUDES);

class SkyblockEventBusImpl {
    constructor() {
        this._listeners = new Map();
        this._totalListeners = 0;
        this._chatTrigger = register('chat', (event) => this._dispatch(event)).unregister();
    }

    _matchEvent(event) {
        const msg = getChatEventText(event);
        if (!msg) return null;
        for (let i = 0; i < SKYBLOCK_STARTSWITH_KEYS.length; i++) {
            const phrase = SKYBLOCK_STARTSWITH_KEYS[i];
            if (msg.startsWith(phrase)) return SKYBLOCK_STARTSWITH[phrase];
        }
        const lower = msg.toLowerCase();
        for (let i = 0; i < SKYBLOCK_INCLUDES_KEYS.length; i++) {
            const phrase = SKYBLOCK_INCLUDES_KEYS[i];
            if (lower.includes(phrase)) return SKYBLOCK_INCLUDES[phrase];
        }
        return null;
    }

    _dispatch(event) {
        const name = this._matchEvent(event);
        if (!name) return;
        const set = this._listeners.get(name);
        if (!set || set.size === 0) return;
        const snapshot = Array.from(set);
        for (let i = 0; i < snapshot.length; i++) {
            const listener = snapshot[i];
            if (typeof listener !== 'function') continue;
            try {
                listener(event, name);
            } catch (error) {
                console.error('[V6 SkyblockEvent Error] ' + name + ': ' + error);
            }
        }
    }

    _syncTrigger() {
        if (this._totalListeners > 0 && !this._chatTrigger.isRegistered()) this._chatTrigger.register();
        else if (this._totalListeners <= 0 && this._chatTrigger.isRegistered()) this._chatTrigger.unregister();
    }

    subscribe(eventName, callback) {
        if (typeof callback !== 'function') return () => {};
        const key = String(eventName || '').toLowerCase();
        let set = this._listeners.get(key);
        if (!set) {
            set = new Set();
            this._listeners.set(key, set);
        }
        if (!set.has(callback)) {
            set.add(callback);
            this._totalListeners++;
            this._syncTrigger();
        }
        let removed = false;
        return () => {
            if (removed) return;
            removed = true;
            if (set.delete(callback)) {
                this._totalListeners = Math.max(0, this._totalListeners - 1);
                if (set.size === 0) this._listeners.delete(key);
                this._syncTrigger();
            }
        };
    }

    disposeAll() {
        this._listeners.clear();
        this._totalListeners = 0;
        if (this._chatTrigger.isRegistered()) this._chatTrigger.unregister();
    }
}

export const SkyblockEventBus = new SkyblockEventBusImpl();

// 3. Single centralized guiKey dispatcher (eliminates per-widget permanent triggers)
class GuiKeyDispatcherImpl {
    constructor() {
        this._handlers = [];
        this._trigger = register('guiKey', (char, keyCode, gui, event) => {
            for (let i = 0; i < this._handlers.length; i++) {
                const entry = this._handlers[i];
                try {
                    if (entry.predicate && !entry.predicate(gui)) continue;
                    const handled = entry.handler(char, keyCode, gui, event);
                    if (handled === true) break;
                } catch (error) {
                    console.error('[V6 GuiKey Error] ' + entry.owner + ': ' + error);
                }
            }
        }).unregister();
    }

    _sync() {
        if (this._handlers.length > 0 && !this._trigger.isRegistered()) this._trigger.register();
        else if (this._handlers.length === 0 && this._trigger.isRegistered()) this._trigger.unregister();
    }

    register(owner, predicate, handler, priority) {
        const entry = {
            owner: String(owner || 'anonymous'),
            predicate: typeof predicate === 'function' ? predicate : null,
            handler,
            priority: Number.isFinite(priority) ? priority : 0,
        };
        this._handlers.push(entry);
        this._handlers.sort((a, b) => b.priority - a.priority);
        this._sync();

        let removed = false;
        return () => {
            if (removed) return;
            removed = true;
            const idx = this._handlers.indexOf(entry);
            if (idx !== -1) this._handlers.splice(idx, 1);
            this._sync();
        };
    }

    disposeAll() {
        this._handlers = [];
        if (this._trigger.isRegistered()) this._trigger.unregister();
    }
}

export const GuiKeyDispatcher = new GuiKeyDispatcherImpl();

// 4. Shared condition poller for tracker.when() entries (auto-unregisters when idle)
const conditionEntries = [];
let conditionPollTrigger = null;

function syncConditionPoller() {
    if (!conditionPollTrigger) return;
    let shouldPoll = false;
    for (let i = 0; i < conditionEntries.length; i++) {
        const item = conditionEntries[i];
        if (!item.ownerActiveOnly || item.tracker.isActive()) {
            shouldPoll = true;
            break;
        }
    }
    if (shouldPoll && !conditionPollTrigger.isRegistered()) conditionPollTrigger.register();
    else if (!shouldPoll && conditionPollTrigger.isRegistered()) conditionPollTrigger.unregister();

    for (let i = 0; i < conditionEntries.length; i++) {
        const item = conditionEntries[i];
        if (item.ownerActiveOnly && !item.tracker.isActive() && item.registered) {
            item.trigger.unregister();
            item.registered = false;
        }
    }
}

conditionPollTrigger = register('tick', () => {
    for (let i = 0; i < conditionEntries.length; i++) {
        const item = conditionEntries[i];
        if (item.ownerActiveOnly && !item.tracker.isActive()) continue;
        let shouldBeActive = false;
        try {
            shouldBeActive = !!item.predicate();
        } catch (error) {
            shouldBeActive = false;
        }
        if (shouldBeActive && !item.registered) {
            item.trigger.register();
            item.registered = true;
        } else if (!shouldBeActive && item.registered) {
            item.trigger.unregister();
            item.registered = false;
        }
    }
}).unregister();

let _streamerVisualFilter = null;

export function setStreamerVisualFilter(fn) {
    _streamerVisualFilter = typeof fn === 'function' ? fn : null;
}

function isVisualSuppressed() {
    if (!_streamerVisualFilter) return false;
    try {
        return _streamerVisualFilter() === true;
    } catch (error) {
        return false;
    }
}

// 5. Tracked Render2D handle wrapper (always retains registration token for unregisterV5Render)
function createRender2DHandle(callback, cached, allowInStreamerMode) {
    let token = null;
    const wrapped = allowInStreamerMode
        ? callback
        : () => {
              if (isVisualSuppressed()) return;
              callback();
          };
    return {
        register() {
            if (token !== null) return;
            token = cached ? Render2D.registerV5CachedRender(wrapped) : Render2D.registerV5Render(wrapped);
        },
        unregister() {
            if (token === null) return;
            const current = token;
            token = null;
            try {
                Render2D.unregisterV5Render(current);
            } catch (error) {
                console.error('[V6 Render2D Unregister Error]: ' + error);
            }
        },
        isRegistered() {
            return token !== null;
        },
    };
}

function applyTriggerModifiers(trigger, opts) {
    if (!opts) return trigger;
    if (opts.filteredClass) trigger.setFilteredClass(opts.filteredClass);
    if (Array.isArray(opts.filteredClasses)) trigger.setFilteredClasses(opts.filteredClasses);
    if (opts.criteria) trigger.setCriteria(opts.criteria);
    if (Number.isFinite(opts.fps)) trigger.setFps(opts.fps);
    if (Number.isFinite(opts.delay)) trigger.setDelay(opts.delay);
    if (opts.name) trigger.setName(String(opts.name));
    if (Array.isArray(opts.tabCompletions) && typeof trigger.setTabCompletions === 'function') {
        trigger.setTabCompletions(opts.tabCompletions);
    }
    return trigger;
}

// 6. Per-owner ResourceTracker with automatic cleanup on deactivate/dispose/gameUnload
const allTrackers = new Set();

export class ResourceTracker {
    constructor(ownerId) {
        this.ownerId = String(ownerId || 'anonymous');
        this._active = false;
        this._disposed = false;
        this._triggers = [];
        this._inboxes = [];
        this._render2DHandles = [];
        this._skyblockBindings = [];
        this._guiKeyBindings = [];
        this._conditions = [];
        this._customCleanups = [];
        allTrackers.add(this);
    }

    isActive() {
        return this._active && !this._disposed;
    }

    on(eventName, callback, options) {
        if (this._disposed) return null;
        const trigger = applyTriggerModifiers(register(eventName, callback).unregister(), options);
        this._triggers.push(trigger);
        if (this._active) trigger.register();
        return trigger;
    }

    command(name, callback, tabCompletions) {
        return this.on('command', callback, { name, tabCompletions });
    }

    packetInbox(packetClass, extractor, handler, options) {
        if (this._disposed) return null;
        const inbox = createPacketInbox(packetClass, extractor, handler, options);
        this._inboxes.push(inbox);
        if (this._active) inbox.start();
        return inbox;
    }

    render2D(callback, options) {
        if (this._disposed) return null;
        const opts = options || {};
        const handle = createRender2DHandle(callback, opts.cached === true, opts.allowInStreamerMode === true);
        this._render2DHandles.push(handle);
        if (this._active) handle.register();
        return handle;
    }

    render3D(callback) {
        if (this._disposed) return null;
        // Always bind Render3D to postRenderWorld and guard world/player readiness
        return this.on('postRenderWorld', (partialTicks) => {
            if (!isWorldReady() || isVisualSuppressed()) return;
            callback(partialTicks);
        });
    }

    skyblockEvent(eventName, callback) {
        if (this._disposed) return () => {};
        const binding = { eventName, callback, unsubscribe: null };
        this._skyblockBindings.push(binding);
        if (this._active) {
            binding.unsubscribe = SkyblockEventBus.subscribe(eventName, callback);
        }
        return () => {
            if (binding.unsubscribe) {
                binding.unsubscribe();
                binding.unsubscribe = null;
            }
            const idx = this._skyblockBindings.indexOf(binding);
            if (idx !== -1) this._skyblockBindings.splice(idx, 1);
        };
    }

    guiKey(predicate, handler, priority) {
        if (this._disposed) return () => {};
        const binding = { predicate, handler, priority, unregister: null };
        this._guiKeyBindings.push(binding);
        if (this._active) {
            binding.unregister = GuiKeyDispatcher.register(this.ownerId, predicate, handler, priority);
        }
        return () => {
            if (binding.unregister) {
                binding.unregister();
                binding.unregister = null;
            }
            const idx = this._guiKeyBindings.indexOf(binding);
            if (idx !== -1) this._guiKeyBindings.splice(idx, 1);
        };
    }

    when(predicate, eventName, callback, options) {
        if (this._disposed) return () => {};
        const opts = options || {};
        const trigger = applyTriggerModifiers(register(eventName, callback).unregister(), opts);
        const entry = {
            tracker: this,
            predicate,
            trigger,
            registered: false,
            ownerActiveOnly: opts.ownerEnabled !== false,
        };
        this._conditions.push(entry);
        conditionEntries.push(entry);
        syncConditionPoller();

        return () => {
            if (entry.registered) {
                entry.trigger.unregister();
                entry.registered = false;
            }
            const globalIdx = conditionEntries.indexOf(entry);
            if (globalIdx !== -1) conditionEntries.splice(globalIdx, 1);
            const localIdx = this._conditions.indexOf(entry);
            if (localIdx !== -1) this._conditions.splice(localIdx, 1);
            syncConditionPoller();
        };
    }

    onCleanup(fn) {
        if (typeof fn === 'function') this._customCleanups.push(fn);
    }

    activate() {
        if (this._disposed || this._active) return;
        this._active = true;
        for (let i = 0; i < this._triggers.length; i++) this._triggers[i].register();
        for (let i = 0; i < this._inboxes.length; i++) this._inboxes[i].start();
        for (let i = 0; i < this._render2DHandles.length; i++) this._render2DHandles[i].register();
        for (let i = 0; i < this._skyblockBindings.length; i++) {
            const b = this._skyblockBindings[i];
            if (!b.unsubscribe) b.unsubscribe = SkyblockEventBus.subscribe(b.eventName, b.callback);
        }
        for (let i = 0; i < this._guiKeyBindings.length; i++) {
            const b = this._guiKeyBindings[i];
            if (!b.unregister) b.unregister = GuiKeyDispatcher.register(this.ownerId, b.predicate, b.handler, b.priority);
        }
        syncConditionPoller();
    }

    deactivate() {
        if (!this._active) return;
        this._active = false;
        for (let i = 0; i < this._triggers.length; i++) this._triggers[i].unregister();
        for (let i = 0; i < this._inboxes.length; i++) this._inboxes[i].stop();
        for (let i = 0; i < this._render2DHandles.length; i++) this._render2DHandles[i].unregister();
        for (let i = 0; i < this._skyblockBindings.length; i++) {
            const b = this._skyblockBindings[i];
            if (b.unsubscribe) {
                b.unsubscribe();
                b.unsubscribe = null;
            }
        }
        for (let i = 0; i < this._guiKeyBindings.length; i++) {
            const b = this._guiKeyBindings[i];
            if (b.unregister) {
                b.unregister();
                b.unregister = null;
            }
        }
        cancelTasksByOwner(this.ownerId);
        syncConditionPoller();
    }

    dispose() {
        if (this._disposed) return;
        this.deactivate();
        this._disposed = true;
        for (let i = 0; i < this._conditions.length; i++) {
            const entry = this._conditions[i];
            if (entry.registered) {
                entry.trigger.unregister();
                entry.registered = false;
            }
            const globalIdx = conditionEntries.indexOf(entry);
            if (globalIdx !== -1) conditionEntries.splice(globalIdx, 1);
        }
        for (let i = 0; i < this._customCleanups.length; i++) {
            const cleanupFn = this._customCleanups[i];
            if (typeof cleanupFn !== 'function') continue;
            try {
                cleanupFn();
            } catch (error) {
                console.error('[V6 Cleanup Error] ' + this.ownerId + ': ' + error);
            }
        }
        this._triggers = [];
        this._inboxes = [];
        this._render2DHandles = [];
        this._skyblockBindings = [];
        this._guiKeyBindings = [];
        this._conditions = [];
        this._customCleanups = [];
        allTrackers.delete(this);
        syncConditionPoller();
    }
}

export function createResourceTracker(ownerId) {
    return new ResourceTracker(ownerId);
}

register('gameUnload', () => {
    KeybindStore.flush();
    Array.from(allTrackers).forEach((tracker) => tracker.dispose());
    allTrackers.clear();
    conditionEntries.length = 0;
    if (conditionPollTrigger?.isRegistered()) conditionPollTrigger.unregister();
    SkyblockEventBus.disposeAll();
    GuiKeyDispatcher.disposeAll();
});
