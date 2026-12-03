import test from 'node:test';
import assert from 'node:assert/strict';
import { createGestureCoach } from '../gesture-coach.js';

function feedback(t) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, style: { setProperty() {} }, textContent: '' });
    return elements.get(id);
  };
  globalThis.document = { getElementById: get };
  t.after(() => { delete globalThis.document; });
  return { get, coach: createGestureCoach(() => {}) };
}

test('an armed hand stays armed while still and an unconfirmed stroke explains why', t => {
  const { get, coach } = feedback(t);
  coach.practice({ lift: 0.50, strike: 0.70 });
  coach.battle();
  const sample = (time, action, reason, trackedY = null) => coach.sample({ time, action, reason, trackedY });
  sample(100, 'lift', 'lift', 0.47);
  sample(650, null, 'sparse');
  assert.equal(get('gestureHUD').dataset.motion, 'false');
  assert.equal(get('gestureHUD').dataset.state, 'armed');
  sample(800, 'cancelLift', 'slow_descent', 0.70);
  sample(810, null, 'below_lift', 0.69);
  assert.match(get('gestureLabel').textContent, /下砸未确认/);
  assert.equal(get('gestureBeat').textContent, '等待鼓点');
  sample(900, 'lift', 'lift', 0.45);
  sample(1080, 'strike', 'strike', 0.73);
  coach.strikeVerdict('未合拍');
  coach.missedBeat();
  assert.match(get('gestureLabel').textContent, /已识别下砸/);
  assert.equal(get('gestureBeat').textContent, '未合拍');
});

test('learning ignores action labels produced with the default thresholds', t => {
  const { get, coach } = feedback(t);
  coach.practice(null);
  assert.equal(coach.sample({ time: 100, trackedY: 0.3, action: 'lift', tracking: 'global' }), false);
  assert.equal(get('gestureHUD').dataset.state, 'tracking');
  assert.equal(get('gestureHUD').dataset.calibrating, 'true');
  coach.battle();
  assert.equal(get('gestureHUD').dataset.calibrating, 'false');
  assert.equal(get('gestureHUD').dataset.state, 'wait');
});
