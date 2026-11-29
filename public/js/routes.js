/**
 * Curated 4K first-person city running/walking YouTube routes.
 * Users can also paste ANY YouTube URL in the TV UI.
 */
export const PRESET_ROUTES = [
  {
    id: 'tokyo-shibuya',
    city: '東京・澀谷與新宿',
    country: '日本',
    tag: '霓虹街景 4K',
    videoId: 'Et7O5-CzJZg',
    description: '漫步與慢跑穿梭於東京街頭，感受霓虹與都會節奏。',
  },
  {
    id: 'kyoto-arashiyama',
    city: '京都・古都街景',
    country: '日本',
    tag: '4K 60fps',
    videoId: 'arOQ7slh3pM',
    description: '沿著京都傳統街道與古都巷弄前進，沉浸式實景音效。',
  },
  {
    id: 'paris-seine',
    city: '巴黎・傍晚街頭漫遊',
    country: '法國',
    tag: '4K 60fps',
    videoId: '6BPuGeS6O4w',
    description: '穿越巴黎經典街道與浪漫暮色，享受歐洲城市慢跑。',
  },
  {
    id: 'nyc-central-park',
    city: '紐約・曼哈頓街頭',
    country: '美國',
    tag: '都會街景 4K',
    videoId: 'eZe4Q_58UTU',
    description: '第一人稱穿梭紐約曼哈頓街頭，感受大都會節奏。',
  },
  {
    id: 'swiss-alps',
    city: '瑞士・因特拉肯湖畔',
    country: '瑞士',
    tag: '虛擬慢跑 4K',
    videoId: '86bVEtj8W1c',
    description: '專為居家慢跑拍攝的瑞士湖光山色，開闊療癒。',
  },
  {
    id: 'taipei-city',
    city: '台北・街頭與夜市實景',
    country: '台灣',
    tag: '熟悉街景 4K',
    videoId: 'qcNXcFD9jRU',
    description: '台北在地街景第一人稱實拍，隨時開跑零距離。',
  },
];

/**
 * Extract an 11-character YouTube video ID from any standard YouTube URL or raw ID.
 */
export function extractYouTubeId(input) {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (url.hostname.includes('youtu.be')) {
      const id = url.pathname.replace(/^\/+/, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;

    const match = url.pathname.match(/\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  } catch {
    // Fallback regex
    const match = trimmed.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  }
  return null;
}

/**
 * Parse comma/space/hash-separated tag input into unique trimmed tags.
 */
export function parseTags(input) {
  if (Array.isArray(input)) {
    return [...new Set(input.map((t) => String(t).replace(/^#+/, '').trim()).filter(Boolean))].slice(0, 8);
  }
  if (!input) return [];
  return [
    ...new Set(
      String(input)
        .split(/[,，、;；]+/)
        .map((t) => t.replace(/^#+/, '').trim())
        .filter(Boolean)
    ),
  ].slice(0, 8);
}

/**
 * Pick a random next route when the current video finishes.
 * Prioritizes savedRoutes; falls back to presetRoutes when savedRoutes is empty.
 * Avoids repeating currentVideoId whenever more than one candidate exists.
 */
export function pickNextRandomRoute(savedRoutes = [], presetRoutes = PRESET_ROUTES, currentVideoId = '', randomFn = Math.random) {
  const primaryPool = Array.isArray(savedRoutes) && savedRoutes.length > 0 ? savedRoutes : presetRoutes;
  if (!Array.isArray(primaryPool) || primaryPool.length === 0) return null;

  const withoutCurrent = primaryPool.filter((r) => r.videoId !== currentVideoId);
  const candidates = withoutCurrent.length > 0 ? withoutCurrent : primaryPool;
  const idx = Math.min(candidates.length - 1, Math.max(0, Math.floor(randomFn() * candidates.length)));
  return candidates[idx];
}
