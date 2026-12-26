import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DATABASE, defaultDataDir, expectedScore, fixedRatings } from '../accounts.mjs';
import { CPU_NAMES } from '../public/assist.mjs';

// Empirical performance rating against the opponents actually faced.
// Without both wins and losses there is no finite maximum-likelihood estimate.
function performance(humanRatings, wins) {
  if (wins === 0 || wins === humanRatings.length) return null;
  let low = Infinity, high = -Infinity;
  for (const rating of humanRatings) {
    low = Math.min(low, rating - 5000);
    high = Math.max(high, rating + 5000);
  }
  for (let step = 0; step < 40; ++step) {
    const middle = (low + high) / 2;
    const expected = humanRatings.reduce((sum, human) => sum + expectedScore(middle, human), 0);
    if (expected < wins) low = middle;
    else high = middle;
  }
  return Math.round((low + high) / 2);
}

export function review(db, since = 0, fixed = {}) {
  const rows = db.prepare(`SELECT before0 AS human, before1 AS cpuRating, winner, first_seat, reason
    FROM results WHERE cpu=? AND p1 IS NULL AND finished_ms>=?`);
  const current = db.prepare('SELECT rating FROM cpus WHERE key=?');
  return Object.keys(CPU_NAMES).map(key => {
    const games = rows.all(key, since);
    const wins = games.reduce((n, row) => n + row.winner, 0);
    const expected = games.reduce((n, row) => n + expectedScore(row.cpuRating, row.human), 0);
    const pct = x => games.length ? Math.round(x * 1000 / games.length) / 10 : null;
    return {
      key, name: CPU_NAMES[key], current: Math.round(fixed[key] ?? current.get(key).rating),
      fixed: Object.hasOwn(fixed, key),
      games: games.length, wins, losses: games.length - wins,
      first: games.filter(row => row.first_seat === 1).length,
      resign: games.filter(row => row.reason === 'resign').length,
      disconnect: games.filter(row => row.reason === 'disconnect').length,
      winPct: pct(wins), expectedPct: pct(expected),
      candidate: performance(games.map(row => row.human), wins),
    };
  });
}

export function adjust(db, key, target, fixed = {}) {
  if (!Object.hasOwn(CPU_NAMES, key) || !Number.isSafeInteger(target)) throw new Error('CPUキーと整数レートを指定してください。');
  if (Object.hasOwn(fixed, key)) throw new Error('固定中のCPUです。先に固定設定を解除してください。');
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = db.prepare('SELECT rating FROM cpus WHERE key=?').get(key)?.rating;
    if (previous === undefined) throw new Error('未登録のCPUです。先にサーバーを起動してください。');
    db.prepare('UPDATE cpus SET rating=? WHERE key=?').run(target, key);
    db.prepare('INSERT INTO cpu_adjustments(changed_ms,cpu,previous,updated) VALUES(?,?,?,?)')
      .run(Date.now(), key, previous, target);
    db.exec('COMMIT');
    return { key, previous, updated: target };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function main(args) {
  const usage = 'node scripts/cpu-review.mjs [--since YYYY-MM-DD] [--json] または --set CPUキー 整数レート';
  if (args.includes('--help')) return console.log(usage);
  const write = args[0] === '--set';
  const json = args.includes('--json');
  let since = 0;
  if (write) {
    if (args.length !== 3 || !/^-?\d+$/.test(args[2])) throw new Error(usage);
  } else {
    const opts = args.filter(s => s !== '--json');
    if (opts.length) {
      if (opts.length !== 2 || opts[0] !== '--since' || !/^\d{4}-\d\d-\d\d$/.test(opts[1])) throw new Error(usage);
      since = Date.parse(opts[1] + 'T00:00:00Z');
      if (!Number.isFinite(since) || new Date(since).toISOString().slice(0,10) !== opts[1]) throw new Error('日付を確認してください。');
    }
  }
  const file = join(defaultDataDir(), DATABASE);
  if (!existsSync(file)) throw new Error('対戦データがありません。データフォルダの設定を確認してください。');
  const db = new DatabaseSync(file, { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const fixed = fixedRatings();
    if (write) {
      const result = adjust(db, args[1], Number(args[2]), fixed);
      console.log(CPU_NAMES[result.key], result.previous, '→', result.updated);
    } else {
      const rows = review(db, since, fixed);
      if (json) console.log(JSON.stringify(rows, null, 2));
      else {
        console.table(rows.map(row => ({
          キー: row.key, CPU: row.name, 現在: row.current, 固定: row.fixed ? '有' : '',
          対局: row.games, 勝: row.wins, 敗: row.losses, 先手: row.first,
          降参: row.resign, 切断: row.disconnect, '勝率%': row.winPct ?? '–',
          '期待%': row.expectedPct ?? '–', 候補: row.candidate ?? '–',
        })));
        console.log('対人レート戦のみ。候補は勝敗の両方がある場合の推定値です。自動変更は行いません。');
      }
    }
  } finally {
    db.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
