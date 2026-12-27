// Port of JigsawRushHandler.java: find our 3x3 snow canvas and the far 9x9 wall, wait for the picture to
// appear, then copy it, bottom row first, jumping for the top.

import { createCamera } from '../mod/camera';
import { around, createScan } from '../mod/scan';
import { deg, pick, wrap } from '../mod/util';
import { yawTo } from '../logic';

const SNOW = 'snow_block';
// shortcut: stone, cobblestone and dirt are left out (arenas are full of them), so a picture using them is only read from snow.
const PUZZLE = /_wool$|_planks$|_log$|terracotta$|sandstone$|_stained_glass$|^(gold|iron|diamond|emerald|lapis|redstone|coal|quartz)_block$|^(bricks|bookshelf|obsidian|pumpkin|carved_pumpkin|melon|netherrack|glowstone|end_stone|sponge)$/;
const centre = (p) => ({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
const cellKey = (axis, u, y, w) => (axis === 'x' ? u + ',' + y + ',' + w : w + ',' + y + ',' + u);

// size x size vertical squares (at least `need` of the cells matching) out of a set of "x,y,z" keys.
export function squares(cells, size, need) {
    const set = new Set(cells.map((c) => c.x + ',' + c.y + ',' + c.z));
    const out = [];
    ['x', 'z'].forEach((axis) => {
        cells.forEach((c) => {
            const u = axis === 'x' ? c.x : c.z;
            const w = axis === 'x' ? c.z : c.x;
            let missing = 0;
            for (let i = 0; i < size && missing <= size * size - need; i++) {
                for (let j = 0; j < size; j++) if (!set.has(cellKey(axis, u + i, c.y + j, w))) missing++;
            }
            if (missing <= size * size - need) out.push({ axis, u, y: c.y, w });
        });
    });
    return out;
}

// Block of cell (col, row) as seen from `from`: col left to right, row bottom to top.
export function cellAt(sq, size, from, col, row) {
    const flip = sq.axis === 'x' ? from.z < sq.w + 0.5 : from.x > sq.w + 0.5;
    const u = sq.u + (flip ? size - 1 - col : col);
    return { x: sq.axis === 'x' ? u : sq.w, y: sq.y + row, z: sq.axis === 'x' ? sq.w : u };
}

const middle = (sq, size) => {
    const c = cellAt(sq, size, { x: 0, z: 0 }, 0, 0);
    return { x: (sq.axis === 'x' ? sq.u + size / 2 : c.x + 0.5), y: sq.y + size / 2, z: (sq.axis === 'x' ? c.z + 0.5 : sq.u + size / 2) };
};

// A wall that already shows the picture: nine solid 3x3 tiles of at least three kinds.
export function isPicture(k, sq) {
    const kinds = new Set();
    for (let tile = 0; tile < 9; tile++) {
        const names = new Set();
        for (let cell = 0; cell < 9; cell++) {
            const c = cellAt(sq, 9, { x: 0, z: 0 }, (tile % 3) * 3 + (cell % 3), Math.floor(tile / 3) * 3 + Math.floor(cell / 3));
            names.add(k.block(c.x, c.y, c.z));
        }
        if (names.size !== 1) return false;
        names.forEach((n) => kinds.add(n));
    }
    return kinds.size >= 3;
}

export function findWall(k, hits, m) {
    // The wall is at least 8 blocks off; anything closer is someone's booth.
    const far = hits.filter((c) => Math.max(Math.abs(c.x - m.x), Math.abs(c.z - m.z)) >= 8);
    const nearest = (list) => pick(list, (q) => -Math.hypot(middle(q, 9).x - m.x, middle(q, 9).z - m.z));
    return nearest(squares(far.filter((c) => c.name === SNOW), 9, 78)) || nearest(squares(far.filter((c) => c.name !== SNOW), 9, 81).filter((q) => isPicture(k, q)));
}

// Says each thing once, so a stuck round tells the player which step failed.
function say(s, text) {
    if (s.said.has(text)) return;
    s.said.add(text);
    ChatLib.chat('&d[Jigsaw] &f' + text);
}

function calibrate(k, s, m) {
    if (!s.canvas) {
        if (k.tick % 10 !== 1) return;
        const own = squares(k.find((n) => n === SNOW, 8, 2, 7), 3, 8);
        s.canvas = pick(own, (q) => -Math.hypot(middle(q, 3).x - m.x, middle(q, 3).y - m.y - 1.2, middle(q, 3).z - m.z));
        if (s.canvas) s.from = { x: m.x, z: m.z };
        else if (++s.misses > 6) say(s, 'No 3x3 snow canvas near you.');
        return;
    }
    // Spread over ticks: the whole arena at once would freeze the game.
    const hits = s.scan.step(k, 8000);
    if (!hits) return;
    s.wall = findWall(k, hits, m);
    if (s.wall) say(s, 'Found the canvas and the wall.');
    else say(s, 'Found your canvas, but no 9x9 wall within 64 blocks.');
}

export const jigsawRushGame = {
    names: ['jigsaw rush'],
    start: (k, s) => {
        s.canvas = s.wall = s.pattern = s.approach = s.look = null;
        s.misses = 0;
        s.said = new Set();
        s.scan = createScan(around(64, 2, 26), (kk, x, y, z) => {
            const name = kk.block(x, y, z);
            return name === SNOW || PUZZLE.test(name) ? { x, y, z, name } : null;
        });
        s.approached = false;
        s.steps = 0;
        s.clicks = 0;
        s.camera = createCamera('FAST_TRACK');
    },
    frame: (k, s) => {
        if (!s.look) return;
        s.camera.set(k, s.look.yaw, s.look.pitch);
        s.camera.frame(k);
    },
    tick: (k, s) => {
        const m = k.me();
        s.look = null;
        if (!s.wall) {
            calibrate(k, s, m);
            return;
        }
        if (!s.pattern) {
            const found = [];
            for (let row = 0; row < 3; row++) {
                for (let col = 0; col < 3; col++) {
                    const c = cellAt(s.wall, 9, s.from, col * 3 + 1, row * 3 + 1);
                    const name = k.block(c.x, c.y, c.z);
                    if (name !== SNOW && name !== 'air') found.push({ row, col, name });
                }
            }
            if (found.length < 6) return;
            // Bottom row first, snaking so each flick is short.
            s.pattern = found.sort((a, b) => a.row - b.row || (a.row % 2 ? b.col - a.col : a.col - b.col));
            say(s, 'Picture: ' + s.pattern.map((p) => p.name).join(', '));
        }
        const todo = s.pattern
            .map((p) => Object.assign({ cell: cellAt(s.canvas, 3, s.from, p.col, p.row) }, p))
            .find((p) => k.block(p.cell.x, p.cell.y, p.cell.z) !== p.name);
        if (!todo) return k.keys({});

        const eye = k.eye();
        const aim = centre(todo.cell);
        const dx = aim.x - eye.x;
        const dz = aim.z - eye.z;
        // Step one block closer before the first placement.
        if (!s.approached) {
            if (!s.approach) s.approach = { x: m.x, z: m.z };
            const mid = middle(s.canvas, 3);
            if (Math.hypot(m.x - s.approach.x, m.z - s.approach.z) < 1.15 && Math.hypot(mid.x - m.x, mid.z - m.z) > 1.75 && ++s.steps < 25) {
                s.look = { yaw: yawTo(mid.x - m.x, mid.z - m.z), pitch: 0 };
                return k.keys({ w: true });
            }
            s.approached = true;
        }
        const yaw = yawTo(dx, dz);
        const pitch = -deg(Math.atan2(aim.y - eye.y, Math.max(0.2, Math.hypot(dx, dz))));
        s.look = { yaw, pitch };
        k.keys({ space: todo.cell.y + 0.5 - (m.y + 1.62) > 1.8 });
        if (!k.hold((i) => i === todo.name)) return say(s, 'No ' + todo.name + ' in your hotbar.');
        if (Math.abs(wrap(yaw - m.yaw)) < 3 && Math.abs(pitch - m.pitch) < 3 && ++s.clicks % 2 === 0) k.rightClick();
    },
};
