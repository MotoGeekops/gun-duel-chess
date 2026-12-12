/** Shared, deterministic PBR finishes. Browser builds use tiled colour,
 * roughness and tangent-space normal maps. Node keeps the same palette
 * and surface parameters without requiring a canvas implementation.
 */
import * as THREE from 'three';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

const smooth = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function vnoise(x, y, px, py, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const x0 = ((ix % px) + px) % px;
  const y0 = ((iy % py) + py) % py;
  const x1 = (x0 + 1) % px;
  const y1 = (y0 + 1) % py;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}

function fbm(u, v, fx, fy, seed, octaves = 3) {
  let sum = 0, amp = 0.5, norm = 0, px = fx, py = fy;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(u * px, v * py, px, py, seed + o * 31);
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return sum / norm;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return { c, ctx };
}

function toTex(c, { srgb = false, repeat = [1, 1], aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

function normalFromHeight(heights, w, h, strength = 2.0, repeat = [1, 1]) {
  const { c, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const wm1 = w - 1;
  const hm1 = h - 1;

  for (let y = 0; y < h; y++) {
    const rowM = (y === 0 ? hm1 : y - 1) * w;
    const row0 = y * w;
    const rowP = (y === hm1 ? 0 : y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = x === 0 ? wm1 : x - 1;
      const xp = x === wm1 ? 0 : x + 1;
      const tl = heights[rowM + xm], tc = heights[rowM + x], tr = heights[rowM + xp];
      const ml = heights[row0 + xm],                         mr = heights[row0 + xp];
      const bl = heights[rowP + xm], bc = heights[rowP + x], br = heights[rowP + xp];
      const dx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
      const dy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
      const nx = -dx * strength;
      // Canvas rows run down while Three's flipped texture V runs up.
      const ny = dy * strength;
      const inv = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      const i = (row0 + x) * 4;
      d[i]     = (nx * inv + 128) | 0;
      d[i + 1] = (ny * inv + 128) | 0;
      d[i + 2] = (inv + 128) | 0;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return toTex(c, { srgb: false, repeat });
}

/**
 * Ultra-fine CNC-machined / satin-blued firearm steel maps (subtle oil-sheen +
 * microscopic directional lathe/mill grain — NEVER coarse stripes!).
 */
function createMachinedMetalMaps({
  baseRGB, brushAmp = 5, mottling = 7, roughBase = 0.30, roughVar = 0.11,
  normalStrength = 0.65, size = 256, seed = 101, repeat = [2, 2], scratchCount = 14
}) {
  const { c: colC, ctx: colCtx } = makeCanvas(size, size);
  const { c: rghC, ctx: rghCtx } = makeCanvas(size, size);
  const colImg = colCtx.createImageData(size, size);
  const rghImg = rghCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);
  const rand = mulberry32(seed + 777);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Very fine satin directional machining + subtle blasted micro-pebble + oil mottling
      const brush = (vnoise(u * 16, v * 256, 16, 256, seed) - 0.5) * 0.65
                  + (vnoise(u * 48, v * 384, 48, 384, seed + 29) - 0.5) * 0.35;
      const micro = (vnoise(u * 192, v * 192, 192, 192, seed + 67) - 0.5) * 0.5;
      const oilPatch = fbm(u, v, 5, 5, seed + 19, 3) - 0.5;

      heights[y * size + x] = clamp(0.5 + brush * 0.25 + micro * 0.22 + oilPatch * 0.10, 0, 1);

      const delta = brush * brushAmp + micro * (brushAmp * 0.6) + oilPatch * mottling;
      const idx = (y * size + x) * 4;
      colImg.data[idx]     = clamp(Math.round(baseRGB[0] + delta), 0, 255);
      colImg.data[idx + 1] = clamp(Math.round(baseRGB[1] + delta), 0, 255);
      colImg.data[idx + 2] = clamp(Math.round(baseRGB[2] + delta * 1.04), 0, 255);
      colImg.data[idx + 3] = 255;

      const rVal = clamp(roughBase + oilPatch * roughVar - brush * (roughVar * 0.45), 0.10, 0.96);
      const rb = Math.round(rVal * 255);
      rghImg.data[idx] = rghImg.data[idx + 1] = rghImg.data[idx + 2] = rb;
      rghImg.data[idx + 3] = 255;
    }
  }

  // Hairline realistic handling wear micro-scratches
  for (let s = 0; s < scratchCount; s++) {
    let sx = rand() * size;
    let sy = rand() * size;
    const ang = (rand() - 0.5) * 0.5;
    const len = 12 + rand() * 34;
    const bright = 4 + rand() * 7;
    for (let t = 0; t < len; t++) {
      const px = ((Math.floor(sx + Math.cos(ang) * t) % size) + size) % size;
      const py = ((Math.floor(sy + Math.sin(ang) * t) % size) + size) % size;
      const fade = Math.sin((t / len) * Math.PI);
      const idx = (py * size + px) * 4;
      colImg.data[idx]     = clamp(colImg.data[idx] + bright * fade, 0, 255);
      colImg.data[idx + 1] = clamp(colImg.data[idx + 1] + bright * fade, 0, 255);
      colImg.data[idx + 2] = clamp(colImg.data[idx + 2] + bright * fade, 0, 255);
      rghImg.data[idx] = rghImg.data[idx + 1] = rghImg.data[idx + 2] =
        clamp(rghImg.data[idx] - 18 * fade, 24, 255);
      heights[py * size + px] = clamp(heights[py * size + px] - 0.04 * fade, 0, 1);
    }
  }

  colCtx.putImageData(colImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);
  return {
    map: toTex(colC, { srgb: true, repeat }),
    roughnessMap: toTex(rghC, { srgb: false, repeat }),
    normalMap: normalFromHeight(heights, size, size, normalStrength, repeat)
  };
}

// Two-over-two carbon twill. The alternating strand direction is also
// present in the normal and roughness maps under grazing light.
function twill(u, v, repeat) {
  const x = u * repeat, y = v * repeat;
  const warp = (Math.floor(x) + Math.floor(y)) % 4 < 2;
  const across = warp ? x : y;
  const curve = Math.sin(Math.PI * (across % 1));
  return 0.12 + curve * (warp ? 0.70 : 0.48) + 0.06 * Math.cos(across * Math.PI * 6);
}

/** Bead-blasted phosphate / tactical polymer stipple / diamond checkering maps. */
function createStippledMaps({
  baseRGB, roughBase = 0.78, roughVar = 0.12, freq = 64,
  diamond = false, weave = false, normalStrength = 2.6, size = 256, seed = 303, repeat = [3, 3]
}) {
  const { c: colC, ctx: colCtx } = makeCanvas(size, size);
  const { c: rghC, ctx: rghCtx } = makeCanvas(size, size);
  const colImg = colCtx.createImageData(size, size);
  const rghImg = rghCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let hVal;
      if (weave) {
        hVal = twill(u, v, freq);
      } else if (diamond) {
        const a = Math.abs((((u + v) * freq) % 1 + 1) % 1 - 0.5) * 2;
        const b = Math.abs((((u - v) * freq) % 1 + 1) % 1 - 0.5) * 2;
        const pyr = Math.min(1 - a, 1 - b);
        const micro = (vnoise(u * 128, v * 128, 128, 128, seed) - 0.5) * 0.06;
        hVal = clamp(Math.pow(clamp(pyr, 0, 1), 0.72) + micro, 0, 1);
      } else {
        const pebble = fbm(u, v, freq, freq, seed, 2);
        const macro = fbm(u, v, 6, 6, seed + 41, 2) - 0.5;
        hVal = clamp(pebble * 0.78 + 0.11 + macro * 0.14, 0, 1);
      }
      heights[y * size + x] = hVal;

      const shade = (hVal - 0.5) * (weave ? 26 : diamond ? 22 : 13);
      const idx = (y * size + x) * 4;
      colImg.data[idx]     = clamp(Math.round(baseRGB[0] + shade), 0, 255);
      colImg.data[idx + 1] = clamp(Math.round(baseRGB[1] + shade), 0, 255);
      colImg.data[idx + 2] = clamp(Math.round(baseRGB[2] + shade), 0, 255);
      colImg.data[idx + 3] = 255;

      const rVal = clamp(roughBase + (0.5 - hVal) * roughVar, 0.14, 0.96);
      const rb = Math.round(rVal * 255);
      rghImg.data[idx] = rghImg.data[idx + 1] = rghImg.data[idx + 2] = rb;
      rghImg.data[idx + 3] = 255;
    }
  }
  colCtx.putImageData(colImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);
  return {
    map: toTex(colC, { srgb: true, repeat }),
    roughnessMap: toTex(rghC, { srgb: false, repeat }),
    normalMap: normalFromHeight(heights, size, size, normalStrength, repeat)
  };
}

/**
 * Exhibition hand-rubbed oiled American Walnut gunstock wood.
 * Long grain flows cleanly along u (lengthwise along gunstock Z!), with deep
 * figured dark streaks, warm honey undertones, and fine open wood pores.
 */
function createWalnutMaps({ checkered = false, size = 320, seed = 505, repeat = [1.5, 1.5] } = {}) {
  const { c: colC, ctx: colCtx } = makeCanvas(size, size);
  const { c: rghC, ctx: rghCtx } = makeCanvas(size, size);
  const colImg = colCtx.createImageData(size, size);
  const rghImg = rghCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  const cBase = [109, 61, 33];
  const cDark = [32, 16, 8];
  const cWarm = [163, 95, 48];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Gentle lengthwise flow (u = Z along stock, v = Y up stock)
      const warp = (fbm(u, v, 2, 5, seed, 3) - 0.5) * 1.45
                 + (vnoise(u * 6, v * 20, 6, 20, seed + 13) - 0.5) * 0.25;
      const ring = 0.5 + 0.5 * Math.sin(Math.PI * 2 * (v * 7 + warp));
      const grain = Math.pow(ring, 4.0);
      const fiber = (vnoise(u * 24, v * 160, 24, 160, seed + 37) - 0.5) * 0.22;
      const pore = Math.max(0, vnoise(u * 48, v * 192, 48, 192, seed + 19) - 0.72) * 2.6;
      const warmBand = fbm(u, v, 2, 4, seed + 71, 2);

      let r = lerp(cBase[0], cDark[0], grain * 0.68) + (cWarm[0] - cBase[0]) * (warmBand - 0.5) * 0.55 + fiber * 16 - pore * 20;
      let g = lerp(cBase[1], cDark[1], grain * 0.68) + (cWarm[1] - cBase[1]) * (warmBand - 0.5) * 0.55 + fiber * 12 - pore * 14;
      let b = lerp(cBase[2], cDark[2], grain * 0.68) + (cWarm[2] - cBase[2]) * (warmBand - 0.5) * 0.55 + fiber * 8 - pore * 8;

      let hVal = clamp(0.55 - grain * 0.18 - pore * 0.40 + fiber * 0.17, 0, 1);
      let rough = clamp(0.42 + pore * 0.34 + grain * 0.08, 0.22, 0.94);

      if (checkered) {
        const freq = 24;
        const a = Math.abs((((u + v) * freq) % 1 + 1) % 1 - 0.5) * 2;
        const b2 = Math.abs((((u - v) * freq) % 1 + 1) % 1 - 0.5) * 2;
        const pyr = clamp(Math.min(1 - a, 1 - b2), 0, 1);
        hVal = clamp(pyr * 0.85 + hVal * 0.15, 0, 1);
        const grooveDark = 0.56 + 0.44 * pyr;
        r *= grooveDark; g *= grooveDark; b *= grooveDark;
        rough = clamp(0.68 + (1 - pyr) * 0.24, 0.25, 0.98);
      }

      heights[y * size + x] = hVal;
      const idx = (y * size + x) * 4;
      colImg.data[idx]     = clamp(Math.round(r), 0, 255);
      colImg.data[idx + 1] = clamp(Math.round(g), 0, 255);
      colImg.data[idx + 2] = clamp(Math.round(b), 0, 255);
      colImg.data[idx + 3] = 255;
      const rb = Math.round(rough * 255);
      rghImg.data[idx] = rghImg.data[idx + 1] = rghImg.data[idx + 2] = rb;
      rghImg.data[idx + 3] = 255;
    }
  }
  colCtx.putImageData(colImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);
  return {
    map: toTex(colC, { srgb: true, repeat }),
    roughnessMap: toTex(rghC, { srgb: false, repeat }),
    normalMap: normalFromHeight(heights, size, size, checkered ? 3.2 : 1.0, repeat)
  };
}

/**
 * Stenciled military ordnance tube texture (Olive Drab + yellow HE bands +
 * HORIZONTALLY oriented crisp military stencil text along cylinder length!).
 * Note: CylinderGeometry after rotateX(PI/2) maps u around circumference and
 * v along +Z (v=0 at rear -Z, v=1 at front +Z), so drawing rotated 90 deg
 * makes text run cleanly lengthwise along both left & right sides of the tube!
 */
function createOrdnanceTubeTexture() {
  const w = 512, h = 512;
  const { c, ctx } = makeCanvas(w, h);
  const { c: rc, ctx: rctx } = makeCanvas(w, h);

  const img = ctx.createImageData(w, h);
  const rimg = rctx.createImageData(w, h);
  const heights = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const n = fbm(u, v, 8, 8, 901, 3) - 0.5;
      const grain = (twill(u, v, 64) - 0.5) * 0.65;
      heights[y * w + x] = clamp(0.5 + n * 0.25 + grain * 0.2, 0, 1);
      const i = (y * w + x) * 4;
      img.data[i]     = clamp(Math.round(58 + n * 14 + grain * 6), 0, 255);
      img.data[i + 1] = clamp(Math.round(69 + n * 16 + grain * 6), 0, 255);
      img.data[i + 2] = clamp(Math.round(50 + n * 12 + grain * 5), 0, 255);
      img.data[i + 3] = 255;
      const rv = clamp(Math.round((0.61 + n * 0.14 - grain * 0.25) * 255), 50, 240);
      rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = rv;
      rimg.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);

  // Yellow HE circumference rings near front (y ~ 74) and dark warning band near rear (y ~ 426)
  ctx.fillStyle = 'rgba(218, 168, 42, 0.88)';
  ctx.fillRect(0, 62, w, 16);
  ctx.fillRect(0, 84, w, 5);
  ctx.fillStyle = 'rgba(20, 22, 18, 0.72)';
  ctx.fillRect(0, 428, w, 12);

  // v=1 maps to the forward end. Centre the text between the raised bands.
  const drawSideStencil = (uCenter, isRightSide) => {
    ctx.save();
    ctx.translate(uCenter, 256);
    ctx.rotate(isRightSide ? -Math.PI / 2 : Math.PI / 2);
    ctx.textAlign = 'center';
    const frontX = isRightSide ? 116 : -116;
    const rearX = isRightSide ? -105 : 105;  // cleanly centered between clamps z=-0.14 and z=0.08!
    ctx.fillStyle = 'rgba(234, 224, 188, 0.88)';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('M84-R  84MM', frontX, -3);
    ctx.font = 'bold 9px monospace';
    ctx.fillStyle = 'rgba(228, 214, 174, 0.80)';
    ctx.fillText('HE-AT // LOT 04', frontX, 13);
    ctx.fillStyle = 'rgba(232, 184, 52, 0.90)';
    ctx.font = 'bold 9px monospace';
    ctx.fillText('BACKBLAST DANGER', rearX, 4);
    ctx.restore();
  };
  drawSideStencil(128, false);
  drawSideStencil(384, true);

  return {
    map: toTex(c, { srgb: true, repeat: [1, 1] }),
    roughnessMap: toTex(rc, { srgb: false, repeat: [1, 1] }),
    normalMap: normalFromHeight(heights, w, h, 1.1, [1, 1])
  };
}

/** Stenciled 7.62mm NATO steel ammo box texture for Queen's M134D Minigun. */
function createAmmoBoxTexture() {
  const w = 256, h = 256;
  const { c, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#364030';
  ctx.fillRect(0, 0, w, h);
  // Subtle painted steel mottling
  const rand = mulberry32(812);
  for (let i = 0; i < 600; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(rand() * w, rand() * h, 4 + rand() * 14, 2 + rand() * 8);
  }
  ctx.strokeStyle = 'rgba(18, 22, 16, 0.55)';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, w - 20, h - 20);
  ctx.fillStyle = 'rgba(232, 196, 74, 0.88)';
  ctx.font = 'bold 24px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('7.62MM NATO', w / 2, 104);
  ctx.font = 'bold 16px monospace';
  ctx.fillText('4000 RDS LINKED M13', w / 2, 134);
  ctx.font = 'bold 13px monospace';
  ctx.fillStyle = 'rgba(220, 214, 186, 0.72)';
  ctx.fillText('LOT GDC-Q01 // BALL M80', w / 2, 162);
  return toTex(c, { srgb: true, repeat: [1, 1] });
}


/**
 * Run a canvas texture generator only when a DOM is available. Returns null in Node / headless
 * tests (or if canvas creation throws), so callers fall back to solid-colour PBR materials.
 */
function tryTextures(fn) {
  if (typeof document === 'undefined') return null;
  try {
    return fn();
  } catch {
    return null;
  }
}

const rgbHex = ([r, g, b]) => (r << 16) | (g << 8) | b;

/**
 * Textured PBR material from { map, roughnessMap, normalMap } maps, or a solid-colour equivalent
 * (fallbackHex + fallbackRoughness) when no maps could be generated.
 */
function pbrMaterial(maps, { fallbackHex, fallbackRoughness, normalScale, physical = false, ...params }) {
  const p = { ...params };
  if (maps) {
    p.map = maps.map;
    p.roughnessMap = maps.roughnessMap;
    p.normalMap = maps.normalMap;
    p.normalScale = new THREE.Vector2(normalScale, normalScale);
    p.roughness = 1.0;
  } else {
    p.color = fallbackHex;
    p.roughness = fallbackRoughness;
  }
  return physical ? new THREE.MeshPhysicalMaterial(p) : new THREE.MeshStandardMaterial(p);
}

let cachedPalette = null;

/** Shared (never disposed) weapon palette, generated lazily on first use. */
export function getWeaponMaterials() {
  if (cachedPalette) return cachedPalette;

  const metal = (opts) => tryTextures(() => createMachinedMetalMaps(opts));
  const stipple = (opts) => tryTextures(() => createStippledMaps(opts));

  // Cold CNC-machined blued gunmetal steel (ultra-fine satin grain, zero chunky striping!)
  const bluedRGB = [63, 74, 90];
  const blued = metal({
    baseRGB: bluedRGB, brushAmp: 5, mottling: 7,
    roughBase: 0.30, roughVar: 0.11, normalStrength: 0.65, seed: 101, repeat: [2, 2]
  });
  // Bead-blasted dark phosphate / hard-coat anodized aluminum
  const darkPhosRGB = [39, 45, 53];
  const darkPhos = stipple({
    baseRGB: darkPhosRGB, roughBase: 0.52, roughVar: 0.10,
    freq: 72, diamond: false, normalStrength: 0.9, seed: 202, repeat: [3, 3]
  });
  // Brushed stainless steel / machined chrome (calibrated so it shines cleanly without blooming!)
  const stainlessRGB = [176, 184, 194];
  const stainless = metal({
    baseRGB: stainlessRGB, brushAmp: 6, mottling: 6,
    roughBase: 0.24, roughVar: 0.08, normalStrength: 0.55, seed: 303, repeat: [2, 2]
  });
  // Heat-blued tempered muzzle steel (dark charcoal with subtle purple-bronze heat tint)
  const heatSteelRGB = [79, 73, 87];
  const heatSteel = metal({
    baseRGB: heatSteelRGB, brushAmp: 6, mottling: 10,
    roughBase: 0.32, roughVar: 0.12, normalStrength: 0.65, seed: 353, repeat: [2, 2]
  });
  // Matte tactical polymer
  const polymerRGB = [24, 27, 32];
  const polymer = stipple({
    baseRGB: polymerRGB, roughBase: 0.80, roughVar: 0.10,
    freq: 64, diamond: false, normalStrength: 1.4, seed: 404, repeat: [4, 4]
  });
  // Aggressive crisp diamond-checkered grip polymer
  const gripRGB = [33, 36, 41];
  const gripStipple = stipple({
    baseRGB: gripRGB, roughBase: 0.84, roughVar: 0.12,
    freq: 20, diamond: true, normalStrength: 1.25, seed: 444, repeat: [2, 2]
  });
  const carbon = stipple({
    baseRGB: [43, 49, 56], roughBase: 0.47, roughVar: 0.26,
    freq: 32, weave: true, normalStrength: 0.65, seed: 472, repeat: [2, 2]
  });
  // Lengthwise exhibition oiled walnut & checkered walnut
  const walnut = tryTextures(() => createWalnutMaps({ checkered: false, seed: 505, repeat: [1.4, 1.4] }));
  const walnutCheck = tryTextures(() => createWalnutMaps({ checkered: true, seed: 515, repeat: [1.8, 1.8] }));
  // Rich burnished 18k Royal Gold (deep authentic museum gold, NOT washed-out butter yellow!)
  const goldRGB = [225, 163, 58];
  const gold = metal({
    baseRGB: goldRGB, brushAmp: 7, mottling: 8,
    roughBase: 0.24, roughVar: 0.09, normalStrength: 0.55, seed: 606, repeat: [2, 2], scratchCount: 12
  });
  // Cartridge brass
  const brassRGB = [197, 148, 70];
  const brass = metal({
    baseRGB: brassRGB, brushAmp: 6, mottling: 8,
    roughBase: 0.26, roughVar: 0.10, normalStrength: 0.5, seed: 656, repeat: [2, 2], scratchCount: 10
  });
  // Burnished induction-coil & bullet-jacket copper
  const copperRGB = [192, 102, 56];
  const copper = metal({
    baseRGB: copperRGB, brushAmp: 7, mottling: 8,
    roughBase: 0.26, roughVar: 0.10, normalStrength: 0.55, seed: 707, repeat: [2, 2], scratchCount: 10
  });
  // Titanium-Nitride (TiN) match barrel gold-bronze finish for Pistol chamber/barrel
  const tinGoldRGB = [196, 158, 72];
  const tinGold = metal({
    baseRGB: tinGoldRGB, brushAmp: 5, mottling: 6,
    roughBase: 0.20, roughVar: 0.08, normalStrength: 0.45, seed: 737, repeat: [2, 2], scratchCount: 6
  });
  const ordnance = tryTextures(() => createOrdnanceTubeTexture());
  const ammoBoxMap = tryTextures(() => createAmmoBoxTexture());

  cachedPalette = {
    steel: pbrMaterial(blued, {
      physical: true, anisotropy: 0.48,
      fallbackHex: rgbHex(bluedRGB), fallbackRoughness: 0.30, normalScale: 0.28, metalness: 0.88
    }),
    matteMetal: pbrMaterial(darkPhos, {
      fallbackHex: rgbHex(darkPhosRGB), fallbackRoughness: 0.52, normalScale: 0.35, metalness: 0.72
    }),
    chrome: pbrMaterial(stainless, {
      physical: true, anisotropy: 0.56,
      fallbackHex: rgbHex(stainlessRGB), fallbackRoughness: 0.24, normalScale: 0.24, metalness: 0.92
    }),
    heatSteel: pbrMaterial(heatSteel, {
      fallbackHex: rgbHex(heatSteelRGB), fallbackRoughness: 0.32, normalScale: 0.28, metalness: 0.88
    }),
    tinGold: pbrMaterial(tinGold, {
      fallbackHex: rgbHex(tinGoldRGB), fallbackRoughness: 0.20, normalScale: 0.22, metalness: 0.94
    }),
    polymer: pbrMaterial(polymer, {
      fallbackHex: rgbHex(polymerRGB), fallbackRoughness: 0.80, normalScale: 0.55, metalness: 0.05
    }),
    gripStipple: pbrMaterial(gripStipple, {
      fallbackHex: rgbHex(gripRGB), fallbackRoughness: 0.84, normalScale: 0.95, metalness: 0.04
    }),
    carbon: pbrMaterial(carbon, {
      physical: true, fallbackHex: 0x2b3138, fallbackRoughness: 0.47, normalScale: 0.36,
      metalness: 0.10, clearcoat: 0.33, clearcoatRoughness: 0.32
    }),
    rubber: new THREE.MeshStandardMaterial({
      color: 0x15171b, roughness: 0.92, metalness: 0.02
    }),
    walnut: pbrMaterial(walnut, {
      physical: true, fallbackHex: 0x6d3d21, fallbackRoughness: 0.46, normalScale: 0.42, metalness: 0.0,
      clearcoat: 0.38, clearcoatRoughness: 0.28, specularIntensity: 0.72
    }),
    walnutCheckered: pbrMaterial(walnutCheck, {
      physical: true, fallbackHex: 0x3c2414, fallbackRoughness: 0.72, normalScale: 0.9, metalness: 0.0,
      clearcoat: 0.14, clearcoatRoughness: 0.46
    }),
    gold: pbrMaterial(gold, {
      physical: true, anisotropy: 0.34, clearcoat: 0.18, clearcoatRoughness: 0.20,
      fallbackHex: rgbHex(goldRGB), fallbackRoughness: 0.24, normalScale: 0.26, metalness: 0.94
    }),
    brass: pbrMaterial(brass, {
      physical: true, anisotropy: 0.38,
      fallbackHex: rgbHex(brassRGB), fallbackRoughness: 0.26, normalScale: 0.24, metalness: 0.90
    }),
    copper: pbrMaterial(copper, {
      fallbackHex: rgbHex(copperRGB), fallbackRoughness: 0.26, normalScale: 0.28, metalness: 0.92
    }),
    ordnanceTube: pbrMaterial(ordnance, {
      fallbackHex: 0x3a4532, fallbackRoughness: 0.68, normalScale: 0.38, metalness: 0.20
    }),
    ordnanceMetal: new THREE.MeshStandardMaterial({
      color: 0x394333, roughness: 0.54, metalness: 0.42
    }),
    ammoBox: new THREE.MeshStandardMaterial(
      ammoBoxMap
        ? { map: ammoBoxMap, roughness: 0.56, metalness: 0.48 }
        : { color: 0x364030, roughness: 0.56, metalness: 0.48 }
    ),
    boreDark: new THREE.MeshStandardMaterial({
      color: 0x050608, roughness: 0.98, metalness: 0.04
    }),
    shellRed: new THREE.MeshStandardMaterial({
      color: 0x9e1921, roughness: 0.42, metalness: 0.06
    }),
    warheadRed: new THREE.MeshStandardMaterial({
      color: 0x9c2c1b, roughness: 0.40, metalness: 0.34
    }),
    warheadYellow: new THREE.MeshStandardMaterial({
      color: 0xdba92c, roughness: 0.42, metalness: 0.18
    }),
    reflexGlass: new THREE.MeshPhysicalMaterial({
      color: 0x56cbd5, roughness: 0.08, metalness: 0.08, transparent: true,
      opacity: 0.34, depthWrite: false, clearcoat: 1, clearcoatRoughness: 0.06,
      iridescence: 0.65, iridescenceIOR: 1.44, iridescenceThicknessRange: [230, 330]
    }),
    opticGlass: new THREE.MeshPhysicalMaterial({
      color: 0x0a3842, emissive: 0x052331, emissiveIntensity: 0.42,
      roughness: 0.075, metalness: 0.18, iridescenceThicknessRange: [250, 390],
      clearcoat: 1.0, clearcoatRoughness: 0.02, reflectivity: 1.0,
      iridescence: 0.92, iridescenceIOR: 1.48
    }),
    lensGlass: new THREE.MeshPhysicalMaterial({
      color: 0xc2e2f5, emissive: 0x243b4c, emissiveIntensity: 0.3,
      roughness: 0.06, metalness: 0.1, clearcoat: 1.0
    }),
    plasmaGlass: new THREE.MeshPhysicalMaterial({
      color: 0x9aeaff, roughness: 0.08, metalness: 0.06,
      transparent: true, opacity: 0.24, clearcoat: 1.0, depthWrite: false
    }),
    tritiumGreen: new THREE.MeshStandardMaterial({
      color: 0x4cff84, emissive: 0x1aff60, emissiveIntensity: 2.6, roughness: 0.2
    }),
    fiberRed: new THREE.MeshStandardMaterial({
      color: 0xff3b28, emissive: 0xff2211, emissiveIntensity: 2.4, roughness: 0.2
    }),
    // Deep electric sapphire-cyan plasma (vivid HDR glow without blowing out to solid flat white!)
    plasmaGlow: new THREE.MeshStandardMaterial({
      color: 0x1cc8ff, emissive: 0x00bfff, emissiveIntensity: 2.2, roughness: 0.12
    }),
    // Refined metallic team trims (champagne-titanium for White, deep anodized crimson for Black)
    wTrim: new THREE.MeshStandardMaterial({
      color: 0xc7b58e, roughness: 0.30, metalness: 0.78
    }),
    bTrim: new THREE.MeshStandardMaterial({
      color: 0x981d32, roughness: 0.32, metalness: 0.74
    }),
    // Realistic satin boxwood-ivory (never blows out to neon white!) & espresso ebony for King
    ivory: new THREE.MeshPhysicalMaterial({
      color: 0xc8b594, roughness: 0.44, metalness: 0.02,
      clearcoat: 0.36, clearcoatRoughness: 0.28
    }),
    ebony: new THREE.MeshPhysicalMaterial({
      color: 0x1a1513, roughness: 0.44, metalness: 0.04,
      clearcoat: 0.42, clearcoatRoughness: 0.24
    })
  };

  return cachedPalette;
}
