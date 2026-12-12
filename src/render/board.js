/**
 * 3D Chessboard: handcrafted heirloom tournament board â€” satin-lacquered
 * ivory-maple / walnut squares with micro-beveled seams, a molded dark walnut
 * frame with a maple + brass pinstripe inlay and engraved ivory coordinates,
 * plus square highlighting and arena boundary visuals.
 */

import * as THREE from 'three';
import { applyWindowLight } from './lighting.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const SQUARE_SIZE = 2.0;
export const BOARD_SIZE = SQUARE_SIZE * 8; // 16.0
export const BOARD_HALF = BOARD_SIZE / 2;  // 8.0

// Outer frame footprint (matches the room's chessboard collider: Â±8.9, y -0.80..0.0)
const FRAME_HALF = BOARD_HALF + 0.9;
const FRAME_BOTTOM = -0.8;
const FIELD_Y = -0.055; // flat coordinate band of the frame
const LABEL_INSET = 0.49; // label centre, measured in from the frame's outer edge
const TILE_BEVEL = 0.016;
const TILE_DEPTH = 0.12;

/**
 * Convert square index (0..63) to 3D world position on board top (y = 0).
 */
export function sqToWorld(sq, y = 0) {
  const row = sq >> 3;
  const col = sq & 7;
  return new THREE.Vector3(
    (col - 3.5) * SQUARE_SIZE,
    y,
    (row - 3.5) * SQUARE_SIZE
  );
}

/**
 * Convert world (x, z) to square index (0..63), or -1 if outside the board.
 */
export function worldToSq(x, z) {
  const col = Math.floor(x / SQUARE_SIZE + 4);
  const row = Math.floor(z / SQUARE_SIZE + 4);
  if (row < 0 || row > 7 || col < 0 || col > 7) return -1;
  return (row << 3) | col;
}

// ---------------------------------------------------------------------------
// Procedural planar hardwood textures (tileable in both directions).
// Grain streaks vary along u and run long along v.
// ---------------------------------------------------------------------------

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

const smoothstep = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Periodic value noise prepared one texture row at a time: `row(y)` resolves the lattice row and
 * smoothstep weight once, `at(x)` then costs four reads. Produces exactly the same values as a
 * per-pixel (x, y) lookup on the same mulberry32 lattice, ~3x faster in the per-pixel loops.
 */
function makeRowNoise(seed, px, py) {
  const rand = mulberry32(seed);
  const grid = new Float32Array(px * py);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  let r0 = 0;
  let r1 = 0;
  let fy = 0;
  return {
    row(y) {
      const iy = Math.floor(y);
      const f = y - iy;
      fy = f * f * (3 - 2 * f);
      let y0 = iy % py;
      if (y0 < 0) y0 += py;
      r0 = y0 * px;
      r1 = (y0 + 1 === py ? 0 : y0 + 1) * px;
    },
    at(x) {
      const ix = Math.floor(x);
      let fx = x - ix;
      fx = fx * fx * (3 - 2 * fx);
      let x0 = ix % px;
      if (x0 < 0) x0 += px;
      const x1 = x0 + 1 === px ? 0 : x0 + 1;
      const g00 = grid[r0 + x0];
      const g01 = grid[r1 + x0];
      const a = g00 + (grid[r0 + x1] - g00) * fx;
      return a + (g01 + (grid[r1 + x1] - g01) * fx - a) * fy;
    }
  };
}

const hexRGB = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];

// Shared by the board veneers and turned pieces. Data textures run bottom-up,
// so the Sobel Y derivative below already points along positive texture V.
export function createWoodTextures({
  base, grain, pore, fleck, seed, width = 256, stripes = 14, contrast = 0.6,
  poreAmt = 0.5, figure = 0.35, toneVar = 0.18, turned = false
}) {
  const W = width;
  const H = 256;
  const d = new Uint8ClampedArray(W * H * 4);
  const rd = new Uint8ClampedArray(d.length);
  const heights = new Float32Array(W * H);

  const warpN = makeRowNoise(seed, 6, 5);
  const fineN = makeRowNoise(seed + 17, 48, 24);
  const fleckN = makeRowNoise(seed + 17, 48, 24); // same lattice as fineN, rows offset by +3
  const fiberN = makeRowNoise(seed + 41, 160, 10);
  const poreN = makeRowNoise(seed + 59, 256, 40);
  const toneN = makeRowNoise(seed + 83, 4, 3);
  const cB = hexRGB(base);
  const cG = hexRGB(grain);
  const cP = hexRGB(pore);
  const cF = hexRGB(fleck);
  const dG0 = cG[0] - cB[0];
  const dG1 = cG[1] - cB[1];
  const dG2 = cG[2] - cB[2];

  const flatT = 0.1 * contrast;
  const TWO_PI = Math.PI * 2;

  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    const fade = turned ? smoothstep(0.0, 0.05, v) * (1 - smoothstep(0.91, 0.99, v)) : 1;
    warpN.row(v * 5);
    fineN.row(v * 24);
    fleckN.row(v * 24 + 3);
    fiberN.row(v * 10);
    poreN.row(v * 40);
    toneN.row(v * 3);
    const cathPhase = v * Math.PI * 4;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      // Gently wandering long grain with soft cathedral arches
      const warp =
        (warpN.at(u * 6) - 0.5) * 2.2 +
        (fineN.at(u * 48) - 0.5) * 0.3 +
        figure * Math.sin(cathPhase + warpN.at(u * 6 + 3) * 4) * 0.5;
      const phase = TWO_PI * (u * stripes + warp);
      const ring = 0.5 + 0.5 * Math.sin(phase);
      const r2 = ring * ring;
      // A pale springwood shoulder followed by a narrow, dense latewood line.
      const late = r2 * r2 * r2 - 0.15 * Math.cos(phase - 0.8);
      const fiber = fiberN.at(u * 160); // fine long-grain fibres
      const pr = poreN.at(u * 256) - 0.66;
      const poreD = pr > 0 ? Math.pow(pr / 0.34, 1.4) * fade : 0;
      const tone = (toneN.at(u * 4) - 0.5) * toneVar;
      const fl = fleckN.at(u * 48 + 7) - 0.74;
      const fleckAmt = fl > 0 ? fl * 2.4 * fade : 0;

      let t = late * contrast + (fiber - 0.5) * 0.16 + tone;
      t = flatT + (t - flatT) * fade;
      if (t > 1) t = 1;
      else if (t < -0.25) t = -0.25;
      const pk = poreD * poreAmt;
      const fk = fleckAmt * 0.3;
      const i = (y * W + x) * 4;
      let c = cB[0] + dG0 * t;
      c += (cP[0] - c) * pk;
      d[i] = c + (cF[0] - c) * fk;
      c = cB[1] + dG1 * t;
      c += (cP[1] - c) * pk;
      d[i + 1] = c + (cF[1] - c) * fk;
      c = cB[2] + dG2 * t;
      c += (cP[2] - c) * pk;
      d[i + 2] = c + (cF[2] - c) * fk;
      d[i + 3] = 255;

      // Roughness (green channel used by three): pores duller, figure slightly glossier
      const fib = fiber - 0.5;
      const rough = 0.86 + (poreD * 0.14 - late * 0.1 + fib * 0.08) * fade;
      rd[i] = rd[i + 1] = rd[i + 2] = (rough > 1 ? 1 : rough) * 255;
      rd[i + 3] = 255;

      heights[y * W + x] = (-late * 0.18 - poreD * 0.32 + fib * 0.14) * fade;
    }
  }

  const normal = new Uint8ClampedArray(d.length);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    const lo = ((y + H - 1) % H) * W;
    const hi = ((y + 1) % H) * W;
    for (let x = 0; x < W; x++) {
      const l = (x + W - 1) % W;
      const r = (x + 1) % W;
      const nx = (heights[lo+l] + 2*heights[row+l] + heights[hi+l]
        - heights[lo+r] - 2*heights[row+r] - heights[hi+r]) * 0.5;
      const ny = (heights[lo+l] + 2*heights[lo+x] + heights[lo+r]
        - heights[hi+l] - 2*heights[hi+x] - heights[hi+r]) * 0.5;
      const scale = 127.5 / Math.sqrt(1 + nx*nx + ny*ny);
      const i = (row + x) * 4;
      normal[i] = 127.5 + nx * scale;
      normal[i + 1] = 127.5 + ny * scale;
      normal[i + 2] = 127.5 + scale;
      normal[i + 3] = 255;
    }
  }
  const [map, roughnessMap, normalMap] = [d, rd, normal].map((data) => {
    const tex = new THREE.DataTexture(new Uint8Array(data.buffer), W, H);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = turned ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, roughnessMap, normalMap };
}

function lacqueredWood(textures, { roughness, relief, clearcoat, clearcoatRoughness }) {
  return new THREE.MeshPhysicalMaterial({
    ...textures, normalScale: new THREE.Vector2(relief, relief), roughness, clearcoat,
    clearcoatRoughness, specularColor: 0xffeed8, specularIntensity: 0.8
  });
}

// ---------------------------------------------------------------------------
// Frame geometry: a molded profile swept around the square with mitred corners
// ---------------------------------------------------------------------------

/** Profile points { d: inset from the outer edge, y, sharp } from the base up to the inlay. */
function frameProfile() {
  const pts = [];
  const add = (d, y, sharp = false) => pts.push({ d, y, sharp });
  // Stepped foot, recessed fascia, ovolo and a fine bead along the top rail.
  add(0.78, FRAME_BOTTOM, true);
  add(0.045, FRAME_BOTTOM, true);
  add(0.008, -0.763, true);
  add(0.008, -0.703, true);
  add(0.023, -0.688, true);
  add(0.048, -0.688, true);
  add(0.048, -0.658, true);
  add(0.018, -0.646);
  add(0.006, -0.62);
  add(0.018, -0.595);
  add(0.079, -0.554);
  add(0.095, -0.517, true);
  add(0.095, -0.338, true);
  add(0.09, -0.306);
  add(0.065, -0.275);
  add(0.022, -0.254, true);
  add(0.022, -0.227, true);
  add(0.045, -0.212, true);
  add(0.045, -0.185, true);
  add(0, -0.151, true);
  add(0, -0.12);
  for (let i = 1; i <= 6; i++) {
    const a = i * Math.PI / 12;
    add(0.094 * (1 - Math.cos(a)), -0.12 + 0.094 * Math.sin(a));
  }
  add(0.126, -0.026, true);
  add(0.141, -0.041, true);
  add(0.156, -0.041, true);
  add(0.166, -0.022);
  add(0.183, -0.015);
  add(0.199, -0.022);
  add(0.215, -0.044);
  add(0.245, FIELD_Y);
  add(0.685, FIELD_Y, true);
  add(0.706, -0.042, true);
  add(0.723, -0.042, true);
  add(0.747, -0.022, true);
  add(0.78, -0.022, true);
  add(0.78, -0.12, true);
  return pts;
}

function createFrameGeometry(prof = frameProfile()) {
  const H = FRAME_HALF;
  // 2D segment normals in (d, y): outward = (-dy, dd)
  const segN = [];
  const across = [0];
  for (let k = 0; k < prof.length - 1; k++) {
    const dd = prof[k + 1].d - prof[k].d;
    const dy = prof[k + 1].y - prof[k].y;
    const len = Math.hypot(dd, dy) || 1;
    segN.push([-dy / len, dd / len]);
    across.push(across[k] + len);
  }
  const vertNormal = (k, seg) => {
    const p = prof[k];
    const other = k === seg ? seg - 1 : seg + 1;
    if (p.sharp || other < 0 || other >= segN.length) return segN[seg];
    const nx = segN[seg][0] + segN[other][0];
    const ny = segN[seg][1] + segN[other][1];
    const len = Math.hypot(nx, ny) || 1;
    return [nx / len, ny / len];
  };
  const sides = [
    { o: [0, 0, 1], a: [1, 0, 0] },
    { o: [0, 0, -1], a: [-1, 0, 0] },
    { o: [1, 0, 0], a: [0, 0, -1] },
    { o: [-1, 0, 0], a: [0, 0, 1] }
  ];
  const positions = [];
  const normals = [];
  const uvs = [];
  sides.forEach((side, sIdx) => {
    const vert = (k, sgn, n2) => {
      const r = H - prof[k].d;
      return {
        p: [side.o[0] * r + side.a[0] * sgn * r, prof[k].y, side.o[2] * r + side.a[2] * sgn * r],
        n: [-side.o[0] * n2[0], n2[1], -side.o[2] * n2[0]],
        uv: [across[k] * 0.5 + sIdx * 0.23, sgn * r * 0.055 + 0.5]
      };
    };
    for (let k = 0; k < segN.length; k++) {
      const n0 = vertNormal(k, k);
      const n1 = vertNormal(k + 1, k);
      const a = vert(k, -1, n0);
      const b = vert(k, 1, n0);
      const c = vert(k + 1, 1, n1);
      const d = vert(k + 1, -1, n1);
      // Orient triangles to agree with the segment's outward normal
      const e1 = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
      const e2 = [c.p[0] - a.p[0], c.p[1] - a.p[1], c.p[2] - a.p[2]];
      const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const want = [-side.o[0] * segN[k][0], segN[k][1], -side.o[2] * segN[k][0]];
      const flip = fn[0] * want[0] + fn[1] * want[1] + fn[2] * want[2] < 0;
      const tris = flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
      for (const v of tris) {
        positions.push(...v.p);
        normals.push(...v.n);
        uvs.push(...v.uv);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geo;
}

/** One micro-beveled square tile (top at y = 0) with its own grain offset. */
function createTileGeometry(rand) {
  const half = SQUARE_SIZE / 2 - TILE_BEVEL;
  const shape = new THREE.Shape();
  shape.moveTo(-half, -half);
  shape.lineTo(half, -half);
  shape.lineTo(half, half);
  shape.lineTo(-half, half);
  shape.lineTo(-half, -half);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: TILE_DEPTH,
    bevelEnabled: true,
    bevelThickness: TILE_BEVEL * 1.2,
    bevelSize: TILE_BEVEL,
    bevelSegments: 2
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -(TILE_DEPTH + TILE_BEVEL * 1.2), 0);
  // Cut each veneer from a different region, with small changes in grain direction.
  const offU = rand();
  const offV = rand();
  const angle = Math.floor(rand() * 4) * Math.PI / 2 + (rand() - 0.5) * 0.16;
  const scale = 0.32 + rand() * 0.12;
  const a = Math.cos(angle) * scale;
  const b = Math.sin(angle) * scale;
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    uv.setXY(i, x * a - z * b + offU, x * b + z * a + pos.getY(i) * 0.24 + offV);
  }
  uv.needsUpdate = true;
  return geo;
}

// A single atlas keeps all four rails in one draw call.
function createCoordinates() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement?.('canvas');
  if (!canvas) return null;
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext?.('2d');
  if (!ctx?.strokeText) return null;
  ctx.font = 'bold 86px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const quads = [];
  const radius = FRAME_HALF - LABEL_INSET;
  for (const [i, text] of [...'ABCDEFGH87654321'].entries()) {
    const col = i % 4;
    const row = i >> 2;
    const cx = 128 * col + 64;
    const cy = 128 * row + 68;
    ctx.lineWidth = 7;
    ctx.strokeStyle = '#251209';
    ctx.strokeText(text, cx, cy);
    ctx.fillStyle = '#b28754';
    ctx.fillText(text, cx, cy + 2);
    ctx.fillStyle = '#f7e4ba';
    ctx.fillText(text, cx, cy - 1);
    const along = ((i % 8) - 3.5) * SQUARE_SIZE;
    for (const side of [-1, 1]) {
      const geo = new THREE.PlaneGeometry(0.48, 0.48);
      const uv = geo.attributes.uv;
      for (let j = 0; j < uv.count; j++) {
        uv.setXY(j, (col + uv.getX(j)) / 4, (3 - row + uv.getY(j)) / 4);
      }
      if ((i < 8 && side < 0) || (i >= 8 && side > 0)) geo.rotateZ(Math.PI);
      geo.rotateX(-Math.PI / 2);
      geo.translate(i < 8 ? along : side * radius, FIELD_Y + 0.002, i < 8 ? side * radius : along);
      quads.push(geo);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return new THREE.Mesh(mergeGeometries(quads), new THREE.MeshStandardMaterial({
    map, roughness: 0.44, transparent: true, depthWrite: false,
    emissive: 0x302417, emissiveMap: map, polygonOffset: true, polygonOffsetFactor: -1
  }));
}

// A continuous mitred ribbon. The narrow shoulders catch light at grazing angles.
function ribbon(inner, outer, y, depth = 0.012) {
  const bevel = Math.min(0.004, (outer - inner) / 4);
  return createFrameGeometry([
    [outer, y - depth], [outer, y - bevel], [outer - bevel, y],
    [inner + bevel, y], [inner, y - bevel], [inner, y - depth]
  ].map(([r, height]) => ({ d: FRAME_HALF - r, y: height, sharp: true })));
}

function addCornerInlays(brass, ebony) {
  // Paired angled arms frame an eight-point compass rose in an ebony roundel.
  const arm = new THREE.Shape();
  arm.moveTo(0.16, 0.11);
  arm.lineTo(0.27, 0.16);
  arm.lineTo(0.89, 0.16);
  arm.lineTo(1.02, 0.125);
  arm.lineTo(0.89, 0.09);
  arm.lineTo(0.29, 0.09);
  arm.lineTo(0.21, 0.045);
  const rose = new THREE.Shape();
  for (let i = 0; i < 16; i++) {
    const r = i % 2 ? 0.044 : i % 4 ? 0.083 : 0.134;
    const a = i * Math.PI / 8;
    rose[i ? 'lineTo' : 'moveTo'](r * Math.sin(a), r * Math.cos(a));
  }
  const relief = (shape) => new THREE.ExtrudeGeometry(shape, {
    depth: 0.006, bevelSize: 0.004, bevelThickness: 0.003, bevelSegments: 1
  }).rotateX(-Math.PI / 2);
  const bar = relief(arm);
  const star = relief(rose);
  const rim = new THREE.TorusGeometry(0.159, 0.012, 6, 32).rotateX(Math.PI / 2).toNonIndexed();
  const disc = new THREE.CylinderGeometry(0.159, 0.159, 0.008, 32).toNonIndexed();
  for (let i = 0; i < 4; i++) {
    const place = (g) => g.translate(-8.43, FIELD_Y + 0.002, 8.43).rotateY(i * Math.PI / 2);
    ebony.push(place(disc.clone()));
    brass.push(place(star.clone()), place(rim.clone()), place(bar.clone()));
    brass.push(place(bar.clone().rotateY(Math.PI / 2)));
  }
}

export class BoardView {
  constructor(scene) {
    this.group = new THREE.Group();
    this.squareMeshes = [];
    this.highlightMeshes = [];
    this.duelBorder = null;

    this._buildBoard();
    this._buildHighlights();
    this._buildDuelBorder();

    scene.add(this.group);
  }

  _buildBoard() {
    // --- Materials -------------------------------------------------------
    const walnutTex = createWoodTextures({
      base: 0x4b2e22, grain: 0x2a1a11, pore: 0x170e09, fleck: 0x5e4130,
      seed: 5101, stripes: 15, contrast: 0.55, poreAmt: 0.55, figure: 0.35
    });
    const mapleTex = createWoodTextures({
      base: 0xebdaba, grain: 0xcdbb98, pore: 0xb8a27c, fleck: 0xf6efe0,
      seed: 6203, stripes: 12, contrast: 0.32, poreAmt: 0.28, figure: 0.25
    });
    const darkSquareTex = createWoodTextures({
      base: 0x744831, grain: 0x4b301f, pore: 0x2d1b11, fleck: 0x8a6443,
      seed: 7307, stripes: 12, contrast: 0.5, poreAmt: 0.5, figure: 0.3
    });

    const frameMat = lacqueredWood(walnutTex, {
      roughness: 0.6, relief: 0.5, clearcoat: 0.38, clearcoatRoughness: 0.3
    });
    const lightMat = lacqueredWood(mapleTex, {
      roughness: 0.56, relief: 0.3, clearcoat: 0.28, clearcoatRoughness: 0.32
    });
    const darkMat = lacqueredWood(darkSquareTex, {
      roughness: 0.54, relief: 0.35, clearcoat: 0.28, clearcoatRoughness: 0.32
    });
    frameMat.userData.satin = lightMat.userData.satin = darkMat.userData.satin = true;
    const mapleInlayMat = new THREE.MeshPhysicalMaterial({
      color: 0xe3d3b0, roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.3
    });
    const ebonyLineMat = new THREE.MeshPhysicalMaterial({
      color: 0x1a120d, roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.3
    });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd9ac63, roughness: 0.33, metalness: 0.79 });

    // --- Molded walnut frame + hidden core slab -----------------------------
    const frame = new THREE.Mesh(createFrameGeometry(), frameMat);
    frame.receiveShadow = true;
    frame.castShadow = true;
    this.group.add(frame);

    const coreH = -0.12 - FRAME_BOTTOM;
    const core = new THREE.Mesh(new THREE.BoxGeometry(BOARD_SIZE + 0.24, coreH, BOARD_SIZE + 0.24), frameMat);
    core.position.y = FRAME_BOTTOM + coreH / 2;
    core.receiveShadow = true;
    this.group.add(core);

    const ebony = [ribbon(8, 8.029, -0.007, 0.12), ribbon(8.107, 8.12, -0.008, 0.12)];
    const maple = [ribbon(8.029, 8.107, -0.009, 0.12)];
    const brass = [
      ribbon(8.041, 8.054, -0.004), ribbon(8.081, 8.094, -0.004),
      ribbon(8.23, 8.243, FIELD_Y + 0.004), ribbon(8.625, 8.642, FIELD_Y + 0.004),
      ribbon(8.855, 8.86, -0.187, 0.024)
    ];
    addCornerInlays(brass, ebony);
    for (const [parts, material] of [[brass, brassMat], [ebony, ebonyLineMat], [maple, mapleInlayMat]]) {
      const merged = mergeGeometries(parts);
      for (const p of parts) p.dispose();
      const mesh = new THREE.Mesh(merged, material);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // --- Squares: ivory maple & walnut veneer with micro-bevel seams --------
    // Bake all 32 light tiles and all 32 dark tiles into 2 merged draw calls (preserving
    // each square's unique varied veneer UVs), while keeping 64 invisible 2-tri pick proxies
    // sharing one PlaneGeometry so getPickTargets() raycasting stays 100% exact at 0 draw cost.
    const rand = mulberry32(90210);
    const lightTileGeos = [];
    const darkTileGeos = [];
    const pickGeo = new THREE.PlaneGeometry(SQUARE_SIZE, SQUARE_SIZE);
    pickGeo.rotateX(-Math.PI / 2);
    const pickMat = new THREE.MeshBasicMaterial({ visible: false });

    for (let sq = 0; sq < 64; sq++) {
      const row = sq >> 3;
      const col = sq & 7;
      const isLight = (row + col) % 2 === 0;
      const pos = sqToWorld(sq, 0);
      const tileGeo = createTileGeometry(rand);
      tileGeo.translate(pos.x, pos.y, pos.z);
      (isLight ? lightTileGeos : darkTileGeos).push(tileGeo);

      const proxy = new THREE.Mesh(pickGeo, pickMat);
      proxy.position.copy(pos);
      proxy.visible = false;
      proxy.userData.square = sq;
      proxy.updateMatrixWorld(true);
      this.squareMeshes.push(proxy);
    }

    const lightBoard = new THREE.Mesh(mergeGeometries(lightTileGeos), lightMat);
    lightBoard.receiveShadow = true;
    this.group.add(lightBoard);
    for (const g of lightTileGeos) g.dispose();

    const darkBoard = new THREE.Mesh(mergeGeometries(darkTileGeos), darkMat);
    darkBoard.receiveShadow = true;
    this.group.add(darkBoard);
    for (const g of darkTileGeos) g.dispose();

    const coordinates = createCoordinates();
    if (coordinates) this.group.add(coordinates);
    applyWindowLight(this.group);
  }

  _buildHighlights() {
    this.highlightGroup = new THREE.Group();
    this.group.add(this.highlightGroup);

    // Reusable geometries & materials for square overlays
    // A lightly tinted centre and stronger cut-corner outline leave the grain visible.
    const outline = new THREE.Shape();
    const edge = (path, r) => {
      const cut = 0.14;
      path.moveTo(-r + cut, -r);
      path.lineTo(r - cut, -r);
      path.lineTo(r, -r + cut);
      path.lineTo(r, r - cut);
      path.lineTo(r - cut, r);
      path.lineTo(-r + cut, r);
      path.lineTo(-r, r - cut);
      path.lineTo(-r, -r + cut);
      path.closePath();
    };
    edge(outline, 0.946);
    const inset = new THREE.Shape();
    edge(inset, 0.891);
    outline.holes.push(inset);
    const shapes = [outline, inset].map((shape, i) => {
      const geo = new THREE.ShapeGeometry(shape);
      const colors = [];
      for (let j = 0; j < geo.attributes.position.count; j++) colors.push(1, 1, 1, i ? 0.42 : 1);
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
      return geo;
    });
    this.geoFull = mergeGeometries(shapes);
    for (const g of shapes) g.dispose();
    const dotParts = [new THREE.CircleGeometry(0.164, 24), new THREE.RingGeometry(0.235, 0.269, 32)];
    this.geoDot = mergeGeometries(dotParts);
    for (const g of dotParts) g.dispose();
    const capParts = [
      new THREE.RingGeometry(0.688, 0.727, 48),
      ...[0, 1, 2, 3].map((i) => new THREE.RingGeometry(0.777, 0.89, 12, 1, i * Math.PI / 2 + 0.08, Math.PI / 2 - 0.16))
    ];
    this.geoCaptureRing = mergeGeometries(capParts);
    for (const g of capParts) g.dispose();

    this.matSelected = new THREE.MeshBasicMaterial({
      color: 0xf5c542,
      transparent: true,
      vertexColors: true, opacity: 0.88,
      depthWrite: false
    });
    this.matMoveDot = new THREE.MeshBasicMaterial({
      color: 0x4ee6a3,
      transparent: true,
      opacity: 0.78,
      depthWrite: false
    });
    this.matCaptureRing = new THREE.MeshBasicMaterial({
      color: 0xff3b5c,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    });
    this.matLastMove = new THREE.MeshBasicMaterial({
      color: 0x5c8aff,
      transparent: true,
      vertexColors: true, opacity: 0.57,
      depthWrite: false
    });
    this.matCheck = new THREE.MeshBasicMaterial({
      color: 0xff2244,
      transparent: true,
      vertexColors: true, opacity: 0.91,
      depthWrite: false
    });
  }

  _buildDuelBorder() {
    // Flush marker in the outside inlay. It stays below the play surface
    // because duels can continue across the rest of the room.
    this.duelBorder = new THREE.Group();
    const line = new THREE.Mesh(ribbon(8.147, 8.198, -0.013), new THREE.MeshBasicMaterial({
      color: 0xff6246, transparent: true, opacity: 0.68, depthWrite: false
    }));
    this.duelBorder.add(line);
    this.duelBorder.visible = false;
    this.group.add(this.duelBorder);
  }

  setDuelMode(active) {
    this.duelBorder.visible = !!active;
    if (active) {
      this.clearHighlights();
    }
  }

  clearHighlights() {
    while (this.highlightGroup.children.length > 0) {
      this.highlightGroup.remove(this.highlightGroup.children[0]);
    }
  }

  _addHighlightMesh(sq, geo, mat, yOffset = 0.015) {
    if (sq < 0 || sq > 63) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    const pos = sqToWorld(sq, yOffset);
    mesh.position.copy(pos);
    this.highlightGroup.add(mesh);
  }

  updateHighlights({ selectedSq = -1, legalMoves = [], lastMove = null, checkKingSq = -1 }) {
    this.clearHighlights();

    if (lastMove) {
      this._addHighlightMesh(lastMove.from, this.geoFull, this.matLastMove, 0.01);
      this._addHighlightMesh(lastMove.to, this.geoFull, this.matLastMove, 0.01);
    }

    if (checkKingSq >= 0) {
      this._addHighlightMesh(checkKingSq, this.geoFull, this.matCheck, 0.016);
    }

    if (selectedSq >= 0) {
      this._addHighlightMesh(selectedSq, this.geoFull, this.matSelected, 0.018);
    }

    const seenTargets = new Set();
    for (const m of legalMoves) {
      if (seenTargets.has(m.to)) continue;
      seenTargets.add(m.to);
      if (m.captured !== 0) {
        this._addHighlightMesh(m.to, this.geoCaptureRing, this.matCaptureRing, 0.022);
      } else {
        this._addHighlightMesh(m.to, this.geoDot, this.matMoveDot, 0.022);
      }
    }
  }

  setHighlights(options) {
    this.updateHighlights(options);
  }

  getPickTargets() {
    return this.squareMeshes;
  }
}
