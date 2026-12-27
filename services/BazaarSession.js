// V6 BazaarSession: single-owner GuiSession-backed instant-buy state machine with
// button/prefix verification, price cap check, sign submission, Warning 2-click handling,
// bounded timeouts, and automatic worldUnload cancellation.

import { getItemDisplayName, getItemLore, isWorldReady } from '../core/Compat';
import { V6Promise, scheduleTicks } from '../core/Concurrency';
import { GuiSession, findSlotInSnapshot, getContainerSnapshot } from '../core/GuiSession';
import { createResourceTracker } from '../core/Resources';

const STEP_TIMEOUT_MS = 6000;
const BAZAAR_GUI_PRIORITY = 40;

function parseCoinValue(raw) {
    const clean = String(raw || '').replace(/,/g, '').trim().toLowerCase();
    if (!clean) return NaN;
    let mult = 1;
    let body = clean;
    if (body.endsWith('k')) {
        mult = 1000;
        body = body.slice(0, -1);
    } else if (body.endsWith('m')) {
        mult = 1000000;
        body = body.slice(0, -1);
    } else if (body.endsWith('b')) {
        mult = 1000000000;
        body = body.slice(0, -1);
    }
    const val = Number(body);
    return Number.isFinite(val) ? val * mult : NaN;
}

function extractPriceFromItem(item) {
    const lore = getItemLore(item);
    for (let i = 0; i < lore.length; i++) {
        const line = String(lore[i] || '').trim();
        let match = line.match(/(?:price|total|cost):\s*([\d,.]+[kmb]?)/i);
        if (!match) match = line.match(/([\d,.]+[kmb]?)\s*coins/i);
        if (match) {
            const val = parseCoinValue(match[1]);
            if (Number.isFinite(val)) return val;
        }
    }
    return NaN;
}

function findConfirmBuySlot(snap) {
    if (!snap || !Array.isArray(snap.items)) return -1;
    for (let i = 0; i < snap.containerSlotCount; i++) {
        const item = snap.items[i];
        if (!item) continue;
        const name = getItemDisplayName(item).toLowerCase();
        if (name === 'custom amount' || name.includes('confirm') || name.includes('buy instantly')) {
            if (Number.isFinite(extractPriceFromItem(item))) return i;
        }
    }
    return -1;
}

class BazaarSessionService {
    constructor() {
        this._active = false;
        this._token = 0;
        this._guiLease = null;
        this._resources = createResourceTracker('BazaarSession');
        this._resources.on('worldUnload', () => this.cancel());
        this._resources.activate();
    }

    isActive() {
        return this._active;
    }

    cancel() {
        if (!this._active) return;
        this._token++;
        this._active = false;
        if (this._guiLease) {
            const lease = this._guiLease;
            this._guiLease = null;
            GuiSession.close(lease, 1500).finally(() => GuiSession.release(lease));
        }
    }

    buyInstant(itemName, count, maxPrice, options) {
        const opts = options || {};
        const name = String(itemName || '').trim();
        const amount = String(count ?? '').trim();
        const maxBudget = Number(maxPrice);
        const ownerId = opts.ownerId || 'BazaarSession';
        const priority = Number.isFinite(opts.priority) ? opts.priority : BAZAAR_GUI_PRIORITY;
        const stepDelayTicks = Number.isFinite(opts.stepDelayTicks) && opts.stepDelayTicks > 0 ? Math.floor(opts.stepDelayTicks) : 0;

        const pauseStep = (val) => {
            if (stepDelayTicks <= 0) return V6Promise.resolve(val);
            return new V6Promise((resolve, reject) => {
                scheduleTicks(
                    stepDelayTicks,
                    () => {
                        if (!isValid()) reject(new Error('Cancelled'));
                        // The Bazaar reopens its menus when prices change, so the picture from before the pause is out of date.
                        else resolve(val && val.containerId !== undefined ? getContainerSnapshot() || val : val);
                    },
                    { owner: ownerId, scope: 'world' }
                );
            });
        };

        if (this._active) return V6Promise.reject(new Error('BazaarSession already active'));
        if (!isWorldReady() || !name || !amount || !Number.isFinite(maxBudget) || maxBudget <= 0) {
            return V6Promise.reject(new Error('Invalid BazaarSession buy arguments'));
        }

        const guiToken = GuiSession.acquire(ownerId, priority, () => {
            this._token++;
            this._active = false;
            this._guiLease = null;
        });
        if (!guiToken) return V6Promise.reject(new Error('Could not acquire GUI lease'));

        const runToken = ++this._token;
        this._active = true;
        this._guiLease = guiToken;

        const isValid = () => this._active && this._token === runToken && GuiSession.isOwner(guiToken);

        const cleanup = (success, err) => {
            if (this._token === runToken) {
                this._active = false;
                this._guiLease = null;
            }
            const closePromise = GuiSession.isOwner(guiToken) ? GuiSession.close(guiToken, 1500).catch(() => {}) : V6Promise.resolve();
            return closePromise.then(() => {
                GuiSession.release(guiToken);
                if (err) throw err;
                return success;
            });
        };

        ChatLib.command('bz ' + name);

        return GuiSession.waitForScreen(guiToken, {
            titlePrefix: 'Bazaar',
            minPopulated: 1,
            timeoutMs: STEP_TIMEOUT_MS,
            matcher: (snap) => findSlotInSnapshot(snap, name, { exact: true }) >= 0,
        })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                const slot = findSlotInSnapshot(snap, name, { exact: true });
                if (slot < 0) throw new Error('Item not found in Bazaar search: ' + name);
                return GuiSession.clickSlot(guiToken, slot, { expectedContainerId: snap.containerId, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    buttons: ['Buy Instantly'],
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then((snap) => pauseStep(snap))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.clickByName(guiToken, 'Buy Instantly', { exact: true, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    buttons: ['Custom Amount'],
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then((snap) => pauseStep(snap))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.clickByName(guiToken, 'Custom Amount', { exact: true, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => pauseStep(true))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.submitSign(guiToken, amount, STEP_TIMEOUT_MS);
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                    matcher: (snap) => findConfirmBuySlot(snap) >= 0,
                });
            })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                const confirmSlot = findConfirmBuySlot(snap);
                if (confirmSlot < 0) throw new Error('Confirm slot not found');
                const price = extractPriceFromItem(snap.items[confirmSlot]);
                if (!Number.isFinite(price) || price > maxBudget) {
                    throw new Error('Price exceeds cap: ' + price + ' > ' + maxBudget);
                }
                return GuiSession.clickSlot(guiToken, confirmSlot, {
                    expectedContainerId: snap.containerId,
                    timeoutMs: STEP_TIMEOUT_MS,
                }).then(() => confirmSlot);
            })
            .then((confirmSlot) => {
                if (!isValid()) throw new Error('Cancelled');
                // Handle Hypixel's two-click Warning confirmation if triggered
                return new V6Promise((resolve, reject) => {
                    scheduleTicks(
                        8,
                        () => {
                            if (!isValid()) {
                                reject(new Error('Cancelled'));
                                return;
                            }
                            const currentSnap = getContainerSnapshot();
                            if (!currentSnap) {
                                resolve(true);
                                return;
                            }
                            const slotName = getItemDisplayName(currentSnap.items[confirmSlot]).toLowerCase();
                            if (slotName.includes('warning')) {
                                GuiSession.clickSlot(guiToken, confirmSlot, {
                                    expectedContainerId: currentSnap.containerId,
                                    timeoutMs: STEP_TIMEOUT_MS,
                                })
                                    .then(() => resolve(true))
                                    .catch(reject);
                                return;
                            }
                            resolve(true);
                        },
                        { owner: ownerId, scope: 'world' }
                    );
                });
            })
            .then(() => cleanup(true, null))
            .catch((err) => cleanup(false, err));
    }

    createBuyOrder(itemName, count, maxPrice, options) {
        const opts = options || {};
        const name = String(itemName || '').trim();
        const amount = String(Math.max(1, Math.floor(Number(count) || 1)));
        const maxBudget = Number(maxPrice);
        const ownerId = opts.ownerId || 'BazaarSessionOrder';
        const priority = Number.isFinite(opts.priority) ? opts.priority : BAZAAR_GUI_PRIORITY;
        const stepDelayTicks = Number.isFinite(opts.stepDelayTicks) && opts.stepDelayTicks > 0 ? Math.floor(opts.stepDelayTicks) : 4;

        if (this._active) return V6Promise.reject(new Error('BazaarSession already active'));
        if (!isWorldReady() || !name || !Number.isFinite(maxBudget) || maxBudget <= 0) {
            return V6Promise.reject(new Error('Invalid BazaarSession order arguments'));
        }

        const guiToken = GuiSession.acquire(ownerId, priority, () => {
            this._token++;
            this._active = false;
            this._guiLease = null;
        });
        if (!guiToken) return V6Promise.reject(new Error('Could not acquire GUI lease'));

        const runToken = ++this._token;
        this._active = true;
        this._guiLease = guiToken;

        const isValid = () => this._active && this._token === runToken && GuiSession.isOwner(guiToken);
        const pauseStep = (val) => {
            if (stepDelayTicks <= 0) return V6Promise.resolve(val);
            return new V6Promise((resolve, reject) => {
                scheduleTicks(
                    stepDelayTicks,
                    () => {
                        if (!isValid()) reject(new Error('Cancelled'));
                        // The Bazaar reopens its menus when prices change, so the picture from before the pause is out of date.
                        else resolve(val && val.containerId !== undefined ? getContainerSnapshot() || val : val);
                    },
                    { owner: ownerId, scope: 'world' }
                );
            });
        };

        const cleanup = (success, err) => {
            if (this._token === runToken) {
                this._active = false;
                this._guiLease = null;
            }
            const closePromise = GuiSession.isOwner(guiToken) ? GuiSession.close(guiToken, 1500).catch(() => {}) : V6Promise.resolve();
            return closePromise.then(() => {
                GuiSession.release(guiToken);
                if (err) throw err;
                return success;
            });
        };

        ChatLib.command('bz ' + name);

        return GuiSession.waitForScreen(guiToken, {
            titlePrefix: 'Bazaar',
            minPopulated: 1,
            timeoutMs: STEP_TIMEOUT_MS,
            matcher: (snap) => findSlotInSnapshot(snap, name, { exact: true }) >= 0 || findSlotInSnapshot(snap, name, { exact: false }) >= 0,
        })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                let slot = findSlotInSnapshot(snap, name, { exact: true });
                if (slot < 0) slot = findSlotInSnapshot(snap, name, { exact: false });
                if (slot < 0) throw new Error('Item not found in Bazaar search: ' + name);
                return GuiSession.clickSlot(guiToken, slot, { expectedContainerId: snap.containerId, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    buttons: ['Create Buy Order'],
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then((snap) => pauseStep(snap))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.clickByName(guiToken, 'Create Buy Order', { exact: false, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    buttons: ['Custom Amount'],
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then((snap) => pauseStep(snap))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.clickByName(guiToken, 'Custom Amount', { exact: true, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => pauseStep(true))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.submitSign(guiToken, amount, STEP_TIMEOUT_MS);
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                    matcher: (snap) => findSlotInSnapshot(snap, 'Top Order +0.1', { exact: false }) >= 0,
                });
            })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                const topSlot = findSlotInSnapshot(snap, 'Top Order +0.1', { exact: false });
                if (topSlot < 0) throw new Error('Top Order +0.1 button not found');
                return GuiSession.clickSlot(guiToken, topSlot, { expectedContainerId: snap.containerId, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                    matcher: (snap) => findSlotInSnapshot(snap, 'Buy Order', { exact: false }) >= 0,
                });
            })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                const confirmSlot = findSlotInSnapshot(snap, 'Buy Order', { exact: false });
                if (confirmSlot < 0) throw new Error('Confirm Buy Order slot not found');
                const price = extractPriceFromItem(snap.items[confirmSlot]);
                if (Number.isFinite(price) && price > maxBudget) {
                    throw new Error('Order price exceeds cap: ' + Math.round(price) + ' > ' + Math.round(maxBudget));
                }
                return GuiSession.clickSlot(guiToken, confirmSlot, {
                    expectedContainerId: snap.containerId,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then(() => cleanup(true, null))
            .catch((err) => cleanup(false, err));
    }

    createSellOffer(itemName, minUnitPrice, options) {
        const opts = options || {};
        const name = String(itemName || '').trim();
        const minPrice = Number.isFinite(minUnitPrice) ? Number(minUnitPrice) : 0;
        const ownerId = opts.ownerId || 'BazaarSessionSellOffer';
        const priority = Number.isFinite(opts.priority) ? opts.priority : BAZAAR_GUI_PRIORITY;
        const stepDelayTicks = Number.isFinite(opts.stepDelayTicks) && opts.stepDelayTicks > 0 ? Math.floor(opts.stepDelayTicks) : 4;

        if (this._active) return V6Promise.reject(new Error('BazaarSession already active'));
        if (!isWorldReady() || !name) return V6Promise.reject(new Error('Invalid BazaarSession sell arguments'));

        const guiToken = GuiSession.acquire(ownerId, priority, () => {
            this._token++;
            this._active = false;
            this._guiLease = null;
        });
        if (!guiToken) return V6Promise.reject(new Error('Could not acquire GUI lease'));

        const runToken = ++this._token;
        this._active = true;
        this._guiLease = guiToken;

        const isValid = () => this._active && this._token === runToken && GuiSession.isOwner(guiToken);
        const pauseStep = (val) => {
            if (stepDelayTicks <= 0) return V6Promise.resolve(val);
            return new V6Promise((resolve, reject) => {
                scheduleTicks(
                    stepDelayTicks,
                    () => {
                        if (!isValid()) reject(new Error('Cancelled'));
                        // The Bazaar reopens its menus when prices change, so the picture from before the pause is out of date.
                        else resolve(val && val.containerId !== undefined ? getContainerSnapshot() || val : val);
                    },
                    { owner: ownerId, scope: 'world' }
                );
            });
        };

        const cleanup = (success, err) => {
            if (this._token === runToken) {
                this._active = false;
                this._guiLease = null;
            }
            const closePromise = GuiSession.isOwner(guiToken) ? GuiSession.close(guiToken, 1500).catch(() => {}) : V6Promise.resolve();
            return closePromise.then(() => {
                GuiSession.release(guiToken);
                if (err) throw err;
                return success;
            });
        };

        ChatLib.command('bz ' + name);

        return GuiSession.waitForScreen(guiToken, {
            titlePrefix: 'Bazaar',
            minPopulated: 1,
            timeoutMs: STEP_TIMEOUT_MS,
            matcher: (snap) => findSlotInSnapshot(snap, name, { exact: true }) >= 0 || findSlotInSnapshot(snap, name, { exact: false }) >= 0,
        })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                let slot = findSlotInSnapshot(snap, name, { exact: true });
                if (slot < 0) slot = findSlotInSnapshot(snap, name, { exact: false });
                if (slot < 0) throw new Error('Item not found in Bazaar search: ' + name);
                return GuiSession.clickSlot(guiToken, slot, { expectedContainerId: snap.containerId, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    buttons: ['Create Sell Offer'],
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then((snap) => pauseStep(snap))
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.clickByName(guiToken, 'Create Sell Offer', { exact: false, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                    matcher: (snap) => findSlotInSnapshot(snap, 'Best Offer -0.1', { exact: false }) >= 0,
                });
            })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                const bestSlot = findSlotInSnapshot(snap, 'Best Offer -0.1', { exact: false });
                if (bestSlot < 0) throw new Error('Best Offer -0.1 slot not found');
                return GuiSession.clickSlot(guiToken, bestSlot, { expectedContainerId: snap.containerId, timeoutMs: STEP_TIMEOUT_MS });
            })
            .then(() => {
                if (!isValid()) throw new Error('Cancelled');
                return GuiSession.waitForScreen(guiToken, {
                    minPopulated: 1,
                    timeoutMs: STEP_TIMEOUT_MS,
                    matcher: (snap) => findSlotInSnapshot(snap, 'Sell Offer', { exact: false }) >= 0,
                });
            })
            .then((snap) => pauseStep(snap))
            .then((snap) => {
                if (!isValid()) throw new Error('Cancelled');
                const confirmSlot = findSlotInSnapshot(snap, 'Sell Offer', { exact: false });
                if (confirmSlot < 0) throw new Error('Confirm Sell Offer slot not found');
                const price = extractPriceFromItem(snap.items[confirmSlot]);
                if (minPrice > 0 && Number.isFinite(price) && price < minPrice) {
                    throw new Error('Sell price below floor: ' + Math.round(price) + ' < ' + Math.round(minPrice));
                }
                return GuiSession.clickSlot(guiToken, confirmSlot, {
                    expectedContainerId: snap.containerId,
                    timeoutMs: STEP_TIMEOUT_MS,
                });
            })
            .then(() => cleanup(true, null))
            .catch((err) => cleanup(false, err));
    }
}

export const BazaarSession = new BazaarSessionService();
