// A session cookie that changes during a chain.
//
// With AUTH_ROTATE_SESSION=on, GET /api/csrf answers with a new session: a new cookie value and
// that session's CSRF token. The session that asked is deleted, so its cookie gets 401 from then on.
// In demo-csrf-chain that call is step 6 of 15, after the sign-in and two reads, and three writes
// follow it. A replay has to drop the cookie of the sign-in part-way and send the new one.
// Run alone for the transcript:
//   node --test tests/rotation.spec.ts

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";
import { promisify } from "node:util";

import {
  generateBash,
  generateTypeScript,
} from "../../extension/lib/codegen.ts";
import { correlate } from "../../extension/lib/correlate.ts";
import type { Step } from "../../extension/lib/types.ts";
import {
  get as read,
  isDemoWrite,
  isSignIn,
  itemAt,
  loadCsrfSteps,
  parse,
  responseId,
  stringOf as textOf,
  fieldOf,
} from "../../extension/test/helpers.ts";
import { itemsOf, ranOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const run = promisify(execFile);
const RUNS = 2;
const SESSION_COOKIE = "better-auth.session_token";
// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: "demo@example.com", password: "demo-password" };

const hasTool = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const missingTools = ["bash", "curl", "jq"].filter((tool) => !hasTool(tool));
const skip =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

const chain = loadCsrfSteps();
const { links } = correlate(chain);
const pathOf = (step: Step): string => new URL(step.url).pathname;
const tokenCallAt = chain.findIndex((step) => pathOf(step) === "/api/csrf");
const recordedIds = new Set(
  chain.filter(isDemoWrite).slice(0, 2).map(responseId)
);

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-rotation-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(nodePath.join(dir, "rotation.db"), {
    AUTH_RATE_LIMIT: "off",
    AUTH_ROTATE_SESSION: "on",
  });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const asCookieHeader = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");

/** Signs the demo user in and returns the session as a Cookie header value. */
const signIn = async (base = app.base): Promise<string> => {
  const response = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify(DEMO_USER),
  });
  assert.equal(
    response.status,
    200,
    `sign-in failed: ${await response.text()}`
  );
  return asCookieHeader(response);
};

const get = (
  path: string,
  cookie: string,
  base = app.base
): Promise<Response> => fetch(base + path, { headers: { Cookie: cookie } });
const getData = async (path: string, cookie: string): Promise<unknown> => {
  const response = await get(path, cookie);
  return read(await response.json(), "data");
};

/** Asks for the CSRF token: the token, and the cookie the answer set ('' when it set none). */
const askForToken = async (
  cookie: string,
  base = app.base
): Promise<{ csrfToken: string; cookie: string; setCookie: string[] }> => {
  const response = await get("/api/csrf", cookie, base);
  const text = await response.text();
  assert.equal(response.status, 200, `no CSRF token: ${text}`);
  return {
    csrfToken: textOf(read(parse(text), "data", "csrfToken"), "the CSRF token"),
    cookie: asCookieHeader(response),
    setCookie: response.headers.getSetCookie(),
  };
};

const createClock = (cookie: string, csrfToken: string): Promise<Response> =>
  fetch(`${app.base}/api/assets`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: app.base,
      Cookie: cookie,
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify({
      type: "clock",
      name: "Rotation clock",
      timezone: "UTC",
    }),
  });

// ---------- the setting ----------

test("by default GET /api/csrf sets no cookie, and the session goes on working", async () => {
  const plain = await start(nodePath.join(dir, "plain.db"));
  try {
    const cookie = await signIn(plain.base);

    const first = await askForToken(cookie, plain.base);
    const second = await askForToken(cookie, plain.base);

    assert.deepEqual(first.setCookie, []);
    assert.equal(second.csrfToken, first.csrfToken, "one session, one token");
    assert.equal(
      await fieldOf(get("/api/assets", cookie, plain.base), "status"),
      200
    );
  } finally {
    await plain.stop();
  }
});

test("with AUTH_ROTATE_SESSION=on, GET /api/csrf sets a session cookie with a new value, and the old cookie gets 401", async () => {
  const old = await signIn();

  const { cookie: fresh, setCookie } = await askForToken(old);

  assert.equal(setCookie.length, 1);
  assert.match(
    itemAt(setCookie, 0),
    new RegExp(`^${SESSION_COOKIE}=[^;]+; .*HttpOnly`, "iu")
  );
  assert.ok(
    old.startsWith(`${SESSION_COOKIE}=`) && fresh !== old,
    "a new value, not the old one with a new expiry"
  );
  assert.equal(await fieldOf(get("/api/assets", fresh), "status"), 200);
  assert.equal(
    await fieldOf(get("/api/assets", old), "status"),
    401,
    "the session that was replaced is gone"
  );
  const sessionResponse = await get("/api/auth/get-session", fresh);
  const session: unknown = await sessionResponse.json();
  assert.equal(
    read(session, "user", "email"),
    DEMO_USER.email,
    "Better Auth takes the new cookie as its own"
  );
});

test("the CSRF token changes with the session: the new session writes with the token it was given, not with an older one", async () => {
  const first = await askForToken(await signIn());
  const second = await askForToken(first.cookie);

  assert.notEqual(second.csrfToken, first.csrfToken);
  assert.equal(
    await fieldOf(createClock(second.cookie, first.csrfToken), "status"),
    403,
    "the token of the replaced session"
  );
  assert.equal(
    await fieldOf(createClock(second.cookie, second.csrfToken), "status"),
    201
  );
});

test("the call that replaces a session has no URL: over HTTP it is a 404 and the session stays", async () => {
  const cookie = await signIn();

  const response = await fetch(`${app.base}/api/auth/session-rotation/rotate`, {
    method: "POST",
    headers: { Origin: app.base, Cookie: cookie },
  });

  assert.equal(response.status, 404);
  assert.deepEqual(response.headers.getSetCookie(), []);
  assert.equal(await fieldOf(get("/api/assets", cookie), "status"), 200);
});

test("token calls made at once with one cookie each get a new session or a 401, never a 500", async () => {
  const cookie = await signIn();

  const allResponses = await Promise.all(
    Array.from({ length: 8 }, () => get("/api/csrf", cookie))
  );
  const statuses = allResponses.map((response) => response.status);

  assert.ok(statuses.includes(200), `one of them wins: ${statuses}`);
  assert.deepEqual(
    statuses.filter((status) => status !== 200 && status !== 401),
    []
  );
  assert.equal(
    await fieldOf(get("/api/assets", cookie), "status"),
    401,
    "the cookie they shared is gone"
  );
});

test("reads and writes do not replace the session: only the token call does", async () => {
  const { cookie, csrfToken } = await askForToken(await signIn());

  const responses = [
    await get("/api/assets", cookie),
    await createClock(cookie, csrfToken),
    await get("/api/rooms", cookie),
  ];

  assert.deepEqual(
    responses.map((response) => response.status),
    [200, 201, 200]
  );
  assert.deepEqual(
    responses.flatMap((response) => response.headers.getSetCookie()),
    []
  );
});

// ---------- replay ----------

// The scripts get nothing from the caller's shell that they could use in place of a value they should find themselves.
const {
  QADADDY_COOKIE: ignoredCookie,
  QADADDY_EMAIL: ignoredEmail,
  QADADDY_PASSWORD: ignoredPassword,
  QADADDY_X_CSRF_TOKEN: ignoredToken,
  ...cleanEnv
} = process.env;
// Only QADADDY_PASSWORD: no QADADDY_COOKIE, no QADADDY_X_CSRF_TOKEN.
const chainEnv = () => ({
  ...cleanEnv,
  BASE_URL: app.base,
  QADADDY_PASSWORD: DEMO_USER.password,
});

const writeScript = (name: string, text: string): string => {
  const script = nodePath.join(dir, name);
  writeFileSync(script, text);
  return script;
};

const serverState = async (
  cookie: string
): Promise<{ assets: Item[]; rooms: Item[] }> => ({
  assets: itemsOf(await getData("/api/assets", cookie)),
  rooms: itemsOf(await getData("/api/rooms", cookie)),
});

// The same scripts with the cookie jar's updates switched off after the sign-in: they keep the
// first cookie, as a script with a fixed QADADDY_COOKIE would. A change that matched nothing would prove
// nothing, so each one checks that it found its place.
const keepFirstCookie = {
  // curl reads the jar (-b) on every call but writes it (-c) only on the first.
  bash: (text: string): string => {
    const [first = "", ...rest] = text.split(' -c "$JAR"');
    assert.ok(rest.length > tokenCallAt, "every call writes the jar");
    return [first, ' -c "$JAR"', ...rest].join("");
  },
  // Cookies are kept only while the jar is empty.
  TypeScript: (text: string): string => {
    const keeps = "  keepCookies(new URL(response.url || url)";
    assert.equal(
      text.split(keeps).length,
      2,
      "one place keeps the cookies of a response"
    );
    return text.replace(keeps, `  if (cookie === '') ${keeps.trim()}`);
  },
};

const languages = [
  ["bash", "bash", "rotating.sh", generateBash, skip],
  ["TypeScript", process.execPath, "rotating.mts", generateTypeScript, false],
] as const;

test("the recorded chain signs in, reads, and only then asks for the token, with three writes after it", () => {
  assert.ok(isSignIn(itemAt(chain, 0)), "the chain starts with the sign-in");
  assert.ok(
    chain
      .slice(1, tokenCallAt)
      .some((step) => !step.leftOut && pathOf(step).startsWith("/api/")),
    "the first cookie is used before it is replaced"
  );
  assert.equal(
    chain.slice(tokenCallAt + 1).filter(isDemoWrite).length,
    3,
    "and the new one is needed after"
  );
});

for (const [language, command, file, generate, needs] of languages) {
  test(
    `${language}: the chain runs twice against a site that replaces the session cookie part-way, with only QADADDY_PASSWORD set`,
    { skip: needs },
    async () => {
      const text = generate(chain, links);
      // reads do not replace a session, so this cookie lasts the test
      const reader = await signIn();
      const created: string[] = [];

      assert.doesNotMatch(
        text,
        /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/u
      );
      for (let attempt = 1; attempt <= RUNS; attempt += 1) {
        const beforeRun = await serverState(reader);
        await run(command, [writeScript(file, text)], { env: chainEnv() });

        const afterRun = await serverState(reader);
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
        created.push(asset.id, room.id);
      }
      assert.equal(new Set(created).size, RUNS * 2, "every run got fresh ids");
      for (const id of created) {
        assert.ok(!recordedIds.has(id), "no recorded id was reused");
      }
    }
  );

  test(
    `${language}: the same script, made to keep the cookie of the sign-in, stops with 401 at the first write after the token call`,
    { skip: needs },
    async () => {
      const reader = await signIn();
      const beforeRun = await serverState(reader);
      const script = writeScript(
        `first-cookie-${file}`,
        keepFirstCookie[language](generate(chain, links))
      );

      const failure = await ranOf(run(command, [script], { env: chainEnv() }));

      assert.notEqual(
        failure.code,
        0,
        "the script must not get through with the replaced cookie"
      );
      assert.match(failure.stderr, /401|Not signed in/u);
      assert.match(
        failure.stderr,
        new RegExp(
          `${tokenCallAt + 2}\\. POST /api/assets|POST \\S+/api/assets failed`,
          "u"
        ),
        "it got past the token call"
      );
      assert.deepEqual(
        await serverState(reader),
        beforeRun,
        "nothing was created"
      );
    }
  );
}
