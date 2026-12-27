// SkyBlock opens a new menu for every click, and the game puts the cursor back in the middle each time. This keeps it where it was.

import { GLFW, IS_MC_26_3, SDLMouse, WindowCompat, getMinecraft } from '../../core/Compat';
import { MacroCoordinator, ModuleBase } from '../../core/Lifecycle';

const GAP_MS = 600; // a menu that opens later than this is a new one

// The only place that moves the real cursor. Not in core/Compat.js, so that no macro ever gets hold of it.
function setCursor(x, y) {
    const handle = WindowCompat.getHandle();
    if (!handle) return;
    if (IS_MC_26_3) SDLMouse.SDL_WarpMouseInWindow(handle, x, y);
    else GLFW.glfwSetCursorPos(handle, x, y);
}

class KeepCursorModule extends ModuleBase {
    constructor() {
        super({
            name: 'Keep Cursor',
            subcategory: 'Quality of Life',
            description: 'Leaves your cursor where it is when one menu opens another.',
            tooltip: 'Only in the game window, and never while a macro runs.',
            theme: '#a3e635',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.last = null;
        this.pending = false;
        this.on('guiClosed', () => {
            const mouse = getMinecraft().mouseHandler;
            this.last = { x: Number(mouse.xpos()), y: Number(mouse.ypos()), at: Date.now() };
        });
        this.on('guiOpened', () => (this.pending = !!this.last && Date.now() - this.last.at < GAP_MS));
        // In the first picture of the new menu: by then the game has centered it.
        this.on('guiRender', () => {
            if (!this.pending) return;
            this.pending = false;
            const mc = getMinecraft();
            if (!mc.isWindowActive() || Client.isUngrabbed() || MacroCoordinator.isAnyMacroRunning()) return;
            setCursor(this.last.x, this.last.y);
        });
    }

    onDisable() {
        this.last = null;
        this.pending = false;
    }
}

export const KeepCursor = new KeepCursorModule();
