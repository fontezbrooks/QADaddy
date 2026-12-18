// The fixture recorded on demo/ (the Next.js site with real sign-in). Pure: no server needed.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { correlate } from '../lib/correlate.ts';
import { generateBash, generateTypeScript } from '../lib/codegen.ts';
import type { NamedValue, Step } from '../lib/types.ts';
import { get, isSignIn, itemAt, loadDemoEntries, loadDemoSteps, loadDemoWriteSteps, parse, responseId, text, there } from './helpers.ts';

const SESSION_COOKIE = 'better-auth.session_token';
// The seeded demo user's password. Local test credentials, printed in demo/README.md; not a secret.
const DEMO_PASSWORD = 'demo-password';

const hasBash = spawnSync('bash', ['--version']).status === 0;

const headerValues = (headers: NamedValue[], name: string): string[] => headers.filter((header) => header.name.toLowerCase() === name).map(({ value }) => value);

/** Every form the recorded session token takes: the Set-Cookie value, raw and decoded, and the token in the JSON body. */
function recordedSessionValues(): [cookie: string, decoded: string, token: string] {
  const entry = there(loadDemoEntries().find(({ request }) => request.url.endsWith('/api/auth/sign-in/email')), 'the sign-in entry');
  const response = there(entry.response, 'the response of the sign-in');
  const cookie = itemAt(there(headerValues(there(response.headers, 'its headers'), 'set-cookie')
    .flatMap((line) => line.split('\n'))
    .find((line) => line.startsWith(`${SESSION_COOKIE}=`)), 'the session cookie')
    .split(';'), 0)
    .slice(SESSION_COOKIE.length + 1);
  return [cookie, decodeURIComponent(cookie), text(get(parse(String(there(response.content, 'its content').text)), 'token'), 'the token')];
}

const scripts = (steps: Step[], options?: { redact?: boolean }): [bash: string, ts: string] => {
  const { links } = correlate(steps);
  return [generateBash(steps, links, options), generateTypeScript(steps, links, options)];
};

test('the demo/ recording starts with a sign-in whose response sets the session cookie', () => {
  const steps = loadDemoSteps();
  const signInEntry = there(loadDemoEntries().find(({ request }) => request.url.endsWith('/api/auth/sign-in/email')), 'the sign-in entry');

  assert.ok(isSignIn(itemAt(steps, 0)), 'the first API step is the sign-in');
  assert.equal(itemAt(steps, 0).status, 200);
  assert.equal(get(parse(String(itemAt(steps, 0).body)), 'password'), DEMO_PASSWORD);
  assert.equal(typeof get(parse(String(itemAt(steps, 0).responseBody)), 'token'), 'string', 'the sign-in response body was recorded');
  assert.match(headerValues(there(there(signInEntry.response, 'its response').headers, 'its headers'), 'set-cookie').join('\n'), /better-auth\.session_token=[^;]+;.*HttpOnly/i);
});

test('the demo/ recording holds the three writes, each sent with the session cookie', () => {
  const writes = loadDemoWriteSteps();

  assert.deepEqual(writes.map((step) => new URL(step.url).pathname.split('/').length), [3, 3, 5]);
  for (const step of writes) {
    assert.equal(step.status, 201);
    assert.match(headerValues(step.headers, 'cookie').join(), /better-auth\.session_token=/);
  }
});

test('the demo/ recording keeps a few non-API entries as noise, without their bodies', () => {
  const apiTypes: (string | undefined)[] = ['fetch', 'xhr'];
  const noise = loadDemoEntries().filter((entry) => !apiTypes.includes(entry._resourceType));

  assert.ok(noise.length >= 2 && noise.length <= 3, `expected 2 or 3 noise entries, got ${noise.length}`);
  for (const entry of noise) assert.equal(there(there(entry.response, 'its response').content, 'its content').text, undefined);
});

test('correlation on the demo/ recording links the room id and the asset id, and nothing else', () => {
  const steps = loadDemoSteps();
  const [assetId, roomId] = loadDemoWriteSteps().map(responseId);

  const { links, unlinked } = correlate(steps);

  assert.deepEqual(links.map(({ where, value }) => ({ where, value })), [
    { where: 'path', value: roomId },
    { where: 'body', value: assetId },
  ]);
  assert.equal(new Set(links.map(({ toStep }) => toStep)).size, 1, 'both links are in the add-to-room call');
  // The ?_rsc= page fetches Next.js makes after sign-in are left out of the script, so their keys are not reported.
  assert.deepEqual(unlinked, []);
});

test('redacted scripts from the demo/ recording hold no session token', () => {
  const tokens = recordedSessionValues();

  for (const script of [...scripts(loadDemoSteps()), ...scripts(loadDemoWriteSteps())]) {
    for (const token of tokens) assert.ok(!script.includes(token), 'the session token is not in the script');
    assert.doesNotMatch(script, /session_token=/);
  }
});

test('unredacted scripts from the demo/ recording do hold the session cookie', () => {
  const [cookie] = recordedSessionValues();

  for (const script of scripts(loadDemoWriteSteps(), { redact: false })) assert.ok(script.includes(cookie));
});

test('redacted scripts do not hold the sign-in password', () => {
  for (const script of scripts(loadDemoSteps())) assert.ok(!script.includes(DEMO_PASSWORD));
});

test('unredacted scripts keep the sign-in password as the default of PASSWORD', () => {
  const [bash, ts] = scripts(loadDemoSteps(), { redact: false });

  assert.ok(bash.includes(`PASSWORD=\${PASSWORD:-'${DEMO_PASSWORD}'}`));
  assert.ok(ts.includes(`const PASSWORD = process.env.PASSWORD ?? "${DEMO_PASSWORD}";`));
});

test('redacted scripts stop with a clear message when PASSWORD is not set', { skip: hasBash ? false : 'needs bash' }, () => {
  const [bash, ts] = scripts(loadDemoSteps());
  const dir = mkdtempSync(join(tmpdir(), 'qadaddy-redact-'));
  const { PASSWORD, ...env }: NodeJS.ProcessEnv = { ...process.env, COOKIE: 'not-a-real-cookie' };
  // Both scripts check their variables before the first request, so no server is needed.
  const stderrOf = (command: string, name: string, script: string): string => {
    writeFileSync(join(dir, name), script);
    const { status, stderr } = spawnSync(command, [join(dir, name)], { env, encoding: 'utf8' });
    assert.notEqual(status, 0);
    return stderr;
  };

  try {
    assert.match(stderrOf('bash', 'chain.sh', bash), /PASSWORD: Set PASSWORD \(its recorded value was redacted\)/);
    // .mts, so Node reads it as an ES module whatever package.json is nearby.
    assert.match(stderrOf(process.execPath, 'chain.mts', ts), /Set the PASSWORD environment variable \(its recorded value was redacted\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scripts that start with a sign-in do not ask for COOKIE', () => {
  for (const script of scripts(loadDemoSteps())) assert.doesNotMatch(script, /\bCOOKIE\b/);
});
