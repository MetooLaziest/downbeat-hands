import { MotionRegions } from './motion-region.js';
import { normalizeGestureRange } from './gesture-calibration.js';

// All coordinates refer to the complete, uncropped video frame; y increases downwards.
export const handLane = Object.freeze({ left: 0.25, right: 0.75, lift: 0.38, strike: 0.60 });

// A motion trail must cross an intermediate position before it can arm or strike.
// This prevents two alternating, spatially separated light patches from forming a swing.
function travelled(path, y, time, duration, direction, required, intermediate, margin) {
  let farthest = 0;
  for (const point of path) {
    if (time - point.time > duration) continue;
    const distance = direction * (point.y - y);
    if (!intermediate && distance >= required) return true;
    if (farthest >= required && distance >= margin && distance <= farthest - margin) return true;
    farthest = Math.max(farthest, distance);
  }
  return false;
}

class GestureState {
  constructor(intermediate) {
    this.intermediate = intermediate;
    this.setRange(null);
    this.clear();
  }

  setRange(range) {
    this.range = range ?? handLane;
    const span = this.range.strike - this.range.lift;
    this.riseTravel = range ? Math.min(0.17, span * 0.72) : 0.17;
    this.dropTravel = range ? Math.min(0.16, span * 0.68) : 0.16;
    this.dropWindowMs = range?.dropWindowMs ?? 300;
    this.margin = range ? Math.min(0.025, this.dropTravel * 0.25) : 0.025;
  }

  clear() {
    this.liftedAt = null;
    this.path = [];
  }

  cancel() {
    const action = this.liftedAt === null ? null : 'cancelLift';
    this.clear();
    return action;
  }

  expired(time) {
    return this.liftedAt !== null && time - this.liftedAt > 4000;
  }

  observe(y, time) {
    this.path = this.path.filter(point => time - point.time <= 900);
    let action = null, reason;
    if (this.liftedAt === null) {
      if (y <= this.range.lift && travelled(this.path, y, time, 900, 1, this.riseTravel, this.intermediate, this.margin)) {
        this.liftedAt = time;
        this.path = [];
        action = reason = 'lift';
      } else reason = y <= this.range.lift ? 'short_rise' : 'below_lift';
    } else if (y >= this.range.strike) {
      const last = this.path.at(-1);
      const fast = travelled(this.path, y, time, this.dropWindowMs, -1, this.dropTravel, this.intermediate, this.margin);
      action = last && y > last.y + 0.006 && fast ? 'strike' : 'cancelLift';
      reason = action === 'strike' ? 'strike' : 'slow_descent';
      this.clear();
    } else reason = 'above_strike';
    this.path.push({ y, time });
    return { reason, action };
  }
}

function continuous(anchor, x, y) {
  return Math.abs(x - anchor.x) <= 0.15 && Math.abs(y - anchor.y) <= 0.24;
}

/** y is the raw motion centroid; trackedY is the position accepted by the current tracker. */
export class MotionDetector {
  constructor(width, height, onSample, compareBaseline = false) {
    this.width = width;
    this.height = height;
    this.left = Math.floor(width * handLane.left);
    this.right = Math.ceil(width * handLane.right);
    this.laneSize = (this.right - this.left) * height;
    this.previous = new Uint8Array(width * height);
    this.regions = new MotionRegions(width, height);
    this.lastFrame = null;
    this.onSample = onSample;
    this.lumaTotal = 0;
    this.current = new GestureState(true);
    this.baseline = compareBaseline ? new GestureState(false) : null;
    this.anchor = null;
    this.resetUncertainty();
  }

  resetUncertainty() {
    this.uncertainSince = null;
    this.clusterSince = null;
  }

  clearGesture() {
    this.current.clear();
    this.baseline?.clear();
    this.anchor = null;
    this.resetUncertainty();
  }

  setGestureRange(range) {
    this.current.setRange(normalizeGestureRange(range));
    this.current.clear();
    this.anchor = null;
    this.resetUncertainty();
  }

  // V1 follows the original global centroid state machine, independently of V2.
  baselineDecision(hardReset, sparse, dispersed, y, time) {
    const state = this.baseline;
    if (hardReset) return { reason: hardReset, action: state.cancel() };
    const timedOut = state.expired(time);
    const timeoutAction = timedOut ? state.cancel() : null;
    if (sparse) return { reason: timedOut ? 'hold_timeout' : 'sparse', action: timeoutAction };
    if (dispersed) return { reason: timedOut ? 'hold_timeout' : 'dispersed', action: state.cancel() ?? timeoutAction };
    const result = state.observe(y, time);
    return timedOut && !result.action ? { reason: 'hold_timeout', action: timeoutAction } : result;
  }

  track(hardReset, sparse, dispersed, x, y, time, minimum) {
    const state = this.current;
    if (hardReset || state.expired(time)) {
      this.anchor = null;
      this.resetUncertainty();
      return { reason: hardReset || 'hold_timeout', action: state.cancel(), y: null, tracking: 'none' };
    }
    if (this.anchor && state.liftedAt === null && time - this.anchor.time > 900) {
      this.anchor = null;
      state.clear();
    }
    let point = null, tracking = 'none';
    if (!sparse) {
      if (!dispersed && (!this.anchor || continuous(this.anchor, x, y))) {
        point = { x, y };
        tracking = 'global';
      } else {
        point = this.regions.find(this.anchor, minimum, continuous);
        if (point) tracking = 'local';
        else {
          this.uncertainSince ??= time;
          if (this.regions.hasCluster) this.clusterSince ??= time;
          else this.clusterSince = null;
        }
      }
    }
    if (!point) {
      let action = null;
      const waiting = this.uncertainSince !== null;
      // A held hand stops changing pixels. Alternating fine grain and quiet frames
      // retain a bounded hold. Sustained, coherent ambiguity ends it sooner.
      const grace = state.liftedAt !== null ? 900 : 200;
      const competing = this.clusterSince !== null && time - this.clusterSince >= 200;
      if (waiting && (time - this.uncertainSince >= grace || competing)) {
        action = state.cancel();
        this.anchor = null;
        this.resetUncertainty();
      }
      return { reason: sparse && !action ? 'sparse' : 'dispersed', action, y: null, tracking };
    }
    this.anchor = { ...point, time };
    this.resetUncertainty();
    return { ...state.observe(point.y, time), y: point.y, tracking };
  }

  sample(rgba, time) {
    let changed = 0, changedX = 0, changedY = 0, changedY2 = 0;
    let outside = 0, brightnessDelta = 0, index = 0;
    this.regions.clear();
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++, index++) {
        const offset = index * 4;
        const luma = (rgba[offset] * 77 + rgba[offset + 1] * 150 + rgba[offset + 2] * 29) >> 8;
        const delta = luma - this.previous[index];
        this.previous[index] = luma;
        brightnessDelta += delta;
        if (Math.abs(delta) < 22) continue;
        if (x < this.left || x >= this.right) outside++;
        else {
          changed++;
          changedX += x;
          changedY += y;
          changedY2 += y * y;
          this.regions.add(x, y);
        }
      }
    }
    const first = this.lastFrame === null;
    const gap = first ? Infinity : time - this.lastFrame;
    this.lastFrame = time;
    const pixels = this.previous.length;
    const center = changed ? changedY / changed : 0;
    const variance = changed ? changedY2 / changed - center * center : 0;
    const x = changed ? changedX / changed / (this.width - 1) : null;
    const y = changed ? center / (this.height - 1) : null;
    const minimum = Math.max(6, this.laneSize * 0.004);
    const sparse = changed < minimum;
    const dispersed = variance > (this.height * 0.19) ** 2;
    let hardReset = null;
    if (first) hardReset = 'first_frame';
    else if (gap <= 0 || gap > 300) hardReset = 'frame_gap';
    else if (Math.abs(brightnessDelta) > 14 * pixels) hardReset = 'exposure';
    else if (changed > this.laneSize * 0.38) hardReset = 'inside_motion';
    else if (outside > (pixels - this.laneSize) * 0.38) hardReset = 'outside_motion';

    const result = this.track(hardReset, sparse, dispersed, x, y, time, minimum);
    const baseline = this.baseline ? this.baselineDecision(hardReset, sparse, dispersed, y, time) : null;
    if (this.onSample) {
      this.lumaTotal += brightnessDelta;
      const trace = {
        time, y: first ? null : y,
        inside: first ? 0 : changed / this.laneSize, outside: first ? 0 : outside / (pixels - this.laneSize),
        spread: !first && changed ? Math.sqrt(Math.max(variance, 0)) / this.height : null,
        luma: this.lumaTotal / pixels, trackedY: result.y, tracking: result.tracking,
        action: result.action, reason: result.reason
      };
      if (result.y !== null) trace.trackedX = this.anchor.x;
      if (baseline) trace.baseline = baseline;
      this.onSample(trace);
    }
    return { y: result.y, action: result.action };
  }
}

function cameraError(error) {
  switch (error.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '摄像头权限未开启，请检查浏览器权限，或切换输入方式。';
    case 'NotFoundError':
      return '没有找到摄像头，可切换输入方式。';
    case 'NotReadableError':
      return '摄像头被占用或暂时不可用，可关闭其他相机应用再试。';
    default:
      return '无法启动摄像头，可重试或切换输入方式。';
  }
}

/** start() resolves true when ready, false if stopped during setup, or rejects on failure. */
export function createCamera({
  video, onLift = () => {}, onStrike = () => {}, onStatus = () => {}, onMotion = () => {},
  onDisconnect = () => {}, onCancelLift = () => {}, onSample, compareBaseline = false, onBaselineCancelLift = () => {}
}) {
  let generation = 0;
  let stream = null;
  let frameId = null;
  let pending = null;
  let activeDetector = null;
  let gestureRange = null;

  function stop() {
    generation++;
    activeDetector = null;
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    pending = null;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    video.srcObject = null;
    onMotion(null);
  }

  async function open(id) {
    function disconnect(message) {
      if (generation !== id) return;
      stop();
      onStatus(message);
      onDisconnect(message);
    }
    try {
      if (!globalThis.navigator?.mediaDevices?.getUserMedia) {
        throw new Error('摄像头需要通过 HTTPS 或 localhost 打开游戏。');
      }
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
      });
      if (generation !== id) {
        for (const track of media.getTracks()) track.stop();
        return false;
      }
      stream = media;
      for (const track of media.getVideoTracks()) {
        track.addEventListener('ended', () => {
          disconnect('摄像头连接已断开，请重新开启或切换输入方式。');
        }, { once: true });
      }
      video.muted = true;
      video.playsInline = true;
      video.srcObject = media;
      await video.play();
      if (generation !== id) return false;
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 72;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('当前浏览器无法读取摄像头画面，可切换输入方式。');
      const detector = new MotionDetector(canvas.width, canvas.height, onSample, compareBaseline);
      if (gestureRange) detector.setGestureRange(gestureRange);
      activeDetector = detector;
      let previousTime = -1;
      let previousSample = -Infinity;
      let lastReadable = performance.now();
      function frame(time) {
        if (generation !== id) return;
        if (video.readyState >= 2 && video.currentTime !== previousTime && time - previousSample >= 20) {
          previousTime = video.currentTime;
          previousSample = time;
          // A transient decoding failure can recover on a later frame.
          let pixels;
          try {
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          } catch { /* Checked by the stalled-frame timeout below. */ }
          if (pixels) {
            lastReadable = time;
            const { action, y } = detector.sample(pixels.data, time);
            onMotion(y);
            if (action === 'lift') onLift();
            if (action === 'strike') onStrike();
            if (action === 'cancelLift') onCancelLift();
          }
        }
        if (time - lastReadable > 2500) {
          disconnect('摄像头画面已中断，请重新开启或切换输入方式。');
          return;
        }
        if (time - lastReadable > 300 && (detector.current.liftedAt !== null || detector.baseline?.liftedAt != null)) {
          const wasLifted = detector.current.liftedAt !== null;
          const baselineLifted = detector.baseline?.liftedAt != null;
          detector.clearGesture();
          onMotion(null);
          if (wasLifted) onCancelLift('frame_gap');
          if (baselineLifted) onBaselineCancelLift('frame_gap');
        }
        if (generation === id) frameId = requestAnimationFrame(frame);
      }
      frameId = requestAnimationFrame(frame);
      onStatus('摄像头已就绪，在中央区域举高手，再随鼓点向下挥。');
      return true;
    } catch (error) {
      if (generation !== id) return false;
      stop();
      const message = error.name === 'Error' ? error.message : cameraError(error);
      onStatus(message);
      throw new Error(message, { cause: error });
    }
  }

  return {
    setGestureRange(range) {
      gestureRange = normalizeGestureRange(range);
      activeDetector?.setGestureRange(gestureRange);
    },
    resetGesture() {
      // Begin a fresh observation using the current camera frame as its baseline.
      activeDetector?.clearGesture();
    },
    start() {
      if (frameId !== null) return Promise.resolve(true);
      if (!pending) {
        const id = ++generation;
        onStatus('正在连接摄像头…');
        const request = open(id).finally(() => { if (pending === request) pending = null; });
        pending = request;
      }
      return pending;
    },
    stop
  };
}
