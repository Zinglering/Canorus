// V6 LobbyHopper: hops Crystal Hollows lobbies until day <= Max Lobby Day.
// Explicitly keeps autoDisableOnWorldUnload: false because hopping intentionally triggers world unloads.

import { isWorldReady } from '../core/Compat';
import { ModuleBase } from '../core/Lifecycle';
import { WorldInfo } from '../services/WorldInfo';

const WARP_COOLDOWN_MS = 3500;

class LobbyHopperModule extends ModuleBase {
    constructor() {
        super({
            name: 'Lobby Hopper',
            subcategory: 'Mining',
            description: 'Changes Crystal Hollows lobbies until it finds a young one.',
            tooltip: 'Warps back and forth between the Hollows and your island.',
            theme: '#e0dd04',
            isMacro: true,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.bindToggleKey();

        this.maxDay = 5;
        this.warpCooldownMs = 3500;
        this.hopOutCmd = 'is';
        this.notifyOnFind = true;
        this._lastWarpAt = 0;

        this.addSlider(
            'Max Lobby Day',
            0,
            18,
            5,
            (value) => {
                this.maxDay = Math.max(0, Math.floor(Number(value) || 0));
            },
            'Maximum Crystal Hollows lobby day to accept.'
        );
        this.addSlider(
            'Warp Cooldown (ms)',
            2000,
            8000,
            3500,
            (value) => {
                this.warpCooldownMs = Math.max(2000, Number(value) || 3500);
            },
            'Minimum delay between /warp commands.'
        );
        this.addDropdown(
            'Hop-Out Destination',
            ['Private Island (/is)', 'Hub (/hub)', 'Dungeon Hub (/warp dh)'],
            0,
            (idx) => {
                const cmds = ['is', 'hub', 'warp dh'];
                this.hopOutCmd = cmds[idx] || 'is';
            },
            'Where to warp between Crystal Hollows lobby hops.'
        );
        this.addToggle(
            'Notify When Found',
            (v) => (this.notifyOnFind = !!v),
            'Prints a highlighted chat confirmation when a low-day lobby is found.',
            true
        );

        this.on('step', () => this._onStep(), { delay: 1 });
        this.on('worldLoad', () => {
            // give the new lobby time to send its clock before reading the day
            this._lastWarpAt = Date.now() - this.warpCooldownMs + 4000;
        });
    }

    onEnable() {
        this.requestUngrab();
        this._lastWarpAt = 0;
        this.message('&aEnabled (target day <= ' + this.maxDay + ')');
    }

    onDisable() {
        this.message('&cDisabled');
    }

    _onStep() {
        if (!isWorldReady()) return;
        const now = Date.now();
        if (now - this._lastWarpAt < this.warpCooldownMs) return;

        const area = WorldInfo.getArea();
        if (area === 'unknown') return;

        if (area !== 'Crystal Hollows') {
            this.message('Not in Crystal Hollows (' + area + '), warping to CH...');
            ChatLib.command('warp ch');
            this._lastWarpAt = now;
            return;
        }

        const day = WorldInfo.getDay();
        if (day > this.maxDay) {
            this.message('Lobby day ' + day + ' > ' + this.maxDay + ' — warping out to hop...');
            ChatLib.command(this.hopOutCmd);
            this._lastWarpAt = now;
        } else {
            if (this.notifyOnFind) this.message('&aFound Crystal Hollows lobby on day ' + day + '!');
            this.toggle(false);
        }
    }
}

export const LobbyHopper = new LobbyHopperModule();
