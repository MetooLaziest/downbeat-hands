import assert from 'node:assert/strict';
import test from 'node:test';
import { createCamera, MotionDetector } from '../motion.js';
import { createRangeCalibration } from '../gesture-calibration.js';

const width = 96;
const height = 72;

// A textured room, slight sensor noise and a moving elliptical hand with a short wrist.
function frame(position, { frameNumber = 0, x = 0.5, light = 0 } = {}) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const dx = col - x * width;
      const dy = row - position * height;
      const hand = dx * dx / 49 + dy * dy / 49 < 1 || (Math.abs(dx) < 3 && dy > 0 && dy < 13);
      const level = hand ? 155 : 44 + Math.floor(row / 12) * 4 + (col % 7);
      const noise = (col * row + frameNumber * 3) % 7 - 3;
      const offset = (row * width + col) * 4;
      pixels[offset] = level + light + noise + 8;
      pixels[offset + 1] = level + light + noise;
      pixels[offset + 2] = level + light + noise - 8;
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

const raise = [0.76, 0.70, 0.61, 0.53, 0.44, 0.36, 0.28, 0.22];
const slam = [0.27, 0.40, 0.55, 0.70, 0.79];

function sequence() {
  const detector = new MotionDetector(width, height);
  const actions = [];
  let time = 0;
  let frameNumber = 0;
  return {
    actions,
    add(points, options = {}) {
      for (const point of points) {
        time += options.interval ?? 33;
        const result = detector.sample(frame(point, { ...options, frameNumber: frameNumber++ }), time);
        if (result.action) actions.push(result.action);
      }
    }
  };
}

test('detects raise, held pose, and one fast strike per cycle at different frame rates', () => {
  for (const interval of [33, 66]) {
    const s = sequence();
    s.add(raise, { interval });
    s.add(Array(20).fill(0.22), { interval });
    s.add(slam, { interval });
    s.add([0.74, 0.80, 0.75, 0.83], { interval });
    s.add(raise, { interval });
    s.add(slam, { interval });
    assert.deepEqual(s.actions, ['lift', 'strike', 'lift', 'strike']);
  }
});

test('rejects unarmed drops, low hand jitter and activity outside the central lane', () => {
  const s = sequence();
  s.add(slam);
  s.add([0.62, 0.65, 0.58, 0.64, 0.62, 0.66]);
  s.add(raise.concat(slam), { x: 0.09 });
  assert.deepEqual(s.actions, []);
});

test('slow lowering spends the armed gesture without registering a slam', () => {
  const s = sequence();
  s.add(raise);
  s.add(Array.from({ length: 58 }, (_, n) => 0.22 + n * 0.01), { interval: 50 });
  s.add(slam);
  assert.deepEqual(s.actions, ['lift', 'cancelLift']);
});

test('a brightness jump, interrupted stream or expired hold cancels the previous lift', () => {
  const lit = sequence();
  lit.add(raise);
  lit.add([0.22], { light: 45 });
  lit.add(slam, { light: 45 });
  assert.deepEqual(lit.actions, ['lift', 'cancelLift']);

  const stalled = sequence();
  stalled.add(raise);
  stalled.add([0.25], { interval: 600 });
  stalled.add(slam);
  assert.deepEqual(stalled.actions, ['lift', 'cancelLift']);

  const expired = sequence();
  expired.add(raise);
  expired.add(Array(85).fill(0.22), { interval: 50 });
  expired.add(slam);
  assert.deepEqual(expired.actions, ['lift', 'cancelLift']);
});

test('frame traces expose numeric summaries of rejected motion with distinct reasons', () => {
  // Balanced positive and negative changes isolate movement rejection from camera exposure.
  const base = new Uint8ClampedArray(width * height * 4).fill(100);
  function compare(change, gap = 33) {
    const traces = [];
    const observed = new MotionDetector(width, height, sample => traces.push(sample));
    const plain = new MotionDetector(width, height);
    const image = base.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        image.fill(100 + change(x, y), offset, offset + 3);
      }
    }
    for (const [source, time] of [[base, 100], [image, 100 + gap]]) {
      assert.deepEqual(observed.sample(source, time), plain.sample(source, time));
    }
    assert.deepEqual(traces[0], {
      time: 100, inside: 0, outside: 0, y: null, spread: null, luma: 100, trackedY: null, tracking: 'none',
      reason: 'first_frame', action: null
    });
    return traces[1];
  }
  const sparse = compare((x, y) => (x === 40 && y === 9 ? 36 : 0));
  assert.deepEqual(sparse, {
    time: 133, inside: 1 / (48 * 72), outside: 0, y: 9 / 71, spread: 0,
    luma: 100 + 36 / (width * height), trackedY: null, tracking: 'none', reason: 'sparse', action: null
  });
  const split = x => x >= width / 4 && x < width * 0.75;
  for (const [expected, condition] of [['inside_motion', split], ['outside_motion', x => !split(x)]]) {
    const trace = compare(x => condition(x) ? (x % 2 === 0 ? 40 : -40) : 0);
    assert.equal(trace.reason, expected);
    assert.equal(trace.inside, expected === 'inside_motion' ? 1 : 0);
    assert.equal(trace.outside, expected === 'outside_motion' ? 1 : 0);
    assert.equal(trace.y, expected === 'inside_motion' ? 0.5 : null);
  }
  const dispersed = compare((x, y) => split(x) && (y === 10 || y === 60) ? 40 : 0);
  assert.equal(dispersed.reason, 'dispersed');
  assert.equal(dispersed.y, 35 / 71);
  assert.equal(dispersed.spread, 25 / 72);
  assert.equal(compare(() => 45).reason, 'exposure');
  assert.equal(compare(() => 45, 400).reason, 'frame_gap');
  assert.equal(compare((x, y) => split(x) && y === 16 ? 40 : 0).reason, 'short_rise');
});

test('diagnostics preserve gesture decisions and explain every arming, strike and cancellation', () => {
  function observe(points) {
    const traces = [];
    const observed = new MotionDetector(width, height, sample => traces.push(sample));
    const plain = new MotionDetector(width, height);
    points.forEach((position, index) => {
      const pixels = frame(position, { frameNumber: index });
      assert.deepEqual(observed.sample(pixels, index * 50), plain.sample(pixels, index * 50));
    });
    assert.equal(traces.length, points.length);
    return traces;
  }
  const full = observe(raise.concat(slam));
  const reasons = new Set(full.map(sample => sample.reason));
  for (const reason of ['first_frame','below_lift','lift','above_strike','strike']) assert.ok(reasons.has(reason));
  assert.deepEqual(full.filter(s => s.action).map(s => [s.action, s.reason]), [['lift','lift'],['strike','strike']]);
  const slow = observe(raise.concat(Array.from({ length: 58 }, (_, n) => 0.22 + n * 0.01)));
  assert.equal(slow.find(s => s.action === 'cancelLift').reason, 'slow_descent');
  const held = observe(raise.concat(Array(85).fill(0.22)));
  assert.equal(held.find(s => s.action === 'cancelLift').reason, 'hold_timeout');
});

function recordFrames(images) {
  const traces = [];
  const detector = new MotionDetector(width, height, sample => traces.push(sample), true);
  images.forEach((image, i) => detector.sample(image, i * 33));
  return traces;
}

function paint(pixels, x, y, value) {
  const offset = (y * width + x) * 4;
  pixels.fill(value, offset, offset + 3);
}

function movingPerson(position, i) {
  const pixels = frame(position, { frameNumber: i });
  // Beside the striking hand, a face and the opposite shoulder sway in different directions.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sway = i % 2 ? 2 : -2;
      const face = ((x - 68 - sway) / 5) ** 2 + ((y - 12) / 7) ** 2 < 1;
      const shoulder = ((x - 27 + sway) / 5) ** 2 + ((y - 62) / 6) ** 2 < 1;
      if (face || shoulder) paint(pixels, x, y, face ? 138 : 112);
    }
  }
  return pixels;
}

test('tracks a central hand with a moving face and shoulder on the same frames that defeat v1', () => {
  const positions = Array.from({ length: 3 }, () => [...raise, ...slam]).flat();
  const traces = recordFrames(positions.map(movingPerson));
  const strikes = traces.filter(t => t.action === 'strike').length;
  assert.equal(strikes, 3);
  assert.equal(traces.filter(t => t.baseline.action === 'strike').length, 0);
  assert.ok(traces.some(t => t.tracking === 'local' && Math.abs(t.y - t.trackedY) > 0.1));
});

test('stationary hand with alternating remote movements cannot create a raise or strike', () => {
  const images = Array.from({ length: 150 }, (_, i) => {
    const pixels = movingPerson(0.77, i);
    for (let y = 0; y < height; y++) for (let x = 38; x < 56; x++) {
      const zone = Math.floor(i / 3) % 2 ? 21 : 49;
      if ((x - 47) ** 2 + (y - zone) ** 2 < 16) paint(pixels, x, y, 190);
    }
    return pixels;
  });
  const traces = recordFrames(images);
  assert.ok(traces.every(t => t.action === null));
});

function blurredHand(position, stripes) {
  const pixels = frame(position);
  if (stripes) {
    for (const row of [6, 63]) for (let x = 24; x < 72; x++) {
      paint(pixels, x, row, 190);
      paint(pixels, x, row + 1, 190);
    }
  }
  return pixels;
}

test('preserves an armed gesture across brief ambiguity and cancels sustained ambiguous motion', () => {
  const lifted = raise.map(point => frame(point));
  const brief = recordFrames([...lifted, blurredHand(0.22, true), frame(0.22), ...slam.map(y => frame(y))]);
  assert.deepEqual(brief.filter(t => t.action).map(t => t.action), ['lift','strike']);
  assert.deepEqual(brief.filter(t => t.baseline.action).map(t => t.baseline.action), ['lift','cancelLift']);
  const interference = Array.from({ length: 15 }, (_, i) => blurredHand(0.22, i % 2 === 0));
  const sustained = recordFrames([...lifted, ...interference, ...slam.map(y => frame(y))]);
  assert.deepEqual(sustained.filter(t => t.action).map(t => t.action), ['lift','cancelLift']);
  assert.equal(sustained.find(t => t.action === 'cancelLift').reason, 'dispersed');
});

test('holds through 528 ms of alternating dispersed grain and quiet frames, with a bounded expiry', () => {
  function grain(i) {
    const pixels = frame(0.22);
    if (i % 4 < 2) {
      for (let y = 2; y < height; y += 4) for (let x = 26; x < 72; x += 4) paint(pixels, x, y, 220);
    }
    return pixels;
  }
  function trial(length) {
    return recordFrames([...raise.map(y => frame(y)), ...Array.from({ length }, (_, i) => grain(i)),
      ...slam.map(y => frame(y))]);
  }
  const held = trial(16);
  const holdReasons = new Set(held.slice(raise.length, raise.length + 16).map(t => t.reason));
  assert.deepEqual(holdReasons, new Set(['dispersed','sparse']));
  assert.deepEqual(held.filter(t => t.action).map(t => t.action), ['lift','strike']);
  const lost = trial(40);
  assert.deepEqual(lost.filter(t => t.action).map(t => t.action), ['lift','cancelLift']);
});

test('brief loss before the lift line preserves a continuous raising trajectory', () => {
  const points = raise.slice(0, 6).map(y => frame(y));
  const traces = recordFrames([...points, blurredHand(0.36, true), frame(0.36),
    ...raise.slice(6).concat(slam).map(y => frame(y))]);
  assert.deepEqual(traces.filter(t => t.action).map(t => t.action), ['lift','strike']);
});

test('three comfortable short strokes calibrate displaced range; default and v1 stay unchanged', () => {
  const positions = [0.74,0.72,0.69,0.66,0.63,0.60,0.57,0.54,0.51,0.50,0.50,0.53,0.58,0.63,0.69,0.74];
  const calibration = createRangeCalibration();
  let progress;
  const raised = [];
  const actions = [], old = [];
  const detector = new MotionDetector(width, height, trace => {
    progress = calibration.sample(trace);
    raised.push(progress.raised);
    if (trace.action) actions.push(trace.action);
    if (trace.baseline.action) old.push(trace.baseline.action);
  }, true);
  let time = 0;
  function stroke() {
    for (const y of positions) detector.sample(frame(y), time += 40);
  }
  for (let i = 1; i <= 3; i++) {
    stroke();
    assert.equal(progress.count, i);
    if (i < 3) assert.equal(progress.range, null);
  }
  assert.ok(raised.includes(true));
  assert.ok(progress.range.lift > 0.50 && progress.range.strike < 0.75);
  assert.deepEqual(actions, []);
  detector.setGestureRange(progress.range);
  stroke(); stroke(); stroke();
  assert.deepEqual(actions, ['lift','strike','lift','strike','lift','strike']);
  assert.deepEqual(old, []);
  assert.equal(progress.count, 3);
  detector.setGestureRange(null);
  actions.length = 0;
  stroke();
  assert.deepEqual(actions, []);
});

test('a learned slow downswing works at its demonstrated pace with top holds excluded', () => {
  const positions = [0.78,0.75,0.72,0.68,0.64,0.60,0.57,0.55,0.52,0.49,0.46,
    ...Array(7).fill(0.46), ...Array.from({ length: 26 }, (_, i) => 0.46 + 0.32 * (i + 1) / 26), 0.78];
  const calibration = createRangeCalibration();
  let time = 0, profile;
  const actions = [];
  const detector = new MotionDetector(width, height, trace => {
    profile = calibration.sample(trace);
    if (trace.action) actions.push(trace.action);
  });
  const play = () => positions.forEach(y => detector.sample(frame(y), time += 40));
  play(); play(); play();
  const { range } = profile;
  assert.equal(profile.count, 3);
  assert.ok(range.dropWindowMs > 300 && range.dropWindowMs <= 850);
  detector.setGestureRange({ lift: range.lift, strike: range.strike });
  actions.length = 0;
  play();
  assert.deepEqual(actions, ['lift','cancelLift']);
  detector.setGestureRange(range);
  actions.length = 0;
  play();
  assert.deepEqual(actions, ['lift','strike']);

  const fast = createRangeCalibration();
  let result;
  for (let i = 0; i < 3; i++) {
    for (const y of [0.76,0.7,0.62,0.56,0.48,...Array(15).fill(0.48),0.53,0.59,0.67,0.74]) {
      result = fast.sample({ time: time += 40, trackedY: y, tracking: 'global' });
    }
  }
  assert.equal(result.range.dropWindowMs, 300);
});

test('accepted traces report the actual horizontal position in the unmirrored camera frame', () => {
  const samples = [];
  const detector = new MotionDetector(width, height, trace => samples.push(trace));
  raise.forEach((y, i) => detector.sample(frame(y, { x: 0.35 }), i * 33));
  assert.equal(Object.hasOwn(samples[0], 'trackedX'), false);
  const tracked = samples.filter(f => f.trackedY !== null);
  assert.ok(tracked.length > 3);
  assert.ok(tracked.every(f => Math.abs(f.trackedX - 0.35) < 0.025));
});

test('calibration ignores small jitter, isolated outliers and old unmatched limbs of a stroke', () => {
  const calibration = createRangeCalibration();
  let time = 0, status;
  const accept = y => {
    status = calibration.sample({ time: time += 40, trackedY: y, tracking: 'global', reason: 'below_lift' });
  };
  for (let i = 0; i < 120; i++) accept(i % 18 === 0 ? 0.47 : 0.66 + 0.012 * Math.sin(i));
  assert.equal(status.count, 0);
  const up = [0.75, 0.70, 0.65, 0.60, 0.55, 0.51];
  const down = [0.55, 0.60, 0.65, 0.70, 0.75];
  up.forEach(accept);
  assert.equal(status.raised, true);
  for (let i = 0; i < 28; i++) {
    status = calibration.sample({ time: time += 40, trackedY: null, tracking: 'none', reason: 'sparse' });
  }
  down.forEach(accept);
  assert.equal(status.count, 0);
  up.forEach(accept);
  calibration.sample({ time: time += 33, trackedY: null, tracking: 'none', reason: 'exposure' });
  down.forEach(accept);
  assert.equal(status.count, 0);
  up.concat(down).forEach(accept);
  assert.equal(status.count, 1);
  calibration.reset();
  accept(0.7);
  assert.deepEqual(status, { count: 0, range: null, raised: false });
});

test('a short missing middle can finish a calibration stroke only after departure and a confirmed landing', () => {
  const c = createRangeCalibration();
  let time = 0;
  function point(y, dt = 40) {
    return c.sample({ time: time += dt, trackedY: y, tracking: 'local' });
  }
  const raise = [0.75,0.69,0.62,0.55,0.48,0.40,0.32,0.28];
  raise.forEach(y => point(y));
  assert.equal(point(0.72, 230).count, 0);
  assert.equal(point(0.75).count, 0);
  raise.forEach(y => point(y));
  point(0.31); point(0.36);
  assert.equal(point(0.72, 230).count, 0);
  assert.equal(point(0.75).count, 1);
});

function replaceGlobal(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

test('stopping during permission setup releases a subsequently granted stream', async t => {
  let grant, stops = 0, requests = 0;
  replaceGlobal(t, 'navigator', {
    mediaDevices: {
      getUserMedia() { requests++; return new Promise(resolve => { grant = resolve; }); }
    }
  });
  const video = {};
  const camera = createCamera({ video });
  const opening = camera.start();
  assert.equal(camera.start(), opening);
  camera.stop();
  grant({ getTracks: () => [{ stop() { stops++; } }] });
  assert.equal(await opening, false);
  assert.equal(requests, 1);
  assert.equal(stops, 1);
  assert.equal(video.srcObject, null);
});

test('permission denial can be retried and exposes a readable status', async t => {
  let requests = 0;
  replaceGlobal(t, 'navigator', {
    mediaDevices: {
      getUserMedia() { requests++; return Promise.reject(new DOMException('denied', 'NotAllowedError')); }
    }
  });
  const statuses = [];
  const camera = createCamera({ video: {}, onStatus: status => statuses.push(status) });
  for (let n = 0; n < 2; n++) await assert.rejects(camera.start(), /摄像头权限/);
  assert.equal(requests, 2);
  assert.match(statuses.at(-1), /浏览器权限/);
});

test('camera pipeline delivers gesture callbacks, retries decoding and cleans up on failure or unplug', async t => {
  let callback, ended, image, disconnected = 0, stopped = 0;
  const track = {
    stop() { stopped++; },
    addEventListener(type, fn) { assert.equal(type, 'ended'); ended = fn; }
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  replaceGlobal(t, 'navigator', { mediaDevices: { getUserMedia: async () => stream } });
  replaceGlobal(t, 'requestAnimationFrame', fn => { callback = fn; return 1; });
  replaceGlobal(t, 'cancelAnimationFrame', () => { callback = null; });
  const context = {
    drawImage() {},
    getImageData() {
      if (!image) throw new Error('Missing frame');
      return { data: image };
    }
  };
  replaceGlobal(t, 'document', { createElement: () => ({ getContext: () => context }) });
  const video = { readyState: 2, currentTime: 0, play: async () => {} };
  const actions = [], samples = [], cancellations = [], baselineCancellations = [];
  const camera = createCamera({
    video,
    onLift: () => actions.push('lift'),
    onStrike: () => actions.push('strike'),
    onSample: sample => samples.push(sample),
    compareBaseline: true,
    onBaselineCancelLift: reason => baselineCancellations.push(reason),
    onCancelLift: reason => { actions.push('cancelLift'); cancellations.push(reason); },
    onDisconnect: message => { assert.match(message, /摄像头/); disconnected++; }
  });
  assert.equal(await camera.start(), true);
  let time = performance.now();
  function pump(position, light = 0) {
    image = position === null ? null : frame(position, { light });
    time += 33;
    video.currentTime += 0.033;
    callback(time);
  }
  raise.forEach(point => pump(point));
  assert.deepEqual(actions, ['lift']);
  camera.resetGesture();
  pump(0.22);
  assert.equal(samples.at(-1).reason, 'sparse');
  slam.forEach(point => pump(point));
  assert.deepEqual(actions, ['lift']);
  assert.ok(!samples.some(trace => trace.baseline.action === 'strike'));
  samples.length = 0;
  actions.length = 0;
  raise.concat(slam, raise).forEach(point => pump(point));
  pump(0.22, 45);
  assert.deepEqual(actions, ['lift', 'strike', 'lift', 'cancelLift']);
  assert.deepEqual(samples.filter(sample => sample.action).map(sample => sample.action), actions);
  assert.equal(samples.at(-1).reason, 'exposure');
  assert.equal(samples.at(-1).time, time);
  const count = samples.length;
  callback(time + 25);
  pump(null);
  assert.equal(samples.length, count);
  pump(0.22, 45);
  assert.equal(samples.length, count + 1);
  assert.equal(disconnected, 0);
  raise.forEach(point => pump(point, 45));
  assert.equal(actions.at(-1), 'lift');
  for (let n = 0; n < 15; n++) pump(null);
  assert.deepEqual(cancellations, [undefined, 'frame_gap']);
  assert.deepEqual(baselineCancellations, ['frame_gap']);
  for (let n = 0; n < 80 && callback; n++) pump(null);
  assert.equal(callback, null);
  assert.equal(stopped, 1);
  assert.equal(disconnected, 1);
  assert.equal(video.srcObject, null);
  assert.equal(await camera.start(), true);
  ended();
  assert.equal(stopped, 2);
  assert.equal(disconnected, 2);
  assert.equal(callback, null);
});
