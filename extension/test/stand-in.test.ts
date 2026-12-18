// The stand-in for Playwright (stand-in.ts) runs scripts in the process of the tests. What it sets for one of them must not reach the next one.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { messageOf } from './helpers.ts';
import { answer, play } from './stand-in.ts';

/** A script whose one test fails, and says with what it was run. */
const SCRIPT = `import { test } from '@playwright/test';
test('fails', async () => { throw new Error([process.env.COOKIE, process.env.EMAIL, process.env.ROOM_ID].join()); });
`;
const reply = () => answer(200, '');

/** Sets COOKIE in this process for the time of the test `t`. */
function setCookie(t: TestContext): void {
  const own = process.env.COOKIE;
  t.after(() => { if (own === undefined) delete process.env.COOKIE; else process.env.COOKIE = own; });
  process.env.COOKIE = 'of this process';
}

/** What a script could have changed for the others. */
const around = () => ({ env: { ...process.env }, globals: Object.getOwnPropertyNames(globalThis).sort() });

test('a script sees the variables that it is given, and not those of this process', async (t) => {
  setCookie(t);

  const { error } = await play(SCRIPT, { env: { EMAIL: 'given', ROOM_ID: 'given too' }, reply });

  assert.equal(messageOf(error), ',given,given too');
});

test('process.env and globalThis are as before when the test of a script has failed', async (t) => {
  setCookie(t);
  const before = around();

  await play(SCRIPT, { env: { COOKIE: 'given', EMAIL: 'given', ROOM_ID: 'given too' }, reply });

  assert.deepEqual(around(), before);
  assert.equal(Object.hasOwn(globalThis, 'recorded'), false, 'the notes of the stand-in are gone');
});

test('process.env and globalThis are as before when a script cannot be loaded', async () => {
  const before = around();

  await assert.rejects(play("throw new Error('no script');", { env: { EMAIL: 'given' }, reply }), { message: 'no script' });

  assert.deepEqual(around(), before);
  assert.equal(Object.hasOwn(globalThis, 'recorded'), false, 'the notes of the stand-in are gone');
});
