// V6 ChocolateFactory: cookie auto-clicker, stray rabbit claimer, sound mute, and Egg ESP on postRenderWorld.

import {
    ArmorStandEntity,
    MCVec3,
    getItemDisplayName,
    getItemProfileString,
    isWorldReady,
    stripFormatting
} from '../core/Compat';
import { GuiSession, getContainerSnapshot } from '../core/GuiSession';
import { ModuleBase } from '../core/Lifecycle';

const COOKIE_SLOT = 13;
const MAX_TRACKED_EGGS = 6;
const EGG_MESSAGE_REGEX = /.*\b(A|found|collected)\b.+Chocolate (Breakfast|Lunch|Dinner|Brunch|Déjeuner|Supper).*/i;

const EGG_TYPES = [
    {
        key: 'Breakfast',
        renderName: 'Breakfast Egg',
        texture:
            'ewogICJ0aW1lc3RhbXAiIDogMTcxMTQ2MjY3MzE0OSwKICAicHJvZmlsZUlkIiA6ICJiN2I4ZTlhZjEwZGE0NjFmOTY2YTQxM2RmOWJiM2U4OCIsCiAgInByb2ZpbGVOYW1lIiA6ICJBbmFiYW5hbmFZZzciLAogICJzaWduYXR1cmVSZXF1aXJlZCIgOiB0cnVlLAogICJ0ZXh0dXJlcyIgOiB7CiAgICAiU0tJTiIgOiB7CiAgICAgICJ1cmwiIDogImh0dHA6Ly90ZXh0dXJlcy5taW5lY3JhZnQubmV0L3RleHR1cmUvYTQ5MzMzZDg1YjhhMzE1ZDAzMzZlYjJkZjM3ZDhhNzE0Y2EyNGM1MWI4YzYwNzRmMWI1YjkyN2RlYjUxNmMyNCIKICAgIH0KICB9Cn0',
        line: new RenderColor(255, 170, 0, 255),
        fill: new RenderColor(255, 170, 0, 80),
    },
    {
        key: 'Lunch',
        renderName: 'Lunch Egg',
        texture:
            'ewogICJ0aW1lc3RhbXAiIDogMTcxMTQ2MjU2ODExMiwKICAicHJvZmlsZUlkIiA6ICI3NzUwYzFhNTM5M2Q0ZWQ0Yjc2NmQ4ZGUwOWY4MjU0NiIsCiAgInByb2ZpbGVOYW1lIiA6ICJSZWVkcmVsIiwKICAic2lnbmF0dXJlUmVxdWlyZWQiIDogdHJ1ZSwKICAidGV4dHVyZXMiIDogewogICAgIlNLSU4iIDogewogICAgICAidXJsIiA6ICJodHRwOi8vdGV4dHVyZXMubWluZWNyYWZ0Lm5ldC90ZXh0dXJlLzdhZTZkMmQzMWQ4MTY3YmNhZjk1MjkzYjY4YTRhY2Q4NzJkNjZlNzUxZGI1YTM0ZjJjYmM2NzY2YTAzNTZkMGEiCiAgICB9CiAgfQp9',
        line: new RenderColor(85, 85, 255, 255),
        fill: new RenderColor(85, 85, 255, 80),
    },
    {
        key: 'Dinner',
        renderName: 'Dinner Egg',
        texture:
            'ewogICJ0aW1lc3RhbXAiIDogMTcxMTQ2MjY0OTcwMSwKICAicHJvZmlsZUlkIiA6ICI3NGEwMzQxNWY1OTI0ZTA4YjMyMGM2MmU1NGE3ZjJhYiIsCiAgInByb2ZpbGVOYW1lIiA6ICJNZXp6aXIiLAogICJzaWduYXR1cmVSZXF1aXJlZCIgOiB0cnVlLAogICJ0ZXh0dXJlcyIgOiB7CiAgICAiU0tJTiIgOiB7CiAgICAgICJ1cmwiIDogImh0dHA6Ly90ZXh0dXJlcy5taW5lY3JhZnQubmV0L3RleHR1cmUvZTVlMzYxNjU4MTlmZDI4NTBmOTg1NTJlZGNkNzYzZmY5ODYzMTMxMTkyODNjMTI2YWNlMGM0Y2M0OTVlNzZhOCIKICAgIH0KICB9Cn0',
        line: new RenderColor(85, 255, 85, 255),
        fill: new RenderColor(85, 255, 85, 80),
    },
    {
        key: 'Brunch',
        renderName: 'Brunch Egg',
        texture:
            'ewogICJ0aW1lc3RhbXAiIDogMTcxMTQ2MjY3MzE0OSwKICAicHJvZmlsZUlkIiA6ICJiN2I4ZTlhZjEwZGE0NjFmOTY2YTQxM2RmOWJiM2U4OCIsCiAgInByb2ZpbGVOYW1lIiA6ICJBbmFiYW5hbmFZZzciLAogICJzaWduYXR1cmVSZXF1aXJlZCIgOiB0cnVlLAogICJ0ZXh0dXJlcyIgOiB7CiAgICAiU0tJTiIgOiB7CiAgICAgICJ1cmwiIDogImh0dHA6Ly90ZXh0dXJlcy5taW5lY3JhZnQubmV0L3RleHR1cmUvYTQ5MzMzZDg1YjhhMzE1ZDAzMzZlYjJkZjM3ZDhhNzE0Y2EyNGM1MWI4YzYwNzRmMWI1YjkyN2RlYjUxNmMyNCIKICAgIH0KICB9Cn0',
        line: new RenderColor(255, 170, 0, 255),
        fill: new RenderColor(255, 170, 0, 80),
    },
    {
        key: 'Déjeuner',
        renderName: 'Déjeuner Egg',
        texture:
            'ewogICJ0aW1lc3RhbXAiIDogMTcxMTQ2MjU2ODExMiwKICAicHJvZmlsZUlkIiA6ICI3NzUwYzFhNTM5M2Q0ZWQ0Yjc2NmQ4ZGUwOWY4MjU0NiIsCiAgInByb2ZpbGVOYW1lIiA6ICJSZWVkcmVsIiwKICAic2lnbmF0dXJlUmVxdWlyZWQiIDogdHJ1ZSwKICAidGV4dHVyZXMiIDogewogICAgIlNLSU4iIDogewogICAgICAidXJsIiA6ICJodHRwOi8vdGV4dHVyZXMubWluZWNyYWZ0Lm5ldC90ZXh0dXJlLzdhZTZkMmQzMWQ4MTY3YmNhZjk1MjkzYjY4YTRhY2Q4NzJkNjZlNzUxZGI1YTM0ZjJjYmM2NzY2YTAzNTZkMGEiCiAgICB9CiAgfQp9',
        line: new RenderColor(85, 85, 255, 255),
        fill: new RenderColor(85, 85, 255, 80),
    },
    {
        key: 'Supper',
        renderName: 'Supper Egg',
        texture:
            'ewogICJ0aW1lc3RhbXAiIDogMTcxMTQ2MjY0OTcwMSwKICAicHJvZmlsZUlkIiA6ICI3NGEwMzQxNWY1OTI0ZTA4YjMyMGM2MmU1NGE3ZjJhYiIsCiAgInByb2ZpbGVOYW1lIiA6ICJNZXp6aXIiLAogICJzaWduYXR1cmVSZXF1aXJlZCIgOiB0cnVlLAogICJ0ZXh0dXJlcyIgOiB7CiAgICAiU0tJTiIgOiB7CiAgICAgICJ1cmwiIDogImh0dHA6Ly90ZXh0dXJlcy5taW5lY3JhZnQubmV0L3RleHR1cmUvZTVlMzYxNjU4MTlmZDI4NTBmOTg1NTJlZGNkNzYzZmY5ODYzMTMxMTkyODNjMTI2YWNlMGM0Y2M0OTVlNzZhOCIKICAgIH0KICB9Cn0',
        line: new RenderColor(85, 255, 85, 255),
        fill: new RenderColor(85, 255, 85, 80),
    },
];

function matchEggType(item) {
    const profileString = getItemProfileString(item);
    if (!profileString) return null;
    for (let i = 0; i < EGG_TYPES.length; i++) {
        if (profileString.includes(EGG_TYPES[i].texture)) return EGG_TYPES[i];
    }
    return null;
}

class ChocolateFactoryModule extends ModuleBase {
    constructor() {
        super({
            name: 'Chocolate Factory',
            subcategory: 'Skills',
            description: 'Clicks the cookie, claims stray rabbits and shows Chocolate Eggs in the world.',
            tooltip: 'Can also mute the sounds of the factory.',
            theme: '#8f5a2b',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });

        this.clickFactory = false;
        this.claimStrays = false;
        this.actionDelayMs = 150;
        this.cancelSound = false;
        this.eggEsp = false;

        this._lastActionAt = 0;
        this._clickInFlight = false;
        this._detectedEggs = new Map();

        this.addToggle(
            'Auto Click',
            (value) => {
                this.clickFactory = !!value;
            },
            'Right-clicks the chocolate cookie while the Chocolate Factory menu is open.',
            false
        );
        this.addToggle(
            'Auto Claim Strays',
            (value) => {
                this.claimStrays = !!value;
            },
            'Clicks stray rabbits and Golden Rabbits inside the Chocolate Factory menu.',
            false
        );
        this.addSlider(
            'Action Delay (ms)',
            50,
            1500,
            150,
            (value) => {
                this.actionDelayMs = Math.max(50, Math.floor(Number(value) || 150));
            },
            'Minimum delay between factory clicks.'
        );
        this.addToggle(
            'Cancel Sound',
            (value) => {
                this.cancelSound = !!value;
            },
            'Silences cookie bit note sounds while the factory menu is open.',
            false
        );
        this.addToggle(
            'Egg ESP',
            (value) => {
                this.eggEsp = !!value;
                if (!this.eggEsp) this._detectedEggs.clear();
            },
            'Highlights uncollected Chocolate Eggs with boxes and tracers.',
            false
        );

        this.on('tick', () => this._onTick());
        this.on('step', () => this._scanEggs(), { delay: 5 });
        this.on('chat', (event) => this._onChat(event));
        this.on('soundPlay', (_pos, name, _vol, _pitch, _cat, event) => this._onSoundPlay(name, event));
        this.on('worldLoad', () => this._resetState());
        this.on('worldUnload', () => this._resetState());
        this.on('guiClosed', () => {
            this._clickInFlight = false;
            this.releaseGui();
        });
        this.render3D(() => this._renderEggs());
    }

    onEnable() {
        this._lastActionAt = 0;
        this._clickInFlight = false;
        this._scanEggs();
    }

    onDisable() {
        this._resetState();
    }

    _resetState() {
        this._lastActionAt = 0;
        this._clickInFlight = false;
        this._detectedEggs.clear();
        this.releaseGui();
    }

    _onTick() {
        if (!Client.isInGui() || this._clickInFlight) return;
        if (!this.clickFactory && !this.claimStrays) return;

        const now = Date.now();
        if (now - this._lastActionAt < this.actionDelayMs) return;

        const snap = getContainerSnapshot();
        if (!snap || snap.title !== 'Chocolate Factory') return;

        // Prioritize claiming strays first, then cookie click
        let targetSlot = -1;
        let button = 'RIGHT';

        if (this.claimStrays) {
            for (let slot = 0; slot < snap.size; slot++) {
                const name = getItemDisplayName(snap.items[slot]);
                if (!name) continue;
                if (name.includes('CLICK ME!') || name.includes('Golden Rabbit')) {
                    targetSlot = slot;
                    button = 'LEFT';
                    break;
                }
            }
        }

        if (targetSlot < 0 && this.clickFactory && snap.items[COOKIE_SLOT]) {
            targetSlot = COOKIE_SLOT;
            button = 'RIGHT';
        }
        if (targetSlot < 0) return;

        const guiToken = this.acquireGui(25);
        if (!guiToken) return;

        const runId = (this._clickRunId = (this._clickRunId || 0) + 1);
        const sessionToken = this.getSessionToken();
        this._clickInFlight = true;
        this._lastActionAt = now;
        GuiSession.clickSlot(guiToken, targetSlot, {
            expectedContainerId: snap.containerId,
            button,
            timeoutMs: 1200,
            instant: true,
        })
            .catch(() => {})
            .finally(() => {
                if (runId !== this._clickRunId || !this.isSessionValid(sessionToken)) return;
                this._clickInFlight = false;
                this.releaseGui();
            });
    }

    _scanEggs() {
        if (!this.enabled || !this.eggEsp || !isWorldReady()) {
            this._detectedEggs.clear();
            return;
        }

        const stands = World.getAllEntitiesOfType(ArmorStandEntity);
        if (!stands) return;
        const isIndexed = typeof stands.length === 'number';
        const len = isIndexed ? stands.length : typeof stands.size === 'function' ? Number(stands.size()) : 0;

        const nextEggs = new Map();
        for (let i = 0; i < len; i++) {
            const entity = isIndexed ? stands[i] : stands.get(i);
            if (!entity || (typeof entity.isDead === 'function' && entity.isDead())) continue;

            const headItem = typeof entity.getStackInSlot === 'function' ? entity.getStackInSlot(5) : null;
            const eggType = matchEggType(headItem);
            if (!eggType) continue;

            const uuid = String(typeof entity.getUUID === 'function' ? entity.getUUID() : '');
            if (!uuid) continue;

            const prev = this._detectedEggs.get(uuid);
            nextEggs.set(uuid, {
                uuid,
                entity,
                eggType: eggType.key,
                line: eggType.line,
                fill: eggType.fill,
                isFound: prev ? prev.isFound : false,
            });
            if (nextEggs.size >= MAX_TRACKED_EGGS) break;
        }
        this._detectedEggs = nextEggs;
    }

    _renderEggs() {
        if (!this.eggEsp || !isWorldReady() || this._detectedEggs.size === 0) return;
        const groups = new Map();
        this._detectedEggs.forEach((egg) => {
            if (!egg || egg.isFound || !egg.entity || egg.entity.isDead?.()) return;
            const x = Number(egg.entity.getX());
            const y = Number(egg.entity.getY());
            const z = Number(egg.entity.getZ());
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;

            if (!groups.has(egg.eggType)) {
                groups.set(egg.eggType, { fill: egg.fill, line: egg.line, boxes: [], tracers: [] });
            }
            const g = groups.get(egg.eggType);
            g.boxes.push(new MCVec3(x, y + 1.45, z));
            g.tracers.push(new MCVec3(x, y + 1.75, z));
        });

        groups.forEach((g) => {
            if (g.boxes.length > 0) Render3D.drawSizedBoxes(g.boxes, 0.6, 0.6, 0.6, g.fill, true, 2, false);
            if (g.tracers.length > 0) Render3D.drawTracers(g.tracers, g.line, 2, false);
        });
    }

    _onChat(event) {
        const msg = stripFormatting(event?.message?.getUnformattedText?.() || '');
        if (!msg) return;
        const match = msg.match(EGG_MESSAGE_REGEX);
        if (!match) return;
        const action = String(match[1] || '').toLowerCase();
        if (action !== 'found' && action !== 'collected') return;

        const targetType = String(match[2] || '').toLowerCase();
        const px = Number(Player.getX());
        const py = Number(Player.getY());
        const pz = Number(Player.getZ());

        let closest = null;
        let closestPrio = Infinity;
        let closestDist = Infinity;

        this._detectedEggs.forEach((egg) => {
            if (!egg || egg.isFound || !egg.entity) return;
            const dist = Math.hypot(px - Number(egg.entity.getX()), py - Number(egg.entity.getY()), pz - Number(egg.entity.getZ()));
            const prio = egg.eggType.toLowerCase() === targetType ? 0 : 1;
            if (prio < closestPrio || (prio === closestPrio && dist < closestDist)) {
                closest = egg;
                closestPrio = prio;
                closestDist = dist;
            }
        });
        if (closest) closest.isFound = true;
    }

    _onSoundPlay(name, event) {
        if (!this.cancelSound || !name || !Client.isInGui()) return;
        const snap = getContainerSnapshot();
        if (!snap || snap.title !== 'Chocolate Factory') return;
        if (String(name).toLowerCase() === 'minecraft:block.note_block.bit' && event) {
            cancel(event);
        }
    }
}

export const ChocolateFactory = new ChocolateFactoryModule();
