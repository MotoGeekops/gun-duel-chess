/** Tournament Staunton set. Local +Z faces forward, the baize sole rests at y=0. */
import * as THREE from 'three';
import { applyWindowLight } from './lighting.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createWoodTextures } from './board.js';
import { createWeaponModel } from './weaponModels.js';

let sharedAssets = null;
const TAU = 2 * Math.PI;
const LATHE_SEGMENTS = 28;
const PROFILE_TOLERANCE = 0.0026;

const smoothstep = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Turned-profile builder (x = radius, y = height). Dense sampling keeps the
// lathe silhouettes smooth; `sharp()` duplicates a point so LatheGeometry's
// own meridian normals keep a crisp crease there (chamfers, rims).
// ---------------------------------------------------------------------------

class Profile {
  constructor(x, y) {
    this.pts = [[x, y]];
  }

  get last() {
    return this.pts[this.pts.length - 1];
  }

  to(x, y) {
    this.pts.push([x, y]);
    return this;
  }

  sharp() {
    const [x, y] = this.last;
    this.pts.push([x, y]);
    return this;
  }

  quad(cx, cy, x, y, n = 6) {
    const [x0, y0] = this.last;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const m = 1 - t;
      this.pts.push([m * m * x0 + 2 * m * t * cx + t * t * x, m * m * y0 + 2 * m * t * cy + t * t * y]);
    }
    return this;
  }

  cubic(c1x, c1y, c2x, c2y, x, y, n = 10) {
    const [x0, y0] = this.last;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const m = 1 - t;
      const a = m * m * m;
      const b = 3 * m * m * t;
      const c = 3 * m * t * t;
      const d = t * t * t;
      this.pts.push([a * x0 + b * c1x + c * c2x + d * x, a * y0 + b * c1y + c * c2y + d * y]);
    }
    return this;
  }

  /** Arc around (cx, cy); assumes the current point already sits at angle a0. */
  arc(cx, cy, r, a0, a1, n = 10) {
    for (let i = 1; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      this.pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return this;
  }
}

/**
 * Thin a turned profile (Douglas-Peucker) without moving the silhouette by more than `tol`.
 * Runs are split at `sharp()` creases (duplicated points), which are always kept.
 */
function simplifyProfile(pts, tol = PROFILE_TOLERANCE) {
  const keepRun = (run) => {
    if (run.length <= 2) return run;
    const keep = new Uint8Array(run.length);
    keep[0] = keep[run.length - 1] = 1;
    const stack = [[0, run.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = run[a];
      const [bx, by] = run[b];
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy) || 1e-12;
      let worst = -1;
      let worstD = tol;
      for (let i = a + 1; i < b; i++) {
        const d = Math.abs((run[i][0] - ax) * dy - (run[i][1] - ay) * dx) / len;
        if (d > worstD) {
          worstD = d;
          worst = i;
        }
      }
      if (worst > 0) {
        keep[worst] = 1;
        stack.push([a, worst], [worst, b]);
      }
    }
    return run.filter((_, i) => keep[i]);
  };
  const out = [];
  let run = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[i - 1];
    if (p[0] === q[0] && p[1] === q[1]) {
      // crease: close the current run, keep the duplicate, start a new run at the crease
      out.push(...keepRun(run));
      run = [p];
      continue;
    }
    run.push(p);
  }
  out.push(...keepRun(run));
  return out;
}

function turnedFoot(R) {
  return new Profile(0, 0.02)
    .to(R - 0.035, 0.02).sharp()
    .to(R - 0.009, 0.038).sharp()
    .to(R - 0.009, 0.06).sharp()
    .to(R - 0.026, 0.068).sharp()
    .quad(R, 0.076, R, 0.106, 3)
    .quad(R, 0.15, R - 0.061, 0.157, 5)
    .to(R - 0.076, 0.158).sharp()
    .to(R - 0.076, 0.203).sharp()
    .to(R - 0.066, 0.208)
    .quad(R - 0.044, 0.231, R - 0.077, 0.247, 4)
    .cubic(R - 0.087, 0.285, R - 0.135, 0.288, R - 0.149, 0.329, 5)
    .to(R - 0.149, 0.343).sharp()
    .to(R - 0.162, 0.355).sharp();
}

// The two rows at a sharp turn carry independent normals. Omit the zero-area
// quads between them, and use a single fan with axial normals at each pole.
function turnedLathe(profile, segments = LATHE_SEGMENTS) {
  const pts = simplifyProfile(profile.pts);
  const rows = pts.length;
  const geo = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r < 1e-6 ? 0 : r, y)), segments);
  const { normal, uv } = geo.attributes;
  const length = [0];
  for (let j = 1; j < rows; j++) {
    length.push(length[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
  }
  const indices = [];
  for (let j = 0; j < rows; j++) {
    const r = pts[j][0];
    let v = 0.05 + 0.85 * length[j] / length[rows - 1];
    if (j < 2) v *= smoothstep(0, 0.11, r);
    if (j > rows / 2) v += (1 - v) * smoothstep(0.10, 0, r);
    for (let i = 0; i <= segments; i++) {
      const a = i * rows + j;
      const b = a + rows;
      uv.setY(a, v);
      if (r < 1e-6) normal.setXYZ(a, 0, j === 0 ? -1 : 1, 0);
      if (i === segments || j === rows - 1 || length[j] === length[j + 1]) continue;
      if (r >= 1e-6) indices.push(a, b, a + 1);
      if (pts[j + 1][0] >= 1e-6) indices.push(b + 1, a + 1, b);
    }
  }
  geo.setIndex(indices);
  geo.normalizeNormals();
  return geo;
}

// A rolled lip above an undercut saucer. The neck has room for a fine metal fillet.
function collar(profile, y, radius, neck) {
  return profile.to(neck, y - 0.045)
    .quad(neck, y - 0.016, radius - 0.035, y)
    .quad(radius + 0.028, y + 0.028, radius - 0.013, y + 0.059)
    .quad(radius - 0.032, y + 0.067, neck + 0.012, y + 0.081)
    .to(neck + 0.012, y + 0.115).sharp()
    .to(radius - 0.09, y + 0.119)
    .quad(radius - 0.03, y + 0.14, radius - 0.079, y + 0.163)
    .quad(neck - 0.023, y + 0.175, neck - 0.021, y + 0.208);
}

// Indexed carving grid. Ring samples wrap directly to the first column so
// computed normals stay continuous under raking light.
function carving(rows, columns, point, wrap = true, flip = false) {
  const vertices = [];
  const indices = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      vertices.push(...point(j, i / (wrap ? columns : columns - 1)));
      if (!j || (!wrap && i === columns - 1)) continue;
      const a = (j - 1) * columns + i;
      const b = (j - 1) * columns + (i + 1) % columns;
      indices.push(a, b, a + columns, b + columns, a + columns, b);
    }
  }
  if (wrap) {
    // Close tips even when seen from directly overhead.
    const start = (rows - 1) * columns;
    const center = vertices.length / 3;
    vertices.push(0, 0, 0);
    for (let i = 0; i < columns; i++) {
      for (let k = 0; k < 3; k++) vertices[3 * center + k] += vertices[3 * (start + i) + k] / columns;
      indices.push(center, start + i, start + (i + 1) % columns);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(flip ? indices.reverse() : indices);
  geo.computeVertexNormals();
  return applyPlanarWoodUVs(geo);
}

function applyPlanarWoodUVs(geo) {
  const pos = geo.attributes.position;
  const uv = [];
  for (let i = 0; i < pos.count; i++) {
    uv.push(0.5 + 0.56 * pos.getZ(i) + 0.32 * pos.getX(i), 0.09 + pos.getY(i) * 0.25);
  }
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}

// [height, back, breast, half width]. The breast rolls in sharply under
// the jaw while the higher sections carry the poll forward over the chest.
const neckSections = [
  [0.78, -0.29, 0.26, 0.253], [0.855, -0.337, 0.302, 0.291],
  [0.96, -0.368, 0.309, 0.28], [1.095, -0.393, 0.31, 0.265],
  [1.22, -0.402, 0.29, 0.25], [1.34, -0.397, 0.238, 0.226],
  [1.46, -0.379, 0.152, 0.202], [1.52, -0.36, 0.097, 0.193],
  [1.59, -0.338, 0.088, 0.186], [1.72, -0.296, 0.141, 0.181],
  [1.84, -0.235, 0.167, 0.171], [1.95, -0.148, 0.164, 0.161],
  [2.036, -0.054, 0.153, 0.119], [2.082, 0.047, 0.114, 0.053]
];

function neckPoint(y, phi) {
  const height = Math.min(y, neckSections.at(-1)[0]);
  const i = Math.max(1, neckSections.findIndex((section) => section[0] >= height));
  const a = neckSections[i - 1];
  const b = neckSections[i];
  const t = (height - a[0]) / (b[0] - a[0]);
  const mix = (j) => a[j] + t * (b[j] - a[j]);
  const back = mix(1);
  const front = mix(2);
  const c = Math.cos(phi);
  const muscle = 1 + 0.07 * Math.sin(4 * phi) ** 2 * smoothstep(1.91, 1.4, y);
  return [mix(3) * Math.sin(phi) * muscle, y, back + (front - back) * (1 + c) / 2];
}

function carveKnight(body, eye, slot) {
  body.push(carving(neckSections.length, 24, (j, u) => neckPoint(neckSections[j][0], u * TAU)));

  // From poll to lip. Each cross section is tilted along the bridge, with
  // broad cheek planes, a pinched nasal passage and a widening soft muzzle.
  const skull = [
    // centre Z, centre Y, lateral radius, vertical radius, forward rake
    [-0.117, 1.895, 0.071, 0.09, 0.008],
    [-0.047, 1.868, 0.153, 0.198, 0.024],
    [0.006, 1.851, 0.186, 0.253, 0.032],
    [0.083, 1.84, 0.212, 0.294, 0.039],
    [0.145, 1.832, 0.222, 0.298, 0.041],
    [0.214, 1.827, 0.205, 0.268, 0.048],
    [0.257, 1.82, 0.182, 0.239, 0.058],
    [0.32, 1.81, 0.157, 0.202, 0.065],
    [0.416, 1.765, 0.128, 0.157, 0.065],
    [0.507, 1.694, 0.117, 0.139, 0.068],
    [0.559, 1.637, 0.134, 0.145, 0.066],
    [0.602, 1.602, 0.147, 0.137, 0.059],
    [0.645, 1.575, 0.131, 0.118, 0.053],
    [0.68, 1.56, 0.101, 0.083, 0.047],
    [0.699, 1.55, 0.069, 0.054, 0.037],
    [0.709, 1.547, 0.017, 0.013, 0.011],
    [0.702, 1.547, 0.001, 0.001, 0]
  ];
  // Interpolate the sections for continuous relief over the eye sockets,
  // nasal wings and the lips. Mouth inlay follows the same surface.
  const skullPoint = (row, a) => {
    const i = Math.min(skull.length - 2, Math.floor(row));
    const t = row - i;
    const [z, y, w, h, tilt] = skull[i].map((v, k) => v + (skull[i + 1][k] - v) * t);
    const c = Math.cos(a);
    const plane = 1 + 0.055 * Math.sin(2 * a) ** 2;
    const bulge = (cz, cc, dz, dc) => Math.exp(-(((z - cz) / dz) ** 2 + ((c - cc) / dc) ** 2));
    const socket = bulge(0.246, 0.46, 0.047, 0.167);
    const brow = bulge(0.241, 0.659, 0.091, 0.124);
    const cheek = bulge(0.133, -0.349, 0.089, 0.373);
    const wing = bulge(0.602, 0.37, 0.056, 0.42);
    const nostril = bulge(0.611, 0.421, 0.032, 0.248);
    const x = Math.sin(a) * (w * plane - 0.022 * socket + 0.044 * brow + 0.028 * cheek
      + 0.028 * wing - 0.031 * nostril);
    return [x, y + h * c, z + tilt * c];
  };
  body.push(carving(2 * skull.length - 1, 40, (j, u) => skullPoint(j / 2, u * TAU), true, true));

  // The central ridge crosses the crest. Splayed locks overlap it and taper
  // down the sides of the neck, with their roots buried in the carving.
  const crest = [0.825, 0.95, 1.13, 1.32, 1.49, 1.65, 1.81, 1.94, 2.036, 2.078];
  body.push(carving(crest.length, 12, (j, u) => {
    const y = crest[j];
    const [, , back] = neckPoint(y, Math.PI);
    const t = j / (crest.length - 1);
    const a = TAU * u;
    const s = (0.54 + 0.46 * Math.sin(t * Math.PI)) * (j ? 1 : 0.1);
    return [s * 0.119 * Math.sin(a), y + t ** 3 * (0.054 - 0.037 * Math.cos(a)), back + 0.015 + s * 0.085 * Math.cos(a) + 0.04 * t ** 8];
  }));
  for (const side of [-1, 1]) {
    for (let i = 0; i < 10; i++) {
      const root = 1.01 + 0.11 * i;
      body.push(carving(8, 7, (j, u) => {
        const t = j / 7;
        const fall = 0.135 * t + 0.094 * t * t;
        const width = (0.075 - 0.059 * t ** 3) * (2 * u - 1);
        const y = root + width - fall;
        const phi = Math.PI - 1.36 * t;
        const [x, , z] = neckPoint(y, phi);
        const rib = Math.sin(Math.PI * u) * (1 - t ** 4);
        const relief = 0.009 + rib * 0.039 - 0.019 * t ** 5;
        return [side * (x + (0.037 + relief) * (1 - t) + relief * t),
          y + 0.033 * rib * (i / 9) ** 3, z - (1 - t) ** 2 * (0.016 + relief * 0.77)];
      }, false, side < 0));
    }

    // Fold the front half of each ear back into a concave concha.
    const ear = [
      [2.031, 0.087, 0.082, 0.052], [2.108, 0.093, 0.069, 0.067],
      [2.184, 0.115, 0.063, 0.057], [2.255, 0.142, 0.05, 0.041],
      [2.32, 0.166, 0.024, 0.025], [2.35, 0.176, 0.002, 0.002]
    ];
    body.push(carving(ear.length, 16, (j, u) => {
      const [y, x, w, h] = ear[j];
      const a = u * TAU;
      const facing = Math.cos(a);
      const cup = Math.max(0, facing) ** 4 * Math.sin(Math.PI * j / 5);
      const z = h * (facing - 1.28 * cup);
      return [side * (x + w * Math.sin(a) + 0.32 * z), y, 0.075 + 0.15 * (y - 2.1) + z];
    }, true, side < 0));

    const iris = new THREE.SphereGeometry(1, 12, 8)
      .scale(0.032, 0.036, 0.048).rotateX(0.34).rotateY(-0.37 * side)
      .translate(0.152 * side, 1.941, 0.272);
    eye.push(iris);
    slot.push(carving(5, 12, (j, u) => {
      const r = 1 - 0.214 * j;
      const [x, y, z] = skullPoint(11.2 + 0.74 * Math.sin(u * TAU) * r, 1.14 + 0.227 * Math.cos(u * TAU) * r);
      return [side * (x + 0.006), y, z];
    }, true, side > 0));
    slot.push(carving(11, 3, (j, u) => {
      const t = j / 10;
      const [x, y, z] = skullPoint(10.15 + 3.28 * t, 2.00 + 0.04 * t + (u - 0.5) * 0.14);
      return [side * (x + 0.003), y, z];
    }, false, side > 0));
  }
}

// Clip a saw kerf into the mitre. Keep both cheeks and the wood behind
// the end of the cut, then close the three exposed faces with dark end grain.
function cutMitre(geo, body, slot) {
  const { position, normal, uv } = geo.attributes;
  const half = 0.044;
  const across = (v) => v[1] - 2.05 - 0.95 * (v[0] + 0.073);
  const along = (v) => v[0] + 0.073 + 0.95 * (v[1] - 2.05);
  const clip = (poly, distance) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const da = distance(a);
      const db = distance(b);
      if (da >= 0) out.push(a);
      if (da * db < 0) out.push(a.map((v, k) => v + (b[k] - v) * da / (da - db)));
    }
    return out;
  };
  const shell = [];
  const cut = [];
  const fan = (poly, target) => {
    for (let j = 2; j < poly.length; j++) target.push(poly[0], poly[j - 1], poly[j]);
  };
  const vertices = Array.from({ length: position.count }, (_, i) => [
    position.getX(i), position.getY(i), position.getZ(i),
    normal.getX(i), normal.getY(i), normal.getZ(i), uv.getX(i), uv.getY(i)
  ]);
  const index = geo.index.array;
  for (let i = 0; i < index.length; i += 3) {
    const tri = [vertices[index[i]], vertices[index[i + 1]], vertices[index[i + 2]]];
    if (tri.every((v) => across(v) < -half) || tri.every((v) => across(v) > half)) {
      shell.push(...tri);
      continue;
    }
    fan(clip(tri, (v) => across(v) - half), shell);
    fan(clip(tri, (v) => -half - across(v)), shell);
    const middle = clip(clip(tri, (v) => across(v) + half), (v) => half - across(v));
    fan(clip(middle, (v) => -along(v)), shell);
    cut.push(...clip(middle, along));
  }
  const faces = [];
  for (const [distance, axis, sign] of [
    [(v) => across(v) - half, along, 1], [(v) => across(v) + half, along, -1], [along, across, 1]
  ]) {
    const points = new Map();
    for (const v of cut) {
      if (Math.abs(distance(v)) < 1e-6) points.set(v.slice(0, 3).map((x) => Math.round(x * 1e6)).join(), v);
    }
    const rim = [...points.values()];
    const center = rim.reduce((s, v) => s + axis(v), 0) / rim.length;
    const angle = (v) => Math.atan2(v[2], axis(v) - center);
    rim.sort((a, b) => sign * (angle(a) - angle(b)));
    fan(rim, faces);
  }
  const surface = (list) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((v) => v.slice(0, 3)), 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(list.flatMap((v) => v.slice(3, 6)), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(list.flatMap((v) => v.slice(6)), 2));
    return g;
  };
  const outer = mergeVertices(surface(shell), 1e-6);
  outer.normalizeNormals();
  body.push(outer);
  const walls = surface(faces);
  walls.computeVertexNormals();
  slot.push(mergeVertices(walls));
}

/** One crisp beveled merlon: an annular sector centred on +X, y 0..height. */
function createMerlonGeometry(rIn, rOut, halfAngle, height) {
  const bevel = 0.012;
  const a = halfAngle;
  const ri = rIn + bevel;
  const ro = rOut - bevel;
  const s = new THREE.Shape();
  s.absarc(0, 0, ro, -a, a, false);
  s.absarc(0, 0, ri, a, -a, true);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: height - bevel * 2,
    curveSegments: 3,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2
  });
  geo.translate(0, 0, bevel);
  geo.rotateX(-Math.PI / 2);
  return mergeVertices(applyPlanarWoodUVs(geo));
}

/**
 * Lathe-like surface whose profile varies with the angle phi (rows bottom→top
 * on the outside, over the rounded lip, back down the inside). Seam normals
 * are averaged so the wrap is invisible.
 */
function createVaryingLathe(rowsAt, segments) {
  const rows0 = rowsAt(0);
  const rows = rows0.length;
  const positions = [];
  const uvs = [];
  for (let i = 0; i <= segments; i++) {
    const phi = (i / segments) * Math.PI * 2;
    const prof = rowsAt(phi);
    for (let j = 0; j < rows; j++) {
      const [r, y] = prof[j];
      positions.push(r * Math.sin(phi), y, r * Math.cos(phi));
      uvs.push(i / segments, 0.6 + (0.28 * j) / (rows - 1));
    }
  }
  const indices = [];
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j;
      const b = a + rows;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, b, d, c, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal;
  for (let j = 0; j < rows; j++) {
    const p = j;
    const q = segments * rows + j;
    const nx = nrm.getX(p) + nrm.getX(q);
    const ny = nrm.getY(p) + nrm.getY(q);
    const nz = nrm.getZ(p) + nrm.getZ(q);
    const len = Math.hypot(nx, ny, nz) || 1;
    nrm.setXYZ(p, nx / len, ny / len, nz / len);
    nrm.setXYZ(q, nx / len, ny / len, nz / len);
  }
  return geo;
}

function coronet() {
  return createVaryingLathe((phi) => {
    const peak = 1 - Math.abs(Math.sin(4 * phi)) ** 0.78;
    const r = 0.365 + 0.074 * peak;
    const y = 2.505 + 0.189 * peak;
    return [
      [0.301, 2.322], [0.317, 2.373], [0.348 + 0.025 * peak, 2.427 + 0.059 * peak],
      [r - 0.003, y - 0.038], [r, y - 0.011], [r - 0.008, y],
      [r - 0.023, y + 0.003], [r - 0.037, y - 0.009], [r - 0.043, y - 0.041],
      [0.285, 2.401], [0.267, 2.322]
    ];
  }, 80);
}

function cross() {
  const shape = new THREE.Shape();
  const right = [
    [0.076, 0], [0.076, 0.037], [0.054, 0.051], [0.04, 0.146],
    [0.094, 0.146], [0.151, 0.124], [0.169, 0.124], [0.169, 0.258],
    [0.151, 0.258], [0.094, 0.235], [0.041, 0.235], [0.041, 0.284],
    [0.068, 0.339], [0.068, 0.355]
  ];
  shape.moveTo(...right[0]);
  for (const p of right.slice(1)) shape.lineTo(...p);
  for (const [x, y] of right.reverse()) shape.lineTo(-x, y);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.075, bevelThickness: 0.013, bevelSize: 0.009, bevelSegments: 2
  });
  geo.translate(0, 2.836, -0.0375);
  return mergeVertices(applyPlanarWoodUVs(geo));
}

function materialsForSide(white) {
  const textures = createWoodTextures(white ? {
    base: 0xf3dfb8, grain: 0xc08b50, pore: 0xa17648, fleck: 0xfff5df,
    seed: 1101, width: 512, stripes: 16, contrast: 0.41, poreAmt: 0.28, turned: true
  } : {
    base: 0x302d30, grain: 0x513a32, pore: 0x17141a, fleck: 0x6e5042,
    seed: 3307, width: 512, stripes: 14, contrast: 0.62, poreAmt: 0.57, turned: true
  });
  // Fine circumferential brushing in the lathe's V direction.
  const brush = new Uint8Array(256 * 4);
  for (let i = 0; i < brush.length; i += 4) {
    brush[i + 1] = 191 + 32 * Math.sin(i * 4.38) + 25 * Math.cos(i * 1.7);
    brush[i + 3] = 255;
  }
  const roughnessMap = new THREE.DataTexture(brush, 1, 256);
  roughnessMap.needsUpdate = true;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.generateMipmaps = true;
  return {
    body: new THREE.MeshPhysicalMaterial({
      ...textures, roughness: white ? 0.46 : 0.39, normalScale: new THREE.Vector2(0.38, 0.38),
      clearcoat: white ? 0.48 : 0.64, clearcoatRoughness: 0.18, specularColor: 0xffe9cb
    }),
    accent: new THREE.MeshStandardMaterial({
      color: white ? 0xe2ae56 : 0xcc4934, roughness: white ? 0.37 : 0.41,
      emissive: white ? 0x211200 : 0x410904,
      metalness: white ? 0.82 : 0.75, roughnessMap
    }),
    eye: new THREE.MeshPhysicalMaterial({
      color: white ? 0x361b0e : 0x100907, roughness: 0.22, clearcoat: 0.92, clearcoatRoughness: 0.09
    }),
    slot: new THREE.MeshStandardMaterial({ color: white ? 0x60391f : 0x100a09, roughness: 0.84 })
  };
}

export const FOOT_R = { p: 0.47, r: 0.55, n: 0.53, b: 0.51, q: 0.57, k: 0.59 };

function buildPiece(type) {
  const R = FOOT_R[type];
  const foot = turnedFoot(R);
  const body = [];
  const accent = [];
  const eye = [];
  const slot = [];
  const felt = new THREE.CylinderGeometry(R - 0.036, R - 0.045, 0.02, LATHE_SEGMENTS).translate(0, 0.01, 0);
  const bead = (y, r, t) => {
    accent.push(new THREE.TorusGeometry(r, t, 6, LATHE_SEGMENTS).rotateX(Math.PI / 2).translate(0, y, 0));
  };
  // Flush metal fillet on the plinth, with two raised rolled edges.
  accent.push(turnedLathe(new Profile(R - 0.077, 0.158)
    .to(R - 0.066, 0.162).to(R - 0.063, 0.169)
    .to(R - 0.067, 0.175).to(R - 0.067, 0.187)
    .to(R - 0.063, 0.192).to(R - 0.067, 0.203).to(R - 0.077, 0.204)));

  if (type === 'p') {
    const stem = foot.cubic(0.247, 0.37, 0.159, 0.607, 0.156, 0.889);
    const pawn = collar(stem, 0.94, 0.297, 0.157)
      .quad(0.136, 1.166, 0.312 * Math.cos(-1.08), 1.488 + 0.312 * Math.sin(-1.08))
      .arc(0, 1.488, 0.312, -1.08, Math.PI / 2, 22);
    body.push(turnedLathe(pawn));
    bead(1.038, 0.183, 0.019);
  }
  if (type === 'n') {
    body.push(turnedLathe(foot
      .quad(0.287, 0.405, 0.276, 0.586)
      .quad(0.27, 0.655, 0.316, 0.68)
      .quad(0.376, 0.699, 0.337, 0.731)
      .to(0.322, 0.746).to(0.322, 0.778)
      .quad(0.376, 0.786, 0.373, 0.818)
      .to(0.346, 0.853).sharp().to(0, 0.853)));
    bead(0.762, 0.325, 0.018);
    carveKnight(body, eye, slot);
  }
  if (type === 'r') {
    body.push(turnedLathe(foot
      .quad(0.334, 0.394, 0.325, 0.519)
      .cubic(0.296, 0.85, 0.28, 1.318, 0.289, 1.477)
      .to(0.312, 1.493).sharp().to(0.312, 1.517).sharp()
      .quad(0.4, 1.538, 0.37, 1.58)
      .to(0.321, 1.603).to(0.321, 1.651)
      .cubic(0.328, 1.741, 0.438, 1.73, 0.45, 1.798)
      .to(0.45, 1.822).sharp().to(0.433, 1.838).sharp()
      .to(0.433, 1.933).sharp().to(0.454, 1.948)
      .to(0.454, 1.969).to(0.441, 1.985).sharp()
      .to(0.301, 1.985).sharp().to(0.29, 1.974)
      .to(0.29, 1.892).sharp().to(0.273, 1.874).sharp()
      .to(0.24, 1.874).sharp().to(0.226, 1.857).sharp().to(0, 1.857)));
    bead(1.631, 0.325, 0.019);
    bead(1.862, 0.432, 0.009);
    bead(1.909, 0.432, 0.009);
    const merlon = createMerlonGeometry(0.296, 0.449, 0.32, 0.223);
    for (let i = 0; i < 6; i++) {
      body.push(merlon.clone().rotateY((i + 0.5) * Math.PI / 3).translate(0, 1.977, 0));
    }
  }
  if (type === 'b') {
    const stem = foot.cubic(0.244, 0.46, 0.162, 1.196, 0.177, 1.418);
    const bishop = collar(stem, 1.478, 0.349, 0.176)
      .cubic(0.152, 1.757, 0.306, 1.772, 0.306, 1.982, 12)
      .cubic(0.306, 2.16, 0.196, 2.329, 0.066, 2.433, 12)
      .quad(0.043, 2.45, 0.043, 2.479)
      .cubic(0.043, 2.5, 0.079, 2.515, 0.079, 2.561)
      .quad(0.079, 2.627, 0, 2.65);
    cutMitre(turnedLathe(bishop), body, slot);
    bead(1.576, 0.205, 0.021);
    bead(2.47, 0.05, 0.015);
  }
  if (type === 'q') {
    const stem = foot.cubic(0.271, 0.46, 0.184, 1.349, 0.196, 1.666);
    body.push(turnedLathe(collar(stem, 1.717, 0.379, 0.198)
      .cubic(0.171, 2.079, 0.232, 2.222, 0.299, 2.301)
      .to(0.307, 2.346).sharp().to(0.247, 2.346)
      .quad(0.229, 2.397, 0.217, 2.457)
      .cubic(0.2, 2.583, 0.082, 2.599, 0.063, 2.663)
      .to(0.063, 2.711)
      .arc(0, 2.794, 0.106, -0.9, Math.PI / 2, 13)));
    body.push(coronet());
    bead(1.815, 0.226, 0.02);
    bead(2.321, 0.301, 0.018);
    bead(2.688, 0.069, 0.018);
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8;
      accent.push(new THREE.SphereGeometry(0.038, 10, 8)
        .translate(Math.sin(a) * 0.418, 2.709, Math.cos(a) * 0.418));
    }
  }
  if (type === 'k') {
    const stem = foot.cubic(0.283, 0.465, 0.2, 1.548, 0.215, 1.93);
    body.push(turnedLathe(collar(stem, 1.987, 0.396, 0.216)
      .cubic(0.189, 2.306, 0.258, 2.423, 0.375, 2.507)
      .quad(0.413, 2.529, 0.391, 2.559)
      .to(0.398, 2.617).sharp()
      .quad(0.478, 2.658, 0.422, 2.704)
      .quad(0.396, 2.721, 0.329, 2.703)
      .to(0.303, 2.686).sharp()
      .cubic(0.278, 2.778, 0.16, 2.801, 0.122, 2.811)
      .quad(0.102, 2.839, 0.086, 2.852)
      .to(0, 2.852)));
    body.push(cross());
    bead(2.085, 0.244, 0.021);
    bead(2.562, 0.395, 0.012);
    bead(2.612, 0.402, 0.012);
    bead(2.824, 0.111, 0.017);
    for (const side of [-1, 1]) {
      accent.push(mergeVertices(new THREE.OctahedronGeometry(0.043).scale(1, 1.1, 0.41).translate(0, 3.027, side * 0.05)));
    }
  }
  const merge = (parts) => {
    if (!parts.length) return null;
    const merged = mergeGeometries(parts);
    for (const p of parts) p.dispose();
    merged.userData.disposable = false;
    return merged;
  };
  felt.userData.disposable = false;
  return { felt, body: merge(body), accent: merge(accent), eye: merge(eye), slot: merge(slot) };
}

function initSharedAssets() {
  if (!sharedAssets) {
    const felt = new THREE.MeshStandardMaterial({ color: 0x153e2d, roughness: 0.99 });
    sharedAssets = {
      w: { ...materialsForSide(true), felt }, b: { ...materialsForSide(false), felt },
      pieces: Object.fromEntries(Object.keys(FOOT_R).map((type) => [type, buildPiece(type)]))
    };
  }
  return sharedAssets;
}

// The dissolve effect depends on the first two children being felt and body.
export function createPieceMesh(type, color) {
  const assets = initSharedAssets();
  const parts = assets.pieces[type] || assets.pieces.p;
  const materials = color === 'w' ? assets.w : assets.b;
  const group = new THREE.Group();
  group.userData.pieceType = type;
  group.userData.pieceColor = color;
  for (const [name, geo] of Object.entries(parts)) {
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, materials[name]);
    // Full piece silhouette (including crown, cross, merlons, knight head) lives in `body`;
    // skipping shadow casts for thin accent rings/beads halves piece shadow-map draw calls.
    mesh.castShadow = name === 'body';
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  applyWindowLight(group);
  return group;
}

/**
 * Create a high-detail 3D weapon for a dueling chess piece (delegates to weaponModels.js).
 * Points along +Z, returns { group, muzzleOffset, barrelSpinGroup, laserMesh, chargeCore }.
 * Geometries/materials are cached and shared (`geometry.userData.disposable === false`); only
 * `chargeCore.material` and `laserMesh.material` are per-instance and owned by the caller.
 */
export function createWeaponMesh(type, color) {
  return createWeaponModel(type, color);
}
