import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CPU_NAMES } from '../public/assist.mjs';
import { INITIAL_RATINGS } from '../public/cpu-ratings.mjs';
import { CPUS, PAIRS, fitRatings, opening, playDeal, roundRatings, stream, viewFor } from '../scripts/selfplay.mjs';

test('each opening is reproducible with independent decision, shuffle, deal and first-seat streams', () => {
  const seed = 'test/dopa-1';
  assert.deepEqual(opening(seed), opening(seed));
  assert.notDeepEqual(opening(seed).deck, opening('test/dopa-2').deck);
  const labels = ['deal', 'first', 'hnp', 'seat0', 'seat1'];
  assert.equal(new Set(labels.map(label => stream(seed, label)())).size, labels.length);
  const cpu = stream(seed, 'seat0');
  const hnp = stream(seed, 'hnp');
  for (let i = 0; i < 100; ++i) cpu();
  assert.equal(hnp(), stream(seed, 'hnp')());
});

test('both seats see only their hand and the permitted NEXT preview', () => {
  const game = opening('test/no-hidden-data');
  for (const seat of [0, 1]) {
    game.turn = seat;
    game.turnNo = 1;
    const first = viewFor(game);
    assert.deepEqual(first.next, []);
    assert.ok(!('hands' in first || 'deck' in first || 'reserve' in first));
    game.turnNo = 2;
    const later = structuredClone(viewFor(game));
    assert.deepEqual(later.next, game.deck.slice(0, 4));
    const rival = game.hands[1 - seat];
    [rival[0], game.deck[4]] = [game.deck[4], rival[0]];
    assert.deepEqual(viewFor(game), later);
  }
});

test('paired games preserve first seat and swap the profiles, with no invalid or unscored results', () => {
  const pairs = PAIRS.filter(p => p.every(key => Object.hasOwn(CPU_NAMES, key)));
  const seed = 'test/legs';
  const rows = playDeal(seed, pairs);
  assert.deepEqual(rows, playDeal(seed, pairs));
  assert.equal(rows.length, 2 * pairs.length);
  for (const [index, row] of rows.entries()) {
    const [left, right] = pairs[Math.floor(index / 2)];
    assert.equal(row.leg, index % 2);
    assert.equal(row.first, opening(seed).turn);
    assert.equal(row.seat0, row.leg ? right : left);
    assert.equal(row.seat1, row.leg ? left : right);
    assert.ok(row.winner === left || row.winner === right);
    assert.ok(row.finish === 0 || row.finish === 27);
    assert.ok(row.turns > 0 && row.actions >= row.turns);
  }
});

test('joint Elo estimates match a balanced round robin and a known 400-point gap', () => {
  assert.deepEqual(fitRatings(PAIRS.map(() => 1), 2), CPUS.map(() => 1500));
  const separated = fitRatings([11, 20, 20, 20, 20, 11], 22);
  for (const [i, x] of separated.entries()) assert.ok(Math.abs(x - (i < 2 ? 1700 : 1300)) < 1e-6);
  for (const xs of [[1499.6, 1499.7, 1499.55, 1501.15], [1500.4, 1500.3, 1500.45, 1498.85]]) {
    const rounded = roundRatings(xs);
    assert.equal(rounded.reduce((n, x) => x + n), 6000);
    assert.ok(rounded.every((x, i) => Number.isInteger(x) && Math.abs(x - xs[i]) < 1));
  }
});

const files = new URL('../reports/selfplay/', import.meta.url);
test('initial ratings agree with all recorded legs, victory types, estimates and result checksum',
  () => {
    const s = JSON.parse(readFileSync(new URL('summary.json', files), 'utf8'));
    const csv = readFileSync(new URL('results.csv', files), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(createHash('sha256').update(csv).digest('hex'), s.resultsSHA256);
    const [columns, ...lines] = csv.trimEnd().split('\n');
    const keys = columns.split(',');
    const rows = lines.map(line => {
      const values = line.split(',');
      return Object.fromEntries(keys.map((key, i) => [key, values[i]]));
    });
    assert.equal(rows.length, 12000);
    assert.equal(new Set(rows.map(r => r.seed)).size, 1000);
    for (const group of Map.groupBy(rows, r => r.seed).values()) {
      assert.equal(group.length, 12);
      assert.equal(new Set(group.map(r => r.first)).size, 1);
      assert.equal(new Set(group.map(r => r.seat0 + '-' + r.seat1)).size, 12);
      assert.ok(group.every(r => r.seat0 !== r.seat1 && [r.seat0, r.seat1].includes(r.winner)));
    }
    assert.equal(s.firstWins, rows.filter(r => r['seat' + r.first] === r.winner).length);
    assert.equal(s.zero + s.full, rows.length);
    assert.equal(Object.values(INITIAL_RATINGS).reduce((n, x) => n + x), 6000);
    for (const p of s.players) {
      const wins = rows.filter(r => r.winner === p.key);
      assert.equal(wins.length, p.wins);
      assert.equal(p.zero, wins.filter(r => r.finish === '0').length);
      assert.equal(p.full, wins.filter(r => r.finish === '27').length);
      assert.equal(INITIAL_RATINGS[p.key], p.rating);
      assert.equal(p.games, 6000);
      const expected = s.players.filter(q => q !== p)
        .reduce((n, q) => n + 2000 / (1 + 10 ** ((q.estimate - p.estimate) / 400)), 0);
      assert.ok(Math.abs(expected - wins.length) < 1e-6);
      assert.ok(p.interval[0] < p.estimate && p.estimate < p.interval[1]);
    }
    for (const p of s.pairs) {
      const selected = rows.filter(r => [p.a, p.b].includes(r.seat0) && [p.a, p.b].includes(r.seat1));
      assert.equal(selected.length, 2000);
      assert.equal(selected.filter(r => r.winner === p.a).length, p.wins);
      assert.equal(2 * p.split[0] + p.split[1], p.wins);
    }
  });
