import { HIT_WINDOW, PERFECT_WINDOW } from './engine.js';

const phases = { still: '静止', free: '自由动作', beat: '跟拍' };
const qualityReasons = {
  exposure: ['整幅亮度突变', '让光源保持稳定，等相机曝光稳定后再测。'],
  outside_motion: ['中央区域外大幅变化', '固定相机，避开背景里移动的人或物，再试一轮。'],
  inside_motion: ['中央区域大幅变化', '稍微后退，让手臂和背景在中央框内留出间距，再试一轮。'],
  dispersed: ['活动像素过于分散', '先用一只手在中央框内测试，让身体和背景尽量保持稳定。'],
  frame_gap: ['采样中断', '关闭占用相机的其他应用，保持测试页面在前台，再试一轮。'],
};

const outcomes = {
  completed: '已完成', stopped: '手动停止', hidden: '页面切到后台',
  'camera-error': '摄像头启动失败', 'audio-error': '声音启动失败', disconnected: '相机画面中断',
};

const finite = Number.isFinite;
const isHit = event => event.kind === 'perfect' || event.kind === 'good';
const signed = n => (Math.round(n) > 0 ? '+' : '') + Math.round(n) + ' ms';
const cancelNames = { slow_descent: '下行位移或速度不足', hold_timeout: '举手超时', ...Object.fromEntries(
  Object.entries(qualityReasons).map(([key, [name]]) => [key, name])) };

function phaseStats(samples) {
  const rejects = {};
  const cancellations = {};
  let moving = 0, lifts = 0, strikes = 0, dropped = 0;
  for (const sample of samples) {
    if (Object.hasOwn(qualityReasons, sample.reason)) {
      rejects[sample.reason] = (rejects[sample.reason] || 0) + 1;
      dropped++;
    } else if ((finite(sample.trackedY) || finite(sample.y)) && sample.reason !== 'first_frame' && sample.reason !== 'sparse') {
      moving++;
    }
    if (sample.action === 'lift') lifts++;
    if (sample.action === 'strike') strikes++;
    if (sample.action === 'cancelLift') {
      const reason = sample.reason ?? 'other';
      cancellations[reason] = (cancellations[reason] || 0) + 1;
    }
  }
  return { samples: samples.length, moving, lifts, strikes, dropped, rejects, cancellations,
    span: samples.length ? samples.at(-1).t - samples[0].t : 0 };
}

// A comparison to a nearby cue is descriptive only. Keep the real engine verdict separate.
function timingEvents(strikes, targets) {
  if (!targets.length) return [];
  return strikes.map(strike => {
    const matched = isHit(strike) ? strike.matchedIndex ?? strike.index : undefined;
    const specified = matched ?? strike.targetIndex;
    const index = Number.isInteger(specified) && specified >= 0 && specified < targets.length ? specified :
      targets.reduce((best, t, i) => Math.abs(t - strike.t) < Math.abs(targets[best] - strike.t) ? i : best, 0);
    return { index, delta: finite(strike.deltaMs) ? strike.deltaMs : strike.t - targets[index],
      hit: isHit(strike), kind: strike.kind };
  });
}

function timingPairs(events, targets) {
  const choices = targets.map(() => []);
  for (const event of events) {
    const { index, delta } = event;
    const spacing = Math.min(targets[index + 1] - targets[index] || Infinity,
      targets[index] - targets[index - 1] || Infinity);
    if (event.hit || Math.abs(delta) < Math.min(450, spacing / 2)) choices[index].push(event);
  }
  return choices.flatMap(group => {
    const hit = group.find(candidate => candidate.hit);
    if (hit) return [hit.delta];
    return group.length === 1 ? [group[0].delta] : [];
  });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function actionCounts(stats, hits) {
  const text = '举手 ' + stats.lifts + ' / 下砸 ' + stats.strikes;
  return hits === undefined ? text : text + ' / 命中 ' + (hits ?? '未记录');
}

function difference(n) {
  return n === 0 ? '相同' : (n > 0 ? '多 ' : '少 ') + Math.abs(n) + ' 次';
}

function comparisonRows(report, samples, stages, row) {
  const labels = { free: '自由动作 · 新旧对照', beat: '跟拍 · 新旧对照', still: '静止触发 · 新旧对照' };
  const old = {};
  let paired = true;
  function judgedHits(events, verdict) {
    if (Number.isInteger(verdict?.hits) && verdict.hits >= 0) return verdict.hits;
    return Array.isArray(events) ? events.filter(e => finite(e?.t) && isHit(e)).length : null;
  }
  const newHits = judgedHits(report.strikes, report.judgment);
  const oldHits = judgedHits(report.baselineStrikes, report.baselineJudgment);
  for (const [phase, label] of Object.entries(labels)) {
    const stage = stages[phase];
    const recorded = samples.filter(s => s.phase === phase && s.baseline && Object.hasOwn(s.baseline, 'action'));
    old[phase] = phaseStats(recorded.map(s => ({ ...s.baseline, t: s.t })));
    if (stage.samples < 3 || stage.span < 300 || recorded.length !== stage.samples) paired = false;
    if (!stage.samples) {
      row(label, '未采到本阶段画面');
      continue;
    }
    const current = actionCounts(stage, phase === 'beat' ? newHits : undefined);
    const previous = actionCounts(old[phase], phase === 'beat' ? oldHits : undefined);
    const coverage = recorded.length < stage.samples ? '（仅 ' + recorded.length + '/' + stage.samples + ' 帧）' : '';
    row(label, '新版 ' + current + ' · 旧版 ' + (recorded.length ? previous + coverage : '未记录'));
  }
  if (report.outcome !== 'completed') return '';
  if (!paired || !report.targetsMs?.length || oldHits === null || newHits === null) return '本轮同帧对照数据不完整。';
  const free = difference(stages.free.strikes - old.free.strikes);
  const hits = difference(newHits - oldHits);
  const still = stages.still;
  const quiet = [still.lifts, still.strikes, old.still.lifts, old.still.strikes].every(n => n === 0) ?
    '静止阶段两版均无动作触发。' :
    '静止阶段新版触发 ' + still.lifts + ' 次举手、' + still.strikes + ' 次下砸，旧版 ' +
      old.still.lifts + ' 次举手、' + old.still.strikes + ' 次下砸。';
  return '本轮同帧对照中，新版与旧版相比，自由下砸计数' + free + '，跟拍命中' + hits + '。' + quiet;
}

export function buildSummary(report = {}) {
  const rows = [];
  const row = (label, value) => rows.push({ label, value });
  let comparison = '';
  const finish = (finding, next) => ({ rows, finding: finding + (comparison ? ' ' + comparison : ''), next });
  const samples = (report.samples || []).filter(s => finite(s?.t)).slice().sort((a, b) => a.t - b.t);
  const targets = (report.targetsMs || []).filter(finite);
  const strikes = (report.strikes || []).filter(e => finite(e?.t));
  const hits = strikes.filter(isHit).length;
  const timing = timingEvents(strikes, targets);
  const complete = report.outcome === 'completed';
  const status = outcomes[report.outcome] || '记录未完成';
  const duration = finite(report.durationMs) ? ' · ' + (report.durationMs / 1000).toFixed(1) + ' 秒' : '';
  const { width, height } = report.camera || {};
  const device = [report.environment?.browser, width > 0 && height > 0 ? width + ' × ' + height : null].filter(Boolean);
  const times = [...new Set(samples.map(sample => sample.t))];
  const fps = times.length >= 2 ? 1000 * (times.length - 1) / (times.at(-1) - times[0]) : null;

  const stages = {};
  for (const phase of Object.keys(phases)) {
    stages[phase] = phaseStats(samples.filter(sample => sample.phase === phase));
  }
  const { still, free, beat } = stages;
  const compare = report.version >= 2;
  if (!compare || !samples.length) row('采集状态', status + duration);
  if (compare) comparison = comparisonRows(report, samples, stages, row);
  if (compare && samples.length) row('采集状态', status + duration);
  if (!compare && (beat.samples || strikes.length)) {
    const planned = complete && targets.length ? ' / ' + targets.length + ' 个目标' : ' 次';
    row('跟拍识别链', '举手 ' + beat.lifts + ' → 下砸 ' + strikes.length + ' → 窗内命中 ' + hits + planned);
  }
  if (free.samples) {
    const plan = finite(report.attempts?.free) ? ' · 计划提示 ' + report.attempts.free + ' 次' : '';
    const observed = Number.isInteger(report.selfFreeCount) && report.selfFreeCount >= 0 ?
      '本人确认做了 ' + report.selfFreeCount + ' 次' : '实做次数待确认';
    if (compare) row('自由动作实做次数', observed + plan);
    else row('自由动作识别', '举手 ' + free.lifts + ' 次 · 下砸 ' + free.strikes + ' 次' + plan + ' · ' + observed);
  }
  const gaps = samples.filter(s => s.action === 'cancelLift' && s.reason === 'frame_gap');
  for (const gap of report.interruptions || []) {
    if (!finite(gap.t) || gap.reason !== 'frame_gap' || !['free', 'beat'].includes(gap.phase)) continue;
    // The stale-frame callback can fire without a decoded sample. Merge any duplicate trace of that same cancellation.
    if (gaps.some(s => s.phase === gap.phase && Math.abs(s.t - gap.t) <= 50)) continue;
    gaps.push(gap);
    const counts = stages[gap.phase].cancellations;
    counts.frame_gap = (counts.frame_gap || 0) + 1;
  }
  if (free.samples || beat.samples || gaps.length) {
    const counts = {};
    for (const s of [free, beat]) {
      for (const [reason, count] of Object.entries(s.cancellations)) {
        const name = cancelNames[reason] || '其他原因';
        counts[name] = (counts[name] || 0) + count;
      }
    }
    const list = Object.entries(counts).map(([name, count]) => name + ' ' + count + ' 次');
    row('举手后取消', list.length ? list.join(' · ') : '未记录到取消');
  }
  if (timing.length) {
    const names = { perfect: '精准', good: '命中', empty: '未合拍', miss: '漏拍', unarmed: '判定时未蓄力' };
    const entries = timing.map(t => {
      let label = names[t.kind] || '未判定';
      if (!t.hit && t.delta > HIT_WINDOW * 1000) label = t.index === targets.length - 1 ? '已过末拍判定窗' : '已过判定窗';
      if (!t.hit && t.delta < -HIT_WINDOW * 1000) label = '早于判定窗';
      return '第' + (t.index + 1) + '拍 ' + signed(t.delta) + '（' + label + '）';
    });
    row('逐次下砸偏差', entries.join(' · '));
  }
  if (!compare && still.samples) row('静止阶段触发', '举手 ' + still.lifts + ' 次 · 下砸 ' + still.strikes + ' 次');
  row('实测采样', fps === null ? '帧数不足' : fps.toFixed(1) + ' 帧/秒 · ' + times.length + ' 帧');
  if (device.length) row('设备', device.join(' · '));
  for (const [phase, label] of Object.entries(phases)) {
    const s = stages[phase];
    row(label + '画面', s.samples ? s.samples + ' 帧 · 中央运动 ' + s.moving + ' 帧 · 干扰或间断 ' + s.dropped + ' 帧' : '未采到画面');
  }

  if (!complete) {
    const next = {
      'camera-error': '检查浏览器摄像头权限和相机占用情况，再启动测试。',
      'audio-error': '确认浏览器允许播放声音，再点击开始。',
      hidden: '保持测试页面在前台，从静止阶段重新测一轮。',
      disconnected: '确认预览画面持续更新，再重新测一轮。',
    }[report.outcome] || '准备好后重新开始，完成静止、自由动作和跟拍三个阶段。';
    return finish(status + (report.error ? '。' + report.error : '。已保留本次采到的数据。'), next);
  }
  if (Object.values(stages).some(s => s.samples < 3 || s.span < 300) || !targets.length) {
    return finish('本轮阶段记录不足，无法判断动作识别和节拍偏差。', '确认相机预览在更新，听到提示后完成三个阶段，再查看结果。');
  }
  if (!Array.isArray(report.strikes) || (compare && beat.strikes !== strikes.length)) {
    return finish('跟拍逐击判定记录不完整，无法核对这轮下砸的早晚。', '完成另一轮测试，把新采到的逐击判定和识别数放在一起核对。');
  }

  const deltas = timingPairs(timing, targets);
  const bias = deltas.length ? median(deltas) : null;
  row('相对拍点偏差', deltas.length ? '中位 ' + signed(bias) + ' · 可配对 ' + deltas.length +
    ' 拍 · 范围 ' + signed(Math.min(...deltas)) + ' 至 ' + signed(Math.max(...deltas)) : '没有可明确配对的下砸');
  if (deltas.length) row('偏差口径', '正值偏晚，负值偏早。窗外下砸只与附近唯一拍点比较。');
  if (!strikes.length) {
    // A recorded cancellation links a specific raise to a specific failure point.
    // Filtered frames in a different phase do not establish why the strike was absent.
    for (const phase of ['beat', 'free']) {
      const stage = stages[phase];
      const cause = Object.entries(stage.cancellations).sort((a, b) => b[1] - a[1])[0];
      if (!cause || stage.strikes) continue;
      const [reason, count] = cause;
      const next = reason === 'dispersed' ? '下一轮举手后观察运动点，查看向下越线时是否仍出现“活动像素过于分散”的取消记录。' :
        qualityReasons[reason]?.[1] || '从上方标线连贯地向下越过下砸线，查看举手之后能否连续出现下砸反馈。';
      return finish(phases[phase] + '阶段记录到 ' + stage.lifts + ' 次举手，' + count +
        ' 次举手因' + (cancelNames[reason] || '其他原因') + '取消。跟拍阶段没有下砸进入节拍判定。', next);
    }
    if (free.lifts || beat.lifts) return finish('跟拍阶段没有下砸进入节拍判定。自由动作检出 ' +
      free.strikes + ' 次下砸，跟拍检出 ' + beat.lifts + ' 次举手。',
      '从举手线下方向上越线，再连贯地向下越过下砸线，观察预览中的运动点。');
    if (!free.strikes) return finish('自由动作和跟拍阶段都没有检出举手或完整下砸，尚无可用于判断早晚的动作。',
      '在中央框内从胸前逐步举过上方标线，确认出现举手提示后再向下挥。');
  }
  if (still.strikes || still.lifts) {
    return finish('静止阶段出现了动作触发。若当时手和身体保持静止，这些记录提示可能有误触。',
      '固定相机并移开背景中的活动物体，再测静止阶段，比较触发次数。');
  }
  for (const phase of ['free', 'beat']) {
    const s = stages[phase];
    if (s.dropped < 4 || s.dropped / s.samples < 0.15) continue;
    const [reason, count] = Object.entries(s.rejects).sort((a, b) => b[1] - a[1])[0];
    const [name, next] = qualityReasons[reason];
    return finish(phases[phase] + '阶段有 ' + s.dropped + ' 帧因干扰或间断被过滤，其中 ' + count + ' 帧标为' + name + '。', next);
  }
  if (fps < 12) return finish('本轮每秒只采到约 ' + Math.round(fps) + ' 帧，快速下砸可能落在两帧之间。',
    '关掉其他相机应用，让光线更充足，再比较实测帧率和下砸次数。');
  if (deltas.length < 3) return finish('自由动作阶段检出 ' + free.strikes + ' 次下砸，跟拍只有 ' +
    deltas.length + ' 个可配对拍点，暂难判断偏移。', '保持相机位置，随每次提示各下砸一次，再比较跟拍偏差。');
  const range = Math.max(...deltas) - Math.min(...deltas);
  const increments = deltas.slice(1).map((n, i) => n - deltas[i]);
  if (deltas.length >= 4 && range >= 100 && (increments.every(d => d > 8) || increments.every(d => d < -8))) {
    return finish('本轮偏差逐拍' + (increments[0] > 0 ? '变晚' : '变早') + '，首尾相差 ' + Math.round(range) +
      ' ms。短测还不能区分动作节奏与时钟漂移。', '保持相同速度再测一轮，看看逐拍变化是否重现。');
  }
  if (range <= 100 && Math.abs(bias) >= 50 && deltas.every(d => Math.sign(d) === Math.sign(bias))) {
    const inWindow = Math.abs(bias) <= HIT_WINDOW * 1000;
    const next = Math.abs(bias) <= 200 ? '可在游戏中试用 ' + signed(Math.round(bias / 5) * 5) +
      ' 延迟补偿，用同一首曲子比较调整前后的命中情况。' : '先尝试调整下砸启动时机，保持同一设备复测一轮。';
    return finish('本轮可配对下砸一致偏' + (bias > 0 ? '晚' : '早') + '，中位偏差' +
      (inWindow ? '处于' : '超过') + ' ±' + Math.round(HIT_WINDOW * 1000) +
      ' ms 判定窗。观测值包含人的反应、下挥动作和设备链路时间。', next);
  }
  if (range > 2 * PERFECT_WINDOW * 1000) {
    return finish('本轮下砸偏差跨度为 ' + Math.round(range) + ' ms，单一补偿值难以概括。', '先保持同一举手高度和下砸幅度，再比较另一轮的偏差范围。');
  }
  return finish('本轮记录到 ' + hits + ' 个窗内命中，可配对下砸的中位偏差为 ' + signed(bias) + '。',
    '可以保持当前设置试玩一首入门曲，观察连续动作时的表现。');
}
