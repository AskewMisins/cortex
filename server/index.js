// Cortex server: serves the web app, the brain API (/api) and a media proxy (/rest) for the user's servers
// (Navidrome/Subsonic and Jellyfin, several at once; see library.js).
import http from 'node:http';
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { openDb } from './db.js';
import { Brain } from './brain.js';
import { Library, NdError, connect, connections, newConnId, setGainSource } from './library.js';
import { Loudness } from './loudness.js';
import { LyricsIndex } from './lyricsindex.js';

const SERVER_VERSION = '1.1'; // shown in "Report a problem"
const PORT = Number(process.env.PORT || 4570);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = new URL('..', import.meta.url).pathname;
const DIST = process.env.WEB_DIST || join(ROOT, 'web/dist');
const db = openDb(process.env.DB_FILE || join(ROOT, 'data/brain.db'));
// Your music server (Navidrome/Subsonic or Jellyfin), as this Cortex server reaches it. Set MUSIC_SERVER_URL in .env.
// When it is set, only that server (plus EXTRA_LOGIN_SERVERS) can be used to log in, so strangers can't make this
// server fetch other addresses. When it is empty, the login screen asks for an address and any server is accepted:
// fine on a home network, not on the open internet.
const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');
const DEFAULT_SERVER = trimUrl(process.env.MUSIC_SERVER_URL || process.env.NAVIDROME_URL);
const LOGIN_SERVERS = new Set([DEFAULT_SERVER, ...String(process.env.EXTRA_LOGIN_SERVERS || '').split(',').map(trimUrl)].filter(Boolean));
// ADD_SERVERS=on lets logged-in users add more servers (a friend's) in Settings. Off by default: then this server
// only ever connects to the addresses in .env.
const ADD_SERVERS = process.env.ADD_SERVERS === 'on';
if (!DEFAULT_SERVER) console.warn('WARNING: MUSIC_SERVER_URL is not set. Anyone who reaches this Cortex can log in with ANY music server, '
  + 'including one they run themselves, and make this server connect to addresses they choose. Set MUSIC_SERVER_URL in .env.');

// Wrong passwords: at most 10 failed logins per address per 15 minutes.
const failed = new Map();
const tooMany = (ip) => { const f = failed.get(ip); return !!f && Date.now() - f.since < 15 * 60_000 && f.n >= 10; };
const noteTry = (ip) => { const f = failed.get(ip); if (!f || Date.now() - f.since > 15 * 60_000) failed.set(ip, { n: 1, since: Date.now() }); else f.n++; };
const giveBack = (ip) => { const f = failed.get(ip); if (f && f.n > 0) f.n--; };
setInterval(() => { for (const [k, f] of failed) if (Date.now() - f.since > 15 * 60_000) failed.delete(k); }, 600_000);
// Behind a proxy: the LAST X-Forwarded-For entry is the one the proxy added (earlier ones are written by the visitor).
const clientIp = (req) => (process.env.TRUST_PROXY === 'on' && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress || '';
const libFor = (s) => new Library(db, s.username);
// loudness measuring runs against the default Navidrome; any profile's connection to it has the paths
// every connection to a Navidrome (newest login first), so a fresh token is found if one exists
// only connections to your own music server (MUSIC_SERVER_URL): a server somebody added must not say which files are measured
const loud = new Loudness(db, () => (DEFAULT_SERVER ? db.prepare(`SELECT * FROM connections WHERE kind='navidrome' AND url=? ORDER BY created DESC`).all(DEFAULT_SERVER) : [])
  .map((r) => ({ ...r, cred: JSON.parse(r.cred) })));
setGainSource((c, rawId) => (c?.url === DEFAULT_SERVER ? loud.gain(c, rawId) : undefined));
const lyricsIdx = new LyricsIndex(db);
if (process.env.LYRICS_SEARCH !== 'off') lyricsIdx.start(); // builds the "search by lyrics" index in the background
if (process.env.MUSIC_DIR) loud.start();
else { // no music folder mounted: no measuring, just use measurements already in the database (if any)
  loud.loadSaved();
  setTimeout(() => loud.refreshIndex().catch(() => {}), 5000);
  setInterval(() => loud.refreshIndex().catch(() => {}), 3600_000);
}

// Cover-art key: Android's media notification fetches the artwork WITHOUT the login cookie, so cover URLs used there
// carry u=<user>&ct=hmac(user). It unlocks cover art only (never audio or the API).
const KEY_FILE = join(process.env.DB_FILE ? join(process.env.DB_FILE, '..') : join(ROOT, 'data'), 'cover.key');
if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
const COVER_SECRET = readFileSync(KEY_FILE, 'utf8').trim();
const coverToken = (username) => createHmac('sha256', COVER_SECRET).update('cover:' + username).digest('base64url').slice(0, 22);
function coverSession(url) {
  const u = url.searchParams.get('u');
  const ct = url.searchParams.get('ct') || '';
  if (!u) return null;
  const want = Buffer.from(coverToken(u));
  const got = Buffer.from(ct);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  return fresh(db.prepare('SELECT * FROM sessions WHERE username=? ORDER BY last_seen DESC LIMIT 1').get(u) || null);
}

// Per-user settings kept on the server, so the phone forgetting localStorage doesn't reset them.
const PREF_KEYS = new Set(['quality', 'playlistOrder']);
const PREF_MAX = { playlistOrder: 8000 }; // JSON list of playlist ids in the user's order
const getPrefs = (username) => Object.fromEntries(db.prepare('SELECT key, value FROM prefs WHERE username=?').all(username).map((r) => [r.key, r.value]));
const brain = new Brain(db, libFor);

// ---------- helpers ----------
const json = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
};

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* broken cookie: ignore */ } }
  }
  return out;
}

// Browser: httpOnly cookie. Android app (its interface is bundled, so it's another origin): Authorization: Bearer <sid>.
// A login lasts a year from its LAST use: someone who keeps using Cortex is never logged out.
const LOGIN_MAX_IDLE = 365 * 24 * 3600_000;
const fresh = (s) => {
  if (!s) return null;
  if (Date.now() - s.last_seen > LOGIN_MAX_IDLE) { db.prepare('DELETE FROM sessions WHERE id=?').run(s.id); return null; }
  return s;
};
const sweepSessions = () => db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(Date.now() - LOGIN_MAX_IDLE);
sweepSessions();
setInterval(sweepSessions, 24 * 3600_000).unref();
const SID_COOKIE = (sid) => `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`;
function getSession(req, res) {
  const bearer = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization || '');
  const sid = bearer ? bearer[1] : cookies(req).sid;
  if (!sid) return null;
  const s = fresh(db.prepare('SELECT * FROM sessions WHERE id=?').get(sid));
  if (s && Date.now() - s.last_seen > 3600_000) {
    db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(Date.now(), sid);
    if (!bearer && res && !res.headersSent) res.setHeader('set-cookie', SID_COOKIE(sid)); // the browser's year starts again too
  }
  return s || null;
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new NdError('Body too large', 413);
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const cleanSong = (s) => s && typeof s.id === 'string' ? {
  id: s.id, artistId: String(s.artistId || ''), artist: String(s.artist || ''), genre: String(s.genre || ''),
  albumId: String(s.albumId || ''), starred: !!s.starred,
} : null;

// ---------- API ----------
const publicConn = (c) => ({ id: c.id, kind: c.kind, url: c.url, username: c.username, name: c.name, enabled: !!c.enabled });

async function api(req, res, url) {
  const p = url.pathname;

  // Log in with any of your servers. The first time, this makes your Cortex profile with that server in it;
  // logging in again with a server already in a profile opens that profile.
  // Before logging in: does the login screen need to ask for the music server's address?
  if (p === '/api/login-info') return json(res, 200, { needsServer: !DEFAULT_SERVER });

  if (p === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (tooMany(ip)) return json(res, 429, { error: 'Too many wrong logins. Try again in 15 minutes.' });
    const b = await body(req);
    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    const server = trimUrl(b.server) || DEFAULT_SERVER;
    if (!server) return json(res, 400, { error: 'Enter your music server’s address' });
    if (DEFAULT_SERVER && !LOGIN_SERVERS.has(server)) return json(res, 403, { error: 'This Cortex only logs in with its own music server' });
    if (!username || !password) return json(res, 400, { error: 'Username and password needed' });
    const connId = newConnId();
    noteTry(ip); // counted before trying, so many attempts at once can't slip past the limit
    const r = await connect(server, username, password, connId); // password used once, never stored
    giveBack(ip);
    // the only match: same kind of server, same address, same user name (no guessing by content: a stranger's
    // server could copy another server's ids)
    let conn = db.prepare('SELECT * FROM connections WHERE kind=? AND url=? AND lower(username)=lower(?)').get(r.kind, r.url, r.username);
    if (conn) {
      db.prepare('UPDATE connections SET cred=?, enabled=1 WHERE id=?').run(JSON.stringify(r.cred), conn.id);
    } else {
      // a new connection never joins an existing profile, nor one whose leftovers (sessions, plays...) are still there.
      // Synchronous from the check to the INSERT, so two logins can't pick the same name.
      const taken = (k) => ['connections WHERE profile=?', 'sessions WHERE username=?', 'plays WHERE username=?',
        'feedback WHERE username=?', 'prefs WHERE username=?'].some((q) => db.prepare(`SELECT 1 FROM ${q} LIMIT 1`).get(k));
      const host = new URL(r.url).host;
      let profile = r.username;
      for (let n = 1; taken(profile); n++) profile = n === 1 ? `${r.username}@${host}` : `${r.username}@${host} ${n}`;
      db.prepare('INSERT INTO connections (id, profile, kind, url, username, name, cred, position, enabled, created) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(connId, profile, r.kind, r.url, r.username, r.kind === 'jellyfin' ? 'Jellyfin' : 'Navidrome', JSON.stringify(r.cred), 0, 1, Date.now());
      conn = { profile };
    }
    const sid = randomBytes(32).toString('hex');
    const mediaToken = randomBytes(24).toString('hex');
    db.prepare(`INSERT INTO sessions (id, username, salt, token, jwt, created, last_seen, media_token) VALUES (?,?,'','','',?,?,?)`)
      .run(sid, conn.profile, Date.now(), Date.now(), mediaToken);
    res.setHeader('set-cookie', SID_COOKIE(sid));
    // a fresh Navidrome token: catch up on loudness (index + new songs) in the background
    setTimeout(() => (process.env.MUSIC_DIR ? loud.scan() : loud.refreshIndex()).catch(() => {}), 2000);
    // the app keeps these on the phone (it can't use the cookie); the browser ignores them
    return json(res, 200, { username: conn.profile, name: r.name, ...(b.app ? { token: sid, mediaToken } : {}) });
  }

  const s = getSession(req, res);
  if (!s) return json(res, 401, { error: 'Not logged in' });

  if (p === '/api/logout' && req.method === 'POST') {
    db.prepare('DELETE FROM sessions WHERE id=?').run(s.id);
    res.setHeader('set-cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }

  // ---- servers: add / remove / rename / reorder ----
  if (p === '/api/servers' && req.method === 'GET') return json(res, 200, { servers: connections(db, s.username).map(publicConn), defaultServer: DEFAULT_SERVER, canAdd: ADD_SERVERS });
  if (p === '/api/servers' && req.method === 'POST') {
    const b = await body(req);
    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    if (!username || !password || !b.server) return json(res, 400, { error: 'Server address, username and password needed' });
    if (!ADD_SERVERS && !LOGIN_SERVERS.has(trimUrl(b.server))) return json(res, 403, { error: 'Adding other servers is turned off on this Cortex (ADD_SERVERS)' });
    const id = newConnId();
    const r = await connect(String(b.server), username, password, id);
    const mine = connections(db, s.username);
    const dup = mine.find((c) => c.kind === r.kind && c.url === r.url && c.username.toLowerCase() === r.username.toLowerCase());
    if (dup) {
      db.prepare('UPDATE connections SET cred=?, enabled=1 WHERE id=?').run(JSON.stringify(r.cred), dup.id);
      return json(res, 200, { server: publicConn({ ...dup, enabled: 1 }), existed: true });
    }
    const name = String(b.name || '').trim().slice(0, 40) || `${r.kind === 'jellyfin' ? 'Jellyfin' : 'Navidrome'} (${new URL(r.url).hostname})`;
    const pos = mine.reduce((m, c) => Math.max(m, c.position), -1) + 1;
    db.prepare('INSERT INTO connections (id, profile, kind, url, username, name, cred, position, enabled, created) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, s.username, r.kind, r.url, r.username, name, JSON.stringify(r.cred), pos, 1, Date.now());
    brain.forget(s.username);
    return json(res, 200, { server: publicConn({ id, kind: r.kind, url: r.url, username: r.username, name, enabled: 1 }) });
  }
  let sm;
  if ((sm = p.match(/^\/api\/servers\/([a-z0-9]+)(?:\/(rename|enable|disable|first))?$/))) {
    const [, id, action] = sm;
    const mine = connections(db, s.username);
    const c = mine.find((x) => x.id === id);
    if (!c) return json(res, 404, { error: 'No such server' });
    if (req.method === 'DELETE' && !action) {
      if (mine.length === 1) return json(res, 400, { error: 'You need at least one server' });
      db.prepare('DELETE FROM connections WHERE id=?').run(id);
    } else if (req.method === 'POST' && action === 'rename') {
      const name = String((await body(req)).name || '').trim().slice(0, 40);
      if (!name) return json(res, 400, { error: 'Name needed' });
      db.prepare('UPDATE connections SET name=? WHERE id=?').run(name, id);
    } else if (req.method === 'POST' && (action === 'enable' || action === 'disable')) {
      if (action === 'disable' && mine.filter((x) => x.enabled).length === 1 && c.enabled) return json(res, 400, { error: 'Keep at least one server on' });
      db.prepare('UPDATE connections SET enabled=? WHERE id=?').run(action === 'enable' ? 1 : 0, id);
    } else if (req.method === 'POST' && action === 'first') {
      // the first server wins when the same song is on two servers, and gets new playlists
      [c, ...mine.filter((x) => x.id !== id)].forEach((x, i) => db.prepare('UPDATE connections SET position=? WHERE id=?').run(i, x.id));
    } else return json(res, 404, { error: 'Not found' });
    brain.forget(s.username);
    return json(res, 200, { servers: connections(db, s.username).map(publicConn) });
  }

  const lib = libFor(s);

  if (p === '/api/me') {
    const ctx = await brain.context(s);
    return json(res, 200, { username: s.username, liked: [...ctx.likedIds], disliked: [...ctx.disliked],
      prefs: getPrefs(s.username), coverToken: coverToken(s.username), servers: lib.conns.length,
      features: [], version: SERVER_VERSION });
  }
  if (p === '/api/prefs' && req.method === 'POST') {
    const prefs = await body(req);
    for (const [k, v] of Object.entries(prefs || {})) {
      if (!PREF_KEYS.has(k) || typeof v !== 'string' || v.length > (PREF_MAX[k] || 40)) continue;
      db.prepare('INSERT INTO prefs (username, key, value) VALUES (?,?,?) ON CONFLICT(username, key) DO UPDATE SET value=excluded.value').run(s.username, k, v);
    }
    return json(res, 200, { prefs: getPrefs(s.username) });
  }

  if (p === '/api/home') {
    const [pl, starred, recent] = await Promise.all([
      ownPlaylists(s, lib),
      brain.starred(s).catch(() => []),
      recentSongs(s, lib, 6),
    ]);
    return json(res, 200, { playlists: pl, likedCount: starred.length, recent });
  }

  if (p === '/api/suggested') return json(res, 200, { songs: await brain.suggest(s, 6, url.searchParams.get('fresh') === '1') });

  // ---- playlists (only the user's own) ----
  if (p === '/api/playlists' && req.method === 'GET') return json(res, 200, { playlists: await ownPlaylists(s, lib) });
  if (p === '/api/playlists' && req.method === 'POST') {
    const b = await body(req);
    const name = String(b.name || '').trim().slice(0, 200);
    if (!name) return json(res, 400, { error: 'Playlist needs a name' });
    const ids = (Array.isArray(b.songIds) ? b.songIds : []).map(String).slice(0, 500);
    const r = await lib.createPlaylist(name, ids);
    brain.forget(s.username);
    return json(res, 200, { id: r.id, name, skipped: r.skipped });
  }
  let pm;
  if ((pm = p.match(/^\/api\/playlists\/([^/]+)(?:\/(add|remove|rename))?$/))) {
    const [, id, action] = pm;
    await lib.assertOwner(id);
    if (req.method === 'DELETE' && !action) { await lib.deletePlaylist(id); brain.forget(s.username); return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && action) {
      const b = await body(req);
      let out = { ok: true };
      if (action === 'add') {
        const ids = (Array.isArray(b.songIds) ? b.songIds : []).map(String).slice(0, 500);
        if (!ids.length) return json(res, 400, { error: 'No songs' });
        const r = await lib.addToPlaylist(id, ids);
        if (!r.added && r.already) return json(res, 409, { error: 'Already in this playlist' });
        if (!r.added) return json(res, 400, { error: 'That song isn’t on this playlist’s server' });
        out = { ok: true, ...r };
      } else if (action === 'remove') {
        const idx = Number(b.index);
        if (!Number.isInteger(idx) || idx < 0) return json(res, 400, { error: 'Bad index' });
        await lib.removeFromPlaylist(id, idx);
      } else {
        const name = String(b.name || '').trim().slice(0, 200);
        if (!name) return json(res, 400, { error: 'Playlist needs a name' });
        await lib.renamePlaylist(id, name);
      }
      brain.forget(s.username);
      return json(res, 200, out);
    }
  }

  if (p === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return json(res, 200, { songs: [], artists: [], albums: [], more: false });
    const songOffset = Number(url.searchParams.get('songOffset') || 0);
    const songCount = Math.min(100, Number(url.searchParams.get('songCount') || 8));
    const first = songOffset === 0;
    const [r, lyr] = await Promise.all([
      lib.search(q, { songCount: songCount + 1, songOffset, artistCount: first ? 10 : 0, albumCount: first ? 20 : 0 }),
      first ? lyricsIdx.search(lib, q).catch(() => []) : [],
    ]);
    const shown = new Set(r.songs.slice(0, songCount).map((x) => x.id));
    return json(res, 200, { songs: r.songs.slice(0, songCount), more: r.songs.length > songCount, artists: r.artists, albums: r.albums,
      lyrics: lyr.filter((x) => !shown.has(x.id)) });
  }

  let m;
  if ((m = p.match(/^\/api\/playlist\/([^/]+)$/))) return json(res, 200, await lib.playlist(decodeURIComponent(m[1])));
  if ((m = p.match(/^\/api\/album\/([^/]+)$/))) return json(res, 200, await lib.album(decodeURIComponent(m[1])));
  if ((m = p.match(/^\/api\/artist\/([^/]+)$/))) {
    const a = await lib.artist(decodeURIComponent(m[1]));
    const seen = new Set();
    a.songs = a.songs.filter((x) => { const k = x.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    return json(res, 200, a);
  }
  if ((m = p.match(/^\/api\/lyrics\/([^/]+)$/))) {
    const l = await lib.lyrics(decodeURIComponent(m[1])).catch(() => null);
    return json(res, 200, { lyrics: l && l.lines.some((x) => x.text.trim()) ? l : null });
  }
  if (p === '/api/loudness') return json(res, 200, loud.status);
  if (p === '/api/lyrics-index') return json(res, 200, lyricsIdx.status);

  // ---- history: every song played through Cortex, newest first ----
  if (p === '/api/history') {
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const rows = db.prepare(`SELECT song_id, ts FROM plays WHERE username=? AND event='play' AND context NOT LIKE 'podcast%'
      ORDER BY ts DESC LIMIT ? OFFSET ?`).all(s.username, limit + 1, offset);
    const songs = await Promise.all(rows.slice(0, limit).map((r) => lib.getSong(r.song_id).then((x) => (x ? { ...x, playedAt: r.ts } : null)).catch(() => null)));
    return json(res, 200, { songs: songs.filter(Boolean), more: rows.length > limit });
  }
  // ---- your year in Cortex ----
  if (p === '/api/wrapped') {
    const year = Number(url.searchParams.get('year')) || new Date().getFullYear();
    return json(res, 200, await wrapped(s, lib, year));
  }

  // ---- podcasts ----
  if (p === '/api/podcasts') {
    const shows = await lib.podcastShows();
    const prog = db.prepare('SELECT episode_id, done, ts FROM podcast_progress WHERE username=?').all(s.username);
    return json(res, 200, { shows, recent: prog.length });
  }
  if ((m = p.match(/^\/api\/podcasts\/([^/]+)$/))) {
    const show = await lib.podcastEpisodes(decodeURIComponent(m[1]));
    const prog = new Map(db.prepare('SELECT episode_id, position, duration, done FROM podcast_progress WHERE username=?').all(s.username).map((r) => [r.episode_id, r]));
    show.episodes = show.episodes.map((e) => {
      const pr = prog.get(e.id);
      return { ...e, position: pr?.position || 0, done: !!pr?.done };
    });
    return json(res, 200, show);
  }
  if (p === '/api/podcast-progress' && req.method === 'POST') {
    const b = await body(req);
    const id = String(b.id || '');
    const position = Number(b.position);
    const duration = Number(b.duration) || null;
    if (!id || !Number.isFinite(position) || position < 0) return json(res, 400, { error: 'id and position needed' });
    const done = b.done === true || b.done === false ? (b.done ? 1 : 0) : (duration && position >= duration * 0.95 ? 1 : 0);
    db.prepare(`INSERT INTO podcast_progress (username, episode_id, position, duration, done, ts) VALUES (?,?,?,?,?,?)
      ON CONFLICT(username, episode_id) DO UPDATE SET position=excluded.position, duration=COALESCE(excluded.duration, duration),
      done=excluded.done, ts=excluded.ts`).run(s.username, id, done && b.done !== false ? 0 : position, duration, done, Date.now());
    return json(res, 200, { ok: true, done: !!done });
  }

  if (p === '/api/liked') return json(res, 200, { songs: await brain.starred(s) });
  if (p === '/api/mixes') return json(res, 200, { mixes: await brain.availableMixes(s) });
  if (p === '/api/mix') {
    const theme = url.searchParams.get('theme');
    if (theme) return json(res, 200, await brain.themeMix(s, theme));
    return json(res, 200, { songs: await brain.mix(s) });
  }
  if (p === '/api/radio') {
    const seed = url.searchParams.get('seed');
    if (!seed) return json(res, 400, { error: 'seed needed' });
    const exclude = (url.searchParams.get('exclude') || '').split(',').filter(Boolean).slice(0, 500);
    return json(res, 200, { songs: await brain.radio(s, seed, exclude, 25) });
  }

  if (p === '/api/feedback' && req.method === 'POST') {
    const b = await body(req);
    const sg = cleanSong(b.song);
    if (!sg || ![1, 0, -1].includes(b.value)) return json(res, 400, { error: 'song and value (1, 0, -1) needed' });
    if (b.value === 1) await brain.like(s, sg);
    else if (b.value === -1) await brain.dislike(s, sg);
    else await brain.neutral(s, sg);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/play' && req.method === 'POST') {
    const b = await body(req);
    const sg = cleanSong(b.song);
    if (!sg || !['start', 'play', 'skip'].includes(b.event)) return json(res, 400, { error: 'song and event needed' });
    if (b.event === 'start') {
      await lib.scrobble(sg.id, false).catch(() => {});
    } else {
      if (!String(b.context || '').startsWith('podcast')) brain.recordPlay(s, sg, b.event, String(b.context || '').slice(0, 100));
      if (b.event === 'play') await lib.scrobble(sg.id, true).catch(() => {});
    }
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'Not found' });
}

// "Your year in Cortex": top songs/artists/genres, minutes, busiest month and a "listening gen" from the release
// years of what the user played (weighted by plays). Cached 30 min per user+year.
const wrappedCache = new Map();
async function wrapped(s, lib, year) {
  const k = `${s.username}|${year}`;
  const hit = wrappedCache.get(k);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.v;
  const from = Date.UTC(year, 0, 1), to = Date.UTC(year + 1, 0, 1);
  const rows = db.prepare(`SELECT song_id, ts FROM plays WHERE username=? AND event='play' AND context NOT LIKE 'podcast%' AND ts>=? AND ts<?`)
    .all(s.username, from, to);
  const counts = new Map();
  const months = new Array(12).fill(0);
  for (const r of rows) { counts.set(r.song_id, (counts.get(r.song_id) || 0) + 1); months[new Date(r.ts).getUTCMonth()]++; }
  const ids = [...counts.keys()];
  const songs = new Map();
  for (let i = 0; i < ids.length; i += 12) {
    const got = await Promise.all(ids.slice(i, i + 12).map((id) => lib.getSong(id).catch(() => null)));
    got.forEach((x, j) => { if (x) songs.set(ids[i + j], x); });
  }
  const { artistKey, family } = await import('./brain.js');
  let minutes = 0;
  const artists = new Map(), fams = new Map(), years = [];
  for (const [id, n] of counts) {
    const x = songs.get(id);
    if (!x) continue;
    minutes += (x.duration || 210) * n / 60;
    const a = x.artist.split(/\s*(?:\/|;|,|&| feat\.? )\s*/i)[0];
    const ak = artistKey(x);
    const cur = artists.get(ak) || { name: a, plays: 0, cover: x.cover, artistId: x.artistId };
    cur.plays += n; artists.set(ak, cur);
    const f = family(x) || 'other';
    fams.set(f, (fams.get(f) || 0) + n);
    if (x.year > 1900) for (let i = 0; i < n; i++) years.push(x.year);
  }
  const topSongs = [...counts.entries()].filter(([id]) => songs.has(id)).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, n]) => ({ ...songs.get(id), plays: n }));
  const topArtists = [...artists.values()].sort((a, b) => b.plays - a.plays).slice(0, 6);
  const FAM_NAMES = { rap: 'Rap & hip hop', rnb: 'R&B & soul', pop: 'Pop', rock: 'Rock & metal', electronic: 'Electronic & dance',
    hardstyle: 'Hardstyle', country: 'Country & folk', chill: 'Chill & jazz', soundtrack: 'Soundtracks & games', other: 'Everything else' };
  const total = [...fams.values()].reduce((a, b) => a + b, 0) || 1;
  const topGenres = [...fams.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([f, n]) => ({ name: FAM_NAMES[f] || f, pct: Math.round((n / total) * 100) }));
  years.sort((a, b) => a - b);
  const median = years.length ? years[Math.floor(years.length / 2)] : null;
  const v = {
    year, plays: rows.length, minutes: Math.round(minutes), songs: counts.size, artists: artists.size,
    topSongs, topArtists, topGenres, months, busiestMonth: rows.length ? months.indexOf(Math.max(...months)) : null,
    medianYear: median, gen: median ? listeningGen(median) : null,
    since: db.prepare(`SELECT MIN(ts) t FROM plays WHERE username=?`).get(s.username)?.t || null,
  };
  wrappedCache.set(k, { at: Date.now(), v });
  return v;
}
// People love the music from their teens: the typical release year the user plays, minus ~17, gives a "birth year".
function listeningGen(y) {
  const b = y - 17;
  if (b < 1946) return { name: 'Silent Generation', line: 'Your playlist remembers rationing.' };
  if (b < 1965) return { name: 'Boomer', line: 'Vinyl, radio and a strong opinion about “real music”.' };
  if (b < 1981) return { name: 'Gen X', line: 'Mixtapes, MTV and not caring what anyone thinks.' };
  if (b < 1997) return { name: 'Millennial', line: 'Burned CDs, LimeWire and peak 2000s bangers.' };
  if (b < 2013) return { name: 'Gen Z', line: 'TikTok-speed taste: if it slaps, it slaps.' };
  return { name: 'Gen Alpha', line: 'Released last week? Already on repeat.' };
}

// The user's own playlists (all servers), most played-from first, then most recently changed.
async function ownPlaylists(s, lib) {
  const pl = (await lib.playlists()).filter((x) => x.own);
  const rank = brain.playlistRank(s.username);
  pl.sort((a, b) => (rank.get(b.id) || 0) - (rank.get(a.id) || 0) || String(b.changed).localeCompare(String(a.changed)));
  // the user's own order (dragged in "Your playlists") wins; playlists the user hasn't placed yet keep the automatic order after
  let order = [];
  try { order = JSON.parse(getPrefs(s.username).playlistOrder || '[]'); } catch { order = []; }
  if (order.length) {
    const pos = new Map(order.map((id, i) => [id, i]));
    pl.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6));
  }
  return pl.map((x) => ({ id: x.id, name: x.name, count: x.count, cover: x.cover, server: x.server }));
}

// Recently played songs: the servers' own play dates (covers every client), else our history.
async function recentSongs(s, lib, n = 6) {
  const list = await lib.recent(n).catch(() => []);
  if (list.length) return list;
  const ids = brain.historySongIds(s.username, n);
  return (await Promise.all(ids.map((id) => lib.getSong(id).catch(() => null)))).filter(Boolean);
}

// ---------- media proxy: audio + cover art from whichever server has the song ----------
const MEDIA = { stream: 'stream', getCoverArt: 'cover', download: 'download' };
async function media(req, res, url) {
  const kind = MEDIA[url.pathname.slice(6).replace(/\.view$/, '')];
  if (!kind) return json(res, 404, { error: 'Not found' });
  const mt = url.searchParams.get('mt');
  const s = getSession(req, res) || (mt && /^[a-f0-9]{48}$/.test(mt) ? fresh(db.prepare('SELECT * FROM sessions WHERE media_token=?').get(mt)) : null)
    || (kind === 'cover' ? coverSession(url) : null);
  if (!s) return json(res, 401, { error: 'Not logged in' });
  const id = url.searchParams.get('id');
  if (!id) return json(res, 400, { error: 'id needed' });
  const num = (k) => { const v = Number(url.searchParams.get(k)); return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0; };
  const up0 = libFor(s).mediaUrl(kind, id, {
    size: num('size'), maxBitRate: num('maxBitRate'), offset: num('timeOffset'),
    format: url.searchParams.get('format') === 'opus' ? 'opus' : '',
  });
  const headers = { ...(up0.headers || {}) };
  if (req.headers.range) headers.range = req.headers.range;
  const ac = new AbortController();
  req.on('close', () => ac.abort());
  const up = await fetch(up0.url, { headers, signal: ac.signal });
  // pass on only what a cover or a song can be: never a page or a script on Cortex's own address
  const type = String(up.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  const okType = kind === 'cover' ? /^image\/(?!svg)[\w.+-]+$/.test(type)
    : /^audio\/[\w.+-]+$/.test(type) || type === 'application/octet-stream' || type === 'application/ogg' || type === 'video/ogg';
  if (up.ok && !okType) { up.body?.cancel().catch(() => {}); return json(res, 502, { error: 'The music server sent something that isn’t a song or a picture' }); }
  const out = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" };
  for (const h of (up.ok ? ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'] : [])) {
    const v = up.headers.get(h);
    if (v) out[h] = v;
  }
  out['cache-control'] = kind === 'cover' ? 'private, max-age=604800' : 'private, no-cache';
  res.writeHead(up.status, out);
  if (!up.body) return res.end();
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
}

// ---------- static web app ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon',
};
function serveStatic(req, res, url) {
  let rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(DIST, rel);
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  if (!existsSync(file)) { res.writeHead(503); return res.end('Web app not built yet'); }
  const immutable = file.includes('/assets/');
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] || 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

// The Android app's bundled interface runs at https://localhost and calls this server cross-origin.
const APP_ORIGINS = new Set(['https://localhost', 'http://localhost', 'capacitor://localhost']);


process.on('unhandledRejection', (e) => console.error(new Date().toISOString(), 'unhandled', e?.message || e));

http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end('Bad request'); }
  res.setHeader('x-content-type-options', 'nosniff');
  const origin = req.headers.origin;
  if (origin && APP_ORIGINS.has(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, range');
    res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('access-control-expose-headers', 'content-length, content-range');
    res.setHeader('access-control-max-age', '86400');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/rest/')) return await media(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    if (e.name === 'AbortError') return;
    // Navidrome down / unreachable -> 503 with a clear message (the app shows a banner)
    if ((e instanceof TypeError && /fetch failed/i.test(e.message)) || e.name === 'TimeoutError') {
      console.error(new Date().toISOString(), 'music server unreachable:', e.cause?.code || e.message);
      if (!res.headersSent) json(res, 503, { error: 'Your music server isn’t responding.' });
      else res.destroy();
      return;
    }
    const code = e instanceof NdError ? e.code : e instanceof SyntaxError || e instanceof URIError ? 400 : 500;
    if (code >= 500) console.error(new Date().toISOString(), req.method, url.pathname, e.message);
    if (!res.headersSent) json(res, code, { error: e.message });
    else res.destroy();
  }
}).listen(PORT, HOST, () => console.log(`Cortex on http://${HOST}:${PORT} (music server ${DEFAULT_SERVER || 'not set'})`));
