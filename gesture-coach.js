import { createRangeCalibration } from './gesture-calibration.js';
import { handLane } from './motion.js?v=3';

const cancelHints = {
  slow_descent: ['下砸未确认', '再举一次，然后连贯地向下挥。'],
  hold_timeout: ['蓄力已结束', '重新举手，准备下一次下砸。'],
  exposure: ['亮度变化，跟踪中断', '画面稳定后，重新举手。'],
  frame_gap: ['摄像头画面间断', '画面恢复后，重新举手。']
};

export function createGestureCoach(onRange) {
  const byId = id => document.getElementById(id);
  const hud = byId('gestureHUD');
  const label = byId('gestureLabel');
  const detail = byId('gestureDetail');
  const beat = byId('gestureBeat');
  const hint = byId('practiceHint');
  const instructions = byId('practiceInstructions');
  const begin = byId('beginBattle');
  let calibration, range, practicing, count, sawRise, armed, lastMotion, lastBeat, holdUntil;

  function write(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function show(state, title, help) {
    if (hud.dataset.state !== state) hud.dataset.state = state;
    write(label, title);
    write(detail, help);
  }

  function applyRange(value) {
    range = value;
    const lines = range || handLane;
    hud.style.setProperty('--lift-line', lines.lift * 100 + '%');
    hud.style.setProperty('--strike-line', lines.strike * 100 + '%');
    hud.dataset.calibrating = String(practicing && !range);
    onRange(value);
  }

  function clearFeedback() {
    armed = false;
    lastMotion = lastBeat = holdUntil = -Infinity;
    hud.dataset.motion = 'false';
  }

  function practice(savedRange) {
    practicing = true;
    calibration = createRangeCalibration();
    count = 0;
    sawRise = false;
    clearFeedback();
    applyRange(savedRange);
    write(beat, '练习中 · 不计分');
    write(instructions, range ? '换了坐姿或镜头位置，可以重新练习。' :
      '将一只手放在框内，按自己的习惯举起、落下三次。');
    write(begin, range ? '用我的动作开战' : '跳过校准，直接开战');
    write(hint, range ? '已沿用上次的个人范围' : '已记下 0 / 3 次');
    show('wait', '等待举手', range ? '试挥一次，看看举手和下砸是否都能亮起。' : '从手自然放低的位置开始，舒服地举起、落下。');
  }

  function battle() {
    practicing = false;
    clearFeedback();
    hud.dataset.calibrating = 'false';
    show('wait', '等待举手', range ? '按刚才练习的幅度举手。' : '在中央框里从低处举手。');
    write(beat, '等待鼓点');
  }

  function cancelled(reason, time) {
    armed = false;
    holdUntil = time + 1200;
    const [title, help] = cancelHints[reason] || ['跟踪中断', '把手移回中央框，重新举手。'];
    show('lost', title, help);
  }

  function sample(trace) {
    const { time, trackedY, action } = trace;
    if (Number.isFinite(trackedY)) {
      lastMotion = time;
      hud.style.setProperty('--hand-y', trackedY * 100 + '%');
      if (Number.isFinite(trace.trackedX)) hud.style.setProperty('--hand-x', (1 - trace.trackedX) * 100 + '%');
    }
    const moving = time - lastMotion < 220;
    if (hud.dataset.motion !== String(moving)) hud.dataset.motion = String(moving);

    if (practicing && !range) {
      const result = calibration.sample(trace);
      if (result.count !== count) {
        count = result.count;
        write(hint, '已记下 ' + count + ' / 3 次' + (result.range ? ' · 个人范围已就绪' : ''));
        if (result.range) {
          applyRange(result.range);
          write(begin, '用我的动作开战');
          write(instructions, '镜头里的两条线是你的举手和下砸位置。');
          show('strike', '记下第 3 次挥手', '再试挥一次看判定，或直接开战。');
        } else {
          show('strike', '记下第 ' + count + ' 次挥手', '按舒服的幅度再来一次。');
        }
        holdUntil = time + 650;
      } else if (result.raised) {
        show('armed', '看到上挥', '自然落下，完成这一次。');
      } else if (sawRise) {
        show('lost', '这次落手没看清', '已完成的次数会保留。在中央框内再挥一次。');
        holdUntil = time + 1200;
      } else if (time >= holdUntil) {
        show(moving ? 'tracking' : 'wait', moving ? '看到动作' : '等待挥手', '一只手在框内自然举起、落下。');
      }
      sawRise = result.raised;
      // This frame was measured before the new thresholds took effect.
      return false;
    }

    if (action === 'lift') {
      armed = true;
      show('armed', '已举手 · 蓄力中', practicing ? '向下挥手，试试你的下砸判定。' : '怪兽到门前时，随鼓点下砸。');
    } else if (action === 'strike') {
      armed = false;
      holdUntil = time + 950;
      show('strike', '已识别下砸', practicing ? '举手和下砸均已识别，可以开战。' : '再次举手，迎接下一只怪兽。');
    } else if (action === 'cancelLift') {
      cancelled(trace.reason, time);
    } else if (!armed && time >= holdUntil) {
      show(moving ? 'tracking' : 'wait', moving ? '看到动作' : '等待举手',
        moving ? '继续上挥，蓄力后会显示「已举手」。' : '让一只手在中央框内从低处举起。');
    }
    return true;
  }

  function strikeVerdict(text) {
    lastBeat = performance.now();
    write(beat, text);
  }

  function missedBeat() {
    if (performance.now() - lastBeat >= 850) write(beat, '这一拍漏防');
  }

  return { practice, battle, sample, cancelled, strikeVerdict, missedBeat };
}
