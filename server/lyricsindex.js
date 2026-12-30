// Search by lyrics: a background job collects each song's lyrics (the music server's own, plus LRCLIB if ONLINE_LYRICS=on;
// politely: one song every ~1.5 s, outside QUIET_HOURS) into a full-text index; search then also finds songs by a line.
// Songs are stored by their Navidrome id, so every profile can use the same index.
import { Library, connections } from './library.js';
import { Loudness } from './loudness.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class LyricsIndex {
  constructor(db) {
    this.db = db;
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS lyrics_fts USING fts5(song_id UNINDEXED, artist, title, body);
      CREATE TABLE IF NOT EXISTS lyrics_seen (song_id TEXT PRIMARY KEY, found INTEGER NOT NULL, ts INTEGER NOT NULL);
    `);
    this.running = false;
    this.status = { indexed: 0, checked: 0, total: 0, state: 'idle' };
    this.counts();
  }

  counts() {
    this.status.indexed = this.db.prepare('SELECT COUNT(*) n FROM lyrics_seen WHERE found=1').get().n;
    this.status.checked = this.db.prepare('SELECT COUNT(*) n FROM lyrics_seen').get().n;
  }

  // a profile with a Navidrome connection, to list songs and fetch lyrics through
  lib() {
    const row = this.db.prepare(`SELECT profile FROM connections WHERE kind='navidrome' AND enabled=1 ORDER BY created LIMIT 1`).get();
    return row ? new Library(this.db, row.profile) : null;
  }

  async allSongs(lib) {
    const c = lib.conns.find((x) => x.kind === 'navidrome');
    if (!c) return [];
    const be = lib.be(c);
    await be.musicFolder();
    const out = [];
    for (let off = 0; off < 50000; off += 500) {
      const r = await be.sub('search3', { query: '', songCount: 500, songOffset: off, artistCount: 0, albumCount: 0, musicFolderId: await be.musicFolder() });
      const page = r.searchResult3?.song || [];
      out.push(...page.map((x) => ({ raw: x.id, gid: `${c.id}~${x.id}`, artist: x.displayArtist || x.artist || '', title: x.title || '', genre: x.genre || '' })));
      if (page.length < 500) break;
    }
    return out.filter((s) => !/podcast/i.test(s.genre));
  }

  async harvest(limit = Infinity) {
    if (this.running) return;
    this.running = true;
    this.status.state = 'collecting';
    try {
      const lib = this.lib();
      if (!lib) return;
      const songs = await this.allSongs(lib);
      this.status.total = songs.length;
      const seen = new Set(this.db.prepare('SELECT song_id FROM lyrics_seen').all().map((r) => r.song_id));
      const todo = songs.filter((s) => !seen.has(s.raw)).slice(0, limit);
      if (todo.length) console.log(new Date().toISOString(), `lyrics: ${todo.length} songs to look up`);
      for (const s of todo) {
        while (Loudness.quietHours()) { this.status.state = 'paused'; await sleep(60_000); }
        this.status.state = 'collecting';
        const l = await lib.lyrics(s.gid).catch(() => undefined);
        if (l === undefined) { await sleep(5000); continue; } // network trouble: try this one next time
        const body = (l?.lines || []).map((x) => x.text).filter((t) => t && t.trim()).join('\n');
        this.db.exec('BEGIN');
        try {
          this.db.prepare('DELETE FROM lyrics_fts WHERE song_id=?').run(s.raw);
          if (body) this.db.prepare('INSERT INTO lyrics_fts (song_id, artist, title, body) VALUES (?,?,?,?)').run(s.raw, s.artist, s.title, body);
          this.db.prepare('INSERT INTO lyrics_seen (song_id, found, ts) VALUES (?,?,?) ON CONFLICT(song_id) DO UPDATE SET found=excluded.found, ts=excluded.ts')
            .run(s.raw, body ? 1 : 0, Date.now());
          this.db.exec('COMMIT');
        } catch (e) { this.db.exec('ROLLBACK'); }
        this.counts();
        await sleep(1500);
      }
      if (todo.length) console.log(new Date().toISOString(), `lyrics: done (${this.status.indexed} songs have lyrics)`);
    } finally {
      this.running = false;
      this.status.state = 'idle';
    }
  }

  start() {
    setTimeout(() => this.harvest().catch((e) => console.error('lyrics', e.message)), 90_000);
    setInterval(() => { const d = new Date(); if (d.getHours() === 3 && d.getMinutes() === 30) this.harvest().catch(() => {}); }, 60_000);
  }

  // Songs whose lyrics contain the words (the exact phrase first, then all the words). For the asking profile.
  async search(lib, q, n = 6) {
    const words = String(q).toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
    if (words.length < 2 && (words[0] || '').length < 4) return [];
    const nav = lib.conns.find((c) => c.kind === 'navidrome');
    if (!nav) return [];
    const clean = words.map((w) => w.replace(/'/g, ''));
    const phrase = `body : "${clean.join(' ')}"`;
    const all = `body : (${clean.map((w, i) => (i === clean.length - 1 ? `${w}*` : w)).join(' AND ')})`;
    const rows = [];
    const seen = new Set();
    for (const match of [phrase, all]) {
      let found = [];
      try {
        found = this.db.prepare(`SELECT song_id, snippet(lyrics_fts, 3, '', '', '…', 10) line FROM lyrics_fts WHERE lyrics_fts MATCH ? ORDER BY rank LIMIT ?`).all(match, n * 2);
      } catch { found = []; }
      for (const r of found) if (!seen.has(r.song_id)) { seen.add(r.song_id); rows.push(r); }
      if (rows.length >= n) break;
    }
    const songs = await Promise.all(rows.slice(0, n).map((r) => lib.getSong(`${nav.id}~${r.song_id}`).then((s) => (s ? { ...s, lyricLine: r.line.replace(/\s*\n\s*/g, ' / ') } : null)).catch(() => null)));
    return songs.filter(Boolean);
  }
}
export { connections };
