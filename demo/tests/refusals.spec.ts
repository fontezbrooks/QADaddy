// The refusal test (qadaddy run --refusals) with the real Playwright: against the built site, where every call that must be
// refused is refused, and against the same site with one fault (brokenSite in proxy.ts), which the run has to name.
// Both accounts are made here. Needs no browser. Run alone:
//   node --test tests/refusals.spec.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { fromHar, refusalTest, toHar } from '../../extension/lib/recording.ts';
import type { Entry, Recording } from '../../extension/lib/types.ts';
import { get, itemAt, parse, recordOf, text as textOf, there } from '../../extension/test/helpers.ts';
import { type Fault, brokenSite, filesUnder, listen } from './proxy.ts';
import { ranOf } from './reading.ts';
import { type Site, build, start } from './site.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(ROOT, 'dist/cli/qadaddy.js');
const NODE_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url));
const FIRST = { name: 'First', email: 'first@example.com', password: 'first-test-password' };
const SECOND = { name: 'Second', email: 'second@example.com', password: 'second-test-password' };
const ENV = { QADADDY_EMAIL: FIRST.email, QADADDY_PASSWORD: FIRST.password };
const BOTH = { ...ENV, QADADDY_EMAIL_2: SECOND.email, QADADDY_PASSWORD_2: SECOND.password };
// Nothing of the caller's shell may stand in for a value the test should ask for, or change what Playwright prints.
const { QADADDY_COOKIE: ignored1, QADADDY_EMAIL: ignored2, QADADDY_PASSWORD: ignored3, QADADDY_EMAIL_2: ignored4, QADADDY_PASSWORD_2: ignored5, BASE_URL: ignored6, CI: ignored7, ...cleanEnv } = process.env;

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-refusals-'));
  if (!process.env.SKIP_BUILD) build();
  app = await start(join(dir, 'refusals.db'), { AUTH_RATE_LIMIT: 'off' });
  for (const account of [FIRST, SECOND]) {
    const response = await fetch(`${app.base}/api/auth/sign-up/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: app.base }, body: JSON.stringify(account) });
    assert.equal(response.status, 200, await response.text());
  }
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const fixture = (name: string): Recording => fromHar(readFileSync(new URL(`../../extension/test/fixtures/demo-${name}-chain.har.json`, import.meta.url), 'utf8'));
const save = (recording: Recording): string => toHar(recording, { version: '0.1.0' }).text;

/** The recording with a `GET` of `path` after the call that `isBefore` finds, sent with the same cookie. `path` gets the address of that call. */
function withRead(recording: Recording, isBefore: (entry: Entry) => boolean, path: (url: URL) => string): Recording {
  const at = recording.entries.findIndex(isBefore);
  const { request, response, ...rest } = itemAt(recording.entries, at);
  const url = path(new URL(request.url));
  const read = { ...rest, request: { method: 'GET', url, headers: there(request.headers, 'headers').filter(({ name }) => /^cookie$/i.test(name)) }, response: { ...response, status: 200 } };
  return { ...recording, entries: recording.entries.toSpliced(at + 1, 0, read) };
}
const addsAsset = ({ request }: Entry): boolean => /\/api\/rooms\/[^/]+\/assets$/.test(request.url);
// The page of the demo never asks for one room. A `GET` of it stands here as a page would send it.
const shareWithRoom = () => withRead(fixture('share'), addsAsset, ({ href }) => href.replace(/\/assets$/, ''));

const RECORDINGS = { csrf: () => fixture('csrf'), 'api-key': () => fixture('api-key'), share: shareWithRoom };

/** A project with Playwright and these recordings, as the panel saves them. */
function makeProject(recordings: Record<string, Recording>): string {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  for (const [name, recording] of Object.entries(recordings)) writeFileSync(join(folder, `${name}.har.json`), save(recording));
  return folder;
}

const exec = promisify(execFile);
/** Runs the tool in `folder`, as a person does. */
async function run(folder: string, names: string[], env: NodeJS.ProcessEnv, options: string[] = [], command = [CLI]): Promise<{ code: unknown; printed: string }> {
  const args = [...command, 'run', '--refusals', ...names.map((name) => `${name}.har.json`), ...(options.length > 0 ? ['--', ...options] : [])];
  const result = await ranOf(exec(process.execPath, args, { cwd: folder, env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: 'never', ...env }, maxBuffer: 1e8 }));
  return { code: result.code, printed: `${result.stdout}${result.stderr}` };
}

/** The texts inside a zip file, as Playwright puts one into its HTML report. */
function unzipped(zip: Buffer): string[] {
  const texts: string[] = [];
  for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at !== -1; at = zip.indexOf('PK\x01\x02', at + 4, 'latin1')) {
    const [method, size, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 42)];
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    texts.push((method === 0 ? data : inflateRawSync(data)).toString());
  }
  return texts;
}
const inReport = (html: string): string[] => [...html.matchAll(/data:application\/zip;base64,([A-Za-z0-9+/=]+)/g)].flatMap(([, data = '']) => unzipped(Buffer.from(data, 'base64')));

/** Everything that a run wrote in `folder`: the tests, the results, and the HTML report, when there is one, with what is packed in it. */
function writtenIn(folder: string): string {
  const files = ['.qadaddy', 'playwright-report'].filter((name) => existsSync(join(folder, name))).flatMap((name) => filesUnder(join(folder, name)).map((file) => readFileSync(file, 'utf8')));
  return [...files, ...files.flatMap(inReport)].join('\n');
}

// ---------- the healthy site ----------

test('the CSRF, the API key and the share chain run twice on one database, all pass, and no healthy call is reported', async () => {
  const folder = makeProject(Object.fromEntries(Object.entries(RECORDINGS).map(([name, make]) => [name, make()])));
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { code, printed } = await run(folder, Object.keys(RECORDINGS), { ...BOTH, BASE_URL: app.base });

    assert.equal(code, 0, printed);
    assert.match(printed, /3 passed/);
    assert.doesNotMatch(printed, /skipped|NOT/);
  }
});

test('a site that replaces the session cookie part-way passes too', async () => {
  const rotating = await start(join(dir, 'rotating.db'), { AUTH_RATE_LIMIT: 'off', AUTH_ROTATE_SESSION: 'on' });
  try {
    for (const account of [FIRST, SECOND]) await fetch(`${rotating.base}/api/auth/sign-up/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: rotating.base }, body: JSON.stringify(account) });

    const { code, printed } = await run(makeProject({ csrf: fixture('csrf') }), ['csrf'], { ...BOTH, BASE_URL: rotating.base });

    assert.equal(code, 0, printed);
  } finally {
    await rotating.stop();
  }
});

test('without a second account the other kinds pass, and the run says what is not tested: in the command, in the list and in the summary', async () => {
  const folder = makeProject({ csrf: fixture('csrf') });

  const { code, printed } = await run(folder, ['csrf'], { ...ENV, BASE_URL: app.base });

  assert.equal(code, 0, printed);
  assert.match(printed, /^qadaddy: csrf\.har\.json: NOT tested as another user: 3 calls\. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account\.$/m);
  assert.match(printed, /^\s+- .* › NOT tested as another user: 3 calls\. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2/m);
  assert.match(printed, /1 skipped\s+1 passed/);
  assert.doesNotMatch(printed, /refuses calls .*as another user/);
});

test('get-session answers 200 without sign-in: it is named with both explanations, and passes once it is marked', async () => {
  const recording = withRead(fixture('csrf'), addsAsset, ({ origin }) => `${origin}/api/auth/get-session`);
  const mark = 'no sign-in: GET /api/auth/get-session';
  const folder = makeProject({ open: recording, marked: { ...recording, refusals: { statuses: {}, openCalls: [mark] } } });

  const open = await run(folder, ['open'], { ...BOTH, BASE_URL: app.base });
  const marked = await run(folder, ['marked'], { ...BOTH, BASE_URL: app.base });

  assert.equal(open.code, 1, open.printed);
  assert.equal(open.printed.match(/was NOT refused/g)?.length, 1);
  assert.match(open.printed, /Step 14, GET \/api\/auth\/get-session, was NOT refused without sign-in\./);
  assert.match(open.printed, /security bug: anyone can read this without signing in/);
  assert.match(open.printed, /If this call is meant to be open to everyone, add this to "Calls not to check"/);
  assert.ok(open.printed.includes(mark));
  assert.equal(marked.code, 0, marked.printed);
});

// ---------- the same site with one fault ----------

// fault: [the first call that the run names, what it says, the kind of every call it names]
const FAULTS: Record<Exclude<Fault, 'none'>, [first: string, words: RegExp, mark: RegExp]> = {
  'sign-in': ['Step 4, GET /api/assets, was NOT refused without sign-in', /anyone can read this without signing in/, /no sign-in: /],
  token: ['Step 7, POST /api/assets, was NOT refused without the CSRF token', /another website can make the browser of a signed-in user send this call/, /no CSRF token: /],
  read: ['Step 14, GET /api/rooms/*, was NOT refused as another user', /one user can read what belongs to another user/, /other user: GET /],
  write: ['Step 13, POST /api/rooms/*/assets, was NOT refused as another user', /one user can change what belongs to another user/, /other user: (POST|DELETE) /],
};

for (const fault of ['sign-in', 'token', 'read', 'write'] as const) {
  const [first, words, mark] = FAULTS[fault];
  test(`a site with the fault "${fault}": the run fails at the right step in plain words, names nothing else, and no secret is printed or written`, async () => {
    const folder = makeProject({ share: shareWithRoom() });
    const site = await brokenSite(app, fault);
    try {
      const { code, printed } = await run(folder, ['share'], { ...BOTH, BASE_URL: site.base }, ['--reporter=list,html']);

      assert.equal(code, 1, printed);
      const open = there(printed.match(/Step \d+, .* was NOT refused .*/g), 'a call that was not refused');
      assert.ok(open[0].startsWith(first), open.join('\n'));
      assert.match(printed, words);
      assert.doesNotMatch(printed, /not clear whether/);
      const marks = there(printed.match(/^\s+(no sign-in|no CSRF token|other user): .*$/gm), 'the marks');
      assert.equal(marks.length, open.length);
      for (const line of marks) assert.match(line, mark);

      const all = printed + writtenIn(folder);
      assert.ok(all.includes('was NOT refused') && inReport(readFileSync(join(folder, 'playwright-report/index.html'), 'utf8')).join('').includes('was NOT refused'), 'the packed report was read');
      const secrets = new Set([FIRST.password, SECOND.password, ...site.answers.filter((text) => !text.startsWith('{"error"')).flatMap((text) => [...text.matchAll(/"(?:csrfToken|token|key)":"([^"]+)"|session_token=([^;]+)/g)].map(([, token, cookie]) => there(token ?? cookie, 'a secret')))]);
      assert.ok(secrets.size >= 6);
      for (const secret of secrets) assert.ok(!all.includes(secret) && !all.includes(decodeURIComponent(secret)), 'a secret is printed or written');
    } finally {
      await site.stop();
    }
  });
}

test('one run names every hole of a site that checks no token, to the last step', async () => {
  const recording = shareWithRoom();
  const folder = makeProject({ share: recording });
  const site = await brokenSite(app, 'token');
  try {
    const { printed } = await run(folder, ['share'], { ...ENV, BASE_URL: site.base });

    const wanted = refusalTest(recording).calls.filter(({ kind }) => kind === 'no CSRF token').map(({ index, call }) => `Step ${index + 1}, ${call}, was NOT refused without the CSRF token.`);
    assert.equal(wanted.length, 5);
    assert.deepEqual([...new Set(printed.match(/Step \d+, .* was NOT refused .*/g))], wanted);
    assert.match(printed, /Step 13 itself then answered 409 instead of 201\. This can come from a call that should have been refused and went through before it: step 13 without the CSRF token\./);
  } finally {
    await site.stop();
  }
});

test('a fault that only looks like a refusal is found: without its own token the second user gets a 403, and the room is open', async () => {
  const site = await brokenSite(app, 'write');
  const signIn = async ({ email, password }: typeof FIRST): Promise<string> => {
    const response = await fetch(`${site.base}/api/auth/sign-in/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: site.base }, body: JSON.stringify({ email, password }) });
    return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
  };
  const send = async (path: string, headers: Record<string, string>, body?: object): Promise<{ status: number; data?: unknown }> => {
    const response = await fetch(site.base + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: site.base, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, ...recordOf(await response.json(), 'the answer') };
  };
  try {
    const [first, second] = await Promise.all([signIn(FIRST), signIn(SECOND)]);
    const tokenOf = async (Cookie: string): Promise<string> => textOf(get((await send('/api/csrf', { Cookie })).data, 'csrfToken'), 'the CSRF token');
    const [tokenOfFirst, tokenOfSecond] = await Promise.all([tokenOf(first), tokenOf(second)]);
    const room = get((await send('/api/rooms', { Cookie: first, 'X-CSRF-Token': tokenOfFirst }, { name: 'Open' })).data, 'id');
    const assetId = get((await send('/api/assets', { Cookie: second, 'X-CSRF-Token': tokenOfSecond }, { type: 'clock', name: 'Mine', timezone: 'UTC' })).data, 'id');
    const add = (headers: Record<string, string>) => send(`/api/rooms/${room}/assets`, { Cookie: second, ...headers }, { assetId });
    assert.equal((await add({})).status, 403, 'this looks like a refusal');
    assert.equal((await add({ 'X-CSRF-Token': tokenOfFirst })).status, 403, 'and this too');
    assert.equal((await add({ 'X-CSRF-Token': tokenOfSecond })).status, 201, 'but the room is open');

    const { code, printed } = await run(makeProject({ csrf: fixture('csrf') }), ['csrf'], { ...BOTH, BASE_URL: site.base });

    assert.equal(code, 1);
    assert.match(printed, /Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused as another user\.\s+It was sent by the second user, signed in with QADADDY_EMAIL_2, with the record of the first user from step 10, and the site answered 201\./);
  } finally {
    await site.stop();
  }
});

// ---------- a recording without its sign-in ----------

test('a site whose sign-in is at another address: the call that the page sent before it is no false alarm, and a hole behind it is found', async () => {
  const TOKEN = 'Bearer token-from-elsewhere-123';
  const ask = (operationName: string, at: number, isSignedIn: boolean, data: object, setCookie?: string): Entry => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 14, 18, 0, at)).toISOString(), time: 5,
    request: { method: 'POST', url: 'http://localhost:3000/graphql', headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Accept-Encoding', value: 'gzip' }, ...(at > 0 ? [{ name: 'Cookie', value: 'visit=abc' }] : []), ...(isSignedIn ? [{ name: 'Authorization', value: TOKEN }] : [])], postData: { mimeType: 'application/json', text: JSON.stringify({ operationName, query: `query ${operationName} { x }`, variables: { at } }) } },
    response: { status: 200, headers: setCookie ? [{ name: 'Set-Cookie', value: setCookie }] : [], content: { mimeType: 'application/json', text: JSON.stringify({ data }) } },
  });
  const entries = [ask('Hello', 0, false, { a: 1 }, 'visit=abc; Path=/'), ask('Flags', 1, false, { a: 1 }), ask('Me', 2, true, { a: 1 }), ask('Notes', 3, true, { a: 1 }), ask('Flags', 4, true, { a: 1 })];
  const folder = makeProject({});
  writeFileSync(join(folder, 'app.har.json'), save(fromHar(JSON.stringify({ log: { entries } }))));
  const siteWith = (open: string[]) => listen((call, response) => {
    const operationName = textOf(get(parse(call.body), 'operationName'), 'the name of the operation');
    const isOpen = call.headers.authorization === TOKEN || open.includes(operationName);
    response.writeHead(200, { 'Content-Type': 'application/json', ...(operationName === 'Hello' ? { 'Set-Cookie': 'visit=new; Path=/' } : {}) }).end(isOpen ? '{"data":{"a":1}}' : '{"errors":[{"message":"Unauthorized"}]}');
  });
  const play = async (open: string[]) => {
    const site = await siteWith(open);
    try { return await run(folder, ['app'], { QADADDY_AUTHORIZATION: TOKEN, BASE_URL: site.base }); } finally { await site.stop(); }
  };

  const strict = await play(['Hello']);
  const healthy = await play(['Hello', 'Flags']);
  const broken = await play(['Hello', 'Flags', 'Me']);

  // The recording shows that the page gets Flags before the sign-in. A site that refuses it there fails at the real call, not at a refused one.
  assert.doesNotMatch(strict.printed, /was NOT refused/);
  assert.match(healthy.printed, /qadaddy: app\.har\.json: The recording holds no sign-in/);
  assert.match(healthy.printed, /Of 5 recorded calls 3 are tested\. 1 is left out, and the reasons are listed\. 1 was sent without a session/);
  assert.deepEqual(healthy.printed.match(/Step \d+, .* was NOT refused .*/g), ['Step 5, POST /graphql Flags, was NOT refused without sign-in.']);
  assert.match(healthy.printed, /The page sends this call before the sign-in too, so it may be open on purpose\./);
  assert.deepEqual(broken.printed.match(/Step \d+, .* was NOT refused .*/g), ['Step 3, POST /graphql Me, was NOT refused without sign-in.', 'Step 5, POST /graphql Flags, was NOT refused without sign-in.']);
  assert.equal(broken.printed.match(/The page sends this call before the sign-in too/g)?.length, 1);
});

// ---------- accounts, and a site that does not answer ----------

test('the wrong password of the second account, and one account twice, are said in a clear line', async () => {
  const folder = makeProject({ csrf: fixture('csrf') });

  const wrong = await run(folder, ['csrf'], { ...BOTH, QADADDY_PASSWORD_2: 'a-wrong-password', BASE_URL: app.base });
  const twice = await run(folder, ['csrf'], { ...BOTH, QADADDY_EMAIL_2: FIRST.email, BASE_URL: app.base });

  assert.equal(wrong.code, 1);
  assert.match(wrong.printed, /NOT tested as another user: step 13, POST \/api\/rooms\/\*\/assets\.\s+The second user could not do step 1 \(POST \/api\/auth\/sign-in\/email\) itself: the site answered 401\. Check QADADDY_EMAIL_2 and QADADDY_PASSWORD_2\./);
  assert.doesNotMatch(wrong.printed + writtenIn(folder), /a-wrong-password/);
  assert.equal(twice.code, 2);
  assert.equal(twice.printed, 'qadaddy: csrf.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.\n');
});

test('a refused call that gets no answer is not a refusal, and its cookie and token are not printed', async () => {
  // Hangs up on every write without a token, and passes the rest on.
  const site = await brokenSite(app, 'none');
  const gate = await listen((call, response) => {
    if (call.method === 'POST' && !call.url.startsWith('/api/auth/') && !call.headers['x-csrf-token']) {
      response.destroy();
      return;
    }
    fetch(site.base + call.url, { method: call.method, headers: Object.fromEntries(Object.entries(call.headers).filter(([name]) => !['host', 'connection', 'content-length'].includes(name)).map(([name, value]) => [name, String(value)])), ...(call.body ? { body: call.body } : {}) })
      .then(async (answer) => response.writeHead(answer.status, { 'content-type': 'application/json', 'set-cookie': answer.headers.getSetCookie() }).end(await answer.text()));
  });
  try {
    const folder = makeProject({ csrf: fixture('csrf') });
    const { code, printed } = await run(folder, ['csrf'], { ...ENV, BASE_URL: gate.base });

    assert.equal(code, 1);
    assert.match(printed, /Step 7, POST \/api\/assets: it is not clear whether this is refused without the CSRF token\.\s+It was sent by the first user, signed in, without the CSRF token, and there was no answer\./);
    assert.doesNotMatch(printed + writtenIn(folder), /session_token=|Call log/);
  } finally {
    await gate.stop();
    await site.stop();
  }
});

// ---------- the file, and the package ----------

test('the refusal tests of all chains pass a strict tsc', async () => {
  const folder = makeProject({});
  for (const name of ['csrf', 'api-key', 'share', 'action', 'signin']) writeFileSync(join(folder, `${name}.spec.ts`), refusalTest(fixture(name)).text);
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: true, module: 'nodenext', types: [] }, include: ['*.spec.ts'],
  }));

  const result = await ranOf(exec(process.execPath, [join(NODE_MODULES, 'typescript/bin/tsc'), '-p', folder]));

  assert.equal(result.stdout + result.stderr, '');
});

test('the tool works from its packed file, installed in an empty folder: a healthy site passes, a fault is found', async () => {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  const npmEnv = Object.fromEntries(Object.entries(cleanEnv).filter(([name]) => !/^npm_/i.test(name)));
  // Without --ignore-scripts npm would build dist/ again, under the other spec files that use it at the same time.
  const [packedFile] = [parse((await exec('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', folder], { cwd: ROOT, env: npmEnv })).stdout)].flat();
  const filename = textOf(get(packedFile, 'filename'), 'the name of the packed file');
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  await exec('npm', ['install', '-D', '--offline', '--no-audit', '--no-fund', `./${filename}`], { cwd: folder, env: npmEnv });
  for (const name of ['@playwright', 'playwright', 'playwright-core']) symlinkSync(join(NODE_MODULES, name), join(folder, 'node_modules', name));
  writeFileSync(join(folder, 'csrf.har.json'), save(fixture('csrf')));
  const packed = [join(folder, 'node_modules/qadaddy/dist/cli/qadaddy.js')];
  const site = await brokenSite(app, 'write');
  try {
    const healthy = await run(folder, ['csrf'], { ...BOTH, BASE_URL: app.base }, [], packed);
    const broken = await run(folder, ['csrf'], { ...BOTH, BASE_URL: site.base }, [], packed);

    assert.equal(healthy.code, 0, healthy.printed);
    assert.equal(broken.code, 1, broken.printed);
    assert.match(broken.printed, /Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused as another user/);
  } finally {
    await site.stop();
  }
});
