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

export function canChallenge(cards, bonus, field) {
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
export function legalOrders(tokens, fieldNumber = '') {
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

export function challenge(cards, bonus, field, limit, isPrime, rng) {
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
