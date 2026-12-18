// End-to-end: the fixture recorded on this site -> correlate -> generate -> run the bash and
// TypeScript scripts twice each against `next start`, then check the server state.
//
// demo-csrf-chain is replayed three ways:
// - whole, sign-in included, with only QADADDY_PASSWORD set: the scripts keep the session cookie the
//   sign-in sets and take the CSRF token from the response of GET /api/csrf;
// - without the sign-in (a recording that starts after it), with a session cookie in QADADDY_COOKIE;
// - its three writes alone (the token call was not recorded), with QADADDY_COOKIE and QADADDY_X_CSRF_TOKEN.
// demo-api-key-chain is replayed two ways:
// - whole, sign-in included, with only QADADDY_PASSWORD set: the scripts create a key and send it on the
//   calls that follow;
// - the calls made with the key alone (a recording that starts after the key was created), with
//   a key in QADADDY_X_API_KEY and nothing else: no sign-in, no cookie, no CSRF token.
// demo-share-chain goes four ids deep (clock -> room -> invite -> the calls that use the invite id):
// - up to the read of the invite, with only QADADDY_PASSWORD set: each run leaves one new invite in its new room;
// - whole, revoke included: each run leaves none.
// demo-action-chain has a Next.js Server Action (rename the room) between its JSON calls:
// - whole, with only QADADDY_PASSWORD set: the scripts leave the action out and say so, and the JSON calls
//   before and after it still run. The room keeps its first name, because nothing renamed it.
// Run alone for the transcript:
//   node --test tests/replay.spec.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { correlate } from '../../extension/lib/correlate.ts';
import { generateBash, generateTypeScript } from '../../extension/lib/codegen.ts';
import type { Step } from '../../extension/lib/types.ts';
import {
  get, isDemoWrite, isSignIn, itemAt, loadActionSteps, loadApiKeySteps, loadCsrfSessionSteps, loadCsrfSteps, loadCsrfWriteSteps, loadKeyOnlySteps, loadShareSteps,
  parse, recordedKey as keyInRecording, responseId, text as textOf, there,
} from '../../extension/test/helpers.ts';
import { type Item, itemOf, itemsOf, ranOf } from './reading.ts';
import { type Site, build, start } from './site.ts';

// Async, so the test process can go on reading the server's output while a script runs.
const run = promisify(execFile);
const RUNS = 2;
const SIGN_INS_IN_A_ROW = 5; // more than Better Auth's default of 3 per 10 seconds
// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: 'demo@example.com', password: 'demo-password' };

const hasTool = (tool: string): boolean => {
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

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-replay-'));
  if (!process.env.SKIP_BUILD) build();
  app = await start(join(dir, 'replay.db'), { AUTH_RATE_LIMIT: 'off' });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const post = (base: string, path: string, body: object, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${base}/api/auth${path}`, {
    method: 'POST',
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
    body: JSON.stringify(body),
  });

/** Signs the demo user in and returns the session as a Cookie header value. */
async function signIn(): Promise<string> {
  const response = await post(app.base, '/sign-in/email', DEMO_USER);
  assert.equal(response.status, 200, `sign-in failed: ${await response.text()}`);
  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
}

async function signOut(cookie: string): Promise<void> {
  assert.equal((await post(app.base, '/sign-out', {}, { Cookie: cookie })).status, 200);
}

const getData = async (path: string, cookie: string): Promise<unknown> => get(await (await fetch(app.base + path, { headers: { Cookie: cookie } })).json(), 'data');

async function serverState(cookie: string): Promise<{ assets: Item[]; rooms: Item[] }> {
  return { assets: itemsOf(await getData('/api/assets', cookie)), rooms: itemsOf(await getData('/api/rooms', cookie)) };
}

// The scripts get nothing from the caller's shell that they could use in place of a value they should find themselves.
const { QADADDY_COOKIE: ignoredCookie, QADADDY_EMAIL: ignoredEmail, QADADDY_PASSWORD: ignoredPassword, QADADDY_X_API_KEY: ignoredKey, QADADDY_X_CSRF_TOKEN: ignoredToken, ...cleanEnv } = process.env;
const scriptEnv = (cookie: string): NodeJS.ProcessEnv => ({ ...cleanEnv, BASE_URL: app.base, QADADDY_COOKIE: cookie });

/**
 * `env` gets the cookie of the session the server state is read with, for a script that uses that session.
 * `recorded` holds the ids of the recording the script was made from.
 * `moreIds` checks what else a run left in its new room and returns the ids of it.
 */
async function checkTwoRuns(
  command: string, script: string, env: (cookie: string) => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv> = scriptEnv,
  recorded = recordedIds, moreIds: (room: Item, cookie: string) => Promise<string[]> = async () => [],
): Promise<void> {
  const cookie = await signIn();
  const created: string[] = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie);
    await run(command, [script], { env: await env(cookie) });

    const afterRun = await serverState(cookie);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, 'each run creates exactly one clock');
    assert.equal(newRooms.length, 1, 'each run creates exactly one room');
    const [asset, room] = [itemAt(newAssets, 0), itemAt(newRooms, 0)];
    assert.deepEqual(room.assetIds, [asset.id], 'the new clock is in the new room');
    created.push(asset.id, room.id, ...(await moreIds(room, cookie)));
  }
  assert.ok(created.length >= RUNS * 2);
  assert.equal(new Set(created).size, created.length, 'every run got fresh ids');
  for (const id of created) assert.ok(!recorded.includes(id), 'no recorded id was reused');
}

function writeScript(name: string, text: string): string {
  const script = join(dir, name);
  writeFileSync(script, text);
  return script;
}

test('the chain recorded after the sign-in links two ids and the token header of its three writes', () => {
  assert.equal(steps.filter((step) => step.method === 'POST').length, 3);
  assert.deepEqual(links.map(({ where }) => where).toSorted(), ['body', 'header', 'header', 'header', 'path']);
});

test('bash: the chain recorded after the sign-in runs twice with only QADADDY_COOKIE set, with fresh ids', { skip }, async () => {
  const text = generateBash(steps, links);

  assert.doesNotMatch(text, /QADADDY_X_CSRF_TOKEN/);
  await checkTwoRuns('bash', writeScript('chain.sh', text));
});

test('TypeScript: the chain recorded after the sign-in runs twice with only QADADDY_COOKIE set, with fresh ids', async () => {
  const text = generateTypeScript(steps, links);

  assert.doesNotMatch(text, /QADADDY_X_CSRF_TOKEN/);
  // .mts, so Node reads it as an ES module whatever package.json is nearby.
  await checkTwoRuns(process.execPath, writeScript('chain.mts', text));
});

test('a redacted script refuses to run until QADADDY_COOKIE is supplied', { skip }, async () => {
  const script = writeScript('redacted.sh', generateBash(steps, links));
  const { QADADDY_COOKIE, ...env } = scriptEnv('');

  await assert.rejects(run('bash', [script], { env }), /Set QADADDY_COOKIE/);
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
// Only QADADDY_PASSWORD: no QADADDY_COOKIE, no QADADDY_EMAIL, no QADADDY_X_CSRF_TOKEN. The recorded session was signed out before the fixture was written.
const chainEnv = (extra: NodeJS.ProcessEnv = { QADADDY_PASSWORD: DEMO_USER.password }, base = app.base): NodeJS.ProcessEnv => ({ ...cleanEnv, BASE_URL: base, ...extra });
const languages = [
  ['bash', 'bash', 'whole.sh', generateBash, skip],
  ['TypeScript', process.execPath, 'whole.mts', generateTypeScript, false],
] as const;

for (const [language, command, file, generate, needs] of languages) {
  const script = () => writeScript(file, generate(wholeChain, wholeLinks));

  test(`${language}: the whole recorded chain, sign-in included, runs twice with only QADADDY_PASSWORD set`, { skip: needs }, async () => {
    const text = generate(wholeChain, wholeLinks);

    assert.ok(isSignIn(itemAt(wholeChain, 0)), 'the chain starts with the sign-in');
    assert.doesNotMatch(text, /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/);
    await checkTwoRuns(command, script(), () => chainEnv());
  });

  test(`${language}: the sign-in response and the CSRF token are not printed`, { skip: needs }, async () => {
    const { stdout, stderr } = await run(command, [script()], { env: chainEnv() });

    assert.doesNotMatch(stdout + stderr, /"token"|session_token|csrfToken|[0-9a-f]{64}/);
    assert.match(stdout, /Lobby clock/, 'the other responses are');
  });

  test(`${language}: a wrong QADADDY_PASSWORD or QADADDY_EMAIL stops at step 1 with the server's message, and a missing QADADDY_PASSWORD is asked for`, { skip: needs }, async () => {
    const live = await signIn();
    const beforeRun = await serverState(live);

    await assert.rejects(run(command, [script()], { env: chainEnv({ QADADDY_PASSWORD: 'wrong-password' }) }), /Invalid email or password/);
    await assert.rejects(run(command, [script()], { env: chainEnv({ QADADDY_PASSWORD: DEMO_USER.password, QADADDY_EMAIL: 'nobody@example.com' }) }), /Invalid email or password/);
    await assert.rejects(run(command, [script()], { env: chainEnv({}) }), /QADADDY_PASSWORD/);
    assert.deepEqual(await serverState(live), beforeRun, 'nothing was created');
  });

  test(`${language}: with the rate limit on, a 429 stops the script with a readable message`, { skip: needs }, async () => {
    const limited = await start(join(dir, `limited-${file}.db`));
    try {
      const signInOnly = writeScript(`sign-in-${file}`, generate(wholeChain.filter(isSignIn), []));
      const runs: string[] = [];
      for (let attempt = 0; attempt < SIGN_INS_IN_A_ROW; attempt += 1) {
        const { code, stderr } = await ranOf(run(command, [signInOnly], { env: chainEnv(undefined, limited.base) }));
        runs.push(code === 0 ? '' : stderr);
      }

      assert.equal(runs[0], '', 'the first sign-in works');
      assert.match(runs.join('\n'), /429|Too many requests/i);
    } finally {
      await limited.stop();
    }
  });
}

test('the sign-in rate limit is on by default and off with AUTH_RATE_LIMIT=off', async () => {
  const statuses = async (base: string): Promise<number[]> => {
    const responses: number[] = [];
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
// explains the token, so the script reads it from QADADDY_X_CSRF_TOKEN, and it works only with the
// current token of the session it uses.

const writeLinks = correlate(csrfWrites).links;
const csrfTokenOf = async (cookie: string): Promise<string> => textOf(get(await getData('/api/csrf', cookie), 'csrfToken'), 'the CSRF token');

for (const [language, command, file, generate, needs] of languages) {
  const writesScript = () => writeScript(`writes-${file}`, generate(csrfWrites, writeLinks));

  test(`${language}: the three writes alone run twice when given the session's cookie and its current token`, { skip: needs }, async () => {
    const withCurrentToken = async (cookie: string): Promise<NodeJS.ProcessEnv> => ({ ...scriptEnv(cookie), QADADDY_X_CSRF_TOKEN: await csrfTokenOf(cookie) });

    await checkTwoRuns(command, writesScript(), withCurrentToken);
  });

  test(`${language}: those writes stop with 403 without the current token, and QADADDY_X_CSRF_TOKEN is asked for when it is not set`, { skip: needs }, async () => {
    const cookie = await signIn();
    const otherSession = await csrfTokenOf(await signIn());
    const recordedToken = there(itemAt(csrfWrites, 0).headers.find(({ name }) => name.toLowerCase() === 'x-csrf-token'), 'the token').value;
    const beforeRun = await serverState(cookie);

    await assert.rejects(run(command, [writesScript()], { env: scriptEnv(cookie) }), /QADADDY_X_CSRF_TOKEN/);
    for (const stale of [otherSession, recordedToken]) {
      await assert.rejects(run(command, [writesScript()], { env: { ...scriptEnv(cookie), QADADDY_X_CSRF_TOKEN: stale } }), /403/);
    }
    assert.deepEqual(await serverState(cookie), beforeRun, 'nothing was created');
  });
}

// ---------- API keys ----------
//
// The page creates a key, then makes its calls with the key in X-Api-Key and no cookie.

const keyChain = loadApiKeySteps();
const keyChainLinks = correlate(keyChain).links;
const keyOnly = loadKeyOnlySteps();
const keyOnlyLinks = correlate(keyOnly).links;
const keyChainIds = keyChain.filter(isDemoWrite).slice(0, 2).map(responseId);
const recordedKey = keyInRecording();
const ANY_KEY = /[0-9a-f]{64}/;

const listKeys = async (cookie: string): Promise<Item[]> => itemsOf(get(await (await fetch(`${app.base}/api/auth/api-key/list`, { headers: { Cookie: cookie } })).json(), 'apiKeys'));

async function createKey(cookie: string): Promise<Item & { key: string }> {
  const response = await post(app.base, '/api-key/create', { name: 'Replay test' }, { Cookie: cookie });
  const text = await response.text();
  assert.equal(response.status, 200, `no API key: ${text}`);
  const created = itemOf(parse(text));
  return { ...created, key: textOf(created.key, 'the key') };
}

// Only the key: no QADADDY_COOKIE, no QADADDY_PASSWORD, no QADADDY_X_CSRF_TOKEN.
const keyEnv = (key?: string): NodeJS.ProcessEnv => ({ ...cleanEnv, BASE_URL: app.base, ...(key === undefined ? {} : { QADADDY_X_API_KEY: key }) });

test('the recorded API key was revoked before the fixture was written', async () => {
  const response = await fetch(`${app.base}/api/assets`, { headers: { 'X-Api-Key': recordedKey } });

  assert.equal(response.status, 401);
});

for (const [language, command, file, generate, needs] of languages) {
  const wholeScript = () => writeScript(`key-chain-${file}`, generate(keyChain, keyChainLinks));
  const keyOnlyScript = () => writeScript(`key-only-${file}`, generate(keyOnly, keyOnlyLinks));

  test(`${language}: the chain that creates an API key and then uses it runs twice with only QADADDY_PASSWORD set`, { skip: needs }, async () => {
    const text = generate(keyChain, keyChainLinks);
    const cookie = await signIn();
    const keysBefore = await listKeys(cookie);

    assert.doesNotMatch(text, /\bQADADDY_COOKIE\b|QADADDY_X_API_KEY|QADADDY_X_CSRF_TOKEN|demo-password|session_token/);
    assert.ok(!text.includes(recordedKey), 'the recorded key is not in the script');
    await checkTwoRuns(command, wholeScript(), () => chainEnv(), keyChainIds);
    const newKeys = (await listKeys(cookie)).filter(({ id }) => !keysBefore.some((key) => key.id === id));
    assert.equal(newKeys.length, RUNS, 'each run created its own key');
  });

  test(`${language}: the chain that creates an API key prints neither the key nor the sign-in response`, { skip: needs }, async () => {
    const { stdout, stderr } = await run(command, [wholeScript()], { env: chainEnv() });

    assert.doesNotMatch(stdout + stderr, /"token"|session_token|"key"/);
    assert.doesNotMatch(stdout + stderr, ANY_KEY);
    assert.match(stdout, /Lobby clock|Boardroom/, 'the other responses are');
  });

  test(`${language}: the calls recorded with the key run twice with only QADADDY_X_API_KEY set, and keep no cookies`, { skip: needs }, async () => {
    const text = generate(keyOnly, keyOnlyLinks);

    assert.doesNotMatch(text, /\bQADADDY_COOKIE\b|\bJAR|[Cc]ookie|QADADDY_PASSWORD|QADADDY_X_CSRF_TOKEN/);
    assert.ok(!text.includes(recordedKey), 'the recorded key is not in the script');
    await checkTwoRuns(command, keyOnlyScript(), async (cookie) => keyEnv((await createKey(cookie)).key), keyChainIds);
  });

  test(`${language}: the script that reads QADADDY_X_API_KEY does not print the key`, { skip: needs }, async () => {
    const { key } = await createKey(await signIn());

    const { stdout, stderr } = await run(command, [keyOnlyScript()], { env: keyEnv(key) });

    assert.ok(!(stdout + stderr).includes(key));
    assert.match(stdout, /Lobby clock|Boardroom/);
  });

  test(`${language}: without QADADDY_X_API_KEY the script asks for it; with a revoked, an unknown or the recorded key it stops with 401`, { skip: needs }, async () => {
    const cookie = await signIn();
    const revoked = await createKey(cookie);
    assert.equal((await post(app.base, '/api-key/delete', { keyId: revoked.id }, { Cookie: cookie })).status, 200);
    const beforeRun = await serverState(cookie);

    await assert.rejects(run(command, [keyOnlyScript()], { env: keyEnv() }), /QADADDY_X_API_KEY/);
    for (const key of [revoked.key, 'f'.repeat(64), recordedKey]) {
      await assert.rejects(run(command, [keyOnlyScript()], { env: keyEnv(key) }), /401|unknown or revoked/);
    }
    assert.deepEqual(await serverState(cookie), beforeRun, 'nothing was created');
  });
}

// ---------- sharing a room: four ids deep ----------
//
// The invite's id comes from a call that needed the room's id, and two more calls then need both.

const shareChain = loadShareSteps();
const shareLinks = correlate(shareChain).links;
const isInvitePath = (step: Step): boolean => /\/invites(\/|$)/.test(new URL(step.url).pathname);
const isInviteCreate = (step: Step): boolean => step.method === 'POST' && isInvitePath(step);
const isRevoke = (step: Step): boolean => step.method === 'DELETE' && isInvitePath(step);
// Asset, room, invite, then the read that uses the invite's id: the recording as if it had stopped before the revoke.
const shareUntilRead = shareChain.slice(0, shareChain.findIndex(isRevoke));
const recordedInviteId = responseId(there(shareChain.find(isInviteCreate), 'the call that makes the invite'));
const shareIds = [...shareChain.filter(isDemoWrite).slice(0, 2).map(responseId), recordedInviteId];
const invitesOf = async (room: Item, cookie: string): Promise<Item[]> => itemsOf(await getData(`/api/rooms/${room.id}/invites`, cookie));

for (const [language, command, file, generate, needs] of languages) {
  test(`${language}: the chain four ids deep (clock, room, invite, read the invite) runs twice with only QADADDY_PASSWORD set, with fresh ids at every hop`, { skip: needs }, async () => {
    const text = generate(shareUntilRead, correlate(shareUntilRead).links);
    const oneNewInvite = async (room: Item, cookie: string): Promise<string[]> => {
      const invites = await invitesOf(room, cookie);
      assert.equal(invites.length, 1, 'each run made one invite, in the room it had just made');
      return [itemAt(invites, 0).id];
    };

    assert.ok(shareUntilRead.at(-1)?.method === 'GET' && shareUntilRead.some((step) => step.url.endsWith(`/invites/${recordedInviteId}`)), 'the invite is read by its id');
    assert.doesNotMatch(text, /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/);
    assert.ok(!text.includes(recordedInviteId), 'the recorded invite id is not in the script');
    await checkTwoRuns(command, writeScript(`share-read-${file}`, text), () => chainEnv(), shareIds, oneNewInvite);
  });

  test(`${language}: the whole share chain, revoke included, runs twice and each run revokes its own invite`, { skip: needs }, async () => {
    const noInviteLeft = async (room: Item, cookie: string): Promise<string[]> => {
      assert.deepEqual(await invitesOf(room, cookie), [], 'the invite the run made is revoked');
      return [];
    };

    await checkTwoRuns(command, writeScript(`share-${file}`, generate(shareChain, shareLinks)), () => chainEnv(), shareIds, noInviteLeft);
  });

  test(`${language}: without the link for the invite id the script sends the recorded one and stops with 404`, { skip: needs }, async () => {
    const withoutInviteLink = shareLinks.filter(({ value }) => value !== recordedInviteId);

    await assert.rejects(
      run(command, [writeScript(`share-unlinked-${file}`, generate(shareChain, withoutInviteLink))], { env: chainEnv() }),
      /404|Invite not found/,
    );
  });
}

// ---------- a Server Action between the JSON calls ----------
//
// Renaming the room is a Server Action: a POST to the page with an id made by the build. The
// scripts leave it out, so a run makes its clock and its room, and adds the clock, as recorded.

const actionChain = loadActionSteps();
const actionLinks = correlate(actionChain).links;
const actionAt = actionChain.findIndex((step) => step.headers.some(({ name }) => name.toLowerCase() === 'next-action'));
const actionIds = actionChain.filter((step) => isDemoWrite(step) && !step.leftOut).slice(0, 2).map(responseId);
const LEFT_OUT = new RegExp(`${actionAt + 1}\\. Left out: POST / \\(Next\\.js Server Action`);

for (const [language, command, file, generate, needs] of languages) {
  const script = () => writeScript(`action-${file}`, generate(actionChain, actionLinks));

  test(`${language}: the JSON calls around a Server Action run twice with only QADADDY_PASSWORD set, and the action is left out`, { skip: needs }, async () => {
    const text = generate(actionChain, actionLinks);
    const notRenamed = async (room: Item): Promise<string[]> => {
      assert.equal(room.name, 'Boardroom', 'no run renamed its room: the rename was the Server Action');
      return [];
    };

    assert.ok(actionChain.findIndex((step) => step.method === 'POST' && step.url.endsWith('/api/rooms')) < actionAt, 'the room is made before the action');
    assert.ok(actionChain.findLastIndex(isDemoWrite) > actionAt, 'and the clock is added to it after the action');
    assert.match(text, LEFT_OUT);
    assert.doesNotMatch(text, /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token|[Nn]ext-[Aa]ction|Main boardroom/);
    await checkTwoRuns(command, script(), () => chainEnv(), actionIds, notRenamed);
  });

  test(`${language}: the script says which steps it left out while it runs, and still prints its result`, { skip: needs }, async () => {
    const { stdout, stderr } = await run(command, [script()], { env: chainEnv() });

    assert.match(stderr, LEFT_OUT);
    assert.equal(stderr.match(/Left out: GET \/\?_rsc=/g)?.length, 2, 'the two page fetches after the sign-in are named too');
    assert.match(stdout, /Boardroom/);
    assert.doesNotMatch(stdout + stderr, /Main boardroom|"token"|session_token/);
  });
}
