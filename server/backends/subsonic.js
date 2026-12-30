// Navidrome (and other OpenSubsonic servers). Works with RAW ids; library.js adds the server prefix.
// conn: { id, url, username, cred: { salt, token, jwt } } — never a password.
const CLIENT = 'cortex';

export class NdError extends Error {
  constructor(msg, code) { super(msg); this.code = code; }
}

const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

// One song shape for the whole app (raw ids).
export function song(x) {
  if (!x) return null;
  return {
    id: x.id,
    title: x.title,
    artist: x.displayArtist || x.artist || '',
    artistId: x.artistId || x.artists?.[0]?.id || '',
    album: x.album || '',
    albumId: x.albumId || '',
    duration: x.duration || 0,
    genre: x.genre || x.genres?.[0]?.name || '',
    genres: (x.genres || []).map((g) => g.name).filter(Boolean),
    year: x.year || 0,
    suffix: x.suffix || '',
    track: x.track || 0,
    created: x.created || '',
    cover: x.coverArt || x.id,
    starred: !!x.starred,
  };
}

// Is there a Subsonic server at this address?
export async function probe(url) {
  try {
    const r = await fetch(`${trimUrl(url)}/rest/ping.view?f=json&v=1.16.1&c=${CLIENT}`, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    return !!j['subsonic-response'];
  } catch { return false; }
}

// Login: the password goes to the server once and is never stored.
export async function login(url, username, password) {
  url = trimUrl(url);
  const res = await fetch(`${url}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (res && res.status === 401) throw new NdError('Wrong username or password', 401);
  if (res && res.ok) {
    const j = await res.json();
    if (j.subsonicToken && j.subsonicSalt) {
      return { username: j.username, name: j.name, cred: { salt: j.subsonicSalt, token: j.subsonicToken, jwt: j.token } };
    }
  }
  // Plain Subsonic server (not Navidrome): token auth computed here, then the password is dropped.
  const { createHash, randomBytes } = await import('node:crypto');
  const salt = randomBytes(8).toString('hex');
  const token = createHash('md5').update(password + salt).digest('hex');
  const b = new SubsonicBackend({ id: 'probe', url, username, cred: { salt, token } });
  await b.sub('ping');
  return { username, name: username, cred: { salt, token } };
}

export class SubsonicBackend {
  constructor(conn, onCred) {
    this.conn = conn;
    this.url = trimUrl(conn.url);
    this.kind = 'navidrome';
    this.onCred = onCred || (() => {});
    this.artistIdx = { at: 0, map: new Map() };
    this.folders = { at: 0, music: undefined, podcasts: [] };
  }

  // The Music library's id when the server also has others (a "Podcasts" library): music calls ask for it only.
  // undefined = only one library, or several music ones (then the podcast filter in library.js does the job).
  async musicFolder() {
    if (Date.now() - this.folders.at < 10 * 60_000) return this.folders.music;
    let music;
    let podcasts = [];
    try {
      const all = (await this.sub('getMusicFolders')).musicFolders?.musicFolder || [];
      const isPod = (f) => /podcast/i.test(String(f.name || '').trim());
      const nonPod = all.filter((f) => !isPod(f));
      podcasts = all.filter(isPod).map((f) => f.id);
      if (all.length > 1 && nonPod.length === 1) music = nonPod[0].id;
    } catch { /* keep undefined */ }
    this.folders = { at: Date.now(), music, podcasts };
    return music;
  }

  // ---------- podcasts: a separate library ("Podcast(s)"), one album per show ----------
  async podcastShows() {
    await this.musicFolder();
    const out = [];
    for (const fid of this.folders.podcasts) {
      const r = await this.sub('getAlbumList2', { type: 'newest', size: 500, musicFolderId: fid });
      for (const a of r.albumList2?.album || []) {
        out.push({ id: a.id, name: a.name, channel: a.artist || '', cover: a.coverArt || a.id, count: a.songCount || 0, latest: a.created || '' });
      }
    }
    return out;
  }
  async podcastEpisodes(showId) {
    const a = (await this.sub('getAlbum', { id: showId })).album;
    const eps = (a.song || []).map(song);
    // the episode's own date (YYYY-MM-DD tag) comes from Navidrome's native API; Subsonic only has the year
    const dates = new Map((await this.native(`/api/song?album_id=${encodeURIComponent(showId)}&_start=0&_end=2000`).catch(() => []) || [])
      .map((x) => [x.id, x.date || x.releaseDate || '']));
    for (const e of eps) e.date = dates.get(e.id) || '';
    // newest first: date, then episode number, then when it was added
    eps.sort((x, y) => String(y.date).localeCompare(String(x.date)) || (y.track || 0) - (x.track || 0) || String(y.created).localeCompare(String(x.created)));
    return { id: a.id, name: a.name, channel: a.artist || '', cover: a.coverArt || a.id, episodes: eps };
  }

  authParams() {
    const c = this.conn.cred;
    return new URLSearchParams({ u: this.conn.username, t: c.token, s: c.salt, v: '1.16.1', c: CLIENT, f: 'json' });
  }

  async sub(method, params = {}) {
    const q = this.authParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) v.forEach((x) => q.append(k, String(x)));
      else q.set(k, String(v));
    }
    const res = await fetch(`${this.url}/rest/${method}?${q}`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new NdError(`${method}: HTTP ${res.status}`, res.status);
    const body = await res.json();
    const r = body['subsonic-response'];
    if (!r || r.status !== 'ok') {
      const e = r?.error || {};
      throw new NdError(`${method}: ${e.message || 'failed'}`, e.code === 40 || e.code === 41 ? 401 : 502);
    }
    return r;
  }

  async getSong(id) { return song((await this.sub('getSong', { id })).song); }

  async similarSongs(id, n) {
    return ((await this.sub('getSimilarSongs', { id, count: n })).similarSongs?.song || []).map(song);
  }

  async randomSongs({ genre, size }) {
    return ((await this.sub('getRandomSongs', { size, genre, musicFolderId: await this.musicFolder() })).randomSongs?.song || []).map(song);
  }

  // Library artist id for a song's MAIN artist name ("Kamelen/Branco" -> Kamelen); the keyless Deezer/ListenBrainz
  // agents only know similar artists for clean single names.
  async mainArtistId(s, key) {
    if (Date.now() - this.artistIdx.at > 3600_000) {
      const r = await this.sub('getArtists', { musicFolderId: await this.musicFolder() });
      const map = new Map();
      for (const a of (r.artists?.index || []).flatMap((i) => i.artist || [])) {
        const k = a.name.toLowerCase().trim();
        if (!map.has(k)) map.set(k, a.id);
      }
      this.artistIdx = { at: Date.now(), map };
    }
    return this.artistIdx.map.get(key) || s.artistId;
  }

  // Songs for "more like this artist": similar songs of the main artist + songs of similar artists.
  // Returns [{songs, w}] weight groups. cached(key, fn) memoises slow agent lookups.
  async artistRadio(s, key, cached) {
    const aid = await this.mainArtistId(s, key);
    const out = [];
    await Promise.all([
      cached(`ss2:${aid}:50`, () => this.sub('getSimilarSongs2', { id: aid, count: 50 }))
        .then((x) => out.push({ songs: (x.similarSongs2?.song || []).map(song), w: 3 })).catch(() => {}),
      cached(`ai2:${aid}`, () => this.sub('getArtistInfo2', { id: aid, count: 10 })).then(async (r) => {
        const similar = (r.artistInfo2?.similarArtist || []).filter((a) => a.id).slice(0, 8);
        await Promise.all(similar.map((a) =>
          cached(`ss2:${a.id}:12`, () => this.sub('getSimilarSongs2', { id: a.id, count: 12 }))
            .then((x) => out.push({ songs: (x.similarSongs2?.song || []).map(song), w: 2.5 })).catch(() => {})));
      }).catch(() => {}),
    ]);
    return out;
  }

  async genres() {
    const r = await this.sub('getGenres');
    return (r.genres?.genre || []).filter((g) => (g.songCount || 0) > 0).map((g) => g.value);
  }

  async songsByArtistName(name, n) {
    const r = await this.sub('search3', { query: name, songCount: n, artistCount: 0, albumCount: 0, musicFolderId: await this.musicFolder() });
    return (r.searchResult3?.song || []).map(song);
  }

  async search(q, { songCount, songOffset, artistCount, albumCount }) {
    const r = await this.sub('search3', { query: q, songCount, songOffset, artistCount, albumCount, musicFolderId: await this.musicFolder() });
    const sr = r.searchResult3 || {};
    return {
      songs: (sr.song || []).map(song),
      artists: (sr.artist || []).map((a) => ({ id: a.id, name: a.name, cover: a.coverArt || a.id })),
      albums: (sr.album || []).map((a) => ({ id: a.id, name: a.name, artist: a.artist, cover: a.coverArt || a.id })),
    };
  }

  async playlists() {
    const r = await this.sub('getPlaylists');
    return (r.playlists?.playlist || []).map((x) => ({
      id: x.id, name: x.name, count: x.songCount, cover: x.coverArt || x.id,
      own: !x.owner || x.owner === this.conn.username, changed: String(x.changed || ''),
    }));
  }

  async playlist(id) {
    const pl = (await this.sub('getPlaylist', { id })).playlist;
    return { id: pl.id, name: pl.name, own: !pl.owner || pl.owner === this.conn.username, songs: (pl.entry || []).map(song) };
  }

  async createPlaylist(name, ids) { return (await this.sub('createPlaylist', { name, songId: ids })).playlist?.id; }
  async addToPlaylist(id, ids) { await this.sub('updatePlaylist', { playlistId: id, songIdToAdd: ids }); }
  async removeFromPlaylist(id, index) { await this.sub('updatePlaylist', { playlistId: id, songIndexToRemove: index }); }
  async renamePlaylist(id, name) { await this.sub('updatePlaylist', { playlistId: id, name }); }
  async deletePlaylist(id) { await this.sub('deletePlaylist', { id }); }

  async album(id) {
    const a = (await this.sub('getAlbum', { id })).album;
    return { id: a.id, name: a.name, sub: a.artist, songs: (a.song || []).map(song) };
  }

  async artist(id) {
    const r = await this.sub('getArtist', { id });
    const albums = (r.artist.album || []).slice(0, 25);
    const lists = await Promise.all(albums.map((a) => this.sub('getAlbum', { id: a.id }).then((x) => x.album.song || []).catch(() => [])));
    return { id: r.artist.id, name: r.artist.name, songs: lists.flat().map(song) };
  }

  async starred() { return ((await this.sub('getStarred2', { musicFolderId: await this.musicFolder() })).starred2?.song || []).map(song); }
  async star(id) { await this.sub('star', { id }); }
  async unstar(id) { await this.sub('unstar', { id }); }

  async scrobble(id, submission) {
    await this.sub('scrobble', submission ? { id, submission: true, time: Date.now() } : { id, submission: false });
  }

  // Navidrome native API (JSON), refreshing the stored token when Navidrome hands out a new one.
  async native(path) {
    const c = this.conn.cred;
    if (!c.jwt) return null;
    const res = await fetch(`${this.url}${path}`, { headers: { 'x-nd-authorization': `Bearer ${c.jwt}` }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const fresh = res.headers.get('x-nd-authorization');
    if (fresh) { const jwt = fresh.replace(/^Bearer\s+/i, ''); if (jwt !== c.jwt) { c.jwt = jwt; this.onCred(c); } }
    return res.json();
  }

  // Recently played with dates (Navidrome's native API covers every client). [{song, at}]
  async recent(n) {
    const c = this.conn.cred;
    if (!c.jwt) return [];
    const res = await fetch(`${this.url}/api/song?_sort=play_date&_order=DESC&_start=0&_end=${n}`,
      { headers: { 'x-nd-authorization': `Bearer ${c.jwt}` }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const fresh = res.headers.get('x-nd-authorization');
    if (fresh) { const jwt = fresh.replace(/^Bearer\s+/i, ''); if (jwt !== c.jwt) { c.jwt = jwt; this.onCred(c); } }
    const data = await res.json();
    return (Array.isArray(data) ? data : []).filter((x) => x.playDate).map((x) => ({ song: song(x), at: Date.parse(x.playDate) || 0 }));
  }

  // Lyrics: OpenSubsonic structured (synced) lyrics, else plain. { synced, lines: [{ t: seconds|null, text }] } or null.
  async lyrics(id) {
    try {
      const r = await this.sub('getLyricsBySongId', { id });
      const list = r.lyricsList?.structuredLyrics || [];
      const pick = list.find((l) => l.synced) || list[0];
      if (pick?.line?.length) return { synced: !!pick.synced, lines: pick.line.map((l) => ({ t: pick.synced && l.start != null ? l.start / 1000 : null, text: l.value || '' })) };
    } catch { /* not OpenSubsonic */ }
    const s = await this.getSong(id).catch(() => null);
    if (!s) return null;
    const r = await this.sub('getLyrics', { artist: s.artist.split('/')[0], title: s.title }).catch(() => null);
    const v = r?.lyrics?.value;
    return v ? { synced: false, lines: v.split(/\r?\n/).map((text) => ({ t: null, text })) } : null;
  }

  // Same song on this server, by title + artist (adding another server's song to a playlist here).
  async findSong(title, artistKey) {
    const r = await this.sub('search3', { query: title, songCount: 20, artistCount: 0, albumCount: 0 });
    return (r.searchResult3?.song || []).map(song).find((x) => x.title.toLowerCase() === title.toLowerCase()
      && x.artist.toLowerCase().startsWith(artistKey)) || null;
  }

  // Upstream URL for audio/cover. kind: 'stream' | 'cover' | 'download'. p: { quality: {maxBitRate, format}, offset, size }
  mediaUrl(kind, id, p = {}) {
    const q = this.authParams();
    q.delete('f');
    q.set('id', id);
    if (kind === 'cover') { if (p.size) q.set('size', p.size); return { url: `${this.url}/rest/getCoverArt?${q}` }; }
    if (kind === 'download') return { url: `${this.url}/rest/download?${q}` };
    if (p.maxBitRate) q.set('maxBitRate', p.maxBitRate);
    if (p.format) q.set('format', p.format);
    if (p.offset) q.set('timeOffset', p.offset);
    return { url: `${this.url}/rest/stream?${q}` };
  }
}
