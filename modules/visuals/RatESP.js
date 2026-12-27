// V6 RatESP: highlights Hub Rats (Silverfish / Rat armor stands) on postRenderWorld.

import { MCVec3, isWorldReady, stripFormatting } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';

const RAT_BOX_COLOR = new RenderColor(255, 200, 60, 140);
const RAT_TRACER_COLOR = new RenderColor(255, 200, 60, 255);

export function getLoadedRats() {
    if (!isWorldReady()) return [];
    const all = World.getAllEntities();
    if (!all) return [];
    const isIndexed = typeof all.length === 'number';
    const len = isIndexed ? all.length : typeof all.size === 'function' ? Number(all.size()) : 0;
    const out = [];
    for (let i = 0; i < len; i++) {
        const e = isIndexed ? all[i] : all.get(i);
        if (!e || e.isDead?.()) continue;
        const name = stripFormatting(e.getName?.() || '').toLowerCase();
        if (name.includes('rat') || name === 'silverfish') {
            out.push(e);
        }
    }
    return out;
}

class RatESPModule extends ModuleBase {
    constructor() {
        super({
            name: 'Rat ESP',
            subcategory: 'Visuals',
            description: 'Shows the rats in the Hub through walls.',
            tooltip: 'With boxes and lines.',
            theme: '#facc15',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.showBoxes = true;
        this.showTracers = true;
        this.lineWidth = 2;
        this._rats = [];

        this.addToggle('Draw Boxes', (v) => (this.showBoxes = !!v), 'Renders 3D boxes around Hub Rats.', true);
        this.addToggle('Draw Tracers', (v) => (this.showTracers = !!v), 'Draws tracer lines toward loaded Hub Rats.', true);
        this.addSlider('Line Width', 1, 5, 2, (v) => (this.lineWidth = Math.max(1, Math.min(5, Number(v) || 2))), 'Stroke thickness for boxes and tracers.');

        // Reading the name of every entity is slow: only where rats are, and twice a second.
        this._ticks = 0;
        this.on('tick', () => {
            if (++this._ticks % 10 === 0) this._rats = WorldInfo.getArea() === 'Hub' ? getLoadedRats() : [];
        });
        this.on('worldUnload', () => {
            this._rats = [];
        });
        this.render3D(() => this._render());
    }

    onDisable() {
        this._rats = [];
    }

    _render() {
        if (!isWorldReady() || this._rats.length === 0) return;
        const boxes = [];
        for (let i = 0; i < this._rats.length; i++) {
            const r = this._rats[i];
            if (!r || r.isDead?.()) continue;
            boxes.push(new MCVec3(Number(r.getX()), Number(r.getY()) + 0.35, Number(r.getZ())));
        }
        if (boxes.length > 0) {
            if (this.showBoxes) EliteVisuals.drawGlowBox(boxes, 0.7, 0.55, 0.7, { overrideRgb: [244, 114, 182], lineWidth: this.lineWidth, esp: true });
            if (this.showTracers) EliteVisuals.drawGlowTracers(boxes, { overrideRgb: [244, 114, 182], lineWidth: this.lineWidth, esp: true });
        }
    }
}

export const RatESP = new RatESPModule();
