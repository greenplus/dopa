import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CPU_NAMES } from './public/assist.mjs';
import { INITIAL_RATINGS } from './public/cpu-ratings.mjs';

export const DATABASE = 'dopa.sqlite';
export const defaultDataDir = () => resolve(process.env.DOPA_DATA_DIR
  || process.env.RAILWAY_VOLUME_MOUNT_PATH || join(import.meta.dirname, 'data'));

export function fixedRatings() {
  return JSON.parse(process.env.DOPA_FIXED_CPU_RATINGS || '{}');
}

const CPU_KEYS = Object.keys(CPU_NAMES);
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeCode() {
  // 28 independent five-bit symbols. Grouping is only for transcription.
  return Array.from(randomBytes(28), b => ALPHABET[b & 31]).join('').match(/.{4}/g).join('-');
}

function digest(code) {
  const value = code.replace(/[\s-]/g, '').toUpperCase();
  if (value.length !== 28 || ![...value].every(c => ALPHABET.includes(c))) return null;
  return createHash('sha256').update('dopa/restore/' + value).digest('hex');
}

export function expectedScore(rating, opponent) {
  return 1 / (1 + 10 ** ((opponent - rating) / 400));
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function initialize(db, dir) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > 1) throw new Error('このデータベースには新しいサーバーが必要です。');
  if (!version) {
    db.exec(`
      CREATE TABLE players (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '',
        rating INTEGER NOT NULL DEFAULT 1500, wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0, code_hash TEXT UNIQUE
      ) STRICT;
      CREATE TABLE sessions (
        hash TEXT PRIMARY KEY, player INTEGER NOT NULL REFERENCES players(id)
      ) STRICT;
      CREATE TABLE cpus (
        key TEXT PRIMARY KEY, rating REAL NOT NULL
      ) STRICT;
      CREATE TABLE results (
        id INTEGER PRIMARY KEY, game_id TEXT NOT NULL UNIQUE, finished_ms INTEGER NOT NULL,
        p0 INTEGER NOT NULL REFERENCES players(id), p1 INTEGER REFERENCES players(id),
        cpu TEXT REFERENCES cpus(key), name0 TEXT NOT NULL, name1 TEXT NOT NULL,
        first_seat INTEGER NOT NULL CHECK(first_seat IN (0,1)),
        winner INTEGER NOT NULL CHECK(winner IN (0,1)),
        reason TEXT NOT NULL CHECK(reason IN ('zero','27','resign','disconnect')),
        before0 REAL NOT NULL, after0 REAL NOT NULL, before1 REAL NOT NULL, after1 REAL NOT NULL,
        CHECK((p1 IS NULL) <> (cpu IS NULL))
      ) STRICT;
      CREATE INDEX results_p0 ON results(p0, id);
      CREATE INDEX results_p1 ON results(p1, id);
      CREATE INDEX results_cpu ON results(cpu, finished_ms);
      CREATE TABLE cpu_adjustments (
        id INTEGER PRIMARY KEY, changed_ms INTEGER NOT NULL, cpu TEXT NOT NULL REFERENCES cpus(key),
        previous REAL NOT NULL, updated REAL NOT NULL
      ) STRICT;
    `);
    // Import legacy browser hashes exactly once, preserving the source file.
    const legacy = join(dir, 'ratings.json');
    if (existsSync(legacy)) {
      let data;
      try { data = JSON.parse(readFileSync(legacy, 'utf8')); }
      catch { throw new Error('ratings.json を読み込めません。移行を中断しました。'); }
      const invalid = new Error('ratings.json のプレイヤー情報を確認してください。移行を中断しました。');
      if (!data?.players || typeof data.players !== 'object' || Array.isArray(data.players)) throw invalid;
      const insert = db.prepare('INSERT INTO players(name,rating,wins,losses) VALUES(?,?,?,?)');
      const session = db.prepare('INSERT INTO sessions(hash,player) VALUES(?,?)');
      for (const [hash, p] of Object.entries(data.players)) {
        if (!/^[a-f0-9]{64}$/.test(hash) || typeof p?.name !== 'string'
          || ![p.rating, p.wins, p.losses].every(Number.isSafeInteger) || p.wins < 0 || p.losses < 0) throw invalid;
        session.run(hash, insert.run(p.name, p.rating, p.wins, p.losses).lastInsertRowid);
      }
    }
    db.exec('PRAGMA user_version = 1');
  }
  const seed = db.prepare('INSERT OR IGNORE INTO cpus(key,rating) VALUES(?,?)');
  for (const key of CPU_KEYS) {
    if (!Number.isFinite(INITIAL_RATINGS[key])) throw new Error('CPUの初期レートがありません。');
    seed.run(key, INITIAL_RATINGS[key]);
  }
}

export function openAccounts(dir, fixed = fixedRatings()) {
  for (const [key, value] of Object.entries(fixed)) {
    if (!CPU_KEYS.includes(key) || !Number.isSafeInteger(value)) {
      throw new Error('DOPA_FIXED_CPU_RATINGS にはCPU名と整数レートのJSONを指定してください。');
    }
  }
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, DATABASE));
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    transaction(db, () => initialize(db, dir));
  } catch (err) {
    db.close();
    throw err;
  }

  const session = db.prepare('SELECT player FROM sessions WHERE hash=?');
  const bind = db.prepare('INSERT INTO sessions(hash,player) VALUES(?,?)');
  const account = db.prepare('SELECT name,rating,wins,losses,code_hash IS NOT NULL AS hasCode FROM players WHERE id=?');
  const ratings = db.prepare('SELECT key,rating FROM cpus');
  const getId = hash => session.get(hash)?.player ?? null;
  function ensure(hash) {
    const id = getId(hash);
    if (id !== null) return id;
    const created = db.prepare('INSERT INTO players DEFAULT VALUES').run().lastInsertRowid;
    bind.run(hash, created);
    return created;
  }
  function player(id) {
    if (id === null) return { name: '', rating: 1500, wins: 0, losses: 0, hasCode: false };
    const row = account.get(id);
    return { ...row, hasCode: Boolean(row.hasCode) };
  }
  function cpus() {
    return Object.fromEntries(ratings.all().filter(row => CPU_KEYS.includes(row.key))
      .map(({ key, rating }) => [key, fixed[key] ?? rating]));
  }

  // Rank the whole field before paging. CPU win/loss counts refer only to
  // finished rated games against people. Rank by the same rounded R shown in play.
  const leaderboard = db.prepare(`WITH pool AS (
    SELECT id, name, NULL AS cpu, rating, wins, losses FROM players WHERE wins+losses>0
    UNION ALL
    SELECT NULL, NULL, c.key, c.value,
           count(r.id) FILTER (WHERE winner=1), count(r.id) FILTER (WHERE winner=0)
      FROM json_each(?) AS c LEFT JOIN results r ON r.cpu=c.key GROUP BY c.key
  ), ranked AS (
    SELECT name, cpu, rating, wins, losses, coalesce(id=?,0) AS self,
           rank() OVER (ORDER BY rating DESC) AS place,
           row_number() OVER (ORDER BY rating DESC, id, cpu) AS pos FROM pool
  )
  SELECT * FROM ranked WHERE pos BETWEEN ? AND ? OR self ORDER BY pos`);
  const eligible = db.prepare('SELECT count(*) AS n FROM players WHERE wins+losses>0');
  function ranking(id, requested) {
    const total = eligible.get().n + CPU_KEYS.length;
    const pages = Math.ceil(total / 10);
    const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, pages)) : 1;
    const start = 10 * (page - 1) + 1;
    const scores = Object.fromEntries(Object.entries(cpus()).map(([key,r]) => [key,Math.round(r)]));
    const rows = leaderboard.all(JSON.stringify(scores), id, start, start + 9);
    const mine = rows.find(row => row.self);
    return { page, pages, total, myRank: mine?.place ?? null, myPage: mine ? Math.ceil(mine.pos / 10) : null,
      items: rows.filter(row => row.pos >= start && row.pos < start + 10)
        .map(({place,name,cpu,rating,wins,losses,self})=>({
          place, name: cpu ? CPU_NAMES[cpu] : name, cpu: Boolean(cpu), rating, wins, losses, self: Boolean(self)
        })) };
  }

  function history(id, requested) {
    const total = db.prepare('SELECT count(*) AS n FROM results WHERE p0=? OR p1=?').get(id, id).n;
    const pages = Math.max(1, Math.ceil(total / 10));
    const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, pages)) : 1;
    const items = db.prepare(`SELECT * FROM results WHERE p0=? OR p1=? ORDER BY id DESC LIMIT 10 OFFSET ?`)
      .all(id, id, (page - 1) * 10).map(row => {
        const seat = row.p0 === id ? 0 : 1;
        return {
          date: new Date(row.finished_ms).toISOString(), opponent: row['name' + (1 - seat)], cpu: row.cpu,
          first: row.first_seat === seat, won: row.winner === seat, reason: row.reason,
          before: row['before' + seat], after: row['after' + seat],
          opponentBefore: Math.round(row['before' + (1 - seat)]),
          opponentAfter: Math.round(row['after' + (1 - seat)]),
        };
      });
    return { items, page, total, pages };
  }

  function settle({ ids, cpu, first, gameId }, winner, reason, time) {
    return transaction(db, () => {
      const p0 = player(ids[0]);
      const p1 = cpu ? { name: CPU_NAMES[cpu], rating: cpus()[cpu] } : player(ids[1]);
      const residual = Number(winner === 0) - expectedScore(p0.rating, p1.rating);
      const human = Math.round(16 * residual);
      const deltas = [human, cpu ? (Object.hasOwn(fixed, cpu) ? 0 : -2 * residual) : -human];
      const after = [p0.rating + human, p1.rating + deltas[1]];
      const update = db.prepare('UPDATE players SET rating=?,wins=wins+?,losses=losses+? WHERE id=?');
      for (const [seat, playerId] of ids.entries()) {
        if (playerId !== null) update.run(after[seat], Number(seat === winner), Number(seat !== winner), playerId);
      }
      if (cpu && !Object.hasOwn(fixed, cpu)) db.prepare('UPDATE cpus SET rating=? WHERE key=?').run(after[1], cpu);
      db.prepare(`INSERT INTO results(game_id,finished_ms,p0,p1,cpu,name0,name1,first_seat,winner,reason,
        before0,after0,before1,after1) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(gameId, time, ...ids, cpu, p0.name, p1.name, first, winner, reason,
          p0.rating, after[0], p1.rating, after[1]);
      return { deltas, results: [p0, p1].map((p, seat) => ({
        name: p.name, rating: Math.round(after[seat]), cpu: seat ? cpu : null,
      })) };
    });
  }

  return {
    player, cpus, getId, history, ranking, settle, close: () => db.close(),
    rename(hash, name) {
      return transaction(db, () => {
        const id = ensure(hash);
        db.prepare('UPDATE players SET name=? WHERE id=?').run(name, id);
        return id;
      });
    },
    issue(hash) {
      return transaction(db, () => {
        const code = makeCode();
        db.prepare('UPDATE players SET code_hash=? WHERE id=?').run(digest(code), ensure(hash));
        return code;
      });
    },
    findCode(code) {
      const hash = typeof code === 'string' ? digest(code) : null;
      return hash ? db.prepare('SELECT id FROM players WHERE code_hash=?').get(hash)?.id : undefined;
    },
    switchTo(oldHash, newHash, id) {
      transaction(db, () => {
        db.prepare('DELETE FROM sessions WHERE hash=?').run(oldHash);
        bind.run(newHash, id);
      });
    },
  };
}
