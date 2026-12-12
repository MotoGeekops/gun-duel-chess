/**
 * Camera Controller:
 * - Chess Mode: Smooth damped orbit camera with clamped polar angle & zoom.
 * - Cinematic Two-Stage FPS Swoop:
 *     Stage 1: Swoops down from board view to behind the human's fighter.
 *     Stage 2: Pushes smoothly into the fighter's eyes while widening FOV for FPS.
 * - Duel Mode:
 *     - First-person camera driven by fighter position/yaw/pitch + FOV kick & scope zoom.
 */

import * as THREE from 'three';

export const CHESS_FOV = 45;
export const FPS_LOCKED_HFOV = 103;

/**
 * Convert locked horizontal FOV (103°, Valorant standard) into Three.js vertical FOV
 * for the given aspect ratio (clamped for narrow split-screen panes so Hor+ stays clean).
 */
export function horizontalToVerticalFov(hfovDeg = FPS_LOCKED_HFOV, aspect = 16 / 9) {
  const safeAspect = Math.max(1.3333, Math.min(2.4, aspect || 16 / 9));
  const hRad = (hfovDeg * Math.PI) / 180;
  const vRad = 2 * Math.atan(Math.tan(hRad * 0.5) / safeAspect);
  return (vRad * 180) / Math.PI;
}

export const FPS_BASE_FOV = horizontalToVerticalFov(FPS_LOCKED_HFOV, 16 / 9);

export class CameraController {
  constructor(camera, domElement) {
    this.camera = camera;
    this.domElement = domElement;

    this.mode = 'menu'; // 'menu' | 'chess' | 'transition' | 'fps_swoop' | 'duel'

    // Chess orbit spherical state
    this.orbitTarget = new THREE.Vector3(0, 0, 0);
    this.theta = 0;
    this.phi = 0.88;
    this.radius = 22.5;

    this.targetTheta = 0;
    this.targetPhi = 0.88;
    this.targetRadius = 22.5;

    // Single-stage transition state
    this.transStartPos = new THREE.Vector3();
    this.transStartLook = new THREE.Vector3();
    this.transEndPos = new THREE.Vector3();
    this.transEndLook = new THREE.Vector3();
    this.transStartFov = CHESS_FOV;
    this.transEndFov = CHESS_FOV;
    this.transElapsed = 0;
    this.transDuration = 1.0;
    this.transOnComplete = null;

    // Two-stage FPS swoop state (Board -> Behind Fighter -> Into Eyes)
    this.swoopStartPos = new THREE.Vector3();
    this.swoopMidPos = new THREE.Vector3();
    this.swoopEndPos = new THREE.Vector3();
    this.swoopStartLook = new THREE.Vector3();
    this.swoopEndLook = new THREE.Vector3();
    this.swoopElapsed = 0;
    this.swoopDuration = 1.25;
    this.swoopOnComplete = null;

    this.currentLookAt = new THREE.Vector3(0, 0, 0);
    this.menuTime = 0;

    // Reusable scratch vectors (zero per-frame allocations)
    this._tmpOrbit = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._tmpForward = new THREE.Vector3();
    this._tmpFramed = new THREE.Vector3();

    // Drag orbit & multi-touch pinch-zoom input
    this.isDragging = false;
    this.dragMoved = false;
    this.lastX = 0;
    this.lastY = 0;
    this.activePointers = new Map();
    this.pinchLastDist = null;

    this._bindEvents();
    this._applyOrbitInstant();
  }

  _bindEvents() {
    this._onPointerDown = (e) => {
      if (this.mode !== 'chess') return;
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;

      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        this.isDragging = true;
        this.dragMoved = false;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        this.pinchLastDist = null;
      } else if (this.activePointers.size === 2) {
        // Two-finger pinch-to-zoom on mobile / touchscreens
        this.isDragging = false;
        this.dragMoved = true;
        const pts = Array.from(this.activePointers.values());
        this.pinchLastDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    };

    this._onPointerMove = (e) => {
      if (this.mode !== 'chess') return;
      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (this.activePointers.size >= 2) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.pinchLastDist !== null && dist > 10) {
          const delta = this.pinchLastDist - dist;
          this.targetRadius = THREE.MathUtils.clamp(this.targetRadius + delta * 0.055, 14.5, 31.0);
        }
        this.pinchLastDist = dist;
        this.dragMoved = true;
        return;
      }

      if (!this.isDragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      // Slightly more forgiving tap threshold on touchscreens so tapping pieces never misfires as drag
      const dragThresh = e.pointerType === 'touch' ? 8 : 3;
      if (Math.abs(dx) > dragThresh || Math.abs(dy) > dragThresh) {
        this.dragMoved = true;
      }
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.targetTheta -= dx * 0.0065;
      this.targetPhi = THREE.MathUtils.clamp(this.targetPhi - dy * 0.0055, 0.36, 1.24);
    };

    this._onPointerUp = (e) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.pinchLastDist = null;
      }
      if (this.activePointers.size === 0) {
        this.isDragging = false;
      } else if (this.activePointers.size === 1) {
        const remaining = Array.from(this.activePointers.values())[0];
        this.lastX = remaining.x;
        this.lastY = remaining.y;
      }
    };

    this._onWheel = (e) => {
      if (this.mode !== 'chess') return;
      e.preventDefault();
      this.targetRadius = THREE.MathUtils.clamp(this.targetRadius + e.deltaY * 0.015, 14.5, 31.0);
    };

    this._onContextMenu = (e) => {
      if (this.mode === 'chess' || this.mode === 'duel' || this.mode === 'fps_swoop') {
        e.preventDefault();
      }
    };

    this.domElement.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
    this.domElement.addEventListener('wheel', this._onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this._onContextMenu);
  }

  wasDragged() {
    return this.dragMoved;
  }

  _orbitPosition(theta, phi, radius, out = this._tmpOrbit) {
    return out.set(
      this.orbitTarget.x + radius * Math.sin(phi) * Math.sin(theta),
      this.orbitTarget.y + radius * Math.cos(phi),
      this.orbitTarget.z + radius * Math.sin(phi) * Math.cos(theta)
    );
  }

  _applyOrbitInstant() {
    const pos = this._orbitPosition(this.theta, this.phi, this.radius);
    this.camera.position.copy(pos);
    this.currentLookAt.copy(this.orbitTarget);
    this.camera.lookAt(this.currentLookAt);
  }

  _setFov(fov) {
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  setMenuMode() {
    this.mode = 'menu';
    this.targetPhi = 1.06;
    this.targetRadius = 19.5;
    this._setFov(CHESS_FOV);
  }

  setChessMode(sideView = 'w', snap = false) {
    this.mode = 'chess';
    this.targetTheta = sideView === 'b' ? Math.PI : 0;
    this.targetPhi = 0.84;
    this.targetRadius = 21.5;
    this._setFov(CHESS_FOV);
    if (snap) {
      this.theta = this.targetTheta;
      this.phi = this.targetPhi;
      this.radius = this.targetRadius;
      this._applyOrbitInstant();
    }
  }

  /**
   * Two-stage swoop from board view -> behind the human fighter -> push into fighter's eyes.
   */
  swoopToFirstPerson(fighterPos, enemyPos, eyeHeight = 1.05, duration = 1.2, onComplete = null) {
    this.mode = 'fps_swoop';
    this.swoopStartPos.copy(this.camera.position);
    this.swoopStartLook.copy(this.currentLookAt);

    const dir = this._tmpDir.subVectors(enemyPos, fighterPos);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();

    // Stage 1 landing spot: just behind and slightly above the human fighter
    this.swoopMidPos.set(
      fighterPos.x - dir.x * 2.7,
      eyeHeight + 1.35,
      fighterPos.z - dir.z * 2.7
    );

    // Stage 2 final spot: fighter's eyes
    this.swoopEndPos.set(fighterPos.x, eyeHeight, fighterPos.z);

    // Look directly toward opponent at eye/chest height
    this.swoopEndLook.set(enemyPos.x, Math.max(0.95, eyeHeight), enemyPos.z);

    this.swoopElapsed = 0;
    this.swoopDuration = Math.max(0.35, duration);
    this.swoopOnComplete = onComplete;
  }

  /**
   * Swoop back up to the tactical chess view from wherever the duel camera ended.
   */
  swoopToChess(sideView = 'w', duration = 0.85, onComplete = null) {
    // Capture current look direction so the transition starts smoothly from FPS orientation
    const forward = this._tmpForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.currentLookAt.copy(this.camera.position).addScaledVector(forward, 6.0);

    this.targetTheta = sideView === 'b' ? Math.PI : 0;
    this.targetPhi = 0.84;
    this.targetRadius = 21.5;
    const endPos = this._orbitPosition(this.targetTheta, this.targetPhi, this.targetRadius);
    this.startTransition(endPos, this.orbitTarget, duration, () => {
      this.theta = this.targetTheta;
      this.phi = this.targetPhi;
      this.radius = this.targetRadius;
      this._setFov(CHESS_FOV);
      this.mode = 'chess';
      if (onComplete) onComplete();
    }, this.camera.fov, CHESS_FOV);
  }

  startTransition(endPos, endLook, duration, onComplete, startFov = null, endFov = null) {
    this.mode = 'transition';
    this.transStartPos.copy(this.camera.position);
    this.transStartLook.copy(this.currentLookAt);
    this.transEndPos.copy(endPos);
    this.transEndLook.copy(endLook);
    this.transStartFov = startFov ?? this.camera.fov;
    this.transEndFov = endFov ?? this.camera.fov;
    this.transElapsed = 0;
    this.transDuration = Math.max(0.1, duration);
    this.transOnComplete = onComplete;
  }

  /**
   * Apply first-person eye transform to any Three.js PerspectiveCamera.
   * Uses YXZ Euler order so yaw + Math.PI aligns camera -Z with (sin(yaw), 0, cos(yaw))
   * and +pitch tilts cleanly upward.
   */
  applyFirstPersonToCamera(cam, x, eyeY, z, yaw, pitch, fov = FPS_BASE_FOV, roll = 0) {
    cam.position.set(x, eyeY, z);
    cam.rotation.order = 'YXZ';
    cam.rotation.y = yaw + Math.PI;
    cam.rotation.x = pitch;
    cam.rotation.z = roll;
    if (Math.abs(cam.fov - fov) > 0.02) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  update(dt) {
    if (this.mode === 'menu') {
      this.menuTime += dt;
      this.targetTheta += dt * 0.11;
      const breathingPhi = this.targetPhi + Math.sin(this.menuTime * 0.42) * 0.055;
      const k = 1 - Math.exp(-3.5 * dt);
      this.theta += (this.targetTheta - this.theta) * k;
      this.phi += (breathingPhi - this.phi) * k;
      this.radius += (this.targetRadius - this.radius) * k;
      this.camera.position.copy(this._orbitPosition(this.theta, this.phi, this.radius));

      // Offset look target slightly camera-left so the live chessboard sits majestically
      // in the open right-center viewport beside the left tactical menu rail
      const rightX = Math.cos(this.theta);
      const rightZ = -Math.sin(this.theta);
      const framedTarget = this._tmpFramed.set(
        this.orbitTarget.x - rightX * 3.6,
        this.orbitTarget.y + 0.55,
        this.orbitTarget.z - rightZ * 3.6
      );
      this.currentLookAt.lerp(framedTarget, k);
      this.camera.lookAt(this.currentLookAt);
      return;
    }

    if (this.mode === 'chess') {
      const k = 1 - Math.exp(-8 * dt);
      this.theta += (this.targetTheta - this.theta) * k;
      this.phi += (this.targetPhi - this.phi) * k;
      this.radius += (this.targetRadius - this.radius) * k;
      this.camera.position.copy(this._orbitPosition(this.theta, this.phi, this.radius));
      this.currentLookAt.lerp(this.orbitTarget, k);
      this.camera.lookAt(this.currentLookAt);
      return;
    }

    if (this.mode === 'fps_swoop') {
      this.swoopElapsed += dt;
      const rawT = Math.min(1, this.swoopElapsed / this.swoopDuration);
      const split = 0.62;

      if (rawT < split) {
        // Stage 1: Swoop down from board to behind the fighter
        const u = rawT / split;
        const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        this.camera.position.lerpVectors(this.swoopStartPos, this.swoopMidPos, ease);
        this.currentLookAt.lerpVectors(this.swoopStartLook, this.swoopEndLook, Math.min(1, ease * 1.1));
        this._setFov(THREE.MathUtils.lerp(CHESS_FOV, 56, ease));
      } else {
        // Stage 2: Push forward smoothly into the fighter's eyes (locked 103° horizontal FOV)
        const u = (rawT - split) / (1 - split);
        const ease = 1 - Math.pow(1 - u, 3);
        const lockedVfov = horizontalToVerticalFov(FPS_LOCKED_HFOV, this.camera.aspect);
        this.camera.position.lerpVectors(this.swoopMidPos, this.swoopEndPos, ease);
        this.currentLookAt.copy(this.swoopEndLook);
        this._setFov(THREE.MathUtils.lerp(56, lockedVfov, ease));
      }

      this.camera.lookAt(this.currentLookAt);

      if (rawT >= 1) {
        this.mode = 'duel';
        const cb = this.swoopOnComplete;
        this.swoopOnComplete = null;
        if (cb) cb();
      }
      return;
    }

    if (this.mode === 'transition') {
      this.transElapsed += dt;
      const rawT = Math.min(1, this.transElapsed / this.transDuration);
      const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

      this.camera.position.lerpVectors(this.transStartPos, this.transEndPos, t);
      this.currentLookAt.lerpVectors(this.transStartLook, this.transEndLook, t);
      this._setFov(THREE.MathUtils.lerp(this.transStartFov, this.transEndFov, t));
      this.camera.lookAt(this.currentLookAt);

      if (rawT >= 1) {
        const cb = this.transOnComplete;
        this.transOnComplete = null;
        if (cb) cb();
      }
    }
  }

  dispose() {
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    this.domElement.removeEventListener('wheel', this._onWheel);
    this.domElement.removeEventListener('contextmenu', this._onContextMenu);
  }
}
