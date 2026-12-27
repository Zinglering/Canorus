// Port of RoleTracker.java, SuspectTracker.java, GoldEntityTracker.java (rules) and AutoRequeueManager.java.
// No Minecraft calls in here, so tools/test_partyports.mjs can run it.

const NPC_WORDS = /\[npc\]|^npc |\bnpc$|citizen|shop|kali|altar|potion|banker|bartender|barkeeper|barista|cinema|guard|chef|baker|vendor|merchant|teller|delivery|rewards|click|token|quest|guide|librarian|blacksmith/;
export const isNpcName = (name) => NPC_WORDS.test(String(name).toLowerCase()) || !/^\w{1,16}$/.test(name);

const KNIFE_WORDS = ['knife', 'dagger', 'scythe', 'blade', 'skin shredder', 'bloody brick', 'cheapo', 'grimoire', 'rudolph', 'stick with a hat', 'icicle', 'stake', 'cleaver', 'katana', 'gold digger', 'lumberjack', 'easter basket', 'sweet treat', 'harvester', 'falchion', 'broadsword', 'machete', 'rapier', 'sabre', 'cutlass'];
const HARMLESS = /bow|arrow|gold_ingot|gold_nugget|gold ingot|compass|clock|map|potion|bottle|snowball|^egg$|paper|tracker/;
const KNIFE_LORE = /one hit kill|knife skin|thrown knife|instant kill|throw your knife|throw cooldown|right.click to throw/;
const WEAPON_ID = /(_sword|_axe|_shovel|_pickaxe|_hoe)$|^(shears|blaze_rod|carrot_on_a_stick)$/;

// The murderer weapon this stack is, or null. `lore` is only read when the name does not settle it.
export function detectWeapon(id, display, lore) {
    const name = String(display || '').toLowerCase();
    if (id === 'air' || HARMLESS.test(id) || HARMLESS.test(name)) return null;
    if (KNIFE_WORDS.some((w) => name.includes(w))) return name;
    if (lore && KNIFE_LORE.test(String(lore()).toLowerCase())) return name || 'murderer knife';
    return WEAPON_ID.test(id) ? id : null;
}

// --- roles -------------------------------------------------------------------
export function roleFromTitle(title) {
    const t = String(title || '').toUpperCase();
    return t.includes('INNOCENT') ? 'innocent' : t.includes('DETECTIVE') ? 'detective' : t.includes('MURDERER') ? 'murderer' : null;
}
export function roleFromSubtitle(text) {
    const t = String(text || '').toLowerCase();
    if (t.includes('stay alive')) return 'innocent';
    if (t.includes('kill all players') || t.includes('murderers must kill')) return 'murderer';
    return t.includes('find and kill the murderer') ? 'detective' : null;
}
export const partnerName = (line) => {
    const m = /(?:fellow murderers? (?:is|are)?:?|your partner(?: is|:)|partner(?: is|:)|teammate(?: is|:))\s*(\w{2,16})/i.exec(line);
    return m && m[1].toLowerCase() !== 'none' ? m[1].toLowerCase() : null;
};

// --- suspects ----------------------------------------------------------------
const cap = (x, z, max, to) => {
    const m = Math.hypot(x, z);
    return m > max ? [(x / m) * to, (z / m) * to] : [x, z];
};

export function createSuspect(name, weapon, pos) {
    return { name, weapon, pos, vel: { x: 0, y: 0, z: 0 }, smooth: { x: 0, y: 0, z: 0 }, acc: { x: 0, y: 0, z: 0 }, still: 0, speed: 0 };
}

export function updateSuspect(s, pos) {
    const [vx, vz] = cap(pos.x - s.pos.x, pos.z - s.pos.z, 1.2, 0.4);
    const vy = pos.y - s.pos.y;
    const [ax, az] = cap(vx - s.vel.x, vz - s.vel.z, 0.12, 0.12);
    const ay = Math.max(-0.25, Math.min(0.25, vy - s.vel.y));
    s.acc = { x: s.acc.x * 0.5 + ax * 0.5, y: s.acc.y * 0.5 + ay * 0.5, z: s.acc.z * 0.5 + az * 0.5 };
    const blend = (keep) => ({ x: s.smooth.x * keep + vx * (1 - keep), y: s.smooth.y * keep + vy * (1 - keep), z: s.smooth.z * keep + vz * (1 - keep) });
    if (Math.hypot(vx, vz) < 0.02) {
        s.still++;
        s.smooth = s.still >= 3 ? { x: s.smooth.x * 0.25, y: s.smooth.y * 0.25, z: s.smooth.z * 0.25 } : blend(0.6);
    } else {
        s.still = 0;
        s.smooth = blend(0.65);
    }
    s.speed = Math.hypot(s.smooth.x, s.smooth.z);
    s.vel = { x: vx, y: vy, z: vz };
    s.pos = pos;
}

// --- gold --------------------------------------------------------------------
export function goldBlacklisted(pos, list, now) {
    return list.some((b) => b.until > now && Math.hypot(pos.x - b.x, pos.y - b.y, pos.z - b.z) <= 1.35);
}
// Height costs more than distance: another floor can be a long walk.
export function goldCost(from, g) {
    const dy = Math.abs(g.y - from.y);
    return Math.hypot(g.x - from.x, g.z - from.z) + dy * 1.5 + (dy > 2.2 ? 40 : 0);
}

// --- requeue -----------------------------------------------------------------
// io: { leave(), join(), selectPaper() -> bool, useItem(), clickPlayAgain() -> bool, stop(), reset() }
export function createRequeue(io) {
    const q = {
        status: 'starting',
        state: 'idle',
        ticks: 0,
        waited: 0,
        bonus: 0,
        counted: false,
        players: 0,
        silent: 0,
        lobby: 0,
        rejoinIn: 0,

        paused: () => q.status !== 'playing' || q.state !== 'idle',
        _to(state, status) {
            q.state = state;
            q.ticks = 0;
            if (status) q.status = status;
        },
        _clearWait() {
            q.waited = q.bonus = q.players = q.rejoinIn = 0;
            q.counted = false;
        },
        playing() {
            q._to('idle', 'playing');
            q._clearWait();
            q.silent = 0;
        },
        worldChange() {
            q._to('idle', 'starting');
            q._clearWait();
            q.silent = q.lobby = 0;
            io.reset();
        },
        countdown() {
            if (q.counted) return;
            q.counted = true;
            q.rejoinIn = 0;
            if (q.state === 'leave' || q.state === 'waiting') q._to('idle');
            q.bonus += 1200;
        },
        _join() {
            io.join();
            q._to('waiting', 'starting');
            q.waited = q.rejoinIn = 0;
        },
        _giveUp() {
            q._clearWait();
            q.rejoinIn = 30;
            q._to('leave');
            io.leave();
        },

        // signals: { dead, role, timeLeft, startingIn, map, lobbyBed, lobbyBoard }
        sync(signals) {
            if (signals.dead) {
                q.status = 'ending';
                if (q.state === 'idle') q._to('dead');
                return;
            }
            const ending = ['dead', 'paper', 'click', 'firework'].indexOf(q.state) >= 0;
            if (signals.role && !ending) q.playing();
            if (signals.timeLeft) {
                q.silent = 0;
                if (!ending && q.status !== 'ending' && q.status !== 'requeue') {
                    q.status = 'playing';
                    q._to('idle');
                }
                return;
            }
            if ((signals.startingIn || signals.map || signals.lobbyBed) && q.status !== 'playing') {
                q.silent = 0;
                q.rejoinIn = 0;
                if (q.state === 'leave' || q.state === 'waiting') q._to('idle');
                q.status = 'starting';
                return;
            }
            const free = q.state === 'idle' || q.state === 'waiting';
            if (signals.lobbyBoard && !signals.lobbyBed && !signals.map && !signals.startingIn) {
                q.silent = 0;
                if (free) {
                    q.status = 'lobby';
                    io.reset();
                }
                return;
            }
            if (q.status === 'playing') return;
            if (signals.map || signals.startingIn || signals.lobbyBed) q.silent = 0;
            // Five seconds without any game signal means we are in the lobby.
            else if (++q.silent >= 50 && free) q.status = 'lobby';
        },

        chat(line) {
            if (/you died|a murderer (stabbed|shot) you|you were killed by|you are now a spectator/i.test(line)) {
                q.status = 'ending';
                if (q.state !== 'dead') {
                    q._to('dead');
                    io.stop();
                }
                return;
            }
            // Summary lines only, so our own "Murder Mystery Macro" messages never end a match.
            if (/^murder mystery$|^winners?:|^detectives?:|^murderers?:/i.test(line)) {
                io.reset();
                q._to('paper', 'requeue');
                io.stop();
                return;
            }
            if (q.status === 'ending' || q.status === 'requeue' || ['dead', 'paper', 'click', 'firework'].indexOf(q.state) >= 0) return;
            if (/role:|teaming with the murderers? is not allowed|stay alive as long|the game starts in 1 second|you are an? (innocent|detective|murderer)|has begun|gold has appeared|received a bow|picked up a bow|received their swords?|murderers? gets? their sword|must kill everyone/i.test(line)) {
                q.playing();
                return;
            }
            const counting = /starting in |the game starts in/i.test(line);
            const joined = /has joined( \(|!)/i.test(line);
            if (counting || joined || /waiting for players|sending to server|connected to/i.test(line)) {
                q.status = 'starting';
                q.rejoinIn = 0;
                if (q.state === 'leave' || q.state === 'waiting') q._to('idle');
                io.reset();
                if (joined) q.bonus += 200;
                if (counting) q.countdown();
                return;
            }
            if (/has (quit|left)!/i.test(line) && q.status === 'starting') q.bonus -= 400;
        },

        // playerCount: from the scoreboard, or -1.
        tick(playerCount) {
            if (q.rejoinIn && --q.rejoinIn === 0) q._join();
            if (q.status === 'lobby') {
                q.lobby++;
                if (q.lobby === 100 || (q.lobby > 100 && q.lobby % 200 === 0)) q._join();
            } else q.lobby = 0;
            if (q.status === 'starting') {
                q.waited++;
                if (playerCount > 0) {
                    if (q.players > 0 && playerCount > q.players) q.bonus += (playerCount - q.players) * 200;
                    q.players = playerCount;
                }
                // Dead lobby: 30s, longer while people keep joining.
                if (q.waited >= 600 + q.bonus && (q.state === 'idle' || q.state === 'waiting')) q._giveUp();
            } else q._clearWait();
            if (q.state === 'idle') return;
            q.ticks++;
            if (q.state === 'dead' && q.ticks >= 80) {
                if (io.selectPaper()) q._to('click');
                else q._join();
            } else if (q.state === 'paper' && q.ticks >= 75) {
                if (io.selectPaper() || q.ticks >= 110) q._to('click');
            } else if (q.state === 'click' && q.ticks >= 8) {
                io.useItem();
                q._to('firework');
            } else if (q.state === 'firework' && q.ticks >= 8) {
                if (io.clickPlayAgain()) {
                    q._to('waiting', 'starting');
                    q.waited = q.rejoinIn = 0;
                } else if (q.ticks >= 30) q._join();
            } else if (q.state === 'leave' && q.ticks >= 40) {
                q._to('waiting', 'starting');
                q.waited = 0;
            } else if (q.state === 'waiting' && q.ticks >= 100) {
                q._to('idle');
                q._clearWait();
                io.reset();
            }
        },
    };
    return q;
}
