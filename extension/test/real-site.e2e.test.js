// End-to-end: a web app whose page is on one address and whose API is on another (two servers on two
// ports). The page's calls are recorded while it signs in and writes posts, over REST and GraphQL, and both
// generated scripts are run twice against the same servers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { correlate } from '../lib/correlate.js';
import { hiddenOrigins, toSteps } from '../lib/har.js';

// The servers run in this process, so child processes must be async or they would deadlock them.
const run = promisify(execFile);
const PASSWORD = 'recorded-password';
const JSON_TYPE = { 'content-type': 'application/json' };

const hasTool = (tool) => {
  try {
    execFileSync(tool, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const missingTools = ['bash', 'curl', 'jq'].filter((tool) => !hasTool(tool));
const skip = missingTools.length > 0 ? `needs ${missingTools.join(', ')}` : false;

let servers = [];
let dir;
let app; // the page's address
let api; // the API's address
let received = [];
let posts = new Map(); // id -> { title, comments }
let tokens = new Set();

const addPost = (id, title) => { posts = new Map([...posts, [id, { title, comments: [] }]]); return id; };

function graphql({ operationName, variables }) {
  if (operationName === 'CreatePost') {
    // A global id as many GraphQL servers make it: base64, here with padding.
    return { createPost: { post: { id: addPost(btoa(`Post:${randomUUID()}`), variables.input.title) } } };
  }
  const post = posts.get(variables.postId);
  if (!post) return null;
  posts = new Map([...posts, [variables.postId, { ...post, comments: [...post.comments, variables.text] }]]);
  return { addComment: { post: { id: variables.postId } } };
}

// Each answers [status, body, headers].
function answerPage() {
  return [200, { apiUrl: api }, { 'set-cookie': `page-session=${randomUUID()}; Path=/; HttpOnly` }];
}
function answerApi({ method, url, headers, body }) {
  if (headers.origin !== app) return [403, { error: `Origin ${headers.origin} is not allowed` }];
  if (url === '/login') {
    const accessToken = `+/${randomBytes(34).toString('base64')}`; // not url-safe, and padded with "=="
    tokens = new Set([...tokens, accessToken]);
    return [200, { accessToken, tokenType: 'Bearer' }, { 'set-cookie': `api-session=${randomUUID()}; Path=/; HttpOnly` }];
  }
  if (!tokens.has(headers.authorization?.replace('Bearer ', ''))) return [401, { error: 'No token' }];
  if (!headers.cookie?.includes('api-session=')) return [401, { error: 'No session' }];
  if (url === '/graphql') return [200, { data: graphql(JSON.parse(body)) }];
  if (url === '/posts' && method === 'POST') return [201, { data: { id: addPost(randomUUID(), JSON.parse(body).title) } }];
  const post = posts.get(url.split('/')[2]);
  return post ? [200, { data: post }] : [404, { error: 'No such post' }];
}

function listen(name, answer) {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { method, url, headers } = request;
    const call = { server: name, method, url, headers, body: Buffer.concat(chunks).toString() };
    received = [...received, call];
    const [status, body, extra = {}] = answer(call);
    response.writeHead(status, { ...JSON_TYPE, ...extra }).end(JSON.stringify(body));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** Uses the app as its page does, and returns the calls as the HAR entries Chrome hands to the panel. */
async function recordVisit() {
  let entries = [];
  const cookies = new Map(); // one jar per address, as for two real host names
  const call = async (method, url, body, token) => {
    const { origin } = new URL(url);
    const headers = {
      ...(origin === app ? {} : { Origin: app }),
      ...(body ? JSON_TYPE : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookies.has(origin) ? { Cookie: cookies.get(origin) } : {}),
    };
    const response = await fetch(url, { method, headers, body: body && JSON.stringify(body) });
    const text = await response.text();
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) cookies.set(origin, setCookie.map((line) => line.split(';')[0]).join('; '));
    const list = (pairs) => Object.entries(pairs).map(([name, value]) => ({ name, value }));
    entries = [...entries, {
      _resourceType: 'fetch',
      startedDateTime: new Date(Date.UTC(2026, 11, 15, 10, 0, entries.length)).toISOString(),
      request: { method, url, headers: list(headers), ...(body ? { postData: { mimeType: 'application/json', text: JSON.stringify(body) } } : {}) },
      response: { status: response.status, headers: setCookie.map((value) => ({ name: 'Set-Cookie', value })), content: { mimeType: 'application/json', text } },
    }];
    return JSON.parse(text);
  };

  await call('GET', `${app}/config`);
  const { accessToken } = await call('POST', `${api}/login`, { email: 'sam@example.com', password: PASSWORD });
  const { data: { id } } = await call('POST', `${api}/posts`, { title: 'REST post' }, accessToken);
  await call('GET', `${api}/posts/${id}`, undefined, accessToken);
  const operation = (operationName, variables) => call('POST', `${api}/graphql`, { operationName, query: `mutation ${operationName} { … }`, variables }, accessToken);
  const { data: { createPost: { post } } } = await operation('CreatePost', { input: { title: 'GraphQL post' } });
  await operation('AddComment', { postId: post.id, text: 'First' });
  return { entries, accessToken };
}

before(async () => {
  servers = [await listen('page', answerPage), await listen('api', answerApi)];
  [app, api] = servers.map((server) => `http://127.0.0.1:${server.address().port}`);
  dir = mkdtempSync(join(tmpdir(), 'e2edaddy-real-site-e2e-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});

test("with only the page's address kept, every API call is counted as hidden", async () => {
  const { entries } = await recordVisit();

  assert.equal(toSteps(entries, [app]).length, 1);
  assert.deepEqual(hiddenOrigins(entries, [app]), [{ origin: api, count: 5 }]);
});

for (const [language, command, file, generate, needs] of [
  ['bash', 'bash', 'chain.sh', generateBash, skip],
  ['TypeScript', process.execPath, 'chain.mts', generateTypeScript, false],
]) {
  test(`${language}: a page on one address with its API on another replays twice, with new posts and a new token each time`, { skip: needs }, async () => {
    const { entries, accessToken } = await recordVisit();
    const steps = toSteps(entries, [app, api]);
    const { links, unlinked } = correlate(steps);
    const text = generate(steps, links);
    const script = join(dir, file);
    writeFileSync(script, text);

    assert.deepEqual(unlinked, []);
    for (const secret of [PASSWORD, accessToken, 'page-session', 'api-session']) assert.ok(!text.includes(secret), `${secret} is not in the script`);
    const recordedIds = [...posts.keys()];
    for (const attempt of [1, 2]) {
      received = [];
      posts = new Map();

      const { stdout, stderr } = await run(command, [script], { env: { ...process.env, PASSWORD: 'replay-password' } });

      assert.deepEqual([...posts.values()], [{ title: 'REST post', comments: [] }, { title: 'GraphQL post', comments: ['First'] }], `run ${attempt}`);
      assert.ok([...posts.keys()].every((id) => !recordedIds.includes(id)));
      assert.equal(received.length, steps.length);
      const [toPage, toApi] = ['page', 'api'].map((name) => received.filter(({ server }) => server === name));
      assert.ok(toApi.every(({ headers }) => headers.origin === app), 'the API is sent the address of the page as Origin');
      assert.ok(toApi.every(({ headers }) => !headers.cookie?.includes('page-session')), 'the API is not sent the cookie of the page');
      assert.ok(toPage.every(({ headers }) => headers.authorization === undefined && !headers.cookie?.includes('api-session')), 'the page is sent neither the token nor the cookie of the API');
      for (const token of tokens) assert.ok(!`${stdout}${stderr}`.includes(token), 'no token is printed');
    }
  });
}
