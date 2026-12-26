import { gauge, preview } from './engine.mjs';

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

export function goldAction(view, analyse, longReply) {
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
