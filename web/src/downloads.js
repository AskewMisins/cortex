// Downloads for offline listening (Android app only). Files go into a folder the user picks on the phone; this keeps an index
// of what's downloaded (localStorage), runs one download at a time, auto-downloads Liked Songs, and keeps songs the user
// listened to (75%+) up to a size limit. Downloaded songs play from the phone even when the server is reachable
// (instant start, no data). Being downloaded does NOT affect Suggested/radio (the server doesn't know about it).
import { useSyncExternalStore } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { IS_APP, QUALITIES, cover, streamUrl, serverBase } from './api.js';
import { step } from './report.js';

export const Files = IS_APP ? registerPlugin('CortexFiles') : null;

// ---------- settings ----------
// limitGB: the most space Cortex may use on the phone (0 = no limit). Songs kept from listening make room first.
const DEFAULTS = { dlQuality: 'high', autoLiked: '1', keepPlayed: '1', wifiOnly: '1', limitGB: '10' };
export const LIMIT_STEPS = [1, 2, 5, 10, 20, 30, 50, 75, 100, 150, 200, 0]; // 0 = no limit (slider's far right)
const limitBytes = () => { const g = Number(getSetting('limitGB')); return g > 0 ? g * 1024 ** 3 : Infinity; };
export const getSetting = (k) => localStorage.getItem('dl:' + k) ?? DEFAULTS[k];
export function setSetting(k, v) { localStorage.setItem('dl:' + k, String(v)); emit(); }

// ---------- index ----------
// id -> { song, uri, coverPath, quality, size, at, played, reason: 'manual' | 'liked' | 'kept' }
let index = {};
try { index = JSON.parse(localStorage.getItem('dl:index') || '{}') || {}; } catch { index = {}; }
let coverIdx = {};
const rebuildCovers = () => { coverIdx = {}; for (const d of Object.values(index)) if (d.coverPath && d.song.cover) coverIdx[d.song.cover] = d.coverPath; };
rebuildCovers();
const save = () => { try { localStorage.setItem('dl:index', JSON.stringify(index)); } catch { /* full */ } rebuildCovers(); };

// queue + progress
let queue = []; // [{song, quality, reason}]
let active = null; // {id, title, done, total}
let folder = null; // {uri, name}
let failed = 0;
let limitHit = false; // a download was skipped because the storage limit is full

let ver = 0;
const subs = new Set();
function emit() { ver++; subs.forEach((f) => f()); }
export const useDownloads = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => ver);

export const isDownloaded = (id) => !!index[id];
// Music and podcast downloads are kept apart: separate lists, podcasts never in music Downloads or offline music play.
export const isPodcastSong = (s) => /podcast/i.test(s?.genre || '');
export const downloaded = (kind = 'music') => Object.values(index)
  .filter((d) => (kind === 'all' ? true : kind === 'podcast' ? isPodcastSong(d.song) : !isPodcastSong(d.song)))
  .sort((a, b) => b.at - a.at);
export const status = () => ({ active, queued: queue.length, folder, failed, limitHit });
export const isQueued = (id) => active?.id === id || queue.some((q) => q.song.id === id);
export const localSrc = (id) => (index[id] ? Capacitor.convertFileSrc(index[id].uri) : null);
export const localCover = (coverId) => (coverIdx[coverId] ? Capacitor.convertFileSrc(coverIdx[coverId]) : null);
export const localCoverPath = (id) => index[id]?.coverPath || null;
export const usedBytes = (reason, kind = 'all') => downloaded(kind).filter((d) => !reason || d.reason === reason).reduce((n, d) => n + (d.size || 0), 0);

// ---------- folder ----------
export async function loadFolder() {
  if (!Files) return null;
  const f = await Files.getFolder().catch(() => ({}));
  folder = f?.uri ? f : null;
  emit();
  return folder;
}
export async function pickFolder() {
  if (!Files) return null;
  const f = await Files.pickFolder();
  folder = f?.uri ? f : null;
  emit();
  if (folder) pump();
  return folder;
}

// ---------- downloading ----------
const onWifi = () => {
  const t = navigator.connection?.type;
  return !t || t === 'wifi' || t === 'ethernet' || t === 'unknown';
};
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);

// Add songs to the download queue. reason 'manual' always runs; auto ones wait for Wi-Fi if "Wi-Fi only" is on.
export function download(songs, { quality = getSetting('dlQuality'), reason = 'manual' } = {}) {
  if (!Files) return 0;
  let n = 0;
  for (const song of songs) {
    if (!song?.id || index[song.id] || isQueued(song.id)) {
      if (index[song.id] && reason === 'manual' && index[song.id].reason !== 'manual') { index[song.id].reason = 'manual'; save(); }
      continue;
    }
    queue.push({ song, quality: QUALITIES[quality] ? quality : 'high', reason });
    n++;
  }
  emit();
  pump();
  return n;
}

let pumping = false;
async function pump() {
  if (pumping || !Files) return;
  pumping = true;
  try {
    if (!folder) await loadFolder();
    // names already in the folder: never overwrite a file Cortex didn't make (e.g. from another music app)
    const taken = new Set(((await Files.list().catch(() => ({ files: [] }))).files || []).map((f) => f.name.toLowerCase()));
    while (queue.length && folder) {
      const i = queue.findIndex((q) => q.reason === 'manual' || getSetting('wifiOnly') !== '1' || onWifi());
      if (i < 0) break; // only auto downloads left and we're on mobile data: wait
      const job = queue.splice(i, 1)[0];
      const s = job.song;
      // storage limit: make room by dropping kept-from-listening songs (oldest played first); if still full, skip
      if (!makeRoom(job.reason === 'kept' ? s.id : null)) {
        limitHit = true;
        if (job.reason !== 'manual') { queue = queue.filter((q) => q.reason === 'manual'); } // stop auto downloads for now
        emit();
        continue;
      }
      active = { id: s.id, title: s.title, done: 0, total: 0 };
      emit();
      try {
        const opus = job.quality !== 'high';
        const ext = opus ? 'opus' : (s.suffix || 'mp3').toLowerCase();
        const mime = opus ? 'audio/ogg' : ext === 'flac' ? 'audio/flac' : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg';
        let fileName = `${safe(s.artist)} - ${safe(s.title)}.${ext}`;
        for (let k = 2; taken.has(fileName.toLowerCase()); k++) fileName = `${safe(s.artist)} - ${safe(s.title)} (${k}).${ext}`;
        taken.add(fileName.toLowerCase());
        step('download_started');
        const r = await Files.download({ url: streamUrl(s.id, job.quality), fileName, mime, key: s.id });
        let coverPath = null;
        if (s.cover) coverPath = (await Files.downloadInternal({ url: cover(s.cover, 512), name: `${safe(s.cover).replace(/\W+/g, '_')}.jpg` }).catch(() => null))?.path || null;
        index[s.id] = { song: s, uri: r.uri, coverPath, quality: job.quality, size: r.size || 0, at: Date.now(), played: Date.now(), reason: job.reason };
        save();
        makeRoom(null, 0); // the new file may have pushed it over
        step('download_done');
      } catch (e) {
        if (String(e?.message || e).includes('NO_FOLDER')) { folder = null; queue.unshift(job); break; }
        failed++;
        step('download_failed');
      }
      active = null;
      emit();
    }
  } finally {
    pumping = false;
    active = null;
    emit();
  }
}
if (Files) {
  Files.addListener('progress', (p) => { if (active && p.key === active.id) { active = { ...active, done: p.done, total: p.total }; emit(); } });
  navigator.connection?.addEventListener?.('change', () => pump());
}

export async function removeDownload(id) {
  const d = index[id];
  if (!d) return;
  delete index[id];
  save();
  emit();
  await Files?.remove({ uri: d.uri }).catch(() => {});
  if (d.coverPath && !Object.values(index).some((x) => x.coverPath === d.coverPath)) await Files?.remove({ uri: d.coverPath }).catch(() => {});
}
export function cancelQueued(id) { queue = queue.filter((q) => q.song.id !== id); emit(); }

// ---------- automatic ----------
// Liked Songs on the phone: download new likes, drop auto-downloads that were unliked (manual downloads stay).
export function syncLiked(likedSongs) {
  if (!Files || getSetting('autoLiked') !== '1' || !folder) return;
  likedSongs = likedSongs.filter((s) => !isPodcastSong(s));
  const liked = new Set(likedSongs.map((s) => s.id));
  for (const d of Object.values(index)) if (d.reason === 'liked' && !liked.has(d.song.id)) removeDownload(d.song.id);
  download(likedSongs, { reason: 'liked' });
}
export function likedChanged(song, liked) {
  if (!Files || getSetting('autoLiked') !== '1' || !folder) return;
  if (liked) download([song], { reason: 'liked' });
  else if (index[song.id]?.reason === 'liked') removeDownload(song.id);
}

// Listened to 75%+: keep it on the phone so the next play starts instantly (limit, oldest-played go first).
export function playedMost(song) {
  if (!Files || !folder || !song?.id) return;
  if (index[song.id]) { index[song.id].played = Date.now(); save(); return; }
  if (getSetting('keepPlayed') !== '1' || isPodcastSong(song)) return;
  download([song], { reason: 'kept', quality: getSetting('dlQuality') });
}
// Free space under the storage limit by removing songs kept from listening (never liked or hand-picked ones).
// Returns false if it can't get under the limit. `headroom`: room to leave for the next download (about one song).
function makeRoom(_except, headroom = 12 * 1024 * 1024) {
  const limit = limitBytes();
  let used = usedBytes();
  if (used + headroom <= limit) { limitHit = false; return true; }
  const kept = Object.values(index).filter((d) => d.reason === 'kept').sort((x, y) => x.played - y.played);
  for (const d of kept) {
    if (used + headroom <= limit) break;
    used -= d.size || 0;
    removeDownload(d.song.id);
  }
  return used + headroom <= limit;
}
export function limitChanged() { limitHit = false; makeRoom(null, 0); emit(); pump(); }
export function markPlayed(id) { if (index[id]) { index[id].played = Date.now(); save(); } }

// Files deleted outside the app: forget them.
export async function verify() {
  if (!Files) return;
  for (const d of Object.values(index)) {
    const r = await Files.exists({ uri: d.uri }).catch(() => ({ exists: true }));
    if (!r.exists) delete index[d.song.id];
  }
  save();
  emit();
}

// Music files in the folder that Cortex didn't download (the user's own files): [{uri, name, size}]
export async function otherFiles() {
  if (!Files || !folder) return [];
  const { files } = await Files.list().catch(() => ({ files: [] }));
  const mine = new Set(Object.values(index).map((d) => d.uri));
  // same song already downloaded by Cortex (e.g. a copy from another app): show it once
  const songsHere = new Set(Object.values(index).map((d) => `${d.song.artist} - ${d.song.title}`.toLowerCase().split('/')[0]));
  return (files || []).filter((f) => !mine.has(f.uri) && !songsHere.has(f.name.replace(/( \(\d+\))?\.[^.]+$/, '').toLowerCase().split('/')[0]));
}
// A phone file as a playable "song" (title from the file name "Artist - Title.ext").
export function fileSong(f) {
  const base = f.name.replace(/\.[^.]+$/, '');
  const [a, ...t] = base.split(' - ');
  return { id: 'file:' + f.uri, title: t.length ? t.join(' - ') : base, artist: t.length ? a : 'On this phone', album: '', duration: 0, cover: '', local: f.uri };
}
export const fileSrc = (uri) => Capacitor.convertFileSrc(uri);

