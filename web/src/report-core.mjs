// "Report a problem": the parts that decide what goes in the report. No app or phone code in here, so the tests
// can check it in plain Node (tests/report.test.mjs).
//
// Rules:
// - Steps come from the fixed list below. A step is a key plus at most one whole number (seconds, an HTTP code).
//   Anything else is dropped, so no names, titles, addresses or search text can end up in a step.
// - Every free text (error messages, crash details from the phone) goes through clean() first.
// - Everything is kept on the phone only, for 7 days at most.

export const KEEP_MS = 7 * 24 * 3600 * 1000;
export const MAX_STEPS = 60;

// key -> words. "#" is replaced by the step's number.
export const STEPS = {
  app_started: 'app started',
  app_hidden: 'app went to the background',
  app_shown: 'app came back',
  login_ok: 'logged in',
  login_failed: 'login failed',
  logged_out: 'logged out',
  song_started: 'song started',
  paused: 'paused',
  resumed: 'resumed',
  next: 'skipped to next song',
  previous: 'went back a song',
  song_ended: 'song finished',
  stream_stalled: 'stream stalled # s',
  stream_failed: 'song would not play',
  radio_added: 'radio added # songs',
  radio_failed: 'radio could not get more songs',
  server_status: 'server answered #',
  server_unreachable: 'could not reach the server',
  server_slow: 'server took too long',
  offline: 'went offline',
  online: 'back online',
  download_started: 'download started',
  download_done: 'download finished',
  download_failed: 'download failed',
  script_error: 'script error (see below)',
  opened: 'opened #', // # = a page from PAGES
};

export const PAGES = ['home', 'search', 'player', 'settings', 'playback settings', 'download settings', 'downloads',
  'playlists', 'playlist', 'liked songs', 'artist', 'album', 'podcasts', 'podcast', 'themes', 'patch notes', 'history',
  'year in review', 'report'];

// Make one step, or null if it isn't allowed.
export function makeStep(key, value, now = Date.now()) {
  if (!Object.prototype.hasOwnProperty.call(STEPS, key)) return null;
  const s = { t: now, k: key };
  if (key === 'opened') {
    if (!PAGES.includes(value)) return null;
    s.p = PAGES.indexOf(value);
  } else if (STEPS[key].includes('#')) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    s.n = Math.max(0, Math.min(99999, Math.round(value)));
  }
  return s;
}

export const stepText = (s) => {
  const w = STEPS[s.k];
  if (!w) return null;
  if (s.k === 'opened') return PAGES[s.p] ? `opened ${PAGES[s.p]}` : null;
  return w.includes('#') ? (Number.isFinite(s.n) ? w.replace('#', String(s.n)) : null) : w;
};

// Add a step to a list (oldest first): keeps the last 60 and nothing older than 7 days.
export function pushStep(list, step, now = Date.now()) {
  const out = (Array.isArray(list) ? list : []).filter((s) => s && now - s.t < KEEP_MS && stepText(s));
  if (step) out.push(step);
  return out.slice(-MAX_STEPS);
}

// ---------- cleaning free text ----------
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Words the app knows are private (user name, server name, song titles in the queue...). Matched anywhere, any case.
function knownRe(known) {
  const words = [...new Set((known || []).map((x) => String(x || '').trim()).filter((x) => x.length >= 3))]
    .sort((a, b) => b.length - a.length).slice(0, 500);
  return words.length ? new RegExp(words.map(escapeRe).join('|'), 'gi') : null;
}

export function clean(text, known = [], max = 400) {
  let t = String(text ?? '');
  if (t.length > 4000) t = t.slice(0, 4000);
  const kr = knownRe(known);
  if (kr) t = t.replace(kr, '[private]');
  t = t
    // addresses with a scheme: https://…, http://…, content://…, file://…
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]*/gi, '[address]')
    // e-mail addresses
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    // quoted text: '…', "…", `…`, “…”, ‘…’ (an apostrophe inside a word, as in "can't", is not a quote)
    .replace(/(^|[\s(=:,[{])(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|“[^”\n]*”|‘[^’\n]*’)(?=$|[\s),.;:\]}!?])/g, '$1[text]')
    // IP addresses, with or without a port
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, '[ip]')
    .replace(/(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|\b(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4})?\b|::[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*/gi, '[ip]')
    // Windows and phone/unix paths
    .replace(/\b[a-z]:\\[^\s"'<>]*/gi, '[path]')
    .replace(/(^|[\s(=:,[{])(?:~|\.{1,2})?\/[^\s"'<>)\]]+/g, '$1[path]')
    // name:port (homeserver:4533)
    .replace(/\b[a-z][\w.-]*:\d{2,5}\b/gi, '[address]')
    // dotted names (server.example.net, song.mp3). Code names like java.lang.IllegalStateException are kept.
    .replace(/\b(?:[a-z0-9_-]+\.)+[a-z][a-z0-9_-]{1,40}\b/gi, (m) => (/^(?:[a-z][a-z0-9_]*\.)+[A-Z][A-Za-z0-9_$]*(?:\.[A-Za-z_$<][\w$<>]*)?$/.test(m) ? m : '[name]'))
    // long tokens: 16+ letters/digits with both a letter and a digit (keys, ids, hashes)
    .replace(/[A-Za-z0-9_\-+/=]{16,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[token]' : m))
    // a port left behind a hidden name ([private]:4533), and the leftovers of a hidden path
    .replace(/\[(private|address|ip|name)\]:\d{1,5}\b/g, '[$1]')
    .replace(/\[path\]\]?(?:\.\w{1,5})?/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// ---------- the report ----------
const pad = (n) => String(n).padStart(2, '0');
const day = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const gb = (b) => (Number.isFinite(b) && b > 0 ? `${(b / 1e9).toFixed(1)} GB` : '?');
const zone = (t) => { const m = -new Date(t).getTimezoneOffset(); return `${m >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(m) / 60))}:${pad(Math.abs(m) % 60)}`; };

const EXIT_CRASHES = ['crash', 'native crash', 'not responding'];

// Newest crash worth asking about ("Cortex stopped last time"), as { id, what } or null.
export function lastStop(phone, now = Date.now()) {
  const c = [];
  if (phone?.crash?.t && now - phone.crash.t < KEEP_MS) c.push({ id: `c${phone.crash.t}`, t: phone.crash.t });
  for (const e of phone?.exits || []) if (EXIT_CRASHES.includes(e.reason) && now - e.t < KEEP_MS) c.push({ id: `e${e.t}`, t: e.t });
  c.sort((a, b) => b.t - a.t);
  return c[0] || null;
}

// Ask about a stop only when it is newer than the last one asked about (or the last Clear). The app's own crash note and
// Android's record of the same crash are a moment apart, so anything within 15 seconds of the last asked counts as seen.
export const SAME_STOP_MS = 15000;
export function shouldAsk(stop, askedT = 0) {
  return !!stop && stop.t > (Number(askedT) || 0) + SAME_STOP_MS;
}

// facts = { app, appVersion, serverVersion, phone: {...from the phone}, connection, errors: [], steps: [], known: [] }
export function buildReport(f, now = Date.now()) {
  const k = f.known || [];
  const c = (x, max) => clean(x, k, max);
  const ph = f.phone || {};
  const L = [];
  L.push('Cortex problem report');
  L.push(`Made: ${day(now)} ${clock(now)} (${zone(now)})`);
  L.push('');
  L.push(`App: ${c(f.app || 'Cortex', 60)} ${c(f.appVersion || '?', 30)}`);
  L.push(`Cortex server: ${f.serverVersion ? c(f.serverVersion, 30) : 'version not known'}`);
  if (ph.model) L.push(`Phone: ${c(ph.model, 60)}, Android ${c(ph.android || '?', 20)} (API ${Number(ph.sdk) || '?'})`);
  else L.push('Phone: not known (opened in a browser, or the app is too old to tell)');
  L.push(`WebView: ${c(ph.webview || f.webview || '?', 40)}`);
  if (ph.memTotal) L.push(`Memory: ${gb(ph.memFree)} free of ${gb(ph.memTotal)}${ph.lowMemory ? ' (phone says memory is low)' : ''}`);
  if (ph.storageTotal) L.push(`Storage: ${gb(ph.storageFree)} free of ${gb(ph.storageTotal)}`);
  L.push(`Connection: ${['Wi-Fi', 'mobile data', 'cable', 'none', 'other', 'unknown'].includes(f.connection) ? f.connection : 'unknown'}`);
  L.push('');

  L.push('Last crash:');
  const cr = ph.crash && now - ph.crash.t < KEEP_MS ? ph.crash : null;
  if (!cr) L.push('  none in the last 7 days');
  else if (cr.kind === 'webview') L.push(`  ${day(cr.t)} ${clock(cr.t)} the page engine (WebView) stopped${cr.didCrash ? ' after a crash' : ', killed by the phone (memory)'}`);
  else {
    L.push(`  ${day(cr.t)} ${clock(cr.t)} app crash: ${c(cr.type || '?', 120)}${cr.msg ? ': ' + c(cr.msg, 300) : ''}`);
    for (const fr of (cr.frames || []).slice(0, 8)) L.push(`    at ${c(fr, 160)}`);
    if (cr.cause) L.push(`    caused by ${c(cr.cause, 200)}`);
  }
  const ex = (ph.exits || []).filter((e) => now - e.t < KEEP_MS).slice(0, 5);
  if (ex.length) {
    L.push('How the app last closed (from Android):');
    // Android's own note only for crashes: for normal closes it is just noise ("[FORCE STOP] stop … due to …")
    for (const e of ex) L.push(`  ${day(e.t)} ${clock(e.t)} ${c(e.reason, 40)}${e.desc && EXIT_CRASHES.includes(e.reason) ? ': ' + c(e.desc, 200) : ''}`);
  }
  L.push('');

  const errs = (f.errors || []).filter((e) => e && now - e.t < KEEP_MS).slice(-5);
  L.push('Last script errors:');
  if (!errs.length) L.push('  none');
  for (const e of errs) {
    L.push(`  ${day(e.t)} ${clock(e.t)} ${e.kind === 'promise' ? 'unhandled promise' : 'error'}: ${c(e.msg, 300)}`);
    for (const fr of (e.stack || []).slice(0, 5)) L.push(`    at ${c(fr, 160)}`);
  }
  L.push('');

  const steps = pushStep(f.steps, null, now);
  L.push(`Last ${steps.length} steps (oldest first):`);
  let lastDay = '';
  for (const s of steps) {
    const d = day(s.t);
    if (d !== lastDay) { L.push(`  ${d}`); lastDay = d; }
    L.push(`  ${clock(s.t)} ${stepText(s)}`);
  }
  if (!steps.length) L.push('  none');
  return L.join('\n');
}
