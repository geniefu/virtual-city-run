export const GOAL_OPTIONS_KM = [0, 3, 5, 6, 10];

/**
 * Format elapsed seconds as "X小時Y分" for progress reports.
 */
export function formatReportDuration(elapsedSec) {
  const totalSec = Math.max(0, Math.floor(Number(elapsedSec) || 0));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  return `${hours}小時${mins}分`;
}

/**
 * Format average pace as "X.X分/公里".
 */
export function formatAvgPace(elapsedSec, distanceKm) {
  const dist = Number(distanceKm) || 0;
  const sec = Math.max(0, Number(elapsedSec) || 0);
  if (dist <= 0 || sec <= 0) return '--分/公里';
  const minPerKm = sec / 60 / dist;
  return `${minPerKm.toFixed(1)}分/公里`;
}

/**
 * Tracks goal distance, 1 km progress milestones, and goal completion events.
 */
export class MilestoneTracker {
  constructor(goalKm = 0) {
    this.goalKm = 0;
    this.setGoalKm(goalKm);
    this.reset();
  }

  setGoalKm(km) {
    const val = Number(km) || 0;
    this.goalKm = val > 0 ? val : 0;
    // Allow re-triggering if user raises goal above current progress
    if (this.goalKm === 0) {
      this.goalAchieved = false;
    }
    return this.goalKm;
  }

  reset() {
    this.lastMilestoneKm = 0;
    this.goalAchieved = false;
  }

  /**
   * Evaluate current distance (meters) and elapsed seconds.
   * Returns { goalJustReached, milestoneKm, report }
   */
  evaluate(distanceM, elapsedSec) {
    const distanceKm = Math.max(0, Number(distanceM) || 0) / 1000;
    const reachedWholeKm = Math.floor(distanceKm);

    let goalJustReached = false;
    let milestoneKm = null;

    if (this.goalKm > 0 && !this.goalAchieved && distanceKm >= this.goalKm) {
      this.goalAchieved = true;
      goalJustReached = true;
      if (reachedWholeKm > this.lastMilestoneKm) {
        this.lastMilestoneKm = reachedWholeKm;
      }
      return {
        goalJustReached: true,
        milestoneKm: this.goalKm,
        report: {
          completedKm: this.goalKm,
          durationText: formatReportDuration(elapsedSec),
          paceText: formatAvgPace(elapsedSec, distanceKm),
        },
      };
    }

    if (reachedWholeKm > this.lastMilestoneKm) {
      this.lastMilestoneKm = reachedWholeKm;
      milestoneKm = reachedWholeKm;
      return {
        goalJustReached: false,
        milestoneKm,
        report: {
          completedKm: milestoneKm,
          durationText: formatReportDuration(elapsedSec),
          paceText: formatAvgPace(elapsedSec, distanceKm),
        },
      };
    }

    return {
      goalJustReached: false,
      milestoneKm: null,
      report: null,
    };
  }
}
