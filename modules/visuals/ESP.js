// V6 ESP: configurable player & mob hitbox/tracer ESP rendered strictly on postRenderWorld.

import { MCVec3, isWorldReady, stripFormatting } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';

const PLAYER_COLOR = new RenderColor(80, 200, 255, 180);
const MOB_COLOR = new RenderColor(255, 140, 60, 180);

class ESPModule extends ModuleBase {
    constructor() {
        super({
            name: 'Entity ESP',
            subcategory: 'Visuals',
            description: 'Shows players or chosen mobs through walls, with boxes and lines.',
            tooltip: 'Can be limited to a name.',
            theme: '#60a5fa',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.highlightPlayers = true;
        this.nameFilter = '';
        this.showTracers = false;
        this.maxRange = 64;
        this._cachedEntities = { players: [], mobs: [] };
        this._cachedTracers = [];
        this._scanTick = 0;

        this.addToggle(
            'Highlight Players',
            (v) => {
                this.highlightPlayers = !!v;
            },
            'Highlights real nearby players (excluding NPC UUID v2).',
            true
        );
        this.addTextInput(
            'Name Filter',
            '',
            (v) => {
                this.nameFilter = String(v || '').trim().toLowerCase();
            },
            'Optional substring to highlight matching entity names.'
        );
        this.addToggle(
            'Draw Tracers',
            (v) => {
                this.showTracers = !!v;
            },
            'Draw lines from crosshair to highlighted entities.',
            false
        );
        this.addSlider(
            'Max Range',
            16,
            128,
            64,
            (v) => {
                this.maxRange = Math.max(16, Math.min(128, Math.floor(Number(v) || 64)));
            },
            'Maximum scan radius in blocks.'
        );

        this.on('tick', () => this._scan());
        this.on('worldUnload', () => this._clear());
        this.render3D(() => this._render());
    }

    _clear() {
        this._cachedEntities = { players: [], mobs: [] };
        this._cachedTracers = [];
        this._scanTick = 0;
    }

    onDisable() {
        this._clear();
    }

    _scan() {
        if (!isWorldReady()) {
            this._clear();
            return;
        }
        this._scanTick = (this._scanTick + 1) % 3;
        if (this._scanTick !== 0) return;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const selfName = String(Player.getName() || '').toLowerCase();
        const maxSq = this.maxRange * this.maxRange;

        const outPlayers = [];
        const outMobs = [];
        const tracers = [];

        if (this.highlightPlayers) {
            const players = World.getAllPlayers();
            if (players) {
                const isIndexed = typeof players.length === 'number';
                const len = isIndexed ? players.length : typeof players.size === 'function' ? Number(players.size()) : 0;
                for (let i = 0; i < len; i++) {
                    const p = isIndexed ? players[i] : players.get(i);
                    if (!p || (typeof p.isDead === 'function' && p.isDead())) continue;
                    const rawName = typeof p.getName === 'function' ? p.getName() : '';
                    const pName = stripFormatting(rawName || '').toLowerCase();
                    const uuidObj = typeof p.getUUID === 'function' ? p.getUUID() : null;
                    const ver = uuidObj && typeof uuidObj.version === 'function' ? Number(uuidObj.version()) : -1;
                    if (!pName || pName === selfName || ver === 2) continue;
                    const ex = Number(p.getX());
                    const ey = Number(p.getY());
                    const ez = Number(p.getZ());
                    if ((ex - px) * (ex - px) + (ey - py) * (ey - py) + (ez - pz) * (ez - pz) > maxSq) continue;
                    const mc = typeof p.toMC === 'function' ? p.toMC() : null;
                    if (mc) {
                        outPlayers.push(new MCVec3(ex, ey + 0.92, ez));
                        if (this.showTracers) tracers.push(new MCVec3(ex, ey + 1.0, ez));
                    }
                }
            }
        }

        if (this.nameFilter) {
            const all = World.getAllEntities();
            if (all) {
                const isIndexed = typeof all.length === 'number';
                const len = isIndexed ? all.length : typeof all.size === 'function' ? Number(all.size()) : 0;
                for (let i = 0; i < len; i++) {
                    const ent = isIndexed ? all[i] : all.get(i);
                    if (!ent || (typeof ent.isDead === 'function' && ent.isDead())) continue;
                    const rawName = typeof ent.getName === 'function' ? ent.getName() : '';
                    const name = stripFormatting(rawName || '').toLowerCase();
                    if (!name || !name.includes(this.nameFilter)) continue;
                    const ex = Number(ent.getX());
                    const ey = Number(ent.getY());
                    const ez = Number(ent.getZ());
                    if ((ex - px) * (ex - px) + (ey - py) * (ey - py) + (ez - pz) * (ez - pz) > maxSq) continue;
                    const mc = typeof ent.toMC === 'function' ? ent.toMC() : null;
                    if (mc) {
                        outMobs.push(new MCVec3(ex, ey + 0.9, ez));
                        if (this.showTracers) tracers.push(new MCVec3(ex, ey + 0.8, ez));
                    }
                }
            }
        }

        this._cachedEntities = { players: outPlayers, mobs: outMobs };
        this._cachedTracers = tracers;
    }

    _render() {
        if (!isWorldReady()) return;
        const players = this._cachedEntities.players;
        const mobs = this._cachedEntities.mobs;
        if (players && players.length > 0) {
            EliteVisuals.drawGlowBox(players, 0.72, 1.85, 0.72, { overrideRgb: [56, 217, 245], lineWidth: 2.0, esp: true });
        }
        if (mobs && mobs.length > 0) {
            EliteVisuals.drawGlowBox(mobs, 0.85, 1.8, 0.85, { overrideRgb: [251, 146, 60], lineWidth: 2.0, esp: true });
        }
        if (this.showTracers && this._cachedTracers.length > 0) {
            EliteVisuals.drawGlowTracers(this._cachedTracers, { overrideRgb: [56, 217, 245], lineWidth: 1.5, esp: true });
        }
    }
}

export const ESP = new ESPModule();
