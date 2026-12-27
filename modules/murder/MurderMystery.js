// Port of GoldHunter.java. Walking and route planning use the Canorus pathfinder; roles, suspects, gold
// rules and requeueing are in trackers.js.

import {
    ClientboundSetSubtitleTextPacket,
    ClientboundSetTitleTextPacket,
    getChatEventText,
    getItemLore,
    getPacketText,
    getRawPlayer,
    isWorldReady,
    sendServerCommand,
    stripFormatting
} from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { WorldInfo } from '../../services/WorldInfo';
import { createKit } from '../partygames/kit';
import { yawTo } from '../partygames/logic';
import { solveAim } from '../partygames/mod/bow';
import { createCamera } from '../partygames/mod/camera';
import { deg, wrap } from '../partygames/mod/util';
import {
    createRequeue,
    createSuspect,
    detectWeapon,
    goldBlacklisted,
    goldCost,
    isNpcName,
    partnerName,
    roleFromSubtitle,
    roleFromTitle,
    updateSuspect
} from './trackers';

const NAME = 'Murder Mystery Macro';
const QUEUES = ['murder_classic', 'murder_double_up', 'murder_assassins', 'murder_infection'];
const ZOMBIE = 'Zombie (Test Target)';
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const strip = (s) => stripFormatting(String(s)).trim();

function describe(stack) {
    if (!stack || stack.isEmpty()) return null;
    return { id: String(stack.getItem()).replace('minecraft:', ''), name: strip(stack.getHoverName().getString()) };
}
function weaponOf(stack) {
    const d = describe(stack);
    return d && detectWeapon(d.id, d.name, () => {
        return getItemLore(Item.fromMC(stack)).join(' ');
    });
}

class MurderMysteryModule extends ModuleBase {
    constructor() {
        super({
            name: NAME,
            subcategory: 'Murder Mystery',
            description: 'Plays Hypixel Murder Mystery as any role.',
            tooltip: 'Gold collecting, knife tracking, bow aim, fleeing and requeueing.',
            theme: '#ef4444',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.queue = 1;
        this.autoRequeue = true;
        this.radius = 32;
        this.zombies = false;
        this.kit = null;
        this.title = '';
        this.subtitle = '';
        this._resetRound();
        this.requeue = createRequeue({
            join: () => this.autoRequeue && sendServerCommand('/play ' + QUEUES[this.queue]),
            leave: () => this.autoRequeue && sendServerCommand('/l'),
            selectPaper: () => !!this.kit && this.kit.hold((i) => i === 'paper'),
            useItem: () => this.kit && this.kit.rightClick(),
            clickPlayAgain: () => this._clickPlayAgain(),
            stop: () => this.kit && this.kit.halt(),
            reset: () => this._resetRound(),
        });

        this.addDropdown('Mode', ['Classic', 'Double Up', 'Assassins', 'Infection'], 1, (i) => (this.queue = i), 'Which queue to join.');
        this.addToggle('Auto Requeue', (v) => (this.autoRequeue = v), 'Joins another match when one ends or you die, and leaves dead lobbies.', true);
        this.addSlider('Gold Search Radius', 5, 100, 32, (v) => (this.radius = Number(v) || 32), 'How far to look for gold.');
        const tune = (title, key, min, max, def, tip, decimals) => this.addSlider(title, min, max, def, (v) => (this[key] = Number(v)), tip, { decimals: decimals || 0 });
        tune('Gold Avoid Radius', 'avoidRadius', 0, 20, 8.5, 'Skips gold this close to a suspect.', 1);
        tune('Gold Retarget (ms)', 'retargetMs', 1000, 15000, 5000, 'How often a new gold spot is picked.');
        tune('Flee Distance', 'fleeAt', 4, 20, 8, 'Without a bow, runs from suspects closer than this.');
        tune('Shot Range', 'shotRange', 8, 35, 20, 'Furthest suspect it will shoot at.');
        tune('Bow Charge (ticks)', 'bowDraw', 10, 30, 22, 'Ticks to draw before releasing.');
        tune('Stab Delay (ticks)', 'stabDelay', 1, 10, 3, 'Time between knife swings.');
        tune('Skip Victim (s)', 'skipSeconds', 5, 60, 20, 'How long to leave a player you cannot hit.');
        this.addToggle('Zombie Target (SP)', (v) => (this.zombies = v), 'Singleplayer test: zombies count as the murderer and you play as detective.', false);

        this.on('tick', () => this._onTick());
        this.on('renderWorld', () => {
            if (this.look && this.kit && !this.kit.pathing() && !Client.isInGui()) this.camera.frame(this.kit);
        });
        this.on('chat', (event) => this._onChat(strip(getChatEventText(event))));
        this.on('worldUnload', () => this.requeue.worldChange());
        this.packetInbox(ClientboundSetTitleTextPacket, (p) => getPacketText(p), (t) => this._onTitle(strip(t), ''));
        if (ClientboundSetSubtitleTextPacket) this.packetInbox(ClientboundSetSubtitleTextPacket, (p) => getPacketText(p), (t) => this._onTitle('', strip(t)));
    }

    _resetRound() {
        this.role = null;
        this.swordAt = 0;
        this.partners = new Set();
        this.suspects = new Map();
        this.blacklist = []; // gold spots given up on
        this.timeouts = new Map(); // victims that could not be hit
        this.visited = [];
        this.gold = null;
        this.goldSince = 0;
        this.goldCount = -1;
        this.destinationAt = 0;
        this.evading = false;
        this.flee = null;
        this.wanderTo = null;
        this.charge = 0;
        this.engage = 0;
        this.swing = 0;
        this.nextSwing = 3;
        this.still = 0;
        this.anchor = null;
        this.afkTicks = 0;
        this.look = false;
        this.camera = createCamera('FAST_TRACK');
        if (this.kit) this.kit.halt();
    }

    onEnable() {
        this.kit = createKit(NAME);
        if (!this.kit.acquire()) {
            this.message('&cControls are in use by another macro.');
            this.abort('controls_busy');
            return;
        }
        this.requestUngrab();
        this._resetRound();
        this.requeue.worldChange();
        this.message('&aEnabled');
        if (!strip(Scoreboard.getTitle()).toUpperCase().includes('MURDER')) sendServerCommand('/play ' + QUEUES[this.queue]);
    }

    onDisable() {
        this._resetRound();
        if (this.kit) this.kit.release();
        this.message('&cDisabled');
    }

    _setRole(role) {
        if (!role || role === this.role) return;
        this.role = role;
        // Murderers get the sword a few seconds in.
        this.swordAt = role === 'murderer' ? Date.now() + 5000 : 0;
        this.message('&7Role: &f' + role);
    }

    _onTitle(title, subtitle) {
        const role = roleFromTitle(title) || roleFromSubtitle(subtitle);
        if (role) {
            this._setRole(role);
            // A late end-of-match title also names a role: it must not cancel the requeue.
            if (!['ending', 'requeue'].includes(this.requeue.status)) this.requeue.playing();
        }
        if (title.toUpperCase().includes('YOU DIED')) this.requeue.chat('You died!');
    }

    _onChat(message) {
        if (/you (will be|are) afk|afk.ed in/i.test(message)) this.afkTicks = 60;
        // Player chat ("Name: text") must not steer the bot.
        if (/^(\[[^\]]+\] )?\w{2,16}( \[[^\]]+\])?: /.test(message) && !/^(winners?|role|detectives?|murderers?|partner|teammate|hero|map)\b/i.test(message)) return;
        this.requeue.chat(message);
        const partner = partnerName(message);
        if (partner) this.partners.add(partner);
        const sword = /get(?:s)? (?:your|their) (?:sword|knife) in (\d+)/i.exec(message);
        if (sword) this.swordAt = Date.now() + Number(sword[1]) * 1000;
        if (/received (your|the) (sword|knife)|your (sword|knife) is ready|you got your sword/i.test(message)) this.swordAt = Date.now();
        if (/you are (an?|the) (innocent|detective|murderer)/i.test(message)) this._setRole(roleFromTitle(message));
        if (/the murderers? (has|have) (died|been killed)|you (killed|shot) the murderer/i.test(message)) this.suspects.clear();
        if (/picked up (a )?gold|\+\d+ gold|found a gold/i.test(message)) this._collected();
    }

    _clickPlayAgain() {
        if (!Client.isInGui() || Client.isInChat()) return false;
        const container = Player.getContainer();
        if (!container) return false;
        const size = getRawPlayer().containerMenu.slots.size();
        for (let i = 0; i < size; i++) {
            const stack = container.getStackInSlot(i);
            if (stack && String(stack.type.getRegistryName()).endsWith('firework_rocket') && /play again|random|click to play/i.test(strip(stack.getName()))) {
                container.click(i, false, 'LEFT');
                return true;
            }
        }
        return false;
    }

    // Hotbar and inventory, as ids and names.
    _inventory() {
        const inv = getRawPlayer().getInventory();
        const out = { bow: -1, knife: -1, arrows: false, gold: 0, empty: -1, paper: false, bed: false };
        for (let i = 0; i < 36; i++) {
            const stack = inv.getItem(i);
            if (stack.isEmpty()) {
                if (i < 9 && out.empty < 0) out.empty = i;
                continue;
            }
            const d = describe(stack);
            if (d.id === 'gold_ingot') out.gold += Number(stack.getCount());
            if (d.id.endsWith('arrow')) out.arrows = true;
            if (i >= 9) continue;
            if (d.id === 'bow') out.bow = i;
            else if (d.id === 'paper' && /play again/i.test(d.name)) out.paper = true;
            else if (d.id.endsWith('_bed')) out.bed = true;
            if (out.knife < 0 && weaponOf(stack)) out.knife = i;
        }
        return out;
    }

    _sync(inv) {
        const board = WorldInfo.getScoreboardLines().map((l) => strip(l).toLowerCase());
        const has = (re) => board.some((l) => re.test(l));
        const boardRole = board.find((l) => l.includes('role:'));
        if (boardRole) this._setRole(roleFromTitle(boardRole));
        board.forEach((l) => {
            const p = /partner|teammate|fellow/.test(l) && partnerName(l);
            if (p) this.partners.add(p);
        });
        const timeLeft = has(/time (left|remaining):|innocents (left|remaining):|role:/);
        if (has(/starting in/)) this.requeue.countdown();
        const player = getRawPlayer();
        this.requeue.sync({
            dead: player.getHealth() <= 0 || player.isSpectator() || (timeLeft && (inv.paper || inv.bed) && inv.bow < 0 && inv.knife < 0),
            role: false,
            timeLeft,
            startingIn: has(/starting in|waiting for players|^players:/),
            map: has(/^map:/),
            lobbyBed: inv.bed && !timeLeft,
            lobbyBoard: has(/mystery dust:|hypixel level:|loot chests:/),
        });
        // Joined mid-round, or the title was missed.
        if (timeLeft && !this.role) this._setRole(inv.knife >= 0 ? 'murderer' : inv.bow >= 0 ? 'detective' : 'innocent');
        if (this.role === 'detective' && inv.bow < 0) this.role = 'innocent';
        const count = board.map((l) => /players:\s*(\d+)\s*\//.exec(l)).find((m) => m);
        return count ? Number(count[1]) : -1;
    }

    // Players still in the game, and everyone ever seen with a murder weapon.
    _scan() {
        const kit = this.kit;
        const players = kit.players().filter((p) => !isNpcName(p.name));
        const present = new Set();
        players.forEach((p) => {
            present.add(p.name);
            const pos = { x: p.x, y: p.y, z: p.z };
            const weapon = weaponOf(p.mc.getMainHandItem()) || weaponOf(p.mc.getOffhandItem());
            let s = this.suspects.get(p.name);
            if (s) updateSuspect(s, pos);
            else if (weapon) {
                s = createSuspect(p.name, weapon, pos);
                this.suspects.set(p.name, s);
                if (!this.partners.has(p.name.toLowerCase())) this.message('&cSuspect: &f' + p.name + ' &7(' + weapon + ')');
            }
            if (s) s.entity = p;
        });
        this.suspects.forEach((s, name) => {
            if (name === ZOMBIE || present.has(name)) return;
            // Out of sight keeps the last position; dead or spectating is dropped.
            const info = Client.getConnection().getPlayerInfo(name);
            if (!info || String(info.getGameMode()).toUpperCase().includes('SPECTATOR')) this.suspects.delete(name);
            else s.entity = null;
        });
        if (this.zombies) {
            const z = kit.nearest(kit.entities('zombie'));
            if (!z) this.suspects.delete(ZOMBIE);
            else {
                const s = this.suspects.get(ZOMBIE) || createSuspect(ZOMBIE, 'iron_sword', { x: z.x, y: z.y, z: z.z });
                updateSuspect(s, { x: z.x, y: z.y, z: z.z });
                s.entity = z;
                this.suspects.set(ZOMBIE, s);
            }
        }
        return players;
    }

    _goldItems(avoid) {
        const now = Date.now();
        this.blacklist = this.blacklist.filter((b) => b.until > now);
        return this.kit.entities('item').filter((e) => {
            if (e.invisible || !String(e.mc.getItem().getItem()).endsWith('gold_ingot')) return false;
            if (goldBlacklisted(e, this.blacklist, now) || this.kit.dist(e) > this.radius) return false;
            return !(avoid && flat(e, avoid) < this.avoidRadius);
        });
    }

    _giveUp(spot, ms) {
        this.blacklist.push({ x: spot.x, y: spot.y, z: spot.z, until: Date.now() + ms });
        this.gold = null;
        this.destinationAt = 0;
        this.kit.halt();
    }

    _collected() {
        if (this.gold && this.kit && this.kit.dist(this.gold) <= 3.5) this._giveUp(this.gold, 4000);
    }

    // Walk straight when the way is open and close, otherwise plan a path.
    _travel(to, radius) {
        const kit = this.kit;
        const m = kit.me();
        this.look = false;
        const open =
            Math.abs(to.y - m.y) <= 1.8 &&
            flat(m, to) <= 5 &&
            [0.4, 1.4].every((h) => kit.clearLine({ x: m.x, y: m.y + h, z: m.z }, { x: to.x, y: to.y + h, z: to.z })) &&
            [0.25, 0.5, 0.75].every((t) => !kit.passable(Math.floor(m.x + (to.x - m.x) * t), Math.floor(m.y) - 1, Math.floor(m.z + (to.z - m.z) * t)));
        if (!open) return kit.go(to, { parkour: false, radius });
        kit.stopPath();
        kit.aim(yawTo(to.x - m.x, to.z - m.z), 5, 30);
        kit.walk(to, { jump: !!getRawPlayer().horizontalCollision, sprint: flat(m, to) > 1.5 });
    }

    _spot(x, y, z) {
        const kit = this.kit;
        for (const dy of [0, 1, -1, 2, -2, -3]) {
            const fy = Math.floor(y) + dy;
            const bx = Math.floor(x);
            const bz = Math.floor(z);
            if (!kit.passable(bx, fy - 1, bz) && kit.passable(bx, fy, bz) && kit.passable(bx, fy + 1, bz)) return { x: bx + 0.5, y: fy, z: bz + 0.5 };
        }
        return null;
    }

    // Patrol: keep heading roughly forwards, away from where we have just been.
    _wander() {
        const kit = this.kit;
        const m = kit.me();
        if (this.wanderTo && flat(m, this.wanderTo) > 3 && kit.pathing()) return;
        if (Date.now() - this.destinationAt < 1000) return;
        let best = null;
        let score = -Infinity;
        for (const off of [0, -45, 45, -90, 90, -135, 135, 180]) {
            const r = ((m.yaw + off) * Math.PI) / 180;
            for (const d of [22, 14]) {
                const spot = this._spot(m.x - Math.sin(r) * d, m.y, m.z + Math.cos(r) * d);
                if (!spot) continue;
                const near = this.visited.reduce((a, v) => Math.min(a, flat(v, spot)), 40);
                const value = near + d * 0.3 - Math.abs(off) * 0.08 + Math.random() * 4;
                if (value > score) {
                    score = value;
                    best = spot;
                }
            }
        }
        if (!best) return;
        this.wanderTo = best;
        this.destinationAt = Date.now();
        this.visited.push(best);
        if (this.visited.length > 12) this.visited.shift();
        kit.stopPath();
        this._travel(best);
    }

    _fleeFrom(killer) {
        const m = this.kit.me();
        if (this.flee && flat(m, this.flee) > 3 && this.kit.pathing() && flat(this.flee, killer) > 10) return;
        if (this.kit.tick % 4 !== 0 && this.kit.pathing()) return;
        const away = Math.atan2(m.z - killer.z, m.x - killer.x);
        for (let d = 18; d >= 8; d -= 2) {
            for (const off of [0, 20, -20, 40, -40, 60, -60, 80, -80, 100, -100]) {
                const a = away + (off * Math.PI) / 180;
                const spot = this._spot(m.x + Math.cos(a) * d, m.y, m.z + Math.sin(a) * d);
                if (!spot) continue;
                this.flee = spot;
                this.kit.stopPath();
                return this._travel(spot);
            }
        }
    }

    // Somewhere about 7 blocks from the target with a line to it, nearest to us.
    _firingSpot(target) {
        const kit = this.kit;
        const spots = [];
        for (let a = 0; a < 360; a += 30) {
            const spot = this._spot(target.x + Math.cos((a * Math.PI) / 180) * 6.8, target.y, target.z + Math.sin((a * Math.PI) / 180) * 6.8);
            if (spot && kit.clearLine({ x: spot.x, y: spot.y + 1.62, z: spot.z }, { x: target.x, y: target.y + 1.2, z: target.z })) spots.push(spot);
        }
        return kit.nearest(spots) || target;
    }

    _hunt(players, inv) {
        const kit = this.kit;
        const m = kit.me();
        const now = Date.now();
        const victim = kit.nearest(players.filter((p) => !this.partners.has(p.name.toLowerCase()) && !this.suspects.has(p.name) && (this.timeouts.get(p.name) || 0) <= now));
        if (!victim) {
            if (inv.empty >= 0) Player.setHeldItemIndex(inv.empty);
            return this._wander();
        }
        const dist = flat(m, victim);
        const dist3 = kit.dist(victim);
        const chest = { x: victim.x, y: victim.y + 1.1, z: victim.z };
        const seen = kit.canSee(victim);
        const skip = () => {
            this.timeouts.set(victim.name, now + this.skipSeconds * 1000);
            this.engage = this.swing = 0;
            if (inv.empty >= 0) Player.setHeldItemIndex(inv.empty);
            kit.halt();
            this.message('&eCannot hit &f' + victim.name + '&e, skipping them for ' + this.skipSeconds + 's.');
        };
        this.engage = dist <= 3.5 && inv.knife >= 0 ? this.engage + 1 : 0;
        if (this.engage >= 50) return skip();
        if (dist <= 3.8 && seen) {
            kit.stopPath();
            const error = kit.lookAt(chest, 60);
            if (dist > 1.3) kit.walk(victim, {});
            else kit.keys({});
            if (dist3 <= 2.8 && error <= 28) {
                if (++this.swing > 60) return skip();
                if (inv.knife >= 0 && Player.getHeldItemIndex() !== inv.knife) Player.setHeldItemIndex(inv.knife);
                if (--this.nextSwing <= 0) {
                    kit.click();
                    this.nextSwing = this.stabDelay + Math.floor(Math.random() * 2);
                }
                return;
            }
        }
        // The knife stays away until we are in reach.
        if (dist3 > 2.8) {
            if (inv.empty >= 0 && Player.getHeldItemIndex() === inv.knife) Player.setHeldItemIndex(inv.empty);
            if (dist > 4) this.swing = 0;
        }
        if (dist > 3.8 || !seen) {
            this.look = false;
            if (kit.tick % 6 === 0 || !kit.pathing()) this._travel(victim, 2);
        }
    }

    // Returns true while the shot owns movement.
    _shoot(suspect, inv) {
        const kit = this.kit;
        const m = kit.me();
        const range = flat(m, suspect.pos);
        if (range > this.shotRange + 2 || !suspect.entity) return false;
        const eye = kit.eye();
        const still = suspect.still >= 3 || suspect.speed < 0.035;
        const zero = { x: 0, y: 0, z: 0 };
        const aim = solveAim(eye, suspect.pos, still ? zero : suspect.smooth, still ? zero : suspect.acc, kit.passable);
        if (!aim.clear || range > this.shotRange) return false;
        kit.stopPath();
        Player.setHeldItemIndex(inv.bow);
        this.camera.set(kit, aim.yaw, aim.pitch);
        this.look = true;
        this.charge++;
        const locked = Math.abs(wrap(aim.yaw - m.yaw)) <= 2.2 && Math.abs(aim.pitch - m.pitch) <= 2.5;
        if (this.charge >= this.bowDraw && (locked || this.charge >= this.bowDraw + 13)) {
            kit.keys({}); // release
            this.charge = 0;
            this.message('&cShot at &e' + suspect.name + (still ? ' &7(standing)' : ' &7(leading)'));
        } else kit.keys({ rightclick: true, s: range < 4 });
        return true;
    }

    _collect(inv, avoid) {
        const kit = this.kit;
        const m = kit.me();
        const now = Date.now();
        if (this.goldCount >= 0 && inv.gold > this.goldCount) this._collected();
        this.goldCount = inv.gold;

        const items = this._goldItems(avoid);
        let current = this.gold && items.find((e) => e.id === this.gold.id);
        if (this.gold && !current && kit.dist(this.gold) <= 2.2) {
            this.gold = null;
            kit.halt();
        }
        const best = items.sort((a, b) => goldCost(m, a) - goldCost(m, b))[0];
        if (best && (!current || best.id !== current.id)) {
            const upgrade = current && kit.dist(best) <= 3.5 && kit.dist(current) > 7.5;
            if (!current || upgrade || now - this.destinationAt >= this.retargetMs) {
                current = best;
                this.destinationAt = now;
                this.goldSince = now;
                this.wanderTo = null;
                kit.stopPath();
            }
        }
        this.gold = current ? { id: current.id, x: current.x, y: current.y, z: current.z } : null;
        if (!current) return this._wander();

        const dist = flat(m, current);
        const dy = Math.abs(current.y - m.y);
        if (dist <= 1.4 && dy > 1.25 && !kit.pathing()) return this._giveUp(current, 15000);
        if (dist <= 1.1 && dy <= 1.2 && now - this.goldSince > 1500) {
            if ((this.onTop = (this.onTop || 0) + 1) >= 30) {
                this.onTop = 0;
                return this._giveUp(current, 8000);
            }
        } else this.onTop = 0;
        this._travel(current, 0.6);
    }

    // No progress for two seconds: drop the target and plan afresh.
    _stuck() {
        const m = this.kit.me();
        if (!this.anchor || flat(m, this.anchor) > 0.5 || this.charge || !(this.kit.pathing() || this.gold)) {
            this.anchor = { x: m.x, z: m.z };
            this.still = 0;
            return;
        }
        if (++this.still < 60) return;
        this.still = 0;
        this.wanderTo = this.flee = null;
        this.visited = [];
        if (this.gold) this._giveUp(this.gold, 8000);
        else this.kit.halt();
    }

    _onTick() {
        if (!isWorldReady()) return;
        const kit = this.kit;
        kit.tick++;
        const inv = this._inventory();
        const count = kit.tick % 2 === 0 ? this._sync(inv) : -1;
        this.requeue.tick(count);

        const testing = this.zombies && Client.getMinecraft().hasSingleplayerServer();
        if (testing) this.role = 'detective';
        if (!testing && this.requeue.paused()) {
            this.look = false;
            this.charge = 0;
            // Keys are only released once, so the requeue clicks are not wiped.
            if (!this.paused) kit.halt();
            this.paused = true;
            return;
        }
        this.paused = false;
        if (Client.isInGui() && !Client.isInChat()) return kit.keys({});

        const players = this._scan();
        if (this.afkTicks > 0) {
            this.afkTicks--;
            return this._wander();
        }
        const m = kit.me();
        const murderer = this.role === 'murderer';
        if (murderer && (inv.knife >= 0 || Date.now() >= this.swordAt)) return this._hunt(players, inv);

        const canShoot = !murderer && inv.bow >= 0 && (inv.arrows || testing);
        let suspect = null;
        if (!murderer) {
            let near = canShoot ? Infinity : this.radius * 1.5;
            this.suspects.forEach((s) => {
                if (flat(m, s.pos) < near) {
                    near = flat(m, s.pos);
                    suspect = s;
                }
            });
        }

        if (suspect && canShoot) {
            this.evading = false;
            Player.setHeldItemIndex(inv.bow);
            if (this._shoot(suspect, inv)) return;
            if (this.charge) kit.keys({});
            this.charge = 0;
            this.look = false;
            if (kit.tick % 10 === 0 || !kit.pathing()) this._travel(flat(m, suspect.pos) <= this.shotRange + 2 ? this._firingSpot(suspect.pos) : suspect.pos);
            return;
        }
        this.charge = 0;

        // No bow: keep away. Starts at 8 blocks, stops at 14.
        const range = suspect ? flat(m, suspect.pos) : Infinity;
        if (range < this.fleeAt) this.evading = true;
        else if (range >= this.fleeAt + 6) this.evading = false;
        if (this.evading) {
            this.gold = null;
            return this._fleeFrom(suspect.pos);
        }
        this._collect(inv, suspect && suspect.pos);
        this._stuck();
    }
}

export const MurderMystery = new MurderMysteryModule();
