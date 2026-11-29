import { spawn } from 'node:child_process';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const TEST_PORT = 3499;
const TEMP_ROUTES_FILE = path.join(os.tmpdir(), `virtual-city-run-routes-${Date.now()}.json`);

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
    env: { ...process.env, PORT: String(TEST_PORT), ROUTES_FILE: TEMP_ROUTES_FILE },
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
    assert.ok(tvRes.body.includes('Virtual City Run'));

    const phoneRes = await httpsGetJson('/phone');
    assert.equal(phoneRes.status, 200);
    assert.ok(phoneRes.body.includes('RUN<span>PHONE</span>'));

    const infoRes = await httpsGetJson('/api/info');
    assert.equal(infoRes.status, 200);
    const info = JSON.parse(infoRes.body);
    assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(info.phoneUrl.startsWith('https://'));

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

    tvWs.close();
    phoneWs.close();
    console.log('SMOKE_TEST_PASSED', { selectedIp: info.selectedIp, phoneUrl: info.phoneUrl });
  } finally {
    proc.kill();
    if (fs.existsSync(TEMP_ROUTES_FILE)) fs.unlinkSync(TEMP_ROUTES_FILE);
  }
}

runSmokeTest().catch((err) => {
  console.error('SMOKE_TEST_FAILED:', err);
  process.exit(1);
});
