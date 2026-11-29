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
 * Sample-accurate Web Audio API metronome using a lookahead scheduler
 * and a pre-rendered woodblock AudioBuffer, with iOS Safari playback-channel unlock.
 */
export class CadenceMetronome {
  constructor(options = {}) {
    this.targetSpm = options.targetSpm ?? 150;
    this.enabled = Boolean(options.enabled);
    this.graceStopMs = options.graceStopMs ?? 1200;

    this.audioCtx = null;
    this.beatBuffer = null;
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
    // 1. iOS Safari 16.4+: switch Web Audio to 'playback' so hardware mute switch won't silence it
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession) {
        navigator.audioSession.type = 'playback';
      }
    } catch {
      // Ignore if unsupported
    }

    // 2. Fallback for older iOS: kick HTMLAudioElement on user gesture to enter media playback session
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

    // 3. Create & resume Web AudioContext + pre-render crisp woodblock click buffer
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.audioCtx) {
      this.audioCtx = new AudioCtx();
      const sampleRate = this.audioCtx.sampleRate;
      const durationSec = 0.08;
      const length = Math.floor(sampleRate * durationSec);
      const buffer = this.audioCtx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      let phase = 0;
      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        const freq = 1040 * Math.pow(720 / 1040, Math.min(1, t / 0.06));
        phase += (2 * Math.PI * freq) / sampleRate;
        const attack = Math.min(1, t / 0.002);
        const decay = Math.exp(-t * 44);
        const tri = (2 / Math.PI) * Math.asin(Math.sin(phase));
        data[i] = tri * attack * decay * 0.85;
      }
      this.beatBuffer = buffer;
    }

    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  _scheduleAt(whenSec) {
    const ctx = this.audioCtx;
    if (!ctx || !this.beatBuffer || ctx.state !== 'running') return;
    const src = ctx.createBufferSource();
    src.buffer = this.beatBuffer;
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
