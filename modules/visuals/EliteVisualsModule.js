// Settings for what services/EliteVisuals.js draws.

import { isWorldReady } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';

class EliteVisualsModuleImpl extends ModuleBase {
    constructor() {
        super({
            name: 'World Visuals',
            subcategory: 'Visuals',
            description: 'How paths, targets and labels look in the world, and what is shown around the screen while a macro runs.',
            tooltip: 'The color comes from the color scheme on the Appearance page.',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.addSlider(
            'Glow strength',
            0.0,
            2.0,
            0.85,
            (v) => EliteVisuals.configure({ glowIntensity: Number(v) }),
            'How strong fills and glows are.',
            { decimals: 2 }
        );
        this.addSlider(
            'Animation speed',
            0.2,
            2.5,
            0.85,
            (v) => EliteVisuals.configure({ animSpeed: Number(v) }),
            'How fast glows breathe.',
            { decimals: 2 }
        );
        this.addToggle(
            'Light at the screen edges',
            (v) => EliteVisuals.configure({ screenEdgeGlow: !!v }),
            'A soft light along the top and bottom of the screen while a macro runs.',
            false
        );
        this.addToggle(
            'Crosshair marks',
            (v) => EliteVisuals.configure({ crosshairHud: !!v }),
            'Small marks around the crosshair while a macro runs.',
            false
        );
        this.addToggle(
            'Gliding target box',
            (v) => EliteVisuals.configure({ smooth3DTargets: !!v }),
            'The target box glides from block to block.',
            true
        );
        this.addToggle(
            'Second target outline',
            (v) => EliteVisuals.configure({ targetHalo: !!v }),
            'A second, breathing outline around targets.',
            false
        );
        this.addToggle(
            'Path glow and end marker',
            (v) => EliteVisuals.configure({ pathGlowRibbons: !!v }),
            'A soft glow along the path and a marker at its end.',
            true
        );
        this.addToggle(
            'Light along the path',
            (v) => EliteVisuals.configure({ pathPulseComet: !!v }),
            'A light that travels along the path.',
            false
        );
        this.addToggle(
            'Target labels',
            (v) => EliteVisuals.configure({ show3DLabels: !!v }),
            'Name and distance above targets.',
            true
        );

        this.render2D(() => this._renderScreenFX());
        this.toggle(true);
    }

    onEnable() {
        EliteVisuals.configure({ enabled: true });
    }

    onDisable() {
        EliteVisuals.configure({ enabled: false });
    }

    _renderScreenFX() {
        if (!isWorldReady() || Client.isInGui()) return;
        const top = MacroCoordinator.getTopLevelMacro();
        if (!top || !top.enabled) return;
        EliteVisuals.drawActiveMacroScreenFX(top.name, top.state);
    }
}

export const EliteVisualsModule = new EliteVisualsModuleImpl();
