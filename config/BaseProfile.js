// V6 BaseProfile: shared global base settings & one-click full-stack profiles
// (Lax / Balanced / Grinder / Stealth / Comm Rush / Turbo) that configure
// Rotation, Block Picker, Pathfinder, Mining Bot, Commission Macro, GUI pacing, and Failsafes.

import { ConfigStore } from './ConfigStore';

const PROFILE_KEY = 'BaseProfile';

export const PACING_PRESETS = {
    lax: {
        id: 'lax',
        label: 'Lax',
        tagline: 'Casual pace · Walking only · No sneak',
        description:
            'Relaxed everyday feel: gentle 245°/s smooth turns, close 3.9m reach, no AOTE blinking, no sneaking, and unhurried 320ms GUI clicks.',
        rotationSpeed: 245,
        guiDelayMs: 320,
        guiDelayTicks: 4,
        pathLookahead: 6.2,
        failsafeReactionMinTicks: 16,
        failsafeReactionMaxTicks: 30,
        rotation: {
            speedMultiplier: 1, // not less: rotationSpeed is slow already, and the Mining Bot gives up a block it takes too long to face
            curveIndex: 0,
            curveMode: 'Overdamped Smooth',
            responsiveness: 5.5,
            deadzone: 0.45,
        },
        blockPicker: {
            algorithmIndex: 0,
            algorithm: 'Mining Continuity',
            aimPointIndex: 2,
            aimPointMode: 'Visible Face',
            requireLineOfSight: true,
            clusterRadius: 2.0,
            angleWeight: 2.3,
            veinContinuityBonus: 5.0,
            distanceWeight: 0.9,
        },
        pathfinder: {
            lookaheadDistance: 6.2,
            steerLookahead: 1.5,
            splineBlend: 0.24,
            aoteBlinkEnabled: false,
            aoteCooldownMs: 600,
            sprintEnabled: true,
        },
        mining: {
            reach: 3.9,
            rotSpeedMult: 0.92,
            sneakModeIndex: 2,
            sneakMode: 'Off',
            sneakHoldTicks: 15,
            moveRhythmTicks: 55,
        },
        commission: {
            forgeWarpMinDist: 300,
            veinStallSec: 4,
            claimDelayTicks: 6,
        },
    },
    balanced: {
        id: 'balanced',
        label: 'Balanced',
        tagline: 'Recommended default · Steady AOTE',
        description:
            'Best all-rounder: fluid 360°/s turns, Mining Continuity block flow, steady AOTE corridor blinks, 4.2m reach, and natural 220ms GUI pacing.',
        rotationSpeed: 360,
        guiDelayMs: 220,
        guiDelayTicks: 3,
        pathLookahead: 5.6,
        failsafeReactionMinTicks: 10,
        failsafeReactionMaxTicks: 22,
        rotation: {
            speedMultiplier: 1.05,
            curveIndex: 0,
            curveMode: 'Overdamped Smooth',
            responsiveness: 7.5,
            deadzone: 0.35,
        },
        blockPicker: {
            algorithmIndex: 0,
            algorithm: 'Mining Continuity',
            aimPointIndex: 2,
            aimPointMode: 'Visible Face',
            requireLineOfSight: true,
            clusterRadius: 2.2,
            angleWeight: 1.8,
            veinContinuityBonus: 4.0,
            distanceWeight: 0.65,
        },
        pathfinder: {
            lookaheadDistance: 5.6,
            steerLookahead: 1.6,
            splineBlend: 0.32,
            aoteBlinkEnabled: true,
            aoteCooldownMs: 500,
            sprintEnabled: true,
        },
        mining: {
            reach: 4.2,
            rotSpeedMult: 1.2,
            sneakModeIndex: 0,
            sneakMode: 'While Moving',
            sneakHoldTicks: 24,
            moveRhythmTicks: 32,
        },
        commission: {
            forgeWarpMinDist: 300,
            veinStallSec: 3,
            claimDelayTicks: 5,
        },
    },
    grinder: {
        id: 'grinder',
        label: 'Grinder',
        tagline: 'High yield · Cluster spread · Fast AOTE',
        description:
            'Optimized for long mining sessions: brisk 470°/s turns, Cluster Density block picking for maximum spread, quick 380ms AOTE blinks, and 4.4m reach.',
        rotationSpeed: 470,
        guiDelayMs: 140,
        guiDelayTicks: 2,
        pathLookahead: 5.2,
        failsafeReactionMinTicks: 7,
        failsafeReactionMaxTicks: 14,
        rotation: {
            speedMultiplier: 1.28,
            curveIndex: 0,
            curveMode: 'Overdamped Smooth',
            responsiveness: 10.5,
            deadzone: 0.22,
        },
        blockPicker: {
            algorithmIndex: 1,
            algorithm: 'Cluster Density',
            aimPointIndex: 2,
            aimPointMode: 'Visible Face',
            requireLineOfSight: true,
            clusterRadius: 2.8,
            angleWeight: 1.4,
            veinContinuityBonus: 3.5,
            distanceWeight: 0.5,
        },
        pathfinder: {
            lookaheadDistance: 5.2,
            steerLookahead: 1.75,
            splineBlend: 0.42,
            aoteBlinkEnabled: true,
            aoteCooldownMs: 380,
            sprintEnabled: true,
        },
        mining: {
            reach: 4.4,
            rotSpeedMult: 1.48,
            sneakModeIndex: 0,
            sneakMode: 'While Moving',
            sneakHoldTicks: 18,
            moveRhythmTicks: 20,
        },
        commission: {
            forgeWarpMinDist: 300,
            veinStallSec: 3,
            claimDelayTicks: 4,
        },
    },
    stealth: {
        id: 'stealth',
        label: 'Stealth',
        tagline: 'Maximum legit · Slow eased turns',
        description:
            'Lowest-profile human setup: slow 205°/s eased cubic turns, Crosshair Angle picking, tight 3.7m reach, zero AOTE blinks, no sneak, and 380ms GUI clicks.',
        rotationSpeed: 205,
        guiDelayMs: 380,
        guiDelayTicks: 5,
        pathLookahead: 6.8,
        failsafeReactionMinTicks: 18,
        failsafeReactionMaxTicks: 34,
        rotation: {
            speedMultiplier: 1, // not less, see lax
            curveIndex: 1,
            curveMode: 'Ease Out Cubic',
            responsiveness: 4.6,
            deadzone: 0.55,
        },
        blockPicker: {
            algorithmIndex: 3,
            algorithm: 'Crosshair Angle',
            aimPointIndex: 2,
            aimPointMode: 'Visible Face',
            requireLineOfSight: true,
            clusterRadius: 1.8,
            angleWeight: 2.5,
            veinContinuityBonus: 4.5,
            distanceWeight: 0.85,
        },
        pathfinder: {
            lookaheadDistance: 6.8,
            steerLookahead: 1.45,
            splineBlend: 0.2,
            aoteBlinkEnabled: false,
            aoteCooldownMs: 700,
            sprintEnabled: true,
        },
        mining: {
            reach: 3.7,
            rotSpeedMult: 0.85,
            sneakModeIndex: 2,
            sneakMode: 'Off',
            sneakHoldTicks: 20,
            moveRhythmTicks: 60,
        },
        commission: {
            forgeWarpMinDist: 300,
            veinStallSec: 5,
            claimDelayTicks: 7,
        },
    },
    comm_rush: {
        id: 'comm_rush',
        label: 'Comm Rush',
        tagline: 'Commissions speed · Rapid AOTE travel',
        description:
            'Built for fast Dwarven & Glacite commissions: responsive 420°/s turns, Mining Continuity veins, snappy 170ms claim clicks, and fast AOTE corridor warps.',
        rotationSpeed: 420,
        guiDelayMs: 170,
        guiDelayTicks: 2,
        pathLookahead: 5.5,
        failsafeReactionMinTicks: 9,
        failsafeReactionMaxTicks: 18,
        rotation: {
            speedMultiplier: 1.18,
            curveIndex: 0,
            curveMode: 'Overdamped Smooth',
            responsiveness: 8.8,
            deadzone: 0.28,
        },
        blockPicker: {
            algorithmIndex: 0,
            algorithm: 'Mining Continuity',
            aimPointIndex: 2,
            aimPointMode: 'Visible Face',
            requireLineOfSight: true,
            clusterRadius: 2.3,
            angleWeight: 1.85,
            veinContinuityBonus: 4.2,
            distanceWeight: 0.65,
        },
        pathfinder: {
            lookaheadDistance: 5.5,
            steerLookahead: 1.6,
            splineBlend: 0.36,
            aoteBlinkEnabled: true,
            aoteCooldownMs: 420,
            sprintEnabled: true,
        },
        mining: {
            reach: 4.3,
            rotSpeedMult: 1.38,
            sneakModeIndex: 0,
            sneakMode: 'While Moving',
            sneakHoldTicks: 20,
            moveRhythmTicks: 26,
        },
        commission: {
            forgeWarpMinDist: 300,
            veinStallSec: 3,
            claimDelayTicks: 4,
        },
    },
    turbo: {
        id: 'turbo',
        label: 'Turbo',
        tagline: 'Max speed · 580°/s · 4.5m reach',
        description:
            'Maximum throughput across every subsystem: fast 580°/s rotations, wide Cluster Density picking, 300ms AOTE blinks, 4.5m reach, and 110ms GUI clicks.',
        rotationSpeed: 580,
        guiDelayMs: 110,
        guiDelayTicks: 1,
        pathLookahead: 4.6,
        failsafeReactionMinTicks: 6,
        failsafeReactionMaxTicks: 12,
        rotation: {
            speedMultiplier: 1.5,
            curveIndex: 0,
            curveMode: 'Overdamped Smooth',
            responsiveness: 13.0,
            deadzone: 0.15,
        },
        blockPicker: {
            algorithmIndex: 1,
            algorithm: 'Cluster Density',
            aimPointIndex: 1,
            aimPointMode: 'Closest Face',
            requireLineOfSight: true,
            clusterRadius: 3.2,
            angleWeight: 1.0,
            veinContinuityBonus: 2.5,
            distanceWeight: 0.4,
        },
        pathfinder: {
            lookaheadDistance: 4.6,
            steerLookahead: 1.85,
            splineBlend: 0.48,
            aoteBlinkEnabled: true,
            aoteCooldownMs: 300,
            sprintEnabled: true,
        },
        mining: {
            reach: 4.5,
            rotSpeedMult: 1.7,
            sneakModeIndex: 0,
            sneakMode: 'While Moving',
            sneakHoldTicks: 15,
            moveRhythmTicks: 16,
        },
        commission: {
            forgeWarpMinDist: 300,
            veinStallSec: 2,
            claimDelayTicks: 3,
        },
    },
};

export const PRESET_ORDER = ['lax', 'balanced', 'grinder', 'stealth', 'comm_rush', 'turbo'];

const LEGACY_ALIASES = {
    relaxed: 'lax',
    fast: 'turbo',
};

function buildPresetModuleMap(preset) {
    const map = {};
    if (preset.rotation) {
        const r = preset.rotation;
        map['Rotation Settings'] = {
            'Speed Multiplier': r.speedMultiplier,
            'Rotation Curve': r.curveIndex,
            'Smooth Responsiveness': r.responsiveness,
            'Deadzone (deg)': r.deadzone,
        };
    }
    if (preset.blockPicker) {
        const b = preset.blockPicker;
        map['Block Picker'] = {
            'Default Algorithm': b.algorithmIndex,
            'Default Aim Point': b.aimPointIndex,
            'Require Line of Sight': b.requireLineOfSight,
            'Cluster Radius': b.clusterRadius,
            'Crosshair Angle Weight': b.angleWeight,
            'Vein Continuity Bonus': b.veinContinuityBonus,
            'Distance Weight': b.distanceWeight,
        };
    }
    if (preset.pathfinder) {
        const p = preset.pathfinder;
        map['Pathfinder Settings'] = {
            'Camera Lookahead (blk)': p.lookaheadDistance,
            'Steer Lookahead (blk)': p.steerLookahead,
            'Spline Filter Blend': p.splineBlend,
            'AOTE Blink While Pathing': p.aoteBlinkEnabled,
            'AOTE Cooldown (ms)': p.aoteCooldownMs,
            'Sprint While Pathing': p.sprintEnabled,
        };
    }
    if (preset.mining) {
        const m = preset.mining;
        map['Mining Bot'] = {
            'Mine Reach': m.reach,
            'Rotation Speed Mult': m.rotSpeedMult,
            'Sneak Mode': m.sneakModeIndex,
            'Sneak Hold Duration (ticks)': m.sneakHoldTicks,
            'Move Rhythm (ticks)': m.moveRhythmTicks,
        };
    }
    if (preset.commission) {
        const c = preset.commission;
        map['Commission Macro'] = {
            'Forge Warp Distance': c.forgeWarpMinDist,
            'Vein Relocate Delay (s)': c.veinStallSec,
            'Claim Click Delay (ticks)': c.claimDelayTicks,
        };
    }
    return map;
}

function persistPresetToConfigStore(preset, moduleResolver) {
    ConfigStore.setValue(PROFILE_KEY, 'preset', preset.id);
    ConfigStore.setValue(PROFILE_KEY, 'rotationSpeed', preset.rotationSpeed);
    ConfigStore.setValue(PROFILE_KEY, 'guiDelayMs', preset.guiDelayMs);
    ConfigStore.setValue(PROFILE_KEY, 'guiDelayTicks', preset.guiDelayTicks);
    ConfigStore.setValue(PROFILE_KEY, 'pathLookahead', preset.pathLookahead);

    const modMap = buildPresetModuleMap(preset);
    const modNames = Object.keys(modMap);
    for (let i = 0; i < modNames.length; i++) {
        const modName = modNames[i];
        const settingsObj = modMap[modName];
        const settingKeys = Object.keys(settingsObj);
        const liveMod = typeof moduleResolver === 'function' ? moduleResolver(modName) : null;

        for (let j = 0; j < settingKeys.length; j++) {
            const key = settingKeys[j];
            const val = settingsObj[key];
            ConfigStore.setValue(modName, key, val);

            // Push live into the active module's setting descriptor + callback so it takes effect immediately!
            if (liveMod && Array.isArray(liveMod.settings)) {
                for (let k = 0; k < liveMod.settings.length; k++) {
                    const desc = liveMod.settings[k];
                    if (desc && desc.key === key && typeof desc.setValue === 'function') {
                        try {
                            desc.setValue(val);
                        } catch (error) {}
                        break;
                    }
                }
            }
        }
    }
    ConfigStore.flush();
}

class BaseProfileImpl {
    constructor() {
        this._listeners = [];
        this._moduleResolver = null;
        const rawSaved = String(ConfigStore.getValue(PROFILE_KEY, 'preset', 'balanced')).toLowerCase();
        const mapped = LEGACY_ALIASES[rawSaved] || rawSaved;
        this._presetId = PACING_PRESETS[mapped] ? mapped : 'balanced';
    }

    registerModuleResolver(fn) {
        this._moduleResolver = typeof fn === 'function' ? fn : null;
    }

    getPresetId() {
        return this._presetId;
    }

    getPreset() {
        return PACING_PRESETS[this._presetId] || PACING_PRESETS.balanced;
    }

    setPreset(presetId) {
        const raw = String(presetId || '').toLowerCase();
        const key = LEGACY_ALIASES[raw] || raw;
        if (!PACING_PRESETS[key]) return false;
        this._presetId = key;
        const preset = PACING_PRESETS[key];
        persistPresetToConfigStore(preset, this._moduleResolver);
        this._emit();
        return true;
    }

    getRotationSpeed() {
        return Number(ConfigStore.getValue(PROFILE_KEY, 'rotationSpeed', this.getPreset().rotationSpeed));
    }

    getGuiDelayMs() {
        return Number(ConfigStore.getValue(PROFILE_KEY, 'guiDelayMs', this.getPreset().guiDelayMs));
    }

    getGuiDelayTicks() {
        return Number(ConfigStore.getValue(PROFILE_KEY, 'guiDelayTicks', this.getPreset().guiDelayTicks));
    }

    getPathLookahead() {
        return Number(ConfigStore.getValue(PROFILE_KEY, 'pathLookahead', this.getPreset().pathLookahead));
    }

    onChange(fn) {
        if (typeof fn === 'function') this._listeners.push(fn);
    }

    _emit() {
        const preset = this.getPreset();
        for (let i = 0; i < this._listeners.length; i++) {
            const fn = this._listeners[i];
            if (typeof fn !== 'function') continue;
            try {
                fn(preset);
            } catch (error) {}
        }
    }
}

export const BaseProfile = new BaseProfileImpl();
