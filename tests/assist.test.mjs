import test from 'node:test';
import assert from 'node:assert/strict';
import { assists, cpuAction, CPU_NAMES } from '../public/assist.mjs';
import { applyAction, createGame, makeDeck, preview } from '../public/engine.mjs';

function hand(...ranks) {
  const deck = makeDeck();
  return ranks.map(rank => {
    const i = deck.findIndex(c => c.rank === rank);
    assert.notEqual(i, -1, 'This rank exceeds the number of physical copies.');
    return deck.splice(i, 1)[0];
  });
}
const field = (number, ...ranks) => ({ number: String(number), cards: hand(...ranks), assigned: [] });

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('a large prime may leave a dead card, and an unanswerable field does not invalidate a partition', () => {
  const cards = hand(2,3,4);
  const out = assists(cards, field(19, 1,9));
  assert.deepEqual(out.big.map(m => m.number), ['43','23']);
  assert.deepEqual(out.split.map(m => [m.number, m.rest]), [['43',['2']]]);
  assert.deepEqual(assists(cards, field(53, 5,3)), { split: [], big: [], canSplit: true });
  assert.deepEqual(assists(hand(4,6,8,10)), { split: [], big: [], canSplit: false });
  assert.deepEqual(assists(hand(1,3)).split.map(m => m.number), ['31','13']);
});

test('cuts, lone X and two jokers use the correct physical cards', () => {
  const cut = assists(hand(5,7), field(53, 5,3));
  assert.equal(cut.split[0].kind, 'cut');
  assert.deepEqual(cut.big, []);
  const single = assists(hand(0), field(13, 13));
  assert.equal(single.split[0].kind, 'joker');
  assert.deepEqual(single.big, []);
  const cards = hand(0,0,11);
  const [best] = assists(cards).big;
  assert.equal(best.number, '131311');
  assert.deepEqual(best.assigned, [13,13]);
  assert.equal(new Set(best.ids).size, 3);
  const invalid = assists(cards, field(131311, 13,13,11));
  assert.deepEqual(invalid, { split: [], big: [], canSplit: true });
});

test('26 cards, exact positive and negative examples', () => {
  const copies = ranks => Array.from({length: 4}, () => ranks).flat();
  const yes = hand(...copies([1,3,7,10,11,13]),0,0);
  const no = hand(...copies([4,6,8,10,12]),1,1,1,1,3,3);
  assert.equal(assists(yes).split.length, 3);
  assert.equal(assists(no).canSplit, false);
});

// Independent reference: enumerate ordered sequences of physical cards, then cover a bit mask.
function bruteForce(cards, table) {
  const choices = [];
  function visit(group, mask) {
    if (group.length) {
      const out = preview(group, cards.length);
      if (out.kind !== 'penalty') {
        const legal = preview(group, cards.length, table).legal;
        choices.push({ mask, legal, number: out.number, prime: out.kind === 'prime' });
      }
    }
    if (group.length === 3) return;
    cards.forEach((c,i) => {
      if (!(mask & 1 << i)) visit([...group,c], mask | 1 << i);
    });
  }
  visit([], 0);
  const full = (1 << cards.length) - 1;
  const memo = new Map([[0,true]]);
  function solve(left) {
    if (!memo.has(left)) {
      memo.set(left, choices.some(({mask}) => (mask & left) === mask && solve(left ^ mask)));
    }
    return memo.get(left);
  }
  const answers = choices.filter(m => m.legal);
  const big = new Set(answers.filter(m => m.prime).map(m => m.number));
  const split = answers.filter(m => solve(full ^ m.mask));
  return {
    canSplit: solve(full),
    big: [...big].sort((a,b) => Number(b) - Number(a)).slice(0,3),
    count: Math.min(3, new Set(split.map(m => m.number)).size),
    valid: ids => solve(full ^ ids.reduce((mask,id) => mask | 1 << cards.findIndex(c => c.id === id), 0)),
  };
}

test('assists agree with brute-force enumeration of 180 hands with and without a field', () => {
  const rng = seeded(6319);
  const fields = [null, field(11,11), field(31,3,1), field(317,3,1,7), field(1237,1,2,3,7)];
  for (let i = 0; i < 180; i++) {
    const deck = makeDeck();
    const cards = Array.from({length: 1 + (i % 9)}, () => deck.splice(Math.floor(rng()*deck.length),1)[0]);
    const table = fields[i % fields.length];
    const ref = bruteForce(cards, table);
    const out = assists(cards, table);
    assert.equal(out.canSplit, ref.canSplit);
    assert.deepEqual(out.big.map(m => m.number), ref.big);
    assert.equal(out.split.length, ref.count);
    assert.equal(new Set(out.split.map(m => m.number)).size, ref.count);
    for (const m of [...out.big,...out.split]) {
      const p = preview(m.ids.map(id => cards.find(c => c.id === id)), cards.length, table);
      assert.equal(p.legal, true);
      assert.equal(p.kind, m.kind);
      assert.equal(p.number, m.number);
      assert.deepEqual(p.assigned, m.assigned);
      if (m.rest) assert.equal(ref.valid(m.ids), true);
    }
  }
});

function viewOf(game) {
  const { turn, turnNo, drawn, field, hands, deck, failures } = game;
  return {
    hand: hands[turn], opponentCount: hands[1-turn].length, deckCount: deck.length, drawn,
    next: turnNo === 1 ? [] : deck.slice(0,4), failures: failures[turn], turnNo, field,
  };
}

test('CPU takes direct wins on both sides, including a forced penalty, and obeys field size', () => {
  const base = viewOf(createGame(seeded(123)));
  const deck = makeDeck();
  for (const name of Object.keys(CPU_NAMES)) {
    assert.deepEqual(cpuAction({ ...base, hand: deck.slice(0,26) }, name), {type:'draw'});
    assert.equal(cpuAction({ ...base, hand: deck.slice(0,24) }, name).ids.length, 24);
    const view = { ...base, hand: deck.slice(0,25), field: field(17,1,7), drawn: true };
    const action = cpuAction(view, name);
    const p = preview(action.ids.map(id => deck[id]), view.hand.length, view.field);
    assert.equal(p.legal, true);
    assert.equal(p.kind, 'penalty');
    const small = hand(5,7);
    assert.equal(cpuAction({ ...base, hand: small }, name).ids.length, 2);
    assert.equal(cpuAction({ ...base, hand: hand(0), drawn: true, field: field(17,1,7) }, name).type, 'pass');
  }
});

test('MAX profile opens with all cards, strategic can avoid giving away a two-card finish', () => {
  const base = viewOf(createGame(seeded(23)));
  assert.equal(cpuAction(base, 'max').ids.length, 11);
  const view = { ...base, hand: hand(2,3,4), opponentCount: 2 };
  assert.equal(cpuAction(view, 'balanced').ids.length, 2);
  assert.deepEqual(cpuAction(view, 'strategic').ids, [view.hand[0].id]);
  const known = { ...base, turnNo: 2, hand: hand(4), next: hand(3) };
  assert.equal(cpuAction(known, 'strategic').type, 'draw');
});

test('all profile pairs finish games using only their public view', () => {
  const rng = seeded(20713);
  for (const a of Object.keys(CPU_NAMES)) {
    for (const b of Object.keys(CPU_NAMES)) {
      for (let i = 0; i < 8; i++) {
        const game = createGame(rng);
        for (let step = 0; step < 160 && game.winner === null; step++) {
          const action = cpuAction(viewOf(game), game.turn ? b : a, rng);
          applyAction(game, action, rng);
          assert.equal(game.hands.flat().length + game.deck.length + game.reserve.length, 54);
        }
        assert.notEqual(game.winner, null);
        assert.ok([0,27].includes(game.hands[game.winner].length));
      }
    }
  }
});
