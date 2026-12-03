// A repeatable route gives returning players the same order of gates for each song.
const route = ['south', 'west', 'east', 'south', 'east', 'west', 'west', 'east', 'south'];
export const gateNames = Object.freeze({ west: '西门', south: '南门', east: '东门' });
const fullHealth = () => ({ west: 100, south: 100, east: 100 });

export function createSiege(track) {
  const start = [...track.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % route.length;
  const gates = track.targets.map((_, i) => route[(start + i) % route.length]);
  const totals = { west: 0, south: 0, east: 0 };
  const misses = { ...totals };
  const integrity = fullHealth();
  for (const gate of gates) totals[gate]++;
  let resolved = 0;
  let lastImpact = null;

  // Judgment advances a contiguous prefix, including any attacks missed between frames.
  function resolve(nextIndex, now, hitIndex = -1) {
    for (; resolved < nextIndex; resolved++) {
      const gate = gates[resolved];
      const hit = resolved === hitIndex;
      if (!hit) {
        misses[gate]++;
        integrity[gate] = Math.round(100 * (1 - misses[gate] / totals[gate]));
      }
      lastImpact = { gate, monster: resolved, phase: hit ? 'impact' : 'breach', at: now };
    }
  }

  function state(songSeconds, beat) {
    if (lastImpact && songSeconds - lastImpact.at < 0.18) {
      return { ...lastImpact, progress: 1, beat, integrity };
    }
    if (resolved === gates.length) {
      return { phase: 'done', gate: gates.at(-1), monster: resolved, progress: 0, beat, integrity };
    }
    const target = track.targets[resolved];
    const from = Math.max(target - 3, track.targets[resolved - 1] ?? target - 3);
    const progress = Math.min(1, Math.max(0, (beat - from) / (target - from)));
    return { phase: 'approach', gate: gates[resolved], monster: resolved, progress, beat, integrity };
  }

  return { resolve, state, integrity };
}

export function idleCity() {
  return { gate: 'south', progress: 0.32, beat: 0, monster: 0, phase: 'idle', integrity: fullHealth() };
}
