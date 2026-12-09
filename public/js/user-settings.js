export const USER_SETTINGS_STORAGE_KEY = 'virtual-city-run:user-settings:v1';

export const DEFAULT_USER_SETTINGS = {
  strideLengthM: 0.72,
  weightKg: 65,
  targetSpm: 150,
  beatEnabled: false,
  soundStyle: 'woodblock', // 'woodblock' | 'mechanical'
  sensitivity: 'medium', // 'high' | 'medium' | 'low'
  goalKm: 0,
  pacerEnabled: true,
  pacerGender: 'female', // 'female' | 'male'
  muted: false,
  ytMusicUrl: '',
  ytMusicEnabled: true,
  ytMusicVolume: 80,
};

/**
 * Sanitize and merge partial user settings onto an existing valid baseline.
 * Shared across Node server persistence and TV / Phone browser clients.
 */
export function sanitizeUserSettings(input, base = DEFAULT_USER_SETTINGS) {
  const safeBase =
    base && typeof base === 'object' ? { ...DEFAULT_USER_SETTINGS, ...base } : { ...DEFAULT_USER_SETTINGS };
  if (!input || typeof input !== 'object') {
    return safeBase;
  }

  const next = { ...safeBase };

  if (input.strideLengthM !== undefined) {
    const stride = Number(input.strideLengthM);
    if (Number.isFinite(stride)) {
      next.strideLengthM = Number(Math.max(0.4, Math.min(1.5, stride)).toFixed(2));
    }
  }

  if (input.weightKg !== undefined) {
    const weight = Number(input.weightKg);
    if (Number.isFinite(weight)) {
      next.weightKg = Math.round(Math.max(30, Math.min(200, weight)) * 10) / 10;
    }
  }

  if (input.targetSpm !== undefined) {
    const spm = Number(input.targetSpm);
    if (Number.isFinite(spm)) {
      next.targetSpm = Math.round(Math.max(80, Math.min(220, spm)));
    }
  }

  if (input.beatEnabled !== undefined) {
    next.beatEnabled = Boolean(input.beatEnabled);
  }

  if (input.soundStyle === 'woodblock' || input.soundStyle === 'mechanical') {
    next.soundStyle = input.soundStyle;
  }

  if (input.sensitivity === 'high' || input.sensitivity === 'medium' || input.sensitivity === 'low') {
    next.sensitivity = input.sensitivity;
  }

  if (input.goalKm !== undefined) {
    const goal = Number(input.goalKm);
    if (Number.isFinite(goal) && goal >= 0 && goal <= 100) {
      next.goalKm = Math.round(goal * 10) / 10;
    }
  }

  if (input.pacerEnabled !== undefined) {
    next.pacerEnabled = Boolean(input.pacerEnabled);
  }

  if (input.pacerGender === 'female' || input.pacerGender === 'male') {
    next.pacerGender = input.pacerGender;
  }

  if (input.muted !== undefined) {
    next.muted = Boolean(input.muted);
  }

  if (typeof input.ytMusicUrl === 'string') {
    next.ytMusicUrl = input.ytMusicUrl.trim().slice(0, 500);
  }

  if (input.ytMusicEnabled !== undefined) {
    next.ytMusicEnabled = Boolean(input.ytMusicEnabled);
  }

  if (input.ytMusicVolume !== undefined) {
    const vol = Number(input.ytMusicVolume);
    if (Number.isFinite(vol)) {
      next.ytMusicVolume = Math.round(Math.max(0, Math.min(100, vol)));
    }
  }

  return next;
}

export function readLocalSettings(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(USER_SETTINGS_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeUserSettings(JSON.parse(raw), DEFAULT_USER_SETTINGS);
  } catch {
    return null;
  }
}

export function writeLocalSettings(settings, storage = globalThis.localStorage) {
  try {
    storage?.setItem?.(USER_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
