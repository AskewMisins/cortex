// Player + feedback store. One <audio> element, a queue, radio refill, like/dislike,
// shuffle/repeat, quality (data saver) and preloading of the next song.
import { useSyncExternalStore } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { api, cover, streamUrl, QUALITIES, setNetListener } from './api.js';
import * as DL from './downloads.js';
import * as R from './report.js';

// Two audio "decks" so the next song can fade in while this one fades out (crossfade). `audio` is the live deck;
// events from the other deck are ignored (see on()).
const deckA = new Audio();
const deckB = new Audio();
deckA.preload = deckB.preload = 'auto';
let audio = deckA;
const otherDeck = () => (audio === deckA ? deckB : deckA);
function on(ev, fn) { for (const d of [deckA, deckB]) d.addEventListener(ev, (e) => { if (d === audio) fn(e); }); }

// ---------- sound settings: crossfade, volume levelling ----------
export const CROSSFADES = [0, 2, 4, 6, 8, 12];
const getSound = (k, def) => localStorage.getItem('snd:' + k) ?? def;
let gainNow = 1; // levelling factor for the live song (<= 1: loud masters are turned down, nothing is boosted)
const levelFor = (s) => (getSound('level', '1') === '1' && Number.isFinite(s?.gain) ? Math.min(1, Math.pow(10, s.gain / 20)) : 1);

let state = {
  queue: [],        // songs
  index: -1,
  playing: false,
  position: 0,      // seconds into the song (includes `offset` for transcoded streams)
  duration: 0,
  context: '',      // e.g. 'radio', 'playlist:ID', 'liked', 'mix'
  loadingRadio: false,
  buffering: false,
  shuffle: false,
  repeat: 'off',    // 'off' | 'all' (repeat the queue) | 'one' (repeat this song)
  quality: localStorage.getItem('quality') || 'high',
  rate: Number(localStorage.getItem('podRate')) || 1, // podcast playback speed
  musicRate: 1, // song speed from the ⋮ menu (practising, slowed/sped up); back to normal when the app restarts
  offline: '',      // '' or a message about the server being unreachable
  liked: new Set(),
  disliked: new Set(),
  toast: '',
  dialog: null,     // {title, message, input, value, confirm, danger, resolve}
  addTo: null,      // song being added to a playlist
};
if (!QUALITIES[state.quality]) state.quality = 'high';

// Song ids became "<server>~<id>" with multi-server (v2): drop anything kept on the phone from before.
if (localStorage.getItem('dataVersion') !== '2') {
  Object.keys(localStorage).filter((k) => k.startsWith('c:') || k === 'resume').forEach((k) => localStorage.removeItem(k));
  localStorage.setItem('dataVersion', '2');
}

// ---------- resume: remember the queue and the spot in the song across app closes ----------
const RESUME_KEY = 'resume';
let resumeAt = null;
let restoredStation = null; // set while a restored song hasn't been loaded into <audio> yet
try {
  const r = JSON.parse(localStorage.getItem(RESUME_KEY));
  if (r?.queue?.length && r.index >= 0 && r.index < r.queue.length) {
    Object.assign(state, { queue: r.queue, index: r.index, position: r.position || 0, duration: r.queue[r.index].duration || 0,
      context: r.context || '', shuffle: !!r.shuffle, repeat: r.repeat || 'off' });
    resumeAt = r.position || 0;
    restoredStation = r.station || null;
  }
} catch { /* ignore */ }
let savedAt = 0;
function persist(force) {
  if (!force && Date.now() - savedAt < 5000) return;
  savedAt = Date.now();
  if (state.index < 0) { localStorage.removeItem(RESUME_KEY); return; }
  const from = Math.max(0, state.index - 20);
  const slim = (x) => ({ id: x.id, title: x.title, artist: x.artist, artistId: x.artistId, album: x.album, albumId: x.albumId,
    duration: x.duration, genre: x.genre, cover: x.cover, starred: x.starred, ...(x._queued ? { _queued: true } : {}) });
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify({
      queue: state.queue.slice(from, state.index + 80).map(slim), index: state.index - from,
      position: Math.floor(state.position), context: state.context, shuffle: state.shuffle, repeat: state.repeat,
      station: stationSeed ? slim(stationSeed) : null,
    }));
  } catch { /* storage full */ }
}
export const clearResume = () => localStorage.removeItem(RESUME_KEY);
// save the spot right now (before the app restarts into an update)
export const saveNow = () => { if (!audio.paused) userPause(); persist(true); };
// Load the restored song into the player at the saved spot (on first play/seek).
function wakeResume() {
  if (resumeAt == null) return false;
  const s = state.queue[state.index];
  const at = resumeAt;
  resumeAt = null;
  if (!s) return false;
  setSource(s, at);
  // podcast: keep saving progress after an app restart (this flag was missing, so progress stopped being saved)
  tracked = { id: s.id, counted: false, song: s, podcast: isPodcast() };
  return true;
}
const subs = new Set();
const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
export const usePlayer = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => state);
export const getState = () => state;

let toastTimer;
export function toast(msg) {
  clearTimeout(toastTimer);
  set({ toast: msg });
  toastTimer = setTimeout(() => set({ toast: '' }), 2200);
}

// In-app dialogs (no browser prompt/confirm: those can come up white).
export function ask(opts) {
  return new Promise((resolve) => set({ dialog: { confirm: 'OK', ...opts, resolve } }));
}
export function closeDialog(result) {
  const d = state.dialog;
  set({ dialog: null });
  d?.resolve(result);
}
export const pickPlaylist = (song) => set({ addTo: song });
export const openSleep = () => set({ sleepOpen: true });
export const closeSleep = () => set({ sleepOpen: false });
// Download chooser (quality) for one song or a whole list: { songs, label }
export const pickDownload = (songs, label) => set({ dlPick: { songs, label } });
export const closePickDownload = () => set({ dlPick: null });
export const closePickPlaylist = () => set({ addTo: null });

// ---------- server reachability ----------
let pingTimer = null;
setNetListener((ok, msg) => {
  if (ok) {
    if (state.offline) { set({ offline: '' }); clearInterval(pingTimer); pingTimer = null; }
    return;
  }
  set({ offline: msg });
  if (!pingTimer) pingTimer = setInterval(() => api.me().catch(() => {}), 15000);
});

// ---------- quality ----------
export function setQuality(q) {
  if (!QUALITIES[q]) return;
  localStorage.setItem('quality', q);
  set({ quality: q });
  api.savePrefs({ quality: q }).catch(() => {}); // kept on the server too, so it survives the phone clearing storage
  clearPrefetch();
  schedulePrefetch();
}

// ---------- preloading the next song ----------
// The next song is downloaded in full while the current one plays, so it starts instantly.
const cache = new Map(); // key `${id}|${quality}` -> objectURL
let prefetching = null;   // {key, ctrl}
const key = (id) => `${id}|${state.quality}`;

function clearPrefetch(keep = []) {
  for (const [k, url] of cache) if (!keep.includes(k)) { URL.revokeObjectURL(url); cache.delete(k); }
  if (prefetching && !keep.includes(prefetching.key)) { prefetching.ctrl.abort(); prefetching = null; }
}

let prefetchTimer;
function schedulePrefetch() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(prefetchNext, 3000); // let the current song get going first
}

async function prefetchNext() {
  const cur = current();
  let nxt = nextIndex() >= 0 ? state.queue[nextIndex()] : null;
  const keep = [cur && key(cur.id), nxt && key(nxt.id)].filter(Boolean);
  clearPrefetch(keep);
  // warm the browser cache with the next cover (small + full-player size) so it shows instantly
  if (nxt?.cover && !state.offline) for (const sz of [150, 600]) { const im = new Image(); im.src = cover(nxt.cover, sz); }
  // The playing song first when it's a converted (Medium/Low) stream: those can't jump back inside the stream, so
  // restarting or seeking used to convert it again from scratch (slow on bad Wi-Fi). With a copy, it's instant.
  const keepCurrent = cur && srcKind === 'stream' && state.quality !== 'high' && !cur.local && !DL.isDownloaded(cur.id) && !cache.has(key(cur.id));
  if (keepCurrent) nxt = cur;
  if (nxt && nxt !== cur && (nxt.local || DL.isDownloaded(nxt.id) || cache.has(key(nxt.id)))) prepareNextDeck(nxt);
  if (!nxt || nxt.local || DL.isDownloaded(nxt.id) || cache.has(key(nxt.id)) || prefetching?.key === key(nxt.id) || state.offline) return;
  const k = key(nxt.id);
  const ctrl = new AbortController();
  prefetching = { key: k, ctrl };
  try {
    const res = await fetch(streamUrl(nxt.id, state.quality), { signal: ctrl.signal, credentials: 'same-origin' });
    if (!res.ok) throw new Error();
    const blob = await res.blob();
    if (prefetching?.key === k) { cache.set(k, URL.createObjectURL(blob)); if (!keepCurrent) prepareNextDeck(nxt); }
  } catch { /* fine: it streams normally instead */ }
  if (prefetching?.key === k) prefetching = null;
  if (keepCurrent && cache.has(k)) schedulePrefetch(); // now the next song
}

// ---------- play tracking ----------
let tracked = { id: null, counted: false, song: null };
function finishTracking() {
  if (tracked.song && !tracked.counted) api.play(tracked.song, 'skip', state.context);
  tracked = { id: null, counted: false, song: null };
}

const current = () => state.queue[state.index];
function nextIndex() {
  if (state.index + 1 < state.queue.length) return state.index + 1;
  if (state.repeat === 'all' && state.queue.length) return 0;
  return -1;
}

// Transcoded streams can't be range-seeked, so seeking restarts them at an offset.
let offset = 0;
let srcKind = 'stream'; // 'blob' | 'stream'

// Jumping to a spot right after setting a new source is often ignored on Android (nothing loaded yet), which made
// resumed songs/podcasts start from 0. Remember the spot and apply it once the deck knows the song's length.
function seekWhenReady(el, at) {
  if (!at) { el._seekTo = 0; return; }
  if (el.readyState >= 1) { try { el.currentTime = at; } catch { /* ignore */ } el._seekTo = 0; return; }
  el._seekTo = at;
}
for (const d of [deckA, deckB]) {
  const apply = () => { if (d._seekTo) { const t = d._seekTo; d._seekTo = 0; try { d.currentTime = t; } catch { /* ignore */ } } };
  d.addEventListener('loadedmetadata', apply);
  d.addEventListener('canplay', apply);
}

function setSource(s, at = 0, el = audio) {
  const audio = el; // eslint-disable-line no-shadow
  // downloaded (or a music file on the phone): play from the phone
  const local = s.local ? DL.fileSrc(s.local) : DL.localSrc(s.id);
  if (local) { srcKind = 'local'; offset = 0; audio.src = local; seekWhenReady(audio, at); DL.markPlayed(s.id); return; }
  const cached = cache.get(key(s.id));
  if (cached) { srcKind = 'blob'; offset = 0; audio.src = cached; seekWhenReady(audio, at); return; }
  srcKind = 'stream';
  const seekable = state.quality === 'high';
  offset = seekable ? 0 : at;
  audio.src = streamUrl(s.id, state.quality, seekable ? 0 : at);
  seekWhenReady(audio, seekable ? at : 0);
}

function load(i, autoplay = true, at = 0, fade = 0) {
  resumeAt = null;
  finishTracking();
  saveEpisode();
  const s = state.queue[i];
  if (!s) { stopFade(); audio.pause(); set({ index: -1, playing: false }); return; }
  R.step('song_started');
  // gapless: the next song may already be loaded in the other deck -> just start that one
  const ready = !at && readyDeck && readyDeck.id === s.id && readyDeck.el !== audio ? readyDeck : null;
  readyDeck = null;
  const old = audio;
  if (fade || ready) audio = ready ? ready.el : otherDeck();
  if (!fade) { stopFade(); if (old !== audio) old.pause(); }
  set({ index: i, position: at, duration: s.duration || 0, buffering: true });
  if (ready) { srcKind = ready.kind; offset = 0; if (audio.currentTime) audio.currentTime = 0; if (ready.kind === 'local') DL.markPlayed(s.id); }
  else setSource(s, at);
  audio.playbackRate = isPodcast() ? state.rate : state.musicRate;
  gainNow = isPodcast() ? 1 : levelFor(s);
  audio.volume = fade ? 0 : gainNow * sleepVol;
  if (fade) startFade(old, audio, fade);
  if (autoplay) audio.play().catch(() => set({ playing: false }));
  tracked = { id: s.id, counted: false, song: s, podcast: isPodcast() };
  api.play(s, 'start', state.context);
  mediaSession(s);
  maybeRefill();
  schedulePrefetch();
  persist(true);
}

// ---------- gapless ----------
// The next song (preloaded copy or download) waits, loaded and paused, in the other deck.
let readyDeck = null; // { id, el, kind }
function prepareNextDeck(s) {
  if (!s || getSound('gapless', '1') !== '1' || fadeTimer) return;
  const el = otherDeck();
  const src = s.local ? DL.fileSrc(s.local) : DL.localSrc(s.id) || cache.get(key(s.id));
  if (!src) return;
  if (readyDeck?.id === s.id && readyDeck.el === el) return;
  el.src = src;
  el.preload = 'auto';
  el.load();
  readyDeck = { id: s.id, el, kind: s.local || DL.localSrc(s.id) ? 'local' : 'blob' };
}

// ---------- crossfade ----------
let fadeTimer = null;
let fadingOut = null;
function startFade(oldDeck, newDeck, sec) {
  stopFade();
  fadingOut = oldDeck;
  const from = oldDeck.volume;
  const t0 = performance.now();
  fadeTimer = setInterval(() => {
    const p = Math.min(1, (performance.now() - t0) / (sec * 1000));
    oldDeck.volume = Math.max(0, from * (1 - p));
    newDeck.volume = Math.min(1, gainNow * sleepVol * p);
    if (p >= 1) stopFade();
  }, 80);
}
function stopFade() {
  if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
  if (fadingOut) {
    fadingOut.pause();
    fadingOut.removeAttribute('src');
    fadingOut.load();
    fadingOut = null;
    audio.volume = gainNow * sleepVol;
  }
}
// Called on every timeupdate: start the next song early when crossfade is on.
function maybeCrossfade(t, d) {
  const cf = Number(getSound('crossfade', '0'));
  // screen off: Android throttles timers, so a fade would leave the next song silent -> plain song change instead
  if (!cf || fadeTimer || document.hidden || isPodcast() || state.repeat === 'one' || sleep.endOfSong || !d || d < cf * 3) return;
  if (t < d - cf) return;
  const ni = nextIndex();
  if (ni < 0) return;
  load(ni, true, 0, cf);
}
export const getSoundSetting = getSound;
export function setSoundSetting(k, v) {
  localStorage.setItem('snd:' + k, String(v));
  if (k === 'level') { const s = current(); gainNow = isPodcast() ? 1 : levelFor(s); if (!fadeTimer) audio.volume = gainNow * sleepVol; }
  set({ soundVer: (state.soundVer || 0) + 1 });
}

// ---------- sleep timer ----------
// { at: timestamp } or { endOfSong: true }; at the end the music fades out over 8 s and pauses.
let sleep = {};
let sleepVol = 1;
let sleepTick = null;
export function setSleep(minutes) {
  clearInterval(sleepTick); sleepTick = null;
  sleepVol = 1;
  if (!fadeTimer) audio.volume = gainNow;
  if (minutes === 0) { sleep = {}; set({ sleep: null }); toast('Sleep timer off'); return; }
  sleep = minutes === 'end' ? { endOfSong: true } : { at: Date.now() + minutes * 60_000 };
  set({ sleep: { ...sleep } });
  toast(minutes === 'end' ? 'Stops after this song' : `Stops in ${minutes} min`);
  if (sleep.at) sleepTick = setInterval(sleepCheck, 1000);
}
function sleepCheck() {
  if (!sleep.at) return;
  const left = sleep.at - Date.now();
  if (left <= 0) { sleepStop(); return; }
  if (left < 8000) { sleepVol = left / 8000; if (!fadeTimer) audio.volume = gainNow * sleepVol; }
}
function sleepStop() {
  clearInterval(sleepTick); sleepTick = null;
  sleep = {};
  set({ sleep: null });
  stopFade();
  userPause();
  sleepVol = 1;
  audio.volume = gainNow;
}

// ---------- podcasts ----------
export const isPodcast = () => String(state.context || '').startsWith('podcast');
// Play episodes (newest first as listed) from `i`, starting where the user stopped last time.
export function playEpisodes(episodes, i, showId) {
  const local = (e) => { const v = localStorage.getItem('ep:' + e.id); return v == null ? null : Number(v); };
  episodes = episodes.map((e) => { const l = local(e); return l == null ? e : { ...e, position: l, done: l === 0 && e.done }; });
  const ep = episodes[i];
  set({ queue: episodes.slice(i), context: `podcast:${showId}`, shuffle: false, repeat: 'off' });
  unshuffled = null;
  load(0, true, ep && !ep.done && ep.position > 5 ? Math.max(0, ep.position - 3) : 0);
}
const RATES = [1, 1.25, 1.5, 1.75, 2, 0.8];
// song speed (music only; pitch stays the same)
export const MUSIC_RATES = [0.5, 0.75, 0.85, 1, 1.1, 1.25, 1.5];
export function setMusicRate(r) {
  set({ musicRate: r });
  if (!isPodcast()) { audio.preservesPitch = true; audio.playbackRate = r; }
  toast(r === 1 ? 'Normal speed' : `Speed ${r}×`);
}
export const openSpeed = () => set({ speedOpen: true });
export const closeSpeed = () => set({ speedOpen: false });
export function cycleRate() {
  const r = RATES[(RATES.indexOf(state.rate) + 1) % RATES.length] || 1;
  localStorage.setItem('podRate', String(r));
  set({ rate: r });
  if (isPodcast()) audio.playbackRate = r;
}
export const skipBy = (sec) => seek(Math.max(0, Math.min((state.duration || Infinity) - 1, state.position + sec)));
let epSavedAt = 0;
function saveEpisode(force = true, done) {
  const s = tracked.song; // the episode that was playing (context may already have switched)
  if (!s || !tracked.podcast || !state.position) return;
  if (!force && Date.now() - epSavedAt < 15000) return;
  epSavedAt = Date.now();
  // also kept on the phone, so downloaded episodes resume offline
  try { localStorage.setItem('ep:' + s.id, done ? '0' : String(Math.floor(state.position))); } catch { /* full */ }
  api.podcastProgress(s.id, Math.floor(state.position), state.duration || s.duration || null, done);
}

// ---------- public actions ----------
// Tap a song anywhere: play it now, then radio.
// The song a radio was started from: every refill asks for more like THIS one, so the radio can't drift
// (refilling from the last queued song went hardstyle -> electronic -> pop/rap).
let stationSeed = restoredStation;
export function playSong(song, context = 'radio') {
  stationSeed = context === 'radio' ? song : null;
  set({ queue: [song], context, shuffle: false, repeat: state.repeat === 'one' ? 'off' : state.repeat });
  unshuffled = null;
  load(0);
}

// Play a list (playlist, liked, mix, album) starting at `start`; radio follows when it runs out.
let unshuffled = null; // the upcoming order before shuffle was turned on
export function playList(songs, start = 0, context = '', { shuffle = false } = {}) {
  let list = songs.filter((s) => !state.disliked.has(s.id));
  if (!list.length) return toast('Nothing to play');
  const first = songs[start] && !state.disliked.has(songs[start].id) ? songs[start] : list[0];
  const ordered = list.slice(list.indexOf(first));
  if (shuffle) {
    unshuffled = ordered.slice(1);
    list = [first, ...shuffled(list.filter((s) => s !== first))];
  } else {
    unshuffled = null;
    list = ordered;
  }
  stationSeed = null;
  set({ queue: list, context, shuffle });
  load(0);
}

export function toggleShuffle() {
  const head = state.queue.slice(0, state.index + 1);
  const rest = state.queue.slice(state.index + 1);
  if (!state.shuffle) {
    unshuffled = rest;
    set({ queue: [...head, ...shuffled(rest)], shuffle: true });
    toast('Shuffle on');
  } else {
    const inRest = new Set(rest);
    const back = (unshuffled || []).filter((s) => inRest.has(s));
    const extra = rest.filter((s) => !back.includes(s));
    unshuffled = null;
    set({ queue: [...head, ...back, ...extra], shuffle: false });
    toast('Shuffle off');
  }
  schedulePrefetch();
}

export function cycleRepeat() {
  const nextMode = { off: 'all', all: 'one', one: 'off' }[state.repeat];
  set({ repeat: nextMode });
  toast(nextMode === 'all' ? 'Repeat queue' : nextMode === 'one' ? 'Repeat this song' : 'Repeat off');
  schedulePrefetch();
}

export function playNext(song) {
  if (state.index < 0) return playSong(song);
  const q = [...state.queue];
  q.splice(state.index + 1, 0, song);
  set({ queue: q });
  toast('Plays next');
  schedulePrefetch();
}

export function addToQueue(song) {
  if (state.index < 0) return playSong(song);
  // before the radio part: right after the songs the user queued themselves
  const q = [...state.queue];
  let at = state.index + 1;
  while (at < q.length && q[at]._queued) at++;
  q.splice(at, 0, { ...song, _queued: true });
  set({ queue: q });
  toast('Added to queue');
  schedulePrefetch();
}

// Move a song in the queue (absolute indexes). The playing song keeps playing.
export function moveQueue(from, to) {
  if (from === to || from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length) return;
  const q = [...state.queue];
  const [item] = q.splice(from, 1);
  q.splice(to, 0, item);
  let index = state.index;
  if (from === index) index = to;
  else if (from < index && to >= index) index--;
  else if (from > index && to <= index) index++;
  set({ queue: q, index });
  schedulePrefetch();
}

export function removeFromQueue(i) {
  if (i < 0 || i >= state.queue.length) return;
  if (i === state.index) return next();
  const q = [...state.queue];
  q.splice(i, 1);
  set({ queue: q, index: i < state.index ? state.index - 1 : state.index });
  schedulePrefetch();
}

// Pauses the user makes (button, notification, headphones) vs. Android pausing us for another app's sound.
let userPaused = false;
const userPause = () => { R.step('paused'); userPaused = true; CortexMedia?.cancelResume().catch(() => {}); stopFade(); audio.pause(); };
export const toggle = () => {
  if (state.index < 0) return;
  if (!audio.paused) { userPause(); return; }
  R.step('resumed');
  userPaused = false;
  CortexMedia?.cancelResume().catch(() => {});
  if (wakeResume()) { audio.play().catch(() => {}); schedulePrefetch(); return; }
  audio.play().catch(() => {});
};
export const next = (auto) => {
  if (auto !== true) R.step('next');
  const n = nextIndex();
  if (n >= 0) load(n);
  else { audio.pause(); maybeRefill(true).then(() => { if (state.index + 1 < state.queue.length) load(state.index + 1); }); }
};
export const prev = () => {
  R.step('previous');
  if (state.position > 4 || state.index <= 0) return seek(0);
  load(state.index - 1);
};
// Swipe right on the cover: always the previous song (the ⏮ button restarts the song first if 4 s+ in).
export const prevTrack = () => { if (state.index > 0) load(state.index - 1); else seek(0); };
export const jump = (i) => load(i);
export const seek = (sec) => {
  const s = current();
  if (!s || !isFinite(sec)) return;
  if (resumeAt != null) { resumeAt = sec; set({ position: sec }); persist(true); return; }
  if (srcKind === 'blob' || srcKind === 'local' || state.quality === 'high') { audio.currentTime = sec; set({ position: sec }); persist(true); return; }
  const wasPlaying = !audio.paused;
  persist(true);
  setSource(s, sec);
  set({ position: sec });
  persist(true);
  if (wasPlaying) audio.play().catch(() => {});
};

// ---------- like / dislike ----------
// for "Report a problem": what the Cortex server says it is, and private words the report must never show
let meName = '';
let serverVersion = '';
export const reportServerVersion = () => serverVersion;
R.setKnown(() => {
  const k = [meName];
  for (const s of state.queue.slice(Math.max(0, state.index - 100), state.index + 100)) k.push(s.title, s.artist, s.album);
  for (const d of DL.downloaded().slice(0, 300)) k.push(d.song?.title, d.song?.artist, d.song?.album);
  return k;
});
export async function loadMe() {
  const me = await api.me();
  meName = me.username || '';
  serverVersion = me.version || '';
  set({ liked: new Set(me.liked), disliked: new Set(me.disliked), features: me.features || [] });
  const q = me.prefs?.quality;
  if (q && QUALITIES[q] && q !== state.quality) { localStorage.setItem('quality', q); set({ quality: q }); clearPrefetch(); }
  else if (!q && state.quality !== 'high') api.savePrefs({ quality: state.quality }).catch(() => {});
  if (me.coverToken) { coverAuth = `&u=${encodeURIComponent(me.username)}&ct=${me.coverToken}`; const c = current(); if (c) mediaSession(c); }
  return me;
}

export async function like(song) {
  const liked = new Set(state.liked);
  const disliked = new Set(state.disliked);
  const wasLiked = liked.has(song.id);
  if (wasLiked) liked.delete(song.id); else { liked.add(song.id); disliked.delete(song.id); }
  set({ liked, disliked });
  try {
    await api.feedback(song, wasLiked ? 0 : 1);
    toast(wasLiked ? 'Removed from Liked Songs' : 'Added to Liked Songs');
    DL.likedChanged(song, !wasLiked);
  } catch (e) { toast(e.message); }
}

export async function dislike(song) {
  const liked = new Set(state.liked);
  const disliked = new Set(state.disliked);
  const was = disliked.has(song.id);
  if (was) disliked.delete(song.id); else { disliked.add(song.id); liked.delete(song.id); }
  set({ liked, disliked });
  if (!was) {
    // drop it from the rest of the queue, and skip it if it's playing
    const cur = current();
    const q = state.queue.filter((s, i) => i <= state.index || s.id !== song.id);
    set({ queue: q });
    if (cur && cur.id === song.id) next();
  }
  try {
    await api.feedback({ ...song, starred: true }, was ? 0 : -1); // starred:true = server also unstars it
    toast(was ? 'Dislike removed' : 'Won’t play this again');
  } catch (e) { toast(e.message); }
}

// ---------- radio refill ----------
async function maybeRefill(force = false) {
  if (state.loadingRadio || state.repeat === 'all' || isPodcast()) return; // podcasts: no radio after an episode
  if (!force && state.index < state.queue.length - 3) return;
  const seed = (state.context === 'radio' && stationSeed) || state.queue[state.queue.length - 1] || current();
  if (!seed) return;
  if (state.offline) { // no server: keep going with what's on the phone
    const have = new Set(state.queue.map((s) => s.id));
    const add = shuffled(DL.downloaded().map((d) => d.song).filter((s) => !have.has(s.id) && !state.disliked.has(s.id))).slice(0, 25);
    if (add.length) set({ queue: [...state.queue, ...add] });
    return;
  }
  set({ loadingRadio: true });
  // a mix that runs out continues with MORE OF THE SAME MIX (radio from the last song drifted out of e.g. Chill)
  const ctxNow = String(state.context || '');
  if (ctxNow === 'mix' || ctxNow.startsWith('mix:')) {
    try {
      const r = ctxNow === 'mix' ? await api.mix() : await api.themeMix(ctxNow.slice(4));
      const have = new Set(state.queue.map((x) => x.id));
      const add = (r.songs || []).filter((x) => !have.has(x.id) && !state.disliked.has(x.id));
      if (add.length) { set({ queue: [...state.queue, ...add] }); schedulePrefetch(); }
    } catch { /* try again on next track */ }
    set({ loadingRadio: false });
    return;
  }
  try {
    const exclude = state.queue.slice(-200).map((s) => s.id);
    const { songs } = await api.radio(seed.id, exclude);
    const have = new Set(state.queue.map((s) => s.id));
    const add = songs.filter((s) => !have.has(s.id) && !state.disliked.has(s.id));
    set({ queue: [...state.queue, ...add] });
    R.step('radio_added', add.length);
    schedulePrefetch();
  } catch { R.step('radio_failed'); /* try again on next track */ }
  set({ loadingRadio: false });
}

// ---------- audio events ----------
const playbackState = (v) => { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = v; };
on('play', () => { userPaused = false; set({ playing: true }); playbackState('playing'); nativeUpdate(); });
on('pause', () => {
  set({ playing: false }); playbackState('paused'); persist(true); nativeUpdate(); saveEpisode(true);
  // Not the user's pause, not the end, not a song change (those resume within a moment): another app took the sound.
  if (CortexMedia && !userPaused) {
    setTimeout(() => {
      if (audio.paused && !userPaused && !audio.ended && !audio.error && state.index >= 0) CortexMedia.watchResume().catch(() => {});
    }, 1500);
  }
});
on('seeked', () => nativeUpdate());
document.addEventListener('visibilitychange', () => { if (document.hidden) { stopFade(); persist(true); } });
// safety net: the song being faded out reached its end -> finish the fade (new song at full volume)
for (const d of [deckA, deckB]) d.addEventListener('ended', () => { if (d === fadingOut) stopFade(); });
window.addEventListener('pagehide', () => persist(true));
let stallAt = 0;
on('waiting', () => { stallAt = Date.now(); set({ buffering: true }); });
on('playing', () => {
  if (stallAt && Date.now() - stallAt > 1500) R.step('stream_stalled', (Date.now() - stallAt) / 1000);
  stallAt = 0; errors = 0; set({ buffering: false });
});
on('ended', () => {
  R.step('song_ended');
  if (sleep.endOfSong) { if (tracked.song && !tracked.counted) { tracked.counted = true; api.play(tracked.song, 'play', state.context); } sleepStop(); return; }
  if (isPodcast()) { set({ position: state.duration || state.position }); saveEpisode(true, true); }
  if (tracked.song && !tracked.counted) { tracked.counted = true; api.play(tracked.song, 'play', state.context); }
  if (state.repeat === 'one') {
    tracked = { id: current()?.id, counted: false, song: current() };
    seek(0);
    audio.play().catch(() => {});
    return;
  }
  next(true); // the song ended by itself: not a skip
});
on('loadedmetadata', () => {
  const d = (srcKind === 'blob' || srcKind === 'local' || state.quality === 'high') && isFinite(audio.duration) ? audio.duration : 0;
  set({ duration: d || current()?.duration || state.duration });
  nativeUpdate();
});
on('timeupdate', () => {
  const t = offset + audio.currentTime;
  if (Math.abs(t - state.position) >= 0.5) set({ position: t });
  maybeCrossfade(t, state.duration);
  persist();
  saveEpisode(false);
  const d = state.duration;
  if (tracked.song && !tracked.kept && d && t >= d * 0.75 && !tracked.song.local && !isPodcast()) { tracked.kept = true; DL.playedMost(tracked.song); }
  if (tracked.song && !tracked.counted && (t >= 30 || (d && t >= d / 2))) {
    tracked.counted = true;
    api.play(tracked.song, 'play', state.context);
  }
  if ('mediaSession' in navigator && d && isFinite(d)) {
    try { navigator.mediaSession.setPositionState({ duration: d, position: Math.min(t, d), playbackRate: 1 }); } catch { /* ignore */ }
  }
});
let errors = 0;
on('error', () => {
  if (state.index < 0 || !audio.src) return;
  R.step('stream_failed');
  if (state.offline) {
    // no server: jump to the next song that's on the phone, else stop (don't burn through the queue)
    const i = state.queue.findIndex((x, j) => j > state.index && (x.local || DL.isDownloaded(x.id)));
    if (i >= 0) { toast('Offline: playing your downloads'); load(i); } else { maybeRefill(true); set({ playing: false, buffering: false }); }
    return;
  }
  const failedId = current()?.id;
  // Is it this song, or the connection? Only skip if the server answers.
  api.me().then(() => {
    if (current()?.id !== failedId) return;
    errors++;
    toast('Couldn’t play that one, skipping');
    if (errors < 5) setTimeout(next, 800);
  }).catch(() => set({ playing: false, buffering: false }));
});

// ---------- lock screen / notification controls ----------
// The notification fetches artwork without our login cookie: absolute URL + the cover-only key from /api/me.
let coverAuth = '';
const absUrl = (u) => (/^https?:/.test(u) ? u : location.origin + u);
// In the Android app: the native music service owns the notification, lock screen and headphone buttons
// (the WebView has no media session of its own). In a browser: the Media Session API.
const NATIVE = Capacitor.isNativePlatform();
const CortexMedia = NATIVE ? registerPlugin('CortexMedia') : null;
export const nativeMedia = CortexMedia; // for car.js (Android Auto)
let nativeSong = null;
function nativeUpdate() {
  if (!CortexMedia || !nativeSong) return;
  const s = { ...nativeSong, localCover: DL.localCoverPath(nativeSong.id) };
  CortexMedia.update({
    title: s.title, artist: s.artist, album: s.album || '',
    artwork: s.localCover || absUrl(cover(s.cover, 512)) + coverAuth,
    playing: state.playing, position: state.position || 0, duration: state.duration || s.duration || 0,
  }).catch(() => {});
}
if (CortexMedia) {
  CortexMedia.addListener('action', (e) => {
    if (e.action === 'play') { if (audio.paused) toggle(); }
    else if (e.action === 'pause') { if (!audio.paused) userPause(); }
    else if (e.action === 'noisy') { userPaused = true; if (!audio.paused) audio.pause(); }
    else if (e.action === 'resume') { if (audio.paused && !userPaused && state.index >= 0) audio.play().catch(() => {}); }
    else if (e.action === 'next') next();
    else if (e.action === 'previous') prev();
    else if (e.action === 'seekto' && e.seekTime != null) seek(e.seekTime);
  });
}
function mediaSession(s) {
  if (NATIVE) { nativeSong = s; nativeUpdate(); return; }
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: s.title, artist: s.artist, album: s.album,
    artwork: [256, 512].map((n) => ({ src: absUrl(cover(s.cover, n)) + coverAuth, sizes: `${n}x${n}`, type: 'image/jpeg' })),
  });
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => { if (wakeResume()) schedulePrefetch(); audio.play().catch(() => {}); });
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('nexttrack', next);
  ms.setActionHandler('previoustrack', prev);
  try { ms.setActionHandler('seekto', (d) => seek(d.seekTime)); } catch { /* ignore */ }
  // some headsets/cars send seek instead of skip
  try { ms.setActionHandler('seekforward', (d) => seek(state.position + (d.seekOffset || 10))); } catch { /* ignore */ }
  try { ms.setActionHandler('seekbackward', (d) => seek(Math.max(0, state.position - (d.seekOffset || 10)))); } catch { /* ignore */ }
  try { ms.setActionHandler('stop', () => audio.pause()); } catch { /* ignore */ }
}
// restored song: show it on the lock screen too
if (resumeAt != null && state.queue[state.index]) mediaSession(state.queue[state.index]);

function shuffled(a) {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; }
  return x;
}
