import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { applyAction, createGame } from '../public/engine.mjs';
import { cpuAction, CPU_NAMES } from '../public/assist.mjs';

export const CPUS = ['max', 'balanced', 'strategic', 'gold'];
export const PAIRS = CPUS.flatMap((left, i) => CPUS.slice(i + 1).map(right => [left, right]));
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPORTS = 'reports/selfplay/';
const SEED = 'dopa-v1-initial-35b2a301';
const DEALS = 1000;
const REPS = 5000;
const digest = data => createHash('sha256').update(data).digest('hex');
const read = path => readFileSync(resolve(ROOT, path));
const sum = xs => xs.reduce((a, b) => a + b, 0);
const fmt = n => n.toFixed(1);
const pct = n => (100 * n).toFixed(2) + '%';

// Independent sfc32 streams for each source of randomness. A change in a
// profile's decision count cannot consume a random number from the shuffler.
export function stream(seed, label) {
  const key = createHash('sha256').update(seed + '/' + label).digest();
  let a = key.readInt32LE(0), b = key.readInt32LE(4);
  let c = key.readInt32LE(8), d = key.readInt32LE(12);
  function next() {
    const t = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (((c << 21) | (c >>> 11)) + t) | 0;
    return (t >>> 0) / 4294967296;
  }
  for (let i = 0; i < 20; ++i) next();
  return next;
}

export function opening(seed) {
  const game = createGame(stream(seed, 'deal'));
  game.turn = Math.floor(stream(seed, 'first')() * 2);
  return game;
}

export function viewFor(game) {
  const i = game.turn;
  return {
    hand: game.hands[i], opponentCount: game.hands[1 - i].length,
    field: game.field, deckCount: game.deck.length, drawn: game.drawn,
    next: game.turnNo === 1 ? [] : game.deck.slice(0, 4), failures: game.failures[i],
    turn: i, turnNo: game.turnNo, winner: game.winner,
  };
}

function play(game, seed, pair, leg) {
  const seats = leg === 0 ? pair : [pair[1], pair[0]];
  const first = game.turn;
  const shuffle = stream(seed, 'hnp');
  const decisions = [stream(seed, 'seat0'), stream(seed, 'seat1')];
  let actions = 0;
  while (game.winner === null) {
    // This is a diagnostic stop, never a scored draw or a silently excluded game.
    if (++actions > 10000) throw new Error('対局未完了 ' + [seed, ...seats].join(' '));
    const i = game.turn;
    const action = cpuAction(viewFor(game), seats[i], decisions[i]);
    applyAction(game, action, shuffle);
  }
  const finish = game.hands[game.winner].length;
  if (finish !== 0 && finish !== 27) throw new Error('勝利条件不一致 ' + seed);
  return {
    seed, leg, seat0: seats[0], seat1: seats[1], first, winner: seats[game.winner],
    finish, turns: game.turnNo, actions,
  };
}

export function playDeal(seed, pairs = PAIRS) {
  const initial = opening(seed);
  const rows = [];
  for (const pair of pairs) {
    if (pair.some(cpu => !Object.hasOwn(CPU_NAMES, cpu))) throw new Error('未実装のCPU ' + pair);
    for (const leg of [0, 1]) rows.push(play(structuredClone(initial), seed, pair, leg));
  }
  return rows;
}

// Complete, balanced schedule. The score equation for each player's log
// strength is observed minus expected wins. The largest eigenvalue of the
// per-game information matrix is at most N/4 for this complete graph.
export function fitRatings(pairWins, gamesPerPair) {
  const n = CPUS.length;
  const b = Array(n).fill(0);
  const pairs = PAIRS.map(pair => pair.map(cpu => CPUS.indexOf(cpu)));
  for (let step = 0; step < 5000; ++step) {
    const gradient = Array(n).fill(0);
    for (const [key, [i, j]] of pairs.entries()) {
      const error = pairWins[key] / gamesPerPair - 1 / (1 + Math.exp(b[j] - b[i]));
      gradient[i] += error;
      gradient[j] -= error;
    }
    if (gradient.every(x => Math.abs(x) < 1e-11)) {
      const center = sum(b) / n;
      return b.map(x => 1500 + 400 * (x - center) / Math.LN10);
    }
    for (let i = 0; i < n; ++i) b[i] += 4 * gradient[i] / n;
  }
  throw new Error('レート推定が収束しませんでした。');
}

export function roundRatings(estimates) {
  const ints = estimates.map(Math.round);
  const offset = 1500 * estimates.length - sum(ints);
  const order = estimates.map((x, i) => ({i, error: (x - ints[i]) * Math.sign(offset)}))
    .sort((a, b) => b.error - a.error);
  for (let k = 0; k < Math.abs(offset); ++k) ints[order[k].i] += Math.sign(offset);
  return ints;
}

function interval(values) {
  values.sort((a, b) => a - b);
  function quantile(p) {
    const x = p * (values.length - 1);
    const lower = Math.floor(x);
    return values[lower] + (x - lower) * (values[Math.ceil(x)] - values[lower]);
  }
  return [quantile(0.025), quantile(0.975)];
}

// Each draw retains both legs and all six matchups of the same opening.
function bootstrap(blocks, rng) {
  const ratings = CPUS.map(() => []);
  const winRates = PAIRS.map(() => []);
  const leads = [];
  for (let b = 0; b < REPS; ++b) {
    const wins = PAIRS.map(() => 0);
    let first = 0;
    for (let i = 0; i < blocks.length; ++i) {
      const block = blocks[Math.floor(rng() * blocks.length)];
      for (let k = 0; k < wins.length; ++k) wins[k] += block.wins[k];
      first += block.first;
    }
    const total = 2 * blocks.length;
    fitRatings(wins, total).forEach((x, i) => ratings[i].push(x));
    wins.forEach((x, k) => winRates[k].push(x / total));
    leads.push(first / (PAIRS.length * total));
  }
  return { ratings: ratings.map(interval), pairs: winRates.map(interval), first: interval(leads) };
}

function summarize(deals) {
  const blocks = deals.map(rows => ({
    wins: PAIRS.map(([left], k) => rows.slice(2 * k, 2 * k + 2).filter(r => r.winner === left).length),
    first: rows.filter(r => r.winner === (r.first ? r.seat1 : r.seat0)).length,
  }));
  const wins = PAIRS.map((_, k) => sum(blocks.map(b => b.wins[k])));
  const raw = fitRatings(wins, 2 * deals.length);
  const rounded = roundRatings(raw);
  const ci = bootstrap(blocks, stream(SEED, 'bootstrap'));
  const all = deals.flat();
  const players = CPUS.map((key, i) => {
    const games = all.filter(r => r.seat0 === key || r.seat1 === key);
    const won = games.filter(r => r.winner === key);
    const zero = won.filter(r => !r.finish).length;
    return {
      key, name: CPU_NAMES[key], estimate: raw[i], interval: ci.ratings[i], rating: rounded[i],
      games: games.length, wins: won.length, zero, full: won.length - zero,
      firstWins: won.filter(r => (r.first ? r.seat1 : r.seat0) === key).length,
    };
  });
  const pairs = PAIRS.map(([a, b], k) => ({
    a, b, wins: wins[k], games: 2 * deals.length, interval: ci.pairs[k],
    expected: 1 / (1 + 10 ** ((raw[CPUS.indexOf(b)] - raw[CPUS.indexOf(a)]) / 400)),
    split: [2, 1, 0].map(v => blocks.filter(x => x.wins[k] === v).length),
  }));
  return {
    seed: SEED, deals: deals.length, games: all.length, bootstrap: REPS,
    firstWins: sum(blocks.map(b => b.first)), firstInterval: ci.first,
    zero: sum(players.map(p => p.zero)), full: sum(players.map(p => p.full)),
    players, pairs,
  };
}

function report(s) {
  const lines = [
    '# ドパ素数大富豪　CPUの初期レート',
    '',
    '4種のCPUを同じ配札で総当たりさせました。数値はこのルールと対戦相手の範囲での相対評価です。人間の実力との対応は未検証です。',
    '',
    '## 初期値と勝ち方',
    '',
    '| CPU | 初期値 | 推定値 | 95%区間 | 勝数 / 局数 | 勝率 | 先手勝率 | 後手勝率 | 0枚勝ち | 27枚勝ち |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const p of s.players.toSorted((a, b) => b.estimate - a.estimate)) {
    lines.push('| ' + [p.name, p.rating, fmt(p.estimate), p.interval.map(fmt).join('～'),
      p.wins + ' / ' + p.games, pct(p.wins / p.games), pct(2 * p.firstWins / p.games),
      pct(2 * (p.wins - p.firstWins) / p.games), p.zero, p.full].join(' | ') + ' |');
  }
  lines.push('',
    '全' + s.games + '局で先手が' + s.firstWins + '勝、先手勝率は' + pct(s.firstWins / s.games)
      + '（95%区間 ' + s.firstInterval.map(pct).join('～') + '）。0枚勝ちが' + s.zero
      + '局、27枚勝ちが' + s.full + '局でした。全局が終局し、引き分けや除外局はありません。',
    '',
    '## 対戦相性',
    '',
    '左のCPUから見た勝率です。「2勝 / 1勝 / 0勝」は同じ配札の2局で左が何勝したかを配札数で示します。予測値は4種の推定値から計算した勝率です。実測との差には標本誤差も含まれます。',
    '',
    '| 左 | 右 | 勝数 / 局数 | 実測 | 95%区間 | 予測 | 2勝 / 1勝 / 0勝 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const p of s.pairs) {
    lines.push('| ' + [CPU_NAMES[p.a], CPU_NAMES[p.b], p.wins + ' / ' + p.games, pct(p.wins / p.games),
      p.interval.map(pct).join('～'), pct(p.expected), p.split.join(' / ')].join(' | ') + ' |');
  }
  lines.push('',
    '## 比較条件と集計',
    '',
    '- 開発用と分離した' + s.deals + '配札を使い、各配札で全6組を2局ずつ実行しました。座席ごとの手札と山札の順番、先手の座席を固定し、2局目でCPUだけを入れ替えました。',
    '- 54枚・初期11枚で0枚または27枚が勝利です。実際のゲームと同じ cpuAction と applyAction を使用し、各CPUに自分の手札、相手枚数、場、公開情報だけを渡しました。山札予告は先手の第1手番中は非公開で、以降は最大4枚です。',
    '- 全CPUで同じ合法手判定と1～3枚のカード知識を使いました。MAX好きは全出し、バランスは分け切りと挑戦の使い分け、戦略派は相手の残り枚数に応じた応手も重視します。ドパゴールドは場を流せる札と最後の出札を残す手順を探索します。',
    '- CPUごとの探索条件はゲーム本体と共通です。思考待ち演出や通信待ち、レート戦の15秒タイマーは省略し、判断を完了まで呼び出しました。違反手や1万操作超過は実験を停止する設定です。',
    '- 勝率を 1 / (1 + 10^((相手レート − 自分レート) / 400)) とするBradley–Terryモデルの最尤推定です。全6組を同時に当てはめ、4種の平均を1500に固定しました。先後は同数です。個別の相性や先手の係数は入れていません。',
    '- 初期値は四捨五入し、合計が6000からずれた場合のみ、丸め誤差が小さくなる順に1ずつ調整します。',
    '- 95%区間は配札単位のブートストラップです。各配札の全12局を一緒に復元抽出し、' + s.bootstrap
      + '回の再推定の2.5・97.5パーセンタイルを取りました。区間は個別の指標ごとで、多重比較の補正はしていません。',
    '',
    '## 再現方法',
    '',
    'ゲームのフォルダで `node scripts/selfplay.mjs --verify` を実行すると、全局を再現して記録と照合します。'
      + '`node scripts/selfplay.mjs --record` は記録と public/cpu-ratings.mjs を更新します。',
    '',
    '- 基準seedは `' + s.seed + '` です。末尾に /0001 から /' + s.deals
      + ' を付け、配札・先手・HNP・各座席のCPU判断に別々のsfc32乱数列を使いました。各局の開始時に同じ配札の乱数列を先頭に戻します。戦術によって抽選機会や乱数の消費数は変わります。',
    '- [全局の結果](results.csv) に配札seed、交換前後（leg 0/1）、座席のCPU、先手座席（0/1）、勝者、勝利時の手札枚数、手番数、ドローを含む操作数を保存しています。',
    '- [集計値とコードのSHA-256](summary.json) に丸め前の数値と検証用情報を保存しています。', '');
  return lines.join('\n');
}

function sourceHashes() {
  const files = ['public/engine.mjs', 'public/hnp.mjs', 'public/assist.mjs', 'public/gold.mjs', 'scripts/selfplay.mjs'];
  return Object.fromEntries(files.map(path => [path, digest(read(path))]));
}

function main(mode) {
  if (mode === '--pilot') {
    const pairs = PAIRS.filter(pair => pair.every(cpu => Object.hasOwn(CPU_NAMES, cpu)));
    const rows = Array.from({length: 10}, (_, i) => playDeal('dev-only-dopa/' + i, pairs)).flat();
    console.log('開発用 ' + rows.length + '局が完了しました。保存はありません。');
    return;
  }
  if (!['--record', '--verify'].includes(mode)) throw new Error('--pilot, --record, --verify のいずれかを指定してください。');
  const hashes = sourceHashes();
  const deals = [];
  for (let i = 1; i <= DEALS; ++i) {
    deals.push(playDeal(SEED + '/' + String(i).padStart(4, '0')));
    if (i % 100 === 0) console.log(i + '配札 / ' + i * 12 + '局完了');
  }
  const s = summarize(deals);
  const columns = Object.keys(deals[0][0]);
  const csv = [columns.join(','), ...deals.flat().map(r => columns.map(c => r[c]).join(','))].join('\n') + '\n';
  if (JSON.stringify(sourceHashes()) !== JSON.stringify(hashes)) throw new Error('集計中に実装が変化しました。');
  const module = '// See reports/selfplay/README.md for the paired trial and confidence intervals.\n' +
    'export const INITIAL_RATINGS = { ' + s.players.map(p => p.key + ': ' + p.rating).join(', ') + ' };\n';
  const outputs = {
    [REPORTS + 'results.csv']: csv,
    [REPORTS + 'README.md']: report(s),
    [REPORTS + 'summary.json']: JSON.stringify({...s, sourceSHA256: hashes, resultsSHA256: digest(csv)}, null, 2) + '\n',
    'public/cpu-ratings.mjs': module,
  };
  if (mode === '--record') mkdirSync(resolve(ROOT, REPORTS), {recursive: true});
  for (const [file, data] of Object.entries(outputs)) {
    if (mode === '--record') writeFileSync(resolve(ROOT, file), data);
    else if (!read(file).equals(Buffer.from(data))) throw new Error(file + ' が再現できません。');
  }
  console.log(mode === '--record' ? '保存完了' : '再現確認完了', module);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]);
