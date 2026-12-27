// V6 CryptMacro: CombatBotBase derivative tuned for Hub Crypt Ghouls & Golden Ghouls,
// patrolling the underground Coal Mine / Graveyard Crypt chambers while staying underground.

import { isWorldReady, stripFormatting } from '../../core/Compat';
import { HotbarController } from '../../core/Navigation';
import { showNotification } from '../../services/NotificationManager';
import { CombatBotBase } from './CombatBot';

export const CRYPT_PATROL_ZONES = [
    { x: -158, y: 53, z: -98 },
    { x: -142, y: 48, z: -104 },
    { x: -126, y: 44, z: -98 },
    { x: -112, y: 42, z: -92 },
    { x: -98, y: 41, z: -103 },
    { x: -79, y: 47, z: -98 },
    { x: -68, y: 50, z: -116 },
    { x: -115, y: 42, z: -118 },
    { x: -138, y: 44, z: -122 },
    { x: -162, y: 43, z: -116 },
];

export function isInsideCrypts(x, y, z) {
    return y <= 66;
}

class CryptMacroModule extends CombatBotBase {
    constructor() {
        super({
            name: 'Crypt Macro',
            subcategory: 'Combat',
            description: 'Hunts Crypt Ghouls and Golden Ghouls in the Hub crypts.',
            tooltip: 'Goes through all 8 chambers and takes Golden Ghouls first.',
            theme: '#22c55e',
            defaultFilter: 'Crypt Ghoul, Golden Ghoul',
            priorityKeywords: ['golden ghoul'],
            patrolZones: CRYPT_PATROL_ZONES,
            showFilterSetting: false,
            defaultAttackMode: 'Melee',
            defaultAttackRange: 4.0,
            defaultSearchRadius: 56,
        });

        this.stayUnderground = true;
        this.weaponSlot = 0;
        this.includeGoldenGhoul = true;
        this.notifyGoldenGhoul = false;
        this._lastGoldenNotifyMs = 0;

        this.addToggle(
            'Stay Underground In Crypts',
            (v) => {
                this.stayUnderground = !!v;
                this._applyCryptBoundary();
            },
            'Prevents chasing surface Graveyard zombies above Y=65.',
            true
        );
        this.addToggle(
            'Prioritize Golden Ghoul',
            (v) => {
                this.includeGoldenGhoul = !!v;
                this.targetFilter = this.includeGoldenGhoul ? 'Crypt Ghoul, Golden Ghoul' : 'Crypt Ghoul';
            },
            'Targets and prioritizes Golden Ghouls when spotted.',
            true
        );
        this.addSlider(
            'Weapon Hotbar Slot',
            0,
            8,
            0,
            (v) => {
                this.weaponSlot = Math.max(0, Math.min(8, Math.floor(Number(v) || 0)));
            },
            'Hotbar slot (1-8) to auto-equip while hunting (0 = keep current slot).'
        );
        this.addToggle(
            'Notify Golden Ghoul',
            (v) => {
                this.notifyGoldenGhoul = !!v;
            },
            'Shows a toast notification when locking onto a Golden Ghoul.',
            false
        );

        this.on('tick', () => this._onCryptTick());
    }

    _applyCryptBoundary() {
        this.setRuntimeBoundaryCheck(this.stayUnderground ? isInsideCrypts : null);
    }

    onEnable() {
        this.targetFilter = this.includeGoldenGhoul ? 'Crypt Ghoul, Golden Ghoul' : 'Crypt Ghoul';
        this._applyCryptBoundary();
        super.onEnable();
    }

    _onCryptTick() {
        if (!isWorldReady() || Client.isInGui()) return;

        // Auto-equip configured weapon slot when not actively pathing with AOTE
        if (this.weaponSlot >= 1 && this.weaponSlot <= 8 && !this._pathing) {
            const desired = this.weaponSlot - 1;
            if (Player.getHeldItemIndex() !== desired) {
                const tok = this._leases.hotbar || this.acquireHotbar(36);
                if (tok) HotbarController.selectSlot(tok, desired);
            }
        }

        if (this.notifyGoldenGhoul && this._target && Date.now() - this._lastGoldenNotifyMs > 8000) {
            const rawName = typeof this._target.getName === 'function' ? this._target.getName() : '';
            const name = stripFormatting(rawName || '').toLowerCase();
            if (name.includes('golden ghoul')) {
                this._lastGoldenNotifyMs = Date.now();
                showNotification('Golden Ghoul', 'Targeting Golden Ghoul in Crypts.', 'INFO', 2500);
            }
        }
    }
}

export const CryptMacro = new CryptMacroModule();
