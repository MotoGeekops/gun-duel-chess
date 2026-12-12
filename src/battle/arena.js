/**
 * Real-Time 1v1 First-Person Gun Duel Arena
 * - vs CPU: Pointer-lock FPS with viewmodel, sniper scope, 3D capsule/cylinder hit detection, pause on Esc
 * - Local 2 Players: Vertical split-screen FPS (P1 left WASD+Mouse, P2 right IJKL+Arrows+Enter/RShift/Backspace + Aim Assist)
 * - Pooled spectacular ability & combat VFX via VFXSystem
 */

import * as THREE from 'three';
import { BOARD_HALF, sqToWorld } from '../render/board.js';
import { createPieceMesh, createWeaponMesh } from '../render/pieces.js';
import { prewarmWeaponModel, WEAPON_PREWARM_KEYS } from '../render/weaponModels.js';
import { getProjectileBlueprints, prewarmProjectileModels } from '../render/projectileModels.js';

// 3rd-person weapon mount X (piece-local, right hand side): clears each piece's turned body radius at
// weapon height for the HD models' inner (-X) extents (rocket clamps, minigun spade grips/cables,
// sniper bolt knob), so no part sinks into the piece.
const WEAPON_MOUNT_X = { p: 0.37, n: 0.37, b: 0.42, r: 0.44, q: 0.41, k: 0.38 };
import { FPS_BASE_FOV, FPS_LOCKED_HFOV, horizontalToVerticalFov } from '../render/camera.js';
import { PIECE_FIGHTER_CONFIG } from './weapons.js';
import { DuelBotAI } from './bot.js';
import {
  clamp,
  clampPitch,
  normalizeAngle,
  getPieceHeight,
  getPieceEyeHeight,
  compute3DAimDirection,
  computeFpsMoveVector,
  pointHitsCapsule,
  pointHitsCylinder,
  rayIntersectsCapsule,
  rayIntersectsCylinder,
  rayIntersectsShieldWall,
  computeP2AimAssist
} from './physics.js';
import {
  FpsController,
  readCpuPlayerKeys,
  readP1SplitKeys,
  readP2KeyboardInput
} from './fpsController.js';
import { WeaponViewmodel } from './viewmodel.js';
import {
  VFXSystem,
  createFortifyWallMaterial,
  createRoyalDomeMaterial,
  createInvulnShimmerMaterial,
  getTeamColors,
  easeInBack,
  RING_MODE,
  SHELL_MODE
} from './vfx.js';
import {
  ROOM_FLOOR_Y,
  ROOM_HALF_X,
  ROOM_HALF_Z,
  getSupportHeightAt,
  resolveRoomHorizontalCollisions,
  rayIntersectsRoom,
  getRoomCoverObstaclesAtElevation,
  getLaunchPadAt,
  getLaunchVelocity,
  FIGHTER_GRAVITY,
  LAUNCH_PAD_COOLDOWN
} from './roomCollision.js';
import { sfx } from '../audio/sfx.js';
import { DuelBanter, projectAnchor } from '../ui/trashTalk.js';
import { installAbilityKit, KIT } from './arenaKit.js';

const DUEL_TIME_LIMIT = 60.0;
const PROJ_POOL_SIZE = 80;
// Rook Fortify wall pool (shared geometry, pre-built slots; dimensions match the collision box)
const WALL_POOL_SIZE = 4;
const WALL_WIDTH = 2.7;
const WALL_HEIGHT = 1.68;
const WALL_DEPTH = 0.24;
// Queen Grenade Barrage: fan offsets + staggered fuse lives (damage / radius / cooldown unchanged)
const GRENADE_SPREAD = [-0.34, 0, 0.34];
const GRENADE_FUSES = [1.18, 1.25, 1.32];
const EXPLOSION_PULSE = Object.freeze({ bloom: 0.42, chromatic: 0.011, flash: 0.1, flashColor: 0xffa040, distort: 0 });
// King Royal Guard feel (visual only; shield 75 / 4s, temp HP 30 / 5s unchanged)
const ROYAL_LOCK_DELAY = 0.42;
const ROYAL_CAST_PULSE = Object.freeze({ bloom: 0.38, flash: 0.18, flashColor: 0xffd155 });
const ROYAL_LOCK_PULSE = Object.freeze({ bloom: 0.22, flash: 0.1, flashColor: 0xffe08a });
const ROYAL_BREAK_PULSE = Object.freeze({ bloom: 0.45, flash: 0.3, flashColor: 0xffd155, chromatic: 0.014 });
const ROYAL_EXPIRE_PULSE = Object.freeze({ bloom: 0.18, flash: 0.09, flashColor: 0xffd155 });
const MIN_SPAWN_SPACING = 5.4;
const SPAWN_PROTECT_DURATION = 1.0;
const SPRINT_MULTIPLIER = 1.24;
const P2_YAW_SPEED = 2.55;
const P2_PITCH_SPEED = 1.75;
const SNIPER_SCOPE_FOV = 26;

/**
 * Push a world position out of static chess piece obstacles and clamp inside board bounds.
 */
export function resolveSafePosition(x, z, radius, obstacles) {
  let rx = x;
  let rz = z;
  const bound = BOARD_HALF - radius;
  for (let iter = 0; iter < 6; iter++) {
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const dx = rx - o.x;
      const dz = rz - o.z;
      const minDist = radius + o.radius + 0.06;
      const d = Math.hypot(dx, dz);
      if (d < minDist) {
        const nx = d > 0.001 ? dx / d : 1;
        const nz = d > 0.001 ? dz / d : 0;
        rx = o.x + nx * minDist;
        rz = o.z + nz * minDist;
      }
    }
    rx = clamp(rx, -bound, bound);
    rz = clamp(rz, -bound, bound);
  }
  return { x: rx, z: rz };
}

function isSpawnClear(x, z, radius, obstacles) {
  const bound = BOARD_HALF - radius - 0.04;
  if (Math.abs(x) > bound || Math.abs(z) > bound) return false;
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const minDist = radius + o.radius + 0.05;
    if ((x - o.x) ** 2 + (z - o.z) ** 2 < minDist * minDist) {
      return false;
    }
  }
  return true;
}

function findBackedSpawn(origin, backDirX, backDirZ, stepDist, radius, obstacles, otherPos, desiredSep) {
  const baseAngle = Math.atan2(backDirX, backDirZ);
  const angleOffsets = [0, 0.26, -0.26, 0.54, -0.54, 0.85, -0.85, 1.18, -1.18, 1.52, -1.52, 1.9, -1.9];
  const stepScales = [1.0, 1.15, 0.85, 0.65, 0.45, 0.25];

  let best = resolveSafePosition(origin.x, origin.z, radius, obstacles);
  let bestScore = -Infinity;

  const evalCandidate = (cx, cz, anglePenalty) => {
    const safe = resolveSafePosition(cx, cz, radius, obstacles);
    if (!isSpawnClear(safe.x, safe.z, radius, obstacles)) return;
    const sep = Math.hypot(safe.x - otherPos.x, safe.z - otherPos.z);
    const sepGain = Math.min(sep, desiredSep);
    const overshoot = Math.max(0, sep - desiredSep) * 0.15;
    const score = sepGain * 10 - anglePenalty * 1.4 - overshoot;
    if (score > bestScore) {
      bestScore = score;
      best = safe;
    }
  };

  evalCandidate(origin.x, origin.z, 0);

  for (let ai = 0; ai < angleOffsets.length; ai++) {
    const off = angleOffsets[ai];
    const a = baseAngle + off;
    const sx = Math.sin(a);
    const sz = Math.cos(a);
    for (let si = 0; si < stepScales.length; si++) {
      const dist = stepDist * stepScales[si];
      evalCandidate(origin.x + sx * dist, origin.z + sz * dist, Math.abs(off));
    }
  }

  return best;
}

/**
 * Compute starting world positions for attacker and defender so they begin
 * at least ~5 world units apart, staying inside board bounds and clear of obstacles.
 */
export function computeDuelSpawnPositions(
  attackerSq,
  defenderSq,
  atkRadius,
  defRadius,
  obstacles,
  minSpacing = MIN_SPAWN_SPACING
) {
  const rawAtk = sqToWorld(attackerSq, 0);
  const rawDef = sqToWorld(defenderSq, 0);

  let atk = resolveSafePosition(rawAtk.x, rawAtk.z, atkRadius, obstacles);
  let def = resolveSafePosition(rawDef.x, rawDef.z, defRadius, obstacles);

  let dx = def.x - atk.x;
  let dz = def.z - atk.z;
  let curDist = Math.hypot(dx, dz);

  if (curDist < minSpacing) {
    const dirX = curDist > 0.001 ? dx / curDist : 0;
    const dirZ = curDist > 0.001 ? dz / curDist : -1;
    const halfStep = (minSpacing - curDist) * 0.5;

    const nextAtk = findBackedSpawn(atk, -dirX, -dirZ, halfStep, atkRadius, obstacles, def, curDist + halfStep);
    const nextDef = findBackedSpawn(def, dirX, dirZ, halfStep, defRadius, obstacles, nextAtk, minSpacing);
    atk = nextAtk;
    def = nextDef;

    dx = def.x - atk.x;
    dz = def.z - atk.z;
    curDist = Math.hypot(dx, dz);
    if (curDist < minSpacing - 0.1) {
      const nx = curDist > 0.001 ? dx / curDist : dirX;
      const nz = curDist > 0.001 ? dz / curDist : dirZ;
      const rem = minSpacing - curDist;

      atk = findBackedSpawn(atk, -nx, -nz, rem, atkRadius, obstacles, def, minSpacing);
      dx = def.x - atk.x;
      dz = def.z - atk.z;
      curDist = Math.hypot(dx, dz);

      if (curDist < minSpacing - 0.1) {
        const nx2 = curDist > 0.001 ? dx / curDist : nx;
        const nz2 = curDist > 0.001 ? dz / curDist : nz;
        def = findBackedSpawn(def, nx2, nz2, minSpacing - curDist, defRadius, obstacles, atk, minSpacing);
      }
    }

    curDist = Math.hypot(def.x - atk.x, def.z - atk.z);
    if (curDist < 5.0) {
      const searchFree = (mover, moverRadius, anchor) => {
        let best = mover;
        let bestDist = Math.hypot(mover.x - anchor.x, mover.z - anchor.z);
        for (let r = 2.0; r <= 7.0; r += 1.0) {
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2;
            const safe = resolveSafePosition(
              mover.x + Math.sin(a) * r,
              mover.z + Math.cos(a) * r,
              moverRadius,
              obstacles
            );
            if (!isSpawnClear(safe.x, safe.z, moverRadius, obstacles)) continue;
            const d = Math.hypot(safe.x - anchor.x, safe.z - anchor.z);
            if (d > bestDist && bestDist < minSpacing) {
              bestDist = d;
              best = safe;
            }
          }
          if (bestDist >= minSpacing) break;
        }
        return best;
      };
      atk = searchFree(atk, atkRadius, def);
      if (Math.hypot(def.x - atk.x, def.z - atk.z) < 5.0) {
        def = searchFree(def, defRadius, atk);
      }
    }
  }

  return {
    atkPos: new THREE.Vector3(atk.x, 0, atk.z),
    defPos: new THREE.Vector3(def.x, 0, def.z)
  };
}

/**
 * Break a static cover chess piece for the rest of the duel: remove it from the active cover list
 * (so bullets, line of sight, bots and fighters pass straight through its square), hide its board
 * mesh, and remember it for restoration. Returns false if it was already broken / missing.
 */
export function breakBoardObstacle(obstacles, brokenObstacles, obstacle) {
  if (!obstacle || obstacle.broken) return false;
  const idx = obstacles.indexOf(obstacle);
  if (idx !== -1) obstacles.splice(idx, 1);
  obstacle.broken = true;
  obstacle.hp = 0;
  resetObstacleMeshPose(obstacle);
  if (obstacle.mesh) obstacle.mesh.visible = false;
  brokenObstacles.push(obstacle);
  return true;
}

// ---------------------------------------------------------------------------
// Multi-shot hardwood cover durability
// ---------------------------------------------------------------------------

/**
 * Hit points of a bystander chess piece used as duel cover. Light pieces splinter quickly,
 * the Rook tower & King hold up as heavy hardwood fortresses.
 */
export const OBSTACLE_PIECE_HP = Object.freeze({ p: 75, n: 105, b: 105, q: 130, r: 155, k: 170 });

/**
 * Per-weapon multiplier applied to a shot's damage when it strikes wooden cover (keyed by the
 * shooter's piece type). Keeps break counts readable: Pistol 10 → 22 (Pawn cover ≈ 4 shots),
 * Shotgun 8×4 = 32/blast (≈ 3 blasts), Sniper 34 → 51 (2 hits), Rocket 34 direct + 34 splash.
 */
export const OBSTACLE_WEAPON_DAMAGE_MULT = Object.freeze({ p: 2.2, n: 1.0, b: 1.5, r: 1.0, q: 1.0, k: 1.0 });

/** hp / maxHp at or below which cover is "critical": extra splinters + persistent lean. */
export const OBSTACLE_CRITICAL_FRACTION = 0.45;
const OBSTACLE_CRITICAL_LEAN = 0.05;      // rad, persistent lean of critically damaged cover
const OBSTACLE_WOBBLE_DURATION = 0.42;    // s, damped shudder after each hit
const OBSTACLE_WOBBLE_FREQ = 31;          // rad/s
const OBSTACLE_WOBBLE_DAMP = 8.5;         // 1/s

export function getObstaclePieceHp(type) {
  return OBSTACLE_PIECE_HP[type] ?? OBSTACLE_PIECE_HP.p;
}

/** Damage a single shot/pellet from a `shooterType` weapon deals to wooden cover. */
export function getObstacleHitDamage(shooterType, baseDamage) {
  return Math.max(0, baseDamage || 0) * (OBSTACLE_WEAPON_DAMAGE_MULT[shooterType] ?? 1.0);
}

/** Reset an obstacle to full HP for a new duel and snapshot its resting (upright) mesh pose. */
export function initObstacleDurability(o) {
  o.maxHp = getObstaclePieceHp(o.type);
  o.hp = o.maxHp;
  o.broken = false;
  o.critical = false;
  o.hitShake = 0;
  o.wobbleT = 0;
  o.wobbleAmp = 0;
  o.hitDirX = 0;
  o.hitDirZ = 0;
  o.leanX = 0;
  o.leanZ = 0;
  // Rest pose. NOTE: a yaw-π piece decomposes to Euler (±π, 0, ±π), so the upright pose is
  // the snapshotted base rotation — never hard-coded zeros.
  const m = o.mesh;
  o.baseRotX = m ? m.rotation.x : 0;
  o.baseRotY = m ? m.rotation.y : 0;
  o.baseRotZ = m ? m.rotation.z : 0;
  return o;
}

/** Put an obstacle's mesh back to its exact upright rest rotation. */
export function resetObstacleMeshPose(o) {
  if (!o || !o.mesh || o.baseRotX === undefined) return;
  o.mesh.rotation.set(o.baseRotX, o.baseRotY, o.baseRotZ);
}

/**
 * Apply `amount` damage to a cover piece hit along horizontal travel direction (dirX, dirZ).
 * Pure game logic (no VFX/SFX). Returns null if the piece was already broken, otherwise
 * `{ broken, critical, becameCritical }`. A broken piece is spliced out of `obstacles`
 * (collision, LOS and raycasts) and pushed to `brokenObstacles` for post-duel restoration.
 */
export function damageBoardObstacle(obstacles, brokenObstacles, o, amount, dirX = 0, dirZ = 0) {
  if (!o || o.broken) return null;
  if (o.maxHp === undefined || o.hp === undefined) initObstacleDurability(o);
  o.hp = Math.max(0, o.hp - Math.max(0, amount));
  if (o.hp <= 0) {
    breakBoardObstacle(obstacles, brokenObstacles, o);
    return { broken: true, critical: true, becameCritical: false };
  }

  const len = Math.hypot(dirX, dirZ);
  if (len > 1e-6) {
    o.hitDirX = dirX / len;
    o.hitDirZ = dirZ / len;
  }
  // Fresh damped shudder, bigger for heavier hits
  o.hitShake = 1;
  o.wobbleT = 0;
  o.wobbleAmp = clamp(0.045 + (amount / o.maxHp) * 0.32, 0.045, 0.13);

  const wasCritical = o.critical;
  o.critical = o.hp / o.maxHp <= OBSTACLE_CRITICAL_FRACTION;
  const becameCritical = o.critical && !wasCritical;
  if (becameCritical) {
    // Sag away from the hit that cracked it (fallback: arbitrary but stable direction)
    const lx = len > 1e-6 ? o.hitDirX : 0.7071;
    const lz = len > 1e-6 ? o.hitDirZ : 0.7071;
    o.leanX = lx * OBSTACLE_CRITICAL_LEAN;
    o.leanZ = lz * OBSTACLE_CRITICAL_LEAN;
  }
  return { broken: false, critical: o.critical, becameCritical };
}

const _wobbleAxis = new THREE.Vector3();
const _wobbleQuat = new THREE.Quaternion();
const _wobbleBaseQuat = new THREE.Quaternion();
const _wobbleEuler = new THREE.Euler();

/**
 * Advance a cover piece's damped hit shudder + critical lean and write it to its mesh as a
 * world-space tilt (top of the piece leans along the bullet's travel). Returns to the exact
 * rest pose once the shudder ends (unless it's critically leaning).
 */
export function updateObstacleWobble(o, dt) {
  if (!o || o.broken || o.baseRotX === undefined) return;
  const hasLean = o.leanX !== 0 || o.leanZ !== 0;
  if (o.hitShake <= 0 && !hasLean) return;

  let w = 0;
  if (o.hitShake > 0) {
    o.wobbleT += dt;
    o.hitShake = Math.max(0, 1 - o.wobbleT / OBSTACLE_WOBBLE_DURATION);
    if (o.hitShake > 0) {
      w = o.wobbleAmp * Math.exp(-OBSTACLE_WOBBLE_DAMP * o.wobbleT) * Math.cos(OBSTACLE_WOBBLE_FREQ * o.wobbleT);
    }
  }
  const tx = o.leanX + o.hitDirX * w;
  const tz = o.leanZ + o.hitDirZ * w;
  const angle = Math.hypot(tx, tz);
  const m = o.mesh;
  if (!m) return;
  if (angle < 1e-5) {
    resetObstacleMeshPose(o);
    return;
  }
  // Rotation that tips +Y toward (tx, 0, tz): axis = Y × d = (tz, 0, -tx)
  _wobbleAxis.set(tz / angle, 0, -tx / angle);
  _wobbleQuat.setFromAxisAngle(_wobbleAxis, angle);
  _wobbleBaseQuat.setFromEuler(_wobbleEuler.set(o.baseRotX, o.baseRotY, o.baseRotZ));
  m.quaternion.copy(_wobbleQuat).multiply(_wobbleBaseQuat);
}

/**
 * Post-duel restoration: every touched cover piece is made visible again, reset to full HP and
 * snapped back to its upright rest pose. Empties `brokenObstacles` in place.
 */
export function restoreDuelObstacles(allObstacles, brokenObstacles) {
  const lists = [allObstacles || [], brokenObstacles || []];
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      resetObstacleMeshPose(o);
      if (o.mesh) o.mesh.visible = true;
      o.broken = false;
      o.critical = false;
      o.hitShake = 0;
      o.leanX = 0;
      o.leanZ = 0;
      if (o.maxHp !== undefined) o.hp = o.maxHp;
    }
  }
  if (brokenObstacles) brokenObstacles.length = 0;
}

/** Back-compat: restore only the broken pieces. */
export function restoreBrokenObstacles(brokenObstacles) {
  restoreDuelObstacles(null, brokenObstacles);
}

export class DuelArena {
  constructor(gameScene, cameraController, floatingLayer) {
    this.gameScene = gameScene;
    this.scene = gameScene.scene;
    this.cameraController = cameraController;
    this.floatingLayer = floatingLayer;

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.vfx = new VFXSystem(this.group);
    this.fpsCtrl = new FpsController(gameScene.canvas, {
      onLockChange: (locked, programmatic) => this._handlePointerLockChange(locked, programmatic)
    });

    // Dedicated viewmodels (single-player uses viewmodels[0], split-screen uses both)
    // Both share the main scene's PMREM environment so metallic PBR guns reflect properly in FPS
    const fullAspect = window.innerWidth / window.innerHeight;
    const vmOpts = { environment: gameScene.scene.environment, environmentIntensity: 0.9 };
    this.viewmodels = [
      new WeaponViewmodel(fullAspect, vmOpts),
      new WeaponViewmodel(fullAspect * 0.5, vmOpts)
    ];
    this._scheduleWeaponPrewarm();

    this.active = false;
    this.phase = 'idle'; // 'idle' | 'swoop' | 'intro' | 'fighting' | 'finished'
    this.paused = false;
    this.mode = 'cpu';   // 'cpu' | 'local'
    this.humanColor = 'w';
    this.timeRemaining = DUEL_TIME_LIMIT;
    this.bulletTracersEnabled = true;

    this.attacker = null;
    this.defender = null;
    this.fighters = [];
    this.obstacles = [];
    this.brokenObstacles = [];
    this._duelObstacles = [];
    this.shieldWalls = [];

    // Scratch vectors for wood-crumble impact directions (no per-hit allocations)
    this._impactDir = { x: 0, y: 0, z: 0 };
    this._chipNormal = { x: 0, y: 0, z: 0 };
    this._killDir = { x: 0, y: 0, z: 0 };
    this._killDirValid = false;
    this._lastCrumbleSfxAt = -1;
    this._lastChipSfxAt = -1;
    this._obsNormal = { x: 0, y: 0, z: 0 };
    this._decalNormal = { x: 0, y: 0, z: 0 };
    this._projObsHit = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0 };

    this.botAI = new DuelBotAI();
    this.banter = new DuelBanter(floatingLayer); // CPU trash-talk speech bubble

    this.onHudUpdate = null;
    this.onDuelEnd = null;
    this.onCountdownTick = null;
    this.onPauseChange = null;

    this._introTimer = 0;
    this._lastCountdownNum = 4;
    this._endDelayTimer = 0;
    this._slowMoTimer = 0;
    // Visual-only hit-stop: scales VFX / viewmodel / wobble dt for a few frames on heavy impacts.
    // Gameplay timers (duel clock, cooldowns, movement, projectiles, invuln) always use real dt.
    this._hitStopTimer = 0;
    this._hitStopDuration = 0;
    this._hitStopScale = 1;
    this._tmpHeadPos = new THREE.Vector3();
    this._tmpMuzzle = new THREE.Vector3();
    this._splitVp0 = { x: 0, y: 0, w: 1, h: 1 };
    this._splitVp1 = { x: 0, y: 0, w: 1, h: 1 };
    this._banterBounds = { x: 0, y: 0, w: 1, h: 1 };
    this._hudAtkSnap = { abilities: [] };
    this._hudDefSnap = { abilities: [] };
    this._hudSnapshot = {
      mode: 'cpu', phase: 'idle', paused: false, pointerLocked: false, sensitivity: 1,
      timeRemaining: 0, attacker: this._hudAtkSnap, defender: this._hudDefSnap,
      p1: this._hudAtkSnap, p2: this._hudDefSnap, ultCallout: null
    };
    // Shared unit fighter helper geometries (scaled per fighter -> zero per-duel GPU buffer uploads)
    this._unitFootRingGeo = new THREE.RingGeometry(1.0, 1.15, 28);
    this._unitFootRingGeo.userData.disposable = false;
    this._unitBubbleGeo = new THREE.SphereGeometry(1.0, 20, 14);
    this._unitBubbleGeo.userData.disposable = false;
    this._unitDomeGeo = new THREE.SphereGeometry(1.0, 28, 20);
    this._unitDomeGeo.userData.disposable = false;
    // Reusable pulsePostFX options (per-viewer distance-scaled pulses allocate nothing)
    this._fxScratch = { chromatic: 0, bloom: 0, flash: 0, flashColor: null, distort: 0 };
    this._pendingResult = null;
    this._hadPointerLockThisDuel = false;

    this.damageNumbers = [];
    this.enemyBars = []; // Overhead world-space bars rendered per viewport

    this._initProjectilePool();
    this._initWallPool();
    this._initKitState();
    this._bindEscapeFallback();

    this._onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (this.mode === 'local') {
        this.viewmodels[0].setAspect((w * 0.5) / h);
        this.viewmodels[1].setAspect((w * 0.5) / h);
      } else {
        this.viewmodels[0].setAspect(w / h);
      }
    };
    window.addEventListener('resize', this._onResize);
  }

  _bindEscapeFallback() {
    this._onEscKey = (e) => {
      if (!this.active || this.phase !== 'fighting') return;
      if (e.code === 'Escape') {
        // When pointer lock isn't active (e.g. headless browser or user never locked yet),
        // Esc still cleanly pauses the duel.
        if (!this.fpsCtrl.isLocked && !this.paused) {
          this.setPaused(true);
        }
      }
    };
    window.addEventListener('keydown', this._onEscKey);
  }

  _handlePointerLockChange(locked, programmatic) {
    if (!this.active) return;
    if (locked) {
      this._hadPointerLockThisDuel = true;
      if (this.paused) {
        this.setPaused(false);
      }
    } else if (!programmatic && this.phase === 'fighting') {
      // User pressed Esc to unlock pointer mid-duel -> pause duel & bot
      this.setPaused(true);
    }
  }

  setPaused(paused) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (this.onPauseChange) {
      this.onPauseChange(this.paused, this.fpsCtrl.sensitivity);
    }
    if (this.onHudUpdate) {
      this.onHudUpdate(this.getHudSnapshot());
    }
  }

  resumeFromPause() {
    if (!this.active) return;
    this.setPaused(false);
    if (!this.fpsCtrl.touchMode) {
      this.fpsCtrl.requestLock();
    }
  }

  isTouchMode() {
    return Boolean(this.fpsCtrl.touchMode);
  }

  setSensitivity(value) {
    return this.fpsCtrl.setSensitivity(value);
  }

  getSensitivity() {
    return this.fpsCtrl.sensitivity;
  }

  applyGameplaySettings(settings) {
    if (!settings) return;
    if (Number.isFinite(Number(settings.sensitivity))) {
      this.fpsCtrl.setSensitivity(settings.sensitivity);
    }
    this.fpsCtrl.setInvertY(Boolean(settings.invertY));
    this.bulletTracersEnabled = settings.bulletTracers !== false;
    this.banter.enabled = settings.trashTalk !== false;
    if (!this.banter.enabled) this.banter.stop();
    if (settings.touchControls) {
      this.fpsCtrl.setTouchControlsMode(settings.touchControls);
    }
  }

  /**
   * Rook Fortify wall pool: one shared box geometry + WALL_POOL_SIZE pre-built mesh/material slots.
   * Casting Fortify only re-arms a slot (zero Three.js allocations). Slots double as the
   * `shieldWalls` collision entries consumed by physics.js / bot.js.
   */
  _initWallPool() {
    this._wallGeo = new THREE.BoxGeometry(WALL_WIDTH, WALL_HEIGHT, WALL_DEPTH);
    this._wallPool = [];
    for (let i = 0; i < WALL_POOL_SIZE; i++) {
      const material = createFortifyWallMaterial();
      material.uniforms.uHalfH.value = WALL_HEIGHT * 0.5;
      const mesh = new THREE.Mesh(this._wallGeo, material);
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this._wallPool.push({
        active: false,
        owner: null,
        mesh,
        material,
        colorHex: 0xf5c85b,
        teamColor: 'w',
        x: 0,
        z: 0,
        baseY: 0,
        yaw: 0,
        halfWidth: 1.38,
        halfDepth: 0.22,
        height: WALL_HEIGHT,
        riseProgress: 0,
        buildT: 0,
        rippleIdx: 0,
        crackLevel: 0,
        crackVis: 0,
        shudder: 0,
        lastHitSfxAt: -1,
        warned: false,
        timer: 0,
        maxTimer: 0
      });
    }
  }

  _acquireWallSlot() {
    let best = null;
    for (let i = 0; i < this._wallPool.length; i++) {
      const w = this._wallPool[i];
      if (!w.active) return w;
      if (!best || w.timer < best.timer) best = w;
    }
    // Every slot busy (cannot happen with 2 fighters and 8s CD / 4s life): recycle the oldest
    const idx = this.shieldWalls.indexOf(best);
    if (idx >= 0) this.shieldWalls.splice(idx, 1);
    return best;
  }

  _releaseWallSlot(w) {
    w.active = false;
    w.owner = null;
    w.mesh.visible = false;
  }

  /**
   * Shared Fortify wall impact response: shader ripple, damage-scaled glowing crack growth,
   * physical shudder, team sparks bounced back toward the shooter (backX/backZ), and throttled
   * shield-hit SFX (so multi-pellet shotgun blasts don't stack 8 simultaneous audio nodes).
   */
  _onShieldWallHit(wall, x, y, z, lx, ly, backX, backZ, heavy, damage = 12) {
    const isHeavy = heavy || damage >= 25;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const freshHit = wall.lastHitSfxAt < 0 || now - wall.lastHitSfxAt > 45;
    if (freshHit) {
      wall.lastHitSfxAt = now;
      sfx.playShieldHit();
      this.vfx.spawnWallHit(x, y, z, backX, backZ, wall.teamColor, isHeavy);
    } else {
      // Secondary pellets in the same blast: crisp light sparks without flooding the pool
      this.vfx.spawnSparks(x, y, z, wall.colorHex, 3, 4.2, { gravity: 10, scale: 0.65, life: 0.22 });
    }
    const slot = wall.rippleIdx % 4;
    wall.rippleIdx++;
    wall.material.uniforms.uRipples.value[slot].set(lx, ly, 0.0, 1.0);
    // Damage-proportional crack growth: minigun (4) = +0.036, pistol (10) = +0.091, sniper/rocket (34) = +0.31
    const crackDelta = clamp(damage / 110, 0.018, 0.34);
    wall.crackLevel = Math.min(1, wall.crackLevel + crackDelta);
    const shudderDelta = clamp(0.016 + (damage / 40) * 0.048, 0.016, 0.068);
    wall.shudder = Math.min(0.09, wall.shudder + shudderDelta);
  }

  _initProjectilePool() {
    const blueprints = getProjectileBlueprints();
    const defaultBp = blueprints.bullet;
    const defaultGlowGeo = defaultBp.buckets.find((b) => b.role === 'glow')?.geo || defaultBp.buckets[0].geo;
    const defaultBodyGeo = defaultBp.buckets.find((b) => b.role === 'body')?.geo || defaultGlowGeo;
    const defaultBodyMat = defaultBp.buckets.find((b) => b.role === 'body')?.mat || null;

    this._tracerGeo = new THREE.CylinderGeometry(0.042, 0.042, 1.0, 6);
    this._tracerGeo.rotateX(Math.PI / 2);
    this._haloGeo = new THREE.SphereGeometry(1.75, 10, 8);

    this.projectiles = [];
    for (let i = 0; i < PROJ_POOL_SIZE; i++) {
      const root = new THREE.Group();
      root.visible = false;

      const modelRoot = new THREE.Group();
      modelRoot.scale.fromArray(defaultBp.baseScale);
      root.add(modelRoot);

      // Private per-slot glow material so color tints & grenade fuse pulses allocate zero objects
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
      mat.color.setHex(0xffe484);

      const bodyMesh = new THREE.Mesh(defaultBodyGeo, defaultBodyMat || mat);
      bodyMesh.visible = false;
      const accentMesh = new THREE.Mesh(defaultBodyGeo, defaultBodyMat || mat);
      accentMesh.visible = false;
      const glowMesh = new THREE.Mesh(defaultGlowGeo, mat);
      glowMesh.visible = true;
      modelRoot.add(bodyMesh, accentMesh, glowMesh);

      const tracerMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const tracer = new THREE.Mesh(this._tracerGeo, tracerMat);
      tracer.visible = false;

      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xff8c42,
        transparent: true,
        opacity: 0.75,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const halo = new THREE.Mesh(this._haloGeo, haloMat);
      halo.visible = false;
      root.add(halo);

      this.group.add(root);
      this.group.add(tracer);

      this.projectiles.push({
        active: false,
        mesh: root,
        modelRoot,
        bodyMesh,
        accentMesh,
        glowMesh,
        modelKind: null,
        mat,
        tracer,
        tracerMat,
        halo,
        haloMat,
        owner: null,
        x: 0, y: 0.9, z: 0,
        vx: 0, vy: 0, vz: 0,
        radius: 0.12,
        damage: 10,
        splashRadius: 0,
        pierceLeft: 0,
        hitObstacles: new Set(),
        life: 0,
        maxLife: 1.5,
        colorHex: 0xffe484,
        isGrenade: false,
        smokeTimer: 0,
        fusePhase: 0,
        bounces: 0,
        kind: null,
        groundY: 0
      });
    }

    this.muzzleFlashGeo = new THREE.SphereGeometry(0.24, 8, 8);
  }

  _applyProjectileModel(p, modelKind) {
    if (p.modelKind === modelKind) return;
    const blueprints = getProjectileBlueprints();
    const bp = blueprints[modelKind] || blueprints.bullet;
    p.modelKind = modelKind;
    p.modelRoot.scale.fromArray(bp.baseScale);
    p.bodyMesh.visible = false;
    p.accentMesh.visible = false;
    p.glowMesh.visible = false;
    for (let i = 0; i < bp.buckets.length; i++) {
      const b = bp.buckets[i];
      if (b.role === 'body') {
        p.bodyMesh.geometry = b.geo;
        p.bodyMesh.material = b.mat;
        p.bodyMesh.visible = true;
      } else if (b.role === 'accent') {
        p.accentMesh.geometry = b.geo;
        p.accentMesh.material = b.mat;
        p.accentMesh.visible = true;
      } else if (b.role === 'glow') {
        p.glowMesh.geometry = b.geo;
        p.glowMesh.visible = true;
      }
    }
  }

  /**
   * Prepare fighters on the board BEFORE the camera swoops in, so the camera visibly
   * swoops behind the human fighter and pushes into its eyes!
   */
  prepareSwoop({
    attackerInfo,
    defenderInfo,
    attackerSq,
    defenderSq,
    attackerStartingHp = null,
    defenderStartingHp = null,
    obstacles,
    mode,
    humanColor,
    onCountdownTick,
    onHudUpdate,
    onDuelEnd,
    onPauseChange
  }) {
    this.cleanup();
    sfx.preloadDuelAudio([attackerInfo.type, defenderInfo.type]);

    this.active = true;
    this.phase = 'swoop';
    this.paused = false;
    this.mode = mode;
    this.humanColor = humanColor;
    // Own copy: crumbled cover pieces get spliced out mid-duel without touching the caller's list
    this.obstacles = obstacles ? obstacles.slice() : [];
    this.brokenObstacles = [];
    // Every cover piece this duel may touch (kept even after it's spliced out when broken)
    this._duelObstacles = this.obstacles.slice();
    for (let i = 0; i < this._duelObstacles.length; i++) {
      initObstacleDurability(this._duelObstacles[i]);
    }
    this._killDirValid = false;
    this.timeRemaining = DUEL_TIME_LIMIT;
    this.onCountdownTick = onCountdownTick;
    this.onHudUpdate = onHudUpdate;
    this.onDuelEnd = onDuelEnd;
    this.onPauseChange = onPauseChange;
    this._introTimer = 2.4;
    this._lastCountdownNum = 4;
    this._endDelayTimer = 0;
    this._slowMoTimer = 0;
    this._pendingResult = null;
    this._hadPointerLockThisDuel = false;
    this.botAI = new DuelBotAI();

    const atkCfg = PIECE_FIGHTER_CONFIG[attackerInfo.type];
    const defCfg = PIECE_FIGHTER_CONFIG[defenderInfo.type];
    const { atkPos, defPos } = computeDuelSpawnPositions(
      attackerSq,
      defenderSq,
      atkCfg.radius,
      defCfg.radius,
      obstacles
    );

    const initAngleAtk = Math.atan2(defPos.x - atkPos.x, defPos.z - atkPos.z);
    const initAngleDef = Math.atan2(atkPos.x - defPos.x, atkPos.z - defPos.z);

    this.attacker = this._createFighter(attackerInfo, 'attacker', atkPos, initAngleAtk, attackerStartingHp);
    this.defender = this._createFighter(defenderInfo, 'defender', defPos, initAngleDef, defenderStartingHp);
    this.fighters = [this.attacker, this.defender];

    // Identify primary human fighter for swoop framing
    const primary = this._getPrimaryHumanFighter();
    const enemy = primary === this.attacker ? this.defender : this.attacker;

    return {
      primaryPos: new THREE.Vector3(primary.x, 0, primary.z),
      enemyPos: new THREE.Vector3(enemy.x, 0, enemy.z),
      eyeHeight: primary.eyeHeight
    };
  }

  /**
   * Enter active first-person view & start 3-2-1 FIGHT countdown (called when camera swoop completes).
   */
  beginIntro() {
    if (!this.active) return;
    this.phase = 'intro';
    this._introTimer = 2.25;
    this._lastCountdownNum = 4;

    this.fpsCtrl.setActive(true);
    this._setupFirstPersonRenderMode();
    this._createEnemyOverheadBars();

    if (this.mode === 'cpu') {
      const human = this._getPrimaryHumanFighter();
      const bot = human === this.attacker ? this.defender : this.attacker;
      this.banter.start(bot, human);
      this.banter.onIntro();
    }
  }

  _getPrimaryHumanFighter() {
    if (this.mode === 'local') {
      return this.attacker.color === 'w' ? this.attacker : this.defender;
    }
    return this.attacker.color === this.humanColor ? this.attacker : this.defender;
  }

  _getP1Fighter() {
    return this.attacker.color === 'w' ? this.attacker : this.defender;
  }

  _getP2Fighter() {
    return this.attacker.color === 'b' ? this.attacker : this.defender;
  }

  _setupFirstPersonRenderMode() {
    const w = window.innerWidth;
    const h = window.innerHeight;

    if (this.mode === 'local') {
      const p1 = this._getP1Fighter();
      const p2 = this._getP2Fighter();
      this.viewmodels[0].setAspect((w * 0.5) / h);
      this.viewmodels[1].setAspect((w * 0.5) / h);
      this.viewmodels[0].setWeapon(p1.type, p1.color);
      this.viewmodels[1].setWeapon(p2.type, p2.color);

      this.gameScene.setSingleViewmodel(null);
      this.gameScene.setSplitScreen({
        enabled: true,
        leftCamera: this.gameScene.splitCameras[0],
        rightCamera: this.gameScene.splitCameras[1],
        leftViewmodel: this.viewmodels[0],
        rightViewmodel: this.viewmodels[1],
        beforeRender: (index) => {
          // Hide the viewer's own 3rd-person body, keep enemy visible (if alive)
          p1.root.visible = index === 1 && p1.hp > 0;
          p2.root.visible = index === 0 && p2.hp > 0;
          // Show personal Royal Guard dome lightly from inside
          if (index === 0 && p1.royalDome && p1.shieldHp > 0 && p1.shieldKind === 'royal') {
            p1.royalDome.visible = true;
          }
          if (index === 1 && p2.royalDome && p2.shieldHp > 0 && p2.shieldKind === 'royal') {
            p2.royalDome.visible = true;
          }
        },
        afterRender: () => {
          p1.root.visible = p1.hp > 0;
          p2.root.visible = p2.hp > 0;
        }
      });
    } else {
      const human = this._getPrimaryHumanFighter();
      this.viewmodels[0].setAspect(w / h);
      this.viewmodels[0].setWeapon(human.type, human.color);
      this.viewmodels[1].clearWeapon();
      // Hide human's own 3rd-person piece body in FPS
      human.root.visible = false;
      this.gameScene.setSplitScreen(null);
      this.gameScene.setSingleViewmodel(this.viewmodels[0]);
    }
  }

  _createFighter(info, role, pos, initialYaw, startingHp = null) {
    const config = PIECE_FIGHTER_CONFIG[info.type];
    const initHp = startingHp != null ? clamp(startingHp, 1, config.hp) : config.hp;
    const root = new THREE.Group();
    root.position.set(pos.x, 0, pos.z);
    root.rotation.y = initialYaw;

    const pieceMesh = createPieceMesh(info.type, info.color);
    root.add(pieceMesh);

    const ringMat = new THREE.MeshBasicMaterial({
      color: info.color === 'w' ? 0xf5c85b : 0xff3b5c,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide
    });
    const footRing = new THREE.Mesh(this._unitFootRingGeo, ringMat);
    footRing.scale.setScalar(config.radius + 0.08);
    footRing.rotation.x = -Math.PI / 2;
    footRing.position.y = 0.04;
    root.add(footRing);

    const pieceHeight = getPieceHeight(info.type);
    const pieceEyeHeight = getPieceEyeHeight(info.type);

    const weapon = createWeaponMesh(info.type, info.color);
    weapon.group.position.set(WEAPON_MOUNT_X[info.type] ?? 0.36, pieceEyeHeight - 0.32, 0.14);
    root.add(weapon.group);

    const flashMat = new THREE.MeshBasicMaterial({
      color: config.projColor,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending
    });
    const muzzleFlash = new THREE.Mesh(this.muzzleFlashGeo, flashMat);
    muzzleFlash.position.copy(weapon.muzzleOffset);
    muzzleFlash.visible = false;
    weapon.group.add(muzzleFlash);

    // Invulnerability shimmer (Pawn Dash / Spawn Protection): Fresnel + scrolling scanline / phase
    // shader in team colours, clearly readable by the opponent for the whole invuln window
    const team = getTeamColors(info.color);
    const bubbleMat = createInvulnShimmerMaterial(team.primary, team.accent);
    const bubbleR = config.radius + 0.55;
    const shieldBubble = new THREE.Mesh(this._unitBubbleGeo, bubbleMat);
    shieldBubble.position.y = pieceHeight * 0.5;
    shieldBubble.scale.set(bubbleR, Math.max(bubbleR, pieceHeight * 0.5), bubbleR);
    shieldBubble.userData.baseRadius = bubbleR;
    shieldBubble.userData.baseScaleY = shieldBubble.scale.y;
    shieldBubble.visible = false;
    root.add(shieldBubble);

    // King Royal Guard shader dome + counter-rotating feet rune rings
    const royalDomeMat = createRoyalDomeMaterial(0xffcf4d, team.accent);
    royalDomeMat.uniforms.uSeed.value = Math.random() * 10;
    const domeR = config.radius + 0.72;
    const royalDome = new THREE.Mesh(this._unitDomeGeo, royalDomeMat);
    royalDome.position.y = pieceHeight * 0.5;
    royalDome.scale.set(domeR, Math.max(domeR, pieceHeight * 0.5), domeR);
    royalDome.userData.baseRadius = domeR;
    royalDome.userData.baseAspectY = Math.max(1, pieceHeight / (2 * domeR));
    royalDome.visible = false;
    // Put royal dome in main arena group so even when player's own pieceMesh is hidden in FPS,
    // the King still sees the warm golden barrier dome around themselves!
    this.group.add(royalDome);

    const royalRings = this.vfx.createRoyalFeetRings();
    this.group.add(royalRings.group);

    this.group.add(root);

    const fighter = {
      role,
      type: info.type,
      color: info.color,
      config,
      root,
      pieceMesh,
      footRing,
      weapon,
      muzzleFlash,
      muzzleFlashTimer: 0,
      shieldBubble,
      shieldBubbleMat: bubbleMat,
      royalDome,
      royalDomeMat,
      royalDomeRippleIdx: 0,
      royalLockTimer: 0,
      royalLock: 0,
      royalRings,
      x: pos.x,
      y: 0,
      z: pos.z,
      vx: 0,
      vy: 0,
      vz: 0,
      grounded: true,
      // Launch-pad flight: horizontal boost carried for the whole airborne arc, plus re-trigger cooldown
      launchVX: 0,
      launchVZ: 0,
      launchCooldown: 0,
      radius: config.radius,
      height: getPieceHeight(info.type),
      eyeHeight: getPieceEyeHeight(info.type),
      yaw: initialYaw,
      pitch: 0,
      hp: initHp,
      maxHp: config.hp,
      tempHp: 0,
      tempHpTimer: 0,
      shieldHp: 0,
      shieldTimer: 0,
      invulnTimer: 0,
      spawnProtectTimer: 0,
      ammo: config.ammo,
      reloadTimer: 0,
      fireCooldown: 0,
      spinUpProgress: 0,
      chargeProgress: 0,
      charging: false,
      abilityCooldown: 0,
      // Ability & FPS feel state
      dashTimer: 0,
      dashDirX: 0,
      dashDirZ: 0,
      dashGhostTimer: 0,
      leapChargeTimer: 0,
      leapTimer: 0,
      leapDuration: 0.58,
      leapStartX: 0,
      leapStartY: 0,
      leapStartZ: 0,
      leapEndX: 0,
      leapEndY: 0,
      leapEndZ: 0,
      leapArcSideX: 0,
      leapArcSideZ: 0,
      leapLastX: pos.x,
      leapLastY: 0,
      leapLastZ: pos.z,
      leapTrailTimer: 0,
      leapRibbon: -1,
      landingSlam: 0,
      fovKick: 0,
      camRoll: 0,
      currentFov: FPS_BASE_FOV,
      scoped: false,
      sprinting: false,
      blinkLerpTimer: 0,
      materializeTimer: 0,
      blinkFromX: pos.x,
      blinkFromZ: pos.z,
      hitFlashTimer: 0,
      hitMarkerTimer: 0,
      damageDirAngle: 0,
      damageIndicatorTimer: 0,
      spreadBloom: 0,
      aimAssistLocked: false
    };
    this._initFighterKit(fighter);
    return fighter;
  }

  _createEnemyOverheadBars() {
    this.floatingLayer.innerHTML = '';
    this.enemyBars = [];

    if (this.mode === 'local') {
      // Viewport 0 (left) shows P2's overhead bar; Viewport 1 (right) shows P1's overhead bar
      const p1 = this._getP1Fighter();
      const p2 = this._getP2Fighter();
      this.enemyBars.push(this._makeOverheadBarEl(p2, 0));
      this.enemyBars.push(this._makeOverheadBarEl(p1, 1));
    } else {
      const human = this._getPrimaryHumanFighter();
      const enemy = human === this.attacker ? this.defender : this.attacker;
      this.enemyBars.push(this._makeOverheadBarEl(enemy, -1));
    }
  }

  _makeOverheadBarEl(targetFighter, viewportIndex) {
    const el = document.createElement('div');
    el.className = `floating-bar ${targetFighter.color === 'w' ? 'white-bar' : 'black-bar'}`;
    el.innerHTML = `
      <div class="fb-name">${targetFighter.color === 'w' ? 'WHITE' : 'BLACK'} ${targetFighter.config.name.toUpperCase()}</div>
      <div class="fb-hp-track">
        <div class="fb-temp-fill"></div>
        <div class="fb-hp-fill"></div>
        <div class="fb-shield-fill"></div>
      </div>
      <div class="fb-sub"></div>
    `;
    el.style.display = 'none';
    this.floatingLayer.appendChild(el);
    return {
      fighter: targetFighter,
      viewportIndex,
      el,
      hpFill: el.querySelector('.fb-hp-fill'),
      tempFill: el.querySelector('.fb-temp-fill'),
      shieldFill: el.querySelector('.fb-shield-fill'),
      sub: el.querySelector('.fb-sub')
    };
  }

  _spawnDamageNumber(x, y, z, text, color = '#ffdd55') {
    const el = document.createElement('div');
    el.className = 'damage-number';
    el.textContent = text;
    el.style.color = color;
    this.floatingLayer.appendChild(el);
    this.damageNumbers.push({
      el,
      pos: new THREE.Vector3(x + (Math.random() - 0.5) * 0.35, y, z + (Math.random() - 0.5) * 0.35),
      life: 0.82,
      maxLife: 0.82
    });
  }

  _spawnProjectile(opts) {
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (p.active) continue;
      p.active = true;
      p.owner = opts.owner;
      p.x = opts.x;
      p.y = opts.y ?? 0.92;
      p.z = opts.z;
      p.vx = opts.vx;
      p.vy = opts.vy ?? 0;
      p.vz = opts.vz;
      p.radius = opts.radius;
      p.damage = opts.damage;
      p.splashRadius = opts.splashRadius || 0;
      p.pierceLeft = opts.pierce || 0;
      p.hitObstacles.clear();
      p.life = opts.life || 1.65;
      p.maxLife = p.life;
      p.colorHex = opts.color;
      p.isGrenade = Boolean(opts.isGrenade);
      p.smokeTimer = 0;
      p.fusePhase = 0;
      p.bounces = 0;
      p.kind = null;
      p.groundY = 0;

      // Select & swap the pooled 3D projectile archetype (zero allocations)
      const modelKind = opts.modelKind
        || (p.isGrenade ? 'grenade'
          : opts.owner?.type === 'r' ? 'rocket'
          : opts.owner?.type === 'k' ? 'plasma'
          : 'bullet');
      this._applyProjectileModel(p, modelKind);

      // Boost glow brightness slightly so bloom catches exhausts, fuses & plasma cores
      p.mat.color.setHex(opts.color).multiplyScalar(2.1);
      p.mesh.scale.setScalar(opts.radius);
      p.mesh.position.set(p.x, p.y, p.z);
      if (modelKind === 'grenade' || modelKind === 'plasma') {
        p.mesh.rotation.set(Math.random() * 3.14, Math.random() * 6.28, Math.random() * 3.14);
      } else {
        p.mesh.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
      }
      p.mesh.visible = true;

      if (p.isGrenade) {
        p.tracer.visible = false;
        p.halo.visible = true;
        p.haloMat.color.setHex(0xff7a2e).multiplyScalar(1.8);
      } else {
        p.halo.visible = opts.splashRadius > 0;
        if (p.halo.visible) {
          p.haloMat.color.setHex(opts.color).multiplyScalar(1.7);
          p.haloMat.opacity = 0.65;
        }
        p.tracerMat.color.setHex(opts.color).multiplyScalar(1.85);
        p.tracer.visible = true;
        p.tracer.position.set(p.x, p.y, p.z);
        p.tracer.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
        p.tracer.scale.set(1.0, 1.0, opts.tracerLen || 1.15);
      }
      return p;
    }
    return null;
  }

  _startReload(f) {
    if (f.reloadTimer > 0 || f.ammo >= f.config.ammo) return;
    f.reloadTimer = f.config.reloadTime;
    if (f.charging) sfx.stopPlasmaCharge();
    f.charging = false;
    f.chargeProgress = 0;
    f.scoped = false;
    sfx.playReload(f.type);
    this.banter.onReload(f);
  }

  _getThirdPersonMuzzlePos(f) {
    f.root.position.set(f.x, f.y, f.z);
    f.root.rotation.y = f.yaw;
    f.root.updateMatrixWorld(true);
    this._tmpMuzzle.copy(f.weapon.muzzleOffset);
    f.weapon.group.localToWorld(this._tmpMuzzle);
    return this._tmpMuzzle;
  }

  _isHumanControlled(f) {
    if (this.mode === 'local') return true;
    return f.color === this.humanColor;
  }

  _getViewmodelForFighter(f) {
    if (this.mode === 'local') {
      return f.color === 'w' ? this.viewmodels[0] : this.viewmodels[1];
    }
    return f.color === this.humanColor ? this.viewmodels[0] : null;
  }

  _getSplitIndexForFighter(f) {
    if (this.mode !== 'local') return -1;
    return f.color === 'w' ? 0 : 1;
  }

  /**
   * Visual-only hit-stop (40–70ms): VFX, viewmodels and cover wobble run at `scale` × dt for
   * `duration` seconds. Never touches gameplay timers, movement, projectiles or invulnerability.
   */
  _triggerVisualHitStop(duration = 0.052, scale = 0.16) {
    const prevScale = this._hitStopTimer > 0 ? this._hitStopScale : 1;
    if (duration > this._hitStopTimer) {
      this._hitStopTimer = duration;
      this._hitStopDuration = duration;
    }
    this._hitStopScale = Math.min(prevScale, scale);
  }

  /** Screen-space pulse for one fighter's own viewport, only if that fighter is human-controlled. */
  _pulseFighterFX(f, opts) {
    if (!f || !this._isHumanControlled(f)) return;
    this.gameScene.pulsePostFX(opts, this._getSplitIndexForFighter(f));
  }

  /** Trauma for one fighter's own camera, only if human-controlled. */
  _addFighterTrauma(f, amount) {
    if (!f || !this._isHumanControlled(f)) return;
    this.gameScene.addTrauma(amount, this._getSplitIndexForFighter(f));
  }

  /**
   * Distance-scaled trauma for every human viewer (heavy up close, still felt across the board).
   * `nearRadius`: full trauma inside; falls off to `minTrauma` at `farRadius`.
   */
  _addTraumaAt(x, y, z, peak, nearRadius = 2.5, farRadius = 16, minTrauma = 0.08) {
    if (this.mode === 'local') {
      this._traumaForViewer(this._getP1Fighter(), 0, x, y, z, peak, nearRadius, farRadius, minTrauma);
      this._traumaForViewer(this._getP2Fighter(), 1, x, y, z, peak, nearRadius, farRadius, minTrauma);
    } else if (this.attacker && this.defender) {
      this._traumaForViewer(this._getPrimaryHumanFighter(), -1, x, y, z, peak, nearRadius, farRadius, minTrauma);
    }
  }

  _traumaForViewer(f, splitIndex, x, y, z, peak, nearRadius, farRadius, minTrauma) {
    if (!f) return;
    const d = Math.hypot(f.x - x, (f.y - y) * 0.6, f.z - z);
    const k = clamp(1 - (d - nearRadius) / Math.max(0.01, farRadius - nearRadius), 0, 1);
    this.gameScene.addTrauma(Math.max(minTrauma, peak * k * k), splitIndex);
  }

  /** Planar distance from (x, z) to the closest human-controlled fighter (Infinity if none). */
  _nearestHumanDistance(x, z) {
    let best = Infinity;
    for (let i = 0; i < this.fighters.length; i++) {
      const f = this.fighters[i];
      if (!this._isHumanControlled(f)) continue;
      const d = Math.hypot(f.x - x, f.z - z);
      if (d < best) best = d;
    }
    return best;
  }

  /** Per-viewer post FX scaled by distance to a world event (e.g. a nearby explosion). */
  _pulseFXAt(x, z, radius, opts, minScale = 0) {
    if (this.mode === 'local') {
      this._pulseForViewer(this._getP1Fighter(), 0, x, z, radius, opts, minScale);
      this._pulseForViewer(this._getP2Fighter(), 1, x, z, radius, opts, minScale);
    } else if (this.attacker && this.defender) {
      this._pulseForViewer(this._getPrimaryHumanFighter(), -1, x, z, radius, opts, minScale);
    }
  }

  _pulseForViewer(f, splitIndex, x, z, radius, opts, minScale) {
    if (!f) return;
    const k = clamp(1 - Math.hypot(f.x - x, f.z - z) / radius, minScale, 1);
    if (k <= 0.01) return;
    const o = this._fxScratch;
    o.chromatic = (opts.chromatic || 0) * k;
    o.bloom = (opts.bloom || 0) * k;
    o.flash = (opts.flash || 0) * k;
    o.flashColor = opts.flashColor ?? null;
    o.distort = (opts.distort || 0) * k;
    this.gameScene.pulsePostFX(o, splitIndex);
  }

  /**
   * Trace a single instant FPS hitscan bullet ray (CS2 / Valorant style).
   * Resolves cover obstacles (with pierce), Rook Fortify shield walls, enemy capsule,
   * and board/table/living-room surfaces in exact distance order.
   */
  _traceHitscanRay(f, opponent, ox, oy, oz, dir, maxRange, enemyHitsOut) {
    const cfg = f.config;

    // 1. Find nearest living-room geometry hit (chessboard, coffee table, mug, books, furniture, floor, walls)
    const roomHit = rayIntersectsRoom(ox, oy, oz, dir.x, dir.y, dir.z, maxRange);
    const envMaxT = roomHit ? roomHit.t : maxRange;

    // 2. Gather all interactive hits along [0, envMaxT]
    const hits = [];

    // Enemy Fortify shield walls
    for (let w = 0; w < this.shieldWalls.length; w++) {
      const wall = this.shieldWalls[w];
      if (wall.owner === f) continue;
      const wh = rayIntersectsShieldWall(ox, oy, oz, dir.x, dir.y, dir.z, wall, envMaxT);
      if (wh) {
        hits.push({ t: wh.t, kind: 'shieldWall', hit: wh, wall });
      }
    }

    // Static chess piece cover obstacles (sitting on chessboard y = 0..cylH)
    for (let i = 0; i < this.obstacles.length; i++) {
      const o = this.obstacles[i];
      const cylH = o.height ?? 1.65;
      const ch = rayIntersectsCylinder(ox, oy, oz, dir.x, dir.y, dir.z, o.x, o.z, o.radius, cylH, envMaxT);
      if (ch) {
        hits.push({ t: ch.t, kind: 'obstacle', hit: ch, obstacle: o, cylH });
      }
    }

    // Enemy fighter 3D capsule
    if (opponent && opponent.hp > 0) {
      const eh = rayIntersectsCapsule(
        ox, oy, oz,
        dir.x, dir.y, dir.z,
        opponent.x, opponent.y, opponent.z,
        opponent.radius + 0.04,
        opponent.height,
        envMaxT
      );
      if (eh) {
        hits.push({ t: eh.t, kind: 'enemy', hit: eh });
      }
    }

    // Enemy Prism Snare totems (destructible)
    const th = this._rayHitTotem(f, ox, oy, oz, dir, envMaxT);
    if (th) hits.push({ t: th.t, kind: 'totem', hit: th.hit, totem: th.totem });

    hits.sort((a, b) => a.t - b.t);

    // 3. Walk hits in distance order (handling Bishop cover pierce seamlessly)
    let pierceLeft = cfg.pierce || 0;
    for (let i = 0; i < hits.length; i++) {
      const entry = hits[i];
      if (entry.kind === 'shieldWall') {
        const { hit, wall } = entry;
        this._onShieldWallHit(wall, hit.x, hit.y, hit.z, hit.lx, hit.ly, -dir.x, -dir.z, cfg.damage >= 25, cfg.damage);
        return { x: hit.x, y: hit.y, z: hit.z, t: hit.t };
      }

      if (entry.kind === 'obstacle') {
        const { hit, obstacle } = entry;
        this.vfx.spawnSparks(hit.x, hit.y, hit.z, 0xffe4b5, 6, 4.8, { scale: 0.85, life: 0.24 });
        // Each bullet/pellet chips the hardwood cover; it crumbles along the bullet's path at 0 HP
        this._damageBoardObstacle(obstacle, getObstacleHitDamage(f.type, this._shotDamage(f)), dir, hit);
        if (pierceLeft > 0) {
          pierceLeft--;
          continue;
        }
        return { x: hit.x, y: hit.y, z: hit.z, t: hit.t };
      }

      if (entry.kind === 'totem') {
        const { hit } = entry;
        this._damageTotem(entry.totem, this._shotDamage(f));
        return { x: hit.x, y: hit.y, z: hit.z, t: hit.t };
      }

      if (entry.kind === 'enemy') {
        const { hit } = entry;
        enemyHitsOut.push(hit);
        return { x: hit.x, y: hit.y, z: hit.z, t: hit.t };
      }
    }

    // 4. Terminated on living-room geometry (board, coffee table, mug, sofa, walls, floor) or max range
    if (roomHit) {
      const sx = roomHit.x + roomHit.nx * 0.05;
      const sy = roomHit.y + roomHit.ny * 0.05;
      const sz = roomHit.z + roomHit.nz * 0.05;
      this.vfx.spawnSparks(sx, sy, sz, roomHit.kind === 'board' ? cfg.projColor : 0xffe4b5, 5, 3.8, { scale: 0.75, life: 0.22 });
      if (roomHit.ny > 0.7) {
        this.vfx.spawnDecal(sx, roomHit.y + 0.025, sz, 'scorch', 0.32, 3.0);
      }
      return { x: roomHit.x, y: roomHit.y, z: roomHit.z, t: roomHit.t };
    }

    return {
      x: ox + dir.x * maxRange,
      y: oy + dir.y * maxRange,
      z: oz + dir.z * maxRange,
      t: maxRange
    };
  }

  _fireWeapon(f, opponent, isBot) {
    const cfg = f.config;
    if (f.reloadTimer > 0) return;
    if (f.ammo <= 0) {
      this._startReload(f);
      return;
    }

    const overdrive = f.overdriveTimer > 0;
    const surging = f.surgeTimer > 0;
    if (!overdrive) f.ammo--;
    f.fireCooldown = cfg.fireRate * this._fireRateMult(f);
    f.muzzleFlash.visible = true;
    f.muzzleFlashTimer = 0.055;
    f.spreadBloom = Math.min(1, f.spreadBloom + (f.type === 'q' ? 0.16 : 0.42));

    const vm = this._getViewmodelForFighter(f);
    if (vm) {
      vm.triggerFire(cfg.projColor);
    }

    let originX, originY, originZ;
    let visualMuzzleX, visualMuzzleY, visualMuzzleZ;
    let baseDir;

    if (!isBot) {
      // First-person 3D aim along exact camera crosshair sightline
      const aimDir = compute3DAimDirection(f.yaw, f.pitch);
      const eyeY = f.y + f.eyeHeight;
      const rightX = -Math.cos(f.yaw);
      const rightZ = Math.sin(f.yaw);

      // Visual muzzle offset matching the FPS viewmodel barrel tip
      visualMuzzleX = f.x + aimDir.x * 0.56 + rightX * (f.scoped ? 0.0 : 0.17);
      visualMuzzleY = eyeY + aimDir.y * 0.56 - (f.scoped ? 0.03 : 0.12);
      visualMuzzleZ = f.z + aimDir.z * 0.56 + rightZ * (f.scoped ? 0.0 : 0.17);

      if (cfg.hitscan) {
        // CS2 / Valorant style: gameplay ray fires straight from eye down crosshair (zero parallax)
        originX = f.x;
        originY = eyeY;
        originZ = f.z;
        baseDir = aimDir;
      } else {
        // Explosive projectile spawns at muzzle and converges on crosshair target
        originX = visualMuzzleX;
        originY = visualMuzzleY;
        originZ = visualMuzzleZ;
        const convergeDist = opponent
          ? clamp(Math.hypot(opponent.x - f.x, opponent.z - f.z), 3.0, 14.0)
          : 8.0;
        const aimPtX = f.x + aimDir.x * convergeDist;
        const aimPtY = eyeY + aimDir.y * convergeDist;
        const aimPtZ = f.z + aimDir.z * convergeDist;
        const ddx = aimPtX - originX;
        const ddy = aimPtY - originY;
        const ddz = aimPtZ - originZ;
        const dLen = Math.hypot(ddx, ddy, ddz) || 1;
        baseDir = { x: ddx / dLen, y: ddy / dLen, z: ddz / dLen };
      }

      // World-space muzzle point light flash
      this.vfx.spawnFlashLight(visualMuzzleX, visualMuzzleY, visualMuzzleZ, cfg.projColor, 4.5, 5.0, 0.06);
    } else {
      // Bot shoots from 3rd-person muzzle at current elevation (aiming cleanly across vertical differences too!)
      const muzzle = this._getThirdPersonMuzzlePos(f);
      originX = muzzle.x;
      originY = f.y + 0.92;
      originZ = muzzle.z;
      visualMuzzleX = originX;
      visualMuzzleY = originY;
      visualMuzzleZ = originZ;

      const distToOpp = opponent ? Math.hypot(opponent.x - f.x, opponent.z - f.z) : 6.0;
      const aimDist = Math.max(2.2, distToOpp);
      const aimPtX = f.x + Math.sin(f.yaw) * aimDist;
      const aimPtZ = f.z + Math.cos(f.yaw) * aimDist;
      const targetMidY = opponent ? opponent.y + opponent.height * 0.52 : originY;
      const dy = targetMidY - originY;

      const ddx = aimPtX - originX;
      const ddz = aimPtZ - originZ;
      const dLen = Math.hypot(ddx, dy, ddz) || 1;
      baseDir = { x: ddx / dLen, y: dy / dLen, z: ddz / dLen };

      this.vfx.spawnFlashLight(originX, originY, originZ, cfg.projColor, 5.0, 5.5, 0.06);
    }

    // Scoped Bishop uses the config's pinpoint scopedSpread; hip-fire keeps the loose base spread
    const effectiveSpread = this._shotSpread(f);
    const shotDamage = this._shotDamage(f);
    const baseYaw = Math.atan2(baseDir.x, baseDir.z);
    const basePitch = Math.asin(clamp(baseDir.y, -0.999, 0.999));

    if (cfg.hitscan) {
      const enemyHits = [];
      const maxRange = cfg.maxRange || 95;

      for (let i = 0; i < cfg.pellets; i++) {
        const yawOff = (Math.random() - 0.5) * 2 * effectiveSpread;
        const pitchOff = (Math.random() - 0.5) * 2 * effectiveSpread * (f.type === 'n' ? 0.68 : 0.85);
        const dir = compute3DAimDirection(baseYaw + yawOff, clampPitch(basePitch + pitchOff));
        const endPt = this._traceHitscanRay(f, opponent, originX, originY, originZ, dir, maxRange, enemyHits);

        // If point-blank impact is closer than the muzzle offset, start tracer smoothly near eye
        const startX = endPt.t < 0.95 ? originX + dir.x * 0.25 : visualMuzzleX;
        const startY = endPt.t < 0.95 ? originY + dir.y * 0.25 : visualMuzzleY;
        const startZ = endPt.t < 0.95 ? originZ + dir.z * 0.25 : visualMuzzleZ;

        if (this.bulletTracersEnabled) {
          // Promotion Surge: gold HDR tracers · Monarch Overdrive: white-gold tracers
          this.vfx.spawnBulletTracer(startX, startY, startZ, endPt.x, endPt.y, endPt.z, {
            colorHex: surging ? 0xffd060 : overdrive ? 0xfff4d0 : cfg.tracerColor ?? 0xfff2c8,
            vaporHex: surging ? 0xffe9a8 : overdrive ? 0xffd87a : cfg.tracerVaporColor ?? 0xeee8da,
            dartOpacity: surging || overdrive ? 0.85 : cfg.tracerOpacity ?? 0.56,
            vaporOpacity: surging || overdrive ? 0.3 : cfg.tracerVaporOpacity ?? 0.18,
            vaporDuration: cfg.tracerDuration ?? 0.17,
            thickness: (cfg.tracerThickness ?? 0.95) * (surging ? 1.4 : overdrive ? 1.2 : 1),
            dartSpeed: cfg.projSpeed || 240
          });
        }
        if (overdrive && i === 0) this._onOverdriveShot(f, endPt.x, endPt.y, endPt.z);
      }

      // Apply accumulated enemy damage once per shot (crisp single damage number for multi-pellet shotgun!)
      if (enemyHits.length > 0 && opponent && opponent.hp > 0) {
        const totalDamage = shotDamage * enemyHits.length;
        const firstHit = enemyHits[0];
        this._applyDamage(opponent, totalDamage, firstHit.x, firstHit.y, firstHit.z, f);
        // Extra sparks for additional shotgun pellet impacts
        for (let k = 1; k < enemyHits.length; k++) {
          const h = enemyHits[k];
          this.vfx.spawnSparks(h.x, h.y, h.z, 0xff4662, 4, 4.5, { scale: 0.75, life: 0.22 });
        }
      }
    } else {
      for (let i = 0; i < cfg.pellets; i++) {
        const yawOff = (Math.random() - 0.5) * 2 * effectiveSpread;
        const pitchOff = (Math.random() - 0.5) * 2 * effectiveSpread * 0.85;
        const dir = compute3DAimDirection(baseYaw + yawOff, clampPitch(basePitch + pitchOff));
        this._spawnProjectile({
          owner: f,
          x: originX,
          y: originY,
          z: originZ,
          vx: dir.x * cfg.projSpeed,
          vy: dir.y * cfg.projSpeed,
          vz: dir.z * cfg.projSpeed,
          radius: cfg.projRadius,
          damage: shotDamage,
          splashRadius: cfg.splashRadius,
          pierce: cfg.pierce,
          color: cfg.projColor,
          tracerLen: f.type === 'r' ? 1.5 : 1.2,
          life: 2.6
        });
      }
    }

    const splitIdx = this._getSplitIndexForFighter(f);
    const isLocalPlayer = !isBot;
    if (f.type === 'p') {
      sfx.playPistol();
      if (isLocalPlayer) this.gameScene.addShake(0.08, splitIdx);
    } else if (f.type === 'n') {
      sfx.playShotgun();
      if (isLocalPlayer) this.gameScene.addShake(0.24, splitIdx);
    } else if (f.type === 'b') {
      sfx.playSniper();
      if (isLocalPlayer) this.gameScene.addShake(0.28, splitIdx);
    } else if (f.type === 'r') {
      sfx.playRocket();
      if (isLocalPlayer) this.gameScene.addShake(0.22, splitIdx);
    } else if (f.type === 'q') {
      sfx.playMinigun();
      if (isLocalPlayer) this.gameScene.addShake(0.06, splitIdx);
    } else if (f.type === 'k') {
      sfx.playPlasmaFire();
      if (isLocalPlayer) this.gameScene.addShake(0.30, splitIdx);
    }

    if (f.ammo <= 0) {
      this._startReload(f);
    }
  }

  _tryUseAbility(f, moveX = 0, moveZ = 0) {
    if (f.abilityCooldown > 0 || this._kitBusy(f)) return;
    f.abilityCooldown = f.config.abilityCooldown;
    this.banter.onAbility(f);

    const dirX = Math.hypot(moveX, moveZ) > 0.1 ? moveX : Math.sin(f.yaw);
    const dirZ = Math.hypot(moveX, moveZ) > 0.1 ? moveZ : Math.cos(f.yaw);
    const dLen = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / dLen;
    const nz = dirZ / dLen;
    const isHuman = this._isHumanControlled(f);
    const splitIdx = this._getSplitIndexForFighter(f);

    if (f.type === 'p') {
      // PAWN – DASH (3-beat): burst (sonic pop ring + directional sparks + FOV punch + roll + tuck)
      // → dash (stretched smear ghosts, skid marks, dust wake, wind-tunnel lines, invuln shimmer)
      // → follow-through (dust settles, lines & FOV ease out). Gameplay numbers unchanged.
      f.dashTimer = 0.26;
      f.dashGhostTimer = 0;
      f.dashSkidToggle = 0;
      f.invulnTimer = Math.max(f.invulnTimer, 0.42);
      f.dashDirX = nx;
      f.dashDirZ = nz;
      f.fovKick = 12.0;
      // Lean the camera into the dash (strafe-right dash → roll right)
      const lateral = nx * -Math.cos(f.yaw) + nz * Math.sin(f.yaw);
      f.camRoll = -lateral * 0.065;
      sfx.playDash();
      this.vfx.spawnDashBurst(f.x, f.y, f.z, nx, nz, f.color, f.height);
      this.vfx.spawnDashGhost(f.type, f.color, f.x, f.y, f.z, f.yaw, nx, nz, 0.9);
      const vm = this._getViewmodelForFighter(f);
      if (vm) vm.triggerAbilityAnim('dash', 0.34);
      if (isHuman) {
        this.gameScene.pulsePostFX({
          speedLines: 1.0,
          speedLinesColor: getTeamColors(f.color).accent,
          chromatic: 0.009
        }, splitIdx);
        this.gameScene.addTrauma(0.22, splitIdx);
      }
    } else if (f.type === 'n') {
      // KNIGHT – LEAP SLAM: Long soaring L-arc over cover -> heavy 38 AoE slam damage on landing!
      const fwdX = Math.sin(f.yaw);
      const fwdZ = Math.cos(f.yaw);
      const sideX = -fwdZ;
      const sideZ = fwdX;
      const opp = f === this.attacker ? this.defender : this.attacker;
      const toOppX = opp.x - f.x;
      const toOppZ = opp.z - f.z;
      const distToOpp = Math.hypot(toOppX, toOppZ) || 0.001;
      const forwardDot = (toOppX * fwdX + toOppZ * fwdZ) / distToOpp;
      const toOppDotSide = toOppX * sideX + toOppZ * sideZ;
      const sideSign = toOppDotSide >= 0 ? 1 : -1;

      // Jump long distance (~7.4 units); if aimed directly at an enemy within slam range,
      // land right next to them for an accurate dunk instead of overshooting!
      let jumpDist = 7.4;
      let lateralEndOffset = 0.85 * sideSign;
      if (opp.hp > 0 && forwardDot > 0.78 && distToOpp >= 2.6 && distToOpp <= 8.2) {
        jumpDist = clamp(distToOpp - (f.radius + opp.radius + 0.35), 2.4, 7.6);
        lateralEndOffset = clamp(toOppDotSide, -1.2, 1.2);
      }

      const boundX = ROOM_HALF_X - f.radius - 1.4;
      const boundZ = ROOM_HALF_Z - f.radius - 1.4;
      let destX = clamp(f.x + fwdX * jumpDist + sideX * lateralEndOffset, -boundX, boundX);
      let destZ = clamp(f.z + fwdZ * jumpDist + sideZ * lateralEndOffset, -boundZ, boundZ);
      const destY = getSupportHeightAt(destX, destZ, f.y + 4.5, f.radius);
      const roomSafe = resolveRoomHorizontalCollisions(destX, destY, destZ, f.radius, f.height);
      destX = roomSafe.x;
      destZ = roomSafe.z;
      if (destY > -0.4 && Math.abs(destX) <= BOARD_HALF && Math.abs(destZ) <= BOARD_HALF) {
        const boardSafe = resolveSafePosition(destX, destZ, f.radius, this.obstacles);
        destX = boardSafe.x;
        destZ = boardSafe.z;
      }

      f.leapChargeTimer = 0.10; // Punchy crouch before takeoff
      f.leapStartX = f.x;
      f.leapStartY = f.y;
      f.leapStartZ = f.z;
      f.leapEndX = destX;
      f.leapEndY = getSupportHeightAt(destX, destZ, f.y + 4.5, f.radius);
      f.leapEndZ = destZ;
      // Subtle mid-air L-curve arc offset so the jump still feels like an iconic Knight L-leap
      f.leapArcSideX = sideX * sideSign * 1.15;
      f.leapArcSideZ = sideZ * sideSign * 1.15;

      // Anticipation beat (0.10s crouch): squash + tightening charge ring + converging sparks,
      // and a landing-zone telegraph at the slam radius both players can read & dodge.
      this.vfx.spawnLeapCharge(f.x, f.y, f.z, f.color, f.leapChargeTimer + 0.02);
      this.vfx.spawnLeapTelegraph(f.leapEndX, f.leapEndY, f.leapEndZ, 2.6, f.leapChargeTimer + f.leapDuration, f.color);
      sfx.playLeapCharge();
      f.fovKick = -5.0;
      const vm = this._getViewmodelForFighter(f);
      if (vm) vm.triggerAbilityAnim('leapCharge', 0.14);
    } else if (f.type === 'b') {
      // BISHOP – BLINK: Implosion -> lightning arc -> outward burst + sigils + chromatic distortion
      const rawAngle = Math.atan2(nx, nz);
      const diagIndex = Math.round((rawAngle - Math.PI / 4) / (Math.PI / 2));
      const diagAngle = diagIndex * (Math.PI / 2) + Math.PI / 4;
      const dist = 4.6;
      const boundX = ROOM_HALF_X - f.radius - 1.4;
      const boundZ = ROOM_HALF_Z - f.radius - 1.4;
      let destX = clamp(f.x + Math.sin(diagAngle) * dist, -boundX, boundX);
      let destZ = clamp(f.z + Math.cos(diagAngle) * dist, -boundZ, boundZ);
      let destY = getSupportHeightAt(destX, destZ, f.y + 1.5, f.radius);
      const roomSafe = resolveRoomHorizontalCollisions(destX, destY, destZ, f.radius, f.height);
      destX = roomSafe.x;
      destZ = roomSafe.z;
      if (destY > -0.4 && Math.abs(destX) <= BOARD_HALF && Math.abs(destZ) <= BOARD_HALF) {
        const boardSafe = resolveSafePosition(destX, destZ, f.radius, this.obstacles);
        destX = boardSafe.x;
        destZ = boardSafe.z;
      }
      destY = getSupportHeightAt(destX, destZ, f.y + 1.5, f.radius);

      const origX = f.x;
      const origY = f.y;
      const origZ = f.z;
      // Fold-space beat: origin dissolves into swirling glyphs + implosion + lingering rune circle,
      // then a branching lightning tether connects origin → destination.
      this.vfx.spawnBlinkOrigin(origX, origY, origZ, f.type, f.yaw, f.color);
      this.vfx.spawnBlinkArc(origX, origY + 0.98, origZ, destX, destY + 0.98, destZ, getTeamColors(f.color).primary);

      f.blinkFromX = origX;
      f.blinkFromZ = origZ;
      f.blinkLerpTimer = 0.14;
      f.x = destX;
      f.y = destY;
      f.z = destZ;
      f.vy = 0;
      f.invulnTimer = Math.max(f.invulnTimer, 0.16);
      f.fovKick = 10.0;
      // Real body stays hidden for the first beat of the scanline re-materialization (visual only)
      f.materializeTimer = 0.12;

      // Materialize beat: top-to-bottom scanline shell + sweeping scan ring, burst, counter rune circle
      this.vfx.spawnBlinkArrival(f.x, f.y, f.z, f.type, f.yaw, f.color);
      sfx.playBlink();

      const vm = this._getViewmodelForFighter(f);
      if (vm) vm.triggerAbilityAnim('blink', 0.3);
      if (isHuman) {
        // Caster's viewport ONLY: chromatic split + radial fold-space warp + white-cyan flash frame
        this.gameScene.pulsePostFX({
          chromatic: 0.024,
          distort: 0.95,
          flash: 0.42,
          flashColor: 0xbdfcff,
          bloom: 0.4
        }, splitIdx);
        this.gameScene.addTrauma(0.24, splitIdx);
      }
    } else if (f.type === 'r') {
      // ROOK – FORTIFY: Hex-grid shader energy wall rising out of whatever surface Rook stands on
      const fwdX = Math.sin(f.yaw);
      const fwdZ = Math.cos(f.yaw);
      const wx = clamp(f.x + fwdX * 1.55, -ROOM_HALF_X + 2.0, ROOM_HALF_X - 2.0);
      const wz = clamp(f.z + fwdZ * 1.55, -ROOM_HALF_Z + 2.0, ROOM_HALF_Z - 2.0);
      const baseY = getSupportHeightAt(wx, wz, f.y + 0.5, 0.3);

      // Pooled wall slot (zero Three.js allocations): static mesh, the shader assembles it hex-by-hex
      // in lockstep with the linear collision rise (riseProgress → uBuild).
      const team = getTeamColors(f.color);
      const w = this._acquireWallSlot();
      w.active = true;
      w.owner = f;
      w.colorHex = team.primary;
      w.teamColor = f.color;
      w.x = wx;
      w.z = wz;
      w.baseY = baseY;
      w.yaw = f.yaw;
      w.halfWidth = 1.38;
      w.halfDepth = 0.22;
      w.height = WALL_HEIGHT;
      w.riseProgress = 0;
      w.buildT = 0;
      w.rippleIdx = 0;
      w.crackLevel = 0;
      w.crackVis = 0;
      w.shudder = 0;
      w.lastHitSfxAt = -1;
      w.warned = false;
      w.timer = 4.0;
      w.maxTimer = 4.0;
      const u = w.material.uniforms;
      u.uColor.value.setHex(team.primary);
      u.uAccent.value.setHex(team.accent);
      u.uSeed.value = Math.random() * 10;
      u.uBuild.value = 0;
      u.uBuildT.value = 0;
      u.uCrack.value = 0;
      u.uFlicker.value = 1;
      u.uRise.value = 0;
      for (let r = 0; r < 4; r++) u.uRipples.value[r].w = 0;
      w.mesh.position.set(wx, baseY + WALL_HEIGHT * 0.5, wz);
      w.mesh.rotation.set(0, f.yaw, 0);
      w.mesh.visible = true;
      this.shieldWalls.push(w);

      this.vfx.spawnFortifyCast(wx, baseY, wz, f.yaw, f.color, WALL_WIDTH, WALL_HEIGHT);
      sfx.playFortify();
      const vm = this._getViewmodelForFighter(f);
      if (vm) vm.triggerAbilityAnim('fortify', 0.36);
      this._addFighterTrauma(f, 0.2);
      this._pulseFighterFX(f, { bloom: 0.28, chromatic: 0.006 });
    } else if (f.type === 'q') {
      // QUEEN – GRENADE BARRAGE: 3 glowing grenades with smoke trails & blinking fuse
      const eyeY = f.y + f.eyeHeight;
      const aimDir = this._isHumanControlled(f)
        ? compute3DAimDirection(f.yaw, f.pitch)
        : { x: Math.sin(f.yaw), y: 0.1, z: Math.cos(f.yaw) };

      for (let g = 0; g < 3; g++) {
        const a = f.yaw + GRENADE_SPREAD[g];
        const speed = 10.2;
        const gx = f.x + Math.sin(a) * 0.6;
        const gy = eyeY - 0.08;
        const gz = f.z + Math.cos(a) * 0.6;
        const gvx = Math.sin(a) * speed;
        const gvy = clamp(aimDir.y * 9.0 + 4.8, 2.8, 9.5);
        const gvz = Math.cos(a) * speed;
        this._spawnProjectile({
          owner: f,
          x: gx,
          y: gy,
          z: gz,
          vx: gvx,
          vy: gvy,
          vz: gvz,
          radius: 0.2,
          damage: 22,
          splashRadius: 2.25,
          color: 0xff8c42,
          // Staggered fuses: ripple of three detonations instead of one merged blast
          life: GRENADE_FUSES[g],
          isGrenade: true
        });
        // Predicted-arc preview flash (same ballistic constants as the grenade update)
        this.vfx.spawnArcPreview(gx, gy, gz, gvx, gvy, gvz, 18, GRENADE_FUSES[g], 0xffd08a, 0xff8c42, 0.3);
      }
      sfx.playGrenadeThrow();
      const vm = this._getViewmodelForFighter(f);
      if (vm) vm.triggerAbilityAnim('grenade', 0.34);
      this._addFighterTrauma(f, 0.1);
    } else if (f.type === 'k') {
      // KING – ROYAL GUARD: Golden rune dome (75 shield, 4s) + temporary +30 bonus HP for 5s (expires cleanly, never permanently heals!)
      f.shieldHp = 75;
      f.shieldTimer = 4.0;
      f.shieldKind = 'royal';
      f.tempHp = 30;
      f.tempHpTimer = 5.0;
      this._spawnDamageNumber(f.x, f.y + 2.3, f.z, '+30 TEMP HP (5s)', '#55ff99');
      // Crown-of-light burst + descending golden rune rings that lock into the dome (lock-in VFX
      // fires from _updateFighter after ROYAL_LOCK_DELAY), spiralling heal motes
      const domeR = f.royalDome.userData.baseRadius;
      this.vfx.spawnRoyalGuardCast(f.x, f.y, f.z, f.height, f.color, domeR, f.royalDome.userData.baseAspectY, f.y + f.height * 0.5);
      f.royalLockTimer = ROYAL_LOCK_DELAY;
      f.royalLock = 0;
      f.royalDomeMat.uniforms.uDamage.value = 0;
      sfx.playRoyalGuard();
      const vm = this._getViewmodelForFighter(f);
      if (vm) vm.triggerAbilityAnim('royal', 0.5);
      // Caster's viewport only: golden flash + bloom swell
      this._pulseFighterFX(f, ROYAL_CAST_PULSE);
      this._addFighterTrauma(f, 0.12);
    }
  }

  /**
   * King Royal Guard dome break. `dramatic` (broken by damage): big golden glass shatter, heavy
   * per-viewer trauma, visual hit-stop and a caster flash. Expiry: a softer version.
   */
  _shatterRoyalDome(f, dramatic) {
    const domeR = f.royalDome.userData.baseRadius;
    const cy = f.y + f.height * 0.5;
    this.vfx.spawnRoyalShatter(f.x, cy, f.z, domeR, f.royalDome.userData.baseAspectY, f.y, dramatic);
    sfx.playRoyalShatter(dramatic);
    f.royalLockTimer = 0;
    f.royalLock = 0;
    f.royalDome.visible = false;
    f.royalRings.group.visible = false;
    if (dramatic) {
      this._addTraumaAt(f.x, cy, f.z, 0.5, 2.2, 13, 0);
      this._addFighterTrauma(f, 0.3);
      this._triggerVisualHitStop(0.058, 0.15);
      this._pulseFighterFX(f, ROYAL_BREAK_PULSE);
    } else {
      this._addFighterTrauma(f, 0.12);
      this._pulseFighterFX(f, ROYAL_EXPIRE_PULSE);
    }
  }

  _launchKnightLeap(f) {
    f.leapTimer = f.leapDuration;
    f.leapLastX = f.x;
    f.leapLastY = f.y + 0.5;
    f.leapLastZ = f.z;
    f.leapTrailTimer = 0;
    this.vfx.spawnLeapTakeoff(f.x, f.y, f.z, f.color);
    // Continuous smooth ribbon along the L-curve arc (pooled; pushed every frame while airborne)
    f.leapRibbon = this.vfx.beginLeapRibbon(f.color);
    this.vfx.pushRibbonPoint(f.leapRibbon, f.x, f.y + 0.55, f.z);
    sfx.playLeap();
    f.fovKick = 6.0;
    const vm = this._getViewmodelForFighter(f);
    if (vm) vm.triggerAbilityAnim('leapAir', f.leapDuration);
    this._addFighterTrauma(f, 0.18);
  }

  _applyDamage(target, amount, impactX, impactY, impactZ, attacker = null) {
    if (this.phase !== 'fighting' || target.hp <= 0) return false;

    if (target.invulnTimer > 0) {
      this._spawnDamageNumber(
        target.x,
        target.y + 2.0,
        target.z,
        target.spawnProtectTimer > 0 ? 'PROTECTED' : 'DODGE',
        '#7df9ff'
      );
      this.banter.onBlocked(target);
      return false;
    }

    // Iron Joust: braced lance armor halves incoming damage
    if (target.joustBrace > 0 || target.joustTimer > 0) amount *= KIT.JOUST_DAMAGE_TAKEN;

    // Trigger attacker hit marker & crisp tick sound
    if (attacker && this._isHumanControlled(attacker)) {
      attacker.hitMarkerTimer = 0.16;
      sfx.playHitMarker();
    }

    // Compute directional damage indicator angle for victim HUD
    const sourceX = attacker ? attacker.x : impactX;
    const sourceZ = attacker ? attacker.z : impactZ;
    const angleToSource = Math.atan2(sourceX - target.x, sourceZ - target.z);
    target.damageDirAngle = normalizeAngle(angleToSource - target.yaw);
    target.damageIndicatorTimer = 0.72;

    let remaining = amount;
    if (target.shieldHp > 0) {
      const absorbed = Math.min(target.shieldHp, remaining);
      target.shieldHp -= absorbed;
      remaining -= absorbed;
      sfx.playShieldHit();
      this.vfx.spawnSparks(impactX, impactY, impactZ, 0xffe066, 12, 6.2);

      // Ripple the Royal Guard dome shader!
      if (target.royalDomeMat && target.shieldKind === 'royal') {
        const dx = impactX - target.x;
        const dy = impactY - (target.y + 1.05);
        const dz = impactZ - target.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const slot = target.royalDomeRippleIdx % 4;
        target.royalDomeRippleIdx++;
        target.royalDomeMat.uniforms.uRipples.value[slot].set(dx / len, dy / len, dz / len, 0.0);
      }

      if (absorbed > 0 && remaining <= 0) {
        this._spawnDamageNumber(target.x, target.y + 2.1, target.z, `-${Math.round(absorbed)} SHIELD`, '#ffe066');
      }
      // Broken by damage → dramatic golden glass shatter
      if (absorbed > 0 && target.shieldHp <= 0) {
        if (target.shieldKind === 'royal') this._shatterRoyalDome(target, true);
        else if (target.shieldKind === 'bastion') this._breakBastionArmor(target, true);
        target.shieldKind = null;
      }
    }

    if (remaining > 0 && target.tempHp > 0) {
      const tempAbsorbed = Math.min(target.tempHp, remaining);
      target.tempHp -= tempAbsorbed;
      remaining -= tempAbsorbed;
      if (tempAbsorbed > 0 && remaining <= 0) {
        target.hitFlashTimer = 0.14;
        sfx.playHit();
        this.vfx.spawnSparks(impactX, impactY, impactZ, 0x55ff99, 10, 5.8);
        this._spawnDamageNumber(target.x, target.y + 2.1, target.z, `-${Math.round(tempAbsorbed)} TEMP`, '#55ff99');
      }
    }

    if (remaining > 0) {
      target.hp = Math.max(0, target.hp - remaining);
      target.hitFlashTimer = 0.16;
      sfx.playHit();
      this.vfx.spawnSparks(impactX, impactY, impactZ, 0xff4662, 12, 6.5);
      if (target.hp > 0) {
        // Non-fatal hit: chip wooden splinters off the piece, kicked out from the impact side
        this._chipNormal.x = impactX - target.x;
        this._chipNormal.y = 0.25;
        this._chipNormal.z = impactZ - target.z;
        this.vfx.spawnWoodChips(impactX, impactY, impactZ, target.color, this._chipNormal);
        sfx.playWoodChip();
      } else {
        // Killing blow: remember the shot direction so the wooden shatter blasts out the exit side
        const srcX = attacker ? attacker.x : impactX;
        const srcY = attacker ? attacker.y + (attacker.eyeHeight || 1.2) : impactY;
        const srcZ = attacker ? attacker.z : impactZ;
        this._killDir.x = target.x - srcX;
        this._killDir.y = target.y + target.height * 0.5 - srcY;
        this._killDir.z = target.z - srcZ;
        this._killDirValid = Math.hypot(this._killDir.x, this._killDir.z) > 1e-4;
      }
      this._spawnDamageNumber(
        target.x,
        target.y + 2.1,
        target.z,
        `-${Math.round(remaining)}`,
        remaining >= 30 ? '#ff4662' : '#ffe066'
      );

      const splitIdx = this._getSplitIndexForFighter(target);
      if (this._isHumanControlled(target)) {
        this.gameScene.addShake(remaining >= 28 ? 0.36 : 0.16, splitIdx);
        this.gameScene.pulsePostFX({ chromatic: remaining >= 28 ? 0.015 : 0.006 }, splitIdx);
      }
    }

    if (target.hp > 0) {
      this.banter.onDamage(target, attacker, amount);
    } else {
      const winner = target === this.attacker ? this.defender : this.attacker;
      this._triggerDuelEnd(winner.role, 'ko');
    }
    return true;
  }

  _explodeAt(x, y, z, radius, maxDamage, owner, colorHex = 0xff6b35, isGrenade = false) {
    sfx.playExplosion();
    const groundY = getSupportHeightAt(x, z, y + 0.4, 0.2, 0.5);
    if (isGrenade) this.vfx.spawnGrenadeBlast(x, y, z, radius, groundY);
    else this.vfx.spawnExplosion(x, y, z, radius, colorHex, groundY);

    // Per-viewer feel: each split viewport gets its own distance-scaled trauma / bloom / chromatic;
    // a visual-only hit-stop when the blast is right on top of a human viewer.
    this._addTraumaAt(x, y, z, 0.82, 2.0, 15, 0.3);
    this._pulseFXAt(x, z, 13, EXPLOSION_PULSE, 0.3);
    if (this._nearestHumanDistance(x, z) < 3.2) this._triggerVisualHitStop(0.042, 0.2);

    for (const f of this.fighters) {
      if (f === owner) continue;
      const d = Math.hypot(f.x - x, (f.y + f.height * 0.4 - y) * 0.65, f.z - z);
      if (d <= radius + f.radius) {
        const falloff = clamp(1 - (d / (radius + f.radius)) * 0.55, 0.45, 1.0);
        this._applyDamage(f, Math.round(maxDamage * falloff), f.x, f.y + 0.9, f.z, owner);
      }
    }

    // Splash damages every static board piece caught in the blast (falloff like fighters);
    // pieces that drop to 0 HP crumble, blown outward from the blast center
    const shooterType = owner ? owner.type : null;
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      if (!o) continue;
      const cylH = o.height ?? 1.65;
      const dx = o.x - x;
      const dz = o.z - z;
      const horiz = Math.hypot(dx, dz);
      const vert = y < 0 ? -y : y > cylH ? y - cylH : 0;
      const gap = Math.hypot(Math.max(0, horiz - o.radius), vert);
      if (gap <= radius * 0.85) {
        const falloff = clamp(1 - (gap / radius) * 0.55, 0.45, 1.0);
        const inv = horiz > 1e-4 ? 1 / horiz : 0;
        this._impactDir.x = dx * inv;
        this._impactDir.y = 0.35;
        this._impactDir.z = dz * inv;
        this._damageBoardObstacle(
          o,
          getObstacleHitDamage(shooterType, maxDamage * falloff),
          inv > 0 ? this._impactDir : null,
          null
        );
      }
    }
    this._damageTotemsInRadius(x, y, z, radius, maxDamage, owner);
  }

  /**
   * Deal `amount` damage to a static cover chess piece. While it holds: wood chips + scorch
   * + shudder (and extra splinters / a lean once critical). At 0 HP it crumbles and is removed
   * from cover for the rest of the duel. `impactDir` = travel direction of the hit (may be null);
   * `hit` = optional surface point `{x,y,z,nx,ny,nz}`. Returns true if the piece broke.
   */
  _damageBoardObstacle(obstacle, amount, impactDir = null, hit = null) {
    if (!obstacle || obstacle.broken) return false;
    const dX = impactDir ? impactDir.x || 0 : 0;
    const dZ = impactDir ? impactDir.z || 0 : 0;
    const res = damageBoardObstacle(this.obstacles, this.brokenObstacles, obstacle, amount, dX, dZ);
    if (!res) return false;
    if (res.broken) {
      this._crumbleBrokenObstacle(obstacle, impactDir);
      return true;
    }

    // Damaged but standing: splinters fly off the struck face
    const ud = (obstacle.mesh && obstacle.mesh.userData) || {};
    const color = obstacle.color || ud.pieceColor || 'w';
    const cylH = obstacle.height ?? 1.65;
    let hx;
    let hy;
    let hz;
    const n = this._obsNormal;
    if (hit) {
      hx = hit.x; hy = hit.y; hz = hit.z;
      n.x = hit.nx ?? hit.x - obstacle.x;
      n.y = (hit.ny ?? 0) + 0.25;
      n.z = hit.nz ?? hit.z - obstacle.z;
    } else {
      // Splash: chip the side facing the blast
      const len = Math.hypot(dX, dZ) || 1;
      n.x = -dX / len;
      n.y = 0.3;
      n.z = -dZ / len;
      hx = obstacle.x + n.x * obstacle.radius;
      hy = cylH * 0.45;
      hz = obstacle.z + n.z * obstacle.radius;
    }
    if (this.vfx) {
      this.vfx.spawnWoodChips(hx, hy, hz, color, n);
      if (res.critical) {
        // Visibly about to give way: a second burst from higher up the cracked body
        this.vfx.spawnWoodChips(hx, Math.min(cylH * 0.85, hy + 0.35), hz, color, n);
      }
      if (hit && hit.nx !== undefined) {
        // Scorch mark flush with the struck face (side or cap of the cover cylinder)
        const dn = this._decalNormal;
        dn.x = hit.nx; dn.y = hit.ny || 0; dn.z = hit.nz;
        this.vfx.spawnDecal(hx + dn.x * 0.03, hy + dn.y * 0.03, hz + dn.z * 0.03, 'scorch', 0.2, 2.2, { normal: dn });
      }
    }
    // Shotgun pellets / minigun bursts shouldn't stack a dozen chip clicks in one frame
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this._lastChipSfxAt > 45 || this._lastChipSfxAt < 0) {
      this._lastChipSfxAt = now;
      sfx.playWoodChip();
    }
    return false;
  }

  /** Crumble VFX/SFX + bot cover bookkeeping for a cover piece that just hit 0 HP. */
  _crumbleBrokenObstacle(obstacle, impactDir = null) {
    const ud = (obstacle.mesh && obstacle.mesh.userData) || {};
    const color = obstacle.color || ud.pieceColor || 'w';
    const type = obstacle.type || ud.pieceType || 'p';
    const height = obstacle.height || getPieceHeight(type);

    // Bot must not keep "hiding" behind a piece that no longer exists
    if (this.botAI && this.botAI.coverAnchor &&
        (this.botAI.coverAnchor === obstacle || this.botAI.coverAnchor.sq === obstacle.sq)) {
      this.botAI.coverAnchor = null;
    }

    if (this.vfx) {
      this.vfx.spawnPieceCrumble(obstacle.x, 0, obstacle.z, color, type, height, impactDir);
    }
    // One crumble sound per burst (a rocket splash breaking 4 pieces shouldn't stack 4 cracks)
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this._lastCrumbleSfxAt > 70 || this._lastCrumbleSfxAt < 0) {
      this._lastCrumbleSfxAt = now;
      sfx.playWoodCrumble();
    }
    return true;
  }

  _triggerDuelEnd(winnerRole, reason) {
    if (this.phase === 'finished') return;
    this.phase = 'finished';
    this.paused = false;
    this.fpsCtrl.exitLock();
    sfx.playKill();

    const loser = winnerRole === 'attacker' ? this.defender : this.attacker;
    this.banter.onDuelEnd(winnerRole === 'attacker' ? this.attacker : this.defender, reason);
    if (reason === 'ko') {
      loser.root.visible = false;
      loser.royalDome.visible = false;
      loser.royalRings.group.visible = false;
      this.vfx.spawnFighterShatter(
        loser.x,
        loser.y,
        loser.z,
        loser.color,
        loser.type,
        loser.height,
        this._killDirValid ? this._killDir : null
      );
      sfx.playWoodCrumble();
      this.gameScene.pulsePostFX({ bloom: 0.72, chromatic: 0.02 });
      this._slowMoTimer = 0.62; // Dramatic ~0.6s slow-mo shatter moment
    }

    this._pendingResult = {
      winner: winnerRole,
      reason,
      attackerHp: Math.max(0, Math.ceil(this.attacker.hp)),
      defenderHp: Math.max(0, Math.ceil(this.defender.hp)),
      attackerHpPct: this.attacker.hp / this.attacker.maxHp,
      defenderHpPct: this.defender.hp / this.defender.maxHp
    };
    this._endDelayTimer = 1.45;
  }

  _readHumanInput(f, opponent, dt) {
    if (this.mode === 'cpu') {
      if (f.color !== this.humanColor) return null;

      // Sniper scope zoom ONLY for Bishop (hold RMB on desktop, or toggle button on mobile touch)
      const isBishop = f.type === 'b';
      if (f.reloadTimer > 0 && this.fpsCtrl.touchScoped) {
        this.fpsCtrl.touchScoped = false;
      }
      f.scoped = isBishop && (this.fpsCtrl.rightMouseDown || this.fpsCtrl.touchScoped) && f.reloadTimer <= 0;
      const zoomScale = f.scoped ? 0.38 : 1.0;

      this.fpsCtrl.applyMouseLook(f, zoomScale);
      const kb = readCpuPlayerKeys(this.fpsCtrl.keys, f.yaw);

      let moveX = kb.moveX;
      let moveZ = kb.moveZ;
      let sprint = kb.sprint;
      if (Math.hypot(this.fpsCtrl.touchForward, this.fpsCtrl.touchStrafe) > 0.01) {
        const touchMove = computeFpsMoveVector(this.fpsCtrl.touchForward, this.fpsCtrl.touchStrafe, f.yaw);
        moveX = touchMove.x;
        moveZ = touchMove.z;
        sprint = this.fpsCtrl.touchSprint;
      }

      if (kb.reload || this.fpsCtrl.consumeTouchReload()) this._startReload(f);

      const rightClickAbility = !isBishop && this.fpsCtrl.consumeRightClickJustPressed();
      if (isBishop) this.fpsCtrl.consumeRightClickJustPressed();
      const touchAbility = this.fpsCtrl.consumeTouchAbility();

      return {
        moveX,
        moveZ,
        sprint,
        fire: this.fpsCtrl.leftMouseDown || this.fpsCtrl.touchFire,
        ability: kb.ability || rightClickAbility || touchAbility,
        ability2: kb.ability2 || this.fpsCtrl.consumeTouchAbility2(),
        ult: kb.ult || this.fpsCtrl.consumeTouchUlt()
      };
    }

    // Local 2 Players split-screen
    const isP1 = f.color === 'w';
    if (isP1) {
      const isBishop = f.type === 'b';
      f.scoped = isBishop && this.fpsCtrl.rightMouseDown && f.reloadTimer <= 0;
      this.fpsCtrl.applyMouseLook(f, f.scoped ? 0.38 : 1.0);
      const kb = readP1SplitKeys(this.fpsCtrl.keys, f.yaw);
      if (kb.reload) this._startReload(f);
      this.fpsCtrl.consumeRightClickJustPressed();
      return {
        moveX: kb.moveX,
        moveZ: kb.moveZ,
        sprint: kb.sprint,
        fire: this.fpsCtrl.leftMouseDown,
        ability: kb.ability,
        ability2: kb.ability2,
        ult: kb.ult
      };
    }

    // P2 (right half): IJKL move, Arrows turn/pitch, Enter shoot, Right Shift ability, Backspace reload
    const p2 = readP2KeyboardInput(this.fpsCtrl.keys, f.yaw);
    f.yaw = normalizeAngle(f.yaw + p2.turnInput * P2_YAW_SPEED * dt);
    f.pitch = clampPitch(f.pitch + p2.pitchInput * P2_PITCH_SPEED * dt);
    f.scoped = false;

    // Generous soft aim assist when enemy is visible within cone
    const assist = computeP2AimAssist(f, opponent, this.obstacles, dt);
    f.aimAssistLocked = assist.locked;
    if (assist.locked) {
      f.yaw = normalizeAngle(f.yaw + assist.yawDelta);
      f.pitch = clampPitch(f.pitch + assist.pitchDelta);
    }

    if (p2.reload) this._startReload(f);

    return {
      moveX: p2.moveX,
      moveZ: p2.moveZ,
      sprint: false,
      fire: p2.fire,
      ability: p2.ability,
      ability2: p2.ability2,
      ult: p2.ult
    };
  }

  _updateFighter(f, opponent, dt) {
    if (f.hp <= 0) return;

    // Timers
    if (f.fireCooldown > 0) f.fireCooldown -= dt;
    if (f.abilityCooldown > 0) f.abilityCooldown = Math.max(0, f.abilityCooldown - dt);
    if (f.invulnTimer > 0) f.invulnTimer = Math.max(0, f.invulnTimer - dt);
    if (f.spawnProtectTimer > 0) f.spawnProtectTimer = Math.max(0, f.spawnProtectTimer - dt);
    if (f.hitFlashTimer > 0) f.hitFlashTimer = Math.max(0, f.hitFlashTimer - dt);
    if (f.hitMarkerTimer > 0) f.hitMarkerTimer = Math.max(0, f.hitMarkerTimer - dt);
    if (f.damageIndicatorTimer > 0) f.damageIndicatorTimer = Math.max(0, f.damageIndicatorTimer - dt);
    if (f.blinkLerpTimer > 0) f.blinkLerpTimer = Math.max(0, f.blinkLerpTimer - dt);
    if (f.materializeTimer > 0) f.materializeTimer = Math.max(0, f.materializeTimer - dt);
    if (f.landingSlam > 0) f.landingSlam = Math.max(0, f.landingSlam - dt * 1.9);
    if (f.fovKick !== 0) {
      // Visual-only FOV punch: smooth exponential recovery (positive = punch out, negative = pull in)
      f.fovKick *= Math.exp(-dt * 6.5);
      if (Math.abs(f.fovKick) < 0.05) f.fovKick = 0;
    }
    f.spreadBloom = Math.max(0, f.spreadBloom - dt * 2.4);
    this._tickKitTimers(f, dt);

    if (f.muzzleFlashTimer > 0) {
      f.muzzleFlashTimer -= dt;
      if (f.muzzleFlashTimer <= 0) f.muzzleFlash.visible = false;
    }

    if (f.shieldTimer > 0) {
      f.shieldTimer -= dt;
      if (f.shieldTimer <= 0) {
        // Natural expiry → milder shatter (only if the dome was still standing)
        if (f.shieldHp > 0 && f.shieldKind === 'royal') {
          f.shieldHp = 0;
          this._shatterRoyalDome(f, false);
        } else if (f.shieldHp > 0 && f.shieldKind === 'bastion') {
          f.shieldHp = 0;
          this._breakBastionArmor(f, false);
        }
        f.shieldHp = 0;
        f.shieldKind = null;
      }
    }

    // Royal Guard lock-in moment (rings land on the dome)
    if (f.royalLockTimer > 0) {
      f.royalLockTimer -= dt;
      if (f.royalLockTimer <= 0) {
        f.royalLockTimer = 0;
        if (f.shieldHp > 0) {
          f.royalLock = 1;
          this.vfx.spawnRoyalLock(f.x, f.y, f.z, f.royalDome.userData.baseRadius, f.color);
          this._pulseFighterFX(f, ROYAL_LOCK_PULSE);
        }
      }
    }

    if (f.tempHpTimer > 0) {
      f.tempHpTimer -= dt;
      if (f.tempHpTimer <= 0) {
        f.tempHpTimer = 0;
        f.tempHp = 0;
      }
    }

    // Update invulnerability shimmer bubble
    f.shieldBubble.visible = f.invulnTimer > 0;
    if (f.shieldBubble.visible) {
      const pulse = 0.5 + 0.5 * Math.sin(this.vfx.time * 25);
      const s = 0.97 + pulse * 0.06;
      f.shieldBubble.rotation.y += dt * 4.5;
      const bx = f.shieldBubble.userData.baseRadius || 1;
      f.shieldBubble.scale.set(s * bx, s * (f.shieldBubble.userData.baseScaleY || bx), s * bx);
      const u = f.shieldBubbleMat.uniforms;
      u.uTime.value = this.vfx.time;
      // Pop in, hold strong, quick fade over the final 80ms so the window edge is readable
      u.uOpacity.value = Math.min(1, f.invulnTimer / 0.08) * (0.75 + pulse * 0.35);
    }

    // Update King Royal Guard shader dome + counter-rotating feet rune rings
    const royalActive = f.shieldHp > 0 && f.shieldKind === 'royal';
    f.royalDome.visible = royalActive;
    f.royalRings.group.visible = royalActive;
    if (royalActive) {
      f.royalDome.position.set(f.x, f.y + f.height * 0.5, f.z);
      f.royalDome.rotation.y += dt * 0.55;
      f.royalDomeMat.uniforms.uTime.value = this.vfx.time;
      const fade = f.shieldTimer < 0.7 ? f.shieldTimer / 0.7 : 1.0;
      // Dome forms as the rings descend, then holds; cracks spread with absorbed damage
      const form = f.royalLockTimer > 0 ? 0.35 + 0.65 * (1 - f.royalLockTimer / ROYAL_LOCK_DELAY) : 1.0;
      f.royalLock = Math.max(0, f.royalLock - dt * 3.8);
      const du = f.royalDomeMat.uniforms;
      du.uIntensity.value = fade * form;
      du.uLock.value = f.royalLock;
      du.uDamage.value = clamp(1 - f.shieldHp / 75, 0, 1);
      for (let i = 0; i < 4; i++) {
        const rp = f.royalDomeMat.uniforms.uRipples.value[i];
        if (rp.w < 2.0) rp.w += dt;
      }

      f.royalRings.group.position.set(f.x, f.y, f.z);
      f.royalRings.r1.rotation.z += dt * 1.8;
      f.royalRings.r2.rotation.z -= dt * 2.4;
      f.royalRings.mat1.opacity = 0.9 * fade;
      f.royalRings.mat2.opacity = 0.85 * fade;
    }

    if (f.reloadTimer > 0) {
      f.reloadTimer -= dt;
      if (f.reloadTimer <= 0) {
        f.reloadTimer = 0;
        f.ammo = f.config.ammo;
      }
    }

    // Gather input (human FPS or bot AI)
    let isBot = false;
    let input = this._readHumanInput(f, opponent, dt);
    if (!input) {
      isBot = true;
      // Supply only chess-piece obstacles if bot is near board height, PLUS living-room props at bot's elevation!
      const boardObs = f.y > -2.5 ? this.obstacles : [];
      const roomObs = getRoomCoverObstaclesAtElevation(f.y);
      const activeObstacles = roomObs.length > 0 ? boardObs.concat(roomObs) : boardObs;
      input = this.botAI.computeInput(f, opponent, activeObstacles, this.projectiles, dt, this.shieldWalls);
      // Smooth bot yaw so strafing players aren't tracked instantaneously
      const yawDiff = normalizeAngle(input.aimAngle - f.yaw);
      f.yaw = normalizeAngle(f.yaw + yawDiff * Math.min(1, dt * 7.5));
    }

    if (input.ability) {
      this._tryUseAbility(f, input.moveX, input.moveZ);
    }
    if (input.ability2) this._tryUseAbility2(f, input, opponent);
    if (input.ult) this._tryUseUlt(f, input, opponent);

    // Knight Leap charge-up crouch -> launch -> parabolic arc
    if (f.leapChargeTimer > 0) {
      f.leapChargeTimer = Math.max(0, f.leapChargeTimer - dt);
      f.vx = 0;
      f.vz = 0;
      if (f.leapChargeTimer === 0) {
        this._launchKnightLeap(f);
      }
    } else if (f.leapTimer > 0) {
      f.leapTimer = Math.max(0, f.leapTimer - dt);
      const t = 1 - f.leapTimer / f.leapDuration;
      const arcSin = Math.sin(t * Math.PI);
      const boundX = ROOM_HALF_X - f.radius - 1.2;
      const boundZ = ROOM_HALF_Z - f.radius - 1.2;
      f.x = clamp(
        THREE.MathUtils.lerp(f.leapStartX, f.leapEndX, t) + (f.leapArcSideX || 0) * arcSin,
        -boundX,
        boundX
      );
      f.z = clamp(
        THREE.MathUtils.lerp(f.leapStartZ, f.leapEndZ, t) + (f.leapArcSideZ || 0) * arcSin,
        -boundZ,
        boundZ
      );
      f.y = THREE.MathUtils.lerp(f.leapStartY, f.leapEndY, t) + arcSin * 4.15;
      f.vx = 0;
      f.vy = 0;
      f.vz = 0;

      // Smooth glowing ribbon along the soaring L-arc
      this.vfx.pushRibbonPoint(f.leapRibbon, f.x, f.y + 0.55, f.z);
      f.leapLastX = f.x;
      f.leapLastY = f.y + 0.55;
      f.leapLastZ = f.z;

      if (f.leapTimer === 0) {
        f.y = getSupportHeightAt(f.x, f.z, f.leapEndY + 0.6, f.radius);
        f.vy = 0;
        f.grounded = true;
        f.landingSlam = 0.36;
        const slamRadius = 2.6;
        const slamMaxDamage = 22;
        this.vfx.pushRibbonPoint(f.leapRibbon, f.x, f.y + 0.55, f.z);
        this.vfx.endRibbon(f.leapRibbon);
        f.leapRibbon = -1;
        this.vfx.spawnLeapSlam(f.x, f.y, f.z, slamRadius, f.color);
        sfx.playLeapLand();
        // Impact beat: distance-scaled trauma for BOTH viewers, visual hit-stop, caster slam dip + pulse
        this._addTraumaAt(f.x, f.y, f.z, 0.78, 2.2, 17, 0.1);
        this._triggerVisualHitStop(0.045, 0.18);
        const slamVm = this._getViewmodelForFighter(f);
        if (slamVm) slamVm.triggerAbilityAnim('slam', 0.32);
        f.fovKick = -4.0;

        // Deal balanced AoE slam damage to opponent caught close to the landing shockwave
        if (opponent && opponent.hp > 0) {
          const slamDist = Math.hypot(opponent.x - f.x, (opponent.y - f.y) * 0.85, opponent.z - f.z);
          const hitRange = slamRadius + opponent.radius;
          if (slamDist <= hitRange) {
            const falloff = clamp(1 - (slamDist / hitRange) * 0.55, 0.45, 1.0);
            const slamDmg = Math.round(slamMaxDamage * falloff);
            this._applyDamage(opponent, slamDmg, opponent.x, opponent.y + 0.7, opponent.z, f);
            this.vfx.spawnSparks(opponent.x, opponent.y + 0.85, opponent.z, 0xffa64d, 14, 6.8);
            this._triggerVisualHitStop(0.068, 0.12);
          }
        }

        this._pulseFighterFX(f, { chromatic: 0.016, bloom: 0.45 });
      }
    } else {
      let vx = 0;
      let vz = 0;
      f.sprinting = false;

      if (f.dashTimer > 0) {
        f.dashTimer = Math.max(0, f.dashTimer - dt);
        vx = f.dashDirX * 19.0;
        vz = f.dashDirZ * 19.0;

        // Stretched smear ghosts + skid marks (every other tick) + dust wake along the dash
        f.dashGhostTimer -= dt;
        if (f.dashGhostTimer <= 0) {
          f.dashGhostTimer = 0.055;
          f.dashSkidToggle = (f.dashSkidToggle || 0) ^ 1;
          this.vfx.spawnDashWake(f.type, f.color, f.x, f.y, f.z, f.yaw, f.dashDirX, f.dashDirZ, f.grounded && f.dashSkidToggle === 1);
          // Keep the wind-tunnel lines alive for the whole dash (caster's viewport only)
          this._pulseFighterFX(f, { speedLines: 0.9, speedLinesColor: getTeamColors(f.color).accent });
        }
        if (f.dashTimer === 0) {
          this.vfx.spawnDashSettle(f.x, f.y, f.z, f.dashDirX, f.dashDirZ);
        }
      } else if (this._kitDriveMovement(f, opponent, dt)) {
        // Kit-driven motion (Iron Joust brace/rush, Omni-Step vault, wind-up roots)
        vx = f.kitVX;
        vz = f.kitVZ;
      } else {
        const len = Math.hypot(input.moveX, input.moveZ);
        if (len > 0.01) {
          f.sprinting = Boolean(input.sprint) && !f.scoped && f.railCharge <= 0;
          const moveSpeed = f.config.speed * (f.sprinting ? SPRINT_MULTIPLIER : f.scoped ? 0.65 : 1.0) *
            this._kitSpeedMult(f, input);
          vx = (input.moveX / len) * moveSpeed;
          vz = (input.moveZ / len) * moveSpeed;
        }
      }

      // Launch-pad boost carries smoothly through the whole flight (input still steers on top of it)
      if (!f.grounded) {
        vx += f.launchVX || 0;
        vz += f.launchVZ || 0;
      }
      // Knockback impulse (decays in _tickKitTimers)
      vx += f.kbX;
      vz += f.kbZ;

      f.vx = vx;
      f.vz = vz;
      f.x += vx * dt;
      f.z += vz * dt;

      // Collide with static chess piece cover (only while at chessboard elevation!)
      if (f.y > -1.25 && f.y < 2.4) {
        for (let i = 0; i < this.obstacles.length; i++) {
          const o = this.obstacles[i];
          const cylH = o.height ?? 1.65;
          if (f.y >= cylH - 0.1) continue;
          const dx = f.x - o.x;
          const dz = f.z - o.z;
          const minDist = f.radius + o.radius;
          const dSq = dx * dx + dz * dz;
          if (dSq < minDist * minDist) {
            const d = Math.sqrt(dSq) || 0.001;
            f.x = o.x + (dx / d) * minDist;
            f.z = o.z + (dz / d) * minDist;
          }
        }
      }

      // Collide with solid living-room furniture, props (coffee mug, books, table legs, sofa, etc.), and room walls!
      const roomSafe = resolveRoomHorizontalCollisions(f.x, f.y, f.z, f.radius, f.height);
      f.x = roomSafe.x;
      f.z = roomSafe.z;

      // Collide with enemy fighter (only when vertically overlapping)
      if (opponent.hp > 0 && opponent.leapTimer <= 0 && Math.abs(f.y - opponent.y) < Math.max(f.height, opponent.height)) {
        const dx = f.x - opponent.x;
        const dz = f.z - opponent.z;
        const minDist = f.radius + opponent.radius;
        const dSq = dx * dx + dz * dz;
        if (dSq < minDist * minDist) {
          const d = Math.sqrt(dSq) || 0.001;
          const push = (minDist - d) * 0.5;
          f.x += (dx / d) * push;
          f.z += (dz / d) * push;
        }
      }

      // Glowing blue launch pads: fling grounded fighters high into the air toward the coffee table
      if (f.launchCooldown > 0) f.launchCooldown = Math.max(0, f.launchCooldown - dt);
      if (f.grounded && f.launchCooldown <= 0) {
        const pad = getLaunchPadAt(f.x, f.y, f.z, f.radius);
        if (pad) this._launchFighterFromPad(f, pad);
      }

      // 3D Elevation: smooth step-up (board <-> coffee table <-> books) & gravity drop to the living room floor!
      const supportY = getSupportHeightAt(f.x, f.z, f.y, f.radius);
      if (f.grounded && supportY >= f.y - 0.72 && f.vy <= 0) {
        // Walking smoothly across board, table, books, or sofa
        f.y = supportY;
        f.vy = 0;
      } else {
        // Airborne / dropping off coffee table or sofa onto the giant living room rug
        f.grounded = false;
        f.vy -= FIGHTER_GRAVITY * dt;
        f.y += f.vy * dt;
        if (f.y <= supportY) {
          const impactSpeed = -f.vy;
          f.y = supportY;
          f.vy = 0;
          f.grounded = true;
          f.launchVX = 0;
          f.launchVZ = 0;
          if (impactSpeed > 8.5) {
            f.landingSlam = Math.min(0.32, impactSpeed * 0.014);
            this.vfx.spawnSmokePuffs(f.x, f.y + 0.14, f.z, 5, {
              colorHex: 0xd9cbb0,
              speed: 2.2,
              upSpeed: 0.9,
              startScale: 0.25,
              endScale: 0.95,
              life: 0.45
            });
            if (this._isHumanControlled(f)) {
              this.gameScene.addShake(Math.min(0.32, impactSpeed * 0.015), this._getSplitIndexForFighter(f));
            }
          }
        }
      }
    }

    // Weapon firing mechanics
    const cfg = f.config;
    if (this._kitBlocksFire(f)) {
      // Anticipation windows (joust brace, ult charges) hold fire
      if (f.charging) {
        f.charging = false;
        f.chargeProgress = 0;
        if (f.weapon.chargeCore) f.weapon.chargeCore.material.emissiveIntensity = 1.5;
      }
    } else if (cfg.spinUp > 0) {
      if (input.fire && f.reloadTimer <= 0) {
        f.spinUpProgress = Math.min(1, f.spinUpProgress + dt / cfg.spinUp);
        if (f.weapon.barrelSpinGroup) {
          f.weapon.barrelSpinGroup.rotation.z += dt * (8 + f.spinUpProgress * 28);
        }
        if (f.spinUpProgress >= 1 && f.fireCooldown <= 0) {
          this._fireWeapon(f, opponent, isBot);
        }
      } else {
        f.spinUpProgress = Math.max(0, f.spinUpProgress - dt * 1.8);
        if (f.weapon.barrelSpinGroup && f.spinUpProgress > 0) {
          f.weapon.barrelSpinGroup.rotation.z += dt * f.spinUpProgress * 18;
        }
      }
    } else if (cfg.chargeTime > 0) {
      if (input.fire && f.reloadTimer <= 0 && f.fireCooldown <= 0) {
        if (!f.charging) {
          f.charging = true;
          sfx.playPlasmaCharge();
        }
        f.chargeProgress = Math.min(1, f.chargeProgress + dt / cfg.chargeTime);
        if (f.weapon.chargeCore) {
          f.weapon.chargeCore.material.emissiveIntensity = 1.4 + f.chargeProgress * 4.5;
        }
        if (f.chargeProgress >= 1) {
          f.charging = false;
          f.chargeProgress = 0;
          if (f.weapon.chargeCore) f.weapon.chargeCore.material.emissiveIntensity = 1.5;
          this._fireWeapon(f, opponent, isBot);
        }
      } else if (!input.fire && f.charging) {
        f.charging = false;
        f.chargeProgress = 0;
        sfx.stopPlasmaCharge();
        if (f.weapon.chargeCore) f.weapon.chargeCore.material.emissiveIntensity = 1.5;
      }
    } else {
      if (input.fire && f.fireCooldown <= 0 && f.reloadTimer <= 0) {
        this._fireWeapon(f, opponent, isBot);
      }
    }

    this._updateKitFighter(f, opponent, dt, isBot);

    // Sync 3rd-person fighter transform
    // Visual squash & stretch: Knight charge crouch (squash + widen), mid-air stretch, landing squash
    let crouchScaleY = f.leapChargeTimer > 0 ? 0.78 : 1.0;
    let widen = f.leapChargeTimer > 0 ? 1.1 : 1.0;
    if (f.joustBrace > 0 || f.decreeCharge > 0 || f.stampedeWindup > 0) {
      crouchScaleY = 0.86;
      widen = 1.07;
    }
    if (f.leapTimer > 0) {
      const lt = 1 - f.leapTimer / f.leapDuration;
      const stretch = Math.sin(lt * Math.PI) * 0.08;
      crouchScaleY = 1 + stretch;
      widen = 1 - stretch * 0.5;
    } else if (f.landingSlam > 0.2) {
      const k = (f.landingSlam - 0.2) / 0.16;
      crouchScaleY = 1 - 0.16 * k;
      widen = 1 + 0.1 * k;
    }
    const hitScale = f.hitFlashTimer > 0 ? 1.08 : 1.0;
    const materializing = f.materializeTimer > 0;
    f.pieceMesh.visible = !materializing;
    f.weapon.group.visible = !materializing;
    f.root.position.set(f.x, f.y, f.z);
    f.root.rotation.y = f.yaw;
    f.pieceMesh.scale.set(widen * hitScale, crouchScaleY * hitScale, widen * hitScale);
  }

  _launchFighterFromPad(f, pad) {
    const v = getLaunchVelocity(pad);
    f.vy = v.vy;
    f.launchVX = v.vx;
    f.launchVZ = v.vz;
    f.grounded = false;
    f.launchCooldown = LAUNCH_PAD_COOLDOWN;
    f.dashTimer = 0;
    this.vfx.spawnLaunchPadBurst(pad.x, pad.y, pad.z, pad.radius);
    sfx.playLaunchPad();
    if (this._isHumanControlled(f)) {
      this.gameScene.addShake(0.22, this._getSplitIndexForFighter(f));
      this.gameScene.pulsePostFX({ chromatic: 0.01 }, this._getSplitIndexForFighter(f));
    }
  }

  _updateFirstPersonCamerasAndViewmodels(dt, visDt = dt) {
    const updateOne = (f, cam, vm, useMouseDeltas) => {
      // Smoothly interpolate position during Bishop Blink transition
      let camX = f.x;
      let camZ = f.z;
      if (f.blinkLerpTimer > 0) {
        const u = 1 - f.blinkLerpTimer / 0.14;
        const ease = 1 - Math.pow(1 - u, 3);
        camX = THREE.MathUtils.lerp(f.blinkFromX, f.x, ease);
        camZ = THREE.MathUtils.lerp(f.blinkFromZ, f.z, ease);
      }

      // Knight leap: easeInBack crouch dip (tiny anticipation rise, then a hard drop), landing slam dip
      let crouchDip = 0;
      if (f.leapChargeTimer > 0) {
        const u = clamp(1 - f.leapChargeTimer / 0.10, 0, 1);
        crouchDip = -0.3 * easeInBack(u);
      }
      const slamDip = f.landingSlam > 0 ? -Math.sin(Math.min(1, f.landingSlam / 0.34) * Math.PI) * 0.3 : 0;
      const camY = f.y + f.eyeHeight + crouchDip + slamDip;

      // Mid-air Knight arc: roll into the L-curve lateral direction + slight pitch lean (camera only)
      let roll = f.camRoll || 0;
      let pitchOff = 0;
      if (f.leapTimer > 0) {
        const t = 1 - f.leapTimer / f.leapDuration;
        const arc = Math.sin(t * Math.PI);
        const rightX = -Math.cos(f.yaw);
        const rightZ = Math.sin(f.yaw);
        const lateral = (f.leapArcSideX || 0) * rightX + (f.leapArcSideZ || 0) * rightZ;
        roll += -Math.sign(lateral) * 0.075 * arc;
        pitchOff = 0.045 * arc - 0.09 * THREE.MathUtils.smoothstep(t, 0.62, 1.0);
      }
      if (f.camRoll) {
        f.camRoll *= Math.exp(-7.5 * visDt);
        if (Math.abs(f.camRoll) < 0.0005) f.camRoll = 0;
      }

      // Locked 103° horizontal FOV (Valorant standard). Ability FOV punches (f.fovKick, vertical
      // degrees, visual-only) ride on top with smooth exponential recovery; Bishop scope overrides.
      const lockedVfov = horizontalToVerticalFov(FPS_LOCKED_HFOV, cam.aspect);
      const scopedIn = f.scoped && f.type === 'b';
      const targetFov = scopedIn ? SNIPER_SCOPE_FOV : clamp(lockedVfov + (f.fovKick || 0), 30, 125);
      if (scopedIn) {
        roll *= 0.2;
        pitchOff = 0;
      }
      f.currentFov += (targetFov - f.currentFov) * Math.min(1, visDt * (scopedIn || f.type === 'b' && f.currentFov < lockedVfov - 1 ? 16 : 30));

      this.cameraController.applyFirstPersonToCamera(cam, camX, camY, camZ, f.yaw, clampPitch(f.pitch + pitchOff), f.currentFov, roll);

      if (vm) {
        const speed = Math.hypot(f.vx, f.vz);
        const reloadProgress = f.reloadTimer > 0 ? 1 - f.reloadTimer / f.config.reloadTime : 0;
        // Ability overcharge glow on the 1P gun (strongest active effect wins)
        let powerGlow = 0;
        let powerGlowColor = 0x4ef6ff;
        let powerTremor = 0;
        if (f.overdriveTimer > 0 || f.overdriveCharge > 0) {
          powerGlow = 0.95; powerGlowColor = 0xffb840; powerTremor = 0.004;
        } else if (f.novaCharge > 0) {
          powerGlow = clamp(1 - f.novaCharge / KIT.NOVA_CHARGE, 0, 1); powerGlowColor = 0xffcf4d;
        } else if (f.railCharge > 0) {
          powerGlow = clamp(1 - f.railCharge / KIT.RAIL_CHARGE, 0, 1); powerGlowColor = 0x7df9ff;
        } else if (f.joustBrace > 0 || f.joustTimer > 0 || f.stampedeWindup > 0) {
          powerGlow = 0.75; powerGlowColor = 0xff9a3c;
        } else if (f.surgeTimer > 0) {
          powerGlow = 0.72; powerGlowColor = 0xffd060;
        }
        vm.update(visDt, {
          speed,
          maxSpeed: f.config.speed,
          sprinting: f.sprinting,
          airborne: f.leapTimer > 0,
          mouseDeltaX: useMouseDeltas ? this.fpsCtrl.lastMouseDeltaX : 0,
          mouseDeltaY: useMouseDeltas ? this.fpsCtrl.lastMouseDeltaY : 0,
          reloadProgress,
          spinUpProgress: f.spinUpProgress,
          chargeProgress: f.chargeProgress,
          scoped: f.scoped,
          powerGlow,
          powerGlowColor,
          powerTremor
        });
      }
    };

    if (this.mode === 'local') {
      const p1 = this._getP1Fighter();
      const p2 = this._getP2Fighter();
      updateOne(p1, this.gameScene.splitCameras[0], this.viewmodels[0], true);
      updateOne(p2, this.gameScene.splitCameras[1], this.viewmodels[1], false);
    } else {
      const human = this._getPrimaryHumanFighter();
      updateOne(human, this.gameScene.camera, this.viewmodels[0], true);
    }
  }

  _pointHitsShieldWall(px, py, pz, projRadius, wall) {
    const baseY = wall.baseY ?? 0;
    const activeH = wall.height * wall.riseProgress;
    if (py + projRadius < baseY || py - projRadius > baseY + activeH) return null;
    const dx = px - wall.x;
    const dz = pz - wall.z;
    const cos = Math.cos(-wall.yaw);
    const sin = Math.sin(-wall.yaw);
    const lx = dx * cos + dz * sin;
    const lz = -dx * sin + dz * cos;
    if (Math.abs(lx) <= wall.halfWidth && Math.abs(lz) <= wall.halfDepth + projRadius + 0.08) {
      return { lx, ly: py - (baseY + wall.height * 0.5) };
    }
    return null;
  }

  _updateProjectiles(dt) {
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (!p.active) continue;
      if (p.kind) {
        this._updateKitProjectile(p, dt);
        continue;
      }

      p.life -= dt;
      if (p.life <= 0) {
        if (p.isGrenade) {
          this._explodeAt(p.x, p.y, p.z, p.splashRadius, p.damage, p.owner, 0xff8c42, true);
        }
        p.active = false;
        p.mesh.visible = false;
        p.tracer.visible = false;
        continue;
      }

      if (p.isGrenade) {
        p.vy -= 18.0 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        const surfY = getSupportHeightAt(p.x, p.z, p.y, p.radius, 0.2) + 0.22;
        if (p.y <= surfY) {
          const impact = Math.abs(p.vy);
          p.y = surfY;
          p.vy = impact * 0.45;
          p.vx *= 0.66;
          p.vz *= 0.66;
          p.bounces++;
          if (impact > 2.2 && p.bounces <= 4) {
            this.vfx.spawnGrenadeBounce(p.x, surfY - 0.16, p.z, impact);
            sfx.playGrenadeBounce();
          }
        }
        if (Math.abs(p.x) > ROOM_HALF_X - 1.2) {
          p.x = clamp(p.x, -ROOM_HALF_X + 1.2, ROOM_HALF_X - 1.2);
          p.vx = -p.vx * 0.5;
        }
        if (Math.abs(p.z) > ROOM_HALF_Z - 1.2) {
          p.z = clamp(p.z, -ROOM_HALF_Z + 1.2, ROOM_HALF_Z - 1.2);
          p.vz = -p.vz * 0.5;
        }
        p.mesh.position.set(p.x, p.y, p.z);
        const tumble = Math.max(1.2, Math.hypot(p.vx, p.vy, p.vz) * 0.7);
        p.mesh.rotation.x += dt * tumble * 1.4;
        p.mesh.rotation.y += dt * tumble * 0.9;

        // Smoke trail behind flying grenades
        p.smokeTimer -= dt;
        if (p.smokeTimer <= 0) {
          p.smokeTimer = 0.045;
          this.vfx.spawnSmokePuffs(p.x, p.y, p.z, 1, {
            colorHex: 0x626068,
            speed: 0.4,
            upSpeed: 0.65,
            startScale: 0.16,
            endScale: 0.65,
            life: 0.55
          });
        }

        // Blinking warning pulse faster as detonation nears
        // Accelerating fuse blink (phase-integrated so the rate ramps smoothly): amber → white-red HDR
        const urgency = 1 - p.life / p.maxLife;
        p.fusePhase += dt * (5 + urgency * urgency * 26);
        const blink = p.fusePhase - Math.floor(p.fusePhase) < 0.5;
        if (blink) {
          const hdr = 1.8 + urgency * 1.8;
          p.haloMat.color.setRGB(hdr, (0.62 + urgency * 0.26) * hdr, (0.16 + urgency * 0.62) * hdr);
          p.halo.scale.setScalar(1.15 + urgency * 0.45);
        } else {
          p.haloMat.color.setRGB(0.85, 0.2, 0.1);
          p.halo.scale.setScalar(0.72);
        }
        // Glowing core pulses with the fuse
        p.mat.color.setRGB(1.6, blink ? 0.95 : 0.62, blink ? 0.42 : 0.26);
        continue;
      }

      // Linear 3D projectile stepping (sub-stepped for fast bullets so they never tunnel)
      const steps = p.owner.type === 'b' ? 4 : 2;
      const stepDt = dt / steps;
      let hit = false;

      // Subtle smoke trail on rockets
      if (p.owner.type === 'r') {
        p.smokeTimer -= dt;
        if (p.smokeTimer <= 0) {
          p.smokeTimer = 0.032;
          this.vfx.spawnSmokePuffs(p.x, p.y, p.z, 1, {
            colorHex: 0x77737c,
            speed: 0.4,
            upSpeed: 0.45,
            startScale: 0.22,
            endScale: 0.85,
            life: 0.6
          });
        }
      }

      for (let s = 0; s < steps && !hit; s++) {
        const prevX = p.x;
        const prevY = p.y;
        const prevZ = p.z;
        p.x += p.vx * stepDt;
        p.y += p.vy * stepDt;
        p.z += p.vz * stepDt;

        // Check living-room geometry (board, coffee table, giant mug, books, furniture, floor, walls)
        const segDx = p.x - prevX;
        const segDy = p.y - prevY;
        const segDz = p.z - prevZ;
        const segLen = Math.hypot(segDx, segDy, segDz);
        if (segLen > 1e-5) {
          const rHit = rayIntersectsRoom(
            prevX, prevY, prevZ,
            segDx / segLen, segDy / segLen, segDz / segLen,
            segLen + p.radius * 0.5
          );
          if (rHit) {
            if (p.splashRadius > 0) {
              this._explodeAt(rHit.x, rHit.y + 0.1, rHit.z, p.splashRadius, p.damage, p.owner, p.colorHex);
            } else {
              this.vfx.spawnSparks(rHit.x, rHit.y + 0.06, rHit.z, p.colorHex, 6, 4.5);
            }
            hit = true;
            break;
          }
        }

        // Rook Fortify hex shield walls block enemy projectiles + trigger shader ripple
        for (let w = 0; w < this.shieldWalls.length; w++) {
          const wall = this.shieldWalls[w];
          if (wall.owner === p.owner) continue;
          const wallHit = this._pointHitsShieldWall(p.x, p.y, p.z, p.radius, wall);
          if (wallHit) {
            this._onShieldWallHit(wall, p.x, p.y, p.z, wallHit.lx, wallHit.ly, -p.vx, -p.vz, true, p.damage);
            if (p.splashRadius > 0) {
              this._explodeAt(p.x, p.y, p.z, p.splashRadius * 0.75, p.damage * 0.5, p.owner, p.colorHex);
            }
            hit = true;
            break;
          }
        }
        if (hit) break;

        // Static chess piece cover obstacles (vertical cylinders)
        for (let oIdx = 0; oIdx < this.obstacles.length; oIdx++) {
          const o = this.obstacles[oIdx];
          if (p.hitObstacles.has(o.sq)) continue;
          const cylH = o.height ?? 1.65;
          if (pointHitsCylinder(p.x, p.y, p.z, p.radius, o.x, o.z, o.radius, cylH)) {
            p.hitObstacles.add(o.sq);
            this.vfx.spawnSparks(p.x, p.y, p.z, 0xffe4b5, 8, 5.2);
            // Projectile slams the board piece: damage it (crumbles along travel direction at 0 HP)
            this._impactDir.x = p.vx;
            this._impactDir.y = p.vy;
            this._impactDir.z = p.vz;
            const pdx = p.x - o.x;
            const pdz = p.z - o.z;
            const pLen = Math.hypot(pdx, pdz) || 1;
            const ph = this._projObsHit;
            ph.x = o.x + (pdx / pLen) * o.radius;
            ph.y = clamp(p.y, 0.05, cylH - 0.05);
            ph.z = o.z + (pdz / pLen) * o.radius;
            ph.nx = pdx / pLen;
            ph.ny = 0;
            ph.nz = pdz / pLen;
            const shooterType = p.owner ? p.owner.type : null;
            if (this._damageBoardObstacle(o, getObstacleHitDamage(shooterType, p.damage), this._impactDir, ph)) {
              oIdx--; // spliced out of this.obstacles — keep scanning from the same index
            }
            if (p.pierceLeft > 0) {
              p.pierceLeft--;
            } else {
              if (p.splashRadius > 0) {
                this._explodeAt(p.x, p.y, p.z, p.splashRadius, p.damage, p.owner, p.colorHex);
              }
              hit = true;
              break;
            }
          }
        }
        if (hit) break;

        // Enemy Prism Snare totems soak projectiles
        const totem = this._pointHitTotem(p.owner, p.x, p.y, p.z, p.radius);
        if (totem) {
          if (p.splashRadius > 0) this._explodeAt(p.x, p.y, p.z, p.splashRadius, p.damage, p.owner, p.colorHex);
          else this._damageTotem(totem, p.damage);
          hit = true;
          break;
        }

        // Enemy fighter 3D vertical capsule hit detection
        const enemy = p.owner === this.attacker ? this.defender : this.attacker;
        if (enemy.hp > 0) {
          if (pointHitsCapsule(p.x, p.y, p.z, p.radius, enemy.x, enemy.y, enemy.z, enemy.radius, enemy.height)) {
            if (p.splashRadius > 0) {
              this._explodeAt(p.x, p.y, p.z, p.splashRadius, p.damage, p.owner, p.colorHex);
            } else {
              this._applyDamage(enemy, p.damage, p.x, p.y, p.z, p.owner);
            }
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        p.active = false;
        p.mesh.visible = false;
        p.tracer.visible = false;
      } else {
        p.mesh.position.set(p.x, p.y, p.z);
        if (p.modelKind === 'plasma') {
          p.mesh.rotation.x += dt * 7.5;
          p.mesh.rotation.y += dt * 11.0;
        } else {
          p.mesh.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
        }
        p.tracer.position.set(p.x, p.y, p.z);
        p.tracer.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
      }
    }
  }

  _updateShieldWalls(dt) {
    for (let i = this.shieldWalls.length - 1; i >= 0; i--) {
      const w = this.shieldWalls[i];
      w.timer -= dt;
      w.riseProgress = Math.min(1, w.riseProgress + dt / 0.26);
      w.buildT += dt;
      const baseY = w.baseY ?? 0;

      // Impact shudder: damped jitter along the wall normal (visual only; collision uses w.x / w.z)
      w.shudder *= Math.exp(-dt * 14);
      const jig = Math.sin(this.vfx.time * 90) * w.shudder;
      w.mesh.position.set(w.x + Math.sin(w.yaw) * jig, baseY + w.height * 0.5, w.z + Math.cos(w.yaw) * jig);

      const u = w.material.uniforms;
      u.uTime.value = this.vfx.time;
      u.uRise.value = w.riseProgress;
      u.uBuild.value = w.riseProgress;
      u.uBuildT.value = w.buildT;
      w.crackVis += (w.crackLevel - w.crackVis) * Math.min(1, dt * 10);
      u.uCrack.value = w.crackVis;

      // Advance active impact ripples
      for (let r = 0; r < 4; r++) {
        const rp = u.uRipples.value[r];
        if (rp.w > 0.5) {
          rp.z += dt;
          if (rp.z > 1.2) rp.w = 0;
        }
      }

      // Unstable final ~1.0s: accelerating flicker + warning crackle before shattering
      if (w.timer < 1.0) {
        if (!w.warned) {
          w.warned = true;
          sfx.playWallWarning();
        }
        const rate = 30 + (1.0 - w.timer) * 40;
        const flick = Math.sin(this.vfx.time * rate) > -0.25 ? 1.0 : 0.3;
        u.uFlicker.value = flick * clamp(w.timer / 1.0 + 0.3, 0.25, 1.0);
      } else {
        u.uFlicker.value = 1.0;
      }

      if (w.timer <= 0) {
        // Hex-shard shatter: tumbling glass hexes + rubble + sparks + shockwave + flash light
        this.vfx.spawnWallShatter(w.x, baseY, w.z, w.yaw, w.teamColor, WALL_WIDTH, w.height, w.crackLevel);
        sfx.playWallShatter();
        this._addTraumaAt(w.x, baseY + w.height * 0.5, w.z, 0.22, 2.5, 9, 0);
        this._releaseWallSlot(w);
        this.shieldWalls.splice(i, 1);
      }
    }
  }

  _updateFloatingUI(dt) {
    const fullW = this.gameScene._viewW || window.innerWidth;
    const fullH = this.gameScene._viewH || window.innerHeight;
    const halfW = fullW * 0.5;
    this._splitVp0.x = 0; this._splitVp0.y = 0; this._splitVp0.w = halfW; this._splitVp0.h = fullH;
    this._splitVp1.x = halfW; this._splitVp1.y = 0; this._splitVp1.w = halfW; this._splitVp1.h = fullH;

    // World-space overhead health bar above enemy fighter(s)
    for (const bar of this.enemyBars) {
      const f = bar.fighter;
      if (f.hp <= 0 || this.phase === 'swoop' || this.phase === 'intro') {
        if (bar._lastDisp !== 'none') {
          bar.el.style.display = 'none';
          bar._lastDisp = 'none';
        }
        continue;
      }
      const headPos = this._tmpHeadPos.set(f.x, f.y + f.height + 0.42, f.z);
      let proj;
      if (bar.viewportIndex === 0) {
        proj = this.gameScene.projectToScreen(headPos, this.gameScene.splitCameras[0], this._splitVp0);
        if (proj.x > halfW - 10) proj.visible = false;
      } else if (bar.viewportIndex === 1) {
        proj = this.gameScene.projectToScreen(headPos, this.gameScene.splitCameras[1], this._splitVp1);
        if (proj.x < halfW + 10) proj.visible = false;
      } else {
        proj = this.gameScene.projectToScreen(headPos, this.gameScene.camera);
      }

      if (!proj.visible) {
        if (bar._lastDisp !== 'none') {
          bar.el.style.display = 'none';
          bar._lastDisp = 'none';
        }
        continue;
      }
      if (bar._lastDisp !== 'block') {
        bar.el.style.display = 'block';
        bar._lastDisp = 'block';
      }
      const tf = `translate(-50%, -100%) translate(${proj.x.toFixed(1)}px, ${proj.y.toFixed(1)}px)`;
      if (tf !== bar._lastTf) {
        bar.el.style.transform = tf;
        bar._lastTf = tf;
      }

      const hpW = `${clamp((f.hp / f.maxHp) * 100, 0, 100).toFixed(2)}%`;
      if (hpW !== bar._lastHpW) {
        bar.hpFill.style.width = hpW;
        bar._lastHpW = hpW;
      }
      if (bar.tempFill) {
        const tempW = f.tempHp > 0 ? `${clamp(((f.hp + f.tempHp) / f.maxHp) * 100, 0, 100).toFixed(2)}%` : '0%';
        if (tempW !== bar._lastTempW) {
          bar.tempFill.style.width = tempW;
          bar._lastTempW = tempW;
        }
      }
      const shW = `${clamp((f.shieldHp / f.maxHp) * 100, 0, 100).toFixed(2)}%`;
      if (shW !== bar._lastShW) {
        bar.shieldFill.style.width = shW;
        bar._lastShW = shW;
      }

      const hpText = f.tempHp > 0
        ? `${Math.ceil(f.hp)}+${Math.ceil(f.tempHp)}/${f.maxHp}`
        : `${Math.ceil(f.hp)}/${f.maxHp}`;
      const subText = f.spawnProtectTimer > 0
        ? `SHIELDED • ${hpText}`
        : f.reloadTimer > 0
        ? 'RELOADING...'
        : hpText;
      if (subText !== bar._lastSub) {
        bar.sub.textContent = subText;
        bar._lastSub = subText;
      }
    }

    // CPU trash-talk bubble floats beside the bot's head (or its last spot once it shatters)
    if (this.banter.active) {
      const bot = this.banter.bot;
      if (bot.hp > 0) this.banter.lastPos.set(bot.x, bot.y + bot.height + 0.42, bot.z);
      const anchor = this.phase === 'swoop'
        ? null
        : projectAnchor(this.gameScene, this.banter.lastPos, this.gameScene.camera);
      this._banterBounds.w = fullW;
      this._banterBounds.h = fullH;
      this.banter.update(dt, {
        phase: this.phase,
        timeRemaining: this.timeRemaining,
        anchor,
        bounds: this._banterBounds
      });
    }

    // Floating damage / heal numbers (projected via primary camera, or left camera in split)
    const numCam = this.mode === 'local' ? this.gameScene.splitCameras[0] : this.gameScene.camera;
    const numVp = this.mode === 'local' ? this._splitVp0 : null;
    for (let i = this.damageNumbers.length - 1; i >= 0; i--) {
      const d = this.damageNumbers[i];
      d.life -= dt;
      d.pos.y += dt * 1.45;
      if (d.life <= 0) {
        d.el.remove();
        this.damageNumbers.splice(i, 1);
        continue;
      }
      const proj = this.gameScene.projectToScreen(d.pos, numCam, numVp);
      if (!proj.visible) {
        d.el.style.display = 'none';
      } else {
        d.el.style.display = 'block';
        d.el.style.transform = `translate(-50%, -50%) translate(${proj.x.toFixed(1)}px, ${proj.y.toFixed(1)}px)`;
        d.el.style.opacity = String(clamp(d.life / (d.maxLife * 0.45), 0, 1));
      }
    }
  }

  _fillFighterSnap(out, f) {
    const moveNorm = Math.min(1, Math.hypot(f.vx, f.vz) / Math.max(1, f.config.speed));
    out.role = f.role;
    out.color = f.color;
    out.type = f.type;
    out.name = f.config.name;
    out.weaponName = f.config.weaponName;
    out.abilityName = f.config.abilityName;
    out.hp = Math.ceil(f.hp);
    out.maxHp = f.maxHp;
    out.hpPct = clamp(f.hp / f.maxHp, 0, 1);
    out.tempHp = Math.ceil(f.tempHp);
    out.tempHpTimer = f.tempHpTimer;
    out.shieldHp = Math.ceil(f.shieldHp);
    out.ammo = f.ammo;
    out.maxAmmo = f.config.ammo;
    out.reloading = f.reloadTimer > 0;
    out.reloadPct = f.reloadTimer > 0 ? 1 - f.reloadTimer / f.config.reloadTime : 1;
    out.abilityCooldown = f.abilityCooldown;
    out.abilityMaxCooldown = f.config.abilityCooldown;
    out.chargeProgress = f.chargeProgress;
    out.spinUpProgress = f.spinUpProgress;
    out.scoped = f.scoped;
    out.spreadNorm = clamp(f.spreadBloom * 0.65 + moveNorm * 0.45 + (f.sprinting ? 0.25 : 0), 0, 1.3);
    out.hitMarker = f.hitMarkerTimer > 0 ? clamp(f.hitMarkerTimer / 0.16, 0, 1) : 0;
    out.damageIndicator = f.damageIndicatorTimer > 0 ? clamp(f.damageIndicatorTimer / 0.72, 0, 1) : 0;
    out.damageDirAngle = f.damageDirAngle;
    out.lowHp = f.hp / f.maxHp < 0.35 ? clamp((0.35 - f.hp / f.maxHp) / 0.35, 0, 1) : 0;
    out.invulnActive = f.invulnTimer > 0;
    out.aimAssistLocked = f.aimAssistLocked;
    out.abilities = this._kitHudAbilities(f, out.abilities);
    out.shieldKind = f.shieldKind;
    out.surging = f.surgeTimer > 0;
    out.overdrive = f.overdriveTimer > 0;
    out.berserk = f.berserkTimer > 0;
    out.slowed = f.slowTimer > 0 || f.prismSlowTimer > 0;
    return out;
  }

  getHudSnapshot() {
    if (!this.attacker || !this.defender) return null;
    const atkSnap = this._fillFighterSnap(this._hudAtkSnap, this.attacker);
    const defSnap = this._fillFighterSnap(this._hudDefSnap, this.defender);

    const p1Fighter = this.mode === 'local' ? this._getP1Fighter() : this._getPrimaryHumanFighter();
    const s = this._hudSnapshot;
    s.mode = this.mode;
    s.phase = this.phase;
    s.paused = this.paused;
    s.pointerLocked = this.fpsCtrl.isLocked;
    s.sensitivity = this.fpsCtrl.sensitivity;
    s.timeRemaining = Math.max(0, this.timeRemaining);
    s.attacker = atkSnap;
    s.defender = defSnap;
    s.p1 = p1Fighter === this.attacker ? atkSnap : defSnap;
    s.p2 = p1Fighter === this.attacker ? defSnap : atkSnap;
    s.ultCallout = this._ultCallout;
    return s;
  }

  update(dt) {
    if (!this.active) return;

    // While swooping from board into eyes, just animate subtle idle VFX & HUD
    if (this.phase === 'swoop') {
      this.vfx.update(dt, this.gameScene.camera);
      if (this.onHudUpdate) this.onHudUpdate(this.getHudSnapshot());
      return;
    }

    // If paused mid-duel (Esc unlocked pointer), freeze fighters, bot, projectiles, timer
    if (this.paused && this.phase === 'fighting') {
      this._updateFirstPersonCamerasAndViewmodels(0.0001);
      if (this.onHudUpdate) this.onHudUpdate(this.getHudSnapshot());
      return;
    }

    if (this.phase === 'intro') {
      this._updateFirstPersonCamerasAndViewmodels(dt);
      // Hold countdown for pointer lock on desktop mouse; on mobile touch start immediately!
      const lockSupported = !!(this.gameScene.renderer?.domElement?.requestPointerLock);
      const needPointerLock = !this.fpsCtrl.touchMode && lockSupported;
      if (needPointerLock && !this.fpsCtrl.isLocked) {
        if (!this._waitingForLock) {
          this._waitingForLock = true;
          if (this.onCountdownTick) this.onCountdownTick('CLICK TO READY');
        }
        this.vfx.update(dt, this.gameScene.camera);
        this._updateFloatingUI(dt);
        if (this.onHudUpdate) this.onHudUpdate(this.getHudSnapshot());
        return;
      }
      if (this._waitingForLock) {
        this._waitingForLock = false;
        this._lastCountdownNum = 4; // re-announce the current number
      }
      this._introTimer -= dt;
      const num = Math.ceil(this._introTimer / 0.72);
      if (num !== this._lastCountdownNum && num >= 1 && num <= 3) {
        this._lastCountdownNum = num;
        sfx.playCountdown(false);
        if (this.onCountdownTick) this.onCountdownTick(String(num));
      }
      if (this._introTimer <= 0) {
        this.phase = 'fighting';
        this.attacker.invulnTimer = SPAWN_PROTECT_DURATION;
        this.defender.invulnTimer = SPAWN_PROTECT_DURATION;
        this.attacker.spawnProtectTimer = SPAWN_PROTECT_DURATION;
        this.defender.spawnProtectTimer = SPAWN_PROTECT_DURATION;
        sfx.playCountdown(true);
        if (this.onCountdownTick) this.onCountdownTick('FIGHT!');
      }
      this.vfx.update(dt, this.gameScene.camera);
      this._updateFloatingUI(dt);
      if (this.onHudUpdate) this.onHudUpdate(this.getHudSnapshot());
      return;
    }

    if (this.phase === 'fighting') {
      this.timeRemaining -= dt;
      if (this.timeRemaining <= 0) {
        this.timeRemaining = 0;
        const atkPct = this.attacker.hp / this.attacker.maxHp;
        const defPct = this.defender.hp / this.defender.maxHp;
        const winner = atkPct > defPct ? 'attacker' : 'defender';
        this._triggerDuelEnd(winner, 'timeout');
      } else {
        this._updateFighter(this.attacker, this.defender, dt);
        this._updateFighter(this.defender, this.attacker, dt);
        this._updateProjectiles(dt);
        this._updateKitWorld(dt);
      }
    }

    // Dramatic slow-mo shatter moment (~0.6s) when a piece dies
    let simDt = dt;
    if (this.phase === 'finished') {
      if (this._slowMoTimer > 0) {
        this._slowMoTimer = Math.max(0, this._slowMoTimer - dt);
        simDt = dt * 0.24;
      }
      this._endDelayTimer -= dt;
      if (this._endDelayTimer <= 0 && this._pendingResult) {
        const res = this._pendingResult;
        this._pendingResult = null;
        const cb = this.onDuelEnd;
        if (cb) cb(res);
        return;
      }
    }

    // Visual-only hit-stop: dilate VFX / viewmodel / wobble time with a smooth ease-out release
    // over the final 35% (gameplay already advanced with real dt above)
    let visDt = simDt;
    if (this._hitStopTimer > 0) {
      this._hitStopTimer = Math.max(0, this._hitStopTimer - dt);
      const rem = this._hitStopDuration > 1e-4 ? this._hitStopTimer / this._hitStopDuration : 0;
      const release = rem < 0.35 ? 1 - rem / 0.35 : 0;
      const effScale = THREE.MathUtils.lerp(this._hitStopScale, 1, release * release);
      visDt = simDt * effScale;
      if (this._hitStopTimer === 0) {
        this._hitStopScale = 1;
        this._hitStopDuration = 0;
      }
    }

    // Damped hardwood shudder / critical lean on struck cover pieces
    for (let i = 0; i < this.obstacles.length; i++) {
      updateObstacleWobble(this.obstacles[i], visDt);
    }

    this._updateFirstPersonCamerasAndViewmodels(simDt, visDt);
    this._updateShieldWalls(simDt);
    this.vfx.update(visDt, this.mode === 'local' ? this.gameScene.splitCameras[0] : this.gameScene.camera);
    this._updateFloatingUI(simDt);

    if (this.onHudUpdate) {
      this.onHudUpdate(this.getHudSnapshot());
    }
  }

  cleanup() {
    this.active = false;
    this.phase = 'idle';
    this.paused = false;
    sfx.stopPlasmaCharge();

    this.fpsCtrl.setActive(false);
    this.gameScene.setSingleViewmodel(null);
    this.gameScene.setSplitScreen(null);
    this.viewmodels[0].clearWeapon();
    this.viewmodels[1].clearWeapon();

    for (const f of this.fighters) {
      this._disposeFighterKit(f);
      this.group.remove(f.root);
      this.group.remove(f.royalDome);
      this.group.remove(f.royalRings.group);
      if (f.footRing && f.footRing.material) {
        f.footRing.material.dispose();
      }
      f.shieldBubbleMat.dispose();
      f.royalDomeMat.dispose();
      f.royalRings.r1.geometry.dispose();
      f.royalRings.r2.geometry.dispose();
      f.royalRings.mat1.dispose();
      f.royalRings.mat2.dispose();
      if (f.weapon.chargeCore && f.weapon.chargeCore.material) {
        f.weapon.chargeCore.material.dispose();
      }
      if (f.weapon.laserMesh && f.weapon.laserMesh.material) {
        f.weapon.laserMesh.material.dispose();
      }
      // Weapon geometries are cached/shared (userData.disposable === false) and palette materials
      // are shared; only the per-instance chargeCore/laser materials above are disposed.
      f.weapon.group.traverse((obj) => {
        if (obj.isMesh && obj !== f.muzzleFlash && obj.geometry && obj.geometry.userData?.disposable !== false) {
          obj.geometry.dispose();
        }
      });
      f.muzzleFlash.material.dispose();
    }
    this.fighters = [];
    this.attacker = null;
    this.defender = null;

    for (const p of this.projectiles) {
      p.active = false;
      p.mesh.visible = false;
      p.tracer.visible = false;
      p.halo.visible = false;
    }

    for (const w of this.shieldWalls) this._releaseWallSlot(w);
    this.shieldWalls.length = 0;
    this._resetKitState();

    // Un-hide every crumbled board piece and snap every struck one upright before Chess Mode
    restoreDuelObstacles(this._duelObstacles, this.brokenObstacles);
    this._duelObstacles = [];
    this._killDirValid = false;

    this.vfx.reset();

    this.banter.stop();
    this.floatingLayer.innerHTML = '';
    this.damageNumbers = [];
    this.enemyBars = [];
  }

  /**
   * Bake shared weapon + projectile models and precompile combat/viewmodel shaders during browser
   * idle time (one slice per idle callback) so the first duel and first ability cast never hitch.
   */
  _scheduleWeaponPrewarm() {
    if (typeof window === 'undefined') return;
    // Keep the temporary materials alive while their programs are cached.
    // Disposing immediately can delete a program still linking on ANGLE.
    this._prewarmMaterials = [];
    const queue = [
      () => {
        prewarmProjectileModels();
        if (!this.gameScene.compileObject) return;
        // Precompile dynamic per-fighter shader variants (invuln shimmer, royal dome, projectile PBR)
        const tmp = new THREE.Group();
        const mBubble = createInvulnShimmerMaterial(0xf5c85b, 0xfff3d4);
        const mDome = createRoyalDomeMaterial(0xffcf4d, 0xfff3d4);
        const bps = getProjectileBlueprints();
        tmp.add(new THREE.Mesh(this._unitBubbleGeo, mBubble));
        tmp.add(new THREE.Mesh(this._unitDomeGeo, mDome));
        for (const bp of Object.values(bps)) {
          for (const b of bp.buckets) tmp.add(new THREE.Mesh(b.geo, b.mat));
        }
        this.gameScene.compileObject(tmp);
        this._prewarmMaterials.push(mBubble, mDome);
      },
      ...WEAPON_PREWARM_KEYS.map(([type, color]) => () => {
        prewarmWeaponModel(type, color);
        // Compile each weapon archetype's unique PBR shader variants (iridescence, anisotropy,
        // clearcoat, reflex/optic/plasma glass, walnut, carbon) once against both main scene and
        // FPS viewmodel lighting so no weapon triggers mid-duel WebGL shader compilation stalls.
        if (color === 'w' && this.gameScene.renderer) {
          const w = createWeaponMesh(type, color);
          this.gameScene.compileObject?.(w.group);
          this.viewmodels[0]?.prewarm(this.gameScene.renderer, w.group);
          if (w.chargeCore?.material) this._prewarmMaterials.push(w.chargeCore.material);
          if (w.laserMesh?.material) this._prewarmMaterials.push(w.laserMesh.material);
        }
      })
    ];
    const idle = window.requestIdleCallback
      ? (cb) => window.requestIdleCallback(cb, { timeout: 2000 })
      : (cb) => window.setTimeout(cb, 120);
    const step = () => {
      if (!this._prewarmMaterials) return;
      const task = queue.shift();
      if (!task) return;
      try {
        task();
      } catch (err) {
        console.warn('Asset prewarm failed', err);
        return;
      }
      if (queue.length > 0) idle(step);
    };
    idle(step);
  }

  dispose() {
    this.cleanup();
    for (const material of this._prewarmMaterials || []) material.dispose();
    this._prewarmMaterials = null;
    sfx.stopUltVoice();
    window.removeEventListener('keydown', this._onEscKey);
    window.removeEventListener('resize', this._onResize);
    this.fpsCtrl.dispose();
    this.viewmodels[0].dispose();
    this.viewmodels[1].dispose();
    for (const p of this.projectiles) {
      this.group.remove(p.mesh);
      this.group.remove(p.tracer);
      p.mat.dispose();
      p.tracerMat.dispose();
      p.haloMat.dispose();
    }
    this.projectiles.length = 0;
    if (this._tracerGeo) this._tracerGeo.dispose();
    if (this._haloGeo) this._haloGeo.dispose();
    if (this.muzzleFlashGeo) this.muzzleFlashGeo.dispose();
    if (this._unitFootRingGeo) this._unitFootRingGeo.dispose();
    if (this._unitBubbleGeo) this._unitBubbleGeo.dispose();
    if (this._unitDomeGeo) this._unitDomeGeo.dispose();
    for (const w of this._wallPool) {
      this.group.remove(w.mesh);
      w.material.dispose();
    }
    this._wallPool.length = 0;
    this._wallGeo.dispose();
    this._disposeKitState();
    this.vfx.dispose();
  }
}

installAbilityKit(DuelArena);
