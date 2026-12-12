/**
 * Pure 3D Living Room Walkable Surfaces, Launch Pads, Solid Cover Colliders, and Raycast Helpers.
 * Zero Three.js/DOM dependencies so it is 100% unit-testable under Node and shared
 * identically by room rendering, player/bot movement physics, and hitscan/projectile raycasts.
 */

import { clamp } from './physics.js';

export const ROOM_FLOOR_Y = -18.0;
export const ROOM_CEIL_Y = 68.0;
export const ROOM_HALF_X = 85.0;
export const ROOM_HALF_Z = 75.0;
export const TABLE_TOP_Y = -0.80;
export const STEP_UP_HEIGHT = 1.05;

/**
 * Living-room gravity applied to airborne fighters (shared with src/battle/arena.js).
 */
export const FIGHTER_GRAVITY = 26.0;

/**
 * Glowing blue floor launch pads that fling fighters from the rug (y = -18) up onto the coffee table
 * (y = -0.80) or into the air for mid-air gunplay.
 *
 * Launch math (gravity g = 26): vy = 36 -> apex = vy^2 / 2g = 24.9 units above the floor
 * (y = +6.9, ~7.7 above the table top; ceiling is +68). 1.38 s to apex, then ~0.77 s down to the
 * table top: ~2.15 s airtime. A 9.5 u/s horizontal boost toward the table carries the fighter
 * ~20 units inward, so a hands-off launch lands ~16 units from the table center (x/z edge is 23/15).
 * The boost is held for the whole flight (no air drag); player/bot input still steers on top of it.
 */
export const ROOM_LAUNCH_PADS = [
  { id: 'east-pad', x: 36.0, y: ROOM_FLOOR_Y, z: 0.0, radius: 3.2, vy: 36.0, boost: 9.5, dirX: -1, dirZ: 0 },
  { id: 'west-pad', x: -36.0, y: ROOM_FLOOR_Y, z: 0.0, radius: 3.2, vy: 36.0, boost: 9.5, dirX: 1, dirZ: 0 },
  { id: 'north-pad', x: 0.0, y: ROOM_FLOOR_Y, z: -28.0, radius: 3.2, vy: 36.0, boost: 9.5, dirX: 0, dirZ: 1 },
  { id: 'south-pad', x: 0.0, y: ROOM_FLOOR_Y, z: 28.0, radius: 3.2, vy: 36.0, boost: 9.5, dirX: 0, dirZ: -1 }
];

/** Per-fighter cooldown (s) after a launch so one pad contact can't re-trigger. */
export const LAUNCH_PAD_COOLDOWN = 0.6;

/**
 * Return the launch pad a fighter with feet at (x, y, z) is standing on, or null.
 * Triggers when the fighter's footprint overlaps the pad disc and its feet are near the pad's base Y.
 */
export function getLaunchPadAt(x, y, z, radius = 0.45) {
  for (let i = 0; i < ROOM_LAUNCH_PADS.length; i++) {
    const p = ROOM_LAUNCH_PADS[i];
    if (y < p.y - 0.3 || y > p.y + 0.6) continue;
    const r = p.radius + radius * 0.5;
    if ((x - p.x) ** 2 + (z - p.z) ** 2 <= r * r) return p;
  }
  return null;
}

/** Launch velocity `{ vx, vy, vz }` a pad imparts. */
export function getLaunchVelocity(pad) {
  return { vx: pad.dirX * pad.boost, vy: pad.vy, vz: pad.dirZ * pad.boost };
}

/** Nearest floor launch pad to (x, z). */
export function getNearestLaunchPad(x, z) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < ROOM_LAUNCH_PADS.length; i++) {
    const p = ROOM_LAUNCH_PADS[i];
    const d = (x - p.x) ** 2 + (z - p.z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/**
 * Axis-aligned solid boxes matching the real furniture & props in src/render/room.js.
 * `walkable: true` means fighters can stand on top of `maxY` (and step up if within STEP_UP_HEIGHT).
 */
export const ROOM_BOXES = [
  // Chessboard frame & surface
  { id: 'chessboard', minX: -8.9, maxX: 8.9, minY: -0.80, maxY: 0.0, minZ: -8.9, maxZ: 8.9, walkable: true },
  // Walnut coffee table top slab (fighters can run ON TOP at -0.80 OR UNDERNEATH on the rug at -18.0!)
  { id: 'coffee-table-top', minX: -23.0, maxX: 23.0, minY: -2.6, maxY: TABLE_TOP_Y, minZ: -15.0, maxZ: 15.0, walkable: true },
  // Coffee table lower shelf
  { id: 'coffee-table-shelf', minX: -20.5, maxX: 20.5, minY: -12.45, maxY: -11.55, minZ: -12.5, maxZ: 12.5, walkable: true },
  // Tabletop stack of hardcover books (West-South corner of table)
  { id: 'table-books', minX: -20.2, maxX: -12.6, minY: TABLE_TOP_Y, maxY: TABLE_TOP_Y + 2.1, minZ: 1.4, maxZ: 11.0, walkable: true },
  // Tabletop TV remote (low steppable prop)
  { id: 'table-remote', minX: 13.0, maxX: 17.8, minY: TABLE_TOP_Y, maxY: TABLE_TOP_Y + 0.55, minZ: 4.0, maxZ: 11.2, walkable: true },
  // South Giant 3-Seater Sofa: seat cushions (climbable/landable) + high backrest & armrests
  { id: 'sofa-seat', minX: -28.0, maxX: 36.0, minY: ROOM_FLOOR_Y, maxY: -3.3, minZ: 39.0, maxZ: 61.0, walkable: true },
  { id: 'sofa-back', minX: -28.0, maxX: 36.0, minY: -3.3, maxY: 12.5, minZ: 55.2, maxZ: 61.5, walkable: false },
  { id: 'sofa-arm-l', minX: -28.2, maxX: -22.2, minY: -3.3, maxY: 5.0, minZ: 39.0, maxZ: 61.0, walkable: true },
  { id: 'sofa-arm-r', minX: 30.2, maxX: 36.2, minY: -3.3, maxY: 5.0, minZ: 39.0, maxZ: 61.0, walkable: true },
  // East-South Cozy Armchair
  { id: 'armchair', minX: 40.5, maxX: 63.5, minY: ROOM_FLOOR_Y, maxY: 8.5, minZ: 11.0, maxZ: 33.0, walkable: false },
  // North Fireplace Hearth & Surround
  { id: 'fireplace-hearth', minX: -19.0, maxX: 19.0, minY: ROOM_FLOOR_Y, maxY: -15.6, minZ: -75.0, maxZ: -63.8, walkable: true },
  { id: 'fireplace-body', minX: -17.5, maxX: 17.5, minY: -15.6, maxY: 22.0, minZ: -75.0, maxZ: -67.5, walkable: false },
  // Twin North Bookshelves
  { id: 'bookshelf-west', minX: -62.5, maxX: -33.5, minY: ROOM_FLOOR_Y, maxY: 44.5, minZ: -75.0, maxZ: -66.8, walkable: false },
  { id: 'bookshelf-east', minX: 33.5, maxX: 62.5, minY: ROOM_FLOOR_Y, maxY: 44.5, minZ: -75.0, maxZ: -66.8, walkable: false },
  // West Media Console
  { id: 'media-console', minX: -85.0, maxX: -72.8, minY: ROOM_FLOOR_Y, maxY: -2.0, minZ: -28.0, maxZ: 24.0, walkable: true }
];

/**
 * Vertical cylindrical solid obstacles matching coffee mug, succulent pot, table legs, planter, lamp base.
 */
export const ROOM_CYLINDERS = [
  // Giant ceramic coffee mug on coffee table
  { id: 'table-mug', x: 16.6, z: -7.2, radius: 1.95, minY: TABLE_TOP_Y, maxY: TABLE_TOP_Y + 4.35, walkable: false },
  // Potted tabletop succulent on coffee table
  { id: 'table-succulent', x: -16.2, z: -7.8, radius: 1.85, minY: TABLE_TOP_Y, maxY: TABLE_TOP_Y + 2.8, walkable: false },
  // 4 Sturdy coffee table legs down to hardwood floor
  { id: 'table-leg-nw', x: -20.0, z: -12.0, radius: 1.15, minY: ROOM_FLOOR_Y, maxY: -2.6, walkable: false },
  { id: 'table-leg-ne', x: 20.0, z: -12.0, radius: 1.15, minY: ROOM_FLOOR_Y, maxY: -2.6, walkable: false },
  { id: 'table-leg-sw', x: -20.0, z: 12.0, radius: 1.15, minY: ROOM_FLOOR_Y, maxY: -2.6, walkable: false },
  { id: 'table-leg-se', x: 20.0, z: 12.0, radius: 1.15, minY: ROOM_FLOOR_Y, maxY: -2.6, walkable: false },
  // Floor lamp base & pole
  { id: 'floor-lamp', x: 62.0, z: -2.0, radius: 4.6, minY: ROOM_FLOOR_Y, maxY: ROOM_FLOOR_Y + 1.2, walkable: true },
  // North-West corner potted tree planter
  { id: 'corner-planter', x: -68.0, z: -56.0, radius: 5.5, minY: ROOM_FLOOR_Y, maxY: ROOM_FLOOR_Y + 11.5, walkable: false }
];

/**
 * Find the highest walkable surface height at (x, z) reachable from `currentY` (within `maxStepUp`).
 * Always includes the living room hardwood floor (ROOM_FLOOR_Y = -18.0) as the lowest fallback.
 */
export function getSupportHeightAt(x, z, currentY, radius = 0.45, maxStepUp = STEP_UP_HEIGHT) {
  let bestY = ROOM_FLOOR_Y;
  const maxReachY = currentY + maxStepUp;

  // 1. Check walkable AABB platforms
  for (let i = 0; i < ROOM_BOXES.length; i++) {
    const b = ROOM_BOXES[i];
    if (!b.walkable) continue;
    if (b.maxY > maxReachY) continue;
    if (x + radius * 0.4 >= b.minX && x - radius * 0.4 <= b.maxX &&
        z + radius * 0.4 >= b.minZ && z - radius * 0.4 <= b.maxZ) {
      if (b.maxY > bestY) bestY = b.maxY;
    }
  }

  // 2. Check walkable cylinders (e.g. lamp base)
  for (let i = 0; i < ROOM_CYLINDERS.length; i++) {
    const c = ROOM_CYLINDERS[i];
    if (!c.walkable || c.maxY > maxReachY) continue;
    if ((x - c.x) ** 2 + (z - c.z) ** 2 <= (c.radius + radius * 0.3) ** 2) {
      if (c.maxY > bestY) bestY = c.maxY;
    }
  }

  return bestY;
}

/**
 * Push a fighter's (x, z) out of solid room furniture, props, and outer living-room walls
 * at their current vertical span [y, y + height].
 */
export function resolveRoomHorizontalCollisions(x, y, z, radius, height) {
  let rx = x;
  let rz = z;
  const wallBoundX = ROOM_HALF_X - radius - 1.2;
  const wallBoundZ = ROOM_HALF_Z - radius - 1.2;

  for (let iter = 0; iter < 3; iter++) {
    // Solid room boxes (skip if fighter stands on top or can step onto it, or passes completely underneath!)
    for (let i = 0; i < ROOM_BOXES.length; i++) {
      const b = ROOM_BOXES[i];
      if (y + height <= b.minY + 0.05) continue; // Completely underneath (e.g. under coffee table!)
      if (b.walkable && y >= b.maxY - STEP_UP_HEIGHT) continue; // Standing on top or stepping up smoothly
      if (y >= b.maxY - 0.05) continue;

      const closestX = clamp(rx, b.minX, b.maxX);
      const closestZ = clamp(rz, b.minZ, b.maxZ);
      const dx = rx - closestX;
      const dz = rz - closestZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < radius * radius) {
        if (dSq > 1e-6) {
          const d = Math.sqrt(dSq);
          rx = closestX + (dx / d) * radius;
          rz = closestZ + (dz / d) * radius;
        } else {
          // Inside box: push out along nearest edge
          const penL = Math.abs(rx - b.minX);
          const penR = Math.abs(b.maxX - rx);
          const penF = Math.abs(rz - b.minZ);
          const penB = Math.abs(b.maxZ - rz);
          const m = Math.min(penL, penR, penF, penB);
          if (m === penL) rx = b.minX - radius;
          else if (m === penR) rx = b.maxX + radius;
          else if (m === penF) rz = b.minZ - radius;
          else rz = b.maxZ + radius;
        }
      }
    }

    // Solid room cylinders (coffee mug, succulent pot, coffee table legs, planter)
    for (let i = 0; i < ROOM_CYLINDERS.length; i++) {
      const c = ROOM_CYLINDERS[i];
      if (y + height <= c.minY + 0.05) continue;
      if (c.walkable && y >= c.maxY - STEP_UP_HEIGHT) continue;
      if (y >= c.maxY - 0.05) continue;

      const dx = rx - c.x;
      const dz = rz - c.z;
      const minDist = radius + c.radius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist) {
        const d = Math.sqrt(dSq) || 0.001;
        rx = c.x + (dx / d) * minDist;
        rz = c.z + (dz / d) * minDist;
      }
    }

    // Room outer walls
    rx = clamp(rx, -wallBoundX, wallBoundX);
    rz = clamp(rz, -wallBoundZ, wallBoundZ);
  }

  return { x: rx, z: rz };
}

/**
 * Exact 3D ray vs AABB box intersection. Returns `{ t, x, y, z, nx, ny, nz }` or `null`.
 */
function rayIntersectsBox(ox, oy, oz, dx, dy, dz, b, maxDist) {
  let tMin = 0;
  let tMax = maxDist;
  let hitAxis = -1;
  let hitSign = 1;

  const checkAxis = (o, d, lo, hi, axis) => {
    if (Math.abs(d) < 1e-8) {
      return o >= lo && o <= hi;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = axis;
      hitSign = sign;
    }
    tMax = Math.min(tMax, t2);
    return tMin <= tMax;
  };

  if (!checkAxis(ox, dx, b.minX, b.maxX, 0)) return null;
  if (!checkAxis(oy, dy, b.minY, b.maxY, 1)) return null;
  if (!checkAxis(oz, dz, b.minZ, b.maxZ, 2)) return null;

  if (tMin < 0 || tMin > maxDist) return null;
  return {
    t: tMin,
    x: ox + dx * tMin,
    y: oy + dy * tMin,
    z: oz + dz * tMin,
    nx: hitAxis === 0 ? hitSign : 0,
    ny: hitAxis === 1 ? hitSign : 0,
    nz: hitAxis === 2 ? hitSign : 0
  };
}

/**
 * Exact 3D ray vs vertical cylinder with arbitrary [minY, maxY].
 */
function rayIntersectsRoomCylinder(ox, oy, oz, dx, dy, dz, c, maxDist) {
  let best = null;
  const rx = ox - c.x;
  const rz = oz - c.z;
  const a = dx * dx + dz * dz;
  if (a > 1e-8) {
    const b = rx * dx + rz * dz;
    const cc = rx * rx + rz * rz - c.radius * c.radius;
    const disc = b * b - a * cc;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-b - sqrtD) / a, (-b + sqrtD) / a]) {
        if (t >= 0 && t <= maxDist) {
          const hy = oy + dy * t;
          if (hy >= c.minY && hy <= c.maxY && (!best || t < best.t)) {
            const hx = ox + dx * t;
            const hz = oz + dz * t;
            const nx = hx - c.x;
            const nz = hz - c.z;
            const nLen = Math.hypot(nx, nz) || 1;
            best = { t, x: hx, y: hy, z: hz, nx: nx / nLen, ny: 0, nz: nz / nLen };
          }
        }
      }
    }
  }
  if (Math.abs(dy) > 1e-6) {
    for (const capY of [c.maxY, c.minY]) {
      const t = (capY - oy) / dy;
      if (t >= 0 && t <= maxDist && (!best || t < best.t)) {
        const hx = ox + dx * t;
        const hz = oz + dz * t;
        if ((hx - c.x) ** 2 + (hz - c.z) ** 2 <= c.radius * c.radius) {
          best = { t, x: hx, y: capY, z: hz, nx: 0, ny: capY === c.maxY ? 1 : -1, nz: 0 };
        }
      }
    }
  }
  return best;
}

/**
 * Raycast against the entire living room environment (chessboard, coffee table, tabletop mug/books,
 * furniture, floor, ceiling, and walls). Returns `{ t, x, y, z, nx, ny, nz, kind, id }` or `null`.
 */
export function rayIntersectsRoom(ox, oy, oz, dx, dy, dz, maxDist = 140) {
  let best = null;
  let bestT = maxDist;

  // 1. Solid boxes (chessboard, coffee table, books, sofa, fireplace, bookshelves, etc.)
  for (let i = 0; i < ROOM_BOXES.length; i++) {
    const b = ROOM_BOXES[i];
    const hit = rayIntersectsBox(ox, oy, oz, dx, dy, dz, b, bestT);
    if (hit && hit.t < bestT) {
      bestT = hit.t;
      best = {
        ...hit,
        kind: b.id === 'chessboard' ? 'board' : b.id === 'coffee-table-top' ? 'table' : 'room',
        id: b.id
      };
    }
  }

  // 2. Solid cylinders (coffee mug, succulent pot, coffee table legs, planter)
  for (let i = 0; i < ROOM_CYLINDERS.length; i++) {
    const c = ROOM_CYLINDERS[i];
    const hit = rayIntersectsRoomCylinder(ox, oy, oz, dx, dy, dz, c, bestT);
    if (hit && hit.t < bestT) {
      bestT = hit.t;
      best = { ...hit, kind: 'room', id: c.id };
    }
  }

  // 3. Outer room enclosure (floor, ceiling, 4 walls)
  if (dy < -1e-6) {
    const t = (ROOM_FLOOR_Y - oy) / dy;
    if (t >= 0 && t < bestT) {
      bestT = t;
      best = { t, x: ox + dx * t, y: ROOM_FLOOR_Y, z: oz + dz * t, nx: 0, ny: 1, nz: 0, kind: 'floor', id: 'room-floor' };
    }
  } else if (dy > 1e-6) {
    const t = (ROOM_CEIL_Y - oy) / dy;
    if (t >= 0 && t < bestT) {
      bestT = t;
      best = { t, x: ox + dx * t, y: ROOM_CEIL_Y, z: oz + dz * t, nx: 0, ny: -1, nz: 0, kind: 'room', id: 'room-ceil' };
    }
  }
  if (Math.abs(dx) > 1e-6) {
    const wallX = dx > 0 ? ROOM_HALF_X - 0.5 : -ROOM_HALF_X + 0.5;
    const t = (wallX - ox) / dx;
    if (t >= 0 && t < bestT) {
      bestT = t;
      best = { t, x: wallX, y: oy + dy * t, z: oz + dz * t, nx: dx > 0 ? -1 : 1, ny: 0, nz: 0, kind: 'room', id: 'room-wall-x' };
    }
  }
  if (Math.abs(dz) > 1e-6) {
    const wallZ = dz > 0 ? ROOM_HALF_Z - 0.5 : -ROOM_HALF_Z + 0.5;
    const t = (wallZ - oz) / dz;
    if (t >= 0 && t < bestT) {
      bestT = t;
      best = { t, x: ox + dx * t, y: oy + dy * t, z: wallZ, nx: 0, ny: 0, nz: dz > 0 ? -1 : 1, kind: 'room', id: 'room-wall-z' };
    }
  }

  return best;
}

/**
 * Return extra cover obstacles (mug, succulent, books, table legs, etc.) near a given elevation `y`
 * so the Duel Bot AI can also use living-room props & furniture as real cover!
 */
export function getRoomCoverObstaclesAtElevation(y) {
  const out = [];
  for (let i = 0; i < ROOM_CYLINDERS.length; i++) {
    const c = ROOM_CYLINDERS[i];
    if (c.maxY >= y + 0.9 && c.minY <= y + 0.6) {
      out.push({ sq: -200 - i, x: c.x, z: c.z, radius: c.radius, minY: c.minY, maxY: c.maxY });
    }
  }
  // Tabletop book stack acts as great cover on the coffee table!
  if (y >= TABLE_TOP_Y - 0.6 && y <= TABLE_TOP_Y + 1.2) {
    out.push({ sq: -300, x: -16.4, z: 6.2, radius: 3.6, minY: TABLE_TOP_Y, maxY: TABLE_TOP_Y + 2.1 });
  }
  return out;
}
