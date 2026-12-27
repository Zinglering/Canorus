// V6 ComputeBridge: persistent stdin/stdout pipe bridge to the native Rust canorus-compute sidecar.
// Auto-spawns on boot, auto-terminates on gameUnload (/ct reload), and falls back transparently to JS if unavailable.
// The program is not part of this repo: Windows downloads the latest release, other systems build it with cargo.

import {
    JavaBufferedReader,
    JavaBufferedWriter,
    JavaFile,
    JavaFiles,
    JavaInputStreamReader,
    JavaOutputStreamWriter,
    JavaProcessBuilder,
    JavaStandardCharsets,
    JavaStandardCopyOption,
    JavaSystem,
    JavaURL,
    getMinecraft,
    isWindows
} from '../core/Compat';
import { executeAsync, scheduleMain } from '../core/Concurrency';
import { createResourceTracker } from '../core/Resources';

const REPO_URL = 'https://github.com/brennenx/canorus-compute';
const BINARY_DIR = 'config/ChatTriggers/modules/Canorus/native/canorus-compute';

function resolveBinaryFile() {
    const exeName = isWindows ? 'canorus-compute.exe' : 'canorus-compute';
    const base = new JavaFile(getMinecraft().gameDirectory, BINARY_DIR);
    const direct = new JavaFile(base, exeName);
    if (direct.exists() && direct.isFile()) return direct;
    const release = new JavaFile(base, 'target/release/' + exeName);
    if (release.exists() && release.isFile()) return release;
    return null;
}

// Runs on a worker thread. The .part file keeps a broken download from being taken for the program.
function downloadBinary() {
    const dir = new JavaFile(getMinecraft().gameDirectory, BINARY_DIR);
    dir.mkdirs();
    const part = new JavaFile(dir, 'canorus-compute.exe.part');
    const conn = new JavaURL(REPO_URL + '/releases/latest/download/canorus-compute.exe').openConnection();
    conn.setConnectTimeout(15000);
    conn.setReadTimeout(30000);
    conn.setRequestProperty('User-Agent', 'Canorus');
    const code = Number(conn.getResponseCode());
    if (code !== 200) throw new Error('HTTP ' + code);
    const input = conn.getInputStream();
    try {
        JavaFiles.copy(input, part.toPath(), JavaStandardCopyOption.REPLACE_EXISTING);
    } finally {
        input.close();
    }
    const expected = Number(conn.getContentLengthLong());
    if (expected > 0 && Number(part.length()) !== expected) throw new Error('the download was cut short');
    JavaFiles.move(part.toPath(), new JavaFile(dir, 'canorus-compute.exe').toPath(), JavaStandardCopyOption.REPLACE_EXISTING);
}

class ComputeBridgeImpl {
    constructor() {
        this._proc = null;
        this._writer = null;
        this._reader = null;
        this._connected = false;
        this._binaryPath = '';
        this._ops = 0;
        this._totalUs = 0;
        this._lastUs = 0;
        this._lastError = '';
        this._downloading = false;
        this._notices = [];

        this._resources = createResourceTracker('V6ComputeBridge');
        // The module loads at the title screen, where chat messages would be lost.
        this._resources.on('tick', () => {
            if (this._notices.length > 0 && World.isLoaded()) ChatLib.chat('&6[Canorus] ' + this._notices.shift());
        });
        this._resources.onCleanup(() => this.shutdown());
        this._resources.activate();

        this.start();
    }

    isConnected() {
        if (!this._connected || !this._proc) return false;
        try {
            if (!this._proc.isAlive()) {
                this._connected = false;
                return false;
            }
            return true;
        } catch (error) {
            this._connected = false;
            return false;
        }
    }

    getTelemetry() {
        return {
            connected: this.isConnected(),
            ops: this._ops,
            avgUs: this._ops > 0 ? Math.round(this._totalUs / this._ops) : 0,
            lastUs: this._lastUs,
            binaryPath: this._binaryPath,
            lastError: this._lastError,
        };
    }

    start() {
        this.shutdown();
        const bin = resolveBinaryFile();
        if (!bin) {
            this._getBinary();
            return false;
        }
        this._binaryPath = String(bin.getAbsolutePath());

        try {
            const pb = new JavaProcessBuilder([this._binaryPath]);
            pb.redirectErrorStream(false);
            try {
                // Discard child stderr so an unread OS stderr buffer can never deadlock canorus-compute
                pb.redirectError(JavaProcessBuilder.Redirect.DISCARD);
            } catch (redirErr) {}
            const proc = pb.start();
            const writer = new JavaBufferedWriter(new JavaOutputStreamWriter(proc.getOutputStream(), JavaStandardCharsets.UTF_8));
            const reader = new JavaBufferedReader(new JavaInputStreamReader(proc.getInputStream(), JavaStandardCharsets.UTF_8));

            this._proc = proc;
            this._writer = writer;
            this._reader = reader;
            this._connected = true;

            const pong = this._sendRaw('PING');
            if (pong !== 'PONG') {
                this._lastError = 'Handshake failed: ' + String(pong);
                this.shutdown();
                return false;
            }
            this._lastError = '';
            return true;
        } catch (error) {
            this._lastError = String(error && error.message ? error.message : error);
            this.shutdown();
            return false;
        }
    }

    _getBinary() {
        if (!isWindows) {
            this._lastError = 'canorus-compute is not built';
            this._notices.push('&eThe Rust helper has no ready-made build for your system, so you need to build it yourself. Install Rust (https://rustup.rs) and run:');
            this._notices.push('&fgit clone ' + REPO_URL + ' "' + new JavaFile(getMinecraft().gameDirectory, BINARY_DIR).getAbsolutePath() + '"');
            this._notices.push('&fcargo build --release &7(inside that folder), then &f/oss compute restart');
            return;
        }
        this._lastError = 'still downloading';
        if (this._downloading) return;
        this._downloading = true;
        this._notices.push('&7Downloading the Rust helper...');
        const failed = (error) => {
            this._downloading = false;
            this._lastError = 'download failed: ' + String(error && error.message ? error.message : error);
            this._notices.push('&cRust helper ' + this._lastError + '. &7Try again with &f/oss compute restart');
        };
        const started = executeAsync(() => {
            downloadBinary();
            scheduleMain(() => {
                this._downloading = false;
                this._notices.push(this.start() ? '&aRust helper installed.' : '&cThe Rust helper was downloaded but did not start: ' + this._lastError);
            }, 0);
        }, failed);
        if (!started) failed('no worker thread');
    }

    shutdown() {
        this._connected = false;
        this._pending = null;
        if (this._writer) {
            try {
                this._writer.write('QUIT\n');
                this._writer.flush();
                this._writer.close();
            } catch (error) {}
            this._writer = null;
        }
        if (this._reader) {
            try {
                this._reader.close();
            } catch (error) {}
            this._reader = null;
        }
        if (this._proc) {
            try {
                this._proc.destroyForcibly();
            } catch (error) {}
            this._proc = null;
        }
    }

    _sendRaw(payload) {
        if (!this._connected || !this._writer || !this._reader) return null;
        // One pipe, replies in order: collect an outstanding async reply before asking anything else.
        if (this._pending) this._readPending();
        const t0 = Number(JavaSystem.nanoTime());
        try {
            this._writer.write(payload);
            this._writer.newLine();
            this._writer.flush();
            const line = this._reader.readLine();
            if (line === null) {
                this._connected = false;
                this._lastError = 'EOF from canorus-compute';
                return null;
            }
            const elapsedUs = Math.max(1, Math.round((Number(JavaSystem.nanoTime()) - t0) / 1000));
            this._ops++;
            this._totalUs += elapsedUs;
            this._lastUs = elapsedUs;
            return String(line);
        } catch (error) {
            this._lastError = String(error && error.message ? error.message : error);
            this.shutdown();
            return null;
        }
    }

    _readPending() {
        const ticket = this._pending;
        this._pending = null;
        try {
            ticket.line = String(this._reader.readLine());
        } catch (error) {
            this._lastError = String(error);
            ticket.line = '';
            this.shutdown();
        }
    }

    // Like glaciteSolveEtherwarpSync without blocking the game: poll the ticket each tick.
    startEtherwarpSolve(src, eyeHeight, goals, opts) {
        const command = this._etherwarpCommand(src, eyeHeight, goals, opts);
        if (!command) return null;
        if (this._pending) this._readPending();
        try {
            this._writer.write(command);
            this._writer.newLine();
            this._writer.flush();
        } catch (error) {
            this.shutdown();
            return null;
        }
        this._pending = { line: null };
        return this._pending;
    }

    // null while the EXE is still working.
    pollEtherwarpSolve(ticket) {
        try {
            if (ticket === this._pending && this._reader.ready()) this._readPending();
        } catch (error) {
            return { path: [], angles: [] };
        }
        if (ticket.line === null) return this._connected ? null : { path: [], angles: [] };
        return this._parseEtherwarp(ticket.line) || { path: [], angles: [] };
    }

    matchMobsSync(px, py, pz, maxRadius, mobs, stands) {
        if (!this.isConnected() || !Array.isArray(mobs) || mobs.length === 0) return null;
        const mobParts = [];
        for (let i = 0; i < mobs.length; i++) {
            const m = mobs[i];
            mobParts.push(m.id + ',' + m.x.toFixed(2) + ',' + m.y.toFixed(2) + ',' + m.z.toFixed(2) + ',' + (m.direct ? '1' : '0') + ',' + (m.priority || 1));
        }
        const standParts = [];
        if (Array.isArray(stands)) {
            for (let i = 0; i < stands.length; i++) {
                const s = stands[i];
                standParts.push(s.x.toFixed(2) + ',' + s.y.toFixed(2) + ',' + s.z.toFixed(2) + ',' + (s.priority || 1));
            }
        }
        const cmd = 'MATCH_MOBS\t' + px.toFixed(2) + ',' + py.toFixed(2) + ',' + pz.toFixed(2) + ',' + maxRadius.toFixed(1) + '\t' + mobParts.join(';') + '\t' + standParts.join(';');
        const resp = this._sendRaw(cmd);
        if (!resp || !resp.startsWith('OK\t')) return null;

        const body = resp.slice(3);
        if (!body) return [];
        const items = body.split(';');
        const out = [];
        for (let i = 0; i < items.length; i++) {
            const f = items[i].split(',');
            if (f.length < 3) continue;
            out.push({ id: Number(f[0]), distSq: Number(f[1]), priority: Number(f[2]) });
        }
        return out;
    }

    computeSplineSync(nodes, tolerance, minInt, maxInt) {
        if (!this.isConnected() || !Array.isArray(nodes) || nodes.length < 2) return null;
        const ptParts = [];
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            const x = Number(n.x !== undefined ? n.x : n[0]);
            const y = Number(n.y !== undefined ? n.y : n[1]);
            const z = Number(n.z !== undefined ? n.z : n[2]);
            ptParts.push(x.toFixed(2) + ',' + y.toFixed(2) + ',' + z.toFixed(2));
        }
        const tol = Number.isFinite(tolerance) ? tolerance : 4.0;
        const mi = Number.isFinite(minInt) ? minInt : 1.2;
        const ma = Number.isFinite(maxInt) ? maxInt : 8.0;
        const resp = this._sendRaw('SPLINE\t' + tol + ',' + mi + ',' + ma + '\t' + ptParts.join(';'));
        if (!resp || !resp.startsWith('OK\t')) return null;

        const segs = resp.split('\t');
        const parsePts = (str) => {
            const arr = [];
            if (!str) return arr;
            const toks = str.split(';');
            for (let i = 0; i < toks.length; i++) {
                const c = toks[i].split(',');
                if (c.length < 3) continue;
                arr.push({ x: Number(c[0]), y: Number(c[1]), z: Number(c[2]) });
            }
            return arr;
        };
        return {
            spline: parsePts(segs[1] || ''),
            lookPoints: parsePts(segs[2] || ''),
        };
    }

    optimizeRouteSync(waypoints, isLoop) {
        if (!this.isConnected() || !Array.isArray(waypoints) || waypoints.length < 3) return null;
        const pts = [];
        for (let i = 0; i < waypoints.length; i++) {
            const w = waypoints[i];
            pts.push(Number(w.x).toFixed(2) + ',' + Number(w.y).toFixed(2) + ',' + Number(w.z).toFixed(2));
        }
        const resp = this._sendRaw('TSP\t' + (isLoop ? '1' : '0') + '\t' + pts.join(';'));
        if (!resp || !resp.startsWith('OK\t')) return null;

        const segs = resp.split('\t');
        const idxStrs = (segs[1] || '').split(',');
        const order = [];
        for (let i = 0; i < idxStrs.length; i++) {
            const idx = Number(idxStrs[i]);
            if (Number.isFinite(idx)) order.push(idx);
        }
        const lens = (segs[2] || '0,0').split(',');
        return {
            order,
            beforeLen: Number(lens[0] || 0),
            afterLen: Number(lens[1] || 0),
        };
    }

    rankBlocksSync(ex, ey, ez, reach, blocks) {
        if (!this.isConnected() || !Array.isArray(blocks) || blocks.length === 0) return null;
        const pts = [];
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            pts.push(b.x + ',' + b.y + ',' + b.z);
        }
        const resp = this._sendRaw('RANK_BLOCKS\t' + ex.toFixed(2) + ',' + ey.toFixed(2) + ',' + ez.toFixed(2) + ',' + reach.toFixed(2) + '\t' + pts.join(';'));
        if (!resp || !resp.startsWith('OK\t')) return null;

        const body = resp.slice(3);
        if (!body) return [];
        const toks = body.split(';');
        const out = [];
        for (let i = 0; i < toks.length; i++) {
            const f = toks[i].split(',');
            if (f.length < 4) continue;
            out.push({ x: Number(f[0]), y: Number(f[1]), z: Number(f[2]), score: Number(f[3]) });
        }
        return out;
    }

    optimizeBzNpcSync(purse, maxOrders, openOrders, maxOrderItems, npcRemaining, candidates, opts) {
        if (!this.isConnected() || !Array.isArray(candidates) || candidates.length === 0) return null;
        const cfg = opts || {};
        const minMarginPct = Number.isFinite(cfg.minMarginPct) ? Math.max(0.5, Math.min(40, Number(cfg.minMarginPct))) : 0.6;
        const capOpt = cfg.optimizeNpcCap !== false ? '1' : '0';
        const rows = [];
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            rows.push(
                i +
                    ',' +
                    Number(c.npcPrice || 0).toFixed(2) +
                    ',' +
                    Number(c.topBuy || 0).toFixed(2) +
                    ',' +
                    Number(c.secondBuy || c.topBuy || 0).toFixed(2) +
                    ',' +
                    Number(c.sellWeek || 0).toFixed(1) +
                    ',' +
                    Number(c.sellVolume || 0).toFixed(1) +
                    ',' +
                    Math.max(1, Math.floor(Number(c.buyOrders || 1))) +
                    ',' +
                    (c.isRefill ? '1' : '0')
            );
        }
        const header =
            Math.max(0, Number(purse || 0)).toFixed(0) +
            ',' +
            Math.max(1, Math.floor(Number(maxOrders || 14))) +
            ',' +
            Math.max(0, Math.floor(Number(openOrders || 0))) +
            ',' +
            Math.max(1, Math.floor(Number(maxOrderItems || 4096))) +
            ',' +
            Math.max(0, Number(npcRemaining || 490000000)).toFixed(0) +
            ',' +
            minMarginPct.toFixed(2) +
            ',' +
            capOpt;

        const resp = this._sendRaw('OPTIMIZE_BZ_NPC\t' + header + '\t' + rows.join(';'));
        if (!resp || !resp.startsWith('OK\t')) return null;

        const segs = resp.split('\t');
        const body = segs[1] || '';
        const summary = (segs[2] || '0,0').split(',');
        const orders = [];
        if (body) {
            const toks = body.split(';');
            for (let i = 0; i < toks.length; i++) {
                const f = toks[i].split(',');
                if (f.length < 6) continue;
                const idx = Math.floor(Number(f[0]));
                if (idx < 0 || idx >= candidates.length) continue;
                orders.push({
                    idx,
                    qty: Math.max(1, Math.floor(Number(f[1]))),
                    orderPrice: Number(f[2]),
                    estProfit: Number(f[3]),
                    estProfitHr: Number(f[4]),
                    roiPct: Number(f[5]),
                });
            }
        }
        return {
            orders,
            totalSpend: Number(summary[0] || 0),
            totalEstProfitHr: Number(summary[1] || 0),
        };
    }

    planHybridEtherwarpSync(nodes, edges, maxWarps, maxWarpDist, minSkipNodes, warpCostEquiv) {
        if (!this.isConnected() || !Array.isArray(nodes) || nodes.length < 6 || !Array.isArray(edges) || edges.length === 0) {
            return null;
        }
        const nodeParts = [];
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            nodeParts.push(Math.floor(Number(n.x)) + ',' + Math.floor(Number(n.y)) + ',' + Math.floor(Number(n.z)));
        }
        const edgeParts = [];
        for (let i = 0; i < edges.length; i++) {
            const e = edges[i];
            edgeParts.push(Math.floor(Number(e.u)) + ',' + Math.floor(Number(e.v)));
        }
        const hdr =
            Math.max(1, Math.min(3, Math.floor(Number(maxWarps || 2)))) +
            ',' +
            Math.max(8, Math.min(61, Number(maxWarpDist || 56))).toFixed(1) +
            ',' +
            Math.max(3, Math.min(60, Math.floor(Number(minSkipNodes || 10)))) +
            ',' +
            Math.max(2, Math.min(25, Number(warpCostEquiv || 6.5))).toFixed(1);

        const resp = this._sendRaw('PLAN_HYBRID_EW\t' + hdr + '\t' + nodeParts.join(';') + '\t' + edgeParts.join(';'));
        if (!resp || !resp.startsWith('OK\t')) return null;

        const segs = resp.split('\t');
        const body = segs[1] || '';
        const saved = Number(segs[2] || 0);
        const warps = [];
        if (body) {
            const toks = body.split(';');
            for (let i = 0; i < toks.length; i++) {
                const pair = toks[i].split(',');
                if (pair.length < 2) continue;
                const u = Math.floor(Number(pair[0]));
                const v = Math.floor(Number(pair[1]));
                if (u >= 0 && v > u && v < nodes.length) {
                    warps.push({ fromIdx: u, toIdx: v });
                }
            }
        }
        return { warps, savedBlocks: saved };
    }

    glaciteLoadSync(filePath) {
        if (!this.isConnected() || !filePath) return null;
        const resp = this._sendRaw('GLACITE_LOAD\t' + String(filePath));
        if (!resp || !resp.startsWith('OK\t')) return null;
        const f = resp.slice(3).split(',');
        return {
            loaded: Math.floor(Number(f[0] || 0)),
            chunks: Math.floor(Number(f[1] || 0)),
            landings: Math.floor(Number(f[2] || 0)),
        };
    }

    glaciteSaveSync(filePath) {
        if (!this.isConnected() || !filePath) return false;
        const resp = this._sendRaw('GLACITE_SAVE\t' + String(filePath));
        return !!(resp && resp.startsWith('OK\t'));
    }

    glacitePutChunkSync(cx, cz, hexBits) {
        if (!this.isConnected() || !hexBits) return null;
        const resp = this._sendRaw('GLACITE_PUT_CHUNK\t' + Math.floor(cx) + ',' + Math.floor(cz) + '\t' + hexBits);
        if (!resp || !resp.startsWith('OK\t')) return null;
        const f = resp.slice(3).split(',');
        return {
            chunks: Math.floor(Number(f[0] || 0)),
            landings: Math.floor(Number(f[1] || 0)),
        };
    }

    glaciteStatsSync() {
        if (!this.isConnected()) return { chunks: 0, landings: 0 };
        const resp = this._sendRaw('GLACITE_STATS');
        if (!resp || !resp.startsWith('OK\t')) return { chunks: 0, landings: 0 };
        const f = resp.slice(3).split(',');
        return {
            chunks: Math.floor(Number(f[0] || 0)),
            landings: Math.floor(Number(f[1] || 0)),
        };
    }

    glaciteSolveEtherwarpSync(src, eyeHeight, goals, opts) {
        const command = this._etherwarpCommand(src, eyeHeight, goals, opts);
        return command ? this._parseEtherwarp(this._sendRaw(command)) : null;
    }

    _etherwarpCommand(src, eyeHeight, goals, opts) {
        if (!this.isConnected() || !src || !Array.isArray(goals) || goals.length === 0) return null;
        const cfg = opts || {};
        const maxRange = Number.isFinite(cfg.maxRange) ? Math.max(10, Math.min(61, Number(cfg.maxRange))) : 60.5;
        const maxHops = Number.isFinite(cfg.maxHops) ? Math.max(1, Math.min(16, Math.floor(Number(cfg.maxHops)))) : 5;
        const hdr =
            Number(src.x).toFixed(3) +
            ',' +
            Number(src.y).toFixed(3) +
            ',' +
            Number(src.z).toFixed(3) +
            ',' +
            Number(eyeHeight || 1.27).toFixed(3) +
            ',' +
            maxRange.toFixed(1) +
            ',' +
            maxHops;
        const goalParts = [];
        for (let i = 0; i < goals.length; i++) {
            const g = goals[i];
            if (!g) continue;
            const gx = Math.floor(Array.isArray(g) ? Number(g[0]) : Number(g.x));
            const gy = Math.floor(Array.isArray(g) ? Number(g[1]) : Number(g.y));
            const gz = Math.floor(Array.isArray(g) ? Number(g[2]) : Number(g.z));
            if (Number.isFinite(gx) && Number.isFinite(gy) && Number.isFinite(gz)) {
                goalParts.push(gx + ',' + gy + ',' + gz);
            }
        }
        if (goalParts.length === 0) return null;
        return 'GLACITE_EW_SOLVE\t' + hdr + '\t' + goalParts.join(';');
    }

    _parseEtherwarp(resp) {
        if (!resp || !resp.startsWith('OK\t')) return null;
        const body = resp.slice(3);
        if (!body) return { path: [], angles: [] };
        const path = [];
        const angles = [];
        const toks = body.split(';');
        for (let i = 0; i < toks.length; i++) {
            const f = toks[i].split(',');
            if (f.length < 5) continue;
            const x = Math.floor(Number(f[0]));
            const y = Math.floor(Number(f[1]));
            const z = Math.floor(Number(f[2]));
            const yaw = Number(f[3]);
            const pitch = Number(f[4]);
            if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(yaw) && Number.isFinite(pitch)) {
                path.push({ x, y, z });
                angles.push({ yaw, pitch });
            }
        }
        return { path, angles };
    }

    computeFlipsSync() {
        if (!this.isConnected()) return null;
        const cfgDir = new JavaFile(getMinecraft().gameDirectory, 'config/ChatTriggers/modules/CanorusConfig');
        const bzPath = String(new JavaFile(cfgDir, 'croesus_bz.json').getAbsolutePath());
        const binPath = String(new JavaFile(cfgDir, 'croesus_bin.json').getAbsolutePath());
        const itemsPath = String(new JavaFile(cfgDir, 'croesus_items.json').getAbsolutePath());
        const resp = this._sendRaw('COMPUTE_FLIPS\t' + bzPath + '\t' + binPath + '\t' + itemsPath);
        if (!resp || !resp.startsWith('OK\t')) return null;
        try {
            return JSON.parse(resp.slice(3));
        } catch (error) {
            return null;
        }
    }

    computeBookFlipsSync(opts) {
        if (!this.isConnected()) return null;
        const cfg = opts || {};
        const cfgDir = new JavaFile(getMinecraft().gameDirectory, 'config/ChatTriggers/modules/CanorusConfig');
        const bzPath = String(new JavaFile(cfgDir, 'croesus_bz.json').getAbsolutePath());
        const itemsPath = String(new JavaFile(cfgDir, 'croesus_items.json').getAbsolutePath());
        const purse = Number.isFinite(cfg.purse) ? Math.max(0, Number(cfg.purse)) : 10000000;
        const maxOrders = Number.isFinite(cfg.maxOrders) ? Math.max(1, Math.min(14, Math.floor(Number(cfg.maxOrders)))) : 6;
        const minRoi = Number.isFinite(cfg.minRoi) ? Number(cfg.minRoi) : 2.0;
        const minProfit = Number.isFinite(cfg.minProfit) ? Number(cfg.minProfit) : 5000;
        const share = Number.isFinite(cfg.marketShare) ? Number(cfg.marketShare) : 0.35;
        const remDailySell = Number.isFinite(cfg.remainingDailySell) ? Math.max(0, Number(cfg.remainingDailySell)) : 500000000;
        const capWeight = Number.isFinite(cfg.capOptWeight) ? Math.max(0, Math.min(2, Number(cfg.capOptWeight))) : 1.0;
        const paramStr =
            purse.toFixed(0) +
            ',' +
            maxOrders +
            ',' +
            minRoi.toFixed(2) +
            ',' +
            minProfit.toFixed(0) +
            ',' +
            share.toFixed(2) +
            ',' +
            remDailySell.toFixed(0) +
            ',' +
            capWeight.toFixed(2);
        const resp = this._sendRaw('COMPUTE_BOOK_FLIPS\t' + bzPath + '\t' + itemsPath + '\t' + paramStr);
        if (!resp || !resp.startsWith('OK\t')) return null;
        try {
            return JSON.parse(resp.slice(3));
        } catch (error) {
            return null;
        }
    }
}

export const ComputeBridge = new ComputeBridgeImpl();
