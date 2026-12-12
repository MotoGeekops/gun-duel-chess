/**
 * Core Three.js Scene, Renderer, Postprocessing (EffectComposer + UnrealBloomPass + ScreenFX + OutputPass),
 * Split-Screen Viewport Pipeline, Lighting, Environment, and Screen Shake.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SUN, applyWindowLight, createDust, createRoomProbe } from './lighting.js';
import { buildLivingRoom } from './room.js';
import { FPS_BASE_FOV } from './camera.js';

/**
 * Screen-space FX with fully independent Left / Right split-screen state.
 *   uFxL / uFxR   = (chromatic, speedLines, flash, distort)
 *   uFx2L / uFx2R = (highlight swell [per-viewport bloom-style lift], 0, 0, 0)
 * Single-screen mode reads the Left state for the whole frame.
 */
const ScreenFXShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.36 },
    uSplitScreen: { value: 0.0 },
    uAspect: { value: 16 / 9 },
    uFxL: { value: new THREE.Vector4(0.00018, 0, 0, 0) },
    uFxR: { value: new THREE.Vector4(0.00018, 0, 0, 0) },
    uFx2L: { value: new THREE.Vector4(0, 0, 0, 0) },
    uFx2R: { value: new THREE.Vector4(0, 0, 0, 0) },
    uFlashColorL: { value: new THREE.Color(0x7df9ff) },
    uFlashColorR: { value: new THREE.Color(0x7df9ff) },
    uSpeedColorL: { value: new THREE.Color(0xf2ecd2) },
    uSpeedColorR: { value: new THREE.Color(0xf2ecd2) }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignette;
    uniform float uSplitScreen;
    uniform float uAspect;
    uniform vec4 uFxL;
    uniform vec4 uFxR;
    uniform vec4 uFx2L;
    uniform vec4 uFx2R;
    uniform vec3 uFlashColorL;
    uniform vec3 uFlashColorR;
    uniform vec3 uSpeedColorL;
    uniform vec3 uSpeedColorR;
    varying vec2 vUv;

    float hash11(float p) {
      p = fract(p * 0.1031);
      p *= p + 33.33;
      p *= p + p;
      return fract(p);
    }

    void main() {
      bool split = uSplitScreen > 0.5;
      bool right = split && vUv.x >= 0.5;
      vec4 fx = right ? uFxR : uFxL;
      vec4 fx2 = right ? uFx2R : uFx2L;
      vec3 flashColor = right ? uFlashColorR : uFlashColorL;
      vec3 speedColor = right ? uSpeedColorR : uSpeedColorL;
      float chromatic = fx.x;
      float speedLines = fx.y;
      float flash = fx.z;
      float distort = fx.w;

      // Local UV per viewport (handles split-screen cleanly)
      vec2 localUv = vUv;
      float halfMin = 0.0;
      if (split) {
        localUv.x = fract(vUv.x * 2.0);
        halfMin = right ? 0.5 : 0.0;
      }
      float vpAspect = split ? uAspect * 0.5 : uAspect;
      vec2 centered = localUv - 0.5;
      vec2 aspectC = vec2(centered.x * vpAspect, centered.y);
      float dist = length(centered);
      float adist = length(aspectC);
      vec2 dir = dist > 0.0001 ? centered / dist : vec2(0.0);

      // Radial fold-space warp (Bishop Blink): pinch toward centre + travelling shock ripple + swirl
      vec2 sampleLocal = localUv;
      if (distort > 0.001) {
        float pinch = distort * 0.085 * smoothstep(0.0, 0.55, dist) * (1.0 - smoothstep(0.55, 0.9, dist));
        float ringR = 0.75 - distort * 0.6;
        float ripple = sin((dist - ringR) * 48.0) * exp(-abs(dist - ringR) * 9.0);
        float swirl = distort * 0.05 * exp(-dist * 3.0);
        vec2 tang = vec2(-dir.y, dir.x);
        sampleLocal = localUv - dir * pinch + dir * ripple * distort * 0.018 + tang * swirl * sin(uTime * 9.0);
      }
      // Back to full-frame UV, kept inside its own viewport half (no cross-viewport bleeding)
      vec2 sampleUv = sampleLocal;
      if (split) {
        sampleUv.x = clamp(sampleLocal.x, 0.002, 0.998) * 0.5 + halfMin;
      }
      sampleUv = clamp(sampleUv, 0.001, 0.999);

      // Chromatic aberration radially from viewport center
      vec2 caOff = centered * chromatic * (0.4 + dist * 1.8);
      if (split) caOff.x *= 0.5;
      float lo = split ? halfMin + 0.001 : 0.001;
      float hi = split ? halfMin + 0.499 : 0.999;
      vec2 uvR = sampleUv + caOff;
      vec2 uvB = sampleUv - caOff;
      uvR.x = clamp(uvR.x, lo, hi);
      uvB.x = clamp(uvB.x, lo, hi);
      float r = texture2D(tDiffuse, clamp(uvR, 0.0, 1.0)).r;
      float g = texture2D(tDiffuse, sampleUv).g;
      float b = texture2D(tDiffuse, clamp(uvB, 0.0, 1.0)).b;
      vec3 col = vec3(r, g, b);

      // Per-viewport highlight swell (caster-only regal / slam "bloom" lift)
      if (fx2.x > 0.001) {
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        col += col * smoothstep(0.35, 1.1, luma) * fx2.x * 0.9;
      }

      // Anime / Valorant-style radial wind-tunnel speed lines (crisp thin streaks of random length)
      if (speedLines > 0.01) {
        float angle = atan(aspectC.y, aspectC.x);
        float lanes = 150.0;
        float a01 = angle / 6.28318 + 0.5;
        float lane = floor(a01 * lanes);
        float laneF = fract(a01 * lanes);
        float tick = floor(uTime * 24.0);
        float h = hash11(lane * 7.13 + tick * 1.37);
        float h2 = hash11(lane * 3.71 + 11.0);
        float on = step(0.52, h);
        float width = 0.10 + h2 * 0.22;
        float streak = smoothstep(width, 0.0, abs(laneF - 0.5));
        float inner = 0.26 + h * 0.22 - speedLines * 0.12;
        float radial = smoothstep(inner, inner + 0.22, adist);
        float scroll = fract(adist * 3.0 - uTime * 6.0 + h2);
        float dash = smoothstep(0.0, 0.25, scroll) * (1.0 - smoothstep(0.65, 1.0, scroll));
        float lines = on * streak * radial * mix(0.55, 1.0, dash);
        col = mix(col, speedColor * 1.25, clamp(lines * speedLines * 0.85, 0.0, 0.9));
        // Soft tunnel darkening at the rim focuses the eye along the dash
        col *= 1.0 - smoothstep(0.35, 0.95, adist) * speedLines * 0.22;
      }

      // Vignette
      float vig = smoothstep(0.26, 0.77, dist) * uVignette;
      col *= (1.0 - vig);

      // Additive tint flash, edge-weighted so the crosshair stays readable
      float flashW = clamp(flash, 0.0, 0.85) * (0.55 + 0.45 * smoothstep(0.05, 0.6, dist));
      col = mix(col, col + flashColor * 0.85, flashW);

      gl_FragColor = vec4(col, 1.0);
    }
  `
};

const _projVec = new THREE.Vector3();
const _shakeRollQuat = new THREE.Quaternion();
const _shakeSavedQuat = new THREE.Quaternion();
const _shakeZAxis = new THREE.Vector3(0, 0, 1);
const SHAKE_MAX_OFFSET = 0.5;
const SHAKE_MAX_ROLL = 0.045;
const TRAUMA_DECAY = 2.1;

/** Smooth layered pseudo-noise in [-1, 1] (sum of incommensurate sines, zero allocations). */
function shakeNoise(t, seed) {
  return (
    Math.sin(t * 31.7 + seed * 1.93) * 0.5 +
    Math.sin(t * 57.3 + seed * 4.71) * 0.3 +
    Math.sin(t * 89.1 + seed * 7.37) * 0.2
  );
}

/** Apply a camera's shake offset + local Z-roll for one render, returning true if it must be restored. */
function applyCameraShake(cam, offset, roll) {
  const hasOffset = offset.lengthSq() > 1e-8;
  const hasRoll = Math.abs(roll) > 1e-5;
  if (!hasOffset && !hasRoll) return false;
  _shakeSavedQuat.copy(cam.quaternion);
  if (hasOffset) cam.position.add(offset);
  if (hasRoll) cam.quaternion.multiply(_shakeRollQuat.setFromAxisAngle(_shakeZAxis, roll));
  return true;
}

function restoreCameraShake(cam, offset) {
  cam.position.sub(offset);
  cam.quaternion.copy(_shakeSavedQuat);
}

/**
 * Custom render pass that supports:
 * - Single camera + optional non-clipping FPS viewmodel overlay
 * - Vertical split-screen (2 viewports with scissor test + per-half viewmodels)
 */
class ArenaScenePass extends Pass {
  constructor(gameScene) {
    super();
    this.gameScene = gameScene;
    this.needsSwap = false;
    // Three runs its shadow pass before drawing an ArrayCamera's views.
    // An empty view list updates shadows inside a valid render state
    // without drawing the world a third time.
    this.shadowCamera = new THREE.ArrayCamera([]);
  }

  render(renderer, writeBuffer, readBuffer) {
    const gs = this.gameScene;
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    const target = this.renderToScreen ? null : readBuffer;
    const fullW = target ? target.width : renderer.domElement.width;
    const fullH = target ? target.height : renderer.domElement.height;

    if (gs.splitScreenConfig && gs.splitScreenConfig.enabled) {
      const cfg = gs.splitScreenConfig;
      const halfW = Math.floor(fullW / 2);
      const rightW = fullW - halfW;

      // Render the shadow map ONCE per frame before hiding either fighter so both split viewports
      // see accurate shadows for both fighters at half the GPU shadow cost.
      if (gs._shadowsDirty && renderer.shadowMap.enabled && gs.keyLight && gs.keyLight.castShadow) {
        renderer.shadowMap.needsUpdate = true;
        renderer.render(gs.scene, this.shadowCamera);
        gs._shadowsDirty = false;
      }

      const renderHalf = (index, x, w, cam, vm, shake, roll) => {
        if (target) {
          target.scissorTest = true;
          target.viewport.set(x, 0, w, fullH);
          target.scissor.set(x, 0, w, fullH);
          renderer.setRenderTarget(target);
        } else {
          const pr = renderer.getPixelRatio();
          renderer.setRenderTarget(null);
          renderer.setScissorTest(true);
          renderer.setViewport(x / pr, 0, w / pr, fullH / pr);
          renderer.setScissor(x / pr, 0, w / pr, fullH / pr);
        }

        if (cfg.beforeRender) cfg.beforeRender(index);
        renderer.clear(true, true, true);

        const shaken = shake ? applyCameraShake(cam, shake, roll || 0) : false;
        renderer.render(gs.scene, cam);
        if (shaken) restoreCameraShake(cam, shake);

        if (vm && vm.visible && vm.scene && vm.camera) {
          renderer.clearDepth();
          renderer.render(vm.scene, vm.camera);
        }
      };

      renderHalf(0, 0, halfW, cfg.leftCamera, cfg.leftViewmodel, cfg.leftShake, gs.splitShakeRoll[0]);
      renderHalf(1, halfW, rightW, cfg.rightCamera, cfg.rightViewmodel, cfg.rightShake, gs.splitShakeRoll[1]);

      if (cfg.afterRender) cfg.afterRender();

      // Restore full viewport & disable scissor for subsequent postprocessing passes
      if (target) {
        target.scissorTest = false;
        target.viewport.set(0, 0, fullW, fullH);
        target.scissor.set(0, 0, fullW, fullH);
        renderer.setRenderTarget(target);
      } else {
        const pr = renderer.getPixelRatio();
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, fullW / pr, fullH / pr);
      }
    } else {
      if (target) {
        target.scissorTest = false;
        target.viewport.set(0, 0, fullW, fullH);
        target.scissor.set(0, 0, fullW, fullH);
        renderer.setRenderTarget(target);
      } else {
        const pr = renderer.getPixelRatio();
        renderer.setRenderTarget(null);
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, fullW / pr, fullH / pr);
      }

      renderer.clear(true, true, true);

      if (gs._shadowsDirty && renderer.shadowMap.enabled) {
        renderer.shadowMap.needsUpdate = true;
        gs._shadowsDirty = false;
      }

      const shaken = applyCameraShake(gs.camera, gs.shakeOffset, gs.shakeRoll);
      renderer.render(gs.scene, gs.camera);
      if (shaken) restoreCameraShake(gs.camera, gs.shakeOffset);

      if (gs.singleViewmodel && gs.singleViewmodel.visible && gs.singleViewmodel.scene && gs.singleViewmodel.camera) {
        renderer.clearDepth();
        renderer.render(gs.singleViewmodel.scene, gs.singleViewmodel.camera);
      }
    }

    renderer.autoClear = oldAutoClear;
  }
}

export class GameScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xc5d8ea);
    this.scene.fog = new THREE.Fog(0x726f7c, 42, 226);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this._viewW = window.innerWidth;
    this._viewH = window.innerHeight;
    this.renderer.setSize(this._viewW, this._viewH);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this._shadowsDirty = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.97;

    this.roomProbe = createRoomProbe(this.renderer);
    this.scene.environment = this.roomProbe.texture;
    this.scene.environmentIntensity = 0.53;

    this.camera = new THREE.PerspectiveCamera(
      45,
      window.innerWidth / window.innerHeight,
      0.08,
      420
    );

    // Secondary cameras for Local 2P split-screen (locked 103Ã‚Â° Hor+ FOV)
    this.splitCameras = [
      new THREE.PerspectiveCamera(FPS_BASE_FOV, (window.innerWidth * 0.5) / window.innerHeight, 0.08, 420),
      new THREE.PerspectiveCamera(FPS_BASE_FOV, (window.innerWidth * 0.5) / window.innerHeight, 0.08, 420)
    ];

    this.singleViewmodel = null;
    this.splitScreenConfig = null;

    // Live FPS / graphics settings state
    this.postProcessingEnabled = true;
    this.shakeScale = 1.0;
    this._shadowQuality = 'high';
    this._roomDetail = 'high';
    this._targetPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

    // Trauma-based camera shake: per-camera trauma in [0,1] (single camera + both split cameras).
    // Shake magnitude = traumaÃ‚Â² Ã‚Â· shakeScale, driven by layered smooth noise + subtle Z-roll.
    this.trauma = 0;
    this.splitTrauma = [0, 0];
    this.shakeIntensity = 0; // legacy mirror: current single-camera shake magnitude
    this.shakeOffset = new THREE.Vector3();
    this.shakeRoll = 0;
    this.splitShakeIntensity = [0, 0];
    this.splitShakeOffset = [new THREE.Vector3(), new THREE.Vector3()];
    this.splitShakeRoll = [0, 0];

    // Postprocessing FX pulse state
    // Leave broad diffuse highlights crisp, with soft halation on HDR peaks.
    this.baseBloomStrength = 0.31;
    this.bloomPulse = 0;
    // Independent per-viewport screen FX (index 0 = single / left, 1 = right)
    this.viewFx = [0, 1].map(() => ({
      chromatic: 0,
      speedLines: 0,
      flash: 0,
      distort: 0,
      swell: 0,
      flashColor: new THREE.Color(0x7df9ff),
      speedColor: new THREE.Color(0xf2ecd2)
    }));
    this.elapsedTime = 0;

    this._setupLighting();
    this._setupBackdrop();
    this._setupPostprocessing();

    this._onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this._viewW = w;
      this._viewH = h;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      for (const cam of this.splitCameras) {
        cam.aspect = (w * 0.5) / h;
        cam.updateProjectionMatrix();
      }
      this.renderer.setPixelRatio(this._targetPixelRatio);
      this.renderer.setSize(w, h);
      if (this.composer) {
        this.composer.setPixelRatio(this._targetPixelRatio);
        this.composer.setSize(w, h);
      }
      this._resizeEffects(w, h);
    };
    window.addEventListener('resize', this._onResize);
  }

  _resizeEffects(w, h) {
    if (!this.bloomPass) return;
    const pr = this._targetPixelRatio || 1;
    const target = this.composer.renderTarget2;
    const samples = this._roomDetail === 'high' && pr >= 1 && w * h * pr * pr <= 2400000
      ? this._hdrSamples : 0;
    if (target.samples !== samples) {
      target.dispose();
      target.samples = samples;
    }
    // EffectComposer resets the bloom pass to full size on resize.
    const bw = Math.max(1, Math.floor(w * pr * 0.5));
    const bh = Math.max(1, Math.floor(h * pr * 0.5));
    this.bloomPass.resolution.set(bw, bh);
    this.bloomPass.setSize(bw, bh);
  }

  requestShadowUpdate() {
    this._shadowsDirty = true;
  }

  _setupPostprocessing() {
    const w = this._viewW;
    const h = this._viewH;
    this.composer = new EffectComposer(this.renderer);
    // WebGL canvas AA does not reach the HDR buffer. Multisample only the
    // scene target (the two swapping passes restore it each frame).
    const gl = this.renderer.getContext();
    const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
    // Avoid multiple full-frame resolves on tile-based mobile devices.
    this._hdrSamples = samples?.includes(4) && !window.matchMedia('(pointer: coarse)').matches ? 4 : 0;
    this.composer.renderTarget2.resolveDepthBuffer = false;
    this.composer.setPixelRatio(this._targetPixelRatio);
    this.composer.setSize(w, h);

    this.scenePass = new ArenaScenePass(this);
    this.composer.addPass(this.scenePass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
      this.baseBloomStrength,
      0.64,
      1.28
    );
    // Limit the energy scattered by tiny specular reflections. The source
    // remains HDR so the tone mapper still retains the full highlight.
    this.bloomPass.highPassUniforms.smoothWidth.value = 0.48;
    const filter = this.bloomPass.materialHighPassFilter;
    filter.fragmentShader = filter.fragmentShader.replace(
      'float v = luminance( texel.xyz );',
      '$&\n texel.rgb *= 3.5 / (3.5 + v);'
    );
    this.composer.addPass(this.bloomPass);
    this._resizeEffects(w, h);

    this.screenFXPass = new ShaderPass(ScreenFXShader);
    this.composer.addPass(this.screenFXPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  _setupLighting() {
    this.scene.add(new THREE.HemisphereLight(0xd6e6ff, 0xc58b67, 0.49));

    const keyLight = new THREE.DirectionalLight(0xffdba5, 4.1);
    keyLight.position.copy(SUN).multiplyScalar(48);
    keyLight.castShadow = true;
    const shadow = keyLight.shadow;
    shadow.mapSize.set(2048, 2048);
    // Fit the tabletop and its tall props in light space, including the mug
    // and books. Keep one shared map for both cameras in split screen.
    Object.assign(shadow.camera, {
      left: -22, right: 22, top: 15, bottom: -15, near: 8, far: 100
    });
    shadow.camera.updateProjectionMatrix();
    shadow.bias = -0.00012;
    shadow.normalBias = 0.012;
    this.scene.add(keyLight);
    this.keyLight = keyLight;

    const rim = new THREE.DirectionalLight(0xabcfff, 0.64);
    rim.position.set(-16, 8, -22);
    this.scene.add(rim);
  }

  _setupBackdrop() {
    // Full real-size giant house living room around the coffee table & chessboard
    this.roomGroup = buildLivingRoom(this.scene);
    applyWindowLight(this.roomGroup, true);
    this.dust = createDust();
    this.scene.add(this.dust);
  }

  setSingleViewmodel(vm) {
    this.singleViewmodel = vm;
  }

  setSplitScreen(config) {
    this.splitScreenConfig = config;
    if (this.screenFXPass) {
      this.screenFXPass.uniforms.uSplitScreen.value = config && config.enabled ? 1.0 : 0.0;
    }
  }

  /**
   * Add raw trauma (0..1) to the single camera (-1 Ã¢â€ â€™ also to both split cameras) or one split camera.
   * Trauma accumulates (clamped to 1) and decays smoothly; shake = traumaÃ‚Â² Ã‚Â· shakeScale.
   */
  addTrauma(amount, splitIndex = -1) {
    if (!(amount > 0) || this.shakeScale <= 0) return;
    if (splitIndex === 0 || splitIndex === 1) {
      this.splitTrauma[splitIndex] = Math.min(1, this.splitTrauma[splitIndex] + amount);
    } else {
      this.trauma = Math.min(1, this.trauma + amount);
      this.splitTrauma[0] = Math.min(1, this.splitTrauma[0] + amount * 0.85);
      this.splitTrauma[1] = Math.min(1, this.splitTrauma[1] + amount * 0.85);
    }
  }

  /**
   * Legacy shake API (amount Ã¢â€°Ë† 0.05 Ã¢â‚¬Â¦ 1.0). Mapped onto trauma so that traumaÃ‚Â² Ã¢â€°Ë† amount / 1.2,
   * preserving the old peak displacement while gaining the smooth trauma falloff + roll.
   */
  addShake(amount, splitIndex = -1) {
    const scaled = amount * this.shakeScale;
    if (scaled <= 0.0001) return;
    const target = Math.sqrt(Math.min(1, amount / 1.2));
    if (splitIndex === 0 || splitIndex === 1) {
      this.splitTrauma[splitIndex] = Math.max(this.splitTrauma[splitIndex], target);
    } else {
      this.trauma = Math.max(this.trauma, target);
      this.splitTrauma[0] = Math.max(this.splitTrauma[0], target * 0.87);
      this.splitTrauma[1] = Math.max(this.splitTrauma[1], target * 0.87);
    }
  }

  /**
   * Apply live graphics & FPS settings (shadows, resolution scale, bloom/post-processing,
   * living room detail level, and screen shake).
   */
  applyGraphicsSettings(settings) {
    if (!settings) return;

    // 1. Shadows (Off / Low 512 / Medium 1024 / High 2048)
    const shadowMode = settings.shadows || 'high';
    const wantShadows = shadowMode !== 'off';
    const shadowToggled = this.renderer.shadowMap.enabled !== wantShadows;
    this.renderer.shadowMap.enabled = wantShadows;
    if (this.keyLight) {
      this.keyLight.castShadow = wantShadows;
      if (wantShadows) {
        const sizeMap = { low: 512, medium: 1024, high: 2048 };
        const targetSize = sizeMap[shadowMode] || 2048;
        if (this.keyLight.shadow.mapSize.width !== targetSize) {
          if (this.keyLight.shadow.map) {
            this.keyLight.shadow.map.dispose();
            this.keyLight.shadow.map = null;
          }
          this.keyLight.shadow.mapSize.set(targetSize, targetSize);
        }
      }
    }
    if (shadowToggled || this._shadowQuality !== shadowMode) {
      this._shadowQuality = shadowMode;
      this._shadowsDirty = true;
      this.renderer.shadowMap.needsUpdate = true;
      if (shadowToggled) {
        this.scene.traverse((obj) => {
          if (obj.isMesh && obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) m.needsUpdate = true;
          }
        });
      }
    }

    // 2. Resolution scale (pixel ratio)
    const nativePr = Math.min(window.devicePixelRatio || 1, 1.5);
    const pr = settings.resolutionScale === 'native'
      ? nativePr
      : Math.max(0.5, Math.min(2, Number(settings.resolutionScale) || 1.0));
    if (Math.abs(this._targetPixelRatio - pr) > 0.005) {
      this._targetPixelRatio = pr;
      const w = this._viewW;
      const h = this._viewH;
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(w, h);
      if (this.composer) {
        this.composer.setPixelRatio(pr);
        this.composer.setSize(w, h);
      }
      this._resizeEffects(w, h);
    }

    // 3. Post-processing & Bloom toggle
    this.postProcessingEnabled = Boolean(settings.postProcessing);

    // 4. Living room decorative detail level
    const detail = settings.roomDetail || 'high';
    if (this._roomDetail !== detail) {
      this._roomDetail = detail;
      this._resizeEffects(this._viewW, this._viewH);
    }
    if (this.roomGroup && this.roomGroup.userData.detailSets) {
      const { high, medium } = this.roomGroup.userData.detailSets;
      const showHigh = detail === 'high';
      const showMed = detail === 'high' || detail === 'medium';
      for (const obj of high) obj.visible = showHigh;
      for (const obj of medium) obj.visible = showMed;
      this._shadowsDirty = true;
    }
    if (this.dust) {
      this.dust.visible = detail === 'high';
    }

    // 5. Screen shake scale
    this.shakeScale = settings.screenShake === 'off' ? 0 : settings.screenShake === 'low' ? 0.45 : 1.0;
    if (this.shakeScale === 0) {
      this.trauma = 0;
      this.splitTrauma[0] = 0;
      this.splitTrauma[1] = 0;
    }
  }

  /**
   * Pulse screen-space FX. `splitIndex` 0 / 1 targets ONLY that split-screen viewport; -1 (default,
   * backward-compatible) pulses every viewport. `bloom` with a split index becomes a per-viewport
   * highlight swell (the bloom pass itself is shared by both halves); with -1 it drives global bloom.
   */
  pulsePostFX({
    chromatic = 0,
    bloom = 0,
    speedLines = 0,
    speedLinesColor = null,
    flash = 0,
    flashColor = null,
    distort = 0
  } = {}, splitIndex = -1) {
    const targeted = splitIndex === 0 || splitIndex === 1;
    if (bloom > 0 && !targeted) this.bloomPulse = Math.max(this.bloomPulse, bloom);
    for (let i = 0; i < 2; i++) {
      if (targeted && i !== splitIndex) continue;
      const v = this.viewFx[i];
      if (chromatic > 0) v.chromatic = Math.max(v.chromatic, chromatic);
      if (speedLines > 0) v.speedLines = Math.max(v.speedLines, speedLines);
      if (speedLinesColor !== null) v.speedColor.setHex(speedLinesColor);
      else if (speedLines > 0) v.speedColor.setHex(0xf2ecd2);
      if (flash > 0) v.flash = Math.max(v.flash, flash);
      if (flashColor !== null) v.flashColor.setHex(flashColor);
      if (distort > 0) v.distort = Math.max(v.distort, distort);
      if (bloom > 0 && targeted) v.swell = Math.max(v.swell, bloom);
    }
  }

  _updateShakeChannel(trauma, offset, seed, dt) {
    const shake = trauma * trauma * this.shakeScale;
    if (shake < 0.0004) {
      offset.set(0, 0, 0);
      return 0;
    }
    const t = this.elapsedTime;
    offset.set(
      shakeNoise(t, seed) * SHAKE_MAX_OFFSET * shake,
      shakeNoise(t, seed + 17.3) * SHAKE_MAX_OFFSET * 0.8 * shake,
      shakeNoise(t, seed + 41.9) * SHAKE_MAX_OFFSET * shake
    );
    return shakeNoise(t * 0.8, seed + 73.1) * SHAKE_MAX_ROLL * shake;
  }

  update(dt) {
    this.elapsedTime += dt;

    if (this.dust) {
      this.dust.material.uniforms.time.value = this.elapsedTime;
      this.dust.material.uniforms.scale.value = this._targetPixelRatio * this._viewH / 900;
    }

    // Animate the living room: launch pads (pulse, rings, chevron arcs, motes), fire, candles, sparks
    if (this.roomGroup && this.roomGroup.userData.update) {
      this.roomGroup.userData.update(dt);
    }

    // Trauma shake (smooth decay; magnitude falls off quadratically)
    this.shakeRoll = this._updateShakeChannel(this.trauma, this.shakeOffset, 1.0, dt);
    this.shakeIntensity = this.trauma * this.trauma * this.shakeScale;
    this.trauma = Math.max(0, this.trauma - dt * TRAUMA_DECAY);
    for (let i = 0; i < 2; i++) {
      this.splitShakeRoll[i] = this._updateShakeChannel(this.splitTrauma[i], this.splitShakeOffset[i], 5.0 + i * 9.7, dt);
      this.splitShakeIntensity[i] = this.splitTrauma[i] * this.splitTrauma[i] * this.shakeScale;
      this.splitTrauma[i] = Math.max(0, this.splitTrauma[i] - dt * TRAUMA_DECAY);
    }

    // Decay postprocessing FX pulses smoothly (independently per viewport)
    this.bloomPulse = Math.max(0, this.bloomPulse - dt * 1.4);
    for (let i = 0; i < 2; i++) {
      const v = this.viewFx[i];
      v.chromatic = Math.max(0, v.chromatic - dt * 0.045);
      v.speedLines = Math.max(0, v.speedLines - dt * 3.2);
      v.flash = Math.max(0, v.flash - dt * 2.8);
      v.distort = Math.max(0, v.distort - dt * 3.5);
      v.swell = Math.max(0, v.swell - dt * 1.6);
    }

    if (this.bloomPass) {
      this.bloomPass.strength = this.baseBloomStrength + this.bloomPulse;
    }
    if (this.screenFXPass) {
      const u = this.screenFXPass.uniforms;
      u.uTime.value = this.elapsedTime;
      u.uAspect.value = this._viewW / Math.max(1, this._viewH);
      const L = this.viewFx[0];
      const R = this.viewFx[1];
      u.uFxL.value.set(0.00018 + L.chromatic, L.speedLines, L.flash, L.distort);
      u.uFxR.value.set(0.00018 + R.chromatic, R.speedLines, R.flash, R.distort);
      u.uFx2L.value.x = L.swell;
      u.uFx2R.value.x = R.swell;
      u.uFlashColorL.value.copy(L.flashColor);
      u.uFlashColorR.value.copy(R.flashColor);
      u.uSpeedColorL.value.copy(L.speedColor);
      u.uSpeedColorR.value.copy(R.speedColor);
    }
  }

  render() {
    if (this.splitScreenConfig && this.splitScreenConfig.enabled) {
      this.splitScreenConfig.leftShake = this.splitShakeOffset[0];
      this.splitScreenConfig.rightShake = this.splitShakeOffset[1];
    }
    if (this.postProcessingEnabled && this.composer) {
      this.composer.render();
    } else if (this.scenePass) {
      // Ultra-fast direct render path bypassing EffectComposer & Bloom for maximum FPS
      this.scenePass.renderToScreen = true;
      this.scenePass.render(this.renderer, null, null);
      this.scenePass.renderToScreen = false;
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  projectToScreen(worldPos, cameraOverride = null, viewport = null) {
    const cam = cameraOverride || this.camera;
    const v = _projVec.copy(worldPos).project(cam);
    const fullW = this._viewW;
    const fullH = this._viewH;
    const vx = viewport ? viewport.x : 0;
    const vy = viewport ? viewport.y : 0;
    const vw = viewport ? viewport.w : fullW;
    const vh = viewport ? viewport.h : fullH;
    return {
      x: vx + (v.x * 0.5 + 0.5) * vw,
      y: vy + (-v.y * 0.5 + 0.5) * vh,
      visible: v.z >= -1 && v.z <= 1 && v.x >= -1.05 && v.x <= 1.05 && v.y >= -1.05 && v.y <= 1.05
    };
  }

  prewarm() {
    try {
      this.renderer.compile(this.scene, this.camera);
    } catch {
      // Ignore in headless/test environments without full WebGL context
    }
  }

  compileObject(object, camera = this.camera, targetScene = this.scene) {
    if (!object) return;
    try {
      this.renderer.compile(object, camera, targetScene);
    } catch {
      // Ignore in headless/test environments
    }
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    if (this.composer) this.composer.dispose();
    this.dust.geometry.dispose();
    this.dust.material.dispose();
    this.roomProbe.dispose();
    this.renderer.dispose();
  }
}
