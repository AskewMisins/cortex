// SQLite storage for the brain. Uses Node's built-in node:sqlite (no npm deps).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync, chmodSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

// The database holds the music servers' tokens: only the user Cortex runs as may read it.
// Folder 700, files 600, at every start (also for a folder made by an older version). A folder that belongs to
// another user (a bind mount) is left as it is, with one line in the log.
export function lockDown(file) {
  const dir = dirname(file);
  const me = typeof process.getuid === 'function' ? process.getuid() : null;
  const fix = (p, mode) => {
    try {
      if (!existsSync(p)) return true;
      const st = statSync(p);
      if (me !== null && st.uid !== me) return false;
      if ((st.mode & 0o777) !== mode) chmodSync(p, mode);
      return true;
    } catch { return false; }
  };
  const ok = [fix(dir, 0o700), ...['', '-wal', '-shm'].map((x) => fix(file + x, 0o600)), fix(dir + '/cover.key', 0o600)];
  if (ok.includes(false)) console.log(`note: could not make ${dir} private (it belongs to another user); check who can read it`);
}

export function openDb(file) {
  process.umask(0o077); // new files (database, -wal, -shm, cover.key) are private from the start
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  lockDown(file);
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS prefs (
      username TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (username, key)
    );
    -- Music servers in a Cortex profile (profile = the 'username' used everywhere else). cred = JSON tokens, never a password.
    CREATE TABLE IF NOT EXISTS connections (
      id TEXT PRIMARY KEY,
      profile TEXT NOT NULL,
      kind TEXT NOT NULL,          -- 'navidrome' (any Subsonic server) | 'jellyfin'
      url TEXT NOT NULL,
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      cred TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS connections_profile ON connections (profile);
    -- LRCLIB lookups (lyrics), including misses, so a song is asked about once.
    CREATE TABLE IF NOT EXISTS lyrics_cache (k TEXT PRIMARY KEY, json TEXT, ts INTEGER NOT NULL);
    -- where the user stopped in each podcast episode
    CREATE TABLE IF NOT EXISTS podcast_progress (
      username TEXT NOT NULL, episode_id TEXT NOT NULL, position REAL NOT NULL, duration REAL,
      done INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL,
      PRIMARY KEY (username, episode_id)
    );
    -- measured loudness per music file (path relative to the Music library), for "Even out volume"
    CREATE TABLE IF NOT EXISTS loudness (path TEXT PRIMARY KEY, lufs REAL NOT NULL, size INTEGER, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      salt TEXT NOT NULL,          -- Navidrome subsonic salt (never the password)
      token TEXT NOT NULL,         -- Navidrome subsonic token = md5(password+salt), from /auth/login
      jwt TEXT,                    -- Navidrome native API token (refreshed on use)
      created INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    -- value: 1 = like, -1 = dislike. Neutral = no row.
    CREATE TABLE IF NOT EXISTS feedback (
      username TEXT NOT NULL,
      song_id TEXT NOT NULL,
      artist_id TEXT,
      artist TEXT,
      genre TEXT,
      value INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY (username, song_id)
    );
    -- event: 'play' (listened 30s+ or half), 'skip' (skipped before that)
    CREATE TABLE IF NOT EXISTS plays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      song_id TEXT NOT NULL,
      artist_id TEXT,
      artist TEXT,
      genre TEXT,
      context TEXT,
      event TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS plays_user_ts ON plays (username, ts);
  `);
  // v2: album id on feedback (likes/dislikes are also learned per album and per artist+genre)
  // v4: loudness rows remember the Navidrome song id, so levelling works after a restart without a Navidrome login
  const lcols = db.prepare('PRAGMA table_info(loudness)').all().map((c) => c.name);
  if (!lcols.includes('song_id')) db.exec('ALTER TABLE loudness ADD COLUMN song_id TEXT');
  // v3: app sessions carry a media token (audio/cover URLs can't send headers)
  const scols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
  if (!scols.includes('media_token')) db.exec('ALTER TABLE sessions ADD COLUMN media_token TEXT');
  const cols = db.prepare('PRAGMA table_info(feedback)').all().map((c) => c.name);
  if (!cols.includes('album_id')) db.exec('ALTER TABLE feedback ADD COLUMN album_id TEXT');
  return db;
}
