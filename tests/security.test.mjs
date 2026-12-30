// Security tests for the Cortex server. No packages, no real music server:  node --test tests/
// Each test starts the server on a free port with a throwaway data folder, next to pretend Jellyfin servers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { musicFile } from '../server/loudness.js';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const cleanup = [];
after(() => { for (const f of cleanup.reverse()) f(); });

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });

// Pretend Jellyfin. evil: accepts every password and sends a web page as cover art.
async function fakeJellyfin({ evil = false, id = 'SAMEID123' } = {}) {
  const port = await freePort();
  const srv = http.createServer(async (q, r) => {
    let b = ''; for await (const c of q) b += c;
    const j = (o, code = 200) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    if (q.url.startsWith('/System/Info/Public')) return j({ ProductName: 'Jellyfin Server', Id: id, StartupWizardCompleted: true });
    if (q.url.startsWith('/Users/AuthenticateByName')) {
      const x = JSON.parse(b || '{}');
      if (!evil && x.Pw !== 'secret') return j({}, 401);
      return j({ AccessToken: evil ? 'evil' : 'good', User: { Id: 'u1', Name: x.Username } });
    }
    if (q.url.includes('/Images/')) { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<script>alert(1)</script>'); }
    if (q.url.includes('/Audio/') || q.url.includes('/Download')) { r.writeHead(200, { 'content-type': 'audio/mpeg' }); return r.end('ID3'); }
    j({ Items: [], TotalRecordCount: 0 });
  }).listen(port, '127.0.0.1');
  cleanup.push(() => srv.close());
  return `http://127.0.0.1:${port}`;
}

async function cortex(env = {}, prepare) {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), 'cortex-test-'));
  if (prepare) prepare(dir);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', DB_FILE: join(dir, 'cortex.db'), LYRICS_SEARCH: 'off', ...env },
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  cleanup.push(() => { child.kill(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/login-info'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  return { base, child, dir, log: () => log };
}

const login = (base, body, headers = {}) => fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ app: true, ...body }) });

test('1. a stranger\'s server with the same ids does not open another person\'s profile', async () => {
  const good = await fakeJellyfin();
  const evil = await fakeJellyfin({ evil: true }); // same server id as the good one
  const { base } = await cortex();
  const v = await login(base, { username: 'victim', password: 'secret', server: good });
  assert.equal(v.status, 200);
  assert.equal((await v.json()).username, 'victim');
  const a = await login(base, { username: 'victim', password: 'anything', server: evil });
  assert.equal(a.status, 200);
  assert.notEqual((await a.json()).username, 'victim', 'the attacker must get a profile of their own');
});

test('2. only pictures and sound pass through the media proxy', async () => {
  const evil = await fakeJellyfin({ evil: true, id: 'OTHER' });
  const { base } = await cortex();
  const r = await (await login(base, { username: 'eve', password: 'x', server: evil })).json();
  const H = { authorization: `Bearer ${r.token}` };
  const conn = (await (await fetch(base + '/api/servers', { headers: H })).json()).servers[0].id;
  const cover = await fetch(`${base}/rest/getCoverArt?id=${conn}~abc&mt=${r.mediaToken}`);
  assert.equal(cover.status, 502);
  assert.ok(!String(cover.headers.get('content-type')).includes('html'));
  assert.equal(cover.headers.get('x-content-type-options'), 'nosniff');
  const song = await fetch(`${base}/rest/stream?id=${conn}~abc&mt=${r.mediaToken}`);
  assert.equal(song.status, 200);
  assert.match(String(song.headers.get('content-type')), /^audio\//);
  assert.match(String(song.headers.get('content-security-policy')), /sandbox/);
  const page = await fetch(base + '/');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
});

test('3. broken requests get 400 and do not crash the server', async () => {
  const { base, child } = await cortex();
  const { port } = new URL(base);
  const raw = await new Promise((ok) => {
    const s = net.connect(Number(port), '127.0.0.1', () => s.write('GET // HTTP/1.1\r\nHost: x\r\n\r\n'));
    let d = ''; s.on('data', (c) => { d += c; s.end(); }); s.on('close', () => ok(d)); s.on('error', () => ok(d));
  });
  assert.match(raw, /^HTTP\/1\.1 400/);
  assert.equal((await fetch(base + '/%E0%A4%A')).status, 400);
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: 'sid=%E0%A4%A' } })).status, 401);
  assert.equal(child.exitCode, null, 'the server is still running');
  assert.equal((await fetch(base + '/api/login-info')).status, 200);
});

test('4. many wrong passwords at once: at most 10 get through', async () => {
  const good = await fakeJellyfin({ id: 'LIMIT' });
  const { base } = await cortex({ MUSIC_SERVER_URL: good });
  const codes = await Promise.all(Array.from({ length: 40 }, () => login(base, { username: 'victim', password: 'wrong' }).then((r) => r.status)));
  assert.ok(codes.filter((c) => c === 401).length <= 10, `401s: ${codes.filter((c) => c === 401).length}`);
  assert.ok(codes.includes(429));
});

test('5. behind a proxy the visitor cannot dodge the limit with his own X-Forwarded-For', async () => {
  const good = await fakeJellyfin({ id: 'PROXY' });
  const { base } = await cortex({ MUSIC_SERVER_URL: good, TRUST_PROXY: 'on' });
  const codes = [];
  for (let i = 0; i < 12; i++) {
    codes.push((await login(base, { username: 'victim', password: 'wrong' }, { 'x-forwarded-for': `10.0.0.${i}, 192.0.2.7` })).status);
  }
  assert.equal(codes.at(-1), 429, codes.join(' '));
});

test('6. loudness only reads files inside the music folder, and only from your own server', () => {
  assert.equal(musicFile('Artist/Album/01 Song.mp3', '/music'), '/music/Artist/Album/01 Song.mp3');
  assert.equal(musicFile('../../etc/passwd', '/music'), null);
  assert.equal(musicFile('/etc/passwd', '/music'), null);
  assert.equal(musicFile('', '/music'), null);
  const src = readFileSync(join(ROOT, 'server/index.js'), 'utf8');
  assert.match(src, /kind='navidrome' AND url=\?/, 'loudness uses only connections to MUSIC_SERVER_URL');
});

test('login only with your own music server when MUSIC_SERVER_URL is set', async () => {
  const good = await fakeJellyfin({ id: 'OWN' });
  const other = await fakeJellyfin({ evil: true, id: 'ELSE' });
  const { base } = await cortex({ MUSIC_SERVER_URL: good });
  assert.equal((await login(base, { username: 'a', password: 'b', server: other })).status, 403);
  assert.equal((await login(base, { username: 'a', password: 'secret' })).status, 200);
});

test('7. a new login never lands in a profile somebody else made (name squatting)', async () => {
  const fake = await fakeJellyfin({ evil: true, id: 'SQUAT' });
  const real = await fakeJellyfin({ id: 'REAL' });
  const host = new URL(real).host;
  const { base } = await cortex();
  // the stranger takes both "bob" and the fallback name the real bob would get
  const s1 = await (await login(base, { username: 'bob', password: 'x', server: fake })).json();
  const s2 = await (await login(base, { username: `bob@${host}`, password: 'x', server: fake })).json();
  assert.equal(s2.username, `bob@${host}`);
  const b = await (await login(base, { username: 'bob', password: 'secret', server: real })).json();
  assert.ok(![s1.username, s2.username].includes(b.username), `real bob got ${b.username}`);
  // the stranger's sessions don't see the real bob's server
  for (const t of [s1.token, s2.token]) {
    const list = (await (await fetch(base + '/api/servers', { headers: { authorization: `Bearer ${t}` } })).json()).servers;
    assert.ok(list.every((c) => c.url !== real));
  }
});

test('8. the data folder and database are private (700/600), also when an older version made them open', async () => {
  const { base, dir } = await cortex({}, (d) => {
    // what older versions left behind: everything readable for every user on the machine
    chmodSync(d, 0o775);
    new DatabaseSync(join(d, 'cortex.db')).close();
    writeFileSync(join(d, 'cover.key'), 'a'.repeat(64));
    for (const f of ['cortex.db', 'cover.key']) chmodSync(join(d, f), 0o644);
  });
  const good = await fakeJellyfin();
  assert.equal((await login(base, { username: 'u', password: 'secret', server: good })).status, 200); // writes -wal/-shm
  const mode = (f) => (statSync(join(dir, f)).mode & 0o777).toString(8);
  assert.equal(mode(''), '700');
  for (const f of ['cortex.db', 'cortex.db-wal', 'cortex.db-shm', 'cover.key']) assert.equal(mode(f), '600', f);
});

test('9. a login unused for a year is refused and removed; one in use keeps working', async () => {
  const good = await fakeJellyfin();
  const { base, dir } = await cortex({ MUSIC_SERVER_URL: good });
  const a = await (await login(base, { username: 'old', password: 'secret' })).json();
  const b = await (await login(base, { username: 'used', password: 'secret' })).json();
  const db = new DatabaseSync(join(dir, 'cortex.db'));
  const day = 24 * 3600_000;
  db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(Date.now() - 366 * day, a.token);
  db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(Date.now() - 364 * day, b.token);
  const me = (t) => fetch(base + '/api/me', { headers: { authorization: `Bearer ${t}` } }).then((r) => r.status);
  assert.equal(await me(a.token), 401);
  assert.equal(db.prepare('SELECT count(*) n FROM sessions WHERE id=?').get(a.token).n, 0, 'old session removed');
  assert.equal((await fetch(`${base}/rest/stream?id=x&mt=${a.mediaToken}`)).status, 401, 'old media token refused');
  assert.equal(await me(b.token), 200);
  assert.ok(Date.now() - db.prepare('SELECT last_seen FROM sessions WHERE id=?').get(b.token).last_seen < 60_000, 'use renews the year');
  db.close();
});

test('10. a browser login that is used gets a fresh year-long cookie', async () => {
  const good = await fakeJellyfin();
  const { base, dir } = await cortex({ MUSIC_SERVER_URL: good });
  const r = await login(base, { username: 'web', password: 'secret', app: false });
  const sid = /sid=([a-f0-9]{64})/.exec(r.headers.get('set-cookie'))[1];
  const db = new DatabaseSync(join(dir, 'cortex.db'));
  db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(Date.now() - 200 * 24 * 3600_000, sid);
  const me = await fetch(base + '/api/me', { headers: { cookie: `sid=${sid}` } });
  assert.equal(me.status, 200);
  assert.match(me.headers.get('set-cookie') || '', new RegExp(`sid=${sid};.*Max-Age=31536000`));
  db.close();
});
