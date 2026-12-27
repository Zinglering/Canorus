// V6 StructureESP: Crystal Hollows StructureFinder overlay on postRenderWorld with strict unload teardown.

import { MCVec3, isWorldReady, safeJavaType } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';

// Loaded by full name: it is not one of the names every script is handed.
const Finder = safeJavaType('com.chattriggers.ctjs.api.world.StructureFinder');
const PROBE_RADIUS = 40;

function blockName(x, y, z) {
    try {
        return String(World.getBlockAt(x, y, z).type.getRegistryName()).replace('minecraft:', '');
    } catch (error) {
        return '?';
    }
}

// One column per call, so no variable is ever reused across loop turns (the game's engine keeps the first value).
function probeColumn(x, z, fromY, toY, out) {
    for (let y = fromY; y <= toY && out.length < 400; y++) {
        if (blockName(x, y, z).includes('quartz')) out.push([x, y, z, [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((d) => blockName(x, y + d, z)).join()]);
    }
}

const GOLD = new RenderColor(255, 215, 0, 120);
const BLUE = new RenderColor(60, 120, 255, 120);
const GREEN = new RenderColor(60, 220, 90, 120);
const RED = new RenderColor(255, 60, 60, 120);
const PURPLE = new RenderColor(180, 70, 255, 130);
const WHITE = new RenderColor(255, 255, 255, 100);

const MAJOR_COLORS = {
    'Mines of Divan': GOLD,
    'Precursor Remnants': BLUE,
    'Jungle Temple': GREEN,
    'Goblin King': RED,
    Bal: RED,
    'Fairy Grotto': PURPLE,
    'Key Guardian Spiral': PURPLE,
    'Golden Dragon Nest': GOLD,
};

class StructureESPModule extends ModuleBase {
    constructor() {
        super({
            name: 'Structure ESP',
            subcategory: 'Visuals',
            description: 'Shows Crystal Hollows structures such as the Mines of Divan and the Temple.',
            tooltip: 'They appear once they are found.',
            theme: '#c084fc',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.majorOnly = true;
        this.showTracers = true;
        this._entries = [];
        this._scanTick = 0;
        this._announced = new Set();
        this._probeState = null;
        this._failed = false;

        this.addToggle(
            'Major Structures Only',
            (v) => {
                this.majorOnly = !!v;
            },
            'Only display major Crystal Hollows landmarks (Divan, Bal, Temple, Grotto, etc.).',
            true
        );
        this.addToggle(
            'Draw Tracers',
            (v) => {
                this.showTracers = !!v;
            },
            'Draw tracers toward discovered structures.',
            true
        );

        this.on('tick', () => {
            this._scan();
            this._probe();
        });
        this.on('worldUnload', () => this._stopFinder());
        this.render3D(() => this._render());
    }

    _stopFinder() {
        this._entries = [];
        this._announced.clear();
        this._probeState = null;
        this._failed = false;
        try {
            Finder.setActive(false);
        } catch (error) {}
    }

    onEnable() {
        this.message('&aStructure ESP on.');
        this._probeState = null;
        this._scan();
    }

    onDisable() {
        this._stopFinder();
    }

    _scan() {
        if (!isWorldReady()) {
            this._stopFinder();
            return;
        }
        this._scanTick = (this._scanTick + 1) % 10;
        if (this._scanTick !== 0) return;
        const inCH = WorldInfo.getArea() === 'Crystal Hollows';
        let raw = null;
        try {
            Finder.setActive(inCH);
            if (inCH) raw = Finder.getRenderStructures();
        } catch (error) {
            if (!this._failed) this.message('&cStructure finder failed: ' + error);
            this._failed = true;
            return;
        }
        if (!inCH) {
            this._entries = [];
            return;
        }

        if (!raw) {
            this._entries = [];
            return;
        }
        const isIndexed = typeof raw.length === 'number';
        const len = isIndexed ? raw.length : typeof raw.size === 'function' ? Number(raw.size()) : 0;
        const out = [];
        for (let i = 0; i < len; i++) {
            const s = isIndexed ? raw[i] : raw.get(i);
            if (!s) continue;
            const name = typeof s.getName === 'function' ? String(s.getName() || '') : '';
            const color = MAJOR_COLORS[name];
            if (this.majorOnly && !color) continue;
            const x = Number(s.getX()) + 0.5;
            const y = Number(s.getY()) + 0.5;
            const z = Number(s.getZ()) + 0.5;
            out.push({
                name,
                x,
                y,
                z,
                pos: new MCVec3(x, y, z),
                color: color || WHITE,
            });
        }
        this._entries = out;
        out.forEach((e) => this._announce(e));
    }

    // Standing in the Mines with nothing found: save the quartz around us to see what they are really built of.
    _probe() {
        if (!isWorldReady()) return;
        let p = this._probeState;
        if (!p) {
            if (!String(WorldInfo.getSubArea()).includes('Mines of Divan')) return;
            if (this._entries.some((e) => e.name === 'Mines of Divan')) return;
            p = this._probeState = { wait: 100, x: Math.floor(Number(Player.getX())), y: Math.floor(Number(Player.getY())), z: Math.floor(Number(Player.getZ())), dx: -PROBE_RADIUS, out: [] };
        }
        if (p.wait > 0) {
            p.wait--;
            return;
        }
        if (p.dx > PROBE_RADIUS) return;
        for (let dz = -PROBE_RADIUS; dz <= PROBE_RADIUS; dz++) probeColumn(p.x + p.dx, p.z + dz, p.y - 25, p.y + 15, p.out);
        p.dx++;
        if (p.dx > PROBE_RADIUS) {
            FileLib.write('Canorus/dumps', 'divan_probe.json', JSON.stringify({ at: [p.x, p.y, p.z], quartz: p.out }));
            this.message('&eThe finder missed the Mines of Divan. Saved ' + p.out.length + ' quartz blocks to dumps/divan_probe.json');
        }
    }

    // Said once per spot, so it is clear whether the finder has seen a structure at all.
    _announce(e) {
        const key = e.name + Math.round(e.x) + ',' + Math.round(e.z);
        if (this._announced.has(key)) return;
        this._announced.add(key);
        this.message('&aFound &f' + e.name + ' &aat &f' + Math.floor(e.x) + ', ' + Math.floor(e.y) + ', ' + Math.floor(e.z));
    }

    _render() {
        if (!isWorldReady() || this._entries.length === 0) return;
        this._entries.forEach((e) => {
            const rgb = [Number(e.color.getR()), Number(e.color.getG()), Number(e.color.getB())];
            EliteVisuals.drawGlowBox([e.pos], 1.5, 1.5, 1.5, { overrideRgb: rgb, lineWidth: 2.0, esp: true });
            if (this.showTracers) EliteVisuals.drawGlowTracers([e.pos], { overrideRgb: rgb, lineWidth: 1.5, esp: true });
            const dist = Math.hypot(e.x - Number(Player.getX()), e.y - Number(Player.getY()), e.z - Number(Player.getZ()));
            Render3D.drawTexts([e.name + ' · ' + Math.round(dist) + 'm'], [new MCVec3(e.x, e.y + 1.6, e.z)], 1.0, true, true, true);
        });
    }
}

export const StructureESP = new StructureESPModule();
