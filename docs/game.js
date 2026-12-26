const __dopaModules = Object.create(null);
__dopaModules["hnp.mjs"] = (() => {
// HNP shuffles physical cards. The bonus aces participate in the number only.
function tokensFor(cards, assigned, bonus) {
  let x = 0;
  const tokens = cards.map(card => ({
    card,
    text: String(card.rank || assigned[x++]),
  }));
  for (let i = 0; i < bonus; ++i) tokens.push({card: null, text: '1'});
  return tokens;
}

function* substitutions(cards) {
  const jokers = cards.filter(card => !card.rank).length;
  if (!jokers) {
    // A non-MAX challenge is permitted even when divisible by 3.
    yield [];
    return;
  }
  const sum = cards.reduce((total, card) => total + card.rank, 0);
  for (let i = 0; i <= 13; ++i) {
    if (jokers === 1) {
      if ((sum + i) % 3) yield [i];
    } else {
      // After shuffling, X=2,3 and X=3,2 represent the same choice.
      for (let j = i; j <= 13; ++j) {
        if ((sum + i + j) % 3) yield [i, j];
      }
    }
  }
}

function canBeat(cards, assigned, bonus, field) {
  if (!field) return true;
  const texts = tokensFor(cards, assigned, bonus).map(t => t.text);
  // The maximum concatenation is enough for a feasibility check.
  texts.sort((a, b) => (a + b === b + a ? 0 : a + b > b + a ? -1 : 1));
  const max = texts.join('');
  return max.length !== field.number.length
    ? max.length > field.number.length
    : max > field.number;
}

function canChallenge(cards, bonus, field) {
  for (const values of substitutions(cards)) {
    if (canBeat(cards, values, bonus, field)) return true;
  }
  return false;
}

// Rejection sampling allows more than 2^53 distinct orders in a large hand.
function randomBelow(size, rng) {
  if (size === 1n) return 0n;
  const bits = (size - 1n).toString(2).length;
  for (let round = 0; ; ++round) {
    let pick = 0n;
    for (let n = bits; n > 0; n -= 32) {
      const k = Math.min(32, n);
      pick = (pick << BigInt(k)) + BigInt(Math.floor(rng() * 2 ** k));
    }
    // Reflection preserves the uniform distribution. It also makes a
    // constant RNG supplied by a test succeed on the second draw at latest.
    if (round % 2) pick = (1n << BigInt(bits)) - 1n - pick;
    if (pick < size) return pick;
  }
}

const factorial = [1n];
for (let i = 1; i <= 28; ++i) factorial.push(factorial[i - 1] * BigInt(i));
const safeLast = token => '1379'.includes(token.text.at(-1));

// Count the completions of each prefix, then unrank a uniformly chosen
// physical permutation. Only prefixes tied with the field need recursion.
function legalOrders(tokens, fieldNumber = '') {
  const digits = tokens.reduce((n, t) => n + t.text.length, 0);
  const memo = new Map();
  let preferSafe = true;

  function count(pool, prefix) {
    const target = fieldNumber.slice(0, prefix.length);
    const cmp = digits - fieldNumber.length || (prefix === target ? 0 : prefix > target ? 1 : -1);
    if (cmp < 0) return 0n;
    if (pool.length === 0) return cmp > 0 ? 1n : 0n;
    if (cmp > 0 && prefix.length) {
      if (!preferSafe) return factorial[pool.length];
      return BigInt(pool.filter(safeLast).length) * factorial[pool.length - 1];
    }
    // Identical suffix multisets share a count even if they contain
    // different copies of the same physical rank.
    const key = pool.map(t => t.text).sort().join(',');
    if (memo.has(key)) return memo.get(key);
    let total = 0n;
    for (const branch of branches(pool, prefix)) total += branch.size;
    memo.set(key, total);
    return total;
  }

  function* branches(pool, prefix) {
    for (const token of pool) {
      if (!prefix && token.text === '0') continue;
      if (pool.length === 1 && preferSafe && !safeLast(token)) continue;
      const rest = pool.filter(t => t !== token);
      const text = prefix + token.text;
      const size = count(rest, text);
      if (size) yield {token, rest, text, size};
    }
  }

  let size = count(tokens, '');
  if (!size) {
    preferSafe = false;
    memo.clear();
    size = count(tokens, '');
  }
  function at(index) {
    if (index < 0n || index >= size) throw new RangeError('並びの番号が範囲外です。');
    const ordered = [];
    let pool = tokens;
    let prefix = '';
    while (pool.length) {
      for (const branch of branches(pool, prefix)) {
        if (index < branch.size) {
          ordered.push(branch.token);
          pool = branch.rest;
          prefix = branch.text;
          break;
        }
        index -= branch.size;
      }
    }
    return ordered;
  }
  return {size, at};
}

function challenge(cards, bonus, field, limit, isPrime, rng) {
  const choices = [...substitutions(cards)].filter(a => canBeat(cards, a, bonus, field));
  let best = null;
  const trials = [];
  while (trials.length < limit && choices.length) {
    const index = Number(randomBelow(BigInt(choices.length), rng));
    const [assigned] = choices.splice(index, 1);
    const orders = legalOrders(tokensFor(cards, assigned, bonus), field?.number);
    const order = orders.at(randomBelow(orders.size, rng));
    const number = order.map(t => t.text).join('');
    const prime = isPrime(BigInt(number));
    trials.push({number, prime});
    if (!best || (prime && !best.prime) ||
        (prime === best.prime && BigInt(number) > BigInt(best.number))) {
      best = {
        number, prime,
        cards: order.filter(t => t.card).map(t => t.card),
        assigned: order.filter(t => t.card?.rank === 0).map(t => Number(t.text)),
        bonusIndices: order.flatMap((t, i) => t.card ? [] : [i]),
      };
    }
  }
  return {...best, attempts: trials.length, trials};
}

return {canChallenge: canChallenge, legalOrders: legalOrders, challenge: challenge};
})();
__dopaModules["engine.mjs"] = (() => {
const {canChallenge, challenge} = __dopaModules["hnp.mjs"];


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

function isPrime(value) {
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

function makeDeck() {
  return Array.from({length: 54}, (_, id) => ({
    id, rank: id < 52 ? id % 13 + 1 : 0, suit: 'SHDCX'[Math.floor(id / 13)],
  }));
}

function sortHand(cards) {
  return cards.sort((a, b) => (a.rank || 14) - (b.rank || 14) || a.id - b.id);
}

function createGame(rng = Math.random) {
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

function gauge(opponentCount, ownFailures) {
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
function evaluateSmall(ranks) {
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

function preview(cards, handSize, field = null) {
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

function applyAction(game, action, rng = Math.random) {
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

return {isPrime: isPrime, makeDeck: makeDeck, createGame: createGame, gauge: gauge, evaluateSmall: evaluateSmall, preview: preview, applyAction: applyAction};
})();
__dopaModules["gold.mjs"] = (() => {
const {gauge, preview} = __dopaModules["engine.mjs"];


// A turn is evaluated from scratch. No saved plan can override the current field or draw.
const play = ids => ({type: 'play', ids});
const draw = () => ({type: 'draw'});
const pass = () => ({type: 'pass'});
const power = Array.from({length: 14}, (_, r) => 5 ** r);
const limit = 1800;
const cut = m => m.kind === 'joker' || m.kind === 'cut';
const beats = (m, field) => !field || (m.ranks.length === field.cards.length &&
  (m.kind === 'joker' || Number(m.number) > Number(field.number)));

// Heuristics for holding the lead. They are not win probabilities. No composites are legal.
function control(m) {
  if (cut(m)) return 110;
  const x = Number(m.number);
  if (m.ranks.length === 1) return x === 13 ? 86 : x === 11 ? 60 : x * 4;
  if (m.ranks.length === 2) return x === 1213 ? 100 : x > 1000 ? 82 :
    x >= 800 ? 62 : x >= 400 ? 48 : x > 100 ? 33 : x / 5;
  return x === 131311 ? 100 : x >= 131213 ? 95 : x >= 131011 ? 87 :
    x >= 100000 ? 76 : x >= 70000 ? 62 : x >= 40000 ? 52 :
      x >= 10000 ? 36 : x >= 5000 ? 25 : x >= 1000 ? 16 : 8;
}

// Giving the rival a reply of this width might enable either kind of finish.
function danger(m, rival, deck) {
  if (cut(m)) return 0;
  const width = m.ranks.length;
  const exact = control(m) === 100;
  if (rival === width || (deck > 0 && rival + 1 === width)) {
    return exact ? 0 : (rival === width ? 78 : 55);
  }
  const need = 27 - rival;
  if (deck >= need && need <= width + 1) {
    // No one-card penalty can beat K. A higher composite can still beat QK or KKJ.
    if (width === 1 && m.number === '13' && need > 1) return 0;
    return exact ? 190 : 230;
  }
  return 0;
}

function plan(hand, field, rival, deck, analyse) {
  const n = hand.length;
  const a = analyse(hand, null);
  const counts = new Uint8Array(14);
  let code = 0;
  for (const c of hand) {
    counts[c.rank]++;
    code += power[c.rank];
  }
  const parts = new Map();
  for (const m of a.moves) if (!parts.has(m.code)) parts.set(m.code, m);
  const x = parts.get(power[0]), gc = parts.get(power[5] + power[7]);
  const moves = [...parts.values()];
  const tails = new Set();
  let maxTail = 3, win;

  // A tail consists of zero or more field-clearing moves and a one-to-three-card finish.
  for (let i = 0; i <= counts[0]; ++i) {
    for (let j = 0; j <= Math.min(counts[5], counts[7]); ++j) {
      const extra = i + j * (power[5] + power[7]);
      maxTail = Math.max(maxTail, i + 2*j + 3);
      for (const m of moves) {
        if (i || j) {
          let ok = true;
          for (let p = 0; p < m.ranks.length; p++) {
            const r = m.ranks[p];
            const used = r === 0 ? i : r === 5 || r === 7 ? j : 0;
            if (m.offsets[p] + used >= counts[r]) { ok = false; break; }
          }
          if (!ok) continue;
        }
        const tail = extra + m.code;
        tails.add(tail);
        if (tail === code) {
          if (!extra && beats(m, field)) win = m;
          else if (i && beats(x, field)) win ??= x;
          else if (j && beats(gc, field)) win ??= gc;
        }
      }
    }
  }
  if (win) return {action: play(a.ids(win)), won: true, score: Infinity};

  const legal = moves.filter(m => beats(m, field));
  let best, score = -Infinity;
  function offer(m, value) {
    const adjusted = value - danger(m, rival, deck);
    if (adjusted > score) {
      score = adjusted;
      best = m;
    }
  }

  // Gold searches backwards: reserve a strong final rally play, then find cheaper
  // moves of the same width. The smallest such move is the one played now.
  for (const width of [3,2,1]) {
    if (field && field.cards.length !== width || n - maxTail > width * 4) continue;
    const pool = legal.filter(m => m.kind === 'prime' && m.ranks.length === width);
    let checked = 0;
    function visit(start, remaining, size, depth, trump, supporting) {
      for (let i = start; i < pool.length; ++i) {
        if (++checked > limit) return;
        const m = pool[i];
        let fits = true;
        for (let j = 0; j < width; ++j) {
          if (counts[m.ranks[j]] <= m.offsets[j]) { fits = false; break; }
        }
        if (!fits) continue;
        const rest = remaining - m.code;
        const strength = control(m);
        const high = depth === 0 ? strength : trump;
        if (tails.has(rest)) {
          offer(m, 140 - depth * 27 + high * 0.68 + supporting + strength * 0.1);
        }
        if (size > width * 2 && depth < 3) {
          for (const r of m.ranks) counts[r]--;
          let next = i + 1;
          while (pool[next]?.number === m.number) ++next;
          visit(next, rest, size - width, depth + 1, high, supporting + (depth ? strength * 0.11 : 0));
          for (const r of m.ranks) counts[r]++;
          if (checked > limit) return;
        }
      }
    }
    visit(0, code, n, 0, 0, 0);
  }

  // If this field cannot start a full rally, look for a useful way to take control.
  const split = a.solve() !== null;
  for (const m of legal) {
    const width = m.ranks.length;
    const complete = split && a.after(m);
    const residual = tails.has(code - m.code);
    offer(m, 12 * width + control(m) * 0.55 + (complete ? 30 : 0)
      + (residual ? 38 : 0) - (m.ranks.includes(0) ? 7 : 0));
  }
  return {action: best ? play(a.ids(best)) : null, score, split};
}

function goldAction(view, analyse, longReply) {
  const {hand, field, opponentCount: rival, deckCount: deck, drawn, next = [], failures = 0} = view;
  const n = hand.length;
  const canDraw = !drawn && deck > 0;
  const need = 27 - n;
  const all = () => play(hand.map(c => c.id));
  const canMax = n >= 4 && (!field || field.cards.length === n && preview(hand,n,field).legal);
  if (canDraw && n === 26) return draw();
  if (need <= 3 && deck >= need) {
    if (canMax) return all();
    if (!field || field.cards.length <= 3) {
      const a = analyse(hand, field);
      const hit = a.miss(need);
      if (hit) return play(a.ids(hit));
    }
  }
  if (canDraw && need <= 4 && deck >= need) return draw();
  if (field && field.cards.length >= 4) {
    if (canMax) return all();
    if (canDraw && (n < field.cards.length || n >= 13 || next[0]?.rank === 0)) return draw();
    return longReply(hand, field, n >= 13) || (canDraw ? draw() : pass());
  }
  if (n <= 12) {
    const now = plan(hand, field, rival, deck, analyse);
    if (now.won) return now.action;
    if (canDraw && next.length && n < 12) {
      const later = plan([...hand, next[0]], field, rival, deck - 1, analyse);
      if (later.won || later.score > now.score + 15) return draw();
    }
    if (rival === 26 && deck) {
      if (canDraw && (n === 3 || (canMax && next[0]?.rank === 0))) return draw();
      if (canMax) return all();
    }
    const boost = hand.some(c => c.rank === 0) ? gauge(rival, failures) : 1;
    if (canMax && (now.score < 0 || (rival < 23 &&
        ((!now.split && n > 6) || (boost >= 4 && now.score < 145))))) {
      return canDraw && n >= 10 ? draw() : all();
    }
    if (now.action) return now.action;
    if (canDraw) return draw();
    if (n < 10) return pass();
  }

  if (canMax && rival === 26 && deck && !(canDraw && next[0]?.rank === 0)) return all();
  if (canDraw) return draw();
  if (canMax && rival < 23) return all();
  const a = analyse(hand, field);
  if (rival >= 23 && deck >= 27 - rival) {
    const safe = a.moves.find(m => !cut(m) && danger(m, rival, deck) === 0);
    if (safe) return play(a.ids(safe));
    const reset = a.moves.find(cut);
    if (reset && field) return play(a.ids(reset));
  }
  if (canMax) return all();
  const miss = a.miss(field?.cards.length ?? 1);
  if (miss && deck > 0 && rival >= 4 && rival < 23) return play(a.ids(miss));
  return a.moves.length ? play(a.ids(a.moves[0])) : pass();
}

return {goldAction: goldAction};
})();
__dopaModules["assist.mjs"] = (() => {
const {evaluateSmall, gauge, preview} = __dopaModules["engine.mjs"];

const {goldAction} = __dopaModules["gold.mjs"];


const CPU_NAMES = Object.freeze({
  max: 'MAX好き', balanced: 'バランス', strategic: '戦略派', gold: 'ドパゴールド',
});

// At most four copies per rank. One base-5 digit per rank fits in a JS safe integer.
const powers = Array.from({ length: 14 }, (_, i) => 5 ** i);
const solo = new Set([0, 2, 3, 5, 7, 11, 13]);
const endings = new Set([0, 1, 3, 7, 9, 11, 13]);
const hard = [4, 6, 8, 10, 12]; // cannot go last, even as a single
const strength = p => p.kind === 'joker' ? Infinity : Number(p.number);
let catalogue;

// All orders matter for a reply. Only the multiset matters for partitioning the rest.
function makeCatalogue() {
  const legal = [], misses = [], parts = new Map();
  function visit(ranks, offsets, code) {
    if (ranks.length) {
      const move = { ...evaluateSmall(ranks), ranks, offsets, code };
      if (move.kind === 'penalty') {
        misses.push(move);
      } else {
        legal.push(move);
        if (!parts.has(code) || strength(move) > strength(parts.get(code))) parts.set(code, move);
      }
    }
    if (ranks.length === 3) return;
    for (let r = 0; r < 14; r++) {
      const offset = ranks.filter(x => x === r).length;
      if (r === 0 && offset >= 2) continue;
      visit([...ranks, r], [...offsets, offset], code + powers[r]);
    }
  }
  visit([], [], 0);
  legal.sort((a, b) => strength(b) - strength(a));
  const priority = p => p.ranks.reduce((s, r) => s + (hard.includes(r) ? 8 : solo.has(r) ? 0 : 4), 0)
    + p.ranks.length - (p.ranks.includes(0) ? 1 : 0);
  return { legal, misses, parts: [...parts.values()].sort((a,b) => priority(b) - priority(a)) };
}

function fits(move, counts) {
  for (let i = 0; i < move.ranks.length; ++i) {
    if (counts[move.ranks[i]] <= move.offsets[i]) return false;
  }
  return true;
}

function fieldAllows(move, field) {
  return !field || (move.ranks.length === field.cards.length && strength(move) > Number(field.number));
}

function analyse(hand, field) {
  const cards = Array.from({ length: 14 }, () => []);
  const counts = new Uint8Array(14);
  let code = 0;
  for (const card of hand) {
    cards[card.rank].push(card.id);
    counts[card.rank]++;
    code += powers[card.rank];
  }
  const ids = move => move.ranks.map((r,i) => cards[r][move.offsets[i]]);
  const table = catalogue ??= makeCatalogue();
  const allowed = move => fieldAllows(move, field) && fits(move, counts);
  const moves = !field || field.cards.length <= 3 ? table.legal.filter(allowed) : [];
  let byRank;
  const memo = new Map([[0, []]]);

  function after(move, remaining = code) {
    for (const r of move.ranks) counts[r]--;
    const solution = solve(remaining - move.code);
    for (const r of move.ranks) counts[r]++;
    return solution;
  }

  function solve(remaining = code) {
    if (memo.has(remaining)) return memo.get(remaining);
    if (!byRank) {
      byRank = Array.from({ length: 14 }, () => []);
      for (const part of table.parts) {
        if (fits(part, counts)) for (const r of new Set(part.ranks)) byRank[r].push(part);
      }
    }
    let pivot = -1, hardCount = 0, terminalCount = 0;
    for (let r = 0; r < 14; r++) {
      if (!counts[r]) continue;
      if (endings.has(r)) terminalCount += counts[r];
      else if (!solo.has(r)) hardCount += counts[r];
      if (!solo.has(r) && (pivot < 0 || byRank[r].length < byRank[pivot].length)) pivot = r;
    }
    let answer = null;
    if (pivot < 0) {
      answer = [];
      for (let r = 0; r < 14; r++) {
        for (let n = 0; n < counts[r]; n++) answer.push(r ? String(r) : '∞');
      }
    } else if (hardCount <= 2 * terminalCount) {
      // Every decomposition must include one group containing this unplayable single.
      for (const part of byRank[pivot]) {
        if (!fits(part, counts)) continue;
        const rest = after(part, remaining);
        if (rest) {
          answer = [part.number, ...rest];
          break;
        }
      }
    }
    memo.set(remaining, answer);
    return answer;
  }
  const miss = minimum => table.misses.find(m => m.ranks.length >= minimum && allowed(m));
  return { moves, ids, solve, after, miss };
}

function suggestion(move, analysis) {
  return {
    ids: analysis.ids(move), number: move.number, assigned: [...move.assigned], kind: move.kind,
  };
}

/** A partition certificate concerns the remaining cards only, not future control of the field. */
function assists(hand, field = null) {
  const analysis = analyse(hand, field);
  const canSplit = analysis.solve() !== null;
  const big = [], split = [];
  for (const m of analysis.moves) {
    if (m.kind !== 'prime' || big.some(s => s.number === m.number)) continue;
    big.push(suggestion(m, analysis));
    if (big.length === 3) break;
  }
  if (canSplit) {
    const distinct = new Set(), candidates = [], otherOrders = [];
    for (const m of analysis.moves) {
      (distinct.has(m.code) ? otherOrders : candidates).push(m);
      distinct.add(m.code);
    }
    // Lead with an immediate finish. Otherwise try shedding awkward cards and preserving X.
    const order = m => (m.ranks.length === hand.length ? 100 : 0)
      + 5 * m.ranks.length + 3 * m.ranks.filter(r => !solo.has(r)).length
      + (m.kind === 'cut' ? 10 : 0) - (m.ranks.includes(0) ? 6 : 0);
    candidates.sort((a,b) => order(b) - order(a));
    candidates.push(...otherOrders);
    for (const m of candidates) {
      if (split.some(s => s.number === m.number)) continue;
      const rest = analysis.after(m);
      if (rest) split.push({ ...suggestion(m, analysis), rest: rest.slice() });
      if (split.length === 3) break;
    }
  }
  return { split, big, canSplit };
}

const draw = () => ({ type: 'draw' });
const play = ids => ({ type: 'play', ids });

// For a long reply, try a high-value subset and exchanges of one card.
// No search peeks at a future shuffle or a primality result.
function longReply(hand, field, collect) {
  const count = field.cards.length;
  if (count > hand.length) return null;
  const sorted = [...hand].sort((a,b) => (b.rank || 14) - (a.rank || 14));
  const subset = sorted.slice(0, count);
  let backup = null;
  const tried = new Set();
  function consider() {
    const key = subset.reduce((sum,c) => sum + powers[c.rank], 0);
    if (tried.has(key)) return null;
    tried.add(key);
    const hasX = subset.some(c => !c.rank);
    const dead = !hasX && (subset.every(c => !endings.has(c.rank)) ||
      subset.reduce((sum,c) => sum + c.rank, 0) % 3 === 0);
    if (backup && dead !== collect) return null;
    if (!preview(subset, hand.length, field).legal) return null;
    const action = play(subset.map(c => c.id));
    if (count === hand.length || dead === collect) return action;
    backup = action;
    return null;
  }
  const primary = consider();
  if (primary) return primary;
  for (let i = count - 1; i >= 0; --i) {
    for (let j = count; j < sorted.length; ++j) {
      subset[i] = sorted[j];
      const found = consider();
      if (found) return found;
    }
    subset[i] = sorted[i];
  }
  return backup;
}

/** view contains only the CPU's own hand and public information, never the deck or rival's hand. */
function cpuAction(view, profile = 'balanced', rng = Math.random) {
  if (profile === 'gold') return goldAction(view, analyse, longReply);
  const { hand, field, opponentCount: rival, deckCount, drawn, next = [], failures = 0 } = view;
  const n = hand.length, need = 27 - n;
  const canDraw = !drawn && deckCount > 0;
  const strategic = profile === 'strategic';
  const canMax = n >= 4 && (!field || field.cards.length === n);
  const all = () => play(hand.map(c => c.id));
  const collect = n >= (strategic ? 14 : 18);
  if (canDraw && need === 1) return draw();
  // With 24+ cards and enough cards in the deck, both MAX outcomes win immediately.
  if (canMax && need <= 3 && deckCount >= need && (!field || preview(hand, n, field).legal)) return all();
  if (canDraw && need <= 4 && deckCount >= need) return draw();
  if (field && field.cards.length >= 4) {
    const reply = longReply(hand, field, collect);
    if (reply) return reply;
    return canDraw && (collect || n <= field.cards.length || next[0]?.rank === 0)
      ? draw() : { type: 'pass' };
  }

  const analysis = analyse(hand, field);
  const { moves, ids } = analysis;
  if (n <= 3) {
    const finish = moves.find(m => m.ranks.length === n);
    if (finish) return play(ids(finish));
  }
  if (need <= 3 && deckCount >= need) {
    const forced = analysis.miss(need);
    if (forced) return play(ids(forced));
  }
  if (canDraw && (collect || (next[0]?.rank === 0 && n >= 4))) return draw();
  if (canDraw && next[0] && n < 3) {
    if (analyse([...hand, next[0]], field).moves.some(m => m.ranks.length === n + 1)) return draw();
  }
  const hasX = hand.some(c => !c.rank);
  const shots = hasX ? gauge(rival, failures) : 1;
  if (canMax && (profile === 'max' || collect || (shots >= 4 && n > 6))) return all();

  if (strategic && collect && deckCount > 0) {
    const gain = analysis.miss(Math.min(3, field?.cards.length ?? 3));
    if (gain) return play(ids(gain));
  }
  const split = analysis.solve() !== null;
  if (canMax && (!split || (!strategic && rng() < 0.18 * shots))) return all();
  if (!moves.length) {
    if (canDraw) return draw();
    const gain = deckCount > 0 && analysis.miss(1);
    if (gain && (collect || !field || (strategic && next[0]?.rank === 0))) return play(ids(gain));
    return { type: 'pass' };
  }

  let best = null, score = -Infinity;
  const seen = new Set();
  for (const move of moves) {
    if (seen.has(move.code)) continue;
    seen.add(move.code);
    const k = move.ranks.length, remain = n - k;
    const cut = move.kind === 'joker' || move.kind === 'cut';
    const rest = split ? analysis.after(move) : null;
    const finishNext = rest && remain <= 3 && evaluateFinisher(hand, ids(move));
    let value = (rest ? 80 : 0) + 8 * k + (cut ? 12 : Math.log10(strength(move)) * 3);
    if (finishNext) value += cut ? 250 : 40;
    if (strategic) {
      if (!cut && (k === rival || k === rival + 1)) value -= 150;
      if (!cut && rival >= 23 && deckCount >= 27 - rival) value -= 20 * k;
      if (move.ranks.includes(0)) value -= 12;
      value += 4 * move.ranks.filter(r => !solo.has(r)).length;
    }
    if (value > score) {
      best = move;
      score = value;
    }
  }
  return play(ids(best));
}

function evaluateFinisher(hand, used) {
  const left = hand.filter(card => !used.includes(card.id));
  return analyse(left, null).moves.some(m => m.ranks.length === left.length);
}

return {CPU_NAMES: CPU_NAMES, assists: assists, cpuAction: cpuAction};
})();
__dopaModules["timing.mjs"] = (() => {
// Shared between the server's turn clock and the browser presentation.
const SHUFFLE_MS = 1200;
const NUMBER_MS = 3000;
const REVEAL_MS = SHUFFLE_MS + NUMBER_MS;
const FINISH_MS = 2500;

return {SHUFFLE_MS: SHUFFLE_MS, NUMBER_MS: NUMBER_MS, REVEAL_MS: REVEAL_MS, FINISH_MS: FINISH_MS};
})();
__dopaModules["art.mjs"] = (() => {
const {NUMBER_MS} = __dopaModules["timing.mjs"];


const paths = {
  bolt:'<path fill="currentColor" stroke="none" d="M10 1h12L14 10h7L4 24l5-10H2z"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.2 9a2.85 2.85 0 1 1 4.5 2.3c-1.7 1-1.7 1.5-1.7 2.3M12 17h.01"/>',
  game:'<path d="M7 6h10q3 .1 4 5l1 5c.5 3-2.5 4-4 2l-2.5-3h-7L6 18c-1.5 2-4.5 1-4-2l1-5q1-5 4-5ZM8 9v4m-2-2h4m5 .8h.01M18 10h.01"/>',
  cup:'<path d="M7 3h10v6a5 5 0 0 1-10 0zM7 5H2q0 6 5 6m10-6h5q0 6-5 6m-5 3v6m-5 1h10"/>',
  mute:'<path d="M3 9h4l5-5v16l-5-5H3zM16 9l6 6m-6 0 6-6"/>',
  sound:'<path d="M3 9h4l5-5v16l-5-5H3zM16 8q3 4 0 8m3-11q5 7 0 14"/>',
  leaf:'<path d="M5 18Q-1 7 12 6Q19 5 21 2Q22 23 7 19M3 22L15 11"/>',
  down:'<path d="M6 9l6 6 6-6"/>',
  history:'<path d="M3 10a9 9 0 1 1 2 8M2 4v6h6m4-3v6l3 2"/>',
  reset:'<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/>',
  x:'<path d="M6 6l12 12M6 18 18 6"/>',
  user:'<circle cx="12" cy="7" r="4"/><path d="M4 21q0-8 8-8t8 8Z"/>',
  draw:'<rect x="7" y="5" width="14" height="17" rx="2"/><path d="M3 18V4q0-2 2-2h11m-2 8v7m-3.5-3.5h7"/>',
  pass:'<path d="M5 6l6 6-6 6m9-12 6 6-6 6"/>',
  go:'<path d="M3 12h17m-7-7 7 7-7 7"/>',
  branch:'<path d="M3 12h4q4 0 4-4t4-4h5M7 12q4 0 4 4t4 4h5m-3-19 3 3-3 3m0 10 3 3-3 3"/>',
  flame:'<path fill="currentColor" stroke="none" d="M10 1q8 4 7 11 2-1 2-5 8 12-6 16 5-5-1-9 1 3-2 4-2 2 0 5Q0 20 5 9q0 3 2 4Q6 10 9 7q3-3 1-6Z"/>',
  cards:'<rect x="9" y="5" width="12" height="17" rx="2" transform="rotate(9 15 13)"/><path d="M9 3 4 4q-2 .5-2 2l2 12q.3 2 3 2"/>',
  star:'<path fill="currentColor" stroke="none" d="M12 0Q14 10 24 12 14 14 12 24 10 14 0 12 10 10 12 0Z"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  flag:'<path d="M5 22V3q4-2 8 0t8 0v11q-4 2-8 0t-8 0"/>'
};
const icon = key => '<svg class="icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths[key]+'</svg>';
function insertIcons() {
  document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML=icon(el.dataset.icon));
}
const $ = id => document.getElementById(id);
let ctx, audioEnabled=false, quiet=false;
function settings(sound,detox) {
  audioEnabled=sound; quiet=detox;
  document.body.classList.toggle('detox',detox);
  $('sound').setAttribute('aria-pressed',sound);
  $('sound').innerHTML=icon(sound?'sound':'mute');
  $('detox').setAttribute('aria-pressed',detox);
  if (detox) { cancelAnimationFrame(frame); $('particles').width=0; $('flash').replaceChildren(); }
}
// Short synthesized arcade effects. No soundtrack or audio files.
function unlockAudio() {
  if (!audioEnabled) return;
  try { ctx ??= new AudioContext(); if(ctx.state==='suspended') ctx.resume(); } catch {}
}
function sfx(type='tap') {
  if(!audioEnabled || !ctx) return;
  const [from,to,duration]=({
    tap:[600,870,.065],pass:[390,180,.14],draw:[310,970,.17],
    countdown:[900,900,.085],lastSecond:[1250,1250,.14],
    play:[500,1350,.19],power:[160,1300,.28],win:[145,2400,.62],
    lose:[460,105,.38],penalty:[190,1630,.36]
  })[type] || [400,970,.14];
  const start=ctx.currentTime, osc=ctx.createOscillator(), gain=ctx.createGain();
  osc.type=duration>.25?'triangle':'sine';
  osc.frequency.setValueAtTime(from,start);
  osc.frequency.exponentialRampToValueAtTime(to,start+duration);
  gain.gain.setValueAtTime(.0001,start);
  gain.gain.exponentialRampToValueAtTime(quiet?.036:.091,start+.009);
  gain.gain.exponentialRampToValueAtTime(.0001,start+duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start); osc.stop(start+duration+.01);
}
let frame=0;
const colors=['#fff13b','#ff55d3','#7c64ff','#50ffff','#fff','#ff9f2a'];
function burst(strong=false, origin=$('field')) {
  if(quiet||matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  cancelAnimationFrame(frame);
  const canvas=$('particles'), c=canvas.getContext('2d'), box=origin.getBoundingClientRect();
  const w=canvas.width=innerWidth,h=canvas.height=innerHeight;
  const x=box.left+box.width/2,y=box.top+box.height/2;
  const safe=origin.id==='reveal'?origin.firstElementChild?.getBoundingClientRect():
    origin.querySelector('.victory')?origin.getBoundingClientRect():null;
  const speed=Math.min(w/500,1.4)*(strong?1.35:1);
  const dots=Array.from({length:strong?155:53},(_,i)=>{
    const a=Math.random()*Math.PI*2,v=(60+Math.random()*450)*speed;
    return {x:Math.cos(a)*v,y:Math.sin(a)*v-114,size:3+Math.random()*8,color:colors[i%colors.length],spin:Math.random()*14-7};
  });
  const start=performance.now();
  function paint(t) {
    const p=(t-start)/(strong?1550:930),f=1-(1-p)**3;
    c.clearRect(0,0,w,h);
    if(p>=1) return;
    for(const d of dots) {
      const px=x+d.x*f,py=y+d.y*f+480*p*p;
      if(safe&&px>=safe.left-10&&px<=safe.right+10&&py>=safe.top-10&&py<=safe.bottom+10) continue;
      c.save(); c.translate(px,py); c.rotate(p*d.spin);
      c.globalAlpha=Math.min(1,(1-p)*2); c.fillStyle=d.color;
      c.fillRect(-d.size*.42,-d.size*.56,d.size*.7,d.size*1.25); c.restore();
    }
    frame=requestAnimationFrame(paint);
  }
  frame=requestAnimationFrame(paint);
}
let flashTimer, rolling;
function celebrate(label,sub='',strong=false) {
  const el=$('flash');
  clearTimeout(flashTimer);
  clearInterval(rolling);
  el.innerHTML='<strong>'+label+'</strong><span>'+sub+'</span>';
  el.className=strong?'super':'';
  burst(strong);
  flashTimer=setTimeout(()=>el.replaceChildren(),strong?1250:1030);
}
// The server or local engine has already settled the trials. Show the actual
// selected digits, keeping the two-digit face cards and the bonus aces intact.
function reveal(e,who,remaining,onDone) {
  stopFx();
  const el=$('reveal'), success=e.type==='play';
  const parts=[];
  let j=0;
  for(const card of e.cards) parts.push({value:String(card.rank||e.assigned[j++]),kind:card.rank?'':'wild'});
  for(const i of e.bonusIndices) parts.splice(i,0,{value:'1',kind:'ace'});
  el.hidden=false;
  el.innerHTML='<section><div class="actor"></div><h2></h2><div class="digits" dir="ltr"></div><div class="explain"></div><div class="verdict"></div><div class="progress"></div></section>';
  const panel=el.firstChild, digits=el.querySelector('.digits');
  el.querySelector('.actor').textContent=who+'の'+(e.max?'ドパチャレンジMAX':'ドパチャレンジ');
  const heading=el.querySelector('h2'), verdict=el.querySelector('.verdict');
  const explain=el.querySelector('.explain');
  const attempts=e.attempts>1?e.attempts+'回の抽選':'1回の抽選';
  const bonus=e.bonus?' ＋ 仮のA '+e.bonus+'枚':'';
  const count=e.cards.length+'枚'+bonus;
  const size=e.number.length;
  digits.style.setProperty('--length',size>21?Math.ceil(size/2)+1:size);
  digits.classList.toggle('wrap',size>21);
  function print(tokens) {
    const nodes=tokens.map(t=>{
      const s=document.createElement('span');
      s.textContent=t.value;
      s.className=t.kind;
      return s;
    });
    digits.replaceChildren(...nodes);
  }
  const reduce=quiet||matchMedia('(prefers-reduced-motion: reduce)').matches;
  const start=performance.now(), rollMs=Math.max(0,remaining-NUMBER_MS);
  panel.style.setProperty('--duration',remaining+'ms');
  function settle() {
    clearInterval(rolling);
    panel.className=success?'success':'gain';
    heading.textContent=success?'素数！':'素数にならず';
    print(parts);
    const detail=e.attempts>1?(success?e.attempts+'回のうち最大の素数':e.attempts+'回とも不成立'):'抽選結果';
    const wild=e.assigned.length?'　X → '+e.assigned.join('・'):'';
    explain.textContent=detail+wild+(e.bonus?'　仮のA × '+e.bonus:'');
    verdict.textContent=success?e.cards.length+'枚を出した！':'ドパリティ　手札 ＋'+e.drawCount+'枚';
    if(!reduce) burst(success,el);
    sfx(success?'power':'penalty');
    flashTimer=setTimeout(()=>{stopFx();onDone();},Math.max(0,remaining-(performance.now()-start)));
  }
  if(!rollMs) return settle();
  heading.textContent='抽選中…';
  explain.textContent=count+'　'+attempts;
  verdict.textContent='どんな数になる？';
  digits.setAttribute('aria-live','off');
  if(!reduce) {
    let step=0;
    const spin=()=>{
      // A visual rotation only. Never consume extra gameplay randomness.
      step=(step+1)%parts.length;
      print(parts.slice(step).concat(parts.slice(0,step)));
    };
    spin();rolling=setInterval(spin,94);sfx('draw');
  } else digits.textContent='？'.repeat(Math.min(size,7));
  flashTimer=setTimeout(settle,rollMs);
}
function stopFx() {
  clearTimeout(flashTimer);clearInterval(rolling);
  $('reveal').hidden=true;$('reveal').replaceChildren();
  cancelAnimationFrame(frame);
  $('particles').width=0; $('flash').replaceChildren();
}


return {icon: icon, insertIcons: insertIcons, settings: settings, unlockAudio: unlockAudio, sfx: sfx, burst: burst, celebrate: celebrate, reveal: reveal, stopFx: stopFx};
})();
__dopaModules["cpu-ratings.mjs"] = (() => {
// See reports/selfplay/README.md for the paired trial and confidence intervals.
const INITIAL_RATINGS = { max: 1472, balanced: 1411, strategic: 1502, gold: 1615 };

return {INITIAL_RATINGS: INITIAL_RATINGS};
})();
__dopaModules["profile.mjs"] = (() => {
const $=id=>document.getElementById(id);
const finish={zero:'あがり',27:'ドパミネーション',resign:'降参',disconnect:'切断'};
const dateFormat=new Intl.DateTimeFormat('ja-JP',{
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false
});

function makeAccountMenu({dialog,request,rankDialog,me,esc,toast}) {
  function ranking(page=1) {
    return request('ranking?page='+page,undefined,({items,total,pages,page:shown,myRank,myPage})=>{
      const buttons=[['戻る',rankDialog]];
      if(shown>1) buttons.push(['前へ',()=>ranking(shown-1)]);
      if(shown<pages) buttons.push(['次へ',()=>ranking(shown+1)]);
      const rows=items.map(item=>{
        const marker=item.cpu?'<span class="rank-cpu">CPU</span>':item.self?'<span class="rank-you">自分</span>':'';
        return '<tr class="ranking-row'+(item.self?' is-me':'')+(item.place===1?' leader':'')+'"><td>'+item.place+'位</td>'+
          '<th scope="row">'+marker+esc(item.name)+'</th><td>'+item.rating+'</td>'+
          '<td>'+item.wins+'勝 '+item.losses+'敗</td></tr>';
      }).join('');
      const own=myRank?'<b>あなたは '+myRank+'位</b>':'1局終えると順位がつきます';
      const jump=myPage&&myPage!==shown?'<button id="my-rank">自分の順位へ</button>':'';
      dialog('ranking','レートランキング',
        '<div class="rank-summary">'+own+jump+'</div>'+
        '<table class="rank-table"><thead><tr><th>順位</th><th>プレイヤー</th><th>レート</th><th>勝敗</th></tr></thead>'+
        '<tbody>'+rows+'</tbody></table><div class="rank-meta"><small>プレイヤー '+(total-4)+'人・CPU 4種</small>'+
        '<small>'+shown+' / '+pages+'ページ</small></div>',buttons);
      if(jump) $('my-rank').onclick=()=>ranking(myPage);
    });
  }

  function records(page=1) {
    return request('history?page='+page,undefined,({items,total,pages})=>{
      const buttons=[['戻る',rankDialog]];
      if(page>1) buttons.push(['前の10件',()=>records(page-1)]);
      if(page<pages) buttons.push(['次の10件',()=>records(page+1)]);
      const rows=items.map(item=>{
        const delta=Math.round(item.after)-Math.round(item.before);
        const opponent=(item.cpu?'CPU・':'')+esc(item.opponent);
        return '<article class="match-row"><small>'+dateFormat.format(new Date(item.date))+'　'+(item.first?'先手':'後手')+'</small>'+
          '<div><b class="'+(item.won?'plus':'minus')+'">'+(item.won?'勝':'負')+'</b><span>'+opponent+
          ' <small>R '+Math.round(item.opponentBefore)+'</small></span></div><div><small>'+finish[item.reason]+
          '</small><span>R '+Math.round(item.before)+' → '+Math.round(item.after)+' <b class="'+(delta>0?'plus':'minus')+'">('+(delta>0?'+':'')+delta+')</b></span></div></article>';
      }).join('');
      dialog('records','対戦履歴',total?'<small>レート戦 '+total+'局　'+page+' / '+pages+'ページ</small>'+rows:'レート戦が終わると、ここに結果が残ります。',buttons);
    });
  }

  function issue() {
    return request('code',{},({code})=>{
      me().hasCode=true;
      dialog('issued','引き継ぎコードを発行しました',`
        <p>表示はこの一度だけです。別の場所に保存してください。</p>
        <div class="code-output"><code id="secret"></code><button id="copy-code">コピー</button></div>
        <p id="copy-status" role="status"></p>
        <p><strong>ほかの人に見せないでください。</strong> コードを知っている人はあなたのアカウントを使えます。</p>
        <p><small>別の端末で「レート戦」→「引き継ぎコード」→「コードを入力」で復帰できます。再発行するまで何度でも使えます。</small></p>`,[['控えました',rankDialog,'primary']]);
      $('secret').textContent=code;
      $('copy-code').onclick=async()=>{
        const status=$('copy-status'),out=$('secret');
        try {
          await navigator.clipboard.writeText(code);
          status.textContent='コピーしました。端末の外にも保存しておきましょう。';
        } catch {
          window.getSelection().selectAllChildren(out);
          status.textContent='コードを選択しました。手動でコピーしてください。';
        }
      };
    });
  }

  function transfer() {
    const {name,hasCode,rating}=me();
    dialog('transfer','引き継ぎコード',`
      <p><strong>${esc(name||'ゲスト')}</strong>　R ${rating}</p>
      <p>名前・レート・戦績・対戦履歴を別の端末で使えます。ブラウザのデータを消す前にコードを保存してください。</p>
      <button id="issue" class="choice"><b>${hasCode?'コードを再発行':'コードを発行'}</b>
        <small>${hasCode?'発行済みです。再発行すると以前のコードは無効になります。':'今のアカウントを引き継ぐためのコードを作ります。'}</small></button>
      <button id="input-code" class="choice"><b>コードを入力</b>
        <small>発行済みのコードからアカウントを復元します。</small></button>
      <p><small>元の端末も引き続き使えます。同じアカウントで同時に対戦できるのは1局です。</small></p>`,[['戻る',rankDialog]]);
    $('issue').onclick=()=>hasCode?
      dialog('reissue','コードを再発行しますか？','これまでのコードは使えなくなります。すでにログインした端末はそのまま使えます。',
        [['戻る',transfer],['再発行する',issue,'primary']]):issue();
    $('input-code').onclick=enter;
  }

  function enter() {
    const {name,wins,losses,hasCode,rating}=me();
    const existing=Boolean(name||wins||losses||hasCode);
    dialog('enter','コードを入力',`
      <label>引き継ぎコード<input id="restore-code" type="password" autocomplete="off" autocapitalize="characters" maxlength="90" spellcheck="false"></label>
      <small>ハイフンや空白は省略できます。英字は小文字でも入力できます。</small>
      ${existing?'<p>現在は <strong>'+esc(name||'ゲスト')+'</strong>（R '+rating+'）を使用中です。</p>'+
        '<p class="alert">'+(hasCode?'元の成績に戻るには現在のコードが必要です。':'現在のアカウントのコードは未発行です。切り替えると、元の成績に戻れないことがあります。')+'</p>'+
        '<label class="confirm"><input id="confirm-switch" type="checkbox">成績を合算せず、この端末のアカウントを切り替えます</label>':''}
      <div id="check-message" role="alert" class="alert"></div>
    `,[['戻る',transfer],['復元する',restore,'primary']]);
    async function restore() {
      const code=$('restore-code').value.trim();
      if(!code) { $('check-message').textContent='コードを入力してください。'; return; }
      if(existing&&!$('confirm-switch').checked) {
        $('check-message').textContent='切り替えの確認にチェックを入れてください。';return;
      }
      $('check-message').textContent='';
      if(await request('restore',{code,confirm:existing})) {
        if($('modal').open && $('restore-code')) rankDialog();
        toast('アカウントを復元しました。');
      }
    }
  }
  return {transfer,records,ranking};
}

return {makeAccountMenu: makeAccountMenu};
})();
__dopaModules["connection.mjs"] = (() => {
// The standalone practice build does not call the API. Direct players retain
// their original HttpOnly cookie, independent of the Pages partition.
function gameConnection(server) {
  const base=new URL('api/',server||location.href);
  const remote=Boolean(server);
  const key='dopa.tab.'+base.origin;
  const isToken=value=>typeof value==='string' && /^[\w-]{43}$/.test(value);
  let temporary, saved=false, verified=false, opening;
  if(remote) {
    try {
      const token=sessionStorage.getItem(key);
      if(isToken(token)) { temporary=token; saved=true; }
    } catch {}
  }

  async function send(path,body,session) {
    const headers={};
    if(body) headers['Content-Type']='application/json';
    if(session) headers['X-Dopa-Session']=session;
    const res=await fetch(new URL(path,base),{
      method:body?'POST':'GET',cache:'no-store',redirect:'error',headers,
      keepalive:path==='presence' && body?.open===false,
      credentials:!remote?'same-origin':session?'omit':'include',
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6500)
    });
    if(remote && res.ok) {
      const reply=res.headers.get('X-Dopa-Session');
      if(session && isToken(reply)) {
        temporary=reply;
        saved=false;
        try { sessionStorage.setItem(key,reply); saved=true; } catch {}
      }
      if(session==='new'&&!temporary) throw new Error('接続情報を取得できませんでした。');
      if(reply==='ready'||temporary) verified=true;
    }
    return res;
  }

  async function connect() {
    // Confirm a new cookie with a read before permitting any action. If the
    // browser rejects it, use only a session for this tab, never the URL.
    let res=await send('state',undefined,temporary);
    if(res.ok&&!verified) {
      await res.text();
      res=await send('state');
      if(res.ok&&!verified) {
        await res.text();
        res=await send('state',undefined,'new');
      }
    }
    return res;
  }
  async function request(path,body) {
    if(!remote||verified) return send(path,body,temporary);
    if(path!=='state'||body) throw new Error('対戦サーバーに接続中です。');
    // A quick switch from practice to rated play must not open two sessions.
    opening ??= connect().finally(()=>{ opening=null; });
    return (await opening).clone();
  }
  return {request,notice:()=>!temporary?'':saved?
    'このブラウザではタブを閉じる前に引き継ぎコードを控えてください。':
    'このブラウザではページを離れる前に引き継ぎコードを控えてください。'};
}

return {gameConnection: gameConnection};
})();
__dopaModules["lobby.mjs"] = (() => {
// The cover and practice board read the count only. A lease belongs to one
// open rated view, so closing a tab won't sign out another tab of the player.
function createLobby(connection, server) {
  const $=id=>document.getElementById(id);
  const tab=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('');
  let active=false, serial=0, timer, current=null;
  const url=new URL('api/online',server||location.href);
  function display(count=current) {
    current=Number.isSafeInteger(count)?count:null;
    for(const id of ['online-count','lobby-count']) {
      const label=$(id);
      if(label) label.textContent=current??'–';
    }
    if($('queue-note')) $('queue-note').textContent=current===1 ?
      '今は待ち時間なしでCPUと対戦できます。' :
      '相手を最大10秒待ち、見つからなければCPU戦になります。';
  }
  async function refresh(leave=false,stop=false) {
    const task=++serial;
    clearTimeout(timer);
    try {
      const res=active||leave ? await connection.request('presence',{tab,open:active}) :
        await fetch(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(6000)});
      if(!res.ok) throw new Error('presence');
      const json=await res.json();
      if(task===serial) display(json.online);
    } catch {
      if(task===serial) display(null);
    } finally {
      if(task===serial&&!stop) timer=setTimeout(()=>refresh(),active?4000:10000);
    }
  }
  function toggle(open) {
    if(active===open) return;
    active=open;
    return refresh(!open);
  }
  window.addEventListener('pagehide',()=>{
    const leave=active;
    active=false;
    clearTimeout(timer);
    if(leave) {
      refresh(true,true);
      active=true; // restored by the back/forward cache
    } else ++serial;
  });
  window.addEventListener('pageshow',event=>{ if(event.persisted) refresh(); });
  timer=setTimeout(()=>refresh(),10000);
  return {tab,display,toggle,refresh};
}

return {createLobby: createLobby};
})();
const {createGame, applyAction, preview, gauge} = __dopaModules["engine.mjs"];

const {assists, cpuAction, CPU_NAMES} = __dopaModules["assist.mjs"];

const {icon, insertIcons, settings, unlockAudio, sfx, burst, celebrate, reveal, stopFx} = __dopaModules["art.mjs"];

const {REVEAL_MS, FINISH_MS} = __dopaModules["timing.mjs"];

const {INITIAL_RATINGS} = __dopaModules["cpu-ratings.mjs"];

const {makeAccountMenu} = __dopaModules["profile.mjs"];

const {gameConnection} = __dopaModules["connection.mjs"];

const {createLobby} = __dopaModules["lobby.mjs"];


const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c=>'&#'+c.charCodeAt(0)+';');
const saved = key => { try { return localStorage.getItem('dopa.'+key); } catch {return null;} };
const save = (key,val) => { try { localStorage.setItem('dopa.'+key,val); } catch {} };
const localOnly = location.protocol==='file:' || document.documentElement.hasAttribute('data-practice');
const server = document.documentElement.dataset.server;
const connection = localOnly?null:gameConnection(server);
const lobby = connection && createLobby(connection,server);
const mode = server && new URLSearchParams(location.search).get('mode');
const modal = $('modal');
let cpu = Object.hasOwn(CPU_NAMES,saved('cpu')) ? saved('cpu') : 'balanced';
let sound = saved('sound')==='on', detox = saved('detox')==='on';
let board, practiceGame, rated=false, pending=false, selection=[], hints, first, cpuTimer, endTimer;
let presenting=false, pausedUntil=0;
let account=null, clockEnd=0, polling, req=0, showing='', toastTimer, waiting=false, connected=false;
let clockTurn='', nextWarning=5;
const mine = () => board.turn===board.seat;
const live = () => board.winner===null;
const active = () => mine() && live() && !pending && !waiting && !presenting && Date.now()>=pausedUntil;
const byId = id => board.hand.find(c=>c.id===id);
const selected = () => selection.map(byId);
const power = () => gauge(board.opponentCount,board.failures[board.seat]);
const symbols = {S:'♠',H:'♥',D:'♦',C:'♣',X:'★'};
const rank = r => ['X','A','2','3','4','5','6','7','8','9','T','J','Q','K'][r];
const rankText = cards => cards.map(c=>rank(c.rank)).join('');
const nameOf = seat => seat===board.seat ? 'あなた' : board.opponent.name;
const winCount = () => board.winner===board.seat?board.hand.length:board.opponentCount;
const winLabel = () => board.reason?(board.reason==='disconnect'?'切断による棄権':'降参'):winCount()===27?'ドパミネーション':'あがり';
const clockText = ms => Math.max(0,Math.ceil(ms/1000))+'秒';

function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent=text;
  toastTimer=setTimeout(()=>$('toast').textContent='',2400);
}

function card(c,mode='',value,index=0) {
  const interactive=mode==='hand' || mode==='remove';
  const tag=interactive?'button':'span';
  const klass='pc '+(c.bonus?'virtual':!c.rank?'xcard':/[HD]/.test(c.suit)?'red':'');
  const r=rank(c.rank), suit=c.bonus?icon('lock'):symbols[c.suit];
  const on=index>0, label=c.rank===0?'ドパジョーカー':suit+r;
  const attrs=interactive?' data-id="'+c.id+'" aria-label="'+(mode==='remove'?'戻す ':'')+label+'"':'';
  const extras=mode==='hand'?' data-index="'+index+'" aria-pressed="'+on+'"':'';
  const mini=mode==='hand'?'<span class="mini">'+r+'</span><span class="mini bottom">'+r+'</span>':'';
  const lower=value!=null?'<span class="assigned">='+value+'</span>':'<span class="suit">'+suit+'</span>';
  return '<'+tag+' class="'+klass+(on?' selected':'')+'"'+attrs+extras+(c.bonus?' title="自動で追加されたA"':'')+'>'+mini+'<b>'+r+'</b>'+lower+'</'+tag+'>';
}
function row(cards,assigned=[],mode='') {
  let x=0;
  return cards.map(c=>card(c,mode,c.rank?null:assigned[x++])).join('');
}
function backs(n) {
  const shown=Math.min(n,15);
  const overlap = String(-1+Math.min(.57,5.4/Math.max(1,shown-1)));
  $('backs').style.setProperty('--overlap',overlap);
  $('backs').innerHTML=Array.from({length:shown},(_,i)=>{
    const k=(i-(shown-1)/2)/Math.max(4,(shown-1)/2);
    return '<span class="back" style="--angle:'+k*12+'deg;--arc:'+(k*k*.27-.09)+'"><i>'+icon('bolt')+'</i></span>';
  }).join('');
}

function field() {
  const f=board.field, our=mine(), done=!live();
  const note=done?'対局終了':our?'あなたの番':board.opponent.cpu?'CPUの番':'相手の番';
  let text;
  if(done) {
    const label=winLabel();
    const winner=esc(nameOf(board.winner));
    text='<div class="headline victory">'+icon('bolt')+label+icon('bolt')+'</div>'+
      '<div class="field-note"><b>'+winner+'</b> の勝利'+(board.reason?'':'　手札 <em>'+winCount()+'枚</em>')+'</div>';
  } else if(f) {
    const bits=f.number.length>16?' long':'';
    text='<div class="field-cards">'+row(f.cards,f.assigned)+'</div>'+
      '<div class="field-note'+bits+'"><b>'+note+'</b>　'+(done?'場の数 ':'<em>'+f.cards.length+'枚</em>で ')+f.number+(done?'':' より大きく')+'</div>';
  } else {
    let sub=our?'好きな枚数を出せます':esc(board.opponent.name)+' が考え中…';
    if(board.last?.type==='cut') sub='57　グロタンカットで連続手番';
    if(board.last?.type==='joker') sub='単独Xで連続手番';
    if(done) sub=esc(nameOf(board.winner))+'の勝利';
    text='<div class="headline'+(our?'':' wait')+'">'+icon('bolt')+note+icon('bolt')+'</div><div class="field-note">'+sub+'</div>';
  }
  $('field').style.setProperty('--num',f?.cards.length||3);
  $('field').innerHTML=text;
  $('turn').textContent='TURN '+String(board.turnNo).padStart(2,'0');
  $('deck-count').textContent=board.deckCount;
  $('next').innerHTML=board.turnNo===1?'<span class="pc hidden-card">?</span>'.repeat(4):
    board.next.length ? row(board.next) : '<small>山札なし</small>';
  $('next').title=board.turnNo===1?'先手の最初の手番だけ非公開':'左から山札の1〜4枚目';
  $('op-count').textContent=board.opponentCount;
  $('op-type').textContent=board.opponent.cpu?'CPU':'対人';
  $('op-name').textContent=board.opponent.name;
  $('op-name').classList.toggle('gold-name',board.opponent.cpu==='gold');
  $('op-rating').textContent=rated?'R '+Math.round(board.opponent.rating):'';
  $('cpu').disabled=rated;
  $('count').textContent=board.hand.length;
  $('my-name').textContent=rated?account.me.name:'あなた';
  $('position').textContent=board.seat===first?'先手':'後手';
  $('table').dataset.winner=done?(board.winner===board.seat?'you':'opponent'):'';
  backs(board.opponentCount);
  const p=power();
  $('bars').innerHTML=Array.from({length:7},(_,i)=>'<i class="'+(i<p?'lit':'')+'"></i>').join('');
  $('power').textContent=p;
  $('restart').innerHTML=rated?live()?icon('flag')+'<span>降参</span>':icon('cup')+'<span>結果</span>':icon('reset')+'<span>やり直す</span>';
  $('practice').setAttribute('aria-pressed',!rated);
  $('rank').setAttribute('aria-pressed',rated);
  updateClock();
}

function renderHints() {
  if(!live()) {
    $('split').textContent='対局終了';
    $('big').textContent=winLabel();
    return;
  }
  for(const key of ['split','big']) {
    const items=hints[key];
    $(key).innerHTML=items.map((item,i)=>{
      const text=rankText(item.ids.map(byId));
      const title=item.rest?.length?'残りの分け方　'+item.rest.join(' / '):'タップで選択';
      return '<button data-suggest="'+key+'" data-n="'+i+'" title="'+title+'"><b>'+item.number+'</b><small data-short="'+text+'">'+text+' ・ '+item.ids.length+'枚</small></button>';
    }).join('');
    if(!items.length) {
      if(key==='split' && !hints.canSplit) {
        const ok=board.hand.length>=4 && preview(board.hand,board.hand.length,board.field).legal;
        $(key).innerHTML=board.hand.length>=4 ? '<button class="rec" data-max>ドパチャレンジMAX 推奨'+(ok?'':'<small>場が流れたら狙おう</small>')+'</button>':'分け切りなし。ドローを狙おう';
      } else $(key).textContent=board.field?'今の場に出せる候補なし':'候補なし';
    }
  }
}

function renderHand() {
  const n=board.hand.length;
  const narrow=matchMedia('(max-width:680px)').matches;
  const maxCols=narrow?(n<=12?6:n<=14?7:n<=16?8:n<=21?7:9):12;
  const cols=Math.ceil(n/Math.max(1,Math.ceil(n/maxCols)));
  $('hand').style.setProperty('--cols',Math.max(1,cols));
  $('hand').classList.toggle('dense',narrow&&n>12);
  $('hand').innerHTML=board.hand.map(c=>card(c,'hand',null,selection.indexOf(c.id)+1)).join('');
}

function renderSelection() {
  if(presenting) return;
  const cards=selected(),n=cards.length;
  const p=preview(cards,board.hand.length,board.field);
  const isMax=p.kind==='max', long=n>=4;
  $('tray').className=(n?'filled':'')+(isMax?' ismax':'');
  $('clear').hidden=!n;
  $('selection').innerHTML=row(cards,p.assigned,'remove')+card({rank:1,bonus:true}).repeat(p.bonus);
  $('selection').style.setProperty('--total',n+p.bonus);
  $('selection').classList.toggle('many',n+p.bonus>5);
  $('selection').classList.toggle('packed',n+p.bonus>15);
  let label='';
  if(!n) label='<span class="placeholder">'+icon('cards')+'手札をタップして選択</span>';
  else if(long) {
    const times=cards.some(c=>!c.rank)?power():1;
    const bonus=p.bonus?' ＋ A'.repeat(p.bonus):'';
    label='<strong class="gold">'+(isMax?'全出し ':'')+n+'枚'+bonus+'</strong><br>シャッフル '+(times>1?'最大':'')+times+'回';
  } else {
    label='<b>'+p.number+'</b> ';
    if(p.kind==='penalty') label+=p.alternative?'<button id="alt">'+p.alternative.number+'なら素数</button>':'<span>素数にならない</span>';
    else label+='<strong>'+({prime:'素数',cut:'グロタンカット',joker:'単独ジョーカー'})[p.kind]+'</strong>';
  }
  if(n&&!p.legal) label+='<span class="warn">'+p.reason+'</span>';
  if(!live()) {
    const e=board.last;
    const lastCards=board.reason?[]:e?.type==='draw'?e.draws:e?.cards||[];
    const lastLabel=board.reason?winLabel():e?.type==='draw'?'ドローで27枚':e?.type==='penalty'?'ドパリティ ＋'+e.drawCount+'枚':e?.type==='cut'?'グロタンカット':e?.type==='joker'?'単独X':e?.max?'MAX成功':'最後の出札';
    const tokens=lastCards.slice();
    if(!board.reason) for(const i of e?.bonusIndices||[]) tokens.splice(i,0,{rank:1,bonus:true});
    $('selection').innerHTML=row(tokens,e?.assigned);
    $('selection').style.setProperty('--total',tokens.length);
    $('selection').className=tokens.length>15?'many packed':tokens.length>5?'many':'';
    label='<strong>'+lastLabel+'</strong>'+(!board.reason&&e?.number?'<div class="final-number">'+e.number+'</div>':'');
  }
  $('preview').innerHTML=label;
  if($('alt')) $('alt').onclick=()=>choose(p.alternative.ids);
  const playText=({max:'ドパチャレンジMAX',challenge:'ドパチャレンジ',penalty:'ドパリティ'})[p.kind]||'出す';
  $('play').innerHTML='<span>'+playText+'</span>'+(long?'':icon('go'));
  $('play').dataset.kind=p.kind;
  $('play').disabled=!active()||!p.legal;
  $('draw').disabled=!active()||board.drawn||!board.deckCount;
  $('pass').disabled=!active();
  $('max').disabled=!live()||board.hand.length<4||!preview(board.hand,board.hand.length,board.field).legal;
  $('max').title=board.hand.length<4?'4枚以上で挑戦できます':$('max').disabled?'今の場には全出しできません':'すべての札を並べる';
  $('max').setAttribute('aria-pressed',isMax);
  for(const el of document.querySelectorAll('[data-suggest]')) {
    const item=hints[el.dataset.suggest][el.dataset.n];
    el.classList.toggle('active',item.ids.join()===selection.join());
  }
  for(const el of $('hand').children) {
    const idx=selection.indexOf(Number(el.dataset.id))+1;
    el.dataset.index=idx;
    el.setAttribute('aria-pressed',idx>0);
    el.classList.toggle('selected',idx>0);
  }
}
function choose(ids) {
  if(!live() || pending || presenting) return;
  selection=[...ids];
  renderSelection();
  if(selection.length>=4 && selection.length===board.hand.length) {
    burst(false,$('max'));sfx('power');
  } else sfx();
}
function toggleCard(e) {
  const button=e.target.closest('button[data-id]');
  if(!button) return;
  const id=Number(button.dataset.id);
  choose(selection.includes(id)?selection.filter(i=>i!==id):[...selection,id]);
}

function describe(e) {
  const who=nameOf(e.player);
  if(e.type==='draw') return who+'が1枚ドロー';
  if(e.type==='pass') return who+(e.timeout?'が時間切れで自動パス':'がパス');
  if(e.type==='cut') return who+'が57でグロタンカット';
  if(e.type==='joker') return who+'が単独Xで場を流した';
  const attempt=e.attempts?(e.max?'MAX':'チャレンジ')+' '+e.attempts+'回　':'';
  return who+'　'+attempt+e.number+(e.type==='penalty'?'　ドパリティ ＋'+e.drawCount+'枚':e.attempts?'　成功！':'　素数');
}
function feedback(e) {
  const self=e.player===board.seat;
  if(self && e.draws.length) {
    for(const c of e.draws) $('hand').querySelector('[data-id="'+c.id+'"]')?.classList.add('fresh');
  }
  if(!e.attempts) sfx(e.type);
  if(!live() || e.attempts) return;
  if(e.type==='penalty') {
    const cards=self?'　'+rankText(e.draws):'';
    const label='ドパリティ ＋'+e.drawCount+'枚';
    const who=(self?'あなた':'相手')+'の手札に'+cards;
    celebrate(label,who,self);
  } else if(e.type==='cut'||e.type==='joker') {
    celebrate(e.type==='cut'?'グロタンカット！':'ドパジョーカー！','もう一度 '+(self?'あなた':'相手')+'の番');
  } else if(e.type==='play' && self) burst();
}
function lockPresentation(locked) {
  presenting=locked;
  for(const part of document.querySelectorAll('main,header')) part.inert=locked;
}
function refresh(next,reset=false) {
  const event=next.last;
  clearTimeout(endTimer);
  stopFx();
  lockPresentation(false);
  if(reset) {
    selection=[];
    first=next.first??next.turn;
  } else if(event && event.player===next.seat && event.type!=='draw') selection=[];
  board=next;
  if(!live()) selection=[];
  selection=selection.filter(id=>byId(id));
  const remaining=rated&&live()?next.pauseMs:reset?0:REVEAL_MS;
  if(event?.attempts && !next.reason && remaining>0) {
    if(modal.open) closeDialog();
    lockPresentation(true);
    updateClock();
    reveal(event,nameOf(event.player),remaining,()=>{
      lockPresentation(false);
      paintBoard(false);
    });
    return;
  }
  paintBoard(reset);
}
function paintBoard(reset) {
  const event=board.last;
  if(rated) $('rate').textContent=account.me.rating;
  hints=assists(board.hand,board.field);
  field();renderHand();renderHints();renderSelection();
  $('status').textContent=event?describe(event):rated?'レート戦　1手15秒':'CPU練習　時間制限なし';
  if(event&&!reset&&!board.reason) feedback(event);
  if(!live()) {
    if(reset) return result();
    if(modal.open) closeDialog();
    lockPresentation(true);
    const won=board.winner===board.seat;
    if(won) burst(true,$('field'));
    sfx(won?'win':'lose');
    endTimer=setTimeout(()=>{lockPresentation(false);result();},FINISH_MS);
  } else if(!rated) scheduleCpu();
}

// Practice and ranked play share the same public view. Only the local game retains the full deck.
function practiceView(seat) {
  const g=practiceGame;
  return {seat,opponent:{cpu,name:CPU_NAMES[cpu]},hand:g.hands[seat],opponentCount:g.hands[1-seat].length,
    next:g.turnNo===1?[]:g.deck.slice(0,4),deckCount:g.deck.length,field:g.field,turn:g.turn,turnNo:g.turnNo,
    drawn:g.drawn,failures:g.failures,winner:g.winner,last:g.events.at(-1),events:g.events};
}
function startPractice() {
  clearTimeout(cpuTimer);clearTimeout(polling);
  closeDialog();waiting=false;rated=false;pending=false;pausedUntil=0;
  lobby?.toggle(false);
  practiceGame=createGame();
  practiceGame.events=[];
  refresh(practiceView(0),true);
}
function scheduleCpu() {
  clearTimeout(cpuTimer);
  if(rated||mine()||!live()||waiting||presenting||modal.open) return;
  cpuTimer=setTimeout(()=>{
    if(rated||mine()||!live()||waiting||presenting||modal.open) return;
    const v=practiceView(1);
    const action=cpuAction({...v,failures:v.failures[1]},cpu);
    practiceAction(action);
  },board.last?.type==='draw'?800:board.last?.attempts?850:board.last?.type==='penalty'?1800:1450);
}
function practiceAction(action) {
  const event=applyAction(practiceGame,action);
  const {events}=practiceGame;
  events.push({...event,seq:events.length+1,drawCount:event.draws.length,draws:event.player?[]:event.draws});
  refresh(practiceView(0));
}
function act(type) {
  if(!active()) return;
  const action=type==='play'?{type,ids:[...selection]}:{type};
  if(rated) return request('action',{...action,gameId:board.gameId,version:board.version});
  try { practiceAction(action); } catch(e) {toast(e.message);}
}

function closeDialog() {
  showing='';
  if(modal.open) modal.close();
}
function dialog(id,title,body,buttons=[],locked=false) {
  showing=id;
  $('heading').textContent=title;
  $('body').innerHTML=body;
  $('close').hidden=locked;
  $('foot').replaceChildren();
  for(const [label,fn,css] of buttons) {
    const button=document.createElement('button');
    button.textContent=label;button.className=css||'';button.onclick=fn;
    $('foot').append(button);
  }
  if(!modal.open) modal.showModal();
  modal.scrollTop=0;
}
function chooseCpu() {
  if(rated) return;
  const notes={max:'積極的に全出し。大当たりを狙う。',balanced:'分け切りとチャレンジを使い分ける。',strategic:'こちらの残り枚数を読み、27枚勝ちも狙う。',gold:'切り札を残してあがりを計画。山札の予告も使い、27枚勝ちと両方を狙う。'};
  dialog('cpu','CPU練習','<p>時間制限なし。相手を選ぶと新しい対局が始まります。</p>'+
    Object.keys(CPU_NAMES).map(key=>'<button data-cpu="'+key+'" class="choice '+(key===cpu?'active':'')+'"><b>'+CPU_NAMES[key]+
      '　R '+Math.round(account?.cpus[key]??INITIAL_RATINGS[key])+'</b><small>'+notes[key]+'</small></button>').join(''));
  for(const el of $('body').querySelectorAll('[data-cpu]')) el.onclick=()=>{
    cpu=el.dataset.cpu; save('cpu',cpu); startPractice();
  };
}

function help() {
  dialog('help','遊び方',`
    <p>手札が<strong>0枚で「あがり」</strong>、<strong>27枚で「ドパミネーション」</strong>。どちらかを先に達成すると勝利！</p>
    <h3>手札をタップして「出す」</h3>
    <p>1〜3枚は左からつないで素数を作ろう。Aは1、T・J・Q・Kは10〜13。例えばQKは1213。場があれば同じ枚数で、もっと大きい数を出そう。</p>
    <p>場を流して続けて出せるのは、57のグロタンカットと1枚出しのX。Xは1枚の場か空場で使えるよ。2〜3枚のXは最大の素数になるように0〜13に自動変換。</p>
    <h3>ドローとドパリティ</h3>
    <p>1手番に1枚、出す前にドローできる。先手の初手が終わると、次の山札が4枚まで見えるよ。パスすると場が流れて相手の番。</p>
    <p>素数にならない手やチャレンジ失敗は<strong>ドパリティ</strong>。札は手元に残り、選択枚数ぶん最大3枚を引いて相手の番。27枚を狙うチャンス！</p>
    <h3>ドパチャレンジMAX</h3>
    <p>4枚以上は必ずシャッフル。場を超える並びから末尾1・3・7・9を優先して抽選。<strong>MAX</strong> で手札を全部並べて、もう一度出札ボタンで勝負！ 1枚でも戻すと通常のチャレンジになるよ。</p>
    <p>全出しでXなしの場合、3の倍数か、2・4・5・6・8・T・Qだけなら仮のAが付く。足して3の倍数ならもう1枚。Aも一緒にシャッフルし、手札枚数には数えない。</p>
    <h3>ドパゲージとアシスト</h3>
    <p>Xがあればゲージに応じて最大7回挑戦。3の倍数を避け、当たった中で最大の素数を出す。Xなしは1回。ゲージをタップすると内訳が見られるよ。</p>
    <p>分け切りは、残りが全部1〜3枚の素数・57・単独Xに分けられる候補。勝てるかは相手の返し次第。「大きい素数」もタップで選べるよ。</p>
  `,[['遊ぶ',closeDialog,'primary']]);
}
function meter() {
  const n=board.opponentCount,d=Math.min(n,27-n);
  const add=gauge(n,0)-1,miss=board.failures[board.seat];
  dialog('meter','ドパゲージ',`
    <div class="score">${power()} / 7</div>
    <p>ドパジョーカー入りなら、次のチャレンジは最大 <strong>${power()}回</strong>。異なる代入で試し、当たった中で最大の数を出します。Xなしは1回です。</p>
    <h3>いまの内訳</h3><p>基本 1回　＋　相手の接近 ${add}回　＋　失敗 ${miss}回</p>
    <p>相手は勝利まであと${d}枚。0枚か27枚まで9・6・3枚以内になるたびに1回ずつ加算します。自分のチャレンジ失敗でさらに1回分増え、成功で失敗分だけリセットされます。</p>
  `,[['閉じる',closeDialog]]);
}
function logEntry(e) {
  const assigned=e.assigned?.length?'　X='+e.assigned.join(', '):'';
  const drawn=e.draws.length?'　獲得 '+rankText(e.draws):'';
  const bonus=e.bonus?'　仮A × '+e.bonus:'';
  const labels=e.cards.map(c=>rank(c.rank));
  for(const i of e.bonusIndices||[]) labels.splice(i,0,'<strong>Ⓐ</strong>');
  const trials=e.player===board.seat&&e.trials?.length>1?
    '<details><summary>抽選結果を見る</summary>'+e.trials.map(t=>'<div>'+(t.prime?'★ ':'・ ')+t.number+'</div>').join('')+'</details>':'';
  return '<div class="row"><small>'+esc(describe(e))+'</small><div class="log">'+labels.join('')+assigned+bonus+drawn+'</div>'+trials+'</div>';
}
function history() {
  dialog('history','直近のアクション',board.events.length?
    board.events.slice(-10).reverse().map(logEntry).join(''):'まだアクションがありません。',[['戻る',live()?closeDialog:result]]);
}
function restart() {
  if(!live()) return result();
  if(rated) dialog('resign','降参しますか？','この対局は負けとなり、レートが変動します。時計は進んでいます。',[
    ['対局に戻る',closeDialog],['降参する',()=>request('resign',{gameId:board.gameId}),'primary']]);
  else dialog('restart','配り直しますか？','今の練習を終えて、新しい配札で始めます。',[
    ['続ける',closeDialog],['やり直す',startPractice,'primary']]);
}

function result() {
  if(live()) return;
  clearTimeout(endTimer);
  const won=board.winner===board.seat;
  const why=winLabel()+(board.reason?'':'（'+winCount()+'枚）');
  const points=rated?'<p>レート　<strong>'+account.me.rating+'（'+(board.delta>0?'+':'')+board.delta+'）</strong></p>':'';
  const again=rated?async()=>{if(await request('leave',{}))rankDialog();}:startPractice;
  const back=rated?()=>request('leave',{}):chooseCpu;
  const line=board.last&&!board.reason?logEntry(board.last):'';
  dialog('result','対局結果','<div class="result"><div class="score">'+(won?'WIN !':'LOSE')+'</div><p>'+esc(nameOf(board.winner))+'の勝利　'+why+'</p>'+points+'</div>'+line+
    '<button id="logs" class="choice">直近のアクションを見る</button>',[
      [rated?'練習に戻る':'CPUを選ぶ',back],[rated?'次のレート戦':'もう一局',again,'gold']]);
  $('logs').onclick=history;
}

function rankDialog() {
  if(rated) return live()?restart():result();
  if(localOnly||!connected) {
    const link=localOnly?'<p><a href="https://greenplus.github.io/dopa/" target="_blank" rel="noopener">公式ページで遊ぶ</a></p>':'';
    dialog('offline','レート戦','<p>対戦サーバーに接続できません。CPU練習はこのまま遊べます。</p>'+link,
      [['練習に戻る',closeDialog],...(!localOnly?[['再接続',openRank,'primary']]:[])]);
    return;
  }
  const me=account.me;
  lobby.toggle(true);
  dialog('rank','レート戦',`
    <div class="lobby-stats">
      <div class="score">R ${me.rating}</div>
      <span>${me.wins}勝　${me.losses}敗</span>
      <span class="online">オンライン <b id="lobby-count">–</b>人</span>
    </div>
    ${connection.notice()?'<p class="alert">'+connection.notice()+'</p>':''}
    <div class="account-nav">
      <button id="ranking">${icon('cup')}ランキング</button>
      <button id="records">${icon('history')}対戦履歴</button>
      <button id="transfer">${icon('lock')}引き継ぎコード</button>
    </div>
    ${server&&!me.name&&!me.hasCode?'<p><small>以前の<a href="'+esc(server)+'" target="_blank" rel="noopener">対戦版</a>の戦績を使うには、そちらで引き継ぎコードを発行し、ここで入力してください。</small></p>':''}
    <label>プレイヤー名<input id="name" maxlength="20" autocomplete="nickname" value="${esc(me.name)}" placeholder="ゲスト"></label>
    <p id="queue-note"></p>
    <p><small>1手<strong>15秒</strong>。時間切れで自動パス。効果音オンで残り5秒から音が鳴ります。演出中は時計が止まります。</small></p>
    <p><small>CPU戦も成績に含みます。降参・60秒間の切断は負けです。対局後は名前・レート・勝敗がランキングに公開されます。</small></p>
  `,[['戻る',closeDialog],['対戦相手を探す',joinRated,'primary']]);
  lobby.display();
  $('ranking').onclick=()=>profile.ranking();
  $('records').onclick=()=>profile.records();
  $('transfer').onclick=profile.transfer;
  $('name').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing) joinRated();};
}

function joinRated() {
  unlockAudio();
  return request('join',{name:$('name').value,tab:lobby.tab});
}
async function openRank() {
  if(localOnly||rated) return rankDialog();
  dialog('connecting','レート戦','<p>対戦サーバーに接続しています…</p>');
  if(!connected) await request('state');
  if(connected&&showing==='connecting') await lobby.toggle(true);
  if(showing==='connecting'&&!waiting&&!rated) rankDialog();
}

function updateClock() {
  if(waiting && $('seconds')) $('seconds').textContent=clockText(clockEnd-Date.now());
  if(pausedUntil && Date.now()>=pausedUntil) {
    pausedUntil=0;
    if(!presenting) renderSelection();
  }
  const show=rated && live() && !presenting && !waiting && !pausedUntil;
  const gauge=$('time-gauge'), timer=$('timer');
  gauge.hidden=!show;
  if(!show) { timer.textContent='';return; }
  const ms=Math.min(15000,Math.max(0,clockEnd-Date.now()));
  const seconds=Math.ceil(ms/1000);
  timer.textContent=clockText(ms);
  timer.classList.toggle('urgent',seconds<=5);
  gauge.classList.toggle('urgent',seconds<=5);
  gauge.classList.toggle('theirs',!mine());
  gauge.style.setProperty('--remaining',ms/15000);
  gauge.setAttribute('aria-valuenow',seconds);
  gauge.setAttribute('aria-valuetext',seconds+'秒');
  if(mine() && seconds>0 && seconds<=nextWarning) {
    nextWarning=seconds-1;
    sfx(seconds===1?'lastSecond':'countdown');
  }
}
function sync(state) {
  account=state;
  lobby.display(state.online);
  if(state.status!=='finished') $('rate').textContent=state.me.rating;
  if(state.status==='idle') {
    if(rated) startPractice();
    else if(waiting) { waiting=false; closeDialog();scheduleCpu(); }
    return;
  }
  clearTimeout(cpuTimer);
  lobby.toggle(true);
  if(state.status==='waiting') {
    waiting=true;clockEnd=Date.now()+state.waitMs;
    if(showing!=='waiting') dialog('waiting','対戦相手を探しています','<div id="seconds" class="score"></div><p>待ち時間が終わるとCPU戦が始まります。</p>',
      [['キャンセル',()=>request('cancel',{})]],true);
    updateClock();return;
  }
  const m=state.match;
  const fresh=!rated||board.gameId!==m.gameId;
  const wasPaused=pausedUntil>0;
  pausedUntil=m.pauseMs?Date.now()+m.pauseMs:0;
  const turn=m.gameId+':'+m.turnNo;
  const expires=(pausedUntil||Date.now())+m.remainingMs;
  if(clockTurn!==turn) {
    clockTurn=turn;
    nextWarning=5;
    clockEnd=expires;
  } else clockEnd=Math.min(clockEnd,expires);
  waiting=false;rated=true;
  if(fresh||m.version!==board.version) {
    if(fresh||state.status==='finished') closeDialog();
    refresh(m,fresh);
  } else if(wasPaused&&!pausedUntil&&!presenting) renderSelection();
  updateClock();
}
async function request(path,body,custom) {
  if(localOnly||pending) return false;
  clearTimeout(polling);
  const key=++req;
  if(body||custom) {
    pending=true;renderSelection();
    $('modal').setAttribute('aria-busy','true');
    for(const el of modal.querySelectorAll('button')) el.disabled=true;
  }
  try {
    const res=await connection.request(path,path==='restore'?{...body,tab:lobby.tab}:body);
    const json=await res.json();
    if(key!==req) return false;
    if(!res.ok) throw Object.assign(new Error(json.error||'対戦情報の取得に失敗しました。'),{http:res.status});
    connected=true;pending=false;
    if(custom) custom(json);
    else sync(json);
    return true;
  } catch(e) {
    if(key!==req) return false;
    if(!e.http) connected=false;
    const message=/[ぁ-龠]/.test(e.message)?e.message:'通信できません。接続を確認してください。';
    if(modal.open && !(showing==='cpu' && path==='state' && !rated)) {
      if(!$('error')) $('body').insertAdjacentHTML('beforeend','<p class="alert" id="error"></p>');
      $('error').textContent=message;
    } else if(rated||body) toast(message);
    if(path==='join'&&!e.http) waiting=true;
    return false;
  } finally {
    if(key===req) {
      pending=false;
      if(body||custom) {
        renderSelection();
        modal.removeAttribute('aria-busy');
        for(const el of modal.querySelectorAll('button')) el.disabled=false;
      }
      if(waiting||(rated&&live())) polling=setTimeout(()=>request('state'),connected?380:900);
    }
  }
}

const profile=makeAccountMenu({dialog,request,rankDialog,me:()=>account.me,esc,toast});
insertIcons();settings(sound,detox);
if(lobby) $('online-count').parentElement.hidden=false;
window.addEventListener('pointerdown',unlockAudio,{passive:true});
window.addEventListener('keydown',unlockAudio);
$('sound').onclick=()=>{sound=!sound;save('sound',sound?'on':'off');settings(sound,detox);unlockAudio();sfx('draw');};
$('detox').onclick=()=>{detox=!detox;save('detox',detox?'on':'off');settings(sound,detox);toast('デトックスモード '+(detox?'ON':'OFF'));};
$('close').onclick=closeDialog;
modal.oncancel=e=>{ if(waiting||pending) e.preventDefault(); else showing=''; };
modal.onclose=()=>{
  // Keep a recovery code out of the document once its dialog is dismissed.
  if(modal.open) return;
  $('body').replaceChildren();$('foot').replaceChildren();
  if(!rated&&!waiting) {lobby?.toggle(false);scheduleCpu();}
};
$('help').onclick=help;
$('cpu').onclick=chooseCpu;
$('meter').onclick=meter;
$('history').onclick=history;
$('restart').onclick=restart;
$('practice').onclick=()=>rated?restart():chooseCpu();
$('rank').onclick=openRank;
if(server) {
  $('home').hidden=false;
  $('home').onclick=()=>{
    if(waiting||pending||rated&&live()) return toast('対戦中は表紙に戻れません。');
    if(parent===window) location.replace('./');
    else parent.postMessage('dopa:home',location.origin);
  };
}
$('hand').onclick=toggleCard;
$('selection').onclick=toggleCard;
$('clear').onclick=()=>choose([]);
$('max').onclick=()=>choose(board.hand.map(c=>c.id));
$('draw').onclick=()=>act('draw');
$('pass').onclick=()=>act('pass');
$('play').onclick=()=>act('play');
document.querySelector('.assist').onclick=e=>{
  const el=e.target.closest('button');
  if(!el) return;
  if(el.hasAttribute('data-max')) {
    if($('max').disabled) toast('今の場ではMAXを出せません。');
    else $('max').click();
  } else choose(hints[el.dataset.suggest][el.dataset.n].ids);
};
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!modal.open) choose([]);
});
matchMedia('(max-width:680px)').addEventListener('change',renderHand);
startPractice();
setInterval(updateClock,100);
if(mode==='rank') openRank();
else {
  if(mode==='practice') chooseCpu();
  if(!localOnly) request('state');
}
