import test from 'node:test';
import assert from 'node:assert/strict';
import { cpuAction, CPU_NAMES } from '../public/assist.mjs';
import { applyAction, createGame, makeDeck, preview } from '../public/engine.mjs';

const alphabet = 'XA23456789TJQK';
function cards(text, start = 0) {
  return [...text].map((r, i) => ({id:start + i, rank:alphabet.indexOf(r), suit:r === 'X' ? 'X' : 'S'}));
}
function choice(text, {field = null, rival = 11, next = '', drawn = false} = {}) {
  const hand = cards(text);
  const table = field ? cards(field,30) : [];
  const view = {
    hand, opponentCount:rival, drawn, turnNo:2, failures:0,
    field:field ? {cards:table, number:table.map(c => c.rank).join(''), assigned:[]} : null,
    deckCount:54 - hand.length - rival - table.length,
    next:cards(next,40),
  };
  const before = structuredClone(view);
  const action = cpuAction(view,'gold',() => assert.fail('Planning must not consume a shuffle.'));
  assert.deepEqual(view, before);
  if (action.type !== 'play') return action.type;
  const chosen = action.ids.map(id => hand.find(c => c.id === id));
  assert.equal(preview(chosen, hand.length, view.field).legal, true);
  return chosen.map(c => alphabet[c.rank]).join('');
}

test('Gold reserves QK for a rally and replans after a reply', () => {
  assert.equal(CPU_NAMES.gold, 'ドパゴールド');
  assert.equal(choice('A347QK'), '73');
  assert.equal(choice('A4QK',{field:'97'}), 'QK');
  assert.equal(choice('A4'), '4A');
  assert.equal(choice('A4QK',{field:'QK',drawn:true}), 'pass');
});

test('a chain of cuts wins without conceding the turn, respecting the first field', () => {
  assert.equal(choice('457X3',{field:'J'}), 'X');
  assert.equal(choice('457X3',{field:'23'}), '57');
  assert.equal(choice('4573'), '57');
  assert.equal(choice('43'), '43');
  assert.equal(choice('5577XX43',{field:'J',rival:26}), 'X');
});

test('the visible next card can convert a two-step finish to one action after drawing', () => {
  assert.equal(choice('22',{next:'3'}), 'draw');
  assert.equal(choice('223',{drawn:true}), '223');
  assert.equal(choice('22',{next:'4'}), '2');
  assert.equal(choice('22',{next:'3',drawn:true}), '2');
  assert.equal(choice('22'), '2');
});

test('defend both win conditions, including the optional draw before a penalty', () => {
  assert.equal(choice('243'), '43');
  assert.equal(choice('243',{rival:2}), '2');
  assert.equal(choice('A4QK',{rival:23}), 'QK');
  for (const rival of [24,25]) assert.equal(choice('A4QK',{rival}), 'K');
  assert.equal(choice('A4QK',{rival:26}), 'A4QK');
  assert.equal(choice('A3446A2QK7788',{rival:25,drawn:true}), 'K');
});

test('23 through 26 cards on an empty field with enough deck wins before the opponent acts', () => {
  for (let count=23; count<=26; ++count) {
    const game = createGame(() => 0.25);
    const deck = makeDeck();
    game.hands = [deck.splice(0,count), deck.splice(0,11)];
    game.deck = deck;
    game.turn = 0;
    for (let step=0; step<2 && game.winner===null; ++step) {
      assert.equal(game.turn, 0);
      const a = cpuAction({
        hand:game.hands[0], field:null, opponentCount:11, turnNo:2, failures:0,
        deckCount:game.deck.length, next:game.deck.slice(0,4), drawn:game.drawn,
      },'gold');
      if (step===0) assert.equal(a.type, count===23 || count===26 ? 'draw' : 'play');
      const result = applyAction(game,a,() => 0);
      if (a.type === 'play') assert.equal(result.max,true);
    }
    assert.equal(game.winner,0);
    assert.ok([0,27].includes(game.hands[0].length));
  }
});

test('a three-card penalty on a live field can complete the 27-card route', () => {
  const text = 'A23456789TJQKA23456789TJ';
  const result = choice(text,{field:'3A7',drawn:true});
  assert.equal(result.length,3);
  const p = preview(cards(result),text.length,{number:'317',cards:cards('3A7',30)});
  assert.equal(p.legal,true);
  assert.equal(p.kind,'penalty');
});
