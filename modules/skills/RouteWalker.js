// V6 RouteWalker: follows saved JSON waypoint routes using PathfinderService or FastEtherwarpService.

import { JavaFile, MCVec3, isWorldReady } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { createResourceTracker } from '../../core/Resources';
import { FastEtherwarpService } from '../../navigation/FastEtherwarpService';
import { PathfinderService } from '../../navigation/PathfinderService';
import { ComputeBridge } from '../../services/ComputeBridge';

const ROUTES_DIR = 'CanorusConfig/Routes';
const LINE_COLOR = new RenderColor(56, 189, 248, 220);
const ACTIVE_COLOR = new RenderColor(74, 222, 128, 220);

class RouteWalkerModule extends ModuleBase {
    constructor() {
        super({
            name: 'Route Walker',
            subcategory: 'Skills',
            description: 'Walks, flies or etherwarps along a saved route.',
            tooltip: '/v6route add, clear, save and load <name> manage the points.',
            theme: '#38bdf8',
            isMacro: true,
            autoDisableOnWorldUnload: true,
        });
        this.bindToggleKey();

        this.mode = 'Walk'; // Walk | Fly | Etherwarp
        this.loop = true;
        this.routeName = 'default';
        this.arrivalRadius = 1.5;
        this.dwellTicks = 0;
        this.sprintEnabled = true;
        this.sneakNearGoal = false;
        this.renderWaypoints = true;
        this.waypoints = [];
        this._index = 0;
        this._inFlight = false;
        this._dwellLeft = 0;
        this._pfToken = null;
        this._ewToken = null;

        this.addDropdown('Travel Mode', ['Walk', 'Fly', 'Etherwarp'], 0, (_i, lbl) => (this.mode = String(lbl || 'Walk')), 'Navigation service used between waypoints.');
        this.addToggle('Loop Route', (v) => (this.loop = !!v), 'Restart from waypoint 1 after reaching the end.', true);
        this.addTextInput('Route Name', 'default', (v) => (this.routeName = String(v || 'default').trim() || 'default'), 'Route file name inside CanorusConfig/Routes/.');
        this.addSlider('Arrival Radius', 0.8, 4.0, 1.5, (v) => (this.arrivalRadius = Math.max(0.8, Math.min(4.0, Number(v) || 1.5))), 'Distance to consider each waypoint reached.', { decimals: 1 });
        this.addSlider('Waypoint Dwell (ticks)', 0, 60, 0, (v) => (this.dwellTicks = Math.max(0, Math.floor(Number(v) || 0))), 'Ticks to pause at each waypoint before advancing.');
        this.addToggle('Sprint Between Nodes', (v) => (this.sprintEnabled = !!v), 'Automatically sprints while walking/flying the route.', true);
        this.addToggle('Sneak Near Waypoint', (v) => (this.sneakNearGoal = !!v), 'Holds sneak right before reaching each waypoint for precise placement.', false);
        this.addToggle('Render Waypoints', (v) => (this.renderWaypoints = !!v), 'Draws route lines and active waypoint highlight in 3D.', true);

        this.on('tick', () => this._onTick());
        this.render3D(() => this._render());

        this._cmdResources = createResourceTracker('V6RouteCommand');
        this._cmdResources.command(
            'v6route',
            (sub, arg) => this._handleCommand(sub, arg),
            ['add', 'pop', 'clear', 'save', 'load', 'optimize', 'list']
        );
        this._cmdResources.activate();
    }

    _ensureRoutesDir() {
        const dir = new JavaFile('./config/ChatTriggers/modules', ROUTES_DIR);
        if (!dir.exists()) dir.mkdirs();
    }

    _handleCommand(sub, arg) {
        const action = String(sub || 'list').toLowerCase();
        if (action === 'add') {
            const pt = {
                x: Math.floor(Number(Player.getX())),
                y: Math.floor(Number(Player.getY())),
                z: Math.floor(Number(Player.getZ())),
            };
            this.waypoints.push(pt);
            this.message('&aAdded waypoint #' + this.waypoints.length + ': &f' + pt.x + ', ' + pt.y + ', ' + pt.z);
            return;
        }
        if (action === 'pop') {
            if (this.waypoints.length > 0) this.waypoints.pop();
            this.message('&eWaypoints remaining: ' + this.waypoints.length);
            return;
        }
        if (action === 'clear') {
            this.waypoints = [];
            this._index = 0;
            this.message('&eCleared waypoints.');
            return;
        }
        if (action === 'save') {
            const name = String(arg || this.routeName || 'default').replace(/[^A-Za-z0-9_-]/g, '');
            this._ensureRoutesDir();
            FileLib.write(ROUTES_DIR, name + '.json', JSON.stringify(this.waypoints, null, 2));
            this.message('&aSaved ' + this.waypoints.length + ' waypoints to ' + name + '.json');
            return;
        }
        if (action === 'load') {
            const name = String(arg || this.routeName || 'default').replace(/[^A-Za-z0-9_-]/g, '');
            if (!FileLib.exists(ROUTES_DIR, name + '.json')) {
                this.message('&cRoute not found: ' + name + '.json');
                return;
            }
            try {
                const parsed = JSON.parse(FileLib.read(ROUTES_DIR, name + '.json') || '[]');
                this.waypoints = Array.isArray(parsed) ? parsed : [];
                this._index = 0;
                this.message('&aLoaded ' + this.waypoints.length + ' waypoints from ' + name + '.json');
            } catch (e) {
                this.message('&cFailed to parse route: ' + e);
            }
            return;
        }
        if (action === 'optimize') {
            if (this.waypoints.length < 3) {
                this.message('&eNeed at least 3 waypoints to optimize.');
                return;
            }
            const res = ComputeBridge.optimizeRouteSync(this.waypoints, this.loop);
            if (!res || res.order.length !== this.waypoints.length) {
                this.message('&cRust compute sidecar offline — cannot run TSP optimizer.');
                return;
            }
            const reordered = [];
            for (let i = 0; i < res.order.length; i++) {
                reordered.push(this.waypoints[res.order[i]]);
            }
            this.waypoints = reordered;
            this._index = 0;
            this.message('&aOptimized route via Rust 2-opt TSP: &f' + res.beforeLen.toFixed(1) + 'm &7-> &a' + res.afterLen.toFixed(1) + 'm');
            return;
        }
        this.message('&7Waypoints loaded: &f' + this.waypoints.length + ' &7(use /v6route add|pop|clear|save|load|optimize)');
    }

    onEnable() {
        if (this.waypoints.length === 0) {
            if (FileLib.exists(ROUTES_DIR, this.routeName + '.json')) {
                try {
                    const parsed = JSON.parse(FileLib.read(ROUTES_DIR, this.routeName + '.json') || '[]');
                    if (Array.isArray(parsed)) this.waypoints = parsed;
                } catch (e) {}
            }
        }
        if (this.waypoints.length === 0) {
            this.message('&cNo waypoints loaded. Use /v6route add or /v6route load <name>.');
            this.abort('no_waypoints');
            return;
        }
        this._index = 0;
        this._inFlight = false;
        this._dwellLeft = 0;
        this._fails = 0;
        this.requestUngrab();
        this.setState('TRAVERSING');
        this.message('&aEnabled (' + this.mode + ', ' + this.waypoints.length + ' waypoints)');
    }

    onDisable() {
        this._inFlight = false;
        if (this._pfToken) {
            PathfinderService.release(this._pfToken);
            this._pfToken = null;
        }
        if (this._ewToken) {
            FastEtherwarpService.release(this._ewToken);
            this._ewToken = null;
        }
        this.message('&cDisabled');
    }

    _onTick() {
        if (!isWorldReady() || this._inFlight || this.waypoints.length === 0) return;
        if (this._dwellLeft > 0) {
            this._dwellLeft--;
            return;
        }

        if (this._index >= this.waypoints.length) {
            if (this.loop) {
                this._index = 0;
            } else {
                this.message('&aRoute complete!');
                this.toggle(false);
                return;
            }
        }

        const target = this.waypoints[this._index];
        const session = this.getSessionToken();
        const runId = (this._moveRunId = (this._moveRunId || 0) + 1);
        this._inFlight = true;

        if (this.mode === 'Etherwarp') {
            if (!this._ewToken) this._ewToken = FastEtherwarpService.acquire(this.name, 40);
            if (!this._ewToken) {
                this._inFlight = false;
                return;
            }
            FastEtherwarpService.findPath(this._ewToken, target)
                .then((result) => {
                    if (runId !== this._moveRunId || !this.isSessionValid(session)) return;
                    this._arrived(result);
                })
                .catch(() => {})
                .finally(() => {
                    if (runId !== this._moveRunId || !this.isSessionValid(session)) return;
                    this._inFlight = false;
                });
            return;
        }

        if (!this._pfToken) this._pfToken = PathfinderService.acquire(this.name, 40);
        if (!this._pfToken) {
            this._inFlight = false;
            return;
        }
        PathfinderService.findPath(this._pfToken, target, {
            fly: this.mode === 'Fly',
            arrivalRadius: this.arrivalRadius,
            sprint: this.sprintEnabled,
            sneakNearGoal: this.sneakNearGoal,
        })
            .then((result) => {
                if (runId !== this._moveRunId || !this.isSessionValid(session)) return;
                this._arrived(result);
            })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._moveRunId || !this.isSessionValid(session)) return;
                this._inFlight = false;
            });
    }

    // Services resolve { success: false } on failure, so advancing blindly would skip waypoints
    _arrived(result) {
        if (result && result.success === false) {
            this._dwellLeft = 20;
            if (++this._fails >= 3) {
                this.message('&cCould not reach waypoint #' + (this._index + 1) + ' (' + result.reason + ')');
                this.toggle(false);
            }
            return;
        }
        this._fails = 0;
        this._index++;
        this._dwellLeft = this.dwellTicks;
    }

    _render() {
        if (!this.renderWaypoints || !isWorldReady() || this.waypoints.length === 0) return;
        const pts = [];
        for (let i = 0; i < this.waypoints.length; i++) {
            const w = this.waypoints[i];
            pts.push(new MCVec3(w.x + 0.5, w.y + 0.5, w.z + 0.5));
        }
        if (pts.length >= 2) Render3D.drawLines(pts, LINE_COLOR, 2, false);
        const cur = this.waypoints[this._index % this.waypoints.length];
        if (cur) {
            Render3D.drawSizedBoxes([new MCVec3(cur.x + 0.5, cur.y + 0.5, cur.z + 0.5)], 0.8, 0.8, 0.8, ACTIVE_COLOR, true, 2, false);
        }
    }
}

export const RouteWalker = new RouteWalkerModule();
