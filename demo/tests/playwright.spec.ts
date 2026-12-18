// End-to-end: the fixtures recorded on this site -> correlate -> generate -> save as chain.spec.ts in a
// Playwright project and start it with the command the panel shows, with the real test runner.
//
// - The recorded chains run twice each against `next start`, and the server must hold new records after
//   each run. One of them runs against a site that replaces the session cookie part-way.
// - Against a small local server: what a failing run prints and writes, and the exact bytes that are sent.
// Needs no browser. Run alone:
//   node --test tests/playwright.spec.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { correlate } from '../../extension/lib/correlate.ts';
import { howToRun } from '../../extension/lib/codegen.ts';
import { generatePlaywright } from '../../extension/lib/playwright.ts';
import type { Step } from '../../extension/lib/types.ts';
import {
  get, isDemoWrite, itemAt, jwt, listOf, loadActionSteps, loadApiKeySteps, loadCsrfSessionSteps, loadCsrfSteps, loadKeyOnlySteps, loadShareSteps, loadWriteSteps, makeStep, parse,
  recordOf, responseId, text as textOf, there,
} from '../../extension/test/helpers.ts';
import { type Call, changedSite, filesUnder, listen } from './proxy.ts';
import { type Item, itemsOf, ranOf } from './reading.ts';
import { type Site, build, freePort, start } from './site.ts';

/** A Playwright project with the test in it, and the command that the panel shows for it. */
interface Project { folder: string; command: string; text: string }
type Values = Record<string, string>;

const run = promisify(execFile);
const RUNS = 2;
const NODE_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url));
// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: 'demo@example.com', password: 'demo-password' };
// A project as `npm init playwright` makes it: a test folder, and an address of its own that the test must not use.
const CONFIG = `import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests', timeout: 5_000, use: { baseURL: 'http://127.0.0.1:1' } });
`;
// Nothing of the caller's shell may stand in for a value the test should find itself.
const { QADADDY_COOKIE: ignoredCookie, QADADDY_EMAIL: ignoredEmail, QADADDY_PASSWORD: ignoredPassword, QADADDY_X_API_KEY: ignoredKey, QADADDY_X_CSRF_TOKEN: ignoredToken, ...cleanEnv } = process.env;

let dir: string;
let app: Site;
let rotating: Site;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-playwright-e2e-'));
  if (!process.env.SKIP_BUILD) build();
  app = await start(join(dir, 'replay.db'), { AUTH_RATE_LIMIT: 'off' });
  rotating = await start(join(dir, 'rotating.db'), { AUTH_RATE_LIMIT: 'off', AUTH_ROTATE_SESSION: 'on' });
});

after(async () => {
  await app?.stop();
  await rotating?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A new Playwright project that holds the test made from `steps`. */
function makeProject(steps: Step[], options: { redact?: boolean } = {}): Project {
  const folder = join(dir, randomUUID());
  const { links } = correlate(steps);
  const { file, command } = there(howToRun('playwright', steps, links, options), 'a way to run the test');
  const text = generatePlaywright(steps, links, options);
  mkdirSync(join(folder, 'tests'), { recursive: true });
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  writeFileSync(join(folder, 'playwright.config.ts'), CONFIG);
  writeFileSync(join(folder, 'tests', file), text);
  return { folder, command, text };
}

/** Starts the test with its own run command, with `values` typed in place of each '...'. */
async function play({ folder, command }: Pick<Project, 'folder' | 'command'>, values: Values, base: NodeJS.ProcessEnv, args = ''): Promise<{ code: unknown; printed: string }> {
  const typed = Object.entries(values).reduce((line, [name, value]) => {
    assert.ok(line.includes(`${name}='...'`), `the command has a place for ${name}`);
    return line.replace(`${name}='...'`, () => `${name}='${value}'`);
  }, command);
  const env = { ...cleanEnv, ...base, PLAYWRIGHT_HTML_OPEN: 'never' };
  const result = await ranOf(run('sh', ['-c', `${typed} ${args}`], { cwd: folder, env }));
  return { code: result.code, printed: `${result.stdout}${result.stderr}` };
}

async function signIn(site: Site): Promise<string> {
  const response = await fetch(`${site.base}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: site.base },
    body: JSON.stringify(DEMO_USER),
  });
  assert.equal(response.status, 200, `sign-in failed: ${await response.text()}`);
  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
}

const getJson = async (site: Site, path: string, cookie: string): Promise<unknown> => (await fetch(site.base + path, { headers: { Cookie: cookie } })).json();
const serverState = async (site: Site, cookie: string): Promise<{ assets: Item[]; rooms: Item[] }> => ({
  assets: itemsOf(get(await getJson(site, '/api/assets', cookie), 'data')), rooms: itemsOf(get(await getJson(site, '/api/rooms', cookie), 'data')),
});

interface TwoRuns {
  recorded: string[];
  site?: Site;
  values?: (cookie: string) => Promise<Values>;
  moreIds?: (room: Item, cookie: string) => Promise<string[]>;
}

/** Runs the project twice and checks that each run left a new clock in a new room. */
async function checkTwoRuns(project: Project, { site = app, values = async () => ({ QADADDY_PASSWORD: DEMO_USER.password }), recorded, moreIds = async () => [] }: TwoRuns): Promise<void> {
  const cookie = await signIn(site);
  const created: string[] = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(site, cookie);
    const { code, printed } = await play(project, await values(cookie), { BASE_URL: site.base });
    assert.equal(code, 0, printed);
    assert.match(printed, /1 passed/);

    const afterRun = await serverState(site, cookie);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, 'each run creates exactly one clock');
    assert.equal(newRooms.length, 1, 'each run creates exactly one room');
    const [asset, room] = [itemAt(newAssets, 0), itemAt(newRooms, 0)];
    assert.deepEqual(room.assetIds, [asset.id], 'the new clock is in the new room');
    created.push(asset.id, room.id, ...(await moreIds(room, cookie)));
  }
  assert.equal(new Set(created).size, created.length, 'every run got fresh ids');
  for (const id of created) assert.ok(!recorded.includes(id), 'no recorded id was reused');
}

const recordedIds = (steps: Step[]): string[] => steps.filter((step) => isDemoWrite(step) && !step.leftOut).slice(0, 2).map(responseId);

// ---------- the recorded chains, against the built site ----------

test('the whole chain, sign-in included, runs twice with only QADADDY_PASSWORD set, with fresh ids', async () => {
  const steps = loadCsrfSteps();
  const project = makeProject(steps);

  assert.equal(project.command, "QADADDY_PASSWORD='...' npx playwright test chain.spec.ts");
  assert.doesNotMatch(project.text, /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/);
  await checkTwoRuns(project, { recorded: recordedIds(steps) });
});

test('the whole chain runs twice against a site that replaces the session cookie part-way', async () => {
  const steps = loadCsrfSteps();

  await checkTwoRuns(makeProject(steps), { site: rotating, recorded: recordedIds(steps) });
});

test('the chain recorded after the sign-in runs twice with only QADADDY_COOKIE set', async () => {
  const steps = loadCsrfSessionSteps();

  await checkTwoRuns(makeProject(steps), { values: async (cookie) => ({ QADADDY_COOKIE: cookie }), recorded: recordedIds(steps) });
});

test('the chain that creates an API key and then uses it runs twice, and each run makes its own key', async () => {
  const steps = loadApiKeySteps();
  const cookie = await signIn(app);
  const keyCount = async () => listOf(get(await getJson(app, '/api/auth/api-key/list', cookie), 'apiKeys'), 'the keys').length;
  const keysBefore = await keyCount();

  await checkTwoRuns(makeProject(steps), { recorded: recordedIds(steps) });

  assert.equal(await keyCount(), keysBefore + RUNS);
});

test('the calls recorded with the key run twice with only QADADDY_X_API_KEY set', async () => {
  const steps = loadKeyOnlySteps();
  const createKey = async (cookie: string): Promise<string> => {
    const response = await fetch(`${app.base}/api/auth/api-key/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: app.base, Cookie: cookie }, body: '{"name":"Playwright test"}',
    });
    return textOf(get(await response.json(), 'key'), 'the key');
  };

  await checkTwoRuns(makeProject(steps), { values: async (cookie) => ({ QADADDY_X_API_KEY: await createKey(cookie) }), recorded: recordedIds(steps) });
});

test('the chain four ids deep runs twice and each run revokes the invite it made', async () => {
  const steps = loadShareSteps();
  const noInviteLeft = async (room: Item, cookie: string): Promise<string[]> => {
    assert.deepEqual(get(await getJson(app, `/api/rooms/${room.id}/invites`, cookie), 'data'), []);
    return [];
  };

  await checkTwoRuns(makeProject(steps), { recorded: recordedIds(steps), moreIds: noInviteLeft });
});

test('the JSON calls around a Server Action run twice, and the action is a skipped step of the report', async () => {
  const steps = loadActionSteps();
  const project = makeProject(steps);

  await checkTwoRuns(project, { recorded: recordedIds(steps) });

  const { printed } = await play(project, { QADADDY_PASSWORD: DEMO_USER.password }, { BASE_URL: app.base }, '--reporter=json');
  const reported = listOf(get(parse(printed), 'suites', 0, 'specs', 0, 'tests', 0, 'results', 0, 'steps'), 'the steps of the report');
  const titles = reported.map((step) => textOf(get(step, 'title'), 'the title of a step'));
  assert.equal(titles.length, 18);
  assert.match(itemAt(titles, 12), /^13\. Left out: POST \/ \(Next\.js Server Action/);
});

test("a wrong password fails at step 1 with the server's answer, a missing one is asked for, and nothing is created", async () => {
  const project = makeProject(loadCsrfSteps());
  const cookie = await signIn(app);
  const beforeRun = await serverState(app, cookie);

  const wrong = await play(project, { QADADDY_PASSWORD: 'wrong-password' }, { BASE_URL: app.base });
  const missing = await play({ ...project, command: project.command.replace("QADADDY_PASSWORD='...' ", '') }, {}, { BASE_URL: app.base });

  assert.equal(wrong.code, 1);
  assert.match(wrong.printed, /› 1\. POST \/api\/auth\/sign-in\/email/);
  assert.match(wrong.printed, /The server answered 401: .*Invalid email or password/);
  assert.match(wrong.printed, /Expected: 200\s+Received: 401/);
  assert.doesNotMatch(wrong.printed, /wrong-password/);
  assert.equal(missing.code, 1);
  assert.match(missing.printed, /Set the QADADDY_PASSWORD environment variable/);
  assert.deepEqual(await serverState(app, cookie), beforeRun);
});

// ---------- the fields of the answers, against the built site ----------

const CHAINS = { csrf: loadCsrfSteps, 'API key': loadApiKeySteps, share: loadShareSteps, action: loadActionSteps };

/** Creates an asset as the page does, with the cookie of a session. */
async function createAsset(site: Site, cookie: string, body: object): Promise<void> {
  const csrfToken = textOf(get(await getJson(site, '/api/csrf', cookie), 'data', 'csrfToken'), 'the CSRF token');
  const response = await fetch(`${site.base}/api/assets`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: site.base, Cookie: cookie, 'X-CSRF-Token': csrfToken }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, await response.text());
}

test('four chains run three times on one database, also when the lists hold other kinds of items, and no field check fails', async () => {
  const site = await start(join(dir, 'fields.db'), { AUTH_RATE_LIMIT: 'off' });
  try {
    const projects = Object.entries(CHAINS).map(([name, load]): [string, Project] => [name, makeProject(load())]);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (attempt === 3) {
        const cookie = await signIn(site);
        await createAsset(site, cookie, { type: 'video', name: 'Welcome', url: 'https://media.example.com/a.mp4', durationSeconds: 30 });
        await createAsset(site, cookie, { type: 'ip_stream', name: 'Door', url: 'rtsp://10.0.0.5/stream1' });
      }
      for (const [name, project] of projects) {
        assert.match(project.text, /fieldChanges\(\[body\]/);
        const { code, printed } = await play(project, { QADADDY_PASSWORD: DEMO_USER.password }, { BASE_URL: site.base });
        assert.equal(code, 0, `${name}, run ${attempt}: ${printed}`);
      }
    }
  } finally {
    await site.stop();
  }
});

const isCall = (call: Call, method: string, url: string): boolean => call.method === method && call.url === url;
// How an answer changes while its status stays the same: [change, the step that fails, what it says]. No step for a change that is fine.
const CHANGES: Record<string, [change: (call: Call, json: unknown) => unknown, step?: string, message?: string]> = {
  'a field is gone from one answer': [
    (call, json) => {
      if (!isCall(call, 'POST', '/api/rooms')) return json;
      const { assetIds, ...room } = recordOf(get(json, 'data'), 'the new room');
      return { data: room };
    },
    '10. POST /api/rooms', 'data.assetIds is missing',
  ],
  'a field has another type in a list': [
    (call, json) => (isCall(call, 'GET', '/api/assets') ? { data: itemsOf(get(json, 'data')).map((asset) => ({ ...asset, name: 5 })) } : json),
    '8. GET /api/assets', 'data[].name is number, recorded as string',
  ],
  'every answer has a new field': [(_call, json) => {
    const data = get(json, 'data');
    return Array.isArray(data) ? { ...recordOf(json, 'the answer'), total: 1, data: itemsOf(data).map((item) => ({ ...item, extra: 1 })) } : { ...recordOf(json, 'the answer'), extra: { a: 1 } };
  }],
};

for (const [name, [change, step, message]] of Object.entries(CHANGES)) {
  test(`when ${name}, the chain ${step ? `fails at step ${step} with the name of the field and no value` : 'passes'}`, async () => {
    const site = await start(join(dir, `${randomUUID()}.db`), { AUTH_RATE_LIMIT: 'off' });
    const proxy = await changedSite(site, change);
    try {
      const project = makeProject(loadCsrfSteps());

      const { code, printed } = await play(project, { QADADDY_PASSWORD: DEMO_USER.password }, { BASE_URL: proxy.base });

      assert.equal(code, step ? 1 : 0, printed);
      if (!step) return;
      assert.ok(printed.includes(`› ${step} `) || printed.includes(`› ${step}\n`), printed);
      assert.match(printed, /fields that changed since the recording/);
      assert.ok(printed.includes(`"${message}"`), printed);
      // Every id, token and cookie the test was given, none of which may be in what it prints or writes.
      const given = new Set(proxy.answers.join('\n').match(/[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32,}/g));
      assert.ok(given.size >= 4);
      const written = filesUnder(join(project.folder, 'test-results')).map((file) => readFileSync(file, 'utf8')).join('\n');
      for (const value of [...given, DEMO_USER.password]) assert.ok(!(printed + written).includes(value), `${value} is printed or written`);
    } finally {
      await proxy.stop();
      await site.stop();
    }
  });
}

// ---------- a local server: failing runs, and the bytes that are sent ----------

const reply = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): unknown => response.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));

// Every kind of secret: a password in a body, a key in a query string, a token in a header, a session cookie the server sets.
const SECRETS = { QADADDY_PASSWORD: 'live-password', QADADDY_API_KEY: 'live-api-key', QADADDY_AUTHORIZATION: 'Bearer live-token' };
const API = 'https://api.example.com';
const secretChain = [
  { ...makeStep({ url: `${API}/login`, method: 'POST', headers: [{ name: 'Content-Type', value: 'application/json' }], body: { password: 'recorded-password' }, response: { csrf: 'recorded-csrf-1' } }), setCookies: ['sid'] },
  makeStep({ url: `${API}/me?api_key=recorded-api-key`, method: 'POST', headers: [{ name: 'Authorization', value: 'Bearer recorded-token' }, { name: 'X-CSRF-Token', value: 'recorded-csrf-1' }], body: { password: 'recorded-password' } }),
];
// How the second step goes wrong. The first one always signs in.
const FAILURES: Record<string, [answer: (response: ServerResponse) => unknown, message: RegExp]> = {
  'is refused': [(response) => reply(response, 401, { error: 'Not signed in' }), /The server answered 401: \{"error":"Not signed in"\}/],
  'answers with another success': [(response) => reply(response, 202, { token: 'live-token-2' }), /Expected: 200\s+Received: 202/],
  'gets no answer': [(response) => response.destroy(), /socket hang up/],
  'times out': [() => {}, /Test timeout of 5000ms exceeded/],
};

for (const [name, [answer, message]] of Object.entries(FAILURES)) {
  test(`a request that ${name} fails with a reason, and no password, key, token or cookie is printed or written`, async () => {
    const server = await listen((call, response) => {
      if (call.url === '/login') reply(response, 200, { csrf: 'live-csrf-12' }, { 'Set-Cookie': 'sid=live-session; Path=/; HttpOnly' });
      else answer(response);
    });
    try {
      const project = makeProject(secretChain);

      const { code, printed } = await play(project, SECRETS, { BASE_URL: server.base });

      assert.equal(code, 1);
      assert.match(printed, message);
      assert.match(printed, /› 2\. POST \/me\?api_key=\{QADADDY_API_KEY\}/, 'the failing step is named');
      assert.equal(server.received.length, 2);
      const { headers, url, body } = itemAt(server.received, 1);
      assert.deepEqual([headers.cookie, headers.authorization, headers['x-csrf-token'], url, body], ['sid=live-session', SECRETS.QADADDY_AUTHORIZATION, 'live-csrf-12', '/me?api_key=live-api-key', '{"password":"live-password"}']);
      const written = filesUnder(join(project.folder, 'test-results')).map((file) => readFileSync(file, 'utf8')).join('\n');
      assert.doesNotMatch(printed + written + project.text, /live-(password|api-key|token|session|csrf)|recorded-(password|api-key|token|csrf)/);
    } finally {
      await server.stop();
    }
  });
}

test('a step that no longer returns a value fails itself, and the step that sends the value is not reached', async () => {
  const server = await listen((call, response) => reply(response, 201, call.url === '/api/rooms' ? { data: {} } : { data: { ...recordOf(get(parse(textOf(itemAt(loadWriteSteps(), 0).responseBody, 'the recorded answer')), 'data'), 'the asset'), id: 'asset-0001-new' } }));
  try {
    const { code, printed } = await play(makeProject(loadWriteSteps()), { QADADDY_AUTHORIZATION: 'Bearer x' }, { BASE_URL: server.base });

    assert.equal(code, 1);
    assert.equal(server.received.length, 2);
    assert.match(printed, /› 2\. POST \/api\/rooms/);
    assert.match(printed, /data\.id, which step 3 sends/);
  } finally {
    await server.stop();
  }
});

test('an expired token is named with the command that passes a new one', async () => {
  const server = await listen((_call, response) => reply(response, 401, { error: 'Unauthorized' }));
  try {
    const expired = `Bearer ${jwt({ exp: Date.UTC(2026, 0, 2, 3, 4, 5) / 1000 })}`;
    const steps = [makeStep({ url: `${API}/me`, headers: [{ name: 'Authorization', value: expired }] })];

    const { printed } = await play(makeProject(steps), { QADADDY_AUTHORIZATION: expired }, { BASE_URL: server.base });

    assert.match(printed, /The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z\..* QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test chain\.spec\.ts/);
    assert.ok(!printed.includes(itemAt(expired.split('.'), 1)));
  } finally {
    await server.stop();
  }
});

test('bodies and hostile names arrive as recorded, with the recorded type', async () => {
  const hostile = '\'"`${process.exit(7)}\\ \r\n */ // é';
  const url = new URL(`${API}/it's/\`\${1}\``);
  url.searchParams.set(hostile, hostile);
  const typed = (type: string, body: string, path: string): Step => ({ ...makeStep({ url: `${API}/${path}`, method: 'POST', headers: [{ name: 'Content-Type', value: type }] }), body });
  const steps = [
    makeStep({ url: url.href, method: 'POST', headers: [{ name: 'Content-Type', value: 'application/json' }], body: { [hostile]: hostile } }),
    typed('text/plain;charset=UTF-8', hostile, 'text'),
    typed('application/json', 'not {json}', 'not-json'),
    typed('application/x-www-form-urlencoded', 'a=1+2&b=%C3%A9&a=3', 'form'),
    typed('multipart/form-data; boundary=XX', `--XX\r\nContent-Disposition: form-data; name="a"\r\n\r\n${hostile}\r\n--XX--\r\n`, 'multipart'),
    makeStep({ url: `${API}/purge`, method: 'PURGE' }),
  ];
  const server = await listen((_call, response) => reply(response, 200, {}));
  try {
    const { code, printed } = await play(makeProject(steps), {}, { BASE_URL: server.base });

    assert.equal(code, 0, printed);
    const sent = new URL(itemAt(server.received, 0).url, API);
    assert.equal(sent.pathname, url.pathname);
    assert.deepEqual([...sent.searchParams], [[hostile, hostile]]);
    assert.deepEqual(parse(itemAt(server.received, 0).body), { [hostile]: hostile });
    assert.deepEqual(server.received.slice(1).map(({ method, headers, body }) => [method, headers['content-type'], body]), [
      ...steps.slice(1, 5).map(({ headers, body }) => ['POST', itemAt(headers, 0).value, body]),
      ['PURGE', undefined, ''],
    ]);
  } finally {
    await server.stop();
  }
});

test('a number from a response is sent in a header, which Playwright takes as text only', async () => {
  const server = await listen((_call, response) => reply(response, 200, { id: 777777 }));
  try {
    const steps = [makeStep({ url: `${API}/items`, response: { id: 123456 } }), makeStep({ url: `${API}/next`, headers: [{ name: 'X-Item-Id', value: '123456' }] })];

    const { code, printed } = await play(makeProject(steps), {}, { BASE_URL: server.base });

    assert.equal(code, 0, printed);
    assert.equal(itemAt(server.received, 1).headers['x-item-id'], '777777');
  } finally {
    await server.stop();
  }
});

test('a chain that cannot be replayed sends nothing and says why', async () => {
  const id = 'thing-4f9a2c7e11';
  const server = await listen((_call, response) => reply(response, 200, {}));
  try {
    const steps = [
      makeStep({ url: `${API}/a` }),
      { ...makeStep({ url: `${API}/`, method: 'POST' }), responseBody: `1:{"id":"${id}"}`, leftOut: 'Next.js Server Action' },
      makeStep({ url: `${API}/things/${id}` }),
    ];

    const { code, printed } = await play(makeProject(steps), {}, { BASE_URL: server.base });

    assert.equal(code, 1);
    assert.match(printed, /This chain cannot be replayed as recorded\./);
    assert.equal(server.received.length, 0);
  } finally {
    await server.stop();
  }
});

test('a site that is down is reported without the headers of the request', async () => {
  const steps = [makeStep({ url: `${API}/me`, headers: [{ name: 'Authorization', value: 'Bearer recorded' }] })];

  const { code, printed } = await play(makeProject(steps), { QADADDY_AUTHORIZATION: 'Bearer live-token' }, { BASE_URL: `http://127.0.0.1:${await freePort()}` });

  assert.equal(code, 1);
  assert.match(printed, /ECONNREFUSED/);
  assert.doesNotMatch(printed, /live-token/);
});

// ---------- types ----------

test('the generated files pass a strict type check, with secrets redacted or not', async () => {
  const folder = join(dir, 'types');
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  const token = { name: 'Authorization', value: `Bearer ${jwt({ exp: 4102444800 })}` };
  const chains = [
    loadCsrfSteps(), loadCsrfSessionSteps(), loadApiKeySteps(), loadShareSteps(), loadActionSteps(), loadWriteSteps(), secretChain,
    [makeStep({ url: `${API}/shapes`, response: { none: null, list: [], mixed: [1, 'a'], deep: [{ a: [{ 'b-c': true }] }], by: { 42: 1 }, '@type': 'x', empty: {} } })],
    [{ ...makeStep({ url: `${API}/raw`, method: 'POST', headers: [{ name: 'Content-Type', value: 'application/json' }, token] }), body: 'not json' }],
  ];
  chains.forEach((steps, index) => {
    for (const redact of [true, false]) writeFileSync(join(folder, `chain-${index}-${redact}.spec.ts`), generatePlaywright(steps, correlate(steps).links, { redact }));
  });
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: true, module: 'nodenext', types: [] }, include: ['*.spec.ts'],
  }));

  const result = await ranOf(run(process.execPath, [join(NODE_MODULES, 'typescript/bin/tsc'), '-p', folder]));

  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});
