// End-to-end: the fixture recorded on this site -> correlate -> generate -> run the bash and
// TypeScript scripts twice each against `next start`, then check the server state.
//
// demo-csrf-chain is replayed three ways:
// - whole, sign-in included, with only PASSWORD set: the scripts keep the session cookie the
//   sign-in sets and take the CSRF token from the response of GET /api/csrf;
// - without the sign-in (a recording that starts after it), with a session cookie in COOKIE;
// - its three writes alone (the token call was not recorded), with COOKIE and X_CSRF_TOKEN.
// Run alone for the transcript:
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
import { isSignIn, loadCsrfSessionSteps, loadCsrfSteps, loadCsrfWriteSteps, responseId } from '../../extension/test/helpers.js';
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

// The recording as if it had started after the sign-in.
const steps = loadCsrfSessionSteps();
const { links } = correlate(steps);
const csrfWrites = loadCsrfWriteSteps();
const recordedIds = csrfWrites.slice(0, 2).map(responseId);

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
async function signIn() {
  const response = await post(app.base, '/sign-in/email', DEMO_USER);
  assert.equal(response.status, 200, `sign-in failed: ${await response.text()}`);
  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
}

async function signOut(cookie) {
  assert.equal((await post(app.base, '/sign-out', {}, { Cookie: cookie })).status, 200);
}

const getData = async (path, cookie) => (await (await fetch(app.base + path, { headers: { Cookie: cookie } })).json()).data;

async function serverState(cookie) {
  return { assets: await getData('/api/assets', cookie), rooms: await getData('/api/rooms', cookie) };
}

// The scripts get nothing from the caller's shell that they could use in place of a value they should find themselves.
const { COOKIE: ignoredCookie, EMAIL: ignoredEmail, X_CSRF_TOKEN: ignoredToken, ...cleanEnv } = process.env;
const scriptEnv = (cookie) => ({ ...cleanEnv, BASE_URL: app.base, COOKIE: cookie });

/** `env` gets the cookie of the session the server state is read with, for a script that uses that session. */
async function checkTwoRuns(command, script, env = scriptEnv) {
  const cookie = await signIn();
  const created = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie);
    await run(command, [script], { env: await env(cookie) });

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

test('the chain recorded after the sign-in links two ids and the token header of its three writes', () => {
  assert.equal(steps.filter((step) => step.method === 'POST').length, 3);
  assert.deepEqual(links.map(({ where }) => where).toSorted(), ['body', 'header', 'header', 'header', 'path']);
});

test('bash: the chain recorded after the sign-in runs twice with only COOKIE set, with fresh ids', { skip }, async () => {
  const text = generateBash(steps, links);

  assert.doesNotMatch(text, /X_CSRF_TOKEN/);
  await checkTwoRuns('bash', writeScript('chain.sh', text));
});

test('TypeScript: the chain recorded after the sign-in runs twice with only COOKIE set, with fresh ids', async () => {
  const text = generateTypeScript(steps, links);

  assert.doesNotMatch(text, /X_CSRF_TOKEN/);
  // .mts, so Node reads it as an ES module whatever package.json is nearby.
  await checkTwoRuns(process.execPath, writeScript('chain.mts', text));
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

const wholeChain = loadCsrfSteps();
const wholeLinks = correlate(wholeChain).links;
// Only PASSWORD: no COOKIE, no EMAIL, no X_CSRF_TOKEN. The recorded session was signed out before the fixture was written.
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
    assert.doesNotMatch(text, /\bCOOKIE\b|X_CSRF_TOKEN|demo-password|session_token/);
    await checkTwoRuns(command, script(), () => chainEnv());
  });

  test(`${language}: the sign-in response and the CSRF token are not printed`, { skip: needs }, async () => {
    const { stdout, stderr } = await run(command, [script()], { env: chainEnv() });

    assert.doesNotMatch(stdout + stderr, /"token"|session_token|csrfToken|[0-9a-f]{64}/);
    assert.match(stdout, /Lobby clock/, 'the other responses are');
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

// ---------- the three writes alone: the token call was not recorded ----------
//
// Every write sends X-CSRF-Token. With GET /api/csrf left out of the chain, no recorded response
// explains the token, so the script reads it from X_CSRF_TOKEN, and it works only with the
// current token of the session it uses.

const writeLinks = correlate(csrfWrites).links;
const csrfTokenOf = async (cookie) => (await getData('/api/csrf', cookie)).csrfToken;

for (const [language, command, file, generate, needs] of languages) {
  const writesScript = () => writeScript(`writes-${file}`, generate(csrfWrites, writeLinks));

  test(`${language}: the three writes alone run twice when given the session's cookie and its current token`, { skip: needs }, async () => {
    const withCurrentToken = async (cookie) => ({ ...scriptEnv(cookie), X_CSRF_TOKEN: await csrfTokenOf(cookie) });

    await checkTwoRuns(command, writesScript(), withCurrentToken);
  });

  test(`${language}: those writes stop with 403 without the current token, and X_CSRF_TOKEN is asked for when it is not set`, { skip: needs }, async () => {
    const cookie = await signIn();
    const otherSession = await csrfTokenOf(await signIn());
    const recordedToken = csrfWrites[0].headers.find(({ name }) => name.toLowerCase() === 'x-csrf-token').value;
    const beforeRun = await serverState(cookie);

    await assert.rejects(run(command, [writesScript()], { env: scriptEnv(cookie) }), /X_CSRF_TOKEN/);
    for (const stale of [otherSession, recordedToken]) {
      await assert.rejects(run(command, [writesScript()], { env: { ...scriptEnv(cookie), X_CSRF_TOKEN: stale } }), /403/);
    }
    assert.deepEqual(await serverState(cookie), beforeRun, 'nothing was created');
  });
}
