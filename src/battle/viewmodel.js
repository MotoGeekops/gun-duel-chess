/**
 * First-Person Weapon Viewmodel
 * Dedicated scene & camera rendered after clearing depth so the weapon never clips into walls
 * while still participating in the UnrealBloomPass & tone mapping pipeline.
 */

import * as THREE from 'three';
import { createWeaponMesh } from '../render/pieces.js';

const RECOIL_PROFILES = {
  p: { kickZ: 0.085, kickRotX: 0.16, kickY: 0.018, recover: 14 },
  n: { kickZ: 0.22,  kickRotX: 0.34, kickY: 0.045, recover: 9 },
  b: { kickZ: 0.26,  kickRotX: 0.36, kickY: 0.04,  recover: 8 },
  r: { kickZ: 0.24,  kickRotX: 0.28, kickY: 0.05,  recover: 7 },
  q: { kickZ: 0.042, kickRotX: 0.055, kickY: 0.01, recover: 20 },
  k: { kickZ: 0.20,  kickRotX: 0.26, kickY: 0.035, recover: 8.5 }
};

const WEAPON_BASE_TRANSFORMS = {
  p: { pos: [0.34, -0.28, -0.58], scale: 0.88 },
  n: { pos: [0.34, -0.30, -0.62], scale: 0.80 },
  b: { pos: [0.36, -0.31, -0.68], scale: 0.72 },
  r: { pos: [0.40, -0.34, -0.66], scale: 0.70 },
  q: { pos: [0.38, -0.36, -0.74], scale: 0.72 },
  k: { pos: [0.36, -0.32, -0.68], scale: 0.76 }
};

const _abilityPose = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };

let _sharedFlashGeos = null;
function getSharedFlashGeos() {
  if (_sharedFlashGeos) return _sharedFlashGeos;
  const mark = (g) => {
    g.userData.disposable = false;
    return g;
  };
  _sharedFlashGeos = {
    core: mark(new THREE.SphereGeometry(0.11, 8, 8)),
    spike1: mark(new THREE.ConeGeometry(0.065, 0.34, 5)),
    spike2: mark(new THREE.PlaneGeometry(0.32, 0.08)),
    spike3: mark(new THREE.PlaneGeometry(0.08, 0.32))
  };
  return _sharedFlashGeos;
}

export class WeaponViewmodel {
  /**
   * @param {number} aspect
   * @param {{ environment?: THREE.Texture|null, environmentIntensity?: number }} [opts]
   *   `environment` should be the main GameScene's PMREM texture (shared, never disposed here) so
   *   high-metalness gun steel, gold and chrome get real reflections in first-person.
   */
  constructor(aspect = window.innerWidth / window.innerHeight, { environment = null, environmentIntensity = 0.9 } = {}) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.02, 12);
    this.aspect = aspect;
    this.visible = false;

    // Dedicated lighting matching the warm sunlit living room (intensity set by setEnvironment)
    this.hemi = new THREE.HemisphereLight(0xfbf4e8, 0x4a3a2a, 0.55);
    this.scene.add(this.hemi);

    // Shared studio PMREM reflections: without them metalness 0.88–0.94 PBR steel renders near-black.
    // The direct lights are trimmed accordingly so specular peaks stay mostly below the 1.15 bloom
    // threshold (only emissive tritium / fiber / plasma elements should glow).
    this.setEnvironment(environment, environmentIntensity);

    const key = new THREE.DirectionalLight(0xfff1d6, 1.7);
    key.position.set(2.8, 4.0, 2.2);
    this.scene.add(key);

    // Cool rim from behind-left traces slide/receiver edges and scope bells
    const rim = new THREE.DirectionalLight(0xcfe0ff, 1.05);
    rim.position.set(-3.0, 1.8, -2.5);
    this.scene.add(rim);

    // Soft viewer-side fill so the inner (+X) side facing the player reads cleanly
    const fill = new THREE.DirectionalLight(0xf2e8d8, 0.5);
    fill.position.set(-0.6, 0.8, 3.0);
    this.scene.add(fill);

    // Muzzle flash point light (lights up the weapon body on every shot)
    this.muzzleLight = new THREE.PointLight(0xffe08a, 0, 4.2, 1.8);
    this.scene.add(this.muzzleLight);

    // Plasma charge light for King's weapon
    this.chargeLight = new THREE.PointLight(0x4ef6ff, 0, 2.8, 2.0);
    this.scene.add(this.chargeLight);

    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);

    this.weaponType = null;
    this.weapon = null;
    this.muzzleFlashGroup = null;
    this.muzzleFlashMat = null;

    // Animation state
    this.time = 0;
    this.walkPhase = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.recoilZ = 0;
    this.recoilY = 0;
    this.recoilRotX = 0;
    this.recoilRotZ = 0;
    this.muzzleTimer = 0;
    this.scopeProgress = 0;
    this.basePos = new THREE.Vector3(0.35, -0.3, -0.62);

    // Ability gesture animation (grenade throw flick, dash tuck, leap tilt / slam dip, blink jitter,
    // fortify brace, royal raise). Pure visual offsets layered on top of sway/bob/recoil.
    this.abilityAnimType = null;
    this.abilityAnimT = 0;
    this.abilityAnimDur = 0;
  }

  /**
   * Trigger a short first-person ability gesture.
   * type: 'grenade' | 'dash' | 'leapCharge' | 'leapAir' | 'slam' | 'blink' | 'fortify' | 'royal' |
   *   'surge' | 'joustCharge' | 'joust' | 'ultKnight' | 'prism' | 'ultBishopCharge' | 'ultBishopFire' |
   *   'mortar' | 'ultRook' | 'omnistep' | 'ultQueen' | 'decree' | 'ultKingCharge' | 'ultKing'
   */
  triggerAbilityAnim(type, duration = 0.3) {
    this.abilityAnimType = type;
    this.abilityAnimT = 0;
    this.abilityAnimDur = Math.max(0.05, duration);
  }

  /** Writes the current ability gesture offsets into `out` = {x, y, z, rx, ry, rz}. */
  _sampleAbilityAnim(dt, out) {
    out.x = 0; out.y = 0; out.z = 0; out.rx = 0; out.ry = 0; out.rz = 0;
    if (!this.abilityAnimType) return;
    this.abilityAnimT += dt;
    const u = this.abilityAnimT / this.abilityAnimDur;
    if (u >= 1) {
      this.abilityAnimType = null;
      return;
    }
    // Fast attack (first 22%), eased release
    const attack = u < 0.22 ? 1 - Math.pow(1 - u / 0.22, 3) : 1;
    const release = u < 0.22 ? 1 : 1 - (u - 0.22) / 0.78;
    const env = attack * release * release * (3 - 2 * release);
    switch (this.abilityAnimType) {
      case 'grenade': {
        // Wind-up dip, then a forward-down flick as the barrage leaves the hand
        const flick = Math.sin(Math.min(1, u * 1.6) * Math.PI);
        out.y = -0.13 * env;
        out.z = 0.06 * env - 0.05 * flick;
        out.x = -0.05 * env;
        out.rx = 0.62 * flick * (1 - u);
        out.rz = 0.32 * env;
        break;
      }
      case 'dash':
        out.y = -0.07 * env;
        out.z = 0.1 * env;
        out.x = -0.04 * env;
        out.rx = -0.12 * env;
        out.rz = -0.32 * env;
        break;
      case 'leapCharge':
        out.y = -0.11 * env;
        out.z = 0.05 * env;
        out.rx = 0.22 * env;
        break;
      case 'leapAir':
        out.y = 0.04 * env;
        out.rx = -0.14 * env;
        out.rz = 0.22 * env;
        break;
      case 'slam':
        out.y = -0.17 * env;
        out.z = 0.06 * env;
        out.rx = 0.3 * env;
        out.rz = -0.08 * env;
        break;
      case 'blink': {
        const j = (1 - u) * 0.022;
        out.x = (Math.random() - 0.5) * j;
        out.y = (Math.random() - 0.5) * j - 0.03 * env;
        out.z = 0.04 * env;
        out.rz = (Math.random() - 0.5) * j * 4;
        break;
      }
      case 'fortify':
        out.x = -0.07 * env;
        out.y = -0.05 * env;
        out.z = 0.07 * env;
        out.rx = -0.16 * env;
        out.ry = 0.18 * env;
        break;
      case 'royal':
        out.y = 0.07 * env;
        out.z = 0.03 * env;
        out.rx = -0.32 * env;
        out.rz = 0.1 * env;
        break;
      // ---- Multi-ability kits ----
      case 'surge': {
        // Pawn Promotion Surge: kneel-dip, then a proud raise with a mag-slam kick
        const kick = u > 0.45 && u < 0.6 ? Math.sin((u - 0.45) / 0.15 * Math.PI) : 0;
        out.y = -0.12 * env * (1 - u) + 0.05 * env * u + 0.03 * kick;
        out.z = 0.05 * env;
        out.rx = (0.28 * (1 - u) - 0.26 * u) * env;
        out.rz = 0.18 * env;
        break;
      }
      case 'joustCharge':
        // Brace: pull the weapon back & low like a couched lance
        out.y = -0.1 * env;
        out.z = 0.13 * env;
        out.x = 0.03 * env;
        out.rx = 0.16 * env;
        out.ry = -0.12 * env;
        break;
      case 'joust': {
        // Rush: thrust forward, rattle with speed
        const r = (1 - u) * 0.014;
        out.x = (Math.random() - 0.5) * r;
        out.y = -0.06 * env + (Math.random() - 0.5) * r;
        out.z = -0.12 * env;
        out.rx = -0.08 * env;
        out.ry = -0.14 * env;
        out.rz = -0.1 * env;
        break;
      }
      case 'ultKnight': {
        // War-horn wind-up: rear back, then slam forward on release
        const rear = Math.sin(Math.min(1, u * 1.35) * Math.PI * 0.5);
        const strike = u > 0.62 ? Math.sin((u - 0.62) / 0.38 * Math.PI) : 0;
        out.y = 0.06 * rear * (1 - strike) - 0.14 * strike;
        out.z = 0.1 * rear * (1 - strike) - 0.08 * strike;
        out.rx = -0.36 * rear * (1 - strike) + 0.4 * strike;
        out.rz = 0.14 * env;
        break;
      }
      case 'prism': {
        // Off-hand overhand lob: dip, then a fast forward flick
        const flick = Math.sin(Math.min(1, u * 1.7) * Math.PI);
        out.x = 0.05 * env;
        out.y = -0.1 * env;
        out.z = 0.05 * env - 0.04 * flick;
        out.rx = 0.4 * flick * (1 - u);
        out.rz = -0.26 * env;
        break;
      }
      case 'ultBishopCharge': {
        // Shoulder the rifle rock-steady while energy builds: tiny rising tremor
        const tremor = u * u * 0.012;
        out.x = (Math.random() - 0.5) * tremor;
        out.y = -0.02 * env + (Math.random() - 0.5) * tremor;
        out.z = 0.05 * u;
        out.rx = -0.03 * u;
        break;
      }
      case 'ultBishopFire':
        // Colossal recoil: violent kick back & up, slow settle
        out.y = 0.08 * env;
        out.z = 0.26 * env;
        out.rx = -0.55 * env;
        out.rz = 0.12 * env;
        break;
      case 'mortar':
        // Heavy tube kick: shove up & back
        out.y = 0.06 * env;
        out.z = 0.16 * env;
        out.rx = -0.42 * env;
        out.rz = -0.06 * env;
        break;
      case 'ultRook': {
        // Plant & call artillery: raise the launcher skyward, then brace
        const raise = Math.sin(Math.min(1, u * 1.2) * Math.PI);
        out.y = 0.08 * raise - 0.04 * env;
        out.z = 0.08 * env;
        out.rx = -0.6 * raise;
        out.ry = 0.1 * env;
        break;
      }
      case 'omnistep':
        // Vault: tuck & roll with the movement
        out.y = -0.08 * env;
        out.z = 0.07 * env;
        out.x = -0.05 * env;
        out.rx = -0.1 * env;
        out.rz = 0.42 * env * (1 - u);
        break;
      case 'ultQueen': {
        // Monarch ignition: lift the minigun high, then slam it level & vibrating
        const lift = u < 0.45 ? Math.sin(u / 0.45 * Math.PI * 0.5) : 1 - (u - 0.45) / 0.55;
        const buzz = u > 0.45 ? (1 - u) * 0.012 : 0;
        out.x = (Math.random() - 0.5) * buzz;
        out.y = 0.08 * lift + (Math.random() - 0.5) * buzz;
        out.z = 0.04 * env;
        out.rx = -0.34 * lift;
        out.rz = 0.12 * lift;
        break;
      }
      case 'decree':
        // Royal Decree: gather low, then a commanding upward sweep
        out.y = (u < 0.3 ? -0.1 * (u / 0.3) : 0.08 * env);
        out.z = 0.05 * env;
        out.rx = u < 0.3 ? 0.18 * (u / 0.3) : -0.38 * env;
        out.rz = 0.14 * env;
        break;
      case 'ultKingCharge': {
        // Hold the cannon forward while the singularity grows; tremor intensifies
        const t = u * u * 0.016;
        out.x = (Math.random() - 0.5) * t;
        out.y = -0.03 * u + (Math.random() - 0.5) * t;
        out.z = -0.05 * u;
        out.rx = 0.05 * u;
        break;
      }
      case 'ultKing':
        // Supernova release: heavy shove back
        out.y = 0.05 * env;
        out.z = 0.22 * env;
        out.rx = -0.45 * env;
        out.rz = -0.1 * env;
        break;
      default:
        break;
    }
  }

  /**
   * Share the main scene's PMREM environment (not owned: never disposed here). Without one, the
   * hemisphere ambient is raised so metals still read.
   */
  setEnvironment(environment, intensity = 0.9) {
    this.scene.environment = environment || null;
    this.scene.environmentIntensity = intensity;
    this.hemi.intensity = environment ? 0.55 : 1.15;
  }

  setAspect(aspect) {
    if (aspect > 0) {
      this.aspect = aspect;
      if (Math.abs(this.camera.aspect - aspect) > 0.001) {
        this.camera.aspect = aspect;
        this.camera.updateProjectionMatrix();
      }
    }
  }

  setWeapon(type, color) {
    this.clearWeapon();
    this.weaponType = type;

    const w = createWeaponMesh(type, color);
    // Point weapon away from viewer (down -Z)
    w.group.rotation.y = Math.PI;

    // Hide the long 3rd-person laser rod on the Bishop viewmodel
    if (w.laserMesh) {
      w.laserMesh.visible = false;
    }

    const tf = WEAPON_BASE_TRANSFORMS[type] || WEAPON_BASE_TRANSFORMS.p;
    this.basePos.set(tf.pos[0], tf.pos[1], tf.pos[2]);
    w.group.scale.setScalar(tf.scale);

    // Build stylized emissive star muzzle flash (shared static geometries -> zero per-duel GPU uploads)
    const flashGeos = getSharedFlashGeos();
    const flashGroup = new THREE.Group();
    const flashMat = new THREE.MeshBasicMaterial({
      color: type === 'k' ? 0x7efaff : type === 'b' ? 0x9efaff : 0xffe896,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const core = new THREE.Mesh(flashGeos.core, flashMat);
    const spike1 = new THREE.Mesh(flashGeos.spike1, flashMat);
    spike1.rotation.x = Math.PI / 2;
    spike1.position.z = 0.14;
    const spike2 = new THREE.Mesh(flashGeos.spike2, flashMat);
    const spike3 = new THREE.Mesh(flashGeos.spike3, flashMat);
    flashGroup.add(core, spike1, spike2, spike3);
    flashGroup.position.copy(w.muzzleOffset);
    flashGroup.visible = false;
    w.group.add(flashGroup);

    this.muzzleFlashGroup = flashGroup;
    this.muzzleFlashMat = flashMat;
    this.weapon = w;
    this.pivot.add(w.group);
    this.visible = true;

    // Reset animation state
    this.recoilZ = 0;
    this.recoilY = 0;
    this.recoilRotX = 0;
    this.recoilRotZ = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.muzzleTimer = 0;
    this.scopeProgress = 0;
    this.abilityAnimType = null;
    this.muzzleLight.intensity = 0;
    this.chargeLight.intensity = 0;
  }

  triggerFire(projColorHex = 0xffe08a) {
    const prof = RECOIL_PROFILES[this.weaponType] || RECOIL_PROFILES.p;
    this.recoilZ = Math.min(0.34, this.recoilZ + prof.kickZ);
    this.recoilY = Math.min(0.08, this.recoilY + prof.kickY);
    this.recoilRotX = Math.min(0.55, this.recoilRotX + prof.kickRotX);
    this.recoilRotZ = (Math.random() - 0.5) * prof.kickRotX * 0.45;

    this.muzzleTimer = 0.065;
    if (this.muzzleFlashGroup) {
      this.muzzleFlashGroup.visible = true;
      this.muzzleFlashGroup.rotation.z = Math.random() * Math.PI * 2;
      const s = 0.85 + Math.random() * 0.45;
      this.muzzleFlashGroup.scale.setScalar(s);
    }
    if (this.muzzleFlashMat) {
      this.muzzleFlashMat.color.setHex(projColorHex);
    }
    this.muzzleLight.color.setHex(projColorHex);
    this.muzzleLight.intensity = 8.5;
  }

  update(dt, {
    speed = 0,
    maxSpeed = 6,
    sprinting = false,
    airborne = false,
    mouseDeltaX = 0,
    mouseDeltaY = 0,
    reloadProgress = 0, // 0 = not reloading, 0..1 = reloading
    spinUpProgress = 0,
    chargeProgress = 0,
    scoped = false,
    powerGlow = 0, // 0..1 ability / ultimate overcharge light bathing the gun steel
    powerGlowColor = 0x4ef6ff,
    powerTremor = 0 // extra high-frequency barrel tremor (e.g. Monarch Overdrive)
  } = {}) {
    if (!this.weapon) return;
    this.time += dt;

    // Scope zoom transition (Bishop only)
    const targetScope = scoped && this.weaponType === 'b' ? 1 : 0;
    this.scopeProgress += (targetScope - this.scopeProgress) * Math.min(1, dt * 16);
    // Hide viewmodel cleanly when fully scoped in so scope overlay has a crisp view
    this.visible = this.scopeProgress < 0.82;

    // Smooth mouse-look lag sway
    const targetSwayX = THREE.MathUtils.clamp(-mouseDeltaX * 0.0011, -0.065, 0.065);
    const targetSwayY = THREE.MathUtils.clamp(mouseDeltaY * 0.0011, -0.055, 0.055);
    const swayLerp = 1 - Math.exp(-10 * dt);
    this.swayX += (targetSwayX - this.swayX) * swayLerp;
    this.swayY += (targetSwayY - this.swayY) * swayLerp;

    // Idle sway (figure-8 breathing)
    const idleX = Math.sin(this.time * 1.65) * 0.006;
    const idleY = Math.cos(this.time * 3.3) * 0.0045;

    // Walk bob
    const moveRatio = airborne ? 0 : Math.min(1.25, speed / Math.max(1, maxSpeed));
    const bobRate = sprinting ? 12.5 : 9.4;
    if (moveRatio > 0.05) {
      this.walkPhase += dt * bobRate * Math.max(0.6, moveRatio);
    }
    const bobAmp = moveRatio * (sprinting ? 0.026 : 0.018);
    const bobX = Math.cos(this.walkPhase) * bobAmp;
    const bobY = Math.abs(Math.sin(this.walkPhase)) * bobAmp * 1.15;

    // Recoil spring recovery
    const prof = RECOIL_PROFILES[this.weaponType] || RECOIL_PROFILES.p;
    const recDecay = Math.exp(-prof.recover * dt);
    this.recoilZ *= recDecay;
    this.recoilY *= recDecay;
    this.recoilRotX *= recDecay;
    this.recoilRotZ *= recDecay;

    // Reload dip & roll animation (smooth bell curve over reloadProgress 0..1)
    let reloadDipY = 0;
    let reloadPitch = 0;
    let reloadRoll = 0;
    let reloadZ = 0;
    if (reloadProgress > 0 && reloadProgress < 1) {
      const bell = Math.sin(reloadProgress * Math.PI);
      const easeBell = Math.pow(bell, 0.72);
      reloadDipY = -0.24 * easeBell;
      reloadZ = 0.08 * easeBell;
      reloadPitch = -0.58 * easeBell;
      reloadRoll = 0.48 * easeBell;
    }

    // Scope tuck toward center when scoping in; also tuck slightly inward on narrow portrait phones
    const scopeMix = this.scopeProgress;
    const portraitScaleX = Math.max(0.56, Math.min(1.0, (this.aspect || 1.6) / 1.15));
    const posX = THREE.MathUtils.lerp(this.basePos.x * portraitScaleX, 0.0, scopeMix);
    const posY = THREE.MathUtils.lerp(this.basePos.y, -0.22, scopeMix);
    const posZ = THREE.MathUtils.lerp(this.basePos.z, -0.45, scopeMix);

    // Subtle charge vibration on King's plasma cannon
    const vib = Math.max(chargeProgress > 0.05 ? chargeProgress * 0.008 : 0, powerTremor);
    const vibX = vib ? (Math.random() - 0.5) * vib : 0;
    const vibY = vib ? (Math.random() - 0.5) * vib : 0;

    const ab = _abilityPose;
    this._sampleAbilityAnim(dt, ab);

    this.pivot.position.set(
      posX + idleX + bobX + this.swayX + vibX + ab.x,
      posY + idleY - bobY + this.swayY + this.recoilY + reloadDipY + vibY + ab.y,
      posZ + this.recoilZ + reloadZ + ab.z
    );

    this.pivot.rotation.set(
      this.recoilRotX + reloadPitch - this.swayY * 1.4 + ab.rx,
      this.swayX * 1.35 + ab.ry,
      this.recoilRotZ + reloadRoll - this.swayX * 1.6 + (sprinting ? -0.09 * moveRatio : 0) + ab.rz
    );

    // Minigun barrel spin
    if (this.weapon.barrelSpinGroup) {
      const spinSpeed = spinUpProgress > 0.01 ? (7 + spinUpProgress * 30) : 0;
      if (spinSpeed > 0) {
        this.weapon.barrelSpinGroup.rotation.z += dt * spinSpeed;
      }
    }

    // Plasma charge glow & point light
    if (this.weapon.chargeCore) {
      const intensity = 1.4 + chargeProgress * 5.2;
      this.weapon.chargeCore.material.emissiveIntensity = intensity;
      const pulse = 1 + chargeProgress * 0.22 + (chargeProgress > 0.1 ? Math.sin(this.time * 32) * 0.06 * chargeProgress : 0);
      this.weapon.chargeCore.scale.set(pulse, 1, pulse);
      this.chargeLight.intensity = chargeProgress * 5.0;
      this.chargeLight.position.set(this.pivot.position.x, this.pivot.position.y + 0.08, this.pivot.position.z - 0.45);
    } else {
      this.chargeLight.intensity = 0;
    }
    // Ability overcharge glow: pulsing energy light on the viewmodel steel (overrides King's plasma
    // light only while it is the stronger of the two)
    const kingGlow = this.weapon.chargeCore ? chargeProgress : 0;
    if (powerGlow > 0.01 && powerGlow >= kingGlow) {
      const pulse = 0.78 + 0.22 * Math.sin(this.time * 13.0) + 0.06 * Math.sin(this.time * 41.0);
      this.chargeLight.color.setHex(powerGlowColor);
      this.chargeLight.intensity = powerGlow * 5.6 * pulse;
      this.chargeLight.position.set(this.pivot.position.x, this.pivot.position.y + 0.1, this.pivot.position.z - 0.32);
    } else if (this.weapon.chargeCore) {
      this.chargeLight.color.setHex(0x4ef6ff);
    }

    // Muzzle flash decay
    if (this.muzzleTimer > 0) {
      this.muzzleTimer = Math.max(0, this.muzzleTimer - dt);
      const frac = this.muzzleTimer / 0.065;
      this.muzzleLight.intensity = frac * 8.5;
      this.muzzleLight.position.set(this.pivot.position.x, this.pivot.position.y + 0.06, this.pivot.position.z - 0.65);
      if (this.muzzleFlashMat) {
        this.muzzleFlashMat.opacity = frac;
      }
      if (this.muzzleTimer <= 0 && this.muzzleFlashGroup) {
        this.muzzleFlashGroup.visible = false;
      }
    } else {
      this.muzzleLight.intensity = 0;
    }
  }

  clearWeapon() {
    if (this.weapon) {
      this.pivot.remove(this.weapon.group);
      // Weapon geometries are cached & shared (userData.disposable === false) and palette materials
      // are shared: only dispose the per-viewmodel muzzle flash geometries and per-instance materials.
      this.weapon.group.traverse((obj) => {
        if (obj.isMesh && obj.geometry && obj.geometry.userData?.disposable !== false) {
          obj.geometry.dispose();
        }
      });
      if (this.weapon.chargeCore && this.weapon.chargeCore.material) {
        this.weapon.chargeCore.material.dispose();
      }
      if (this.weapon.laserMesh && this.weapon.laserMesh.material) {
        this.weapon.laserMesh.material.dispose();
      }
      if (this.muzzleFlashMat) {
        this.muzzleFlashMat.dispose();
      }
      this.weapon = null;
      this.muzzleFlashGroup = null;
      this.muzzleFlashMat = null;
      this.weaponType = null;
    }
    this.visible = false;
    this.muzzleLight.intensity = 0;
    this.chargeLight.intensity = 0;
  }

  prewarm(renderer, weaponGroup = null) {
    if (!renderer) return;
    try {
      if (weaponGroup) {
        renderer.compile(weaponGroup, this.camera, this.scene);
      } else {
        renderer.compile(this.scene, this.camera);
      }
    } catch {
      // Ignore in headless environments
    }
  }

  dispose() {
    this.clearWeapon();
  }
}
