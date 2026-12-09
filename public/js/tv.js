import {
  PRESET_ROUTES,
  extractYouTubeId,
  parseTags,
  pickNextRandomRoute,
  parseYouTubeMusicSource,
} from './routes.js';
import { SpeedMapper } from './speed-mapper.js';
import { VirtualPacer } from './pacer.js';
import { ActiveTimer } from './step-detector.js';
import { MilestoneTracker, formatReportDuration } from './run-session.js';
import { CalorieEstimator, RunRecordScheduler, getLocalDateKey, buildAiCoachPrompt } from './run-history.js';
import {
  DEFAULT_USER_SETTINGS,
  sanitizeUserSettings,
  readLocalSettings,
  writeLocalSettings,
} from './user-settings.js';

const mapper = new SpeedMapper({ hysteresisSpm: 6, fixedRate: 1.0 });
const pacer = new VirtualPacer({ enabled: true, targetSpm: 150, strideLengthM: 0.72 });
const simActiveTimer = new ActiveTimer();
const milestones = new MilestoneTracker(0);
const calories = new CalorieEstimator(65);
const recordScheduler = new RunRecordScheduler();

const state = {
  unlocked: false,
  playerReady: false,
  player: null,
  musicPlayerReady: false,
  musicPlayer: null,
  ytMusicUrl: '',
  ytMusicSource: null,
  ytMusicEnabled: true,
  ytMusicVolume: 80,
  musicPlayingNow: false,
  musicList: [],
  roster: [],
  presetRoutes: PRESET_ROUTES.map((r) => ({ ...r })),
  currentRoute: PRESET_ROUTES[0],
  phoneCount: 0,
  isSimulating: false,
  simTimer: null,
  simSteps: 0,
  simStartMs: 0,
  simSpm: 138,
  muted: false,
  lastAppliedRate: 1.0,
  ws: null,
  pacerBeatEnabled: false,
  lastTelemetry: { steps: 0, spm: 0, distanceM: 0, elapsedSec: 0 },
  savedRoutes: [],
  activeTagFilter: 'ALL',
  sessionPhase: 'idle', // 'idle' | 'countdown' | 'active'
  countdownTimer: null,
  countdownGoTimeout: null,
  reportTimeout: null,
  celebrationTimeout: null,
  celebrationRaf: null,
  lastRawSpm: 0,
  sfxAudioCtx: null,
  strideLengthM: 0.72,
  weightKg: 65,
  activeDateKey: getLocalDateKey(),
  historyFilterDate: getLocalDateKey(),
  lastHistoryRecords: [],
  lastHistorySummary: null,
  lastPacerGapM: 0,
  pacerGender: 'female',
  selectedNicIp: '',
  qrRequestSeq: 0,
};

// DOM Elements
const elTopBar = document.getElementById('top-bar');
const elRouteTitle = document.getElementById('current-route-title');
const elRouteSub = document.getElementById('current-route-sub');
const elPhonePill = document.getElementById('phone-status-pill');
const elPhoneText = document.getElementById('phone-status-text');
const elStartCard = document.getElementById('start-card');
const elPauseBanner = document.getElementById('pause-banner');
const elErrorBanner = document.getElementById('error-banner');
const elErrorText = document.getElementById('error-text');

const elHudSpm = document.getElementById('hud-spm');
const elHudZone = document.getElementById('hud-zone');
const elHudSteps = document.getElementById('hud-steps');
const elHudDistance = document.getElementById('hud-distance');
const elHudCalories = document.getElementById('hud-calories');
const elHudTime = document.getElementById('hud-time');
const elHudRate = document.getElementById('hud-rate');
const elHudBar = document.getElementById('hud-bar');

const elRunningCorners = document.getElementById('running-corners');
const elMultiRunnerBoard = document.getElementById('multi-runner-board');
const elMultiColLeft = document.getElementById('multi-col-left');
const elMultiColRight = document.getElementById('multi-col-right');
const elCornerSteps = document.getElementById('corner-steps');
const elCornerDistance = document.getElementById('corner-distance');
const elCornerDistanceUnit = document.getElementById('corner-distance-unit');
const elCornerCalories = document.getElementById('corner-calories');
const elCornerTime = document.getElementById('corner-time');
const elCornerPacerCard = document.getElementById('corner-pacer-card');
const elCornerPacerMain = document.getElementById('corner-pacer-main');
const elCornerPacerGap = document.getElementById('corner-pacer-gap');
const elCornerPacerStatus = document.getElementById('corner-pacer-status');

const elGoalSelect = document.getElementById('goal-select');
const elStrideSelect = document.getElementById('stride-select');
const elWeightSelect = document.getElementById('weight-select');
const elCountdownOverlay = document.getElementById('countdown-overlay');
const elCountdownNumber = document.getElementById('countdown-number');
const elCountdownSub = document.getElementById('countdown-sub');
const elCelebrationCard = document.getElementById('celebration-card');
const elCelebrationSub = document.getElementById('celebration-sub');
const elCelebrationCanvas = document.getElementById('celebration-canvas');
const elReportCard = document.getElementById('progress-report-card');
const elReportKm = document.getElementById('report-km');
const elReportTime = document.getElementById('report-time');
const elReportPace = document.getElementById('report-pace');
const elReportCalories = document.getElementById('report-calories');
const elReportSavedBadge = document.getElementById('report-saved-badge');

const elBtnHistory = document.getElementById('btn-history');
const elHistoryModal = document.getElementById('history-modal');
const elBtnCloseHistory = document.getElementById('btn-close-history');
const elBtnRefreshHistory = document.getElementById('btn-refresh-history');
const elBtnClearHistory = document.getElementById('btn-clear-history');
const elHistoryDateInput = document.getElementById('history-date-input');
const elBtnHistoryToday = document.getElementById('btn-history-today');
const elBtnHistoryAll = document.getElementById('btn-history-all');
const elHistoryDateChips = document.getElementById('history-date-chips');
const elBtnExportHistoryCsv = document.getElementById('btn-export-history-csv');
const elBtnCopyAiPrompt = document.getElementById('btn-copy-ai-prompt');
const elBtnRunAiAnalysis = document.getElementById('btn-run-ai-analysis');
const elBtnOpenAiSettings = document.getElementById('btn-open-ai-settings');
const elAiReportPanel = document.getElementById('ai-report-panel');
const elAiReportMeta = document.getElementById('ai-report-meta');
const elAiReportBody = document.getElementById('ai-report-body');
const elBtnCopyAiReport = document.getElementById('btn-copy-ai-report');
const elBtnCloseAiReport = document.getElementById('btn-close-ai-report');

const elAiSettingsModal = document.getElementById('ai-settings-modal');
const elBtnCloseAiSettings = document.getElementById('btn-close-ai-settings');
const elAiKeyStatusBadge = document.getElementById('ai-key-status-badge');
const elAiGeminiKeyInput = document.getElementById('ai-gemini-key-input');
const elBtnClearGeminiKey = document.getElementById('btn-clear-gemini-key');
const elAiGeminiModelSelect = document.getElementById('ai-gemini-model-select');
const elAiScheduleNext = document.getElementById('ai-schedule-next');
const elAiWeeklyEnabled = document.getElementById('ai-weekly-enabled');
const elAiSendToSelf = document.getElementById('ai-send-to-self');
const elAiRecipientRow = document.getElementById('ai-recipient-row');
const elAiRecipientEmail = document.getElementById('ai-recipient-email');
const elAiSmtpUser = document.getElementById('ai-smtp-user');
const elAiSmtpPass = document.getElementById('ai-smtp-pass');
const elAiWeeklyLastStatus = document.getElementById('ai-weekly-last-status');
const elAiSettingsFeedback = document.getElementById('ai-settings-feedback');
const elBtnSaveAiSettings = document.getElementById('btn-save-ai-settings');
const elBtnSendWeeklyTest = document.getElementById('btn-send-weekly-test');

const elHistoryList = document.getElementById('history-list');
const elHistTotalRuns = document.getElementById('hist-total-runs');
const elHistTotalKm = document.getElementById('hist-total-km');
const elHistTotalTime = document.getElementById('hist-total-time');
const elHistTotalKcal = document.getElementById('hist-total-kcal');

const elRouteDrawer = document.getElementById('route-drawer');
const elRouteList = document.getElementById('route-list');
const elBtnResetPresets = document.getElementById('btn-reset-presets');
const elSavedRouteList = document.getElementById('saved-route-list');
const elSavedTagFilters = document.getElementById('saved-tag-filters');
const elCustomInput = document.getElementById('custom-yt-input');
const elCustomTitle = document.getElementById('custom-yt-title');
const elCustomTags = document.getElementById('custom-yt-tags');
const elQuickTags = document.getElementById('quick-tags');
const elQrModal = document.getElementById('qr-modal');
const elQrImg = document.getElementById('qr-image');
const elQrUrl = document.getElementById('qr-url');
const elNicSelect = document.getElementById('nic-select');
const elBtnSim = document.getElementById('btn-sim');
const elBtnMute = document.getElementById('btn-mute');
const elBtnMusicTop = document.getElementById('btn-music');
const elBtnMusicToggle = document.getElementById('btn-music-toggle');
const elMusicModal = document.getElementById('music-modal');
const elYtMusicStatus = document.getElementById('yt-music-status');
const elYtMusicUrlInput = document.getElementById('yt-music-url-input');
const elYtMusicTitleInput = document.getElementById('yt-music-title-input');
const elBtnSaveMusicItem = document.getElementById('btn-save-music-item');
const elBtnSaveMusicUrl = document.getElementById('btn-save-music-url');
const elYtMusicList = document.getElementById('yt-music-list');
const elYtMusicListCount = document.getElementById('yt-music-list-count');
const elBtnMusicModalToggle = document.getElementById('btn-music-modal-toggle');
const elBtnMusicPrev = document.getElementById('btn-music-prev');
const elBtnMusicNext = document.getElementById('btn-music-next');
const elYtMusicVolume = document.getElementById('yt-music-volume');
const elYtMusicVolumeVal = document.getElementById('yt-music-volume-val');

const elBtnPacer = document.getElementById('btn-pacer');
const elPacerPanel = document.getElementById('pacer-panel');
const elPacerAvatar = document.getElementById('pacer-avatar');
const elPacerGapBadge = document.getElementById('pacer-gap-badge');
const elPacerCoachTip = document.getElementById('pacer-coach-tip');
const elPacerTargetSpm = document.getElementById('pacer-target-spm');
const elBtnPacerGender = document.getElementById('btn-pacer-gender');
const elBtnPacerMinus = document.getElementById('btn-pacer-minus');
const elBtnPacerPlus = document.getElementById('btn-pacer-plus');
const elBtnPacerBeat = document.getElementById('btn-pacer-beat');
const elPacerMarkerUser = document.getElementById('pacer-marker-user');

function applyStrideLength(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0.3 || num > 1.8) return;
  state.strideLengthM = num;
  pacer.strideLengthM = num;
  const formatted = num.toFixed(2);
  let hasOption = Array.from(elStrideSelect.options).some((opt) => Number(opt.value).toFixed(2) === formatted);
  if (!hasOption) {
    const opt = document.createElement('option');
    opt.value = formatted;
    opt.textContent = `📏 步幅：${formatted} m`;
    elStrideSelect.appendChild(opt);
  }
  elStrideSelect.value = formatted;
}

function applyWeightKg(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 30 || num > 200) return;
  const clean = Math.round(num * 10) / 10;
  state.weightKg = clean;
  calories.setWeightKg(clean);
  if (!elWeightSelect) return;
  const formatted = Number.isInteger(clean) ? String(clean) : clean.toFixed(1);
  const hasOption = Array.from(elWeightSelect.options).some((opt) => Number(opt.value) === clean);
  if (!hasOption) {
    const opt = document.createElement('option');
    opt.value = formatted;
    opt.textContent = `⚖️ 體重：${formatted} kg`;
    elWeightSelect.appendChild(opt);
  }
  elWeightSelect.value = formatted;
}

function sendPacerSyncToPhone() {
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(
      JSON.stringify({
        type: 'command',
        action: 'pacer_sync',
        targetSpm: pacer.targetSpm,
        beatEnabled: state.pacerBeatEnabled,
        strideLengthM: state.strideLengthM,
        weightKg: state.weightKg,
      })
    );
  }
}

function syncPacerMetronome(isRunning) {
  const beatMs = Math.round(60000 / pacer.targetSpm);
  elPacerAvatar.style.setProperty('--pacer-beat-ms', `${beatMs}ms`);
  elPacerAvatar.classList.toggle('running', pacer.enabled && isRunning);
}

function renderPacer(telemetry) {
  const snap = pacer.update(telemetry);
  state.lastPacerGapM = snap.gapM;
  elPacerTargetSpm.textContent = String(snap.targetSpm);
  elPacerGapBadge.textContent = snap.gapText;
  elPacerGapBadge.className = `pacer-gap-badge ${snap.status}`;
  elPacerCoachTip.textContent = snap.coachTip;
  elPacerMarkerUser.style.left = `${snap.userTrackPercent.toFixed(1)}%`;

  // Sync bottom-right corner circle for pacer distance (no minus sign; icon position shows relative placement)
  const absGap = Math.abs(Math.round(snap.gapM));
  elCornerPacerGap.textContent = `${absGap}m`;

  let posClass = 'pos-left';
  let statusLabel = '並駕齊驅';
  if (snap.status === 'behind') {
    // Pacer is ahead of the user -> runner icon above the number
    posClass = 'pos-top';
    statusLabel = '領跑員在前';
  } else if (snap.status === 'ahead') {
    // Pacer is behind the user -> runner icon below the number
    posClass = 'pos-bottom';
    statusLabel = '領跑員在後';
  }
  elCornerPacerMain.className = `pacer-circle-main ${posClass}`;
  elCornerPacerStatus.textContent = statusLabel;
  elCornerPacerCard.className = `corner-circle corner-br metric-pacer ${snap.status}`;
  elCornerPacerCard.classList.toggle('hidden', !pacer.enabled);

  syncPacerMetronome(telemetry.spm > 0);
}

function isMultiRunnerMode() {
  return Array.isArray(state.roster) && state.roster.length >= 2;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildRunnerCardHtml(runner) {
  const distKm = ((Number(runner.distanceM) || 0) / 1000).toFixed(2);
  const timeStr = formatTime(runner.elapsedSec || 0);
  const pacerBadge = runner.isPacer ? '<span class="runner-pacer-tag">👑 領跑員</span>' : '';
  return `
    <div class="runner-card" style="--runner-color: ${runner.color};">
      <div class="runner-card-head">
        <div class="runner-card-name">
          <span class="runner-card-dot"></span>
          <span>${escapeHtml(runner.name)}</span>
        </div>
        ${pacerBadge}
      </div>
      <div class="runner-card-metrics">
        <div class="runner-metric">
          <span class="runner-metric-label">距離</span>
          <span class="runner-metric-val">${distKm}<small>km</small></span>
        </div>
        <div class="runner-metric">
          <span class="runner-metric-label">時間</span>
          <span class="runner-metric-val">${timeStr}</span>
        </div>
        <div class="runner-metric full-span">
          <span class="runner-metric-label">與領跑員距離</span>
          <span class="runner-gap-val ${runner.gapState}">${escapeHtml(runner.gapText)}</span>
        </div>
      </div>
    </div>
  `;
}

function renderMultiRunnerBoard() {
  if (!elMultiRunnerBoard || !elMultiColLeft || !elMultiColRight) return;
  const multi = isMultiRunnerMode();
  elMultiRunnerBoard.classList.toggle('hidden', !multi);
  if (!multi) {
    elMultiColLeft.innerHTML = '';
    elMultiColRight.innerHTML = '';
    return;
  }

  const leftRunners = state.roster.slice(0, 3);
  const rightRunners = state.roster.slice(3, 6);
  elMultiColLeft.innerHTML = leftRunners.map(buildRunnerCardHtml).join('');
  elMultiColRight.innerHTML = rightRunners.map(buildRunnerCardHtml).join('');
}

function setRunningDisplayMode(isRunning) {
  const multi = isMultiRunnerMode();
  elHudBar.classList.toggle('hidden', isRunning);
  elPacerPanel.classList.toggle('hidden', multi || isRunning || !pacer.enabled);
  elRunningCorners.classList.toggle('hidden', multi || !isRunning);
  renderMultiRunnerBoard();
}

function updateGoalUnitDisplay() {
  elCornerDistanceUnit.textContent = milestones.goalKm > 0 ? `km / ${milestones.goalKm}km` : 'km';
}

function getCurrentSettingsSnapshot() {
  return sanitizeUserSettings({
    strideLengthM: state.strideLengthM,
    weightKg: state.weightKg,
    targetSpm: pacer.targetSpm,
    beatEnabled: state.pacerBeatEnabled,
    goalKm: milestones.goalKm,
    pacerEnabled: pacer.enabled,
    pacerGender: state.pacerGender,
    muted: state.muted,
    ytMusicUrl: state.ytMusicUrl,
    ytMusicEnabled: state.ytMusicEnabled,
    ytMusicVolume: state.ytMusicVolume,
  });
}

function persistUserSettings(partial = {}) {
  const merged = sanitizeUserSettings(partial, {
    ...(readLocalSettings() || DEFAULT_USER_SETTINGS),
    ...getCurrentSettingsSnapshot(),
  });
  writeLocalSettings(merged);
  fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(partial),
  }).catch(() => {});
}

function applySavedSettings(rawSettings) {
  const s = sanitizeUserSettings(rawSettings, DEFAULT_USER_SETTINGS);

  applyStrideLength(s.strideLengthM);
  applyWeightKg(s.weightKg);
  pacer.setTargetSpm(s.targetSpm);

  state.pacerBeatEnabled = Boolean(s.beatEnabled);
  elBtnPacerBeat.classList.toggle('active', state.pacerBeatEnabled);
  elBtnPacerBeat.textContent = state.pacerBeatEnabled ? '🔔 節拍' : '🔕 節拍';

  milestones.setGoalKm(s.goalKm);
  const goalStr = String(s.goalKm);
  if (Array.from(elGoalSelect.options).some((o) => o.value === goalStr)) {
    elGoalSelect.value = goalStr;
  }
  updateGoalUnitDisplay();

  pacer.setEnabled(Boolean(s.pacerEnabled));
  elCornerPacerCard.classList.toggle('hidden', !pacer.enabled);
  elBtnPacer.classList.toggle('active', pacer.enabled);
  const isRunning = state.unlocked && state.lastTelemetry.spm > 0;
  setRunningDisplayMode(isRunning);

  state.pacerGender = s.pacerGender === 'male' ? 'male' : 'female';
  const isMale = state.pacerGender === 'male';
  elBtnPacerGender.textContent = isMale ? '👨 男領跑員' : '👩 女領跑員';
  elPacerAvatar.textContent = isMale ? '🏃‍♂️' : '🏃‍♀️';

  state.muted = Boolean(s.muted);
  if (state.muted) {
    if (state.playerReady && state.player) state.player.mute();
    elBtnMute.textContent = '🔇';
  } else {
    if (state.playerReady && state.player) state.player.unMute();
    elBtnMute.textContent = '🔊';
  }

  state.ytMusicEnabled = Boolean(s.ytMusicEnabled);
  state.ytMusicVolume = Number(s.ytMusicVolume ?? 80);
  if (elYtMusicVolume) elYtMusicVolume.value = String(state.ytMusicVolume);
  if (elYtMusicVolumeVal) elYtMusicVolumeVal.textContent = `${state.ytMusicVolume}%`;
  if (s.ytMusicUrl && (s.ytMusicUrl !== state.ytMusicUrl || !state.ytMusicSource)) {
    state.ytMusicUrl = s.ytMusicUrl;
    if (elYtMusicUrlInput) elYtMusicUrlInput.value = s.ytMusicUrl;
    applyYouTubeMusicUrl(s.ytMusicUrl, { persist: false });
  }
  renderMusicUiState();

  renderPacer(state.lastTelemetry);
  syncPacerMetronome(state.lastTelemetry.spm > 0, true);
}

async function fetchUserSettings() {
  try {
    const res = await fetch('/api/settings');
    if (!res.ok) return;
    const data = await res.json();
    if (data?.settings) {
      applySavedSettings(data.settings);
      writeLocalSettings(data.settings);
      if (state.phoneCount > 0) {
        sendPacerSyncToPhone();
      }
    }
  } catch {
    // Ignore transient errors
  }
}

function hideProgressReport() {
  clearTimeout(state.reportTimeout);
  state.reportTimeout = null;
  elReportCard.classList.add('hidden');
}

function showProgressReport(report) {
  if (!report) return;
  clearTimeout(state.reportTimeout);
  elReportKm.textContent = `${report.completedKm} km`;
  elReportTime.textContent = report.durationText;
  elReportPace.textContent = report.paceText;
  const kcal = report.caloriesKcal !== undefined ? report.caloriesKcal : calories.getRoundedKcal();
  if (elReportCalories) {
    elReportCalories.textContent = `${kcal} kcal`;
  }
  if (elReportSavedBadge) {
    elReportSavedBadge.textContent = report.savedLabel || '💾 已自動記錄至跑步紀錄';
  }
  elReportCard.classList.remove('hidden');
  state.reportTimeout = setTimeout(() => {
    elReportCard.classList.add('hidden');
    state.reportTimeout = null;
  }, 10000);
}

function stopCelebration() {
  clearTimeout(state.celebrationTimeout);
  state.celebrationTimeout = null;
  if (state.celebrationRaf) {
    cancelAnimationFrame(state.celebrationRaf);
    state.celebrationRaf = null;
  }
  elCelebrationCard.classList.add('hidden');
  elCelebrationCanvas.classList.add('hidden');
}

function runFireworksAndConfetti(durationMs) {
  const canvas = elCelebrationCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.classList.remove('hidden');

  const colors = ['#fde047', '#38bdf8', '#4ade80', '#f472b6', '#fb923c', '#c084fc', '#ffffff'];
  const confetti = Array.from({ length: 120 }, () => ({
    x: Math.random() * canvas.width,
    y: -20 - Math.random() * canvas.height * 0.6,
    w: 7 + Math.random() * 7,
    h: 12 + Math.random() * 10,
    vx: (Math.random() - 0.5) * 3.2,
    vy: 2.5 + Math.random() * 3.8,
    rot: Math.random() * Math.PI * 2,
    vrot: (Math.random() - 0.5) * 0.22,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));

  const sparks = [];
  function spawnFireworkBurst() {
    const cx = canvas.width * (0.18 + Math.random() * 0.64);
    const cy = canvas.height * (0.15 + Math.random() * 0.42);
    const baseColor = colors[Math.floor(Math.random() * colors.length)];
    for (let i = 0; i < 42; i++) {
      const angle = (Math.PI * 2 * i) / 42 + (Math.random() - 0.5) * 0.12;
      const speed = 2.2 + Math.random() * 5.2;
      sparks.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        alpha: 1,
        decay: 0.014 + Math.random() * 0.012,
        color: i % 3 === 0 ? '#ffffff' : baseColor,
        size: 2.2 + Math.random() * 2.4,
      });
    }
  }

  const startMs = performance.now();
  let lastBurstMs = 0;
  spawnFireworkBurst();
  spawnFireworkBurst();

  function frame(now) {
    const elapsed = now - startMs;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (elapsed - lastBurstMs > 620 && elapsed < durationMs - 700) {
      spawnFireworkBurst();
      lastBurstMs = elapsed;
    }

    // Draw fireworks sparks
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.x += s.vx;
      s.y += s.vy;
      s.vy += 0.065;
      s.vx *= 0.985;
      s.alpha -= s.decay;
      if (s.alpha <= 0) {
        sparks.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.max(0, s.alpha);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw falling confetti ribbons
    ctx.globalAlpha = 0.95;
    for (const c of confetti) {
      c.x += c.vx;
      c.y += c.vy;
      c.rot += c.vrot;
      if (c.y > canvas.height + 24) {
        c.y = -20;
        c.x = Math.random() * canvas.width;
      }
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    if (elapsed < durationMs) {
      state.celebrationRaf = requestAnimationFrame(frame);
    } else {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.classList.add('hidden');
      state.celebrationRaf = null;
    }
  }

  state.celebrationRaf = requestAnimationFrame(frame);
}

function triggerGoalCelebration(report) {
  hideProgressReport();
  stopCelebration();

  const kcal = report.caloriesKcal !== undefined ? report.caloriesKcal : calories.getRoundedKcal();
  elCelebrationSub.textContent = `已完成本次目標 ${report.completedKm} km · 消耗 ${kcal} kcal（已自動記錄），影片將繼續播放！`;
  elCelebrationCard.classList.remove('hidden');

  const celebMs = 5500;
  runFireworksAndConfetti(celebMs);

  state.celebrationTimeout = setTimeout(() => {
    stopCelebration();
    showProgressReport(report);
  }, celebMs);
}

function cancelCountdown() {
  clearInterval(state.countdownTimer);
  state.countdownTimer = null;
  clearTimeout(state.countdownGoTimeout);
  state.countdownGoTimeout = null;
  elCountdownOverlay.classList.add('hidden');
  elCountdownOverlay.classList.remove('go-mode');
  if (state.playerReady && state.player && !state.muted) {
    state.player.unMute();
  }
  syncYouTubeMusicPlayback(false);
}

function renderCountdownTick(text, subText, isGo = false) {
  elCountdownOverlay.classList.remove('hidden');
  elCountdownOverlay.classList.toggle('go-mode', isGo);
  elCountdownNumber.textContent = text;
  elCountdownSub.textContent = subText;
  // Restart pop animation cleanly on each number
  elCountdownNumber.style.animation = 'none';
  void elCountdownNumber.offsetWidth;
  elCountdownNumber.style.animation = '';
}

function ensureSfxAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!state.sfxAudioCtx) {
    state.sfxAudioCtx = new AudioCtx();
  }
  if (state.sfxAudioCtx.state === 'suspended') {
    state.sfxAudioCtx.resume().catch(() => {});
  }
  return state.sfxAudioCtx;
}

function playCountdownBeep(remainingSec, isGo = false) {
  try {
    const ctx = ensureSfxAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime + 0.01;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (isGo) {
      // Bright race-start chime on "開始！"
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1046.5, now); // C6
      osc.frequency.setValueAtTime(1318.5, now + 0.09); // E6
      gain.gain.setValueAtTime(0.42, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.36);
    } else {
      // Clear countdown tick every second (slightly higher pitch for final 3-2-1)
      osc.type = 'sine';
      const freq = remainingSec <= 3 ? 880 : 660;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.16);
    }
  } catch {
    // Ignore audio autoplay errors
  }
}

function startRunCountdown() {
  if (state.sessionPhase !== 'idle') return;
  state.sessionPhase = 'countdown';
  elPauseBanner.classList.add('hidden');
  elTopBar.classList.add('dimmed');

  // Play video muted during the 10-second warmup countdown (music waits until GO)
  syncYouTubeMusicPlayback(false);
  if (state.playerReady && state.player) {
    state.player.mute();
    state.player.playVideo();
  }

  let remaining = 10;
  renderCountdownTick(String(remaining), '準備起跑！倒數結束後開始計步與計時', false);
  playCountdownBeep(remaining, false);

  state.countdownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining > 0) {
      renderCountdownTick(String(remaining), '準備起跑！倒數結束後開始計步與計時', false);
      playCountdownBeep(remaining, false);
      return;
    }

    clearInterval(state.countdownTimer);
    state.countdownTimer = null;

    // Show "開始！" card, restore 4K video audio unless muted or music is playing, and activate counting
    renderCountdownTick('開始！', '正式開跑，計步、計時與領跑員同步啟動', true);
    playCountdownBeep(0, true);
    syncVideoMuteWithMusic();
    state.sessionPhase = 'active';
    state.simSteps = 0;
    simActiveTimer.reset();
    if (state.isSimulating) {
      simActiveTimer.tick(true, Date.now());
    }
    mapper.reset();
    pacer.reset();
    milestones.reset();
    calories.reset();
    recordScheduler.reset(Date.now());

    // Ask phone to zero out warmup steps so phone & TV start at exact 0 together
    if (state.ws?.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'command', action: 'reset' }));
    }
    syncSessionMetaToServer(true);

    // Immediately kick off playback if user is already moving
    if (state.lastRawSpm > 0 || state.isSimulating) {
      applyTelemetry({
        steps: 0,
        spm: state.lastRawSpm || 135,
        distanceM: 0,
        elapsedSec: 0,
        isMoving: true,
      });
    }

    state.countdownGoTimeout = setTimeout(() => {
      elCountdownOverlay.classList.add('hidden');
      elCountdownOverlay.classList.remove('go-mode');
      state.countdownGoTimeout = null;
    }, 1200);
  }, 1000);
}

function playNextRandomRoute() {
  const nextRoute = pickNextRandomRoute(state.savedRoutes, state.presetRoutes, state.currentRoute?.videoId || '');
  if (!nextRoute) return;
  loadRoute(nextRoute, { autoPlay: true });
}

function formatTime(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function updateConnectionBadge() {
  if (state.isSimulating) {
    elPhonePill.className = 'status-pill sim';
    elPhoneText.textContent = '模擬跑步中';
    return;
  }
  if (state.phoneCount > 0) {
    elPhonePill.className = 'status-pill online';
    elPhoneText.textContent =
      state.phoneCount >= 2 ? `多人同跑 (${state.phoneCount}/6 人)` : `手機已連線 (1 人)`;
  } else {
    elPhonePill.className = 'status-pill offline';
    elPhoneText.textContent = '等待手機連線';
  }
}

function renderSavedRoutes() {
  const allTags = [...new Set(state.savedRoutes.flatMap((r) => r.tags || []))];
  if (state.activeTagFilter !== 'ALL' && !allTags.includes(state.activeTagFilter)) {
    state.activeTagFilter = 'ALL';
  }

  // Render tag filter pills
  elSavedTagFilters.innerHTML = '';
  if (allTags.length > 0) {
    const filterOptions = ['ALL', ...allTags];
    for (const tag of filterOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tag-filter-btn ${state.activeTagFilter === tag ? 'active' : ''}`;
      btn.textContent = tag === 'ALL' ? '全部' : `#${tag}`;
      btn.addEventListener('click', () => {
        state.activeTagFilter = tag;
        renderSavedRoutes();
      });
      elSavedTagFilters.appendChild(btn);
    }
  }

  // Render saved route cards
  elSavedRouteList.innerHTML = '';
  const visibleRoutes =
    state.activeTagFilter === 'ALL'
      ? state.savedRoutes
      : state.savedRoutes.filter((r) => (r.tags || []).includes(state.activeTagFilter));

  if (visibleRoutes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'saved-empty-hint';
    empty.textContent =
      state.savedRoutes.length === 0
        ? '尚未收藏任何影片。在上方貼上 YouTube 網址與標籤，點「⭐ 儲存並播放」即可加入收藏！'
        : `目前沒有包含「#${state.activeTagFilter}」標籤的收藏影片。`;
    elSavedRouteList.appendChild(empty);
    return;
  }

  for (const route of visibleRoutes) {
    const card = document.createElement('div');
    card.className = `route-card ${state.currentRoute.videoId === route.videoId ? 'active' : ''}`;
    card.setAttribute('role', 'button');
    card.tabIndex = 0;

    const top = document.createElement('div');
    top.className = 'route-card-top';

    const titleEl = document.createElement('span');
    titleEl.className = 'route-card-city';
    titleEl.textContent = route.city;

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'route-card-delete';
    delBtn.title = '刪除此收藏';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteSavedRoute(route.id);
    });

    top.appendChild(titleEl);
    top.appendChild(delBtn);
    card.appendChild(top);

    const tagsRow = document.createElement('div');
    tagsRow.className = 'route-tags-row';
    const tags = Array.isArray(route.tags) && route.tags.length > 0 ? route.tags : [route.tag || '自訂收藏'];
    for (const t of tags) {
      const pill = document.createElement('span');
      pill.className = 'route-card-tag';
      pill.textContent = `#${t}`;
      tagsRow.appendChild(pill);
    }
    card.appendChild(tagsRow);

    const selectRoute = () => {
      loadRoute(route);
      elRouteDrawer.classList.add('hidden');
    };
    card.addEventListener('click', selectRoute);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectRoute();
      }
    });

    elSavedRouteList.appendChild(card);
  }
}

async function fetchSavedRoutes() {
  try {
    const res = await fetch('/api/routes');
    if (!res.ok) return;
    const data = await res.json();
    state.savedRoutes = Array.isArray(data.routes) ? data.routes : [];
    renderSavedRoutes();
  } catch {
    // Ignore transient fetch errors
  }
}

async function saveCustomRoute(url, title, tagsText) {
  const res = await fetch('/api/routes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, title, tags: parseTags(tagsText) }),
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(
      res.status === 404
        ? '伺服器尚未重新啟動以載入收藏功能，請重啟伺服器後再試。'
        : `伺服器回應異常 (${res.status})：${text}`
    );
  }
  if (!res.ok) {
    throw new Error(data.error || '儲存失敗');
  }
  state.savedRoutes = Array.isArray(data.routes) ? data.routes : state.savedRoutes;
  renderSavedRoutes();
  return data.route;
}

async function deleteSavedRoute(id) {
  try {
    const res = await fetch(`/api/routes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    state.savedRoutes = Array.isArray(data.routes) ? data.routes : [];
    renderSavedRoutes();
  } catch {
    // Ignore transient errors
  }
}

async function fetchPresetRoutes() {
  try {
    const res = await fetch('/api/preset-routes');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.routes)) {
      state.presetRoutes = data.routes;
      renderRouteList();
      // If current route was deleted before reload, switch to first available route
      const allAvailable = [...state.presetRoutes, ...state.savedRoutes];
      if (
        allAvailable.length > 0 &&
        (!state.currentRoute || !allAvailable.some((r) => r.videoId === state.currentRoute.videoId))
      ) {
        loadRoute(allAvailable[0]);
      }
    }
  } catch {
    // Ignore transient fetch errors
  }
}

async function deletePresetRoute(id) {
  try {
    const res = await fetch(`/api/preset-routes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    state.presetRoutes = Array.isArray(data.routes) ? data.routes : [];
    renderRouteList();
  } catch {
    // Ignore transient errors
  }
}

async function resetPresetRoutes() {
  try {
    const res = await fetch('/api/preset-routes/reset', { method: 'POST' });
    if (!res.ok) return;
    const data = await res.json();
    state.presetRoutes = Array.isArray(data.routes) ? data.routes : PRESET_ROUTES.map((r) => ({ ...r }));
    renderRouteList();
  } catch {
    // Ignore transient errors
  }
}

function renderRouteList() {
  elRouteList.innerHTML = '';
  if (elBtnResetPresets) {
    elBtnResetPresets.classList.toggle('hidden', state.presetRoutes.length >= PRESET_ROUTES.length);
  }

  if (state.presetRoutes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'saved-empty-hint';
    empty.textContent = '預設路線已全部刪除。你可以從上方加入收藏影片，或點「↺ 恢復預設」還原 5 部預設路線。';
    elRouteList.appendChild(empty);
  } else {
    for (const route of state.presetRoutes) {
      const card = document.createElement('div');
      card.className = `route-card ${state.currentRoute?.videoId === route.videoId ? 'active' : ''}`;
      card.setAttribute('role', 'button');
      card.tabIndex = 0;

      const top = document.createElement('div');
      top.className = 'route-card-top';

      const titleEl = document.createElement('span');
      titleEl.className = 'route-card-city';
      titleEl.textContent = route.city;

      const rightWrap = document.createElement('div');
      rightWrap.className = 'route-card-right';

      const tagEl = document.createElement('span');
      tagEl.className = 'route-card-tag';
      tagEl.textContent = route.tag;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'route-card-delete';
      delBtn.title = '刪除此預設路線';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deletePresetRoute(route.id);
      });

      rightWrap.appendChild(tagEl);
      rightWrap.appendChild(delBtn);
      top.appendChild(titleEl);
      top.appendChild(rightWrap);
      card.appendChild(top);

      const descEl = document.createElement('div');
      descEl.className = 'route-card-desc';
      descEl.textContent = route.description || '';
      card.appendChild(descEl);

      const selectRoute = () => {
        loadRoute(route);
        elRouteDrawer.classList.add('hidden');
      };
      card.addEventListener('click', selectRoute);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectRoute();
        }
      });

      elRouteList.appendChild(card);
    }
  }
  renderSavedRoutes();
}

function loadRoute(route, options = {}) {
  if (!route) return;
  state.currentRoute = route;
  elRouteTitle.textContent = route.city;
  elRouteSub.textContent = `${route.country} · ${route.tag}`;
  elErrorBanner.classList.add('hidden');
  renderRouteList();
  syncSessionMetaToServer(false);

  if (state.playerReady && state.player) {
    syncVideoMuteWithMusic();
    const isActuallyRunning =
      state.unlocked && state.sessionPhase === 'active' && (Number(state.lastTelemetry?.spm) || 0) > 0;
    const shouldAutoPlay = Boolean(options.autoPlay && isActuallyRunning) || isActuallyRunning;
    if (shouldAutoPlay) {
      state.player.loadVideoById({ videoId: route.videoId });
    } else {
      state.player.pauseVideo?.();
      state.player.cueVideoById({ videoId: route.videoId });
      if (state.unlocked && state.sessionPhase !== 'active') {
        elPauseBanner.classList.remove('hidden');
      }
    }
  }
}

function applyTelemetry(data) {
  checkDailyRollover();
  const spm = Number(data.spm) || 0;
  state.lastRawSpm = spm;

  // Trigger 10-second start countdown on first detected movement
  if (state.unlocked && state.sessionPhase === 'idle' && spm > 0) {
    startRunCountdown();
    return;
  }

  // While counting down, hold all official metrics at 0 until "開始！"
  if (state.sessionPhase === 'countdown') {
    return;
  }

  const steps = Number(data.steps) || 0;
  const distanceM = Number(data.distanceM) || 0;
  const distanceKm = (distanceM / 1000).toFixed(2);
  const elapsedSec = Number(data.elapsedSec) || 0;

  state.lastTelemetry = { steps, spm, distanceM, elapsedSec };
  renderPacer(state.lastTelemetry);

  if (state.sessionPhase === 'active') {
    calories.update(elapsedSec, spm, state.weightKg);
    const milestoneEvent = milestones.evaluate(distanceM, elapsedSec);
    const saveEvent = recordScheduler.evaluate({ elapsedSec, milestoneEvent });
    if (saveEvent.shouldSave) {
      saveCurrentRunRecord(saveEvent.reason);
    }
    const roundedKcal = calories.getRoundedKcal();
    if (milestoneEvent.goalJustReached) {
      triggerGoalCelebration({
        ...milestoneEvent.report,
        caloriesKcal: roundedKcal,
        savedLabel: `💾 達成 ${milestoneEvent.report.completedKm} km 目標，已自動儲存紀錄`,
      });
    } else if (milestoneEvent.milestoneKm !== null && !state.celebrationTimeout) {
      showProgressReport({
        ...milestoneEvent.report,
        caloriesKcal: roundedKcal,
        savedLabel: `💾 完成 ${milestoneEvent.milestoneKm} km，已自動儲存紀錄`,
      });
    }
  }

  const availableRates =
    state.playerReady && state.player?.getAvailablePlaybackRates
      ? state.player.getAvailablePlaybackRates()
      : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  const decision = mapper.map(spm, availableRates);
  const roundedKcal = calories.getRoundedKcal();

  elHudSpm.textContent = String(spm);
  elHudZone.textContent = decision.label;
  elHudSteps.textContent = steps.toLocaleString();
  elHudDistance.textContent = distanceKm;
  if (elHudCalories) elHudCalories.textContent = String(roundedKcal);
  const formattedTime = formatTime(elapsedSec);
  elHudTime.textContent = formattedTime;
  elHudRate.textContent = decision.shouldPlay ? `${decision.rate.toFixed(2)}x` : '0.00x';

  elCornerSteps.textContent = steps.toLocaleString();
  elCornerDistance.textContent = distanceKm;
  if (elCornerCalories) elCornerCalories.textContent = String(roundedKcal);
  elCornerTime.textContent = formattedTime;

  if (!state.unlocked || !state.playerReady || !state.player) {
    setRunningDisplayMode(false);
    syncYouTubeMusicPlayback(false);
    return;
  }

  // Always sync independent YouTube running music with live movement (play when running, pause when resting)
  syncYouTubeMusicPlayback(decision.shouldPlay);

  const ytState = state.player.getPlayerState ? state.player.getPlayerState() : -1;

  if (decision.shouldPlay) {
    elPauseBanner.classList.add('hidden');
    elTopBar.classList.add('dimmed');
    setRunningDisplayMode(true);

    if (Math.abs(state.lastAppliedRate - decision.rate) > 0.01) {
      state.player.setPlaybackRate(decision.rate);
      state.lastAppliedRate = decision.rate;
    }
    if (ytState !== window.YT?.PlayerState?.PLAYING && ytState !== window.YT?.PlayerState?.BUFFERING) {
      state.player.playVideo();
    }
  } else {
    elPauseBanner.classList.remove('hidden');
    elTopBar.classList.remove('dimmed');
    setRunningDisplayMode(false);
    if (
      ytState === window.YT?.PlayerState?.PLAYING ||
      ytState === window.YT?.PlayerState?.BUFFERING
    ) {
      state.player.pauseVideo();
    }
  }
}

// YouTube IFrame API Loader (avoids race condition with deferred ES module scripts)
function initYouTubePlayer() {
  if (state.player) return;
  const initialYtId = state.currentRoute?.videoId || PRESET_ROUTES[0].videoId;
  state.player = new window.YT.Player('yt-player', {
    width: '100%',
    height: '100%',
    videoId: initialYtId,
    playerVars: {
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      modestbranding: 1,
      rel: 0,
      iv_load_policy: 3,
      playsinline: 1,
      origin: window.location.origin,
    },
    events: {
      onReady: () => {
        state.playerReady = true;
        if (state.currentRoute) {
          elRouteTitle.textContent = state.currentRoute.city;
          elRouteSub.textContent = `${state.currentRoute.country} · ${state.currentRoute.tag}`;
          elErrorBanner.classList.add('hidden');
          if (state.currentRoute.videoId !== initialYtId) {
            state.player.cueVideoById({ videoId: state.currentRoute.videoId });
          }
        }
      },
      onStateChange: (evt) => {
        if (evt.data === window.YT?.PlayerState?.ENDED) {
          playNextRandomRoute();
          return;
        }
        if (evt.data === window.YT?.PlayerState?.PLAYING) {
          const isCountingDown = state.sessionPhase === 'countdown';
          const isActivelyMoving =
            state.unlocked && state.sessionPhase === 'active' && (Number(state.lastTelemetry?.spm) || 0) > 0;
          if (!isCountingDown && !isActivelyMoving) {
            state.player?.pauseVideo?.();
          }
        }
      },
      onError: (evt) => {
        const code = evt.data;
        elErrorText.textContent = `此 YouTube 影片無法播放 (錯誤碼 ${code})，可能不允許外部嵌入。請點右側切換其他路線，或貼上其他 YouTube 網址！`;
        elErrorBanner.classList.remove('hidden');
      },
    },
  });
}

function setMusicStatus(text, isError = false) {
  if (!elYtMusicStatus) return;
  elYtMusicStatus.textContent = text;
  elYtMusicStatus.classList.toggle('error', Boolean(isError));
}

function renderMusicUiState() {
  const enabled = state.ytMusicEnabled;
  const hasSrc = Boolean(state.ytMusicSource);
  if (elBtnMusicToggle) {
    elBtnMusicToggle.textContent = enabled ? '🎵' : '🔇';
    elBtnMusicToggle.classList.toggle('active-music', enabled && hasSrc);
    elBtnMusicToggle.classList.toggle('muted-music', !enabled);
    elBtnMusicToggle.title = enabled
      ? 'YouTube 音樂：開啟（點擊關閉，與 4K 影片原聲獨立）'
      : 'YouTube 音樂：關閉（點擊開啟，與 4K 影片原聲獨立）';
  }
  if (elBtnMusicTop) {
    elBtnMusicTop.classList.toggle('active', enabled && hasSrc);
    elBtnMusicTop.textContent = enabled && hasSrc ? '🎵 音樂中' : '🎵 音樂';
  }
  if (elBtnMusicModalToggle) {
    elBtnMusicModalToggle.textContent = enabled ? '🎵 音樂開關：開啟' : '🔇 音樂開關：關閉';
    elBtnMusicModalToggle.classList.toggle('primary', enabled);
  }
  const isPlaylist = state.ytMusicSource?.type === 'playlist';
  const canStepList = isPlaylist || state.musicList.length > 1;
  if (elBtnMusicPrev) elBtnMusicPrev.disabled = !canStepList;
  if (elBtnMusicNext) elBtnMusicNext.disabled = !canStepList;
  renderMusicList();
}

function getMusicSourceKey(src) {
  if (!src) return '';
  return src.type === 'playlist' ? `playlist:${src.playlistId}` : `video:${src.videoId}`;
}

function renderMusicList() {
  if (!elYtMusicList) return;
  if (elYtMusicListCount) {
    elYtMusicListCount.textContent = `${state.musicList.length} 首`;
  }
  elYtMusicList.innerHTML = '';

  if (state.musicList.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'music-empty-hint';
    empty.textContent = '尚未儲存任何音樂。在上方貼上 YouTube 音樂連結並點「⭐ 儲存至清單並載入」即可加入！';
    elYtMusicList.appendChild(empty);
    return;
  }

  const activeKey = getMusicSourceKey(state.ytMusicSource);

  for (const item of state.musicList) {
    const isActive = Boolean(activeKey && (item.key === activeKey || item.url === state.ytMusicUrl));
    const card = document.createElement('div');
    card.className = `music-item-card ${isActive ? 'active' : ''}`;
    card.setAttribute('role', 'button');
    card.tabIndex = 0;

    const info = document.createElement('div');
    info.className = 'music-item-info';

    const titleEl = document.createElement('div');
    titleEl.className = 'music-item-title';
    titleEl.textContent = item.title;

    const meta = document.createElement('div');
    meta.className = 'music-item-meta';

    const badge = document.createElement('span');
    badge.className = 'music-type-badge';
    badge.textContent = item.type === 'playlist' ? '播放清單' : '單曲影片';

    const idText = document.createElement('span');
    idText.textContent = isActive ? '▶ 目前載入中' : item.videoId || item.playlistId?.slice(0, 12) || '';

    meta.appendChild(badge);
    meta.appendChild(idText);
    info.appendChild(titleEl);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'music-item-actions';

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'music-load-btn';
    loadBtn.textContent = isActive ? '已載入' : '載入';
    loadBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      loadSavedMusicItem(item);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'route-card-delete';
    delBtn.title = '刪除此音樂';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteMusicItem(item.id);
    });

    actions.appendChild(loadBtn);
    actions.appendChild(delBtn);
    card.appendChild(info);
    card.appendChild(actions);

    card.addEventListener('click', () => loadSavedMusicItem(item));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        loadSavedMusicItem(item);
      }
    });

    elYtMusicList.appendChild(card);
  }
}

function loadSavedMusicItem(item) {
  if (!item?.url) return;
  if (elYtMusicUrlInput) elYtMusicUrlInput.value = item.url;
  applyYouTubeMusicUrl(item.url, { persist: true });
}

async function fetchMusicList() {
  try {
    const res = await fetch('/api/music');
    if (!res.ok) return;
    const data = await res.json();
    state.musicList = Array.isArray(data.items) ? data.items : [];
    renderMusicUiState();
  } catch {
    // Ignore transient errors
  }
}

async function saveMusicItem(rawUrl, rawTitle = '') {
  const res = await fetch('/api/music', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: rawUrl, title: rawTitle }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || '儲存音樂失敗');
  }
  state.musicList = Array.isArray(data.items) ? data.items : state.musicList;
  renderMusicUiState();
  return data.item;
}

async function deleteMusicItem(id) {
  try {
    const res = await fetch(`/api/music/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    state.musicList = Array.isArray(data.items) ? data.items : [];
    renderMusicUiState();
  } catch {
    // Ignore transient errors
  }
}

function stepSavedMusicTrack(delta) {
  if (state.musicPlayerReady && state.musicPlayer && state.ytMusicSource?.type === 'playlist') {
    if (delta < 0) state.musicPlayer.previousVideo?.();
    else state.musicPlayer.nextVideo?.();
    return;
  }
  if (state.musicList.length <= 1) return;
  const activeKey = getMusicSourceKey(state.ytMusicSource);
  const idx = state.musicList.findIndex((item) => item.key === activeKey || item.url === state.ytMusicUrl);
  const nextIdx =
    idx < 0 ? 0 : (idx + delta + state.musicList.length) % state.musicList.length;
  loadSavedMusicItem(state.musicList[nextIdx]);
}

function cueYouTubeMusicIntoPlayer(autoPlayNow = false) {
  const player = state.musicPlayer;
  const src = state.ytMusicSource;
  if (!state.musicPlayerReady || !player || !src) return;

  const shouldAutoPlay = Boolean(autoPlayNow && state.ytMusicEnabled);
  state.musicPlayingNow = shouldAutoPlay;
  player.setVolume?.(state.ytMusicVolume);
  if (state.ytMusicEnabled) {
    player.unMute?.();
  } else {
    player.mute?.();
  }

  if (!shouldAutoPlay) {
    player.pauseVideo?.();
  }

  if (src.type === 'playlist') {
    if (shouldAutoPlay) {
      player.loadPlaylist?.({ listType: 'playlist', list: src.playlistId });
    } else {
      player.cuePlaylist?.({ listType: 'playlist', list: src.playlistId });
    }
  } else if (src.videoId) {
    if (shouldAutoPlay) {
      player.loadVideoById?.({ videoId: src.videoId });
    } else {
      player.cueVideoById?.({ videoId: src.videoId });
    }
  }

  syncVideoMuteWithMusic();
}

function applyYouTubeMusicUrl(rawUrl, options = { persist: true }) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    state.ytMusicUrl = '';
    state.ytMusicSource = null;
    if (state.musicPlayerReady && state.musicPlayer) {
      state.musicPlayer.stopVideo?.();
    }
    setMusicStatus('尚未設定 YouTube 音樂連結（可貼單曲影片或整份播放清單網址）', false);
    renderMusicUiState();
    if (options.persist) {
      persistUserSettings({ ytMusicUrl: '' });
    }
    return false;
  }

  const parsed = parseYouTubeMusicSource(trimmed);
  if (!parsed) {
    setMusicStatus('❌ 無法辨識此網址，請貼上有效的 YouTube 影片或播放清單（list=...）連結。', true);
    return false;
  }

  state.ytMusicUrl = trimmed;
  state.ytMusicSource = parsed;
  const label =
    parsed.type === 'playlist'
      ? `✅ 已載入 YouTube 播放清單（${parsed.playlistId.slice(0, 12)}...），開跑自動播放、暫停即停！`
      : `✅ 已載入 YouTube 音樂影片（${parsed.videoId}），播完自動循環、暫停即停！`;
  setMusicStatus(label, false);
  renderMusicUiState();

  const isActiveRunning =
    state.unlocked && state.sessionPhase === 'active' && state.lastTelemetry.spm > 0 && state.ytMusicEnabled;
  state.musicPlayingNow = Boolean(isActiveRunning);
  cueYouTubeMusicIntoPlayer(isActiveRunning);

  if (options.persist) {
    persistUserSettings({ ytMusicUrl: trimmed });
  }
  return true;
}

function syncVideoMuteWithMusic() {
  if (!state.playerReady || !state.player) return;
  // Auto-mute 4K YouTube video whenever background music is actively playing;
  // automatically restore video audio when music stops (unless user manually muted video).
  if (state.musicPlayingNow || state.muted) {
    state.player.mute?.();
  } else {
    state.player.unMute?.();
  }
}

function syncYouTubeMusicPlayback(shouldPlay) {
  const player = state.musicPlayer;
  const allowPlay = Boolean(
    state.unlocked &&
      state.sessionPhase === 'active' &&
      shouldPlay &&
      state.ytMusicEnabled &&
      state.ytMusicSource
  );
  state.musicPlayingNow = allowPlay;

  if (state.musicPlayerReady && player) {
    const ytState = player.getPlayerState ? player.getPlayerState() : -1;
    if (allowPlay) {
      player.setVolume?.(state.ytMusicVolume);
      player.unMute?.();
      if (ytState === -1 || ytState === window.YT?.PlayerState?.CUED) {
        cueYouTubeMusicIntoPlayer(true);
      } else if (ytState !== window.YT?.PlayerState?.PLAYING && ytState !== window.YT?.PlayerState?.BUFFERING) {
        player.playVideo?.();
      }
    } else {
      player.pauseVideo?.();
      if (!state.ytMusicEnabled) {
        player.mute?.();
      }
    }
  }

  syncVideoMuteWithMusic();
}

function initYouTubeMusicPlayer() {
  if (state.musicPlayer || !document.getElementById('yt-music-player')) return;
  state.musicPlayer = new window.YT.Player('yt-music-player', {
    width: '240',
    height: '160',
    playerVars: {
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      rel: 0,
      playsinline: 1,
      origin: window.location.origin,
    },
    events: {
      onReady: () => {
        state.musicPlayerReady = true;
        state.musicPlayer.setVolume?.(state.ytMusicVolume);
        if (state.ytMusicSource) {
          const isActiveRunning =
            state.unlocked &&
            state.sessionPhase === 'active' &&
            state.lastTelemetry.spm > 0 &&
            state.ytMusicEnabled;
          state.musicPlayingNow = Boolean(isActiveRunning);
          cueYouTubeMusicIntoPlayer(isActiveRunning);
        }
      },
      onStateChange: (evt) => {
        // Guard: never allow music to auto-play when idle/paused or when music toggle is off
        if (
          evt.data === window.YT?.PlayerState?.PLAYING ||
          evt.data === window.YT?.PlayerState?.BUFFERING
        ) {
          const canPlayNow = Boolean(
            state.unlocked &&
              state.sessionPhase === 'active' &&
              state.lastTelemetry.spm > 0 &&
              state.ytMusicEnabled &&
              state.ytMusicSource
          );
          if (!canPlayNow) {
            state.musicPlayingNow = false;
            state.musicPlayer?.pauseVideo?.();
            if (!state.ytMusicEnabled) {
              state.musicPlayer?.mute?.();
            }
            syncVideoMuteWithMusic();
            return;
          }
        }
        // Loop single YouTube music video seamlessly while runner is still running
        if (
          evt.data === window.YT?.PlayerState?.ENDED &&
          state.ytMusicSource?.type === 'video' &&
          state.ytMusicEnabled &&
          state.unlocked &&
          state.sessionPhase === 'active' &&
          state.lastTelemetry.spm > 0
        ) {
          state.musicPlayer.seekTo?.(0, true);
          state.musicPlayer.playVideo?.();
        }
      },
      onError: (evt) => {
        setMusicStatus(
          `⚠️ 此 YouTube 音樂或清單無法嵌入播放（錯誤碼 ${evt.data}），請改貼其他公開的 YouTube 音樂／播放清單網址。`,
          true
        );
      },
    },
  });
}

function loadYouTubeIframeAPI() {
  if (window.YT && window.YT.Player) {
    initYouTubePlayer();
    initYouTubeMusicPlayer();
    return;
  }
  window.onYouTubeIframeAPIReady = () => {
    initYouTubePlayer();
    initYouTubeMusicPlayer();
  };
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  tag.async = true;
  tag.onerror = () => {
    elErrorText.textContent = '無法載入 YouTube 播放器 API，請確認電腦網路連線正常或暫時停用廣告封鎖外掛。';
    elErrorBanner.classList.remove('hidden');
  };
  document.head.appendChild(tag);
}

// WebSocket Connection to Local Server
function connectWebSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}`);
  state.ws = ws;

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'register', role: 'tv' }));
    syncSessionMetaToServer(false);
  });

  ws.addEventListener('message', (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (msg.type === 'connection_status') {
      state.phoneCount = msg.phoneCount || 0;
      updateConnectionBadge();
      if (state.phoneCount > 0) {
        sendPacerSyncToPhone();
        if (state.ws?.readyState === 1) {
          state.ws.send(JSON.stringify({ type: 'command', action: 'music_sync', enabled: state.ytMusicEnabled }));
        }
      }
      syncPacerMetronome(state.lastTelemetry.spm > 0, true);
    } else if (msg.type === 'roster') {
      state.roster = Array.isArray(msg.runners) ? msg.runners : [];
      state.phoneCount = state.roster.length;
      updateConnectionBadge();
      const isRunning = state.unlocked && state.sessionPhase === 'active' && state.lastTelemetry.spm > 0;
      setRunningDisplayMode(isRunning);
    } else if (msg.type === 'session_sync') {
      if (typeof msg.sessionId === 'string' && msg.sessionId.trim()) {
        recordScheduler.sessionId = msg.sessionId.trim();
      }
      if (Number.isFinite(Number(msg.startedAt))) {
        recordScheduler.startedAt = Number(msg.startedAt);
      }
    } else if (msg.type === 'history_updated') {
      if (elHistoryModal && !elHistoryModal.classList.contains('hidden')) {
        fetchAndRenderHistory();
      }
    } else if (msg.type === 'telemetry') {
      if (!state.isSimulating) {
        applyTelemetry(msg);
      }
    } else if (msg.type === 'command' && msg.action === 'music_prev') {
      stepSavedMusicTrack(-1);
    } else if (msg.type === 'command' && msg.action === 'music_next') {
      stepSavedMusicTrack(1);
    } else if (msg.type === 'command' && msg.action === 'music_toggle') {
      state.ytMusicEnabled = msg.enabled !== undefined ? Boolean(msg.enabled) : !state.ytMusicEnabled;
      renderMusicUiState();
      const isActiveRunning = state.unlocked && state.sessionPhase === 'active' && state.lastTelemetry.spm > 0;
      syncYouTubeMusicPlayback(isActiveRunning);
      persistUserSettings({ ytMusicEnabled: state.ytMusicEnabled });
    } else if (msg.type === 'command' && msg.action === 'pacer_sync') {
      if (msg.targetSpm !== undefined) {
        pacer.setTargetSpm(msg.targetSpm);
      }
      if (msg.beatEnabled !== undefined) {
        state.pacerBeatEnabled = Boolean(msg.beatEnabled);
        elBtnPacerBeat.classList.toggle('active', state.pacerBeatEnabled);
        elBtnPacerBeat.textContent = state.pacerBeatEnabled ? '🔔 節拍' : '🔕 節拍';
      }
      if (msg.strideLengthM !== undefined) {
        applyStrideLength(msg.strideLengthM);
      }
      if (msg.weightKg !== undefined) {
        applyWeightKg(msg.weightKg);
      }
      renderPacer(state.lastTelemetry);
      writeLocalSettings(getCurrentSettingsSnapshot());
    }
  });

  ws.addEventListener('close', () => {
    setTimeout(connectWebSocket, 1500);
  });
}

// Local Simulation Mode (for testing without phone)
function toggleSimulation() {
  if (!state.unlocked) unlockExperience();

  state.isSimulating = !state.isSimulating;
  elBtnSim.classList.toggle('active', state.isSimulating);
  elBtnSim.textContent = state.isSimulating ? '⏹ 停止模擬' : '🧪 模擬跑步';
  updateConnectionBadge();

  if (state.isSimulating) {
    simActiveTimer.tick(true, Date.now());
    state.simTimer = setInterval(() => {
      const now = Date.now();
      const elapsedSec = simActiveTimer.tick(true, now);
      const spm = Math.round(138 + 26 * Math.sin(elapsedSec / 4));
      state.simSteps += Math.round(spm / 120);
      applyTelemetry({
        steps: state.simSteps,
        spm,
        distanceM: state.simSteps * state.strideLengthM,
        elapsedSec,
        isMoving: true,
      });
    }, 500);
  } else {
    clearInterval(state.simTimer);
    state.simTimer = null;
    const elapsedSec = simActiveTimer.tick(false, Date.now());
    applyTelemetry({
      steps: state.simSteps,
      spm: 0,
      distanceM: state.simSteps * state.strideLengthM,
      elapsedSec,
      isMoving: false,
    });
  }
}

function unlockExperience() {
  state.unlocked = true;
  elStartCard.classList.add('hidden');
  elPauseBanner.classList.remove('hidden');
  ensureSfxAudioContext();

  if (state.playerReady && state.player) {
    // Brief mute play+pause unlocks 4K YouTube audio & playback on user gesture
    if (!state.muted) state.player.unMute();
    else state.player.mute();
    state.player.playVideo();
    setTimeout(() => {
      if (!state.isSimulating && Number(elHudSpm.textContent) === 0) {
        state.player.pauseVideo();
      }
    }, 350);
  }

  // Unlock independent YouTube music player cleanly on user gesture
  if (state.musicPlayerReady && state.musicPlayer && state.ytMusicSource) {
    state.musicPlayer.setVolume?.(state.ytMusicVolume);
    if (state.ytMusicEnabled) {
      state.musicPlayer.unMute?.();
    }
  }
}

async function openQrModal(selectedIp = state.selectedNicIp) {
  elQrModal.classList.remove('hidden');
  const reqSeq = ++state.qrRequestSeq;
  elQrUrl.textContent = '更新配對 QR Code 中...';
  elQrImg.style.opacity = '0.35';
  try {
    const params = new URLSearchParams();
    if (selectedIp) params.set('ip', selectedIp);
    params.set('_t', String(Date.now()));
    const res = await fetch(`/api/info?${params.toString()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    if (reqSeq !== state.qrRequestSeq) return;

    state.selectedNicIp = info.selectedIp || '';
    elQrImg.src = info.qrDataUrl;
    elQrImg.style.opacity = '1';
    elQrUrl.textContent = info.phoneUrl;

    elNicSelect.innerHTML = '';
    for (const nic of info.interfaces || []) {
      const opt = document.createElement('option');
      opt.value = nic.address;
      opt.textContent = `${nic.address} (${nic.name}${nic.isVirtual ? ' - 虛擬網卡' : ''})`;
      if (nic.address === info.selectedIp) opt.selected = true;
      elNicSelect.appendChild(opt);
    }
    if (info.selectedIp) {
      elNicSelect.value = info.selectedIp;
    }
  } catch (err) {
    if (reqSeq !== state.qrRequestSeq) return;
    elQrImg.style.opacity = '1';
    elQrUrl.textContent = `取得配對資訊失敗：${err.message}`;
  }
}

// Event Listeners
document.getElementById('btn-unlock-start').addEventListener('click', unlockExperience);
document.getElementById('btn-open-qr-hero').addEventListener('click', () => openQrModal(state.selectedNicIp));
document.getElementById('btn-qr').addEventListener('click', () => openQrModal(state.selectedNicIp));
document.getElementById('btn-close-qr').addEventListener('click', () => elQrModal.classList.add('hidden'));
document.querySelector('#qr-modal .modal-backdrop').addEventListener('click', () => elQrModal.classList.add('hidden'));
elNicSelect.addEventListener('change', (e) => {
  state.selectedNicIp = e.target.value;
  openQrModal(state.selectedNicIp);
});

document.getElementById('btn-routes').addEventListener('click', () => elRouteDrawer.classList.remove('hidden'));
document.getElementById('btn-error-routes').addEventListener('click', () => elRouteDrawer.classList.remove('hidden'));
document.getElementById('btn-close-routes').addEventListener('click', () => elRouteDrawer.classList.add('hidden'));

elQuickTags.addEventListener('click', (e) => {
  const chip = e.target.closest('.quick-tag-chip');
  if (!chip) return;
  const tag = chip.dataset.tag;
  const current = parseTags(elCustomTags.value);
  if (!current.includes(tag)) {
    current.push(tag);
    elCustomTags.value = current.join(', ');
  }
});

document.getElementById('btn-save-custom').addEventListener('click', async () => {
  const rawUrl = elCustomInput.value.trim();
  const id = extractYouTubeId(rawUrl);
  if (!id) {
    alert('請貼上有效的 YouTube 影片網址（例如 https://www.youtube.com/watch?v=...）');
    return;
  }
  try {
    const saved = await saveCustomRoute(rawUrl, elCustomTitle.value.trim(), elCustomTags.value);
    loadRoute(saved);
    elCustomInput.value = '';
    elCustomTitle.value = '';
    elCustomTags.value = '';
    elRouteDrawer.classList.add('hidden');
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('btn-load-custom').addEventListener('click', () => {
  const id = extractYouTubeId(elCustomInput.value);
  if (!id) {
    alert('請貼上有效的 YouTube 影片網址（例如 https://www.youtube.com/watch?v=...）');
    return;
  }
  const tags = parseTags(elCustomTags.value);
  loadRoute({
    id: `custom-${id}`,
    city: elCustomTitle.value.trim() || '自訂 YouTube 實景路線',
    country: '自訂影片',
    tag: tags[0] || id,
    tags,
    videoId: id,
    description: tags.length > 0 ? tags.map((t) => `#${t}`).join(' ') : '使用者自訂的 YouTube 影片',
  });
  elCustomInput.value = '';
  elCustomTitle.value = '';
  elCustomTags.value = '';
  elRouteDrawer.classList.add('hidden');
});

elGoalSelect.addEventListener('change', (e) => {
  const goalKm = Number(e.target.value);
  milestones.setGoalKm(goalKm);
  updateGoalUnitDisplay();
  persistUserSettings({ goalKm });
});

elStrideSelect.addEventListener('change', (e) => {
  applyStrideLength(e.target.value);
  sendPacerSyncToPhone();
  persistUserSettings({ strideLengthM: state.strideLengthM });
});

if (elWeightSelect) {
  elWeightSelect.addEventListener('change', (e) => {
    applyWeightKg(e.target.value);
    sendPacerSyncToPhone();
    persistUserSettings({ weightKg: state.weightKg });
  });
}

elBtnSim.addEventListener('click', toggleSimulation);

elBtnPacer.addEventListener('click', () => {
  pacer.setEnabled(!pacer.enabled);
  const isRunning = state.unlocked && state.lastTelemetry.spm > 0;
  setRunningDisplayMode(isRunning);
  elCornerPacerCard.classList.toggle('hidden', !pacer.enabled);
  elBtnPacer.classList.toggle('active', pacer.enabled);
  syncPacerMetronome(state.lastTelemetry.spm > 0, true);
  persistUserSettings({ pacerEnabled: pacer.enabled });
});

elBtnPacerGender.addEventListener('click', () => {
  state.pacerGender = state.pacerGender === 'female' ? 'male' : 'female';
  const isMale = state.pacerGender === 'male';
  elBtnPacerGender.textContent = isMale ? '👨 男領跑員' : '👩 女領跑員';
  elPacerAvatar.textContent = isMale ? '🏃‍♂️' : '🏃‍♀️';
  persistUserSettings({ pacerGender: state.pacerGender });
});

elBtnPacerMinus.addEventListener('click', () => {
  pacer.adjustTargetSpm(-5);
  renderPacer(state.lastTelemetry);
  sendPacerSyncToPhone();
  persistUserSettings({ targetSpm: pacer.targetSpm });
});

elBtnPacerPlus.addEventListener('click', () => {
  pacer.adjustTargetSpm(5);
  renderPacer(state.lastTelemetry);
  sendPacerSyncToPhone();
  persistUserSettings({ targetSpm: pacer.targetSpm });
});

elBtnPacerBeat.addEventListener('click', () => {
  state.pacerBeatEnabled = !state.pacerBeatEnabled;
  elBtnPacerBeat.classList.toggle('active', state.pacerBeatEnabled);
  elBtnPacerBeat.textContent = state.pacerBeatEnabled ? '🔔 節拍' : '🔕 節拍';
  syncPacerMetronome(state.lastTelemetry.spm > 0);
  sendPacerSyncToPhone();
  persistUserSettings({ beatEnabled: state.pacerBeatEnabled });
});

document.getElementById('btn-fullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.();
  } else {
    document.exitFullscreen?.();
  }
});

// Independent 4K Video Audio Mute Button (does NOT affect YouTube running music)
elBtnMute.addEventListener('click', () => {
  state.muted = !state.muted;
  elBtnMute.textContent = state.muted ? '🔇' : '🔊';
  syncVideoMuteWithMusic();
  persistUserSettings({ muted: state.muted });
});

// Independent YouTube Running Music Toggle & Box Controls (does NOT affect 4K video audio)
function toggleYouTubeMusicEnabled() {
  state.ytMusicEnabled = !state.ytMusicEnabled;
  renderMusicUiState();
  const isActiveRunning = state.unlocked && state.sessionPhase === 'active' && state.lastTelemetry.spm > 0;
  syncYouTubeMusicPlayback(isActiveRunning);
  if (state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'command', action: 'music_sync', enabled: state.ytMusicEnabled }));
  }
  persistUserSettings({ ytMusicEnabled: state.ytMusicEnabled });
}

if (elBtnMusicToggle) {
  elBtnMusicToggle.addEventListener('click', () => {
    if (!state.ytMusicSource) {
      elMusicModal?.classList.remove('hidden');
      return;
    }
    toggleYouTubeMusicEnabled();
  });
}

if (elBtnMusicTop) {
  elBtnMusicTop.addEventListener('click', () => {
    elMusicModal?.classList.remove('hidden');
  });
}

document.getElementById('btn-close-music')?.addEventListener('click', () => {
  elMusicModal?.classList.add('hidden');
});

elMusicModal?.querySelector('.modal-backdrop')?.addEventListener('click', () => {
  elMusicModal.classList.add('hidden');
});

if (elBtnSaveMusicItem) {
  elBtnSaveMusicItem.addEventListener('click', async () => {
    const rawUrl = (elYtMusicUrlInput?.value || '').trim();
    const rawTitle = (elYtMusicTitleInput?.value || '').trim();
    if (!parseYouTubeMusicSource(rawUrl)) {
      setMusicStatus('❌ 無法辨識此網址，請貼上有效的 YouTube 影片或播放清單（list=...）連結。', true);
      return;
    }
    try {
      const saved = await saveMusicItem(rawUrl, rawTitle);
      applyYouTubeMusicUrl(saved.url, { persist: true });
      if (elYtMusicTitleInput) elYtMusicTitleInput.value = '';
    } catch (err) {
      setMusicStatus(`❌ ${err.message}`, true);
    }
  });
}

if (elBtnSaveMusicUrl) {
  elBtnSaveMusicUrl.addEventListener('click', () => {
    applyYouTubeMusicUrl(elYtMusicUrlInput?.value || '', { persist: true });
  });
}

if (elBtnResetPresets) {
  elBtnResetPresets.addEventListener('click', () => {
    resetPresetRoutes();
  });
}

if (elBtnMusicModalToggle) {
  elBtnMusicModalToggle.addEventListener('click', () => {
    toggleYouTubeMusicEnabled();
  });
}

if (elBtnMusicPrev) {
  elBtnMusicPrev.addEventListener('click', () => {
    stepSavedMusicTrack(-1);
  });
}

if (elBtnMusicNext) {
  elBtnMusicNext.addEventListener('click', () => {
    stepSavedMusicTrack(1);
  });
}

if (elYtMusicVolume) {
  elYtMusicVolume.addEventListener('input', () => {
    const vol = Math.round(Number(elYtMusicVolume.value) || 0);
    state.ytMusicVolume = Math.max(0, Math.min(100, vol));
    if (elYtMusicVolumeVal) elYtMusicVolumeVal.textContent = `${state.ytMusicVolume}%`;
    if (state.musicPlayerReady && state.musicPlayer) {
      state.musicPlayer.setVolume?.(state.ytMusicVolume);
    }
  });
  elYtMusicVolume.addEventListener('change', () => {
    persistUserSettings({ ytMusicVolume: state.ytMusicVolume });
  });
}

document.getElementById('btn-reset').addEventListener('click', () => {
  if (recordScheduler.hasRecorded || state.lastTelemetry.elapsedSec >= 60) {
    saveCurrentRunRecord('reset');
  }
  cancelCountdown();
  stopCelebration();
  hideProgressReport();
  state.sessionPhase = 'idle';
  state.simSteps = 0;
  simActiveTimer.reset();
  mapper.reset();
  pacer.reset();
  milestones.reset();
  calories.reset();
  recordScheduler.reset(Date.now());
  if (state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'command', action: 'reset' }));
  }
  syncSessionMetaToServer(true);
  applyTelemetry({ steps: 0, spm: 0, distanceM: 0, elapsedSec: 0, isMoving: false });
});

window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const isFormControl = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON';
  const anyOverlayOpen =
    !elRouteDrawer?.classList.contains('hidden') ||
    !elMusicModal?.classList.contains('hidden') ||
    !elQrModal?.classList.contains('hidden') ||
    !elHistoryModal?.classList.contains('hidden') ||
    !elAiSettingsModal?.classList.contains('hidden');
  if (e.code === 'Space' && !isFormControl && !anyOverlayOpen) {
    e.preventDefault();
    toggleSimulation();
  }
});

// =====================================================
// Run History Persistence & Modal UI (v2.2.0)
// =====================================================
function syncSessionMetaToServer(reset = false) {
  if (state.ws?.readyState !== 1) return;
  state.ws.send(
    JSON.stringify({
      type: 'session_meta',
      reset: Boolean(reset),
      sessionId: recordScheduler.sessionId,
      startedAt: recordScheduler.startedAt,
      date: state.activeDateKey || getLocalDateKey(),
      routeTitle: state.currentRoute?.city || '虛擬城市路線',
    })
  );
}

function getActiveRunnerLabel() {
  if (Array.isArray(state.roster) && state.roster.length > 0) {
    return state.roster.map((r) => r.name).filter(Boolean).join('、') || '跑者';
  }
  return state.isSimulating ? '模擬跑者' : '跑者';
}

function saveCurrentRunRecord(reason = 'minute', dateOverride = null) {
  const { steps, distanceM, elapsedSec } = state.lastTelemetry;
  const payload = {
    id: recordScheduler.sessionId,
    date: dateOverride || state.activeDateKey || getLocalDateKey(),
    startedAt: recordScheduler.startedAt,
    updatedAt: Date.now(),
    runnerName: getActiveRunnerLabel(),
    routeTitle: state.currentRoute?.city || '虛擬城市路線',
    steps,
    distanceKm: Number((distanceM / 1000).toFixed(2)),
    elapsedSec: Math.round(elapsedSec),
    caloriesKcal: calories.getExactKcal(),
    weightKg: state.weightKg,
    goalKm: milestones.goalKm,
    goalReached: Boolean(milestones.goalAchieved || recordScheduler.goalRecorded),
    milestonesKm: [...recordScheduler.recordedMilestones],
    lastSaveReason: reason,
    updateMode: 'auto',
  };

  const attemptSave = (attempt = 0) => {
    fetch('/api/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (elHistoryModal && !elHistoryModal.classList.contains('hidden')) {
          fetchAndRenderHistory();
        }
      })
      .catch((err) => {
        console.warn(`[run-history] 存檔失敗 (第 ${attempt + 1} 次):`, err);
        if (attempt < 2) {
          setTimeout(() => attemptSave(attempt + 1), (attempt + 1) * 1500);
        }
      });
  };
  attemptSave(0);
}

function checkDailyRollover() {
  const today = getLocalDateKey();
  if (today === state.activeDateKey) return;
  const prevDate = state.activeDateKey;
  if (recordScheduler.hasRecorded || state.lastTelemetry.elapsedSec >= 60) {
    saveCurrentRunRecord('daily_rollover', prevDate);
  }
  state.activeDateKey = today;
  if (state.historyFilterDate === prevDate) {
    state.historyFilterDate = today;
  }
  cancelCountdown();
  stopCelebration();
  hideProgressReport();
  state.sessionPhase = 'idle';
  state.simSteps = 0;
  simActiveTimer.reset();
  mapper.reset();
  pacer.reset();
  milestones.reset();
  calories.reset();
  recordScheduler.reset(Date.now());
  if (state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'command', action: 'reset' }));
  }
  syncSessionMetaToServer(true);
  state.lastTelemetry = { steps: 0, spm: 0, distanceM: 0, elapsedSec: 0 };
  elHudSteps.textContent = '0';
  elHudDistance.textContent = '0.00';
  if (elHudCalories) elHudCalories.textContent = '0';
  elHudTime.textContent = '00:00';
  elCornerSteps.textContent = '0';
  elCornerDistance.textContent = '0.00';
  if (elCornerCalories) elCornerCalories.textContent = '0';
  elCornerTime.textContent = '00:00';
  renderPacer(state.lastTelemetry);
}

function formatHistoryDate(epochMs) {
  const d = new Date(Number(epochMs) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderHistoryDateChips(availableDates = []) {
  if (!elHistoryDateChips) return;
  elHistoryDateChips.innerHTML = '';
  const recent = availableDates.slice(0, 10);
  for (const d of recent) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `history-date-chip ${state.historyFilterDate === d ? 'active' : ''}`;
    chip.textContent = d;
    chip.addEventListener('click', () => {
      state.historyFilterDate = d;
      fetchAndRenderHistory();
    });
    elHistoryDateChips.appendChild(chip);
  }
}

function updateHistoryDateControlsUI() {
  if (elHistoryDateInput) {
    elHistoryDateInput.value = state.historyFilterDate || '';
  }
  const today = getLocalDateKey();
  if (elBtnHistoryToday) {
    elBtnHistoryToday.classList.toggle('active', state.historyFilterDate === today);
  }
  if (elBtnHistoryAll) {
    elBtnHistoryAll.classList.toggle('active', !state.historyFilterDate);
  }
  if (elBtnExportHistoryCsv) {
    const q = state.historyFilterDate ? `?date=${encodeURIComponent(state.historyFilterDate)}` : '';
    elBtnExportHistoryCsv.href = `/api/history/export.csv${q}`;
    elBtnExportHistoryCsv.download = state.historyFilterDate
      ? `virtual-city-run-${state.historyFilterDate}.csv`
      : 'virtual-city-run-history.csv';
  }
}

function renderHistoryModal(records = [], summary = {}, availableDates = []) {
  state.lastHistoryRecords = Array.isArray(records) ? records : [];
  state.lastHistorySummary = summary || null;
  updateHistoryDateControlsUI();
  renderHistoryDateChips(availableDates);
  if (elHistTotalRuns) elHistTotalRuns.textContent = `${summary.totalRuns || 0} 次`;
  if (elHistTotalKm) elHistTotalKm.textContent = `${(Number(summary.totalDistanceKm) || 0).toFixed(2)} km`;
  if (elHistTotalTime) elHistTotalTime.textContent = formatReportDuration(summary.totalElapsedSec || 0);
  if (elHistTotalKcal) elHistTotalKcal.textContent = `${Math.round(Number(summary.totalCaloriesKcal) || 0).toLocaleString()} kcal`;

  if (!elHistoryList) return;
  elHistoryList.innerHTML = '';

  if (!Array.isArray(records) || records.length === 0) {
    const dateLabel = state.historyFilterDate ? `（${state.historyFilterDate}）` : '';
    elHistoryList.innerHTML = `<div class="history-empty">尚無跑步紀錄${dateLabel}。開始跑步滿 1 分鐘後會自動記錄並每分鐘更新，滿公里或達標也會立即保存！</div>`;
    return;
  }

  for (const rec of records) {
    const item = document.createElement('div');
    item.className = 'history-item';
    const goalBadge = rec.goalReached
      ? `<span class="history-badge-goal">🏆 達成 ${rec.goalKm} km 目標</span>`
      : rec.goalKm > 0
        ? `<span class="history-item-date">🎯 目標 ${rec.goalKm} km</span>`
        : '';
    const modeBadge =
      rec.updateMode === 'manual'
        ? '<span class="history-badge-manual">📱 手動更新</span>'
        : '<span class="history-badge-auto">自動紀錄</span>';

    item.innerHTML = `
      <div class="history-item-head">
        <div class="history-item-title">
          <span>${escapeHtml(rec.routeTitle)}</span>
          <span class="history-item-date">· ${escapeHtml(rec.runnerName)} · ${formatHistoryDate(rec.startedAt)}</span>
          ${modeBadge}
          ${goalBadge}
        </div>
        <button type="button" class="history-del-btn" data-id="${escapeHtml(rec.id)}" title="刪除此筆紀錄">刪除</button>
      </div>
      <div class="history-item-metrics">
        <div class="history-metric-cell">
          <span>距離</span>
          <strong>${(Number(rec.distanceKm) || 0).toFixed(2)} km</strong>
        </div>
        <div class="history-metric-cell">
          <span>消耗熱量</span>
          <strong class="cal">${Math.round(Number(rec.caloriesKcal) || 0)} kcal</strong>
        </div>
        <div class="history-metric-cell">
          <span>純跑步時間</span>
          <strong>${formatTime(rec.elapsedSec || 0)}</strong>
        </div>
        <div class="history-metric-cell">
          <span>總步數</span>
          <strong>${(Number(rec.steps) || 0).toLocaleString()} 步</strong>
        </div>
        <div class="history-metric-cell">
          <span>平均配速</span>
          <strong>${escapeHtml(rec.avgPaceText || '--')}</strong>
        </div>
      </div>
    `;

    const delBtn = item.querySelector('.history-del-btn');
    if (delBtn) {
      delBtn.addEventListener('click', () => deleteHistoryRecord(rec.id));
    }
    elHistoryList.appendChild(item);
  }
}

async function fetchAndRenderHistory() {
  try {
    const q = state.historyFilterDate ? `?date=${encodeURIComponent(state.historyFilterDate)}` : '';
    const resp = await fetch(`/api/history${q}`);
    if (!resp.ok) return;
    const data = await resp.json();
    renderHistoryModal(data.records || [], data.summary || {}, data.availableDates || []);
  } catch {
    // Ignore transient fetch errors
  }
}

async function deleteHistoryRecord(id) {
  try {
    const q = state.historyFilterDate ? `?date=${encodeURIComponent(state.historyFilterDate)}` : '';
    const resp = await fetch(`/api/history/${encodeURIComponent(id)}${q}`, { method: 'DELETE' });
    if (!resp.ok) return;
    const data = await resp.json();
    renderHistoryModal(data.records || [], data.summary || {}, data.availableDates || []);
  } catch {
    // Ignore
  }
}

async function clearAllHistory() {
  const msg = state.historyFilterDate
    ? `確定要清空 ${state.historyFilterDate} 當天的所有跑步紀錄嗎？`
    : '確定要清空所有日期的跑步歷史紀錄嗎？（此操作無法復原）';
  if (!confirm(msg)) return;
  try {
    const q = state.historyFilterDate ? `?date=${encodeURIComponent(state.historyFilterDate)}` : '';
    const resp = await fetch(`/api/history${q}`, { method: 'DELETE' });
    if (!resp.ok) return;
    const data = await resp.json();
    renderHistoryModal(data.records || [], data.summary || {}, data.availableDates || []);
  } catch {
    // Ignore
  }
}

if (elHistoryDateInput) {
  elHistoryDateInput.addEventListener('change', () => {
    state.historyFilterDate = elHistoryDateInput.value || '';
    fetchAndRenderHistory();
  });
}

if (elBtnHistoryToday) {
  elBtnHistoryToday.addEventListener('click', () => {
    state.historyFilterDate = getLocalDateKey();
    fetchAndRenderHistory();
  });
}

if (elBtnHistoryAll) {
  elBtnHistoryAll.addEventListener('click', () => {
    state.historyFilterDate = '';
    fetchAndRenderHistory();
  });
}

// Check for midnight daily rollover every 15 seconds
setInterval(checkDailyRollover, 15000);

if (elBtnHistory && elHistoryModal) {
  elBtnHistory.addEventListener('click', () => {
    elHistoryModal.classList.remove('hidden');
    fetchAndRenderHistory();
  });
}

if (elBtnCloseHistory && elHistoryModal) {
  elBtnCloseHistory.addEventListener('click', () => {
    elHistoryModal.classList.add('hidden');
  });
}

if (elHistoryModal) {
  const backdrop = elHistoryModal.querySelector('.modal-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', () => elHistoryModal.classList.add('hidden'));
  }
}

if (elBtnRefreshHistory) {
  elBtnRefreshHistory.addEventListener('click', fetchAndRenderHistory);
}

if (elBtnClearHistory) {
  elBtnClearHistory.addEventListener('click', clearAllHistory);
}

async function copyTextWithFallback(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for self-signed HTTPS contexts
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

if (elBtnCopyAiPrompt) {
  elBtnCopyAiPrompt.addEventListener('click', async () => {
    if (!state.lastHistoryRecords.length) {
      alert('目前篩選範圍內尚無跑步紀錄可供 AI 分析，請切換為「全部日期」或先跑滿 1 分鐘！');
      return;
    }
    const promptText = buildAiCoachPrompt(state.lastHistoryRecords, {
      filterDate: state.historyFilterDate,
      summary: state.lastHistorySummary,
    });
    const ok = await copyTextWithFallback(promptText);
    const orig = '🤖 複製提示詞';
    if (ok) {
      elBtnCopyAiPrompt.textContent = '✅ 已複製！直接貼給 AI';
      setTimeout(() => {
        elBtnCopyAiPrompt.textContent = orig;
      }, 2600);
    } else {
      alert('瀏覽器阻擋自動複製，請手動匯出 CSV 或允許剪貼簿權限。');
    }
  });
}

// =====================================================
// Gemini AI Analysis & Weekly Sunday 06:00 Email (v2.2.1)
// =====================================================
let cachedAiConfig = null;
let lastAiReportMarkdown = '';

function renderSimpleMarkdownToHtml(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let inList = false;
  const formatInline = (text) =>
    escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      continue;
    }
    if (/^###\s+/.test(line)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h4>${formatInline(line.replace(/^###\s+/, ''))}</h4>`);
    } else if (/^##\s+/.test(line)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h3>${formatInline(line.replace(/^##\s+/, ''))}</h3>`);
    } else if (/^#\s+/.test(line)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h2>${formatInline(line.replace(/^#\s+/, ''))}</h2>`);
    } else if (/^[-*•]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInline(line.replace(/^([-*•]|\d+\.)\s+/, ''))}</li>`);
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<p>${formatInline(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  return out.join('');
}

function showAiReportPanel(markdown, metaText = '') {
  if (!elAiReportPanel || !elAiReportBody) return;
  lastAiReportMarkdown = String(markdown || '');
  elAiReportBody.innerHTML = renderSimpleMarkdownToHtml(lastAiReportMarkdown);
  if (elAiReportMeta) elAiReportMeta.textContent = metaText;
  elAiReportPanel.classList.remove('hidden');
}

function showAiSettingsFeedback(message, type = 'info') {
  if (!elAiSettingsFeedback) return;
  if (!message) {
    elAiSettingsFeedback.classList.add('hidden');
    return;
  }
  elAiSettingsFeedback.textContent = message;
  elAiSettingsFeedback.className = `ai-settings-feedback ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  elAiSettingsFeedback.classList.remove('hidden');
}

function updateSendToSelfUI() {
  const sendToSelf = Boolean(elAiSendToSelf?.checked);
  if (elAiRecipientRow) {
    elAiRecipientRow.classList.toggle('hidden', sendToSelf);
  }
}

function applyAiConfigToForm(cfg) {
  if (!cfg) return;
  cachedAiConfig = cfg;
  if (elAiKeyStatusBadge) {
    elAiKeyStatusBadge.textContent = cfg.hasGeminiApiKey
      ? `已綁定 (${cfg.geminiApiKeyMasked})`
      : '尚未綁定';
    elAiKeyStatusBadge.className = `ai-status-badge ${cfg.hasGeminiApiKey ? 'on' : 'off'}`;
  }
  if (elBtnClearGeminiKey) {
    elBtnClearGeminiKey.classList.toggle('hidden', !cfg.hasGeminiApiKey);
  }
  if (elAiGeminiKeyInput) {
    elAiGeminiKeyInput.value = '';
    elAiGeminiKeyInput.placeholder = cfg.hasGeminiApiKey
      ? `已綁定 ${cfg.geminiApiKeyMasked}（留空維持原金鑰，或貼上新金鑰覆蓋）`
      : '貼上您的 Gemini API Key（例如 AIza...）';
  }
  if (elAiGeminiModelSelect && cfg.geminiModel) {
    elAiGeminiModelSelect.value = cfg.geminiModel;
  }
  if (elAiScheduleNext) {
    elAiScheduleNext.textContent = `下次排程：${cfg.nextScheduledLabel || '每週日 06:00'}`;
  }
  if (elAiWeeklyEnabled) elAiWeeklyEnabled.checked = Boolean(cfg.weeklyEmailEnabled);
  if (elAiSendToSelf) elAiSendToSelf.checked = cfg.sendToSelf !== false;
  if (elAiRecipientEmail) elAiRecipientEmail.value = cfg.recipientEmail || '';
  if (elAiSmtpUser) elAiSmtpUser.value = cfg.smtpUser || '';
  if (elAiSmtpPass) {
    elAiSmtpPass.value = '';
    elAiSmtpPass.placeholder = cfg.hasSmtpPass
      ? `已儲存密碼 ${cfg.smtpPassMasked}（留空維持原密碼）`
      : '16 碼應用程式密碼';
  }
  updateSendToSelfUI();
  if (elAiWeeklyLastStatus) {
    const parts = [];
    if (cfg.lastWeeklySentAt) parts.push(`上次寄送：${formatHistoryDate(cfg.lastWeeklySentAt)}`);
    if (cfg.lastWeeklyStatus) parts.push(`狀態：${cfg.lastWeeklyStatus}`);
    elAiWeeklyLastStatus.textContent = parts.join(' ｜ ');
  }
  if (cfg.lastReportText && !lastAiReportMarkdown) {
    const meta = [
      cfg.lastReportScope ? `範圍：${cfg.lastReportScope}` : '',
      cfg.lastReportAt ? `產生時間：${formatHistoryDate(cfg.lastReportAt)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    showAiReportPanel(cfg.lastReportText, meta);
  }
}

async function fetchAiConfig() {
  try {
    const resp = await fetch('/api/ai/config');
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data?.config) {
      applyAiConfigToForm(data.config);
      return data.config;
    }
  } catch {
    // Ignore transient fetch errors
  }
  return null;
}

async function saveAiSettingsForm(extraPayload = {}) {
  const sendToSelf = Boolean(elAiSendToSelf?.checked);
  const smtpUser = elAiSmtpUser?.value?.trim() || '';
  const payload = {
    geminiModel: elAiGeminiModelSelect?.value || 'gemini-4-hydrogen',
    weeklyEmailEnabled: Boolean(elAiWeeklyEnabled?.checked),
    sendToSelf,
    recipientEmail: sendToSelf ? smtpUser : elAiRecipientEmail?.value?.trim() || '',
    smtpUser,
    ...extraPayload,
  };
  const newKey = elAiGeminiKeyInput?.value?.trim();
  if (newKey) payload.geminiApiKey = newKey;
  const newPass = elAiSmtpPass?.value?.trim();
  if (newPass) payload.smtpPass = newPass;

  const resp = await fetch('/api/ai/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || '儲存設定失敗');
  }
  applyAiConfigToForm(data.config);
  return data.config;
}

if (elBtnOpenAiSettings && elAiSettingsModal) {
  elBtnOpenAiSettings.addEventListener('click', () => {
    showAiSettingsFeedback('');
    elAiSettingsModal.classList.remove('hidden');
    fetchAiConfig();
  });
}

if (elBtnCloseAiSettings && elAiSettingsModal) {
  elBtnCloseAiSettings.addEventListener('click', () => {
    elAiSettingsModal.classList.add('hidden');
  });
}

if (elAiSendToSelf) {
  elAiSendToSelf.addEventListener('change', updateSendToSelfUI);
}

if (elAiSettingsModal) {
  const backdrop = elAiSettingsModal.querySelector('.modal-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', () => elAiSettingsModal.classList.add('hidden'));
  }
}

if (elBtnClearGeminiKey) {
  elBtnClearGeminiKey.addEventListener('click', async () => {
    if (!confirm('確定要解除綁定目前的 Gemini API Key 嗎？')) return;
    try {
      await saveAiSettingsForm({ clearGeminiApiKey: true });
      showAiSettingsFeedback('已解除綁定 Gemini API Key。', 'success');
    } catch (err) {
      showAiSettingsFeedback(err.message, 'error');
    }
  });
}

if (elBtnSaveAiSettings) {
  elBtnSaveAiSettings.addEventListener('click', async () => {
    elBtnSaveAiSettings.disabled = true;
    try {
      await saveAiSettingsForm();
      showAiSettingsFeedback('✅ 設定已儲存！', 'success');
    } catch (err) {
      showAiSettingsFeedback(`❌ ${err.message}`, 'error');
    } finally {
      elBtnSaveAiSettings.disabled = false;
    }
  });
}

if (elBtnSendWeeklyTest) {
  elBtnSendWeeklyTest.addEventListener('click', async () => {
    elBtnSendWeeklyTest.disabled = true;
    const orig = elBtnSendWeeklyTest.textContent;
    elBtnSendWeeklyTest.textContent = '⏳ 產生報告並寄送中...';
    if (elAiWeeklyLastStatus) elAiWeeklyLastStatus.textContent = '狀態：正在產生並寄送中...';
    showAiSettingsFeedback('正在彙整本週跑步數據並透過 Gmail 寄送，請稍候（最多約 45 秒）...', 'info');
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 65000);
    try {
      await saveAiSettingsForm();
      const resp = await fetch('/api/ai/send-weekly-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: controller.signal,
      });
      const data = await resp.json().catch(() => ({}));
      if (data.config) applyAiConfigToForm(data.config);
      if (!resp.ok) {
        throw new Error(data.error || '寄送失敗');
      }
      showAiSettingsFeedback(
        `✅ 週報已成功寄出（${data.range?.from} ~ ${data.range?.to}，共 ${data.recordCount} 筆${data.aiIncluded ? '，已包含 Gemini AI 教練分析' : ''}）！`,
        'success'
      );
    } catch (err) {
      const msg = err?.name === 'AbortError' ? '連線逾時（超過 65 秒），請檢查網路連線或重試。' : err.message;
      showAiSettingsFeedback(`❌ 寄送失敗：${msg}`, 'error');
      fetchAiConfig();
    } finally {
      clearTimeout(timeoutId);
      elBtnSendWeeklyTest.disabled = false;
      elBtnSendWeeklyTest.textContent = orig;
    }
  });
}

if (elBtnRunAiAnalysis) {
  elBtnRunAiAnalysis.addEventListener('click', async () => {
    const cfg = cachedAiConfig || (await fetchAiConfig());
    if (!cfg?.hasGeminiApiKey) {
      if (elAiSettingsModal) {
        elAiSettingsModal.classList.remove('hidden');
        showAiSettingsFeedback('請先在此輸入並儲存您的 Gemini API Key，儲存後即可一鍵產生 AI 分析報告！', 'info');
      }
      return;
    }
    if (!state.lastHistoryRecords.length) {
      alert('目前篩選範圍內尚無跑步紀錄可供 AI 分析，請切換為「全部日期」或先跑滿 1 分鐘！');
      return;
    }

    elBtnRunAiAnalysis.disabled = true;
    const orig = '✨ AI 立即分析';
    elBtnRunAiAnalysis.textContent = '⏳ AI 分析中...';
    try {
      const resp = await fetch('/api/ai/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: state.historyFilterDate || '' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || 'AI 分析失敗');
      }
      const meta = `模型：${data.model || 'gemini'} · 範圍：${data.scopeLabel || ''} · ${formatHistoryDate(data.generatedAt)}`;
      showAiReportPanel(data.report, meta);
    } catch (err) {
      alert(`AI 分析失敗：${err.message}`);
    } finally {
      elBtnRunAiAnalysis.disabled = false;
      elBtnRunAiAnalysis.textContent = orig;
    }
  });
}

if (elBtnCopyAiReport) {
  elBtnCopyAiReport.addEventListener('click', async () => {
    if (!lastAiReportMarkdown) return;
    const ok = await copyTextWithFallback(lastAiReportMarkdown);
    if (ok) {
      const orig = elBtnCopyAiReport.textContent;
      elBtnCopyAiReport.textContent = '✅ 已複製';
      setTimeout(() => {
        elBtnCopyAiReport.textContent = orig;
      }, 2000);
    }
  });
}

if (elBtnCloseAiReport && elAiReportPanel) {
  elBtnCloseAiReport.addEventListener('click', () => {
    elAiReportPanel.classList.add('hidden');
  });
}

fetchAiConfig();

// Init
const cachedSettings = readLocalSettings();
if (cachedSettings) {
  applySavedSettings(cachedSettings);
}
updateGoalUnitDisplay();
renderRouteList();
loadRoute(state.currentRoute);
fetchUserSettings();
fetchPresetRoutes();
fetchSavedRoutes();
fetchMusicList();
updateConnectionBadge();
renderPacer(state.lastTelemetry);
loadYouTubeIframeAPI();
connectWebSocket();
