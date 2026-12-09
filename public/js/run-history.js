/**
 * Shared Calorie Estimator, Auto-Save Scheduler, and Run History Persistence Helpers.
 * Used by Node server, TV client, Phone client, and unit tests.
 */

export const MIN_RECORD_SECONDS = 60;
export const MAX_HISTORY_RECORDS = 500;

/**
 * Format an epoch timestamp as local YYYY-MM-DD date key.
 */
export function getLocalDateKey(epochMs = Date.now()) {
  const d = new Date(Number(epochMs) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isValidDateKey(val) {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

/**
 * Map indoor running-in-place cadence (SPM) to MET (Metabolic Equivalent of Task).
 */
export function cadenceToMet(spm) {
  const s = Number(spm) || 0;
  if (s <= 0) return 0;
  if (s < 100) return 3.5;
  if (s < 120) return 4.5;
  if (s < 140) return 6.0;
  if (s < 160) return 7.5;
  if (s < 180) return 9.0;
  return 10.5;
}

/**
 * Incremental calorie accumulator driven by active elapsed time and live cadence.
 * Formula: kcal = MET * weightKg * (deltaSeconds / 3600)
 */
export class CalorieEstimator {
  constructor(weightKg = 65) {
    this.weightKg = 65;
    this.setWeightKg(weightKg);
    this.reset();
  }

  setWeightKg(weightKg) {
    const val = Number(weightKg);
    if (Number.isFinite(val)) {
      this.weightKg = Math.round(Math.max(30, Math.min(200, val)) * 10) / 10;
    }
    return this.weightKg;
  }

  reset() {
    this.lastElapsedSec = 0;
    this.caloriesKcal = 0;
  }

  update(elapsedSec, spm, weightKg = this.weightKg) {
    this.setWeightKg(weightKg);
    const currentSec = Math.max(0, Number(elapsedSec) || 0);
    if (currentSec < this.lastElapsedSec) {
      // Session was reset externally
      this.lastElapsedSec = currentSec;
      return this.caloriesKcal;
    }
    const dtSec = currentSec - this.lastElapsedSec;
    this.lastElapsedSec = currentSec;

    if (dtSec <= 0 || dtSec > 30) {
      return this.caloriesKcal;
    }

    const met = cadenceToMet(spm);
    if (met > 0) {
      this.caloriesKcal += met * this.weightKg * (dtSec / 3600);
    }
    return this.caloriesKcal;
  }

  getRoundedKcal() {
    return Math.round(this.caloriesKcal);
  }

  getExactKcal() {
    return Math.round(this.caloriesKcal * 10) / 10;
  }
}

/**
 * Decides when a running session should be saved/updated:
 * - Starts recording once active elapsedSec >= 60s, then updates every subsequent minute.
 * - Also saves immediately when reaching a whole kilometer or target goal.
 */
export class RunRecordScheduler {
  constructor() {
    this.reset();
  }

  reset(nowMs = Date.now()) {
    const rand = Math.random().toString(36).slice(2, 6);
    this.sessionId = `run-${nowMs}-${rand}`;
    this.startedAt = nowMs;
    this.hasRecorded = false;
    this.lastSavedMinuteMark = 0;
    this.recordedMilestones = new Set();
    this.goalRecorded = false;
  }

  evaluate({ elapsedSec = 0, milestoneEvent = null } = {}) {
    const sec = Math.max(0, Number(elapsedSec) || 0);
    const minuteMark = Math.floor(sec / MIN_RECORD_SECONDS);

    if (milestoneEvent?.goalJustReached) {
      this.hasRecorded = true;
      this.goalRecorded = true;
      if (milestoneEvent.milestoneKm) {
        this.recordedMilestones.add(Number(milestoneEvent.milestoneKm));
      }
      if (minuteMark > this.lastSavedMinuteMark) {
        this.lastSavedMinuteMark = minuteMark;
      }
      return {
        shouldSave: true,
        reason: 'goal',
        sessionId: this.sessionId,
      };
    }

    if (milestoneEvent?.milestoneKm !== null && milestoneEvent?.milestoneKm !== undefined) {
      const km = Number(milestoneEvent.milestoneKm);
      this.hasRecorded = true;
      if (Number.isFinite(km) && km > 0) {
        this.recordedMilestones.add(km);
      }
      if (minuteMark > this.lastSavedMinuteMark) {
        this.lastSavedMinuteMark = minuteMark;
      }
      return {
        shouldSave: true,
        reason: 'km',
        sessionId: this.sessionId,
      };
    }

    if (sec >= MIN_RECORD_SECONDS && minuteMark > this.lastSavedMinuteMark) {
      this.hasRecorded = true;
      this.lastSavedMinuteMark = minuteMark;
      return {
        shouldSave: true,
        reason: minuteMark === 1 ? 'first_minute' : 'minute',
        sessionId: this.sessionId,
      };
    }

    return {
      shouldSave: false,
      reason: null,
      sessionId: this.sessionId,
    };
  }
}

/**
 * Sanitize an incoming run history record before persisting.
 */
export function sanitizeRunRecord(input, existing = null) {
  const now = Date.now();
  const id = String(input?.id || existing?.id || `run-${now}`).trim().slice(0, 64);
  const startedAt = Number.isFinite(Number(existing?.startedAt))
    ? Number(existing.startedAt)
    : Number.isFinite(Number(input?.startedAt))
      ? Number(input.startedAt)
      : now;
  const date = isValidDateKey(input?.date)
    ? input.date.trim()
    : isValidDateKey(existing?.date)
      ? existing.date.trim()
      : getLocalDateKey(startedAt);
  const updatedAt = Number.isFinite(Number(input?.updatedAt)) ? Number(input.updatedAt) : now;
  const elapsedSec = Math.max(0, Math.round(Number(input?.elapsedSec) || 0));
  const steps = Math.max(0, Math.round(Number(input?.steps) || 0));
  const distanceKm = Math.max(0, Math.round((Number(input?.distanceKm) || 0) * 100) / 100);
  const caloriesKcal = Math.max(0, Math.round((Number(input?.caloriesKcal) || 0) * 10) / 10);
  const weightKg = Math.round(Math.max(30, Math.min(200, Number(input?.weightKg) || 65)) * 10) / 10;
  const goalKm = Math.max(0, Math.round((Number(input?.goalKm) || 0) * 10) / 10);
  const goalReached = Boolean(input?.goalReached || existing?.goalReached);
  const avgSpm =
    elapsedSec > 0 ? Math.round((steps / elapsedSec) * 60) : Math.max(0, Math.round(Number(input?.avgSpm) || 0));
  const avgPaceText =
    distanceKm > 0 && elapsedSec > 0
      ? `${(elapsedSec / 60 / distanceKm).toFixed(1)}分/公里`
      : String(input?.avgPaceText || '--分/公里').slice(0, 24);

  const mergedMilestones = new Set([
    ...(Array.isArray(existing?.milestonesKm) ? existing.milestonesKm : []),
    ...(Array.isArray(input?.milestonesKm) ? input.milestonesKm : []),
  ]);
  const milestonesKm = [...mergedMilestones]
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  const isIncomingManual =
    input?.updateMode === 'manual' ||
    input?.lastSaveReason === 'manual_phone' ||
    input?.lastSaveReason === 'manual';
  const updateMode = isIncomingManual
    ? 'manual'
    : existing?.updateMode === 'manual'
      ? 'manual'
      : 'auto';
  const manualUpdatedAt = isIncomingManual
    ? Number.isFinite(Number(input?.manualUpdatedAt))
      ? Number(input.manualUpdatedAt)
      : now
    : Number.isFinite(Number(existing?.manualUpdatedAt))
      ? Number(existing.manualUpdatedAt)
      : null;

  return {
    id,
    date,
    startedAt,
    updatedAt,
    runnerName: String(input?.runnerName || existing?.runnerName || '跑者').trim().slice(0, 24) || '跑者',
    routeTitle: String(input?.routeTitle || existing?.routeTitle || '虛擬城市路線').trim().slice(0, 80) || '虛擬城市路線',
    steps,
    distanceKm,
    elapsedSec,
    avgSpm,
    avgPaceText,
    caloriesKcal,
    weightKg,
    goalKm,
    goalReached,
    milestonesKm,
    lastSaveReason: String(input?.lastSaveReason || 'minute').slice(0, 24),
    updateMode,
    manualUpdatedAt,
  };
}

/**
 * Upsert a run session record by id, keeping newest records first.
 * Precedence rule (v2.2.1):
 * - If a session already has a manual update (`updateMode === 'manual'`),
 *   subsequent automatic updates (`updateMode !== 'manual'`) are ignored so
 *   the manual record always takes precedence and no duplicate record is created.
 * - A manual update replaces any existing auto record for the same session id.
 */
export function upsertRunRecord(records, incoming, maxRecords = MAX_HISTORY_RECORDS) {
  const list = Array.isArray(records) ? [...records] : [];
  const existingIdx = list.findIndex((r) => r && r.id === incoming?.id);
  const existing = existingIdx >= 0 ? list[existingIdx] : null;
  const incomingIsManual =
    incoming?.updateMode === 'manual' ||
    incoming?.lastSaveReason === 'manual_phone' ||
    incoming?.lastSaveReason === 'manual';

  if (existing && existing.updateMode === 'manual' && !incomingIsManual) {
    return { record: existing, records: list, skipped: true };
  }

  const clean = sanitizeRunRecord(incoming, existing);

  if (existingIdx >= 0) {
    list[existingIdx] = clean;
  } else {
    list.unshift(clean);
  }

  list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const trimmed = list.slice(0, maxRecords);
  return { record: clean, records: trimmed, skipped: false };
}

/**
 * Compute aggregate summary metrics across all saved runs.
 */
export function summarizeRunHistory(records) {
  const list = Array.isArray(records) ? records : [];
  let totalDistanceKm = 0;
  let totalElapsedSec = 0;
  let totalSteps = 0;
  let totalCaloriesKcal = 0;
  let goalsReachedCount = 0;

  for (const r of list) {
    if (!r) continue;
    totalDistanceKm += Number(r.distanceKm) || 0;
    totalElapsedSec += Number(r.elapsedSec) || 0;
    totalSteps += Number(r.steps) || 0;
    totalCaloriesKcal += Number(r.caloriesKcal) || 0;
    if (r.goalReached) goalsReachedCount += 1;
  }

  return {
    totalRuns: list.length,
    totalDistanceKm: Math.round(totalDistanceKm * 100) / 100,
    totalElapsedSec: Math.round(totalElapsedSec),
    totalSteps: Math.round(totalSteps),
    totalCaloriesKcal: Math.round(totalCaloriesKcal * 10) / 10,
    goalsReachedCount,
  };
}

/**
 * Filter run records by exact date (YYYY-MM-DD) or optional [from, to] date range.
 */
export function filterRunHistoryByDate(records, { date = '', from = '', to = '' } = {}) {
  const list = Array.isArray(records) ? records : [];
  const exact = isValidDateKey(date) ? date.trim() : '';
  const start = isValidDateKey(from) ? from.trim() : '';
  const end = isValidDateKey(to) ? to.trim() : '';

  if (!exact && !start && !end) return list;

  return list.filter((r) => {
    if (!r) return false;
    const key = isValidDateKey(r.date) ? r.date : getLocalDateKey(r.startedAt);
    if (exact) return key === exact;
    if (start && key < start) return false;
    if (end && key > end) return false;
    return true;
  });
}

/**
 * Return unique YYYY-MM-DD dates present in records, sorted newest first.
 */
export function getAvailableDates(records) {
  const set = new Set();
  for (const r of Array.isArray(records) ? records : []) {
    if (!r) continue;
    set.add(isValidDateKey(r.date) ? r.date : getLocalDateKey(r.startedAt));
  }
  return [...set].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

function csvEscape(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatIsoLocal(epochMs) {
  const d = new Date(Number(epochMs) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDurationClock(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/**
 * Convert run history records to UTF-8 BOM CSV for Excel compatibility.
 */
export function runHistoryToCsv(records) {
  const headers = [
    '日期',
    '日期時間',
    '跑者',
    '路線',
    '距離(km)',
    '總步數',
    '純跑步時間',
    '平均步頻(SPM)',
    '平均配速',
    '消耗卡路里(kcal)',
    '體重(kg)',
    '目標(km)',
    '是否達標',
    '更新方式',
  ];
  const rows = (Array.isArray(records) ? records : []).map((r) => [
    isValidDateKey(r.date) ? r.date : getLocalDateKey(r.startedAt),
    formatIsoLocal(r.startedAt),
    r.runnerName || '跑者',
    r.routeTitle || '',
    (Number(r.distanceKm) || 0).toFixed(2),
    Math.round(Number(r.steps) || 0),
    formatDurationClock(r.elapsedSec),
    Math.round(Number(r.avgSpm) || 0),
    r.avgPaceText || '--',
    (Number(r.caloriesKcal) || 0).toFixed(1),
    (Number(r.weightKg) || 65).toFixed(1),
    Number(r.goalKm) > 0 ? Number(r.goalKm).toFixed(1) : '自由',
    r.goalReached ? '是' : '否',
    r.updateMode === 'manual' ? '手動更新' : '自動紀錄',
  ]);
  const lines = [headers, ...rows].map((cols) => cols.map(csvEscape).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Build a ready-to-paste AI running coach prompt from saved run history records.
 */
export function buildAiCoachPrompt(records, { filterDate = '', summary = null } = {}) {
  const list = Array.isArray(records) ? records : [];
  const agg = summary || summarizeRunHistory(list);
  const scopeLabel = filterDate ? `指定日期：${filterDate}` : `全部紀錄（共 ${list.length} 筆）`;

  const totalMin = Math.round((agg.totalElapsedSec || 0) / 60);
  const weightedSpm =
    agg.totalElapsedSec > 0 ? Math.round(((agg.totalSteps || 0) / agg.totalElapsedSec) * 60) : 0;
  const latestWeight = list.length > 0 ? Number(list[0].weightKg) || 65 : 65;

  const tableHeader = '| 日期 | 開始時間 | 路線 | 距離(km) | 純跑時間 | 平均步頻(SPM) | 平均配速 | 熱量(kcal) | 目標/達標 |';
  const tableSep = '| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |';
  const tableRows = list.slice(0, 60).map((r) => {
    const dateStr = isValidDateKey(r.date) ? r.date : getLocalDateKey(r.startedAt);
    const timeOnly = formatIsoLocal(r.startedAt).split(' ')[1] || '--:--';
    const goalStr =
      Number(r.goalKm) > 0
        ? `${Number(r.goalKm).toFixed(1)}km（${r.goalReached ? '已達標' : '未達標'}）`
        : '自由跑';
    return `| ${dateStr} | ${timeOnly} | ${r.routeTitle || '虛擬路線'} | ${(Number(r.distanceKm) || 0).toFixed(2)} | ${formatDurationClock(r.elapsedSec)} | ${Math.round(Number(r.avgSpm) || 0)} | ${r.avgPaceText || '--'} | ${Math.round(Number(r.caloriesKcal) || 0)} | ${goalStr} |`;
  });

  return [
    '你是一位專業的「居家原地跑／超慢跑私人跑步教練」兼運動生理顧問。以下是我透過 Virtual City Run 記錄的真實跑步數據，請以鼓勵、具體且實用的語氣為我做深度解析：',
    '',
    `## 📊 數據摘要（${scopeLabel}）`,
    `- 總跑步次數：${agg.totalRuns || list.length} 次`,
    `- 累計距離：${(Number(agg.totalDistanceKm) || 0).toFixed(2)} km`,
    `- 累計純跑步時間：${totalMin} 分鐘`,
    `- 累計總步數：${Math.round(agg.totalSteps || 0).toLocaleString()} 步（整體平均步頻約 ${weightedSpm} SPM）`,
    `- 累計消耗熱量：${Math.round(Number(agg.totalCaloriesKcal) || 0)} kcal（參考體重：${latestWeight} kg）`,
    `- 達標次數：${agg.goalsReachedCount || 0} 次`,
    '',
    '## 📋 各次跑步明細',
    tableHeader,
    tableSep,
    ...tableRows,
    '',
    '## 🎯 請為我提供以下 5 項教練建議',
    '1. **本期表現亮點與跑量評估**：分析我的跑步頻率與跑量變化，並以「每週增量不超過 10%」的原則提醒是否有過度訓練或可安全提升的空間。',
    '2. **步頻（SPM）與節拍器建議**：評估我的平均步頻是否適合居家原地超慢跑，並建議下次手機節拍器可設定的目標 SPM（例如維持或微調 +5 SPM）。',
    '3. **目標距離與達標節奏**：依目前表現判斷該維持現有目標，還是嘗試挑戰下一個距離門檻。',
    '4. **熱量消耗與恢復建議**：依消耗大卡給予簡單的補水、伸展與運動後飲食補給建議。',
    '5. **下週個人化居家跑步課表**：幫我排一份下週 3～5 天的實際課表（標註輕鬆超慢跑日、目標挑戰日、恢復休息日與建議時間）。',
  ].join('\n');
}
