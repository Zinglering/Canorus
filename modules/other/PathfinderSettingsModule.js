// V6 Pathfinder & Movement Settings: global customization panel for PathfinderService lookahead,
// spline steering, jump behavior, stuck recovery, and 3D path visualization.

import { ModuleBase } from '../../core/Lifecycle';
import { PathfinderService } from '../../navigation/PathfinderService';

class PathfinderSettingsModuleImpl extends ModuleBase {
    constructor() {
        super({
            name: 'Pathfinder Settings',
            subcategory: 'Utilities',
            description: 'How macros walk: jumping, smoothing, getting unstuck, and what they draw.',
            tooltip: 'Applies to every macro that walks or flies.',
            theme: '#a78bfa',
            showEnabledToggle: false,
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.addSlider(
            'Camera Lookahead (blk)',
            2.0,
            10.0,
            5.6,
            (v) => PathfinderService.configure({ lookaheadDistance: Number(v) }),
            'How many blocks ahead along the spline the camera looks while walking.',
            { decimals: 1 }
        );
        this.addSlider(
            'Steer Lookahead (blk)',
            0.8,
            3.5,
            1.6,
            (v) => PathfinderService.configure({ steerLookahead: Number(v) }),
            'Forward node distance used to steer WASD movement smoothly over jumps.',
            { decimals: 2 }
        );
        this.addSlider(
            'Node Reach Radius',
            0.6,
            2.5,
            1.25,
            (v) => PathfinderService.configure({ nodeReachRadius: Number(v) }),
            'Horizontal distance to mark an intermediate waypoint reached.',
            { decimals: 2 }
        );
        this.addSlider(
            'Goal Arrival Radius',
            0.8,
            3.5,
            1.35,
            (v) => PathfinderService.configure({ goalReachRadius: Number(v) }),
            'Default distance to consider the final path goal arrived.',
            { decimals: 2 }
        );
        this.addSlider(
            'Preemptive Jump Dist',
            0.8,
            2.5,
            1.35,
            (v) => PathfinderService.configure({ preemptiveJumpDist: Number(v) }),
            'Distance before a 1-block ledge to trigger a jump.',
            { decimals: 2 }
        );
        this.addSlider(
            'Stuck Timeout (ms)',
            1000,
            6000,
            2500,
            (v) => PathfinderService.configure({ stuckTimeoutMs: Number(v) }),
            'Milliseconds without sufficient movement before backing up and recalculating.'
        );
        this.addSlider(
            'Stuck Min Progress',
            0.15,
            1.2,
            0.35,
            (v) => PathfinderService.configure({ stuckMinProgress: Number(v) }),
            'Minimum distance moved to reset the stuck timer.',
            { decimals: 2 }
        );
        this.addSlider(
            'Max Recalculations',
            1,
            10,
            4,
            (v) => PathfinderService.configure({ maxRecalculations: Number(v) }),
            'Maximum repath attempts before failing a route.'
        );
        this.addToggle(
            'Chunked Long-Range Fallback',
            (v) => PathfinderService.configure({ chunkedFallback: !!v }),
            'Automatically breaks unreachable long-distance paths into closer intermediate hops instead of failing/warping.',
            false
        );
        this.addSlider(
            'Chunk Hop Distance (blk)',
            18,
            80,
            44,
            (v) => PathfinderService.configure({ chunkStepDistance: Number(v) }),
            'Target distance per intermediate chunk hop when chunked pathfinding activates.'
        );
        this.addToggle(
            'Sprint While Pathing',
            (v) => PathfinderService.configure({ sprintEnabled: !!v }),
            'Automatically sprints when heading straight along a path.',
            true
        );
        this.addToggle(
            'Auto Jump Ledges',
            (v) => PathfinderService.configure({ autoJump: !!v }),
            'Automatically jumps 1-block step-ups and clearable walls.',
            true
        );
        this.addToggle(
            'AOTE Blink While Pathing',
            (v) => PathfinderService.configure({ aoteBlinkEnabled: !!v }),
            'Automatically right-clicks Aspect of the End / Void (Instant Transmission) along straight, clear path stretches without stopping.',
            false
        );
        this.addSlider(
            'AOTE Min Goal Dist (blk)',
            6,
            30,
            10,
            (v) => PathfinderService.configure({ aoteMinDist: Math.max(6, Math.min(30, Math.floor(Number(v) || 10))) }),
            'Minimum remaining distance to the destination before using AOTE Instant Transmission.'
        );
        this.addSlider(
            'AOTE Blink Cooldown (ms)',
            200,
            1500,
            600,
            (v) => PathfinderService.configure({ aoteCooldownMs: Math.max(200, Math.min(1500, Math.floor(Number(v) || 600))) }),
            'Minimum milliseconds between consecutive AOTE Instant Transmission blinks.'
        );
        this.addToggle(
            'Render 3D Path Spline',
            (v) => PathfinderService.configure({ renderPath: !!v }),
            'Draws the smooth 3D spline and destination box while pathing.',
            true
        );
        this.addToggle(
            'Render Look Markers',
            (v) => PathfinderService.configure({ renderLookPoints: !!v }),
            'Draws lookahead waypoint markers along the active walk path.',
            true
        );
    }
}

export const PathfinderSettingsModule = new PathfinderSettingsModuleImpl();
