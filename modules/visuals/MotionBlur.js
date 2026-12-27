// Real motion blur: every frame of the world is mixed with the one before, so what moves leaves a trail and what stands still is sharp.
// It is a post effect of the game itself, drawn after the world and before the HUD, so text, menus and the crosshair stay clear.
//
// The effect is built here and handed to the game's shader store, which spares a resource pack. Resource reloads empty that store; the
// tick notices and puts it back.

import { getMinecraft, isWorldReady } from '../../core/Compat';
import { ModuleBase, v6Log } from '../../core/Lifecycle';

const R = 'net.minecraft.client.renderer.';
const FRAGMENT = `#version 330

uniform sampler2D InSampler;
uniform sampler2D PrevSampler;

layout(std140) uniform MotionConfig {
    float Keep;
};

in vec2 texCoord;

out vec4 fragColor;

void main() {
    vec3 now = texture(InSampler, texCoord).rgb;
    vec3 change = now - texture(PrevSampler, texCoord).rgb;
    // At least one color step per frame, or rounding would leave a faint ghost for good.
    vec3 left = max(abs(change) * Keep - 1.0 / 255.0, 0.0);
    fragColor = vec4(now - sign(change) * min(left, abs(change)), 1.0);
}
`;
const blit = (from, to) => ({
    vertex_shader: 'minecraft:core/screenquad',
    fragment_shader: 'minecraft:post/blit',
    inputs: [{ sampler_name: 'In', target: from }],
    output: to,
    uniforms: { BlitConfig: [{ name: 'ColorModulate', type: 'vec4', value: [1, 1, 1, 1] }] },
});
const EFFECT = {
    targets: { swap: {}, 'canorus:previous': { persistent: true } },
    passes: [
        {
            vertex_shader: 'minecraft:core/screenquad',
            fragment_shader: 'canorus:post/motion_blur',
            inputs: [
                { sampler_name: 'In', target: 'minecraft:main' },
                { sampler_name: 'Prev', target: 'canorus:previous' },
            ],
            output: 'swap',
            uniforms: { MotionConfig: [{ name: 'Keep', type: 'float', value: 0 }] },
        },
        blit('swap', 'canorus:previous'),
        blit('swap', 'minecraft:main'),
    ],
};

const JClass = Java.type('java.lang.Class');
const classOf = (name) => JClass.forName(name);
const fields = {};
function field(owner, name) {
    const key = owner + name;
    if (!fields[key]) {
        fields[key] = classOf(owner).getDeclaredField(name);
        fields[key].setAccessible(true);
    }
    return fields[key];
}
function make(owner, args) {
    const c = classOf(owner).getDeclaredConstructors()[0];
    c.setAccessible(true);
    return c.newInstance(args);
}

// How much of the last frame stays after dt milliseconds. The trail lasts as long at 60 frames a second as at 200.
export const keepFor = (strength, dt) => Math.min(0.96, Math.exp(-Math.max(1, dt) / Math.max(1, strength * 1.2)));

class MotionBlurModule extends ModuleBase {
    constructor() {
        super({
            name: 'Motion Blur',
            subcategory: 'Visuals',
            description: 'Leaves a soft trail behind everything that moves on the screen.',
            tooltip: 'Sharp when you stand still. The HUD and menus are never blurred.',
            theme: '#38bdf8',
            isMacro: false,
            autoDisableOnWorldUnload: false,
            ignoreFailsafes: true,
        });
        this.strength = 60;
        this.store = null; // the shader store the effect was put into
        this.buffer = null; // holds Keep on the graphics card
        this.kept = -1;
        this.frameMs = 8;
        this.lastFrame = 0;
        this.failed = false;
        this.addSlider('Strength %', 10, 100, 60, (v) => (this.strength = Number(v) || 60), 'How long the trail is.');

        this.render2D(() => {
            const now = Date.now();
            if (now - this.lastFrame < 200) this.frameMs += (now - this.lastFrame - this.frameMs) * 0.05;
            this.lastFrame = now;
        });
        this.on('tick', () => this._onTick());
        this.on('gameUnload', () => this._clear());
    }

    onEnable() {
        this.failed = false;
        this.store = null;
        this.setState('ACTIVE');
    }

    onDisable() {
        this._clear();
        this.setState('IDLE');
    }

    _effect() {
        if (!this.id) this.id = Java.type('net.minecraft.resources.Identifier').fromNamespaceAndPath('canorus', 'motion_blur');
        return this.id;
    }

    _onTick() {
        if (this.failed || !isWorldReady()) return;
        try {
            const game = getMinecraft().gameRenderer;
            const current = game.currentPostEffect();
            // Another effect is on, such as looking through the eyes of a creeper.
            if (current && !current.equals(this._effect())) return;
            this._install();
            if (!current) {
                this._setKeep(0); // the kept picture is an old one
                field(R + 'GameRenderer', 'postEffectId').set(game, this._effect());
                field(R + 'GameRenderer', 'effectActive').setBoolean(game, true);
            } else this._setKeep(keepFor(this.strength, this.frameMs));
        } catch (error) {
            this.failed = true;
            this._clear();
            v6Log('MotionBlur', 'off: ' + error + (error.stack ? '\n' + error.stack : ''));
            this.message('&cMotion blur does not work on this version of the game.');
        }
    }

    _install() {
        const shaders = getMinecraft().getShaderManager();
        const store = field(R + 'ShaderManager', 'compilationCache').get(shaders);
        if (this.store === store) return;
        const cache = R + 'ShaderManager$CompilationCache';
        const configs = field(cache, 'configs');
        const old = configs.get(store);
        const configClass = R + 'ShaderManager$Configs';
        const Identifier = Java.type('net.minecraft.resources.Identifier');
        const HashMap = Java.type('java.util.HashMap');
        const sources = new HashMap(field(configClass, 'shaderSources').get(old));
        sources.put(make(R + 'ShaderManager$ShaderSourceKey', [Identifier.fromNamespaceAndPath('canorus', 'post/motion_blur'), Java.type('com.mojang.blaze3d.shaders.ShaderType').FRAGMENT]), FRAGMENT);
        configs.set(store, make(configClass, [sources, field(configClass, 'postChains').get(old)]));

        // Built here and not by the game: if the game fails to build an effect, it switches the user's resource packs off.
        const chains = field(cache, 'postChains').get(store);
        const known = chains.get(this._effect());
        let chain = known && known.isPresent() ? known.get() : null;
        if (!chain) {
            const json = Java.type('com.google.gson.JsonParser').parseString(JSON.stringify(EFFECT));
            const config = Java.type(R + 'PostChainConfig').CODEC.parse(Java.type('com.mojang.serialization.JsonOps').INSTANCE, json).getOrThrow();
            chain = Java.type(R + 'PostChain').load(
                config,
                field(R + 'ShaderManager', 'textureManager').get(shaders),
                Java.type(R + 'LevelTargetBundle').MAIN_TARGETS,
                this._effect(),
                field(R + 'ShaderManager', 'postChainProjection').get(shaders),
                field(R + 'ShaderManager', 'postChainProjectionMatrixBuffer').get(shaders)
            );
            chains.put(this._effect(), Java.type('java.util.Optional').of(chain));
        }
        // The game writes an effect's numbers once. A buffer that can be written again lets Keep follow the frame rate.
        const Buffers = Java.type('com.mojang.blaze3d.buffers.GpuBuffer');
        this.bytes = Java.type('java.nio.ByteBuffer').allocateDirect(16).order(Java.type('java.nio.ByteOrder').nativeOrder());
        this.buffer = Java.type('com.mojang.blaze3d.systems.RenderSystem').getDevice().createBuffer(() => 'Canorus motion blur', Buffers.USAGE_UNIFORM | Buffers.USAGE_COPY_DST, this.bytes);
        field(R + 'PostPass', 'customUniforms').get(field(R + 'PostChain', 'passes').get(chain).get(0)).put('MotionConfig', this.buffer);
        this.kept = 0;
        this.store = store;
    }

    _setKeep(keep) {
        if (Math.abs(keep - this.kept) < 0.008) return;
        this.kept = keep;
        this.bytes.clear();
        this.bytes.putFloat(0, keep);
        Java.type('com.mojang.blaze3d.systems.RenderSystem').getDevice().createCommandEncoder().writeToBuffer(this.buffer.slice(), this.bytes);
    }

    _clear() {
        try {
            const game = getMinecraft().gameRenderer;
            const current = game.currentPostEffect();
            if (current && current.equals(this._effect())) game.clearPostEffect();
        } catch (error) {}
    }
}

export const MotionBlur = new MotionBlurModule();
