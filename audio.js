export const COUNT_IN_BEATS = 4;
const LOOKAHEAD = 0.16;

function makeInstrument(context) {
  const master = context.createGain();
  master.gain.value = 0.63;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -12;
  limiter.ratio.value = 7;
  master.connect(limiter);
  // Leave headroom for coincident drum attacks during the compressor's attack time.
  const output = context.createGain();
  output.gain.value = 0.72;
  limiter.connect(output);
  output.connect(context.destination);

  const noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
  const data = noise.getChannelData(0);
  let seed = 9689;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    data[i] = seed / 2147483648 - 1;
  }

  function envelope(source, at, duration, volume, attack, filter) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(filter || gain);
    if (filter) filter.connect(gain);
    gain.connect(master);
    source.onended = () => {
      source.disconnect();
      filter?.disconnect();
      gain.disconnect();
    };
    source.start(at);
    source.stop(at + duration + 0.005);
  }

  function tone(at, type, hz, endHz, duration, volume, attack = 0.004) {
    const oscillator = context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(hz, at);
    if (endHz !== hz) oscillator.frequency.exponentialRampToValueAtTime(endHz, at + duration * 0.68);
    envelope(oscillator, at, duration, volume, attack);
  }

  function noiseHit(at, type, hz, q, duration, volume) {
    const source = context.createBufferSource();
    source.buffer = noise;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = Math.min(hz, context.sampleRate * 0.45);
    filter.Q.value = q;
    envelope(source, at, duration, volume, 0.003, filter);
  }

  return (event, at, secondsPerBeat) => {
    const volume = Math.min(1.5, Math.max(0, event.gain ?? 1));
    if (!volume) return;
    const hz = 440 * 2 ** (((event.note ?? 48) - 69) / 12);
    const length = Math.max(0.045, (event.length ?? 0.65) * secondsPerBeat);
    switch (event.voice) {
      case 'count':
        tone(at, 'sine', event.beat === -4 ? 1200 : 840, 480, 0.095, 0.48);
        break;
      case 'kick':
        tone(at, 'sine', 162, 42, 0.32, volume * 1.1);
        noiseHit(at, 'lowpass', 1700, 0.6, 0.024, volume * 0.24);
        break;
      case 'snare':
        noiseHit(at, 'highpass', 1500, 0.65, 0.18, volume * 0.68);
        tone(at, 'triangle', 218, 124, 0.115, volume * 0.42);
        break;
      case 'hat':
        noiseHit(at, 'highpass', 7000, 0.8, 0.083, volume * 0.46);
        break;
      case 'clap':
        for (let i = 0; i < 3; i++) {
          noiseHit(at + i * 0.014, 'bandpass', 1600, 1.1, i === 2 ? 0.16 : 0.024, volume * 0.8);
        }
        break;
      case 'tom':
        tone(at, 'sine', event.note != null ? hz * 1.65 : 190, event.note != null ? hz : 89, 0.32, volume * 0.93);
        break;
      case 'ride':
        noiseHit(at, 'highpass', 5600, 0.9, 0.43, volume * 0.41);
        tone(at, 'sine', 2576, 2562, 0.24, volume * 0.115);
        break;
      case 'bass':
        tone(at, 'triangle', hz, hz, length, volume * 0.68, 0.011);
        break;
      case 'lead':
        tone(at, 'triangle', hz, hz, length, volume * 0.39, 0.012);
        tone(at, 'sine', hz * 2, hz * 2, length * 0.75, volume * 0.13, 0.009);
        break;
    }
  };
}

function openContext() {
  const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Audio) throw new Error('这个浏览器不支持 Web Audio');
  return new Audio({ latencyHint: 'interactive' });
}

export function createAudioTransport() {
  let active = null;

  function stop() {
    if (!active) return;
    const { context, timer, cancel } = active;
    active = null;
    cancel(false);
    clearInterval(timer);
    if (context.state !== 'closed') context.close().catch(() => {});
  }

  async function prepare() {
    if (active) return active.ready;
    const context = openContext();
    let cancel;
    const cancelled = new Promise(resolve => { cancel = resolve; });
    const run = { context, timer: null, origin: null, starting: false, cancel };
    active = run;
    try {
      // Unlock the hardware on the click. Camera permissions can be awaited afterwards.
      run.ready = Promise.race([context.resume().then(() => active === run), cancelled]);
      return await run.ready;
    } catch (error) {
      if (active !== run) return false;
      stop();
      throw error;
    }
  }

  async function start(track) {
    if (active?.starting) stop();
    const ready = prepare();
    const run = active;
    if (run) run.starting = true;
    if (!await ready || active !== run) return false;
    const { context } = run;
    try {
      const play = makeInstrument(context);
      const secondsPerBeat = 60 / track.bpm;
      const countIn = Array.from({ length: COUNT_IN_BEATS }, (_, i) => ({ beat: i - COUNT_IN_BEATS, voice: 'count' }));
      const events = countIn.concat(track.events).sort((a, b) => a.beat - b.beat);
      run.origin = context.currentTime + 0.06 + COUNT_IN_BEATS * secondsPerBeat;
      let index = 0;
      function schedule() {
        const current = context.currentTime;
        while (index < events.length) {
          const event = events[index];
          const at = run.origin + event.beat * secondsPerBeat;
          if (at > current + LOOKAHEAD) break;
          // A stalled background tab must not replay a backlog of drum hits all at once.
          if (at >= current - 0.035) play(event, Math.max(current, at), secondsPerBeat);
          index++;
        }
        if (index === events.length) clearInterval(run.timer);
      }
      run.timer = setInterval(schedule, 25);
      schedule();
      return true;
    } catch (error) {
      if (active !== run) return false;
      stop();
      throw error;
    }
  }

  function now() {
    if (active?.origin == null) return 0;
    const { context, origin } = active;
    let time = context.currentTime;
    // This maps the output device's audible position back to the AudioContext timeline.
    const sample = context.getOutputTimestamp?.();
    if (context.state === 'running' && sample?.performanceTime > 0) {
      const elapsed = (performance.now() - sample.performanceTime) / 1000;
      if (elapsed >= 0 && elapsed < 0.25) time = Math.min(time, sample.contextTime + elapsed);
    }
    return time - origin;
  }
  return { prepare, start, stop, now };
}
