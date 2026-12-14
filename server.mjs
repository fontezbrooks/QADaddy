import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Fixed demo token, sent by the page on every API call so a recorded chain has
// an auth header to carry. It is not a secret.
export const API_TOKEN = 'demo-token';

const DEFAULT_PORT = 3000;
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 100_000;
const MAX_NAME_LENGTH = 100;
const MAX_URL_LENGTH = 2000;
const ALLOWED_URL_PROTOCOLS = ['http:', 'https:', 'rtsp:', 'rtmp:'];
const INDEX_PATH = new URL('./public/index.html', import.meta.url);
const EMPTY_STATE = { assets: [], rooms: [] };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- validation ----------

function requireName(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, '"name" is required and must be a non-empty string');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `"name" must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function requireTimezone(value) {
  if (typeof value !== 'string' || value === '') {
    throw new HttpError(400, '"timezone" is required for a clock, e.g. "America/Chicago"');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    throw new HttpError(400, `"timezone" is not a known IANA time zone: ${value}`);
  }
  return value;
}

function requireUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH || !URL.canParse(value)) {
    throw new HttpError(400, '"url" is required and must be a valid URL');
  }
  if (!ALLOWED_URL_PROTOCOLS.includes(new URL(value).protocol)) {
    throw new HttpError(400, `"url" must start with one of: ${ALLOWED_URL_PROTOCOLS.join(', ')}`);
  }
  return value;
}

function optionalDuration(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new HttpError(400, '"durationSeconds" must be a positive number');
  }
  return value;
}

// One entry per asset type: picks and validates that type's own fields.
const TYPE_FIELDS = {
  clock: (body) => ({ timezone: requireTimezone(body.timezone) }),
  ip_stream: (body) => ({ url: requireUrl(body.url) }),
  video: (body) => ({ url: requireUrl(body.url), durationSeconds: optionalDuration(body.durationSeconds) }),
};
const ASSET_TYPES = Object.keys(TYPE_FIELDS);

function requireAssetType(value) {
  if (!ASSET_TYPES.includes(value)) {
    throw new HttpError(400, `"type" must be one of: ${ASSET_TYPES.join(', ')}`);
  }
  return value;
}

// ---------- storage ----------

function loadState(dataFile) {
  if (!dataFile || !existsSync(dataFile)) return EMPTY_STATE;
  try {
    const parsed = JSON.parse(readFileSync(dataFile, 'utf8'));
    if (!Array.isArray(parsed?.assets) || !Array.isArray(parsed?.rooms)) {
      throw new Error('expected { "assets": [], "rooms": [] }');
    }
    return { assets: parsed.assets, rooms: parsed.rooms };
  } catch (error) {
    throw new Error(`Could not load data file ${dataFile}: ${error.message}. Fix or delete it.`);
  }
}

function createStore(dataFile) {
  let state = loadState(dataFile);
  return {
    get: () => state,
    set(next) {
      if (dataFile) {
        // ponytail: rewrites the whole file on every change; use SQLite if the data ever grows.
        const tempFile = `${dataFile}.tmp`;
        writeFileSync(tempFile, JSON.stringify(next, null, 2));
        renameSync(tempFile, dataFile);
      }
      state = next;
    },
  };
}

function findOr404(items, id, label) {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new HttpError(404, `${label} not found: ${id}`);
  return item;
}

function replaceRoom(state, room) {
  return { ...state, rooms: state.rooms.map((item) => (item.id === room.id ? room : item)) };
}

// ---------- handlers: ({ store, params, query, body }) => [status, data] ----------

function listAssets({ store, query }) {
  const type = query.get('type');
  if (type === null) return [200, store.get().assets];
  requireAssetType(type);
  return [200, store.get().assets.filter((asset) => asset.type === type)];
}

function createAsset({ store, body }) {
  const type = requireAssetType(body.type);
  const asset = {
    id: randomUUID(),
    type,
    name: requireName(body.name),
    ...TYPE_FIELDS[type](body),
    createdAt: new Date().toISOString(),
  };
  const state = store.get();
  store.set({ ...state, assets: [...state.assets, asset] });
  return [201, asset];
}

function getAsset({ store, params }) {
  return [200, findOr404(store.get().assets, params.id, 'Asset')];
}

function deleteAsset({ store, params }) {
  const state = store.get();
  const asset = findOr404(state.assets, params.id, 'Asset');
  store.set({
    assets: state.assets.filter((item) => item.id !== asset.id),
    rooms: state.rooms.map((room) => ({ ...room, assetIds: room.assetIds.filter((id) => id !== asset.id) })),
  });
  return [200, { id: asset.id }];
}

function listRooms({ store }) {
  return [200, store.get().rooms];
}

function createRoom({ store, body }) {
  const room = { id: randomUUID(), name: requireName(body.name), assetIds: [], createdAt: new Date().toISOString() };
  const state = store.get();
  store.set({ ...state, rooms: [...state.rooms, room] });
  return [201, room];
}

function getRoom({ store, params }) {
  return [200, findOr404(store.get().rooms, params.id, 'Room')];
}

function deleteRoom({ store, params }) {
  const state = store.get();
  const room = findOr404(state.rooms, params.id, 'Room');
  store.set({ ...state, rooms: state.rooms.filter((item) => item.id !== room.id) });
  return [200, { id: room.id }];
}

function listRoomAssets({ store, params }) {
  const state = store.get();
  const room = findOr404(state.rooms, params.id, 'Room');
  return [200, room.assetIds.map((id) => state.assets.find((asset) => asset.id === id))];
}

function addAssetToRoom({ store, params, body }) {
  const state = store.get();
  const room = findOr404(state.rooms, params.id, 'Room');
  if (typeof body.assetId !== 'string' || body.assetId === '') {
    throw new HttpError(400, '"assetId" is required and must be a string');
  }
  const asset = findOr404(state.assets, body.assetId, 'Asset');
  if (room.assetIds.includes(asset.id)) {
    throw new HttpError(409, `Asset ${asset.id} is already in room ${room.id}`);
  }
  const updated = { ...room, assetIds: [...room.assetIds, asset.id] };
  store.set(replaceRoom(state, updated));
  return [201, updated];
}

function removeAssetFromRoom({ store, params }) {
  const state = store.get();
  const room = findOr404(state.rooms, params.id, 'Room');
  if (!room.assetIds.includes(params.assetId)) {
    throw new HttpError(404, `Asset ${params.assetId} is not in room ${room.id}`);
  }
  const updated = { ...room, assetIds: room.assetIds.filter((id) => id !== params.assetId) };
  store.set(replaceRoom(state, updated));
  return [200, updated];
}

const ROUTES = [
  ['GET', /^\/api\/assets$/, listAssets],
  ['POST', /^\/api\/assets$/, createAsset],
  ['GET', /^\/api\/assets\/(?<id>[^/]+)$/, getAsset],
  ['DELETE', /^\/api\/assets\/(?<id>[^/]+)$/, deleteAsset],
  ['GET', /^\/api\/rooms$/, listRooms],
  ['POST', /^\/api\/rooms$/, createRoom],
  ['GET', /^\/api\/rooms\/(?<id>[^/]+)$/, getRoom],
  ['DELETE', /^\/api\/rooms\/(?<id>[^/]+)$/, deleteRoom],
  ['GET', /^\/api\/rooms\/(?<id>[^/]+)\/assets$/, listRoomAssets],
  ['POST', /^\/api\/rooms\/(?<id>[^/]+)\/assets$/, addAssetToRoom],
  ['DELETE', /^\/api\/rooms\/(?<id>[^/]+)\/assets\/(?<assetId>[^/]+)$/, removeAssetFromRoom],
];

// ---------- http plumbing ----------

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  // Keep reading past the limit (without storing) so the client gets a clean 413.
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, `Request body is larger than ${MAX_BODY_BYTES} bytes`);

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return body;
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

async function handleApi(request, url, store) {
  if (request.headers.authorization !== `Bearer ${API_TOKEN}`) {
    throw new HttpError(401, `Missing or wrong token. Send the header "Authorization: Bearer ${API_TOKEN}"`);
  }
  const matches = ROUTES.filter(([, pattern]) => pattern.test(url.pathname));
  if (matches.length === 0) throw new HttpError(404, `No such route: ${url.pathname}`);
  const route = matches.find(([method]) => method === request.method);
  if (!route) throw new HttpError(405, `${request.method} is not allowed on ${url.pathname}`);

  const [, pattern, handler] = route;
  const params = pattern.exec(url.pathname).groups ?? {};
  const body = request.method === 'POST' ? await readJsonBody(request) : {};
  return handler({ store, params, query: url.searchParams, body });
}

async function handleRequest(request, response, store) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const [status, data] = await handleApi(request, url, store);
    return sendJson(response, status, { data });
  }
  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return response.end(await readFile(INDEX_PATH));
  }
  throw new HttpError(404, `Not found: ${url.pathname}`);
}

/** Builds the HTTP server. Pass `dataFile` to save data to disk; omit it for memory only. */
export function createApp({ dataFile } = {}) {
  const store = createStore(dataFile);
  return http.createServer((request, response) => {
    handleRequest(request, response, store).catch((error) => {
      if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message });
      console.error(`${request.method} ${request.url} failed:`, error);
      sendJson(response, 500, { error: 'Internal server error' });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const dataFile = process.env.DATA_FILE ?? fileURLToPath(new URL('./data.json', import.meta.url));
  createApp({ dataFile }).listen(port, HOST, () => {
    console.log(`Demo site: http://localhost:${port}  (data saved to ${dataFile})`);
  });
}
