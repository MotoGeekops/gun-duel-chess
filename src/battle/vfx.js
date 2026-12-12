/**
 * Pooled Ability & Combat VFX System (60fps, zero per-frame allocations)
 * Custom GLSL shaders (Hex Energy Shield Wall, Royal Guard Rune Dome, Fireball),
 * Instanced particle pools (sparks, dust/smoke, debris shards), decals, lightning arcs,
 * dash afterimage ghosts, leap motion ribbons, and dynamic point-light flashes.
 */

import * as THREE from 'three';
import { createPieceMesh } from '../render/pieces.js';
import { getSupportHeightAt } from './roomCollision.js';
import {
  easeOutExpo,
  easeInExpo,
  easeOutCubic,
  easeInBack,
  easeOutBack,
  getTeamColors,
  makeSmokeTexture,
  makeGlyphAtlasTexture,
  makeSkidTexture,
  makeCrackMaskTexture,
  getVoronoiCrackTexture,
  RING_MODE,
  createRingFxMaterial,
  STRIP_MODE,
  makeStripGeometry,
  writeStripGeometry,
  createStripMaterial,
  SHELL_MODE,
  createDissolveMaterial,
  BillboardPool,
  createSmokeBillboardMaterial,
  createShimmerBillboardMaterial,
  createGlyphBillboardMaterial,
  makeHexShardGeometry,
  createHexShardMaterial,
  createCrackDecalMaterial,
  createCrownBurstMaterial,
  createInvulnShimmerMaterial,
  createPlasmaCrestMaterial,
  createEnergyBeamMaterial,
  createPrismCrystalMaterial,
  createSupernovaMaterial,
  createLaneTelegraphMaterial
} from './vfxPrimitives.js';

export {
  easeOutExpo,
  easeInExpo,
  easeOutCubic,
  easeInBack,
  easeOutBack,
  getTeamColors,
  RING_MODE,
  SHELL_MODE,
  createDissolveMaterial,
  createInvulnShimmerMaterial
};

const SPARK_CAP = 320;
const SMOKE_CAP = 110;
const DEBRIS_CAP = 120;
const RING_CAP = 22;
const FIREBALL_CAP = 16;
const DECAL_CAP = 44;
const LIGHT_CAP = 4;
const BULLET_TRACER_CAP = 48;

// Ability VFX pools (all pre-allocated at init; spawning only flips pooled slots active)
const RING_FX_CAP = 30;          // shader rings: shockwave / telegraph / sonic pop / rune lock ring
const RIBBON_CAP = 14;           // smooth view-facing ribbon trails (Knight leap arc, legacy trail API)
const RIBBON_POINTS = 48;
const BOLT_CAP = 6;              // Bishop branching lightning tethers
const BOLT_MAIN_POINTS = 22;
const BOLT_FORKS = 3;
const BOLT_FORK_POINTS = 9;
const ARC_PREVIEW_CAP = 3;       // Queen predicted grenade-arc flashes
const ARC_POINTS = 28;
const GHOST_CAP = 14;            // pooled piece shells: dash smear ghosts / blink dissolve / materialize
const GHOST_PARTS = 4;
const CROWN_FLASH_CAP = 4;       // King crown-of-light bursts
const ROYAL_RING_LATS = [0.92, 0.6, 0.18]; // King lock-ring landing heights (fraction of piece height, top → bottom)
const SMOKE_BB_CAP = 120;        // soft rolling smoke / dust billboards
const SHIMMER_CAP = 6;           // heat-distortion shimmer sprites
const GLYPH_CAP = 170;           // rune glyph + soft mote billboards (Bishop glyphs, King heal motes, embers)
const HEX_SHARD_CAP = 110;       // instanced hex prisms (Rook wall shatter, King golden glass)
const CRACK_DECAL_CAP = 4;       // cooling ember fissure decals (Knight slam)
const PIECE_TYPES = ['p', 'n', 'b', 'r', 'q', 'k'];

// Multi-ability kit pools (Ultimates & tactical abilities), all pre-allocated in _initKitPools()
const CREST_CAP = 6;              // Knight stampede crests (3 per Knight) + Iron Joust lance prow
const RAIL_RIG_CAP = 2;           // Bishop Astral Rail charge rigs (targeting laser + 3 rune rings)
const RAIL_BEAM_CAP = 2;          // Bishop Astral Rail beams (core + sheath + helix)
const RAIL_HELIX_POINTS = 210;
const PRISM_CAP = 2;              // Bishop Prism Snare totems
const NOVA_CAP = 2;               // King Checkmate Supernova orbs
const LANE_CAP = 6;               // ground chevron lane telegraphs
const AURA_CAP = 6;               // foot aura rings (Surge / Overdrive / Bastion armor / Berserk)
const HALO_CAP = 2;               // Queen Monarch crown halos
const BEACON_CAP = 3;             // vertical HDR beacon columns (Rook siege lock)

// Pooled fractured-hardwood chunk instances (wedge / block / splinter / board tile slab), pre-allocated
const WOOD_WEDGE_CAP = 64;
const WOOD_BLOCK_CAP = 96;
const WOOD_SPLINTER_CAP = 144;
const TILE_CHUNK_CAP = 36;
const BOARD_TILE_COLORS = [0xe6dcc4, 0x6b4730];
const WOOD_GRAVITY = 24;
const WOOD_RESTITUTION = 0.36;
const WOOD_FADE_TIME = 0.42;

// Classical wooden piece palettes: [primary, secondary, inner heartwood]
const WOOD_PALETTES = {
  w: [0xefe0c0, 0xd9ba86, 0xf5ebd4],
  b: [0x261e19, 0x3e3026, 0x1b1512]
};
const WOOD_DUST = { w: 0xcdb48e, b: 0x4a3a2e };
const WOOD_SPARK = { w: 0xffd9a0, b: 0xffb070 };

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _tmpVec = new THREE.Vector3();
const _tmpVec2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function clampUnit(v) {
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/** Allocation-free pool lookup: first slot with `active === false`, or null. */
function firstInactive(pool) {
  for (let i = 0; i < pool.length; i++) {
    if (!pool[i].active) return pool[i];
  }
  return null;
}

/** Allocation-free pool lookup: slot with the least remaining life (recycled when pool is full). */
function lowestLife(pool) {
  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    if (pool[i].life < best.life) best = pool[i];
  }
  return best;
}

// ---------------------------------------------------------------------------
// Procedural Canvas Textures (cached once per VFXSystem)
// ---------------------------------------------------------------------------
function makeScorchTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  g.addColorStop(0, 'rgba(8, 6, 5, 0.92)');
  g.addColorStop(0.45, 'rgba(28, 16, 10, 0.72)');
  g.addColorStop(0.75, 'rgba(55, 25, 10, 0.25)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeCrackTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  const g = ctx.createRadialGradient(128, 128, 8, 128, 128, 110);
  g.addColorStop(0, 'rgba(255, 166, 77, 0.55)');
  g.addColorStop(0.45, 'rgba(20, 14, 10, 0.55)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(255, 195, 110, 0.9)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 9; i++) {
    const baseAngle = (i / 9) * Math.PI * 2 + (i % 2) * 0.18;
    ctx.beginPath();
    let x = 128;
    let y = 128;
    ctx.moveTo(x, y);
    for (let seg = 0; seg < 4; seg++) {
      const a = baseAngle + (Math.sin(i * 3.1 + seg * 2.4) * 0.32);
      const step = 22 + seg * 5;
      x += Math.cos(a) * step;
      y += Math.sin(a) * step;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSigilTexture(strokeHex = '#7df9ff', fillHex = 'rgba(125,249,255,0.22)') {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 120);
  g.addColorStop(0, fillHex);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = strokeHex;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(128, 128, 108, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(128, 128, 82, 0, Math.PI * 2);
  ctx.stroke();

  // Inner geometric star / rune ticks
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const x1 = 128 + Math.cos(a) * 82;
    const y1 = 128 + Math.sin(a) * 82;
    const x2 = 128 + Math.cos(a) * 108;
    const y2 = 128 + Math.sin(a) * 108;
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();

  // Inscribed diamond
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const x = 128 + Math.cos(a) * 76;
    const y = 128 + Math.sin(a) * 76;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeCrownTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 120);
  g.addColorStop(0, 'rgba(255, 232, 130, 0.85)');
  g.addColorStop(0.5, 'rgba(255, 195, 64, 0.32)');
  g.addColorStop(1, 'rgba(255, 195, 64, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#fff1a8';
  ctx.strokeStyle = '#ffbe3d';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(52, 178);
  ctx.lineTo(66, 92);
  ctx.lineTo(100, 132);
  ctx.lineTo(128, 72);
  ctx.lineTo(156, 132);
  ctx.lineTo(190, 92);
  ctx.lineTo(204, 178);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillRect(52, 184, 152, 16);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// Custom Shader Materials
// ---------------------------------------------------------------------------

/**
 * Rook Fortify Wall: assembles hex-by-hex from the ground up (each cell pops in with an HDR
 * construction flash as the build wave passes), carved castle-masonry base, glowing team hex energy
 * grid, Fresnel rim, glowing ground anchor strip, hit ripples, procedural fracture cracks that grow
 * with `uCrack` (0 → 1), and an unstable expiry flicker. Normal alpha blending so the stone reads solid.
 */
export function createFortifyWallMaterial(colorHex = 0xf5c85b, accentHex = 0xfff3d4) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
      uAccent: { value: new THREE.Color(accentHex) },
      uFlicker: { value: 1.0 },
      uRise: { value: 0.0 },
      uBuild: { value: 0.0 },
      uBuildT: { value: 0.0 },
      uBuildDur: { value: 0.26 },
      uHalfH: { value: 0.84 },
      uCrack: { value: 0.0 },
      uCrackMap: { value: getVoronoiCrackTexture() },
      uSeed: { value: 0.0 },
      uRipples: {
        value: [
          new THREE.Vector4(0, 0, 10, 0),
          new THREE.Vector4(0, 0, 10, 0),
          new THREE.Vector4(0, 0, 10, 0),
          new THREE.Vector4(0, 0, 10, 0)
        ]
      }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        vUv = uv;
        vLocalPos = position;
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform vec3 uAccent;
      uniform float uFlicker;
      uniform float uBuild;
      uniform float uBuildT;
      uniform float uBuildDur;
      uniform float uHalfH;
      uniform float uCrack;
      uniform sampler2D uCrackMap;
      uniform float uSeed;
      uniform vec4 uRipples[4];
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      float hexDist(vec2 p) {
        p = abs(p);
        return max(dot(p, normalize(vec2(1.0, 1.73205))), p.x);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
      }

      void main() {
        float h01 = clamp((vLocalPos.y + uHalfH) / (2.0 * uHalfH), 0.0, 1.0);

        // --- Hex cell lattice (static for the build reveal) ---
        vec2 hUv = vec2(vLocalPos.x * 3.2, vLocalPos.y * 3.2);
        vec2 r = vec2(1.0, 1.73205);
        vec2 hh = r * 0.5;
        vec2 a = mod(hUv, r) - hh;
        vec2 b = mod(hUv - hh, r) - hh;
        vec2 gv = dot(a, a) < dot(b, b) ? a : b;
        vec2 id = hUv - gv;
        float edgeD = 0.5 - hexDist(gv);
        float hexLine = smoothstep(0.065, 0.015, edgeD);

        // --- Hex-by-hex assembly from the ground up ---
        float cellH = clamp((id.y / 3.2 + uHalfH) / (2.0 * uHalfH), 0.0, 1.0);
        float revealAt = clamp(cellH * 0.82 + hash12(id + uSeed) * 0.16, 0.0, 1.0);
        if (uBuild < 0.999 && revealAt > uBuild) discard;
        float cellAge = uBuildT - revealAt * uBuildDur;
        float buildFlash = exp(-max(cellAge, 0.0) * 9.0) * step(0.0, cellAge);
        float frontGlow = (1.0 - smoothstep(0.0, 0.08, abs(h01 - uBuild))) * (1.0 - step(0.999, uBuild));

        vec3 viewDir = normalize(vViewPos);
        float fresnel = pow(max(0.0, 1.0 - abs(dot(normalize(vNormal), viewDir))), 2.2);

        // --- Scrolling energy shimmer & scan sweep ---
        float shimmer = smoothstep(0.82, 1.0, sin(id.y * 0.9 + id.x * 0.4 - uTime * 3.5) * 0.5 + 0.5);
        float scan = smoothstep(0.86, 1.0, sin(vLocalPos.y * 8.0 - uTime * 5.0) * 0.5 + 0.5);

        // --- Carved castle-stone masonry base (bottom ~30%) ---
        float masonryMask = 1.0 - smoothstep(0.24, 0.34, h01 + (hash12(id) - 0.5) * 0.06);
        vec2 brickUv = vec2(vLocalPos.x / 0.42, (vLocalPos.y + uHalfH) / 0.17);
        float row = floor(brickUv.y);
        brickUv.x += mod(row, 2.0) * 0.5;
        vec2 bf = fract(brickUv);
        vec2 bid = floor(brickUv);
        float mortar = 1.0 - smoothstep(0.035, 0.08, min(min(bf.x, 1.0 - bf.x) * 0.42, min(bf.y, 1.0 - bf.y) * 0.17) * 6.0);
        float stoneVar = hash12(bid + 7.0) * 0.18 + vnoise(vLocalPos.xy * 14.0) * 0.12;
        vec3 stone = vec3(0.34, 0.31, 0.29) * (0.75 + stoneVar) + uColor * 0.08;
        stone *= 1.0 - mortar * 0.55;
        // Energy seeping through the mortar joints
        vec3 mortarGlow = uColor * mortar * 0.9;

        // --- Hit ripples ---
        float rippleSum = 0.0;
        for (int i = 0; i < 4; i++) {
          vec4 rp = uRipples[i];
          if (rp.w > 0.5) {
            float d = length(vLocalPos.xy - rp.xy);
            rippleSum += exp(-abs(d - rp.z * 4.2) * 10.0) * exp(-rp.z * 2.8);
          }
        }

        // --- Fracture cracks via baked Voronoi map (0 taps undamaged, 1 tap when cracked) ---
        float cracks = 0.0;
        if (uCrack > 0.001) {
          vec3 cm = texture2D(uCrackMap, vLocalPos.xy * 0.42 + vec2(uSeed * 0.17, uSeed * 0.11)).rgb;
          float primaryGate = smoothstep(cm.b - 0.07, cm.b + 0.04, uCrack * 1.15);
          float fineGate = smoothstep(cm.b - 0.05, cm.b + 0.08, max(0.0, uCrack - 0.25) * 1.35);
          float crackLine = clamp(cm.r * primaryGate + cm.g * fineGate * 0.55, 0.0, 1.0);
          cracks = crackLine * smoothstep(0.0, 0.12, uCrack) * (0.45 + uCrack * 0.55);
        }

        // --- Border + glowing ground anchor strip ---
        float edgeX = smoothstep(0.43, 0.5, abs(vUv.x - 0.5));
        float edgeTop = smoothstep(0.95, 1.0, h01);
        float border = max(edgeX, edgeTop);
        float anchor = 1.0 - smoothstep(0.0, 0.06, h01);

        // --- Compose: energy field (HDR lines / rim / flashes) over translucent fill ---
        vec3 energy = uColor * (0.22 + hexLine * 2.0 + fresnel * 1.4 + border * 1.6 + scan * 0.45 + shimmer * hexLine * 0.8);
        energy += uAccent * (buildFlash * 2.6 + frontGlow * 1.8 + anchor * 2.4);
        energy += vec3(1.0, 0.98, 0.92) * rippleSum * 2.8;
        energy += mix(uAccent, vec3(1.0), 0.5) * cracks * 2.6;
        float energyA = clamp(0.2 + hexLine * 0.55 + fresnel * 0.35 + border * 0.45 + buildFlash * 0.6 + rippleSum * 0.6 + cracks * 0.8 + anchor * 0.5, 0.0, 0.95);

        vec3 masonCol = stone + mortarGlow + uAccent * (buildFlash * 1.6 + anchor * 1.8) + fresnel * uColor * 0.5 + vec3(1.0) * rippleSum * 1.5 + uAccent * cracks * 2.0;
        float masonA = 0.9;

        vec3 col = mix(energy, masonCol, masonryMask);
        float alpha = mix(energyA, masonA, masonryMask);
        alpha *= uFlicker;
        gl_FragColor = vec4(col * mix(1.0, uFlicker, 0.5), alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  });
}
/**
 * King Royal Guard Dome: Fresnel gold glass, scrolling arcane rune bands + diamond lattice,
 * team-accent rim, impact ripples (uRipples: xyz = local hit dir, w = age), glowing fracture cracks
 * that spread with uDamage = clamp(1 - shieldHp / 75, 0, 1), and a lock-in flash (uLock 1 → 0).
 * Additive: only the rim / runes / cracks / ripples exceed the ~1.15 bloom threshold.
 */
export function createRoyalDomeMaterial(colorHex = 0xffcf4d, accentHex = 0xfff3d4) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
      uAccent: { value: new THREE.Color(accentHex) },
      uIntensity: { value: 1.0 },
      uDamage: { value: 0.0 },
      uCrackMap: { value: getVoronoiCrackTexture() },
      uLock: { value: 0.0 },
      uSeed: { value: 0.0 },
      uRipples: {
        value: [
          new THREE.Vector4(0, 1, 0, 10),
          new THREE.Vector4(0, 1, 0, 10),
          new THREE.Vector4(0, 1, 0, 10),
          new THREE.Vector4(0, 1, 0, 10)
        ]
      }
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      varying vec3 vLocalDir;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vLocalDir = normalize(position);
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform vec3 uAccent;
      uniform float uIntensity;
      uniform float uDamage;
      uniform sampler2D uCrackMap;
      uniform float uLock;
      uniform float uSeed;
      uniform vec4 uRipples[4];
      varying vec3 vNormal;
      varying vec3 vViewPos;
      varying vec3 vLocalDir;
      varying vec2 vUv;

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewPos);
        float fresnel = pow(max(0.0, 1.0 - abs(dot(n, v))), 2.4);
        // Keep the King's 1P view crisp when looking out from inside the dome
        float insideScale = gl_FrontFacing ? 1.0 : 0.62;

        // Scrolling rune bands along latitude & longitude
        float lat = vUv.y * 12.0 - uTime * 0.9;
        float lon = vUv.x * 24.0 + uTime * 1.4;
        float band = smoothstep(0.82, 0.96, abs(sin(lat * 3.14159)));
        float glyph = step(0.35, sin(lon * 2.0) * cos(lat * 4.0 + lon));
        float runePattern = band * glyph;

        // Subtle diamond lattice
        float lattice = smoothstep(0.9, 0.98, abs(sin((vUv.x + vUv.y) * 34.0 + uTime * 2.0)));

        // Impact ripples on dome surface
        float rippleSum = 0.0;
        for (int i = 0; i < 4; i++) {
          vec4 rp = uRipples[i];
          if (rp.w < 1.5) {
            float ang = acos(clamp(dot(vLocalDir, normalize(rp.xyz)), -1.0, 1.0));
            float ring = exp(-abs(ang - rp.w * 2.6) * 14.0) * exp(-rp.w * 2.6);
            rippleSum += ring;
          }
        }

        // Glowing fracture cracks via baked Voronoi map (0 taps undamaged, 1 tap equatorial, 2 near poles)
        float cracks = 0.0;
        float unstable = 0.0;
        if (uDamage > 0.001) {
          vec3 cm = texture2D(uCrackMap, vUv * vec2(2.0, 1.0) + vec2(uSeed * 0.13, 0.0)).rgb;
          float poleBlend = smoothstep(0.62, 0.88, abs(vLocalDir.y));
          if (poleBlend > 0.01) {
            vec3 cap = texture2D(uCrackMap, vLocalDir.xz * 0.65 + vec2(uSeed * 0.17, 0.31)).rgb;
            cm = mix(cm, cap, poleBlend);
          }
          float pGate = smoothstep(cm.b - 0.07, cm.b + 0.04, uDamage * 1.15);
          float fGate = smoothstep(cm.b - 0.05, cm.b + 0.08, max(0.0, uDamage - 0.25) * 1.35);
          float crackLine = clamp(cm.r * pGate + cm.g * fGate * 0.55, 0.0, 1.0);
          cracks = crackLine * smoothstep(0.0, 0.15, uDamage);
          // Damaged shield destabilises: faint crawling flicker
          unstable = uDamage * (0.5 + 0.5 * sin(uTime * 31.0 + vLocalDir.y * 9.0));
        }

        // Team-accent rim + crisp expanding latitude lock-in band (tuned below white-out under bloom)
        float rim = pow(max(0.0, fresnel), 1.6);
        float lockBand = 0.0;
        if (uLock > 0.001) {
          float ld = (vUv.y - (0.48 + (1.0 - uLock) * 0.52)) * 7.5;
          lockBand = exp(-ld * ld);
        }

        vec3 col = uColor * (0.28 + fresnel * 1.55 + runePattern * 1.45 + lattice * 0.45) * insideScale;
        col += uAccent * rim * 1.3 * insideScale;
        col += vec3(1.0, 0.97, 0.85) * rippleSum * 3.2;
        col += mix(uColor, vec3(1.0, 0.95, 0.8), 0.6) * cracks * (2.4 + unstable * 0.9);
        col += vec3(1.0, 0.94, 0.72) * uLock * (0.2 + fresnel * 1.1 + lockBand * 1.05) * insideScale;

        float alpha = clamp(0.1 + fresnel * 0.48 + runePattern * 0.26 + rippleSum * 0.58 + cracks * 0.68 + uLock * (0.18 + lockBand * 0.24), 0.0, 0.88) * uIntensity * (gl_FrontFacing ? 1.0 : 0.74);
        gl_FragColor = vec4(col * uIntensity, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

/**
 * Expanding Fireball shader (animated layered noise sphere with hot core -> orange -> ember fade).
 */
function createFireballMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uCoreColor: { value: new THREE.Color(0xfff5c0) },
      uMidColor: { value: new THREE.Color(0xff7722) },
      uEdgeColor: { value: new THREE.Color(0xc21f0e) }
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uProgress;
      varying vec3 vNormal;
      varying vec3 vPos;
      varying vec3 vViewPos;

      float noise3(vec3 p) {
        return sin(p.x * 4.2 + uTime * 8.0) * cos(p.y * 4.5 - uTime * 6.0) * sin(p.z * 4.1 + uTime * 7.0);
      }

      void main() {
        float disp = noise3(position * 1.8) * 0.22 * (0.4 + uProgress * 0.8);
        vec3 displaced = position + normal * disp;
        vPos = displaced;
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(displaced, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uProgress;
      uniform vec3 uCoreColor;
      uniform vec3 uMidColor;
      uniform vec3 uEdgeColor;
      varying vec3 vNormal;
      varying vec3 vPos;
      varying vec3 vViewPos;

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewPos);
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);

        float turb = sin(vPos.x * 6.0 + uTime * 11.0) * sin(vPos.y * 6.5 - uTime * 9.0) * cos(vPos.z * 5.8 + uTime * 10.0);
        float heat = clamp(ndotv * 0.85 + turb * 0.35 + (1.0 - uProgress) * 0.45, 0.0, 1.0);

        vec3 col = mix(uEdgeColor, uMidColor, smoothstep(0.15, 0.58, heat));
        col = mix(col, uCoreColor * 2.2, smoothstep(0.62, 0.95, heat));

        float fade = pow(1.0 - clamp(uProgress, 0.0, 1.0), 1.35);
        float alpha = clamp((0.35 + ndotv * 0.65) * fade, 0.0, 1.0);
        gl_FragColor = vec4(col * (1.2 + (1.0 - uProgress) * 1.2), alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
}

// ---------------------------------------------------------------------------
// Main Pooled VFXSystem
// ---------------------------------------------------------------------------
// -----------------------------------------------------------------------------
// Fractured hardwood chunk geometries (built ONCE at init, shared by instanced pools)
// -----------------------------------------------------------------------------
function makeSeededRand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Jitter every vertex (coincident positions jittered identically so faces stay closed), then facet. */
function fractureGeometry(geo, amount, seed) {
  const rand = makeSeededRand(seed);
  const pos = geo.attributes.position;
  const offsets = new Map();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    let off = offsets.get(key);
    if (!off) {
      off = [(rand() - 0.5) * amount, (rand() - 0.5) * amount, (rand() - 0.5) * amount];
      offsets.set(key, off);
    }
    pos.setXYZ(i, pos.getX(i) + off[0], pos.getY(i) + off[1], pos.getZ(i) + off[2]);
  }
  const out = geo.index ? geo.toNonIndexed() : geo;
  if (out !== geo) geo.dispose();
  out.computeVertexNormals();
  out.center();
  return out;
}

/** Broken curved pedestal/stem wedge: an annular arc sector of the turned base, extruded. */
function makeWoodWedgeGeometry() {
  const shape = new THREE.Shape();
  const outer = 0.26;
  const inner = 0.07;
  const a0 = -0.62;
  const a1 = 0.62;
  shape.moveTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
  shape.lineTo(Math.cos(a0) * outer, Math.sin(a0) * outer);
  shape.absarc(0, 0, outer, a0, a1, false);
  shape.lineTo(Math.cos(a1) * inner, Math.sin(a1) * inner);
  shape.absarc(0, 0, inner, a1, a0, true);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.15, bevelEnabled: false, curveSegments: 5 });
  geo.rotateX(-Math.PI / 2);
  return fractureGeometry(geo, 0.035, 1337);
}

/** Angular split hardwood block with irregular fracture faces. */
function makeWoodBlockGeometry() {
  const geo = new THREE.BoxGeometry(0.19, 0.14, 0.16, 1, 2, 1);
  return fractureGeometry(geo, 0.055, 4242);
}

/** Sharp elongated wood splinter (tapered, slightly twisted shard). */
function makeWoodSplinterGeometry() {
  const geo = new THREE.OctahedronGeometry(0.1, 0);
  geo.scale(0.32, 2.3, 0.2);
  geo.rotateY(0.35);
  return fractureGeometry(geo, 0.03, 9001);
}

/** Upheaved chessboard tile slab (lacquered square chunk with rough fractured edges). */
function makeBoardTileGeometry() {
  const geo = new THREE.BoxGeometry(0.36, 0.09, 0.36, 2, 1, 2);
  return fractureGeometry(geo, 0.04, 2024);
}

export class VFXSystem {
  constructor(parentGroup) {
    this.parent = parentGroup;
    this.group = new THREE.Group();
    this.parent.add(this.group);

    this.time = 0;

    // Shared textures
    this.scorchTex = makeScorchTexture();
    this.crackTex = makeCrackTexture();
    this.blinkSigilTex = makeSigilTexture('#7df9ff', 'rgba(125,249,255,0.28)');
    this.royalSigilTex = makeSigilTexture('#ffd966', 'rgba(255,210,80,0.25)');
    this.crownTex = makeCrownTexture();
    this.smokeTex = makeSmokeTexture();
    this.glyphTex = makeGlyphAtlasTexture();
    this.skidTex = makeSkidTexture();
    this.crackMaskTex = makeCrackMaskTexture();

    this._initInstancedPools();
    this._initWoodChunkPools();
    this._initMeshPools();
    this._initAbilityPools();
    this._initKitPools();
    this._initLightingPool();
  }

  _initInstancedPools() {
    // 1. Sparks & glowing energy motes (1 draw call)
    this.sparkGeo = new THREE.OctahedronGeometry(0.085, 0);
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.sparkMesh = new THREE.InstancedMesh(this.sparkGeo, this.sparkMat, SPARK_CAP);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.count = 0;
    this.sparkMesh.visible = false;
    this._hasSparks = false;
    this.group.add(this.sparkMesh);

    this.sparks = [];
    for (let i = 0; i < SPARK_CAP; i++) {
      this.sparks.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        gravity: 14,
        drag: 1.0,
        scale: 1,
        life: 0,
        maxLife: 0.35,
        implode: false,
        tx: 0, ty: 0, tz: 0
      });
      _dummy.position.set(0, -100, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, _dummy.matrix);
      this.sparkMesh.setColorAt(i, _tmpColor.setHex(0xffffff));
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;

    // 2. Smoke & dust puffs (1 draw call)
    this.smokeGeo = new THREE.IcosahedronGeometry(0.28, 1);
    this.smokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false
    });
    this.smokeMesh = new THREE.InstancedMesh(this.smokeGeo, this.smokeMat, SMOKE_CAP);
    this.smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.count = 0;
    this.smokeMesh.visible = false;
    this._hasSmoke = false;
    this.group.add(this.smokeMesh);

    this.smokes = [];
    for (let i = 0; i < SMOKE_CAP; i++) {
      this.smokes.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        startScale: 0.4,
        endScale: 1.8,
        life: 0,
        maxLife: 0.8
      });
      _dummy.position.set(0, -100, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.smokeMesh.setMatrixAt(i, _dummy.matrix);
      this.smokeMesh.setColorAt(i, _tmpColor.setHex(0x888888));
    }
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;

    // 3. Tumbling debris / shatter fragments (1 draw call)
    this.debrisGeo = new THREE.BoxGeometry(0.18, 0.14, 0.22);
    this.debrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.45
    });
    this.debrisMesh = new THREE.InstancedMesh(this.debrisGeo, this.debrisMat, DEBRIS_CAP);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.count = 0;
    this.debrisMesh.visible = false;
    this._hasDebris = false;
    this.group.add(this.debrisMesh);

    this.debris = [];
    for (let i = 0; i < DEBRIS_CAP; i++) {
      this.debris.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        scale: 1,
        life: 0,
        maxLife: 1.0
      });
      _dummy.position.set(0, -100, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.debrisMesh.setMatrixAt(i, _dummy.matrix);
      this.debrisMesh.setColorAt(i, _tmpColor.setHex(0xd8c8a8));
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  /**
   * Pre-allocate the wooden crumble chunk pools: 3 sculpted fracture geometries, ONE shared
   * satin-wood material, 3 InstancedMeshes (3 draw calls total). Breaking a piece at runtime
   * only flips pooled slots active — zero geometry/material/mesh allocations, zero stutter.
   */
  _initWoodChunkPools() {
    this.woodMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.52,
      metalness: 0.04
    });
    this.woodGeos = [makeWoodWedgeGeometry(), makeWoodBlockGeometry(), makeWoodSplinterGeometry(), makeBoardTileGeometry()];
    const caps = [WOOD_WEDGE_CAP, WOOD_BLOCK_CAP, WOOD_SPLINTER_CAP, TILE_CHUNK_CAP];
    // Approximate resting half-thickness of each shape at scale 1
    const halfHeights = [0.075, 0.07, 0.05, 0.045];

    this.woodPools = [];
    for (let k = 0; k < this.woodGeos.length; k++) {
      const mesh = new THREE.InstancedMesh(this.woodGeos[k], this.woodMat, caps[k]);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.count = 0;
      mesh.visible = false;
      this.group.add(mesh);
      const chunks = [];
      for (let i = 0; i < caps[k]; i++) {
        chunks.push({
          active: false,
          x: 0, y: -50, z: 0,
          vx: 0, vy: 0, vz: 0,
          rx: 0, ry: 0, rz: 0,
          vrx: 0, vry: 0, vrz: 0,
          sx: 1, sy: 1, sz: 1,
          halfH: halfHeights[k],
          floorY: 0,
          resting: false,
          life: 0,
          maxLife: 2.0
        });
        _dummy.position.set(0, -100, 0);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        mesh.setMatrixAt(i, _dummy.matrix);
        mesh.setColorAt(i, _tmpColor.setHex(0xd9ba86));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.woodPools.push({ mesh, chunks, cap: caps[k], cursor: 0, colorDirty: false, hasActive: false });
    }
  }

  /** Claim a pooled chunk slot (free slot first, else recycle the next-oldest via the ring cursor). */
  _claimWoodChunk(pool) {
    const { chunks, cap } = pool;
    for (let n = 0; n < cap; n++) {
      const idx = (pool.cursor + n) % cap;
      if (!chunks[idx].active) {
        pool.cursor = (idx + 1) % cap;
        return idx;
      }
    }
    const idx = pool.cursor;
    pool.cursor = (idx + 1) % cap;
    return idx;
  }

  /**
   * Activate one tumbling wood chunk. `kind`: 0 = pedestal wedge, 1 = split block, 2 = splinter.
   */
  _emitWoodChunk(kind, x, y, z, vx, vy, vz, scale, spin, life, colorHex, shade) {
    const pool = this.woodPools[kind];
    const idx = this._claimWoodChunk(pool);
    const c = pool.chunks[idx];
    c.active = true;
    c.resting = false;
    c.x = x;
    c.y = y;
    c.z = z;
    c.vx = vx;
    c.vy = vy;
    c.vz = vz;
    c.rx = Math.random() * Math.PI * 2;
    c.ry = Math.random() * Math.PI * 2;
    c.rz = Math.random() * Math.PI * 2;
    c.vrx = (Math.random() - 0.5) * 2 * spin;
    c.vry = (Math.random() - 0.5) * 2 * spin;
    c.vrz = (Math.random() - 0.5) * 2 * spin;
    c.sx = scale * (0.82 + Math.random() * 0.36);
    c.sy = scale * (0.82 + Math.random() * 0.36);
    c.sz = scale * (0.82 + Math.random() * 0.36);
    c.floorY = getSupportHeightAt(x, z, y, 0.05, 0.0);
    c.maxLife = life;
    c.life = life;
    _tmpColor.setHex(colorHex);
    if (shade !== 0) _tmpColor.offsetHSL(0, 0, shade);
    pool.mesh.setColorAt(idx, _tmpColor);
    pool.colorDirty = true;
    pool.hasActive = true;
  }

  _flushWoodColors() {
    for (let k = 0; k < this.woodPools.length; k++) {
      const pool = this.woodPools[k];
      if (pool.colorDirty && pool.mesh.instanceColor) {
        pool.mesh.instanceColor.needsUpdate = true;
      }
      pool.colorDirty = false;
    }
  }

  _initMeshPools() {
    // Shockwave rings (additive emissive for bloom)
    this.ringGeo = new THREE.RingGeometry(0.62, 1.0, 32);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.rings = [];
    for (let i = 0; i < RING_CAP; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff8c42,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.ringGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.rings.push({
        active: false,
        mesh,
        mat,
        life: 0,
        maxLife: 0.36,
        maxRadius: 2.5
      });
    }

    // Fireballs (custom noise shader)
    this.fireballGeo = new THREE.SphereGeometry(1.0, 18, 14);
    this.fireballs = [];
    for (let i = 0; i < FIREBALL_CAP; i++) {
      const mat = createFireballMaterial();
      const mesh = new THREE.Mesh(this.fireballGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.fireballs.push({
        active: false,
        mesh,
        mat,
        life: 0,
        maxLife: 0.45,
        maxRadius: 2.2
      });
    }

    // Ground & cover decals (scorch, crack, blink sigil)
    this.decalGeo = new THREE.PlaneGeometry(1, 1);
    this.decals = [];
    for (let i = 0; i < DECAL_CAP; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.scorchTex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        side: THREE.DoubleSide
      });
      const mesh = new THREE.Mesh(this.decalGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.decals.push({
        active: false,
        mesh,
        mat,
        life: 0,
        maxLife: 3.0,
        baseOpacity: 0.85,
        spinSpeed: 0
      });
    }

    // Valorant/CS2-style faint hitscan bullet tracers (fast dart + faint wispy lingering trail)
    this.bulletDartGeo = new THREE.CylinderGeometry(0.006, 0.016, 1.0, 6);
    this.bulletDartGeo.rotateX(Math.PI / 2);
    this.bulletVaporGeo = new THREE.CylinderGeometry(0.009, 0.009, 1.0, 5);
    this.bulletVaporGeo.rotateX(Math.PI / 2);

    this.bulletTracers = [];
    for (let i = 0; i < BULLET_TRACER_CAP; i++) {
      const dartMat = new THREE.MeshBasicMaterial({
        color: 0xfff1c4,
        transparent: true,
        opacity: 0.65,
        depthWrite: false
      });
      const dart = new THREE.Mesh(this.bulletDartGeo, dartMat);
      dart.visible = false;
      this.group.add(dart);

      const vaporMat = new THREE.MeshBasicMaterial({
        color: 0xebe6dc,
        transparent: true,
        opacity: 0.2,
        depthWrite: false
      });
      const vapor = new THREE.Mesh(this.bulletVaporGeo, vaporMat);
      vapor.visible = false;
      this.group.add(vapor);

      this.bulletTracers.push({
        active: false,
        dart,
        dartMat,
        vapor,
        vaporMat,
        start: new THREE.Vector3(),
        end: new THREE.Vector3(),
        dir: new THREE.Vector3(),
        totalLen: 1,
        dartLen: 1.8,
        dartOpacity: 0.62,
        vaporOpacity: 0.2,
        thickness: 1.0,
        elapsed: 0,
        dartDuration: 0.055,
        vaporDuration: 0.18
      });
    }
  }

  /**
   * Pre-allocate every ability VFX pool (shader rings, ribbons, lightning strips, arc previews,
   * pooled piece shells, crown bursts, billboard particle pools, hex shards, crack decals).
   * After this, no spawner or update path creates Three.js objects.
   */
  _initAbilityPools() {
    // --- Shader ring FX (2x2 plane, mode-switched shader) ---
    this.ringFxGeo = new THREE.PlaneGeometry(2, 2);
    this.ringFx = [];
    for (let i = 0; i < RING_FX_CAP; i++) {
      const mat = createRingFxMaterial();
      const mesh = new THREE.Mesh(this.ringFxGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.ringFx.push({
        active: false, mesh, mat, mode: 0, life: 0, maxLife: 1,
        r0: 1, r1: 1, y0: 0, y1: 0, descend: 0, locked: false, lockBurst: false,
        x: 0, z: 0, colorHex: 0xffffff, color2Hex: 0xffffff, fadeIn: 0
      });
    }

    // --- Smooth ribbon trails (view-facing triangle strips, tapered tail, HDR core) ---
    this.ribbons = [];
    for (let i = 0; i < RIBBON_CAP; i++) {
      const geo = makeStripGeometry(RIBBON_POINTS);
      const mat = createStripMaterial(STRIP_MODE.RIBBON);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.ribbons.push({
        active: false, emitting: false, gen: 0, mesh, geo, mat,
        pts: new Float32Array(RIBBON_POINTS * 3),
        births: new Float32Array(RIBBON_POINTS),
        ages: new Float32Array(RIBBON_POINTS),
        count: 0, life: 0.5, minSpacing: 0.06
      });
    }
    this._legacyRibbon = -1;

    // --- Branching lightning tethers: jagged main bolt + forks + straight HDR core beam ---
    this.bolts = [];
    for (let i = 0; i < BOLT_CAP; i++) {
      const mainMat = createStripMaterial(STRIP_MODE.BOLT);
      const forkMat = createStripMaterial(STRIP_MODE.BOLT);
      const beamMat = createStripMaterial(STRIP_MODE.BOLT);
      const mkStrip = (points, mat) => {
        const geo = makeStripGeometry(points);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = 3;
        this.group.add(mesh);
        return { geo, mesh, pts: new Float32Array(points * 3), count: points, root: 0, len: 1 };
      };
      const forks = [];
      for (let k = 0; k < BOLT_FORKS; k++) forks.push(mkStrip(BOLT_FORK_POINTS, forkMat));
      this.bolts.push({
        active: false,
        main: mkStrip(BOLT_MAIN_POINTS, mainMat),
        beam: mkStrip(2, beamMat),
        forks,
        mainMat, forkMat, beamMat,
        start: new THREE.Vector3(),
        end: new THREE.Vector3(),
        life: 0, maxLife: 0.5, jitterTimer: 0, wScale: 1
      });
    }

    // --- Predicted grenade-arc preview strips ---
    this.arcPreviews = [];
    for (let i = 0; i < ARC_PREVIEW_CAP; i++) {
      const geo = makeStripGeometry(ARC_POINTS);
      const mat = createStripMaterial(STRIP_MODE.ARC);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.arcPreviews.push({ active: false, mesh, geo, mat, pts: new Float32Array(ARC_POINTS * 3), life: 0, maxLife: 0.3 });
    }

    // --- Pooled piece shells (cached shared piece geometry; per-slot dissolve/smear shader) ---
    this.pieceGeoCache = {};
    this.pieceHeights = {};
    for (const t of PIECE_TYPES) {
      const src = createPieceMesh(t, 'w');
      const geos = [];
      // children[0] is the felt pad: skip it, keep body / accent / eye / slot (shared cached geometry)
      for (let c = 1; c < src.children.length && geos.length < GHOST_PARTS; c++) {
        if (src.children[c].isMesh) geos.push(src.children[c].geometry);
      }
      this.pieceGeoCache[t] = geos;
      const body = geos[0];
      if (body && !body.boundingBox) body.computeBoundingBox();
      this.pieceHeights[t] = body && body.boundingBox ? body.boundingBox.max.y : 2.0;
    }
    this.ghostShells = [];
    for (let i = 0; i < GHOST_CAP; i++) {
      const mat = createDissolveMaterial();
      const group = new THREE.Group();
      const parts = [];
      for (let k = 0; k < GHOST_PARTS; k++) {
        const m = new THREE.Mesh(this.pieceGeoCache.p[0], mat);
        m.visible = false;
        m.frustumCulled = false;
        group.add(m);
        parts.push(m);
      }
      group.visible = false;
      group.renderOrder = 3;
      this.group.add(group);
      this.ghostShells.push({
        active: false, group, parts, mat, mode: 0, life: 0, maxLife: 0.4,
        baseOpacity: 1, stretch0: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0
      });
    }

    // --- Crown-of-light bursts (view-space billboard shader) ---
    this.crownGeo = new THREE.PlaneGeometry(1, 1);
    this.crownFlashes = [];
    for (let i = 0; i < CROWN_FLASH_CAP; i++) {
      const mat = createCrownBurstMaterial(this.crownTex);
      const mesh = new THREE.Mesh(this.crownGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      this.group.add(mesh);
      this.crownFlashes.push({ active: false, mesh, mat, life: 0, maxLife: 1, y0: 0, size: 2.4 });
    }

    // --- Instanced billboard particle pools ---
    this.smokeBB = new BillboardPool(SMOKE_BB_CAP, createSmokeBillboardMaterial(this.smokeTex));
    this.shimmerBB = new BillboardPool(SHIMMER_CAP, createShimmerBillboardMaterial());
    this.glyphBB = new BillboardPool(GLYPH_CAP, createGlyphBillboardMaterial(this.glyphTex));
    this.group.add(this.smokeBB.mesh, this.shimmerBB.mesh, this.glyphBB.mesh);

    // --- Instanced hex shards (HDR glowing rims) ---
    this.hexShardGeo = makeHexShardGeometry();
    this.hexShardMat = createHexShardMaterial();
    this.hexShardMesh = new THREE.InstancedMesh(this.hexShardGeo, this.hexShardMat, HEX_SHARD_CAP);
    this.hexShardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.hexShardMesh.frustumCulled = false;
    this.hexShardMesh.count = 0;
    this.hexShardMesh.visible = false;
    this._hasHexShards = false;
    this.group.add(this.hexShardMesh);
    this.hexShards = [];
    for (let i = 0; i < HEX_SHARD_CAP; i++) {
      this.hexShards.push({
        active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0, vrx: 0, vry: 0, vrz: 0,
        scale: 1, life: 0, maxLife: 1, floorY: 0, gravity: 9
      });
      _dummy.position.set(0, -100, 0);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.hexShardMesh.setMatrixAt(i, _dummy.matrix);
      this.hexShardMesh.setColorAt(i, _tmpColor.setHex(0xffd060));
    }
    this.hexShardMesh.instanceMatrix.needsUpdate = true;
    if (this.hexShardMesh.instanceColor) this.hexShardMesh.instanceColor.needsUpdate = true;
    this._hexCursor = 0;

    // --- Cooling ember crack decals ---
    this.crackDecals = [];
    for (let i = 0; i < CRACK_DECAL_CAP; i++) {
      const mat = createCrackDecalMaterial(this.crackMaskTex);
      const mesh = new THREE.Mesh(this.decalGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 1;
      this.group.add(mesh);
      this.crackDecals.push({ active: false, mesh, mat, life: 0, maxLife: 5, coolTime: 1.6 });
    }
  }

  _initLightingPool() {
    // Keep all pooled PointLights permanently visible (parked with intensity 0 when idle) so
    // Three.js's NUM_POINT_LIGHTS shader define stays constant and never recompiles every PBR
    // material in the scene mid-firefight!
    this.lights = [];
    for (let i = 0; i < LIGHT_CAP; i++) {
      const light = new THREE.PointLight(0xff8c42, 0, 12, 1.7);
      light.position.set(0, -999, 0);
      light.visible = true;
      this.group.add(light);
      this.lights.push({
        active: false,
        light,
        peakIntensity: 10,
        life: 0,
        maxLife: 0.35
      });
    }
  }

  // -------------------------------------------------------------------------
  // Spawners
  // -------------------------------------------------------------------------
  spawnFlashLight(x, y, z, colorHex, peakIntensity = 12, distance = 12, duration = 0.3) {
    // Reuse inactive or oldest light
    let slot = firstInactive(this.lights);
    if (!slot) {
      slot = lowestLife(this.lights);
    }
    slot.active = true;
    slot.light.position.set(x, y, z);
    slot.light.color.setHex(colorHex);
    slot.light.distance = distance;
    slot.light.intensity = peakIntensity;
    slot.peakIntensity = peakIntensity;
    slot.maxLife = duration;
    slot.life = duration;
  }

  spawnSparks(x, y, z, colorHex, count = 10, speed = 6.0, { gravity = 14, scale = 1.0, life = 0.32 } = {}) {
    let spawned = 0;
    // Boost RGB above 1.0 subtly via color multiply for crisp HDR bloom
    _tmpColor.setHex(colorHex).multiplyScalar(1.45);
    for (let i = 0; i < SPARK_CAP && spawned < count; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.implode = false;
      s.x = x;
      s.y = y;
      s.z = z;
      const theta = Math.random() * Math.PI * 2;
      const elev = (Math.random() - 0.15) * Math.PI * 0.7;
      const spd = speed * (0.4 + Math.random() * 0.8);
      s.vx = Math.cos(theta) * Math.cos(elev) * spd;
      s.vy = Math.abs(Math.sin(elev)) * spd + 1.4;
      s.vz = Math.sin(theta) * Math.cos(elev) * spd;
      s.gravity = gravity;
      s.drag = 0.96;
      s.scale = scale * (0.7 + Math.random() * 0.7);
      s.maxLife = life * (0.7 + Math.random() * 0.6);
      s.life = s.maxLife;
      this.sparkMesh.setColorAt(i, _tmpColor);
      spawned++;
    }
    if (spawned > 0) {
      this._hasSparks = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  /** Sparks sprayed into a cone around (dirX, dirY, dirZ) (normalized internally). */
  spawnDirectionalSparks(x, y, z, colorHex, count, speed, dirX, dirY, dirZ, cone = 0.6, {
    gravity = 10, scale = 1.0, life = 0.3, boost = 1.6
  } = {}) {
    const dl = Math.hypot(dirX, dirY, dirZ) || 1;
    const nx = dirX / dl;
    const ny = dirY / dl;
    const nz = dirZ / dl;
    let spawned = 0;
    _tmpColor.setHex(colorHex).multiplyScalar(boost);
    for (let i = 0; i < SPARK_CAP && spawned < count; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.implode = false;
      s.x = x;
      s.y = y;
      s.z = z;
      const spd = speed * (0.5 + Math.random() * 0.7);
      let vx = nx + (Math.random() - 0.5) * 2 * cone;
      let vy = ny + (Math.random() - 0.5) * 2 * cone * 0.6;
      let vz = nz + (Math.random() - 0.5) * 2 * cone;
      const vl = Math.hypot(vx, vy, vz) || 1;
      s.vx = (vx / vl) * spd;
      s.vy = (vy / vl) * spd + 0.6;
      s.vz = (vz / vl) * spd;
      s.gravity = gravity;
      s.drag = 0.95;
      s.scale = scale * (0.6 + Math.random() * 0.7);
      s.maxLife = life * (0.7 + Math.random() * 0.6);
      s.life = s.maxLife;
      this.sparkMesh.setColorAt(i, _tmpColor);
      spawned++;
    }
    if (spawned > 0) {
      this._hasSparks = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  // -------------------------------------------------------------------------
  // PAWN – Dash
  // -------------------------------------------------------------------------
  /**
   * Dash anticipation burst: oriented vertical sonic "pop" ring perpendicular to the dash velocity,
   * directional spark spray + ground kick-up dust, short team-tinted flash light.
   */
  spawnDashBurst(x, y, z, dirX, dirZ, color, height = 1.5) {
    const team = getTeamColors(color);
    const dl = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / dl;
    const nz = dirZ / dl;
    const cy = y + height * 0.48;
    _tmpVec2.set(nx, 0, nz);
    this.spawnRingFx(RING_MODE.SONIC, x + nx * 0.35, cy, z + nz * 0.35, 1.25, 0.3, team.primary, team.accent, { normal: _tmpVec2 });
    this.spawnRingFx(RING_MODE.SONIC, x + nx * 0.9, cy, z + nz * 0.9, 0.85, 0.22, team.primary, 0xffffff, { normal: _tmpVec2 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.06, z, 1.4, 0.32, 0xd9cbb0, team.accent, { thickness: 0.7 });
    // Sparks kick out behind the dash, with a few pushed forward along it
    this.spawnDirectionalSparks(x, y + 0.35, z, team.primary, 14, 6.5, -nx, 0.25, -nz, 0.55, { gravity: 12, scale: 0.9, life: 0.32 });
    this.spawnDirectionalSparks(x + nx * 0.4, cy, z + nz * 0.4, team.accent, 6, 9, nx, 0.05, nz, 0.25, { gravity: 4, scale: 0.6, life: 0.2 });
    // Ground kick-up dust
    this.spawnRollingSmoke(x - nx * 0.3, y + 0.25, z - nz * 0.3, 5, {
      colorHex: 0xcbbd9f, radius: 0.35, size0: 0.35, size1: 1.3, life: 0.75, alpha: 0.5,
      rise: 0.6, spread: 1.6, swirl: 0.2, heightJitter: 0.2, fadeOut: 0.6
    });
    this.spawnFlashLight(x, cy, z, team.primary, 6, 6.5, 0.18);
  }

  /** Per-tick dash wake: stretched smear ghost + skid mark + low dust puffs along the path. */
  spawnDashWake(type, color, x, y, z, yaw, dirX, dirZ, withSkid = true) {
    this.spawnDashGhost(type, color, x, y, z, yaw, dirX, dirZ, 0.75);
    if (withSkid) {
      const dl = Math.hypot(dirX, dirZ) || 1;
      this.spawnSkidMark(x - (dirX / dl) * 0.55, y + 0.026, z - (dirZ / dl) * 0.55, dirX, dirZ, 1.35, 0.55, 2.4);
    }
    this.spawnRollingSmoke(x, y + 0.18, z, 2, {
      colorHex: 0xcbbd9f, radius: 0.25, size0: 0.25, size1: 0.95, life: 0.65, alpha: 0.42,
      rise: 0.35, spread: 0.6, swirl: 0.3, heightJitter: 0.1, fadeOut: 0.6
    });
  }

  /** Dash follow-through: settling dust cloud where the dash ends. */
  spawnDashSettle(x, y, z, dirX, dirZ) {
    const dl = Math.hypot(dirX, dirZ) || 1;
    this.spawnRollingSmoke(x + (dirX / dl) * 0.25, y + 0.2, z + (dirZ / dl) * 0.25, 4, {
      colorHex: 0xcbbd9f, radius: 0.4, size0: 0.3, size1: 1.2, life: 0.9, alpha: 0.4,
      rise: 0.25, spread: 1.0, swirl: 0.25, heightJitter: 0.15, fadeOut: 0.65
    });
  }

  // -------------------------------------------------------------------------
  // KNIGHT – Leap Slam
  // -------------------------------------------------------------------------
  /** 0.10s crouch anticipation: tightening amber charge ring at the base + converging charge sparks. */
  spawnLeapCharge(x, y, z, color, duration = 0.12) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.TELEGRAPH, x, y + 0.05, z, 1.15, duration, 0xffa64d, team.primary);
    this.spawnImplosion(x, y + 0.45, z, 0xffb347, 12, 1.25);
    this.spawnGlyphMotes(x, y + 0.1, z, 10, 0xffb347, {
      mode: 'converge', radius: 0.9, height: 0.9, life: duration + 0.04, size: 0.22, intensity: 1.8, glyph: 15,
      accentHex: team.primary
    });
  }

  /** Landing-zone telegraph: crisp slam-radius ring whose inner ring tightens until impact. */
  spawnLeapTelegraph(x, y, z, radius, duration, color) {
    const team = getTeamColors(color);
    return this.spawnRingFx(RING_MODE.TELEGRAPH, x, y + 0.05, z, radius, duration, 0xffa64d, team.primary);
  }

  /** Takeoff: launch shockwave, dust burst and a small scorched crack where the Knight kicked off. */
  spawnLeapTakeoff(x, y, z, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.07, z, 2.0, 0.34, 0xffa64d, team.accent, { thickness: 0.9 });
    this.spawnRollingSmoke(x, y + 0.2, z, 7, {
      colorHex: 0xc2b299, radius: 0.5, size0: 0.4, size1: 1.5, life: 0.8, alpha: 0.5,
      rise: 0.5, spread: 3.0, swirl: 0.3, heightJitter: 0.15, fadeOut: 0.6
    });
    this.spawnCrackDecal(x, y + 0.028, z, 1.7, 3.5, 0.6);
  }

  /** Begin the leap ribbon trail: amber HDR core with team-accent edges. Returns a ribbon handle. */
  beginLeapRibbon(color) {
    const team = getTeamColors(color);
    return this.beginRibbon(0xffc66d, team.primary, 0.62, 0.42);
  }

  /**
   * Landing slam: cooling radial ember cracks, upheaved board tiles, stone debris, expanding dust
   * ring, twin HDR shockwaves, rising ember motes, sparks and a flash light.
   */
  spawnLeapSlam(x, y, z, radius, color) {
    const team = getTeamColors(color);
    this.spawnCrackDecal(x, y + 0.03, z, radius * 1.3, 6.0, 1.8);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.08, z, radius + 0.5, 0.45, 0xffa64d, 0xfff1c8, { thickness: 1.25 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.12, z, radius * 0.85, 0.3, team.primary, team.accent, { thickness: 0.8 });
    if (y > -0.4) this.spawnTileChunks(x, y, z, radius * 0.55, 14, 1.0);
    this.spawnDebris(x, y + 0.25, z, 0xb8a890, 10, 6.4, { scale: 0.7, life: 0.85, accentHex: 0x8a7a64 });
    // Expanding low dust ring
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const p = this.smokeBB.spawn();
      p.x = x + Math.cos(a) * 0.5;
      p.y = y + 0.22 + Math.random() * 0.15;
      p.z = z + Math.sin(a) * 0.5;
      p.cx = x;
      p.cz = z;
      p.vx = Math.cos(a) * (5.5 + Math.random() * 1.5);
      p.vz = Math.sin(a) * (5.5 + Math.random() * 1.5);
      p.vy = 0.35 + Math.random() * 0.3;
      p.drag = 3.2;
      p.gravity = -0.15;
      p.size0 = 0.5;
      p.size1 = 1.9 + Math.random() * 0.5;
      p.alpha = 0.55;
      p.fadeIn = 0.05;
      p.fadeOut = 0.55;
      p.rot = Math.random() * 6.28;
      p.vrot = (Math.random() - 0.5) * 0.8;
      p.r = 0.76; p.g = 0.7; p.b = 0.6;
      p.maxLife = 1.1 + Math.random() * 0.4;
      p.life = p.maxLife;
    }
    this.spawnGlyphMotes(x, y + 0.1, z, 14, 0xff9a3c, {
      mode: 'rise', radius: radius * 0.6, height: 0.3, life: 1.4, size: 0.14, intensity: 1.35, glyph: 15, speed: 1.4,
      accentHex: 0xffd27a
    });
    this.spawnSparks(x, y + 0.3, z, 0xffa64d, 18, 7.5, { gravity: 16, scale: 0.9, life: 0.42 });
    this.spawnFlashLight(x, y + 0.8, z, 0xffa64d, 14, 11, 0.3);
  }

  // -------------------------------------------------------------------------
  // BISHOP – Blink
  // -------------------------------------------------------------------------
  /**
   * Fold-space origin: body dissolves (pooled silhouette shell) into upward/inward swirling arcane
   * glyphs (cyan + team accent), a collapsing implosion ring, converging sparks, and a lingering
   * spinning rune circle on the ground.
   */
  spawnBlinkOrigin(x, y, z, type, yaw, color) {
    const team = getTeamColors(color);
    this.spawnPieceShell(SHELL_MODE.DISSOLVE, type, x, y, z, yaw, 0x7df9ff, team.accent, 0.42, { opacity: 1 });
    this.spawnGlyphMotes(x, y + 0.15, z, 22, 0x7df9ff, {
      mode: 'swirlUp', radius: 0.75, height: this.pieceHeights[type] || 2.0, life: 0.85, size: 0.27,
      intensity: 1.7, speed: 2.2, accentHex: team.primary
    });
    this.spawnRingFx(RING_MODE.IMPLODE, x, y + 0.95, z, 1.7, 0.2, 0x7df9ff, 0xffffff, { normal: _up });
    this.spawnImplosion(x, y + 0.95, z, 0x7df9ff, 16, 1.6);
    this.spawnRingFx(RING_MODE.LOCK_RING, x, y + 0.04, z, 1.15, 1.6, 0x7df9ff, team.primary, { seed: 0.2 });
    this.spawnDecal(x, y + 0.03, z, 'blink', 2.2, 2.2, { spinSpeed: 1.4 });
  }

  /**
   * Arrival: top-to-bottom scanline re-materialization on a pooled Bishop silhouette shell with a
   * bright horizontal scan ring sweeping down the body, outward burst, counter-rotating rune circle.
   */
  spawnBlinkArrival(x, y, z, type, yaw, color) {
    const team = getTeamColors(color);
    const h = this.pieceHeights[type] || 2.0;
    this.spawnPieceShell(SHELL_MODE.MATERIALIZE, type, x, y, z, yaw, 0x7df9ff, 0xe8ffff, 0.34, { opacity: 1 });
    this.spawnRingFx(RING_MODE.LOCK_RING, x, y + h + 0.1, z, 0.85, 0.36, 0xbdfcff, 0xffffff, {
      y1: y + 0.05, descend: 0.26, radius0: 0.7, seed: 0.9
    });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.08, z, 2.3, 0.36, 0x7df9ff, team.accent);
    this.spawnRingFx(RING_MODE.LOCK_RING, x, y + 0.05, z, 1.25, 1.6, 0x7df9ff, team.primary, { seed: 0.8 });
    this.spawnSparks(x, y + h * 0.45, z, 0x7df9ff, 18, 7.2, { gravity: 9, scale: 0.85, life: 0.36 });
    this.spawnGlyphMotes(x, y + 0.2, z, 12, 0x9efaff, {
      mode: 'burst', radius: 0.4, height: h * 0.8, life: 0.7, size: 0.22, intensity: 1.6, speed: 3.2,
      accentHex: team.primary
    });
    this.spawnDecal(x, y + 0.03, z, 'blink', 2.4, 2.2, { spinSpeed: -1.4 });
  }

  // -------------------------------------------------------------------------
  // ROOK – Fortify
  // -------------------------------------------------------------------------
  /**
   * Fortify cast: ground shockwave + anchor line sparks erupting along the wall footprint, low
   * masonry dust, rising team motes and a short team-accent flash light (1 light).
   */
  spawnFortifyCast(x, baseY, z, yaw, color, width = 2.7, height = 1.68) {
    const team = getTeamColors(color);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, baseY + 0.08, z, 2.4, 0.38, team.primary, team.accent, { thickness: 1.1 });
    for (let i = 0; i < 5; i++) {
      const lx = (i / 4 - 0.5) * width;
      this.spawnDirectionalSparks(x + cosY * lx, baseY + 0.06, z - sinY * lx, team.accent, 4, 6.5, 0, 1, 0, 0.45, {
        gravity: 12, scale: 0.8, life: 0.34
      });
    }
    // Masonry dust squeezed out of the floor (below bloom)
    for (let i = 0; i < 10; i++) {
      const lx = (Math.random() - 0.5) * width;
      const side = Math.random() < 0.5 ? -1 : 1;
      const p = this.smokeBB.spawn();
      p.x = x + cosY * lx;
      p.y = baseY + 0.15;
      p.z = z - sinY * lx;
      p.cx = x;
      p.cz = z;
      p.vx = sinY * side * (1.6 + Math.random() * 1.2);
      p.vz = cosY * side * (1.6 + Math.random() * 1.2);
      p.vy = 0.3 + Math.random() * 0.4;
      p.drag = 2.8;
      p.gravity = -0.1;
      p.size0 = 0.35;
      p.size1 = 1.2 + Math.random() * 0.4;
      p.alpha = 0.45;
      p.fadeIn = 0.05;
      p.fadeOut = 0.5;
      p.rot = Math.random() * 6.28;
      p.vrot = (Math.random() - 0.5) * 0.8;
      p.r = 0.7; p.g = 0.68; p.b = 0.66;
      p.maxLife = 0.8 + Math.random() * 0.3;
      p.life = p.maxLife;
    }
    this.spawnGlyphMotes(x, baseY + 0.1, z, 10, team.primary, {
      mode: 'rise', radius: width * 0.45, height: height * 0.6, life: 1.0, size: 0.16, intensity: 1.4,
      glyph: 15, speed: 1.6, accentHex: team.accent
    });
    this.spawnFlashLight(x, baseY + height * 0.6, z, team.accent, 9, 8, 0.28);
  }

  /** Bullet/projectile impact on a Fortify wall: team sparks bouncing back toward the shooter. */
  spawnWallHit(x, y, z, backX, backZ, color, heavy = false) {
    const team = getTeamColors(color);
    this.spawnDirectionalSparks(x, y, z, team.accent, heavy ? 12 : 7, heavy ? 6.5 : 5.2, backX, 0.25, backZ, 0.75, {
      gravity: 12, scale: 0.8, life: 0.28
    });
    if (heavy) this.spawnHexShards(x, y, z, 3, team.primary, { width: 0.4, height: 0.4, yaw: 0, sphere: true, radius: 0.1, speed: 3.5, up: 1.4, life: 0.6, scale: 0.6, accentHex: team.accent });
  }

  /**
   * Fortify shatter: the hex panel explodes into tumbling hex glass shards (more when cracked),
   * masonry rubble, team sparks, a ground shockwave and a short flash light (1 light).
   * `dramatic` (0..1) scales the burst (crack level at the moment of expiry).
   */
  spawnWallShatter(x, baseY, z, yaw, color, width = 2.7, height = 1.68, dramatic = 0) {
    const team = getTeamColors(color);
    const cy = baseY + height * 0.5;
    this.spawnHexShards(x, cy, z, 26 + Math.round(dramatic * 14), team.primary, {
      width, height, yaw, speed: 3.6 + dramatic * 2.2, up: 2.0, life: 1.15, scale: 1.0, gravity: 10,
      accentHex: team.accent, floorY: baseY
    });
    this.spawnDebris(x, baseY + 0.3, z, 0x8c8680, 10, 4.8, { scale: 0.75, life: 0.9, accentHex: 0x5e5853 });
    this.spawnSparks(x, cy, z, team.accent, 14 + Math.round(dramatic * 8), 6.0, { gravity: 12, scale: 0.9, life: 0.38 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, baseY + 0.08, z, 2.6, 0.36, team.primary, team.accent, { thickness: 1.0 });
    this.spawnFlashLight(x, cy, z, team.accent, 8 + dramatic * 6, 9, 0.24);
  }

  // -------------------------------------------------------------------------
  // QUEEN – Grenade Barrage
  // -------------------------------------------------------------------------
  /** Grenade bounce: small amber spark kick + dust tick (below bloom except the spark heads). */
  spawnGrenadeBounce(x, y, z, impact) {
    const k = Math.min(1, impact / 8);
    this.spawnDirectionalSparks(x, y, z, 0xffb050, 3 + Math.round(k * 5), 2.5 + k * 3, 0, 1, 0, 0.9, {
      gravity: 14, scale: 0.55, life: 0.2
    });
    const p = this.smokeBB.spawn();
    p.x = x; p.y = y; p.z = z;
    p.cx = x; p.cz = z;
    p.vx = 0; p.vz = 0; p.vy = 0.4;
    p.drag = 2.0;
    p.gravity = 0;
    p.size0 = 0.2;
    p.size1 = 0.7 + k * 0.4;
    p.alpha = 0.35;
    p.fadeIn = 0.04;
    p.fadeOut = 0.6;
    p.rot = Math.random() * 6.28;
    p.vrot = 0.4;
    p.r = 0.62; p.g = 0.58; p.b = 0.54;
    p.maxLife = 0.6;
    p.life = 0.6;
  }

  /**
   * Grenade detonation on top of the shared explosion: a second, hotter inner fireball layer,
   * stone/wood debris, heat-shimmer column, ember motes and ~2.8s of dense rolling smoke at
   * chest/eye height that partly blocks sight lines (visual only). Light: the 1 flash light from
   * spawnExplosion (3 staggered grenades never exceed LIGHT_CAP = 4).
   */
  spawnGrenadeBlast(x, y, z, radius, groundY) {
    this.spawnExplosion(x, y, z, radius, 0xff8c42, groundY);
    const baseGround = groundY !== null ? groundY : 0;
    const cy = Math.max(baseGround + 0.35, y);
    // Inner white-hot core layer (fast, small, HDR)
    let fb = firstInactive(this.fireballs);
    if (fb) {
      fb.active = true;
      fb.mesh.visible = true;
      fb.mesh.position.set(x, cy + 0.15, z);
      fb.mesh.scale.setScalar(0.15);
      fb.maxRadius = radius * 0.5;
      fb.maxLife = 0.26;
      fb.life = fb.maxLife;
      fb.mat.uniforms.uProgress.value = 0;
      fb.mat.uniforms.uCoreColor.value.setHex(0xffffff);
      fb.mat.uniforms.uMidColor.value.setHex(0xffd27a);
      fb.mat.uniforms.uEdgeColor.value.setHex(0xff5a1a);
    }
    // Secondary low ground shockwave (dust coloured, below bloom)
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, baseGround + 0.1, z, radius * 1.7, 0.5, 0x8a7a68, 0x5c5048, { thickness: 1.4 });
    this.spawnDebris(x, cy, z, 0x6e5a48, 10, 7.5, { scale: 0.6, life: 0.9, accentHex: 0x4a3c30 });
    if (baseGround > -0.4) this.spawnTileChunks(x, baseGround, z, radius * 0.4, 6, 0.8);
    this.spawnHeatShimmer(x, cy + 0.5, z, radius * 1.3, 1.1);
    this.spawnGlyphMotes(x, cy, z, 10, 0xff8a3a, {
      mode: 'burst', radius: 0.3, height: 0.4, life: 1.0, size: 0.1, intensity: 1.3, glyph: 15, speed: 4.5,
      accentHex: 0xffd27a
    });
    // Rolling smoke bank at chest / eye height: tuned to partly block sightlines while staying readable & iGPU-friendly
    this.spawnRollingSmoke(x, baseGround + 1.05, z, 7, {
      colorHex: 0x524b4a, radius: radius * 0.52, size0: 0.76, size1: 2.45, life: 2.55, alpha: 0.62,
      rise: 0.34, spread: 1.85, swirl: 0.42, fadeOut: 0.52, heightJitter: 1.0
    });
    this.spawnRollingSmoke(x, baseGround + 0.38, z, 3, {
      colorHex: 0x3e3a3f, radius: radius * 0.4, size0: 0.55, size1: 1.9, life: 1.95, alpha: 0.52,
      rise: 0.22, spread: 2.2, swirl: 0.25, fadeOut: 0.52, heightJitter: 0.38
    });
  }

  // -------------------------------------------------------------------------
  // KING – Royal Guard
  // -------------------------------------------------------------------------
  /**
   * Royal Guard cast: overhead crown-of-light burst with rays, three golden rune rings descending
   * onto dome latitudes (the lowest one locks with a shockwave + sparks), spiralling golden heal
   * motes and the royal floor sigil. (Lights: none here — the lock-in flash adds 1.)
   * `domeR` / `domeSY` / `domeCY` describe the dome ellipsoid so rings land on its surface.
   */
  spawnRoyalGuardCast(x, y, z, height, color, domeR, domeSY, domeCY) {
    const team = getTeamColors(color);
    this.spawnCrownFlash(x, y + height + 0.75, z, 2.9, 1.1);
    const lats = ROYAL_RING_LATS;
    for (let i = 0; i < lats.length; i++) {
      const yy = y + height * lats[i];
      const t = (yy - domeCY) / (domeR * domeSY);
      const rr = domeR * Math.sqrt(Math.max(0.05, 1 - t * t));
      this.spawnRingFx(RING_MODE.LOCK_RING, x, y + height + 1.1 + i * 0.3, z, rr, 1.25 + i * 0.1, 0xffd060, team.accent, {
        y1: yy, descend: 0.3 + i * 0.06, radius0: rr * 1.7, seed: i * 0.37, lockBurst: i === lats.length - 1
      });
    }
    this.spawnGlyphMotes(x, y + 0.1, z, 24, 0xffd060, {
      mode: 'swirlUp', radius: domeR * 0.9, height: height * 1.1, life: 1.3, size: 0.13, intensity: 1.3,
      glyph: 15, speed: 1.4, accentHex: 0x7dffb0
    });
    this.spawnGlyphMotes(x, y + 0.2, z, 10, 0xffd060, {
      mode: 'swirlUp', radius: domeR, height: height, life: 1.1, size: 0.26, intensity: 1.6, speed: 1.8,
      accentHex: team.accent
    });
    this.spawnDecal(x, y + 0.03, z, 'royal', 2.8, 1.8, { spinSpeed: 1.2 });
  }

  /** Dome lock-in: golden ground shockwave + spark ring + 1 warm flash light. */
  spawnRoyalLock(x, y, z, domeR, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.08, z, domeR * 2.4, 0.42, 0xffd060, team.accent, { thickness: 1.1 });
    this.spawnSparks(x, y + 0.4, z, 0xffe08a, 14, 5.5, { gravity: 6, scale: 0.8, life: 0.4 });
    this.spawnFlashLight(x, y + 1.4, z, 0xffd060, 8, 8.5, 0.28);
  }

  /**
   * Royal dome shatter: golden glass shards bursting off the ellipsoid shell, sparks, shockwave,
   * falling mote dust and 1 flash light. `dramatic` = broken by damage (bigger, faster burst).
   */
  spawnRoyalShatter(x, cy, z, domeR, domeSY, groundY, dramatic) {
    const k = dramatic ? 1 : 0.55;
    this.spawnHexShards(x, cy, z, Math.round(40 * k), 0xffcf4d, {
      sphere: true, radius: domeR, speed: 3 + 3.5 * k, up: 1.6, life: 1.0 + 0.3 * k, scale: 0.75,
      gravity: 9, accentHex: 0xfff3d4, floorY: groundY
    });
    this.spawnSparks(x, cy, z, 0xffe08a, Math.round(22 * k), 6.5 * k + 2, { gravity: 8, scale: 0.9, life: 0.42 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, groundY + 0.08, z, domeR * (1.6 + k), 0.4, 0xffd060, 0xffffff, { thickness: 0.9 + k * 0.4 });
    this.spawnGlyphMotes(x, cy, z, Math.round(14 * k), 0xffd060, {
      mode: 'burst', radius: domeR * 0.8, height: domeR * domeSY, life: 0.9, size: 0.12, intensity: 1.25,
      glyph: 15, speed: 2.4
    });
    this.spawnFlashLight(x, cy, z, 0xffd060, 6 + 8 * k, 9, 0.26);
  }

  spawnImplosion(x, y, z, colorHex = 0x7df9ff, count = 22, radius = 1.65) {
    let spawned = 0;
    _tmpColor.setHex(colorHex).multiplyScalar(1.65);
    for (let i = 0; i < SPARK_CAP && spawned < count; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.implode = true;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const r = radius * (0.65 + Math.random() * 0.55);
      s.x = x + Math.sin(phi) * Math.cos(theta) * r;
      s.y = Math.max(0.1, y + Math.cos(phi) * r * 0.75);
      s.z = z + Math.sin(phi) * Math.sin(theta) * r;
      s.tx = x;
      s.ty = y;
      s.tz = z;
      s.vx = 0;
      s.vy = 0;
      s.vz = 0;
      s.scale = 1.15;
      s.maxLife = 0.24 + Math.random() * 0.14;
      s.life = s.maxLife;
      this.sparkMesh.setColorAt(i, _tmpColor);
      spawned++;
    }
    if (spawned > 0) {
      this._hasSparks = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnRisingHealParticles(x, z, count = 18, baseY = 0) {
    let spawned = 0;
    _tmpColor.setHex(0xffe066).multiplyScalar(1.6);
    for (let i = 0; i < SPARK_CAP && spawned < count; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.implode = false;
      const a = Math.random() * Math.PI * 2;
      const r = 0.25 + Math.random() * 0.85;
      s.x = x + Math.cos(a) * r;
      s.y = baseY + 0.12 + Math.random() * 0.6;
      s.z = z + Math.sin(a) * r;
      s.vx = Math.cos(a) * 0.4;
      s.vy = 1.9 + Math.random() * 1.6;
      s.vz = Math.sin(a) * 0.4;
      s.gravity = -0.8; // gently floats upward
      s.drag = 0.98;
      s.scale = 1.1 + Math.random() * 0.6;
      s.maxLife = 0.75 + Math.random() * 0.45;
      s.life = s.maxLife;
      this.sparkMesh.setColorAt(i, _tmpColor);
      spawned++;
    }
    if (spawned > 0) {
      this._hasSparks = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Blue energy burst when a fighter is flung off a launch pad: twin expanding cyan rings,
   * a rising column of glowing blue sparks, a radial spray, and a brief blue flash light.
   */
  spawnLaunchPadBurst(x, y, z, padRadius = 3.2) {
    this.spawnShockwave(x, z, padRadius * 1.9, 0x2fa8ff, 0.42, y + 0.12);
    this.spawnShockwave(x, z, padRadius * 1.15, 0x7df9ff, 0.28, y + 0.2);
    this.spawnFlashLight(x, y + 2.2, z, 0x3fb8ff, 16, 22, 0.35);
    this.spawnSparks(x, y + 0.3, z, 0x4fc3ff, 16, 7.5, { gravity: 6, scale: 1.1, life: 0.5 });

    let spawned = 0;
    _tmpColor.setHex(0x7df9ff).multiplyScalar(1.7);
    for (let i = 0; i < SPARK_CAP && spawned < 22; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.implode = false;
      const a = Math.random() * Math.PI * 2;
      const r = padRadius * (0.3 + Math.random() * 0.7);
      s.x = x + Math.cos(a) * r;
      s.y = y + 0.15 + Math.random() * 0.4;
      s.z = z + Math.sin(a) * r;
      s.vx = -Math.cos(a) * 0.8;
      s.vy = 10 + Math.random() * 9;
      s.vz = -Math.sin(a) * 0.8;
      s.gravity = 4;
      s.drag = 0.97;
      s.scale = 1.0 + Math.random() * 0.7;
      s.maxLife = 0.55 + Math.random() * 0.35;
      s.life = s.maxLife;
      this.sparkMesh.setColorAt(i, _tmpColor);
      spawned++;
    }
    if (spawned > 0) {
      this._hasSparks = true;
      if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnSmokePuffs(x, y, z, count = 4, {
    colorHex = 0x555864,
    speed = 1.5,
    upSpeed = 1.6,
    startScale = 0.35,
    endScale = 1.45,
    life = 0.85
  } = {}) {
    let spawned = 0;
    _tmpColor.setHex(colorHex);
    for (let i = 0; i < SMOKE_CAP && spawned < count; i++) {
      const m = this.smokes[i];
      if (m.active) continue;
      m.active = true;
      m.x = x + (Math.random() - 0.5) * 0.35;
      m.y = y + (Math.random() - 0.5) * 0.2;
      m.z = z + (Math.random() - 0.5) * 0.35;
      const a = Math.random() * Math.PI * 2;
      const spd = speed * Math.random();
      m.vx = Math.cos(a) * spd;
      m.vy = upSpeed * (0.6 + Math.random() * 0.6);
      m.vz = Math.sin(a) * spd;
      m.startScale = startScale * (0.8 + Math.random() * 0.4);
      m.endScale = endScale * (0.8 + Math.random() * 0.5);
      m.maxLife = life * (0.75 + Math.random() * 0.5);
      m.life = m.maxLife;
      this.smokeMesh.setColorAt(i, _tmpColor);
      spawned++;
    }
    if (spawned > 0) {
      this._hasSmoke = true;
      if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnDebris(x, y, z, colorHex, count = 14, speed = 6.5, { scale = 1.0, life = 0.95, accentHex = null } = {}) {
    let spawned = 0;
    for (let i = 0; i < DEBRIS_CAP && spawned < count; i++) {
      const d = this.debris[i];
      if (d.active) continue;
      d.active = true;
      d.x = x + (Math.random() - 0.5) * 0.5;
      d.y = Math.max(0.12, y + (Math.random() - 0.3) * 0.8);
      d.z = z + (Math.random() - 0.5) * 0.5;
      const a = Math.random() * Math.PI * 2;
      const spd = speed * (0.35 + Math.random() * 0.85);
      d.vx = Math.cos(a) * spd;
      d.vy = 2.8 + Math.random() * 5.2;
      d.vz = Math.sin(a) * spd;
      d.rx = Math.random() * Math.PI;
      d.ry = Math.random() * Math.PI;
      d.rz = Math.random() * Math.PI;
      d.vrx = (Math.random() - 0.5) * 14;
      d.vry = (Math.random() - 0.5) * 14;
      d.vrz = (Math.random() - 0.5) * 14;
      d.scale = scale * (0.55 + Math.random() * 0.85);
      d.maxLife = life * (0.75 + Math.random() * 0.45);
      d.life = d.maxLife;
      const useHex = accentHex && spawned % 3 === 0 ? accentHex : colorHex;
      this.debrisMesh.setColorAt(i, _tmpColor.setHex(useHex));
      spawned++;
    }
    if (spawned > 0) {
      this._hasDebris = true;
      if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnShockwave(x, z, maxRadius, colorHex = 0xff6b35, duration = 0.36, y = 0.08) {
    let slot = firstInactive(this.rings);
    if (!slot) slot = this.rings[0];
    slot.active = true;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.setScalar(0.18);
    slot.mat.color.setHex(colorHex).multiplyScalar(1.5);
    slot.mat.opacity = 0.95;
    slot.maxRadius = maxRadius;
    slot.maxLife = duration;
    slot.life = duration;
  }

  spawnDecal(x, y, z, type = 'scorch', size = 1.6, duration = 4.5, {
    normal = null, spinSpeed = 0, yaw = null, scaleX = null, scaleY = null
  } = {}) {
    let slot = firstInactive(this.decals);
    if (!slot) {
      slot = lowestLife(this.decals);
    }
    slot.active = true;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.set(scaleX !== null ? scaleX : size, scaleY !== null ? scaleY : size, 1);

    if (normal) {
      slot.mesh.lookAt(x + normal.x, y + normal.y, z + normal.z);
    } else {
      slot.mesh.rotation.set(-Math.PI / 2, 0, yaw !== null ? yaw : Math.random() * Math.PI * 2);
    }

    if (type === 'skid') {
      slot.mat.map = this.skidTex;
      slot.mat.blending = THREE.NormalBlending;
      slot.baseOpacity = 0.75;
    } else if (type === 'crack') {
      slot.mat.map = this.crackTex;
      slot.mat.blending = THREE.NormalBlending;
      slot.baseOpacity = 0.9;
    } else if (type === 'blink') {
      slot.mat.map = this.blinkSigilTex;
      slot.mat.blending = THREE.AdditiveBlending;
      slot.baseOpacity = 0.95;
    } else if (type === 'royal') {
      slot.mat.map = this.royalSigilTex;
      slot.mat.blending = THREE.AdditiveBlending;
      slot.baseOpacity = 0.92;
    } else {
      slot.mat.map = this.scorchTex;
      slot.mat.blending = THREE.NormalBlending;
      slot.baseOpacity = 0.82;
    }
    slot.mat.needsUpdate = true;
    slot.mat.opacity = slot.baseOpacity;
    slot.spinSpeed = spinSpeed;
    slot.maxLife = duration;
    slot.life = duration;
  }

  spawnExplosion(x, y, z, radius = 2.2, colorHex = 0xff6b35, groundY = null) {
    const baseGround = groundY !== null ? groundY : (y < -2.0 ? -18.0 : y < -0.35 ? -0.8 : 0.0);
    // 1. Expanding shader fireball
    let fb = firstInactive(this.fireballs);
    if (!fb) fb = this.fireballs[0];
    fb.active = true;
    fb.mesh.visible = true;
    fb.mesh.position.set(x, Math.max(baseGround + 0.35, y), z);
    fb.mesh.scale.setScalar(0.25);
    fb.maxRadius = radius * 0.92;
    fb.maxLife = 0.44;
    fb.life = fb.maxLife;
    fb.mat.uniforms.uProgress.value = 0;

    if (colorHex === 0x4ef6ff || colorHex === 0x7df9ff) {
      // Plasma blast palette
      fb.mat.uniforms.uCoreColor.value.setHex(0xe8ffff);
      fb.mat.uniforms.uMidColor.value.setHex(0x3ce8ff);
      fb.mat.uniforms.uEdgeColor.value.setHex(0x1b4eff);
    } else {
      // Fireball palette
      fb.mat.uniforms.uCoreColor.value.setHex(0xfff6c2);
      fb.mat.uniforms.uMidColor.value.setHex(0xff741f);
      fb.mat.uniforms.uEdgeColor.value.setHex(0xb81d0a);
    }

    // 2. Shockwave ring
    this.spawnShockwave(x, z, radius * 1.15, colorHex, 0.38, baseGround + 0.08);
    // 3. Bright spark shower
    this.spawnSparks(x, Math.max(baseGround + 0.45, y), z, colorHex, 24, 9.5, { scale: 1.25, life: 0.42 });
    // 4. Lingering smoke plume
    this.spawnSmokePuffs(x, Math.max(baseGround + 0.35, y), z, 9, {
      colorHex: colorHex === 0x4ef6ff ? 0x3b6885 : 0x36343a,
      speed: 2.2,
      upSpeed: 2.4,
      startScale: 0.5,
      endScale: 2.1,
      life: 1.25
    });
    // 5. Scorch decal on surface
    this.spawnDecal(x, baseGround + 0.03, z, 'scorch', radius * 1.15, 5.5);
    // 6. Dynamic point-light flash
    this.spawnFlashLight(x, Math.max(baseGround + 0.8, y + 0.5), z, colorHex, 16, radius * 5.5, 0.32);
  }

  // -------------------------------------------------------------------------
  // Pooled piece shells (dash smear ghosts / blink dissolve / scanline materialize)
  // -------------------------------------------------------------------------
  _claimShell() {
    let slot = firstInactive(this.ghostShells);
    if (!slot) slot = lowestLife(this.ghostShells);
    return slot;
  }

  /**
   * Activate a pooled piece silhouette shell using the cached shared piece geometry (never mutates
   * pieces.js materials). mode: SHELL_MODE.SMEAR | DISSOLVE | MATERIALIZE.
   */
  spawnPieceShell(mode, type, x, y, z, yaw, colorHex, edgeHex, duration, {
    dirX = 0, dirZ = 0, stretch = 0, opacity = 1, scaleY = 1
  } = {}) {
    const slot = this._claimShell();
    const geos = this.pieceGeoCache[type] || this.pieceGeoCache.p;
    for (let k = 0; k < GHOST_PARTS; k++) {
      const part = slot.parts[k];
      if (k < geos.length) {
        part.geometry = geos[k];
        part.visible = true;
      } else {
        part.visible = false;
      }
    }
    slot.active = true;
    slot.mode = mode;
    slot.group.visible = true;
    slot.group.position.set(x, y, z);
    slot.group.rotation.set(0, yaw, 0);
    slot.group.scale.set(1, scaleY, 1);
    slot.maxLife = duration;
    slot.life = duration;
    slot.baseOpacity = opacity;
    slot.stretch0 = stretch;
    const u = slot.mat.uniforms;
    u.uMode.value = mode;
    u.uProgress.value = 0;
    u.uOpacity.value = opacity;
    u.uHeight.value = this.pieceHeights[type] || 2.0;
    u.uStretch.value = stretch;
    const dl = Math.hypot(dirX, dirZ);
    if (dl > 1e-4) u.uDir.value.set(dirX / dl, 0, dirZ / dl);
    else u.uDir.value.set(0, 0, 1);
    u.uColor.value.setHex(colorHex);
    u.uEdgeColor.value.setHex(edgeHex);
    return slot;
  }

  /**
   * Pawn Dash afterimage ghost: velocity-stretched Fresnel motion smear in team colours.
   * (Pooled: no per-call material/mesh allocation.) dirX/dirZ = dash direction (optional).
   */
  spawnDashGhost(type, color, x, y, z, yaw, dirX = 0, dirZ = 0, stretch = 0.55) {
    const team = getTeamColors(color);
    this.spawnPieceShell(SHELL_MODE.SMEAR, type, x, y, z, yaw, team.primary, team.accent, 0.34, {
      dirX, dirZ, stretch, opacity: 0.85
    });
  }

  // -------------------------------------------------------------------------
  // Ribbon trails
  // -------------------------------------------------------------------------
  /** Start a pooled ribbon trail; returns a generation-tagged handle (or -1). */
  beginRibbon(colorHex = 0xffd08a, edgeHex = 0xff8c42, width = 0.5, life = 0.5) {
    let idx = -1;
    for (let i = 0; i < RIBBON_CAP; i++) {
      if (!this.ribbons[i].active) { idx = i; break; }
    }
    if (idx < 0) {
      // Recycle the ribbon that is no longer emitting (or slot 0)
      idx = 0;
      for (let i = 0; i < RIBBON_CAP; i++) {
        if (!this.ribbons[i].emitting) { idx = i; break; }
      }
    }
    const r = this.ribbons[idx];
    r.gen = (r.gen + 1) & 0xffff;
    r.active = true;
    r.emitting = true;
    r.count = 0;
    r.life = life;
    r.mesh.visible = true;
    r.geo.setDrawRange(0, 0);
    r.mat.uniforms.uColor.value.setHex(colorHex).multiplyScalar(1.15);
    r.mat.uniforms.uEdge.value.setHex(edgeHex);
    r.mat.uniforms.uWidth.value = width;
    r.mat.uniforms.uLife.value = life;
    r.mat.uniforms.uOpacity.value = 1;
    return (r.gen << 4) | idx;
  }

  _ribbonFromHandle(handle) {
    if (handle == null || handle < 0) return null;
    const r = this.ribbons[handle & 15];
    if (!r || !r.active || r.gen !== handle >> 4) return null;
    return r;
  }

  /** Push a new head point into a ribbon (oldest points shift toward the tail). */
  pushRibbonPoint(handle, x, y, z) {
    const r = this._ribbonFromHandle(handle);
    if (!r || !r.emitting) return;
    const p = r.pts;
    if (r.count > 0) {
      const d = Math.hypot(p[0] - x, p[1] - y, p[2] - z);
      if (d < r.minSpacing) {
        // Too close: just slide the head forward
        p[0] = x; p[1] = y; p[2] = z;
        r.births[0] = this.time;
        return;
      }
    }
    const n = Math.min(r.count, RIBBON_POINTS - 1);
    p.copyWithin(3, 0, n * 3);
    r.births.copyWithin(1, 0, n);
    p[0] = x; p[1] = y; p[2] = z;
    r.births[0] = this.time;
    r.count = n + 1;
  }

  endRibbon(handle) {
    const r = this._ribbonFromHandle(handle);
    if (r) r.emitting = false;
  }

  /**
   * Back-compat: Knight-leap style trail segment. Continues the current legacy ribbon when the
   * segment starts where the last one ended, otherwise starts a fresh pooled ribbon.
   */
  spawnLeapTrailSegment(x1, y1, z1, x2, y2, z2, colorHex = 0xffa64d) {
    let r = this._ribbonFromHandle(this._legacyRibbon);
    const cont = r && r.emitting && r.count > 0 &&
      Math.hypot(r.pts[0] - x1, r.pts[1] - y1, r.pts[2] - z1) < 0.05;
    if (!cont) {
      if (r) r.emitting = false;
      this._legacyRibbon = this.beginRibbon(0xffe2b0, colorHex, 0.55, 0.5);
      this.pushRibbonPoint(this._legacyRibbon, x1, y1, z1);
    }
    this.pushRibbonPoint(this._legacyRibbon, x2, y2, z2);
  }

  // -------------------------------------------------------------------------
  // Branching lightning tether (Bishop Blink)
  // -------------------------------------------------------------------------
  /**
   * Bishop Blink: main jagged bolt + 3 forking branches + straight HDR core beam, origin → destination.
   */
  spawnBlinkArc(x1, y1, z1, x2, y2, z2, accentHex = 0x7df9ff, duration = 0.44) {
    this._spawnBolt(x1, y1, z1, x2, y2, z2, 0x55f2ff, accentHex, 0x2fd8ff, duration, 0.3, 0.7);
    this.spawnFlashLight(x2, y2 + 0.4, z2, 0x7df9ff, 11, 10, 0.24);
  }

  /**
   * Light-free branching lightning tether (Prism snare link, Supernova plasma arcs, Rail charge
   * crackle). Re-jitters itself while alive; shares the pooled bolt strips with Blink.
   */
  spawnTetherBolt(x1, y1, z1, x2, y2, z2, edgeHex = 0x7df9ff, accentHex = 0xb48cff, duration = 0.14, width = 0.22) {
    this._spawnBolt(x1, y1, z1, x2, y2, z2, edgeHex, accentHex, edgeHex, duration, width, width * 1.6);
  }

  _spawnBolt(x1, y1, z1, x2, y2, z2, mainHex, accentHex, beamHex, duration, mainWidth, beamWidth) {
    let slot = firstInactive(this.bolts);
    if (!slot) slot = lowestLife(this.bolts);
    slot.active = true;
    slot.start.set(x1, y1, z1);
    slot.end.set(x2, y2, z2);
    slot.maxLife = duration;
    slot.life = duration;
    slot.jitterTimer = 0;
    slot.mainMat.uniforms.uEdge.value.setHex(mainHex);
    slot.mainMat.uniforms.uWidth.value = mainWidth;
    slot.forkMat.uniforms.uEdge.value.setHex(accentHex);
    slot.forkMat.uniforms.uWidth.value = mainWidth * 0.47;
    slot.beamMat.uniforms.uEdge.value.setHex(beamHex);
    slot.beamMat.uniforms.uWidth.value = beamWidth;
    slot.wScale = mainWidth / 0.3;
    slot.main.mesh.visible = true;
    slot.beam.mesh.visible = true;
    for (let k = 0; k < BOLT_FORKS; k++) {
      const f = slot.forks[k];
      f.root = 3 + Math.floor(Math.random() * (BOLT_MAIN_POINTS - 7));
      f.len = 0.6 + Math.random() * 0.9;
      f.mesh.visible = true;
    }
    this._jitterBolt(slot, Math.min(1.0, 0.35 + Math.hypot(x2 - x1, y2 - y1, z2 - z1) * 0.12));
  }

  _jitterBolt(bolt, amp) {
    const sx = bolt.start.x, sy = bolt.start.y, sz = bolt.start.z;
    const ex = bolt.end.x, ey = bolt.end.y, ez = bolt.end.z;
    // Main jagged bolt
    const m = bolt.main;
    const n = BOLT_MAIN_POINTS - 1;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      let bx = sx + (ex - sx) * t;
      let by = sy + (ey - sy) * t;
      let bz = sz + (ez - sz) * t;
      if (i > 0 && i < n) {
        const env = Math.sin(t * Math.PI) * 0.55 * amp;
        bx += (Math.random() - 0.5) * env;
        by += (Math.random() - 0.5) * env;
        bz += (Math.random() - 0.5) * env;
      }
      m.pts[i * 3] = bx;
      m.pts[i * 3 + 1] = by;
      m.pts[i * 3 + 2] = bz;
    }
    writeStripGeometry(m.geo, m.pts, BOLT_MAIN_POINTS);

    // Straight HDR core beam
    const b = bolt.beam;
    b.pts[0] = sx; b.pts[1] = sy; b.pts[2] = sz;
    b.pts[3] = ex; b.pts[4] = ey; b.pts[5] = ez;
    writeStripGeometry(b.geo, b.pts, 2);

    // Forks branching off random main-bolt joints
    for (let k = 0; k < BOLT_FORKS; k++) {
      const f = bolt.forks[k];
      const ri = f.root * 3;
      const ox = m.pts[ri], oy = m.pts[ri + 1], oz = m.pts[ri + 2];
      let dx = m.pts[ri + 3] - m.pts[ri - 3] + (Math.random() - 0.5) * 1.6;
      let dy = m.pts[ri + 4] - m.pts[ri - 2] + (Math.random() - 0.3) * 1.2;
      let dz = m.pts[ri + 5] - m.pts[ri - 1] + (Math.random() - 0.5) * 1.6;
      const dl = Math.hypot(dx, dy, dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      const fn = BOLT_FORK_POINTS - 1;
      for (let i = 0; i <= fn; i++) {
        const t = i / fn;
        const j = i === 0 ? 0 : 0.22 * amp;
        f.pts[i * 3] = ox + dx * f.len * t + (Math.random() - 0.5) * j;
        f.pts[i * 3 + 1] = oy + dy * f.len * t + (Math.random() - 0.5) * j;
        f.pts[i * 3 + 2] = oz + dz * f.len * t + (Math.random() - 0.5) * j;
      }
      writeStripGeometry(f.geo, f.pts, BOLT_FORK_POINTS);
    }
  }

  // -------------------------------------------------------------------------
  // Shader rings
  // -------------------------------------------------------------------------
  /**
   * Generic pooled shader ring. mode: RING_MODE.SHOCKWAVE | TELEGRAPH | SONIC | LOCK_RING.
   * opts.normal {x,y,z} orients non-ground rings (sonic pop); opts.y1/descend animate a lock ring
   * descending from y → y1 over `descend` seconds, then a lock-in flash (+ shockwave/sparks burst).
   */
  spawnRingFx(mode, x, y, z, radius, duration, colorHex, color2Hex = 0xffffff, {
    normal = null, radius0 = null, y1 = null, descend = 0, seed = 0, thickness = 1, lockBurst = false
  } = {}) {
    let slot = firstInactive(this.ringFx);
    if (!slot) slot = lowestLife(this.ringFx);
    slot.active = true;
    slot.mode = mode;
    slot.maxLife = duration;
    slot.life = duration;
    slot.r1 = radius;
    slot.r0 = radius0 !== null ? radius0 : radius;
    slot.x = x;
    slot.z = z;
    slot.y0 = y;
    slot.y1 = y1 !== null ? y1 : y;
    slot.descend = descend;
    slot.locked = descend <= 0;
    slot.lockBurst = lockBurst;
    slot.colorHex = colorHex;
    slot.color2Hex = color2Hex;
    const mesh = slot.mesh;
    mesh.visible = true;
    mesh.position.set(x, y, z);
    if (normal) {
      _tmpVec.set(x + normal.x, y + normal.y, z + normal.z);
      mesh.lookAt(_tmpVec);
    } else {
      mesh.rotation.set(-Math.PI / 2, 0, 0);
    }
    mesh.scale.setScalar(slot.r0);
    const u = slot.mat.uniforms;
    u.uMode.value = mode;
    u.uProgress.value = 0;
    u.uFlash.value = mode === RING_MODE.LOCK_RING && descend <= 0 ? 0.7 : 0;
    u.uOpacity.value = mode === RING_MODE.LOCK_RING ? 0 : 1;
    u.uSeed.value = seed;
    u.uThickness.value = thickness;
    u.uColor.value.setHex(colorHex);
    u.uColor2.value.setHex(color2Hex);
    return slot;
  }

  // -------------------------------------------------------------------------
  // Billboard particle helpers
  // -------------------------------------------------------------------------
  /**
   * Soft-textured rolling smoke / dust billboards. `opts.sightBlock` packs puffs at chest/eye height
   * with high alpha so the cloud genuinely obscures sight before rising and thinning out.
   */
  spawnRollingSmoke(x, y, z, count = 8, {
    colorHex = 0x5a5660, radius = 1.2, size0 = 0.8, size1 = 2.6, life = 2.8, alpha = 0.72,
    rise = 0.45, spread = 1.2, swirl = 0.35, fadeIn = 0.08, fadeOut = 0.45, heightJitter = 0.9
  } = {}) {
    _tmpColor.setHex(colorHex);
    for (let i = 0; i < count; i++) {
      const p = this.smokeBB.spawn();
      const a = Math.random() * Math.PI * 2;
      const r = radius * Math.sqrt(Math.random());
      p.x = x + Math.cos(a) * r;
      p.y = y + (Math.random() - 0.3) * heightJitter;
      p.z = z + Math.sin(a) * r;
      p.cx = x;
      p.cz = z;
      p.vx = Math.cos(a) * spread * (0.4 + Math.random() * 0.6);
      p.vz = Math.sin(a) * spread * (0.4 + Math.random() * 0.6);
      p.vy = rise * (0.5 + Math.random());
      p.drag = 1.6;
      p.gravity = -0.12;
      p.swirl = swirl * (Math.random() < 0.5 ? -1 : 1);
      p.size0 = size0 * (0.75 + Math.random() * 0.5);
      p.size1 = size1 * (0.8 + Math.random() * 0.45);
      p.alpha = alpha * (0.75 + Math.random() * 0.25);
      p.fadeIn = fadeIn;
      p.fadeOut = fadeOut;
      p.rot = Math.random() * Math.PI * 2;
      p.vrot = (Math.random() - 0.5) * 0.7;
      const shade = 0.85 + Math.random() * 0.25;
      p.r = _tmpColor.r * shade;
      p.g = _tmpColor.g * shade;
      p.b = _tmpColor.b * shade;
      p.maxLife = life * (0.8 + Math.random() * 0.35);
      p.life = p.maxLife;
    }
  }

  /**
   * Rune glyph / soft mote particles. `mode`: 'swirlUp' (dissolving arcane glyphs spiralling up &
   * inward), 'rise' (heal / ember motes floating up), 'burst' (radial pop), 'converge' (charge in).
   * `intensity` scales HDR colour (keep ≤ 1 for sub-bloom motes, > 1.2 for glowing glyphs).
   */
  spawnGlyphMotes(x, y, z, count, colorHex, {
    mode = 'swirlUp', radius = 0.8, height = 1.6, life = 0.9, size = 0.26, intensity = 1.6,
    glyph = -1, speed = 2.0, accentHex = null
  } = {}) {
    for (let i = 0; i < count; i++) {
      const p = this.glyphBB.spawn();
      const a = Math.random() * Math.PI * 2;
      const r = radius * (0.35 + Math.random() * 0.65);
      p.cx = x;
      p.cz = z;
      p.x = x + Math.cos(a) * r;
      p.y = y + Math.random() * height;
      p.z = z + Math.sin(a) * r;
      p.glyph = glyph >= 0 ? glyph : Math.floor(Math.random() * 15);
      p.rot = (Math.random() - 0.5) * 0.6;
      p.vrot = (Math.random() - 0.5) * 2.4;
      p.fadeIn = 0.12;
      p.fadeOut = 0.5;
      if (mode === 'swirlUp') {
        p.vy = speed * (0.5 + Math.random() * 0.7);
        p.swirl = 3.2 + Math.random() * 2.0;
        p.pull = 1.1;
        p.drag = 0.4;
      } else if (mode === 'rise') {
        p.vy = speed * (0.6 + Math.random() * 0.6);
        p.swirl = 1.3 * (Math.random() < 0.5 ? -1 : 1);
        p.vx = Math.cos(a) * 0.2;
        p.vz = Math.sin(a) * 0.2;
        p.gravity = -0.6;
        p.drag = 0.6;
      } else if (mode === 'converge') {
        p.x = x + Math.cos(a) * radius * 1.4;
        p.z = z + Math.sin(a) * radius * 1.4;
        p.pull = 5.5;
        p.swirl = 2.5;
        p.fadeIn = 0.3;
        p.fadeOut = 0.25;
      } else {
        const elev = (Math.random() - 0.2) * 1.2;
        p.vx = Math.cos(a) * speed * Math.cos(elev);
        p.vy = Math.sin(elev) * speed + 0.6;
        p.vz = Math.sin(a) * speed * Math.cos(elev);
        p.drag = 2.4;
      }
      const useAccent = accentHex !== null && (i % 3 === 0);
      _tmpColor.setHex(useAccent ? accentHex : colorHex).multiplyScalar(intensity);
      p.r = _tmpColor.r;
      p.g = _tmpColor.g;
      p.b = _tmpColor.b;
      p.alpha = 1;
      p.size0 = size * (0.8 + Math.random() * 0.4);
      p.size1 = p.size0 * (mode === 'converge' ? 0.5 : 0.7);
      p.maxLife = life * (0.75 + Math.random() * 0.5);
      p.life = p.maxLife;
    }
  }

  /** Rising wavy heat-distortion shimmer above a blast. */
  spawnHeatShimmer(x, y, z, size = 2.4, life = 1.0) {
    const p = this.shimmerBB.spawn();
    p.x = x;
    p.y = y;
    p.z = z;
    p.vy = 0.9;
    p.drag = 0.8;
    p.size0 = size * 0.6;
    p.size1 = size * 1.25;
    p.alpha = 1;
    p.fadeIn = 0.15;
    p.fadeOut = 0.55;
    p.glyph = Math.random() * 10;
    p.r = 1; p.g = 1; p.b = 1;
    p.maxLife = life;
    p.life = life;
  }

  // -------------------------------------------------------------------------
  // Hex shards, board tile chunks, crack decals, skid marks, arc previews
  // -------------------------------------------------------------------------
  /**
   * Burst of glowing hex shards. Spawn area: a (width × height) panel centred at (x, y, z) rotated by
   * `yaw` (local X = panel width axis) — or a sphere shell of `radius` when `sphere` is true.
   */
  spawnHexShards(x, y, z, count, colorHex, {
    width = 2.7, height = 1.68, yaw = 0, sphere = false, radius = 1.2, speed = 4.5, up = 2.5,
    life = 1.1, scale = 1.0, gravity = 9, accentHex = null, floorY = null
  } = {}) {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    let any = false;
    for (let n = 0; n < count; n++) {
      let idx = -1;
      for (let k = 0; k < HEX_SHARD_CAP; k++) {
        const i = (this._hexCursor + k) % HEX_SHARD_CAP;
        if (!this.hexShards[i].active) { idx = i; break; }
      }
      if (idx < 0) idx = this._hexCursor;
      this._hexCursor = (idx + 1) % HEX_SHARD_CAP;
      const s = this.hexShards[idx];
      s.active = true;
      let nx;
      let ny;
      let nz;
      if (sphere) {
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(Math.random() * 1.6 - 0.6);
        nx = Math.sin(ph) * Math.cos(th);
        ny = Math.cos(ph);
        nz = Math.sin(ph) * Math.sin(th);
        s.x = x + nx * radius;
        s.y = y + ny * radius * 0.9;
        s.z = z + nz * radius;
      } else {
        const lx = (Math.random() - 0.5) * width;
        const ly = (Math.random() - 0.5) * height;
        const side = Math.random() < 0.5 ? -1 : 1;
        // Panel local Z normal rotated by yaw → world (sinY, cosY)
        nx = sinY * side + cosY * lx * 0.35;
        nz = cosY * side - sinY * lx * 0.35;
        ny = 0.25 + ly * 0.3;
        s.x = x + cosY * lx;
        s.y = y + ly;
        s.z = z - sinY * lx;
      }
      const spd = speed * (0.45 + Math.random() * 0.75);
      s.vx = nx * spd + (Math.random() - 0.5) * 1.2;
      s.vy = ny * spd + up * (0.5 + Math.random() * 0.7);
      s.vz = nz * spd + (Math.random() - 0.5) * 1.2;
      s.rx = Math.random() * Math.PI * 2;
      s.ry = Math.random() * Math.PI * 2;
      s.rz = Math.random() * Math.PI * 2;
      s.vrx = (Math.random() - 0.5) * 16;
      s.vry = (Math.random() - 0.5) * 16;
      s.vrz = (Math.random() - 0.5) * 16;
      s.scale = scale * (0.55 + Math.random() * 0.75);
      s.gravity = gravity;
      s.floorY = floorY !== null ? floorY : y - height * 0.5;
      s.maxLife = life * (0.75 + Math.random() * 0.5);
      s.life = s.maxLife;
      _tmpColor.setHex(accentHex !== null && n % 4 === 0 ? accentHex : colorHex).multiplyScalar(1.25);
      this.hexShardMesh.setColorAt(idx, _tmpColor);
      any = true;
    }
    if (any) {
      this._hasHexShards = true;
      if (this.hexShardMesh.instanceColor) this.hexShardMesh.instanceColor.needsUpdate = true;
    }
  }

  /** Upheaved chessboard tile slabs launched outward from a ring around (x, z). */
  spawnTileChunks(x, y, z, radius = 1.4, count = 14, energy = 1.0) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const r = radius * (0.35 + Math.random() * 0.65);
      const cx = x + Math.cos(a) * r;
      const cz = z + Math.sin(a) * r;
      const out = (2.2 + Math.random() * 3.2) * energy;
      const vy = (4.2 + Math.random() * 4.5) * energy;
      const colorHex = BOARD_TILE_COLORS[(Math.random() < 0.5) ? 0 : 1];
      this._emitWoodChunk(
        3, cx, y + 0.08, cz,
        Math.cos(a) * out, vy, Math.sin(a) * out,
        0.7 + Math.random() * 0.55, 9, 1.6 + Math.random() * 0.6,
        colorHex, (Math.random() - 0.5) * 0.06
      );
    }
    this._flushWoodColors();
  }

  /** Radial fissure decal that cools from glowing ember to a dark crack. */
  spawnCrackDecal(x, y, z, size = 3.0, duration = 5.5, coolTime = 1.7) {
    let slot = firstInactive(this.crackDecals);
    if (!slot) slot = lowestLife(this.crackDecals);
    slot.active = true;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.rotation.set(-Math.PI / 2, 0, Math.random() * Math.PI * 2);
    slot.mesh.scale.setScalar(size);
    slot.maxLife = duration;
    slot.life = duration;
    slot.coolTime = coolTime;
    slot.mat.uniforms.uHeat.value = 1;
    slot.mat.uniforms.uOpacity.value = 1;
  }

  /** Oriented ground skid streak along (dirX, dirZ). */
  spawnSkidMark(x, y, z, dirX, dirZ, length = 1.6, width = 0.5, duration = 2.6) {
    const angle = Math.atan2(-dirZ, dirX);
    this.spawnDecal(x, y, z, 'skid', 1, duration, { yaw: angle, scaleX: length, scaleY: width });
  }

  /**
   * Predicted ballistic arc preview (Queen grenade fan): simulated with the grenade's own gravity,
   * revealed outward from the hand over `duration` then faded.
   */
  spawnArcPreview(x, y, z, vx, vy, vz, gravity = 18, maxTime = 1.25, colorHex = 0xffd08a, edgeHex = 0xff8c42, duration = 0.34) {
    let slot = firstInactive(this.arcPreviews);
    if (!slot) slot = lowestLife(this.arcPreviews);
    const pts = slot.pts;
    let px = x, py = y, pz = z, pvy = vy;
    let count = 0;
    const dt = maxTime / (ARC_POINTS - 1);
    for (let i = 0; i < ARC_POINTS; i++) {
      pts[i * 3] = px;
      pts[i * 3 + 1] = py;
      pts[i * 3 + 2] = pz;
      count++;
      const groundY = getSupportHeightAt(px, pz, py, 0.2, 0.2) + 0.22;
      if (i > 0 && py <= groundY && pvy < 0) break;
      pvy -= gravity * dt;
      px += vx * dt;
      py += pvy * dt;
      pz += vz * dt;
    }
    if (count < 2) return;
    writeStripGeometry(slot.geo, pts, count);
    slot.active = true;
    slot.mesh.visible = true;
    slot.maxLife = duration;
    slot.life = duration;
    const u = slot.mat.uniforms;
    u.uColor.value.setHex(colorHex).multiplyScalar(1.2);
    u.uEdge.value.setHex(edgeHex);
    u.uWidth.value = 0.16;
    u.uReveal.value = 0;
    u.uOpacity.value = 1;
  }

  /**
   * King Royal Guard overhead crown-of-light burst (pooled, shader-billboarded so it faces both
   * split-screen cameras with zero per-camera JS).
   */
  spawnCrownFlash(x, y, z, size = 2.6, duration = 1.0) {
    let slot = firstInactive(this.crownFlashes);
    if (!slot) slot = lowestLife(this.crownFlashes);
    slot.active = true;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.setScalar(size * 0.5);
    slot.y0 = y;
    slot.size = size;
    slot.maxLife = duration;
    slot.life = duration;
    slot.mat.uniforms.uOpacity.value = 0;
    slot.mat.uniforms.uProgress.value = 0;
    this.spawnFlashLight(x, y, z, 0xffd250, 12, 11, 0.45);
  }

  /**
   * Create the two counter-rotating rune rings for King Royal Guard feet.
   */
  createRoyalFeetRings() {
    const group = new THREE.Group();
    const mat1 = new THREE.MeshBasicMaterial({
      map: this.royalSigilTex,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const mat2 = mat1.clone();

    const r1 = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 2.7), mat1);
    r1.rotation.x = -Math.PI / 2;
    r1.position.y = 0.05;

    const r2 = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 2.1), mat2);
    r2.rotation.x = -Math.PI / 2;
    r2.position.y = 0.07;

    group.add(r1, r2);
    group.visible = false;
    return { group, r1, r2, mat1, mat2 };
  }

  /**
   * Valorant/CS2-style faint hitscan bullet tracer:
   * - Crisp fast-streaking bullet dart zipping from muzzle to impact point
   * - Subtle, faint wispy vapor trail along the shot path that dissolves quickly
   */
  spawnBulletTracer(
    x1, y1, z1,
    x2, y2, z2,
    {
      colorHex = 0xfff0c2,
      vaporHex = 0xeae4d8,
      dartOpacity = 0.62,
      vaporOpacity = 0.2,
      thickness = 1.0,
      vaporDuration = 0.18,
      dartSpeed = 240
    } = {}
  ) {
    let slot = firstInactive(this.bulletTracers);
    if (!slot) {
      slot = this.bulletTracers.reduce((a, b) => (a.elapsed > b.elapsed ? a : b));
    }

    slot.start.set(x1, y1, z1);
    slot.end.set(x2, y2, z2);
    slot.dir.subVectors(slot.end, slot.start);
    const totalLen = slot.dir.length();
    if (totalLen < 0.08) return;
    slot.dir.divideScalar(totalLen);

    slot.active = true;
    slot.totalLen = totalLen;
    slot.dartLen = Math.min(totalLen * 0.55, Math.max(1.2, totalLen * 0.28), 3.6);
    slot.dartOpacity = dartOpacity;
    slot.vaporOpacity = vaporOpacity;
    slot.thickness = thickness;
    slot.elapsed = 0;
    slot.dartDuration = THREE.MathUtils.clamp(totalLen / dartSpeed, 0.045, 0.095);
    slot.vaporDuration = vaporDuration;

    // Position the faint lingering vapor line across the full shot path
    slot.vapor.visible = true;
    slot.vapor.position.copy(slot.start).lerp(slot.end, 0.5);
    slot.vapor.lookAt(slot.end);
    slot.vapor.scale.set(thickness, thickness, totalLen);
    slot.vaporMat.color.setHex(vaporHex);
    slot.vaporMat.opacity = vaporOpacity;

    // Position the fast streaking bullet dart at the start of the path
    slot.dart.visible = true;
    slot.dartMat.color.setHex(colorHex);
    slot.dartMat.opacity = dartOpacity;
    const initCenter = Math.min(totalLen * 0.5, slot.dartLen * 0.5);
    slot.dart.position.copy(slot.start).addScaledVector(slot.dir, initCenter);
    slot.dart.lookAt(slot.end);
    slot.dart.scale.set(thickness, thickness, Math.min(slot.dartLen, totalLen));
  }

  /**
   * Wooden chess piece crumble: ~20–28 pooled fracture chunks distributed up the full height of
   * the piece (heavy pedestal wedges low, split blocks mid, splinters/crown shards high), a radial
   * collapse + exit-side blast along `impactDir`, tumbling spin, gravity and multi-bounce settling
   * on whatever surface lies below (chessboard / coffee table / floor), plus sawdust & wood sparks.
   *
   * `impactDir`: optional `{x, y, z}` travel direction of the killing shot (need not be normalized).
   * `opts.energy` scales the blast (hero fighter shatter uses > 1), `opts.count` overrides chunk count.
   */
  spawnPieceCrumble(x, y, z, color, pieceType = 'p', pieceHeight = 2.0, impactDir = null, opts = null) {
    const energy = opts && opts.energy ? opts.energy : 1.0;
    const palette = WOOD_PALETTES[color] || WOOD_PALETTES.w;
    const h = Math.max(0.6, pieceHeight || 2.0);

    // Normalize the horizontal impact direction (shards exit the far side of the piece)
    let ix = 0;
    let iz = 0;
    let iy = 0;
    if (impactDir) {
      const len = Math.hypot(impactDir.x || 0, impactDir.z || 0);
      if (len > 1e-4) {
        ix = impactDir.x / len;
        iz = impactDir.z / len;
        iy = clampUnit(impactDir.y || 0) * 0.5;
      }
    }

    // Taller / grander pieces break into more chunks; Knights split blockier
    const baseCount = 18 + Math.round(h * 3.4);
    const count = opts && opts.count ? opts.count : Math.max(20, Math.min(28, baseCount));
    const blockBias = pieceType === 'n' || pieceType === 'r' ? 0.18 : 0;

    const yMin = y + 0.12;
    const yMax = y + h * 0.92;
    for (let i = 0; i < count; i++) {
      // Height fraction along the piece (stratified + jitter for organic spread)
      const t = Math.min(1, Math.max(0, (i + Math.random()) / count));
      const cy = yMin + (yMax - yMin) * t;

      // Turned-piece silhouette: wide base, slimmer stem, modest crown
      const profileR = t < 0.18 ? 0.42 : t < 0.7 ? 0.22 : 0.27;
      const a = Math.random() * Math.PI * 2;
      const r = profileR * (0.35 + Math.random() * 0.65);
      const cx = x + Math.cos(a) * r;
      const cz = z + Math.sin(a) * r;

      // Chunk kind & size by height: heavy wedges low, blocks mid, splinters/crown shards high
      const roll = Math.random();
      let kind;
      if (t < 0.32) kind = roll < 0.62 ? 0 : roll < 0.86 + blockBias ? 1 : 2;
      else if (t < 0.68) kind = roll < 0.12 ? 0 : roll < 0.62 + blockBias ? 1 : 2;
      else kind = roll < 0.34 + blockBias ? 1 : 2;
      const sizeFall = 1.3 - t * 0.6;
      const scale = (kind === 2 ? 0.85 : 1.0) * sizeFall * (0.8 + Math.random() * 0.4) * (h / 2.0) ** 0.35;

      // Radial collapse outward + slight pop for the upper crown, plus directional exit blast
      const radial = (0.9 + Math.random() * 1.7) * energy * (0.55 + t * 0.6);
      const exit = (2.2 + Math.random() * 4.2) * energy * (0.35 + t * 0.85) * (kind === 2 ? 1.25 : 0.85);
      const vx = Math.cos(a) * radial + ix * exit + (Math.random() - 0.5) * 0.6;
      const vz = Math.sin(a) * radial + iz * exit + (Math.random() - 0.5) * 0.6;
      const vy = (t > 0.55 ? 1.2 + Math.random() * 2.6 : Math.random() * 1.4) * energy + iy * exit;

      const spin = (kind === 2 ? 15 : kind === 1 ? 10 : 6.5) * (0.7 + 0.3 * energy);
      const life = 1.8 + Math.random() * 0.6;

      // Splinters & crown shards expose more pale/dark heartwood
      const pr = Math.random();
      const colorHex = kind === 2
        ? (pr < 0.5 ? palette[2] : pr < 0.8 ? palette[0] : palette[1])
        : (pr < 0.55 ? palette[0] : pr < 0.85 ? palette[1] : palette[2]);
      const shade = (Math.random() - 0.5) * 0.06;

      this._emitWoodChunk(kind, cx, cy, cz, vx, vy, vz, scale, spin, life, colorHex, shade);
    }
    this._flushWoodColors();

    // Warm sawdust puffs along the fracture + fine wood sparks right at the break point
    const dustHex = WOOD_DUST[color] || WOOD_DUST.w;
    const fractureY = y + h * 0.45;
    this.spawnSmokePuffs(x, y + h * 0.2, z, Math.round(4 * energy), {
      colorHex: dustHex, speed: 1.9 * energy, upSpeed: 0.9, startScale: 0.4, endScale: 1.7, life: 0.95
    });
    this.spawnSmokePuffs(x + ix * 0.3, fractureY, z + iz * 0.3, Math.round(4 * energy), {
      colorHex: dustHex, speed: 1.4 * energy, upSpeed: 0.6, startScale: 0.3, endScale: 1.25, life: 0.75
    });
    this.spawnSparks(x + ix * 0.25, fractureY, z + iz * 0.25, WOOD_SPARK[color] || WOOD_SPARK.w,
      Math.round(9 * energy), 5.2 * energy, { gravity: 16, scale: 0.55, life: 0.3 });
  }

  /**
   * Lightweight wood chip burst for a non-breaking hit on a wooden piece:
   * 4–6 small splinters/flakes kicked along the surface normal + a tiny sawdust puff.
   */
  spawnWoodChips(x, y, z, color, normal = null) {
    const palette = WOOD_PALETTES[color] || WOOD_PALETTES.w;
    let nx = 0;
    let ny = 0.35;
    let nz = 0;
    if (normal) {
      const len = Math.hypot(normal.x || 0, normal.y || 0, normal.z || 0);
      if (len > 1e-4) {
        nx = normal.x / len;
        ny = normal.y / len;
        nz = normal.z / len;
      }
    }
    const count = 4 + Math.floor(Math.random() * 3);
    for (let i = 0; i < count; i++) {
      const kind = i % 3 === 0 ? 1 : 2;
      const spd = 2.2 + Math.random() * 3.0;
      const vx = nx * spd + (Math.random() - 0.5) * 2.4;
      const vy = ny * spd + 1.2 + Math.random() * 2.2;
      const vz = nz * spd + (Math.random() - 0.5) * 2.4;
      const pr = Math.random();
      const colorHex = pr < 0.5 ? palette[2] : pr < 0.8 ? palette[0] : palette[1];
      this._emitWoodChunk(
        kind, x + nx * 0.05, y, z + nz * 0.05, vx, vy, vz,
        (kind === 1 ? 0.38 : 0.5) * (0.75 + Math.random() * 0.4), 16, 0.9 + Math.random() * 0.45,
        colorHex, (Math.random() - 0.5) * 0.05
      );
    }
    this._flushWoodColors();
    this.spawnSmokePuffs(x + nx * 0.1, y, z + nz * 0.1, 2, {
      colorHex: WOOD_DUST[color] || WOOD_DUST.w, speed: 0.7, upSpeed: 0.5, startScale: 0.16, endScale: 0.55, life: 0.45
    });
  }

  /**
   * Defeated dueling piece: hero wooden crumble explosion — extra-energetic chunk blast,
   * a heavy sawdust cloud, warm shockwave and flash (plays in the arena's slow-mo window).
   */
  spawnFighterShatter(x, y, z, color, pieceType = 'p', pieceHeight = 2.2, impactDir = null) {
    const h = Math.max(0.8, pieceHeight || 2.2);
    this.spawnPieceCrumble(x, y, z, color, pieceType, h, impactDir, { energy: 1.55, count: 34 });
    const dustHex = WOOD_DUST[color] || WOOD_DUST.w;
    this.spawnSmokePuffs(x, y + h * 0.5, z, 8, {
      colorHex: dustHex, speed: 3.2, upSpeed: 1.3, startScale: 0.55, endScale: 2.4, life: 1.25
    });
    const warmHex = color === 'w' ? 0xf0cf96 : 0xc98a52;
    this.spawnShockwave(x, z, 3.2, warmHex, 0.5, y + 0.09);
    this.spawnFlashLight(x, y + h * 0.6, z, 0xffc27a, 12, 12, 0.4);
  }

  // =========================================================================
  // MULTI-ABILITY KIT POOLS (Ultimates & tactical abilities)
  // Every mesh / material / geometry below is allocated ONCE here. Spawners and per-frame updates
  // only flip pooled slots and write uniforms / transforms (zero Three.js allocations).
  // =========================================================================
  _initKitPools() {
    // Unit open cylinder along +Z (0..1): beams & lasers. uv.y runs 0 (start) → 1 (end).
    this.unitBeamGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
    this.unitBeamGeo.rotateX(Math.PI / 2);
    this.unitBeamGeo.translate(0, 0, 0.5);
    // Unit open cylinder along +Y (0..1): vertical beacon columns
    this.unitColumnGeo = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true);
    this.unitColumnGeo.translate(0, 0.5, 0);

    // --- Knight crests: sweeping crescent shock-prow (open partial cylinder facing +Z) ---
    this.crestGeo = new THREE.CylinderGeometry(1.15, 0.8, 1.75, 24, 3, true, -1.2, 2.4);
    this.crestGeo.translate(0, 0.875, -0.85);
    this.crests = [];
    for (let i = 0; i < CREST_CAP; i++) {
      const mat = createPlasmaCrestMaterial();
      const group = new THREE.Group();
      const outer = new THREE.Mesh(this.crestGeo, mat);
      const inner = new THREE.Mesh(this.crestGeo, mat);
      inner.scale.set(0.62, 0.74, 0.62);
      inner.position.set(0, 0.04, -0.42);
      outer.frustumCulled = false;
      inner.frustumCulled = false;
      outer.renderOrder = 3;
      inner.renderOrder = 3;
      group.add(outer, inner);
      group.visible = false;
      this.group.add(group);
      this.crests.push({ active: false, group, mat, ribbonL: -1, ribbonR: -1, scale: 1 });
    }

    // --- Bishop Astral Rail charge rigs: pulsing targeting laser + 3 converging rune rings ---
    this.railRigs = [];
    for (let i = 0; i < RAIL_RIG_CAP; i++) {
      const laserMat = createEnergyBeamMaterial(2);
      const laser = new THREE.Mesh(this.unitBeamGeo, laserMat);
      laser.frustumCulled = false;
      laser.renderOrder = 3;
      laser.visible = false;
      this.group.add(laser);
      const runes = [];
      for (let k = 0; k < 3; k++) {
        const mat = createRingFxMaterial();
        mat.uniforms.uMode.value = RING_MODE.LOCK_RING;
        mat.uniforms.uSeed.value = k === 1 ? 0.8 : k * 0.21;
        const mesh = new THREE.Mesh(this.ringFxGeo, mat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 4;
        mesh.visible = false;
        this.group.add(mesh);
        runes.push({ mesh, mat });
      }
      this.railRigs.push({ active: false, laser, laserMat, runes });
    }

    // --- Bishop Astral Rail beams: plasma core + electric sheath + spiralling helix ribbon ---
    this.railBeams = [];
    for (let i = 0; i < RAIL_BEAM_CAP; i++) {
      const coreMat = createEnergyBeamMaterial(0);
      const sheathMat = createEnergyBeamMaterial(1);
      const core = new THREE.Mesh(this.unitBeamGeo, coreMat);
      const sheath = new THREE.Mesh(this.unitBeamGeo, sheathMat);
      core.frustumCulled = false;
      sheath.frustumCulled = false;
      core.renderOrder = 4;
      sheath.renderOrder = 3;
      core.visible = false;
      sheath.visible = false;
      const helixGeo = makeStripGeometry(RAIL_HELIX_POINTS);
      const helixMat = createStripMaterial(STRIP_MODE.BOLT);
      const helix = new THREE.Mesh(helixGeo, helixMat);
      helix.frustumCulled = false;
      helix.renderOrder = 4;
      helix.visible = false;
      this.group.add(core, sheath, helix);
      this.railBeams.push({
        active: false, core, sheath, coreMat, sheathMat, helix, helixGeo, helixMat,
        pts: new Float32Array(RAIL_HELIX_POINTS * 3), life: 0, maxLife: 1.6, len: 1
      });
    }

    // --- Bishop Prism Snare totems: spinning HDR crystal, orbiting ring, arcane field perimeter ---
    this.prismCrystalGeo = new THREE.OctahedronGeometry(0.3, 0);
    this.prismRingGeo = new THREE.TorusGeometry(0.5, 0.022, 6, 40);
    this.prisms = [];
    for (let i = 0; i < PRISM_CAP; i++) {
      const group = new THREE.Group();
      const crystalMat = createPrismCrystalMaterial();
      const crystal = new THREE.Mesh(this.prismCrystalGeo, crystalMat);
      crystal.scale.set(1, 1.75, 1);
      crystal.position.y = 1.05;
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false
      });
      const ring = new THREE.Mesh(this.prismRingGeo, ringMat);
      ring.position.y = 1.05;
      const ring2 = new THREE.Mesh(this.prismRingGeo, ringMat);
      ring2.position.y = 1.05;
      ring2.scale.setScalar(0.72);
      const fieldMat = createRingFxMaterial();
      fieldMat.uniforms.uMode.value = RING_MODE.LOCK_RING;
      const field = new THREE.Mesh(this.ringFxGeo, fieldMat);
      field.rotation.x = -Math.PI / 2;
      field.position.y = 0.05;
      const fillMat = createRingFxMaterial();
      fillMat.uniforms.uMode.value = RING_MODE.TELEGRAPH;
      const fill = new THREE.Mesh(this.ringFxGeo, fillMat);
      fill.rotation.x = -Math.PI / 2;
      fill.position.y = 0.04;
      for (const m of [crystal, ring, ring2, field, fill]) {
        m.frustumCulled = false;
        m.renderOrder = 3;
      }
      group.add(crystal, ring, ring2, field, fill);
      group.visible = false;
      this.group.add(group);
      this.prisms.push({ active: false, group, crystal, crystalMat, ring, ring2, ringMat, field, fieldMat, fill, fillMat });
    }

    // --- King Supernova orbs: boiling plasma core + corona halo + 2 counter-rotating corona rings ---
    this.novaSphereGeo = new THREE.SphereGeometry(1, 30, 22);
    this.novaRingGeo = new THREE.TorusGeometry(1.45, 0.05, 6, 56);
    this.novas = [];
    for (let i = 0; i < NOVA_CAP; i++) {
      const group = new THREE.Group();
      const coreMat = createSupernovaMaterial(0);
      const haloMat = createSupernovaMaterial(1);
      const core = new THREE.Mesh(this.novaSphereGeo, coreMat);
      const halo = new THREE.Mesh(this.novaSphereGeo, haloMat);
      halo.scale.setScalar(1.75);
      const ringMatA = new THREE.MeshBasicMaterial({
        color: 0x4ef6ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false
      });
      const ringMatB = ringMatA.clone();
      const ringA = new THREE.Mesh(this.novaRingGeo, ringMatA);
      const ringB = new THREE.Mesh(this.novaRingGeo, ringMatB);
      ringB.scale.setScalar(1.18);
      for (const m of [core, halo, ringA, ringB]) {
        m.frustumCulled = false;
        m.renderOrder = 3;
      }
      group.add(core, halo, ringA, ringB);
      group.visible = false;
      this.group.add(group);
      this.novas.push({ active: false, group, core, halo, coreMat, haloMat, ringA, ringB, ringMatA, ringMatB });
    }

    // --- Ground lane telegraphs (plane along +Z from its origin) ---
    this.laneGeo = new THREE.PlaneGeometry(1, 1);
    this.laneGeo.rotateX(-Math.PI / 2);
    this.laneGeo.translate(0, 0, 0.5);
    this.lanes = [];
    for (let i = 0; i < LANE_CAP; i++) {
      const mat = createLaneTelegraphMaterial();
      const mesh = new THREE.Mesh(this.laneGeo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      mesh.visible = false;
      this.group.add(mesh);
      this.lanes.push({ active: false, mesh, mat, life: 0, maxLife: 1 });
    }

    // --- Foot aura rings (rune lock-ring shader, follows its fighter) ---
    this.auras = [];
    for (let i = 0; i < AURA_CAP; i++) {
      const mat = createRingFxMaterial();
      mat.uniforms.uMode.value = RING_MODE.LOCK_RING;
      const mesh = new THREE.Mesh(this.ringFxGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.group.add(mesh);
      this.auras.push({ active: false, mesh, mat, radius: 1 });
    }

    // --- Queen Monarch crown halos: HDR torus band + 5 crown spikes + gem ---
    this.haloTorusGeo = new THREE.TorusGeometry(0.42, 0.034, 6, 40);
    this.haloSpikeGeo = new THREE.ConeGeometry(0.055, 0.22, 4);
    this.haloGemGeo = new THREE.OctahedronGeometry(0.075, 0);
    this.halos = [];
    for (let i = 0; i < HALO_CAP; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffd060, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false
      });
      const group = new THREE.Group();
      const band = new THREE.Mesh(this.haloTorusGeo, mat);
      band.rotation.x = Math.PI / 2;
      band.frustumCulled = false;
      group.add(band);
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2;
        const spike = new THREE.Mesh(this.haloSpikeGeo, mat);
        spike.position.set(Math.cos(a) * 0.42, 0.11, Math.sin(a) * 0.42);
        spike.frustumCulled = false;
        group.add(spike);
        const gem = new THREE.Mesh(this.haloGemGeo, mat);
        gem.position.set(Math.cos(a) * 0.42, 0.25, Math.sin(a) * 0.42);
        gem.frustumCulled = false;
        group.add(gem);
      }
      group.visible = false;
      this.group.add(group);
      this.halos.push({ active: false, group, mat, spin: 0 });
    }

    // --- Vertical beacon columns ---
    this.beacons = [];
    for (let i = 0; i < BEACON_CAP; i++) {
      const mat = createEnergyBeamMaterial(3);
      const mesh = new THREE.Mesh(this.unitColumnGeo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.group.add(mesh);
      this.beacons.push({ active: false, mesh, mat, life: 0, maxLife: 1, radius: 0.3, height: 12 });
    }
  }

  _updateKitPools(dt) {
    const time = this.time;
    for (let i = 0; i < CREST_CAP; i++) {
      const c = this.crests[i];
      if (c.active) c.mat.uniforms.uTime.value = time;
    }
    for (let i = 0; i < RAIL_RIG_CAP; i++) {
      const r = this.railRigs[i];
      if (!r.active) continue;
      r.laserMat.uniforms.uTime.value = time;
      for (let k = 0; k < 3; k++) r.runes[k].mat.uniforms.uTime.value = time;
    }
    for (let i = 0; i < RAIL_BEAM_CAP; i++) {
      const b = this.railBeams[i];
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        b.core.visible = false;
        b.sheath.visible = false;
        b.helix.visible = false;
        continue;
      }
      const el = b.maxLife - b.life;
      // Monumental flash (0–0.1s) → blinding hold (–0.32s) → ionized vapor line fading out
      const flash = el < 0.1 ? el / 0.1 : 1;
      const hold = el < 0.32 ? 1 : Math.max(0, 1 - (el - 0.32) / 0.35);
      const vapor = 1 - el / b.maxLife;
      const coreR = 0.04 + 0.13 * hold * flash + 0.03 * vapor;
      b.core.scale.set(coreR, coreR, b.len);
      const sheathR = 0.14 + (1 - hold) * 0.28 + flash * 0.10;
      b.sheath.scale.set(sheathR, sheathR, b.sheathLen || b.len);
      b.coreMat.uniforms.uTime.value = time;
      b.coreMat.uniforms.uOpacity.value = Math.max(hold, vapor * vapor * 0.55);
      b.sheathMat.uniforms.uTime.value = time;
      b.sheathMat.uniforms.uOpacity.value = hold * 0.9 + vapor * vapor * 0.25;
      b.helixMat.uniforms.uOpacity.value = Math.max(0, hold * 1.1 - 0.1) + vapor * 0.12;
      b.helixMat.uniforms.uWidth.value = 0.08 + 0.12 * hold;
    }
    for (let i = 0; i < PRISM_CAP; i++) {
      const p = this.prisms[i];
      if (!p.active) continue;
      p.crystalMat.uniforms.uTime.value = time;
      p.fieldMat.uniforms.uTime.value = time;
      p.fillMat.uniforms.uTime.value = time;
    }
    for (let i = 0; i < NOVA_CAP; i++) {
      const n = this.novas[i];
      if (!n.active) continue;
      n.coreMat.uniforms.uTime.value = time;
      n.haloMat.uniforms.uTime.value = time;
      n.ringA.rotation.set(1.1 + Math.sin(time * 1.3) * 0.2, time * 2.6, 0.35);
      n.ringB.rotation.set(-0.7, -time * 3.4, 1.2 + Math.cos(time * 1.7) * 0.25);
    }
    for (let i = 0; i < LANE_CAP; i++) {
      const l = this.lanes[i];
      if (!l.active) continue;
      l.life -= dt;
      if (l.life <= 0) {
        l.active = false;
        l.mesh.visible = false;
        continue;
      }
      const prog = 1 - l.life / l.maxLife;
      const u = l.mat.uniforms;
      u.uTime.value = time;
      u.uReveal.value = easeOutExpo(Math.min(1, prog / 0.38));
      u.uProgress.value = prog;
      u.uOpacity.value = Math.min(1, prog / 0.08) * (prog > 0.85 ? (1 - prog) / 0.15 : 1);
    }
    for (let i = 0; i < AURA_CAP; i++) {
      const a = this.auras[i];
      if (!a.active) continue;
      a.mat.uniforms.uTime.value = time;
      a.mat.uniforms.uFlash.value = Math.max(0, a.mat.uniforms.uFlash.value - dt * 3.0);
    }
    for (let i = 0; i < HALO_CAP; i++) {
      const h = this.halos[i];
      if (!h.active) continue;
      h.spin += dt * 1.9;
      h.group.rotation.set(Math.sin(time * 2.1) * 0.12, h.spin, Math.cos(time * 1.7) * 0.1);
    }
    for (let i = 0; i < BEACON_CAP; i++) {
      const b = this.beacons[i];
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        b.mesh.visible = false;
        continue;
      }
      const prog = 1 - b.life / b.maxLife;
      const shoot = easeOutExpo(Math.min(1, prog / 0.18));
      const r = b.radius * (0.6 + 0.4 * Math.sin(time * 30) * 0.15 + (prog < 0.12 ? (1 - prog / 0.12) * 0.9 : 0));
      b.mesh.scale.set(r, b.height * shoot, r);
      b.mat.uniforms.uTime.value = time;
      b.mat.uniforms.uLength.value = b.height;
      b.mat.uniforms.uOpacity.value = Math.min(1, prog / 0.05) * (prog > 0.75 ? (1 - prog) / 0.25 : 1);
    }
  }

  _resetKitPools() {
    for (const c of this.crests) this.releaseCrest(c);
    for (const r of this.railRigs) this.releaseRailRig(r);
    for (const b of this.railBeams) {
      b.active = false;
      b.core.visible = false;
      b.sheath.visible = false;
      b.helix.visible = false;
    }
    for (const p of this.prisms) this.releasePrism(p);
    for (const n of this.novas) this.releaseNova(n);
    for (const l of this.lanes) {
      l.active = false;
      l.mesh.visible = false;
    }
    for (const a of this.auras) this.releaseAura(a);
    for (const h of this.halos) this.releaseHalo(h);
    for (const b of this.beacons) {
      b.active = false;
      b.mesh.visible = false;
    }
  }

  _disposeKitPools() {
    this.unitBeamGeo.dispose();
    this.unitColumnGeo.dispose();
    this.crestGeo.dispose();
    this.crests.forEach((c) => c.mat.dispose());
    this.railRigs.forEach((r) => {
      r.laserMat.dispose();
      r.runes.forEach((k) => k.mat.dispose());
    });
    this.railBeams.forEach((b) => {
      b.coreMat.dispose();
      b.sheathMat.dispose();
      b.helixGeo.dispose();
      b.helixMat.dispose();
    });
    this.prismCrystalGeo.dispose();
    this.prismRingGeo.dispose();
    this.prisms.forEach((p) => {
      p.crystalMat.dispose();
      p.ringMat.dispose();
      p.fieldMat.dispose();
      p.fillMat.dispose();
    });
    this.novaSphereGeo.dispose();
    this.novaRingGeo.dispose();
    this.novas.forEach((n) => {
      n.coreMat.dispose();
      n.haloMat.dispose();
      n.ringMatA.dispose();
      n.ringMatB.dispose();
    });
    this.laneGeo.dispose();
    this.lanes.forEach((l) => l.mat.dispose());
    this.auras.forEach((a) => a.mat.dispose());
    this.haloTorusGeo.dispose();
    this.haloSpikeGeo.dispose();
    this.haloGemGeo.dispose();
    this.halos.forEach((h) => h.mat.dispose());
    this.beacons.forEach((b) => b.mat.dispose());
  }

  // ---------------------------------------------------------------- crests
  /** Claim a pooled crescent crest (Stampede crest at scale 1, Iron Joust lance prow at ~0.6). */
  acquireCrest(colorHex, coreHex, edgeHex, scale = 1, withRibbons = true) {
    const c = firstInactive(this.crests);
    if (!c) return null;
    c.active = true;
    c.scale = scale;
    c.group.visible = true;
    c.group.scale.setScalar(scale);
    const u = c.mat.uniforms;
    u.uColor.value.setHex(colorHex);
    u.uCore.value.setHex(coreHex);
    u.uEdge.value.setHex(edgeHex);
    u.uOpacity.value = 0;
    u.uSeed.value = Math.random() * 10;
    c.ribbonL = withRibbons ? this.beginRibbon(coreHex, colorHex, 0.5 * scale + 0.1, 0.5) : -1;
    c.ribbonR = withRibbons ? this.beginRibbon(coreHex, colorHex, 0.5 * scale + 0.1, 0.5) : -1;
    return c;
  }

  updateCrest(c, x, y, z, yaw, opacity) {
    if (!c || !c.active) return;
    c.group.position.set(x, y, z);
    c.group.rotation.set(0, yaw, 0);
    c.mat.uniforms.uOpacity.value = opacity;
    if (c.ribbonL >= 0 || c.ribbonR >= 0) {
      const s = c.scale;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const rx = -fz;
      const rz = fx;
      const ty = y + 0.62 * s;
      this.pushRibbonPoint(c.ribbonL, x + rx * 0.95 * s - fx * 0.5 * s, ty, z + rz * 0.95 * s - fz * 0.5 * s);
      this.pushRibbonPoint(c.ribbonR, x - rx * 0.95 * s - fx * 0.5 * s, ty, z - rz * 0.95 * s - fz * 0.5 * s);
    }
  }

  releaseCrest(c) {
    if (!c) return;
    if (c.ribbonL >= 0) this.endRibbon(c.ribbonL);
    if (c.ribbonR >= 0) this.endRibbon(c.ribbonR);
    c.ribbonL = -1;
    c.ribbonR = -1;
    c.active = false;
    c.group.visible = false;
  }

  // ------------------------------------------------------------- rail rigs
  acquireRailRig(colorHex, accentHex) {
    const r = firstInactive(this.railRigs);
    if (!r) return null;
    r.active = true;
    r.laser.visible = true;
    r.laserMat.uniforms.uColor.value.setHex(colorHex);
    r.laserMat.uniforms.uCore.value.setHex(0xffffff);
    for (let k = 0; k < 3; k++) {
      const rn = r.runes[k];
      rn.mesh.visible = true;
      rn.mat.uniforms.uColor.value.setHex(colorHex);
      rn.mat.uniforms.uColor2.value.setHex(accentHex);
      rn.mat.uniforms.uOpacity.value = 0;
      rn.mat.uniforms.uFlash.value = 0;
    }
    return r;
  }

  /** Muzzle (mx..), unit aim dir (dx..), laser length, charge 0..1. */
  updateRailRig(r, mx, my, mz, dx, dy, dz, len, charge) {
    if (!r || !r.active) return;
    const flick = 0.82 + 0.18 * Math.sin(this.time * 55);
    r.laser.position.set(mx, my, mz);
    _tmpVec.set(mx + dx, my + dy, mz + dz);
    r.laser.lookAt(_tmpVec);
    const lr = 0.014 + charge * 0.03;
    r.laser.scale.set(lr, lr, Math.max(0.5, len));
    r.laserMat.uniforms.uIntensity.value = (0.7 + charge * 1.9) * flick;
    r.laserMat.uniforms.uOpacity.value = 1;
    r.laserMat.uniforms.uLength.value = len;
    for (let k = 0; k < 3; k++) {
      const rn = r.runes[k];
      const d = 0.55 + k * 0.42 - charge * k * 0.12;
      const px = mx + dx * d;
      const py = my + dy * d;
      const pz = mz + dz * d;
      rn.mesh.position.set(px, py, pz);
      _tmpVec.set(px + dx, py + dy, pz + dz);
      rn.mesh.lookAt(_tmpVec);
      rn.mesh.scale.setScalar((0.42 - k * 0.07) * (1.5 - charge * 0.6));
      rn.mat.uniforms.uOpacity.value = Math.min(1, charge * 2.4 + 0.15);
      rn.mat.uniforms.uFlash.value = charge * charge * 0.9;
    }
  }

  releaseRailRig(r) {
    if (!r) return;
    r.active = false;
    r.laser.visible = false;
    for (let k = 0; k < 3; k++) r.runes[k].mesh.visible = false;
  }

  /**
   * ASTRAL RAIL impact beat: monumental HDR plasma core + electric sheath + spiralling helix,
   * 4 staggered shockwave rings along the beam, sparks/motes along the path, muzzle & end flashes,
   * end scorch. Lingers as an ionized vapour line for ~1.6s.
   */
  spawnAstralRail(x1, y1, z1, x2, y2, z2, colorHex = 0x7df9ff, accentHex = 0xffffff) {
    let b = firstInactive(this.railBeams);
    if (!b) b = lowestLife(this.railBeams);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dz = z2 - z1;
    const len = Math.max(0.5, Math.hypot(dx, dy, dz));
    const nx = dx / len;
    const ny = dy / len;
    const nz = dz / len;
    b.active = true;
    b.len = len;
    b.maxLife = 1.6;
    b.life = 1.6;
    _tmpVec.set(x2, y2, z2);
    b.core.position.set(x1, y1, z1);
    b.core.lookAt(_tmpVec);
    // Sheath opens 0.55u further downrange so the 1P near plane never sits inside the cylinder
    const sheathLen = Math.max(0.5, len - 0.55);
    b.sheathLen = sheathLen;
    b.sheath.position.set(x1 + nx * 0.55, y1 + ny * 0.55, z1 + nz * 0.55);
    b.sheath.lookAt(_tmpVec);
    b.core.visible = true;
    b.sheath.visible = true;
    b.coreMat.uniforms.uColor.value.setHex(colorHex);
    b.coreMat.uniforms.uCore.value.setHex(0xffffff);
    b.coreMat.uniforms.uLength.value = len;
    b.sheathMat.uniforms.uColor.value.setHex(colorHex);
    b.sheathMat.uniforms.uLength.value = sheathLen;
    b.core.scale.set(0.2, 0.2, len);
    b.sheath.scale.set(0.2, 0.2, sheathLen);
    // Helix basis (u, w) perpendicular to the beam
    let ux = -nz;
    let uy = 0;
    let uz = nx;
    let ul = Math.hypot(ux, uy, uz);
    if (ul < 1e-3) { ux = 1; uy = 0; uz = 0; ul = 1; }
    ux /= ul; uy /= ul; uz /= ul;
    const wx = ny * uz - nz * uy;
    const wy = nz * ux - nx * uz;
    const wz = nx * uy - ny * ux;
    const n = RAIL_HELIX_POINTS;
    const turns = n / 7;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const a = t * turns * Math.PI * 2;
      const r = 0.3 * (0.65 + 0.35 * Math.sin(t * 9.0));
      const ca = Math.cos(a) * r;
      const sa = Math.sin(a) * r;
      b.pts[i * 3] = x1 + dx * t + ux * ca + wx * sa;
      b.pts[i * 3 + 1] = y1 + dy * t + uy * ca + wy * sa;
      b.pts[i * 3 + 2] = z1 + dz * t + uz * ca + wz * sa;
    }
    writeStripGeometry(b.helixGeo, b.pts, n);
    b.helix.visible = true;
    b.helixMat.uniforms.uEdge.value.setHex(accentHex);
    b.helixMat.uniforms.uWidth.value = 0.2;
    b.helixMat.uniforms.uOpacity.value = 1;

    // 4 staggered shockwave rings punched along the beam axis
    _tmpVec2.set(nx, ny, nz);
    const ringSpan = Math.min(len, 18);
    for (let k = 0; k < 4; k++) {
      const d = 1.15 + (k / 3) * (ringSpan - 1.65);
      this.spawnRingFx(RING_MODE.SONIC, x1 + nx * d, y1 + ny * d, z1 + nz * d, 1.1 + k * 0.28, 0.32 + k * 0.07, colorHex, 0xffffff, { normal: _tmpVec2 });
    }
    // Rising rune motes + sparks along the path, heavy impact burst at the end
    const steps = Math.min(7, Math.ceil(len / 3));
    for (let k = 1; k <= steps; k++) {
      const t = k / (steps + 1);
      this.spawnGlyphMotes(x1 + dx * t, y1 + dy * t - 0.2, z1 + dz * t, 3, colorHex, {
        mode: 'rise', radius: 0.35, height: 0.3, life: 1.3, size: 0.2, intensity: 1.6, speed: 0.9, accentHex
      });
    }
    this.spawnDirectionalSparks(x2, y2, z2, colorHex, 22, 9.5, -nx, -ny + 0.4, -nz, 0.8, { gravity: 10, scale: 1.0, life: 0.42, boost: 1.8 });
    this.spawnSparks(x2, y2, z2, 0xffffff, 10, 6, { gravity: 8, scale: 0.8, life: 0.3 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x2, y2, z2, 2.2, 0.38, colorHex, 0xffffff, { normal: _tmpVec2, thickness: 1.2 });
    this.spawnFlashLight(x1 + nx * 1.2, y1 + ny * 1.2, z1 + nz * 1.2, colorHex, 18, 14, 0.32);
    this.spawnFlashLight(x2 - nx * 0.4, y2 - ny * 0.4, z2 - nz * 0.4, 0xe8ffff, 16, 11, 0.3);
    // Muzzle blast: implode-pop + sonic ring at the barrel
    this.spawnRingFx(RING_MODE.SONIC, x1 + nx * 0.5, y1 + ny * 0.5, z1 + nz * 0.5, 1.7, 0.26, 0xffffff, colorHex, { normal: _tmpVec2 });
  }

  // ------------------------------------------------------------- prism
  acquirePrism(colorHex, accentHex, radius) {
    const p = firstInactive(this.prisms);
    if (!p) return null;
    p.active = true;
    p.group.visible = true;
    p.crystalMat.uniforms.uColor.value.setHex(colorHex);
    p.crystalMat.uniforms.uAccent.value.setHex(accentHex);
    p.ringMat.color.setHex(colorHex).multiplyScalar(1.8);
    const fu = p.fieldMat.uniforms;
    fu.uColor.value.setHex(colorHex);
    fu.uColor2.value.setHex(accentHex);
    fu.uSeed.value = 0.25;
    fu.uFlash.value = 1;
    const fl = p.fillMat.uniforms;
    fl.uColor.value.setHex(colorHex);
    fl.uColor2.value.setHex(accentHex);
    fl.uProgress.value = 0;
    p.field.scale.setScalar(radius);
    p.fill.scale.setScalar(radius);
    return p;
  }

  /** fade 0..1 (life envelope), pulse 0..1 (hit/zap flash), snaring = enemy inside the field. */
  updatePrism(p, x, gy, z, fade, pulse, snaring, dt) {
    if (!p || !p.active) return;
    p.group.position.set(x, gy, z);
    const bob = Math.sin(this.time * 2.6) * 0.07;
    p.crystal.position.y = 1.05 + bob;
    p.crystal.rotation.y += dt * (snaring ? 5.5 : 2.2);
    p.ring.position.y = 1.05 + bob;
    p.ring2.position.y = 1.05 + bob;
    p.ring.rotation.set(1.2 + Math.sin(this.time * 1.7) * 0.3, this.time * 2.4, 0);
    p.ring2.rotation.set(-0.6, -this.time * 3.1, 0.9);
    p.crystalMat.uniforms.uOpacity.value = fade;
    p.crystalMat.uniforms.uPulse.value = pulse;
    p.ringMat.opacity = fade;
    const fu = p.fieldMat.uniforms;
    fu.uOpacity.value = fade * (snaring ? 1 : 0.8);
    fu.uFlash.value = Math.max(fu.uFlash.value - dt * 2.5, snaring ? 0.35 + 0.25 * Math.sin(this.time * 14) : 0, pulse);
    const fl = p.fillMat.uniforms;
    fl.uOpacity.value = fade * (snaring ? 0.85 : 0.4);
    fl.uProgress.value = snaring ? 0.75 : 0.25;
    fl.uFlash.value = 0;
  }

  releasePrism(p) {
    if (!p) return;
    p.active = false;
    p.group.visible = false;
  }

  // ------------------------------------------------------------- supernova orb
  acquireNova(teamAccentHex = 0xffd060) {
    const n = firstInactive(this.novas);
    if (!n) return null;
    n.active = true;
    n.group.visible = true;
    n.ringMatA.color.setHex(0x4ef6ff).multiplyScalar(2.2);
    n.ringMatB.color.setHex(teamAccentHex).multiplyScalar(2.0);
    n.coreMat.uniforms.uOpacity.value = 0;
    n.haloMat.uniforms.uOpacity.value = 0;
    n.group.scale.setScalar(0.01);
    return n;
  }

  updateNova(n, x, y, z, scale, charge, opacity) {
    if (!n || !n.active) return;
    n.group.position.set(x, y, z);
    const pulse = 1 + Math.sin(this.time * 19) * 0.04;
    n.group.scale.setScalar(Math.max(0.01, scale * pulse));
    n.coreMat.uniforms.uCharge.value = charge;
    n.coreMat.uniforms.uOpacity.value = opacity;
    n.haloMat.uniforms.uOpacity.value = opacity * (0.6 + charge * 0.4);
    n.ringMatA.opacity = opacity;
    n.ringMatB.opacity = opacity * 0.9;
  }

  releaseNova(n) {
    if (!n) return;
    n.active = false;
    n.group.visible = false;
  }

  // ------------------------------------------------------------- lanes / auras / halos / beacons
  spawnLaneTelegraph(x, y, z, yaw, length, width, duration, colorHex, color2Hex) {
    let l = firstInactive(this.lanes);
    if (!l) l = lowestLife(this.lanes);
    l.active = true;
    l.mesh.visible = true;
    l.mesh.position.set(x, y, z);
    l.mesh.rotation.set(0, yaw, 0);
    l.mesh.scale.set(width, 1, length);
    l.maxLife = duration;
    l.life = duration;
    const u = l.mat.uniforms;
    u.uColor.value.setHex(colorHex);
    u.uColor2.value.setHex(color2Hex);
    u.uReveal.value = 0;
    u.uOpacity.value = 0;
    u.uProgress.value = 0;
  }

  acquireAura(colorHex, color2Hex, radius, seed = 0) {
    const a = firstInactive(this.auras);
    if (!a) return null;
    a.active = true;
    a.radius = radius;
    a.mesh.visible = true;
    a.mesh.scale.setScalar(radius);
    const u = a.mat.uniforms;
    u.uColor.value.setHex(colorHex);
    u.uColor2.value.setHex(color2Hex);
    u.uSeed.value = seed;
    u.uFlash.value = 1;
    u.uOpacity.value = 0;
    return a;
  }

  updateAura(a, x, y, z, intensity, scaleMul = 1) {
    if (!a || !a.active) return;
    a.mesh.position.set(x, y + 0.06, z);
    a.mesh.scale.setScalar(a.radius * scaleMul);
    a.mat.uniforms.uOpacity.value = intensity;
  }

  flashAura(a, amount = 1) {
    if (a && a.active) a.mat.uniforms.uFlash.value = Math.max(a.mat.uniforms.uFlash.value, amount);
  }

  releaseAura(a) {
    if (!a) return;
    a.active = false;
    a.mesh.visible = false;
  }

  acquireHalo(colorHex) {
    const h = firstInactive(this.halos);
    if (!h) return null;
    h.active = true;
    h.group.visible = true;
    h.mat.color.setHex(colorHex).multiplyScalar(2.3);
    h.mat.opacity = 0;
    return h;
  }

  updateHalo(h, x, y, z, intensity) {
    if (!h || !h.active) return;
    h.group.position.set(x, y + Math.sin(this.time * 3.2) * 0.05, z);
    h.mat.opacity = intensity;
    const s = 0.85 + 0.15 * intensity;
    h.group.scale.setScalar(s);
  }

  releaseHalo(h) {
    if (!h) return;
    h.active = false;
    h.group.visible = false;
  }

  spawnBeacon(x, y, z, height, radius, duration, colorHex, coreHex = 0xffffff) {
    let b = firstInactive(this.beacons);
    if (!b) b = lowestLife(this.beacons);
    b.active = true;
    b.mesh.visible = true;
    b.mesh.position.set(x, y, z);
    b.mesh.scale.set(radius, 0.01, radius);
    b.height = height;
    b.radius = radius;
    b.maxLife = duration;
    b.life = duration;
    b.mat.uniforms.uColor.value.setHex(colorHex);
    b.mat.uniforms.uCore.value.setHex(coreHex);
    b.mat.uniforms.uOpacity.value = 0;
  }

  // =========================================================================
  // Ability one-shot spawners (compose pooled primitives; LIGHT_CAP = 4 respected)
  // =========================================================================

  // ---- PAWN – Promotion Surge ----
  spawnSurgeCast(x, y, z, height, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.07, z, 2.6, 0.42, 0xffd060, team.primary, { thickness: 1.2 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.1, z, 1.5, 0.3, team.primary, 0xffffff, { thickness: 0.8 });
    // Rising energy chevron sparks + promotion glyphs
    this.spawnDirectionalSparks(x, y + 0.2, z, 0xffd060, 18, 8.5, 0, 1, 0, 0.35, { gravity: 4, scale: 0.9, life: 0.48, boost: 1.9 });
    this.spawnGlyphMotes(x, y + 0.1, z, 14, 0xffd060, {
      mode: 'swirlUp', radius: 0.7, height: height * 0.9, life: 0.9, size: 0.18, intensity: 1.7, glyph: 15, speed: 2.4,
      accentHex: team.primary
    });
    this.spawnCrownFlash(x, y + height + 0.45, z, 1.6, 0.75);
  }

  spawnSurgeTrail(x, y, z, color) {
    const team = getTeamColors(color);
    this.spawnSparks(x, y + 0.25, z, (Math.random() < 0.5 ? 0xffd060 : team.primary), 2, 1.6, { gravity: -1.5, scale: 0.55, life: 0.4 });
  }

  spawnSurgeEnd(x, y, z, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.IMPLODE, x, y + 0.08, z, 1.1, 0.24, 0xffd060, team.primary);
    this.spawnSparks(x, y + 0.5, z, 0xffd060, 6, 2.2, { gravity: 6, scale: 0.5, life: 0.3 });
  }

  // ---- KNIGHT – Iron Joust ----
  spawnJoustCharge(x, y, z, yaw, color) {
    const team = getTeamColors(color);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    this.spawnImplosion(x + fx * 0.9, y + 0.9, z + fz * 0.9, 0xffb347, 14, 1.2);
    this.spawnRingFx(RING_MODE.TELEGRAPH, x, y + 0.05, z, 1.05, 0.16, 0xffa64d, team.primary);
    _tmpVec2.set(fx, 0, fz);
    this.spawnRingFx(RING_MODE.IMPLODE, x + fx * 0.8, y + 0.9, z + fz * 0.8, 1.0, 0.16, 0xffc66d, 0xffffff, { normal: _tmpVec2 });
  }

  spawnJoustWake(x, y, z, dirX, dirZ, color, withSkid) {
    const team = getTeamColors(color);
    const rx = -dirZ;
    const rz = dirX;
    this.spawnDirectionalSparks(x + rx * 0.35, y + 0.08, z + rz * 0.35, 0xffb347, 3, 5, -dirX, 0.5, -dirZ, 0.5, { gravity: 12, scale: 0.6, life: 0.26 });
    this.spawnDirectionalSparks(x - rx * 0.35, y + 0.08, z - rz * 0.35, team.primary, 3, 5, -dirX, 0.5, -dirZ, 0.5, { gravity: 12, scale: 0.6, life: 0.26 });
    if (withSkid) this.spawnSkidMark(x - dirX * 0.4, y + 0.026, z - dirZ * 0.4, dirX, dirZ, 1.3, 0.62, 2.2);
    this.spawnRollingSmoke(x - dirX * 0.3, y + 0.18, z - dirZ * 0.3, 1, {
      colorHex: 0xc2b299, radius: 0.2, size0: 0.3, size1: 1.0, life: 0.6, alpha: 0.42,
      rise: 0.3, spread: 0.7, swirl: 0.3, heightJitter: 0.1, fadeOut: 0.6
    });
  }

  spawnJoustImpact(x, y, z, dirX, dirZ, color) {
    const team = getTeamColors(color);
    _tmpVec2.set(dirX, 0, dirZ);
    this.spawnRingFx(RING_MODE.SONIC, x, y, z, 1.9, 0.3, 0xffc66d, 0xffffff, { normal: _tmpVec2 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y - 0.75, z, 2.4, 0.4, 0xffa64d, team.accent, { thickness: 1.1 });
    this.spawnDirectionalSparks(x, y, z, 0xffe2b8, 26, 10, dirX, 0.35, dirZ, 0.9, { gravity: 14, scale: 1.0, life: 0.4, boost: 1.9 });
    this.spawnSparks(x, y, z, team.primary, 10, 6, { gravity: 12, scale: 0.8, life: 0.32 });
    this.spawnDebris(x, y, z, 0x9c9a98, 6, 5.5, { scale: 0.5, life: 0.7, accentHex: 0x6e6a66 });
    this.spawnFlashLight(x, y, z, 0xffb347, 14, 9, 0.22);
  }

  spawnJoustBrake(x, y, z, dirX, dirZ) {
    this.spawnRollingSmoke(x + dirX * 0.3, y + 0.22, z + dirZ * 0.3, 5, {
      colorHex: 0xc9bba2, radius: 0.4, size0: 0.35, size1: 1.4, life: 0.9, alpha: 0.48,
      rise: 0.35, spread: 1.5, swirl: 0.3, heightJitter: 0.15, fadeOut: 0.6
    });
    this.spawnGlyphMotes(x, y + 0.2, z, 8, 0xff9a3c, {
      mode: 'burst', radius: 0.3, height: 0.4, life: 0.8, size: 0.1, intensity: 1.4, glyph: 15, speed: 2.6
    });
  }

  // ---- KNIGHT – Stampede Cataclysm ----
  spawnStampedeWindup(x, y, z, yaw, height, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.TELEGRAPH, x, y + 0.05, z, 1.6, 0.47, 0xffa64d, 0xff3b1f);
    this.spawnImplosion(x, y + height * 0.6, z, 0xffb347, 22, 1.8);
    this.spawnGlyphMotes(x, y + 0.1, z, 18, 0xffb347, {
      mode: 'converge', radius: 1.4, height: height, life: 0.5, size: 0.22, intensity: 1.9, glyph: 15, accentHex: team.primary
    });
    this.spawnCrownFlash(x, y + height + 0.5, z, 1.9, 0.6);
  }

  spawnStampedeRelease(x, y, z, yaw, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.08, z, 3.4, 0.5, 0xffa64d, 0xfff1c8, { thickness: 1.4 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.12, z, 2.1, 0.34, team.primary, team.accent, { thickness: 0.9 });
    this.spawnDirectionalSparks(x, y + 0.6, z, 0xffc66d, 24, 11, Math.sin(yaw), 0.3, Math.cos(yaw), 0.55, { gravity: 10, scale: 1.0, life: 0.4, boost: 1.9 });
    if (y > -0.4) this.spawnTileChunks(x, y, z, 1.2, 8, 0.8);
    this.spawnFlashLight(x, y + 1.0, z, 0xffa64d, 16, 13, 0.32);
  }

  /** Galloping burst under a crest: board tiles, dust, embers. */
  spawnStampedeGallop(x, y, z, yaw, onBoard) {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    if (onBoard) this.spawnTileChunks(x, y, z, 0.6, 3, 0.65);
    this.spawnRollingSmoke(x - fx * 0.4, y + 0.25, z - fz * 0.4, 2, {
      colorHex: 0xbfae94, radius: 0.5, size0: 0.4, size1: 1.5, life: 0.95, alpha: 0.5,
      rise: 0.5, spread: 1.4, swirl: 0.3, heightJitter: 0.2, fadeOut: 0.6
    });
    this.spawnGlyphMotes(x, y + 0.15, z, 3, 0xff8a3a, {
      mode: 'rise', radius: 0.7, height: 0.3, life: 1.6, size: 0.11, intensity: 1.3, glyph: 15, speed: 1.2,
      accentHex: 0xffd27a
    });
  }

  /** Follow-through: scorched hoof-track pair + drifting ember haze. */
  spawnHoofTrack(x, y, z, yaw) {
    const rx = -Math.cos(yaw);
    const rz = Math.sin(yaw);
    this.spawnDecal(x + rx * 0.28, y + 0.027, z + rz * 0.28, 'scorch', 0.42, 4.0);
    this.spawnDecal(x - rx * 0.28, y + 0.027, z - rz * 0.28, 'scorch', 0.42, 4.0);
  }

  spawnStampedeHit(x, y, z, dirX, dirZ, color) {
    this.spawnJoustImpact(x, y, z, dirX, dirZ, color);
    this.spawnGlyphMotes(x, y, z, 10, 0xffb347, {
      mode: 'burst', radius: 0.4, height: 0.6, life: 0.7, size: 0.14, intensity: 1.6, glyph: 15, speed: 3.6
    });
  }

  // ---- BISHOP – Prism Snare ----
  spawnPrismAnchor(x, y, z, radius, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.07, z, radius * 1.15, 0.42, 0x7df9ff, 0xb48cff, { thickness: 1.0 });
    this.spawnRingFx(RING_MODE.LOCK_RING, x, y + 1.8, z, radius, 0.6, 0x7df9ff, team.primary, { y1: y + 0.06, descend: 0.24, radius0: radius * 0.4, seed: 0.6 });
    this.spawnSparks(x, y + 1.0, z, 0x9efaff, 16, 6.5, { gravity: 8, scale: 0.85, life: 0.36 });
    this.spawnGlyphMotes(x, y + 0.1, z, 12, 0x7df9ff, {
      mode: 'swirlUp', radius: radius * 0.6, height: 1.4, life: 0.9, size: 0.24, intensity: 1.7, speed: 1.8, accentHex: 0xb48cff
    });
    this.spawnDecal(x, y + 0.03, z, 'blink', radius * 2.1, 5.0, { spinSpeed: 0.6 });
    this.spawnFlashLight(x, y + 1.1, z, 0x7df9ff, 10, 9, 0.26);
  }

  spawnPrismZap(x1, y1, z1, x2, y2, z2) {
    this.spawnTetherBolt(x1, y1, z1, x2, y2, z2, 0x7df9ff, 0xb48cff, 0.32, 0.34);
    this.spawnGlyphMotes(x2, y2 - 0.3, z2, 10, 0x9efaff, {
      mode: 'burst', radius: 0.3, height: 0.8, life: 0.6, size: 0.22, intensity: 1.8, speed: 3.0, accentHex: 0xb48cff
    });
    this.spawnSparks(x2, y2, z2, 0x9efaff, 12, 6, { gravity: 8, scale: 0.8, life: 0.3 });
    this.spawnFlashLight(x2, y2, z2, 0x9efaff, 9, 7, 0.2);
  }

  spawnPrismShatter(x, y, z, destroyed) {
    this.spawnHexShards(x, y, z, destroyed ? 18 : 12, 0x7df9ff, {
      sphere: true, radius: 0.3, speed: destroyed ? 5 : 3.2, up: 2.2, life: 0.9, scale: 0.5, gravity: 9,
      accentHex: 0xb48cff, floorY: y - 1.05
    });
    this.spawnGlyphMotes(x, y - 0.4, z, 12, 0x7df9ff, {
      mode: 'rise', radius: 0.6, height: 0.8, life: 1.1, size: 0.2, intensity: 1.5, speed: 1.6, accentHex: 0xb48cff
    });
    this.spawnSparks(x, y, z, 0x9efaff, destroyed ? 18 : 10, destroyed ? 7 : 4, { gravity: 8, scale: 0.8, life: 0.34 });
  }

  /** Cyan slow-edge shimmer on a snared victim (light, periodic). */
  spawnSnareShimmer(x, y, z, height) {
    this.spawnGlyphMotes(x, y + 0.1, z, 2, 0x7df9ff, {
      mode: 'swirlUp', radius: 0.55, height: height * 0.7, life: 0.55, size: 0.15, intensity: 1.3, speed: 1.2, accentHex: 0xb48cff
    });
  }

  // ---- BISHOP – Astral Rail charge crackle ----
  spawnRailChargeSpark(x, y, z, dirX, dirY, dirZ) {
    this.spawnImplosion(x, y, z, 0x9efaff, 5, 0.7);
    if (Math.random() < 0.5) {
      this.spawnTetherBolt(x - dirX * 0.4, y - dirY * 0.4 + (Math.random() - 0.5) * 0.4, z - dirZ * 0.4,
        x + dirX * 0.5, y + dirY * 0.5, z + dirZ * 0.5, 0x9efaff, 0xffffff, 0.08, 0.12);
    }
  }

  // ---- ROOK – Siege Mortar ----
  spawnMortarLaunch(x, y, z, dirX, dirY, dirZ) {
    this.spawnDirectionalSparks(x, y, z, 0xffb050, 12, 8, dirX, dirY, dirZ, 0.35, { gravity: 10, scale: 0.85, life: 0.3 });
    this.spawnRollingSmoke(x, y, z, 4, {
      colorHex: 0x6a6460, radius: 0.25, size0: 0.35, size1: 1.4, life: 1.1, alpha: 0.55,
      rise: 0.5, spread: 0.9, swirl: 0.3, heightJitter: 0.15, fadeOut: 0.6
    });
    this.spawnFlashLight(x, y, z, 0xffa040, 9, 7, 0.14);
  }

  /** Mortar / artillery detonation: towering flame-spark geyser, fireball, rings, crater, smoke. */
  spawnSiegeBlast(x, y, z, radius, groundY, color, big = true) {
    const team = getTeamColors(color);
    this.spawnExplosion(x, y, z, radius, 0xff6b35, groundY);
    const gy = groundY !== null ? groundY : y;
    // Vertical geyser
    this.spawnDirectionalSparks(x, gy + 0.2, z, 0xffc070, big ? 26 : 16, big ? 13 : 10, 0, 1, 0, 0.22, { gravity: 14, scale: 1.15, life: 0.6, boost: 2.0 });
    this.spawnDirectionalSparks(x, gy + 0.2, z, team.primary, 8, 9, 0, 1, 0, 0.4, { gravity: 12, scale: 0.8, life: 0.45 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, gy + 0.09, z, radius * 1.35, 0.46, 0xff8c42, 0xfff1c8, { thickness: 1.3 });
    this.spawnCrackDecal(x, gy + 0.03, z, radius * 1.1, 4.5, 1.4);
    if (gy > -0.4) this.spawnTileChunks(x, gy, z, radius * 0.4, big ? 8 : 5, 0.9);
    this.spawnHeatShimmer(x, gy + 1.0, z, radius * 1.2, 1.3);
    this.spawnRollingSmoke(x, gy + 0.6, z, big ? 6 : 4, {
      colorHex: 0x4d4746, radius: radius * 0.45, size0: 0.7, size1: 2.3, life: 2.2, alpha: 0.55,
      rise: 0.45, spread: 1.6, swirl: 0.35, fadeOut: 0.55, heightJitter: 0.6
    });
    this.spawnGlyphMotes(x, gy + 0.2, z, 10, 0xff8a3a, {
      mode: 'rise', radius: radius * 0.5, height: 0.5, life: 1.8, size: 0.11, intensity: 1.3, glyph: 15, speed: 1.0, accentHex: 0xffd27a
    });
  }

  // ---- ROOK – Bastion Overdrive ----
  spawnSiegeZone(x, y, z, radius, duration, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.LOCK_RING, x, y + 0.06, z, radius, duration, 0xff6a3a, team.primary, { seed: 0.3 });
    this.spawnRingFx(RING_MODE.TELEGRAPH, x, y + 0.05, z, radius, duration, 0xff5a30, 0xff2a1a);
    this.spawnBeacon(x, y, z, 22, 0.32, Math.min(1.6, duration), 0xff6a3a, 0xfff1c8);
    this.spawnSparks(x, y + 0.3, z, 0xff8c42, 12, 6, { gravity: 8, scale: 0.8, life: 0.36 });
  }

  spawnBastionCast(x, y, z, height, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.07, z, 2.8, 0.42, team.primary, 0xfff1c8, { thickness: 1.3 });
    this.spawnHexShards(x, y + height * 0.5, z, 10, team.primary, {
      sphere: true, radius: 0.9, speed: -1.2, up: 1.6, life: 0.7, scale: 0.6, gravity: 2, accentHex: team.accent, floorY: y
    });
    this.spawnGlyphMotes(x, y + 0.1, z, 14, team.primary, {
      mode: 'swirlUp', radius: 0.9, height: height, life: 1.0, size: 0.17, intensity: 1.6, glyph: 15, speed: 1.8, accentHex: 0xff8c42
    });
  }

  // ---- QUEEN – Omni-Step ----
  spawnOmniStepBurst(type, color, x, y, z, yaw, dirX, dirZ, height) {
    const team = getTeamColors(color);
    this.spawnPieceShell(SHELL_MODE.SMEAR, type, x, y, z, yaw, 0xffd060, team.primary, 0.42, {
      dirX, dirZ, stretch: 1.0, opacity: 0.9
    });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.07, z, 1.9, 0.34, 0xffd060, team.primary, { thickness: 0.9 });
    _tmpVec2.set(dirX, 0, dirZ);
    this.spawnRingFx(RING_MODE.SONIC, x + dirX * 0.5, y + height * 0.5, z + dirZ * 0.5, 1.2, 0.26, team.primary, 0xffffff, { normal: _tmpVec2 });
    this.spawnDirectionalSparks(x, y + 0.3, z, 0xffd060, 14, 6.5, -dirX, 0.4, -dirZ, 0.6, { gravity: 10, scale: 0.8, life: 0.32 });
  }

  spawnOmniLand(x, y, z, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.07, z, 1.6, 0.32, 0xffd060, team.accent, { thickness: 0.8 });
    this.spawnSparks(x, y + 0.2, z, 0xffd060, 10, 4.5, { gravity: 10, scale: 0.7, life: 0.3 });
    this.spawnDirectionalSparks(x, y + 1.1, z, 0xffc070, 6, 4, 0.3, 1, 0.2, 0.6, { gravity: 14, scale: 0.55, life: 0.4 });
  }

  // ---- QUEEN – Monarch Overdrive ----
  spawnOverdriveIgnite(x, y, z, height, color) {
    const team = getTeamColors(color);
    this.spawnCrownFlash(x, y + height + 0.8, z, 3.0, 1.0);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.08, z, 3.0, 0.46, 0xffd060, team.primary, { thickness: 1.3 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + height * 0.55, z, 2.2, 0.36, team.primary, 0xffffff, { thickness: 0.8 });
    this.spawnGlyphMotes(x, y + 0.1, z, 22, 0xffd060, {
      mode: 'swirlUp', radius: 0.95, height: height * 1.1, life: 1.1, size: 0.16, intensity: 1.8, glyph: 15, speed: 2.4,
      accentHex: team.primary
    });
    this.spawnSparks(x, y + height * 0.6, z, 0xffe08a, 20, 7.5, { gravity: 6, scale: 0.9, life: 0.45 });
  }

  /** Every-5th-shot golden-crimson micro-explosion. */
  spawnMicroBlast(x, y, z, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y, z, 1.25, 0.24, 0xffd060, team.primary, { thickness: 0.9, normal: _up });
    this.spawnSparks(x, y, z, 0xffc070, 10, 6.5, { gravity: 12, scale: 0.75, life: 0.28 });
    this.spawnSparks(x, y, z, team.primary, 4, 4.5, { gravity: 10, scale: 0.6, life: 0.24 });
    const fb = firstInactive(this.fireballs);
    if (fb) {
      fb.active = true;
      fb.mesh.visible = true;
      fb.mesh.position.set(x, y, z);
      fb.mesh.scale.setScalar(0.1);
      fb.maxRadius = 0.6;
      fb.maxLife = 0.22;
      fb.life = fb.maxLife;
      fb.mat.uniforms.uProgress.value = 0;
      fb.mat.uniforms.uCoreColor.value.setHex(0xffffff);
      fb.mat.uniforms.uMidColor.value.setHex(0xffd27a);
      fb.mat.uniforms.uEdgeColor.value.setHex(0xff3b2a);
    }
  }

  spawnOverdriveVent(x, y, z) {
    this.spawnRollingSmoke(x, y, z, 4, {
      colorHex: 0xd8d4cc, radius: 0.25, size0: 0.2, size1: 0.9, life: 1.2, alpha: 0.4,
      rise: 1.1, spread: 0.4, swirl: 0.5, heightJitter: 0.2, fadeOut: 0.6
    });
    this.spawnHeatShimmer(x, y + 0.4, z, 1.2, 1.1);
  }

  // ---- KING – Royal Decree ----
  spawnDecreeCharge(x, y, z, height, color) {
    const team = getTeamColors(color);
    this.spawnImplosion(x, y + height * 0.55, z, 0xffd060, 20, 2.2);
    this.spawnRingFx(RING_MODE.IMPLODE, x, y + 0.08, z, 2.4, 0.18, 0xffd060, team.accent);
  }

  spawnDecreeWave(x, y, z, radius, height, color) {
    const team = getTeamColors(color);
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + 0.08, z, radius * 1.05, 0.5, 0xffd060, 0x7efaff, { thickness: 1.5 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y + height * 0.55, z, radius * 0.95, 0.4, 0xffe08a, 0xffffff, { thickness: 0.9 });
    this.spawnRingFx(RING_MODE.LOCK_RING, x, y + 0.06, z, radius * 0.55, 1.2, 0xffd060, team.accent, { seed: 0.45 });
    this.spawnGlyphMotes(x, y + 0.1, z, 20, 0xffd060, {
      mode: 'rise', radius: radius * 0.6, height: 0.4, life: 1.5, size: 0.14, intensity: 1.6, glyph: 15, speed: 1.9,
      accentHex: 0x7efaff
    });
    this.spawnGlyphMotes(x, y + 0.6, z, 12, 0xffd060, {
      mode: 'burst', radius: 0.6, height: height * 0.6, life: 0.8, size: 0.24, intensity: 1.8, speed: 5.0, accentHex: team.accent
    });
    this.spawnSparks(x, y + height * 0.5, z, 0xffe08a, 18, 8.5, { gravity: 6, scale: 0.85, life: 0.4 });
    this.spawnDecal(x, y + 0.03, z, 'royal', radius * 1.2, 2.5, { spinSpeed: 0.5 });
    this.spawnFlashLight(x, y + 1.2, z, 0xffd060, 14, 12, 0.3);
  }

  /** A projectile vaporized by Royal Decree: crisp golden spark burst. */
  spawnVaporize(x, y, z) {
    this.spawnSparks(x, y, z, 0xffe08a, 10, 5.5, { gravity: 4, scale: 0.8, life: 0.32 });
    this.spawnRingFx(RING_MODE.IMPLODE, x, y, z, 0.7, 0.18, 0xffd060, 0xffffff, { normal: _up });
    this.spawnGlyphMotes(x, y, z, 4, 0xffd060, { mode: 'burst', radius: 0.15, height: 0.2, life: 0.5, size: 0.14, intensity: 1.6, glyph: 15, speed: 2.5 });
  }

  // ---- KING – Checkmate Supernova ----
  spawnNovaChargeMotes(x, y, z, color) {
    const team = getTeamColors(color);
    this.spawnGlyphMotes(x, y - 0.4, z, 4, 0xffd060, {
      mode: 'converge', radius: 1.2, height: 0.8, life: 0.35, size: 0.16, intensity: 2.0, glyph: 15, accentHex: 0x4ef6ff
    });
    this.spawnImplosion(x, y, z, Math.random() < 0.5 ? 0xffd060 : team.accent, 3, 1.3);
  }

  spawnNovaArc(x1, y1, z1, x2, y2, z2) {
    this.spawnTetherBolt(x1, y1, z1, x2, y2, z2, 0xffd060, 0x4ef6ff, 0.22, 0.3);
    this.spawnSparks(x2, y2, z2, 0xffe08a, 6, 4, { gravity: 8, scale: 0.6, life: 0.24 });
  }

  spawnNovaDetonation(x, y, z, radius, groundY, color) {
    const team = getTeamColors(color);
    const gy = groundY !== null ? groundY : y - 1;
    // Double-layer supernova fireball (outer golden-cyan + inner white-hot)
    const a = firstInactive(this.fireballs);
    if (a) {
      a.active = true;
      a.mesh.visible = true;
      a.mesh.position.set(x, y, z);
      a.mesh.scale.setScalar(0.3);
      a.maxRadius = radius * 0.95;
      a.maxLife = 0.6;
      a.life = a.maxLife;
      a.mat.uniforms.uProgress.value = 0;
      a.mat.uniforms.uCoreColor.value.setHex(0xffe8a0);
      a.mat.uniforms.uMidColor.value.setHex(0xffc23d);
      a.mat.uniforms.uEdgeColor.value.setHex(0x2aa8ff);
    }
    const b = firstInactive(this.fireballs);
    if (b) {
      b.active = true;
      b.mesh.visible = true;
      b.mesh.position.set(x, y, z);
      b.mesh.scale.setScalar(0.2);
      b.maxRadius = radius * 0.5;
      b.maxLife = 0.34;
      b.life = b.maxLife;
      b.mat.uniforms.uProgress.value = 0;
      b.mat.uniforms.uCoreColor.value.setHex(0xffffff);
      b.mat.uniforms.uMidColor.value.setHex(0xffd060);
      b.mat.uniforms.uEdgeColor.value.setHex(0x7efaff);
    }
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, gy + 0.09, z, radius * 1.6, 0.6, 0xffd060, 0x7efaff, { thickness: 1.8 });
    this.spawnRingFx(RING_MODE.SHOCKWAVE, x, y, z, radius * 1.2, 0.45, 0xffe08a, 0xffffff, { thickness: 1.0, normal: _up });
    this.spawnRingFx(RING_MODE.LOCK_RING, x, gy + 0.06, z, radius * 0.8, 2.6, 0xffd060, team.accent, { seed: 0.7 });
    this.spawnCrownFlash(x, y + 1.4, z, 3.6, 1.2);
    this.spawnShockwave(x, z, radius * 1.3, 0xffd060, 0.5, gy + 0.11);
    this.spawnHeatShimmer(x, y + 0.6, z, radius * 1.4, 1.5);
    this.spawnSparks(x, y, z, 0xffe08a, 30, 11, { gravity: 9, scale: 1.2, life: 0.55 });
    this.spawnDirectionalSparks(x, gy + 0.2, z, 0xffc23d, 22, 12, 0, 1, 0, 0.3, { gravity: 10, scale: 1.0, life: 0.7, boost: 2.0 });
    this.spawnGlyphMotes(x, gy + 0.2, z, 26, 0xffd060, {
      mode: 'rise', radius: radius * 0.6, height: 1.0, life: 3.0, size: 0.13, intensity: 1.5, glyph: 15, speed: 1.6,
      accentHex: 0x7efaff
    });
    this.spawnRollingSmoke(x, gy + 0.8, z, 8, {
      colorHex: 0x4a4236, radius: radius * 0.5, size0: 0.9, size1: 2.8, life: 2.8, alpha: 0.55,
      rise: 0.55, spread: 2.0, swirl: 0.4, fadeOut: 0.55, heightJitter: 0.8
    });
    this.spawnDecal(x, gy + 0.031, z, 'royal', radius * 1.3, 5.0, { spinSpeed: 0.25 });
    this.spawnDecal(x, gy + 0.029, z, 'scorch', radius * 1.5, 6.0);
    this.spawnCrackDecal(x, gy + 0.033, z, radius * 1.2, 6.0, 2.0);
    if (gy > -0.4) this.spawnTileChunks(x, gy, z, radius * 0.45, 12, 1.1);
    this.spawnFlashLight(x, y + 0.6, z, 0xffd060, 15, radius * 6, 0.5);
  }

  // -------------------------------------------------------------------------
  // Update
  // -------------------------------------------------------------------------
  update(dt, billboardCamera = null) {
    this.time += dt;

    // 1. Update sparks (skip O(1) when empty, clamp draw count to highest active index)
    if (this._hasSparks) {
      let sparkDirty = false;
      let maxIdx = -1;
      for (let i = 0; i < SPARK_CAP; i++) {
        const s = this.sparks[i];
        if (!s.active) continue;
        sparkDirty = true;
        s.life -= dt;
        if (s.life <= 0) {
          s.active = false;
          _dummy.position.set(0, -100, 0);
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          this.sparkMesh.setMatrixAt(i, _dummy.matrix);
          continue;
        }
        maxIdx = i;
        if (s.implode) {
          const pull = Math.min(1, dt * 13);
          s.x = THREE.MathUtils.lerp(s.x, s.tx, pull);
          s.y = THREE.MathUtils.lerp(s.y, s.ty, pull);
          s.z = THREE.MathUtils.lerp(s.z, s.tz, pull);
        } else {
          s.vy -= s.gravity * dt;
          s.x += s.vx * dt;
          s.y = Math.max(-17.95, s.y + s.vy * dt);
          s.z += s.vz * dt;
          s.vx *= s.drag;
          s.vz *= s.drag;
        }
        const frac = s.life / s.maxLife;
        _dummy.position.set(s.x, s.y, s.z);
        _dummy.rotation.set(s.life * 8, s.life * 6, 0);
        _dummy.scale.setScalar(s.scale * Math.max(0.05, frac));
        _dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.sparkMesh.count = maxIdx + 1;
      this.sparkMesh.visible = maxIdx >= 0;
      if (maxIdx < 0) this._hasSparks = false;
      if (sparkDirty) this.sparkMesh.instanceMatrix.needsUpdate = true;
    }

    // 2. Update smoke & dust puffs
    if (this._hasSmoke) {
      let smokeDirty = false;
      let maxIdx = -1;
      for (let i = 0; i < SMOKE_CAP; i++) {
        const m = this.smokes[i];
        if (!m.active) continue;
        smokeDirty = true;
        m.life -= dt;
        if (m.life <= 0) {
          m.active = false;
          _dummy.position.set(0, -100, 0);
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          this.smokeMesh.setMatrixAt(i, _dummy.matrix);
          continue;
        }
        maxIdx = i;
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        m.z += m.vz * dt;
        m.vx *= 0.94;
        m.vz *= 0.94;
        m.vy *= 0.97;
        const prog = 1 - m.life / m.maxLife;
        // Grow then taper out smoothly at end of life
        const env = prog < 0.75 ? 1.0 : (1 - prog) / 0.25;
        const sc = THREE.MathUtils.lerp(m.startScale, m.endScale, prog) * Math.max(0.05, env);
        _dummy.position.set(m.x, m.y, m.z);
        _dummy.rotation.set(prog * 2, prog * 1.5, 0);
        _dummy.scale.setScalar(sc);
        _dummy.updateMatrix();
        this.smokeMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.smokeMesh.count = maxIdx + 1;
      this.smokeMesh.visible = maxIdx >= 0;
      if (maxIdx < 0) this._hasSmoke = false;
      if (smokeDirty) this.smokeMesh.instanceMatrix.needsUpdate = true;
    }

    // 3. Update tumbling debris
    if (this._hasDebris) {
      let debrisDirty = false;
      let maxIdx = -1;
      for (let i = 0; i < DEBRIS_CAP; i++) {
        const d = this.debris[i];
        if (!d.active) continue;
        debrisDirty = true;
        d.life -= dt;
        if (d.life <= 0) {
          d.active = false;
          _dummy.position.set(0, -100, 0);
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          this.debrisMesh.setMatrixAt(i, _dummy.matrix);
          continue;
        }
        maxIdx = i;
        d.vy -= 18 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.z += d.vz * dt;
        const floorClamp = d.y < -1.2 ? -17.92 : (Math.abs(d.x) <= 9.0 && Math.abs(d.z) <= 9.0 ? 0.08 : -0.72);
        if (d.y < floorClamp) {
          d.y = floorClamp;
          d.vy = Math.abs(d.vy) * 0.38;
          d.vx *= 0.72;
          d.vz *= 0.72;
        }
        d.rx += d.vrx * dt;
        d.ry += d.vry * dt;
        d.rz += d.vrz * dt;
        const frac = Math.min(1, d.life / (d.maxLife * 0.35));
        _dummy.position.set(d.x, d.y, d.z);
        _dummy.rotation.set(d.rx, d.ry, d.rz);
        _dummy.scale.setScalar(d.scale * Math.max(0.05, frac));
        _dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.debrisMesh.count = maxIdx + 1;
      this.debrisMesh.visible = maxIdx >= 0;
      if (maxIdx < 0) this._hasDebris = false;
      if (debrisDirty) this.debrisMesh.instanceMatrix.needsUpdate = true;
    }

    // 3b. Update wooden crumble chunks (gravity, multi-bounce on board/table/floor, settle, shrink out)
    for (let k = 0; k < this.woodPools.length; k++) {
      const pool = this.woodPools[k];
      if (!pool.hasActive) continue;
      const chunks = pool.chunks;
      let woodDirty = false;
      let maxIdx = -1;
      for (let i = 0; i < pool.cap; i++) {
        const c = chunks[i];
        if (!c.active) continue;
        woodDirty = true;
        c.life -= dt;
        if (c.life <= 0) {
          c.active = false;
          _dummy.position.set(0, -100, 0);
          _dummy.rotation.set(0, 0, 0);
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          pool.mesh.setMatrixAt(i, _dummy.matrix);
          continue;
        }
        maxIdx = i;

        const restH = c.halfH * c.sy;
        if (!c.resting) {
          const prevBottom = c.y - restH;
          c.vy -= WOOD_GRAVITY * dt;
          c.x += c.vx * dt;
          c.y += c.vy * dt;
          c.z += c.vz * dt;
          c.rx += c.vrx * dt;
          c.ry += c.vry * dt;
          c.rz += c.vrz * dt;

          // Surface below the chunk (chessboard 0.0 / coffee table -0.80 / living-room floor -18.0).
          // Sampled from the pre-move height so fast-falling chunks never tunnel through the board.
          if (c.vy <= 0) {
            c.floorY = getSupportHeightAt(c.x, c.z, prevBottom + 0.001, 0.05, 0.0);
          }
          if (c.y - restH < c.floorY) {
            c.y = c.floorY + restH;
            if (c.vy < -1.4) {
              // Bounce: lose energy, scrub sideways speed and spin on each hardwood clack
              c.vy = -c.vy * WOOD_RESTITUTION;
              c.vx *= 0.6;
              c.vz *= 0.6;
              c.vrx *= 0.55;
              c.vry *= 0.7;
              c.vrz *= 0.55;
            } else {
              // Come to rest lying flat-ish on the surface
              c.vy = 0;
              c.vx = 0;
              c.vz = 0;
              c.vrx = 0;
              c.vry = 0;
              c.vrz = 0;
              c.resting = true;
            }
          }
        }

        // Shrink & sink out cleanly over the final moments of life
        const fade = c.life < WOOD_FADE_TIME ? c.life / WOOD_FADE_TIME : 1;
        const s = Math.max(0.0001, fade);
        _dummy.position.set(c.x, c.y - (1 - fade) * restH, c.z);
        _dummy.rotation.set(c.rx, c.ry, c.rz);
        _dummy.scale.set(c.sx * s, c.sy * s, c.sz * s);
        _dummy.updateMatrix();
        pool.mesh.setMatrixAt(i, _dummy.matrix);
      }
      pool.mesh.count = maxIdx + 1;
      pool.mesh.visible = maxIdx >= 0;
      if (maxIdx < 0) pool.hasActive = false;
      if (woodDirty) pool.mesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Update shockwave rings
    for (let i = 0; i < RING_CAP; i++) {
      const r = this.rings[i];
      if (!r.active) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const prog = 1 - r.life / r.maxLife;
      const ease = 1 - Math.pow(1 - prog, 2);
      r.mesh.scale.setScalar(0.2 + ease * r.maxRadius);
      r.mat.opacity = (1 - prog) * 0.92;
    }

    // 5. Update fireballs
    for (let i = 0; i < FIREBALL_CAP; i++) {
      const fb = this.fireballs[i];
      if (!fb.active) continue;
      fb.life -= dt;
      if (fb.life <= 0) {
        fb.active = false;
        fb.mesh.visible = false;
        continue;
      }
      const prog = 1 - fb.life / fb.maxLife;
      const ease = 1 - Math.pow(1 - prog, 3);
      fb.mesh.scale.setScalar(0.25 + ease * fb.maxRadius);
      fb.mat.uniforms.uTime.value = this.time;
      fb.mat.uniforms.uProgress.value = prog;
    }

    // 6. Update decals
    for (let i = 0; i < DECAL_CAP; i++) {
      const dec = this.decals[i];
      if (!dec.active) continue;
      dec.life -= dt;
      if (dec.life <= 0) {
        dec.active = false;
        dec.mesh.visible = false;
        continue;
      }
      if (dec.spinSpeed !== 0) {
        dec.mesh.rotation.z += dec.spinSpeed * dt;
      }
      const fade = Math.min(1, dec.life / Math.min(1.2, dec.maxLife * 0.4));
      dec.mat.opacity = dec.baseOpacity * fade;
    }

    // 7. Ability pools (rings, ribbons, bolts, arc previews, shells, crowns, billboards, shards, cracks)
    this._updateAbilityPools(dt);

    // 11. Update point light flashes (keep visible=true so NUM_POINT_LIGHTS never changes)
    for (let i = 0; i < LIGHT_CAP; i++) {
      const l = this.lights[i];
      if (!l.active) continue;
      l.life -= dt;
      if (l.life <= 0) {
        l.active = false;
        l.light.intensity = 0;
        l.light.position.set(0, -999, 0);
        continue;
      }
      const frac = l.life / l.maxLife;
      l.light.intensity = l.peakIntensity * frac * frac;
    }

    // 12. Update Valorant/CS2 faint bullet tracers
    for (let i = 0; i < BULLET_TRACER_CAP; i++) {
      const bt = this.bulletTracers[i];
      if (!bt.active) continue;
      bt.elapsed += dt;

      if (bt.elapsed >= bt.vaporDuration) {
        bt.active = false;
        bt.dart.visible = false;
        bt.vapor.visible = false;
        continue;
      }

      // Fast-streaking bullet dart
      if (bt.elapsed < bt.dartDuration) {
        const u = bt.elapsed / bt.dartDuration;
        const headDist = Math.min(bt.totalLen, u * (bt.totalLen + bt.dartLen * 0.4));
        const tailDist = Math.max(0, headDist - bt.dartLen);
        const segLen = Math.max(0.05, headDist - tailDist);
        const midDist = (headDist + tailDist) * 0.5;
        bt.dart.visible = true;
        bt.dart.position.copy(bt.start).addScaledVector(bt.dir, midDist);
        bt.dart.scale.set(bt.thickness, bt.thickness, segLen);
        bt.dartMat.opacity = bt.dartOpacity * (1 - u * 0.55);
      } else {
        bt.dart.visible = false;
      }

      // Faint lingering vapor streak dissolving softly
      const vProg = bt.elapsed / bt.vaporDuration;
      const fade = (1 - vProg) * (1 - vProg);
      const widen = bt.thickness * (1.0 + vProg * 0.75);
      bt.vapor.scale.set(widen, widen, bt.totalLen);
      bt.vaporMat.opacity = bt.vaporOpacity * fade;
    }
  }

  /** Per-frame update of every ability pool. Allocation-free. */
  _updateAbilityPools(dt) {
    const time = this.time;

    // Shader rings
    for (let i = 0; i < RING_FX_CAP; i++) {
      const r = this.ringFx[i];
      if (!r.active) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const u = r.mat.uniforms;
      const elapsed = r.maxLife - r.life;
      const prog = elapsed / r.maxLife;
      u.uTime.value = time;
      if (r.mode === RING_MODE.LOCK_RING) {
        if (!r.locked) {
          const dprog = Math.min(1, elapsed / r.descend);
          const e = easeOutCubic(dprog);
          r.mesh.position.y = r.y0 + (r.y1 - r.y0) * e;
          r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
          u.uOpacity.value = Math.min(1, dprog * 3.0);
          if (dprog >= 1) {
            r.locked = true;
            u.uFlash.value = 1;
            if (r.lockBurst) {
              this.spawnRingFx(RING_MODE.SHOCKWAVE, r.x, r.y1, r.z, r.r1 * 1.9, 0.4, r.colorHex, r.color2Hex, { thickness: 0.8 });
              this.spawnSparks(r.x, r.y1, r.z, r.colorHex, 8, 4.2, { gravity: 3, scale: 0.7, life: 0.3 });
            }
          }
        } else {
          u.uFlash.value = Math.max(0, u.uFlash.value - dt * 4.5);
          const tail = r.life / Math.max(0.001, r.maxLife - r.descend);
          u.uOpacity.value = Math.min(1, tail * 2.2);
        }
      } else if (r.mode === RING_MODE.TELEGRAPH) {
        u.uProgress.value = prog;
        u.uOpacity.value = Math.min(1, elapsed / 0.06);
        u.uFlash.value = prog > 0.88 ? (prog - 0.88) / 0.12 : 0;
      } else {
        u.uProgress.value = prog;
        if (r.r0 !== r.r1) r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * easeOutExpo(prog));
      }
    }

    // Ribbons
    for (let i = 0; i < RIBBON_CAP; i++) {
      const rb = this.ribbons[i];
      if (!rb.active) continue;
      // Drop tail points older than the ribbon life
      while (rb.count > 0 && time - rb.births[rb.count - 1] > rb.life) rb.count--;
      if (rb.count < 2) {
        rb.geo.setDrawRange(0, 0);
        if (!rb.emitting || rb.count === 0) {
          if (!rb.emitting) {
            rb.active = false;
            rb.mesh.visible = false;
          }
        }
        continue;
      }
      for (let k = 0; k < rb.count; k++) rb.ages[k] = time - rb.births[k];
      writeStripGeometry(rb.geo, rb.pts, rb.count, rb.ages);
      rb.mat.uniforms.uTime.value = time;
    }

    // Lightning tethers
    for (let i = 0; i < BOLT_CAP; i++) {
      const b = this.bolts[i];
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        b.main.mesh.visible = false;
        b.beam.mesh.visible = false;
        for (let k = 0; k < BOLT_FORKS; k++) b.forks[k].mesh.visible = false;
        continue;
      }
      const frac = b.life / b.maxLife;
      b.jitterTimer -= dt;
      if (b.jitterTimer <= 0) {
        b.jitterTimer = 0.03;
        this._jitterBolt(b, 0.35 + frac * 0.65);
      }
      // Electric flicker
      const flick = Math.random() < 0.18 ? 0.45 : 1.0;
      b.mainMat.uniforms.uOpacity.value = frac * flick;
      b.forkMat.uniforms.uOpacity.value = frac * frac * flick;
      b.beamMat.uniforms.uOpacity.value = frac * frac * 0.8;
      b.mainMat.uniforms.uWidth.value = (0.12 + frac * 0.2) * b.wScale;
      b.beamMat.uniforms.uWidth.value = (0.15 + frac * 0.6) * b.wScale;
    }

    // Arc previews (reveal outward, then fade)
    for (let i = 0; i < ARC_PREVIEW_CAP; i++) {
      const a = this.arcPreviews[i];
      if (!a.active) continue;
      a.life -= dt;
      if (a.life <= 0) {
        a.active = false;
        a.mesh.visible = false;
        continue;
      }
      const prog = 1 - a.life / a.maxLife;
      const u = a.mat.uniforms;
      u.uReveal.value = easeOutExpo(Math.min(1, prog / 0.55));
      u.uOpacity.value = prog < 0.55 ? 1 : 1 - (prog - 0.55) / 0.45;
      u.uTime.value = time;
    }

    // Pooled piece shells
    for (let i = 0; i < GHOST_CAP; i++) {
      const g = this.ghostShells[i];
      if (!g.active) continue;
      g.life -= dt;
      if (g.life <= 0) {
        g.active = false;
        g.group.visible = false;
        continue;
      }
      const prog = 1 - g.life / g.maxLife;
      const u = g.mat.uniforms;
      u.uTime.value = time;
      if (g.mode === SHELL_MODE.SMEAR) {
        u.uOpacity.value = g.baseOpacity * (1 - easeOutExpo(prog));
        u.uStretch.value = g.stretch0 * (1 - prog * 0.7);
        g.group.scale.x = 1 + prog * 0.06;
        g.group.scale.z = 1 + prog * 0.06;
      } else if (g.mode === SHELL_MODE.DISSOLVE) {
        u.uProgress.value = easeOutCubic(prog);
        u.uOpacity.value = g.baseOpacity;
      } else {
        u.uProgress.value = easeOutCubic(prog);
        u.uOpacity.value = g.baseOpacity * (prog > 0.8 ? (1 - prog) / 0.2 : 1);
      }
    }

    // Crown-of-light bursts
    for (let i = 0; i < CROWN_FLASH_CAP; i++) {
      const c = this.crownFlashes[i];
      if (!c.active) continue;
      c.life -= dt;
      if (c.life <= 0) {
        c.active = false;
        c.mesh.visible = false;
        continue;
      }
      const prog = 1 - c.life / c.maxLife;
      const pop = easeOutBack(Math.min(1, prog / 0.28));
      c.mesh.position.y = c.y0 + easeOutCubic(prog) * 0.55;
      c.mesh.scale.setScalar(c.size * (0.45 + pop * 0.55 + prog * 0.15));
      const u = c.mat.uniforms;
      u.uTime.value = time;
      u.uProgress.value = prog;
      u.uOpacity.value = Math.min(1, prog / 0.1) * (prog > 0.55 ? 1 - (prog - 0.55) / 0.45 : 1);
    }

    // Billboard particle pools
    this.smokeBB.update(dt);
    this.shimmerBB.update(dt);
    this.shimmerBB.material.uniforms.uTime.value = time;
    this.glyphBB.update(dt);

    // Hex shards
    if (this._hasHexShards) {
      let shardDirty = false;
      let maxIdx = -1;
      for (let i = 0; i < HEX_SHARD_CAP; i++) {
        const s = this.hexShards[i];
        if (!s.active) continue;
        shardDirty = true;
        s.life -= dt;
        if (s.life <= 0) {
          s.active = false;
          _dummy.position.set(0, -100, 0);
          _dummy.rotation.set(0, 0, 0);
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          this.hexShardMesh.setMatrixAt(i, _dummy.matrix);
          continue;
        }
        maxIdx = i;
        s.vy -= s.gravity * dt;
        const drag = Math.max(0, 1 - 0.9 * dt);
        s.vx *= drag;
        s.vz *= drag;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.z += s.vz * dt;
        if (s.y < s.floorY + 0.03) {
          s.y = s.floorY + 0.03;
          s.vy = Math.abs(s.vy) * 0.3;
          s.vx *= 0.6;
          s.vz *= 0.6;
          s.vrx *= 0.5;
          s.vrz *= 0.5;
        }
        s.rx += s.vrx * dt;
        s.ry += s.vry * dt;
        s.rz += s.vrz * dt;
        const frac = s.life / s.maxLife;
        const sc = s.scale * Math.min(1, frac / 0.35);
        _dummy.position.set(s.x, s.y, s.z);
        _dummy.rotation.set(s.rx, s.ry, s.rz);
        _dummy.scale.setScalar(Math.max(0.0001, sc));
        _dummy.updateMatrix();
        this.hexShardMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.hexShardMesh.count = maxIdx + 1;
      this.hexShardMesh.visible = maxIdx >= 0;
      if (maxIdx < 0) this._hasHexShards = false;
      if (shardDirty) this.hexShardMesh.instanceMatrix.needsUpdate = true;
    }

    // Multi-ability kit meshes (crests, rail rigs/beams, prisms, novas, lanes, auras, halos, beacons)
    this._updateKitPools(dt);

    // Cooling crack decals
    for (let i = 0; i < CRACK_DECAL_CAP; i++) {
      const c = this.crackDecals[i];
      if (!c.active) continue;
      c.life -= dt;
      if (c.life <= 0) {
        c.active = false;
        c.mesh.visible = false;
        continue;
      }
      const elapsed = c.maxLife - c.life;
      c.mat.uniforms.uHeat.value = Math.max(0, 1 - elapsed / c.coolTime);
      c.mat.uniforms.uOpacity.value = Math.min(1, c.life / 1.4);
    }
  }

  _resetAbilityPools() {
    for (const r of this.ringFx) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const rb of this.ribbons) {
      rb.active = false;
      rb.emitting = false;
      rb.count = 0;
      rb.mesh.visible = false;
      rb.geo.setDrawRange(0, 0);
    }
    this._legacyRibbon = -1;
    for (const b of this.bolts) {
      b.active = false;
      b.main.mesh.visible = false;
      b.beam.mesh.visible = false;
      for (const f of b.forks) f.mesh.visible = false;
    }
    for (const a of this.arcPreviews) {
      a.active = false;
      a.mesh.visible = false;
    }
    for (const g of this.ghostShells) {
      g.active = false;
      g.group.visible = false;
    }
    for (const c of this.crownFlashes) {
      c.active = false;
      c.mesh.visible = false;
    }
    this.smokeBB.reset();
    this.shimmerBB.reset();
    this.glyphBB.reset();
    for (let i = 0; i < HEX_SHARD_CAP; i++) {
      this.hexShards[i].active = false;
      _dummy.position.set(0, -100, 0);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.hexShardMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.hexShardMesh.count = 0;
    this.hexShardMesh.visible = false;
    this._hasHexShards = false;
    this.hexShardMesh.instanceMatrix.needsUpdate = true;
    for (const c of this.crackDecals) {
      c.active = false;
      c.mesh.visible = false;
    }
    this._resetKitPools();
  }

  _disposeAbilityPools() {
    this._disposeKitPools();
    this.ringFxGeo.dispose();
    this.ringFx.forEach((r) => r.mat.dispose());
    this.ribbons.forEach((r) => {
      r.geo.dispose();
      r.mat.dispose();
    });
    this.bolts.forEach((b) => {
      b.main.geo.dispose();
      b.beam.geo.dispose();
      b.forks.forEach((f) => f.geo.dispose());
      b.mainMat.dispose();
      b.forkMat.dispose();
      b.beamMat.dispose();
    });
    this.arcPreviews.forEach((a) => {
      a.geo.dispose();
      a.mat.dispose();
    });
    // Shell geometries are the shared cached piece geometries (owned by pieces.js): materials only
    this.ghostShells.forEach((g) => g.mat.dispose());
    this.crownGeo.dispose();
    this.crownFlashes.forEach((c) => c.mat.dispose());
    this.smokeBB.dispose();
    this.shimmerBB.dispose();
    this.glyphBB.dispose();
    this.hexShardMesh.dispose();
    this.hexShardGeo.dispose();
    this.hexShardMat.dispose();
    this.crackDecals.forEach((c) => c.mat.dispose());
    this.smokeTex.dispose();
    this.glyphTex.dispose();
    this.skidTex.dispose();
    this.crackMaskTex.dispose();
  }

  /**
   * Reset all active pooled VFX between duels (no memory leaks!).
   */
  reset() {
    for (let i = 0; i < SPARK_CAP; i++) {
      this.sparks[i].active = false;
      _dummy.position.set(0, -100, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.sparkMesh.count = 0;
    this.sparkMesh.visible = false;
    this._hasSparks = false;
    this.sparkMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < SMOKE_CAP; i++) {
      this.smokes[i].active = false;
      _dummy.position.set(0, -100, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.smokeMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.smokeMesh.count = 0;
    this.smokeMesh.visible = false;
    this._hasSmoke = false;
    this.smokeMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < DEBRIS_CAP; i++) {
      this.debris[i].active = false;
      _dummy.position.set(0, -100, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.debrisMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.debrisMesh.count = 0;
    this.debrisMesh.visible = false;
    this._hasDebris = false;
    this.debrisMesh.instanceMatrix.needsUpdate = true;

    for (let k = 0; k < this.woodPools.length; k++) {
      const pool = this.woodPools[k];
      for (let i = 0; i < pool.cap; i++) {
        pool.chunks[i].active = false;
        pool.chunks[i].resting = false;
        _dummy.position.set(0, -100, 0);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        pool.mesh.setMatrixAt(i, _dummy.matrix);
      }
      pool.cursor = 0;
      pool.mesh.count = 0;
      pool.mesh.visible = false;
      pool.hasActive = false;
      pool.mesh.instanceMatrix.needsUpdate = true;
    }

    for (const r of this.rings) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const fb of this.fireballs) {
      fb.active = false;
      fb.mesh.visible = false;
    }
    for (const dec of this.decals) {
      dec.active = false;
      dec.mesh.visible = false;
    }
    for (const l of this.lights) {
      l.active = false;
      l.light.intensity = 0;
      l.light.position.set(0, -999, 0);
    }
    for (const bt of this.bulletTracers) {
      bt.active = false;
      bt.dart.visible = false;
      bt.vapor.visible = false;
    }
    this._resetAbilityPools();
  }

  dispose() {
    this.reset();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
    this.smokeGeo.dispose();
    this.smokeMat.dispose();
    this.debrisGeo.dispose();
    this.debrisMat.dispose();
    this.woodPools.forEach((pool) => {
      this.group.remove(pool.mesh);
      pool.mesh.dispose();
    });
    this.woodGeos.forEach((g) => g.dispose());
    this.woodMat.dispose();
    this.ringGeo.dispose();
    this.rings.forEach((r) => r.mat.dispose());
    this.fireballGeo.dispose();
    this.fireballs.forEach((f) => f.mat.dispose());
    this.decalGeo.dispose();
    this.decals.forEach((d) => d.mat.dispose());
    this._disposeAbilityPools();
    this.bulletDartGeo.dispose();
    this.bulletVaporGeo.dispose();
    this.bulletTracers.forEach((bt) => {
      bt.dartMat.dispose();
      bt.vaporMat.dispose();
    });
    this.scorchTex.dispose();
    this.crackTex.dispose();
    this.blinkSigilTex.dispose();
    this.royalSigilTex.dispose();
    this.crownTex.dispose();
    this.parent.remove(this.group);
  }
}
