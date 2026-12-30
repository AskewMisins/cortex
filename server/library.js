// One merged library over all of a user's connected servers (Navidrome/Subsonic and Jellyfin, as many as they add:
// their own, a friend's, a podcast box...). Song/album/artist/playlist ids are "<connId>~<rawId>"; an id without
// "~" (data from before multi-server) means the user's first server. The same song on two servers (the user's Navidrome and
// Jellyfin share one folder) is shown once: the earlier server in the user's list wins.
import { randomBytes } from 'node:crypto';
import { SubsonicBackend, NdError, probe as probeSubsonic, login as loginSubsonic } from './backends/subsonic.js';
import { JellyfinBackend, probe as probeJellyfin, login as loginJellyfin } from './backends/jellyfin.js';
import { artistKey } from './brain.js';

export { NdError };
export const SEP = '~';
// per-song volume levelling gain (dB), set by index.js (see loudness.js)
let gainFor = () => undefined;
export const setGainSource = (f) => { gainFor = f; };
export const newConnId = () => 'c' + randomBytes(4).toString('hex');

// Backends keep small caches (artist index), so reuse them across requests while the credentials are unchanged.
const pool = new Map();
function backend(db, c) {
  const key = `${c.kind}|${c.url}|${c.credJson}`;
  const hit = pool.get(c.id);
  if (hit && hit.key === key) return hit.be;
  const onCred = (cred) => db.prepare('UPDATE connections SET cred=? WHERE id=?').run(JSON.stringify(cred), c.id);
  const be = c.kind === 'jellyfin' ? new JellyfinBackend(c) : new SubsonicBackend(c, onCred);
  pool.set(c.id, { key, be });
  return be;
}

const parse = (r) => ({ ...r, cred: JSON.parse(r.cred), credJson: r.cred });

export function connections(db, profile) {
  return db.prepare('SELECT * FROM connections WHERE profile=? ORDER BY position, created').all(profile).map(parse);
}

// Which kind of server is at this address? Then log in (password used once, never stored).
export async function connect(url, username, password, connId) {
  url = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new NdError('Server address must start with http:// or https://', 400);
  const [jf, ss] = await Promise.all([probeJellyfin(url), probeSubsonic(url)]);
  if (jf) return { kind: 'jellyfin', url, ...(await loginJellyfin(url, username, password, connId)) };
  if (ss) return { kind: 'navidrome', url, ...(await loginSubsonic(url, username, password)) };
  throw new NdError('No Navidrome, Subsonic or Jellyfin server answered at that address', 400);
}

// Podcast episodes never go into music lists (radio, mix, search, suggested, liked, recent), whatever the server.
export const isPodcast = (s) => /podcast/i.test(s?.genre || '');

const normTitle = (t) => String(t || '').toLowerCase().replace(/\s*[([].*?(remaster|version|explicit|clean).*?[)\]]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const songKey = (s) => `${artistKey(s)}|${normTitle(s.title)}`;

export class Library {
  constructor(db, profile) {
    this.db = db;
    this.profile = profile;
    this.conns = connections(db, profile).filter((c) => c.enabled);
    if (!this.conns.length) throw new NdError('No music server connected', 401);
  }

  get primary() { return this.conns[0]; }
  be(c) { return backend(this.db, c); }
  multi() { return this.conns.length > 1; }

  split(gid) {
    gid = String(gid || '');
    const i = gid.indexOf(SEP);
    const c = i < 0 ? this.primary : this.conns.find((x) => x.id === gid.slice(0, i));
    if (!c) throw new NdError('That song’s server isn’t connected any more', 404);
    const raw = gid.slice(i + 1);
    if (/[/\\?#%]|\.\./.test(raw)) throw new NdError('Bad id', 400); // ids go into the music server's URLs
    return { c, raw };
  }
  g(c, raw) { return raw ? `${c.id}${SEP}${raw}` : ''; }
  wrap(c, s) {
    if (!s) return null;
    const gain = gainFor(c, s.id);
    return { ...s, id: this.g(c, s.id), artistId: this.g(c, s.artistId), albumId: this.g(c, s.albumId), cover: this.g(c, s.cover), server: c.id, ...(gain != null ? { gain } : {}) };
  }
  wrapAll(c, list) { return (list || []).map((s) => this.wrap(c, s)).filter(Boolean); }

  // Run on every server; a server being down doesn't break the others. Throws only if ALL fail.
  async each(fn) {
    const res = await Promise.allSettled(this.conns.map((c) => fn(this.be(c), c)));
    const ok = res.map((r, i) => (r.status === 'fulfilled' ? { c: this.conns[i], v: r.value } : null)).filter(Boolean);
    if (!ok.length) throw res[0].reason;
    return ok;
  }
  dedupe(list) {
    const seen = new Set();
    return list.filter((s) => {
      if (!s || isPodcast(s)) return false;
      const k = songKey(s);
      if (seen.has(k) || seen.has(s.id)) return false;
      seen.add(k); seen.add(s.id);
      return true;
    });
  }
  async mergedSongs(fn) {
    const parts = await this.each(fn);
    return this.dedupe(parts.flatMap(({ c, v }) => this.wrapAll(c, v)));
  }

  // ---------- songs ----------
  async getSong(gid) { const { c, raw } = this.split(gid); return this.wrap(c, await this.be(c).getSong(raw)); }
  async similarSongs(gid, n) { const { c, raw } = this.split(gid); return this.wrapAll(c, await this.be(c).similarSongs(raw, n)).filter((s) => !isPodcast(s)); }
  randomSongs(opts) {
    const size = Math.max(10, Math.ceil(opts.size / this.conns.length) + (this.multi() ? 10 : 0));
    return this.mergedSongs((be) => be.randomSongs({ ...opts, size }));
  }
  async genres() { const parts = await this.each((be) => be.genres()); return [...new Set(parts.flatMap(({ v }) => v))]; }
  songsByArtistName(name, n) { return this.mergedSongs((be) => be.songsByArtistName(name, n)); }

  // Weighted groups of songs "like this artist", from every server. cached(key, fn) memoises slow lookups.
  async artistRadio(seed, cached) {
    const { c: seedConn, raw } = this.split(seed.id);
    const key = artistKey(seed);
    const parts = await this.each((be, c) => {
      const local = c.id === seedConn.id ? { ...seed, id: raw, artistId: this.split(seed.artistId || '').raw } : { ...seed, artistId: '' };
      return be.artistRadio(local, key, (k, fn) => cached(`${c.id}:${k}`, fn));
    });
    return parts.flatMap(({ c, v }) => v.map((grp) => ({ w: grp.w, songs: this.wrapAll(c, grp.songs).filter((s) => !isPodcast(s)) })));
  }

  async search(q, opts) {
    const parts = await this.each((be) => be.search(q, opts));
    return {
      songs: this.dedupe(parts.flatMap(({ c, v }) => this.wrapAll(c, v.songs))),
      artists: dedupeBy(parts.flatMap(({ c, v }) => v.artists.map((a) => ({ ...a, id: this.g(c, a.id), cover: this.g(c, a.cover) }))), (a) => a.name.toLowerCase()),
      albums: dedupeBy(parts.flatMap(({ c, v }) => v.albums.map((a) => ({ ...a, id: this.g(c, a.id), cover: this.g(c, a.cover) }))), (a) => `${a.name}|${a.artist}`.toLowerCase()),
    };
  }

  // ---------- likes / plays ----------
  starred() { return this.mergedSongs((be) => be.starred()); }
  async star(gid) { const { c, raw } = this.split(gid); await this.be(c).star(raw); }
  async unstar(gid) { const { c, raw } = this.split(gid); await this.be(c).unstar(raw); }
  async scrobble(gid, submission) { const { c, raw } = this.split(gid); await this.be(c).scrobble(raw, submission); }
  async recent(n) {
    const parts = await this.each((be) => be.recent(n));
    const all = parts.flatMap(({ c, v }) => v.map((x) => ({ at: x.at, song: this.wrap(c, x.song) })));
    all.sort((a, b) => b.at - a.at);
    return this.dedupe(all.map((x) => x.song)).slice(0, n);
  }

  // ---------- playlists ----------
  async playlists() {
    const parts = await this.each((be) => be.playlists());
    return parts.flatMap(({ c, v }) => v.map((p) => ({ ...p, id: this.g(c, p.id), cover: this.g(c, p.cover), server: this.multi() ? c.name : '' })));
  }
  async playlist(gid) {
    const { c, raw } = this.split(gid);
    const p = await this.be(c).playlist(raw);
    return { ...p, id: gid, songs: this.wrapAll(c, p.songs) };
  }
  // Songs from another server than the playlist's: use the same song on the playlist's server if it has it.
  async localIds(c, gids) {
    const ids = [];
    let skipped = 0;
    for (const gid of gids) {
      const { c: sc, raw } = this.split(gid);
      if (sc.id === c.id) { ids.push(raw); continue; }
      const s = await this.be(sc).getSong(raw).catch(() => null);
      const same = s && await this.be(c).findSong(s.title, artistKey(s)).catch(() => null);
      if (same) ids.push(same.id); else skipped++;
    }
    return { ids, skipped };
  }
  async createPlaylist(name, gids) {
    const c = gids.length ? this.split(gids[0]).c : this.primary;
    const { ids, skipped } = await this.localIds(c, gids);
    return { id: this.g(c, await this.be(c).createPlaylist(name, ids)), skipped };
  }
  // Never adds a song that's already in the playlist (same id, or the same song from another server).
  async addToPlaylist(gid, gids) {
    const { c, raw } = this.split(gid);
    const current = await this.be(c).playlist(raw).then((p) => p.songs).catch(() => []);
    const have = new Set(current.map((x) => x.id));
    const haveKeys = new Set(current.map(songKey));
    const { ids, skipped } = await this.localIds(c, gids);
    const fresh = [...new Set(ids)].filter((id) => !have.has(id));
    const already = ids.length - fresh.length;
    // same song under another id (e.g. a remaster duplicate in the library)
    const toAdd = [];
    for (const id of fresh) {
      const x = await this.be(c).getSong(id).catch(() => null);
      if (x && haveKeys.has(songKey(x))) continue;
      toAdd.push(id);
    }
    if (toAdd.length) await this.be(c).addToPlaylist(raw, toAdd);
    return { added: toAdd.length, skipped, already: already + (fresh.length - toAdd.length) };
  }
  async removeFromPlaylist(gid, index) { const { c, raw } = this.split(gid); await this.be(c).removeFromPlaylist(raw, index); }
  async renamePlaylist(gid, name) { const { c, raw } = this.split(gid); await this.be(c).renamePlaylist(raw, name); }
  async deletePlaylist(gid) { const { c, raw } = this.split(gid); await this.be(c).deletePlaylist(raw); }
  async assertOwner(gid) {
    const { c, raw } = this.split(gid);
    const p = await this.be(c).playlist(raw);
    if (!p.own) throw new NdError('Not your playlist', 403);
  }

  async album(gid) { const { c, raw } = this.split(gid); const a = await this.be(c).album(raw); return { ...a, id: gid, songs: this.wrapAll(c, a.songs) }; }
  async artist(gid) { const { c, raw } = this.split(gid); const a = await this.be(c).artist(raw); return { ...a, id: gid, songs: this.wrapAll(c, a.songs) }; }

  // ---------- podcasts (never mixed into music) ----------
  async podcastShows() {
    const parts = await this.each((be) => be.podcastShows());
    const shows = parts.flatMap(({ c, v }) => v.map((x) => ({ ...x, id: this.g(c, x.id), cover: this.g(c, x.cover) })));
    shows.sort((a, b) => String(b.latest).localeCompare(String(a.latest)));
    return shows;
  }
  async podcastEpisodes(gid) {
    const { c, raw } = this.split(gid);
    const r = await this.be(c).podcastEpisodes(raw);
    return { ...r, id: gid, cover: this.g(c, r.cover), episodes: this.wrapAll(c, r.episodes) };
  }

  // Lyrics from the song's server. If it has none and ONLINE_LYRICS=on, from LRCLIB (lrclib.net, free and public):
  // this server sends it the song's artist, title and length, nothing about the user.
  async lyrics(gid) {
    const { c, raw } = this.split(gid);
    const own = await this.be(c).lyrics(raw).catch(() => null);
    if (own?.lines?.some((l) => l.text.trim())) return own;
    if (process.env.ONLINE_LYRICS !== 'on') return null;
    const s = await this.be(c).getSong(raw).catch(() => null);
    return s ? lrclib(this.db, s) : null;
  }
  mediaUrl(kind, gid, p) { const { c, raw } = this.split(gid); return this.be(c).mediaUrl(kind, raw, p); }
}

async function lrclib(db, s) {
  const artist = s.artist.split(/\s*(?:\/|;|,|&| feat\.? | ft\.? )\s*/i)[0];
  const title = s.title.replace(/\s*[([](feat|ft|with)\.?[^)\]]*[)\]]/i, '').trim();
  const k = `${artist}|${title}|${Math.round(s.duration / 2)}`.toLowerCase();
  const hit = db.prepare('SELECT json, ts FROM lyrics_cache WHERE k=?').get(k);
  if (hit && (hit.json || Date.now() - hit.ts < 7 * 86400_000)) return hit.json ? JSON.parse(hit.json) : null;
  const q = new URLSearchParams({ artist_name: artist, track_name: title });
  if (s.duration) q.set('duration', String(Math.round(s.duration)));
  let out = null;
  try {
    const r = await fetch(`https://lrclib.net/api/get?${q}`, { headers: { 'user-agent': 'Cortex music player' }, signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const d = await r.json();
      if (d.syncedLyrics) {
        const lines = [];
        for (const ln of d.syncedLyrics.split(/\r?\n/)) {
          const m = ln.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s?(.*)$/);
          if (m) lines.push({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3] });
        }
        if (lines.length) out = { synced: true, lines, source: 'LRCLIB' };
      } else if (d.plainLyrics) out = { synced: false, lines: d.plainLyrics.split(/\r?\n/).map((text) => ({ t: null, text })), source: 'LRCLIB' };
    } else if (r.status !== 404) return null; // service trouble: don't cache
  } catch { return null; }
  db.prepare('INSERT INTO lyrics_cache (k, json, ts) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET json=excluded.json, ts=excluded.ts').run(k, out ? JSON.stringify(out) : null, Date.now());
  return out;
}

function dedupeBy(list, key) {
  const seen = new Set();
  return list.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; });
}
