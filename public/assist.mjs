import { evaluateSmall, gauge, preview } from './engine.mjs';
import { goldAction } from './gold.mjs';

export const CPU_NAMES = Object.freeze({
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
export function assists(hand, field = null) {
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
export function cpuAction(view, profile = 'balanced', rng = Math.random) {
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
