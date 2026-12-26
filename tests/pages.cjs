// Optional Chrome E2E. The cover and API use two different loopback sites.
// All accounts, sessions and matches live in a throwaway database.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const path = require('node:path');

const docs = path.resolve(__dirname, '../docs');
const production = new URL(JSON.parse(fs.readFileSync(path.join(docs,'online.json'),'utf8')).url).href;
const mime = { '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript' };

async function listen(server, host) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://' + host + ':' + server.address().port;
}

function serveDocs(api) {
  const play = fs.readFileSync(path.join(docs, 'play.html'), 'utf8');
  assert.ok(play.includes(production), 'Expected the generated play.html to contain the API origin');
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/favicon.ico') return res.writeHead(204).end();
    const file = /^\/dopa\/([\w.-]*)$/.exec(pathname)?.[1] ?? '';
    const name = pathname === '/dopa/' ? 'index.html' : file;
    const type = mime[path.extname(name)];
    const source = path.join(docs, name);
    if (!type || !fs.existsSync(source)) return res.writeHead(404).end();
    const content = name === 'play.html' ? play.replaceAll(production, api() + '/') :
      name === 'online.json' ? JSON.stringify({url:api()+'/'}) : fs.readFileSync(source);
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(content);
  });
}

const wait = (surface, selector) => surface.locator(selector).first().waitFor({ state: 'visible' });
const count = (surface, n, id = '#online-count') => surface.locator(id)
  .filter({hasText:new RegExp('^'+n+'$')}).waitFor({state:'attached',timeout:18000});
const press = (surface, name) => surface.getByRole('button', { name, exact: true }).click();
const frame = page => page.frameLocator('iframe#game');
const playing = '#rank[aria-pressed="true"]';

async function openGame(page, choice, ready) {
  const url = page.url();
  await page.locator(choice).click();
  const game = frame(page);
  await wait(game, ready);
  assert.equal(page.url(), url);
  assert.equal(page.context().pages().length, 1);
  assert.equal(await game.locator('[download]').count(), 0);
  return game;
}

async function reopen(page, ready) {
  const url = page.url();
  await page.reload();
  await wait(page, 'iframe#game:visible, #online:visible');
  if (!(await page.locator('iframe#game').isVisible())) await page.locator('#online').click();
  await wait(frame(page), ready);
  assert.equal(page.url(), url);
}

async function pair(a, b, left, right, players = 2) {
  await a.locator('#name').fill(left);
  await b.locator('#name').fill(right);
  await Promise.all([count(a,players,'#lobby-count'),count(b,players,'#lobby-count')]);
  await press(a, '対戦相手を探す');
  await wait(a, '#seconds');
  await press(b, '対戦相手を探す');
  await Promise.all([wait(a, playing), wait(b, playing)]);
  assert.equal(await a.locator('#op-name').innerText(), right);
  assert.equal(await b.locator('#op-name').innerText(), left);
  assert.equal(await b.locator('#op-type').innerText(), '対人');
  await wait(a,'#pass:enabled');
}

async function finish(winner, loser) {
  await loser.locator('#restart').click();
  await press(loser, '降参する');
  for (const p of [winner, loser]) {
    await wait(p, '#logs');
    await press(p, '次のレート戦');
    await wait(p, '#name');
  }
}

async function history(surface, expected, name) {
  await surface.locator('#records').click();
  await wait(surface, '.match-row');
  assert.equal(await surface.locator('.match-row').count(), expected);
  assert.ok((await surface.locator('.match-row').first().innerText()).includes(name));
  await press(surface, '戻る');
}

(async () => {
  const { createDopaServer } = await import('../server.mjs');
  let api, apiOrigin, browser;
  const pages = serveDocs(() => apiOrigin);
  const dataDir = fs.mkdtempSync(path.join(tmpdir(), 'dopa-pages-'));
  const errors = [];
  try {
    const pagesOrigin = await listen(pages, 'localhost');
    const home = pagesOrigin + '/dopa/';
    api = createDopaServer({ dataDir, pagesOrigin, rng: () => 0 });
    apiOrigin = await listen(api, '127.0.0.1');
    let crossSite = 0, cookieFlow = 0, fallback = 0, partitioned = 0;
    api.prependListener('request', req => {
      if (!req.url.startsWith('/api/') || req.method === 'OPTIONS') return;
      const cookies = req.headers.cookie || '';
      if (req.headers.origin === pagesOrigin) {
        ++crossSite;
        if (req.headers['x-dopa-session']) {
          ++fallback;
          if (cookies) errors.push('Tab authentication unexpectedly sent a cookie');
        }
        // Make the partitioned cookie fail to round-trip for the mobile profiles,
        // even if this local Chrome version supports it on loopback.
        if (req.headers['user-agent'] === 'DopaTest-NoCookies') delete req.headers.cookie;
        else if (cookies.includes('__Host-dopa_pages=')) ++partitioned;
      } else if (cookies.includes('dopa_session=')) ++cookieFlow;
    });

    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ||
      (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined) });
    async function newPage(href = home, width = 1280) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block',
        userAgent: width === 390 ? 'DopaTest-NoCookies' : undefined });
      // Block the real service even when the generated URL or navigation regresses.
      await context.route(url => ![apiOrigin, pagesOrigin].includes(url.origin), route => {
        errors.push('Blocked an unexpected external request');
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      // Keep the practice UI interactive until the player opens a dialog.
      await page.addInitScript(() => {
        const random = Math.random;
        let initial = 54;
        Math.random = () => {
          if (--initial === 0) Math.random = random;
          return random() * 0.5;
        };
      });
      page.on('pageerror', err => errors.push(err.message));
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
      page.on('download', () => errors.push('Unexpected download'));
      await page.goto(href);
      return page;
    }

    const a = await newPage(home, 390);
    await count(a,0);
    assert.equal(await a.locator('[download]').count(), 0);
    assert.doesNotMatch(await a.locator('body').innerText(), /ダウンロード/);
    const practice = await openGame(a, '#practice', '#modal [data-cpu]');
    await count(practice,0);
    assert.equal(await practice.locator('#modal [data-cpu]').count(), 4);
    await practice.locator('[data-cpu="gold"]').click();
    assert.equal(await practice.locator('#op-name').innerText(), 'ドパゴールド');
    await practice.locator('#home').click();
    await wait(a, '#online');
    assert.equal(a.url(), home);
    const legacy = await newPage(home + 'practice.html');
    await wait(frame(legacy), '#modal [data-cpu]');
    assert.equal(new URL(legacy.url()).pathname, '/dopa/');
    await legacy.context().close();
    console.log('Pages cover, CPU practice, home and legacy link passed');

    const b = await newPage();
    const left = await openGame(a, '#online', '#name');
    await count(left,1,'#lobby-count');
    await count(b,1); // The cover observes the first participant without joining.
    const [solo] = await Promise.all([
      a.waitForResponse(r=>r.url()===apiOrigin+'/api/join'&&r.request().method()==='POST'),
      press(left,'対戦相手を探す')
    ]);
    assert.equal((await solo.json()).status, 'playing');
    await wait(left,playing);
    assert.equal(await left.locator('#op-type').innerText(),'CPU');
    await left.locator('#restart').click();
    await press(left,'降参する');
    await wait(left,'#logs');
    await press(left,'次のレート戦');
    console.log('Cover, practice and lobby counts, immediate CPU match passed');
    const right = await openGame(b, '#online', '#name');
    await pair(left, right, 'ページA', 'ページB');
    await left.locator('#draw').click();
    await wait(left, '#draw:disabled');
    await left.locator('#pass').click();
    await wait(right, '#pass:enabled');
    await a.context().clearCookies();
    await reopen(a, playing);
    assert.equal(await left.locator('#count').innerText(), '12');
    assert.equal(await left.locator('#op-name').innerText(), 'ページB');
    await finish(left, right);
    await history(left, 2, 'ページB');
    await left.locator('#ranking').click();
    await wait(left,'.ranking-row.is-me');
    assert.equal(await left.locator('.ranking-row').count(),6);
    assert.ok((await left.locator('.ranking-row.is-me').innerText()).includes('ページA'));
    await press(left,'戻る');
    await reopen(b, '#name');
    assert.equal(await right.locator('#name').inputValue(), 'ページB');
    await history(right, 1, 'ページA');
    console.log('Two Pages profiles played, resumed without cookies and reviewed the result');

    const direct = await newPage(apiOrigin + '/');
    await wait(direct, '#rate:not(:empty)');
    await direct.locator('#rank').click();
    await pair(direct, left, '直通C', 'ページA',3);
    await direct.locator('#pass').click();
    await wait(left, '#pass:enabled');
    await finish(direct, left);
    await history(left, 3, '直通C');
    await direct.locator('#transfer').click();
    await direct.locator('#issue').click();
    const code = await direct.locator('#secret').innerText();
    assert.equal(code.length, 34);
    await press(direct, '控えました');

    const linked = await newPage(home, 390);
    const target = await openGame(linked, '#online', '#name');
    await count(target,4,'#lobby-count');
    await target.locator('#transfer').click();
    await target.locator('#input-code').click();
    await target.locator('#restore-code').fill(code);
    await press(target, '復元する');
    await wait(target, '#records');
    assert.equal(await target.locator('#name').inputValue(), '直通C');
    await count(target,3,'#lobby-count');
    await linked.context().clearCookies();
    await reopen(linked, '#name');
    assert.equal(await target.locator('#name').inputValue(), '直通C');
    await history(target, 1, 'ページA');
    await pair(target, right, '直通C', 'ページB',3);
    await direct.reload();
    await wait(direct, playing);
    assert.equal(await direct.locator('#op-name').innerText(), 'ページB');
    await direct.locator('#pass').click();
    await wait(right, '#pass:enabled');
    await finish(target, right);
    await history(target, 2, 'ページB');
    assert.ok(crossSite > 0 && cookieFlow > 0 && fallback > 0);
    assert.deepEqual(errors, []);
    console.log('Desktop Pages authentication:', partitioned ? 'partitioned cookie' : 'tab session');
    console.log('Direct and Pages cross-play, transfer, persisted identity and original device passed');
  } finally {
    await browser?.close();
    for (const server of [api, pages]) if (server?.listening) {
      server.close();
      await once(server, 'close');
    }
    for (const file of ['dopa.sqlite', 'dopa.sqlite-wal', 'dopa.sqlite-shm', 'dopa.sqlite-journal']) {
      fs.rmSync(path.join(dataDir, file), { force: true });
    }
    fs.rmdirSync(dataDir);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
