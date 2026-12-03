// Original procedural artwork. Coordinates use a 900-unit drawing surface.
const ink = '#202823';
const cream = '#e9e3c3';
const orange = '#f05d42';
const gateNames = {west:'西门', south:'南门', east:'东门'};
const gates = {west:180, south:450, east:720};
const scenes = new WeakMap();
const reduceMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

function polygon(ctx, points, fill, stroke, width = 1) {
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 2) {
    if (i === 0) ctx.moveTo(points[i], points[i + 1]);
    else ctx.lineTo(points[i], points[i + 1]);
  }
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
}

function line(ctx, x, y, x2, y2, color, width = 1) {
  ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x2,y2);
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
}

function box(ctx,x,y,w,h,color) {
  ctx.fillStyle = color; ctx.fillRect(x,y,w,h);
}

function oval(ctx,x,y,rx,ry,color) {
  ctx.beginPath(); ctx.ellipse(x,y,rx,ry,0,0,2*Math.PI); ctx.fillStyle=color; ctx.fill();
}

function randomGenerator(seed) {
  return () => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function skyline(ctx,h) {
  const rand = randomGenerator(1973);
  const horizon = h * .74;
  const sky = ctx.createLinearGradient(0,0,0,horizon);
  sky.addColorStop(0,'#202623'); sky.addColorStop(.65,'#454d40'); sky.addColorStop(1,'#7a7c5f');
  box(ctx,0,0,900,h,sky);

  // Screen-printed setting sun. Scratch marks are clipped to its disk.
  const sunX=595, sunY=horizon-136;
  ctx.save(); ctx.beginPath(); ctx.arc(sunX,sunY,113,0,2*Math.PI); ctx.clip();
  box(ctx,sunX-114,sunY-114,228,228,'#f4a16d');
  for(let i=0;i<210;i++){
    const y=sunY-112+rand()*224, x=sunX-114+rand()*228;
    box(ctx,x,y,1+rand()*13,.5+rand()*.65,'#cc7856');
  }
  for(let i=0;i<8;i++)box(ctx,sunX-117,sunY+42+i*7.3,234,1+i*.65,'#5f5e49');
  ctx.restore();
  for(let i=0;i<70;i++){
    const x=rand()*900,y=rand()*horizon;
    box(ctx,x,y,.9+rand()*.9,.9+rand()*.8,'#a19d7c');
  }
  // Fine cloud banks trail across the industrial skyline.
  for(let i=0;i<36;i++){
    const x=rand()*900,y=horizon*(.16+rand()*.55);
    line(ctx,x,y,x+10+rand()*72,y,'rgba(209,207,168,.14)');
  }
  for(let layer=0;layer<3;layer++){
    let x=-20;
    const ground=horizon-layer*1.5;
    const side=['#888b72','#606859','#364238'][layer];
    const face=['#a5a48a','#7b816b','#515c4d'][layer];
    while(x<920){
      const w=13+rand()*(30+layer*10), tall=16+rand()*(112-layer*15);
      const y=ground-tall;
      box(ctx,x,y,w,tall,face);
      polygon(ctx,[x+w,y,x+w+7,y-4,x+w+7,ground,x+w,ground],side);
      polygon(ctx,[x,y,x+7,y-4,x+w+7,y-4,x+w,y],layer===2?'#78806c':face);
      if(rand()>.51)box(ctx,x+w*.27,y-6,w*.34,6,face);
      if(rand()>.65)line(ctx,x+w*.58,y,x+w*.58,y-5-rand()*19,side,1.1);
      if(layer>0){
        for(let wy=y+6;wy<ground-3;wy+=8)for(let wx=x+3;wx<x+w-3;wx+=6)
          if(rand()>.43)box(ctx,wx,wy,2.5,2.4,rand()>.82?'#cebea0':side);
      }
      x+=w+rand()*13;
    }
  }
  for(const tower of [[120,118],[333,142],[746,132]]){
    const [x,height]=tower;
    const tip=horizon-height;
    line(ctx,x-10,horizon,x,tip,'#343d34',2);
    line(ctx,x+10,horizon,x,tip,'#343d34',2);
    line(ctx,x,tip-16,x,tip+60,'#394237',2);
    for(let i=1;i<6;i++){
      const a=i*13; line(ctx,x-a*.072,tip+a,x+(a+13)*.072,tip+a+13,'#424c40',1.6);
      line(ctx,x+a*.072,tip+a,x-(a+13)*.072,tip+a+13,'#424c40',1.6);
    }
    box(ctx,x-1.5,tip-17,3,3,'#fa785b');
  }
  const wallTop=h*.74,wallBottom=h*.86;
  box(ctx,0,wallBottom,900,h-wallBottom,'#353e32');
  for(let x=-1400;x<2300;x+=95)line(ctx,450+(x-450)*.08,wallBottom,x,h,'#58604e',1.3);
  for(let i=1;i<6;i++)line(ctx,0,wallBottom+(h-wallBottom)*(i*i/36),900,wallBottom+(h-wallBottom)*(i*i/36),'#4c5446',1);
  box(ctx,0,wallTop,900,wallBottom-wallTop,'#a4a48a');
  box(ctx,0,wallTop+4,900,5,'#b9b69a'); box(ctx,0,wallTop+9,900,3,'#52594a');
  box(ctx,0,wallBottom-6,900,6,'#626952');
  for(let j=0; wallTop+17+j*10<wallBottom-3;j++){
    const y=wallTop+17+j*10; line(ctx,0,y,900,y,'#818670');
    for(let x=(j%2)*15;x<900;x+=30)line(ctx,x,y,x,y+9,'#828770');
  }
  for(let x=0;x<900;x+=19){box(ctx,x,wallTop-7,13,7,'#a6a78c');box(ctx,x+10,wallTop-7,3,7,'#717862');}
  for(let i=0;i<3900;i++){
    const x=rand()*900,y=rand()*h;
    box(ctx,x,y,.5+rand()*.6,.7,rand()>.5?'rgba(230,224,190,.17)':'rgba(19,24,21,.2)');
  }
}

function gate(ctx,x,base,name,health,active,phase) {
  ctx.save();ctx.translate(x,base);
  // Sloped stone buttresses and the dark vaulted opening.
  polygon(ctx,[-68,2,-57,-58,-42,-68,42,-68,57,-58,68,2], '#b4b29a',ink,2);
  polygon(ctx,[41,-67,58,-58,69,2,51,2], '#7a826c',ink,1);
  for(let y=-46;y<-2;y+=10)line(ctx,-56,y,52,y,'#8e947b');
  ctx.fillStyle=ink;ctx.beginPath();ctx.moveTo(-24,1);ctx.lineTo(-24,-24);ctx.arc(0,-24,24,Math.PI,2*Math.PI);ctx.lineTo(24,1);ctx.fill();
  for(let i=-17;i<20;i+=6)line(ctx,i,-31,i,0,'#4d5849',2);
  box(ctx,-34,-71,68,13,'#8c927a');box(ctx,-39,-72,78,4,ink);
  box(ctx,-30,-88,60,17,'#b4b59b');
  for(let i=-24;i<26;i+=15)box(ctx,i,-85,9,8,'#333f35');
  polygon(ctx,[-48,-85,-33,-91,-21,-99,22,-99,34,-91,48,-85,33,-84,-34,-84], '#636d5b',ink,2);
  line(ctx,-39,-88,-20,-97,'#d5ccaa',1.2);
  line(ctx,-2,-99,-2,-122,ink,2);polygon(ctx,[-1,-122,19,-120,9,-116,-1,-115],active?orange:'#b6b39a');
  box(ctx,-18,-68,36,16,ink);ctx.fillStyle=cream;ctx.textAlign='center';ctx.font='bold 12px sans-serif';ctx.fillText(name,0,-56);
  for(const offset of [-44,44]){
    box(ctx,offset-4,-55,8,20,active?orange:'#727b65');
    polygon(ctx,[offset-4,-36,offset+4,-36,offset,-31],active?orange:'#727b65');
  }
  if(health<100){
    const count=Math.min(4,Math.ceil((100-health)/25));
    for(let i=0;i<count;i++){
      const s=i%2?1:-1,xx=s*(33+Math.floor(i/2)*10);
      line(ctx,xx,-39,xx+5,-29,ink,1.7);line(ctx,xx+5,-29,xx+1,-22,ink,1.7);line(ctx,xx+1,-22,xx+7,-15,ink,1.7);
    }
  }
  if(active && phase!=='done'){
    ctx.strokeStyle=orange;ctx.lineWidth=2;ctx.setLineDash([5,5]);
    ctx.beginPath();ctx.ellipse(0,4,78,9,0,0,2*Math.PI);ctx.stroke();ctx.setLineDash([]);
    polygon(ctx,[-5,17,5,17,0,11],orange);
  }
  ctx.restore();
}

function beast(ctx,x,y,size,variant,flip,t,phase) {
  ctx.save();ctx.translate(x,y);ctx.scale(flip*size,size);ctx.rotate(phase==='impact'?-.25:.04);
  ctx.lineJoin='round';ctx.lineCap='round';
  const flap=Math.sin(t)*6;
  const hide=['#bb5942','#8c8d70','#b59050'][variant];
  const light=['#ed8660','#dad0a0','#e6b96c'][variant];
  const belly=['#9f483a','#747762','#9d7942'][variant];
  const spike=variant===2?'#e5c487':cream;

  // A broad rear wing and articulated tail silhouette read at small sizes.
  polygon(ctx,[-20,-14,-50,-45-flap,-88,-59-flap,-70,-34,-82,-26,-55,-21,-58,-12,-32,-8],belly,ink,3);
  line(ctx,-76,-48-flap,-41,-19,light,1.5);
  polygon(ctx,[-24,1,-51,-4,-75,-16,-100,-17,-118,-9,-99,-24,-76,-25,-45,-14,-18,-13],hide,ink,2.7);
  for(let i=0;i<4;i++)polygon(ctx,[-38-i*12,-10-i*2,-43-i*12,-19-i*2,-49-i*12,-13-i*2],spike,ink,1.3);
  // Back leg, heavy chest and horned crocodilian skull.
  polygon(ctx,[-18,8,-32,19,-28,36,-40,39,-44,45,-25,44,-17,39,-18,28,-5,18],belly,ink,2.5);
  polygon(ctx,[-34,-8,-26,-20,-9,-29,11,-26,31,-18,45,-15,58,-6,48,8,28,11,14,20,-7,24,-26,14],hide,ink,3);
  for(let i=0;i<5;i++){
    const xx=-30+i*10, yy=[-13,-20,-24,-26,-23][i];
    polygon(ctx,[xx,yy,xx-8,yy-10-(i%2)*4,xx+9,yy-2],spike,ink,1.7);
  }
  polygon(ctx,[-28,-7,-5,-16,21,-12,32,-3,9,-7,-1,1,-13,5],light);
  polygon(ctx,[-20,11,-5,13,5,0,25,-4,31,4,13,14,3,20,-11,21],belly);
  const lift=variant===1?15:0;
  polygon(ctx,[-3,-16,-13,-43-lift-flap,-40,-71-lift-flap,-28,-43,-35,-34,-14,-24,-14,-13],hide,ink,2.8);
  line(ctx,-32,-59-lift-flap,-13,-30,light,2);
  // Distinct antennae, crest and horns differentiate the three invaders.
  if(variant===1){
    polygon(ctx,[27,-19,22,-43,36,-30,43,-41,43,-18],spike,ink,2.2);
  }else if(variant===2){
    polygon(ctx,[39,-18,54,-45,51,-24,62,-34,55,-15],spike,ink,2.2);
  }else{
    polygon(ctx,[28,-19,20,-38,34,-30,40,-19],spike,ink,2.2);
    polygon(ctx,[37,-19,40,-33,49,-19],spike,ink,2.2);
  }
  polygon(ctx,[22,-17,32,-26,47,-23,56,-16,70,-14,65,-5,49,-5,40,2,25,-2],hide,ink,2.6);
  polygon(ctx,[32,-19,43,-22,54,-16,41,-14],light);
  polygon(ctx,[45,-15,54,-13,46,-9,41,-10],cream,ink,1.3);box(ctx,46,-14,2.8,4,ink);
  polygon(ctx,[43,0,53,-4,68,-4,64,3,52,7,41,7,32,4],belly,ink,2);
  polygon(ctx,[53,-5,58,-5,55,-.5],cream);polygon(ctx,[61,-6,65,-6,62,-2],cream);
  polygon(ctx,[13,12,23,18,17,31,22,35,35,37,39,43,18,41,8,35,9,25,1,21],hide,ink,2.5);
  polygon(ctx,[31,4,40,12,50,12,56,9,52,17,48,19,36,18,27,13],light,ink,1.8);
  for(let i=0;i<8;i++)line(ctx,-21+i*5,3+(i%2)*3,-17+i*5,1+(i%2)*3,'#6b5441',1.1);
  ctx.restore();
}

function impact(ctx,x,y,age,breach){
  const strength=Math.max(0,1-age);
  if(!strength)return;
  const rand=randomGenerator(breach?43:115);
  ctx.save();ctx.translate(x,y);ctx.globalAlpha=strength;
  const stroke=breach?orange:'#fff2b5';
  for(let i=0;i<17;i++){
    const a=rand()*Math.PI*2,r=20+age*80+rand()*13;
    line(ctx,Math.cos(a)*r,Math.sin(a)*r*.7,Math.cos(a)*(r+rand()*30),Math.sin(a)*(r+18)*.7,stroke,1+rand()*2);
  }
  ctx.strokeStyle=stroke;ctx.lineWidth=2;
  ctx.beginPath();ctx.ellipse(0,0,25+age*70,11+age*32,0,0,2*Math.PI);ctx.stroke();
  ctx.restore();
}

function draw(scene,now){
  const {ctx,canvas,root,state} = scene;
  const {width,height} = root.getBoundingClientRect();
  if(!width||!height)return;
  const dpr=Math.min(globalThis.devicePixelRatio||1,2);
  const w=Math.round(width*dpr),hh=Math.round(height*dpr);
  const h=900*hh/w;
  if(canvas.width!==w || canvas.height!==hh || !scene.background){
    canvas.width=w;canvas.height=hh;
    const bg=document.createElement('canvas');bg.width=w;bg.height=hh;
    const bctx=bg.getContext('2d');bctx.scale(w/900,w/900);skyline(bctx,h);
    scene.background=bg;
  }
  ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(scene.background,0,0);
  ctx.setTransform(w/900,0,0,w/900,0,0);ctx.lineJoin='round';
  const key=Object.hasOwn(gates,state.gate)?state.gate:'south';
  const hp=state.integrity||{};
  const p=Math.max(0,Math.min(1,state.progress||0)),phase=state.phase;
  const targetX=gates[key],base=h*.86;
  for(const [name,gx] of Object.entries(gates))
    gate(ctx,gx,base,gateNames[name],hp[name]??100,name===key,phase);
  if(phase!=='done'){
    const hit=phase==='impact',miss=phase==='breach';
    const age=Math.min(1,(now-scene.phaseAt)/460);
    const advance=hit?Math.max(0,.98-age*.57):miss?.98:phase==='idle'?.34:p;
    const direction=key==='east'?-1:1;
    const from=targetX+direction*(key==='south'?220:250);
    const u=1-advance;
    const x=from*u+targetX*advance+direction*Math.sin(advance*Math.PI)*12;
    const y=(h*.32)*u+(base-46)*advance-Math.sin(advance*Math.PI)*(h*.24);
    const variant=Math.abs(Math.trunc(state.monster||0))%3;
    const scale=1.18+advance*.12+(hit?age*.1:0);
    const wing=reduceMotion?.matches?0:advance*Math.PI*6+(state.beat||0)*.45;
    oval(ctx,x,base+8,31+31*advance,3.5+3*advance,'rgba(25,32,25,.28)');
    beast(ctx,x,y,scale,variant,-direction,wing,phase);
    if(hit||miss)impact(ctx,targetX,base-45,age,miss);
  }
  if(scene.vitals){
    for(const cell of scene.vitals.children){
      const name=cell.dataset.gate;
      const health=Math.max(0,Math.min(100,hp[name]??100));
      if(cell.dataset.health!==String(health)){
        cell.dataset.health=String(health);cell.querySelector('small').textContent=health+'%';cell.querySelector('em').style.width=health+'%';
      }
      cell.classList.toggle('under-attack',name===key && !['idle','done'].includes(phase));
    }
  }
}

export function renderCity(root,state){
  if(!root)return;
  let scene=scenes.get(root);
  if(!scene){
    const canvas=document.createElement('canvas');root.replaceChildren(canvas);
    scene={root,canvas,ctx:canvas.getContext('2d'),background:null,state:{},phaseAt:performance.now(),vitals:document.getElementById('gateVitals')};
    scenes.set(root,scene);
    if(globalThis.ResizeObserver)new ResizeObserver(()=>draw(scene,performance.now())).observe(root);
  }
  const now=performance.now();
  if(scene.state.phase!==state.phase || scene.state.monster!==state.monster)scene.phaseAt=now;
  scene.state=state;draw(scene,now);
}
