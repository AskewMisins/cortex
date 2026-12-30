// "Report a problem": collects steps and errors on the phone (7 days at most, never sent anywhere) and builds the
// report the user reads and copies. What may go in it is decided in report-core.mjs.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { makeStep, pushStep, buildReport, clean, lastStop, KEEP_MS, shouldAsk } from './report-core.mjs';

const IS_APP = Capacitor.isNativePlatform();
const Native = IS_APP ? registerPlugin('CortexReport') : null;
const K_STEPS = 'report:steps';
const K_ERRORS = 'report:errors';
const K_ASKED = 'report:asked';

const read = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } };

// Private words the cleaner removes on top of its patterns: filled in by the player (user name, songs in the queue...).
let knownFn = () => [];
export const setKnown = (fn) => { knownFn = fn; };
function known() {
  let k = [];
  try { k = knownFn() || []; } catch { /* ignore */ }
  try { k = k.concat(JSON.parse(localStorage.getItem('recentSearches') || '[]')); } catch { /* ignore */ }
  try { const s = localStorage.getItem('server'); if (s) { k.push(s); k.push(new URL(s).hostname); } } catch { /* ignore */ }
  try { k.push(location.hostname === 'localhost' ? '' : location.hostname); } catch { /* ignore */ }
  return k;
}

// One step from the fixed list. Repeats within 2 s are skipped (a stalled stream fires many events).
let last = { k: '', t: 0 };
export function step(key, value) {
  const s = makeStep(key, value);
  if (!s) return;
  if (s.k === last.k && s.k !== 'opened' && s.t - last.t < 2000) return;
  last = s;
  write(K_STEPS, pushStep(read(K_STEPS), s));
}

function addError(kind, msg, stack) {
  const k = known();
  const frames = String(stack || '').split('\n').map((x) => x.trim().replace(/^at /, '')).filter((x) => x && !msg.includes(x)).slice(0, 5);
  const e = { t: Date.now(), kind, msg: clean(msg, k, 300), stack: frames.map((f) => clean(f, k, 160)) };
  write(K_ERRORS, read(K_ERRORS).filter((x) => Date.now() - x.t < KEEP_MS).concat(e).slice(-5));
  step('script_error');
}

let started = false;
export function startReporting() {
  if (started) return;
  started = true;
  window.addEventListener('error', (ev) => {
    if (!ev.error && !ev.message) return; // a broken image or audio file, not a script error
    addError('error', String(ev.message || ev.error), ev.error?.stack);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    addError('promise', String(r?.message || r || 'unknown'), r?.stack);
  });
  document.addEventListener('visibilitychange', () => step(document.hidden ? 'app_hidden' : 'app_shown'));
  window.addEventListener('offline', () => step('offline'));
  window.addEventListener('online', () => step('online'));
  step('app_started');
}

const PAGE_OF = {
  '': 'home', search: 'search', player: 'player', settings: 'settings', 'settings-playback': 'playback settings',
  'settings-downloads': 'download settings', downloads: 'downloads', playlists: 'playlists', playlist: 'playlist',
  liked: 'liked songs', artist: 'artist', album: 'album', podcasts: 'podcasts', podcast: 'podcast', themes: 'themes',
  'patch-notes': 'patch notes', history: 'history', wrapped: 'year in review', report: 'report',
};
export const pageOpened = (view) => { const p = PAGE_OF[view || '']; if (p) step('opened', p); };

function connection() {
  const t = navigator.connection?.type;
  return { wifi: 'Wi-Fi', cellular: 'mobile data', ethernet: 'cable', none: 'none', other: 'other' }[t] || 'unknown';
}

// What the phone knows (model, memory, last crash...). {} in a browser or when the app is too old to have it.
export async function phoneInfo() {
  if (!Native) return {};
  const p = await Native.getInfo().catch(() => ({}));
  if (p.crash && Date.now() - p.crash.t >= KEEP_MS) { Native.clearCrash().catch(() => {}); delete p.crash; }
  return p;
}

export async function makeReport({ app, appVersion, serverVersion }) {
  const phone = await phoneInfo();
  const webview = (navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || '';
  return buildReport({ app, appVersion: appVersion || phone.appVersion, serverVersion, phone, webview,
    connection: connection(), errors: read(K_ERRORS), steps: read(K_STEPS), known: known() });
}

export async function clearReport() {
  localStorage.removeItem(K_STEPS);
  localStorage.removeItem(K_ERRORS);
  localStorage.setItem(K_ASKED, String(Date.now())); // nothing from before the Clear asks again
  await Native?.clearCrash().catch(() => {});
}

// After a crash: ask once ("Cortex stopped last time. See the report?"). Returns true if we should ask now.
export async function stoppedLastTime() {
  const stop = lastStop(await phoneInfo());
  // older versions stored an id like "c1767080000000": the digits are the time
  const asked = Number(String(localStorage.getItem(K_ASKED) || '0').replace(/\D/g, '')) || 0;
  if (!shouldAsk(stop, asked)) return false;
  localStorage.setItem(K_ASKED, String(stop.t));
  return true;
}

// Open a GitHub page in the phone's browser. Only Cortex's own GitHub pages, nothing from the report in the address.
export function openGitHub(path) {
  const url = `https://github.com/AskewMisins/cortex${path}`;
  if (Native) Native.openUrl({ url }).catch(() => window.open(url, '_blank'));
  else window.open(url, '_blank', 'noopener');
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}
