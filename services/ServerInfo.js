// V6 ServerInfo: Netty-safe TPS & ping tracking via PacketInbox (capturing nanoTime on arrival),
// bounded 5s timeout on pending ping requests, and full worldUnload/worldLoad resets.

import {
    ClientboundAwardStatsPacket,
    ClientboundLoginPacket,
    ClientboundPingPacket,
    JavaSystem,
    isWorldReady,
    sendStatsRequestPacket,
    toSignedColor
} from '../core/Compat';
import { createResourceTracker } from '../core/Resources';

const TPS_WINDOW_SIZE = 40;
const TPS_TRIM_FRACTION = 0.25;
const TPS_EMA_ALPHA = 0.2;
const MAX_PING_HISTORY = 20;
const JITTER_CAP_MS = 10;
const PING_TIMEOUT_MS = 5000;

class ServerInfoService {
    constructor() {
        this._lastTpsNano = 0;
        this._lastPingPacketMs = 0;
        this._currentTps = 20;
        this._displayedTps = 20;
        this._tpsSamples = [];
        this._pingSamples = [];
        this._waitingForPing = false;
        this._pingStartNano = 0;
        this._pingSentAtMs = 0;
        this._averagePing = 0;
        this._minimumPing = Infinity;

        this._resources = createResourceTracker('ServerInfo');

        this._resources.on('worldUnload', () => this.reset());
        this._resources.on('worldLoad', () => this.reset());

        this._resources.packetInbox(
            ClientboundPingPacket,
            () => JavaSystem.nanoTime(),
            (nanoTime) => this._recordTpsSample(nanoTime)
        );

        this._resources.packetInbox(
            ClientboundAwardStatsPacket,
            () => JavaSystem.nanoTime(),
            (nanoTime) => this._resolvePingSample(nanoTime)
        );

        this._resources.packetInbox(
            ClientboundLoginPacket,
            () => true,
            () => {
                this._waitingForPing = false;
            }
        );

        this._resources.on('step', () => this._requestPing(), { delay: 1 });
        this._resources.activate();
    }

    reset() {
        this._lastTpsNano = 0;
        this._lastPingPacketMs = 0;
        this._currentTps = 20;
        this._displayedTps = 20;
        this._tpsSamples = [];
        this._pingSamples = [];
        this._waitingForPing = false;
        this._pingStartNano = 0;
        this._pingSentAtMs = 0;
        this._averagePing = 0;
        this._minimumPing = Infinity;
    }

    _pushSample(list, value, maxSize) {
        list.push(value);
        if (list.length > maxSize) list.shift();
    }

    _averageTps() {
        const len = this._tpsSamples.length;
        if (len === 0) return this._currentTps;
        const trim = Math.min(Math.floor(len * TPS_TRIM_FRACTION), Math.floor((len - 1) / 2));
        const sorted = trim > 0 ? this._tpsSamples.slice().sort((a, b) => a - b).slice(trim, len - trim) : this._tpsSamples;
        let sum = 0;
        for (let i = 0; i < sorted.length; i++) sum += sorted[i];
        return sum / sorted.length;
    }

    _estimateJitter() {
        if (this._pingSamples.length === 0 || !Number.isFinite(this._minimumPing)) return 0;
        const sorted = this._pingSamples.slice().sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        const base = Math.min(this._minimumPing, sorted[0]);
        return Math.min(Math.max(0, (median - base) / 2), JITTER_CAP_MS);
    }

    _normalizeTps(value) {
        const n = Number(value);
        const clamped = Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 20;
        return Number.parseFloat(clamped.toFixed(2));
    }

    _recordTpsSample(nowNano) {
        this._lastPingPacketMs = Date.now();
        if (this._lastTpsNano > 0) {
            const elapsedMs = Math.max(1, (nowNano - this._lastTpsNano) / 1000000 - this._estimateJitter());
            this._pushSample(this._tpsSamples, Math.min(20, 1000 / elapsedMs), TPS_WINDOW_SIZE);
            this._currentTps += (this._averageTps() - this._currentTps) * TPS_EMA_ALPHA;
            this._displayedTps = this._normalizeTps(this._currentTps);
        }
        this._lastTpsNano = nowNano;
    }

    _requestPing() {
        if (!isWorldReady()) return;
        const nowMs = Date.now();
        if (this._waitingForPing) {
            if (nowMs - this._pingSentAtMs < PING_TIMEOUT_MS) return;
            this._waitingForPing = false;
        }
        try {
            sendStatsRequestPacket();
            this._pingStartNano = JavaSystem.nanoTime();
            this._pingSentAtMs = nowMs;
            this._waitingForPing = true;
        } catch (error) {}
    }

    _resolvePingSample(nowNano) {
        if (!this._waitingForPing) return;
        const elapsedMs = Math.max(0, (nowNano - this._pingStartNano) / 1000000);
        this._waitingForPing = false;
        this._pushSample(this._pingSamples, elapsedMs, MAX_PING_HISTORY);
        this._minimumPing = Math.min(this._minimumPing, elapsedMs);
        let sum = 0;
        for (let i = 0; i < this._pingSamples.length; i++) sum += this._pingSamples[i];
        this._averagePing = sum / this._pingSamples.length;
    }

    getPing() {
        return Math.round(this._averagePing);
    }

    getTPS() {
        return this._displayedTps;
    }

    getMsSinceLastTick() {
        return this._lastPingPacketMs > 0 ? Math.max(0, Date.now() - this._lastPingPacketMs) : 0;
    }

    isLagging(thresholdMs) {
        const limit = Number.isFinite(thresholdMs) && thresholdMs > 0 ? thresholdMs : 1200;
        return this._lastPingPacketMs > 0 && Date.now() - this._lastPingPacketMs > limit;
    }

    getSnapshot() {
        return { ping: this.getPing(), tps: this.getTPS(), lagging: this.isLagging() };
    }
}

export const ServerInfo = new ServerInfoService();

const readPing = () => ServerInfo.getPing();
const readTPS = () => ServerInfo.getTPS();

export { readPing as getPing, readTPS as getTPS };

export function getTpsColor(tps) {
    if (tps > 19.8) return toSignedColor(0xff00aa00);
    if (tps > 19) return toSignedColor(0xff55ff55);
    if (tps > 17.5) return toSignedColor(0xffffaa00);
    if (tps > 12) return toSignedColor(0xffff5555);
    return toSignedColor(0xffaa0000);
}

export function getPingColor(ping) {
    if (ping < 50) return toSignedColor(0xff55ff55);
    if (ping < 100) return toSignedColor(0xff00aa00);
    if (ping < 149) return toSignedColor(0xffffff55);
    if (ping < 249) return toSignedColor(0xffffaa00);
    return toSignedColor(0xffff5555);
}
