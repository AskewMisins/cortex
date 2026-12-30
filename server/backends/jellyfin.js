// Jellyfin music. Same interface as SubsonicBackend, RAW ids; library.js adds the server prefix.
// conn: { id, url, username, cred: { token, userId } } — never a password.
import { randomBytes } from 'node:crypto';
import { NdError } from './subsonic.js';

const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');
const FIELDS = 'Genres,ProductionYear,ChildCount,DateCreated';
const authHeader = (connId, token) =>
  `MediaBrowser Client="Cortex", Device="Cortex", DeviceId="cortex-${connId}", Version="1.0"${token ? `, Token="${token}"` : ''}`;

export function song(x) {
  if (!x) return null;
  const artists = x.Artists?.length ? x.Artists : x.AlbumArtist ? [x.AlbumArtist] : [];
  return {
    id: x.Id,
    title: x.Name || '',
    artist: artists.join('/'),
    artistId: x.ArtistItems?.[0]?.Id || x.AlbumArtists?.[0]?.Id || '',
    album: x.Album || '',
    albumId: x.AlbumId || '',
    duration: x.RunTimeTicks ? Math.round(x.RunTimeTicks / 1e7) : 0,
    genre: x.Genres?.[0] || '',
    genres: x.Genres || [],
    year: x.ProductionYear || 0,
    suffix: String(x.Container || '').split(',')[0],
    cover: x.ImageTags?.Primary ? x.Id : x.AlbumPrimaryImageTag && x.AlbumId ? x.AlbumId : x.Id,
    starred: !!x.UserData?.IsFavorite,
  };
}

export async function probe(url) {
  try {
    const r = await fetch(`${trimUrl(url)}/System/Info/Public`, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    return /jellyfin/i.test(j.ProductName || '') || !!j.Id && 'StartupWizardCompleted' in j;
  } catch { return false; }
}

export async function login(url, username, password, connId) {
  url = trimUrl(url);
  const res = await fetch(`${url}/Users/AuthenticateByName`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: authHeader(connId) },
    body: JSON.stringify({ Username: username, Pw: password }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401 || res.status === 400) throw new NdError('Wrong username or password', 401);
  if (!res.ok) throw new NdError(`Jellyfin login failed: HTTP ${res.status}`, 502);
  const j = await res.json();
  return { username: j.User?.Name || username, name: j.User?.Name || username, cred: { token: j.AccessToken, userId: j.User?.Id } };
}

export class JellyfinBackend {
  constructor(conn) {
    this.conn = conn;
    this.url = trimUrl(conn.url);
    this.kind = 'jellyfin';
    this.uid = conn.cred.userId;
  }

  async jf(path, { method = 'GET', query = {}, body } = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    const res = await fetch(`${this.url}${path}${q.size ? `?${q}` : ''}`, {
      method,
      headers: { authorization: authHeader(this.conn.id, this.conn.cred.token), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 401) throw new NdError('Jellyfin: not logged in (token expired?)', 401);
    if (!res.ok) throw new NdError(`Jellyfin ${path}: HTTP ${res.status}`, res.status === 404 ? 404 : 502);
    const t = await res.text();
    return t ? JSON.parse(t) : {};
  }

  // Audio items with the fields we need.
  async items(query) {
    const r = await this.jf('/Items', { query: { userId: this.uid, includeItemTypes: 'Audio', recursive: true, fields: FIELDS, enableUserData: true, ...query } });
    return (r.Items || []).map(song);
  }

  async getSong(id) { return song(await this.jf(`/Items/${id}`, { query: { userId: this.uid } })); }

  async similarSongs(id, n) {
    const r = await this.jf(`/Songs/${id}/InstantMix`, { query: { userId: this.uid, limit: n, fields: FIELDS, enableUserData: true } });
    return (r.Items || []).map(song).filter((s) => s.id !== id);
  }

  // Genre names differ per server: Jellyfin keeps "Rap/Hip Hop" as one genre where Navidrome splits it. Match any
  // Jellyfin genre that has the asked-for genre as one of its parts.
  async genresLike(genre) {
    if (!this.genreList || Date.now() - this.genreList.at > 3600_000) {
      const r = await this.jf('/MusicGenres', { query: { userId: this.uid, limit: 1000 } });
      this.genreList = { at: Date.now(), names: (r.Items || []).map((x) => x.Name) };
    }
    const want = genre.toLowerCase().trim();
    return this.genreList.names.filter((n) => n.toLowerCase() === want || n.toLowerCase().split(/\s*[/;,]\s*/).includes(want));
  }
  async randomSongs({ genre, size }) {
    if (!genre) return this.items({ sortBy: 'Random', limit: size });
    const names = await this.genresLike(genre);
    return names.length ? this.items({ sortBy: 'Random', limit: size, genres: names.join('|') }) : [];
  }

  async artistRadio(s, key, cached) {
    const out = [];
    let aid = s.artistId;
    // main artist ("Kamelen/Branco" -> Kamelen)
    const a = await cached(`jfa:${this.conn.id}:${key}`, () => this.jf('/Artists', { query: { userId: this.uid, searchTerm: key, limit: 5 } })).catch(() => null);
    const hit = (a?.Items || []).find((x) => x.Name.toLowerCase() === key);
    if (hit) aid = hit.Id;
    if (!aid) return out;
    await Promise.all([
      cached(`jfmix:${aid}`, () => this.jf(`/Artists/${aid}/InstantMix`, { query: { userId: this.uid, limit: 50, fields: FIELDS, enableUserData: true } }))
        .then((r) => out.push({ songs: (r.Items || []).map(song), w: 3 })).catch(() => {}),
      cached(`jfsim:${aid}`, () => this.jf(`/Artists/${aid}/Similar`, { query: { userId: this.uid, limit: 8 } })).then(async (r) => {
        const ids = (r.Items || []).map((x) => x.Id).slice(0, 8);
        if (ids.length) out.push({ songs: await this.items({ artistIds: ids.join(','), sortBy: 'Random', limit: 80 }), w: 2.5 });
      }).catch(() => {}),
    ]);
    return out;
  }

  async genres() {
    const r = await this.jf('/MusicGenres', { query: { userId: this.uid, limit: 1000 } });
    return (r.Items || []).map((x) => x.Name);
  }

  async songsByArtistName(name, n) {
    const a = await this.jf('/Artists', { query: { userId: this.uid, searchTerm: name, limit: 5 } });
    const ids = (a.Items || []).filter((x) => x.Name.toLowerCase().startsWith(name.toLowerCase())).map((x) => x.Id);
    return ids.length ? this.items({ artistIds: ids.join(','), limit: n, sortBy: 'Random' }) : [];
  }

  async search(q, { songCount, songOffset, artistCount, albumCount }) {
    const [songs, artists, albums] = await Promise.all([
      songCount ? this.items({ searchTerm: q, limit: songCount, startIndex: songOffset || 0 }) : [],
      artistCount ? this.jf('/Artists', { query: { userId: this.uid, searchTerm: q, limit: artistCount } }).then((r) => r.Items || []) : [],
      albumCount ? this.jf('/Items', { query: { userId: this.uid, searchTerm: q, includeItemTypes: 'MusicAlbum', recursive: true, limit: albumCount } }).then((r) => r.Items || []) : [],
    ]);
    return {
      songs,
      // "Kanye West/Jamie Foxx", "Kanye West/Common"... -> one "Kanye West" (its page shows the main artist's songs)
      artists: [...new Map(artists.map((a) => {
        const main = a.Name.split(/\s*(?:\/|;| feat\.? )\s*/i)[0];
        return [main.toLowerCase(), { id: a.Id, name: main, cover: a.Id }];
      }).reverse()).values()].reverse(),
      albums: albums.map((a) => ({ id: a.Id, name: a.Name, artist: a.AlbumArtist || '', cover: a.Id })),
    };
  }

  async playlists() {
    const r = await this.jf('/Items', { query: { userId: this.uid, includeItemTypes: 'Playlist', recursive: true, fields: 'ChildCount,DateCreated,MediaType' } });
    return (r.Items || []).filter((x) => !x.MediaType || x.MediaType === 'Audio').map((x) => ({
      id: x.Id, name: x.Name, count: x.ChildCount || 0, cover: x.Id, own: true, changed: x.DateCreated || '',
    }));
  }

  async playlist(id) {
    const [info, r] = await Promise.all([
      this.jf(`/Items/${id}`, { query: { userId: this.uid } }),
      this.jf(`/Playlists/${id}/Items`, { query: { userId: this.uid, fields: FIELDS, enableUserData: true } }),
    ]);
    let own = true;
    try {
      const p = await this.jf(`/Playlists/${id}/Users/${this.uid}`);
      if (p && p.CanEdit === false) own = false;
    } catch { /* owner is not listed as a share: own */ }
    return { id, name: info.Name, own, songs: (r.Items || []).map(song) };
  }

  async createPlaylist(name, ids) {
    const r = await this.jf('/Playlists', { method: 'POST', body: { Name: name, Ids: ids, UserId: this.uid, MediaType: 'Audio' } });
    return r.Id;
  }
  async addToPlaylist(id, ids) { await this.jf(`/Playlists/${id}/Items`, { method: 'POST', query: { ids: ids.join(','), userId: this.uid } }); }
  async removeFromPlaylist(id, index) {
    const r = await this.jf(`/Playlists/${id}/Items`, { query: { userId: this.uid } });
    const entry = (r.Items || [])[index];
    if (!entry) throw new NdError('Song not in playlist', 400);
    await this.jf(`/Playlists/${id}/Items`, { method: 'DELETE', query: { entryIds: entry.PlaylistItemId } });
  }
  async renamePlaylist(id, name) { await this.jf(`/Playlists/${id}`, { method: 'POST', body: { Name: name } }); }
  async deletePlaylist(id) { await this.jf(`/Items/${id}`, { method: 'DELETE' }); }

  async album(id) {
    const [info, songs] = await Promise.all([
      this.jf(`/Items/${id}`, { query: { userId: this.uid } }),
      this.items({ parentId: id, sortBy: 'ParentIndexNumber,IndexNumber,SortName' }),
    ]);
    return { id, name: info.Name, sub: info.AlbumArtist || '', songs };
  }

  // Jellyfin keeps "Kanye West/Jamie Foxx" as its own artist: show the main artist's songs too.
  async artist(id) {
    const info = await this.jf(`/Items/${id}`, { query: { userId: this.uid } });
    const ids = [id];
    const main = String(info.Name || '').split(/\s*(?:\/|;| feat\.? )\s*/i)[0];
    if (main && main !== info.Name) {
      const a = await this.jf('/Artists', { query: { userId: this.uid, searchTerm: main, limit: 5 } }).catch(() => ({}));
      const hit = (a.Items || []).find((x) => x.Name.toLowerCase() === main.toLowerCase());
      if (hit) ids.unshift(hit.Id);
    }
    const songs = await this.items({ artistIds: ids.join(','), sortBy: 'ProductionYear,Album,ParentIndexNumber,IndexNumber', sortOrder: 'Descending', limit: 500 });
    return { id, name: ids.length > 1 ? main : info.Name, songs };
  }

  starred() { return this.items({ isFavorite: true, sortBy: 'SortName', limit: 5000 }); }
  async star(id) { await this.jf(`/UserFavoriteItems/${id}`, { method: 'POST', query: { userId: this.uid } }); }
  async unstar(id) { await this.jf(`/UserFavoriteItems/${id}`, { method: 'DELETE', query: { userId: this.uid } }); }

  async scrobble(id, submission) {
    if (!submission) return;
    await this.jf(`/UserPlayedItems/${id}`, { method: 'POST', query: { userId: this.uid, datePlayed: new Date().toISOString() } });
  }

  async recent(n) {
    const r = await this.jf('/Items', { query: {
      userId: this.uid, includeItemTypes: 'Audio', recursive: true, sortBy: 'DatePlayed', sortOrder: 'Descending',
      isPlayed: true, limit: n, fields: FIELDS, enableUserData: true,
    } });
    return (r.Items || []).map((x) => ({ song: song(x), at: Date.parse(x.UserData?.LastPlayedDate || '') || 0 }));
  }

  async lyrics(id) {
    let r;
    try { r = await this.jf(`/Audio/${id}/Lyrics`); } catch (e) { if (e.code === 404) return null; throw e; }
    const lines = r.Lyrics || [];
    if (!lines.length) return null;
    const synced = lines.some((l) => l.Start != null && l.Start > 0);
    return { synced, lines: lines.map((l) => ({ t: synced && l.Start != null ? l.Start / 1e7 : null, text: l.Text || '' })) };
  }

  // Podcasts aren't set up for Jellyfin servers yet.
  async podcastShows() { return []; }
  async podcastEpisodes() { throw new NdError('Podcasts are only on Navidrome for now', 404); }

  async findSong(title, artistKey) {
    const list = await this.items({ searchTerm: title, limit: 20 });
    return list.find((x) => x.title.toLowerCase() === title.toLowerCase() && x.artist.toLowerCase().startsWith(artistKey)) || null;
  }

  mediaUrl(kind, id, p = {}) {
    const headers = { authorization: authHeader(this.conn.id, this.conn.cred.token) };
    if (kind === 'cover') {
      const q = new URLSearchParams({ quality: '90' });
      if (p.size) q.set('maxWidth', p.size);
      return { url: `${this.url}/Items/${id}/Images/Primary?${q}`, headers };
    }
    if (kind === 'download') return { url: `${this.url}/Items/${id}/Download`, headers };
    // a fresh playSessionId per request, or Jellyfin reuses the last transcode and ignores the new start time
    const q = new URLSearchParams({ deviceId: `cortex-${this.conn.id}`, playSessionId: randomBytes(8).toString('hex') });
    if (p.maxBitRate) {
      // data saver: Opus in Ogg, like Navidrome's medium/low
      q.set('container', 'ogg'); q.set('audioCodec', 'opus'); q.set('audioBitRate', String(p.maxBitRate * 1000));
      if (p.offset) q.set('startTimeTicks', String(Math.floor(p.offset * 1e7)));
    } else q.set('static', 'true');
    return { url: `${this.url}/Audio/${id}/stream?${q}`, headers };
  }
}
