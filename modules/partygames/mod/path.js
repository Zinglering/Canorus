// Port of the waypoint following in PartyPathExecutor.java, for paths a game computes itself. Plain
// "go there" trips use the Canorus pathfinder (k.go) instead.

import { isPlayerOnGround, getRawPlayer } from '../../../core/Compat';
import { createCamera } from './camera';
import { deg, wrap } from './util';
import { yawTo } from '../logic';

export function createFollower() {
    let path = null;
    let index = 0;
    let goal = null;
    let pitch = 0;
    let ticks = 0;
    let camera = createCamera('PATHING');

    const follower = {
        busy: () => !!path,
        stop() {
            path = goal = null;
            index = 0;
            camera = createCamera('PATHING');
        },
        set(nodes, target) {
            // Split long straight legs so corners are not cut.
            const out = [nodes[0]];
            for (let i = 1; i < nodes.length; i++) {
                const a = nodes[i - 1];
                const b = nodes[i];
                const flat = Math.hypot(b.x - a.x, b.z - a.z);
                if (flat > 1.3 && Math.abs(b.y - a.y) < 0.3) {
                    const steps = Math.ceil(flat / 1.1);
                    for (let s = 1; s < steps; s++) out.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y, z: a.z + ((b.z - a.z) * s) / steps });
                }
                out.push(b);
            }
            path = out;
            index = 0;
            goal = target || nodes[nodes.length - 1];
        },
        frame(k) {
            if (path) camera.frame(k);
        },
        // Returns true once arrived (or with no path).
        tick(k, opts) {
            if (opts === undefined) opts = {}; // no default parameters: the game drops them
            if (!path) return true;
            const m = k.me();
            const flatGoal = Math.hypot(goal.x - m.x, goal.z - m.z);
            if (flatGoal <= (opts.radius || 0.4) && Math.abs(goal.y - m.y) <= 1.5) {
                k.keys({ shift: opts.brake !== false && Math.hypot(m.vx, m.vz) > 0.03 });
                path = null;
                return true;
            }
            const dist = (n) => Math.hypot(n.x - m.x, n.z - m.z);
            while (index < path.length - 1) {
                const here = path[index];
                const next = path[index + 1];
                const climb = Math.abs(here.y - m.y) >= 0.85 || Math.abs(next.y - here.y) >= 0.85;
                const passed = (m.x - here.x) * (next.x - here.x) + (m.z - here.z) * (next.z - here.z) > 0.08;
                if (dist(here) <= (climb ? 0.6 : 0.85) && Math.abs(here.y - m.y) < 1.2) index++;
                else if (!climb && passed && dist(here) < 1.4) index++;
                else break;
            }
            const move = path[index];
            // Look further ahead than we step, while it stays level and in sight.
            let look = move;
            for (let i = index; i < path.length; i++) {
                const n = path[i];
                if (Math.abs(n.y - move.y) > 0.25 || !k.clearLine({ x: m.x, y: m.y + 1.2, z: m.z }, { x: n.x, y: n.y + 1.2, z: n.z })) break;
                look = n;
                if (dist(n) >= 4) break;
            }
            ticks++;
            if (dist(look) >= 0.2) {
                const natural = -deg(Math.atan2(look.y - m.y, Math.max(3, dist(look))));
                const want = Math.max(-10, Math.min(15, natural + 2 + Math.sin(ticks * 0.08) * 1.2 + Math.cos(ticks * 0.035) * 0.8));
                pitch += Math.max(-4, Math.min(4, (want - pitch) * 0.2));
                camera.set(k, yawTo(look.x - m.x, look.z - m.z), pitch);
            }

            const angle = wrap(yawTo(move.x - m.x, move.z - m.z) - m.yaw);
            const side = Math.abs(angle);
            let w = side <= 105;
            if (opts.ice && flatGoal <= 1.1 && (m.vx * (goal.x - m.x) + m.vz * (goal.z - m.z)) / Math.max(1e-4, flatGoal) > 0.16) w = false;
            const water = k.block(Math.floor(m.x), Math.floor(m.y), Math.floor(m.z)) === 'water';
            const collided = !!getRawPlayer().horizontalCollision;
            k.keys({
                w: w || water,
                d: angle > 22,
                a: angle < -22,
                space: water || (isPlayerOnGround() && (move.y - m.y > 0.35 || collided)),
                sprint: w && !(opts.ice && flatGoal <= 3.5),
            });
            return false;
        },
    };
    return follower;
}
