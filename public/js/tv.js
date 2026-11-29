import { PRESET_ROUTES, extractYouTubeId, parseTags } from './routes.js';
import { SpeedMapper } from './speed-mapper.js';
import { VirtualPacer } from './pacer.js';
import { ActiveTimer } from './step-detector.js';

const mapper = new SpeedMapper({ hysteresisSpm: 6, fixedRate: 1.0 });
const pacer = new VirtualPacer({ enabled: true, targetSpm: 150, strideLengthM: 0.72 });
const simActiveTimer = new ActiveTimer();

const state = {
  unlocked: false,
  playerReady: false,
  player: null,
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
const elHudTime = document.getElementById('hud-time');
const elHudRate = document.getElementById('hud-rate');
const elHudBar = document.getElementById('hud-bar');

const elRunningCorners = document.getElementById('running-corners');
const elCornerSteps = document.getElementById('corner-steps');
const elCornerDistance = document.getElementById('corner-distance');
const elCornerTime = document.getElementById('corner-time');
const elCornerPacerCard = document.getElementById('corner-pacer-card');
const elCornerPacerMain = document.getElementById('corner-pacer-main');
const elCornerPacerGap = document.getElementById('corner-pacer-gap');
const elCornerPacerStatus = document.getElementById('corner-pacer-status');

const elRouteDrawer = document.getElementById('route-drawer');
const elRouteList = document.getElementById('route-list');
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

const elBtnPacer = document.getElementById('btn-pacer');
const elPacerPanel = document.getElementById('pacer-panel');
const elPacerAvatar = document.getElementById('pacer-avatar');
const elPacerGapBadge = document.getElementById('pacer-gap-badge');
const elPacerCoachTip = document.getElementById('pacer-coach-tip');
const elPacerTargetSpm = document.getElementById('pacer-target-spm');
const elBtnPacerMinus = document.getElementById('btn-pacer-minus');
const elBtnPacerPlus = document.getElementById('btn-pacer-plus');
const elBtnPacerBeat = document.getElementById('btn-pacer-beat');
const elPacerMarkerUser = document.getElementById('pacer-marker-user');

function sendPacerSyncToPhone() {
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(
      JSON.stringify({
        type: 'command',
        action: 'pacer_sync',
        targetSpm: pacer.targetSpm,
        beatEnabled: state.pacerBeatEnabled,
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

function setRunningDisplayMode(isRunning) {
  elHudBar.classList.toggle('hidden', isRunning);
  elPacerPanel.classList.toggle('hidden', isRunning || !pacer.enabled);
  elRunningCorners.classList.toggle('hidden', !isRunning);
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
    elPhoneText.textContent = `iPhone 已連線 (${state.phoneCount})`;
  } else {
    elPhonePill.className = 'status-pill offline';
    elPhoneText.textContent = '等待 iPhone 連線';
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

function renderRouteList() {
  elRouteList.innerHTML = '';
  for (const route of PRESET_ROUTES) {
    const btn = document.createElement('button');
    btn.className = `route-card ${state.currentRoute.videoId === route.videoId ? 'active' : ''}`;
    btn.innerHTML = `
      <div class="route-card-top">
        <span class="route-card-city">${route.city}</span>
        <span class="route-card-tag">${route.tag}</span>
      </div>
      <div class="route-card-desc">${route.description}</div>
    `;
    btn.addEventListener('click', () => {
      loadRoute(route);
      elRouteDrawer.classList.add('hidden');
    });
    elRouteList.appendChild(btn);
  }
  renderSavedRoutes();
}

function loadRoute(route) {
  state.currentRoute = route;
  elRouteTitle.textContent = route.city;
  elRouteSub.textContent = `${route.country} · ${route.tag}`;
  elErrorBanner.classList.add('hidden');
  renderRouteList();

  if (state.playerReady && state.player) {
    state.player.cueVideoById({ videoId: route.videoId });
    if (state.unlocked) {
      elPauseBanner.classList.remove('hidden');
    }
  }
}

function applyTelemetry(data) {
  const spm = Number(data.spm) || 0;
  const steps = Number(data.steps) || 0;
  const distanceM = Number(data.distanceM) || 0;
  const distanceKm = (distanceM / 1000).toFixed(2);
  const elapsedSec = Number(data.elapsedSec) || 0;

  state.lastTelemetry = { steps, spm, distanceM, elapsedSec };
  renderPacer(state.lastTelemetry);

  const availableRates =
    state.playerReady && state.player?.getAvailablePlaybackRates
      ? state.player.getAvailablePlaybackRates()
      : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  const decision = mapper.map(spm, availableRates);

  elHudSpm.textContent = String(spm);
  elHudZone.textContent = decision.label;
  elHudSteps.textContent = steps.toLocaleString();
  elHudDistance.textContent = distanceKm;
  const formattedTime = formatTime(elapsedSec);
  elHudTime.textContent = formattedTime;
  elHudRate.textContent = decision.shouldPlay ? `${decision.rate.toFixed(2)}x` : '0.00x';

  elCornerSteps.textContent = steps.toLocaleString();
  elCornerDistance.textContent = distanceKm;
  elCornerTime.textContent = formattedTime;

  if (!state.unlocked || !state.playerReady || !state.player) {
    setRunningDisplayMode(false);
    return;
  }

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
    if (ytState === window.YT?.PlayerState?.PLAYING) {
      state.player.pauseVideo();
    }
  }
}

// YouTube IFrame API Loader (avoids race condition with deferred ES module scripts)
function initYouTubePlayer() {
  if (state.player) return;
  state.player = new window.YT.Player('yt-player', {
    width: '100%',
    height: '100%',
    videoId: state.currentRoute.videoId,
    playerVars: {
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      modestbranding: 1,
      rel: 0,
      iv_load_policy: 3,
      playsinline: 1,
      loop: 1,
      playlist: state.currentRoute.videoId,
      origin: window.location.origin,
    },
    events: {
      onReady: () => {
        state.playerReady = true;
        elRouteTitle.textContent = state.currentRoute.city;
        elRouteSub.textContent = `${state.currentRoute.country} · ${state.currentRoute.tag}`;
        elErrorBanner.classList.add('hidden');
      },
      onError: (evt) => {
        const code = evt.data;
        elErrorText.textContent = `此 YouTube 影片無法播放 (錯誤碼 ${code})，可能不允許外部嵌入。請點右側切換其他路線，或貼上其他 YouTube 網址！`;
        elErrorBanner.classList.remove('hidden');
      },
    },
  });
}

function loadYouTubeIframeAPI() {
  if (window.YT && window.YT.Player) {
    initYouTubePlayer();
    return;
  }
  window.onYouTubeIframeAPIReady = () => {
    initYouTubePlayer();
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
      }
      syncPacerMetronome(state.lastTelemetry.spm > 0, true);
    } else if (msg.type === 'telemetry') {
      if (!state.isSimulating) {
        applyTelemetry(msg);
      }
    } else if (msg.type === 'command' && msg.action === 'pacer_sync') {
      if (msg.targetSpm !== undefined) {
        pacer.setTargetSpm(msg.targetSpm);
      }
      if (msg.beatEnabled !== undefined) {
        state.pacerBeatEnabled = Boolean(msg.beatEnabled);
        elBtnPacerBeat.classList.toggle('active', state.pacerBeatEnabled);
        elBtnPacerBeat.textContent = state.pacerBeatEnabled ? '🔔 節拍' : '🔕 節拍';
      }
      renderPacer(state.lastTelemetry);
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
        distanceM: state.simSteps * 0.72,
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
      distanceM: state.simSteps * 0.72,
      elapsedSec,
      isMoving: false,
    });
  }
}

function unlockExperience() {
  state.unlocked = true;
  elStartCard.classList.add('hidden');
  elPauseBanner.classList.remove('hidden');

  if (state.playerReady && state.player) {
    // Brief mute play+pause unlocks YouTube audio & playback on user gesture
    state.player.unMute();
    state.player.playVideo();
    setTimeout(() => {
      if (!state.isSimulating && Number(elHudSpm.textContent) === 0) {
        state.player.pauseVideo();
      }
    }, 350);
  }
}

async function openQrModal(selectedIp = '') {
  elQrModal.classList.remove('hidden');
  try {
    const query = selectedIp ? `?ip=${encodeURIComponent(selectedIp)}` : '';
    const res = await fetch(`/api/info${query}`);
    const info = await res.json();
    elQrImg.src = info.qrDataUrl;
    elQrUrl.textContent = info.phoneUrl;

    if (!selectedIp) {
      elNicSelect.innerHTML = '';
      for (const nic of info.interfaces) {
        const opt = document.createElement('option');
        opt.value = nic.address;
        opt.textContent = `${nic.address} (${nic.name}${nic.isVirtual ? ' - 虛擬網卡' : ''})`;
        if (nic.address === info.selectedIp) opt.selected = true;
        elNicSelect.appendChild(opt);
      }
    }
  } catch (err) {
    elQrUrl.textContent = `取得配對資訊失敗：${err.message}`;
  }
}

// Event Listeners
document.getElementById('btn-unlock-start').addEventListener('click', unlockExperience);
document.getElementById('btn-open-qr-hero').addEventListener('click', () => openQrModal());
document.getElementById('btn-qr').addEventListener('click', () => openQrModal());
document.getElementById('btn-close-qr').addEventListener('click', () => elQrModal.classList.add('hidden'));
document.querySelector('#qr-modal .modal-backdrop').addEventListener('click', () => elQrModal.classList.add('hidden'));
elNicSelect.addEventListener('change', (e) => openQrModal(e.target.value));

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

elBtnSim.addEventListener('click', toggleSimulation);

elBtnPacer.addEventListener('click', () => {
  pacer.setEnabled(!pacer.enabled);
  const isRunning = state.unlocked && state.lastTelemetry.spm > 0;
  setRunningDisplayMode(isRunning);
  elCornerPacerCard.classList.toggle('hidden', !pacer.enabled);
  elBtnPacer.classList.toggle('active', pacer.enabled);
  syncPacerMetronome(state.lastTelemetry.spm > 0, true);
});

elBtnPacerMinus.addEventListener('click', () => {
  pacer.adjustTargetSpm(-5);
  renderPacer(state.lastTelemetry);
  sendPacerSyncToPhone();
});

elBtnPacerPlus.addEventListener('click', () => {
  pacer.adjustTargetSpm(5);
  renderPacer(state.lastTelemetry);
  sendPacerSyncToPhone();
});

elBtnPacerBeat.addEventListener('click', () => {
  state.pacerBeatEnabled = !state.pacerBeatEnabled;
  elBtnPacerBeat.classList.toggle('active', state.pacerBeatEnabled);
  elBtnPacerBeat.textContent = state.pacerBeatEnabled ? '🔔 節拍' : '🔕 節拍';
  syncPacerMetronome(state.lastTelemetry.spm > 0);
  sendPacerSyncToPhone();
});

document.getElementById('btn-fullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.();
  } else {
    document.exitFullscreen?.();
  }
});

elBtnMute.addEventListener('click', () => {
  if (!state.playerReady || !state.player) return;
  state.muted = !state.muted;
  if (state.muted) {
    state.player.mute();
    elBtnMute.textContent = '🔇';
  } else {
    state.player.unMute();
    elBtnMute.textContent = '🔊';
  }
});

document.getElementById('btn-reset').addEventListener('click', () => {
  state.simSteps = 0;
  simActiveTimer.reset();
  mapper.reset();
  pacer.reset();
  if (state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'command', action: 'reset' }));
  }
  applyTelemetry({ steps: 0, spm: 0, distanceM: 0, elapsedSec: 0, isMoving: false });
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && document.activeElement?.tagName !== 'INPUT') {
    e.preventDefault();
    toggleSimulation();
  }
});

// Init
renderRouteList();
fetchSavedRoutes();
updateConnectionBadge();
renderPacer(state.lastTelemetry);
loadYouTubeIframeAPI();
connectWebSocket();
