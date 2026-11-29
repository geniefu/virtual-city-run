import { StepDetector, ActiveTimer } from './step-detector.js';
import { CadenceMetronome } from './metronome.js';

const detector = new StepDetector({ sensitivity: 'medium', strideLengthM: 0.72 });
const activeTimer = new ActiveTimer();
const metronome = new CadenceMetronome({ targetSpm: 150, enabled: false });

const state = {
  ws: null,
  sensorActive: false,
  wakeLock: null,
  simTimer: null,
  isSimulating: false,
  tvCount: 0,
};

// DOM Elements
const elWsBadge = document.getElementById('ws-badge');
const elWsText = document.getElementById('ws-text');
const elWakeHint = document.getElementById('wakelock-hint');
const elSpm = document.getElementById('phone-spm');
const elSteps = document.getElementById('phone-steps');
const elDist = document.getElementById('phone-dist');
const elTime = document.getElementById('phone-time');
const elAccelBar = document.getElementById('accel-bar');
const elStatusMsg = document.getElementById('sensor-status-msg');

const elBtnStart = document.getElementById('btn-start-sensor');
const elBtnPocket = document.getElementById('btn-pocket-mode');
const elSensitivity = document.getElementById('sensitivity-select');
const elStrideRange = document.getElementById('stride-range');
const elStrideVal = document.getElementById('stride-val');
const elBtnTap = document.getElementById('btn-tap-step');
const elBtnSim = document.getElementById('btn-phone-sim');
const elBtnReset = document.getElementById('btn-phone-reset');

const elBtnBeat = document.getElementById('btn-phone-beat');
const elBtnSpmMinus = document.getElementById('btn-phone-spm-minus');
const elBtnSpmPlus = document.getElementById('btn-phone-spm-plus');
const elPhoneTargetSpm = document.getElementById('phone-target-spm');
const elSoundStyleRow = document.getElementById('sound-style-row');

function updateMetronomeUI() {
  elPhoneTargetSpm.textContent = String(metronome.targetSpm);
  elBtnBeat.classList.toggle('active', metronome.enabled);
  elBtnBeat.textContent = metronome.enabled ? '🔔 開啟中' : '🔕 關閉';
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
  const spm = detector.getCadence(nowMs);
  const steps = detector.steps;
  const distanceM = detector.getDistanceMeters();
  const isMoving = spm > 0;
  const elapsedSec = activeTimer.tick(isMoving, nowMs);

  elSpm.textContent = String(spm);
  elSteps.textContent = steps.toLocaleString();
  elDist.textContent = (distanceM / 1000).toFixed(2);
  elTime.textContent = formatTime(elapsedSec);
  elPocketSteps.textContent = `${steps} 步 · ${spm} SPM`;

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
    ws.send(JSON.stringify({ type: 'register', role: 'phone' }));
  });

  ws.addEventListener('message', (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (msg.type === 'connection_status') {
      state.tvCount = msg.tvCount || 0;
      elWsText.textContent = state.tvCount > 0 ? '已連線至電視' : '已連線（等待電視）';
    } else if (msg.type === 'command' && msg.action === 'reset') {
      resetSession();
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
      updateMetronomeUI();
      metronome.sync(detector.getCadence(Date.now()) > 0, true);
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

function resetSession() {
  detector.reset();
  activeTimer.reset();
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
});

elStrideRange.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  elStrideVal.textContent = `${val.toFixed(2)} m`;
  detector.setStrideLength(val);
  broadcastPacerSync();
});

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

elBtnReset.addEventListener('click', resetSession);

elBtnBeat.addEventListener('click', () => {
  metronome.setEnabled(!metronome.enabled);
  if (metronome.enabled) {
    metronome.playPreview();
  }
  updateMetronomeUI();
  metronome.sync(detector.getCadence(Date.now()) > 0, true);
  broadcastPacerSync();
});

elBtnSpmMinus.addEventListener('click', () => {
  metronome.setTargetSpm(metronome.targetSpm - 5);
  updateMetronomeUI();
  broadcastPacerSync();
});

elBtnSpmPlus.addEventListener('click', () => {
  metronome.setTargetSpm(metronome.targetSpm + 5);
  updateMetronomeUI();
  broadcastPacerSync();
});

elSoundStyleRow.addEventListener('click', (e) => {
  const btn = e.target.closest('.sound-style-btn');
  if (!btn) return;
  const style = btn.dataset.style;
  metronome.setSoundStyle(style);
  for (const item of elSoundStyleRow.querySelectorAll('.sound-style-btn')) {
    item.classList.toggle('active', item === btn);
  }
  metronome.playPreview();
});

updateMetronomeUI();

// Periodic telemetry heartbeat (ensures cadence decays smoothly to 0 when runner stops)
setInterval(() => {
  sendTelemetry(Date.now());
}, 450);

connectWebSocket();
