import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyAction, createGame } from './public/engine.mjs';
import { CPU_NAMES, cpuAction } from './public/assist.mjs';
import { REVEAL_MS } from './public/timing.mjs';
import { defaultDataDir, openAccounts } from './accounts.mjs';

const PUBLIC = realpathSync(join(import.meta.dirname, 'public'));
const CPU_KEYS = Object.keys(CPU_NAMES);
const WAIT_MS = 10_000, TURN_MS = 15_000, ABSENCE_MS = 60_000;
const ONLINE_MS = 12_000;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function serveFile(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new ApiError(405, 'この操作はできません。');
  let path;
  try { path = decodeURIComponent(pathname); }
  catch { throw new ApiError(400, 'URLが不正です。'); }
  const notFound = new ApiError(404, 'ページが見つかりません。');
  if (/[\\:\0]/.test(path)) throw notFound;
  const file = resolve(PUBLIC, path === '/' ? 'index.html' : '.' + path);
  const mime = MIME[extname(file)];
  if (!mime || !file.startsWith(PUBLIC + sep) || !existsSync(file)
    || !realpathSync(file).startsWith(PUBLIC + sep) || !statSync(file).isFile()) throw notFound;
  res.setHeader('Content-Type', mime + (mime.startsWith('text/') ? '; charset=utf-8' : ''));
  res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
}

// Pages never uses the direct site's cookie. Limit credentialed requests to
// this one specified origin and keep the REST endpoints same-origin otherwise.
function pagesRequest(req, res, allowedOrigin) {
  const { origin, host } = req.headers;
  res.setHeader('Vary', 'Origin');
  if (!origin || origin === 'http://' + host || origin === 'https://' + host) return false;
  if (origin !== allowedOrigin) throw new ApiError(403, '公式ページから操作してください。');
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Expose-Headers', 'X-Dopa-Session');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Dopa-Session');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  return true;
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new ApiError(415, 'JSON形式で送信してください。');
  }
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 8192) throw new ApiError(413, 'データが大きすぎます。');
  }
  try {
    const value = JSON.parse(data || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new ApiError(400, '送信内容が正しくありません。');
}

function pagesId(req, res, path, rotate) {
  const header = req.headers['x-dopa-session'];
  // Only clients that could not keep a partitioned cookie request a tab session.
  // Never translate an HttpOnly cookie into a script-readable token.
  if (header !== undefined) {
    if (header === 'new' ? path !== '/api/state' : !/^[\w-]{43}$/.test(header)) {
      throw new ApiError(400, '接続情報が不正です。');
    }
    const token = rotate || header === 'new' ? randomBytes(32).toString('base64url') : header;
    if (token !== header) res.setHeader('X-Dopa-Session', token);
    return createHash('sha256').update('pages/tab/' + token).digest('hex');
  }
  let token = !rotate && /(?:^|;\s*)__Host-dopa_pages=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  if (!token) {
    if (!rotate && path !== '/api/state') throw new ApiError(409, '接続が切れました。ページを開き直してください。');
    token = randomBytes(32).toString('base64url');
    res.setHeader('Set-Cookie', '__Host-dopa_pages=' + token +
      '; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=None; Partitioned');
    res.setHeader('X-Dopa-Session', 'set');
  } else res.setHeader('X-Dopa-Session', 'ready');
  return createHash('sha256').update('pages/cookie/' + token).digest('hex');
}

function browserId(req, res, rotate = false) {
  let token = !rotate && /(?:^|;\s*)dopa_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  if (!token) {
    token = randomBytes(32).toString('base64url');
    const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', 'dopa_session=' + token + '; Max-Age=31536000; HttpOnly; SameSite=Lax; Path=/' + (secure ? '; Secure' : ''));
  }
  return createHash('sha256').update(token).digest('hex');
}

// In addition to the per-session allowance, limit repeated attempts with fresh cookies.
function transferLimiter() {
  const buckets = new Map();
  let nextSweep = 0;
  return (key, limit, time) => {
    if (time >= nextSweep) {
      for (const [k, entry] of buckets) if (time >= entry.until) buckets.delete(k);
      nextSweep = time + 60000;
    }
    let entry = buckets.get(key);
    if (!entry || time >= entry.until) {
      entry = { count: 0, until: time + 60000 };
      buckets.set(key, entry);
    }
    if (++entry.count > limit) throw new ApiError(429, '操作が続いています。1分ほど待ってからお試しください。');
  };
}

export function createDopaServer({
  dataDir = defaultDataDir(),
  pagesOrigin = 'https://greenplus.github.io',
  fixedCpuRatings,
  now = Date.now,
  rng = Math.random,
  gameFactory = createGame,
  cpuDelayMs = 1000,
} = {}) {
  const db = openAccounts(dataDir, fixedCpuRatings);
  const limit = transferLimiter();
  const matches = new Map(); // account -> match, shared by all connected devices
  const active = new Set();
  // One entry per open rated tab. Multiple tabs/devices of a player count once.
  // Anonymous players don't get a database record just for looking at the lobby.
  const visitors = new Map();
  function markPresence(hash, id, tab, time, open = true) {
    if (typeof tab !== 'string' || !/^[\w-]{8,64}$/.test(tab)) {
      throw new ApiError(400, '画面の識別情報が不正です。');
    }
    const key = hash + ':' + tab;
    if (open) visitors.set(key, {hash, id, seen:time});
    else visitors.delete(key);
  }
  function bindVisitor(hash, id) {
    for (const [key, v] of visitors) {
      if (v.hash !== hash) continue;
      if (id === null) visitors.delete(key);
      else v.id = id;
    }
  }
  function online(time) {
    const people = new Set();
    for (const [key, v] of visitors) {
      if (time-v.seen >= ONLINE_MS) visitors.delete(key);
      else people.add(v.id ?? v.hash);
    }
    return people.size;
  }
  let nextSweep = 0;
  let waiting = null;

  function nearestCpu(rating) {
    const ratings = db.cpus();
    const distance = key => Math.abs(ratings[key] - rating);
    const min = Math.min(...CPU_KEYS.map(distance));
    const tied = CPU_KEYS.filter(key => distance(key) === min);
    return tied[Math.floor(rng() * tied.length)];
  }

  function schedule(m, time, pauseMs = 0) {
    m.readyAt = time + pauseMs;
    m.deadline = m.readyAt + TURN_MS;
    m.cpuAt = m.readyAt + cpuDelayMs;
  }

  function start(second, time) {
    const first = waiting.id;
    const cpu = second ? null : nearestCpu(db.player(first).rating);
    const game = gameFactory(rng);
    const m = {
      gameId: randomBytes(12).toString('hex'), version: 0, events: [],
      ids: [first, second], seen: [waiting.seen, time], cpu,
      game, first: game.turn, reason: null,
    };
    waiting = null;
    schedule(m, time);
    for (const id of m.ids) if (id) matches.set(id, m);
    active.add(m);
  }

  function finish(m, winner, time, reason = null) {
    if (!active.has(m)) return;
    const outcome = reason ?? (m.game.hands[winner].length === 27 ? '27' : 'zero');
    Object.assign(m, db.settle(m, winner, outcome, time));
    active.delete(m);
    m.finishedAt = time;
    m.game.winner = winner;
    m.reason = reason;
    if (reason) ++m.version;
  }

  function move(m, action, time, timeout = false) {
    let event;
    try { event = applyAction(m.game, action, rng); }
    catch (err) { throw new ApiError(400, err.message); }
    m.events.push({ ...structuredClone(event), seq: ++m.version, drawCount: event.draws.length, timeout });
    if (m.events.length > 10) m.events.shift();
    if (m.game.winner !== null) finish(m, m.game.winner, time);
    else if (action.type === 'draw') m.cpuAt = time + cpuDelayMs;
    else schedule(m, time, event.attempts > 0 ? REVEAL_MS : 0);
  }

  function publicBoard(game, seat) {
    return {
      hand: game.hands[seat], opponentCount: game.hands[1 - seat].length,
      next: game.turnNo === 1 ? [] : game.deck.slice(0, 4), deckCount: game.deck.length,
      field: game.field, turn: game.turn, turnNo: game.turnNo, drawn: game.drawn,
      failures: game.failures, winner: game.winner,
    };
  }

  function advance(time) {
    if (time >= nextSweep) {
      online(time);
      // Ratings and history are already committed. Keep a reconnect window for the results screen.
      for (const [id, match] of matches) {
        if (match.finishedAt != null && time-match.finishedAt >= 3600000) matches.delete(id);
      }
      nextSweep=time+60000;
    }
    if (waiting && time >= waiting.until) start(null, time);
    for (const m of active) {
      const absent = m.ids.findIndex((id, i) => id && time - m.seen[i] >= ABSENCE_MS);
      if (absent >= 0) finish(m, 1 - absent, time, 'disconnect');
      else if (time >= m.deadline) move(m, { type: 'pass' }, time, true);
      else if (m.cpu && m.game.turn === 1 && time >= m.cpuAt) {
        const view = publicBoard(m.game, 1);
        try {
          const action = cpuAction({ ...view, failures: view.failures[1] }, m.cpu, rng);
          move(m, action, time);
        } catch (err) {
          if (!active.has(m) || m.game.winner !== null) throw err;
          console.warn('CPUの着手をパスに変更しました。', err.message);
          move(m, { type: 'pass' }, time);
        }
      }
    }
  }

  function state(id, time) {
    const cpus = Object.fromEntries(Object.entries(db.cpus()).map(([key, n]) => [key, Math.round(n)]));
    const base = { me: db.player(id), cpus, online: online(time) };
    if (waiting?.id === id) {
      waiting.seen = time;
      return { ...base, status: 'waiting', waitMs: waiting.until - time };
    }
    const m = matches.get(id);
    if (!m) return { ...base, status: 'idle' };
    const seat = m.ids.indexOf(id);
    m.seen[seat] = time;
    const other = m.cpu ? null : db.player(m.ids[1 - seat]);
    const finished = m.game.winner !== null;
    const events = m.events.map(event => {
      if (event.player === seat) return event;
      const { trials, draws, ...visible } = event;
      return { ...visible, draws: [] };
    });
    return {
      ...base, status: finished ? 'finished' : 'playing',
      match: {
        gameId: m.gameId, version: m.version, seat, first: m.first,
        opponent: m.results?.[1 - seat] ?? (other
          ? { name: other.name, rating: other.rating, cpu: null }
          : { name: CPU_NAMES[m.cpu], rating: cpus[m.cpu], cpu: m.cpu }),
        remainingMs: finished ? 0 : Math.min(TURN_MS, m.deadline - time),
        pauseMs: finished ? 0 : Math.max(0, m.readyAt - time),
        delta: m.deltas?.[seat], reason: m.reason,
        ...publicBoard(m.game, seat), events, last: events.at(-1) ?? null,
      },
    };
  }

  function handle(url, body, req, res, time, pages) {
    const path = url.pathname;
    const identity = rotate => pages ? pagesId(req, res, path, rotate) : browserId(req, res, rotate);
    const hash = identity(false);
    let id = db.getId(hash);
    advance(time);
    const m = matches.get(id);
    if (path === '/api/history') return db.history(id, Number(url.searchParams.get('page')));
    if (path === '/api/ranking') return db.ranking(id, Number(url.searchParams.get('page')));
    if (path === '/api/presence') {
      if (typeof body.open !== 'boolean') throw new ApiError(400, '画面の状態が不正です。');
      markPresence(hash,id,body.tab,time,body.open);
      return { online:online(time) };
    }
    if (path === '/api/code' || path === '/api/restore') {
      if (waiting?.id === id || active.has(m)) throw new ApiError(409, '対戦中や待機中は引き継ぎ操作ができません。');
      limit('ip:' + req.socket.remoteAddress, 60, time);
      limit(path + ':' + hash, 6, time);
      if (path === '/api/code') {
        const code = db.issue(hash);
        bindVisitor(hash, db.getId(hash));
        return { code };
      }
      const current = db.player(id);
      if ((current.name || current.hasCode || current.wins || current.losses) && body.confirm !== true) {
        throw new ApiError(409, '現在のプレイヤーから切り替えるには確認が必要です。成績は合算されません。');
      }
      const target = db.findCode(body.code);
      if (!target) throw new ApiError(400, '引き継ぎコードが正しくないか、再発行されています。');
      if (target !== id) {
        const next = identity(true);
        db.switchTo(hash, next, target);
        bindVisitor(hash, null);
        if (typeof body.tab === 'string' && /^[\w-]{8,64}$/.test(body.tab)) markPresence(next,target,body.tab,time);
      }
      return state(target, time);
    } else if (path === '/api/join') {
      if (body.tab !== undefined) markPresence(hash,id,body.tab,time);
      if (m || waiting?.id === id) return state(id, time);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if ([...name].length > 20 || /[\x00-\x1f\x7f]/.test(name)) throw new ApiError(400, '名前は20文字以内で入力してください。');
      id = db.rename(hash, name || 'ゲスト');
      bindVisitor(hash,id);
      if (waiting) start(id, time);
      else {
        waiting = { id, until: time + WAIT_MS, seen: time };
        // Older clients without a lobby heartbeat keep the previous wait.
        if (body.tab !== undefined && online(time) === 1) start(null, time);
      }
    } else if (path === '/api/cancel') {
      if (waiting?.id === id) waiting = null;
    } else if (path === '/api/leave') {
      if (m && active.has(m)) throw new ApiError(409, '対戦中です。');
      matches.delete(id);
    } else if (path === '/api/resign' || path === '/api/action') {
      if (!m || m.gameId !== body.gameId || !active.has(m)) throw new ApiError(409, 'この対戦は終了しています。');
      const seat = m.ids.indexOf(id);
      if (path === '/api/resign') finish(m, 1 - seat, time, 'resign');
      else {
        if (time < m.readyAt) throw new ApiError(409, 'チャレンジの結果を表示中です。');
        if (m.version !== body.version || m.game.turn !== seat) throw new ApiError(409, '手番が変わりました。');
        const { type, ids } = body;
        if (!['play', 'pass', 'draw'].includes(type)) throw new ApiError(400, '操作が正しくありません。');
        if (type === 'play' && (!Array.isArray(ids) || !ids.length || ids.length > m.game.hands[seat].length
          || !ids.every(Number.isSafeInteger) || new Set(ids).size !== ids.length)) {
          throw new ApiError(400, '出す札を選び直してください。');
        }
        move(m, type === 'play' ? { type, ids } : { type }, time);
      }
    } else if (path !== '/api/state') throw new ApiError(404, '操作が見つかりません。');
    return state(id, time);
  }

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) return serveFile(req, res, path);
      const pages = pagesRequest(req, res, pagesOrigin);
      if (pages && req.method === 'OPTIONS') {
        res.statusCode = 204;
        return res.end();
      }
      const readOnly = ['/api/state', '/api/health', '/api/history', '/api/online', '/api/ranking'].includes(path);
      if (req.method !== (readOnly ? 'GET' : 'POST')) throw new ApiError(405, 'この操作はできません。');
      if (path === '/api/health') return res.end('{"ok":true}');
      if (path === '/api/online') return res.end(JSON.stringify({online:online(now())}));
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = handle(url, body, req, res, now(), pages);
      res.end(JSON.stringify(result));
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      res.statusCode = err.status || 500;
      res.end(JSON.stringify({ error: err instanceof ApiError ? err.message : 'サーバーでエラーが発生しました。' }));
    }
  });
  const timer = setInterval(() => advance(now()), 100);
  timer.unref();
  server.once('close', () => {
    clearInterval(timer);
    db.close();
  });
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const railway = process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_VOLUME_MOUNT_PATH;
  const host = process.env.HOST || (railway ? '0.0.0.0' : '127.0.0.1');
  const port = Number(process.env.PORT ?? 5177);
  const server = createDopaServer();
  server.listen(port, host, () => console.log('ドパ素数大富豪 http://' + host + ':' + server.address().port + '/'));
}
