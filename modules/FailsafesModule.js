// V6 Failsafes configuration module: exposes FailsafeManager & AlertUtils settings in /v6.

import { BaseProfile } from '../config/BaseProfile';
import { ModuleBase } from '../core/Lifecycle';
import { FailsafeManager } from '../failsafes/FailsafeManager';
import { AlertUtils } from '../services/AlertUtils';

class FailsafesSettingsModule extends ModuleBase {
    constructor() {
        super({
            name: 'Failsafes',
            subcategory: 'Utilities',
            description: 'Notices when something looks wrong, such as a teleport or a turn you did not make, and stops the macro.',
            tooltip: 'Choose what to watch for, how sensitive it is and how it reacts.',
            theme: '#ef4444',
            showEnabledToggle: false,
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.addToggle(
            'Master Failsafes',
            (v) => FailsafeManager.configure({ masterEnabled: !!v }),
            'Master switch for all macro failsafe detectors.',
            true
        );
        this.addToggle(
            'Teleport Failsafe',
            (v) => FailsafeManager.configure({ teleport: !!v }),
            'Triggers on unexpected server teleport packets.',
            true
        );
        this.addToggle(
            'Rotation Failsafe',
            (v) => FailsafeManager.configure({ rotation: !!v }),
            'Triggers on forced server rotation packets.',
            true
        );
        this.addToggle(
            'Velocity Failsafe',
            (v) => FailsafeManager.configure({ velocity: !!v }),
            'Triggers on unexpected knockback / velocity spikes.',
            true
        );
        this.addToggle(
            'Slot Change Failsafe',
            (v) => FailsafeManager.configure({ slotChange: !!v }),
            'Triggers when the server forcibly changes your selected hotbar slot.',
            true
        );
        this.addToggle(
            'Chat Mention Failsafe',
            (v) => FailsafeManager.configure({ chatMention: !!v }),
            'Triggers when your username or alert keywords appear in chat.',
            true
        );
        this.addToggle(
            'Player Grief Failsafe',
            (v) => FailsafeManager.configure({ playerGrief: !!v }),
            'Triggers when another player stands close for a sustained period.',
            false
        );
        this.addSlider(
            'Reaction Delay (ms)',
            100,
            2500,
            600,
            (v) => FailsafeManager.configure({ reactionDelayMs: Number(v) }),
            'Delay before firing the failsafe stop reaction after threshold is reached.'
        );
        this.addSlider(
            'Player Proximity Dist',
            1,
            12,
            3,
            (v) => FailsafeManager.configure({ playerProximityDistance: Number(v) }),
            'Distance in blocks for the Player Grief proximity detector.',
            { decimals: 1 }
        );
        this.addSlider(
            'Alert Threshold',
            40,
            250,
            100,
            (v) => FailsafeManager.configure({ alertThreshold: Number(v) }),
            'Cumulative failsafe intensity required to trigger a full alert reaction.'
        );
        this.addSlider(
            'Intensity Decay / Sec',
            1,
            20,
            4,
            (v) => FailsafeManager.configure({ intensityDecayPerSec: Number(v) }),
            'How fast failsafe intensity decays per second when no new signals arrive.'
        );
        this.addToggle(
            'Focus Window on Alert',
            (v) => AlertUtils.configure({ focusWindow: !!v }),
            'Brings the Minecraft window to front when a failsafe triggers.',
            true
        );
        this.addToggle(
            'Play Alert Sound',
            (v) => {
                FailsafeManager.configure({ playSoundOnCheck: !!v });
                AlertUtils.configure({ playSound: !!v });
            },
            'Plays the alert sound when a failsafe triggers.',
            true
        );
        this.addToggle(
            'Show Red Screen Overlay',
            (v) => AlertUtils.configure({ showOverlay: !!v }),
            'Displays the full-screen alert overlay banner when triggered.',
            true
        );

        BaseProfile.onChange((preset) => {
            const avgTicks = Math.round((preset.failsafeReactionMinTicks + preset.failsafeReactionMaxTicks) / 2);
            FailsafeManager.configure({ reactionDelayMs: avgTicks * 50 });
        });
    }
}

export const FailsafesModule = new FailsafesSettingsModule();
