/**
 * Pure 3D FPS Physics, Aim Math, Capsule & Cylinder Collision Helpers.
 * Zero DOM dependencies so all functions are unit-testable under Node.
 */

export const MAX_PITCH_RAD = (80 * Math.PI) / 180;

export const PIECE_HEIGHTS = {
  p: 1.80,
  r: 2.20,
  n: 2.35,
  b: 2.65,
  q: 2.90,
  k: 3.20
};

export const PIECE_EYE_HEIGHTS = {
  p: 1.26,
  r: 1.52,
  n: 1.62,
  b: 1.80,
  q: 1.97,
  k: 2.15
};

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function clampPitch(pitch) {
  return clamp(pitch, -MAX_PITCH_RAD, MAX_PITCH_RAD);
}

export function getPieceHeight(type) {
  return PIECE_HEIGHTS[type] ?? 2.2;
}

export function getPieceEyeHeight(type) {
  return PIECE_EYE_HEIGHTS[type] ?? 1.5;
}

/**
 * Convert (yaw, pitch) in the arena's convention (+Z at yaw=0, +Y up at pitch>0)
 * into a unit 3D direction vector `{ x, y, z }`.
 */
export function compute3DAimDirection(yaw, pitch) {
  const cosP = Math.cos(pitch);
  return {
    x: Math.sin(yaw) * cosP,
    y: Math.sin(pitch),
    z: Math.cos(yaw) * cosP
  };
}

/**
 * Compute world-space XZ movement vector from view-relative forward (+1 = W, -1 = S)
 * and strafe (+1 = D/right, -1 = A/left) inputs for a given yaw.
 */
export function computeFpsMoveVector(forward, strafe, yaw) {
  if (forward === 0 && strafe === 0) {
    return { x: 0, z: 0 };
  }
  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);
  // Right = forward x up = (-cos(yaw), 0, sin(yaw))
  const rightX = -Math.cos(yaw);
  const rightZ = Math.sin(yaw);

  const mx = fwdX * forward + rightX * strafe;
  const mz = fwdZ * forward + rightZ * strafe;
  const len = Math.hypot(mx, mz);
  if (len < 1e-6) return { x: 0, z: 0 };
  return { x: mx / len, z: mz / len };
}

/**
 * Exact sphere vs vertical capsule intersection test.
 * Capsule stands vertically from `cy` (feet) to `cy + capHeight` (head) at `(cx, cz)`.
 */
export function pointHitsCapsule(px, py, pz, projRadius, cx, cy, cz, capRadius, capHeight) {
  const effectiveCapR = Math.min(capRadius, capHeight * 0.5);
  const yMin = cy + effectiveCapR;
  const yMax = cy + Math.max(effectiveCapR, capHeight - effectiveCapR);
  const closestY = clamp(py, yMin, yMax);

  const dx = px - cx;
  const dy = py - closestY;
  const dz = pz - cz;
  const rSum = projRadius + capRadius;
  return dx * dx + dy * dy + dz * dz <= rSum * rSum;
}

/**
 * Exact sphere vs finite vertical cylinder intersection test.
 * Cylinder stands on the board from y=0 to y=cylHeight at `(ox, oz)`.
 */
export function pointHitsCylinder(px, py, pz, projRadius, ox, oz, cylRadius, cylHeight) {
  const horizDist = Math.hypot(px - ox, pz - oz);
  const dHoriz = Math.max(0, horizDist - cylRadius);
  let dVert = 0;
  if (py < 0) {
    dVert = -py;
  } else if (py > cylHeight) {
    dVert = py - cylHeight;
  }
  return dHoriz * dHoriz + dVert * dVert <= projRadius * projRadius;
}

/**
 * Ray vs sphere intersection: returns smallest hit distance t in [0, maxDist], or null.
 */
function rayIntersectsSphere(ox, oy, oz, dx, dy, dz, sx, sy, sz, radius, maxDist) {
  const lx = ox - sx;
  const ly = oy - sy;
  const lz = oz - sz;
  const b = lx * dx + ly * dy + lz * dz;
  const c = lx * lx + ly * ly + lz * lz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sqrtD = Math.sqrt(disc);
  const t0 = -b - sqrtD;
  if (t0 >= 0 && t0 <= maxDist) return t0;
  const t1 = -b + sqrtD;
  if (t1 >= 0 && t1 <= maxDist) return t1;
  return null;
}

/**
 * Exact 3D ray vs vertical capsule intersection test (standing from cy to cy + capHeight).
 * `dir` must be a unit vector. Returns `{ t, x, y, z, nx, ny, nz }` or `null`.
 */
export function rayIntersectsCapsule(
  ox, oy, oz,
  dx, dy, dz,
  cx, cy, cz,
  capRadius, capHeight,
  maxDist = 100
) {
  const effectiveR = Math.min(capRadius, capHeight * 0.5);
  const yMin = cy + effectiveR;
  const yMax = cy + Math.max(effectiveR, capHeight - effectiveR);

  let bestT = null;

  // 1. Infinite cylinder test around (cx, cz) with radius capRadius, clamped to [yMin, yMax]
  const rx = ox - cx;
  const rz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a > 1e-8) {
    const b = rx * dx + rz * dz;
    const c = rx * rx + rz * rz - capRadius * capRadius;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-b - sqrtD) / a, (-b + sqrtD) / a]) {
        if (t >= 0 && t <= maxDist) {
          const hy = oy + dy * t;
          if (hy >= yMin && hy <= yMax) {
            if (bestT === null || t < bestT) bestT = t;
          }
        }
      }
    }
  }

  // 2. Bottom & top hemispherical end-caps
  const tBot = rayIntersectsSphere(ox, oy, oz, dx, dy, dz, cx, yMin, cz, capRadius, maxDist);
  if (tBot !== null && (bestT === null || tBot < bestT)) bestT = tBot;

  const tTop = rayIntersectsSphere(ox, oy, oz, dx, dy, dz, cx, yMax, cz, capRadius, maxDist);
  if (tTop !== null && (bestT === null || tTop < bestT)) bestT = tTop;

  if (bestT === null) return null;

  const hx = ox + dx * bestT;
  const hy = oy + dy * bestT;
  const hz = oz + dz * bestT;
  const closestY = clamp(hy, yMin, yMax);
  const nx = hx - cx;
  const ny = hy - closestY;
  const nz = hz - cz;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  return {
    t: bestT,
    x: hx,
    y: hy,
    z: hz,
    nx: nx / nLen,
    ny: ny / nLen,
    nz: nz / nLen
  };
}

/**
 * Exact 3D ray vs finite vertical cylinder (standing from y = 0 to y = cylHeight at (cx, cz)).
 * `dir` must be a unit vector. Returns `{ t, x, y, z, nx, ny, nz }` or `null`.
 */
export function rayIntersectsCylinder(
  ox, oy, oz,
  dx, dy, dz,
  cx, cz,
  cylRadius, cylHeight,
  maxDist = 100
) {
  let best = null;

  // 1. Curved side wall
  const rx = ox - cx;
  const rz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a > 1e-8) {
    const b = rx * dx + rz * dz;
    const c = rx * rx + rz * rz - cylRadius * cylRadius;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-b - sqrtD) / a, (-b + sqrtD) / a]) {
        if (t >= 0 && t <= maxDist) {
          const hy = oy + dy * t;
          if (hy >= 0 && hy <= cylHeight) {
            if (!best || t < best.t) {
              const hx = ox + dx * t;
              const hz = oz + dz * t;
              const nx = hx - cx;
              const nz = hz - cz;
              const nLen = Math.hypot(nx, nz) || 1;
              best = { t, x: hx, y: hy, z: hz, nx: nx / nLen, ny: 0, nz: nz / nLen };
            }
          }
        }
      }
    }
  }

  // 2. Top & bottom circular caps
  if (Math.abs(dy) > 1e-6) {
    for (const capY of [cylHeight, 0]) {
      const t = (capY - oy) / dy;
      if (t >= 0 && t <= maxDist && (!best || t < best.t)) {
        const hx = ox + dx * t;
        const hz = oz + dz * t;
        if ((hx - cx) ** 2 + (hz - cz) ** 2 <= cylRadius * cylRadius) {
          best = { t, x: hx, y: capY, z: hz, nx: 0, ny: capY > 0 ? 1 : -1, nz: 0 };
        }
      }
    }
  }

  return best;
}

/**
 * Exact 3D ray vs oriented Rook Fortify shield wall box.
 * Returns `{ t, x, y, z, lx, ly }` or `null`.
 */
export function rayIntersectsShieldWall(
  ox, oy, oz,
  dx, dy, dz,
  wall,
  maxDist = 100
) {
  const activeH = wall.height * (wall.riseProgress ?? 1);
  if (activeH <= 0.02) return null;

  const cos = Math.cos(-wall.yaw);
  const sin = Math.sin(-wall.yaw);

  // Transform ray origin & direction into wall local space
  const relX = ox - wall.x;
  const relZ = oz - wall.z;
  const lox = relX * cos + relZ * sin;
  const loz = -relX * sin + relZ * cos;
  const ldx = dx * cos + dz * sin;
  const ldz = -dx * sin + dz * cos;

  const baseY = wall.baseY ?? 0;
  const minX = -wall.halfWidth;
  const maxX = wall.halfWidth;
  const minY = baseY;
  const maxY = baseY + activeH;
  const minZ = -(wall.halfDepth + 0.04);
  const maxZ = wall.halfDepth + 0.04;

  let tMin = 0;
  let tMax = maxDist;

  const slab = (o, d, lo, hi) => {
    if (Math.abs(d) < 1e-8) {
      return o >= lo && o <= hi;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    return tMin <= tMax;
  };

  if (!slab(lox, ldx, minX, maxX)) return null;
  if (!slab(oy, dy, minY, maxY)) return null;
  if (!slab(loz, ldz, minZ, maxZ)) return null;

  const t = tMin;
  if (t < 0 || t > maxDist) return null;

  const hx = ox + dx * t;
  const hy = oy + dy * t;
  const hz = oz + dz * t;
  return {
    t,
    x: hx,
    y: hy,
    z: hz,
    lx: lox + ldx * t,
    ly: hy - (baseY + wall.height * 0.5)
  };
}

/**
 * Check 2D XZ line of sight between (x1, z1) and (x2, z2) against circular obstacles.
 */
export function hasHorizontalLineOfSight(x1, z1, x2, z2, obstacles, padding = 0.1) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return true;

  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const t = clamp(((o.x - x1) * dx + (o.z - z1) * dz) / lenSq, 0, 1);
    const px = x1 + t * dx;
    const pz = z1 + t * dz;
    const r = (o.radius || 0.56) + padding;
    if ((o.x - px) ** 2 + (o.z - pz) ** 2 < r * r) {
      return false;
    }
  }
  return true;
}

/**
 * Soft horizontal & gentle vertical aim assist for keyboard-driven P2 in Local 2P.
 * Returns `{ yawDelta, pitchDelta, locked }`.
 */
export function computeP2AimAssist(shooter, target, obstacles, dt, {
  coneRad = 0.42, // ~24 deg half-cone
  pullRate = 6.5,
  pitchPullRate = 4.5
} = {}) {
  if (!shooter || !target || target.hp <= 0) {
    return { yawDelta: 0, pitchDelta: 0, locked: false };
  }

  const dx = target.x - shooter.x;
  const dz = target.z - shooter.z;
  const horizDist = Math.hypot(dx, dz);
  if (horizDist < 0.05) {
    return { yawDelta: 0, pitchDelta: 0, locked: false };
  }

  if (!hasHorizontalLineOfSight(shooter.x, shooter.z, target.x, target.z, obstacles, 0.08)) {
    return { yawDelta: 0, pitchDelta: 0, locked: false };
  }

  const targetYaw = Math.atan2(dx, dz);
  const yawDiff = normalizeAngle(targetYaw - shooter.yaw);
  if (Math.abs(yawDiff) > coneRad) {
    return { yawDelta: 0, pitchDelta: 0, locked: false };
  }

  // Stronger magnet near center of cone
  const coneWeight = 1 - (Math.abs(yawDiff) / coneRad) * 0.45;
  const yawAlpha = Math.min(1, dt * pullRate * coneWeight);
  const yawDelta = yawDiff * yawAlpha;

  // Gently help pitch toward enemy chest height
  const shooterEyeY = (shooter.y || 0) + getPieceEyeHeight(shooter.type);
  const targetMidY = (target.y || 0) + getPieceHeight(target.type) * 0.52;
  const targetPitch = clampPitch(Math.atan2(targetMidY - shooterEyeY, horizDist));
  const pitchDiff = targetPitch - (shooter.pitch || 0);
  const pitchDelta = Math.abs(pitchDiff) < 0.45 ? pitchDiff * Math.min(1, dt * pitchPullRate) : 0;

  return { yawDelta, pitchDelta, locked: true };
}
