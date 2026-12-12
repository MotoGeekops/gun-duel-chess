/**
 * Shared, asset-free duel visuals. Local +Z is forward. All dimensions are in
 * projectile radii, with one pivot for every material in a given model.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const PROJECTILE_KINDS = Object.freeze(['bullet', 'rocket', 'grenade', 'mortar', 'plasma']);

const TAU = Math.PI * 2;
const BRASS = 0xffc25c;
const COPPER = 0xe5824a;
const STEEL = 0x667284;
const GRAPHITE = 0x303849;
const OLIVE = 0x89934c;
const GLOW_GAIN = 2.2;

// Store local paint colours in the vertices so trim, bevels and recessed
// surfaces can share a draw even when their colours are very different.
function paint(geo, hex) {
  const color = new THREE.Color(hex);
  const colors = new Float32Array(geo.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

// Each profile is a list of [z, radius] pairs. Split at sharp creases and
// use separate flat end caps to avoid collapsed triangles at the poles.
function shell(hex, profile, sides = 12) {
  const points = profile.map(([z, r]) => new THREE.Vector2(r, z));
  return paint(new THREE.LatheGeometry(points, sides).rotateX(Math.PI / 2), hex);
}

function cap(hex, z, radius, facing, sides = 12) {
  const geo = new THREE.CircleGeometry(radius, sides);
  if (facing < 0) geo.rotateX(Math.PI);
  return paint(geo.translate(0, 0, z), hex);
}

function fins(count, root, span, width, z, length, sweep) {
  return Array.from({ length: count }, (_, i) => {
    const geo = new THREE.BoxGeometry(span, width, length);
    const pos = geo.attributes.position;
    for (let j = 0; j < pos.count; j++) {
      if (pos.getX(j) > 0) pos.setZ(j, pos.getZ(j) * 0.56 - sweep);
    }
    geo.computeVertexNormals();
    geo.translate(root + span / 2, 0, z).rotateZ(i * TAU / count);
    return paint(geo, i % 2 ? STEEL : 0x909db0);
  });
}

function bucket(role, mat, parts) {
  const geo = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  geo.userData.disposable = false;
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  mat.userData.disposable = false;
  return { geo, mat, role, tintable: role === 'glow' };
}

function glow(hex, parts) {
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  mat.color.setHex(hex).multiplyScalar(GLOW_GAIN);
  return bucket('glow', mat, parts);
}

function bullet(body) {
  return {
    baseScale: [0.88, 0.88, 1],
    buckets: [
      bucket('body', body, [
        shell(COPPER, [[-1.57, 0.55], [-1.34, 0.83], [-1.06, 0.96]]),
        shell(BRASS, [[-1.06, 0.96], [-1, 1], [-0.74, 1], [-0.69, 0.96]]),
        shell(COPPER, [[-0.69, 0.96], [0.38, 0.96], [0.94, 0.78], [1.52, 0.43], [1.87, 0.13]]),
        cap(BRASS, 1.87, 0.13, 1)
      ]),
      glow(0xffdf78, [
        shell(0xffffff, [[-1.87, 0.31], [-1.57, 0.55]]),
        cap(0xffffff, -1.87, 0.31, -1)
      ])
    ]
  };
}

function rocket(body, accent) {
  return {
    baseScale: [1.04, 1.04, 1.08],
    buckets: [
      bucket('body', body, [
        // The lip turns back into a dark well around the glowing centre.
        shell(GRAPHITE, [[-2.56, 0.32], [-2.8, 0.4], [-2.8, 0.54], [-2.48, 0.45]]),
        shell(STEEL, [[-2.34, 0.45], [-1.16, 0.42], [-0.98, 0.54]]),
        ...fins(4, 0.38, 0.64, 0.11, -1.97, 1.35, 0.32),
        shell(OLIVE, [[-0.98, 0.54], [-0.5, 0.84], [-0.39, 0.88], [0.66, 0.88]]),
        shell(OLIVE, [[0.9, 0.86], [1.47, 0.74], [2.04, 0.51], [2.56, 0.19]])
      ]),
      bucket('accent', accent, [
        shell(BRASS, [[0.66, 0.88], [0.7, 0.91], [0.86, 0.91], [0.9, 0.86]]),
        shell(0xffaa65, [[2.56, 0.19], [2.73, 0.15], [2.8, 0.075]]),
        cap(BRASS, 2.8, 0.075, 1)
      ]),
      glow(0xff733e, [
        cap(0xffffff, -2.56, 0.32, -1),
        shell(0xffffff, [[-2.48, 0.45], [-2.34, 0.45]])
      ])
    ]
  };
}

function grenade(body, accent) {
  const profile = [[-1.28, 0.54], [-0.79, 0.91], [-0.2, 1], [0.37, 0.94], [0.84, 0.58]];
  const backing = profile.map(([z, r]) => [z, r - 0.08]);
  const octagon = (hex, points) => shell(hex, points, 8).rotateZ(Math.PI / 8);
  const panels = [
    octagon(0x273124, backing),
    cap(GRAPHITE, -1.28, 0.46, -1, 8).rotateZ(Math.PI / 8)
  ];
  // Shape a row of eight trapezoids around each section. The dark backing
  // shows through both the horizontal and vertical gaps, even in silhouette.
  for (let row = 1; row < profile.length; row++) {
    const [z0, r0] = profile[row - 1];
    const [z1, r1] = profile[row];
    for (let i = 0; i < 8; i++) {
      const tile = new THREE.BoxGeometry();
      const pos = tile.attributes.position;
      for (let j = 0; j < pos.count; j++) {
        const top = pos.getZ(j) > 0;
        const radius = (top ? r1 : r0) - (pos.getX(j) < 0 ? 0.16 : 0);
        const angle = Math.sign(pos.getY(j)) * 0.35;
        pos.setXYZ(j, radius * Math.cos(angle), radius * Math.sin(angle), top ? z1 - 0.03 : z0 + 0.03);
      }
      tile.computeVertexNormals();
      panels.push(paint(tile.rotateZ(i * TAU / 8), row % 2 ? 0x768645 : OLIVE));
    }
  }

  const lever = (length, tilt, x, z) => paint(
    new THREE.BoxGeometry(0.13, 0.32, length).rotateY(tilt).translate(x, 0, z), 0xc5cdd3
  );
  return {
    baseScale: [1, 1, 0.95],
    buckets: [
      bucket('body', body, panels),
      bucket('accent', accent, [
        octagon(STEEL, [[0.84, 0.5], [0.84, 0.59], [0.91, 0.59], [1, 0.37]]),
        octagon(GRAPHITE, [[1.14, 0.37], [1.26, 0.34]]),
        cap(STEEL, 1.26, 0.34, 1, 8).rotateZ(Math.PI / 8),
        lever(0.92, Math.PI / 2, 0.17, 1.3),
        lever(0.84, -0.54, 0.81, 0.96),
        lever(0.86, -0.06, 1.04, 0.21),
        paint(new THREE.TorusGeometry(0.3, 0.057, 4, 10)
          .rotateX(Math.PI / 2).translate(-0.61, 0, 1.07), 0xe3d1ad)
      ]),
      glow(0xff782e, [octagon(0xffffff, [[1, 0.37], [1.14, 0.37]])])
    ]
  };
}

function mortar(body, accent) {
  return {
    baseScale: [1, 1, 1.04],
    buckets: [
      bucket('body', body, [
        shell(GRAPHITE, [[-2.18, 0.33], [-2.02, 0.27], [-1.16, 0.33]]),
        ...fins(6, 0.23, 0.56, 0.095, -1.69, 0.94, 0.18),
        shell(0x607485, [[-1.16, 0.33], [-0.8, 0.56], [-0.28, 0.85], [0.12, 0.97]]),
        shell(STEEL, [[0.39, 0.99], [0.82, 0.96], [1.26, 0.81], [1.62, 0.54], [1.77, 0.34]])
      ]),
      bucket('accent', accent, [
        shell(COPPER, [[0.12, 0.97], [0.16, 1.02], [0.35, 1.02], [0.39, 0.99]]),
        shell(BRASS, [[1.77, 0.34], [1.87, 0.34], [2.12, 0.2], [2.18, 0.12]]),
        cap(0xffecb2, 2.18, 0.12, 1)
      ]),
      glow(0xff9348, [cap(0xffffff, -2.18, 0.33, -1)])
    ]
  };
}

function plasma(accent) {
  const rings = [];
  for (let i = 0; i < 3; i++) {
    const radius = 0.74 + 0.14 * i;
    const tilt = new THREE.Euler(0.44 + i * 0.64, i * 0.33, i * TAU / 3, 'ZXY');
    rings.push(paint(new THREE.TorusGeometry(radius, 0.055, 4, 20).applyMatrix4(
      new THREE.Matrix4().makeRotationFromEuler(tilt)
    ), i === 1 ? 0xff9d35 : 0xffd466));
  }
  // Facet brightness is baked so the crystal keeps its cut under flat lighting
  // and still accepts a single animated colour for the entire core.
  const core = paint(new THREE.IcosahedronGeometry(0.66, 1), 0xffffff);
  const { color, normal } = core.attributes;
  for (let i = 0; i < color.count; i += 3) {
    const value = 0.42 + 0.55 * Math.abs(normal.getY(i)) + 0.32 * ((i / 3) % 3);
    for (let j = i; j < i + 3; j++) color.setXYZ(j, value, value, value);
  }
  return {
    baseScale: [1.1, 1.1, 1.1],
    buckets: [bucket('accent', accent, rings), glow(0xffd567, [core])]
  };
}

let blueprints;

export function getProjectileBlueprints() {
  if (!blueprints) {
    const body = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.48, roughness: 0.38 });
    const accent = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.76, roughness: 0.24 });
    blueprints = {
      bullet: bullet(body),
      rocket: rocket(body, accent),
      grenade: grenade(body, accent),
      mortar: mortar(body, accent),
      plasma: plasma(accent)
    };
  }
  return blueprints;
}

export function prewarmProjectileModels() {
  return getProjectileBlueprints();
}

/**
 * The group already has baseScale applied. Put it inside a radius-scaled
 * parent, or reset scale.fromArray(baseScale).multiplyScalar(radius) on reuse.
 * Supply a tint (including black) once per pool slot for a private glowMesh
 * material. Untinted groups and all metal surfaces are shared and read-only.
 */
export function createProjectileMeshGroup(kind, tintColorHex) {
  if (!PROJECTILE_KINDS.includes(kind)) throw new RangeError(`Unknown projectile kind: ${kind}`);
  const { buckets, baseScale } = getProjectileBlueprints()[kind];
  const group = new THREE.Group();
  group.name = `projectile-${kind}`;
  group.scale.fromArray(baseScale);
  for (const { geo, mat, role, tintable } of buckets) {
    let material = mat;
    if (tintable && tintColorHex != null) {
      material = mat.clone();
      material.userData.disposable = true;
      material.color.setHex(tintColorHex).multiplyScalar(GLOW_GAIN);
    }
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = role;
    group.userData[`${role}Mesh`] = mesh;
    group.add(mesh);
  }
  return group;
}
