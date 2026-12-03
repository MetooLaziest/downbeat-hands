import { renderCity } from './city.js';

const video = document.getElementById('camera');
if (video) {
  const fitGuide = () => {
    if (video.videoWidth && video.videoHeight) {
      video.parentElement.style.setProperty('--camera-ratio', video.videoWidth + '/' + video.videoHeight);
    }
  };
  video.addEventListener('loadedmetadata', fitGuide);
  video.addEventListener('resize', fitGuide);
}

const preview = document.getElementById('visualStage');
if (preview) {
  const city = preview.querySelector('.city');
  const cue = document.getElementById('previewCue');
  const gatePicker = document.getElementById('previewGate');
  const options = [...document.querySelectorAll('[data-preview]')];
  const names = {west:'西门', south:'南门', east:'东门'};
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let effect = 'approach';
  let began = performance.now();
  let frame;
  function draw(now) {
    if (document.hidden) return;
    const elapsed = (now - began) % 2800;
    const gate = gatePicker.value;
    const arrived = effect !== 'approach' && (motion.matches || elapsed < 600);
    const phase = arrived ? effect : 'approach';
    const progress = motion.matches ? .54 : effect === 'approach' ? Math.min(elapsed / 2650,1) :
      Math.min(1,Math.max(0,(elapsed-600)/1900));
    const integrity = {west:100,south:100,east:100};
    if(phase==='breach')integrity[gate]=55;
    renderCity(city,{gate,phase,progress,beat:0,monster:['south','west','east'].indexOf(gate),integrity});
    preview.dataset.phase = phase === 'impact' ? 'strike' : 'playing';
    if (!motion.matches) frame = requestAnimationFrame(draw);
  }
  function reset() {
    cancelAnimationFrame(frame);
    began = performance.now();
    for(const option of options)option.setAttribute('aria-pressed',String(option.dataset.preview===effect));
    cue.textContent=names[gatePicker.value]+' · '+({approach:'怪兽来袭',impact:'踩点击退',breach:'城门受损'}[effect]);
    // Force a new transition when replaying the same defense outcome.
    renderCity(city,{gate:gatePicker.value,phase:'idle',progress:0,beat:0,monster:0,integrity:{}});
    draw(began);
  }
  gatePicker.addEventListener('change',reset);
  for(const option of options)option.addEventListener('click',()=>{effect=option.dataset.preview;reset();});
  motion.addEventListener('change',reset);
  document.addEventListener('visibilitychange',reset);
  reset();
}
