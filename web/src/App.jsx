import { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { api, AuthError, cover, fmtTime, IS_APP, setAuthListener, serverBase, setServerBase } from './api.js';
import * as DL from './downloads.js';
import { CHANGELOG, APP_VERSIONS } from './changelog.js';
import { THEMES, currentTheme, applyTheme } from './themes.js';
import * as P from './player.js';
import * as R from './report.js';
R.startReporting();
import * as Ic from './icons.jsx';
import { SwipeRow, ReorderList, ArtSwipe } from './gestures.jsx';
import { QUALITIES } from './api.js';

// ---------- tiny hash router: #/  #/search?q=  #/playlist/ID  #/liked  #/artist/ID  #/album/ID  #/podcasts  #/player
function useRoute() {
  const read = () => {
    const h = location.hash.replace(/^#/, '') || '/';
    const [path, qs] = h.split('?');
    return { parts: path.split('/').filter(Boolean), query: new URLSearchParams(qs || '') };
  };
  const [r, setR] = useState(read);
  useEffect(() => {
    const f = () => setR(read());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return r;
}
export const go = (h) => { location.hash = h; };
const back = () => (history.length > 1 ? history.back() : go('/'));

// ---------- app ----------
export default function App() {
  // Already logged in (app token, or a page we showed before): open straight away and check in the background,
  // so no connection never means a grey screen.
  const knownLogin = IS_APP ? !!localStorage.getItem('appToken') : !!localStorage.getItem('c:home');
  const [auth, setAuth] = useState(knownLogin ? 'in' : 'checking'); // checking | in | out
  const route = useRoute();
  useEffect(() => { R.pageOpened(route.parts[0]); }, [route.parts[0]]);
  // after a crash: one small question at the next start, once per crash
  useEffect(() => {
    if (auth !== 'in') return;
    const t = setTimeout(async () => {
      if (await R.stoppedLastTime() && await P.ask({ title: 'Cortex stopped last time. See the report?', confirm: 'See the report', cancel: 'Not now' })) go('/report');
    }, 2500);
    return () => clearTimeout(t);
  }, [auth]);

  useEffect(() => {
    // offline is fine for someone who logged in before; a fresh install with no login always gets the login screen
    P.loadMe().then(() => setAuth('in')).catch((e) => setAuth(e instanceof AuthError || !knownLogin ? 'out' : 'in'));
    setAuthListener(() => setAuth('out'));
  }, []);
  // Patch notes: once per new version. The very first start just records the current one (nothing is "new" yet).
  useEffect(() => {
    if (auth !== 'in' || !CHANGELOG.length) return;
    const latest = CHANGELOG[0];
    const seen = Number(localStorage.getItem('notesSeen') || 0);
    localStorage.setItem('notesSeen', String(latest.id));
    if (!localStorage.getItem('notesInit')) { localStorage.setItem('notesInit', '1'); if (!seen && latest.id > 3) return; }
    if (seen >= latest.id) return;
    setTimeout(() => P.ask({ title: latest.title, items: latest.items, confirm: 'Got it', noCancel: true }), 600);
  }, [auth]);

  if (auth === 'checking') return <div className="app" />;
  if (auth === 'out') return <Login onDone={() => P.loadMe().then(() => setAuth('in'))} />;

  const [view, id] = route.parts;
  let page;
  if (view === 'search') page = <SearchPage initial={route.query.get('q') || ''} />;
  else if (['playlist', 'artist', 'album', 'liked'].includes(view)) page = <ListPage kind={view} id={id} />;
  else if (view === 'podcasts') page = <Podcasts />;
  else if (view === 'podcast') page = <PodcastShow id={id} />;
  else if (view === 'playlists') page = <PlaylistsPage />;
  else if (view === 'downloads') page = <DownloadsPage />;
  else if (view === 'themes') page = <ThemesPage />;
  else if (view === 'settings-playback') page = <PlaybackSettingsPage />;
  else if (view === 'patch-notes') page = <PatchNotesPage />;
  else if (view === 'report') page = <ReportPage />;
  else if (view === 'settings-downloads') page = <DownloadSettingsPage />;
  else if (view === 'history') page = <HistoryPage />;
  else if (view === 'wrapped') page = <WrappedPage />;
  else if (view === 'settings') page = <Settings onLogout={() => setAuth('out')} />;
  else page = <Home onLogout={() => setAuth('out')} />;

  return (
    <div className="app">
      <OfflineBanner />
      <div className="page">{page}</div>
      <MiniPlayer />
      <Nav active={view === 'podcasts' || view === 'podcast' ? 'podcasts' : view === 'search' ? 'search' : 'music'} />
      {view === 'player' && <FullPlayer />}
      <AddToPlaylist />
      <DownloadSheet />
      <SleepSheet />
      <SpeedSheet />
      <Dialog />
      <Toast />
    </div>
  );
}

// ---------- login ----------
// First screen. In the app: your Cortex server's address (where you run the Cortex server), then your music server
// account. The music server's address is only asked when the Cortex server doesn't have one set (MUSIC_SERVER_URL).
function Login({ onDone }) {
  const [cortex, setCortex] = useState(IS_APP ? serverBase() : '');
  const [u, setU] = useState('');
  const [p, setPw] = useState('');
  const [srv, setSrv] = useState('');
  const [other, setOther] = useState(false);
  const [needsServer, setNeedsServer] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (IS_APP && !serverBase()) return;
    api.loginInfo().then((r) => setNeedsServer(!!r.needsServer)).catch(() => {});
  }, []);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      if (IS_APP) {
        const c = cortex.trim().replace(/\/+$/, '');
        if (!/^https?:\/\/[^\s/]+/i.test(c)) throw new Error('Cortex server address must start with http:// or https://');
        setServerBase(c);
        const info = await api.loginInfo().catch(() => { throw new Error('No Cortex server answered at that address'); });
        if (info.needsServer && !srv.trim()) { setNeedsServer(true); throw new Error('Enter your music server’s address too'); }
      }
      await api.login(u.trim(), p, needsServer || other ? srv.trim() : '');
      setPw(''); onDone();
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const askServer = needsServer || other;
  return (
    <div className="app login">
      <form onSubmit={submit} className="login-form">
        <h1>Cortex</h1>
        <p className="muted">Log in with your music server account (Navidrome or Jellyfin).</p>
        {IS_APP && <label>Cortex server<input value={cortex} onChange={(e) => setCortex(e.target.value)} placeholder="http://192.168.1.20:4570" inputMode="url" autoCapitalize="none" required /></label>}
        {askServer
          ? <label>Music server address<input value={srv} onChange={(e) => setSrv(e.target.value)} placeholder="http://192.168.1.20:4533" inputMode="url" autoCapitalize="none" required={needsServer} /></label>
          : <button type="button" className="link-btn" onClick={() => setOther(true)}>Use another music server</button>}
        <label>Username<input value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" required /></label>
        <label>Password<input type="password" value={p} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required /></label>
        {err && <p className="error" role="alert">{err}</p>}
        <button className="btn primary" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
      </form>
    </div>
  );
}

// ---------- shared bits ----------
// Fades in when loaded; a grey box until then. `under`: a smaller size already in the browser cache,
// shown underneath while the big one loads (full player).
function Art({ id, size = 150, className = 'art', under }) {
  // remembered per picture address, so a cached cover that loads before React looks can't stay invisible
  const [okSrc, setOkSrc] = useState('');
  const [badSrc, setBadSrc] = useState('');
  const src = id ? DL.localCover(id) || cover(id, size) : ''; // downloaded songs: cover from the phone
  if (!id || badSrc === src) return <span className={className + ' art-empty'}><Ic.Music size={20} /></span>;
  const img = <img className={className + ' fade' + (okSrc === src ? ' in' : '')} src={src} alt="" loading={under ? 'eager' : 'lazy'}
    ref={(el) => { if (el && el.complete && el.naturalWidth && okSrc !== src) setOkSrc(src); }}
    onLoad={() => setOkSrc(src)} onError={() => setBadSrc(src)} />;
  if (!under) return img;
  return (
    <span className="art-stack">
      <img className={className + ' under'} src={DL.localCover(id) || cover(id, under)} alt="" />
      {img}
    </span>
  );
}

// Grey placeholder rows while a list loads, so the page has its shape straight away.
function Skeleton({ rows = 6 }) {
  return (
    <div aria-label="Loading" role="status">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row skel-row">
          <span className="art skel" />
          <span className="row-text"><span className="skel skel-line" /><span className="skel skel-line short" /></span>
        </div>
      ))}
    </div>
  );
}
function SkeletonCards() {
  return (
    <div className="pl-scroll" aria-label="Loading" role="status">
      {[0, 1, 2].map((i) => <span key={i} className="pl"><span className="pl-art skel" /><span className="skel skel-line" /></span>)}
    </div>
  );
}

function SongRow({ song, onPlay, meta, extra }) {
  return (
    <SwipeRow onSwipe={() => P.addToQueue(song)} label="Add to queue" icon={<Ic.Queue size={20} />}>
      <SongRowInner song={song} onPlay={onPlay} meta={meta} extra={extra} />
    </SwipeRow>
  );
}

function SongRowInner({ song, onPlay, meta, extra }) {
  const { index, queue, disliked, offline } = P.usePlayer();
  DL.useDownloads();
  const onPhone = IS_APP && DL.isDownloaded(song.id);
  // offline (yellow bar): songs that aren't on the phone are greyed out and say so instead of playing something else
  const unavailable = IS_APP && !!offline && !onPhone && !song.local;
  if (unavailable) onPlay = () => P.toast('Not downloaded – you’re offline');
  const isCur = queue[index]?.id === song.id;
  const [menu, setMenu] = useState(false);
  return (
    <div className={'row' + (disliked.has(song.id) || unavailable ? ' dim' : '')}>
      <button className="row-main" onClick={onPlay}>
        <Art id={song.cover} />
        <span className="row-text">
          <span className={'row-title' + (isCur ? ' current' : '')}>{song.title}</span>
          <span className="row-sub">{onPhone && <Ic.Download size={13} className="dl-mark" aria-label="Downloaded" />}{meta ?? `${song.artist} · ${fmtTime(song.duration)}`}</span>
        </span>
      </button>
      <button className="icon-btn muted" aria-label={`More options for ${song.title}`} onClick={() => setMenu(true)}><Ic.More size={20} /></button>
      {menu && <SongMenu song={song} extra={extra} onClose={() => setMenu(false)} />}
    </div>
  );
}

function SongMenu({ song, onClose, extra = [] }) {
  const { liked, disliked } = P.usePlayer();
  const act = (f) => () => { f(); onClose(); };
  // drawn on top of the whole page: inside a song card (which slides for the swipe gestures) it got trapped and clipped
  return createPortal(
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={song.title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <Art id={song.cover} />
          <span className="row-text"><span className="row-title">{song.title}</span><span className="row-sub">{song.artist}</span></span>
        </div>
        <button className="sheet-item" onClick={act(() => P.playNext(song))}><Ic.Queue />Play next</button>
        <button className="sheet-item" onClick={act(() => P.addToQueue(song))}><Ic.Queue />Add to queue</button>
        <button className="sheet-item" onClick={act(() => P.pickPlaylist(song))}><Ic.PlusQ />Add to playlist</button>
        {IS_APP && !song.local && (DL.isDownloaded(song.id)
          ? <button className="sheet-item" onClick={act(() => { DL.removeDownload(song.id); P.toast('Removed from this phone'); })}><Ic.Close />Remove download</button>
          : <button className="sheet-item" onClick={act(() => P.pickDownload([song], song.title))}><Ic.Download />Download</button>)}
        {extra.map((x) => <button key={x.label} className="sheet-item" onClick={act(x.run)}>{x.icon}{x.label}</button>)}
        <button className="sheet-item" onClick={act(() => P.like(song))}><Ic.Like on={liked.has(song.id)} />{liked.has(song.id) ? 'Remove like' : 'Like'}</button>
        <button className="sheet-item" onClick={act(() => P.dislike(song))}><Ic.Dislike on={disliked.has(song.id)} />{disliked.has(song.id) ? 'Remove dislike' : 'Dislike'}</button>
        <button className="sheet-item" onClick={act(() => P.openSpeed())}><Ic.Clock />Speed{P.getState().musicRate !== 1 ? ` (${P.getState().musicRate}×)` : ''}</button>
        <button className="sheet-item" onClick={act(() => P.openSleep())}><Ic.Moon />Sleep timer</button>
        {song.artistId && <button className="sheet-item" onClick={act(() => go(`/artist/${song.artistId}`))}><Ic.User />Go to artist</button>}
      </div>
    </div>,
    document.body,
  );
}

function Toast() {
  const { toast } = P.usePlayer();
  return toast ? <div className="toast" role="status">{toast}</div> : null;
}

function Nav({ active }) {
  return (
    <nav className="nav" aria-label="Main">
      <a href="#/" className={active === 'music' ? 'on' : ''}><Ic.Music />Music</a>
      <a href="#/search" className={active === 'search' ? 'on' : ''}
        onClick={() => { if (active === 'search') window.dispatchEvent(new Event('focus-search')); }}><Ic.Search />Search</a>
      <a href="#/podcasts" className={active === 'podcasts' ? 'on' : ''}><Ic.Mic />Podcasts</a>
    </nav>
  );
}

function Failed({ error }) { return <p className="error pad">{error}</p>; }

// Load data; with a `key`, show the last copy instantly (kept in memory and on the phone) and refresh it underneath.
const loadCache = new Map();
const readKept = (key) => {
  if (!key) return null;
  if (loadCache.has(key)) return loadCache.get(key);
  try { const v = JSON.parse(localStorage.getItem('c:' + key)); if (v) loadCache.set(key, v); return v; } catch { return null; }
};
function useLoad(fn, deps, key) {
  const [st, setSt] = useState(() => ({ data: readKept(key), error: '' }));
  const [reloading, setReloading] = useState(false);
  const save = (data) => {
    if (key) { loadCache.set(key, data); try { localStorage.setItem('c:' + key, JSON.stringify(data)); } catch { /* full */ } }
    setSt({ data, error: '' });
  };
  useEffect(() => {
    let live = true;
    setSt({ data: readKept(key), error: '' });
    fn(false).then((data) => live && save(data))
      .catch((e) => live && setSt((o) => (o.data ? o : { data: null, error: e.message })));
    return () => { live = false; };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  // fetch a fresh copy on demand (e.g. "new suggestions"); keeps the old list on screen until it arrives
  const reload = async () => {
    setReloading(true);
    try { save(await fn(true)); } catch (e) { P.toast(e.message); } finally { setReloading(false); }
  };
  return { ...st, reload, reloading };
}

// ---------- home ----------
function Home({ onLogout }) {
  const { data, error } = useLoad(() => api.home(), [], 'home');
  const sug = useLoad((fresh) => api.suggested(fresh), [], 'suggested');
  const [busy, setBusy] = useState(false);
  const startMix = async () => {
    setBusy(true);
    try { const { songs } = await api.mix(); P.playList(songs, 0, 'mix'); go('/player'); } catch (e) { P.toast(e.message); }
    setBusy(false);
  };

  return (
    <>
      <header className="top">
        <h1>Cortex</h1>
        <ActivityPill />
        <div className="top-actions">
          <SleepButton />
          <button className="icon-btn" aria-label="Settings" onClick={() => go('/settings')}><Ic.Gear /></button>
        </div>
      </header>
      <main className="home">
        <section className="tiles">
          <button className="tile mix" onClick={startMix} disabled={busy}>
            <span className="tile-logo" aria-hidden="true">100</span>
            <span className="tile-title">{busy ? 'Mixing…' : 'Your Mix'}</span>
          </button>
          <button className="tile liked" onClick={() => go('/liked')}>
            <span className="tile-logo" aria-hidden="true"><Ic.Like size={22} on /></span>
            <span className="tile-title">Liked Songs</span>
          </button>
          {IS_APP && <DownloadsTile />}
          {wrappedSeason() && (
            <button className="tile wrapped" onClick={() => go('/wrapped')}>
              <span className="tile-logo" aria-hidden="true"><Ic.Spark size={22} /></span>
              <span className="tile-title">Your {wrappedYear()} in Cortex</span>
              <span className="tile-sub">Top songs, artists and your listening gen</span>
            </button>
          )}
        </section>

        <ThemeMixes />
        {error && <Failed error={error} />}
        {!data && !error && <section><h2>Your playlists</h2><SkeletonCards /></section>}
        {data && (
          <section>
            <a className="h2-link" href="#/playlists"><h2>Your playlists</h2><Ic.Right size={18} /></a>
            {data.playlists.length === 0
              ? <div><button className="btn outline" onClick={() => go('/playlists')}><Ic.PlusQ size={18} />Create a playlist</button></div>
              : (
                <div className="pl-scroll">
                  {data.playlists.map((p) => (
                    <button key={p.id} className="pl" onClick={() => go(`/playlist/${p.id}`)}>
                      <Art id={p.cover} size={300} className="pl-art" />
                      <span className="pl-name">{p.name}</span>
                      <span className="row-sub">{p.count} songs</span>
                    </button>
                  ))}
                </div>
              )}
          </section>
        )}

        <section>
          <div className="h2-row"><h2>Suggested</h2>
            <button className="icon-btn muted" aria-label="New suggestions" onClick={sug.reload} disabled={sug.reloading}><Ic.Refresh size={20} className={sug.reloading ? 'spin' : ''} /></button>
          </div>
          {sug.error && <Failed error={sug.error} />}
          {!sug.data && !sug.error && <Skeleton rows={6} />}
          {sug.data?.songs.length === 0 && <p className="muted">Play and like a few songs first.</p>}
          {sug.data?.songs.map((s) => <SongRow key={s.id} song={s} onPlay={() => P.playSong(s)} meta={s.artist} />)}
        </section>

        {!data && !error && <section><h2>Recently played</h2><Skeleton rows={6} /></section>}
        {data && (
          <section>
            <a className="h2-link" href="#/history"><h2>Recently played</h2><Ic.Right size={18} /></a>
            {data.recent.length === 0 && <p className="muted">Nothing yet. Play something.</p>}
            {data.recent.map((s) => <SongRow key={s.id} song={s} onPlay={() => P.playSong(s)} meta={s.artist} />)}
          </section>
        )}
      </main>
    </>
  );
}

// ---------- search ----------
function SearchPage({ initial }) {
  const [q, setQ] = useState(initial);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState({ artists: false, albums: false });
  const [more, setMore] = useState(false);
  const inputRef = useRef(null);
  const seq = useRef(0);
  const [recent, setRecent] = useState(() => { try { return JSON.parse(localStorage.getItem('recentSearches') || '[]'); } catch { return []; } });
  // remember a search once the user plays something from it or presses Enter (last 6, newest first)
  const remember = (term = q) => {
    const t = term.trim();
    if (!t) return;
    const list = [t, ...recent.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, 6);
    setRecent(list);
    localStorage.setItem('recentSearches', JSON.stringify(list));
  };
  const forget = (t) => { const list = recent.filter((x) => x !== t); setRecent(list); localStorage.setItem('recentSearches', JSON.stringify(list)); };

  useEffect(() => { if (!initial) inputRef.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // tapping Search in the bottom bar again: back to typing
    const f = () => { inputRef.current?.focus(); inputRef.current?.select(); };
    window.addEventListener('focus-search', f);
    return () => window.removeEventListener('focus-search', f);
  }, []);

  useEffect(() => {
    const term = q.trim();
    history.replaceState(null, '', `#/search${term ? `?q=${encodeURIComponent(term)}` : ''}`);
    if (!term) { setRes(null); return; }
    const n = ++seq.current;
    const t = setTimeout(() => {
      api.search(term).then((r) => { if (n === seq.current) { setRes(r); setErr(''); } })
        .catch((e) => n === seq.current && setErr(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const showMore = async () => {
    setMore(true);
    try {
      const r = await api.search(q.trim(), res.songs.length, 50);
      setRes((old) => ({ ...old, songs: [...old.songs, ...r.songs], more: r.more }));
    } catch (e) { P.toast(e.message); }
    setMore(false);
  };

  return (
    <>
      <header className="top search-top">
        <button className="icon-btn" aria-label="Back" onClick={() => go('/')}><Ic.Back /></button>
        <label className="sr" htmlFor="q">Search songs</label>
        <input id="q" ref={inputRef} type="search" className="search-input" placeholder="Songs, artists, albums"
          value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" enterKeyHint="search"
          onKeyDown={(e) => { if (e.key === 'Enter') { remember(); e.currentTarget.blur(); } }} />
      </header>
      <main className="pad-x">
        <h1 className="sr">Search</h1>
        {err && <Failed error={err} />}
        {!q.trim() && recent.length > 0 && (
          <section>
            <h2>Recent searches</h2>
            {recent.map((t) => (
              <div key={t} className="row recent-row">
                <button className="row-main" onClick={() => { setQ(t); remember(t); }}><Ic.Clock size={20} className="muted" /><span className="row-title">{t}</span></button>
                <button className="icon-btn muted" aria-label={`Remove ${t}`} onClick={() => forget(t)}><Ic.Close size={18} /></button>
              </div>
            ))}
          </section>
        )}
        {res && (
          <>
            <h2>Songs</h2>
            {res.songs.length === 0 && <p className="muted">No songs found.</p>}
            {res.songs.map((s) => <SongRow key={s.id} song={s} onPlay={() => { remember(); P.playSong(s); }} />)}
            {res.more && <button className="btn outline" onClick={showMore} disabled={more}>{more ? 'Loading…' : 'Show more songs'}</button>}
            {res.lyrics?.length > 0 && (
              <>
                <h2>From the lyrics</h2>
                {res.lyrics.map((s) => (
                  <SongRow key={'ly' + s.id} song={s} onPlay={() => { remember(); P.playSong(s); }} meta={`${s.artist} · “${s.lyricLine}”`} />
                ))}
              </>
            )}

            <div className="folds">
              {res.artists.length > 0 && (
                <Fold label={`Artists (${res.artists.length})`} open={open.artists} onToggle={() => setOpen((o) => ({ ...o, artists: !o.artists }))}>
                  {res.artists.map((a) => (
                    <button key={a.id} className="row-main fold-row" onClick={() => go(`/artist/${a.id}`)}>
                      <Art id={a.cover} className="art round" /><span className="row-title">{a.name}</span>
                    </button>
                  ))}
                </Fold>
              )}
              {res.albums.length > 0 && (
                <Fold label={`Albums (${res.albums.length})`} open={open.albums} onToggle={() => setOpen((o) => ({ ...o, albums: !o.albums }))}>
                  {res.albums.map((a) => (
                    <button key={a.id} className="row-main fold-row" onClick={() => go(`/album/${a.id}`)}>
                      <Art id={a.cover} />
                      <span className="row-text"><span className="row-title">{a.name}</span><span className="row-sub">{a.artist}</span></span>
                    </button>
                  ))}
                </Fold>
              )}
            </div>
          </>
        )}
      </main>
    </>
  );
}

function Fold({ label, open, onToggle, children }) {
  return (
    <div className="fold">
      <button className="fold-head" aria-expanded={open} onClick={onToggle}>
        <span>{label}</span>{open ? <Ic.Up size={20} /> : <Ic.Down size={20} />}
      </button>
      {open && <div className="fold-body">{children}</div>}
    </div>
  );
}

// ---------- list pages: playlist, liked, album, artist ----------
function ListPage({ kind, id }) {
  const { data, error } = useLoad(() => api.list(kind, id), [kind, id], `list:${kind}:${id}`);
  const title = kind === 'liked' ? 'Liked Songs' : data?.name || '';
  const songs = data?.songs || [];
  const ctx = kind === 'liked' ? 'liked' : `${kind}:${id}`;
  // Artist page: a tap plays that song + radio. Playlist/album/liked: play the list from that song.
  const own = kind === 'playlist' && data?.own;
  const [, refresh] = useState(0);
  const managePlaylist = async () => {
    const choice = await P.ask({ title: title, message: 'What do you want to do with this playlist?', confirm: 'Rename', alt: 'Delete', danger: 'alt' });
    if (choice === 'alt') {
      if (await P.ask({ title: `Delete “${title}”?`, message: 'The songs stay in your library.', confirm: 'Delete', danger: 'confirm' })) {
        try { await api.deletePlaylist(id); P.toast('Playlist deleted'); go('/playlists'); } catch (e) { P.toast(e.message); }
      }
    } else if (choice) {
      const name = await P.ask({ title: 'Rename playlist', input: true, value: title, confirm: 'Save' });
      if (name && name !== title) {
        try { await api.renamePlaylist(id, name); data.name = name; refresh((n) => n + 1); P.toast('Renamed'); } catch (e) { P.toast(e.message); }
      }
    }
  };
  const removeAt = async (i) => {
    try { await api.removeFromPlaylist(id, i); data.songs.splice(i, 1); refresh((n) => n + 1); P.toast('Removed from playlist'); } catch (e) { P.toast(e.message); }
  };
  const tap = (i) => (kind === 'artist' ? P.playSong(songs[i], 'radio') : P.playList(songs, i, ctx, { shuffle: kind === 'liked' }));
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        {own ? <button className="icon-btn" aria-label="Playlist options" onClick={managePlaylist}><Ic.More /></button> : <span />}
      </header>
      <main className="pad-x">
        <h1 className="list-title">{title}</h1>
        {data && <p className="muted list-sub">{data.sub ? `${data.sub} · ` : ''}{songs.length} songs{kind === 'liked' && IS_APP && DL.getSetting('autoLiked') === '1' ? ' · downloaded automatically' : ''}</p>}
        {songs.length > 0 && (
          <div className="list-actions">
            <button className="btn primary" onClick={() => P.playList(songs, Math.floor(Math.random() * songs.length), ctx, { shuffle: true })}><Ic.Shuffle size={18} />Shuffle</button>
            {kind !== 'liked' && <button className="btn outline" onClick={() => P.playList(songs, 0, ctx)}><Ic.Play size={18} />Play</button>}
            {IS_APP && <button className="btn outline" aria-label="Download all" onClick={() => P.pickDownload(songs, title)}><Ic.Download size={18} /></button>}
          </div>
        )}
        {error && <Failed error={error} />}
        {!data && !error && <Skeleton rows={8} />}
        {songs.map((s, i) => (
          <SongRow key={s.id + i} song={s} onPlay={() => tap(i)}
            extra={own ? [{ label: 'Remove from this playlist', icon: <Ic.Close />, run: () => removeAt(i) }] : undefined} />
        ))}
      </main>
    </>
  );
}

// ---------- podcasts (a separate library: never in music radio, mix or search) ----------
const fmtLong = (sec) => { sec = Math.round(sec || 0); const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; };

function Podcasts() {
  const { data, error } = useLoad(() => api.podcasts(), [], 'podcasts');
  DL.useDownloads();
  const offline = P.usePlayer().offline;
  const dl = IS_APP ? DL.downloaded('podcast') : [];
  const [tab, setTab] = useState(offline && dl.length ? 'downloaded' : 'shows');
  return (
    <>
      <header className="top"><h1>Podcasts</h1><span /></header>
      <main className="pad-x">
        {IS_APP && (
          <div className="chips" role="tablist">
            <button role="tab" aria-selected={tab === 'shows'} className={'chip' + (tab === 'shows' ? ' on' : '')} onClick={() => setTab('shows')}>Shows</button>
            <button role="tab" aria-selected={tab === 'downloaded'} className={'chip' + (tab === 'downloaded' ? ' on' : '')} onClick={() => setTab('downloaded')}>Downloaded{dl.length ? ` (${dl.length})` : ''}</button>
          </div>
        )}
        {tab === 'downloaded' ? <PodcastDownloads list={dl} /> : (
          <>
            {error && <Failed error={error} />}
            {!data && !error && <Skeleton rows={4} />}
            {data?.shows.length === 0 && (
              <div className="empty">
                <Ic.Mic size={36} />
                <p className="row-title">No podcasts yet</p>
                <p className="muted">Navidrome only for now: add a library named “Podcasts” with one folder (album) per show, and episodes show up here.</p>
              </div>
            )}
            {data?.shows.map((sh) => (
              <button key={sh.id} className="row show-row" onClick={() => go(`/podcast/${sh.id}`)}>
                <Art id={sh.cover} size={150} className="art show-art" />
                <span className="row-text"><span className="row-title">{sh.name}{(() => { const seen = localStorage.getItem('podSeen:' + sh.id); return seen && sh.latest > seen ? <span className="new-badge">New</span> : null; })()}</span><span className="row-sub">{sh.channel}{sh.channel ? ' · ' : ''}{sh.count} episode{sh.count === 1 ? '' : 's'}</span></span>
                <Ic.Right size={18} />
              </button>
            ))}
          </>
        )}
      </main>
    </>
  );
}

// Downloaded episodes (only podcasts; music downloads live in the Downloads page). Plays offline too.
function PodcastDownloads({ list }) {
  if (!list.length) {
    return (
      <div className="empty">
        <Ic.Download size={32} />
        <p className="row-title">No downloaded episodes</p>
        <p className="muted">Open a show and use an episode’s ⋮ menu → Download. Episodes are never downloaded automatically.</p>
      </div>
    );
  }
  const eps = list.map((d) => d.song);
  const mb = Math.round(DL.usedBytes(null, 'podcast') / 1048576);
  return (
    <>
      <p className="muted list-sub">{eps.length} episode{eps.length === 1 ? '' : 's'} · {mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`}</p>
      {eps.map((e, i) => (
        <div key={e.id} className="episode">
          <span className="ep-thumb-btn" aria-hidden="true"><Art id={e.cover} size={320} className="ep-thumb" /></span>
          <button className="episode-main" onClick={() => P.playEpisodes(eps.map((x) => ({ ...x, position: Number(localStorage.getItem('ep:' + x.id)) || 0 })), i, e.albumId || 'downloads')}>
            <span className="row-title wrap2">{e.title}</span>
            <span className="row-sub">{e.album || e.artist}{e.duration ? ` · ${fmtLong(e.duration)}` : ''} · {QUALITIES[list[i].quality]?.label}</span>
          </button>
          <button className="icon-btn muted" aria-label={`Remove download of ${e.title}`} onClick={async () => {
            if (await P.ask({ title: 'Remove download?', message: e.title, confirm: 'Remove' })) DL.removeDownload(e.id);
          }}><Ic.Close size={20} /></button>
        </div>
      ))}
    </>
  );
}

function PodcastShow({ id }) {
  const [ver, setVer] = useState(0);
  const { data, error } = useLoad(() => api.podcast(id), [id, ver], `podcast:${id}`);
  const st = P.usePlayer();
  const playing = st.queue[st.index];
  const eps = data?.episodes || [];
  const firstUnplayed = eps.findIndex((e) => !e.done);
  // "New": added since the user's previous visit to this show (new subscription episodes), and not played yet
  const [prevSeen] = useState(() => localStorage.getItem('podSeen:' + id) || '');
  useEffect(() => { if (data) localStorage.setItem('podSeen:' + id, new Date().toISOString()); }, [data, id]);
  const mark = async (e, done) => { await api.podcastProgress(e.id, 0, e.duration, done); setVer((v) => v + 1); };
  const [menu, setMenu] = useState(null);
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        {data && (
          <div className="show-head">
            <Art id={data.cover} size={300} className="show-cover" />
            <div>
              <h1 className="list-title">{data.name}</h1>
              <p className="muted">{data.channel}{data.channel ? ' · ' : ''}{eps.length} episodes</p>
            </div>
          </div>
        )}
        {error && <Failed error={error} />}
        {!data && !error && <Skeleton rows={6} />}
        {eps.length > 0 && (
          <div className="list-actions">
            <button className="btn primary" onClick={() => P.playEpisodes(eps, Math.max(0, firstUnplayed), id)}>
              <Ic.Play size={18} />{eps[Math.max(0, firstUnplayed)]?.position > 5 ? 'Continue' : 'Play latest'}
            </button>
          </div>
        )}
        {eps.map((e, i) => {
          const pct = e.done ? 100 : e.duration ? Math.min(100, (e.position / e.duration) * 100) : 0;
          const now = playing?.id === e.id;
          return (
            <div key={e.id} className={'episode' + (e.done ? ' played' : '')}>
              <button className="ep-thumb-btn" aria-hidden="true" tabIndex={-1} onClick={() => P.playEpisodes(eps, i, id)}>
                <Art id={e.cover} size={320} className="ep-thumb" />
                {pct > 0 && !e.done && <span className="ep-thumb-bar" style={{ width: `${pct}%` }} />}
              </button>
              <button className="episode-main" onClick={() => P.playEpisodes(eps, i, id)}>
                <span className={'row-title wrap2' + (now ? ' current' : '')}>{prevSeen && e.created > prevSeen && !e.done && e.position <= 5 && <span className="new-badge">New</span>}{e.title}</span>
                <span className="row-sub">
                  {e.track ? `Ep. ${e.track} · ` : ''}{e.date ? new Date(e.date + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' : ''}
                  {e.done ? 'Played' : e.position > 5 ? `${fmtLong((e.duration || 0) - e.position)} left` : fmtLong(e.duration)}
                  {IS_APP && DL.isDownloaded(e.id) ? ' · downloaded' : ''}
                </span>
              </button>
              <button className="icon-btn muted" aria-label={`Options for ${e.title}`} onClick={() => setMenu(e)}><Ic.More size={20} /></button>
            </div>
          );
        })}
        {menu && createPortal(
          <div className="sheet-back" onClick={() => setMenu(null)}>
            <div className="sheet" role="dialog" aria-label={menu.title} onClick={(ev) => ev.stopPropagation()}>
              <div className="sheet-head"><span className="row-text"><span className="row-title">{menu.title}</span><span className="row-sub">{data?.name}</span></span></div>
              <button className="sheet-item" onClick={() => { mark(menu, !menu.done); setMenu(null); }}><Ic.Play />{menu.done ? 'Mark as not played' : 'Mark as played'}</button>
              <button className="sheet-item" onClick={() => { P.addToQueue(menu); setMenu(null); }}><Ic.Queue />Add to queue</button>
              {IS_APP && (DL.isDownloaded(menu.id)
                ? <button className="sheet-item" onClick={() => { DL.removeDownload(menu.id); setMenu(null); }}><Ic.Close />Remove download</button>
                : <button className="sheet-item" onClick={() => { P.pickDownload([menu], menu.title); setMenu(null); }}><Ic.Download />Download</button>)}
            </div>
          </div>, document.body)}
      </main>
    </>
  );
}

// ---------- players ----------
function MiniPlayer() {
  const st = P.usePlayer();
  const s = st.queue[st.index];
  if (!s) return null;
  const pct = st.duration ? (st.position / st.duration) * 100 : 0;
  return (
    <div className="mini">
      <div className="mini-bar" style={{ width: `${pct}%` }} />
      <ArtSwipe className="mini-swipe" onLeft={P.next} onRight={P.prevTrack}>
        <button className="mini-open" onClick={() => go('/player')} aria-label="Open player (swipe to change song)">
          <Art id={s.cover} className="art small" />
          <span className="row-text">
            <span className="row-title">{s.title}</span>
            <span className="row-sub">{s.artist}{st.context === 'radio' ? ' · Radio' : ''}</span>
          </span>
        </button>
      </ArtSwipe>
      {P.isPodcast() ? <button className="icon-btn" aria-label="Forward 30 seconds" onClick={() => P.skipBy(30)}><span className="skip-txt">+30</span></button> : (
        <>
          <button className="icon-btn" aria-label="Dislike" onClick={() => P.dislike(s)}><Ic.Dislike size={20} on={st.disliked.has(s.id)} /></button>
          <button className="icon-btn" aria-label="Like" onClick={() => P.like(s)}><Ic.Like size={20} on={st.liked.has(s.id)} /></button>
        </>
      )}
      <button className="icon-btn" aria-label={st.playing ? 'Pause' : 'Play'} onClick={P.toggle}>{st.playing ? <Ic.Pause /> : <Ic.Play />}</button>
    </div>
  );
}

// Android paints the status bar with <meta theme-color>; match it to the top of the frosted cover so the
// background reaches the very top of the screen instead of stopping under a black bar.
const DEFAULT_THEME = '#0f0f0f';
function setThemeColor(c) { document.querySelector('meta[name="theme-color"]')?.setAttribute('content', c); }
function useStatusBarFromCover(id) {
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (!live) return;
      try {
        const c = document.createElement('canvas');
        c.width = 16; c.height = 16;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 3).data; // top strip: what sits under the status bar
        let r = 0, gr = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4;
        // same as the CSS: brightness(.5) then the top of the dark overlay (15%)
        const k = 0.5 * 0.85;
        const hex = (v) => Math.round((v / n) * k).toString(16).padStart(2, '0');
        setThemeColor(`#${hex(r)}${hex(gr)}${hex(b)}`);
      } catch { /* ignore */ }
    };
    img.src = cover(id, 150);
    return () => { live = false; setThemeColor(DEFAULT_THEME); };
  }, [id]);
}

// Lyrics for the playing song (server's own, else LRCLIB). {loading, data, none}
const lyricsCache = new Map();
function useLyrics(id) {
  const [st, setSt] = useState({ loading: false, data: null, none: false });
  useEffect(() => {
    if (!id) return undefined;
    if (lyricsCache.has(id)) { const d = lyricsCache.get(id); setSt({ loading: false, data: d, none: !d }); return undefined; }
    let live = true;
    setSt({ loading: true, data: null, none: false });
    api.lyrics(id).then((r) => {
      lyricsCache.set(id, r.lyrics);
      if (lyricsCache.size > 200) lyricsCache.delete(lyricsCache.keys().next().value);
      if (live) setSt({ loading: false, data: r.lyrics, none: !r.lyrics });
    }).catch(() => live && setSt({ loading: false, data: null, none: false }));
    return () => { live = false; };
  }, [id]);
  return st;
}

function LyricsView({ lyr, position }) {
  const box = useRef(null);
  const userScroll = useRef(0);
  const lines = lyr.data?.lines || [];
  const synced = !!lyr.data?.synced;
  let cur = -1;
  if (synced) for (let i = 0; i < lines.length; i++) { if (lines[i].t != null && lines[i].t <= position + 0.3) cur = i; else if (lines[i].t != null) break; }
  useEffect(() => { // keep the sung line in the middle, unless the user scrolled in the last 4 s
    if (!synced || cur < 0 || Date.now() - userScroll.current < 4000) return;
    const el = box.current?.querySelector(`[data-i="${cur}"]`);
    if (el && box.current) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
  }, [cur, synced]);
  return (
    <div className="lyrics" ref={box} onTouchMove={() => { userScroll.current = Date.now(); }} onWheel={() => { userScroll.current = Date.now(); }}>
      {lyr.loading && <Skeleton rows={4} />}
      {!lyr.loading && !lines.length && <p className="muted">{lyr.none ? 'No lyrics for this song.' : 'Couldn’t load lyrics.'}</p>}
      {lines.map((l, i) => (
        <p key={i} data-i={i} className={'ly' + (synced ? (i === cur ? ' now' : i < cur ? ' past' : '') : ' plain') + (l.text.trim() ? '' : ' gap')}
          onClick={synced && l.t != null ? () => P.seek(l.t) : undefined}>{l.text || '♪'}</p>
      ))}
      {lyr.data?.source && <p className="muted small ly-src">Lyrics: {lyr.data.source}</p>}
    </div>
  );
}

function FullPlayer() {
  const st = P.usePlayer();
  const s = st.queue[st.index];
  const [view, setView] = useState('cover'); // 'cover' | 'queue' | 'lyrics'
  const showQ = view === 'queue';
  const lyr = useLyrics(s?.id);
  const [drag, setDrag] = useState(null);
  const [menu, setMenu] = useState(false);
  const close = useCallback(() => back(), []);
  useStatusBarFromCover(s?.cover);
  if (!s) return <div className="full"><header className="top"><button className="icon-btn" aria-label="Close player" onClick={close}><Ic.Down /></button></header><p className="muted pad">Nothing playing.</p></div>;
  const pos = drag ?? st.position;
  const upNext = st.queue.slice(st.index + 1, st.index + 51);
  return (
    <div className="full" role="dialog" aria-label="Now playing">
      <div className="full-bg" aria-hidden="true" style={{ backgroundImage: `url(${DL.localCover(s.cover) || cover(s.cover, 300)})` }} />
      <header className="top">
        <button className="icon-btn" aria-label="Close player" onClick={close}><Ic.Down /></button>
        <span className="muted full-ctx">{ctxLabel(st.context)}{!P.isPodcast() && st.musicRate !== 1 ? ` · ${st.musicRate}×` : ''}</span>
        <button className="icon-btn" aria-label={`More options for ${s.title}`} onClick={() => setMenu(true)}><Ic.More /></button>
      </header>
      {menu && <SongMenu song={s} onClose={() => setMenu(false)} />}
      {view === 'lyrics' ? <LyricsView lyr={lyr} position={st.position} /> : showQ ? (
        <div className="full-queue">
          <h2>Up next</h2>
          {upNext.length === 0 && <p className="muted">{st.loadingRadio ? 'Finding more…' : 'Radio adds more soon.'}</p>}
          <ReorderList items={upNext} itemKey={(q, i) => q.id + ':' + (st.index + 1 + i)}
            onMove={(from, to) => P.moveQueue(st.index + 1 + from, st.index + 1 + to)}
            renderRow={(q, i, handle) => (
              <SwipeRow mode="remove" label="Remove" icon={<Ic.Close size={20} />} onSwipe={() => P.removeFromQueue(st.index + 1 + i)}>
                <div className="row q-row">
                  <button className="row-main" onClick={() => P.jump(st.index + 1 + i)}>
                    <Art id={q.cover} />
                    <span className="row-text"><span className="row-title">{q.title}</span><span className="row-sub">{q.artist}</span></span>
                  </button>
                  <button className="icon-btn muted drag-handle" aria-label={`Drag to move ${q.title}`} {...handle}><Ic.Drag size={22} /></button>
                </div>
              </SwipeRow>
            )} />
          {upNext.length > 0 && <p className="muted q-hint">Drag ≡ to move. Swipe a song sideways to remove it.</p>}
          {!P.isPodcast() && st.queue.length > 1 && (
            <button className="btn outline save-queue" onClick={async () => {
              const name = await P.ask({ title: 'Save queue as playlist', input: true, value: `${ctxLabel(st.context)} ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`, confirm: 'Save' });
              if (!name) return;
              try {
                const ids = st.queue.slice(0, 500).filter((x) => !x.local).map((x) => x.id);
                const r = await api.createPlaylist(name, ids);
                P.toast(`Saved ${ids.length - (r.skipped || 0)} songs to ${name}`);
              } catch (e) { P.toast(e.message); }
            }}><Ic.PlusQ size={18} />Save queue as playlist</button>
          )}
        </div>
      ) : (
        <div className="full-art-wrap">
          <ArtSwipe onLeft={P.next} onRight={P.prevTrack}><Art id={s.cover} size={600} under={150} className="full-art" /></ArtSwipe>
        </div>
      )}
      <div className="full-info">
        <div className="full-titles">
          <h1 className="full-title">{s.title}</h1>
          <p className="muted">{s.artist}</p>
        </div>
      </div>
      {P.isPodcast() ? (
        <div className="full-actions">
          <button className="pill rate-pill" aria-label={`Speed ${st.rate}x (tap to change)`} onClick={P.cycleRate}>{st.rate}×</button>
          <span className="spacer" />
          <button className="pill" aria-label="Back 15 seconds" onClick={() => P.skipBy(-15)}>−15 s</button>
          <button className="pill" aria-label="Forward 30 seconds" onClick={() => P.skipBy(30)}>+30 s</button>
        </div>
      ) : (
      <div className="full-actions">
        <button className={'pill' + (st.shuffle ? ' on' : '')} aria-label="Shuffle" aria-pressed={st.shuffle} onClick={P.toggleShuffle}><Ic.Shuffle size={20} /></button>
        <button className={'pill' + (st.repeat !== 'off' ? ' on' : '')} onClick={P.cycleRepeat}
          aria-label={st.repeat === 'one' ? 'Repeat this song (tap to turn off)' : st.repeat === 'all' ? 'Repeat queue (tap for repeat this song)' : 'Repeat off (tap to repeat queue)'}>
          {st.repeat === 'one' ? <Ic.RepeatOne size={20} /> : <Ic.Repeat size={20} />}
        </button>
        <span className="spacer" />
        <button className="pill" onClick={() => P.pickPlaylist(s)}><Ic.PlusQ size={20} /><span>Save</span></button>
        <span className="spacer" />
        <button className="pill" aria-label="Dislike" onClick={() => P.dislike(s)}><Ic.Dislike size={20} on={st.disliked.has(s.id)} /></button>
        <button className="pill" aria-label="Like" onClick={() => P.like(s)}><Ic.Like size={20} on={st.liked.has(s.id)} /></button>
      </div>
      )}
      <div className="seek">
        <label className="sr" htmlFor="seek">Position</label>
        <input id="seek" type="range" min="0" max={st.duration || 1} step="1" value={Math.min(pos, st.duration || 1)}
          onChange={(e) => setDrag(Number(e.target.value))}
          onPointerUp={() => { if (drag != null) { P.seek(drag); setDrag(null); } }}
          onKeyUp={() => { if (drag != null) { P.seek(drag); setDrag(null); } }} />
        <div className="seek-times muted"><span>{fmtTime(pos)}</span><span>{fmtTime(st.duration)}</span></div>
      </div>
      <div className="controls">
        <button className={'pill side-btn' + (view === 'lyrics' ? ' on' : '') + (lyr.none ? ' none' : '')} aria-pressed={view === 'lyrics'}
          aria-label={lyr.none ? 'No lyrics for this song' : view === 'lyrics' ? 'Show cover' : 'Show lyrics'}
          onClick={() => (lyr.none ? P.toast('No lyrics for this song') : setView(view === 'lyrics' ? 'cover' : 'lyrics'))}><Ic.Lyrics size={22} /></button>
        <div className="transport">
        <button className="icon-btn big" aria-label="Previous" onClick={P.prev}><Ic.Prev size={32} /></button>
        <button className={'play-big' + (st.buffering && st.playing ? ' loading' : '')} aria-label={st.playing ? 'Pause' : 'Play'} onClick={P.toggle}>{st.playing ? <Ic.Pause size={34} /> : <Ic.Play size={34} />}</button>
        <button className="icon-btn big" aria-label="Next" onClick={P.next}><Ic.Next size={32} /></button>
        </div>
        <button className={'pill side-btn' + (showQ ? ' on' : '')} aria-label={showQ ? 'Show cover' : 'Show queue'} aria-pressed={showQ}
          onClick={() => setView(showQ ? 'cover' : 'queue')}><Ic.Queue size={22} /></button>
      </div>
    </div>
  );
}

// Themed mixes (Gym, Chill, Driving, Party, Focus), built by the brain; a mix only shows when it has enough music.
const MIX_LOOK = {
  gym: { icon: '🏋️', bg: 'linear-gradient(135deg,#5a1a1a,#a8322a)' },
  chill: { icon: '🌊', bg: 'linear-gradient(135deg,#183a4a,#2f6f7a)' },
  driving: { icon: '🚗', bg: 'linear-gradient(135deg,#3a2a12,#b07a22)' },
  party: { icon: '🎉', bg: 'linear-gradient(135deg,#3b1f8f,#c0359a)' },
  focus: { icon: '🎧', bg: 'linear-gradient(135deg,#1d2a3a,#44546a)' },
};
function ThemeMixes() {
  const { data } = useLoad(() => api.mixes(), [], 'mixes');
  const [busy, setBusy] = useState('');
  if (!data?.mixes?.length) return null;
  const start = async (m) => {
    setBusy(m.id);
    try {
      const r = await api.themeMix(m.id);
      if (!r.songs.length) P.toast('Not enough music for this mix yet');
      else { P.playList(r.songs, 0, `mix:${m.id}`); go('/player'); }
    } catch (e) { P.toast(e.message); }
    setBusy('');
  };
  return (
    <section>
      <h2>Mixes</h2>
      <div className="mix-scroll">
        {data.mixes.map((m) => (
          <button key={m.id} className="mix-tile" style={{ background: MIX_LOOK[m.id]?.bg }} onClick={() => start(m)} disabled={!!busy}>
            <span className="mix-icon" aria-hidden="true">{MIX_LOOK[m.id]?.icon}</span>
            <span className="mix-name">{busy === m.id ? 'Mixing…' : m.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function ctxLabel(c) {
  if (c.startsWith('mix:')) return `${(c[4] || '').toUpperCase()}${c.slice(5)} mix`;
  if (c.startsWith('podcast')) return 'Podcast';
  if (c === 'mix') return 'Your Mix';
  if (c === 'liked') return 'Liked Songs';
  if (c.startsWith('playlist:')) return 'Playlist';
  if (c.startsWith('album:')) return 'Album';
  return 'Radio';
}

// ---------- playlists ----------
function PlaylistsPage() {
  const [ver, setVer] = useState(0);
  const { data, error } = useLoad(() => api.playlists(), [ver], 'playlists');
  const [editing, setEditing] = useState(false);
  const [order, setOrder] = useState(null);
  const list = order || data?.playlists || [];
  const move = (from, to) => {
    const l = [...list];
    const [x] = l.splice(from, 1);
    l.splice(to, 0, x);
    setOrder(l);
  };
  const saveOrder = async () => {
    setEditing(false);
    if (!order) return;
    try {
      await api.savePrefs({ playlistOrder: JSON.stringify(order.map((p) => p.id)) });
      loadCache.delete('home'); setOrder(null); setVer((v) => v + 1);
      P.toast('Playlist order saved');
    } catch (e) { P.toast(e.message); }
  };
  const create = async () => {
    const name = await P.ask({ title: 'New playlist', input: true, value: '', placeholder: 'Playlist name', confirm: 'Create' });
    if (!name) return;
    try { const r = await api.createPlaylist(name); P.toast('Playlist created'); r.id ? go(`/playlist/${r.id}`) : setVer((v) => v + 1); } catch (e) { P.toast(e.message); }
  };
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        <h1 className="list-title">Your playlists</h1>
        <div className="list-actions">
          {editing
            ? <button className="btn primary" onClick={saveOrder}>Done</button>
            : <>
                <button className="btn primary" onClick={create}><Ic.PlusQ size={18} />New playlist</button>
                {list.length > 1 && <button className="btn outline" onClick={() => setEditing(true)}><Ic.Drag size={18} />Change order</button>}
              </>}
        </div>
        {editing && <p className="muted small">Drag ≡ to change the order. It’s used here and on Home.</p>}
        {error && <Failed error={error} />}
        {!data && !error && <Skeleton rows={8} />}
        {data?.playlists.length === 0 && <p className="muted">No playlists yet.</p>}
        {editing ? (
          <ReorderList items={list} itemKey={(p) => p.id} onMove={move}
            renderRow={(p, i, handle) => (
              <div className="row q-row">
                <span className="row-main"><Art id={p.cover} /><span className="row-text"><span className="row-title">{p.name}</span><span className="row-sub">{p.count} songs</span></span></span>
                <button className="icon-btn muted drag-handle" aria-label={`Drag to move ${p.name}`} {...handle}><Ic.Drag size={22} /></button>
              </div>
            )} />
        ) : list.map((p) => (
          <div key={p.id} className="row">
            <button className="row-main" onClick={() => go(`/playlist/${p.id}`)}>
              <Art id={p.cover} />
              <span className="row-text"><span className="row-title">{p.name}</span><span className="row-sub">{p.count} songs</span></span>
            </button>
          </div>
        ))}
      </main>
    </>
  );
}

function AddToPlaylist() {
  const { addTo } = P.usePlayer();
  const [list, setList] = useState(null);
  useEffect(() => {
    if (!addTo) return;
    setList(null);
    api.playlists().then((r) => setList(r.playlists)).catch((e) => { P.toast(e.message); P.closePickPlaylist(); });
  }, [addTo]);
  if (!addTo) return null;
  const addTo_ = async (p) => {
    P.closePickPlaylist();
    try { await api.addToPlaylist(p.id, [addTo.id]); P.toast(`Added to ${p.name}`); } catch (e) { P.toast(e.message === 'Already in this playlist' ? `Already in ${p.name}` : e.message); }
  };
  const create = async () => {
    const song = addTo;
    P.closePickPlaylist();
    const name = await P.ask({ title: 'New playlist', input: true, value: '', placeholder: 'Playlist name', confirm: 'Create' });
    if (!name) return;
    try { await api.createPlaylist(name, [song.id]); P.toast(`Added to ${name}`); } catch (e) { P.toast(e.message); }
  };
  return (
    <div className="sheet-back" onClick={P.closePickPlaylist}>
      <div className="sheet" role="dialog" aria-label="Save to playlist" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head"><span className="row-text"><span className="row-title">Save to playlist</span><span className="row-sub">{addTo.title}</span></span></div>
        <button className="sheet-item" onClick={create}><Ic.PlusQ />New playlist</button>
        <div className="sheet-list">
          {!list && <p className="muted pad">Loading…</p>}
          {list?.map((p) => (
            <button key={p.id} className="sheet-item" onClick={() => addTo_(p)}>
              <Art id={p.cover} className="art small" /><span className="row-text"><span className="row-title">{p.name}</span><span className="row-sub">{p.count} songs</span></span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Dialog() {
  const { dialog: d } = P.usePlayer();
  const [val, setVal] = useState('');
  const ref = useRef(null);
  useEffect(() => { if (d) { setVal(d.value || ''); setTimeout(() => ref.current?.focus(), 50); } }, [d]);
  if (!d) return null;
  const ok = (e) => { e.preventDefault(); if (d.input && !val.trim()) return; P.closeDialog(d.input ? val.trim() : true); };
  return (
    <div className="sheet-back center" onClick={() => P.closeDialog(null)}>
      <form className="dialog" role="dialog" aria-label={d.title} onSubmit={ok} onClick={(e) => e.stopPropagation()}>
        <h2>{d.title}</h2>
        {d.message && <p className="muted">{d.message}</p>}
        {d.items && <ul className="dialog-list">{d.items.map((x) => <li key={x}>{x}</li>)}</ul>}
        {d.input && <input ref={ref} className="dialog-input" value={val} placeholder={d.placeholder || ''} onChange={(e) => setVal(e.target.value)} aria-label={d.title} />}
        <div className="dialog-actions">
          {!d.noCancel && <button type="button" className="btn" onClick={() => P.closeDialog(null)}>{d.cancel || 'Cancel'}</button>}
          {d.alt && <button type="button" className={'btn' + (d.danger === 'alt' ? ' danger' : '')} onClick={() => P.closeDialog('alt')}>{d.alt}</button>}
          <button type="submit" className={'btn ' + (d.danger === 'confirm' ? 'danger-fill' : 'primary')}>{d.confirm}</button>
        </div>
      </form>
    </div>
  );
}

// ---------- sleep timer ----------
function SleepButton() {
  const { sleep } = P.usePlayer();
  return (
    <button className={'icon-btn' + (sleep ? ' on-hl' : '')} aria-label={sleep ? 'Sleep timer is on' : 'Sleep timer'} onClick={P.openSleep}>
      <Ic.Moon />
    </button>
  );
}
function SleepSheet() {
  const { sleepOpen, sleep } = P.usePlayer();
  const [, tick] = useState(0);
  useEffect(() => { if (!sleepOpen || !sleep?.at) return undefined; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [sleepOpen, sleep]);
  if (!sleepOpen) return null;
  const left = sleep?.at ? Math.max(0, Math.ceil((sleep.at - Date.now()) / 1000)) : 0;
  const pick = (m) => { P.setSleep(m); P.closeSleep(); };
  return createPortal(
    <div className="sheet-back" onClick={P.closeSleep}>
      <div className="sheet" role="dialog" aria-label="Sleep timer" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head"><span className="row-text"><span className="row-title">Sleep timer</span>
          <span className="row-sub">{sleep?.endOfSong ? 'Stops after this song' : sleep?.at ? `Stops in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Music fades out and pauses'}</span></span></div>
        {[5, 15, 30, 45, 60, 90].map((m) => <button key={m} className="sheet-item" onClick={() => pick(m)}><Ic.Moon />{m} minutes</button>)}
        <button className="sheet-item" onClick={() => pick('end')}><Ic.Moon />End of this song</button>
        {sleep && <button className="sheet-item" onClick={() => pick(0)}><Ic.Close />Turn off</button>}
      </div>
    </div>, document.body,
  );
}

function SpeedSheet() {
  const { speedOpen, musicRate } = P.usePlayer();
  if (!speedOpen) return null;
  const pick = (r) => { P.setMusicRate(r); P.closeSpeed(); };
  return createPortal(
    <div className="sheet-back" onClick={P.closeSpeed}>
      <div className="sheet" role="dialog" aria-label="Song speed" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head"><span className="row-text"><span className="row-title">Speed</span><span className="row-sub">Slower or faster, same pitch. Resets when Cortex restarts.</span></span></div>
        {P.MUSIC_RATES.map((r) => (
          <button key={r} className={'sheet-item' + (r === musicRate ? ' on' : '')} onClick={() => pick(r)}><Ic.Clock />{r === 1 ? 'Normal' : `${r}×`}{r === musicRate ? '  ✓' : ''}</button>
        ))}
      </div>
    </div>, document.body,
  );
}

// ---------- sound: crossfade + volume levelling ----------
function SoundSettings() {
  P.usePlayer(); // re-render on soundVer
  const cf = Number(P.getSoundSetting('crossfade', '0'));
  const lvl = P.getSoundSetting('level', '1') === '1';
  const gapless = P.getSoundSetting('gapless', '1') === '1';
  return (
    <section>
      <h2>Sound</h2>
      <div className="limit">
        <div className="limit-head"><span className="row-title">Crossfade</span><span className="limit-val">{cf ? `${cf} s` : 'Off'}</span></div>
        <input type="range" min="0" max={P.CROSSFADES.length - 1} step="1" value={Math.max(0, P.CROSSFADES.indexOf(cf))} aria-label="Crossfade"
          onChange={(e) => P.setSoundSetting('crossfade', P.CROSSFADES[Number(e.target.value)])} />
        <p className="muted small">The next song fades in while this one fades out. Not used for podcasts.</p>
      </div>
      <div className="choices">
        <button role="switch" aria-checked={gapless} className={'choice' + (gapless ? ' on' : '')} onClick={() => P.setSoundSetting('gapless', gapless ? '0' : '1')}>
          <span className="choice-dot" aria-hidden="true" />
          <span className="row-text"><span className="row-title">Gapless playback</span><span className="row-sub wrap">The next song is loaded and waiting, so it starts the moment this one ends (DJ mixes, albums that flow).</span></span>
        </button>
        <button role="switch" aria-checked={lvl} className={'choice' + (lvl ? ' on' : '')} onClick={() => P.setSoundSetting('level', lvl ? '0' : '1')}>
          <span className="choice-dot" aria-hidden="true" />
          <span className="row-text"><span className="row-title">Even out volume</span><span className="row-sub wrap">Loud songs are turned down to match the rest, so you don’t reach for the volume between tracks.</span></span>
        </button>
      </div>
    </section>
  );
}

// ---------- history ----------
function HistoryPage() {
  const [items, setItems] = useState(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = async (offset) => {
    setBusy(true);
    try { const r = await api.history(offset, 50); setItems((old) => [...(offset ? old : []), ...r.songs]); setMore(r.more); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  useEffect(() => { load(0); }, []);
  const day = (ts) => {
    const d = new Date(ts); const t = new Date(); const y = new Date(Date.now() - 86400000);
    if (d.toDateString() === t.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
  };
  let lastDay = '';
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        <h1 className="list-title">History</h1>
        {err && <Failed error={err} />}
        {!items && !err && <Skeleton rows={8} />}
        {items?.length === 0 && <p className="muted">Nothing played yet.</p>}
        {items?.map((x, i) => {
          const d = day(x.playedAt);
          const head = d !== lastDay ? (lastDay = d) : null;
          return (
            <div key={x.id + x.playedAt}>
              {head && <h2 className="day-head">{head}</h2>}
              <SongRow song={x} onPlay={() => P.playSong(x)} meta={`${x.artist} · ${new Date(x.playedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} />
            </div>
          );
        })}
        {more && <button className="btn outline" disabled={busy} onClick={() => load(items.length)}>{busy ? 'Loading…' : 'Show more'}</button>}
      </main>
    </>
  );
}

// ---------- your year in Cortex ----------
const wrappedYear = () => { const d = new Date(); return d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear(); };
const wrappedSeason = () => { const m = new Date().getMonth(); return m === 11 || m === 0; }; // December and January
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function WrappedPage() {
  const year = wrappedYear();
  const { data, error } = useLoad(() => api.wrapped(year), [year]);
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x wrapped-page">
        {error && <Failed error={error} />}
        {!data && !error && <Skeleton rows={8} />}
        {data && (data.plays === 0 ? <p className="muted">No plays in {year} yet.</p> : (
          <>
            <div className="w-card w-hero">
              <span className="w-kicker">Your {data.year} in Cortex</span>
              <span className="w-big">{data.minutes.toLocaleString()}</span>
              <span className="w-label">minutes of music</span>
              <span className="w-sub">{data.plays} plays · {data.songs} songs · {data.artists} artists</span>
              {data.since && new Date(data.since).getFullYear() === data.year && new Date(data.since).getMonth() > 0 && (
                <span className="w-note">Counting since you started Cortex on {new Date(data.since).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.</span>
              )}
            </div>
            {data.gen && (
              <div className="w-card w-gen">
                <span className="w-kicker">Your listening gen</span>
                <span className="w-big">{data.gen.name}</span>
                <span className="w-sub">{data.gen.line}</span>
                <span className="w-note">Most of what you play came out around {data.medianYear}.</span>
              </div>
            )}
            <div className="w-card">
              <span className="w-kicker">Top artists</span>
              {data.topArtists.map((a, i) => (
                <button key={a.name} className="w-row" onClick={() => a.artistId && go(`/artist/${a.artistId}`)}>
                  <span className="w-rank">{i + 1}</span><Art id={a.cover} className="art round" />
                  <span className="row-text"><span className="row-title">{a.name}</span><span className="row-sub">{a.plays} plays</span></span>
                </button>
              ))}
            </div>
            <div className="w-card">
              <span className="w-kicker">Top songs</span>
              {data.topSongs.map((x, i) => (
                <button key={x.id} className="w-row" onClick={() => P.playSong(x)}>
                  <span className="w-rank">{i + 1}</span><Art id={x.cover} />
                  <span className="row-text"><span className="row-title">{x.title}</span><span className="row-sub">{x.artist} · {x.plays} plays</span></span>
                </button>
              ))}
              <button className="btn primary w-play" onClick={() => P.playList(data.topSongs, 0, 'wrapped')}><Ic.Play size={18} />Play your top songs</button>
            </div>
            <div className="w-card">
              <span className="w-kicker">What you listen to</span>
              {data.topGenres.map((g) => (
                <div key={g.name} className="w-genre"><span>{g.name}</span><span className="w-pct">{g.pct}%</span>
                  <span className="dl-bar"><span style={{ width: `${g.pct}%` }} /></span></div>
              ))}
              {data.busiestMonth != null && <span className="w-note">Busiest month: {MONTHS[data.busiestMonth]}.</span>}
            </div>
          </>
        ))}
      </main>
    </>
  );
}

// ---------- settings ----------
function Settings({ onLogout }) {
  const { quality } = P.usePlayer();
  const logout = async () => {
    if (await P.ask({ title: 'Log out?', confirm: 'Log out' })) { await api.logout().catch(() => {}); Object.keys(localStorage).filter((k) => k.startsWith('c:') || k === 'resume').forEach((k) => localStorage.removeItem(k)); onLogout(); }
  };
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        <h1 className="list-title">Settings</h1>
        <button className="row theme-row" onClick={() => go('/settings-playback')}>
          <span className="small-dot icon-dot" aria-hidden="true"><Ic.Play size={16} /></span>
          <span className="row-text"><span className="row-title">Playback & sound</span>
            <span className="row-sub">{QUALITIES[quality]?.label} quality · crossfade {Number(P.getSoundSetting('crossfade', '0')) ? `${P.getSoundSetting('crossfade', '0')} s` : 'off'}</span></span>
          <Ic.Right size={18} />
        </button>
        {IS_APP && (
          <button className="row theme-row" onClick={() => go('/settings-downloads')}>
            <span className="small-dot icon-dot" aria-hidden="true"><Ic.Download size={16} /></span>
            <span className="row-text"><span className="row-title">Downloads</span>
              <span className="row-sub">{DL.status().folder ? DL.status().folder.name : 'No folder chosen'} · {QUALITIES[DL.getSetting('dlQuality')]?.label}</span></span>
            <Ic.Right size={18} />
          </button>
        )}
        <button className="row theme-row" onClick={() => go('/themes')}>
          <span className="swatch-dot small-dot" style={{ background: THEMES[currentTheme()].hl }} aria-hidden="true" />
          <span className="row-text"><span className="row-title">Theme</span><span className="row-sub">{THEMES[currentTheme()].name}</span></span>
          <Ic.Right size={18} />
        </button>
        <Servers />
        <h2>Account</h2>
        <button className="btn outline" onClick={logout}>Log out</button>
        <button className="footer-link version-link" onClick={() => R.openGitHub('/releases/latest')}>Cortex {appVersion()} · Look for a new version</button>
        <button className="footer-link" onClick={() => go('/patch-notes')}>Patch notes</button>
        <button className="footer-link" onClick={() => go('/report')}>Report a problem</button>
      </main>
    </>
  );
}

// ---------- what's going on in the background ----------
// Small pill in the Home header while songs are downloading.
function ActivityPill() {
  DL.useDownloads();
  if (!IS_APP) return null;
  const st = DL.status();
  if (st.active) return <button className="activity" onClick={() => go('/downloads')}><span className="spinner" />Downloading {st.queued + 1} song{st.queued ? 's' : ''}…</button>;
  return null;
}
let nativeVersion = '';
if (IS_APP) import('@capacitor/app').then(({ App: A }) => A.getInfo()).then((i) => { nativeVersion = i.version; }).catch(() => {});
const appVersion = () => nativeVersion || APP_VERSIONS[0].version;
function PatchNotesPage() {
  return (
    <SubPage title="Patch notes">
      <p className="muted list-sub">App version {appVersion()}. New versions come from GitHub: github.com/AskewMisins/cortex/releases</p>
      <h2>What’s new</h2>
      {CHANGELOG.map((c) => (
        <div key={c.id} className="note">
          <span className="row-title">{c.title}</span>
          <ul className="dialog-list">{c.items.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      ))}
      <h2>App versions</h2>
      {APP_VERSIONS.map((v) => (
        <div key={v.version} className="note">
          <span className="row-title">Cortex {v.version}</span><span className="row-sub"> · {v.date}</span>
          <ul className="dialog-list">{v.items.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      ))}
    </SubPage>
  );
}

// "Report a problem": the user reads the whole report, then copies it. Nothing is sent anywhere by the app.
function ReportPage() {
  const [text, setText] = useState('');
  const make = useCallback(() => { R.makeReport({ app: 'Cortex', appVersion: appVersion(), serverVersion: P.reportServerVersion() }).then(setText); }, []);
  useEffect(() => { make(); }, [make]);
  const copy = async () => P.toast((await R.copyText(text)) ? 'Report copied' : 'Couldn’t copy. Select the text and copy it by hand.');
  const clear = async () => {
    if (!(await P.ask({ title: 'Clear the report?', message: 'This deletes the saved steps, errors and last crash on this phone.', confirm: 'Clear', danger: 'confirm' }))) return;
    await R.clearReport(); make(); P.toast('Cleared');
  };
  return (
    <SubPage title="Report a problem">
      <p className="muted list-sub">I can’t see this unless you send it to me. Read it first, then copy it.</p>
      <pre className="report-text" aria-label="The report">{text || 'Making the report…'}</pre>
      <div className="report-actions">
        <button className="btn primary" onClick={copy} disabled={!text}>Copy</button>
        <button className="btn outline" onClick={() => R.openGitHub('/issues/new')}>Open GitHub</button>
        <button className="btn outline" onClick={clear}>Clear</button>
      </div>
      <p className="muted report-small">Bug reports on GitHub are public. If you found a security problem, use the private form there (Security, Report a vulnerability). Want credit for finding it? Say so, and your name goes in the list of changes.</p>
    </SubPage>
  );
}

function SubPage({ title, children }) {
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        <h1 className="list-title">{title}</h1>
        {children}
      </main>
    </>
  );
}
function PlaybackSettingsPage() {
  const { quality } = P.usePlayer();
  return (
    <SubPage title="Playback & sound">
      <h2>Streaming quality</h2>
      <div className="choices" role="radiogroup" aria-label="Streaming quality">
        {Object.entries(QUALITIES).map(([k, q]) => (
          <button key={k} role="radio" aria-checked={quality === k} className={'choice' + (quality === k ? ' on' : '')} onClick={() => P.setQuality(k)}>
            <span className="choice-dot" aria-hidden="true" />
            <span className="row-text"><span className="row-title">{q.label}</span><span className="row-sub wrap">{q.note}</span></span>
          </button>
        ))}
      </div>
      <p className="muted small">Applies from the next song.</p>
      <SoundSettings />
    </SubPage>
  );
}
function DownloadSettingsPage() {
  return <SubPage title="Downloads"><DownloadSettings /></SubPage>;
}

// ---------- downloads (Android app) ----------
function DownloadsTile() {
  DL.useDownloads();
  const n = DL.downloaded().length;
  const st = DL.status();
  return (
    <button className="tile downloads" onClick={() => go('/downloads')}>
      <span className="tile-logo" aria-hidden="true"><Ic.Download size={22} /></span>
      <span className="tile-title">Downloads</span>
      <span className="tile-sub">{st.active ? `Downloading… ${st.queued + 1} left` : `${n} song${n === 1 ? '' : 's'} on this phone`}</span>
    </button>
  );
}

// Quality picker for a download (one song or a whole list).
function DownloadSheet() {
  const { dlPick } = P.usePlayer();
  if (!dlPick) return null;
  const def = DL.getSetting('dlQuality');
  const go_ = async (q) => {
    P.closePickDownload();
    if (!DL.status().folder) {
      const f = await DL.pickFolder().catch(() => null);
      if (!f) return P.toast('Pick a folder first');
    }
    const n = DL.download(dlPick.songs, { quality: q });
    P.toast(n ? `Downloading ${n} song${n === 1 ? '' : 's'}` : 'Already downloaded');
  };
  return (
    <div className="sheet-back" onClick={P.closePickDownload}>
      <div className="sheet" role="dialog" aria-label="Download quality" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head"><span className="row-text"><span className="row-title">Download</span><span className="row-sub">{dlPick.label}{dlPick.songs.length > 1 ? ` · ${dlPick.songs.length} songs` : ''}</span></span></div>
        {Object.entries(QUALITIES).map(([k, q]) => (
          <button key={k} className={'sheet-item' + (k === def ? ' on' : '')} onClick={() => go_(k)}>
            <Ic.Download /><span className="row-text"><span className="row-title">{q.label}{k === def ? ' (default)' : ''}</span><span className="row-sub wrap">{q.note}</span></span>
          </button>
        ))}
      </div>
    </div>
  );
}

function DownloadsPage() {
  DL.useDownloads();
  const st = DL.status();
  const list = DL.downloaded();
  const songs = list.map((d) => d.song);
  const [others, setOthers] = useState(null);
  useEffect(() => { DL.otherFiles().then(setOthers); }, [st.folder?.uri]);
  const otherSongs = (others || []).map(DL.fileSong);
  const all = [...songs, ...otherSongs];
  const mb = Math.round(DL.usedBytes(null, 'music') / 1048576);
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        <h1 className="list-title">Downloads</h1>
        <p className="muted list-sub">{songs.length} songs · {mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`}{st.folder ? ` · ${st.folder.name}` : ''}</p>
        {!st.folder && (
          <div className="list-actions"><button className="btn primary" onClick={() => DL.pickFolder()}><Ic.Folder size={18} />Choose a download folder</button></div>
        )}
        {st.active && (
          <div className="dl-progress" role="status">
            <span className="row-title">Downloading {st.active.title}</span>
            <span className="row-sub">{st.active.total > 0 ? `${Math.round((st.active.done / st.active.total) * 100)}%` : st.active.done ? `${(st.active.done / 1048576).toFixed(1)} MB` : '…'}{st.queued ? ` · ${st.queued} more waiting` : ''}</span>
            <span className={'dl-bar' + (st.active.total > 0 ? '' : ' unknown')}><span style={{ width: st.active.total > 0 ? `${Math.min(100, (st.active.done / st.active.total) * 100)}%` : '30%' }} /></span>
          </div>
        )}
        {!st.active && st.queued > 0 && <p className="muted small">{st.queued} waiting for Wi-Fi (change in Settings).</p>}
        {st.limitHit && <p className="error small">Storage limit reached: some downloads were skipped. Raise it in Settings.</p>}
        {all.length > 0 && (
          <div className="list-actions">
            <button className="btn primary" onClick={() => P.playList(all, Math.floor(Math.random() * all.length), 'downloads', { shuffle: true })}><Ic.Shuffle size={18} />Shuffle</button>
            <button className="btn outline" onClick={() => P.playList(all, 0, 'downloads')}><Ic.Play size={18} />Play</button>
          </div>
        )}
        {st.folder && !all.length && !st.active && <p className="muted">Nothing here yet. Download a song from its ⋮ menu, or a playlist with the download button.</p>}
        {songs.map((x, i) => (
          <SongRow key={x.id} song={x} onPlay={() => P.playList(all, i, 'downloads')}
            meta={`${x.artist} · ${QUALITIES[list[i].quality]?.label || ''}${list[i].reason === 'liked' ? ' · liked' : list[i].reason === 'kept' ? ' · kept' : ''}`} />
        ))}
        {DL.downloaded('podcast').length > 0 && <p className="muted small">Podcast episodes you downloaded are in Podcasts → Downloaded.</p>}
        {otherSongs.length > 0 && <h2>Other music in this folder</h2>}
        {otherSongs.map((x, i) => (
          <div key={x.id} className="row">
            <button className="row-main" onClick={() => P.playList(all, songs.length + i, 'downloads')}>
              <span className="art art-empty"><Ic.Music size={20} /></span>
              <span className="row-text"><span className="row-title">{x.title}</span><span className="row-sub">{x.artist}</span></span>
            </button>
          </div>
        ))}
      </main>
    </>
  );
}

function DownloadSettings() {
  DL.useDownloads();
  const st = DL.status();
  const toggle = (k) => DL.setSetting(k, DL.getSetting(k) === '1' ? '0' : '1');
  const Switch = ({ k, title, sub }) => (
    <button role="switch" aria-checked={DL.getSetting(k) === '1'} className={'choice' + (DL.getSetting(k) === '1' ? ' on' : '')} onClick={() => toggle(k)}>
      <span className="choice-dot" aria-hidden="true" />
      <span className="row-text"><span className="row-title">{title}</span><span className="row-sub wrap">{sub}</span></span>
    </button>
  );
  const kept = Math.round(DL.usedBytes('kept') / 1048576);
  return (
    <section>
      <div className="row">
        <span className="art art-empty"><Ic.Folder size={20} /></span>
        <span className="row-text"><span className="row-title">{st.folder ? st.folder.name : 'No folder chosen'}</span><span className="row-sub">Where downloads are saved on this phone</span></span>
        <button className="btn outline small-btn" onClick={() => DL.pickFolder()}>{st.folder ? 'Change' : 'Choose'}</button>
      </div>
      <p className="muted small">Default download quality</p>
      <div className="choices" role="radiogroup" aria-label="Default download quality">
        {Object.entries(QUALITIES).map(([k, q]) => (
          <button key={k} role="radio" aria-checked={DL.getSetting('dlQuality') === k} className={'choice' + (DL.getSetting('dlQuality') === k ? ' on' : '')} onClick={() => DL.setSetting('dlQuality', k)}>
            <span className="choice-dot" aria-hidden="true" />
            <span className="row-text"><span className="row-title">{q.label}</span></span>
          </button>
        ))}
      </div>
      <div className="choices">
        <Switch k="autoLiked" title="Download Liked Songs automatically" sub="Liking a song puts it on this phone; unliking removes it." />
        <Switch k="keepPlayed" title="Keep songs I listen to" sub={`Songs you play 75% of stay on the phone so they start instantly next time. They make room first when the limit is reached. Now: ${kept} MB.`} />
        <Switch k="wifiOnly" title="Automatic downloads on Wi-Fi only" sub="Songs you download yourself always download right away." />
      </div>
      <StorageLimit />
    </section>
  );
}

function ThemesPage() {
  const [cur, setCur] = useState(currentTheme());
  const pick = (k) => { applyTheme(k, true); setCur(k); };
  return (
    <>
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={back}><Ic.Back /></button>
        <span />
      </header>
      <main className="pad-x">
        <h1 className="list-title">Theme</h1>
        <p className="muted list-sub">The highlight colour for selected options, the playing song, toggles and progress bars.</p>
        <div className="theme-grid" role="radiogroup" aria-label="Theme">
          {Object.entries(THEMES).map(([k, t]) => (
            <button key={k} role="radio" aria-checked={cur === k} className={'swatch' + (cur === k ? ' on' : '')} onClick={() => pick(k)}>
              <span className="swatch-dot" style={{ background: t.hl }} aria-hidden="true" />{t.name}
            </button>
          ))}
        </div>
        <div className="theme-preview" aria-hidden="true">
          <div className="choice on"><span className="choice-dot" /><span className="row-text"><span className="row-title">Selected option</span><span className="row-sub">Looks like this</span></span></div>
          <div className="row"><span className="art art-empty"><Ic.Music size={20} /></span><span className="row-text"><span className="row-title current">Playing song</span><span className="row-sub"><Ic.Download size={13} className="dl-mark" />Downloaded</span></span></div>
          <span className="dl-bar"><span style={{ width: '60%' }} /></span>
        </div>
      </main>
    </>
  );
}

// The most space Cortex may use on the phone. Slider over fixed steps; far right = no limit.
function StorageLimit() {
  DL.useDownloads();
  const cur = Number(DL.getSetting('limitGB'));
  const idx = Math.max(0, DL.LIMIT_STEPS.indexOf(cur));
  const label = (g) => (g === 0 ? 'No limit' : `${g} GB`);
  const usedGB = DL.usedBytes() / 1024 ** 3;
  const pct = cur ? Math.min(100, (usedGB / cur) * 100) : 0;
  return (
    <div className="limit">
      <div className="limit-head"><span className="row-title">Storage limit</span><span className="limit-val">{label(DL.LIMIT_STEPS[idx])}</span></div>
      <input type="range" min="0" max={DL.LIMIT_STEPS.length - 1} step="1" value={idx} aria-label="Storage limit"
        onChange={(e) => DL.setSetting('limitGB', DL.LIMIT_STEPS[Number(e.target.value)])}
        onPointerUp={() => DL.limitChanged()} onKeyUp={() => DL.limitChanged()} />
      <span className="dl-bar"><span style={{ width: `${pct}%` }} /></span>
      <p className="muted small">{DL.downloaded('podcast').length ? `Music ${(DL.usedBytes(null, 'music') / 1024 ** 3).toFixed(1)} GB, podcasts ${(DL.usedBytes(null, 'podcast') / 1024 ** 3).toFixed(1)} GB. ` : ''}Using {usedGB < 1 ? `${Math.round(usedGB * 1024)} MB` : `${usedGB.toFixed(1)} GB`}{cur ? ` of ${cur} GB` : ''}. When it's full, songs kept from listening are removed first (oldest played); liked and hand-picked downloads stay, and automatic downloads pause.</p>
      {DL.status().limitHit && <p className="error small">Storage limit reached. Raise it to download more.</p>}
    </div>
  );
}

// Your servers: yours, a friend's, a podcast box... all merged into one library.
function Servers() {
  const [ver, setVer] = useState(0);
  const { data, error } = useLoad(() => api.servers(), [ver]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ server: '', username: '', password: '', name: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [menu, setMenu] = useState(null);
  const refresh = () => { loadCache.clear(); setVer((v) => v + 1); };
  const add = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const r = await api.addServer(form.server.trim(), form.username.trim(), form.password, form.name.trim());
      setForm({ server: '', username: '', password: '', name: '' });
      setAdding(false);
      P.toast(r.existed ? 'Already connected, login updated' : `Connected ${r.server.name}`);
      refresh(); P.loadMe().catch(() => {});
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const act = async (c, action) => {
    setMenu(null);
    try {
      if (action === 'remove') {
        if (!(await P.ask({ title: `Remove ${c.name}?`, message: 'Its songs leave your library here. Nothing is deleted on the server.', confirm: 'Remove', danger: true }))) return;
        await api.removeServer(c.id);
      } else if (action === 'rename') {
        const name = await P.ask({ title: 'Rename server', input: true, value: c.name, confirm: 'Save' });
        if (!name?.trim()) return;
        await api.serverAction(c.id, 'rename', { name: name.trim() });
      } else await api.serverAction(c.id, action);
      refresh(); P.loadMe().catch(() => {});
    } catch (x) { P.toast(x.message); }
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <section>
      <h2>Servers</h2>
      <p className="muted small">Songs from all servers that are on show up together. Same song on two servers: the top one plays.</p>
      {error && <Failed error={error} />}
      {!data && !error && <Skeleton rows={1} />}
      {data?.servers.map((c, i) => (
        <div key={c.id} className={'row server-row' + (c.enabled ? '' : ' dim')}>
          <span className="art art-empty"><Ic.Music size={20} /></span>
          <span className="row-text">
            <span className="row-title">{c.name}{i === 0 ? ' · main' : ''}</span>
            <span className="row-sub">{c.kind === 'jellyfin' ? 'Jellyfin' : 'Navidrome'} · {c.username} · {c.url.replace(/^https?:\/\//, '')}</span>
          </span>
          <button className="icon-btn muted" aria-label={`Options for ${c.name}`} onClick={() => setMenu(c)}><Ic.More size={20} /></button>
        </div>
      ))}
      {menu && (
        <div className="sheet-back" onClick={() => setMenu(null)}>
          <div className="sheet" role="dialog" aria-label={menu.name} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head"><span className="row-text"><span className="row-title">{menu.name}</span><span className="row-sub">{menu.url}</span></span></div>
            {data.servers[0]?.id !== menu.id && <button className="sheet-item" onClick={() => act(menu, 'first')}><Ic.Right />Make main (top) server</button>}
            <button className="sheet-item" onClick={() => act(menu, menu.enabled ? 'disable' : 'enable')}><Ic.Wifi />{menu.enabled ? 'Turn off for now' : 'Turn on'}</button>
            <button className="sheet-item" onClick={() => act(menu, 'rename')}><Ic.PlusQ />Rename</button>
            <button className="sheet-item" onClick={() => act(menu, 'remove')}><Ic.Close />Remove</button>
          </div>
        </div>
      )}
      {adding ? (
        <form className="login-form add-server" onSubmit={add}>
          <label>Server address<input value={form.server} onChange={set('server')} placeholder="http://friends-server:4533" inputMode="url" autoCapitalize="none" required /></label>
          <label>Username<input value={form.username} onChange={set('username')} autoCapitalize="none" autoComplete="off" required /></label>
          <label>Password<input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" required /></label>
          <label>Name (optional)<input value={form.name} onChange={set('name')} placeholder="Jonas’ server" /></label>
          {err && <p className="error" role="alert">{err}</p>}
          <div className="list-actions">
            <button className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
            <button type="button" className="btn outline" onClick={() => { setAdding(false); setErr(''); }}>Cancel</button>
          </div>
          <p className="muted small">Navidrome, Subsonic or Jellyfin. The password is used once to log in and isn’t stored.</p>
        </form>
      ) : <div className="list-actions"><button className="btn outline" onClick={() => setAdding(true)}><Ic.PlusQ size={18} />Add a server</button></div>}
    </section>
  );
}

function OfflineBanner() {
  const { offline } = P.usePlayer();
  if (!offline) return null;
  return <div className="offline" role="alert"><Ic.Wifi size={18} /><span>{offline}</span></div>;
}
