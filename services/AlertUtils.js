// V6 AlertUtils: signed int32 ARGB colors, WindowCompat focus, ResourceTracker-managed
// Render2D overlay & worldUnload teardown, KeybindStore persistence, and fail-closed macro stop.

import {
    AudioSystem,
    FloatControl,
    JavaFile,
    WindowCompat,
    rgbaToSignedColor,
    toSignedColor
} from '../core/Compat';
import { MacroCoordinator } from '../core/Lifecycle';
import { KeybindStore, createResourceTracker } from '../core/Resources';
import { FontSizes, RADIUS, THEME, drawBox, drawCentered, drawRect, faded, getTextWidth } from '../ui/UiTheme';

const GLOBAL_ASSETS_DIR = new JavaFile('./config/ChatTriggers/assets');
const ALERT_RED = toSignedColor(0xffff0000);
const ALERT_WHITE = toSignedColor(0xffffffff);
const ALERT_SCREEN_TINT = rgbaToSignedColor(255, 0, 0, 120);

class AlertUtilsService {
    constructor() {
        this._clip = null;
        this._audioStream = null;
        this._gainControl = null;
        this._loadedSoundName = null;
        this._soundFileName = 'Tave Check.wav';
        this._soundEnabled = true;
        this._focusWindow = true;
        this._showOverlay = true;
        this._isAlerting = false;
        this._headline = 'V6 ALERT: MACRO CHECK DETECTED!';

        this._lifecycleResources = createResourceTracker('AlertUtilsLifecycle');
        this._overlayResources = createResourceTracker('AlertUtilsOverlay');

        this._cancelKeyBind = KeybindStore.create('Cancel Alert Reaction', Keyboard.KEY_K, 'v6_core', () => {
            if (!this._isAlerting) return;
            ChatLib.chat('&c[V6 Alert] &fReaction disabled via keybind.');
            this.disableReaction();
        });

        this._overlayResources.render2D(() => this._renderOverlay());

        this._lifecycleResources.on('worldUnload', () => {
            if (this._isAlerting) this.disableReaction();
        });
        this._lifecycleResources.onCleanup(() => {
            this.disableReaction();
            this._closeSound();
        });
        this._lifecycleResources.activate();
    }

    isAlerting() {
        return this._isAlerting;
    }

    setSoundEnabled(enabled) {
        this._soundEnabled = enabled !== false;
    }

    configure(partial) {
        if (!partial || typeof partial !== 'object') return;
        if (partial.playSound !== undefined) this._soundEnabled = !!partial.playSound;
        if (partial.focusWindow !== undefined) this._focusWindow = !!partial.focusWindow;
        if (partial.showOverlay !== undefined) this._showOverlay = !!partial.showOverlay;
    }

    getConfig() {
        return {
            playSound: this._soundEnabled,
            focusWindow: this._focusWindow,
            showOverlay: this._showOverlay,
        };
    }

    setAlertSound(fileName) {
        if (typeof fileName === 'string' && fileName.length > 0) {
            this._soundFileName = fileName;
        }
    }

    getCancelKeyName() {
        try {
            const code = this._cancelKeyBind?.getKeyCode?.();
            if (code === undefined || code === null || code <= 0) return 'Unbound';
            return String(this._cancelKeyBind.getKeyName() || 'K');
        } catch (error) {
            return 'K';
        }
    }

    triggerReaction(options) {
        if (this._isAlerting) return;
        const opts = options || {};
        this._headline = typeof opts.headline === 'string' && opts.headline.length > 0 ? opts.headline : 'V6 ALERT: MACRO CHECK DETECTED!';

        // Fail closed: stop all active macros and release all movement/rotation/GUI leases
        if (opts.stopMacros !== false) {
            MacroCoordinator.stopAllMacros('alert_reaction');
        }

        const keyName = this.getCancelKeyName();
        ChatLib.chat('&c[V6 Alert] &fAlert triggered! Press &c&l' + keyName + '&r &fto dismiss.');

        this._isAlerting = true;
        if (this._soundEnabled) this.playSound();
        if (this._focusWindow) WindowCompat.focusWindow();
        if (this._showOverlay) this._overlayResources.activate();
    }

    disableReaction() {
        this._isAlerting = false;
        this.stopSound();
        this._overlayResources.deactivate();
    }

    playSound() {
        if (!this._soundEnabled) return;
        if (!this._clip || this._loadedSoundName !== this._soundFileName) {
            this._loadSoundFile();
        }
        if (this._clip) {
            try {
                this._clip.stop();
                this._clip.setFramePosition(0);
                this._clip.start();
            } catch (error) {
                console.error('[V6 AlertUtils Sound Error]: ' + error);
            }
        }
    }

    stopSound() {
        if (this._clip) {
            try {
                if (this._clip.isRunning()) this._clip.stop();
            } catch (error) {}
        }
    }

    _loadSoundFile() {
        this._closeSound();
        const candidate = !this._soundFileName || this._soundFileName.includes('undefined') ? 'Tave Check.wav' : this._soundFileName;
        this._loadedSoundName = candidate;

        const soundFile = new JavaFile(GLOBAL_ASSETS_DIR, 'failsafes/sounds/' + candidate);
        if (!soundFile.exists()) return;

        try {
            this._audioStream = AudioSystem.getAudioInputStream(soundFile);
            this._clip = AudioSystem.getClip();
            this._clip.open(this._audioStream);
            if (this._clip.isControlSupported(FloatControl.Type.MASTER_GAIN)) {
                this._gainControl = this._clip.getControl(FloatControl.Type.MASTER_GAIN);
            }
        } catch (error) {
            this._closeSound();
            console.error('[V6 AlertUtils LoadSound Error]: ' + error);
        }
    }

    _closeSound() {
        if (this._clip) {
            try {
                this._clip.stop();
                this._clip.close();
            } catch (error) {}
            this._clip = null;
        }
        if (this._audioStream) {
            try {
                this._audioStream.close();
            } catch (error) {}
            this._audioStream = null;
        }
        this._gainControl = null;
    }

    _renderOverlay() {
        if (!this._isAlerting) return;
        const screenW = Render2D.screen.getWidth();
        const screenH = Render2D.screen.getHeight();
        const line1 = this._headline;
        const key = this.getCancelKeyName();
        const subText = 'Press ' + key + ' to dismiss';
        const pulse = 0.72 + 0.28 * Math.sin(Date.now() * 0.008);

        try {
            Render2D.save();
            if (!Client.isInChat()) {
                drawRect(0, 0, screenW, screenH, faded('danger', 0.16 * pulse));
                drawRect(0, 0, screenW, 3, faded('danger', pulse));
                drawRect(0, screenH - 3, screenW, 3, faded('danger', pulse));
            }
            const w = Math.max(220, getTextWidth(line1, 14, true) + 50);
            const x = (screenW - w) / 2;
            const y = screenH * 0.24;
            Render2D.drawDropShadow(x, y + 4, w, 56, RADIUS.WINDOW, 22, 0, THEME.shadow);
            drawBox(x, y, w, 56, RADIUS.WINDOW, THEME.surface, THEME.danger);
            drawCentered(line1, screenW / 2, y + 21, 14, THEME.danger, true);
            drawCentered(subText, screenW / 2, y + 40, FontSizes.TITLE, THEME.text);
            Render2D.restore();
        } catch (error) {
            console.error('[Canorus AlertUtils Render Error]: ' + error);
        }
    }
}

export const AlertUtils = new AlertUtilsService();
