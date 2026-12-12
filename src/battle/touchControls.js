/**
 * Multi-Touch Mobile FPS Controls:
 * - Pure device detection & virtual thumbstick math (unit-testable under Node)
 * - Pointer-captured multi-touch DOM binder:
 *     Left zone: floating analog movement stick with auto-sprint rim
 *     Right zone: direct touch-drag aim pad
 *     Action buttons: aim-while-firing Fire button, Ability, Reload, Sniper Scope toggle, Pause
 */

import { clamp } from './physics.js';

export const TOUCH_LOOK_GAIN = 1.65;

/**
 * Detect whether the current browser environment is a touch-primary mobile / tablet device.
 */
export function detectTouchDevice() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors
  }
  const hasTouch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent || '');
  return Boolean(mobileUA || (hasTouch && window.innerWidth <= 1180));
}

/**
 * Resolve final touch-controls active flag from setting ('auto' | 'on' | 'off').
 */
export function resolveTouchEnabled(mode = 'auto') {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return detectTouchDevice();
}

/**
 * Pure virtual joystick displacement -> analog FPS move vector + auto-sprint flag.
 * `dx` right (+), `dy` down (+). Returns `{ forward, strafe, magnitude, sprinting, clampedX, clampedY }`.
 */
export function computeVirtualStickVector(dx, dy, maxRadius = 48, deadzone = 0.14) {
  const r = Math.max(1, maxRadius);
  const rawDist = Math.hypot(dx, dy);
  if (rawDist < 1e-6) {
    return { forward: 0, strafe: 0, magnitude: 0, sprinting: false, clampedX: 0, clampedY: 0 };
  }

  const clampedDist = Math.min(rawDist, r);
  const nx = dx / rawDist;
  const ny = dy / rawDist;
  const clampedX = nx * clampedDist;
  const clampedY = ny * clampedDist;

  const rawMag = clampedDist / r;
  if (rawMag <= deadzone) {
    return { forward: 0, strafe: 0, magnitude: 0, sprinting: false, clampedX, clampedY };
  }

  // Smoothly rescale past deadzone to [0..1]
  const normMag = clamp((rawMag - deadzone) / (1 - deadzone), 0, 1);
  const forward = -ny * normMag;
  const strafe = nx * normMag;
  const sprinting = forward > 0.78 && rawMag >= 0.88;

  return {
    forward,
    strafe,
    magnitude: normMag,
    sprinting,
    clampedX,
    clampedY
  };
}

/**
 * Bind multi-touch virtual joystick, right aim-drag pad, and FPS action buttons onto the Duel HUD.
 * Returns a cleanup callback.
 */
export function bindTouchControls(root, fpsCtrl, { onPause = null } = {}) {
  if (!root || !fpsCtrl) return () => {};

  const joyZone = root.querySelector('#touch-joy-zone');
  const joyBase = root.querySelector('#touch-joy-base');
  const joyKnob = root.querySelector('#touch-joy-knob');
  const aimZone = root.querySelector('#touch-aim-zone');
  const fireBtn = root.querySelector('#touch-btn-fire');
  const abilityBtn = root.querySelector('#touch-btn-ability');
  const ability2Btn = root.querySelector('#touch-btn-ability2');
  const ultBtn = root.querySelector('#touch-btn-ult');
  const reloadBtn = root.querySelector('#touch-btn-reload');
  const scopeBtn = root.querySelector('#touch-btn-scope');
  const pauseBtn = root.querySelector('#touch-btn-pause');

  const MAX_STICK_RADIUS = 46;
  let joyPointerId = null;
  let joyOriginX = 0;
  let joyOriginY = 0;

  let aimPointerId = null;
  let aimLastX = 0;
  let aimLastY = 0;

  let firePointerId = null;
  let fireLastX = 0;
  let fireLastY = 0;

  const resetStick = () => {
    joyPointerId = null;
    fpsCtrl.setTouchMove(0, 0, false);
    if (joyBase) {
      joyBase.classList.remove('active', 'sprinting');
      joyBase.style.left = '';
      joyBase.style.top = '';
    }
    if (joyKnob) {
      joyKnob.style.transform = 'translate(-50%, -50%)';
    }
  };

  // --- Left Thumb: Floating Analog Movement Joystick ---
  if (joyZone && joyBase && joyKnob) {
    joyZone.addEventListener('pointerdown', (e) => {
      if (joyPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      joyPointerId = e.pointerId;
      try { joyZone.setPointerCapture(e.pointerId); } catch {}

      const rect = joyZone.getBoundingClientRect();
      const localX = clamp(e.clientX - rect.left, 56, Math.max(56, rect.width - 56));
      const localY = clamp(e.clientY - rect.top, 56, Math.max(56, rect.height - 56));
      joyOriginX = rect.left + localX;
      joyOriginY = rect.top + localY;

      joyBase.style.left = `${localX}px`;
      joyBase.style.top = `${localY}px`;
      joyBase.classList.add('active');
      joyKnob.style.transform = 'translate(-50%, -50%)';
      fpsCtrl.setTouchMove(0, 0, false);
    });

    joyZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== joyPointerId) return;
      e.preventDefault();
      const stick = computeVirtualStickVector(
        e.clientX - joyOriginX,
        e.clientY - joyOriginY,
        MAX_STICK_RADIUS
      );
      joyKnob.style.transform = `translate(calc(-50% + ${stick.clampedX.toFixed(1)}px), calc(-50% + ${stick.clampedY.toFixed(1)}px))`;
      joyBase.classList.toggle('sprinting', stick.sprinting);
      fpsCtrl.setTouchMove(stick.forward, stick.strafe, stick.sprinting);
    });

    const endJoy = (e) => {
      if (e.pointerId !== joyPointerId) return;
      resetStick();
    };
    joyZone.addEventListener('pointerup', endJoy);
    joyZone.addEventListener('pointercancel', endJoy);
  }

  // --- Right Area: Touch-Drag Aim Look Pad ---
  if (aimZone) {
    aimZone.addEventListener('pointerdown', (e) => {
      if (aimPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      aimPointerId = e.pointerId;
      aimLastX = e.clientX;
      aimLastY = e.clientY;
      try { aimZone.setPointerCapture(e.pointerId); } catch {}
    });

    aimZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== aimPointerId) return;
      e.preventDefault();
      const dx = e.clientX - aimLastX;
      const dy = e.clientY - aimLastY;
      aimLastX = e.clientX;
      aimLastY = e.clientY;
      fpsCtrl.addLookDelta(dx * TOUCH_LOOK_GAIN, dy * TOUCH_LOOK_GAIN);
    });

    const endAim = (e) => {
      if (e.pointerId !== aimPointerId) return;
      aimPointerId = null;
    };
    aimZone.addEventListener('pointerup', endAim);
    aimZone.addEventListener('pointercancel', endAim);
  }

  // --- FIRE Button (Hold to Shoot + Drag While Holding to Track Targets!) ---
  if (fireBtn) {
    fireBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      firePointerId = e.pointerId;
      fireLastX = e.clientX;
      fireLastY = e.clientY;
      try { fireBtn.setPointerCapture(e.pointerId); } catch {}
      fireBtn.classList.add('pressed');
      fpsCtrl.touchFire = true;
    });

    fireBtn.addEventListener('pointermove', (e) => {
      if (e.pointerId !== firePointerId) return;
      e.preventDefault();
      const dx = e.clientX - fireLastX;
      const dy = e.clientY - fireLastY;
      fireLastX = e.clientX;
      fireLastY = e.clientY;
      fpsCtrl.addLookDelta(dx * TOUCH_LOOK_GAIN, dy * TOUCH_LOOK_GAIN);
    });

    const endFire = (e) => {
      if (e.pointerId !== firePointerId) return;
      firePointerId = null;
      fireBtn.classList.remove('pressed');
      fpsCtrl.touchFire = false;
    };
    fireBtn.addEventListener('pointerup', endFire);
    fireBtn.addEventListener('pointercancel', endFire);
  }

  // --- ABILITY Button ---
  if (abilityBtn) {
    abilityBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      abilityBtn.classList.add('pressed');
      fpsCtrl.triggerTouchAbility();
    });
    const endAb = () => abilityBtn.classList.remove('pressed');
    abilityBtn.addEventListener('pointerup', endAb);
    abilityBtn.addEventListener('pointercancel', endAb);
  }

  // --- ABILITY 2 / ULTIMATE Buttons ---
  const bindTap = (btn, trigger) => {
    if (!btn) return;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.classList.add('pressed');
      trigger();
    });
    const end = () => btn.classList.remove('pressed');
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
  };
  bindTap(ability2Btn, () => fpsCtrl.triggerTouchAbility2());
  bindTap(ultBtn, () => fpsCtrl.triggerTouchUlt());

  // --- RELOAD Button ---
  if (reloadBtn) {
    reloadBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      reloadBtn.classList.add('pressed');
      fpsCtrl.triggerTouchReload();
    });
    const endRel = () => reloadBtn.classList.remove('pressed');
    reloadBtn.addEventListener('pointerup', endRel);
    reloadBtn.addEventListener('pointercancel', endRel);
  }

  // --- BISHOP SNIPER SCOPE Toggle ---
  if (scopeBtn) {
    scopeBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fpsCtrl.touchScoped = !fpsCtrl.touchScoped;
      scopeBtn.classList.toggle('active', fpsCtrl.touchScoped);
    });
  }

  // --- PAUSE Button ---
  if (pauseBtn) {
    pauseBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (onPause) onPause();
    });
  }

  return () => {
    resetStick();
    fpsCtrl.resetTouchState();
  };
}
