import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import selfsigned from 'selfsigned';
import QRCode from 'qrcode';
import { extractYouTubeId, parseTags } from './public/js/routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3443);
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');
const CERT_FILE = path.join(CERT_DIR, 'cert.pem');
const KEY_FILE = path.join(CERT_DIR, 'key.pem');
const CERT_META_FILE = path.join(CERT_DIR, 'meta.json');
const ROUTES_FILE = process.env.ROUTES_FILE || path.join(__dirname, 'data', 'saved-routes.json');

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
      lowerName.includes('zerotier');

    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        let score = 0;
        if (!isVirtual) score += 100;
        if (lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('wlan')) {
          score += 30;
        } else if (lowerName.includes('ethernet') || lowerName.includes('乙太')) {
          score += 20;
        }
        if (addr.address.startsWith('192.168.')) score += 15;
        else if (addr.address.startsWith('10.')) score += 10;
        else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) score += 5;

        candidates.push({ name, address: addr.address, score, isVirtual });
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
        if (data.role === 'tv' || data.role === 'phone') {
          ws.role = data.role;
          clients[ws.role].add(ws);
          broadcastStatus();
          if (ws.role === 'tv') {
            ws.send(JSON.stringify({ type: 'telemetry', ...latestTelemetry }));
          }
        }
        return;
      }

      if (data.type === 'telemetry') {
        latestTelemetry = {
          steps: Number(data.steps) || 0,
          spm: Number(data.spm) || 0,
          distanceM: Number(data.distanceM) || 0,
          elapsedSec: Number(data.elapsedSec) || 0,
          isMoving: Boolean(data.isMoving),
          source: data.source || 'phone',
          updatedAt: Date.now(),
        };
        broadcastTo('tv', { type: 'telemetry', ...latestTelemetry });
        return;
      }

      if (data.type === 'command') {
        // Relay commands between TV and Phone (e.g., reset session)
        if (ws.role === 'tv') {
          if (data.action === 'reset') {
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
          }
          broadcastTo('phone', data);
        } else if (ws.role === 'phone') {
          broadcastTo('tv', data);
        }
      }
    });

    ws.on('close', () => {
      if (ws.role && clients[ws.role]) {
        clients[ws.role].delete(ws);
        if (ws.role === 'phone' && clients.phone.size === 0) {
          latestTelemetry = { ...latestTelemetry, spm: 0, isMoving: false, updatedAt: Date.now() };
          broadcastTo('tv', { type: 'telemetry', ...latestTelemetry });
        }
        broadcastStatus();
      }
    });
  });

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
