/**
 * Japanese Anime Ultimate Voice-Over & Graphic English Cut-In Metadata.
 *
 * Audio assets live locally under `public/audio/ult/*.mp3`:
 * - Knight, Bishop, Queen: SoundEffect-Lab (soundeffect-lab.info, free game voice material)
 * - Rook, King: YouFulca (youfulca.com, free game voice material; credited in README)
 */

export const ULT_VOICE_CATALOG = Object.freeze({
  n: Object.freeze({
    piece: 'KNIGHT',
    ultName: 'STAMPEDE CATACLYSM',
    ultTag: 'CAVALRY ULTIMATE ART',
    theme: 'knight',
    accent: '#ffb24c',
    accent2: '#ff5c38',
    lines: Object.freeze([
      Object.freeze({
        file: 'audio/ult/knight-1.mp3',
        jp: '受けてみろ！奥義！',
        romaji: 'UKETE MIRO! OUGI!',
        en: 'TASTE MY SECRET ART!!'
      }),
      Object.freeze({
        file: 'audio/ult/knight-2.mp3',
        jp: 'さあ、行くぞ！',
        romaji: 'SAA, IKUZO!',
        en: 'HERE WE GO!!'
      })
    ])
  }),
  b: Object.freeze({
    piece: 'BISHOP',
    ultName: 'ASTRAL RAIL',
    ultTag: 'CELESTIAL SNIPER ART',
    theme: 'bishop',
    accent: '#5ce8ff',
    accent2: '#a87cff',
    lines: Object.freeze([
      Object.freeze({
        file: 'audio/ult/bishop-1.mp3',
        jp: '覚悟を…決めましょう',
        romaji: 'KAKUGO WO... KIMEMASHOU',
        en: 'SEAL YOUR FATE...'
      }),
      Object.freeze({
        file: 'audio/ult/bishop-2.mp3',
        jp: '雷よ！',
        romaji: 'IKAZUCHI YO!',
        en: "HEAVENS' LIGHTNING!"
      })
    ])
  }),
  r: Object.freeze({
    piece: 'ROOK',
    ultName: 'BASTION OVERDRIVE',
    ultTag: 'FORTRESS SIEGE ART',
    theme: 'rook',
    accent: '#ff8a3d',
    accent2: '#ff3b30',
    lines: Object.freeze([
      Object.freeze({
        file: 'audio/ult/rook-1.mp3',
        jp: 'これでトドメだ！！',
        romaji: 'KORE DE TODOME DA!!',
        en: 'THIS FINISHES IT!!'
      }),
      Object.freeze({
        file: 'audio/ult/rook-2.mp3',
        jp: 'ぶっとばす！',
        romaji: 'BUTTOBASU!',
        en: 'BLOW YOU AWAY!!'
      })
    ])
  }),
  q: Object.freeze({
    piece: 'QUEEN',
    ultName: 'MONARCH OVERDRIVE',
    ultTag: 'IMPERIAL VALKYRIE ART',
    theme: 'queen',
    accent: '#ff66b2',
    accent2: '#ffd466',
    lines: Object.freeze([
      Object.freeze({
        file: 'audio/ult/queen-1.mp3',
        jp: '紫電一閃！',
        romaji: 'SHIDEN ISSEN!',
        en: 'VIOLET FLASH!!'
      }),
      Object.freeze({
        file: 'audio/ult/queen-2.mp3',
        jp: '受けてみなさい！奥義！',
        romaji: 'UKETE MINASAI! OUGI!',
        en: 'WITNESS MY ART!!'
      })
    ])
  }),
  k: Object.freeze({
    piece: 'KING',
    ultName: 'CHECKMATE SUPERNOVA',
    ultTag: 'SOVEREIGN FINALE',
    theme: 'king',
    accent: '#ffd863',
    accent2: '#ff8f3a',
    lines: Object.freeze([
      Object.freeze({
        file: 'audio/ult/king-1.mp3',
        jp: '燃え尽きるがいい！！',
        romaji: 'MOETSUKIRU GA II!!',
        en: 'BURN TO ASHES!!'
      }),
      Object.freeze({
        file: 'audio/ult/king-2.mp3',
        jp: '我が力の前にひれ伏すがいい',
        romaji: 'WAGA CHIKARA NO MAE NI HIREFUSU GA II',
        en: 'KNEEL BEFORE ME!!'
      })
    ])
  })
});

export function resolveUltVoiceUrl(relFile) {
  const base = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  const cleanFile = String(relFile || '').replace(/^\/+/, '');
  return `${cleanBase}${cleanFile}`;
}

/**
 * Pick the next Ultimate voice line & English graphic caption for `pieceType`.
 * Cycles cleanly per pieceType so the primary signature line plays first and
 * consecutive Ults alternate without back-to-back repeats.
 */
export function pickUltVoiceLine(pieceType, cursorMap = null) {
  const entry = ULT_VOICE_CATALOG[pieceType];
  if (!entry || !entry.lines.length) return null;
  let idx = 0;
  if (cursorMap && typeof cursorMap === 'object') {
    idx = (cursorMap[pieceType] ?? 0) % entry.lines.length;
    cursorMap[pieceType] = (idx + 1) % entry.lines.length;
  }
  const line = entry.lines[idx];
  return {
    pieceType,
    piece: entry.piece,
    ultName: entry.ultName,
    ultTag: entry.ultTag,
    theme: entry.theme,
    accent: entry.accent,
    accent2: entry.accent2,
    index: idx,
    file: line.file,
    jp: line.jp,
    romaji: line.romaji,
    en: line.en
  };
}

/** Deduplicated relative audio file paths for preloading a list of piece types (or all). */
export function getUltVoiceFiles(pieceTypes = null) {
  const keys = Array.isArray(pieceTypes) && pieceTypes.length
    ? pieceTypes
    : Object.keys(ULT_VOICE_CATALOG);
  const out = [];
  const seen = new Set();
  for (const k of keys) {
    const entry = ULT_VOICE_CATALOG[k];
    if (!entry) continue;
    for (const line of entry.lines) {
      if (!seen.has(line.file)) {
        seen.add(line.file);
        out.push(line.file);
      }
    }
  }
  return out;
}
