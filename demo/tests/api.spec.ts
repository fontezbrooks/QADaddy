// API tests for the demo site, run over real HTTP against `next start`.
// Ported from the tests of the first demo site, which had no sign-in. Its fixed bearer token is now a
// session cookie, and every asset and room belongs to the user who made it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get, parse, text as textOf } from '../../extension/test/helpers.ts';
import { type Item, itemOf, itemsOf } from './reading.ts';
import { type Site, build, start } from './site.ts';

// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: 'demo@example.com', password: 'demo-password' };
const PASSWORD = 'correct-horse-battery';

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** An answer of the site. `json` is null when its body is none. */
interface Answer { status: number; json: unknown; setCookie: string[] }
/** Sends a call and gives the answer. `body` is sent as JSON, or as it is when it is text. */
type Client = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Answer>;

const errorOf = ({ json }: Answer): string => textOf(get(json, 'error'), 'the error');

function parseJson(text: string): unknown {
  try {
    return parse(text);
  } catch {
    return null; // Next.js answers 405 and unknown routes without a JSON body
  }
}

async function request(base: string, method: string, path: string, body: unknown, headers: Record<string, string>): Promise<Answer> {
  const hasBody = body !== undefined;
  const response = await fetch(base + path, {
    method,
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: { Origin: base, ...headers, ...(hasBody ? { 'Content-Type': 'application/json' } : {}) },
    ...(hasBody ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  return { status: response.status, json: parseJson(await response.text()), setCookie: response.headers.getSetCookie() };
}

/** Sends the session cookie, and the CSRF token when one is given. Without the token only reads work. */
const makeClient = (base: string, cookie: string | null, csrfToken?: string): Client => {
  const defaults: Record<string, string> = { ...(cookie ? { Cookie: cookie } : {}), ...(csrfToken === undefined ? {} : { 'X-CSRF-Token': csrfToken }) };
  return (method, path, body, headers = defaults) => request(base, method, path, body, headers);
};

async function fetchCsrfToken(base: string, cookie: string): Promise<string> {
  const { status, json } = await makeClient(base, cookie)('GET', '/api/csrf');
  assert.equal(status, 200, `no CSRF token: ${JSON.stringify(json)}`);
  return textOf(get(json, 'data', 'csrfToken'), 'the CSRF token');
}

/** A client that can write: it sends the session's own CSRF token. */
const clientFor = async (base: string, cookie: string): Promise<Client> => makeClient(base, cookie, await fetchCsrfToken(base, cookie));

/** Calls a Better Auth endpoint and returns the cookies it set as a Cookie header value. */
async function auth(base: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Answer & { cookie: string }> {
  const result = await request(base, 'POST', `/api/auth${path}`, body, headers);
  return { ...result, cookie: result.setCookie.map((line) => line.split(';')[0]).join('; ') };
}

async function signUp(base: string, email: string): Promise<string> {
  const result = await auth(base, '/sign-up/email', { name: email.split('@')[0], email, password: PASSWORD });
  assert.equal(result.status, 200, `sign-up failed: ${JSON.stringify(result.json)}`);
  return result.cookie;
}

let dir: string;
let app: Site;
let cookie: string;
let api: Client;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-demo-'));
  if (!process.env.SKIP_BUILD) build(join(dir, 'build.db'));
  // The rate limit is off: these tests sign up and sign in more often than 3 times in 10 seconds.
  app = await start(join(dir, 'test.db'), { AUTH_RATE_LIMIT: 'off' });
  cookie = await signUp(app.base, 'alice@example.com');
  api = await clientFor(app.base, cookie);
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const CLOCK = { type: 'clock', name: 'Lobby clock', timezone: 'America/Chicago' };
const STREAM = { type: 'ip_stream', name: 'Door camera', url: 'rtsp://10.0.0.5/stream1' };
const VIDEO = { type: 'video', name: 'Welcome loop', url: 'https://example.com/welcome.mp4', durationSeconds: 90 };

async function createAsset(body: object = CLOCK, client = api): Promise<Item> {
  const { status, json } = await client('POST', '/api/assets', body);
  assert.equal(status, 201);
  return itemOf(get(json, 'data'));
}

async function createRoom(name = 'Boardroom', client = api): Promise<Item> {
  const { status, json } = await client('POST', '/api/rooms', { name });
  assert.equal(status, 201);
  return itemOf(get(json, 'data'));
}

// ---------- pages and sign-in ----------

test('serves the sign-in page to anyone and the app page only with a session', async () => {
  const signIn = await fetch(`${app.base}/sign-in`);
  assert.equal(signIn.status, 200);
  assert.match(signIn.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await signIn.text(), /<title>/);

  const anonymous = await fetch(`${app.base}/`, { redirect: 'manual' });
  assert.equal(anonymous.status, 307);
  assert.match(anonymous.headers.get('location') ?? '', /\/sign-in$/);

  const home = await fetch(`${app.base}/`, { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>/);
});

test('rejects API calls without a valid session cookie', async () => {
  const anonymous = makeClient(app.base, null);
  const missing = await anonymous('GET', '/api/assets');
  assert.equal(missing.status, 401);
  assert.equal(typeof get(missing.json, 'error'), 'string');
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

// ---------- CSRF token ----------

test('a write without the CSRF token is 403; reads need no token', async () => {
  const noToken = makeClient(app.base, cookie);
  const asset = await createAsset();
  const room = await createRoom('Guarded');
  assert.equal((await noToken('GET', '/api/assets')).status, 200);
  assert.equal((await noToken('GET', `/api/rooms/${room.id}`)).status, 200);

  const writes: [method: string, path: string, body?: object][] = [
    ['POST', '/api/assets', CLOCK],
    ['POST', '/api/rooms', { name: 'No token' }],
    ['POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id }],
    ['DELETE', `/api/rooms/${room.id}/assets/${asset.id}`],
    ['DELETE', `/api/assets/${asset.id}`],
    ['DELETE', `/api/rooms/${room.id}`],
  ];
  for (const [method, path, body] of writes) {
    const refused = await noToken(method, path, body);
    assert.equal(refused.status, 403, `expected 403 for ${method} ${path}`);
    assert.match(errorOf(refused), /X-CSRF-Token/);
  }
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}`)).json, 'data'), room, 'nothing was changed');
  assert.equal((await api('GET', `/api/assets/${asset.id}`)).status, 200);
});

test('the CSRF token is given to a signed-in user only and stays the same for the session', async () => {
  assert.equal((await makeClient(app.base, null)('GET', '/api/csrf')).status, 401);

  const token = await fetchCsrfToken(app.base, cookie);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(await fetchCsrfToken(app.base, cookie), token);
  assert.equal((await makeClient(app.base, cookie, token)('POST', '/api/rooms', { name: 'With token' })).status, 201);
});

test("another session's CSRF token, or one that is not a token, is refused", async () => {
  const token = await fetchCsrfToken(app.base, cookie);
  const erinToken = await fetchCsrfToken(app.base, await signUp(app.base, 'erin@example.com'));
  assert.notEqual(erinToken, token);

  for (const wrong of [erinToken, '', 'nope', token.slice(1), `${token}0`, token.toUpperCase()]) {
    const refused = await makeClient(app.base, cookie, wrong)('POST', '/api/rooms', { name: 'Wrong token' });
    assert.equal(refused.status, 403, `expected 403 for the token ${JSON.stringify(wrong)}`);
  }
  assert.ok(!itemsOf(get((await api('GET', '/api/rooms')).json, 'data')).some((room) => room.name === 'Wrong token'));
});

test('a stale CSRF token, from a session that has ended, is refused in the next session', async () => {
  const email = 'frank@example.com';
  const first = await signUp(app.base, email);
  const stale = await fetchCsrfToken(app.base, first);
  assert.equal((await makeClient(app.base, first, stale)('POST', '/api/rooms', { name: 'First session' })).status, 201);

  assert.equal((await auth(app.base, '/sign-out', {}, { Cookie: first })).status, 200);
  const second = (await auth(app.base, '/sign-in/email', { email, password: PASSWORD })).cookie;
  assert.equal((await makeClient(app.base, second, stale)('POST', '/api/rooms', { name: 'Stale token' })).status, 403);

  const current = await fetchCsrfToken(app.base, second);
  assert.notEqual(current, stale);
  assert.equal((await makeClient(app.base, second, current)('POST', '/api/rooms', { name: 'Second session' })).status, 201);
});

test("Better Auth's own routes ask for no CSRF token", async () => {
  const grace = await signUp(app.base, 'grace@example.com');
  assert.equal((await auth(app.base, '/sign-out', {}, { Cookie: grace })).status, 200);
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
  const ids = itemsOf(get(all.json, 'data')).map((asset) => asset.id);
  assert.ok(ids.includes(clock.id) && ids.includes(video.id));

  const videos = await api('GET', '/api/assets?type=video');
  assert.ok(itemsOf(get(videos.json, 'data')).length > 0);
  assert.ok(itemsOf(get(videos.json, 'data')).every((asset) => asset.type === 'video'));

  const one = await api('GET', `/api/assets/${clock.id}`);
  assert.equal(one.status, 200);
  assert.deepEqual(get(one.json, 'data'), clock);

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
    assert.equal(typeof get(json, 'error'), 'string');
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
  assert.ok(itemsOf(get(list.json, 'data')).some((item) => item.id === room.id));

  const one = await api('GET', `/api/rooms/${room.id}`);
  assert.deepEqual(get(one.json, 'data'), room);

  const removed = await api('DELETE', `/api/rooms/${room.id}`);
  assert.equal(removed.status, 200);
  assert.equal(get(removed.json, 'data', 'id'), room.id);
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
  assert.deepEqual(get(added.json, 'data', 'assetIds'), [asset.id]);

  const roomAssets = await api('GET', `/api/rooms/${room.id}/assets`);
  assert.equal(roomAssets.status, 200);
  assert.deepEqual(get(roomAssets.json, 'data'), [asset]);

  const fetched = await api('GET', `/api/rooms/${room.id}`);
  assert.deepEqual(get(fetched.json, 'data', 'assetIds'), [asset.id]);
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

  assert.deepEqual(get((await api('GET', `/api/rooms/${first.id}`)).json, 'data', 'assetIds'), [clock.id, video.id]);
  assert.deepEqual(get((await api('GET', `/api/rooms/${second.id}`)).json, 'data', 'assetIds'), [clock.id]);
});

test('adding to a room fails clearly for unknown ids, bad input and duplicates', async () => {
  const asset = await createAsset();
  const room = await createRoom();

  const unknownRoom = await api('POST', `/api/rooms/${UNKNOWN_ID}/assets`, { assetId: asset.id });
  assert.equal(unknownRoom.status, 404);
  assert.match(errorOf(unknownRoom), /room/i);

  const unknownAsset = await api('POST', `/api/rooms/${room.id}/assets`, { assetId: UNKNOWN_ID });
  assert.equal(unknownAsset.status, 404);
  assert.match(errorOf(unknownAsset), /asset/i);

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
  assert.deepEqual(get(removed.json, 'data', 'assetIds'), []);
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
  assert.equal(get(removed.json, 'data', 'id'), asset.id);
  assert.equal((await api('GET', `/api/assets/${asset.id}`)).status, 404);
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}`)).json, 'data', 'assetIds'), [keep.id]);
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

  const bob = await clientFor(app.base, await signUp(app.base, 'bob@example.com'));
  assert.deepEqual(get((await bob('GET', '/api/assets')).json, 'data'), []);
  assert.deepEqual(get((await bob('GET', '/api/rooms')).json, 'data'), []);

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

  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}`)).json, 'data', 'assetIds'), [asset.id]);
  assert.ok(!itemsOf(get((await api('GET', '/api/assets')).json, 'data')).some((item) => item.id === bobAsset.id));
});

// ---------- API keys ----------
//
// Better Auth's API key plugin serves create, list and delete under /api/auth/api-key. They take the
// session cookie. The API of this site then takes the key in X-Api-Key in place of the cookie.

const KEY_PATTERN = /^[0-9a-f]{64}$/;
const UNKNOWN_KEY = 'f'.repeat(64);
const KEY_CALLS_IN_A_ROW = 12; // more than the plugin's default limit of 10 requests a day for one key

async function createKey(sessionCookie = cookie, name = 'Test key'): Promise<Item & { key: string }> {
  const result = await auth(app.base, '/api-key/create', { name }, { Cookie: sessionCookie });
  assert.equal(result.status, 200, `no API key: ${JSON.stringify(result.json)}`);
  return { ...itemOf(result.json), key: textOf(get(result.json, 'key'), 'the key') };
}

const revokeKey = (keyId: string, sessionCookie = cookie) => auth(app.base, '/api-key/delete', { keyId }, { Cookie: sessionCookie });

/** Sends the key, with no cookie and no CSRF token. `extra` adds headers. */
const keyClient = (key: string, extra: Record<string, string> = {}, base = app.base): Client => (method, path, body) =>
  request(base, method, path, body, { 'X-Api-Key': key, ...extra });

test('a signed-in user creates an API key, which is returned once and never listed', async () => {
  const created = await createKey(cookie, 'Shown once');

  // 64 hex characters: 12 or more URL-safe characters with a letter and a digit, so the recorder links it.
  assert.match(created.key, KEY_PATTERN);
  assert.equal(created.name, 'Shown once');
  const list = await request(app.base, 'GET', '/api/auth/api-key/list', undefined, { Cookie: cookie });
  assert.equal(list.status, 200);
  assert.ok(itemsOf(get(list.json, 'apiKeys')).some((item) => item.id === created.id && item.name === 'Shown once'));
  assert.ok(!JSON.stringify(list.json).includes(created.key), 'the list does not hold the key');
  assert.equal((await auth(app.base, '/api-key/create', { name: 'No session' })).status, 401);
});

test('an API key with no cookie reads and writes its owner\'s data, and needs no CSRF token', async () => {
  const withKey = keyClient((await createKey()).key);

  const asset = await withKey('POST', '/api/assets', CLOCK);
  const room = await withKey('POST', '/api/rooms', { name: 'Made with a key' });
  const added = await withKey('POST', `/api/rooms/${get(room.json, 'data', 'id')}/assets`, { assetId: get(asset.json, 'data', 'id') });

  assert.deepEqual([asset.status, room.status, added.status], [201, 201, 201]);
  assert.deepEqual(asset.setCookie, [], 'a key does not start a session');
  assert.deepEqual(get((await api('GET', `/api/rooms/${get(room.json, 'data', 'id')}`)).json, 'data', 'assetIds'), [get(asset.json, 'data', 'id')]);
  assert.equal((await withKey('DELETE', `/api/rooms/${get(room.json, 'data', 'id')}`)).status, 200);
  assert.ok(itemsOf(get((await withKey('GET', '/api/assets')).json, 'data')).some((item) => item.id === get(asset.json, 'data', 'id')));
});

test('one key works for many calls in a row', async () => {
  const withKey = keyClient((await createKey()).key);

  for (let call = 0; call < KEY_CALLS_IN_A_ROW; call += 1) assert.equal((await withKey('GET', '/api/assets')).status, 200);
});

test('an unknown key, an empty key and a revoked key are 401', async () => {
  const created = await createKey();
  const withKey = keyClient(created.key);
  assert.equal((await withKey('GET', '/api/assets')).status, 200);

  for (const wrong of [UNKNOWN_KEY, '', created.key.slice(0, -1), `${created.key}0`]) {
    const refused = await keyClient(wrong)('GET', '/api/assets');
    assert.equal(refused.status, 401, `key "${wrong}"`);
    assert.match(errorOf(refused), /API key/);
  }
  assert.equal((await keyClient(UNKNOWN_KEY)('POST', '/api/rooms', { name: 'Unknown key' })).status, 401);

  assert.equal((await revokeKey(created.id)).status, 200);
  assert.equal((await withKey('GET', '/api/assets')).status, 401);
  assert.equal((await withKey('POST', '/api/rooms', { name: 'Revoked key' })).status, 401);
  assert.ok(!itemsOf(get((await api('GET', '/api/rooms')).json, 'data')).some((room) => /key$/.test(String(room.name))), 'nothing was created');
});

test("a key sees and changes only its owner's data", async () => {
  const asset = await createAsset(CLOCK);
  const room = await createRoom('Not for other keys');
  const carolCookie = await signUp(app.base, 'key-carol@example.com');
  const carol = keyClient((await createKey(carolCookie)).key);

  assert.deepEqual(get((await carol('GET', '/api/assets')).json, 'data'), []);
  assert.deepEqual(get((await carol('GET', '/api/rooms')).json, 'data'), []);
  assert.equal((await carol('GET', `/api/assets/${asset.id}`)).status, 404);
  assert.equal((await carol('DELETE', `/api/assets/${asset.id}`)).status, 404);
  assert.equal((await carol('DELETE', `/api/rooms/${room.id}`)).status, 404);
  const carolAsset = itemOf(get((await carol('POST', '/api/assets', VIDEO)).json, 'data'));
  assert.equal((await carol('POST', `/api/rooms/${room.id}/assets`, { assetId: carolAsset.id })).status, 404);

  assert.deepEqual(itemsOf(get((await carol('GET', '/api/assets')).json, 'data')).map((item) => item.id), [carolAsset.id]);
  assert.ok(!itemsOf(get((await api('GET', '/api/assets')).json, 'data')).some((item) => item.id === carolAsset.id));
  assert.equal((await api('GET', `/api/assets/${asset.id}`)).status, 200);
});

test("a user cannot list or revoke another user's key", async () => {
  const created = await createKey();
  const erin = await signUp(app.base, 'key-erin@example.com');

  const revoked = await revokeKey(created.id, erin);
  const list = await request(app.base, 'GET', '/api/auth/api-key/list', undefined, { Cookie: erin });

  assert.equal(revoked.status, 404);
  assert.deepEqual(get(list.json, 'apiKeys'), []);
  assert.equal((await keyClient(created.key)('GET', '/api/assets')).status, 200, 'the key still works');
});

test('the calls that manage keys take the session cookie from this origin only, never a key', async () => {
  const created = await createKey();
  const fromElsewhere = { Cookie: cookie, Origin: 'https://other.example' };

  // Better Auth refuses a POST with a cookie from another origin: that is what stands in for the CSRF token here.
  assert.equal((await auth(app.base, '/api-key/create', { name: 'Forged' }, fromElsewhere)).status, 403);
  assert.equal((await auth(app.base, '/api-key/delete', { keyId: created.id }, fromElsewhere)).status, 403);
  // A key cannot make or list keys.
  assert.equal((await auth(app.base, '/api-key/create', { name: 'By key' }, { 'X-Api-Key': created.key })).status, 401);
  assert.equal((await request(app.base, 'GET', '/api/auth/api-key/list', undefined, { 'X-Api-Key': created.key })).status, 401);

  const list = await request(app.base, 'GET', '/api/auth/api-key/list', undefined, { Cookie: cookie });
  assert.ok(itemsOf(get(list.json, 'apiKeys')).some((item) => item.id === created.id), 'the key was not deleted');
  assert.ok(!itemsOf(get(list.json, 'apiKeys')).some((item) => ['Forged', 'By key'].includes(String(item.name))), 'no key was made');
});

test('a write with the cookie and no key still needs the CSRF token, also for a user who has a key', async () => {
  await createKey();
  const noToken = makeClient(app.base, cookie);
  const before = get((await api('GET', '/api/rooms')).json, 'data');

  assert.equal((await noToken('POST', '/api/rooms', { name: 'Cookie, no token' })).status, 403);
  assert.deepEqual(get((await api('GET', '/api/rooms')).json, 'data'), before);
});

test('when a key is sent it decides alone: the cookie next to it is not looked at', async () => {
  const frank = await signUp(app.base, 'key-frank@example.com');
  const frankKey = (await createKey(frank)).key;
  const before = get((await api('GET', '/api/rooms')).json, 'data');

  // Alice's cookie with Frank's key and no CSRF token: the room is Frank's, as the key says.
  const made = await keyClient(frankKey, { Cookie: cookie })('POST', '/api/rooms', { name: "Frank's, by key" });
  // Alice's cookie with a key that does not exist: refused, the cookie does not step in.
  const refused = await keyClient(UNKNOWN_KEY, { Cookie: cookie })('GET', '/api/assets');
  // Alice's cookie and her token with a key that does not exist: refused too.
  const refusedWrite = await keyClient(UNKNOWN_KEY, { Cookie: cookie, 'X-CSRF-Token': await fetchCsrfToken(app.base, cookie) })('POST', '/api/rooms', { name: 'Bad key' });

  assert.equal(made.status, 201);
  assert.deepEqual(itemsOf(get((await keyClient(frankKey)('GET', '/api/rooms')).json, 'data')).map((room) => room.id), [get(made.json, 'data', 'id')]);
  assert.equal(refused.status, 401);
  assert.equal(refusedWrite.status, 401);
  assert.deepEqual(get((await api('GET', '/api/rooms')).json, 'data'), before, "nothing changed in the cookie's account");
});

test('there is no CSRF token for a key', async () => {
  const answer = await keyClient((await createKey()).key)('GET', '/api/csrf');

  assert.equal(answer.status, 400);
  assert.match(errorOf(answer), /API key/);
});

// ---------- sharing a room ----------
//
// The owner of a room makes an invite, reads it by id and revokes it. Another signed-in user who
// has the invite's id accepts it, and can then read the room until the invite is revoked.

async function createInvite(roomId: string, client = api): Promise<Item> {
  const { status, json } = await client('POST', `/api/rooms/${roomId}/invites`);
  assert.equal(status, 201, `no invite: ${JSON.stringify(json)}`);
  return itemOf(get(json, 'data'));
}

test('the owner creates an invite for a room, lists it, reads it by id and revokes it', async () => {
  const room = await createRoom('Shared room');
  const other = await createRoom('Other room');

  const invite = await createInvite(room.id);

  assert.match(invite.id, UUID_PATTERN);
  assert.notEqual(invite.id, room.id);
  assert.deepEqual(invite, { id: invite.id, roomId: room.id, acceptedAt: null, createdAt: invite.createdAt });
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).json, 'data'), invite);
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}/invites`)).json, 'data'), [invite]);
  assert.deepEqual(get((await api('GET', `/api/rooms/${other.id}/invites`)).json, 'data'), []);
  // The invite is found under its own room only.
  assert.equal((await api('GET', `/api/rooms/${other.id}/invites/${invite.id}`)).status, 404);
  assert.equal((await api('DELETE', `/api/rooms/${other.id}/invites/${invite.id}`)).status, 404);

  const revoked = await api('DELETE', `/api/rooms/${room.id}/invites/${invite.id}`);

  assert.equal(revoked.status, 200);
  assert.deepEqual(get(revoked.json, 'data'), { id: invite.id });
  assert.equal((await api('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 404);
  assert.equal((await api('DELETE', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 404);
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}/invites`)).json, 'data'), []);
});

test('a room can have several invites, each with its own id, and they go when the room goes', async () => {
  const room = await createRoom('Busy room');

  const [first, second] = [await createInvite(room.id), await createInvite(room.id)];

  assert.notEqual(first.id, second.id);
  assert.deepEqual(itemsOf(get((await api('GET', `/api/rooms/${room.id}/invites`)).json, 'data')).map(({ id }) => id), [first.id, second.id]);
  await api('DELETE', `/api/rooms/${room.id}`);
  assert.equal((await api('GET', `/api/rooms/${room.id}/invites/${first.id}`)).status, 404);
});

test('invites fail clearly for unknown ids, and writes with the cookie need the CSRF token', async () => {
  const room = await createRoom('Careful room');
  const invite = await createInvite(room.id);
  const withoutToken = makeClient(app.base, cookie);

  assert.equal((await api('POST', `/api/rooms/${UNKNOWN_ID}/invites`)).status, 404);
  assert.equal((await api('GET', `/api/rooms/${UNKNOWN_ID}/invites`)).status, 404);
  const unknown = await api('GET', `/api/rooms/${room.id}/invites/${UNKNOWN_ID}`);
  assert.equal(unknown.status, 404);
  assert.match(errorOf(unknown), /Invite not found/);
  assert.equal((await api('POST', `/api/rooms/${room.id}/invites/${UNKNOWN_ID}/accept`)).status, 404);
  assert.equal((await withoutToken('POST', `/api/rooms/${room.id}/invites`)).status, 403);
  assert.equal((await withoutToken('DELETE', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 403);
  assert.equal((await withoutToken('POST', `/api/rooms/${room.id}/invites/${invite.id}/accept`)).status, 403);
  assert.equal((await makeClient(app.base, null)('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 401);
  assert.equal((await api('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 200, 'the invite is still there');
});

test("a user cannot create, list, read or revoke invites of another user's room", async () => {
  const room = await createRoom('Guarded room');
  const invite = await createInvite(room.id);
  const heidi = await clientFor(app.base, await signUp(app.base, 'heidi@example.com'));
  const heidiRoom = await createRoom("Heidi's room", heidi);

  assert.equal((await heidi('POST', `/api/rooms/${room.id}/invites`)).status, 404);
  assert.equal((await heidi('GET', `/api/rooms/${room.id}/invites`)).status, 404);
  assert.equal((await heidi('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 404);
  assert.equal((await heidi('DELETE', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 404);
  // Alice's invite under Heidi's own room.
  assert.equal((await heidi('GET', `/api/rooms/${heidiRoom.id}/invites/${invite.id}`)).status, 404);
  assert.equal((await heidi('DELETE', `/api/rooms/${heidiRoom.id}/invites/${invite.id}`)).status, 404);
  assert.equal((await heidi('POST', `/api/rooms/${heidiRoom.id}/invites/${invite.id}/accept`)).status, 404);

  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}/invites`)).json, 'data'), [invite]);
});

test('a second user accepts an invite and can then read the room, and nothing more', async () => {
  const asset = await createAsset(CLOCK);
  const room = await createRoom('Open room');
  await api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  const invite = await createInvite(room.id);
  const ivan = await clientFor(app.base, await signUp(app.base, 'ivan@example.com'));
  const ivanAsset = await createAsset(STREAM, ivan);

  const accepted = await ivan('POST', `/api/rooms/${room.id}/invites/${invite.id}/accept`);

  assert.equal(accepted.status, 200);
  assert.deepEqual(get(accepted.json, 'data'), { ...invite, acceptedAt: get(accepted.json, 'data', 'acceptedAt') });
  assert.ok(!Number.isNaN(Date.parse(textOf(get(accepted.json, 'data', 'acceptedAt'), 'the time'))));
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).json, 'data'), get(accepted.json, 'data'), 'the owner sees it was accepted');
  assert.deepEqual(get((await ivan('GET', `/api/rooms/${room.id}`)).json, 'data', 'assetIds'), [asset.id]);
  assert.deepEqual(get((await ivan('GET', `/api/rooms/${room.id}/assets`)).json, 'data'), [asset]);

  // A guest reads the room. The room is not in the guest's list, and every write is still the owner's.
  assert.deepEqual(get((await ivan('GET', '/api/rooms')).json, 'data'), []);
  assert.equal((await ivan('GET', `/api/assets/${asset.id}`)).status, 404);
  assert.equal((await ivan('DELETE', `/api/rooms/${room.id}`)).status, 404);
  assert.equal((await ivan('POST', `/api/rooms/${room.id}/assets`, { assetId: ivanAsset.id })).status, 404);
  assert.equal((await ivan('DELETE', `/api/rooms/${room.id}/assets/${asset.id}`)).status, 404);
  assert.equal((await ivan('POST', `/api/rooms/${room.id}/invites`)).status, 404);
  assert.equal((await ivan('GET', `/api/rooms/${room.id}/invites`)).status, 404);
  assert.equal((await ivan('GET', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 404);
  assert.equal((await ivan('DELETE', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 404);
  assert.deepEqual(get((await api('GET', `/api/rooms/${room.id}`)).json, 'data', 'assetIds'), [asset.id]);
});

test('an invite is accepted once, never by the owner, and revoking it ends the access it gave', async () => {
  const room = await createRoom('One-time room');
  const invite = await createInvite(room.id);
  const judy = await clientFor(app.base, await signUp(app.base, 'judy@example.com'));
  const mallory = await clientFor(app.base, await signUp(app.base, 'mallory@example.com'));
  const acceptPath = `/api/rooms/${room.id}/invites/${invite.id}/accept`;

  const own = await api('POST', acceptPath);
  assert.equal(own.status, 409);
  assert.match(errorOf(own), /own/);
  assert.equal((await judy('GET', `/api/rooms/${room.id}`)).status, 404, 'knowing the ids is not enough: the invite must be accepted');
  assert.equal((await judy('POST', acceptPath)).status, 200);
  for (const client of [judy, mallory]) {
    const again = await client('POST', acceptPath);
    assert.equal(again.status, 409);
    assert.match(errorOf(again), /already/);
  }
  assert.equal((await mallory('GET', `/api/rooms/${room.id}`)).status, 404);
  assert.equal((await judy('GET', `/api/rooms/${room.id}`)).status, 200);

  assert.equal((await api('DELETE', `/api/rooms/${room.id}/invites/${invite.id}`)).status, 200);

  assert.equal((await judy('GET', `/api/rooms/${room.id}`)).status, 404);
  assert.equal((await judy('GET', `/api/rooms/${room.id}/assets`)).status, 404);
  assert.equal((await judy('POST', acceptPath)).status, 404, 'a revoked invite cannot be accepted');
});

test('an API key manages the invites of its owner\'s rooms, with no CSRF token', async () => {
  const withKey = keyClient((await createKey()).key);
  const room = await createRoom('Key room');

  const created = await withKey('POST', `/api/rooms/${room.id}/invites`);

  assert.equal(created.status, 201);
  assert.equal((await withKey('GET', `/api/rooms/${room.id}/invites/${get(created.json, 'data', 'id')}`)).status, 200);
  assert.equal((await withKey('DELETE', `/api/rooms/${room.id}/invites/${get(created.json, 'data', 'id')}`)).status, 200);
});

// ---------- storage ----------

test('saves data, sessions and API keys to the SQLite file and loads them after a restart', async () => {
  const dbFile = join(dir, 'restart.db');
  const first = await start(dbFile);
  let dave: string;
  let asset: Item;
  let room: Item;
  let key: string;
  try {
    dave = await signUp(first.base, 'dave@example.com');
    key = textOf(get((await auth(first.base, '/api-key/create', { name: 'Kept' }, { Cookie: dave })).json, 'key'), 'the key');
    const firstApi = await clientFor(first.base, dave);
    asset = itemOf(get((await firstApi('POST', '/api/assets', CLOCK)).json, 'data'));
    room = itemOf(get((await firstApi('POST', '/api/rooms', { name: 'Persistent' })).json, 'data'));
    await firstApi('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  } finally {
    await first.stop();
  }

  const second = await start(dbFile);
  try {
    const secondApi = makeClient(second.base, dave);
    assert.deepEqual(get((await secondApi('GET', `/api/assets/${asset.id}`)).json, 'data'), asset);
    assert.deepEqual(get((await secondApi('GET', `/api/rooms/${room.id}`)).json, 'data', 'assetIds'), [asset.id]);
    assert.deepEqual(get((await keyClient(key, {}, second.base)('GET', `/api/assets/${asset.id}`)).json, 'data'), asset);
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
