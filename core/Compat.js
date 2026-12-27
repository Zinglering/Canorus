// Single 26.2 / 26.3 / 26.4 compatibility layer for V6.
// Internal bindings are prefixed (Java* / MC*) so top-level declarations never collide
// with non-configurable ChatTriggers globals (e.g. BlockPos, Entity, Item, Sound, Color).

const JavaSystem = java.lang.System;
export const MC_VERSION = String(JavaSystem.getProperty('v5.minecraft_version') || '26.2');
export const IS_MC_26_3 = !MC_VERSION.startsWith('26.2'); // 26.3 or newer

const osName = String(JavaSystem.getProperty('os.name') || '').toLowerCase();
export const isWindows = osName.includes('win');
export const isLinux = osName.includes('nux') || osName.includes('nix');
export const isMacOS = osName.includes('mac');

export function safeJavaType(className) {
    try {
        return Java.type(className);
    } catch (error) {
        return null;
    }
}

// Java stdlib & LWJGL/SDL bindings (safe internal names)
const JavaStandardCharsets = java.nio.charset.StandardCharsets;
const JavaBufferedInputStream = java.io.BufferedInputStream;
const JavaInputStreamReader = java.io.InputStreamReader;
const JavaBufferedReader = java.io.BufferedReader;
const JavaFileInputStream = java.io.FileInputStream;
const JavaFileOutputStream = java.io.FileOutputStream;
const JavaOutputStreamWriter = java.io.OutputStreamWriter;
const JavaBufferedWriter = java.io.BufferedWriter;
const JavaGZIPInputStream = java.util.zip.GZIPInputStream;
const JavaByteArrayInputStream = java.io.ByteArrayInputStream;
const JavaByteArrayOutputStream = java.io.ByteArrayOutputStream;
const JavaBase64 = java.util.Base64;
const JavaZipInputStream = java.util.zip.ZipInputStream;
const JavaTimeUnit = java.util.concurrent.TimeUnit;
const JavaString = java.lang.String;
const JavaFiles = java.nio.file.Files;
const JavaStandardCopyOption = java.nio.file.StandardCopyOption;
const JavaFile = java.io.File;
const JavaURL = java.net.URL;
const JavaRuntime = java.lang.Runtime;
const JavaProcessBuilder = java.lang.ProcessBuilder;
const JavaArrays = java.util.Arrays;
const JavaConcurrentLinkedQueue = java.util.concurrent.ConcurrentLinkedQueue;
const JavaAtomicInteger = java.util.concurrent.atomic.AtomicInteger;
const JavaExecutors = java.util.concurrent.Executors;
const JavaArray = java.lang.reflect.Array;
const JavaByte = java.lang.Byte;
const JavaInteger = java.lang.Integer;
const JavaLong = java.lang.Long;
const JavaColor = java.awt.Color;
const JavaDataFlavor = java.awt.datatransfer.DataFlavor;
const JavaToolkit = java.awt.Toolkit;
const JavaSystemTray = java.awt.SystemTray;
const JavaTrayIcon = java.awt.TrayIcon;
const JavaAudioSystem = javax.sound.sampled.AudioSystem;
const JavaFloatControl = javax.sound.sampled.FloatControl;
const JavaConsumer = safeJavaType('java.util.function.Consumer');

const LWJGLBufferUtils = org.lwjgl.BufferUtils;
const LWJGLGLFW = IS_MC_26_3 ? null : safeJavaType('org.lwjgl.glfw.GLFW');
const LWJGLSDLVideo = IS_MC_26_3 ? safeJavaType('org.lwjgl.sdl.SDLVideo') : null;
const LWJGLSDLRect = IS_MC_26_3 ? safeJavaType('org.lwjgl.sdl.SDL_Rect') : null;
const LWJGLSDLMouse = IS_MC_26_3 ? safeJavaType('org.lwjgl.sdl.SDLMouse') : null;

export const ScriptKey = {
    SPACE: 32,
    V: 86,
    ESCAPE: 256,
    ENTER: 257,
    BACKSPACE: 259,
    RIGHT: 262,
    LEFT: 263,
};

// Mojang 26.2 / 26.3 core classes (safe MC*-prefixed internal names)
const MCHand = net.minecraft.world.InteractionHand;
const MCBlockPos = net.minecraft.core.BlockPos;
const MCVec3 = net.minecraft.world.phys.Vec3;
const MCAABB = net.minecraft.world.phys.AABB;
const MCClipContext = net.minecraft.world.level.ClipContext;
const MCDirection = net.minecraft.core.Direction;
const MCBlockHitResult = net.minecraft.world.phys.BlockHitResult;
const MCBlocks = net.minecraft.world.level.block.Blocks;
const MCSnowBlock = net.minecraft.world.level.block.SnowLayerBlock;
const MCMobEntity = net.minecraft.world.entity.Mob;
const MCPlayerEntity = net.minecraft.world.entity.player.Player;
const MCAbstractClientPlayer = safeJavaType('net.minecraft.client.player.AbstractClientPlayer');
const MCCreeperEntity = net.minecraft.world.entity.monster.Creeper;
const MCArmorStandEntity = net.minecraft.world.entity.decoration.ArmorStand;
const MCZombieEntity = net.minecraft.world.entity.monster.zombie.Zombie;
const MCEndermanEntity = safeJavaType(
    IS_MC_26_3 ? 'net.minecraft.world.entity.monster.Enderman' : 'net.minecraft.world.entity.monster.EnderMan'
);
const MCShulkerEntity = net.minecraft.world.entity.monster.Shulker;
const MCFishingHookEntity = safeJavaType('net.minecraft.world.entity.projectile.FishingHook');
const MCPortalParticle = net.minecraft.client.particle.PortalParticle;
const MCParticleTypes = net.minecraft.core.particles.ParticleTypes;
const MCCritParticle = MCParticleTypes.CRIT;
const MCHappyVillagerParticle = MCParticleTypes.HAPPY_VILLAGER;
const MCDataComponents = net.minecraft.core.component.DataComponents;
const MCInputConstants = com.mojang.blaze3d.platform.InputConstants;
const MCSkijaPIP = safeJavaType('com.chattriggers.ctjs.api.render.skia.SkijaPIP');
const MCSoundCategory = net.minecraft.sounds.SoundSource;
const MCSoundEvent = net.minecraft.sounds.SoundEvent;
const MCIdentifier = net.minecraft.resources.Identifier;
const MCCameraType = net.minecraft.client.CameraType;
const MCComponent = net.minecraft.network.chat.Component;
const MCScreenshotRecorder = net.minecraft.client.Screenshot;
const MCInventoryScreen = safeJavaType('net.minecraft.client.gui.screens.inventory.InventoryScreen');
const MCDyeColor = safeJavaType('net.minecraft.world.item.DyeColor');
const MCItemStack = safeJavaType('net.minecraft.world.item.ItemStack');

// Serverbound packets
export const ServerboundChatPacket = net.minecraft.network.protocol.game.ServerboundChatPacket;
export const ServerboundChatCommandPacket = net.minecraft.network.protocol.game.ServerboundChatCommandPacket;
export const ServerboundCommandSuggestionPacket = net.minecraft.network.protocol.game.ServerboundCommandSuggestionPacket;
export const ServerboundContainerClickPacket = net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
export const ServerboundContainerClosePacket = net.minecraft.network.protocol.game.ServerboundContainerClosePacket;
export const ServerboundClientCommandPacket = net.minecraft.network.protocol.game.ServerboundClientCommandPacket;
export const ServerboundSwingPacket = safeJavaType(
    IS_MC_26_3
        ? 'net.minecraft.network.protocol.game.ServerboundPunchPacket'
        : 'net.minecraft.network.protocol.game.ServerboundSwingPacket'
);
export const ServerboundPlayerActionPacket = net.minecraft.network.protocol.game.ServerboundPlayerActionPacket;
export const ServerboundPlayerActionPacketAction = net.minecraft.network.protocol.game.ServerboundPlayerActionPacket$Action;
export const ServerboundUseItemPacket = net.minecraft.network.protocol.game.ServerboundUseItemPacket;
export const ServerboundUseItemOnPacket = net.minecraft.network.protocol.game.ServerboundUseItemOnPacket;
export const ServerboundInteractPacket = net.minecraft.network.protocol.game.ServerboundInteractPacket;

// Clientbound packets
export const ClientboundBlockUpdatePacket = net.minecraft.network.protocol.game.ClientboundBlockUpdatePacket;
export const ClientboundSectionBlocksUpdatePacket = net.minecraft.network.protocol.game.ClientboundSectionBlocksUpdatePacket;
export const ClientboundPingPacket = net.minecraft.network.protocol.common.ClientboundPingPacket;
export const ClientboundDisconnectPacket = net.minecraft.network.protocol.common.ClientboundDisconnectPacket;
export const ClientboundLoginDisconnectPacket = net.minecraft.network.protocol.login.ClientboundLoginDisconnectPacket;
export const ClientboundSetEntityMotionPacket = net.minecraft.network.protocol.game.ClientboundSetEntityMotionPacket;
export const ClientboundLoginPacket = net.minecraft.network.protocol.game.ClientboundLoginPacket;
export const ClientboundSystemChatPacket = net.minecraft.network.protocol.game.ClientboundSystemChatPacket;
export const ClientboundOpenScreenPacket = net.minecraft.network.protocol.game.ClientboundOpenScreenPacket;
export const ClientboundContainerClosePacket = safeJavaType('net.minecraft.network.protocol.game.ClientboundContainerClosePacket');
export const ClientboundContainerSetSlotPacket = safeJavaType('net.minecraft.network.protocol.game.ClientboundContainerSetSlotPacket');
export const ClientboundContainerSetContentPacket = safeJavaType(
    'net.minecraft.network.protocol.game.ClientboundContainerSetContentPacket'
);
export const ClientboundLevelParticlesPacket = net.minecraft.network.protocol.game.ClientboundLevelParticlesPacket;
export const ClientboundPlayerPositionPacket = net.minecraft.network.protocol.game.ClientboundPlayerPositionPacket;
export const ClientboundSetTitleTextPacket = net.minecraft.network.protocol.game.ClientboundSetTitleTextPacket;
export const ClientboundSetSubtitleTextPacket = safeJavaType('net.minecraft.network.protocol.game.ClientboundSetSubtitleTextPacket');
export const ClientboundSetActionBarTextPacket = safeJavaType('net.minecraft.network.protocol.game.ClientboundSetActionBarTextPacket');
export const ClientboundSetHeldSlotPacket = net.minecraft.network.protocol.game.ClientboundSetHeldSlotPacket;
export const ClientboundAwardStatsPacket = net.minecraft.network.protocol.game.ClientboundAwardStatsPacket;
export const ClientboundLevelChunkWithLightPacket = net.minecraft.network.protocol.game.ClientboundLevelChunkWithLightPacket;

export const Packets = {
    ServerboundChatPacket,
    ServerboundChatCommandPacket,
    ServerboundCommandSuggestionPacket,
    ServerboundContainerClickPacket,
    ServerboundContainerClosePacket,
    ServerboundClientCommandPacket,
    ServerboundSwingPacket,
    ServerboundPlayerActionPacket,
    ServerboundPlayerActionPacketAction,
    ServerboundUseItemPacket,
    ServerboundUseItemOnPacket,
    ServerboundInteractPacket,
    ClientboundBlockUpdatePacket,
    ClientboundSectionBlocksUpdatePacket,
    ClientboundPingPacket,
    ClientboundDisconnectPacket,
    ClientboundLoginDisconnectPacket,
    ClientboundSetEntityMotionPacket,
    ClientboundLoginPacket,
    ClientboundSystemChatPacket,
    ClientboundOpenScreenPacket,
    ClientboundContainerClosePacket,
    ClientboundContainerSetSlotPacket,
    ClientboundContainerSetContentPacket,
    ClientboundLevelParticlesPacket,
    ClientboundPlayerPositionPacket,
    ClientboundSetTitleTextPacket,
    ClientboundSetSubtitleTextPacket,
    ClientboundSetActionBarTextPacket,
    ClientboundSetHeldSlotPacket,
    ClientboundAwardStatsPacket,
    ClientboundLevelChunkWithLightPacket,
};

// Re-export under both public API names and collision-safe prefixed names
export {
    JavaSystem as System,
    JavaSystem,
    JavaStandardCharsets as StandardCharsets,
    JavaBufferedInputStream as BufferedInputStream,
    JavaInputStreamReader as InputStreamReader,
    JavaBufferedReader as BufferedReader,
    JavaFileInputStream as FileInputStream,
    JavaFileOutputStream as FileOutputStream,
    JavaOutputStreamWriter as OutputStreamWriter,
    JavaGZIPInputStream as GZIPInputStream,
    JavaZipInputStream,
    JavaTimeUnit,
    JavaString,
    JavaFiles as Files,
    JavaFiles,
    JavaStandardCopyOption as StandardCopyOption,
    JavaStandardCopyOption,
    JavaFile as File,
    JavaFile,
    JavaURL as URL,
    JavaURL,
    JavaRuntime as Runtime,
    JavaProcessBuilder as ProcessBuilder,
    JavaProcessBuilder,
    JavaBufferedInputStream,
    JavaGZIPInputStream,
    JavaBufferedReader,
    JavaBufferedWriter,
    JavaInputStreamReader,
    JavaOutputStreamWriter,
    JavaFileOutputStream,
    JavaStandardCharsets,
    JavaArrays as Arrays,
    JavaConcurrentLinkedQueue as ConcurrentLinkedQueue,
    JavaAtomicInteger as AtomicInteger,
    JavaExecutors as Executors,
    JavaArray,
    JavaByte,
    JavaInteger,
    JavaLong,
    JavaColor as Color,
    JavaColor,
    JavaDataFlavor as DataFlavor,
    JavaToolkit as Toolkit,
    JavaSystemTray as SystemTray,
    JavaTrayIcon as TrayIcon,
    JavaAudioSystem as AudioSystem,
    JavaFloatControl as FloatControl,
    JavaConsumer as Consumer,
    LWJGLBufferUtils as BufferUtils,
    LWJGLGLFW as GLFW,
    LWJGLSDLVideo as SDLVideo,
    LWJGLSDLRect as SDLRect,
    LWJGLSDLMouse as SDLMouse,
    MCHand,
    MCBlockPos as BlockPos,
    MCBlockPos,
    MCVec3 as Vec3,
    MCVec3,
    MCAABB as AABB,
    MCAABB,
    MCClipContext as ClipContext,
    MCDirection as Direction,
    MCBlockHitResult as BlockHitResult,
    MCBlocks as Blocks,
    MCSnowBlock as SnowBlock,
    MCMobEntity as MobEntity,
    MCPlayerEntity as PlayerEntity,
    MCAbstractClientPlayer as AbstractClientPlayer,
    MCCreeperEntity as CreeperEntity,
    MCArmorStandEntity as ArmorStandEntity,
    MCZombieEntity as ZombieEntity,
    MCEndermanEntity as EndermanEntity,
    MCShulkerEntity as ShulkerEntity,
    MCFishingHookEntity as FishingHookEntity,
    MCPortalParticle as PortalParticle,
    MCParticleTypes as ParticleTypes,
    MCCritParticle as CritParticle,
    MCHappyVillagerParticle as HappyVillagerParticle,
    MCDataComponents as DataComponents,
    MCInputConstants as InputConstants,
    MCSkijaPIP as SkijaPIP,
    MCSoundCategory as SoundCategory,
    MCSoundEvent as SoundEvent,
    MCIdentifier as Identifier,
    MCCameraType as CameraType,
    MCComponent as Component,
    MCComponent,
    MCScreenshotRecorder as ScreenshotRecorder,
    MCInventoryScreen as InventoryScreen,
    MCDyeColor as DyeColor
};

// Client / player / world accessors
export function getMinecraft() {
    return Client.getMinecraft();
}

export function getRawPlayer() {
    try {
        return Player.getPlayer() || Client.getMinecraft()?.player || null;
    } catch (error) {
        return null;
    }
}

export function getRawWorld() {
    try {
        return World.getWorld() || Client.getMinecraft()?.level || null;
    } catch (error) {
        return null;
    }
}

export function isWorldReady() {
    return !!(World.isLoaded() && getRawPlayer() && getRawWorld());
}

export function isPlayerOnGround() {
    const player = getRawPlayer();
    if (!player) return false;
    if (typeof player.onGround === 'function') return !!player.onGround();
    return false;
}

export function isInSignGui() {
    if (!Client.isInGui()) return false;
    try {
        const gui = Client.currentGui;
        const name = gui && typeof gui.getClassName === 'function' ? gui.getClassName() : '';
        return typeof name === 'string' && name.includes('Sign');
    } catch (error) {
        return false;
    }
}

export function getActiveContainerId() {
    const player = getRawPlayer();
    const menu = player?.containerMenu;
    if (!menu) return null;
    const id = Number(menu.containerId);
    return Number.isFinite(id) ? id : null;
}

export function closeCurrentContainer() {
    if (!isWorldReady()) return;
    let closedByPlayer = false;
    try {
        const rawPlayer = getRawPlayer();
        if (rawPlayer && typeof rawPlayer.closeContainer === 'function') {
            rawPlayer.closeContainer();
            closedByPlayer = true;
        }
    } catch (error) {}

    if (!closedByPlayer || Client.isInGui()) {
        try {
            const cid = getActiveContainerId();
            if (cid && cid > 0 && ServerboundContainerClosePacket) {
                Client.sendPacket(new ServerboundContainerClosePacket(cid));
            }
        } catch (error) {}
        try {
            const gui = Client.currentGui;
            if (gui && typeof gui.close === 'function') gui.close();
        } catch (error) {}
        try {
            const mc = getMinecraft();
            if (mc?.screen && typeof mc.setScreen === 'function') {
                mc.setScreen(null);
            }
        } catch (error) {}
    }

    try {
        const keyAttack = getMinecraft()?.options?.keyAttack;
        if (keyAttack && typeof keyAttack.setDown === 'function') keyAttack.setDown(false);
    } catch (error) {}
}

export function setClientAttackKeyDown(down) {
    try {
        const keyAttack = getMinecraft()?.options?.keyAttack;
        if (keyAttack && typeof keyAttack.setDown === 'function') {
            keyAttack.setDown(!!down);
            return true;
        }
    } catch (error) {}
    return false;
}

export function setClientShiftKeyDown(down) {
    try {
        const keyShift = getMinecraft()?.options?.keyShift;
        if (keyShift && typeof keyShift.setDown === 'function') {
            keyShift.setDown(!!down);
            return true;
        }
    } catch (error) {}
    return false;
}

const KeyMappingClass = safeJavaType('net.minecraft.client.KeyMapping');

export function openClientChatViaKeybind() {
    try {
        const mc = getMinecraft();
        const keyChat = mc && mc.options ? mc.options.keyChat : null;
        if (!keyChat) return false;
        if (KeyMappingClass && typeof KeyMappingClass.click === 'function') {
            const bound = typeof keyChat.getDefaultKey === 'function' ? keyChat.getDefaultKey() : null;
            if (bound) {
                KeyMappingClass.click(bound);
                return true;
            }
        }
        if (typeof keyChat.setDown === 'function') {
            keyChat.setDown(true);
            return true;
        }
    } catch (error) {}
    return false;
}

export function releaseClientChatKeybind() {
    try {
        const mc = getMinecraft();
        const keyChat = mc && mc.options ? mc.options.keyChat : null;
        if (keyChat && typeof keyChat.setDown === 'function') {
            keyChat.setDown(false);
        }
    } catch (error) {}
}

let _mouseXField = null;
let _mouseYField = null;
let _mouseFieldsSearched = false;
let _leftPosField = null;
let _topPosField = null;
let _guiPosFieldsSearched = false;

// Moves Minecraft's internal mouseHandler cursor (xpos/ypos) over a container slot
// without touching the OS mouse, so item highlights/tooltips appear over the clicked slot.
export function setMinecraftCursorGuiPos(guiX, guiY) {
    try {
        const mc = getMinecraft();
        if (!mc) return false;
        const win = typeof mc.getWindow === 'function' ? mc.getWindow() : null;
        const mh = mc.mouseHandler || null;
        if (!win || !mh) return false;

        const screenW = Number(win.getScreenWidth());
        const screenH = Number(win.getScreenHeight());
        const guiW = Number(win.getGuiScaledWidth());
        const guiH = Number(win.getGuiScaledHeight());
        if (!guiW || !guiH || !screenW || !screenH) return false;

        const targetX = (guiX / guiW) * screenW;
        const targetY = (guiY / guiH) * screenH;

        // Only Minecraft's own idea of the cursor moves. The real one belongs to the user.
        if (!_mouseFieldsSearched) {
            _mouseFieldsSearched = true;
            const cls = mh.getClass();
            const fields = cls.getDeclaredFields();
            for (let i = 0; i < fields.length; i++) {
                const f = fields[i];
                const name = String(f.getName());
                if (name === 'xpos') {
                    f.setAccessible(true);
                    _mouseXField = f;
                } else if (name === 'ypos') {
                    f.setAccessible(true);
                    _mouseYField = f;
                }
            }
        }
        if (_mouseXField && _mouseYField) {
            _mouseXField.setDouble(mh, targetX);
            _mouseYField.setDouble(mh, targetY);
            return true;
        }
        return true;
    } catch (error) {}
    return false;
}

// gui: the open screen, for callers that have it at hand.
export function getContainerSlotGuiCenter(slotIndex, gui) {
    try {
        const mc = getMinecraft();
        const screen = gui || (mc ? mc.screen : null);
        if (!screen) return null;

        let leftPos = NaN;
        let topPos = NaN;
        try {
            if (typeof screen.getGuiLeft === 'function') leftPos = Number(screen.getGuiLeft());
            if (typeof screen.getGuiTop === 'function') topPos = Number(screen.getGuiTop());
        } catch (e1) {}

        if (!Number.isFinite(leftPos) || !Number.isFinite(topPos)) {
            if (!_guiPosFieldsSearched) {
                _guiPosFieldsSearched = true;
                let cls = screen.getClass();
                while (cls && (!_leftPosField || !_topPosField)) {
                    const fields = cls.getDeclaredFields();
                    for (let i = 0; i < fields.length; i++) {
                        const f = fields[i];
                        const name = String(f.getName());
                        if (name === 'leftPos') {
                            f.setAccessible(true);
                            _leftPosField = f;
                        } else if (name === 'topPos') {
                            f.setAccessible(true);
                            _topPosField = f;
                        }
                    }
                    cls = cls.getSuperclass();
                }
            }
            if (_leftPosField && _topPosField) {
                leftPos = Number(_leftPosField.getInt(screen));
                topPos = Number(_topPosField.getInt(screen));
            }
        }

        const menu = typeof screen.getMenu === 'function' ? screen.getMenu() : screen.menu || null;
        const slots = menu && menu.slots ? menu.slots : null;
        if (Number.isFinite(leftPos) && Number.isFinite(topPos) && slots && slotIndex >= 0 && slotIndex < slots.size()) {
            const slot = slots.get(slotIndex);
            if (slot) {
                const sx = Number(slot.x);
                const sy = Number(slot.y);
                if (Number.isFinite(sx) && Number.isFinite(sy)) {
                    return { x: leftPos + sx + 8, y: topPos + sy + 8 };
                }
            }
        }

        // Standard chest GUI geometry fallback (176px wide, 9 cols, 18px slots)
        const win = typeof mc.getWindow === 'function' ? mc.getWindow() : null;
        const guiW = win ? Number(win.getGuiScaledWidth()) : Number(Render2D.screen.getWidth() || 640);
        const guiH = win ? Number(win.getGuiScaledHeight()) : Number(Render2D.screen.getHeight() || 360);
        const container = Player.getContainer();
        const totalSize = container && typeof container.getSize === 'function' ? Number(container.getSize()) : 90;
        const chestSlots = Math.max(9, Math.min(54, totalSize - 36));
        const rows = Math.max(1, Math.min(6, Math.round(chestSlots / 9)));
        const fallbackLeft = Math.floor((guiW - 176) / 2);
        const fallbackTop = Math.floor((guiH - (114 + rows * 18)) / 2);
        if (slotIndex >= 0 && slotIndex < chestSlots) {
            const col = slotIndex % 9;
            const row = Math.floor(slotIndex / 9);
            return { x: fallbackLeft + 8 + col * 18 + 8, y: fallbackTop + 18 + row * 18 + 8 };
        }
        return null;
    } catch (error) {
        return null;
    }
}

export function moveMinecraftCursorToSlot(slotIndex) {
    const pos = getContainerSlotGuiCenter(slotIndex);
    if (!pos) return false;
    const jx = (Math.random() - 0.5) * 4.5;
    const jy = (Math.random() - 0.5) * 4.5;
    return setMinecraftCursorGuiPos(pos.x + jx, pos.y + jy);
}

export function getBackingContainerItem(slotIndex) {
    const player = getRawPlayer();
    const slots = player?.containerMenu?.slots;
    if (!slots || !Number.isFinite(slotIndex) || slotIndex < 0) return null;
    const size = typeof slots.size === 'function' ? Number(slots.size()) : Number(slots.length || 0);
    const idx = Math.floor(slotIndex);
    if (idx >= size) return null;
    try {
        const menuSlot = slots.get(idx);
        if (!menuSlot || !menuSlot.container) return null;
        const containerItems = typeof menuSlot.container.getItems === 'function' ? menuSlot.container.getItems() : null;
        const containerSlot = typeof menuSlot.getContainerSlot === 'function' ? Number(menuSlot.getContainerSlot()) : -1;
        if (!containerItems || !Number.isFinite(containerSlot) || containerSlot < 0) return null;
        const containerSize =
            typeof containerItems.size === 'function' ? Number(containerItems.size()) : Number(containerItems.length || 0);
        if (containerSlot >= containerSize) return null;
        const mcStack = containerItems.get(containerSlot);
        return mcStack ? Item.fromMC(mcStack) : null;
    } catch (error) {
        return null;
    }
}

export function hasItemGlint(item) {
    if (!item) return false;
    try {
        const mc = typeof item.toMC === 'function' ? item.toMC() : item;
        if (mc && typeof mc.hasFoil === 'function') return !!mc.hasFoil();
    } catch (error) {}
    return false;
}

// Formatting, colors, keybinds, and input normalization
export function stripFormatting(value) {
    if (value === null || value === undefined) return '';
    let text;
    if (typeof value === 'string') text = ChatLib.removeFormatting(value);
    else if (typeof value.getUnformattedText === 'function') text = String(value.getUnformattedText());
    else if (typeof value.getString === 'function') text = ChatLib.removeFormatting(String(value.getString()));
    else if (typeof value.getName === 'function') text = ChatLib.removeFormatting(String(value.getName()));
    else text = ChatLib.removeFormatting(String(value));
    return String(text || '').replace(/\u00A7[0-9a-fk-or]/gi, '');
}

export function getChatEventText(event) {
    const msg = event?.message;
    if (!msg) return '';
    if (typeof msg.getUnformattedText === 'function') return String(msg.getUnformattedText());
    if (typeof msg.getString === 'function') return ChatLib.removeFormatting(String(msg.getString()));
    return stripFormatting(msg);
}

export function toSignedColor(argb) {
    if (argb instanceof JavaColor) return argb.getRGB() | 0;
    const num = Number(argb);
    if (!Number.isFinite(num)) return 0xffffffff | 0;
    return num | 0;
}

export function rgbaToSignedColor(r, g, b, a) {
    const alpha = a === undefined ? 255 : Math.max(0, Math.min(255, Math.floor(a)));
    const red = Math.max(0, Math.min(255, Math.floor(r)));
    const green = Math.max(0, Math.min(255, Math.floor(g)));
    const blue = Math.max(0, Math.min(255, Math.floor(b)));
    return ((alpha & 0xff) << 24) | ((red & 0xff) << 16) | ((green & 0xff) << 8) | (blue & 0xff);
}

export function sanitizeKeybindCategory(category) {
    const raw = String(category || 'v6')
        .toLowerCase()
        .replace(/[^a-z0-9/._-]/g, '_');
    return raw.length > 0 ? raw : 'v6';
}

const UNSHIFTED_CHARACTERS = "`1234567890-=[]\\;',./";
const SHIFTED_CHARACTERS = '~!@#$%^&*()_+{}|:"<>?';

export function normalizeTypedChar(char, keyCode) {
    if (!IS_MC_26_3 && keyCode === ScriptKey.SPACE) return ' ';
    if (!char || typeof char !== 'string') return '';
    if (IS_MC_26_3) return char;
    const shiftDown = Keyboard.isKeyDown(Keyboard.KEY_LSHIFT) || Keyboard.isKeyDown(Keyboard.KEY_RSHIFT);
    if (!shiftDown) return char;
    const idx = UNSHIFTED_CHARACTERS.indexOf(char);
    return idx === -1 ? char.toUpperCase() : SHIFTED_CHARACTERS[idx];
}

// Vector, BlockPos, and Block air helpers
export function readVec3(vec) {
    if (!vec) return null;
    const x = typeof vec.x === 'function' ? Number(vec.x()) : Number(vec.x);
    const y = typeof vec.y === 'function' ? Number(vec.y()) : Number(vec.y);
    const z = typeof vec.z === 'function' ? Number(vec.z()) : Number(vec.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return { x, y, z };
}

export function readBlockPos(pos) {
    if (!pos) return null;
    const x = typeof pos.getX === 'function' ? Number(pos.getX()) : Number(pos.x);
    const y = typeof pos.getY === 'function' ? Number(pos.getY()) : Number(pos.y);
    const z = typeof pos.getZ === 'function' ? Number(pos.getZ()) : Number(pos.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}

const AIR_REGISTRY_NAMES = {
    'minecraft:air': true,
    'minecraft:cave_air': true,
    'minecraft:void_air': true,
};

export function isAirBlock(blockOrState) {
    if (!blockOrState) return true;
    if (typeof blockOrState.isAir === 'function') return !!blockOrState.isAir();
    const bType = blockOrState.type || (typeof blockOrState.getType === 'function' ? blockOrState.getType() : null);
    const regName = String(bType && typeof bType.getRegistryName === 'function' ? bType.getRegistryName() : '');
    return !!AIR_REGISTRY_NAMES[regName];
}

// Item / DataComponents helpers (zero legacy getNBT usage)
function getMcItemStack(item) {
    if (!item) return null;
    if (typeof item.toMC === 'function') return item.toMC();
    if (MCItemStack && item instanceof MCItemStack) return item;
    return null;
}

export function getItemDisplayName(item) {
    if (!item) return '';
    try {
        const raw = typeof item.getName === 'function' ? item.getName() : '';
        return stripFormatting(raw);
    } catch (error) {
        return '';
    }
}

export function getItemRegistryName(item) {
    if (!item) return '';
    try {
        const iType = item.type || (typeof item.getType === 'function' ? item.getType() : null);
        return String(iType && typeof iType.getRegistryName === 'function' ? iType.getRegistryName() : '');
    } catch (error) {
        return '';
    }
}

export function getItemLore(item) {
    if (!item) return [];
    try {
        const rawLore = typeof item.getLore === 'function' ? item.getLore() : null;
        if (!rawLore) return [];
        const isIndexed = typeof rawLore.length === 'number';
        const len = isIndexed ? rawLore.length : typeof rawLore.size === 'function' ? Number(rawLore.size()) : 0;
        const result = [];
        for (let i = 0; i < len; i++) {
            const entry = isIndexed ? rawLore[i] : rawLore.get(i);
            result.push(stripFormatting(entry));
        }
        return result;
    } catch (error) {
        return [];
    }
}

export function getItemCustomDataString(item) {
    const stack = getMcItemStack(item);
    if (!stack || !MCDataComponents?.CUSTOM_DATA) return '';
    try {
        const customData = stack.get(MCDataComponents.CUSTOM_DATA);
        if (!customData) return '';
        if (typeof customData.copyTag === 'function') return String(customData.copyTag() || '');
        return String(customData);
    } catch (error) {
        return '';
    }
}

export function getSkyblockItemId(item) {
    const customData = getItemCustomDataString(item);
    if (!customData) return null;
    const match = customData.match(/\bid\s*[:=]\s*"?([^",}\s]+)/i);
    return match ? match[1] : null;
}

export function getItemProfileString(item) {
    const stack = getMcItemStack(item);
    if (!stack || !MCDataComponents?.PROFILE) return '';
    try {
        const profile = stack.get(MCDataComponents.PROFILE);
        if (!profile) return '';
        if (typeof profile.partialProfile === 'function') return String(profile.partialProfile() || '');
        return String(profile);
    } catch (error) {
        return '';
    }
}

export function getItemDamage(item) {
    const stack = getMcItemStack(item);
    if (stack && MCDataComponents?.DAMAGE) {
        try {
            const dmg = stack.get(MCDataComponents.DAMAGE);
            if (dmg !== null && dmg !== undefined) {
                const n = Number(dmg);
                if (Number.isFinite(n)) return n;
            }
        } catch (error) {}
    }
    return 0;
}

export function getItemIdentityKey(item) {
    if (!item) return '';
    const reg = getItemRegistryName(item);
    const dmg = getItemDamage(item);
    const count = typeof item.getStackSize === 'function' ? Number(item.getStackSize() || 0) : 0;
    const sbId = getSkyblockItemId(item) || getItemCustomDataString(item);
    const profile = getItemProfileString(item);
    return reg + '|' + dmg + '|' + count + '|' + sbId + '|' + profile;
}

export function getPlayerSkinTexture(mcPlayer) {
    if (!mcPlayer || !MCAbstractClientPlayer || !(mcPlayer instanceof MCAbstractClientPlayer)) return null;
    try {
        const skin = typeof mcPlayer.getSkin === 'function' ? mcPlayer.getSkin() : null;
        if (!skin) return null;
        if (typeof skin.body === 'function') {
            const body = skin.body();
            return String(body && typeof body.texturePath === 'function' ? body.texturePath() : '');
        }
        if (typeof skin.texture === 'function') return String(skin.texture() || '');
        return null;
    } catch (error) {
        return null;
    }
}

// Packet builders & feature-detected accessors
export function createSwingPacket(hand) {
    if (IS_MC_26_3 && ServerboundSwingPacket?.INSTANCE) return ServerboundSwingPacket.INSTANCE;
    return new ServerboundSwingPacket(hand || MCHand.MAIN_HAND);
}

export function sendSwingPacket(hand) {
    Client.sendPacket(createSwingPacket(hand));
}

export function sendUseItemPacket(yaw, pitch, hand) {
    const h = hand || MCHand.MAIN_HAND;
    Client.sendSequencedPacket((sequence) => new ServerboundUseItemPacket(h, sequence, yaw, pitch));
}

// Right-click ability on the held item. Client.rightClick() is ignored while a block is being broken; the packet is not.
export function useHeldItem() {
    sendUseItemPacket(Number(Player.getYaw()), Number(Player.getPitch()));
}

export function sendUseItemOnPacket(hitResult, hand) {
    const h = hand || MCHand.MAIN_HAND;
    Client.sendSequencedPacket((sequence) => new ServerboundUseItemOnPacket(h, hitResult, sequence));
}

export function sendPlayerActionPacket(action, blockPos, direction) {
    Client.sendSequencedPacket((sequence) => new ServerboundPlayerActionPacket(action, blockPos, direction, sequence));
}

export function sendInteractEntityPacket(entityId, vec, sneaking, hand) {
    const h = hand || MCHand.MAIN_HAND;
    const targetVec = vec instanceof MCVec3 ? vec : new MCVec3(vec.x, vec.y, vec.z);
    Client.sendPacket(new ServerboundInteractPacket(entityId, h, targetVec, !!sneaking));
}

export function getCommandSuggestionText(packet) {
    if (!packet) return '';
    if (typeof packet.command === 'function') return String(packet.command() || '');
    if (typeof packet.getCommand === 'function') return String(packet.getCommand() || '');
    return '';
}

export function getChatCommandText(packet) {
    return getCommandSuggestionText(packet);
}

export function getSystemChatData(packet) {
    if (!packet) return null;
    const overlay =
        typeof packet.overlay === 'function'
            ? !!packet.overlay()
            : typeof packet.isOverlay === 'function'
              ? !!packet.isOverlay()
              : false;
    const comp = typeof packet.content === 'function' ? packet.content() : typeof packet.getContent === 'function' ? packet.getContent() : null;
    const raw = comp && typeof comp.getString === 'function' ? String(comp.getString() || '') : '';
    return {
        overlay,
        raw,
        text: stripFormatting(raw),
    };
}

export function extractComponentHoverTexts(component) {
    const out = [];
    if (!component) return out;
    const visit = (node, depth) => {
        if (!node || depth > 8) return;
        try {
            const style = typeof node.getStyle === 'function' ? node.getStyle() : null;
            if (style && typeof style.getHoverEvent === 'function') {
                const hover = style.getHoverEvent();
                if (hover) {
                    let val = null;
                    if (typeof hover.value === 'function') {
                        val = hover.value();
                    } else if (typeof hover.text === 'function') {
                        val = hover.text();
                    } else if (typeof hover.getValue === 'function') {
                        try {
                            const action = typeof hover.getAction === 'function' ? hover.getAction() : null;
                            if (action) val = hover.getValue(action);
                        } catch (e0) {}
                    }
                    if (val) {
                        const txt = typeof val.getString === 'function' ? String(val.getString() || '') : String(val);
                        const stripped = stripFormatting(txt).trim();
                        if (stripped) out.push(stripped);
                    }
                }
            }
        } catch (error) {}
        try {
            const siblings = typeof node.getSiblings === 'function' ? node.getSiblings() : null;
            if (siblings) {
                const isIdx = typeof siblings.length === 'number';
                const len = isIdx ? siblings.length : typeof siblings.size === 'function' ? Number(siblings.size()) : 0;
                for (let i = 0; i < len; i++) {
                    visit(isIdx ? siblings[i] : siblings.get(i), depth + 1);
                }
            }
        } catch (error) {}
    };
    visit(component, 0);
    return out;
}

export function getSystemChatHoverTexts(packet) {
    if (!packet) return [];
    const comp = typeof packet.content === 'function' ? packet.content() : typeof packet.getContent === 'function' ? packet.getContent() : null;
    return extractComponentHoverTexts(comp);
}

export function getHeldSlotPacketIndex(packet) {
    if (!packet) return null;
    const slot =
        typeof packet.slot === 'function' ? Number(packet.slot()) : typeof packet.getSlot === 'function' ? Number(packet.getSlot()) : null;
    return Number.isFinite(slot) ? slot : null;
}

export function sendStatsRequestPacket() {
    Client.sendPacket(new ServerboundClientCommandPacket(ServerboundClientCommandPacket.Action.REQUEST_STATS));
}

export const ChatScreen = safeJavaType('net.minecraft.client.gui.screens.ChatScreen');

let _commandInterceptor = null;

export function setCommandInterceptor(fn) {
    _commandInterceptor = typeof fn === 'function' ? fn : null;
}

export function sendServerCommandDirect(command) {
    const clean = String(command || '').replace(/^\/+/, '').trim();
    if (!clean) return false;
    try {
        const mc = getMinecraft();
        const conn = mc && typeof mc.getConnection === 'function' ? mc.getConnection() : null;
        if (conn && typeof conn.sendCommand === 'function') {
            conn.sendCommand(clean);
            return true;
        }
    } catch (error) {}
    try {
        if (ServerboundChatCommandPacket) {
            Client.sendPacket(new ServerboundChatCommandPacket(clean));
            return true;
        }
    } catch (error) {}
    try {
        ChatLib.command(clean, false);
        return true;
    } catch (error) {}
    return false;
}

export function sendServerCommand(command) {
    const clean = String(command || '').replace(/^\/+/, '').trim();
    if (!clean) return false;
    if (_commandInterceptor) {
        try {
            if (_commandInterceptor(clean, sendServerCommandDirect) === true) return true;
        } catch (error) {}
    }
    return sendServerCommandDirect(clean);
}

export function getPacketText(packet) {
    if (!packet) return '';
    const comp =
        typeof packet.text === 'function'
            ? packet.text()
            : typeof packet.content === 'function'
              ? packet.content()
              : typeof packet.getText === 'function'
                ? packet.getText()
                : null;
    return stripFormatting(comp);
}

export function getLevelParticleData(packet) {
    if (!packet) return { particle: null, particleType: null };
    if (typeof packet.particle === 'function') {
        const particle = packet.particle();
        return {
            particle,
            particleType: typeof particle?.getType === 'function' ? particle.getType() : particle,
            count: Number(packet.count()),
            x: Number(packet.x()),
            y: Number(packet.y()),
            z: Number(packet.z()),
            xDist: Number(packet.xDist()),
            yDist: Number(packet.yDist()),
            zDist: Number(packet.zDist()),
            xSpeed: Number(packet.xMaxSpeed()),
            ySpeed: Number(packet.yMaxSpeed()),
            zSpeed: Number(packet.zMaxSpeed()),
        };
    }

    if (typeof packet.getParticle !== 'function') return { particle: null, particleType: null };
    const particle = packet.getParticle();
    const speed = typeof packet.getMaxSpeed === 'function' ? Number(packet.getMaxSpeed()) : 0;
    return {
        particle,
        particleType: typeof particle?.getType === 'function' ? particle.getType() : particle,
        count: Number(packet.getCount()),
        x: Number(packet.getX()),
        y: Number(packet.getY()),
        z: Number(packet.getZ()),
        xDist: Number(packet.getXDist()),
        yDist: Number(packet.getYDist()),
        zDist: Number(packet.getZDist()),
        xSpeed: speed,
        ySpeed: speed,
        zSpeed: speed,
    };
}

export function getOpenScreenData(packet) {
    if (!packet) return null;
    const containerId =
        typeof packet.getContainerId === 'function'
            ? Number(packet.getContainerId())
            : typeof packet.containerId === 'function'
              ? Number(packet.containerId())
              : null;
    const titleComp =
        typeof packet.getTitle === 'function' ? packet.getTitle() : typeof packet.title === 'function' ? packet.title() : null;
    const type = typeof packet.getType === 'function' ? packet.getType() : typeof packet.type === 'function' ? packet.type() : null;
    return {
        containerId: Number.isFinite(containerId) ? containerId : null,
        title: stripFormatting(titleComp),
        type,
    };
}

export function getContainerSlotData(packet) {
    if (!packet) return null;
    const containerId =
        typeof packet.getContainerId === 'function'
            ? Number(packet.getContainerId())
            : typeof packet.containerId === 'function'
              ? Number(packet.containerId())
              : null;
    const slot =
        typeof packet.getSlot === 'function' ? Number(packet.getSlot()) : typeof packet.slot === 'function' ? Number(packet.slot()) : null;
    const stateId =
        typeof packet.getStateId === 'function'
            ? Number(packet.getStateId())
            : typeof packet.stateId === 'function'
              ? Number(packet.stateId())
              : null;
    return {
        containerId: Number.isFinite(containerId) ? containerId : null,
        slot: Number.isFinite(slot) ? slot : null,
        stateId: Number.isFinite(stateId) ? stateId : null,
    };
}

export function getContainerContentData(packet) {
    if (!packet) return null;
    const containerId =
        typeof packet.containerId === 'function'
            ? Number(packet.containerId())
            : typeof packet.getContainerId === 'function'
              ? Number(packet.getContainerId())
              : null;
    const stateId =
        typeof packet.stateId === 'function'
            ? Number(packet.stateId())
            : typeof packet.getStateId === 'function'
              ? Number(packet.getStateId())
              : null;
    return {
        containerId: Number.isFinite(containerId) ? containerId : null,
        stateId: Number.isFinite(stateId) ? stateId : null,
    };
}

export function getPlayerPositionData(packet) {
    if (!packet || typeof packet.change !== 'function') return null;
    const change = packet.change();
    if (!change) return null;
    const pos = readVec3(typeof change.position === 'function' ? change.position() : null);
    if (!pos) return null;

    const relatives = { x: false, y: false, z: false, yRot: false, xRot: false };
    const relSet = typeof packet.relatives === 'function' ? packet.relatives() : null;
    if (relSet && typeof relSet.iterator === 'function') {
        const iter = relSet.iterator();
        while (iter.hasNext()) {
            const flag = String(iter.next());
            if (flag === 'X') relatives.x = true;
            else if (flag === 'Y') relatives.y = true;
            else if (flag === 'Z') relatives.z = true;
            else if (flag === 'Y_ROT') relatives.yRot = true;
            else if (flag === 'X_ROT') relatives.xRot = true;
        }
    }

    return {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        yaw: Number(change.yRot()),
        pitch: Number(change.xRot()),
        relatives,
    };
}

export function getEntityMotionData(packet) {
    if (!packet) return null;
    const entityId =
        typeof packet.id === 'function' ? Number(packet.id()) : typeof packet.getId === 'function' ? Number(packet.getId()) : null;
    if (!Number.isFinite(entityId)) return null;

    let vx = NaN;
    let vy = NaN;
    let vz = NaN;
    if (typeof packet.movement === 'function') {
        const vec = readVec3(packet.movement());
        if (vec) {
            vx = vec.x;
            vy = vec.y;
            vz = vec.z;
        }
    } else if (typeof packet.getXa === 'function') {
        vx = Number(packet.getXa());
        vy = Number(packet.getYa());
        vz = Number(packet.getZa());
    }

    if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return null;
    return {
        entityId,
        vx,
        vy,
        vz,
        speed: Math.hypot(vx, vy, vz),
    };
}

// WindowCompat: all GLFW / SDL calls isolated with try/finally native memory cleanup
export const WindowCompat = {
    getHandle() {
        const mc = getMinecraft();
        const win = mc && typeof mc.getWindow === 'function' ? mc.getWindow() : null;
        return win ? win.handle() : null;
    },

    focusWindow() {
        const handle = this.getHandle();
        if (!handle) return false;
        try {
            if (IS_MC_26_3) {
                if (!LWJGLSDLVideo) return false;
                const flags = LWJGLSDLVideo.SDL_GetWindowFlags(handle);
                const wasMinimized = (flags & LWJGLSDLVideo.SDL_WINDOW_MINIMIZED) !== 0;
                const wasMaximized = (flags & LWJGLSDLVideo.SDL_WINDOW_MAXIMIZED) !== 0;
                LWJGLSDLVideo.SDL_ShowWindow(handle);
                if (wasMinimized) LWJGLSDLVideo.SDL_RestoreWindow(handle);
                if (wasMaximized) LWJGLSDLVideo.SDL_MaximizeWindow(handle);
                LWJGLSDLVideo.SDL_RaiseWindow(handle);
                LWJGLSDLVideo.SDL_FlashWindow(handle, LWJGLSDLVideo.SDL_FLASH_UNTIL_FOCUSED);
                return true;
            }
            if (!LWJGLGLFW) return false;
            const wasIconified = LWJGLGLFW.glfwGetWindowAttrib(handle, LWJGLGLFW.GLFW_ICONIFIED) === LWJGLGLFW.GLFW_TRUE;
            const wasMaximized = LWJGLGLFW.glfwGetWindowAttrib(handle, LWJGLGLFW.GLFW_MAXIMIZED) === LWJGLGLFW.GLFW_TRUE;
            LWJGLGLFW.glfwSetWindowAttrib(handle, LWJGLGLFW.GLFW_FOCUS_ON_SHOW, LWJGLGLFW.GLFW_TRUE);
            LWJGLGLFW.glfwShowWindow(handle);
            if (wasIconified) LWJGLGLFW.glfwRestoreWindow(handle);
            if (wasMaximized) LWJGLGLFW.glfwMaximizeWindow(handle);
            LWJGLGLFW.glfwFocusWindow(handle);
            LWJGLGLFW.glfwRequestWindowAttention(handle);
            return true;
        } catch (error) {
            return false;
        }
    },

    setLinuxCursorUngrabbed(ungrabbed) {
        if (!isLinux) return false;
        const handle = this.getHandle();
        if (!handle) return false;
        try {
            if (IS_MC_26_3) {
                if (LWJGLSDLMouse && typeof LWJGLSDLMouse.SDL_SetWindowRelativeMouseMode === 'function') {
                    LWJGLSDLMouse.SDL_SetWindowRelativeMouseMode(handle, !ungrabbed);
                    return true;
                }
                return false;
            }
            if (!LWJGLGLFW) return false;
            LWJGLGLFW.glfwSetInputMode(handle, LWJGLGLFW.GLFW_CURSOR, ungrabbed ? LWJGLGLFW.GLFW_CURSOR_NORMAL : LWJGLGLFW.GLFW_CURSOR_DISABLED);
            return true;
        } catch (error) {
            return false;
        }
    },

    getWorkArea() {
        const mc = getMinecraft();
        const win = mc && typeof mc.getWindow === 'function' ? mc.getWindow() : null;
        const handle = win ? win.handle() : null;
        if (!handle) return null;

        if (IS_MC_26_3) {
            if (!LWJGLSDLVideo || !LWJGLSDLRect) return null;
            const bounds = LWJGLSDLRect.calloc();
            try {
                const display = LWJGLSDLVideo.SDL_GetDisplayForWindow(handle) || LWJGLSDLVideo.SDL_GetPrimaryDisplay();
                if (!LWJGLSDLVideo.SDL_GetDisplayUsableBounds(display, bounds)) {
                    LWJGLSDLVideo.SDL_GetDisplayBounds(display, bounds);
                }
                return { x: bounds.x(), y: bounds.y(), width: bounds.w(), height: bounds.h() };
            } finally {
                bounds.free();
            }
        }

        if (!LWJGLGLFW) return null;
        const monitor = typeof win.findBestMonitor === 'function' ? win.findBestMonitor() : null;
        const monHandle = monitor ? monitor.monitor() : LWJGLGLFW.glfwGetPrimaryMonitor();
        const workX = LWJGLBufferUtils.createIntBuffer(1);
        const workY = LWJGLBufferUtils.createIntBuffer(1);
        const workW = LWJGLBufferUtils.createIntBuffer(1);
        const workH = LWJGLBufferUtils.createIntBuffer(1);
        LWJGLGLFW.glfwGetMonitorWorkarea(monHandle, workX, workY, workW, workH);
        return { x: workX.get(0), y: workY.get(0), width: workW.get(0), height: workH.get(0) };
    },
};

const MCEquipmentSlot = safeJavaType('net.minecraft.world.entity.EquipmentSlot');

export function isEntityInvisible(entity) {
    if (!entity) return true;
    try {
        const raw = typeof entity.getEntity === 'function' ? entity.getEntity() : entity;
        if (!raw) return true;
        if (typeof raw.isInvisible === 'function') return !!raw.isInvisible();
    } catch (error) {}
    return false;
}

export function getEntityHelmetInfo(entity) {
    if (!entity) return { hasHelmet: false, name: '', reg: '' };
    try {
        const raw = typeof entity.toMC === 'function' ? entity.toMC() : entity; // getItemBySlot and friends live on the Minecraft entity
        if (!raw || !MCEquipmentSlot || typeof raw.getItemBySlot !== 'function') {
            return { hasHelmet: false, name: '', reg: '' };
        }
        const stack = raw.getItemBySlot(MCEquipmentSlot.HEAD);
        if (!stack || (typeof stack.isEmpty === 'function' && stack.isEmpty())) {
            return { hasHelmet: false, name: '', reg: '' };
        }
        let name = '';
        try {
            if (typeof stack.getHoverName === 'function') {
                const comp = stack.getHoverName();
                name = stripFormatting(comp && typeof comp.getString === 'function' ? comp.getString() : String(comp || ''));
            }
        } catch (e1) {}
        let reg = '';
        try {
            const itemObj = typeof stack.getItem === 'function' ? stack.getItem() : null;
            if (itemObj) reg = String(itemObj.toString() || '').toLowerCase();
        } catch (e2) {}
        return { hasHelmet: true, name, reg };
    } catch (error) {
        return { hasHelmet: false, name: '', reg: '' };
    }
}


// Fast binary NBT scanner for Hypixel Auctions `item_bytes` (Base64 + GZIP -> ExtraAttributes.id).
// Avoids external NBT parsers and third-party lowestbin APIs.
export function extractSkyblockIdFromItemBytes(base64Str) {
    if (!base64Str || typeof base64Str !== 'string') return null;
    let gzip = null;
    try {
        const compressed = JavaBase64.getDecoder().decode(base64Str);
        gzip = new JavaGZIPInputStream(new JavaByteArrayInputStream(compressed));
        const out = new JavaByteArrayOutputStream(2048);
        const buf = JavaArray.newInstance(JavaByte.TYPE, 2048);
        let n;
        while ((n = gzip.read(buf, 0, 2048)) !== -1) {
            out.write(buf, 0, n);
        }
        const bytes = out.toByteArray();
        const len = bytes.length;
        if (len < 10) return null;

        // Narrow search after "ExtraAttributes" compound if present so we never match vanilla "minecraft:..." id
        let start = 0;
        for (let i = 0; i < len - 18; i++) {
            if (
                bytes[i] === 0x0a &&
                bytes[i + 1] === 0x00 &&
                bytes[i + 2] === 0x0f &&
                bytes[i + 3] === 0x45 &&
                bytes[i + 4] === 0x78 &&
                bytes[i + 5] === 0x74 &&
                bytes[i + 6] === 0x72 &&
                bytes[i + 7] === 0x61
            ) {
                start = i + 18;
                break;
            }
        }

        // Scan for NBT TAG_String (0x08) named "id" (len 0x00 0x02, 'i'=0x69, 'd'=0x64)
        for (let i = start; i < len - 7; i++) {
            if (
                bytes[i] === 0x08 &&
                bytes[i + 1] === 0x00 &&
                bytes[i + 2] === 0x02 &&
                bytes[i + 3] === 0x69 &&
                bytes[i + 4] === 0x64
            ) {
                const strLen = ((bytes[i + 5] & 0xff) << 8) | (bytes[i + 6] & 0xff);
                if (strLen <= 0 || strLen > 96 || i + 7 + strLen > len) continue;
                let s = '';
                let valid = true;
                for (let j = 0; j < strLen; j++) {
                    const ch = bytes[i + 7 + j] & 0xff;
                    if (ch === 0x3a || ch < 0x20 || ch > 0x7e) {
                        valid = false;
                        break;
                    }
                    s += String.fromCharCode(ch);
                }
                if (valid && /^[A-Z0-9_]+$/.test(s)) {
                    return s;
                }
            }
        }
        return null;
    } catch (error) {
        return null;
    } finally {
        try {
            if (gzip) gzip.close();
        } catch (e) {}
    }
}
