// V6 ConfigStore: single-writer persistent JSON store at CanorusConfig/config.json.
// Debounces disk flushes on tick and flushes immediately on gameUnload.

import { JavaFile } from '../core/Compat';
import { createResourceTracker } from '../core/Resources';

const CONFIG_ROOT = 'CanorusConfig';
const CONFIG_FILE = 'config.json';
const FLUSH_DEBOUNCE_MS = 250;

class ConfigStoreImpl {
    constructor() {
        this._data = {};
        this._dirty = false;
        this._dirtySince = 0;

        this._ensureDir();
        this._load();

        this._resources = createResourceTracker('CanorusConfigStore');
        this._resources.on('tick', () => {
            if (this._dirty && Date.now() - this._dirtySince >= FLUSH_DEBOUNCE_MS) {
                this.flush();
            }
        });
        this._resources.onCleanup(() => this.flush());
        this._resources.activate();
    }

    _ensureDir() {
        try {
            const dir = new JavaFile('./config/ChatTriggers/modules', CONFIG_ROOT);
            if (!dir.exists()) dir.mkdirs();
        } catch (error) {
            console.error('[V6 ConfigStore mkdir Error]: ' + error);
        }
    }

    _load() {
        try {
            if (!FileLib.exists(CONFIG_ROOT, CONFIG_FILE)) {
                this._data = {};
                return;
            }
            const raw = FileLib.read(CONFIG_ROOT, CONFIG_FILE);
            if (!raw) {
                this._data = {};
                return;
            }
            const parsed = JSON.parse(raw);
            this._data = parsed && typeof parsed === 'object' ? parsed : {};
        } catch (error) {
            console.error('[V6 ConfigStore Load Error] resetting corrupt config.json: ' + error);
            this._data = {};
            this._markDirty();
        }
    }

    _markDirty() {
        this._dirty = true;
        if (this._dirtySince === 0) this._dirtySince = Date.now();
    }

    getModuleConfig(moduleName) {
        const key = String(moduleName || 'Global');
        if (!this._data[key] || typeof this._data[key] !== 'object') {
            this._data[key] = {};
        }
        return this._data[key];
    }

    getValue(moduleName, settingKey, defaultValue) {
        const mod = this.getModuleConfig(moduleName);
        if (Object.prototype.hasOwnProperty.call(mod, settingKey)) {
            return mod[settingKey];
        }
        return defaultValue;
    }

    setValue(moduleName, settingKey, value) {
        const mod = this.getModuleConfig(moduleName);
        if (mod[settingKey] === value) return;
        mod[settingKey] = value;
        this._markDirty();
    }

    flush() {
        if (!this._dirty) return;
        this._dirty = false;
        this._dirtySince = 0;
        try {
            this._ensureDir();
            FileLib.write(CONFIG_ROOT, CONFIG_FILE, JSON.stringify(this._data, null, 2));
        } catch (error) {
            console.error('[V6 ConfigStore Save Error]: ' + error);
        }
    }
}

export const ConfigStore = new ConfigStoreImpl();
