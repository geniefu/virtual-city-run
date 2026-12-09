/**
 * Shared multi-runner room & leaderboard logic (up to 6 connected phones).
 * First connected phone automatically serves as the live Pacer.
 */

export const MAX_RUNNERS = 6;

export const RUNNER_COLORS = [
  '#f59e0b', // Slot 1 (Pacer): Amber Gold
  '#38bdf8', // Slot 2: Sky Blue
  '#22c55e', // Slot 3: Emerald Green
  '#fb7185', // Slot 4: Coral Rose
  '#a855f7', // Slot 5: Vivid Violet
  '#fb923c', // Slot 6: Energetic Orange
];

/**
 * Format signed distance gap relative to the live pacer:
 * - Positive (+Xm): ahead of pacer
 * - Negative (-Xm): behind pacer
 * - 0m: tied with pacer
 */
export function formatSignedPacerGap(runnerDistanceM, pacerDistanceM, isPacer = false) {
  if (isPacer) {
    return { gapM: 0, text: '領跑基準', state: 'pacer' };
  }
  const diff = Math.round((Number(runnerDistanceM) || 0) - (Number(pacerDistanceM) || 0));
  if (diff > 0) {
    return { gapM: diff, text: `+${diff}m`, state: 'ahead' };
  }
  if (diff < 0) {
    return { gapM: diff, text: `-${Math.abs(diff)}m`, state: 'behind' };
  }
  return { gapM: 0, text: '0m', state: 'even' };
}

/**
 * Sanitize runner display name with fallback.
 */
export function sanitizeRunnerName(name, slotNumber = 1) {
  const cleaned = String(name || '').trim().slice(0, 16);
  return cleaned || `跑者 ${slotNumber}`;
}

/**
 * Build ordered roster snapshot (max 6) with pacer assignment, colors, and signed gaps.
 */
export function buildRosterSnapshot(runners = []) {
  const sorted = [...runners]
    .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0))
    .slice(0, MAX_RUNNERS);

  const pacerDistanceM = sorted.length > 0 ? Number(sorted[0].distanceM) || 0 : 0;

  return sorted.map((r, idx) => {
    const isPacer = idx === 0;
    const distanceM = Math.max(0, Number(r.distanceM) || 0);
    const elapsedSec = Math.max(0, Number(r.elapsedSec) || 0);
    const steps = Math.max(0, Math.round(Number(r.steps) || 0));
    const spm = Math.max(0, Math.round(Number(r.spm) || 0));
    const gap = formatSignedPacerGap(distanceM, pacerDistanceM, isPacer);

    return {
      id: r.id,
      slotIndex: idx,
      name: sanitizeRunnerName(r.name, idx + 1),
      color: r.color || RUNNER_COLORS[idx % RUNNER_COLORS.length],
      isPacer,
      steps,
      spm,
      distanceM,
      elapsedSec,
      isMoving: Boolean(r.isMoving && spm > 0),
      gapM: gap.gapM,
      gapText: gap.text,
      gapState: gap.state,
    };
  });
}
