// V6 GlowingMushroomESP: detects glowing mushrooms via PacketInbox level particles & renders on postRenderWorld.

import { ClientboundLevelParticlesPacket, MCVec3, getLevelParticleData, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';

const MUSHROOM_BOX_COLOR = new RenderColor(80, 255, 160, 130);
const MUSHROOM_TRACER_COLOR = new RenderColor(80, 255, 160, 255);
const EXPIRY_MS = 12000;

class GlowingMushroomESPModule extends ModuleBase {
    constructor() {
        super({
            name: 'Glowing Mushroom ESP',
            subcategory: 'Visuals',
            description: 'Shows the glowing mushrooms in the Glowing Mushroom Cave.',
            tooltip: 'Finds them by their particles.',
            theme: '#34d399',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.showTracers = true;
        this.showBoxes = true;
        this.expiryMs = EXPIRY_MS;
        this._mushrooms = new Map();

        this.addToggle('Draw Boxes', (v) => (this.showBoxes = !!v), 'Draw 3D boxes on detected glowing mushrooms.', true);
        this.addToggle(
            'Draw Tracers',
            (v) => {
                this.showTracers = !!v;
            },
            'Draw tracers to detected glowing mushrooms.',
            true
        );
        this.addSlider('Marker Expiry (s)', 4, 30, 12, (v) => (this.expiryMs = Math.max(4, Number(v) || 12) * 1000), 'Seconds to keep a mushroom highlighted after its last particle.');

        this.packetInbox(
            ClientboundLevelParticlesPacket,
            (packet) => (this._inCave ? getLevelParticleData(packet) : null), // particles come by the thousand
            (data) => this._onParticle(data)
        );
        this._inCave = false;
        this.on('step', () => {
            this._inCave = String(WorldInfo.getSubArea()).includes('Mushroom');
            this._prune();
        }, { delay: 1 });
        this.on('worldUnload', () => this._mushrooms.clear());
        this.render3D(() => this._render());
    }

    onDisable() {
        this._mushrooms.clear();
    }

    _onParticle(data) {
        if (!data || !isWorldReady()) return;
        const typeStr = String(data.type || '').toLowerCase();
        if (!typeStr.includes('entity_effect') && !typeStr.includes('witch') && !typeStr.includes('ambient_entity_effect')) {
            return;
        }
        const bx = Math.floor(data.x);
        const by = Math.floor(data.y);
        const bz = Math.floor(data.z);
        const block = World.getBlockAt(bx, by, bz);
        const reg = String(block?.type?.getRegistryName?.() || '').toLowerCase();
        if (!reg.includes('mushroom')) return;

        const key = bx + ',' + by + ',' + bz;
        this._mushrooms.set(key, { x: bx + 0.5, y: by + 0.5, z: bz + 0.5, bx, by, bz, seenAt: Date.now() });
    }

    _prune() {
        if (!isWorldReady()) {
            this._mushrooms.clear();
            return;
        }
        const now = Date.now();
        this._mushrooms.forEach((m, key) => {
            const block = World.getBlockAt(m.bx, m.by, m.bz);
            const reg = String(block?.type?.getRegistryName?.() || '').toLowerCase();
            if (!reg.includes('mushroom') || now - m.seenAt > this.expiryMs) {
                this._mushrooms.delete(key);
            }
        });
    }

    _render() {
        if (!isWorldReady() || this._mushrooms.size === 0) return;
        const pts = [];
        this._mushrooms.forEach((m) => {
            pts.push(new MCVec3(m.x, m.y, m.z));
        });
        if (pts.length > 0) {
            if (this.showBoxes) EliteVisuals.drawGlowBox(pts, 0.72, 0.72, 0.72, { overrideRgb: [52, 211, 153], lineWidth: 2.0, esp: true });
            if (this.showTracers) EliteVisuals.drawGlowTracers(pts, { overrideRgb: [52, 211, 153], lineWidth: 1.5, esp: true });
        }
    }
}

export const GlowingMushroomESP = new GlowingMushroomESPModule();
