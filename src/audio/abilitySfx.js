/**
 * Modern Anime Ability Sound Effects Catalog.
 *
 * All 26 clips live locally under `public/audio/abilities/*.mp3`
 * (sourced from SoundEffect-Lab / 効果音ラボ free battle/anime/machine material,
 * trimmed to crisp combat timings and loudness-normalized).
 */

import { resolveUltVoiceUrl } from './ultVoices.js';

export const ABILITY_SFX_FILES = Object.freeze({
  ultFlash:     'audio/abilities/ult-flash.mp3',
  ultReady:     'audio/abilities/ult-ready.mp3',
  dash:         'audio/abilities/dash.mp3',
  surge:        'audio/abilities/surge.mp3',
  leap:         'audio/abilities/leap.mp3',
  leapLand:     'audio/abilities/leap-land.mp3',
  joustRush:    'audio/abilities/joust-rush.mp3',
  joustHit:     'audio/abilities/joust-hit.mp3',
  stampede:     'audio/abilities/stampede.mp3',
  blink:        'audio/abilities/blink.mp3',
  prismAnchor:  'audio/abilities/prism-anchor.mp3',
  prismZap:     'audio/abilities/prism-zap.mp3',
  railCharge:   'audio/abilities/rail-charge.mp3',
  railFire:     'audio/abilities/rail-fire.mp3',
  fortify:      'audio/abilities/fortify.mp3',
  shatter:      'audio/abilities/shatter.mp3',
  mortarLaunch: 'audio/abilities/mortar-launch.mp3',
  heavyBlast:   'audio/abilities/heavy-blast.mp3',
  bastion:      'audio/abilities/bastion.mp3',
  barrage:      'audio/abilities/barrage.mp3',
  omnistep:     'audio/abilities/omnistep.mp3',
  overdrive:    'audio/abilities/overdrive.mp3',
  royalGuard:   'audio/abilities/royal-guard.mp3',
  royalDecree:  'audio/abilities/royal-decree.mp3',
  novaCharge:   'audio/abilities/nova-charge.mp3',
  novaBlast:    'audio/abilities/nova-blast.mp3'
});

export const PIECE_ABILITY_SFX_KEYS = Object.freeze({
  p: Object.freeze(['dash', 'surge']),
  n: Object.freeze(['leap', 'leapLand', 'joustRush', 'joustHit', 'stampede', 'ultFlash', 'ultReady']),
  b: Object.freeze(['blink', 'prismAnchor', 'prismZap', 'shatter', 'railCharge', 'railFire', 'ultFlash', 'ultReady']),
  r: Object.freeze(['fortify', 'shatter', 'mortarLaunch', 'heavyBlast', 'bastion', 'ultFlash', 'ultReady']),
  q: Object.freeze(['barrage', 'heavyBlast', 'omnistep', 'overdrive', 'ultFlash', 'ultReady']),
  k: Object.freeze(['royalGuard', 'shatter', 'royalDecree', 'novaCharge', 'novaBlast', 'ultFlash', 'ultReady'])
});

export function resolveAbilitySfxUrl(relFile) {
  return resolveUltVoiceUrl(relFile);
}

/** Deduplicated relative MP3 paths for the given piece types (or all 26 ability SFX). */
export function getAbilitySfxFiles(pieceTypes = null) {
  const out = [];
  const seen = new Set();
  const keys = Array.isArray(pieceTypes) && pieceTypes.length
    ? pieceTypes.flatMap((t) => PIECE_ABILITY_SFX_KEYS[t] || [])
    : Object.keys(ABILITY_SFX_FILES);

  for (let i = 0; i < keys.length; i++) {
    const file = ABILITY_SFX_FILES[keys[i]];
    if (file && !seen.has(file)) {
      seen.add(file);
      out.push(file);
    }
  }
  return out;
}
