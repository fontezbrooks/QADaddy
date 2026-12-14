// End-to-end: the fixture recorded on this site -> correlate -> generate -> run the bash and
// TypeScript scripts twice each against `next start`, then check the server state.
// The same assertions as extension/test/e2e.test.js, which does this for the old server.mjs site.
//
// Today the generated scripts cannot sign in by themselves (no cookie jar, no Origin header), so
// this replays the three writes with a session cookie passed in COOKIE. The recorded sign-in is
// replayed alone, in bash, with the password passed in PASSWORD. Run alone for the transcript:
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

async function checkTwoRuns(command, script) {
  const cookie = await signIn();
  const created = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie);
    await run(command, [script], { env: scriptEnv(cookie) });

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

// The password is redacted out of the script and comes back in through PASSWORD. Only bash here:
// Better Auth refuses a sign-in from Node's fetch without an Origin header, which the scripts do not send yet.
const signInScript = () => writeScript('sign-in.sh', generateBash(loadDemoSteps().filter(isSignIn), []));
const signInEnv = (password) => ({ ...process.env, BASE_URL: app.base, PASSWORD: password });

test('the recorded sign-in replays in bash with the password from PASSWORD', { skip }, async () => {
  const { stdout } = await run('bash', [signInScript()], { env: signInEnv(DEMO_USER.password) });

  assert.equal(JSON.parse(stdout).user.email, DEMO_USER.email);
});

test('the sign-in script stops with the server\'s message on a wrong PASSWORD, and asks for a missing one', { skip }, async () => {
  const { PASSWORD, ...withoutPassword } = signInEnv('');

  await assert.rejects(run('bash', [signInScript()], { env: signInEnv('wrong-password') }), /Invalid email or password/);
  await assert.rejects(run('bash', [signInScript()], { env: withoutPassword }), /Set PASSWORD/);
});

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
