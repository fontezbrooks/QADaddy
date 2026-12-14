// API tests for the demo site, run over real HTTP against `next start`.
// Ported from test/api.test.mjs (the old server.mjs site). The fixed bearer token is now a
// session cookie, and every asset and room belongs to the user who made it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const DEMO_DIR = fileURLToPath(new URL('..', import.meta.url));
const NEXT_BIN = join(DEMO_DIR, 'node_modules/next/dist/bin/next');
const HOST = '127.0.0.1';
const READY_TIMEOUT_MS = 30_000;
const POLL_MS = 100;
// Signs session cookies for the test servers only.
const TEST_SECRET = 'test-only-secret-not-used-anywhere-else';
// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: 'demo@example.com', password: 'demo-password' };
const PASSWORD = 'correct-horse-battery';

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const serverEnv = (dbFile, base) => ({
  ...process.env,
  DATABASE_FILE: dbFile,
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: base,
});

function build(dbFile) {
  const result = spawnSync(process.execPath, [NEXT_BIN, 'build'], {
    cwd: DEMO_DIR,
    env: serverEnv(dbFile, `http://${HOST}:3000`),
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`next build failed:\n${result.stdout}\n${result.stderr}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Starts `next start` on a free port with its own database file. Rejects if the server exits first. */
async function start(dbFile) {
  const port = await freePort();
  const base = `http://${HOST}:${port}`;
  const child = spawn(process.execPath, [NEXT_BIN, 'start', '-H', HOST, '-p', String(port)], {
    cwd: DEMO_DIR,
    env: serverEnv(dbFile, base),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const stop = async () => {
    child.kill();
    await exited;
  };

  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Server exited with code ${child.exitCode}:\n${output}`);
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`Server was not ready after ${READY_TIMEOUT_MS} ms:\n${output}`);
    }
    const isReady = await fetch(`${base}/sign-in`).then((response) => response.ok, () => false);
    if (isReady) return { base, stop };
    await sleep(POLL_MS);
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null; // Next.js answers 405 and unknown routes without a JSON body
  }
}

async function request(base, method, path, body, headers) {
  const hasBody = body !== undefined;
  const response = await fetch(base + path, {
    method,
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: { Origin: base, ...headers, ...(hasBody ? { 'Content-Type': 'application/json' } : {}) },
    body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  return { status: response.status, json: parseJson(await response.text()), setCookie: response.headers.getSetCookie() };
}

const makeClient = (base, cookie) => (method, path, body, headers = cookie ? { Cookie: cookie } : {}) =>
  request(base, method, path, body, headers);

/** Calls a Better Auth endpoint and returns the cookies it set as a Cookie header value. */
async function auth(base, path, body, headers = {}) {
  const result = await request(base, 'POST', `/api/auth${path}`, body, headers);
  return { ...result, cookie: result.setCookie.map((line) => line.split(';')[0]).join('; ') };
}

async function signUp(base, email) {
  const result = await auth(base, '/sign-up/email', { name: email.split('@')[0], email, password: PASSWORD });
  assert.equal(result.status, 200, `sign-up failed: ${JSON.stringify(result.json)}`);
  return result.cookie;
}

let dir;
let app;
let cookie;
let api;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'apidaddy-demo-'));
  if (!process.env.SKIP_BUILD) build(join(dir, 'build.db'));
  app = await start(join(dir, 'test.db'));
  cookie = await signUp(app.base, 'alice@example.com');
  api = makeClient(app.base, cookie);
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const CLOCK = { type: 'clock', name: 'Lobby clock', timezone: 'America/Chicago' };
const STREAM = { type: 'ip_stream', name: 'Door camera', url: 'rtsp://10.0.0.5/stream1' };
const VIDEO = { type: 'video', name: 'Welcome loop', url: 'https://example.com/welcome.mp4', durationSeconds: 90 };

async function createAsset(body = CLOCK, client = api) {
  const { status, json } = await client('POST', '/api/assets', body);
  assert.equal(status, 201);
  return json.data;
}

async function createRoom(name = 'Boardroom', client = api) {
  const { status, json } = await client('POST', '/api/rooms', { name });
  assert.equal(status, 201);
  return json.data;
}

// ---------- pages and sign-in ----------

test('serves the sign-in page to anyone and the app page only with a session', async () => {
  const signIn = await fetch(`${app.base}/sign-in`);
  assert.equal(signIn.status, 200);
  assert.match(signIn.headers.get('content-type'), /text\/html/);
  assert.match(await signIn.text(), /<title>/);

  const anonymous = await fetch(`${app.base}/`, { redirect: 'manual' });
  assert.equal(anonymous.status, 307);
  assert.match(anonymous.headers.get('location'), /\/sign-in$/);

  const home = await fetch(`${app.base}/`, { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>/);
});

test('rejects API calls without a valid session cookie', async () => {
  const anonymous = makeClient(app.base, null);
  const missing = await anonymous('GET', '/api/assets');
  assert.equal(missing.status, 401);
  assert.equal(typeof missing.json.error, 'string');
  assert.equal((await anonymous('POST', '/api/rooms', { name: 'Nope' })).status, 401);

  const forged = cookie.replace(/=.*/, '=forged-token.forged-signature');
  assert.equal((await makeClient(app.base, forged)('GET', '/api/assets')).status, 401);
});

test('the seeded demo user signs in and gets an HttpOnly session cookie', async () => {
  const signedIn = await auth(app.base, '/sign-in/email', DEMO_USER);
  assert.equal(signedIn.status, 200);
  assert.match(signedIn.setCookie.join('\n'), /session_token=[^;]+;.*HttpOnly/i);
  // SameSite=Lax keeps the cookie off cross-site POST and DELETE requests.
  assert.match(signedIn.setCookie.join('\n'), /session_token=[^;]+;.*SameSite=Lax/i);
  assert.equal((await makeClient(app.base, signedIn.cookie)('GET', '/api/assets')).status, 200);

  const wrong = await auth(app.base, '/sign-in/email', { ...DEMO_USER, password: 'wrong-password' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.cookie, '');
});

test('signing out ends the session', async () => {
  const carol = await signUp(app.base, 'carol@example.com');
  const client = makeClient(app.base, carol);
  assert.equal((await client('GET', '/api/assets')).status, 200);

  assert.equal((await auth(app.base, '/sign-out', {}, { Cookie: carol })).status, 200);
  assert.equal((await client('GET', '/api/assets')).status, 401);
});

// ---------- assets ----------

test('creates one asset of each type with a server-generated id', async () => {
  const clock = await createAsset(CLOCK);
  const stream = await createAsset(STREAM);
  const video = await createAsset(VIDEO);

  for (const asset of [clock, stream, video]) assert.match(asset.id, UUID_PATTERN);
  assert.equal(new Set([clock.id, stream.id, video.id]).size, 3);
  assert.equal(clock.timezone, 'America/Chicago');
  assert.equal(stream.url, 'rtsp://10.0.0.5/stream1');
  assert.equal(video.durationSeconds, 90);
});

test('ignores a client-supplied id and unknown fields', async () => {
  const asset = await createAsset({ ...CLOCK, id: 'mine', hacked: true, userId: 'someone-else' });
  assert.notEqual(asset.id, 'mine');
  assert.equal(asset.hacked, undefined);
  assert.equal(asset.userId, undefined);
});

test('lists assets, filters by type and fetches one by id', async () => {
  const clock = await createAsset(CLOCK);
  const video = await createAsset(VIDEO);

  const all = await api('GET', '/api/assets');
  const ids = all.json.data.map((asset) => asset.id);
  assert.ok(ids.includes(clock.id) && ids.includes(video.id));

  const videos = await api('GET', '/api/assets?type=video');
  assert.ok(videos.json.data.length > 0);
  assert.ok(videos.json.data.every((asset) => asset.type === 'video'));

  const one = await api('GET', `/api/assets/${clock.id}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.json.data, clock);

  const badFilter = await api('GET', '/api/assets?type=toaster');
  assert.equal(badFilter.status, 400);
});

test('rejects invalid asset input with 400', async () => {
  const invalidBodies = [
    {},
    { type: 'toaster', name: 'x' },
    { type: 'constructor', name: 'x' },
    { type: 'clock', timezone: 'UTC' },
    { type: 'clock', name: '   ', timezone: 'UTC' },
    { type: 'clock', name: 'x'.repeat(101), timezone: 'UTC' },
    { type: 'clock', name: 'No zone' },
    { type: 'clock', name: 'Bad zone', timezone: 'Mars/Olympus' },
    { type: 'ip_stream', name: 'No url' },
    { type: 'ip_stream', name: 'Bad url', url: 'not a url' },
    { type: 'video', name: 'Bad scheme', url: 'javascript:alert(1)' },
    { type: 'video', name: 'Bad duration', url: 'https://example.com/a.mp4', durationSeconds: -5 },
    { type: 'video', name: 'Text duration', url: 'https://example.com/a.mp4', durationSeconds: 'long' },
    [],
    'just a string',
  ];
  for (const body of invalidBodies) {
    const { status, json } = await api('POST', '/api/assets', body);
    assert.equal(status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.equal(typeof json.error, 'string');
  }
});

test('rejects malformed JSON and oversized bodies', async () => {
  const malformed = await api('POST', '/api/assets', '{"type": "clock",');
  assert.equal(malformed.status, 400);

  const oversized = await api('POST', '/api/rooms', { name: 'x'.repeat(200_000) });
  assert.equal(oversized.status, 413);
});

// ---------- rooms ----------

test('creates, lists, fetches and deletes rooms', async () => {
  const room = await createRoom('Studio A');
  assert.match(room.id, UUID_PATTERN);
  assert.deepEqual(room.assetIds, []);

  const list = await api('GET', '/api/rooms');
  assert.ok(list.json.data.some((item) => item.id === room.id));

  const one = await api('GET', `/api/rooms/${room.id}`);
  assert.deepEqual(one.json.data, room);

  const removed = await api('DELETE', `/api/rooms/${room.id}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.json.data.id, room.id);
  assert.equal((await api('GET', `/api/rooms/${room.id}`)).status, 404);
});

test('rejects invalid room input with 400', async () => {
  for (const body of [{}, { name: '' }, { name: 42 }, { name: 'x'.repeat(101) }]) {
    const { status } = await api('POST', '/api/rooms', body);
    assert.equal(status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
});

test('chain: create asset -> create room -> add asset to room', async () => {
  const asset = await createAsset(STREAM);
  const room = await createRoom('Chain room');

  const added = await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  assert.equal(added.status, 201);
  assert.deepEqual(added.json.data.assetIds, [asset.id]);

  const roomAssets = await api('GET', `/api/rooms/${room.id}/assets`);
  assert.equal(roomAssets.status, 200);
  assert.deepEqual(roomAssets.json.data, [asset]);

  const fetched = await api('GET', `/api/rooms/${room.id}`);
  assert.deepEqual(fetched.json.data.assetIds, [asset.id]);
});

test('one asset can be in several rooms and a room can hold several assets', async () => {
  const clock = await createAsset(CLOCK);
  const video = await createAsset(VIDEO);
  const first = await createRoom('First');
  const second = await createRoom('Second');

  for (const room of [first, second]) {
    assert.equal((await api('POST', `/api/rooms/${room.id}/assets`, { assetId: clock.id })).status, 201);
  }
  assert.equal((await api('POST', `/api/rooms/${first.id}/assets`, { assetId: video.id })).status, 201);

  assert.deepEqual((await api('GET', `/api/rooms/${first.id}`)).json.data.assetIds, [clock.id, video.id]);
  assert.deepEqual((await api('GET', `/api/rooms/${second.id}`)).json.data.assetIds, [clock.id]);
});

test('adding to a room fails clearly for unknown ids, bad input and duplicates', async () => {
  const asset = await createAsset();
  const room = await createRoom();

  const unknownRoom = await api('POST', `/api/rooms/${UNKNOWN_ID}/assets`, { assetId: asset.id });
  assert.equal(unknownRoom.status, 404);
  assert.match(unknownRoom.json.error, /room/i);

  const unknownAsset = await api('POST', `/api/rooms/${room.id}/assets`, { assetId: UNKNOWN_ID });
  assert.equal(unknownAsset.status, 404);
  assert.match(unknownAsset.json.error, /asset/i);

  assert.equal((await api('POST', `/api/rooms/${room.id}/assets`, {})).status, 400);
  assert.equal((await api('POST', `/api/rooms/${room.id}/assets`, { assetId: 7 })).status, 400);

  assert.equal((await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id })).status, 201);
  assert.equal((await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id })).status, 409);
});

test('removes an asset from a room without deleting the asset', async () => {
  const asset = await createAsset();
  const room = await createRoom();
  await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });

  const removed = await api('DELETE', `/api/rooms/${room.id}/assets/${asset.id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json.data.assetIds, []);
  assert.equal((await api('GET', `/api/assets/${asset.id}`)).status, 200);

  const again = await api('DELETE', `/api/rooms/${room.id}/assets/${asset.id}`);
  assert.equal(again.status, 404);
  assert.equal((await api('DELETE', `/api/rooms/${UNKNOWN_ID}/assets/${asset.id}`)).status, 404);
});

test('deleting an asset removes it from every room', async () => {
  const asset = await createAsset();
  const keep = await createAsset(VIDEO);
  const room = await createRoom();
  await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  await api('POST', `/api/rooms/${room.id}/assets`, { assetId: keep.id });

  const removed = await api('DELETE', `/api/assets/${asset.id}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.json.data.id, asset.id);
  assert.equal((await api('GET', `/api/assets/${asset.id}`)).status, 404);
  assert.deepEqual((await api('GET', `/api/rooms/${room.id}`)).json.data.assetIds, [keep.id]);
});

test('returns 404 for unknown ids and routes, 405 for unsupported methods', async () => {
  assert.equal((await api('GET', `/api/assets/${UNKNOWN_ID}`)).status, 404);
  assert.equal((await api('DELETE', `/api/assets/${UNKNOWN_ID}`)).status, 404);
  assert.equal((await api('GET', `/api/rooms/${UNKNOWN_ID}`)).status, 404);
  assert.equal((await api('DELETE', `/api/rooms/${UNKNOWN_ID}`)).status, 404);
  assert.equal((await api('GET', `/api/rooms/${UNKNOWN_ID}/assets`)).status, 404);
  assert.equal((await api('GET', '/api/nothing')).status, 404);
  assert.equal((await api('PUT', '/api/assets', {})).status, 405);
});

// ---------- ownership ----------

test("a user cannot see, change or use another user's assets and rooms", async () => {
  const asset = await createAsset(CLOCK);
  const room = await createRoom('Private room');
  await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });

  const bob = makeClient(app.base, await signUp(app.base, 'bob@example.com'));
  assert.deepEqual((await bob('GET', '/api/assets')).json.data, []);
  assert.deepEqual((await bob('GET', '/api/rooms')).json.data, []);

  assert.equal((await bob('GET', `/api/assets/${asset.id}`)).status, 404);
  assert.equal((await bob('DELETE', `/api/assets/${asset.id}`)).status, 404);
  assert.equal((await bob('GET', `/api/rooms/${room.id}`)).status, 404);
  assert.equal((await bob('GET', `/api/rooms/${room.id}/assets`)).status, 404);
  assert.equal((await bob('DELETE', `/api/rooms/${room.id}`)).status, 404);
  assert.equal((await bob('DELETE', `/api/rooms/${room.id}/assets/${asset.id}`)).status, 404);

  // Bob's own asset into Alice's room, and Alice's asset into Bob's own room.
  const bobAsset = await createAsset(VIDEO, bob);
  const bobRoom = await createRoom("Bob's room", bob);
  assert.equal((await bob('POST', `/api/rooms/${room.id}/assets`, { assetId: bobAsset.id })).status, 404);
  assert.equal((await bob('POST', `/api/rooms/${bobRoom.id}/assets`, { assetId: asset.id })).status, 404);

  assert.deepEqual((await api('GET', `/api/rooms/${room.id}`)).json.data.assetIds, [asset.id]);
  assert.ok(!(await api('GET', '/api/assets')).json.data.some((item) => item.id === bobAsset.id));
});

// ---------- storage ----------

test('saves data and sessions to the SQLite file and loads them after a restart', async () => {
  const dbFile = join(dir, 'restart.db');
  const first = await start(dbFile);
  let dave;
  let asset;
  let room;
  try {
    dave = await signUp(first.base, 'dave@example.com');
    const firstApi = makeClient(first.base, dave);
    asset = (await firstApi('POST', '/api/assets', CLOCK)).json.data;
    room = (await firstApi('POST', '/api/rooms', { name: 'Persistent' })).json.data;
    await firstApi('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  } finally {
    await first.stop();
  }

  const second = await start(dbFile);
  try {
    const secondApi = makeClient(second.base, dave);
    assert.deepEqual((await secondApi('GET', `/api/assets/${asset.id}`)).json.data, asset);
    assert.deepEqual((await secondApi('GET', `/api/rooms/${room.id}`)).json.data.assetIds, [asset.id]);
  } finally {
    await second.stop();
  }
});

test('refuses to start on a corrupt database file and leaves the file alone', async () => {
  const dbFile = join(dir, 'corrupt.db');
  const garbage = 'this is not a SQLite database\n'.repeat(200);
  writeFileSync(dbFile, garbage);

  await assert.rejects(start(dbFile), /database file/i);
  assert.equal(readFileSync(dbFile, 'utf8'), garbage);
});
