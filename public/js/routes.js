/**
 * Curated 4K first-person city running/walking YouTube routes.
 * Users can also paste ANY YouTube URL in the TV UI.
 */
export const PRESET_ROUTES = [
  {
    id: 'tokyo-sumida-sakura',
    city: '東京・隅田川春天櫻花慢跑',
    country: '日本',
    tag: '櫻花實景 30分',
    videoId: '3S9Z0NUJxH8',
    url: 'https://youtu.be/3S9Z0NUJxH8?si=RN6Cp_llzoTE2_hP',
    description: '漫跑於東京隅田川春天櫻花大道，享受 30 分鐘療癒賞櫻路跑。',
  },
  {
    id: 'japan-kawazu-sakura',
    city: '日本・河津櫻 4K HDR 賞櫻',
    country: '日本',
    tag: '4K HDR',
    videoId: 'kZN2yTa1HcY',
    url: 'https://youtu.be/kZN2yTa1HcY?si=SgVze09wIrOK5S06',
    description: '高畫質 4K HDR 日本河津櫻花海實景，沉浸式春日慢跑體驗。',
  },
  {
    id: 'tokyo-imperial-ginza',
    city: '東京・皇居、丸之內與銀座環線',
    country: '日本',
    tag: '4K 城市路跑',
    videoId: 'D6NRFaX-8TY',
    url: 'https://youtu.be/D6NRFaX-8TY?si=Q35Tkfmd1a5EWjut',
    description: '經典東京皇居慢跑路線，串聯丸之內與銀座都會街景。',
  },
  {
    id: 'run-to-the-lake',
    city: '湖畔自然慢跑・Run to the Lake',
    country: '自然風景',
    tag: '湖畔實景',
    videoId: '4qc6QUlABOg',
    url: 'https://youtu.be/4qc6QUlABOg?si=JpqOK-bG_MH1CzYs',
    description: '朝著寧靜湖畔奔跑的開闊實景，適合放鬆步調與有氧慢跑。',
  },
  {
    id: 'belgium-vitrival-forest',
    city: '比利時・Vitrival 農村與森林慢跑',
    country: '比利時',
    tag: '森林農村',
    videoId: '2voVL_OOHck',
    url: 'https://youtu.be/2voVL_OOHck?si=Op-r6lxK2Vjflz2a',
    description: '穿梭比利時 Vitrival 鄉間小路與綠意森林，享受歐陸自然路跑。',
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


/**
 * Parse a YouTube single-video OR playlist URL (supports youtube.com, youtu.be, music.youtube.com).
 * Returns { type: 'playlist' | 'video', playlistId: string | null, videoId: string | null } or null.
 */
export function parseYouTubeMusicSource(input) {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (!trimmed) return null;

  let playlistId = null;
  const videoId = extractYouTubeId(trimmed);

  try {
    const url = new URL(trimmed);
    const listParam = url.searchParams.get('list');
    if (listParam && /^[a-zA-Z0-9_-]{10,}$/.test(listParam)) {
      playlistId = listParam;
    }
  } catch {
    const listMatch = trimmed.match(/[?&]list=([a-zA-Z0-9_-]{10,})/);
    if (listMatch) {
      playlistId = listMatch[1];
    } else if (/^(?:PL|OLAK|RD|UU|LL|FL)[a-zA-Z0-9_-]{8,}$/.test(trimmed)) {
      playlistId = trimmed;
    }
  }

  if (playlistId) {
    return { type: 'playlist', playlistId, videoId: videoId || null };
  }
  if (videoId) {
    return { type: 'video', playlistId: null, videoId };
  }
  return null;
}
