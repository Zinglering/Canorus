// V6 PestESP: tracks Garden pests (Silverfish/Bat) across chunks & exports getLoadedPests/getNearbyPest.

import { MCVec3, isWorldReady, stripFormatting } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';

const PEST_NAMES = ['Silverfish', 'Bat'];
const PEST_KILL_RADIUS_SQ = 12 * 12;
const PEST_BOX_COLOR = new RenderColor(255, 0, 0, 120);
const PEST_TRACER_COLOR = new RenderColor(255, 0, 0, 255);

export function getLoadedPests() {
    if (!isWorldReady()) return [];
    const all = World.getAllEntities();
    if (!all) return [];
    const isIndexed = typeof all.length === 'number';
    const len = isIndexed ? all.length : typeof all.size === 'function' ? Number(all.size()) : 0;
    const out = [];

    for (let i = 0; i < len; i++) {
        const entity = isIndexed ? all[i] : all.get(i);
        if (!entity || (typeof entity.isDead === 'function' && entity.isDead())) continue;
        const rawName = typeof entity.getName === 'function' ? entity.getName() : '';
        const name = stripFormatting(rawName || '');
        if (!name) continue;
        for (let k = 0; k < PEST_NAMES.length; k++) {
            if (name.includes(PEST_NAMES[k])) {
                out.push(entity);
                break;
            }
        }
    }
    return out;
}

export function getNearbyPest(radius) {
    if (!isWorldReady()) return null;
    const px = Number(Player.getX());
    const py = Number(Player.getY()) + 1.62;
    const pz = Number(Player.getZ());
    const maxSq = Number.isFinite(radius) && radius > 0 ? radius * radius : PEST_KILL_RADIUS_SQ;

    const pests = getLoadedPests();
    let closest = null;
    let closestSq = maxSq;
    for (let i = 0; i < pests.length; i++) {
        const e = pests[i];
        const dx = Number(e.getX()) - px;
        const dy = Number(e.getY()) - py;
        const dz = Number(e.getZ()) - pz;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq <= closestSq) {
            closest = e;
            closestSq = dSq;
        }
    }
    return closest;
}

class PestESPModule extends ModuleBase {
    constructor() {
        super({
            name: 'Pest ESP',
            subcategory: 'Visuals',
            description: 'Shows the pests in your Garden through walls.',
            tooltip: 'With boxes and lines.',
            theme: '#ef4444',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.showBoxes = true;
        this.showTracers = true;
        this.lineWidth = 2;
        this._pests = new Map();
        this._scanTick = 0;

        this.addToggle('Draw Hitboxes', (v) => (this.showBoxes = !!v), 'Renders 3D hitboxes around Garden pests.', true);
        this.addToggle('Draw Tracers', (v) => (this.showTracers = !!v), 'Draws lines from your crosshair to each detected pest.', true);
        this.addSlider('Line Width', 1, 5, 2, (v) => (this.lineWidth = Math.max(1, Math.min(5, Number(v) || 2))), 'Stroke thickness for boxes and tracers.');

        this.on('tick', () => this._onTick());
        this.on('worldUnload', () => this._pests.clear());
        this.render3D(() => this._render());
    }

    onDisable() {
        this._pests.clear();
    }

    _onTick() {
        if (!isWorldReady() || WorldInfo.getArea() !== 'Garden') {
            this._pests.clear();
            return;
        }
        this._scanTick = (this._scanTick + 1) % 4;
        if (this._scanTick !== 0) return;
        const now = Date.now();
        const loaded = getLoadedPests();
        for (let i = 0; i < loaded.length; i++) {
            const entity = loaded[i];
            const uuidObj = typeof entity.getUUID === 'function' ? entity.getUUID() : null;
            const key = String(uuidObj || '');
            if (!key) continue;
            this._pests.set(key, {
                entity,
                x: Number(entity.getX()),
                y: Number(entity.getY()),
                z: Number(entity.getZ()),
                lastSeen: now,
            });
        }
        this._pests.forEach((data, uuid) => {
            if (!data.entity || (typeof data.entity.isDead === 'function' && data.entity.isDead()) || now - data.lastSeen > 15000) {
                this._pests.delete(uuid);
            }
        });
    }

    _render() {
        if (!isWorldReady() || this._pests.size === 0) return;
        const entities = [];
        const positions = [];
        this._pests.forEach((data) => {
            if (!data.entity || data.entity.isDead?.()) return;
            const mc = data.entity.toMC?.();
            if (mc) entities.push(mc);
            positions.push(new MCVec3(data.x, data.y, data.z));
        });
        if (this.showBoxes && positions.length > 0) {
            EliteVisuals.drawGlowBox(positions, 0.85, 0.85, 0.85, { overrideRgb: [251, 146, 60], lineWidth: this.lineWidth + 0.5, esp: true });
        }
        if (this.showTracers && positions.length > 0) {
            EliteVisuals.drawGlowTracers(positions, { overrideRgb: [251, 146, 60], lineWidth: this.lineWidth, esp: true });
        }
    }
}

export const PestESP = new PestESPModule();
