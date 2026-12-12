/**
 * Real Weapon & Sci-Fi Laser Blaster Sound Effects Catalog.
 *
 * All 12 clips live locally under `public/audio/weapons/*.mp3`,
 * trimmed to zero-latency combat transients and loudness-normalized:
 * - Real firearm shots & rocket launch: OpenGameArt (Michel Baradari, CC-BY 3.0;
 *   Vincent Sevedge live-fire Mosin-Nagant bolt-action sniper, CC-BY 3.0)
 * - Real mechanical weapon reloads: OpenGameArt (CC0 Public Domain)
 * - King Laser Blaster (charge, heavy blaster fire, energy-cell reload), shotgun pump rack,
 *   & battlefield explosion: Mixkit (free royalty-free Mixkit Sound Effects License)
 */

import { resolveUltVoiceUrl } from './ultVoices.js';

export const WEAPON_SFX_FILES = Object.freeze({
  pistol:        'audio/weapons/pistol.mp3',
  shotgun:       'audio/weapons/shotgun.mp3',
  sniper:        'audio/weapons/sniper.mp3',
  rocket:        'audio/weapons/rocket.mp3',
  explosion:     'audio/weapons/explosion.mp3',
  minigun:       'audio/weapons/minigun.mp3',
  laserCharge:   'audio/weapons/laser-charge.mp3',
  laserFire:     'audio/weapons/laser-fire.mp3',
  reloadPistol:  'audio/weapons/reload-pistol.mp3',
  reloadShotgun: 'audio/weapons/reload-shotgun.mp3',
  reloadRifle:   'audio/weapons/reload-rifle.mp3',
  reloadLaser:   'audio/weapons/reload-laser.mp3'
});

export const PIECE_RELOAD_SFX_KEY = Object.freeze({
  p: 'reloadPistol',
  n: 'reloadShotgun',
  b: 'reloadRifle',
  r: 'reloadRifle',
  q: 'reloadRifle',
  k: 'reloadLaser'
});

export const PIECE_WEAPON_SFX_KEYS = Object.freeze({
  p: Object.freeze(['pistol', 'reloadPistol']),
  n: Object.freeze(['shotgun', 'reloadShotgun']),
  b: Object.freeze(['sniper', 'reloadRifle']),
  r: Object.freeze(['rocket', 'explosion', 'reloadRifle']),
  q: Object.freeze(['minigun', 'explosion', 'reloadRifle']),
  k: Object.freeze(['laserCharge', 'laserFire', 'explosion', 'reloadLaser'])
});

export function resolveWeaponSfxUrl(relFile) {
  return resolveUltVoiceUrl(relFile);
}

/** Deduplicated relative MP3 paths for the given piece types (or all 12 weapon SFX). */
export function getWeaponSfxFiles(pieceTypes = null) {
  const out = [];
  const seen = new Set();
  const keys = Array.isArray(pieceTypes) && pieceTypes.length
    ? pieceTypes.flatMap((t) => PIECE_WEAPON_SFX_KEYS[t] || [])
    : Object.keys(WEAPON_SFX_FILES);

  for (let i = 0; i < keys.length; i++) {
    const file = WEAPON_SFX_FILES[keys[i]];
    if (file && !seen.has(file)) {
      seen.add(file);
      out.push(file);
    }
  }
  return out;
}
