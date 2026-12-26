import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { DATABASE } from '../accounts.mjs';
import { buildPage } from '../build.mjs';
import { createGame } from '../public/engine.mjs';
import { createDopaServer } from '../server.mjs';

// Exercise both sides of the threshold, including repeated results. No random
// distribution assertion: even a long run of one starter is possible in play.
const deals = [[0.499999, 0], [0.125, 0], [0.5, 1], [0.875, 1], [0.25, 0]];

test('same shuffled deck can start from either seat', () => {
  const deal = value => {
    let shuffles = 53;
    return createGame(() => shuffles-- > 0 ? 0.25 : value);
  };
  const reference = deal(0);
  for (const [value, seat] of deals) {
    const game = deal(value);
    assert.equal(game.turnNo, 1);
    assert.equal(game.turn, seat);
    assert.deepEqual(game.hands, reference.hands);
    assert.deepEqual(game.deck, reference.deck);
  }
});

test('practice restarts show the chosen starter and only enable actions on a human opening', () => {
  // Run the real offline client with only its display targets. Timers stay
  // paused so a CPU opener cannot finish before the first frame is inspected.
  const noop = () => {};
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      children: [], dataset: {}, classList: {toggle:noop}, style:{setProperty:noop},
      replaceChildren:noop, setAttribute:noop,
    });
    return elements.get(id);
  }
  const context = createContext({
    location:{protocol:'file:'}, Math:Object.create(Math),
    document:{getElementById:element, querySelector:element, querySelectorAll:() => [],
      documentElement:element('html'), body:element('body')},
    window:{addEventListener:noop}, matchMedia:() => ({addEventListener:noop, matches:false}),
    clearTimeout:noop, setTimeout:noop, clearInterval:noop, setInterval:noop, cancelAnimationFrame:noop,
  });
  const script = buildPage().match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  for (const [i,[value,seat]] of deals.entries()) {
    context.Math.random = () => value;
    runInContext(i === 0 ? script : 'startPractice()', context);
    assert.equal(element('position').textContent, seat === 0 ? '先手' : '後手');
    assert.match(element('field').innerHTML, seat === 0 ? /あなたの番/ : /CPUの番/);
    assert.equal(element('pass').disabled, seat !== 0);
    assert.equal(element('draw').disabled, seat !== 0);
    assert.equal(element('turn').textContent, 'TURN 01');
  }
});

test('ranked CPU matches keep the opening seat separate from the current turn', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dopa-first-turn-'));
  let time = 0, value = 0, cookie = '';
  const server = createDopaServer({dataDir, now:() => time, rng:() => value, fixedCpuRatings:{}});
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    server.close();
    await once(server,'close');
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const file = join(dataDir, DATABASE + suffix);
      if (existsSync(file)) unlinkSync(file);
    }
    rmdirSync(dataDir);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(path, body) {
    const response = await fetch(origin + '/api/' + path, {
      headers:{origin, cookie, 'content-type':'application/json'},
      method:body ? 'POST' : 'GET', body:JSON.stringify(body),
    });
    const token = response.headers.get('set-cookie');
    if (token) cookie = token.split(';')[0];
    const state = await response.json();
    assert.equal(response.status,200,state.error);
    return state;
  }
  for (const [roll,seat] of deals) {
    value = roll;
    let state = await api('join',{name:'手番テスト',tab:'first-turn-test'});
    if (state.status === 'waiting') {
      time += state.waitMs;
      state = await api('state');
    }
    assert.equal(state.status,'playing');
    const m = state.match;
    assert.ok(m.opponent.cpu);
    assert.equal(m.seat,0);
    assert.equal(m.first,seat);
    assert.equal(m.turn,seat);
    assert.equal(m.turnNo,1);
    assert.deepEqual(m.next,[]);
    // Expiry is checked before CPU execution when the test clock jumps.
    time += m.remainingMs;
    const next = (await api('state')).match;
    assert.equal(next.first,seat);
    assert.equal(next.turn,1-seat);
    assert.equal(next.last.player,seat);
    assert.equal(next.next.length,4);
    await api('resign',{gameId:m.gameId});
    await api('leave',{});
  }
});
