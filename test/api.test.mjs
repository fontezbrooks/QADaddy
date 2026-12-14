import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, API_TOKEN } from '../server.mjs';

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function start(options) {
  const server = createApp(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  // closeAllConnections: a failed test can leave a response unread, which would block close().
  const stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return { base, stop };
}

function makeClient(base) {
  return async function api(method, path, body, headers = { Authorization: `Bearer ${API_TOKEN}` }) {
    const hasBody = body !== undefined;
    const response = await fetch(base + path, {
      method,
      headers: { ...headers, ...(hasBody ? { 'Content-Type': 'application/json' } : {}) },
      body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    return { status: response.status, json: await response.json() };
  };
}

let app;
let api;

before(async () => {
  app = await start();
  api = makeClient(app.base);
});

after(() => app.stop());

const CLOCK = { type: 'clock', name: 'Lobby clock', timezone: 'America/Chicago' };
const STREAM = { type: 'ip_stream', name: 'Door camera', url: 'rtsp://10.0.0.5/stream1' };
const VIDEO = { type: 'video', name: 'Welcome loop', url: 'https://example.com/welcome.mp4', durationSeconds: 90 };

async function createAsset(body = CLOCK) {
  const { status, json } = await api('POST', '/api/assets', body);
  assert.equal(status, 201);
  return json.data;
}

async function createRoom(name = 'Boardroom') {
  const { status, json } = await api('POST', '/api/rooms', { name });
  assert.equal(status, 201);
  return json.data;
}

test('serves the HTML page at /', async () => {
  const response = await fetch(app.base + '/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /<title>/);
});

test('rejects API calls without the bearer token', async () => {
  const missing = await api('GET', '/api/assets', undefined, {});
  assert.equal(missing.status, 401);
  assert.equal(typeof missing.json.error, 'string');

  const wrong = await api('GET', '/api/assets', undefined, { Authorization: 'Bearer nope' });
  assert.equal(wrong.status, 401);
});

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
  const asset = await createAsset({ ...CLOCK, id: 'mine', hacked: true });
  assert.notEqual(asset.id, 'mine');
  assert.equal(asset.hacked, undefined);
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

test('saves data to a JSON file and loads it after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chain-demo-'));
  const dataFile = join(dir, 'data.json');
  try {
    const first = await start({ dataFile });
    const firstApi = makeClient(first.base);
    const asset = (await firstApi('POST', '/api/assets', CLOCK)).json.data;
    const room = (await firstApi('POST', '/api/rooms', { name: 'Persistent' })).json.data;
    await firstApi('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
    await first.stop();

    const second = await start({ dataFile });
    const secondApi = makeClient(second.base);
    assert.deepEqual((await secondApi('GET', `/api/assets/${asset.id}`)).json.data, asset);
    assert.deepEqual((await secondApi('GET', `/api/rooms/${room.id}`)).json.data.assetIds, [asset.id]);
    await second.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses to start on a corrupt data file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chain-demo-'));
  const dataFile = join(dir, 'data.json');
  try {
    writeFileSync(dataFile, '{not json');
    assert.throws(() => createApp({ dataFile }), /data file/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
