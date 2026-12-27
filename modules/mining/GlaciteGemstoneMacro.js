// Canorus GlaciteGemstoneMacro: Autonomous Glacite Tunnels Gemstone looping macro.
// Uses shortest walking-loop routes pre-computed from glacite_map.bin by the native Rust optimizer
// (Canorus/data/glacite_gemstone_routes.json) for Peridot, Aquamarine, Onyx, and Citrine.
// Allows slight movement while mining gemstones, manages Cold (/warp camp), Refuel, Auto Sell, and Mineshafts.

import {
    MCVec3,
    getChatEventText,
    getItemDisplayName,
    isPlayerOnGround,
    isWorldReady,
    sendServerCommand,
    useHeldItem
} from '../../core/Compat';
import { humanTicks } from '../../core/Humanize';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { HotbarController } from '../../core/Navigation';
import { FastEtherwarpService } from '../../navigation/FastEtherwarpService';
import { PathfinderService } from '../../navigation/PathfinderService';
import { DiagnosticLogger } from '../../services/DiagnosticLogger';
import { EliteVisuals } from '../../services/EliteVisuals';
import { WorldInfo } from '../../services/WorldInfo';
import { AutoSell, countOccupiedMainInvSlots } from '../other/AutoSell';
import { AutoRefuel, readDrillFuel } from './AutoRefuel';
import { GLACITE_VALID_SUBAREAS } from './GlaciteData';
import { GlaciteMineshaftMacro } from './GlaciteMineshaftMacro';
import { MiningBot, findStandableSpotsNearBlock } from './MiningBot';

const GEMSTONE_TYPES = ['Peridot', 'Aquamarine', 'Onyx', 'Citrine'];
const TRAVEL_MODES = ['Walk', 'Fast Etherwarp', 'SUPER Fast Etherwarp'];
const GEMSTONE_COLORS = {
    Peridot: [34, 197, 94],
    Aquamarine: [56, 189, 248],
    Onyx: [148, 163, 184],
    Citrine: [234, 179, 8],
};

const GEMSTONE_GLASS = { Peridot: 'green', Aquamarine: 'blue', Onyx: 'black', Citrine: 'brown' };

const STATE = {
    IDLE: 'IDLE',
    TRAVELING: 'TRAVELING',
    MINING: 'MINING',
    WAITING_COLD: 'WAITING_COLD',
    MINESHAFT: 'MINESHAFT',
    HOPPING: 'HOPPING',
};

function dist3(ax, ay, az, bx, by, bz) {
    return Math.hypot(ax - bx, ay - by, az - bz);
}

function findMiningToolSlot() {
    const inv = Player.getInventory();
    if (!inv || typeof inv.getStackInSlot !== 'function') return -1;
    const keys = ['drill', 'gauntlet', 'pickaxe', 'pickonimbus'];
    for (let slot = 0; slot < 9; slot++) {
        const name = getItemDisplayName(inv.getStackInSlot(slot)).toLowerCase();
        if (!name) continue;
        for (let k = 0; k < keys.length; k++) {
            if (name.includes(keys[k])) return slot;
        }
    }
    return -1;
}

function parseColdLevel() {
    const sb = WorldInfo.getScoreboardLines();
    for (let i = 0; i < sb.length; i++) {
        const clean = String(sb[i] || '').replace(/[^\x20-\x7E]/g, ' ');
        const m = clean.match(/Cold:\s*-?(\d+)/i);
        if (m) return Math.max(0, Number(m[1]) || 0);
    }
    const tab = WorldInfo.getTabLines();
    for (let i = 0; i < tab.length; i++) {
        const clean = String(tab[i] || '').replace(/[^\x20-\x7E]/g, ' ');
        const m = clean.match(/Cold:\s*-?(\d+)/i);
        if (m) return Math.max(0, Number(m[1]) || 0);
    }
    return 0;
}

// Gem blocks around a vein, nearest to the player first. null = not loaded yet, so it can't be judged.
function scanVeinBlocks(type, vein, stand) {
    const px = Number(Player.getX());
    const py = Number(Player.getY());
    const pz = Number(Player.getZ());
    if (dist3(px, py, pz, vein[0], vein[1], vein[2]) > 48) return null;
    // Unloaded chunks read as air, so only judge once the route's solid floor block is really there.
    const floor = World.getBlockAt(stand[0], stand[1], stand[2]);
    const floorReg = String((floor && floor.type && floor.type.getRegistryName()) || '');
    if (!floorReg || floorReg.endsWith('air')) return null;

    const glass = 'minecraft:' + GEMSTONE_GLASS[type] + '_stained_glass';
    const found = World.getBlocksInBox(
        vein[0] - 5, vein[1] - 4, vein[2] - 5,
        vein[0] + 5, vein[1] + 4, vein[2] + 5,
        [new BlockType(glass), new BlockType(glass + '_pane')]
    );
    const out = [];
    const len = !found ? 0 : typeof found.length === 'number' ? found.length : Number(found.size());
    for (let i = 0; i < len; i++) {
        const b = typeof found.length === 'number' ? found[i] : found.get(i);
        if (!b) continue;
        const x = Math.floor(b.x);
        const y = Math.floor(b.y);
        const z = Math.floor(b.z);
        out.push({ x, y, z, d: dist3(px, py + 1.62, pz, x + 0.5, y + 0.5, z + 0.5) });
    }
    return out.sort((a, b) => a.d - b.d);
}

// Seconds each real player has spent beside a route vein. True once someone has stayed long enough to be mining it.
function trackRivals(seen, players, veins) {
    const near = {};
    for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (veins.some((v) => dist3(p.x, p.y, p.z, v[0], v[1], v[2]) <= 6)) near[p.id] = true;
    }
    let found = false;
    for (const id in Object.assign({}, seen, near)) {
        // Someone walking past loses the points again; a miner standing at veins keeps building them.
        seen[id] = (seen[id] || 0) + (near[id] ? 1 : -1);
        if (seen[id] <= 0) delete seen[id];
        else if (seen[id] >= 8) found = true;
    }
    return found;
}

// Other real players in render distance (NPCs don't have version 4 UUIDs).
function listOtherPlayers() {
    const players = World.getAllPlayers();
    if (!players) return [];
    const self = String(Player.getUUID() || '');
    const isIdx = typeof players.length === 'number';
    const len = isIdx ? players.length : Number(players.size());
    const out = [];
    for (let i = 0; i < len; i++) {
        const p = isIdx ? players[i] : players.get(i);
        const uuid = p && typeof p.getUUID === 'function' ? p.getUUID() : null;
        if (!uuid || String(uuid) === self || Number(uuid.version()) !== 4) continue;
        out.push({ id: String(uuid), x: Number(p.getX()), y: Number(p.getY()), z: Number(p.getZ()) });
    }
    return out;
}

function loadRustGemstoneRoutes() {
    try {
        if (!FileLib.exists('Canorus', 'data/glacite_gemstone_routes.json')) return null;
        const raw = FileLib.read('Canorus', 'data/glacite_gemstone_routes.json');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && parsed.routes ? parsed.routes : null;
    } catch (error) {
        v6Log('GlaciteGemstone', 'failed to load glacite_gemstone_routes.json: ' + error);
        return null;
    }
}

class GlaciteGemstoneMacroModule extends ModuleBase {
    constructor() {
        super({
            name: 'Glacite Gemstone Macro',
            subcategory: 'Mining',
            description: 'Mines gemstones in the Glacite Tunnels, always taking the nearest vein worth mining.',
            tooltip: 'Peridot, Aquamarine, Onyx and Citrine. Can take mineshafts it finds on the way.',
            theme: '#22c55e',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.bindToggleKey();

        this.gemstoneType = 'Peridot';
        this.travelMode = 'Fast Etherwarp';
        this.minEtherwarpDist = 45;
        this.allowSlightMove = true;
        this.coldThreshold = 55;
        this.veinSwitchDelayMs = 350;
        this.minVeinBlocks = 4;
        this._travelTick = 0;
        this.autoEnterMineshafts = true;
        this.hopIfContested = true;
        this._rivals = {};
        this._rivalTick = 0;
        this._serverId = '';
        this.autoRefuelDrill = true;
        this.autoSellFullInv = true;
        this.renderRouteLoop = true;

        this._routes = null;
        this._activeRoute = null;
        this._veinIndex = 0;
        this._pfToken = null;
        this._ewToken = null;
        this._travelGen = 0;
        this._travelInFlight = false;
        this._pathFailCount = 0;
        this._veinScanningSince = 0;
        this._pauseTicks = 0;
        this._coldWarpAt = 0;
        this._fuelCheckTick = 0;
        this._sellCheckTick = 0;
        this._loopsCompleted = 0;

        this.addDropdown(
            'Gemstone Type',
            GEMSTONE_TYPES,
            0,
            (_i, lbl) => {
                this.gemstoneType = String(lbl || 'Peridot');
                if (this.enabled) {
                    this._selectRouteForGemstone();
                }
            },
            'Which Rust-optimized Glacite Tunnels gemstone walking loop to run.'
        );
        this.addDropdown(
            'Travel Mode',
            TRAVEL_MODES,
            1,
            (_i, lbl) => (this.travelMode = String(lbl || 'Fast Etherwarp')),
            'Walk between nearby veins, and Fast Etherwarp only for very far legs (e.g. returning from /warp camp) before walking onto the vein.'
        );
        this.addSlider(
            'Min Etherwarp Dist',
            15,
            120,
            45,
            (v) => (this.minEtherwarpDist = Math.max(15, Math.min(120, Math.floor(Number(v) || 45)))),
            'Minimum distance (blocks) before using Fast Etherwarp — veins closer than this are always walked.'
        );
        this.addToggle(
            'Allow Slight Mining Move',
            (v) => (this.allowSlightMove = !!v),
            'Allows subtle repositioning/sneaking within the vein while mining to expose and finish blocks cleanly.',
            true
        );
        this.addSlider(
            'Cold Warp Threshold',
            10,
            90,
            55,
            (v) => (this.coldThreshold = Math.max(10, Math.min(90, Math.floor(Number(v) || 55)))),
            'Warps to /warp camp to clear Cold whenever Cold exceeds this level.'
        );
        this.addSlider(
            'Vein Switch Delay (ms)',
            150,
            1500,
            350,
            (v) => (this.veinSwitchDelayMs = Math.max(150, Math.min(1500, Math.floor(Number(v) || 350)))),
            'Milliseconds with no mineable gemstone blocks before walking to the next vein.'
        );
        this.addSlider(
            'Min Vein Blocks',
            1,
            30,
            4,
            (v) => (this.minVeinBlocks = Math.max(1, Math.min(30, Math.floor(Number(v) || 4)))),
            'Veins with fewer gemstone blocks than this are skipped, checked on the way there.'
        );
        this.addToggle(
            'Auto Enter Mineshafts',
            (v) => (this.autoEnterMineshafts = !!v),
            'Pauses gemstone looping to enter spawned Glacite Mineshafts and claim Frozen Corpses automatically.',
            true
        );
        this.addToggle(
            'Hop If Contested',
            (v) => (this.hopIfContested = !!v),
            'Finds a new lobby when another player keeps standing at your gemstone veins.',
            true
        );
        this.addToggle(
            'Auto Refuel Drill',
            (v) => (this.autoRefuelDrill = !!v),
            'Automatically triggers Auto Drill Refuel when your drill runs out of fuel.',
            true
        );
        this.addToggle(
            'Auto Sell Full Inv',
            (v) => (this.autoSellFullInv = !!v),
            'Automatically triggers Auto Sell when your inventory fills up.',
            true
        );
        this.addToggle(
            'Render Route Loop',
            (v) => (this.renderRouteLoop = !!v),
            'Highlights all veins in the Rust-computed walking loop in 3D.',
            true
        );

        this.on('tick', () => this._onTick());
        this.on('chat', (ev) => this._onChat(ev));
        this.on('worldLoad', () => this._onWorldLoad());
        this.render3D(() => this._render());
    }

    _selectRouteForGemstone() {
        if (!this._routes) this._routes = loadRustGemstoneRoutes();
        const key = String(this.gemstoneType || 'Peridot').toLowerCase();
        const route = this._routes ? this._routes[key] : null;
        if (!route || !Array.isArray(route.orderedVeins) || route.orderedVeins.length === 0) {
            this._activeRoute = null;
            return false;
        }
        this._activeRoute = route;
        this._veinIndex = this._pickNearestVeinIndex(route);
        return true;
    }

    _pickNearestVeinIndex(route) {
        if (!route || !Array.isArray(route.standSpots) || route.standSpots.length === 0) return 0;
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < route.standSpots.length; i++) {
            const s = route.standSpots[i];
            const d = dist3(px, py, pz, s[0] + 0.5, s[1] + 1, s[2] + 0.5);
            if (d < bestD) {
                bestD = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    _stopSubsystems() {
        this._travelGen++;
        this._travelInFlight = false;
        if (this._pfToken) {
            try {
                PathfinderService.release(this._pfToken);
            } catch (error) {}
            this._pfToken = null;
        }
        if (this._ewToken) {
            try {
                FastEtherwarpService.release(this._ewToken);
            } catch (error) {}
            this._ewToken = null;
        }
        if (MiningBot.enabled && MiningBot.parentOwner === this.name) {
            MiningBot.setMovementOverrides(null);
            MiningBot.toggle(false);
        }
    }

    _equipMiningTool() {
        const slot = findMiningToolSlot();
        if (slot < 0) return false;
        if (Player.getHeldItemIndex() !== slot) {
            const tok = this._leases.hotbar || this.acquireHotbar(45);
            if (tok) HotbarController.selectSlot(tok, slot);
        }
        return true;
    }

    onEnable() {
        if (!isWorldReady()) {
            this.abort('world_not_ready');
            return;
        }
        this._routes = loadRustGemstoneRoutes();
        if (!this._selectRouteForGemstone()) {
            this.message('&cMissing Rust gemstone routes! Expected &fCanorus/data/glacite_gemstone_routes.json');
            this.abort('missing_routes');
            return;
        }
        this._pathFailCount = 0;
        this._failStreak = 0;
        this._veinScanningSince = 0;
        this._pauseTicks = 0;
        this._coldWarpAt = 0;
        this._loopsCompleted = 0;
        this._rivals = {};
        this._outsideSince = 0;
        this._lastAbilityMs = 0;
        this.requestUngrab();

        const r = this._activeRoute;
        this.message(
            '&aEnabled &f' +
                this.gemstoneType +
                ' Loop &7(' +
                r.veinCount +
                ' veins · ' +
                r.totalWalkDistance +
                'm walk · avg ' +
                r.avgLegDistance +
                'm/leg)'
        );
        v6Log('GlaciteGemstone', 'enabled gem=' + this.gemstoneType + ' veins=' + r.veinCount + ' startIdx=' + this._veinIndex);
        this._beginWalkToCurrentVein();
    }

    onDisable() {
        this._stopSubsystems();
        this.releaseHotbar(false);
        this.message('&cDisabled &7(' + this._loopsCompleted + ' loops completed)');
    }

    _onWorldLoad() {
        this._rivals = {};
        if (!this.enabled || this.state === STATE.MINESHAFT) return;
        this._stopSubsystems();
        this._pauseTicks = humanTicks(25);
        if (this.state === STATE.WAITING_COLD) {
            this._coldWarpAt = 0;
            this._beginWalkToCurrentVein();
        }
    }

    _onChat(event) {
        if (!this.enabled || this.state === STATE.MINESHAFT) return;
        let msg = getChatEventText(event);
        if (!msg) {
            try {
                msg = ChatLib.removeFormatting(ChatLib.getChatMessage(event) || '');
            } catch (error) {}
        }
        if (!msg) return;
        const lower = msg.toLowerCase();
        const server = lower.match(/sending to server (\w+)/);
        if (server) this._serverId = server[1];
        if (this.autoEnterMineshafts && lower.includes('you found a glacite mineshaft portal')) {
            this.message('&dMineshaft spawned! &7Handing off to Glacite Mineshaft Macro...');
            v6Log('GlaciteGemstone', 'handoff -> GlaciteMineshaftMacro');
            this.toggle(false);
            GlaciteMineshaftMacro.startForCommission(() => {
                if (!this.enabled) this.toggle(true);
            });
        }
    }

    _startHop() {
        this._stopSubsystems();
        this._rivals = {};
        this._hopFrom = this._serverId;
        this._hopTries = 1;
        this._hopStage = 0;
        this._hopAt = Date.now();
        this.setState(STATE.HOPPING);
    }

    // Island and back; Hypixel may hand us the same server again, so check and repeat.
    _tickHop(now) {
        if (now < this._hopAt) return;
        if (this._hopStage === 0) {
            sendServerCommand('is');
            this._hopStage = 1;
            this._hopAt = now + 6000;
        } else if (this._hopStage === 1) {
            sendServerCommand('warp camp');
            this._hopStage = 2;
            this._hopAt = now + 8000;
        } else if (this._hopFrom && this._serverId === this._hopFrom && this._hopTries < 4) {
            this._hopTries++;
            this._hopStage = 0;
            // Longer each time: the same server is likelier on a quick return.
            this._hopAt = now + 15000 * (this._hopTries - 1);
        } else {
            this._rivals = {};
            this._veinIndex = this._pickNearestVeinIndex(this._activeRoute);
            this._beginWalkToCurrentVein();
        }
    }

    // Kicked to a Hypixel lobby: /warp does not exist there, only /play skyblock gets us back.
    _rejoinIfKicked(now) {
        const component = Scoreboard.getTitle();
        const title = String(component ? component.getUnformattedText() : '').replace(/\u00a7./g, '');
        // Two signals must agree: SkyBlock always has an Area line in the tab list, lobbies never do.
        const area = String(WorldInfo.getArea() || 'unknown');
        if (area !== 'unknown' || /sky\s*block/i.test(title)) {
            this._outsideSince = 0;
            return false;
        }
        if (!this._outsideSince) this._outsideSince = now;
        // The sidebar is blank for a moment on every server change, so wait before believing it.
        if (now - this._outsideSince < 5000) return true;
        // Long retry: Hypixel refuses rejoins for a while after a kick.
        this._outsideSince = now + 10000;
        this._stopSubsystems();
        this.setState(STATE.TRAVELING);
        this.message('&eNot in SkyBlock — running /play skyblock...');
        v6Log('GlaciteGemstone', 'outside SkyBlock (sidebar "' + title + '") -> play skyblock');
        sendServerCommand('play skyblock');
        return true;
    }

    // MiningBot is off between veins, so cast here too. Drill in hand only: on an AOTV a right click teleports.
    _castWhileWalking(now) {
        if (!MiningBot.autoAbility || this._ewToken || Client.isInGui() || now - this._lastAbilityMs < 5000) return;
        if (Player.getHeldItemIndex() !== findMiningToolSlot()) return;
        if (!/\b(available|ready)\b/i.test(String(WorldInfo.getPickaxeAbilityStatus() || ''))) return;
        this._lastAbilityMs = now;
        useHeldItem();
    }

    _isInGlaciteArea() {
        const area = String(WorldInfo.getArea() || '');
        if (area && area !== 'unknown' && area !== 'Dwarven Mines') return false;
        const sub = String(WorldInfo.getSubArea() || '').trim();
        if (!sub || sub === 'Unknown') {
            return Number(Player.getZ()) >= 150;
        }
        const subLower = sub.toLowerCase();
        if (subLower.includes('glacite') || subLower.includes('base camp') || subLower.includes('fossil')) return true;
        return GLACITE_VALID_SUBAREAS.indexOf(sub) !== -1;
    }

    _scanCurrentVein() {
        const i = this._veinIndex;
        return scanVeinBlocks(this.gemstoneType, this._activeRoute.orderedVeins[i], this._activeRoute.standSpots[i]);
    }

    _beginWalkToCurrentVein() {
        if (!this._activeRoute || this._activeRoute.standSpots.length === 0) return;
        this._stopSubsystems();

        // Skip past every vein we can already see is not worth mining.
        const total = this._activeRoute.orderedVeins.length;
        let gems = this._scanCurrentVein();
        for (let skipped = 0; gems && gems.length < this.minVeinBlocks; skipped++) {
            if (skipped >= total) {
                this.message('&eNo vein has ' + this.minVeinBlocks + '+ blocks right now — rechecking in 10s.');
                this.setState(STATE.TRAVELING);
                this._pauseTicks = humanTicks(200);
                return;
            }
            v6Log('GlaciteGemstone', 'skip vein #' + (this._veinIndex + 1) + ' (' + gems.length + ' blocks)');
            this._advanceVeinIndex();
            gems = this._scanCurrentVein();
        }
        const stand = this._activeRoute.standSpots[this._veinIndex];
        const vein = this._activeRoute.orderedVeins[this._veinIndex];
        if (!stand || !vein) return;

        this._veinScanningSince = 0;

        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());
        const curDist = dist3(px, py, pz, stand[0] + 0.5, stand[1] + 1, stand[2] + 0.5);
        if (curDist <= 3.2 || (gems && gems[0].d <= 3.5)) {
            this._startMiningCurrentVein();
            return;
        }

        this.setState(STATE.TRAVELING);
        const gen = ++this._travelGen;
        const session = this.getSessionToken();
        this._travelInFlight = true;
        // Pass solid floor stand spot + feet-air spot + vein center so Pathfinder/Etherwarp match cleanly
        let goals = [
            [stand[0], stand[1], stand[2]],
            [stand[0], stand[1] + 1, stand[2]],
            [vein[0], vein[1], vein[2]],
        ];

        const runWalkFinish = () => {
            if (gen !== this._travelGen || !this.isSessionValid(session)) return;
            // Once the vein is loaded, walk to floor next to the blocks that are really there.
            const live = this._scanCurrentVein();
            for (let i = 0; live && i < live.length && i < 6; i++) {
                const spots = findStandableSpotsNearBlock(live[i].x, live[i].y, live[i].z, 4.5);
                if (spots.length > 0) {
                    goals = spots;
                    break;
                }
            }
            // Etherwarp leaves the AOTV in hand; walk with the drill so the ability can be used.
            this._equipMiningTool();
            this._pfToken = PathfinderService.acquire(this.name, 48);
            if (!this._pfToken) {
                this._travelInFlight = false;
                this._pauseTicks = humanTicks(15);
                return;
            }
            PathfinderService.findPath(this._pfToken, goals, { arrivalRadius: 2.5, sprint: true, chunked: true })
                .then((res) => {
                    if (gen !== this._travelGen || !this.isSessionValid(session)) return;
                    this._travelInFlight = false;
                    const reason = res && res.reason ? String(res.reason) : '';
                    if (reason === 'cancelled' || reason === 'preempted') return;

                    const dNow = dist3(
                        Number(Player.getX()),
                        Number(Player.getY()),
                        Number(Player.getZ()),
                        vein[0] + 0.5,
                        vein[1] + 0.5,
                        vein[2] + 0.5
                    );
                    if ((res && res.success === true) || dNow <= 4.8) {
                        this._pathFailCount = 0;
                        this._startMiningCurrentVein();
                    } else {
                        this._failStreak++;
                        this._pathFailCount++;
                        v6Log('GlaciteGemstone', 'walk failed (' + (reason || 'no_path') + ') for vein #' + (this._veinIndex + 1) + ' fails=' + this._pathFailCount);
                        if (this._pathFailCount >= 2) {
                            this._pathFailCount = 0;
                            this._advanceVeinIndex();
                        }
                        this._pauseTicks = humanTicks(12); // the tick loop restarts the walk after the pause
                    }
                })
                .catch((err) => {
                    if (gen !== this._travelGen || !this.isSessionValid(session)) return;
                    this._travelInFlight = false;
                    this._failStreak++;
                    this._pathFailCount++;
                    v6Log('GlaciteGemstone', 'walk error: ' + err);
                    if (this._pathFailCount >= 2) {
                        this._pathFailCount = 0;
                        this._advanceVeinIndex();
                    }
                    this._pauseTicks = humanTicks(15);
                });
        };

        // Fast Etherwarp mode: etherwarp close-ish for longer legs, then walk the final few blocks onto the vein!
        if (this.travelMode.includes('Etherwarp') && curDist >= this.minEtherwarpDist) {
            this._ewToken = FastEtherwarpService.acquire(this.name, 48);
            if (this._ewToken) {
                FastEtherwarpService.findPath(this._ewToken, goals, { goalRadius: 5, restoreSlot: false, superFast: this.travelMode.startsWith('SUPER') })
                    .then((res) => {
                        if (gen !== this._travelGen || !this.isSessionValid(session)) return;
                        if (this._ewToken) {
                            try {
                                FastEtherwarpService.release(this._ewToken);
                            } catch (e0) {}
                            this._ewToken = null;
                        }
                        const dAfter = dist3(
                            Number(Player.getX()),
                            Number(Player.getY()),
                            Number(Player.getZ()),
                            vein[0] + 0.5,
                            vein[1] + 0.5,
                            vein[2] + 0.5
                        );
                        if (res && res.success && dAfter <= 4.5) {
                            this._travelInFlight = false;
                            this._pathFailCount = 0;
                            this._startMiningCurrentVein();
                            return;
                        }
                        if (res && res.reason === 'gui_opened' && dAfter >= this.minEtherwarpDist) {
                            // Brief GUI popup (e.g. right after /warp camp) -> retry etherwarp cleanly once GUI closes
                            this._travelInFlight = false;
                            this._pauseTicks = humanTicks(14);
                            return;
                        }
                        // Walk the remaining few blocks cleanly onto the vein
                        runWalkFinish();
                    })
                    .catch(() => {
                        if (gen !== this._travelGen || !this.isSessionValid(session)) return;
                        if (this._ewToken) {
                            try {
                                FastEtherwarpService.release(this._ewToken);
                            } catch (e0) {}
                            this._ewToken = null;
                        }
                        runWalkFinish();
                    });
                return;
            }
        }

        runWalkFinish();
    }

    _startMiningCurrentVein() {
        this._stopSubsystems();
        this._equipMiningTool();
        this._failStreak = 0;
        this._veinScanningSince = 0;
        this._miningStartedAt = Date.now();
        MiningBot.setTargetMaterial(this.gemstoneType);
        MiningBot.setMovementOverrides({
            activeMiningMove: this.allowSlightMove ? 'needed' : false,
            approachRadius: this.allowSlightMove ? 7 : 4,
        });
        if (!MiningBot.enabled) {
            MiningBot.toggle(true, { parentOwner: this.name });
        }
        this.setState(STATE.MINING);
    }

    _advanceVeinIndex() {
        if (!this._activeRoute) return;
        const len = this._activeRoute.orderedVeins.length;
        if (len <= 0) return;
        const next = (this._veinIndex + 1) % len;
        if (next === 0) this._loopsCompleted++;
        this._veinIndex = next;
    }

    _onTick() {
        if (!isWorldReady() || this.state === STATE.MINESHAFT) return;
        if (AutoRefuel.isRefueling() || AutoSell.isSelling()) return;

        if (this._pauseTicks > 0) {
            this._pauseTicks--;
            return;
        }

        const now = Date.now();

        if (this._rejoinIfKicked(now)) return;

        if (this.state === STATE.HOPPING) {
            this._tickHop(now);
            return;
        }

        // Once a second, see who is standing at our veins.
        this._rivalTick = (this._rivalTick + 1) % 20;
        if (this.hopIfContested && this._rivalTick === 0 && this.state !== STATE.WAITING_COLD && this._isInGlaciteArea()) {
            if (trackRivals(this._rivals, listOtherPlayers(), this._activeRoute.orderedVeins)) {
                this.message('&eSomeone else is mining ' + this.gemstoneType + ' here — finding a new lobby...');
                v6Log('GlaciteGemstone', 'contested on ' + this._serverId + ' -> hopping');
                this._startHop();
                return;
            }
        }

        // Cold protection: /warp camp to warm up and resume loop cleanly
        const cold = parseColdLevel();
        if (this.state !== STATE.WAITING_COLD && cold >= this.coldThreshold) {
            this._stopSubsystems();
            this.message('&bCold reached -' + cold + '° — running /warp camp to warm up...');
            v6Log('GlaciteGemstone', 'cold warp at -' + cold);
            this._coldWarpAt = now;
            this.setState(STATE.WAITING_COLD);
            sendServerCommand('warp camp');
            return;
        }

        if (this.state === STATE.WAITING_COLD) {
            // Cold can already read 0 before the warp lands, so always give it time.
            if (now - this._coldWarpAt > 7000 || (cold <= 5 && now - this._coldWarpAt > 4000)) {
                this._coldWarpAt = 0;
                this._veinIndex = this._pickNearestVeinIndex(this._activeRoute);
                this._beginWalkToCurrentVein();
            }
            return;
        }

        if (!this._isInGlaciteArea()) {
            this._stopSubsystems();
            if (now - this._coldWarpAt > 6000) {
                this._coldWarpAt = now;
                this.message('&eNot in Glacite Tunnels — running /warp camp...');
                sendServerCommand('warp camp');
            }
            return;
        }

        // Auto-sell when inventory is nearly full
        if (this.autoSellFullInv && !Client.isInGui()) {
            this._sellCheckTick = (this._sellCheckTick + 1) % 60;
            if (this._sellCheckTick === 0 && countOccupiedMainInvSlots() >= 34) {
                this._stopSubsystems();
                AutoSell.triggerSell('Glacite Gemstone Macro — inventory full');
                return;
            }
        }

        // Auto-refuel when drill fuel hits 0
        if (this.autoRefuelDrill && !Client.isInGui()) {
            this._fuelCheckTick = (this._fuelCheckTick + 1) % 40;
            if (this._fuelCheckTick === 0) {
                const inv = Player.getInventory();
                if (inv && typeof inv.getStackInSlot === 'function') {
                    const heldIdx = Player.getHeldItemIndex();
                    const stack = heldIdx >= 0 && heldIdx < 9 ? inv.getStackInSlot(heldIdx) : null;
                    const fuel = readDrillFuel(stack);
                    if (fuel && fuel.current <= 0) {
                        this._stopSubsystems();
                        AutoRefuel.triggerRefuel('Glacite Gemstone Macro — drill empty');
                        return;
                    }
                }
            }
        }

        // Every walk failing means we are somewhere we can't path out of: start over from camp.
        if (this._failStreak >= 6) {
            this._failStreak = 0;
            this._stopSubsystems();
            this.message('&eWalking keeps failing — /warp camp and starting over...');
            v6Log('GlaciteGemstone', '6 failed walks, warping to camp');
            DiagnosticLogger.dumpLatest('gemstone.log');
            this._coldWarpAt = now;
            this.setState(STATE.WAITING_COLD);
            sendServerCommand('warp camp');
            return;
        }

        if (this.state === STATE.TRAVELING) {
            this._castWhileWalking(now);
            if (!this._travelInFlight) {
                this._beginWalkToCurrentVein();
                return;
            }
            // Judge the vein on the way: drop it if it's poor, start mining as soon as it's in reach.
            this._travelTick = (this._travelTick + 1) % 10;
            if (this._travelTick !== 0) return;
            const gems = this._scanCurrentVein();
            if (!gems) return;
            if (gems.length < this.minVeinBlocks) this._beginWalkToCurrentVein();
            else if (gems[0].d <= 3.5 && isPlayerOnGround()) {
                this._travelInFlight = false;
                this._pathFailCount = 0;
                this._startMiningCurrentVein();
            }
            return;
        }

        if (this.state === STATE.MINING) {
            if (!MiningBot.enabled && !Client.isInGui()) {
                this._startMiningCurrentVein();
                return;
            }

            // Give MiningBot 900ms after starting to complete its initial block scan before checking depletion
            if (now - (this._miningStartedAt || 0) < 900) return;

            const lastProgress = Math.max(this._miningStartedAt || 0, Number(MiningBot._lastBreakMs || 0));
            const veinStalled = !MiningBot._pathing && lastProgress > 0 && now - lastProgress >= 16000;
            const isDepleted = (typeof MiningBot.isVeinDepleted === 'function' && MiningBot.isVeinDepleted()) || veinStalled;
            const isScanning = MiningBot.state === 'SCANNING' || isDepleted;
            if (isDepleted) {
                if (veinStalled) v6Log('GlaciteGemstone', 'vein #' + (this._veinIndex + 1) + ' stalled >16s without break -> advancing');
                this._advanceVeinIndex();
                this._beginWalkToCurrentVein();
                return;
            }
            if (isScanning) {
                if (!this._veinScanningSince) this._veinScanningSince = now;
                if (now - this._veinScanningSince >= this.veinSwitchDelayMs) {
                    this._veinScanningSince = 0;
                    this._advanceVeinIndex();
                    this._beginWalkToCurrentVein();
                }
            } else {
                this._veinScanningSince = 0;
            }
        }
    }

    getHudMetrics() {
        const total = this._activeRoute && Array.isArray(this._activeRoute.orderedVeins) ? this._activeRoute.orderedVeins.length : 0;
        const rows = [];
        if (total > 0) {
            rows.push({
                label: this.gemstoneType + ' Loop',
                value: 'Vein ' + (this._veinIndex + 1) + '/' + total + ' · ' + this._loopsCompleted + ' loops',
            });
        }
        const cold = parseColdLevel();
        if (cold > 0) {
            rows.push({ label: 'Cold', value: '-' + cold + ' / -' + this.coldThreshold });
        }
        return rows;
    }

    _render() {
        if (!this.renderRouteLoop || !this._activeRoute || !isWorldReady()) return;
        const veins = this._activeRoute.orderedVeins;
        if (!Array.isArray(veins) || veins.length === 0) return;

        const rgb = GEMSTONE_COLORS[this.gemstoneType] || [34, 197, 94];
        const otherPts = [];
        let activePt = null;
        for (let i = 0; i < veins.length; i++) {
            const v = veins[i];
            const pt = new MCVec3(v[0] + 0.5, v[1] + 0.5, v[2] + 0.5);
            if (i === this._veinIndex) activePt = pt;
            else otherPts.push(pt);
        }
        if (otherPts.length > 0) {
            EliteVisuals.drawGlowBox(otherPts, 1.0, 1.0, 1.0, {
                overrideRgb: rgb,
                lineWidth: 1.8,
                esp: true,
            });
        }
        if (activePt) {
            EliteVisuals.drawGlowBox([activePt], 1.08, 1.08, 1.08, {
                overrideRgb: [250, 204, 21],
                lineWidth: 2.6,
                core: true,
                esp: true,
            });
        }
    }
}

export const GlaciteGemstoneMacro = new GlaciteGemstoneMacroModule();
