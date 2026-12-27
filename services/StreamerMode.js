// V6 StreamerMode: hides all scripting visuals (3D ESP/splines/boxes, 2D HUD/toasts, [V6] chat logs)
// and visibly types out server commands inside Minecraft's real ChatScreen with human cadence and
// occasional adjacent-QWERTY typos + backspace corrections.

import { ConfigStore } from '../config/ConfigStore';
import {
    ChatScreen,
    getMinecraft,
    isWorldReady,
    moveMinecraftCursorToSlot,
    openClientChatViaKeybind,
    releaseClientChatKeybind,
    sendServerCommandDirect,
    setCommandInterceptor
} from '../core/Compat';
import { setStreamerChatFilter, v6Log } from '../core/Lifecycle';
import { createResourceTracker, setStreamerVisualFilter } from '../core/Resources';

const STORE_SECTION = 'BaseProfile';
const STORE_KEY = 'streamerMode';

const QWERTY_NEIGHBORS = {
    a: 'qwsz',
    b: 'vghn',
    c: 'xdfv',
    d: 'serfcx',
    e: 'wsdr',
    f: 'drtgvc',
    g: 'ftyhbv',
    h: 'gyujnb',
    i: 'ujko',
    j: 'huikmn',
    k: 'jiolm',
    l: 'kop',
    m: 'njk',
    n: 'bhjm',
    o: 'iklp',
    p: 'ol',
    q: 'wa',
    r: 'edft',
    s: 'awedxz',
    t: 'rfgy',
    u: 'yhji',
    v: 'cfgb',
    w: 'qase',
    x: 'zsdc',
    y: 'tghu',
    z: 'asx',
};

function randRange(min, max) {
    return min + Math.floor(Math.random() * (max - min + 1));
}

function pickAdjacentTypo(ch) {
    const lower = String(ch || '').toLowerCase();
    const pool = QWERTY_NEIGHBORS[lower];
    if (!pool || pool.length === 0) return null;
    const wrong = pool.charAt(Math.floor(Math.random() * pool.length));
    return ch === ch.toUpperCase() && ch !== lower ? wrong.toUpperCase() : wrong;
}

// Click-event / internal commands (e.g. Maddox [OPEN MENU] /cb <uuid>) are clicked in chat, never typed.
function isDirectClickCommand(cleanCmd) {
    const lower = String(cleanCmd || '').trim().toLowerCase();
    return (
        lower.startsWith('cb ') ||
        lower.startsWith('viewauction ') ||
        lower.startsWith('canorus') ||
        lower.startsWith('v6')
    );
}

let _cachedEditBoxField = null;
let _editBoxFieldSearched = false;

function getChatScreenEditBox(screen) {
    if (!screen) return null;
    try {
        if (screen.input && typeof screen.input.setValue === 'function') return screen.input;
    } catch (error) {}
    try {
        if (!_editBoxFieldSearched) {
            _editBoxFieldSearched = true;
            const cls = screen.getClass();
            const fields = cls.getDeclaredFields();
            for (let i = 0; i < fields.length; i++) {
                const f = fields[i];
                const typeName = String(f.getType().getName() || '');
                if (typeName.includes('EditBox') || String(f.getName()) === 'input') {
                    f.setAccessible(true);
                    _cachedEditBoxField = f;
                    break;
                }
            }
        }
        if (_cachedEditBoxField) {
            return _cachedEditBoxField.get(screen);
        }
    } catch (error) {}
    return null;
}

function openRealChatScreen(initialText) {
    const mc = getMinecraft();
    if (!mc) return false;
    const text = String(initialText || '');
    try {
        if (typeof mc.openChatScreen === 'function') {
            mc.openChatScreen(text);
            if (mc.screen) return true;
        }
    } catch (error) {}
    if (ChatScreen && typeof mc.setScreen === 'function') {
        try {
            mc.setScreen(new ChatScreen(text, false));
            if (mc.screen) return true;
        } catch (error) {}
        try {
            mc.setScreen(new ChatScreen(text));
            if (mc.screen) return true;
        } catch (error) {}
    }
    // Universal fallback across MC versions: click the real chat keybind (T)
    if (openClientChatViaKeybind()) {
        return true;
    }
    return false;
}

function updateChatScreenText(text) {
    const str = String(text || '');
    try {
        if (typeof Client.setCurrentChatMessage === 'function') {
            Client.setCurrentChatMessage(str);
        }
    } catch (error) {}
    try {
        const mc = getMinecraft();
        const screen = mc ? mc.screen : null;
        if (!screen) return;
        const input = getChatScreenEditBox(screen);
        if (input && typeof input.setValue === 'function') {
            input.setValue(str);
            if (typeof input.moveCursorToEnd === 'function') {
                try {
                    input.moveCursorToEnd(false);
                } catch (e1) {
                    try {
                        input.moveCursorToEnd();
                    } catch (e2) {}
                }
            } else if (typeof input.setCursorPosition === 'function') {
                input.setCursorPosition(str.length);
            }
        }
    } catch (error) {}
}

function closeRealChatScreen() {
    try {
        const mc = getMinecraft();
        const screen = mc ? mc.screen : null;
        const isChat =
            Client.isInChat() ||
            (screen && ChatScreen && screen instanceof ChatScreen) ||
            (screen && String(screen.getClass().getSimpleName() || '').toLowerCase().includes('chat'));
        if (isChat) {
            if (mc && typeof mc.setScreen === 'function') mc.setScreen(null);
            try {
                if (Client.currentGui && typeof Client.currentGui.close === 'function') Client.currentGui.close();
            } catch (e1) {}
        }
    } catch (error) {}
}

const LEFT_HAND_KEYS = 'qwertasdfgzxcvb';

function isLeftHand(ch) {
    return LEFT_HAND_KEYS.indexOf(String(ch || '').toLowerCase()) !== -1;
}

function buildKeystrokePlan(fullText) {
    const steps = [];
    const text = String(fullText || '');
    if (!text) return steps;

    // Pick at most 1 realistic adjacent-key typo on commands >= 6 chars (~38% chance)
    let typoIdx = -1;
    if (text.length >= 6 && Math.random() < 0.38) {
        const eligible = [];
        for (let i = 2; i < text.length - 1; i++) {
            const c = text.charAt(i);
            if (QWERTY_NEIGHBORS[c.toLowerCase()]) eligible.push(i);
        }
        if (eligible.length > 0) {
            typoIdx = eligible[Math.floor(Math.random() * eligible.length)];
        }
    }

    let current = '';
    for (let i = 0; i < text.length; i++) {
        const ch = text.charAt(i);
        const prev = i > 0 ? text.charAt(i - 1) : '';
        if (i === typoIdx) {
            const wrong = pickAdjacentTypo(ch);
            if (wrong) {
                current += wrong;
                // 35% chance of typing 1 extra character before noticing the typo (classic human overshoot!)
                const overshoot = i + 1 < text.length && text.charAt(i + 1) !== ' ' && Math.random() < 0.35;
                if (overshoot) {
                    steps.push({ text: current, delayMs: randRange(48, 85) });
                    current += text.charAt(i + 1);
                    steps.push({ text: current, delayMs: randRange(185, 310) });
                    current = current.slice(0, -1);
                    steps.push({ text: current, delayMs: randRange(58, 95) });
                    current = current.slice(0, -1);
                    steps.push({ text: current, delayMs: randRange(95, 165) });
                } else {
                    steps.push({ text: current, delayMs: randRange(165, 285) });
                    current = current.slice(0, -1);
                    steps.push({ text: current, delayMs: randRange(80, 155) });
                }
            }
        }
        current += ch;
        let delayMs;
        if (i === 0) {
            delayMs = randRange(75, 155);
        } else if (ch === ' ') {
            delayMs = randRange(115, 205);
        } else if (prev === ' ') {
            delayMs = randRange(70, 145);
        } else if (ch === prev) {
            delayMs = randRange(34, 58);
        } else if (isLeftHand(ch) !== isLeftHand(prev)) {
            // Alternating hands -> faster burst
            delayMs = randRange(42, 82);
        } else {
            // Same hand -> slightly slower
            delayMs = randRange(65, 125);
        }
        // Occasional natural micro-hesitation (~14% chance)
        if (i > 1 && Math.random() < 0.14) {
            delayMs += randRange(65, 145);
        }
        steps.push({ text: current, delayMs });
    }
    return steps;
}

class StreamerModeImpl {
    constructor() {
        this._enabled = !!ConfigStore.getValue(STORE_SECTION, STORE_KEY, false);
        this._listeners = [];
        this._queue = [];
        this._active = null; // { command, sendFn, steps, stepIdx, nextAtMs, openedScreen }

        this._tracker = createResourceTracker('StreamerModeTyper');
        this._tracker.on('tick', () => {
            releaseClientChatKeybind();
            this._stepTyping();
        });
        // Frame-rate precision typing so keystroke intervals aren't quantized to 50ms ticks
        this._tracker.render2D(() => this._stepTyping(), { allowInStreamerMode: true });
        this._tracker.on('worldUnload', () => this._abortQueue());
        this._tracker.onCleanup(() => this._abortQueue());

        // Wire global hooks without circular imports
        setStreamerVisualFilter(() => this._enabled);
        setStreamerChatFilter(() => this._enabled);
        setCommandInterceptor((cleanCmd, directFn) => this._interceptCommand(cleanCmd, directFn));

        if (this._enabled) this._tracker.activate();
    }

    isEnabled() {
        return this._enabled;
    }

    isTyping() {
        return this._active !== null;
    }

    setEnabled(value) {
        const next = !!value;
        if (this._enabled === next) return next;
        this._enabled = next;
        ConfigStore.setValue(STORE_SECTION, STORE_KEY, next);
        ConfigStore.flush();
        if (next) {
            this._tracker.activate();
        } else {
            this._abortQueue();
            this._tracker.deactivate();
        }
        v6Log('StreamerMode', 'setEnabled=' + next);
        for (let i = 0; i < this._listeners.length; i++) {
            const fn = this._listeners[i];
            if (typeof fn !== 'function') continue;
            try {
                fn(next);
            } catch (error) {}
        }
        return next;
    }

    toggle() {
        return this.setEnabled(!this._enabled);
    }

    onChange(fn) {
        if (typeof fn === 'function') this._listeners.push(fn);
    }

    testTypeCommand(cmd) {
        const clean = String(cmd || 'call maddox').replace(/^\/+/, '').trim();
        if (!clean) return false;
        return this._interceptCommand(clean, sendServerCommandDirect);
    }

    _abortQueue() {
        if (this._active && this._active.openedScreen) {
            closeRealChatScreen();
        }
        this._active = null;
        this._queue = [];
    }

    _interceptCommand(cleanCmd, directFn) {
        if (!this._enabled) return false;
        const cmd = String(cleanCmd || '').replace(/^\/+/, '').trim();
        if (!cmd || isDirectClickCommand(cmd)) return false;

        // Avoid queueing duplicate identical commands back-to-back
        if (this._active && this._active.command === cmd) return true;
        for (let i = 0; i < this._queue.length; i++) {
            if (this._queue[i].command === cmd) return true;
        }

        this._queue.push({
            command: cmd,
            sendFn: typeof directFn === 'function' ? directFn : sendServerCommandDirect,
        });
        if (!this._tracker.isActive()) this._tracker.activate();
        if (!this._active) this._startNext();
        return true;
    }

    _startNext() {
        if (this._queue.length === 0 || !isWorldReady()) {
            this._active = null;
            return;
        }
        const job = this._queue.shift();
        const fullText = '/' + job.command;
        const steps = buildKeystrokePlan(fullText);

        // Only open ChatScreen if no non-chat container GUI is currently open
        const inOtherGui = Client.isInGui() && !Client.isInChat();
        const opened = !inOtherGui && openRealChatScreen('');
        if (opened) {
            updateChatScreenText('');
        }

        this._active = {
            command: job.command,
            sendFn: job.sendFn,
            steps,
            stepIdx: 0,
            nextAtMs: Date.now() + randRange(95, 175),
            openedScreen: opened,
            finishing: false,
        };
        v6Log('StreamerMode', 'typing /' + job.command + ' (steps=' + steps.length + ', chatScreen=' + opened + ')');
    }

    // Moves Minecraft's internal cursor over the slot before clicking so the slot highlight & item tooltip
    // appear directly over the clicked item instead of snapping to the corner when tabbed out.
    clickSlot(container, slotIndex, shift, button) {
        if (!container) return false;
        if (this._enabled) {
            moveMinecraftCursorToSlot(slotIndex);
        }
        container.click(slotIndex, !!shift, button || 'LEFT');
        return true;
    }

    _stepTyping() {
        if (!this._enabled) return;
        if (!this._active) {
            if (this._queue.length > 0) this._startNext();
            return;
        }
        if (!isWorldReady()) {
            this._abortQueue();
            return;
        }

        const now = Date.now();
        const act = this._active;
        if (now < act.nextAtMs) return;

        if (act.finishing) {
            closeRealChatScreen();
            const sendFn = act.sendFn;
            const cmd = act.command;
            this._active = null;
            try {
                sendFn(cmd);
            } catch (error) {}
            if (this._queue.length > 0) {
                this._startNext();
            }
            return;
        }

        if (act.stepIdx < act.steps.length) {
            const step = act.steps[act.stepIdx++];
            if (act.openedScreen) {
                const mc = getMinecraft();
                const inChatNow = Client.isInChat() || !!(mc && mc.screen && ChatScreen && mc.screen instanceof ChatScreen);
                if (!inChatNow && act.stepIdx >= 2) {
                    // User closed chat manually — finish sending cleanly without reopening
                    act.openedScreen = false;
                } else {
                    updateChatScreenText(step.text);
                }
            }
            act.nextAtMs = now + step.delayMs;
            if (act.stepIdx >= act.steps.length) {
                act.finishing = true;
                act.nextAtMs = now + randRange(125, 220);
            }
            return;
        }

        act.finishing = true;
        act.nextAtMs = now + randRange(100, 170);
    }
}

export const StreamerMode = new StreamerModeImpl();
