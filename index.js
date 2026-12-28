// V6 entry point: boots core foundation, diagnostic commands, and ported modules.

import './config/ConfigStore';
import { MC_VERSION, ServerboundCommandSuggestionPacket, getCommandSuggestionText, isWorldReady } from './core/Compat';
import './core/Concurrency';
import { GuiSession } from './core/GuiSession';
import { LimboRecovery, MacroCoordinator } from './core/Lifecycle';
import { CameraGrabController, HotbarController, MovementController, RotationController } from './core/Navigation';
import { createResourceTracker } from './core/Resources';
import './failsafes/FailsafeImpls';
import { FailsafeManager } from './failsafes/FailsafeManager';
import './modules/AuctionHelper';
import './modules/AutoCombine';
import { AutoCroesus } from './modules/AutoCroesus';
import { CroesusPrices } from './modules/AutoCroesusPrices';
import { AutoExperiments } from './modules/AutoExperiments';
import './modules/AutoFusionRepeat';
import './modules/ChocolateFactory';
import './modules/FailsafesModule';
import './modules/KloonHackingMacro';
import './modules/LobbyHopper';
import './modules/MinionCollector';
import './modules/bazaar/AuctionFlipper';
import './modules/bazaar/BazaarFlipper';
import { BazaarNpcMacro } from './modules/bazaar/BazaarNpcMacro';
import './modules/bazaar/BookFlipMacro';
import './modules/combat/CombatBot';
import './modules/combat/CryptMacro';
import './modules/combat/RevenantSlayerMacro';
import './modules/combat/ZealotMacro';
import './modules/farming/FarmingMacro';
import './modules/farming/PestKiller';
import './modules/farming/VisitorMacro';
import './modules/foraging/AutoHarp';
import './modules/foraging/ForagingBot';
import './modules/foraging/FigMacro';
import { AutoRefuel } from './modules/mining/AutoRefuel';
import './modules/mining/CommissionMacro';
import './modules/mining/ExcavatorMacro';
import './modules/mining/FiestaFlask';
import './modules/mining/GemstoneMacro';
import './modules/mining/GlaciteCommissionMacro';
import { addCustomGlaciteVein, getGlaciteVeinSummary } from './modules/mining/GlaciteData';
import './modules/mining/GlaciteGemstoneMacro';
import './modules/mining/GlaciteMineshaftMacro';
import { HotmOptimizer } from './modules/mining/HotmOptimizerModule';
import './modules/mining/MiningBot';
import './modules/mining/NukerMacro';
import './modules/mining/PowderMacro';
import './modules/murder/MurderMystery';
import './modules/partygames/PartyGames';
import './modules/mining/ScathaMacro';
import './modules/other/AutoForge';
import './modules/other/AutoReconnect';
import { AutoSell } from './modules/other/AutoSell';
import './modules/other/BlockPickerModule';
import './modules/other/CancelInteract';
import './modules/other/ChatQOL';
import './modules/other/Freecam';
import './modules/other/Freelook';
import './modules/other/InventoryWalk';
import './modules/other/LeftClickEtherwarp';
import './modules/other/MacroScheduler';
import './modules/other/PathfinderSettingsModule';
import './modules/other/RatMacro';
import './modules/other/RotationSettingsModule';
import './modules/other/VoidgloomHelper';
import './modules/qol/AutoSprint';
import './modules/qol/ChatWaypoints';
import './modules/qol/ClearView';
import './modules/qol/CommandKeys';
import './modules/qol/KeepCursor';
import './modules/qol/PartyCommands';
import './modules/qol/SlotLock';
import './modules/rift/AgaricusCapTriggerbot';
import './modules/rift/LivingMetalNuker';
import './modules/rift/ScribeNuker';
import './modules/skills/FishingHelper';
import './modules/skills/JerryBoxMacro';
import './modules/skills/RouteWalker';
import './modules/visuals/ESP';
import './modules/visuals/EliteVisualsModule';
import './modules/visuals/GlowingMushroomESP';
import './modules/visuals/HUD';
import './modules/visuals/MobHider';
import './modules/visuals/MotionBlur';
import './modules/visuals/Perspective';
import './modules/visuals/PestESP';
import './modules/visuals/ProfileHider';
import './modules/visuals/RatESP';
import './modules/visuals/StructureESP';
import { FastEtherwarpService } from './navigation/FastEtherwarpService';
import { PathfinderService } from './navigation/PathfinderService';
import { SwiftService } from './navigation/SwiftService';
import { AlertUtils } from './services/AlertUtils';
import { BazaarSession } from './services/BazaarSession';
import { ComputeBridge } from './services/ComputeBridge';
import { DiagnosticLogger } from './services/DiagnosticLogger';
import { GlaciteMapCache } from './services/GlaciteMapCache';
import { MacroStatsTracker, formatShortNum } from './services/MacroStatsTracker';
import { StreamerMode } from './services/StreamerMode';
import { NotificationManager, showNotification } from './services/NotificationManager';
import { NukerController } from './services/NukerController';
import './services/RepoUpdater';
import { ServerInfo } from './services/ServerInfo';
import { WorldInfo } from './services/WorldInfo';
import { importV5Settings } from './config/V5Importer';
import { CommandHelpGui } from './ui/CommandHelpGui';
import { NetworthGui } from './ui/NetworthGui';
import { FlipsGui } from './ui/FlipsGui';
import { MacroLauncherGui } from './ui/MacroLauncherGui';
import { SetupGui } from './ui/SetupGui';
import './ui/Dropdown';
import './ui/Slider';
import './ui/TextInput';
import './ui/Toggle';
import { V6Gui } from './ui/CanorusGui';
import './utils/RaytraceBlocks';

const entryResources = createResourceTracker('OSSMEntry');

// Keep client-only /canorus*, /oss*, /ossm*, /v6*, and /v5repo* tab completions from reaching the server
entryResources.on(
    'packetSent',
    (packet, event) => {
        const cmd = getCommandSuggestionText(packet).toLowerCase();
        if (cmd.startsWith('/canorus') || cmd.startsWith('/oss') || cmd.startsWith('/v6') || cmd.startsWith('/v5repo')) cancel(event);
    },
    { filteredClass: ServerboundCommandSuggestionPacket }
);

MacroCoordinator.getAll().forEach((mod) => mod.restoreFromLastTime());

// Auto-launch First-Install Canorus Setup Menu once when world is ready
let firstInstallTicks = 0;
let firstInstallPrompted = false;
entryResources.on('tick', () => {
    if (firstInstallPrompted) return;
    if (!SetupGui.isFirstInstall()) {
        firstInstallPrompted = true;
        return;
    }
    if (!isWorldReady() || Client.isInGui()) return;
    firstInstallTicks++;
    if (firstInstallTicks >= 35) {
        firstInstallPrompted = true;
        SetupGui.open();
    }
});

function formatOwner(owner) {
    return owner ? '&a' + owner : '&7none';
}

function printV6Debug() {
    const topMacro = MacroCoordinator.getTopLevelMacro();
    const enabledNames = [];
    const allModules = MacroCoordinator.getAll();
    for (let i = 0; i < allModules.length; i++) {
        if (allModules[i].enabled) enabledNames.push(allModules[i].name + '(' + allModules[i].state + ')');
    }
    const ungrabOwners = CameraGrabController.getUngrabOwners();

    ChatLib.chat('&8&m----------------------------------------');
    ChatLib.chat('&b&lV6 Core Debug &7(MC ' + MC_VERSION + ')');
    ChatLib.chat('&7Macro Owner: ' + formatOwner(topMacro ? topMacro.name : null));
    ChatLib.chat('&7Enabled Modules: &f' + (enabledNames.length > 0 ? enabledNames.join(', ') : '&7none'));
    ChatLib.chat(
        '&7GuiSession: &e' + GuiSession.getState() + ' &7owner=' + formatOwner(GuiSession.getOwner())
    );
    ChatLib.chat(
        '&7Leases: &fRot=' +
            formatOwner(RotationController.getOwner()) +
            ' &fMove=' +
            formatOwner(MovementController.getOwner()) +
            ' &fHotbar=' +
            formatOwner(HotbarController.getOwner()) +
            ' &fCamType=' +
            formatOwner(CameraGrabController.getCameraTypeOwner()) +
            ' &fNuker=' +
            formatOwner(NukerController.getOwner())
    );
    ChatLib.chat(
        '&7Server: &a' +
            ServerInfo.getTPS() +
            ' TPS &7| &b' +
            ServerInfo.getPing() +
            'ms &7| Area=&f' +
            WorldInfo.getArea() +
            ' &7(' +
            WorldInfo.getSubArea() +
            ')'
    );
    ChatLib.chat(
        '&7Failsafes: ' +
            (FailsafeManager.isActive() ? '&aARMED' : '&7IDLE') +
            ' &7intensity=&f' +
            FailsafeManager.getIntensity() +
            ' &7Bazaar=' +
            (BazaarSession.isActive() ? '&eACTIVE' : '&7idle')
    );
    ChatLib.chat(
        '&7Nav: &fSwift=' +
            formatOwner(SwiftService.getOwner()) +
            ' &fPath=&e' +
            PathfinderService.getState() +
            ' &fEW=&e' +
            FastEtherwarpService.getState()
    );
    ChatLib.chat('&7Ungrab Owners: &f' + (ungrabOwners.length > 0 ? ungrabOwners.join(', ') : '&7none'));
    const rt = ComputeBridge.getTelemetry();
    ChatLib.chat(
        '&7Rust Compute: ' +
            (rt.connected ? '&aONLINE &7(' + rt.ops + ' ops, avg ' + rt.avgUs + 'us)' : '&cOFFLINE &7(' + (rt.lastError || 'not started') + ')')
    );
    ChatLib.chat('&7LimboRecovery: &f' + (LimboRecovery.enabled ? '&aON' : '&7OFF'));
    ChatLib.chat('&8&m----------------------------------------');
}

function stopAllOssm(reason) {
    MacroCoordinator.stopAllMacros(reason || 'oss_stop');
    if (AutoExperiments.enabled) AutoExperiments.abort(reason || 'oss_stop');
    if (AlertUtils.isAlerting()) AlertUtils.disableReaction();
    try {
        PathfinderService.release(PathfinderService.acquire('oss_stop', 999));
        FastEtherwarpService.release(FastEtherwarpService.acquire('oss_stop', 999));
    } catch (error) {}
    NotificationManager.resetAll();
    ChatLib.chat('&6[Canorus] &eStopped all macros, navigation, and alerts.');
}

function handleCroesusCommand(subcmd, arg1) {
    const sub = String(subcmd || 'go').toLowerCase();
    if (sub === 'api') {
        ChatLib.chat('&6[Canorus] &eUpdating Auto Croesus Bazaar/Items/BIN prices...');
        CroesusPrices.updatePrices()
            .then((res) => ChatLib.chat('&6[Canorus] &aPrices updated (' + res.bzCount + ' BZ, ' + res.binCount + ' BIN).'))
            .catch((err) => ChatLib.chat('&c[Canorus] Price update failed: ' + err));
        return;
    }
    if (sub === 'alwaysbuy') {
        if (!arg1) {
            ChatLib.chat('&6[Canorus] &fAlways Buy: &e' + Array.from(CroesusPrices.alwaysBuy).join(', '));
            return;
        }
        const r = CroesusPrices.toggleAlwaysBuy(arg1);
        if (r.ok) ChatLib.chat('&6[Canorus] ' + (r.added ? '&aAdded ' : '&cRemoved ') + '&f' + r.id + ' &7(Always Buy)');
        return;
    }
    if (sub === 'worthless') {
        if (!arg1) {
            ChatLib.chat('&6[Canorus] &fWorthless (' + CroesusPrices.worthless.size + '): &7' + Array.from(CroesusPrices.worthless).slice(0, 12).join(', ') + '...');
            return;
        }
        const r = CroesusPrices.toggleWorthless(arg1);
        if (r.ok) ChatLib.chat('&6[Canorus] ' + (r.added ? '&aAdded ' : '&cRemoved ') + '&f' + r.id + ' &7(Worthless)');
        return;
    }
    if (sub === 'reset') {
        CroesusPrices.resetLists();
        ChatLib.chat('&6[Canorus] &aReset Auto Croesus Always-Buy & Worthless lists to defaults.');
        return;
    }
    AutoCroesus.requestToggleFromUser();
}

function handleDumpCommand(subcmd) {
    const arg = String(subcmd || 'latest').toLowerCase();
    if (arg === 'clear') {
        DiagnosticLogger.clear();
        ChatLib.chat('&6[Canorus] &7Cleared diagnostic log buffers.');
        return;
    }
    if (arg === 'status') {
        const c = DiagnosticLogger.getCounts();
        ChatLib.chat('&6[Canorus] &7Logger buffer: &f' + c.events + ' events &7| &c' + c.errors + ' errors &7| &f' + c.chat + ' chat');
        return;
    }
    const res = DiagnosticLogger.dumpLatest();
    if (res.ok) {
        ChatLib.chat(
            '&6[Canorus] &aSaved diagnostic dump -> &fCanorus/dumps/latest.log &7(' +
                res.events +
                ' events, ' +
                res.errors +
                ' errors, ' +
                res.chat +
                ' chat)'
        );
    } else {
        ChatLib.chat('&c[Canorus] Dump failed: ' + res.error);
    }
}

function handleOssmCommand(subcmd, arg1, arg2, arg3) {
    const cmd = String(subcmd || '').toLowerCase();
    if (!cmd || cmd === 'gui' || cmd === 'menu') {
        V6Gui.open();
        return;
    }
    if (cmd === 'help' || cmd === 'commands' || cmd === '?') {
        CommandHelpGui.open();
        return;
    }
    if (cmd === 'stop') {
        stopAllOssm('/oss stop');
        return;
    }
    if (cmd === 'toggle' || cmd === 't') {
        const query = [arg1, arg2, arg3].filter(Boolean).join(' ').trim().toLowerCase();
        if (!query) {
            ChatLib.chat('&6[Canorus] &eUsage: /oss toggle <module name>');
            return;
        }
        const all = MacroCoordinator.getAll();
        let match = null;
        for (let i = 0; i < all.length; i++) {
            const nameLower = String(all[i].name || '').toLowerCase();
            if (nameLower === query) {
                match = all[i];
                break;
            }
            if (!match && nameLower.includes(query)) match = all[i];
        }
        if (!match) {
            ChatLib.chat('&c[Canorus] No module matched "' + query + '".');
            return;
        }
        match.requestToggleFromUser();
        return;
    }
    if (cmd === 'streamer') {
        if (String(arg1 || '').toLowerCase() === 'test') {
            if (!StreamerMode.isEnabled()) StreamerMode.setEnabled(true);
            StreamerMode.testTypeCommand('call maddox');
            return;
        }
        const nowOn = StreamerMode.toggle();
        if (!nowOn) ChatLib.chat('&6[Canorus] &fStreamer Mode: &cOFF');
        return;
    }
    if (cmd === 'streamertest') {
        if (!StreamerMode.isEnabled()) StreamerMode.setEnabled(true);
        StreamerMode.testTypeCommand('call maddox');
        return;
    }
    if (cmd === 'bzcleanup') {
        BazaarNpcMacro.startCleanup();
        return;
    }
    if (cmd === 'refuel') {
        AutoRefuel.triggerRefuel('/oss refuel');
        return;
    }
    if (cmd === 'sell') {
        AutoSell.triggerSell('/oss sell');
        return;
    }
    if (cmd === 'exp' || cmd === 'autoexperiments') {
        const nowEnabled = AutoExperiments.toggle();
        ChatLib.chat('&6[Canorus] &fAuto Experiments: ' + (nowEnabled ? '&aENABLED' : '&cDISABLED'));
        return;
    }
    if (cmd === 'start' || cmd === 'macros' || cmd === 'launch') {
        MacroLauncherGui.open();
        return;
    }
    if (cmd === 'flips' || cmd === 'flip') {
        FlipsGui.open();
        return;
    }
    if (cmd === 'addvein') {
        if (!arg1) {
            const summary = getGlaciteVeinSummary();
            ChatLib.chat('&6[Canorus] &fUsage: &e/oss addvein <type>');
            const parts = [];
            for (let i = 0; i < summary.length; i++) {
                const s = summary[i];
                parts.push('&b' + s.ore + ' &7(' + s.total + (s.custom > 0 ? ', +' + s.custom : '') + ')');
            }
            ChatLib.chat('&6[Canorus] &7Valid Glacite vein types: ' + parts.join('&8, '));
            return;
        }
        const px = Math.floor(Number(Player.getX()));
        const py = Math.floor(Number(Player.getY()));
        const pz = Math.floor(Number(Player.getZ()));
        const res = addCustomGlaciteVein(arg1, px, py, pz);
        if (!res.ok) {
            const summary = getGlaciteVeinSummary();
            const names = [];
            for (let i = 0; i < summary.length; i++) names.push(summary[i].ore);
            ChatLib.chat('&c[Canorus] Unknown vein type "&f' + arg1 + '&c". Valid types: &e' + names.join(', '));
            return;
        }
        if (res.duplicate) {
            ChatLib.chat(
                '&e[Canorus] &f' +
                    res.material +
                    ' &7vein already exists near &f(' +
                    res.pos[0] +
                    ', ' +
                    res.pos[1] +
                    ', ' +
                    res.pos[2] +
                    ') &7(' +
                    res.totalCount +
                    ' total).'
            );
            return;
        }
        ChatLib.chat(
            '&a[Canorus] Added &f' +
                res.material +
                ' &avein at &f(' +
                res.pos[0] +
                ', ' +
                res.pos[1] +
                ', ' +
                res.pos[2] +
                ') &7— ' +
                res.totalCount +
                ' total (' +
                res.customCount +
                ' custom).'
        );
        return;
    }
    if (cmd === 'sacks' || cmd === 'profit') {
        const b = MacroStatsTracker.getBreakdown();
        const s = MacroStatsTracker.getSnapshot();
        ChatLib.chat(
            '&6[Canorus Profit] &a$' +
                formatShortNum(s.profitRealized) +
                ' &7(' +
                (s.profitPerHour > 0 ? '&e$' + formatShortNum(s.profitPerHour) + '/hr' : '&7--/hr') +
                '&7) &8| &7Sacks: &f$' +
                formatShortNum(b.sackTotal) +
                ' &7Inv: &f$' +
                formatShortNum(b.invTotal) +
                ' &7Purse: &f$' +
                formatShortNum(b.purseTotal)
        );
        if (!b.sawSacksMsg) {
            ChatLib.chat('&e[Canorus Sacks] &7No [Sacks] chat packets seen yet! Make sure Sack Notifications are ON in &f/sbmenu -> Settings -> Personal -> Chat Feedback&7.');
        } else {
            ChatLib.chat('&6[Canorus Sacks] &7Packets parsed: &f' + b.sackMsgCount + ' &7(' + b.sackItems.length + ' unique items)');
            const top = b.sackItems.slice(0, 8);
            for (let i = 0; i < top.length; i++) {
                const it = top[i];
                ChatLib.chat(
                    '  &a+' +
                        formatShortNum(it.qty) +
                        ' &f' +
                        it.name +
                        ' &7-> &e$' +
                        formatShortNum(it.value) +
                        ' &8($' +
                        formatShortNum(it.unitPrice) +
                        '/ea)'
                );
            }
        }
        if (b.invItems.length > 0) {
            ChatLib.chat('&6[Canorus Inv Gains] &7Top inventory items:');
            const topInv = b.invItems.slice(0, 5);
            for (let i = 0; i < topInv.length; i++) {
                const it = topInv[i];
                ChatLib.chat('  &b+' + formatShortNum(it.qty) + ' &f' + it.name + ' &7-> &e$' + formatShortNum(it.value));
            }
        }
        return;
    }
    if (cmd === 'croesus') {
        handleCroesusCommand(arg1, arg2);
        return;
    }
    if (cmd === 'dump') {
        handleDumpCommand(arg1);
        return;
    }
    if (cmd === 'status' || cmd === 'debug') {
        printV6Debug();
        return;
    }
    if (cmd === 'goto' || cmd === 'fly') {
        const x = Number(arg1);
        const y = Number(arg2);
        const z = Number(arg3);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            ChatLib.chat('&cUsage: /oss ' + cmd + ' <x> <y> <z>');
            return;
        }
        const token = PathfinderService.acquire('oss_' + cmd, 50);
        if (!token) {
            ChatLib.chat('&c[Canorus] Pathfinder lease denied.');
            return;
        }
        ChatLib.chat('&6[Canorus] &7Pathing (' + cmd + ') to ' + x + ', ' + y + ', ' + z + '...');
        PathfinderService.findPath(token, { x, y, z }, { fly: cmd === 'fly' })
            .then((res) => {
                PathfinderService.release(token);
                ChatLib.chat('&6[Canorus] &fPath finished: ' + (res.success ? '&aOK' : '&c' + res.reason));
            })
            .catch((err) => {
                PathfinderService.release(token);
                ChatLib.chat('&c[Canorus] Path error: ' + err);
            });
        return;
    }
    if (cmd === 'ew') {
        const x = Number(arg1);
        const y = Number(arg2);
        const z = Number(arg3);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            ChatLib.chat('&cUsage: /oss ew <x> <y> <z>');
            return;
        }
        const token = FastEtherwarpService.acquire('oss_ew', 55);
        if (!token) {
            ChatLib.chat('&c[Canorus] Etherwarp lease denied.');
            return;
        }
        ChatLib.chat('&6[Canorus] &7Etherwarping to ' + x + ', ' + y + ', ' + z + '...');
        FastEtherwarpService.findPath(token, { x, y, z })
            .then((res) => {
                FastEtherwarpService.release(token);
                ChatLib.chat('&6[Canorus] &fEtherwarp finished: ' + (res.success ? '&aOK' : '&c' + res.reason));
            })
            .catch((err) => {
                FastEtherwarpService.release(token);
                ChatLib.chat('&c[Canorus] Etherwarp error: ' + err);
            });
        return;
    }
    if (cmd === 'compute') {
        if (String(arg1 || '').toLowerCase() === 'restart') {
            const ok = ComputeBridge.start();
            ChatLib.chat('&6[Canorus] &fRust Compute restart: ' + (ok ? '&aONLINE' : '&cFAILED (' + ComputeBridge.getTelemetry().lastError + ')'));
            return;
        }
        const t = ComputeBridge.getTelemetry();
        ChatLib.chat(
            '&6[Canorus Compute] ' +
                (t.connected ? '&aONLINE' : '&cOFFLINE') +
                ' &7ops=&f' +
                t.ops +
                ' &7avg=&f' +
                t.avgUs +
                'us &7last=&f' +
                t.lastUs +
                'us'
        );
        return;
    }
    if (cmd === 'setup') {
        SetupGui.open();
        return;
    }
    if (cmd === 'importv5') {
        const res = importV5Settings();
        ChatLib.chat(
            '&a[Canorus] Ported V5 settings: &f' +
                res.settingsImported +
                ' settings &7(' +
                res.modulesMatched +
                ' modules) · &f' +
                res.routesCopied +
                ' routes' +
                (res.webhookImported ? ' · &bwebhook' : '')
        );
        return;
    }
    if (cmd === 'notify') {
        showNotification('Canorus Notification', 'Canorus telemetry toast active.', 'SUCCESS', 3500);
        return;
    }
    if (cmd === 'alert') {
        if (AlertUtils.isAlerting()) AlertUtils.disableReaction();
        else AlertUtils.triggerReaction({ stopMacros: false, headline: 'CANORUS ALERT OVERLAY TEST' });
        return;
    }
    if (cmd === 'hotm') {
        HotmOptimizer.handleHotmSubcommand(arg1, arg2);
        return;
    }
    ChatLib.chat('&a[Canorus] &eUnknown command "' + cmd + '". Run &f/canorus help &efor the interactive command guide.');
}

const OSS_TAB_COMPLETIONS = [
    'help',
    'setup',
    'importv5',
    'start',
    'flips',
    'toggle',
    'stop',
    'streamer',
    'refuel',
    'sell',
    'bzcleanup',
    'croesus',
    'hotm',
    'addvein',
    'profit',
    'sacks',
    'goto',
    'fly',
    'ew',
    'status',
    'dump',
    'compute',
    'alert',
    'notify',
];

CommandHelpGui.setRunner((id) => {
    if (id === 'oss' || id === 'canorus') V6Gui.open();
    else if (id === 'networth') NetworthGui.show();
    else handleOssmCommand(id);
});

entryResources.command('canorus', handleOssmCommand, OSS_TAB_COMPLETIONS);
entryResources.command('oss', handleOssmCommand, OSS_TAB_COMPLETIONS);
entryResources.command('ossm', handleOssmCommand, OSS_TAB_COMPLETIONS);
entryResources.command('v6', handleOssmCommand, OSS_TAB_COMPLETIONS);
entryResources.command('networth', (player) => NetworthGui.show(player));
entryResources.command('v6gui', () => V6Gui.open());
entryResources.command('v6dump', (subcmd) => handleDumpCommand(subcmd));
entryResources.command('v6debug', (subcmd, a1, a2, a3) => handleOssmCommand(subcmd || 'status', a1, a2, a3), OSS_TAB_COMPLETIONS);
entryResources.command('v6refuel', () => AutoRefuel.triggerRefuel('/v6refuel'));
entryResources.command('v6sell', () => AutoSell.triggerSell('/v6sell'));
entryResources.command('v6croesus', (subcmd, arg1) => handleCroesusCommand(subcmd, arg1), ['go', 'api', 'alwaysbuy', 'worthless', 'reset']);

entryResources.activate();

