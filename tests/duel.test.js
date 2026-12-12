import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ULT_VOICE_CATALOG,
  pickUltVoiceLine,
  getUltVoiceFiles,
  resolveUltVoiceUrl
} from '../src/audio/ultVoices.js';
import {
  ABILITY_SFX_FILES,
  PIECE_ABILITY_SFX_KEYS,
  getAbilitySfxFiles,
  resolveAbilitySfxUrl
} from '../src/audio/abilitySfx.js';
import {
  WEAPON_SFX_FILES,
  PIECE_WEAPON_SFX_KEYS,
  PIECE_RELOAD_SFX_KEY,
  getWeaponSfxFiles,
  resolveWeaponSfxUrl
} from '../src/audio/weaponSfx.js';

import { PIECE_FIGHTER_CONFIG } from '../src/battle/weapons.js';
import { DuelBotAI } from '../src/battle/bot.js';
import * as THREE from 'three';
import {
  computeDuelSpawnPositions,
  OBSTACLE_PIECE_HP,
  getObstaclePieceHp,
  getObstacleHitDamage,
  initObstacleDurability,
  damageBoardObstacle,
  updateObstacleWobble,
  restoreDuelObstacles
} from '../src/battle/arena.js';
import { BOARD_HALF, sqToWorld } from '../src/render/board.js';
import { createGameFromFEN, algebraicToSq } from '../src/chess/rules.js';

/**
 * Compute exact minimum time-to-kill (seconds) under continuous perfect hits.
 */
function computeMinTTK(attackerCfg, defenderHp) {
  const dmgPerShot = attackerCfg.damage * attackerCfg.pellets;
  const shotsNeeded = Math.ceil(defenderHp / dmgPerShot);
  let t = 0;
  let ammo = attackerCfg.ammo;

  for (let s = 1; s <= shotsNeeded; s++) {
    if (s === 1) {
      if (attackerCfg.spinUp > 0) t += attackerCfg.spinUp;
      if (attackerCfg.chargeTime > 0) t += attackerCfg.chargeTime;
    } else {
      if (ammo <= 0) {
        t += attackerCfg.reloadTime;
        ammo = attackerCfg.ammo;
        if (attackerCfg.spinUp > 0) t += attackerCfg.spinUp;
      } else {
        t += attackerCfg.fireRate;
      }
      if (attackerCfg.chargeTime > 0) t += attackerCfg.chargeTime;
    }
    ammo--;
  }
  return t;
}

test('Weapon balance: all 36 matchups have TTK >= 2.5s, Pawn vs Pawn is 3-4s, rank ordering holds', () => {
  const types = ['p', 'n', 'b', 'r', 'q', 'k'];

  // HP rank ordering: p < b < n < r < q < k (glass-cannon Bishop sits below the Knight)
  assert.ok(PIECE_FIGHTER_CONFIG.p.hp < PIECE_FIGHTER_CONFIG.b.hp);
  assert.ok(PIECE_FIGHTER_CONFIG.b.hp < PIECE_FIGHTER_CONFIG.n.hp);
  assert.ok(PIECE_FIGHTER_CONFIG.n.hp < PIECE_FIGHTER_CONFIG.r.hp);
  assert.ok(PIECE_FIGHTER_CONFIG.r.hp < PIECE_FIGHTER_CONFIG.q.hp);
  assert.ok(PIECE_FIGHTER_CONFIG.q.hp < PIECE_FIGHTER_CONFIG.k.hp);

  for (const atk of types) {
    for (const def of types) {
      const ttk = computeMinTTK(PIECE_FIGHTER_CONFIG[atk], PIECE_FIGHTER_CONFIG[def].hp);
      assert.ok(
        ttk >= 2.5,
        `Matchup ${atk} vs ${def} kills too fast: ${ttk.toFixed(2)}s (< 2.5s)`
      );
    }
  }

  const pawnMirrorTTK = computeMinTTK(PIECE_FIGHTER_CONFIG.p, PIECE_FIGHTER_CONFIG.p.hp);
  assert.ok(
    pawnMirrorTTK >= 3.0 && pawnMirrorTTK <= 4.0,
    `Pawn vs Pawn TTK should be 3-4s, got ${pawnMirrorTTK.toFixed(2)}s`
  );
});

test('DuelBotAI enforces opening move delay (~0.4s) and fire/ability delay (~0.8s)', () => {
  const ai = new DuelBotAI();
  const cfg = PIECE_FIGHTER_CONFIG.p;
  const bot = {
    type: 'p',
    x: 0,
    z: -3,
    vx: 0,
    vz: 0,
    radius: cfg.radius,
    hp: cfg.hp,
    maxHp: cfg.hp,
    ammo: cfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0,
    abilityCooldown: 0,
    config: cfg
  };
  const target = { x: 0, z: 3, vx: 0, vz: 0, radius: cfg.radius };
  // Threatening projectile right in front of bot to test ability suppression during opening
  const threatProj = [{ active: true, owner: target, isGrenade: false, x: 0, z: -1, vx: 0, vz: -20, radius: 0.13 }];

  const dt = 0.05;
  for (let step = 0; step < 8; step++) {
    // t = 0.05..0.40s
    const inp = ai.computeInput(bot, target, [], threatProj, dt);
    assert.equal(inp.moveX, 0, 'Bot should not move before openingMoveDelay');
    assert.equal(inp.moveZ, 0, 'Bot should not move before openingMoveDelay');
    assert.equal(inp.fire, false, 'Bot must not fire during opening delay');
    assert.equal(inp.ability, false, 'Bot must not use ability during opening delay');
  }

  // Advance to ~0.50s (past openingMoveDelay, before openingFireDelay)
  let movedBeforeFire = false;
  for (let step = 0; step < 6; step++) {
    // t = 0.45..0.70s
    const inp = ai.computeInput(bot, target, [], threatProj, dt);
    if (Math.hypot(inp.moveX, inp.moveZ) > 0.01) movedBeforeFire = true;
    assert.equal(inp.fire, false, 'Bot must not fire before ~0.8s');
    assert.equal(inp.ability, false, 'Bot must not use ability before ~0.8s');
  }
  assert.equal(movedBeforeFire, true, 'Bot should begin moving after ~0.42s');

  // Advance past openingFireDelay (t > 0.90s)
  let fired = false;
  for (let step = 0; step < 8; step++) {
    const inp = ai.computeInput(bot, target, [], [], dt);
    if (inp.fire) fired = true;
  }
  assert.equal(fired, true, 'Bot should fire after opening delay expires');
});

test('DuelBotAI waits 0.30-0.45s reactionDelay when newly gaining line of sight', () => {
  const ai = new DuelBotAI();
  const cfg = PIECE_FIGHTER_CONFIG.p;
  const bot = {
    type: 'p',
    x: 0,
    z: -3,
    vx: 0,
    vz: 0,
    radius: cfg.radius,
    hp: cfg.hp,
    maxHp: cfg.hp,
    ammo: cfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0,
    abilityCooldown: 0,
    config: cfg
  };
  const target = { x: 0, z: 3, vx: 0, vz: 0, radius: cfg.radius };
  const blockingObstacle = [{ sq: 0, x: 0, z: 0, radius: 0.56 }];

  // Advance past openingFireDelay while LOS is blocked
  const dt = 0.05;
  for (let i = 0; i < 20; i++) {
    const inp = ai.computeInput(bot, target, blockingObstacle, [], dt);
    assert.equal(inp.fire, false);
  }

  // Now clear the obstacle so bot newly acquires LOS
  let waitElapsed = 0;
  let firstFireTime = null;
  for (let i = 0; i < 15; i++) {
    const inp = ai.computeInput(bot, target, [], [], dt);
    if (inp.fire && firstFireTime === null) {
      firstFireTime = waitElapsed;
      break;
    }
    waitElapsed += dt;
  }

  assert.ok(firstFireTime !== null, 'Bot should eventually fire after LOS reactionDelay');
  assert.ok(
    firstFireTime >= 0.29 && firstFireTime <= 0.50,
    `Expected LOS reaction delay in [0.30, 0.45]s, fired after ${firstFireTime.toFixed(2)}s`
  );
});

test('Spawn spacing keeps fighters >= 5.0 world units apart, in bounds, and clear of obstacles', () => {
  const makeObstaclesFromFEN = (fen, atkSq, defSq) => {
    const state = createGameFromFEN(fen);
    const obstacles = [];
    for (let sq = 0; sq < 64; sq++) {
      if (state.board[sq] === 0 || sq === atkSq || sq === defSq) continue;
      const pos = sqToWorld(sq, 0);
      obstacles.push({ sq, x: pos.x, z: pos.z, radius: 0.56 });
    }
    return obstacles;
  };

  // Scenario 1: 1. e4 d5 2. exd5 (classic pawn vs pawn capture)
  const fen1 = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2';
  const e4 = algebraicToSq('e4');
  const d5 = algebraicToSq('d5');
  const obs1 = makeObstaclesFromFEN(fen1, e4, d5);
  const res1 = computeDuelSpawnPositions(e4, d5, 0.44, 0.44, obs1);
  const dist1 = res1.atkPos.distanceTo(res1.defPos);
  assert.ok(dist1 >= 5.0, `e4xd5 spawn distance should be >= 5.0, got ${dist1.toFixed(2)}`);

  for (const p of [res1.atkPos, res1.defPos]) {
    assert.ok(Math.abs(p.x) <= BOARD_HALF - 0.44 + 0.001);
    assert.ok(Math.abs(p.z) <= BOARD_HALF - 0.44 + 0.001);
    for (const o of obs1) {
      assert.ok(Math.hypot(p.x - o.x, p.z - o.z) >= 0.44 + o.radius, 'Spawn overlaps obstacle');
    }
  }

  // Scenario 2: Corner capture (a7 pawn takes b8 knight on crowded board)
  const fen2 = 'rnbqkbnr/Pppppppp/8/8/8/8/1PPPPPPP/RNBQKBNR w KQkq - 0 1';
  const a7 = algebraicToSq('a7');
  const b8 = algebraicToSq('b8');
  const obs2 = makeObstaclesFromFEN(fen2, a7, b8);
  const res2 = computeDuelSpawnPositions(a7, b8, 0.44, 0.50, obs2);
  const dist2 = res2.atkPos.distanceTo(res2.defPos);
  assert.ok(dist2 >= 5.0, `Corner capture spawn distance should be >= 5.0, got ${dist2.toFixed(2)}`);

  for (const [p, r] of [[res2.atkPos, 0.44], [res2.defPos, 0.50]]) {
    assert.ok(Math.abs(p.x) <= BOARD_HALF - r + 0.001);
    assert.ok(Math.abs(p.z) <= BOARD_HALF - r + 0.001);
    for (const o of obs2) {
      assert.ok(Math.hypot(p.x - o.x, p.z - o.z) >= r + o.radius, 'Corner spawn overlaps obstacle');
    }
  }
});

import {
  MAX_PITCH_RAD,
  clampPitch,
  compute3DAimDirection,
  computeFpsMoveVector,
  pointHitsCapsule,
  pointHitsCylinder,
  rayIntersectsCapsule,
  rayIntersectsCylinder,
  rayIntersectsShieldWall,
  computeP2AimAssist,
  getPieceHeight
} from '../src/battle/physics.js';
import {
  readCpuPlayerKeys,
  readP1SplitKeys,
  readP2KeyboardInput
} from '../src/battle/fpsController.js';

test('3D capsule & cylinder hit detection handles chest hits, leaping clearance, and cover height', () => {
  const pawnH = getPieceHeight('p');
  // Bot horizontal shot at y = 0.92 hits standing Pawn capsule at (0, 0, 0)
  assert.equal(pointHitsCapsule(0, 0.92, 0, 0.13, 0, 0, 0, 0.44, pawnH), true);
  // Edge grazing hit within rSum (0.13 + 0.44 = 0.57)
  assert.equal(pointHitsCapsule(0.55, 0.8, 0, 0.13, 0, 0, 0, 0.44, pawnH), true);
  // Horizontal miss beyond radius
  assert.equal(pointHitsCapsule(0.70, 0.8, 0, 0.13, 0, 0, 0, 0.44, pawnH), false);
  // Mid-air Knight leap at y = 2.6 clears a ground-level horizontal shot at y = 0.92
  assert.equal(pointHitsCapsule(0, 0.92, 0, 0.13, 0, 2.6, 0, 0.50, getPieceHeight('n')), false);
  // Shot pitched upward hits the leaping Knight mid-air
  assert.equal(pointHitsCapsule(0, 3.2, 0, 0.13, 0, 2.6, 0, 0.50, getPieceHeight('n')), true);

  // Cover cylinder test: hits torso of pawn obstacle, clears above pawn obstacle
  assert.equal(pointHitsCylinder(0.2, 0.9, 0, 0.12, 0, 0, 0.56, 1.35), true);
  assert.equal(pointHitsCylinder(0.2, 1.65, 0, 0.12, 0, 0, 0.56, 1.35), false);
  assert.equal(pointHitsCylinder(0.8, 0.9, 0, 0.12, 0, 0, 0.56, 1.35), false);
});

test('FPS pitch clamping (±80°), 3D aim direction, and view-relative WASD movement', () => {
  assert.ok(Math.abs(clampPitch(Math.PI) - MAX_PITCH_RAD) < 1e-6);
  assert.ok(Math.abs(clampPitch(-Math.PI) + MAX_PITCH_RAD) < 1e-6);

  // Facing -Z (yaw = PI), pitched 45 deg up
  const dir = compute3DAimDirection(Math.PI, Math.PI / 4);
  const len = Math.hypot(dir.x, dir.y, dir.z);
  assert.ok(Math.abs(len - 1) < 1e-6);
  assert.ok(dir.z < -0.7 && dir.y > 0.7);

  // White facing -Z (yaw = PI): W moves -Z, D moves +X
  const fwd = computeFpsMoveVector(1, 0, Math.PI);
  assert.ok(Math.abs(fwd.x) < 1e-6 && Math.abs(fwd.z + 1) < 1e-6);
  const right = computeFpsMoveVector(0, 1, Math.PI);
  assert.ok(Math.abs(right.x - 1) < 1e-6 && Math.abs(right.z) < 1e-6);

  // CPU sprint activates only when Shift + forward
  const cpuSprint = readCpuPlayerKeys(new Set(['KeyW', 'ShiftLeft']), Math.PI);
  assert.equal(cpuSprint.sprint, true);
  const cpuBack = readCpuPlayerKeys(new Set(['KeyS', 'ShiftLeft']), Math.PI);
  assert.equal(cpuBack.sprint, false);

  // P1 split keys map Space/E ability and R reload
  const p1 = readP1SplitKeys(new Set(['KeyW', 'KeyE', 'KeyR']), 0);
  assert.equal(p1.ability, true);
  assert.equal(p1.reload, true);
  assert.ok(p1.moveZ > 0.99);
});

test('Local 2P P2 keyboard mapping and soft aim assist', () => {
  const keys = new Set(['KeyI', 'KeyL', 'ArrowLeft', 'ArrowUp', 'Enter', 'ShiftRight', 'Backspace']);
  // Facing +Z (yaw = 0): I = forward (+Z), L = right (-X)
  const inp = readP2KeyboardInput(keys, 0);
  assert.equal(inp.forward, 1);
  assert.equal(inp.strafe, 1);
  assert.equal(inp.turnInput, 1);
  assert.equal(inp.pitchInput, 1);
  assert.equal(inp.fire, true);
  assert.equal(inp.ability, true);
  assert.equal(inp.reload, true);
  assert.ok(Math.abs(Math.hypot(inp.moveX, inp.moveZ) - 1) < 1e-6);

  // Aim assist pulls yaw toward visible enemy inside cone
  const p2 = { type: 'p', x: 0, y: 0, z: -4, yaw: 0.18, pitch: 0, hp: 100 };
  const p1 = { type: 'p', x: 0, y: 0, z: 4, hp: 100 };
  const assistOpen = computeP2AimAssist(p2, p1, [], 0.05);
  assert.equal(assistOpen.locked, true);
  assert.ok(assistOpen.yawDelta < 0, 'Should pull yaw back toward 0 (straight at opponent)');

  // Aim assist does NOT lock through blocking cover obstacle
  const assistBlocked = computeP2AimAssist(p2, p1, [{ sq: 0, x: 0, z: 0, radius: 0.56 }], 0.05);
  assert.equal(assistBlocked.locked, false);
  assert.equal(assistBlocked.yawDelta, 0);

  // Aim assist does NOT lock when looking away outside cone
  const p2Away = { ...p2, yaw: Math.PI };
  const assistAway = computeP2AimAssist(p2Away, p1, [], 0.05);
  assert.equal(assistAway.locked, false);
});

test('FPS hitscan raycasts resolve capsules, cover cylinders, shield walls, and bullet config', () => {
  // Bullet firearms (Pawn, Knight, Bishop, Queen) are instant hitscan; explosive ordnance (Rook, King) stay projectiles
  assert.equal(PIECE_FIGHTER_CONFIG.p.hitscan, true);
  assert.equal(PIECE_FIGHTER_CONFIG.n.hitscan, true);
  assert.equal(PIECE_FIGHTER_CONFIG.b.hitscan, true);
  assert.equal(PIECE_FIGHTER_CONFIG.q.hitscan, true);
  assert.equal(PIECE_FIGHTER_CONFIG.r.hitscan, false);
  assert.equal(PIECE_FIGHTER_CONFIG.k.hitscan, false);

  // Direct torso ray (y = 0.70, within cylinder segment [0.44, 0.91]) hits standing Pawn capsule at z = 6 - 0.44
  const capHit = rayIntersectsCapsule(0, 0.70, 0, 0, 0, 1, 0, 0, 6, 0.44, getPieceHeight('p'), 50);
  assert.ok(capHit !== null);
  assert.ok(Math.abs(capHit.t - (6 - 0.44)) < 1e-4);

  // Upper head ray (0.05 above top hemisphere center yMax = height - radius) hits exact sphere distance
  const pawnHeadRayY = getPieceHeight('p') - 0.44 + 0.05;
  const headHit = rayIntersectsCapsule(0, pawnHeadRayY, 0, 0, 0, 1, 0, 0, 6, 0.44, getPieceHeight('p'), 50);
  assert.ok(headHit !== null);
  assert.ok(Math.abs(headHit.t - (6 - Math.sqrt(0.44 ** 2 - 0.05 ** 2))) < 1e-4);

  // Ray passing over a crouching/short piece misses cleanly
  const capMissHigh = rayIntersectsCapsule(0, 2.2, 0, 0, 0, 1, 0, 0, 6, 0.44, getPieceHeight('p'), 50);
  assert.equal(capMissHigh, null);

  // Ray hits static cover cylinder side face with outward normal
  const cylHit = rayIntersectsCylinder(0, 0.9, -5, 0, 0, 1, 0, 0, 0.56, 1.35, 50);
  assert.ok(cylHit !== null);
  assert.ok(Math.abs(cylHit.t - (5 - 0.56)) < 1e-4);
  assert.ok(cylHit.nz < -0.99);

  // Ray clearing above cover cylinder misses it
  const cylMissTop = rayIntersectsCylinder(0, 1.8, -5, 0, 0, 1, 0, 0, 0.56, 1.35, 50);
  assert.equal(cylMissTop, null);

  // Oriented Rook Fortify shield wall blocks hitscan shots
  const wall = { x: 0, z: 3, yaw: 0, halfWidth: 1.38, halfDepth: 0.22, height: 1.68, riseProgress: 1 };
  const wallHit = rayIntersectsShieldWall(0, 1.0, 0, 0, 0, 1, wall, 50);
  assert.ok(wallHit !== null);
  assert.ok(wallHit.t > 2.6 && wallHit.t < 2.8);

  // Ray aimed past wall edge misses wall
  const wallMiss = rayIntersectsShieldWall(2.2, 1.0, 0, 0, 0, 1, wall, 50);
  assert.equal(wallMiss, null);
});

import { FPS_LOCKED_HFOV, horizontalToVerticalFov } from '../src/render/camera.js';
import { LOCKED_FPS_FOV, getDefaultSettings, sanitizeSettings } from '../src/settings.js';

test('Locked 103 FOV math and FPS settings sanitization', () => {
  assert.equal(FPS_LOCKED_HFOV, 103);
  assert.equal(LOCKED_FPS_FOV, 103);

  // At 16:9, 103° horizontal FOV converts to ~70.53° vertical FOV and round-trips to exact 103.0°
  const aspect16x9 = 16 / 9;
  const vFov16x9 = horizontalToVerticalFov(103, aspect16x9);
  const roundTripH = (2 * Math.atan(Math.tan((vFov16x9 * Math.PI) / 360) * aspect16x9) * 180) / Math.PI;
  assert.ok(Math.abs(roundTripH - 103) < 1e-4, `Expected 103° horizontal FOV, got ${roundTripH}`);

  // Sanitization validates graphics/FPS options and keeps FOV strictly locked to 103
  const defaults = getDefaultSettings();
  assert.equal(defaults.fovLocked, 103);
  assert.equal(defaults.shadows, 'high');

  const custom = sanitizeSettings({
    shadows: 'off',
    resolutionScale: 0.75,
    postProcessing: false,
    roomDetail: 'low',
    fpsCap: 120,
    showFps: true,
    fovLocked: 60, // Attempting to override locked FOV must remain 103
    sensitivity: 1.5,
    invertY: true,
    bulletTracers: false,
    screenShake: 'off',
    crosshairColor: 'cyan',
    masterVolume: 0.5
  });
  assert.equal(custom.shadows, 'off');
  assert.equal(custom.resolutionScale, 0.75);
  assert.equal(custom.postProcessing, false);
  assert.equal(custom.roomDetail, 'low');
  assert.equal(custom.fpsCap, 120);
  assert.equal(custom.showFps, true);
  assert.equal(custom.fovLocked, 103);
  assert.equal(custom.sensitivity, 1.5);
  assert.equal(custom.invertY, true);
  assert.equal(custom.bulletTracers, false);
  assert.equal(custom.screenShake, 'off');
  assert.equal(custom.crosshairColor, 'cyan');
  assert.equal(custom.masterVolume, 0.5);

  // Invalid values safely fall back to defaults
  const fallback = sanitizeSettings({ shadows: 'ultra', fpsCap: 999, crosshairColor: 'rainbow' });
  assert.equal(fallback.shadows, 'high');
  assert.equal(fallback.fpsCap, 0);
  assert.equal(fallback.crosshairColor, 'white');

  // Custom sensitivity accepts fine decimals (0.05..10.0) and clamps extremes cleanly
  assert.equal(sanitizeSettings({ sensitivity: 0.285 }).sensitivity, 0.285);
  assert.equal(sanitizeSettings({ sensitivity: 7.5 }).sensitivity, 7.5);
  assert.equal(sanitizeSettings({ sensitivity: 0.001 }).sensitivity, 0.05);
  assert.equal(sanitizeSettings({ sensitivity: 99 }).sensitivity, 10);
});

test('Environment-aware DuelBotAI ducks behind cover on cooldown, steers around pieces, and Knight leaps longer', () => {
  // Knight buff assertions
  assert.equal(PIECE_FIGHTER_CONFIG.n.pellets, 8);
  assert.equal(PIECE_FIGHTER_CONFIG.n.ammo, 5);
  assert.ok(PIECE_FIGHTER_CONFIG.n.spread <= 0.12);
  assert.equal(PIECE_FIGHTER_CONFIG.n.abilityCooldown, 6.5);

  // 1. Bot with slow weapon (Bishop Sniper) on cooldown actively ducks behind nearby cover obstacle
  const ai = new DuelBotAI();
  const bCfg = PIECE_FIGHTER_CONFIG.b;
  const bot = {
    type: 'b',
    x: 1.8,
    z: -4.0,
    vx: 0,
    vz: 0,
    radius: bCfg.radius,
    hp: bCfg.hp,
    maxHp: bCfg.hp,
    ammo: bCfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0.9, // Just fired sniper -> should tuck behind cover at (0, -3.5)
    abilityCooldown: 5,
    config: bCfg
  };
  const target = { x: 0, z: 4.0, vx: 0, vz: 0, radius: 0.44 };
  const coverPiece = [{ sq: 20, x: 0, z: -2.8, radius: 0.56 }];

  // Advance past opening move delay
  let inp;
  for (let i = 0; i < 12; i++) {
    inp = ai.computeInput(bot, target, coverPiece, [], 0.05, []);
  }
  assert.equal(ai.tacticalState, 'hide', 'Sniper on cooldown should duck behind cover');
  assert.ok(inp.moveX < -0.3, `Bot should steer left toward hide spot behind cover, got moveX=${inp.moveX}`);

  // 2. Once cooldown is ready, bot switches to peeking out from cover
  bot.fireCooldown = 0;
  inp = ai.computeInput(bot, target, coverPiece, [], 0.05, []);
  assert.equal(ai.tacticalState, 'peek', 'Bot near cover with weapon ready should peek to shoot');

  // 3. Enemy Fortify shield wall blocks firing lane
  const aiWall = new DuelBotAI();
  const pCfg = PIECE_FIGHTER_CONFIG.p;
  const pawnBot = {
    type: 'p',
    x: 0,
    z: -4,
    vx: 0,
    vz: 0,
    radius: pCfg.radius,
    hp: pCfg.hp,
    maxHp: pCfg.hp,
    ammo: pCfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0,
    abilityCooldown: 5,
    config: pCfg
  };
  const enemyWall = [{ owner: target, x: 0, z: 0, yaw: 0, halfWidth: 1.38, halfDepth: 0.22, timer: 3.0 }];
  let wallInp;
  for (let i = 0; i < 25; i++) {
    wallInp = aiWall.computeInput(pawnBot, target, [], [], 0.05, enemyWall);
  }
  assert.equal(wallInp.fire, false, 'Bot must not waste bullets shooting straight into an enemy Fortify shield wall');

  // 4. Knight bot triggers long-range Leap Slam at 6.5u distance
  const aiKnight = new DuelBotAI();
  const nCfg = PIECE_FIGHTER_CONFIG.n;
  const knightBot = {
    type: 'n',
    x: 0,
    z: -3.25,
    vx: 0,
    vz: 0,
    radius: nCfg.radius,
    hp: nCfg.hp,
    maxHp: nCfg.hp,
    ammo: nCfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0,
    abilityCooldown: 0,
    config: nCfg
  };
  const farTarget = { x: 0, z: 3.25, vx: 0, vz: 0, radius: 0.44 };
  let leapTriggered = false;
  for (let i = 0; i < 24; i++) {
    const kInp = aiKnight.computeInput(knightBot, farTarget, coverPiece, [], 0.05, []);
    if (kInp.ability) leapTriggered = true;
  }
  assert.equal(leapTriggered, true, 'Knight AI should use long Leap Slam over cover at ~6.5u range');

  // 5. Regression: King ducking behind a Pawn MUST NOT shoot Plasma into the Pawn in front of him,
  //    and breaks out of cover-hugging if stalled without a clean shot!
  const aiKing = new DuelBotAI();
  const kCfg = PIECE_FIGHTER_CONFIG.k;
  const kingBot = {
    type: 'k',
    x: 0,
    z: -1.6,
    vx: 0,
    vz: 0,
    radius: kCfg.radius,
    hp: kCfg.hp,
    maxHp: kCfg.hp,
    ammo: kCfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0,
    abilityCooldown: 10,
    charging: false,
    chargeProgress: 0,
    config: kCfg
  };
  const frontPawnCover = [{ sq: 28, x: 0, z: 0, radius: 0.56 }];
  const strafingEnemy = { x: 0, z: 4.5, vx: 4.0, vz: 0, radius: 0.44 };

  // Advance 2.5s with King blocked directly behind the Pawn
  for (let i = 0; i < 50; i++) {
    const inpK = aiKing.computeInput(kingBot, strafingEnemy, frontPawnCover, [], 0.05, []);
    assert.equal(inpK.fire, false, 'King must NOT fire Plasma Orb into the Pawn right in front of his face');
  }
  assert.ok(aiKing.breakoutTimer > 0 || aiKing.ignoredCoverSq === 28, 'Stalled King must break off hugging the Pawn');

  // Once King steps well clear laterally (x = 2.4), he fires cleanly!
  kingBot.x = 2.4;
  let firedClear = false;
  for (let i = 0; i < 15; i++) {
    const inpClear = aiKing.computeInput(kingBot, strafingEnemy, frontPawnCover, [], 0.05, []);
    if (inpClear.fire) firedClear = true;
  }
  assert.equal(firedClear, true, 'King should fire once muzzle is cleanly past the Pawn cover');
});

import {
  ROOM_FLOOR_Y,
  TABLE_TOP_Y,
  getSupportHeightAt,
  resolveRoomHorizontalCollisions,
  rayIntersectsRoom,
  ROOM_BOXES,
  ROOM_CYLINDERS,
  ROOM_LAUNCH_PADS,
  FIGHTER_GRAVITY,
  LAUNCH_PAD_COOLDOWN,
  getLaunchPadAt,
  getLaunchVelocity,
  getNearestLaunchPad
} from '../src/battle/roomCollision.js';
import * as roomCollision from '../src/battle/roomCollision.js';

test('Full-room 3D traversal: board -> coffee table -> floor, plus mug/furniture cover raycasts', () => {
  // Standing on chessboard returns y = 0.0
  assert.equal(getSupportHeightAt(0, 0, 0, 0.44), 0);

  // Stepping off chessboard onto coffee table returns y = -0.80, and stepping back up is seamless
  assert.equal(getSupportHeightAt(12, 0, 0, 0.44), TABLE_TOP_Y);
  assert.equal(getSupportHeightAt(8.5, 0, TABLE_TOP_Y, 0.44), 0);

  // Walking off coffee table into open room drops to living room floor (y = -18.0)
  assert.equal(getSupportHeightAt(0, 26, TABLE_TOP_Y, 0.44), ROOM_FLOOR_Y);

  // Walking underneath the coffee table on the living room floor stays on the floor (-18.0)
  assert.equal(getSupportHeightAt(0, 0, ROOM_FLOOR_Y, 0.44), ROOM_FLOOR_Y);

  // Old ramp spots are now flat floor (launch pads replace the ramps)
  assert.equal(getSupportHeightAt(35, 0, ROOM_FLOOR_Y, 0.44), ROOM_FLOOR_Y);
  assert.equal(getSupportHeightAt(-35, 0, ROOM_FLOOR_Y, 0.44), ROOM_FLOOR_Y);

  // Giant coffee mug on table blocks horizontal movement AND stops bullets as real cover
  const mugPush = resolveRoomHorizontalCollisions(16.6, TABLE_TOP_Y, -7.0, 0.44, 1.35);
  assert.ok(Math.hypot(mugPush.x - 16.6, mugPush.z - (-7.2)) >= 1.95 + 0.44 - 0.02);

  const mugRay = rayIntersectsRoom(10, 0.5, -7.2, 1, 0, 0, 30);
  assert.ok(mugRay !== null && mugRay.id === 'table-mug', 'Bullets should impact the giant coffee mug on the table');

  // Room outer walls clamp far movement cleanly
  const wallClamp = resolveRoomHorizontalCollisions(200, ROOM_FLOOR_Y, 0, 0.44, 1.35);
  assert.ok(wallClamp.x < 85 && wallClamp.x > 80);
});

test('Anti-ledge-camp & physical stuck detector: King pushes over the table edge instead of hiding behind cover', () => {
  const ai = new DuelBotAI();
  const kCfg = PIECE_FIGHTER_CONFIG.k;
  const kingBot = {
    type: 'k',
    x: 6.0,
    y: 0.0,
    z: 0.0,
    vx: 0,
    vz: 0,
    radius: kCfg.radius,
    hp: kCfg.hp,
    maxHp: kCfg.hp,
    ammo: kCfg.ammo,
    reloadTimer: 0,
    fireCooldown: 0,
    abilityCooldown: 10,
    charging: false,
    chargeProgress: 0,
    config: kCfg
  };
  // Player Pawn camping on the living room floor just past the East table edge
  const ledgeCamper = { x: 28.0, y: ROOM_FLOOR_Y, z: 0.5, vx: 0, vz: 0, radius: 0.44, height: 1.35 };
  const nearbyCover = [{ sq: 28, x: 4.0, z: 1.0, radius: 0.56 }];

  let inp;
  for (let i = 0; i < 25; i++) {
    inp = ai.computeInput(kingBot, ledgeCamper, nearbyCover, [], 0.05, []);
  }
  assert.equal(inp.fire, false, 'King must detect the coffee table edge blocking 3D LOS to a floor camper');
  assert.equal(ai.coverAnchor, null, 'King should drop tabletop cover instead of hiding behind a piece');
  assert.ok(inp.moveX > 0.55, `King must aggressively push East over the ledge, got moveX=${inp.moveX}`);

  // Physical stuck detector triggers breakout if bot makes no progress while trying to move
  assert.ok(ai.breakoutTimer > 0, 'Physical stuck detector should trigger breakout when position does not advance');
});

import { computeVirtualStickVector, resolveTouchEnabled } from '../src/battle/touchControls.js';

test('Mobile touch joystick vector math, auto-sprint, and touchControls setting', () => {
  // Deadzone ignores tiny thumb jitters
  const tiny = computeVirtualStickVector(2, -2, 48, 0.14);
  assert.equal(tiny.forward, 0);
  assert.equal(tiny.strafe, 0);
  assert.equal(tiny.sprinting, false);

  // Full forward push (dy = -48) outputs forward=1, strafe=0, sprinting=true
  const fwd = computeVirtualStickVector(0, -48, 48, 0.14);
  assert.ok(fwd.forward > 0.99);
  assert.equal(Math.abs(fwd.strafe), 0);
  assert.equal(fwd.sprinting, true);

  // Full right strafe (dx = +48, dy = 0) outputs strafe=1, forward=0, sprinting=false
  const right = computeVirtualStickVector(48, 0, 48, 0.14);
  assert.ok(right.strafe > 0.99);
  assert.equal(Math.abs(right.forward), 0);
  assert.equal(right.sprinting, false);

  // Beyond maxRadius clamps cleanly to maxRadius
  const far = computeVirtualStickVector(120, -120, 48, 0.14);
  assert.ok(Math.hypot(far.clampedX, far.clampedY) <= 48.01);

  // Touch mode setting resolution & sanitization
  assert.equal(resolveTouchEnabled('on'), true);
  assert.equal(resolveTouchEnabled('off'), false);
  assert.equal(resolveTouchEnabled('auto'), false); // Node headless has no touch device
  assert.equal(sanitizeSettings({ touchControls: 'on' }).touchControls, 'on');
  assert.equal(sanitizeSettings({ touchControls: 'off' }).touchControls, 'off');
  assert.equal(sanitizeSettings({ touchControls: 'invalid' }).touchControls, 'auto');
});

/**
 * Simulate a launch-pad flight with the same integration as BattleArena._updateFighter:
 * horizontal = input + carried launch boost, gravity FIGHTER_GRAVITY, land on getSupportHeightAt.
 */
function simulateLaunch(pad, inputVX = 0, inputVZ = 0, dt = 1 / 60) {
  const v = getLaunchVelocity(pad);
  const f = { x: pad.x, y: pad.y, z: pad.z, vy: v.vy, radius: 0.44, height: 1.35 };
  let apexY = f.y;
  for (let step = 0; step < 600; step++) {
    f.x += (inputVX + v.vx) * dt;
    f.z += (inputVZ + v.vz) * dt;
    const safe = resolveRoomHorizontalCollisions(f.x, f.y, f.z, f.radius, f.height);
    f.x = safe.x;
    f.z = safe.z;
    const supportY = getSupportHeightAt(f.x, f.z, f.y, f.radius);
    f.vy -= FIGHTER_GRAVITY * dt;
    f.y += f.vy * dt;
    apexY = Math.max(apexY, f.y);
    if (f.y <= supportY) {
      f.y = supportY;
      return { ...f, apexY, time: step * dt };
    }
  }
  throw new Error('never landed');
}

test('Living-room ramps are gone and glowing launch pads replace them', () => {
  assert.equal(roomCollision.ROOM_RAMPS, undefined);
  assert.equal(roomCollision.getRampHeightAt, undefined);
  assert.ok(ROOM_LAUNCH_PADS.length >= 2);
  const ids = ROOM_LAUNCH_PADS.map((p) => p.id);
  assert.ok(ids.includes('east-pad') && ids.includes('west-pad'));
  assert.ok(LAUNCH_PAD_COOLDOWN > 0);
});

test('Launch pads sit on clear floor: no overlap with furniture, table legs, lamp, or the tabletop footprint', () => {
  const margin = 1.0; // pad radius + fighter clearance
  for (const p of ROOM_LAUNCH_PADS) {
    assert.equal(p.y, ROOM_FLOOR_Y, `${p.id} must sit on the floor`);
    const r = p.radius + margin;
    for (const b of ROOM_BOXES) {
      if (b.minY > p.y + 2.0) continue; // tabletop slab etc. is far overhead, but check footprint separately
      const cx = Math.max(b.minX, Math.min(p.x, b.maxX));
      const cz = Math.max(b.minZ, Math.min(p.z, b.maxZ));
      assert.ok(Math.hypot(p.x - cx, p.z - cz) > r, `${p.id} overlaps ${b.id}`);
    }
    for (const c of ROOM_CYLINDERS) {
      if (c.minY > p.y + 2.0) continue;
      assert.ok(Math.hypot(p.x - c.x, p.z - c.z) > r + c.radius, `${p.id} overlaps ${c.id}`);
    }
    // Pads must be out in the open, not under the coffee table (launching into the slab)
    const top = ROOM_BOXES.find((b) => b.id === 'coffee-table-top');
    const inside = p.x > top.minX - r && p.x < top.maxX + r && p.z > top.minZ - r && p.z < top.maxZ + r;
    assert.equal(inside, false, `${p.id} must not be under the coffee table`);
    // Fighters walk freely over pads (flat floor support)
    assert.equal(getSupportHeightAt(p.x, p.z, ROOM_FLOOR_Y, 0.44), ROOM_FLOOR_Y);
  }
});

test('Launch pad trigger respects radius and elevation', () => {
  for (const p of ROOM_LAUNCH_PADS) {
    assert.equal(getLaunchPadAt(p.x, ROOM_FLOOR_Y, p.z, 0.44), p);
    assert.equal(getLaunchPadAt(p.x + p.radius * 0.9, ROOM_FLOOR_Y, p.z, 0.44), p);
    assert.equal(getLaunchPadAt(p.x + p.radius + 2.0, ROOM_FLOOR_Y, p.z, 0.44), null, 'outside pad radius');
    assert.equal(getLaunchPadAt(p.x, ROOM_FLOOR_Y + 3.0, p.z, 0.44), null, 'airborne above pad');
    assert.equal(getLaunchPadAt(p.x, TABLE_TOP_Y, p.z, 0.44), null, 'table elevation');
  }
  // Nothing on the coffee table or chessboard triggers a pad
  assert.equal(getLaunchPadAt(0, 0, 0, 0.44), null);
  assert.equal(getLaunchPadAt(15, TABLE_TOP_Y, 0, 0.44), null);
  assert.equal(getNearestLaunchPad(60, 5).id, 'east-pad');
  assert.equal(getNearestLaunchPad(-60, -5).id, 'west-pad');
});

test('Launch velocity clears the coffee table height and lands fighters on the table', () => {
  const climb = TABLE_TOP_Y - ROOM_FLOOR_Y; // 17.2
  for (const p of ROOM_LAUNCH_PADS) {
    const v = getLaunchVelocity(p);
    const apexAboveFloor = (v.vy * v.vy) / (2 * FIGHTER_GRAVITY);
    assert.ok(apexAboveFloor > climb + 5, `${p.id} apex ${apexAboveFloor.toFixed(1)} must clear the table by 5+`);
    assert.ok(p.y + apexAboveFloor < 60, 'apex stays well below the ceiling');
    // Horizontal boost points toward the table center
    assert.ok(v.vx * -p.x + v.vz * -p.z > 0, `${p.id} boost must point toward the table`);

    // Hands-off launch lands on the coffee table / chessboard
    const hands = simulateLaunch(p);
    assert.ok(hands.y >= TABLE_TOP_Y - 1e-6, `${p.id} hands-off landed at y=${hands.y.toFixed(2)}`);
    assert.ok(hands.time > 1.5, 'fun, floaty airtime');

    // Holding sprint toward the table still lands on the table / board
    const sprint = 6.4 * 1.24;
    const toward = simulateLaunch(p, -Math.sign(p.x) * sprint, -Math.sign(p.z) * sprint);
    assert.ok(toward.y >= TABLE_TOP_Y - 1e-6, `${p.id} sprint-toward landed at y=${toward.y.toFixed(2)}`);
  }
});

test('Bot on the floor runs to the nearest launch pad when its target is up on the coffee table', () => {
  const ai = new DuelBotAI();
  const cfg = PIECE_FIGHTER_CONFIG.r;
  const bot = {
    type: 'r', x: 55.0, y: ROOM_FLOOR_Y, z: -20.0, vx: 0, vz: 0,
    radius: cfg.radius, hp: cfg.hp, maxHp: cfg.hp, ammo: cfg.ammo,
    reloadTimer: 0, fireCooldown: 0, abilityCooldown: 10, charging: false, chargeProgress: 0, config: cfg
  };
  const target = { x: -4.0, y: 0.0, z: 2.0, vx: 0, vz: 0, radius: 0.44, height: 1.35 };
  const pad = getNearestLaunchPad(bot.x, bot.z);
  assert.equal(pad.id, 'east-pad');
  let inp;
  for (let i = 0; i < 25; i++) {
    bot.x += 0.01; // keep the stuck detector quiet
    inp = ai.computeInput(bot, target, [], [], 0.05, []);
  }
  const dx = pad.x - bot.x;
  const dz = pad.z - bot.z;
  const len = Math.hypot(dx, dz);
  const mLen = Math.hypot(inp.moveX, inp.moveZ) || 1;
  const dot = (inp.moveX * dx + inp.moveZ * dz) / (len * mLen);
  assert.ok(dot > 0.8, `bot should head to the launch pad, dot=${dot.toFixed(2)}`);
  assert.equal(ai.tacticalState, 'reposition');
});

// ---------------------------------------------------------------------------
// Multi-shot destructible wooden cover pieces
// ---------------------------------------------------------------------------

function makeCoverPiece(type, sq = 0, yaw = 0) {
  const mesh = new THREE.Object3D();
  if (yaw) mesh.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  return initObstacleDurability({ sq, x: 0, z: 0, radius: 0.56, height: 1.6, type, color: 'w', mesh });
}

test('Cover piece HP scales by piece type (Pawn lightest, Rook/King sturdiest)', () => {
  assert.equal(getObstaclePieceHp('p'), OBSTACLE_PIECE_HP.p);
  assert.equal(getObstaclePieceHp('zz'), OBSTACLE_PIECE_HP.p, 'unknown type falls back to Pawn');
  for (const t of ['n', 'b', 'q', 'r', 'k']) {
    assert.ok(OBSTACLE_PIECE_HP[t] > OBSTACLE_PIECE_HP.p, `${t} sturdier than Pawn`);
  }
  assert.ok(OBSTACLE_PIECE_HP.r > OBSTACLE_PIECE_HP.q && OBSTACLE_PIECE_HP.k >= OBSTACLE_PIECE_HP.r);
  const o = makeCoverPiece('r');
  assert.equal(o.hp, OBSTACLE_PIECE_HP.r);
  assert.equal(o.maxHp, OBSTACLE_PIECE_HP.r);
  assert.equal(o.broken, false);
});

test('No weapon one-shots Pawn cover; pistol takes 3-4 shots, shotgun 2-3 blasts', () => {
  const shotsToBreak = (shooter, type) => {
    const cfg = PIECE_FIGHTER_CONFIG[shooter];
    const perShot = getObstacleHitDamage(shooter, cfg.damage) * cfg.pellets;
    return Math.ceil(getObstaclePieceHp(type) / perShot);
  };
  for (const shooter of Object.keys(PIECE_FIGHTER_CONFIG)) {
    assert.ok(shotsToBreak(shooter, 'p') >= 2, `${shooter} must not one-shot Pawn cover`);
  }
  const pistol = shotsToBreak('p', 'p');
  assert.ok(pistol >= 3 && pistol <= 4, `pistol shots=${pistol}`);
  const shotgun = shotsToBreak('n', 'p');
  assert.ok(shotgun >= 2 && shotgun <= 3, `shotgun blasts=${shotgun}`);
  assert.ok(shotsToBreak('p', 'r') > pistol, 'Rook cover outlasts Pawn cover');
});

test('Pawn cover survives pistol hits with reduced HP, shudders, then leans when critical', () => {
  const pawn = makeCoverPiece('p', 1);
  const other = makeCoverPiece('n', 2);
  const obstacles = [pawn, other];
  const broken = [];
  const dmg = getObstacleHitDamage('p', PIECE_FIGHTER_CONFIG.p.damage);

  const r1 = damageBoardObstacle(obstacles, broken, pawn, dmg, 1, 0);
  assert.equal(r1.broken, false);
  assert.ok(pawn.hp > 0 && pawn.hp < pawn.maxHp);
  assert.equal(obstacles.length, 2, 'still active cover');
  assert.equal(pawn.mesh.visible, true);
  assert.equal(pawn.hitShake, 1);

  // Shudder tilts the top of the piece along the bullet's travel (+X), then settles upright
  updateObstacleWobble(pawn, 1 / 120);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(pawn.mesh.quaternion);
  assert.ok(up.x > 0.01, `top should tilt along +X, got ${up.x}`);
  for (let i = 0; i < 120; i++) updateObstacleWobble(pawn, 1 / 60);
  assert.equal(pawn.hitShake, 0);
  assert.equal(pawn.mesh.rotation.x, 0);
  assert.equal(pawn.mesh.rotation.z, 0);

  const r2 = damageBoardObstacle(obstacles, broken, pawn, dmg, 0, 1);
  assert.equal(r2.broken, false, 'Pawn survives 2 pistol shots');
  assert.equal(r2.critical, true);
  assert.equal(r2.becameCritical, true);
  for (let i = 0; i < 120; i++) updateObstacleWobble(pawn, 1 / 60);
  const lean = new THREE.Vector3(0, 1, 0).applyQuaternion(pawn.mesh.quaternion);
  const leanAngle = Math.acos(Math.min(1, lean.y));
  assert.ok(leanAngle > 0.03 && leanAngle < 0.07, `critical lean ${leanAngle.toFixed(3)} rad`);
  assert.ok(lean.z > 0, 'leans away from the cracking hit');
});

test('Reaching 0 HP breaks cover, removes it from active obstacles, and duel cleanup restores it upright', () => {
  // White pieces rest at yaw π, which decomposes to Euler (±π, 0, ±π): upright != zeros
  const pawn = makeCoverPiece('p', 1, Math.PI);
  const rook = makeCoverPiece('r', 2);
  const baseQuat = pawn.mesh.quaternion.clone();
  const obstacles = [pawn, rook];
  const all = obstacles.slice();
  const broken = [];

  damageBoardObstacle(obstacles, broken, rook, 40, 1, 1);
  updateObstacleWobble(rook, 1 / 120);
  assert.ok(Math.abs(rook.mesh.rotation.x) + Math.abs(rook.mesh.rotation.z) > 0.01, 'rook mid-shudder');

  let res;
  let shots = 0;
  const dmg = getObstacleHitDamage('p', PIECE_FIGHTER_CONFIG.p.damage);
  do {
    res = damageBoardObstacle(obstacles, broken, pawn, dmg, -1, 0);
    updateObstacleWobble(pawn, 1 / 120);
    shots++;
  } while (!res.broken && shots < 20);
  assert.equal(shots, 4);
  assert.equal(pawn.broken, true);
  assert.equal(pawn.hp, 0);
  assert.equal(pawn.mesh.visible, false);
  assert.deepEqual(obstacles, [rook], 'broken piece removed from collision/LOS/raycasts');
  assert.deepEqual(broken, [pawn]);
  assert.ok(pawn.mesh.quaternion.angleTo(baseQuat) < 1e-9, 'hidden mesh transform reset');
  assert.equal(damageBoardObstacle(obstacles, broken, pawn, 50, 1, 0), null, 'broken cover ignores further hits');

  restoreDuelObstacles(all, broken);
  assert.equal(broken.length, 0);
  for (const o of all) {
    assert.equal(o.mesh.visible, true);
    assert.equal(o.broken, false);
    assert.equal(o.hp, o.maxHp);
    assert.equal(o.mesh.rotation.x, o.baseRotX);
    assert.equal(o.mesh.rotation.z, o.baseRotZ);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(o.mesh.quaternion);
    assert.ok(up.y > 1 - 1e-9, 'perfectly upright');
  }
  assert.ok(pawn.mesh.quaternion.angleTo(baseQuat) < 1e-9, 'white piece keeps its yaw π facing');
  assert.equal(rook.mesh.rotation.x, 0);
  assert.equal(rook.mesh.rotation.z, 0);
});

// ---------------------------------------------------------------------------
// Bishop rebalance + multi-ability kits (Tactical / Ultimate)
// ---------------------------------------------------------------------------
import { ABILITY_SLOT_KEYS, getAbility, getUltimate } from '../src/battle/weapons.js';
import { OBSTACLE_WEAPON_DAMAGE_MULT } from '../src/battle/arena.js';
import { KIT } from '../src/battle/arenaKit.js';

test('Bishop rebalance: scoped precision rifle, no cover pierce, 2-shot Pawn cover', () => {
  const b = PIECE_FIGHTER_CONFIG.b;
  assert.equal(b.pierce, 0);
  assert.equal(b.hp, 135);
  assert.equal(b.damage, 28);
  assert.equal(b.fireRate, 1.45);
  assert.equal(b.reloadTime, 1.75);
  assert.equal(b.ammo, 3);
  assert.equal(b.spread, 0.048);
  assert.equal(b.scopedSpread, 0.0018);
  assert.ok(b.scopedSpread < b.spread);
  assert.equal(b.abilityCooldown, 7.0);
  assert.equal(OBSTACLE_WEAPON_DAMAGE_MULT.b, 1.5);
  const perShot = getObstacleHitDamage('b', b.damage);
  assert.equal(Math.ceil(OBSTACLE_PIECE_HP.p / perShot), 2, 'Bishop breaks Pawn cover in exactly 2 shots');
  for (const t of Object.keys(PIECE_FIGHTER_CONFIG)) {
    assert.equal(PIECE_FIGHTER_CONFIG[t].pierce || 0, 0, `${t} must not pierce cover`);
  }
});

test('Ability kits: Pawn has 2 abilities (no Ult); every other piece has 3 with a slot-2 Ultimate', () => {
  for (const type of ['p', 'n', 'b', 'r', 'q', 'k']) {
    const cfg = PIECE_FIGHTER_CONFIG[type];
    const kit = cfg.abilities;
    assert.ok(Array.isArray(kit), `${type} has an abilities array`);
    // Legacy single-ability fields stay intact and mirror slot 0
    assert.equal(kit[0].name, cfg.abilityName);
    assert.equal(kit[0].desc, cfg.abilityDesc);
    assert.equal(kit[0].cooldown, cfg.abilityCooldown);
    for (let i = 0; i < kit.length; i++) {
      const a = kit[i];
      for (const key of ['id', 'slot', 'name', 'shortName', 'icon', 'desc', 'cooldown', 'initialCooldown', 'isUlt', 'duration']) {
        assert.ok(a[key] !== undefined, `${type} slot ${i} has ${key}`);
      }
      assert.equal(a.slot, i);
      assert.ok(a.cooldown > 0);
      assert.equal(getAbility(type, i), a);
    }
    if (type === 'p') {
      assert.equal(kit.length, 2);
      assert.ok(kit.every((a) => !a.isUlt));
      assert.equal(getUltimate('p'), null);
    } else {
      assert.equal(kit.length, 3);
      assert.equal(kit[0].isUlt, false);
      assert.equal(kit[1].isUlt, false);
      const ult = kit[2];
      assert.equal(ult.isUlt, true);
      assert.equal(getUltimate(type), ult);
      assert.ok(ult.cooldown >= 22 && ult.cooldown <= 30, `${type} Ult cooldown ${ult.cooldown} in [22, 30]`);
      assert.ok(ult.initialCooldown >= 10 && ult.initialCooldown <= 16, `${type} Ult initial ${ult.initialCooldown} in [10, 16]`);
      assert.equal(ult.initialCooldown, ult.cooldown / 2, 'Ultimates start at 50% charge');
    }
  }
  // Signature ability ids
  const ids = Object.fromEntries(['p', 'n', 'b', 'r', 'q', 'k'].map((t) => [t, PIECE_FIGHTER_CONFIG[t].abilities.map((a) => a.id)]));
  assert.deepEqual(ids.p, ['dash', 'surge']);
  assert.deepEqual(ids.n, ['leap', 'joust', 'stampede']);
  assert.deepEqual(ids.b, ['blink', 'prism', 'rail']);
  assert.deepEqual(ids.r, ['fortify', 'mortar', 'bastion']);
  assert.deepEqual(ids.q, ['grenade', 'omnistep', 'overdrive']);
  assert.deepEqual(ids.k, ['royal', 'decree', 'supernova']);
  assert.deepEqual(ABILITY_SLOT_KEYS.cpu, ['E', 'Q', 'F']);
  assert.deepEqual(ABILITY_SLOT_KEYS.p2, ['R-SHF', 'U', 'O']);
});

test('Kit balance constants match the design brief', () => {
  assert.equal(KIT.RAIL_DAMAGE, 58);
  assert.equal(KIT.RAIL_DAMPENED, 22);
  assert.equal(KIT.RAIL_CHARGE, 0.65);
  assert.equal(KIT.STAMPEDE_FIRST + KIT.STAMPEDE_EXTRA, KIT.STAMPEDE_CAP);
  assert.equal(KIT.JOUST_DAMAGE, 22);
  assert.equal(KIT.JOUST_DAMAGE_TAKEN, 0.5);
  assert.equal(KIT.PRISM_ZAP, 14);
  assert.equal(KIT.PRISM_HP, 25);
  assert.equal(KIT.MORTAR_RADIUS, 3.2);
  assert.equal(KIT.BASTION_SHELLS, 5);
  assert.equal(KIT.OMNI_FAN.length, 3);
  assert.equal(KIT.DECREE_RADIUS, 4.8);
  assert.equal(KIT.NOVA_BLAST_DAMAGE, 48);
  assert.equal(KIT.SURGE_DURATION, PIECE_FIGHTER_CONFIG.p.abilities[1].duration);
  // No single tactical/ult hit (besides the telegraphed 0.65s Rail) outdamages a Pawn's whole HP pool
  for (const dmg of [KIT.JOUST_DAMAGE, KIT.STAMPEDE_CAP, KIT.PRISM_ZAP, KIT.MORTAR_DAMAGE, KIT.BASTION_DAMAGE, KIT.DECREE_DAMAGE, KIT.NOVA_BLAST_DAMAGE]) {
    assert.ok(dmg < PIECE_FIGHTER_CONFIG.p.hp);
  }
});

test('Ability 2 / Ultimate key mapping: Q + F/X (CPU & P1), U + O (P2)', () => {
  const none = readCpuPlayerKeys(new Set(['KeyW']), 0);
  assert.equal(none.ability2, false);
  assert.equal(none.ult, false);
  const cpuQ = readCpuPlayerKeys(new Set(['KeyQ']), 0);
  assert.equal(cpuQ.ability2, true);
  assert.equal(cpuQ.ult, false);
  assert.equal(readCpuPlayerKeys(new Set(['KeyF']), 0).ult, true);
  assert.equal(readCpuPlayerKeys(new Set(['KeyX']), 0).ult, true);
  assert.equal(readCpuPlayerKeys(new Set(['KeyE']), 0).ability, true);

  const p1 = readP1SplitKeys(new Set(['KeyQ', 'KeyX']), 0);
  assert.equal(p1.ability2, true);
  assert.equal(p1.ult, true);
  assert.equal(readP1SplitKeys(new Set(['KeyF']), 0).ult, true);

  const p2 = readP2KeyboardInput(new Set(['KeyU', 'KeyO']), 0);
  assert.equal(p2.ability2, true);
  assert.equal(p2.ult, true);
  const p2None = readP2KeyboardInput(new Set(['KeyQ', 'KeyF', 'KeyX']), 0);
  assert.equal(p2None.ability2, false, 'P1 keys never trigger P2 abilities');
  assert.equal(p2None.ult, false);
  // P1 never reads P2's keys
  const p1None = readP1SplitKeys(new Set(['KeyU', 'KeyO']), 0);
  assert.equal(p1None.ability2, false);
  assert.equal(p1None.ult, false);
});

function makeKitBot(type, x, z, yaw, extra = {}) {
  const cfg = PIECE_FIGHTER_CONFIG[type];
  return {
    type, x, y: 0, z, yaw, vx: 0, vz: 0, radius: cfg.radius, height: 1.5,
    hp: cfg.hp, maxHp: cfg.hp, ammo: cfg.ammo, reloadTimer: 0, fireCooldown: 0,
    abilityCooldown: 5, ability2Cooldown: 0, ultCooldown: 0, config: cfg, ...extra
  };
}

test('DuelBotAI returns ability2/ult, suppresses them during the opening, and fires them tactically', () => {
  const target = { x: 0, y: 0, z: 1.5, vx: 0, vz: 0, radius: 0.44, height: 1.5, hp: 100, maxHp: 100 };

  // King at 3.5u: Royal Decree once the opening ends, never before
  const ai = new DuelBotAI();
  const king = makeKitBot('k', 0, -2, 0, { ultCooldown: 20 });
  let inp;
  for (let i = 0; i < 16; i++) {
    inp = ai.computeInput(king, target, [], [], 0.05, []);
    assert.equal(typeof inp.ability2, 'boolean');
    assert.equal(typeof inp.ult, 'boolean');
    assert.equal(inp.ability2, false, 'no tactical ability during the opening');
    assert.equal(inp.ult, false, 'no Ultimate during the opening');
  }
  let decree = false;
  for (let i = 0; i < 6; i++) {
    inp = ai.computeInput(king, target, [], [], 0.05, []);
    decree = decree || inp.ability2;
  }
  assert.ok(decree, 'King bot casts Royal Decree on a close target');

  // Knight lined up at 8u with Ult ready: Stampede Cataclysm
  const aiN = new DuelBotAI();
  const knight = makeKitBot('n', 0, -6.5, 0);
  let stampede = false;
  for (let i = 0; i < 24; i++) {
    inp = aiN.computeInput(knight, target, [], [], 0.05, []);
    if (i < 16) assert.equal(inp.ult, false);
    stampede = stampede || inp.ult;
  }
  assert.ok(stampede, 'Knight bot unleashes Stampede when lined up in crest range');

  // Not ready → never cast
  const aiCd = new DuelBotAI();
  const knightCd = makeKitBot('n', 0, -6.5, 0, { ultCooldown: 9, ability2Cooldown: 4 });
  for (let i = 0; i < 30; i++) {
    inp = aiCd.computeInput(knightCd, target, [], [], 0.05, []);
    assert.equal(inp.ult, false);
    assert.equal(inp.ability2, false);
  }

  // Queen with a clean lane: Monarch Overdrive
  const aiQ = new DuelBotAI();
  const queen = makeKitBot('q', 0, -5, 0);
  let overdrive = false;
  for (let i = 0; i < 24; i++) {
    inp = aiQ.computeInput(queen, target, [], [], 0.05, []);
    overdrive = overdrive || inp.ult;
  }
  assert.ok(overdrive, 'Queen bot ignites Overdrive with a clear shot');

  // Bishop: Astral Rail punishes a target hiding behind wooden cover (it pierces)
  const aiB = new DuelBotAI();
  const bishop = makeKitBot('b', 0, -8, 0);
  const cover = [{ sq: 11, x: 0, z: -1.0, radius: 0.56 }];
  let rail = false;
  for (let i = 0; i < 24; i++) {
    inp = aiB.computeInput(bishop, target, cover, [], 0.05, []);
    rail = rail || inp.ult;
  }
  assert.ok(rail, 'Bishop bot fires Astral Rail through cover');

  // Kit-less legacy bot objects never cast slot 1/2
  const aiL = new DuelBotAI();
  const legacy = makeKitBot('k', 0, -2, 0);
  delete legacy.ability2Cooldown;
  delete legacy.ultCooldown;
  for (let i = 0; i < 30; i++) {
    inp = aiL.computeInput(legacy, target, [], [], 0.05, []);
    assert.equal(inp.ability2, false);
    assert.equal(inp.ult, false);
  }
});

test('Bishop bot no longer camps behind cover sniping through it (pierce exploit removed)', () => {
  const ai = new DuelBotAI();
  const bot = makeKitBot('b', 0.0, -6.0, 0, { abilityCooldown: 5, ability2Cooldown: 9, ultCooldown: 20 });
  const target = { x: 0, y: 0, z: 4.0, vx: 0, vz: 0, radius: 0.44, height: 1.5, hp: 100, maxHp: 100 };
  const cover = [{ sq: 20, x: 0, z: -4.9, radius: 0.56 }];
  let inp;
  let firedThroughCover = false;
  for (let i = 0; i < 30; i++) {
    inp = ai.computeInput(bot, target, cover, [], 0.05, []);
    // Bot stays put this tick; the shot line from its current spot crosses the cover piece
    if (inp.fire && Math.abs(bot.x) < 0.3) firedThroughCover = true;
  }
  assert.equal(firedThroughCover, false, 'Bishop must not fire while its shot line is blocked by cover');
});

import { installAbilityKit } from '../src/battle/arenaKit.js';
import { sfx } from '../src/audio/sfx.js';

test('Astral Rail: a Fortify wall dampens the beam only when it stands IN FRONT of the target', () => {
  class KitHarness {}
  installAbilityKit(KitHarness);
  sfx.ensureContext = () => null; // headless: no WebAudio
  const fire = (wallZ) => {
    const shooter = { x: 0, y: 0, z: -3, eyeHeight: 1.2, yaw: 0, pitch: 0, color: 'w', type: 'b', railRig: null };
    const target = { x: 0, y: 0, z: 1, radius: 0.44, height: 1.5, hp: 100 };
    const wall = {
      owner: target, x: 0, z: wallZ, yaw: 0, baseY: 0, halfWidth: 1.38, halfDepth: 0.22, height: 1.68,
      riseProgress: 1, crackLevel: 0
    };
    const dealt = [];
    const base = Object.assign(new KitHarness(), {
      shieldWalls: [wall], obstacles: [], _totems: [], _impactDir: {}, _decalNormal: {},
      vfx: new Proxy({}, { get: () => () => {} }),
      _isHumanControlled: () => true,
      _applyDamage: (_f, dmg) => { dealt.push(dmg); return true; }
    });
    const arena = new Proxy(base, { get: (t, p) => (p in t ? t[p] : () => {}) });
    arena._fireAstralRail(shooter, target);
    return { dealt, crack: wall.crackLevel };
  };

  const front = fire(-1); // wall between shooter and target
  assert.deepEqual(front.dealt, [KIT.RAIL_DAMPENED]);
  assert.ok(front.crack > 0, 'front wall cracks');

  const behind = fire(3); // wall past the target: beam already struck them at full power
  assert.deepEqual(behind.dealt, [KIT.RAIL_DAMAGE]);
  assert.ok(behind.crack > 0, 'beam still cracks the wall behind the target');
});

test('Ultimate voice catalog covers all 5 ult pieces, files exist on disk, and cycles cleanly', () => {
  const ultPieces = ['n', 'b', 'r', 'q', 'k'];
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cursor = {};

  for (const type of ultPieces) {
    const cfg = PIECE_FIGHTER_CONFIG[type];
    const ult = cfg.abilities.find((a) => a.isUlt);
    assert.ok(ult, `piece ${type} should have an Ultimate`);
    const entry = ULT_VOICE_CATALOG[type];
    assert.ok(entry, `ULT_VOICE_CATALOG should contain ${type}`);
    assert.equal(entry.ultName, ult.name.toUpperCase());
    assert.ok(entry.lines.length >= 2, `${type} should have at least 2 voice lines`);

    const first = pickUltVoiceLine(type, cursor);
    const second = pickUltVoiceLine(type, cursor);
    const third = pickUltVoiceLine(type, cursor);
    assert.notEqual(first.file, second.file, `${type} should alternate voice lines`);
    assert.equal(first.file, third.file, `${type} should cycle cleanly`);
    assert.ok(first.en.length > 0 && first.jp.length > 0, `${type} must have English and Japanese text`);

    for (const line of entry.lines) {
      const fullPath = path.join(rootDir, 'public', line.file);
      assert.ok(fs.existsSync(fullPath), `audio file missing on disk: ${fullPath}`);
      assert.ok(fs.statSync(fullPath).size > 4000, `audio file unexpectedly small: ${fullPath}`);
      assert.ok(resolveUltVoiceUrl(line.file).endsWith(line.file));
    }
  }

  assert.equal(pickUltVoiceLine('p', cursor), null, 'Pawn has no Ultimate voice line');
  assert.equal(getUltVoiceFiles(['k', 'k']).length, 2, 'getUltVoiceFiles deduplicates piece types');
  assert.equal(getUltVoiceFiles().length, 10, 'all 10 Ultimate voice clips listed');

  // Headless Node safety for SFX voice playback & preloading
  assert.doesNotThrow(() => sfx.preloadDuelAudio(['k', 'q']));
  assert.doesNotThrow(() => sfx.playUltVoice('audio/ult/king-1.mp3'));
  assert.doesNotThrow(() => sfx.stopUltVoice());
});

test('Modern anime ability SFX catalog covers every piece, files exist on disk, and headless playback is safe', () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const allKeys = Object.keys(ABILITY_SFX_FILES);
  assert.equal(allKeys.length, 26, 'all 26 modern anime ability SFX clips registered');

  for (const [key, relFile] of Object.entries(ABILITY_SFX_FILES)) {
    const fullPath = path.join(rootDir, 'public', relFile);
    assert.ok(fs.existsSync(fullPath), `ability SFX missing on disk (${key}): ${fullPath}`);
    assert.ok(fs.statSync(fullPath).size > 4000, `ability SFX unexpectedly small (${key}): ${fullPath}`);
    assert.ok(resolveAbilitySfxUrl(relFile).endsWith(relFile));
  }

  for (const type of ['p', 'n', 'b', 'r', 'q', 'k']) {
    const pieceFiles = getAbilitySfxFiles([type]);
    assert.ok(pieceFiles.length >= 2, `piece ${type} has preloaded ability SFX`);
    for (const k of PIECE_ABILITY_SFX_KEYS[type]) {
      assert.ok(ABILITY_SFX_FILES[k], `piece ${type} references valid SFX key ${k}`);
    }
  }

  // Headless Node safety for all upgraded ability SFX methods
  assert.doesNotThrow(() => {
    sfx.preloadAbilitySfx(['p', 'n', 'b', 'r', 'q', 'k']);
    sfx.playUltReady();
    sfx.playUltCutInSting();
    sfx.playDash();
    sfx.playPromotionSurge();
    sfx.playLeap();
    sfx.playLeapLand();
    sfx.playJoustCharge();
    sfx.playJoustHit();
    sfx.playStampedeRelease();
    sfx.playBlink();
    sfx.playPrismThrow();
    sfx.playPrismAnchor();
    sfx.playPrismZap();
    sfx.playPrismShatter(true);
    sfx.playUltBishopCharge();
    sfx.playUltBishopFire();
    sfx.playFortify();
    sfx.playWallShatter();
    sfx.playMortarLaunch();
    sfx.playMortarBlast();
    sfx.playOrbitalImpact();
    sfx.playUltRook();
    sfx.playGrenadeThrow();
    sfx.playOmniStep();
    sfx.playUltQueen();
    sfx.playRoyalGuard();
    sfx.playRoyalShatter(true);
    sfx.playRoyalDecree();
    sfx.playUltKingCharge();
    sfx.playNovaZap();
    sfx.playUltKingBlast();
  });
});

test('Real weapon & King laser blaster SFX catalog covers all 6 pieces, files exist on disk, and headless playback is safe', () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const allKeys = Object.keys(WEAPON_SFX_FILES);
  assert.equal(allKeys.length, 12, 'all 12 real weapon & laser blaster SFX clips registered');

  for (const [key, relFile] of Object.entries(WEAPON_SFX_FILES)) {
    const fullPath = path.join(rootDir, 'public', relFile);
    assert.ok(fs.existsSync(fullPath), `weapon SFX missing on disk (${key}): ${fullPath}`);
    assert.ok(fs.statSync(fullPath).size > 4000, `weapon SFX unexpectedly small (${key}): ${fullPath}`);
    assert.ok(resolveWeaponSfxUrl(relFile).endsWith(relFile));
  }

  for (const type of ['p', 'n', 'b', 'r', 'q', 'k']) {
    const pieceFiles = getWeaponSfxFiles([type]);
    assert.ok(pieceFiles.length >= 2, `piece ${type} has preloaded weapon & reload SFX`);
    for (const k of PIECE_WEAPON_SFX_KEYS[type]) {
      assert.ok(WEAPON_SFX_FILES[k], `piece ${type} references valid weapon SFX key ${k}`);
    }
    const reloadKey = PIECE_RELOAD_SFX_KEY[type];
    assert.ok(WEAPON_SFX_FILES[reloadKey], `piece ${type} has valid reload SFX key ${reloadKey}`);
  }

  assert.equal(getWeaponSfxFiles().length, 12, 'getWeaponSfxFiles() returns all 12 unique clips');
  assert.equal(getWeaponSfxFiles(['k', 'k']).length, 4, 'getWeaponSfxFiles deduplicates piece types');

  // Headless Node safety for all real weapon SFX playback methods
  assert.doesNotThrow(() => {
    sfx.preloadWeaponSfx(['p', 'n', 'b', 'r', 'q', 'k']);
    sfx.playPistol();
    sfx.playShotgun();
    sfx.playSniper();
    sfx.playRocket();
    sfx.playExplosion();
    sfx.playMinigun();
    sfx.playPlasmaCharge();
    sfx.stopPlasmaCharge();
    sfx.playPlasmaFire();
    for (const type of ['p', 'n', 'b', 'r', 'q', 'k']) {
      sfx.playReload(type);
    }
    sfx.playReload();
  });
});
