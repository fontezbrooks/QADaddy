// End-to-end: the fixtures recorded on this site -> correlate -> generate -> run the bash and
// TypeScript scripts twice each against `next start`, then check the server state.
//
// demo-signin-chain was recorded before the site asked for a CSRF token, so it is replayed
// against a server with CSRF_CHECK=off. Its whole chain, sign-in included, runs with only
// PASSWORD set: the scripts keep the session cookie the sign-in sets. Its three writes alone (a
// recording that starts after the sign-in) run with a session cookie passed in COOKIE.
//
// demo-csrf-chain was recorded with the token and is replayed against a server that checks it.
// See "the recording with the CSRF token" below. Run alone for the transcript:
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
import { isSignIn, loadCsrfSteps, loadCsrfWriteSteps, loadDemoSteps, loadDemoWriteSteps, responseId } from '../../extension/test/helpers.js';
import { build, start } from './site.mjs';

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
let app; // does not check the CSRF token: for the recording made before the site asked for one
let guarded; // checks it, as the site does by default

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'apidaddy-replay-'));
  if (!process.env.SKIP_BUILD) build();
  app = await start(join(dir, 'replay.db'), { AUTH_RATE_LIMIT: 'off', CSRF_CHECK: 'off' });
  guarded = await start(join(dir, 'guarded.db'), { AUTH_RATE_LIMIT: 'off' });
});

after(async () => {
  await app?.stop();
  await guarded?.stop();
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

const getData = async (base, path, cookie) => (await (await fetch(base + path, { headers: { Cookie: cookie } })).json()).data;

async function serverState(cookie, base = app.base) {
  return { assets: await getData(base, '/api/assets', cookie), rooms: await getData(base, '/api/rooms', cookie) };
}

const scriptEnv = (cookie) => ({ ...process.env, BASE_URL: app.base, COOKIE: cookie });

/** `env` gets the cookie of the session the server state is read with, for a script that uses that session. */
async function checkTwoRuns(command, script, env = scriptEnv, { base = app.base, recorded = recordedIds } = {}) {
  const cookie = await signIn(base);
  const created = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie, base);
    await run(command, [script], { env: await env(cookie) });

    const afterRun = await serverState(cookie, base);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, 'each run creates exactly one clock');
    assert.equal(newRooms.length, 1, 'each run creates exactly one room');
    assert.deepEqual(newRooms[0].assetIds, [newAssets[0].id], 'the new clock is in the new room');
    created.push(newAssets[0].id, newRooms[0].id);
  }
  assert.equal(new Set(created).size, RUNS * 2, 'every run got fresh ids');
  for (const id of created) assert.ok(!recorded.includes(id), 'no recorded id was reused');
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
    await checkTwoRuns(command, script(), () => chainEnv());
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

// ---------- the recording with the CSRF token ----------
//
// Every write of this recording sends X-CSRF-Token, the value GET /api/csrf returned earlier in
// the same chain. The generator does not link a request header to an earlier response yet, so
// the script reads the token from X_CSRF_TOKEN, and it works only with the current token of the
// session it uses. A script that signs in by itself gets a new session, whose token nobody can
// know before the run, so the whole chain stops at its first write. Linking the header fixes both.

const csrfChain = loadCsrfSteps();
const csrfWrites = loadCsrfWriteSteps();
const csrfRecordedIds = csrfWrites.slice(0, 2).map(responseId);
const { X_CSRF_TOKEN: ignoredToken, ...noTokenEnv } = cleanEnv;
const csrfTokenOf = async (cookie) => (await getData(guarded.base, '/api/csrf', cookie)).csrfToken;
const guardedEnv = (extra) => ({ ...noTokenEnv, BASE_URL: guarded.base, ...extra });

for (const [language, command, file, generate, needs] of languages) {
  const writesScript = () => writeScript(`csrf-${file}`, generate(csrfWrites, correlate(csrfWrites).links));

  test(`${language}: the writes recorded with a CSRF token run twice when given the session's cookie and its current token`, { skip: needs }, async () => {
    const withCurrentToken = async (cookie) => guardedEnv({ COOKIE: cookie, X_CSRF_TOKEN: await csrfTokenOf(cookie) });

    await checkTwoRuns(command, writesScript(), withCurrentToken, { base: guarded.base, recorded: csrfRecordedIds });
  });

  test(`${language}: those writes stop with 403 without the current token, and X_CSRF_TOKEN is asked for when it is not set`, { skip: needs }, async () => {
    const cookie = await signIn(guarded.base);
    const otherSession = await csrfTokenOf(await signIn(guarded.base));
    const recordedToken = csrfWrites[0].headers.find(({ name }) => name.toLowerCase() === 'x-csrf-token').value;
    const beforeRun = await serverState(cookie, guarded.base);

    await assert.rejects(run(command, [writesScript()], { env: guardedEnv({ COOKIE: cookie }) }), /X_CSRF_TOKEN/);
    for (const stale of [otherSession, recordedToken]) {
      await assert.rejects(run(command, [writesScript()], { env: guardedEnv({ COOKIE: cookie, X_CSRF_TOKEN: stale }) }), /403/);
    }
    assert.deepEqual(await serverState(cookie, guarded.base), beforeRun, 'nothing was created');
  });

  test(`${language}: the whole chain recorded with a CSRF token signs in and then stops at its first write with 403`, { skip: needs }, async () => {
    const live = await signIn(guarded.base);
    const script = writeScript(`csrf-whole-${file}`, generate(csrfChain, correlate(csrfChain).links));
    const env = guardedEnv({ PASSWORD: DEMO_USER.password, X_CSRF_TOKEN: await csrfTokenOf(live) });
    const beforeRun = await serverState(live, guarded.base);

    assert.ok(isSignIn(csrfChain[0]), 'the chain starts with the sign-in');
    // The token is current, but for another session: the script's own sign-in started a new one.
    await assert.rejects(run(command, [script], { env }), /403/);
    assert.deepEqual(await serverState(live, guarded.base), beforeRun, 'nothing was created');
  });
}
