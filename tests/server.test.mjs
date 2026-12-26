import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDopaServer } from '../server.mjs';
import { createGame, makeDeck } from '../public/engine.mjs';
import { DATABASE, expectedScore } from '../accounts.mjs';
import { REVEAL_MS } from '../public/timing.mjs';
import { INITIAL_RATINGS } from '../public/cpu-ratings.mjs';

// Use a real HTTP listener and independent browser cookies with a controlled server clock.
async function fixture(t, { legacy, ...options } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dopa-server-test-'));
  if (legacy) writeFileSync(join(dataDir, 'ratings.json'), JSON.stringify(legacy));
  let time = 0, url, server;
  async function stop() {
    if (!server?.listening) return;
    server.close();
    await once(server, 'close');
  }
  async function restart() {
    await stop();
    server = createDopaServer({ dataDir, now: () => time, rng: () => 0, fixedCpuRatings: {}, ...options });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port;
  }
  t.after(async () => {
    await stop();
    for (const name of ['ratings.json', DATABASE, DATABASE+'-shm', DATABASE+'-wal', DATABASE+'-journal']) {
      const path = join(dataDir, name);
      if (existsSync(path)) unlinkSync(path);
    }
    rmdirSync(dataDir);
  });
  await restart();
  function browser(cookie = '') {
    return async function call(path = 'state', data, status = 200) {
      const response = await fetch(url + '/api/' + path, {
        headers: { cookie, origin: url, 'content-type': 'application/json' },
        method: data ? 'POST' : 'GET', body: JSON.stringify(data),
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      if (status !== 200) assert.ok(result.error);
      return result;
    };
  }
  return { a: browser(), b: browser(), browser, restart, stop, dataDir, advance: ms => time += ms, url };
}

function ref(match) {
  return { gameId: match.gameId, version: match.version };
}

const pages = 'https://greenplus.github.io';
test('Pages CORS accepts the official origin only, including preflights and API errors', async t => {
  const {url} = await fixture(t);
  const preflight = origin => fetch(url+'/api/join', {method:'OPTIONS',headers:{
    origin, 'access-control-request-method':'POST','access-control-request-headers':'content-type,x-dopa-session'
  }});
  const ok = await preflight(pages);
  assert.equal(ok.status,204);
  assert.equal(ok.headers.get('access-control-allow-origin'),pages);
  assert.equal(ok.headers.get('access-control-allow-credentials'),'true');
  assert.match(ok.headers.get('access-control-allow-headers'),/X-Dopa-Session/i);
  assert.equal(ok.headers.get('vary'),'Origin');
  assert.equal(ok.headers.get('set-cookie'),null);
  for (const origin of ['null','https://example.org','https://greenplus.github.io.example.org','http://greenplus.github.io']) {
    for (const res of [await preflight(origin),await fetch(url+'/api/state',{headers:{origin}}),
      await fetch(url+'/api/join',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'})]) {
      assert.equal(res.status,403);
      assert.equal(res.headers.get('access-control-allow-origin'),null);
      assert.equal(res.headers.get('set-cookie'),null);
    }
  }
  const err = await fetch(url+'/api/join',{method:'POST',headers:{origin:pages,'content-type':'application/json'},body:'{}'});
  assert.equal(err.status,409);
  assert.equal(err.headers.get('access-control-allow-origin'),pages);
});

test('Pages and direct players share matchmaking, with separate cookie sessions',async t=>{
  const {url,a} = await fixture(t);
  const state = await fetch(url+'/api/state',{headers:{origin:pages}});
  const set = state.headers.get('set-cookie');
  assert.match(set,/^__Host-dopa_pages=[\w-]{43};/);
  for (const attr of ['Secure','Path=/','SameSite=None','Partitioned','HttpOnly']) assert.ok(set.includes(attr));
  assert.equal(state.headers.get('x-dopa-session'),'set');
  const cookie=set.split(';')[0];
  const headers={origin:pages,'content-type':'application/json',cookie};
  const ready=await fetch(url+'/api/state',{headers});
  assert.equal(ready.headers.get('x-dopa-session'),'ready');
  assert.equal(ready.headers.get('set-cookie'),null);
  await a('join',{name:'直通'});
  const joined=await fetch(url+'/api/join',{headers,method:'POST',body:JSON.stringify({name:'公式'})});
  const {match}=await joined.json();
  assert.equal(match.opponent.name,'直通');
  assert.equal((await a()).match.opponent.name,'公式');
  const raw=cookie.split('=')[1];
  for (const h of [{origin:url,cookie:'dopa_session='+raw},{origin:pages,'x-dopa-session':raw}]) {
    const other=await fetch(url+'/api/state',{headers:h});
    assert.equal((await other.json()).status,'idle');
  }
});

test('no-cookie Pages session survives requests, rotates on restore and never echoes a supplied key',async t=>{
  const {url,a}=await fixture(t);
  const call=(token,path='state',body)=>fetch(url+'/api/'+path,{
    headers:{origin:pages,'content-type':'application/json','x-dopa-session':token},
    method:body?'POST':'GET',body:JSON.stringify(body)
  });
  assert.equal((await call('new','join',{})).status,400);
  assert.equal((await call('invalid')).status,400);
  const initial=await call('new');
  const token=initial.headers.get('x-dopa-session');
  assert.match(token,/^[\w-]{43}$/);
  assert.equal(initial.headers.get('set-cookie'),null);
  const joined=await call(token,'join',{name:'タブ'});
  assert.equal(joined.headers.get('x-dopa-session'),null);
  assert.equal((await (await call(token)).json()).me.name,'タブ');
  await call(token,'cancel',{});
  await a('join',{name:'復帰'});
  await a('cancel',{});
  const {code}=await a('code',{});
  const restored=await call(token,'restore',{code,confirm:true});
  const next=restored.headers.get('x-dopa-session');
  assert.match(next,/^[\w-]{43}$/);
  assert.notEqual(token,next);
  assert.equal((await (await call(next)).json()).me.name,'復帰');
  assert.equal((await (await call(token)).json()).me.name,'');
  assert.equal((await a()).me.name,'復帰');
});

test('public assets only, anonymous identity, cancellation and repeat join', async t => {
  const { a, b, advance, url } = await fixture(t);
  assert.match((await fetch(url + '/')).headers.get('content-type'), /text\/html/);
  assert.match((await fetch(url + '/engine.mjs')).headers.get('content-type'), /javascript/);
  assert.equal((await a()).me.rating, 1500);
  const wait = await a('join', { name: 'あ' });
  assert.equal(wait.waitMs, 10000);
  assert.equal((await b()).me.name, '');
  advance(3000);
  assert.equal((await a('join', { name: 'い' })).waitMs, 7000);
  assert.equal((await a('cancel', {})).status, 'idle');
  advance(20000);
  assert.equal((await a()).me.name, 'あ');
  assert.equal((await a()).status, 'idle');
  for (const path of ['/server.mjs', '/data/ratings.json', '/..%2Fserver.mjs']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
});

test('human match: server checks turn, physical cards and version, draw cannot extend 15s', async t => {
  const { a, b, advance } = await fixture(t);
  await a('join', { name: '先' });
  advance(9999);
  const rival = await b('join', { name: '後' });
  const { match: first } = await a();
  assert.equal(rival.match.gameId, first.gameId);
  assert.equal(rival.match.opponent.cpu, null);
  assert.equal(first.opponent.name, '後');
  assert.equal(first.seat, 0);
  assert.equal(first.turn, 0);
  assert.deepEqual(first.next, []);
  assert.deepEqual(rival.match.next, []);
  assert.equal(first.hand.length, 11);
  assert.equal(first.deckCount, 32);
  assert.equal(first.remainingMs, 15000);
  for (const key of ['deck', 'hands', 'reserve']) assert.ok(!(key in first));
  await b('action', { ...ref(first), type: 'pass' }, 409);
  await a('action', { ...ref(first), type: 'play', ids: [rival.match.hand[0].id] }, 400);
  await a('action', { ...ref(first), type: 'play', ids: [first.hand[0].id, first.hand[0].id] }, 400);
  await a('leave', {}, 409);
  advance(14900);
  const draw = await a('action', { ...ref(first), type: 'draw' });
  assert.equal(draw.match.remainingMs, 100);
  assert.equal(draw.match.last.draws.length, 1);
  assert.equal(draw.match.hand.length, 12);
  assert.deepEqual(draw.match.next, []);
  const view = (await b()).match;
  assert.equal(view.last.drawCount, 1);
  assert.deepEqual(view.last.draws, []);
  assert.deepEqual(view.events[0].draws, []);
  await a('action', { ...ref(first), type: 'pass' }, 409);
  await a('action', { ...ref(draw.match), type: 'draw' }, 400);
  advance(100);
  await a('action', { ...ref(draw.match), type: 'pass' }, 409);
  const after = (await b()).match;
  assert.equal(after.turn, 1);
  assert.equal(after.remainingMs, 15000);
  assert.equal(after.last.timeout, true);
  assert.equal(after.next.length, 4);
  assert.deepEqual(after.events.map(e => e.type), ['draw', 'pass']);
  let m = after;
  for (let i = 0; i < 11; ++i) m = (await (m.turn ? b : a)('action', { ...ref(m), type: 'pass' })).match;
  assert.deepEqual(m.events.map(e => e.seq), [4,5,6,7,8,9,10,11,12,13]);
});

test('MAX uses the engine, preserves own trials and redacts opponent draws and trials', async t => {
  const { a, b } = await fixture(t);
  await a('join', { name: 'A' });
  await b('join', { name: 'B' });
  const { match } = await a();
  const own = await a('action', { ...ref(match), type: 'play', ids: match.hand.map(c => c.id) });
  const other = await b();
  assert.ok(own.match.last.max);
  assert.ok(own.match.last.trials.length);
  assert.equal(other.match.last.number, own.match.last.number);
  assert.equal(other.match.last.trials, undefined);
  assert.equal(other.match.last.drawCount, own.match.last.draws.length);
  assert.deepEqual(other.match.last.draws, []);
});

test('resign settles exactly once and both ratings survive server restart', async t => {
  const { a, b, restart } = await fixture(t);
  await a('join', { name: 'A' });
  const { match } = await b('join', { name: 'B' });
  const result = await b('resign', ref(match));
  assert.equal(result.status, 'finished');
  assert.equal(result.match.reason, 'resign');
  assert.equal(result.match.delta, -8);
  assert.equal(result.me.rating, 1492);
  await b('resign', ref(match), 409);
  assert.equal((await b('leave', {})).status, 'idle');
  await b('join', { name: 'C' });
  const won = await a();
  assert.equal(won.match.delta, 8);
  assert.equal(won.match.opponent.name, 'B');
  assert.equal(won.me.wins, 1);
  await restart();
  assert.deepEqual((await a()).me, { name: 'A', rating: 1508, wins: 1, losses: 0, hasCode: false });
  assert.deepEqual((await b()).me, { name: 'C', rating: 1492, wins: 0, losses: 1, hasCode: false });
});

test('reconnecting preserves the match and 60s continuous absence forfeits', async t => {
  const { a, b, advance } = await fixture(t);
  await a('join', {});
  const { match } = await b('join', {});
  advance(40000);
  assert.equal((await b()).match.gameId, match.gameId);
  assert.equal((await a()).status, 'playing');
  advance(59999);
  assert.equal((await b()).status, 'playing');
  advance(1);
  const result = await b();
  assert.equal(result.match.reason, 'disconnect');
  assert.equal(result.match.winner, 1);
  assert.equal((await a()).me.losses, 1);
});

test('10s CPU fallback plays on the server, wins at zero cards and earns Elo', async t => {
  const { a, advance, restart } = await fixture(t, {
    fixedCpuRatings: { balanced: 500, strategic: 500, gold: 500 },
    gameFactory: rng => {
      const game = createGame(rng);
      const deck = makeDeck();
      game.hands = [deck.splice(2, 11), [deck.splice(1, 1)[0]]];
      game.deck = deck;
      game.turn = 1;
      return game;
    },
  });
  await a('join', {});
  advance(9999);
  assert.equal((await a()).waitMs, 1);
  advance(1);
  const { match } = await a();
  assert.equal(match.opponent.cpu, 'max');
  assert.equal(match.remainingMs, 15000);
  advance(1000);
  const result = await a();
  assert.equal(result.match.last.number, '2');
  assert.equal(result.match.winner, 1);
  assert.equal(result.match.opponentCount, 0);
  assert.equal(result.match.reason, null);
  const expected = expectedScore(1500, INITIAL_RATINGS.max);
  assert.equal(result.me.rating, 1500 + Math.round(-16 * expected));
  assert.equal(result.cpus.max, Math.round(INITIAL_RATINGS.max + 2 * expected));
  await restart();
  assert.equal((await a()).cpus.max, result.cpus.max);
});

test('fallback chooses nearest CPU and honors per-profile fixed ratings', async t => {
  const { a, advance } = await fixture(t, {
    fixedCpuRatings: { max: 1300, balanced: 1750, strategic: 1510, gold: 1900 },
  });
  await a('join', {});
  advance(10000);
  const { match } = await a();
  assert.equal(match.opponent.cpu, 'strategic');
  const result = await a('resign', ref(match));
  assert.equal(result.cpus.strategic, 1510);
  assert.equal(result.me.rating, 1492);
});

test('a human reaching 27 before the turn deadline settles immediately on draw', async t => {
  const { a, b, advance } = await fixture(t, {
    gameFactory: rng => {
      const game = createGame(rng);
      game.hands[0].push(...game.deck.splice(0, 15));
      return game;
    },
  });
  await a('join', {});
  const { match } = await b('join', {});
  advance(14999);
  const winner = await a('action', { ...ref(match), type: 'draw' });
  assert.equal(winner.match.hand.length, 27);
  assert.equal(winner.status, 'finished');
  assert.equal(winner.match.delta, 8);
  assert.equal(winner.match.remainingMs, 0);
  advance(15000);
  const loser = await b();
  assert.equal(loser.match.opponentCount, 27);
  assert.equal(loser.match.last.type, 'draw');
  assert.deepEqual(loser.match.last.draws, []);
  assert.equal(loser.me.losses, 1);
});

test('health check does not issue cookies and history contains no account identifiers', async t => {
  const { a, url } = await fixture(t);
  const health = await fetch(url + '/api/health');
  assert.equal(health.headers.get('set-cookie'), null);
  assert.deepEqual(await health.json(), { ok: true });
  assert.deepEqual(await a('history?page=2'), { items: [], page: 1, total: 0, pages: 1 });
});

test('a reusable code binds several devices to a single account and live game', async t => {
  const { a, b, browser, restart, dataDir, stop } = await fixture(t);
  const c = browser(), d = browser(), e = browser();
  const { code } = await a('code', {});
  assert.match(code, /^([A-Z2-9]{4}-){6}[A-Z2-9]{4}$/);
  assert.equal((await a()).me.hasCode, true);
  await a('join', { name: 'A' });
  await a('code', {}, 409);
  await a('restore', { code, confirm: true }, 409);
  assert.equal((await c('restore', { code: code.toLowerCase().replaceAll('-', ' ') })).status, 'waiting');
  assert.equal((await c('join', {})).status, 'waiting');
  const { match } = await b('join', { name: 'B' });
  const restored = await d('restore', { code });
  assert.equal(restored.match.gameId, match.gameId);
  assert.equal(restored.match.seat, 0);
  await d('code', {}, 409);
  await d('restore', { code, confirm: true }, 409);
  assert.equal((await c('join', {})).match.gameId, match.gameId);
  await a('action', { ...ref(match), type:'draw' });
  await d('action', { ...ref(match), type:'draw' }, 409);
  assert.equal((await c()).match.drawn, true);
  await b('resign', ref(match));
  assert.equal((await d()).me.wins, 1);
  await c('leave', {});
  assert.equal((await a()).status, 'idle');
  const second = (await d('code', {})).code;
  assert.notEqual(code, second);
  await e('restore', { code }, 400);
  await restart();
  assert.equal((await e('restore', { code: second })).me.rating, 1508);
  assert.equal((await a()).me.rating, 1508);
  assert.equal((await d('history')).total, 1);
  await stop();
  const bytes = readFileSync(join(dataDir, DATABASE));
  for (const secret of [code, second]) {
    assert.ok(!bytes.includes(secret));
    assert.ok(!bytes.includes(secret.replaceAll('-', '')));
  }
});

test('switching an existing account requires confirmation and never merges scores', async t => {
  const { a, b } = await fixture(t);
  const first = await a('code', {}), other = await b('code', {});
  await a('join', { name: 'A' });
  const { match } = await b('join', { name: 'B' });
  await b('resign', ref(match));
  await b('restore', { ...first, confirm: false }, 409);
  assert.equal((await b()).me.rating, 1492);
  const replaced = await b('restore', { ...first, confirm: true });
  assert.equal(replaced.me.name, 'A');
  assert.equal(replaced.me.rating, 1508);
  assert.equal(replaced.me.losses, 0);
  const original = await b('restore', { ...other, confirm: true });
  assert.equal(original.me.name, 'B');
  assert.equal(original.me.rating, 1492);
});

test('failed restore attempts are throttled until the window expires', async t => {
  const { a, b, advance } = await fixture(t);
  const valid = await a('code', {});
  for (let i = 0; i < 6; ++i) await b('restore', { code: 'invalid' }, 400);
  await b('restore', valid, 429);
  advance(60000);
  assert.equal((await b('restore', valid)).me.hasCode, true);
});

test('ratings.json imports old cookies and records once, dropping only obsolete CPU values', async t => {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  const player = { name: 'いつもの人', rating: 1590, wins: 42, losses: 30 };
  const legacy = { players: { [hash]: player }, cpus: { max: 3141 } };
  const { browser, restart, dataDir } = await fixture(t, { legacy });
  const old = browser('dopa_session=' + token);
  assert.deepEqual((await old()).me, { ...player, hasCode: false });
  assert.deepEqual((await old()).cpus, Object.fromEntries(Object.entries(INITIAL_RATINGS).map(([key,n]) => [key,Math.round(n)])));
  assert.equal((await old('history')).total, 0);
  await old('join', { name: '新しい名前' });
  await old('cancel', {});
  await restart();
  assert.equal((await old()).me.name, '新しい名前');
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'ratings.json'), 'utf8')), legacy);
});

test('bad legacy input fails safely instead of resetting a rating', async t => {
  await assert.rejects(fixture(t, { legacy: { players: { unknown: {} } } }), /移行を中断/);
});

test('paginated results keep event dates, original opponents and first seat across restarts', async t => {
  const { a, b, advance, restart } = await fixture(t);
  for (let i = 0; i < 12; ++i) {
    advance(1000);
    await a('join', { name: 'A' });
    const { match } = await b('join', { name: 'B' + i });
    assert.equal(match.first, 0);
    await b('resign', ref(match));
    await a('leave', {});
    await b('leave', {});
  }
  await restart();
  const latest = await a('history');
  assert.equal(latest.total, 12);
  assert.equal(latest.pages, 2);
  assert.equal(latest.items.length, 10);
  assert.equal(latest.items[0].opponent, 'B11');
  const oldest = await a('history?page=2');
  assert.equal(oldest.items.length, 2);
  assert.deepEqual(oldest.items[1], {
    date: new Date(1000).toISOString(), opponent: 'B0', cpu: null, first: true, won: true,
    reason: 'resign', before: 1500, after: 1508, opponentBefore: 1500, opponentAfter: 1492,
  });
  const theirs = (await b('history?page=2')).items[1];
  assert.equal(theirs.opponent, 'A');
  assert.equal(theirs.first, false);
  assert.equal(theirs.won, false);
  assert.equal(theirs.after, 1492);
});

function missedChallenge(match) {
  const ids = [2,4,6,8].map(rank => match.hand.find(c => c.rank === rank).id);
  return { ...ref(match), type: 'play', ids };
}

test('a failed challenge pauses both clients before the full new 15 seconds', async t => {
  const { a, b, advance } = await fixture(t);
  await a('join', {});
  await b('join', {});
  const play = missedChallenge((await a()).match);
  const { match } = await a('action', play);
  assert.equal(match.last.type, 'penalty');
  assert.equal(match.pauseMs, REVEAL_MS);
  assert.equal(match.remainingMs, 15000);
  advance(REVEAL_MS - 1);
  assert.equal((await b()).match.pauseMs, 1);
  await b('action', { ...ref(match), type: 'pass' }, 409);
  advance(1);
  assert.equal((await b()).match.remainingMs, 15000);
  advance(14999);
  assert.equal((await b()).match.remainingMs, 1);
  advance(1);
  assert.ok((await b()).match.last.timeout);
});

test('CPU also waits until after the shared challenge reveal', async t => {
  const { a, advance } = await fixture(t);
  await a('join', {});
  advance(10000);
  const { match } = await a('action', missedChallenge((await a()).match));
  advance(REVEAL_MS + 999);
  assert.equal((await a()).match.version, match.version);
  advance(1);
  assert.equal((await a()).match.version, match.version + 1);
});

test('CPU ratings retain fractional K=2 updates and review uses only human-vs-CPU results', async t => {
  const { a, b, dataDir, advance, restart } = await fixture(t, {
    fixedCpuRatings: { balanced: 500, strategic: 500, gold: 500 },
    gameFactory: rng => {
      const game = createGame(rng);
      game.hands[0].push(...game.deck.splice(0, 15));
      return game;
    },
  });
  const db = new DatabaseSync(join(dataDir, DATABASE));
  try {
    const { adjust, review } = await import('../scripts/cpu-review.mjs');
    adjust(db, 'max', 1510);
    assert.throws(() => adjust(db, 'max', 1530, { max: 1510 }), /固定中/);
    assert.equal((await a()).cpus.max, 1510);
    await a('join', {});
    advance(10000);
    const { match } = await a();
    await a('resign', ref(match));
    const precise = 1510 + 2 * expectedScore(1500, 1510);
    const rating = () => db.prepare("SELECT rating FROM cpus WHERE key='max'").get().rating;
    assert.equal(rating(), precise);
    assert.notEqual(precise, Math.round(precise));
    await restart();
    assert.equal(rating(), precise);
    await a('join', {});
    advance(10000);
    const win = await a('action', { ...ref((await a()).match), type: 'draw' });
    assert.equal(win.match.winner, 0);
    assert.equal((await a('history')).items[0].reason, '27');
    await a('leave', {});
    await a('join', {});
    const pvp = await b('join', {});
    await b('resign', ref(pvp.match));
    const cpu = review(db).find(r => r.key === 'max');
    assert.equal(cpu.games, 2);
    assert.equal(cpu.wins, 1);
    assert.equal(cpu.candidate, 1496);
    assert.equal(cpu.resign, 1);
    assert.equal(review(db, 11000).find(r => r.key === 'max').games, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM cpu_adjustments').get().n, 1);
  } finally {
    db.close();
  }
});

test('review CLI reads and updates only the selected data folder', async t => {
  const { a, dataDir, restart } = await fixture(t);
  const run = (...args) => execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/cpu-review.mjs'), ...args], {
    env: { ...process.env, DOPA_DATA_DIR: dataDir, DOPA_FIXED_CPU_RATINGS: '{}' },
    encoding: 'utf8', windowsHide: true,
  });
  const before = JSON.parse(run('--json', '--since', '2026-12-01'));
  assert.equal(before.find(row => row.key === 'gold').games, 0);
  assert.equal(before.find(row => row.key === 'gold').candidate, null);
  run('--set', 'gold', '1589');
  assert.equal((await a()).cpus.gold, 1589);
  await restart();
  assert.equal((await a()).cpus.gold, 1589);
  assert.equal((await a()).cpus.max, Math.round(INITIAL_RATINGS.max));
});
