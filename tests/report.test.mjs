// "Report a problem" must never contain private details. Run: node --test tests/
// Puts names, addresses, tokens, titles, search text and file names into every place a report reads from,
// then checks none of them come out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, clean, makeStep, pushStep, stepText, lastStop, shouldAsk, KEEP_MS } from '../web/src/report-core.mjs';

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const SECRETS = {
  user: 'Robin', server: 'homeserver', tailnet: 'tail0a1b2c', mail: 'someone.private@example.org',
  ip4: '100.74.12.34', lan: '192.168.1.20', ip6: 'fd7a:115c:a1e0::1234', token: ['made', 'Up9xQ7f3k2', 'LmP9zT4w8R'].join(''),
  hex: '9f86d081884c7d659a2feaa0c55ad015', song: 'Gold Digger', artist: 'Kanye West', playlist: 'Gym Bangers',
  search: 'norwegian rap 2019', file: 'Gold Digger.mp3', folder: 'emulated', jellyfinHost: 'jelly.example.org',
  quoted: 'my secret playlist', cookie: 'sid=abc123def456ghi789',
};

const dirty = [
  `TypeError: Cannot read properties of undefined (reading 'Gold Digger') at http://homeserver:4533/rest/stream?u=Robin&t=${SECRETS.token}`,
  `fetch failed for https://homeserver.tail0a1b2c.ts.net:8457/api/search?q=norwegian%20rap%202019`,
  `connect ECONNREFUSED ${SECRETS.ip4}:4533 and ${SECRETS.lan}:8096 and [${SECRETS.ip6}]:80`,
  `mail ${SECRETS.mail} failed`,
  `Could not open /storage/emulated/0/Music/Kanye West - Gold Digger.mp3`,
  `content://com.android.externalstorage.documents/tree/primary%3AMusic`,
  `C:\\Users\\Robin\\Music\\song.flac`,
  `playlist "my secret playlist" not found`,
  `hash ${SECRETS.hex} and cookie ${SECRETS.cookie}`,
  `server jelly.example.org did not answer`,
  `search norwegian rap 2019 gave nothing`,
  `Unhandled: playlist Gym Bangers by Robin`,
];

const known = [SECRETS.user, SECRETS.server, SECRETS.song, SECRETS.artist, SECRETS.playlist, SECRETS.search];

function check(text) {
  for (const [what, v] of Object.entries(SECRETS)) {
    assert.ok(!text.toLowerCase().includes(v.toLowerCase()), `report contains ${what}: ${v}\n---\n${text}`);
  }
  assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(text), 'an IP address got through');
  assert.ok(!/https?:\/\//i.test(text), 'an address got through');
}

test('clean() removes every kind of private detail', () => {
  for (const d of dirty) check(clean(d, known));
});

test('clean() keeps what helps: error types and code names', () => {
  const c = clean('java.lang.IllegalStateException: MediaPlaybackService.onStartCommand failed, can\'t reach the server', []);
  assert.match(c, /java\.lang\.IllegalStateException/);
  assert.match(c, /can't reach the server/);
  assert.equal(clean('android.app.ContextImpl.startServiceCommon (line 1945)'), 'android.app.ContextImpl.startServiceCommon (line 1945)');
});

test('steps only come from the fixed list, with at most a number', () => {
  assert.equal(makeStep('user typed Kanye West', 1, NOW), null);
  assert.equal(makeStep('opened', 'Gym Bangers', NOW), null);
  assert.equal(makeStep('stream_stalled', 'Gold Digger', NOW), null);
  assert.equal(makeStep('server_status', '502 homeserver', NOW), null);
  assert.equal(stepText(makeStep('stream_stalled', 8.4, NOW)), 'stream stalled 8 s');
  assert.equal(stepText(makeStep('server_status', 502, NOW)), 'server answered 502');
  assert.equal(stepText(makeStep('opened', 'player', NOW)), 'opened player');
  // a step changed on the phone (storage edited by hand) is dropped
  assert.deepEqual(pushStep([{ t: NOW, k: 'opened', p: 'Gold Digger' }, { t: NOW, k: 'hack', x: 'Askew' }], null, NOW), []);
});

test('only the last 60 steps and nothing older than 7 days', () => {
  let list = [{ t: NOW - KEEP_MS - 1, k: 'paused' }];
  for (let i = 0; i < 80; i++) list = pushStep(list, makeStep('next', null, NOW + i), NOW + i);
  assert.equal(list.length, 60);
  assert.ok(list.every((s) => s.k === 'next'));
});

test('a full report with private details everywhere leaks none of them', () => {
  const steps = [];
  for (const k of ['app_started', 'login_ok', 'song_started', 'paused', 'next']) steps.push(makeStep(k, null, NOW - 5000));
  steps.push(makeStep('stream_stalled', 8, NOW - 4000), makeStep('server_status', 502, NOW - 3000), makeStep('opened', 'search', NOW - 2000));
  steps.push({ t: NOW - 1000, k: 'opened', p: 99, extra: SECRETS.search });
  const report = buildReport({
    app: 'Cortex', appVersion: '1.0', serverVersion: '1.0', connection: 'Wi-Fi', known,
    phone: {
      model: 'Google Pixel 7', android: '15', sdk: 35, webview: '131.0.6778.39', memFree: 2.1e9, memTotal: 7.6e9,
      storageFree: 40e9, storageTotal: 110e9,
      crash: { kind: 'java', t: NOW - 60000, type: 'java.lang.RuntimeException', msg: dirty[0],
        frames: ['io.github.askewmisins.cortex.CortexFilesPlugin.download:120', `at ${dirty[4]}`], cause: dirty[2] },
      exits: [{ t: NOW - 60000, reason: 'crash', desc: dirty[1] }],
    },
    errors: dirty.map((m, i) => ({ t: NOW - i, kind: i % 2 ? 'promise' : 'error', msg: m, stack: [dirty[(i + 3) % dirty.length]] })),
    steps,
  }, NOW);
  check(report);
  assert.match(report, /stream stalled 8 s/);
  assert.match(report, /server answered 502/);
  assert.match(report, /Google Pixel 7, Android 15/);
  assert.match(report, /java\.lang\.RuntimeException/);
});

test('ask "Cortex stopped last time" once per crash, and only for real crashes', () => {
  assert.equal(lastStop({ exits: [{ t: NOW - 1000, reason: 'closed by the user' }] }, NOW), null);
  assert.equal(lastStop({ exits: [{ t: NOW - KEEP_MS - 1, reason: 'crash' }] }, NOW), null);
  assert.equal(lastStop({ crash: { t: NOW - 10 }, exits: [{ t: NOW - 500, reason: 'not responding' }] }, NOW).id, `c${NOW - 10}`);
});

test('a hidden server name takes its port with it, and a hidden path leaves no leftovers', () => {
  const out = clean('Failed to load Glass Garden from homeserver:4597 at 10.0.2.2:4597 file /storage/emulated/0/Music/Glass Garden.mp3', ['Glass Garden', 'homeserver']);
  assert.ok(!/4597/.test(out), out);
  assert.ok(!/Glass|homeserver|emulated|\.mp3|\]\]/.test(out), out);
});

test('one crash asks once, even though the app and Android both write it down; a Clear silences older ones', () => {
  const NOW = Date.UTC(2026, 11, 30, 8, 0);
  const phone = { crash: { t: NOW - 60000 }, exits: [{ t: NOW - 59950, reason: 'crash' }] };
  const first = lastStop(phone, NOW);
  assert.ok(shouldAsk(first, 0));
  // asked: the app's note is cleared, Android's record of the same crash is all that is left
  const after = lastStop({ exits: phone.exits }, NOW);
  assert.ok(!shouldAsk(after, first.t));
  // a Clear (asked = time of the Clear) silences everything before it
  assert.ok(!shouldAsk(after, NOW - 1000));
  // a new crash later asks again
  assert.ok(shouldAsk(lastStop({ exits: [{ t: NOW + 120000, reason: 'crash' }] }, NOW + 130000), first.t));
});
