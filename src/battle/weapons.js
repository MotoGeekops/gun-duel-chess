/**
 * Weapon & Ability Balance Table for all 6 Chess Piece Archetypes.
 * Higher rank = stronger weapon & higher HP, while Pawns stay fast and agile.
 */

export const PIECE_FIGHTER_CONFIG = {
  p: {
    name: 'Pawn',
    hp: 100,
    speed: 6.4,
    radius: 0.44,
    weaponName: 'Tactical Pistol',
    weaponDesc: 'Hitscan semi-auto sidearm, crisp accuracy & fast reload',
    hitscan: true,
    maxRange: 95,
    damage: 10,
    fireRate: 0.32,
    projSpeed: 220,
    projRadius: 0.08,
    projColor: 0xffe484,
    tracerColor: 0xfff3c8,
    tracerVaporColor: 0xeee8da,
    tracerOpacity: 0.58,
    tracerVaporOpacity: 0.2,
    tracerDuration: 0.17,
    tracerThickness: 0.95,
    pellets: 1,
    spread: 0.012,
    ammo: 8,
    reloadTime: 1.05,
    pierce: 0,
    splashRadius: 0,
    spinUp: 0,
    chargeTime: 0,
    preferredRange: 5.5,
    abilityName: 'Dash',
    abilityDesc: 'Burst of speed + brief invulnerability',
    abilityCooldown: 4.0
  },
  n: {
    name: 'Knight',
    hp: 150,
    speed: 6.1,
    radius: 0.50,
    weaponName: 'Combat Shotgun',
    weaponDesc: '8-pellet tight hitscan blast — lethal after a Leap Slam',
    hitscan: true,
    maxRange: 20,
    damage: 4,
    fireRate: 0.85,
    projSpeed: 185,
    projRadius: 0.07,
    projColor: 0xffa64d,
    tracerColor: 0xffe2b8,
    tracerVaporColor: 0xe6dcd0,
    tracerOpacity: 0.48,
    tracerVaporOpacity: 0.15,
    tracerDuration: 0.14,
    tracerThickness: 0.72,
    pellets: 8,
    spread: 0.105,
    ammo: 5,
    reloadTime: 1.22,
    pierce: 0,
    splashRadius: 0,
    spinUp: 0,
    chargeTime: 0,
    preferredRange: 3.4,
    abilityName: 'Leap Slam',
    abilityDesc: 'Long soaring leap over cover with up to 22 AoE slam damage on landing',
    abilityCooldown: 6.5
  },
  b: {
    name: 'Bishop',
    hp: 135,
    speed: 5.2,
    radius: 0.48,
    weaponName: 'Sniper Rifle',
    weaponDesc: 'High-precision scoped rifle; pinpoint when zoomed, loose from the hip',
    hitscan: true,
    maxRange: 110,
    damage: 28,
    fireRate: 1.45,
    projSpeed: 320,
    projRadius: 0.08,
    projColor: 0x7df9ff,
    tracerColor: 0xdcfaff,
    tracerVaporColor: 0xd4eef5,
    tracerOpacity: 0.72,
    tracerVaporOpacity: 0.28,
    tracerDuration: 0.32,
    tracerThickness: 1.25,
    pellets: 1,
    spread: 0.048,
    scopedSpread: 0.0018,
    ammo: 3,
    reloadTime: 1.75,
    pierce: 0,
    splashRadius: 0,
    spinUp: 0,
    chargeTime: 0,
    preferredRange: 9.0,
    abilityName: 'Blink',
    abilityDesc: 'Short diagonal teleport with a brief dodge window',
    abilityCooldown: 7.0
  },
  r: {
    name: 'Rook',
    hp: 220,
    speed: 4.3,
    radius: 0.54,
    weaponName: 'Rocket Launcher',
    weaponDesc: 'High-explosive warheads with heavy splash damage',
    hitscan: false,
    maxRange: 100,
    damage: 34,
    fireRate: 1.35,
    projSpeed: 19.5,
    projRadius: 0.22,
    projColor: 0xff5a36,
    pellets: 1,
    spread: 0.015,
    ammo: 3,
    reloadTime: 1.75,
    pierce: 0,
    splashRadius: 2.5,
    spinUp: 0,
    chargeTime: 0,
    preferredRange: 6.8,
    abilityName: 'Fortify',
    abilityDesc: 'Deploy a bullet-blocking shield wall for 4s',
    abilityCooldown: 8.0
  },
  q: {
    name: 'Queen',
    hp: 240,
    speed: 4.9,
    radius: 0.54,
    weaponName: 'Rotary Minigun',
    weaponDesc: 'Spins up to unleash a relentless hitscan hail of bullets',
    hitscan: true,
    maxRange: 95,
    damage: 4,
    fireRate: 0.09,
    projSpeed: 240,
    projRadius: 0.07,
    projColor: 0xffd166,
    tracerColor: 0xffedb8,
    tracerVaporColor: 0xece6d8,
    tracerOpacity: 0.46,
    tracerVaporOpacity: 0.14,
    tracerDuration: 0.13,
    tracerThickness: 0.8,
    pellets: 1,
    spread: 0.068,
    ammo: 40,
    reloadTime: 1.95,
    pierce: 0,
    splashRadius: 0,
    spinUp: 0.45,
    chargeTime: 0,
    preferredRange: 6.2,
    abilityName: 'Grenade Barrage',
    abilityDesc: 'Hurls 3 bouncing grenades in a wide fan',
    abilityCooldown: 8.0
  },
  k: {
    name: 'King',
    hp: 400,
    speed: 4.5,
    radius: 0.58,
    weaponName: 'Golden Plasma Cannon',
    weaponDesc: 'Charged royal plasma orb with heavy impact & blast',
    hitscan: false,
    maxRange: 100,
    damage: 40,
    fireRate: 1.05,
    projSpeed: 34,
    projRadius: 0.26,
    projColor: 0x4ef6ff,
    pellets: 1,
    spread: 0.01,
    ammo: 4,
    reloadTime: 1.65,
    pierce: 0,
    splashRadius: 1.7,
    spinUp: 0,
    chargeTime: 0.38,
    preferredRange: 6.5,
    abilityName: 'Royal Guard',
    abilityDesc: 'Absorbing shield bubble (75 HP) + 30 temporary HP for 5s',
    abilityCooldown: 10.0
  }
};

/**
 * Multi-ability kits, tuned for the 60s duel clock (DUEL_TIME_LIMIT = 60).
 * Slot 0 = signature ability (E / Space / RMB), slot 1 = tactical (Q), slot 2 = Ultimate (F / X).
 * Pawns carry 2 abilities (no Ultimate). Every Ultimate starts at 50% of its cooldown so it comes
 * online right as the mid-duel climax hits (~46–48s on the clock), with room for a second one late.
 */
const ABILITY_KITS = {
  p: [
    { id: 'dash', icon: 'dash', shortName: 'Dash', initialCooldown: 0, duration: 0.26 },
    {
      id: 'surge', icon: 'surge', name: 'Promotion Surge', shortName: 'Surge',
      desc: 'Instant reload +2 overcharged rounds; 3.5s of faster fire, +18% speed and +2 damage per shot',
      cooldown: 9.0, initialCooldown: 0, duration: 3.5
    }
  ],
  n: [
    { id: 'leap', icon: 'leap', shortName: 'Leap', initialCooldown: 0, duration: 0.58 },
    {
      id: 'joust', icon: 'joust', name: 'Iron Joust', shortName: 'Joust',
      desc: 'Brace, then lance-rush forward: 50% damage taken, smashes cover, 22 damage + heavy knockback on contact',
      cooldown: 8.5, initialCooldown: 0, duration: 0.38
    },
    {
      id: 'stampede', icon: 'stampede', name: 'Stampede Cataclysm', shortName: 'Stampede',
      desc: 'War-horn wind-up, then 3 spectral cavalry crests tear forward: up to 42 damage, knockback, cover smashed; instant reload + Berserk Stride',
      cooldown: 24.0, initialCooldown: 12.0, isUlt: true, duration: 3.0
    }
  ],
  b: [
    { id: 'blink', icon: 'blink', shortName: 'Blink', initialCooldown: 0, duration: 0.16 },
    {
      id: 'prism', icon: 'prism', name: 'Prism Snare', shortName: 'Prism',
      desc: 'Throw an arcane crystal that anchors into a 2.8u snare totem for 5s: 14 zap damage and 42% slow inside (25 HP, destructible)',
      cooldown: 9.5, initialCooldown: 0, duration: 5.0
    },
    {
      id: 'rail', icon: 'rail', name: 'Astral Rail', shortName: 'Rail',
      desc: '0.65s telegraphed charge, then a full-range beam that pierces ALL wooden cover for 58 damage (a Fortify wall dampens it to 22)',
      cooldown: 26.0, initialCooldown: 13.0, isUlt: true, duration: 0.65
    }
  ],
  r: [
    { id: 'fortify', icon: 'fortify', shortName: 'Fortify', initialCooldown: 0, duration: 4.0 },
    {
      id: 'mortar', icon: 'mortar', name: 'Siege Mortar', shortName: 'Mortar',
      desc: 'Lob a high-arc shell over cover: 3.2u blast for 20 damage, heavy knockback, concussive slow and cover damage',
      cooldown: 9.0, initialCooldown: 0, duration: 0
    },
    {
      id: 'bastion', icon: 'barrageUlt', name: 'Bastion Overdrive', shortName: 'Bastion',
      desc: 'Gain 40 armor and call 5 telegraphed artillery shells into a 4.5u siege zone (22 splash damage each)',
      cooldown: 26.0, initialCooldown: 13.0, isUlt: true, duration: 3.5
    }
  ],
  q: [
    { id: 'grenade', icon: 'barrage', shortName: 'Barrage', initialCooldown: 0, duration: 0 },
    {
      id: 'omnistep', icon: 'omnistep', name: 'Omni-Step', shortName: 'Omni-Step',
      desc: 'Combat vault in any direction keeping full spin-up, +10 ammo and an automatic 3-round fan sweep on landing',
      cooldown: 7.5, initialCooldown: 0, duration: 0.30
    },
    {
      id: 'overdrive', icon: 'overdrive', name: 'Monarch Overdrive', shortName: 'Overdrive',
      desc: '4.5s bullet hell: bottomless ammo, instant spin, 1.35x fire rate, tighter spread, every 5th shot micro-explodes',
      cooldown: 25.0, initialCooldown: 12.5, isUlt: true, duration: 4.5
    }
  ],
  k: [
    { id: 'royal', icon: 'guard', shortName: 'Guard', initialCooldown: 0, duration: 5.0 },
    {
      id: 'decree', icon: 'decree', name: 'Royal Decree', shortName: 'Decree',
      desc: '4.8u golden shockwave: 18 damage, strong knockback, slow, and vaporizes every enemy projectile in range',
      cooldown: 9.0, initialCooldown: 0, duration: 0.16
    },
    {
      id: 'supernova', icon: 'supernova', name: 'Checkmate Supernova', shortName: 'Supernova',
      desc: 'Charge a slow solar singularity that zaps nearby foes and obliterates cover, then detonates for up to 48 damage',
      cooldown: 28.0, initialCooldown: 14.0, isUlt: true, duration: 3.2
    }
  ]
};

for (const type of Object.keys(ABILITY_KITS)) {
  const cfg = PIECE_FIGHTER_CONFIG[type];
  cfg.abilities = ABILITY_KITS[type].map((a, slot) => {
    const base = slot === 0
      ? { name: cfg.abilityName, desc: cfg.abilityDesc, cooldown: cfg.abilityCooldown }
      : {};
    return Object.freeze({
      slot,
      isUlt: false,
      duration: 0,
      ...base,
      ...a
    });
  });
}

/** Keyboard keycap labels per ability slot, per input scheme. */
export const ABILITY_SLOT_KEYS = Object.freeze({
  cpu: ['E', 'Q', 'F'],
  p1: ['E', 'Q', 'F'],
  p2: ['R-SHF', 'U', 'O']
});

/** Ability descriptor for a piece type + slot (null when the piece has no such slot). */
export function getAbility(type, slot) {
  const cfg = PIECE_FIGHTER_CONFIG[type];
  return (cfg && cfg.abilities && cfg.abilities[slot]) || null;
}

/** The piece's Ultimate descriptor, or null (Pawns have none). */
export function getUltimate(type) {
  const cfg = PIECE_FIGHTER_CONFIG[type];
  if (!cfg || !cfg.abilities) return null;
  for (let i = 0; i < cfg.abilities.length; i++) if (cfg.abilities[i].isUlt) return cfg.abilities[i];
  return null;
}
