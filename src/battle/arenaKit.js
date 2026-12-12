/**
 * Multi-ability kits for the duel arena: tactical abilities (slot 1, Q / U) and Ultimates
 * (slot 2, F/X / O) for every piece. Installed onto DuelArena.prototype (mixin) so the core arena
 * file keeps its structure; every method below runs with `this` = the DuelArena instance.
 *
 * Gameplay entities (stampede crests, prism totems, siege zones, supernova orbs) are pre-allocated
 * pools built once in `_initKitState()`. VFX are pooled inside VFXSystem; nothing here allocates
 * Three.js objects after init (per-fighter glint meshes are built once in `_initFighterKit`).
 *
 * Every ability follows the 3-beat structure: Anticipation → Impact → Follow-through.
 */

import * as THREE from 'three';
import {
  clamp,
  compute3DAimDirection,
  clampPitch,
  pointHitsCapsule,
  pointHitsCylinder,
  rayIntersectsCapsule,
  rayIntersectsCylinder,
  rayIntersectsShieldWall
} from './physics.js';
import {
  ROOM_HALF_X,
  ROOM_HALF_Z,
  getSupportHeightAt,
  rayIntersectsRoom,
  resolveRoomHorizontalCollisions
} from './roomCollision.js';
import { getTeamColors, RING_MODE } from './vfx.js';
import { createGlintMaterial } from './vfxPrimitives.js';
import { sfx } from '../audio/sfx.js';
import { pickUltVoiceLine } from '../audio/ultVoices.js';

/** Balance numbers for every kit ability (single source of truth; mirrored in weapons.js descs). */
export const KIT = Object.freeze({
  // Pawn – Promotion Surge
  SURGE_DURATION: 3.5, SURGE_RATE_MULT: 0.72, SURGE_SPEED_MULT: 1.18, SURGE_DAMAGE_BONUS: 2, SURGE_BONUS_AMMO: 2,
  // Knight – Iron Joust
  JOUST_BRACE: 0.14, JOUST_TIME: 0.38, JOUST_SPEED: 16.5, JOUST_DAMAGE: 22, JOUST_KNOCKBACK: 11, JOUST_LIFT: 4.2,
  JOUST_COVER: 90, JOUST_DAMAGE_TAKEN: 0.5,
  // Knight – Stampede Cataclysm
  STAMPEDE_WINDUP: 0.45, STAMPEDE_SPEED: 23, STAMPEDE_RANGE: 14.5, STAMPEDE_COVER: 60, STAMPEDE_YAWS: [-0.24, 0, 0.24],
  STAMPEDE_FIRST: 26, STAMPEDE_EXTRA: 16, STAMPEDE_CAP: 42, STAMPEDE_KNOCKBACK: 9.5, STAMPEDE_LIFT: 5,
  BERSERK_TIME: 3.0, BERSERK_SPEED: 1.2,
  // Bishop – Prism Snare
  PRISM_SPEED: 22, PRISM_GRAVITY: 6, PRISM_FLIGHT: 1.2, PRISM_ENEMY_ANCHOR: 1.2, PRISM_LIFE: 5, PRISM_RADIUS: 2.8,
  PRISM_HP: 25, PRISM_ZAP: 14, PRISM_SLOW: 0.58,
  // Bishop – Astral Rail
  RAIL_CHARGE: 0.65, RAIL_MOVE: 0.45, RAIL_DAMAGE: 58, RAIL_DAMPENED: 22, RAIL_WALL_CRACK: 0.85,
  // Rook – Siege Mortar
  MORTAR_HSPEED: 13.5, MORTAR_GRAVITY: 22, MORTAR_RADIUS: 3.2, MORTAR_DAMAGE: 20, MORTAR_KNOCKBACK: 9.5,
  MORTAR_COVER: 65, MORTAR_SLOW_TIME: 1.2, MORTAR_SLOW: 0.72,
  // Rook – Bastion Overdrive
  BASTION_LOCK: 0.45, BASTION_RADIUS: 4.5, BASTION_MIN: 3.5, BASTION_MAX: 16, BASTION_ARMOR: 40, BASTION_ARMOR_TIME: 3.5,
  BASTION_SHELLS: 5, BASTION_SPAN: 1.8, BASTION_DROP_H: 22, BASTION_FALL_SPEED: 44, BASTION_TELEGRAPH: 0.48,
  BASTION_SPLASH: 2.15, BASTION_DAMAGE: 22, BASTION_COVER: 50,
  // Queen – Omni-Step
  OMNI_TIME: 0.30, OMNI_SPEED: 15.5, OMNI_HOP: 0.65, OMNI_AMMO: 10, OMNI_FAN: [-0.08, 0, 0.08], OMNI_FAN_DAMAGE: 4,
  // Queen – Monarch Overdrive
  OVERDRIVE_IGNITE: 0.35, OVERDRIVE_TIME: 4.5, OVERDRIVE_RATE: 0.74, OVERDRIVE_SPREAD: 0.048, OVERDRIVE_MOVE: 0.85,
  OVERDRIVE_MICRO_EVERY: 5, OVERDRIVE_MICRO_RADIUS: 1.15, OVERDRIVE_MICRO_DAMAGE: 6,
  // King – Royal Decree
  DECREE_CHARGE: 0.16, DECREE_RADIUS: 4.8, DECREE_DAMAGE: 18, DECREE_KNOCKBACK: 13, DECREE_LIFT: 3.2,
  DECREE_SLOW_TIME: 0.85, DECREE_SLOW: 0.65,
  // King – Checkmate Supernova
  NOVA_CHARGE: 0.55, NOVA_SPEED: 13.5, NOVA_RADIUS: 0.52, NOVA_LIFE: 3.2, NOVA_ZAP_INTERVAL: 0.4, NOVA_ZAP_RANGE: 3.6,
  NOVA_ZAP_DAMAGE: 6, NOVA_COVER: 180, NOVA_BLAST_RADIUS: 4.2, NOVA_BLAST_DAMAGE: 48, NOVA_KNOCKBACK: 12
});

const CREST_POOL = 6;
const TOTEM_POOL = 2;
const ZONE_POOL = 2;
const NOVA_POOL = 2;

const KNIGHT_AMBER = 0xffa64d;
const BISHOP_CYAN = 0x7df9ff;
const BISHOP_VIOLET = 0xb48cff;
const ROOK_EMBER = 0xff6a3a;
const QUEEN_GOLD = 0xffd060;
const KING_GOLD = 0xffd060;

const PIECE_NAMES = { p: 'PAWN', n: 'KNIGHT', b: 'BISHOP', r: 'ROOK', q: 'QUEEN', k: 'KING' };

const _scratchMuzzle = new THREE.Vector3();
const _aim = { x: 0, y: 0, z: 1 };

function setAimFromYawPitch(out, yaw, pitch) {
  const cp = Math.cos(pitch);
  out.x = Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = Math.cos(yaw) * cp;
  return out;
}

const KitMethods = {
  // ===========================================================================
  // Init / reset / dispose
  // ===========================================================================
  _initKitState() {
    this._crests = [];
    for (let i = 0; i < CREST_POOL; i++) {
      this._crests.push({
        active: false, owner: null, x: 0, y: 0, z: 0, yaw: 0, dirX: 0, dirZ: 1, dist: 0, hitEnemy: false,
        hitObs: new Set(), gallop: 0, hoof: 0, vfx: null
      });
    }
    this._totems = [];
    for (let i = 0; i < TOTEM_POOL; i++) {
      this._totems.push({
        active: false, owner: null, x: 0, y: 0, z: 0, life: 0, hp: 0, zapped: false, pulse: 0, tether: 0,
        shimmer: 0, snaring: false, vfx: null
      });
    }
    this._zones = [];
    for (let i = 0; i < ZONE_POOL; i++) {
      this._zones.push({
        active: false, owner: null, x: 0, y: 0, z: 0, lock: 0, strikesLeft: 0, strikeTimer: 0, idx: 0
      });
    }
    this._novas = [];
    for (let i = 0; i < NOVA_POOL; i++) {
      this._novas.push({
        active: false, owner: null, launched: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0,
        zapTimer: 0, hitObs: new Set(), vfx: null, scale: 0
      });
    }
    this._glintGeo = new THREE.PlaneGeometry(1, 1);
    this._ultCallout = null;
    this._ultCalloutSeq = 0;
    this._fanHits = [];
    this._lastMicroSfxAt = -1;
    this._blastScratch = { knockback: 0, lift: 0, cover: 0, slowTime: 0, slowMult: 1, minFalloff: 0.45 };
  },

  _initFighterKit(f) {
    const kit = f.config.abilities || [];
    const a1 = kit[1] || null;
    const ult = kit[2] && kit[2].isUlt ? kit[2] : null;
    f.kit = kit;
    f.hasUlt = Boolean(ult);
    f.ability2Cooldown = a1 ? a1.initialCooldown || 0 : 0;
    f.ultCooldown = ult ? ult.initialCooldown : 0;
    f.ultReadyFlash = 0;
    f.shieldKind = null;
    // Statuses
    f.kbX = 0;
    f.kbZ = 0;
    f.slowTimer = 0;
    f.slowMult = 1;
    f.prismSlowTimer = 0;
    f.kitVX = 0;
    f.kitVZ = 0;
    f.aura = null;
    f.auraKind = null;
    f.halo = null;
    // Pawn
    f.surgeTimer = 0;
    f.surgeTrail = 0;
    // Knight
    f.joustBrace = 0;
    f.joustTimer = 0;
    f.joustDirX = 0;
    f.joustDirZ = 1;
    f.joustWake = 0;
    f.joustHitObs = new Set();
    f.joustCrest = null;
    f.stampedeWindup = 0;
    f.stampedeDealt = 0;
    f.berserkTimer = 0;
    f.berserkTrail = 0;
    // Bishop
    f.railCharge = 0;
    f.railRig = null;
    f.railSpark = 0;
    f.laserTele = 0;
    f.losCheckTimer = 0;
    f.losClear = false;
    f.glint = null;
    // Rook
    f.bastionLock = 0;
    // Queen
    f.omniTimer = 0;
    f.omniDirX = 0;
    f.omniDirZ = 1;
    f.omniRibbonL = -1;
    f.omniRibbonR = -1;
    f.overdriveCharge = 0;
    f.overdriveTimer = 0;
    f.overdriveShots = 0;
    f.overdriveTrail = 0;
    // King
    f.decreeCharge = 0;
    f.novaCharge = 0;
    f.novaSlot = null;
    f.novaMote = 0;

    if (f.type === 'b' && f.weapon.laserMesh) {
      const lm = f.weapon.laserMesh;
      f.laserBaseHex = lm.material.color.getHex();
      f.laserBaseOpacity = lm.material.opacity;
      const glintMat = createGlintMaterial(0x9efaff);
      const glint = new THREE.Mesh(this._glintGeo, glintMat);
      glint.position.set(lm.position.x - 0.07, lm.position.y + 0.035, lm.position.z - 0.32);
      glint.scale.setScalar(1.15);
      glint.renderOrder = 6;
      glint.frustumCulled = false;
      glint.visible = false;
      f.weapon.group.add(glint);
      f.glint = glint;
    }
  },

  _disposeFighterKit(f) {
    if (f.glint) {
      f.glint.parent?.remove(f.glint);
      f.glint.material.dispose();
      f.glint = null;
    }
    if (f.weapon && f.weapon.laserMesh && f.laserBaseHex !== undefined) {
      f.weapon.laserMesh.scale.set(1, 1, 1);
    }
  },

  _resetKitState() {
    for (const c of this._crests) {
      c.active = false;
      c.owner = null;
      c.vfx = null;
    }
    for (const t of this._totems) {
      t.active = false;
      t.owner = null;
      t.vfx = null;
    }
    for (const z of this._zones) {
      z.active = false;
      z.owner = null;
    }
    for (const n of this._novas) {
      n.active = false;
      n.owner = null;
      n.vfx = null;
    }
    this._ultCallout = null;
  },

  _disposeKitState() {
    if (this._glintGeo) this._glintGeo.dispose();
  },

  // ===========================================================================
  // Shared helpers
  // ===========================================================================
  _opponentOf(f) {
    return f === this.attacker ? this.defender : this.attacker;
  },

  /** True while a kit / movement ability owns the fighter (blocks other ability casts). */
  _kitBusy(f) {
    return f.leapChargeTimer > 0 || f.leapTimer > 0 || f.dashTimer > 0 || f.joustBrace > 0 || f.joustTimer > 0 ||
      f.stampedeWindup > 0 || f.railCharge > 0 || f.decreeCharge > 0 || f.novaCharge > 0 ||
      f.overdriveCharge > 0 || f.bastionLock > 0 || f.omniTimer > 0;
  },

  /** True while a cast prevents normal weapon fire (anticipation windows). */
  _kitBlocksFire(f) {
    return f.joustBrace > 0 || f.joustTimer > 0 || f.stampedeWindup > 0 || f.railCharge > 0 ||
      f.decreeCharge > 0 || f.novaCharge > 0 || f.overdriveCharge > 0 || f.bastionLock > 0;
  },

  _kitSpeedMult(f, input) {
    let m = 1;
    if (f.surgeTimer > 0) m *= KIT.SURGE_SPEED_MULT;
    if (f.berserkTimer > 0) m *= KIT.BERSERK_SPEED;
    if (f.slowTimer > 0) m *= f.slowMult;
    if (f.prismSlowTimer > 0) m *= KIT.PRISM_SLOW;
    if (f.railCharge > 0) m *= KIT.RAIL_MOVE;
    if (f.novaCharge > 0) m *= 0.3;
    if (f.bastionLock > 0) m *= 0.6;
    if (f.overdriveTimer > 0 && input && input.fire) m *= KIT.OVERDRIVE_MOVE;
    return m;
  },

  _fireRateMult(f) {
    let m = 1;
    if (f.surgeTimer > 0) m *= KIT.SURGE_RATE_MULT;
    if (f.overdriveTimer > 0) m *= KIT.OVERDRIVE_RATE;
    return m;
  },

  _shotDamage(f) {
    return f.config.damage + (f.surgeTimer > 0 ? KIT.SURGE_DAMAGE_BONUS : 0);
  },

  _shotSpread(f) {
    const cfg = f.config;
    if (f.overdriveTimer > 0) return Math.min(cfg.spread, KIT.OVERDRIVE_SPREAD);
    if (f.scoped && cfg.scopedSpread != null) return cfg.scopedSpread;
    return cfg.spread;
  },

  /** Non-allocating world-space 3rd-person muzzle position. */
  _muzzleWorld(f, out) {
    f.root.position.set(f.x, f.y, f.z);
    f.root.rotation.y = f.yaw;
    f.root.updateMatrixWorld(true);
    out.copy(f.weapon.muzzleOffset);
    f.weapon.group.localToWorld(out);
    return out;
  },

  /**
   * Cast aim: humans use the exact crosshair (yaw + pitch); bots aim from their (smoothed) yaw
   * with a pitch toward the opponent's chest. Writes into `out` and returns it.
   */
  _kitAim(f, opponent, out) {
    if (this._isHumanControlled(f)) return setAimFromYawPitch(out, f.yaw, f.pitch);
    let pitch = 0;
    if (opponent && opponent.hp > 0) {
      const d = Math.hypot(opponent.x - f.x, opponent.z - f.z) || 1;
      pitch = Math.atan2(opponent.y + opponent.height * 0.52 - (f.y + f.eyeHeight), d);
    }
    return setAimFromYawPitch(out, f.yaw, clampPitch(pitch));
  },

  /** Caster-side muzzle for cast visuals (FPS barrel tip for humans, 3P muzzle for bots). */
  _kitMuzzle(f, aim, out) {
    if (this._isHumanControlled(f)) {
      const rightX = -Math.cos(f.yaw);
      const rightZ = Math.sin(f.yaw);
      out.set(
        f.x + aim.x * 0.6 + rightX * 0.17,
        f.y + f.eyeHeight + aim.y * 0.6 - 0.12,
        f.z + aim.z * 0.6 + rightZ * 0.17
      );
      return out;
    }
    return this._muzzleWorld(f, out);
  },

  _applyKnockback(target, dirX, dirZ, speed, lift = 0) {
    if (!target || target.hp <= 0 || target.leapTimer > 0 || target.leapChargeTimer > 0) return;
    const len = Math.hypot(dirX, dirZ) || 1;
    target.kbX = (dirX / len) * speed;
    target.kbZ = (dirZ / len) * speed;
    if (lift > 0) {
      target.vy = Math.max(target.vy, lift);
      target.grounded = false;
    }
    // Knockback interrupts a joust or omni-step in progress
    target.joustTimer = 0;
  },

  _applySlow(target, time, mult) {
    if (!target || target.hp <= 0) return;
    if (target.slowTimer <= 0 || mult <= target.slowMult) target.slowMult = mult;
    target.slowTimer = Math.max(target.slowTimer, time);
  },

  /**
   * Generic area damage: fighters (falloff, knockback, lift, slow), cover pieces and Prism totems.
   * Owner is never damaged by their own blast.
   */
  _applyBlastDamage(x, y, z, radius, maxDamage, owner, o) {
    const minF = o.minFalloff ?? 0.45;
    for (let i = 0; i < this.fighters.length; i++) {
      const f = this.fighters[i];
      if (f === owner || f.hp <= 0) continue;
      const d = Math.hypot(f.x - x, (f.y + f.height * 0.4 - y) * 0.65, f.z - z);
      const reach = radius + f.radius;
      if (d > reach) continue;
      const falloff = clamp(1 - (d / reach) * 0.55, minF, 1.0);
      const landed = this._applyDamage(f, Math.round(maxDamage * falloff), f.x, f.y + 0.9, f.z, owner);
      if (!landed) continue;
      if (o.knockback > 0) {
        let kx = f.x - x;
        let kz = f.z - z;
        if (Math.hypot(kx, kz) < 0.05 && owner) {
          kx = f.x - owner.x;
          kz = f.z - owner.z;
        }
        this._applyKnockback(f, kx, kz, o.knockback * (0.55 + 0.45 * falloff), o.lift || 0);
      }
      if (o.slowTime > 0) this._applySlow(f, o.slowTime, o.slowMult);
    }
    if (o.cover > 0) {
      for (let i = this.obstacles.length - 1; i >= 0; i--) {
        const ob = this.obstacles[i];
        if (!ob) continue;
        const cylH = ob.height ?? 1.65;
        const dx = ob.x - x;
        const dz = ob.z - z;
        const horiz = Math.hypot(dx, dz);
        const vert = y < 0 ? -y : y > cylH ? y - cylH : 0;
        const gap = Math.hypot(Math.max(0, horiz - ob.radius), vert);
        if (gap > radius * 0.9) continue;
        const falloff = clamp(1 - (gap / radius) * 0.55, 0.45, 1.0);
        const inv = horiz > 1e-4 ? 1 / horiz : 0;
        this._impactDir.x = dx * inv;
        this._impactDir.y = 0.35;
        this._impactDir.z = dz * inv;
        this._damageBoardObstacle(ob, o.cover * falloff, inv > 0 ? this._impactDir : null, null);
      }
    }
    this._damageTotemsInRadius(x, y, z, radius, maxDamage, owner);
  },

  _blastOpts(knockback, lift, cover, slowTime = 0, slowMult = 1, minFalloff = 0.45) {
    const o = this._blastScratch;
    o.knockback = knockback;
    o.lift = lift;
    o.cover = cover;
    o.slowTime = slowTime;
    o.slowMult = slowMult;
    o.minFalloff = minFalloff;
    return o;
  },

  _killProjectile(p) {
    p.active = false;
    p.mesh.visible = false;
    p.tracer.visible = false;
    p.halo.visible = false;
    p.kind = null;
  },

  _pushUltCallout(f, ult) {
    this._ultCalloutSeq++;
    if (!this._ultVoiceCursor) this._ultVoiceCursor = {};
    const voice = pickUltVoiceLine(f.type, this._ultVoiceCursor);
    const sideLabel = f.color === 'w' ? 'WHITE' : 'BLACK';
    const pieceName = PIECE_NAMES[f.type];
    const ultName = voice ? voice.ultName : ult.name.toUpperCase();
    this._ultCallout = {
      seq: this._ultCalloutSeq,
      color: f.color,
      type: f.type,
      icon: ult.icon,
      sideLabel,
      pieceName,
      ultName,
      ultTag: voice ? voice.ultTag : 'ULTIMATE ART',
      theme: voice ? voice.theme : 'king',
      accent: voice ? voice.accent : '#e8c26a',
      accent2: voice ? voice.accent2 : '#ff9138',
      enLine: voice ? voice.en : ultName,
      jpLine: voice ? voice.jp : '',
      romaji: voice ? voice.romaji : '',
      isHuman: this._isHumanControlled(f),
      text: `${sideLabel} ${pieceName} · ${ultName}`
    };
    return voice;
  },

  _setAura(f, kind, colorHex, color2Hex, radius, seed = 0) {
    if (f.aura) this.vfx.releaseAura(f.aura);
    f.aura = this.vfx.acquireAura(colorHex, color2Hex, radius, seed);
    f.auraKind = f.aura ? kind : null;
  },

  _clearAura(f, kind) {
    if (f.aura && (!kind || f.auraKind === kind)) {
      this.vfx.releaseAura(f.aura);
      f.aura = null;
      f.auraKind = null;
    }
  },

  // ===========================================================================
  // Per-frame timers (start of _updateFighter)
  // ===========================================================================
  _tickKitTimers(f, dt) {
    if (f.ability2Cooldown > 0) f.ability2Cooldown = Math.max(0, f.ability2Cooldown - dt);
    if (f.ultCooldown > 0) {
      f.ultCooldown = Math.max(0, f.ultCooldown - dt);
      if (f.ultCooldown === 0 && f.hasUlt) {
        f.ultReadyFlash = 1.6;
        if (this._isHumanControlled(f)) {
          sfx.playUltReady();
          this._pulseFighterFX(f, { bloom: 0.2, flash: 0.06, flashColor: 0xffd060 });
        }
      }
    }
    if (f.ultReadyFlash > 0) f.ultReadyFlash = Math.max(0, f.ultReadyFlash - dt);
    if (f.slowTimer > 0) {
      f.slowTimer = Math.max(0, f.slowTimer - dt);
      if (f.slowTimer === 0) f.slowMult = 1;
    }
    if (f.prismSlowTimer > 0) f.prismSlowTimer = Math.max(0, f.prismSlowTimer - dt);
    if (f.kbX !== 0 || f.kbZ !== 0) {
      const k = Math.exp(-dt * (f.grounded ? 7.5 : 2.5));
      f.kbX *= k;
      f.kbZ *= k;
      if (Math.abs(f.kbX) + Math.abs(f.kbZ) < 0.08) {
        f.kbX = 0;
        f.kbZ = 0;
      }
    }

    // PAWN – Promotion Surge running
    if (f.surgeTimer > 0) {
      f.surgeTimer = Math.max(0, f.surgeTimer - dt);
      f.surgeTrail -= dt;
      if (f.surgeTrail <= 0) {
        f.surgeTrail = 0.07;
        this.vfx.spawnSurgeTrail(f.x, f.y, f.z, f.color);
      }
      if (f.surgeTimer === 0) {
        this.vfx.spawnSurgeEnd(f.x, f.y, f.z, f.color);
        this._clearAura(f, 'surge');
        if (this._isHumanControlled(f)) sfx.playPowerDown();
      }
    }

    // KNIGHT – Berserk Stride after Stampede
    if (f.berserkTimer > 0) {
      f.berserkTimer = Math.max(0, f.berserkTimer - dt);
      f.berserkTrail -= dt;
      if (f.berserkTrail <= 0) {
        f.berserkTrail = 0.09;
        this.vfx.spawnSparks(f.x, f.y + 0.2, f.z, KNIGHT_AMBER, 2, 1.8, { gravity: -1.2, scale: 0.55, life: 0.4 });
      }
      if (f.berserkTimer === 0) {
        this._clearAura(f, 'berserk');
        if (this._isHumanControlled(f)) sfx.playPowerDown();
      }
    }

    // QUEEN – Monarch Overdrive running: bottomless mag, instant spin
    if (f.overdriveTimer > 0) {
      f.overdriveTimer = Math.max(0, f.overdriveTimer - dt);
      f.ammo = f.config.ammo;
      f.reloadTimer = 0;
      f.spinUpProgress = 1;
      if (f.overdriveTimer === 0) {
        const mz = this._muzzleWorld(f, _scratchMuzzle);
        this.vfx.spawnOverdriveVent(mz.x, mz.y, mz.z);
        this._clearAura(f, 'overdrive');
        if (f.halo) {
          this.vfx.releaseHalo(f.halo);
          f.halo = null;
        }
        sfx.playOverdriveVent();
      }
    }
  },

  // ===========================================================================
  // Casting (input → ability)
  // ===========================================================================
  _tryUseAbility2(f, input, opponent) {
    const a = f.kit[1];
    if (!a || f.ability2Cooldown > 0 || this._kitBusy(f)) return false;
    f.ability2Cooldown = a.cooldown;
    this.banter.onAbility(f);
    const vm = this._getViewmodelForFighter(f);
    const team = getTeamColors(f.color);

    if (f.type === 'p') {
      // PROMOTION SURGE — anticipation: kneel & crown flash; impact: instant overcharged reload
      f.reloadTimer = 0;
      f.ammo = Math.max(f.ammo, f.config.ammo + KIT.SURGE_BONUS_AMMO);
      f.surgeTimer = KIT.SURGE_DURATION;
      f.surgeTrail = 0;
      this.vfx.spawnSurgeCast(f.x, f.y, f.z, f.height, f.color);
      this._setAura(f, 'surge', QUEEN_GOLD, team.primary, 0.95, 0.2);
      sfx.playPromotionSurge();
      if (vm) vm.triggerAbilityAnim('surge', 0.5);
      this._pulseFighterFX(f, { bloom: 0.42, flash: 0.12, flashColor: 0xffd060, chromatic: 0.006 });
      this._addFighterTrauma(f, 0.16);
      f.fovKick = 5;
    } else if (f.type === 'n') {
      // IRON JOUST — 0.14s brace, then a lance rush along the facing direction
      f.joustBrace = KIT.JOUST_BRACE;
      f.joustTimer = 0;
      f.joustDirX = Math.sin(f.yaw);
      f.joustDirZ = Math.cos(f.yaw);
      f.joustHitObs.clear();
      this.vfx.spawnJoustCharge(f.x, f.y, f.z, f.yaw, f.color);
      sfx.playJoustCharge();
      if (vm) vm.triggerAbilityAnim('joustCharge', KIT.JOUST_BRACE + 0.04);
      f.fovKick = -4;
    } else if (f.type === 'b') {
      // PRISM SNARE — arcane crystal lobbed along the crosshair, anchors into a snare totem
      const aim = this._kitAim(f, opponent, _aim);
      const m = this._kitMuzzle(f, aim, _scratchMuzzle);
      const p = this._spawnProjectile({
        owner: f, x: m.x, y: m.y, z: m.z,
        vx: aim.x * KIT.PRISM_SPEED, vy: aim.y * KIT.PRISM_SPEED + 1.2, vz: aim.z * KIT.PRISM_SPEED,
        radius: 0.16, damage: 0, splashRadius: 0.01, color: BISHOP_CYAN, life: KIT.PRISM_FLIGHT, tracerLen: 1.6,
        modelKind: 'plasma'
      });
      if (p) {
        p.kind = 'prism';
        p.halo.visible = true;
        p.haloMat.color.setHex(BISHOP_VIOLET).multiplyScalar(1.9);
        p.haloMat.opacity = 0.8;
      }
      sfx.playPrismThrow();
      if (vm) vm.triggerAbilityAnim('prism', 0.36);
      this._pulseFighterFX(f, { bloom: 0.2, chromatic: 0.005 });
      this._addFighterTrauma(f, 0.08);
    } else if (f.type === 'r') {
      // SIEGE MORTAR — high-arc shell, landing ring telegraph + predicted arc
      const aim = this._kitAim(f, opponent, _aim);
      const m = this._kitMuzzle(f, aim, _scratchMuzzle);
      const hx = Math.sin(f.yaw);
      const hz = Math.cos(f.yaw);
      let vy;
      if (this._isHumanControlled(f) || !opponent || opponent.hp <= 0) {
        vy = clamp(aim.y * 8 + 9.2, 6.5, 13.5);
      } else {
        // Bot: ballistic solve for the opponent's position at the fixed horizontal speed
        const d = Math.max(2, Math.hypot(opponent.x - m.x, opponent.z - m.z));
        const t = d / KIT.MORTAR_HSPEED;
        vy = clamp((opponent.y - m.y) / t + 0.5 * KIT.MORTAR_GRAVITY * t, 6.5, 13.5);
      }
      const vx = hx * KIT.MORTAR_HSPEED;
      const vz = hz * KIT.MORTAR_HSPEED;
      const p = this._spawnProjectile({
        owner: f, x: m.x, y: m.y, z: m.z, vx, vy, vz,
        radius: 0.26, damage: KIT.MORTAR_DAMAGE, splashRadius: KIT.MORTAR_RADIUS, color: 0xff8c42, life: 4.0, tracerLen: 0.6,
        modelKind: 'mortar'
      });
      if (p) {
        p.kind = 'mortar';
        p.tracer.visible = false;
        p.halo.visible = true;
        p.haloMat.color.setHex(0xff7a2e).multiplyScalar(1.8);
        // Predict landing for the ground telegraph (once per cast)
        let sx = m.x;
        let sy = m.y;
        let sz = m.z;
        let svy = vy;
        let tLand = 0;
        const step = 1 / 45;
        for (let i = 0; i < 180; i++) {
          svy -= KIT.MORTAR_GRAVITY * step;
          sx += vx * step;
          sy += svy * step;
          sz += vz * step;
          tLand += step;
          if (svy < 0 && sy <= getSupportHeightAt(sx, sz, sy + 0.3, 0.2, 0.6) + 0.1) break;
        }
        const gy = getSupportHeightAt(sx, sz, sy + 0.5, 0.2, 0.6);
        this.vfx.spawnRingFx(RING_MODE.TELEGRAPH, sx, gy + 0.06, sz, KIT.MORTAR_RADIUS, tLand + 0.05, 0xff8c42, 0xff3b1f);
        this.vfx.spawnArcPreview(m.x, m.y, m.z, vx, vy, vz, KIT.MORTAR_GRAVITY, tLand, 0xffc070, 0xff6a3a, 0.45);
      }
      this.vfx.spawnMortarLaunch(m.x, m.y, m.z, hx, 0.8, hz);
      sfx.playMortarLaunch();
      if (vm) vm.triggerAbilityAnim('mortar', 0.42);
      this._addFighterTrauma(f, 0.24);
      this._pulseFighterFX(f, { bloom: 0.16 });
    } else if (f.type === 'q') {
      // OMNI-STEP — 8-direction combat vault keeping full spin-up
      let dx = input ? input.moveX : 0;
      let dz = input ? input.moveZ : 0;
      if (Math.hypot(dx, dz) < 0.1) {
        dx = -Math.cos(f.yaw); // default: vault to the right
        dz = Math.sin(f.yaw);
      }
      const len = Math.hypot(dx, dz) || 1;
      f.omniDirX = dx / len;
      f.omniDirZ = dz / len;
      f.omniTimer = KIT.OMNI_TIME;
      f.vy = Math.sqrt(2 * 26 * KIT.OMNI_HOP);
      f.grounded = false;
      f.spinUpProgress = 1;
      f.ammo = Math.min(f.config.ammo, f.ammo + KIT.OMNI_AMMO);
      f.reloadTimer = 0;
      const lateral = f.omniDirX * -Math.cos(f.yaw) + f.omniDirZ * Math.sin(f.yaw);
      f.camRoll = -lateral * 0.08;
      f.fovKick = 10;
      this.vfx.spawnOmniStepBurst(f.type, f.color, f.x, f.y, f.z, f.yaw, f.omniDirX, f.omniDirZ, f.height);
      f.omniRibbonL = this.vfx.beginRibbon(0xfff1c8, QUEEN_GOLD, 0.32, 0.4);
      f.omniRibbonR = this.vfx.beginRibbon(0xfff1c8, team.primary, 0.32, 0.4);
      sfx.playOmniStep();
      if (vm) vm.triggerAbilityAnim('omnistep', 0.38);
      if (this._isHumanControlled(f)) {
        this._pulseFighterFX(f, { speedLines: 1.0, speedLinesColor: QUEEN_GOLD, chromatic: 0.008 });
        this._addFighterTrauma(f, 0.16);
      }
    } else if (f.type === 'k') {
      // ROYAL DECREE — 0.16s gathering, then a radial golden wave
      f.decreeCharge = KIT.DECREE_CHARGE;
      this.vfx.spawnDecreeCharge(f.x, f.y, f.z, f.height, f.color);
      sfx.playDecreeCharge();
      if (vm) vm.triggerAbilityAnim('decree', 0.48);
      f.fovKick = -4;
    }
    return true;
  },

  _tryUseUlt(f, input, opponent) {
    const ult = f.kit[2];
    if (!ult || !ult.isUlt || f.ultCooldown > 0 || this._kitBusy(f)) return false;
    f.ultCooldown = ult.cooldown;
    f.ultReadyFlash = 0;
    this.banter.onAbility(f);
    const voice = this._pushUltCallout(f, ult);
    if (voice) {
      sfx.playUltVoice(voice.file, { isLocalPlayer: this._isHumanControlled(f) });
    }
    const vm = this._getViewmodelForFighter(f);
    const team = getTeamColors(f.color);

    if (f.type === 'n') {
      // STAMPEDE CATACLYSM — war-horn wind-up with 3 lane telegraphs
      f.stampedeWindup = KIT.STAMPEDE_WINDUP;
      f.stampedeDealt = 0;
      for (let i = 0; i < 3; i++) {
        const yaw = f.yaw + KIT.STAMPEDE_YAWS[i];
        this.vfx.spawnLaneTelegraph(
          f.x + Math.sin(yaw) * 0.5, f.y + 0.035, f.z + Math.cos(yaw) * 0.5, yaw,
          KIT.STAMPEDE_RANGE, 1.7, KIT.STAMPEDE_WINDUP + 0.7, KNIGHT_AMBER, team.primary
        );
      }
      this.vfx.spawnStampedeWindup(f.x, f.y, f.z, f.yaw, f.height, f.color);
      sfx.playUltKnight();
      if (vm) vm.triggerAbilityAnim('ultKnight', KIT.STAMPEDE_WINDUP + 0.35);
      this._pulseFighterFX(f, { bloom: 0.3, chromatic: 0.008 });
      this._addFighterTrauma(f, 0.2);
      f.fovKick = -6;
    } else if (f.type === 'b') {
      // ASTRAL RAIL — 0.65s telegraphed charge with a cyan targeting laser + converging runes
      f.railCharge = KIT.RAIL_CHARGE;
      f.railSpark = 0;
      f.railRig = this.vfx.acquireRailRig(BISHOP_CYAN, team.primary);
      sfx.playUltBishopCharge();
      if (vm) vm.triggerAbilityAnim('ultBishopCharge', KIT.RAIL_CHARGE);
      this._pulseFighterFX(f, { bloom: 0.22, chromatic: 0.006 });
    } else if (f.type === 'r') {
      // BASTION OVERDRIVE — armor up + siege zone lock along the crosshair
      const aim = this._kitAim(f, opponent, _aim);
      let dist;
      if (this._isHumanControlled(f) || !opponent || opponent.hp <= 0) {
        const eyeY = f.y + f.eyeHeight;
        const hit = rayIntersectsRoom(f.x, eyeY, f.z, aim.x, aim.y, aim.z, KIT.BASTION_MAX + 4);
        dist = hit ? Math.hypot(hit.x - f.x, hit.z - f.z) : KIT.BASTION_MAX * 0.6;
        if (aim.y > -0.02) dist = Math.max(dist, KIT.BASTION_MAX * 0.6);
      } else {
        dist = Math.hypot(opponent.x - f.x, opponent.z - f.z);
      }
      dist = clamp(dist, KIT.BASTION_MIN, KIT.BASTION_MAX);
      const hx = Math.sin(f.yaw);
      const hz = Math.cos(f.yaw);
      let zx = f.x + hx * dist;
      let zz = f.z + hz * dist;
      if (!this._isHumanControlled(f) && opponent && opponent.hp > 0) {
        zx = clamp(opponent.x, f.x - KIT.BASTION_MAX, f.x + KIT.BASTION_MAX);
        zz = clamp(opponent.z, f.z - KIT.BASTION_MAX, f.z + KIT.BASTION_MAX);
      }
      zx = clamp(zx, -ROOM_HALF_X + 1.5, ROOM_HALF_X - 1.5);
      zz = clamp(zz, -ROOM_HALF_Z + 1.5, ROOM_HALF_Z - 1.5);
      const zy = getSupportHeightAt(zx, zz, Math.max(f.y, opponent ? opponent.y : f.y) + 1.5, 0.3, 3.0);
      let zone = null;
      for (const z of this._zones) if (!z.active) { zone = z; break; }
      if (!zone) zone = this._zones[0];
      zone.active = true;
      zone.owner = f;
      zone.x = zx;
      zone.y = zy;
      zone.z = zz;
      zone.lock = KIT.BASTION_LOCK;
      zone.strikesLeft = KIT.BASTION_SHELLS;
      zone.strikeTimer = 0;
      zone.idx = 0;
      f.bastionLock = KIT.BASTION_LOCK;
      // Armor (never clobbers a standing King dome — Rooks don't have one, but stay generic)
      if (f.shieldKind !== 'royal' || f.shieldHp <= 0) {
        f.shieldKind = 'bastion';
        f.shieldHp = Math.max(f.shieldHp, KIT.BASTION_ARMOR);
        f.shieldTimer = KIT.BASTION_ARMOR_TIME;
      }
      this._setAura(f, 'bastion', team.primary, ROOK_EMBER, 1.25, 0.6);
      this.vfx.spawnBastionCast(f.x, f.y, f.z, f.height, f.color);
      this.vfx.spawnSiegeZone(zx, zy, zz, KIT.BASTION_RADIUS, KIT.BASTION_LOCK + KIT.BASTION_SPAN + 0.6, f.color);
      this._spawnDamageNumber(f.x, f.y + 2.3, f.z, `+${KIT.BASTION_ARMOR} ARMOR`, '#ffb070');
      sfx.playUltRook();
      if (vm) vm.triggerAbilityAnim('ultRook', 0.6);
      this._pulseFighterFX(f, { bloom: 0.35, flash: 0.12, flashColor: 0xff8c42, chromatic: 0.008 });
      this._addFighterTrauma(f, 0.3);
    } else if (f.type === 'q') {
      // MONARCH OVERDRIVE — 0.35s ignition, then 4.5s of bullet hell
      f.overdriveCharge = KIT.OVERDRIVE_IGNITE;
      f.overdriveShots = 0;
      f.spinUpProgress = 1;
      this.vfx.spawnOverdriveIgnite(f.x, f.y, f.z, f.height, f.color);
      this._setAura(f, 'overdrive', QUEEN_GOLD, team.primary, 1.15, 0.85);
      if (f.halo) this.vfx.releaseHalo(f.halo);
      f.halo = this.vfx.acquireHalo(f.color === 'w' ? 0xffd060 : 0xff5a6e);
      sfx.playUltQueen();
      if (vm) vm.triggerAbilityAnim('ultQueen', 0.6);
      this._pulseFighterFX(f, { bloom: 0.55, flash: 0.16, flashColor: 0xffd060, chromatic: 0.01 });
      this._addFighterTrauma(f, 0.28);
    } else if (f.type === 'k') {
      // CHECKMATE SUPERNOVA — 0.55s singularity charge in front of the King
      let n = null;
      for (const s of this._novas) if (!s.active) { n = s; break; }
      if (!n) n = this._novas[0];
      n.active = true;
      n.owner = f;
      n.launched = false;
      n.scale = 0.05;
      n.zapTimer = KIT.NOVA_ZAP_INTERVAL;
      n.hitObs.clear();
      if (n.vfx) this.vfx.releaseNova(n.vfx);
      n.vfx = this.vfx.acquireNova(team.accent);
      f.novaSlot = n;
      f.novaCharge = KIT.NOVA_CHARGE;
      f.novaMote = 0;
      this._positionChargingNova(f, n);
      sfx.playUltKingCharge();
      if (vm) vm.triggerAbilityAnim('ultKingCharge', KIT.NOVA_CHARGE);
      this._pulseFighterFX(f, { bloom: 0.3, chromatic: 0.006 });
      f.fovKick = -5;
    }
    return true;
  },

  // ===========================================================================
  // Movement drive (joust / omni-step / wind-ups). Returns true when it owns velocity.
  // ===========================================================================
  _kitDriveMovement(f, opponent, dt) {
    if (f.joustBrace > 0) {
      f.joustBrace = Math.max(0, f.joustBrace - dt);
      f.kitVX = 0;
      f.kitVZ = 0;
      if (f.joustBrace === 0) {
        // Rush begins: lance prow crest + speed lines + FOV punch
        f.joustTimer = KIT.JOUST_TIME;
        f.joustWake = 0;
        const team = getTeamColors(f.color);
        f.joustCrest = this.vfx.acquireCrest(KNIGHT_AMBER, 0xfff1c8, team.primary, 0.58, true);
        const vm = this._getViewmodelForFighter(f);
        if (vm) vm.triggerAbilityAnim('joust', KIT.JOUST_TIME + 0.08);
        f.fovKick = 14;
        this._pulseFighterFX(f, { speedLines: 1.0, speedLinesColor: KNIGHT_AMBER, chromatic: 0.01 });
        this._addFighterTrauma(f, 0.2);
      }
      return true;
    }
    if (f.joustTimer > 0) {
      f.joustTimer = Math.max(0, f.joustTimer - dt);
      f.kitVX = f.joustDirX * KIT.JOUST_SPEED;
      f.kitVZ = f.joustDirZ * KIT.JOUST_SPEED;
      f.fovKick = Math.max(f.fovKick, 10);
      f.joustWake -= dt;
      if (f.joustWake <= 0) {
        f.joustWake = 0.05;
        f.joustSkid = (f.joustSkid || 0) ^ 1;
        this.vfx.spawnJoustWake(f.x, f.y, f.z, f.joustDirX, f.joustDirZ, f.color, f.grounded && f.joustSkid === 1);
        this._pulseFighterFX(f, { speedLines: 0.9, speedLinesColor: KNIGHT_AMBER });
      }
      if (f.joustTimer === 0) this._endJoust(f, false);
      return true;
    }
    if (f.stampedeWindup > 0 || f.decreeCharge > 0) {
      f.kitVX = 0;
      f.kitVZ = 0;
      return true;
    }
    if (f.omniTimer > 0) {
      f.omniTimer = Math.max(0, f.omniTimer - dt);
      f.kitVX = f.omniDirX * KIT.OMNI_SPEED;
      f.kitVZ = f.omniDirZ * KIT.OMNI_SPEED;
      f.spinUpProgress = 1;
      const rx = -f.omniDirZ;
      const rz = f.omniDirX;
      this.vfx.pushRibbonPoint(f.omniRibbonL, f.x + rx * 0.32, f.y + f.height * 0.55, f.z + rz * 0.32);
      this.vfx.pushRibbonPoint(f.omniRibbonR, f.x - rx * 0.32, f.y + f.height * 0.35, f.z - rz * 0.32);
      if (f.omniTimer === 0) {
        this.vfx.endRibbon(f.omniRibbonL);
        this.vfx.endRibbon(f.omniRibbonR);
        f.omniRibbonL = -1;
        f.omniRibbonR = -1;
        this.vfx.spawnOmniLand(f.x, f.y, f.z, f.color);
        this._fireOmniFan(f, opponent);
      }
      return true;
    }
    return false;
  },

  _endJoust(f, collided) {
    f.joustTimer = 0;
    if (f.joustCrest) {
      this.vfx.releaseCrest(f.joustCrest);
      f.joustCrest = null;
    }
    this.vfx.spawnJoustBrake(f.x, f.y, f.z, f.joustDirX, f.joustDirZ);
    if (!collided) sfx.playJoustBrake();
  },

  // ===========================================================================
  // Post-movement per-fighter update: cast progressions, contacts, attached visuals
  // ===========================================================================
  _updateKitFighter(f, opponent, dt, isBot) {
    const team = getTeamColors(f.color);

    // ---- Iron Joust: cover smash + opponent contact during the rush
    if (f.joustTimer > 0) {
      if (f.joustCrest) {
        this.vfx.updateCrest(f.joustCrest, f.x + f.joustDirX * 0.35, f.y + 0.12, f.z + f.joustDirZ * 0.35, f.yaw, 0.95);
      }
      if (f.y > -1.25 && f.y < 2.4) {
        for (let i = this.obstacles.length - 1; i >= 0; i--) {
          const o = this.obstacles[i];
          if (!o || f.joustHitObs.has(o)) continue;
          const cylH = o.height ?? 1.65;
          if (f.y >= cylH - 0.1) continue;
          if (Math.hypot(f.x - o.x, f.z - o.z) <= f.radius + o.radius + 0.14) {
            f.joustHitObs.add(o);
            this._impactDir.x = f.joustDirX;
            this._impactDir.y = 0.2;
            this._impactDir.z = f.joustDirZ;
            this._damageBoardObstacle(o, KIT.JOUST_COVER, this._impactDir, null);
            this.vfx.spawnDirectionalSparks(f.x + f.joustDirX * f.radius, f.y + 0.9, f.z + f.joustDirZ * f.radius,
              0xffe2b8, 12, 7, -f.joustDirX, 0.4, -f.joustDirZ, 0.7, { gravity: 12, scale: 0.8, life: 0.3 });
            this._addFighterTrauma(f, 0.22);
          }
        }
      }
      if (opponent && opponent.hp > 0) {
        const rSum = f.radius + opponent.radius;
        const d = Math.hypot(opponent.x - f.x, opponent.z - f.z);
        const vOverlap = Math.abs(opponent.y - f.y) < Math.max(f.height, opponent.height) * 0.85;
        if (d <= rSum + 0.55 && vOverlap) {
          const ix = f.x + (opponent.x - f.x) * 0.55;
          const iz = f.z + (opponent.z - f.z) * 0.55;
          const iy = Math.max(f.y, opponent.y) + Math.min(f.height, opponent.height) * 0.55;
          const landed = this._applyDamage(opponent, KIT.JOUST_DAMAGE, opponent.x, opponent.y + 0.9, opponent.z, f);
          if (landed) {
            this._applyKnockback(opponent, f.joustDirX, f.joustDirZ, KIT.JOUST_KNOCKBACK, KIT.JOUST_LIFT);
          }
          this.vfx.spawnJoustImpact(ix, iy, iz, f.joustDirX, f.joustDirZ, f.color);
          sfx.playJoustHit();
          this._addTraumaAt(ix, iy, iz, 0.62, 2.5, 14, 0.08);
          this._addFighterTrauma(f, 0.25);
          this._triggerVisualHitStop(0.055, 0.12);
          this._pulseFighterFX(f, { chromatic: 0.009, bloom: 0.35 });
          this._pulseFighterFX(opponent, { chromatic: 0.011, flash: 0.14, flashColor: 0xffa64d });
          f.fovKick = -6;
          // Rebound: Knight stops dead with a small recoil
          f.kbX = -f.joustDirX * 2.5;
          f.kbZ = -f.joustDirZ * 2.5;
          this._endJoust(f, true);
        }
      }
    }

    // ---- Stampede Cataclysm wind-up → crests released
    if (f.stampedeWindup > 0) {
      f.stampedeWindup = Math.max(0, f.stampedeWindup - dt);
      if (f.stampedeWindup === 0) this._releaseStampede(f);
    }

    // ---- Astral Rail charge → fire
    if (f.railCharge > 0) {
      f.railCharge = Math.max(0, f.railCharge - dt);
      const charge = 1 - f.railCharge / KIT.RAIL_CHARGE;
      const aim = this._kitAim(f, opponent, _aim);
      const m = this._kitMuzzle(f, aim, _scratchMuzzle);
      const roomHit = rayIntersectsRoom(m.x, m.y, m.z, aim.x, aim.y, aim.z, 60);
      const len = roomHit ? roomHit.t : 60;
      if (f.railRig) this.vfx.updateRailRig(f.railRig, m.x, m.y, m.z, aim.x, aim.y, aim.z, len, charge);
      f.fovKick = Math.min(f.fovKick, -7 * Math.min(1, charge * 3));
      f.railSpark -= dt;
      if (f.railSpark <= 0) {
        f.railSpark = 0.07;
        this.vfx.spawnRailChargeSpark(m.x + aim.x * 0.3, m.y + aim.y * 0.3, m.z + aim.z * 0.3, aim.x, aim.y, aim.z);
      }
      if (f.railCharge === 0) this._fireAstralRail(f, opponent);
    }

    // ---- Royal Decree gathering → wave
    if (f.decreeCharge > 0) {
      f.decreeCharge = Math.max(0, f.decreeCharge - dt);
      if (f.decreeCharge === 0) this._releaseDecree(f, opponent);
    }

    // ---- Supernova charge → launch
    if (f.novaCharge > 0) {
      f.novaCharge = Math.max(0, f.novaCharge - dt);
      const n = f.novaSlot;
      if (n && n.active && !n.launched) {
        const charge = 1 - f.novaCharge / KIT.NOVA_CHARGE;
        n.scale = 0.08 + 0.36 * charge * charge;
        this._positionChargingNova(f, n);
        this.vfx.updateNova(n.vfx, n.x, n.y, n.z, n.scale, charge, Math.min(1, charge * 3));
        f.novaMote -= dt;
        if (f.novaMote <= 0) {
          f.novaMote = 0.05;
          this.vfx.spawnNovaChargeMotes(n.x, n.y, n.z, f.color);
        }
        if (f.novaCharge === 0) this._launchNova(f, n, opponent);
      } else {
        f.novaCharge = 0;
      }
    }

    // ---- Monarch Overdrive ignition → active
    if (f.overdriveCharge > 0) {
      f.overdriveCharge = Math.max(0, f.overdriveCharge - dt);
      f.spinUpProgress = 1;
      if (f.overdriveCharge === 0) {
        f.overdriveTimer = KIT.OVERDRIVE_TIME;
        f.ammo = f.config.ammo;
        f.reloadTimer = 0;
        this.vfx.spawnCrownFlash(f.x, f.y + f.height + 0.7, f.z, 2.2, 0.6);
        this._pulseFighterFX(f, { bloom: 0.4, chromatic: 0.008 });
        this._addTraumaAt(f.x, f.y + 1, f.z, 0.28, 2, 10, 0);
      }
    }

    // ---- Bastion lock
    if (f.bastionLock > 0) f.bastionLock = Math.max(0, f.bastionLock - dt);

    // ---- Attached visuals: foot aura, crown halo, Bishop glint / tactical laser
    if (f.aura) {
      let intensity = 0.9;
      let scaleMul = 1;
      if (f.auraKind === 'surge') intensity = 0.55 + 0.45 * Math.min(1, f.surgeTimer / 0.6);
      else if (f.auraKind === 'berserk') intensity = 0.4 + 0.5 * Math.min(1, f.berserkTimer / 0.5);
      else if (f.auraKind === 'bastion') {
        intensity = f.shieldKind === 'bastion' && f.shieldHp > 0 ? 0.55 + 0.45 * Math.min(1, f.shieldTimer / 0.5) : 0;
        if (intensity <= 0) this._clearAura(f, 'bastion');
      } else if (f.auraKind === 'overdrive') {
        intensity = f.overdriveCharge > 0 ? 1 : 0.7 + 0.3 * Math.sin(this.vfx.time * 18);
        scaleMul = 1 + 0.05 * Math.sin(this.vfx.time * 9);
      }
      if (f.aura) this.vfx.updateAura(f.aura, f.x, f.y, f.z, intensity, scaleMul);
    }
    if (f.halo) {
      const hi = f.overdriveCharge > 0 ? 1 - f.overdriveCharge / KIT.OVERDRIVE_IGNITE : Math.min(1, f.overdriveTimer / 0.4);
      this.vfx.updateHalo(f.halo, f.x, f.y + f.height + 0.32, f.z, hi);
      f.overdriveTrail -= dt;
      if (f.overdriveTimer > 0 && f.overdriveTrail <= 0) {
        f.overdriveTrail = 0.08;
        this.vfx.spawnSurgeTrail(f.x, f.y + 0.2, f.z, f.color);
      }
    }
    if (f.type === 'b' && f.glint) this._updateBishopTelegraph(f, opponent, dt, isBot);
    void team;
  },

  _positionChargingNova(f, n) {
    // Track the full 3D crosshair (pitch included) and sit far enough out that the 1P near plane never clips the halo.
    const aim = this._kitAim(f, this._opponentOf(f), _aim);
    n.x = f.x + aim.x * 1.55;
    n.y = f.y + f.eyeHeight + aim.y * 1.55 + 0.08;
    n.z = f.z + aim.z * 1.55;
  },

  /** 3P scope glint + tactical laser: readable sniper telegraph for the opponent. */
  _updateBishopTelegraph(f, opponent, dt, isBot) {
    let tele = f.scoped || f.railCharge > 0;
    if (!tele && isBot && opponent && opponent.hp > 0 && f.fireCooldown <= 0.45 && f.reloadTimer <= 0) {
      f.losCheckTimer -= dt;
      if (f.losCheckTimer <= 0) {
        f.losCheckTimer = 0.12;
        f.losClear = this._hasClearShot(f, opponent);
      }
      tele = f.losClear;
    }
    const target = tele ? 1 : 0;
    f.laserTele += (target - f.laserTele) * Math.min(1, dt * (tele ? 16 : 7));
    const t = f.laserTele;
    const lm = f.weapon.laserMesh;
    lm.material.color.setHex(f.laserBaseHex).multiplyScalar(1 + 1.9 * t);
    lm.material.opacity = f.laserBaseOpacity + (0.95 - f.laserBaseOpacity) * t;
    const thick = 1 + 1.6 * t;
    lm.scale.set(thick, thick, 1 + 0.65 * t);
    f.glint.visible = t > 0.02;
    if (f.glint.visible) {
      const u = f.glint.material.uniforms;
      u.uTime.value = this.vfx.time;
      u.uIntensity.value = t * (1.5 + 0.5 * Math.sin(this.vfx.time * 7.5));
    }
  },

  _hasClearShot(f, opp) {
    const ox = f.x;
    const oy = f.y + f.eyeHeight;
    const oz = f.z;
    const tx = opp.x;
    const ty = opp.y + opp.height * 0.55;
    const tz = opp.z;
    const dx = tx - ox;
    const dy = ty - oy;
    const dz = tz - oz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-3) return true;
    const nx = dx / dist;
    const ny = dy / dist;
    const nz = dz / dist;
    if (rayIntersectsRoom(ox, oy, oz, nx, ny, nz, dist)) return false;
    for (let i = 0; i < this.obstacles.length; i++) {
      const o = this.obstacles[i];
      if (rayIntersectsCylinder(ox, oy, oz, nx, ny, nz, o.x, o.z, o.radius, o.height ?? 1.65, dist)) return false;
    }
    for (let i = 0; i < this.shieldWalls.length; i++) {
      const w = this.shieldWalls[i];
      if (w.owner !== f && rayIntersectsShieldWall(ox, oy, oz, nx, ny, nz, w, dist)) return false;
    }
    return true;
  },

  // ===========================================================================
  // Ability resolution
  // ===========================================================================
  _releaseStampede(f) {
    const team = getTeamColors(f.color);
    for (let i = 0; i < 3; i++) {
      let c = null;
      for (const s of this._crests) if (!s.active) { c = s; break; }
      if (!c) break;
      const yaw = f.yaw + KIT.STAMPEDE_YAWS[i];
      c.active = true;
      c.owner = f;
      c.yaw = yaw;
      c.dirX = Math.sin(yaw);
      c.dirZ = Math.cos(yaw);
      c.x = f.x + c.dirX * 0.6;
      c.z = f.z + c.dirZ * 0.6;
      c.y = f.y;
      c.dist = 0;
      c.hitEnemy = false;
      c.hitObs.clear();
      c.gallop = i * 0.025;
      c.hoof = 0.08 + i * 0.04;
      c.vfx = this.vfx.acquireCrest(KNIGHT_AMBER, 0xfff1c8, team.primary, 1.0, true);
    }
    // Knight bonuses: instant reload + Berserk Stride
    f.reloadTimer = 0;
    f.ammo = f.config.ammo;
    f.berserkTimer = KIT.BERSERK_TIME;
    f.berserkTrail = 0;
    this._setAura(f, 'berserk', KNIGHT_AMBER, team.primary, 1.1, 0.4);
    this.vfx.spawnStampedeRelease(f.x, f.y, f.z, f.yaw, f.color);
    sfx.playStampedeRelease();
    this._addTraumaAt(f.x, f.y + 0.5, f.z, 0.85, 2.5, 16, 0.12);
    this._triggerVisualHitStop(0.05, 0.2);
    this._pulseFXAt(f.x, f.z, 12, { bloom: 0.5, chromatic: 0.010, flash: 0.1, flashColor: 0xffa64d }, 0.25);
    f.fovKick = 12;
    const vm = this._getViewmodelForFighter(f);
    if (vm) vm.triggerAbilityAnim('slam', 0.3);
  },

  _fireAstralRail(f, opponent) {
    const aim = this._kitAim(f, opponent, _aim);
    const dx = aim.x;
    const dy = aim.y;
    const dz = aim.z;
    const ox = f.x;
    const oy = f.y + f.eyeHeight;
    const oz = f.z;
    const maxRange = 95;
    const roomHit = rayIntersectsRoom(ox, oy, oz, dx, dy, dz, maxRange);
    const endT = roomHit ? roomHit.t : maxRange;

    // Enemy Fortify wall: absorbs most of the beam (cracks hard) — the only thing that dampens it
    let damage = KIT.RAIL_DAMAGE;
    let wallT = Infinity;
    let wallHit = null;
    let wallRef = null;
    for (let w = 0; w < this.shieldWalls.length; w++) {
      const wall = this.shieldWalls[w];
      if (wall.owner === f) continue;
      const wh = rayIntersectsShieldWall(ox, oy, oz, dx, dy, dz, wall, endT);
      if (wh && wh.t < wallT) {
        wallT = wh.t;
        wallHit = wh;
        wallRef = wall;
      }
    }
    // Resolve the opponent hit first: a wall only dampens the beam if it sits IN FRONT of them.
    const eh = opponent && opponent.hp > 0
      ? rayIntersectsCapsule(ox, oy, oz, dx, dy, dz, opponent.x, opponent.y, opponent.z,
        opponent.radius + 0.1, opponent.height, endT)
      : null;
    if (wallRef) {
      wallRef.crackLevel = Math.min(1, wallRef.crackLevel + KIT.RAIL_WALL_CRACK);
      this._onShieldWallHit(wallRef, wallHit.x, wallHit.y, wallHit.z, wallHit.lx, wallHit.ly, -dx, -dz, true, KIT.RAIL_DAMAGE);
      this.vfx.spawnSparks(wallHit.x, wallHit.y, wallHit.z, BISHOP_CYAN, 16, 7, { gravity: 9, scale: 0.9, life: 0.35 });
      if (!eh || wallT < eh.t) damage = KIT.RAIL_DAMPENED;
    }

    // Obliterate every wooden cover piece along the beam
    this._impactDir.x = dx;
    this._impactDir.y = dy;
    this._impactDir.z = dz;
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      if (!o) continue;
      const ch = rayIntersectsCylinder(ox, oy, oz, dx, dy, dz, o.x, o.z, o.radius, o.height ?? 1.65, endT);
      if (ch) {
        this.vfx.spawnSparks(ch.x, ch.y, ch.z, 0xe8ffff, 10, 6, { gravity: 8, scale: 0.8, life: 0.3 });
        this._damageBoardObstacle(o, 9999, this._impactDir, ch);
      }
    }
    // Enemy Prism totems on the line shatter
    for (let i = 0; i < this._totems.length; i++) {
      const t = this._totems[i];
      if (!t.active || t.owner === f) continue;
      if (rayIntersectsCapsule(ox, oy, oz, dx, dy, dz, t.x, t.y + 0.5, t.z, 0.45, 1.3, endT)) this._endTotem(t, true);
    }

    // Opponent
    if (eh) {
      const landed = this._applyDamage(opponent, damage, eh.x, eh.y, eh.z, f);
      if (landed) this._applyKnockback(opponent, dx, dz, 5.5, 1.5);
      this._pulseFighterFX(opponent, { chromatic: 0.015, flash: 0.22, flashColor: 0xbdfcff, distort: 0.4 });
    }

    // Visual beam from the caster's muzzle to the far end
    const m = this._kitMuzzle(f, aim, _scratchMuzzle);
    const ex = ox + dx * endT;
    const ey = oy + dy * endT;
    const ez = oz + dz * endT;
    const team = getTeamColors(f.color);
    this.vfx.spawnAstralRail(m.x, m.y, m.z, ex, ey, ez, BISHOP_CYAN, team.primary);
    if (roomHit) {
      if (roomHit.ny > 0.6) {
        this.vfx.spawnDecal(ex, roomHit.y + 0.03, ez, 'scorch', 1.3, 6.0);
        this.vfx.spawnDecal(ex, roomHit.y + 0.032, ez, 'blink', 1.4, 3.0, { spinSpeed: 0.8 });
      } else {
        const dn = this._decalNormal;
        dn.x = roomHit.nx; dn.y = roomHit.ny; dn.z = roomHit.nz;
        this.vfx.spawnDecal(ex + dn.x * 0.03, ey + dn.y * 0.03, ez + dn.z * 0.03, 'scorch', 1.1, 6.0, { normal: dn });
      }
    }
    if (f.railRig) {
      this.vfx.releaseRailRig(f.railRig);
      f.railRig = null;
    }
    sfx.playUltBishopFire();
    this._triggerVisualHitStop(0.075, 0.1);
    this._addFighterTrauma(f, 0.88);
    this._pulseFighterFX(f, { chromatic: 0.016, bloom: 0.65, flash: 0.32, flashColor: 0xbdfcff, distort: 0.35 });
    // Everyone near the line feels it
    const mx = ox + dx * Math.min(endT, 10);
    const mz = oz + dz * Math.min(endT, 10);
    this._addTraumaAt(mx, oy, mz, 0.45, 3, 16, 0.08);
    f.fovKick = 9;
    f.kbX = -dx * 4.5;
    f.kbZ = -dz * 4.5;
    const vm = this._getViewmodelForFighter(f);
    if (vm) vm.triggerAbilityAnim('ultBishopFire', 0.55);
  },

  _releaseDecree(f, opponent) {
    const R = KIT.DECREE_RADIUS;
    this.vfx.spawnDecreeWave(f.x, f.y, f.z, R, f.height, f.color);
    sfx.playRoyalDecree();
    this._addTraumaAt(f.x, f.y + 1, f.z, 0.6, 2.5, 14, 0.06);
    this._triggerVisualHitStop(0.048, 0.18);
    this._pulseFighterFX(f, { bloom: 0.45, flash: 0.14, flashColor: 0xffd155, chromatic: 0.01 });
    f.fovKick = 8;

    if (opponent && opponent.hp > 0) {
      const d = Math.hypot(opponent.x - f.x, opponent.z - f.z);
      if (d <= R + opponent.radius && Math.abs(opponent.y - f.y) < 2.6) {
        const landed = this._applyDamage(opponent, KIT.DECREE_DAMAGE, opponent.x, opponent.y + 0.9, opponent.z, f);
        if (landed) {
          this._applyKnockback(opponent, opponent.x - f.x, opponent.z - f.z, KIT.DECREE_KNOCKBACK, KIT.DECREE_LIFT);
          this._applySlow(opponent, KIT.DECREE_SLOW_TIME, KIT.DECREE_SLOW);
          this._pulseFighterFX(opponent, { chromatic: 0.011, flash: 0.16, flashColor: 0xffd155 });
        }
      }
    }

    // Vaporize every enemy projectile (bullets, rockets, grenades, mortars, shells, prism orbs) in range
    let vaporized = 0;
    const cy = f.y + f.height * 0.5;
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (!p.active || p.owner === f) continue;
      if (Math.hypot(p.x - f.x, (p.y - cy) * 0.6, p.z - f.z) > R + 0.4) continue;
      this.vfx.spawnVaporize(p.x, p.y, p.z);
      this._killProjectile(p);
      vaporized++;
    }
    for (let i = 0; i < this._novas.length; i++) {
      const n = this._novas[i];
      if (!n.active || n.owner === f || !n.launched) continue;
      if (Math.hypot(n.x - f.x, (n.y - cy) * 0.6, n.z - f.z) > R + 0.6) continue;
      this.vfx.spawnVaporize(n.x, n.y, n.z);
      this.vfx.spawnVaporize(n.x, n.y + 0.4, n.z);
      this._endNova(n);
      vaporized++;
    }
    if (vaporized > 0) sfx.playVaporize();
  },

  _launchNova(f, n, opponent) {
    const aim = this._kitAim(f, opponent, _aim);
    // Keep the singularity skimming at chest height: clamp steep pitches
    const py = clamp(aim.y, -0.35, 0.35);
    const hl = Math.hypot(aim.x, aim.z) || 1;
    const hs = Math.sqrt(Math.max(0, 1 - py * py));
    n.launched = true;
    n.vx = (aim.x / hl) * hs * KIT.NOVA_SPEED;
    n.vy = py * KIT.NOVA_SPEED;
    n.vz = (aim.z / hl) * hs * KIT.NOVA_SPEED;
    n.life = KIT.NOVA_LIFE;
    n.scale = 0.52;
    n.zapTimer = 0.15;
    f.novaSlot = null;
    sfx.playNovaLaunch();
    this._addFighterTrauma(f, 0.35);
    this._pulseFighterFX(f, { bloom: 0.45, chromatic: 0.012, flash: 0.1, flashColor: 0xffd060 });
    f.fovKick = 7;
    f.kbX = -n.vx * 0.25;
    f.kbZ = -n.vz * 0.25;
    const vm = this._getViewmodelForFighter(f);
    if (vm) vm.triggerAbilityAnim('ultKing', 0.42);
    this.vfx.spawnRingFx(RING_MODE.SONIC, n.x, n.y, n.z, 1.6, 0.3, KING_GOLD, 0xffffff, { normal: _scratchMuzzle.set(aim.x, aim.y, aim.z) });
  },

  _fireOmniFan(f, opponent) {
    const cfg = f.config;
    const aimBase = this._kitAim(f, opponent, _aim);
    const baseYaw = Math.atan2(aimBase.x, aimBase.z);
    const basePitch = Math.asin(clamp(aimBase.y, -0.999, 0.999));
    const ox = f.x;
    const oy = f.y + f.eyeHeight;
    const oz = f.z;
    const m = this._kitMuzzle(f, aimBase, _scratchMuzzle);
    const mx = m.x;
    const my = m.y;
    const mz = m.z;
    const hits = this._fanHits;
    hits.length = 0;
    for (let k = 0; k < KIT.OMNI_FAN.length; k++) {
      const dir = compute3DAimDirection(baseYaw + KIT.OMNI_FAN[k], basePitch);
      const end = this._traceHitscanRay(f, opponent, ox, oy, oz, dir, cfg.maxRange || 95, hits);
      this.vfx.spawnBulletTracer(mx, my, mz, end.x, end.y, end.z, {
        colorHex: 0xffe08a, vaporHex: 0xffd27a, dartOpacity: 0.85, vaporOpacity: 0.3, vaporDuration: 0.22,
        thickness: 1.3, dartSpeed: 260
      });
    }
    if (hits.length > 0 && opponent && opponent.hp > 0) {
      this._applyDamage(opponent, KIT.OMNI_FAN_DAMAGE * hits.length, hits[0].x, hits[0].y, hits[0].z, f);
    }
    this.vfx.spawnFlashLight(mx, my, mz, QUEEN_GOLD, 6, 6, 0.08);
    sfx.playMinigun();
    this._addFighterTrauma(f, 0.1);
  },

  /** Every-5th-shot Monarch Overdrive micro-explosion at the round's impact point. */
  _onOverdriveShot(f, x, y, z) {
    f.overdriveShots++;
    if (f.overdriveShots % KIT.OVERDRIVE_MICRO_EVERY !== 0) return;
    this.vfx.spawnMicroBlast(x, y, z, f.color);
    this._applyBlastDamage(x, y, z, KIT.OVERDRIVE_MICRO_RADIUS, KIT.OVERDRIVE_MICRO_DAMAGE, f, this._blastOpts(0, 0, 8, 0, 1, 1));
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this._lastMicroSfxAt > 90 || this._lastMicroSfxAt < 0) {
      this._lastMicroSfxAt = now;
      sfx.playMicroBlast();
    }
  },

  // ===========================================================================
  // Kit projectiles (prism orb, mortar shell, orbital shell). Returns true if handled.
  // ===========================================================================
  _updateKitProjectile(p, dt) {
    if (!p.kind) return false;
    const enemy = p.owner === this.attacker ? this.defender : this.attacker;

    p.life -= dt;
    if (p.kind === 'prism') {
      p.vy -= KIT.PRISM_GRAVITY * dt;
    } else if (p.kind === 'mortar') {
      p.vy -= KIT.MORTAR_GRAVITY * dt;
    }
    const steps = p.kind === 'orbital' ? 3 : 2;
    const sdt = dt / steps;
    for (let s = 0; s < steps; s++) {
      const px = p.x;
      const py = p.y;
      const pz = p.z;
      p.x += p.vx * sdt;
      p.y += p.vy * sdt;
      p.z += p.vz * sdt;

      // Orbital shells land on their pre-computed target ground
      if (p.kind === 'orbital') {
        if (p.y <= p.groundY + 0.1) {
          this._orbitalImpact(p, p.x, p.groundY, p.z);
          return true;
        }
        if (enemy.hp > 0 && pointHitsCapsule(p.x, p.y, p.z, p.radius, enemy.x, enemy.y, enemy.z, enemy.radius, enemy.height)) {
          this._orbitalImpact(p, p.x, Math.max(p.groundY, p.y - 0.4), p.z);
          return true;
        }
        continue;
      }

      // Living-room geometry
      const sx = p.x - px;
      const sy = p.y - py;
      const sz = p.z - pz;
      const sl = Math.hypot(sx, sy, sz);
      if (sl > 1e-5) {
        const rh = rayIntersectsRoom(px, py, pz, sx / sl, sy / sl, sz / sl, sl + p.radius * 0.5);
        if (rh) {
          if (p.kind === 'prism') this._anchorPrism(p, rh.x - (sx / sl) * 0.2, rh.y, rh.z - (sz / sl) * 0.2);
          else this._mortarBlast(p, rh.x, rh.y + 0.1, rh.z);
          return true;
        }
      }
      // Enemy Fortify walls
      for (let w = 0; w < this.shieldWalls.length; w++) {
        const wall = this.shieldWalls[w];
        if (wall.owner === p.owner) continue;
        const wh = this._pointHitsShieldWall(p.x, p.y, p.z, p.radius, wall);
        if (wh) {
          this._onShieldWallHit(wall, p.x, p.y, p.z, wh.lx, wh.ly, -p.vx, -p.vz, true, 20);
          if (p.kind === 'prism') this._anchorPrism(p, px - p.vx * 0.02, p.y, pz - p.vz * 0.02);
          else this._mortarBlast(p, p.x, p.y, p.z);
          return true;
        }
      }
      // Cover pieces
      for (let i = 0; i < this.obstacles.length; i++) {
        const o = this.obstacles[i];
        if (pointHitsCylinder(p.x, p.y, p.z, p.radius, o.x, o.z, o.radius, o.height ?? 1.65)) {
          if (p.kind === 'prism') {
            const dx = px - o.x;
            const dz = pz - o.z;
            const dl = Math.hypot(dx, dz) || 1;
            this._anchorPrism(p, o.x + (dx / dl) * (o.radius + 0.45), p.y, o.z + (dz / dl) * (o.radius + 0.45));
          } else {
            this._mortarBlast(p, p.x, p.y, p.z);
          }
          return true;
        }
      }
      // Enemy
      if (enemy.hp > 0) {
        if (p.kind === 'prism') {
          const hd = Math.hypot(p.x - enemy.x, p.z - enemy.z);
          if (hd <= KIT.PRISM_ENEMY_ANCHOR + enemy.radius && p.y >= enemy.y - 0.6 && p.y <= enemy.y + enemy.height + 0.8) {
            this._anchorPrism(p, enemy.x, enemy.y + 0.2, enemy.z);
            return true;
          }
        } else if (pointHitsCapsule(p.x, p.y, p.z, p.radius, enemy.x, enemy.y, enemy.z, enemy.radius, enemy.height)) {
          this._mortarBlast(p, p.x, p.y, p.z);
          return true;
        }
      }
    }

    if (p.life <= 0) {
      if (p.kind === 'prism') this._anchorPrism(p, p.x, p.y, p.z);
      else if (p.kind === 'mortar') this._mortarBlast(p, p.x, p.y, p.z);
      else this._orbitalImpact(p, p.x, p.groundY, p.z);
      return true;
    }

    // Flight visuals
    p.mesh.position.set(p.x, p.y, p.z);
    if (p.kind === 'orbital') {
      p.mesh.lookAt(p.x, p.y - 1, p.z);
      p.tracer.position.set(p.x, p.y + 0.9, p.z);
      p.tracer.lookAt(p.x, p.y - 1, p.z);
      p.halo.scale.setScalar(1.0 + 0.2 * Math.sin(this.vfx.time * 40));
    } else {
      p.smokeTimer -= dt;
      if (p.smokeTimer <= 0) {
        if (p.kind === 'prism') {
          p.smokeTimer = 0.035;
          this.vfx.spawnGlyphMotes(p.x, p.y, p.z, 1, BISHOP_CYAN, {
            mode: 'rise', radius: 0.08, height: 0.05, life: 0.45, size: 0.16, intensity: 1.6, speed: 0.4, accentHex: BISHOP_VIOLET
          });
        } else {
          p.smokeTimer = 0.04;
          this.vfx.spawnSmokePuffs(p.x, p.y, p.z, 1, {
            colorHex: 0x6a6460, speed: 0.3, upSpeed: 0.5, startScale: 0.2, endScale: 0.8, life: 0.6
          });
        }
      }
      if (p.kind === 'prism') {
        p.mesh.rotation.x += dt * 7;
        p.mesh.rotation.y += dt * 12;
        p.halo.scale.setScalar(1.0 + 0.25 * Math.sin(this.vfx.time * 26));
      } else {
        // Finned siege mortar arcs nose-first along its ballistic velocity vector
        p.mesh.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
      }
    }
    return true;
  },

  _mortarBlast(p, x, y, z) {
    const owner = p.owner;
    this._killProjectile(p);
    const groundY = getSupportHeightAt(x, z, y + 0.5, 0.2, 0.6);
    this.vfx.spawnSiegeBlast(x, y, z, KIT.MORTAR_RADIUS, groundY, owner ? owner.color : 'w', true);
    sfx.playMortarBlast();
    this._addTraumaAt(x, y, z, 0.65, 2.2, 15, 0.12);
    this._pulseFXAt(x, z, 12, EXPLOSION_PULSE_LITE, 0.2);
    if (this._nearestHumanDistance(x, z) < 3.5) this._triggerVisualHitStop(0.045, 0.2);
    this._applyBlastDamage(x, y, z, KIT.MORTAR_RADIUS, KIT.MORTAR_DAMAGE, owner,
      this._blastOpts(KIT.MORTAR_KNOCKBACK, 3.0, KIT.MORTAR_COVER, KIT.MORTAR_SLOW_TIME, KIT.MORTAR_SLOW));
  },

  _orbitalImpact(p, x, y, z) {
    const owner = p.owner;
    this._killProjectile(p);
    this.vfx.spawnSiegeBlast(x, y + 0.2, z, KIT.BASTION_SPLASH, y, owner ? owner.color : 'w', false);
    sfx.playOrbitalImpact();
    this._addTraumaAt(x, y, z, 0.5, 2.0, 14, 0.06);
    this._pulseFXAt(x, z, 10, EXPLOSION_PULSE_LITE, 0.15);
    this._applyBlastDamage(x, y + 0.4, z, KIT.BASTION_SPLASH, KIT.BASTION_DAMAGE, owner,
      this._blastOpts(6.5, 2.5, KIT.BASTION_COVER));
  },

  // ===========================================================================
  // Prism totems
  // ===========================================================================
  _anchorPrism(p, x, y, z) {
    const owner = p.owner;
    this._killProjectile(p);
    if (!owner) return;
    const gy = getSupportHeightAt(x, z, y + 0.6, 0.3, 1.2);
    // One totem per Bishop: a new throw replaces the old one
    let t = null;
    for (const s of this._totems) if (s.active && s.owner === owner) { t = s; break; }
    if (t) this._endTotem(t, false);
    t = null;
    for (const s of this._totems) if (!s.active) { t = s; break; }
    if (!t) t = this._totems[0];
    const team = getTeamColors(owner.color);
    t.active = true;
    t.owner = owner;
    t.x = clamp(x, -ROOM_HALF_X + 1, ROOM_HALF_X - 1);
    t.z = clamp(z, -ROOM_HALF_Z + 1, ROOM_HALF_Z - 1);
    t.y = gy;
    t.life = KIT.PRISM_LIFE;
    t.hp = KIT.PRISM_HP;
    t.zapped = false;
    t.pulse = 1;
    t.tether = 0;
    t.shimmer = 0;
    t.snaring = false;
    t.vfx = this.vfx.acquirePrism(BISHOP_CYAN, team.primary, KIT.PRISM_RADIUS);
    this.vfx.spawnPrismAnchor(t.x, t.y, t.z, KIT.PRISM_RADIUS, owner.color);
    sfx.playPrismAnchor();
    this._addTraumaAt(t.x, t.y, t.z, 0.18, 2, 10, 0);
  },

  _endTotem(t, destroyed) {
    if (!t.active) return;
    this.vfx.spawnPrismShatter(t.x, t.y + 1.05, t.z, destroyed);
    if (t.vfx) this.vfx.releasePrism(t.vfx);
    t.vfx = null;
    t.active = false;
    sfx.playPrismShatter(destroyed);
  },

  _damageTotemsInRadius(x, y, z, radius, amount, owner) {
    for (let i = 0; i < this._totems.length; i++) {
      const t = this._totems[i];
      if (!t.active || t.owner === owner) continue;
      if (Math.hypot(t.x - x, (t.y + 1 - y) * 0.7, t.z - z) <= radius + 0.4) this._damageTotem(t, amount);
    }
  },

  /** Point (projectile) vs enemy totem capsules: returns the struck totem or null. */
  _pointHitTotem(shooter, x, y, z, r) {
    for (let i = 0; i < this._totems.length; i++) {
      const t = this._totems[i];
      if (!t.active || t.owner === shooter) continue;
      if (pointHitsCapsule(x, y, z, r, t.x, t.y + 0.5, t.z, 0.42, 1.3)) return t;
    }
    return null;
  },

  /** Bastion armor gone: hex-plate shatter (dramatic when broken by damage). */
  _breakBastionArmor(f, dramatic) {
    const team = getTeamColors(f.color);
    this.vfx.spawnHexShards(f.x, f.y + f.height * 0.5, f.z, dramatic ? 16 : 9, team.primary, {
      sphere: true, radius: 0.85, speed: dramatic ? 4.5 : 2.5, up: 2.2, life: 0.9, scale: 0.55, gravity: 9,
      accentHex: ROOK_EMBER, floorY: f.y
    });
    if (dramatic) {
      sfx.playWallShatter();
      this._addFighterTrauma(f, 0.25);
      this._pulseFighterFX(f, { chromatic: 0.012, flash: 0.1, flashColor: 0xff8c42 });
    } else {
      sfx.playPowerDown();
    }
    this._clearAura(f, 'bastion');
  },

  _damageTotem(t, amount) {
    if (!t.active) return;
    t.hp -= amount;
    t.pulse = 1;
    this.vfx.spawnSparks(t.x, t.y + 1.05, t.z, BISHOP_CYAN, 6, 4, { gravity: 8, scale: 0.6, life: 0.22 });
    if (t.hp <= 0) this._endTotem(t, true);
  },

  /** Hitscan ray vs enemy totems: returns nearest {t, totem} or null (used by _traceHitscanRay). */
  _rayHitTotem(shooter, ox, oy, oz, dir, maxT) {
    let best = null;
    for (let i = 0; i < this._totems.length; i++) {
      const t = this._totems[i];
      if (!t.active || t.owner === shooter) continue;
      const h = rayIntersectsCapsule(ox, oy, oz, dir.x, dir.y, dir.z, t.x, t.y + 0.5, t.z, 0.42, 1.3, maxT);
      if (h && (!best || h.t < best.t)) best = { t: h.t, hit: h, totem: t };
    }
    return best;
  },

  // ===========================================================================
  // World update (crests, totems, siege zones, supernova orbs) — once per fighting frame
  // ===========================================================================
  _updateKitWorld(dt) {
    // ---- Stampede crests
    for (let i = 0; i < this._crests.length; i++) {
      const c = this._crests[i];
      if (!c.active) continue;
      const owner = c.owner;
      const enemy = this._opponentOf(owner);
      const step = KIT.STAMPEDE_SPEED * dt;
      c.x += c.dirX * step;
      c.z += c.dirZ * step;
      c.dist += step;
      const sy = getSupportHeightAt(c.x, c.z, c.y + 0.9, 0.35, 1.0);
      c.y += (sy - c.y) * Math.min(1, dt * 16);
      let end = c.dist >= KIT.STAMPEDE_RANGE;
      // Room walls / furniture stop a crest
      const rs = resolveRoomHorizontalCollisions(c.x, c.y, c.z, 0.4, 1.2);
      if (Math.hypot(rs.x - c.x, rs.z - c.z) > 0.05) end = true;
      // Enemy Fortify wall breaks the crest
      if (!end) {
        for (let w = 0; w < this.shieldWalls.length; w++) {
          const wall = this.shieldWalls[w];
          if (wall.owner === owner) continue;
          const wh = this._pointHitsShieldWall(c.x, c.y + 0.8, c.z, 0.5, wall);
          if (wh) {
            wall.crackLevel = Math.min(1, wall.crackLevel + 0.35);
            this._onShieldWallHit(wall, c.x, c.y + 0.8, c.z, wh.lx, wh.ly, -c.dirX, -c.dirZ, true, 40);
            end = true;
            break;
          }
        }
      }
      // Cover: tear through
      if (!end && c.y > -1.25) {
        for (let k = this.obstacles.length - 1; k >= 0; k--) {
          const o = this.obstacles[k];
          if (!o || c.hitObs.has(o)) continue;
          if (c.y >= (o.height ?? 1.65) - 0.1) continue;
          if (Math.hypot(c.x - o.x, c.z - o.z) <= o.radius + 0.6) {
            c.hitObs.add(o);
            this._impactDir.x = c.dirX;
            this._impactDir.y = 0.3;
            this._impactDir.z = c.dirZ;
            this._damageBoardObstacle(o, KIT.STAMPEDE_COVER, this._impactDir, null);
          }
        }
      }
      // Enemy
      if (!end && !c.hitEnemy && enemy && enemy.hp > 0) {
        const d = Math.hypot(enemy.x - c.x, enemy.z - c.z);
        const vOverlap = enemy.y < c.y + 1.9 && enemy.y + enemy.height > c.y - 0.2;
        if (d <= enemy.radius + 0.85 && vOverlap) {
          c.hitEnemy = true;
          const dmg = owner.stampedeDealt <= 0
            ? KIT.STAMPEDE_FIRST
            : Math.min(KIT.STAMPEDE_EXTRA, KIT.STAMPEDE_CAP - owner.stampedeDealt);
          if (dmg > 0) {
            const landed = this._applyDamage(enemy, dmg, enemy.x, enemy.y + 0.9, enemy.z, owner);
            if (landed) {
              owner.stampedeDealt += dmg;
              this._applyKnockback(enemy, c.dirX, c.dirZ, KIT.STAMPEDE_KNOCKBACK, KIT.STAMPEDE_LIFT);
            }
          }
          this.vfx.spawnStampedeHit(enemy.x, enemy.y + 0.9, enemy.z, c.dirX, c.dirZ, owner.color);
          sfx.playJoustHit();
          this._triggerVisualHitStop(0.065, 0.1);
          this._addTraumaAt(enemy.x, enemy.y + 0.9, enemy.z, 0.7, 2, 12, 0.08);
          this._pulseFighterFX(enemy, { chromatic: 0.013, flash: 0.16, flashColor: 0xffa64d, bloom: 0.3 });
        }
      }
      // Gallop bursts + scorched hoof tracks
      c.gallop -= dt;
      if (c.gallop <= 0) {
        c.gallop = 0.075;
        this.vfx.spawnStampedeGallop(c.x, c.y, c.z, c.yaw, c.y > -0.4);
      }
      c.hoof -= dt;
      if (c.hoof <= 0) {
        c.hoof = 0.16;
        this.vfx.spawnHoofTrack(c.x - c.dirX * 0.4, c.y, c.z - c.dirZ * 0.4, c.yaw);
      }
      const fadeIn = Math.min(1, c.dist / 1.0);
      const remain = KIT.STAMPEDE_RANGE - c.dist;
      const fadeOut = remain < 2.2 ? Math.max(0, remain / 2.2) : 1;
      this.vfx.updateCrest(c.vfx, c.x, c.y, c.z, c.yaw, fadeIn * fadeOut * (end ? 0.3 : 1));
      if (end) {
        this.vfx.spawnJoustBrake(c.x, c.y, c.z, c.dirX, c.dirZ);
        this.vfx.releaseCrest(c.vfx);
        c.vfx = null;
        c.active = false;
      }
    }

    // ---- Prism totems
    for (let i = 0; i < this._totems.length; i++) {
      const t = this._totems[i];
      if (!t.active) continue;
      t.life -= dt;
      if (t.life <= 0 || !t.owner || t.owner.hp <= 0) {
        this._endTotem(t, false);
        continue;
      }
      const enemy = this._opponentOf(t.owner);
      t.snaring = false;
      if (enemy && enemy.hp > 0) {
        const d = Math.hypot(enemy.x - t.x, enemy.z - t.z);
        if (d <= KIT.PRISM_RADIUS + enemy.radius * 0.5 && enemy.y < t.y + 2.6 && enemy.y + enemy.height > t.y - 0.5) {
          t.snaring = true;
          enemy.prismSlowTimer = Math.max(enemy.prismSlowTimer, 0.18);
          const cx = t.x;
          const cy = t.y + 1.05;
          const cz = t.z;
          const ex = enemy.x;
          const ey = enemy.y + enemy.height * 0.55;
          const ez = enemy.z;
          if (!t.zapped) {
            t.zapped = true;
            t.pulse = 1;
            this._applyDamage(enemy, KIT.PRISM_ZAP, ex, ey, ez, t.owner);
            this.vfx.spawnPrismZap(cx, cy, cz, ex, ey, ez);
            sfx.playPrismZap();
            this._pulseFighterFX(enemy, { chromatic: 0.009, flash: 0.12, flashColor: 0x9efaff, distort: 0.25 });
            this._addTraumaAt(ex, ey, ez, 0.3, 1.5, 8, 0);
          }
          t.tether -= dt;
          if (t.tether <= 0) {
            t.tether = 0.12;
            this.vfx.spawnTetherBolt(cx, cy, cz, ex, ey, ez, BISHOP_CYAN, BISHOP_VIOLET, 0.13, 0.16);
          }
          t.shimmer -= dt;
          if (t.shimmer <= 0) {
            t.shimmer = 0.22;
            this.vfx.spawnSnareShimmer(enemy.x, enemy.y, enemy.z, enemy.height);
          }
        }
      }
      t.pulse = Math.max(0, t.pulse - dt * 3);
      const fade = Math.min(1, (KIT.PRISM_LIFE - t.life) / 0.15) * Math.min(1, t.life / 0.35);
      this.vfx.updatePrism(t.vfx, t.x, t.y, t.z, fade, t.pulse, t.snaring, dt);
    }

    // ---- Bastion siege zones: lock, then telegraphed artillery
    for (let i = 0; i < this._zones.length; i++) {
      const z = this._zones[i];
      if (!z.active) continue;
      if (!z.owner || z.owner.hp <= 0) {
        z.active = false;
        continue;
      }
      if (z.lock > 0) {
        z.lock = Math.max(0, z.lock - dt);
        continue;
      }
      z.strikeTimer -= dt;
      if (z.strikeTimer > 0) continue;
      if (z.strikesLeft <= 0) {
        z.active = false;
        continue;
      }
      z.strikeTimer = KIT.BASTION_SPAN / KIT.BASTION_SHELLS;
      z.strikesLeft--;
      const enemy = this._opponentOf(z.owner);
      let tx = z.x;
      let tz = z.z;
      const enemyInside = enemy && enemy.hp > 0 && Math.hypot(enemy.x - z.x, enemy.z - z.z) <= KIT.BASTION_RADIUS + 0.5;
      if (z.idx > 0) {
        if (enemyInside && (z.idx & 1) === 1) {
          tx = enemy.x;
          tz = enemy.z;
        } else {
          const a = z.idx * 2.39996 + Math.random() * 0.6;
          const r = KIT.BASTION_RADIUS * (0.35 + 0.5 * Math.random());
          tx = z.x + Math.cos(a) * r;
          tz = z.z + Math.sin(a) * r;
        }
      }
      z.idx++;
      const gy = getSupportHeightAt(tx, tz, z.y + 1.5, 0.3, 2.0);
      this.vfx.spawnRingFx(RING_MODE.TELEGRAPH, tx, gy + 0.06, tz, KIT.BASTION_SPLASH, KIT.BASTION_TELEGRAPH + 0.04, 0xff5a30, 0xff2a1a);
      const p = this._spawnProjectile({
        owner: z.owner, x: tx, y: gy + KIT.BASTION_DROP_H, z: tz, vx: 0, vy: -KIT.BASTION_FALL_SPEED, vz: 0,
        radius: 0.3, damage: KIT.BASTION_DAMAGE, splashRadius: KIT.BASTION_SPLASH, color: 0xffb060,
        life: 1.2, tracerLen: 3.2, modelKind: 'mortar'
      });
      if (p) {
        p.kind = 'orbital';
        p.groundY = gy;
        p.halo.visible = true;
        p.haloMat.color.setHex(0xff7a2e).multiplyScalar(2.0);
        p.tracer.visible = true;
      }
      sfx.playShellIncoming();
    }

    // ---- Supernova orbs in flight
    for (let i = 0; i < this._novas.length; i++) {
      const n = this._novas[i];
      if (!n.active) continue;
      if (!n.launched) {
        // Charging orb whose King died / was interrupted
        if (!n.owner || n.owner.hp <= 0 || n.owner.novaSlot !== n) this._endNova(n);
        continue;
      }
      const owner = n.owner;
      const enemy = this._opponentOf(owner);
      n.life -= dt;
      let detonate = n.life <= 0;
      const steps = 2;
      const sdt = dt / steps;
      for (let s = 0; s < steps && !detonate; s++) {
        const px = n.x;
        const py = n.y;
        const pz = n.z;
        n.x += n.vx * sdt;
        n.y += n.vy * sdt;
        n.z += n.vz * sdt;
        const sx = n.x - px;
        const sy = n.y - py;
        const sz = n.z - pz;
        const sl = Math.hypot(sx, sy, sz);
        if (sl > 1e-5) {
          const rh = rayIntersectsRoom(px, py, pz, sx / sl, sy / sl, sz / sl, sl + KIT.NOVA_RADIUS * 0.6);
          if (rh) {
            n.x = rh.x - (sx / sl) * 0.3;
            n.y = rh.y - (sy / sl) * 0.3 + 0.2;
            n.z = rh.z - (sz / sl) * 0.3;
            detonate = true;
            break;
          }
        }
        for (let w = 0; w < this.shieldWalls.length; w++) {
          const wall = this.shieldWalls[w];
          if (wall.owner === owner) continue;
          const wh = this._pointHitsShieldWall(n.x, n.y, n.z, KIT.NOVA_RADIUS, wall);
          if (wh) {
            wall.crackLevel = Math.min(1, wall.crackLevel + 0.6);
            this._onShieldWallHit(wall, n.x, n.y, n.z, wh.lx, wh.ly, -n.vx, -n.vz, true, 48);
            detonate = true;
            break;
          }
        }
        if (detonate) break;
        for (let k = this.obstacles.length - 1; k >= 0; k--) {
          const o = this.obstacles[k];
          if (!o || n.hitObs.has(o)) continue;
          if (pointHitsCylinder(n.x, n.y, n.z, KIT.NOVA_RADIUS, o.x, o.z, o.radius, o.height ?? 1.65)) {
            n.hitObs.add(o);
            this._impactDir.x = n.vx;
            this._impactDir.y = 0.2;
            this._impactDir.z = n.vz;
            this.vfx.spawnSparks(n.x, n.y, n.z, 0xffe08a, 14, 7, { gravity: 8, scale: 0.9, life: 0.32 });
            this._damageBoardObstacle(o, KIT.NOVA_COVER, this._impactDir, null);
            this._addTraumaAt(n.x, n.y, n.z, 0.25, 2, 9, 0);
          }
        }
        for (let k = 0; k < this._totems.length; k++) {
          const t = this._totems[k];
          if (t.active && t.owner !== owner && Math.hypot(t.x - n.x, t.z - n.z) < 0.9 && Math.abs(t.y + 1 - n.y) < 1.4) {
            this._endTotem(t, true);
          }
        }
        if (enemy && enemy.hp > 0 &&
            pointHitsCapsule(n.x, n.y, n.z, KIT.NOVA_RADIUS, enemy.x, enemy.y, enemy.z, enemy.radius, enemy.height)) {
          detonate = true;
          break;
        }
      }
      if (detonate) {
        this._detonateNova(n);
        continue;
      }
      // Periodic arc zaps on anything nearby
      n.zapTimer -= dt;
      if (n.zapTimer <= 0) {
        n.zapTimer = KIT.NOVA_ZAP_INTERVAL;
        if (enemy && enemy.hp > 0) {
          const ex = enemy.x;
          const ey = enemy.y + enemy.height * 0.55;
          const ez = enemy.z;
          if (Math.hypot(ex - n.x, ey - n.y, ez - n.z) <= KIT.NOVA_ZAP_RANGE) {
            this._applyDamage(enemy, KIT.NOVA_ZAP_DAMAGE, ex, ey, ez, owner);
            this.vfx.spawnNovaArc(n.x, n.y, n.z, ex, ey, ez);
            sfx.playNovaZap();
          }
        }
      }
      const lifeK = Math.min(1, (KIT.NOVA_LIFE - n.life) / 0.12);
      this.vfx.updateNova(n.vfx, n.x, n.y, n.z, 0.55 + 0.05 * Math.sin(this.vfx.time * 12), 1, lifeK);
    }
  },

  _endNova(n) {
    if (n.vfx) this.vfx.releaseNova(n.vfx);
    n.vfx = null;
    n.active = false;
    n.launched = false;
    if (n.owner && n.owner.novaSlot === n) n.owner.novaSlot = null;
  },

  _detonateNova(n) {
    const owner = n.owner;
    const x = n.x;
    const y = n.y;
    const z = n.z;
    this._endNova(n);
    const groundY = getSupportHeightAt(x, z, y + 0.5, 0.2, 1.5);
    this.vfx.spawnNovaDetonation(x, y, z, KIT.NOVA_BLAST_RADIUS, groundY, owner ? owner.color : 'w');
    sfx.playUltKingBlast();
    this._triggerVisualHitStop(0.075, 0.1);
    this._addTraumaAt(x, y, z, 0.95, 3.0, 18, 0.2);
    this._pulseFXAt(x, z, 16, { bloom: 0.7, chromatic: 0.017, flash: 0.28, flashColor: 0xffe08a, distort: 0.3 }, 0.25);
    this._applyBlastDamage(x, y, z, KIT.NOVA_BLAST_RADIUS, KIT.NOVA_BLAST_DAMAGE, owner,
      this._blastOpts(KIT.NOVA_KNOCKBACK, 4.5, 400));
  },

  // ===========================================================================
  // HUD
  // ===========================================================================
  _kitHudAbilities(f, reuse = null) {
    const kit = f.kit || [];
    const out = reuse || [];
    out.length = kit.length;
    for (let i = 0; i < kit.length; i++) {
      const a = kit[i];
      const cd = i === 0 ? f.abilityCooldown : i === 1 ? f.ability2Cooldown : f.ultCooldown;
      let slot = out[i];
      if (!slot) {
        slot = {};
        out[i] = slot;
      }
      slot.id = a.id;
      slot.slot = i;
      slot.name = a.name;
      slot.shortName = a.shortName;
      slot.icon = a.icon;
      slot.isUlt = Boolean(a.isUlt);
      slot.cooldown = cd;
      slot.maxCooldown = a.cooldown;
      slot.ready = cd <= 0;
      slot.active = clamp(this._abilityActiveFrac(f, i), 0, 1);
      slot.readyFlash = a.isUlt ? clamp(f.ultReadyFlash / 1.6, 0, 1) : 0;
    }
    return out;
  },

  _abilityActiveFrac(f, slot) {
    if (slot === 0) {
      switch (f.type) {
        case 'p': return f.dashTimer / 0.26;
        case 'n': return f.leapChargeTimer > 0 ? 1 : f.leapTimer / f.leapDuration;
        case 'b': return f.invulnTimer > 0 && f.spawnProtectTimer <= 0 ? f.invulnTimer / 0.16 : 0;
        case 'r': {
          for (let i = 0; i < this.shieldWalls.length; i++) {
            const w = this.shieldWalls[i];
            if (w.owner === f) return w.timer / w.maxTimer;
          }
          return 0;
        }
        case 'k': return f.shieldKind === 'royal' && f.shieldHp > 0 ? f.shieldTimer / 4.0 : 0;
        default: return 0;
      }
    }
    if (slot === 1) {
      switch (f.type) {
        case 'p': return f.surgeTimer / KIT.SURGE_DURATION;
        case 'n': return f.joustBrace > 0 ? 1 : f.joustTimer / KIT.JOUST_TIME;
        case 'b': {
          for (let i = 0; i < this._totems.length; i++) {
            const t = this._totems[i];
            if (t.active && t.owner === f) return t.life / KIT.PRISM_LIFE;
          }
          return 0;
        }
        case 'q': return f.omniTimer / KIT.OMNI_TIME;
        case 'k': return f.decreeCharge > 0 ? 1 : 0;
        default: return 0;
      }
    }
    switch (f.type) {
      case 'n': return f.stampedeWindup > 0 ? 1 : f.berserkTimer / KIT.BERSERK_TIME;
      case 'b': return f.railCharge > 0 ? 1 - f.railCharge / KIT.RAIL_CHARGE : 0;
      case 'r': return f.shieldKind === 'bastion' && f.shieldHp > 0 ? f.shieldTimer / KIT.BASTION_ARMOR_TIME : 0;
      case 'q': return f.overdriveCharge > 0 ? 1 : f.overdriveTimer / KIT.OVERDRIVE_TIME;
      case 'k': {
        if (f.novaCharge > 0) return 1;
        for (let i = 0; i < this._novas.length; i++) {
          const n = this._novas[i];
          if (n.active && n.owner === f && n.launched) return n.life / KIT.NOVA_LIFE;
        }
        return 0;
      }
      default: return 0;
    }
  }
};

const EXPLOSION_PULSE_LITE = Object.freeze({ bloom: 0.34, chromatic: 0.009, flash: 0.08, flashColor: 0xffa040, distort: 0 });

/** Install the kit methods on the DuelArena class. */
export function installAbilityKit(ArenaClass) {
  Object.assign(ArenaClass.prototype, KitMethods);
}
