/**
 * Shared procedural VFX primitives (zero external assets, zero npm deps):
 * - Easing curves + team palette helper
 * - Procedural CanvasTextures (rolling smoke cloud, rune-glyph atlas, skid streak, crack mask)
 * - ShaderMaterial factories: ground/oriented ring FX (shockwave / telegraph / sonic pop / rune lock ring),
 *   view-facing strip (ribbon trail / lightning bolt / arc preview), ghost shell (motion smear / dissolve /
 *   scanline materialize), billboard particles (smoke / heat shimmer / glyph motes), hex shards,
 *   cooling crack decal, crown-of-light burst, invulnerability shimmer.
 * - Allocation-free pool helpers: strip geometry writer, instanced billboard particle pool.
 *
 * Every billboard is expanded in VIEW space inside the vertex shader, so it faces whichever camera is
 * rendering (both split-screen cameras) with zero per-camera JS work.
 */

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Easing & palette
// ---------------------------------------------------------------------------
export const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
export const easeInExpo = (t) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10));
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeInBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return c3 * t * t * t - c1 * t * t;
};
export const easeOutBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
};

const TEAM_COLORS = Object.freeze({
  // White = Ivory / Gold, Black = Obsidian / Crimson
  w: Object.freeze({ primary: 0xf5c85b, accent: 0xfff3d4 }),
  b: Object.freeze({ primary: 0xff3b5c, accent: 0xff8098 })
});

/** Team palette: { primary, accent } hex colors for 'w' (ivory/gold) or 'b' (obsidian/crimson). */
export function getTeamColors(color) {
  return color === 'b' ? TEAM_COLORS.b : TEAM_COLORS.w;
}

// ---------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Soft billowing cloud puff (white, alpha-shaped) for rolling smoke / dust. */
export function makeSmokeTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  const rand = seeded(77);
  for (let i = 0; i < 14; i++) {
    const a = rand() * Math.PI * 2;
    const d = rand() * 26;
    const x = 64 + Math.cos(a) * d;
    const y = 64 + Math.sin(a) * d;
    const r = 22 + rand() * 22;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const shade = Math.round(215 + rand() * 40);
    g.addColorStop(0, `rgba(${shade},${shade},${shade},0.34)`);
    g.addColorStop(0.6, `rgba(${shade},${shade},${shade},0.14)`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  // Fade the square edges out completely
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(64, 64, 30, 64, 64, 63);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 4x4 atlas of crisp arcane rune glyphs (cell 15 = soft round mote). */
export function makeGlyphAtlasTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  const rand = seeded(1234);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let cell = 0; cell < 16; cell++) {
    const ox = (cell % 4) * 64 + 32;
    const oy = Math.floor(cell / 4) * 64 + 32;
    if (cell === 15) {
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, 26);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(ox - 32, oy - 32, 64, 64);
      continue;
    }
    // Soft halo
    const halo = ctx.createRadialGradient(ox, oy, 2, ox, oy, 28);
    halo.addColorStop(0, 'rgba(255,255,255,0.22)');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(ox - 32, oy - 32, 64, 64);
    ctx.strokeStyle = 'rgba(255,255,255,1)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    // Vertical stave + 2-4 angular branches / hooks / a ring (Futhark-like construction)
    const top = oy - 19;
    const bot = oy + 19;
    ctx.moveTo(ox, top);
    ctx.lineTo(ox, bot);
    const branches = 2 + Math.floor(rand() * 3);
    for (let b = 0; b < branches; b++) {
      const y0 = top + rand() * 30;
      const dir = rand() < 0.5 ? -1 : 1;
      const len = 9 + rand() * 9;
      ctx.moveTo(ox, y0);
      ctx.lineTo(ox + dir * len, y0 + (rand() - 0.3) * 14);
      if (rand() < 0.4) ctx.lineTo(ox + dir * len, y0 + 12);
    }
    ctx.stroke();
    if (rand() < 0.45) {
      ctx.beginPath();
      ctx.arc(ox + (rand() - 0.5) * 10, oy + (rand() - 0.5) * 18, 4 + rand() * 4, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Long dark rubber/friction skid streak (oriented along +X). */
export function makeSkidTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 64);
  const rand = seeded(909);
  for (let i = 0; i < 18; i++) {
    const y = 14 + rand() * 36;
    const x0 = rand() * 40;
    const x1 = 200 + rand() * 54;
    const g = ctx.createLinearGradient(x0, 0, x1, 0);
    g.addColorStop(0, 'rgba(20,14,10,0)');
    g.addColorStop(0.25, `rgba(24,16,11,${0.22 + rand() * 0.25})`);
    g.addColorStop(0.85, `rgba(30,20,14,${0.16 + rand() * 0.2})`);
    g.addColorStop(1, 'rgba(30,20,14,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.5 + rand() * 4;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y + (rand() - 0.5) * 4);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'destination-in';
  const m = ctx.createLinearGradient(0, 0, 0, 64);
  m.addColorStop(0, 'rgba(0,0,0,0)');
  m.addColorStop(0.3, 'rgba(0,0,0,1)');
  m.addColorStop(0.7, 'rgba(0,0,0,1)');
  m.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = m;
  ctx.fillRect(0, 0, 256, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Radial branching fissure mask: wide dark gouges (R ≈ 0.35) with thin hot cores (R = 1),
 * alpha = crack coverage. The decal shader turns R into ember heat that cools over time.
 */
export function makeCrackMaskTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  const rand = seeded(4711);
  const paths = [];
  const walk = (x, y, ang, len, depth) => {
    const pts = [[x, y]];
    let cx = x;
    let cy = y;
    let a = ang;
    const segs = 4 + Math.floor(rand() * 3);
    for (let s = 0; s < segs; s++) {
      a += (rand() - 0.5) * 0.7;
      const step = (len / segs) * (0.7 + rand() * 0.6);
      cx += Math.cos(a) * step;
      cy += Math.sin(a) * step;
      pts.push([cx, cy]);
      if (depth < 2 && rand() < 0.35) walk(cx, cy, a + (rand() < 0.5 ? -0.8 : 0.8), len * 0.45, depth + 1);
    }
    paths.push({ pts, w: depth === 0 ? 1 : depth === 1 ? 0.62 : 0.4 });
  };
  const arms = 11;
  for (let i = 0; i < arms; i++) {
    walk(128, 128, (i / arms) * Math.PI * 2 + rand() * 0.3, 92 + rand() * 26, 0);
  }
  // Central crater
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 30);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.5, 'rgba(120,120,120,0.85)');
  g.addColorStop(1, 'rgba(90,90,90,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const stroke = (style, widthMul) => {
    for (const p of paths) {
      ctx.strokeStyle = style;
      ctx.lineWidth = Math.max(1, 7 * p.w * widthMul);
      ctx.beginPath();
      ctx.moveTo(p.pts[0][0], p.pts[0][1]);
      for (let k = 1; k < p.pts.length; k++) ctx.lineTo(p.pts[k][0], p.pts[k][1]);
      ctx.stroke();
    }
  };
  stroke('rgba(90,90,90,0.92)', 1.0);
  stroke('rgba(255,255,255,1)', 0.32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

let _sharedVoronoiCrackTex = null;

/**
 * Tileable 256×256 procedural Voronoi fracture map (lazy singleton, zero DOM dependency).
 * Channels:
 *   R = primary crisp Voronoi fracture edges (6×6 periodic cells)
 *   G = fine secondary spiderweb fractures (12×12 periodic cells)
 *   B = per-cell progressive reveal gate (0..1, constant per primary cell)
 * Replaces per-pixel 3×3 (wall) and 3×3×3 triplanar (King dome) shader loops with 1–2 texture taps.
 */
export function getVoronoiCrackTexture() {
  if (_sharedVoronoiCrackTex) return _sharedVoronoiCrackTex;
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const rand = seeded(88421);

  const buildGrid = (cells) => {
    const px = new Float32Array(cells * cells);
    const py = new Float32Array(cells * cells);
    const gate = new Float32Array(cells * cells);
    for (let i = 0; i < cells * cells; i++) {
      px[i] = rand();
      py[i] = rand();
      gate[i] = rand();
    }
    return { cells, px, py, gate };
  };

  const g1 = buildGrid(6);
  const g2 = buildGrid(12);

  const smoothstep01 = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  const evalVoronoi = (grid, u, v) => {
    const n = grid.cells;
    const gx = u * n;
    const gy = v * n;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const fx = gx - ix;
    const fy = gy - iy;
    let f1 = 8.0;
    let f2 = 8.0;
    let nearestGate = 0.0;
    for (let dy = -1; dy <= 1; dy++) {
      const cy = (iy + dy + n) % n;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = (ix + dx + n) % n;
        const idx = cy * n + cx;
        const rx = dx + grid.px[idx] - fx;
        const ry = dy + grid.py[idx] - fy;
        const d = Math.hypot(rx, ry);
        if (d < f1) {
          f2 = f1;
          f1 = d;
          nearestGate = grid.gate[idx];
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
    return { edge: f2 - f1, gate: nearestGate };
  };

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const c1 = evalVoronoi(g1, u, v);
      const c2 = evalVoronoi(g2, u, v);
      const primary = 1 - smoothstep01(0.014, 0.068, c1.edge);
      const fine = 1 - smoothstep01(0.012, 0.056, c2.edge);
      const o = (y * size + x) * 4;
      data[o] = Math.round(primary * 255);
      data[o + 1] = Math.round(fine * 255);
      data[o + 2] = Math.round(c1.gate * 255);
      data[o + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _sharedVoronoiCrackTex = tex;
  return tex;
}

// ---------------------------------------------------------------------------
// Shared GLSL snippets
// ---------------------------------------------------------------------------
/** Zero-length-safe normalize: never emits NaN into UnrealBloomPass (Windows ANGLE / D3D11). */
const GLSL_SAFE_NORM = /* glsl */ `
  vec3 safeNorm(vec3 v) { return v / max(length(v), 1e-4); }
`;

const GLSL_NOISE = /* glsl */ `
  float vfxHash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float vfxNoise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(vfxHash3(i), vfxHash3(i + vec3(1, 0, 0)), f.x),
          mix(vfxHash3(i + vec3(0, 1, 0)), vfxHash3(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(vfxHash3(i + vec3(0, 0, 1)), vfxHash3(i + vec3(1, 0, 1)), f.x),
          mix(vfxHash3(i + vec3(0, 1, 1)), vfxHash3(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }
`;

/** View-space billboard expansion for a mesh whose origin is the sprite centre. */
const GLSL_OBJECT_BILLBOARD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec2 scale = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
    mv.xy += position.xy * scale;
    gl_Position = projectionMatrix * mv;
  }
`;

// ---------------------------------------------------------------------------
// Ring FX (shockwave / telegraph / sonic pop / rune lock ring) on a 2x2 plane
// ---------------------------------------------------------------------------
export const RING_MODE = Object.freeze({ SHOCKWAVE: 0, TELEGRAPH: 1, SONIC: 2, LOCK_RING: 3, IMPLODE: 4 });

export function createRingFxMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMode: { value: 0 },
      uProgress: { value: 0 },
      uFlash: { value: 0 },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
      uSeed: { value: 0 },
      uThickness: { value: 1 },
      uColor: { value: new THREE.Color(0xff8c42) },
      uColor2: { value: new THREE.Color(0xffffff) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      uniform float uProgress;
      uniform float uFlash;
      uniform float uOpacity;
      uniform float uTime;
      uniform float uSeed;
      uniform float uThickness;
      uniform vec3 uColor;
      uniform vec3 uColor2;
      varying vec2 vUv;

      float band(float r, float c, float w) {
        float d = (r - c) / max(w, 1e-4);
        return exp(-d * d);
      }

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        float a = atan(p.y, p.x);
        float t = clamp(uProgress, 0.0, 1.0);
        vec3 col = vec3(0.0);

        if (uMode < 0.5) {
          // Expanding shockwave: easeOutExpo radius, thinning HDR edge, faint inner wash
          float ease = 1.0 - pow(2.0, -10.0 * t);
          float c = 0.06 + ease * 0.9;
          float w = mix(0.12, 0.025, t) * uThickness;
          float ring = band(r, c, w);
          float inner = (1.0 - smoothstep(0.0, c, r)) * 0.12 * (1.0 - t);
          float fade = pow(1.0 - t, 1.5);
          col = (uColor * (ring * 2.1 + inner) + uColor2 * pow(ring, 5.0) * 1.4) * fade;
        } else if (uMode < 1.5) {
          // Landing telegraph: pulsing outer boundary + inward-tightening inner ring + danger fill
          float pulse = 0.72 + 0.28 * sin(uTime * 16.0);
          float edge = band(r, 0.955, 0.03);
          float innerC = mix(0.98, 0.04, t);
          float inner = band(r, innerC, 0.045);
          float inside = 1.0 - smoothstep(0.9, 0.97, r);
          float fill = inside * (0.06 + 0.2 * t * t);
          float hatch = smoothstep(0.55, 1.0, sin((p.x + p.y) * 22.0 - uTime * 7.0)) * 0.07 * inside;
          float ticks = step(0.8, fract(a / 6.28318 * 32.0 + uTime * 0.25)) * band(r, 0.88, 0.025);
          col = uColor * (edge * 1.9 * pulse + inner * 2.3 + ticks * 0.9) + uColor2 * (fill + hatch);
          col += uColor2 * uFlash * (edge + inside * 0.6) * 2.0;
          col *= uOpacity;
        } else if (uMode < 2.5) {
          // Sonic pop: twin thin rings punched outward along the dash axis
          float ease = 1.0 - pow(1.0 - t, 3.0);
          float c = 0.12 + ease * 0.85;
          float w = mix(0.08, 0.016, t);
          float ring = band(r, c, w);
          float ring2 = band(r, c * 0.78, w * 0.7) * 0.55;
          float fade = (1.0 - t) * (1.0 - t);
          col = (uColor2 * ring * 2.3 + uColor * ring2 * 1.6) * fade;
        } else if (uMode < 3.5) {
          // Rune lock ring: double band with rotating glyph ticks; uFlash = lock-in burst
          float spin = a + uTime * (1.2 + uSeed * 1.5) * (uSeed > 0.5 ? -1.0 : 1.0);
          float outer = band(r, 0.93, 0.026);
          float inner = band(r, 0.7, 0.018);
          float runeBand = 1.0 - smoothstep(0.045, 0.075, abs(r - 0.815));
          float runes = step(0.42, fract(spin / 6.28318 * 20.0)) * step(0.15, sin(spin * 9.0 + uSeed * 13.0)) * runeBand;
          col = uColor * (outer * 2.0 + inner * 1.5 + runes * 1.5);
          col += uColor2 * uFlash * (outer + inner + runes) * 2.2;
          col *= uOpacity;
        } else {
          // Implosion: ring collapses inward (easeInExpo), brightening, with a final white pop
          float e = t <= 0.0 ? 0.0 : pow(2.0, 10.0 * t - 10.0);
          float c = mix(0.95, 0.02, e);
          float ring = band(r, c, mix(0.05, 0.12, e));
          float pop = smoothstep(0.85, 1.0, t) * exp(-r * 6.0);
          col = uColor * ring * (0.8 + t * 1.8) + uColor2 * (pow(ring, 4.0) * t + pop * 2.5);
        }
        if (dot(col, vec3(1.0)) < 0.002) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

// ---------------------------------------------------------------------------
// View-facing strips: ribbon trail (mode 0), lightning bolt (mode 1), arc preview (mode 2)
// ---------------------------------------------------------------------------
export const STRIP_MODE = Object.freeze({ RIBBON: 0, BOLT: 1, ARC: 2 });

/** Pre-allocated triangle-strip geometry for up to `maxPoints` centre-line points. */
export function makeStripGeometry(maxPoints) {
  const n = maxPoints * 2;
  const geo = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  const tan = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  const u = new THREE.BufferAttribute(new Float32Array(n), 1);
  const age = new THREE.BufferAttribute(new Float32Array(n), 1);
  pos.setUsage(THREE.DynamicDrawUsage);
  tan.setUsage(THREE.DynamicDrawUsage);
  u.setUsage(THREE.DynamicDrawUsage);
  age.setUsage(THREE.DynamicDrawUsage);
  const side = new Float32Array(n);
  for (let i = 0; i < n; i++) side[i] = i % 2 === 0 ? -1 : 1;
  const idx = [];
  for (let i = 0; i < maxPoints - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  geo.setIndex(idx);
  geo.setAttribute('position', pos);
  geo.setAttribute('aTangent', tan);
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geo.setAttribute('aU', u);
  geo.setAttribute('aAge', age);
  geo.setDrawRange(0, 0);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
  return geo;
}

/**
 * Write `count` centre-line points (xyz triplets in `pts`) into a strip geometry.
 * `ages` (optional, per point) feeds aAge; aU runs 0 (first point) → 1 (last point).
 */
export function writeStripGeometry(geo, pts, count, ages = null) {
  const pos = geo.attributes.position.array;
  const tan = geo.attributes.aTangent.array;
  const uArr = geo.attributes.aU.array;
  const ageArr = geo.attributes.aAge.array;
  const last = count - 1;
  for (let i = 0; i < count; i++) {
    const i0 = i > 0 ? i - 1 : i;
    const i1 = i < last ? i + 1 : i;
    let tx = pts[i1 * 3] - pts[i0 * 3];
    let ty = pts[i1 * 3 + 1] - pts[i0 * 3 + 1];
    let tz = pts[i1 * 3 + 2] - pts[i0 * 3 + 2];
    const len = Math.hypot(tx, ty, tz) || 1;
    tx /= len; ty /= len; tz /= len;
    const u = last > 0 ? i / last : 0;
    const ag = ages ? ages[i] : 0;
    for (let s = 0; s < 2; s++) {
      const v = i * 2 + s;
      pos[v * 3] = pts[i * 3];
      pos[v * 3 + 1] = pts[i * 3 + 1];
      pos[v * 3 + 2] = pts[i * 3 + 2];
      tan[v * 3] = tx;
      tan[v * 3 + 1] = ty;
      tan[v * 3 + 2] = tz;
      uArr[v] = u;
      ageArr[v] = ag;
    }
  }
  geo.attributes.position.needsUpdate = true;
  geo.attributes.aTangent.needsUpdate = true;
  geo.attributes.aU.needsUpdate = true;
  geo.attributes.aAge.needsUpdate = true;
  geo.setDrawRange(0, Math.max(0, count - 1) * 6);
}

export function createStripMaterial(mode = STRIP_MODE.RIBBON) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMode: { value: mode },
      uWidth: { value: 0.4 },
      uLife: { value: 0.5 },
      uOpacity: { value: 1 },
      uReveal: { value: 1 },
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0xffd08a) },
      uEdge: { value: new THREE.Color(0xff8c42) }
    },
    vertexShader: /* glsl */ `
      attribute vec3 aTangent;
      attribute float aSide;
      attribute float aU;
      attribute float aAge;
      uniform float uMode;
      uniform float uWidth;
      uniform float uLife;
      varying float vSide;
      varying float vU;
      varying float vAge;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 tv = (modelViewMatrix * vec4(aTangent, 0.0)).xyz;
        vec3 viewDir = normalize(-mv.xyz);
        vec3 side = cross(tv, viewDir);
        float sl = length(side);
        side = sl > 1e-5 ? side / sl : vec3(0.0, 1.0, 0.0);
        float w = uWidth;
        if (uMode < 0.5) {
          float age01 = clamp(aAge / max(uLife, 1e-3), 0.0, 1.0);
          w *= (1.0 - age01 * age01) * (0.25 + 0.75 * (1.0 - aU));
        } else if (uMode < 1.5) {
          w *= 0.55 + 0.45 * sin(aU * 3.14159);
        }
        mv.xyz += side * aSide * w * 0.5;
        vSide = aSide;
        vU = aU;
        vAge = aAge;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      uniform float uLife;
      uniform float uOpacity;
      uniform float uReveal;
      uniform float uTime;
      uniform vec3 uColor;
      uniform vec3 uEdge;
      varying float vSide;
      varying float vU;
      varying float vAge;
      void main() {
        float prof = 1.0 - abs(vSide);
        float core = pow(max(prof, 0.0), 4.0);
        float glow = prof * prof;
        vec3 col;
        if (uMode < 0.5) {
          float fade = 1.0 - clamp(vAge / max(uLife, 1e-3), 0.0, 1.0);
          float tail = 1.0 - smoothstep(0.65, 1.0, vU);
          col = (uEdge * glow * 1.05 + uColor * core * 2.2) * fade * fade * tail;
        } else if (uMode < 1.5) {
          col = uEdge * glow * 1.35 + vec3(1.0) * core * 2.6;
        } else {
          if (vU > uReveal) discard;
          float hd = (vU - uReveal) / 0.06;
          float head = exp(-hd * hd);
          float dashes = 0.45 + 0.55 * step(0.4, fract(vU * 16.0 - uTime * 5.0));
          col = uEdge * glow * 0.9 * dashes + uColor * core * (0.8 + head * 2.2);
        }
        col *= uOpacity;
        if (dot(col, vec3(1.0)) < 0.002) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

// ---------------------------------------------------------------------------
// Ghost shell (pooled piece silhouette): 0 = motion smear, 1 = dissolve out, 2 = scanline materialize
// ---------------------------------------------------------------------------
export const SHELL_MODE = Object.freeze({ SMEAR: 0, DISSOLVE: 1, MATERIALIZE: 2 });

export function createDissolveMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMode: { value: 0 },
      uProgress: { value: 0 },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
      uHeight: { value: 2.0 },
      uStretch: { value: 0 },
      uDir: { value: new THREE.Vector3(0, 0, 1) },
      uColor: { value: new THREE.Color(0xffe484) },
      uEdgeColor: { value: new THREE.Color(0xffffff) }
    },
    vertexShader: /* glsl */ `
      uniform float uMode;
      uniform float uProgress;
      uniform float uStretch;
      uniform vec3 uDir;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      void main() {
        vLocal = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec3 wn = normalize(mat3(modelMatrix) * normal);
        if (uMode < 0.5) {
          // Velocity-aligned smear: back-facing (relative to motion) vertices trail behind
          float back = max(0.0, dot(wn, -uDir));
          wp.xyz -= uDir * uStretch * (0.2 + 0.8 * back);
        } else if (uMode < 1.5) {
          wp.xyz += wn * uProgress * 0.1;
        }
        vec4 mv = viewMatrix * wp;
        vViewPos = -mv.xyz;
        vNormalV = normalize(mat3(viewMatrix) * wn);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      uniform float uProgress;
      uniform float uOpacity;
      uniform float uTime;
      uniform float uHeight;
      uniform vec3 uColor;
      uniform vec3 uEdgeColor;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      ${GLSL_NOISE}
      ${GLSL_SAFE_NORM}
      void main() {
        float fres = pow(max(0.0, 1.0 - abs(dot(safeNorm(vNormalV), safeNorm(vViewPos)))), 2.0);
        float h = clamp(vLocal.y / max(uHeight, 0.1), 0.0, 1.0);
        vec3 col;
        if (uMode < 0.5) {
          float scan = 0.8 + 0.2 * sin(vLocal.y * 42.0 - uTime * 34.0);
          col = (uColor * (0.28 + fres * 1.5) + uEdgeColor * fres * fres * 1.1) * scan * uOpacity;
        } else if (uMode < 1.5) {
          // Dissolve out: noisy threshold sweeping top -> bottom, glowing burn edge
          float n = vfxNoise3(vLocal * 7.5 + vec3(0.0, uTime * 0.6, 0.0));
          float field = mix(h, n, 0.45);
          float th = 1.05 - uProgress * 1.25;
          if (field > th) discard;
          float edge = 1.0 - smoothstep(0.0, 0.09, th - field);
          col = uColor * (0.18 + fres * 1.1) * (1.0 - uProgress) + uEdgeColor * edge * 2.4;
          col *= uOpacity;
        } else {
          // Materialize: reveal top -> bottom with a bright horizontal scan ring at the front
          float n = vfxNoise3(vLocal * 9.0);
          float front = 1.0 - uProgress * 1.15;
          float d = h - front + (n - 0.5) * 0.04;
          if (d < 0.0) discard;
          float sd = d / 0.035;
          float scanRing = exp(-sd * sd);
          float lines = 0.55 + 0.45 * step(0.5, fract(vLocal.y * 26.0 - uTime * 3.0));
          float body = (0.12 + fres * 0.9) * lines * (1.0 - smoothstep(0.6, 1.0, uProgress));
          col = uColor * body + uEdgeColor * scanRing * 2.6;
          col *= uOpacity;
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
}

// ---------------------------------------------------------------------------
// Instanced billboard particle pools (smoke / heat shimmer / glyph motes)
// ---------------------------------------------------------------------------
const BILLBOARD_VERT = /* glsl */ `
  attribute vec4 iPos;   // xyz, size
  attribute vec4 iCol;   // rgb, alpha
  attribute vec4 iData;  // rotation, glyph/seed, progress, spare
  varying vec2 vUv;
  varying vec4 vCol;
  varying vec4 vData;
  void main() {
    vUv = uv;
    vCol = iCol;
    vData = iData;
    vec4 mv = modelViewMatrix * vec4(iPos.xyz, 1.0);
    float c = cos(iData.x);
    float s = sin(iData.x);
    vec2 q = position.xy * iPos.w;
    mv.xy += vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    gl_Position = projectionMatrix * mv;
  }
`;

export function createSmokeBillboardMaterial(map) {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: map } },
    vertexShader: BILLBOARD_VERT,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec4 vCol;
      varying vec4 vData;
      void main() {
        vec4 t = texture2D(uMap, vUv);
        float a = t.a * vCol.a;
        if (a < 0.004) discard;
        // Soft top-lit volume: brighter crown, darker underside
        vec3 col = vCol.rgb * t.rgb * (0.72 + 0.38 * vUv.y);
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false
  });
}

export function createShimmerBillboardMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: BILLBOARD_VERT,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec4 vCol;
      varying vec4 vData;
      void main() {
        vec2 p = vUv - 0.5;
        float mask = (1.0 - smoothstep(0.18, 0.5, length(p * vec2(1.25, 0.9))));
        float seed = vData.y;
        float wave = sin(vUv.y * 34.0 - uTime * 11.0 + sin(vUv.x * 9.0 + seed) * 2.4);
        float wave2 = sin(vUv.y * 21.0 + vUv.x * 6.0 - uTime * 7.0 + seed * 3.0);
        float w = wave * 0.6 + wave2 * 0.4;
        // Alternating light / dark rippling bands read as refracting hot air
        vec3 col = mix(vec3(0.08, 0.06, 0.05), vec3(1.0, 0.86, 0.66), step(0.0, w));
        float a = abs(w) * mask * vCol.a * 0.16;
        if (a < 0.003) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false
  });
}

export function createGlyphBillboardMaterial(atlas) {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: atlas } },
    vertexShader: BILLBOARD_VERT,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec4 vCol;
      varying vec4 vData;
      void main() {
        float idx = floor(vData.y + 0.5);
        vec2 cell = vec2(mod(idx, 4.0), 3.0 - floor(idx / 4.0));
        vec4 t = texture2D(uMap, (vUv + cell) * 0.25);
        vec3 col = vCol.rgb * t.a * vCol.a;
        if (dot(col, vec3(1.0)) < 0.003) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
}

/**
 * Fixed-capacity instanced billboard particle pool. One draw call, zero allocations after init.
 * Particles: position/velocity, gravity (negative = buoyant), drag, swirl around (cx, cz) with
 * radial pull, size curve, alpha envelope (fade-in, hold, fade-out), rotation, per-particle colour.
 */
export class BillboardPool {
  constructor(cap, material) {
    this.cap = cap;
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(base.index);
    geo.setAttribute('position', base.attributes.position);
    geo.setAttribute('uv', base.attributes.uv);
    this.posArr = new Float32Array(cap * 4);
    this.colArr = new Float32Array(cap * 4);
    this.dataArr = new Float32Array(cap * 4);
    this.iPos = new THREE.InstancedBufferAttribute(this.posArr, 4).setUsage(THREE.DynamicDrawUsage);
    this.iCol = new THREE.InstancedBufferAttribute(this.colArr, 4).setUsage(THREE.DynamicDrawUsage);
    this.iData = new THREE.InstancedBufferAttribute(this.dataArr, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', this.iPos);
    geo.setAttribute('iCol', this.iCol);
    geo.setAttribute('iData', this.iData);
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    this.geometry = geo;
    this._baseGeo = base;
    this.material = material;
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
    this._hasActive = false;
    this.cursor = 0;
    this.particles = [];
    for (let i = 0; i < cap; i++) {
      this.particles.push({
        active: false,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        gravity: 0, drag: 0, swirl: 0, pull: 0, cx: 0, cz: 0,
        size0: 1, size1: 1, alpha: 1, fadeIn: 0.1, fadeOut: 0.4,
        rot: 0, vrot: 0, r: 1, g: 1, b: 1, glyph: 0,
        life: 0, maxLife: 1
      });
    }
  }

  /** Claim a slot (free first, else recycle the one closest to death). Returns the particle struct. */
  spawn() {
    const { particles, cap } = this;
    for (let n = 0; n < cap; n++) {
      const i = (this.cursor + n) % cap;
      if (!particles[i].active) {
        this.cursor = (i + 1) % cap;
        return this._init(particles[i]);
      }
    }
    let best = particles[0];
    for (let i = 1; i < cap; i++) if (particles[i].life < best.life) best = particles[i];
    return this._init(best);
  }

  _init(p) {
    p.active = true;
    p.vx = 0; p.vy = 0; p.vz = 0;
    p.gravity = 0; p.drag = 0; p.swirl = 0; p.pull = 0;
    p.rot = 0; p.vrot = 0; p.glyph = 0;
    p.fadeIn = 0.1; p.fadeOut = 0.4;
    this._hasActive = true;
    this.mesh.visible = true;
    return p;
  }

  update(dt) {
    if (!this._hasActive) return;
    const { particles, posArr, colArr, dataArr } = this;
    let maxIdx = -1;
    for (let i = 0; i < this.cap; i++) {
      const p = particles[i];
      const o = i * 4;
      if (!p.active) {
        posArr[o + 3] = 0;
        colArr[o + 3] = 0;
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        posArr[o + 3] = 0;
        colArr[o + 3] = 0;
        continue;
      }
      maxIdx = i;
      const prog = 1 - p.life / p.maxLife;
      if (p.swirl !== 0 || p.pull !== 0) {
        const dx = p.x - p.cx;
        const dz = p.z - p.cz;
        const ang = p.swirl * dt;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const k = Math.max(0, 1 - p.pull * dt);
        p.x = p.cx + (dx * ca - dz * sa) * k;
        p.z = p.cz + (dx * sa + dz * ca) * k;
      }
      p.vy -= p.gravity * dt;
      if (p.drag > 0) {
        const d = Math.max(0, 1 - p.drag * dt);
        p.vx *= d; p.vy *= d; p.vz *= d;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rot += p.vrot * dt;
      const sizeT = 1 - Math.pow(1 - prog, 3);
      const fin = p.fadeIn > 0 ? Math.min(1, prog / p.fadeIn) : 1;
      const foStart = 1 - p.fadeOut;
      const fout = prog > foStart ? Math.max(0, 1 - (prog - foStart) / p.fadeOut) : 1;
      posArr[o] = p.x;
      posArr[o + 1] = p.y;
      posArr[o + 2] = p.z;
      posArr[o + 3] = p.size0 + (p.size1 - p.size0) * sizeT;
      colArr[o] = p.r;
      colArr[o + 1] = p.g;
      colArr[o + 2] = p.b;
      colArr[o + 3] = p.alpha * fin * fout;
      dataArr[o] = p.rot;
      dataArr[o + 1] = p.glyph;
      dataArr[o + 2] = prog;
    }
    this.geometry.instanceCount = maxIdx + 1;
    if (maxIdx >= 0) {
      this.mesh.visible = true;
      this.iPos.needsUpdate = true;
      this.iCol.needsUpdate = true;
      this.iData.needsUpdate = true;
    } else {
      this._hasActive = false;
      this.mesh.visible = false;
    }
  }

  reset() {
    for (let i = 0; i < this.cap; i++) {
      this.particles[i].active = false;
      this.posArr[i * 4 + 3] = 0;
      this.colArr[i * 4 + 3] = 0;
    }
    this.cursor = 0;
    this._hasActive = false;
    this.mesh.visible = false;
    this.geometry.instanceCount = 0;
    this.iPos.needsUpdate = true;
    this.iCol.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this._baseGeo.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Hex shards (instanced hex prisms with HDR glowing rims)
// ---------------------------------------------------------------------------
export function makeHexShardGeometry(radius = 0.17, depth = 0.045) {
  const geo = new THREE.CylinderGeometry(radius, radius, depth, 6, 1);
  geo.rotateX(Math.PI / 2);
  const pos = geo.attributes.position;
  const edge = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    edge[i] = Math.min(1, Math.hypot(pos.getX(i), pos.getY(i)) / radius);
  }
  geo.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));
  return geo;
}

export function createHexShardMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      attribute float aEdge;
      varying float vEdge;
      varying vec3 vColor;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vEdge = aEdge;
        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #else
          vColor = vec3(1.0);
        #endif
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vN = normalize(mat3(viewMatrix) * mat3(m) * normal);
        vec4 mv = viewMatrix * wp;
        vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vEdge;
      varying vec3 vColor;
      varying vec3 vN;
      varying vec3 vV;
      ${GLSL_SAFE_NORM}
      void main() {
        float fres = pow(max(1.0 - abs(dot(safeNorm(vN), safeNorm(vV))), 0.0), 2.0);
        float rim = pow(max(vEdge, 0.0), 8.0);
        vec3 col = vColor * (0.22 + fres * 0.55) + vColor * rim * 2.1 + vec3(1.0) * rim * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

// ---------------------------------------------------------------------------
// Cooling crack decal (hot ember → dark fissure, kept below the bloom threshold)
// ---------------------------------------------------------------------------
export function createCrackDecalMaterial(mask) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: mask },
      uHeat: { value: 1 },
      uOpacity: { value: 1 },
      uEmber: { value: new THREE.Color(0xff8a2a) },
      uDark: { value: new THREE.Color(0x120c08) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uHeat;
      uniform float uOpacity;
      uniform vec3 uEmber;
      uniform vec3 uDark;
      varying vec2 vUv;
      void main() {
        vec4 t = texture2D(uMap, vUv);
        float m = t.a;
        if (m < 0.01) discard;
        float r = length(vUv - 0.5) * 2.0;
        float coreLine = smoothstep(0.55, 1.0, t.r);
        float heat = uHeat * (1.0 - smoothstep(0.15, 0.95, r + (1.0 - uHeat) * 0.5));
        vec3 col = mix(uDark, uEmber * 1.05, clamp(coreLine * heat * 1.4, 0.0, 1.0));
        gl_FragColor = vec4(col, m * uOpacity);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
}

// ---------------------------------------------------------------------------
// Crown-of-light burst (view-space billboard, crown texture + procedural radial rays)
// ---------------------------------------------------------------------------
export function createCrownBurstMaterial(crownTex) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: crownTex },
      uOpacity: { value: 0 },
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0xffd257) }
    },
    vertexShader: GLSL_OBJECT_BILLBOARD_VERT,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uOpacity;
      uniform float uProgress;
      uniform float uTime;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv - 0.5;
        float r = length(p) * 2.0;
        float a = atan(p.y, p.x);
        float rays = pow(max(0.0, sin(a * 9.0 + uTime * 1.6)), 10.0) + 0.6 * pow(max(0.0, sin(a * 14.0 - uTime * 2.3)), 14.0);
        float rayMask = (1.0 - smoothstep(0.15, 1.0, r)) * smoothstep(0.08, 0.3, r);
        float halo = exp(-r * r * 7.0);
        // Crown occupies the central 60% of the quad
        vec2 cuv = (vUv - 0.5) / 0.6 + 0.5;
        vec4 crown = texture2D(uMap, clamp(cuv, 0.0, 1.0));
        float inCrown = step(0.0, cuv.x) * step(cuv.x, 1.0) * step(0.0, cuv.y) * step(cuv.y, 1.0);
        vec3 col = uColor * (rays * rayMask * 1.5 + halo * 0.9) + crown.rgb * crown.a * inCrown * 1.9;
        col *= uOpacity;
        if (dot(col, vec3(1.0)) < 0.003) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
}

// ---------------------------------------------------------------------------
// Invulnerability shimmer (Pawn Dash / spawn protection), readable by the opponent
// ---------------------------------------------------------------------------
export function createInvulnShimmerMaterial(colorHex = 0xffe066, accentHex = 0xffffff) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uColor: { value: new THREE.Color(colorHex) },
      uAccent: { value: new THREE.Color(accentHex) }
    },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vLocal;
      void main() {
        vLocal = position;
        vN = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColor;
      uniform vec3 uAccent;
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vLocal;
      ${GLSL_SAFE_NORM}
      void main() {
        float fres = pow(max(1.0 - abs(dot(safeNorm(vN), safeNorm(vV))), 0.0), 2.4);
        float scan = smoothstep(0.7, 1.0, sin(vLocal.y * 22.0 - uTime * 16.0) * 0.5 + 0.5);
        float phase = smoothstep(0.92, 1.0, sin(vLocal.y * 3.0 + uTime * 6.0) * 0.5 + 0.5);
        float hexish = smoothstep(0.85, 1.0, abs(sin(atan(vLocal.z, vLocal.x) * 12.0 + vLocal.y * 6.0)));
        vec3 col = uColor * (fres * 1.7 + scan * 0.35 + hexish * fres * 0.6) + uAccent * phase * 0.9 * fres;
        gl_FragColor = vec4(col * uOpacity, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending
  });
}

// ===========================================================================
// Multi-ability kit materials (Ultimates & tactical abilities). All HDR cores are intentional
// (> bloom threshold 1.15); every pow() base is clamped >= 0 (ANGLE / D3D11 NaN safety).
// ===========================================================================

/**
 * Knight "Spectral Cavalry Crest" / Iron Joust lance prow: sweeping crescent shock-prow on a
 * partial open cylinder (uv.x along the arc, uv.y up the wall). Flowing plasma-fire streaks
 * scroll backward, a blazing HDR crest edge rides the top, the arc tips taper out.
 */
export function createPlasmaCrestMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uSeed: { value: 0 },
      uColor: { value: new THREE.Color(0xffa64d) },
      uCore: { value: new THREE.Color(0xfff1c8) },
      uEdge: { value: new THREE.Color(0xff3b1f) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uSeed;
      uniform vec3 uColor;
      uniform vec3 uCore;
      uniform vec3 uEdge;
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      ${GLSL_NOISE}
      ${GLSL_SAFE_NORM}
      void main() {
        float tips = smoothstep(0.0, 0.2, vUv.x) * smoothstep(1.0, 0.8, vUv.x);
        float mid = 1.0 - abs(vUv.x - 0.5) * 2.0;
        // Crest edge: arc-shaped (taller in the middle), blazing HDR line
        float crestY = 0.62 + 0.3 * mid;
        float dy = (vUv.y - crestY) / 0.08;
        float crest = exp(-dy * dy);
        float body = smoothstep(crestY + 0.04, 0.05, vUv.y) * (0.35 + 0.65 * vUv.y);
        float n = vfxNoise3(vec3(vUv.x * 7.0 + uSeed, vUv.y * 4.0 - uTime * 6.0, uTime * 1.7));
        float n2 = vfxNoise3(vec3(vUv.x * 15.0 - uSeed, vUv.y * 9.0 - uTime * 11.0, uTime * 2.3));
        float streak = smoothstep(0.42, 0.9, n * 0.65 + n2 * 0.45);
        vec3 nrm = safeNorm(vNormalV);
        vec3 v = safeNorm(vViewPos);
        float rim = 1.0 - clamp(abs(dot(nrm, v)), 0.0, 1.0);
        float rim2 = rim * rim;
        vec3 col = uEdge * body * (0.7 + streak * 1.35);
        col += uColor * (body * streak * 1.6 + rim2 * body * 1.4);
        col += uCore * crest * (1.85 + streak * 0.95);
        col *= tips * uOpacity;
        if (dot(col, vec3(1.0)) < 0.004) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

/**
 * Energy beam on a unit open cylinder (local Z = beam axis, uv.y along the beam).
 * uMode 0 = blinding plasma core, 1 = electric outer sheath, 2 = targeting laser, 3 = vertical beacon.
 */
export function createEnergyBeamMaterial(mode = 0) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMode: { value: mode },
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uIntensity: { value: 1 },
      uLength: { value: 10 },
      uColor: { value: new THREE.Color(0x7df9ff) },
      uCore: { value: new THREE.Color(0xffffff) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uIntensity;
      uniform float uLength;
      uniform vec3 uColor;
      uniform vec3 uCore;
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      ${GLSL_NOISE}
      ${GLSL_SAFE_NORM}
      void main() {
        vec3 nrm = safeNorm(vNormalV);
        vec3 v = safeNorm(vViewPos);
        float facing = clamp(abs(dot(nrm, v)), 0.0, 1.0);
        float along = vUv.y * uLength;
        vec3 col;
        if (uMode < 0.5) {
          // Core: white-hot centre line, cyan fringe, fast travelling energy pulses
          float c = facing * facing;
          float c4 = c * c;
          float pulse = 0.75 + 0.25 * sin(along * 3.0 - uTime * 42.0);
          col = (uCore * c4 * 3.4 * pulse + uColor * c * 1.6) * smoothstep(0.0, 0.85, along);
        } else if (uMode < 1.5) {
          // Sheath: wispy electric plasma, brighter at the silhouette
          float rim = 1.0 - facing;
          float n = vfxNoise3(vec3(vUv.x * 9.0, along * 0.9 - uTime * 14.0, uTime * 3.0));
          float arcs = smoothstep(0.55, 0.95, n);
          col = uColor * (facing * 0.35 + rim * rim * 0.9 + arcs * 1.8) * smoothstep(0.0, 0.85, along);
        } else if (uMode < 2.5) {
          // Targeting laser: crisp line + marching energy ticks
          float c = facing * facing;
          float ticks = 0.55 + 0.45 * step(0.5, fract(along * 1.6 - uTime * 9.0));
          col = (uCore * c * c * 2.2 + uColor * c * 1.3) * ticks;
        } else {
          // Vertical beacon: rising bands, fades toward the sky
          float c = facing * facing;
          float bands = 0.6 + 0.4 * sin(along * 2.4 - uTime * 10.0);
          float top = 1.0 - clamp(vUv.y, 0.0, 1.0);
          col = (uCore * c * c * 2.4 + uColor * (c * 1.2 + 0.25)) * bands * (0.25 + top * 0.75);
        }
        col *= uOpacity * uIntensity;
        if (dot(col, vec3(1.0)) < 0.004) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

/** Bishop Prism Snare crystal: faceted HDR Fresnel rim, internal shimmering refraction bands. */
export function createPrismCrystalMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uPulse: { value: 0 },
      uColor: { value: new THREE.Color(0x7df9ff) },
      uAccent: { value: new THREE.Color(0xb48cff) }
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      void main() {
        vLocal = position;
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uPulse;
      uniform vec3 uColor;
      uniform vec3 uAccent;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      ${GLSL_SAFE_NORM}
      void main() {
        vec3 n = safeNorm(vNormalV);
        vec3 v = safeNorm(vViewPos);
        float facing = clamp(abs(dot(n, v)), 0.0, 1.0);
        float rim = 1.0 - facing;
        float bands = 0.5 + 0.5 * sin(vLocal.y * 22.0 - uTime * 6.0 + facing * 5.0);
        vec3 col = mix(uAccent, uColor, bands) * (0.55 + facing * 0.5);
        col += uColor * rim * rim * 2.4;
        col += vec3(1.0) * (uPulse * 1.6 + 0.2) * facing * facing * facing;
        gl_FragColor = vec4(col * uOpacity, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
}

/**
 * King "Solar Supernova Orb": boiling white-gold plasma sphere (uMode 0) or a soft corona halo
 * shell (uMode 1). Vertex-displaced granulation, cyan fringe, HDR core.
 */
export function createSupernovaMaterial(mode = 0) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMode: { value: mode },
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uCharge: { value: 1 },
      uCore: { value: new THREE.Color(0xfff3c4) },
      uMid: { value: new THREE.Color(0xffc23d) },
      uFringe: { value: new THREE.Color(0x4ef6ff) }
    },
    vertexShader: /* glsl */ `
      uniform float uMode;
      uniform float uTime;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      ${GLSL_NOISE}
      void main() {
        vLocal = position;
        float disp = uMode < 0.5 ? (vfxNoise3(position * 3.2 + vec3(0.0, uTime * 2.6, uTime * 1.3)) - 0.5) * 0.16 : 0.0;
        vec3 p = position + normal * disp;
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uCharge;
      uniform vec3 uCore;
      uniform vec3 uMid;
      uniform vec3 uFringe;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      ${GLSL_NOISE}
      ${GLSL_SAFE_NORM}
      void main() {
        vec3 n = safeNorm(vNormalV);
        vec3 v = safeNorm(vViewPos);
        float facing = clamp(abs(dot(n, v)), 0.0, 1.0);
        vec3 col;
        if (uMode < 0.5) {
          float g = vfxNoise3(vLocal * 6.0 + vec3(uTime * 1.8, -uTime * 2.2, uTime));
          float g2 = vfxNoise3(vLocal * 13.0 - vec3(0.0, uTime * 3.4, 0.0));
          float heat = clamp(facing * 0.8 + g * 0.35 + g2 * 0.2, 0.0, 1.0);
          col = mix(uFringe * 1.4, uMid * 1.8, smoothstep(0.1, 0.5, heat));
          col = mix(col, uCore * 3.6, smoothstep(0.55, 0.95, heat));
          col *= 0.7 + 0.3 * uCharge;
        } else {
          float rim = 1.0 - facing;
          float flick = 0.8 + 0.2 * sin(uTime * 17.0 + vLocal.y * 9.0);
          col = (uFringe * rim * rim * 1.6 + uMid * facing * facing * 0.5) * flick;
        }
        col *= uOpacity;
        if (dot(col, vec3(1.0)) < 0.004) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
}

/**
 * Ground lane telegraph (Knight Stampede chevron lanes / Bishop rail ground line): plane laid on
 * the floor, uv.y along the lane. Scrolling HDR chevrons, crisp edges, reveal sweep, danger fill.
 */
export function createLaneTelegraphMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uReveal: { value: 1 },
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color(0xffa64d) },
      uColor2: { value: new THREE.Color(0xff3b1f) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uReveal;
      uniform float uProgress;
      uniform vec3 uColor;
      uniform vec3 uColor2;
      varying vec2 vUv;
      void main() {
        float along = 1.0 - vUv.y;
        if (along > uReveal) discard;
        float x = abs(vUv.x - 0.5) * 2.0;
        float edge = smoothstep(0.78, 0.94, x) * (1.0 - smoothstep(0.94, 1.0, x));
        float chev = fract(along * 9.0 - x * 0.55 - uTime * 2.6);
        float chevron = smoothstep(0.0, 0.08, chev) * (1.0 - smoothstep(0.22, 0.32, chev)) * (1.0 - smoothstep(0.7, 0.95, x));
        float fill = (1.0 - x) * (0.08 + 0.22 * uProgress * uProgress);
        float tipFade = 1.0 - smoothstep(0.85, 1.0, along);
        float head = exp(-((along - uReveal) * 18.0) * ((along - uReveal) * 18.0));
        float pulse = 0.75 + 0.25 * sin(uTime * 18.0);
        vec3 col = uColor * (edge * 1.6 * pulse + chevron * 1.9 + head * 2.5) + uColor2 * fill;
        col *= uOpacity * (0.35 + 0.65 * tipFade);
        if (dot(col, vec3(1.0)) < 0.004) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });
}

/** Camera-facing 4-point star glint (Bishop scope glint): object billboard, HDR uIntensity. */
export function createGlintMaterial(colorHex = 0x9efaff) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) }
    },
    vertexShader: GLSL_OBJECT_BILLBOARD_VERT,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float core = exp(-r * r * 26.0);
        float hx = exp(-p.y * p.y * 900.0) * exp(-abs(p.x) * 2.6);
        float hy = exp(-p.x * p.x * 900.0) * exp(-abs(p.y) * 3.4);
        float halo = exp(-r * 4.5) * 0.35;
        float twinkle = 0.82 + 0.18 * sin(uTime * 23.0);
        vec3 col = (vec3(1.0) * core * 2.5 + uColor * (hx + hy) * 1.8 + uColor * halo) * uIntensity * twinkle;
        if (dot(col, vec3(1.0)) < 0.004) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending
  });
}
