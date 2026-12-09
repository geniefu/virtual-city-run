export const PACER_PRESETS = [
  { label: '輕鬆暖身', spm: 120 },
  { label: '有氧慢跑', spm: 145 },
  { label: '標準配速', spm: 160 },
  { label: '黃金步頻', spm: 180 },
];

/**
 * Virtual Pacer engine: tracks virtual pacer distance at a target cadence (SPM)
 * and compares it against the runner's live distance & cadence.
 */
export class VirtualPacer {
  constructor(options = {}) {
    this.enabled = options.enabled ?? true;
    this.targetSpm = this._clampSpm(options.targetSpm ?? 150);
    this.strideLengthM = options.strideLengthM ?? 0.72;
    this.maxVisualGapM = options.maxVisualGapM ?? 50;
    this.onPaceToleranceM = options.onPaceToleranceM ?? 5;

    this.pacerDistanceM = 0;
    this.lastElapsedSec = 0;
  }

  _clampSpm(spm) {
    return Math.min(220, Math.max(80, Math.round(Number(spm) || 150)));
  }

  setTargetSpm(spm) {
    this.targetSpm = this._clampSpm(spm);
    return this.targetSpm;
  }

  adjustTargetSpm(delta) {
    return this.setTargetSpm(this.targetSpm + delta);
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  reset() {
    this.pacerDistanceM = 0;
    this.lastElapsedSec = 0;
  }

  /**
   * Update pacer position using live runner telemetry.
   * @param {{ spm: number, distanceM: number, elapsedSec: number }} telemetry
   */
  update({ spm = 0, distanceM = 0, elapsedSec = 0 }) {
    const cleanSpm = Math.max(0, Number(spm) || 0);
    const cleanDist = Math.max(0, Number(distanceM) || 0);
    const cleanElapsed = Math.max(0, Number(elapsedSec) || 0);

    // Handle session reset from phone or TV
    if (cleanElapsed < this.lastElapsedSec) {
      this.pacerDistanceM = 0;
      this.lastElapsedSec = 0;
    }

    const dtSec = cleanElapsed - this.lastElapsedSec;
    if (this.enabled && dtSec > 0) {
      const pacerSpeedMps = (this.targetSpm / 60) * this.strideLengthM;
      this.pacerDistanceM += pacerSpeedMps * dtSec;
    }
    this.lastElapsedSec = cleanElapsed;

    const gapM = cleanDist - this.pacerDistanceM;
    const spmDiff = cleanSpm - this.targetSpm;
    const clampedRatio = Math.max(-1, Math.min(1, gapM / this.maxVisualGapM));

    let status = 'on_pace';
    let gapText = '並駕齊驅';
    let coachTip = '配速完美！保持這個節奏';

    if (cleanElapsed === 0 && cleanSpm === 0) {
      status = 'idle';
      gapText = '準備出發';
      coachTip = `目標 ${this.targetSpm} SPM，開跑後領跑員將同步出發`;
    } else if (cleanSpm === 0) {
      status = 'behind';
      const rounded = Math.round(gapM);
      gapText = rounded > 0 ? `領先 ${rounded}m` : rounded < 0 ? `落後 ${Math.abs(rounded)}m` : '並駕齊驅';
      coachTip = '領跑員持續前進中，快跟上腳步！';
    } else if (gapM >= this.onPaceToleranceM) {
      status = 'ahead';
      gapText = `領先 ${Math.round(gapM)}m`;
      coachTip = spmDiff > 15 ? '速度很快！注意呼吸與體力分配' : '太棒了！你正穩定領先領跑員';
    } else if (gapM <= -this.onPaceToleranceM) {
      status = 'behind';
      gapText = `落後 ${Math.round(Math.abs(gapM))}m`;
      coachTip = spmDiff < -10 ? '稍微加快步頻，跟著節奏追上！' : '步頻很好，持續保持就能追回距離';
    } else {
      status = 'on_pace';
      const rounded = Math.round(gapM);
      gapText = rounded === 0 ? '並駕齊驅' : rounded > 0 ? `領先 ${rounded}m` : `落後 ${Math.abs(rounded)}m`;
      coachTip = '配速完美！就保持在領跑員身旁';
    }

    return {
      enabled: this.enabled,
      targetSpm: this.targetSpm,
      pacerDistanceM: this.pacerDistanceM,
      gapM,
      spmDiff,
      status,
      gapText,
      coachTip,
      // 0..100 percent position for "You" on a track where Pacer is centered at 50%
      userTrackPercent: 50 + clampedRatio * 42,
      pacerTrackPercent: 50,
    };
  }
}
