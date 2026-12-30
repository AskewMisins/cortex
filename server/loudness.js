// "Even out volume": measure each song's loudness once (EBU R128 integrated LUFS, ffmpeg) and hand out a per-song
// gain. Gentle on the machine: one file at a time, nice 19 + idle IO, pause when the disk is busy and during QUIET_HOURS,
// daily pass for new songs at 08:00. Music is mounted read-only at MUSIC_DIR (optional: without it, no measuring).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const MUSIC_DIR = process.env.MUSIC_DIR || '/music';
// The file for a path the music server gave, or null if it would point outside the music folder.
export function musicFile(rel, dir = MUSIC_DIR) {
  const file = resolve(dir, String(rel || ''));
  return file.startsWith(resolve(dir) + sep) ? file : null;
}
const TARGET = -14; // LUFS (what Spotify/YouTube use); louder songs get turned down to this, quieter ones are left alone
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Loudness {
  constructor(db, getConns) {
    this.db = db;
    this.getConns = getConns; // () => Navidrome connections [{id, url, cred:{jwt}}] (file paths come from the native API)
    this.byId = new Map(); // navidrome song id -> lufs
    this.url = null;
    this.running = false;
    this.status = { measured: 0, total: 0, state: 'idle' };
  }

  // Any connection to this Navidrome counts, whatever address was typed (127.0.0.1, a host name, a VPN address):
  // song ids are random per Navidrome install, so a hit in the map means it's the same server.
  gain(c, rawId) {
    if (!c || c.kind !== 'navidrome') return undefined;
    const l = this.byId.get(rawId);
    return l == null ? undefined : Math.round((TARGET - l) * 10) / 10;
  }

  // Navidrome's native API needs a login token (expires ~24 h after last use). Try every connection to the server,
  // save the renewed token Navidrome sends back, so a running Cortex keeps it alive. null = no working token.
  async songs() {
    for (const c of this.getConns()) {
      if (!c?.cred?.jwt) continue;
      const out = [];
      let ok = true;
      for (let start = 0; ; start += 500) {
        const r = await fetch(`${c.url}/api/song?_start=${start}&_end=${start + 500}&library_id=1`,
          { headers: { 'x-nd-authorization': `Bearer ${c.cred.jwt}` }, signal: AbortSignal.timeout(20000) }).catch(() => null);
        if (!r || !r.ok) { ok = false; break; }
        const fresh = r.headers.get('x-nd-authorization');
        if (fresh) {
          const jwt = fresh.replace(/^Bearer\s+/i, '');
          if (jwt !== c.cred.jwt) { c.cred.jwt = jwt; this.db.prepare('UPDATE connections SET cred=? WHERE id=?').run(JSON.stringify(c.cred), c.id); }
        }
        const page = await r.json();
        out.push(...page.map((x) => ({ id: x.id, path: x.path, size: x.size })));
        if (page.length < 500) break;
      }
      if (ok) return out;
    }
    return null;
  }

  // gains by Navidrome song id: from the saved mapping first (works without a token), then refreshed from Navidrome
  loadSaved() {
    this.byId = new Map(this.db.prepare('SELECT song_id, lufs FROM loudness WHERE song_id IS NOT NULL').all().map((r) => [r.song_id, r.lufs]));
    this.status.measured = this.byId.size;
  }

  async refreshIndex() {
    const list = await this.songs().catch(() => null);
    if (!list) { if (!this.byId.size) this.loadSaved(); return []; } // no working token: keep what we have
    const known = new Map(this.db.prepare('SELECT path, lufs FROM loudness').all().map((r) => [r.path, r.lufs]));
    const setId = this.db.prepare('UPDATE loudness SET song_id=? WHERE path=? AND (song_id IS NULL OR song_id<>?)');
    for (const s of list) if (known.has(s.path)) setId.run(s.id, s.path, s.id);
    this.byId = new Map(list.filter((s) => known.has(s.path)).map((s) => [s.id, known.get(s.path)]));
    this.status.total = list.length;
    this.status.measured = this.byId.size;
    return list;
  }

  // QUIET_HOURS="04:00-05:00,06:00-07:30": background work pauses then (e.g. while your backups run). Default: none.
  static quietHours() {
    const d = new Date(); const m = d.getHours() * 60 + d.getMinutes();
    const mins = (t) => { const [h, mm] = t.split(':').map(Number); return h * 60 + (mm || 0); };
    return String(process.env.QUIET_HOURS || '').split(',').map((r) => r.trim()).filter((r) => /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/.test(r))
      .some((r) => { const [a, b] = r.split('-').map(mins); return a <= b ? m >= a && m < b : m >= a || m < b; });
  }
  static ioPressure() {
    try { return Number(/some avg10=[\d.]+ avg60=([\d.]+)/.exec(readFileSync('/proc/pressure/io', 'utf8'))?.[1] || 0); } catch { return 0; }
  }

  measure(file) {
    return new Promise((resolve) => {
      const args = ['-n', '19', 'ionice', '-c3', 'ffmpeg', '-nostats', '-hide_banner', '-i', file, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'];
      const p = spawn('nice', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; if (err.length > 200_000) err = err.slice(-50_000); });
      p.on('close', () => {
        const m = /I:\s+(-?[\d.]+) LUFS/.exec(err.slice(err.lastIndexOf('Summary:')));
        resolve(m ? Number(m[1]) : null);
      });
      p.on('error', () => resolve(null));
    });
  }

  // Measure every song that isn't measured yet (or whose file changed). Safe to call any time; one run at a time.
  async scan() {
    if (this.running) return;
    this.running = true;
    this.status.state = 'scanning';
    try {
      const list = await this.refreshIndex();
      if (!list.length) return; // no working Navidrome token right now: nothing to measure against
      const known = new Map(this.db.prepare('SELECT path, size FROM loudness').all().map((r) => [r.path, r.size]));
      const todo = list.filter((s) => known.get(s.path) !== s.size);
      if (todo.length) console.log(new Date().toISOString(), `loudness: ${todo.length} songs to measure`);
      let n = 0;
      for (const s of todo) {
        while (Loudness.quietHours() || Loudness.ioPressure() > 30) { this.status.state = 'paused'; await sleep(60_000); }
        this.status.state = 'scanning';
        const file = musicFile(s.path);
        if (!file) continue; // never outside the music folder
        if (!existsSync(file)) continue;
        const lufs = await this.measure(file);
        if (lufs != null && Number.isFinite(lufs) && lufs > -70) {
          this.db.prepare('INSERT INTO loudness (path, lufs, size, ts, song_id) VALUES (?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET lufs=excluded.lufs, size=excluded.size, ts=excluded.ts, song_id=excluded.song_id')
            .run(s.path, lufs, s.size || statSync(file).size, Date.now(), s.id);
          this.byId.set(s.id, lufs);
          this.status.measured = this.byId.size;
        }
        if (++n % 100 === 0) console.log(new Date().toISOString(), `loudness: ${n}/${todo.length}`);
      }
      if (todo.length) console.log(new Date().toISOString(), 'loudness: done');
    } finally {
      this.running = false;
      this.status.state = 'idle';
    }
  }

  // first scan shortly after start, then every day at 08:00 for new songs; index refreshed hourly
  start() {
    this.loadSaved();
    setTimeout(() => this.scan().catch((e) => console.error('loudness', e.message)), 30_000);
    setInterval(() => {
      const d = new Date();
      if (d.getHours() === 8 && d.getMinutes() === 0) this.scan().catch((e) => console.error('loudness', e.message));
    }, 60_000);
    setInterval(() => { if (!this.running) this.refreshIndex().catch(() => {}); }, 3600_000);
  }
}
