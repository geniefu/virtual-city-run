const DEFAULT_ZONES = [
  { maxSpm: 0, rate: 1.0, shouldPlay: false, label: '暫停中' },
  { maxSpm: 80, rate: 0.5, shouldPlay: true, label: '慢走' },
  { maxSpm: 105, rate: 0.75, shouldPlay: true, label: '快走' },
  { maxSpm: 135, rate: 1.0, shouldPlay: true, label: '輕鬆慢跑' },
  { maxSpm: 158, rate: 1.25, shouldPlay: true, label: '標準慢跑' },
  { maxSpm: 178, rate: 1.5, shouldPlay: true, label: '加速跑' },
  { maxSpm: 195, rate: 1.75, shouldPlay: true, label: '快速衝刺' },
  { maxSpm: Infinity, rate: 2.0, shouldPlay: true, label: '極速衝刺' },
];

/**
 * Maps live cadence (SPM) to YouTube playback state & rate with hysteresis to avoid rate flickering.
 */
export class SpeedMapper {
  constructor(options = {}) {
    this.hysteresisSpm = options.hysteresisSpm ?? 6;
    this.zones = options.zones ?? DEFAULT_ZONES;
    this.fixedRate = options.fixedRate ?? null;
    this.currentZoneIndex = 0;
  }

  reset() {
    this.currentZoneIndex = 0;
  }

  /**
   * Resolve playback decision for a given SPM and YouTube's available playback rates.
   */
  map(spm, availableRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    const cleanSpm = Math.max(0, Number(spm) || 0);

    if (cleanSpm === 0) {
      this.currentZoneIndex = 0;
      return {
        shouldPlay: false,
        rate: 1.0,
        label: this.zones[0].label,
        zoneIndex: 0,
      };
    }

    let targetIndex = this.zones.findIndex((z) => cleanSpm <= z.maxSpm);
    if (targetIndex <= 0) targetIndex = 1;

    // Apply hysteresis only when moving between active playing zones
    if (this.currentZoneIndex > 0 && targetIndex !== this.currentZoneIndex) {
      if (targetIndex < this.currentZoneIndex) {
        // Dropping down a zone requires falling below lower boundary - hysteresis
        const lowerZoneMax = this.zones[this.currentZoneIndex - 1].maxSpm;
        if (cleanSpm > lowerZoneMax - this.hysteresisSpm) {
          targetIndex = this.currentZoneIndex;
        }
      } else {
        // Moving up a zone requires exceeding upper boundary + hysteresis
        const currentZoneMax = this.zones[this.currentZoneIndex].maxSpm;
        if (cleanSpm < currentZoneMax + this.hysteresisSpm) {
          targetIndex = this.currentZoneIndex;
        }
      }
    }

    this.currentZoneIndex = targetIndex;
    const zone = this.zones[targetIndex];
    const targetRate = this.fixedRate ?? zone.rate;
    const snappedRate = this._snapRate(targetRate, availableRates);

    return {
      shouldPlay: zone.shouldPlay,
      rate: snappedRate,
      label: zone.label,
      zoneIndex: targetIndex,
    };
  }

  _snapRate(targetRate, availableRates) {
    if (!Array.isArray(availableRates) || availableRates.length === 0) {
      return targetRate;
    }
    let best = availableRates[0];
    let minDiff = Math.abs(best - targetRate);
    for (const r of availableRates) {
      const diff = Math.abs(r - targetRate);
      if (diff < minDiff) {
        minDiff = diff;
        best = r;
      }
    }
    return best;
  }
}
