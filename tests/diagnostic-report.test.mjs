import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary } from '../diagnostic-report.js';

const targetsMs = [2600, 3600, 4600, 5600];
const findRow = (summary, label) => summary.rows.find(row => row.label === label)?.value;

function session(offsets = [0, 12, -8, 10]) {
  const samples = [];
  for (let t = 0; t <= 6000; t += 40) {
    const phase = t < 1000 ? 'still' : t < 2000 ? 'free' : 'beat';
    samples.push({ t, phase, reason: 'sparse', action: null, y: null });
  }
  function mark(t, action, reason = action) {
    Object.assign(samples[Math.round(t / 40)], { action, reason, y: action === 'lift' ? 0.25 : 0.7 });
  }
  mark(1120, 'lift');
  mark(1320, 'strike');
  const strikes = offsets.map((deltaMs, index) => {
    const t = targetsMs[index] + deltaMs;
    const kind = Math.abs(deltaMs) <= 65 ? 'perfect' : Math.abs(deltaMs) <= 155 ? 'good' : 'empty';
    mark(t - 320, 'lift');
    mark(t, 'strike');
    return { t, kind, deltaMs, matchedIndex: kind === 'empty' ? null : index, targetIndex: index };
  });
  return { version: 1, outcome: 'completed', durationMs: 6000, samples, targetsMs: [...targetsMs], strikes,
    camera: { width: 640, height: 480, frameRate: 60 }, attempts: { free: 3, beat: 4 }, selfFreeCount: null };
}

test('uses observed cadence and actual judgments, shows prompted and reported free movements separately', () => {
  const report = session();
  const before = JSON.stringify(report);
  const result = buildSummary(report);
  assert.equal(findRow(result, '实测采样'), '25.0 帧/秒 · 151 帧');
  assert.match(findRow(result, '自由动作识别'), /下砸 1 次.*计划提示 3 次.*实做次数待确认/);
  assert.match(findRow(result, '跟拍识别链'), /举手 4 → 下砸 4 → 窗内命中 4 \/ 4/);
  assert.match(findRow(result, '静止画面'), /中央运动 0 帧/);
  assert.equal(JSON.stringify(report), before);
  report.selfFreeCount = 2;
  assert.match(findRow(buildSummary(report), '自由动作识别'), /本人确认做了 2 次/);
});

test('partial flow preserves observations without charging unplayed targets as misses', () => {
  const report = session([35]);
  report.outcome = 'stopped';
  report.samples = report.samples.filter(s => s.t < 3200);
  report.durationMs = 3190;
  const result = buildSummary(report);
  assert.match(findRow(result, '跟拍识别链'), /命中 1 次$/);
  assert.doesNotMatch(result.finding, /偏晚|漏拍|漏击/);
  assert.equal(findRow(result, '相对拍点偏差'), undefined);
  for (const outcome of ['camera-error', 'audio-error', 'disconnected', 'hidden']) {
    const summary = buildSummary({ outcome, error: '测试中断' });
    assert.match(summary.finding, /测试中断/);
    assert.equal(findRow(summary, '实测采样'), '帧数不足');
    assert.ok(summary.next);
  }
});

test('an empty phase or very short sample span does not imply failed real-life attempts', () => {
  const report = session([]);
  report.samples = report.samples.filter(s => s.phase !== 'beat');
  const summary = buildSummary(report);
  assert.match(summary.finding, /阶段记录不足/);
  assert.equal(findRow(summary, '跟拍识别链'), undefined);
});

test('static-stage triggers and discarded frames have stage-specific diagnostic guidance', () => {
  const baseline = session();
  baseline.samples[5].action = 'lift';
  assert.match(buildSummary(baseline).finding, /静止.*可能有误触/);
  const noisy = session();
  for (const sample of noisy.samples.filter(s => s.phase === 'free').slice(0, 8)) {
    Object.assign(sample, { reason: 'exposure', y: 0.4 });
  }
  const summary = buildSummary(noisy);
  assert.match(summary.finding, /自由动作阶段.*8 帧标为整幅亮度突变/);
  assert.match(findRow(summary, '自由动作画面'), /干扰或间断 8 帧/);
});

test('reports why detected lifts were cancelled before rhythm judgment', () => {
  const report = session([]);
  for (const sample of report.samples) if (sample.action === 'strike') {
    Object.assign(sample, { action: 'cancelLift', reason: 'slow_descent' });
  }
  Object.assign(report.samples.at(-4), { action: 'cancelLift', reason: 'hold_timeout' });
  const summary = buildSummary(report);
  assert.match(findRow(summary, '举手后取消'), /下行位移或速度不足 1 次.*举手超时 1 次/);
  assert.match(summary.finding, /没有下砸进入节拍判定/);
});

test('includes a stale-frame cancellation without double-counting the sampled action or a baseline gap', () => {
  const report = session([]);
  Object.assign(report.samples[40], { action: 'cancelLift', reason: 'frame_gap' });
  report.interruptions = [{ t: 1605, phase: 'free', reason: 'frame_gap' },
    { t: 3100, phase: 'beat', reason: 'frame_gap' }, { t: 320, phase: 'still', reason: 'frame_gap' }];
  assert.equal(findRow(buildSummary(report), '举手后取消'), '采样中断 2 次');
});

test('raw off-window offsets remain visible without granting hits or diagnosing hardware latency', () => {
  const report = session([175, 180, 185, 180]);
  const summary = buildSummary(report);
  assert.match(findRow(summary, '跟拍识别链'), /命中 0 \/ 4/);
  assert.match(findRow(summary, '逐次下砸偏差'), /第1拍 \+175 ms（已过判定窗）.*第4拍 \+180 ms/);
  assert.match(summary.finding, /偏晚.*超过 ±155 ms.*人的反应/);
  assert.match(summary.next, /\+180 ms/);
  report.strikes[0].deltaMs = 735;
  assert.match(findRow(buildSummary(report), '逐次下砸偏差'), /\+735 ms/);
});

test('an expired final judgment window cannot turn a detected lift into a claim of no physical lift', () => {
  const report = session([20, -185, 30, 318]);
  report.strikes[2].kind = 'unarmed';
  report.strikes[3].kind = 'unarmed';
  const result = buildSummary(report);
  const detail = findRow(result, '逐次下砸偏差');
  assert.match(findRow(result, '跟拍识别链'), /举手 4 → 下砸 4 → 窗内命中 1/);
  assert.match(detail, /第2拍 -185 ms（早于判定窗）/);
  assert.match(detail, /第3拍 \+30 ms（判定时未蓄力）/);
  assert.match(detail, /第4拍 \+318 ms（已过末拍判定窗）/);
});

test('one target supplies at most one offset and ambiguous repeated strokes do not establish drift', () => {
  const report = session([180, 180]);
  report.strikes.push({ t: targetsMs[0] + 195, targetIndex: 0, kind: 'empty', deltaMs: 195 });
  const result = buildSummary(report);
  assert.match(findRow(result, '相对拍点偏差'), /可配对 1 拍/);
  assert.match(result.finding, /暂难判断偏移/);
  const drift = buildSummary(session([-95, -40, 10, 70]));
  assert.match(drift.finding, /逐拍变晚.*短测还不能区分/);
  const uneven = buildSummary(session([-120, 100, -115, 92]));
  assert.match(uneven.finding, /跨度.*单一补偿值/);
});
