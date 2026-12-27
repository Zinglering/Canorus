// V6 GlaciteMapCache: passively caches static Glacite Tunnels chunk geometry (Y = 96..176)
// into the Rust canorus-compute sidecar and persists to Canorus/data/glacite_map.bin so Etherwarp can
// route seamlessly across unloaded chunks (e.g. Base Camp -> distant Onyx/Peridot/Citrine veins).

import {
    JavaFile,
    MCBlockPos,
    getMinecraft,
    getRawWorld,
    isAirBlock,
    isWorldReady
} from '../core/Compat';
import { v6Log } from '../core/Lifecycle';
import { createResourceTracker } from '../core/Resources';
import { ComputeBridge } from './ComputeBridge';
import { WorldInfo } from './WorldInfo';

const Y_MIN = 96;
const Y_SIZE = 80; // Y in [96, 176)
const CHUNK_BYTES = (16 * 16 * Y_SIZE) / 8; // 2560 bytes
const HEX_DIGITS = '0123456789abcdef';
const FULL_CACHE_CHUNK_COUNT = 200; // Glacite Tunnels is already fully mapped above 200 chunks — zero tick overhead!

// Mineable ore/gemstone blocks are dynamic (get mined & respawn) — exclude them from static terrain cache
const DYNAMIC_MINEABLE_REGS = new Set([
    'minecraft:packed_ice',
    'minecraft:terracotta',
    'minecraft:brown_terracotta',
    'minecraft:smooth_red_sandstone',
    'minecraft:clay',
    'minecraft:cobblestone',
    'minecraft:infested_cobblestone',
    'minecraft:green_stained_glass',
    'minecraft:green_stained_glass_pane',
    'minecraft:blue_stained_glass',
    'minecraft:blue_stained_glass_pane',
    'minecraft:black_stained_glass',
    'minecraft:black_stained_glass_pane',
    'minecraft:brown_stained_glass',
    'minecraft:brown_stained_glass_pane',
]);

const VALID_SUBAREAS = new Set(['Glacite Tunnels', 'Dwarven Base Camp', 'Great Glacite Lake']);

function resolveCachePath() {
    try {
        const f = new JavaFile(getMinecraft().gameDirectory, 'config/ChatTriggers/modules/Canorus/data/glacite_map.bin');
        return String(f.getAbsolutePath());
    } catch (error) {
        return '';
    }
}

function getBlockRegName(world, pos) {
    try {
        const b = World.getBlockAt(pos.getX(), pos.getY(), pos.getZ());
        const t = b ? b.type : null;
        return t && typeof t.getRegistryName === 'function' ? String(t.getRegistryName() || '').toLowerCase() : '';
    } catch (error) {
        return '';
    }
}

function encodeChunkSlice(world, cx, cz, lz, bytes) {
    const baseX = cx * 16;
    const z = cz * 16 + lz;
    let nonEmpty = 0;
    for (let ly = 0; ly < Y_SIZE; ly++) {
        const y = Y_MIN + ly;
        for (let lx = 0; lx < 16; lx++) {
            const x = baseX + lx;
            let solid = false;
            try {
                const pos = new MCBlockPos(x, y, z);
                const state = world.getBlockState(pos);
                if (state && !isAirBlock(state)) {
                    const shape = state.getCollisionShape(world, pos);
                    if (shape && !shape.isEmpty()) {
                        solid = true;
                    }
                }
            } catch (error) {}

            if (solid) {
                const idx = (ly << 8) | (lz << 4) | lx;
                bytes[idx >> 3] |= 1 << (idx & 7);
                nonEmpty++;
            }
        }
    }
    return nonEmpty;
}

function bytesToHex(bytes) {
    const hexChars = new Array(CHUNK_BYTES * 2);
    for (let i = 0; i < CHUNK_BYTES; i++) {
        const v = bytes[i];
        hexChars[i * 2] = HEX_DIGITS[(v >> 4) & 0xf];
        hexChars[i * 2 + 1] = HEX_DIGITS[v & 0xf];
    }
    return hexChars.join('');
}

class GlaciteMapCacheService {
    constructor() {
        this._cachePath = resolveCachePath();
        this._recordedChunks = new Set();
        this._dirtyChunks = 0;
        this._tickCounter = 0;
        this._loadedFromDisk = false;
        this._stats = { chunks: 0, landings: 0 };
        this._activeScan = null;

        this._resources = createResourceTracker('GlaciteMapCache');
        this._resources.on('tick', () => this._onTick());
        this._resources.on('worldUnload', () => {
            this._activeScan = null;
            this.saveIfDirty();
        });
        this._resources.onCleanup(() => {
            this._activeScan = null;
            this.saveIfDirty();
        });
        this._resources.activate();

        this._ensureLoaded();
    }

    _ensureLoaded() {
        if (this._loadedFromDisk || !ComputeBridge.isConnected() || !this._cachePath) return;
        this._loadedFromDisk = true;
        const res = ComputeBridge.glaciteLoadSync(this._cachePath);
        if (res) {
            this._stats = { chunks: res.chunks, landings: res.landings };
            if (res.loaded > 0) {
                v6Log('GlaciteMapCache', 'loaded chunks=' + res.chunks + ' landings=' + res.landings);
            }
        }
    }

    isInGlaciteMap() {
        if (!isWorldReady()) return false;
        const area = String(WorldInfo.getArea() || '').trim();
        const sub = String(WorldInfo.getSubArea() || '').trim();
        if (area === 'Glacite Tunnels' || VALID_SUBAREAS.has(sub)) return true;
        return area === 'Dwarven Mines' && Number(Player.getZ()) >= 175;
    }

    _onTick() {
        if (!ComputeBridge.isConnected()) return;
        this._ensureLoaded();
        // Once the static Glacite Tunnels map is cached on disk (>=200 chunks), do ZERO block scanning!
        if (this._stats.chunks >= FULL_CACHE_CHUNK_COUNT) {
            this._activeScan = null;
            return;
        }
        if (!this.isInGlaciteMap()) {
            this._activeScan = null;
            return;
        }

        const world = getRawWorld();
        if (!world) return;

        // Time-slice chunk encoding: only 1/16th of a chunk (1 Z-slice) every 2 ticks so FPS never drops
        this._tickCounter++;
        if (this._tickCounter % 2 !== 0) return;

        if (!this._activeScan) {
            const pcx = Math.floor(Number(Player.getX()) / 16);
            const pcz = Math.floor(Number(Player.getZ()) / 16);
            let targetCx = null;
            let targetCz = null;
            let bestDist = Infinity;

            for (let dcx = -2; dcx <= 2; dcx++) {
                for (let dcz = -2; dcz <= 2; dcz++) {
                    const cx = pcx + dcx;
                    const cz = pcz + dcz;
                    if (cz < 11 || cz > 32 || cx < -12 || cx > 12) continue;
                    const key = cx + ',' + cz;
                    if (this._recordedChunks.has(key)) continue;
                    const d = dcx * dcx + dcz * dcz;
                    if (d < bestDist) {
                        bestDist = d;
                        targetCx = cx;
                        targetCz = cz;
                    }
                }
            }
            if (targetCx === null) return;
            this._recordedChunks.add(targetCx + ',' + targetCz);
            const bytes = new Array(CHUNK_BYTES);
            for (let i = 0; i < CHUNK_BYTES; i++) bytes[i] = 0;
            this._activeScan = { cx: targetCx, cz: targetCz, lz: 0, bytes, nonEmpty: 0 };
        }

        const scan = this._activeScan;
        scan.nonEmpty += encodeChunkSlice(world, scan.cx, scan.cz, scan.lz, scan.bytes);
        scan.lz++;

        if (scan.lz >= 16) {
            this._activeScan = null;
            if (scan.nonEmpty > 0) {
                const hex = bytesToHex(scan.bytes);
                const res = ComputeBridge.glacitePutChunkSync(scan.cx, scan.cz, hex);
                if (res) {
                    this._stats = res;
                    this._dirtyChunks++;
                    if (this._dirtyChunks >= 8) {
                        this.saveIfDirty();
                    }
                }
            }
        }
    }

    saveIfDirty() {
        if (this._dirtyChunks <= 0 || !ComputeBridge.isConnected() || !this._cachePath) return false;
        const ok = ComputeBridge.glaciteSaveSync(this._cachePath);
        if (ok) {
            v6Log('GlaciteMapCache', 'saved chunks=' + this._stats.chunks + ' landings=' + this._stats.landings);
            this._dirtyChunks = 0;
        }
        return ok;
    }

    getStats() {
        return { chunks: this._stats.chunks, landings: this._stats.landings };
    }

    // Non-blocking solve: returns a ticket for pollEtherwarp, or null when the EXE can't help here.
    startEtherwarp(goals, eyeHeight, opts) {
        if (!ComputeBridge.isConnected() || !this.isInGlaciteMap()) return null;
        this._ensureLoaded();
        if (this._stats.chunks === 0) return null;
        const src = { x: Number(Player.getX()), y: Number(Player.getY()), z: Number(Player.getZ()) };
        return ComputeBridge.startEtherwarpSolve(src, eyeHeight || 1.27, goals, opts);
    }

    pollEtherwarp(ticket) {
        return ComputeBridge.pollEtherwarpSolve(ticket);
    }

    solveEtherwarp(goals, eyeHeight, opts) {
        if (!ComputeBridge.isConnected() || !this.isInGlaciteMap()) return null;
        this._ensureLoaded();
        if (this._stats.chunks === 0) {
            this._stats = ComputeBridge.glaciteStatsSync();
            if (this._stats.chunks === 0) return null;
        }
        const src = {
            x: Number(Player.getX()),
            y: Number(Player.getY()),
            z: Number(Player.getZ()),
        };
        const list = Array.isArray(goals) ? goals : [goals];
        const res = ComputeBridge.glaciteSolveEtherwarpSync(src, eyeHeight || 1.27, list, opts || { maxRange: 60.5, maxHops: 5 });
        if (!res || !Array.isArray(res.path) || res.path.length === 0) return null;
        v6Log('GlaciteMapCache', 'rust ew solved hops=' + res.path.length + ' chunks=' + this._stats.chunks);
        return res;
    }
}

export const GlaciteMapCache = new GlaciteMapCacheService();
