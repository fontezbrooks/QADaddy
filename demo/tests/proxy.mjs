// Small servers for the spec files: one that answers as a test says, and one that stands before the demo site and
// changes its answers.
import { readdirSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';

/** Starts a server for `handle(call, response)` and returns its address, the calls it got, and `stop`. */
export async function listen(handle) {
  const received = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() };
    received.push(call);
    handle(call, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, received, stop };
}

/** A proxy in front of `site` that passes each JSON answer through `change(call, json)`, and a page or a script as it is. `answers` are the JSON texts and the cookies it gave. */
export async function changedSite(site, change) {
  const { hostname, port, host } = new URL(site.base);
  const answers = [];
  const proxy = await listen((call, response) => {
    // The site trusts its own address only.
    const headers = { ...call.headers, host, 'accept-encoding': 'identity', ...(call.headers.origin ? { origin: site.base } : {}) };
    const forwarded = httpRequest({ hostname, port, path: call.url, method: call.method, headers }, async (answer) => {
      const chunks = [];
      for await (const chunk of answer) chunks.push(chunk);
      const { 'content-length': ignored, 'transfer-encoding': alsoIgnored, ...kept } = answer.headers;
      const isJson = /json/.test(kept['content-type'] ?? '');
      const body = isJson ? JSON.stringify(change(call, JSON.parse(Buffer.concat(chunks).toString()))) : Buffer.concat(chunks);
      answers.push(...(isJson ? [body] : []), ...(kept['set-cookie'] ?? []));
      response.writeHead(answer.statusCode, kept).end(body);
    });
    forwarded.end(call.body);
  });
  return { ...proxy, answers };
}

const isWrite = ({ method }) => !['GET', 'HEAD'].includes(method);
const ROOM = /^\/api\/rooms\/([^/]+)/;

/**
 * The demo site with one fault, for the refusal tests. The site itself has none of them: this proxy asks it again as
 * somebody who may do it, or answers in its place. `fault`:
 *   'sign-in'  a call without a session or a key may do all: it counts as one of the owner of the room, or of any user
 *   'token'    a write without its CSRF token is taken
 *   'read'     everybody can read a room when they know its id
 *   'write'    everybody can change a room when they know its id, with a token of their own and their own assets
 */
export async function brokenSite(site, fault) {
  const { hostname, port, host } = new URL(site.base);
  const tokens = new Map(); // the cookie of a session -> its CSRF token
  const owners = new Map(); // the id of a room -> { cookie, room }, or its key in place of the cookie
  const given = [];
  let session = null; // the cookie of the last session that was given out

  const ask = (call, changed = {}) => new Promise((resolve) => {
    const { 'content-length': ignored, ...headers } = { ...call.headers, ...changed, host, 'accept-encoding': 'identity' };
    if (headers.origin) headers.origin = site.base;
    const forwarded = httpRequest({ hostname, port, path: call.url, method: call.method, headers }, async (answer) => {
      const chunks = [];
      for await (const chunk of answer) chunks.push(chunk);
      resolve({ status: answer.statusCode, headers: answer.headers, body: Buffer.concat(chunks).toString() });
    });
    forwarded.end(call.body);
  });
  const readAs = async (who, url) => (await ask({ method: 'GET', url, headers: who, body: '' })).status === 200;
  const whoIs = ({ cookie, 'x-api-key': key }) => (key ? { 'x-api-key': key } : { cookie });

  async function answerTo(call) {
    const { cookie, 'x-api-key': key, 'x-csrf-token': token } = call.headers;
    const isApi = !call.url.startsWith('/api/auth/');
    const [, id] = ROOM.exec(call.url) ?? [];
    const owner = owners.get(id);
    if (fault === 'sign-in' && isApi && !cookie && !key && session !== null) {
      const who = owner?.who ?? { cookie: session };
      return ask(call, { ...who, ...(tokens.has(who.cookie) ? { 'x-csrf-token': tokens.get(who.cookie) } : {}) });
    }
    if (fault === 'token' && isApi && isWrite(call) && cookie && !key && !token) return ask(call, { 'x-csrf-token': tokens.get(cookie) });

    const answer = await ask(call);
    if (answer.status !== 404 || owner === undefined || JSON.stringify(owner.who) === JSON.stringify(whoIs(call.headers))) return answer;
    if (fault === 'read' && !isWrite(call)) return ask(call, owner.who);
    if (fault !== 'write' || !isWrite(call)) return answer;
    if (!call.url.endsWith('/assets')) return ask(call, { ...owner.who, 'x-csrf-token': tokens.get(owner.who.cookie) });
    const { assetId } = JSON.parse(call.body);
    if (!(await readAs(whoIs(call.headers), `/api/assets/${assetId}`))) return answer;
    return { status: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { ...owner.room, assetIds: [assetId] } }) };
  }

  const proxy = await listen(async (call, response) => {
    const answer = await answerTo(call);
    if (call.url === '/api/auth/sign-in/email' && answer.status === 200) session = answer.headers['set-cookie'].map((line) => line.split(';')[0]).join('; ');
    given.push(answer.body, ...(answer.headers['set-cookie'] ?? []));
    if (call.url === '/api/csrf' && answer.status === 200) tokens.set(call.headers.cookie, JSON.parse(answer.body).data.csrfToken);
    if (call.url === '/api/rooms' && answer.status === 201) owners.set(JSON.parse(answer.body).data.id, { who: whoIs(call.headers), room: JSON.parse(answer.body).data });
    const { 'content-length': ignored, 'transfer-encoding': alsoIgnored, ...kept } = answer.headers;
    response.writeHead(answer.status, kept).end(answer.body);
  });
  return { ...proxy, answers: given };
}

/** The paths of all files in a folder and the folders in it. */
export const filesUnder = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
