// The stand-in for Playwright (stand-in.ts) runs scripts in the process of the tests. What it sets for one of them must not reach the next one.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { messageOf } from "./helpers.ts";
import { answer, play } from "./stand-in.ts";

/** A script whose one test fails, and says with what it was run. */
const SCRIPT = `import { test } from '@playwright/test';
test('fails', async () => { throw new Error([process.env.QADADDY_COOKIE, process.env.QADADDY_EMAIL, process.env.QADADDY_ROOM_ID].join()); });
`;
const reply = () => answer(200, "");

/** Sets QADADDY_COOKIE in this process for the time of the test `t`. */
const setCookie = (t: TestContext): void => {
  const own = process.env.QADADDY_COOKIE;
  t.after(() => {
    if (own === undefined) {
      delete process.env.QADADDY_COOKIE;
    } else {
      process.env.QADADDY_COOKIE = own;
    }
  });
  process.env.QADADDY_COOKIE = "of this process";
};

/** What a script could have changed for the others. */
const around = () => ({
  env: { ...process.env },
  globals: Object.getOwnPropertyNames(globalThis).toSorted(),
});

test("a script sees the variables that it is given, and not those of this process", async (t) => {
  setCookie(t);

  const { error } = await play(SCRIPT, {
    env: { QADADDY_EMAIL: "given", QADADDY_ROOM_ID: "given too" },
    reply,
  });

  assert.equal(messageOf(error), ",given,given too");
});

test("process.env and globalThis are as before when the test of a script has failed", async (t) => {
  setCookie(t);
  const before = around();

  await play(SCRIPT, {
    env: {
      QADADDY_COOKIE: "given",
      QADADDY_EMAIL: "given",
      QADADDY_ROOM_ID: "given too",
    },
    reply,
  });

  assert.deepEqual(around(), before);
  assert.equal(
    Object.hasOwn(globalThis, "recorded"),
    false,
    "the notes of the stand-in are gone"
  );
});

test("process.env and globalThis are as before when a script cannot be loaded", async () => {
  const before = around();

  await assert.rejects(
    play("throw new Error('no script');", {
      env: { QADADDY_EMAIL: "given" },
      reply,
    }),
    { message: "no script" }
  );

  assert.deepEqual(around(), before);
  assert.equal(
    Object.hasOwn(globalThis, "recorded"),
    false,
    "the notes of the stand-in are gone"
  );
});
