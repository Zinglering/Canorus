// Party Games macro: joins, works out which minigame is running, and hands each tick to it.

import {
    ClientboundLevelParticlesPacket,
    ClientboundSetTitleTextPacket,
    getChatEventText,
    getLevelParticleData,
    getPacketText,
    isWorldReady,
    sendServerCommand,
    stripFormatting
} from '../../core/Compat';
import { ModuleBase, v6Log } from '../../core/Lifecycle';
import { WorldInfo } from '../../services/WorldInfo';
import { animalSlaughterGame } from './games/animalSlaughter';
import { anvilSpleefGame } from './games/anvilSpleef';
import { avalancheGame } from './games/avalanche';
import { bombardmentGame } from './games/bombardment';
import { cannonPaintingGame } from './games/cannonPainting';
import { chickenRingsGame } from './games/chickenRings';
import { diveGame } from './games/dive';
import { fireLeapersGame } from './games/fireLeapers';
import { floorIsLavaGame } from './games/floorIsLava';
import { frozenFloorGame } from './games/frozenFloor';
import { highGroundGame } from './games/highGround';
import { hoeGame } from './games/hoe';
import { jigsawRushGame } from './games/jigsawRush';
import { jungleJumpGame } from './games/jungleJump';
import { labEscapeGame } from './games/labEscape';
import { lawnMowerGame } from './games/lawnMower';
import { minecartRacingGame } from './games/minecartRacing';
import { pigFishingGame } from './games/pigFishing';
import { pigJoustingGame } from './games/pigJousting';
import { rpg16Game } from './games/rpg16';
import { shootingRangeGame } from './games/shootingRange';
import { spiderMazeGame } from './games/spiderMaze';
import { superSheepGame } from './games/superSheep';
import { trampolinioGame } from './games/trampolinio';
import { volcanoGame } from './games/volcano';
import { workshopGame } from './games/workshop';
import { createKit } from './kit';
import { CAMERA } from './mod/camera';
import { S, SLIDERS } from './mod/settings';
import { parkourOptions } from '../../navigation/ParkourService';

const NAME = 'Party Games Macro';
const JOIN = '/play arcade_party_games_1';
const GAMES = [
    animalSlaughterGame,
    anvilSpleefGame,
    avalancheGame,
    bombardmentGame,
    cannonPaintingGame,
    chickenRingsGame,
    diveGame,
    fireLeapersGame,
    floorIsLavaGame,
    frozenFloorGame,
    highGroundGame,
    hoeGame,
    jigsawRushGame,
    jungleJumpGame,
    labEscapeGame,
    lawnMowerGame,
    minecartRacingGame,
    pigFishingGame,
    pigJoustingGame,
    rpg16Game,
    shootingRangeGame,
    spiderMazeGame,
    superSheepGame,
    trampolinioGame,
    volcanoGame,
    workshopGame,
];
const clean = (line) => stripFormatting(String(line)).replace(/[^\x20-\x7E]/g, '').trim().toLowerCase();
const label = (game) => game.names[0].replace(/\b\w/g, (c) => c.toUpperCase());

// The minigame named by a scoreboard or title line, or null.
export function matchGame(lines) {
    for (let i = 0; i < lines.length; i++) {
        const line = clean(lines[i]);
        // Exact or "Game: <name>", so chat-like lines that merely mention a word do not count.
        const hit = GAMES.find((g) => g.names.some((n) => line === n || line.endsWith(': ' + n)));
        if (hit) return hit;
    }
    return null;
}

class PartyGamesModule extends ModuleBase {
    constructor() {
        super({
            name: NAME,
            subcategory: 'Party Games',
            description: 'Plays Hypixel Arcade Party Games.',
            tooltip: 'Joins and plays each minigame. Toggle single games below.',
            theme: '#f472b6',
            isMacro: true,
            autoDisableOnWorldUnload: false,
        });
        this.autoRequeue = true;
        this.record = false;
        this.disabledGames = new Set();
        this.kit = null;
        this.game = null;
        this.round = null;
        this.title = '';
        this.requeueAt = 0;

        this.addToggle('Auto Requeue', (v) => (this.autoRequeue = v), 'Joins another match when one ends.', true);
        this.addToggle('Record Game Data', (v) => (this.record = v), 'Appends scoreboard, entities and nearby blocks of each game to dumps/partygames.txt, for tuning.', false);
        SLIDERS.forEach(([key, title, min, max, def, tip, decimals]) =>
            this.addSlider(title, min, max, def, (v) => {
                S[key] = Number(v);
                if (key === 'cameraSpeed') CAMERA.speed = S[key] / 100;
                if (key === 'parkourTurn') parkourOptions.turnSpeed = S[key];
            }, tip, { decimals: decimals || 0 })
        );
        GAMES.forEach((g) => this.addToggle(label(g), (on) => (on ? this.disabledGames.delete(g) : this.disabledGames.add(g)), 'Play ' + label(g) + '.', true));

        this.on('tick', () => this._onTick());
        // Cameras turn per frame, as in the original mod.
        this.on('renderWorld', () => {
            if (this.round && this.game.frame && !Client.isInGui()) this.game.frame(this.kit, this.round);
        });
        this.on('chat', (event) => this._onChat(getChatEventText(event)));
        this.on('worldUnload', () => this._setGame(null));
        this.packetInbox(ClientboundSetTitleTextPacket, (packet) => getPacketText(packet), (text) => (this.title = String(text || '')));
        this.packetInbox(
            ClientboundLevelParticlesPacket,
            (packet) => getLevelParticleData(packet),
            (data) => this.game && this.game.particle && this.game.particle(this.kit, this.round, data)
        );
    }

    onEnable() {
        this.kit = createKit(NAME);
        if (!this.kit.acquire()) {
            this.message('&cControls are in use by another macro.');
            this.abort('controls_busy');
            return;
        }
        this.requestUngrab();
        this.game = null;
        this.requeueAt = 0;
        this.message('&aEnabled');
        if (!clean(Scoreboard.getTitle()).includes('party games')) sendServerCommand(JOIN);
    }

    onDisable() {
        this._setGame(null);
        if (this.kit) this.kit.release();
        this.message('&cDisabled');
    }

    _setGame(game) {
        if (this.game === game) return;
        if (this.kit) this.kit.halt();
        this.game = game;
        this.round = null;
        if (!game || !isWorldReady()) return;
        v6Log('PartyGames', 'game: ' + game.names[0]);
        this.message('&dNow playing: &f' + label(game));
        if (this.record) this._record(game);
        if (this.disabledGames.has(game)) return;
        this.round = {};
        this.kit.fails = 0;
        game.start(this.kit, this.round);
    }

    _record(game) {
        const m = this.kit.me();
        const counts = {};
        this.kit.find(() => true, 12, 6, 8).forEach((b) => (counts[b.name] = (counts[b.name] || 0) + 1));
        const entities = this.kit.entities().slice(0, 40).map((e) => [e.type, e.name, Math.round(e.x - m.x), Math.round(e.y - m.y), Math.round(e.z - m.z)]);
        const entry = { game: game.names[0], at: [m.x, m.y, m.z], board: WorldInfo.getScoreboardLines().map(clean), blocks: counts, entities };
        FileLib.append('Canorus', 'dumps/partygames.txt', JSON.stringify(entry) + '\n');
    }

    _onChat(message) {
        const text = stripFormatting(message).trim();
        if (this.game && this.game.chat && this.round) this.game.chat(this.kit, this.round, text);
        // End-of-match summary.
        if (/^(reward summary|you earned a total of)/i.test(text)) {
            this._setGame(null);
            if (this.autoRequeue) this.requeueAt = Date.now() + 4000;
        }
    }

    _onTick() {
        if (!isWorldReady()) return;
        this.kit.tick++;
        if (this.requeueAt && Date.now() >= this.requeueAt) {
            this.requeueAt = 0;
            sendServerCommand(JOIN);
        }
        if (this.kit.tick % 10 === 0) {
            const found = matchGame([this.title].concat(WorldInfo.getScoreboardLines()));
            if (found) this._setGame(found);
        }
        // Menus block movement; Workshop drives its own crafting screens.
        if (!this.game || !this.round || (Client.isInGui() && !Client.isInChat() && this.game.names[0] !== 'workshop')) return;
        try {
            this.game.tick(this.kit, this.round);
        } catch (error) {
            v6Log('PartyGames', this.game.names[0] + ': ' + error + (error.stack ? '\n' + error.stack : ''));
            console.error('[PartyGames] ' + this.game.names[0] + ': ' + error);
            this.message('&c' + label(this.game) + ' stopped: ' + error);
            this.kit.halt();
            this.round = null;
        }
    }
}

export const PartyGames = new PartyGamesModule();
