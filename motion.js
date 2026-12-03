// All coordinates refer to the complete, uncropped video frame; y increases downwards.
export const handLane = Object.freeze({ left: 0.25, right: 0.75, lift: 0.38, strike: 0.60 });

/**
 * Detect one lift/strike pair from timestamped RGBA frames. Timestamps are in ms.
 * Optional onSample receives locally computed metrics, the decision reason and action.
 * Its y/spread describe changed pixels even when they fail the gesture filters.
 */
export class MotionDetector {
  constructor(width, height, onSample) {
    this.width = width;
    this.height = height;
    this.left = Math.floor(width * handLane.left);
    this.right = Math.ceil(width * handLane.right);
    this.laneSize = (this.right - this.left) * height;
    this.previous = new Uint8Array(width * height);
    this.lastFrame = null;
    this.onSample = onSample;
    this.lumaTotal = 0;
    this.clearGesture();
  }

  clearGesture() {
    this.liftedAt = null;
    this.path = [];
  }

  cancelGesture() {
    const action = this.liftedAt === null ? null : 'cancelLift';
    this.clearGesture();
    return action;
  }

  emit(trace, reason, y, action) {
    if (trace) {
      trace.reason = reason;
      trace.action = action;
      this.onSample(trace);
    }
    return { y, action };
  }

  sample(rgba, time) {
    // Count changed pixels and measure their vertical centroid inside the marked lane.
    let changed = 0;
    let changedY = 0;
    let changedY2 = 0;
    let outside = 0;
    let brightnessDelta = 0;
    let index = 0;
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++, index++) {
        const offset = index * 4;
        const luma = (rgba[offset] * 77 + rgba[offset + 1] * 150 + rgba[offset + 2] * 29) >> 8;
        const delta = luma - this.previous[index];
        this.previous[index] = luma;
        brightnessDelta += delta;
        if (Math.abs(delta) < 22) continue;
        if (x < this.left || x >= this.right) {
          outside++;
        } else {
          changed++;
          changedY += y;
          changedY2 += y * y;
        }
      }
    }
    const first = this.lastFrame === null;
    const gap = first ? Infinity : time - this.lastFrame;
    this.lastFrame = time;
    const pixels = this.previous.length;
    const center = changed ? changedY / changed : 0;
    const variance = changed ? changedY2 / changed - center * center : 0;
    let trace;
    if (this.onSample) {
      // Summing successive brightness deltas reuses the pixel pass above.
      this.lumaTotal += brightnessDelta;
      const hasCenter = !first && changed > 0;
      trace = {
        time,
        y: hasCenter ? center / (this.height - 1) : null,
        inside: first ? 0 : changed / this.laneSize,
        outside: first ? 0 : outside / (pixels - this.laneSize),
        spread: hasCenter ? Math.sqrt(Math.max(variance, 0)) / this.height : null,
        luma: this.lumaTotal / pixels
      };
    }

    // A camera jump, autoexposure change, or interrupted stream invalidates the pair.
    let reason;
    if (first) reason = 'first_frame';
    else if (gap <= 0 || gap > 300) reason = 'frame_gap';
    else if (Math.abs(brightnessDelta) > 14 * pixels) reason = 'exposure';
    else if (changed > this.laneSize * 0.38) reason = 'inside_motion';
    else if (outside > (pixels - this.laneSize) * 0.38) reason = 'outside_motion';
    if (reason) return this.emit(trace, reason, null, this.cancelGesture());

    let action = null;
    if (this.liftedAt !== null && time - this.liftedAt > 4000) {
      action = this.cancelGesture();
      reason = 'hold_timeout';
    }
    if (changed < Math.max(6, this.laneSize * 0.004)) return this.emit(trace, reason ?? 'sparse', null, action);

    // Widely separated changes (e.g. a cut or someone else entering) are ambiguous.
    if (variance > (this.height * 0.19) ** 2) {
      return this.emit(trace, reason ?? 'dispersed', null, this.cancelGesture() ?? action);
    }
    const y = center / (this.height - 1);
    this.path = this.path.filter(point => time - point.time <= 900);
    if (this.liftedAt === null) {
      if (y <= handLane.lift && this.path.some(point => point.y - y >= 0.17)) {
        this.liftedAt = time;
        this.path = [];
        action = 'lift';
        reason = 'lift';
      } else reason ??= y <= handLane.lift ? 'short_rise' : 'below_lift';
    } else if (y >= handLane.strike) {
      const last = this.path.at(-1);
      const fastDescent = this.path.some(point => time - point.time <= 300 && y - point.y >= 0.16);
      action = last && y > last.y + 0.006 && fastDescent ? 'strike' : 'cancelLift';
      reason = action === 'strike' ? 'strike' : 'slow_descent';
      this.clearGesture();
    } else reason = 'above_strike';
    this.path.push({ y, time });
    return this.emit(trace, reason, y, action);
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
  video, onLift, onStrike, onStatus = () => {}, onMotion = () => {},
  onDisconnect = () => {}, onCancelLift = () => {}, onSample
}) {
  let generation = 0;
  let stream = null;
  let frameId = null;
  let pending = null;
  let activeDetector = null;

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
      const detector = new MotionDetector(canvas.width, canvas.height, onSample);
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
        if (time - lastReadable > 300 && detector.liftedAt !== null) {
          detector.cancelGesture();
          onMotion(null);
          onCancelLift('frame_gap');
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
