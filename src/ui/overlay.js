/**
 * HTML/CSS UI Overlay Manager:
 * - Main Menu (vs CPU with color choice / Local 2 Players)
 * - Chess HUD (turn indicator, Check warning, captured trays, move history, actions)
 * - Promotion Modal
 * - Duel VS Intro Card + 3-2-1 FIGHT countdown
 * - First-Person Duel HUD (single-player & vertical split-screen for Local 2P):
 *     per-weapon blooming crosshair, hit marker, directional damage arc, low-HP vignette,
 *     Bishop sniper scope, ammo bottom-right, ability radial cooldown sweep bottom-center,
 *     player HP/shield bottom-left, pause overlay with sensitivity slider
 * - Duel Result Banner & Game Over Modal
 */

import { PIECE_FIGHTER_CONFIG, ABILITY_SLOT_KEYS } from '../battle/weapons.js';
import { LOCKED_FPS_FOV, VALID_CROSSHAIR_COLORS } from '../settings.js';
import { MIN_SENSITIVITY, MAX_SENSITIVITY, roundSensitivity } from '../battle/fpsController.js';
import { bindTouchControls } from '../battle/touchControls.js';
import { RULE_KING_SLAYER, RULE_CLASSIC, KING_SLAYER_MAX_HP } from '../chess/rules.js';
import { sfx } from '../audio/sfx.js';

const SENS_SLIDER_MAX = 5.0;
const SENS_PRESETS = [0.35, 0.65, 1.0, 1.5, 2.5];

function formatSensitivity(val) {
  const r = roundSensitivity(val);
  const s = r.toFixed(3).replace(/0$/, '');
  return s;
}

function sensToFillPct(val) {
  const clamped = Math.max(MIN_SENSITIVITY, Math.min(SENS_SLIDER_MAX, val));
  return ((clamped - MIN_SENSITIVITY) / (SENS_SLIDER_MAX - MIN_SENSITIVITY)) * 100;
}

function renderCustomSensitivityMarkup(prefix, value, { compact = false } = {}) {
  const formatted = formatSensitivity(value);
  const sliderVal = Math.max(MIN_SENSITIVITY, Math.min(SENS_SLIDER_MAX, value));
  const fillPct = sensToFillPct(value).toFixed(2);
  return `
    <div class="custom-sens-wrap ${compact ? 'custom-sens-compact' : ''}" id="${prefix}-sens-wrap">
      <div class="custom-sens-head">
        <div class="setting-meta">
          <label class="setting-label" for="${prefix}-sens-input">Mouse Sensitivity</label>
          ${compact ? '' : `<div class="setting-desc">Drag slider or type any custom value (${MIN_SENSITIVITY} – ${MAX_SENSITIVITY})</div>`}
        </div>
        <div class="sens-input-group">
          <button type="button" class="sens-step-btn" id="${prefix}-sens-dec" title="Decrease (-0.05, Shift: -0.01)">−</button>
          <div class="sens-field-box">
            <input
              id="${prefix}-sens-input"
              class="sens-num-input"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              spellcheck="false"
              value="${formatted}"
              aria-label="Custom Mouse Sensitivity"
            />
            <span class="sens-unit">x</span>
          </div>
          <button type="button" class="sens-step-btn" id="${prefix}-sens-inc" title="Increase (+0.05, Shift: +0.01)">+</button>
        </div>
      </div>

      <div class="custom-slider-row">
        <input
          id="${prefix}-sens-slider"
          class="custom-range"
          type="range"
          min="${MIN_SENSITIVITY}"
          max="${SENS_SLIDER_MAX}"
          step="0.01"
          value="${sliderVal.toFixed(2)}"
          style="--fill-pct:${fillPct}%;"
        />
      </div>

      <div class="sens-presets">
        ${SENS_PRESETS.map((p) => `
          <button type="button" class="sens-preset-btn ${Math.abs(value - p) < 0.005 ? 'active' : ''}" data-sens-preset="${p}">
            ${p.toFixed(2)}
          </button>
        `).join('')}
      </div>
    </div>
  `;
}

function bindCustomSensitivityControl(root, prefix, initialValue, onCommit) {
  let lastValid = roundSensitivity(initialValue);
  const input = root.querySelector(`#${prefix}-sens-input`);
  const slider = root.querySelector(`#${prefix}-sens-slider`);
  const decBtn = root.querySelector(`#${prefix}-sens-dec`);
  const incBtn = root.querySelector(`#${prefix}-sens-inc`);
  const presetBtns = root.querySelectorAll(`#${prefix}-sens-wrap [data-sens-preset]`);

  const syncVisuals = (val, { updateInputText = true } = {}) => {
    lastValid = roundSensitivity(val);
    if (updateInputText && input) {
      input.value = formatSensitivity(lastValid);
    }
    if (slider) {
      slider.value = Math.max(MIN_SENSITIVITY, Math.min(SENS_SLIDER_MAX, lastValid)).toFixed(2);
      slider.style.setProperty('--fill-pct', `${sensToFillPct(lastValid).toFixed(2)}%`);
    }
    presetBtns.forEach((b) => {
      const p = parseFloat(b.getAttribute('data-sens-preset'));
      b.classList.toggle('active', Math.abs(lastValid - p) < 0.005);
    });
  };

  const applyValue = (val, opts) => {
    const clean = roundSensitivity(val);
    syncVisuals(clean, opts);
    if (onCommit) onCommit(clean);
    return clean;
  };

  if (slider) {
    slider.addEventListener('input', () => {
      applyValue(parseFloat(slider.value), { updateInputText: true });
    });
  }

  if (input) {
    input.addEventListener('focus', () => {
      input.select();
    });

    input.addEventListener('input', () => {
      const cleaned = input.value.replace(/[^0-9.]/g, '');
      if (cleaned !== input.value) input.value = cleaned;
      const parsed = parseFloat(cleaned);
      if (Number.isFinite(parsed) && parsed >= MIN_SENSITIVITY && parsed <= MAX_SENSITIVITY) {
        applyValue(parsed, { updateInputText: false });
      }
    });

    const finalizeInput = () => {
      const parsed = parseFloat(input.value);
      if (Number.isFinite(parsed) && parsed > 0) {
        applyValue(parsed, { updateInputText: true });
      } else {
        syncVisuals(lastValid, { updateInputText: true });
      }
    };

    input.addEventListener('blur', finalizeInput);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        finalizeInput();
        input.blur();
      } else if (e.key === 'Escape') {
        syncVisuals(lastValid, { updateInputText: true });
        input.blur();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        applyValue(lastValid + (e.shiftKey ? 0.01 : 0.05), { updateInputText: true });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        applyValue(lastValid - (e.shiftKey ? 0.01 : 0.05), { updateInputText: true });
      }
    });
  }

  if (decBtn) {
    decBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyValue(lastValid - (e.shiftKey ? 0.01 : 0.05), { updateInputText: true });
    });
  }

  if (incBtn) {
    incBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyValue(lastValid + (e.shiftKey ? 0.01 : 0.05), { updateInputText: true });
    });
  }

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyValue(parseFloat(btn.getAttribute('data-sens-preset')), { updateInputText: true });
    });
  });

  return { sync: (val) => syncVisuals(val, { updateInputText: true }) };
}

/* ------------------------------------------------------------------
 * Icon system: hand-drawn 24px line icons, one stroke weight.
 * ------------------------------------------------------------------ */
const ICON_PATHS = {
  sound: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.5 7.5 0 0 1 0 10.4"/>',
  muted: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 9.8l4.4 4.4M20.4 9.8L16 14.2"/>',
  flip: '<path d="M4 8.5h14l-3.2-3.2"/><path d="M20 15.5H6l3.2 3.2"/>',
  settings: '<path d="M4 7h9.5M18.5 7H20M4 17h1.5M10.5 17H20"/><path d="M13.5 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M5.5 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0"/>',
  restart: '<path d="M5.2 13.5A7 7 0 1 0 7.4 6.6"/><path d="M7.6 3.4v3.4H4.2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  help: '<path d="M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.4v.8"/><path d="M12 16.8v.4"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  arrow: '<path d="M4 12h15M14 7l5 5-5 5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  lock: '<path d="M5.5 11h13v9h-13z"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  scope: '<path d="M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/>',
  fire: '<path d="M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
  // Ability glyphs
  dash: '<path d="M5 6l6 6-6 6M12 6l6 6-6 6"/>',
  leap: '<path d="M4 19C5.5 11 12 6.5 19 9.5"/><path d="M19 9.5l-1.4-4M19 9.5l-4.3 1.3"/><path d="M3.5 19.5h6"/>',
  blink: '<path d="M12 3l1.9 7.1L21 12l-7.1 1.9L12 21l-1.9-7.1L3 12l7.1-1.9z"/>',
  fortify: '<path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z"/><path d="M12 8.2l3.3 1.9v3.8L12 15.8l-3.3-1.9v-3.8z"/>',
  barrage: '<path d="M6 14a6 6 0 1 0 12 0 6 6 0 1 0-12 0"/><path d="M10 8.4V5.5h4v2.9M14 5.5l2.5-2.5"/>',
  guard: '<path d="M12 3l7 3v5.2c0 4.4-3 7.9-7 9.8-4-1.9-7-5.4-7-9.8V6z"/><path d="M12 8v7M9 11h6"/>',
  // Tactical abilities & Ultimates
  surge: '<path d="M6 10l1.8-4.5 4.2 3 4.2-3L18 10z"/><path d="M6 15.5l6-3.5 6 3.5M6 20.5l6-3.5 6 3.5"/>',
  joust: '<path d="M4 20L16.5 7.5"/><path d="M14 4.5h5.5V10z"/><path d="M5.5 13.5l5 5"/>',
  stampede: '<path d="M3 15c3.5-5.5 14.5-5.5 18 0"/><path d="M6 19.5c2.5-3.5 9.5-3.5 12 0"/><path d="M8.5 10.5L12 4l3.5 6.5"/>',
  prism: '<path d="M12 2.8l4 7.2-4 9.5-4-9.5z"/><path d="M8 10h8"/><path d="M3.5 15.5c1.2 2.4 4.6 4 8.5 4s7.3-1.6 8.5-4"/>',
  rail: '<path d="M2 12h20"/><path d="M8 7.5c1 0 1.6 2 1.6 4.5S9 16.5 8 16.5 6.4 14.5 6.4 12 7 7.5 8 7.5zM15 5.5c1.2 0 2 2.9 2 6.5s-.8 6.5-2 6.5-2-2.9-2-6.5.8-6.5 2-6.5z"/>',
  mortar: '<path d="M3 20.5h7"/><path d="M5 20.5l3.2-6.5"/><path d="M8.2 14C10 6.5 16.5 4.5 20 11.5"/><path d="M17.5 14.5l3-3 .8 3.8"/>',
  barrageUlt: '<path d="M4.5 16a7.5 3.5 0 1 0 15 0 7.5 3.5 0 1 0-15 0"/><path d="M12 3v9.5M9 9.5l3 3 3-3"/><path d="M6.5 4.5v5M17.5 4.5v5"/>',
  omnistep: '<path d="M12 3v18M3 12h18"/><path d="M9.5 5.5L12 3l2.5 2.5M18.5 9.5L21 12l-2.5 2.5M9.5 18.5L12 21l2.5-2.5M5.5 9.5L3 12l2.5 2.5"/>',
  overdrive: '<path d="M5 10.5l2.5-5.5 4.5 3.8L16.5 5 19 10.5z"/><path d="M6 14.5h12M7.5 18h9M9.5 21.5h5"/>',
  decree: '<path d="M9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0"/><path d="M6.2 7.6a7 7 0 0 0 0 8.8M17.8 7.6a7 7 0 0 1 0 8.8M3.4 5a11 11 0 0 0 0 14M20.6 5a11 11 0 0 1 0 14"/>',
  supernova: '<path d="M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.8 2.8M16.2 16.2L19 19M5 19l2.8-2.8M16.2 7.8L19 5"/>'
};

function icon(name, { size = 16, cls = '' } = {}) {
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ''}</svg>`;
}

/* Geometric piece silhouettes (white = bone fill, black = ink fill with bone edge). */
const PIECE_PATHS = {
  p: '<path d="M12 4.2a3 3 0 0 1 1.9 5.3L15.4 17H8.6l1.5-7.5A3 3 0 0 1 12 4.2z"/><path d="M6.5 17h11v3.5h-11z"/>',
  r: '<path d="M7 4h2.3v2.1h1.6V4h2.2v2.1h1.6V4H17v4.3l-1.6 1.4V17H8.6V9.7L7 8.3z"/><path d="M6 17h12v3.5H6z"/>',
  b: '<path d="M12 4.6c2.7 2.1 3.9 4.1 3.9 6.3 0 2-1.1 3.3-2.4 3.9l.8 2.2H9.7l.8-2.2c-1.3-.6-2.4-1.9-2.4-3.9 0-2.2 1.2-4.2 3.9-6.3z"/><path d="M13.7 7.8l-2.5 2.6"/><path d="M6.5 17h11v3.5h-11z"/>',
  n: '<path d="M8.4 17c0-3.3 2.3-4.8 3.3-6.6l-3.8 1.7-1.6-1.9 4.6-5.3.7-1.6 1.5 1.7c3.3.7 5.1 3.7 5.1 7.6V17z"/><path d="M6 17h12v3.5H6z"/>',
  q: '<path d="M5.4 8.6l2.7 8.4h7.8l2.7-8.4-3.7 3.1L12 6.2l-2.9 5.5z"/><path d="M6 17h12v3.5H6z"/>',
  k: '<path d="M12 2.8v4.4M10 4.9h4"/><path d="M7.6 17l-1.4-6c2-1.6 3.9-2.1 5.8-2.1s3.8.5 5.8 2.1l-1.4 6z"/><path d="M6 17h12v3.5H6z"/>'
};

function pieceSvg(color, type, size = 16) {
  return `<svg class="pc pc-${color === 'b' ? 'b' : 'w'}" width="${size}" height="${size}" viewBox="0 0 24 24" stroke-width="1.3" stroke-linejoin="miter" aria-hidden="true" focusable="false">${PIECE_PATHS[type] || PIECE_PATHS.p}</svg>`;
}

const PIECE_ICON_NAME = { p: 'dash', n: 'leap', b: 'blink', r: 'fortify', q: 'barrage', k: 'guard' };

function abilityIcon(type, size = 20) {
  return icon(PIECE_ICON_NAME[type] || 'blink', { size });
}

/** Every ability of a piece (slot 0 primary, slot 1 tactical, slot 2 Ultimate). */
function pieceAbilities(type) {
  const cfg = PIECE_FIGHTER_CONFIG[type];
  return (cfg && cfg.abilities) || [];
}

/**
 * Bottom-center ability dock: 2–3 slots with SVG glyph, conic cooldown sweep, CD number, active
 * duration bar, short name and keycap badge. The Ultimate slot gets a brass double frame + ULT tag.
 */
function renderAbilityDockMarkup(prefix, type, keys) {
  const kit = pieceAbilities(type);
  return `
    <div class="fps-ability-dock" id="${prefix}-dock">
      ${kit.map((a, i) => `
        <div class="ab-slot ${a.isUlt ? 'ab-slot-ult' : ''} ready" id="${prefix}-ab${i}">
          <div class="ab-frame" id="${prefix}-ab${i}-ring">
            <div class="ab-inner">
              <span class="ab-glyph">${icon(a.icon, { size: a.isUlt ? 24 : 21 })}</span>
              <span class="ab-cd" id="${prefix}-ab${i}-cd"></span>
              ${a.isUlt ? '<span class="ab-ult-tag">ULT</span>' : ''}
            </div>
            <span class="ab-key">${keys[i] || ''}</span>
          </div>
          <div class="ab-active"><div class="ab-active-fill" id="${prefix}-ab${i}-act"></div></div>
          <div class="ab-name">${a.shortName || a.name}</div>
        </div>`).join('')}
    </div>
  `;
}

/* Mute toggle markup: shared by Main Menu & Chess HUD. */
function muteButtonInner(muted) {
  return `${icon(muted ? 'muted' : 'sound')}<span class="tool-lbl">${muted ? 'Muted' : 'Sound'}</span>`;
}

function setMuteButton(btn, muted) {
  if (!btn) return;
  btn.innerHTML = muteButtonInner(muted);
  btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
  btn.classList.toggle('is-muted', Boolean(muted));
}

/**
 * main.js writes plain text ("Muted" / "Sound") into the mute button when the
 * setting changes elsewhere. Watch for that and restore the icon markup.
 */
function guardMuteButton(btn) {
  if (!btn || typeof MutationObserver === 'undefined') return null;
  const obs = new MutationObserver(() => {
    if (btn.querySelector('svg')) return;
    setMuteButton(btn, /mute/i.test(btn.textContent || ''));
  });
  obs.observe(btn, { childList: true });
  return obs;
}

/* Result banner accents arrive as legacy hexes from main.js; map onto the palette. */
const ACCENT_REMAP = {
  '#e6b85c': '#c8a25a',
  '#ffe08a': '#c8a25a',
  '#ff3b5c': '#c93838'
};

function renderCrosshairMarkup(weaponType, prefix) {
  if (weaponType === 'n') {
    // Wide shotgun circle + center dot
    return `
      <div class="xhair xhair-shotgun" id="${prefix}-xhair">
        <div class="xh-ring"></div>
        <div class="xh-dot"></div>
      </div>
    `;
  }
  if (weaponType === 'b') {
    // Precision sniper dot + fine hairlines
    return `
      <div class="xhair xhair-sniper" id="${prefix}-xhair">
        <div class="xh-dot xh-dot-cyan"></div>
        <div class="xh-tick xh-top"></div>
        <div class="xh-tick xh-bottom"></div>
        <div class="xh-tick xh-left"></div>
        <div class="xh-tick xh-right"></div>
      </div>
    `;
  }
  if (weaponType === 'r') {
    // Heavy rocket launcher brackets
    return `
      <div class="xhair xhair-rocket" id="${prefix}-xhair">
        <div class="xh-bracket xh-bl"></div>
        <div class="xh-bracket xh-br"></div>
        <div class="xh-dot"></div>
      </div>
    `;
  }
  if (weaponType === 'q') {
    // Rotary minigun 4-bar + center ring
    return `
      <div class="xhair xhair-minigun" id="${prefix}-xhair">
        <div class="xh-tick xh-top"></div>
        <div class="xh-tick xh-bottom"></div>
        <div class="xh-tick xh-left"></div>
        <div class="xh-tick xh-right"></div>
        <div class="xh-dot"></div>
      </div>
    `;
  }
  if (weaponType === 'k') {
    // Golden Plasma Cannon diamond reticle
    return `
      <div class="xhair xhair-plasma" id="${prefix}-xhair">
        <div class="xh-diamond"></div>
        <div class="xh-dot xh-dot-cyan"></div>
      </div>
    `;
  }
  // Pawn Tactical Pistol: classic 4-tick + dot
  return `
    <div class="xhair xhair-pistol" id="${prefix}-xhair">
      <div class="xh-tick xh-top"></div>
      <div class="xh-tick xh-bottom"></div>
      <div class="xh-tick xh-left"></div>
      <div class="xh-tick xh-right"></div>
      <div class="xh-dot"></div>
    </div>
  `;
}

function renderFpsPaneMarkup({ prefix, fighterInfo, startingHp = null, label, abilityKeys, isSplit, showLockHint }) {
  const cfg = PIECE_FIGHTER_CONFIG[fighterInfo.type];
  const initHp = startingHp != null ? startingHp : cfg.hp;
  const initPct = Math.max(0, Math.min(100, (initHp / cfg.hp) * 100));
  const colorCls = fighterInfo.color === 'w' ? 'fps-white' : 'fps-black';
  return `
    <div class="fps-pane ${isSplit ? 'fps-pane-split' : 'fps-pane-full'} ${colorCls}" id="${prefix}-pane">
      <div class="fps-lowhp-vignette" id="${prefix}-lowhp"></div>
      <div class="fps-invuln-shimmer" id="${prefix}-invuln"></div>

      ${fighterInfo.type === 'b' ? `
        <div class="sniper-scope" id="${prefix}-scope">
          <div class="scope-ring"></div>
          <div class="scope-line-h"></div>
          <div class="scope-line-v"></div>
          <div class="scope-center-dot"></div>
        </div>
      ` : ''}

      <div class="fps-center">
        ${renderCrosshairMarkup(fighterInfo.type, prefix)}
        <div class="hit-marker" id="${prefix}-hitmarker">
          <span class="hm hm-1"></span>
          <span class="hm hm-2"></span>
          <span class="hm hm-3"></span>
          <span class="hm hm-4"></span>
        </div>
        <div class="dmg-dir-wrap" id="${prefix}-dmgdir">
          <div class="dmg-dir-arc"></div>
        </div>
        <div class="aim-assist-tag" id="${prefix}-assist" style="display:none">LOCK</div>
      </div>

      ${isSplit ? `<div class="fps-pane-badge"><span class="badge-key">${label}</span><span class="badge-sep"></span>${cfg.name}</div>` : ''}
      ${showLockHint ? `<div class="lock-hint-pill" id="${prefix}-lockhint" style="display:none"><span class="kbd">Click</span> lock mouse <span class="hint-sep"></span> <span class="kbd">Esc</span> pause</div>` : ''}

      <div class="fps-bottom-bar">
        <div class="fps-hp-box">
          <div class="fps-hp-label">
            <span class="fps-hp-name">${pieceSvg(fighterInfo.color, fighterInfo.type, 15)}${cfg.name}</span>
            <span class="fps-hp-num" id="${prefix}-hp-num">${initHp}/${cfg.hp}</span>
          </div>
          <div class="fps-hp-track">
            <div class="fps-temp-fill" id="${prefix}-temp-fill" style="width:0%"></div>
            <div class="fps-hp-fill ${fighterInfo.color === 'w' ? 'fc-hp-w' : 'fc-hp-b'}" id="${prefix}-hp-fill" style="width:${initPct.toFixed(1)}%"></div>
            <div class="fps-sh-fill" id="${prefix}-sh-fill" style="width:0%"></div>
          </div>
        </div>

        ${renderAbilityDockMarkup(prefix, fighterInfo.type, abilityKeys)}

        <div class="fps-ammo-box">
          <div class="fps-ammo-count" id="${prefix}-ammo-num">${cfg.ammo}<span>/${cfg.ammo}</span></div>
          <div class="fps-ammo-rule"></div>
          <div class="fps-ammo-weapon" id="${prefix}-ammo-sub">${cfg.weaponName}</div>
          <div class="fps-reload-track" id="${prefix}-reload-track" style="display:none">
            <div class="fps-reload-fill" id="${prefix}-reload-fill"></div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export class UIOverlay {
  constructor(container) {
    this.container = container;
    this.selectedMode = 'cpu';
    this.selectedRuleMode = RULE_KING_SLAYER;
    this.selectedCpuColor = 'w';
    this.spotlightPiece = 'k';
    this.muted = false;

    this.duelEls = null;
    this.settingsModalEl = null;
    this.howToModalEl = null;
    this.activeSettingsTab = 'video';
    this.bannerTimeout = null;
    this.fightCalloutTimeout = null;
    this.spotlightInterval = null;
    this.touchCleanup = null;
    this.muteObserver = null;
  }

  clear() {
    if (this.muteObserver) {
      this.muteObserver.disconnect();
      this.muteObserver = null;
    }
    if (this.fightCalloutTimeout) {
      clearTimeout(this.fightCalloutTimeout);
      this.fightCalloutTimeout = null;
    }
    if (this.spotlightInterval) {
      clearInterval(this.spotlightInterval);
      this.spotlightInterval = null;
    }
    if (this.touchCleanup) {
      this.touchCleanup();
      this.touchCleanup = null;
    }
    if (this.duelEls) {
      if (this.duelEls.ultCalloutTimer) {
        clearTimeout(this.duelEls.ultCalloutTimer);
        this.duelEls.ultCalloutTimer = null;
      }
      if (this.duelEls.ultCalloutRaf) {
        cancelAnimationFrame(this.duelEls.ultCalloutRaf);
        this.duelEls.ultCalloutRaf = null;
      }
    }
    this.container.innerHTML = '';
    this.duelEls = null;
    this.settingsModalEl = null;
    this.howToModalEl = null;
  }

  closeHowToModal() {
    if (this.howToModalEl) {
      this.howToModalEl.remove();
      this.howToModalEl = null;
    }
  }

  showHowToModal() {
    this.closeHowToModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'settings-backdrop';
    this.howToModalEl = backdrop;

    backdrop.innerHTML = `
      <div class="panel settings-card howto-card" role="dialog" aria-label="How to play">
        <div class="settings-header">
          <div>
            <div class="modal-eyebrow">Field Manual</div>
            <h2 class="settings-header-title">How to Play</h2>
          </div>
          <button type="button" id="btn-howto-x" class="icon-btn" aria-label="Close">${icon('close')}</button>
        </div>

        <div class="settings-body">
          <div class="howto-block">
            <div class="howto-heading"><span class="howto-idx">I</span>King Slayer and Classic</div>
            <p class="howto-text">
              In <strong>King Slayer</strong> (the default), check does not restrict your moves or end the game.
              <strong>Attack the enemy King directly and fight him one-on-one in first person.</strong>
              Each King starts with <strong>${KING_SLAYER_MAX_HP} HP</strong>, and every point of damage carries over between rounds.
              His Royal Guard ability grants a 75 shield and <strong>+30 temporary HP for 5s</strong>.
              Pick <strong>Classic</strong> on the main menu for traditional check and checkmate.
            </p>
          </div>

          <div class="howto-block">
            <div class="howto-heading"><span class="howto-idx">II</span>Solo against the CPU</div>
            <div class="howto-keys">
              <span><kbd>W A S D</kbd>Move</span>
              <span><kbd>Shift</kbd>Sprint</span>
              <span><kbd>Mouse</kbd>Aim, ${LOCKED_FPS_FOV}° FOV</span>
              <span><kbd>LMB</kbd>Fire</span>
              <span><kbd>RMB</kbd><kbd>Space</kbd><kbd>E</kbd>Ability (Bishop: hold RMB to scope)</span>
              <span><kbd>Q</kbd>Tactical ability</span>
              <span><kbd>F</kbd><kbd>X</kbd>Ultimate (charges over the duel)</span>
              <span><kbd>R</kbd>Reload</span>
              <span><kbd>Esc</kbd>Pause and settings</span>
            </div>
          </div>

          <div class="howto-block">
            <div class="howto-heading"><span class="howto-idx">III</span>Local two-player split screen</div>
            <div class="howto-keys howto-keys-stack">
              <span><em class="side-tag side-tag-w">P1 White · Left</em>WASD, mouse, LMB fire, Space/E ability, Q tactical, F/X Ultimate, R reload</span>
              <span><em class="side-tag side-tag-b">P2 Black · Right</em>IJKL, arrows look, Enter fire, R-Shift ability, U tactical, O Ultimate, Backspace reload</span>
            </div>
          </div>
        </div>

        <div class="settings-footer" style="justify-content:flex-end;">
          <button type="button" id="btn-howto-done" class="btn btn-primary btn-small">Understood</button>
        </div>
      </div>
    `;

    const close = () => this.closeHowToModal();
    backdrop.querySelector('#btn-howto-x').addEventListener('click', close);
    backdrop.querySelector('#btn-howto-done').addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });

    this.container.appendChild(backdrop);
  }

  closeSettingsModal() {
    if (this.settingsModalEl) {
      this.settingsModalEl.remove();
      this.settingsModalEl = null;
    }
  }

  /**
   * Tabbed Settings Modal (Video / FPS, Gameplay, Audio) — live-updates settings immediately.
   */
  showSettingsModal({ settings, onChange, onReset, initialTab = null, onClose = null }) {
    this.closeSettingsModal();
    if (initialTab) this.activeSettingsTab = initialTab;

    let current = { ...settings };
    const backdrop = document.createElement('div');
    backdrop.className = 'settings-backdrop';
    this.settingsModalEl = backdrop;

    const pillHtml = (group, options, selectedVal) => options.map(([val, label]) => {
      const isAct = String(val) === String(selectedVal);
      return `<button type="button" class="pill-opt ${isAct ? 'active' : ''}" data-group="${group}" data-val="${val}">${label}</button>`;
    }).join('');

    const render = () => {
      const tab = this.activeSettingsTab;
      let bodyHtml = '';

      if (tab === 'video') {
        bodyHtml = `
          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Shadows</div>
              <div class="setting-desc">Disable or lower shadow map resolution for higher FPS</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('shadows', [['off', 'Off'], ['low', 'Low'], ['medium', 'Med'], ['high', 'High']], current.shadows)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Resolution Scale</div>
              <div class="setting-desc">Lower render resolution for smoother frame rates</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('resolutionScale', [['0.5', '50%'], ['0.75', '75%'], ['1', '100%'], ['native', 'Native']], current.resolutionScale)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Bloom &amp; Post-FX</div>
              <div class="setting-desc">Disable bloom &amp; screen shaders for maximum FPS</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('postProcessing', [['false', 'Off'], ['true', 'On']], current.postProcessing)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Living Room Detail</div>
              <div class="setting-desc">Controls furniture, tabletop props &amp; floating dust motes</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('roomDetail', [['low', 'Low'], ['medium', 'Med'], ['high', 'High']], current.roomDetail)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">FPS Limit</div>
              <div class="setting-desc">Cap maximum frame rate or run uncapped</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('fpsCap', [['0', 'Uncapped'], ['144', '144'], ['120', '120'], ['60', '60'], ['30', '30']], current.fpsCap)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Show FPS Counter</div>
              <div class="setting-desc">Frame rate and frame time, top-left corner</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('showFps', [['false', 'Off'], ['true', 'On']], current.showFps)}
            </div>
          </div>
        `;
      } else if (tab === 'gameplay') {
        const swatches = Object.entries(VALID_CROSSHAIR_COLORS).map(([key, hex]) => `
          <button
            type="button"
            class="swatch-btn ${current.crosshairColor === key ? 'active' : ''}"
            data-group="crosshairColor"
            data-val="${key}"
            title="${key}"
            style="background:${hex};"
          ></button>
        `).join('');

        bodyHtml = `
          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Field of View (FOV)</div>
              <div class="setting-desc">Horizontal FOV is fixed so aim stays consistent</div>
            </div>
            <div class="fov-locked-badge">${icon('lock', { size: 13 })}<span>${LOCKED_FPS_FOV}°</span><span class="fov-lock-word">Locked</span></div>
          </div>

          <div class="setting-item setting-item-stack">
            ${renderCustomSensitivityMarkup('set', current.sensitivity)}
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Invert Mouse Y</div>
              <div class="setting-desc">Flip vertical look direction in FPS duels</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('invertY', [['false', 'Off'], ['true', 'On']], current.invertY)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Faint Bullet Tracers</div>
              <div class="setting-desc">Draw a faint streak along each hitscan shot</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('bulletTracers', [['false', 'Off'], ['true', 'On']], current.bulletTracers)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">CPU Trash Talk</div>
              <div class="setting-desc">Cartoon speech bubbles: the CPU taunts you on the board and in duels</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('trashTalk', [['false', 'Off'], ['true', 'On']], current.trashTalk !== false)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Screen Shake</div>
              <div class="setting-desc">Camera recoil and explosion shake</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('screenShake', [['off', 'Off'], ['low', 'Low'], ['full', 'Full']], current.screenShake)}
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Crosshair Color</div>
              <div class="setting-desc">Reticle color during duels</div>
            </div>
            <div class="swatch-row">${swatches}</div>
          </div>

          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Touch Controls (Mobile)</div>
              <div class="setting-desc">Virtual joystick, touch-drag aim, and on-screen action buttons</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('touchControls', [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], current.touchControls || 'auto')}
            </div>
          </div>
        `;
      } else {
        const volPct = Math.round((current.masterVolume ?? 1) * 100);
        bodyHtml = `
          <div class="setting-item">
            <div class="setting-meta">
              <div class="setting-label">Sound Effects</div>
              <div class="setting-desc">Mute or enable all chess and weapon audio</div>
            </div>
            <div class="setting-pills">
              ${pillHtml('muted', [['false', 'On'], ['true', 'Muted']], current.muted)}
            </div>
          </div>

          <div class="setting-item setting-item-stack">
            <div class="sens-row">
              <span class="setting-label">Master Volume</span>
              <span class="sens-readout" id="set-vol-val">${volPct}%</span>
            </div>
            <input id="set-vol-slider" class="sens-slider custom-range" type="range" min="0" max="100" step="5" value="${volPct}" style="--fill-pct:${volPct}%;" />
          </div>
        `;
      }

      backdrop.innerHTML = `
        <div class="panel settings-card" role="dialog" aria-label="Settings">
          <div class="settings-header">
            <div>
              <div class="modal-eyebrow">Configuration</div>
              <h2 class="settings-header-title">Settings</h2>
            </div>
            <button type="button" id="btn-settings-x" class="icon-btn" aria-label="Close">${icon('close')}</button>
          </div>

          <div class="settings-tabs" role="tablist">
            <button type="button" role="tab" class="settings-tab-btn ${tab === 'video' ? 'active' : ''}" data-tab="video">Video</button>
            <button type="button" role="tab" class="settings-tab-btn ${tab === 'gameplay' ? 'active' : ''}" data-tab="gameplay">Gameplay</button>
            <button type="button" role="tab" class="settings-tab-btn ${tab === 'audio' ? 'active' : ''}" data-tab="audio">Audio</button>
          </div>

          <div class="settings-body">${bodyHtml}</div>

          <div class="settings-footer">
            <button type="button" id="btn-settings-reset" class="btn btn-small">Reset Defaults</button>
            <button type="button" id="btn-settings-done" class="btn btn-primary btn-small">Done</button>
          </div>
        </div>
      `;

      // Tab switches
      backdrop.querySelectorAll('[data-tab]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.activeSettingsTab = btn.getAttribute('data-tab');
          render();
        });
      });

      // Pill & swatch options
      backdrop.querySelectorAll('[data-group]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const key = btn.getAttribute('data-group');
          const rawVal = btn.getAttribute('data-val');
          let parsed = rawVal;
          if (rawVal === 'true') parsed = true;
          else if (rawVal === 'false') parsed = false;
          else if (key === 'fpsCap') parsed = Number(rawVal);
          else if (key === 'resolutionScale') parsed = rawVal === 'native' ? 'native' : Number(rawVal);

          current = onChange ? onChange({ [key]: parsed }) : { ...current, [key]: parsed };
          render();
        });
      });

      // Custom sensitivity control (slider + direct numeric input + steppers + presets)
      if (backdrop.querySelector('#set-sens-wrap')) {
        bindCustomSensitivityControl(backdrop, 'set', current.sensitivity, (val) => {
          current = onChange ? onChange({ sensitivity: val }) : { ...current, sensitivity: val };
          if (this.duelEls && this.duelEls.sensCtrl) {
            this.duelEls.sensCtrl.sync(val);
          }
        });
      }

      // Volume slider
      const volSlider = backdrop.querySelector('#set-vol-slider');
      const volVal = backdrop.querySelector('#set-vol-val');
      if (volSlider && volVal) {
        volSlider.addEventListener('input', () => {
          const pct = parseInt(volSlider.value, 10);
          volVal.textContent = `${pct}%`;
          volSlider.style.setProperty('--fill-pct', `${pct}%`);
          current = onChange ? onChange({ masterVolume: pct / 100 }) : { ...current, masterVolume: pct / 100 };
        });
      }

      const close = () => {
        this.closeSettingsModal();
        if (onClose) onClose();
      };

      backdrop.querySelector('#btn-settings-x').addEventListener('click', (e) => {
        e.stopPropagation();
        close();
      });
      backdrop.querySelector('#btn-settings-done').addEventListener('click', (e) => {
        e.stopPropagation();
        close();
      });
      backdrop.querySelector('#btn-settings-reset').addEventListener('click', (e) => {
        e.stopPropagation();
        if (onReset) {
          current = onReset();
          render();
        }
      });
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        this.closeSettingsModal();
        if (onClose) onClose();
      }
    });

    render();
    this.container.appendChild(backdrop);
  }

  showMainMenu({
    onStartCpu,
    onStartLocal,
    onOpenSettings = null,
    muted = false,
    onToggleMute = null
  }) {
    this.muted = muted;
    this.clear();

    const pieceOrder = ['p', 'n', 'b', 'r', 'q', 'k'];
    const pieceStats = {
      p: { firepower: 48, role: 'Hitscan' },
      n: { firepower: 72, role: 'Hitscan' },
      b: { firepower: 76, role: 'Hitscan · Scoped' },
      r: { firepower: 86, role: 'Explosive' },
      q: { firepower: 94, role: 'Hitscan · Rapid' },
      k: { firepower: 98, role: 'Plasma' }
    };

    const segBar = (pct) => {
      const lit = Math.max(0, Math.min(10, Math.round(pct / 10)));
      let cells = '';
      for (let i = 0; i < 10; i++) cells += `<i class="${i < lit ? 'on' : ''}"></i>`;
      return `<div class="spot-bar" role="presentation">${cells}</div>`;
    };

    const wrap = document.createElement('div');
    wrap.className = 'menu-screen';
    wrap.innerHTML = `
      <div class="menu-scrim"></div>

      <header class="menu-topbar">
        <div class="menu-meta menu-anim-1">
          <span>Tabletop Arena</span>
          <span class="meta-rule"></span>
          <span class="meta-mono">${LOCKED_FPS_FOV}° FOV</span>
        </div>

        <div class="menu-top-actions toolstrip menu-anim-1">
          <button type="button" id="menu-btn-mute" class="tool-btn">${muteButtonInner(muted)}</button>
          <button type="button" id="menu-btn-howto" class="tool-btn">${icon('help')}<span class="tool-lbl">How to Play</span></button>
          <button type="button" id="btn-menu-settings" class="tool-btn">${icon('settings')}<span class="tool-lbl">Settings</span></button>
        </div>
      </header>

      <main class="menu-shell">
        <section class="menu-rail">
          <div class="menu-brand menu-anim-1">
            <div class="menu-kicker">Chess, settled by gunfire</div>
            <h1 class="menu-hero-title">
              <span class="hero-top">Gun Duel</span>
              <span class="hero-bottom">Chess</span>
            </h1>
            <p class="menu-tagline">
              Play the board as usual. Every capture is contested in a first-person duel between the two pieces.
            </p>
          </div>

          <div class="menu-field menu-anim-2">
            <div class="menu-block-label"><span class="field-idx">I</span>Ruleset</div>
            <div class="seg ruleset-toggle">
              <button type="button" id="rule-king-slayer" class="seg-btn rule-btn ${this.selectedRuleMode === RULE_KING_SLAYER ? 'active' : ''}">
                <span class="rule-title">King Slayer</span>
                <span class="rule-sub">Kill the King · <b class="num">${KING_SLAYER_MAX_HP}</b> HP, no checkmate</span>
              </button>
              <button type="button" id="rule-classic" class="seg-btn rule-btn ${this.selectedRuleMode === RULE_CLASSIC ? 'active' : ''}">
                <span class="rule-title">Classic</span>
                <span class="rule-sub">Check and checkmate</span>
              </button>
            </div>
          </div>

          <div class="menu-field menu-anim-2">
            <div class="menu-block-label"><span class="field-idx">II</span>Opponent</div>
            <div class="seg mode-grid">
              <button type="button" id="mode-cpu" class="seg-btn mode-card ${this.selectedMode === 'cpu' ? 'active' : ''}">
                <span class="mode-card-head">
                  <span class="mode-name">Solo vs CPU</span>
                  <span class="mode-badge">1P</span>
                </span>
                <span class="mode-desc">Chess engine and combat AI</span>
              </button>
              <button type="button" id="mode-local" class="seg-btn mode-card ${this.selectedMode === 'local' ? 'active' : ''}">
                <span class="mode-card-head">
                  <span class="mode-name">Local Versus</span>
                  <span class="mode-badge">2P</span>
                </span>
                <span class="mode-desc">Split screen, one keyboard</span>
              </button>
            </div>
          </div>

          <div class="menu-field menu-config-box menu-anim-3" id="menu-config-box"></div>

          <div class="menu-cta-wrap menu-anim-4">
            <button type="button" id="btn-menu-play" class="menu-play-cta">
              <span class="play-cta-text" id="play-cta-text">Play as White</span>
              <span class="play-cta-icon">${icon('arrow', { size: 18 })}</span>
            </button>
          </div>

          <div class="menu-rail-footer menu-anim-4">
            <span>6 weapon classes</span>
            <span class="foot-sep"></span>
            <span>Full-scale living room</span>
            <span class="foot-sep"></span>
            <span>Cover combat</span>
          </div>
        </section>

        <aside class="menu-spotlight menu-anim-4" aria-label="Arsenal">
          <div class="spotlight-top">
            <span class="spotlight-kicker">Arsenal</span>
            <span class="spotlight-index" id="spotlight-index"></span>
          </div>
          <div class="spotlight-tabs" id="spotlight-tabs">
            ${pieceOrder.map((t) => `
              <button type="button" class="spot-tab ${this.spotlightPiece === t ? 'active' : ''}" data-piece="${t}" title="${PIECE_FIGHTER_CONFIG[t].name}" aria-label="${PIECE_FIGHTER_CONFIG[t].name}">
                ${pieceSvg('w', t, 18)}
              </button>
            `).join('')}
          </div>
          <div class="spotlight-body" id="spotlight-body"></div>
        </aside>
      </main>
    `;
    this.container.appendChild(wrap);

    const modeCpuBtn = wrap.querySelector('#mode-cpu');
    const modeLocalBtn = wrap.querySelector('#mode-local');
    const ruleSlayerBtn = wrap.querySelector('#rule-king-slayer');
    const ruleClassicBtn = wrap.querySelector('#rule-classic');
    const configBox = wrap.querySelector('#menu-config-box');
    const playBtn = wrap.querySelector('#btn-menu-play');
    const playText = wrap.querySelector('#play-cta-text');
    const muteBtn = wrap.querySelector('#menu-btn-mute');
    const spotlightBody = wrap.querySelector('#spotlight-body');
    const spotlightTabs = wrap.querySelector('#spotlight-tabs');
    const spotlightIndex = wrap.querySelector('#spotlight-index');
    setMuteButton(muteBtn, muted);
    this.muteObserver = guardMuteButton(muteBtn);

    const renderConfigAndCta = () => {
      modeCpuBtn.classList.toggle('active', this.selectedMode === 'cpu');
      modeLocalBtn.classList.toggle('active', this.selectedMode === 'local');
      ruleSlayerBtn.classList.toggle('active', this.selectedRuleMode === RULE_KING_SLAYER);
      ruleClassicBtn.classList.toggle('active', this.selectedRuleMode === RULE_CLASSIC);

      if (this.selectedMode === 'cpu') {
        configBox.innerHTML = `
          <div class="menu-block-label"><span class="field-idx">III</span>Your Side</div>
          <div class="seg side-picker">
            <button type="button" id="pick-white" class="seg-btn side-btn ${this.selectedCpuColor === 'w' ? 'active-w' : ''}">
              <span class="side-glyph">${pieceSvg('w', 'k', 22)}</span>
              <span class="side-info">
                <strong>White</strong>
                <small>Moves first</small>
              </span>
            </button>
            <button type="button" id="pick-black" class="seg-btn side-btn ${this.selectedCpuColor === 'b' ? 'active-b' : ''}">
              <span class="side-glyph">${pieceSvg('b', 'k', 22)}</span>
              <span class="side-info">
                <strong>Black</strong>
                <small>Replies</small>
              </span>
            </button>
          </div>
        `;
        configBox.querySelector('#pick-white').addEventListener('click', () => {
          sfx.ensureContext();
          sfx.playSelect();
          this.selectedCpuColor = 'w';
          renderConfigAndCta();
          renderSpotlight();
        });
        configBox.querySelector('#pick-black').addEventListener('click', () => {
          sfx.ensureContext();
          sfx.playSelect();
          this.selectedCpuColor = 'b';
          renderConfigAndCta();
          renderSpotlight();
        });

        playText.textContent = this.selectedCpuColor === 'w' ? 'Play as White' : 'Play as Black';
        playBtn.classList.toggle('cta-crimson', this.selectedCpuColor === 'b');
      } else {
        configBox.innerHTML = `
          <div class="menu-block-label"><span class="field-idx">III</span>Split-Screen Controls</div>
          <div class="split-preview">
            <div class="split-preview-row">
              <span class="sp-tag sp-w">P1 White</span>
              <span>WASD · Mouse · LMB · E / Q / F</span>
            </div>
            <div class="split-preview-row">
              <span class="sp-tag sp-b">P2 Black</span>
              <span>IJKL · Arrows · Enter · R-Shift / U / O</span>
            </div>
          </div>
        `;
        playText.textContent = 'Start Local 2P';
        playBtn.classList.add('cta-crimson');
      }
    };

    const renderSpotlight = () => {
      const t = this.spotlightPiece;
      const cfg = PIECE_FIGHTER_CONFIG[t];
      const meta = pieceStats[t];
      const glyphColor = this.selectedMode === 'cpu' ? this.selectedCpuColor : 'w';
      const hpPct = Math.round((cfg.hp / KING_SLAYER_MAX_HP) * 100);
      const mobPct = Math.round((cfg.speed / 6.4) * 100);
      const isHitscan = Boolean(cfg.hitscan);
      const idx = pieceOrder.indexOf(t) + 1;

      spotlightTabs.querySelectorAll('.spot-tab').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-piece') === t);
      });
      if (spotlightIndex) spotlightIndex.textContent = `${String(idx).padStart(2, '0')} / 06`;

      spotlightBody.innerHTML = `
        <div class="spot-header">
          <div class="spot-emblem ${glyphColor === 'b' ? 'emblem-b' : ''}">${pieceSvg(glyphColor, t, 34)}</div>
          <div class="spot-title-wrap">
            <div class="spot-name-row">
              <span class="spot-piece-name">${cfg.name}</span>
              <span class="spot-role-tag ${isHitscan ? 'tag-hitscan' : 'tag-explosive'}">${meta.role}</span>
            </div>
            <div class="spot-weapon">${cfg.weaponName}<span class="spot-mag">${cfg.ammo} rd</span></div>
          </div>
        </div>

        <div class="spot-stats">
          <div class="spot-stat-row">
            <span>HP</span>
            ${segBar(hpPct)}
            <strong>${cfg.hp}</strong>
          </div>
          <div class="spot-stat-row">
            <span>Power</span>
            ${segBar(meta.firepower)}
            <strong>${meta.firepower}</strong>
          </div>
          <div class="spot-stat-row">
            <span>Speed</span>
            ${segBar(mobPct)}
            <strong>${cfg.speed.toFixed(1)}</strong>
          </div>
        </div>

        ${pieceAbilities(t).map((a, i) => `
        <div class="spot-ability ${a.isUlt ? 'spot-ability-ult' : ''}">
          <span class="spot-ab-icon">${icon(a.icon, { size: 18 })}</span>
          <div class="spot-ab-text">
            <div class="spot-ab-head"><strong>${a.isUlt ? '<em class="spot-ult-tag">[ULT]</em> ' : ''}${a.name}</strong><span><kbd class="spot-key">${ABILITY_SLOT_KEYS.cpu[i]}</kbd>${a.cooldown}s</span></div>
            ${a.desc}
          </div>
        </div>`).join('')}
      `;
    };

    renderConfigAndCta();
    renderSpotlight();

    modeCpuBtn.addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      this.selectedMode = 'cpu';
      renderConfigAndCta();
      renderSpotlight();
    });
    modeLocalBtn.addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      this.selectedMode = 'local';
      renderConfigAndCta();
      renderSpotlight();
    });

    ruleSlayerBtn.addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      this.selectedRuleMode = RULE_KING_SLAYER;
      renderConfigAndCta();
    });
    ruleClassicBtn.addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      this.selectedRuleMode = RULE_CLASSIC;
      renderConfigAndCta();
    });

    playBtn.addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      if (this.selectedMode === 'cpu') {
        onStartCpu(this.selectedCpuColor, this.selectedRuleMode);
      } else {
        onStartLocal(this.selectedRuleMode);
      }
    });

    muteBtn.addEventListener('click', () => {
      if (onToggleMute) {
        this.muted = onToggleMute();
        setMuteButton(muteBtn, this.muted);
      }
    });

    wrap.querySelector('#menu-btn-howto').addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      this.showHowToModal();
    });

    wrap.querySelector('#btn-menu-settings').addEventListener('click', () => {
      sfx.ensureContext();
      sfx.playSelect();
      if (onOpenSettings) onOpenSettings();
    });

    spotlightTabs.querySelectorAll('.spot-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        sfx.ensureContext();
        sfx.playSelect();
        this.spotlightPiece = btn.getAttribute('data-piece');
        renderSpotlight();
        // Reset auto-cycle timer when user clicks manually
        if (this.spotlightInterval) {
          clearInterval(this.spotlightInterval);
          this.spotlightInterval = null;
        }
      });
    });

    // Gentle auto-cycle through all 6 piece loadouts until clicked
    this.spotlightInterval = setInterval(() => {
      const idx = pieceOrder.indexOf(this.spotlightPiece);
      this.spotlightPiece = pieceOrder[(idx + 1) % pieceOrder.length];
      renderSpotlight();
    }, 5200);
  }

  renderChessHUD({
    state,
    status,
    mode,
    humanColor,
    cpuThinking,
    muted,
    touchMode = false,
    onToggleMute,
    onFlipView,
    onOpenSettings,
    onRestart,
    onMenu
  }) {
    this.muted = muted;
    this.clear();

    const turnLabel = state.turn === 'w' ? 'White to move' : 'Black to move';
    const modeTag = mode === 'cpu'
      ? (state.turn === humanColor ? 'You' : 'CPU')
      : 'Local 2P';

    const capsMarkup = (list) => list.map((p) => pieceSvg(p.color, p.type, 18)).join('');
    const wCaps = capsMarkup(state.captured.w);
    const bCaps = capsMarkup(state.captured.b);

    const rows = [];
    for (let i = 0; i < state.history.length; i += 2) {
      const m1 = state.history[i];
      const m2 = state.history[i + 1];
      const cls1 = m1?.duelWinner === 'attacker' ? 'history-duel-win' : m1?.duelWinner === 'defender' ? 'history-duel-def' : '';
      const cls2 = m2?.duelWinner === 'attacker' ? 'history-duel-win' : m2?.duelWinner === 'defender' ? 'history-duel-def' : '';
      rows.push(`
        <div class="history-row">
          <span class="history-num">${m1.moveNumber}.</span>
          <span class="${cls1}">${m1.san}</span>
          <span class="${cls2}">${m2 ? m2.san : ''}</span>
        </div>
      `);
    }

    const isKingSlayer = state.ruleMode === RULE_KING_SLAYER;
    const maxKingHp = state.kingMaxHp ?? KING_SLAYER_MAX_HP;
    const wKingHp = state.kingHp?.w ?? maxKingHp;
    const bKingHp = state.kingHp?.b ?? maxKingHp;
    const wKingPct = Math.max(0, Math.min(100, (wKingHp / maxKingHp) * 100));
    const bKingPct = Math.max(0, Math.min(100, (bKingHp / maxKingHp) * 100));
    const dangerLabel = isKingSlayer ? 'King in danger' : 'Check';

    const html = `
      <div class="chess-topbar">
        <div class="turn-pill">
          <span class="turn-dot ${state.turn}" aria-hidden="true"></span>
          <span class="turn-label">${turnLabel}</span>
          <span class="turn-who">${modeTag}</span>
          <span class="turn-sep"></span>
          <span class="rule-pill ${isKingSlayer ? 'rule-pill-slayer' : 'rule-pill-classic'}">${isKingSlayer ? 'King Slayer' : 'Classic'}</span>
          ${cpuThinking ? '<span class="thinking-tag">Thinking<span class="thinking-dots"></span></span>' : ''}
          ${status.inCheck && !status.isOver ? `<span class="check-badge">${dangerLabel}</span>` : ''}
        </div>
        <div class="topbar-actions toolstrip">
          <button type="button" id="btn-mute" class="tool-btn">${muteButtonInner(muted)}</button>
          <button type="button" id="btn-flip" class="tool-btn">${icon('flip')}<span class="tool-lbl">Flip</span></button>
          <button type="button" id="btn-settings" class="tool-btn">${icon('settings')}<span class="tool-lbl">Settings</span></button>
          <button type="button" id="btn-restart" class="tool-btn">${icon('restart')}<span class="tool-lbl">Restart</span></button>
          <button type="button" id="btn-menu" class="tool-btn">${icon('menu')}<span class="tool-lbl">Menu</span></button>
        </div>
      </div>

      ${isKingSlayer ? `
        <div class="panel mobile-king-strip">
          <div class="mks-item">
            <span class="mks-head">${pieceSvg('w', 'k', 14)}<b>${wKingHp}</b><i>/${maxKingHp}</i></span>
            <div class="king-hp-track"><div class="king-hp-fill king-hp-w" style="width:${wKingPct.toFixed(1)}%"></div></div>
          </div>
          <div class="mks-item">
            <span class="mks-head">${pieceSvg('b', 'k', 14)}<b>${bKingHp}</b><i>/${maxKingHp}</i></span>
            <div class="king-hp-track"><div class="king-hp-fill king-hp-b" style="width:${bKingPct.toFixed(1)}%"></div></div>
          </div>
        </div>
      ` : ''}

      <div class="panel side-panel side-left">
        ${isKingSlayer ? `
          <div class="panel-heading">King Health</div>
          <div class="king-hp-panel">
            <div class="king-hp-row">
              <div class="king-hp-head">
                <span>${pieceSvg('w', 'k', 15)}White King</span>
                <strong>${wKingHp}<i>/${maxKingHp}</i></strong>
              </div>
              <div class="king-hp-track">
                <div class="king-hp-fill king-hp-w" style="width:${wKingPct.toFixed(1)}%"></div>
              </div>
            </div>
            <div class="king-hp-row">
              <div class="king-hp-head">
                <span>${pieceSvg('b', 'k', 15)}Black King</span>
                <strong>${bKingHp}<i>/${maxKingHp}</i></strong>
              </div>
              <div class="king-hp-track">
                <div class="king-hp-fill king-hp-b" style="width:${bKingPct.toFixed(1)}%"></div>
              </div>
            </div>
          </div>
        ` : ''}
        <div class="panel-heading">Captured</div>
        <div class="captured-tray">
          <div>
            <div class="tray-label">White lost</div>
            <div class="tray-pieces">${wCaps || '<span class="tray-empty">None</span>'}</div>
          </div>
          <div>
            <div class="tray-label">Black lost</div>
            <div class="tray-pieces">${bCaps || '<span class="tray-empty">None</span>'}</div>
          </div>
        </div>
      </div>

      <div class="panel side-panel side-right">
        <div class="panel-heading">Moves</div>
        <div class="history-list" id="history-scroll">
          ${rows.length ? rows.join('') : '<span class="tray-empty">No moves yet</span>'}
        </div>
      </div>

      <div class="chess-hint">
        ${touchMode
          ? 'Tap a piece to move <i></i> Drag to orbit <i></i> Pinch to zoom <i></i> <b>Red ring</b> starts a duel'
          : 'Click a piece to move <i></i> Drag to orbit <i></i> Scroll to zoom <i></i> <b>Red ring</b> starts a duel'}
      </div>
    `;

    this.container.innerHTML = html;
    this.muteObserver = guardMuteButton(this.container.querySelector('#btn-mute'));

    const hist = this.container.querySelector('#history-scroll');
    if (hist) hist.scrollTop = hist.scrollHeight;

    this.container.querySelector('#btn-mute').addEventListener('click', onToggleMute);
    this.container.querySelector('#btn-flip').addEventListener('click', onFlipView);
    this.container.querySelector('#btn-settings').addEventListener('click', () => {
      if (onOpenSettings) onOpenSettings();
    });
    this.container.querySelector('#btn-restart').addEventListener('click', onRestart);
    this.container.querySelector('#btn-menu').addEventListener('click', onMenu);
  }

  showPromotionModal(color, onChoose) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const options = ['q', 'r', 'b', 'n'];

    backdrop.innerHTML = `
      <div class="panel modal-card" role="dialog" aria-label="Pawn promotion">
        <div class="modal-eyebrow">Eighth Rank</div>
        <h2 class="modal-title">Promotion</h2>
        <p class="modal-msg">Choose the piece, and the loadout it carries into every duel.</p>
        <div class="promo-grid">
          ${options.map((t) => {
            const cfg = PIECE_FIGHTER_CONFIG[t];
            return `
              <button type="button" class="btn promo-btn" data-promo="${t}">
                <span class="promo-glyph">${pieceSvg(color, t, 36)}</span>
                <span class="promo-name">${cfg.name}</span>
                <span class="promo-gun">${cfg.weaponName}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    backdrop.querySelectorAll('[data-promo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const piece = btn.getAttribute('data-promo');
        backdrop.remove();
        onChoose(piece);
      });
    });

    this.container.appendChild(backdrop);
  }

  showDuelUI({
    attackerInfo,
    defenderInfo,
    attackerStartingHp = null,
    defenderStartingHp = null,
    mode,
    humanColor,
    sensitivity = 1.0,
    touchMode = false,
    fpsCtrl = null,
    onPause = null,
    onResume = null,
    onSensitivityChange = null,
    onOpenSettings = null
  }) {
    this.clear();

    const atkCfg = PIECE_FIGHTER_CONFIG[attackerInfo.type];
    const defCfg = PIECE_FIGHTER_CONFIG[defenderInfo.type];
    const atkInitHp = attackerStartingHp != null ? attackerStartingHp : atkCfg.hp;
    const defInitHp = defenderStartingHp != null ? defenderStartingHp : defCfg.hp;
    const atkHpLabel = atkInitHp < atkCfg.hp ? `${atkInitHp}/${atkCfg.hp} HP` : `${atkCfg.hp} HP`;
    const defHpLabel = defInitHp < defCfg.hp ? `${defInitHp}/${defCfg.hp} HP` : `${defCfg.hp} HP`;

    const isSplit = mode === 'local';
    const p1Info = isSplit
      ? (attackerInfo.color === 'w' ? attackerInfo : defenderInfo)
      : (attackerInfo.color === humanColor ? attackerInfo : defenderInfo);
    const p2Info = p1Info === attackerInfo ? defenderInfo : attackerInfo;
    const p1StartHp = p1Info === attackerInfo ? attackerStartingHp : defenderStartingHp;
    const p2StartHp = p2Info === attackerInfo ? attackerStartingHp : defenderStartingHp;
    const p1Cfg = PIECE_FIGHTER_CONFIG[p1Info.type];

    const showTouchHud = !isSplit && Boolean(touchMode);
    const p1AbilityKeys = showTouchHud ? ['TAP', 'TAP', 'TAP'] : ABILITY_SLOT_KEYS.cpu;
    const hasUlt = (info) => pieceAbilities(info.type).some((a) => a.isUlt);
    const ctl = (k, v) => `<span class="ctl"><kbd>${k}</kbd>${v}</span>`;
    const controlsHtml = isSplit
      ? `<div class="vs-ctl-row"><strong>P1 · Left · White</strong>${ctl('WASD', 'Move')}${ctl('Mouse', 'Look')}${ctl('LMB', 'Shoot')}${ctl('Space/E', 'Ability')}${ctl('Q', 'Tactical')}${hasUlt(p1Info) ? ctl('F/X', 'Ultimate') : ''}${ctl('R', 'Reload')}</div>
         <div class="vs-ctl-row"><strong>P2 · Right · Black</strong>${ctl('IJKL', 'Move')}${ctl('Arrows', 'Look')}${ctl('Enter', 'Shoot')}${ctl('R-Shift', 'Ability')}${ctl('U', 'Tactical')}${hasUlt(p2Info) ? ctl('O', 'Ultimate') : ''}${ctl('Bksp', 'Reload')}<span class="ctl-note">Aim assist on</span></div>`
      : showTouchHud
        ? `<div class="vs-ctl-row"><strong>Touch</strong>${ctl('Left stick', 'Move, push far to sprint')}${ctl('Right side', 'Drag to aim')}${ctl('Fire', 'Hold and drag to track')}${ctl('Tap', `Abilities / Reload${p1Info.type === 'b' ? ' / Scope' : ''}`)}</div>`
        : `<div class="vs-ctl-row"><strong>${humanColor === 'w' ? 'White' : 'Black'}</strong>${ctl('WASD', 'Move')}${ctl('Shift', 'Sprint')}${ctl('Mouse', 'Look')}${ctl('LMB', 'Shoot')}${p1Info.type === 'b' ? `${ctl('Hold RMB', 'Scope')}${ctl('Space/E', 'Ability')}` : ctl('RMB/Space/E', 'Ability')}${ctl('Q', 'Tactical')}${hasUlt(p1Info) ? ctl('F/X', 'Ultimate') : ''}${ctl('R', 'Reload')}${ctl('Esc', 'Pause')}</div>`;

    const vsCard = (info, cfg, hpLabel, roleCls, roleName) => `
          <div class="panel vs-card ${roleCls === 'role-atk' ? 'vs-card-atk' : 'vs-card-def'}">
            <div class="vs-card-head">
              <span class="fc-role ${roleCls}">${roleName}</span>
              <span class="vs-side">${info.color === 'w' ? 'White' : 'Black'}</span>
            </div>
            <div class="vs-piece-name">${pieceSvg(info.color, info.type, 30)}<span>${cfg.name}</span><span class="vs-hp">${hpLabel}</span></div>
            <div class="vs-stat"><strong>Weapon</strong><span>${cfg.weaponName}. ${cfg.weaponDesc}</span></div>
            ${pieceAbilities(info.type).map((a) => `<div class="vs-stat ${a.isUlt ? 'vs-stat-ult' : ''}"><strong>${a.isUlt ? 'Ultimate' : a.slot === 0 ? 'Ability' : 'Tactical'}</strong><span>${a.name} <em>${a.cooldown}s</em>. ${a.desc}</span></div>`).join('')}
          </div>`;

    const root = document.createElement('div');
    root.className = `duel-hud-root vs-intro-active ${showTouchHud ? 'touch-mode-active' : ''}`;
    root.innerHTML = `
      <div class="fps-stage ${isSplit ? 'fps-stage-split' : ''}">
        ${renderFpsPaneMarkup({
          prefix: 'p1',
          fighterInfo: p1Info,
          startingHp: p1StartHp,
          label: 'P1 WHITE',
          abilityKeys: isSplit ? ABILITY_SLOT_KEYS.p1 : p1AbilityKeys,
          isSplit,
          showLockHint: !showTouchHud
        })}
        ${isSplit ? `
          <div class="split-divider"></div>
          ${renderFpsPaneMarkup({
            prefix: 'p2',
            fighterInfo: p2Info,
            startingHp: p2StartHp,
            label: 'P2 BLACK',
            abilityKeys: ABILITY_SLOT_KEYS.p2,
            isSplit: true,
            showLockHint: false
          })}
        ` : ''}
      </div>

      ${!isSplit ? `
        <div class="touch-hud" id="touch-hud" style="display:${showTouchHud ? 'block' : 'none'}">
          <div class="touch-joy-zone" id="touch-joy-zone">
            <div class="touch-joy-base" id="touch-joy-base">
              <div class="touch-joy-knob" id="touch-joy-knob"></div>
            </div>
          </div>
          <div class="touch-aim-zone" id="touch-aim-zone"></div>

          <button type="button" class="touch-pause-btn" id="touch-btn-pause" aria-label="Pause">${icon('pause', { size: 18 })}</button>

          <div class="touch-actions">
            ${p1Info.type === 'b' ? `
              <button type="button" class="touch-btn touch-btn-scope" id="touch-btn-scope" aria-label="Scope">
                <span class="tb-icon">${icon('scope', { size: 20 })}</span>
                <span class="tb-lbl">Scope</span>
              </button>
            ` : ''}
            <button type="button" class="touch-btn touch-btn-reload" id="touch-btn-reload" aria-label="Reload">
              <span class="tb-icon">${icon('restart', { size: 20 })}</span>
              <span class="tb-lbl">Reload</span>
            </button>
            <button type="button" class="touch-btn touch-btn-ability ready" id="touch-btn-ability" aria-label="Ability">
              <span class="tb-icon">${abilityIcon(p1Info.type, 22)}</span>
              <span class="tb-cd" id="touch-ab-cd"></span>
              <span class="tb-lbl">${p1Cfg.abilityName.split(' ')[0]}</span>
            </button>
            ${pieceAbilities(p1Info.type)[1] ? `
              <button type="button" class="touch-btn touch-btn-ability2 ready" id="touch-btn-ability2" aria-label="Tactical ability">
                <span class="tb-icon">${icon(pieceAbilities(p1Info.type)[1].icon, { size: 20 })}</span>
                <span class="tb-cd" id="touch-ab2-cd"></span>
                <span class="tb-lbl">${pieceAbilities(p1Info.type)[1].shortName}</span>
              </button>
            ` : ''}
            ${hasUlt(p1Info) ? `
              <button type="button" class="touch-btn touch-btn-ult" id="touch-btn-ult" aria-label="Ultimate">
                <span class="tb-icon">${icon(pieceAbilities(p1Info.type)[2].icon, { size: 22 })}</span>
                <span class="tb-cd" id="touch-ult-cd"></span>
                <span class="tb-lbl">Ult</span>
              </button>
            ` : ''}
            <button type="button" class="touch-btn touch-btn-fire" id="touch-btn-fire" aria-label="Fire">
              <span class="tb-icon">${icon('fire', { size: 28 })}</span>
              <span class="tb-lbl">Fire</span>
            </button>
          </div>
        </div>
      ` : ''}

      <div class="duel-clock-wrap">
        <div class="panel duel-timer">
          <div class="duel-timer-val" id="duel-clock">60</div>
          <div class="duel-timer-lbl">Seconds</div>
        </div>
      </div>

      <div class="ult-edge-flash" id="ult-edge-flash" aria-hidden="true"></div>
      <div class="ult-callout" id="ult-callout" aria-live="polite">
        <div class="ult-slash-beam" aria-hidden="true"></div>
        <div class="ult-cutin-plate">
          <div class="ult-speedlines" aria-hidden="true"></div>
          <div class="ult-sweep-flash" aria-hidden="true"></div>
          <div class="ult-crest">
            <div class="ult-crest-diamond" aria-hidden="true"></div>
            <span class="ult-crest-ability" id="ult-callout-icon"></span>
            <span class="ult-crest-piece" id="ult-callout-piece"></span>
          </div>
          <div class="ult-title-wrap">
            <span class="ult-title-echo" id="ult-callout-title-echo" aria-hidden="true"></span>
            <span class="ult-callout-text ult-title-main" id="ult-callout-text"></span>
          </div>
        </div>
      </div>

      <div class="vs-overlay" id="vs-overlay">
        <div class="vs-countdown" id="vs-countdown">3</div>
        <div class="vs-grid">
          ${vsCard(attackerInfo, atkCfg, atkHpLabel, 'role-atk', 'Attacker')}
          <div class="vs-badge">vs</div>
          ${vsCard(defenderInfo, defCfg, defHpLabel, 'role-def', 'Defender')}
        </div>
        <div class="panel vs-controls">${controlsHtml}</div>
      </div>

      <div class="fight-callout" id="fight-callout" style="display:none">FIGHT!</div>

      <div class="pause-overlay" id="duel-pause-overlay" style="display:none">
        <div class="panel pause-card" role="dialog" aria-label="Paused">
          <div class="modal-eyebrow">Duel suspended</div>
          <h2 class="modal-title">Paused</h2>
          <p class="modal-msg">Pointer released. Adjust sensitivity, then return to the fight.</p>

          ${renderCustomSensitivityMarkup('pause', sensitivity, { compact: true })}

          <div class="pause-actions">
            <button type="button" id="btn-resume-duel" class="btn btn-primary menu-btn-full">
              Resume Duel
            </button>
            <button type="button" id="btn-pause-settings" class="btn menu-btn-full">
              ${icon('settings')}<span>Video &amp; Controls</span>
            </button>
          </div>
        </div>
      </div>
    `;

    this.container.appendChild(root);

    const grabPane = (prefix) => ({
      pane: root.querySelector(`#${prefix}-pane`),
      lowhp: root.querySelector(`#${prefix}-lowhp`),
      invuln: root.querySelector(`#${prefix}-invuln`),
      scope: root.querySelector(`#${prefix}-scope`),
      xhair: root.querySelector(`#${prefix}-xhair`),
      hitmarker: root.querySelector(`#${prefix}-hitmarker`),
      dmgdir: root.querySelector(`#${prefix}-dmgdir`),
      assist: root.querySelector(`#${prefix}-assist`),
      lockhint: root.querySelector(`#${prefix}-lockhint`),
      hpNum: root.querySelector(`#${prefix}-hp-num`),
      hpFill: root.querySelector(`#${prefix}-hp-fill`),
      tempFill: root.querySelector(`#${prefix}-temp-fill`),
      shFill: root.querySelector(`#${prefix}-sh-fill`),
      abSlots: [0, 1, 2].map((i) => {
        const slot = root.querySelector(`#${prefix}-ab${i}`);
        if (!slot) return null;
        return {
          slot,
          ring: root.querySelector(`#${prefix}-ab${i}-ring`),
          cd: root.querySelector(`#${prefix}-ab${i}-cd`),
          act: root.querySelector(`#${prefix}-ab${i}-act`),
          lastCd: '',
          lastSweep: '',
          wasReady: true
        };
      }).filter(Boolean),
      ammoNum: root.querySelector(`#${prefix}-ammo-num`),
      ammoSub: root.querySelector(`#${prefix}-ammo-sub`),
      reloadTrack: root.querySelector(`#${prefix}-reload-track`),
      reloadFill: root.querySelector(`#${prefix}-reload-fill`)
    });

    const pauseOverlay = root.querySelector('#duel-pause-overlay');
    const pauseSettingsBtn = root.querySelector('#btn-pause-settings');
    const resumeBtn = root.querySelector('#btn-resume-duel');

    const sensCtrl = bindCustomSensitivityControl(root, 'pause', sensitivity, (val) => {
      if (onSensitivityChange) onSensitivityChange(val);
    });

    pauseSettingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onOpenSettings) onOpenSettings();
    });

    resumeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onResume) onResume();
    });

    pauseOverlay.addEventListener('click', (e) => {
      if (e.target === pauseOverlay && onResume) {
        onResume();
      }
    });

    if (!isSplit && fpsCtrl) {
      this.touchCleanup = bindTouchControls(root, fpsCtrl, { onPause });
    }

    this.duelEls = {
      root,
      isSplit,
      touchMode: showTouchHud,
      touchHud: root.querySelector('#touch-hud'),
      touchAbilityBtn: root.querySelector('#touch-btn-ability'),
      touchAbCd: root.querySelector('#touch-ab-cd'),
      touchAb2Btn: root.querySelector('#touch-btn-ability2'),
      touchAb2Cd: root.querySelector('#touch-ab2-cd'),
      touchUltBtn: root.querySelector('#touch-btn-ult'),
      touchUltCd: root.querySelector('#touch-ult-cd'),
      ultCallout: root.querySelector('#ult-callout'),
      ultEdgeFlash: root.querySelector('#ult-edge-flash'),
      ultCalloutText: root.querySelector('#ult-callout-text'),
      ultCalloutTitleEcho: root.querySelector('#ult-callout-title-echo'),
      ultCalloutIcon: root.querySelector('#ult-callout-icon'),
      ultCalloutPiece: root.querySelector('#ult-callout-piece'),
      ultCalloutSeq: 0,
      ultCalloutTimer: null,
      ultCalloutRaf: null,
      touchScopeBtn: root.querySelector('#touch-btn-scope'),
      clock: root.querySelector('#duel-clock'),
      vsOverlay: root.querySelector('#vs-overlay'),
      vsCountdown: root.querySelector('#vs-countdown'),
      fightCallout: root.querySelector('#fight-callout'),
      pauseOverlay,
      sensCtrl,
      p1: grabPane('p1'),
      p2: isSplit ? grabPane('p2') : null
    };
  }

  setDuelTouchMode(enabled) {
    if (!this.duelEls || this.duelEls.isSplit) return;
    const on = Boolean(enabled);
    this.duelEls.touchMode = on;
    if (this.duelEls.root) {
      this.duelEls.root.classList.toggle('touch-mode-active', on);
    }
    if (this.duelEls.touchHud) {
      this.duelEls.touchHud.style.display = on ? 'block' : 'none';
    }
  }

  setDuelPaused(paused, sensitivity = null) {
    if (!this.duelEls || !this.duelEls.pauseOverlay) return;
    this.duelEls.pauseOverlay.style.display = paused ? 'flex' : 'none';
    if (sensitivity !== null && this.duelEls.sensCtrl) {
      this.duelEls.sensCtrl.sync(sensitivity);
    }
  }

  updateDuelCountdown(text) {
    if (!this.duelEls || !this.duelEls.vsCountdown) return;

    if (text === 'FIGHT!') {
      // Reveal the bottom HUD bar only once the VS intro clears (no overlap with .vs-controls)
      document.querySelectorAll('.duel-hud-root.vs-intro-active').forEach((el) => el.classList.remove('vs-intro-active'));
      if (this.duelEls.vsOverlay) {
        this.duelEls.vsOverlay.style.display = 'none';
      }
      if (this.duelEls.fightCallout) {
        if (this.fightCalloutTimeout) clearTimeout(this.fightCalloutTimeout);
        const el = this.duelEls.fightCallout;
        el.textContent = 'FIGHT!';
        el.style.display = 'block';
        el.classList.remove('fight-callout-anim');
        void el.offsetWidth;
        el.classList.add('fight-callout-anim');
        this.fightCalloutTimeout = setTimeout(() => {
          el.style.display = 'none';
          el.classList.remove('fight-callout-anim');
          this.fightCalloutTimeout = null;
        }, 550);
      }
      return;
    }

    if (text === '1' && this.duelEls.vsOverlay) {
      this.duelEls.vsOverlay.classList.add('vs-clearing');
    }

    this.duelEls.vsCountdown.textContent = text;
    this.duelEls.vsCountdown.style.animation = 'none';
    void this.duelEls.vsCountdown.offsetWidth;
    this.duelEls.vsCountdown.style.animation = 'popIn 0.25s ease-out';
  }

  _updateFpsPane(els, data, snap, isP2 = false) {
    if (!els || !data) return;
    const c = els._cache || (els._cache = {});

    // HP, Temporary Bonus HP (5s Royal Guard), & Shield bars (dirty-checked to avoid layout thrash)
    const tempHp = data.tempHp || 0;
    const hpW = `${Math.max(0, Math.min(100, (data.hp / data.maxHp) * 100)).toFixed(2)}%`;
    if (hpW !== c.hpW) {
      els.hpFill.style.width = hpW;
      c.hpW = hpW;
    }
    if (els.tempFill) {
      const tempW = tempHp > 0
        ? `${Math.max(0, Math.min(100, ((data.hp + tempHp) / data.maxHp) * 100)).toFixed(2)}%`
        : '0%';
      if (tempW !== c.tempW) {
        els.tempFill.style.width = tempW;
        c.tempW = tempW;
      }
    }
    const shW = `${Math.max(0, Math.min(100, (data.shieldHp / data.maxHp) * 100)).toFixed(2)}%`;
    if (shW !== c.shW) {
      els.shFill.style.width = shW;
      c.shW = shW;
    }
    const hpKey = `${data.hp}|${data.maxHp}|${tempHp}|${data.shieldHp}`;
    if (hpKey !== c.hpKey) {
      c.hpKey = hpKey;
      let hpText;
      if (tempHp > 0 && data.shieldHp > 0) hpText = `${data.hp} +${tempHp} TEMP +${data.shieldHp} SHD`;
      else if (tempHp > 0) hpText = `${data.hp} +${tempHp} TEMP`;
      else if (data.shieldHp > 0) hpText = `${data.hp} +${data.shieldHp} SHD`;
      else hpText = `${data.hp}/${data.maxHp}`;
      els.hpNum.textContent = hpText;
    }

    // Low HP red edge vignette
    const lowOp = data.lowHp > 0.01 ? (data.lowHp * 0.85).toFixed(3) : '0';
    if (lowOp !== c.lowOp) {
      els.lowhp.style.opacity = lowOp;
      c.lowOp = lowOp;
    }

    // Invulnerability shimmer border (Pawn dash / spawn protect)
    const invOp = data.invulnActive ? '1' : '0';
    if (invOp !== c.invOp) {
      els.invuln.style.opacity = invOp;
      c.invOp = invOp;
    }

    // Sniper scope (Bishop only)
    if (els.scope) {
      const scoped = Boolean(data.scoped);
      if (scoped !== c.scoped) {
        els.scope.classList.toggle('active', scoped);
        c.scoped = scoped;
      }
    }

    // Dynamic crosshair bloom
    if (els.xhair) {
      const xhairDisp = data.scoped ? 'none' : 'block';
      if (xhairDisp !== c.xhairDisp) {
        els.xhair.style.display = xhairDisp;
        c.xhairDisp = xhairDisp;
      }
      if (!data.scoped) {
        const bloomPx = Math.round(data.spreadNorm * 14);
        if (bloomPx !== c.bloomPx) {
          els.xhair.style.setProperty('--bloom', `${bloomPx}px`);
          c.bloomPx = bloomPx;
        }
        let xhairTf;
        if (data.type === 'n') {
          const ringScale = 1 + data.spreadNorm * 0.45;
          xhairTf = `translate(-50%, -50%) scale(${ringScale.toFixed(3)})`;
        } else if (data.type === 'k' && data.chargeProgress > 0.02) {
          const s = 1 - data.chargeProgress * 0.35;
          xhairTf = `translate(-50%, -50%) scale(${s.toFixed(3)}) rotate(${Math.round(data.chargeProgress * 45)}deg)`;
        } else {
          xhairTf = 'translate(-50%, -50%)';
        }
        if (xhairTf !== c.xhairTf) {
          els.xhair.style.transform = xhairTf;
          c.xhairTf = xhairTf;
        }
      }
    }

    // Hit marker pop
    if (els.hitmarker) {
      const hitOp = data.hitMarker > 0 ? data.hitMarker.toFixed(2) : '0';
      if (hitOp !== c.hitOp) {
        els.hitmarker.style.opacity = hitOp;
        c.hitOp = hitOp;
      }
      if (data.hitMarker > 0) {
        const hitTf = `translate(-50%, -50%) scale(${(1 + (1 - data.hitMarker) * 0.28).toFixed(3)})`;
        if (hitTf !== c.hitTf) {
          els.hitmarker.style.transform = hitTf;
          c.hitTf = hitTf;
        }
      }
    }

    // Directional damage indicator arc around crosshair
    if (els.dmgdir) {
      const dmgOp = data.damageIndicator > 0 ? data.damageIndicator.toFixed(2) : '0';
      if (dmgOp !== c.dmgOp) {
        els.dmgdir.style.opacity = dmgOp;
        c.dmgOp = dmgOp;
      }
      if (data.damageIndicator > 0) {
        // damageDirAngle = 0 -> ahead (top), +PI/2 -> left (since +yaw is left), -PI/2 -> right
        const deg = (-data.damageDirAngle * 180) / Math.PI;
        const dmgTf = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
        if (dmgTf !== c.dmgTf) {
          els.dmgdir.style.transform = dmgTf;
          c.dmgTf = dmgTf;
        }
      }
    }

    // P2 Aim Assist lock indicator
    if (els.assist && isP2) {
      const assistDisp = data.aimAssistLocked ? 'block' : 'none';
      if (assistDisp !== c.assistDisp) {
        els.assist.style.display = assistDisp;
        c.assistDisp = assistDisp;
      }
    }

    // Pointer lock hint (only on desktop when unlocked & not paused)
    if (els.lockhint) {
      const showHint = !this.duelEls?.touchMode && snap.phase === 'fighting' && !snap.paused && !snap.pointerLocked;
      const lockDisp = showHint ? 'block' : 'none';
      if (lockDisp !== c.lockDisp) {
        els.lockhint.style.display = lockDisp;
        c.lockDisp = lockDisp;
      }
    }

    // Sync mobile touch Ability cooldown & Scope button state
    if (!isP2 && this.duelEls?.touchAbilityBtn) {
      const ready = data.abilityCooldown <= 0.05;
      if (ready !== c.tAbReady) {
        this.duelEls.touchAbilityBtn.classList.toggle('ready', ready);
        c.tAbReady = ready;
      }
      if (this.duelEls.touchAbCd) {
        const cdStr = ready ? '' : data.abilityCooldown.toFixed(1);
        if (cdStr !== c.tAbCd) {
          this.duelEls.touchAbCd.textContent = cdStr;
          c.tAbCd = cdStr;
        }
      }
      if (this.duelEls.touchScopeBtn) {
        const sc = Boolean(data.scoped);
        if (sc !== c.tScoped) {
          this.duelEls.touchScopeBtn.classList.toggle('active', sc);
          c.tScoped = sc;
        }
      }
      const abs = data.abilities || [];
      const syncTouch = (btn, cdEl, a, key) => {
        if (!btn || !a) return;
        const r = a.cooldown <= 0.05;
        const rKey = `${key}_r`;
        if (r !== c[rKey]) {
          btn.classList.toggle('ready', r);
          c[rKey] = r;
        }
        const sw = `${Math.round((r ? 1 : 1 - a.cooldown / Math.max(0.1, a.maxCooldown)) * 360)}deg`;
        const sKey = `${key}_s`;
        if (sw !== c[sKey]) {
          btn.style.setProperty('--sweep', sw);
          c[sKey] = sw;
        }
        if (cdEl) {
          const txt = r ? '' : a.cooldown.toFixed(a.cooldown < 10 ? 1 : 0);
          const tKey = `${key}_t`;
          if (txt !== c[tKey]) {
            cdEl.textContent = txt;
            c[tKey] = txt;
          }
        }
      };
      syncTouch(this.duelEls.touchAb2Btn, this.duelEls.touchAb2Cd, abs[1], 't2');
      syncTouch(this.duelEls.touchUltBtn, this.duelEls.touchUltCd, abs[2] && abs[2].isUlt ? abs[2] : null, 'tu');
    }

    // Ability dock: conic cooldown sweeps, CD numbers, active-duration bars, Ultimate ready glow
    const abilities = data.abilities || [];
    for (let i = 0; i < els.abSlots.length; i++) {
      const ui = els.abSlots[i];
      const a = abilities[i];
      if (!a) continue;
      const ready = a.cooldown <= 0.05;
      if (ready !== ui.wasReady) {
        ui.slot.classList.toggle('ready', ready);
        if (ready) {
          // Restart the CSS ready flash on next frame without forcing a synchronous layout reflow
          ui.slot.classList.remove('ab-flash');
          requestAnimationFrame(() => ui.slot.classList.add('ab-flash'));
        }
        ui.wasReady = ready;
      }
      const sweep = ready ? '360deg' : `${Math.round((1 - a.cooldown / Math.max(0.1, a.maxCooldown)) * 360)}deg`;
      if (sweep !== ui.lastSweep) {
        ui.ring.style.setProperty('--sweep', sweep);
        ui.lastSweep = sweep;
      }
      const cdText = ready ? '' : a.cooldown.toFixed(a.cooldown < 10 ? 1 : 0);
      if (cdText !== ui.lastCd) {
        ui.cd.textContent = cdText;
        ui.lastCd = cdText;
      }
      const actStr = a.active > 0.001 ? a.active.toFixed(3) : '0';
      if (actStr !== ui.lastAct) {
        ui.act.style.transform = `scaleX(${actStr})`;
        ui.lastAct = actStr;
      }
      const isAct = a.active > 0.001;
      if (isAct !== ui.wasActive) {
        ui.slot.classList.toggle('active', isAct);
        ui.wasActive = isAct;
      }
    }

    // Ammo counter & reload bar (dirty-checked: never re-parse innerHTML every frame!)
    if (data.weaponName !== c.weaponName) {
      els.ammoSub.textContent = data.weaponName;
      c.weaponName = data.weaponName;
    }
    const reloading = Boolean(data.reloading);
    const ammoKey = reloading ? 'R' : `${data.ammo}/${data.maxAmmo}`;
    if (ammoKey !== c.ammoKey) {
      c.ammoKey = ammoKey;
      if (reloading) {
        els.ammoNum.innerHTML = `<span class="ammo-reloading">RELOAD</span>`;
      } else {
        els.ammoNum.innerHTML = `${data.ammo}<span>/${data.maxAmmo}</span>`;
      }
    }
    const reloadDisp = reloading ? 'block' : 'none';
    if (reloadDisp !== c.reloadDisp) {
      els.reloadTrack.style.display = reloadDisp;
      c.reloadDisp = reloadDisp;
    }
    if (reloading) {
      const reloadW = `${Math.round(data.reloadPct * 100)}%`;
      if (reloadW !== c.reloadW) {
        els.reloadFill.style.width = reloadW;
        c.reloadW = reloadW;
      }
    }
  }

  updateDuelHUD(snap) {
    if (!this.duelEls || !snap) return;
    const secs = Math.ceil(snap.timeRemaining);
    if (secs !== this.duelEls._lastSecs) {
      this.duelEls._lastSecs = secs;
      this.duelEls.clock.textContent = String(secs);
      const isLow = secs <= 10;
      if (isLow !== this.duelEls._lastClockLow) {
        this.duelEls._lastClockLow = isLow;
        this.duelEls.clock.classList.toggle('low', isLow);
      }
    }

    this._updateFpsPane(this.duelEls.p1, snap.p1, snap, false);
    if (this.duelEls.isSplit && this.duelEls.p2) {
      this._updateFpsPane(this.duelEls.p2, snap.p2, snap, true);
    }

    // Graphic English Ultimate Cut-In: Logo + big English catchphrase gliding Left → Slow Center → Right
    const uc = snap.ultCallout;
    const els = this.duelEls;
    if (uc && els.ultCallout && uc.seq !== els.ultCalloutSeq) {
      els.ultCalloutSeq = uc.seq;
      const catchphrase = uc.enLine || uc.ultName || uc.text || 'ULTIMATE!';

      els.ultCalloutText.textContent = catchphrase;
      if (els.ultCalloutTitleEcho) els.ultCalloutTitleEcho.textContent = catchphrase;
      els.ultCalloutIcon.innerHTML = icon(uc.icon, { size: 60 });
      if (els.ultCalloutPiece) els.ultCalloutPiece.innerHTML = pieceSvg(uc.color, uc.type, 50);

      const el = els.ultCallout;
      const flash = els.ultEdgeFlash;
      const accent = uc.accent || (uc.color === 'w' ? '#ffd863' : '#ff5e6c');
      const accent2 = uc.accent2 || (uc.color === 'w' ? '#ff9138' : '#c93838');
      el.style.setProperty('--uc-accent', accent);
      el.style.setProperty('--uc-accent2', accent2);
      if (flash) {
        flash.style.setProperty('--uc-accent', accent);
        flash.style.setProperty('--uc-accent2', accent2);
      }

      const themeCls = `ult-theme-${uc.theme || 'king'}`;
      el.classList.remove(
        'ult-callout-w', 'ult-callout-b',
        'ult-theme-knight', 'ult-theme-bishop', 'ult-theme-rook', 'ult-theme-queen', 'ult-theme-king',
        'show'
      );
      el.classList.add(uc.color === 'w' ? 'ult-callout-w' : 'ult-callout-b', themeCls);
      if (flash) flash.classList.remove('show');

      if (els.ultCalloutRaf) cancelAnimationFrame(els.ultCalloutRaf);
      if (els.ultCalloutTimer) clearTimeout(els.ultCalloutTimer);
      els.ultCalloutRaf = requestAnimationFrame(() => {
        els.ultCalloutRaf = null;
        el.classList.add('show');
        if (flash) flash.classList.add('show');
      });
      els.ultCalloutTimer = setTimeout(() => {
        el.classList.remove('show');
        if (flash) flash.classList.remove('show');
        els.ultCalloutTimer = null;
      }, 2300);
    }
  }

  showResultBanner(title, subtitle, accentColor = '#e6b85c', durationMs = 2600) {
    if (this.bannerTimeout) clearTimeout(this.bannerTimeout);
    const existing = this.container.querySelector('.result-banner');
    if (existing) existing.remove();

    const accent = ACCENT_REMAP[String(accentColor).toLowerCase()] || accentColor;
    const banner = document.createElement('div');
    banner.className = 'panel result-banner';
    banner.style.setProperty('--banner-accent', accent);
    banner.innerHTML = `
      <div class="result-kicker">Duel resolved</div>
      <h2>${title}</h2>
      <p>${subtitle}</p>
    `;
    this.container.appendChild(banner);

    this.bannerTimeout = setTimeout(() => {
      banner.remove();
    }, durationMs);
  }

  showGameOverModal(status, { onRestart, onMenu }) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const winnerText =
      status.winner === 'w' ? 'White Victory'
        : status.winner === 'b' ? 'Black Victory'
          : 'Draw';
    const emblem = status.winner === 'w' || status.winner === 'b'
      ? `<div class="gameover-emblem">${pieceSvg(status.winner, 'k', 44)}</div>`
      : '';

    backdrop.innerHTML = `
      <div class="panel modal-card gameover-card ${status.winner === 'b' ? 'gameover-b' : ''}" role="dialog" aria-label="Game over">
        ${emblem}
        <div class="modal-eyebrow">${status.label}</div>
        <h2 class="modal-title">${winnerText}</h2>
        <p class="modal-msg">${status.message}</p>
        <div class="modal-actions">
          <button type="button" id="go-restart" class="btn btn-primary">Play Again</button>
          <button type="button" id="go-menu" class="btn">Main Menu</button>
        </div>
      </div>
    `;

    backdrop.querySelector('#go-restart').addEventListener('click', () => {
      backdrop.remove();
      onRestart();
    });
    backdrop.querySelector('#go-menu').addEventListener('click', () => {
      backdrop.remove();
      onMenu();
    });

    this.container.appendChild(backdrop);
  }
}
