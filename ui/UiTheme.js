// What everything on the screen is drawn with: the current colors (THEME), the fonts and a few basic shapes. All sizes are GUI units, two pixels
// each at GUI scale 2.

import { ConfigStore } from '../config/ConfigStore';
import {
    Identifier,
    JavaFile,
    SoundCategory,
    SoundEvent,
    getMinecraft,
    getRawWorld,
    isWorldReady,
    normalizeTypedChar,
    rgbaToSignedColor,
    safeJavaType
} from '../core/Compat';
import { SCHEMES, buildScheme, mix } from './Schemes';

const CTFont = safeJavaType('com.chattriggers.ctjs.api.render.Font');
const JavaFileInputStream = safeJavaType('java.io.FileInputStream');
// The renderer centers the whole line, with the room for accents above it, which leaves the letters too low. By this part of the size they go up.
const lift = {};

// SF Pro where it is on this computer (it may not be passed on, so it is not among our files), then Windows' own interface font, then ours.
function loadFont(name, own, system) {
    const files = [new JavaFile(system)];
    try {
        const folder = new JavaFile(getMinecraft().gameDirectory, 'config/ChatTriggers');
        files.unshift(new JavaFile(folder, 'assets/' + own));
        files.push(new JavaFile(folder, 'modules/Canorus/assets/canorus_sans.ttf'));
    } catch (error) {}
    for (let i = 0; i < files.length; i++) {
        try {
            if (!files[i].isFile()) continue;
            const stream = new JavaFileInputStream(files[i]);
            const font = new CTFont(name, stream);
            stream.close();
            lift[name] = String(files[i].getName()) === own ? 0.045 : 0.1;
            return font;
        } catch (error) {}
    }
    return Render2D.getDefaultFont();
}

const REGULAR = loadFont('CanorusRegular', 'SF-Pro-Display-Medium.ttf', 'C:/Windows/Fonts/segoeui.ttf');
const BOLD = loadFont('CanorusBold', 'Bold.ttf', 'C:/Windows/Fonts/seguisb.ttf');

export const FontSizes = { BODY: 8, TITLE: 9, HEAD: 14 };
export const RADIUS = { WINDOW: 11, CARD: 8, CONTROL: 5 };
export const TypingState = { isTyping: false };

// ---- Colors ---------------------------------------------------------------------------------------------------------------

export const color = (rgb, alpha) => rgbaToSignedColor((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, alpha === undefined ? 255 : Math.round(Math.max(0, Math.min(1, alpha)) * 255));

// Read these while drawing and never copy them: a change of scheme overwrites them in place.
export const THEME = {};
export const RGB = {}; // the same as 0xRRGGBB, to mix or to see through

const SETTINGS = 'Appearance';
const DEFAULTS = { scheme: 'Apple Dark', hue: -1, blur: true, calm: false, hudOpacity: 92, hudScale: 100, hudX: 14, hudY: 14, hudRight: false, hudBottom: false };
export const Appearance = {};

export function applyAppearance(patch) {
    Object.keys(DEFAULTS).forEach((key) => {
        if (patch && patch[key] !== undefined) ConfigStore.setValue(SETTINGS, key, patch[key]);
        const saved = ConfigStore.getValue(SETTINGS, key, DEFAULTS[key]);
        Appearance[key] = typeof saved === typeof DEFAULTS[key] ? saved : DEFAULTS[key];
    });
    if (!SCHEMES[Appearance.scheme]) Appearance.scheme = DEFAULTS.scheme;
    Object.assign(RGB, buildScheme(Appearance.scheme, Appearance.hue));
    Object.keys(RGB).forEach((key) => {
        if (key !== 'dark') THEME[key] = color(RGB[key]);
    });
    THEME.scrim = color(RGB.dark ? 0x000000 : 0x20242a, 0.55);
    THEME.shadow = color(0x000000, RGB.dark ? 0.5 : 0.28);
}
applyAppearance();

// A color between two of the theme, for hover fades.
export const blend = (from, to, t) => (t <= 0 ? color(RGB[from]) : color(mix(RGB[from], RGB[to], Math.min(1, t))));
export const faded = (name, alpha) => color(RGB[name], alpha);
export const accentRgb = () => [(RGB.accent >> 16) & 255, (RGB.accent >> 8) & 255, RGB.accent & 255];

// ---- Text -----------------------------------------------------------------------------------------------------------------

const widths = new Map();
const cuts = new Map();
const CACHE_LIMIT = 1500;
const LEFT = 17;
const CENTER = 18;

export function getTextWidth(text, size, bold) {
    const str = String(text === undefined || text === null ? '' : text);
    if (!str) return 0;
    const key = (bold ? 'b' : 'r') + size + '|' + str;
    const hit = widths.get(key);
    if (hit !== undefined) return hit;
    const w = Number(Render2D.textWidth(str, size, bold ? BOLD : REGULAR) || 0);
    if (widths.size >= CACHE_LIMIT) widths.clear();
    widths.set(key, w);
    return w;
}

// `y` is the middle of the letters.
const raised = (y, size, bold) => y - size * (lift[bold ? 'CanorusBold' : 'CanorusRegular'] || 0);
export function drawText(text, x, y, size, col, bold) {
    Render2D.text(String(text === undefined || text === null ? '' : text), x, raised(y, size, bold), size, col, bold ? BOLD : REGULAR, LEFT);
}
export function drawCentered(text, x, y, size, col, bold) {
    Render2D.text(String(text), x, raised(y, size, bold), size, col, bold ? BOLD : REGULAR, CENTER);
}
export function drawRight(text, x, y, size, col, bold) {
    drawText(text, x - getTextWidth(text, size, bold), y, size, col, bold);
}

export function cut(text, maxWidth, size, bold) {
    const str = String(text || '');
    if (getTextWidth(str, size, bold) <= maxWidth) return str;
    const key = (bold ? 'b' : 'r') + size + '|' + Math.floor(maxWidth) + '|' + str;
    const hit = cuts.get(key);
    if (hit !== undefined) return hit;
    let lo = 0;
    let hi = str.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (getTextWidth(str.slice(0, mid).trim() + '…', size, bold) <= maxWidth) lo = mid;
        else hi = mid - 1;
    }
    const out = str.slice(0, lo).trim() + '…';
    if (cuts.size >= CACHE_LIMIT) cuts.clear();
    cuts.set(key, out);
    return out;
}

const wraps = new Map();
export function wrap(text, maxWidth, size) {
    const key = size + '|' + Math.floor(maxWidth) + '|' + text;
    const hit = wraps.get(key);
    if (hit) return hit;
    const lines = [];
    String(text || '').split(' ').forEach((word) => {
        const last = lines[lines.length - 1];
        if (last === undefined || getTextWidth(last + ' ' + word, size) > maxWidth) lines.push(cut(word, maxWidth, size));
        else lines[lines.length - 1] = last + ' ' + word;
    });
    if (wraps.size >= 400) wraps.clear();
    wraps.set(key, lines);
    return lines;
}

// ---- Shapes ---------------------------------------------------------------------------------------------------------------

export function drawRect(x, y, w, h, col) {
    Render2D.drawRect(x, y, w, h, col);
}
export function drawRound(x, y, w, h, radius, col) {
    Render2D.drawRoundedRect(x, y, w, h, Math.min(radius, w / 2, h / 2), col);
}
// A filled shape with a border of one pixel at GUI scale 2.
export function drawBox(x, y, w, h, radius, fill, border) {
    drawRound(x, y, w, h, radius, border);
    drawRound(x + 0.5, y + 0.5, w - 1, h - 1, Math.max(0, radius - 0.5), fill);
}
export function drawLine(x1, y1, x2, y2, width, col) {
    Render2D.drawLine(x1, y1, x2, y2, width, col);
}
export function drawCircle(x, y, radius, col) {
    Render2D.drawCircle(x, y, radius, col);
}
// The white handle of a switch or a slider, with a hint of shadow so it stands out on white too.
export function drawKnob(x, y, radius, col) {
    drawCircle(x, y + 0.5, radius + 0.75, color(0x000000, 0.22));
    drawCircle(x, y, radius, col);
}
export function drawCross(x, y, size, col) {
    drawLine(x - size, y - size, x + size, y + size, 1, col);
    drawLine(x - size, y + size, x + size, y - size, 1, col);
}
export function drawChevron(x, y, size, col, up) {
    const d = up ? -1 : 1;
    drawLine(x - size, y - (size / 2) * d, x, y + (size / 2) * d, 1, col);
    drawLine(x, y + (size / 2) * d, x + size, y - (size / 2) * d, 1, col);
}
export function scissor(x, y, w, h) {
    Render2D.scissor(x, y, w, h);
}
export function resetScissor() {
    Render2D.resetScissor();
}
export const screenSize = () => ({ w: Number(Render2D.screen.getWidth() || 640), h: Number(Render2D.screen.getHeight() || 360) });

export const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
export const isInside = (x, y, r) => !!r && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;

// ---- Typing, tooltips and sound: shared by the controls ---------------------------------------------------------------------

let activeGuiHost = null;
let tooltip = '';

export function setActiveGuiHost(gui) {
    activeGuiHost = gui || null;
}
export function isGuiHostOpen() {
    if (activeGuiHost && typeof activeGuiHost.isOpen === 'function') return !!activeGuiHost.isOpen();
    return Client.isInGui();
}
export function emitTooltip(text) {
    if (text) tooltip = String(text);
}
export function takeTooltip() {
    const text = tooltip;
    tooltip = '';
    return text;
}

export function setTextInputArea(rect) {
    try {
        const kb = Keyboard.INSTANCE;
        if (rect && kb && typeof kb.setTextInputArea === 'function') kb.setTextInputArea(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    } catch (error) {}
}
export function startTextInput(rect) {
    if (!activeGuiHost) return;
    try {
        const kb = Keyboard.INSTANCE;
        if (kb && typeof kb.startTextInput === 'function') kb.startTextInput(activeGuiHost);
        setTextInputArea(rect);
    } catch (error) {}
}
export function stopTextInput() {
    if (!activeGuiHost) return;
    try {
        const kb = Keyboard.INSTANCE;
        if (kb && typeof kb.stopTextInput === 'function') kb.stopTextInput(activeGuiHost);
    } catch (error) {}
}
export function getTypedCharacter(char, keyCode) {
    return normalizeTypedChar(char, keyCode);
}

export function playClickSound() {
    if (!isWorldReady()) return;
    const world = getRawWorld();
    if (!world || typeof world.playPlayerSound !== 'function') return;
    try {
        world.playPlayerSound(SoundEvent.createVariableRangeEvent(Identifier.fromNamespaceAndPath('minecraft', 'ui.button.click')), SoundCategory.MASTER, 0.25, 1.0);
    } catch (error) {}
}
