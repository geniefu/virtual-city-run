import { spawn } from 'node:child_process';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const TEST_PORT = 3499;
const TEMP_ROUTES_FILE = path.join(os.tmpdir(), `virtual-city-run-routes-${Date.now()}.json`);
const TEMP_PRESET_ROUTES_FILE = path.join(os.tmpdir(), `virtual-city-run-presets-${Date.now()}.json`);
const TEMP_MUSIC_LIST_FILE = path.join(os.tmpdir(), `virtual-city-run-music-${Date.now()}.json`);
const TEMP_SETTINGS_FILE = path.join(os.tmpdir(), `virtual-city-run-settings-${Date.now()}.json`);
const TEMP_HISTORY_FILE = path.join(os.tmpdir(), `virtual-city-run-history-${Date.now()}.json`);
const TEMP_AI_CONFIG_FILE = path.join(os.tmpdir(), `virtual-city-run-ai-config-${Date.now()}.json`);

function httpsRequest(urlPath, method = 'GET', payload = null) {
  return new Promise((resolve, reject) => {
    const bodyStr = payload ? JSON.stringify(payload) : null;
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port: TEST_PORT,
        path: urlPath,
        method,
        rejectUnauthorized: false,
        headers: bodyStr
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) }
          : undefined,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function httpsGetJson(urlPath) {
  return httpsRequest(urlPath, 'GET');
}

async function runSmokeTest() {
  const proc = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      ROUTES_FILE: TEMP_ROUTES_FILE,
      PRESET_ROUTES_FILE: TEMP_PRESET_ROUTES_FILE,
      MUSIC_LIST_FILE: TEMP_MUSIC_LIST_FILE,
      SETTINGS_FILE: TEMP_SETTINGS_FILE,
      HISTORY_FILE: TEMP_HISTORY_FILE,
      AI_CONFIG_FILE: TEMP_AI_CONFIG_FILE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timeout')), 10000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('已啟動')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    proc.stderr.on('data', (chunk) => {
      process.stderr.write(chunk);
    });
    proc.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });

  try {
    // 1. Check TV page, Phone page, and /api/info
    const tvRes = await httpsGetJson('/');
    assert.equal(tvRes.status, 200);
    assert.ok(tvRes.body.includes('Virtual City Run v2.2.1'));
    assert.ok(tvRes.body.includes('btn-run-ai-analysis'));
    assert.ok(tvRes.body.includes('btn-open-ai-settings'));
    assert.ok(tvRes.body.includes('btn-copy-ai-prompt'));
    assert.ok(tvRes.body.includes('ai-send-to-self'));
    assert.ok(!tvRes.body.includes('data-smtp="outlook"'));
    assert.ok(!tvRes.body.includes('data-smtp="yahoo"'));
    assert.ok(!tvRes.body.includes('g3d-api-key-input'));
    assert.ok(!tvRes.body.includes('ai-scene-canvas'));

    const phoneRes = await httpsGetJson('/phone');
    assert.equal(phoneRes.status, 200);
    assert.ok(phoneRes.body.includes('RUN<span>PHONE</span>'));
    assert.ok(phoneRes.body.includes('v2.2.1'));
    assert.ok(!phoneRes.body.includes('btn-ph-copy-ai'), 'Phone should not have copy prompt button');
    assert.ok(phoneRes.body.includes('btn-manual-sync'), 'Phone should have manual sync button');
    assert.ok(phoneRes.body.includes('phone-history-date-chips'), 'Phone should have daily date chips');

    const infoRes = await httpsGetJson('/api/info');
    assert.equal(infoRes.status, 200);
    const info = JSON.parse(infoRes.body);
    assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(info.phoneUrl.startsWith('https://'));

    if (Array.isArray(info.interfaces) && info.interfaces.length >= 2) {
      const altNic = info.interfaces.find((n) => n.address !== info.selectedIp);
      if (altNic) {
        const altRes = await httpsGetJson(`/api/info?ip=${encodeURIComponent(altNic.address)}`);
        assert.equal(altRes.status, 200);
        const altInfo = JSON.parse(altRes.body);
        assert.equal(altInfo.selectedIp, altNic.address);
        assert.ok(altInfo.phoneUrl.includes(altNic.address));
        assert.notEqual(altInfo.qrDataUrl, info.qrDataUrl);
      }
    }

    // 2. Verify WebSocket Phone -> TV telemetry relay
    const tvWs = new WebSocket(`wss://127.0.0.1:${TEST_PORT}`, { rejectUnauthorized: false });
    const phoneWs = new WebSocket(`wss://127.0.0.1:${TEST_PORT}`, { rejectUnauthorized: false });

    await Promise.all([
      new Promise((r) => tvWs.once('open', r)),
      new Promise((r) => phoneWs.once('open', r)),
    ]);

    tvWs.send(JSON.stringify({ type: 'register', role: 'tv' }));
    phoneWs.send(JSON.stringify({ type: 'register', role: 'phone' }));

    const receivedTelemetry = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Telemetry relay timeout')), 4000);
      tvWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'telemetry' && msg.steps === 42 && msg.spm === 145) {
          clearTimeout(t);
          resolve(msg);
        }
      });
    });

    phoneWs.send(
      JSON.stringify({
        type: 'telemetry',
        steps: 42,
        spm: 145,
        distanceM: 30.2,
        elapsedSec: 18,
        isMoving: true,
      })
    );

    const relayed = await receivedTelemetry;
    assert.equal(relayed.steps, 42);
    assert.equal(relayed.spm, 145);

    // 3. Verify saved routes CRUD API
    const saveRes = await httpsRequest('/api/routes', 'POST', {
      url: 'https://www.youtube.com/watch?v=Et7O5-CzJZg',
      title: '東京夜跑測試',
      tags: ['夜景', '4K'],
    });
    assert.equal(saveRes.status, 201);
    const savedPayload = JSON.parse(saveRes.body);
    assert.equal(savedPayload.route.city, '東京夜跑測試');
    assert.deepEqual(savedPayload.route.tags, ['夜景', '4K']);

    const listRes = await httpsGetJson('/api/routes');
    assert.equal(listRes.status, 200);
    assert.equal(JSON.parse(listRes.body).routes.length, 1);

    const delRes = await httpsRequest(`/api/routes/${encodeURIComponent(savedPayload.route.id)}`, 'DELETE');
    assert.equal(delRes.status, 200);
    assert.equal(JSON.parse(delRes.body).routes.length, 0);

    // 3b. Verify deletable preset routes API
    const presetsRes = await httpsGetJson('/api/preset-routes');
    assert.equal(presetsRes.status, 200);
    const initialPresets = JSON.parse(presetsRes.body).routes;
    assert.equal(initialPresets.length, 5);
    assert.deepEqual(
      initialPresets.map((r) => r.videoId),
      ['3S9Z0NUJxH8', 'kZN2yTa1HcY', 'D6NRFaX-8TY', '4qc6QUlABOg', '2voVL_OOHck']
    );

    const delPresetRes = await httpsRequest(
      `/api/preset-routes/${encodeURIComponent(initialPresets[0].id)}`,
      'DELETE'
    );
    assert.equal(delPresetRes.status, 200);
    assert.equal(JSON.parse(delPresetRes.body).routes.length, 4);

    const resetPresetRes = await httpsRequest('/api/preset-routes/reset', 'POST');
    assert.equal(resetPresetRes.status, 200);
    assert.equal(JSON.parse(resetPresetRes.body).routes.length, 5);

    // 3c. Verify saved music playlist CRUD API
    const addMusicRes = await httpsRequest('/api/music', 'POST', {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: '160 BPM 熱血跑步音樂',
    });
    assert.equal(addMusicRes.status, 201);
    const addedMusic = JSON.parse(addMusicRes.body);
    assert.equal(addedMusic.item.title, '160 BPM 熱血跑步音樂');
    assert.equal(addedMusic.items.length, 1);

    const getMusicRes = await httpsGetJson('/api/music');
    assert.equal(getMusicRes.status, 200);
    assert.equal(JSON.parse(getMusicRes.body).items.length, 1);

    const delMusicRes = await httpsRequest(
      `/api/music/${encodeURIComponent(addedMusic.item.id)}`,
      'DELETE'
    );
    assert.equal(delMusicRes.status, 200);
    assert.equal(JSON.parse(delMusicRes.body).items.length, 0);

    // 4. Verify persistent user settings GET / PUT API
    const getDefRes = await httpsGetJson('/api/settings');
    assert.equal(getDefRes.status, 200);
    assert.equal(JSON.parse(getDefRes.body).settings.targetSpm, 150);

    const putRes = await httpsRequest('/api/settings', 'PUT', {
      strideLengthM: 0.85,
      targetSpm: 165,
      beatEnabled: true,
      soundStyle: 'mechanical',
      sensitivity: 'high',
      goalKm: 5,
      pacerGender: 'male',
    });
    assert.equal(putRes.status, 200);
    const savedSettings = JSON.parse(putRes.body).settings;
    assert.equal(savedSettings.strideLengthM, 0.85);
    assert.equal(savedSettings.targetSpm, 165);
    assert.equal(savedSettings.beatEnabled, true);
    assert.equal(savedSettings.soundStyle, 'mechanical');
    assert.equal(savedSettings.sensitivity, 'high');
    assert.equal(savedSettings.goalKm, 5);
    assert.equal(savedSettings.pacerGender, 'male');

    const verifyGetRes = await httpsGetJson('/api/settings');
    assert.equal(verifyGetRes.status, 200);
    assert.deepEqual(JSON.parse(verifyGetRes.body).settings, savedSettings);

    // 5. Verify run history CRUD + CSV export API
    const postHist1 = await httpsRequest('/api/history', 'POST', {
      id: 'run-smoke-1',
      date: '2026-12-06',
      startedAt: Date.now() - 60000,
      runnerName: '測試跑者',
      routeTitle: '京都・櫻吹雪古道',
      steps: 150,
      distanceKm: 0.11,
      elapsedSec: 60,
      caloriesKcal: 8.4,
      weightKg: 65,
      goalKm: 3,
      goalReached: false,
      lastSaveReason: 'first_minute',
    });
    assert.equal(postHist1.status, 200);
    assert.equal(JSON.parse(postHist1.body).records.length, 1);

    // Upsert same session id with updated distance & goalReached
    const postHist2 = await httpsRequest('/api/history', 'POST', {
      id: 'run-smoke-1',
      runnerName: '測試跑者',
      routeTitle: '京都・櫻吹雪古道',
      steps: 4200,
      distanceKm: 3.01,
      elapsedSec: 1200,
      caloriesKcal: 162.5,
      weightKg: 65,
      goalKm: 3,
      goalReached: true,
      lastSaveReason: 'goal',
    });
    assert.equal(postHist2.status, 200);
    const histAfterUpsert = JSON.parse(postHist2.body);
    assert.equal(histAfterUpsert.records.length, 1);
    assert.equal(histAfterUpsert.records[0].distanceKm, 3.01);
    assert.equal(histAfterUpsert.summary.totalCaloriesKcal, 162.5);

    const csvRes = await httpsGetJson('/api/history/export.csv?date=2026-12-06');
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.body.includes('2026-12-06'));
    assert.ok(csvRes.body.includes('京都・櫻吹雪古道'));
    assert.ok(csvRes.body.includes('162.5'));

    const dateQueryRes = await httpsGetJson('/api/history?date=2026-12-06');
    assert.equal(dateQueryRes.status, 200);
    const datePayload = JSON.parse(dateQueryRes.body);
    assert.equal(datePayload.records.length, 1);
    assert.deepEqual(datePayload.availableDates, ['2026-12-06']);

    const emptyDateRes = await httpsGetJson('/api/history?date=2026-12-01');
    assert.equal(emptyDateRes.status, 200);
    assert.equal(JSON.parse(emptyDateRes.body).records.length, 0);

    const delHistRes = await httpsRequest('/api/history/run-smoke-1', 'DELETE');
    assert.equal(delHistRes.status, 200);
    assert.equal(JSON.parse(delHistRes.body).records.length, 0);

    // 6. Verify server-side auto-save from WebSocket telemetry (even without TV POST /api/history)
    tvWs.send(
      JSON.stringify({
        type: 'session_meta',
        reset: true,
        sessionId: 'run-server-auto-1',
        startedAt: Date.now() - 65000,
        routeTitle: '日本・河津櫻 4K HDR 賞櫻',
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    phoneWs.send(
      JSON.stringify({
        type: 'telemetry',
        steps: 170,
        spm: 170,
        distanceM: 122.4,
        elapsedSec: 65,
        isMoving: true,
      })
    );
    await new Promise((r) => setTimeout(r, 120));
    const autoHistRes = await httpsGetJson('/api/history');
    assert.equal(autoHistRes.status, 200);
    const autoRecords = JSON.parse(autoHistRes.body).records;
    assert.equal(autoRecords.length, 1);
    assert.equal(autoRecords[0].id, 'run-server-auto-1');
    assert.equal(autoRecords[0].routeTitle, '日本・河津櫻 4K HDR 賞櫻');
    assert.equal(autoRecords[0].steps, 170);

    // 7. Verify manual phone update precedence over auto updates without duplicates (v2.2.1)
    const manualRes = await httpsRequest('/api/history/manual', 'POST', {
      id: 'run-server-auto-1',
      steps: 250,
      distanceKm: 0.25,
      elapsedSec: 90,
      caloriesKcal: 18.5,
      runnerName: '手機跑者',
    });
    assert.equal(manualRes.status, 200);
    const manualPayload = JSON.parse(manualRes.body);
    assert.equal(manualPayload.records.length, 1, 'Manual update must replace auto record, no duplicate');
    assert.equal(manualPayload.record.updateMode, 'manual');
    assert.equal(manualPayload.record.distanceKm, 0.25);

    // Subsequent auto update for same session must be ignored
    const laterAutoRes = await httpsRequest('/api/history', 'POST', {
      id: 'run-server-auto-1',
      steps: 220,
      distanceKm: 0.16,
      elapsedSec: 120,
      caloriesKcal: 15,
      updateMode: 'auto',
      lastSaveReason: 'minute',
    });
    assert.equal(laterAutoRes.status, 200);
    const laterAutoPayload = JSON.parse(laterAutoRes.body);
    assert.equal(laterAutoPayload.skipped, true);
    assert.equal(laterAutoPayload.records.length, 1);
    assert.equal(laterAutoPayload.records[0].distanceKm, 0.25);
    assert.equal(laterAutoPayload.records[0].updateMode, 'manual');

    // 8. Verify /api/ai/config GET & PUT secret masking + Gmail sendToSelf + Gemini 4 (v2.2.1)
    const aiPutRes = await httpsRequest('/api/ai/config', 'PUT', {
      geminiApiKey: 'AIzaSySmokeTestKey9999',
      geminiModel: 'gemini-4-hydrogen',
      weeklyEmailEnabled: true,
      sendToSelf: true,
      smtpUser: 'sender@gmail.com',
      smtpPass: 'secret-app-pass-16',
    });
    assert.equal(aiPutRes.status, 200);
    const aiCfg = JSON.parse(aiPutRes.body).config;
    assert.equal(aiCfg.hasGeminiApiKey, true);
    assert.equal(aiCfg.geminiModel, 'gemini-4-hydrogen');
    assert.equal(aiCfg.hasSmtpPass, true);
    assert.equal(aiCfg.weeklyEmailEnabled, true);
    assert.equal(aiCfg.sendToSelf, true);
    assert.equal(aiCfg.recipientEmail, 'sender@gmail.com');
    assert.equal(aiCfg.smtpHost, 'smtp.gmail.com');
    assert.ok(!aiPutRes.body.includes('AIzaSySmokeTestKey9999'));
    assert.ok(!aiPutRes.body.includes('secret-app-pass-16'));

    const aiGetRes = await httpsGetJson('/api/ai/config');
    assert.equal(aiGetRes.status, 200);
    assert.equal(JSON.parse(aiGetRes.body).config.recipientEmail, 'sender@gmail.com');

    tvWs.close();
    phoneWs.close();
    console.log('SMOKE_TEST_PASSED', { selectedIp: info.selectedIp, phoneUrl: info.phoneUrl });
  } finally {
    proc.kill();
    if (fs.existsSync(TEMP_ROUTES_FILE)) fs.unlinkSync(TEMP_ROUTES_FILE);
    if (fs.existsSync(TEMP_PRESET_ROUTES_FILE)) fs.unlinkSync(TEMP_PRESET_ROUTES_FILE);
    if (fs.existsSync(TEMP_MUSIC_LIST_FILE)) fs.unlinkSync(TEMP_MUSIC_LIST_FILE);
    if (fs.existsSync(TEMP_SETTINGS_FILE)) fs.unlinkSync(TEMP_SETTINGS_FILE);
    if (fs.existsSync(TEMP_HISTORY_FILE)) fs.unlinkSync(TEMP_HISTORY_FILE);
    if (fs.existsSync(TEMP_AI_CONFIG_FILE)) fs.unlinkSync(TEMP_AI_CONFIG_FILE);
  }
}

runSmokeTest().catch((err) => {
  console.error('SMOKE_TEST_FAILED:', err);
  process.exit(1);
});
