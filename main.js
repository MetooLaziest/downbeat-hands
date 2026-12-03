import { createAudioTransport } from './audio.js';
import { createJudge, HIT_WINDOW } from './engine.js';
import { createCamera } from './motion.js?v=3';
import { createGestureCoach } from './gesture-coach.js';
import { createSiege, gateNames, idleCity } from './siege.js';
import { renderCity } from './city.js';
import { catalog } from './catalog.js';

const byId = id => document.getElementById(id);
const trackMenu = byId('track');
const mode = byId('mode');
const timing = byId('timing');
const stage = byId('stage');
const city = byId('city');
const tracks = new Map();
let current = null;
let held = null;
let frame = 0;
let lastGestureRange = null;

function put(id, value) {
  const node = byId(id);
  const text = String(value);
  if (node && node.textContent !== text) node.textContent = text;
}

function hud(stats) {
  put('score', String(stats.score).padStart(5, '0'));
  put('combo', stats.combo);
  put('accuracy', stats.nextIndex ? stats.accuracy + '%' : '—');
}

function enableControls(busy) {
  document.body.dataset.running = String(busy);
  trackMenu.disabled = busy;
  mode.disabled = busy;
  timing.disabled = busy;
  byId('start').disabled = busy || !trackMenu.value || trackMenu.dataset.loading === 'true';
  byId('stop').disabled = !busy;
}

function release(run) {
  current = null;
  held = null;
  cancelAnimationFrame(frame);
  run.audio.stop();
  run.camera?.stop();
  document.body.dataset.cameraPhase = 'idle';
  if (run.camera) updateMode();
  enableControls(false);
}

function resetView() {
  stage.dataset.phase = 'idle';
  renderCity(city, idleCity());
  hud({ score: 0, combo: 0, nextIndex: 0 });
  put('cue', '准备守城');
  put('judgment', '待命');
  put('wave', '—');
  put('summary', '');
  byId('progress').value = 0;
}

function end(run, message = '') {
  if (run !== current) return;
  const stats = run.judge.snapshot();
  release(run);
  if (message) {
    resetView();
    put('summary', message);
    return;
  }
  const kept = Object.values(run.siege.integrity).filter(value => value >= 50).length;
  const victory = kept >= 2;
  stage.dataset.phase = 'done';
  renderCity(city, { ...idleCity(), phase: 'done', integrity: run.siege.integrity });
  put('cue', victory ? '守城成功' : '防线失守');
  put('judgment', victory ? '守住了' : '失守');
  const gates = Object.entries(run.siege.integrity).map(([gate, hp]) => gateNames[gate] + ' ' + hp + '%').join(' · ');
  put('summary', (victory ? '守城成功！' : '防线失守。') + ' 击退 ' + stats.hits + ' / ' + stats.total +
    ' 只，最高连击 ' + stats.maxCombo + '。' + gates + '。');
  byId('progress').value = 1;
  hud(stats);
}

function advance(run, audible) {
  // Positive compensation gives a consistently late input more time to land.
  const inputTime = audible - run.offset;
  const misses = run.judge.advance(inputTime);
  if (misses) {
    run.siege.resolve(run.judge.snapshot().nextIndex, audible);
    put('judgment', '漏防');
    run.coach?.missedBeat();
  }
  return inputTime;
}

function lift(run) {
  if (current !== run || !run.ready) return;
  const audible = run.audio.now();
  if (run.judge.lift(advance(run, audible))) stage.dataset.phase = 'lift';
}

function strike(run) {
  if (current !== run || !run.ready) return;
  const audible = run.audio.now();
  const result = run.judge.strike(advance(run, audible));
  const stats = run.judge.snapshot();
  run.siege.resolve(stats.nextIndex, audible, result.index);
  if (result.kind === 'perfect' || result.kind === 'good') {
    const quality = result.kind === 'perfect' ? '精准' : '命中';
    const offset = result.deltaMs;
    const verdict = quality + (offset ? ' · ' + (offset > 0 ? '晚 ' : '早 ') + Math.abs(offset) + ' ms' : ' · 正拍');
    put('judgment', verdict);
    run.coach?.strikeVerdict(verdict);
  } else if (result.kind !== 'unarmed') {
    put('judgment', '未合拍');
    run.coach?.strikeVerdict('未合拍');
  } else if (run.coach) {
    run.coach.strikeVerdict('未命中目标拍');
  }
  hud(stats);
}

function draw(run) {
  if (current !== run) return;
  const now = run.audio.now();
  advance(run, now);
  const beat = now * run.track.bpm / 60;
  const scene = run.siege.state(now, beat);
  const stats = run.judge.snapshot();
  const duration = run.track.bars * 4 * 60 / run.track.bpm;
  hud(stats);
  byId('progress').value = Math.min(1, Math.max(0, now / duration));
  put('wave', Math.min(scene.monster + 1, stats.total) + ' / ' + stats.total);
  if (beat < -0.04) {
    put('cue', '预备 · ' + Math.min(4, Math.ceil(-beat)));
  } else if (scene.phase === 'impact') {
    put('cue', '击退！');
  } else if (scene.phase === 'breach') {
    put('cue', gateNames[scene.gate] + '受损');
  } else if (scene.phase === 'done') {
    put('cue', '战斗结束');
  } else {
    put('cue', gateNames[scene.gate] + (stats.armed ? ' · 准备砸下' : ' · 举手迎敌'));
  }
  stage.dataset.phase = scene.phase === 'impact' ? 'strike' : stats.armed ? 'lift' : 'playing';
  renderCity(city, scene);
  const lastTargetTime = run.track.targets.at(-1) * 60 / run.track.bpm;
  if (now >= Math.max(duration, lastTargetTime + HIT_WINDOW + run.offset + 0.01)) end(run);
  else frame = requestAnimationFrame(() => draw(run));
}

function revealPanels(first, last = first) {
  if (first.getBoundingClientRect().top < 0 || last.getBoundingClientRect().bottom > window.innerHeight) {
    first.scrollIntoView({ block: 'start' });
  }
}

async function beginBattle(run) {
  if (!run || current !== run || run.starting || run.ready) return;
  run.starting = true;
  try {
    if (!await run.audio.start(run.track) || current !== run) return;
    if (run.camera) {
      run.camera.resetGesture();
      run.coach.battle();
      document.body.dataset.cameraPhase = 'battle';
    }
    run.ready = true;
    stage.focus({ preventScroll: true });
    revealPanels(stage, run.camera ? byId('gestureHUD') : stage);
    draw(run);
  } catch (error) {
    end(run, error.message || '音乐启动失败，请重试。');
  }
}

function practice(run, savedRange) {
  document.body.dataset.cameraPhase = 'practice';
  run.coach.practice(savedRange);
  put('cue', '城门待命 · 自由试挥');
  put('cameraStatus', '摄像头已开启，画面在本机处理。');
}

async function start() {
  const track = tracks.get(trackMenu.value);
  if (current) return;
  if (!track) {
    await updateTrack();
    return;
  }
  const run = { track, audio: createAudioTransport(), judge: createJudge(track),
    siege: createSiege(track), ready: false, offset: Number(timing.value) / 1000 };
  current = run;
  resetView();
  enableControls(true);
  try {
    if (mode.value === 'camera') {
      document.body.dataset.cameraPhase = 'connecting';
      run.coach = createGestureCoach(range => {
        lastGestureRange = range;
        run.camera.setGestureRange(range);
      });
      run.camera = createCamera({
        video: byId('camera'),
        onSample: trace => {
          if (current !== run || document.body.dataset.cameraPhase === 'connecting') return;
          if (!run.coach.sample(trace) || !run.ready) return;
          if (trace.action === 'lift') lift(run);
          if (trace.action === 'strike') strike(run);
          if (trace.action === 'cancelLift') run.judge.cancelLift();
        },
        onCancelLift: reason => {
          // A stalled video has no frame to carry its cancellation in onSample.
          if (reason !== 'frame_gap' || current !== run) return;
          run.judge.cancelLift();
          if (run.ready || lastGestureRange) run.coach.cancelled(reason, performance.now());
        },
        onStatus: value => { if (current === run) put('cameraStatus', value); },
        onDisconnect: value => end(run, value)
      });
      put('cue', '正在连接摄像头');
      if (!await run.camera.start() || current !== run) return;
      practice(run, lastGestureRange);
      byId('beginBattle').focus({ preventScroll: true });
      revealPanels(byId('gestureHUD'), byId('practicePanel'));
    } else {
      await beginBattle(run);
    }
  } catch (error) {
    if (current === run) end(run, error.message || '启动失败，请重试。');
  }
}

function manualDown(source) {
  if (!current?.ready || mode.value !== 'manual' || held !== null) return;
  held = source;
  lift(current);
}

function manualUp(source) {
  if (source !== held || !current) return;
  held = null;
  strike(current);
}

function cancelInput() {
  held = null;
  current?.judge.cancelLift();
}

stage.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || !current?.ready || mode.value !== 'manual') return;
  event.preventDefault();
  stage.setPointerCapture(event.pointerId);
  manualDown(event.pointerId);
});
stage.addEventListener('pointerup', event => manualUp(event.pointerId));
stage.addEventListener('lostpointercapture', event => { if (held === event.pointerId) cancelInput(); });
stage.addEventListener('pointercancel', event => { if (held === event.pointerId) cancelInput(); });
window.addEventListener('keydown', event => {
  if (event.code !== 'Space' || !current?.ready || mode.value !== 'manual') return;
  if (event.target.closest?.('input,select,textarea,a,button:not(#stage)')) return;
  event.preventDefault();
  if (!event.repeat) manualDown('space');
});
window.addEventListener('keyup', event => {
  if (event.code === 'Space' && held === 'space') {
    event.preventDefault();
    manualUp('space');
  }
});
window.addEventListener('blur', () => { if (held !== null) cancelInput(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && current) end(current, '离开页面，本轮已结束。可以开始新一轮。');
});
window.addEventListener('pagehide', () => { if (current) release(current); });

function updateMode() {
  document.body.dataset.mode = mode.value;
  put('startLabel', mode.value === 'camera' ? '开启摄像头' : '开始演奏');
  put('cameraStatus', mode.value === 'camera' ? '开启后可以先用自己的动作校准。' : '');
}
let selection = 0;
async function updateTrack() {
  const token = ++selection;
  const id = trackMenu.value;
  trackMenu.dataset.loading = 'true';
  resetView();
  enableControls(false);
  put('trackInfo', '正在载入曲谱…');
  try {
    let track = tracks.get(id);
    if (!track) {
      const response = await fetch('./tracks/' + id + '.json');
      if (!response.ok) throw new Error('曲目载入失败');
      track = await response.json();
      tracks.set(id, track);
    }
    if (token !== selection) return;
    put('trackInfo', track.description);
  } catch {
    if (token !== selection) return;
    put('trackInfo', '曲谱载入失败。点击开始可重新载入，或选择其他曲目。');
  }
  trackMenu.dataset.loading = 'false';
  enableControls(false);
}

byId('start').addEventListener('click', start);
byId('beginBattle').addEventListener('click', () => {
  if (document.body.dataset.cameraPhase === 'practice') beginBattle(current);
});
byId('retryGesture').addEventListener('click', () => {
  if (current && !current.starting && document.body.dataset.cameraPhase === 'practice') practice(current, null);
});
byId('stop').addEventListener('click', () => { if (current) end(current, '本轮已结束，可重新出战。'); });
mode.addEventListener('change', updateMode);
trackMenu.addEventListener('change', updateTrack);
timing.addEventListener('input', () => put('offsetValue', (Number(timing.value) > 0 ? '+' : '') + timing.value + ' ms'));
updateMode();
resetView();
enableControls(false);

trackMenu.replaceChildren();
for (const track of catalog) {
  trackMenu.add(new Option(track.title + ' · ' + track.bpm + ' BPM · ' + track.level, track.id));
}
updateTrack();
