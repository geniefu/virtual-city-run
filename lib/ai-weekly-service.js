import tls from 'node:tls';
import nodemailer from 'nodemailer';
import { GoogleGenAI } from '@google/genai';
import {
  getLocalDateKey,
  filterRunHistoryByDate,
  summarizeRunHistory,
  buildAiCoachPrompt,
} from '../public/js/run-history.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const ALLOWED_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
];

const DEPRECATED_MODEL_RE = /^(gemini-(1\.5|2\.0|2\.5)-|gemini-4-argon$)/i;

export const DEFAULT_AI_EMAIL_CONFIG = {
  geminiApiKey: '',
  geminiModel: DEFAULT_GEMINI_MODEL,
  weeklyEmailEnabled: false,
  sendToSelf: true,
  recipientEmail: '',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPass: '',
  lastWeeklySentDate: '',
  lastWeeklySentAt: null,
  lastWeeklyStatus: '',
  lastReportText: '',
  lastReportAt: null,
  lastReportScope: '',
};

export function maskSecret(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}

export function sanitizeAiEmailConfig(input, base = DEFAULT_AI_EMAIL_CONFIG) {
  const safeBase =
    base && typeof base === 'object' ? { ...DEFAULT_AI_EMAIL_CONFIG, ...base } : { ...DEFAULT_AI_EMAIL_CONFIG };
  if (!input || typeof input !== 'object') {
    return safeBase;
  }

  const next = { ...safeBase };

  if (input.clearGeminiApiKey === true) {
    next.geminiApiKey = '';
  } else if (typeof input.geminiApiKey === 'string' && input.geminiApiKey.trim()) {
    next.geminiApiKey = input.geminiApiKey.trim().slice(0, 256);
  }

  if (typeof input.geminiModel === 'string' && input.geminiModel.trim()) {
    const cleanModel = input.geminiModel.trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
    if (cleanModel) {
      next.geminiModel = DEPRECATED_MODEL_RE.test(cleanModel) ? DEFAULT_GEMINI_MODEL : cleanModel;
    }
  } else if (DEPRECATED_MODEL_RE.test(next.geminiModel || '')) {
    next.geminiModel = DEFAULT_GEMINI_MODEL;
  }

  if (input.weeklyEmailEnabled !== undefined) {
    next.weeklyEmailEnabled = Boolean(input.weeklyEmailEnabled);
  }

  if (input.sendToSelf !== undefined) {
    next.sendToSelf = Boolean(input.sendToSelf);
  }

  if (typeof input.recipientEmail === 'string') {
    next.recipientEmail = input.recipientEmail.trim().slice(0, 160);
  }

  // Gmail-only SMTP configuration (STARTTLS on port 587)
  next.smtpHost = 'smtp.gmail.com';
  next.smtpPort = 587;
  next.smtpSecure = false;

  if (typeof input.smtpUser === 'string') {
    next.smtpUser = input.smtpUser.trim().slice(0, 160);
  }

  if (next.sendToSelf && next.smtpUser) {
    next.recipientEmail = next.smtpUser;
  }

  if (input.clearSmtpPass === true) {
    next.smtpPass = '';
  } else if (typeof input.smtpPass === 'string' && input.smtpPass.trim()) {
    next.smtpPass = input.smtpPass.trim().slice(0, 256);
  }

  if (typeof input.lastWeeklySentDate === 'string') {
    next.lastWeeklySentDate = input.lastWeeklySentDate.trim().slice(0, 16);
  }

  if (input.lastWeeklySentAt !== undefined) {
    next.lastWeeklySentAt = Number.isFinite(Number(input.lastWeeklySentAt)) ? Number(input.lastWeeklySentAt) : null;
  }

  if (typeof input.lastWeeklyStatus === 'string') {
    next.lastWeeklyStatus = input.lastWeeklyStatus.trim().slice(0, 300);
  }

  if (typeof input.lastReportText === 'string') {
    next.lastReportText = input.lastReportText.slice(0, 60000);
  }

  if (input.lastReportAt !== undefined) {
    next.lastReportAt = Number.isFinite(Number(input.lastReportAt)) ? Number(input.lastReportAt) : null;
  }

  if (typeof input.lastReportScope === 'string') {
    next.lastReportScope = input.lastReportScope.trim().slice(0, 120);
  }

  return next;
}

/**
 * Compute the 7-day weekly window [from, to] ending on `now`'s local date.
 * On Sunday 06:00, this covers Monday through Sunday (7 days).
 */
export function getWeeklyDateRange(now = new Date()) {
  const end = new Date(now.getTime());
  const start = new Date(now.getTime());
  start.setDate(start.getDate() - 6);
  return {
    from: getLocalDateKey(start.getTime()),
    to: getLocalDateKey(end.getTime()),
  };
}

/**
 * Return the next Sunday 06:00:00 local time Date.
 */
export function getNextSundaySixAm(now = new Date()) {
  const target = new Date(now.getTime());
  target.setSeconds(0, 0);
  const day = target.getDay(); // 0 = Sunday
  if (day === 0 && target.getHours() < 6) {
    target.setHours(6, 0, 0, 0);
    return target;
  }
  const daysUntilSunday = day === 0 ? 7 : 7 - day;
  target.setDate(target.getDate() + daysUntilSunday);
  target.setHours(6, 0, 0, 0);
  return target;
}

export function formatNextScheduleLabel(now = new Date()) {
  const next = getNextSundaySixAm(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())} (日) 06:00`;
}

/**
 * Determine whether the scheduled Sunday 06:00 weekly email should trigger now.
 */
export function shouldSendWeeklyReportNow(config, now = new Date()) {
  if (!config || !config.weeklyEmailEnabled) return false;
  const effectiveRecipient = config.sendToSelf ? config.smtpUser : config.recipientEmail;
  if (!effectiveRecipient || !config.smtpUser || !config.smtpPass) return false;
  if (now.getDay() !== 0) return false; // Must be Sunday
  if (now.getHours() < 6) return false; // Must be >= 06:00
  const todayKey = getLocalDateKey(now.getTime());
  if (config.lastWeeklySentDate === todayKey) return false; // Already sent today
  return true;
}

export function toPublicAiEmailConfig(config, now = new Date()) {
  const c = sanitizeAiEmailConfig(config, DEFAULT_AI_EMAIL_CONFIG);
  return {
    hasGeminiApiKey: Boolean(c.geminiApiKey),
    geminiApiKeyMasked: maskSecret(c.geminiApiKey),
    geminiModel: c.geminiModel,
    allowedModels: ALLOWED_GEMINI_MODELS,
    weeklyEmailEnabled: c.weeklyEmailEnabled,
    sendToSelf: c.sendToSelf,
    recipientEmail: c.sendToSelf ? c.smtpUser : c.recipientEmail,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: c.smtpUser,
    hasSmtpPass: Boolean(c.smtpPass),
    smtpPassMasked: maskSecret(c.smtpPass),
    lastWeeklySentDate: c.lastWeeklySentDate,
    lastWeeklySentAt: c.lastWeeklySentAt,
    lastWeeklyStatus: c.lastWeeklyStatus,
    nextScheduledLabel: formatNextScheduleLabel(now),
    lastReportText: c.lastReportText,
    lastReportAt: c.lastReportAt,
    lastReportScope: c.lastReportScope,
  };
}

async function invokeGeminiModel(client, modelName, prompt, timeoutMs) {
  let timer;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`Gemini API 回應逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`);
        err.code = 'ETIMEDOUT';
        reject(err);
      }, timeoutMs);
    });
    const interaction = await Promise.race([
      client.interactions.create({
        model: modelName,
        input: String(prompt || ''),
        store: false,
      }),
      timeoutPromise,
    ]);
    const text = String(interaction?.output_text || '').trim();
    if (!text) {
      throw new Error('Gemini API 未回傳有效報告內容，請稍後再試。');
    }
    return { text, model: modelName };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call the Google Gemini Interactions API via official @google/genai SDK.
 * Automatically falls back to `gemini-3.5-flash-lite` if the primary model hits
 * temporary 503 high demand, 404, or timeout so analysis stays fast and reliable.
 */
export async function generateGeminiReport({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  prompt,
  createClientImpl = (key) => new GoogleGenAI({ apiKey: key }),
  primaryTimeoutMs = 20000,
  fallbackTimeoutMs = 30000,
}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Error('尚未綁定 Gemini API Key，請先至「AI / 週報設定」輸入並儲存 API Key。');
  }
  const rawModel = String(model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const cleanModel = DEPRECATED_MODEL_RE.test(rawModel) ? DEFAULT_GEMINI_MODEL : rawModel;
  const client = createClientImpl(cleanKey);

  try {
    return await invokeGeminiModel(client, cleanModel, prompt, primaryTimeoutMs);
  } catch (err) {
    const status = Number(err?.status || err?.statusCode || 0);
    const apiMsg = err?.message || '未知錯誤';
    const isAuthErr =
      status === 400 || status === 401 || status === 403 || /API_KEY_INVALID|permission|unauthorized/i.test(apiMsg);
    const isQuotaErr = status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(apiMsg);
    const isRetryableOnFallback =
      cleanModel !== FALLBACK_GEMINI_MODEL &&
      !isAuthErr &&
      !isQuotaErr &&
      (status === 503 || status === 404 || err?.code === 'ETIMEDOUT' || /high demand|503|404|逾時/i.test(apiMsg));

    if (isRetryableOnFallback) {
      try {
        return await invokeGeminiModel(client, FALLBACK_GEMINI_MODEL, prompt, fallbackTimeoutMs);
      } catch (fbErr) {
        throw new Error(`Gemini API 請求失敗（已嘗試備援模型 ${FALLBACK_GEMINI_MODEL}）：${fbErr?.message || apiMsg}`);
      }
    }

    if (isAuthErr) {
      throw new Error(`Gemini API Key 驗證失敗或無權限：${apiMsg}`);
    }
    if (isQuotaErr) {
      throw new Error(`Gemini API 呼叫額度已達上限，請稍後再試：${apiMsg}`);
    }
    throw new Error(`Gemini API 請求失敗：${apiMsg}`);
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
 * Convert simple Markdown (headings, bold, bullet lists, paragraphs) to safe HTML for email rendering.
 */
export function simpleMarkdownToEmailHtml(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let inList = false;

  const formatInline = (text) =>
    escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code style="background:#f1f5f9;padding:1px 4px;border-radius:4px;">$1</code>');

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
      out.push(`<h4 style="margin:14px 0 6px;color:#0f172a;font-size:15px;">${formatInline(line.replace(/^###\s+/, ''))}</h4>`);
    } else if (/^##\s+/.test(line)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h3 style="margin:16px 0 8px;color:#0f172a;font-size:17px;border-bottom:1px solid #e2e8f0;padding-bottom:4px;">${formatInline(line.replace(/^##\s+/, ''))}</h3>`);
    } else if (/^#\s+/.test(line)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h2 style="margin:18px 0 8px;color:#0f172a;font-size:19px;">${formatInline(line.replace(/^#\s+/, ''))}</h2>`);
    } else if (/^[-*•]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      if (!inList) {
        out.push('<ul style="margin:6px 0 10px 18px;padding:0;line-height:1.7;">');
        inList = true;
      }
      const itemText = line.replace(/^([-*•]|\d+\.)\s+/, '');
      out.push(`<li style="margin-bottom:4px;">${formatInline(itemText)}</li>`);
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<p style="margin:6px 0;line-height:1.7;">${formatInline(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

/**
 * Build subject, plain text, and HTML email content for the weekly running report.
 */
export function buildWeeklyEmailContent({ records, range, aiReportText = '', aiNote = '' }) {
  const summary = summarizeRunHistory(records);
  const totalMin = Math.round((summary.totalElapsedSec || 0) / 60);
  const subject = `🏃 Virtual City Run 每週運動分析報告（${range.from} ~ ${range.to}）`;

  const rowsHtml = records.length
    ? records
        .map(
          (r) => `
        <tr>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(r.date || '')}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(r.routeTitle || '虛擬路線')}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${(Number(r.distanceKm) || 0).toFixed(2)} km</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${formatDurationClock(r.elapsedSec)}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${Math.round(Number(r.avgSpm) || 0)} SPM</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${Math.round(Number(r.caloriesKcal) || 0)} kcal</td>
        </tr>`
        )
        .join('')
    : `<tr><td colspan="6" style="padding:14px;text-align:center;color:#64748b;">本週尚無運動紀錄，下週一起出發跑起來！</td></tr>`;

  const aiSectionHtml = aiReportText
    ? `<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:18px;margin-top:20px;">
        <h2 style="margin:0 0 10px;color:#0284c7;font-size:18px;">🤖 Gemini AI 跑步教練分析與建議</h2>
        ${simpleMarkdownToEmailHtml(aiReportText)}
      </div>`
    : aiNote
      ? `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px 16px;margin-top:16px;color:#92400e;font-size:13px;">${escapeHtml(aiNote)}</div>`
      : '';

  const html = `
  <div style="font-family:'Segoe UI','Microsoft JhengHei',sans-serif;max-width:680px;margin:0 auto;color:#1e293b;background:#ffffff;padding:24px;">
    <div style="background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#ffffff;padding:20px 24px;border-radius:14px;">
      <div style="font-size:12px;letter-spacing:1.5px;opacity:0.8;">VIRTUAL CITY RUN · WEEKLY REPORT</div>
      <h1 style="margin:6px 0 4px;font-size:22px;">🏃 每週運動記錄分析報告</h1>
      <div style="font-size:13px;opacity:0.9;">統計區間：${escapeHtml(range.from)} ～ ${escapeHtml(range.to)}</div>
    </div>

    <table style="width:100%;border-collapse:separate;border-spacing:8px;margin-top:16px;">
      <tr>
        <td style="background:#f1f5f9;border-radius:10px;padding:12px;text-align:center;width:25%;">
          <div style="font-size:12px;color:#64748b;">本週跑步次數</div>
          <div style="font-size:20px;font-weight:700;color:#0f172a;">${summary.totalRuns} 次</div>
        </td>
        <td style="background:#f0fdf4;border-radius:10px;padding:12px;text-align:center;width:25%;">
          <div style="font-size:12px;color:#64748b;">累計距離</div>
          <div style="font-size:20px;font-weight:700;color:#15803d;">${summary.totalDistanceKm.toFixed(2)} km</div>
        </td>
        <td style="background:#eff6ff;border-radius:10px;padding:12px;text-align:center;width:25%;">
          <div style="font-size:12px;color:#64748b;">累計時間</div>
          <div style="font-size:20px;font-weight:700;color:#1d4ed8;">${totalMin} 分鐘</div>
        </td>
        <td style="background:#fff7ed;border-radius:10px;padding:12px;text-align:center;width:25%;">
          <div style="font-size:12px;color:#64748b;">消耗熱量</div>
          <div style="font-size:20px;font-weight:700;color:#ea580c;">${Math.round(summary.totalCaloriesKcal)} kcal</div>
        </td>
      </tr>
    </table>

    <h3 style="margin:20px 0 8px;font-size:16px;color:#0f172a;">📋 本週跑步明細</h3>
    <table style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead>
        <tr style="background:#f8fafc;color:#475569;">
          <th style="padding:8px;text-align:left;border-bottom:2px solid #cbd5e1;">日期</th>
          <th style="padding:8px;text-align:left;border-bottom:2px solid #cbd5e1;">路線</th>
          <th style="padding:8px;text-align:right;border-bottom:2px solid #cbd5e1;">距離</th>
          <th style="padding:8px;text-align:right;border-bottom:2px solid #cbd5e1;">時間</th>
          <th style="padding:8px;text-align:right;border-bottom:2px solid #cbd5e1;">步頻</th>
          <th style="padding:8px;text-align:right;border-bottom:2px solid #cbd5e1;">熱量</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    ${aiSectionHtml}

    <p style="margin-top:24px;font-size:12px;color:#94a3b8;text-align:center;">
      此郵件由 Virtual City Run v2.2.1 自動寄出（排程：每週日早上 06:00）。
    </p>
  </div>`;

  const textLines = [
    `Virtual City Run 每週運動分析報告（${range.from} ~ ${range.to}）`,
    `本週跑步次數：${summary.totalRuns} 次`,
    `累計距離：${summary.totalDistanceKm.toFixed(2)} km`,
    `累計時間：${totalMin} 分鐘`,
    `消耗熱量：${Math.round(summary.totalCaloriesKcal)} kcal`,
    '',
    ...(aiReportText ? ['=== Gemini AI 跑步教練分析與建議 ===', aiReportText] : [aiNote || '']),
  ];

  return {
    subject,
    html,
    text: textLines.join('\n').trim(),
    summary,
  };
}

/**
 * Generate (via Gemini if configured) and send the weekly running report email.
 */
export async function sendWeeklyReportEmail({
  config,
  allRecords,
  now = new Date(),
  createClientImpl,
  createTransportImpl = nodemailer.createTransport.bind(nodemailer),
}) {
  const effectiveRecipient = config.sendToSelf ? config.smtpUser : config.recipientEmail;
  if (!config.smtpUser || !config.smtpPass) {
    throw new Error('請先填寫 Gmail 信箱與 16 碼應用程式密碼。');
  }
  if (!effectiveRecipient) {
    throw new Error('請先設定收件人 Email 信箱（或勾選「寄給自己」）。');
  }

  const range = getWeeklyDateRange(now);
  const weekRecords = filterRunHistoryByDate(allRecords, { from: range.from, to: range.to });
  const summary = summarizeRunHistory(weekRecords);

  let aiReportText = '';
  let aiNote = '';

  if (weekRecords.length === 0) {
    aiNote = '本週尚無跑步紀錄，只要開始跑滿 1 分鐘或由手機手動更新紀錄，下週日早上 06:00 就會自動產出 AI 教練分析報告！';
  } else if (config.geminiApiKey) {
    try {
      const prompt = buildAiCoachPrompt(weekRecords, {
        filterDate: `本週（${range.from} ~ ${range.to}）`,
        summary,
      });
      const aiResult = await generateGeminiReport({
        apiKey: config.geminiApiKey,
        model: config.geminiModel,
        prompt,
        ...(createClientImpl ? { createClientImpl } : {}),
      });
      aiReportText = aiResult.text;
    } catch (err) {
      aiNote = `本次寄送時 Gemini AI 分析未成功（${err.message}），先為您附上本週完整數據摘要。`;
    }
  } else {
    aiNote = '尚未綁定 Gemini API Key，請於電腦端「AI / 週報設定」綁定 API Key，即可在每週報告中自動附上 AI 教練分析與課表建議。';
  }

  const emailContent = buildWeeklyEmailContent({
    records: weekRecords,
    range,
    aiReportText,
    aiNote,
  });

  let combinedCa;
  if (typeof tls.getCACertificates === 'function') {
    try {
      const defaults = tls.getCACertificates('default') || [];
      const system = tls.getCACertificates('system') || [];
      if (system.length > 0) {
        combinedCa = [...defaults, ...system];
      }
    } catch {
      // Fallback to Node default CA bundle
    }
  }

  const transporter = createTransportImpl({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
    auth: {
      user: config.smtpUser,
      pass: String(config.smtpPass || '').replace(/\s+/g, ''),
    },
    ...(combinedCa ? { tls: { ca: combinedCa } } : {}),
  });

  await transporter.sendMail({
    from: `"Virtual City Run" <${config.smtpUser}>`,
    to: effectiveRecipient,
    subject: emailContent.subject,
    text: emailContent.text,
    html: emailContent.html,
  });

  return {
    range,
    recordCount: weekRecords.length,
    aiIncluded: Boolean(aiReportText),
    aiNote,
    aiReportText,
    sentAt: now.getTime(),
    sentDateKey: getLocalDateKey(now.getTime()),
  };
}
