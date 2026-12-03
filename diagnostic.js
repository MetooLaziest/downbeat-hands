import { createAudioTransport } from './audio.js';
import { createJudge } from './engine.js';
import { createCamera } from './motion.js?v=2';
import { buildSummary } from './diagnostic-report.js?v=2';

const $ = id => document.getElementById(id);
const secondsPerBeat = 0.75;
const freeStarts = [0, 4, 8];
const targetBeats = [16, 19, 22, 25];
const lastBeat = 27;
const drumTrack = {
  bpm: 80, bars: 7, targets: targetBeats,
  events: Array.from({ length: 14 }, (_, i) => {
    const beat = 12 + i;
    return { beat, voice: targetBeats.includes(beat) ? 'kick' : 'hat', gain: targetBeats.includes(beat) ? 1 : 0.45 };
  })
};
let session = null;
let result = null;
let animation = 0;

function put(id, text) {
  const node = $(id);
  if (node && node.textContent !== text) node.textContent = text;
}
function rounded(value, decimals = 3) {
  return Number.isFinite(value) ? Number(value.toFixed(decimals)) : null;
}
function environment() {
  // Only a family and major version leave the page; never export a full user agent.
  const ua = navigator.userAgent;
  const engines = [['Edge', /Edg(?:A|iOS)?\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]];
  const found = engines.find(([,pattern]) => pattern.test(ua));
  return {
    browser: found ? found[0] + ' ' + ua.match(found[1])[1] : '其他浏览器',
    platform: /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ||
      (/Mac/.test(ua) && navigator.maxTouchPoints > 1) ? 'iOS / iPadOS' :
      /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '其他',
    secureContext: window.isSecureContext, mediaApi: Boolean(navigator.mediaDevices?.getUserMedia)
  };
}

function idleButtons(busy) {
  $('diagStart').disabled = busy;
  $('diagStop').disabled = !busy;
  $('diagBeginTrial').hidden = true;
}
function cameraSize() {
  const video = $('diagVideo');
  if (video.videoWidth && video.videoHeight) {
    $('diagFrame').style.setProperty('--camera-ratio', video.videoWidth + ' / ' + video.videoHeight);
  }
}
$('diagVideo').addEventListener('resize', cameraSize);
$('diagVideo').addEventListener('loadedmetadata', cameraSize);

function phaseAt(seconds) {
  if (seconds < 0) return 'still';
  return seconds < 12 * secondsPerBeat ? 'free' : 'beat';
}
function capture(s, trace) {
  if (s !== session || !s.timed) return;
  const seconds = s.audio.now();
  const t = Math.max(0, Math.round(trace.time - s.begin));
  const phase = phaseAt(seconds);
  s.report.samples.push({
    t, phase, baseline: trace.baseline, tracking: trace.tracking, trackedY: rounded(trace.trackedY),
    y: rounded(trace.y), inside: rounded(trace.inside, 4), outside: rounded(trace.outside, 4),
    spread: rounded(trace.spread), luma: rounded(trace.luma, 1), reason: trace.reason, action: trace.action
  });
  if (phase !== 'beat') return;
  // Score both detectors against the exact same audio timestamp, before painting feedback.
  scoreAction(s.baselineJudge, s.report.baselineStrikes, trace.baseline?.action, seconds, t);
  const strike = scoreAction(s.judge, s.report.strikes, trace.action, seconds, t);
  if (strike) {
    const timing = strike.deltaMs === 0 ? '正拍' : (strike.deltaMs < 0 ? '早 ' : '晚 ') + Math.abs(strike.deltaMs) + ' ms';
    const label = strike.kind === 'perfect' ? '精准' : strike.kind === 'good' ? '命中' : '未命中';
    put('diagJudgment', label + ' · ' + timing);
  }
}
function previewMotion(y) {
  const frame = $('diagFrame');
  frame.dataset.motion = y == null ? 'off' : 'on';
  if (y != null) frame.style.setProperty('--hand-y', 100 * y + '%');
}
function nearestTarget(seconds) {
  const times = targetBeats.map(beat => beat * secondsPerBeat);
  return times.reduce((index, time, i) =>
    Math.abs(time - seconds) < Math.abs(times[index] - seconds) ? i : index, 0);
}
function scoreAction(judge, strikes, kind, seconds, t) {
  if (kind === 'cancelLift') {
    judge.cancelLift();
    return;
  }
  if (kind === 'lift') {
    judge.lift(seconds);
    return;
  }
  if (kind !== 'strike') return;
  const targetIndex = nearestTarget(seconds);
  const deltaMs = Math.round((seconds - targetBeats[targetIndex] * secondsPerBeat) * 1000);
  const hit = judge.strike(seconds);
  const strike = { t, targetIndex, deltaMs, kind: hit.kind, matchedIndex: hit.index ?? null };
  strikes.push(strike);
  return strike;
}
function textSummary(report, summary) {
  return ['落拍 · 手势实测 v' + report.version, report.environment.platform + ' / ' + report.environment.browser,
    ...summary.rows.map(row => row.label + '：' + row.value), summary.finding, summary.next,
    ...(report.error ? ['提示：' + report.error] : []),
    '本人确认自由动作次数：' + (report.selfFreeCount ?? '未填写')].join('\n');
}
function showReport() {
  const summary = buildSummary(result);
  const rows = $('diagRows');
  rows.replaceChildren();
  for (const { label, value } of summary.rows) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    rows.append(dt, dd);
  }
  put('diagFinding', summary.finding);
  put('diagNext', summary.next);
  $('diagText').value = textSummary(result, summary);
  $('diagReport').hidden = false;
}

function finish(s, outcome, error = '', errorCode = '') {
  if (session !== s) return;
  session = null;
  cancelAnimationFrame(animation);
  clearTimeout(s.watchdog);
  s.report.durationMs = s.timed ? Math.round(performance.now() - s.begin) : 0;
  s.report.outcome = outcome;
  if (error) s.report.error = error;
  if (errorCode) s.report.errorCode = errorCode;
  if (s.timed) {
    s.report.judgment = s.judge.snapshot();
    s.report.baselineJudgment = s.baselineJudge.snapshot();
  }
  s.camera.stop();
  s.audio.stop();
  result = s.report;
  idleButtons(false);
  put('diagPhase', outcome === 'completed' ? '测试完成' : '本轮已结束');
  put('diagCue', '查看下方结果，将诊断文件或摘要发回原对话。');
  put('diagCount', '');
  put('diagStatus', error || '摄像头已关闭。');
  $('diagFrame').dataset.tone = '';
  if (outcome === 'completed') $('diagProgress').value = 1;
  $('diagSelf').value = 'unknown';
  showReport();
  if (outcome !== 'hidden' && !document.hidden) $('diagReport').focus();
}

async function openCamera() {
  if (session) return;
  const s = { audio: createAudioTransport(), judge: createJudge(drumTrack), baselineJudge: createJudge(drumTrack), timed: false, report: {
    version: 2, protocol: 'single-hand-80bpm-v1', environment: environment(), camera: {},
    durationMs: 0, attempts: { free: 3, beat: 4 }, selfFreeCount: null,
    samples: [], targetsMs: [], freeCueMs: [], strikes: [], baselineStrikes: [], interruptions: [], offsetMs: 0
  }};
  session = s;
  result = null;
  $('diagReport').hidden = true;
  $('diagProgress').value = 0;
  put('copyStatus', '');
  put('diagPhase', '连接摄像头');
  put('diagCue', '允许相机后，把一只手放进中间框。');
  put('diagActions', '等待动作');
  put('diagJudgment', '等待跟拍');
  put('diagCount', '');
  idleButtons(true);
  s.camera = createCamera({
    video: $('diagVideo'), compareBaseline: true, onMotion: previewMotion,
    onLift: () => put('diagActions', '已识别举手'),
    onStrike: () => put('diagActions', '已识别下砸'),
    onCancelLift: reason => {
      put('diagActions', '举手已取消');
      if (reason === 'frame_gap' && s.timed) {
        s.judge.cancelLift();
        s.report.interruptions.push({ t: Math.round(performance.now() - s.begin), phase: phaseAt(s.audio.now()), reason });
      }
    },
    onBaselineCancelLift: () => s.baselineJudge.cancelLift(),
    onStatus: text => { if (session === s) put('diagStatus', text); },
    onDisconnect: text => finish(s, 'disconnected', text), onSample: trace => capture(s, trace)
  });
  try {
    if (!await s.camera.start() || session !== s) return;
    cameraSize();
    const video = $('diagVideo');
    const settings = video.srcObject?.getVideoTracks()[0]?.getSettings?.() || {};
    s.report.camera = { width: video.videoWidth || settings.width || null, height: video.videoHeight || settings.height || null,
      nominalFps: rounded(settings.frameRate, 1) };
    $('diagBeginTrial').hidden = false;
    put('diagPhase', '调整站位');
    put('diagCue', '让手在中央框里自然放低。站好后点击「开始测试」。');
    put('diagStatus', '预览就绪。站位时的动作不计入报告。');
  } catch (error) {
    finish(s, 'camera-error', error.message, error.cause?.name || 'CameraError');
  }
}

function draw(s) {
  if (session !== s) return;
  const seconds = s.audio.now();
  const beat = seconds / secondsPerBeat;
  const phase = phaseAt(seconds);
  $('diagProgress').value = Math.min(1, Math.max(0, (beat + 4) / (lastBeat + 4)));
  $('diagFrame').dataset.tone = '';
  if (phase === 'still') {
    put('diagPhase', '1 / 3 · 静止');
    put('diagCue', '手放低，保持不动。先测背景噪声。');
    put('diagCount', String(Math.min(3, Math.ceil(-seconds))));
  } else if (phase === 'free') {
    const attempt = Math.floor(beat / 4) + 1;
    put('diagPhase', '2 / 3 · 自然动作');
    put('diagCount', attempt + ' / 3');
    put('diagCue', '按平时的方式举高、下砸一次，然后等下一个数字。');
  } else {
    s.judge.advance(seconds);
    s.baselineJudge.advance(seconds);
    put('diagPhase', '3 / 3 · 跟鼓点');
    const next = targetBeats.findIndex(target => beat < target + 0.30);
    if (next < 0) {
      put('diagCount', '4 / 4');
      put('diagCue', '可以放下手了。');
    } else {
      const until = targetBeats[next] - beat;
      put('diagCount', (next + 1) + ' / 4');
      put('diagCue', until > 1.2 ? '准备举手，小拍之后会响重鼓。' :
        until > 0.08 ? '举手，准备随重鼓下砸。' : '砸下！');
      $('diagFrame').dataset.tone = until <= 0 ? 'beat' : '';
    }
  }
  if (beat >= lastBeat) {
    finish(s, 'completed');
    return;
  }
  animation = requestAnimationFrame(() => draw(s));
}

async function beginTrial() {
  const s = session;
  if (!s || s.beginning) return;
  s.beginning = true;
  $('diagBeginTrial').hidden = true;
  put('diagPhase', '准备测试');
  put('diagStatus', '只在本页记录动作数值。');
  // A suspended audio device must not keep the camera open and collect indefinitely.
  s.watchdog = setTimeout(() => finish(s, 'audio-error', '音频时钟未正常推进，请检查音频输出后重试。'), 35000);
  try {
    if (!await s.audio.start(drumTrack) || session !== s) return;
    s.begin = performance.now();
    s.camera.resetGesture();
    s.timed = true;
    const originMs = -s.audio.now() * 1000;
    s.report.targetsMs = targetBeats.map(beat => Math.round(originMs + beat * secondsPerBeat * 1000));
    s.report.freeCueMs = freeStarts.map(beat => Math.round(originMs + beat * secondsPerBeat * 1000));
    put('diagActions', '等待举手');
    document.querySelector('.trial-panel').scrollIntoView({ block: 'start' });
    draw(s);
  } catch {
    finish(s, 'audio-error', '音频未能启动，请检查浏览器的音频输出后重试。');
  }
}

$('diagStart').addEventListener('click', openCamera);
$('diagBeginTrial').addEventListener('click', beginTrial);
$('diagStop').addEventListener('click', () => { if (session) finish(session, 'stopped'); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && session) finish(session, 'hidden', '切出页面，本轮已停止。');
});
window.addEventListener('pagehide', () => { if (session) finish(session, 'hidden'); });
$('diagSelf').addEventListener('change', () => {
  if (!result) return;
  result.selfFreeCount = $('diagSelf').value === 'unknown' ? null : Number($('diagSelf').value);
  showReport();
  put('copyStatus', '');
});
$('diagDownload').addEventListener('click', () => {
  if (!result) return;
  const blob = new Blob([JSON.stringify(result)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'downbeat-gesture-report.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  put('copyStatus', '请将下载的 JSON 附到原对话。');
});
$('diagCopy').addEventListener('click', async () => {
  if (!result) return;
  try {
    await navigator.clipboard.writeText($('diagText').value);
    put('copyStatus', '已复制。请粘贴到原对话。');
  } catch {
    const text = $('diagText');
    const details = text.closest('details');
    if (details) details.open = true;
    text.focus();
    text.select();
    put('copyStatus', '请复制已选中的摘要，粘贴到原对话。');
  }
});
idleButtons(false);
