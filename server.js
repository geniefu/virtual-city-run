import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import selfsigned from 'selfsigned';
import QRCode from 'qrcode';
import { PRESET_ROUTES, extractYouTubeId, parseTags, parseYouTubeMusicSource } from './public/js/routes.js';
import { DEFAULT_USER_SETTINGS, sanitizeUserSettings } from './public/js/user-settings.js';
import { MAX_RUNNERS, buildRosterSnapshot, sanitizeRunnerName } from './public/js/multi-runner.js';
import {
  CalorieEstimator,
  RunRecordScheduler,
  MIN_RECORD_SECONDS,
  getLocalDateKey,
  upsertRunRecord,
  summarizeRunHistory,
  runHistoryToCsv,
  filterRunHistoryByDate,
  getAvailableDates,
  buildAiCoachPrompt,
} from './public/js/run-history.js';
import { MilestoneTracker } from './public/js/run-session.js';
import {
  DEFAULT_AI_EMAIL_CONFIG,
  sanitizeAiEmailConfig,
  toPublicAiEmailConfig,
  getWeeklyDateRange,
  shouldSendWeeklyReportNow,
  generateGeminiReport,
  sendWeeklyReportEmail,
} from './lib/ai-weekly-service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3443);
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');
const CERT_FILE = path.join(CERT_DIR, 'cert.pem');
const KEY_FILE = path.join(CERT_DIR, 'key.pem');
const CERT_META_FILE = path.join(CERT_DIR, 'meta.json');
const ROUTES_FILE = process.env.ROUTES_FILE || path.join(__dirname, 'data', 'saved-routes.json');
const PRESET_ROUTES_FILE =
  process.env.PRESET_ROUTES_FILE || path.join(__dirname, 'data', 'preset-routes.json');
const MUSIC_LIST_FILE = process.env.MUSIC_LIST_FILE || path.join(__dirname, 'data', 'music-list.json');
const SETTINGS_FILE = process.env.SETTINGS_FILE || path.join(__dirname, 'data', 'user-settings.json');
const HISTORY_FILE = process.env.HISTORY_FILE || path.join(__dirname, 'data', 'run-history.json');
const AI_CONFIG_FILE = process.env.AI_CONFIG_FILE || path.join(__dirname, 'data', 'ai-email-config.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

/**
 * Find non-internal IPv4 addresses, prioritizing typical home Wi-Fi/Ethernet adapters.
 */
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    const lowerName = name.toLowerCase();
    const isVirtual =
      lowerName.includes('vethernet') ||
      lowerName.includes('virtual') ||
      lowerName.includes('vmware') ||
      lowerName.includes('vbox') ||
      lowerName.includes('hyper-v') ||
      lowerName.includes('wsl') ||
      lowerName.includes('docker') ||
      lowerName.includes('tailscale') ||
      lowerName.includes('zerotier') ||
      lowerName.includes('vpn') ||
      lowerName.includes('openvpn') ||
      lowerName.includes('norton') ||
      lowerName.includes('wireguard') ||
      lowerName.includes('nordlynx') ||
      lowerName.includes('wintun') ||
      lowerName.includes('tap-windows');

    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        if (addr.address.startsWith('169.254.')) continue; // Skip unusable APIPA link-local addresses
        const isHotspot = addr.address === '192.168.137.1';
        let score = 0;
        if (!isVirtual) score += 100;
        if (isHotspot) {
          score += 55;
        } else if (lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('wlan')) {
          score += 30;
        } else if (lowerName.includes('ethernet') || lowerName.includes('乙太')) {
          score += 20;
        }
        if (addr.address.startsWith('192.168.')) score += 15;
        else if (addr.address.startsWith('10.')) score += 10;
        else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) score += 5;

        const displayName = isHotspot ? `${name} - 行動熱點` : name;
        candidates.push({ name: displayName, address: addr.address, score, isVirtual, isHotspot });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * Generate or load a self-signed TLS certificate covering localhost + all current LAN IPs.
 */
async function ensureTlsCert(lanIps) {
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const ipKey = [...lanIps].sort().join(',');

  if (fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE) && fs.existsSync(CERT_META_FILE)) {
    try {
      const meta = JSON.parse(fs.readFileSync(CERT_META_FILE, 'utf8'));
      const ageDays = (Date.now() - (meta.createdAt || 0)) / (1000 * 60 * 60 * 24);
      if (meta.ipKey === ipKey && ageDays < 300) {
        return {
          key: fs.readFileSync(KEY_FILE, 'utf8'),
          cert: fs.readFileSync(CERT_FILE, 'utf8'),
        };
      }
    } catch {
      // Regenerate if metadata is corrupted
    }
  }

  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...lanIps.map((ip) => ({ type: 7, ip })),
  ];

  const attrs = [{ name: 'commonName', value: lanIps[0] || 'localhost' }];
  const pems = await selfsigned.generate(attrs, {
    days: 365,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      {
        name: 'keyUsage',
        keyCertSign: true,
        digitalSignature: true,
        nonRepudiation: true,
        keyEncipherment: true,
        dataEncipherment: true,
      },
      { name: 'subjectAltName', altNames },
    ],
  });

  fs.writeFileSync(KEY_FILE, pems.private, 'utf8');
  fs.writeFileSync(CERT_FILE, pems.cert, 'utf8');
  fs.writeFileSync(CERT_META_FILE, JSON.stringify({ ipKey, createdAt: Date.now() }, null, 2), 'utf8');
  return { key: pems.private, cert: pems.cert };
}

function loadSavedRoutes() {
  try {
    if (!fs.existsSync(ROUTES_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSavedRoutes(routes) {
  fs.mkdirSync(path.dirname(ROUTES_FILE), { recursive: true });
  fs.writeFileSync(ROUTES_FILE, JSON.stringify(routes, null, 2), 'utf8');
}

function loadUserSettings() {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return { ...DEFAULT_USER_SETTINGS };
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return sanitizeUserSettings(parsed, DEFAULT_USER_SETTINGS);
  } catch {
    return { ...DEFAULT_USER_SETTINGS };
  }
}

function writeUserSettings(settings) {
  const clean = sanitizeUserSettings(settings, DEFAULT_USER_SETTINGS);
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function loadRunHistory() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRunHistory(records) {
  fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(records, null, 2), 'utf8');
  return records;
}

function loadAiEmailConfig() {
  try {
    if (!fs.existsSync(AI_CONFIG_FILE)) return { ...DEFAULT_AI_EMAIL_CONFIG };
    const parsed = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
    return sanitizeAiEmailConfig(parsed, DEFAULT_AI_EMAIL_CONFIG);
  } catch {
    return { ...DEFAULT_AI_EMAIL_CONFIG };
  }
}

function writeAiEmailConfig(config) {
  const clean = sanitizeAiEmailConfig(config, DEFAULT_AI_EMAIL_CONFIG);
  fs.mkdirSync(path.dirname(AI_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function loadPresetRoutes() {
  try {
    if (!fs.existsSync(PRESET_ROUTES_FILE)) {
      return PRESET_ROUTES.map((r) => ({ ...r }));
    }
    const parsed = JSON.parse(fs.readFileSync(PRESET_ROUTES_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : PRESET_ROUTES.map((r) => ({ ...r }));
  } catch {
    return PRESET_ROUTES.map((r) => ({ ...r }));
  }
}

function writePresetRoutes(routes) {
  fs.mkdirSync(path.dirname(PRESET_ROUTES_FILE), { recursive: true });
  fs.writeFileSync(PRESET_ROUTES_FILE, JSON.stringify(routes, null, 2), 'utf8');
  return routes;
}

function loadMusicList() {
  try {
    if (!fs.existsSync(MUSIC_LIST_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(MUSIC_LIST_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeMusicList(items) {
  fs.mkdirSync(path.dirname(MUSIC_LIST_FILE), { recursive: true });
  fs.writeFileSync(MUSIC_LIST_FILE, JSON.stringify(items, null, 2), 'utf8');
  return items;
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function serveStatic(req, res) {
  const urlObj = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(urlObj.pathname);

  if (pathname === '/' || pathname === '/tv') {
    pathname = '/tv.html';
  } else if (pathname === '/phone' || pathname === '/mobile') {
    pathname = '/phone.html';
  }

  const resolvedPath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!resolvedPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolvedPath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolvedPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

async function main() {
  const lanList = getLanAddresses();
  const lanIps = lanList.map((item) => item.address);
  let activeCertIpKey = [...lanIps].sort().join(',');
  const { key, cert } = await ensureTlsCert(lanIps);

  const clients = {
    tv: new Set(),
    phone: new Set(),
  };

  let latestTelemetry = {
    steps: 0,
    spm: 0,
    distanceM: 0,
    elapsedSec: 0,
    isMoving: false,
    source: 'none',
    updatedAt: Date.now(),
  };

  // Server-side run history auto-save failsafe (ensures runs are always saved even if TV fetch fails or TV tab reloads)
  const initialSettings = loadUserSettings();
  const serverCalories = new CalorieEstimator(initialSettings.weightKg);
  const serverMilestones = new MilestoneTracker(initialSettings.goalKm);
  const serverScheduler = new RunRecordScheduler();
  let serverSession = {
    routeTitle: '虛擬城市路線',
    activeDateKey: getLocalDateKey(),
    runnerName: '跑者',
    lastTelemetry: { steps: 0, spm: 0, distanceM: 0, elapsedSec: 0 },
  };

  function resetServerSessionTrackers(nowMs = Date.now(), externalSessionId = null, externalStartedAt = null) {
    serverCalories.reset();
    serverMilestones.reset();
    serverScheduler.reset(Number.isFinite(Number(externalStartedAt)) ? Number(externalStartedAt) : nowMs);
    if (typeof externalSessionId === 'string' && externalSessionId.trim()) {
      serverScheduler.sessionId = externalSessionId.trim().slice(0, 64);
    }
    serverSession.lastTelemetry = { steps: 0, spm: 0, distanceM: 0, elapsedSec: 0 };
  }

  function persistServerSession(reason = 'server_minute', dateOverride = null) {
    const { steps, distanceM, elapsedSec } = serverSession.lastTelemetry;
    const hasProgress = elapsedSec >= MIN_RECORD_SECONDS || distanceM >= 1000 || serverScheduler.hasRecorded;
    if (!hasProgress || (steps <= 0 && elapsedSec <= 0)) return null;

    const currentSettings = loadUserSettings();
    serverCalories.setWeightKg(currentSettings.weightKg);
    serverMilestones.setGoalKm(currentSettings.goalKm);

    const payload = {
      id: serverScheduler.sessionId,
      date: dateOverride || serverSession.activeDateKey || getLocalDateKey(),
      startedAt: serverScheduler.startedAt,
      updatedAt: Date.now(),
      runnerName: serverSession.runnerName || '跑者',
      routeTitle: serverSession.routeTitle || '虛擬城市路線',
      steps,
      distanceKm: Number((distanceM / 1000).toFixed(2)),
      elapsedSec: Math.round(elapsedSec),
      caloriesKcal: serverCalories.getExactKcal(),
      weightKg: currentSettings.weightKg,
      goalKm: serverMilestones.goalKm,
      goalReached: Boolean(serverMilestones.goalAchieved || serverScheduler.goalRecorded),
      milestonesKm: [...serverScheduler.recordedMilestones],
      lastSaveReason: reason,
      updateMode: 'auto',
    };

    try {
      const current = loadRunHistory();
      const { record, records, skipped } = upsertRunRecord(current, payload);
      if (!skipped) {
        writeRunHistory(records);
      }
      serverScheduler.hasRecorded = true;
      return record;
    } catch (err) {
      console.error('[run-history] 伺服器自動存檔失敗:', err);
      return null;
    }
  }

  function buildSessionSyncPayload() {
    return {
      type: 'session_sync',
      sessionId: serverScheduler.sessionId,
      startedAt: serverScheduler.startedAt,
      date: serverSession.activeDateKey || getLocalDateKey(),
      routeTitle: serverSession.routeTitle || '虛擬城市路線',
    };
  }

  function broadcastSessionSync() {
    const msg = buildSessionSyncPayload();
    broadcastTo('phone', msg);
    broadcastTo('tv', msg);
  }

  function broadcastTo(role, payload) {
    const msg = JSON.stringify(payload);
    for (const ws of clients[role]) {
      if (ws.readyState === 1) {
        ws.send(msg);
      }
    }
  }

  function broadcastStatus() {
    const status = {
      type: 'connection_status',
      phoneCount: clients.phone.size,
      tvCount: clients.tv.size,
    };
    broadcastTo('tv', status);
    broadcastTo('phone', status);
  }

  const server = https.createServer({ key, cert }, async (req, res) => {
    const urlObj = new URL(req.url, `https://${req.headers.host || 'localhost'}`);

    if (urlObj.pathname === '/api/info') {
      const currentLan = getLanAddresses();
      const currentIpKey = currentLan.map((c) => c.address).sort().join(',');
      if (currentIpKey && currentIpKey !== activeCertIpKey) {
        try {
          const refreshed = await ensureTlsCert(currentLan.map((c) => c.address));
          server.setSecureContext(refreshed);
          activeCertIpKey = currentIpKey;
        } catch {
          // Keep existing TLS context if refresh fails
        }
      }
      const requestedIp = urlObj.searchParams.get('ip');
      const selectedIp =
        (requestedIp && currentLan.some((c) => c.address === requestedIp) ? requestedIp : null) ||
        currentLan[0]?.address ||
        '127.0.0.1';
      const phoneUrl = `https://${selectedIp}:${PORT}/phone`;
      const qrDataUrl = await QRCode.toDataURL(phoneUrl, {
        width: 280,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' },
      });

      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          port: PORT,
          selectedIp,
          phoneUrl,
          qrDataUrl,
          interfaces: currentLan.map((c) => ({
            name: c.name,
            address: c.address,
            isVirtual: c.isVirtual,
          })),
          phoneCount: clients.phone.size,
          tvCount: clients.tv.size,
        })
      );
      return;
    }

    if (urlObj.pathname === '/api/settings' && req.method === 'GET') {
      sendJson(res, 200, { settings: loadUserSettings() });
      return;
    }

    if (
      urlObj.pathname === '/api/settings' &&
      (req.method === 'PUT' || req.method === 'POST' || req.method === 'PATCH')
    ) {
      try {
        const body = await readJsonBody(req);
        const merged = sanitizeUserSettings(body, loadUserSettings());
        const saved = writeUserSettings(merged);
        serverCalories.setWeightKg(saved.weightKg);
        serverMilestones.setGoalKm(saved.goalKm);
        sendJson(res, 200, { settings: saved });
      } catch (err) {
        sendJson(res, 400, { error: err.message || '儲存設定失敗' });
      }
      return;
    }

    if (urlObj.pathname === '/api/preset-routes' && req.method === 'GET') {
      sendJson(res, 200, { routes: loadPresetRoutes() });
      return;
    }

    if (urlObj.pathname === '/api/preset-routes/reset' && req.method === 'POST') {
      const fresh = writePresetRoutes(PRESET_ROUTES.map((r) => ({ ...r })));
      sendJson(res, 200, { routes: fresh });
      return;
    }

    if (urlObj.pathname.startsWith('/api/preset-routes/') && req.method === 'DELETE') {
      const targetId = decodeURIComponent(urlObj.pathname.slice('/api/preset-routes/'.length));
      const current = loadPresetRoutes();
      const filtered = current.filter((r) => r.id !== targetId);
      writePresetRoutes(filtered);
      sendJson(res, 200, { routes: filtered });
      return;
    }

    if (urlObj.pathname === '/api/music' && req.method === 'GET') {
      sendJson(res, 200, { items: loadMusicList() });
      return;
    }

    if (urlObj.pathname === '/api/music' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const rawUrl = String(body.url || '').trim();
        const parsed = parseYouTubeMusicSource(rawUrl);
        if (!parsed) {
          sendJson(res, 400, { error: '請提供有效的 YouTube 音樂影片或播放清單網址' });
          return;
        }
        const key = parsed.type === 'playlist' ? `playlist:${parsed.playlistId}` : `video:${parsed.videoId}`;
        const defaultTitle =
          parsed.type === 'playlist'
            ? `音樂播放清單 (${parsed.playlistId.slice(0, 8)})`
            : `音樂影片 (${parsed.videoId})`;
        const title = String(body.title || '').trim() || defaultTitle;
        const items = loadMusicList();
        const existingIdx = items.findIndex((item) => item.key === key || item.url === rawUrl);
        const entry = {
          id: existingIdx >= 0 ? items[existingIdx].id : `music-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          key,
          title,
          url: rawUrl,
          type: parsed.type,
          videoId: parsed.videoId || null,
          playlistId: parsed.playlistId || null,
          createdAt: existingIdx >= 0 ? items[existingIdx].createdAt : Date.now(),
        };
        if (existingIdx >= 0) {
          items[existingIdx] = entry;
        } else {
          items.unshift(entry);
        }
        writeMusicList(items);
        sendJson(res, 201, { item: entry, items });
      } catch (err) {
        sendJson(res, 400, { error: err.message || '儲存音樂失敗' });
      }
      return;
    }

    if (urlObj.pathname.startsWith('/api/music/') && req.method === 'DELETE') {
      const targetId = decodeURIComponent(urlObj.pathname.slice('/api/music/'.length));
      const items = loadMusicList();
      const filtered = items.filter((item) => item.id !== targetId);
      writeMusicList(filtered);
      sendJson(res, 200, { items: filtered });
      return;
    }

    if (urlObj.pathname === '/api/history/export.csv' && req.method === 'GET') {
      const filterDate = (urlObj.searchParams.get('date') || '').trim();
      const from = (urlObj.searchParams.get('from') || '').trim();
      const to = (urlObj.searchParams.get('to') || '').trim();
      const allRecords = loadRunHistory();
      const filtered = filterRunHistoryByDate(allRecords, { date: filterDate, from, to });
      const csv = runHistoryToCsv(filtered);
      const filename = filterDate ? `virtual-city-run-${filterDate}.csv` : 'virtual-city-run-history.csv';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }

    if (urlObj.pathname === '/api/history' && req.method === 'GET') {
      const filterDate = (urlObj.searchParams.get('date') || '').trim();
      const from = (urlObj.searchParams.get('from') || '').trim();
      const to = (urlObj.searchParams.get('to') || '').trim();
      const allRecords = loadRunHistory();
      const filtered = filterRunHistoryByDate(allRecords, { date: filterDate, from, to });
      sendJson(res, 200, {
        records: filtered,
        summary: summarizeRunHistory(filtered),
        availableDates: getAvailableDates(allRecords),
        filterDate,
      });
      return;
    }

    if (
      urlObj.pathname === '/api/history/manual' &&
      (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH')
    ) {
      try {
        const body = await readJsonBody(req);
        const currentSettings = loadUserSettings();
        const targetId =
          typeof body.id === 'string' && body.id.trim()
            ? body.id.trim().slice(0, 64)
            : serverScheduler.sessionId;
        const payload = {
          ...body,
          id: targetId,
          date:
            typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date.trim())
              ? body.date.trim()
              : serverSession.activeDateKey || getLocalDateKey(),
          startedAt: Number.isFinite(Number(body.startedAt))
            ? Number(body.startedAt)
            : serverScheduler.startedAt,
          updatedAt: Date.now(),
          manualUpdatedAt: Date.now(),
          runnerName: body.runnerName || serverSession.runnerName || '跑者',
          routeTitle: body.routeTitle || serverSession.routeTitle || '虛擬城市路線',
          weightKg: body.weightKg !== undefined ? body.weightKg : currentSettings.weightKg,
          goalKm: body.goalKm !== undefined ? body.goalKm : currentSettings.goalKm,
          lastSaveReason: 'manual_phone',
          updateMode: 'manual',
        };
        const current = loadRunHistory();
        const { record, records, skipped } = upsertRunRecord(current, payload);
        if (!skipped) {
          writeRunHistory(records);
          serverScheduler.hasRecorded = true;
          broadcastTo('tv', { type: 'history_updated', record, source: 'manual' });
          broadcastTo('phone', { type: 'history_updated', record, source: 'manual' });
        }
        const summary = summarizeRunHistory(records);
        sendJson(res, 200, {
          record,
          records,
          summary,
          availableDates: getAvailableDates(records),
          skipped,
        });
      } catch (err) {
        sendJson(res, 400, { error: err.message || '手動更新跑步紀錄失敗' });
      }
      return;
    }

    if (
      urlObj.pathname === '/api/history' &&
      (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH')
    ) {
      try {
        const body = await readJsonBody(req);
        const current = loadRunHistory();
        const { record, records, skipped } = upsertRunRecord(current, body);
        if (!skipped) {
          writeRunHistory(records);
          if (record.updateMode === 'manual') {
            broadcastTo('tv', { type: 'history_updated', record, source: 'manual' });
          }
        }
        const summary = summarizeRunHistory(records);
        sendJson(res, 200, {
          record,
          records,
          summary,
          availableDates: getAvailableDates(records),
          skipped,
        });
      } catch (err) {
        sendJson(res, 400, { error: err.message || '儲存跑步紀錄失敗' });
      }
      return;
    }

    if (urlObj.pathname === '/api/ai/config' && req.method === 'GET') {
      sendJson(res, 200, { config: toPublicAiEmailConfig(loadAiEmailConfig()) });
      return;
    }

    if (
      urlObj.pathname === '/api/ai/config' &&
      (req.method === 'PUT' || req.method === 'POST' || req.method === 'PATCH')
    ) {
      try {
        const body = await readJsonBody(req);
        const merged = sanitizeAiEmailConfig(body, loadAiEmailConfig());
        const saved = writeAiEmailConfig(merged);
        sendJson(res, 200, { config: toPublicAiEmailConfig(saved) });
      } catch (err) {
        sendJson(res, 400, { error: err.message || '儲存 AI / 週報設定失敗' });
      }
      return;
    }

    if (urlObj.pathname === '/api/ai/analyze' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const config = loadAiEmailConfig();
        if (!config.geminiApiKey) {
          sendJson(res, 400, { error: '尚未綁定 Gemini API Key，請先點擊「⚙️ AI / 週報設定」綁定您的 API Key。' });
          return;
        }
        const scope = String(body.scope || '').trim();
        let filterDate = String(body.date || '').trim();
        let from = String(body.from || '').trim();
        let to = String(body.to || '').trim();
        let scopeLabel = '';

        if (scope === 'week') {
          const range = getWeeklyDateRange(new Date());
          from = range.from;
          to = range.to;
          filterDate = '';
          scopeLabel = `本週（${from} ~ ${to}）`;
        } else if (filterDate) {
          scopeLabel = `指定日期：${filterDate}`;
        } else if (from || to) {
          scopeLabel = `區間：${from || '...'} ~ ${to || '...'}`;
        } else {
          scopeLabel = '全部紀錄';
        }

        const allRecords = loadRunHistory();
        const filtered = filterRunHistoryByDate(allRecords, { date: filterDate, from, to });
        if (filtered.length === 0) {
          sendJson(res, 400, {
            error: `目前篩選範圍（${scopeLabel}）尚無跑步紀錄可供 AI 分析，請切換為「全部日期」或先完成一次跑步！`,
          });
          return;
        }

        const summary = summarizeRunHistory(filtered);
        const prompt = buildAiCoachPrompt(filtered, {
          filterDate: scope === 'week' ? scopeLabel : filterDate,
          summary,
        });
        const aiResult = await generateGeminiReport({
          apiKey: config.geminiApiKey,
          model: config.geminiModel,
          prompt,
        });
        const generatedAt = Date.now();
        writeAiEmailConfig({
          ...config,
          lastReportText: aiResult.text,
          lastReportAt: generatedAt,
          lastReportScope: `${scopeLabel}（${filtered.length} 筆）`,
        });

        sendJson(res, 200, {
          report: aiResult.text,
          model: aiResult.model,
          recordCount: filtered.length,
          scopeLabel: `${scopeLabel}（${filtered.length} 筆）`,
          generatedAt,
        });
      } catch (err) {
        sendJson(res, 502, { error: err.message || 'AI 分析報告產生失敗' });
      }
      return;
    }

    if (urlObj.pathname === '/api/ai/send-weekly-report' && req.method === 'POST') {
      try {
        const config = loadAiEmailConfig();
        const result = await sendWeeklyReportEmail({
          config,
          allRecords: loadRunHistory(),
          now: new Date(),
        });
        const saved = writeAiEmailConfig({
          ...config,
          lastWeeklySentAt: result.sentAt,
          lastWeeklyStatus: `手動寄送成功（${result.range.from} ~ ${result.range.to}，共 ${result.recordCount} 筆${result.aiIncluded ? '，含 AI 分析' : ''}）`,
        });
        sendJson(res, 200, {
          ok: true,
          ...result,
          config: toPublicAiEmailConfig(saved),
        });
      } catch (err) {
        let savedErrCfg = null;
        try {
          const config = loadAiEmailConfig();
          savedErrCfg = writeAiEmailConfig({
            ...config,
            lastWeeklyStatus: `寄送失敗：${err.message || '未知錯誤'}`,
          });
        } catch {
          // Ignore secondary save error
        }
        sendJson(res, 400, {
          error: err.message || '寄送每週報告失敗',
          ...(savedErrCfg ? { config: toPublicAiEmailConfig(savedErrCfg) } : {}),
        });
      }
      return;
    }

    if (urlObj.pathname === '/api/history' && req.method === 'DELETE') {
      const filterDate = (urlObj.searchParams.get('date') || '').trim();
      if (filterDate) {
        const remaining = loadRunHistory().filter((r) => r.date !== filterDate);
        writeRunHistory(remaining);
        sendJson(res, 200, {
          records: [],
          summary: summarizeRunHistory([]),
          availableDates: getAvailableDates(remaining),
          filterDate,
        });
      } else {
        writeRunHistory([]);
        sendJson(res, 200, {
          records: [],
          summary: summarizeRunHistory([]),
          availableDates: [],
          filterDate: '',
        });
      }
      return;
    }

    if (urlObj.pathname.startsWith('/api/history/') && req.method === 'DELETE') {
      const targetId = decodeURIComponent(urlObj.pathname.slice('/api/history/'.length));
      const filterDate = (urlObj.searchParams.get('date') || '').trim();
      const remaining = loadRunHistory().filter((r) => r.id !== targetId);
      writeRunHistory(remaining);
      const filtered = filterRunHistoryByDate(remaining, { date: filterDate });
      sendJson(res, 200, {
        records: filtered,
        summary: summarizeRunHistory(filtered),
        availableDates: getAvailableDates(remaining),
        filterDate,
      });
      return;
    }

    if (urlObj.pathname === '/api/routes' && req.method === 'GET') {
      sendJson(res, 200, { routes: loadSavedRoutes() });
      return;
    }

    if (urlObj.pathname === '/api/routes' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const videoId = extractYouTubeId(body.url || body.videoId);
        if (!videoId) {
          sendJson(res, 400, { error: '請提供有效的 YouTube 影片網址或 ID' });
          return;
        }
        const title = String(body.title || '').trim() || `收藏影片 (${videoId})`;
        const tags = parseTags(body.tags);
        const routes = loadSavedRoutes();
        const existingIdx = routes.findIndex((r) => r.videoId === videoId);
        const entry = {
          id: existingIdx >= 0 ? routes[existingIdx].id : `fav-${videoId}-${Date.now()}`,
          city: title,
          country: '我的收藏',
          tag: tags[0] || '自訂收藏',
          tags,
          videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          description: tags.length > 0 ? tags.map((t) => `#${t}`).join(' ') : '使用者收藏的跑步影片',
          saved: true,
          createdAt: existingIdx >= 0 ? routes[existingIdx].createdAt : Date.now(),
        };

        if (existingIdx >= 0) {
          routes[existingIdx] = entry;
        } else {
          routes.unshift(entry);
        }
        writeSavedRoutes(routes);
        sendJson(res, 201, { route: entry, routes });
      } catch (err) {
        sendJson(res, 400, { error: err.message || '儲存失敗' });
      }
      return;
    }

    if (urlObj.pathname.startsWith('/api/routes/') && req.method === 'DELETE') {
      const targetId = decodeURIComponent(urlObj.pathname.slice('/api/routes/'.length));
      const routes = loadSavedRoutes();
      const filtered = routes.filter((r) => r.id !== targetId);
      writeSavedRoutes(filtered);
      sendJson(res, 200, { routes: filtered });
      return;
    }

    serveStatic(req, res);
  });

  const wss = new WebSocketServer({ server });
  const phoneRunners = new Map(); // ws -> runner record
  let runnerSeq = 0;

  function broadcastRoster(includeIdentities = false) {
    const snapshot = buildRosterSnapshot([...phoneRunners.values()]);
    broadcastTo('tv', { type: 'roster', runners: snapshot });
    if (includeIdentities) {
      const byId = new Map(snapshot.map((r) => [r.id, r]));
      for (const [sock, rec] of phoneRunners.entries()) {
        if (sock.readyState !== 1) continue;
        const info = byId.get(rec.id);
        if (info) {
          sock.send(
            JSON.stringify({
              type: 'runner_identity',
              id: info.id,
              slotIndex: info.slotIndex,
              name: info.name,
              color: info.color,
              isPacer: info.isPacer,
              runnerCount: snapshot.length,
            })
          );
        }
      }
    }
    return snapshot;
  }

  wss.on('connection', (ws) => {
    ws.role = null;

    ws.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (data.type === 'register') {
        if (ws.role && clients[ws.role]) {
          clients[ws.role].delete(ws);
        }
        if (data.role === 'phone') {
          if (!phoneRunners.has(ws) && phoneRunners.size >= MAX_RUNNERS) {
            ws.send(
              JSON.stringify({
                type: 'room_full',
                maxRunners: MAX_RUNNERS,
                message: `目前已有 ${MAX_RUNNERS} 位跑友連線（已達上限），請稍候再連線。`,
              })
            );
            return;
          }
          ws.role = 'phone';
          clients.phone.add(ws);
          if (!phoneRunners.has(ws)) {
            runnerSeq += 1;
            const slotNum = phoneRunners.size + 1;
            phoneRunners.set(ws, {
              id: `runner-${runnerSeq}`,
              joinedAt: Date.now() + runnerSeq * 0.001,
              name: sanitizeRunnerName(data.name, slotNum),
              steps: 0,
              spm: 0,
              distanceM: 0,
              elapsedSec: 0,
              isMoving: false,
            });
          } else if (data.name !== undefined) {
            const rec = phoneRunners.get(ws);
            rec.name = sanitizeRunnerName(data.name, 1);
          }
          broadcastStatus();
          broadcastRoster(true);
          ws.send(JSON.stringify(buildSessionSyncPayload()));
        } else if (data.role === 'tv') {
          ws.role = 'tv';
          clients.tv.add(ws);
          broadcastStatus();
          ws.send(JSON.stringify({ type: 'telemetry', ...latestTelemetry }));
          const snapshot = buildRosterSnapshot([...phoneRunners.values()]);
          ws.send(JSON.stringify({ type: 'roster', runners: snapshot }));
        }
        return;
      }

      if (data.type === 'set_name' && ws.role === 'phone') {
        const rec = phoneRunners.get(ws);
        if (rec) {
          const snapshotBefore = buildRosterSnapshot([...phoneRunners.values()]);
          const idx = snapshotBefore.findIndex((r) => r.id === rec.id);
          rec.name = sanitizeRunnerName(data.name, idx >= 0 ? idx + 1 : 1);
          broadcastRoster(true);
        }
        return;
      }

      if (data.type === 'session_meta' && ws.role === 'tv') {
        if (typeof data.routeTitle === 'string' && data.routeTitle.trim()) {
          serverSession.routeTitle = data.routeTitle.trim().slice(0, 80);
        }
        if (typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date.trim())) {
          serverSession.activeDateKey = data.date.trim();
        }
        if (data.reset) {
          resetServerSessionTrackers(Date.now(), data.sessionId, data.startedAt);
        } else {
          if (typeof data.sessionId === 'string' && data.sessionId.trim()) {
            serverScheduler.sessionId = data.sessionId.trim().slice(0, 64);
          }
          if (Number.isFinite(Number(data.startedAt))) {
            serverScheduler.startedAt = Number(data.startedAt);
          }
        }
        broadcastSessionSync();
        return;
      }

      if (data.type === 'telemetry') {
        const rec = phoneRunners.get(ws);
        if (rec) {
          rec.steps = Number(data.steps) || 0;
          rec.spm = Number(data.spm) || 0;
          rec.distanceM = Number(data.distanceM) || 0;
          rec.elapsedSec = Number(data.elapsedSec) || 0;
          rec.isMoving = Boolean(data.isMoving);
          if (typeof data.name === 'string' && data.name.trim()) {
            rec.name = sanitizeRunnerName(data.name, 1);
          }
        }

        const snapshot = broadcastRoster(false);
        if (snapshot.length <= 1) {
          latestTelemetry = {
            steps: Number(data.steps) || 0,
            spm: Number(data.spm) || 0,
            distanceM: Number(data.distanceM) || 0,
            elapsedSec: Number(data.elapsedSec) || 0,
            isMoving: Boolean(data.isMoving),
            source: data.source || 'phone',
            updatedAt: Date.now(),
          };
        } else {
          // Multi-runner mode: drive scene motion by pacer (or fastest active runner if pacer pauses briefly)
          const pacerRunner = snapshot[0];
          const maxSpm = snapshot.reduce((m, r) => Math.max(m, r.spm), 0);
          const anyMoving = snapshot.some((r) => r.isMoving || r.spm > 0);
          latestTelemetry = {
            steps: pacerRunner.steps,
            spm: pacerRunner.spm > 0 ? pacerRunner.spm : maxSpm,
            distanceM: pacerRunner.distanceM,
            elapsedSec: pacerRunner.elapsedSec,
            isMoving: anyMoving,
            source: 'multi-phone',
            updatedAt: Date.now(),
          };
        }
        broadcastTo('tv', { type: 'telemetry', ...latestTelemetry });

        // Server-side auto-save evaluation
        const todayKey = getLocalDateKey();
        if (todayKey !== serverSession.activeDateKey) {
          persistServerSession('daily_rollover', serverSession.activeDateKey);
          serverSession.activeDateKey = todayKey;
          resetServerSessionTrackers(Date.now());
          broadcastSessionSync();
        }
        const prevElapsed = serverSession.lastTelemetry.elapsedSec || 0;
        const nextElapsed = latestTelemetry.elapsedSec || 0;
        if (prevElapsed >= MIN_RECORD_SECONDS && nextElapsed < 10) {
          // Phone session was reset or reloaded after an active run; flush previous run first
          persistServerSession('phone_reset');
          resetServerSessionTrackers(Date.now());
          broadcastSessionSync();
        }
        const runnerNames = snapshot.map((r) => r.name).filter(Boolean).join('、');
        if (runnerNames) {
          serverSession.runnerName = runnerNames;
        }
        serverSession.lastTelemetry = {
          steps: latestTelemetry.steps,
          spm: latestTelemetry.spm,
          distanceM: latestTelemetry.distanceM,
          elapsedSec: latestTelemetry.elapsedSec,
        };
        serverCalories.update(latestTelemetry.elapsedSec, latestTelemetry.spm);
        const milestoneEvent = serverMilestones.evaluate(latestTelemetry.distanceM, latestTelemetry.elapsedSec);
        const saveEvent = serverScheduler.evaluate({
          elapsedSec: latestTelemetry.elapsedSec,
          milestoneEvent,
        });
        if (saveEvent.shouldSave) {
          persistServerSession(`server_${saveEvent.reason}`);
        }
        return;
      }

      if (data.type === 'command') {
        if (data.action === 'pacer_sync') {
          const patch = {};
          if (data.targetSpm !== undefined) patch.targetSpm = data.targetSpm;
          if (data.beatEnabled !== undefined) patch.beatEnabled = data.beatEnabled;
          if (data.strideLengthM !== undefined) patch.strideLengthM = data.strideLengthM;
          if (data.weightKg !== undefined) patch.weightKg = data.weightKg;
          if (Object.keys(patch).length > 0) {
            const saved = writeUserSettings(sanitizeUserSettings(patch, loadUserSettings()));
            serverCalories.setWeightKg(saved.weightKg);
          }
        }
        // Relay commands between TV and Phone (e.g., reset session)
        if (ws.role === 'tv') {
          if (data.action === 'reset') {
            persistServerSession('reset');
            resetServerSessionTrackers(Date.now());
            broadcastSessionSync();
            for (const rec of phoneRunners.values()) {
              rec.steps = 0;
              rec.spm = 0;
              rec.distanceM = 0;
              rec.elapsedSec = 0;
              rec.isMoving = false;
            }
            latestTelemetry = {
              steps: 0,
              spm: 0,
              distanceM: 0,
              elapsedSec: 0,
              isMoving: false,
              source: 'reset',
              updatedAt: Date.now(),
            };
            broadcastTo('tv', { type: 'telemetry', ...latestTelemetry });
            broadcastRoster(false);
          }
          broadcastTo('phone', data);
        } else if (ws.role === 'phone') {
          if (data.action === 'session_reset') {
            persistServerSession('phone_reset');
            resetServerSessionTrackers(Date.now());
            broadcastSessionSync();
          }
          broadcastTo('tv', data);
        }
      }
    });

    ws.on('close', () => {
      if (ws.role && clients[ws.role]) {
        clients[ws.role].delete(ws);
        if (ws.role === 'phone') {
          phoneRunners.delete(ws);
          const snapshot = broadcastRoster(true);
          if (snapshot.length === 0) {
            persistServerSession('disconnect');
            latestTelemetry = { ...latestTelemetry, spm: 0, isMoving: false, updatedAt: Date.now() };
            broadcastTo('tv', { type: 'telemetry', ...latestTelemetry });
          }
        }
        broadcastStatus();
      }
    });
  });

  // Weekly Sunday 06:00 AM automatic email report scheduler
  let weeklySendInFlight = false;
  let lastWeeklyFailureAt = 0;

  async function checkAndSendWeeklyReport() {
    if (weeklySendInFlight) return;
    const now = new Date();
    const config = loadAiEmailConfig();
    if (!shouldSendWeeklyReportNow(config, now)) return;
    // Backoff 30 minutes after a transient SMTP failure to avoid spamming
    if (lastWeeklyFailureAt && Date.now() - lastWeeklyFailureAt < 30 * 60 * 1000) return;

    weeklySendInFlight = true;
    try {
      const result = await sendWeeklyReportEmail({
        config,
        allRecords: loadRunHistory(),
        now,
      });
      lastWeeklyFailureAt = 0;
      writeAiEmailConfig({
        ...config,
        lastWeeklySentDate: result.sentDateKey,
        lastWeeklySentAt: result.sentAt,
        lastWeeklyStatus: `自動寄送成功（${result.range.from} ~ ${result.range.to}，共 ${result.recordCount} 筆${result.aiIncluded ? '，含 AI 分析' : ''}）`,
      });
      console.log(
        `[weekly-report] 週日 06:00 自動週報寄送成功 -> ${config.recipientEmail} (${result.range.from} ~ ${result.range.to})`
      );
    } catch (err) {
      lastWeeklyFailureAt = Date.now();
      console.error('[weekly-report] 自動寄送失敗:', err.message);
      try {
        writeAiEmailConfig({
          ...config,
          lastWeeklyStatus: `自動寄送失敗：${err.message || '未知錯誤'}`,
        });
      } catch {
        // Ignore
      }
    } finally {
      weeklySendInFlight = false;
    }
  }

  setTimeout(checkAndSendWeeklyReport, 5000);
  setInterval(checkAndSendWeeklyReport, 30 * 1000);

  server.listen(PORT, '0.0.0.0', () => {
    const primaryIp = lanList[0]?.address || '127.0.0.1';
    console.log('');
    console.log('=======================================================');
    console.log('  Virtual City Run 伺服器已啟動 (HTTPS + WSS)');
    console.log('=======================================================');
    console.log(`  電視端 (電腦瀏覽器): https://localhost:${PORT}/`);
    console.log(`  手機端 (iPhone 掃碼): https://${primaryIp}:${PORT}/phone`);
    console.log('-------------------------------------------------------');
    console.log('  提示：首次開啟會顯示自簽憑證警告，點選「進階 → 繼續前往」即可。');
    console.log('=======================================================');
    console.log('');
  });
}

main().catch((err) => {
  console.error('伺服器啟動失敗:', err);
  process.exit(1);
});
