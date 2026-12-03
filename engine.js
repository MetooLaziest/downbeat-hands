// All public times are seconds relative to the first beat, including negative count-in times.
export const PERFECT_WINDOW = 0.065;
export const HIT_WINDOW = 0.155;
const EPSILON = 1e-9;

export function createJudge(track) {
  if (!(Number.isFinite(track.bpm) && track.bpm > 0)) throw new Error('曲目 BPM 无效');
  const times = track.targets.map(beat => beat * 60 / track.bpm);
  if (times.some((time, index) => !Number.isFinite(time) || time < 0 || (index && time <= times[index - 1]))) {
    throw new Error('动作谱必须按拍点递增');
  }

  let nextIndex = 0;
  let liftedAt = null;
  let perfect = 0;
  let good = 0;
  let misses = 0;
  let combo = 0;
  let maxCombo = 0;

  function snapshot() {
    const hits = perfect + good;
    return {
      score: perfect * 1000 + good * 650, combo, maxCombo, perfect, good, hits, misses,
      accuracy: nextIndex ? Math.round(hits / nextIndex * 100) : 0,
      armed: liftedAt !== null, nextIndex, total: times.length,
    };
  }

  function miss() {
    nextIndex++;
    misses++;
    combo = 0;
  }

  // Return the number of newly expired targets so a frame can display a single miss cue.
  function advance(songSeconds) {
    const previous = nextIndex;
    while (nextIndex < times.length && songSeconds - times[nextIndex] > HIT_WINDOW + EPSILON) miss();
    if (nextIndex === times.length) liftedAt = null;
    return nextIndex - previous;
  }

  function lift(songSeconds) {
    if (!Number.isFinite(songSeconds)) return false;
    advance(songSeconds);
    if (liftedAt !== null || nextIndex === times.length) return false;
    liftedAt = songSeconds;
    return true;
  }

  function strike(songSeconds) {
    const armed = liftedAt !== null;
    if (!Number.isFinite(songSeconds) || (armed && songSeconds < liftedAt)) return { kind: 'empty' };
    const expired = advance(songSeconds);
    if (!armed) return { kind: 'unarmed' };
    liftedAt = null;
    let index = nextIndex;
    while (index + 1 < times.length &&
      Math.abs(times[index + 1] - songSeconds) < Math.abs(times[index] - songSeconds) - EPSILON) index++;
    const delta = songSeconds - times[index];
    if (index === times.length || Math.abs(delta) > HIT_WINDOW + EPSILON) {
      return { kind: expired ? 'miss' : 'empty' };
    }
    // Overlapping windows can place a strike closer to the following target.
    while (nextIndex < index) miss();
    const kind = Math.abs(delta) <= PERFECT_WINDOW + EPSILON ? 'perfect' : 'good';
    if (kind === 'perfect') perfect++;
    else good++;
    nextIndex++;
    combo++;
    maxCombo = Math.max(maxCombo, combo);
    return { kind, index, deltaMs: Math.round(delta * 1000) || 0 };
  }

  function cancelLift() {
    liftedAt = null;
  }

  return { lift, strike, cancelLift, advance, snapshot };
}
