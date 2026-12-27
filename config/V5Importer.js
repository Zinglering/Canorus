// Canorus V5 Settings Importer:
// Detects an existing V5 installation (V5Config/config.json, webhook.json, saved routes)
// and safely ports matching module settings, dropdowns, routes, and webhooks into Canorus.
// Strictly read-only on V5Config/ — never modifies V5 files!

import { JavaFile, getMinecraft } from '../core/Compat';
import { MacroCoordinator } from '../core/Lifecycle';
import { ConfigStore } from './ConfigStore';

const SETTING_ALIASES = {
    prioritzetitanium: 'prefertitanium',
    prioritizetitanium: 'prefertitanium',
    prioritisegraymithril: 'prioritizegraymithril',
    blockreach: 'reach',
    attackcps: 'cps',
    pathfindingthreshold: 'pathfindthreshold',
    combatrotationspeed: 'rotationspeed',
    sneakwhilemining: 'sneakmode',
    precisionminer: 'precisionminer',
    movement: 'veinmovement',
    autoreroll: 'autoreroll',
};

const MODULE_ALIASES = {
    'bazaar flipper': 'Bazaar to NPC',
    'bazaar npc': 'Bazaar to NPC',
    'gemstone macro': 'Gemstone Macro',
    'powder macro': 'Powder Macro',
    'commission macro': 'Commission Macro',
    'glacite commission': 'Glacite Commission Macro',
    'mining bot': 'Mining Bot',
    'combat bot': 'Combat Bot',
    'scatha macro': 'Scatha Macro',
    'auto experiments': 'Auto Experiments',
    'auto croesus': 'Auto Croesus',
    'auto refuel': 'Auto Drill Refuel',
    'auto sell': 'Auto Sell',
    'route walker': 'Route Walker',
    'pest macro': 'Pest Macro',
    'visitor macro': 'Visitor Macro',
};

function normKey(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

function readJsonSafe(dirName, fileName) {
    try {
        if (!FileLib.exists(dirName, fileName)) return null;
        const raw = FileLib.read(dirName, fileName);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch (error) {
        return null;
    }
}

function listRouteFiles(subDir) {
    const out = [];
    try {
        const mc = getMinecraft();
        const dir = new JavaFile(mc.gameDirectory, 'config/ChatTriggers/modules/V5Config/' + subDir);
        if (!dir.exists() || !dir.isDirectory()) return out;
        const files = dir.listFiles();
        if (!files) return out;
        const len = typeof files.length === 'number' ? files.length : 0;
        for (let i = 0; i < len; i++) {
            const f = files[i];
            if (!f || !f.isFile()) continue;
            const name = String(f.getName() || '');
            if (!name.endsWith('.json') || name === 'empty.json') continue;
            out.push({ name, file: f });
        }
    } catch (error) {}
    return out;
}

export function detectV5Installation() {
    const cfg = readJsonSafe('V5Config', 'config.json');
    const webhook = readJsonSafe('V5Config', 'webhook.json');
    const gemRoutes = listRouteFiles('GemstoneRoutes');
    const walkRoutes = listRouteFiles('RoutewalkerRoutes');
    const oreRoutes = listRouteFiles('OreRoutes');

    let moduleCount = 0;
    let settingCount = 0;
    if (cfg && typeof cfg === 'object') {
        const keys = Object.keys(cfg);
        moduleCount = keys.length;
        for (let i = 0; i < keys.length; i++) {
            const sec = cfg[keys[i]];
            if (sec && typeof sec === 'object') {
                settingCount += Object.keys(sec).length;
            }
        }
    }

    const hasWebhook = !!(webhook && typeof webhook === 'object' && (webhook.url || webhook.endpoint || webhook.webhookUrl));
    const routeCount = gemRoutes.length + walkRoutes.length + oreRoutes.length;
    const found = moduleCount > 0 || hasWebhook || routeCount > 0;

    return {
        found,
        moduleCount,
        settingCount,
        routeCount,
        hasWebhook,
    };
}

function resolveTargetModule(v5ModName) {
    const direct = MacroCoordinator.get(v5ModName);
    if (direct) return direct;
    const lower = String(v5ModName || '').trim().toLowerCase();
    if (MODULE_ALIASES[lower]) {
        const aliased = MacroCoordinator.get(MODULE_ALIASES[lower]);
        if (aliased) return aliased;
    }
    const normTarget = normKey(v5ModName);
    const all = MacroCoordinator.getAll();
    for (let i = 0; i < all.length; i++) {
        const m = all[i];
        if (!m) continue;
        if (normKey(m.name) === normTarget) return m;
    }
    return null;
}

function extractV5DropdownLabel(arr) {
    if (!Array.isArray(arr)) return null;
    for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        if (it && it.enabled === true && it.name) return String(it.name);
    }
    return null;
}

function applyDescriptorValue(desc, rawVal) {
    if (!desc || typeof desc.setValue !== 'function') return false;
    if (desc.type === 'toggle') {
        if (typeof rawVal === 'boolean') {
            desc.setValue(rawVal);
            return true;
        }
        return false;
    }
    if (desc.type === 'slider') {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) return false;
        const clamped = Math.max(Number(desc.min), Math.min(Number(desc.max), num));
        desc.setValue(clamped);
        return true;
    }
    if (desc.type === 'text') {
        if (typeof rawVal === 'string') {
            desc.setValue(rawVal);
            return true;
        }
        return false;
    }
    if (desc.type === 'dropdown' && Array.isArray(desc.options)) {
        let wanted = null;
        if (Array.isArray(rawVal)) {
            wanted = extractV5DropdownLabel(rawVal);
        } else if (typeof rawVal === 'string') {
            wanted = rawVal;
        } else if (typeof rawVal === 'boolean' && normKey(desc.title) === 'sneakmode') {
            wanted = rawVal ? 'Always While Mining' : 'Off';
        }
        if (wanted) {
            const wn = normKey(wanted);
            for (let i = 0; i < desc.options.length; i++) {
                if (normKey(desc.options[i]) === wn || String(desc.options[i]).toLowerCase().includes(wanted.toLowerCase())) {
                    desc.setValue(i);
                    return true;
                }
            }
        }
        if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
            const idx = Math.max(0, Math.min(desc.options.length - 1, Math.floor(rawVal)));
            desc.setValue(idx);
            return true;
        }
    }
    return false;
}

export function importV5Settings() {
    const cfg = readJsonSafe('V5Config', 'config.json');
    let modulesMatched = 0;
    let settingsImported = 0;
    let routesCopied = 0;
    let webhookImported = false;

    if (cfg && typeof cfg === 'object') {
        const v5ModNames = Object.keys(cfg);
        for (let i = 0; i < v5ModNames.length; i++) {
            const v5ModName = v5ModNames[i];
            const section = cfg[v5ModName];
            if (!section || typeof section !== 'object') continue;
            const mod = resolveTargetModule(v5ModName);
            if (!mod || typeof mod.getSettingDescriptors !== 'function') continue;

            const descriptors = mod.getSettingDescriptors();
            if (!Array.isArray(descriptors) || descriptors.length === 0) continue;

            const descByNorm = new Map();
            for (let d = 0; d < descriptors.length; d++) {
                descByNorm.set(normKey(descriptors[d].title), descriptors[d]);
            }

            let modPorted = 0;
            const settingKeys = Object.keys(section);
            for (let s = 0; s < settingKeys.length; s++) {
                const rawKey = settingKeys[s];
                const nk = normKey(rawKey);
                const mappedKey = SETTING_ALIASES[nk] || nk;
                let desc = descByNorm.get(nk) || descByNorm.get(mappedKey);
                if (!desc) continue;
                try {
                    if (applyDescriptorValue(desc, section[rawKey])) {
                        modPorted++;
                        settingsImported++;
                    }
                } catch (error) {}
            }
            if (modPorted > 0) modulesMatched++;
        }
    }

    // Port Discord webhook URL if configured in V5Config/webhook.json
    const webhook = readJsonSafe('V5Config', 'webhook.json');
    if (webhook && typeof webhook === 'object') {
        const url = String(webhook.url || webhook.endpoint || webhook.webhookUrl || '').trim();
        if (url && url.startsWith('https://')) {
            ConfigStore.setValue('Webhooks', 'url', url);
            webhookImported = true;
        }
    }

    // Port custom saved routes from V5Config into CanorusConfig (non-destructive)
    const routeDirs = ['GemstoneRoutes', 'RoutewalkerRoutes', 'OreRoutes'];
    for (let d = 0; d < routeDirs.length; d++) {
        const sub = routeDirs[d];
        const files = listRouteFiles(sub);
        for (let i = 0; i < files.length; i++) {
            const rel = sub + '/' + files[i].name;
            try {
                if (!FileLib.exists('CanorusConfig', rel)) {
                    const content = FileLib.read('V5Config', rel);
                    if (content && content.trim().length > 4) {
                        FileLib.write('CanorusConfig', rel, content, true);
                        routesCopied++;
                    }
                }
            } catch (error) {}
        }
    }

    ConfigStore.flush();

    return {
        ok: true,
        modulesMatched,
        settingsImported,
        routesCopied,
        webhookImported,
    };
}
