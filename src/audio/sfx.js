/**
 * Real Weapon & Sci-Fi Laser Blaster Audio + Cached Modern Anime Ability SFX, Ult Voice-Overs & Procedural WebAudio Fallback
 */
import { getUltVoiceFiles, resolveUltVoiceUrl } from './ultVoices.js';
import { ABILITY_SFX_FILES, getAbilitySfxFiles } from './abilitySfx.js';
import { WEAPON_SFX_FILES, PIECE_RELOAD_SFX_KEY, getWeaponSfxFiles } from './weaponSfx.js';

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.masterVolume = 1.0;
    this.noiseBuffer = null;

    // Shared cached sample loader (Ult Japanese voices + modern anime ability SFX)
    this._voiceRawBuffers = new Map();
    this._voiceRawPromises = new Map();
    this._voiceAudioBuffers = new Map();
    this._voiceDecodePromises = new Map();
    this._voiceInput = null;
    this._voiceGain = null;
    this._sfxInput = null;
    this._sfxGain = null;
    this._weaponInput = null;
    this._weaponGain = null;
    this._reverbConvolver = null;
    this._reverbGain = null;
    this._reverbBus = null;
    this._activeVoiceSource = null;
    this._activeVoiceGain = null;
    this._voicePlayToken = 0;
    this._activeChargeSource = null;
    this._activeChargeGain = null;
    this._minigunVoices = [];
  }

  ensureContext() {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.noiseBuffer && this.ctx) {
      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 1.0;
      const buf = this.ctx.createBuffer(1, length, sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    }
    // Decode any voice clips that were pre-fetched before AudioContext unlocked
    if (this.ctx && this._voiceRawBuffers.size > this._voiceAudioBuffers.size) {
      for (const file of this._voiceRawBuffers.keys()) {
        if (!this._voiceAudioBuffers.has(file) && !this._voiceDecodePromises.has(file)) {
          this._decodeVoiceBuffer(this.ctx, file);
        }
      }
    }
    return this.ctx;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._syncVoiceGain();
    if (this.muted) {
      this.stopUltVoice();
      this.stopPlasmaCharge();
    }
  }

  setVolume(volume) {
    const v = Number(volume);
    this.masterVolume = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1.0;
    this._syncVoiceGain();
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  _syncVoiceGain() {
    if (this._voiceGain && this.ctx) {
      const target = this.muted ? 0 : Math.max(0, this.masterVolume * 1.12);
      try {
        this._voiceGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
      } catch {
        this._voiceGain.gain.value = target;
      }
    }
    if (this._sfxGain && this.ctx) {
      const target = this.muted ? 0 : Math.max(0, this.masterVolume * 0.94);
      try {
        this._sfxGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
      } catch {
        this._sfxGain.gain.value = target;
      }
    }
    if (this._weaponGain && this.ctx) {
      const target = this.muted ? 0 : Math.max(0, this.masterVolume * 0.96);
      try {
        this._weaponGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
      } catch {
        this._weaponGain.gain.value = target;
      }
    }
    if (this._reverbGain && this.ctx) {
      const target = this.muted ? 0 : Math.max(0, this.masterVolume * 0.96);
      try {
        this._reverbGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
      } catch {
        this._reverbGain.gain.value = target;
      }
    }
  }

  /**
   * Build a lush procedural stereo room-reverb impulse response once per AudioContext
   * so HD stereo weapons, anime SFX, and Japanese voices share a warm acoustic decay tail
   * with smooth early reflections and zero dry cutoffs.
   */
  _ensureReverbBus(ctx) {
    if (this._reverbBus) return this._reverbBus;
    const sampleRate = ctx.sampleRate || 48000;
    const dur = 1.45;
    const length = Math.floor(sampleRate * dur);
    const ir = ctx.createBuffer(2, length, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        // Natural early-reflection onset + long warm exponential decay all the way to silence
        const env = Math.min(1, i / (sampleRate * 0.014)) * Math.pow(1 - t, 3.2);
        const white = Math.random() * 2 - 1;
        // Progressive high-frequency air absorption so late reflections bloom warmly
        const alpha = 0.42 - 0.28 * t;
        lp = lp + alpha * (white - lp);
        data[i] = lp * env;
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = ir;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 3800;
    const wetMaster = ctx.createGain();
    wetMaster.gain.value = this.muted ? 0 : Math.max(0, this.masterVolume * 0.96);
    convolver.connect(damp);
    damp.connect(wetMaster);
    wetMaster.connect(ctx.destination);
    this._reverbConvolver = convolver;
    this._reverbGain = wetMaster;
    this._reverbBus = { input: convolver };
    return this._reverbBus;
  }

  _ensureSfxBus(ctx) {
    if (this._sfxInput && this._sfxGain) return this._sfxInput;
    const input = ctx.createGain();
    input.gain.value = 1.0;

    // Smooth modern-anime tone shaping: tame harsh MP3 highs, gentle air sheen, fast compressor
    const smoothTop = ctx.createBiquadFilter();
    smoothTop.type = 'lowpass';
    smoothTop.frequency.value = 14200;
    smoothTop.Q.value = 0.6;

    const air = ctx.createBiquadFilter();
    air.type = 'highshelf';
    air.frequency.value = 4200;
    air.gain.value = 1.2;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -13;
    comp.knee.value = 12;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.004;
    comp.release.value = 0.14;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : Math.max(0, this.masterVolume * 0.94);

    // Dry path
    input.connect(smoothTop);
    smoothTop.connect(air);
    air.connect(comp);
    comp.connect(master);

    // Send into the shared warm arena reverb tail (single wet return -> destination)
    const rev = this._ensureReverbBus(ctx);
    const revSend = ctx.createGain();
    revSend.gain.value = 0.20;
    comp.connect(revSend);
    revSend.connect(rev.input);

    master.connect(ctx.destination);

    this._sfxInput = input;
    this._sfxGain = master;
    return input;
  }

  /**
   * Dedicated HD stereo weapon mastering bus: preserves crisp 48kHz firearm & laser transients,
   * glues rapid-fire bursts transparently, and blends natural acoustic room reflections so every
   * shot decays organically into the arena with zero abrupt cutoffs.
   */
  _ensureWeaponBus(ctx) {
    if (this._weaponInput && this._weaponGain) return this._weaponInput;
    const input = ctx.createGain();
    input.gain.value = 1.0;

    // Gentle low-end body warmth without muddying stereo detail
    const punch = ctx.createBiquadFilter();
    punch.type = 'lowshelf';
    punch.frequency.value = 120;
    punch.gain.value = 1.0;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 14;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.003;
    comp.release.value = 0.16;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : Math.max(0, this.masterVolume * 0.96);

    input.connect(punch);
    punch.connect(comp);
    comp.connect(master);

    // Rich stereo arena reverb send so every gunshot & laser tail melts smoothly into the room
    const rev = this._ensureReverbBus(ctx);
    const revSend = ctx.createGain();
    revSend.gain.value = 0.22;
    comp.connect(revSend);
    revSend.connect(rev.input);

    master.connect(ctx.destination);

    this._weaponInput = input;
    this._weaponGain = master;
    return input;
  }

  _ensureVoiceBus(ctx) {
    if (this._voiceInput && this._voiceGain) return this._voiceInput;
    const input = ctx.createGain();
    input.gain.value = 1.0;

    // Vocal presence boost so Japanese lines cut cleanly over explosions & gunfire
    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2850;
    presence.Q.value = 0.85;
    presence.gain.value = 2.8;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 12;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.004;
    comp.release.value = 0.14;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : Math.max(0, this.masterVolume * 1.12);

    // Dry punchy vocal path
    input.connect(presence);
    presence.connect(comp);
    comp.connect(master);

    // Send into the shared warm arena reverb + subtle anime slapback so spoken endings bloom smoothly
    const rev = this._ensureReverbBus(ctx);
    const revSend = ctx.createGain();
    revSend.gain.value = 0.28;
    comp.connect(revSend);
    revSend.connect(rev.input);

    const delay = ctx.createDelay(0.4);
    delay.delayTime.value = 0.115;
    const echoFilter = ctx.createBiquadFilter();
    echoFilter.type = 'lowpass';
    echoFilter.frequency.value = 2200;
    const echoGain = ctx.createGain();
    echoGain.gain.value = 0.12;
    comp.connect(delay);
    delay.connect(echoFilter);
    echoFilter.connect(echoGain);
    echoGain.connect(master);

    master.connect(ctx.destination);
    this._voiceInput = input;
    this._voiceGain = master;
    return input;
  }

  _fetchVoiceRaw(file) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return Promise.resolve(null);
    if (this._voiceRawBuffers.has(file)) return Promise.resolve(this._voiceRawBuffers.get(file));
    if (this._voiceRawPromises.has(file)) return this._voiceRawPromises.get(file);

    const url = resolveUltVoiceUrl(file);
    const p = fetch(url, { cache: 'force-cache' })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((ab) => {
        if (ab) this._voiceRawBuffers.set(file, ab);
        return ab;
      })
      .catch(() => null)
      .finally(() => {
        this._voiceRawPromises.delete(file);
      });
    this._voiceRawPromises.set(file, p);
    return p;
  }

  _decodeVoiceBuffer(ctx, file) {
    if (!ctx) return Promise.resolve(null);
    if (this._voiceAudioBuffers.has(file)) return Promise.resolve(this._voiceAudioBuffers.get(file));
    if (this._voiceDecodePromises.has(file)) return this._voiceDecodePromises.get(file);

    const p = this._fetchVoiceRaw(file)
      .then((raw) => {
        if (!raw || !ctx) return null;
        return ctx.decodeAudioData(raw.slice(0));
      })
      .then((decoded) => {
        if (decoded) this._voiceAudioBuffers.set(file, decoded);
        return decoded;
      })
      .catch(() => null)
      .finally(() => {
        this._voiceDecodePromises.delete(file);
      });
    this._voiceDecodePromises.set(file, p);
    return p;
  }

  /**
   * Background-preload Ultimate Japanese voice clips for the given piece types (or all).
   * Non-blocking and safe to call before AudioContext unlocks (caches raw ArrayBuffers first).
   */
  preloadUltVoices(pieceTypes = null) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const files = getUltVoiceFiles(pieceTypes);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (this._voiceAudioBuffers.has(file)) continue;
      if (this.ctx) {
        this._decodeVoiceBuffer(this.ctx, file);
      } else {
        this._fetchVoiceRaw(file);
      }
    }
  }

  /**
   * Background-preload modern anime ability SFX for the given piece types (or all).
   */
  preloadAbilitySfx(pieceTypes = null) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const files = getAbilitySfxFiles(pieceTypes);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (this._voiceAudioBuffers.has(file)) continue;
      if (this.ctx) {
        this._decodeVoiceBuffer(this.ctx, file);
      } else {
        this._fetchVoiceRaw(file);
      }
    }
  }

  /**
   * Background-preload real weapon & laser blaster SFX for the given piece types (or all).
   */
  preloadWeaponSfx(pieceTypes = null) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const files = getWeaponSfxFiles(pieceTypes);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (this._voiceAudioBuffers.has(file)) continue;
      if (this.ctx) {
        this._decodeVoiceBuffer(this.ctx, file);
      } else {
        this._fetchVoiceRaw(file);
      }
    }
  }

  /** Preload Japanese Ult voices, modern anime ability SFX, and real weapon SFX for active duelists. */
  preloadDuelAudio(pieceTypes = null) {
    this.preloadUltVoices(pieceTypes);
    this.preloadAbilitySfx(pieceTypes);
    this.preloadWeaponSfx(pieceTypes);
  }

  /**
   * Play a cached HD stereo weapon / laser blaster sample through the weapon mastering bus.
   * Preserves the full mastered decay tail and feathers out organically via exponential smoothing.
   */
  _playWeaponSample(key, { gain = 0.85, rate = 1.0, rateJitter = 0, delay = 0, trackAs = null } = {}) {
    if (this.muted || this.masterVolume <= 0.001) return true;
    const file = WEAPON_SFX_FILES[key];
    if (!file) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;

    const buf = this._voiceAudioBuffers.get(file);
    if (!buf) {
      this._decodeVoiceBuffer(ctx, file);
      return false;
    }

    if (trackAs === 'plasmaCharge') {
      this.stopPlasmaCharge();
    }

    const bus = this._ensureWeaponBus(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const jitter = rateJitter ? (Math.random() * 2 - 1) * rateJitter : 0;
    const finalRate = Math.max(0.5, Math.min(2.0, rate + jitter));
    src.playbackRate.value = finalRate;

    const startTime = ctx.currentTime + Math.max(0, delay);
    const playDur = buf.duration / finalRate;
    const targetGain = Math.max(0.01, gain);
    // Gentle safety tail feather only over the very last fraction (clips already decay naturally to silence)
    const featherDur = Math.min(0.24, playDur * 0.14);
    const featherStart = startTime + Math.max(0.01, playDur - featherDur);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(targetGain, startTime + 0.002);
    g.gain.setTargetAtTime(0.0001, featherStart, Math.max(0.015, featherDur / 3.8));

    src.connect(g);
    g.connect(bus);

    if (trackAs === 'plasmaCharge') {
      this._activeChargeSource = src;
      this._activeChargeGain = g;
      src.onended = () => {
        if (this._activeChargeSource === src) {
          this._activeChargeSource = null;
          this._activeChargeGain = null;
        }
      };
    } else if (trackAs === 'minigun') {
      // Soft voice-stealing cap (12 voices) so rapid bursts stay clean while final rounds ring out completely
      const entry = { src, gain: g };
      this._minigunVoices.push(entry);
      src.onended = () => {
        const idx = this._minigunVoices.indexOf(entry);
        if (idx >= 0) this._minigunVoices.splice(idx, 1);
      };
      while (this._minigunVoices.length > 12) {
        const oldest = this._minigunVoices.shift();
        try {
          const now = ctx.currentTime;
          oldest.gain.gain.cancelScheduledValues(now);
          oldest.gain.gain.setValueAtTime(Math.max(0.0001, oldest.gain.gain.value), now);
          oldest.gain.gain.setTargetAtTime(0.0001, now, 0.045);
          oldest.src.stop(now + 0.22);
        } catch {
          // already finished
        }
      }
    }

    src.start(startTime);
    return true;
  }

  /** Smoothly crossfade out an in-progress King laser blaster charge sound (on cancel, reload, or fire). */
  stopPlasmaCharge() {
    if (!this._activeChargeSource) return;
    const src = this._activeChargeSource;
    const g = this._activeChargeGain;
    this._activeChargeSource = null;
    this._activeChargeGain = null;
    try {
      if (g && this.ctx) {
        const now = this.ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
        g.gain.setTargetAtTime(0.0001, now, 0.032);
        src.stop(now + 0.14);
      } else {
        src.stop();
      }
    } catch {
      // already stopped
    }
  }

  /**
   * Play a cached modern anime ability SFX sample through the mastering bus.
   * Returns true if played immediately from cache; otherwise queues async decode
   * and returns false so the caller can play its instant procedural fallback.
   */
  _playAbilitySample(key, { gain = 0.82, rate = 1.0, rateJitter = 0, delay = 0 } = {}) {
    if (this.muted || this.masterVolume <= 0.001) return true;
    const file = ABILITY_SFX_FILES[key];
    if (!file) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;

    const buf = this._voiceAudioBuffers.get(file);
    if (!buf) {
      this._decodeVoiceBuffer(ctx, file);
      return false;
    }

    const bus = this._ensureSfxBus(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const jitter = rateJitter ? (Math.random() * 2 - 1) * rateJitter : 0;
    const finalRate = Math.max(0.5, Math.min(2.0, rate + jitter));
    src.playbackRate.value = finalRate;

    const startTime = ctx.currentTime + Math.max(0, delay);
    const playDur = buf.duration / finalRate;
    const targetGain = Math.max(0.01, gain);
    const fadeOutDur = Math.min(0.24, playDur * 0.2);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(targetGain, startTime + 0.006);
    g.gain.setTargetAtTime(0.0001, startTime + Math.max(0.01, playDur - fadeOutDur), Math.max(0.02, fadeOutDur / 3.6));

    src.connect(g);
    g.connect(bus);
    src.start(startTime);
    return true;
  }

  /** Stop any currently playing Ultimate voice cleanly with a smooth crossfade-out. */
  stopUltVoice() {
    this._voicePlayToken++;
    if (this._activeVoiceSource) {
      const src = this._activeVoiceSource;
      const g = this._activeVoiceGain;
      this._activeVoiceSource = null;
      this._activeVoiceGain = null;
      try {
        if (g && this.ctx) {
          const now = this.ctx.currentTime;
          g.gain.cancelScheduledValues(now);
          g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
          src.stop(now + 0.12);
        } else {
          src.stop();
        }
      } catch {
        // already stopped
      }
    }
  }

  /** Crisp anime cut-in super-arts flash sting paired with the English graphic glide-in. */
  playUltCutInSting() {
    if (this._playAbilitySample('ultFlash', { gain: 0.56 })) {
      this._tone(110, 44, 0.22, 'sine', 0.15);
      return;
    }
    this._noise(0.045, 'highpass', 3600, 0.9, 0.16);
    this._tone(740, 2220, 0.14, 'triangle', 0.075);
    this._tone(130, 48, 0.22, 'sine', 0.22);
    this._shimmer(1975, 0.34, 0.035, 0.02, 3);
  }

  /**
   * Play a Japanese Ultimate voice-over clip through the vocal presence/reverb bus.
   * Zero-latency when preloaded; gracefully fetches & decodes async otherwise.
   */
  playUltVoice(file, { isLocalPlayer = true } = {}) {
    if (!file || this.muted || this.masterVolume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.playUltCutInSting();
    const token = ++this._voicePlayToken;
    const gainScale = isLocalPlayer ? 1.06 : 0.92;

    const startDecoded = (audioBuf) => {
      if (!audioBuf || this.muted || this.masterVolume <= 0.001) return;
      if (token !== this._voicePlayToken) return;
      if (this._activeVoiceSource) {
        const oldSrc = this._activeVoiceSource;
        const oldGain = this._activeVoiceGain;
        this._activeVoiceSource = null;
        this._activeVoiceGain = null;
        try {
          if (oldGain) {
            const t = ctx.currentTime;
            oldGain.gain.cancelScheduledValues(t);
            oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), t);
            oldGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
            oldSrc.stop(t + 0.11);
          } else {
            oldSrc.stop();
          }
        } catch {
          // ignore
        }
      }
      const bus = this._ensureVoiceBus(ctx);
      const src = ctx.createBufferSource();
      src.buffer = audioBuf;

      const startTime = ctx.currentTime + 0.02;
      const dur = audioBuf.duration;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.linearRampToValueAtTime(gainScale, startTime + 0.008);
      g.gain.setValueAtTime(gainScale, startTime + Math.max(0.02, dur - 0.085));
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + Math.max(0.03, dur - 0.01));

      src.connect(g);
      g.connect(bus);
      src.onended = () => {
        if (this._activeVoiceSource === src) {
          this._activeVoiceSource = null;
          this._activeVoiceGain = null;
        }
      };
      this._activeVoiceSource = src;
      this._activeVoiceGain = g;
      src.start(startTime);

      // Gentle temporary mix duck on ability & weapon SFX buses so the Japanese shout sits cleanly in front
      if (!this.muted) {
        const duckEnd = startTime + Math.min(dur, 1.8);
        if (this._sfxGain) {
          const baseSfx = Math.max(0.0001, this.masterVolume * 0.94);
          const duckSfx = Math.max(0.0001, baseSfx * 0.72);
          try {
            this._sfxGain.gain.cancelScheduledValues(startTime);
            this._sfxGain.gain.setTargetAtTime(duckSfx, startTime, 0.04);
            this._sfxGain.gain.setTargetAtTime(baseSfx, duckEnd, 0.18);
          } catch {
            // ignore
          }
        }
        if (this._weaponGain) {
          const baseWep = Math.max(0.0001, this.masterVolume * 0.96);
          const duckWep = Math.max(0.0001, baseWep * 0.78);
          try {
            this._weaponGain.gain.cancelScheduledValues(startTime);
            this._weaponGain.gain.setTargetAtTime(duckWep, startTime, 0.04);
            this._weaponGain.gain.setTargetAtTime(baseWep, duckEnd, 0.18);
          } catch {
            // ignore
          }
        }
      }
    };

    const cached = this._voiceAudioBuffers.get(file);
    if (cached) {
      startDecoded(cached);
    } else {
      this._decodeVoiceBuffer(ctx, file).then(startDecoded);
    }
  }

  _tone(freqStart, freqEnd, duration, type = 'sine', gainPeak = 0.18, delay = 0) {
    if (this.masterVolume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const scaledPeak = Math.max(0.0002, gainPeak * this.masterVolume);
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(scaledPeak, now + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _noise(duration, filterType = 'bandpass', freq = 1000, q = 1.0, gainPeak = 0.2, delay = 0) {
    if (this.masterVolume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;
    const scaledPeak = Math.max(0.0002, gainPeak * this.masterVolume);
    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(q, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(scaledPeak, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  /**
   * Filtered noise whose filter frequency sweeps f0 → f1 (exponential), with a shaped envelope
   * (attack seconds, then exponential release). Great for whooshes, wind tunnels, suction warps.
   */
  _noiseSweep(duration, filterType = 'bandpass', f0 = 600, f1 = 3000, q = 1.0, gainPeak = 0.2, delay = 0, attack = 0.02) {
    if (this.masterVolume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;
    const scaledPeak = Math.max(0.0002, gainPeak * this.masterVolume);
    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = duration > 0.9;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(20, f0), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + duration);
    filter.Q.setValueAtTime(q, now);
    const gain = ctx.createGain();
    const a = Math.min(Math.max(0.003, attack), duration * 0.8);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(scaledPeak, now + a);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  /** Bright metallic / crystalline shimmer: a cluster of slightly detuned high partials. */
  _shimmer(baseFreq, duration, gainPeak = 0.05, delay = 0, partials = 4) {
    for (let i = 0; i < partials; i++) {
      const f = baseFreq * (1 + i * 0.5 + (Math.random() - 0.5) * 0.02);
      this._tone(f, f * (0.995 + Math.random() * 0.01), duration * (1 - i * 0.12), 'sine', gainPeak / (1 + i * 0.6), delay + i * 0.012);
    }
  }

  // --- Living-room launch pad: rising electric-blue whoosh ---
  playLaunchPad() {
    this._tone(140, 620, 0.32, 'sawtooth', 0.09);
    this._tone(320, 1500, 0.26, 'sine', 0.13, 0.02);
    this._tone(900, 2400, 0.14, 'triangle', 0.06, 0.05);
    this._noise(0.42, 'bandpass', 1800, 0.9, 0.16, 0.01);
    this._noise(0.12, 'lowpass', 320, 0.7, 0.18);
  }

  // --- Chess SFX ---
  /** Cartoon "mumble" chatter when a speech bubble pops up */
  playTaunt() {
    const base = 300 + Math.random() * 140;
    const blips = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < blips; i++) {
      const f = base * (0.85 + Math.random() * 0.5);
      this._tone(f, f * (0.9 + Math.random() * 0.3), 0.055, 'square', 0.035, i * 0.072);
    }
  }

  playSelect() {
    this._tone(520, 660, 0.06, 'triangle', 0.08);
  }

  playMove() {
    this._tone(180, 95, 0.09, 'triangle', 0.18);
    this._noise(0.05, 'lowpass', 600, 0.8, 0.12);
  }

  playCheck() {
    this._tone(440, 440, 0.14, 'sawtooth', 0.12, 0);
    this._tone(587, 587, 0.22, 'sawtooth', 0.14, 0.12);
  }

  playDuelStart() {
    this._tone(150, 75, 0.35, 'sawtooth', 0.2, 0);
    this._tone(300, 600, 0.25, 'triangle', 0.16, 0.1);
  }

  playCountdown(isGo = false) {
    if (isGo) {
      this._tone(880, 1180, 0.28, 'sawtooth', 0.18);
      this._tone(440, 880, 0.28, 'triangle', 0.14);
    } else {
      this._tone(520, 480, 0.12, 'triangle', 0.14);
    }
  }

  playVictory() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => {
      this._tone(n, n, 0.26, 'triangle', 0.15, i * 0.11);
    });
  }

  playDefeat() {
    const notes = [392, 349.23, 311.13, 233.08];
    notes.forEach((n, i) => {
      this._tone(n, n * 0.96, 0.28, 'sawtooth', 0.11, i * 0.13);
    });
  }

  // --- HD Stereo Real Weapon & Laser Blaster SFX (sampled with procedural fallback) ---
  /** Pawn Tactical Pistol: 96kHz dual-mic Walther PPQ 9mm stereo gunshot with full natural tail. */
  playPistol() {
    if (this._playWeaponSample('pistol', { gain: 0.84, rateJitter: 0.035 })) return;
    this._noise(0.09, 'bandpass', 1800, 1.2, 0.22);
    this._tone(420, 110, 0.08, 'square', 0.14);
  }

  /** Knight Combat Shotgun: 96kHz dual-mic Benelli Nova 12-gauge blast + 192kHz steel pump rack. */
  playShotgun() {
    if (this._playWeaponSample('shotgun', { gain: 0.94, rateJitter: 0.025 })) return;
    this._noise(0.22, 'lowpass', 1400, 0.7, 0.34);
    this._tone(160, 45, 0.18, 'sawtooth', 0.24);
  }

  /** Bishop Sniper Rifle: 96kHz dual-mic Tikka T3 .30-06 supersonic crack, bolt cycle & canyon echo. */
  playSniper() {
    if (this._playWeaponSample('sniper', { gain: 0.96, rateJitter: 0.02 })) return;
    this._noise(0.18, 'highpass', 1200, 1.0, 0.28);
    this._tone(1100, 180, 0.22, 'sawtooth', 0.2);
    this._tone(240, 60, 0.25, 'triangle', 0.2);
  }

  /** Rook Rocket Launcher: stereo heavy rocket ignition blast + smooth propellant whoosh decay. */
  playRocket() {
    if (this._playWeaponSample('rocket', { gain: 0.92, rateJitter: 0.03 })) return;
    this._noise(0.32, 'bandpass', 750, 0.9, 0.24);
    this._tone(220, 90, 0.28, 'sawtooth', 0.16);
  }

  /** Weapon & grenade explosion: full-tail stereo battlefield detonation. */
  playExplosion() {
    if (this._playWeaponSample('explosion', { gain: 0.95, rateJitter: 0.04 })) return;
    this._noise(0.05, 'highpass', 2400, 0.8, 0.22);
    this._noise(0.45, 'lowpass', 520, 0.8, 0.42);
    this._tone(110, 28, 0.42, 'sine', 0.34);
    this._tone(55, 24, 0.55, 'sine', 0.3, 0.01);
    for (let i = 0; i < 6; i++) {
      this._noise(0.02, 'bandpass', 1800 + Math.random() * 2600, 3.0, 0.06, 0.12 + i * 0.07 + Math.random() * 0.05);
    }
  }

  /** Queen Rotary Minigun: 96kHz dual-mic 7.62mm stereo punch with smooth ring-out on release. */
  playMinigun() {
    if (this._playWeaponSample('minigun', { gain: 0.62, rateJitter: 0.055, trackAs: 'minigun' })) return;
    this._noise(0.045, 'bandpass', 2200, 1.4, 0.15);
    this._tone(300, 120, 0.045, 'square', 0.1);
  }

  /** King Golden Plasma Cannon charge: smooth rising stereo sci-fi laser capacitor swell. */
  playPlasmaCharge() {
    if (this._playWeaponSample('laserCharge', { gain: 0.72, rateJitter: 0.015, trackAs: 'plasmaCharge' })) return;
    this._tone(220, 740, 0.42, 'sine', 0.12);
  }

  /** King Golden Plasma Cannon fire: full-tail stereo heavy sci-fi laser blaster cannon discharge. */
  playPlasmaFire() {
    this.stopPlasmaCharge();
    if (this._playWeaponSample('laserFire', { gain: 0.96, rateJitter: 0.03 })) return;
    this._tone(960, 160, 0.34, 'sawtooth', 0.24);
    this._tone(480, 90, 0.32, 'sine', 0.22);
    this._noise(0.18, 'bandpass', 2600, 1.8, 0.18);
  }

  /** Real 192kHz/48kHz stereo per-weapon reload sound (Walther PPQ, Benelli Nova, AR-15, Laser cell). */
  playReload(weaponType = 'p') {
    const key = PIECE_RELOAD_SFX_KEY[weaponType] || 'reloadPistol';
    if (this._playWeaponSample(key, { gain: 0.78, rateJitter: 0.015 })) return;
    this._tone(380, 520, 0.07, 'triangle', 0.09, 0);
    this._tone(620, 780, 0.08, 'triangle', 0.1, 0.09);
  }

  // --- Combat & Ability SFX ---
  playHit() {
    this._noise(0.06, 'bandpass', 2800, 1.8, 0.16);
    this._tone(260, 120, 0.07, 'triangle', 0.15);
  }

  playHitMarker() {
    this._tone(1650, 1180, 0.045, 'triangle', 0.13);
    this._noise(0.03, 'highpass', 3200, 1.5, 0.08);
  }

  /** Energy-wall impact: glassy ping + dull stone knock + short electric fizz. */
  playShieldHit() {
    this._tone(780, 520, 0.12, 'sine', 0.14);
    this._tone(1180, 900, 0.08, 'triangle', 0.09);
    this._tone(150, 90, 0.07, 'sine', 0.12);
    this._noise(0.05, 'bandpass', 3400, 3.0, 0.08, 0.005);
  }

  /** Pawn Dash: anime shunpo high-speed flash-step + subtle sub-pop. */
  playDash() {
    if (this._playAbilitySample('dash', { gain: 0.88, rateJitter: 0.04 })) {
      this._tone(140, 62, 0.09, 'sine', 0.16);
      return;
    }
    // Sonic pop: punchy downward chirp + bright click
    this._tone(1400, 180, 0.07, 'sine', 0.2);
    this._noise(0.035, 'highpass', 3200, 0.9, 0.22);
    this._tone(120, 60, 0.09, 'sine', 0.2);
    // Directional wind-tunnel sweep (rises as you launch, falls as you brake)
    this._noiseSweep(0.3, 'bandpass', 700, 3400, 1.6, 0.2, 0.01, 0.05);
    this._noiseSweep(0.22, 'bandpass', 2600, 900, 2.2, 0.1, 0.2, 0.02);
    this._tone(260, 860, 0.16, 'sine', 0.08, 0.01);
    // Subtle metallic invulnerability shimmer tail
    this._shimmer(2350, 0.42, 0.035, 0.08, 4);
  }

  /** Knight crouch charge-up: low growl rising into a tight tension swell. */
  playLeapCharge() {
    this._tone(70, 190, 0.13, 'sawtooth', 0.1);
    this._tone(140, 420, 0.12, 'triangle', 0.08, 0.01);
    this._noiseSweep(0.13, 'bandpass', 300, 1600, 2.5, 0.1, 0, 0.09);
  }

  /** Knight takeoff whoosh: explosive anime sky-vault thruster. */
  playLeap() {
    if (this._playAbilitySample('leap', { gain: 0.88, rateJitter: 0.03 })) {
      this._tone(95, 42, 0.12, 'sine', 0.18);
      return;
    }
    this._tone(95, 45, 0.12, 'sine', 0.22);
    this._noise(0.08, 'lowpass', 500, 0.8, 0.18);
    this._noiseSweep(0.42, 'bandpass', 450, 2600, 1.1, 0.18, 0.02, 0.12);
    this._tone(160, 580, 0.3, 'triangle', 0.1, 0.03);
  }

  /** Knight landing slam: anime rock-shattering ground impact + chest sub-drop. */
  playLeapLand() {
    if (this._playAbilitySample('leapLand', { gain: 0.92, rateJitter: 0.04 })) {
      this._tone(88, 26, 0.42, 'sine', 0.32);
      return;
    }
    // Sub-bass slam
    this._tone(92, 26, 0.55, 'sine', 0.42);
    this._tone(180, 50, 0.22, 'triangle', 0.18);
    this._noise(0.28, 'lowpass', 420, 0.9, 0.34);
    // Stone crack
    this._noise(0.06, 'bandpass', 2400, 2.4, 0.26, 0.005);
    this._noise(0.18, 'highpass', 3600, 0.8, 0.1, 0.012);
    // Debris scatter
    let t = 0.1 + Math.random() * 0.04;
    for (let i = 0; i < 5; i++) {
      const e = 1 - i / 6;
      const f = 380 + Math.random() * 700;
      this._tone(f, f * 0.6, 0.05, 'triangle', 0.08 * e, t);
      this._noise(0.04, 'bandpass', 1200 + Math.random() * 1800, 2.8, 0.08 * e, t);
      t += 0.06 + Math.random() * 0.07;
    }
  }

  /** Bishop Blink: iconic modern anime space-fold dimensional warp + crystalline ring. */
  playBlink() {
    if (this._playAbilitySample('blink', { gain: 0.9, rateJitter: 0.04 })) {
      this._shimmer(2637, 0.3, 0.028, 0.12, 3);
      return;
    }
    // Suction warp (air pulled inward, pitch collapsing)
    this._noiseSweep(0.13, 'bandpass', 3800, 380, 1.8, 0.16, 0, 0.09);
    this._tone(960, 200, 0.12, 'sine', 0.14);
    // Electric arc snap
    this._noise(0.03, 'highpass', 4200, 0.7, 0.26, 0.1);
    this._tone(2600, 900, 0.05, 'square', 0.06, 0.1);
    this._tone(340, 1480, 0.14, 'sine', 0.12, 0.11);
    // Crystalline materialization chime
    this._tone(1318.5, 1318.5, 0.42, 'triangle', 0.07, 0.15);
    this._tone(1975.5, 1975.5, 0.36, 'sine', 0.06, 0.17);
    this._shimmer(2637, 0.4, 0.04, 0.16, 3);
  }

  /** Rook Fortify: modern anime crystal-hex energy barrier deployment + heavy lock thump. */
  playFortify() {
    if (this._playAbilitySample('fortify', { gain: 0.88, rateJitter: 0.03 })) {
      this._tone(68, 38, 0.22, 'sine', 0.2);
      return;
    }
    // Stone grind + slam
    this._tone(62, 40, 0.24, 'sine', 0.24);
    this._noiseSweep(0.26, 'lowpass', 260, 900, 1.2, 0.16, 0, 0.03);
    // Hex cells snapping into place bottom → top
    for (let i = 0; i < 6; i++) {
      this._noise(0.025, 'bandpass', 1800 + i * 380, 4.0, 0.07, 0.03 + i * 0.035);
      this._tone(520 + i * 90, 480 + i * 90, 0.03, 'square', 0.03, 0.03 + i * 0.035);
    }
    // Energy lock-in hum
    this._tone(140, 240, 0.22, 'square', 0.08, 0.2);
    this._tone(280, 460, 0.2, 'triangle', 0.1, 0.24);
    this._shimmer(880, 0.4, 0.03, 0.26, 3);
  }

  /** Unstable wall warning: crackling electric sputter before the wall gives out. */
  playWallWarning() {
    for (let i = 0; i < 5; i++) {
      this._noise(0.03, 'bandpass', 2600 + Math.random() * 1800, 5.0, 0.06, i * 0.11 + Math.random() * 0.04);
    }
    this._tone(240, 180, 0.5, 'sawtooth', 0.035);
  }

  /** Hex wall shatter: crisp anime crystal glass burst. */
  playWallShatter() {
    if (this._playAbilitySample('shatter', { gain: 0.86, rateJitter: 0.05 })) {
      this._tone(90, 40, 0.2, 'sine', 0.16);
      return;
    }
    this._noise(0.24, 'highpass', 1900, 1.0, 0.22);
    this._tone(680, 190, 0.2, 'sawtooth', 0.12);
    this._noise(0.32, 'lowpass', 600, 0.9, 0.16, 0.02);
    this._tone(90, 45, 0.2, 'sine', 0.18);
    for (let i = 0; i < 4; i++) {
      this._tone(2200 + Math.random() * 1600, 1800, 0.05, 'triangle', 0.04, 0.05 + i * 0.06 + Math.random() * 0.03);
    }
  }

  /** Queen barrage: metallic pin click + anime rapid tactical burst whip. */
  playGrenadeThrow() {
    if (this._playAbilitySample('barrage', { gain: 0.82, rateJitter: 0.04 })) {
      this._noise(0.02, 'highpass', 5200, 1.0, 0.12);
      this._tone(2500, 2100, 0.045, 'triangle', 0.05, 0.01);
      return;
    }
    this._noise(0.02, 'highpass', 5200, 1.0, 0.14);
    this._tone(2600, 2400, 0.05, 'triangle', 0.06, 0.01);
    this._tone(1700, 900, 0.08, 'square', 0.03, 0.03);
    for (let i = 0; i < 3; i++) {
      const d = 0.06 + i * 0.07;
      this._noiseSweep(0.16, 'bandpass', 500, 1900, 1.6, 0.12, d, 0.04);
      this._tone(440 - i * 30, 220, 0.12, 'triangle', 0.07, d);
    }
  }

  /** Grenade bounce: hollow metal clink. */
  playGrenadeBounce() {
    const f = 1500 + Math.random() * 500;
    this._tone(f, f * 0.92, 0.06, 'triangle', 0.06);
    this._tone(f * 1.51, f * 1.4, 0.04, 'sine', 0.035);
    this._noise(0.025, 'lowpass', 900, 1.0, 0.05);
  }

  /** King Royal Guard: majestic golden holy-barrier anime expansion + lock thump. */
  playRoyalGuard() {
    if (this._playAbilitySample('royalGuard', { gain: 0.86 })) {
      this._tone(110, 68, 0.18, 'sine', 0.16, 0.42);
      return;
    }
    // Brass chord (C-E-G-C feel) with a soft attack swell
    this._tone(262, 262, 0.42, 'sawtooth', 0.05, 0);
    this._tone(330, 330, 0.42, 'sawtooth', 0.045, 0.03);
    this._tone(392, 392, 0.42, 'sawtooth', 0.04, 0.06);
    this._tone(330, 660, 0.28, 'sine', 0.14, 0);
    this._tone(495, 990, 0.32, 'triangle', 0.11, 0.07);
    this._tone(660, 1320, 0.28, 'sine', 0.08, 0.14);
    // Chime sparkle
    this._shimmer(1568, 0.6, 0.04, 0.12, 4);
    // Lock-in (ROYAL_LOCK_DELAY ≈ 0.42s): thump + resonant hum
    this._tone(110, 70, 0.18, 'sine', 0.2, 0.42);
    this._tone(196, 196, 0.5, 'triangle', 0.06, 0.42);
    this._noise(0.05, 'bandpass', 2400, 2.0, 0.07, 0.42);
  }

  /** Royal dome shatter: golden crystal burst + heavy sub drop when broken by damage. */
  playRoyalShatter(dramatic = true) {
    if (this._playAbilitySample('shatter', { gain: dramatic ? 0.92 : 0.6, rate: dramatic ? 0.92 : 1.12 })) {
      if (dramatic) this._tone(86, 34, 0.34, 'sine', 0.22);
      return;
    }
    const g = dramatic ? 1 : 0.6;
    this._noise(0.3, 'highpass', 2600, 0.9, 0.22 * g);
    this._tone(1760, 880, 0.22, 'triangle', 0.08 * g);
    this._tone(1318, 660, 0.3, 'sine', 0.07 * g, 0.02);
    for (let i = 0; i < 6; i++) {
      this._tone(2400 + Math.random() * 2400, 2000, 0.05, 'sine', 0.035 * g, 0.04 + i * 0.05 + Math.random() * 0.03);
    }
    if (dramatic) {
      this._tone(90, 38, 0.35, 'sine', 0.26);
      this._noise(0.25, 'lowpass', 500, 0.9, 0.14, 0.01);
    }
  }

  // --- Wooden chess piece breakage ---
  /**
   * Dry hardwood snap/crack, a resonant woody knock, then 3–5 staggered hollow clatter clicks
   * of broken chunks bouncing across the wooden chessboard.
   */
  playWoodCrumble() {
    // Sharp splitting crack (bright bandpassed transient + brittle high splinter fizz)
    this._noise(0.07, 'bandpass', 2600, 2.2, 0.3);
    this._noise(0.16, 'highpass', 3800, 0.9, 0.1, 0.01);
    // Resonant hollow hardwood knock (body of the piece giving way)
    this._tone(310, 150, 0.12, 'triangle', 0.24);
    this._tone(185, 92, 0.16, 'sine', 0.2, 0.005);
    this._noise(0.14, 'lowpass', 700, 1.1, 0.16, 0.012);

    // Staggered clatter: hollow wooden clicks with decaying energy as chunks bounce & settle
    const clicks = 3 + Math.floor(Math.random() * 3);
    let t = 0.09 + Math.random() * 0.04;
    for (let i = 0; i < clicks; i++) {
      const energy = 1 - i / (clicks + 1);
      const pitch = 520 + Math.random() * 640;
      this._tone(pitch, pitch * 0.62, 0.045, 'triangle', 0.11 * energy, t);
      this._noise(0.035, 'bandpass', 1500 + Math.random() * 1700, 3.0, 0.1 * energy, t);
      t += 0.05 + Math.random() * 0.085 + i * 0.018;
    }
  }

  /** Subtle quick woody thud/chip click for glancing hits on a wooden piece. */
  playWoodChip() {
    const pitch = 640 + Math.random() * 360;
    this._noise(0.04, 'bandpass', 2200 + Math.random() * 900, 2.6, 0.12);
    this._tone(pitch, pitch * 0.55, 0.05, 'triangle', 0.09);
  }

  playKill() {
    this._noise(0.42, 'lowpass', 950, 0.8, 0.34);
    this._tone(320, 58, 0.45, 'sawtooth', 0.25);
    this._noise(0.25, 'highpass', 2200, 1.0, 0.2, 0.06);
  }

  // ===========================================================================
  // Multi-ability kits & Ultimates (layered: transient → body → tail)
  // ===========================================================================

  /** Ultimate ready: iconic anime "SHAKIN!" eye-gleam chime. */
  playUltReady() {
    if (this._playAbilitySample('ultReady', { gain: 0.78 })) return;
    this._tone(392, 392, 0.22, 'triangle', 0.08, 0);
    this._tone(523, 523, 0.22, 'triangle', 0.08, 0.08);
    this._tone(784, 784, 0.4, 'triangle', 0.1, 0.16);
    this._tone(1568, 1568, 0.5, 'sine', 0.04, 0.16);
    this._shimmer(2093, 0.6, 0.035, 0.18, 4);
  }

  /** Buff expiring: soft descending power-down click. */
  playPowerDown() {
    this._noise(0.02, 'highpass', 4200, 1.0, 0.06);
    this._tone(880, 220, 0.22, 'triangle', 0.06, 0.01);
    this._tone(440, 110, 0.26, 'sine', 0.05, 0.03);
  }

  /** Pawn Promotion Surge: blazing modern anime power-up overcharge + mag snap. */
  playPromotionSurge() {
    if (this._playAbilitySample('surge', { gain: 0.9 })) {
      this._noise(0.035, 'bandpass', 2100, 3.0, 0.11, 0.16);
      return;
    }
    this._noiseSweep(0.18, 'bandpass', 400, 3200, 1.4, 0.12, 0, 0.12);
    this._tone(110, 55, 0.3, 'sine', 0.28, 0.12);
    this._noise(0.1, 'lowpass', 600, 0.9, 0.18, 0.12);
    this._tone(523, 1046, 0.2, 'sawtooth', 0.05, 0.13);
    this._tone(659, 1318, 0.24, 'triangle', 0.09, 0.15);
    this._tone(784, 1568, 0.28, 'sine', 0.08, 0.17);
    this._shimmer(2093, 0.55, 0.045, 0.15, 4);
    // Mag slam
    this._noise(0.04, 'bandpass', 1900, 3.0, 0.14, 0.2);
    this._tone(300, 180, 0.06, 'square', 0.05, 0.2);
  }

  /** Knight Iron Joust brace & rush: armor clank + thunderous anime blitz step-in. */
  playJoustCharge() {
    if (this._playAbilitySample('joustRush', { gain: 0.9, delay: 0.06 })) {
      this._noise(0.045, 'bandpass', 2200, 3.0, 0.14);
      this._tone(520, 380, 0.06, 'square', 0.045);
      return;
    }
    this._noise(0.05, 'bandpass', 2200, 3.0, 0.16);
    this._tone(520, 380, 0.07, 'square', 0.05);
    this._tone(80, 160, 0.16, 'sawtooth', 0.12, 0.01);
    this._noiseSweep(0.16, 'bandpass', 400, 2200, 1.8, 0.14, 0.02, 0.12);
    // Rush whoosh as the lance drops
    this._noiseSweep(0.4, 'bandpass', 700, 3200, 1.2, 0.2, 0.14, 0.05);
    this._tone(180, 90, 0.3, 'triangle', 0.08, 0.14);
  }

  playJoustBrake() {
    this._noiseSweep(0.26, 'lowpass', 1800, 300, 1.0, 0.12, 0, 0.02);
  }

  /** Lance impact: anime super-arts finisher crunch + sub-bass slam. */
  playJoustHit() {
    if (this._playAbilitySample('joustHit', { gain: 0.96, rateJitter: 0.03 })) {
      this._tone(100, 30, 0.34, 'sine', 0.3);
      return;
    }
    this._tone(110, 34, 0.42, 'sine', 0.42);
    this._noise(0.12, 'bandpass', 1600, 1.4, 0.32);
    this._noise(0.28, 'lowpass', 520, 0.9, 0.24, 0.01);
    this._tone(1320, 900, 0.32, 'triangle', 0.07, 0.01);
    this._tone(1980, 1700, 0.38, 'sine', 0.045, 0.02);
    this._noise(0.05, 'highpass', 5200, 0.8, 0.16);
  }

  /** Stampede Cataclysm wind-up: war horn swell + galloping drum roll. */
  playUltKnight() {
    this._tone(146, 196, 0.5, 'sawtooth', 0.075);
    this._tone(220, 294, 0.5, 'sawtooth', 0.055, 0.04);
    this._tone(73, 98, 0.55, 'triangle', 0.14);
    for (let i = 0; i < 6; i++) {
      this._tone(90, 45, 0.08, 'sine', 0.14 + i * 0.025, i * 0.07);
      this._noise(0.05, 'lowpass', 380, 1.0, 0.09 + i * 0.018, i * 0.07);
    }
    this._noiseSweep(0.45, 'bandpass', 300, 2400, 1.3, 0.12, 0.05, 0.38);
  }

  /** Stampede crests released: earth-splitting anime shockwave boom. */
  playStampedeRelease() {
    if (this._playAbilitySample('stampede', { gain: 0.94 })) {
      this._tone(78, 26, 0.65, 'sine', 0.38);
      return;
    }
    this._tone(80, 28, 0.7, 'sine', 0.5);
    this._noise(0.4, 'lowpass', 480, 0.8, 0.36);
    this._noise(0.08, 'bandpass', 2200, 2.0, 0.24);
    for (let i = 0; i < 8; i++) {
      this._tone(120, 50, 0.07, 'sine', 0.2 * (1 - i / 10), 0.06 + i * 0.075);
      this._noise(0.05, 'lowpass', 600, 1.0, 0.14 * (1 - i / 10), 0.06 + i * 0.075);
    }
    this._noiseSweep(0.7, 'bandpass', 2600, 500, 1.0, 0.16, 0.02, 0.04);
  }

  /** Bishop Prism throw: glassy whirl + bright anime glint. */
  playPrismThrow() {
    this._playAbilitySample('blink', { gain: 0.42, rate: 1.55 });
    this._noiseSweep(0.22, 'bandpass', 1200, 4200, 2.2, 0.1, 0, 0.04);
    this._tone(880, 1760, 0.18, 'sine', 0.07);
    this._shimmer(2637, 0.32, 0.03, 0.02, 3);
  }

  /** Prism anchors: arcane anime magic-circle lock-in chime. */
  playPrismAnchor() {
    if (this._playAbilitySample('prismAnchor', { gain: 0.86 })) {
      this._tone(210, 105, 0.16, 'sine', 0.16);
      return;
    }
    this._tone(220, 110, 0.18, 'sine', 0.22);
    this._noise(0.05, 'bandpass', 2600, 3.0, 0.14);
    this._tone(330, 660, 0.4, 'triangle', 0.07, 0.03);
    this._tone(1318, 1318, 0.5, 'sine', 0.05, 0.05);
    this._shimmer(1975, 0.6, 0.04, 0.06, 4);
  }

  /** Prism snare zap: crisp modern anime lightning discharge crack. */
  playPrismZap() {
    if (this._playAbilitySample('prismZap', { gain: 0.84, rateJitter: 0.07 })) return;
    this._noise(0.05, 'highpass', 4200, 0.8, 0.28);
    this._tone(2600, 600, 0.12, 'square', 0.07);
    this._tone(1760, 1600, 0.3, 'sine', 0.06, 0.02);
    this._noise(0.14, 'bandpass', 3000, 4.0, 0.08, 0.04);
  }

  playPrismShatter(destroyed = false) {
    if (this._playAbilitySample('shatter', { gain: destroyed ? 0.82 : 0.52, rate: 1.24 })) return;
    const g = destroyed ? 1 : 0.6;
    this._noise(0.22, 'highpass', 3000, 0.9, 0.18 * g);
    for (let i = 0; i < 5; i++) {
      this._tone(2600 + Math.random() * 2000, 2200, 0.05, 'sine', 0.04 * g, i * 0.045 + Math.random() * 0.02);
    }
    this._tone(1318, 440, 0.3, 'triangle', 0.06 * g);
  }

  /** Astral Rail charge: rapid anime rail-capacitor surge (0.65s). */
  playUltBishopCharge() {
    if (this._playAbilitySample('railCharge', { gain: 0.82 })) {
      this._tone(340, 3200, 0.64, 'sine', 0.045);
      return;
    }
    this._tone(180, 1800, 0.66, 'sawtooth', 0.05);
    this._tone(360, 3600, 0.66, 'sine', 0.06);
    this._noiseSweep(0.66, 'bandpass', 500, 6000, 3.0, 0.12, 0, 0.55);
    for (let i = 0; i < 3; i++) this._tone(1318 * (1 + i * 0.25), 1318 * (1 + i * 0.25), 0.18, 'triangle', 0.05, 0.15 + i * 0.16);
  }

  /** Astral Rail fire: monumental anime orbital beam cannon + chest sub-drop. */
  playUltBishopFire() {
    if (this._playAbilitySample('railFire', { gain: 0.96 })) {
      this._tone(68, 22, 0.8, 'sine', 0.42);
      return;
    }
    this._noise(0.06, 'highpass', 3000, 0.6, 0.42);
    this._tone(2400, 160, 0.35, 'sawtooth', 0.14);
    this._tone(70, 24, 0.85, 'sine', 0.52);
    this._noise(0.6, 'lowpass', 700, 0.7, 0.34, 0.01);
    this._noiseSweep(1.1, 'bandpass', 5200, 600, 1.4, 0.14, 0.04, 0.03);
    this._tone(1318, 1318, 0.9, 'sine', 0.05, 0.05);
    this._shimmer(2637, 0.9, 0.05, 0.06, 5);
  }

  /** Rook Siege Mortar launch: heavy anime siege cannon blast + rising whistle. */
  playMortarLaunch() {
    if (this._playAbilitySample('mortarLaunch', { gain: 0.86, rateJitter: 0.03 })) {
      this._tone(600, 1350, 0.34, 'sine', 0.035, 0.08);
      return;
    }
    this._tone(120, 40, 0.3, 'sine', 0.4);
    this._noise(0.16, 'lowpass', 520, 0.9, 0.3);
    this._noise(0.05, 'bandpass', 1600, 2.0, 0.16);
    this._tone(600, 1400, 0.4, 'sine', 0.04, 0.08);
  }

  /** Mortar / artillery blast: anime shockwave detonation + sub boom. */
  playMortarBlast() {
    if (this._playAbilitySample('heavyBlast', { gain: 0.92, rateJitter: 0.05 })) {
      this._tone(80, 24, 0.55, 'sine', 0.36);
      return;
    }
    this._tone(84, 26, 0.7, 'sine', 0.5);
    this._noise(0.5, 'lowpass', 900, 0.8, 0.4);
    this._noise(0.1, 'bandpass', 2200, 1.6, 0.22);
    this._noise(0.6, 'highpass', 2600, 0.8, 0.07, 0.08);
    for (let i = 0; i < 4; i++) {
      this._noise(0.04, 'bandpass', 1300 + Math.random() * 1600, 3.0, 0.07, 0.12 + i * 0.08 + Math.random() * 0.04);
    }
  }

  /** Bastion artillery shell incoming: falling whistle. */
  playShellIncoming() {
    this._tone(2200, 700, 0.48, 'sine', 0.05);
    this._noiseSweep(0.48, 'bandpass', 3200, 900, 4.0, 0.05, 0, 0.3);
  }

  playOrbitalImpact() {
    if (this._playAbilitySample('heavyBlast', { gain: 0.86, rate: 0.93, rateJitter: 0.07 })) {
      this._tone(90, 28, 0.4, 'sine', 0.28);
      return;
    }
    this._tone(96, 30, 0.5, 'sine', 0.38);
    this._noise(0.34, 'lowpass', 820, 0.8, 0.3);
    this._noise(0.07, 'bandpass', 2400, 1.8, 0.18);
  }

  /** Rook Bastion Overdrive: mecha-fortress armor lock-on + radio confirmation beeps. */
  playUltRook() {
    if (this._playAbilitySample('bastion', { gain: 0.82 })) {
      this._tone(1200, 1200, 0.05, 'square', 0.035, 0.28);
      this._tone(1600, 1600, 0.07, 'square', 0.04, 0.38);
      return;
    }
    for (let i = 0; i < 4; i++) {
      this._noise(0.03, 'bandpass', 1500 + i * 300, 4.0, 0.1, i * 0.05);
      this._tone(260 + i * 60, 220 + i * 60, 0.05, 'square', 0.05, i * 0.05);
    }
    this._tone(98, 98, 0.6, 'sawtooth', 0.08, 0.1);
    this._tone(147, 147, 0.6, 'sawtooth', 0.06, 0.12);
    this._tone(60, 40, 0.3, 'sine', 0.3, 0.05);
    this._tone(1200, 1200, 0.06, 'square', 0.04, 0.3);
    this._tone(1600, 1600, 0.08, 'square', 0.045, 0.42);
  }

  /** Queen Omni-Step: razor-sharp modern anime katana/wind flash-vault. */
  playOmniStep() {
    if (this._playAbilitySample('omnistep', { gain: 0.9, rateJitter: 0.05 })) {
      this._shimmer(1860, 0.24, 0.025, 0.04, 3);
      return;
    }
    this._noise(0.03, 'highpass', 4800, 0.8, 0.22);
    this._tone(1600, 300, 0.08, 'sine', 0.14);
    this._noiseSweep(0.3, 'bandpass', 900, 3600, 1.4, 0.18, 0.01, 0.04);
    this._tone(523, 1046, 0.16, 'triangle', 0.07, 0.03);
    this._shimmer(1760, 0.3, 0.03, 0.06, 3);
  }

  /** Queen Monarch Overdrive: blazing anime aura awakening roar. */
  playUltQueen() {
    if (this._playAbilitySample('overdrive', { gain: 0.82 })) {
      this._tone(88, 38, 0.28, 'sine', 0.24, 0.28);
      return;
    }
    this._tone(65, 130, 0.5, 'sawtooth', 0.12);
    this._tone(130, 520, 0.42, 'sawtooth', 0.07, 0.04);
    this._noiseSweep(0.45, 'bandpass', 300, 4200, 1.6, 0.2, 0, 0.3);
    this._tone(523, 523, 0.45, 'triangle', 0.08, 0.3);
    this._tone(659, 659, 0.45, 'triangle', 0.07, 0.33);
    this._tone(784, 784, 0.5, 'triangle', 0.07, 0.36);
    this._shimmer(2093, 0.7, 0.05, 0.32, 5);
    this._tone(90, 40, 0.3, 'sine', 0.3, 0.34);
  }

  playMicroBlast() {
    this._tone(220, 70, 0.14, 'sine', 0.16);
    this._noise(0.08, 'bandpass', 1800, 1.4, 0.12);
  }

  /** Overdrive ends: steam vent hiss + cooling ticks. */
  playOverdriveVent() {
    this._noiseSweep(0.8, 'highpass', 5200, 1800, 0.7, 0.12, 0, 0.03);
    for (let i = 0; i < 4; i++) this._tone(1800 - i * 200, 1700 - i * 200, 0.03, 'triangle', 0.03, 0.15 + i * 0.12);
    this._tone(330, 110, 0.4, 'triangle', 0.05, 0.02);
  }

  /** King Royal Decree gathering: inhaled brass swell. */
  playDecreeCharge() {
    this._noiseSweep(0.17, 'bandpass', 3200, 500, 1.8, 0.12, 0, 0.14);
    this._tone(196, 392, 0.17, 'sawtooth', 0.05);
  }

  /** Royal Decree wave: Conqueror's Haki radial anime shockwave + sub-drop. */
  playRoyalDecree() {
    if (this._playAbilitySample('royalDecree', { gain: 0.94 })) {
      this._tone(92, 28, 0.55, 'sine', 0.36);
      this._shimmer(1568, 0.55, 0.03, 0.06, 4);
      return;
    }
    this._tone(98, 32, 0.6, 'sine', 0.44);
    this._noise(0.28, 'lowpass', 600, 0.8, 0.28);
    this._tone(262, 262, 0.4, 'sawtooth', 0.07);
    this._tone(392, 392, 0.4, 'sawtooth', 0.06, 0.01);
    this._tone(523, 523, 0.45, 'sawtooth', 0.05, 0.02);
    this._tone(196, 190, 1.0, 'sine', 0.09, 0.02);
    this._tone(589, 580, 0.9, 'sine', 0.035, 0.02);
    this._noiseSweep(0.55, 'bandpass', 800, 3600, 1.0, 0.16, 0.02, 0.04);
    this._shimmer(1568, 0.7, 0.04, 0.05, 4);
  }

  /** Projectiles vaporized by Decree: crisp golden fizz. */
  playVaporize() {
    this._noise(0.12, 'highpass', 5200, 0.8, 0.14);
    this._tone(2600, 3800, 0.12, 'sine', 0.05);
    this._shimmer(3136, 0.25, 0.03, 0.02, 3);
  }

  /** Checkmate Supernova charge: deep anime gravitational singularity inhale. */
  playUltKingCharge() {
    if (this._playAbilitySample('novaCharge', { gain: 0.84 })) {
      this._shimmer(1046, 0.52, 0.035, 0.16, 4);
      return;
    }
    this._noiseSweep(0.56, 'bandpass', 4200, 300, 1.6, 0.18, 0, 0.45);
    this._tone(55, 110, 0.56, 'sawtooth', 0.1);
    this._tone(220, 880, 0.56, 'sine', 0.08);
    this._tone(330, 1320, 0.56, 'triangle', 0.05, 0.02);
    this._shimmer(1046, 0.56, 0.04, 0.2, 4);
  }

  playNovaLaunch() {
    this._tone(160, 60, 0.4, 'sine', 0.3);
    this._noise(0.12, 'lowpass', 700, 0.9, 0.22);
    this._noiseSweep(0.6, 'bandpass', 2400, 500, 1.4, 0.12, 0.02, 0.05);
    this._tone(440, 220, 0.5, 'sawtooth', 0.04, 0.02);
  }

  playNovaZap() {
    this._playAbilitySample('prismZap', { gain: 0.52, rate: 0.86, rateJitter: 0.06 });
    this._noise(0.04, 'highpass', 3800, 0.8, 0.14);
    this._tone(1900, 500, 0.1, 'square', 0.04);
  }

  /** Supernova detonation: cataclysmic anime supernova explosion + sub boom. */
  playUltKingBlast() {
    if (this._playAbilitySample('novaBlast', { gain: 0.98 })) {
      this._tone(62, 18, 1.15, 'sine', 0.48);
      this._shimmer(2093, 0.9, 0.04, 0.08, 5);
      return;
    }
    this._noise(0.08, 'highpass', 2600, 0.6, 0.4);
    this._tone(64, 20, 1.2, 'sine', 0.6);
    this._tone(128, 32, 0.8, 'triangle', 0.24, 0.01);
    this._noise(0.9, 'lowpass', 800, 0.7, 0.42, 0.01);
    this._noiseSweep(1.4, 'bandpass', 3000, 300, 0.9, 0.16, 0.05, 0.05);
    this._tone(523, 523, 1.0, 'sine', 0.05, 0.08);
    this._tone(784, 784, 1.0, 'sine', 0.04, 0.1);
    this._shimmer(2093, 1.0, 0.05, 0.1, 5);
  }
}

export const sfx = new SoundEngine();
