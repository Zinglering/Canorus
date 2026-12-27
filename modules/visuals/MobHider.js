// V6 MobHider: hides configured nuisance mobs (Kalhuikis, Sven Pups, Jerries, Thysts) & blocks clicks on them.

import { PortalParticle, stripFormatting } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';

const JERRY_REGEX = /^(Green|Blue|Purple|Golden) Jerry$/;

class MobHiderModule extends ModuleBase {
    constructor() {
        super({
            name: 'Mob Hider',
            subcategory: 'Visuals',
            description: 'Hides mobs that get in the way, so you do not hit them by accident.',
            tooltip: 'Kalhuikis, Sven Pups, Jerries and Thysts.',
            theme: '#94a3b8',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.hideKalhuikis = false;
        this.hideSvenPups = false;
        this.hideJerries = false;
        this.hideThysts = false;

        this.addToggle('Hide Kalhuikis', (v) => (this.hideKalhuikis = !!v), 'Hide Kalhuiki Tribe Members.', false);
        this.addToggle('Hide Sven Pups', (v) => (this.hideSvenPups = !!v), 'Hide Sven Pups during Wolf Slayer.', false);
        this.addToggle('Hide Jerries', (v) => (this.hideJerries = !!v), 'Hide spawned Jerry mobs.', false);
        this.addToggle('Hide Thysts', (v) => (this.hideThysts = !!v), 'Hide Thysts/Endermites and their portal particles.', false);

        this.on('renderEntity', (entity, _pt, event) => {
            if (entity && this._shouldHide(entity.getName?.())) cancel(event);
        });
        this.on('spawnParticle', (particle, event) => {
            if (this.hideThysts && particle && particle.toMC() instanceof PortalParticle) cancel(event);
        });
        this.on('playerInteract', (_action, _pos, event) => {
            const target = Player.lookingAt();
            if (target && target instanceof Entity && this._shouldHide(target.getName?.())) {
                cancel(event);
            }
        });
    }

    _shouldHide(rawName) {
        if (!rawName) return false;
        const clean = stripFormatting(rawName).trim();
        if (this.hideKalhuikis && clean.includes('Kalhuiki')) return true;
        if (this.hideSvenPups && clean.includes('Sven Pup')) return true;
        if (this.hideThysts && (clean.includes('Thyst') || clean.includes('Endermite'))) return true;
        if (this.hideJerries && JERRY_REGEX.test(clean)) return true;
        return false;
    }
}

export const MobHider = new MobHiderModule();
