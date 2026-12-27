// The first start: take over the settings of V5 if there are any, choose a color scheme, and that is it.

import { ConfigStore } from '../config/ConfigStore';
import { detectV5Installation, importV5Settings } from '../config/V5Importer';
import { scheduleTicks } from '../core/Concurrency';
import { showNotification } from '../services/NotificationManager';
import { V6Gui } from './CanorusGui';
import { SCHEMES } from './Schemes';
import { Screen } from './Screen';
import { Appearance, FontSizes, RADIUS, THEME, applyAppearance, blend, cut, drawRight, drawRound, drawText, wrap } from './UiTheme';

const SETUP_NS = '__canorus_setup__';
const BODY = FontSizes.BODY;

class SetupScreen extends Screen {
    constructor() {
        super('Canorus Setup', 'Set up Canorus', 520, 266);
        this.step = 0;
    }

    isFirstInstall() {
        return !ConfigStore.getValue(SETUP_NS, 'completed', false);
    }

    onOpen() {
        this.step = 0;
        this.found = detectV5Installation() || { found: false };
        this.imported = null;
    }

    // Closing it early counts as done too, or it would come back at every start.
    onClose() {
        ConfigStore.setValue(SETUP_NS, 'completed', true);
        ConfigStore.flush();
    }

    draw(area) {
        const x = area.x + 18;
        const w = area.width - 36;
        const y = area.y + 8;
        drawRight('Step ' + (this.step + 1) + ' of 2', this.headerRight, area.y - 18, BODY, THEME.muted);
        const foot = area.y + area.height - 34;
        const next = (label) => this.button({ x: x + w - 110, y: foot, width: 110, height: 21 }, label, 'main', () => this.step++);
        const para = (text, at) => {
            const lines = wrap(text, w, BODY);
            for (let i = 0; i < lines.length; i++) drawText(lines[i], x, at + i * 12, BODY, THEME.muted);
            return at + lines.length * 12;
        };

        if (this.step === 0) {
            drawText('Welcome', x, y, FontSizes.TITLE, THEME.text, true);
            const f = this.found;
            if (f.found && !this.imported) {
                const at = para('Your V5 settings are still here: ' + f.moduleCount + ' modules, ' + f.settingCount + ' settings and ' + f.routeCount + ' routes' + (f.hasWebhook ? ', and your webhook' : '') + '.', y + 18);
                para('Canorus can take them over. The V5 folder stays as it is.', at + 6);
                this.button({ x, y: foot, width: 110, height: 21 }, 'Start fresh', null, () => this.step++);
                this.button({ x: x + w - 130, y: foot, width: 130, height: 21 }, 'Take over my settings', 'main', () => {
                    this.imported = importV5Settings();
                    showNotification('V5 settings taken over', this.imported.settingsImported + ' settings in ' + this.imported.modulesMatched + ' modules, ' + this.imported.routesCopied + ' routes.', 'SUCCESS', 4500);
                    this.step++;
                });
            } else {
                para('One short question, then everything is ready. All of it can be changed later in the menu.', y + 18);
                next('Next');
            }
            return;
        }

        drawText('Which colors do you like?', x, y, FontSizes.TITLE, THEME.text, true);
        this._choices(Object.keys(SCHEMES), x, y + 14, w, (name) => Appearance.scheme === name, (name) => applyAppearance({ scheme: name, hue: -1 }));
        drawText('Right-Shift opens the menu, G the launcher. G also stops a running macro.', x, foot - 14, BODY, THEME.muted);
        this.button({ x: x + w - 110, y: foot, width: 110, height: 21 }, 'Open the menu', 'main', () => {
            this.close();
            scheduleTicks(1, () => V6Gui.open(), { owner: 'Canorus Setup', scope: 'world' });
        });
        this.button({ x, y: foot, width: 70, height: 21 }, 'Back', null, () => this.step--);
    }

    _choices(names, x, y, w, isOn, pick) {
        const cols = names.length > 6 ? 4 : 3;
        const cw = (w - (cols - 1) * 8) / cols;
        const h = 34;
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            const box = { x: x + (i % cols) * (cw + 8), y: y + Math.floor(i / cols) * (h + 8), width: cw, height: h };
            if (isOn(name)) drawRound(box.x - 1.5, box.y - 1.5, cw + 3, h + 3, RADIUS.CARD + 1.5, THEME.text);
            drawRound(box.x, box.y, cw, h, RADIUS.CARD, blend('raised', 'hover', this.fade(name, this.over(box))));
            drawText(cut(name, cw - 20, FontSizes.TITLE, true), box.x + 10, box.y + h / 2, FontSizes.TITLE, THEME.text, true);
            this.hit(box, () => pick(name));
        }
    }
}

export const SetupGui = new SetupScreen();
