// A small copy of the demo's API in memory, with two users, for the refusal tests. `faults` breaks it on purpose. Its
// request contexts are stand-ins for Playwright's: each has a cookie jar of its own.
import { load } from './stand-in.js';

export const FIRST = { email: 'demo@example.com', password: 'first-password' };
export const SECOND = { email: 'second@example.com', password: 'second-password' };
const USERS = [FIRST, SECOND];

const json = (status, body, more = {}) => ({ status, body: JSON.stringify(body), ...more });
const refuse = (status, error) => json(status, { error });

/**
 * The site. Faults: `noSignIn` (a call without a session counts as the first user's), `noToken` (the CSRF token is not
 * checked), `openRooms` ('read' or 'write': a room is open to everybody), `openAssets`, `openInvites` (the room of an invite is
 * not looked at), `once` (a token is good for one write), `before(call, who)` (an answer of its own, or undefined).
 */
export function miniSite(faults = {}) {
  const [sessions, keys, rooms, assets, invites] = [new Map(), new Map(), new Map(), new Map(), new Map()];
  const used = new Set();
  let count = 0;
  const newId = () => `00000000-0000-4000-8000-${String((count += 1)).padStart(12, '0')}`;
  const tokenOf = (session) => `csrf-token-of-${session}`;

  // { user, session } of a call, or null.
  function callerOf({ headers, cookies }) {
    const key = headers['X-Api-Key'];
    if (key !== undefined) return keys.has(key) ? { user: keys.get(key), key } : null;
    const user = sessions.get(cookies.sid);
    if (user) return { user, session: cookies.sid };
    return faults.noSignIn ? { user: FIRST.email, key: 'nobody' } : null;
  }

  const routes = [
    ['GET', /^\/api\/auth\/api-key\/list$/, ({ user }) => json(200, { apiKeys: [...keys].filter(([, owner]) => owner === user).map(() => ({})), total: 1 })],
    ['POST', /^\/api\/auth\/api-key\/create$/, ({ user }) => { const key = `key${newId()}`; keys.set(key, user); return json(200, { id: newId(), key }); }],
    ['GET', /^\/api\/csrf$/, ({ session }) => json(200, { data: { csrfToken: tokenOf(session) } })],
    ['GET', /^\/api\/(assets|rooms)$/, ({ user }, [, kind]) => json(200, { data: [...(kind === 'rooms' ? rooms : assets).values()].filter(({ owner }) => owner === user) })],
    ['POST', /^\/api\/(assets|rooms)$/, ({ user }, [, kind]) => {
      const record = { id: newId(), owner: user, assetIds: [] };
      (kind === 'rooms' ? rooms : assets).set(record.id, record);
      return json(201, { data: record });
    }],
    ['*', /^\/api\/rooms\/([^/]+)(?:\/(assets|invites)(?:\/([^/]+))?)?$/, ({ user, isWrite, body }, [, roomId, kind, id]) => {
      const room = rooms.get(roomId);
      const isOpen = isWrite ? faults.openRooms === 'write' : faults.openRooms !== undefined;
      if (!room || (room.owner !== user && !isOpen)) return refuse(404, `Room not found: ${roomId}`);
      if (kind === 'assets' && isWrite) {
        const asset = assets.get(body.assetId);
        if (!asset || (asset.owner !== user && !faults.openAssets)) return refuse(404, 'Asset not found');
        if (room.assetIds.includes(asset.id)) return refuse(409, 'The asset is in the room');
        room.assetIds.push(asset.id);
        return json(201, { data: room });
      }
      if (kind === 'invites' && id === undefined) {
        if (!isWrite) return json(200, { data: [...invites.values()].filter((invite) => invite.roomId === roomId) });
        const invite = { id: newId(), roomId };
        invites.set(invite.id, invite);
        return json(201, { data: invite });
      }
      if (kind === 'invites') {
        const invite = invites.get(id);
        if (!invite || (invite.roomId !== roomId && !faults.openInvites)) return refuse(404, 'Invite not found');
        if (isWrite) invites.delete(id);
        return json(200, { data: invite });
      }
      return json(200, { data: room });
    }],
  ];

  function answerTo(call) {
    const path = new URL(call.url).pathname;
    const isWrite = !['GET', 'HEAD'].includes(call.method);
    if (path === '/api/auth/sign-in/email') {
      const user = USERS.find(({ email, password }) => email === call.data.email && password === call.data.password);
      if (!user) return refuse(401, 'Invalid email or password');
      const session = `session${newId()}`;
      sessions.set(session, user.email);
      return json(200, { user: { email: user.email } }, { cookies: { sid: session } });
    }
    const caller = callerOf(call);
    const own = faults.before?.(call, caller?.user, { isWrite, path });
    if (own) return own;
    if (path === '/api/auth/get-session') return json(200, caller && { user: caller.user });
    if (!caller) return refuse(401, 'Not signed in');
    const token = call.headers['X-CSRF-Token'];
    if (isWrite && caller.session && !path.startsWith('/api/auth/') && !faults.noToken && (token !== tokenOf(caller.session) || used.has(token))) return refuse(403, 'Send the CSRF token');
    if (faults.once && isWrite) used.add(token);
    for (const [method, pattern, handle] of routes) {
      const match = (method === '*' || method === call.method) && pattern.exec(path);
      if (match) return handle({ ...caller, isWrite, body: call.data }, match);
    }
    return refuse(404, 'No such route');
  }

  return { answerTo, rooms, assets, invites };
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head'];

/** Playwright's `request.newContext` against `site`. Each call is noted in `sent`, with the number of its context as `by`. */
function contexts(site, sent) {
  let made = 0;
  return async ({ storageState, extraHTTPHeaders } = {}) => {
    if (extraHTTPHeaders === undefined || storageState === undefined) throw new Error('a context that takes over the settings of the project');
    const jar = new Map(storageState.cookies.map(({ name, value }) => [name, value]));
    const by = (made += 1);
    const send = (method) => async (url, options = {}) => {
      const inHeader = options.headers?.Cookie?.split('; ').map((pair) => pair.split('='));
      const call = { by, method: options.method ?? method, url, headers: options.headers ?? {}, data: options.data, cookies: Object.fromEntries(inHeader ?? jar), options };
      const given = site.answerTo(call);
      if (given.error) {
        sent.push(call);
        throw new Error(given.error);
      }
      for (const [name, value] of Object.entries(given.cookies ?? {})) jar.set(name, value);
      const isFollowed = given.status >= 300 && given.status < 400 && options.maxRedirects !== 0;
      const { status, body = '' } = isFollowed ? { status: 200, body: '<html>' } : given;
      sent.push({ ...call, status });
      return { status: () => status, ok: () => status >= 200 && status < 300, text: async () => body, json: async () => JSON.parse(body), headers: () => ({ ...(given.location ? { location: given.location } : {}) }), url: () => url };
    };
    return { ...Object.fromEntries(METHODS.map((name) => [name, send(name.toUpperCase())])), fetch: send('GET'), storageState: async () => ({ cookies: [...jar].map(([name, value]) => ({ name, value })), origins: [] }) };
  };
}

/**
 * Runs the refusal test in `text` against `site`. Returns what it sent, the problems it named (`soft`, and `error` when it
 * stopped) as one list `problems`, and the titles of its tests.
 */
export async function runRefusals(text, site, { env = {} } = {}) {
  const noted = await load(text, env);
  const sent = [];
  let error = null;
  for (const { body } of noted.tests) error ??= await body({ playwright: { request: { newContext: contexts(site, sent) } } }).then(() => null, (failure) => failure);
  return { sent, error, problems: [...noted.soft, ...(error ? [error.message] : [])], steps: noted.titles, tests: noted.tests.map(({ title }) => title), skippedTests: noted.skippedTests };
}
