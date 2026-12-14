// End-to-end: the fixture recorded on this site -> correlate -> generate -> run the bash and
// TypeScript scripts twice each against `next start`, then check the server state.
// The same assertions as extension/test/e2e.test.js, which does this for the old server.mjs site.
//
// The whole recorded chain, sign-in included, runs with only PASSWORD set: the scripts keep the
// session cookie the sign-in sets. The three writes alone (a recording that starts after the
// sign-in) run with a session cookie passed in COOKIE. Run alone for the transcript:
//   node --test tests/replay.spec.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { correlate } from '../../extension/lib/correlate.js';
import { generateBash, generateTypeScript } from '../../extension/lib/codegen.js';
import { isSignIn, loadDemoSteps, loadDemoWriteSteps, responseId } from '../../extension/test/helpers.js';
import { build, start } from './server.mjs';

// Async, so the test process can go on reading the server's output while a script runs.
const run = promisify(execFile);
const RUNS = 2;
const SIGN_INS_IN_A_ROW = 5; // more than Better Auth's default of 3 per 10 seconds
// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: 'demo@example.com', password: 'demo-password' };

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

const steps = loadDemoWriteSteps();
const { links } = correlate(steps);
const recordedIds = steps.slice(0, 2).map(responseId);

let dir;
let app;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'apidaddy-replay-'));
  if (!process.env.SKIP_BUILD) build();
  app = await start(join(dir, 'replay.db'), { AUTH_RATE_LIMIT: 'off' });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const post = (base, path, body, headers = {}) =>
  fetch(`${base}/api/auth${path}`, {
    method: 'POST',
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
    body: JSON.stringify(body),
  });

/** Signs the demo user in and returns the session as a Cookie header value. */
async function signIn(base = app.base) {
  const response = await post(base, '/sign-in/email', DEMO_USER);
  assert.equal(response.status, 200, `sign-in failed: ${await response.text()}`);
  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
}

async function signOut(cookie) {
  assert.equal((await post(app.base, '/sign-out', {}, { Cookie: cookie })).status, 200);
}

async function serverState(cookie) {
  const get = async (path) => (await (await fetch(app.base + path, { headers: { Cookie: cookie } })).json()).data;
  return { assets: await get('/api/assets'), rooms: await get('/api/rooms') };
}

const scriptEnv = (cookie) => ({ ...process.env, BASE_URL: app.base, COOKIE: cookie });

async function checkTwoRuns(command, script, env) {
  const cookie = await signIn();
  const created = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie);
    await run(command, [script], { env: env ?? scriptEnv(cookie) });

    const afterRun = await serverState(cookie);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, 'each run creates exactly one clock');
    assert.equal(newRooms.length, 1, 'each run creates exactly one room');
    assert.deepEqual(newRooms[0].assetIds, [newAssets[0].id], 'the new clock is in the new room');
    created.push(newAssets[0].id, newRooms[0].id);
  }
  assert.equal(new Set(created).size, RUNS * 2, 'every run got fresh ids');
  for (const id of created) assert.ok(!recordedIds.includes(id), 'no recorded id was reused');
}

function writeScript(name, text) {
  const script = join(dir, name);
  writeFileSync(script, text);
  return script;
}

test('the recorded chain is the three writes with two links', () => {
  assert.equal(steps.length, 3);
  assert.equal(links.length, 2);
});

test('the generated bash script runs twice against the demo with fresh ids', { skip }, async () => {
  await checkTwoRuns('bash', writeScript('chain.sh', generateBash(steps, links)));
});

test('the generated TypeScript script runs twice against the demo with fresh ids', async () => {
  // .mts, so Node reads it as an ES module whatever package.json is nearby.
  await checkTwoRuns(process.execPath, writeScript('chain.mts', generateTypeScript(steps, links)));
});

test('a redacted script refuses to run until COOKIE is supplied', { skip }, async () => {
  const script = writeScript('redacted.sh', generateBash(steps, links));
  const { COOKIE, ...env } = scriptEnv('');

  await assert.rejects(run('bash', [script], { env }), /Set COOKIE/);
});

test('with the session signed out, both scripts stop at the first call with 401', { skip }, async () => {
  const cookie = await signIn();
  const live = await signIn();
  await signOut(cookie);
  const beforeRun = await serverState(live);

  await assert.rejects(run('bash', [writeScript('signed-out.sh', generateBash(steps, links))], { env: scriptEnv(cookie) }), /Not signed in/);
  await assert.rejects(
    run(process.execPath, [writeScript('signed-out.mts', generateTypeScript(steps, links))], { env: scriptEnv(cookie) }),
    /failed with 401/,
  );
  assert.deepEqual(await serverState(live), beforeRun, 'nothing was created');
});

// ---------- the whole chain, sign-in included ----------

const wholeChain = loadDemoSteps();
const wholeLinks = correlate(wholeChain).links;
// Only PASSWORD: no COOKIE, no EMAIL. The recorded session was signed out before the fixture was written.
const { COOKIE: ignoredCookie, EMAIL: ignoredEmail, ...cleanEnv } = process.env;
const chainEnv = (extra = { PASSWORD: DEMO_USER.password }, base = app.base) => ({ ...cleanEnv, BASE_URL: base, ...extra });
const languages = [
  ['bash', 'bash', 'whole.sh', generateBash, skip],
  ['TypeScript', process.execPath, 'whole.mts', generateTypeScript, false],
];

for (const [language, command, file, generate, needs] of languages) {
  const script = () => writeScript(file, generate(wholeChain, wholeLinks));

  test(`${language}: the whole recorded chain, sign-in included, runs twice with only PASSWORD set`, { skip: needs }, async () => {
    const text = generate(wholeChain, wholeLinks);

    assert.ok(isSignIn(wholeChain[0]), 'the chain starts with the sign-in');
    assert.doesNotMatch(text, /\bCOOKIE\b|demo-password|session_token/);
    await checkTwoRuns(command, script(), chainEnv());
  });

  test(`${language}: the sign-in response, which holds the session token, is not printed`, { skip: needs }, async () => {
    const { stdout, stderr } = await run(command, [script()], { env: chainEnv() });

    assert.doesNotMatch(stdout + stderr, /"token"|session_token/);
    assert.match(stdout, /Boardroom/, 'the other responses are');
  });

  test(`${language}: a wrong PASSWORD or EMAIL stops at step 1 with the server's message, and a missing PASSWORD is asked for`, { skip: needs }, async () => {
    const live = await signIn();
    const beforeRun = await serverState(live);

    await assert.rejects(run(command, [script()], { env: chainEnv({ PASSWORD: 'wrong-password' }) }), /Invalid email or password/);
    await assert.rejects(run(command, [script()], { env: chainEnv({ PASSWORD: DEMO_USER.password, EMAIL: 'nobody@example.com' }) }), /Invalid email or password/);
    await assert.rejects(run(command, [script()], { env: chainEnv({}) }), /PASSWORD/);
    assert.deepEqual(await serverState(live), beforeRun, 'nothing was created');
  });

  test(`${language}: with the rate limit on, a 429 stops the script with a readable message`, { skip: needs }, async () => {
    const limited = await start(join(dir, `limited-${file}.db`));
    try {
      const signInOnly = writeScript(`sign-in-${file}`, generate(wholeChain.filter(isSignIn), []));
      const runs = [];
      for (let attempt = 0; attempt < SIGN_INS_IN_A_ROW; attempt += 1) {
        runs.push(await run(command, [signInOnly], { env: chainEnv(undefined, limited.base) }).then(() => '', (failure) => failure.stderr));
      }

      assert.equal(runs[0], '', 'the first sign-in works');
      assert.match(runs.join('\n'), /429|Too many requests/i);
    } finally {
      await limited.stop();
    }
  });
}

test('the sign-in rate limit is on by default and off with AUTH_RATE_LIMIT=off', async () => {
  const statuses = async (base) => {
    const responses = [];
    for (let attempt = 0; attempt < SIGN_INS_IN_A_ROW; attempt += 1) responses.push((await post(base, '/sign-in/email', DEMO_USER)).status);
    return responses;
  };
  const limited = await start(join(dir, 'limited.db'));
  try {
    assert.ok((await statuses(limited.base)).includes(429), 'the default server answers 429');
  } finally {
    await limited.stop();
  }

  assert.deepEqual(await statuses(app.base), Array(SIGN_INS_IN_A_ROW).fill(200));
});
