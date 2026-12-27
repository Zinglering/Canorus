// Boxes, paths and labels in the world, and the effects around the screen while a macro runs. Their color is the accent of the color scheme.

import { MCVec3, isWorldReady, rgbaToSignedColor } from '../core/Compat';
import { createResourceTracker } from '../core/Resources';
import { RGB, accentRgb } from '../ui/UiTheme';

function lerpChannel(a, b, t) {
    return Math.max(0, Math.min(255, Math.round(a + (b - a) * t)));
}

function lerpRgb(c1, c2, t) {
    return [lerpChannel(c1[0], c2[0], t), lerpChannel(c1[1], c2[1], t), lerpChannel(c1[2], c2[2], t)];
}

function rgbToSigned(rgb, alpha) {
    return rgbaToSignedColor(rgb[0], rgb[1], rgb[2], Math.max(0, Math.min(255, Math.round(alpha))));
}

function rgbToRenderColor(rgb, alpha) {
    return new RenderColor(rgb[0], rgb[1], rgb[2], Math.max(0, Math.min(255, Math.round(alpha))));
}

class EliteVisualsEngine {
    constructor() {
        this._config = {
            enabled: true,
            glowIntensity: 0.85,
            animSpeed: 0.85,
            screenEdgeGlow: false,
            crosshairHud: false,
            smooth3DTargets: true,
            show3DLabels: true,
            pathGlowRibbons: true,
            pathPulseComet: false,
            targetHalo: false,
        };
        this._lerpBoxes = new Map();
        this._paletteCache = null;
        this._paletteCacheMs = 0;
        this._paletteCacheKey = '';
        this._pathVecCache = { path: null, len: 0, offset: 0, pts: null };

        this._resources = createResourceTracker('EliteVisuals');
        this._resources.on('worldUnload', () => {
            this._lerpBoxes.clear();
            this._pathVecCache = { path: null, len: 0, offset: 0, pts: null };
        });
        this._resources.activate();
    }

    configure(patch) {
        if (!patch || typeof patch !== 'object') return;
        const c = this._config;
        if (patch.enabled !== undefined) c.enabled = !!patch.enabled;
        if (Number.isFinite(patch.glowIntensity)) c.glowIntensity = Math.max(0, Math.min(2.0, Number(patch.glowIntensity)));
        if (Number.isFinite(patch.animSpeed)) c.animSpeed = Math.max(0.2, Math.min(2.5, Number(patch.animSpeed)));
        if (patch.screenEdgeGlow !== undefined) c.screenEdgeGlow = !!patch.screenEdgeGlow;
        if (patch.crosshairHud !== undefined) c.crosshairHud = !!patch.crosshairHud;
        if (patch.smooth3DTargets !== undefined) c.smooth3DTargets = !!patch.smooth3DTargets;
        if (patch.show3DLabels !== undefined) c.show3DLabels = !!patch.show3DLabels;
        if (patch.pathGlowRibbons !== undefined) c.pathGlowRibbons = !!patch.pathGlowRibbons;
        if (patch.pathPulseComet !== undefined) c.pathPulseComet = !!patch.pathPulseComet;
        if (patch.targetHalo !== undefined) c.targetHalo = !!patch.targetHalo;
    }

    getConfig() {
        return Object.assign({}, this._config);
    }

    isEnabled() {
        return this._config.enabled;
    }

    getPhase(scale) {
        const s = Number.isFinite(scale) ? scale : 1;
        return (Date.now() * 0.001 * this._config.animSpeed * s) % 10000;
    }

    getPulse(speed) {
        return 0.5 + 0.5 * Math.sin(this.getPhase(speed || 1.8));
    }

    _attach3DColors(pal) {
        if (pal._fill3D) return pal;
        const glow = this._config.glowIntensity;
        pal._fill3D = rgbToRenderColor(pal.rgbA, Math.min(115, (28 + pal.pulse * 14) * Math.max(0.5, glow)));
        pal._wire3D = rgbToRenderColor(pal.rgbA, Math.min(245, 195 + pal.pulse * 45));
        pal._halo3D = rgbToRenderColor(pal.rgbB, Math.min(130, (48 + pal.pulse * 28) * Math.max(0.4, glow)));
        pal._core3D = rgbToRenderColor([244, 250, 255], 225);
        return pal;
    }

    getPalette(overrideRgb, need3D) {
        const now = Date.now();
        const hasOverride = !!(overrideRgb && Array.isArray(overrideRgb) && overrideRgb.length >= 3);
        const cacheKey = RGB.accent + '|' + this._config.glowIntensity + '|' + this._config.animSpeed;
        if (!hasOverride && this._paletteCache && now - this._paletteCacheMs < 16 && this._paletteCacheKey === cacheKey) {
            return need3D ? this._attach3DColors(this._paletteCache) : this._paletteCache;
        }

        const pulse = this.getPulse(2.0);

        // One color and two shades of it. Callers give their own where it means something, such as danger or the kind of a gem.
        const cA = hasOverride ? overrideRgb : accentRgb();
        const cB = lerpRgb(cA, [255, 255, 255], 0.2);
        const cC = lerpRgb(cA, [0, 0, 0], 0.2);

        const glow = this._config.glowIntensity;
        const self = this;
        const pal = {
            rgbA: cA,
            rgbB: cB,
            rgbC: cC,
            pulse,
            primaryInt: rgbToSigned(cA, 255),
            secondaryInt: rgbToSigned(cB, 255),
            tertiaryInt: rgbToSigned(cC, 255),
            accentSoftInt: rgbToSigned(cA, 38),
            accentBorderInt: rgbToSigned(cA, Math.min(220, 105 + pulse * 35)),
            glowOuterInt: rgbToSigned(cA, Math.min(140, (36 + pulse * 20) * glow)),
            glowInnerInt: rgbToSigned(cB, Math.min(165, (56 + pulse * 26) * glow)),
            _fill3D: null,
            _wire3D: null,
            _halo3D: null,
            _core3D: null,
            get fill3D() {
                if (!this._fill3D) self._attach3DColors(this);
                return this._fill3D;
            },
            get wire3D() {
                if (!this._wire3D) self._attach3DColors(this);
                return this._wire3D;
            },
            get halo3D() {
                if (!this._halo3D) self._attach3DColors(this);
                return this._halo3D;
            },
            get core3D() {
                if (!this._core3D) self._attach3DColors(this);
                return this._core3D;
            },
        };
        if (!hasOverride) {
            this._paletteCache = pal;
            this._paletteCacheMs = now;
            this._paletteCacheKey = cacheKey;
        }
        return need3D ? this._attach3DColors(pal) : pal;
    }

    // Minimal, non-distracting screen FX when a macro is actively running:
    // ultra-soft top/bottom peripheral glow + thin centered top status laser + razor-thin crosshair ticks
    drawActiveMacroScreenFX() {
        if (!this._config.enabled) return;
        const sw = Number(Render2D.screen?.width || Renderer.screen.getWidth());
        const sh = Number(Render2D.screen?.height || Renderer.screen.getHeight());
        if (!Number.isFinite(sw) || !Number.isFinite(sh) || sw <= 0 || sh <= 0) return;

        const pal = this.getPalette();
        const glow = this._config.glowIntensity;

        if (this._config.screenEdgeGlow && glow > 0.05) {
            const edgeH = Math.max(8, Math.round(14 * Math.min(1.3, glow)));
            const alpha = Math.min(54, Math.round((16 + pal.pulse * 12) * glow));
            const trans = rgbaToSignedColor(0, 0, 0, 0);

            // Delicate top & bottom ambient whisper (never clutters peripheral gameplay)
            Render2D.drawGradientRect(0, 0, sw, edgeH, rgbToSigned(pal.rgbA, alpha), trans, 'TopToBottom', 0);
            Render2D.drawGradientRect(0, sh - edgeH, sw, edgeH, trans, rgbToSigned(pal.rgbB, Math.round(alpha * 0.75)), 'TopToBottom', 0);

            // Sleek centered 1.5px top status bar
            const barW = Math.min(180, sw * 0.24);
            Render2D.drawHorizontalThreeStopGradient(
                (sw - barW) / 2,
                0,
                barW,
                1.5,
                rgbToSigned(pal.rgbB, 0),
                rgbToSigned(pal.rgbA, Math.min(235, 165 + pal.pulse * 55))
            );
        }

        if (this._config.crosshairHud) {
            const cx = sw / 2;
            const cy = sh / 2;
            const gap = 7.5 + pal.pulse * 1.1;
            const len = 4;
            const col = rgbToSigned(pal.rgbA, 185);

            Render2D.drawRect(cx - gap - len, cy - 0.5, len, 1, col);
            Render2D.drawRect(cx + gap, cy - 0.5, len, 1, col);
            Render2D.drawRect(cx - 0.5, cy - gap - len, 1, len, col);
            Render2D.drawRect(cx - 0.5, cy + gap, 1, len, col);
        }
    }

    // Smoothly interpolated 3D glowing block highlight with balanced fill/wireframe clarity
    drawSmoothTargetBox(key, x, y, z, opts) {
        if (!isWorldReady()) return;
        const o = opts || {};
        const pal = this.getPalette(o.overrideRgb, true);
        const now = Date.now();

        let rx = x;
        let ry = y;
        let rz = z;
        if (this._config.smooth3DTargets && key) {
            const prev = this._lerpBoxes.get(key);
            if (prev && now - prev.lastMs < 500 && Math.hypot(x - prev.x, y - prev.y, z - prev.z) < 8) {
                const dt = Math.min(0.1, Math.max(0.001, (now - prev.lastMs) / 1000));
                const alpha = 1 - Math.exp(-20 * dt);
                rx = prev.x + (x - prev.x) * alpha;
                ry = prev.y + (y - prev.y) * alpha;
                rz = prev.z + (z - prev.z) * alpha;
            }
            this._lerpBoxes.set(key, { x: rx, y: ry, z: rz, lastMs: now });
            if (this._lerpBoxes.size > 16) {
                this._lerpBoxes.forEach((entry, k) => {
                    if (now - entry.lastMs > 3000) this._lerpBoxes.delete(k);
                });
            }
        }

        const esp = o.esp === true;
        const pos = new MCVec3(rx, ry, rz);
        Render3D.drawStyledBox(pos, pal.fill3D, pal.wire3D, 2, esp);

        if (this._config.enabled && this._config.targetHalo) {
            const pad = 0.03 + pal.pulse * 0.03;
            const haloBase = new MCVec3(rx + 0.5, ry - pad, rz + 0.5);
            Render3D.drawSizedBoxes([haloBase], 1 + pad * 2, 1 + pad * 2, 1 + pad * 2, pal.halo3D, false, 1.3, esp);
        }

        if (this._config.enabled && this._config.show3DLabels && o.label) {
            Render3D.drawTexts([String(o.label)], [new MCVec3(rx + 0.5, ry + 1.3, rz + 0.5)], 0.9, true, true, true);
        }
    }

    clearSmoothBox(key) {
        if (key) this._lerpBoxes.delete(key);
    }

    // Sleek 3D entity aura box with translucent glass fill, crisp outline, breathing halo, and ground ring
    // Note: Render3D.drawSizedBoxes(pts, w, h, d, color, filled, lineWidth, esp) anchors Y at the BOTTOM of the box!
    drawEntityAura(x, y, z, width, height, opts) {
        if (!isWorldReady()) return;
        const o = opts || {};
        const pal = this.getPalette(o.overrideRgb, true);
        const w = Number.isFinite(width) ? width : 0.85;
        const h = Number.isFinite(height) ? height : 1.85;
        const esp = o.esp === true;

        const base = new MCVec3(x, y, z);
        // 1. Soft translucent glass fill (filled = true)
        Render3D.drawSizedBoxes([base], w, h, w, pal.fill3D, true, 1, esp);
        // 2. Crisp neon outline (filled = false)
        Render3D.drawSizedBoxes([base], w, h, w, pal.wire3D, false, 2, esp);

        if (this._config.enabled && this._config.targetHalo) {
            const expand = 0.05 + pal.pulse * 0.05;
            const haloBase = new MCVec3(x, y - expand * 0.25, z);
            Render3D.drawSizedBoxes([haloBase], w + expand, h + expand * 0.5, w + expand, pal.halo3D, false, 1.2, esp);
            Render3D.drawSizedBoxes([new MCVec3(x, y + 0.02, z)], w + 0.24 + pal.pulse * 0.08, 0.04, w + 0.24 + pal.pulse * 0.08, pal.fill3D, true, 1, esp);
        }

        if (this._config.enabled && this._config.show3DLabels && o.label) {
            Render3D.drawTexts([String(o.label)], [new MCVec3(x, y + h + 0.42, z)], 0.9, true, true, true);
        }
    }

    // Batched modern 3D ESP box renderer: translucent glass fill + crisp neon outline + breathing outer glow halo.
    // Converts center-anchored MCVec3 points into drawSizedBoxes' bottom-anchored Y coordinate automatically.
    drawGlowBox(centers, width, height, depth, opts) {
        if (!isWorldReady()) return;
        const rawList = Array.isArray(centers) ? centers : centers ? [centers] : [];
        if (rawList.length === 0) return;
        const o = opts || {};
        const pal = this.getPalette(o.overrideRgb, true);
        const w = Number.isFinite(width) ? width : 1.0;
        const h = Number.isFinite(height) ? height : w;
        const d = Number.isFinite(depth) ? depth : w;
        const esp = o.esp === true;
        const lw = Number.isFinite(o.lineWidth) ? o.lineWidth : 2.0;
        const yShift = o.bottomAnchored === true ? 0 : -h * 0.5;

        const baseList = [];
        for (let i = 0; i < rawList.length; i++) {
            const c = rawList[i];
            if (!c) continue;
            const cx = typeof c.x === 'function' ? Number(c.x()) : Number(c.x);
            const cy = typeof c.y === 'function' ? Number(c.y()) : Number(c.y);
            const cz = typeof c.z === 'function' ? Number(c.z()) : Number(c.z);
            baseList.push(new MCVec3(cx, cy + yShift, cz));
        }
        if (baseList.length === 0) return;

        // 1. Soft translucent glass fill (filled = true)
        Render3D.drawSizedBoxes(baseList, w, h, d, pal.fill3D, true, 1, esp);
        // 2. Crisp neon outline (filled = false)
        Render3D.drawSizedBoxes(baseList, w, h, d, pal.wire3D, false, lw, esp);
        // 3. Breathing outer glow halo (or centered white core for tiny particle markers)
        if (this._config.enabled && this._config.targetHalo) {
            if (o.core === true) {
                const cw = w * 0.42;
                const ch = h * 0.42;
                const cd = d * 0.42;
                const coreList = [];
                for (let i = 0; i < rawList.length; i++) {
                    const c = rawList[i];
                    if (!c) continue;
                    const cx = typeof c.x === 'function' ? Number(c.x()) : Number(c.x);
                    const cy = typeof c.y === 'function' ? Number(c.y()) : Number(c.y);
                    const cz = typeof c.z === 'function' ? Number(c.z()) : Number(c.z);
                    coreList.push(new MCVec3(cx, cy - ch * 0.5, cz));
                }
                Render3D.drawSizedBoxes(coreList, cw, ch, cd, pal.core3D, true, 1, esp);
            } else {
                const pad = Math.min(0.08, Math.max(0.025, Math.min(w, h, d) * 0.05)) + pal.pulse * 0.03;
                const haloList = [];
                for (let i = 0; i < baseList.length; i++) {
                    const b = baseList[i];
                    const bx = typeof b.x === 'function' ? Number(b.x()) : Number(b.x);
                    const by = typeof b.y === 'function' ? Number(b.y()) : Number(b.y);
                    const bz = typeof b.z === 'function' ? Number(b.z()) : Number(b.z);
                    haloList.push(new MCVec3(bx, by - pad, bz));
                }
                Render3D.drawSizedBoxes(haloList, w + pad * 2, h + pad * 2, d + pad * 2, pal.halo3D, false, 1.15, esp);
            }
        }
    }

    // Batched 2-layer glowing tracer beams (soft outer halo + crisp inner beam)
    drawGlowTracers(points, opts) {
        if (!isWorldReady() || !Array.isArray(points) || points.length === 0) return;
        const o = opts || {};
        const pal = this.getPalette(o.overrideRgb, true);
        const esp = o.esp !== false;
        const lw = Number.isFinite(o.lineWidth) ? o.lineWidth : 1.6;
        if (this._config.enabled && this._config.pathGlowRibbons) {
            Render3D.drawTracers(points, pal.halo3D, lw + 2.0, esp);
        }
        Render3D.drawTracers(points, pal.wire3D, lw, esp);
    }

    // Refined 3-layer glowing ribbon path spline + traveling comet + clean beacon
    drawNeonPath(path, yOffset, destination, opts) {
        if (!isWorldReady() || !Array.isArray(path) || path.length < 2) return;
        const o = opts || {};
        const pal = this.getPalette(o.overrideRgb, true);
        const offset = Number.isFinite(yOffset) ? yOffset : 2.62;
        const esp = o.esp !== false;

        let pts;
        if (this._pathVecCache.path === path && this._pathVecCache.len === path.length && this._pathVecCache.offset === offset && this._pathVecCache.pts) {
            pts = this._pathVecCache.pts;
        } else {
            pts = [];
            for (let i = 0; i < path.length; i++) {
                pts.push(new MCVec3(path[i].x + 0.5, path[i].y + offset, path[i].z + 0.5));
            }
            this._pathVecCache = { path, len: path.length, offset, pts };
        }

        if (this._config.enabled && this._config.pathGlowRibbons) {
            Render3D.drawLines(pts, pal.halo3D, 5.5, esp);
            Render3D.drawLines(pts, pal.wire3D, 2.6, esp);
            Render3D.drawLines(pts, pal.core3D, 1.1, esp);

            if (this._config.pathPulseComet && pts.length >= 3) {
                const progress = this.getPhase(0.55) % 1.0;
                const idx = Math.min(pts.length - 1, Math.floor(progress * (pts.length - 1)));
                const cometPt = pts[idx];
                Render3D.drawSizedBoxes([cometPt], 0.26, 0.26, 0.26, pal.halo3D, false, 1, esp);
                Render3D.drawSizedBoxes([cometPt], 0.13, 0.13, 0.13, pal.core3D, false, 1, esp);
            }
        } else {
            Render3D.drawLines(pts, pal.wire3D, 2.5, esp);
        }

        const dest = destination || path[path.length - 1];
        if (dest) {
            const dx = dest.x;
            const dy = dest.y;
            const dz = dest.z;
            Render3D.drawStyledBox(new MCVec3(dx, dy, dz), pal.fill3D, pal.wire3D, 2, false);
            if (this._config.enabled && this._config.pathGlowRibbons) {
                const beaconPts = [
                    new MCVec3(dx + 0.5, dy + 0.2, dz + 0.5),
                    new MCVec3(dx + 0.5, dy + 2.5 + pal.pulse * 0.4, dz + 0.5),
                ];
                Render3D.drawLines(beaconPts, pal.halo3D, 4.2, false);
                Render3D.drawLines(beaconPts, pal.core3D, 1.2, false);
            }
            if (this._config.enabled && this._config.show3DLabels) {
                const dist = Math.hypot(dx + 0.5 - Number(Player.getX()), dy - Number(Player.getY()), dz + 0.5 - Number(Player.getZ()));
                const tag = (o.label ? String(o.label) + ' · ' : '') + dist.toFixed(1) + 'm';
                Render3D.drawTexts([tag], [new MCVec3(dx + 0.5, dy + 2.9, dz + 0.5)], 0.9, true, true, true);
            }
        }
    }

    drawWaypointBeacon(x, y, z, label, overrideRgb) {
        if (!isWorldReady()) return;
        const pal = this.getPalette(overrideRgb, true);
        Render3D.drawStyledBox(new MCVec3(x, y, z), pal.fill3D, pal.wire3D, 2, false);
        if (this._config.enabled && this._config.pathGlowRibbons) {
            const beam = [new MCVec3(x + 0.5, y + 0.2, z + 0.5), new MCVec3(x + 0.5, y + 3.0 + pal.pulse * 0.45, z + 0.5)];
            Render3D.drawLines(beam, pal.halo3D, 4.8, false);
            Render3D.drawLines(beam, pal.core3D, 1.3, false);
        }
        if (this._config.enabled && this._config.show3DLabels && label) {
            const dist = Math.hypot(x + 0.5 - Number(Player.getX()), y - Number(Player.getY()), z + 0.5 - Number(Player.getZ()));
            Render3D.drawTexts([label + ' · ' + dist.toFixed(1) + 'm'], [new MCVec3(x + 0.5, y + 3.4, z + 0.5)], 0.9, true, true, true);
        }
    }
}

export const EliteVisuals = new EliteVisualsEngine();
