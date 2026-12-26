// Optional end-to-end checks. Run with Playwright and Chrome installed.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const {tmpdir}=require('node:os');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');

(async()=>{
  const {createDopaServer}=await import('../server.mjs');
  const {createGame,makeDeck}=await import('../public/engine.mjs');
  const temp=fs.mkdtempSync(path.join(tmpdir(),'dopa-browser-'));
  const errors=[];
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||
    (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined)});
  let nextDeal=null;
  function deal(rng) {
    const g=createGame(rng);
    if(!nextDeal) return g;
    const deck=makeDeck();
    g.hands=nextDeal.map(ranks=>ranks.map(rank=>deck.splice(deck.findIndex(c=>c.rank===rank),1)[0]));
    g.deck=deck;g.turn=0;
    return g;
  }
  const server=createDopaServer({dataDir:temp,gameFactory:deal,rng:()=>0});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const makePage=async (width=1280,height=800,href=url)=>{
    const p=await browser.newPage({viewport:{width,height}});
    p.setDefaultTimeout(12000);
    // Keep the unattended practice board from starting a random CPU reveal
    // while the next ranked dialog is opening. Rated play uses the server RNG.
    await p.addInitScript(()=>{
      const random=Math.random;
      let initial=54;
      Math.random=()=>{
        if(!--initial) Math.random=random;
        return random()*0.5;
      };
    });
    await p.route(target=>target.protocol!=='file:'&&target.origin!==new URL(url).origin,route=>{
      errors.push('Blocked an unexpected external request');
      return route.abort();
    });
    p.on('pageerror',e=>errors.push(String(e)));
    p.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text());});
    await p.goto(href);
    await p.waitForSelector('#hand .pc');
    if(href===url) await p.waitForSelector('#rate:not(:empty)');
    return p;
  };
  const press=(p,title)=>p.getByRole('button',{name:title,exact:true}).click();
  const count=(p,n,id='#online-count')=>p.locator(id).filter({hasText:new RegExp('^'+n+'$')})
    .waitFor({state:'attached',timeout:18000});
  const lobby=async p=>{
    if(!await p.locator('#name').isVisible()) await p.locator('#rank').click();
    await p.waitForSelector('#name');
  };
  const enterBoth=async(a,b,n=2)=>{
    await Promise.all([lobby(a),lobby(b)]);
    await Promise.all([count(a,n,'#lobby-count'),count(b,n,'#lobby-count')]);
  };
  const join=async(p,name)=>{
    await p.fill('#name',name);
    const [reply]=await Promise.all([p.waitForResponse(url+'api/join'),press(p,'対戦相手を探す')]);
    assert.ok(reply.ok());
    return reply.json();
  };
  const paired=async(a,b)=>{
    await enterBoth(a,b);
    assert.equal((await join(a,'プレイヤーA')).status,'waiting');
    await a.waitForSelector('#seconds');
    assert.equal((await join(b,'プレイヤーB')).status,'playing');
    for(const p of [a,b]) {
      await p.waitForSelector('#rank[aria-pressed="true"]');
      assert.equal(await p.locator('#op-type').innerText(),'対人');
    }
    await a.waitForSelector('#pass:enabled');
  };
  const close=p=>p.locator('#close').click();
  const shot=async (p,name)=>{
    if(process.env.SHOTS) await p.screenshot({path:path.join(process.env.SHOTS,name+'.png'),fullPage:true});
  };
  try {
    const offline=await makePage(390,844,pathToFileURL(path.resolve('outputs/ドパ素数大富豪.html')).href);
    assert.equal(await offline.locator('#hand .pc').count(),11);
    await offline.locator('#detox').click();
    await offline.locator('#sound').click();
    await offline.locator('#practice').click();
    assert.equal(await offline.locator('[data-cpu]').count(),4);
    await offline.locator('[data-cpu="gold"]').click();
    assert.equal(await offline.locator('#op-name').innerText(),'ドパゴールド');
    await offline.locator('#rank').click();
    assert.match(await offline.locator('#body').innerText(),/対戦サーバー/);
    await close(offline);
    await offline.reload();
    await offline.waitForSelector('body.detox #sound[aria-pressed="true"]');
    assert.equal(await offline.locator('#op-name').innerText(),'ドパゴールド');
    await offline.close();
    console.log('Single-file practice, CPU choice, sound and detox settings passed');

    const a=await makePage(390,844), b=await makePage();
    await count(a,0);
    await count(b,0);
    await lobby(a);
    await count(a,1,'#lobby-count');
    await count(b,1); // Practice observes the lobby without being counted.
    await enterBoth(a,b);
    assert.equal((await join(a,'仮名')).status,'waiting');
    await press(a,'キャンセル');await a.waitForSelector('#modal',{state:'hidden'});
    nextDeal=[[2,2,2,2],[3,7,9,13,0,0,6,8,10,11,12]];
    await paired(a,b);
    assert.equal(await a.locator('#next .hidden-card').count(),4);
    await a.locator('#max').click();
    assert.equal(await a.locator('#selection .virtual').count(),2);
    assert.equal(await a.locator('#play').innerText(),'ドパチャレンジMAX');
    await a.locator('#selection button').first().click();
    assert.equal(await a.locator('#selection .virtual').count(),0);
    assert.equal(await a.locator('#play').innerText(),'ドパリティ');
    await a.locator('#pass').click();await b.waitForSelector('#pass:enabled');
    assert.equal(await b.locator('#next .hidden-card').count(),0);
    await b.locator('#big button').first().click();
    assert.equal(await b.locator('#selection .pc').count(),3);
    assert.match(await b.locator('#preview').innerText(),/素数/);
    await b.locator('#clear').click();
    await b.locator('#hand button').nth(4).click();
    await b.locator('#hand button').nth(6).click();
    await b.locator('#alt').click();
    assert.match(await b.locator('#preview').innerText(),/61/);
    await b.locator('#max').click();await b.locator('#selection button').first().click();
    assert.equal(await b.locator('#play').innerText(),'ドパチャレンジ');
    await b.locator('#draw').click();
    await b.waitForSelector('#draw:disabled');
    await b.locator('#clear').click();
    await b.locator('#big button').first().click();
    await b.locator('#play').click();
    await a.waitForSelector('#pass:enabled');
    assert.equal(await a.locator('#field .pc').count(),3);
    await shot(a,'reply');
    await a.reload();
    await a.waitForSelector('#rank[aria-pressed="true"]');
    assert.equal(await a.locator('#count').innerText(),'4');
    await a.locator('#restart').click();await press(a,'降参する');
    await a.waitForSelector('#logs');await b.waitForSelector('#logs');
    assert.match(await a.locator('#body').innerText(),/1492/);
    assert.match(await b.locator('#body').innerText(),/1508/);
    console.log('Joined, cancelled, matched, previewed AA, changed selection, used X and hints, played, reloaded, resigned, rated');
    for(const p of [a,b]) {await press(p,'練習に戻る'); await p.waitForSelector('#rank[aria-pressed="false"]');}
    nextDeal=[makeDeck().slice(0,25).map(c=>c.rank),[1,2,3,4,5,6,7,8,9,10,11]];
    await paired(a,b);
    await a.locator('#max').click();
    await a.waitForTimeout(1000);
    await shot(a,'many');
    await a.locator('#clear').click();
    for(const i of [1,3,5,7]) await a.locator('#hand button').nth(i).click();
    assert.equal(await a.locator('#play').innerText(),'ドパチャレンジ');
    await a.locator('#play').click();
    await a.waitForSelector('#reveal .digits');
    const spin=Date.now();
    assert.equal(await a.locator('#count').innerText(),'25');
    await a.waitForSelector('#reveal .gain');
    const number=Date.now();
    assert.ok(number-spin>880);
    assert.equal(await a.locator('#count').innerText(),'25');
    await a.waitForTimeout(410);
    await shot(a,'dopa');
    await a.waitForSelector('.headline.victory');
    const finish=Date.now();
    assert.ok(finish-number>2740);
    assert.equal(await a.locator('#modal').isVisible(),false);
    await shot(a,'terminal');
    await a.waitForSelector('#logs');
    const result=Date.now();
    assert.ok(result-finish>2240);
    console.log('Shuffle, number, final board in ms:',number-spin,finish-number,result-finish);
    assert.match(await a.locator('#body').innerText(),/ドパミネーション（27枚）/);
    assert.equal(await a.locator('#count').innerText(),'27');
    await shot(a,'win');
    console.log('27-card win during Dopa draw passed');
    for(const p of [a,b]) {await press(p,'練習に戻る');await p.waitForSelector('#rank[aria-pressed="false"]');}
    nextDeal=[[2,4,6,8,3],[1,2,3,4,5,6,7,8,9,10,11]];
    await paired(a,b);
    for(const i of [0,1,2,3]) await a.locator('#hand button').nth(i).click();
    await a.locator('#play').click();
    await b.waitForSelector('#reveal .gain');
    assert.equal(await b.locator('#timer').textContent(),'');
    assert.ok(await b.isHidden('#time-gauge'));
    assert.equal(await b.locator('#pass').isDisabled(),true);
    await b.waitForSelector('#pass:enabled');
    await b.locator('#timer').filter({hasText:/^15秒$/}).waitFor({timeout:1600});
    assert.ok(await b.isVisible('#time-gauge'));
    await b.locator('#restart').click();await press(b,'降参する');
    for(const p of [a,b]) {await press(p,'練習に戻る');await p.waitForSelector('#rank[aria-pressed="false"]');}
    console.log('Rated clock and controls waited for the reveal');
    nextDeal=[[2,4,5,5,6,9,10,11,12,13,13],[1,3,3,3,4,4,9,10,10,12,13]];
    await paired(a,b);
    await a.locator('#max').click();await a.locator('#play').click();
    await a.waitForSelector('#reveal .success');
    assert.equal(await a.locator('#reveal .digits').textContent(),'24556910111213131');
    assert.equal(await a.locator('#reveal .ace').count(),1);
    assert.equal(await a.locator('#reveal .digits span').evaluateAll(nodes=>new Set(nodes.map(n=>n.offsetTop)).size),1);
    await shot(a,'max-prime');
    await a.waitForSelector('.headline.victory');
    assert.match(await a.locator('.headline.victory').textContent(),/あがり/);
    await shot(a,'zero');
    for(const p of [a,b]) {await press(p,'練習に戻る');await p.waitForSelector('#rank[aria-pressed="false"]');}
    console.log('MAX bonus digit and winning number passed');
    await lobby(a);
    await shot(a,'ranked-lobby');
    await a.locator('#ranking').click();
    await a.waitForSelector('.ranking-row.is-me');
    assert.equal(await a.locator('.ranking-row').count(),6);
    assert.match(await a.locator('.ranking-row.is-me').innerText(),/プレイヤーA/);
    await shot(a,'ranking');
    assert.ok(await a.locator('#modal').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await press(a,'戻る');
    await a.locator('#records').click();
    await a.waitForSelector('.match-row');
    assert.equal(await a.locator('.match-row').count(),4);
    await shot(a,'history');
    await press(a,'戻る');
    await a.locator('#transfer').click();
    await a.locator('#issue').click();
    const secret=await a.locator('#secret').innerText();
    assert.equal(secret.length,34);
    await press(a,'控えました');await close(a);
    const c=await makePage(390,844);
    async function restore(p) {
      await p.locator('#rank').click();await p.locator('#transfer').click();
      await p.locator('#input-code').click(); await p.fill('#restore-code',secret);
      await press(p,'復元する');
    }
    await restore(c);
    await c.waitForSelector('#records');
    assert.equal(await c.inputValue('#name'),'プレイヤーA');
    await c.locator('#records').click();
    await c.waitForSelector('.match-row');
    assert.equal(await c.locator('.match-row').count(),4);
    await c.close();
    await a.context().clearCookies();
    await a.reload();await a.waitForSelector('#rate:not(:empty)');
    await restore(a);await a.waitForSelector('#records');await close(a);
    await restore(b);
    await b.waitForSelector('#confirm-switch');await b.check('#confirm-switch');
    await press(b,'復元する');
    await b.waitForSelector('#records');
    assert.equal(await b.inputValue('#name'),'プレイヤーA');
    console.log('Persistent history, recovery on second browser and after cookie loss, account switching passed');
    nextDeal=[[2,3],[1,2,3,4,5,6,7,8,9,10,11]];
    const finishCpu=async()=>{
      await a.waitForSelector('#rank[aria-pressed="true"]',{timeout:15000});
      assert.equal(await a.locator('#op-type').innerText(),'CPU');
      await a.locator('#split button').first().click();
      await a.locator('#play').click();
      await a.waitForSelector('#logs');
      assert.match(await a.locator('#body').innerText(),/あがり（0枚）/);
    };
    // A and B now use the same account. Even two open lobbies count as one.
    await enterBoth(a,b,1);
    const immediate=await join(a,'テスト');
    assert.equal(immediate.status,'playing');
    assert.ok(immediate.match.opponent.cpu);
    await finishCpu();
    await b.close();
    await press(a,'次のレート戦');
    const guest=await makePage();
    await enterBoth(a,guest);
    await guest.locator('#transfer').click();
    await guest.waitForSelector('#issue');
    const start=Date.now();
    const waiting=await join(a,'テスト');
    assert.equal(waiting.status,'waiting');
    assert.equal(waiting.waitMs,10000);
    await a.waitForSelector('#seconds');
    await a.waitForSelector('#rank[aria-pressed="true"]',{timeout:15000});
    assert.ok(Date.now()-start>=9800,'CPU joined before the 10-second waiting period finished');
    await count(a,2); // The other player kept the transfer dialog open.
    await finishCpu();
    console.log('Ranking, unique player count, immediate CPU, 10-second fallback and zero-card win passed');
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
    for(const file of ['ratings.json','ratings.json.tmp','dopa.sqlite','dopa.sqlite-wal','dopa.sqlite-shm']) fs.rmSync(path.join(temp,file),{force:true});
    fs.rmdirSync(temp);
  }
})().catch(e=>{console.error(e);process.exitCode=1});

