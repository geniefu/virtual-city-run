import { StepDetector, ActiveTimer } from './step-detector.js';
import { CadenceMetronome } from './metronome.js';
import { CalorieEstimator, getLocalDateKey } from './run-history.js';
import {
  DEFAULT_USER_SETTINGS,
  sanitizeUserSettings,
  readLocalSettings,
  writeLocalSettings,
} from './user-settings.js';

const detector = new StepDetector({ sensitivity: 'medium', strideLengthM: 0.72 });
const activeTimer = new ActiveTimer();
const metronome = new CadenceMetronome({ targetSpm: 150, enabled: false });
const calories = new CalorieEstimator(65);

const RUNNER_NAME_STORAGE_KEY = 'virtual-city-run:runner-name:v1';

const state = {
  ws: null,
  sensorActive: false,
  wakeLock: null,
  simTimer: null,
  isSimulating: false,
  tvCount: 0,
  ytMusicEnabled: true,
  runnerName: '',
  isPacer: false,
  runnerColor: '#f59e0b',
  activeDateKey: getLocalDateKey(),
  historyFilterDate: getLocalDateKey(),
  lastHistoryRecords: [],
  lastHistorySummary: null,
  sessionId: '',
  sessionStartedAt: null,
  sessionDate: getLocalDateKey(),
  sessionRouteTitle: '虛擬城市路線',
};

try {
  state.runnerName = (localStorage.getItem(RUNNER_NAME_STORAGE_KEY) || '').trim().slice(0, 16);
} catch {
  state.runnerName = '';
}

// DOM Elements
const elWsBadge = document.getElementById('ws-badge');
const elWsText = document.getElementById('ws-text');
const elWakeHint = document.getElementById('wakelock-hint');
const elSpm = document.getElementById('phone-spm');
const elSteps = document.getElementById('phone-steps');
const elDist = document.getElementById('phone-dist');
const elTime = document.getElementById('phone-time');
const elCalories = document.getElementById('phone-calories');
const elAccelBar = document.getElementById('accel-bar');
const elStatusMsg = document.getElementById('sensor-status-msg');

const elBtnStart = document.getElementById('btn-start-sensor');
const elBtnManualSync = document.getElementById('btn-manual-sync');
const elBtnPocket = document.getElementById('btn-pocket-mode');
const elSensitivity = document.getElementById('sensitivity-select');
const elStrideRange = document.getElementById('stride-range');
const elStrideVal = document.getElementById('stride-val');
const elWeightRange = document.getElementById('weight-range');
const elWeightVal = document.getElementById('weight-val');
const elBtnHistory = document.getElementById('btn-phone-history');
const elHistoryModal = document.getElementById('phone-history-modal');
const elBtnCloseHistory = document.getElementById('btn-close-phone-history');
const elBtnRefreshHistory = document.getElementById('btn-refresh-phone-history');
const elPhoneHistoryDate = document.getElementById('phone-history-date');
const elBtnPhPrevDay = document.getElementById('btn-ph-prev-day');
const elBtnPhNextDay = document.getElementById('btn-ph-next-day');
const elBtnPhToday = document.getElementById('btn-ph-today');
const elBtnPhAll = document.getElementById('btn-ph-all');
const elPhoneHistoryDateChips = document.getElementById('phone-history-date-chips');
const elBtnPhExportCsv = document.getElementById('btn-ph-export-csv');
const elHistoryList = document.getElementById('phone-history-list');
const elPhTotalRuns = document.getElementById('ph-total-runs');
const elPhTotalKm = document.getElementById('ph-total-km');
const elPhTotalTime = document.getElementById('ph-total-time');
const elPhTotalKcal = document.getElementById('ph-total-kcal');

const elManualSyncModal = document.getElementById('phone-manual-sync-modal');
const elBtnCloseManualSync = document.getElementById('btn-close-manual-sync');
const elManualDistKm = document.getElementById('manual-dist-km');
const elManualSteps = document.getElementById('manual-steps');
const elManualMinutes = document.getElementById('manual-minutes');
const elManualSeconds = document.getElementById('manual-seconds');
const elManualKcal = document.getElementById('manual-kcal');
const elManualSyncFeedback = document.getElementById('manual-sync-feedback');
const elBtnConfirmManualSync = document.getElementById('btn-confirm-manual-sync');
const elBtnTap = document.getElementById('btn-tap-step');
const elBtnSim = document.getElementById('btn-phone-sim');
const elBtnReset = document.getElementById('btn-phone-reset');

const elBtnBeat = document.getElementById('btn-phone-beat');
const elBtnSpmMinus = document.getElementById('btn-phone-spm-minus');
const elBtnSpmPlus = document.getElementById('btn-phone-spm-plus');
const elPhoneTargetSpm = document.getElementById('phone-target-spm');
const elSoundStyleRow = document.getElementById('sound-style-row');
const elPhoneMusicState = document.getElementById('phone-music-state');
const elBtnMusicPrev = document.getElementById('btn-phone-music-prev');
const elBtnMusicToggle = document.getElementById('btn-phone-music-toggle');
const elBtnMusicNext = document.getElementById('btn-phone-music-next');
const elRunnerNameInput = document.getElementById('runner-name-input');
const elRunnerColorDot = document.getElementById('runner-color-dot');
const elRunnerPacerBadge = document.getElementById('runner-pacer-badge');

if (elRunnerNameInput && state.runnerName) {
  elRunnerNameInput.value = state.runnerName;
}

function updatePhoneMusicUI() {
  const on = Boolean(state.ytMusicEnabled);
  if (elPhoneMusicState) {
    elPhoneMusicState.textContent = on ? '開啟' : '已關閉';
    elPhoneMusicState.classList.toggle('off', !on);
  }
  if (elBtnMusicToggle) {
    elBtnMusicToggle.classList.toggle('active', on);
    elBtnMusicToggle.textContent = on ? '🎵 音樂開' : '🔇 音樂關';
  }
}

function sendMusicCommand(action, extra = {}) {
  if (state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'command', action, ...extra }));
  }
}

function updateMetronomeUI() {
  elPhoneTargetSpm.textContent = String(metronome.targetSpm);
  elBtnBeat.classList.toggle('active', metronome.enabled);
  elBtnBeat.textContent = metronome.enabled ? '🔔 開啟中' : '🔕 關閉';
}

function updateSoundStyleUI(style) {
  for (const item of elSoundStyleRow.querySelectorAll('.sound-style-btn')) {
    item.classList.toggle('active', item.dataset.style === style);
  }
}

let phoneSettingsSaveTimer = null;
function persistPhoneSettings(partial = {}, immediate = true) {
  const merged = sanitizeUserSettings(partial, {
    ...(readLocalSettings() || DEFAULT_USER_SETTINGS),
    strideLengthM: detector.strideLengthM,
    weightKg: calories.weightKg,
    targetSpm: metronome.targetSpm,
    beatEnabled: metronome.enabled,
    soundStyle: metronome.soundStyle,
    sensitivity: elSensitivity.value,
  });
  writeLocalSettings(merged);

  const sendPut = () => {
    fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    }).catch(() => {});
  };

  if (immediate) {
    clearTimeout(phoneSettingsSaveTimer);
    sendPut();
  } else {
    clearTimeout(phoneSettingsSaveTimer);
    phoneSettingsSaveTimer = setTimeout(sendPut, 180);
  }
}

function applySavedPhoneSettings(rawSettings) {
  const s = sanitizeUserSettings(rawSettings, DEFAULT_USER_SETTINGS);
  metronome.setTargetSpm(s.targetSpm);
  metronome.setEnabled(s.beatEnabled);
  metronome.setSoundStyle(s.soundStyle);
  state.ytMusicEnabled = Boolean(s.ytMusicEnabled);
  updateMetronomeUI();
  updatePhoneMusicUI();
  updateSoundStyleUI(s.soundStyle);

  detector.setSensitivity(s.sensitivity);
  elSensitivity.value = s.sensitivity;

  detector.setStrideLength(s.strideLengthM);
  elStrideRange.value = s.strideLengthM.toFixed(2);
  elStrideVal.textContent = `${s.strideLengthM.toFixed(2)} m`;

  calories.setWeightKg(s.weightKg);
  if (elWeightRange && elWeightVal) {
    elWeightRange.value = String(Math.round(calories.weightKg));
    elWeightVal.textContent = `${calories.weightKg} kg`;
  }
}

async function fetchPhoneSettings() {
  try {
    const res = await fetch('/api/settings');
    if (!res.ok) return;
    const data = await res.json();
    if (data?.settings) {
      applySavedPhoneSettings(data.settings);
      writeLocalSettings(data.settings);
    }
  } catch {
    // Ignore transient fetch errors
  }
}

function broadcastPacerSync() {
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(
      JSON.stringify({
        type: 'command',
        action: 'pacer_sync',
        targetSpm: metronome.targetSpm,
        beatEnabled: metronome.enabled,
        strideLengthM: detector.strideLengthM,
        weightKg: calories.weightKg,
      })
    );
  }
}

const elPocketOverlay = document.getElementById('pocket-overlay');
const elPocketSteps = document.getElementById('pocket-steps');
const elBtnUnlockPocket = document.getElementById('btn-unlock-pocket');
const elUnlockProgress = document.getElementById('unlock-progress');

function formatTime(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function sendTelemetry(nowMs = Date.now()) {
  const today = getLocalDateKey(nowMs);
  if (today !== state.activeDateKey) {
    state.activeDateKey = today;
    state.historyFilterDate = today;
    detector.reset();
    activeTimer.reset();
    calories.reset();
  }
  const spm = detector.getCadence(nowMs);
  const steps = detector.steps;
  const distanceM = detector.getDistanceMeters();
  const isMoving = spm > 0;
  const elapsedSec = activeTimer.tick(isMoving, nowMs);
  calories.update(elapsedSec, spm, calories.weightKg);
  const roundedKcal = calories.getRoundedKcal();

  elSpm.textContent = String(spm);
  elSteps.textContent = steps.toLocaleString();
  elDist.textContent = (distanceM / 1000).toFixed(2);
  elTime.textContent = formatTime(elapsedSec);
  if (elCalories) elCalories.textContent = String(roundedKcal);
  elPocketSteps.textContent = `${steps} 步 · ${spm} SPM · ${roundedKcal} kcal`;

  metronome.sync(isMoving);

  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(
      JSON.stringify({
        type: 'telemetry',
        steps,
        spm,
        distanceM,
        elapsedSec,
        isMoving,
        source: state.isSimulating ? 'phone-sim' : 'phone-sensor',
      })
    );
  }
}

function connectWebSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}`);
  state.ws = ws;

  ws.addEventListener('open', () => {
    elWsBadge.className = 'ws-badge online';
    elWsText.textContent = '已連線至伺服器';
    ws.send(JSON.stringify({ type: 'register', role: 'phone', name: state.runnerName }));
  });

  ws.addEventListener('message', (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (msg.type === 'room_full') {
      elWsBadge.className = 'ws-badge offline';
      elWsText.textContent = `人數已滿 (${msg.maxRunners || 6}人上限)`;
      elStatusMsg.textContent = msg.message || '目前已達 6 人連線上限，請稍候再試。';
    } else if (msg.type === 'runner_identity') {
      state.isPacer = Boolean(msg.isPacer);
      state.runnerColor = msg.color || '#f59e0b';
      if (elRunnerColorDot) {
        elRunnerColorDot.style.background = state.runnerColor;
        elRunnerColorDot.style.boxShadow = `0 0 8px ${state.runnerColor}`;
      }
      if (elRunnerPacerBadge) {
        elRunnerPacerBadge.classList.toggle('hidden', !state.isPacer);
      }
    } else if (msg.type === 'session_sync') {
      if (typeof msg.sessionId === 'string' && msg.sessionId.trim()) {
        state.sessionId = msg.sessionId.trim();
      }
      if (Number.isFinite(Number(msg.startedAt))) {
        state.sessionStartedAt = Number(msg.startedAt);
      }
      if (typeof msg.date === 'string' && msg.date.trim()) {
        state.sessionDate = msg.date.trim();
      }
      if (typeof msg.routeTitle === 'string' && msg.routeTitle.trim()) {
        state.sessionRouteTitle = msg.routeTitle.trim();
      }
    } else if (msg.type === 'history_updated') {
      if (elHistoryModal && !elHistoryModal.classList.contains('hidden')) {
        fetchAndRenderPhoneHistory();
      }
    } else if (msg.type === 'connection_status') {
      state.tvCount = msg.tvCount || 0;
      elWsText.textContent = state.tvCount > 0 ? '已連線至電視' : '已連線（等待電視）';
    } else if (msg.type === 'command' && msg.action === 'reset') {
      resetSession();
    } else if (msg.type === 'command' && msg.action === 'music_sync') {
      if (msg.enabled !== undefined) {
        state.ytMusicEnabled = Boolean(msg.enabled);
        updatePhoneMusicUI();
      }
    } else if (msg.type === 'command' && msg.action === 'pacer_sync') {
      if (msg.targetSpm !== undefined) {
        metronome.setTargetSpm(msg.targetSpm);
      }
      if (msg.beatEnabled !== undefined) {
        metronome.setEnabled(msg.beatEnabled);
        if (metronome.enabled) metronome.playPreview();
      }
      if (msg.strideLengthM !== undefined) {
        const val = Number(msg.strideLengthM);
        if (Number.isFinite(val)) {
          detector.setStrideLength(val);
          elStrideRange.value = val.toFixed(2);
          elStrideVal.textContent = `${val.toFixed(2)} m`;
        }
      }
      if (msg.weightKg !== undefined) {
        const w = Number(msg.weightKg);
        if (Number.isFinite(w)) {
          calories.setWeightKg(w);
          if (elWeightRange && elWeightVal) {
            elWeightRange.value = String(Math.round(calories.weightKg));
            elWeightVal.textContent = `${calories.weightKg} kg`;
          }
        }
      }
      updateMetronomeUI();
      metronome.sync(detector.getCadence(Date.now()) > 0, true);
      writeLocalSettings(
        sanitizeUserSettings(
          {
            targetSpm: metronome.targetSpm,
            beatEnabled: metronome.enabled,
            strideLengthM: detector.strideLengthM,
            weightKg: calories.weightKg,
          },
          readLocalSettings() || DEFAULT_USER_SETTINGS
        )
      );
    }
  });

  ws.addEventListener('close', () => {
    elWsBadge.className = 'ws-badge offline';
    elWsText.textContent = '斷線，重連中...';
    setTimeout(connectWebSocket, 1500);
  });
}

async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) {
    elWakeHint.textContent = '此瀏覽器不支援 Wake Lock，請將螢幕自動鎖定設為永不';
    return;
  }
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    elWakeHint.textContent = '螢幕防休眠已啟用（放口袋不會中斷計步）';
    state.wakeLock.addEventListener('release', () => {
      elWakeHint.textContent = '螢幕防休眠已暫停，回到畫面將自動恢復';
    });
  } catch {
    elWakeHint.textContent = '無法啟用防休眠，建議在 iPhone 設定中延長自動鎖定時間';
  }
}

function handleDeviceMotion(event) {
  const acc = event.accelerationIncludingGravity || event.acceleration;
  if (!acc) return;

  const now = Date.now();
  const detected = detector.addSample(acc.x, acc.y, acc.z, now);

  // Visual accelerometer bar feedback
  const pct = Math.min(100, Math.max(0, (Math.abs(detector.lastDelta) / (detector.threshold * 2.2)) * 100));
  elAccelBar.style.width = `${pct.toFixed(0)}%`;

  if (detected) {
    sendTelemetry(now);
  }
}

async function toggleSensor() {
  // Unlock iOS Safari audio synchronously BEFORE any await (preserves user gesture)
  metronome.unlock();

  if (state.sensorActive) {
    window.removeEventListener('devicemotion', handleDeviceMotion);
    state.sensorActive = false;
    detector.stepTimestamps = [];
    detector.lastStepTime = 0;
    sendTelemetry(Date.now());
    elBtnStart.textContent = '▶ 啟用感測器並開始計步';
    elBtnStart.classList.remove('running');
    elBtnPocket.disabled = true;
    return;
  }

  // iOS 13+ requires explicit permission inside a user gesture over HTTPS
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      const result = await DeviceMotionEvent.requestPermission();
      if (result !== 'granted') {
        elStatusMsg.textContent = '未授予動作與方向感測器權限，請重新整理 Safari 並點選「允許」。';
        return;
      }
    } catch (err) {
      elStatusMsg.textContent = `感測器權限要求失敗：${err.message}（請確認網址為 https://）`;
      return;
    }
  }

  window.addEventListener('devicemotion', handleDeviceMotion);
  state.sensorActive = true;
  metronome.unlock();
  await acquireWakeLock();

  elBtnStart.textContent = '🟢 感測器計步中（點此暫停）';
  elBtnStart.classList.add('running');
  elBtnPocket.disabled = false;
  elStatusMsg.textContent = '感測器已啟動！可以將手機放進口袋或握在手上開始原地跑。';
}

function resetSession(notifyServer = false) {
  detector.reset();
  activeTimer.reset();
  calories.reset();
  if (notifyServer && state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'command', action: 'session_reset' }));
  }
  sendTelemetry();
}

// Re-acquire Wake Lock when returning to Safari tab
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.sensorActive) {
    acquireWakeLock();
  }
});

// UI Event Listeners
elBtnStart.addEventListener('click', toggleSensor);

elBtnPocket.addEventListener('click', () => {
  elPocketOverlay.classList.remove('hidden');
});

// 2-second press-and-hold unlock for Pocket Mode
let unlockTimer = null;
let unlockStart = 0;

function startUnlockHold(e) {
  e.preventDefault();
  unlockStart = Date.now();
  clearInterval(unlockTimer);
  unlockTimer = setInterval(() => {
    const pct = Math.min(100, ((Date.now() - unlockStart) / 2000) * 100);
    elUnlockProgress.style.width = `${pct}%`;
    if (pct >= 100) {
      clearInterval(unlockTimer);
      elUnlockProgress.style.width = '0%';
      elPocketOverlay.classList.add('hidden');
    }
  }, 40);
}

function cancelUnlockHold() {
  clearInterval(unlockTimer);
  elUnlockProgress.style.width = '0%';
}

elBtnUnlockPocket.addEventListener('touchstart', startUnlockHold, { passive: false });
elBtnUnlockPocket.addEventListener('mousedown', startUnlockHold);
elBtnUnlockPocket.addEventListener('touchend', cancelUnlockHold);
elBtnUnlockPocket.addEventListener('touchcancel', cancelUnlockHold);
elBtnUnlockPocket.addEventListener('mouseup', cancelUnlockHold);
elBtnUnlockPocket.addEventListener('mouseleave', cancelUnlockHold);

elSensitivity.addEventListener('change', (e) => {
  detector.setSensitivity(e.target.value);
  persistPhoneSettings({ sensitivity: e.target.value }, true);
});

elStrideRange.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  elStrideVal.textContent = `${val.toFixed(2)} m`;
  detector.setStrideLength(val);
  broadcastPacerSync();
  persistPhoneSettings({ strideLengthM: val }, false);
});

elStrideRange.addEventListener('change', (e) => {
  const val = Number(e.target.value);
  persistPhoneSettings({ strideLengthM: val }, true);
});

if (elWeightRange && elWeightVal) {
  elWeightRange.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    calories.setWeightKg(val);
    elWeightVal.textContent = `${calories.weightKg} kg`;
    broadcastPacerSync();
    persistPhoneSettings({ weightKg: calories.weightKg }, false);
  });
  elWeightRange.addEventListener('change', (e) => {
    const val = Number(e.target.value);
    calories.setWeightKg(val);
    persistPhoneSettings({ weightKg: calories.weightKg }, true);
  });
}

function escapePhoneHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPhoneHistoryDate(epochMs) {
  const d = new Date(Number(epochMs) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function updatePhoneHistoryDateUI() {
  if (elPhoneHistoryDate) {
    elPhoneHistoryDate.value = state.historyFilterDate || '';
  }
  const today = getLocalDateKey();
  if (elBtnPhToday) elBtnPhToday.classList.toggle('active', state.historyFilterDate === today);
  if (elBtnPhAll) elBtnPhAll.classList.toggle('active', !state.historyFilterDate);
  if (elBtnPhExportCsv) {
    const q = state.historyFilterDate ? `?date=${encodeURIComponent(state.historyFilterDate)}` : '';
    elBtnPhExportCsv.href = `/api/history/export.csv${q}`;
    elBtnPhExportCsv.download = state.historyFilterDate
      ? `virtual-city-run-${state.historyFilterDate}.csv`
      : 'virtual-city-run-history.csv';
  }
}

function shiftDateKey(dateKey, deltaDays) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))
    ? new Date(`${dateKey}T12:00:00`)
    : new Date();
  base.setDate(base.getDate() + deltaDays);
  return getLocalDateKey(base.getTime());
}

function renderPhoneDateChips(availableDates = []) {
  if (!elPhoneHistoryDateChips) return;
  elPhoneHistoryDateChips.innerHTML = '';
  const recent = Array.isArray(availableDates) ? availableDates.slice(0, 14) : [];
  for (const d of recent) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `phone-date-chip ${state.historyFilterDate === d ? 'active' : ''}`;
    chip.textContent = d;
    chip.addEventListener('click', () => {
      state.historyFilterDate = d;
      fetchAndRenderPhoneHistory();
    });
    elPhoneHistoryDateChips.appendChild(chip);
  }
}

async function fetchAndRenderPhoneHistory() {
  updatePhoneHistoryDateUI();
  try {
    const q = state.historyFilterDate ? `?date=${encodeURIComponent(state.historyFilterDate)}` : '';
    const resp = await fetch(`/api/history${q}`);
    if (!resp.ok) return;
    const data = await resp.json();
    const summary = data.summary || {};
    const records = data.records || [];
    state.lastHistoryRecords = records;
    state.lastHistorySummary = summary;

    renderPhoneDateChips(data.availableDates || []);

    if (elPhTotalRuns) elPhTotalRuns.textContent = `${summary.totalRuns || 0} 次`;
    if (elPhTotalKm) elPhTotalKm.textContent = `${(Number(summary.totalDistanceKm) || 0).toFixed(2)} km`;
    if (elPhTotalTime) elPhTotalTime.textContent = formatTime(summary.totalElapsedSec || 0);
    if (elPhTotalKcal) elPhTotalKcal.textContent = `${Math.round(Number(summary.totalCaloriesKcal) || 0)} kcal`;

    if (!elHistoryList) return;
    if (records.length === 0) {
      const label = state.historyFilterDate ? `（${state.historyFilterDate}）` : '';
      elHistoryList.innerHTML = `<div class="phone-hist-empty">尚無運動紀錄${label}。跑滿 1 分鐘會自動記錄，或可點「手動更新紀錄到電腦端」立即儲存！</div>`;
      return;
    }

    elHistoryList.innerHTML = records
      .map((r) => {
        const modeBadge =
          r.updateMode === 'manual'
            ? '<span class="phone-mode-badge manual">手動更新</span>'
            : '<span class="phone-mode-badge auto">自動</span>';
        return `
        <div class="phone-hist-item">
          <div class="phone-hist-top">
            <span>${escapePhoneHtml(r.routeTitle)} ${r.goalReached ? '🏆' : ''}${modeBadge}</span>
            <span class="phone-hist-date">${formatPhoneHistoryDate(r.startedAt)}</span>
          </div>
          <div class="phone-hist-row">
            <span>${(Number(r.distanceKm) || 0).toFixed(2)} km · ${formatTime(r.elapsedSec || 0)}</span>
            <span class="cal">🔥 ${Math.round(Number(r.caloriesKcal) || 0)} kcal</span>
          </div>
          <div class="phone-hist-subrow">
            <span>${Math.round(Number(r.steps) || 0).toLocaleString()} 步 · ${Math.round(Number(r.avgSpm) || 0)} SPM</span>
            <span>配速 ${escapePhoneHtml(r.avgPaceText || '--')}</span>
          </div>
        </div>
      `;
      })
      .join('');
  } catch {
    // Ignore transient fetch errors
  }
}

if (elBtnHistory && elHistoryModal) {
  elBtnHistory.addEventListener('click', () => {
    elHistoryModal.classList.remove('hidden');
    fetchAndRenderPhoneHistory();
  });
}

if (elBtnCloseHistory && elHistoryModal) {
  elBtnCloseHistory.addEventListener('click', () => {
    elHistoryModal.classList.add('hidden');
  });
}

if (elBtnRefreshHistory) {
  elBtnRefreshHistory.addEventListener('click', fetchAndRenderPhoneHistory);
}

if (elPhoneHistoryDate) {
  elPhoneHistoryDate.addEventListener('change', () => {
    state.historyFilterDate = elPhoneHistoryDate.value || '';
    fetchAndRenderPhoneHistory();
  });
}

if (elBtnPhPrevDay) {
  elBtnPhPrevDay.addEventListener('click', () => {
    state.historyFilterDate = shiftDateKey(state.historyFilterDate || getLocalDateKey(), -1);
    fetchAndRenderPhoneHistory();
  });
}

if (elBtnPhNextDay) {
  elBtnPhNextDay.addEventListener('click', () => {
    state.historyFilterDate = shiftDateKey(state.historyFilterDate || getLocalDateKey(), 1);
    fetchAndRenderPhoneHistory();
  });
}

if (elBtnPhToday) {
  elBtnPhToday.addEventListener('click', () => {
    state.historyFilterDate = getLocalDateKey();
    fetchAndRenderPhoneHistory();
  });
}

if (elBtnPhAll) {
  elBtnPhAll.addEventListener('click', () => {
    state.historyFilterDate = '';
    fetchAndRenderPhoneHistory();
  });
}

// =====================================================
// Manual Record Sync to Desktop (v2.2.1)
// =====================================================
function showManualSyncFeedback(message, isError = false) {
  if (!elManualSyncFeedback) return;
  if (!message) {
    elManualSyncFeedback.classList.add('hidden');
    return;
  }
  elManualSyncFeedback.textContent = message;
  elManualSyncFeedback.className = `manual-sync-feedback ${isError ? 'error' : ''}`;
  elManualSyncFeedback.classList.remove('hidden');
}

function openManualSyncModal() {
  if (!elManualSyncModal) return;
  const elapsedSec = Math.round(activeTimer.getElapsedSec());
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  const distKm = Number((detector.getDistanceMeters() / 1000).toFixed(2));
  const steps = Math.round(detector.steps || 0);
  const kcal = calories.getExactKcal();

  if (elManualDistKm) elManualDistKm.value = distKm.toFixed(2);
  if (elManualSteps) elManualSteps.value = String(steps);
  if (elManualMinutes) elManualMinutes.value = String(mins);
  if (elManualSeconds) elManualSeconds.value = String(secs);
  if (elManualKcal) elManualKcal.value = String(kcal);
  showManualSyncFeedback('');
  elManualSyncModal.classList.remove('hidden');
}

if (elBtnManualSync) {
  elBtnManualSync.addEventListener('click', openManualSyncModal);
}

if (elBtnCloseManualSync && elManualSyncModal) {
  elBtnCloseManualSync.addEventListener('click', () => {
    elManualSyncModal.classList.add('hidden');
  });
}

if (elBtnConfirmManualSync) {
  elBtnConfirmManualSync.addEventListener('click', async () => {
    const distanceKm = Math.max(0, Number(elManualDistKm?.value) || 0);
    const steps = Math.max(0, Math.round(Number(elManualSteps?.value) || 0));
    const mins = Math.max(0, Math.floor(Number(elManualMinutes?.value) || 0));
    const secs = Math.max(0, Math.min(59, Math.floor(Number(elManualSeconds?.value) || 0)));
    const elapsedSec = mins * 60 + secs;
    const caloriesKcal = Math.max(0, Number(elManualKcal?.value) || 0);

    if (distanceKm <= 0 && steps <= 0 && elapsedSec <= 0) {
      showManualSyncFeedback('請至少輸入距離、步數或運動時間後再更新。', true);
      return;
    }

    elBtnConfirmManualSync.disabled = true;
    const origText = elBtnConfirmManualSync.textContent;
    elBtnConfirmManualSync.textContent = '⏳ 更新至電腦端中...';
    try {
      const payload = {
        id: state.sessionId || undefined,
        date: state.sessionDate || state.activeDateKey || getLocalDateKey(),
        startedAt: state.sessionStartedAt || Date.now() - elapsedSec * 1000,
        runnerName: state.runnerName || '跑者',
        routeTitle: state.sessionRouteTitle || '虛擬城市路線',
        steps,
        distanceKm,
        elapsedSec,
        caloriesKcal,
        weightKg: calories.weightKg,
        updateMode: 'manual',
      };
      const resp = await fetch('/api/history/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      if (data.record?.id) {
        state.sessionId = data.record.id;
      }
      showManualSyncFeedback('✅ 已手動更新至電腦端！（本場次以手動紀錄為主，不會產生重複紀錄）', false);
      if (elStatusMsg) {
        elStatusMsg.textContent = `✅ 已手動更新紀錄至電腦端：${distanceKm.toFixed(2)} km · ${formatTime(elapsedSec)} · ${Math.round(caloriesKcal)} kcal`;
      }
      setTimeout(() => {
        elManualSyncModal?.classList.add('hidden');
      }, 1100);
    } catch (err) {
      showManualSyncFeedback(`❌ 手動更新失敗：${err.message}`, true);
    } finally {
      elBtnConfirmManualSync.disabled = false;
      elBtnConfirmManualSync.textContent = origText;
    }
  });
}

elBtnTap.addEventListener('click', () => {
  metronome.unlock();
  const now = Date.now();
  detector.registerStep(now);
  sendTelemetry(now);
});

elBtnSim.addEventListener('click', () => {
  metronome.unlock();
  state.isSimulating = !state.isSimulating;
  elBtnSim.classList.toggle('active', state.isSimulating);
  elBtnSim.textContent = state.isSimulating ? '⏹ 停止模擬' : '🧪 模擬慢跑';

  if (state.isSimulating) {
    // 140 SPM = 1 step every ~428ms
    state.simTimer = setInterval(() => {
      const now = Date.now();
      detector.registerStep(now);
      sendTelemetry(now);
    }, 428);
  } else {
    clearInterval(state.simTimer);
    state.simTimer = null;
  }
});

elBtnReset.addEventListener('click', () => resetSession(true));

if (elRunnerNameInput) {
  let nameSendTimer = null;
  const syncName = () => {
    const clean = elRunnerNameInput.value.trim().slice(0, 16);
    state.runnerName = clean;
    try {
      localStorage.setItem(RUNNER_NAME_STORAGE_KEY, clean);
    } catch {
      // Ignore storage error
    }
    if (state.ws?.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'set_name', name: clean }));
    }
  };
  elRunnerNameInput.addEventListener('input', () => {
    clearTimeout(nameSendTimer);
    nameSendTimer = setTimeout(syncName, 220);
  });
  elRunnerNameInput.addEventListener('change', () => {
    clearTimeout(nameSendTimer);
    syncName();
  });
}

if (elBtnMusicPrev) {
  elBtnMusicPrev.addEventListener('click', () => {
    sendMusicCommand('music_prev');
  });
}

if (elBtnMusicNext) {
  elBtnMusicNext.addEventListener('click', () => {
    sendMusicCommand('music_next');
  });
}

if (elBtnMusicToggle) {
  elBtnMusicToggle.addEventListener('click', () => {
    state.ytMusicEnabled = !state.ytMusicEnabled;
    updatePhoneMusicUI();
    sendMusicCommand('music_toggle', { enabled: state.ytMusicEnabled });
    persistPhoneSettings({ ytMusicEnabled: state.ytMusicEnabled }, true);
  });
}

elBtnBeat.addEventListener('click', () => {
  metronome.setEnabled(!metronome.enabled);
  if (metronome.enabled) {
    metronome.playPreview();
  }
  updateMetronomeUI();
  metronome.sync(detector.getCadence(Date.now()) > 0, true);
  broadcastPacerSync();
  persistPhoneSettings({ beatEnabled: metronome.enabled }, true);
});

elBtnSpmMinus.addEventListener('click', () => {
  metronome.setTargetSpm(metronome.targetSpm - 5);
  updateMetronomeUI();
  broadcastPacerSync();
  persistPhoneSettings({ targetSpm: metronome.targetSpm }, true);
});

elBtnSpmPlus.addEventListener('click', () => {
  metronome.setTargetSpm(metronome.targetSpm + 5);
  updateMetronomeUI();
  broadcastPacerSync();
  persistPhoneSettings({ targetSpm: metronome.targetSpm }, true);
});

elSoundStyleRow.addEventListener('click', (e) => {
  const btn = e.target.closest('.sound-style-btn');
  if (!btn) return;
  const style = btn.dataset.style;
  metronome.setSoundStyle(style);
  updateSoundStyleUI(style);
  metronome.playPreview();
  persistPhoneSettings({ soundStyle: style }, true);
});

const cachedPhoneSettings = readLocalSettings();
if (cachedPhoneSettings) {
  applySavedPhoneSettings(cachedPhoneSettings);
}
updateMetronomeUI();
fetchPhoneSettings();

// Periodic telemetry heartbeat (ensures cadence decays smoothly to 0 when runner stops)
setInterval(() => {
  sendTelemetry(Date.now());
}, 450);

connectWebSocket();
