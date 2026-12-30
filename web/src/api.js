// Thin client for the Cortex server.
// Browser: same origin, session in an httpOnly cookie.
// Android app: the interface is bundled in the app (works offline), so requests go to the server's full address with a
// bearer token, and audio/cover URLs carry a media token (an <audio> tag can't send headers).
import { Capacitor } from '@capacitor/core';
import { step } from './report.js';
export class AuthError extends Error {}

export const IS_APP = Capacitor.isNativePlatform();
// The app's Cortex server: typed on the login screen (a build can preset one with VITE_DEFAULT_SERVER).
export const DEFAULT_SERVER = import.meta.env.VITE_DEFAULT_SERVER || '';
export const serverBase = () => (IS_APP ? (localStorage.getItem('server') || DEFAULT_SERVER) : '');
export const setServerBase = (u) => localStorage.setItem('server', String(u || '').trim().replace(/\/+$/, ''));
const appToken = () => localStorage.getItem('appToken') || '';
const mediaQ = () => (IS_APP && localStorage.getItem('mediaToken') ? `&mt=${localStorage.getItem('mediaToken')}` : '');
export function setAppLogin(r) {
  if (!IS_APP) return;
  if (r?.token) localStorage.setItem('appToken', r.token); else localStorage.removeItem('appToken');
  if (r?.mediaToken) localStorage.setItem('mediaToken', r.mediaToken); else localStorage.removeItem('mediaToken');
}

// Server reachability: the player shows a banner while the server or Navidrome can't be reached.
let netListener = () => {};
// the server said "not logged in" (e.g. a fresh install that opened offline): the app shows the login screen
let authListener = () => {};
export const setAuthListener = (f) => { authListener = f; };
export const setNetListener = (f) => { netListener = f; };

async function req(path, opts = {}) {
  let res;
  try {
    const headers = {};
    if (opts.body) headers['content-type'] = 'application/json';
    if (IS_APP && appToken()) headers.authorization = `Bearer ${appToken()}`;
    // never hang: with a VPN on but no internet a request can wait forever (grey screen on start)
    res = await fetch(serverBase() + path, {
      credentials: IS_APP ? 'omit' : 'same-origin',
      signal: AbortSignal.timeout(opts.timeout || 20000),
      ...opts,
      headers,
    });
  } catch (e) {
    // slow is not offline: a timed-out request (phone busy downloading songs, weak signal) only fails this request;
    // the offline banner is for real connection errors
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      step('server_slow');
      // one quick check: if even that fails, we really are offline (e.g. a VPN on, no internet)
      const headers2 = IS_APP && appToken() ? { authorization: `Bearer ${appToken()}` } : undefined;
      fetch(serverBase() + '/api/me', { credentials: IS_APP ? 'omit' : 'same-origin', headers: headers2, signal: AbortSignal.timeout(6000) })
        .then(() => netListener(true))
        .catch(() => netListener(false, 'Can’t reach the server. Check your connection or VPN.'));
      throw new Error('The server is slow right now. Try again.');
    }
    step('server_unreachable');
    netListener(false, 'Can’t reach the server. Check your connection or VPN.');
    throw new Error('Can’t reach the server');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) step('server_status', res.status);
  if (res.status === 503 || res.status === 502 || res.status === 504) {
    netListener(false, data?.error || 'The music server isn’t responding.');
    throw new Error(data?.error || 'The music server isn’t responding');
  }
  netListener(true);
  if (res.status === 401) {
    if (!path.startsWith('/api/login')) authListener();
    throw new AuthError(data?.error || 'Not logged in');
  }
  if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
  return data;
}

const post = (path, obj) => req(path, { method: 'POST', body: JSON.stringify(obj) });
// the same logged-in request, for modules that need their own endpoints
export const request = (path, opts = {}) => req(path, opts);
const slim = (s) => ({ id: s.id, artistId: s.artistId, artist: s.artist, genre: s.genre, albumId: s.albumId, starred: s.starred });

export const api = {
  loginInfo: () => req('/api/login-info'),
  login: (username, password, server) => post('/api/login', { username, password, server, app: IS_APP }).then((r) => { setAppLogin(r); step('login_ok'); return r; }, (e) => { step('login_failed'); throw e; }),
  servers: () => req('/api/servers'),
  addServer: (server, username, password, name) => post('/api/servers', { server, username, password, name }),
  serverAction: (id, action, body = {}) => post(`/api/servers/${id}/${action}`, body),
  removeServer: (id) => req(`/api/servers/${id}`, { method: 'DELETE' }),
  lyrics: (id) => req(`/api/lyrics/${encodeURIComponent(id)}`),
  podcasts: () => req('/api/podcasts'),
  mixes: () => req('/api/mixes'),
  themeMix: (id) => req(`/api/mix?theme=${encodeURIComponent(id)}`),
  history: (offset = 0, limit = 50) => req(`/api/history?offset=${offset}&limit=${limit}`),
  wrapped: (year) => req(`/api/wrapped${year ? `?year=${year}` : ''}`),
  podcast: (id) => req(`/api/podcasts/${encodeURIComponent(id)}`),
  podcastProgress: (id, position, duration, done) => post('/api/podcast-progress', { id, position, duration, done }).catch(() => {}),
  logout: () => post('/api/logout', {}).finally(() => { setAppLogin(null); step('logged_out'); }),
  me: () => req('/api/me'),
  savePrefs: (p) => post('/api/prefs', p),
  home: () => req('/api/home'),
  search: (q, songOffset = 0, songCount = 8) =>
    req(`/api/search?q=${encodeURIComponent(q)}&songOffset=${songOffset}&songCount=${songCount}`),
  list: (kind, id) => req(kind === 'liked' ? '/api/liked' : `/api/${kind}/${encodeURIComponent(id)}`),
  mix: () => req('/api/mix'),
  radio: (seed, exclude) => req(`/api/radio?seed=${encodeURIComponent(seed)}&exclude=${exclude.map(encodeURIComponent).join(',')}`),
  suggested: (fresh) => req('/api/suggested' + (fresh ? '?fresh=1' : '')),
  playlists: () => req('/api/playlists'),
  createPlaylist: (name, songIds = []) => post('/api/playlists', { name, songIds }),
  addToPlaylist: (id, songIds) => post(`/api/playlists/${encodeURIComponent(id)}/add`, { songIds }),
  removeFromPlaylist: (id, index) => post(`/api/playlists/${encodeURIComponent(id)}/remove`, { index }),
  renamePlaylist: (id, name) => post(`/api/playlists/${encodeURIComponent(id)}/rename`, { name }),
  deletePlaylist: (id) => req(`/api/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  feedback: (song, value) => post('/api/feedback', { song: slim(song), value }),
  play: (song, event, context) => post('/api/play', { song: slim(song), event, context }).catch(() => {}),
};

export const cover = (id, size = 150) => (id ? `${serverBase()}/rest/getCoverArt?id=${encodeURIComponent(id)}&size=${size}${mediaQ()}` : '');
// Data saver. High = the original file. Medium/Low = Navidrome transcodes to Opus on the fly.
export const QUALITIES = {
  high: { label: 'High', note: 'Original files (best, most data)', params: '' },
  medium: { label: 'Medium', note: 'Opus 160 kbps (sounds near identical, about half the data)', params: '&maxBitRate=160&format=opus' },
  low: { label: 'Low', note: 'Opus 96 kbps (good enough, about a third of the data)', params: '&maxBitRate=96&format=opus' },
};
export const streamUrl = (id, quality = 'high', offset = 0) =>
  `${serverBase()}/rest/stream?id=${encodeURIComponent(id)}${(QUALITIES[quality] || QUALITIES.high).params}${offset ? `&timeOffset=${Math.floor(offset)}` : ''}${mediaQ()}`;

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
