/**
 * Real-Size Giant House Living Room Environment
 *
 * The whole living room is scaled around the 16-unit chessboard (~45 cm real size) resting on a
 * walnut coffee table. Everything is procedural (canvas textures + sculpted geometry, zero external
 * assets) and every piece of furniture stays faithfully aligned with the collision footprints in
 * src/battle/roomCollision.js (ROOM_BOXES / ROOM_CYLINDERS / ROOM_LAUNCH_PADS).
 *
 * Static decor is sculpted as a natural scene graph and then "baked" per detail group: every mesh
 * that shares a material is merged into one draw call (see bakeGroup), so the room stays cheap to
 * render despite thousands of small parts (book spines, leaves, slats, pleats...).
 *
 * Animated parts (launch pads, fire, candle flames, sparks, energy motes) are flagged
 * `userData.dynamic` and are driven allocation-free from `roomGroup.userData.update(dt)`.
 */

import * as THREE from 'three';
import { BAY_OFFSET, SASH_X } from './lighting.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  ROOM_FLOOR_Y,
  ROOM_CEIL_Y,
  ROOM_HALF_X,
  ROOM_HALF_Z,
  TABLE_TOP_Y,
  ROOM_BOXES,
  ROOM_CYLINDERS,
  ROOM_LAUNCH_PADS
} from '../battle/roomCollision.js';

export { ROOM_FLOOR_Y, ROOM_CEIL_Y, ROOM_HALF_X, ROOM_HALF_Z, TABLE_TOP_Y };

const boxes = Object.fromEntries(ROOM_BOXES.map(b => [b.id, b]));
const cylinders = Object.fromEntries(ROOM_CYLINDERS.map(c => [c.id, c]));

/** Work in local coordinates with the origin at the centre of the footprint. */
function anchoredGroup(parent, id) {
  const b = boxes[id] || cylinders[id];
  const group = new THREE.Group();
  group.name = id;
  group.position.set(b.x ?? (b.minX + b.maxX) / 2, b.minY, b.z ?? (b.minZ + b.maxZ) / 2);
  parent.add(group);
  return group;
}

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);

// ---------------------------------------------------------------------------
// Deterministic randomness & tileable value noise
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

function hash2(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

/** Periodic 2D value noise (period px, py in lattice cells) -> [0, 1]. */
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

/** Tileable fBm: (u, v) in [0, 1) texture space, base frequency fx/fy (integers). */
function fbm(u, v, fx, fy, seed, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = fx;
  let py = fy;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(u * px, v * py, px, py, seed + o * 17);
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
  return { c, ctx: c.getContext('2d') };
}

function canvasTex(c, { srgb = true, repeat = null, wrap = true, aniso = 4 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (wrap) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = aniso;
  return t;
}

/**
 * Tangent-space normal map from a grayscale height canvas (wrapping Sobel).
 * Used instead of bumpMap: three's bump path normalizes raw screen derivatives and can emit NaN
 * pixels that UnrealBloom then smears into black blocks; the normal-map path is guarded.
 */
function normalTex(heightCanvas, { strength = 3, repeat = null } = {}) {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d').getImageData(0, 0, w, h).data;
  const { c, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const k = (strength * 0.25) / 255;
  for (let y = 0; y < h; y++) {
    const ym = ((y === 0 ? h - 1 : y - 1) * w) << 2;
    const y0 = (y * w) << 2;
    const yp = ((y === h - 1 ? 0 : y + 1) * w) << 2;
    for (let x = 0; x < w; x++) {
      const xm = (x === 0 ? w - 1 : x - 1) << 2;
      const x0 = x << 2;
      const xp = (x === w - 1 ? 0 : x + 1) << 2;
      const dx = (src[ym + xp] + 2 * src[y0 + xp] + src[yp + xp] - src[ym + xm] - 2 * src[y0 + xm] - src[yp + xm]) * k;
      const dy = (src[yp + xm] + 2 * src[yp + x0] + src[yp + xp] - src[ym + xm] - 2 * src[ym + x0] - src[ym + xp]) * k;
      let nx = -dx;
      let ny = dy;
      const invL = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const i = y0 + x0;
      d[i] = (nx * invL * 0.5 + 0.5) * 255;
      d[i + 1] = (ny * invL * 0.5 + 0.5) * 255;
      d[i + 2] = (invL * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvasTex(c, { srgb: false, repeat });
}

function hexRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Per-pixel painter: fn(u, v, out[r,g,b,height], x, y) -> { color canvas, height canvas }. */
function paintPixels(size, sizeY, fn) {
  const { c, ctx } = makeCanvas(size, sizeY);
  const { c: bc, ctx: bctx } = makeCanvas(size, sizeY);
  const img = ctx.createImageData(size, sizeY);
  const bimg = bctx.createImageData(size, sizeY);
  const d = img.data;
  const bd = bimg.data;
  const out = [0, 0, 0, 0];
  for (let y = 0; y < sizeY; y++) {
    for (let x = 0; x < size; x++) {
      fn(x / size, y / sizeY, out, x, y);
      const i = (y * size + x) * 4;
      d[i] = clamp(out[0], 0, 255);
      d[i + 1] = clamp(out[1], 0, 255);
      d[i + 2] = clamp(out[2], 0, 255);
      d[i + 3] = 255;
      const b = clamp(out[3] * 255, 0, 255);
      bd[i] = b;
      bd[i + 1] = b;
      bd[i + 2] = b;
      bd[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  bctx.putImageData(bimg, 0, 0);
  return { color: c, bump: bc, ctx };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/** Box-projected UVs so texel density is consistent across differently sized parts. */
function projectUVs(geo, scale = 0.25, vertical = false) {
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(nrm.getX(i));
    const ay = Math.abs(nrm.getY(i));
    const az = Math.abs(nrm.getZ(i));
    let u;
    let v;
    if (ay >= ax && ay >= az) {
      u = x;
      v = z;
    } else if (ax >= az) {
      u = vertical ? y : z;
      v = vertical ? z : y;
    } else {
      u = vertical ? y : x;
      v = vertical ? x : y;
    }
    uv[i * 2] = u * scale;
    uv[i * 2 + 1] = v * scale;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * Sculpted soft box: a densely subdivided rounded box (smooth welded normals) that can be
 * puffed / crowned like an upholstered cushion and tufted with button dimples.
 *   warp(v, n) optional custom deformation (v = position Vector3, n = normalized coords)
 */
function softBox(w, h, d, r, opts = {}) {
  const { seg = 5, cs = 3, puffY = 0, puffX = 0, puffZ = 0, warp = null, uvScale = 0.25, vertical = false } = opts;
  r = Math.max(0.01, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3));
  const flat = (len) => Math.max(1, Math.round((seg * len) / 10));
  const fx = flat(w);
  const fy = flat(h);
  const fz = flat(d);
  const nx = fx + cs * 2;
  const ny = fy + cs * 2;
  const nz = fz + cs * 2;
  const g = new THREE.BoxGeometry(1, 1, 1, nx, ny, nz);
  const pos = g.attributes.position;
  const hw = w / 2;
  const hh = h / 2;
  const hd = d / 2;
  const ix = hw - r;
  const iy = hh - r;
  const iz = hd - r;
  const remap = (u, n, half, inner) => {
    const k = (u + 0.5) * n;
    if (k <= cs) return -half + (k / cs) * (half - inner);
    if (k >= n - cs) return inner + ((k - (n - cs)) / cs) * (half - inner);
    return -inner + ((k - cs) / (n - cs * 2)) * inner * 2;
  };
  const v = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(remap(pos.getX(i), nx, hw, ix), remap(pos.getY(i), ny, hh, iy), remap(pos.getZ(i), nz, hd, iz));
    c.set(clamp(v.x, -ix, ix), clamp(v.y, -iy, iy), clamp(v.z, -iz, iz));
    v.sub(c);
    const L = v.length();
    if (L > 1e-6) v.multiplyScalar(r / L);
    v.add(c);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  const m = mergeVertices(g, 1e-4);
  g.dispose();

  const p = m.attributes.position;
  const n = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i), p.getY(i), p.getZ(i));
    n.set(v.x / hw, v.y / hh, v.z / hd);
    const ax = 1 - n.x * n.x;
    const ay = 1 - n.y * n.y;
    const az = 1 - n.z * n.z;
    if (puffY) v.y += puffY * n.y * ax * az;
    if (puffX) v.x += puffX * n.x * ay * az;
    if (puffZ) v.z += puffZ * n.z * ax * ay;
    if (warp) warp(v, n);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  m.computeVertexNormals();
  projectUVs(m, uvScale, vertical);
  return m;
}

/** Hard-edged beveled box (RoundedBoxGeometry) with projected UVs. */
function bevelBox(w, h, d, r = 0.15, uvScale = 0.25, vertical = false, segs = 1) {
  const g = new RoundedBoxGeometry(w, h, d, segs, Math.min(r, w / 2, h / 2, d / 2) * 0.999);
  return projectUVs(g, uvScale, vertical);
}

/** Plain box with projected UVs. */
function pbox(w, h, d, uvScale = 0.25, vertical = false) {
  return projectUVs(new THREE.BoxGeometry(w, h, d), uvScale, vertical);
}

/** Tube with tapering radius (or custom radius fn) along any curve; v-UV scaled by length. */
function taperedTube(curve, segs, radial, r0, r1, vScale = 0.2, rFn = null) {
  const frames = curve.computeFrenetFrames(segs, false);
  const len = curve.getLength();
  const pos = [];
  const nrm = [];
  const uv = [];
  const idx = [];
  const P = new THREE.Vector3();
  const N = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPointAt(t, P);
    const r = rFn ? rFn(t) : r0 + (r1 - r0) * t;
    const fn = frames.normals[i];
    const fb = frames.binormals[i];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * TAU;
      const s = Math.sin(a);
      const c = -Math.cos(a);
      N.set(c * fn.x + s * fb.x, c * fn.y + s * fb.y, c * fn.z + s * fb.z).normalize();
      pos.push(P.x + r * N.x, P.y + r * N.y, P.z + r * N.z);
      nrm.push(N.x, N.y, N.z);
      uv.push(j / radial, t * len * vScale);
    }
  }
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = (i + 1) * (radial + 1) + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Lathe from [[radius, y], ...] profile. */
function lathe(profile, segments = 32, phiLength = TAU) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(0.0001, r), y)), segments, 0, phiLength);
}

/** Rectangular picture-frame ring (outer w/h, inner w/h) extruded with a bevel -> mitered look. */
function frameRing(ow, oh, iw, ih, depth, bevel = 0.2, uvScale = 0.3) {
  const s = new THREE.Shape();
  s.moveTo(-ow / 2, -oh / 2);
  s.lineTo(ow / 2, -oh / 2);
  s.lineTo(ow / 2, oh / 2);
  s.lineTo(-ow / 2, oh / 2);
  s.closePath();
  const hole = new THREE.Path();
  hole.moveTo(-iw / 2, -ih / 2);
  hole.lineTo(-iw / 2, ih / 2);
  hole.lineTo(iw / 2, ih / 2);
  hole.lineTo(iw / 2, -ih / 2);
  hole.closePath();
  s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: Math.max(0.01, depth - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 1
  });
  g.translate(0, 0, -(depth - bevel * 2) / 2);
  g.computeVertexNormals();
  return projectUVs(g, uvScale);
}

/** Straight molding run: extrude a 2D profile (in local x = depth out of wall, y = height) along length. */
function moldingRun(profilePts, length, uvScale = 0.25) {
  const s = new THREE.Shape();
  s.moveTo(profilePts[0][0], profilePts[0][1]);
  for (let i = 1; i < profilePts.length; i++) s.lineTo(profilePts[i][0], profilePts[i][1]);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: length, bevelEnabled: false, curveSegments: 6 });
  g.translate(0, 0, -length / 2);
  g.computeVertexNormals();
  return projectUVs(g, uvScale);
}

/** Sample a quarter-round / cove arc into a profile point list. */
function arcPts(cx, cy, r, a0, a1, n = 6) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

/** Parametric grid surface: fn(u, v, outVec3) with u, v in [0, 1]. */
function gridSurface(nu, nv, fn, uvRepeat = [1, 1]) {
  const pos = [];
  const uv = [];
  const idx = [];
  const P = new THREE.Vector3();
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const u = i / nu;
      const v = j / nv;
      fn(u, v, P);
      pos.push(P.x, P.y, P.z);
      uv.push(u * uvRepeat[0], v * uvRepeat[1]);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      const b = a + nu + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Closed rounded-rectangle loop curve in the XZ plane at height y (for cushion piping). */
function roundedRectLoop(w, d, r, y, steps = 6) {
  const pts = [];
  const hw = w / 2 - r;
  const hd = d / 2 - r;
  const corners = [
    [hw, hd, 0],
    [-hw, hd, Math.PI / 2],
    [-hw, -hd, Math.PI],
    [hw, -hd, Math.PI * 1.5]
  ];
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (i / steps) * (Math.PI / 2);
      pts.push(new THREE.Vector3(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r));
    }
  }
  return new THREE.CatmullRomCurve3(pts, true, 'centripetal');
}

/** Same loop but in the XY plane at depth z (for cushion front-face piping). */
function roundedRectLoopXY(w, h, r, z, steps = 6) {
  const loop = roundedRectLoop(w, h, r, 0, steps);
  const pts = loop.points.map((p) => new THREE.Vector3(p.x, p.z, z));
  return new THREE.CatmullRomCurve3(pts, true, 'centripetal');
}

// ---------------------------------------------------------------------------
// Static baking: merge every static mesh in a group per material -> few draw calls
// ---------------------------------------------------------------------------

const BAKE_ATTRS = new Set(['position', 'normal', 'uv', 'color']);

// A palette shares a single shader and maps. Flatten its tint into the vertex
// buffer at bake time so the different spines, keys and leaves batch together.
function palette(material, colors) {
  material.vertexColors = true;
  return colors.map(tint => ({ material, tint: new THREE.Color(tint) }));
}

function bakeGroup(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const m = new THREE.Matrix4();
  const buckets = new Map();
  const doomed = [];
  const sources = new Set();

  const walk = (obj) => {
    for (const child of obj.children) {
      if (child.userData.dynamic) continue;
      if (
        child.isMesh &&
        !child.isInstancedMesh &&
        !child.isSkinnedMesh &&
        child.children.length === 0 &&
        !Array.isArray(child.material) &&
        child.visible
      ) {
        // Preserve indexed grids. Expanding them into triangle soup wastes
        // most of the vertex cache on upholstery, drapery and foliage.
        const g = new THREE.BufferGeometry().copy(child.geometry);
        sources.add(child.geometry);
        if (!g.index) {
          const count = g.attributes.position.count;
          const idx = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
          for (let i = 0; i < count; i++) idx[i] = i;
          g.setIndex(new THREE.BufferAttribute(idx, 1));
        }
        const tint = child.userData.tint;
        if (tint) {
          const colors = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
          for (let i = 0; i < colors.count; i++) colors.setXYZ(i, tint.r, tint.g, tint.b);
          g.setAttribute('color', colors);
        }
        for (const name of Object.keys(g.attributes)) {
          if (!BAKE_ATTRS.has(name)) g.deleteAttribute(name);
        }
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        g.morphAttributes = {};
        g.clearGroups();
        m.multiplyMatrices(inv, child.matrixWorld);
        g.applyMatrix4(m);
        if (m.determinant() < 0) {
          const indices = g.index.array;
          for (let i = 0; i < indices.length; i += 3) {
            const tmp = indices[i];
            indices[i] = indices[i + 1];
            indices[i + 1] = tmp;
          }
        }
        const key = `${child.material.uuid}|${child.renderOrder}|${child.castShadow ? 1 : 0}${child.receiveShadow ? 1 : 0}|${Object.keys(g.attributes).sort().join(',')}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat: child.material, cast: child.castShadow, receive: child.receiveShadow, order: child.renderOrder, geos: [] };
          buckets.set(key, b);
        }
        b.geos.push(g);
        doomed.push(child);
      } else {
        walk(child);
      }
    }
  };
  walk(root);

  for (const obj of doomed) obj.parent.remove(obj);
  for (const geo of sources) geo.dispose();
  const prune = (group) => {
    for (let i = group.children.length - 1; i >= 0; i--) {
      const item = group.children[i];
      if (!item.isGroup || item.userData.dynamic) continue;
      prune(item);
      if (!item.children.length) group.remove(item);
    }
  };
  prune(root);
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.geos, false);
    for (const g of b.geos) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.renderOrder = b.order;
    mesh.castShadow = b.cast;
    mesh.receiveShadow = b.receive;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
  }
  return root;
}

/** Convenience mesh creator. */
function mk(geo, mat, parent, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, opts = null) {
  const mesh = new THREE.Mesh(geo, mat.material || mat);
  if (mat.tint) mesh.userData.tint = mat.tint;
  mesh.position.set(x, y, z);
  if (rx || ry || rz) mesh.rotation.set(rx, ry, rz);
  mesh.receiveShadow = true;
  if (opts) {
    if (opts.cast) mesh.castShadow = true;
    if (opts.receive === false) mesh.receiveShadow = false;
    if (opts.scale) {
      if (Array.isArray(opts.scale)) mesh.scale.set(opts.scale[0], opts.scale[1], opts.scale[2]);
      else mesh.scale.setScalar(opts.scale);
    }
    if (opts.dynamic) mesh.userData.dynamic = true;
    if (opts.order !== undefined) mesh.renderOrder = opts.order;
  }
  if (parent) parent.add(mesh);
  return mesh;
}

// ---------------------------------------------------------------------------
// Procedural Canvas Textures (zero external assets, generated once at load)
// ---------------------------------------------------------------------------

/** Figured hardwood (walnut / oak). Returns { map, bump (normal map) }. Grain runs along U. */
function createWoodTextures({ size = 512, sizeY = size, base = '#5c3a22', dark = '#2a170b', light = '#7a5233', seed = 11, rings = 7, planks = 0, plankLen = 0.5 }) {
  const B = hexRgb(base);
  const D = hexRgb(dark);
  const Lc = hexRgb(light);
  const { color, bump } = paintPixels(size, sizeY, (u, v, out) => {
    let tone = 0;
    let vv = v;
    let seam = 0;
    let pieceSeed = 0;
    if (planks > 0) {
      const row = Math.floor(v * planks);
      const rowOff = hash2(row, 3, seed) * 0.9;
      const uu = (u + rowOff) % 1;
      const piece = Math.floor(uu / plankLen);
      pieceSeed = row * 31 + piece * 7;
      tone = (hash2(row, piece, seed + 5) - 0.5) * 0.34;
      const fy = v * planks - row;
      const fxp = (uu / plankLen) % 1;
      const edgeY = Math.min(fy, 1 - fy) * (sizeY / planks);
      const edgeX = Math.min(fxp, 1 - fxp) * plankLen * size;
      seam = Math.max(edgeY < 1.6 ? 1 - edgeY / 1.6 : 0, edgeX < 1.6 ? 1 - edgeX / 1.6 : 0);
      vv = v + hash2(piece, row, seed) * 3.1;
    }
    const warp = fbm(u, v, 2, 3, seed + pieceSeed, 2) * 1.6 + vnoise(u, v * 8, 1, 8, seed + 9) * 0.35;
    const t = vv * rings + warp;
    const ring = Math.pow(Math.abs(Math.sin(t * Math.PI)), 6);
    const fiber = vnoise(u * 6, v * 220, 6, 220, seed + 3 + pieceSeed);
    const fleck = vnoise(u * 48, v * 96, 48, 96, seed + 4);
    let k = ring * 0.55 + fiber * 0.32 + (fleck > 0.86 ? 0.12 : 0);
    k = clamp(k - tone * 0.8, 0, 1);
    const hl = clamp(0.5 - ring * 0.6 + tone, 0, 1) * 0.35;
    for (let ch = 0; ch < 3; ch++) {
      out[ch] = lerp(lerp(B[ch], D[ch], k), Lc[ch], hl) * (1 - seam * 0.55);
    }
    out[3] = clamp(0.62 - ring * 0.25 - fiber * 0.18 - seam * 0.6, 0, 1);
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/** Warm troweled plaster. */
function createPlasterTextures(base = '#e3d8c8', seed = 23) {
  const B = hexRgb(base);
  const { color, bump } = paintPixels(256, 256, (u, v, out) => {
    const n = fbm(u, v, 4, 4, seed, 4);
    const trowel = fbm(u, v, 3, 9, seed + 7, 2);
    const speck = hash2(Math.floor(u * 256), Math.floor(v * 256), seed) > 0.985 ? -10 : 0;
    const k = (n - 0.5) * 16 + (trowel - 0.5) * 9 + speck;
    out[0] = B[0] + k;
    out[1] = B[1] + k * 0.95;
    out[2] = B[2] + k * 0.85;
    out[3] = 0.5 + (n - 0.5) * 0.8 + (trowel - 0.5) * 0.3;
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/** Upholstery weaves: 'linen' | 'herringbone' | 'knit' | 'boucle' | 'cloth' | 'velvet'. */
function createFabricTextures(kind, baseHex, seed = 77, size = 256) {
  const B = hexRgb(baseHex);
  const { color, bump } = paintPixels(size, size, (u, v, out, x, y) => {
    let shade = 0.5;
    let slub = vnoise(u * 8, v * 64, 8, 64, seed) * 0.5 + vnoise(u * 64, v * 8, 64, 8, seed + 1) * 0.5;
    if (kind === 'linen' || kind === 'cloth') {
      const p = kind === 'linen' ? 4 : 3;
      const cx = Math.floor(x / p);
      const cy = Math.floor(y / p);
      const fx = (x % p) / p;
      const fy = (y % p) / p;
      const over = (cx + cy) & 1;
      shade = over ? Math.sin(Math.PI * fy) : Math.sin(Math.PI * fx);
      shade = 0.35 + shade * 0.65;
    } else if (kind === 'herringbone') {
      const p = 4;
      const cx = Math.floor(x / p);
      const cy = Math.floor(y / p);
      const band = Math.floor(cx / 6) & 1;
      const diag = band ? cx + cy : cx - cy;
      const on = ((diag % 4) + 4) % 4 < 2;
      const fx = (x % p) / p;
      const fy = (y % p) / p;
      shade = on ? 0.45 + 0.55 * Math.sin(Math.PI * fy) : 0.25 + 0.5 * Math.sin(Math.PI * fx);
      if (cx % 6 === 0 && fx < 0.3) shade *= 0.6;
    } else if (kind === 'knit') {
      const sw = 8;
      const sh = 8;
      const cx = x % sw;
      const cy = y % sh;
      const half = cx < sw / 2 ? -1 : 1;
      const lx = (cx - sw / 2 + (half < 0 ? sw / 4 : -sw / 4)) / (sw / 4);
      const ly = (cy - sh / 2) / (sh / 2);
      const rx = lx * Math.cos(0.5 * half) - ly * Math.sin(0.5 * half);
      const ry = lx * Math.sin(0.5 * half) + ly * Math.cos(0.5 * half);
      shade = clamp(1 - (rx * rx) / 0.9 - (ry * ry) / 2.2, 0, 1);
      shade = 0.2 + shade * 0.8;
      slub *= 0.6;
    } else if (kind === 'boucle') {
      const loops = fbm(u, v, 24, 24, seed + 4, 2);
      const curl = Math.abs(Math.sin((loops * 9 + vnoise(u * 48, v * 48, 48, 48, seed + 5) * 4) * Math.PI));
      shade = 0.25 + curl * 0.75;
    } else if (kind === 'velvet') {
      shade = 0.5 + (fbm(u, v, 6, 6, seed + 2, 3) - 0.5) * 0.9;
    }
    const k = (shade - 0.5) * 46 + (slub - 0.5) * 22;
    out[0] = B[0] + k;
    out[1] = B[1] + k;
    out[2] = B[2] + k * 0.92;
    out[3] = shade * 0.85 + slub * 0.15;
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/**
 * Heirloom antique Heriz / Tabriz medallion rug (1024x1024) + tiling fiber bump.
 * Vegetal-dye palette (madder, indigo, camel, sage, aged parchment) with knotted-grid stepped
 * outlines. Nothing is brighter than aged parchment, so the rug never reaches the bloom threshold.
 */
function createRugTextures() {
  const S = 1024;
  const { c, ctx } = makeCanvas(S, S);
  const rand = mulberry32(41);
  const FIELD = '#722628';
  const FIELD2 = '#7d2b2b';
  const FIELD_DK = '#5c1d20';
  const RUST = '#8e3c2e';
  const NAVY = '#1f2b3d';
  const NAVY2 = '#2b3a52';
  const GOLD = '#b08a52';
  const GOLD_DK = '#8a6a3e';
  const SAGE = '#4c6455';
  const IVORY = '#cbbba0';
  const OUTLINE = '#2a1a18'; // brown-black outline wool
  const B = 160; // border depth: field spans [B, S - B]

  // Madder field with horizontal abrash bands (hand-dyed wool lots)
  ctx.fillStyle = FIELD;
  ctx.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += 5) {
    ctx.globalAlpha = 0.04 + rand() * 0.07;
    ctx.fillStyle = rand() > 0.5 ? FIELD2 : FIELD_DK;
    ctx.fillRect(0, y, S, 5 + rand() * 14);
  }
  ctx.globalAlpha = 1;

  // Rug top maps onto 92 x 68 world units: pre-compress X so motifs read true in the room.
  const AX = 68 / 92;
  const withAspect = (cx, cy, fn) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(AX, 1);
    fn();
    ctx.restore();
  };
  // Knotted-grid stepped polygon: rows j in [-n, n] of height s with half-width hw(j).
  const stepped = (n, s, hw, fill) => {
    ctx.beginPath();
    for (let j = -n; j <= n; j++) {
      const w = hw(j);
      ctx.lineTo(w, (j - 0.5) * s);
      ctx.lineTo(w, (j + 0.5) * s);
    }
    for (let j = n; j >= -n; j--) {
      const w = hw(j);
      ctx.lineTo(-w, (j + 0.5) * s);
      ctx.lineTo(-w, (j - 0.5) * s);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const diamond = (r, fill, step = 6) => {
    const n = Math.max(1, Math.round(r / step - 0.5));
    const s = r / (n + 0.5);
    stepped(n, s, (j) => (n - Math.abs(j) + 0.5) * s, fill);
  };
  const octagon = (r, fill, step = 6, cut = 0.42) => {
    const n = Math.max(1, Math.round(r / step - 0.5));
    const s = r / (n + 0.5);
    const k = Math.round(n * cut);
    stepped(n, s, (j) => (n + 0.5 - Math.max(0, Math.abs(j) - (n - k))) * s, fill);
  };
  const star8 = (r, fill, inner = 0.62) => {
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU - Math.PI / 2;
      const rr = i % 2 === 0 ? r : r * inner;
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const at = (x, y, fn) => {
    ctx.save();
    ctx.translate(x, y);
    fn();
    ctx.restore();
  };
  // Tiny alternating knots along a diamond outline of "radius" r (decorative filigree ring).
  const diamondDots = (r, per, colA, colB, size = 5) => {
    let i = 0;
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
      for (let k = 0; k < per; k++) {
        const t = (k + 0.5) / per;
        at(sx * r * (1 - t), sy * r * t, () => diamond(size, i++ % 2 ? colA : colB, 2));
      }
    }
  };

  // ---- Field: delicate diagonal vine lattice with knot motifs ---------------------------
  ctx.save();
  ctx.beginPath();
  ctx.rect(B, B, S - B * 2, S - B * 2);
  ctx.clip();
  ctx.translate(S / 2, S / 2);
  ctx.scale(AX, 1);
  const P = 72;
  const EXT = 760;
  const lattice = (w, col, alpha) => {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (let k = -24; k <= 24; k++) {
      const o = k * P;
      ctx.moveTo(o - EXT, -EXT);
      ctx.lineTo(o + EXT, EXT);
      ctx.moveTo(o + EXT, -EXT);
      ctx.lineTo(o - EXT, EXT);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  };
  lattice(4.4, OUTLINE, 0.5);
  lattice(1.8, GOLD_DK, 0.9);
  for (let a = -14; a <= 14; a++) {
    for (let b = -14; b <= 14; b++) {
      const x = ((a + b) * P) / 2;
      const y = ((b - a) * P) / 2;
      if (Math.abs(x) > 720 || Math.abs(y) > 400) continue;
      const odd = ((a + b) & 1) !== 0;
      // vine leaves on the lattice segment leaving this node (both diagonals)
      for (const [dx, dy] of [[1, 1], [1, -1]]) {
        const mx = x + (dx * P) / 4;
        const my = y + (dy * P) / 4;
        const ang = Math.atan2(dy, dx);
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(mx - dy * side * 3.2, my + dx * side * 3.2, 5.2, 2.0, ang + side * 0.55, 0, TAU);
          ctx.fillStyle = SAGE;
          ctx.fill();
        }
      }
      // knot motif at the lattice node
      at(x, y, () => {
        diamond(13, OUTLINE, 3);
        diamond(10.5, odd ? NAVY : SAGE, 3);
        diamond(4, GOLD, 2);
      });
      // cell-centre motif: alternating camel eight-pointed star / rust stepped lozenge
      at(x + P / 2, y, () => {
        if (odd) {
          star8(11.5, OUTLINE);
          star8(9.5, GOLD);
          diamond(3, FIELD_DK, 2);
        } else {
          diamond(9.5, OUTLINE, 3);
          diamond(7.5, RUST, 3);
          diamond(2.6, IVORY, 2);
        }
      });
    }
  }
  ctx.restore();

  // ---- Corner spandrels (quarter stepped lozenges, clipped to the field) -----------------
  ctx.save();
  ctx.beginPath();
  ctx.rect(B, B, S - B * 2, S - B * 2);
  ctx.clip();
  for (const [cx, cy] of [[B, B], [S - B, B], [B, S - B], [S - B, S - B]]) {
    withAspect(cx, cy, () => {
      diamond(236, OUTLINE, 10);
      diamond(230, NAVY, 10);
      diamond(218, GOLD, 10);
      diamond(213, NAVY, 10);
      diamondDots(196, 7, IVORY, GOLD, 5);
      diamond(178, OUTLINE, 8);
      diamond(173, RUST, 8);
      diamond(120, OUTLINE, 6);
      diamond(116, NAVY2, 6);
      diamondDots(98, 5, GOLD, SAGE, 4);
      star8(72, OUTLINE);
      star8(67, GOLD);
      star8(52, FIELD);
      diamond(26, OUTLINE, 3);
      diamond(22, IVORY, 3);
      diamond(8, NAVY, 2);
    });
  }
  ctx.restore();

  // ---- Central starburst / octagonal medallion with stepped pendants ---------------------
  withAspect(S / 2, S / 2, () => {
    for (const sgn of [-1, 1]) {
      // stem + lantern pendant + finial along the rug's long axis
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(-8, Math.min(sgn * 196, sgn * 252), 16, 56);
      ctx.fillStyle = GOLD;
      ctx.fillRect(-4, Math.min(sgn * 196, sgn * 252), 8, 56);
      at(0, sgn * 286, () => {
        diamond(54, OUTLINE, 5);
        diamond(49, NAVY, 5);
        diamond(39, GOLD, 5);
        diamond(34, FIELD2, 5);
        star8(18, IVORY);
        diamond(6, NAVY, 2);
      });
      at(0, sgn * 334, () => {
        diamond(13, OUTLINE, 3);
        diamond(10, SAGE, 3);
        diamond(3.5, GOLD, 2);
      });
      // lateral hooked ornaments
      at(sgn * 272, 0, () => {
        diamond(28, OUTLINE, 4);
        diamond(24, SAGE, 4);
        diamond(15, GOLD, 3);
        diamond(6, FIELD_DK, 2);
      });
    }
    // outer stepped lozenge: indigo ground with camel line and parchment/camel knot ring
    diamond(252, OUTLINE, 10);
    diamond(246, NAVY, 10);
    diamond(234, GOLD, 10);
    diamond(229, NAVY, 10);
    diamondDots(211, 9, IVORY, GOLD, 5.5);
    diamond(194, OUTLINE, 8);
    diamond(189, RUST, 8);
    for (const [x, y] of [[0, -170], [0, 170], [-170, 0], [170, 0]]) {
      at(x, y, () => {
        diamond(15, OUTLINE, 3);
        diamond(12, SAGE, 3);
        diamond(4, GOLD, 2);
      });
    }
    // stepped octagon framed by a parchment band
    octagon(150, OUTLINE, 6);
    octagon(146, IVORY, 6);
    octagon(137, OUTLINE, 6);
    octagon(133, FIELD2, 6);
    // eight-pointed starburst with nested filigree
    star8(120, OUTLINE);
    star8(114, NAVY);
    star8(101, GOLD);
    star8(96, NAVY2);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU - Math.PI / 2;
      at(Math.cos(a) * 76, Math.sin(a) * 76, () => diamond(7, i % 2 ? GOLD : IVORY, 2));
    }
    octagon(56, OUTLINE, 4);
    octagon(52, IVORY, 4);
    octagon(46, FIELD, 4);
    diamond(36, OUTLINE, 3);
    diamond(32, SAGE, 3);
    star8(20, GOLD);
    diamond(6.5, NAVY, 2);
  });

  // ---- Border system ---------------------------------------------------------------------
  const band = (o, w, fill) => {
    ctx.fillStyle = fill;
    ctx.fillRect(o, o, S - o * 2, w);
    ctx.fillRect(o, S - o - w, S - o * 2, w);
    ctx.fillRect(o, o, w, S - o * 2);
    ctx.fillRect(S - o - w, o, w, S - o * 2);
  };
  const ringClip = (o0, o1, fn) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(o0, o0, S - o0 * 2, S - o0 * 2);
    ctx.rect(o1, o1, S - o1 * 2, S - o1 * 2);
    ctx.clip('evenodd');
    fn();
    ctx.restore();
  };
  band(0, B, NAVY);
  // selvedge + camel "barber-pole" minor guard
  band(0, 7, OUTLINE);
  band(7, 13, GOLD);
  ringClip(7, 20, () => {
    ctx.strokeStyle = RUST;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let k = -S; k <= S; k += 11) {
      ctx.moveTo(k, 0);
      ctx.lineTo(k + S, S);
    }
    ctx.stroke();
  });
  band(20, 4, OUTLINE);
  // parchment guard with reciprocal madder teeth
  band(24, 20, IVORY);
  ctx.fillStyle = FIELD;
  const toothH = 12;
  const toothV = 16;
  for (let t = 24; t < S - 24 - toothH; t += toothH) {
    for (const yy of [24, S - 24]) {
      const dir = yy < S / 2 ? 1 : -1;
      ctx.beginPath();
      ctx.moveTo(t, yy);
      ctx.lineTo(t + toothH / 2, yy + dir * 20);
      ctx.lineTo(t + toothH, yy);
      ctx.closePath();
      ctx.fill();
    }
  }
  for (let t = 24; t < S - 24 - toothV; t += toothV) {
    for (const xx of [24, S - 24]) {
      const dir = xx < S / 2 ? 1 : -1;
      ctx.beginPath();
      ctx.moveTo(xx, t);
      ctx.lineTo(xx + dir * 20, t + toothV / 2);
      ctx.lineTo(xx, t + toothV);
      ctx.closePath();
      ctx.fill();
    }
  }
  band(44, 4, OUTLINE);

  // main indigo border: angular stepped vine linking lozenge palmettes, corner rosettes
  const MAIN = 88;
  const sides = [
    { horiz: true, fixed: MAIN, n: 11 },
    { horiz: true, fixed: S - MAIN, n: 11 },
    { horiz: false, fixed: MAIN, n: 8 },
    { horiz: false, fixed: S - MAIN, n: 8 }
  ];
  for (const { horiz, fixed, n } of sides) {
    const t0 = 128;
    const sp = (S - 2 * t0) / n;
    const offs = horiz ? 24 : 24 * AX;
    const pt = (t, off) => (horiz ? [t, fixed + off] : [fixed + off, t]);
    const path = [pt(t0, 0)];
    const apexes = [];
    for (let i = 0; i < n; i++) {
      const tc = t0 + (i + 0.5) * sp;
      path.push(pt(tc - sp * 0.25, 0));
      path.push(pt(tc, 0));
      const ap = pt(tc + sp * 0.5, i % 2 ? offs : -offs);
      if (i < n - 1) {
        path.push(pt(tc + sp * 0.25, 0));
        path.push(ap);
        apexes.push(ap);
      }
    }
    path.push(pt(S - t0, 0));
    for (const [w, col] of [[6, OUTLINE], [2.6, GOLD]]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      path.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    for (const [x, y] of apexes) {
      withAspect(x, y, () => {
        diamond(10, OUTLINE, 2.5);
        diamond(7.5, SAGE, 2.5);
        diamond(2.6, GOLD, 2);
      });
    }
    for (let i = 0; i < n; i++) {
      const [x, y] = pt(t0 + (i + 0.5) * sp, 0);
      const alt = i % 2 === 1;
      withAspect(x, y, () => {
        diamond(34, OUTLINE, 4);
        diamond(31, alt ? SAGE : FIELD2, 4);
        diamond(22, GOLD, 4);
        diamond(18, alt ? FIELD : NAVY2, 3);
        star8(10, IVORY, 0.55);
        diamond(3.5, OUTLINE, 2);
      });
    }
  }
  for (const [cx, cy] of [[MAIN, MAIN], [S - MAIN, MAIN], [MAIN, S - MAIN], [S - MAIN, S - MAIN]]) {
    withAspect(cx, cy, () => {
      octagon(38, OUTLINE, 4);
      octagon(35, FIELD2, 4);
      star8(28, OUTLINE);
      star8(25, GOLD);
      star8(18, NAVY);
      diamond(7, IVORY, 2);
    });
  }
  band(128, 4, OUTLINE);
  // camel inner guard with a running chain of madder knots
  band(132, 16, GOLD);
  for (let t = 140; t <= S - 140; t += 14) {
    for (const [x, y] of [[t, 140], [t, S - 140]]) withAspect(x, y, () => diamond(6.5, RUST, 2));
    for (const [x, y] of [[140, t], [S - 140, t]]) withAspect(x, y, () => diamond(6.5, RUST, 2));
  }
  band(148, 4, OUTLINE);
  band(152, 5, SAGE);
  band(157, 3, OUTLINE);

  // ---- Wool knots, warp/weft grain, abrash and aged patina --------------------------------
  const img = ctx.getImageData(0, 0, S, S);
  const d = img.data;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const knot = ((x >> 1) + (y >> 1)) & 1 ? 5 : -5;
      const weft = (y & 3) === 0 ? -6 : 0;
      const warp = x % 6 === 0 ? -3 : 0;
      const n = (hash2(x, y, 9) - 0.5) * 18 + knot + weft + warp;
      let r = d[i];
      let g = d[i + 1];
      let b = d[i + 2];
      const lum = r * 0.3 + g * 0.59 + b * 0.11;
      // antique sun-fade: slightly softened saturation everywhere, worn low-pile patches toward camel-grey
      const wear = smooth(clamp((vnoise(x / 84, y / 84, 13, 13, 4) - 0.58) / 0.3, 0, 1)) * 0.38;
      const fade = 0.1 + wear;
      r = lerp(r, lum * 1.08 + 6, fade);
      g = lerp(g, lum * 0.98 + 4, fade);
      b = lerp(b, lum * 0.84, fade);
      // faint grime toward the outer edges (foot traffic)
      const ex = Math.min(x, S - 1 - x, y, S - 1 - y) / S;
      const grime = 1 - 0.08 * clamp(1 - ex * 8, 0, 1);
      d[i] = clamp((r + n) * grime, 0, 222);
      d[i + 1] = clamp((g + n) * grime, 0, 214);
      d[i + 2] = clamp((b + n) * grime, 0, 200);
    }
  }
  ctx.putImageData(img, 0, 0);

  const { bump } = paintPixels(256, 256, (u, v, out, x, y) => {
    const tuft = ((x >> 1) + (y >> 1)) & 1;
    out[3] = 0.45 + tuft * 0.2 + (hash2(x, y, 33) - 0.5) * 0.35;
  });
  const map = canvasTex(c, { wrap: false, aniso: 16 });
  return { map, bump: normalTex(bump, { repeat: [14, 10] }) };
}

/** Rug fringe strip: knotted cream wool strands on transparent background. */
function createFringeTexture() {
  const { c, ctx } = makeCanvas(128, 1024);
  const rand = mulberry32(5);
  ctx.clearRect(0, 0, 128, 1024);
  for (let y = 2; y < 1024; y += 5) {
    ctx.strokeStyle = `rgb(${226 + rand() * 20 - 10}, ${214 + rand() * 18 - 9}, ${186 + rand() * 18 - 9})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    const len = 96 + rand() * 30;
    for (let x = 0; x <= len; x += 8) ctx.lineTo(x, y + Math.sin(x * 0.08 + y) * 1.4 + (rand() - 0.5));
    ctx.stroke();
  }
  ctx.fillStyle = '#d8ccb0';
  for (let y = 0; y < 1024; y += 20) {
    ctx.beginPath();
    ctx.ellipse(10, y + 10, 7, 9, 0, 0, TAU);
    ctx.fill();
  }
  return canvasTex(c, { wrap: false });
}

/** Running-bond brick & mortar (or tan firebrick with soot). */
function createBrickTextures({ fire = false, seed = 55 } = {}) {
  const S = 256;
  const rows = fire ? 8 : 10;
  const cols = fire ? 3 : 4;
  const shadesRed = ['#9a5240', '#8a4a3a', '#a65e48', '#7e4234', '#b06a50', '#93503f', '#6f3b2f'];
  const shadesFire = ['#b98a5e', '#a77a52', '#c4966a', '#9b6e49'];
  const shades = (fire ? shadesFire : shadesRed).map(hexRgb);
  const MORTAR = fire ? hexRgb('#5a4b40') : hexRgb('#cdbfae');
  const { color, bump } = paintPixels(S, S, (u, v, out, x, y) => {
    const bh = S / rows;
    const bw = S / cols;
    const r = Math.floor(y / bh);
    const off = r % 2 ? bw * 0.5 : 0;
    const xx = (x + off) % S;
    const col = Math.floor(xx / bw);
    const fx = xx - col * bw;
    const fy = y - r * bh;
    const m = 1.7 + vnoise(u * 32, v * 32, 32, 32, seed);
    const edge = Math.min(fx, bw - fx, fy, bh - fy);
    const inBrick = edge > m;
    const h = hash2(col, r, seed);
    const sh = shades[Math.floor(h * shades.length)];
    const grit = (hash2(x, y, seed + 2) - 0.5) * 26;
    const mottle = (fbm(u, v, 8, 8, seed + 3, 3) - 0.5) * 40;
    if (inBrick) {
      const chip = edge < m + 2.5 ? -12 : 0;
      for (let ch = 0; ch < 3; ch++) out[ch] = sh[ch] + grit + mottle + chip;
      out[3] = 0.72 + (hash2(x >> 2, y >> 2, seed + 7) - 0.5) * 0.16 + mottle / 400;
    } else {
      for (let ch = 0; ch < 3; ch++) out[ch] = MORTAR[ch] + grit * 0.6;
      out[3] = 0.2 + (edge / m) * 0.15;
    }
    if (fire) {
      // soot: darker toward the top & center of the firebox back
      const soot = clamp(1.25 - v * 1.1 + (fbm(u, v, 4, 4, seed + 9, 3) - 0.5) * 0.9, 0, 1) * 0.85;
      for (let ch = 0; ch < 3; ch++) out[ch] = lerp(out[ch], 14, soot);
    }
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/** Honed limestone for the hearth slab. */
function createStoneTextures() {
  const { color, bump } = paintPixels(256, 256, (u, v, out) => {
    const n = fbm(u, v, 4, 4, 61, 4);
    const vein = Math.pow(1 - Math.abs(Math.sin((u * 3 + v * 1.4 + fbm(u, v, 3, 3, 62, 3) * 2.2) * Math.PI)), 18);
    const pores = hash2(Math.floor(u * 512), Math.floor(v * 512), 63) > 0.992 ? -30 : 0;
    const k = (n - 0.5) * 34 - vein * 38 + pores;
    out[0] = 176 + k;
    out[1] = 168 + k;
    out[2] = 156 + k * 0.95;
    out[3] = 0.55 + (n - 0.5) * 0.3 + pores / 200;
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/** Bark: vertical fissured ridges (V runs along the branch). */
function createBarkTextures() {
  const { color, bump } = paintPixels(128, 256, (u, v, out) => {
    const ridge = fbm(u, v, 10, 3, 71, 3);
    const fissure = Math.pow(Math.abs(Math.sin((u * 10 + fbm(u, v, 4, 2, 72, 2) * 2) * Math.PI)), 0.35);
    const k = ridge * 0.6 + fissure * 0.4;
    out[0] = 62 + k * 70;
    out[1] = 48 + k * 52;
    out[2] = 36 + k * 36;
    out[3] = k;
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/** Botanical leaf: neutral (tinted by material color), midrib + curved secondary veins. */
function createLeafTexture() {
  const W = 256;
  const H = 512;
  const { c, ctx } = makeCanvas(W, H);
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#9a9a9a');
  g.addColorStop(0.5, '#e6e6e6');
  g.addColorStop(1, '#9a9a9a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const rand = mulberry32(12);
  for (let i = 0; i < 2400; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(rand() * W, rand() * H, 3, 3);
  }
  // secondary veins (canvas y=0 is the leaf tip because of flipY)
  ctx.strokeStyle = 'rgba(255,255,240,0.55)';
  ctx.lineWidth = 3;
  for (let y = 40; y < H - 20; y += 34) {
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(W / 2, y + 26);
      ctx.quadraticCurveTo(W / 2 + s * 60, y + 8, W / 2 + s * 120, y - 22);
      ctx.stroke();
    }
  }
  ctx.strokeStyle = 'rgba(255,255,235,0.9)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.stroke();
  return canvasTex(c, { wrap: false });
}

/** Charred log bark (map) + glowing ember fissure network (emissiveMap). */
function createLogTextures() {
  const { color } = paintPixels(256, 256, (u, v, out) => {
    const n = fbm(u, v, 3, 12, 81, 3);
    const ash = fbm(u, v, 6, 6, 82, 2) > 0.62 ? 60 : 0;
    out[0] = 26 + n * 40 + ash;
    out[1] = 20 + n * 28 + ash * 0.95;
    out[2] = 16 + n * 20 + ash * 0.9;
    out[3] = n;
  });
  const { c, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 256, 256);
  const rand = mulberry32(83);
  ctx.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    let x = rand() * 256;
    let y = rand() * 256;
    ctx.strokeStyle = rand() > 0.4 ? '#ff7a1a' : '#ffb347';
    ctx.lineWidth = 1 + rand() * 2.4;
    ctx.shadowColor = '#ff5a00';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (rand() - 0.5) * 30;
      y += 6 + rand() * 18;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  return { map: canvasTex(color), ember: canvasTex(c) };
}

/** Log end grain with glowing rim. */
function createLogEndTexture() {
  const { c, ctx } = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, '#6b4a30');
  g.addColorStop(0.75, '#3a261a');
  g.addColorStop(0.9, '#ff7a26');
  g.addColorStop(1, '#2a1a10');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(30,18,10,0.6)';
  for (let r = 8; r < 56; r += 5) {
    ctx.beginPath();
    ctx.arc(64, 64, r, 0, TAU);
    ctx.stroke();
  }
  return canvasTex(c, { wrap: false });
}

/** Glowing coal bed. */
function createEmberBedTexture() {
  const { color } = paintPixels(256, 128, (u, v, out) => {
    const n = fbm(u, v, 12, 6, 91, 3);
    const hot = clamp((n - 0.45) * 3.2, 0, 1);
    out[0] = 30 + hot * 225;
    out[1] = 12 + hot * hot * 130;
    out[2] = 6 + hot * hot * hot * 40;
    out[3] = 0;
  });
  return canvasTex(color);
}

/** Flame tongue sprite (additive): hot core, orange body, red feathered tips. */
function createFlameTexture(variant = 0) {
  const W = 128;
  const H = 256;
  const { c, ctx } = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  ctx.filter = 'blur(5px)';
  const body = (w, top, col0, col1, col2, lean) => {
    const g = ctx.createLinearGradient(0, H, 0, top);
    g.addColorStop(0, col0);
    g.addColorStop(0.45, col1);
    g.addColorStop(1, col2);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(W / 2 - w, H - 18);
    ctx.bezierCurveTo(W / 2 - w * 1.1, H * 0.55, W / 2 - w * 0.2 + lean, top + 40, W / 2 + lean, top);
    ctx.bezierCurveTo(W / 2 + w * 0.3 + lean, top + 50, W / 2 + w * 1.1, H * 0.55, W / 2 + w, H - 18);
    ctx.quadraticCurveTo(W / 2, H + 6, W / 2 - w, H - 18);
    ctx.fill();
  };
  const lean = variant === 1 ? 10 : variant === 2 ? -8 : 0;
  body(46, 18, 'rgba(255,120,30,0.9)', 'rgba(255,80,20,0.6)', 'rgba(160,20,0,0)', lean);
  body(30, 60, 'rgba(255,210,110,1)', 'rgba(255,150,40,0.85)', 'rgba(255,80,10,0)', lean * 0.6);
  body(16, 120, 'rgba(255,248,215,1)', 'rgba(255,220,130,0.9)', 'rgba(255,170,60,0)', lean * 0.3);
  ctx.filter = 'none';
  return canvasTex(c, { wrap: false });
}

/** Soft round glow sprite (sparks, motes, bulbs). */
function createGlowSprite(inner = 'rgba(255,255,255,1)', mid = 'rgba(255,255,255,0.35)') {
  const { c, ctx } = makeCanvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, inner);
  g.addColorStop(0.35, mid);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return canvasTex(c, { wrap: false });
}

/**
 * Impressionist painting: lay down a composition, then re-paint it with thousands of
 * short jittered brush strokes sampled from the underpainting.
 */
function createPainting(w, h, seed, compose, strokes = 9000, brush = [2.5, 6]) {
  const base = makeCanvas(w, h);
  compose(base.ctx, w, h, mulberry32(seed + 1));
  const src = base.ctx.getImageData(0, 0, w, h).data;
  const out = makeCanvas(w, h);
  const ctx = out.ctx;
  ctx.drawImage(base.c, 0, 0);
  const rand = mulberry32(seed);
  ctx.lineCap = 'round';
  for (let i = 0; i < strokes; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const k = ((y | 0) * w + (x | 0)) * 4;
    const j = (rand() - 0.5) * 34;
    ctx.strokeStyle = `rgb(${clamp(src[k] + j, 0, 255) | 0},${clamp(src[k + 1] + j, 0, 255) | 0},${clamp(src[k + 2] + j * 0.8, 0, 255) | 0})`;
    ctx.lineWidth = brush[0] + rand() * (brush[1] - brush[0]);
    const a = (y < h * 0.45 ? 0 : 0.4) + (rand() - 0.5) * 1.1;
    const L = 3 + rand() * 9;
    ctx.beginPath();
    ctx.moveTo(x - Math.cos(a) * L, y - Math.sin(a) * L);
    ctx.lineTo(x + Math.cos(a) * L, y + Math.sin(a) * L);
    ctx.stroke();
  }
  // canvas weave
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = (x % 3 === 0 ? -7 : 0) + (y % 3 === 0 ? -7 : 0);
      d[i] = clamp(d[i] + t, 0, 255);
      d[i + 1] = clamp(d[i + 1] + t, 0, 255);
      d[i + 2] = clamp(d[i + 2] + t, 0, 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvasTex(out.c, { wrap: false });
}

function composeValleyLandscape(ctx, w, h) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, '#4f78a4');
  sky.addColorStop(0.5, '#a9c3dc');
  sky.addColorStop(1, '#f4cf9c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const sun = ctx.createRadialGradient(w * 0.68, h * 0.42, 4, w * 0.68, h * 0.42, w * 0.22);
  sun.addColorStop(0, 'rgba(255,244,210,1)');
  sun.addColorStop(1, 'rgba(255,214,150,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  for (const [cx, cy, r] of [[0.2, 0.18, 0.07], [0.32, 0.14, 0.05], [0.82, 0.2, 0.06]]) {
    ctx.beginPath();
    ctx.ellipse(cx * w, cy * h, r * w, r * h * 0.7, 0, 0, TAU);
    ctx.fill();
  }
  const ridge = (y0, amp, freq, col, ph) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 6) {
      ctx.lineTo(x, y0 * h - Math.abs(Math.sin(x * freq + ph)) * amp * h - Math.sin(x * freq * 2.7 + ph) * amp * h * 0.3);
    }
    ctx.lineTo(w, h);
    ctx.fill();
  };
  ridge(0.55, 0.16, 0.012, '#7b8ba6', 0.4);
  ridge(0.62, 0.1, 0.018, '#5d7a6b', 1.2);
  ridge(0.72, 0.06, 0.01, '#4f6b3f', 2.1);
  // river
  ctx.fillStyle = '#9cc0d6';
  ctx.beginPath();
  ctx.moveTo(w * 0.42, h * 0.7);
  ctx.quadraticCurveTo(w * 0.55, h * 0.82, w * 0.38, h);
  ctx.lineTo(w * 0.6, h);
  ctx.quadraticCurveTo(w * 0.62, h * 0.8, w * 0.46, h * 0.7);
  ctx.fill();
  ctx.fillStyle = '#7f8a45';
  ctx.fillRect(0, h * 0.86, w * 0.35, h * 0.14);
  ctx.fillStyle = '#9a8a3e';
  ctx.fillRect(w * 0.62, h * 0.88, w * 0.38, h * 0.12);
  // trees
  for (let i = 0; i < 9; i++) {
    const tx = (i < 5 ? 0.05 + i * 0.06 : 0.7 + (i - 5) * 0.07) * w;
    const ty = h * (0.74 + (i % 3) * 0.03);
    ctx.fillStyle = i % 2 ? '#2f4a2c' : '#3c5a32';
    ctx.beginPath();
    ctx.ellipse(tx, ty, w * 0.025, h * 0.07, 0, 0, TAU);
    ctx.fill();
  }
}

function composeSeascape(ctx, w, h) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.5);
  sky.addColorStop(0, '#6a8fb8');
  sky.addColorStop(1, '#f1d7b0');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const sea = ctx.createLinearGradient(0, h * 0.5, 0, h);
  sea.addColorStop(0, '#3f6f8f');
  sea.addColorStop(1, '#1f4258');
  ctx.fillStyle = sea;
  ctx.fillRect(0, h * 0.5, w, h * 0.5);
  ctx.fillStyle = 'rgba(255,236,190,0.8)';
  ctx.fillRect(w * 0.35, h * 0.5, w * 0.3, h * 0.012);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = 'rgba(255,246,220,0.35)';
    ctx.fillRect(w * (0.3 + Math.sin(i) * 0.15), h * (0.52 + i * 0.011), w * 0.08, 2);
  }
  // cliffs + lighthouse
  ctx.fillStyle = '#6b5a48';
  ctx.beginPath();
  ctx.moveTo(w, h * 0.38);
  ctx.lineTo(w * 0.72, h * 0.5);
  ctx.lineTo(w * 0.68, h);
  ctx.lineTo(w, h);
  ctx.fill();
  ctx.fillStyle = '#5b7a46';
  ctx.fillRect(w * 0.74, h * 0.4, w * 0.26, h * 0.05);
  ctx.fillStyle = '#efe6d6';
  ctx.fillRect(w * 0.84, h * 0.22, w * 0.05, h * 0.2);
  ctx.fillStyle = '#b5443a';
  ctx.fillRect(w * 0.84, h * 0.28, w * 0.05, h * 0.03);
  ctx.fillStyle = '#ffe6a0';
  ctx.fillRect(w * 0.845, h * 0.19, w * 0.04, h * 0.035);
  // sailboat
  ctx.fillStyle = '#f5efe2';
  ctx.beginPath();
  ctx.moveTo(w * 0.28, h * 0.6);
  ctx.lineTo(w * 0.28, h * 0.46);
  ctx.lineTo(w * 0.34, h * 0.6);
  ctx.fill();
  ctx.fillStyle = '#5a3d2a';
  ctx.fillRect(w * 0.25, h * 0.6, w * 0.11, h * 0.015);
}

function composeFloralStillLife(ctx, w, h) {
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.4, 10, w * 0.5, h * 0.5, w * 0.9);
  bg.addColorStop(0, '#8a7458');
  bg.addColorStop(1, '#2e2620');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#5b3d2a';
  ctx.fillRect(0, h * 0.78, w, h * 0.22);
  // vase
  ctx.fillStyle = '#3f6680';
  ctx.beginPath();
  ctx.moveTo(w * 0.4, h * 0.8);
  ctx.bezierCurveTo(w * 0.28, h * 0.66, w * 0.38, h * 0.55, w * 0.45, h * 0.52);
  ctx.lineTo(w * 0.55, h * 0.52);
  ctx.bezierCurveTo(w * 0.62, h * 0.55, w * 0.72, h * 0.66, w * 0.6, h * 0.8);
  ctx.fill();
  const rand = mulberry32(7);
  const cols = ['#e8c34a', '#d9603e', '#f2e8d8', '#c23b4a', '#e99a3c', '#9fb6d8'];
  for (let i = 0; i < 26; i++) {
    const a = -Math.PI / 2 + (rand() - 0.5) * 2.2;
    const r = h * (0.12 + rand() * 0.22);
    const fx = w * 0.5 + Math.cos(a) * r;
    const fy = h * 0.5 + Math.sin(a) * r * 0.9;
    ctx.strokeStyle = '#4d6b35';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.54);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.fillStyle = cols[i % cols.length];
    ctx.beginPath();
    ctx.arc(fx, fy, w * (0.03 + rand() * 0.03), 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = '#c9a24a';
  ctx.beginPath();
  ctx.ellipse(w * 0.22, h * 0.78, w * 0.07, h * 0.04, 0, 0, TAU);
  ctx.fill();
}

/**
 * Painterly golden-hour landscape seen through the windows: peach/amber horizon grading to a
 * dusty-lavender zenith, backlit wispy clouds, hazy layered hills, plus a separate parallax layer
 * of continuous feathered treeline silhouettes (one connected mass, no floating blobs).
 */
function createWindowVistaTextures() {
  const W = 320;
  const H = 640;
  const SUN_U = 0.62;
  const SUN_V = 0.555;
  const skyStops = [
    [0.0, [104, 98, 138]],
    [0.22, [142, 122, 156]],
    [0.4, [204, 154, 150]],
    [0.5, [236, 178, 138]],
    [0.58, [246, 200, 150]],
    [1.0, [240, 196, 152]]
  ];
  const skyAt = (v, out) => {
    let k = 0;
    while (k < skyStops.length - 2 && v > skyStops[k + 1][0]) k++;
    const [v0, c0] = skyStops[k];
    const [v1, c1] = skyStops[k + 1];
    const t = smooth(clamp((v - v0) / (v1 - v0), 0, 1));
    out[0] = lerp(c0[0], c1[0], t);
    out[1] = lerp(c0[1], c1[1], t);
    out[2] = lerp(c0[2], c1[2], t);
  };
  // Hill ridgelines (v measured from the top) - far, mid, near
  const ridge = (u, base, amps, seed) =>
    base -
    amps[0] * (0.5 + 0.5 * Math.sin(u * TAU * 1.0 + seed)) -
    amps[1] * (0.5 + 0.5 * Math.sin(u * TAU * 2.7 + seed * 2.1)) -
    amps[2] * fbm(u, 0.5, 6, 1, 70 + Math.round(seed * 10), 3);
  const hills = [
    { base: 0.585, amps: [0.03, 0.012, 0.02], seed: 0.6, col: [176, 140, 156], haze: 0.62 },
    { base: 0.625, amps: [0.026, 0.014, 0.018], seed: 2.3, col: [128, 104, 124], haze: 0.42 },
    { base: 0.668, amps: [0.02, 0.01, 0.016], seed: 4.1, col: [72, 78, 78], haze: 0.24 }
  ];
  // ridgelines depend only on the column -> precompute per pixel column
  for (const L of hills) {
    L.line = new Float32Array(W);
    for (let x = 0; x < W; x++) L.line[x] = ridge(x / W, L.base, L.amps, L.seed);
  }
  const mist = [236, 186, 158];
  const sky = [0, 0, 0];
  const { color } = paintPixels(W, H, (u, v, out, x) => {
    skyAt(v, sky);
    let r = sky[0];
    let g = sky[1];
    let b = sky[2];
    // low sun glow (soft core + wide halo), kept below pure white
    const du = (u - SUN_U) * 0.5;
    const dv = v - SUN_V;
    const dd = Math.sqrt(du * du + dv * dv);
    const glowK = Math.exp(-(dd * dd) / 0.0009) * 0.55 + Math.exp(-dd / 0.11) * 0.32;
    r = lerp(r, 252, glowK);
    g = lerp(g, 226, glowK);
    b = lerp(b, 182, glowK);
    // backlit wispy cirrus: horizontally stretched fbm, lavender bodies with peach-lit edges
    const band = smooth(clamp((v - 0.08) / 0.12, 0, 1)) * smooth(clamp((0.52 - v) / 0.1, 0, 1));
    if (band > 0) {
      const warpU = u + (fbm(u, v, 2, 6, 91, 2) - 0.5) * 0.12;
      const n = fbm(warpU, v, 2, 22, 93, 4);
      const dens = smooth(clamp((n - 0.5) / 0.2, 0, 1)) * band;
      if (dens > 0) {
        const lit = clamp(1 - dens * 1.25, 0, 1) * (0.55 + glowK * 1.2) + v * 0.4;
        const cr = lerp(150, 250, clamp(lit, 0, 1));
        const cg = lerp(124, 196, clamp(lit, 0, 1));
        const cb = lerp(150, 156, clamp(lit, 0, 1));
        const a = dens * 0.62;
        r = lerp(r, cr, a);
        g = lerp(g, cg, a);
        b = lerp(b, cb, a);
      }
    }
    // layered hills in atmospheric haze (far -> near), soft anti-aliased ridgelines
    for (let h = 0; h < hills.length; h++) {
      const L = hills[h];
      const line = L.line[x];
      const cover = smooth(clamp((v - line) / 0.003 + 0.5, 0, 1));
      if (cover <= 0) continue;
      const depth = clamp((v - line) / 0.08, 0, 1);
      const hz = L.haze * (1 - depth * 0.35);
      let hr = lerp(L.col[0], sky[0], hz);
      let hg = lerp(L.col[1], sky[1], hz);
      let hb = lerp(L.col[2], sky[2], hz);
      // valley mist pooling below each ridge + faint sun-facing rim
      const m = smooth(clamp((v - line - 0.02) / 0.07, 0, 1)) * 0.22;
      hr = lerp(hr, mist[0], m);
      hg = lerp(hg, mist[1], m);
      hb = lerp(hb, mist[2], m);
      const rim = Math.exp(-(((v - line) / 0.004) ** 2)) * (0.25 + glowK);
      hr = lerp(hr, 248, clamp(rim * 0.5, 0, 0.6));
      hg = lerp(hg, 198, clamp(rim * 0.5, 0, 0.6));
      hb = lerp(hb, 150, clamp(rim * 0.5, 0, 0.6));
      r = lerp(r, hr, cover);
      g = lerp(g, hg, cover);
      b = lerp(b, hb, cover);
    }
    out[0] = Math.min(r, 250);
    out[1] = Math.min(g, 230);
    out[2] = Math.min(b, 200);
    out[3] = 0;
  });
  const tex = canvasTex(color, { wrap: false });

  // ---- Parallax treeline layer (RGBA): two connected silhouette bands ------------------------
  const TS = 512;
  const t = makeCanvas(TS, TS);
  const img = t.ctx.createImageData(TS, TS);
  const d = img.data;
  const r2 = mulberry32(23);
  // Crown lists -> per-column canopy top (px from top). Deciduous domes + a few spired conifers.
  // Each crown is a soft super-gaussian dome (deciduous, with leafy sub-lobes) or a tapered spire
  // (conifer). The treeline is the max of all crowns over a solid base, so every canopy is joined
  // to its neighbours and to the ground: scalloped notches between crowns, never a floating blob.
  const makeLine = (count, baseY, hMin, hMax, rMin, rMax, conifers, seed) => {
    const hgtAt = new Float32Array(TS);
    const add = (cx, h, rad, spire) => {
      for (let x = 0; x < TS; x++) {
        let dx = Math.abs(x - cx);
        dx = Math.min(dx, TS - dx); // wrap so the band tiles seamlessly
        const q = dx / rad;
        if (q > 2.6) continue;
        const y = spire ? h * Math.max(0, 1 - q) * (1 - 0.08 * (0.5 + 0.5 * Math.sin(dx * 1.7))) : h * Math.exp(-Math.pow(q, 2.6));
        if (y > hgtAt[x]) hgtAt[x] = y;
      }
    };
    for (let k = 0; k < count; k++) {
      const cx = r2() * TS;
      const hgt = hMin + r2() * (hMax - hMin);
      const rad = rMin + r2() * (rMax - rMin);
      if (r2() < conifers) {
        add(cx, hgt * 1.15, rad * 0.5, true);
        add(cx, hgt * 0.55, rad * 0.9, false); // skirt so the spire roots into the canopy
      } else {
        add(cx, hgt, rad, false);
        const lobes = 2 + Math.floor(r2() * 3);
        for (let l = 0; l < lobes; l++) add(cx + (r2() - 0.5) * 1.3 * rad, hgt * (0.78 + r2() * 0.24), rad * (0.36 + r2() * 0.16), false);
      }
    }
    const top = new Float32Array(TS);
    for (let x = 0; x < TS; x++) top[x] = baseY - hgtAt[x] - fbm(x / TS, 0.5, 20, 1, seed, 2) * 6;
    return top;
  };
  const back = makeLine(40, 346, 22, 62, 18, 38, 0.3, 401);
  const front = makeLine(30, 404, 20, 60, 20, 42, 0.22, 409);
  const BACK = [92, 82, 102];
  const FRONT = [38, 46, 42];
  for (let y = 0; y < TS; y++) {
    for (let x = 0; x < TS; x++) {
      const u = x / TS;
      const v = y / TS;
      // feathery leaf-edge displacement (high-frequency, tileable in u)
      const leafB = (fbm(u, v, 64, 64, 301, 2) - 0.5) * 9 + (fbm(u, v, 16, 16, 303, 2) - 0.5) * 7;
      const leafF = (fbm(u, v, 72, 72, 307, 2) - 0.5) * 8 + (fbm(u, v, 18, 18, 309, 2) - 0.5) * 6;
      const aB = clamp((y - (back[x] + leafB)) / 1.3 + 0.5, 0, 1);
      const aF = clamp((y - (front[x] + leafF)) / 1.2 + 0.5, 0, 1);
      // canopy clumping + warm backlit rim near the crown edges
      const clump = fbm(u, v, 12, 12, 311, 3) - 0.5;
      const rimB = Math.exp(-Math.max(0, y - back[x] - leafB) / 5) * 0.45;
      const rimF = Math.exp(-Math.max(0, y - front[x] - leafF) / 4) * 0.28;
      let r = lerp(BACK[0] + clump * 18, 214, rimB);
      let g = lerp(BACK[1] + clump * 16, 150, rimB);
      let b = lerp(BACK[2] + clump * 14, 96, rimB);
      const fr = lerp(FRONT[0] + clump * 14, 196, rimF);
      const fg = lerp(FRONT[1] + clump * 14, 128, rimF);
      const fb = lerp(FRONT[2] + clump * 10, 72, rimF);
      r = lerp(r, fr, aF);
      g = lerp(g, fg, aF);
      b = lerp(b, fb, aF);
      const a = aF + aB * (1 - aF);
      const i = (y * TS + x) * 4;
      d[i] = clamp(r, 0, 255);
      d[i + 1] = clamp(g, 0, 255);
      d[i + 2] = clamp(b, 0, 255);
      d[i + 3] = clamp(a * 255, 0, 255);
    }
  }
  t.ctx.putImageData(img, 0, 0);
  return { sky: tex, trees: canvasTex(t.c, { wrap: false }) };
}

/** Vintage clock dial with roman numerals. */
function createClockFaceTexture() {
  const { c, ctx } = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 128);
  g.addColorStop(0, '#f8f0dc');
  g.addColorStop(1, '#e2d3b0');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#2a2018';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(128, 128, 118, 0, TAU);
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(128, 128, 96, 0, TAU);
  ctx.stroke();
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * TAU;
    const r0 = i % 5 === 0 ? 104 : 110;
    ctx.lineWidth = i % 5 === 0 ? 3 : 1.2;
    ctx.beginPath();
    ctx.moveTo(128 + Math.cos(a) * r0, 128 + Math.sin(a) * r0);
    ctx.lineTo(128 + Math.cos(a) * 116, 128 + Math.sin(a) * 116);
    ctx.stroke();
  }
  const nums = ['XII', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
  ctx.fillStyle = '#2a2018';
  ctx.font = 'bold 19px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU - Math.PI / 2;
    ctx.save();
    ctx.translate(128 + Math.cos(a) * 80, 128 + Math.sin(a) * 80);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillText(nums[i], 0, 0);
    ctx.restore();
  }
  const hand = (a, len, w) => {
    ctx.save();
    ctx.translate(128, 128);
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(-w, 10);
    ctx.lineTo(0, -len);
    ctx.lineTo(w, 10);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  ctx.fillStyle = '#1b1410';
  hand(-0.95, 52, 5);
  hand(1.05, 82, 3.5);
  ctx.fillStyle = '#b8902f';
  ctx.beginPath();
  ctx.arc(128, 128, 7, 0, TAU);
  ctx.fill();
  return canvasTex(c, { wrap: false });
}

/** Coffee with crema & a latte-art rosetta. */
function createLatteTexture() {
  const { c, ctx } = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 128);
  g.addColorStop(0, '#a8714a');
  g.addColorStop(0.7, '#7a4a2a');
  g.addColorStop(0.92, '#4a2a16');
  g.addColorStop(1, '#2a160a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const random = mulberry32(1515);
  for (let i = 0; i < 320; i++) {
    const a = random() * TAU;
    const r = 119 - random() ** 3 * 28;
    ctx.fillStyle = i % 3 ? '#ffe0ac77' : '#5e3119aa';
    ctx.beginPath();
    ctx.arc(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 0.4 + random() * 1.8, 0, TAU);
    ctx.fill();
  }
  // Paired milk ribbons curve back into a single pour through the centre.
  ctx.translate(128, 126);
  ctx.rotate(-0.32);
  ctx.fillStyle = '#ffefd5';
  for (let i = 0; i < 8; i++) {
    const y = 78 - i * 18;
    const w = 80 - i * 7;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(w * 0.65, y - 4, w * 1.3, y - 42, w * 0.88, y - 54);
      ctx.bezierCurveTo(w * 0.86, y - 25, 12, y - 24, 0, y - 6);
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.beginPath();
  ctx.moveTo(-4, -58);
  ctx.quadraticCurveTo(-24, -90, 0, -85);
  ctx.quadraticCurveTo(24, -90, 4, -58);
  ctx.lineTo(0, 93);
  ctx.fill();
  return canvasTex(c, { wrap: false });
}

/** Dark potting soil. */
function createSoilTexture() {
  const { color } = paintPixels(128, 128, (u, v, out, x, y) => {
    const n = fbm(u, v, 8, 8, 101, 3);
    const grit = hash2(x, y, 102) > 0.9 ? 30 : 0;
    out[0] = 40 + n * 34 + grit;
    out[1] = 28 + n * 24 + grit * 0.9;
    out[2] = 20 + n * 16 + grit * 0.7;
    out[3] = n;
  });
  return canvasTex(color);
}

/** Simple magazine cover. */
function createMagazineTexture(bg, accent, title, seed) {
  const { c, ctx } = makeCanvas(256, 320);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 320);
  const rand = mulberry32(seed);
  const g = ctx.createLinearGradient(0, 80, 0, 300);
  g.addColorStop(0, accent);
  g.addColorStop(1, '#2b2a28');
  ctx.fillStyle = g;
  ctx.fillRect(22, 78, 212, 210);
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = `rgba(255,255,255,${0.08 + rand() * 0.15})`;
    ctx.beginPath();
    ctx.arc(30 + rand() * 200, 90 + rand() * 190, 10 + rand() * 40, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = '#111';
  ctx.font = 'bold 44px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText(title, 128, 60);
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillRect(30, 250, 120, 8);
  ctx.fillRect(30, 266, 80, 6);
  return canvasTex(c, { wrap: false });
}

/** Rattan basket weave. */
function createRattanTexture() {
  const { color, bump } = paintPixels(128, 128, (u, v, out, x, y) => {
    const p = 8;
    const cx = Math.floor(x / p);
    const cy = Math.floor(y / p);
    const fx = (x % p) / p;
    const fy = (y % p) / p;
    const over = (cx + cy) & 1;
    const s = over ? Math.sin(Math.PI * fy) : Math.sin(Math.PI * fx);
    out[0] = 150 + s * 70;
    out[1] = 112 + s * 56;
    out[2] = 66 + s * 36;
    out[3] = s;
  });
  return { map: canvasTex(color), bump: normalTex(bump) };
}

/** Earth-style globe map. */
function createGlobeTexture() {
  const { color } = paintPixels(256, 128, (u, v, out) => {
    const n = fbm(u, v, 4, 2, 121, 4);
    const lat = Math.abs(v - 0.5) * 2;
    const land = n > 0.53 - lat * 0.05;
    if (land) {
      out[0] = 196 - lat * 30;
      out[1] = 168 - lat * 20;
      out[2] = 112;
    } else {
      out[0] = 58;
      out[1] = 96 + n * 30;
      out[2] = 108 + n * 30;
    }
    out[3] = 0;
  });
  return canvasTex(color);
}

/** Subtle glossy sheen for the TV glass. */
function createScreenSheenTexture() {
  const W = 1024;
  const H = 576;
  const { c, ctx } = makeCanvas(W, H);
  // charcoal anti-glare tint, a touch cooler toward the top
  const base = ctx.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, '#11141a');
  base.addColorStop(1, '#0a0c10');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  // broad soft diagonal glass reflection + a narrower, crisper streak
  const sweep = (x0, x1, peak, width, alpha) => {
    const g = ctx.createLinearGradient(x0, 0, x1, H);
    g.addColorStop(clamp(peak - width, 0, 1), 'rgba(120,132,152,0)');
    g.addColorStop(peak, `rgba(120,132,152,${alpha})`);
    g.addColorStop(clamp(peak + width, 0, 1), 'rgba(120,132,152,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  };
  sweep(0, W * 0.55, 0.42, 0.22, 0.09);
  sweep(0, W * 0.55, 0.58, 0.035, 0.07);
  // gentle vignette toward the bezel
  const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.62);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
  // matte anti-glare micro grain
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const n = (hash2(p % W, (p / W) | 0, 77) - 0.5) * 3;
    d[i] = clamp(d[i] + n, 0, 255);
    d[i + 1] = clamp(d[i + 1] + n, 0, 255);
    d[i + 2] = clamp(d[i + 2] + n, 0, 255);
  }
  ctx.putImageData(img, 0, 0);
  return canvasTex(c, { wrap: false });
}

/** Radially brushed gunmetal / titanium for the launch pad housings. */
function createBrushedMetalTexture() {
  const { color } = paintPixels(256, 256, (u, v, out, x, y) => {
    const dx = u - 0.5;
    const dy = v - 0.5;
    const r = Math.sqrt(dx * dx + dy * dy);
    const streak = vnoise(r * 420, 0.5, 4096, 4, 131) * 0.6 + hash2(x, y, 132) * 0.4;
    const k = 120 + (streak - 0.5) * 50;
    out[0] = k;
    out[1] = k + 4;
    out[2] = k + 12;
    out[3] = streak;
  });
  return canvasTex(color);
}

// ---------------------------------------------------------------------------
// Electric-blue Launch Pads
// ---------------------------------------------------------------------------

/**
 * Crisp 512x512 pad face: sapphire plasma, azure turbine rings, cyan tech segments and a bold
 * chevron arrow pointing along +U (the mesh is rotated so +U faces the coffee table).
 * Colours stay saturated (no pure white) so bloom glows blue instead of clipping to white.
 */
function createPadFaceTexture() {
  const S = 512;
  const C = S / 2;
  const { c, ctx } = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  // Deep sapphire / royal plasma
  const g = ctx.createRadialGradient(C, C, 0, C, C, C);
  g.addColorStop(0, '#00256e');
  g.addColorStop(0.35, '#003a9e');
  g.addColorStop(0.72, '#0044cc');
  g.addColorStop(0.9, '#002a85');
  g.addColorStop(1, '#001a55');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(C, C, C, 0, TAU);
  ctx.fill();

  // The sculpted vanes supply depth and moving highlights around the face.
  ctx.save();
  ctx.translate(C, C);
  ctx.lineCap = 'round';

  // Faint hex grid in the plasma
  ctx.strokeStyle = 'rgba(68,229,255,0.12)';
  ctx.lineWidth = 1.5;
  const hs = 22;
  for (let row = -14; row <= 14; row++) {
    for (let col = -14; col <= 14; col++) {
      const hx = col * hs * 1.5;
      const hy = row * hs * 1.732 + (col % 2 ? hs * 0.866 : 0);
      if (hx * hx + hy * hy > (C * 0.95) ** 2) continue;
      ctx.beginPath();
      for (let k = 0; k <= 6; k++) {
        const a = (k / 6) * TAU;
        ctx.lineTo(hx + Math.cos(a) * hs * 0.92, hy + Math.sin(a) * hs * 0.92);
      }
      ctx.stroke();
    }
  }

  const ring = (r, w, col, blur = 0) => {
    ctx.shadowColor = col;
    ctx.shadowBlur = blur;
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.stroke();
    ctx.shadowBlur = 0;
  };

  // Electric azure inner ring + concentric turbine rings
  ring(C * 0.56, 14, '#0099ff', 18);
  ring(C * 0.56, 4, '#44e5ff', 0);
  ring(C * 0.3, 3, '#44e5ff', 8);
  ring(C * 0.75, 3, '#2fb5ff', 6);
  ring(C * 0.93, 6, '#44e5ff', 12);
  ring(C * 0.985, 3, '#0099ff', 0);

  // Turbine blades between 0.3 and 0.54
  ctx.strokeStyle = 'rgba(68,229,255,0.55)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    ctx.beginPath();
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const r = C * (0.31 + t * 0.23);
      const aa = a + t * 0.45;
      ctx.lineTo(Math.cos(aa) * r, Math.sin(aa) * r);
    }
    ctx.stroke();
  }

  // Tech segments (dashed arcs) around 0.84
  ctx.lineWidth = 9;
  for (let i = 0; i < 16; i++) {
    const a0 = (i / 16) * TAU + 0.04;
    ctx.strokeStyle = i % 4 === 0 ? '#44e5ff' : 'rgba(0,153,255,0.85)';
    ctx.beginPath();
    ctx.arc(0, 0, C * 0.84, a0, a0 + TAU / 16 - 0.1);
    ctx.stroke();
  }
  // Radial tick marks
  ctx.strokeStyle = 'rgba(68,229,255,0.7)';
  ctx.lineWidth = 2.5;
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * TAU;
    const r0 = C * (i % 4 === 0 ? 0.88 : 0.9);
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * C * 0.92, Math.sin(a) * C * 0.92);
    ctx.stroke();
  }

  // Bold directional chevron arrow (+X in canvas = +U)
  const chevron = (cx, scale, alpha) => {
    ctx.beginPath();
    ctx.moveTo(cx - 34 * scale, -62 * scale);
    ctx.lineTo(cx + 34 * scale, 0);
    ctx.lineTo(cx - 34 * scale, 62 * scale);
    ctx.lineTo(cx - 62 * scale, 62 * scale);
    ctx.lineTo(cx + 2 * scale, 0);
    ctx.lineTo(cx - 62 * scale, -62 * scale);
    ctx.closePath();
    ctx.shadowColor = '#44e5ff';
    ctx.shadowBlur = 22;
    ctx.fillStyle = `rgba(68,229,255,${alpha})`;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgba(190,246,255,${alpha})`;
    ctx.stroke();
  };
  chevron(-58, 0.62, 0.45);
  chevron(6, 0.8, 0.75);
  chevron(84, 1.0, 1.0);

  // Core hub
  const hub = ctx.createRadialGradient(0, 0, 0, 0, 0, C * 0.12);
  hub.addColorStop(0, '#7feeff');
  hub.addColorStop(0.6, '#0099ff');
  hub.addColorStop(1, 'rgba(0,68,204,0)');
  ctx.fillStyle = hub;
  ctx.beginPath();
  ctx.arc(-150, 0, C * 0.12, 0, TAU);
  ctx.fill();
  ctx.restore();

  return canvasTex(c, { wrap: false, aniso: 16 });
}

/** Rotating turbine overlay (additive). */
function createPadTurbineTexture() {
  const S = 256;
  const C = S / 2;
  const { c, ctx } = makeCanvas(S, S);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  ctx.translate(C, C);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const g = ctx.createLinearGradient(0, 0, Math.cos(a) * C, Math.sin(a) * C);
    g.addColorStop(0.55, 'rgba(0,120,255,0)');
    g.addColorStop(0.8, 'rgba(40,170,255,0.9)');
    g.addColorStop(1, 'rgba(0,80,220,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, C * 0.82, a, a + 0.32);
    ctx.stroke();
  }
  return canvasTex(c, { wrap: false });
}

/** Vertical alpha fade for the plasma column: opaque at base -> 0 at the top (soft, no hard rim). */
function createColumnAlphaTexture() {
  const { c, ctx } = makeCanvas(8, 256);
  const g = ctx.createLinearGradient(0, 256, 0, 0);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.12, '#c8c8c8');
  g.addColorStop(0.45, '#505050');
  g.addColorStop(0.8, '#141414');
  g.addColorStop(1, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 8, 256);
  const t = canvasTex(c, { srgb: false, wrap: false });
  return t;
}

/** Scrolling vertical energy streaks (tileable). */
function createColumnStreakTexture() {
  const { c, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#04122e';
  ctx.fillRect(0, 0, 256, 256);
  const rand = mulberry32(151);
  for (let i = 0; i < 70; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    const len = 30 + rand() * 120;
    const g = ctx.createLinearGradient(0, y, 0, y + len);
    const col = rand() > 0.5 ? '68,229,255' : '0,153,255';
    g.addColorStop(0, `rgba(${col},0)`);
    g.addColorStop(0.5, `rgba(${col},${0.35 + rand() * 0.5})`);
    g.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = g;
    const w = 1 + rand() * 3;
    ctx.fillRect(x, y, w, len);
    if (y + len > 256) ctx.fillRect(x, y - 256, w, len);
  }
  return canvasTex(c, { repeat: [3, 1] });
}

/** Soft electric floor glow pool. */
function createGlowPoolTexture() {
  const { c, ctx } = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(40,150,255,1)');
  g.addColorStop(0.4, 'rgba(0,100,230,0.55)');
  g.addColorStop(1, 'rgba(0,40,140,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return canvasTex(c, { wrap: false });
}

/**
 * Build every pad in ROOM_LAUNCH_PADS: gunmetal octagonal emitter housing with stabilizer fins and
 * recessed LED vents, a textured glowing face with a chevron toward the table, a soft-faded plasma
 * column with rising rings / chevron arcs / energy motes and a localized blue floor glow + light.
 * Returns { group, update(t) }.
 */
function buildLaunchPads(M) {
  const group = new THREE.Group();
  group.name = 'LaunchPads';

  const brushed = createBrushedMetalTexture();
  const faceTex = createPadFaceTexture();
  const turbineTex = createPadTurbineTexture();
  const alphaTex = createColumnAlphaTexture();
  const streakTex = createColumnStreakTexture();
  const poolTex = createGlowPoolTexture();
  const moteTex = createGlowSprite('rgba(200,245,255,1)', 'rgba(40,160,255,0.45)');

  const housingMat = new THREE.MeshStandardMaterial({ color: 0x5d6675, map: brushed, roughness: 0.3, metalness: 0.78 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1a1f28, roughness: 0.42, metalness: 0.7 });
  const ledMat = new THREE.MeshStandardMaterial({ color: 0x001a40, emissive: 0x2aa8ff, emissiveIntensity: 3.9, roughness: 0.4, metalness: 0.2 });
  const faceColor = new THREE.Color(1.9, 1.9, 1.9);
  const faceMat = new THREE.MeshBasicMaterial({ map: faceTex, color: faceColor.clone(), transparent: false });
  const turbineMat = new THREE.MeshBasicMaterial({
    map: turbineTex,
    color: 0x66ccff,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const rimGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.36, 1.45, 2.4) });
  const columnMat = new THREE.MeshBasicMaterial({
    color: 0x2f8fff,
    map: streakTex,
    alphaMap: alphaTex,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  const columnInnerMat = new THREE.MeshBasicMaterial({
    color: 0x1050ff,
    alphaMap: alphaTex,
    transparent: true,
    opacity: 0.32,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  const poolMat = new THREE.MeshBasicMaterial({
    map: poolTex,
    color: 0x3399ff,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const FIELD_H = 9.5;
  const RINGS = 3;
  const ARCS = 3;
  const MOTES = 22;
  const animPads = [];

  // Additive pulses use per-instance intensity. Allocate the colour buffer
  // here, before the animation loop, and share two draws across all pads.
  const glow = new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false
  });
  const transform = new THREE.Matrix4();
  const intensity = new THREE.Color();
  const pulses = (geometry, count) => {
    const mesh = new THREE.InstancedMesh(geometry, glow, count * ROOM_LAUNCH_PADS.length);
    mesh.userData.dynamic = true;
    mesh.renderOrder = 4;
    mesh.frustumCulled = false;
    mesh.setColorAt(0, intensity);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(mesh);
    return mesh;
  };
  const rings = pulses(new THREE.TorusGeometry(0.82, 0.014, 4, 28).rotateX(Math.PI / 2), RINGS);
  const arcPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.58, -0.8, -0.61), new THREE.Vector3(0.76, -0.4, -0.32),
    new THREE.Vector3(0.82, 0, 0), new THREE.Vector3(0.76, -0.4, 0.32), new THREE.Vector3(0.58, -0.8, 0.61)
  ]);
  const arcs = pulses(new THREE.TubeGeometry(arcPath, 10, 0.021, 4), ARCS);
  const bolt = new THREE.CylinderGeometry(0.087, 0.096, 0.055, 6);
  const vent = new THREE.BoxGeometry(0.075, 0.038, 0.38);
  for (const pad of ROOM_LAUNCH_PADS) {
    const r = pad.radius;
    const padGroup = new THREE.Group();
    padGroup.position.set(pad.x, pad.y, pad.z);
    group.add(padGroup);

    // The rug rises 0.24 units off the floor. The entire metal assembly
    // fits within the trigger cylinder, including the perimeter fasteners.
    const faceY = 0.32;
    const shell = lathe([[r, 0], [r, 0.26], [r * 0.96, 0.38], [r * 0.91, 0.45],
      [r * 0.81, 0.45], [r * 0.77, 0.39], [r * 0.77, 0.3]], 24);
    const faceted = shell.toNonIndexed();
    shell.dispose();
    faceted.computeVertexNormals();
    mk(faceted, housingMat, padGroup);
    mk(lathe([[r * 0.83, 0.44], [r * 0.82, 0.49], [r * 0.79, 0.49],
      [r * 0.765, 0.42], [r * 0.765, 0.3]], 48), M.brass, padGroup);

    // Swept brass vanes over a luminous well, alternating bolts and vents.
    const vane = gridSurface(2, 4, (u, v, p) => {
      const distance = r * (0.475 + 0.292 * v);
      const a = v * 0.42 + u * 0.16;
      p.set(Math.cos(a) * distance, 0.34 + 0.072 * u + 0.025 * v, Math.sin(a) * distance);
    });
    for (let i = 0; i < 24; i++) {
      const a = i * TAU / 24;
      const x = r * 0.87 * Math.cos(a);
      const z = r * 0.87 * Math.sin(a);
      mk(vane, M.brass, padGroup, 0, 0, 0, 0, -a);
      if (i % 2) mk(bolt, darkMat, padGroup, x, 0.46, z, 0, -a);
      else mk(vent, ledMat, padGroup, x, 0.461, z, 0, -a);
    }

    // +U on the disc maps to local +X, rotated onto the launch vector.
    const dirAngle = Math.atan2(-pad.dirZ, pad.dirX);
    mk(new THREE.CircleGeometry(r * 0.773, 48), faceMat, padGroup, 0, faceY, 0, -Math.PI / 2, 0, dirAngle);
    mk(new THREE.RingGeometry(r * 0.449, r * 0.477, 40), rimGlowMat, padGroup, 0, 0.41, 0, -Math.PI / 2);
    const turbine = mk(new THREE.CircleGeometry(r * 0.76, 36), turbineMat, padGroup, 0, 0.436, 0, -Math.PI / 2, 0, 0,
      { dynamic: true, order: 2, receive: false });

    // UV scrolling and emissive pulses need no geometry changes. Bake all
    // four columns, faces and ground washes together by material.
    mk(new THREE.PlaneGeometry(r * 4, r * 4), poolMat, padGroup, 0, 0.255, 0, -Math.PI / 2, 0, 0, { order: 1, receive: false });
    mk(new THREE.CylinderGeometry(r * 0.6, r * 0.76, FIELD_H, 24, 1, true), columnMat,
      padGroup, 0, faceY + FIELD_H / 2, 0, 0, 0, 0, { order: 3, receive: false });
    mk(new THREE.CylinderGeometry(r * 0.36, r * 0.46, FIELD_H * 0.8, 18, 1, true), columnInnerMat,
      padGroup, 0, faceY + FIELD_H * 0.4, 0, 0, 0, 0, { order: 3, receive: false });

    // --- Floating upward energy motes ---
    const motePos = new Float32Array(MOTES * 3);
    const moteSeed = new Float32Array(MOTES * 3);
    const rand = mulberry32(200 + animPads.length * 13);
    for (let i = 0; i < MOTES; i++) {
      moteSeed[i * 3] = rand() * TAU; // angle
      moteSeed[i * 3 + 1] = 0.25 + rand() * 0.7; // radius fraction
      moteSeed[i * 3 + 2] = rand(); // phase
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    moteGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, FIELD_H / 2, 0), FIELD_H);
    const moteMat = new THREE.PointsMaterial({
      map: moteTex,
      color: new THREE.Color(0.4, 1.4, 2.1),
      size: 0.55,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const motes = new THREE.Points(moteGeo, moteMat);
    motes.userData.dynamic = true;
    motes.renderOrder = 5;
    padGroup.add(motes);

    animPads.push({ pad, turbine, motes, motePos, moteSeed, r, faceY, phase: animPads.length * 1.7 });
  }
  bakeGroup(group);
  for (const mesh of group.children) {
    if (mesh.isMesh && mesh.material !== M.brass && mesh.material !== housingMat && mesh.material !== darkMat) mesh.userData.dynamic = true;
  }

  const update = (time) => {
    const pulse = 0.5 + 0.5 * Math.sin(time * 4.2);
    const f = 1.78 + pulse * 0.32;
    faceMat.color.setRGB(f, f, f);
    ledMat.emissiveIntensity = 3.15 + pulse * 1.45;
    rimGlowMat.color.setRGB(0.31 + pulse * 0.12, 1.27 + pulse * 0.42, 2.16 + pulse * 0.54);
    poolMat.opacity = 0.56 + pulse * 0.28;
    columnMat.opacity = 0.45 + pulse * 0.18;
    streakTex.offset.y = -time * 0.55;
    turbineMat.opacity = 0.65 + pulse * 0.3;
    for (let p = 0; p < animPads.length; p++) {
      const P = animPads[p];
      const t = time + P.phase;
      P.turbine.rotation.z = time * 1.4;
      const pad = P.pad;
      for (let i = 0; i < RINGS; i++) {
        const u = (t * 0.5 + i / RINGS) % 1;
        const s = P.r * (1 - u * 0.28);
        transform.makeScale(s, s, s).setPosition(pad.x, pad.y + P.faceY + 0.2 + u * FIELD_H * 0.95, pad.z);
        rings.setMatrixAt(p * RINGS + i, transform);
        const k = 0.9 * Math.sin(u * Math.PI) * (1 - u * 0.5);
        rings.setColorAt(p * RINGS + i, intensity.setRGB(0.32 * k, 1.5 * k, 2.2 * k));
      }
      for (let i = 0; i < ARCS; i++) {
        const u = (t * 0.62 + i / ARCS + 0.17) % 1;
        const s = P.r * (1 - u * 0.3);
        transform.set(pad.dirX * s, 0, -pad.dirZ * s, pad.x,
          0, 1, 0, pad.y + P.faceY + 1.2 + u * FIELD_H * 0.85,
          pad.dirZ * s, 0, pad.dirX * s, pad.z,
          0, 0, 0, 1);
        arcs.setMatrixAt(p * ARCS + i, transform);
        const k = 0.85 * Math.sin(u * Math.PI);
        arcs.setColorAt(p * ARCS + i, intensity.setRGB(0.45 * k, 1.65 * k, 2.3 * k));
      }
      const mp = P.motePos;
      const ms = P.moteSeed;
      for (let i = 0; i < MOTES; i++) {
        const u = (((time * 0.32 + ms[i * 3 + 2]) % 1) + 1) % 1;
        const a = ms[i * 3] + u * 2.4;
        const rr = P.r * ms[i * 3 + 1] * (1 - u * 0.35);
        mp[i * 3] = Math.cos(a) * rr;
        mp[i * 3 + 1] = P.faceY + 0.2 + u * FIELD_H;
        mp[i * 3 + 2] = Math.sin(a) * rr;
      }
      P.motes.geometry.attributes.position.needsUpdate = true;
    }
    rings.instanceMatrix.needsUpdate = true;
    rings.instanceColor.needsUpdate = true;
    arcs.instanceMatrix.needsUpdate = true;
    arcs.instanceColor.needsUpdate = true;
  };
  update(0);

  return { group, update };
}

// ---------------------------------------------------------------------------
// Architectural shell: floor, rug, plaster walls, wainscoting, crown, coffered ceiling,
// deep window bays with sculpted drapery, and the adjoining hallway.
// ---------------------------------------------------------------------------

// Wall descriptors: `along` = axis the wall runs on, `pos` = inner face coordinate, `n` = inward sign.
const WALLS = {
  north: { along: 'x', pos: -ROOM_HALF_Z, n: 1, rotY: -Math.PI / 2 },
  south: { along: 'x', pos: ROOM_HALF_Z, n: -1, rotY: Math.PI / 2 },
  west: { along: 'z', pos: -ROOM_HALF_X, n: 1, rotY: 0 },
  east: { along: 'z', pos: ROOM_HALF_X, n: -1, rotY: Math.PI }
};

/** Place a box flush against a wall: s = coord along wall, out = distance of box centre from wall. */
function wallBox(parent, wall, geoFn, mat, s, y, len, h, thick, out) {
  const g = wall.along === 'x' ? geoFn(len, h, thick) : geoFn(thick, h, len);
  const m = new THREE.Mesh(g, mat);
  if (wall.along === 'x') m.position.set(s, y, wall.pos + wall.n * out);
  else m.position.set(wall.pos + wall.n * out, y, s);
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Run a molding profile along a wall segment [s0, s1] at height y. */
function wallRun(parent, wall, profile, mat, s0, s1, y) {
  const len = s1 - s0;
  const m = new THREE.Mesh(moldingRun(profile, len), mat);
  const mid = (s0 + s1) / 2;
  if (wall.along === 'x') m.position.set(mid, y, wall.pos);
  else m.position.set(wall.pos, y, mid);
  m.rotation.y = wall.rotY;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

const BASEBOARD_PROFILE = [
  [0, 0],
  [1.05, 0],
  [1.05, 0.5],
  [0.9, 0.62],
  [0.9, 4.6],
  ...arcPts(0.9, 5.0, 0.4, -Math.PI / 2, 0, 3).map(([x, y]) => [x, y]),
  [1.3, 5.0],
  [1.3, 5.35],
  [0.75, 5.55],
  ...arcPts(0.45, 5.55, 0.3, 0, Math.PI / 2, 3),
  [0, 5.85]
].filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);

const CHAIR_RAIL_PROFILE = [
  [0, -1.1],
  [0.55, -1.1],
  [0.7, -0.85],
  ...arcPts(0.75, -0.25, 0.55, -Math.PI / 2, Math.PI / 2, 6).map(([x, y]) => [x + 0.35, y]),
  [0.9, 0.42],
  [0.55, 0.7],
  [0, 0.75]
];

const CROWN_PROFILE = [
  [0, 0],
  [0, -6.2],
  [0.5, -6.2],
  [0.5, -5.6],
  [0.95, -5.3],
  ...arcPts(4.4, -4.9, 3.45, Math.PI, Math.PI / 2, 8),
  [4.9, -1.45],
  [4.9, -0.95],
  [5.6, -0.95],
  [5.6, 0]
];

/** Raised-panel wainscot along one wall segment (s0..s1), panel zone y0..y1. */
function wainscotSegment(parent, wall, M, s0, s1, y0, y1) {
  const len = s1 - s0;
  if (len < 4) return;
  const n = Math.max(1, Math.round(len / 19));
  const gap = 2.6;
  const pw = (len - gap * (n + 1)) / n;
  const ph = y1 - y0 - gap * 2;
  // backer board
  wallBox(parent, wall, (a, b, c) => pbox(a, b, c, 0.2), M.wainscot, (s0 + s1) / 2, (y0 + y1) / 2, len, y1 - y0, 0.4, 0.2);
  for (let i = 0; i < n; i++) {
    const sc = s0 + gap + pw / 2 + i * (pw + gap);
    const yc = (y0 + y1) / 2;
    // raised field with a soft bevel
    wallBox(parent, wall, (a, b, c) => bevelBox(a, b, c, 0.35, 0.2), M.wainscot, sc, yc, pw - 1.6, ph - 1.6, 0.7, 0.5);
    // applied bolection frame
    const fr = 0.55;
    wallBox(parent, wall, (a, b, c) => bevelBox(a, b, c, 0.22, 0.2), M.trim, sc, yc + ph / 2 - fr / 2, pw, fr, 0.75, 0.62);
    wallBox(parent, wall, (a, b, c) => bevelBox(a, b, c, 0.22, 0.2), M.trim, sc, yc - ph / 2 + fr / 2, pw, fr, 0.75, 0.62);
    wallBox(parent, wall, (a, b, c) => bevelBox(a, b, c, 0.22, 0.2), M.trim, sc - pw / 2 + fr / 2, yc, fr, ph, 0.75, 0.62);
    wallBox(parent, wall, (a, b, c) => bevelBox(a, b, c, 0.22, 0.2), M.trim, sc + pw / 2 - fr / 2, yc, fr, ph, 0.75, 0.62);
  }
}

/** Sculpted pleated drape panel (local: x = depth, y = up, z = along wall). */
function drapeGeometry({ top, bottom, zOut, side, w0 = 12, wTie = 5.4, wBottom = 8.6, tieY = 8, folds = 7, xRod }) {
  const H = top - bottom;
  const vt = (top - tieY) / H;
  return gridSurface(
    42,
    24,
    (u, v, P) => {
      let W;
      if (v < vt) W = w0 - (w0 - wTie) * Math.pow(v / vt, 1.7);
      else W = wTie + (wBottom - wTie) * smooth((v - vt) / (1 - vt));
      const d = (1 - u) * W;
      const z = zOut - side * d;
      const amp = clamp(0.42 * (w0 / W), 0.4, 1.25) * (0.75 + 0.25 * Math.sin(u * 3.1 + v * 2));
      const phase = u * folds * TAU + v * 0.6;
      const tieTight = Math.exp(-(((v - vt) / 0.035) ** 2)) * 0.35;
      const x = xRod - (0.5 + 0.5 * Math.sin(phase)) * amp * (1 - tieTight) - 0.15;
      const y = top - v * H + (v > 0.985 ? 0 : 0);
      P.set(x, y, z);
    },
    [4, 9]
  );
}

function buildShell(root, M, T, detail) {
  const shell = new THREE.Group();
  shell.name = 'RoomShell';
  root.add(shell);
  const F = ROOM_FLOOR_Y;
  const C = ROOM_CEIL_Y;
  const roomH = C - F;
  const midY = (C + F) / 2;

  // ---- Hardwood floor -------------------------------------------------------
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_HALF_X * 2, ROOM_HALF_Z * 2), M.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = F;
  floor.receiveShadow = true;
  root.add(floor);

  // ---- Heirloom rug + woven fringe -----------------------------------------
  const rugGroup = new THREE.Group();
  root.add(rugGroup);
  mk(new THREE.BoxGeometry(92, 0.24, 68), M.rug, rugGroup, 0, F + 0.12, 6); // full-rug UVs for the medallion
  for (const sx of [-1, 1]) {
    const fringe = mk(new THREE.PlaneGeometry(2.8, 68), M.fringe, rugGroup, sx * (46 + 1.35), F + 0.05, 6, -Math.PI / 2, 0, 0);
    if (sx < 0) fringe.rotation.z = Math.PI;
  }

  // ---- Plaster walls --------------------------------------------------------
  const plasterBox = (w, h, d) => projectUVs(new THREE.BoxGeometry(w, h, d), 1 / 22);
  const addWall = (w, h, d, x, y, z) => mk(plasterBox(w, h, d), M.wall, shell, x, y, z);
  addWall(ROOM_HALF_X * 2, roomH, 2, 0, midY, -ROOM_HALF_Z - 1);
  addWall(2, roomH, ROOM_HALF_Z * 2, -ROOM_HALF_X - 1, midY, 0);
  addWall(29, roomH, 2, -70.5, midY, ROOM_HALF_Z + 1);
  addWall(32, 28, 2, -40, 54, ROOM_HALF_Z + 1);
  addWall(109, roomH, 2, 30.5, midY, ROOM_HALF_Z + 1);
  // East wall around the two window openings (z: [-44,-10] & [10,44], y: [-3, 50])
  addWall(2, 15, ROOM_HALF_Z * 2, ROOM_HALF_X + 1, -10.5, 0);
  addWall(2, 18, ROOM_HALF_Z * 2, ROOM_HALF_X + 1, 59, 0);
  addWall(2, 53, 31, ROOM_HALF_X + 1, 23.5, -59.5);
  addWall(2, 53, 20, ROOM_HALF_X + 1, 23.5, 0);
  addWall(2, 53, 31, ROOM_HALF_X + 1, 23.5, 59.5);

  // ---- Wainscoting, chair rail, baseboards ---------------------------------
  const RAIL_Y = 12;
  const PANEL_Y0 = F + 6.2;
  const PANEL_Y1 = RAIL_Y - 1.1;
  const runs = {
    north: [[-85, -62.5], [-33.5, -17.6], [17.6, 33.5], [62.5, 85]],
    south: [[-85, -57.6], [-22.4, 85]],
    west: [[-75, 75]],
    eastPier: [[-75, -45.8], [-8.2, 8.2], [45.8, 75]],
    eastSill: [[-43.6, -10.4], [10.4, 43.6]]
  };
  for (const key of ['north', 'south', 'west']) {
    const wall = WALLS[key];
    for (const [a, b] of runs[key]) {
      wainscotSegment(shell, wall, M, a, b, PANEL_Y0, PANEL_Y1);
      wallRun(shell, wall, CHAIR_RAIL_PROFILE, M.trim, a, b, RAIL_Y);
      wallRun(shell, wall, BASEBOARD_PROFILE, M.trim, a, b, F);
    }
  }
  for (const [a, b] of runs.eastPier) {
    wainscotSegment(shell, WALLS.east, M, a, b, PANEL_Y0, PANEL_Y1);
    wallRun(shell, WALLS.east, CHAIR_RAIL_PROFILE, M.trim, a, b, RAIL_Y);
    wallRun(shell, WALLS.east, BASEBOARD_PROFILE, M.trim, a, b, F);
  }
  for (const [a, b] of runs.eastSill) {
    wainscotSegment(shell, WALLS.east, M, a, b, PANEL_Y0, -7.4);
    wallRun(shell, WALLS.east, BASEBOARD_PROFILE, M.trim, a, b, F);
  }

  // ---- Crown molding around the ceiling perimeter ---------------------------
  wallRun(shell, WALLS.north, CROWN_PROFILE, M.trim, -ROOM_HALF_X, ROOM_HALF_X, C);
  wallRun(shell, WALLS.south, CROWN_PROFILE, M.trim, -ROOM_HALF_X, ROOM_HALF_X, C);
  wallRun(shell, WALLS.west, CROWN_PROFILE, M.trim, -ROOM_HALF_Z, ROOM_HALF_Z, C);
  wallRun(shell, WALLS.east, CROWN_PROFILE, M.trim, -ROOM_HALF_Z, ROOM_HALF_Z, C);

  // ---- South doorway casing -------------------------------------------------
  for (const dx of [-57.2, -22.8]) {
    mk(bevelBox(2.6, 58.4, 1.4, 0.3), M.trim, shell, dx, F + 29.2, ROOM_HALF_Z - 0.6);
    mk(bevelBox(3.2, 6.2, 1.8, 0.3), M.trim, shell, dx, F + 3.1, ROOM_HALF_Z - 0.7); // plinth block
  }
  mk(bevelBox(37.4, 2.8, 1.5, 0.3), M.trim, shell, -40, 41.6, ROOM_HALF_Z - 0.6);
  mk(bevelBox(38.6, 0.9, 2.3, 0.3), M.trim, shell, -40, 43.3, ROOM_HALF_Z - 0.9);
  // reveal liners through the wall thickness
  mk(pbox(32, 0.4, 2.2), M.trim, shell, -40, 40.2, ROOM_HALF_Z + 1);
  mk(pbox(0.4, 58, 2.2), M.trim, shell, -55.8, F + 29, ROOM_HALF_Z + 1);
  mk(pbox(0.4, 58, 2.2), M.trim, shell, -24.2, F + 29, ROOM_HALF_Z + 1);

  // ---- Coffered ceiling with recessed downlights ----------------------------
  const ceiling = new THREE.Mesh(projectUVs(new THREE.PlaneGeometry(ROOM_HALF_X * 2, ROOM_HALF_Z * 2).rotateX(Math.PI / 2), 1 / 22), M.ceiling);
  ceiling.position.y = C;
  shell.add(ceiling);
  const beamXs = [-70, -42, -14, 14, 42, 70];
  const beamZs = [-62.5, -37.5, -12.5, 12.5, 37.5, 62.5];
  const BEAM_D = 3.8;
  const BEAM_W = 3.0;
  const coveProfile = [[0, 0], [0, -0.9], ...arcPts(0.95, -0.95, 0.95, Math.PI, Math.PI / 2, 4).slice(1, -1), [0.95, 0]];
  for (const bz of beamZs) {
    mk(pbox(ROOM_HALF_X * 2, BEAM_D, BEAM_W, 0.2), M.trim, shell, 0, C - BEAM_D / 2, bz);
    mk(bevelBox(ROOM_HALF_X * 2, 0.55, BEAM_W + 0.9, 0.2, 0.2), M.trim, shell, 0, C - BEAM_D - 0.2, bz);
    for (const s of [-1, 1]) {
      const cove = mk(moldingRun(coveProfile, ROOM_HALF_X * 2), M.trim, shell, 0, C, bz + s * (BEAM_W / 2));
      cove.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2;
      void cove;
    }
  }
  for (const bx of beamXs) {
    mk(pbox(BEAM_W, BEAM_D, ROOM_HALF_Z * 2, 0.2), M.trim, shell, bx, C - BEAM_D / 2, 0);
    mk(bevelBox(BEAM_W + 0.9, 0.55, ROOM_HALF_Z * 2, 0.2, 0.2), M.trim, shell, bx, C - BEAM_D - 0.2, 0);
    for (const s of [-1, 1]) {
      const cove = mk(moldingRun(coveProfile, ROOM_HALF_Z * 2), M.trim, shell, bx + s * (BEAM_W / 2), C, 0);
      cove.rotation.y = s > 0 ? 0 : Math.PI;
    }
  }
  const trimRingGeo = lathe([[1.0, -0.12], [1.1, -0.3], [1.45, -0.3], [1.75, -0.18], [1.75, 0]], 28);
  const lensGeo = new THREE.CircleGeometry(1.05, 24).rotateX(Math.PI / 2);
  for (const cx of [-56, -28, 0, 28, 56]) {
    for (const cz of [-50, -25, 0, 25, 50]) {
      if (cx === 0 && cz === 0) continue;
      mk(trimRingGeo, M.chrome, shell, cx, C - 0.02, cz);
      mk(lensGeo, M.downlight, shell, cx, C - 0.2, cz);
    }
  }

  // ---- Deep window bays (East wall) -----------------------------------------
  const winGroup = new THREE.Group();
  root.add(winGroup);
  const WX = ROOM_HALF_X;
  const skyGeo = (u0, u1) => {
    const g = new THREE.PlaneGeometry(76, 92);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, lerp(u0, u1, uv.getX(i)));
    return g;
  };
  [-BAY_OFFSET, BAY_OFFSET].forEach((wz, wi) => {
    // outdoor sky + parallax treeline
    mk(skyGeo(wi === 0 ? 0.0 : 0.48, wi === 0 ? 0.52 : 1.0), M.sky, winGroup, WX + 16, 25, wz, 0, -Math.PI / 2, 0, { receive: false });
    mk(new THREE.PlaneGeometry(58, 46), M.trees, winGroup, WX + 9, 13, wz, 0, -Math.PI / 2, 0, { receive: false, order: 1 });

    // reveal liners (deep jambs, head, sill board)
    for (const s of [-1, 1]) mk(pbox(5.2, 53, 0.6), M.trim, winGroup, WX + 2.4, 23.5, wz + s * 17.3);
    mk(pbox(5.2, 0.6, 35.2), M.trim, winGroup, WX + 2.4, 50.3, wz);
    mk(pbox(5.2, 0.6, 35.2), M.trim, winGroup, WX + 2.4, -3.3, wz);

    // casing: fluted side casings, head with cornice cap, stool & apron
    for (const s of [-1, 1]) {
      mk(bevelBox(1.0, 55, 3.4, 0.25), M.trim, winGroup, WX - 0.5, 23.2, wz + s * 19.0);
      for (let f = -1; f <= 1; f++) mk(new THREE.CylinderGeometry(0.16, 0.16, 46, 6), M.trimShadow, winGroup, WX - 1.0, 23.8, wz + s * 19.0 + f * 0.85);
      mk(bevelBox(1.5, 4.2, 4.2, 0.3), M.trim, winGroup, WX - 0.7, 52.3, wz + s * 19.0); // rosette block
      mk(new THREE.CylinderGeometry(1.2, 1.2, 0.5, 20).rotateZ(Math.PI / 2), M.trim, winGroup, WX - 1.5, 52.3, wz + s * 19.0);
    }
    mk(bevelBox(1.0, 4.2, 34.2, 0.25), M.trim, winGroup, WX - 0.5, 52.3, wz);
    mk(bevelBox(2.2, 0.9, 43.4, 0.3), M.trim, winGroup, WX - 1.0, 54.85, wz);
    mk(bevelBox(4.4, 1.0, 41.2, 0.35), M.trim, winGroup, WX - 0.6, -3.6, wz); // stool / sill
    mk(bevelBox(0.8, 3.2, 36.6, 0.25), M.trim, winGroup, WX - 0.4, -5.8, wz); // apron

    // sash frame + meeting rail + muntin grid
    const sash = mk(frameRing(34.4, 53.4, 31.2, 50.2, 1.4, 0.2), M.trim, winGroup, SASH_X, 23.5, wz, 0, Math.PI / 2, 0);
    void sash;
    mk(bevelBox(1.6, 1.4, 31.4, 0.2), M.trim, winGroup, WX + 3.6, 23.5, wz);
    for (const mz of [-5.3, 5.3]) mk(bevelBox(1.1, 50.4, 0.7, 0.15), M.trim, winGroup, WX + 3.6, 23.5, wz + mz);
    for (const my of [11.0, 36.5]) mk(bevelBox(1.1, 0.7, 31.4, 0.15), M.trim, winGroup, WX + 3.6, my, wz);
    mk(new THREE.PlaneGeometry(31.4, 50.4), M.glass, winGroup, WX + 3.4, 23.5, wz, 0, -Math.PI / 2, 0, { receive: false, order: 2 });

    // brass curtain rod, brackets, rings and finials
    const rodX = WX - 3.4;
    const rodY = 57.2;
    mk(new THREE.CylinderGeometry(0.42, 0.42, 52, 14).rotateX(Math.PI / 2), M.brass, winGroup, rodX, rodY, wz);
    for (const s of [-1, 0, 1]) {
      mk(new THREE.CylinderGeometry(0.22, 0.22, 3.4, 8).rotateZ(Math.PI / 2), M.brass, winGroup, rodX + 1.7, rodY, wz + s * 24);
      mk(new THREE.CylinderGeometry(0.9, 0.9, 0.35, 16).rotateZ(Math.PI / 2), M.brass, winGroup, WX - 0.2, rodY, wz + s * 24);
    }
    const finial = lathe([[0.01, 0], [0.55, 0.1], [0.62, 0.4], [0.3, 0.7], [0.75, 1.25], [0.85, 1.7], [0.5, 2.2], [0.12, 2.5], [0.01, 2.55]], 18);
    finial.rotateX(Math.PI / 2);
    mk(finial, M.brass, winGroup, rodX, rodY, wz + 25.9);
    mk(finial.clone().rotateY(Math.PI), M.brass, winGroup, rodX, rodY, wz - 25.9);
    const ringGeo = new THREE.TorusGeometry(0.72, 0.12, 4, 10).rotateY(Math.PI / 2);

    // sculpted pleated drapes with gathered tiebacks
    for (const side of [-1, 1]) {
      const zOut = wz + side * 24;
      const geo = drapeGeometry({ top: rodY - 1.0, bottom: F + 0.1, zOut, side, xRod: rodX, tieY: 8 });
      mk(geo, M.curtain, winGroup, 0, 0, 0);
      for (let k = 0; k < 8; k++) mk(ringGeo, M.brass, winGroup, rodX, rodY, zOut - side * (0.6 + k * 1.55));
      // tieback band + brass holdback
      const tz = zOut - side * 2.6;
      mk(new THREE.TorusGeometry(1, 0.16, 8, 24, Math.PI * 1.2).rotateX(Math.PI / 2).rotateY(-0.4 * Math.PI), M.curtainTie, winGroup, rodX - 0.75, 8, tz, 0, 0, 0, { scale: [1.15, 1, 2.9] });
      mk(new THREE.CylinderGeometry(0.2, 0.2, 2.6, 8).rotateZ(Math.PI / 2), M.brass, winGroup, WX - 1.3, 8, zOut - side * 0.4);
      mk(lathe([[0.01, 0], [1.05, 0.05], [1.1, 0.3], [0.7, 0.55], [0.01, 0.62]], 20).rotateZ(Math.PI / 2), M.brass, winGroup, WX - 2.6, 8, zOut - side * 0.4);
    }
  });

  // ---- Adjoining hallway beyond the south doorway ---------------------------
  const hall = new THREE.Group();
  root.add(hall);
  mk(plasterBox(46, roomH, 2), M.hallWall, hall, -40, midY, ROOM_HALF_Z + 38);
  mk(plasterBox(2, roomH, 40), M.hallWall, hall, -62, midY, ROOM_HALF_Z + 19);
  mk(plasterBox(2, roomH, 40), M.hallWall, hall, -18, midY, ROOM_HALF_Z + 19);
  const hallFloor = mk(new THREE.PlaneGeometry(46, 40), M.floor, hall, -40, F, ROOM_HALF_Z + 19, -Math.PI / 2, 0, 0);
  void hallFloor;
  mk(bevelBox(14, 0.2, 34, 0.08, 0.1), M.runner, hall, -48, F + 0.1, ROOM_HALF_Z + 19);
  for (let st = 0; st < 7; st++) {
    mk(bevelBox(18, 3.6, 5.6, 0.2), M.darkWood, hall, -32, F + 2 + st * 4.2, ROOM_HALF_Z + 12 + st * 4.0);
    mk(bevelBox(18.6, 0.7, 6.2, 0.3), M.walnut, hall, -32, F + 4.1 + st * 4.2, ROOM_HALF_Z + 12.3 + st * 4.0);
  }
  const rail = mk(bevelBox(1.2, 1.4, 34, 0.4), M.walnut, hall, -41, F + 28, ROOM_HALF_Z + 22);
  rail.rotation.x = -0.68;
  for (let b = 0; b < 7; b++) mk(new THREE.CylinderGeometry(0.35, 0.35, 12, 8), M.trim, hall, -41, F + 9 + b * 4.2, ROOM_HALF_Z + 12 + b * 4.0);
  // warm sconce glow deep in the hall
  mk(new THREE.SphereGeometry(1.2, 12, 10), M.bulb, hall, -40, 30, ROOM_HALF_Z + 36.6);
  mk(lathe([[0.01, 0], [2.4, 0.2], [2.0, 2.2], [0.8, 2.4]], 18).rotateX(-Math.PI / 2), M.brass, hall, -40, 30, ROOM_HALF_Z + 36.8);

  bakeGroup(rugGroup);
  bakeGroup(shell);
  bakeGroup(winGroup);
  bakeGroup(hall);
  detail.medium.push(winGroup.children.find((c) => c.material === M.curtain) || winGroup);
  return { shell, winGroup, rugGroup, hall };
}

// ---------------------------------------------------------------------------
// Hero fireplace: brick surround, stone hearth, fluted walnut mantel, live fire & mantel decor
// ---------------------------------------------------------------------------

/** Small leaf made from a parametric grid (fold along the midrib, curl toward the tip). */
function leafGeometry(len, width, { fold = 0.22, curl = 0.18, nu = 6, nv = 10, shape = 'fiddle' } = {}) {
  const widthAt = (v) => {
    if (shape === 'ivy') {
      // broad heart base with a pointed tip
      return width * Math.pow(Math.sin(Math.PI * Math.min(1, v * 1.15 + 0.04)), 0.7) * (1.15 - v * 0.55);
    }
    if (shape === 'lance') return width * Math.pow(Math.sin(Math.PI * v), 0.8);
    // fiddle: narrow base, violin waist, broad rounded top
    const s = Math.pow(Math.sin(Math.PI * Math.min(1, v * 0.92 + 0.06)), 0.55);
    return width * s * (0.55 + 0.6 * v) * (1 - 0.18 * Math.exp(-(((v - 0.42) / 0.12) ** 2)));
  };
  return gridSurface(nu, nv, (u, v, P) => {
    const a = (u - 0.5) * 2;
    const w = widthAt(v) * 0.5;
    const x = a * w;
    const y = v * len;
    const z = Math.abs(a) * w * fold + curl * len * v * v - Math.abs(a) * Math.abs(a) * w * 0.12;
    const ripple = shape === 'fiddle' ? 0.16 * a * a * Math.sin(21 * v + a) : 0;
    P.set(x, y, z + ripple);
  });
}

function buildFireplace(root, M, T, detail, animators) {
  const F = ROOM_FLOOR_Y;
  const fp = new THREE.Group();
  fp.name = 'Fireplace';
  fp.position.set(0, F, -ROOM_HALF_Z + 3.5);
  root.add(fp);

  // ---- Stone hearth slab ----------------------------------------------------
  const hearth = boxes['fireplace-hearth'];
  const body = boxes['fireplace-body'];
  const SHELF = body.maxY - F;
  const width = body.maxX - body.minX;
  mk(bevelBox(hearth.maxX - hearth.minX, hearth.maxY - F, hearth.maxZ - hearth.minZ, 0.4, 1 / 16, false, 2),
    M.stone, fp, 0, (hearth.maxY - F) / 2, (hearth.maxZ + hearth.minZ) / 2 - fp.position.z);
  mk(bevelBox(17, 0.12, 6.0, 0.05, 1 / 8), M.firebrick, fp, 0, 2.43, -0.1);

  // ---- Brick surround with a segmental arched firebox opening -------------
  const archHalf = 8.5;
  const springY = 17;
  const crownY = 21;
  const R = (archHalf * archHalf + (crownY - springY) ** 2) / (2 * (crownY - springY));
  const cy = crownY - R;
  const a0 = Math.atan2(springY - cy, -archHalf);
  const a1 = Math.atan2(springY - cy, archHalf);
  const s = new THREE.Shape();
  s.moveTo(-17, 2.4);
  s.lineTo(-archHalf, 2.4);
  s.lineTo(-archHalf, springY);
  for (let i = 1; i <= 16; i++) {
    const a = a0 + ((a1 - a0) * i) / 16;
    s.lineTo(Math.cos(a) * R, cy + Math.sin(a) * R);
  }
  s.lineTo(archHalf, 2.4);
  s.lineTo(17, 2.4);
  s.lineTo(17, 36.4);
  s.lineTo(-17, 36.4);
  s.closePath();
  const surround = new THREE.ExtrudeGeometry(s, { depth: 4.8, bevelEnabled: false });
  surround.translate(0, 0, -3.5);
  surround.computeVertexNormals();
  projectUVs(surround, 1 / 21);
  mk(surround, M.brick, fp);
  // Individually cut voussoirs around the segmental arch.
  for (let i = 0; i < 13; i++) {
    if (i === 6) continue;
    const a = lerp(a1, a0, (i + 0.5) / 13);
    const r = R + 0.86;
    mk(bevelBox(1.29, 1.66, 0.36, 0.08), M.stone, fp, Math.cos(a) * r, cy + Math.sin(a) * r, 1.42, 0, 0, a - Math.PI / 2);
  }
  // stone keystone + springer blocks
  mk(bevelBox(2.6, 4.2, 0.9, 0.2, 1 / 10), M.stone, fp, 0, 21.6, 1.48);
  for (const sx of [-1, 1]) mk(bevelBox(2.4, 1.4, 0.8, 0.15, 1 / 10), M.stone, fp, sx * (archHalf + 0.6), springY - 0.2, 1.52);

  // ---- Firebox interior (soot-stained firebrick) ---------------------------
  const back = mk(new THREE.PlaneGeometry(13, 17.5), M.firebrick, fp, 0, 2.4 + 8.75, -2.8);
  void back;
  for (const sx of [-1, 1]) {
    const dx = archHalf - 6.5;
    const dz = 1.3 - -2.8;
    const len = Math.hypot(dx, dz);
    const wall = mk(new THREE.PlaneGeometry(len, 18.6), M.firebrick, fp, sx * (6.5 + dx / 2), 2.4 + 9.3, (1.3 + -2.8) / 2);
    wall.rotation.y = -sx * Math.atan2(dz, dx);
  }
  // smoke-shelf / throat shadow
  mk(new THREE.PlaneGeometry(17, 7), M.soot, fp, 0, 19.6, 0, Math.PI / 2 + 0.35, 0, 0);

  // ---- Fluted walnut mantel ------------------------------------------------
  const mantel = new THREE.Group();
  mantel.position.z = -1.9;
  fp.add(mantel);
  const pilX = 14.6;
  for (const sx of [-1, 1]) {
    const x = sx * pilX;
    mk(bevelBox(3.8, 28.2, 1.2, 0.18, 1 / 6, true), M.walnut, mantel, x, 2.4 + 2.6 + 14.1, 3.6);
    for (let f = -1.5; f <= 1.5; f++) mk(new THREE.CylinderGeometry(0.2, 0.2, 22.5, 6), M.walnutDark, mantel, x + f * 0.72, 19.3, 4.18);
    mk(bevelBox(4.8, 3.4, 2.0, 0.25, 1 / 6), M.walnut, mantel, x, 2.4 + 1.7, 3.9); // plinth
    mk(bevelBox(4.9, 0.7, 2.1, 0.2, 1 / 6), M.walnut, mantel, x, 2.4 + 3.6, 3.95);
    mk(bevelBox(4.8, 1.6, 2.0, 0.25, 1 / 6), M.walnut, mantel, x, 32.7, 3.9); // capital
    mk(bevelBox(5.1, 0.6, 2.2, 0.2, 1 / 6), M.walnut, mantel, x, 31.6, 4.0);
  }
  mk(bevelBox(25.4, 3.6, 1.0, 0.18, 1 / 6), M.walnut, mantel, 0, 33.6, 3.55); // frieze
  mk(bevelBox(9, 2.4, 0.5, 0.2, 1 / 6), M.walnutDark, mantel, 0, 33.6, 4.1); // carved tablet
  mk(new THREE.TorusGeometry(0.75, 0.18, 8, 20), M.brass, mantel, 0, 33.6, 4.35);
  // crown molding cove under the shelf
  const mantelCove = [[0, 0], [0, -1.7], ...arcPts(1.7, -1.7, 1.7, Math.PI, Math.PI / 2, 6).slice(1, -1), [1.7, 0]];
  const cove = mk(moldingRun(mantelCove, 34, 1 / 6), M.walnut, mantel, 0, 36.55, 4.0);
  cove.rotation.y = -Math.PI / 2;
  // corbels
  const corbel = new THREE.Shape();
  corbel.moveTo(0, 0);
  corbel.lineTo(2.6, 0);
  corbel.bezierCurveTo(2.6, -1.4, 0.8, -1.2, 1.0, -2.6);
  corbel.bezierCurveTo(1.2, -3.6, 0.4, -4.4, 0, -4.4);
  corbel.closePath();
  const corbelGeo = new THREE.ExtrudeGeometry(corbel, { depth: 2.2, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.12, bevelSegments: 2, curveSegments: 10 });
  corbelGeo.translate(0, 0, -1.1);
  corbelGeo.rotateY(-Math.PI / 2);
  projectUVs(corbelGeo, 1 / 6);
  for (const sx of [-1, 1]) mk(corbelGeo, M.walnut, mantel, sx * pilX, 36.55, 3.9, 0, 0, 0, { scale: [1, 0.85, 0.7] });
  // Dentil course, shadow line and projecting shelf.
  mk(bevelBox(34, 1.9, 6.4, 0.15, 1 / 8), M.walnutDark, fp, 0, 37.3, -0.3);
  for (let i = -13; i <= 13; i++) mk(pbox(0.72, 1.07, 0.72, 0.2, true), M.walnut, fp, i * 1.21, 37.21, 3.12);
  mk(bevelBox(34.6, 0.32, 6.96, 0.13, 1 / 8), M.walnut, fp, 0, 37.94, 0);
  mk(bevelBox(width, 1.9, body.maxZ - body.minZ, 0.38, 1 / 8, false, 2), M.walnut, fp, 0, SHELF - 0.95, 0.25);

  // Chimney and landscape sit behind the mantel ornaments.
  mk(projectUVs(new THREE.BoxGeometry(30, 46, 3.05), 1 / 22), M.wall, fp, 0, SHELF + 23, -1.975);
  mk(bevelBox(30.8, 1.0, 3.4, 0.3), M.trim, fp, 0, SHELF + 0.5, -1.8);
  const art = new THREE.Group();
  art.position.set(0, 65, -0.45);
  fp.add(art);
  mk(frameRing(32.6, 24.2, 30.6, 22.2, 1.1, 0.3), M.walnutDark, art, 0, 0, 0.55);
  mk(frameRing(31.0, 22.6, 27.4, 19.0, 1.9, 0.55), M.gilt, art, 0, 0, 0.95);
  mk(frameRing(27.8, 19.4, 26.0, 17.6, 1.2, 0.2), M.giltDark, art, 0, 0, 1.0);
  mk(new THREE.PlaneGeometry(26.2, 17.8), M.paintingMantel, art, 0, 0, 0.7);
  for (const [cx, cy2] of [[-15, 11], [15, 11], [-15, -11], [15, -11]]) {
    mk(new THREE.SphereGeometry(0.75, 12, 8), M.gilt, art, cx, cy2, 1.7, 0, 0, 0, { scale: [1, 1, 0.5] });
  }
  // picture light
  mk(new THREE.CylinderGeometry(0.35, 0.35, 2.2, 8).rotateX(Math.PI / 2), M.brass, art, 0, 13.6, 0.6);
  mk(new THREE.CylinderGeometry(0.22, 0.22, 3.4, 8), M.brass, art, 0, 14.6, 1.6, 0.5, 0, 0);
  const hood = mk(new THREE.CylinderGeometry(0.9, 0.9, 12, 16, 1, false, 0, Math.PI).rotateZ(Math.PI / 2), M.brass, art, 0, 15.6, 2.8);
  hood.rotation.x = -0.6;
  mk(new THREE.PlaneGeometry(11.4, 0.5), M.warmStrip, art, 0, 15.15, 2.95, -Math.PI / 2 - 0.6, 0, 0);

  bakeGroup(fp);
  detail.medium.push(...fp.children.filter(mesh => [M.gilt, M.giltDark, M.paintingMantel, M.warmStrip].includes(mesh.material)));

  // ---- Mantel decor (high detail) -------------------------------------------
  const decor = new THREE.Group();
  decor.position.copy(fp.position);
  root.add(decor);

  // Vintage brass mantel clock
  const clock = new THREE.Group();
  clock.position.set(0, SHELF, 1.92);
  decor.add(clock);
  mk(bevelBox(8.0, 0.8, 3.4, 0.25), M.walnut, clock, 0, 0.6, 0);
  mk(bevelBox(7.2, 0.5, 3.0, 0.2), M.brassDark, clock, 0, 1.2, 0);
  for (const [fx, fz] of [[-3.5, -1.3], [3.5, -1.3], [-3.5, 1.3], [3.5, 1.3]]) mk(new THREE.SphereGeometry(0.38, 10, 8), M.brass, clock, fx, 0.38, fz);
  const hat = new THREE.Shape();
  hat.moveTo(-3.3, 0);
  hat.lineTo(-3.3, 1.8);
  hat.bezierCurveTo(-3.3, 3.2, -1.8, 3.4, -1.2, 4.4);
  hat.quadraticCurveTo(0, 6.0, 1.2, 4.4);
  hat.bezierCurveTo(1.8, 3.4, 3.3, 3.2, 3.3, 1.8);
  hat.lineTo(3.3, 0);
  hat.closePath();
  const hatGeo = new THREE.ExtrudeGeometry(hat, { depth: 2.2, bevelEnabled: true, bevelThickness: 0.2, bevelSize: 0.18, bevelSegments: 3, curveSegments: 16 });
  hatGeo.translate(0, 0, -1.1);
  projectUVs(hatGeo, 0.18, true);
  mk(hatGeo, M.walnutDark, clock, 0, 1.45, 0);
  // Marquetry shoulders and stepped rim around the clock face.
  mk(new THREE.CylinderGeometry(2.16, 2.2, 0.42, 32), M.walnut, clock, 0, 4, 1.08, Math.PI / 2);
  for (const sx of [-1, 1]) {
    mk(new THREE.TorusGeometry(0.38, 0.064, 5, 14), M.brass, clock, sx * 2.54, 2.34, 1.32);
    mk(pbox(0.24, 0.24, 0.12), M.brass, clock, sx * 2.54, 2.34, 1.32, 0, 0, Math.PI / 4);
  }
  mk(new THREE.CircleGeometry(1.75, 40), M.clockFace, clock, 0, 4.0, 1.33);
  mk(new THREE.TorusGeometry(1.85, 0.2, 10, 40), M.brass, clock, 0, 4.0, 1.35);
  mk(new THREE.TorusGeometry(1.62, 0.06, 6, 40), M.brassDark, clock, 0, 4.0, 1.36);
  mk(new THREE.SphereGeometry(0.45, 12, 10), M.brass, clock, 0, 7.12, 0);
  mk(lathe([[0.01, 0], [0.5, 0.1], [0.3, 0.5], [0.12, 1.0], [0.01, 1.2]], 12), M.brass, clock, 0, 7.28, 0);

  // Brass candlesticks with wax candles
  const stickProfile = [
    [0.01, 0], [1.45, 0], [1.5, 0.25], [1.2, 0.5], [0.55, 0.75], [0.45, 1.3], [0.75, 1.65], [0.42, 2.0],
    [0.32, 3.6], [0.62, 4.0], [0.36, 4.4], [0.34, 5.6], [0.8, 5.9], [0.85, 6.3], [0.62, 6.35], [0.6, 6.1], [0.01, 6.1]
  ];
  const stickGeo = lathe(stickProfile, 24);
  const candleGeo = new THREE.CylinderGeometry(0.52, 0.55, 5.4, 18);
  const candlePlanes = [0, Math.PI / 2].map(a => new THREE.PlaneGeometry(0.75, 1.5).translate(0, 0.62, 0).rotateY(a));
  const flameGeo = mergeGeometries(candlePlanes);
  for (const plane of candlePlanes) plane.dispose();
  const candleFlames = [];
  for (const cx of [-8.2, 8.2]) {
    const g = new THREE.Group();
    g.position.set(cx, SHELF, 2.4);
    decor.add(g);
    mk(stickGeo, M.brass, g);
    mk(candleGeo, M.wax, g, 0, 6.1 + 2.7, 0);
    mk(lathe([[0.01, 0], [0.5, 0], [0.42, -0.25], [0.01, -0.3]], 14), M.waxDrip, g, 0, 11.5, 0);
    mk(new THREE.CylinderGeometry(0.035, 0.035, 0.45, 4), M.wick, g, 0, 11.7, 0);
    candleFlames.push(mk(flameGeo, M.candleFlame, g, 0, 11.75, 0, 0, 0, 0, { dynamic: true, order: 6, receive: false }));
  }

  // Ceramic vase with dried pampas stems
  const vase = new THREE.Group();
  vase.position.set(-14, SHELF, 1.92);
  decor.add(vase);
  mk(lathe([[0.01, 0], [1.1, 0], [1.25, 0.3], [1.9, 2.4], [2.0, 3.6], [1.5, 5.2], [0.8, 6.3], [0.75, 7.2], [0.95, 7.5], [0.82, 7.6], [0.6, 7.3], [0.55, 6.5]], 30), M.ceramicSage, vase);
  const vr = mulberry32(301);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + vr() * 0.4;
    const lean = 0.18 + vr() * 0.25;
    const top = new THREE.Vector3(Math.cos(a) * lean * 10, 15 + vr() * 5, Math.sin(a) * lean * 6);
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 6.5, 0), new THREE.Vector3(top.x * 0.4, 11, top.z * 0.4), top]);
    mk(taperedTube(curve, 12, 4, 0.08, 0.04), M.driedStem, vase);
    const plume = mk(new THREE.SphereGeometry(0.9, 10, 8), M.pampas, vase, top.x, top.y + 1.6, top.z, 0, 0, 0, { scale: [0.7, 2.6, 0.7] });
    plume.rotation.z = -Math.cos(a) * lean;
    plume.rotation.x = Math.sin(a) * lean;
  }

  // Potted trailing ivy spilling over the mantel edge
  const ivy = new THREE.Group();
  ivy.position.set(14.1, SHELF, 1.92);
  decor.add(ivy);
  mk(lathe([[0.01, 0], [1.3, 0], [1.75, 2.6], [2.05, 2.7], [2.05, 3.2], [1.8, 3.2], [1.7, 2.9]], 24), M.terracotta, ivy);
  mk(new THREE.CircleGeometry(1.72, 20).rotateX(-Math.PI / 2), M.soil, ivy, 0, 2.85, 0);
  const ivyLeaf = leafGeometry(1.5, 1.6, { shape: 'ivy', fold: 0.12, curl: 0.1, nu: 4, nv: 6 });
  const ir = mulberry32(331);
  const vineDirs = [[-0.6, 1.0], [0.1, 1.0], [0.7, 0.9], [-1.0, 0.5], [0.9, 0.3], [0.3, 1.1]];
  const P = new THREE.Vector3();
  const Tn = new THREE.Vector3();
  for (const [dx, dz] of vineDirs) {
    const hang = 6 + ir() * 9;
    const pts = [
      new THREE.Vector3(dx * 1.2, 3.1, dz * 0.8),
      new THREE.Vector3(dx * 2.6, 3.0, dz * 2.4 + 0.4),
      new THREE.Vector3(dx * 2.9, 0.8, 2.45),
      new THREE.Vector3(dx * 2.85 + (ir() - 0.5), -hang * 0.5, 2.48 + ir() * 0.4),
      new THREE.Vector3(dx * 2.9 + (ir() - 0.5), -hang, 2.12 + ir() * 0.6)
    ];
    const vine = new THREE.CatmullRomCurve3(pts);
    mk(new THREE.TubeGeometry(vine, 24, 0.07, 4, false), M.vine, ivy);
    const nLeaves = 9 + Math.floor(ir() * 4);
    for (let k = 0; k < nLeaves; k++) {
      const t = 0.08 + (k / nLeaves) * 0.9;
      vine.getPointAt(t, P);
      vine.getTangentAt(t, Tn);
      const lf = mk(ivyLeaf, M.ivy[k % 3 === 0 ? 1 : 0], ivy, P.x, P.y, P.z);
      lf.rotation.set(-0.3 + ir() * 0.6, (k % 2 ? 0.6 : -0.6) + (ir() - 0.5) * 0.6, (k % 2 ? 1.2 : -1.2) + (ir() - 0.5) * 0.8);
      lf.scale.setScalar(0.65 + ir() * 0.5 - t * 0.2);
    }
  }
  bakeGroup(decor);
  detail.high.push(decor);

  // ---- Live fire (always on: logs, grate, andirons, embers, flames, sparks, light) ----
  const fire = new THREE.Group();
  fire.name = 'Fire';
  fire.position.copy(fp.position);
  root.add(fire);
  const grate = new THREE.Group();
  fire.add(grate);
  for (const gx of [-5.2, -3.1, -1.0, 1.0, 3.1, 5.2]) {
    const bar = new THREE.CatmullRomCurve3([
      new THREE.Vector3(gx, 3.4, -1.8),
      new THREE.Vector3(gx, 3.3, 1.2),
      new THREE.Vector3(gx, 3.8, 2.3),
      new THREE.Vector3(gx, 5.3, 2.7)
    ]);
    mk(new THREE.TubeGeometry(bar, 12, 0.16, 6, false), M.iron, grate);
  }
  for (const [gz, gy] of [[-1.6, 3.4], [0.4, 3.3], [2.6, 5.0]]) mk(new THREE.CylinderGeometry(0.17, 0.17, 11.2, 6).rotateZ(Math.PI / 2), M.iron, grate, 0, gy, gz);
  for (const lx of [-5.2, 5.2]) for (const lz of [-1.6, 1.8]) mk(new THREE.CylinderGeometry(0.16, 0.22, 1.0, 6), M.iron, grate, lx, 2.9, lz);
  // brass andirons
  const andironGeo = lathe([[0.01, 0], [0.9, 0], [0.95, 0.3], [0.4, 0.5], [0.3, 2.2], [0.55, 2.6], [0.3, 3.0], [0.28, 4.6], [0.7, 4.9], [0.78, 5.5], [0.55, 6.0], [0.3, 6.15], [0.01, 6.2]], 18);
  for (const ax of [-6.0, 6.0]) {
    mk(andironGeo, M.brass, grate, ax, 2.45, 2.7);
    mk(new THREE.SphereGeometry(0.62, 14, 10), M.brass, grate, ax, 2.45 + 6.55, 2.7);
    mk(new THREE.CylinderGeometry(0.16, 0.16, 5.0, 6).rotateX(Math.PI / 2), M.iron, grate, ax, 3.0, 0.4);
  }


  // Freestanding brass valet in the recess to the right of the fire.
  const tools = new THREE.Group();
  tools.position.set(10.68, hearth.maxY - F, 2.74);
  grate.add(tools);
  mk(bevelBox(3.1, 0.39, 2.34, 0.14), M.iron, tools, 0, 0.2);
  mk(lathe([[0.62, 0.38], [0.57, 0.72], [0.16, 1.2], [0.13, 9.4],
    [0.32, 9.62], [0.26, 9.97], [0.01, 10.2]], 12), M.brass, tools);
  mk(pbox(2.85, 0.17, 0.55), M.brass, tools, 0, 9.16, 0.23);
  for (let i = -1; i <= 1; i++) {
    mk(new THREE.TorusGeometry(0.29, 0.08, 5, 12), M.brass, tools, i, 9.04, 0.47);
    mk(new THREE.CylinderGeometry(0.13, 0.16, 1.6, 8), M.brass, tools, i, 8, 0.47);
    mk(new THREE.CylinderGeometry(0.075, 0.075, 6.1, 6), M.iron, tools, i, 4.18, 0.47);
  }
  mk(pbox(0.8, 1.36, 0.28), M.iron, tools, -1, 1.34, 0.56, 0.12);
  mk(new THREE.CylinderGeometry(0.2, 0.42, 1.45, 8), M.iron, tools, 1, 1.39, 0.47);
  // charred logs with glowing ember fissures
  const logGeo = new THREE.CylinderGeometry(1.0, 1.08, 9.6, 16, 6, true);
  {
    const p = logGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const a = Math.atan2(z, x);
      const k = 1 + (vnoise((a / TAU + 0.5) * 8, y * 0.6 + 10, 8, 64, 9) - 0.5) * 0.22;
      p.setXYZ(i, Math.max(-0.46, x * k), y, z * k);
    }
    logGeo.computeVertexNormals();
    logGeo.rotateZ(Math.PI / 2);
  }
  const endGeo = new THREE.CircleGeometry(1.04, 16);
  const cap = endGeo.attributes.position;
  for (let i = 0; i < cap.count; i++) cap.setY(i, Math.max(-0.46, cap.getY(i)));
  const logs = [
    [0, 4.45, 0.6, 0.08, 0],
    [0.3, 4.55, -1.4, -0.06, 0],
    [-0.4, 6.15, -0.4, 0.32, 0.1]
  ];
  for (const [lx, ly, lz, ry, rz] of logs) {
    const lg = new THREE.Group();
    lg.position.set(lx, ly, lz);
    lg.rotation.set(0, ry, rz);
    fire.add(lg);
    mk(logGeo, M.log, lg);
    mk(endGeo, M.logEnd, lg, 4.8, 0, 0, 0, Math.PI / 2, 0);
    mk(endGeo, M.logEnd, lg, -4.8, 0, 0, 0, -Math.PI / 2, 0);
  }
  mk(new THREE.PlaneGeometry(11.5, 4.6), M.emberBed, fire, 0, 2.6, 0.1, -Math.PI / 2, 0, 0);

  bakeGroup(fire);

  // layered flames (crossed quads)
  const planes = [new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0).rotateY(Math.PI / 2)];
  const flameQuad = mergeGeometries(planes);
  for (const plane of planes) plane.dispose();
  const flameDefs = [
    // x, z, width, height, material index, phase
    [-3.0, -1.4, 3.6, 7.0, 0], [0.4, -1.6, 4.2, 8.4, 1], [3.4, -1.2, 3.4, 6.6, 2],
    [-4.2, 0.2, 2.2, 4.4, 1], [-1.8, 0.6, 2.8, 5.6, 2], [0.6, 0.4, 3.0, 6.2, 0],
    [2.8, 0.8, 2.4, 5.0, 1], [4.4, 0.3, 1.8, 3.6, 2], [-0.6, 1.4, 2.0, 3.4, 0]
  ];
  const flames = [];
  flameDefs.forEach(([fx, fz, fw, fh, mi], i) => {
    const fl = mk(flameQuad, M.flames[mi], fire, fx, 4.6, fz, 0, (i * 0.7) % Math.PI, 0, { dynamic: true, order: 6 });
    fl.receiveShadow = false;
    fl.scale.set(fw, fh, fw);
    flames.push({ mesh: fl, w: fw, h: fh, x: fx, ph: i * 1.37 });
  });

  // rising ember sparks
  const SPARKS = 40;
  const sparkPos = new Float32Array(SPARKS * 3);
  const sparkSeed = new Float32Array(SPARKS * 3);
  const sr = mulberry32(911);
  for (let i = 0; i < SPARKS; i++) {
    sparkSeed[i * 3] = (sr() - 0.5) * 9;
    sparkSeed[i * 3 + 1] = (sr() - 0.5) * 3;
    sparkSeed[i * 3 + 2] = sr();
  }
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  sparkGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 12, 0), 14);
  const sparks = new THREE.Points(sparkGeo, M.sparks);
  sparks.userData.dynamic = true;
  sparks.renderOrder = 7;
  fire.add(sparks);

  // warm flickering fire light, placed in front of the opening so it washes the room
  const fireLight = new THREE.PointLight(0xff8539, 48, 44, 1.6);
  fireLight.position.set(0, 8.5, 8.5);
  fire.add(fireLight);

  animators.push((t) => {
    const flick = 0.5 + 0.3 * Math.sin(t * 7.3) + 0.2 * Math.sin(t * 13.1 + 1.3) + 0.15 * Math.sin(t * 23.7);
    fireLight.intensity = 42 + flick * 15;
    fireLight.position.x = Math.sin(t * 3.1) * 0.6;
    M.log.emissiveIntensity = 1.55 + flick * 0.85;
    M.logEnd.emissiveIntensity = 1.2 + flick * 0.6;
    const e = 1.32 + flick * 0.42;
    M.emberBed.color.setRGB(e, e * 0.92, e * 0.85);
    for (let i = 0; i < flames.length; i++) {
      const f = flames[i];
      const ph = t * 6.0 + f.ph;
      const sY = 0.72 + 0.2 * Math.sin(ph) + 0.12 * Math.sin(ph * 2.3 + 0.7) + 0.06 * Math.sin(ph * 5.1);
      const sX = 0.88 + 0.1 * Math.sin(ph * 1.7 + 2.0);
      f.mesh.scale.set(f.w * sX, f.h * sY, f.w * sX);
      f.mesh.rotation.z = Math.sin(ph * 0.9) * 0.1;
      f.mesh.position.x = f.x + Math.sin(ph * 1.3) * 0.18;
    }
    for (let i = 0; i < SPARKS; i++) {
      const u = (((t * 0.28 + sparkSeed[i * 3 + 2]) % 1) + 1) % 1;
      sparkPos[i * 3] = sparkSeed[i * 3] * (1 - u * 0.45) + Math.sin(t * 2.3 + i) * 0.5 * u;
      sparkPos[i * 3 + 1] = 4.5 + u * 15;
      sparkPos[i * 3 + 2] = sparkSeed[i * 3 + 1] - u * 1.6;
    }
    sparkGeo.attributes.position.needsUpdate = true;
    M.sparks.opacity = 0.85;
    for (let i = 0; i < candleFlames.length; i++) {
      const cf = candleFlames[i];
      const k = 0.9 + 0.12 * Math.sin(t * 11 + i * 1.7) + 0.06 * Math.sin(t * 27 + i);
      cf.scale.set(1, k, 1);
      cf.rotation.z = Math.sin(t * 5 + i) * 0.06;
    }
  });
}

// ---------------------------------------------------------------------------
// Walnut coffee table (aligned to coffee-table-top / shelf / leg colliders) + tabletop props
// ---------------------------------------------------------------------------

/** Hardcover book: cloth boards, rounded spine with raised bands, inset page block, gilt stamping. */
function buildHardcover(parent, W, H, D, coverMat, M, ribbon = false) {
  const g = new THREE.Group();
  parent.add(g);
  const board = 0.12;
  const spineX = -W / 2 + 0.32;
  for (const y of [board / 2, H - board / 2]) {
    mk(bevelBox(W - 0.27, board, D, 0.05, 0.4), coverMat, g, 0.135, y, 0, 0, 0, 0, { cast: true });
    mk(pbox(W - 0.55, 0.028, D - 0.28), M.gilt, g, 0.085, y === board / 2 ? board : H - board, 0);
  }
  mk(pbox(W - 0.57, H - board * 2, D - 0.36, 0.64), M.pages, g, 0.1, H / 2, 0);
  const spine = new THREE.CylinderGeometry(1, 1, 1, 12, 1, false, Math.PI, Math.PI).rotateX(Math.PI / 2);
  mk(spine, coverMat, g, spineX, H / 2, 0, 0, 0, 0, { scale: [0.26, H / 2, D], cast: true });
  for (const z of [-0.38, -0.2, 0.2, 0.38]) {
    mk(spine, coverMat, g, spineX, H / 2, z * D, 0, 0, 0, { scale: [0.31, H / 2, 0.23], cast: true });
    mk(spine, M.gilt, g, spineX, H / 2, z * D, 0, 0, 0, { scale: [0.32, H * 0.49, 0.07] });
  }
  if (!ribbon) return g;

  // Foil-stamped compass rose and twin rules set into the leather.
  const stamp = new THREE.Group();
  stamp.position.set(0.18, H, 0);
  g.add(stamp);
  for (const margin of [0.85, 1.16]) {
    const w = W - margin - 0.4;
    const h = D - margin;
    mk(frameRing(w, h, w - 0.1, h - 0.1, 0.02, 0).rotateX(-Math.PI / 2), M.gilt, stamp);
  }
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    mk(pbox(0.25, 0.022, 0.25), M.gilt, stamp, x * (W / 2 - 1.08), 0, z * (D / 2 - 0.88), 0, Math.PI / 4);
  }
  mk(new THREE.RingGeometry(1.14, 1.2, 40), M.gilt, stamp, 0, 0.012, 0, -Math.PI / 2);
  const star = new THREE.Shape();
  for (let i = 0; i < 16; i++) {
    const r = i % 2 ? 0.32 : i % 4 ? 0.88 : 1.64;
    const a = i * TAU / 16;
    if (i === 0) star.moveTo(r, 0);
    else star.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  mk(new THREE.ExtrudeGeometry(star, { depth: 0.018, bevelEnabled: false }), M.gilt, stamp, 0, 0, 0, -Math.PI / 2);
  const ribbonGeo = gridSurface(4, 12, (u, v, p) => {
    const t = smooth(clamp((v - 0.3) / 0.6, 0, 1));
    p.set(0.4 + 0.35 * u + v * 0.36, lerp(H / 2, 0.05, t) + 0.03 * Math.sin(u * Math.PI),
      D / 2 - 0.28 + v * 1.12 - (1 - Math.abs(u * 2 - 1)) * 0.16 * v ** 6);
  });
  mk(ribbonGeo, M.ribbon, g);
  return g;
}

/** Plump succulent petal (+Z = length, +Y = upper surface) with vertex-colour blush tips. */
function succulentPetalGeometry() {
  const geo = new THREE.SphereGeometry(1, 10, 7);
  const p = geo.attributes.position;
  const colors = new Float32Array(p.count * 3);
  const base = new THREE.Color('#8fb9a6');
  const mid = new THREE.Color('#6f9c8c');
  const tip = new THREE.Color('#c98282');
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const t = (z + 1) / 2;
    const nx = x * 0.42 * (1 - 0.55 * t * t);
    const ny = y * 0.18 * (1 - 0.45 * t) + 0.24 * t * t + 0.11 * x * x;
    const nz = t * 1.0;
    p.setXYZ(i, nx, ny, nz);
    c.copy(base).lerp(mid, t);
    if (t > 0.78) c.lerp(tip, (t - 0.78) / 0.22);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function buildCoffeeTable(root, M, T, detail) {
  const TT = TABLE_TOP_Y;
  const table = new THREE.Group();
  table.name = 'CoffeeTable';
  root.add(table);

  // Keep the apron inside the slab volume so the passage below stays clear.
  const slab = boxes['coffee-table-top'];
  const w = slab.maxX - slab.minX;
  const d = slab.maxZ - slab.minZ;
  const bottom = slab.minY;
  mk(bevelBox(w, 1.06, d, 0.29, 1 / 20, false, 2), M.walnutTable, table, 0, TT - 0.53);
  mk(bevelBox(w - 0.5, 0.18, d - 0.5, 0.08, 1 / 20), M.walnutDark, table, 0, TT - 1.1);
  mk(bevelBox(w - 1.2, 0.64, d - 1.2, 0.12, 1 / 20), M.walnut, table, 0, bottom + 0.32);
  const inlay = frameRing(w - 2.2, d - 2.2, w - 2.32, d - 2.32, 0.018, 0);
  mk(inlay, M.brass, table, 0, TT - 0.009, 0, -Math.PI / 2);
  for (let side = 0; side < 4; side++) {
    const apron = new THREE.Group();
    apron.rotation.y = side * Math.PI / 2;
    table.add(apron);
    const length = side % 2 ? d : w;
    const face = (side % 2 ? w : d) / 2 - 0.6;
    for (const s of [-1, 1]) {
      const width = length / 2 - 4;
      mk(frameRing(width, 0.4, width - 0.3, 0.22, 0.085, 0.022), M.walnutDark, apron,
        s * (width / 2 + 0.5), bottom + 0.32, face);
      for (const offset of [1.45, 2.08]) {
        mk(new THREE.CylinderGeometry(0.095, 0.095, 0.08, 8), M.brass, apron,
          s * (length / 2 - offset), bottom + 0.32, face, Math.PI / 2);
      }
    }
  }

  for (const leg of ROOM_CYLINDERS) {
    if (!leg.id.startsWith('table-leg-')) continue;
    const h = leg.maxY - leg.minY;
    const r = leg.radius;
    const profile = [[0.72, 1.12], [0.8, 4.4], [0.96, 5.5], [0.96, 6.5], [0.85, 6.8],
      [1.02, 10.9], [0.87, 11.3], [r, 11.6], [r, 12], [0.78, 12.3], [0.8, 12.7],
      [1.08, 13.1], [r, 13.5], [1.02, 14], [0.95, 14.2], [r, 14.45], [r, h]];
    mk(lathe(profile, 16), M.walnut, table, leg.x, leg.minY, leg.z);
    mk(lathe([[0.01, 0], [0.7, 0], [0.79, 0.23], [0.77, 1.17], [0.82, 1.25], [0.72, 1.32]], 16), M.brass, table, leg.x, leg.minY, leg.z);
    mk(new THREE.CylinderGeometry(r, r, 0.17, 16, 1, true), M.brass, table, leg.x, leg.maxY - 0.58, leg.z);
  }

  // Deep shadow gaps between inset slats, backed by a continuous lower board.
  const shelf = boxes['coffee-table-shelf'];
  const sw = shelf.maxX - shelf.minX;
  const sd = shelf.maxZ - shelf.minZ;
  const sh = shelf.maxY - shelf.minY;
  mk(bevelBox(sw, sh * 0.65, sd, 0.14, 1 / 16), M.walnutDark, table, 0, shelf.minY + sh * 0.325);
  const frame = frameRing(sw - 0.12, sd - 0.12, sw - 2.1, sd - 2.1, sh * 0.45, 0.06, 1 / 16);
  mk(frame, M.walnut, table, 0, shelf.maxY - sh * 0.225, 0, -Math.PI / 2);
  const pitch = (sd - 2.22) / 12;
  for (let i = 0; i < 12; i++) {
    mk(bevelBox(sw - 2.25, sh * 0.4, pitch - 0.12, 0.08, 1 / 16), M.walnut, table, 0, shelf.maxY - sh * 0.2, pitch * (i - 5.5));
  }
  bakeGroup(table);

  // ---- Lower shelf styling: art magazines + woven rattan tray -----------------
  const shelfProps = new THREE.Group();
  root.add(shelfProps);
  const SH = shelf.maxY;
  const mr = mulberry32(501);
  for (let i = 0; i < 5; i++) {
    const mag = new THREE.Group();
    mag.position.set(-10.5 + (mr() - 0.5) * 0.8, SH + 0.15 + i * 0.3, 2.0 + (mr() - 0.5) * 0.8);
    mag.rotation.y = (mr() - 0.5) * 0.5;
    shelfProps.add(mag);
    mk(pbox(7.4, 0.26, 9.6, 2), M.pages, mag);
    mk(new THREE.PlaneGeometry(7.42, 9.62).rotateX(-Math.PI / 2), M.magazines[i % M.magazines.length], mag, 0, 0.14, 0);
  }
  const tray = new THREE.Group();
  tray.position.set(9.5, SH, -1.0);
  tray.rotation.y = 0.12;
  shelfProps.add(tray);
  mk(softBox(13, 0.5, 8.6, 0.2, { seg: 2, cs: 2, uvScale: 0.5 }), M.rattan, tray, 0, 0.25, 0);
  for (const sz of [-1, 1]) mk(softBox(13, 2.2, 0.5, 0.22, { seg: 2, cs: 2, uvScale: 0.5 }), M.rattan, tray, 0, 1.2, sz * 4.1);
  for (const sx of [-1, 1]) {
    mk(softBox(0.5, 2.2, 8.6, 0.22, { seg: 2, cs: 2, uvScale: 0.5 }), M.rattan, tray, sx * 6.3, 1.2, 0);
    mk(new THREE.TorusGeometry(1.1, 0.18, 8, 16, Math.PI).rotateY(Math.PI / 2), M.brass, tray, sx * 6.6, 1.9, 0);
  }
  for (let i = 0; i < 4; i++) mk(new THREE.CylinderGeometry(1.5, 1.5, 0.22, 20), M.cork, tray, -3.0, 0.62 + i * 0.23, 0.4);
  mk(lathe([[0.01, 0], [1.3, 0], [1.45, 0.25], [1.45, 2.4], [1.35, 2.4], [1.35, 0.3], [0.01, 0.3]], 24), M.ceramicCream, tray, 2.6, 0.5, 0);
  mk(new THREE.CylinderGeometry(1.25, 1.25, 1.8, 20), M.wax, tray, 2.6, 1.5, 0);
  mk(new THREE.CylinderGeometry(0.04, 0.04, 0.4, 4), M.wick, tray, 2.6, 2.5, 0);
  bakeGroup(shelfProps);
  detail.high.push(shelfProps);

  // Keep solid props visible even on low detail. Only the shelf dressing is optional.
  const mug = anchoredGroup(root, 'table-mug');
  const radius = cylinders['table-mug'].radius;
  const height = cylinders['table-mug'].maxY - TT;
  mk(lathe([[0.01, 0], [radius - 0.1, 0], [radius, 0.08], [radius, 0.18],
    [radius - 0.05, 0.22], [radius - 0.12, 0.22], [radius - 0.15, 0.15], [0.01, 0.15]], 40), M.walnut, mug);
  mk(new THREE.CylinderGeometry(1.81, 1.81, 0.05, 40), M.cork, mug, 0, 0.17, 0);
  // The foot sits off-centre on the coaster to leave room for the handle.
  const cup = new THREE.Group();
  mug.add(cup);
  cup.position.x = -0.28;
  mk(lathe([[0.01, 0.195], [1.12, 0.195], [1.22, 0.24], [1.25, 0.4],
    [1.35, 0.47], [1.42, 0.65], [1.48, 1.2], [1.54, 3.5], [1.57, height - 0.12]], 40),
    M.mugGlaze, cup, 0, 0, 0, 0, 0, 0, { cast: true });
  mk(lathe([[1.57, height - 0.13], [1.6, height - 0.08], [1.57, height - 0.02],
    [1.52, height], [1.46, height - 0.025], [1.43, height - 0.09], [1.4, height - 0.6]], 40), M.ceramicCream, cup);
  mk(new THREE.CircleGeometry(1.423, 40), M.latte, cup, 0, height - 0.37, 0, -Math.PI / 2);
  const handle = new THREE.CatmullRomCurve3([[1.46, 3.53], [1.89, 3.54], [2.06, 3.16],
    [2.02, 2.34], [1.77, 1.63], [1.4, 1.4]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  mk(taperedTube(handle, 22, 8, 0, 0, 1, t => 0.145 + 0.11 * (2 * t - 1) ** 4), M.mugGlaze, cup, 0, 0, 0, 0, 0, 0, { cast: true });
  bakeGroup(mug);

  const books = anchoredGroup(root, 'table-books');
  const stack = boxes['table-books'];
  const bookH = stack.maxY - TT;
  buildHardcover(books, stack.maxX - stack.minX, 1.1, stack.maxZ - stack.minZ, M.coverGreen, M);
  const topBook = buildHardcover(books, 6.38, bookH - 1.118, 7.78, M.coverOxblood, M, true);
  topBook.position.set(0.14, 1.1, -0.25);
  topBook.rotation.y = -0.09;
  bakeGroup(books);

  const remote = anchoredGroup(root, 'table-remote');
  const handset = new THREE.Group();
  remote.add(handset);
  handset.rotation.y = 0.4;
  const [rubber, white, red, green, yellow, blue] = M.keys;
  const shell = softBox(2.52, 0.39, 6.94, 0.18, {
    seg: 8, cs: 2,
    warp: (v, n) => {
      v.x *= 1 - 0.11 * Math.exp(-((n.z - 0.23) ** 2) * 6);
      v.y += 0.024 * n.z * n.z;
    }
  });
  mk(shell, M.remoteBody, handset, 0, 0.195, 0, 0, 0, 0, { cast: true });
  mk(bevelBox(2.1, 0.055, 6.52, 0.027), M.remoteFace, handset, 0, 0.408, 0);
  mk(bevelBox(1.26, 0.2, 0.12, 0.05), M.irWindow, handset, 0, 0.23, -3.45);
  const key = new THREE.CylinderGeometry(0.19, 0.21, 0.1, 12);
  mk(key, red, handset, -0.71, 0.48, -2.82);
  mk(new THREE.TorusGeometry(0.1, 0.018, 4, 12, TAU - 0.9), white, handset, -0.71, 0.53, -2.82, -Math.PI / 2, 0, 2.02);
  mk(pbox(0.036, 0.02, 0.1), white, handset, -0.71, 0.54, -2.9);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2;
    const sector = lathe([[0.38, 0.42], [0.7, 0.42], [0.74, 0.49], [0.7, 0.53],
      [0.42, 0.53], [0.38, 0.49], [0.38, 0.42]], 8, 1.48);
    mk(sector, rubber, handset, 0, 0, -1.59, 0, a - 0.74);
    mk(new THREE.CircleGeometry(0.09, 3), white, handset, Math.sin(a) * 0.57, 0.535, -1.59 + Math.cos(a) * 0.57, -Math.PI / 2, 0, a - Math.PI / 2);
  }
  mk(new THREE.CylinderGeometry(0.305, 0.33, 0.12, 20), white, handset, 0, 0.49, -1.59);
  for (const s of [-1, 1]) {
    mk(bevelBox(0.46, 0.11, 1.26, 0.05), rubber, handset, s * 0.72, 0.48, -0.06);
    for (const z of [-0.43, 0.31]) mk(pbox(0.21, 0.012, 0.042), white, handset, s * 0.72, 0.538, z);
    mk(pbox(0.042, 0.012, 0.21), white, handset, s * 0.72, 0.538, -0.43);
  }
  for (let row = 0; row < 4; row++) {
    for (let col = -1; col <= 1; col++) mk(key, rubber, handset, col * 0.67, 0.48, 0.95 + row * 0.5);
  }
  [red, green, yellow, blue].forEach((m, i) => mk(key, m, handset, -0.72 + i * 0.48, 0.48, 2.98, 0, 0, 0, { scale: [1, 1, 0.57] }));
  bakeGroup(remote);
  // Match the world-space AABB after the diagonal placement and taper.
  const bounds = new THREE.Box3().setFromObject(remote, true);
  const rb = boxes['table-remote'];
  remote.scale.set((rb.maxX - rb.minX) / (bounds.max.x - bounds.min.x), 1, (rb.maxZ - rb.minZ) / (bounds.max.z - bounds.min.z));
  remote.position.x += (remote.position.x - (bounds.max.x + bounds.min.x) / 2) * remote.scale.x;
  remote.position.z += (remote.position.z - (bounds.max.z + bounds.min.z) / 2) * remote.scale.z;

  const succ = anchoredGroup(root, 'table-succulent');
  const potGeo = lathe([[0.01, 0], [1.15, 0], [1.25, 0.12], [1.42, 0.9], [1.6, 1.75], [1.82, 1.9], [1.85, 2.08], [1.78, 2.16], [1.58, 2.12], [1.5, 1.89]], 72);
  {
    const p = potGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      if (y > 0.15 && y < 1.8) {
        const a = Math.atan2(z, x);
        const k = 1 + 0.045 * Math.cos(a * 18) * Math.sin(((y - 0.15) / 1.65) * Math.PI);
        p.setXYZ(i, x * k, y, z * k);
      }
    }
    potGeo.computeVertexNormals();
  }
  mk(potGeo, M.terracottaGlaze, succ, 0, 0, 0, 0, 0, 0, { cast: true });
  mk(new THREE.CircleGeometry(1.52, 28).rotateX(-Math.PI / 2), M.soil, succ, 0, 1.92, 0);
  const pr = mulberry32(611);
  const pebbleGeo = new THREE.SphereGeometry(1, 8, 6);
  for (let i = 0; i < 16; i++) {
    const a = pr() * TAU;
    const rr = 0.9 + pr() * 0.5;
    const s = 0.12 + pr() * 0.1;
    mk(pebbleGeo, i % 3 === 0 ? M.pebbleDark : M.pebble, succ, Math.cos(a) * rr, 1.95, Math.sin(a) * rr, pr(), pr(), 0, { scale: [s * 1.3, s * 0.7, s] });
  }
  const petalGeo = succulentPetalGeometry();
  // Three overlapping whorls. Shorter inner petals stand nearly upright.
  const rosette = new THREE.Group();
  succ.add(rosette);
  rosette.position.y = 1.95;
  for (const [count, offset, spread, tilt, size] of [[12, 0, 0.47, 0.24, 1.18], [9, 0.21, 0.26, 0.61, 0.93], [6, 0.48, 0.09, 1.02, 0.78]]) {
    for (let i = 0; i < count; i++) {
      const a = i * TAU / count + offset;
      const petal = mk(petalGeo, M.succulent, rosette, Math.sin(a) * spread, 0.1, Math.cos(a) * spread);
      petal.rotation.set(-tilt - pr() * 0.09, a, 0, 'YXZ');
      petal.scale.setScalar(size * (0.92 + pr() * 0.08));
    }
  }
  succ.updateMatrixWorld(true);
  const tips = new THREE.Box3().setFromObject(rosette, true);
  const baseY = TT + rosette.position.y;
  rosette.scale.y = (cylinders['table-succulent'].maxY - baseY) / (tips.max.y - baseY);
  bakeGroup(succ);
}

// ---------------------------------------------------------------------------
// Upholstery helpers
// ---------------------------------------------------------------------------

/** Plump throw pillow: thick crowned centre, thin seamed edges, pinched waist & corner "ears". */
function pillowGeometry(w, h, t) {
  return softBox(w, h, t, t * 0.48, {
    seg: 7,
    cs: 2,
    uvScale: 0.35,
    warp: (v, n) => {
      const ax = 1 - n.x * n.x;
      const ay = 1 - n.y * n.y;
      v.z *= 0.2 + 0.8 * Math.pow(Math.max(0, ax * ay), 0.45);
      const crease = (Math.sin(16 * n.x + 2 * n.y) * n.y ** 4 + Math.sin(15 * n.y - n.x) * n.x ** 4);
      v.z *= 1 + 0.13 * crease;
      v.x *= 1 - 0.07 * ay * n.x * n.x;
      v.y *= 1 - 0.07 * ax * n.y * n.y;
    }
  });
}

/** Cushion with optional piping loops on its top & bottom edges (local to `parent`). */
function cushion(parent, w, h, d, r, mat, pipeMat, opts = {}) {
  const g = new THREE.Group();
  parent.add(g);
  mk(softBox(w, h, d, r, { seg: 4, cs: 2, uvScale: 0.3,
    warp: (v, n) => {
      if (n.y > 0) v.y -= 0.16 * n.y * Math.exp(-6 * (n.x * n.x + n.z * n.z));
    }, ...opts }), mat, g);
  if (pipeMat) {
    const inset = r * 0.3;
    const pr = Math.max(0.3, r * 0.75);
    for (const sy of [1, -1]) {
      const loop = roundedRectLoop(w - inset * 2 + (opts.puffX || 0) * 0.2, d - inset * 2 + (opts.puffZ || 0) * 0.2, pr, sy * (h / 2 - inset));
      mk(new THREE.TubeGeometry(loop, 56, 0.15, 4, true), pipeMat, g);
    }
  }
  return g;
}

/** A dense grid only on the visible face. Diagonal folds meet at recessed
 * buttons on alternating rows, with a rolled edge returning into the shell. */
function tuftedPanel(parent, w, h, depth, fabric, piping, buttons) {
  const surface = (u, v, p) => {
    const x = 6 * u - 3;
    const y = 4 * v - 2;
    const a = Math.sin((x + y) * Math.PI / 2);
    const b = Math.sin((x - y) * Math.PI / 2);
    const tuck = Math.exp(-5 * (a * a + b * b));
    const border = Math.max(Math.abs(2 * u - 1), Math.abs(2 * v - 1));
    const fullness = 1 - border ** 10;
    const z = depth * 0.16 - fullness * (depth * 0.66 + 0.44 * Math.abs(a * b) - 0.69 * tuck);
    p.set((u - 0.5) * w, (0.5 - v) * h, z);
  };
  mk(bevelBox(w + 0.3, depth * 0.64, h + 0.3, 0.65, 0.3), fabric, parent, 0, 0, depth * 0.35, Math.PI / 2);
  mk(gridSurface(24, 16, surface, [w * 0.3, h * 0.3]), fabric, parent);
  const point = new THREE.Vector3();
  const button = new THREE.SphereGeometry(0.33, 8, 5);
  for (let i = 1; i <= 3; i++) {
    for (let j = i % 2 ? 1 : 2; j < 6; j += 2) {
      surface(j / 6, i / 4, point);
      mk(button, buttons, parent, point.x, point.y, point.z - 0.12, 0, 0, 0, { scale: [1, 1, 0.5] });
    }
  }
  const welt = roundedRectLoopXY(w - 0.08, h - 0.08, 0.66, depth * 0.09);
  mk(new THREE.TubeGeometry(welt, 56, 0.14, 4, true), piping, parent);
}

/** Splay via shear so the brass sole sits flush with the floor. */
function taperedLeg(height, rTop, rBot, M, parent, x, z, splay = 0.07) {
  const lean = new THREE.Matrix4().makeShear(0, 0, -Math.sign(x) * splay, -Math.sign(z) * splay, 0, 0);
  const wood = lathe([[rBot, 0.65], [rTop * 0.92, height - 0.35], [rTop, height - 0.2], [rTop, height]], 12);
  const cap = lathe([[0.01, 0], [rBot * 0.9, 0], [rBot * 1.02, 0.12], [rBot, 0.75], [rBot * 0.85, 0.82]], 12);
  mk(wood.applyMatrix4(lean), M.walnut, parent, x, 0, z);
  mk(cap.applyMatrix4(lean), M.brass, parent, x, 0, z);
}

// ---------------------------------------------------------------------------
// Sofa (south) & Armchair (east-south)
// ---------------------------------------------------------------------------

function buildSofa(root, M, detail) {
  const sofa = anchoredGroup(root, 'sofa-seat');
  sofa.name = 'Sofa';
  const seatY = boxes['sofa-seat'].maxY - ROOM_FLOOR_Y;
  const backY = boxes['sofa-back'].maxY - ROOM_FLOOR_Y;
  const armY = boxes['sofa-arm-l'].maxY - ROOM_FLOOR_Y;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) taperedLeg(3.5, 0.72, 0.45, M, sofa, sx * 29.4, sz * 8.8);
  mk(bevelBox(63.2, 0.7, 21.4, 0.22, 0.1), M.walnut, sofa, 0, 3.48, 0);
  mk(softBox(64, 5.4, 21.4, 0.9, { seg: 2, cs: 2, uvScale: 0.3 }), M.sofa, sofa, 0, 6.3, 0.3);
  mk(softBox(64, backY - 9, 3.0, 1.4, { seg: 2, cs: 2, uvScale: 0.3 }), M.sofa, sofa, 0, (backY + 9) / 2, 10);
  for (const cx of [-17.45, 0, 17.45]) {
    const c = cushion(sofa, 17.24, 5.6, 15.8, 1.55, M.sofa, M.sofaPiping, {
      puffY: 0.54, puffX: 0.09, puffZ: 0.18,
      ...(cx < 0 && {
        warp(v, n) {
          // The cushion compresses beneath the weight of the knit throw.
          if (n.y > 0) v.y -= 0.46 * n.y;
          if (n.z < 0) v.z -= 0.35 * n.z;
        }
      })
    });
    const seatGeo = c.children[0].geometry;
    seatGeo.computeBoundingBox();
    const crown = seatGeo.boundingBox.max.y;
    c.position.set(cx, seatY - crown - (cx < 0 ? 0.32 : 0), -2.92);
    const bc = new THREE.Group();
    bc.position.set(cx, 22.38, 7.75);
    sofa.add(bc);
    tuftedPanel(bc, 17.1, 15, 3.66, M.sofa, M.sofaPiping, M.sofaButton);
  }
  for (const id of ['sofa-arm-l', 'sofa-arm-r']) {
    const box = boxes[id];
    const ax = (box.minX + box.maxX) / 2 - sofa.position.x;
    const arm = softBox(5.8, 12.6, 21.1, 2.1, { seg: 3, cs: 2, puffX: 0.1, puffY: 0.2, uvScale: 0.3 });
    mk(arm, M.sofa, sofa, ax, 15.3, 0.45);
    mk(softBox(5.4, 1.3, 20.6, 0.6, { seg: 3, cs: 2, puffY: 0.2, uvScale: 0.3 }), M.sofa, sofa, ax, armY - 0.85, 0.2);
    mk(bevelBox(6, 12.4, 1.3, 0.55, 0.3), M.sofa, sofa, ax, 15.3, -10.18);
    mk(new THREE.TubeGeometry(roundedRectLoopXY(5.24, 11.5, 1.3, -10.86), 48, 0.14, 4, true), M.sofaPiping, sofa, ax, 15.3, 0);
  }

  // Throw pillows: terracotta weave, cream boucle, slate herringbone, mustard knit
  const pillowGeo = pillowGeometry(8.2, 8.2, 3.6);
  const specs = [
    [-21.2, 18.85, 2.55, 0.32, 0.14, M.pillowTerracotta],
    [-13.6, 18.6, 2.4, 0.12, -0.08, M.pillowBoucle],
    [13.6, 18.6, 2.4, -0.14, 0.1, M.pillowSlate],
    [21.2, 18.85, 2.55, -0.34, -0.15, M.pillowMustard]
  ];
  for (const [x, y, z, ry, rz, mat] of specs) mk(pillowGeo, mat, sofa, x, y, z, 0.26, ry, rz);

  // A knitted throw lies over the seat and hangs down the front. The
  // fringe samples that same hem so the tassels follow the folds exactly.
  const path = new THREE.CatmullRomCurve3([
    [4.4, 14.54], [0.6, 14.56], [-6.8, 14.54], [-9.96, 14.21],
    [-10.8, 13.4], [-10.82, 9.4], [-10.8, 6.1]
  ].map(([z, y]) => new THREE.Vector3(0, y, z)));
  const fold = (u, v, p) => {
    path.getPointAt(v, p);
    const wave = Math.sin(u * TAU * 4.3 + v * 2.4);
    p.x = -16.5 + 10.5 * (u - 0.5) + 0.48 * Math.sin(v * Math.PI);
    p.y += wave * 0.105;
    p.z -= v ** 3 * (wave * 0.08 + 0.02);
  };
  mk(gridSurface(24, 20, fold, [3, 6]), M.throwKnit, sofa);
  const hem = new THREE.Vector3();
  const tasselGeo = new THREE.CylinderGeometry(0.12, 0.07, 1.5, 5);
  for (let i = 0; i < 16; i++) {
    fold(i / 15, 1, hem);
    mk(tasselGeo, M.throwKnit, sofa, hem.x, hem.y - 0.7, hem.z, 0, 0, Math.sin(i) * 0.09);
  }

  bakeGroup(sofa);
  for (const mesh of sofa.children) {
    if (mesh.material === M.throwKnit || specs.some(spec => spec[5] === mesh.material)) detail.medium.push(mesh);
  }
}

function buildArmchair(root, M, detail) {
  const chair = anchoredGroup(root, 'armchair');
  chair.name = 'Armchair';
  chair.rotation.y = Math.PI / 2; // local -Z faces the coffee table
  const box = boxes.armchair;

  for (const sx of [-1, 1]) for (const sz of [-1, 1]) taperedLeg(3.2, 0.55, 0.36, M, chair, sx * 8.6, sz * 8.2, 0.08);
  mk(softBox(22, 5.0, 23, 1.0, { seg: 3, cs: 2, uvScale: 0.3 }), M.chair, chair, 0, 3.2 + 2.5, 0);
  const seat = cushion(chair, 14.2, 4.4, 15.0, 1.5, M.chair, M.chairPiping, { puffY: 0.45, puffX: 0.2, puffZ: 0.25 });
  seat.position.set(0, 10.3, -1.8);
  // outer back shell
  mk(softBox(21.6, box.maxY - box.minY - 8.2, 3.0, 1.2, { seg: 3, cs: 2, uvScale: 0.3 }), M.chair, chair, 0, 17.35, 10);
  // tufted inner back
  const back = new THREE.Group();
  back.position.set(0, 17.4, 6.9);
  back.rotation.x = 0.1;
  chair.add(back);
  tuftedPanel(back, 14.6, 16.6, 4.3, M.chair, M.chairPiping, M.chairButton);
  // wingback cheeks
  for (const sx of [-1, 1]) {
    const wing = mk(softBox(2.6, 10.5, 9.0, 1.1, { seg: 3, cs: 3, puffX: 0.2, uvScale: 0.3 }), M.chair, chair, sx * 8.65, 21.15, 4.4);
    wing.rotation.y = sx * 0.22;
  }
  // padded arms with curved walnut arm accents
  for (const sx of [-1, 1]) {
    mk(softBox(3.4, 9.0, 17.6, 1.3, { seg: 3, cs: 3, puffX: 0.2, puffY: 0.3, uvScale: 0.3 }), M.chair, chair, sx * 8.8, 8.2 + 4.5, -0.8);
    const arm = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 17.55, 7.0),
      new THREE.Vector3(0, 17.75, -2.0),
      new THREE.Vector3(0, 17.6, -8.6),
      new THREE.Vector3(0, 16.6, -10.0),
      new THREE.Vector3(0, 14.6, -10.15)
    ]);
    mk(taperedTube(arm, 20, 8, 0.5, 0.5, 0.3), M.walnut, chair, sx * 8.8, 0, 0, 0, 0, 0, { scale: [2.2, 1, 1] });
  }
  // lumbar pillow
  mk(pillowGeometry(10.5, 5.2, 2.8), M.pillowTerracotta, chair, 0, 14.6, 3.6, 0.16, 0, 0);

  bakeGroup(chair);
  detail.medium.push(chair.children.find(mesh => mesh.material === M.pillowTerracotta));
}

// ---------------------------------------------------------------------------
// Bookshelves (north wall, flanking the fireplace)
// ---------------------------------------------------------------------------

function buildBookshelves(root, M, detail) {
  const rand = mulberry32(101);
  const bayBottoms = [4.4, 15.0, 25.6, 36.2, 46.8];
  const bayH = 10.0;
  const spineBand = new THREE.BoxGeometry(1, 1, 1);

  for (const id of ['bookshelf-west', 'bookshelf-east']) {
    const sh = anchoredGroup(root, id);
    const bx = sh.position.x;
    sh.position.z = boxes[id].minZ + 4;
    // carcass (collider: x Â±14.5, z -4..4.2, top 62.5)
    mk(bevelBox(28.4, 3.6, 7.6, 0.2, 1 / 8), M.walnutDark, sh, 0, 1.8, -0.2);
    mk(bevelBox(29, 0.9, 8.0, 0.25, 1 / 8), M.walnut, sh, 0, 4.0, 0.0);
    for (const sx of [-1, 1]) {
      mk(bevelBox(1.6, 54, 8.0, 0.15, 1 / 8, true), M.walnut, sh, sx * 13.7, 31.4, 0);
      mk(bevelBox(1.8, 54, 0.6, 0.2, 1 / 8, true), M.walnut, sh, sx * 13.6, 31.4, 3.9);
    }
    mk(pbox(26, 54, 0.6, 1 / 8, true), M.walnutDark, sh, 0, 31.4, -3.7);
    for (const b of bayBottoms) {
      mk(frameRing(24.2, bayH - 1.4, 22.4, bayH - 3.2, 0.35, 0.1, 1 / 8), M.walnut, sh, 0, b + bayH / 2 + 0.2, -3.3);
      if (b > 5) {
        mk(bevelBox(26.4, 1.2, 7.6, 0.15, 1 / 8), M.walnut, sh, 0, b - 0.6, 0.1);
        mk(bevelBox(26.4, 1.5, 0.5, 0.2, 1 / 8), M.walnut, sh, 0, b - 0.6, 3.75);
      }
    }
    // Crown, returned cove and a row of small projecting dentils.
    mk(bevelBox(28.4, 2, 7.1, 0.2, 1 / 8), M.walnut, sh, 0, 59.35, -0.45);
    const cove = [[0, 0], [0, -1.45], ...arcPts(1.45, -1.45, 1.45, Math.PI, Math.PI / 2, 5).slice(1, -1), [1.45, 0]];
    mk(moldingRun(cove, 28.7, 1 / 8), M.walnut, sh, 0, 61.65, 2.66, 0, -Math.PI / 2);
    for (const sx of [-1, 1]) {
      mk(moldingRun(cove, 8, 1 / 8), M.walnut, sh, sx * 13, 61.65, 0, 0, sx > 0 ? 0 : Math.PI);
      for (const side of [-1, 1]) mk(pbox(0.14, 51.8, 0.08), M.walnutDark, sh, sx * 13.6 + side * 0.35, 31.4, 4.16);
    }
    for (let k = -10; k <= 10; k++) mk(pbox(0.76, 0.88, 0.7), M.walnutDark, sh, k * 1.31, 59.5, 3.38);
    mk(bevelBox(29, 0.9, 8.2, 0.25, 1 / 8), M.walnut, sh, 0, 62.05, 0.1);

    // ---- contents per bay ----
    bayBottoms.forEach((b, bi) => {
      let x = -12.4;
      const end = 12.4;
      // pick 1-2 decor slots per bay
      const decorAt = new Set();
      const slotA = Math.floor(rand() * 3);
      decorAt.add(slotA);
      if (rand() > 0.5) decorAt.add(3);
      let slot = 0;
      while (x < end - 1.0) {
        const segEnd = Math.min(end, x + 6 + rand() * 4);
        if (decorAt.has(slot) && end - x > 4.5) {
          const kind = bi === 2 && slot === slotA ? 0 : (bi + slot + (bx > 0 ? 2 : 0)) % 5;
          const w = addShelfDecor(sh, M, end - x < 6.6 ? 2 : kind, x, b, rand);
          x += w + 0.4;
        } else if (rand() < 0.22 && end - x > 7) {
          // horizontal stack
          const n = 2 + Math.floor(rand() * 3);
          let y = b;
          const sw = 5.5 + rand() * 1.0;
          for (let k = 0; k < n; k++) {
            const t = 0.7 + rand() * 0.5;
            const m = M.bookCloth[Math.floor(rand() * M.bookCloth.length)];
            const bk = mk(bevelBox(sw - k * 0.35, t, 4.8 + rand() * 0.6, 0.06, 0.4), m, sh, x + sw / 2 + (rand() - 0.5) * 0.3, y + t / 2, 0.6);
            bk.rotation.y = (rand() - 0.5) * 0.12;
            mk(pbox(0.12, t - 0.16, 4.4, 2), M.pages, sh, x + sw - k * 0.175 - 0.02, y + t / 2, 0.6);
            y += t;
          }
          if (rand() > 0.4) mk(new THREE.SphereGeometry(0.8, 16, 12), M.brass, sh, x + sw / 2, y + 0.8, 0.6);
          x += sw + 0.5;
        } else {
          // run of upright books, occasionally a leaning one
          while (x < segEnd) {
            const bw = 0.8 + rand() * 1.0;
            const bh = Math.min(bayH - 0.8, 6.4 + rand() * 3.0);
            const bd = 4.6 + rand() * 1.6;
            if (x + bw > end) break;
            const m = M.bookCloth[Math.floor(rand() * M.bookCloth.length)];
            const lean = rand() < 0.14 && x + bw + 1.6 < end ? 0.16 : 0;
            const book = new THREE.Group();
            book.position.set(x + bw / 2, b + Math.sin(lean) * bw / 2, 3.2 - bd / 2 - rand() * 0.35);
            book.rotation.z = -lean;
            sh.add(book);
            mk(pbox(bw, bh, bd - 0.15, 0.4, true), m, book, 0, bh / 2, -0.075);
            const spine = new THREE.CylinderGeometry(bw / 2, bw / 2, bh, 5, 1, true, -Math.PI / 2, Math.PI);
            mk(spine, m, book, 0, bh / 2, bd / 2 - 0.16, 0, 0, 0, { scale: [1, 1, 0.32 / bw] });
            mk(pbox(bw - 0.18, 0.05, bd - 0.25, 2), M.pages, book, 0, bh + 0.005, -0.05);
            const style = rand();
            if (style < 0.45) {
              for (const fy of [0.12, 0.86]) mk(spineBand, M.gilt, book, 0, bh * fy, bd / 2 + 0.01, 0, 0, 0, { scale: [bw + 0.02, 0.12, 0.04] });
            }
            if (style > 0.3 && style < 0.75) mk(spineBand, M.bookLabel, book, 0, bh * 0.62, bd / 2 + 0.015, 0, 0, 0, { scale: [bw * 0.72, bh * 0.16, 0.03] });
            if (style > 0.8) for (const fy of [0.3, 0.45, 0.6, 0.75]) mk(spineBand, m, book, 0, bh * fy, bd / 2 + 0.02, 0, 0, 0, { scale: [bw + 0.04, 0.14, 0.08] });
            x += bw + 0.06 + Math.sin(lean) * bh;
          }
          x += 0.3;
        }
        slot++;
      }
    });

    bakeGroup(sh);
    for (const part of sh.children) {
      if (part.material !== M.walnut && part.material !== M.walnutDark) detail.medium.push(part);
    }
  }
}

/** Shelf decor items; returns occupied width. */
function addShelfDecor(parent, M, kind, x, y, rand) {
  if (kind === 0) {
    // mini brass globe
    const cx = x + 2.2;
    mk(lathe([[0.01, 0], [1.5, 0], [1.4, 0.4], [0.35, 0.7], [0.25, 2.2], [0.01, 2.3]], 20), M.brass, parent, cx, y, 0.4);
    const axis = new THREE.Group();
    axis.position.set(cx, y + 4.1, 0.4);
    axis.rotation.z = -0.41;
    parent.add(axis);
    mk(new THREE.SphereGeometry(1.75, 20, 12), M.globe, axis);
    mk(new THREE.TorusGeometry(2, 0.095, 5, 24, Math.PI), M.brass, axis, 0, 0, 0, 0, 0, Math.PI / 2);
    mk(new THREE.CylinderGeometry(0.075, 0.075, 4.3, 6), M.brass, axis);
    mk(new THREE.TorusGeometry(1.78, 0.042, 4, 26), M.brass, axis, 0, 0, 0, Math.PI / 2);
    return 4.4;
  }
  if (kind === 1) {
    // pair of ceramic vases
    mk(lathe([[0.01, 0], [0.9, 0], [1.4, 1.4], [1.45, 2.6], [0.9, 4.2], [0.55, 5.0], [0.7, 5.6], [0.5, 5.5], [0.45, 4.8]], 24), M.vaseBlue, parent, x + 1.6, y, 0.3);
    mk(lathe([[0.01, 0], [0.8, 0], [1.2, 0.5], [1.25, 1.6], [1.0, 2.6], [1.1, 3.0], [0.9, 2.9]], 24), M.vaseRust, parent, x + 4.0, y, 0.9);
    return 5.4;
  }
  if (kind === 2) {
    // small framed photograph on a stand, leaning back
    const fr = new THREE.Group();
    fr.position.set(x + 2.2, y + 2.6, 1.2);
    fr.rotation.x = -0.16;
    parent.add(fr);
    mk(frameRing(4.2, 5.2, 3.2, 4.2, 0.4, 0.08), M.brass, fr);
    mk(new THREE.PlaneGeometry(3.3, 4.3), M.photo, fr, 0, 0, -0.02);
    mk(pbox(4.0, 5.0, 0.15), M.walnutDark, fr, 0, 0, -0.2);
    return 4.4;
  }
  if (kind === 3) {
    // marble & brass bookends holding a few books
    for (const s of [0, 1]) {
      const ex = x + 0.5 + s * 5.4;
      mk(bevelBox(0.9, 4.2, 3.2, 0.15), M.marble, parent, ex, y + 2.1, 0.8);
      mk(bevelBox(1.2, 0.3, 3.4, 0.08), M.brass, parent, ex, y + 0.15, 0.8);
    }
    for (let k = 0; k < 4; k++) {
      const m = M.bookCloth[(k * 3 + 1) % M.bookCloth.length];
      const bh = 5.6 + rand() * 1.5;
      mk(bevelBox(1.0, bh, 4.8, 0.06, 0.4, true), m, parent, x + 1.5 + k * 1.08, y + bh / 2, 0.6);
    }
    return 6.4;
  }
  // Interlocking brass orbits on a honed travertine plinth.
  mk(bevelBox(3.9, 0.64, 3.1, 0.12), M.marble, parent, x + 2.2, y + 0.32, 0.55);
  for (let k = 0; k < 3; k++) {
    mk(new THREE.TorusGeometry(1.73 - k * 0.24, 0.13, 5, 20), M.brass, parent, x + 2.2, y + 2.32, 0.55, 0.1, k * 1.08, 0.24);
  }
  return 4.4;
}

// ---------------------------------------------------------------------------
// West wall: mid-century media console, slim TV, framed gallery art
// ---------------------------------------------------------------------------

function buildMediaWall(root, M, detail) {
  const tv = new THREE.Group();
  tv.name = 'MediaWall';
  tv.position.set(-ROOM_HALF_X + 6.5, ROOM_FLOOR_Y, -2);
  root.add(tv);
  // collider (local): x -6.5..5.7, z Â±26, top 16

  for (const lx of [-3.8, 3.8]) for (const lz of [-23.5, 23.5]) taperedLeg(3.5, 0.55, 0.36, M, tv, lx, lz, 0.07);
  const top = boxes['media-console'].maxY - ROOM_FLOOR_Y;
  mk(bevelBox(10.25, 11.2, 51.4, 0.3, 1 / 10), M.walnut, tv, -1.15, 9, 0);
  mk(bevelBox(12.2, 1.4, 52, 0.35, 1 / 10, false, 2), M.walnut, tv, -0.4, top - 0.7, 0);
  mk(bevelBox(11.6, 0.8, 51.8, 0.2, 1 / 10), M.walnutDark, tv, -0.4, 3.6, 0);
  // Recess the slat panels far enough to keep the handles inside the cabinet footprint.
  const slat = new THREE.CylinderGeometry(0.29, 0.29, 9.8, 5, 1, true, -Math.PI / 2, Math.PI);
  for (const s of [-1, 1]) {
    const center = s * 16.9;
    mk(bevelBox(0.55, 10.2, 16.5, 0.12, 1 / 10), M.walnutDark, tv, 4.2, 9.2, center);
    for (let k = -12; k <= 12; k++) mk(slat, M.walnut, tv, 4.46, 9.2, center + k * 0.644, 0, Math.PI / 2);
    mk(new THREE.CylinderGeometry(0.17, 0.17, 3.6, 12), M.brass, tv, 5.53, 10, s * 9.7);
    for (const py of [8.6, 11.4]) mk(new THREE.CylinderGeometry(0.09, 0.09, 1, 8), M.brass, tv, 5.06, py, s * 9.7, 0, 0, Math.PI / 2);
  }
  // Open centre bay, receiver with twin knobs, and a row of LP sleeves.
  mk(pbox(0.3, 10.7, 17), M.tvBody, tv, 4, 9.25, 0);
  mk(bevelBox(1.3, 0.52, 17, 0.12), M.walnut, tv, 4.55, 9.62, 0);
  mk(bevelBox(1.12, 3.46, 15, 0.15), M.tvBezel, tv, 4.63, 11.69, 0);
  for (const z of [-5.7, 5.7]) mk(new THREE.CylinderGeometry(0.9, 0.9, 0.41, 16), M.brass, tv, 5.39, 11.69, z, 0, 0, Math.PI / 2);
  mk(pbox(0.08, 1.44, 7.2), M.tvBody, tv, 5.2, 11.69, 0);
  for (let i = -4; i <= 4; i++) mk(pbox(0.08, 0.29 + 0.15 * Math.sin(i * 2), 0.31), M.tvLed, tv, 5.26, 11.69, i * 0.61);
  for (let i = -12; i <= 12; i++) {
    mk(pbox(0.9, 4.8, 0.52), M.bookCloth[(i + 12) % M.bookCloth.length], tv, 4.64 + 0.14 * Math.sin(i), 6.42, i * 0.617);
  }

  // slim-bezel TV on a low-profile wall bracket, stood off the wall so it clears the molding:
  //   wall face  = local -6.5 (world -85.00)
  //   chair rail front (CHAIR_RAIL_PROFILE max depth 1.65) = world -83.35; wainscot frames = -84.0
  //   TV back    = TVX - 0.6 = local -4.6 (world -83.10)  >  -83.35  -> 0.25 clear of the rail.
  const TVX = -4.0;
  mk(bevelBox(2.0, 10.0, 14.0, 0.12), M.tvBody, tv, -5.5, 36.5, 0); // bracket (wall -> TV back)
  mk(bevelBox(1.2, 26.6, 46.6, 0.35), M.tvBody, tv, TVX, 36.5, 0);
  mk(new THREE.PlaneGeometry(45.8, 25.8), M.tvScreen, tv, TVX + 0.61, 36.5, 0, 0, Math.PI / 2, 0);
  // crisp thin brushed-gunmetal bezel lip around the glass
  mk(frameRing(46.9, 26.9, 45.9, 25.9, 0.34, 0.07, 0.5), M.tvBezel, tv, TVX + 0.6, 36.5, 0, 0, Math.PI / 2, 0);
  mk(bevelBox(0.3, 0.5, 4.0, 0.1), M.tvBezel, tv, TVX + 0.7, 23.0, 0);
  mk(new THREE.SphereGeometry(0.07, 8, 6), M.tvLed, tv, TVX + 0.62, 23.45, 18.5);
  bakeGroup(tv);
  detail.medium.push(...tv.children.filter(mesh => mesh.material === M.tvLed || mesh.material === M.bookCloth[0].material));

  // console-top styling + gallery art (high detail)
  const props = new THREE.Group();
  props.position.copy(tv.position);
  props.position.y += 0.2;
  root.add(props);
  // soundbar
  mk(softBox(2.6, 1.8, 26.8, 0.7, { seg: 2, cs: 2, uvScale: 0.5 }), M.speakerFabric, props, 1.6, 16.7, 0);
  for (const sz of [-1, 1]) mk(bevelBox(2.65, 1.85, 0.4, 0.2), M.tvBody, props, 1.6, 16.73, sz * 13.4);
  for (let i = -2; i <= 2; i++) mk(pbox(0.05, 0.12, 0.18), M.tvLed, props, 2.91, 16.7, i * 0.32);
  // turntable
  const tt = new THREE.Group();
  tt.position.set(-0.6, 15.8, -18.6);
  props.add(tt);
  mk(bevelBox(9.2, 1.6, 8.6, 0.25, 1 / 6), M.walnut, tt, 0, 0.8, 0);
  mk(new THREE.CylinderGeometry(3.4, 3.4, 0.4, 48), M.platter, tt, -0.5, 1.8, 0);
  mk(new THREE.CylinderGeometry(3.3, 3.3, 0.08, 48), M.vinyl, tt, -0.5, 2.04, 0);
  for (const r of [1.4, 2.3, 2.75, 3.15]) mk(new THREE.RingGeometry(r, r + 0.022, 40), M.tvBezel, tt, -0.5, 2.09, 0, -Math.PI / 2);
  mk(new THREE.CylinderGeometry(1.1, 1.1, 0.09, 32), M.vinylLabel, tt, -0.5, 2.05, 0);
  mk(new THREE.CylinderGeometry(0.08, 0.08, 0.5, 6), M.chrome, tt, -0.5, 2.25, 0);
  mk(new THREE.CylinderGeometry(0.45, 0.55, 0.7, 16), M.chrome, tt, 3.4, 1.95, 2.9);
  const arm = new THREE.CatmullRomCurve3([new THREE.Vector3(3.4, 2.4, 2.9), new THREE.Vector3(3.0, 2.45, 0.2), new THREE.Vector3(1.8, 2.35, -1.9)]);
  mk(new THREE.TubeGeometry(arm, 16, 0.09, 6, false), M.chrome, tt);
  mk(new THREE.CylinderGeometry(0.35, 0.35, 0.8, 12).rotateX(Math.PI / 2), M.tvBody, tt, 3.45, 2.4, 3.6);
  mk(bevelBox(0.5, 0.25, 0.9, 0.08), M.tvBody, tt, 1.7, 2.3, -2.2);
  // books + vase + brass sphere sculpture on the right
  mk(bevelBox(6.4, 0.9, 8.2, 0.06, 0.4), M.bookCloth[1], props, -1.0, 16.25, 18.5, 0, 0.1, 0);
  mk(bevelBox(5.6, 0.8, 7.4, 0.06, 0.4), M.bookCloth[4], props, -1.0, 17.1, 18.4, 0, -0.08, 0);
  mk(lathe([[0.01, 0], [0.9, 0], [1.3, 1.2], [1.2, 3.0], [0.6, 4.6], [0.5, 5.6], [0.7, 6.0], [0.45, 5.9], [0.4, 5.2]], 24), M.vaseBlue, props, -1.0, 17.5, 17.2);
  for (let i = 0; i < 3; i++) {
    const c = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3((i - 1) * 0.8, 3, 0.3), new THREE.Vector3((i - 1) * 1.8, 5.5, (i - 1) * 0.6)]);
    mk(taperedTube(c, 10, 4, 0.07, 0.03), M.vine, props, -1.0, 23.0, 17.2);
    mk(new THREE.SphereGeometry(0.5, 8, 6), M.pampas, props, -1.0 + (i - 1) * 1.8, 23.0 + 5.9, 17.2 + (i - 1) * 0.6, 0, 0, 0, { scale: [0.6, 1.8, 0.6] });
  }
  mk(new THREE.CylinderGeometry(0.6, 0.9, 1.2, 16), M.marble, props, 1.2, 16.4, 22.0);
  mk(new THREE.SphereGeometry(1.25, 20, 14), M.brass, props, 1.2, 18.2, 22.0);

  // framed gallery art with cream mats
  const arts = [
    [-42, M.artSea],
    [42, M.artFloral]
  ];
  for (const [az, artMat] of arts) {
    const fr = new THREE.Group();
    fr.position.set(-5.8, 37, az);
    fr.rotation.y = Math.PI / 2;
    props.add(fr);
    mk(frameRing(16.2, 21.2, 14.2, 19.2, 1.4, 0.32), M.walnutDark, fr, 0, 0, 0.6);
    mk(frameRing(14.4, 19.4, 13.9, 18.9, 0.6, 0.12), M.gilt, fr, 0, 0, 0.95);
    mk(new THREE.PlaneGeometry(14.3, 19.3), M.mat, fr, 0, 0, 0.4);
    mk(frameRing(10.4, 14.4, 9.6, 13.6, 0.16, 0.05), M.matCore, fr, 0, 0, 0.52);
    mk(new THREE.PlaneGeometry(9.8, 13.8), artMat, fr, 0, 0, 0.47);
  }
  bakeGroup(props);
  detail.high.push(props);
}

// ---------------------------------------------------------------------------
// Floor lamp, fiddle-leaf tree & chandelier
// ---------------------------------------------------------------------------

function buildFloorLamp(root, M, detail) {
  const base = anchoredGroup(root, 'floor-lamp');
  const data = cylinders['floor-lamp'];
  const h = data.maxY - data.minY;
  mk(lathe([[0.01, 0], [4.5, 0], [data.radius, 0.22], [4.48, 0.46], [4.26, 0.54],
    [4.24, h - 0.14], [4.1, h], [0.01, h]], 36), M.brass, base);
  bakeGroup(base);
  const lamp = new THREE.Group();
  lamp.name = 'FloorLamp';
  lamp.position.copy(base.position);
  root.add(lamp);
  mk(lathe([[1.4, h], [1.1, 1.46], [0.62, 1.95], [0.5, 2.3], [0.42, 14],
    [0.64, 14.3], [0.64, 14.8], [0.42, 15.1], [0.38, 29.6], [0.6, 29.9],
    [0.6, 30.4], [0.36, 30.7], [0.34, 33.5], [0.01, 33.7]], 16), M.brass, lamp);
  const arm = new THREE.CatmullRomCurve3([[0, 33.1], [-0.38, 34.5], [-3.8, 36.3], [-4.5, 37.6], [-4.5, 39.62]]
    .map(([x, y]) => new THREE.Vector3(x, y, 0)));
  mk(taperedTube(arm, 16, 8, 0.36, 0.27), M.brass, lamp);
  mk(new THREE.CylinderGeometry(0.8, 0.8, 0.86, 14), M.brass, lamp, 0, 33.4, 0, Math.PI / 2);
  const head = new THREE.Group();
  lamp.add(head);
  head.position.x = -4.5;
  const lampLight = new THREE.PointLight(0xffbd74, 112, 58, 1.65);
  lampLight.position.set(0, 42.3, 0);
  head.add(lampLight);
  // harp + saddle + finial
  const harp = new THREE.CatmullRomCurve3(
    [[-1.7, 39.6], [-2.35, 42.2], [-1.7, 45.2], [0, 46.3], [1.7, 45.2], [2.35, 42.2], [1.7, 39.6]].map(([x, y]) => new THREE.Vector3(x, y, 0))
  );
  mk(new THREE.TubeGeometry(harp, 24, 0.11, 5, false), M.brass, head);
  mk(new THREE.CylinderGeometry(0.12, 0.12, 3.5, 6).rotateZ(Math.PI / 2), M.brass, head, 0, 39.65, 0);
  mk(lathe([[0.01, 0], [0.45, 0.1], [0.3, 0.6], [0.55, 1.0], [0.2, 1.5], [0.01, 1.6]], 14), M.brass, head, 0, 49.3, 0);
  mk(new THREE.CylinderGeometry(0.15, 0.15, 3.2, 6), M.brass, head, 0, 47.8, 0);
  mk(new THREE.CylinderGeometry(0.55, 0.5, 1.3, 16), M.brass, head, 0, 40.5, 0);
  mk(new THREE.SphereGeometry(1.2, 18, 14), M.lampBulb, head, 0, 42.3, 0, 0, 0, 0, { scale: [1, 1.15, 1] });

  // pleated translucent linen drum shade
  const shadeGeo = new THREE.CylinderGeometry(5.2, 7.0, 10.4, 96, 1, true);
  {
    const p = shadeGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      const a = Math.atan2(z, x);
      const k = 1 + 0.03 * (Math.abs(Math.sin(a * 24)) - 0.5);
      p.setXYZ(i, x * k, p.getY(i), z * k);
    }
    shadeGeo.computeVertexNormals();
  }
  const outer = mk(shadeGeo, M.shadeOuter, head, 0, 44.0, 0);
  outer.receiveShadow = false;
  const inner = mk(shadeGeo, M.shadeInner, head, 0, 44.0, 0, 0, 0, 0, { scale: 0.985 });
  inner.receiveShadow = false;
  mk(new THREE.TorusGeometry(5.25, 0.12, 6, 64).rotateX(Math.PI / 2), M.brass, head, 0, 49.2, 0);
  mk(new THREE.TorusGeometry(7.05, 0.14, 6, 72).rotateX(Math.PI / 2), M.brass, head, 0, 38.8, 0);
  for (let i = 0; i < 8; i++) {
    const rib = new THREE.Group();
    head.add(rib);
    rib.rotation.y = i * TAU / 8;
    mk(new THREE.CylinderGeometry(0.05, 0.065, 10.55, 5), M.brass, rib, 6.17, 44, 0, 0, 0, 0.171);
    if (i % 2 === 0) mk(new THREE.CylinderGeometry(0.07, 0.07, 5.2, 4), M.brass, rib, 2.6, 49.2, 0, 0, 0, Math.PI / 2);
  }
  bakeGroup(lamp);
  detail.medium.push(lamp);
}

function buildFiddleLeafTree(root, M, detail) {
  const tree = anchoredGroup(root, 'corner-planter');
  tree.name = 'FiddleLeafTree';
  // collider: r 5.5, height 11.5

  // fluted glazed ceramic planter with raised rim
  const planter = lathe([[0.01, 0], [4.1, 0], [4.35, 0.35], [4.9, 5.5], [5.2, 9.9], [5.45, 10.4], [cylinders['corner-planter'].radius, 10.9], [5.4, 11.45], [5.1, 11.5], [4.94, 10.86]], 72);
  {
    const p = planter.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y > 0.5 && y < 9.9) {
        const x = p.getX(i);
        const z = p.getZ(i);
        const a = Math.atan2(z, x);
        const k = 1 + 0.032 * Math.cos(a * 24) * Math.sin(((y - 0.5) / 9.4) * Math.PI);
        p.setXYZ(i, x * k, y, z * k);
      }
    }
    planter.computeVertexNormals();
  }
  mk(planter, M.planterGlaze, tree);
  // Woven cane bindings tucked into the grooves below the lip and foot.
  for (const [r, y] of [[4.54, 1.4], [5.14, 9.06]]) {
    mk(lathe([[r - 0.27, y - 0.58], [r + 0.15, y - 0.53], [r + 0.2, y + 0.53],
      [r - 0.2, y + 0.57]], 40), M.rattan, tree);
  }
  mk(new THREE.CircleGeometry(5.0, 36).rotateX(-Math.PI / 2), M.soil, tree, 0, 10.9, 0);
  const pr = mulberry32(707);
  const pebbleGeo = new THREE.SphereGeometry(1, 8, 6);
  for (let i = 0; i < 20; i++) {
    const a = pr() * TAU;
    const rr = 1.6 + pr() * 3.0;
    const s = 0.25 + pr() * 0.3;
    mk(pebbleGeo, i % 3 === 0 ? M.pebbleDark : M.pebble, tree, Math.cos(a) * rr, 10.95, Math.sin(a) * rr, pr(), pr(), 0, { scale: [s * 1.3, s * 0.6, s] });
  }

  // twin curved trunks
  const trunks = [
    new THREE.CatmullRomCurve3([[0, 10.2, 0], [0.7, 17, 0.5], [-0.3, 24, 1.4], [0.6, 31, 1.0], [0.0, 38, 2.0]].map(([x, y, z]) => new THREE.Vector3(x, y, z))),
    new THREE.CatmullRomCurve3([[0.9, 10.2, -0.6], [2.0, 18, -1.0], [3.0, 26, 0.2], [2.4, 33, 1.6]].map(([x, y, z]) => new THREE.Vector3(x, y, z)))
  ];
  mk(taperedTube(trunks[0], 22, 8, 0.95, 0.28, 0.12), M.bark, tree);
  mk(taperedTube(trunks[1], 20, 8, 0.75, 0.24, 0.12), M.bark, tree);

  // secondary branches (biased away from the neighbouring bookshelf at +X/-Z)
  const branchDefs = [
    [0, 0.48, 115, 9, 0.5], [0, 0.62, 200, 10, 0.55], [0, 0.74, 60, 8, 0.6],
    [0, 0.86, 250, 8, 0.7], [1, 0.62, 30, 9, 0.5], [1, 0.82, 150, 8, 0.65], [0, 0.95, 170, 6, 0.9]
  ];
  const tips = [];
  const P = new THREE.Vector3();
  for (const [ti, t, deg, len, rise] of branchDefs) {
    trunks[ti].getPointAt(t, P);
    const a = (deg * Math.PI) / 180;
    const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const s0 = P.clone();
    const s1 = s0.clone().addScaledVector(d, len * 0.35).add(new THREE.Vector3(0, len * rise * 0.6, 0));
    const s2 = s0.clone().addScaledVector(d, len * 0.75).add(new THREE.Vector3(0.6, len * rise * 0.95, -0.4));
    const s3 = s0.clone().addScaledVector(d, len).add(new THREE.Vector3(0, len * rise * 1.05, 0));
    const curve = new THREE.CatmullRomCurve3([s0, s1, s2, s3]);
    mk(taperedTube(curve, 12, 6, 0.36, 0.1, 0.12), M.bark, tree);
    tips.push(curve);
  }
  tips.push(trunks[0], trunks[1]);

  // lush canopy of sculpted fiddle leaves clustered toward branch tips
  const leafGeo = leafGeometry(6.4, 4.2, { fold: 0.2, curl: -0.12, nu: 6, nv: 10, shape: 'fiddle' });
  const leafMats = M.leaves;
  const lr = mulberry32(733);
  const up = new THREE.Vector3(0, 1, 0);
  const Tg = new THREE.Vector3();
  const side = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  tips.forEach((curve, ci) => {
    const isTrunk = ci >= branchDefs.length;
    const count = isTrunk ? 7 : 8;
    for (let k = 0; k < count; k++) {
      const t = isTrunk ? 0.62 + (k / count) * 0.38 : 0.3 + (k / count) * 0.7;
      curve.getPointAt(Math.min(1, t), P);
      curve.getTangentAt(Math.min(1, t), Tg);
      const az = k * 2.39996 + ci;
      const out = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
      out.addScaledVector(Tg, 0.6).normalize();
      const elev = -0.09 + t * 0.32 + lr() * 0.68 + (k === count - 1 ? 0.6 : 0);
      dir.copy(out).multiplyScalar(Math.cos(elev)).addScaledVector(up, Math.sin(elev)).normalize();
      side.crossVectors(dir, up);
      if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
      side.normalize();
      nrm.crossVectors(side, dir).normalize();
      const roll = (lr() - 0.5) * 0.7;
      side.applyAxisAngle(dir, roll);
      nrm.applyAxisAngle(dir, roll);
      basis.makeBasis(side, dir, nrm);
      const leaf = mk(leafGeo, leafMats[Math.min(2, Math.floor(t * 2 + lr()))], tree, P.x, P.y, P.z);
      leaf.position.addScaledVector(dir, 0.53);
      leaf.quaternion.setFromRotationMatrix(basis);
      leaf.scale.setScalar(0.72 + lr() * 0.45 - (isTrunk ? 0 : t * 0.1));
      // short petiole
      const pet = new THREE.CatmullRomCurve3([P.clone(), P.clone().addScaledVector(dir, 0.6)]);
      mk(new THREE.TubeGeometry(pet, 2, 0.08, 4, false), M.vine, tree);
    }
  });
  bakeGroup(tree);
  for (const mesh of tree.children) {
    if ([M.bark, M.vine, leafMats[0].material].includes(mesh.material)) detail.medium.push(mesh);
    if ([M.pebble, M.pebbleDark].includes(mesh.material)) detail.high.push(mesh);
  }
}

function buildChandelier(root, M, detail) {
  const ch = new THREE.Group();
  ch.name = 'Chandelier';
  ch.position.set(0, ROOM_CEIL_Y, 0);
  root.add(ch);
  mk(lathe([[0.01, -1.3], [1.6, -1.15], [2.4, -0.6], [2.5, 0]], 28), M.brass, ch);
  const linkGeo = new THREE.TorusGeometry(0.42, 0.1, 4, 12);
  for (let i = 0; i < 9; i++) mk(linkGeo, M.brass, ch, 0, -1.7 - i * 1.15, 0, 0, i % 2 ? Math.PI / 2 : 0, 0, { scale: [1, 1.6, 1] });
  mk(lathe([[0.01, -18.6], [0.5, -18.4], [1.15, -17.4], [0.6, -16.5], [0.45, -14.2], [0.95, -13.4], [0.55, -12.6], [0.25, -12.0], [0.01, -11.9]], 24), M.brass, ch);
  mk(new THREE.TorusGeometry(9.5, 0.24, 6, 48).rotateX(Math.PI / 2), M.brass, ch, 0, -14.6, 0);
  const shadeGeo = lathe([[0.55, 0], [0.86, 0.17], [1.42, 0.65], [1.67, 1.52],
    [1.5, 2.46], [0.92, 3.08], [0.48, 3.24]], 18);
  const lip = new THREE.TorusGeometry(0.48, 0.069, 4, 12).rotateX(Math.PI / 2);
  const drop = lathe([[0.01, -1.7], [0.45, -0.64], [0.32, -0.28], [0.08, -0.08]], 8);
  const cupGeo = lathe([[0.01, -0.3], [1.0, -0.2], [1.15, 0.15], [0.9, 0.2]], 18);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const arm = new THREE.CatmullRomCurve3([
      new THREE.Vector3(c * 0.7, -16.6, s * 0.7),
      new THREE.Vector3(c * 4.0, -17.6, s * 4.0),
      new THREE.Vector3(c * 7.8, -16.4, s * 7.8),
      new THREE.Vector3(c * 9.5, -14.4, s * 9.5),
      new THREE.Vector3(c * 9.5, -13.4, s * 9.5)
    ]);
    mk(taperedTube(arm, 17, 6, 0.28, 0.2, 0.3), M.brass, ch);
    mk(cupGeo, M.brass, ch, c * 9.5, -13.2, s * 9.5);
    const sh = mk(shadeGeo, M.chandelierGlass, ch, c * 9.5, -13.1, s * 9.5);
    sh.receiveShadow = false;
    mk(lip, M.brass, ch, c * 9.5, -9.86, s * 9.5);
    mk(new THREE.CylinderGeometry(0.42, 0.49, 1.42, 10), M.wax, ch, c * 9.5, -12.35, s * 9.5);
    mk(new THREE.SphereGeometry(0.53, 10, 6), M.bulb, ch, c * 9.5, -11.26, s * 9.5, 0, 0, 0, { scale: [1, 1.42, 1] });
    mk(new THREE.SphereGeometry(0.4, 8, 5), M.brass, ch, c * 4.6, -17.52, s * 4.6);
    mk(drop, M.chandelierGlass, ch, c * 4.6, -17.76, s * 4.6, 0, 0, 0, { receive: false });
    const scroll = new THREE.CatmullRomCurve3([[0.6, -13.5], [3.4, -14.9], [4.6, -17.5], [6.1, -16.3],
      [5.5, -15.7], [5.1, -16.04]].map(([r, y]) => new THREE.Vector3(c * r, y, s * r)));
    mk(taperedTube(scroll, 14, 5, 0.18, 0.09), M.brass, ch);
  }
  mk(new THREE.SphereGeometry(0.6, 12, 10), M.brass, ch, 0, -18.9, 0);
  bakeGroup(ch);
  detail.high.push(ch);
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

// Bake once from the furniture footprints. Two blur scales simulate the
// tight shadow at the base and the wider loss of skylight around each prop.
function contactMap(width, depth, tabletop) {
  const canvas = document.createElement('canvas');
  const scale = (tabletop ? 1024 : 768) / width;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(depth * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.fillStyle = 'black';
  function footprint(id, blur, opacity) {
    const b = boxes[id] || cylinders[id];
    ctx.save();
    ctx.filter = `blur(${blur * scale}px)`;
    ctx.globalAlpha = opacity;
    ctx.beginPath();
    if (b.radius) {
      ctx.arc(b.x, b.z, id === 'table-succulent' ? 1.38 : b.radius, 0, TAU);
    } else if (id === 'table-remote') {
      ctx.translate((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2);
      ctx.rotate(-0.4);
      ctx.rect(-1.22, -3.4, 2.44, 6.8);
    } else {
      ctx.rect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
    }
    ctx.fill();
    ctx.restore();
  }
  if (tabletop) {
    for (const id of ['chessboard', 'table-mug', 'table-succulent', 'table-books', 'table-remote']) {
      footprint(id, 0.14, 0.82);
      footprint(id, 0.74, 0.58);
    }
  } else {
    footprint('coffee-table-top', 6, 0.78);
    for (const b of [...ROOM_BOXES, ...ROOM_CYLINDERS]) {
      if (b.minY !== ROOM_FLOOR_Y) continue;
      footprint(b.id, 0.6, 0.83);
      footprint(b.id, 3, 0.68);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.userData.worldSize = new THREE.Vector2(width, depth);
  return texture;
}

function createMaterials() {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const ns = (k) => new THREE.Vector2(k * 0.6, k * 0.6);
  const glow = (r, g, b, extra = {}) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), ...extra });

  const walnut = createWoodTextures({ size: 256, base: '#5e3b22', dark: '#2a160a', light: '#8a5d38', seed: 12, rings: 6 });
  const walnutDark = createWoodTextures({ size: 256, base: '#3e2614', dark: '#1a0d05', light: '#5e3d22', seed: 18, rings: 8 });
  const floor = createWoodTextures({ size: 512, sizeY: 256, base: '#9c6b42', dark: '#5a3519', light: '#c08c5c', seed: 31, rings: 14, planks: 8, plankLen: 0.5 });
  floor.map.repeat.set((ROOM_HALF_X * 2) / 72, (ROOM_HALF_Z * 2) / 36);
  floor.bump.repeat.copy(floor.map.repeat);
  const plaster = createPlasterTextures('#e4d9c8', 23);
  const rug = createRugTextures();
  const brick = createBrickTextures({ seed: 55 });
  const firebrick = createBrickTextures({ fire: true, seed: 57 });
  const stone = createStoneTextures();
  const bark = createBarkTextures();
  const logs = createLogTextures();
  const rattan = createRattanTexture();

  const sofaFab = createFabricTextures('linen', '#7d8086', 77, 128);
  const chairFab = createFabricTextures('herringbone', '#a27b55', 88, 128);
  const curtainFab = createFabricTextures('linen', '#6f7c62', 91, 128);
  const terracottaFab = createFabricTextures('linen', '#b45a3c', 92, 128);
  const mustardFab = createFabricTextures('knit', '#c99a3a', 93, 128);
  const boucleFab = createFabricTextures('boucle', '#e2d9c9', 94, 128);
  const slateFab = createFabricTextures('herringbone', '#56606c', 95, 128);
  const throwFab = createFabricTextures('knit', '#cdb99b', 96, 128);
  const clothFab = createFabricTextures('cloth', '#d8d8d8', 97, 128);
  const speakerFab = createFabricTextures('cloth', '#2b2c30', 98, 128);
  const runnerFab = createFabricTextures('herringbone', '#7a3a2c', 99, 128);

  const paper = makeCanvas(64, 64);
  for (let y = 0; y < 64; y++) {
    paper.ctx.fillStyle = y % 2 ? '#efe7d4' : '#ddd3bd';
    paper.ctx.fillRect(0, y, 64, 1);
  }
  const paperTex = canvasTex(paper.c);

  const vista = createWindowVistaTextures();
  const flameTex = [createFlameTexture(0), createFlameTexture(1), createFlameTexture(2)];
  const sparkTex = createGlowSprite('rgba(255,236,190,1)', 'rgba(255,140,40,0.5)');
  const leafTex = createLeafTexture();

  const photo = makeCanvas(128, 160);
  {
    const g = photo.ctx.createLinearGradient(0, 0, 0, 160);
    g.addColorStop(0, '#9fb7c9');
    g.addColorStop(0.55, '#e9d7b9');
    g.addColorStop(1, '#6f7f5a');
    photo.ctx.fillStyle = g;
    photo.ctx.fillRect(0, 0, 128, 160);
    photo.ctx.fillStyle = '#3d3a36';
    photo.ctx.beginPath();
    photo.ctx.ellipse(52, 100, 14, 30, 0, 0, TAU);
    photo.ctx.ellipse(80, 104, 12, 26, 0, 0, TAU);
    photo.ctx.fill();
  }

  const bookColors = ['#7d3028', '#2c4257', '#3d5c45', '#b8903f', '#d4c8b4', '#4b3d54', '#995a38', '#2f353d', '#6b2a3a', '#40585e'];

  const M = {
    floor: std({ map: floor.map, normalMap: floor.bump, normalScale: ns(0.85), roughness: 0.56, metalness: 0.02 }),
    walnut: std({ map: walnut.map, normalMap: walnut.bump, normalScale: ns(0.8), roughness: 0.42, metalness: 0.04 }),
    walnutDark: std({ map: walnutDark.map, normalMap: walnutDark.bump, normalScale: ns(0.8), roughness: 0.48, metalness: 0.04 }),
    walnutTable: new THREE.MeshPhysicalMaterial({
      map: walnut.map,
      normalMap: walnut.bump,
      normalScale: ns(0.36),
      roughness: 0.53,
      metalness: 0.02,
      clearcoat: 0.32,
      clearcoatRoughness: 0.38
    }),
    darkWood: std({ map: walnutDark.map, roughness: 0.5, metalness: 0.04 }),
    wall: std({ map: plaster.map, normalMap: plaster.bump, normalScale: ns(1.4), roughness: 0.9, metalness: 0 }),
    hallWall: std({ map: plaster.map, color: 0xcfc2ae, roughness: 0.94 }),
    wainscot: std({ color: 0xebe4d6, roughness: 0.5, metalness: 0 }),
    trim: std({ color: 0xf1ebdf, roughness: 0.42, metalness: 0 }),
    trimShadow: std({ color: 0xd9d0bf, roughness: 0.5 }),
    ceiling: std({ map: plaster.map, color: 0xf4efe6, roughness: 0.96 }),
    brass: std({ color: 0xc89b48, roughness: 0.3, metalness: 0.9 }),
    brassDark: std({ color: 0x8e6c2e, roughness: 0.4, metalness: 0.85 }),
    gilt: std({ color: 0xd8b15a, roughness: 0.34, metalness: 0.88 }),
    giltDark: std({ color: 0x9c7832, roughness: 0.42, metalness: 0.8 }),
    chrome: std({ color: 0xd9dbe0, roughness: 0.18, metalness: 1.0, side: THREE.DoubleSide }),
    iron: std({ color: 0x24221f, roughness: 0.72, metalness: 0.55 }),
    downlight: glow(1.42, 1.28, 1.06),
    bulb: glow(1.6, 1.36, 1.0),
    lampBulb: glow(2.0, 1.62, 1.1),
    warmStrip: glow(1.5, 1.25, 0.9),
    led: glow(1.8, 0.22, 0.15),

    rug: std({ map: rug.map, normalMap: rug.bump, normalScale: ns(1.6), roughness: 1.0, metalness: 0 }),
    fringe: std({ map: createFringeTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 1.0 }),
    runner: std({ map: runnerFab.map, roughness: 1.0 }),

    brick: std({ map: brick.map, normalMap: brick.bump, normalScale: ns(2.2), roughness: 0.88 }),
    firebrick: std({ map: firebrick.map, normalMap: firebrick.bump, normalScale: ns(1.6), roughness: 0.95 }),
    soot: std({ color: 0x0b0908, roughness: 1.0 }),
    stone: std({ map: stone.map, normalMap: stone.bump, normalScale: ns(0.8), roughness: 0.55 }),
    log: std({ map: logs.map, emissiveMap: logs.ember, emissive: 0xff6a1a, emissiveIntensity: 1.9, roughness: 0.95 }),
    logEnd: std({ map: createLogEndTexture(), emissiveMap: null, emissive: 0x7a2a08, emissiveIntensity: 1.2, roughness: 0.95 }),
    emberBed: new THREE.MeshBasicMaterial({ map: createEmberBedTexture(), color: new THREE.Color(1.44, 1.32, 1.2) }),
    flames: flameTex.map(
      (t) =>
        new THREE.MeshBasicMaterial({
          map: t,
          color: new THREE.Color(1.62, 1.38, 1.12),
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide
        })
    ),
    sparks: new THREE.PointsMaterial({
      map: sparkTex,
      color: 0xffa04a,
      size: 0.32,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    }),
    candleFlame: new THREE.MeshBasicMaterial({
      map: flameTex[0],
      color: new THREE.Color(1.78, 1.54, 1.24),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    }),
    wax: std({ color: 0xf1e8d4, roughness: 0.55, emissive: 0x2a1606, emissiveIntensity: 0.25 }),
    waxDrip: std({ color: 0xf6eedd, roughness: 0.45 }),
    wick: std({ color: 0x1a1410, roughness: 1 }),
    clockFace: std({ map: createClockFaceTexture(), roughness: 0.35 }),
    paintingMantel: std({ map: createPainting(512, 348, 401, composeValleyLandscape, 4500, [3.0, 8.0]), roughness: 0.72 }),
    artSea: std({ map: createPainting(256, 360, 402, composeSeascape, 2250, [2.5, 6.0]), roughness: 0.72 }),
    artFloral: std({ map: createPainting(256, 360, 403, composeFloralStillLife, 2250, [2.5, 6.0]), roughness: 0.72 }),
    mat: std({ color: 0xf1ebdc, roughness: 0.92 }),
    matCore: std({ color: 0xfaf6ec, roughness: 0.9 }),
    photo: std({ map: canvasTex(photo.c, { wrap: false }), roughness: 0.3 }),

    ceramicSage: std({ color: 0x8ea78b, roughness: 0.28, metalness: 0.02 }),
    ceramicCream: std({ color: 0xeee6d6, roughness: 0.2, metalness: 0.02 }),
    vaseBlue: std({ color: 0x35607a, roughness: 0.22 }),
    vaseRust: std({ color: 0xa55a38, roughness: 0.32 }),
    planterGlaze: std({ color: 0xd7cfbf, roughness: 0.26, metalness: 0.02 }),
    terracotta: std({ color: 0xb4643f, roughness: 0.85 }),
    terracottaGlaze: new THREE.MeshPhysicalMaterial({ color: 0xc0683f, roughness: 0.36, clearcoat: 0.55, clearcoatRoughness: 0.18 }),
    marble: std({ color: 0xe8e3da, roughness: 0.22 }),
    globe: std({ map: createGlobeTexture(), roughness: 0.35 }),
    soil: std({ map: createSoilTexture(), roughness: 1.0 }),
    pebble: std({ color: 0xd2cbbd, roughness: 0.55 }),
    pebbleDark: std({ color: 0x67645e, roughness: 0.6 }),
    driedStem: std({ color: 0xb8996a, roughness: 0.9 }),
    pampas: std({ map: boucleFab.map, color: 0xf0e4c8, roughness: 1.0 }),
    vine: std({ color: 0x3f5a2c, roughness: 0.8 }),
    ivy: palette(std({ map: leafTex, roughness: 0.5, side: THREE.DoubleSide }), [0x2f5a28, 0x5f8f45]),
    leaves: palette(std({ map: leafTex, normalMap: normalTex(leafTex.image, { strength: 1.5 }), normalScale: ns(0.65), roughness: 0.42, side: THREE.DoubleSide }), [0x315d30, 0x427e3d, 0x7ca549]),
    bark: std({ map: bark.map, normalMap: bark.bump, normalScale: ns(1.5), roughness: 0.92 }),
    succulent: std({ vertexColors: true, roughness: 0.42, metalness: 0.0 }),

    sofa: std({ map: sofaFab.map, normalMap: sofaFab.bump, normalScale: ns(1.0), roughness: 0.9 }),
    sofaPiping: std({ map: sofaFab.map, color: 0x9a9ca2, roughness: 0.85 }),
    sofaButton: std({ map: sofaFab.map, color: 0x8a8d93, roughness: 0.8 }),
    chair: std({ map: chairFab.map, normalMap: chairFab.bump, normalScale: ns(1.0), roughness: 0.88 }),
    chairPiping: std({ map: chairFab.map, color: 0x8a6a4a, roughness: 0.8 }),
    chairButton: std({ map: chairFab.map, color: 0x997655, roughness: 0.8 }),
    pillowTerracotta: std({ map: terracottaFab.map, normalMap: terracottaFab.bump, normalScale: ns(1.0), roughness: 0.92 }),
    pillowMustard: std({ map: mustardFab.map, normalMap: mustardFab.bump, normalScale: ns(1.6), roughness: 0.95 }),
    pillowBoucle: std({ map: boucleFab.map, normalMap: boucleFab.bump, normalScale: ns(2.0), roughness: 1.0 }),
    pillowSlate: std({ map: slateFab.map, normalMap: slateFab.bump, normalScale: ns(1.0), roughness: 0.9 }),
    throwKnit: std({ map: throwFab.map, normalMap: throwFab.bump, normalScale: ns(1.8), roughness: 0.96, side: THREE.DoubleSide }),
    curtain: std({ map: curtainFab.map, normalMap: curtainFab.bump, normalScale: ns(0.8), roughness: 0.9, side: THREE.DoubleSide }),
    curtainTie: std({ map: curtainFab.map, color: 0x9aa58c, roughness: 0.85 }),
    glass: new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.1, roughness: 0.04, metalness: 0.1, depthWrite: false }),
    sky: new THREE.MeshBasicMaterial({ map: vista.sky, color: new THREE.Color(3.3, 2.85, 2.4), fog: false }),
    trees: new THREE.MeshBasicMaterial({ map: vista.trees, color: new THREE.Color(1.8, 1.5, 1.35), transparent: true, depthWrite: false, fog: false }),

    shadeOuter: std({
      map: curtainFab.map,
      color: 0xf4e6c8,
      emissive: 0xffc27a,
      emissiveMap: curtainFab.map,
      emissiveIntensity: 0.55,
      roughness: 0.9,
      transparent: true,
      opacity: 0.96
    }),
    shadeInner: std({ color: 0xfff0d6, emissive: 0xffcf8a, emissiveIntensity: 1.25, roughness: 0.9, side: THREE.BackSide }),
    chandelierGlass: std({ color: 0xfff3dc, emissive: 0xffd9a0, emissiveIntensity: 0.35, roughness: 0.18, transparent: true, opacity: 0.47, depthWrite: false, side: THREE.DoubleSide }),

    pages: std({ map: paperTex, roughness: 0.92 }),
    bookCloth: palette(std({ map: clothFab.map, normalMap: clothFab.bump, normalScale: ns(0.6), color: new THREE.Color(1.25, 1.25, 1.25), roughness: 0.76 }), bookColors),
    bookLabel: std({ color: 0x1d1a17, roughness: 0.6 }),
    coverGreen: std({ map: clothFab.map, normalMap: clothFab.bump, normalScale: ns(0.6), color: 0x3a6a52, roughness: 0.72 }),
    coverOxblood: std({ map: clothFab.map, normalMap: clothFab.bump, normalScale: ns(0.6), color: 0x8e3428, roughness: 0.46 }),
    ribbon: std({ color: 0x8c1d24, roughness: 0.35, side: THREE.DoubleSide }),
    magazines: [
      std({ map: createMagazineTexture('#efe8dc', '#b85c3c', 'ATELIER', 1), roughness: 0.35 }),
      std({ map: createMagazineTexture('#1f2a33', '#5a8aa8', 'NORDLY', 2), roughness: 0.35 }),
      std({ map: createMagazineTexture('#e8d8b8', '#6a7a4a', 'HABITAT', 3), roughness: 0.35 })
    ],
    rattan: std({ map: rattan.map, normalMap: rattan.bump, normalScale: ns(1.5), roughness: 0.85 }),
    cork: std({ color: 0xb68b5a, normalMap: plaster.bump, normalScale: ns(1.5), roughness: 0.95 }),
    mugGlaze: new THREE.MeshPhysicalMaterial({ color: 0x256572, roughness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.12 }),
    latte: std({ map: createLatteTexture(), roughness: 0.3 }),
    remoteBody: std({ color: 0x1b1c20, roughness: 0.4, metalness: 0.25 }),
    remoteFace: std({ color: 0x26272c, roughness: 0.22, metalness: 0.4 }),
    irWindow: std({ color: 0x2a0808, roughness: 0.05, metalness: 0.2 }),
    keys: palette(std({ roughness: 0.69 }), [0x40424b, 0xd5d9df, 0xe24942, 0x52ab67, 0xf6bf42, 0x5688ed]),

    tvBody: std({ color: 0x15161a, roughness: 0.32, metalness: 0.55 }),
    // dark-tinted anti-glare glass: dielectric base + glossy clearcoat so RoomEnvironment reflects softly
    tvScreen: new THREE.MeshPhysicalMaterial({
      map: createScreenSheenTexture(),
      color: 0xffffff,
      roughness: 0.16,
      metalness: 0,
      specularIntensity: 0.9,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05
    }),
    tvBezel: std({ color: 0x4a4d54, roughness: 0.24, metalness: 0.92 }),
    tvLed: glow(0.9, 0.42, 0.12),
    speakerFabric: std({ map: speakerFab.map, roughness: 0.95 }),
    platter: std({ color: 0x9ea3ab, roughness: 0.22, metalness: 0.9 }),
    vinyl: std({ color: 0x0b0b0d, roughness: 0.22, metalness: 0.1 }),
    vinylLabel: std({ color: 0xb03a2e, roughness: 0.5 })
  };
  M.walnutTable.userData.satin = M.floor.userData.satin = true;
  M.walnutTable.userData.contactMap = contactMap(46, 30, true);
  M.floor.userData.contactMap = M.rug.userData.contactMap = contactMap(ROOM_HALF_X * 2, ROOM_HALF_Z * 2, false);
  // Flush brass inlay and fasteners should win coplanar depth tests.
  M.brass.polygonOffset = true;
  M.brass.polygonOffsetUnits = -1;
  return M;
}

// ---------------------------------------------------------------------------
// Living Room Builder
// ---------------------------------------------------------------------------

export function buildLivingRoom(scene) {
  const roomGroup = new THREE.Group();
  roomGroup.name = 'LivingRoomEnvironment';
  const detail = {
    high: [], // Hidden when roomDetail !== 'high'
    medium: [] // Hidden when roomDetail === 'low'
  };
  const animators = [];
  const M = createMaterials();

  buildShell(roomGroup, M, null, detail);
  buildCoffeeTable(roomGroup, M, null, detail);

  // Glowing blue floor launch pads that fling fighters up onto the coffee table
  const pads = buildLaunchPads(M);
  roomGroup.add(pads.group);

  buildFireplace(roomGroup, M, null, detail, animators);
  buildBookshelves(roomGroup, M, detail);
  buildSofa(roomGroup, M, detail);
  buildArmchair(roomGroup, M, detail);
  buildFloorLamp(roomGroup, M, detail);
  buildMediaWall(roomGroup, M, detail);
  buildFiddleLeafTree(roomGroup, M, detail);
  buildChandelier(roomGroup, M, detail);

  // Consolidate non-shadow-casting static meshes that share a material & detail tier across
  // furniture groups into single draw calls (keeps shadow-casting coffee table & dynamic items intact).
  consolidateStaticRoom(roomGroup, detail);

  roomGroup.userData.detailSets = detail;

  // Allocation-free per-frame animation (pads, fire, candles, sparks, motes)
  let elapsed = 0;
  roomGroup.userData.update = (dt) => {
    elapsed += dt > 0 && dt < 1 ? dt : 0;
    pads.update(elapsed);
    for (let i = 0; i < animators.length; i++) animators[i](elapsed);
  };
  // Back-compat: absolute-time launch pad pulse
  roomGroup.userData.updateLaunchPads = (time) => pads.update(time);

  scene.add(roomGroup);
  return roomGroup;
}

/**
 * Second-pass room consolidation: merges non-shadow-casting static meshes that share the same
 * (detailTier, material, renderOrder, receiveShadow, attribute layout) across furniture groups,
 * reducing per-frame draw calls cleanly while preserving Room Detail toggles & dynamic animations.
 */
function consolidateStaticRoom(roomGroup, detail) {
  roomGroup.updateMatrixWorld(true);
  const highSet = new Set(detail.high);
  const medSet = new Set(detail.medium);
  const tierOf = (obj) => {
    for (let p = obj; p && p !== roomGroup; p = p.parent) {
      if (highSet.has(p)) return 'high';
      if (medSet.has(p)) return 'medium';
    }
    return 'base';
  };
  const isDynamic = (obj) => {
    for (let p = obj; p; p = p.parent) {
      if (p.userData && p.userData.dynamic) return true;
    }
    return false;
  };

  const buckets = new Map();
  roomGroup.traverse((obj) => {
    if (
      !obj.isMesh ||
      obj.isInstancedMesh ||
      obj.isSkinnedMesh ||
      obj.castShadow ||
      !obj.visible ||
      obj.children.length > 0 ||
      Array.isArray(obj.material) ||
      isDynamic(obj)
    ) {
      return;
    }
    const tier = tierOf(obj);
    const attrKey = Object.keys(obj.geometry.attributes).sort().join(',');
    const key = `${tier}|${obj.material.uuid}|${obj.renderOrder}|${obj.receiveShadow ? 1 : 0}|${attrKey}`;
    let b = buckets.get(key);
    if (!b) {
      b = { tier, mat: obj.material, order: obj.renderOrder, receive: obj.receiveShadow, meshes: [] };
      buckets.set(key, b);
    }
    b.meshes.push(obj);
  });

  const removed = new Set();
  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos = [];
    for (const mesh of b.meshes) {
      const g = mesh.geometry.clone();
      g.applyMatrix4(mesh.matrixWorld);
      if (mesh.matrixWorld.determinant() < 0 && g.index) {
        const idx = g.index.array;
        for (let i = 0; i < idx.length; i += 3) {
          const tmp = idx[i];
          idx[i] = idx[i + 1];
          idx[i + 1] = tmp;
        }
      }
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    merged.computeBoundingBox();

    for (const mesh of b.meshes) {
      if (mesh.parent) mesh.parent.remove(mesh);
      mesh.geometry.dispose();
      removed.add(mesh);
    }

    const out = new THREE.Mesh(merged, b.mat);
    out.renderOrder = b.order;
    out.castShadow = false;
    out.receiveShadow = b.receive;
    out.matrixAutoUpdate = false;
    roomGroup.add(out);
    if (b.tier === 'high') detail.high.push(out);
    else if (b.tier === 'medium') detail.medium.push(out);
  }

  if (removed.size > 0) {
    detail.high = detail.high.filter((obj) => !removed.has(obj));
    detail.medium = detail.medium.filter((obj) => !removed.has(obj));
  }
}
