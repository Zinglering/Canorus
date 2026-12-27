// The color schemes and the arithmetic behind them: no game in here, tools/test_theme.mjs checks every scheme for readable text.
// Order of the colors: background, surface, raised, hover, border, strong border, text, muted text, accent, success, warning, danger. The two in
// Apple's system colors have two more: the fill under white text and a switch that is on.
//
// Graphite is taken from Radix Colors (MIT), the others from Catppuccin, Rose Pine, Gruvbox (MIT), Tokyo Night and Nord (Apache 2.0). Muted and
// danger tones are lightened where the originals are too dark to read as small text.
export const SCHEMES = {
    'Apple Dark': [0x161617, 0x1e1e20, 0x29292c, 0x353539, 0x3d3d41, 0x6c6c72, 0xf5f5f7, 0xacacb2, 0x409cff, 0x30d158, 0xffd60a, 0xff7a73, 0x0a6cdb, 0x30d158],
    'Apple Light': [0xececee, 0xf5f5f7, 0xffffff, 0xe9e9ed, 0xd6d6db, 0x8e8e93, 0x1d1d1f, 0x5a5a5f, 0x0066cc, 0x1b7a36, 0x855000, 0xc9000f, 0x0066cc, 0x34c759],
    Graphite: [0x111113, 0x18191b, 0x212225, 0x272a2d, 0x363a3f, 0x5a6169, 0xedeef0, 0xb0b4ba, 0x3b9eff, 0x71d083, 0xffca16, 0xff9592],
    'Canorus Lime': [0x0b0c0e, 0x111317, 0x191c22, 0x20242c, 0x2f353f, 0x565e6c, 0xeef1f4, 0x9aa2b0, 0xc8ff2e, 0x5eead4, 0xf5c451, 0xff7a90],
    'Tokyo Night': [0x16161e, 0x1a1b26, 0x24283b, 0x292e42, 0x3b4261, 0x565f89, 0xc0caf5, 0xa9b1d6, 0x7aa2f7, 0x9ece6a, 0xe0af68, 0xf7768e],
    Catppuccin: [0x11111b, 0x1e1e2e, 0x282839, 0x313244, 0x45475a, 0x6c7086, 0xcdd6f4, 0xa6adc8, 0xcba6f7, 0xa6e3a1, 0xf9e2af, 0xf38ba8],
    'Rose Pine': [0x191724, 0x1f1d2e, 0x26233a, 0x2f2b45, 0x403d52, 0x6e6a86, 0xe0def4, 0xaeaac6, 0xc4a7e7, 0x9ccfd8, 0xf6c177, 0xf08aa8],
    Gruvbox: [0x1d2021, 0x282828, 0x32302f, 0x3c3836, 0x504945, 0x7c6f64, 0xebdbb2, 0xc8b89d, 0xfe8019, 0xb8bb26, 0xfabd2f, 0xff8a75],
    Nord: [0x2a303b, 0x2e3440, 0x3b4252, 0x434c5e, 0x4c566a, 0x7b88a1, 0xeceff4, 0xb9c2d1, 0x88c0d0, 0xa3be8c, 0xebcb8b, 0xe5a0a7],
    Light: [0xe8e8ec, 0xfcfcfd, 0xf0f0f3, 0xe8e8ec, 0xcdced6, 0x8b8d98, 0x1c2024, 0x5b606a, 0x0a66b8, 0x1f7a4d, 0x8a5a00, 0xce2c31],
};

const parts = (rgb) => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
const join = (r, g, b) => (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);

export function mix(a, b, t) {
    const p = parts(a);
    const q = parts(b);
    return join(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t);
}

function luminance(rgb) {
    const p = parts(rgb).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4)));
    return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
}

// WCAG contrast: 4.5 is the least for small text, 3 for controls.
export function contrast(a, b) {
    const x = luminance(a);
    const y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function fromHue(hue, saturation, lightness) {
    const f = (n) => {
        const k = (n + hue / 30) % 12;
        return 255 * (lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };
    return join(f(0), f(8), f(4));
}

// All colors of a scheme as 0xRRGGBB, by what they are for. `hue` (0 to 359) replaces the accent, below 0 keeps the scheme's own.
export function buildScheme(name, hue) {
    const c = SCHEMES[name] || SCHEMES['Apple Dark'];
    const dark = luminance(c[1]) < 0.2;
    let accent = c[8];
    if (hue >= 0) {
        // As vivid as it can be while it still reads as text on every surface.
        let lightness = dark ? 0.55 : 0.5;
        accent = fromHue(hue, 0.85, lightness);
        while (Math.min(contrast(accent, c[2]), contrast(accent, c[1])) < 4.6 && lightness > 0.05 && lightness < 0.95) {
            lightness += dark ? 0.02 : -0.02;
            accent = fromHue(hue, 0.85, lightness);
        }
    }
    // White on a filled button, as Apple has it, with the fill dark enough for it. The other schemes fill with the accent itself.
    let fill = c[12] ? (hue >= 0 ? accent : c[12]) : accent;
    while (c[12] && contrast(fill, 0xffffff) < 4.6) fill = mix(fill, 0x000000, 0.04);
    const on = (fill) => (contrast(fill, 0x0b0c0e) >= contrast(fill, 0xffffff) ? 0x0b0c0e : 0xffffff);
    return {
        dark,
        bg: c[0],
        surface: c[1],
        sunk: mix(c[0], 0x000000, dark ? 0.2 : 0.03), // the sidebar, one step behind the window
        raised: c[2],
        hover: c[3],
        border: c[4],
        borderStrong: c[5],
        text: c[6],
        muted: c[7],
        accent,
        onAccent: on(accent),
        accentHover: mix(accent, dark ? 0xffffff : 0x000000, 0.14),
        fill,
        onFill: on(fill),
        fillHover: mix(fill, dark && !c[12] ? 0xffffff : 0x000000, 0.12),
        toggle: c[13] || accent,
        knob: 0xffffff,
        success: c[9],
        warning: c[10],
        danger: c[11],
        onDanger: on(c[11]),
    };
}
