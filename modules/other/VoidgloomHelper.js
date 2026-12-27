// V6 VoidgloomHelper: automated Soulcry katana ability & Power Orb/Flare deployable using HotbarController leases.

import { ArmorStandEntity, getItemDisplayName, isWorldReady, stripFormatting } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { HotbarController, MovementController } from '../../core/Navigation';

const DEPLOYABLE_KEYWORDS = ['Power Orb', 'Plasmaflux', 'Overflux', 'Mana Flux', 'Radiant', 'SOS Flare', 'Alert Flare', 'Warning Flare'];
const BLACKLISTED_HELD = ['ragnarock'];

class VoidgloomHelperModule extends ModuleBase {
    constructor() {
        super({
            name: 'Voidgloom Helper',
            subcategory: 'Combat',
            description: 'Uses Soulcry and places your orb or flare during Voidgloom bosses.',
            tooltip: 'Swaps to the katana and back.',
            theme: '#9333ea',
            isMacro: false,
            autoDisableOnWorldUnload: true,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.enableSoulcry = true;
        this.soulcryBossOnly = false;
        this.enableDeploy = true;
        this.soulcryIntervalMs = 4200;

        this._lastSoulcryMs = 0;
        this._bossActive = false;
        this._lastOwnStandMs = 0;
        this._pendingDeploy = false;
        this._busy = false;
        this._phase = 'IDLE';
        this._phaseTicks = 0;
        this._targetSlot = -1;
        this._feature = '';

        this.addToggle(
            'Auto Soulcry',
            (v) => {
                this.enableSoulcry = !!v;
            },
            'Periodically swaps to Katana and right-clicks Soulcry.',
            true
        );
        this.addToggle(
            'Boss Only Soulcry',
            (v) => {
                this.soulcryBossOnly = !!v;
            },
            'Only activates Soulcry while your own Voidgloom boss is spawned.',
            false
        );
        this.addToggle(
            'Auto Deployable',
            (v) => {
                this.enableDeploy = !!v;
            },
            'Automatically deploys Power Orb or Flare when your boss spawns.',
            true
        );
        this.addSlider(
            'Soulcry Interval (ms)',
            2000,
            8000,
            4200,
            (v) => {
                this.soulcryIntervalMs = Math.max(2000, Math.min(8000, Number(v) || 4200));
            },
            'Milliseconds between Soulcry katana activations.'
        );
        this.chatNotify = true;
        this.addToggle(
            'Notify Boss Detection',
            (v) => {
                this.chatNotify = !!v;
            },
            'Prints a chat notice when your Voidgloom boss is detected.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('step', () => this._detectBoss(), { delay: 1 });
    }

    onEnable() {
        this._resetAction();
        this._bossActive = false;
        this._pendingDeploy = false;
    }

    onDisable() {
        this._resetAction();
    }

    _resetAction() {
        this._busy = false;
        this._phase = 'IDLE';
        this._phaseTicks = 0;
        this._targetSlot = -1;
        this._feature = '';
        this.releaseHotbar(true);
    }

    _detectBoss() {
        if (!isWorldReady()) return;
        const stands = World.getAllEntitiesOfType(ArmorStandEntity);
        if (!stands) return;
        const selfName = String(Player.getName() || '').toLowerCase();
        if (!selfName) return;

        const isIndexed = typeof stands.length === 'number';
        const len = isIndexed ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;
        let detected = false;
        for (let i = 0; i < len; i++) {
            const stand = isIndexed ? stands[i] : stands.get(i);
            if (!stand) continue;
            const raw = stripFormatting(stand.getName?.() || '');
            if (!raw.includes('Spawned by')) continue;
            const parts = raw.split('by: ');
            if (parts[1] && parts[1].trim().toLowerCase() === selfName) {
                detected = true;
                break;
            }
        }

        const now = Date.now();
        if (detected) {
            this._lastOwnStandMs = now;
            if (!this._bossActive) {
                this._bossActive = true;
                if (this.enableDeploy) {
                    this._pendingDeploy = true;
                    if (this.chatNotify) this.message('Boss detected — queuing deployable.');
                }
            }
        } else if (this._bossActive && now - this._lastOwnStandMs > 5000) {
            this._bossActive = false;
        }
    }

    _findHotbarMatch(keywords) {
        const inv = Player.getInventory();
        if (!inv) return -1;
        for (let slot = 0; slot < 9; slot++) {
            const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
            if (!name) continue;
            for (let k = 0; k < keywords.length; k++) {
                if (name.includes(keywords[k].toLowerCase())) return slot;
            }
        }
        return -1;
    }

    _isHoldingBlacklisted() {
        const held = getItemDisplayName(Player.getHeldItem()).toLowerCase();
        for (let i = 0; i < BLACKLISTED_HELD.length; i++) {
            if (held.includes(BLACKLISTED_HELD[i])) return true;
        }
        return false;
    }

    _beginSwap(feature, slot) {
        const token = this.acquireHotbar(30, () => this._resetAction());
        if (!token) return;
        if (!HotbarController.selectSlot(token, slot)) {
            this._resetAction();
            return;
        }
        this._busy = true;
        this._feature = feature;
        this._targetSlot = slot;
        this._phase = 'USE';
        this._phaseTicks = 1;
    }

    _onTick() {
        if (!isWorldReady() || Client.isInGui()) return;

        if (this._busy) {
            if (this._phaseTicks > 0) {
                this._phaseTicks--;
                return;
            }
            if (this._phase === 'USE') {
                MovementController.rightClick();
                if (this._feature === 'soulcry') this._lastSoulcryMs = Date.now();
                if (this._feature === 'deploy') this._pendingDeploy = false;
                this._phase = 'RETURN';
                this._phaseTicks = 1;
                return;
            }
            this._resetAction();
            return;
        }

        if (this._isHoldingBlacklisted()) return;

        if (this.enableDeploy && this._pendingDeploy) {
            const deploySlot = this._findHotbarMatch(DEPLOYABLE_KEYWORDS);
            if (deploySlot >= 0) {
                this._beginSwap('deploy', deploySlot);
            } else {
                this._pendingDeploy = false;
            }
            return;
        }

        if (this.enableSoulcry && (!this.soulcryBossOnly || this._bossActive)) {
            if (Date.now() - this._lastSoulcryMs >= this.soulcryIntervalMs) {
                const katanaSlot = this._findHotbarMatch(['Katana']);
                if (katanaSlot >= 0) this._beginSwap('soulcry', katanaSlot);
            }
        }
    }
}

export const VoidgloomHelper = new VoidgloomHelperModule();
