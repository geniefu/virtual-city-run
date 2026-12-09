import test from 'node:test';
import assert from 'node:assert/strict';
import { StepDetector, ActiveTimer } from '../public/js/step-detector.js';
import { SpeedMapper } from '../public/js/speed-mapper.js';
import { VirtualPacer } from '../public/js/pacer.js';
import {
  PRESET_ROUTES,
  extractYouTubeId,
  parseTags,
  pickNextRandomRoute,
  parseYouTubeMusicSource,
} from '../public/js/routes.js';
import { MilestoneTracker, formatReportDuration, formatAvgPace } from '../public/js/run-session.js';
import {
  cadenceToMet,
  CalorieEstimator,
  RunRecordScheduler,
  upsertRunRecord,
  summarizeRunHistory,
  runHistoryToCsv,
  getLocalDateKey,
  filterRunHistoryByDate,
  getAvailableDates,
  buildAiCoachPrompt,
} from '../public/js/run-history.js';
import {
  DEFAULT_AI_EMAIL_CONFIG,
  sanitizeAiEmailConfig,
  toPublicAiEmailConfig,
  getWeeklyDateRange,
  getNextSundaySixAm,
  shouldSendWeeklyReportNow,
  generateGeminiReport,
  sendWeeklyReportEmail,
} from '../lib/ai-weekly-service.js';
import {
  DEFAULT_USER_SETTINGS,
  sanitizeUserSettings,
  readLocalSettings,
  writeLocalSettings,
} from '../public/js/user-settings.js';
import {
  MAX_RUNNERS,
  RUNNER_COLORS,
  formatSignedPacerGap,
  buildRosterSnapshot,
} from '../public/js/multi-runner.js';

/**
 * Helper: simulate 60Hz accelerometer samples with gravity + sine-wave running impact.
 */
function simulateRunning(detector, { spm, durationSec, amplitude = 4.2, startMs = 1000 }) {
  const sampleRateHz = 60;
  const totalSamples = Math.floor(durationSec * sampleRateHz);
  const freqHz = spm / 60;

  // Warmup stationary samples so baseline locks onto gravity (~9.81)
  let t = startMs;
  for (let i = 0; i < 60; i++) {
    detector.addSample(0.1, 9.81, -0.05, t);
    t += 1000 / sampleRateHz;
  }

  for (let i = 0; i < totalSamples; i++) {
    const sec = i / sampleRateHz;
    const wave = amplitude * Math.sin(2 * Math.PI * freqHz * sec);
    // Distribute across axes to test orientation independence
    const ax = 0.2 * wave;
    const ay = 9.81 + 0.85 * wave;
    const az = 0.48 * wave;
    detector.addSample(ax, ay, az, t);
    t += 1000 / sampleRateHz;
  }

  return t;
}

test('StepDetector accurately detects ~120 SPM jogging', () => {
  const detector = new StepDetector({ sensitivity: 'medium' });
  const endMs = simulateRunning(detector, { spm: 120, durationSec: 10 });
  const measuredSpm = detector.getCadence(endMs);

  assert.ok(detector.steps >= 18 && detector.steps <= 22, `Expected ~20 steps, got ${detector.steps}`);
  assert.ok(Math.abs(measuredSpm - 120) <= 6, `Expected ~120 SPM, got ${measuredSpm}`);
});

test('StepDetector accurately detects ~165 SPM fast running', () => {
  const detector = new StepDetector({ sensitivity: 'medium' });
  const endMs = simulateRunning(detector, { spm: 165, durationSec: 8, amplitude: 5.5 });
  const measuredSpm = detector.getCadence(endMs);

  assert.ok(Math.abs(measuredSpm - 165) <= 8, `Expected ~165 SPM, got ${measuredSpm}`);
});

test('StepDetector ignores minor stationary jitter and decays to 0 after stop', () => {
  const detector = new StepDetector({ sensitivity: 'medium', stopTimeoutMs: 2500 });
  let t = 1000;
  for (let i = 0; i < 120; i++) {
    // Tiny noise <= 0.3 m/s^2
    detector.addSample(0.15 * Math.sin(i), 9.81 + 0.2 * Math.cos(i), 0.1, t);
    t += 16.6;
  }
  assert.equal(detector.steps, 0);
  assert.equal(detector.getCadence(t), 0);

  // Now run, then pause beyond stopTimeoutMs
  const endRunMs = simulateRunning(detector, { spm: 130, durationSec: 5, startMs: t });
  assert.ok(detector.getCadence(endRunMs) > 100);
  assert.equal(detector.getCadence(endRunMs + 3000), 0);
});

test('SpeedMapper maps SPM zones and applies hysteresis cleanly', () => {
  const mapper = new SpeedMapper({ hysteresisSpm: 6 });

  const stopped = mapper.map(0);
  assert.equal(stopped.shouldPlay, false);

  const jog = mapper.map(125);
  assert.equal(jog.shouldPlay, true);
  assert.equal(jog.rate, 1.0);

  // Slightly above 135 boundary (138 < 135 + 6) should stay at 1.0x due to hysteresis
  const borderUp = mapper.map(138);
  assert.equal(borderUp.rate, 1.0);

  // Clearly above 135 + 6 -> jumps to 1.25x
  const faster = mapper.map(145);
  assert.equal(faster.rate, 1.25);

  // Slight dip to 132 (> 135 - 6) should stay at 1.25x
  const borderDown = mapper.map(132);
  assert.equal(borderDown.rate, 1.25);

  // Drop clearly below 129 -> returns to 1.0x
  const slower = mapper.map(125);
  assert.equal(slower.rate, 1.0);

  // Stop immediately pauses
  const stopAgain = mapper.map(0);
  assert.equal(stopAgain.shouldPlay, false);
});

test('SpeedMapper keeps playback rate fixed when fixedRate is set', () => {
  const mapper = new SpeedMapper({ hysteresisSpm: 6, fixedRate: 1.0 });

  assert.equal(mapper.map(0).shouldPlay, false);

  for (const spm of [60, 100, 130, 165, 210]) {
    const decision = mapper.map(spm);
    assert.equal(decision.shouldPlay, true);
    assert.equal(decision.rate, 1.0);
  }
});

test('VirtualPacer tracks gap distance, status, and target SPM adjustments', () => {
  const pacer = new VirtualPacer({ targetSpm: 150, strideLengthM: 0.72 });

  const idle = pacer.update({ spm: 0, distanceM: 0, elapsedSec: 0 });
  assert.equal(idle.status, 'idle');
  assert.equal(idle.pacerDistanceM, 0);

  // At 150 SPM and 0.72m stride, pacer runs 1.8 m/s -> 18m in 10s
  const onPace = pacer.update({ spm: 150, distanceM: 18, elapsedSec: 10 });
  assert.equal(onPace.status, 'on_pace');
  assert.ok(Math.abs(onPace.gapM) < 0.01);

  // Runner sprints ahead: after another 10s (total 20s -> pacer 36m), runner at 50m (+14m)
  const ahead = pacer.update({ spm: 175, distanceM: 50, elapsedSec: 20 });
  assert.equal(ahead.status, 'ahead');
  assert.ok(ahead.gapM > 10);
  assert.ok(ahead.userTrackPercent > 50);

  // Adjust target SPM mid-run and reset
  assert.equal(pacer.adjustTargetSpm(10), 160);
  pacer.reset();
  const afterReset = pacer.update({ spm: 0, distanceM: 0, elapsedSec: 0 });
  assert.equal(afterReset.pacerDistanceM, 0);
  assert.equal(afterReset.status, 'idle');
});

test('ActiveTimer counts only while running and pauses cleanly when stopped', () => {
  const timer = new ActiveTimer();

  // Idle before starting
  assert.equal(timer.tick(false, 1000), 0);
  assert.equal(timer.tick(false, 5000), 0);

  // Start running for 4 seconds
  assert.equal(timer.tick(true, 5000), 0);
  assert.equal(timer.tick(true, 7000), 2);
  assert.equal(timer.tick(true, 9000), 4);

  // Stop for 10 seconds -> timer stays at 4s
  assert.equal(timer.tick(false, 10000), 4);
  assert.equal(timer.tick(false, 20000), 4);

  // Resume running for 3 more seconds -> reaches 7s without jumping
  assert.equal(timer.tick(true, 20000), 4);
  assert.equal(timer.tick(true, 23000), 7);

  // Reset clears elapsed time
  timer.reset();
  assert.equal(timer.getElapsedSec(), 0);
});

test('extractYouTubeId and parseTags handle various formats cleanly', () => {
  assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=Et7O5-CzJZg'), 'Et7O5-CzJZg');
  assert.equal(extractYouTubeId('https://youtu.be/arOQ7slh3pM?t=30'), 'arOQ7slh3pM');
  assert.equal(extractYouTubeId('not-a-url'), null);

  assert.deepEqual(parseTags('海邊, 4K、#晨跑，海邊'), ['海邊', '4K', '晨跑']);
  assert.deepEqual(parseTags(''), []);
});

test('MilestoneTracker fires 1km reports and goal celebration cleanly', () => {
  const tracker = new MilestoneTracker(3);

  // Below 1km -> nothing
  assert.equal(tracker.evaluate(850, 300).milestoneKm, null);

  // Reach 1km in 6 minutes -> 1km progress report
  const m1 = tracker.evaluate(1020, 360);
  assert.equal(m1.goalJustReached, false);
  assert.equal(m1.milestoneKm, 1);
  assert.equal(m1.report.completedKm, 1);
  assert.equal(m1.report.durationText, '0小時6分');
  assert.equal(formatAvgPace(360, 1), '6.0分/公里');

  // Staying at 1.4km does not re-trigger 1km
  assert.equal(tracker.evaluate(1400, 500).milestoneKm, null);

  // Reach 2km
  const m2 = tracker.evaluate(2000, 720);
  assert.equal(m2.milestoneKm, 2);
  assert.equal(m2.goalJustReached, false);

  // Reach 3km goal -> goal celebration + progress report
  const m3 = tracker.evaluate(3010, 1080);
  assert.equal(m3.goalJustReached, true);
  assert.equal(m3.report.completedKm, 3);
  assert.equal(formatReportDuration(3720), '1小時2分');

  // Continue past goal to 4km -> normal 1km report, goal does not re-trigger
  const m4 = tracker.evaluate(4020, 1440);
  assert.equal(m4.goalJustReached, false);
  assert.equal(m4.milestoneKm, 4);
});

test('pickNextRandomRoute prioritizes savedRoutes and avoids current video', () => {
  const saved = [
    { id: 's1', videoId: 'AAA11111111' },
    { id: 's2', videoId: 'BBB22222222' },
  ];
  const presets = [
    { id: 'p1', videoId: 'CCC33333333' },
    { id: 'p2', videoId: 'DDD44444444' },
  ];

  // With saved routes, never picks preset and avoids current saved video
  const nextSaved = pickNextRandomRoute(saved, presets, 'AAA11111111', () => 0);
  assert.equal(nextSaved.videoId, 'BBB22222222');

  // Without saved routes, falls back to presets and avoids current preset
  const nextPreset = pickNextRandomRoute([], presets, 'CCC33333333', () => 0);
  assert.equal(nextPreset.videoId, 'DDD44444444');
});

test('PRESET_ROUTES contains the 5 configured YouTube running videos', () => {
  assert.equal(PRESET_ROUTES.length, 5);
  assert.deepEqual(
    PRESET_ROUTES.map((r) => r.videoId),
    ['3S9Z0NUJxH8', 'kZN2yTa1HcY', 'D6NRFaX-8TY', '4qc6QUlABOg', '2voVL_OOHck']
  );
  for (const r of PRESET_ROUTES) {
    assert.ok(r.id && r.city && r.url);
    assert.equal(extractYouTubeId(r.url), r.videoId);
  }
});

test('user-settings sanitizes, merges partial updates, and round-trips localStorage cleanly', () => {
  const updated = sanitizeUserSettings({
    strideLengthM: 0.85,
    targetSpm: 165,
    beatEnabled: true,
    soundStyle: 'mechanical',
    sensitivity: 'high',
    goalKm: 5,
    pacerEnabled: false,
    pacerGender: 'male',
    muted: true,
  });

  assert.equal(updated.strideLengthM, 0.85);
  assert.equal(updated.targetSpm, 165);
  assert.equal(updated.beatEnabled, true);
  assert.equal(updated.soundStyle, 'mechanical');
  assert.equal(updated.sensitivity, 'high');
  assert.equal(updated.goalKm, 5);
  assert.equal(updated.pacerEnabled, false);
  assert.equal(updated.pacerGender, 'male');
  assert.equal(updated.muted, true);

  // Partial update preserves previous settings and clamps invalid values
  const partial = sanitizeUserSettings({ targetSpm: 999, soundStyle: 'invalid' }, updated);
  assert.equal(partial.targetSpm, 220);
  assert.equal(partial.soundStyle, 'mechanical');
  assert.equal(partial.strideLengthM, 0.85);

  const mem = new Map();
  const mockStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  assert.equal(readLocalSettings(mockStorage), null);
  writeLocalSettings(partial, mockStorage);
  assert.deepEqual(readLocalSettings(mockStorage), partial);
  assert.equal(DEFAULT_USER_SETTINGS.strideLengthM, 0.72);
});


test('parseYouTubeMusicSource supports playlists, video+playlist, YT Music, single videos, and settings persistence', () => {
  const pl = parseYouTubeMusicSource('https://www.youtube.com/playlist?list=PL1234567890abcdef');
  assert.deepEqual(pl, { type: 'playlist', playlistId: 'PL1234567890abcdef', videoId: null });

  const vidWithPl = parseYouTubeMusicSource(
    'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDCLAK5uy_kset8DisdE7LSD4TNjEVvrKRTmG7a56sY'
  );
  assert.deepEqual(vidWithPl, {
    type: 'playlist',
    playlistId: 'RDCLAK5uy_kset8DisdE7LSD4TNjEVvrKRTmG7a56sY',
    videoId: 'dQw4w9WgXcQ',
  });

  const single = parseYouTubeMusicSource('https://youtu.be/dQw4w9WgXcQ');
  assert.deepEqual(single, { type: 'video', playlistId: null, videoId: 'dQw4w9WgXcQ' });

  assert.equal(parseYouTubeMusicSource('not-a-valid-url'), null);

  const saved = sanitizeUserSettings({
    ytMusicUrl: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
    ytMusicEnabled: false,
    ytMusicVolume: 65,
    muted: true,
  });
  assert.equal(saved.ytMusicUrl, 'https://www.youtube.com/playlist?list=PL1234567890abcdef');
  assert.equal(saved.ytMusicEnabled, false);
  assert.equal(saved.ytMusicVolume, 65);
  assert.equal(saved.muted, true);
});


test('multi-runner roster assigns first phone as pacer, distinct colors, signed gaps, and enforces 6-runner cap', () => {
  assert.equal(MAX_RUNNERS, 6);
  assert.equal(RUNNER_COLORS.length, 6);

  const raw = [
    { id: 'r2', joinedAt: 200, name: '小華', distanceM: 1025, elapsedSec: 300, spm: 162, isMoving: true },
    { id: 'r1', joinedAt: 100, name: '小明', distanceM: 1000, elapsedSec: 300, spm: 155, isMoving: true },
    { id: 'r3', joinedAt: 300, name: '', distanceM: 960, elapsedSec: 300, spm: 145, isMoving: true },
    { id: 'r4', joinedAt: 400, name: '美美', distanceM: 1000, elapsedSec: 300, spm: 155, isMoving: true },
    { id: 'r5', joinedAt: 500, name: '阿強', distanceM: 880, elapsedSec: 300, spm: 130, isMoving: true },
    { id: 'r6', joinedAt: 600, name: '小芬', distanceM: 1050, elapsedSec: 300, spm: 170, isMoving: true },
    { id: 'r7', joinedAt: 700, name: '第7人應被截斷', distanceM: 1200, elapsedSec: 300, spm: 180, isMoving: true },
  ];

  const roster = buildRosterSnapshot(raw);
  assert.equal(roster.length, 6);
  // First joined (r1) is Pacer
  assert.equal(roster[0].id, 'r1');
  assert.equal(roster[0].isPacer, true);
  assert.equal(roster[0].gapText, '領跑基準');

  // Ahead of pacer -> positive '+'
  assert.equal(roster[1].id, 'r2');
  assert.equal(roster[1].isPacer, false);
  assert.equal(roster[1].gapText, '+25m');
  assert.equal(roster[1].gapState, 'ahead');

  // Behind pacer -> negative '-' and fallback default name
  assert.equal(roster[2].id, 'r3');
  assert.equal(roster[2].name, '跑者 3');
  assert.equal(roster[2].gapText, '-40m');
  assert.equal(roster[2].gapState, 'behind');

  // Tied with pacer -> '0m'
  assert.equal(roster[3].gapText, '0m');
  assert.equal(roster[3].gapState, 'even');

  // All 6 runners get distinct border colors
  assert.equal(new Set(roster.map((r) => r.color)).size, 6);
  assert.equal(formatSignedPacerGap(500, 520, false).text, '-20m');
  assert.equal(formatSignedPacerGap(535, 520, false).text, '+15m');
});

test('CalorieEstimator calculates MET-based kcal dynamically, ignores paused time, and respects weightKg', () => {
  assert.equal(cadenceToMet(0), 0);
  assert.equal(cadenceToMet(135), 6.0);
  assert.equal(cadenceToMet(155), 7.5);
  assert.equal(cadenceToMet(175), 9.0);
  assert.equal(cadenceToMet(185), 10.5);

  const cal = new CalorieEstimator(70);
  // Simulate 60 seconds at 150 SPM (MET 7.5) in 10s increments
  for (let t = 10; t <= 60; t += 10) {
    cal.update(t, 150, 70);
  }
  // 7.5 * 70 * (60 / 3600) = 8.75 kcal
  assert.ok(Math.abs(cal.caloriesKcal - 8.75) < 0.05, `Expected ~8.75 kcal, got ${cal.caloriesKcal}`);

  // Paused (spm = 0, elapsed frozen) should not add calories
  cal.update(60, 0, 70);
  assert.ok(Math.abs(cal.caloriesKcal - 8.75) < 0.05);

  // Settings sanitization clamps weightKg cleanly
  assert.equal(sanitizeUserSettings({ weightKg: 72.5 }).weightKg, 72.5);
  assert.equal(sanitizeUserSettings({ weightKg: 10 }).weightKg, 30);
  assert.equal(sanitizeUserSettings({ weightKg: 300 }).weightKg, 200);
});

test('RunRecordScheduler records starting at 60s, updates every minute, and triggers immediately on whole km or goal', () => {
  const sched = new RunRecordScheduler();
  // Before 1 minute, no save
  assert.equal(sched.evaluate({ elapsedSec: 30 }).shouldSave, false);
  assert.equal(sched.evaluate({ elapsedSec: 59 }).shouldSave, false);

  // At 60s -> first_minute save
  const r1 = sched.evaluate({ elapsedSec: 60 });
  assert.equal(r1.shouldSave, true);
  assert.equal(r1.reason, 'first_minute');

  // Within same minute -> no duplicate save
  assert.equal(sched.evaluate({ elapsedSec: 95 }).shouldSave, false);

  // At 120s -> minute save
  const r2 = sched.evaluate({ elapsedSec: 120 });
  assert.equal(r2.shouldSave, true);
  assert.equal(r2.reason, 'minute');

  // Whole km reached at 145s -> immediate km save
  const rKm = sched.evaluate({
    elapsedSec: 145,
    milestoneEvent: { goalJustReached: false, milestoneKm: 1 },
  });
  assert.equal(rKm.shouldSave, true);
  assert.equal(rKm.reason, 'km');

  // Goal reached -> immediate goal save
  const rGoal = sched.evaluate({
    elapsedSec: 280,
    milestoneEvent: { goalJustReached: true, milestoneKm: 3 },
  });
  assert.equal(rGoal.shouldSave, true);
  assert.equal(rGoal.reason, 'goal');

  // Upsert, summarize, and CSV export
  let list = [];
  ({ records: list } = upsertRunRecord(list, {
    id: r1.sessionId,
    startedAt: 1700000000000,
    routeTitle: '京都・櫻吹雪古道',
    runnerName: '小明',
    steps: 900,
    distanceKm: 0.65,
    elapsedSec: 60,
    caloriesKcal: 8.8,
    weightKg: 70,
    goalKm: 3,
    goalReached: false,
  }));
  // Update same session id
  ({ records: list } = upsertRunRecord(list, {
    id: r1.sessionId,
    routeTitle: '京都・櫻吹雪古道',
    runnerName: '小明',
    steps: 4200,
    distanceKm: 3.02,
    elapsedSec: 280,
    caloriesKcal: 42.5,
    weightKg: 70,
    goalKm: 3,
    goalReached: true,
    milestonesKm: [1, 2, 3],
  }));
  assert.equal(list.length, 1);
  assert.equal(list[0].distanceKm, 3.02);
  assert.equal(list[0].goalReached, true);

  const summary = summarizeRunHistory(list);
  assert.equal(summary.totalRuns, 1);
  assert.equal(summary.totalDistanceKm, 3.02);
  assert.equal(summary.totalCaloriesKcal, 42.5);

  const csv = runHistoryToCsv(list);
  assert.ok(csv.startsWith('\uFEFF日期,日期時間,'));
  assert.ok(csv.includes('京都・櫻吹雪古道'));
  assert.ok(csv.includes('42.5'));

  // Date filtering and availableDates
  ({ records: list } = upsertRunRecord(list, {
    id: 'run-day-2',
    date: '2026-12-06',
    startedAt: new Date(2026, 11, 6, 8, 30).getTime(),
    routeTitle: '太魯閣峽谷',
    steps: 1500,
    distanceKm: 1.1,
    elapsedSec: 600,
    caloriesKcal: 85,
  }));
  ({ records: list } = upsertRunRecord(list, {
    id: 'run-day-1',
    date: '2026-12-05',
    startedAt: new Date(2026, 11, 5, 19, 0).getTime(),
    routeTitle: '加拿大・阿岡昆',
    steps: 2000,
    distanceKm: 1.5,
    elapsedSec: 800,
    caloriesKcal: 110,
  }));
  assert.equal(getLocalDateKey(new Date(2026, 11, 6, 9, 5).getTime()), '2026-12-06');
  const dec6 = filterRunHistoryByDate(list, { date: '2026-12-06' });
  assert.equal(dec6.length, 1);
  assert.equal(dec6[0].routeTitle, '太魯閣峽谷');
  const dates = getAvailableDates(list);
  assert.ok(dates.includes('2026-12-06') && dates.includes('2026-12-05'));

  const prompt = buildAiCoachPrompt(dec6, { filterDate: '2026-12-06' });
  assert.ok(prompt.includes('指定日期：2026-12-06'));
  assert.ok(prompt.includes('太魯閣峽谷'));
  assert.ok(prompt.includes('下週個人化居家跑步課表'));
});

test('upsertRunRecord enforces manual update precedence over auto updates without duplicates (v2.2.1)', () => {
  let list = [];
  let res;

  // 1. Auto save creates 1 record
  res = upsertRunRecord(list, {
    id: 'run-session-abc',
    date: '2026-12-09',
    startedAt: 1796800000000,
    runnerName: '小明',
    routeTitle: '東京隅田川',
    steps: 1000,
    distanceKm: 0.72,
    elapsedSec: 360,
    caloriesKcal: 45,
    updateMode: 'auto',
    lastSaveReason: 'minute',
  });
  list = res.records;
  assert.equal(res.skipped, false);
  assert.equal(list.length, 1);
  assert.equal(list[0].updateMode, 'auto');

  // 2. Manual update from phone replaces the same session record (no duplicate!)
  res = upsertRunRecord(list, {
    id: 'run-session-abc',
    date: '2026-12-09',
    runnerName: '小明',
    routeTitle: '東京隅田川',
    steps: 1200,
    distanceKm: 1.05,
    elapsedSec: 400,
    caloriesKcal: 62,
    updateMode: 'manual',
    lastSaveReason: 'manual_phone',
  });
  list = res.records;
  assert.equal(res.skipped, false);
  assert.equal(list.length, 1);
  assert.equal(list[0].updateMode, 'manual');
  assert.equal(list[0].distanceKm, 1.05);
  assert.equal(list[0].steps, 1200);

  // 3. Subsequent auto save for same session MUST be skipped (manual takes precedence, no duplicate!)
  res = upsertRunRecord(list, {
    id: 'run-session-abc',
    date: '2026-12-09',
    runnerName: '小明',
    routeTitle: '東京隅田川',
    steps: 1150,
    distanceKm: 0.83,
    elapsedSec: 420,
    caloriesKcal: 54,
    updateMode: 'auto',
    lastSaveReason: 'server_minute',
  });
  list = res.records;
  assert.equal(res.skipped, true);
  assert.equal(list.length, 1);
  assert.equal(list[0].updateMode, 'manual');
  assert.equal(list[0].distanceKm, 1.05);
  assert.equal(list[0].steps, 1200);

  // 4. Another manual update CAN overwrite the previous manual record (still 1 record)
  res = upsertRunRecord(list, {
    id: 'run-session-abc',
    date: '2026-12-09',
    runnerName: '小明',
    routeTitle: '東京隅田川',
    steps: 2000,
    distanceKm: 1.5,
    elapsedSec: 600,
    caloriesKcal: 90,
    updateMode: 'manual',
    lastSaveReason: 'manual_phone',
  });
  list = res.records;
  assert.equal(res.skipped, false);
  assert.equal(list.length, 1);
  assert.equal(list[0].distanceKm, 1.5);
  assert.equal(list[0].updateMode, 'manual');
});

test('AI & Weekly Sunday 06:00 email config, schedule logic, Gemini call, and mail delivery (v2.2.1)', async () => {
  const saved = sanitizeAiEmailConfig(
    {
      geminiApiKey: 'AIzaSyTestKey1234567890',
      geminiModel: 'gemini-4-hydrogen',
      weeklyEmailEnabled: true,
      sendToSelf: true,
      smtpUser: 'myrunner@gmail.com',
      smtpPass: 'abcd-efgh-ijkl-mnop',
    },
    DEFAULT_AI_EMAIL_CONFIG
  );

  // Deprecated 2.x models auto-migrate to gemini-4-hydrogen
  const migrated = sanitizeAiEmailConfig({ geminiModel: 'gemini-2.5-flash' }, DEFAULT_AI_EMAIL_CONFIG);
  assert.equal(migrated.geminiModel, 'gemini-4-hydrogen');

  // Public view masks secrets, enforces Gmail SMTP, and auto-fills recipientEmail = smtpUser when sendToSelf is true
  const pub = toPublicAiEmailConfig(saved);
  assert.equal(pub.hasGeminiApiKey, true);
  assert.equal(pub.sendToSelf, true);
  assert.equal(pub.recipientEmail, 'myrunner@gmail.com');
  assert.equal(pub.smtpHost, 'smtp.gmail.com');
  assert.equal(pub.smtpPort, 587);
  assert.ok(!JSON.stringify(pub).includes('AIzaSyTestKey1234567890'));
  assert.ok(!JSON.stringify(pub).includes('abcd-efgh-ijkl-mnop'));
  assert.ok(pub.geminiApiKeyMasked.startsWith('AIza'));

  // Partial update preserves existing key unless clearGeminiApiKey is true
  const partial = sanitizeAiEmailConfig({ sendToSelf: false, recipientEmail: 'new@example.com' }, saved);
  assert.equal(partial.geminiApiKey, 'AIzaSyTestKey1234567890');
  assert.equal(partial.recipientEmail, 'new@example.com');
  const cleared = sanitizeAiEmailConfig({ clearGeminiApiKey: true }, partial);
  assert.equal(cleared.geminiApiKey, '');

  // Weekly range on Sunday 2026-12-13 covers Mon 2026-12-07 .. Sun 2026-12-13
  const sun6am = new Date(2026, 11, 13, 6, 0, 0); // Sunday 06:00
  const sun559 = new Date(2026, 11, 13, 5, 59, 0); // Sunday 05:59
  const sat6am = new Date(2026, 11, 12, 6, 0, 0); // Saturday 06:00
  assert.deepEqual(getWeeklyDateRange(sun6am), { from: '2026-12-07', to: '2026-12-13' });
  assert.equal(shouldSendWeeklyReportNow(saved, sat6am), false);
  assert.equal(shouldSendWeeklyReportNow(saved, sun559), false);
  assert.equal(shouldSendWeeklyReportNow(saved, sun6am), true);
  assert.equal(shouldSendWeeklyReportNow({ ...saved, lastWeeklySentDate: '2026-12-13' }, sun6am), false);

  const nextFromSun559 = getNextSundaySixAm(sun559);
  assert.equal(getLocalDateKey(nextFromSun559.getTime()), '2026-12-13');
  assert.equal(nextFromSun559.getHours(), 6);
  const nextFromSun6am = getNextSundaySixAm(sun6am);
  assert.equal(getLocalDateKey(nextFromSun6am.getTime()), '2026-12-20');

  // Mocked @google/genai Interactions API & SMTP delivery
  const mockCreateClient = () => ({
    interactions: {
      create: async ({ model, input }) => {
        assert.equal(model, 'gemini-4-hydrogen');
        assert.ok(String(input).length > 0);
        return { output_text: '## 本週表現亮點\n- 跑量穩定成長！' };
      },
    },
  });
  const aiRes = await generateGeminiReport({
    apiKey: saved.geminiApiKey,
    model: saved.geminiModel,
    prompt: '測試提示詞',
    createClientImpl: mockCreateClient,
  });
  assert.ok(aiRes.text.includes('本週表現亮點'));
  assert.equal(aiRes.model, 'gemini-4-hydrogen');

  // Automatic fallback to gemini-3.5-flash-lite when primary model returns 503 high demand
  const calls = [];
  const fallbackClient = () => ({
    interactions: {
      create: async ({ model }) => {
        calls.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error('503 high demand');
          err.status = 503;
          throw err;
        }
        return { output_text: '備援模型分析成功' };
      },
    },
  });
  const fbRes = await generateGeminiReport({
    apiKey: saved.geminiApiKey,
    model: 'gemini-4-hydrogen',
    prompt: '測試備援',
    createClientImpl: fallbackClient,
  });
  assert.deepEqual(calls, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  assert.equal(fbRes.model, 'gemini-3.5-flash-lite');
  assert.equal(fbRes.text, '備援模型分析成功');

  let sentMail = null;
  const mockCreateTransport = () => ({
    sendMail: async (mail) => {
      sentMail = mail;
      return { messageId: 'mock-1' };
    },
  });

  const weekSendResult = await sendWeeklyReportEmail({
    config: saved,
    allRecords: [
      {
        id: 'r-w1',
        date: '2026-12-10',
        startedAt: new Date(2026, 11, 10, 7, 30).getTime(),
        routeTitle: '東京隅田川',
        steps: 3000,
        distanceKm: 2.16,
        elapsedSec: 1200,
        avgSpm: 150,
        avgPaceText: '9.3分/公里',
        caloriesKcal: 180,
        weightKg: 70,
      },
    ],
    now: sun6am,
    createClientImpl: mockCreateClient,
    createTransportImpl: mockCreateTransport,
  });

  assert.equal(weekSendResult.recordCount, 1);
  assert.equal(weekSendResult.aiIncluded, true);
  assert.equal(sentMail.to, 'myrunner@gmail.com');
  assert.ok(sentMail.subject.includes('2026-12-07 ~ 2026-12-13'));
  assert.ok(sentMail.html.includes('本週表現亮點'));
});
