// V6 AutoRefuel: autonomous Hypixel SkyBlock Drill Refueler via Abiphone (Jotraeline Greatforge)
// or Dwarven Mines Drill Mechanic NPC, with automatic empty-drill & low-fuel detection and macro pause/resume.

import {
    closeCurrentContainer,
    getItemDisplayName,
    getItemLore,
    isWorldReady,
    sendServerCommand
} from '../../core/Compat';
import { getContainerSnapshot } from '../../core/GuiSession';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController, RotationController } from '../../core/Navigation';
import { PathfinderService } from '../../navigation/PathfinderService';
import { BazaarSession } from '../../services/BazaarSession';
import { showNotification } from '../../services/NotificationManager';
import { WorldInfo } from '../../services/WorldInfo';

const DRILL_MECHANIC_POS = [-7, 144, -19];
const FUEL_ITEM_NAMES = ['volta', 'oil barrel', 'biofuel', 'sunflower oil', 'goblin egg'];
const BUYABLE_FUELS = ['Volta', 'Oil Barrel', 'Biofuel', 'Goblin Egg'];
const REFUEL_METHODS = ['Auto (Abiphone -> NPC)', 'Abiphone Only', 'NPC Only'];

const STATE = {
    IDLE: 'IDLE',
    BUYING_FUEL: 'BUYING_FUEL',
    OPEN_ABIPHONE: 'OPEN_ABIPHONE',
    WAIT_ABIPHONE: 'WAIT_ABIPHONE',
    WAIT_FORGE_WARP: 'WAIT_FORGE_WARP',
    WALK_TO_NPC: 'WALK_TO_NPC',
    INTERACT_NPC: 'INTERACT_NPC',
    WAIT_ANVIL: 'WAIT_ANVIL',
    INSERT_DRILL: 'INSERT_DRILL',
    INSERT_FUEL: 'INSERT_FUEL',
    CONFIRM_REFUEL: 'CONFIRM_REFUEL',
    TAKE_DRILL: 'TAKE_DRILL',
    CLOSE_AND_RESUME: 'CLOSE_AND_RESUME',
};

function findHotbarItemSlot(predicate) {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
    for (let slot = 0; slot < 9; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack) continue;
        const name = getItemDisplayName(stack).toLowerCase();
        if (name && predicate(name, stack)) return slot;
    }
    return -1;
}

function hasFuelInInventory() {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return false;
    for (let slot = 0; slot < 36; slot++) {
        const stack = inv.getStackInSlot(slot);
        if (!stack) continue;
        const name = getItemDisplayName(stack).toLowerCase();
        for (let i = 0; i < FUEL_ITEM_NAMES.length; i++) {
            if (name.includes(FUEL_ITEM_NAMES[i])) return true;
        }
    }
    return false;
}

function parseShorthandNum(raw) {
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
    }
    const val = Number(body);
    return Number.isFinite(val) ? val * mult : NaN;
}

export function readDrillFuel(stack) {
    if (!stack) return null;
    const name = getItemDisplayName(stack).toLowerCase();
    if (!name.includes('drill')) return null;
    const lore = getItemLore(stack);
    for (let i = 0; i < lore.length; i++) {
        const line = String(lore[i] || '');
        const match = line.match(/Fuel:\s*([\d,.]+[km]?)\s*\/\s*([\d,.]+[km]?)/i);
        if (match) {
            const current = parseShorthandNum(match[1]);
            const max = parseShorthandNum(match[2]);
            if (Number.isFinite(current) && Number.isFinite(max) && max > 0) {
                return { current, max };
            }
        }
    }
    return null;
}

function clickContainerSlot(slot, shift, button) {
    const container = Player.getContainer();
    if (!container || slot < 0) return false;
    try {
        container.click(slot, !!shift, button || 'LEFT');
        return true;
    } catch (error) {
        return false;
    }
}

class AutoRefuelModule extends ModuleBase {
    constructor() {
        super({
            name: 'Auto Drill Refuel',
            subcategory: 'Mining',
            description: 'Refuels your drill when it runs empty, by phone or at the drill mechanic.',
            tooltip: 'Pauses the macro, refuels and carries on.',
            theme: '#f59e0b',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.method = REFUEL_METHODS[0];
        this.autoOnEmpty = true;
        this.minFuelThreshold = 500;
        this.autoBuyFuel = true;
        this.fuelToBuy = BUYABLE_FUELS[0];
        this.fuelBuyAmount = 2;
        this.maxFuelSpend = 500000;
        this.bzClickDelayTicks = 12;
        this.warpForgeForNpc = true;
        this.clickDelayTicks = 6;
        this.pauseResumeMacros = true;

        this._refuelState = STATE.IDLE;
        this._waitTicks = 0;
        this._stateStartedAt = 0;
        this._lastTriggerAt = 0;
        this._pausedMacro = null;
        this._pfToken = null;
        this._pathing = false;
        this._npcRotPending = false;
        this._abiphoneSlot = -1;
        this._buyRunToken = 0;
        this._checkTick = 0;

        this.addDropdown(
            'Refuel Method',
            REFUEL_METHODS,
            0,
            (_i, label) => {
                this.method = String(label || REFUEL_METHODS[0]);
            },
            'Prefers Abiphone (Jotraeline Greatforge) in hotbar, or walks to the Forge Drill Mechanic.'
        );
        this.addToggle(
            'Auto Refuel On Empty',
            (v) => {
                this.autoOnEmpty = !!v;
            },
            'Automatically refuels when SkyBlock reports your drill is out of fuel.',
            true
        );
        this.addSlider(
            'Min Fuel Threshold',
            0,
            5000,
            500,
            (v) => {
                this.minFuelThreshold = Math.max(0, Math.min(5000, Math.floor(Number(v) || 0)));
            },
            'Proactively refuels when your drill lore fuel drops to or below this amount (0 = empty chat only).'
        );
        this.addToggle(
            'Auto Buy Fuel From BZ',
            (v) => {
                this.autoBuyFuel = !!v;
            },
            'Automatically instant-buys drill fuel from Bazaar (/bz) if none is in your inventory.',
            true
        );
        this.addDropdown(
            'Fuel Type To Buy',
            BUYABLE_FUELS,
            0,
            (_i, label) => {
                this.fuelToBuy = String(label || BUYABLE_FUELS[0]);
            },
            'Which drill fuel item to instant-buy from Bazaar when out of fuel.'
        );
        this.addSlider(
            'Fuel Buy Amount',
            1,
            16,
            2,
            (v) => {
                this.fuelBuyAmount = Math.max(1, Math.min(16, Math.floor(Number(v) || 2)));
            },
            'How many fuel units to instant-buy from Bazaar per restock.'
        );
        this.addSlider(
            'Max Fuel Spend (coins)',
            50000,
            2000000,
            500000,
            (v) => {
                this.maxFuelSpend = Math.max(50000, Math.min(2000000, Math.floor(Number(v) || 500000)));
            },
            'Safety coin cap per Bazaar fuel purchase.'
        );
        this.addSlider(
            'BZ Click Delay (ticks)',
            4,
            25,
            12,
            (v) => {
                this.bzClickDelayTicks = Math.max(4, Math.min(25, Math.floor(Number(v) || 12)));
            },
            'Ticks to pause between each Bazaar GUI click and sign submission when buying fuel (12 ticks ≈ 600ms).'
        );
        this.addToggle(
            'Warp Forge For NPC',
            (v) => {
                this.warpForgeForNpc = !!v;
            },
            'Runs /warp forge before walking to Jotraeline Greatforge when far away in Dwarven Mines.',
            true
        );
        this.addSlider(
            'Click Delay (ticks)',
            2,
            12,
            6,
            (v) => {
                this.clickDelayTicks = Math.max(2, Math.min(12, Math.floor(Number(v) || 6)));
            },
            'Ticks to wait between GUI clicks inside Abiphone and Drill Anvil.'
        );
        this.addToggle(
            'Pause & Resume Macros',
            (v) => {
                this.pauseResumeMacros = !!v;
            },
            'Temporarily pauses active mining macros while refueling and resumes them automatically afterward.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('worldUnload', () => {
            if (this._refuelState !== STATE.IDLE && this._refuelState !== STATE.WAIT_FORGE_WARP) {
                this._finish(false, 'World unloaded during refuel.');
            }
        });
        this.skyblockEvent('emptydrill', () => {
            if (!this.enabled || !this.autoOnEmpty) return;
            this.triggerRefuel('Drill fuel empty');
        });
    }

    onEnable() {
        this._resetRuntime();
        this.setState('READY');
        this.message('&aAuto Drill Refuel armed (&f' + this.method + '&a)');
    }

    onDisable() {
        if (this._refuelState !== STATE.IDLE) {
            this._cleanupControls();
            this._resetRuntime();
        }
        this.message('&cAuto Drill Refuel disabled');
    }

    isRefueling() {
        return this._refuelState !== STATE.IDLE;
    }

    _resetRuntime() {
        this._refuelState = STATE.IDLE;
        this._waitTicks = 0;
        this._stateStartedAt = 0;
        this._pausedMacro = null;
        this._pathing = false;
        this._npcRotPending = false;
        this._abiphoneSlot = -1;
        this._checkTick = 0;
    }

    _setRefuelState(next, waitTicks) {
        this._refuelState = next;
        this._waitTicks = Math.max(0, Math.floor(waitTicks || 0));
        this._stateStartedAt = Date.now();
        this.setState(next);
    }

    _cleanupControls() {
        this._buyRunToken++;
        if (this._refuelState === STATE.BUYING_FUEL && BazaarSession.isActive()) {
            BazaarSession.cancel();
        }
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        this._pathing = false;
        this._npcRotPending = false;
        this.releaseHotbar(true);
        this.releaseMovement();
        this.releaseRotation();
    }

    _beginRefuelMethod() {
        const allowAbiphone = this.method !== 'NPC Only';
        const abiphoneSlot = allowAbiphone ? findHotbarItemSlot((name) => name.includes('abiphone')) : -1;

        if (abiphoneSlot >= 0) {
            this._abiphoneSlot = abiphoneSlot;
            const hbTok = this._leases.hotbar || this.acquireHotbar(72);
            if (hbTok) {
                HotbarController.selectSlot(hbTok, abiphoneSlot);
            }
            this._setRefuelState(STATE.OPEN_ABIPHONE, this.clickDelayTicks);
            return;
        }

        // NPC fallback in Dwarven Mines
        const dist = Math.hypot(
            Number(Player.getX()) - DRILL_MECHANIC_POS[0],
            Number(Player.getY()) - DRILL_MECHANIC_POS[1],
            Number(Player.getZ()) - DRILL_MECHANIC_POS[2]
        );
        if (this.warpForgeForNpc && dist > 60) {
            this.message('&eWarping to /warp forge to reach Jotraeline Greatforge...');
            sendServerCommand('warp forge');
            this._setRefuelState(STATE.WAIT_FORGE_WARP, 38);
            return;
        }

        this._setRefuelState(STATE.WALK_TO_NPC, 2);
    }

    triggerRefuel(reason) {
        if (!isWorldReady()) return false;
        if (!this.enabled) this.toggle(true);
        if (this._refuelState !== STATE.IDLE) return false;
        const now = Date.now();
        if (now - this._lastTriggerAt < 4000) return false;

        const drillSlot = findHotbarItemSlot((name) => name.includes('drill'));
        if (drillSlot < 0) {
            this.message('&cNo drill found in hotbar to refuel.');
            return false;
        }

        const hasFuel = hasFuelInInventory();
        if (!hasFuel && !this.autoBuyFuel) {
            this.message('&cNo drill fuel found in inventory (Volta / Oil Barrel / Biofuel / Goblin Egg).');
            showNotification('Auto Refuel', 'No drill fuel found in inventory!', 'WARNING', 4500);
            this._lastTriggerAt = now;
            return false;
        }

        const allowAbiphone = this.method !== 'NPC Only';
        const allowNpc = this.method !== 'Abiphone Only';
        const abiphoneSlot = allowAbiphone ? findHotbarItemSlot((name) => name.includes('abiphone')) : -1;

        if (abiphoneSlot < 0 && !allowNpc) {
            this.message('&cAbiphone not found in hotbar and NPC fallback is disabled.');
            this._lastTriggerAt = now;
            return false;
        }
        if (abiphoneSlot < 0 && WorldInfo.getArea() !== 'Dwarven Mines') {
            this.message('&cAbiphone not in hotbar — must be in Dwarven Mines to walk to Jotraeline.');
            this._lastTriggerAt = now;
            return false;
        }

        this._lastTriggerAt = now;

        // Pause any running top-level macro cleanly so it doesn't fight our GUI/movement leases
        this._pausedMacro = null;
        if (this.pauseResumeMacros) {
            const top = MacroCoordinator.getTopLevelMacro();
            if (top && top !== this && top.enabled) {
                this._pausedMacro = top;
                top.toggle(false);
            }
        }

        this.message('&eRefueling drill' + (reason ? ' (' + reason + ')' : '') + '...');
        if (Client.isInGui()) closeCurrentContainer();

        if (!hasFuel) {
            const buyTok = ++this._buyRunToken;
            const fuelName = this.fuelToBuy || 'Volta';
            const buyAmt = Math.max(1, Math.floor(this.fuelBuyAmount || 2));
            this.message('&eNo fuel in inventory — buying &f' + buyAmt + 'x ' + fuelName + ' &efrom Bazaar...');
            this._setRefuelState(STATE.BUYING_FUEL, 0);

            BazaarSession.buyInstant(fuelName, buyAmt, this.maxFuelSpend || 500000, {
                ownerId: this.name,
                priority: 72,
                stepDelayTicks: this.bzClickDelayTicks || 12,
            })
                .then(() => {
                    if (this._buyRunToken !== buyTok || this._refuelState !== STATE.BUYING_FUEL) return;
                    this.scheduleTicks(6, () => {
                        if (this._buyRunToken !== buyTok || this._refuelState !== STATE.BUYING_FUEL) return;
                        if (!hasFuelInInventory()) {
                            this._finish(false, 'Bought ' + fuelName + ' but none found in inventory.');
                            return;
                        }
                        this.message('&aBought ' + buyAmt + 'x ' + fuelName + ' — opening Drill Anvil...');
                        this._beginRefuelMethod();
                    });
                })
                .catch((err) => {
                    if (this._buyRunToken !== buyTok || this._refuelState !== STATE.BUYING_FUEL) return;
                    this._finish(false, 'Bazaar buy failed (' + fuelName + '): ' + (err && err.message ? err.message : String(err)));
                });
            return true;
        }

        this._beginRefuelMethod();
        return true;
    }

    _finish(success, detail) {
        if (Client.isInGui()) closeCurrentContainer();
        this._cleanupControls();

        const resumeMacro = this._pausedMacro;
        this._resetRuntime();
        this.setState(this.enabled ? 'READY' : 'IDLE');

        if (success) {
            this.message('&aDrill refueled successfully!');
            showNotification('Auto Refuel', 'Drill refueled successfully!', 'SUCCESS', 3500);
        } else {
            this.message('&cDrill refuel failed: &7' + (detail || 'unknown error'));
            showNotification('Auto Refuel Failed', detail || 'Refuel aborted.', 'ERROR', 4500);
        }

        if (resumeMacro && !resumeMacro.enabled) {
            this.scheduleTicks(12, () => {
                if (!isWorldReady() || resumeMacro.enabled) return;
                resumeMacro.toggle(true);
            });
        }
    }

    _checkProactiveLowFuel() {
        if (!this.enabled || this.minFuelThreshold <= 0 || Client.isInGui()) return;
        const inv = Player.getInventory();
        if (!inv || typeof inv.getStackInSlot !== 'function') return;
        const heldIdx = Player.getHeldItemIndex();
        const heldStack = heldIdx >= 0 && heldIdx < 9 ? inv.getStackInSlot(heldIdx) : null;
        const fuel = readDrillFuel(heldStack);
        if (fuel && fuel.current <= this.minFuelThreshold) {
            this.triggerRefuel('Low fuel: ' + Math.round(fuel.current) + '/' + Math.round(fuel.max));
        }
    }

    _onTick() {
        if (!isWorldReady()) return;

        if (this._refuelState === STATE.IDLE) {
            this._checkTick++;
            if (this._checkTick % 40 === 0) {
                this._checkProactiveLowFuel();
            }
            return;
        }

        if (this._waitTicks > 0) {
            this._waitTicks--;
            return;
        }

        const elapsed = Date.now() - this._stateStartedAt;

        switch (this._refuelState) {
            case STATE.BUYING_FUEL: {
                if (elapsed > 25000) {
                    this._finish(false, 'Bazaar fuel purchase timed out.');
                }
                break;
            }

            case STATE.OPEN_ABIPHONE: {
                const movTok = this._leases.movement || this.acquireMovement(72);
                const hbTok = this._leases.hotbar || this.acquireHotbar(72);
                if (hbTok && this._abiphoneSlot >= 0 && Player.getHeldItemIndex() !== this._abiphoneSlot) {
                    HotbarController.selectSlot(hbTok, this._abiphoneSlot);
                    this._waitTicks = 3;
                    return;
                }
                if (movTok) MovementController.rightClick(movTok);
                else Client.rightClick();
                this._setRefuelState(STATE.WAIT_ABIPHONE, 4);
                break;
            }

            case STATE.WAIT_ABIPHONE: {
                const snap = getContainerSnapshot();
                if (snap && snap.title.toLowerCase().includes('abiphone')) {
                    let contactSlot = -1;
                    for (let i = 0; i < snap.containerSlotCount; i++) {
                        const stack = snap.items[i];
                        if (!stack) continue;
                        if (getItemDisplayName(stack).toLowerCase().includes('jotraeline')) {
                            contactSlot = i;
                            break;
                        }
                    }
                    if (contactSlot >= 0) {
                        clickContainerSlot(contactSlot, false, 'LEFT');
                        this._setRefuelState(STATE.WAIT_ANVIL, this.clickDelayTicks);
                        return;
                    }
                    if (elapsed > 2500) {
                        this._finish(false, 'Jotraeline Greatforge contact not found in Abiphone.');
                    }
                    return;
                }
                if (elapsed > 4500) {
                    this._finish(false, 'Abiphone menu timed out.');
                }
                break;
            }

            case STATE.WAIT_FORGE_WARP: {
                this._setRefuelState(STATE.WALK_TO_NPC, 4);
                break;
            }

            case STATE.WALK_TO_NPC: {
                const dist = Math.hypot(
                    Number(Player.getX()) - DRILL_MECHANIC_POS[0],
                    Number(Player.getY()) - DRILL_MECHANIC_POS[1],
                    Number(Player.getZ()) - DRILL_MECHANIC_POS[2]
                );
                if (dist <= 3.5) {
                    if (this._pfToken) {
                        PathfinderService.release(this._pfToken);
                        this._pfToken = null;
                    }
                    this._pathing = false;
                    this._setRefuelState(STATE.INTERACT_NPC, 2);
                    return;
                }
                if (!this._pathing) {
                    if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 72);
                    if (!this._pfToken) {
                        this._finish(false, 'Could not acquire Pathfinder lease.');
                        return;
                    }
                    const runId = (this._pathRunId = (this._pathRunId || 0) + 1);
                    this._pathing = true;
                    PathfinderService.findPath(this._pfToken, [DRILL_MECHANIC_POS], { arrivalRadius: 2.8 })
                        .then((res) => {
                            if (runId !== this._pathRunId) return;
                            this._pathing = false;
                            if (this._refuelState !== STATE.WALK_TO_NPC) return;
                            if (res && res.success) {
                                this._setRefuelState(STATE.INTERACT_NPC, 2);
                            } else {
                                this._finish(false, 'Failed to path to Jotraeline Greatforge.');
                            }
                        })
                        .catch(() => {
                            if (runId !== this._pathRunId) return;
                            this._pathing = false;
                            if (this._refuelState === STATE.WALK_TO_NPC) {
                                this._finish(false, 'Pathfinder error walking to Jotraeline.');
                            }
                        });
                }
                break;
            }

            case STATE.INTERACT_NPC: {
                if (this._npcRotPending) {
                    if (elapsed > 4000) this._finish(false, 'Rotation to Jotraeline timed out.');
                    return;
                }
                const rotTok = this._leases.rotation || this.acquireRotation(72);
                const movTok = this._leases.movement || this.acquireMovement(72);
                if (!rotTok) {
                    this._finish(false, 'Could not acquire Rotation lease.');
                    return;
                }
                this._npcRotPending = true;
                RotationController.lookAtVector(
                    rotTok,
                    {
                        x: DRILL_MECHANIC_POS[0] + 0.5,
                        y: DRILL_MECHANIC_POS[1] + 2.2,
                        z: DRILL_MECHANIC_POS[2] + 0.5,
                    },
                    {
                        speed: 520,
                        smooth: true,
                        onComplete: () => {
                            this._npcRotPending = false;
                            if (this._refuelState !== STATE.INTERACT_NPC) return;
                            if (movTok) MovementController.rightClick(movTok);
                            else Client.rightClick();
                            this._setRefuelState(STATE.WAIT_ANVIL, this.clickDelayTicks);
                        },
                    }
                );
                break;
            }

            case STATE.WAIT_ANVIL: {
                const snap = getContainerSnapshot();
                if (snap && snap.title.toLowerCase().includes('drill anvil')) {
                    this._setRefuelState(STATE.INSERT_DRILL, this.clickDelayTicks + 4);
                    return;
                }
                if (elapsed > 9000) {
                    this._finish(false, 'Drill Anvil GUI never opened.');
                }
                break;
            }

            case STATE.INSERT_DRILL: {
                const snap = getContainerSnapshot();
                if (!snap || !snap.title.toLowerCase().includes('drill anvil')) {
                    this._finish(false, 'Drill Anvil closed unexpectedly.');
                    return;
                }
                let drillContainerSlot = -1;
                // Prefer hotbar drill (last 9 slots), then main inventory
                const hotbarStart = Math.max(snap.containerSlotCount, snap.size - 9);
                for (let i = hotbarStart; i < snap.size; i++) {
                    const stack = snap.items[i];
                    if (stack && getItemDisplayName(stack).toLowerCase().includes('drill')) {
                        drillContainerSlot = i;
                        break;
                    }
                }
                if (drillContainerSlot < 0) {
                    for (let i = snap.containerSlotCount; i < hotbarStart; i++) {
                        const stack = snap.items[i];
                        if (stack && getItemDisplayName(stack).toLowerCase().includes('drill')) {
                            drillContainerSlot = i;
                            break;
                        }
                    }
                }
                if (drillContainerSlot < 0) {
                    this._finish(false, 'Drill not found in inventory inside Drill Anvil.');
                    return;
                }
                clickContainerSlot(drillContainerSlot, true, 'LEFT');
                this._setRefuelState(STATE.INSERT_FUEL, this.clickDelayTicks + 2);
                break;
            }

            case STATE.INSERT_FUEL: {
                const snap = getContainerSnapshot();
                if (!snap || !snap.title.toLowerCase().includes('drill anvil')) {
                    this._finish(false, 'Drill Anvil closed before inserting fuel.');
                    return;
                }
                let fuelSlot = -1;
                for (let i = snap.containerSlotCount; i < snap.size; i++) {
                    const stack = snap.items[i];
                    if (!stack) continue;
                    const name = getItemDisplayName(stack).toLowerCase();
                    for (let f = 0; f < FUEL_ITEM_NAMES.length; f++) {
                        if (name.includes(FUEL_ITEM_NAMES[f])) {
                            fuelSlot = i;
                            break;
                        }
                    }
                    if (fuelSlot >= 0) break;
                }
                if (fuelSlot < 0) {
                    this._finish(false, 'No drill fuel found in inventory.');
                    return;
                }
                clickContainerSlot(fuelSlot, true, 'LEFT');
                this._setRefuelState(STATE.CONFIRM_REFUEL, this.clickDelayTicks + 2);
                break;
            }

            case STATE.CONFIRM_REFUEL: {
                const snap = getContainerSnapshot();
                if (!snap || !snap.title.toLowerCase().includes('drill anvil')) {
                    this._finish(false, 'Drill Anvil closed before confirming refuel.');
                    return;
                }
                clickContainerSlot(22, false, 'LEFT');
                this._setRefuelState(STATE.TAKE_DRILL, this.clickDelayTicks + 3);
                break;
            }

            case STATE.TAKE_DRILL: {
                const snap = getContainerSnapshot();
                if (!snap || !snap.title.toLowerCase().includes('drill anvil')) {
                    this._finish(true);
                    return;
                }
                clickContainerSlot(13, true, 'LEFT');
                this._setRefuelState(STATE.CLOSE_AND_RESUME, this.clickDelayTicks + 2);
                break;
            }

            case STATE.CLOSE_AND_RESUME: {
                this._finish(true);
                break;
            }
        }
    }
}

export const AutoRefuel = new AutoRefuelModule();
