// Run with Playwright and local Chrome. All requests, including the rating
// service, are fulfilled in memory. Use the real unbundled game and styles.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../public');
const viewports = [
  [1024,620], [1024,640], [1024,680], [1080,695], [1180,700], [1194,740], [1366,880],
  [768,920], [810,1000], [834,1112], [1024,1250],
];

function inspect() {
  const q = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const rect = element => (typeof element === 'string' ? q(element) : element).getBoundingClientRect();
  const issues = [];
  const check = (ok, detail) => { if (!ok) issues.push(detail); };
  function separate(a, b) {
    const first = rect(a), second = rect(b);
    check(first.right <= second.left + .5 || second.right <= first.left + .5 ||
          first.bottom <= second.top + .5 || second.bottom <= first.top + .5,
          'overlap ' + a + ' / ' + b);
  }
  const hand = all('#hand .pc');
  const rows = new Set(hand.map(c => c.offsetTop)).size;
  const card = rect(hand[0]);
  const bottom = Math.ceil(rect('.assist').bottom);
  check(document.documentElement.scrollWidth <= innerWidth, 'horizontal overflow');
  check(bottom <= innerHeight, 'assist bottom ' + bottom);
  check(card.width >= 44 && card.height >= 44, 'small hand targets');
  check(rows <= (innerWidth < innerHeight ? 3 : 2), 'excess hand rows ' + rows);
  for (const el of all('.actions button,.suggestions button')) {
    check(rect(el).height >= 44, 'small action ' + (el.id || el.dataset.suggest));
  }
  for (const node of all('#hand .pc,#selection .pc,.suggestions button,.actions button,#history,#restart')) {
    const r = rect(node);
    check(r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, 'offscreen ' + node.parentElement.id);
    check(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.pc,button') === node,
      'target covered ' + (node.id || node.parentElement.id));
  }
  for (const el of all('#next,#rank,.suggestions button,.actions button,#preview,.top-in')) {
    check(el.scrollWidth <= el.clientWidth + 1, 'text clipped ' + (el.id || el.className));
  }
  for (const pair of [
    ['.top h1','.modes'], ['.modes','.settings'], ['.op-info','#backs'], ['#backs','.next'],
    ['#time-gauge','.next'], ['#time-gauge','#backs'], ['#timer','#field'],
    ['#turn','#timer'], ['.turn-info','#history'], ['#history','#tray'], ['#history','#field'],
    ['#restart','#field'], ['#field','#tray'], ['#meter','.you'], ['#hand','.actions'],
    ['.op-info','.turn-info'], ['.next','#restart'], ['#selection','#preview'], ['#preview','#clear'],
  ]) if (pair.every(s => rect(s).width)) separate(...pair);
  check(q('#timer').textContent.length > 0, 'timer missing');
  check(rect('#time-gauge').width > 0, 'gauge missing');
  check(q('#online-count').textContent==='1' && rect('#online-count').width, 'online count missing');
  return {issues:[...new Set(issues)], rows, card:Math.floor(card.width), bottom};
}

(async () => {
  const {makeDeck} = await import('../public/engine.mjs');
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH ||
    (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined)});
  const page = await browser.newPage({hasTouch:true, reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.setDefaultTimeout(5000);
  const base = 'http://127.0.0.1/dopa/';
  let match;
  await page.route('**/*', async route => {
    const resource = route.request().url().split('?')[0];
    const name = resource.slice(base.length);
    if (resource === base + 'api/presence') return route.fulfill({json:{online:1}});
    if (resource === base + 'api/state') {
      return route.fulfill({
        headers:{'X-Dopa-Session':'ready'},
        json:{status:'playing', me:{name:'素数大富豪プレイヤー', rating:1524}, match, online:1},
      });
    }
    if (resource === base + 'play.html') {
      const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
        .replace('<html lang="ja">', '<html lang="ja" data-server="' + base + '">');
      return route.fulfill({contentType:'text/html; charset=utf-8', body:html});
    }
    if (resource.startsWith(base) && /^[\w-]+\.(mjs|css|svg)$/.test(name)) {
      const contentType = {mjs:'text/javascript', css:'text/css', svg:'image/svg+xml'}[name.split('.')[1]];
      return route.fulfill({path:path.join(root, name), contentType});
    }
    errors.push('Unexpected request ' + resource);
    return route.abort();
  });
  try {
    const cases = [[11],[13],[18],[24],[26],[26,'bonus'],[26,'reply']];
    let total = 0;
    for (const [n, variant] of cases) {
      const ranks = variant === 'bonus' ? [2,4,5,6,8,10,12] : [2,3,5,7,11,13,0];
      const eligible = makeDeck().filter(c => ranks.includes(c.rank));
      if (variant === 'bonus') eligible.sort((a,b) => a.rank - b.rank);
      const hand = eligible.slice(0,n);
      const rest = makeDeck().filter(c => !hand.some(h => h.id === c.id));
      const field = variant === 'reply' ? {cards:[rest[0], rest.find(c=>c.rank===9)], number:'19', assigned:[]} : null;
      match = {hand, seat:0, turn:0, turnNo:23, drawn:false, field, first:1, gameId:'tablet',
        opponentCount:15, opponent:{name:'ドパゴールド', cpu:'gold', rating:1615},
        next:rest.slice(-4), deckCount:rest.length - 15 - (field?.cards.length || 0), failures:[2,1],
        winner:null, remainingMs:15000, pauseMs:0, version:1, events:[], last:null};
      await page.goto(base + 'play.html?mode=rank');
      await page.waitForSelector('#rank[aria-pressed="true"]');
      assert.equal(await page.locator('#hand .pc').count(), n);
      if (!variant) assert.equal(await page.locator('.suggestions button').count(), 6);
      if (variant === 'bonus') assert.equal(await page.locator('.suggestions .rec').count(), 1);
      for (const [w,h] of viewports) {
        await page.setViewportSize({width:w, height:h});
        await page.evaluate(() => {
          if (!document.getElementById('clear').hidden) document.getElementById('clear').click();
          window.scrollTo(0,0);
        });
        const plain = await page.evaluate(inspect);
        await page.evaluate(reply => {
          if (reply) {
            for (const btn of document.querySelectorAll('#hand button')) btn.click();
          } else document.getElementById('max').click();
        }, Boolean(field));
        const max = await page.evaluate(inspect);
        assert.equal(await page.locator('#selection button').count(), n);
        if (variant === 'bonus') assert.equal(await page.locator('#selection .virtual').count(), 2);
        if (!variant && n === 26 && ((w === 1024 && h === 640) || w === 768)) {
          await page.locator('#clear').tap();
          await page.locator('#big button').first().tap();
          assert.ok(await page.locator('#selection button').count());
          await page.locator('#max').tap();
          await page.locator('#hand button').last().tap();
          assert.equal(await page.locator('#selection button').count(), n - 1);
        }
        const key = [w+'x'+h, n,variant || 'standard'].join(' ');
        if (process.env.TABLET_DEBUG) console.log(key, plain.rows, plain.card, plain.bottom, max.bottom);
        for (const issue of new Set([...plain.issues,...max.issues])) errors.push(key + ' ' + issue);
        total += 2;
      }
    }
    assert.deepEqual(errors, []);
    console.log(total + ' tablet layouts passed: hand targets, timer, actions, MAX and assists');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
