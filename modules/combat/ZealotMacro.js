// V6 ZealotMacro: CombatBotBase derivative tuned for Dragon's Nest Zealots & Special Zealots,
// automatically patrolling the 6 Dragon's Nest spawn zones whenever no Zealots are found in range.

import { stripFormatting } from '../../core/Compat';
import { showNotification } from '../../services/NotificationManager';
import { CombatBotBase } from './CombatBot';

const ZEALOT_PATROL_ZONES = [
    { x: -637, y: 5, z: -272 },
    { x: -622, y: 5, z: -318 },
    { x: -702, y: 5, z: -320 },
    { x: -715, y: 5, z: -289 },
    { x: -672, y: 5, z: -228 },
    { x: -644, y: 5, z: -224 },
];

class ZealotMacroModule extends CombatBotBase {
    constructor() {
        super({
            name: 'Zealot Macro',
            subcategory: 'Combat',
            description: 'Hunts Zealots in the Dragon\'s Nest and walks through all 6 spawn areas when none are in sight.',
            tooltip: 'Takes Special Zealots first. Works with melee and with right-click weapons.',
            theme: '#a855f7',
            defaultFilter: 'Zealot, Special Zealot, Zealot Bruiser',
            priorityKeywords: ['special zealot'],
            patrolZones: ZEALOT_PATROL_ZONES,
            showFilterSetting: false,
            defaultAttackMode: 'Right-Click Ability',
            defaultAttackRange: 28,
            defaultSearchRadius: 96,
        });

        this.notifySpecial = true;
        this.addToggle(
            'Notify Special Zealot',
            (v) => {
                this.notifySpecial = !!v;
            },
            'Shows an alert toast and immediately prioritizes spawned Special Zealots.',
            true
        );

        this.on('chat', (event) => {
            const msgObj = event && event.message ? event.message : null;
            const rawText = msgObj && typeof msgObj.getUnformattedText === 'function' ? msgObj.getUnformattedText() : '';
            const msg = stripFormatting(rawText || '');
            if (msg.includes('A special Zealot has spawned nearby')) {
                if (this.notifySpecial) {
                    showNotification('Special Zealot!', 'Special Zealot spawned — prioritizing target.', 'WARNING', 4500);
                }
                this.forceRescan();
            }
        });
    }
}

export const ZealotMacro = new ZealotMacroModule();
