/**
 * High-Detail Procedural 3D Weapon Models (production module).
 *
 * - Every weapon points along +Z, +Y is up, +X is left (viewer-facing in FPS), -X is right.
 * - `createWeaponModel(type, color)` returns `{ group, muzzleOffset, barrelSpinGroup, laserMesh, chargeCore }`.
 * - Zero external assets: 100% procedural Three.js geometry + PBR CanvasTextures.
 *
 * Performance: each `(type, color)` is assembled ONCE from hundreds of source parts, then baked into
 * one merged BufferGeometry per material (separately for the Queen's spinning barrel cluster). Every
 * call afterwards only wraps those cached geometries in fresh Meshes/Groups, so a weapon costs one
 * draw call per material (~10–18) instead of hundreds. Cached geometries are flagged
 * `userData.disposable = false` and palette materials are shared: cleanup code must dispose only the
 * per-instance `chargeCore.material` and `laserMesh.material`.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getWeaponMaterials } from './weaponMaterials.js';
import { GunBuilder, chamferRectShape, bakePart, latheZ } from './weaponPrimitives.js';

// Reusable profiles with true openings, in local XY or longitudinal ZY.
function outline(points, holes = []) {
  const path = (shape, coords) => {
    shape.moveTo(...coords[0]);
    for (let i = 1; i < coords.length; i++) shape.lineTo(...coords[i]);
    shape.closePath();
    return shape;
  };
  const shape = path(new THREE.Shape(), points);
  for (const hole of holes) shape.holes.push(path(new THREE.Path(), hole));
  return shape;
}

function circlePoints(radius, count, x = 0, y = 0) {
  return Array.from({ length: count }, (_, i) => {
    const a = i * Math.PI * 2 / count;
    return [x + Math.cos(a) * radius, y + Math.sin(a) * radius];
  });
}

function slottedPanel(length, height, count, slotLength, slotHeight, rake = 0) {
  const panel = chamferRectShape(length, height, 0.003, 0.003);
  const half = slotLength / 2, h = slotHeight / 2;
  const c = Math.min(half, h) * 0.48;
  for (let i = 0; i < count; i++) {
    const z = length * ((i + 0.5) / count - 0.5);
    const slot = new THREE.Path();
    slot.moveTo(z - half + c, -h);
    slot.lineTo(z + half - c, -h);
    slot.lineTo(z + half, c - h);
    slot.lineTo(z + half + rake, h - c);
    slot.lineTo(z + half - c + rake, h);
    slot.lineTo(z - half + c + rake, h);
    slot.lineTo(z - half + rake, h - c);
    slot.lineTo(z - half, c - h);
    slot.closePath();
    panel.holes.push(slot);
  }
  return panel;
}

// ===========================================================================
// 1. PAWN — TACTICAL COMBAT PISTOL (Custom match silhouette)
// ===========================================================================
function buildTacticalPistol(b, mats, trimMat) {
  // --- Sculpted Ergonomic Polymer Grip & Rail Frame ---
  const frameShape = new THREE.Shape();
  frameShape.moveTo(-0.092, 0.058); // Upswept beavertail tang
  frameShape.quadraticCurveTo(-0.070, 0.044, -0.052, 0.025);
  // Rear grip backstrap (~17 deg rake + ergonomic palm swell)
  frameShape.bezierCurveTo(-0.076, -0.032, -0.105, -0.104, -0.122, -0.176);
  frameShape.lineTo(-0.024, -0.192);
  // Front strap with subtle finger-groove contour + trigger undercut
  frameShape.bezierCurveTo(-0.004, -0.132, 0.018, -0.074, 0.044, -0.020);
  frameShape.quadraticCurveTo(0.058, 0.005, 0.095, 0.006);
  // Full-length tactical dust cover
  frameShape.lineTo(0.455, 0.006);
  frameShape.lineTo(0.470, 0.020);
  frameShape.lineTo(0.470, 0.048);
  frameShape.lineTo(-0.062, 0.048);
  frameShape.quadraticCurveTo(-0.084, 0.052, -0.092, 0.058);
  b.sideProfile(frameShape, mats.polymer, {
    width: 0.082, bevel: 0.007, bevelThickness: 0.007, bevelSegments: 2, creaseDeg: 42
  });

  const tail = outline([[-0.052, 0.044], [-0.080, 0.047], [-0.117, 0.061],
    [-0.109, 0.045], [-0.072, 0.020], [-0.091, -0.057], [-0.072, -0.060], [-0.044, 0.014]]);
  b.sideProfile(tail, mats.steel, { width: 0.046, bevel: 0.003, bevelThickness: 0.003 });
  // Recessed machined steel frame rail strip separating lower polymer frame & slide
  b.rbox(0.086, 0.010, 0.515, mats.matteMetal, { y: 0.048, z: 0.200, radius: 0.002 });

  // --- Inset Diamond-Stippled Grip Panels + Machined Torx Screws ---
  const panelShape = new THREE.Shape();
  panelShape.moveTo(-0.042, -0.014);
  panelShape.lineTo(-0.100, -0.160);
  panelShape.lineTo(-0.034, -0.172);
  panelShape.lineTo(0.024, -0.024);
  panelShape.closePath();
  for (const side of [-1, 1]) {
    b.sideProfile(panelShape, mats.gripStipple, {
      x: side * 0.040, width: 0.014, bevel: 0.0025, bevelThickness: 0.0025, bevelSegments: 1, uvScale: 4.5
    });
    // Slim inlaid metallic team accent strip near grip heel
    b.rbox(0.005, 0.008, 0.058, trimMat, {
      x: side * 0.0465, y: -0.146, z: -0.064, rx: 0.14, radius: 0.0015
    });
    b.screw(side * 0.046, -0.042, -0.012, 0.0064, mats.chrome, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
    b.screw(side * 0.046, -0.132, -0.050, 0.0064, mats.chrome, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
  }

  // --- Sleek Dark Anodized Magwell Funnel + Trim Pinstripe + Extended Basepad ---
  const magwellShape = new THREE.Shape();
  magwellShape.moveTo(-0.130, -0.170);
  magwellShape.lineTo(-0.138, -0.192);
  magwellShape.lineTo(-0.015, -0.209);
  magwellShape.lineTo(-0.018, -0.185);
  magwellShape.closePath();
  b.sideProfile(magwellShape, mats.matteMetal, {
    width: 0.098, bevel: 0.005, bevelThickness: 0.005, bevelSegments: 2
  });
  // Slim metallic accent bevel band on magwell rim
  b.rbox(0.101, 0.006, 0.122, trimMat, { y: -0.185, z: -0.074, rx: 0.14, radius: 0.002 });
  // Protruding extended steel magazine basepad
  b.rbox(0.074, 0.030, 0.114, mats.steel, { y: -0.211, z: -0.079, rx: 0.14, radius: 0.005 });
  b.rbox(0.066, 0.007, 0.104, mats.matteMetal, { y: -0.228, z: -0.082, rx: 0.14, radius: 0.002 });

  // --- Hollow Squared Tactical Trigger Guard + Skeletonized Match Trigger ---
  const tgShape = new THREE.Shape();
  tgShape.moveTo(0.036, 0.008);
  tgShape.lineTo(0.212, 0.008);
  tgShape.lineTo(0.204, -0.066);
  tgShape.quadraticCurveTo(0.198, -0.078, 0.182, -0.078);
  tgShape.lineTo(0.042, -0.078);
  tgShape.quadraticCurveTo(0.020, -0.078, 0.012, -0.056);
  tgShape.closePath();
  const tgHole = new THREE.Path();
  tgHole.moveTo(0.046, -0.008);
  tgHole.lineTo(0.190, -0.008);
  tgHole.lineTo(0.184, -0.056);
  tgHole.quadraticCurveTo(0.180, -0.063, 0.170, -0.063);
  tgHole.lineTo(0.046, -0.063);
  tgHole.quadraticCurveTo(0.033, -0.063, 0.030, -0.048);
  tgHole.closePath();
  tgShape.holes.push(tgHole);
  b.sideProfile(tgShape, mats.polymer, {
    width: 0.042, bevel: 0.0035, bevelThickness: 0.0035, bevelSegments: 2
  });

  // Curved skeletonized match trigger (anodized trim accent shoe!)
  const trigShape = new THREE.Shape();
  trigShape.moveTo(0.108, 0.004);
  trigShape.lineTo(0.125, 0.004);
  trigShape.quadraticCurveTo(0.112, -0.028, 0.124, -0.054);
  trigShape.lineTo(0.107, -0.057);
  trigShape.quadraticCurveTo(0.092, -0.028, 0.108, 0.004);
  b.sideProfile(trigShape, trimMat, {
    width: 0.020, bevel: 0.002, bevelThickness: 0.002, bevelSegments: 1
  });

  // --- Lower Picatinny Accessory Rail + SureFire X300-Style Weapon Light ---
  b.picatinnyRail({
    x: 0, y: 0.006, z: 0.335, length: 0.20, width: 0.056, height: 0.014,
    slots: 4, inverted: true, mat: mats.matteMetal
  });
  b.rbox(0.066, 0.028, 0.148, mats.matteMetal, { y: -0.017, z: 0.320, radius: 0.005 });
  b.lathe([
    [0.023, 0.245], [0.027, 0.252], [0.027, 0.392], [0.032, 0.402],
    [0.032, 0.460], [0.029, 0.468], [0.023, 0.468], [0.022, 0.452]
  ], mats.matteMetal, { y: -0.035 });
  b.cylZ(0.0225, 0.0225, 0.005, mats.lensGlass, { y: -0.035, z: 0.458 });
  b.cylZ(0.0326, 0.0326, 0.008, trimMat, { y: -0.035, z: 0.432 });
  b.collar(0.033, 0.031, 0.006, mats.chrome, { y: -0.035, z: 0.458, segs: 20 });
  b.cylZ(0.026, 0.026, 0.009, mats.polymer, { y: -0.035, z: 0.246 });
  for (const side of [-1, 1]) {
    b.rbox(0.010, 0.018, 0.036, mats.polymer, { x: side * 0.033, y: -0.032, z: 0.232, radius: 0.002 });
  }

  // --- Seamless Chamfered Machined Steel Slide + Integrated Compensator ---
  const slideCross = chamferRectShape(0.092, 0.088, 0.020, 0.007);
  // Rear slide section (behind ejection port)
  b.crossSection(slideCross, mats.steel, {
    y: 0.092, z: 0.025, length: 0.180, bevel: 0.004, bevelThickness: 0.004
  });
  // Windowed section with a continuous top flat and an open side reveal.
  b.crossSection(slideCross, mats.steel, {
    y: 0.092, z: 0.415, length: 0.106, bevel: 0.004, bevelThickness: 0.004
  });
  b.crossSection(chamferRectShape(0.094, 0.021, 0.018, 0.001), mats.steel,
    { y: 0.126, z: 0.304, length: 0.132, bevel: 0.003, bevelThickness: 0.002 });
  b.rbox(0.098, 0.030, 0.136, mats.steel, { y: 0.065, z: 0.304, radius: 0.004 });
  // Left wall & lower bridge spanning the ejection port cleanly
  b.rbox(0.030, 0.086, 0.145, mats.steel, { x: 0.031, y: 0.092, z: 0.182, radius: 0.004 });
  b.rbox(0.090, 0.030, 0.145, mats.steel, { y: 0.063, z: 0.182, radius: 0.003 });
  b.rbox(0.056, 0.044, 0.126, mats.boreDark, { x: -0.012, y: 0.096, z: 0.182, radius: 0.002 });

  // --- Exposed TiN-Gold Match Barrel & Chamber Hood (Iconic John Wick / STI 2011 Detail!) ---
  b.rbox(0.056, 0.046, 0.104, mats.tinGold, { x: -0.006, y: 0.104, z: 0.186, radius: 0.006 });
  b.rbox(0.058, 0.011, 0.026, mats.steel, { x: -0.008, y: 0.125, z: 0.146, radius: 0.002 });
  // Internal fluted TiN-gold match barrel extending forward through slide cuts!
  b.cylZ(0.023, 0.023, 0.30, mats.tinGold, { y: 0.101, z: 0.36, segs: 20 });
  const sideWindows = slottedPanel(0.128, 0.044, 2, 0.041, 0.027, -0.007);
  for (const side of [-1, 1]) {
    b.sideProfile(sideWindows, mats.steel, {
      x: side * 0.042, y: 0.098, z: 0.303, width: 0.016,
      bevel: 0.001, bevelThickness: 0.001, bevelSegments: 1
    });
  }
  for (const x of [-0.026, -0.014, -0.002, 0.010]) {
    b.rbox(0.005, 0.003, 0.070, mats.heatSteel, { x, y: 0.127, z: 0.195, radius: 0.001 });
  }
  // External steel extractor bar beside ejection port (-X)
  b.rbox(0.006, 0.009, 0.062, mats.matteMetal, { x: -0.047, y: 0.098, z: 0.118, radius: 0.0015 });

  // --- Crisp Angled Machined Cocking Serrations (Rear & Front, Both Sides) ---
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const sz = -0.042 + i * 0.0185;
      b.rbox(0.005, 0.054, 0.007, mats.boreDark, {
        x: side * 0.0505, y: 0.086, z: sz, rx: -0.24, radius: 0.001
      });
      b.rbox(0.004, 0.052, 0.0055, mats.steel, {
        x: side * 0.0512, y: 0.086, z: sz + 0.0065, rx: -0.24, radius: 0.001
      });
    }
    for (let i = 0; i < 4; i++) {
      const sz = 0.376 + i * 0.0185;
      b.rbox(0.005, 0.050, 0.007, mats.boreDark, {
        x: side * 0.0505, y: 0.086, z: sz, rx: -0.24, radius: 0.001
      });
      b.rbox(0.004, 0.048, 0.0055, mats.steel, {
        x: side * 0.0512, y: 0.086, z: sz + 0.0065, rx: -0.24, radius: 0.001
      });
    }
    // Refined chamfered metallic accent pinstripe along upper slide shoulder
    b.rbox(0.005, 0.007, 0.240, trimMat, {
      x: side * 0.040, y: 0.126, z: 0.355, rz: side * 0.78, radius: 0.0012
    });
  }

  // --- Seamless Integrated Ported Match Compensator (Same Steel + Sleek Chamfer Step) ---
  // Separate ribs bridge the open slots. The barrel shows through both sides.
  const compCross = chamferRectShape(0.090, 0.086, 0.022, 0.012);
  for (const z of [0.482, 0.522, 0.566]) {
    b.crossSection(compCross, mats.heatSteel, {
      y: 0.091, z, length: z > 0.55 ? 0.024 : 0.016, bevel: 0.003, bevelThickness: 0.002
    });
  }
  b.rbox(0.093, 0.025, 0.112, mats.steel, { y: 0.061, z: 0.524, radius: 0.005 });
  for (const side of [-1, 1]) {
    b.sideProfile(slottedPanel(0.084, 0.046, 2, 0.020, 0.028, -0.008), mats.steel,
      { x: side * 0.043, y: 0.094, z: 0.525, width: 0.010, bevel: 0.001, bevelThickness: 0.001 });
  }
  b.cylZ(0.022, 0.022, 0.072, mats.tinGold, { y: 0.101, z: 0.534 });
  // Hollow chamfered TiN-gold crowned match muzzle & deep dark bore + recessed guide rod
  b.hollowZ(0.025, 0.0165, 0.024, mats.tinGold, { y: 0.101, z: 0.576, segs: 24 });
  b.cylZ(0.016, 0.016, 0.045, mats.boreDark, { y: 0.101, z: 0.562, segs: 18 });
  b.cylZ(0.011, 0.011, 0.016, mats.chrome, { y: 0.065, z: 0.575, segs: 14 });
  b.cylZ(0.0055, 0.0055, 0.006, mats.boreDark, { y: 0.065, z: 0.583, segs: 10 });

  b.crossSection(chamferRectShape(0.055, 0.058, 0.010, 0.004), mats.matteMetal,
    { y: 0.095, z: -0.065, length: 0.006, bevel: 0.001, bevelThickness: 0.001 });
  for (const x of [-0.018, 0.018]) {
    b.screw(x, 0.098, -0.068, 0.005, mats.steel, { axis: '-z', darkMat: mats.boreDark });
  }

  // --- Skeletonized Commander Hammer (Cocked) ---
  const hamShape = new THREE.Shape();
  hamShape.moveTo(-0.062, 0.052);
  hamShape.quadraticCurveTo(-0.096, 0.062, -0.102, 0.088);
  hamShape.quadraticCurveTo(-0.102, 0.108, -0.080, 0.108);
  hamShape.quadraticCurveTo(-0.064, 0.105, -0.058, 0.082);
  hamShape.closePath();
  const hamHole = new THREE.Path();
  hamHole.absarc(-0.081, 0.087, 0.009, 0, Math.PI * 2, false);
  hamShape.holes.push(hamHole);
  b.sideProfile(hamShape, mats.chrome, {
    width: 0.018, bevel: 0.002, bevelThickness: 0.002, bevelSegments: 1
  });

  // --- Asymmetric Mechanical Controls (Left +X faces FPS viewer!) ---
  b.rbox(0.012, 0.012, 0.086, mats.matteMetal, { x: 0.047, y: 0.046, z: 0.120, radius: 0.0025 });
  b.rbox(0.016, 0.016, 0.022, mats.steel, { x: 0.049, y: 0.048, z: 0.082, radius: 0.0025 });
  b.cylX(0.0095, 0.0095, 0.014, mats.steel, { x: 0.045, y: 0.036, z: 0.215 });
  b.rbox(0.012, 0.009, 0.032, mats.steel, { x: 0.048, y: 0.033, z: 0.200, radius: 0.002 });
  for (const side of [-1, 1]) {
    b.cylX(0.009, 0.009, 0.014, mats.steel, { x: side * 0.045, y: 0.044, z: -0.022 });
    b.rbox(0.015, 0.010, 0.048, mats.matteMetal, { x: side * 0.049, y: 0.046, z: -0.004, rx: -0.10, radius: 0.002 });
  }
  b.cylX(0.0105, 0.0105, 0.012, mats.chrome, { x: 0.045, y: -0.015, z: 0.032 });
  for (const pz of [0.148, 0.056, -0.012]) {
    b.cylX(0.004, 0.004, 0.088, mats.chrome, { y: 0.028, z: pz, segs: 10 });
  }

  // --- Milled Optic Plate + Glowing 3-Dot Tritium Combat Night Sights ---
  b.rbox(0.064, 0.007, 0.088, mats.matteMetal, { y: 0.136, z: 0.045, radius: 0.002 });
  b.screw(0.021, 0.148, 0.030, 0.0042, mats.chrome, { axis: 'y', darkMat: mats.boreDark });
  b.screw(-0.021, 0.148, 0.030, 0.0042, mats.chrome, { axis: 'y', darkMat: mats.boreDark });

  const hood = outline([[-0.040, -0.031], [-0.039, 0.021], [-0.031, 0.035],
    [-0.017, 0.031], [0.017, 0.031], [0.031, 0.035], [0.039, 0.021], [0.040, -0.031]],
    [[[-0.031, -0.022], [-0.030, 0.016], [-0.025, 0.024], [0.025, 0.024],
      [0.030, 0.016], [0.031, -0.022]]]);
  b.rbox(0.078, 0.011, 0.105, mats.matteMetal, { y: 0.143, z: 0.047, radius: 0.003 });
  b.crossSection(hood, mats.matteMetal, {
    y: 0.173, z: 0.077, length: 0.027, bevel: 0.0015, bevelThickness: 0.002
  });
  b.rbox(0.062, 0.046, 0.002, mats.reflexGlass, { y: 0.174, z: 0.077, rx: -0.13 });
  b.cylZ(0.0026, 0.0026, 0.002, mats.fiberRed, { y: 0.175, z: 0.073, segs: 12 });
  b.rbox(0.028, 0.008, 0.024, mats.steel, { y: 0.150, z: 0.023, radius: 0.002 });
  b.cylZ(0.003, 0.003, 0.004, mats.fiberRed, { y: 0.152, z: 0.035, segs: 10 });
  for (const side of [-1, 1]) {
    b.screw(side * 0.039, 0.165, 0.077, 0.0065, mats.steel,
      { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
    b.rbox(0.021, 0.032, 0.024, mats.matteMetal, { x: side * 0.020, y: 0.149, z: -0.036, radius: 0.0025 });
    b.cylZ(0.0038, 0.0038, 0.004, mats.tritiumGreen, { x: side * 0.020, y: 0.156, z: -0.048, segs: 12 });
  }
  b.rbox(0.062, 0.008, 0.024, mats.matteMetal, { y: 0.136, z: -0.036, radius: 0.002 });

  // Front fiber-tritium blade sight mounted cleanly ahead of front serrations
  b.rbox(0.011, 0.032, 0.032, mats.matteMetal, { y: 0.150, z: 0.448, radius: 0.002 });
  b.cylZ(0.0042, 0.0042, 0.010, mats.tritiumGreen, { y: 0.156, z: 0.436, segs: 12 });

  return { muzzleOffset: new THREE.Vector3(0, 0.101, 0.588) };
}

// ===========================================================================
// 2. KNIGHT — TACTICAL COMBAT TRENCH SHOTGUN (M590A1 / M1897 Custom)
// ===========================================================================
function buildCombatShotgun(b, mats, trimMat) {
  // --- Sculpted Exhibition Walnut Buttstock (Lengthwise Grain!) ---
  const stockShape = new THREE.Shape();
  stockShape.moveTo(-0.005, 0.095); // Flush seamless transition into receiver rear tang!
  stockShape.bezierCurveTo(-0.065, 0.084, -0.105, 0.060, -0.155, 0.064);
  stockShape.lineTo(-0.438, 0.042);
  stockShape.lineTo(-0.456, -0.130);
  stockShape.bezierCurveTo(-0.340, -0.102, -0.215, -0.076, -0.152, -0.088);
  stockShape.quadraticCurveTo(-0.115, -0.096, -0.092, -0.052);
  stockShape.quadraticCurveTo(-0.060, -0.004, -0.005, -0.004);
  stockShape.closePath();
  b.sideProfile(stockShape, mats.walnut, {
    width: 0.094, bevel: 0.014, bevelThickness: 0.014, bevelSegments: 3, creaseDeg: 48, uvScale: 1.8
  });

  // Hand-checkered walnut grip panels on stock wrist
  const wristCheck = new THREE.Shape();
  wristCheck.moveTo(-0.052, 0.054);
  wristCheck.lineTo(-0.138, 0.028);
  wristCheck.lineTo(-0.124, -0.046);
  wristCheck.lineTo(-0.048, -0.004);
  wristCheck.closePath();
  for (const side of [-1, 1]) {
    b.sideProfile(wristCheck, mats.walnutCheckered, {
      x: side * 0.044, width: 0.010, bevel: 0.002, bevelThickness: 0.002, bevelSegments: 1, uvScale: 3.4
    });
  }

  const comb = outline([[-0.424, 0.040], [-0.403, 0.082], [-0.221, 0.095],
    [-0.180, 0.067], [-0.195, 0.039], [-0.415, 0.021]]);
  b.sideProfile(comb, mats.rubber, { width: 0.104, bevel: 0.007, bevelThickness: 0.008 });
  const grip = outline([[-0.108, -0.018], [-0.128, -0.153], [-0.116, -0.174],
    [-0.042, -0.183], [-0.049, -0.141], [-0.015, -0.014]]);
  b.sideProfile(grip, mats.gripStipple, { width: 0.076, bevel: 0.007, bevelThickness: 0.007 });
  b.rbox(0.088, 0.018, 0.094, mats.polymer, { y: -0.179, z: -0.082, rx: 0.115, radius: 0.004 });
  // Vented rubber recoil buttpad + stainless screws + steel sling stud
  const padShape = new THREE.Shape();
  padShape.moveTo(-0.434, 0.044);
  padShape.lineTo(-0.472, 0.038);
  padShape.quadraticCurveTo(-0.480, -0.046, -0.490, -0.134);
  padShape.lineTo(-0.452, -0.132);
  padShape.closePath();
  b.sideProfile(padShape, mats.rubber, {
    width: 0.096, bevel: 0.008, bevelThickness: 0.008, bevelSegments: 2
  });
  b.screw(0, 0.006, -0.478, 0.006, mats.chrome, { axis: '-z' });
  b.screw(0, -0.094, -0.486, 0.006, mats.chrome, { axis: '-z' });
  b.cylY(0.0085, 0.0095, 0.020, mats.steel, { y: -0.123, z: -0.370 });

  // --- Chamfered Steel Shotgun Receiver + Prominent Machined Ejection Port ---
  const recCross = chamferRectShape(0.106, 0.146, 0.022, 0.014);
  b.crossSection(recCross, mats.steel, {
    y: 0.064, z: 0.145, length: 0.345, bevel: 0.006, bevelThickness: 0.006
  });
  const port = slottedPanel(0.252, 0.096, 1, 0.158, 0.056, 0.006);
  b.sideProfile(port, mats.matteMetal, {
    x: -0.060, y: 0.071, z: 0.175, width: 0.009, bevel: 0.002, bevelThickness: 0.002
  });
  b.rbox(0.004, 0.060, 0.171, mats.boreDark, { x: -0.059, y: 0.071, z: 0.175 });
  b.rbox(0.005, 0.039, 0.091, mats.chrome, { x: -0.060, y: 0.074, z: 0.151, radius: 0.002 });
  b.rbox(0.005, 0.038, 0.038, mats.brass, { x: -0.060, y: 0.071, z: 0.222, radius: 0.002 });
  b.cylX(0.008, 0.009, 0.022, mats.steel, { x: -0.071, y: 0.071, z: 0.143 });
  b.cylX(0.014, 0.010, 0.012, mats.matteMetal, { x: -0.086, y: 0.071, z: 0.143 });

  // Classic Mossberg-style Top Tang Thumb Safety Slider + Red "FIRE" Dot (Visible in FPS!)
  b.rbox(0.024, 0.012, 0.038, mats.matteMetal, { y: 0.139, z: -0.002, rx: 0.18, radius: 0.002 });
  b.cylY(0.0045, 0.0045, 0.004, mats.fiberRed, { y: 0.138, z: 0.022, segs: 10 });
  // Bottom chrome shell lifter elevator
  b.rbox(0.052, 0.010, 0.148, mats.chrome, { y: -0.010, z: 0.182, radius: 0.002 });

  // --- Hollow Trigger Guard & Curved Match Trigger ---
  const stg = new THREE.Shape();
  stg.moveTo(-0.015, -0.005);
  stg.lineTo(0.110, -0.005);
  stg.quadraticCurveTo(0.105, -0.072, 0.068, -0.076);
  stg.lineTo(0.012, -0.076);
  stg.quadraticCurveTo(-0.020, -0.072, -0.015, -0.005);
  const stgHole = new THREE.Path();
  stgHole.moveTo(0.002, -0.015);
  stgHole.lineTo(0.092, -0.015);
  stgHole.quadraticCurveTo(0.086, -0.061, 0.060, -0.062);
  stgHole.lineTo(0.018, -0.062);
  stgHole.quadraticCurveTo(0.001, -0.060, 0.002, -0.015);
  stg.holes.push(stgHole);
  b.sideProfile(stg, mats.matteMetal, { width: 0.040, bevel: 0.003, bevelThickness: 0.003, bevelSegments: 2 });

  const sTrig = new THREE.Shape();
  sTrig.moveTo(0.042, -0.008);
  sTrig.lineTo(0.056, -0.008);
  sTrig.quadraticCurveTo(0.040, -0.034, 0.052, -0.054);
  sTrig.lineTo(0.038, -0.056);
  sTrig.quadraticCurveTo(0.024, -0.032, 0.042, -0.008);
  b.sideProfile(sTrig, mats.chrome, { width: 0.016, bevel: 0.0015, bevelThickness: 0.0015, bevelSegments: 1 });

  for (const pz of [0.078, 0.165]) {
    b.cylX(0.005, 0.005, 0.110, mats.chrome, { y: 0.025, z: pz, segs: 10 });
  }

  // --- Top Picatinny Rail + Winged Ghost-Ring Rear Sight ---
  b.picatinnyRail({
    x: 0, y: 0.135, z: 0.155, length: 0.245, width: 0.046, height: 0.016, slots: 9, mat: mats.matteMetal
  });
  for (const side of [-1, 1]) {
    b.rbox(0.007, 0.038, 0.036, mats.matteMetal, { x: side * 0.024, y: 0.168, z: 0.052, rz: -side * 0.16, radius: 0.0018 });
  }
  b.hollowZ(0.015, 0.010, 0.012, mats.steel, { y: 0.172, z: 0.052, segs: 18, lipBevel: 0.0015 });
  b.rbox(0.010, 0.016, 0.014, mats.steel, { y: 0.155, z: 0.052, radius: 0.0015 });

  // --- LEFT-SIDE 5-SHELL SIDE-SADDLE CARRIER (+X — Iconic in FPS View!) ---
  b.rbox(0.014, 0.078, 0.232, mats.matteMetal, { x: 0.058, y: 0.064, z: 0.148, radius: 0.004 });
  b.rbox(0.008, 0.009, 0.220, trimMat, { x: 0.065, y: 0.028, z: 0.148, radius: 0.002 });
  for (let i = 0; i < 5; i++) {
    const sz = 0.056 + i * 0.046;
    b.cylY(0.019, 0.019, 0.026, mats.polymer, { x: 0.078, y: 0.059, z: sz, segs: 14 });
    b.cylY(0.0195, 0.0195, 0.005, trimMat, { x: 0.078, y: 0.054, z: sz, segs: 14 });
    const shell = i < 3 ? mats : { ...mats, shellRed: mats.matteMetal };
    b.shotgunShell(0.078, 0.068, sz, shell, { rx: Math.PI, scale: 1.12 });
  }
  b.screw(0.064, 0.094, 0.048, 0.0055, mats.chrome, { axis: 'x', darkMat: mats.boreDark });
  b.screw(0.064, 0.094, 0.246, 0.0055, mats.chrome, { axis: 'x', darkMat: mats.boreDark });

  // --- Heavy Upper Steel Barrel + Perforated Trench Heat Shield + Breacher Choke ---
  b.hollowZ(0.033, 0.022, 0.60, mats.steel, { y: 0.096, z: 0.61, segs: 24 });
  b.cylZ(0.0215, 0.0215, 0.12, mats.boreDark, { y: 0.096, z: 0.88 });
  b.cylZ(0.039, 0.041, 0.07, mats.steel, { y: 0.096, z: 0.345 });

  // Faceted wrap with daylight between punched panels and the barrel.
  const shield = slottedPanel(0.442, 0.0325, 10, 0.026, 0.016);
  for (let i = -2; i <= 2; i++) {
    const a = i * Math.PI / 4;
    b.sideProfile(shield, mats.matteMetal, {
      x: 0.040 * Math.sin(a), y: 0.096 + 0.040 * Math.cos(a), z: 0.595,
      rz: Math.PI / 2 - a, width: 0.004, bevel: 0
    });
  }
  for (const cz of [0.375, 0.815]) {
    b.hollowZ(0.0445, 0.033, 0.022, mats.steel, { y: 0.096, z: cz, segs: 22 });
  }

  // Aggressive Toothed Breacher Standoff Muzzle Brake
  b.hollowZ(0.039, 0.024, 0.088, mats.heatSteel, { y: 0.096, z: 0.922, segs: 24, lipBevel: 0.002 });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.rbox(0.012, 0.009, 0.026, mats.heatSteel, {
      x: Math.cos(a) * 0.033, y: 0.096 + Math.sin(a) * 0.033, z: 0.968, rz: a, radius: 0.0015
    });
    b.rbox(0.007, 0.011, 0.026, mats.boreDark, {
      x: Math.cos(a + 0.52) * 0.038, y: 0.096 + Math.sin(a + 0.52) * 0.038, z: 0.920, rz: a + 0.52, radius: 0.001
    });
  }

  // Winged Front Sight Post with Glowing Red Fiber-Optic Rod
  b.rbox(0.046, 0.014, 0.048, mats.matteMetal, { y: 0.134, z: 0.850, radius: 0.003 });
  for (const side of [-1, 1]) {
    b.rbox(0.006, 0.032, 0.036, mats.matteMetal, { x: side * 0.018, y: 0.154, z: 0.850, rz: -side * 0.14, radius: 0.0015 });
  }
  b.rbox(0.009, 0.024, 0.026, mats.steel, { y: 0.152, z: 0.850, radius: 0.0015 });
  b.cylZ(0.0046, 0.0046, 0.032, mats.fiberRed, { y: 0.165, z: 0.850, segs: 12 });

  // --- Full-Length Under-Barrel Tubular Magazine + Clamp + Bayonet Lug ---
  b.cylZ(0.028, 0.028, 0.535, mats.steel, { y: 0.024, z: 0.585, segs: 22 });
  b.knurledKnob(0, 0.024, 0.865, 0.032, 0.038, mats.matteMetal, { axis: 'z', ribs: 16 });
  b.cylZ(0.014, 0.014, 0.012, mats.steel, { y: 0.024, z: 0.888 });
  b.rbox(0.072, 0.118, 0.034, mats.matteMetal, { y: 0.060, z: 0.815, radius: 0.008 });
  b.screw(0.037, 0.060, 0.815, 0.0065, mats.chrome, { axis: 'x', darkMat: mats.boreDark });
  b.rbox(0.018, 0.022, 0.044, mats.steel, { y: -0.005, z: 0.825, radius: 0.003 });
  b.addMesh(new THREE.TorusGeometry(0.012, 0.003, 5, 14), mats.steel,
    { y: -0.023, z: 0.823, ry: Math.PI / 2 });

  // --- Ribbed Tactical Pump Forend & Dual Action Bars ---
  const forendPts = [[0.030, 0.435]];
  for (let i = 0; i <= 10; i++) {
    const z0 = 0.440 + i * 0.025;
    const swell = Math.sin((i / 10) * Math.PI) * 0.009;
    const rPeak = 0.044 + swell;
    const rGroove = 0.038 + swell;
    forendPts.push([rPeak, z0], [rPeak, z0 + 0.012], [rGroove, z0 + 0.015], [rGroove, z0 + 0.022]);
  }
  forendPts.push([0.030, 0.718]);
  b.lathe(forendPts, mats.gripStipple, { y: 0.024, segs: 24, uvScale: 3.0 });
  for (const fz of [0.436, 0.720]) {
    b.cylZ(0.039, 0.039, 0.010, trimMat, { y: 0.024, z: fz, segs: 22 });
  }
  for (const side of [-1, 1]) {
    b.rbox(0.008, 0.014, 0.21, mats.chrome, { x: side * 0.038, y: 0.028, z: 0.365, radius: 0.002 });
  }

  return { muzzleOffset: new THREE.Vector3(0, 0.096, 0.981) };
}

// ===========================================================================
// 3. BISHOP — PRECISION BOLT-ACTION SNIPER RIFLE (AI AXMC / Barrett MRAD)
// ===========================================================================
function buildSniperRifle(b, mats, trimMat, color) {
  // --- Skeletonized Precision Chassis & Adjustable Buttstock ---
  const chassis = new THREE.Shape();
  chassis.moveTo(-0.435, 0.068);
  chassis.lineTo(-0.040, 0.072);
  chassis.lineTo(0.415, 0.072);
  chassis.lineTo(0.415, -0.005);
  chassis.lineTo(0.320, -0.035);
  chassis.lineTo(0.165, -0.035);
  chassis.lineTo(0.145, -0.006);
  chassis.lineTo(0.012, -0.006);
  chassis.lineTo(-0.075, -0.038);
  chassis.lineTo(-0.160, -0.088);
  chassis.lineTo(-0.435, -0.105);
  chassis.closePath();

  const stockHole = new THREE.Path();
  stockHole.moveTo(-0.400, 0.036);
  stockHole.lineTo(-0.125, 0.038);
  stockHole.lineTo(-0.158, -0.056);
  stockHole.lineTo(-0.400, -0.072);
  stockHole.closePath();
  chassis.holes.push(stockHole);

  b.sideProfile(chassis, mats.matteMetal, {
    width: 0.092, bevel: 0.008, bevelThickness: 0.008, bevelSegments: 2, creaseDeg: 38
  });

  // Layered Rubber Buttpad + Spacer Plates + Rear Monopod Foot + Adjustable Cheek Rest
  b.rbox(0.094, 0.175, 0.022, mats.steel, { y: -0.018, z: -0.445, radius: 0.004 });
  b.rbox(0.096, 0.180, 0.030, mats.rubber, { y: -0.018, z: -0.470, radius: 0.008 });
  // Compact folded rear monopod rail under stock toe
  b.rbox(0.044, 0.022, 0.130, mats.steel, { y: -0.112, z: -0.355, radius: 0.004 });
  b.cylY(0.011, 0.011, 0.041, mats.chrome, { y: -0.134, z: -0.385 });
  b.knurledKnob(0, -0.151, -0.385, 0.019, 0.021, mats.matteMetal, { ribs: 10 });
  b.cylY(0.018, 0.024, 0.012, mats.rubber, { y: -0.166, z: -0.385 });
  // Height-adjustable padded cheek rest on dual chrome guide posts + left locking wheel
  b.rbox(0.096, 0.032, 0.195, mats.polymer, { y: 0.114, z: -0.275, radius: 0.012 });
  for (const pz of [-0.335, -0.215]) {
    b.cylY(0.009, 0.009, 0.055, mats.chrome, { y: 0.085, z: pz, segs: 14 });
  }
  b.knurledKnob(0.054, 0.068, -0.275, 0.018, 0.016, trimMat, { axis: 'x', ribs: 14 });

  // --- Ergonomic Vertical Precision Pistol Grip + Trigger Guard + Match Trigger ---
  const gripShape = new THREE.Shape();
  gripShape.moveTo(0.004, -0.002);
  gripShape.lineTo(-0.074, -0.020);
  gripShape.bezierCurveTo(-0.098, -0.072, -0.105, -0.132, -0.112, -0.182);
  gripShape.lineTo(-0.024, -0.192);
  gripShape.bezierCurveTo(-0.016, -0.132, -0.010, -0.068, 0.012, -0.022);
  gripShape.closePath();
  b.sideProfile(gripShape, mats.gripStipple, {
    width: 0.074, bevel: 0.010, bevelThickness: 0.010, bevelSegments: 2, uvScale: 4.5
  });
  // Precision flared palm-rest shelf at grip bottom
  b.rbox(0.084, 0.014, 0.098, trimMat, { y: -0.192, z: -0.068, rx: 0.10, radius: 0.004 });

  const rtg = new THREE.Shape();
  rtg.moveTo(0.006, 0.0);
  rtg.lineTo(0.150, 0.0);
  rtg.lineTo(0.144, -0.074);
  rtg.lineTo(0.010, -0.074);
  rtg.closePath();
  const rtgHole = new THREE.Path();
  rtgHole.moveTo(0.020, -0.012);
  rtgHole.lineTo(0.134, -0.012);
  rtgHole.lineTo(0.130, -0.060);
  rtgHole.lineTo(0.022, -0.060);
  rtgHole.closePath();
  rtg.holes.push(rtgHole);
  b.sideProfile(rtg, mats.steel, { width: 0.036, bevel: 0.003, bevelThickness: 0.003, bevelSegments: 1 });
  b.rbox(0.012, 0.044, 0.012, mats.chrome, { y: -0.032, z: 0.068, rx: 0.18, radius: 0.002 });

  // --- Detachable Ribbed Steel Box Magazine ---
  b.rbox(0.064, 0.155, 0.132, mats.steel, { y: -0.105, z: 0.242, rx: -0.06, radius: 0.005 });
  for (const side of [-1, 1]) {
    for (const rz of [0.210, 0.274]) {
      b.rbox(0.006, 0.125, 0.016, mats.matteMetal, { x: side * 0.033, y: -0.108, z: rz, rx: -0.06, radius: 0.002 });
    }
  }
  b.rbox(0.072, 0.018, 0.144, trimMat, { y: -0.186, z: 0.236, rx: -0.06, radius: 0.004 });

  // --- Machined Octagonal Steel Receiver & Prominent Fluted Bolt-Action Assembly ---
  const recOct = chamferRectShape(0.102, 0.092, 0.024, 0.018);
  b.crossSection(recOct, mats.steel, { y: 0.096, z: 0.195, length: 0.440, bevel: 0.004, bevelThickness: 0.004 });

  // Right-side (-X) beveled ejection port frame + dark recess + PROMINENT Fluted Chrome Bolt!
  b.rbox(0.010, 0.056, 0.178, mats.matteMetal, { x: -0.049, y: 0.102, z: 0.210, radius: 0.003 });
  b.rbox(0.010, 0.046, 0.166, mats.boreDark, { x: -0.050, y: 0.102, z: 0.210, radius: 0.002 });
  // Gleaming stainless fluted bolt cylinder cleanly visible inside ejection port!
  b.cylZ(0.022, 0.022, 0.156, mats.chrome, { x: -0.040, y: 0.102, z: 0.210, segs: 20 });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.cylZ(0.0036, 0.0036, 0.144, mats.boreDark, {
      x: -0.040 + Math.cos(a) * 0.0215, y: 0.102 + Math.sin(a) * 0.0215, z: 0.210, segs: 6
    });
  }
  // Swept-back Bolt Handle & Oversized Knurled Tactical Bolt Knob (-X)
  b.tube([
    [-0.042, 0.100, 0.062],
    [-0.092, 0.092, 0.046],
    [-0.128, 0.046, 0.020]
  ], 0.010, mats.steel, { tubularSegs: 14, radialSegs: 10 });
  b.knurledKnob(-0.136, 0.032, 0.014, 0.022, 0.036, mats.matteMetal, { axis: 'x', ribs: 16 });
  b.cylZ(0.029, 0.026, 0.056, mats.matteMetal, { y: 0.100, z: -0.042, segs: 18 });
  b.cylZ(0.007, 0.007, 0.012, mats.fiberRed, { y: 0.100, z: -0.072, segs: 10 });
  b.rbox(0.014, 0.014, 0.048, trimMat, { x: 0.054, y: 0.108, z: 0.025, radius: 0.003 });
  b.rbox(0.012, 0.022, 0.032, mats.chrome, { x: 0.052, y: 0.092, z: 0.115, radius: 0.002 });

  // --- Octagonal Ventilated M-LOK Aluminum Handguard ---
  const sidePanel = slottedPanel(0.458, 0.052, 5, 0.062, 0.020);
  const shoulder = slottedPanel(0.458, 0.040, 7, 0.040, 0.014);
  for (const sign of [-1, 1]) {
    b.sideProfile(sidePanel, mats.matteMetal,
      { width: 0.008, x: sign * 0.049, y: 0.094, z: 0.671, bevel: 0 });
    b.rbox(0.054, 0.008, 0.458, mats.matteMetal, { y: 0.094 + sign * 0.051, z: 0.671 });
    for (const up of [-1, 1]) {
      b.sideProfile(shoulder, mats.matteMetal, {
        width: 0.008, x: sign * 0.037, y: 0.094 + up * 0.039, z: 0.671,
        rz: sign * up * Math.PI / 4, bevel: 0
      });
    }
  }
  b.hollowZ(0.055, 0.040, 0.016, mats.steel, { y: 0.094, z: 0.897, segs: 8 });
  b.rbox(0.110, 0.110, 0.048, mats.steel, { y: 0.094, z: 0.425, radius: 0.012 });
  for (const side of [-1, 1]) {
    b.screw(side * 0.056, 0.068, 0.425, 0.006, mats.chrome, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
    b.screw(side * 0.056, 0.116, 0.425, 0.006, mats.chrome, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
    b.rbox(0.005, 0.007, 0.42, trimMat, { x: side * 0.048, y: 0.068, z: 0.665, radius: 0.001 });
  }

  // --- Full-Length Continuous Top MIL-STD-1913 Picatinny Rail ---
  b.picatinnyRail({
    x: 0, y: 0.144, z: 0.440, length: 0.900, width: 0.046, height: 0.016, slots: 24, mat: mats.steel
  });

  // arenaKit offsets its glint from this emitter by (-.07, .035, -.32).
  // The offset cheek puts that glint just in front of the objective glass.
  const emitter = new THREE.Vector3(0.070, 0.207, 0.890);
  const module = new THREE.Group();
  module.position.copy(emitter);
  b.group.add(module);
  b.rbox(0.026, 0.082, 0.084, mats.steel, {
    x: -0.018, y: -0.064, z: -0.091, rz: -0.28, radius: 0.005, parent: module
  });
  b.rbox(0.046, 0.048, 0.142, mats.polymer, {
    y: -0.006, z: -0.088, radius: 0.006, parent: module
  });
  b.cylZ(0.012, 0.012, 0.018, mats.steel, { z: -0.013, segs: 14, parent: module });
  b.cylZ(0.008, 0.008, 0.006, mats.fiberRed, { z: -0.003, segs: 12, parent: module });
  b.cylZ(0.009, 0.009, 0.014, mats.steel, { x: -0.010, y: -0.018, z: -0.012, parent: module });
  b.knurledKnob(0, 0.021, -0.085, 0.012, 0.008, mats.matteMetal, { ribs: 10, parent: module });
  b.screw(0.023, -0.007, -0.060, 0.006, mats.steel, { darkMat: mats.boreDark, parent: module });

  // --- Folded Under-Barrel Tactical Bipod ---
  b.rbox(0.058, 0.026, 0.074, mats.matteMetal, { y: 0.032, z: 0.820, radius: 0.004 });
  b.knurledKnob(0, 0.012, 0.815, 0.014, 0.018, mats.steel, { axis: 'y', ribs: 12 });
  for (const side of [-1, 1]) {
    b.cylX(0.014, 0.014, 0.018, mats.steel, { x: side * 0.034, y: 0.016, z: 0.825 });
    b.cylZ(0.012, 0.012, 0.210, mats.matteMetal, {
      x: side * 0.044, y: 0.012, z: 0.935, ry: side * 0.035, segs: 14
    });
    b.cylZ(0.009, 0.009, 0.110, mats.chrome, {
      x: side * 0.049, y: 0.012, z: 1.075, ry: side * 0.035, segs: 14
    });
    b.cylZ(0.017, 0.013, 0.036, mats.rubber, {
      x: side * 0.052, y: 0.012, z: 1.138, ry: side * 0.035, segs: 14
    });
    b.cylZ(0.006, 0.006, 0.095, mats.steel, { x: side * 0.026, y: 0.022, z: 0.875, segs: 8 });
  }

  // --- Free-Floating Fluted Match Heavy Barrel + 3-Chamber Tank Muzzle Brake ---
  b.lathe([
    [0.034, 0.42], [0.032, 0.88], [0.029, 0.90], [0.025, 1.29], [0.028, 1.295], [0.028, 1.315]
  ], mats.steel, { y: 0.096, segs: 24 });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.cylZ(0.0046, 0.0038, 0.365, mats.matteMetal, {
      x: Math.cos(a) * 0.0265, y: 0.096 + Math.sin(a) * 0.0265, z: 1.095, segs: 8
    });
  }
  const brake = slottedPanel(0.155, 0.058, 3, 0.027, 0.036, -0.008);
  b.sideProfile(brake, mats.heatSteel, {
    y: 0.096, z: 1.392, width: 0.078, bevel: 0.002, bevelThickness: 0.003, bevelSegments: 1
  });
  b.cylZ(0.014, 0.016, 0.150, mats.boreDark, { y: 0.096, z: 1.39 });
  b.hollowZ(0.022, 0.014, 0.020, mats.steel, { y: 0.096, z: 1.466, segs: 20 });
  b.cylZ(0.0135, 0.0135, 0.04, mats.boreDark, { y: 0.096, z: 1.452 });

  // --- High-Power Variable Tactical Rifle Scope + Flip-Up Lens Cap + Dual Mounts ---
  const scopeY = 0.242;
  const scopePts = [
    [0.036, -0.020],
    [0.047, -0.020], [0.049, -0.012], [0.049, 0.068], [0.047, 0.076],
    [0.038, 0.088], [0.038, 0.125],
    [0.033, 0.132], [0.033, 0.365],
    [0.036, 0.378], [0.056, 0.455],
    [0.058, 0.462], [0.058, 0.595],
    [0.055, 0.600], [0.049, 0.600], [0.048, 0.545]
  ];
  b.lathe(scopePts, mats.matteMetal, { y: scopeY, segs: 28 });
  // Flipped-open Butler Creek tactical objective lens cap hinged atop bell!
  b.cylY(0.054, 0.056, 0.012, mats.polymer, { y: scopeY + 0.068, z: 0.562, rx: -0.22, segs: 22 });
  b.rbox(0.024, 0.018, 0.024, mats.polymer, { y: scopeY + 0.060, z: 0.596, radius: 0.004 });

  b.knurledKnob(0, scopeY, 0.106, 0.041, 0.032, mats.steel, { axis: 'z', ribs: 22 });
  b.cylY(0.005, 0.007, 0.036, trimMat, { x: 0.038, y: scopeY + 0.038, z: 0.106, rz: -0.78 });
  b.cylZ(0.059, 0.059, 0.009, trimMat, { y: scopeY, z: 0.525, segs: 28 });
  b.cylZ(0.0495, 0.0495, 0.008, trimMat, { y: scopeY, z: 0.062, segs: 28 });
  // Slightly convex glass catches a moving reflection across the recessed face.
  b.lathe([[0.049, 0.546], [0.038, 0.552], [0.023, 0.556], [0, 0.558]],
    mats.opticGlass, { y: scopeY, segs: 26 });
  b.lathe([[0, -0.017], [0.015, -0.016], [0.028, -0.013], [0.037, -0.008]],
    mats.opticGlass, { y: scopeY, segs: 24 });
  b.hollowZ(0.038, 0.035, 0.014, mats.matteMetal, { y: scopeY, z: -0.013, segs: 24 });

  // Central turret saddle + 3 Oversized Knurled Adjustment Turrets
  b.rbox(0.078, 0.078, 0.088, mats.matteMetal, { y: scopeY, z: 0.252, radius: 0.010 });
  b.knurledKnob(0, scopeY + 0.056, 0.252, 0.025, 0.036, mats.steel, { axis: 'y', ribs: 18 });
  b.cylY(0.0255, 0.0255, 0.006, mats.brass, { y: scopeY + 0.040, z: 0.252, segs: 20 });
  b.knurledKnob(-0.052, scopeY, 0.252, 0.021, 0.028, mats.steel, { axis: 'x', ribs: 16 });
  b.knurledKnob(0.052, scopeY, 0.252, 0.022, 0.030, mats.steel, { axis: 'x', ribs: 16 });
  b.cylX(0.0225, 0.0225, 0.005, trimMat, { x: 0.040, y: scopeY, z: 0.252, segs: 20 });

  b.collar(0.060, 0.057, 0.006, mats.steel, { y: scopeY, z: 0.591, segs: 24 });
  b.collar(0.050, 0.047, 0.009, mats.steel, { y: scopeY, z: -0.009, segs: 22 });
  // Contrasting graduated scale on the exposed shoulder of the optic.
  for (let i = -6; i <= 6; i++) {
    const a = i * 0.183;
    b.rbox(0.002, 0.002, i % 3 === 0 ? 0.015 : 0.008, mats.chrome,
      { x: Math.sin(a) * 0.049, y: scopeY + Math.cos(a) * 0.049, z: 0.044, rz: -a });
  }
  b.rbox(0.063, 0.016, 0.244, mats.steel, { y: 0.166, z: 0.231, radius: 0.003 });
  for (const rz of [0.165, 0.340]) {
    b.hollowZ(0.043, 0.032, 0.036, mats.steel, { y: scopeY, z: rz, segs: 24, lipBevel: 0.002 });
    b.rbox(0.058, 0.068, 0.038, mats.steel, { y: scopeY - 0.056, z: rz, radius: 0.005 });
    for (const side of [-1, 1]) {
      b.rbox(0.018, 0.016, 0.036, mats.steel, { x: side * 0.044, y: scopeY, z: rz, radius: 0.003 });
      b.screw(side * 0.044, scopeY + 0.010, rz - 0.009, 0.0045, mats.chrome, { axis: 'y', darkMat: mats.boreDark });
      b.screw(side * 0.044, scopeY + 0.010, rz + 0.009, 0.0045, mats.chrome, { axis: 'y', darkMat: mats.boreDark });
    }
    b.screw(0.032, scopeY - 0.072, rz, 0.0065, mats.chrome, { axis: 'x', darkMat: mats.boreDark });
  }

  // Bishop Laser Sight Beam originating cleanly from PEQ-15 emitter
  const laserGeo = new THREE.CylinderGeometry(0.008, 0.008, 18, 6, 1, true);
  laserGeo.rotateX(Math.PI / 2);
  laserGeo.translate(0, 0, 9);
  const laserMat = new THREE.MeshBasicMaterial({
    color: color === 'w' ? 0xffe066 : 0xff2b55,
    transparent: true,
    depthWrite: false,
    opacity: 0.45
  });
  const laserMesh = new THREE.Mesh(laserGeo, laserMat);
  laserMesh.position.copy(emitter);
  b.group.add(laserMesh);

  return { muzzleOffset: new THREE.Vector3(0, 0.096, 1.476), laserMesh };
}

// ===========================================================================
// 4. ROOK — HEAVY ANTI-ARMOR ROCKET LAUNCHER (Carl Gustaf M4 / AT4 Hybrid)
// ===========================================================================
function buildRocketLauncher(b, mats, trimMat) {
  const tubeY = 0.065;

  // --- Horizontally Stenciled Composite Launch Tube ---
  const mainTubeGeo = new THREE.CylinderGeometry(0.118, 0.118, 1.06, 32, 1, true);
  mainTubeGeo.rotateX(Math.PI / 2);
  b.addMesh(mainTubeGeo, mats.ordnanceTube, { y: tubeY, z: 0.21 });
  b.cylZ(0.104, 0.104, 1.15, mats.boreDark, { y: tubeY, z: 0.21, segs: 24 });

  // --- Flared Venturi Backblast Exhaust Cone (Rear -Z) ---
  const venturiPts = [
    [0.106, -0.30], [0.130, -0.30], [0.132, -0.32],
    [0.118, -0.34], [0.120, -0.37],
    [0.170, -0.53], [0.176, -0.538], [0.176, -0.562],
    [0.162, -0.566], [0.150, -0.558], [0.102, -0.38]
  ];
  b.lathe(venturiPts.reverse(), mats.steel, { y: tubeY, segs: 32 });
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    b.rbox(0.011, 0.018, 0.168, mats.matteMetal, {
      x: Math.cos(a) * 0.146, y: tubeY + Math.sin(a) * 0.146, z: -0.452,
      rz: a, ry: -0.30, radius: 0.002
    }).rotation.order = 'ZYX';
  }
  b.hollowZ(0.184, 0.160, 0.036, mats.rubber, { y: tubeY, z: -0.552, segs: 30, lipBevel: 0.008 });
  b.hollowZ(0.142, 0.116, 0.036, mats.matteMetal, { y: tubeY, z: -0.312, segs: 28 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    b.cylZ(0.0065, 0.0065, 0.044, mats.chrome, {
      x: Math.cos(a) * 0.133, y: tubeY + Math.sin(a) * 0.133, z: -0.312, segs: 6
    });
  }
  b.rbox(0.032, 0.056, 0.095, mats.steel, { x: -0.138, y: tubeY + 0.025, z: -0.325, radius: 0.005 });

  // --- Raised Steel Saddle Clamps & Heat-Ribbed Middle Sleeve ---
  for (const cz of [-0.14, 0.08, 0.34, 0.56]) {
    b.collar(0.129, 0.117, 0.034, mats.matteMetal, { y: tubeY, z: cz, segs: 28, lipBevel: 0.003 });
    for (const side of [-1, 1]) {
      b.rbox(0.018, 0.030, 0.032, mats.steel, { x: side * 0.128, y: tubeY, z: cz, radius: 0.003 });
      b.screw(side * 0.136, tubeY, cz, 0.0055, mats.chrome, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
    }
  }
  for (let i = 0; i < 5; i++) {
    b.collar(0.127, 0.117, 0.016, mats.ordnanceMetal, { y: tubeY, z: 0.145 + i * 0.034, segs: 28, lipBevel: 0.002 });
  }

  for (const z of [-0.312, 0.56]) {
    b.rbox(0.018, 0.053, 0.091, mats.steel, { x: 0.129, y: tubeY, z, radius: 0.004 });
    b.rbox(0.009, 0.026, 0.075, mats.ordnanceMetal, { x: 0.141, y: tubeY, z, radius: 0.003 });
    b.cylY(0.009, 0.009, 0.057, mats.chrome, { x: 0.142, y: tubeY, z: z - 0.037 });
    b.rbox(0.014, 0.031, 0.015, mats.warheadYellow, { x: 0.143, y: tubeY, z: z + 0.025 });
  }

  // --- Heavy Flared Front Muzzle Bell & Shock Bumper ---
  const frontPts = [
    [0.116, 0.72], [0.134, 0.74], [0.138, 0.84], [0.138, 1.032],
    [0.152, 1.060], [0.152, 1.12], [0.116, 1.12], [0.104, 1.09], [0.104, 0.72]
  ];
  b.lathe(frontPts, mats.matteMetal, { y: tubeY, segs: 32 });
  b.hollowZ(0.160, 0.138, 0.058, mats.rubber, { y: tubeY, z: 1.097, segs: 32, lipBevel: 0.009 });
  b.collar(0.141, 0.132, 0.020, trimMat, { y: tubeY, z: 0.790, segs: 32 });
  b.collar(0.141, 0.136, 0.016, mats.warheadYellow, { y: tubeY, z: 1.025, segs: 32 });
  for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8;
    b.rbox(0.011, 0.023, 0.177, mats.ordnanceMetal, {
      x: 0.140 * Math.cos(a), y: tubeY + 0.140 * Math.sin(a), z: 0.911, rz: a, radius: 0.003
    });
  }

  // Recessed coloured nose and swept fins, visible from the front.
  b.lathe([[0.083, 0.81], [0.086, 0.92], [0.078, 0.975], [0.050, 1.012],
    [0.021, 1.050]], mats.warheadRed, { y: tubeY, segs: 24 });
  b.cylZ(0.077, 0.081, 0.016, mats.warheadYellow, { y: tubeY, z: 0.972 });
  b.cylZ(0.016, 0.023, 0.021, mats.copper, { y: tubeY, z: 1.057 });
  const fin = outline([[0.922, 0.070], [0.930, 0.101], [0.991, 0.100], [1.028, 0.036]]);
  for (let i = 0; i < 6; i++) {
    b.sideProfile(fin, mats.steel, {
      y: tubeY, rz: i * Math.PI / 3, width: 0.009, bevel: 0.001, bevelThickness: 0.001, bevelSegments: 1
    });
  }

  // --- Fire-Control Spine, Braided Firing Conduit, Shoulder Rest & Twin Grips ---
  b.rbox(0.056, 0.032, 0.84, mats.matteMetal, { y: -0.068, z: 0.22, radius: 0.006 });
  // Braided firing linkage conduit connecting fire-control box back to breech firing pin!
  b.tube([
    [-0.032, -0.068, 0.16],
    [-0.088, -0.065, -0.06],
    [-0.125, -0.018, -0.24],
    [-0.132, tubeY + 0.015, -0.31]
  ], 0.009, mats.steel, { tubularSegs: 22, radialSegs: 8 });

  const shRest = new THREE.Shape();
  shRest.moveTo(-0.20, -0.056);
  shRest.lineTo(0.04, -0.056);
  shRest.lineTo(0.02, -0.105);
  shRest.quadraticCurveTo(-0.08, -0.145, -0.19, -0.100);
  shRest.closePath();
  b.sideProfile(shRest, mats.rubber, { width: 0.095, bevel: 0.012, bevelThickness: 0.012, bevelSegments: 2 });

  const rGrip = new THREE.Shape();
  rGrip.moveTo(0.185, -0.068);
  rGrip.lineTo(0.268, -0.068);
  rGrip.lineTo(0.240, -0.238);
  rGrip.lineTo(0.158, -0.228);
  rGrip.closePath();
  b.sideProfile(rGrip, mats.gripStipple, { width: 0.066, bevel: 0.009, bevelThickness: 0.009, bevelSegments: 2, uvScale: 4.5 });

  const rTg = new THREE.Shape();
  rTg.moveTo(0.250, -0.072);
  rTg.lineTo(0.365, -0.072);
  rTg.lineTo(0.348, -0.152);
  rTg.lineTo(0.244, -0.152);
  rTg.closePath();
  const rTgH = new THREE.Path();
  rTgH.moveTo(0.262, -0.085);
  rTgH.lineTo(0.348, -0.085);
  rTgH.lineTo(0.336, -0.138);
  rTgH.lineTo(0.258, -0.138);
  rTgH.closePath();
  rTg.holes.push(rTgH);
  b.sideProfile(rTg, mats.steel, { width: 0.042, bevel: 0.003, bevelThickness: 0.003, bevelSegments: 1 });
  b.rbox(0.018, 0.048, 0.016, mats.warheadRed, { y: -0.110, z: 0.295, rx: 0.22, radius: 0.003 });
  b.cylX(0.018, 0.018, 0.016, mats.steel, { x: 0.036, y: -0.082, z: 0.232 });
  b.rbox(0.012, 0.010, 0.038, mats.warheadRed, { x: 0.045, y: -0.082, z: 0.245, radius: 0.002 });

  // Forward Vertical Support Grip
  b.rbox(0.056, 0.036, 0.072, mats.steel, { y: -0.088, z: 0.560, radius: 0.005 });
  b.cylY(0.025, 0.027, 0.145, mats.gripStipple, { y: -0.168, z: 0.562, rx: -0.12, segs: 16 });
  b.cylY(0.030, 0.030, 0.014, trimMat, { y: -0.240, z: 0.571, rx: -0.12, segs: 16 });

  // --- Side-Mounted Armored Optical Rangefinder Sight (+X, Prominent in FPS!) ---
  b.rbox(0.088, 0.024, 0.125, mats.steel, { x: 0.148, y: tubeY + 0.042, z: 0.220, rz: 0.42, radius: 0.004 });
  b.screw(0.132, tubeY + 0.042, 0.180, 0.006, mats.chrome, { axis: 'y', darkMat: mats.boreDark });
  b.screw(0.132, tubeY + 0.042, 0.260, 0.006, mats.chrome, { axis: 'y', darkMat: mats.boreDark });
  const optX = 0.195, optY = tubeY + 0.095;
  b.rbox(0.082, 0.092, 0.225, mats.ordnanceMetal, { x: optX, y: optY, z: 0.225, radius: 0.012 });
  // Protective rubber side armor rail & slim metallic trim
  b.rbox(0.088, 0.026, 0.180, mats.rubber, { x: optX, y: optY - 0.022, z: 0.225, radius: 0.005 });
  b.rbox(0.086, 0.012, 0.155, trimMat, { x: optX, y: optY + 0.026, z: 0.225, radius: 0.003 });
  b.hollowZ(0.032, 0.025, 0.052, mats.matteMetal, { x: optX + 0.006, y: optY + 0.010, z: 0.352, segs: 22 });
  b.cylZ(0.025, 0.025, 0.008, mats.opticGlass, { x: optX + 0.006, y: optY + 0.010, z: 0.340, segs: 20 });
  b.hollowZ(0.016, 0.011, 0.026, mats.steel, { x: optX - 0.014, y: optY - 0.024, z: 0.344, segs: 16 });
  b.cylZ(0.011, 0.011, 0.006, mats.opticGlass, { x: optX - 0.014, y: optY - 0.024, z: 0.342, segs: 14 });
  b.lathe([
    [0.026, 0.11], [0.029, 0.095], [0.024, 0.080], [0.032, 0.062],
    [0.036, 0.042], [0.026, 0.042], [0.022, 0.095]
  ].reverse(), mats.rubber, { x: optX + 0.006, y: optY + 0.010, segs: 22 });
  b.cylZ(0.022, 0.022, 0.006, mats.opticGlass, { x: optX + 0.006, y: optY + 0.010, z: 0.105, segs: 18 });
  b.collar(0.034, 0.028, 0.012, mats.steel, { x: optX + 0.006, y: optY + 0.010, z: 0.109, segs: 20 });
  for (let i = 0; i < 3; i++) {
    b.cylX(0.008, 0.008, 0.006, i === 0 ? mats.warheadYellow : mats.steel,
      { x: optX + 0.043, y: optY + 0.004, z: 0.150 + i * 0.025 });
  }
  b.knurledKnob(optX, optY + 0.060, 0.235, 0.024, 0.026, mats.matteMetal, { axis: 'y', ribs: 16 });
  b.cylY(0.0245, 0.0245, 0.004, mats.brass, { x: optX, y: optY + 0.050, z: 0.235, segs: 18 });
  b.cylZ(0.005, 0.005, 0.006, mats.tritiumGreen, { x: optX + 0.028, y: optY + 0.026, z: 0.112, segs: 10 });

  // --- Top Tubular Steel Carry Handle & Flip-Up Iron Sights ---
  b.tube([
    [0, tubeY + 0.120, 0.04],
    [0, tubeY + 0.215, 0.08],
    [0, tubeY + 0.222, 0.34],
    [0, tubeY + 0.120, 0.38]
  ], 0.016, mats.steel, { tubularSegs: 24, radialSegs: 12 });
  b.cylZ(0.024, 0.024, 0.20, mats.rubber, { y: tubeY + 0.220, z: 0.21, segs: 16 });
  for (const sz of [-0.14, 0.72]) {
    b.rbox(0.038, 0.018, 0.036, mats.steel, { y: tubeY + 0.134, z: sz, radius: 0.003 });
    b.hollowZ(0.022, 0.016, 0.016, mats.matteMetal, { y: tubeY + 0.162, z: sz, segs: 18 });
    b.rbox(0.004, 0.018, 0.008, mats.fiberRed, { y: tubeY + 0.156, z: sz, radius: 0.001 });
  }

  return { muzzleOffset: new THREE.Vector3(0, tubeY, 1.126) };
}

// ===========================================================================
// 5. QUEEN — M134D ROTARY MINIGUN (6-Barrel Electric Vulcan + Linked Belt)
// ===========================================================================
function buildRotaryMinigun(b, mats, trimMat) {
  const axisY = 0.025;

  // --- Heavy Machined Cylindrical Rotor Housing ---
  const housingPts = [
    [0, -0.155], [0.115, -0.155], [0.132, -0.140], [0.158, -0.140], [0.158, -0.110],
    [0.144, -0.104], [0.144, 0.285],
    [0.160, 0.292], [0.160, 0.330], [0.138, 0.342], [0.118, 0.342], [0.118, 0.320]
  ];
  b.lathe(housingPts, mats.matteMetal, { y: axisY, segs: 32 });

  // Bolted flange rings with slim metallic trim + 12 hex bolts each
  for (const fz of [-0.125, 0.312]) {
    b.collar(0.162, 0.156, 0.012, trimMat, { y: axisY, z: fz, segs: 32, lipBevel: 0.002 });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      b.cylZ(0.0065, 0.0065, 0.040, mats.chrome, {
        x: Math.cos(a) * 0.151, y: axisY + Math.sin(a) * 0.151, z: fz, segs: 6
      });
    }
  }
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    b.rbox(0.016, 0.016, 0.38, mats.steel, {
      x: Math.cos(a) * 0.146, y: axisY + Math.sin(a) * 0.146, z: 0.09, rz: a, radius: 0.003
    });
  }

  // --- Piggybacked Finned Electric Drive Motor + Braided Power Cables ---
  const motY = axisY + 0.198;
  b.cylZ(0.066, 0.066, 0.30, mats.steel, { y: motY, z: 0.08, segs: 24 });
  for (let i = 0; i < 8; i++) {
    b.cylZ(0.074, 0.074, 0.011, mats.matteMetal, { y: motY, z: -0.02 + i * 0.026, segs: 24 });
  }
  b.cylZ(0.062, 0.056, 0.036, mats.brass, { y: motY, z: -0.082, segs: 20 });
  b.cylZ(0.050, 0.046, 0.008, mats.matteMetal, { y: motY, z: -0.103, segs: 20 });
  b.cylZ(0.023, 0.018, 0.010, trimMat, { y: motY, z: -0.108, segs: 12 });
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5;
    b.rbox(0.017, 0.008, 0.003, mats.boreDark, {
      x: 0.034 * Math.cos(a), y: motY + 0.034 * Math.sin(a), z: -0.107, rz: a + 0.27
    });
  }
  for (const side of [-1, 1]) {
    b.cylZ(0.013, 0.014, 0.022, mats.steel, { x: side * 0.046, y: motY - 0.015, z: -0.101 });
    b.rbox(0.024, 0.172, 0.033, mats.steel, {
      x: side * 0.119, y: axisY + 0.010, z: -0.200, radius: 0.004
    });
  }
  b.rbox(0.115, 0.125, 0.088, mats.matteMetal, { y: axisY + 0.155, z: 0.235, radius: 0.014 });
  b.screw(0.058, axisY + 0.175, 0.235, 0.007, mats.chrome, { axis: 'x', darkMat: mats.boreDark });
  b.screw(-0.058, axisY + 0.175, 0.235, 0.007, mats.chrome, { axis: '-x', darkMat: mats.boreDark });

  b.tube([
    [0.045, motY - 0.015, -0.075],
    [0.105, motY - 0.035, -0.140],
    [0.135, axisY + 0.055, -0.130],
    [0.118, axisY - 0.045, -0.055]
  ], 0.011, mats.carbon, { tubularSegs: 16, radialSegs: 8 });
  b.tube([
    [-0.045, motY - 0.015, -0.075],
    [-0.108, motY - 0.045, -0.138],
    [-0.132, axisY + 0.035, -0.120],
    [-0.112, axisY - 0.055, -0.048]
  ], 0.010, mats.carbon, { tubularSegs: 16, radialSegs: 8 });

  // --- Chainsaw Top Carry Handle ---
  b.tube([
    [-0.122, axisY + 0.095, 0.295],
    [-0.128, axisY + 0.295, 0.305],
    [-0.085, axisY + 0.325, 0.395],
    [0.085, axisY + 0.325, 0.395],
    [0.128, axisY + 0.295, 0.305],
    [0.122, axisY + 0.095, 0.295]
  ], 0.018, mats.steel, { tubularSegs: 26, radialSegs: 8 });
  b.cylX(0.027, 0.027, 0.175, mats.gripStipple, { y: axisY + 0.325, z: 0.395, segs: 18 });
  for (const side of [-1, 1]) {
    b.cylX(0.029, 0.029, 0.010, trimMat, { x: side * 0.085, y: axisY + 0.325, z: 0.395, segs: 18 });
  }

  // --- Rear Dual Spade Firing Grips + Twin Thumb Paddles ---
  b.rbox(0.245, 0.042, 0.046, mats.steel, { y: axisY + 0.010, z: -0.205, radius: 0.008 });
  b.cylZ(0.055, 0.068, 0.065, mats.matteMetal, { y: axisY + 0.010, z: -0.175, segs: 20 });
  for (const side of [-1, 1]) {
    b.cylY(0.021, 0.023, 0.175, mats.gripStipple, { x: side * 0.132, y: axisY + 0.010, z: -0.242, segs: 16 });
    b.rbox(0.028, 0.022, 0.072, mats.steel, { x: side * 0.124, y: axisY + 0.095, z: -0.222, radius: 0.005 });
    b.rbox(0.028, 0.022, 0.072, mats.steel, { x: side * 0.124, y: axisY - 0.075, z: -0.222, radius: 0.005 });
    b.rbox(0.028, 0.044, 0.014, mats.shellRed, { x: side * 0.072, y: axisY + 0.048, z: -0.232, rx: -0.2, radius: 0.003 });
  }

  b.rbox(0.164, 0.017, 0.018, mats.matteMetal, { y: axisY + 0.042, z: -0.225, radius: 0.003 });
  b.cylZ(0.015, 0.015, 0.021, trimMat, { y: axisY + 0.040, z: -0.235 });
  // --- Left-Side Ribbed Delinker Feeder Housing + Stenciled 7.62mm Ammo Box + Linked Belt (+X) ---
  b.rbox(0.096, 0.138, 0.215, mats.steel, { x: 0.168, y: axisY - 0.015, z: 0.075, rz: -0.24, radius: 0.010 });
  // Ribbed dark steel feeder cover + slim beveled team trim bar (no flat glowing plate!)
  b.rbox(0.014, 0.104, 0.184, mats.matteMetal, { x: 0.214, y: axisY - 0.024, z: 0.075, rz: -0.24, radius: 0.004 });
  for (let i = 0; i < 3; i++) {
    b.rbox(0.012, 0.012, 0.160, mats.steel, { x: 0.221, y: axisY + 0.006 - i * 0.026, z: 0.075, rz: -0.24, radius: 0.002 });
  }
  b.rbox(0.008, 0.012, 0.165, trimMat, { x: 0.223, y: axisY + 0.026, z: 0.075, rz: -0.24, radius: 0.002 });
  for (const rz of [-0.005, 0.075, 0.155]) {
    b.screw(0.222, axisY + 0.016, rz, 0.0058, mats.chrome, { axis: 'x', darkMat: mats.boreDark });
    b.screw(0.210, axisY - 0.058, rz, 0.0058, mats.chrome, { axis: 'x', darkMat: mats.boreDark });
  }

  // Under-slung Stenciled 7.62mm NATO Steel Ammo Can with Brass Clasps!
  const ammoBoxGeo = new THREE.BoxGeometry(0.215, 0.165, 0.285);
  // Reserve stencil UVs for the two long faces. The short ends stay plain.
  const boxUV = ammoBoxGeo.attributes.uv;
  for (let i = 8; i < boxUV.count; i++) boxUV.setXY(i, 0.15, 0.18);
  b.addMesh(ammoBoxGeo, mats.ammoBox, { x: 0.035, y: axisY - 0.225, z: 0.065 });
  b.rbox(0.228, 0.026, 0.298, mats.matteMetal, { x: 0.035, y: axisY - 0.145, z: 0.065, radius: 0.006 });
  b.rbox(0.018, 0.052, 0.034, mats.brass, { x: 0.145, y: axisY - 0.190, z: 0.125, radius: 0.003 });
  b.rbox(0.018, 0.052, 0.034, mats.brass, { x: 0.145, y: axisY - 0.190, z: 0.005, radius: 0.003 });

  b.rbox(0.222, 0.018, 0.294, mats.matteMetal, { x: 0.035, y: axisY - 0.305, z: 0.065, radius: 0.003 });
  for (const z of [-0.070, 0.200]) {
    b.rbox(0.220, 0.156, 0.014, mats.matteMetal, { x: 0.035, y: axisY - 0.225, z, radius: 0.003 });
  }
  // Visible Linked 7.62mm Brass Cartridge Belt curving from Ammo Can into Delinker!
  const beltCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.148, axisY - 0.172, 0.075),
    new THREE.Vector3(0.243, axisY - 0.155, 0.057),
    new THREE.Vector3(0.265, axisY - 0.065, 0.052),
    new THREE.Vector3(0.192, axisY - 0.020, 0.075)
  ]);
  const beltCount = 12;
  for (let i = 0; i < beltCount; i++) {
    const t = i / (beltCount - 1);
    const p = beltCurve.getPointAt(t);
    const tan = beltCurve.getTangentAt(t);
    const roll = Math.atan2(tan.y, tan.x);
    b.cartridge762(p.x, p.y, p.z, mats, { rz: roll, scale: 1.48 });
    b.rbox(0.027, 0.026, 0.016, mats.matteMetal, { x: p.x, y: p.y, z: p.z - 0.014, rz: roll, radius: 0.001 });
  }
  b.rbox(0.072, 0.068, 0.135, mats.matteMetal, { x: -0.155, y: axisY - 0.055, z: 0.085, rz: 0.55, radius: 0.006 });

  b.rbox(0.065, 0.035, 0.098, mats.boreDark, { x: -0.172, y: axisY - 0.085, z: 0.085, rz: 0.55, radius: 0.003 });

  // --- SPINNING 6-BARREL CLUSTER (`barrelSpinGroup`) ---
  const barrelSpinGroup = new THREE.Group();
  barrelSpinGroup.position.set(0, axisY, 0.335);
  b.group.add(barrelSpinGroup);

  // Dark parkerized fluted steel central rotor shaft (lets the 6 blued barrels take center stage!)
  b.cylZ(0.024, 0.024, 0.86, mats.matteMetal, { z: 0.43, segs: 16, parent: barrelSpinGroup });
  b.lathe([
    [0.024, 0.85], [0.016, 0.89], [0.006, 0.905], [0, 0.905]
  ], mats.steel, { segs: 16, parent: barrelSpinGroup });

  const barrelRingR = 0.094;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const bx = Math.cos(a) * barrelRingR;
    const by = Math.sin(a) * barrelRingR;
    b.cylZ(0.027, 0.029, 0.12, mats.matteMetal, { x: bx, y: by, z: 0.06, segs: 14, parent: barrelSpinGroup });
    b.cylZ(0.021, 0.024, 0.64, mats.steel, { x: bx, y: by, z: 0.44, segs: 14, parent: barrelSpinGroup });
    b.hollowZ(0.023, 0.014, 0.16, mats.heatSteel, { x: bx, y: by, z: 0.835, segs: 12, lipBevel: 0.002, parent: barrelSpinGroup });
    b.cylZ(0.014, 0.014, 0.03, mats.boreDark, { x: bx, y: by, z: 0.842, segs: 10, parent: barrelSpinGroup });
  }

  const addClampDisc = (zPos, thickness, rOuter, hasTrim = false) => {
    const holes = [circlePoints(0.024, 16)];
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3;
      const radius = zPos < 0.12 ? 0.029 : 0.024;
      holes.push(circlePoints(radius, 10, Math.cos(a) * barrelRingR, Math.sin(a) * barrelRingR));
      const mid = a + Math.PI / 6;
      const vent = [[0.039 * Math.cos(mid), 0.039 * Math.sin(mid)]];
      for (const offset of [-0.19, 0, 0.19]) {
        vent.push([0.098 * Math.cos(mid + offset), 0.098 * Math.sin(mid + offset)]);
      }
      holes.push(vent);
      b.cylZ(0.006, 0.006, thickness * 1.12, mats.chrome, {
        x: Math.cos(mid) * (rOuter - 0.017), y: Math.sin(mid) * (rOuter - 0.017), z: zPos,
        segs: 6, parent: barrelSpinGroup
      });
    }
    b.crossSection(outline(circlePoints(rOuter, 30), holes), mats.matteMetal, {
      z: zPos, length: thickness, bevel: 0, parent: barrelSpinGroup
    });
    if (hasTrim) {
      b.collar(rOuter + 0.003, rOuter - 0.003, thickness * 0.32, trimMat,
        { z: zPos, segs: 30, parent: barrelSpinGroup });
    }
  };
  addClampDisc(0.09, 0.044, 0.132, false);
  addClampDisc(0.45, 0.048, 0.134, true);
  addClampDisc(0.76, 0.056, 0.136, true);

  // The six projecting tips stay separated in silhouette as the rotor turns.
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const x = Math.cos(a) * barrelRingR, y = Math.sin(a) * barrelRingR;
    b.collar(0.026, 0.022, 0.016, mats.steel, { x, y, z: 0.898, segs: 12, parent: barrelSpinGroup });
    for (const side of [-1, 1]) {
      b.rbox(0.003, 0.010, 0.044, mats.boreDark, {
        x: x + side * 0.022 * Math.cos(a), y: y + side * 0.022 * Math.sin(a),
        z: 0.852, rz: a, parent: barrelSpinGroup
      });
    }
  }

  return { muzzleOffset: new THREE.Vector3(0, axisY, 1.250), barrelSpinGroup };
}

// ===========================================================================
// 6. KING — SOVEREIGN GOLDEN PLASMA CANNON (Burnished 18k Gold + Blued Steel + Cyan Core)
// ===========================================================================
function buildGoldenPlasmaCannon(b, mats, trimMat, color) {
  const axisY = 0.048;
  const royalWood = color === 'w' ? mats.ivory : mats.ebony;

  // --- Sculpted Dark Blued-Steel Sovereign Chassis & Thumbhole Stock ---
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-0.345, 0.082);
  bodyShape.lineTo(-0.085, 0.118);
  bodyShape.lineTo(0.415, 0.138);
  bodyShape.lineTo(0.435, 0.095);
  bodyShape.lineTo(0.435, -0.052);
  bodyShape.lineTo(0.140, -0.052);
  bodyShape.lineTo(0.045, -0.025);
  bodyShape.lineTo(-0.085, -0.045);
  bodyShape.lineTo(-0.185, -0.095);
  bodyShape.lineTo(-0.345, -0.105);
  bodyShape.closePath();
  const kHole = new THREE.Path();
  kHole.moveTo(-0.305, 0.045);
  kHole.lineTo(-0.125, 0.068);
  kHole.lineTo(-0.155, -0.052);
  kHole.lineTo(-0.305, -0.068);
  kHole.closePath();
  bodyShape.holes.push(kHole);
  b.sideProfile(bodyShape, mats.matteMetal, {
    width: 0.134, bevel: 0.010, bevelThickness: 0.010, bevelSegments: 2, creaseDeg: 36
  });

  // --- Rich Burnished 18k Royal Gold Sculpted Armor Shroud Plates ---
  const shroudShape = new THREE.Shape();
  shroudShape.moveTo(-0.065, 0.120);
  shroudShape.lineTo(0.398, 0.142);
  shroudShape.lineTo(0.442, 0.102);
  shroudShape.lineTo(0.442, -0.008);
  shroudShape.lineTo(0.382, -0.046);
  shroudShape.lineTo(0.075, -0.046);
  shroudShape.lineTo(-0.065, 0.010);
  shroudShape.closePath();
  for (const side of [-1, 1]) {
    b.sideProfile(shroudShape, mats.gold, {
      x: side * 0.068, width: 0.024, bevel: 0.006, bevelThickness: 0.006, bevelSegments: 2, creaseDeg: 34
    });
    // Dark recessed steel armor bevel channel + heirloom wood/ivory inlay medallion
    b.rbox(0.012, 0.062, 0.270, mats.steel, { x: side * 0.079, y: 0.056, z: 0.165, radius: 0.005 });
    b.rbox(0.010, 0.046, 0.244, royalWood, { x: side * 0.083, y: 0.056, z: 0.165, radius: 0.004 });
    b.rbox(0.008, 0.012, 0.210, trimMat, { x: side * 0.087, y: 0.056, z: 0.165, radius: 0.002 });
    // Recessed dark louvers + electric cyan plasma heat-vent gills
    for (let i = 0; i < 4; i++) {
      const vz = 0.322 + i * 0.028;
      b.rbox(0.012, 0.042, 0.018, mats.boreDark, { x: side * 0.080, y: 0.056, z: vz, rx: -0.22, radius: 0.002 });
      b.rbox(0.008, 0.032, 0.008, mats.plasmaGlow, { x: side * 0.083, y: 0.056, z: vz, rx: -0.22, radius: 0.0015 });
    }
    for (const bz of [-0.015, 0.365]) {
      b.screw(side * 0.080, 0.105, bz, 0.0065, mats.steel, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
      b.screw(side * 0.080, -0.005, bz + 0.04, 0.0065, mats.steel, { axis: side > 0 ? 'x' : '-x', darkMat: mats.boreDark });
    }
  }

  // A stepped crest on each shoulder reads from above and in side profile.
  const crown = outline([[-0.064, 0], [-0.076, 0.061], [-0.040, 0.038],
    [-0.027, 0.070], [-0.014, 0.042], [0, 0.087], [0.014, 0.042],
    [0.027, 0.070], [0.040, 0.038], [0.076, 0.061], [0.064, 0]]);
  for (const side of [-1, 1]) {
    b.sideProfile(crown, mats.gold, {
      x: side * 0.063, y: 0.131, z: 0.338, width: 0.014, bevel: 0.002, bevelThickness: 0.002
    });
    b.rbox(0.020, 0.013, 0.144, mats.steel, {
      x: side * 0.063, y: 0.146, z: 0.338, radius: 0.003
    });
    b.addMesh(new THREE.OctahedronGeometry(0.012), mats.plasmaGlow,
      { x: side * 0.070, y: 0.164, z: 0.338, sy: 1.4 });
    for (const z of [0.087, 0.165, 0.243]) {
      b.rbox(0.013, 0.021, 0.021, mats.gold, { x: side * 0.092, y: 0.056, z, rx: Math.PI / 4 });
    }
  }

  // Rubber buttpad + inlaid satin boxwood-ivory / ebony cheek pad + gold accent bevel
  b.rbox(0.138, 0.194, 0.030, mats.rubber, { y: -0.012, z: -0.360, radius: 0.009 });
  b.rbox(0.124, 0.022, 0.190, royalWood, { y: 0.118, z: -0.210, rx: -0.14, radius: 0.008 });
  b.rbox(0.138, 0.010, 0.090, mats.gold, { y: -0.104, z: -0.285, radius: 0.003 });

  // Sculpted Royal Pistol Grip + Gold Trigger Guard + Curved Gold Trigger
  const kGrip = new THREE.Shape();
  kGrip.moveTo(-0.012, -0.015);
  kGrip.lineTo(-0.088, -0.032);
  kGrip.bezierCurveTo(-0.115, -0.095, -0.128, -0.160, -0.136, -0.212);
  kGrip.lineTo(-0.044, -0.224);
  kGrip.bezierCurveTo(-0.034, -0.155, -0.020, -0.085, 0.005, -0.032);
  kGrip.closePath();
  b.sideProfile(kGrip, royalWood, { width: 0.082, bevel: 0.010, bevelThickness: 0.010, bevelSegments: 2 });
  b.rbox(0.092, 0.018, 0.102, mats.gold, { y: -0.222, z: -0.090, rx: 0.12, radius: 0.005 });

  const ktg = new THREE.Shape();
  ktg.moveTo(0.002, -0.020);
  ktg.lineTo(0.148, -0.020);
  ktg.lineTo(0.132, -0.098);
  ktg.lineTo(-0.010, -0.098);
  ktg.closePath();
  const ktgH = new THREE.Path();
  ktgH.moveTo(0.016, -0.034);
  ktgH.lineTo(0.130, -0.034);
  ktgH.lineTo(0.118, -0.084);
  ktgH.lineTo(0.010, -0.084);
  ktgH.closePath();
  ktg.holes.push(ktgH);
  b.sideProfile(ktg, mats.gold, { width: 0.044, bevel: 0.0035, bevelThickness: 0.0035, bevelSegments: 2 });
  b.rbox(0.016, 0.048, 0.014, mats.gold, { y: -0.056, z: 0.062, rx: 0.20, radius: 0.003 });

  // --- Underside Detachable Glowing Plasma Energy Cell Cartridge ---
  b.rbox(0.092, 0.145, 0.175, mats.matteMetal, { y: -0.115, z: 0.275, rx: -0.08, radius: 0.010 });
  b.rbox(0.098, 0.022, 0.184, mats.gold, { y: -0.192, z: 0.268, rx: -0.08, radius: 0.005 });
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      b.rbox(0.008, 0.018, 0.110, mats.plasmaGlow, {
        x: side * 0.046, y: -0.085 - i * 0.034, z: 0.275, rx: -0.08, radius: 0.003
      });
    }
  }

  for (const side of [-1, 1]) {
    for (const z of [0.206, 0.343]) {
      b.rbox(0.017, 0.132, 0.018, mats.steel, {
        x: side * 0.046, y: -0.116, z, rx: -0.08, radius: 0.003
      });
    }
    b.tube([[side * 0.05, -0.145, 0.341], [side * 0.092, -0.150, 0.387],
      [side * 0.092, -0.107, 0.450], [side * 0.066, -0.040, 0.453]],
      0.012, mats.carbon, { tubularSegs: 12, radialSegs: 7 });
  }
  // --- Rear Illuminated Charge Gauge Bar (Facing FPS Player!) ---
  b.rbox(0.084, 0.036, 0.026, mats.matteMetal, { y: 0.132, z: -0.058, rx: -0.35, radius: 0.004 });
  for (let i = 0; i < 4; i++) {
    b.rbox(0.012, 0.015, 0.006, mats.plasmaGlow, {
      x: -0.027 + i * 0.018, y: 0.132, z: -0.072, rx: -0.35, radius: 0.0015
    });
  }

  // --- OPEN TWIN MAGNETIC ACCELERATOR RAILS & EXPOSED PLASMA CORE ---
  const railProfile = chamferRectShape(0.086, 0.044, 0.014, 0.010);
  b.crossSection(railProfile, mats.gold, { y: axisY + 0.122, z: 0.725, length: 0.625, bevel: 0.004, bevelThickness: 0.004 });
  b.crossSection(railProfile, mats.gold, { y: axisY - 0.122, z: 0.725, length: 0.625, bevel: 0.004, bevelThickness: 0.004 });
  // Dark blued-steel inner magnetic rail electrodes
  b.rbox(0.048, 0.020, 0.60, mats.matteMetal, { y: axisY + 0.096, z: 0.725, radius: 0.003 });
  b.rbox(0.048, 0.020, 0.60, mats.matteMetal, { y: axisY - 0.096, z: 0.725, radius: 0.003 });
  for (const side of [-1, 1]) {
    b.cylZ(0.012, 0.012, 0.60, mats.steel, { x: side * 0.128, y: axisY, z: 0.725, segs: 14 });
    b.rbox(0.012, 0.009, 0.56, trimMat, { x: side * 0.046, y: axisY + 0.124, z: 0.725, radius: 0.002 });
  }

  // --- FOCUSED ELECTRIC CYAN PLASMA CORE (`chargeCore`!) + INNER CONTAINMENT LATTICE ---
  const coreMat = mats.plasmaGlow.clone();
  coreMat.flatShading = true;
  const coreProfile = [[0, -0.29], [0.026, -0.29], [0.047, -0.215],
    [0.026, -0.185], [0.050, -0.098], [0.031, 0], [0.050, 0.098],
    [0.026, 0.185], [0.047, 0.215], [0.026, 0.29], [0, 0.29]];
  // The viewmodel pulses local X/Z. Keep the long axis local Y.
  const coreGeo = latheZ(coreProfile, 8).rotateX(-Math.PI / 2);
  const chargeCore = new THREE.Mesh(coreGeo, coreMat);
  chargeCore.rotation.x = Math.PI / 2;
  chargeCore.position.set(0, axisY, 0.725);
  b.group.add(chargeCore);

  // Dark precision magnetic containment ribs framing the cyan plasma beam inside the glass tube!
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    b.cylZ(0.0055, 0.0055, 0.56, mats.matteMetal, {
      x: Math.cos(a) * 0.056, y: axisY + Math.sin(a) * 0.056, z: 0.725, segs: 8
    });
  }
  // Translucent crystal glass containment cylinder
  b.hollowZ(0.078, 0.071, 0.58, mats.plasmaGlass, { y: axisY, z: 0.725, segs: 24, lipBevel: 0.002, castShadow: false });
  // Rear copper plasma injector throat
  b.lathe([
    [0.088, 0.42], [0.094, 0.45], [0.062, 0.49], [0.044, 0.49]
  ], mats.copper, { y: axisY, segs: 24 });

  // --- 3 Sculpted Copper-Wound & Burnished-Gold Induction Coils ---
  for (const cz of [0.54, 0.725, 0.91]) {
    const copperCoil = new THREE.Mesh(new THREE.TorusGeometry(0.092, 0.019, 8, 24), mats.copper);
    copperCoil.position.set(0, axisY, cz);
    copperCoil.castShadow = true;
    b.group.add(copperCoil);
    for (const offset of [-0.024, 0.024]) {
      b.hollowZ(0.108, 0.080, 0.009, mats.steel, { y: axisY, z: cz + offset, segs: 18, lipBevel: 0.001 });
    }
    const goldRing = new THREE.Mesh(new THREE.TorusGeometry(0.116, 0.014, 7, 24), mats.gold);
    goldRing.position.set(0, axisY, cz);
    goldRing.castShadow = true;
    b.group.add(goldRing);
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      b.rbox(0.026, 0.026, 0.044, mats.matteMetal, {
        x: Math.cos(a) * 0.116, y: axisY + Math.sin(a) * 0.116, z: cz, rz: a, radius: 0.004
      });
      b.rbox(0.015, 0.015, 0.048, trimMat, {
        x: Math.cos(a) * 0.126, y: axisY + Math.sin(a) * 0.126, z: cz, rz: a, radius: 0.002
      });
    }
  }

  for (const side of [-1, 1]) {
    b.tube([
      [side * 0.055, -0.095, 0.34],
      [side * 0.118, -0.065, 0.44],
      [side * 0.122, -0.032, 0.54],
      [side * 0.122, -0.032, 0.725],
      [side * 0.115, -0.025, 0.91]
    ], 0.0095, mats.copper, { tubularSegs: 28, radialSegs: 10 });
  }

  // --- ROYAL CROWN-SHAPED FOCUSING EMITTER MUZZLE ---
  b.lathe([
    [0.070, 0.98], [0.124, 0.99], [0.130, 1.03], [0.122, 1.075],
    [0.102, 1.085], [0.086, 1.085], [0.074, 1.055], [0.070, 0.98]
  ], mats.gold, { y: axisY, segs: 28 });
  const iris = new THREE.Mesh(new THREE.TorusGeometry(0.070, 0.007, 10, 24), mats.plasmaGlow);
  iris.position.set(0, axisY, 1.068);
  b.group.add(iris);
  b.cylZ(0.066, 0.066, 0.05, mats.boreDark, { y: axisY, z: 1.025, segs: 20 });

  b.lathe([[0.046, 1.049], [0.048, 1.063], [0.026, 1.079], [0, 1.085]],
    mats.plasmaGlow, { y: axisY, segs: 16 });
  b.hollowZ(0.054, 0.044, 0.015, mats.copper, { y: axisY, z: 1.060, segs: 20 });

  const prongShape = new THREE.Shape();
  prongShape.moveTo(0.99, 0.082);
  prongShape.lineTo(1.135, 0.096);
  prongShape.lineTo(1.182, 0.076);
  prongShape.lineTo(1.168, 0.058);
  prongShape.lineTo(1.035, 0.062);
  prongShape.closePath();
  let tipZ;
  for (let i = 0; i < 4; i++) {
    const gProng = new THREE.Group();
    gProng.position.set(0, axisY, 0);
    gProng.rotation.z = (i / 4) * Math.PI * 2 + Math.PI / 4;
    b.group.add(gProng);
    const prong = b.sideProfile(prongShape, mats.gold, {
      width: 0.032, bevel: 0.004, bevelThickness: 0.004, bevelSegments: 2, parent: gProng
    });
    if (i === 0) {
      prong.geometry.computeBoundingBox();
      tipZ = prong.geometry.boundingBox.max.z;
    }
    b.rbox(0.012, 0.014, 0.130, mats.matteMetal, { y: 0.065, z: 1.095, radius: 0.002, parent: gProng });
  }

  // --- Top Royal Picatinny Bridge & Hooded Holographic Reflex Sight ---
  b.picatinnyRail({
    x: 0, y: 0.145, z: 0.175, length: 0.28, width: 0.050, height: 0.015, slots: 8, mat: mats.matteMetal
  });
  const holoY = 0.215, holoZ = 0.185;
  b.rbox(0.076, 0.022, 0.115, mats.matteMetal, { y: 0.168, z: holoZ, radius: 0.004 });
  const hoodShape = new THREE.Shape();
  hoodShape.moveTo(-0.044, -0.042);
  hoodShape.lineTo(-0.044, 0.024);
  hoodShape.quadraticCurveTo(-0.044, 0.052, 0, 0.052);
  hoodShape.quadraticCurveTo(0.044, 0.052, 0.044, 0.024);
  hoodShape.lineTo(0.044, -0.042);
  hoodShape.lineTo(0.032, -0.042);
  hoodShape.lineTo(0.032, 0.020);
  hoodShape.quadraticCurveTo(0.032, 0.038, 0, 0.038);
  hoodShape.quadraticCurveTo(-0.032, 0.038, -0.032, 0.020);
  hoodShape.lineTo(-0.032, -0.042);
  hoodShape.closePath();
  b.crossSection(hoodShape, mats.gold, {
    y: holoY, z: holoZ, length: 0.078, bevel: 0.003, bevelThickness: 0.003
  });
  b.rbox(0.058, 0.066, 0.004, mats.reflexGlass, { y: holoY + 0.004, z: holoZ + 0.012, rx: 0.12, radius: 0.001, castShadow: false });
  for (const side of [-1, 1]) {
    b.rbox(0.010, 0.002, 0.002, mats.plasmaGlow,
      { x: side * 0.020, y: holoY + 0.004, z: holoZ + 0.007 });
    b.rbox(0.002, 0.007, 0.002, mats.plasmaGlow,
      { x: side * 0.024, y: holoY + 0.004, z: holoZ + 0.007 });
  }
  const retDot = new THREE.Mesh(new THREE.TorusGeometry(0.009, 0.0018, 6, 16), mats.plasmaGlow);
  retDot.position.set(0, holoY + 0.004, holoZ + 0.008);
  b.group.add(retDot);
  b.cylZ(0.0028, 0.0028, 0.002, mats.plasmaGlow, { y: holoY + 0.004, z: holoZ + 0.008, segs: 10 });

  return { muzzleOffset: new THREE.Vector3(0, axisY, tipZ), chargeCore };
}

// ===========================================================================
// Bake / cache / instantiate
// ===========================================================================

const WEAPON_TYPES = ['p', 'n', 'b', 'r', 'q', 'k'];
const BUILDERS = {
  p: buildTacticalPistol,
  n: buildCombatShotgun,
  b: buildSniperRifle,
  r: buildRocketLauncher,
  q: buildRotaryMinigun,
  k: buildGoldenPlasmaCannon
};

const bakedCache = new Map();

function markShared(geo) {
  geo.userData.disposable = false;
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/**
 * Merge every static mesh under `root` (skipping `exclude` objects and their subtrees) into one
 * geometry per material, with transforms baked relative to `root`.
 */
function bakeBuckets(root, exclude, sourceGeos) {
  const toLocal = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const byMat = new Map();
  const m = new THREE.Matrix4();

  const visit = (obj) => {
    if (exclude.has(obj)) return;
    if (obj.isMesh) {
      sourceGeos.add(obj.geometry);
      m.multiplyMatrices(toLocal, obj.matrixWorld);
      let list = byMat.get(obj.material);
      if (!list) byMat.set(obj.material, (list = []));
      list.push(bakePart(obj.geometry, m));
    }
    for (const child of obj.children) visit(child);
  };
  for (const child of root.children) visit(child);

  const buckets = [];
  for (const [mat, parts] of byMat) {
    const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
    if (parts.length > 1) for (const p of parts) p.dispose();
    buckets.push({
      geo: markShared(geo),
      mat,
      // Transparent glass neither casts nor needs to cast shadows
      castShadow: !mat.transparent
    });
  }
  // Opaque first, transparent last so glass sorts over the internals within the group
  buckets.sort((a, b) => Number(a.mat.transparent) - Number(b.mat.transparent));
  return buckets;
}

function bakeWeapon(type, color) {
  const mats = getWeaponMaterials();
  const trimMat = color === 'w' ? mats.wTrim : mats.bTrim;
  const src = new THREE.Group();
  const b = new GunBuilder(src);
  const build = BUILDERS[type] || BUILDERS.p;
  const result = build(b, mats, trimMat, color);
  src.updateMatrixWorld(true);

  const { barrelSpinGroup, laserMesh, chargeCore } = result;
  const exclude = new Set([barrelSpinGroup, laserMesh, chargeCore].filter(Boolean));
  const sourceGeos = new Set();

  const baked = {
    muzzleOffset: (result.muzzleOffset || new THREE.Vector3(0, 0, 0.7)).clone(),
    buckets: bakeBuckets(src, exclude, sourceGeos),
    spin: null,
    laser: null,
    core: null
  };

  if (barrelSpinGroup) {
    baked.spin = {
      position: barrelSpinGroup.position.clone(),
      buckets: bakeBuckets(barrelSpinGroup, new Set(), sourceGeos)
    };
  }
  if (laserMesh) {
    baked.laser = {
      geo: markShared(laserMesh.geometry),
      position: laserMesh.position.clone(),
      material: laserMesh.material // template, cloned per instance
    };
  }
  if (chargeCore) {
    baked.core = {
      geo: markShared(chargeCore.geometry),
      position: chargeCore.position.clone(),
      rotation: chargeCore.rotation.clone(),
      material: chargeCore.material // template, cloned per instance
    };
  }

  // Free the throwaway source geometries (dynamic parts' geometries are now cached, keep them)
  for (const geo of sourceGeos) geo.dispose();
  return baked;
}

function getBakedWeapon(type, color) {
  const key = `${BUILDERS[type] ? type : 'p'}_${color === 'w' ? 'w' : 'b'}`;
  let baked = bakedCache.get(key);
  if (!baked) {
    baked = bakeWeapon(type, color === 'w' ? 'w' : 'b');
    bakedCache.set(key, baked);
  }
  return baked;
}

function addBuckets(parent, buckets) {
  for (const { geo, mat, castShadow } of buckets) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
  }
}

/**
 * Create a high-detail weapon for a dueling chess piece.
 * Points along +Z; returns { group, muzzleOffset, barrelSpinGroup, laserMesh, chargeCore }.
 * Geometries and palette materials are shared; `chargeCore.material` and `laserMesh.material`
 * are per-instance and must be disposed by the owner.
 */
export function createWeaponModel(type, color = 'w') {
  const baked = getBakedWeapon(type, color);
  const group = new THREE.Group();
  addBuckets(group, baked.buckets);

  let barrelSpinGroup = null;
  if (baked.spin) {
    barrelSpinGroup = new THREE.Group();
    barrelSpinGroup.position.copy(baked.spin.position);
    addBuckets(barrelSpinGroup, baked.spin.buckets);
    group.add(barrelSpinGroup);
  }

  let laserMesh = null;
  if (baked.laser) {
    laserMesh = new THREE.Mesh(baked.laser.geo, baked.laser.material.clone());
    laserMesh.position.copy(baked.laser.position);
    group.add(laserMesh);
  }

  let chargeCore = null;
  if (baked.core) {
    chargeCore = new THREE.Mesh(baked.core.geo, baked.core.material.clone());
    chargeCore.position.copy(baked.core.position);
    chargeCore.rotation.copy(baked.core.rotation);
    group.add(chargeCore);
  }

  return {
    group,
    muzzleOffset: baked.muzzleOffset.clone(),
    barrelSpinGroup,
    laserMesh,
    chargeCore
  };
}

/** Pre-build the shared palette and baked weapon geometry for one (type, color) ahead of use. */
export function prewarmWeaponModel(type, color) {
  getBakedWeapon(type, color);
}

/** All (type, color) pairs, for incremental idle-time prewarming. */
export const WEAPON_PREWARM_KEYS = WEAPON_TYPES.flatMap((t) => [[t, 'w'], [t, 'b']]);
