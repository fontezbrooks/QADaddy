// The command line tool (cli/e2edaddy.js) with the real Playwright, against the built site: recordings saved
// without their secrets are run as a CI job runs them. What it says about wrong calls is in cli/test/cli.test.js.
// Needs no browser. Run alone:
//   node --test tests/cli.spec.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fromHar, toHar } from '../../extension/lib/recording.js';
import { changedSite, filesUnder, listen } from './proxy.mjs';
import { build, start } from './site.mjs';

const CLI = fileURLToPath(new URL('../../cli/e2edaddy.js', import.meta.url));
const NODE_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url));
const CHAINS = ['csrf', 'api-key', 'share', 'action'];
// The seeded user's password. Local test credentials, printed in the README; not a secret.
const PASSWORD = 'demo-password';
const ID_OR_TOKEN = /[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32,}/g;
const POLL_MS = 100;
const START_MS = 15_000;
// Nothing of the caller's shell may stand in for a value the test should ask for, or change what Playwright prints.
const { COOKIE: ignoredCookie, EMAIL: ignoredEmail, PASSWORD: ignoredPassword, BASE_URL: ignoredBase, CI: ignoredCi, ...cleanEnv } = process.env;

let dir;
let app;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'e2edaddy-cli-e2e-'));
  if (!process.env.SKIP_BUILD) build();
  app = await start(join(dir, 'cli.db'), { AUTH_RATE_LIMIT: 'off' });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const recorded = (chain) => readFileSync(new URL(`../../extension/test/fixtures/demo-${chain}-chain.har.json`, import.meta.url), 'utf8');

/** A project with Playwright and the recordings as the panel saves them. */
function makeProject() {
  const folder = join(dir, randomUUID());
  mkdirSync(join(folder, 'recordings'), { recursive: true });
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  for (const chain of CHAINS) writeFileSync(join(folder, `recordings/${chain}.har.json`), toHar(fromHar(recorded(chain)), { version: '0.1.0' }).text);
  return folder;
}

/** Starts the tool in `folder`. `ended` gives its exit code and what it printed. */
function startRun(folder, args, env) {
  const child = spawn(process.execPath, [CLI, 'run', ...args], { cwd: folder, env: { ...cleanEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  child.stdout.on('data', (chunk) => { printed += chunk; });
  child.stderr.on('data', (chunk) => { printed += chunk; });
  return { child, ended: new Promise((resolve) => child.once('close', (code) => resolve({ code, printed }))) };
}
const runTool = (folder, args, env) => startRun(folder, args, env).ended;

const ALL = CHAINS.map((chain) => `recordings/${chain}.har.json`);
const writtenIn = (folder) => filesUnder(join(folder, '.e2edaddy')).map((file) => readFileSync(file, 'utf8')).join('\n');

test('four cleaned recordings run twice with only PASSWORD and BASE_URL set, and leave no secret on disk', async () => {
  const folder = makeProject();
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { code, printed } = await runTool(folder, ALL, { PASSWORD, BASE_URL: app.base });

    assert.equal(code, 0, printed);
    assert.match(printed, /4 passed/);
  }

  const written = writtenIn(folder);
  assert.ok(!written.includes(PASSWORD));
  assert.doesNotMatch(written, /[0-9a-f]{64}|session_token/);
});

test('a changed answer ends with code 1, names the recording, the step and the field, and no id or secret is printed or written', async () => {
  const folder = makeProject();
  const proxy = await changedSite(app, (call, json) => (call.method === 'POST' && call.url === '/api/rooms' ? { data: { ...json.data, assetIds: 'none' } } : json));
  try {
    const { code, printed } = await runTool(folder, ['recordings/csrf.har.json'], { PASSWORD, BASE_URL: proxy.base });

    assert.equal(code, 1, printed);
    assert.match(printed, /csrf\.spec\.ts.*› 10\. POST \/api\/rooms/);
    assert.match(printed, /"data\.assetIds is string, recorded as list"/);
    const given = new Set(proxy.answers.join('\n').match(ID_OR_TOKEN));
    assert.ok(given.size >= 4);
    const all = printed + writtenIn(folder);
    for (const value of [...given, PASSWORD]) assert.ok(!all.includes(value), `${value} is printed or written`);
  } finally {
    await proxy.stop();
  }
});

test('a wrong password ends with code 1 and is neither printed nor written; a missing one is asked for', async () => {
  const folder = makeProject();

  const wrong = await runTool(folder, ['recordings/csrf.har.json'], { PASSWORD: 'wrong-password', BASE_URL: app.base });
  const missing = await runTool(folder, ['recordings/csrf.har.json'], { BASE_URL: app.base });

  assert.equal(wrong.code, 1);
  assert.match(wrong.printed, /The server answered 401/);
  assert.doesNotMatch(wrong.printed + writtenIn(folder), /wrong-password/);
  assert.equal(missing.code, 1);
  assert.match(missing.printed, /Set the PASSWORD environment variable/);
});

test('what follows "--" goes to Playwright: a JUnit report names each recording', async () => {
  const folder = makeProject();

  const { code, printed } = await runTool(folder, [...ALL.slice(0, 2), '--', '--reporter=junit'], { PASSWORD, BASE_URL: app.base });

  assert.equal(code, 0, printed);
  assert.match(printed, /^<testsuites [^>]*tests="2" failures="0"/m);
  for (const name of ['csrf', 'api-key']) assert.match(printed, new RegExp(`<testsuite name="${name}\\.spec\\.ts"`));
});

/** The running processes as { pid: parent pid }. */
const processes = () => Object.fromEntries(execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/)));
/** The processes that `pid` started, and those that they started. */
function startedBy(pid, all = processes()) {
  const children = Object.keys(all).filter((child) => all[child] === String(pid));
  return children.flatMap((child) => [child, ...startedBy(child, all)]);
}

test('a stop in the middle of a run ends Playwright and its worker too', { skip: process.platform === 'win32' ? 'needs ps' : false }, async () => {
  const folder = makeProject();
  const silent = await listen(() => {}); // never answers, so the run hangs at step 1
  try {
    const { child, ended } = startRun(folder, ['recordings/csrf.har.json'], { PASSWORD, BASE_URL: silent.base });
    for (const deadline = Date.now() + START_MS; silent.received.length === 0 && Date.now() < deadline;) await sleep(POLL_MS);
    assert.equal(silent.received.length, 1);

    const started = startedBy(child.pid);
    assert.ok(started.length >= 2, 'Playwright and its worker run');
    child.kill('SIGINT');
    const { code, printed } = await ended;

    assert.equal(code, 130, printed);
    assert.match(printed, /1 interrupted/);
    const left = processes();
    assert.deepEqual(started.filter((pid) => left[pid] !== undefined), [], 'none of them is left');
    assert.ok(!(printed + writtenIn(folder)).includes(PASSWORD));
    assert.ok(existsSync(join(folder, '.e2edaddy/csrf.spec.ts')));
  } finally {
    await silent.stop();
  }
});
