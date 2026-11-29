/**
 * Build a minimal silent 16-bit PCM WAV Blob URL to force iOS Safari
 * into the Media Playback audio session (so the side mute switch doesn't silence Web Audio).
 */
function createSilentWavUrl() {
  const sampleRate = 8000;
  const numSamples = 80; // 10ms of silence
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);
  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

/**
 * Synthesize realistic acoustic woodblock ("木魚") AudioBuffer.
 * Combines hollow body fundamental + woody inharmonic overtones + short mallet knock.
 */
function createWoodblockBuffer(ctx) {
  const sr = ctx.sampleRate;
  const durationSec = 0.11;
  const length = Math.floor(sr * durationSec);
  const buffer = ctx.createBuffer(1, length, sr);
  const data = buffer.getChannelData(0);

  // Deterministic pseudo-random noise for crisp mallet impact
  let seed = 1337;
  const nextNoise = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 1073741823.5) - 1;
  };

  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.0012);
    // Hollow woodblock resonant modes (fundamental + woody 1.58x & 2.62x overtones)
    const f1 = Math.sin(2 * Math.PI * 560 * t) * Math.exp(-t * 34);
    const f2 = Math.sin(2 * Math.PI * 885 * t) * Math.exp(-t * 52) * 0.62;
    const f3 = Math.sin(2 * Math.PI * 1470 * t) * Math.exp(-t * 95) * 0.28;
    // Short mallet knock burst (< 4ms)
    const knock = nextNoise() * Math.exp(-t * 520) * 0.42;
    const sample = (f1 * 0.72 + f2 + f3 + knock) * attack * 0.92;
    data[i] = Math.max(-0.98, Math.min(0.98, sample));
  }
  return buffer;
}

/**
 * Synthesize crisp mechanical metronome click ("機械節拍器") AudioBuffer.
 * Pass accent=true for tick (odd beat) and accent=false for tock (even beat).
 */
function createMechanicalClickBuffer(ctx, accent = true) {
  const sr = ctx.sampleRate;
  const durationSec = 0.045;
  const length = Math.floor(sr * durationSec);
  const buffer = ctx.createBuffer(1, length, sr);
  const data = buffer.getChannelData(0);

  let seed = accent ? 4242 : 9191;
  const nextNoise = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 1073741823.5) - 1;
  };

  const baseFreq = accent ? 1950 : 1480;
  const bodyFreq = accent ? 1120 : 860;

  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.0005);
    const click = Math.sin(2 * Math.PI * baseFreq * t) * Math.exp(-t * 145) * 0.7;
    const woodCase = Math.sin(2 * Math.PI * bodyFreq * t) * Math.exp(-t * 90) * 0.45;
    const snap = nextNoise() * Math.exp(-t * 680) * 0.65;
    const sample = (click + woodCase + snap) * attack * 0.95;
    data[i] = Math.max(-0.98, Math.min(0.98, sample));
  }
  return buffer;
}

/**
 * Sample-accurate Web Audio API metronome using a lookahead scheduler
 * with selectable acoustic Woodblock ("woodblock") and Mechanical ("mechanical") voices.
 */
export class CadenceMetronome {
  constructor(options = {}) {
    this.targetSpm = options.targetSpm ?? 150;
    this.enabled = Boolean(options.enabled);
    this.soundStyle = options.soundStyle ?? 'woodblock'; // 'woodblock' | 'mechanical'
    this.graceStopMs = options.graceStopMs ?? 1200;

    this.audioCtx = null;
    this.buffers = null;
    this.beatCounter = 0;
    this.iosUnlockAudio = null;
    this.schedulerTimer = null;
    this.stopTimeout = null;
    this.nextBeatTime = 0;
  }

  setTargetSpm(spm) {
    const clean = Math.min(220, Math.max(80, Math.round(Number(spm) || 150)));
    this.targetSpm = clean;
    return clean;
  }

  setSoundStyle(style) {
    if (style === 'woodblock' || style === 'mechanical') {
      this.soundStyle = style;
    }
    return this.soundStyle;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.stopImmediate();
    }
  }

  /**
   * Must be called synchronously inside a user tap/click handler on iOS Safari.
   */
  unlock() {
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession) {
        navigator.audioSession.type = 'playback';
      }
    } catch {
      // Ignore if unsupported
    }

    try {
      if (typeof Audio !== 'undefined' && !this.iosUnlockAudio) {
        const audio = new Audio(createSilentWavUrl());
        audio.setAttribute('playsinline', '');
        audio.volume = 0.01;
        this.iosUnlockAudio = audio;
      }
      if (this.iosUnlockAudio) {
        const p = this.iosUnlockAudio.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {
      // Ignore
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.audioCtx) {
      this.audioCtx = new AudioCtx();
      this.buffers = {
        woodblock: createWoodblockBuffer(this.audioCtx),
        mechTick: createMechanicalClickBuffer(this.audioCtx, true),
        mechTock: createMechanicalClickBuffer(this.audioCtx, false),
      };
    }

    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  _pickBuffer() {
    if (!this.buffers) return null;
    if (this.soundStyle === 'mechanical') {
      const isTick = this.beatCounter % 2 === 0;
      this.beatCounter += 1;
      return isTick ? this.buffers.mechTick : this.buffers.mechTock;
    }
    this.beatCounter += 1;
    return this.buffers.woodblock;
  }

  _scheduleAt(whenSec) {
    const ctx = this.audioCtx;
    const buffer = this._pickBuffer();
    if (!ctx || !buffer || ctx.state !== 'running') return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    };
    src.start(whenSec);
  }

  playPreview() {
    try {
      const ctx = this.unlock();
      if (!ctx) return;
      if (ctx.state === 'running') {
        this._scheduleAt(ctx.currentTime + 0.01);
      } else {
        ctx.resume().then(() => this._scheduleAt(ctx.currentTime + 0.01)).catch(() => {});
      }
    } catch {
      // Ignore autoplay errors
    }
  }

  stopImmediate() {
    if (this.stopTimeout) {
      clearTimeout(this.stopTimeout);
      this.stopTimeout = null;
    }
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.nextBeatTime = 0;
    this.beatCounter = 0;
  }

  _tick() {
    const ctx = this.audioCtx;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
      return;
    }
    if (ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const lookaheadSec = 0.16;
    const intervalSec = 60 / this.targetSpm;

    if (this.nextBeatTime === 0 || this.nextBeatTime < now - 0.1) {
      this.nextBeatTime = now + 0.03;
    }

    while (this.nextBeatTime < now + lookaheadSec) {
      this._scheduleAt(this.nextBeatTime);
      this.nextBeatTime += intervalSec;
    }
  }

  sync(isRunning, immediateStop = false) {
    if (!this.enabled) {
      this.stopImmediate();
      return;
    }

    if (!isRunning) {
      if (immediateStop) {
        this.stopImmediate();
      } else if (this.schedulerTimer && !this.stopTimeout) {
        this.stopTimeout = setTimeout(() => {
          this.stopTimeout = null;
          this.stopImmediate();
        }, this.graceStopMs);
      }
      return;
    }

    if (this.stopTimeout) {
      clearTimeout(this.stopTimeout);
      this.stopTimeout = null;
    }
    if (!this.schedulerTimer) {
      if (!this.audioCtx) {
        this.unlock();
      } else if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      this.nextBeatTime = 0;
      this._tick();
      this.schedulerTimer = setInterval(() => this._tick(), 25);
    }
  }
}
