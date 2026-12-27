// Brighter and calmer picture: some of the game's own options beyond what its menu allows, and things that only get in the way left out.
// What the options were before is kept in the config, so they come back even after a crash.

import { getMinecraft, safeJavaType } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { ConfigStore } from '../../config/ConfigStore';

const FallingBlock = safeJavaType('net.minecraft.world.entity.item.FallingBlockEntity');
const LightningBolt = safeJavaType('net.minecraft.world.entity.LightningBolt');
const Living = safeJavaType('net.minecraft.world.entity.LivingEntity');
const Explosion = safeJavaType('net.minecraft.client.particle.HugeExplosionParticle');
const JDouble = Java.type('java.lang.Double');
const JBoolean = Java.type('java.lang.Boolean');

let valueField = null;
// Past the option's own check: it would refuse a brightness of 15.
function write(option, value) {
    if (!valueField) {
        let cls = option.getClass();
        while (cls && !valueField) {
            const fields = cls.getDeclaredFields();
            for (let i = 0; i < fields.length; i++) if (String(fields[i].getName()) === 'value') valueField = fields[i];
            cls = cls.getSuperclass();
        }
        valueField.setAccessible(true);
    }
    valueField.set(option, typeof value === 'boolean' ? JBoolean.valueOf(value) : JDouble.valueOf(value));
}

class ClearViewModule extends ModuleBase {
    constructor() {
        super({
            name: 'Clear View',
            subcategory: 'Quality of Life',
            description: 'Full brightness, no screen shake, and no lightning, falling blocks or explosions in the way.',
            tooltip: 'Your own video settings come back when you turn it off.',
            theme: '#facc15',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.wanted = {};
        this.options = []; // { id, get: how to find it }
        try {
            this.before = JSON.parse(String(ConfigStore.getValue(this.name, '__before', '{}')));
        } catch (error) {
            this.before = {};
        }
        const option = (title, id, value, tooltip, get) => {
            this.options.push({ id, get });
            this.addToggle(title, (on) => {
                this.wanted[id] = on ? value : undefined;
                if (this.enabled) this._apply();
            }, tooltip, true);
        };
        option('Full Brightness', 'gamma', 15, 'Caves and nights are as bright as day.', (o) => o.gamma());
        option('No Hurt Shake', 'damageTiltStrength', 0, 'The view does not tilt when you take damage.', (o) => o.damageTiltStrength());
        option('No Speed Zoom', 'fovEffectScale', 0, 'Your field of view stays the same at any speed.', (o) => o.fovEffectScale());
        option('No Screen Warp', 'screenEffectScale', 0, 'No wobble from nausea and portals.', (o) => o.screenEffectScale());
        option('No Lightning Flash', 'hideLightningFlash', true, 'The sky does not flash.', (o) => o.hideLightningFlash());
        this.addToggle('Hide Lightning', (v) => (this.hideLightning = !!v), 'Lightning bolts are not drawn.', true);
        this.addToggle('Hide Falling Blocks', (v) => (this.hideFalling = !!v), 'Blocks thrown about by bosses and abilities are not drawn.', true);
        this.addToggle('Hide Explosions', (v) => (this.hideExplosions = !!v), 'The big white explosion clouds are not drawn.', true);
        this.addToggle('Hide Dying Mobs', (v) => (this.hideDying = !!v), 'Mobs vanish at once instead of falling over first.', false);

        this.on('renderEntity', (entity, _pt, event) => {
            const raw = entity && entity.toMC();
            if (!raw) return;
            if (
                (this.hideLightning && LightningBolt && raw instanceof LightningBolt) ||
                (this.hideFalling && FallingBlock && raw instanceof FallingBlock) ||
                (this.hideDying && Living && raw instanceof Living && Number(raw.deathTime) > 0)
            )
                cancel(event);
        });
        this.on('spawnParticle', (particle, event) => {
            if (this.hideExplosions && Explosion && particle && particle.toMC() instanceof Explosion) cancel(event);
        });
    }

    onEnable() {
        this._apply();
    }

    onDisable() {
        this._apply();
    }

    _apply() {
        const options = getMinecraft().options;
        this.options.forEach((o) => {
            const id = o.id;
            const option = o.get(options);
            const value = this.enabled ? this.wanted[id] : undefined;
            const had = this.before[id];
            if (value !== undefined) {
                if (had === undefined) {
                    const now = option.get();
                    this.before[id] = typeof value === 'boolean' ? !!now : Number(now);
                }
                write(option, value);
            } else if (had !== undefined) {
                write(option, had);
                delete this.before[id];
            }
        });
        ConfigStore.setValue(this.name, '__before', JSON.stringify(this.before));
    }
}

export const ClearView = new ClearViewModule();
