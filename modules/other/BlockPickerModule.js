// V6 Block Picker Settings: global default block-selection algorithm, aim-point mode,
// scoring weights, LOS/feet guards, and Rust acceleration toggle.

import { BaseProfile } from '../../config/BaseProfile';
import { ModuleBase } from '../../core/Lifecycle';
import { AIM_POINT_MODES, BLOCK_PICK_ALGORITHMS, BlockPicker } from '../../services/BlockPicker';

class BlockPickerSettingsModuleImpl extends ModuleBase {
    constructor() {
        super({
            name: 'Block Picker',
            subcategory: 'Utilities',
            description: 'How the mining macros choose the next block and where on it they aim.',
            tooltip: 'Applies to every macro that breaks blocks.',
            theme: '#22c55e',
            showEnabledToggle: false,
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.addDropdown(
            'Default Algorithm',
            BLOCK_PICK_ALGORITHMS,
            0,
            (_idx, label) => BlockPicker.configure({ algorithm: String(label || 'Mining Continuity') }),
            'Primary block selection heuristic used when a macro is set to Global Default.'
        );
        this.addDropdown(
            'Default Aim Point',
            AIM_POINT_MODES,
            0,
            (_idx, label) => BlockPicker.configure({ aimPointMode: String(label || 'Block Center') }),
            'Which point on each chosen block the camera aims toward.'
        );
        this.addToggle(
            'Require Line of Sight',
            (v) => BlockPicker.configure({ requireLineOfSight: !!v }),
            'Skips blocks occluded behind solid walls using native world raycasts.',
            false
        );
        this.addToggle(
            'Avoid Feet Support Block',
            (v) => BlockPicker.configure({ avoidFeetBlock: !!v }),
            'Prevents mining the exact block directly underneath your feet.',
            true
        );
        this.addToggle(
            'Rust Cluster Offload',
            (v) => BlockPicker.configure({ useRustRanking: !!v }),
            'Uses the canorus-compute native Rust helper for large Cluster Density candidate sets.',
            true
        );
        this.addSlider(
            'Cluster Radius',
            1.5,
            4.5,
            2.5,
            (v) => BlockPicker.configure({ clusterRadius: Number(v) }),
            'Neighbor search radius (blocks) for Cluster Density scoring.',
            { decimals: 1 }
        );
        this.addSlider(
            'Distance Weight',
            0.0,
            2.5,
            0.45,
            (v) => BlockPicker.configure({ distanceWeight: Number(v) }),
            'How strongly closer blocks are preferred over distant blocks.',
            { decimals: 2 }
        );
        this.addSlider(
            'Crosshair Angle Weight',
            0.0,
            2.5,
            0.35,
            (v) => BlockPicker.configure({ angleWeight: Number(v) }),
            'How strongly blocks near your current crosshair are favored.',
            { decimals: 2 }
        );
        this.addSlider(
            'Vein Continuity Bonus',
            0.0,
            8.0,
            3.0,
            (v) => BlockPicker.configure({ veinContinuityBonus: Number(v) }),
            'Score bonus for blocks adjacent to the previously picked block.',
            { decimals: 1 }
        );
        this.addSlider(
            'Min Y Offset',
            -6,
            1,
            -2,
            (v) => BlockPicker.configure({ minYOffset: Number(v) }),
            'Lowest Y relative to player feet allowed for block picking.'
        );
        this.addSlider(
            'Max Y Offset',
            1,
            8,
            5,
            (v) => BlockPicker.configure({ maxYOffset: Number(v) }),
            'Highest Y relative to player feet allowed for block picking.'
        );

        BaseProfile.onChange((preset) => {
            if (!preset || !preset.blockPicker) return;
            const b = preset.blockPicker;
            BlockPicker.configure({
                algorithm: b.algorithm,
                aimPointMode: b.aimPointMode,
                requireLineOfSight: b.requireLineOfSight,
                clusterRadius: b.clusterRadius,
                angleWeight: b.angleWeight,
                veinContinuityBonus: b.veinContinuityBonus,
                distanceWeight: b.distanceWeight,
            });
        });
    }
}

export const BlockPickerModule = new BlockPickerSettingsModuleImpl();
