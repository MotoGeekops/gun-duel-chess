/**
 * Persistent Game & FPS Settings Manager
 * Pure + localStorage-backed so it works identically in browser and Node tests.
 */

import { clamp } from './battle/physics.js';
import {
  DEFAULT_SENSITIVITY,
  MIN_SENSITIVITY,
  MAX_SENSITIVITY,
  roundSensitivity,
  loadMouseSensitivity,
  saveMouseSensitivity
} from './battle/fpsController.js';

export const SETTINGS_STORAGE_KEY = 'gunDuelChess.settings.v1';
export const LOCKED_FPS_FOV = 103;

export const VALID_SHADOWS = ['off', 'low', 'medium', 'high'];
export const VALID_RES_SCALES = [0.5, 0.75, 1.0, 'native'];
export const VALID_ROOM_DETAILS = ['low', 'medium', 'high'];
export const VALID_SCREEN_SHAKES = ['off', 'low', 'full'];
export const VALID_TOUCH_MODES = ['auto', 'on', 'off'];
export const VALID_FPS_CAPS = [0, 30, 60, 120, 144];
export const VALID_CROSSHAIR_COLORS = {
  white: '#ffffff',
  cyan: '#55f2ff',
  green: '#39ff7a',
  yellow: '#ffe04d',
  red: '#ff3b5c'
};

export function getDefaultSettings() {
  return {
    // Video / FPS
    shadows: 'high',          // 'off' | 'low' | 'medium' | 'high'
    resolutionScale: 'native', // 0.5 | 0.75 | 1.0 | 'native'
    postProcessing: true,     // EffectComposer + UnrealBloomPass + ScreenFX
    roomDetail: 'high',       // 'low' | 'medium' | 'high'
    showFps: false,           // Live FPS counter overlay
    fpsCap: 0,                // 0 = Uncapped, or 30/60/120/144

    // Gameplay / FPS Controls
    fovLocked: LOCKED_FPS_FOV, // Locked to 103° (Valorant standard)
    sensitivity: DEFAULT_SENSITIVITY,
    invertY: false,
    bulletTracers: true,
    screenShake: 'full',      // 'off' | 'low' | 'full'
    crosshairColor: 'white',  // keyof VALID_CROSSHAIR_COLORS
    touchControls: 'auto',    // 'auto' | 'on' | 'off'
    trashTalk: true,          // CPU speech-bubble taunts

    // Audio
    muted: false,
    masterVolume: 1.0
  };
}

export function sanitizeSettings(raw = {}) {
  const def = getDefaultSettings();
  const s = { ...def };

  if (VALID_SHADOWS.includes(raw.shadows)) s.shadows = raw.shadows;
  if (raw.resolutionScale === 'native') {
    s.resolutionScale = 'native';
  } else if (VALID_RES_SCALES.includes(Number(raw.resolutionScale))) {
    s.resolutionScale = Number(raw.resolutionScale);
  }
  if (typeof raw.postProcessing === 'boolean') s.postProcessing = raw.postProcessing;
  if (VALID_ROOM_DETAILS.includes(raw.roomDetail)) s.roomDetail = raw.roomDetail;
  if (typeof raw.showFps === 'boolean') s.showFps = raw.showFps;
  if (VALID_FPS_CAPS.includes(Number(raw.fpsCap))) s.fpsCap = Number(raw.fpsCap);

  // FOV is always strictly locked to 103°
  s.fovLocked = LOCKED_FPS_FOV;

  if (Number.isFinite(Number(raw.sensitivity))) {
    s.sensitivity = roundSensitivity(Number(raw.sensitivity));
  }
  if (typeof raw.invertY === 'boolean') s.invertY = raw.invertY;
  if (typeof raw.bulletTracers === 'boolean') s.bulletTracers = raw.bulletTracers;
  if (typeof raw.trashTalk === 'boolean') s.trashTalk = raw.trashTalk;
  if (VALID_SCREEN_SHAKES.includes(raw.screenShake)) s.screenShake = raw.screenShake;
  if (typeof raw.crosshairColor === 'string' && raw.crosshairColor in VALID_CROSSHAIR_COLORS) {
    s.crosshairColor = raw.crosshairColor;
  }
  if (VALID_TOUCH_MODES.includes(raw.touchControls)) {
    s.touchControls = raw.touchControls;
  }

  if (typeof raw.muted === 'boolean') s.muted = raw.muted;
  if (Number.isFinite(Number(raw.masterVolume))) {
    s.masterVolume = clamp(Number(raw.masterVolume), 0, 1);
  }

  return s;
}

export function loadSettings() {
  const base = getDefaultSettings();
  base.sensitivity = loadMouseSensitivity();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return sanitizeSettings({ ...base, ...parsed });
      }
    }
  } catch {
    // Ignore storage / parse errors
  }
  return base;
}

export function saveSettings(settings) {
  const clean = sanitizeSettings(settings);
  saveMouseSensitivity(clean.sensitivity);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage errors
  }
  return clean;
}
