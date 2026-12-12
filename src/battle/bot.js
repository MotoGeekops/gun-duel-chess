/**
 * Tactical Environment-Aware Duel Bot AI
 * - Anchors onto static chess pieces and friendly shield walls as real FPS cover
 * - Strict muzzle & projectile-radius clearance checks so bots NEVER blast their own cover piece
 * - Wide, clean peek-shoot-duck rhythm (peeks fully clear before charging/firing, ducks on cooldown/reload)
 * - Anti-cover-hugging breakout so strafing left-and-right cannot trap a bot hugging one piece
 * - Smooth multi-angle local obstacle steering & enemy shield-wall flanking
 * - Maintains realistic human-beatable reaction delays and aim imperfection
 */

import {
  ROOM_HALF_X,
  ROOM_HALF_Z,
  rayIntersectsRoom,
  getNearestLaunchPad
} from './roomCollision.js';

function segmentHitsShieldWall(x1, z1, x2, z2, wall) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.01) return false;
  const steps = Math.max(4, Math.ceil(len / 0.4));
  const cos = Math.cos(-wall.yaw);
  const sin = Math.sin(-wall.yaw);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const px = x1 + dx * t;
    const pz = z1 + dz * t;
    const rx = px - wall.x;
    const rz = pz - wall.z;
    const lx = rx * cos + rz * sin;
    const lz = -rx * sin + rz * cos;
    if (Math.abs(lx) <= wall.halfWidth + 0.15 && Math.abs(lz) <= wall.halfDepth + 0.25) {
      return true;
    }
  }
  return false;
}

export class DuelBotAI {
  constructor() {
    this.strafeDir = Math.random() < 0.5 ? 1 : -1;
    this.strafeTimer = 1.1;
    this.peekSide = Math.random() < 0.5 ? 1 : -1;
    this.peekSideTimer = 2.4;

    this.aimNoiseAngle = (Math.random() - 0.5) * 0.30;
    this.targetAimNoiseAngle = this.aimNoiseAngle;
    this.aimNoiseTimer = 0.25;

    // Opening grace window at start of fighting phase
    this.fightElapsed = 0;
    this.openingMoveDelay = 0.42;
    this.openingFireDelay = 0.85;

    // Line-of-sight acquisition reaction delay (randomized 0.30-0.45s)
    this.reactionDelay = this._rollReactionDelay();
    this.hadLineOfSight = false;
    this.losReactionTimer = 0;

    // Lagged target tracking so a strafing player isn't tracked perfectly
    this.trackedX = null;
    this.trackedZ = null;

    // Small human trigger cadence hesitation for semi-auto weapons
    this.triggerHesitation = 0;
    this._lastAmmo = null;

    // Tactical state: damage awareness, sticky cover anchor, anti-hug & physical stuck detector
    this._lastHp = null;
    this.underFireTimer = 0;
    this.coverAnchor = null;
    this.coverRefreshTimer = 0;
    this.coverStallTimer = 0;
    this.breakoutTimer = 0;
    this.ignoredCoverSq = null;
    this.ignoredCoverTimer = 0;
    this._stuckSampleX = null;
    this._stuckSampleZ = null;
    this._stuckSampleTimer = 0;
    this._wasTryingToMove = false;
    this.tacticalState = 'engage'; // 'hide' | 'peek' | 'reposition' | 'engage'
  }

  _rollReactionDelay() {
    return 0.30 + Math.random() * 0.15;
  }

  /**
   * Compute control input `{ moveX, moveZ, aimAngle, fire, ability, ability2, ult }` for `bot` fighting `target`.
   */
  computeInput(bot, target, obstacles, projectiles, dt, shieldWalls = []) {
    this.fightElapsed += dt;

    // Detect taking damage so the bot reacts smartly by ducking into cover or popping abilities
    if (this._lastHp !== null && bot.hp < this._lastHp) {
      this.underFireTimer = 0.95;
    }
    this._lastHp = bot.hp;
    if (this.underFireTimer > 0) {
      this.underFireTimer = Math.max(0, this.underFireTimer - dt);
    }

    if (this.breakoutTimer > 0) {
      this.breakoutTimer = Math.max(0, this.breakoutTimer - dt);
    }
    if (this.ignoredCoverTimer > 0) {
      this.ignoredCoverTimer = Math.max(0, this.ignoredCoverTimer - dt);
      if (this.ignoredCoverTimer === 0) this.ignoredCoverSq = null;
    }

    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeDir = -this.strafeDir;
      this.strafeTimer = 0.85 + Math.random() * 1.25;
    }

    this.peekSideTimer -= dt;
    if (this.peekSideTimer <= 0) {
      this.peekSide = -this.peekSide;
      this.peekSideTimer = 1.9 + Math.random() * 1.8;
    }

    // Track semi-auto shots to add a slight human trigger pause after fireCooldown ends
    if (this._lastAmmo !== null && bot.ammo < this._lastAmmo) {
      if (bot.config.spinUp === 0 && bot.config.chargeTime === 0) {
        this.triggerHesitation = 0.06 + Math.random() * 0.11;
      }
      this.coverStallTimer = 0;
    }
    this._lastAmmo = bot.ammo;
    if (bot.fireCooldown <= 0 && this.triggerHesitation > 0) {
      this.triggerHesitation = Math.max(0, this.triggerHesitation - dt);
    }

    // Lagged target tracking so fast lateral strafing can still dodge shots
    if (this.trackedX === null || this.trackedZ === null) {
      this.trackedX = target.x;
      this.trackedZ = target.z;
    } else {
      const trackK = 1 - Math.exp(-5.4 * dt);
      this.trackedX += (target.x - this.trackedX) * trackK;
      this.trackedZ += (target.z - this.trackedZ) * trackK;
    }

    // Physical stuck detector: if the bot was trying to move for ~0.45s without making progress,
    // immediately break off cover, blacklist that cover piece, and flank around!
    if (this._stuckSampleX === null) {
      this._stuckSampleX = bot.x;
      this._stuckSampleZ = bot.z;
      this._stuckSampleTimer = 0;
    } else if (this._wasTryingToMove && this.fightElapsed >= this.openingMoveDelay + 0.25) {
      this._stuckSampleTimer += dt;
      if (this._stuckSampleTimer >= 0.45) {
        const moved = Math.hypot(bot.x - this._stuckSampleX, bot.z - this._stuckSampleZ);
        if (moved < 0.35) {
          if (this.coverAnchor) {
            this.ignoredCoverSq = this.coverAnchor.sq;
            this.ignoredCoverTimer = 3.2;
            this.coverAnchor = null;
          }
          this.breakoutTimer = Math.max(this.breakoutTimer, 2.0);
          this.strafeDir = -this.strafeDir;
          this.peekSide = -this.peekSide;
        }
        this._stuckSampleX = bot.x;
        this._stuckSampleZ = bot.z;
        this._stuckSampleTimer = 0;
      }
    } else {
      this._stuckSampleX = bot.x;
      this._stuckSampleZ = bot.z;
      this._stuckSampleTimer = 0;
    }

    const dx = target.x - bot.x;
    const dz = target.z - bot.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const dirX = dx / dist;
    const dirZ = dz / dist;
    const perpX = -dirZ * this.strafeDir;
    const perpZ = dirX * this.strafeDir;

    // 1. Strict 2D cover LOS + 3D room geometry LOS (coffee table edge, mug, furniture!) + muzzle clearance
    const pierce = bot.config.pierce || 0;
    const centerLos = this._hasLineOfSight(bot.x, bot.z, target.x, target.z, obstacles, pierce, 0.14);
    const enemyWallBlocking = this._isBlockedByEnemyWall(bot, target, shieldWalls);
    const roomLosClear = this._has3DRoomLineOfSight(bot, target);
    const lineClear = centerLos && !enemyWallBlocking && roomLosClear;

    // Extra projectile + gun-barrel clearance check for actual shooting
    const shotClear = lineClear && this._hasMuzzleClearance(bot, target, obstacles, pierce);
    const enemyHasLosOnBot = roomLosClear && this._hasLineOfSight(target.x, target.z, bot.x, bot.z, obstacles, 0, 0.12);

    // Apply reactionDelay whenever the bot newly acquires line of sight
    if (lineClear && !this.hadLineOfSight) {
      this.reactionDelay = this._rollReactionDelay();
      this.losReactionTimer = this.reactionDelay;
    } else if (!lineClear) {
      this.losReactionTimer = 0;
    } else if (this.losReactionTimer > 0) {
      this.losReactionTimer = Math.max(0, this.losReactionTimer - dt);
    }
    this.hadLineOfSight = lineClear;

    // Aim jitter: tighter when peeking steadily from cover, wider when moving fast in the open
    this.aimNoiseTimer -= dt;
    if (this.aimNoiseTimer <= 0) {
      const spreadScale = this.tacticalState === 'peek' ? 0.24 : 0.34;
      this.targetAimNoiseAngle = (Math.random() - 0.5) * spreadScale;
      this.aimNoiseTimer = 0.22 + Math.random() * 0.24;
    }
    this.aimNoiseAngle += (this.targetAimNoiseAngle - this.aimNoiseAngle) * Math.min(1, dt * 9.0);

    const canMove = this.fightElapsed >= this.openingMoveDelay;
    const canAttack = this.fightElapsed >= this.openingFireDelay;

    // Anti-cover-hugging detector: if bot is ready to shoot but stuck behind cover without a clear shot,
    // break off the cover piece and push an aggressive flank so left-right juking cannot trap it!
    if (canAttack && bot.reloadTimer <= 0 && bot.fireCooldown <= 0.1) {
      if (!shotClear && this.coverAnchor) {
        this.coverStallTimer += dt;
        if (this.coverStallTimer > 1.35) {
          this.ignoredCoverSq = this.coverAnchor.sq;
          this.ignoredCoverTimer = 2.6;
          this.coverAnchor = null;
          this.breakoutTimer = 1.65;
          this.coverStallTimer = 0;
          this.strafeDir = -this.strafeDir;
        }
      } else {
        this.coverStallTimer = Math.max(0, this.coverStallTimer - dt * 1.5);
      }
    } else {
      this.coverStallTimer = Math.max(0, this.coverStallTimer - dt * 0.8);
    }

    // Check for threatening incoming enemy projectiles (rockets, plasma, grenades)
    let dodgeX = 0;
    let dodgeZ = 0;
    let imminentThreat = false;
    if (canMove) {
      for (let i = 0; i < projectiles.length; i++) {
        const p = projectiles[i];
        if (!p.active || p.owner === bot) continue;
        const toBotX = bot.x - p.x;
        const toBotZ = bot.z - p.z;
        const pDist = Math.hypot(toBotX, toBotZ);
        if (p.isGrenade) {
          if (pDist < 3.6) {
            const awayLen = pDist || 1;
            dodgeX += (toBotX / awayLen) * 2.4;
            dodgeZ += (toBotZ / awayLen) * 2.4;
            imminentThreat = true;
          }
          continue;
        }
        if (pDist > 7.5) continue;
        const pSpeed = Math.hypot(p.vx, p.vz) || 1;
        const pDirX = p.vx / pSpeed;
        const pDirZ = p.vz / pSpeed;
        const along = toBotX * pDirX + toBotZ * pDirZ;
        if (along > 0 && along < 7.0) {
          const cross = toBotX * pDirZ - toBotZ * pDirX;
          if (Math.abs(cross) < bot.radius + p.radius + 1.0) {
            const sign = cross >= 0 ? 1 : -1;
            dodgeX += pDirZ * sign * 2.2;
            dodgeZ += -pDirX * sign * 2.2;
            if (along < 4.0) imminentThreat = true;
          }
        }
      }
    }

    // Periodically evaluate the best environmental cover anchor (chess piece or friendly shield wall)
    this.coverRefreshTimer -= dt;
    if (this.coverRefreshTimer <= 0) {
      this.coverRefreshTimer = 0.42;
      this.coverAnchor = this.breakoutTimer > 0
        ? null
        : this._selectBestCover(bot, target, obstacles, shieldWalls);
    }

    let moveX = 0;
    let moveZ = 0;

    if (canMove) {
      const hpRatio = bot.hp / Math.max(1, bot.maxHp);
      const isSlowWeapon = bot.config.fireRate >= 0.75; // Knight shotgun, Bishop sniper, Rook rocket, King plasma
      // Don't duck while actively charging plasma — finish the clean peeked shot first!
      const onLongCooldown = isSlowWeapon && bot.fireCooldown > 0.30 && !bot.charging;
      const hurtUnderFire = this.underFireTimer > 0 && hpRatio < 0.58 && (bot.fireCooldown > 0.16 || bot.reloadTimer > 0);
      const wantHide =
        this.breakoutTimer <= 0 &&
        (bot.reloadTimer > 0 ||
          onLongCooldown ||
          hurtUnderFire ||
          (hpRatio < 0.32 && bot.fireCooldown > 0.18));

      const coverPlan = this.coverAnchor
        ? this._computeCoverPoints(this.coverAnchor, bot, target, obstacles)
        : null;

      if (coverPlan && wantHide) {
        // Duck cleanly into the shadow behind our chosen chess piece / shield wall
        this.tacticalState = 'hide';
        const hx = coverPlan.hideX - bot.x;
        const hz = coverPlan.hideZ - bot.z;
        const hDist = Math.hypot(hx, hz);
        if (hDist > 0.24) {
          moveX = hx / hDist;
          moveZ = hz / hDist;
        }
      } else if (coverPlan && this.breakoutTimer <= 0 && (coverPlan.distToHide < 4.4 || bot.type === 'b' || bot.type === 'r')) {
        // Peek WIDE around the cleanest flank side of our cover anchor until muzzle is completely clear!
        const peekPt = this._chooseBestPeekPoint(coverPlan, bot, target, obstacles, shieldWalls, pierce);
        if (peekPt) {
          this.tacticalState = 'peek';
          const px = peekPt.x - bot.x;
          const pz = peekPt.z - bot.z;
          const pDist = Math.hypot(px, pz);
          if (pDist > 0.28) {
            moveX = px / pDist;
            moveZ = pz / pDist;
          } else if (!shotClear) {
            // Still slightly clipped by the cover piece -> step wider laterally away from the cover center!
            const outX = bot.x - coverPlan.anchor.x;
            const outZ = bot.z - coverPlan.anchor.z;
            const oLen = Math.hypot(outX, outZ) || 1;
            moveX = (outX / oLen) * 0.7 + perpX * 0.7;
            moveZ = (outZ / oLen) * 0.7 + perpZ * 0.7;
          } else {
            // Subtle micro-strafe at the wide peek edge
            moveX = perpX * 0.45;
            moveZ = perpZ * 0.45;
          }
        }
      }

      // Open-field engagement, breakout push, or cover-to-cover reposition
      if (moveX === 0 && moveZ === 0) {
        const pref = bot.config.preferredRange;
        if (this.breakoutTimer <= 0 && coverPlan && (!lineClear || Math.abs(dist - pref) > 2.6)) {
          this.tacticalState = 'reposition';
          const tx = coverPlan.hideX - bot.x;
          const tz = coverPlan.hideZ - bot.z;
          const tDist = Math.hypot(tx, tz);
          if (tDist > 0.35) {
            moveX = tx / tDist;
            moveZ = tz / tDist;
          }
        } else {
          this.tacticalState = 'engage';
          if (!shotClear || enemyWallBlocking) {
            // Flank wide around obstacles or enemy shield wall to get a completely unobstructed shot
            moveX = dirX * 0.42 + perpX * 1.05;
            moveZ = dirZ * 0.42 + perpZ * 1.05;
          } else if (dist > pref + 1.5) {
            moveX = dirX * 0.78 + perpX * 0.58;
            moveZ = dirZ * 0.78 + perpZ * 0.58;
          } else if (dist < pref - 1.5) {
            moveX = -dirX * 0.65 + perpX * 0.75;
            moveZ = -dirZ * 0.65 + perpZ * 0.75;
          } else {
            moveX = perpX;
            moveZ = perpZ;
          }
        }
      }

      // Elevation-aware pursuit: handle targets on a different elevation (coffee table vs living room floor)
      const botY = bot.y || 0;
      const targetY = target.y || 0;
      const elevDiff = botY - targetY; // > 0 means bot is higher (e.g. on table while player is on the floor)

      if (targetY - botY > 5.0 && (!shotClear || dist > 16)) {
        // Target is up on the coffee table while bot is down on the living room floor ->
        // run onto the nearest glowing launch pad and get flung back up onto the table!
        const pad = getNearestLaunchPad(bot.x, bot.z);
        const rx = pad.x - bot.x;
        const rz = pad.z - bot.z;
        const rLen = Math.hypot(rx, rz) || 1;
        moveX = rx / rLen;
        moveZ = rz / rLen;
        this.coverAnchor = null;
        this.tacticalState = 'reposition';
      } else if (elevDiff > 1.3 && (!roomLosClear || dist > 7.0)) {
        // Target is BELOW the bot (peeking up at the table ledge, or down on the floor):
        // abandon mid-table cover and aggressively push over the ledge to flush them out!
        this.coverAnchor = null;
        const gx = target.x - bot.x;
        const gz = target.z - bot.z;
        const gLen = Math.hypot(gx, gz) || 1;
        moveX = (gx / gLen) * 0.92 + perpX * 0.25;
        moveZ = (gz / gLen) * 0.92 + perpZ * 0.25;
        this.tacticalState = 'engage';
      }

      // Blend projectile dodging & living-room wall avoidance
      moveX += dodgeX;
      moveZ += dodgeZ;
      const marginX = ROOM_HALF_X - 2.6;
      const marginZ = ROOM_HALF_Z - 2.6;
      if (bot.x > marginX) moveX -= 1.3;
      if (bot.x < -marginX) moveX += 1.3;
      if (bot.z > marginZ) moveZ -= 1.3;
      if (bot.z < -marginZ) moveZ += 1.3;

      // Normalize and smoothly steer around nearby chess piece obstacles
      const mLen = Math.hypot(moveX, moveZ);
      if (mLen > 0.01) {
        const steered = this._steerAroundObstacles(
          bot,
          moveX / mLen,
          moveZ / mLen,
          obstacles,
          this.tacticalState === 'hide' ? this.coverAnchor : null
        );
        moveX = steered.x;
        moveZ = steered.z;
      }
    }

    // Aim toward lagged perceived target position with light lead + realistic noise
    const leadFactor = Math.min(0.14, dist / (bot.config.projSpeed * 3.5));
    const aimTargetX = this.trackedX + target.vx * leadFactor * 0.25;
    const aimTargetZ = this.trackedZ + target.vz * leadFactor * 0.25;
    const baseAim = Math.atan2(aimTargetX - bot.x, aimTargetZ - bot.z);
    const aimAngle = baseAim + this.aimNoiseAngle;

    // Splash shot is ONLY allowed if the obstacle blocking the shot is right beside the ENEMY
    // (within splashRadius of the target) AND safely far (>= 2.4u) from the bot's own face!
    const canSafeSplashHit =
      bot.config.splashRadius > 0 &&
      dist < 9.5 &&
      !enemyWallBlocking &&
      this._canSafelySplashTargetCover(bot, target, obstacles, bot.config.splashRadius);

    // Decide whether to fire (never shooting straight into our own cover piece!)
    const reactedToLos = !lineClear || this.losReactionTimer <= 0;
    const maxEngageRange = bot.type === 'n' ? 12.0 : 65.0;
    const shouldFire =
      canAttack &&
      reactedToLos &&
      this.triggerHesitation <= 0 &&
      (shotClear || canSafeSplashHit) &&
      dist < maxEngageRange &&
      bot.reloadTimer <= 0;

    // Smarter piece-specific ability decisions (never during opening grace window)
    let ability = false;
    if (canAttack && bot.abilityCooldown <= 0) {
      const hpRatio = bot.hp / Math.max(1, bot.maxHp);
      if (bot.type === 'p' && (imminentThreat || (this.underFireTimer > 0 && hpRatio < 0.72))) {
        ability = true;
      } else if (bot.type === 'n' && dist >= 3.0 && dist <= 8.0) {
        ability = true;
      } else if (bot.type === 'b' && (dist < 4.8 || imminentThreat || (this.underFireTimer > 0 && enemyHasLosOnBot && hpRatio < 0.6))) {
        ability = true;
      } else if (bot.type === 'r' && shotClear && dist < 10.5 && (hpRatio < 0.88 || this.underFireTimer > 0)) {
        ability = true;
      } else if (bot.type === 'q' && dist < 9.5 && dist > 2.2 && (!shotClear || hpRatio < 0.85)) {
        ability = true;
      } else if (bot.type === 'k' && ((this.underFireTimer > 0 && hpRatio < 0.84) || hpRatio < 0.68 || imminentThreat)) {
        ability = true;
      }
    }

    // Tactical ability (slot 1) & Ultimate (slot 2) — piece-specific tactics, never during the opening
    const kit = this._decideKitAbilities(bot, target, {
      canAttack, dist, baseAim, lineClear, shotClear, centerLos, roomLosClear, enemyWallBlocking, imminentThreat
    });
    if (kit.ult || kit.ability2) ability = false;

    this._wasTryingToMove = canMove && Math.hypot(moveX, moveZ) > 0.2;

    return {
      moveX,
      moveZ,
      aimAngle,
      fire: shouldFire,
      ability,
      ability2: kit.ability2,
      ult: kit.ult
    };
  }

  /**
   * Piece-specific decisions for the tactical ability (slot 1) and the Ultimate (slot 2).
   * Returns `{ ability2, ult }`. Cooldown fields that are missing count as "not ready".
   */
  _decideKitAbilities(bot, target, ctx) {
    const out = { ability2: false, ult: false };
    if (!ctx.canAttack || !target || target.hp <= 0) return out;
    const a2Ready = typeof bot.ability2Cooldown === 'number' && bot.ability2Cooldown <= 0 && Boolean(bot.config.abilities?.[1]);
    const ultReady = typeof bot.ultCooldown === 'number' && bot.ultCooldown <= 0 && Boolean(bot.config.abilities?.[2]?.isUlt);
    if (!a2Ready && !ultReady) return out;
    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    const targetHpRatio = target.hp / Math.max(1, target.maxHp || target.hp);
    const dist = ctx.dist;
    let facing = Math.abs((bot.yaw ?? ctx.baseAim) - ctx.baseAim);
    facing = Math.abs(((facing + Math.PI) % (Math.PI * 2)) - Math.PI);
    const pressured = this.underFireTimer > 0;

    switch (bot.type) {
      case 'p':
        // Promotion Surge: commit to a trade when out of ammo / the enemy is weakened
        if (a2Ready && ctx.shotClear && dist < 15 &&
            (bot.reloadTimer > 0 || bot.ammo <= 2 || targetHpRatio < 0.5 || (pressured && hpRatio < 0.65))) out.ability2 = true;
        break;
      case 'n':
        // Stampede: lined-up target in crest range; Iron Joust: close gap-closer when facing the target
        if (ultReady && ctx.roomLosClear && !ctx.enemyWallBlocking && dist >= 2.5 && dist <= 12.5 && facing < 0.2) out.ult = true;
        else if (a2Ready && ctx.lineClear && dist >= 2.0 && dist <= 6.0 && facing < 0.22) out.ability2 = true;
        break;
      case 'b':
        // Astral Rail pierces cover: punish a target hiding behind wood (or a weakened one) at range
        if (ultReady && ctx.roomLosClear && !ctx.enemyWallBlocking && dist >= 5 && bot.reloadTimer <= 0 &&
            facing < 0.15 && (!ctx.centerLos || targetHpRatio < 0.6 || hpRatio < 0.5)) out.ult = true;
        // Prism Snare: zone a closing or pressuring enemy
        else if (a2Ready && ctx.lineClear && dist >= 2.5 && dist <= 13 && (dist < 8 || pressured)) out.ability2 = true;
        break;
      case 'r':
        // Bastion: armor up when pressured or to finish a weakened target at range
        if (ultReady && dist >= 4 && dist <= 16 && (hpRatio < 0.75 || pressured || targetHpRatio < 0.6)) out.ult = true;
        // Siege Mortar: lob over the cover the target is hiding behind
        else if (a2Ready && dist >= 5 && dist <= 15 && (!ctx.shotClear || targetHpRatio < 0.5)) out.ability2 = true;
        break;
      case 'q':
        // Monarch Overdrive: unload when there's a clean lane
        if (ultReady && ctx.shotClear && dist < 12) out.ult = true;
        // Omni-Step: dodge incoming fire / threats
        else if (a2Ready && (ctx.imminentThreat || (pressured && hpRatio < 0.8))) out.ability2 = true;
        break;
      case 'k':
        // Supernova: lined-up singularity that eats cover on the way
        if (ultReady && ctx.roomLosClear && !ctx.enemyWallBlocking && dist >= 4 && dist <= 14 && facing < 0.2) out.ult = true;
        // Royal Decree: shove away close attackers or vaporize incoming projectiles
        else if (a2Ready && (dist < 4.3 || ctx.imminentThreat)) out.ability2 = true;
        break;
      default:
        break;
    }
    return out;
  }

  /**
   * True 3D raycast against living-room geometry (coffee table ledge, giant mug, books, sofa)
   * so bots NEVER try to shoot through the coffee table when a player peeks over its edge from the floor!
   */
  _has3DRoomLineOfSight(bot, target) {
    const oy = (bot.y || 0) + 0.92;
    const ty = (target.y || 0) + (target.height || 1.45) * 0.55;
    const dx = target.x - bot.x;
    const dy = ty - oy;
    const dz = target.z - bot.z;
    const dist3D = Math.hypot(dx, dy, dz);
    if (dist3D < 0.2) return true;
    const rHit = rayIntersectsRoom(bot.x, oy, bot.z, dx / dist3D, dy / dist3D, dz / dist3D, dist3D - 0.55);
    return rHit === null;
  }

  _isBlockedByEnemyWall(bot, target, shieldWalls) {
    if (!shieldWalls || shieldWalls.length === 0) return false;
    for (let i = 0; i < shieldWalls.length; i++) {
      const w = shieldWalls[i];
      if (w.owner === bot) continue;
      if (segmentHitsShieldWall(bot.x, bot.z, target.x, target.z, w)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Check whether a ray from (x1, z1) to (x2, z2) is clear of static cover obstacles.
   */
  _hasLineOfSight(x1, z1, x2, z2, obstacles, allowedPierces = 0, padding = 0.14) {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 0.001) return true;

    let hits = 0;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const t = Math.max(0, Math.min(1, ((o.x - x1) * dx + (o.z - z1) * dz) / lenSq));
      const px = x1 + t * dx;
      const pz = z1 + t * dz;
      const distSq = (o.x - px) ** 2 + (o.z - pz) ** 2;
      if (distSq < (o.radius + padding) ** 2) {
        hits++;
        if (hits > allowedPierces) return false;
      }
    }
    return true;
  }

  /**
   * Verify that the bot's actual 3rd-person weapon barrel & projectile radius will clear all cover pieces!
   * Prevents Kings/Rooks from blasting plasma orbs or rockets into the pawn they are peeking around.
   */
  _hasMuzzleClearance(bot, target, obstacles, allowedPierces = 0) {
    if (!obstacles || obstacles.length === 0) return true;
    const projR = bot.config.projRadius || 0.1;
    // Wide clearance accounts for projectile radius + slight bot aim jitter
    const clearPad = Math.max(0.22, projR + 0.18);

    // 1. Center-to-target wide check
    if (!this._hasLineOfSight(bot.x, bot.z, target.x, target.z, obstacles, allowedPierces, clearPad)) {
      return false;
    }

    // 2. Approximate 3rd-person right-hand weapon muzzle position (x=+0.36 right of bot facing)
    const dx = target.x - bot.x;
    const dz = target.z - bot.z;
    const dLen = Math.hypot(dx, dz) || 1;
    const fwdX = dx / dLen;
    const fwdZ = dz / dLen;
    const rightX = -fwdZ;
    const rightZ = fwdX;
    const muzzleX = bot.x + fwdX * 0.35 + rightX * 0.36;
    const muzzleZ = bot.z + fwdZ * 0.35 + rightZ * 0.36;

    return this._hasLineOfSight(muzzleX, muzzleZ, target.x, target.z, obstacles, allowedPierces, projR + 0.10);
  }

  /**
   * For explosive weapons (Rook rocket / King plasma), only fire into cover if the FIRST obstacle hit
   * is actually close enough to the ENEMY to catch them in splash damage — never right in front of the bot!
   */
  _canSafelySplashTargetCover(bot, target, obstacles, splashRadius) {
    if (!obstacles || obstacles.length === 0) return false;
    const dx = target.x - bot.x;
    const dz = target.z - bot.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.1) return false;
    const lenSq = len * len;
    const projR = bot.config.projRadius || 0.22;

    let firstHit = null;
    let firstT = Infinity;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const t = Math.max(0, Math.min(1, ((o.x - bot.x) * dx + (o.z - bot.z) * dz) / lenSq));
      const px = bot.x + t * dx;
      const pz = bot.z + t * dz;
      const distSq = (o.x - px) ** 2 + (o.z - pz) ** 2;
      if (distSq < (o.radius + projR + 0.12) ** 2 && t < firstT) {
        firstT = t;
        firstHit = { o, px, pz };
      }
    }

    if (!firstHit) return false;
    const distFromBot = Math.hypot(firstHit.px - bot.x, firstHit.pz - bot.z);
    const distFromTarget = Math.hypot(firstHit.px - target.x, firstHit.pz - target.z);
    // Must be well clear of the bot (at least 2.4u away) AND close enough to splash the target!
    return distFromBot >= 2.4 && distFromTarget <= splashRadius + 0.25;
  }

  _isPointClear(x, z, radius, obstacles, ignoreObstacle = null) {
    const boundX = ROOM_HALF_X - radius - 1.8;
    const boundZ = ROOM_HALF_Z - radius - 1.8;
    if (Math.abs(x) > boundX || Math.abs(z) > boundZ) return false;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o === ignoreObstacle) continue;
      const minDist = radius + o.radius + 0.12;
      if ((x - o.x) ** 2 + (z - o.z) ** 2 < minDist * minDist) {
        return false;
      }
    }
    return true;
  }

  /**
   * Compute the hide spot directly behind a cover anchor and WIDE left/right peek spots clear of the cover.
   */
  _computeCoverPoints(anchor, bot, target, obstacles) {
    const adx = anchor.x - target.x;
    const adz = anchor.z - target.z;
    const aLen = Math.hypot(adx, adz) || 1;
    const awayX = adx / aLen;
    const awayZ = adz / aLen;
    const sideX = -awayZ;
    const sideZ = awayX;

    const standOff = anchor.radius + bot.radius + 0.42;
    const hideX = anchor.x + awayX * standOff;
    const hideZ = anchor.z + awayZ * standOff;
    if (!this._isPointClear(hideX, hideZ, bot.radius, obstacles, anchor.isWall ? null : anchor)) {
      return null;
    }

    // Wide lateral peek offset so wide projectiles (Plasma / Rockets) and 3rd-person barrels clear cleanly!
    const extraClear = (bot.config.projRadius || 0.1) + 0.88;
    const peekLateral = anchor.radius + bot.radius + extraClear;
    const peekLeft = {
      x: anchor.x + awayX * (standOff * 0.35) + sideX * peekLateral,
      z: anchor.z + awayZ * (standOff * 0.35) + sideZ * peekLateral
    };
    const peekRight = {
      x: anchor.x + awayX * (standOff * 0.35) - sideX * peekLateral,
      z: anchor.z + awayZ * (standOff * 0.35) - sideZ * peekLateral
    };

    const leftClear = this._isPointClear(peekLeft.x, peekLeft.z, bot.radius, obstacles, anchor.isWall ? null : anchor);
    const rightClear = this._isPointClear(peekRight.x, peekRight.z, bot.radius, obstacles, anchor.isWall ? null : anchor);

    return {
      anchor,
      hideX,
      hideZ,
      distToHide: Math.hypot(hideX - bot.x, hideZ - bot.z),
      peekLeft: leftClear ? peekLeft : null,
      peekRight: rightClear ? peekRight : null
    };
  }

  _chooseBestPeekPoint(coverPlan, bot, target, obstacles, shieldWalls, pierce) {
    const candidates = this.peekSide >= 0
      ? [coverPlan.peekLeft, coverPlan.peekRight]
      : [coverPlan.peekRight, coverPlan.peekLeft];

    const pad = Math.max(0.24, (bot.config.projRadius || 0.1) + 0.18);
    // Prefer whichever peek flank actually opens a clean muzzle-clear line of sight to the target
    for (const pt of candidates) {
      if (!pt) continue;
      if (this._hasLineOfSight(pt.x, pt.z, target.x, target.z, obstacles, pierce, pad)) {
        const wallBlocked = shieldWalls && shieldWalls.some((w) => segmentHitsShieldWall(pt.x, pt.z, target.x, target.z, w));
        if (!wallBlocked) return pt;
      }
    }
    return candidates.find(Boolean) || null;
  }

  /**
   * Score all static chess pieces & friendly shield walls to pick the smartest tactical cover anchor.
   */
  _selectBestCover(bot, target, obstacles, shieldWalls = []) {
    let best = null;
    let bestScore = -Infinity;
    const pref = bot.config.preferredRange;
    const pad = Math.max(0.24, (bot.config.projRadius || 0.1) + 0.18);

    const evalAnchor = (anchor, bonus = 0) => {
      if (this.ignoredCoverSq !== null && anchor.sq === this.ignoredCoverSq) return;
      const plan = this._computeCoverPoints(anchor, bot, target, obstacles);
      if (!plan) return;
      if (!plan.peekLeft && !plan.peekRight) return;

      const distBot = plan.distToHide;
      if (distBot > 9.5) return;

      const distToTarget = Math.hypot(plan.hideX - target.x, plan.hideZ - target.z);
      const rangeError = Math.abs(distToTarget - pref);

      const hasCleanPeek =
        (plan.peekLeft && this._hasLineOfSight(plan.peekLeft.x, plan.peekLeft.z, target.x, target.z, obstacles, bot.config.pierce || 0, pad)) ||
        (plan.peekRight && this._hasLineOfSight(plan.peekRight.x, plan.peekRight.z, target.x, target.z, obstacles, bot.config.pierce || 0, pad));

      const sticky = this.coverAnchor && this.coverAnchor.sq === anchor.sq ? 1.4 : 0;

      const score =
        bonus +
        sticky +
        (hasCleanPeek ? 3.5 : 0) -
        distBot * 1.15 -
        rangeError * 0.72;

      if (score > bestScore) {
        bestScore = score;
        best = anchor;
      }
    };

    for (let i = 0; i < obstacles.length; i++) {
      evalAnchor(obstacles[i], 0);
    }

    // Friendly Rook Fortify shield walls are prime tactical cover!
    if (shieldWalls) {
      for (let i = 0; i < shieldWalls.length; i++) {
        const w = shieldWalls[i];
        if (w.owner !== bot || w.timer < 0.8) continue;
        evalAnchor({ sq: -100 - i, x: w.x, z: w.z, radius: 0.72, isWall: true }, 4.5);
      }
    }

    return best;
  }

  /**
   * Local feeler steering so bots curve cleanly around static chess piece obstacles instead of colliding face-first.
   */
  _steerAroundObstacles(bot, dirX, dirZ, obstacles, ignoreAnchor = null) {
    if (!obstacles || obstacles.length === 0) return { x: dirX, z: dirZ };

    const isDirectionClear = (ux, uz) => {
      for (const dist of [0.65, 1.35]) {
        const sx = bot.x + ux * dist;
        const sz = bot.z + uz * dist;
        if (Math.abs(sx) > ROOM_HALF_X - bot.radius - 1.6 || Math.abs(sz) > ROOM_HALF_Z - bot.radius - 1.6) {
          return false;
        }
        for (let i = 0; i < obstacles.length; i++) {
          const o = obstacles[i];
          if (o === ignoreAnchor) continue;
          const minDist = bot.radius + o.radius + 0.12;
          if ((sx - o.x) ** 2 + (sz - o.z) ** 2 < minDist * minDist) {
            return false;
          }
        }
      }
      return true;
    };

    if (isDirectionClear(dirX, dirZ)) {
      return { x: dirX, z: dirZ };
    }

    const baseAngle = Math.atan2(dirX, dirZ);
    const offsets = [0.48, -0.48, 0.96, -0.96, 1.45, -1.45, 2.0, -2.0];
    for (let i = 0; i < offsets.length; i++) {
      const a = baseAngle + offsets[i];
      const ux = Math.sin(a);
      const uz = Math.cos(a);
      if (isDirectionClear(ux, uz)) {
        return { x: ux, z: uz };
      }
    }

    return { x: dirX, z: dirZ };
  }
}
