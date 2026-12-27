// Canorus Excavator Macro: automatically travels to the Dwarven Base Camp Fossil Excavator,
// starts excavations with Suspicious Scrap, and clicks revealed fossil tiles (lime) or
// unexcavated dirt tiles (brown) for Glacite Powder and Fossil drops.

import {
    closeCurrentContainer,
    getItemDisplayName,
    getItemLore,
    getItemRegistryName,
    isWorldReady,
    moveMinecraftCursorToSlot,
    sendServerCommand,
    stripFormatting
} from '../../core/Compat';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { WorldInfo } from '../../services/WorldInfo';

const EXCAVATOR_POS = [19, 120, 227];
const EXCAVATOR_LOOK = { x: 19.5, y: 121.0, z: 227.5 };

const STATE = {
    WAITING: 'WAITING',
    TRAVELING: 'TRAVELING',
    OPENING: 'OPENING',
    SETUP: 'SETUP',
    EXCAVATING: 'EXCAVATING',
};

function dist3(ax, ay, az, bx, by, bz) {
    const dx = ax - bx;
    const dy = ay - by;
    const dz = az - bz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function getContainerTitle() {
    if (!Client.isInGui()) return '';
    try {
        const container = Player.getContainer();
        if (!container || typeof container.getName !== 'function') return '';
        return stripFormatting(container.getName()).trim();
    } catch (error) {
        return '';
    }
}

function isLookingAtEntity() {
    try {
        const looking = Player.lookingAt();
        if (!looking) return false;
        return looking instanceof Entity || typeof looking.getEntity === 'function';
    } catch (error) {
        return false;
    }
}

class ExcavatorMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Excavator Macro',
            subcategory: 'Mining',
            description: 'Plays the Fossil Excavator at the Dwarven Base Camp for powder and fossils.',
            tooltip: 'Walks there on its own.',
            theme: '#c4682b',
            isMacro: true,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.noDelay = false;
        this.tickDelay = 5;
        this.autoWarpCamp = true;

        this._inExcavator = false;
        this._tickCooldown = 0;
        this._blacklistedSlots = new Map();
        this._warpCooldownTicks = 0;
        this._pfToken = null;
        this._travelInFlight = false;
        this._travelGen = 0;
        this._rotPending = false;
        this._rotAt = 0;
        this._openClickCooldown = 0;
        this._excavationsCompleted = 0;
        this._tilesClicked = 0;

        this.addToggle(
            'No Delay',
            (v) => (this.noDelay = !!v),
            'Ignores tick delay and clicks excavator tiles as fast as possible.',
            false
        );
        this.addSlider(
            'Tick Delay',
            1,
            10,
            5,
            (v) => (this.tickDelay = Math.max(1, Math.min(10, Math.floor(Number(v) || 5)))),
            'Base ticks between clicks inside the Fossil Excavator GUI.'
        );
        this.addToggle(
            'Auto Warp Camp',
            (v) => (this.autoWarpCamp = !!v),
            'Automatically runs /warp camp if you are outside Dwarven Mines.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('worldLoad', () => this._onWorldLoad());
    }

    _stopNav() {
        this._travelGen++;
        this._travelInFlight = false;
        this._rotPending = false;
        if (this._pfToken) {
            try {
                PathfinderService.release(this._pfToken);
            } catch (error) {}
            this._pfToken = null;
        }
        this.releaseRotation();
    }

    _updateBlacklistedSlots() {
        const toDelete = [];
        this._blacklistedSlots.forEach((ticks, slot) => {
            if (ticks <= 1) toDelete.push(slot);
            else this._blacklistedSlots.set(slot, ticks - 1);
        });
        for (let i = 0; i < toDelete.length; i++) {
            this._blacklistedSlots.delete(toDelete[i]);
        }
    }

    _blacklistSlot(slot, ticks) {
        this._blacklistedSlots.set(slot, ticks);
    }

    _consumeClickDelay() {
        if (this.noDelay) return true;
        if (this._tickCooldown > 0) {
            this._tickCooldown--;
            return false;
        }
        const jitter = this.tickDelay >= 3 ? Math.floor(Math.random() * 2) : 0;
        this._tickCooldown = this.tickDelay + jitter;
        return true;
    }

    _clickGuiSlot(container, slotIdx, button) {
        try {
            moveMinecraftCursorToSlot(slotIdx);
        } catch (error) {}
        try {
            container.click(slotIdx, false, button || 'LEFT');
            return true;
        } catch (error) {
            return false;
        }
    }

    _findStartExcavatorSlot(container) {
        const size = typeof container.getSize === 'function' ? Number(container.getSize() || 54) : 54;
        const limit = Math.min(size, 54);
        for (let i = 0; i < limit; i++) {
            const stack = container.getStackInSlot(i);
            if (!stack) continue;
            const name = getItemDisplayName(stack);
            if (name.toLowerCase().includes('start excavator')) {
                return { slot: i, stack };
            }
        }
        return null;
    }

    _handleAutoTravel() {
        const currentArea = String(WorldInfo.getArea() || '');
        if (currentArea && currentArea !== 'unknown' && currentArea !== 'Dwarven Mines') {
            if (!this.autoWarpCamp) return false;
            if (Client.isInGui()) closeCurrentContainer();
            this._stopNav();
            this._inExcavator = false;
            this.setState(STATE.TRAVELING);

            if (this._warpCooldownTicks > 0) {
                this._warpCooldownTicks--;
                return true;
            }
            this.message('&bWarping to Dwarven Base Camp (/warp camp)...');
            sendServerCommand('warp camp');
            this._warpCooldownTicks = 70;
            return true;
        }

        this._warpCooldownTicks = 0;

        const d = dist3(
            Number(Player.getX()),
            Number(Player.getY()),
            Number(Player.getZ()),
            EXCAVATOR_POS[0] + 0.5,
            EXCAVATOR_POS[1],
            EXCAVATOR_POS[2] + 0.5
        );
        if (d > 3.2) {
            if (Client.isInGui()) closeCurrentContainer();
            this._inExcavator = false;
            this.releaseRotation();
            this._rotPending = false;
            this.setState(STATE.TRAVELING);

            if (!this._travelInFlight) {
                this._stopNav();
                this._pfToken = PathfinderService.acquire(this.name, 46);
                if (!this._pfToken) return true;
                const gen = ++this._travelGen;
                const session = this.getSessionToken();
                this._travelInFlight = true;
                PathfinderService.findPath(
                    this._pfToken,
                    [{ x: EXCAVATOR_POS[0], y: EXCAVATOR_POS[1], z: EXCAVATOR_POS[2] }],
                    { arrivalRadius: 2.6, sprint: true }
                )
                    .then(() => {
                        if (gen !== this._travelGen || !this.isSessionValid(session)) return;
                        this._travelInFlight = false;
                        this._stopNav();
                        this.setState(STATE.OPENING);
                    })
                    .catch(() => {
                        if (gen !== this._travelGen || !this.isSessionValid(session)) return;
                        this._travelInFlight = false;
                        this._stopNav();
                    });
            }
            return true;
        }

        if (this._travelInFlight) {
            this._stopNav();
            this.setState(STATE.OPENING);
        }
        return false;
    }

    onEnable() {
        if (!isWorldReady()) {
            this.abort('world_not_ready');
            return;
        }
        this._inExcavator = false;
        this._tickCooldown = 0;
        this._blacklistedSlots.clear();
        this._warpCooldownTicks = 0;
        this._openClickCooldown = 0;
        this.requestUngrab();
        this.setState(STATE.OPENING);
        this.message('&aEnabled &7(Fossil Excavator)');
        v6Log('ExcavatorMacro', 'enabled noDelay=' + this.noDelay + ' tickDelay=' + this.tickDelay);
    }

    onDisable() {
        this._stopNav();
        this._inExcavator = false;
        this._blacklistedSlots.clear();
        this._warpCooldownTicks = 0;
        this.setState(STATE.WAITING);
        this.message('&cDisabled &7(' + this._excavationsCompleted + ' excavations)');
    }

    _onWorldLoad() {
        if (!this.enabled) return;
        this._stopNav();
        this._inExcavator = false;
        this._blacklistedSlots.clear();
        this._warpCooldownTicks = 25;
        this.setState(STATE.OPENING);
    }

    _onTick() {
        if (!isWorldReady()) return;
        this._updateBlacklistedSlots();

        if (this._handleAutoTravel()) return;

        const guiTitle = getContainerTitle();
        if (this._inExcavator && guiTitle !== 'Fossil Excavator') {
            this.message('&eExcavator closed — stopping.');
            this.toggle(false);
            return;
        }

        if (this.state === STATE.OPENING) {
            if (guiTitle === 'Fossil Excavator') {
                this.releaseRotation();
                this._rotPending = false;
                this._inExcavator = true;
                this.setState(STATE.SETUP);
                return;
            }
            if (this._openClickCooldown > 0) {
                this._openClickCooldown--;
                return;
            }
            if (isLookingAtEntity()) {
                this.releaseRotation();
                this._rotPending = false;
                Client.rightClick();
                this._openClickCooldown = 10;
                this.setState(STATE.SETUP);
                return;
            }
            if (!this._rotPending || Date.now() - this._rotAt > 1800) {
                const tok = this._leases.rotation || this.acquireRotation(46);
                if (!tok) return;
                this._rotAt = Date.now();
                const session = this.getSessionToken();
                // returns a boolean, not a promise
                this._rotPending = RotationController.lookAtVector(tok, EXCAVATOR_LOOK, {
                    precision: 2.2,
                    onComplete: () => {
                        if (!this.isSessionValid(session)) return;
                        this._rotPending = false;
                        Client.rightClick();
                        this._openClickCooldown = 10;
                        this.setState(STATE.SETUP);
                    },
                });
            }
            return;
        }

        if (this.state === STATE.SETUP) {
            if (guiTitle !== 'Fossil Excavator') {
                if (this._openClickCooldown > 0) {
                    this._openClickCooldown--;
                    return;
                }
                this.setState(STATE.OPENING);
                return;
            }
            this._inExcavator = true;
            const container = Player.getContainer();
            if (!container) return;

            const startBtn = this._findStartExcavatorSlot(container);
            if (!startBtn) return;

            // Check if out of Suspicious Scrap or Chisel before clicking
            const lore = getItemLore(startBtn.stack);
            if (Array.isArray(lore)) {
                for (let li = 0; li < lore.length; li++) {
                    const lower = String(lore[li] || '').toLowerCase();
                    if (lower.includes('requires a chisel') || lower.includes('need suspicious scrap') || lower.includes('no scrap')) {
                        this.message('&cOut of Suspicious Scrap or Chisel — stopping Excavator Macro.');
                        this.toggle(false);
                        return;
                    }
                }
            }

            if (!this._consumeClickDelay()) return;
            this._clickGuiSlot(container, startBtn.slot, 'MIDDLE');
            this._blacklistedSlots.clear();
            this.setState(STATE.EXCAVATING);
            return;
        }

        if (this.state === STATE.EXCAVATING) {
            if (guiTitle !== 'Fossil Excavator') return;
            const container = Player.getContainer();
            if (!container) return;

            const brownSlots = [];
            for (let i = 0; i < 54; i++) {
                if (this._blacklistedSlots.has(i)) continue;
                const slot = container.getStackInSlot(i);
                if (!slot) continue;
                const reg = getItemRegistryName(slot);
                if (!reg) continue;

                if (reg.includes('black_stained')) {
                    this._excavationsCompleted++;
                    this._blacklistedSlots.clear();
                    this.setState(STATE.SETUP);
                    return;
                }

                if (reg.includes('yellow_stained')) {
                    this._excavationsCompleted++;
                    closeCurrentContainer();
                    this._inExcavator = false;
                    this._blacklistedSlots.clear();
                    this._openClickCooldown = 8;
                    this.setState(STATE.OPENING);
                    return;
                }

                if (reg.includes('lime_stained')) {
                    if (!this._consumeClickDelay()) return;
                    if (this._clickGuiSlot(container, i, 'LEFT')) {
                        this._tilesClicked++;
                        this._blacklistSlot(i, 10);
                    }
                    return;
                }

                if (reg.includes('brown_stained')) {
                    brownSlots.push(i);
                }
            }

            if (brownSlots.length > 0) {
                if (!this._consumeClickDelay()) return;
                const pick = brownSlots[Math.floor(Math.random() * brownSlots.length)];
                if (this._clickGuiSlot(container, pick, 'LEFT')) {
                    this._tilesClicked++;
                    this._blacklistSlot(pick, 10);
                }
            }
        }
    }

    onNewSession() {
        this._excavationsCompleted = 0;
        this._tilesClicked = 0;
    }

    getHudMetrics(elapsedMs) {
        const hours = Math.max(1000, Number(elapsedMs) || 1000) / 3600000;
        const rate = elapsedMs >= 4000 ? Math.round(this._excavationsCompleted / hours) : 0;
        return [
            {
                label: 'Excavations',
                value: this._excavationsCompleted + (rate > 0 ? ' (' + rate + '/hr)' : ''),
            },
            {
                label: 'Tiles Dug',
                value: String(this._tilesClicked),
            },
        ];
    }
}

export const ExcavatorMacro = new ExcavatorMacroModule();
