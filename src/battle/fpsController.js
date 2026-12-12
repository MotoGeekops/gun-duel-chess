/**
 * First-Person Shooter Controller
 * - Pointer lock management, pause-on-unlock callback, persistent mouse sensitivity
 * - Pure keyboard mappers for vs CPU, Local 2P P1 (WASD + Mouse), and Local 2P P2 (IJKL + Arrows + Enter/RShift/Backspace)
 */

import { clamp, clampPitch, computeFpsMoveVector, normalizeAngle } from './physics.js';
import { resolveTouchEnabled } from './touchControls.js';

const SENS_STORAGE_KEY = 'gunDuelChess.mouseSensitivity';
export const DEFAULT_SENSITIVITY = 1.0;
export const MIN_SENSITIVITY = 0.05;
export const MAX_SENSITIVITY = 10.0;
const BASE_RAD_PER_PIXEL = 0.0022;

export function roundSensitivity(value) {
  return Math.round(clamp(Number(value), MIN_SENSITIVITY, MAX_SENSITIVITY) * 1000) / 1000;
}

export function loadMouseSensitivity() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SENS_STORAGE_KEY);
      if (raw !== null) {
        const parsed = parseFloat(raw);
        if (Number.isFinite(parsed)) {
          return roundSensitivity(parsed);
        }
      }
    }
  } catch {
    // Ignore storage access errors (private mode / sandboxed iframes)
  }
  return DEFAULT_SENSITIVITY;
}

export function saveMouseSensitivity(value) {
  const num = Number(value);
  const clamped = Number.isFinite(num) ? roundSensitivity(num) : DEFAULT_SENSITIVITY;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SENS_STORAGE_KEY, String(clamped));
    }
  } catch {
    // Ignore storage access errors
  }
  return clamped;
}

/**
 * Pure input reader for P1 in vs CPU mode (WASD move, Shift sprint, Space/E ability, Q ability 2,
 * F/X Ultimate, R reload).
 */
export function readCpuPlayerKeys(keys, yaw) {
  let forward = 0;
  let strafe = 0;
  if (keys.has('KeyW')) forward += 1;
  if (keys.has('KeyS')) forward -= 1;
  if (keys.has('KeyD')) strafe += 1;
  if (keys.has('KeyA')) strafe -= 1;

  const move = computeFpsMoveVector(forward, strafe, yaw);
  const sprint = (keys.has('ShiftLeft') || keys.has('ShiftRight')) && forward > 0;
  const ability = keys.has('Space') || keys.has('KeyE');
  const ability2 = keys.has('KeyQ');
  const ult = keys.has('KeyF') || keys.has('KeyX');
  const reload = keys.has('KeyR');

  return {
    moveX: move.x,
    moveZ: move.z,
    forward,
    strafe,
    sprint,
    ability,
    ability2,
    ult,
    reload
  };
}

/**
 * Pure input reader for P1 (left viewport) in Local 2P split-screen mode.
 * WASD move, Left Shift sprint, Space/E ability, Q ability 2, F/X Ultimate, R reload
 * (mouse look & left-click shoot handled by controller).
 */
export function readP1SplitKeys(keys, yaw) {
  let forward = 0;
  let strafe = 0;
  if (keys.has('KeyW')) forward += 1;
  if (keys.has('KeyS')) forward -= 1;
  if (keys.has('KeyD')) strafe += 1;
  if (keys.has('KeyA')) strafe -= 1;

  const move = computeFpsMoveVector(forward, strafe, yaw);
  const sprint = keys.has('ShiftLeft') && forward > 0;
  const ability = keys.has('Space') || keys.has('KeyE');
  const ability2 = keys.has('KeyQ');
  const ult = keys.has('KeyF') || keys.has('KeyX');
  const reload = keys.has('KeyR');

  return {
    moveX: move.x,
    moveZ: move.z,
    forward,
    strafe,
    sprint,
    ability,
    ability2,
    ult,
    reload
  };
}

/**
 * Pure input reader for P2 (right viewport) in Local 2P split-screen mode.
 * I/K forward/back, J/L strafe, Left/Right arrows turn, Up/Down arrows pitch,
 * Enter shoot, Right Shift ability, U ability 2, O Ultimate, Backspace reload.
 */
export function readP2KeyboardInput(keys, yaw) {
  let forward = 0;
  let strafe = 0;
  if (keys.has('KeyI')) forward += 1;
  if (keys.has('KeyK')) forward -= 1;
  if (keys.has('KeyL')) strafe += 1;
  if (keys.has('KeyJ')) strafe -= 1;

  let turnInput = 0;
  if (keys.has('ArrowLeft')) turnInput += 1;  // Turn left -> increase yaw
  if (keys.has('ArrowRight')) turnInput -= 1; // Turn right -> decrease yaw

  let pitchInput = 0;
  if (keys.has('ArrowUp')) pitchInput += 1;   // Look up -> increase pitch
  if (keys.has('ArrowDown')) pitchInput -= 1; // Look down -> decrease pitch

  const move = computeFpsMoveVector(forward, strafe, yaw);
  const fire = keys.has('Enter') || keys.has('NumpadEnter');
  const ability = keys.has('ShiftRight');
  const ability2 = keys.has('KeyU');
  const ult = keys.has('KeyO');
  const reload = keys.has('Backspace');

  return {
    moveX: move.x,
    moveZ: move.z,
    forward,
    strafe,
    turnInput,
    pitchInput,
    fire,
    ability,
    ability2,
    ult,
    reload
  };
}

export class FpsController {
  constructor(canvas, { onLockChange = null } = {}) {
    this.canvas = canvas;
    this.onLockChange = onLockChange;

    this.active = false;
    this.isLocked = false;
    this.sensitivity = loadMouseSensitivity();
    this.invertY = false;
    this.touchControlsSetting = 'auto';
    this.touchMode = resolveTouchEnabled('auto');

    this.keys = new Set();
    this.leftMouseDown = false;
    this.rightMouseDown = false;
    this.rightClickJustPressed = false;

    // Multi-touch FPS input state
    this.touchForward = 0;
    this.touchStrafe = 0;
    this.touchSprint = false;
    this.touchFire = false;
    this.touchAbilityJustPressed = false;
    this.touchAbility2JustPressed = false;
    this.touchUltJustPressed = false;
    this.touchReloadJustPressed = false;
    this.touchScoped = false;

    this.pendingDeltaX = 0;
    this.pendingDeltaY = 0;
    this.lastMouseDeltaX = 0;
    this.lastMouseDeltaY = 0;

    // Track whether lock was explicitly exited by the game (duel end) vs user Esc
    this._programmaticUnlock = false;

    this._bindEvents();
  }

  _bindEvents() {
    this._onKeyDown = (e) => {
      if (!this.active) return;
      if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) {
        return;
      }
      const code = e.code;
      if (
        code === 'Space' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Backspace'
      ) {
        e.preventDefault();
      }
      this.keys.add(code);
    };

    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
    };

    this._onMouseMove = (e) => {
      if (!this.active || !this.isLocked) return;
      // Guard against huge browser spikes on pointer lock acquisition
      const dx = clamp(e.movementX || 0, -250, 250);
      const dy = clamp(e.movementY || 0, -250, 250);
      this.pendingDeltaX += dx;
      this.pendingDeltaY += dy;
    };

    this._onMouseDown = (e) => {
      if (!this.active || this.touchMode) return;
      if (e.button === 0) {
        // Any click outside interactive UI (the VS card overlay covers the canvas during the intro) grabs the mouse.
        const onControl = e.target && e.target.closest && e.target.closest('button, input, select, a, label, .settings-backdrop, .pause-overlay, .touch-hud');
        if (!this.isLocked && !onControl) {
          this.requestLock();
        }
        if (this.isLocked) {
          this.leftMouseDown = true;
        }
      } else if (e.button === 2 && this.isLocked) {
        this.rightMouseDown = true;
        this.rightClickJustPressed = true;
      }
    };

    this._onMouseUp = (e) => {
      if (e.button === 0) this.leftMouseDown = false;
      if (e.button === 2) this.rightMouseDown = false;
    };

    this._onPointerLockChange = () => {
      const locked = document.pointerLockElement === this.canvas;
      const wasLocked = this.isLocked;
      this.isLocked = locked;

      if (!locked) {
        this.leftMouseDown = false;
        this.rightMouseDown = false;
        this.rightClickJustPressed = false;
        this.keys.clear();
        this.pendingDeltaX = 0;
        this.pendingDeltaY = 0;
      }

      if (this.onLockChange && locked !== wasLocked) {
        this.onLockChange(locked, this._programmaticUnlock);
      }
      this._programmaticUnlock = false;
    };

    this._onBlur = () => {
      this.keys.clear();
      this.leftMouseDown = false;
      this.rightMouseDown = false;
      this.rightClickJustPressed = false;
      this.pendingDeltaX = 0;
      this.pendingDeltaY = 0;
      this.resetTouchState();
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    document.addEventListener('pointerlockchange', this._onPointerLockChange);
    window.addEventListener('blur', this._onBlur);
  }

  setActive(active) {
    this.active = active;
    if (!active) {
      this.keys.clear();
      this.leftMouseDown = false;
      this.rightMouseDown = false;
      this.rightClickJustPressed = false;
      this.pendingDeltaX = 0;
      this.pendingDeltaY = 0;
      this.resetTouchState();
      this.exitLock();
    }
  }

  setTouchControlsMode(mode = 'auto') {
    this.touchControlsSetting = mode;
    this.touchMode = resolveTouchEnabled(mode);
    if (!this.touchMode) {
      this.resetTouchState();
    }
    return this.touchMode;
  }

  resetTouchState() {
    this.touchForward = 0;
    this.touchStrafe = 0;
    this.touchSprint = false;
    this.touchFire = false;
    this.touchAbilityJustPressed = false;
    this.touchAbility2JustPressed = false;
    this.touchUltJustPressed = false;
    this.touchReloadJustPressed = false;
    this.touchScoped = false;
  }

  setTouchMove(forward, strafe, sprint = false) {
    this.touchForward = clamp(forward, -1, 1);
    this.touchStrafe = clamp(strafe, -1, 1);
    this.touchSprint = Boolean(sprint);
  }

  addLookDelta(dx, dy) {
    if (!this.active) return;
    this.pendingDeltaX += clamp(dx || 0, -250, 250);
    this.pendingDeltaY += clamp(dy || 0, -250, 250);
  }

  triggerTouchAbility() {
    this.touchAbilityJustPressed = true;
  }

  triggerTouchAbility2() {
    this.touchAbility2JustPressed = true;
  }

  triggerTouchUlt() {
    this.touchUltJustPressed = true;
  }

  consumeTouchAbility2() {
    const v = this.touchAbility2JustPressed;
    this.touchAbility2JustPressed = false;
    return v;
  }

  consumeTouchUlt() {
    const v = this.touchUltJustPressed;
    this.touchUltJustPressed = false;
    return v;
  }

  triggerTouchReload() {
    this.touchReloadJustPressed = true;
  }

  consumeTouchAbility() {
    const v = this.touchAbilityJustPressed;
    this.touchAbilityJustPressed = false;
    return v;
  }

  consumeTouchReload() {
    const v = this.touchReloadJustPressed;
    this.touchReloadJustPressed = false;
    return v;
  }

  setSensitivity(value) {
    this.sensitivity = saveMouseSensitivity(value);
    return this.sensitivity;
  }

  setInvertY(invert) {
    this.invertY = Boolean(invert);
  }

  requestLock() {
    if (!this.canvas || !this.canvas.requestPointerLock) return false;
    try {
      const res = this.canvas.requestPointerLock();
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  exitLock() {
    if (document.pointerLockElement === this.canvas && document.exitPointerLock) {
      this._programmaticUnlock = true;
      try {
        document.exitPointerLock();
      } catch {
        this._programmaticUnlock = false;
      }
    }
  }

  /**
   * Consume accumulated mouse deltas and apply to fighter's yaw & pitch.
   * `zoomScale` slows mouse look when Bishop sniper scope is zoomed.
   */
  applyMouseLook(fighter, zoomScale = 1.0) {
    const dx = this.pendingDeltaX;
    const dy = this.pendingDeltaY;
    this.pendingDeltaX = 0;
    this.pendingDeltaY = 0;
    this.lastMouseDeltaX = dx;
    this.lastMouseDeltaY = dy;

    if (dx === 0 && dy === 0) return;
    const scale = BASE_RAD_PER_PIXEL * this.sensitivity * zoomScale;
    const ySign = this.invertY ? 1 : -1;
    fighter.yaw = normalizeAngle(fighter.yaw - dx * scale);
    fighter.pitch = clampPitch((fighter.pitch || 0) + dy * scale * ySign);
  }

  consumeRightClickJustPressed() {
    const v = this.rightClickJustPressed;
    this.rightClickJustPressed = false;
    return v;
  }

  dispose() {
    this.setActive(false);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    document.removeEventListener('pointerlockchange', this._onPointerLockChange);
    window.removeEventListener('blur', this._onBlur);
  }
}
