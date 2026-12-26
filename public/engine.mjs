import {canChallenge, challenge} from './hnp.mjs';

// The largest three-card number is KKK. Exact lookup keeps the assist fast.
const composite = new Uint8Array(131314);
composite[0] = composite[1] = 1;
for (let p = 2; p * p < composite.length; ++p) {
  if (!composite[p]) {
    for (let i = p * p; i < composite.length; i += p) composite[i] = 1;
  }
}

// Miller–Rabin as a game rule. The first 12 prime bases suffice below
// 2^64. Larger challenges use 24 bases and yield a probable-prime result.
const bases = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n,
  41n, 43n, 47n, 53n, 59n, 61n, 67n, 71n, 73n, 79n, 83n, 89n];

export function isPrime(value) {
  const n = BigInt(value);
  if (n < 2n) return false;
  if (n < composite.length) return !composite[Number(n)];
  for (const p of bases) if (n % p === 0n) return false;
  let d = n - 1n, s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    ++s;
  }
  const rounds = n < 2n ** 64n ? 12 : bases.length;
  for (let i = 0; i < rounds; ++i) {
    let x = 1n, a = bases[i];
    for (let k = d; k; k >>= 1n) {
      if (k & 1n) x = x * a % n;
      a = a * a % n;
    }
    if (x === 1n || x === n - 1n) continue;
    for (let r = 1; r < s && x !== n - 1n; ++r) x = x * x % n;
    if (x !== n - 1n) return false;
  }
  return true;
}

export function makeDeck() {
  return Array.from({length: 54}, (_, id) => ({
    id, rank: id < 52 ? id % 13 + 1 : 0, suit: 'SHDCX'[Math.floor(id / 13)],
  }));
}

function sortHand(cards) {
  return cards.sort((a, b) => (a.rank || 14) - (b.rank || 14) || a.id - b.id);
}

export function createGame(rng = Math.random) {
  const deck = makeDeck();
  for (let i = deck.length - 1; i > 0; --i) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return {
    hands: [sortHand(deck.splice(0, 11)), sortHand(deck.splice(0, 11))],
    deck, reserve: [], field: null, turn: Math.floor(rng() * 2), turnNo: 1,
    drawn: false, failures: [0, 0], winner: null, last: null,
  };
}

export function gauge(opponentCount, ownFailures) {
  const distance = Math.min(opponentCount, 27 - opponentCount);
  const pressure = Number(distance <= 9) + Number(distance <= 6) + Number(distance <= 3);
  return Math.min(7, 1 + ownFailures + pressure);
}

function resolveSmall(ranks) {
  if (ranks.length === 1 && ranks[0] === 0) {
    return {kind: 'joker', number: '∞', assigned: []};
  }
  if (ranks.length === 2 && ranks[0] === 5 && ranks[1] === 7) {
    return {kind: 'cut', number: '57', assigned: []};
  }
  let prime = 0, max = 0, assigned = [];
  const values = [];
  function visit(i, number) {
    if (i === ranks.length) {
      if (!composite[number] && number > prime) {
        prime = number;
        assigned = values.slice();
      } else if (!prime && number > max) {
        max = number;
        assigned = values.slice();
      }
      return;
    }
    const rank = ranks[i];
    if (rank) {
      visit(i + 1, number * (rank < 10 ? 10 : 100) + rank);
    } else {
      for (let x = i === 0 ? 1 : 0; x <= 13; ++x) {
        values.push(x);
        visit(i + 1, number * (x < 10 ? 10 : 100) + x);
        values.pop();
      }
    }
  }
  visit(0, 0);
  return {kind: prime ? 'prime' : 'penalty', number: String(prime || max), assigned};
}

const smallCache = new Map();
export function evaluateSmall(ranks) {
  if (ranks.length < 1 || ranks.length > 3) throw new Error('1〜3枚の札を指定してください。');
  const key = ranks.join(',');
  if (!smallCache.has(key)) {
    const result = resolveSmall(ranks);
    Object.freeze(result.assigned);
    smallCache.set(key, Object.freeze(result));
  }
  return smallCache.get(key);
}

function alternativeFor(cards) {
  let best = null;
  function visit(order, remaining) {
    if (!remaining.length) {
      const {kind, number, assigned} = evaluateSmall(order.map(c => c.rank));
      if (kind === 'prime' && (!best || Number(number) > Number(best.number))) {
        best = {ids: order.map(c => c.id), number, assigned};
      }
      return;
    }
    for (const card of remaining) {
      visit([...order, card], remaining.filter(c => c !== card));
    }
  }
  visit([], cards);
  return best;
}

function bonusAces(cards) {
  if (cards.some(card => !card.rank)) return 0;
  const sum = cards.reduce((n, card) => n + card.rank, 0);
  if (sum % 3 && !cards.every(card => [2, 4, 5, 6, 8, 10, 12].includes(card.rank))) return 0;
  return (sum + 1) % 3 === 0 ? 2 : 1;
}

export function preview(cards, handSize, field = null) {
  const out = {
    legal: false, reason: '', kind: 'empty', number: '', assigned: [],
    bonus: 0, alternative: null,
  };
  if (!cards.length) return {...out, reason: '札を選んでください。'};
  const n = cards.length;
  if (n > handSize || new Set(cards.map(c => c.id)).size !== n) {
    return {...out, reason: '手札の選択を確認してください。'};
  }
  if (n <= 3) {
    Object.assign(out, evaluateSmall(cards.map(c => c.rank)));
    if (out.kind === 'penalty') out.alternative = alternativeFor(cards);
  } else {
    out.kind = n === handSize ? 'max' : 'challenge';
    if (out.kind === 'max') out.bonus = bonusAces(cards);
  }
  if (field && field.cards.length !== n) {
    out.reason = '場と同じ' + field.cards.length + '枚で出してください。';
  } else if (n >= 4 && !canChallenge(cards, out.bonus, field)) {
    out.reason = '場より大きくなる並びがありません。';
  } else if (n <= 3 && field && out.kind !== 'joker' && BigInt(out.number) <= BigInt(field.number)) {
    out.reason = '場より大きい数を出してください。';
  } else {
    out.legal = true;
  }
  return out;
}

function clearField(game) {
  game.deck.push(...game.reserve);
  game.reserve = [];
  game.field = null;
}

function draw(game, event, count) {
  const hand = game.hands[event.player];
  for (let i = 0; i < count && game.deck.length; ++i) {
    const card = game.deck.shift();
    event.draws.push(card);
    hand.push(card);
    if (hand.length === 27) {
      game.winner = event.player;
      break;
    }
  }
  sortHand(hand);
}

function play(game, ids, event, rng) {
  const player = event.player;
  const hand = game.hands[player];
  if (!Array.isArray(ids) || !ids.length || ids.length > hand.length) {
    throw new Error('出す札を選んでください。');
  }
  const cards = ids.map(id => hand.find(card => card.id === id));
  if (cards.includes(undefined)) throw new Error('手札にない札が含まれています。');
  const result = preview(cards, hand.length, game.field);
  if (!result.legal) throw new Error(result.reason);
  event.max = result.kind === 'max';
  event.bonus = result.bonus;
  if (cards.length >= 4) {
    const limit = gauge(game.hands[1 - player].length, game.failures[player]);
    const {prime, ...outcome} = challenge(cards, result.bonus, game.field, limit, isPrime, rng);
    Object.assign(event, outcome);
    game.failures[player] = prime ? 0 : game.failures[player] + 1;
    if (!prime) event.type = 'penalty';
  } else {
    event.cards = cards;
    event.number = result.number;
    event.assigned = result.assigned;
    if (result.kind !== 'prime') event.type = result.kind;
  }

  if (event.type === 'penalty') {
    // Draw before returning the old field to the bottom of the deck.
    draw(game, event, Math.min(cards.length, 3));
    clearField(game);
    return;
  }
  game.hands[player] = hand.filter(c => !ids.includes(c.id));
  game.reserve.push(...event.cards);
  if (event.type === 'cut' || event.type === 'joker') {
    clearField(game);
  } else {
    game.field = {cards: event.cards, number: event.number, assigned: event.assigned};
  }
  if (!game.hands[player].length) game.winner = player;
}

export function applyAction(game, action, rng = Math.random) {
  if (game.winner !== null) throw new Error('対局は終了しています。');
  const event = {
    type: action?.type, player: game.turn, cards: [], number: '', assigned: [],
    draws: [], max: false, bonus: 0, bonusIndices: [], attempts: 0,
  };
  switch (event.type) {
    case 'draw':
      if (game.drawn) throw new Error('この手番ではすでにドローしました。');
      if (!game.deck.length) throw new Error('山札がありません。');
      draw(game, event, 1);
      game.drawn = true;
      break;
    case 'pass':
      clearField(game);
      break;
    case 'play':
      play(game, action.ids, event, rng);
      break;
    default:
      throw new Error('操作が正しくありません。');
  }
  if (event.type !== 'draw' && game.winner === null) {
    if (event.type !== 'cut' && event.type !== 'joker') game.turn = 1 - game.turn;
    game.turnNo++;
    game.drawn = false;
  }
  game.last = event;
  return event;
}
