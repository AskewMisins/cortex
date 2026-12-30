// Android Auto (and other media browsers): Cortex's menus for the car screen, and what to play when one is tapped
// or asked for by voice ("play Kamelen on Cortex"). The car asks through the native music service (browse events).
import { api } from './api.js';
import * as P from './player.js';
import * as DL from './downloads.js';

const songs = new Map(); // song items listed in the car, by id
const item = (id, title, subtitle = '', o = {}) => ({ id, title, subtitle, ...o });
const shuffledStart = (list) => Math.floor(Math.random() * Math.max(1, list.length));

async function children(parent) {
  if (parent === 'root') {
    const dl = DL.downloaded().length;
    return [
      item('play:mix', 'Your Mix', '100 songs, fresh every time', { playable: true }),
      item('play:liked', 'Liked Songs', 'Shuffled', { playable: true }),
      item('mixes', 'Mixes', 'Gym, Chill, Driving, Party', { browsable: true }),
      item('playlists', 'Playlists', 'Yours', { browsable: true }),
      item('recent', 'Recently played', '', { browsable: true }),
      ...(dl ? [item('play:downloads', 'Downloads', `${dl} songs on this phone`, { playable: true })] : []),
    ];
  }
  if (parent === 'mixes') return (await api.mixes()).mixes.map((m) => item(`mix:${m.id}`, m.name, 'Mix', { playable: true }));
  if (parent === 'playlists') return (await api.playlists()).playlists.map((p) => item(`pl:${p.id}`, p.name, `${p.count} songs`, { playable: true }));
  if (parent === 'recent') {
    const r = await api.history(0, 20);
    return r.songs.map((s) => { songs.set(s.id, s); return item(`song:${s.id}`, s.title, s.artist, { playable: true }); });
  }
  return [];
}

async function playFromId(id) {
  try {
    if (id === 'play:mix') { const r = await api.mix(); P.playList(r.songs, 0, 'mix'); }
    else if (id === 'play:liked') { const r = await api.list('liked'); P.playList(r.songs, shuffledStart(r.songs), 'liked', { shuffle: true }); }
    else if (id === 'play:downloads') { const l = DL.downloaded().map((d) => d.song); P.playList(l, shuffledStart(l), 'downloads', { shuffle: true }); }
    else if (id.startsWith('mix:')) { const r = await api.themeMix(id.slice(4)); P.playList(r.songs, 0, id); }
    else if (id.startsWith('pl:')) { const r = await api.list('playlist', id.slice(3)); P.playList(r.songs, 0, `playlist:${id.slice(3)}`); }
    else if (id.startsWith('song:') && songs.has(id.slice(5))) P.playSong(songs.get(id.slice(5)));
  } catch {
    // no server (e.g. no signal in the car): fall back to what's on the phone
    const l = DL.downloaded().map((d) => d.song);
    if (l.length) P.playList(l, shuffledStart(l), 'downloads', { shuffle: true });
  }
}

// "Hey Google, play <x> on Cortex": first song match + radio; nothing said = Your Mix
async function voice(q) {
  if (!q?.trim()) return playFromId('play:mix');
  try {
    const r = await api.search(q.trim());
    if (r.songs[0]) return P.playSong(r.songs[0]);
  } catch { /* fall through */ }
  return playFromId('play:mix');
}

export function initCar() {
  const CM = P.nativeMedia;
  if (!CM) return;
  CM.addListener('browse', async ({ requestId, parentId }) => {
    let items;
    try { items = await children(parentId); } catch {
      items = parentId === 'root'
        ? [item('play:downloads', 'Downloads', 'No connection: play what’s on this phone', { playable: true })]
        : [item('none', 'Can’t reach your music server', 'Downloads still play', { playable: false })];
    }
    CM.browseResult({ requestId, items }).catch(() => {});
  });
  CM.addListener('action', (e) => {
    if (e.action === 'playFromId') playFromId(e.text || '');
    else if (e.action === 'search') voice(e.text || '');
  });
}
