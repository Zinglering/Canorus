// V6 DiagnosticLogger: bounded ring-buffer event/error/chat logger with full live state snapshot
// written to Canorus/dumps/latest.log on `/v6dump latest` for instant debugging.

import {
    ArmorStandEntity,
    JavaBufferedWriter,
    JavaFile,
    JavaFileOutputStream,
    JavaOutputStreamWriter,
    JavaStandardCharsets,
    MC_VERSION,
    MobEntity,
    getChatEventText,
    getItemDisplayName,
    getMinecraft,
    isPlayerOnGround,
    isWorldReady,
    stripFormatting
} from '../core/Compat';
import { GuiSession, getContainerSnapshot } from '../core/GuiSession';
import { MacroCoordinator, setLifecycleLogger } from '../core/Lifecycle';
import { CameraGrabController, HotbarController, MovementController, RotationController } from '../core/Navigation';
import { createResourceTracker } from '../core/Resources';
import { FastEtherwarpService } from '../navigation/FastEtherwarpService';
import { PathfinderService } from '../navigation/PathfinderService';
import { SwiftService } from '../navigation/SwiftService';
import { ComputeBridge } from './ComputeBridge';
import { NukerController } from './NukerController';
import { WorldInfo } from './WorldInfo';

const MAX_EVENTS = 1500;
const MAX_ERRORS = 150;
const MAX_CHAT = 120;

function pad2(n) {
    return n < 10 ? '0' + n : String(n);
}

function fmtTime(ms) {
    const d = new Date(ms || Date.now());
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function pushBounded(arr, item, maxLen) {
    arr.push(item);
    if (arr.length > maxLen) {
        arr.splice(0, arr.length - maxLen);
    }
}

class DiagnosticLoggerImpl {
    constructor() {
        this._events = [];
        this._errors = [];
        this._chat = [];
        this._origConsoleError = null;
        this._resources = createResourceTracker('DiagnosticLogger');

        // Hook ModuleBase lifecycle (toggles, state transitions, module chat messages, errors)
        setLifecycleLogger((kind, moduleName, detail) => {
            if (kind === 'error') {
                this.error(moduleName, detail);
            } else {
                this.log(moduleName, '[' + kind + '] ' + detail);
            }
        });

        // Wrap console.error so all caught V6 exceptions & stacks are recorded automatically
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
            this._origConsoleError = console.error;
            const self = this;
            console.error = function () {
                try {
                    const parts = [];
                    for (let i = 0; i < arguments.length; i++) {
                        parts.push(String(arguments[i]));
                    }
                    self.error('console', parts.join(' '));
                } catch (e) {}
                return self._origConsoleError.apply(console, arguments);
            };
        }

        this._resources.on('chat', (event) => {
            const text = getChatEventText(event);
            if (!text) return;
            pushBounded(this._chat, fmtTime(Date.now()) + ' | ' + text, MAX_CHAT);
        });

        this._resources.on('worldUnload', () => {
            this.log('World', 'worldUnload');
        });

        this._resources.onCleanup(() => {
            if (this._origConsoleError && typeof console !== 'undefined') {
                console.error = this._origConsoleError;
                this._origConsoleError = null;
            }
            setLifecycleLogger(null);
            this._events = [];
            this._errors = [];
            this._chat = [];
        });

        this._resources.activate();
        this.log('V6', 'DiagnosticLogger initialized (MC ' + MC_VERSION + ')');
    }

    log(tag, message) {
        const line = fmtTime(Date.now()) + ' [' + String(tag || 'V6') + '] ' + stripFormatting(String(message || ''));
        pushBounded(this._events, line, MAX_EVENTS);
    }

    error(tag, err) {
        const text = err && err.stack ? String(err) + '\n' + String(err.stack) : String(err || 'unknown error');
        const line = fmtTime(Date.now()) + ' [ERR:' + String(tag || 'V6') + '] ' + text;
        pushBounded(this._errors, line, MAX_ERRORS);
        pushBounded(this._events, line, MAX_EVENTS);
    }

    clear() {
        this._events = [];
        this._errors = [];
        this._chat = [];
    }

    getCounts() {
        return {
            events: this._events.length,
            errors: this._errors.length,
            chat: this._chat.length,
        };
    }

    _collectNearbyEntities() {
        const out = { mobs: [], stands: [] };
        if (!isWorldReady()) return out;
        try {
            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());

            const mobsRaw = World.getAllEntitiesOfType(MobEntity);
            if (mobsRaw) {
                const isIdx = typeof mobsRaw.length === 'number';
                const len = isIdx ? mobsRaw.length : typeof mobsRaw.size === 'function' ? Number(mobsRaw.size()) : 0;
                for (let i = 0; i < len; i++) {
                    const e = isIdx ? mobsRaw[i] : mobsRaw.get(i);
                    if (!e || (typeof e.isDead === 'function' && e.isDead())) continue;
                    const x = Number(e.getX());
                    const y = Number(e.getY());
                    const z = Number(e.getZ());
                    const d = Math.hypot(x - px, y - py, z - pz);
                    if (d > 48) continue;
                    const nm = typeof e.getName === 'function' ? stripFormatting(e.getName() || '') : '';
                    const cls = typeof e.getClassName === 'function' ? String(e.getClassName() || '') : '';
                    out.mobs.push({ d, line: '  ' + d.toFixed(1) + 'm | ' + cls + ' "' + nm + '" @ (' + x.toFixed(1) + ', ' + y.toFixed(1) + ', ' + z.toFixed(1) + ')' });
                }
            }

            const standsRaw = World.getAllEntitiesOfType(ArmorStandEntity);
            if (standsRaw) {
                const isIdx = typeof standsRaw.length === 'number';
                const len = isIdx ? standsRaw.length : typeof standsRaw.size === 'function' ? Number(standsRaw.size()) : 0;
                for (let i = 0; i < len; i++) {
                    const s = isIdx ? standsRaw[i] : standsRaw.get(i);
                    if (!s || (typeof s.isDead === 'function' && s.isDead())) continue;
                    const nm = typeof s.getName === 'function' ? stripFormatting(s.getName() || '').trim() : '';
                    if (!nm) continue;
                    const x = Number(s.getX());
                    const y = Number(s.getY());
                    const z = Number(s.getZ());
                    const d = Math.hypot(x - px, y - py, z - pz);
                    if (d > 48) continue;
                    out.stands.push({ d, line: '  ' + d.toFixed(1) + 'm | "' + nm + '" @ (' + x.toFixed(1) + ', ' + y.toFixed(1) + ', ' + z.toFixed(1) + ')' });
                }
            }

            out.mobs.sort((a, b) => a.d - b.d);
            out.stands.sort((a, b) => a.d - b.d);
            out.mobs = out.mobs.slice(0, 30).map((m) => m.line);
            out.stands = out.stands.slice(0, 30).map((s) => s.line);
        } catch (error) {
            out.mobs.push('  (entity scan error: ' + error + ')');
        }
        return out;
    }

    _buildDumpText() {
        const now = Date.now();
        const lines = [];
        lines.push('==================== V6 DIAGNOSTIC DUMP ====================');
        lines.push('Timestamp: ' + new Date(now).toISOString() + ' (' + fmtTime(now) + ')');
        lines.push('MC Version: ' + MC_VERSION);
        lines.push('World Ready: ' + isWorldReady());

        if (isWorldReady()) {
            const px = Number(Player.getX());
            const py = Number(Player.getY());
            const pz = Number(Player.getZ());
            const yaw = Number(Player.getYaw());
            const pitch = Number(Player.getPitch());
            const heldIdx = Player.getHeldItemIndex();
            const inv = Player.getInventory();
            const heldStack = inv && typeof inv.getStackInSlot === 'function' && heldIdx >= 0 ? inv.getStackInSlot(heldIdx) : null;
            const heldName = heldStack ? getItemDisplayName(heldStack) : '(empty)';
            const snap = Client.isInGui() ? getContainerSnapshot() : null;

            lines.push('Area: ' + WorldInfo.getArea() + ' | SubArea: ' + WorldInfo.getSubArea());
            lines.push(
                'Player: pos=(' +
                    px.toFixed(2) +
                    ', ' +
                    py.toFixed(2) +
                    ', ' +
                    pz.toFixed(2) +
                    ') rot=(' +
                    yaw.toFixed(1) +
                    ', ' +
                    pitch.toFixed(1) +
                    ') onGround=' +
                    isPlayerOnGround() +
                    ' hp=' +
                    Player.getHP()
            );
            lines.push('Held Slot: ' + (heldIdx + 1) + ' (' + heldName + ')');
            lines.push('GUI: inGui=' + Client.isInGui() + ' inChat=' + Client.isInChat() + (snap ? ' title="' + snap.title + '" slots=' + snap.size : ''));
            lines.push('Pickaxe Ability: ' + (WorldInfo.getPickaxeAbilityStatus() || '(none)') + ' | Mana: ' + WorldInfo.getCurrentMana());
        }

        lines.push('');
        lines.push('--- ACTIVE MODULES ---');
        const allMods = MacroCoordinator.getAll();
        let activeCount = 0;
        for (let i = 0; i < allMods.length; i++) {
            const m = allMods[i];
            if (!m || !m.enabled) continue;
            activeCount++;
            const ageSec = m.stateEnteredAt ? ((now - m.stateEnteredAt) / 1000).toFixed(1) + 's' : '0s';
            const extras = [];
            if (m.parentOwner) extras.push('parent=' + m.parentOwner);
            if (m._pathing !== undefined) extras.push('pathing=' + m._pathing);
            if (m._patrolling !== undefined) extras.push('patrolling=' + m._patrolling);
            if (m._target) {
                const tn = typeof m._target.getName === 'function' ? stripFormatting(m._target.getName() || '') : 'obj';
                extras.push('target="' + tn + '"');
            }
            if (m._currentTask && m._currentTask.name) extras.push('task="' + m._currentTask.name + '"');
            if (m._activeWaypoint) extras.push('wp=' + JSON.stringify(m._activeWaypoint));
            if (m._activeChest) extras.push('chest=' + JSON.stringify(m._activeChest));
            if (m._noQuestTicks) extras.push('noQuestTicks=' + m._noQuestTicks);
            lines.push('  * ' + m.name + ' | state=' + m.state + ' (' + ageSec + ')' + (extras.length ? ' | ' + extras.join(' ') : ''));
        }
        if (activeCount === 0) lines.push('  (none)');

        const safeOwner = (ctrl) => {
            try {
                return ctrl && typeof ctrl.getOwner === 'function' ? ctrl.getOwner() || 'none' : 'n/a';
            } catch (e) {
                return 'err';
            }
        };

        lines.push('');
        lines.push('--- LEASE OWNERS ---');
        lines.push(
            '  Rotation=' +
                safeOwner(RotationController) +
                ' | Movement=' +
                safeOwner(MovementController) +
                ' | Hotbar=' +
                safeOwner(HotbarController) +
                ' | Camera=' +
                safeOwner(CameraGrabController) +
                ' | Gui=' +
                safeOwner(GuiSession)
        );
        lines.push(
            '  Swift=' +
                safeOwner(SwiftService) +
                ' | Pathfinder=' +
                safeOwner(PathfinderService) +
                ' | Etherwarp=' +
                safeOwner(FastEtherwarpService) +
                ' | Nuker=' +
                safeOwner(NukerController)
        );

        const ct = ComputeBridge.getTelemetry();
        lines.push('');
        lines.push('--- RUST COMPUTE ---');
        lines.push('  connected=' + ct.connected + ' ops=' + ct.ops + ' avgUs=' + ct.avgUs + ' lastError="' + ct.lastError + '"');

        if (isWorldReady()) {
            lines.push('');
            lines.push('--- SCOREBOARD ---');
            const sb = WorldInfo.getScoreboardLines();
            for (let i = 0; i < sb.length; i++) lines.push('  ' + sb[i]);

            const nearby = this._collectNearbyEntities();
            lines.push('');
            lines.push('--- NEARBY MOBS (<=48m) ---');
            for (let i = 0; i < nearby.mobs.length; i++) lines.push(nearby.mobs[i]);
            lines.push('--- NEARBY ARMORSTAND NAMETAGS (<=48m) ---');
            for (let i = 0; i < nearby.stands.length; i++) lines.push(nearby.stands[i]);
        }

        lines.push('');
        lines.push('--- ERRORS (' + this._errors.length + ') ---');
        for (let i = 0; i < this._errors.length; i++) lines.push(this._errors[i]);

        lines.push('');
        lines.push('--- RECENT CHAT (' + this._chat.length + ') ---');
        for (let i = 0; i < this._chat.length; i++) lines.push(this._chat[i]);

        lines.push('');
        lines.push('--- RECENT EVENTS (' + this._events.length + ') ---');
        const startEv = Math.max(0, this._events.length - 800);
        for (let i = startEv; i < this._events.length; i++) lines.push(this._events[i]);

        lines.push('==================== END V6 DUMP ====================');
        return lines.join('\n');
    }

    dumpLatest(fileName) {
        if (fileName === undefined) fileName = 'latest.log'; // no default parameters: the game drops them
        try {
            const dir = new JavaFile(getMinecraft().gameDirectory, 'config/ChatTriggers/modules/Canorus/dumps');
            if (!dir.exists()) dir.mkdirs();
            const file = new JavaFile(dir, fileName);
            const content = this._buildDumpText();
            const writer = new JavaBufferedWriter(new JavaOutputStreamWriter(new JavaFileOutputStream(file, false), JavaStandardCharsets.UTF_8));
            try {
                writer.write(content);
                writer.flush();
            } finally {
                writer.close();
            }
            return {
                ok: true,
                path: String(file.getAbsolutePath()),
                events: this._events.length,
                errors: this._errors.length,
                chat: this._chat.length,
            };
        } catch (error) {
            return { ok: false, error: String(error) };
        }
    }
}

export const DiagnosticLogger = new DiagnosticLoggerImpl();
