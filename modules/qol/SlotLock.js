// Locked inventory slots: what is in them cannot be dropped, moved or clicked by accident.

import { IS_MC_26_3, InputConstants, getContainerSlotGuiCenter, getMinecraft, safeJavaType } from '../../core/Compat';
import { ModuleBase } from '../../core/Lifecycle';
import { KeybindStore } from '../../core/Resources';
import { ConfigStore } from '../../config/ConfigStore';
import { showNotification } from '../../services/NotificationManager';
import { THEME, drawBox, drawRect, faded, playClickSound } from '../../ui/UiTheme';

const PlayerInventory = safeJavaType('net.minecraft.world.entity.player.Inventory');
const ItemStack = safeJavaType('net.minecraft.world.item.ItemStack');
const DOUBLE_MS = 300;

class SlotLockModule extends ModuleBase {
    constructor() {
        super({
            name: 'Slot Lock',
            subcategory: 'Quality of Life',
            description: 'Locks inventory slots, so you cannot drop or move what is in them by accident.',
            tooltip: 'Point at a slot and press L. The key can be changed in the game\'s Controls.',
            theme: '#fb7185',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.locked = {};
        try {
            this.locked = JSON.parse(String(ConfigStore.getValue(this.name, '__slots', '{}')));
        } catch (error) {}
        this.lockKey = KeybindStore.create('Canorus Lock Slot', Keyboard.KEY_L, 'Canorus', null);
        this.addAction('Locked slots', 'Unlock all', () => {
            this.locked = {};
            this._save();
        }, 'Opens up every slot again.');

        this.on('guiMouseClick', (_x, _y, _button, pressed, gui, event) => {
            // The game also acts when the button comes up again, so a refused press takes its release with it.
            if (!pressed) {
                if (this.refused) cancel(event);
                this.refused = false;
                return;
            }
            const slot = this._under(gui);
            const again = this.last && this.last.slot === slot && Date.now() - this.last.at < DOUBLE_MS;
            // A double click collects the same item from every slot, the locked ones too.
            this.refused = !!this.locked[slot] || (again && this._holdsLocked(gui, this.last.item));
            if (this.refused) this._refuse(event);
            this.last = again ? null : { slot, at: Date.now(), item: this._itemUnder(gui) };
        });
        this.guiKey(
            (gui) => this._under(gui) !== null,
            (_char, code, gui, event) => {
                const slot = this._under(gui);
                if (code === this.lockKey.getKeyCode()) {
                    if (this.locked[slot]) delete this.locked[slot];
                    else this.locked[slot] = true;
                    this._save();
                    playClickSound();
                    cancel(event);
                    return true;
                }
                const options = getMinecraft().options;
                let into = -1;
                for (let i = 0; i < 9; i++) if (this._code(options.keyHotbarSlots[i]) === code) into = i;
                const moves = into >= 0 || this._code(options.keyDrop) === code || this._code(options.keySwapOffhand) === code;
                if (moves && (this.locked[slot] || this.locked[into])) {
                    this._refuse(event);
                    return true;
                }
                return false;
            },
            50
        );
        this.on('dropItem', (_item, _all, event) => {
            if (!Client.isInGui() && this.locked[Player.getHeldItemIndex()]) this._refuse(event);
        });
        this.on('postGuiRender', (_mx, _my, gui) => this._draw(gui));
    }

    _save() {
        ConfigStore.setValue(this.name, '__slots', JSON.stringify(this.locked));
    }

    // Read from the mapping itself: a KeyBind made for it would swallow quick taps for as long as the game runs.
    _code(mapping) {
        const code = Number(InputConstants.getKey(mapping.saveString()).getValue());
        return IS_MC_26_3 ? Number(Java.type('com.chattriggers.ctjs.internal.utils.InputCompat').INSTANCE.fromNativeKeyCode(code)) : code;
    }

    _itemUnder(gui) {
        if (!gui || typeof gui.getMenu !== 'function') return null;
        const slot = Client.currentGui.getSlotUnderMouse();
        const item = slot && slot.toMC().getItem();
        return item && !item.isEmpty() ? item.copy() : null;
    }

    _holdsLocked(gui, item) {
        if (!item) return false;
        const slots = gui.getMenu().slots;
        for (let i = 0; i < slots.size(); i++) {
            const slot = slots.get(i);
            if (slot.container instanceof PlayerInventory && this.locked[Number(slot.getContainerSlot())] && ItemStack.isSameItemSameComponents(slot.getItem(), item)) return true;
        }
        return false;
    }

    _refuse(event) {
        cancel(event);
        if (Date.now() - (this.toldAt || 0) < 3000) return;
        this.toldAt = Date.now();
        showNotification('Slot locked', 'Point at it and press ' + this.lockKey.getKeyName() + ' to unlock it.', 'WARNING', 2500);
    }

    // The player's own slot under the mouse, 0 to 8 being the hotbar, or null.
    _under(gui) {
        if (!gui || typeof gui.getMenu !== 'function') return null;
        const slot = Client.currentGui.getSlotUnderMouse();
        const raw = slot && slot.toMC();
        return raw && raw.container instanceof PlayerInventory ? Number(raw.getContainerSlot()) : null;
    }

    _draw(gui) {
        if (!gui || typeof gui.getMenu !== 'function' || !Object.keys(this.locked).length) return;
        const slots = gui.getMenu().slots;
        for (let i = 0; i < slots.size(); i++) {
            const slot = slots.get(i);
            if (!(slot.container instanceof PlayerInventory) || !this.locked[Number(slot.getContainerSlot())]) continue;
            const c = getContainerSlotGuiCenter(i, gui);
            if (!c) continue;
            drawRect(c.x - 8, c.y - 8, 16, 16, faded('danger', 0.16));
            drawBox(c.x + 3, c.y - 7, 4, 4, 1, THEME.danger, THEME.danger);
        }
    }
}

export const SlotLock = new SlotLockModule();
