import { NUMBER_MS } from './timing.mjs';

const paths = {
  bolt:'<path fill="currentColor" stroke="none" d="M10 1h12L14 10h7L4 24l5-10H2z"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.2 9a2.85 2.85 0 1 1 4.5 2.3c-1.7 1-1.7 1.5-1.7 2.3M12 17h.01"/>',
  game:'<path d="M7 6h10q3 .1 4 5l1 5c.5 3-2.5 4-4 2l-2.5-3h-7L6 18c-1.5 2-4.5 1-4-2l1-5q1-5 4-5ZM8 9v4m-2-2h4m5 .8h.01M18 10h.01"/>',
  cup:'<path d="M7 3h10v6a5 5 0 0 1-10 0zM7 5H2q0 6 5 6m10-6h5q0 6-5 6m-5 3v6m-5 1h10"/>',
  mute:'<path d="M3 9h4l5-5v16l-5-5H3zM16 9l6 6m-6 0 6-6"/>',
  sound:'<path d="M3 9h4l5-5v16l-5-5H3zM16 8q3 4 0 8m3-11q5 7 0 14"/>',
  leaf:'<path d="M5 18Q-1 7 12 6Q19 5 21 2Q22 23 7 19M3 22L15 11"/>',
  down:'<path d="M6 9l6 6 6-6"/>',
  history:'<path d="M3 10a9 9 0 1 1 2 8M2 4v6h6m4-3v6l3 2"/>',
  reset:'<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/>',
  x:'<path d="M6 6l12 12M6 18 18 6"/>',
  user:'<circle cx="12" cy="7" r="4"/><path d="M4 21q0-8 8-8t8 8Z"/>',
  draw:'<rect x="7" y="5" width="14" height="17" rx="2"/><path d="M3 18V4q0-2 2-2h11m-2 8v7m-3.5-3.5h7"/>',
  pass:'<path d="M5 6l6 6-6 6m9-12 6 6-6 6"/>',
  go:'<path d="M3 12h17m-7-7 7 7-7 7"/>',
  branch:'<path d="M3 12h4q4 0 4-4t4-4h5M7 12q4 0 4 4t4 4h5m-3-19 3 3-3 3m0 10 3 3-3 3"/>',
  flame:'<path fill="currentColor" stroke="none" d="M10 1q8 4 7 11 2-1 2-5 8 12-6 16 5-5-1-9 1 3-2 4-2 2 0 5Q0 20 5 9q0 3 2 4Q6 10 9 7q3-3 1-6Z"/>',
  cards:'<rect x="9" y="5" width="12" height="17" rx="2" transform="rotate(9 15 13)"/><path d="M9 3 4 4q-2 .5-2 2l2 12q.3 2 3 2"/>',
  star:'<path fill="currentColor" stroke="none" d="M12 0Q14 10 24 12 14 14 12 24 10 14 0 12 10 10 12 0Z"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  flag:'<path d="M5 22V3q4-2 8 0t8 0v11q-4 2-8 0t-8 0"/>'
};
export const icon = key => '<svg class="icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths[key]+'</svg>';
export function insertIcons() {
  document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML=icon(el.dataset.icon));
}
const $ = id => document.getElementById(id);
let ctx, audioEnabled=false, quiet=false;
export function settings(sound,detox) {
  audioEnabled=sound; quiet=detox;
  document.body.classList.toggle('detox',detox);
  $('sound').setAttribute('aria-pressed',sound);
  $('sound').innerHTML=icon(sound?'sound':'mute');
  $('detox').setAttribute('aria-pressed',detox);
  if (detox) { cancelAnimationFrame(frame); $('particles').width=0; $('flash').replaceChildren(); }
}
// Short synthesized arcade effects. No soundtrack or audio files.
export function unlockAudio() {
  if (!audioEnabled) return;
  try { ctx ??= new AudioContext(); if(ctx.state==='suspended') ctx.resume(); } catch {}
}
export function sfx(type='tap') {
  if(!audioEnabled || !ctx) return;
  const [from,to,duration]=({
    tap:[600,870,.065],pass:[390,180,.14],draw:[310,970,.17],
    countdown:[900,900,.085],lastSecond:[1250,1250,.14],
    play:[500,1350,.19],power:[160,1300,.28],win:[145,2400,.62],
    lose:[460,105,.38],penalty:[190,1630,.36]
  })[type] || [400,970,.14];
  const start=ctx.currentTime, osc=ctx.createOscillator(), gain=ctx.createGain();
  osc.type=duration>.25?'triangle':'sine';
  osc.frequency.setValueAtTime(from,start);
  osc.frequency.exponentialRampToValueAtTime(to,start+duration);
  gain.gain.setValueAtTime(.0001,start);
  gain.gain.exponentialRampToValueAtTime(quiet?.036:.091,start+.009);
  gain.gain.exponentialRampToValueAtTime(.0001,start+duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start); osc.stop(start+duration+.01);
}
let frame=0;
const colors=['#fff13b','#ff55d3','#7c64ff','#50ffff','#fff','#ff9f2a'];
export function burst(strong=false, origin=$('field')) {
  if(quiet||matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  cancelAnimationFrame(frame);
  const canvas=$('particles'), c=canvas.getContext('2d'), box=origin.getBoundingClientRect();
  const w=canvas.width=innerWidth,h=canvas.height=innerHeight;
  const x=box.left+box.width/2,y=box.top+box.height/2;
  const safe=origin.id==='reveal'?origin.firstElementChild?.getBoundingClientRect():
    origin.querySelector('.victory')?origin.getBoundingClientRect():null;
  const speed=Math.min(w/500,1.4)*(strong?1.35:1);
  const dots=Array.from({length:strong?155:53},(_,i)=>{
    const a=Math.random()*Math.PI*2,v=(60+Math.random()*450)*speed;
    return {x:Math.cos(a)*v,y:Math.sin(a)*v-114,size:3+Math.random()*8,color:colors[i%colors.length],spin:Math.random()*14-7};
  });
  const start=performance.now();
  function paint(t) {
    const p=(t-start)/(strong?1550:930),f=1-(1-p)**3;
    c.clearRect(0,0,w,h);
    if(p>=1) return;
    for(const d of dots) {
      const px=x+d.x*f,py=y+d.y*f+480*p*p;
      if(safe&&px>=safe.left-10&&px<=safe.right+10&&py>=safe.top-10&&py<=safe.bottom+10) continue;
      c.save(); c.translate(px,py); c.rotate(p*d.spin);
      c.globalAlpha=Math.min(1,(1-p)*2); c.fillStyle=d.color;
      c.fillRect(-d.size*.42,-d.size*.56,d.size*.7,d.size*1.25); c.restore();
    }
    frame=requestAnimationFrame(paint);
  }
  frame=requestAnimationFrame(paint);
}
let flashTimer, rolling;
export function celebrate(label,sub='',strong=false) {
  const el=$('flash');
  clearTimeout(flashTimer);
  clearInterval(rolling);
  el.innerHTML='<strong>'+label+'</strong><span>'+sub+'</span>';
  el.className=strong?'super':'';
  burst(strong);
  flashTimer=setTimeout(()=>el.replaceChildren(),strong?1250:1030);
}
// The server or local engine has already settled the trials. Show the actual
// selected digits, keeping the two-digit face cards and the bonus aces intact.
export function reveal(e,who,remaining,onDone) {
  stopFx();
  const el=$('reveal'), success=e.type==='play';
  const parts=[];
  let j=0;
  for(const card of e.cards) parts.push({value:String(card.rank||e.assigned[j++]),kind:card.rank?'':'wild'});
  for(const i of e.bonusIndices) parts.splice(i,0,{value:'1',kind:'ace'});
  el.hidden=false;
  el.innerHTML='<section><div class="actor"></div><h2></h2><div class="digits" dir="ltr"></div><div class="explain"></div><div class="verdict"></div><div class="progress"></div></section>';
  const panel=el.firstChild, digits=el.querySelector('.digits');
  el.querySelector('.actor').textContent=who+'の'+(e.max?'ドパチャレンジMAX':'ドパチャレンジ');
  const heading=el.querySelector('h2'), verdict=el.querySelector('.verdict');
  const explain=el.querySelector('.explain');
  const attempts=e.attempts>1?e.attempts+'回の抽選':'1回の抽選';
  const bonus=e.bonus?' ＋ 仮のA '+e.bonus+'枚':'';
  const count=e.cards.length+'枚'+bonus;
  const size=e.number.length;
  digits.style.setProperty('--length',size>21?Math.ceil(size/2)+1:size);
  digits.classList.toggle('wrap',size>21);
  function print(tokens) {
    const nodes=tokens.map(t=>{
      const s=document.createElement('span');
      s.textContent=t.value;
      s.className=t.kind;
      return s;
    });
    digits.replaceChildren(...nodes);
  }
  const reduce=quiet||matchMedia('(prefers-reduced-motion: reduce)').matches;
  const start=performance.now(), rollMs=Math.max(0,remaining-NUMBER_MS);
  panel.style.setProperty('--duration',remaining+'ms');
  function settle() {
    clearInterval(rolling);
    panel.className=success?'success':'gain';
    heading.textContent=success?'素数！':'素数にならず';
    print(parts);
    const detail=e.attempts>1?(success?e.attempts+'回のうち最大の素数':e.attempts+'回とも不成立'):'抽選結果';
    const wild=e.assigned.length?'　X → '+e.assigned.join('・'):'';
    explain.textContent=detail+wild+(e.bonus?'　仮のA × '+e.bonus:'');
    verdict.textContent=success?e.cards.length+'枚を出した！':'ドパリティ　手札 ＋'+e.drawCount+'枚';
    if(!reduce) burst(success,el);
    sfx(success?'power':'penalty');
    flashTimer=setTimeout(()=>{stopFx();onDone();},Math.max(0,remaining-(performance.now()-start)));
  }
  if(!rollMs) return settle();
  heading.textContent='抽選中…';
  explain.textContent=count+'　'+attempts;
  verdict.textContent='どんな数になる？';
  digits.setAttribute('aria-live','off');
  if(!reduce) {
    let step=0;
    const spin=()=>{
      // A visual rotation only. Never consume extra gameplay randomness.
      step=(step+1)%parts.length;
      print(parts.slice(step).concat(parts.slice(0,step)));
    };
    spin();rolling=setInterval(spin,94);sfx('draw');
  } else digits.textContent='？'.repeat(Math.min(size,7));
  flashTimer=setTimeout(settle,rollMs);
}
export function stopFx() {
  clearTimeout(flashTimer);clearInterval(rolling);
  $('reveal').hidden=true;$('reveal').replaceChildren();
  cancelAnimationFrame(frame);
  $('particles').width=0; $('flash').replaceChildren();
}

