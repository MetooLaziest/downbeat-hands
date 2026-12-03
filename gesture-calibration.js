// Coordinates increase downward. Calibrate from accepted motion positions, independently
// of the game's current lift/strike thresholds and its timing judgment.
const minimumTravel = 0.12;
const hardResets = new Set(['first_frame', 'frame_gap', 'exposure', 'inside_motion', 'outside_motion']);

function medianOfThree(values) {
  return values.sort((a, b) => a - b)[1];
}

// Require a mostly directional run with at least two meaningful steps. A lone
// jump, a meandering blob, or two points separated by missing frames cannot seed a leg.
function legOrigin(path, y, time, direction, travel) {
  let lastY = y, lastTime = time, distance = 0, largestStep = 0, best = null;
  for (let i = path.length - 1; i >= 0; i--) {
    const point = path[i];
    if (lastTime - point.time > 250 || time - point.time > 1300) break;
    const step = Math.abs(lastY - point.y);
    distance += step;
    largestStep = Math.max(step, largestStep);
    const net = direction * (point.y - y);
    if (net >= travel && net >= 0.75 * distance && largestStep <= 0.72 * net && time - point.time >= 65) {
      if (best === null || direction * (point.y - best) > 0) best = point.y;
    }
    lastTime = point.time;
    lastY = point.y;
  }
  return best;
}

function dropWindow(path, last, top) {
  // Use the moving middle of the downswing. A pause at its top must not make a
  // fast player appear slow. A jump across both marks supplies no useful duration.
  const span = last.y - top;
  let start = null;
  for (const point of [...path, last]) {
    if (point.y < top + span * 0.18) start = null;
    else if (start === null) start = point.time;
    if (point.y >= top + span * 0.72 && start !== null) {
      return Math.round(Math.min(850, Math.max(300, (point.time - start) * 1.25)));
    }
  }
  return 300;
}

export function normalizeGestureRange(range) {
  if (!range || !Number.isFinite(range.lift) || !Number.isFinite(range.strike) ||
      range.lift < 0 || range.strike > 1 || range.strike - range.lift < 0.045) return null;
  const valid = { lift: range.lift, strike: range.strike };
  if (Number.isFinite(range.dropWindowMs)) valid.dropWindowMs = Math.min(850, Math.max(300, range.dropWindowMs));
  return valid;
}

export function createRangeCalibration() {
  let cycles = [], range = null;
  let last = null, path = [], raised = false, top, bottom, legStart, reacquired;

  function clearPartial() {
    last = null;
    path = [];
    raised = false;
    reacquired = null;
  }

  function snapshot() {
    return { count: cycles.length, range, raised };
  }

  function sample(trace) {
    if (range) return snapshot();
    const { time, trackedY: y } = trace;
    if (!Number.isFinite(time) || hardResets.has(trace.reason)) {
      clearPartial();
      return snapshot();
    }
    if (last && (time <= last.time || time - last.time > 900)) clearPartial();
    if (!Number.isFinite(y) || y < 0 || y > 1 || trace.tracking === 'none') return snapshot();
    if (last && Math.abs(y - last.y) > 0.24) {
      const span = bottom - top;
      // A hand can cross the motion lane between frames. Only calibration may
      // bridge this gap: the trusted leg must have already departed the top and
      // the lower endpoint must then be confirmed by a second nearby observation.
      if (raised && !reacquired && y > last.y && time - last.time >= 120 && time - last.time <= 450 &&
          last.y >= top + span * 0.12 && Math.abs(y - bottom) < span * 0.32) {
        reacquired = { y, time };
      } else clearPartial();
    }
    last = { y, time };
    if (raised && time - legStart > 2400) {
      clearPartial();
      last = { y, time };
    }
    if (!raised) {
      path = path.filter(point => time - point.time <= 1300);
      const origin = legOrigin(path, y, time, 1, minimumTravel);
      if (origin !== null) {
        bottom = origin;
        raised = true;
        top = y;
        legStart = time;
        path = [];
      }
    } else if (y <= top) {
      top = y;
      path = [];
      reacquired = null;
    } else {
      const span = bottom - top;
      const returnDistance = Math.max(minimumTravel * 0.85, span * 0.74);
      const descent = legOrigin(path, y, time, -1, Math.max(0.065, Math.min(0.15, span * 0.52)));
      const confirmed = reacquired && time > reacquired.time && time - reacquired.time <= 180 &&
        Math.abs(y - reacquired.y) <= Math.min(0.11, span * 0.25);
      if (y - top >= returnDistance && (descent !== null || confirmed) && time - legStart >= 70) {
        cycles.push({ top, bottom: Math.max(bottom, y), window: dropWindow(path, last, top) });
        if (cycles.length === 3) {
          const high = medianOfThree(cycles.map(cycle => cycle.top));
          const low = medianOfThree(cycles.map(cycle => cycle.bottom));
          range = { lift: high + (low - high) * 0.24, strike: high + (low - high) * 0.76,
            dropWindowMs: medianOfThree(cycles.map(cycle => cycle.window)) };
        }
        path = [];
        raised = false;
        reacquired = null;
      }
    }
    path.push(last);
    return snapshot();
  }

  return {
    sample,
    reset() {
      cycles = [];
      range = null;
      clearPartial();
    }
  };
}
