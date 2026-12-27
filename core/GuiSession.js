// Single-owner, state-machine container & sign manager with containerId validation,
// server confirmation waits, bounded timeouts, and deduplicated close handling.

import {
    ClientboundContainerClosePacket,
    ClientboundContainerSetContentPacket,
    ClientboundContainerSetSlotPacket,
    ClientboundOpenScreenPacket,
    closeCurrentContainer,
    getActiveContainerId,
    getContainerContentData,
    getContainerSlotData,
    getItemDisplayName,
    getItemIdentityKey,
    getItemLore,
    getItemRegistryName,
    getOpenScreenData,
    isInSignGui,
    isWorldReady,
    stripFormatting
} from './Compat';
import { V6Promise, createPacketInbox } from './Concurrency';
import { between } from './Humanize';
import { createLeaseManager } from './Navigation';

export const GUI_STATE = {
    IDLE: 'IDLE',
    WAIT_OPEN: 'WAIT_OPEN',
    READY: 'READY',
    WAIT_ACK: 'WAIT_ACK',
    WAIT_SIGN: 'WAIT_SIGN',
    WAIT_CLOSE: 'WAIT_CLOSE',
    FAILED: 'FAILED',
};

const DEFAULT_TIMEOUT_MS = 5000;

export { closeCurrentContainer };

export function getContainerSnapshot() {
    if (!Client.isInGui()) return null;
    const container = Player.getContainer();
    if (!container) return null;

    const rawItems = typeof container.getItems === 'function' ? container.getItems() : null;
    const len = !rawItems
        ? 0
        : typeof rawItems.length === 'number'
          ? rawItems.length
          : typeof rawItems.size === 'function'
            ? Number(rawItems.size())
            : 0;
    const items = [];
    let populatedCount = 0;

    for (let i = 0; i < len; i++) {
        const stack = container.getStackInSlot(i);
        items.push(stack || null);
        if (stack) {
            const name = getItemDisplayName(stack);
            const reg = getItemRegistryName(stack);
            if (name.length > 0 || (reg && reg !== 'minecraft:air')) populatedCount++;
        }
    }

    const containerSlotCount = Math.max(0, len - 36);
    const rawTitle = typeof container.getName === 'function' ? container.getName() : '';
    return {
        containerId: getActiveContainerId(),
        title: stripFormatting(rawTitle),
        size: len,
        containerSlotCount,
        populatedCount,
        items,
    };
}

export function findSlotInSnapshot(snapshot, name, options) {
    if (!snapshot || !Array.isArray(snapshot.items)) return -1;
    const opts = options || {};
    const needle = String(name || '').toLowerCase();
    const exact = opts.exact === true;
    const loreNeedle = opts.loreIncludes ? String(opts.loreIncludes).toLowerCase() : null;
    const includePlayerInv = opts.includePlayerInv === true;
    const playerInvOnly = opts.playerInvOnly === true;

    const start = playerInvOnly ? snapshot.containerSlotCount : 0;
    const end = includePlayerInv || playerInvOnly ? snapshot.size : snapshot.containerSlotCount;

    for (let slot = start; slot < end; slot++) {
        const item = snapshot.items[slot];
        if (!item) continue;
        const display = getItemDisplayName(item).toLowerCase();
        if (!display) continue;
        const nameOk = needle.length === 0 ? true : exact ? display === needle : display.includes(needle);
        if (!nameOk) continue;

        if (loreNeedle) {
            const lore = getItemLore(item);
            let loreMatched = false;
            for (let j = 0; j < lore.length; j++) {
                if (lore[j].toLowerCase().includes(loreNeedle)) {
                    loreMatched = true;
                    break;
                }
            }
            if (!loreMatched) continue;
        }
        return slot;
    }
    return -1;
}

export function snapshotHasButtons(snapshot, buttonNames) {
    if (!snapshot || !Array.isArray(buttonNames) || buttonNames.length === 0) return false;
    for (let i = 0; i < buttonNames.length; i++) {
        if (findSlotInSnapshot(snapshot, buttonNames[i]) < 0) return false;
    }
    return true;
}

class GuiSessionManagerImpl {
    constructor() {
        this._state = GUI_STATE.IDLE;
        this._pendingOp = null;
        this._lastOpenPacket = null;
        this._openSeq = 0;
        this._contentSeq = 0;
        this._slotUpdates = new Map();
        this._lastClosedSeq = 0;

        this._lease = createLeaseManager('gui', (event) => {
            if (event !== 'acquired') {
                this._failPending(new Error('GUI lease ended: ' + event));
                this._state = GUI_STATE.IDLE;
            }
        });

        this._tickTrigger = register('tick', () => this._onTick()).unregister();

        this._openInbox = createPacketInbox(
            ClientboundOpenScreenPacket,
            (packet) => getOpenScreenData(packet),
            (data) => {
                this._openSeq++;
                this._lastOpenPacket = data;
                this._slotUpdates.clear();
            }
        );

        this._contentInbox = createPacketInbox(
            ClientboundContainerSetContentPacket,
            (packet) => getContainerContentData(packet),
            (data) => {
                if (data.containerId !== null) this._contentSeq++;
            }
        );

        this._slotInbox = createPacketInbox(
            ClientboundContainerSetSlotPacket,
            (packet) => getContainerSlotData(packet),
            (data) => {
                if (data.containerId === null || data.slot === null) return;
                const key = data.containerId + ':' + data.slot;
                this._slotUpdates.set(key, (this._slotUpdates.get(key) || 0) + 1);
            }
        );

        this._closeInbox = ClientboundContainerClosePacket
            ? createPacketInbox(
                  ClientboundContainerClosePacket,
                  () => true,
                  () => {
                      this._lastClosedSeq++;
                  }
              )
            : null;
    }

    _startInboxes() {
        this._openInbox.start();
        this._contentInbox.start();
        this._slotInbox.start();
        if (this._closeInbox) this._closeInbox.start();
    }

    _stopInboxes() {
        this._openInbox.stop();
        this._contentInbox.stop();
        this._slotInbox.stop();
        if (this._closeInbox) this._closeInbox.stop();
    }

    _syncPolling() {
        const active = this._pendingOp !== null;
        if (active && !this._tickTrigger.isRegistered()) this._tickTrigger.register();
        else if (!active && this._tickTrigger.isRegistered()) this._tickTrigger.unregister();
    }

    acquire(ownerId, priority, onPreempted) {
        const token = this._lease.acquire(ownerId, priority, onPreempted);
        if (token) this._startInboxes();
        return token;
    }

    release(token) {
        const released = this._lease.release(token);
        if (released) {
            this._failPending(new Error('GUI lease released'));
            this._state = GUI_STATE.IDLE;
            this._stopInboxes();
            this._syncPolling();
        }
        return released;
    }

    isOwner(token) {
        return this._lease.isOwner(token);
    }

    getOwner() {
        return this._lease.getOwner();
    }

    getState() {
        return this._state;
    }

    _failPending(error) {
        const op = this._pendingOp;
        this._pendingOp = null;
        this._syncPolling();
        if (op && op.reject) op.reject(error);
    }

    _resolvePending(value) {
        const op = this._pendingOp;
        this._pendingOp = null;
        this._syncPolling();
        if (op && op.resolve) op.resolve(value);
    }

    _startOp(token, state, timeoutMs, evaluator) {
        if (!this._lease.isOwner(token)) {
            return V6Promise.reject(new Error('Caller does not own GUI lease'));
        }
        if (!isWorldReady()) {
            return V6Promise.reject(new Error('World not loaded'));
        }
        if (this._pendingOp) {
            this._failPending(new Error('Superseded by newer GUI operation'));
        }

        const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS);
        this._state = state;

        return new V6Promise((resolve, reject) => {
            this._pendingOp = {
                token,
                state,
                deadline,
                evaluator,
                resolve,
                reject,
            };
            this._syncPolling();
        });
    }

    waitForScreen(token, options) {
        const opts = options || {};
        const titlePrefix = opts.titlePrefix ? String(opts.titlePrefix).toLowerCase() : null;
        const buttons = Array.isArray(opts.buttons) ? opts.buttons : null;
        const matcher = typeof opts.matcher === 'function' ? opts.matcher : null;
        const requireNewOpen = opts.requireNewOpen === true;
        const baselineOpenSeq = this._openSeq;
        const minPopulated = Number.isFinite(opts.minPopulated) ? opts.minPopulated : 1;

        return this._startOp(token, GUI_STATE.WAIT_OPEN, opts.timeoutMs, () => {
            if (!Client.isInGui()) return null;
            if (requireNewOpen && this._openSeq <= baselineOpenSeq) return null;

            const snap = getContainerSnapshot();
            if (!snap || snap.containerId === null) return null;
            if (snap.populatedCount < minPopulated) return null;

            if (titlePrefix && !snap.title.toLowerCase().startsWith(titlePrefix)) return null;
            if (buttons && !snapshotHasButtons(snap, buttons)) return null;
            if (matcher && !matcher(snap)) return null;

            this._state = GUI_STATE.READY;
            return { done: true, value: snap };
        });
    }

    clickSlot(token, slot, options) {
        const opts = options || {};
        if (!this._lease.isOwner(token)) return V6Promise.reject(new Error('Caller does not own GUI lease'));
        if (!Client.isInGui()) return V6Promise.reject(new Error('No GUI open'));

        const container = Player.getContainer();
        const snap = getContainerSnapshot();
        if (!container || !snap || snap.containerId === null) {
            return V6Promise.reject(new Error('Container unavailable'));
        }
        if (opts.expectedContainerId !== undefined && snap.containerId !== opts.expectedContainerId) {
            return V6Promise.reject(new Error('Stale containerId'));
        }
        if (!Number.isFinite(slot) || slot < 0 || slot >= snap.size) {
            return V6Promise.reject(new Error('Slot out of bounds: ' + slot));
        }

        const slotIdx = Math.floor(slot);
        const beforeContainerId = snap.containerId;
        const slotUpdateKey = beforeContainerId + ':' + slotIdx;
        // click after an uneven human pause, never on the exact tick the menu is ready
        // (instant: true for rhythm and clicker games, where the pause would lose)
        const clickAt = opts.instant === true ? 0 : Date.now() + between(60, 180);
        let clicked = false;
        let beforeKey;
        let beforeOpenSeq;
        let beforeContentSeq;
        let beforeCloseSeq;
        let beforeSlotSeq;

        const confirmPredicate = typeof opts.confirm === 'function' ? opts.confirm : null;

        return this._startOp(token, GUI_STATE.WAIT_ACK, opts.timeoutMs, () => {
            const currentSnap = getContainerSnapshot();
            if (!clicked) {
                if (Date.now() < clickAt) return null;
                const menu = Player.getContainer();
                if (!menu || !currentSnap || currentSnap.containerId !== beforeContainerId) throw new Error('Menu changed before click');
                beforeKey = getItemIdentityKey(currentSnap.items[slotIdx]);
                beforeOpenSeq = this._openSeq;
                beforeContentSeq = this._contentSeq;
                beforeCloseSeq = this._lastClosedSeq;
                beforeSlotSeq = this._slotUpdates.get(slotUpdateKey) || 0;
                menu.click(slotIdx, opts.shift === true, opts.button || 'LEFT');
                clicked = true;
                return null;
            }
            if (confirmPredicate) {
                if (confirmPredicate(currentSnap)) {
                    this._state = currentSnap ? GUI_STATE.READY : GUI_STATE.IDLE;
                    return { done: true, value: currentSnap };
                }
                return null;
            }

            if (!Client.isInGui() || this._lastClosedSeq > beforeCloseSeq) {
                this._state = GUI_STATE.IDLE;
                return { done: true, value: null };
            }

            if (currentSnap && currentSnap.containerId !== beforeContainerId) {
                this._state = GUI_STATE.READY;
                return { done: true, value: currentSnap };
            }

            const slotChanged = (this._slotUpdates.get(slotUpdateKey) || 0) > beforeSlotSeq;
            const contentChanged = this._contentSeq > beforeContentSeq || this._openSeq > beforeOpenSeq;
            const keyChanged = currentSnap ? getItemIdentityKey(currentSnap.items[slotIdx]) !== beforeKey : false;

            if (slotChanged || contentChanged || keyChanged) {
                this._state = GUI_STATE.READY;
                return { done: true, value: currentSnap };
            }
            return null;
        });
    }

    clickByName(token, name, options) {
        const opts = options || {};
        if (!this._lease.isOwner(token)) return V6Promise.reject(new Error('Caller does not own GUI lease'));
        const snap = getContainerSnapshot();
        if (!snap) return V6Promise.reject(new Error('No container open'));
        const slot = findSlotInSnapshot(snap, name, opts);
        if (slot < 0) return V6Promise.reject(new Error('Menu button not found: ' + name));
        const clickOpts = Object.assign({}, opts, { expectedContainerId: snap.containerId });
        return this.clickSlot(token, slot, clickOpts);
    }

    submitSign(token, text, timeoutMs) {
        if (!this._lease.isOwner(token)) return V6Promise.reject(new Error('Caller does not own GUI lease'));
        let submitted = false;

        return this._startOp(token, GUI_STATE.WAIT_SIGN, timeoutMs, () => {
            if (!submitted) {
                if (!isInSignGui()) return null;
                Client.setSignLine(0, String(text));
                // Single close submits the sign; never send an extra ServerboundContainerClosePacket
                Client.currentGui.close();
                submitted = true;
                return null;
            }
            if (!isInSignGui()) {
                this._state = Client.isInGui() ? GUI_STATE.READY : GUI_STATE.IDLE;
                return { done: true, value: true };
            }
            return null;
        });
    }

    close(token, timeoutMs) {
        if (!this._lease.isOwner(token)) return V6Promise.reject(new Error('Caller does not own GUI lease'));
        if (!Client.isInGui()) {
            this._state = GUI_STATE.IDLE;
            return V6Promise.resolve(true);
        }

        // Cleanly close server container + client screen (handles MC 26.2 AbstractContainerScreen reliably)
        try {
            closeCurrentContainer();
        } catch (error) {
            return V6Promise.reject(error);
        }

        return this._startOp(token, GUI_STATE.WAIT_CLOSE, timeoutMs || 2000, () => {
            if (!Client.isInGui()) {
                this._state = GUI_STATE.IDLE;
                return { done: true, value: true };
            }
            return null;
        });
    }

    _onTick() {
        const op = this._pendingOp;
        if (!op) {
            this._syncPolling();
            return;
        }
        if (!isWorldReady() || !this._lease.isOwner(op.token)) {
            this._state = GUI_STATE.FAILED;
            this._failPending(new Error('GUI session aborted'));
            return;
        }

        try {
            const res = op.evaluator();
            if (res && res.done) {
                this._resolvePending(res.value);
                return;
            }
        } catch (error) {
            this._state = GUI_STATE.FAILED;
            this._failPending(error);
            return;
        }

        if (Date.now() >= op.deadline) {
            this._state = GUI_STATE.FAILED;
            this._failPending(new Error('GUI operation timed out in state ' + op.state));
        }
    }

    _handleWorldUnload() {
        this._failPending(new Error('World unloaded'));
        this._state = GUI_STATE.IDLE;
        this._lastOpenPacket = null;
        this._slotUpdates.clear();
        this._lease.forceReleaseAll('worldUnload');
        this._stopInboxes();
        this._syncPolling();
    }

    _handleGameUnload() {
        this._handleWorldUnload();
    }
}

export const GuiSession = new GuiSessionManagerImpl();

register('worldUnload', () => GuiSession._handleWorldUnload());
register('gameUnload', () => GuiSession._handleGameUnload());
