import test from 'node:test';
import assert from 'node:assert/strict';
import { StepDetector, ActiveTimer } from '../public/js/step-detector.js';
import { SpeedMapper } from '../public/js/speed-mapper.js';
import { VirtualPacer } from '../public/js/pacer.js';
import { extractYouTubeId, parseTags, pickNextRandomRoute } from '../public/js/routes.js';
import { MilestoneTracker, formatReportDuration, formatAvgPace } from '../public/js/run-session.js';
import { AI_SCENES, isAiSceneRoute } from '../public/js/ai-scenes.js';
import { computePacerProjection } from '../public/js/ai-scene-engine.js';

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

test('AI_SCENES and computePacerProjection validate Kyoto, Canada & Taroko scenes', () => {
  assert.ok(AI_SCENES.length >= 3);
  const kyoto = AI_SCENES.find((s) => s.id === 'ai-kyoto-sakura');
  const canada = AI_SCENES.find((s) => s.id === 'ai-canada-maple');
  const taroko = AI_SCENES.find((s) => s.id === 'ai-taroko-gorge');
  assert.ok(kyoto && canada && taroko);
  assert.equal(isAiSceneRoute(kyoto), true);
  assert.equal(isAiSceneRoute(canada), true);
  assert.equal(isAiSceneRoute(taroko), true);
  assert.equal(canada.theme.particleStyle, 'maple');
  assert.equal(taroko.theme.riverside, true);
  assert.equal(isAiSceneRoute({ id: 'tokyo', videoId: 'abc' }), false);

  // Pacer 20m ahead -> visible & smaller than when 2m ahead
  const farAhead = computePacerProjection(-20);
  const closeAhead = computePacerProjection(-2);
  assert.equal(farAhead.visible, true);
  assert.equal(closeAhead.visible, true);
  assert.ok(closeAhead.scale > farAhead.scale);

  // Runner well ahead of pacer (+10m) -> pacer fades out behind runner
  const behind = computePacerProjection(10);
  assert.equal(behind.visible, false);
});
