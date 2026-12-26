import { createGame, applyAction, preview, gauge } from './engine.mjs';
import { assists, cpuAction, CPU_NAMES } from './assist.mjs';
import { icon, insertIcons, settings, unlockAudio, sfx, burst, celebrate, reveal, stopFx } from './art.mjs';
import { REVEAL_MS, FINISH_MS } from './timing.mjs';
import { INITIAL_RATINGS } from './cpu-ratings.mjs';
import { makeAccountMenu } from './profile.mjs';
import { gameConnection } from './connection.mjs';
import { createLobby } from './lobby.mjs';

const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c=>'&#'+c.charCodeAt(0)+';');
const saved = key => { try { return localStorage.getItem('dopa.'+key); } catch {return null;} };
const save = (key,val) => { try { localStorage.setItem('dopa.'+key,val); } catch {} };
const localOnly = location.protocol==='file:' || document.documentElement.hasAttribute('data-practice');
const server = document.documentElement.dataset.server;
const connection = localOnly?null:gameConnection(server);
const lobby = connection && createLobby(connection,server);
const mode = server && new URLSearchParams(location.search).get('mode');
const modal = $('modal');
let cpu = Object.hasOwn(CPU_NAMES,saved('cpu')) ? saved('cpu') : 'balanced';
let sound = saved('sound')==='on', detox = saved('detox')==='on';
let board, practiceGame, rated=false, pending=false, selection=[], hints, first, cpuTimer, endTimer;
let presenting=false, pausedUntil=0;
let account=null, clockEnd=0, polling, req=0, showing='', toastTimer, waiting=false, connected=false;
let clockTurn='', nextWarning=5;
const mine = () => board.turn===board.seat;
const live = () => board.winner===null;
const active = () => mine() && live() && !pending && !waiting && !presenting && Date.now()>=pausedUntil;
const byId = id => board.hand.find(c=>c.id===id);
const selected = () => selection.map(byId);
const power = () => gauge(board.opponentCount,board.failures[board.seat]);
const symbols = {S:'♠',H:'♥',D:'♦',C:'♣',X:'★'};
const rank = r => ['X','A','2','3','4','5','6','7','8','9','T','J','Q','K'][r];
const rankText = cards => cards.map(c=>rank(c.rank)).join('');
const nameOf = seat => seat===board.seat ? 'あなた' : board.opponent.name;
const winCount = () => board.winner===board.seat?board.hand.length:board.opponentCount;
const winLabel = () => board.reason?(board.reason==='disconnect'?'切断による棄権':'降参'):winCount()===27?'ドパミネーション':'あがり';
const clockText = ms => Math.max(0,Math.ceil(ms/1000))+'秒';

function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent=text;
  toastTimer=setTimeout(()=>$('toast').textContent='',2400);
}

function card(c,mode='',value,index=0) {
  const interactive=mode==='hand' || mode==='remove';
  const tag=interactive?'button':'span';
  const klass='pc '+(c.bonus?'virtual':!c.rank?'xcard':/[HD]/.test(c.suit)?'red':'');
  const r=rank(c.rank), suit=c.bonus?icon('lock'):symbols[c.suit];
  const on=index>0, label=c.rank===0?'ドパジョーカー':suit+r;
  const attrs=interactive?' data-id="'+c.id+'" aria-label="'+(mode==='remove'?'戻す ':'')+label+'"':'';
  const extras=mode==='hand'?' data-index="'+index+'" aria-pressed="'+on+'"':'';
  const mini=mode==='hand'?'<span class="mini">'+r+'</span><span class="mini bottom">'+r+'</span>':'';
  const lower=value!=null?'<span class="assigned">='+value+'</span>':'<span class="suit">'+suit+'</span>';
  return '<'+tag+' class="'+klass+(on?' selected':'')+'"'+attrs+extras+(c.bonus?' title="自動で追加されたA"':'')+'>'+mini+'<b>'+r+'</b>'+lower+'</'+tag+'>';
}
function row(cards,assigned=[],mode='') {
  let x=0;
  return cards.map(c=>card(c,mode,c.rank?null:assigned[x++])).join('');
}
function backs(n) {
  const shown=Math.min(n,15);
  const overlap = String(-1+Math.min(.57,5.4/Math.max(1,shown-1)));
  $('backs').style.setProperty('--overlap',overlap);
  $('backs').innerHTML=Array.from({length:shown},(_,i)=>{
    const k=(i-(shown-1)/2)/Math.max(4,(shown-1)/2);
    return '<span class="back" style="--angle:'+k*12+'deg;--arc:'+(k*k*.27-.09)+'"><i>'+icon('bolt')+'</i></span>';
  }).join('');
}

function field() {
  const f=board.field, our=mine(), done=!live();
  const note=done?'対局終了':our?'あなたの番':board.opponent.cpu?'CPUの番':'相手の番';
  let text;
  if(done) {
    const label=winLabel();
    const winner=esc(nameOf(board.winner));
    text='<div class="headline victory">'+icon('bolt')+label+icon('bolt')+'</div>'+
      '<div class="field-note"><b>'+winner+'</b> の勝利'+(board.reason?'':'　手札 <em>'+winCount()+'枚</em>')+'</div>';
  } else if(f) {
    const bits=f.number.length>16?' long':'';
    text='<div class="field-cards">'+row(f.cards,f.assigned)+'</div>'+
      '<div class="field-note'+bits+'"><b>'+note+'</b>　'+(done?'場の数 ':'<em>'+f.cards.length+'枚</em>で ')+f.number+(done?'':' より大きく')+'</div>';
  } else {
    let sub=our?'好きな枚数を出せます':esc(board.opponent.name)+' が考え中…';
    if(board.last?.type==='cut') sub='57　グロタンカットで連続手番';
    if(board.last?.type==='joker') sub='単独Xで連続手番';
    if(done) sub=esc(nameOf(board.winner))+'の勝利';
    text='<div class="headline'+(our?'':' wait')+'">'+icon('bolt')+note+icon('bolt')+'</div><div class="field-note">'+sub+'</div>';
  }
  $('field').style.setProperty('--num',f?.cards.length||3);
  $('field').innerHTML=text;
  $('turn').textContent='TURN '+String(board.turnNo).padStart(2,'0');
  $('deck-count').textContent=board.deckCount;
  $('next').innerHTML=board.turnNo===1?'<span class="pc hidden-card">?</span>'.repeat(4):
    board.next.length ? row(board.next) : '<small>山札なし</small>';
  $('next').title=board.turnNo===1?'先手の最初の手番だけ非公開':'左から山札の1〜4枚目';
  $('op-count').textContent=board.opponentCount;
  $('op-type').textContent=board.opponent.cpu?'CPU':'対人';
  $('op-name').textContent=board.opponent.name;
  $('op-name').classList.toggle('gold-name',board.opponent.cpu==='gold');
  $('op-rating').textContent=rated?'R '+Math.round(board.opponent.rating):'';
  $('cpu').disabled=rated;
  $('count').textContent=board.hand.length;
  $('my-name').textContent=rated?account.me.name:'あなた';
  $('position').textContent=board.seat===first?'先手':'後手';
  $('table').dataset.winner=done?(board.winner===board.seat?'you':'opponent'):'';
  backs(board.opponentCount);
  const p=power();
  $('bars').innerHTML=Array.from({length:7},(_,i)=>'<i class="'+(i<p?'lit':'')+'"></i>').join('');
  $('power').textContent=p;
  $('restart').innerHTML=rated?live()?icon('flag')+'<span>降参</span>':icon('cup')+'<span>結果</span>':icon('reset')+'<span>やり直す</span>';
  $('practice').setAttribute('aria-pressed',!rated);
  $('rank').setAttribute('aria-pressed',rated);
  updateClock();
}

function renderHints() {
  if(!live()) {
    $('split').textContent='対局終了';
    $('big').textContent=winLabel();
    return;
  }
  for(const key of ['split','big']) {
    const items=hints[key];
    $(key).innerHTML=items.map((item,i)=>{
      const text=rankText(item.ids.map(byId));
      const title=item.rest?.length?'残りの分け方　'+item.rest.join(' / '):'タップで選択';
      return '<button data-suggest="'+key+'" data-n="'+i+'" title="'+title+'"><b>'+item.number+'</b><small data-short="'+text+'">'+text+' ・ '+item.ids.length+'枚</small></button>';
    }).join('');
    if(!items.length) {
      if(key==='split' && !hints.canSplit) {
        const ok=board.hand.length>=4 && preview(board.hand,board.hand.length,board.field).legal;
        $(key).innerHTML=board.hand.length>=4 ? '<button class="rec" data-max>ドパチャレンジMAX 推奨'+(ok?'':'<small>場が流れたら狙おう</small>')+'</button>':'分け切りなし。ドローを狙おう';
      } else $(key).textContent=board.field?'今の場に出せる候補なし':'候補なし';
    }
  }
}

function renderHand() {
  const n=board.hand.length;
  const narrow=matchMedia('(max-width:680px)').matches;
  const maxCols=narrow?(n<=12?6:n<=14?7:n<=16?8:n<=21?7:9):12;
  const cols=Math.ceil(n/Math.max(1,Math.ceil(n/maxCols)));
  $('hand').style.setProperty('--cols',Math.max(1,cols));
  $('hand').classList.toggle('dense',narrow&&n>12);
  $('hand').innerHTML=board.hand.map(c=>card(c,'hand',null,selection.indexOf(c.id)+1)).join('');
}

function renderSelection() {
  if(presenting) return;
  const cards=selected(),n=cards.length;
  const p=preview(cards,board.hand.length,board.field);
  const isMax=p.kind==='max', long=n>=4;
  $('tray').className=(n?'filled':'')+(isMax?' ismax':'');
  $('clear').hidden=!n;
  $('selection').innerHTML=row(cards,p.assigned,'remove')+card({rank:1,bonus:true}).repeat(p.bonus);
  $('selection').style.setProperty('--total',n+p.bonus);
  $('selection').classList.toggle('many',n+p.bonus>5);
  $('selection').classList.toggle('packed',n+p.bonus>15);
  let label='';
  if(!n) label='<span class="placeholder">'+icon('cards')+'手札をタップして選択</span>';
  else if(long) {
    const times=cards.some(c=>!c.rank)?power():1;
    const bonus=p.bonus?' ＋ A'.repeat(p.bonus):'';
    label='<strong class="gold">'+(isMax?'全出し ':'')+n+'枚'+bonus+'</strong><br>シャッフル '+(times>1?'最大':'')+times+'回';
  } else {
    label='<b>'+p.number+'</b> ';
    if(p.kind==='penalty') label+=p.alternative?'<button id="alt">'+p.alternative.number+'なら素数</button>':'<span>素数にならない</span>';
    else label+='<strong>'+({prime:'素数',cut:'グロタンカット',joker:'単独ジョーカー'})[p.kind]+'</strong>';
  }
  if(n&&!p.legal) label+='<span class="warn">'+p.reason+'</span>';
  if(!live()) {
    const e=board.last;
    const lastCards=board.reason?[]:e?.type==='draw'?e.draws:e?.cards||[];
    const lastLabel=board.reason?winLabel():e?.type==='draw'?'ドローで27枚':e?.type==='penalty'?'ドパリティ ＋'+e.drawCount+'枚':e?.type==='cut'?'グロタンカット':e?.type==='joker'?'単独X':e?.max?'MAX成功':'最後の出札';
    const tokens=lastCards.slice();
    if(!board.reason) for(const i of e?.bonusIndices||[]) tokens.splice(i,0,{rank:1,bonus:true});
    $('selection').innerHTML=row(tokens,e?.assigned);
    $('selection').style.setProperty('--total',tokens.length);
    $('selection').className=tokens.length>15?'many packed':tokens.length>5?'many':'';
    label='<strong>'+lastLabel+'</strong>'+(!board.reason&&e?.number?'<div class="final-number">'+e.number+'</div>':'');
  }
  $('preview').innerHTML=label;
  if($('alt')) $('alt').onclick=()=>choose(p.alternative.ids);
  const playText=({max:'ドパチャレンジMAX',challenge:'ドパチャレンジ',penalty:'ドパリティ'})[p.kind]||'出す';
  $('play').innerHTML='<span>'+playText+'</span>'+(long?'':icon('go'));
  $('play').dataset.kind=p.kind;
  $('play').disabled=!active()||!p.legal;
  $('draw').disabled=!active()||board.drawn||!board.deckCount;
  $('pass').disabled=!active();
  $('max').disabled=!live()||board.hand.length<4||!preview(board.hand,board.hand.length,board.field).legal;
  $('max').title=board.hand.length<4?'4枚以上で挑戦できます':$('max').disabled?'今の場には全出しできません':'すべての札を並べる';
  $('max').setAttribute('aria-pressed',isMax);
  for(const el of document.querySelectorAll('[data-suggest]')) {
    const item=hints[el.dataset.suggest][el.dataset.n];
    el.classList.toggle('active',item.ids.join()===selection.join());
  }
  for(const el of $('hand').children) {
    const idx=selection.indexOf(Number(el.dataset.id))+1;
    el.dataset.index=idx;
    el.setAttribute('aria-pressed',idx>0);
    el.classList.toggle('selected',idx>0);
  }
}
function choose(ids) {
  if(!live() || pending || presenting) return;
  selection=[...ids];
  renderSelection();
  if(selection.length>=4 && selection.length===board.hand.length) {
    burst(false,$('max'));sfx('power');
  } else sfx();
}
function toggleCard(e) {
  const button=e.target.closest('button[data-id]');
  if(!button) return;
  const id=Number(button.dataset.id);
  choose(selection.includes(id)?selection.filter(i=>i!==id):[...selection,id]);
}

function describe(e) {
  const who=nameOf(e.player);
  if(e.type==='draw') return who+'が1枚ドロー';
  if(e.type==='pass') return who+(e.timeout?'が時間切れで自動パス':'がパス');
  if(e.type==='cut') return who+'が57でグロタンカット';
  if(e.type==='joker') return who+'が単独Xで場を流した';
  const attempt=e.attempts?(e.max?'MAX':'チャレンジ')+' '+e.attempts+'回　':'';
  return who+'　'+attempt+e.number+(e.type==='penalty'?'　ドパリティ ＋'+e.drawCount+'枚':e.attempts?'　成功！':'　素数');
}
function feedback(e) {
  const self=e.player===board.seat;
  if(self && e.draws.length) {
    for(const c of e.draws) $('hand').querySelector('[data-id="'+c.id+'"]')?.classList.add('fresh');
  }
  if(!e.attempts) sfx(e.type);
  if(!live() || e.attempts) return;
  if(e.type==='penalty') {
    const cards=self?'　'+rankText(e.draws):'';
    const label='ドパリティ ＋'+e.drawCount+'枚';
    const who=(self?'あなた':'相手')+'の手札に'+cards;
    celebrate(label,who,self);
  } else if(e.type==='cut'||e.type==='joker') {
    celebrate(e.type==='cut'?'グロタンカット！':'ドパジョーカー！','もう一度 '+(self?'あなた':'相手')+'の番');
  } else if(e.type==='play' && self) burst();
}
function lockPresentation(locked) {
  presenting=locked;
  for(const part of document.querySelectorAll('main,header')) part.inert=locked;
}
function refresh(next,reset=false) {
  const event=next.last;
  clearTimeout(endTimer);
  stopFx();
  lockPresentation(false);
  if(reset) {
    selection=[];
    first=next.first??next.turn;
  } else if(event && event.player===next.seat && event.type!=='draw') selection=[];
  board=next;
  if(!live()) selection=[];
  selection=selection.filter(id=>byId(id));
  const remaining=rated&&live()?next.pauseMs:reset?0:REVEAL_MS;
  if(event?.attempts && !next.reason && remaining>0) {
    if(modal.open) closeDialog();
    lockPresentation(true);
    updateClock();
    reveal(event,nameOf(event.player),remaining,()=>{
      lockPresentation(false);
      paintBoard(false);
    });
    return;
  }
  paintBoard(reset);
}
function paintBoard(reset) {
  const event=board.last;
  if(rated) $('rate').textContent=account.me.rating;
  hints=assists(board.hand,board.field);
  field();renderHand();renderHints();renderSelection();
  $('status').textContent=event?describe(event):rated?'レート戦　1手15秒':'CPU練習　時間制限なし';
  if(event&&!reset&&!board.reason) feedback(event);
  if(!live()) {
    if(reset) return result();
    if(modal.open) closeDialog();
    lockPresentation(true);
    const won=board.winner===board.seat;
    if(won) burst(true,$('field'));
    sfx(won?'win':'lose');
    endTimer=setTimeout(()=>{lockPresentation(false);result();},FINISH_MS);
  } else if(!rated) scheduleCpu();
}

// Practice and ranked play share the same public view. Only the local game retains the full deck.
function practiceView(seat) {
  const g=practiceGame;
  return {seat,opponent:{cpu,name:CPU_NAMES[cpu]},hand:g.hands[seat],opponentCount:g.hands[1-seat].length,
    next:g.turnNo===1?[]:g.deck.slice(0,4),deckCount:g.deck.length,field:g.field,turn:g.turn,turnNo:g.turnNo,
    drawn:g.drawn,failures:g.failures,winner:g.winner,last:g.events.at(-1),events:g.events};
}
function startPractice() {
  clearTimeout(cpuTimer);clearTimeout(polling);
  closeDialog();waiting=false;rated=false;pending=false;pausedUntil=0;
  lobby?.toggle(false);
  practiceGame=createGame();
  practiceGame.events=[];
  refresh(practiceView(0),true);
}
function scheduleCpu() {
  clearTimeout(cpuTimer);
  if(rated||mine()||!live()||waiting||presenting||modal.open) return;
  cpuTimer=setTimeout(()=>{
    if(rated||mine()||!live()||waiting||presenting||modal.open) return;
    const v=practiceView(1);
    const action=cpuAction({...v,failures:v.failures[1]},cpu);
    practiceAction(action);
  },board.last?.type==='draw'?800:board.last?.attempts?850:board.last?.type==='penalty'?1800:1450);
}
function practiceAction(action) {
  const event=applyAction(practiceGame,action);
  const {events}=practiceGame;
  events.push({...event,seq:events.length+1,drawCount:event.draws.length,draws:event.player?[]:event.draws});
  refresh(practiceView(0));
}
function act(type) {
  if(!active()) return;
  const action=type==='play'?{type,ids:[...selection]}:{type};
  if(rated) return request('action',{...action,gameId:board.gameId,version:board.version});
  try { practiceAction(action); } catch(e) {toast(e.message);}
}

function closeDialog() {
  showing='';
  if(modal.open) modal.close();
}
function dialog(id,title,body,buttons=[],locked=false) {
  showing=id;
  $('heading').textContent=title;
  $('body').innerHTML=body;
  $('close').hidden=locked;
  $('foot').replaceChildren();
  for(const [label,fn,css] of buttons) {
    const button=document.createElement('button');
    button.textContent=label;button.className=css||'';button.onclick=fn;
    $('foot').append(button);
  }
  if(!modal.open) modal.showModal();
  modal.scrollTop=0;
}
function chooseCpu() {
  if(rated) return;
  const notes={max:'積極的に全出し。大当たりを狙う。',balanced:'分け切りとチャレンジを使い分ける。',strategic:'こちらの残り枚数を読み、27枚勝ちも狙う。',gold:'切り札を残してあがりを計画。山札の予告も使い、27枚勝ちと両方を狙う。'};
  dialog('cpu','CPU練習','<p>時間制限なし。相手を選ぶと新しい対局が始まります。</p>'+
    Object.keys(CPU_NAMES).map(key=>'<button data-cpu="'+key+'" class="choice '+(key===cpu?'active':'')+'"><b>'+CPU_NAMES[key]+
      '　R '+Math.round(account?.cpus[key]??INITIAL_RATINGS[key])+'</b><small>'+notes[key]+'</small></button>').join(''));
  for(const el of $('body').querySelectorAll('[data-cpu]')) el.onclick=()=>{
    cpu=el.dataset.cpu; save('cpu',cpu); startPractice();
  };
}

function help() {
  dialog('help','遊び方',`
    <p>手札が<strong>0枚で「あがり」</strong>、<strong>27枚で「ドパミネーション」</strong>。どちらかを先に達成すると勝利！</p>
    <h3>手札をタップして「出す」</h3>
    <p>1〜3枚は左からつないで素数を作ろう。Aは1、T・J・Q・Kは10〜13。例えばQKは1213。場があれば同じ枚数で、もっと大きい数を出そう。</p>
    <p>場を流して続けて出せるのは、57のグロタンカットと1枚出しのX。Xは1枚の場か空場で使えるよ。2〜3枚のXは最大の素数になるように0〜13に自動変換。</p>
    <h3>ドローとドパリティ</h3>
    <p>1手番に1枚、出す前にドローできる。先手の初手が終わると、次の山札が4枚まで見えるよ。パスすると場が流れて相手の番。</p>
    <p>素数にならない手やチャレンジ失敗は<strong>ドパリティ</strong>。札は手元に残り、選択枚数ぶん最大3枚を引いて相手の番。27枚を狙うチャンス！</p>
    <h3>ドパチャレンジMAX</h3>
    <p>4枚以上は必ずシャッフル。場を超える並びから末尾1・3・7・9を優先して抽選。<strong>MAX</strong> で手札を全部並べて、もう一度出札ボタンで勝負！ 1枚でも戻すと通常のチャレンジになるよ。</p>
    <p>全出しでXなしの場合、3の倍数か、2・4・5・6・8・T・Qだけなら仮のAが付く。足して3の倍数ならもう1枚。Aも一緒にシャッフルし、手札枚数には数えない。</p>
    <h3>ドパゲージとアシスト</h3>
    <p>Xがあればゲージに応じて最大7回挑戦。3の倍数を避け、当たった中で最大の素数を出す。Xなしは1回。ゲージをタップすると内訳が見られるよ。</p>
    <p>分け切りは、残りが全部1〜3枚の素数・57・単独Xに分けられる候補。勝てるかは相手の返し次第。「大きい素数」もタップで選べるよ。</p>
  `,[['遊ぶ',closeDialog,'primary']]);
}
function meter() {
  const n=board.opponentCount,d=Math.min(n,27-n);
  const add=gauge(n,0)-1,miss=board.failures[board.seat];
  dialog('meter','ドパゲージ',`
    <div class="score">${power()} / 7</div>
    <p>ドパジョーカー入りなら、次のチャレンジは最大 <strong>${power()}回</strong>。異なる代入で試し、当たった中で最大の数を出します。Xなしは1回です。</p>
    <h3>いまの内訳</h3><p>基本 1回　＋　相手の接近 ${add}回　＋　失敗 ${miss}回</p>
    <p>相手は勝利まであと${d}枚。0枚か27枚まで9・6・3枚以内になるたびに1回ずつ加算します。自分のチャレンジ失敗でさらに1回分増え、成功で失敗分だけリセットされます。</p>
  `,[['閉じる',closeDialog]]);
}
function logEntry(e) {
  const assigned=e.assigned?.length?'　X='+e.assigned.join(', '):'';
  const drawn=e.draws.length?'　獲得 '+rankText(e.draws):'';
  const bonus=e.bonus?'　仮A × '+e.bonus:'';
  const labels=e.cards.map(c=>rank(c.rank));
  for(const i of e.bonusIndices||[]) labels.splice(i,0,'<strong>Ⓐ</strong>');
  const trials=e.player===board.seat&&e.trials?.length>1?
    '<details><summary>抽選結果を見る</summary>'+e.trials.map(t=>'<div>'+(t.prime?'★ ':'・ ')+t.number+'</div>').join('')+'</details>':'';
  return '<div class="row"><small>'+esc(describe(e))+'</small><div class="log">'+labels.join('')+assigned+bonus+drawn+'</div>'+trials+'</div>';
}
function history() {
  dialog('history','直近のアクション',board.events.length?
    board.events.slice(-10).reverse().map(logEntry).join(''):'まだアクションがありません。',[['戻る',live()?closeDialog:result]]);
}
function restart() {
  if(!live()) return result();
  if(rated) dialog('resign','降参しますか？','この対局は負けとなり、レートが変動します。時計は進んでいます。',[
    ['対局に戻る',closeDialog],['降参する',()=>request('resign',{gameId:board.gameId}),'primary']]);
  else dialog('restart','配り直しますか？','今の練習を終えて、新しい配札で始めます。',[
    ['続ける',closeDialog],['やり直す',startPractice,'primary']]);
}

function result() {
  if(live()) return;
  clearTimeout(endTimer);
  const won=board.winner===board.seat;
  const why=winLabel()+(board.reason?'':'（'+winCount()+'枚）');
  const points=rated?'<p>レート　<strong>'+account.me.rating+'（'+(board.delta>0?'+':'')+board.delta+'）</strong></p>':'';
  const again=rated?async()=>{if(await request('leave',{}))rankDialog();}:startPractice;
  const back=rated?()=>request('leave',{}):chooseCpu;
  const line=board.last&&!board.reason?logEntry(board.last):'';
  dialog('result','対局結果','<div class="result"><div class="score">'+(won?'WIN !':'LOSE')+'</div><p>'+esc(nameOf(board.winner))+'の勝利　'+why+'</p>'+points+'</div>'+line+
    '<button id="logs" class="choice">直近のアクションを見る</button>',[
      [rated?'練習に戻る':'CPUを選ぶ',back],[rated?'次のレート戦':'もう一局',again,'gold']]);
  $('logs').onclick=history;
}

function rankDialog() {
  if(rated) return live()?restart():result();
  if(localOnly||!connected) {
    const link=localOnly?'<p><a href="https://greenplus.github.io/dopa/" target="_blank" rel="noopener">公式ページで遊ぶ</a></p>':'';
    dialog('offline','レート戦','<p>対戦サーバーに接続できません。CPU練習はこのまま遊べます。</p>'+link,
      [['練習に戻る',closeDialog],...(!localOnly?[['再接続',openRank,'primary']]:[])]);
    return;
  }
  const me=account.me;
  lobby.toggle(true);
  dialog('rank','レート戦',`
    <div class="lobby-stats">
      <div class="score">R ${me.rating}</div>
      <span>${me.wins}勝　${me.losses}敗</span>
      <span class="online">オンライン <b id="lobby-count">–</b>人</span>
    </div>
    ${connection.notice()?'<p class="alert">'+connection.notice()+'</p>':''}
    <div class="account-nav">
      <button id="ranking">${icon('cup')}ランキング</button>
      <button id="records">${icon('history')}対戦履歴</button>
      <button id="transfer">${icon('lock')}引き継ぎコード</button>
    </div>
    ${server&&!me.name&&!me.hasCode?'<p><small>以前の<a href="'+esc(server)+'" target="_blank" rel="noopener">対戦版</a>の戦績を使うには、そちらで引き継ぎコードを発行し、ここで入力してください。</small></p>':''}
    <label>プレイヤー名<input id="name" maxlength="20" autocomplete="nickname" value="${esc(me.name)}" placeholder="ゲスト"></label>
    <p id="queue-note"></p>
    <p><small>1手<strong>15秒</strong>。時間切れで自動パス。効果音オンで残り5秒から音が鳴ります。演出中は時計が止まります。</small></p>
    <p><small>CPU戦も成績に含みます。降参・60秒間の切断は負けです。対局後は名前・レート・勝敗がランキングに公開されます。</small></p>
  `,[['戻る',closeDialog],['対戦相手を探す',joinRated,'primary']]);
  lobby.display();
  $('ranking').onclick=()=>profile.ranking();
  $('records').onclick=()=>profile.records();
  $('transfer').onclick=profile.transfer;
  $('name').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing) joinRated();};
}

function joinRated() {
  unlockAudio();
  return request('join',{name:$('name').value,tab:lobby.tab});
}
async function openRank() {
  if(localOnly||rated) return rankDialog();
  dialog('connecting','レート戦','<p>対戦サーバーに接続しています…</p>');
  if(!connected) await request('state');
  if(connected&&showing==='connecting') await lobby.toggle(true);
  if(showing==='connecting'&&!waiting&&!rated) rankDialog();
}

function updateClock() {
  if(waiting && $('seconds')) $('seconds').textContent=clockText(clockEnd-Date.now());
  if(pausedUntil && Date.now()>=pausedUntil) {
    pausedUntil=0;
    if(!presenting) renderSelection();
  }
  const show=rated && live() && !presenting && !waiting && !pausedUntil;
  const gauge=$('time-gauge'), timer=$('timer');
  gauge.hidden=!show;
  if(!show) { timer.textContent='';return; }
  const ms=Math.min(15000,Math.max(0,clockEnd-Date.now()));
  const seconds=Math.ceil(ms/1000);
  timer.textContent=clockText(ms);
  timer.classList.toggle('urgent',seconds<=5);
  gauge.classList.toggle('urgent',seconds<=5);
  gauge.classList.toggle('theirs',!mine());
  gauge.style.setProperty('--remaining',ms/15000);
  gauge.setAttribute('aria-valuenow',seconds);
  gauge.setAttribute('aria-valuetext',seconds+'秒');
  if(mine() && seconds>0 && seconds<=nextWarning) {
    nextWarning=seconds-1;
    sfx(seconds===1?'lastSecond':'countdown');
  }
}
function sync(state) {
  account=state;
  lobby.display(state.online);
  if(state.status!=='finished') $('rate').textContent=state.me.rating;
  if(state.status==='idle') {
    if(rated) startPractice();
    else if(waiting) { waiting=false; closeDialog();scheduleCpu(); }
    return;
  }
  clearTimeout(cpuTimer);
  lobby.toggle(true);
  if(state.status==='waiting') {
    waiting=true;clockEnd=Date.now()+state.waitMs;
    if(showing!=='waiting') dialog('waiting','対戦相手を探しています','<div id="seconds" class="score"></div><p>待ち時間が終わるとCPU戦が始まります。</p>',
      [['キャンセル',()=>request('cancel',{})]],true);
    updateClock();return;
  }
  const m=state.match;
  const fresh=!rated||board.gameId!==m.gameId;
  const wasPaused=pausedUntil>0;
  pausedUntil=m.pauseMs?Date.now()+m.pauseMs:0;
  const turn=m.gameId+':'+m.turnNo;
  const expires=(pausedUntil||Date.now())+m.remainingMs;
  if(clockTurn!==turn) {
    clockTurn=turn;
    nextWarning=5;
    clockEnd=expires;
  } else clockEnd=Math.min(clockEnd,expires);
  waiting=false;rated=true;
  if(fresh||m.version!==board.version) {
    if(fresh||state.status==='finished') closeDialog();
    refresh(m,fresh);
  } else if(wasPaused&&!pausedUntil&&!presenting) renderSelection();
  updateClock();
}
async function request(path,body,custom) {
  if(localOnly||pending) return false;
  clearTimeout(polling);
  const key=++req;
  if(body||custom) {
    pending=true;renderSelection();
    $('modal').setAttribute('aria-busy','true');
    for(const el of modal.querySelectorAll('button')) el.disabled=true;
  }
  try {
    const res=await connection.request(path,path==='restore'?{...body,tab:lobby.tab}:body);
    const json=await res.json();
    if(key!==req) return false;
    if(!res.ok) throw Object.assign(new Error(json.error||'対戦情報の取得に失敗しました。'),{http:res.status});
    connected=true;pending=false;
    if(custom) custom(json);
    else sync(json);
    return true;
  } catch(e) {
    if(key!==req) return false;
    if(!e.http) connected=false;
    const message=/[ぁ-龠]/.test(e.message)?e.message:'通信できません。接続を確認してください。';
    if(modal.open && !(showing==='cpu' && path==='state' && !rated)) {
      if(!$('error')) $('body').insertAdjacentHTML('beforeend','<p class="alert" id="error"></p>');
      $('error').textContent=message;
    } else if(rated||body) toast(message);
    if(path==='join'&&!e.http) waiting=true;
    return false;
  } finally {
    if(key===req) {
      pending=false;
      if(body||custom) {
        renderSelection();
        modal.removeAttribute('aria-busy');
        for(const el of modal.querySelectorAll('button')) el.disabled=false;
      }
      if(waiting||(rated&&live())) polling=setTimeout(()=>request('state'),connected?380:900);
    }
  }
}

const profile=makeAccountMenu({dialog,request,rankDialog,me:()=>account.me,esc,toast});
insertIcons();settings(sound,detox);
if(lobby) $('online-count').parentElement.hidden=false;
window.addEventListener('pointerdown',unlockAudio,{passive:true});
window.addEventListener('keydown',unlockAudio);
$('sound').onclick=()=>{sound=!sound;save('sound',sound?'on':'off');settings(sound,detox);unlockAudio();sfx('draw');};
$('detox').onclick=()=>{detox=!detox;save('detox',detox?'on':'off');settings(sound,detox);toast('デトックスモード '+(detox?'ON':'OFF'));};
$('close').onclick=closeDialog;
modal.oncancel=e=>{ if(waiting||pending) e.preventDefault(); else showing=''; };
modal.onclose=()=>{
  // Keep a recovery code out of the document once its dialog is dismissed.
  if(modal.open) return;
  $('body').replaceChildren();$('foot').replaceChildren();
  if(!rated&&!waiting) {lobby?.toggle(false);scheduleCpu();}
};
$('help').onclick=help;
$('cpu').onclick=chooseCpu;
$('meter').onclick=meter;
$('history').onclick=history;
$('restart').onclick=restart;
$('practice').onclick=()=>rated?restart():chooseCpu();
$('rank').onclick=openRank;
if(server) {
  $('home').hidden=false;
  $('home').onclick=()=>{
    if(waiting||pending||rated&&live()) return toast('対戦中は表紙に戻れません。');
    if(parent===window) location.replace('./');
    else parent.postMessage('dopa:home',location.origin);
  };
}
$('hand').onclick=toggleCard;
$('selection').onclick=toggleCard;
$('clear').onclick=()=>choose([]);
$('max').onclick=()=>choose(board.hand.map(c=>c.id));
$('draw').onclick=()=>act('draw');
$('pass').onclick=()=>act('pass');
$('play').onclick=()=>act('play');
document.querySelector('.assist').onclick=e=>{
  const el=e.target.closest('button');
  if(!el) return;
  if(el.hasAttribute('data-max')) {
    if($('max').disabled) toast('今の場ではMAXを出せません。');
    else $('max').click();
  } else choose(hints[el.dataset.suggest][el.dataset.n].ids);
};
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!modal.open) choose([]);
});
matchMedia('(max-width:680px)').addEventListener('change',renderHand);
startPractice();
setInterval(updateClock,100);
if(mode==='rank') openRank();
else {
  if(mode==='practice') chooseCpu();
  if(!localOnly) request('state');
}
