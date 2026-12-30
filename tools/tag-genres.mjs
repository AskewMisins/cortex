// Genre tagger for the music library.
//   node tag-genres.mjs <music dir>            dry run: looks up genres, writes report.json, changes nothing
//   node tag-genres.mjs <music dir> --apply    writes the GENRE (TCON) tag into each MP3, nothing else
//   add --only-missing to touch only songs without a real genre (the nightly job for new downloads)
// Lookup: Deezer album genres (per album; falls back to the track's album), else MusicBrainz artist genres.
// Results are cached in genre-cache.json, so reruns are fast and resumable.
// Old genre values are saved in old-genres.json before anything is written (restore with --restore).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ID3 = require('node-id3'); // reading only
import { writeGenre } from './id3genre.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CACHE_FILE = path.join(HERE, 'genre-cache.json');
const OLD_FILE = path.join(HERE, 'old-genres.json');
const REPORT_FILE = path.join(HERE, 'report.json');
const UA = 'cortex-genre-tagger/1.0 (self-hosted library tool)';
const JUNK = new Set(['', 'music', 'people & blogs', 'entertainment', 'film & animation', 'other', 'unknown']);

// Styles the album/artist lookups get wrong (e.g. "GYM HARDSTYLE" remixes of pop songs came back as Rap/Pop).
// Matched on title, artist and album; these win over lookups and are enforced every night.
const STYLE_RULES = [
  [/hardstyle/i, 'Hardstyle'],
  // Christmas songs get their own genre so Cortex keeps them out of everyday radio/mixes (they play when picked)
  [/christmas|xmas|santa claus|sleigh ride|jingle bell|reindeer|navidad|julenatt|\bjul\b|rudolph|mistletoe|let it snow|silent night|o holy night|deck the halls|winter wonderland/i, 'Christmas'],
];
const styleOf = (t, f) => {
  const hay = `${t.title || ''} ${t.artist || ''} ${t.album || ''} ${path.basename(f)}`;
  return STYLE_RULES.find(([re]) => re.test(hay))?.[1] || null;
};

const [dir, ...flags] = process.argv.slice(2);
const APPLY = flags.includes('--apply');
const RESTORE = flags.includes('--restore');
const ONLY_MISSING = flags.includes('--only-missing'); // nightly mode: skip songs that already have a real genre
if (!dir) { console.error('usage: node tag-genres.mjs <music dir> [--apply|--restore]'); process.exit(1); }

const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {};
const saveCache = () => fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mp3s(d) {
  const out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...mp3s(p));
    else if (e.isFile() && e.name.toLowerCase().endsWith('.mp3')) out.push(p);
  }
  return out;
}

// Read only the ID3v2 header area, not the whole song.
function readTags(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(10);
    fs.readSync(fd, head, 0, 10, 0);
    let size = 512 * 1024;
    if (head.toString('latin1', 0, 3) === 'ID3') {
      size = ((head[6] & 0x7f) << 21 | (head[7] & 0x7f) << 14 | (head[8] & 0x7f) << 7 | (head[9] & 0x7f)) + 10;
    }
    const buf = Buffer.alloc(Math.min(size, 8 * 1024 * 1024));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return ID3.read(buf, { include: ['TCON', 'TPE1', 'TPE2', 'TIT2', 'TALB'] });
  } finally { fs.closeSync(fd); }
}

const mainArtist = (a) => String(a || '').split(/\s*(?:\/|;|,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\bwith\b)\s*/i)[0].trim();
const clean = (t) => String(t || '').replace(/\s*[([](official|lyrics?|audio|video|visuali[sz]er|explicit|remaster(ed)?|hd|hq)[^)\]]*[)\]]/gi, '').replace(/\s+-\s+topic$/i, '').trim();
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

let lastDeezer = 0;
async function deezer(url) {
  const wait = 130 - (Date.now() - lastDeezer); // stay well under 50 requests / 5 s
  if (wait > 0) await sleep(wait);
  lastDeezer = Date.now();
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA } });
      const j = await r.json();
      if (j?.error?.code === 4) { await sleep(5000); continue; } // quota: back off
      return j;
    } catch { await sleep(2000); }
  }
  return null;
}

let lastMb = 0;
async function mb(url) {
  const wait = 1100 - (Date.now() - lastMb); // MusicBrainz: max 1 request / second
  if (wait > 0) await sleep(wait);
  lastMb = Date.now();
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
      if (r.status === 503) { await sleep(3000); continue; }
      return await r.json();
    } catch { await sleep(2000); }
  }
  return null;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function deezerAlbumGenres(albumId) {
  const k = `dz-album:${albumId}`;
  if (!(k in cache)) {
    const j = await deezer(`https://api.deezer.com/album/${albumId}`);
    cache[k] = (j?.genres?.data || []).map((g) => g.name);
  }
  return cache[k];
}

async function lookupAlbum(artist, album, title) {
  const k = `dz:${norm(artist)}|${norm(album)}|${album ? '' : norm(title)}`;
  if (k in cache) return cache[k];
  let genres = [];
  if (album) {
    const j = await deezer(`https://api.deezer.com/search/album?q=${encodeURIComponent(`artist:"${artist}" album:"${album}"`)}&limit=5`);
    const hit = (j?.data || []).find((a) => norm(a.artist?.name) === norm(artist)) || null;
    if (hit) genres = await deezerAlbumGenres(hit.id);
  }
  if (!genres.length && title) {
    const j = await deezer(`https://api.deezer.com/search/track?q=${encodeURIComponent(`artist:"${artist}" track:"${title}"`)}&limit=5`);
    const hit = (j?.data || []).find((t) => norm(t.artist?.name) === norm(artist)) || null;
    if (hit?.album?.id) genres = await deezerAlbumGenres(hit.album.id);
  }
  cache[k] = genres;
  return genres;
}

// Artist-level fallback on Deezer: the most common genres across a few of the artist's albums.
async function lookupArtistDeezer(artist) {
  const k = `dz-artist:${norm(artist)}`;
  if (k in cache) return cache[k];
  let genres = [];
  const j = await deezer(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artist)}&limit=5`);
  const hit = (j?.data || []).find((a) => norm(a.name) === norm(artist));
  if (hit) {
    const al = await deezer(`https://api.deezer.com/artist/${hit.id}/albums?limit=8`);
    const count = {};
    for (const a of (al?.data || []).slice(0, 5)) for (const g of await deezerAlbumGenres(a.id)) count[g] = (count[g] || 0) + 1;
    genres = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([g]) => g);
  }
  cache[k] = genres;
  return genres;
}

async function lookupArtistMb(artist) {
  const k = `mb2:${norm(artist)}`;
  if (k in cache) return cache[k];
  let genres = [];
  const s = await mb(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${artist}"`)}&limit=3&fmt=json`);
  if (!s || s.error) return cache[`mb:${norm(artist)}`] || []; // request failed: don't cache, use the old result if any
  const hit = (s?.artists || []).find((a) => a.score >= 90 && norm(a.name) === norm(artist));
  if (hit) {
    const a = await mb(`https://musicbrainz.org/ws/2/artist/${hit.id}?inc=genres+tags&fmt=json`);
    if (!a || a.error) return cache[`mb:${norm(artist)}`] || [];
    const list = (a?.genres || []).length ? a.genres : (a?.tags || []).filter((t) => t.count > 0);
    genres = list.sort((x, y) => y.count - x.count).slice(0, 2).map((g) => titleCase(g.name));
  }
  cache[k] = genres;
  return genres;
}

// ---------- main ----------
const files = mp3s(dir).sort();
console.log(`${files.length} mp3 files in ${dir}`);

if (RESTORE) {
  const old = JSON.parse(fs.readFileSync(OLD_FILE, 'utf8'));
  let n = 0;
  for (const f of files) if (f in old) { writeGenre(f, old[f]); n++; }
  console.log(`restored ${n} genre tags from ${OLD_FILE}`);
  process.exit(0);
}

const report = { files: files.length, tagged: 0, unmatched: [], genres: {}, sources: { deezer: 0, musicbrainz: 0 } };
const plan = [];
let i = 0;
for (const f of files) {
  i++;
  let t;
  try { t = readTags(f); } catch (e) { report.unmatched.push({ file: f, why: 'unreadable: ' + e.message }); continue; }
  const style = styleOf(t, f);
  if (style) {
    if (t.genre !== style) plan.push({ file: f, old: t.genre || '', genre: style, artist: t.artist || '', album: t.album || '', title: t.title || '', style: true });
    report.tagged++; report.genres[style] = (report.genres[style] || 0) + 1;
    continue;
  }
  if (ONLY_MISSING && !JUNK.has(String(t.genre || '').trim().toLowerCase())) continue;
  const rel = path.relative(dir, f).split(path.sep);
  const artist = mainArtist(t.artist || t.performerInfo || rel[0]);
  const album = clean(t.album || (rel.length >= 3 ? rel[rel.length - 2] : ''));
  const title = clean(t.title || path.basename(f, '.mp3').replace(/^.*? - /, ''));
  let genres = await lookupAlbum(artist, album, title);
  let source = 'deezer';
  if (!genres.length) genres = await lookupArtistDeezer(artist);
  if (!genres.length) { genres = await lookupArtistMb(artist); source = 'musicbrainz'; }
  genres = genres.slice(0, 2);
  if (genres.length) {
    report.tagged++;
    report.sources[source]++;
    for (const g of genres) report.genres[g] = (report.genres[g] || 0) + 1;
    plan.push({ file: f, old: t.genre || '', genre: genres.join('; '), artist, album, title });
  } else {
    report.unmatched.push({ file: path.relative(dir, f), artist, album, title });
  }
  if (i % 50 === 0) { saveCache(); console.log(`${i}/${files.length} looked up, ${report.tagged} with a genre`); }
}
saveCache();
// Still unmatched: use the genre most of that artist's other songs in the library got.
const byArtist = {};
for (const p of plan.filter((x) => !x.style)) { const c = (byArtist[norm(p.artist)] ||= {}); c[p.genre] = (c[p.genre] || 0) + 1; }
report.unmatched = report.unmatched.filter((u) => {
  const c = byArtist[norm(u.artist)];
  if (!c || !u.file) return true;
  const genre = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
  plan.push({ file: path.join(dir, u.file), old: '', genre, artist: u.artist, album: u.album, title: u.title, fromLibrary: true });
  report.tagged++;
  for (const g of genre.split('; ')) report.genres[g] = (report.genres[g] || 0) + 1;
  return false;
});
report.genres = Object.fromEntries(Object.entries(report.genres).sort((a, b) => b[1] - a[1]));
report.sample = plan.slice(0, 40).map((p) => `${p.artist} | ${p.album || p.title} -> ${p.genre}`);
fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 1));
console.log(`done: ${report.tagged}/${files.length} have a genre (deezer ${report.sources.deezer}, musicbrainz ${report.sources.musicbrainz}), ${report.unmatched.length} unmatched. Report: ${REPORT_FILE}`);

if (APPLY) {
  const old = fs.existsSync(OLD_FILE) ? JSON.parse(fs.readFileSync(OLD_FILE, 'utf8')) : {};
  for (const p of plan) {
    if (p.fromLibrary) { try { p.old = readTags(p.file).genre || ''; } catch { /* keep '' */ } }
    if (!(p.file in old)) old[p.file] = p.old;
  }
  fs.writeFileSync(OLD_FILE, JSON.stringify(old, null, 1));
  const res = {};
  for (const p of plan) {
    if (p.old === p.genre) continue;
    let r;
    try { r = writeGenre(p.file, p.genre); } catch (e) { r = 'error:' + e.message; }
    res[r.split(':')[0]] = (res[r.split(':')[0]] || 0) + 1;
    if (r.startsWith('skipped') || r.startsWith('error')) console.error(r, p.file);
  }
  console.log(`write results: ${JSON.stringify(res)} (old values saved in ${OLD_FILE})`);
}
