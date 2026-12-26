import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAction, createGame, evaluateSmall, gauge, isPrime, makeDeck, preview,
} from '../public/engine.mjs';
import {legalOrders} from '../public/hnp.mjs';

const zero = () => 0;
const ids = cards => cards.map(c => c.id);
function fixture(ranks, opponent = 11, fieldRanks = []) {
  const game = createGame(zero);
  game.deck = makeDeck();
  const take = rank => {
    const index = game.deck.findIndex(c => c.rank === rank);
    assert.ok(index !== -1);
    return game.deck.splice(index, 1)[0];
  };
  game.hands[0] = ranks.map(take);
  if (fieldRanks.length) {
    game.reserve = fieldRanks.map(take);
    game.field = {cards: game.reserve.slice(), number: fieldRanks.join(''), assigned: []};
  }
  game.hands[1] = game.deck.splice(0, opponent);
  return game;
}

function play(game, count = game.hands[game.turn].length, rng = zero) {
  return applyAction(game, {type: 'play', ids: ids(game.hands[game.turn].slice(0, count))}, rng);
}

function assertDeck(game) {
  const all = [...game.hands[0], ...game.hands[1], ...game.deck, ...game.reserve];
  assert.deepEqual(all.sort((a, b) => a.id - b.id), makeDeck());
}

test('54 physical cards, random lead, one draw, optional pass even on an empty field', () => {
  const game = createGame(() => 0.75);
  assert.equal(game.turn, 1);
  assert.equal(game.turnNo, 1);
  assert.deepEqual(game.hands.map(h => h.length), [11, 11]);
  assert.equal(game.deck.length, 32);
  assert.equal(makeDeck().filter(c => c.rank === 0).length, 2);
  const top = game.deck[0];
  const draw = applyAction(game, {type: 'draw'});
  assert.deepEqual(draw.draws, [top]);
  assert.equal(game.last, draw);
  assert.equal(game.turn, 1);
  assert.equal(game.turnNo, 1);
  assert.throws(() => applyAction(game, {type: 'draw'}), /ドロー/);
  applyAction(game, {type: 'pass'});
  assert.equal(game.turn, 0);
  assert.equal(game.turnNo, 2);
  assert.equal(game.drawn, false);
  assertDeck(game);
});

test('invalid submissions never change state or consume randomness', () => {
  const game = fixture([2, 3, 7, 11], 11, [3, 7]);
  const before = structuredClone(game);
  const [two, three] = ids(game.hands[0]);
  for (const bad of [[], [two], [two, three], [two, two], [two, 54], ['1', three]]) {
    assert.throws(() => applyAction(game, {type: 'play', ids: bad}, assert.fail));
  }
  assert.deepEqual(game, before);
  assert.equal(preview(game.hands[0], 4, game.field).legal, false);
  assert.equal(preview([game.hands[0][1], game.hands[0][2]], 4, game.field).legal, false);
});

test('all 1–3 card rank orders match independent joker enumeration and trial division', () => {
  function prime(n) {
    if (n < 2) return false;
    for (let i = 2; i * i <= n; ++i) if (!(n % i)) return false;
    return true;
  }
  function check(ranks) {
    if (ranks.length && ranks.filter(r => !r).length <= 2) {
      const result = evaluateSmall(ranks);
      if (ranks.join() === '0') assert.deepEqual(result, {kind: 'joker', number: '∞', assigned: []});
      else if (ranks.join() === '5,7') assert.deepEqual(result, {kind: 'cut', number: '57', assigned: []});
      else {
        let maxPrime = 0, max = 0;
        function enumerate(values) {
          const i = values.indexOf('X');
          if (i === -1) {
            const number = Number(values.join(''));
            if (prime(number)) maxPrime = Math.max(maxPrime, number);
            max = Math.max(max, number);
            return;
          }
          for (let n = i ? 0 : 1; n <= 13; ++n) enumerate(values.with(i, n));
        }
        enumerate(ranks.map(r => r || 'X'));
        assert.equal(result.kind, maxPrime ? 'prime' : 'penalty');
        assert.equal(result.number, String(maxPrime || max));
        let x = 0;
        assert.equal(ranks.map(r => r || result.assigned[x++]).join(''), result.number);
        assert.equal(result.assigned.length, x);
      }
    }
    if (ranks.length < 3) for (let rank = 0; rank <= 13; ++rank) check([...ranks, rank]);
  }
  check([]);
});

test('nonprime preview offers the largest prime using the same physical cards', () => {
  const game = fixture([0, 2]);
  const p = preview(game.hands[0], 2);
  assert.equal(p.kind, 'penalty');
  assert.equal(p.legal, true);
  assert.equal(p.number, '132');
  assert.deepEqual(p.alternative, {ids: ids(game.hands[0]).reverse(), number: '211', assigned: [11]});
  const win = applyAction(game, {type: 'play', ids: p.alternative.ids});
  assert.equal(win.number, '211');
  assert.equal(game.winner, 0);
  assert.throws(() => applyAction(game, {type: 'pass'}), /終了/);
  assertDeck(game);
});

test('57 must beat a matching field, singleton X requires a one-card or empty field', () => {
  const game = fixture([5, 7, 0, 3], 11, [4, 1]);
  assert.equal(preview([game.hands[0][2]], 4, game.field).legal, false);
  assert.equal(preview(game.hands[0].slice(0, 2), 4, {...game.field, number: '59'}).legal, false);
  const bottom = [...game.reserve, ...game.hands[0].slice(0, 2)];
  game.drawn = true;
  assert.equal(play(game, 2).type, 'cut');
  assert.deepEqual(game.deck.slice(-4), bottom);
  assert.equal(game.turn, 0);
  assert.equal(game.turnNo, 2);
  assert.equal(game.drawn, false);
  assert.equal(game.field, null);
  assert.equal(play(game, 1).type, 'joker');
  assert.equal(game.turn, 0);
  assert.equal(game.turnNo, 3);
  assert.equal(play(game, 1).type, 'play');
  assert.equal(game.winner, 0);
  assertDeck(game);
  const joker = fixture([0], 11, [13]);
  assert.equal(play(joker).number, '∞');
  assert.equal(joker.winner, 0);
  assertDeck(joker);
});

test('0-card and 27-card finishes stop immediately, including a partial penalty draw', () => {
  for (const length of [24, 25, 26]) {
    const game = fixture([2, 4, 6]);
    game.hands[0].push(...game.deck.splice(0, length - 3));
    const expected = game.deck.slice(0, 27 - length);
    const result = play(game, 3);
    assert.equal(result.type, 'penalty');
    assert.deepEqual(result.draws, expected);
    assert.equal(game.hands[0].length, 27);
    assert.equal(game.winner, 0);
    assertDeck(game);
  }
  const game = fixture([1]);
  game.hands[0].push(...game.deck.splice(0, 25));
  applyAction(game, {type: 'draw'});
  assert.equal(game.winner, 0);
  assertDeck(game);
});

test('penalties retain selected cards, draw up to three before field flow, and pass', () => {
  for (const ranks of [[4], [4, 6], [4, 6, 8], [4, 6, 8, 3]]) {
    const game = fixture([...ranks, 7]);
    const top = game.deck.slice(0, Math.min(3, ranks.length));
    const selected = game.hands[0].slice(0, ranks.length);
    const ev = play(game, ranks.length);
    assert.equal(ev.type, 'penalty');
    assert.deepEqual(ev.draws, top);
    assert.ok(selected.every(c => game.hands[0].includes(c)));
    assert.equal(game.turn, 1);
    assert.equal(game.field, null);
    assertDeck(game);
  }
  const dry = fixture([4, 6], 11, [2, 3]);
  dry.reserve.unshift(...dry.deck.splice(0));
  assert.throws(() => applyAction(dry, {type: 'draw'}), /山札/);
  assert.equal(play(dry).draws.length, 0);
  assert.deepEqual(dry.deck.slice(-2).map(c => c.rank), [2, 3]);
  assertDeck(dry);
});

test('MAX bonuses disappear on partial selection, count 5 as unsafe, and never enter the deck', () => {
  for (const [ranks, bonus] of [
    [[2, 2, 2, 2], 2], [[2, 4, 6, 5], 2], [[2, 4, 8, 5], 1],
    [[1, 2, 3, 9], 1], [[1, 2, 3, 4], 0], [[2, 4, 6, 0], 0],
  ]) {
    const game = fixture(ranks);
    const cards = game.hands[0];
    assert.equal(preview(cards, 5).kind, 'challenge');
    assert.equal(preview(cards, 5).bonus, 0);
    assert.equal(preview(cards, 4).kind, 'max');
    assert.equal(preview(cards, 4).bonus, bonus);
    const event = play(game);
    assert.equal(event.max, true);
    assert.equal(event.bonus, bonus);
    assert.equal(event.bonusIndices.length, bonus);
    const physical = event.cards.map(c => c.rank || event.assigned[0]);
    for (const i of event.bonusIndices) physical.splice(i, 0, 1);
    assert.equal(physical.join(''), event.number);
    assert.equal(event.cards.length, 4);
    if (event.type === 'play') {
      assert.equal(game.winner, 0);
      assert.equal(game.field.cards.length, 4);
    }
    assertDeck(game);
  }
});

test('an initially smaller 4-card submission is shuffled to a legal, larger order', () => {
  const game = fixture([1, 2, 2, 2, 5], 11, [1, 9, 9, 9]);
  const event = play(game, 4);
  assert.equal(event.number, '2221');
  assert.equal(event.type, 'play');
  assert.equal(event.max, false);
  assert.equal(game.winner, null);
  assert.equal(game.field.number, '2221');
  const old = game.reserve.slice();
  applyAction(game, {type: 'pass'});
  assert.deepEqual(game.deck.slice(-8), old);
  assertDeck(game);
  const high = fixture([1, 2, 2, 2, 5], 11, [3, 1, 1, 1]);
  assert.throws(() => play(high, 4), /並び/);
});

test('gauge thresholds are symmetric and only challenge successes reset failures', () => {
  for (const [distance, count] of [[10, 1], [9, 2], [7, 2], [6, 3], [4, 3], [3, 4], [1, 4]]) {
    assert.equal(gauge(distance, 0), count);
    assert.equal(gauge(27 - distance, 0), count);
    assert.equal(gauge(distance, 9), 7);
  }
  const game = fixture([4, 6, 8, 3, 2]);
  game.failures = [2, 1];
  assert.equal(play(game, 4).attempts, 1);
  assert.deepEqual(game.failures, [3, 1]);
  applyAction(game, {type: 'pass'});
  assert.equal(play(game, 1).type, 'play');
  assert.deepEqual(game.failures, [3, 1]);
  const ok = fixture([1, 2, 2, 2, 7]);
  ok.failures = [2, 1];
  assert.equal(play(ok, 4).type, 'play');
  assert.deepEqual(ok.failures, [0, 1]);
});

test('one or two jokers give up to seven distinct assignments, taking the largest success', () => {
  for (const [ranks, best, assignment] of [[[1, 2, 3, 0], '1283', [8]], [[1, 2, 0, 0], '20101', [0, 10]]]) {
    const game = fixture(ranks, 3);
    game.failures[0] = 5;
    const event = play(game);
    assert.equal(event.attempts, 7);
    assert.equal(event.trials.length, 7);
    assert.ok(event.trials.every(t => BigInt(t.number) % 3n !== 0n));
    assert.equal(event.number, best);
    assert.deepEqual(event.assigned, assignment);
    assert.equal(event.type, 'play');
    assert.equal(game.winner, 0);
    assertDeck(game);
  }
  const few = fixture([1, 2, 3, 0], 3);
  assert.equal(play(few).attempts, 4);
  const one = fixture([1, 2, 3, 0], 3, [3, 2, 12, 1]);
  const limited = play(one, 4, () => 0.999);
  assert.equal(limited.attempts, 1);
  assert.deepEqual(limited.assigned, [13]);
  assert.ok(Number(limited.number) > 32121);
  const constrained = fixture([1, 2, 3, 0], 3, [3, 2, 13, 1]);
  assert.throws(() => play(constrained), /並び/);
});

test('every legal physical HNP order is selected exactly once over all permutation indices', () => {
  for (const [ranks, target] of [
    [[1, 2, 5, 7], ''], [[0, 2, 5, 7], '2570'], [[2, 4, 5, 6], '4231'],
    [[1, 11, 1, 3, 13], '1111133'], [[13, 13, 11, 12], '13131211'],
    [[1, 2, 2, 2], '2221'], [[0, 0, 3, 1, 11, 2], '1100321'],
  ]) {
    const tokens = ranks.map((r, id) => ({text: String(r), id}));
    const all = [];
    function permute(order, pool) {
      if (!pool.length) {
        const n = order.map(t => t.text).join('');
        if (n[0] !== '0' && BigInt(n) > BigInt(target || 0)) all.push(order);
      }
      for (const token of pool) permute([...order, token], pool.filter(t => t !== token));
    }
    permute([], tokens);
    const safe = all.filter(order => /[1379]$/.test(order.at(-1).text));
    const wanted = (safe.length ? safe : all).map(ids);
    const orders = legalOrders(tokens, target);
    assert.equal(orders.size, BigInt(wanted.length));
    wanted.forEach((order, i) => assert.deepEqual(ids(orders.at(BigInt(i))), order));
  }
});

test('large integers and physical permutation counts retain precision', () => {
  assert.equal(isPrime((1n << 89n) - 1n), true);
  assert.equal(isPrime(((1n << 61n) - 1n) * 1000000007n), false);
  assert.equal(isPrime(341550071728321n), false);
  assert.equal(isPrime(0n), false);
  const tokens = makeDeck().slice(0, 26).map(c => ({text: String(c.rank), id: c.id}));
  const orders = legalOrders(tokens);
  assert.equal(orders.size, 12n * 15511210043330985984000000n); // 12 eligible ends × 25!
  assert.equal(new Set(ids(orders.at(orders.size - 1n))).size, 26);
});
