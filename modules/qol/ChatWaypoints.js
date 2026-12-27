// Coordinates somebody writes in chat become a marker in the world.

import { getChatEventText } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { EliteVisuals } from '../../services/EliteVisuals';

const MOST = 8;

// "[MVP+] Name: x: -120, y: 70, z: 33 come here" -> { name, x, y, z }. Only what players write: a name, a colon, then the text.
export function readCoords(line) {
    const said = String(line).match(/^(?:(?:Party|Guild|Co-op) > |From )?(?:\[[^\]]+\] +|[^\w\s[:>]{1,3} +)*(\w{1,16})(?: \[[^\]]+\])?: (.+)$/);
    const at = said && said[2].match(/\bx:? ?(-?\d{1,5})(?:\.\d+)?,? *y:? ?(-?\d{1,3})(?:\.\d+)?,? *z:? ?(-?\d{1,5})/i);
    return at ? { name: said[1], x: Number(at[1]), y: Number(at[2]), z: Number(at[3]) } : null;
}

class ChatWaypointsModule extends ModuleBase {
    constructor() {
        super({
            name: 'Chat Waypoints',
            subcategory: 'Quality of Life',
            description: 'Marks coordinates that players write in chat, such as "x: 10, y: 70, z: -20".',
            tooltip: 'A marker goes away when you get there or its time is up.',
            theme: '#22d3ee',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.points = [];
        this.seconds = 90;
        this.addSlider('Time Shown (s)', 15, 600, 90, (v) => (this.seconds = Number(v)), 'How long a marker stays.');
        this.on('chat', (event) => {
            const p = readCoords(getChatEventText(event));
            if (!p || p.name === String(Player.getName())) return;
            this.points = this.points.filter((o) => o.name !== p.name).slice(1 - MOST).concat(Object.assign(p, { until: Date.now() + this.seconds * 1000 }));
        });
        this.on('worldUnload', () => (this.points = []));
        this.on('tick', () => {
            if (!this.points.length) return;
            const now = Date.now();
            this.points = this.points.filter((p) => p.until > now && Math.hypot(p.x - Player.getX(), p.y - Player.getY(), p.z - Player.getZ()) > 4);
        });
        this.render3D(() => this.points.forEach((p) => EliteVisuals.drawWaypointBeacon(p.x, p.y, p.z, p.name)));
    }

    onDisable() {
        this.points = [];
    }
}

export const ChatWaypoints = new ChatWaypointsModule();
