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

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import {
  generateBash,
  generateTypeScript,
} from "../../extension/lib/codegen.ts";
import { correlate } from "../../extension/lib/correlate.ts";
import {
  get,
  isSignIn,
  itemAt,
  loadCsrfSessionSteps,
  loadCsrfSteps,
  stringOf as textOf,
  there,
  fieldOf,
} from "../../extension/test/helpers.ts";
import { itemsOf, ranOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import {
  run,
  RUNS,
  DEMO_USER,
  skip,
  csrfWrites,
  recordedIds,
  post,
  cleanEnv,
  languages,
  PASSWORD_ONLY,
} from "./replay-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

// more than Better Auth's default of 3 per 10 seconds
const SIGN_INS_IN_A_ROW = 5;

// The recording as if it had started after the sign-in.
const steps = loadCsrfSessionSteps();
const { links } = correlate(steps);

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-replay-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(nodePath.join(dir, "replay.db"), {
    AUTH_RATE_LIMIT: "off",
  });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Signs the demo user in and returns the session as a Cookie header value. */
const signIn = async (): Promise<string> => {
  const response = await post(app.base, "/sign-in/email", DEMO_USER);
  assert.equal(
    response.status,
    200,
    `sign-in failed: ${await response.text()}`
  );
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
};

const signOut = async (cookie: string): Promise<void> => {
  assert.equal(
    await fieldOf(
      post(app.base, "/sign-out", {}, { Cookie: cookie }),
      "status"
    ),
    200
  );
};

const getData = async (path: string, cookie: string): Promise<unknown> => {
  const response = await fetch(app.base + path, {
    headers: { Cookie: cookie },
  });
  return get(await response.json(), "data");
};

const serverState = async (
  cookie: string
): Promise<{ assets: Item[]; rooms: Item[] }> => ({
  assets: itemsOf(await getData("/api/assets", cookie)),
  rooms: itemsOf(await getData("/api/rooms", cookie)),
});
const scriptEnv = (cookie: string): NodeJS.ProcessEnv => ({
  ...cleanEnv,
  BASE_URL: app.base,
  QADADDY_COOKIE: cookie,
});

/**
 * `env` gets the cookie of the session the server state is read with, for a script that uses that session.
 * `recorded` holds the ids of the recording the script was made from.
 * `moreIds` checks what else a run left in its new room and returns the ids of it.
 */
const checkTwoRuns = async (
  command: string,
  script: string,
  env: (
    cookie: string
  ) => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv> = scriptEnv,
  recorded = recordedIds,
  moreIds: (room: Item, cookie: string) => Promise<string[]> = () =>
    Promise.resolve([])
): Promise<void> => {
  const cookie = await signIn();
  const created: string[] = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie);
    await run(command, [script], { env: await env(cookie) });

    const afterRun = await serverState(cookie);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, "each run creates exactly one clock");
    assert.equal(newRooms.length, 1, "each run creates exactly one room");
    const [asset, room] = [itemAt(newAssets, 0), itemAt(newRooms, 0)];
    assert.deepEqual(
      room.assetIds,
      [asset.id],
      "the new clock is in the new room"
    );
    created.push(asset.id, room.id, ...(await moreIds(room, cookie)));
  }
  assert.ok(created.length >= RUNS * 2);
  assert.equal(
    new Set(created).size,
    created.length,
    "every run got fresh ids"
  );
  for (const id of created) {
    assert.ok(!recorded.includes(id), "no recorded id was reused");
  }
};

const writeScript = (name: string, text: string): string => {
  const script = nodePath.join(dir, name);
  writeFileSync(script, text);
  return script;
};

test("the chain recorded after the sign-in links two ids and the token header of its three writes", () => {
  assert.equal(steps.filter((step) => step.method === "POST").length, 3);
  assert.deepEqual(links.map(({ where }) => where).toSorted(), [
    "body",
    "header",
    "header",
    "header",
    "path",
  ]);
});

test(
  "bash: the chain recorded after the sign-in runs twice with only QADADDY_COOKIE set, with fresh ids",
  { skip },
  async () => {
    const text = generateBash(steps, links);

    assert.doesNotMatch(text, /QADADDY_X_CSRF_TOKEN/u);
    await checkTwoRuns("bash", writeScript("chain.sh", text));
  }
);

test("TypeScript: the chain recorded after the sign-in runs twice with only QADADDY_COOKIE set, with fresh ids", async () => {
  const text = generateTypeScript(steps, links);

  assert.doesNotMatch(text, /QADADDY_X_CSRF_TOKEN/u);
  // .mts, so Node reads it as an ES module whatever package.json is nearby.
  await checkTwoRuns(process.execPath, writeScript("chain.mts", text));
});

test(
  "a redacted script refuses to run until QADADDY_COOKIE is supplied",
  { skip },
  async () => {
    const script = writeScript("redacted.sh", generateBash(steps, links));
    const { QADADDY_COOKIE, ...env } = scriptEnv("");

    await assert.rejects(run("bash", [script], { env }), /Set QADADDY_COOKIE/u);
  }
);

test(
  "with the session signed out, both scripts stop at the first call with 401",
  { skip },
  async () => {
    const cookie = await signIn();
    const live = await signIn();
    await signOut(cookie);
    const beforeRun = await serverState(live);

    await assert.rejects(
      run("bash", [writeScript("signed-out.sh", generateBash(steps, links))], {
        env: scriptEnv(cookie),
      }),
      /Not signed in/u
    );
    await assert.rejects(
      run(
        process.execPath,
        [writeScript("signed-out.mts", generateTypeScript(steps, links))],
        { env: scriptEnv(cookie) }
      ),
      /failed with 401/u
    );
    assert.deepEqual(await serverState(live), beforeRun, "nothing was created");
  }
);

// ---------- the whole chain, sign-in included ----------

const wholeChain = loadCsrfSteps();
const wholeLinks = correlate(wholeChain).links;
// Only QADADDY_PASSWORD: no QADADDY_COOKIE, no QADADDY_EMAIL, no QADADDY_X_CSRF_TOKEN. The recorded session was signed out before the fixture was written.
const chainEnv = (
  extra: NodeJS.ProcessEnv = PASSWORD_ONLY,
  base = app.base
): NodeJS.ProcessEnv => ({ ...cleanEnv, BASE_URL: base, ...extra });

for (const [language, command, file, generate, needs] of languages) {
  const script = () => writeScript(file, generate(wholeChain, wholeLinks));

  test(
    `${language}: the whole recorded chain, sign-in included, runs twice with only QADADDY_PASSWORD set`,
    { skip: needs },
    async () => {
      const text = generate(wholeChain, wholeLinks);

      assert.ok(
        isSignIn(itemAt(wholeChain, 0)),
        "the chain starts with the sign-in"
      );
      assert.doesNotMatch(
        text,
        /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/u
      );
      await checkTwoRuns(command, script(), () => chainEnv());
    }
  );

  test(
    `${language}: the sign-in response and the CSRF token are not printed`,
    { skip: needs },
    async () => {
      const { stdout, stderr } = await run(command, [script()], {
        env: chainEnv(),
      });

      assert.doesNotMatch(
        stdout + stderr,
        /"token"|session_token|csrfToken|[0-9a-f]{64}/u
      );
      assert.match(stdout, /Lobby clock/u, "the other responses are");
    }
  );

  test(
    `${language}: a wrong QADADDY_PASSWORD or QADADDY_EMAIL stops at step 1 with the server's message, and a missing QADADDY_PASSWORD is asked for`,
    { skip: needs },
    async () => {
      const live = await signIn();
      const beforeRun = await serverState(live);

      await assert.rejects(
        run(command, [script()], {
          env: chainEnv({ QADADDY_PASSWORD: "wrong-password" }),
        }),
        /Invalid email or password/u
      );
      await assert.rejects(
        run(command, [script()], {
          env: chainEnv({
            QADADDY_PASSWORD: DEMO_USER.password,
            QADADDY_EMAIL: "nobody@example.com",
          }),
        }),
        /Invalid email or password/u
      );
      await assert.rejects(
        run(command, [script()], { env: chainEnv({}) }),
        /QADADDY_PASSWORD/u
      );
      assert.deepEqual(
        await serverState(live),
        beforeRun,
        "nothing was created"
      );
    }
  );

  test(
    `${language}: with the rate limit on, a 429 stops the script with a readable message`,
    { skip: needs },
    async () => {
      const limited = await start(nodePath.join(dir, `limited-${file}.db`));
      try {
        const signInOnly = writeScript(
          `sign-in-${file}`,
          generate(wholeChain.filter(isSignIn), [])
        );
        const runs: string[] = [];
        for (let attempt = 0; attempt < SIGN_INS_IN_A_ROW; attempt += 1) {
          const { code, stderr } = await ranOf(
            run(command, [signInOnly], {
              env: chainEnv(undefined, limited.base),
            })
          );
          runs.push(code === 0 ? "" : stderr);
        }

        assert.equal(runs[0], "", "the first sign-in works");
        assert.match(runs.join("\n"), /429|Too many requests/iu);
      } finally {
        await limited.stop();
      }
    }
  );
}

test("the sign-in rate limit is on by default and off with AUTH_RATE_LIMIT=off", async () => {
  const statuses = async (base: string): Promise<number[]> => {
    const responses: number[] = [];
    for (let attempt = 0; attempt < SIGN_INS_IN_A_ROW; attempt += 1) {
      responses.push(
        await fieldOf(post(base, "/sign-in/email", DEMO_USER), "status")
      );
    }
    return responses;
  };
  const limited = await start(nodePath.join(dir, "limited.db"));
  try {
    const allStatuses = await statuses(limited.base);
    assert.ok(allStatuses.includes(429), "the default server answers 429");
  } finally {
    await limited.stop();
  }

  assert.deepEqual(
    await statuses(app.base),
    Array.from({ length: SIGN_INS_IN_A_ROW }).fill(200)
  );
});

// ---------- the three writes alone: the token call was not recorded ----------

//
// Every write sends X-CSRF-Token. With GET /api/csrf left out of the chain, no recorded response
// explains the token, so the script reads it from QADADDY_X_CSRF_TOKEN, and it works only with the
// current token of the session it uses.

const writeLinks = correlate(csrfWrites).links;
const csrfTokenOf = async (cookie: string): Promise<string> =>
  textOf(
    get(await getData("/api/csrf", cookie), "csrfToken"),
    "the CSRF token"
  );

const withCurrentToken = async (
  cookie: string
): Promise<NodeJS.ProcessEnv> => ({
  ...scriptEnv(cookie),
  QADADDY_X_CSRF_TOKEN: await csrfTokenOf(cookie),
});

for (const [language, command, file, generate, needs] of languages) {
  const writesScript = () =>
    writeScript(`writes-${file}`, generate(csrfWrites, writeLinks));

  test(
    `${language}: the three writes alone run twice when given the session's cookie and its current token`,
    { skip: needs },
    async () => {
      await checkTwoRuns(command, writesScript(), withCurrentToken);
    }
  );

  test(
    `${language}: those writes stop with 403 without the current token, and QADADDY_X_CSRF_TOKEN is asked for when it is not set`,
    { skip: needs },
    async () => {
      const cookie = await signIn();
      const otherSession = await csrfTokenOf(await signIn());
      const recordedToken = there(
        itemAt(csrfWrites, 0).headers.find(
          ({ name }) => name.toLowerCase() === "x-csrf-token"
        ),
        "the token"
      ).value;
      const beforeRun = await serverState(cookie);

      await assert.rejects(
        run(command, [writesScript()], { env: scriptEnv(cookie) }),
        /QADADDY_X_CSRF_TOKEN/u
      );
      for (const stale of [otherSession, recordedToken]) {
        await assert.rejects(
          run(command, [writesScript()], {
            env: { ...scriptEnv(cookie), QADADDY_X_CSRF_TOKEN: stale },
          }),
          /403/u
        );
      }
      assert.deepEqual(
        await serverState(cookie),
        beforeRun,
        "nothing was created"
      );
    }
  );
}
