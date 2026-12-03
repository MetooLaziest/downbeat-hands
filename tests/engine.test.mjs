import test from 'node:test';
import assert from 'node:assert/strict';
import { createJudge, HIT_WINDOW, PERFECT_WINDOW } from '../engine.js';

const track = { bpm: 120, targets: [0, 2, 4, 6] };

test('each scored strike consumes one lift and one target', () => {
  const judge = createJudge(track);
  assert.equal(judge.strike(0).kind, 'unarmed');
  assert.equal(judge.lift(-0.4), true); // Can wind up during the count-in.
  assert.equal(judge.lift(-0.3), false);
  assert.deepEqual(judge.strike(0), { kind: 'perfect', index: 0, deltaMs: 0 });
  assert.equal(judge.strike(0.001).kind, 'unarmed');
  assert.equal(judge.snapshot().score, 1000);
  judge.lift(0.5);
  assert.deepEqual(judge.strike(0.6), { kind: 'empty' });
  assert.equal(judge.strike(1).kind, 'unarmed');
  assert.equal(judge.advance(1.2), 1);
  assert.equal(judge.advance(1.21), 0);
  assert.equal(judge.snapshot().combo, 0);
});

test('symmetric timing boundaries respect floating-point beat conversion', () => {
  for (const sign of [-1, 1]) {
    for (const [distance, kind] of [[PERFECT_WINDOW, 'perfect'], [PERFECT_WINDOW + 0.001, 'good'], [HIT_WINDOW, 'good']]) {
      const judge = createJudge({ bpm: 92, targets: [31] });
      const due = 31 * 60 / 92;
      judge.lift(due - 0.5);
      const hit = judge.strike(due + sign * distance);
      assert.equal(hit.kind, kind);
      assert.equal(hit.deltaMs, Math.round(sign * distance * 1000));
    }
  }
});

test('early inputs cannot claim future notes and late inputs cannot revive missed ones', () => {
  const judge = createJudge(track);
  judge.lift(-1);
  assert.equal(judge.strike(-HIT_WINDOW - 0.001).kind, 'empty');
  judge.lift(0);
  assert.equal(judge.strike(HIT_WINDOW + 0.001).kind, 'miss');
  assert.equal(judge.snapshot().misses, 1);
  assert.equal(judge.strike(0).kind, 'unarmed');
});

test('a cancelled pointer or camera lift cannot be reused by a later strike', () => {
  const judge = createJudge(track);
  judge.lift(-0.1);
  judge.cancelLift();
  assert.equal(judge.snapshot().armed, false);
  assert.equal(judge.strike(0).kind, 'unarmed');
});

test('frame stalls account for all misses and freeze the final tally', () => {
  const judge = createJudge(track);
  judge.lift(-2);
  judge.strike(0.1);
  judge.lift(0.75);
  judge.strike(1);
  assert.equal(judge.advance(250), 2);
  const result = {
    score: 1650, combo: 0, maxCombo: 2, perfect: 1, good: 1, hits: 2, misses: 2,
    accuracy: 50, armed: false, nextIndex: 4, total: 4,
  };
  assert.deepEqual(judge.snapshot(), result);
  assert.equal(judge.lift(251), false);
  assert.equal(judge.advance(300), 0);
  assert.deepEqual(judge.snapshot(), result);
});

test('overlapping windows match the closest note; ties prefer the earlier beat', () => {
  const close = { bpm: 120, targets: [0, 0.4] };
  const judge = createJudge(close);
  judge.lift(-0.1);
  assert.equal(judge.strike(0.13).index, 1);
  assert.equal(judge.snapshot().misses, 1);
  const tie = createJudge(close);
  tie.lift(-0.1);
  assert.equal(tie.strike(0.1).index, 0);
});

test('spamming repeated inputs cannot exceed the chart maximum', () => {
  const judge = createJudge(track);
  for (let i = 0; i < track.targets.length; i++) {
    judge.lift(i - 0.3);
    assert.equal(judge.strike(i).kind, 'perfect');
    for (let repeat = 0; repeat < 8; repeat++) {
      judge.lift(i + 0.01);
      judge.strike(i + 0.02);
    }
  }
  assert.equal(judge.snapshot().maxCombo, track.targets.length);
  assert.equal(judge.snapshot().score, 1000 * track.targets.length);
  assert.equal(judge.snapshot().accuracy, 100);
});
