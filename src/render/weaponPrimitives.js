/**
 * Precision 3D Geometry Toolkit for Realistic Procedural Firearms.
 * Every weapon points along +Z, +Y is up, +X is left (viewer-facing in FPS), -X is right.
 * GunBuilder assembles a throwaway source Group; weaponModels.js bakes it into merged,
 * per-material cached geometries.
 */

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/**
 * Triplanar / box-projected UVs in object space so procedural brushed metal,
 * walnut grain, and checkering maps never stretch on ExtrudeGeometry side walls.
 */
export function applyBoxUVs(geo, scale = 3.2) {
  const pos = geo.attributes.position;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const nrm = geo.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  // Pick one projection per triangle on the non-indexed bevels. A per-vertex
  // projection would shear the grain where a smoothed normal crosses 45°.
  const stride = geo.index || pos.count % 3 ? 1 : 3;
  for (let start = 0; start < pos.count; start += stride) {
    let nx = 0, ny = 0, nz = 0;
    for (let i = start; i < start + stride; i++) {
      nx += nrm.getX(i); ny += nrm.getY(i); nz += nrm.getZ(i);
    }
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    for (let i = start; i < start + stride; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const side = ax >= ay && ax >= az;
      uvs[i * 2] = (side || ay >= az ? z : x) * scale;
      uvs[i * 2 + 1] = (!side && ay >= az ? x : y) * scale;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

/**
 * Creased smooth normals for crisp machined bevels without faceted curves.
 */
export function applyCreasedNormals(geometry, creaseDeg = 38) {
  const geo = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = geo.attributes.position;
  const count = pos.count;
  const faceCount = Math.floor(count / 3);
  const unit = new Float32Array(faceCount * 3);
  const area = new Float32Array(faceCount * 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const cb = new THREE.Vector3(), ab = new THREE.Vector3();

  for (let f = 0; f < faceCount; f++) {
    a.fromBufferAttribute(pos, f * 3);
    b.fromBufferAttribute(pos, f * 3 + 1);
    c.fromBufferAttribute(pos, f * 3 + 2);
    cb.subVectors(c, b);
    ab.subVectors(a, b);
    cb.cross(ab);
    area[f * 3] = cb.x; area[f * 3 + 1] = cb.y; area[f * 3 + 2] = cb.z;
    const len = cb.length();
    if (len > 1e-12) {
      unit[f * 3] = cb.x / len; unit[f * 3 + 1] = cb.y / len; unit[f * 3 + 2] = cb.z / len;
    }
  }

  const key = (i) =>
    `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
  const shared = new Map();
  const neighbors = new Array(count);
  for (let i = 0; i < count; i++) {
    const k = key(i);
    let list = shared.get(k);
    if (!list) shared.set(k, (list = []));
    list.push(Math.floor(i / 3));
    neighbors[i] = list;
  }

  const cosLimit = Math.cos(THREE.MathUtils.degToRad(creaseDeg));
  const normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const f = Math.floor(i / 3);
    let nx = 0, ny = 0, nz = 0;
    for (const g of neighbors[i]) {
      const dot = unit[f * 3] * unit[g * 3] + unit[f * 3 + 1] * unit[g * 3 + 1] + unit[f * 3 + 2] * unit[g * 3 + 2];
      if (dot >= cosLimit) {
        nx += area[g * 3]; ny += area[g * 3 + 1]; nz += area[g * 3 + 2];
      }
    }
    let len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) {
      nx = unit[f * 3]; ny = unit[f * 3 + 1]; nz = unit[f * 3 + 2];
      len = Math.hypot(nx, ny, nz) || 1;
    }
    normals[i * 3] = nx / len; normals[i * 3 + 1] = ny / len; normals[i * 3 + 2] = nz / len;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geo;
}

/**
 * Side-profile ExtrudeGeometry: 2D shape in (z, y) extruded centered across X.
 * Shape X maps to +Z (forward), Shape Y maps to +Y (up), extrusion width spans [-width/2, +width/2] in X.
 */
export function extrudeSideProfile(shape, {
  width = 0.08, bevel = 0.008, bevelThickness = 0.008, bevelSegments = 2,
  curveSegments = 6, creaseDeg = 40, uvScale = 3.2
} = {}) {
  const depth = bevel > 0 ? Math.max(0.002, width - bevelThickness * 2) : width;
  const raw = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0 && bevelThickness > 0,
    bevelThickness,
    bevelSize: bevel,
    bevelSegments,
    curveSegments
  });
  // ExtrudeGeometry extrudes in +Z from shape (sx, sy).
  // Center along Z, then rotateY(-PI/2) so shape +X -> +Z, shape +Y -> +Y, extrusion Z -> -X (centered!).
  raw.translate(0, 0, -depth / 2);
  raw.rotateY(-Math.PI / 2);
  const geo = applyCreasedNormals(raw, creaseDeg);
  if (geo !== raw) raw.dispose();
  applyBoxUVs(geo, uvScale);
  return geo;
}

/**
 * Cross-section ExtrudeGeometry: 2D shape in (x, y) extruded along +Z from z=0 to z=length.
 * Great for chamfered slides, octagonal handguards, sculpted receivers, and rail shrouds.
 */
export function extrudeCrossSection(shape, {
  length = 0.4, bevel = 0.005, bevelThickness = 0.005, bevelSegments = 2,
  curveSegments = 6, creaseDeg = 36, uvScale = 3.2, centerZ = true
} = {}) {
  const depth = bevel > 0 ? Math.max(0.002, length - bevelThickness * 2) : length;
  const raw = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0 && bevelThickness > 0,
    bevelThickness,
    bevelSize: bevel,
    bevelSegments,
    curveSegments
  });
  if (centerZ) raw.translate(0, 0, -depth / 2);
  else if (bevel > 0) raw.translate(0, 0, bevelThickness);
  const geo = applyCreasedNormals(raw, creaseDeg);
  if (geo !== raw) raw.dispose();
  applyBoxUVs(geo, uvScale);
  return geo;
}

/**
 * Turned lathe profile oriented along +Z: pts is array of [radius, z].
 * Duplicate a point for a sharp machined crease!
 */
export function latheZ(pts, segments = 28, uvScale = 2.8) {
  const vecs = pts.map(([r, z]) => new THREE.Vector2(Math.max(0, r), z));
  const geo = new THREE.LatheGeometry(vecs, segments);
  geo.rotateX(Math.PI / 2); // Lathe Y axis becomes +Z!
  // Distance along the profile avoids stretching a tiny lip to the same UV
  // span as a long straight section. Keep the seam at a whole repeat.
  const arc = [0];
  let radius = 0;
  for (let i = 0; i < vecs.length; i++) {
    radius = Math.max(radius, vecs[i].x);
    if (i) arc.push(arc[i - 1] + vecs[i].distanceTo(vecs[i - 1]));
  }
  const around = Math.max(1, Math.round(Math.PI * 2 * radius * uvScale));
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * around, arc[i % vecs.length] * uvScale);
  }
  // Remove zero-area triangles at poles and duplicated hard-edge rings.
  geo.normalizeNormals();
  const indices = geo.index.array;
  let used = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = vecs[indices[i] % vecs.length], b = vecs[indices[i+1] % vecs.length];
    const c = vecs[indices[i+2] % vecs.length];
    if ((a.equals(b) && b.equals(c)) || (!a.x && !b.x) || (!b.x && !c.x) || (!a.x && !c.x)) continue;
    indices[used++] = indices[i];
    indices[used++] = indices[i + 1];
    indices[used++] = indices[i + 2];
  }
  geo.index = new THREE.BufferAttribute(indices.subarray(0, used), 1);
  return geo;
}

/**
 * Thick-walled hollow cylinder along +Z (centered at z=0) with beveled lip.
 * Ensures every barrel, flash hider, scope bell, and launcher tube looks genuinely hollow!
 */
export function hollowTubeZ(rOut, rIn, length, segments = 24, lipBevel = 0.003) {
  const h = length / 2;
  const b = Math.min(lipBevel, (rOut - rIn) * 0.35, length * 0.15);
  const pts = [
    [rIn, -h],
    [rOut - b, -h],
    [rOut, -h + b],
    [rOut, -h + b],
    [rOut, h - b],
    [rOut, h - b],
    [rOut - b, h],
    [rIn, h],
    [rIn, h],
    [rIn, -h]
  ];
  return latheZ(pts, segments);
}

// Six broad faces, twelve bevel strips and eight clipped corners. A single
// shared index pattern gives each machined block 44 triangles at any size.
const bevelIndices = [];
for (let corner = 0; corner < 8; corner++) {
  for (let axis = 0; axis < 3; axis++) {
    const next = (axis + 1) % 3, last = (axis + 2) % 3;
    const a = 3 * corner + axis, b = 3 * corner + next;
    if (!(corner & (1 << last))) {
      const step = 3 * (1 << last);
      bevelIndices.push(a, b, b + step, a, b + step, a + step);
    }
    if (!(corner & (1 << next | 1 << last))) {
      const u = 3 * (1 << next), v = 3 * (1 << last);
      bevelIndices.push(a, a + u, a + u + v, a, a + u + v, a + v);
    }
  }
  bevelIndices.push(3 * corner, 3 * corner + 1, 3 * corner + 2);
}
// Orient once against the centre of a unit cube.
function bevelVertices(w, h, d, r) {
  const vertices = [];
  for (let c = 0; c < 8; c++) {
    for (let a = 0; a < 3; a++) {
      vertices.push((c & 1 ? 1 : -1) * (w / 2 - (a === 0 ? 0 : r)),
                    (c & 2 ? 1 : -1) * (h / 2 - (a === 1 ? 0 : r)),
                    (c & 4 ? 1 : -1) * (d / 2 - (a === 2 ? 0 : r)));
    }
  }
  return vertices;
}
{
  const cube = bevelVertices(1, 1, 1, 0.1);
  const v = i => new THREE.Vector3().fromArray(cube, 3 * bevelIndices[i]);
  for (let i = 0; i < bevelIndices.length; i += 3) {
    const a = v(i);
    if (v(i + 1).sub(a).cross(v(i + 2).sub(a)).dot(a) < 0) {
      [bevelIndices[i + 1], bevelIndices[i + 2]] = [bevelIndices[i + 2], bevelIndices[i + 1]];
    }
  }
}

function bevelBox(w, h, d, r) {
  const geo = new THREE.BufferGeometry();
  const vertices = bevelVertices(w, h, d, r);
  const pos = new Float32Array(bevelIndices.length * 3);
  for (let i = 0; i < bevelIndices.length; i++) {
    const k = bevelIndices[i] * 3;
    pos[3*i] = vertices[k]; pos[3*i+1] = vertices[k+1]; pos[3*i+2] = vertices[k+2];
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builder wrapper attached to a weapon THREE.Group for clean, expressive part assembly.
 */
export class GunBuilder {
  constructor(group) {
    this.group = group;
  }

  addMesh(geo, mat, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, parent = null, castShadow = true } = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.scale.set(sx, sy, sz);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    (parent || this.group).add(m);
    return m;
  }

  rbox(w, h, d, mat, opts = {}) {
    const r = opts.radius ?? Math.min(w, h, d) * 0.14;
    const geo = opts.segs > 0 ? new RoundedBoxGeometry(w, h, d, opts.segs, r)
      : r < 0.002 ? new THREE.BoxGeometry(w, h, d)
      : bevelBox(w, h, d, Math.min(r, Math.min(w, h, d) * 0.45));
    applyBoxUVs(geo, opts.uvScale ?? 3.2);
    return this.addMesh(geo, mat, opts);
  }

  cylZ(rt, rb, len, mat, opts = {}) {
    const segs = opts.segs ?? 16;
    const geo = new THREE.CylinderGeometry(rt, rb, len, segs, 1, opts.openEnded ?? false);
    geo.rotateX(Math.PI / 2);
    return this.addMesh(geo, mat, opts);
  }

  cylY(rt, rb, len, mat, opts = {}) {
    const segs = opts.segs ?? 12;
    const geo = new THREE.CylinderGeometry(rt, rb, len, segs);
    return this.addMesh(geo, mat, opts);
  }

  cylX(rt, rb, len, mat, opts = {}) {
    const segs = opts.segs ?? 12;
    const geo = new THREE.CylinderGeometry(rt, rb, len, segs);
    geo.rotateZ(Math.PI / 2);
    return this.addMesh(geo, mat, opts);
  }

  hollowZ(rOut, rIn, len, mat, opts = {}) {
    const geo = hollowTubeZ(rOut, rIn, len, opts.segs ?? 26, opts.lipBevel ?? 0.003);
    return this.addMesh(geo, mat, opts);
  }

  lathe(pts, mat, opts = {}) {
    const geo = latheZ(pts, opts.segs ?? 28, opts.uvScale ?? 2.8);
    return this.addMesh(geo, mat, opts);
  }

  sideProfile(shape, mat, opts = {}) {
    const geo = extrudeSideProfile(shape, opts);
    return this.addMesh(geo, mat, opts);
  }

  crossSection(shape, mat, opts = {}) {
    const geo = extrudeCrossSection(shape, opts);
    return this.addMesh(geo, mat, opts);
  }

  tube(points, radius, mat, opts = {}) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    const geo = new THREE.TubeGeometry(curve, opts.tubularSegs ?? 24, radius, opts.radialSegs ?? 10, opts.closed ?? false);
    return this.addMesh(geo, mat, opts);
  }

  // A flush collar backed by a solid cylinder needs no inner wall.
  collar(outer, inner, length, mat, opts = {}) {
    const h = length / 2;
    return this.lathe([[inner, -h], [outer, -h], [outer, -h],
      [outer, h], [outer, h], [inner, h]], mat, opts);
  }

  /** MIL-STD-1913 Picatinny Rail with beveled base & real machined cross-slots along +Z. */
  picatinnyRail({
    x = 0, y = 0, z = 0, length = 0.28, width = 0.044, height = 0.018,
    slots = 10, inverted = false, mat, parent = null
  }) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    if (inverted) g.rotation.z = Math.PI;
    (parent || this.group).add(g);

    // Dovetail base spine
    const spine = new THREE.Shape();
    const hw = width * 0.5;
    spine.moveTo(-hw * 0.72, 0);
    spine.lineTo(hw * 0.72, 0);
    spine.lineTo(hw * 0.92, height * 0.42);
    spine.lineTo(hw * 0.65, height * 0.55);
    spine.lineTo(-hw * 0.65, height * 0.55);
    spine.lineTo(-hw * 0.92, height * 0.42);
    spine.closePath();
    this.crossSection(spine, mat, { length, bevel: 0.001, bevelThickness: 0.001, parent: g });

    // Individual cross-lugs (recoil teeth)
    const pitch = length / slots;
    const lugLen = pitch * 0.54;
    const lugShape = new THREE.Shape();
    lugShape.moveTo(-hw * 0.68, height * 0.42);
    lugShape.lineTo(hw * 0.68, height * 0.42);
    lugShape.lineTo(hw, height * 0.74);
    lugShape.lineTo(hw * 0.84, height);
    lugShape.lineTo(-hw * 0.84, height);
    lugShape.lineTo(-hw, height * 0.74);
    lugShape.closePath();
    const lugGeo = extrudeCrossSection(lugShape, { length: lugLen, bevel: 0 });
    for (let i = 0; i < slots; i++) {
      const lz = -length / 2 + pitch * (i + 0.5);
      const m = new THREE.Mesh(lugGeo, mat);
      m.position.z = lz;
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    return g;
  }

  /** Hex socket head cap screw / Torx fastener facing along axis ('x'|'-x'|'y'|'z'). */
  screw(x, y, z, radius, mat, { axis = 'x', parent = null, darkMat = null } = {}) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    if (axis === 'x') g.rotation.z = -Math.PI / 2;
    else if (axis === '-x') g.rotation.z = Math.PI / 2;
    else if (axis === 'z') g.rotation.x = Math.PI / 2;
    else if (axis === '-z') g.rotation.x = -Math.PI / 2;
    else if (axis === '-y') g.rotation.x = Math.PI;
    (parent || this.group).add(g);

    const head = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.05, radius * 0.7, 10), mat);
    head.position.y = radius * 0.25;
    g.add(head);
    if (darkMat) {
      const sock = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.52, radius * 0.52, radius * 0.25, 6), darkMat);
      sock.position.y = radius * 0.56;
      g.add(sock);
    }
    return g;
  }

  /** Knurled mechanical dial / turret / bolt knob along axis ('x'|'y'|'z'). */
  knurledKnob(x, y, z, r, len, mat, { axis = 'y', ribs = 16, parent = null } = {}) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    if (axis === 'x') g.rotation.z = -Math.PI / 2;
    else if (axis === 'z') g.rotation.x = Math.PI / 2;
    (parent || this.group).add(g);

    const core = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.94, r * 0.96, len, 20), mat);
    core.castShadow = true;
    g.add(core);
    const ribGeo = new THREE.BoxGeometry(r * 0.14, len * 0.78, r * 0.16);
    for (let i = 0; i < ribs; i++) {
      const a = (i / ribs) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, mat);
      rib.position.set(Math.cos(a) * r * 0.93, 0, Math.sin(a) * r * 0.93);
      rib.rotation.y = -a;
      g.add(rib);
    }
    // Chamfered top cap
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.80, r * 0.94, len * 0.14, 20), mat);
    cap.position.y = len * 0.5 + len * 0.06;
    g.add(cap);
    return g;
  }

  /** Realistic 12-gauge shotgun shell (brass head, silver primer, ribbed red hull, crimped nose). */
  shotgunShell(x, y, z, mats, { rx = 0, ry = 0, rz = 0, scale = 1, parent = null } = {}) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.set(rx, ry, rz);
    g.scale.setScalar(scale);
    (parent || this.group).add(g);

    // High-brass rim + base cup (bottom)
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.0175, 0.0175, 0.005, 14), mats.brass);
    rim.position.y = -0.052;
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.0155, 0.0158, 0.032, 14), mats.brass);
    cup.position.y = -0.036;
    const primer = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.002, 10), mats.chrome);
    primer.position.y = -0.055;
    // Crimson ribbed hull
    const hull = new THREE.Mesh(new THREE.CylinderGeometry(0.0148, 0.0152, 0.072, 14), mats.shellRed);
    hull.position.y = 0.015;
    const crimp = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.0148, 0.008, 12), mats.shellRed);
    crimp.position.y = 0.053;
    g.add(rim, cup, primer, hull, crimp);
    return g;
  }

  /** Realistic 7.62mm brass cartridge with copper Spitzer bullet for minigun ammo belt. */
  cartridge762(x, y, z, mats, { rx = 0, ry = 0, rz = 0, scale = 1, parent = null } = {}) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.set(rx, ry, rz);
    g.scale.setScalar(scale);
    (parent || this.group).add(g);

    const caseGeo = latheZ([
      [0, -0.048], [0.0085, -0.048], [0.0085, -0.044], [0.007, -0.043],
      [0.0082, -0.041], [0.0076, -0.002], [0.0055, 0.008], [0.0055, 0.018]
    ], 7);
    const bulletGeo = latheZ([
      [0.0054, 0.016], [0.0054, 0.028], [0.0042, 0.040], [0.0018, 0.052], [0, 0.056]
    ], 7);
    g.add(new THREE.Mesh(caseGeo, mats.brass), new THREE.Mesh(bulletGeo, mats.copper));
    return g;
  }
}

/** Helper to construct a chamfered 2D octagon/polygon cross-section shape. */
export function chamferRectShape(w, h, chamferTop = 0.014, chamferBot = 0.008) {
  const hw = w / 2, hh = h / 2;
  const s = new THREE.Shape();
  s.moveTo(-hw + chamferBot, -hh);
  s.lineTo(hw - chamferBot, -hh);
  s.lineTo(hw, -hh + chamferBot);
  s.lineTo(hw, hh - chamferTop);
  s.lineTo(hw - chamferTop, hh);
  s.lineTo(-hw + chamferTop, hh);
  s.lineTo(-hw, hh - chamferTop);
  s.lineTo(-hw, -hh + chamferBot);
  s.closePath();
  return s;
}

/** Normalize a geometry to non-indexed { position, normal, uv } and bake a local transform matrix. */
export function bakePart(srcGeo, matrix) {
  const g = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone();
  if (matrix) g.applyMatrix4(matrix);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') {
      g.deleteAttribute(name);
    }
  }
  g.morphAttributes = {};
  g.clearGroups();
  return g;
}
