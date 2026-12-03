import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { catalog } from '../catalog.js';
import { createJudge } from '../engine.js';
import { createSiege, idleCity } from '../siege.js';

const percussion = new Set(['kick', 'snare', 'tom', 'clap']);
test('the selectable catalog includes every chart exactly once', async () => {
  const tracks = await readdir(new URL('../tracks/', import.meta.url));
  const chartIds = tracks.filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).sort();
  assert.deepEqual(catalog.map(track => track.id).sort(), chartIds);
});
for (const { id, title, bpm, level } of catalog) {
  const track = JSON.parse(await readFile(new URL('../tracks/' + id + '.json', import.meta.url)));
  test(track.title + ' has playable, accented targets and a complete three-gate battle', () => {
    assert.equal(track.id, id);
    assert.equal(track.title, title);
    assert.equal(track.bpm, bpm);
    assert.ok(['入门', '进阶', '挑战'].includes(level));
    assert.ok(track.bpm > 0 && track.bars > 0);
    const endBeat = track.bars * 4;
    const voices = new Set([...percussion, 'hat', 'ride', 'bass', 'lead']);
    const accents = new Set();
    for (const [i, event] of track.events.entries()) {
      assert.ok(voices.has(event.voice));
      assert.ok(event.beat >= 0 && event.beat < endBeat);
      if (i > 0) assert.ok(event.beat >= track.events[i - 1].beat);
      assert.ok((event.gain ?? 1) > 0 && (event.gain ?? 1) <= 1);
      if (['bass','lead'].includes(event.voice)) {
        assert.ok(Number.isInteger(event.note) && event.note >= 0 && event.note <= 127);
      }
      if (percussion.has(event.voice)) accents.add(event.beat);
    }
    const game = createJudge(track);
    const siege = createSiege(track);
    const gates = new Set();
    for (const [index, beat] of track.targets.entries()) {
      const seconds = beat * 60 / track.bpm;
      assert.ok(beat >= 0 && beat < endBeat && accents.has(beat));
      if (index > 0) assert.ok((beat - track.targets[index - 1]) * 60 / track.bpm >= 0.4);
      const state = siege.state(seconds, beat);
      assert.equal(state.phase, 'approach');
      assert.equal(state.progress, 1);
      gates.add(state.gate);
      game.lift(seconds - 0.25);
      assert.equal(game.strike(seconds).kind, 'perfect');
      siege.resolve(game.snapshot().nextIndex, seconds, index);
      assert.equal(siege.state(seconds, beat).phase, 'impact');
    }
    assert.equal(gates.size, 3);
    assert.deepEqual(siege.integrity, idleCity().integrity);
    assert.equal(game.snapshot().score, 1000 * track.targets.length);

    const lost = createSiege(track);
    lost.resolve(track.targets.length, 100);
    assert.deepEqual(lost.integrity, { west: 0, south: 0, east: 0 });
    assert.equal(lost.state(100, endBeat).phase, 'breach');
    assert.equal(lost.state(101, endBeat).phase, 'done');
  });
}
test('a late render accounts for each skipped attack at its own gate exactly once', () => {
  const track = { id: 'defense', targets: [0, 1, 2, 3, 4, 5, 6, 7, 8] };
  const siege = createSiege(track);
  const first = siege.state(-0.2, -0.5).gate;
  siege.resolve(1, 0, 0);
  siege.resolve(9, 6);
  const health = { ...siege.integrity };
  assert.equal(health[first], 33);
  assert.equal(Object.values(health).reduce((sum, value) => sum + value, 0), 33);
  siege.resolve(9, 7);
  assert.deepEqual(siege.integrity, health);
});
