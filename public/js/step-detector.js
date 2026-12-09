export const SENSITIVITY_PRESETS = {
  high: { threshold: 1.15, label: '高靈敏（輕走／手拿）' },
  medium: { threshold: 1.85, label: '標準（放口袋慢跑）' },
  low: { threshold: 2.75, label: '低靈敏（防誤觸）' },
};

/**
 * Orientation-independent step detector using 3-axis accelerometer magnitude.
 * Works with both `accelerationIncludingGravity` (~9.81 baseline) and linear `acceleration` (~0 baseline).
 */
export class StepDetector {
  constructor(options = {}) {
    this.alpha = options.alpha ?? 0.35;
    this.baselineAlpha = options.baselineAlpha ?? 0.04;
    this.minStepIntervalMs = options.minStepIntervalMs ?? 260; // max ~230 SPM
    this.cadenceWindowMs = options.cadenceWindowMs ?? 6000;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 2600;
    this.strideLengthM = options.strideLengthM ?? 0.72;

    this.sensitivity = options.sensitivity ?? 'medium';
    this.threshold =
      options.threshold ??
      (SENSITIVITY_PRESETS[this.sensitivity]?.threshold ?? SENSITIVITY_PRESETS.medium.threshold);

    this.reset();
  }

  setSensitivity(level) {
    if (SENSITIVITY_PRESETS[level]) {
      this.sensitivity = level;
      this.threshold = SENSITIVITY_PRESETS[level].threshold;
    }
  }

  setStrideLength(meters) {
    const val = Number(meters);
    if (Number.isFinite(val) && val >= 0.3 && val <= 1.8) {
      this.strideLengthM = val;
    }
  }

  reset() {
    this.initialized = false;
    this.filtered = 0;
    this.baseline = 0;
    this.prevDelta = 0;
    this.aboveThreshold = false;
    this.stepCountedInPeak = false;
    this.lastStepTime = 0;
    this.steps = 0;
    this.stepTimestamps = [];
    this.lastDelta = 0;
  }

  /**
   * Feed one accelerometer sample (m/s²). Returns true if a step was detected.
   */
  addSample(ax, ay, az, timestampMs = Date.now()) {
    const x = Number(ax) || 0;
    const y = Number(ay) || 0;
    const z = Number(az) || 0;
    const mag = Math.hypot(x, y, z);

    if (!this.initialized) {
      this.filtered = mag;
      this.baseline = mag;
      this.prevDelta = 0;
      this.lastDelta = 0;
      this.initialized = true;
      return false;
    }

    this.filtered = this.alpha * mag + (1 - this.alpha) * this.filtered;
    this.baseline = this.baselineAlpha * this.filtered + (1 - this.baselineAlpha) * this.baseline;
    const delta = this.filtered - this.baseline;
    this.lastDelta = delta;

    let stepDetected = false;

    if (delta >= this.threshold) {
      this.aboveThreshold = true;
      // Trigger once we pass the local peak (delta starts descending)
      if (!this.stepCountedInPeak && delta < this.prevDelta) {
        if (timestampMs - this.lastStepTime >= this.minStepIntervalMs) {
          this.registerStep(timestampMs);
          stepDetected = true;
        }
        this.stepCountedInPeak = true;
      }
    } else if (this.aboveThreshold && delta < this.threshold * 0.45) {
      // Fallback: if peak dropped sharply from above threshold to below exit in one sample
      if (!this.stepCountedInPeak && timestampMs - this.lastStepTime >= this.minStepIntervalMs) {
        this.registerStep(timestampMs);
        stepDetected = true;
      }
      this.aboveThreshold = false;
      this.stepCountedInPeak = false;
    }

    this.prevDelta = delta;
    return stepDetected;
  }

  /**
   * Manually register a step (for testing or external trigger).
   */
  registerStep(timestampMs = Date.now()) {
    this.steps += 1;
    this.lastStepTime = timestampMs;
    this.stepTimestamps.push(timestampMs);
    this._pruneWindow(timestampMs);
  }

  _pruneWindow(nowMs) {
    const cutoff = nowMs - this.cadenceWindowMs;
    while (this.stepTimestamps.length > 0 && this.stepTimestamps[0] < cutoff) {
      this.stepTimestamps.shift();
    }
  }

  /**
   * Compute smoothed cadence in Steps Per Minute (SPM).
   */
  getCadence(nowMs = Date.now()) {
    this._pruneWindow(nowMs);
    if (this.stepTimestamps.length === 0 || this.lastStepTime === 0) {
      return 0;
    }

    const sinceLast = nowMs - this.lastStepTime;
    if (sinceLast > this.stopTimeoutMs) {
      return 0;
    }

    if (this.stepTimestamps.length === 1) {
      // Starter cadence on first step so TV starts moving immediately
      return 85;
    }

    const first = this.stepTimestamps[0];
    const last = this.stepTimestamps[this.stepTimestamps.length - 1];
    const intervals = this.stepTimestamps.length - 1;
    const avgInterval = (last - first) / intervals;

    // Smooth decay if user is slowing down before full stopTimeoutMs
    const effectiveInterval = sinceLast > avgInterval * 1.35 ? (avgInterval + sinceLast) / 2 : avgInterval;
    if (effectiveInterval <= 0) return 0;

    return Math.min(240, Math.max(0, Math.round(60000 / effectiveInterval)));
  }

  getDistanceMeters() {
    return Number((this.steps * this.strideLengthM).toFixed(1));
  }
}

/**
 * Counts elapsed workout time strictly while the runner is moving.
 * Pauses automatically when stopped and resumes without jumping.
 */
export class ActiveTimer {
  constructor() {
    this.reset();
  }

  reset() {
    this.elapsedMs = 0;
    this.lastTickMs = null;
  }

  tick(isRunning, nowMs = Date.now()) {
    if (isRunning) {
      if (this.lastTickMs !== null && nowMs > this.lastTickMs) {
        this.elapsedMs += nowMs - this.lastTickMs;
      }
      this.lastTickMs = nowMs;
    } else {
      this.lastTickMs = null;
    }
    return this.elapsedMs / 1000;
  }

  getElapsedSec() {
    return this.elapsedMs / 1000;
  }
}
