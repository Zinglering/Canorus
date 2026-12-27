// V6 MinionCollector: collects nearby Private Island minions using Compat.sendInteractEntityPacket & GuiSession.

import { ArmorStandEntity, MCVec3, isWorldReady, sendInteractEntityPacket } from '../core/Compat';
import { GuiSession } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';
import { WorldInfo } from '../services/WorldInfo';

const COLLECT_ALL_SLOT = 48;

const STATE = {
    SCANNING: 'SCANNING',
    WAIT_OPEN: 'WAIT_OPEN',
    COLLECTING: 'COLLECTING',
    CLOSING: 'CLOSING',
};

class MinionCollectorModule extends ModuleBase {
    constructor() {
        super({
            name: 'Minion Collector',
            subcategory: 'Skills',
            description: 'Automatically collects nearby minions on your Private Island.',
            tooltip: 'Interacts with nearby minions within range and clicks Collect All.',
            theme: '#e6b85c',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });

        this.reachRange = 3.0;
        this.actionDelayTicks = 3;
        this.privateIslandOnly = true;
        this.resetMemoryOnEnable = false;
        this._collectedPositions = new Set();
        this._queue = [];
        this._queuedIds = new Set();
        this._cooldownTicks = 0;

        this.addSlider(
            'Reach Range',
            2.0,
            4.5,
            3.0,
            (value) => {
                this.reachRange = Math.max(2, Math.min(4.5, Number(value) || 3));
            },
            'Maximum block distance to interact with minions.',
            { decimals: 1 }
        );
        this.addSlider(
            'Minion Cooldown (ticks)',
            1,
            15,
            3,
            (v) => (this.actionDelayTicks = Math.max(1, Math.floor(Number(v) || 3))),
            'Tick delay between collecting consecutive minions.'
        );
        this.addToggle(
            'Private Island Only',
            (v) => (this.privateIslandOnly = !!v),
            'Only scans for minions while on your Private Island.',
            true
        );
        this.addToggle(
            'Reset Collected List On Enable',
            (v) => (this.resetMemoryOnEnable = !!v),
            'Clears previously collected minion coordinates each time you toggle on.',
            false
        );

        this.on('tick', () => this._onTick());
        this.on('worldUnload', () => this._resetAll());
    }

    _resetAll() {
        this._collectedPositions.clear();
        this._queue = [];
        this._queuedIds.clear();
        this._cooldownTicks = 0;
        this.releaseGui();
    }

    onEnable() {
        if (this.resetMemoryOnEnable) this._collectedPositions.clear();
        this._queue = [];
        this._queuedIds.clear();
        this._cooldownTicks = 0;
        this.setState(STATE.SCANNING);
    }

    onDisable() {
        this._queue = [];
        this._queuedIds.clear();
        this._cooldownTicks = 0;
    }

    _scanNearbyMinions() {
        const stands = World.getAllEntitiesOfType(ArmorStandEntity);
        if (!stands) return;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());

        const isIndexed = typeof stands.length === 'number';
        const len = isIndexed ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;

        for (let i = 0; i < len; i++) {
            const entity = isIndexed ? stands[i] : stands.get(i);
            if (!entity || entity.isDead?.()) continue;

            const bx = Math.floor(Number(entity.getX()));
            const by = Math.floor(Number(entity.getY()));
            const bz = Math.floor(Number(entity.getZ()));
            const posKey = bx + ',' + by + ',' + bz;
            if (this._collectedPositions.has(posKey)) continue;

            if (Math.hypot(px - bx, py - by, pz - bz) >= this.reachRange) continue;

            let hasEquipment = false;
            for (let slot = 0; slot <= 5; slot++) {
                if (typeof entity.getStackInSlot === 'function' && entity.getStackInSlot(slot)) {
                    hasEquipment = true;
                    break;
                }
            }
            if (!hasEquipment) continue;

            const mcEnt = entity.toMC?.();
            if (!mcEnt) continue;
            const id = Number(mcEnt.getId());
            if (this._queuedIds.has(id)) continue;

            this._queuedIds.add(id);
            this._queue.push({ id, posKey });
        }
    }

    _onTick() {
        if (!isWorldReady()) return;
        if (this.privateIslandOnly && WorldInfo.getArea() !== 'Private Island') return;

        if (this._cooldownTicks > 0) {
            this._cooldownTicks--;
            return;
        }

        if (this.state !== STATE.SCANNING) {
            if (this.isStateTimedOut(4500)) {
                this.releaseGui();
                this.setState(STATE.SCANNING);
            }
            return;
        }

        if (Client.isInGui()) return;

        this._scanNearbyMinions();
        if (this._queue.length === 0) return;

        const next = this._queue.shift();
        this._queuedIds.delete(next.id);
        this._collectedPositions.add(next.posKey);

        const guiToken = this.acquireGui(35);
        if (!guiToken) return;

        const sessionToken = this.getSessionToken();
        this.setState(STATE.WAIT_OPEN);
        sendInteractEntityPacket(next.id, new MCVec3(0.0, 0.5, 0.0), false);

        GuiSession.waitForScreen(guiToken, {
            matcher: (snap) => snap.title.includes('Minion'),
            timeoutMs: 2500,
        })
            .then((snap) => {
                if (!this.isSessionValid(sessionToken)) return null;
                this.setState(STATE.COLLECTING);
                return GuiSession.clickSlot(guiToken, COLLECT_ALL_SLOT, {
                    expectedContainerId: snap.containerId,
                    button: 'LEFT',
                    timeoutMs: 2000,
                });
            })
            .then(() => {
                if (!this.isSessionValid(sessionToken)) return null;
                this.setState(STATE.CLOSING);
                return GuiSession.close(guiToken, 1500);
            })
            .catch(() => {
                if (this.isSessionValid(sessionToken)) {
                    GuiSession.close(guiToken, 1000).catch(() => {});
                }
            })
            .finally(() => {
                if (!this.isSessionValid(sessionToken)) return;
                this.releaseGui();
                this._cooldownTicks = 4;
                this.setState(STATE.SCANNING);
            });
    }
}

export const MinionCollector = new MinionCollectorModule();
