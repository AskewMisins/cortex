// The "brain": likes/dislikes, play history, radio and Your Mix. Per user.

const HOUR = 3600_000;

// Main artist, by name: "Karpe/Emilie Nicolas", "Karpe feat. X" and "Karpe" are all "karpe".
// (Navidrome gives multi-artist credits their own artist IDs, so IDs can't be used for caps and bans.)
export function artistKey(s) {
  const name = String(s.artist || '').toLowerCase();
  const main = name.split(/\s*(?:\/|;|,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\bwith\b)\s*/)[0].trim();
  return main || s.artistId || '';
}
// Genre families, so radio stays in one lane and Your Mix plays in blocks instead of jumping around.
// Title/artist keywords win over the tag ("Don't You Worry Child - Hardstyle" was tagged Rap).
const FAMILIES = [
  ['hardstyle', /hardstyle|hard style|gym phonk|phonk/],
  ['soundtrack', /film|score|soundtrack|game|musical|classical|opera|kids/],
  ['rnb', /r&b|rnb|soul|funk/],
  ['rap', /rap|hip ?hop|dirty south|trap|grime|drill/],
  ['electronic', /electro|dance|house|techno|trance|dubstep|edm|drum|bass|dancefloor/],
  ['rock', /rock|metal|punk|alternative|grunge|emo/],
  ['country', /country|folk|americana|bluegrass/],
  ['chill', /chill|lounge|trip-hop|jazz|ambient|lo-?fi/],
  ['pop', /pop|singer|songwriter|latin|asian|k-pop/],
];
const NEIGHBOURS = {
  rap: ['rnb'], rnb: ['rap', 'pop', 'chill'], pop: ['rnb', 'electronic', 'country'], electronic: ['pop', 'hardstyle'],
  hardstyle: ['electronic'], rock: [], country: ['pop'], chill: ['rnb'], soundtrack: [],
};
export function family(s) {
  const forced = `${s.title || ''} ${s.artist || ''}`.toLowerCase();
  if (/hardstyle|hard style/.test(forced)) return 'hardstyle';
  const g = String(s.genre || '').toLowerCase();
  if (!g) return null;
  return FAMILIES.find(([, re]) => re.test(g))?.[0] || null;
}
// Bonus/penalty for a candidate vs the radio seed: same lane up, neighbouring lane neutral, other lanes down.
// Era is a light nudge only (many people jump between styles and decades).
function fit(seed, s) {
  let v = 0;
  const a = family(seed), b = family(s);
  // same lane strongly preferred; neighbours only fill in; other lanes and untagged songs pushed down hard
  if (a && b) v += a === b ? 2 : NEIGHBOURS[a]?.includes(b) ? -0.5 : -4.5;
  else if (a && !b) v -= 1.5;
  if (seed.year && s.year) {
    const d = Math.abs(seed.year - s.year);
    v += d <= 5 ? 0.4 : d > 15 ? -0.4 : 0;
  }
  return v;
}

// Themed mixes: Gym, Chill, Driving, Party, Focus (and Christmas in season).
const NORDIC = /[æøåÆØÅ]/;
// Christmas songs only play when the user picks them (or in the Christmas mix in season), never in radio/mixes/suggested
const XMAS = /christmas|xmas|santa|sleigh|jingle bell|reindeer|navidad|\bjul\b|julenatt|snowman|rudolph|mistletoe|let it snow|silent night|o holy night|deck the halls|winter wonderland/i;
export const isXmas = (s) => XMAS.test(`${s?.title || ''} ${s?.album || ''}`) || (s?.genres || [s?.genre]).some((g) => /christmas|holiday/i.test(g || ''));
const inSeason = () => { const d = new Date(); return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6); };
export const THEMES = {
  // energy comes from measured loudness (LUFS), because tags can be wrong ("Backbone" by Chase & Status is tagged
  // "Pop, Singer & Songwriter" but is -4.5 LUFS). Chill: only quiet masters. Gym/Party: louder ones lifted.
  gym: { name: 'Gym', genre: /rock|metal|punk|grunge|hardstyle/i, not: /r&b|country|indie|folk/i, blocks: true, energy: 'high' },
  chill: { name: 'Chill', genre: /r&b|soul|singer|songwriter|chill|lounge|trip-hop|jazz|folk|country/i, not: /dirty south/i, perArtist: 3,
    energy: 'low', maxLufs: -9 },
  driving: { name: 'Driving', genre: /pop|rap|hip hop|r&b|rock|dance|electro/i, not: /k-pop|kids/i, years: [2000, 2014], favWeight: 1.5, sample: 300 },
  party: { name: 'Party', genre: /rap|hip hop|dance|house|edm|electro|techno|dancefloor|dubstep|hardstyle|latin|dirty south/i,
    favWeight: 2, boost: (s) => (NORDIC.test(`${s.title} ${s.artist}`) ? 1 : 0), blocks: true, energy: 'high' },
  // instrumental: game/film scores + classical; anything also tagged as a sung style is left out
  christmas: { name: 'Christmas', genre: /./, only: isXmas, season: inSeason, perArtist: 3 },
  // Tags can't tell (every soundtrack album is "Films; Games; Film Scores", Disney songs included), so Focus needs a
  // score-type title/album and a single credited artist. Hidden on Home until it finds enough (min).
  focus: { name: 'Focus', genre: /film|games|classical|score|soundtrack|instrumental|ambient|piano/i, not: /musical|rap|hip hop|r&b|dance|opera/i,
    need: /score|instrumental|orchestral|suite|\btheme\b|\bo\.?s\.?t\b|piano|violin|cello|interlude|prelude|main title/i,
    skip: /\(feat\.|ft\.|vocal|\bwith\b/i, soloArtist: true, perArtist: 8, sample: 300, min: 15 },
};

const BAN_MIN_DISLIKES = 3; // artist pushed out of radio after this many dislikes (and no likes)
const MIX_SIZE = 100;
const MIX_PER_ARTIST = 3;
const RADIO_PER_ARTIST = 2;

export class Brain {
  // libFor(session) -> Library (merged view over the user's servers, see library.js)
  constructor(db, libFor) {
    this.db = db;
    this.libFor = libFor;
    this.memo = new Map(); // key -> {at, p}: slow Navidrome agent lookups, shared by all users
    this.starredCache = new Map(); // username -> {at, songs}
  }

  // Remember slow, user-independent lookups (similar artists/songs) for 6 h.
  cached(key, fn, ttl = 6 * HOUR) {
    const c = this.memo.get(key);
    if (c && Date.now() - c.at < ttl) return c.p;
    const p = fn().catch((e) => { this.memo.delete(key); throw e; });
    this.memo.set(key, { at: Date.now(), p });
    if (this.memo.size > 3000) this.memo.delete(this.memo.keys().next().value);
    return p;
  }

  // Drop per-user caches (servers or playlists changed).
  forget(username) {
    this.starredCache.delete(username);
    this.plCache?.delete(username);
    this.suggestCache?.delete(username);
  }

  // ---------- feedback ----------
  setFeedback(username, s, value) {
    if (value === 0) {
      this.db.prepare('DELETE FROM feedback WHERE username=? AND song_id=?').run(username, s.id);
    } else {
      this.db.prepare(`INSERT INTO feedback (username, song_id, artist_id, artist, genre, album_id, value, ts)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(username, song_id) DO UPDATE SET
        value=excluded.value, ts=excluded.ts, artist_id=excluded.artist_id, artist=excluded.artist, genre=excluded.genre,
        album_id=excluded.album_id`)
        .run(username, s.id, s.artistId || '', s.artist || '', s.genre || '', s.albumId || '', value, Date.now());
    }
    this.starredCache.delete(username);
    if (value === -1) {
      const c = this.suggestCache?.get(username);
      if (c) c.songs = c.songs.filter((x) => x.id !== s.id);
    }
  }

  dislikedIds(username) {
    return new Set(this.db.prepare('SELECT song_id FROM feedback WHERE username=? AND value=-1').all(username).map((r) => r.song_id));
  }

  // Taste profile from likes (Navidrome stars) and dislikes, at three levels:
  //   artist, artist+genre ("Taylor Swift|country"), and album.
  // So disliking Taylor's pop and rap but liking her country pushes her pop/rap down, not her country.
  taste(username, starred) {
    const t = { artist: new Map(), artistGenre: new Map(), album: new Map() };
    const bump = (map, k, field) => {
      if (!k) return;
      const v = map.get(k) || { likes: 0, dislikes: 0 };
      v[field]++;
      map.set(k, v);
    };
    const add = (s, field) => {
      const a = artistKey(s);
      bump(t.artist, a, field);
      if (s.genre) bump(t.artistGenre, `${a}|${s.genre.toLowerCase()}`, field);
      if (s.albumId) bump(t.album, s.albumId, field);
    };
    for (const r of this.db.prepare('SELECT artist, artist_id, genre, album_id FROM feedback WHERE username=? AND value=-1').all(username)) {
      add({ artist: r.artist, artistId: r.artist_id, genre: r.genre, albumId: r.album_id }, 'dislikes');
    }
    for (const s of starred) add(s, 'likes');
    return t;
  }

  // Pushed out of radio/mix only if the user has disliked 3+ of the artist's songs and liked NONE.
  // Any like keeps the artist in play (scored per genre/album instead).
  isBanned(st) {
    return !!st && st.dislikes >= BAN_MIN_DISLIKES && st.likes === 0;
  }

  async starred(session) {
    const c = this.starredCache.get(session.username);
    if (c && Date.now() - c.at < 5 * 60_000) return c.songs;
    const songs = await this.libFor(session).starred();
    this.starredCache.set(session.username, { at: Date.now(), songs });
    return songs;
  }

  async like(session, s) {
    await this.libFor(session).star(s.id);
    this.setFeedback(session.username, s, 1);
  }

  async dislike(session, s) {
    if (s.starred) await this.libFor(session).unstar(s.id).catch(() => {});
    this.setFeedback(session.username, s, -1);
  }

  async neutral(session, s) {
    await this.libFor(session).unstar(s.id).catch(() => {});
    this.setFeedback(session.username, s, 0);
  }

  // ---------- plays ----------
  recordPlay(session, s, event, context) {
    this.db.prepare(`INSERT INTO plays (username, song_id, artist_id, artist, genre, context, event, ts)
      VALUES (?,?,?,?,?,?,?,?)`).run(session.username, s.id, s.artistId || '', s.artist || '', s.genre || '', context || '', event, Date.now());
  }

  recentlyPlayedIds(username, ms) {
    return new Set(this.db.prepare("SELECT DISTINCT song_id FROM plays WHERE username=? AND ts>? AND event='play'")
      .all(username, Date.now() - ms).map((r) => r.song_id));
  }

  recentSkips(username) {
    const m = new Map();
    for (const r of this.db.prepare("SELECT song_id, COUNT(*) n FROM plays WHERE username=? AND event='skip' AND ts>? GROUP BY song_id")
      .all(username, Date.now() - 30 * 24 * HOUR)) m.set(r.song_id, r.n);
    return m;
  }

  // Songs this user played through the app, newest first, de-duplicated.
  historySongIds(username, limit) {
    return this.db.prepare(`SELECT song_id, MAX(ts) t FROM plays WHERE username=? AND event='play'
      GROUP BY song_id ORDER BY t DESC LIMIT ?`).all(username, limit).map((r) => r.song_id);
  }

  playlistRank(username) {
    const m = new Map();
    for (const r of this.db.prepare(`SELECT context, COUNT(*) n FROM plays WHERE username=? AND context LIKE 'playlist:%'
      AND ts>? GROUP BY context`).all(username, Date.now() - 60 * 24 * HOUR)) m.set(r.context.slice(9), r.n);
    return m;
  }

  // ---------- shared filtering ----------
  async context(session) {
    const starred = await this.starred(session).catch(() => []);
    return {
      starred,
      likedIds: new Set(starred.map((s) => s.id)),
      disliked: this.dislikedIds(session.username),
      taste: this.taste(session.username, starred),
      skips: this.recentSkips(session.username),
    };
  }

  allowed(ctx, s) {
    if (!s || ctx.disliked.has(s.id)) return false;
    return !this.isBanned(ctx.taste.artist.get(artistKey(s)));
  }

  affinity(ctx, s) {
    let score = 0;
    if (ctx.likedIds.has(s.id)) score += 1.5;
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    const a = artistKey(s);
    const art = ctx.taste.artist.get(a);
    if (art) score += clamp(0.3 * art.likes - 0.4 * art.dislikes, 1.5);
    const ag = s.genre ? ctx.taste.artistGenre.get(`${a}|${s.genre.toLowerCase()}`) : null;
    if (ag) score += clamp(0.6 * ag.likes - 0.8 * ag.dislikes, 1.5);
    const al = s.albumId ? ctx.taste.album.get(s.albumId) : null;
    if (al) score += clamp(0.8 * al.likes - 1.0 * al.dislikes, 2);
    score -= 0.4 * (ctx.skips.get(s.id) || 0);
    return score;
  }

  // ---------- radio ----------
  // seed: a song object (at least id). exclude: ids already in the queue.
  async radio(session, seedId, exclude = [], n = 25) {
    const lib = this.libFor(session);
    const ctx = await this.context(session);
    const seed = await lib.getSong(seedId);
    const skip = new Set([...exclude, seed.id, ...this.recentlyPlayedIds(session.username, 3 * HOUR)]);

    const cands = new Map(); // id -> {s, w}
    const xmasSeed = isXmas(seed);
    const add = (list, w) => {
      for (const s of lib.dedupe(list || [])) {
        if (!s || skip.has(s.id) || !this.allowed(ctx, s)) continue;
        if (!xmasSeed && isXmas(s)) continue; // Christmas songs only when the radio started from one
        const prev = cands.get(s.id);
        cands.set(s.id, { s, w: (prev?.w || 0) + w });
      }
    };

    const key = artistKey(seed);
    if (xmasSeed) await this.themeMix(session, 'christmas', 60).then((r) => add(r.songs, 4)).catch(() => {});
    const jobs = [
      lib.similarSongs(seed.id, 60).then((l) => add(l, 3)).catch(() => {}),
      seed.genre ? lib.randomSongs({ genre: seed.genre, size: 120 }).then((l) => add(l, 2)).catch(() => {}) : Promise.resolve(),
      lib.artistRadio(seed, (k, fn) => this.cached(k, fn)).then((groups) => groups.forEach((g) => add(g.songs, g.w))).catch(() => {}),
      // the whole lane, not just the seed's exact tag (rock = Rock + Alternative + Metal + Punk...)
      family(seed) ? this.cached(`genres:${session.username}`, () => lib.genres(), 3600_000).then((all) => {
        const lane = all.filter((g) => g !== seed.genre && family({ genre: g }) === family(seed)).slice(0, 6);
        return Promise.all(lane.map((g) => lib.randomSongs({ genre: g, size: 60 }).then((l) => add(l, 2)).catch(() => {})));
      }).catch(() => {}) : Promise.resolve(),
      // signals from the user's own data: same main artist, playlists that contain the seed, what the user played after it before
      lib.songsByArtistName(key, 60).then((l) => add(l.filter((x) => artistKey(x) === key), 2)).catch(() => {}),
      this.playlistNeighbours(session, seed.id).then((list) => add(list, 2.5)).catch(() => {}),
    ];
    await Promise.all(jobs);
    const after = this.playedAfter(session.username, seed);
    if (after.length) {
      const got = await Promise.all(after.slice(0, 15).map((id) => lib.getSong(id).catch(() => null)));
      add(got.filter(Boolean), 1.5);
    }

    // liked songs in the same genre or by the seed artist
    add(ctx.starred.filter((s) => (seed.genre && s.genre === seed.genre) || artistKey(s) === key), 2.5);

    // not enough different artists? random fill (otherwise the per-artist cap leaves the queue short)
    const artistsFound = new Set([...cands.values()].map((c) => artistKey(c.s))).size;
    if (cands.size < n * 2 || artistsFound < Math.ceil(n / RADIO_PER_ARTIST) + 4) {
      add(await lib.randomSongs({ size: 150 }).catch(() => []), 0.5);
    }

    // the seed artist themselves: allowed, but lightly
    for (const c of cands.values()) if (artistKey(c.s) === key) c.w -= 0.8;

    const scored = [...cands.values()].map((c) => ({ s: c.s, score: c.w + this.affinity(ctx, c.s) + fit(seed, c.s) + Math.random() * 1.5 }));
    scored.sort((a, b) => b.score - a.score);
    // small genres (hardstyle: 5 artists) would run dry at 2 songs per artist: allow more from the seed's own lane
    const fam = family(seed);
    const famArtists = new Set([...cands.values()].filter((c) => fam && family(c.s) === fam).map((c) => artistKey(c.s))).size;
    const laneCap = fam && famArtists < 8 ? 4 : RADIO_PER_ARTIST;
    return pickVaried(scored.map((x) => x.s), n, (s) => (fam && family(s) === fam ? laneCap : RADIO_PER_ARTIST), key);
  }

  // Songs that share a playlist with `songId` (the user's playlists, cached 10 min).
  async playlistNeighbours(session, songId) {
    this.plCache ||= new Map();
    let c = this.plCache.get(session.username);
    if (!c || Date.now() - c.at > 10 * 60_000) {
      const lib = this.libFor(session);
      const pls = (await lib.playlists()).slice(0, 40);
      const lists = await Promise.all(pls.map((p) => lib.playlist(p.id).then((x) => x.songs).catch(() => [])));
      c = { at: Date.now(), lists };
      this.plCache.set(session.username, c);
    }
    return c.lists.filter((l) => l.some((x) => x.id === songId)).flat();
  }

  // Song ids the user listened to within 30 min after playing this song or artist (from the brain's history).
  playedAfter(username, seed) {
    const key = artistKey(seed);
    const rows = this.db.prepare("SELECT song_id, artist, ts FROM plays WHERE username=? AND event='play' ORDER BY ts DESC LIMIT 3000").all(username);
    const out = new Map();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (r.song_id !== seed.id && artistKey({ artist: r.artist }) !== key) continue;
      for (let j = i - 1; j >= 0 && rows[j].ts - r.ts < 30 * 60_000; j--) out.set(rows[j].song_id, (out.get(rows[j].song_id) || 0) + 1);
    }
    return [...out.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  }

  // ---------- Suggested (home) ----------
  // Songs like what you've played/liked lately, that you haven't played in 2 weeks. One per artist. Cached 20 min.
  // fresh: "new suggestions" button: skip the cache and avoid the songs shown in the last few lists.
  async suggest(session, n = 6, fresh = false) {
    this.suggestCache ||= new Map();
    const c = this.suggestCache.get(session.username);
    if (!fresh && c && Date.now() - c.at < 20 * 60_000) return c.songs;
    const shown = fresh && c ? c.shown || new Set() : new Set();

    const ctx = await this.context(session);
    const recentIds = this.historySongIds(session.username, 30);
    const pool = [...new Set([...recentIds.slice(0, 15), ...shuffle(ctx.starred.map((s) => s.id)).slice(0, 10)])];
    const seeds = shuffle(pool).slice(0, 3);
    const skip = this.recentlyPlayedIds(session.username, 14 * 24 * HOUR);

    const cands = new Map();
    const add = (list, w) => {
      for (const s of list || []) {
        if (!s || skip.has(s.id) || shown.has(s.id) || !this.allowed(ctx, s) || isXmas(s)) continue;
        const prev = cands.get(s.id);
        cands.set(s.id, { s, w: (prev?.w || 0) + w });
      }
    };
    const lib = this.libFor(session);
    await Promise.all(seeds.map(async (id) => {
      const seedSong = await lib.getSong(id).catch(() => null);
      if (!seedSong) return;
      const groups = await lib.artistRadio(seedSong, (k, fn) => this.cached(k, fn)).catch(() => []);
      groups.forEach((g) => add(g.songs, g.w));
    }));
    const genres = shuffle([...new Set(ctx.starred.map((s) => s.genre).filter(Boolean))]).slice(0, 2);
    await Promise.all(genres.map((g) => lib.randomSongs({ genre: g, size: 40 }).then((l) => add(l, 1.5)).catch(() => {})));
    if (cands.size < n * 4) add(await lib.randomSongs({ size: 80 }).catch(() => []), 0.3);
    const scored = [...cands.values()].map((x) => ({ s: x.s, score: x.w + this.affinity(ctx, x.s) + Math.random() * 2 }));
    scored.sort((a, b) => b.score - a.score);
    const songs = pickVaried(scored.map((x) => x.s), n, 1, null);
    for (const x of songs) shown.add(x.id);
    if (shown.size > 60) { const keep = [...shown].slice(-60); shown.clear(); keep.forEach((id) => shown.add(id)); }
    this.suggestCache.set(session.username, { at: Date.now(), songs, shown });
    return songs;
  }

  // ---------- themed mixes (Home): built from genre tags, years and the user's taste; never random genre buckets ----------
  async themeMix(session, themeId, n = 60) {
    const theme = THEMES[themeId];
    if (!theme) throw new Error('Unknown mix');
    const lib = this.libFor(session);
    const ctx = await this.context(session);
    const genres = (await this.cached(`genres:${session.username}`, () => lib.genres(), 3600_000)).filter((g) => theme.genre.test(g) || (themeId === 'focus' && /films/i.test(g)));
    const per = Math.max(theme.sample || 30, Math.ceil(400 / Math.max(1, genres.length)));
    const lists = await Promise.all(genres.map((g) => lib.randomSongs({ genre: g, size: per }).catch(() => [])));
    // how often the user played each artist (lifts the user's favourites)
    const playsByArtist = new Map(this.db.prepare(`SELECT artist, COUNT(*) n FROM plays WHERE username=? AND event='play' GROUP BY artist`)
      .all(session.username).map((r) => [artistKey({ artist: r.artist }), r.n]));
    // what the user did with this mix before: artists skipped here are pushed down IN THIS MIX ONLY, played-through lifted
    const mixMood = new Map();
    for (const r of this.db.prepare(`SELECT artist, event, COUNT(*) n FROM plays WHERE username=? AND context=? AND ts>? GROUP BY artist, event`)
      .all(session.username, `mix:${themeId}`, Date.now() - 120 * 24 * HOUR)) {
      const k = artistKey({ artist: r.artist });
      mixMood.set(k, (mixMood.get(k) || 0) + (r.event === 'skip' ? -0.8 : 0.4) * r.n);
    }
    // right after a restart the loudness list isn't loaded yet: then don't demand a measurement (Chill would be empty)
    const haveGains = lists.flat().some((x) => Number.isFinite(x?.gain));
    const seen = new Set();
    const scored = [];
    for (const s of lists.flat()) {
      if (!s || seen.has(s.id) || !this.allowed(ctx, s)) continue;
      seen.add(s.id);
      // all of the song's genre tags count ("Films; Games" is a game score; "Films; Pop" is a sung song)
      const tags = s.genres?.length ? s.genres : [s.genre || ''];
      if (!tags.some((g) => theme.genre.test(g)) || tags.some((g) => theme.not?.test(g))) continue;
      if (theme.only ? !theme.only(s) : isXmas(s)) continue;
      if (theme.years && !(s.year >= theme.years[0] && s.year <= theme.years[1])) continue;
      if (theme.skip?.test(`${s.title} ${s.artist}`)) continue;
      if (theme.need && !theme.need.test(`${s.title} ${s.album}`)) continue;
      if (theme.soloArtist && /[,&/]| and /i.test(s.artist)) continue;
      const lufs = Number.isFinite(s.gain) ? -14 - s.gain : null;
      if (theme.maxLufs != null && (lufs == null ? haveGains : lufs > theme.maxLufs)) continue; // too loud for Chill, or not measured yet
      if (theme.energy === 'high' && lufs != null && lufs < -13) continue; // too quiet for Gym/Party
      const energy = lufs == null ? (theme.energy ? -0.5 : 0)
        : theme.energy === 'low' ? Math.max(-1.5, Math.min(1.5, (-lufs - 10) * 0.35))
          : theme.energy === 'high' ? Math.max(-1.5, Math.min(1.5, (lufs + 9) * 0.35)) : 0;
      const mood = Math.max(-3, Math.min(1.5, mixMood.get(artistKey(s)) || 0));
      const fav = Math.min(2, Math.log2(1 + (playsByArtist.get(artistKey(s)) || 0)) * 0.5);
      scored.push({ s, score: this.affinity(ctx, s) + fav * (theme.favWeight ?? 1) + (theme.boost?.(s) || 0) + energy + mood + Math.random() * 2.5 });
    }
    scored.sort((a, b) => b.score - a.score);
    const out = pickVaried(scored.map((x) => x.s), n, theme.perArtist || 3, null);
    return { name: theme.name, songs: theme.blocks ? spreadArtists(inBlocks(out)) : spreadArtists(shuffle(out)) };
  }

  // Which mixes have enough music to show on Home (cached 6 h).
  async availableMixes(session) {
    return this.cached(`mixes:${session.username}`, async () => {
      const out = [];
      for (const id of Object.keys(THEMES)) {
        const r = await this.themeMix(session, id, 60).catch(() => ({ songs: [] }));
        if (THEMES[id].season && !THEMES[id].season()) continue;
        if (r.songs.length >= (THEMES[id].min || 10)) out.push({ id, name: THEMES[id].name });
      }
      return out;
    }, 30 * 60_000);
  }

  // ---------- Your Mix ----------
  async mix(session) {
    const ctx = await this.context(session);
    const list = (await this.libFor(session).randomSongs({ size: 500 })).filter((s) => this.allowed(ctx, s) && !isXmas(s));
    const scored = list.map((s) => ({ s, score: this.affinity(ctx, s) + Math.random() * 3 }));
    scored.sort((a, b) => b.score - a.score);
    const out = pickVaried(scored.map((x) => x.s), MIX_SIZE, MIX_PER_ARTIST, null);
    return spreadArtists(inBlocks(out));
  }
}

// Take songs in order, max `cap` per artist, never the same artist twice in a row.
function pickVaried(list, n, capArg, avoidFirstArtist) {
  const capOf = typeof capArg === 'function' ? capArg : () => capArg;
  const per = new Map();
  const out = [];
  const pending = [];
  let last = avoidFirstArtist;
  for (const s of list) {
    const a = artistKey(s);
    if ((per.get(a) || 0) >= capOf(s)) continue;
    if (a === last) { pending.push(s); continue; }
    out.push(s); per.set(a, (per.get(a) || 0) + 1); last = a;
    // try to place a held-back song now that the artist changed
    const i = pending.findIndex((p) => artistKey(p) !== last && (per.get(artistKey(p)) || 0) < capOf(p));
    if (i >= 0) { const p = pending.splice(i, 1)[0]; out.push(p); const pa = artistKey(p); per.set(pa, (per.get(pa) || 0) + 1); last = pa; }
    if (out.length >= n) break;
  }
  // last resort: held-back songs (same artist back to back) rather than a short list
  for (const p of pending) {
    if (out.length >= n) break;
    const pa = artistKey(p);
    if ((per.get(pa) || 0) >= capOf(p)) continue;
    out.push(p); per.set(pa, (per.get(pa) || 0) + 1);
  }
  return out.slice(0, n);
}

// Your Mix order: runs of 4-8 songs from one genre family, each run followed by a neighbouring family where
// possible, so it flows (rap -> r&b -> pop -> electronic -> hardstyle) instead of hardstyle -> Kamelen -> Pitbull.
function inBlocks(list) {
  const byFam = new Map();
  for (const s of shuffle(list)) { const f = family(s) || 'other'; if (!byFam.has(f)) byFam.set(f, []); byFam.get(f).push(s); }
  const runs = [];
  for (const [f, songs] of byFam) {
    const spread = spreadArtists(songs);
    for (let i = 0; i < spread.length;) { const len = 4 + Math.floor(Math.random() * 5); runs.push({ f, songs: spread.slice(i, i + len) }); i += len; }
  }
  const ordered = [];
  let pool = shuffle(runs);
  let cur = null;
  while (pool.length) {
    let i = -1;
    if (cur) {
      i = pool.findIndex((r) => NEIGHBOURS[cur]?.includes(r.f));
      if (i < 0) i = pool.findIndex((r) => r.f !== cur);
    }
    if (i < 0) i = 0;
    const r = pool.splice(i, 1)[0];
    ordered.push(...r.songs);
    cur = r.f;
  }
  return ordered;
}

// Re-order so the same artist doesn't play back to back where avoidable.
function spreadArtists(list) {
  const out = [];
  const rest = [...list];
  while (rest.length) {
    const last = out.length ? artistKey(out[out.length - 1]) : null;
    let i = rest.findIndex((s) => artistKey(s) !== last);
    if (i < 0) i = 0;
    out.push(rest.splice(i, 1)[0]);
  }
  return out;
}

function shuffle(a) {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; }
  return x;
}
