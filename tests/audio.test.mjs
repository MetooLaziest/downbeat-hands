import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioTransport } from '../audio.js';

function mockAudio(t, resume) {
  const contexts = [];
  const timers = new Map();
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ connect() {}, disconnect() {} });
  class Audio {
    currentTime = 4;
    sampleRate = 44100;
    state = 'running';
    destination = node();
    starts = [];
    constructor() { contexts.push(this); }
    async resume() { await resume?.(); }
    async close() { this.state = 'closed'; }
    createGain() { return { ...node(), gain: param() }; }
    createDynamicsCompressor() { return { ...node(), threshold: param(), ratio: param() }; }
    createBuffer() { return { getChannelData: () => new Float32Array(this.sampleRate) }; }
    createBiquadFilter() { return { ...node(), frequency: param(), Q: param() }; }
    createOscillator() {
      return { ...node(), start: at => this.starts.push(at), stop() {}, frequency: param() };
    }
    createBufferSource() { return this.createOscillator(); }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  Object.defineProperty(globalThis, 'AudioContext', { value: Audio, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'AudioContext', original);
    else delete globalThis.AudioContext;
  });
  t.mock.method(globalThis, 'setInterval', callback => {
    const id = Symbol();
    timers.set(id, callback);
    return id;
  });
  t.mock.method(globalThis, 'clearInterval', id => timers.delete(id));
  return { contexts, timers, tick() { for (const fn of timers.values()) fn(); } };
}

test('four scheduled count-in beats and the first drum share the visual clock', async t => {
  const { contexts, timers, tick } = mockAudio(t);
  const player = createAudioTransport();
  await player.prepare();
  const context = contexts[0];
  // A camera permission prompt can delay the song, with silence until start().
  context.currentTime = 10;
  assert.deepEqual(context.starts, []);
  assert.ok(await player.start({ bpm: 120, events: [{ beat: 0, voice: 'kick' }] }));
  assert.equal(contexts.length, 1);
  assert.ok(Math.abs(player.now() - (-2.06)) < 1e-9);
  for (let i = 1; i <= 4; i++) { context.currentTime = 10 + i * 0.5; tick(); }
  assert.deepEqual(context.starts.map(time => Math.round(time * 1000)), [10060, 10560, 11060, 11560, 12060, 12060]);
  context.currentTime = 12.06;
  assert.ok(Math.abs(player.now()) < 1e-9);
  assert.equal(timers.size, 0);
  player.stop();
  assert.equal(context.state, 'closed');
});

test('scheduling skips the backlog after a stall and replay closes the previous graph', async t => {
  const { contexts, timers, tick } = mockAudio(t);
  const track = { bpm: 120, events: Array.from({ length: 8 }, (_, beat) => ({ beat, voice: 'bass' })) };
  const player = createAudioTransport();
  await player.start(track);
  contexts[0].currentTime = 8.08;
  tick();
  assert.deepEqual(contexts[0].starts.map(time => Math.round(time * 1000)), [4060, 8080]);
  await player.start(track);
  assert.equal(contexts[0].state, 'closed');
  assert.equal(timers.size, 1);
  player.stop();
  assert.equal(timers.size, 0);
  assert.equal(contexts[1].state, 'closed');
});

test('stop while the audio device is unlocking cancels pending prepare and start', async t => {
  let unlock;
  const hardware = new Promise(resolve => { unlock = resolve; });
  const { contexts, timers } = mockAudio(t, () => hardware);
  const player = createAudioTransport();
  const prepared = player.prepare();
  const started = player.start({ bpm: 90, events: [] });
  player.stop();
  assert.equal(await prepared, false);
  assert.equal(await started, false);
  unlock();
  assert.equal(contexts[0].state, 'closed');
  assert.deepEqual(contexts[0].starts, []);
  assert.equal(timers.size, 0);
});
