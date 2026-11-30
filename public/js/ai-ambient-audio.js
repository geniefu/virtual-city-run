/**
 * Fixed-tempo Japanese pentatonic ambient soundtrack + gentle breeze for AI scenes.
 * Playback tempo is strictly fixed (independent of the runner's cadence/speed).
 */
export class AiAmbientAudio {
  constructor() {
    this.audioCtx = null;
    this.masterGain = null;
    this.breezeNode = null;
    this.breezeGain = null;
    this.melodyTimer = null;
    this.stepIndex = 0;
    this.isPlaying = false;
    this.isMuted = false;
    this.style = 'kyoto'; // 'kyoto' | 'autumn' | 'taroko'
  }

  setStyle(style) {
    const nextStyle = style === 'autumn' || style === 'taroko' ? style : 'kyoto';
    if (this.style === nextStyle) return;
    this.style = nextStyle;
    this.stepIndex = 0;
    if (this.isPlaying) {
      this.stop();
      this.start();
    }
  }

  unlock() {
    this._ensureContext();
  }

  _ensureContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.audioCtx) {
      this.audioCtx = new AudioCtx();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : 0.85;
      this.masterGain.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  _startBreeze(ctx) {
    if (this.breezeNode) return;
    // Soft filtered pink-ish noise simulating spring breeze through sakura trees
    const durationSec = 4;
    const length = ctx.sampleRate * durationSec;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2) * 0.12;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    let lfo = null;

    if (this.style === 'taroko') {
      // Flowing mountain river stream murmur with gentle wave swell
      filter.type = 'lowpass';
      filter.frequency.value = 720;
      filter.Q.value = 0.7;
      gain.gain.value = 0.09;

      lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.value = 0.22;
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();
    } else if (this.style === 'autumn') {
      // Crisp autumn breeze rustling maple leaves
      filter.type = 'bandpass';
      filter.frequency.value = 620;
      filter.Q.value = 0.85;
      gain.gain.value = 0.075;
    } else {
      // Soft Kyoto spring sakura breeze
      filter.type = 'lowpass';
      filter.frequency.value = 380;
      filter.Q.value = 0.6;
      gain.gain.value = 0.065;
    }

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start();

    this.breezeNode = src;
    this.breezeLfo = lfo;
    this.breezeGain = gain;
  }

  _stopBreeze() {
    if (this.breezeLfo) {
      try {
        this.breezeLfo.stop();
        this.breezeLfo.disconnect();
      } catch {
        // Ignore
      }
      this.breezeLfo = null;
    }
    if (this.breezeNode) {
      try {
        this.breezeNode.stop();
        this.breezeNode.disconnect();
      } catch {
        // Ignore
      }
      this.breezeNode = null;
      this.breezeGain = null;
    }
  }

  _playKotoPluck(freq, volume = 0.24, durationSec = 1.8) {
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running' || !this.masterGain) return;
    const now = ctx.currentTime + 0.02;

    // Warm plucked koto/harp voice (fundamental + gentle 2nd harmonic)
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq * 2, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.frequency.exponentialRampToValueAtTime(620, now + durationSec);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + durationSec);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.28;

    osc1.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + durationSec + 0.05);
    osc2.stop(now + durationSec + 0.05);
  }

  _playWindChime(freq) {
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running' || !this.masterGain) return;
    const now = ctx.currentTime + 0.02;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0006, now + 1.4);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.45);
  }

  start() {
    if (this.isPlaying) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    this.isPlaying = true;
    this._startBreeze(ctx);

    // Strictly fixed interval: NEVER changes with runner speed!
    const kyotoPhrase = [523.25, 587.33, 659.25, null, 783.99, 659.25, 587.33, null, 440.0, 523.25, 659.25, 783.99, 880.0, null, 783.99, 659.25];
    const kyotoBass = [261.63, null, null, null, 196.0, null, null, null, 220.0, null, null, null, 196.0, null, null, null];

    // Warm Canadian autumn acoustic guitar/folk arpeggio (D major / Bm / G / A)
    const autumnPhrase = [587.33, 440.0, 369.99, 440.0, 587.33, 493.88, 369.99, 493.88, 587.33, 493.88, 392.0, 493.88, 659.25, 554.37, 440.0, 554.37];
    const autumnBass = [146.83, null, null, null, 123.47, null, null, null, 196.0, null, null, null, 220.0, null, null, null];

    // Bright Taiwanese mountain folk pentatonic melody (G major pentatonic: G-A-B-D-E)
    const tarokoPhrase = [392.0, 440.0, 493.88, 587.33, 659.25, 587.33, 493.88, null, 587.33, 659.25, 783.99, 659.25, 587.33, 493.88, 440.0, null];
    const tarokoBass = [196.0, null, null, null, 164.81, null, null, null, 146.83, null, null, null, 196.0, null, null, null];

    const playStep = () => {
      if (!this.isPlaying) return;
      const phrase =
        this.style === 'autumn' ? autumnPhrase : this.style === 'taroko' ? tarokoPhrase : kyotoPhrase;
      const bass =
        this.style === 'autumn' ? autumnBass : this.style === 'taroko' ? tarokoBass : kyotoBass;
      const idx = this.stepIndex % phrase.length;
      const note = phrase[idx];
      const bassNote = bass[idx];

      if (note) {
        this._playKotoPluck(note, this.style === 'kyoto' ? 0.52 : 0.5, this.style === 'autumn' ? 1.65 : 1.9);
      }
      if (bassNote) {
        this._playKotoPluck(bassNote, 0.36, 2.6);
      }
      if (this.style === 'kyoto' && (idx === 4 || idx === 12)) {
        this._playWindChime(idx === 4 ? 1567.98 : 1760.0);
      }
      this.stepIndex += 1;
    };

    playStep();
    this.melodyTimer = setInterval(playStep, 625);
  }

  stop() {
    this.isPlaying = false;
    if (this.melodyTimer) {
      clearInterval(this.melodyTimer);
      this.melodyTimer = null;
    }
    this._stopBreeze();
  }

  setMuted(muted) {
    this.isMuted = Boolean(muted);
    if (this.masterGain && this.audioCtx) {
      const now = this.audioCtx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.isMuted ? 0 : 0.85, now, 0.04);
    }
  }
}
