// `qadaddy run` sends the cookies of the session that `qadaddy sign-in` saved, as QADADDY_COOKIE, only where the script would send the
// recorded cookie: for a recording that has no sign-in it can replay. A QADADDY_COOKIE that is set wins, and a recording that signs in by
// itself replays its sign-in. The local API says which cookie reached it. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Asked } from "./failing.ts";
import {
  asRecorded,
  call,
  harOf,
  playerProject,
  runAgainst,
} from "./failing.ts";
import { clicked, cli, makeProject, write } from "./tool.ts";

const FILE = "rooms.har.json";
const RECORDED = "sid=made-up-recorded-1";
const SAVED = "made-up-saved-9";
const LIVE = "made-up-live-3";
const USED = `qadaddy: ${FILE}: QADADDY_COOKIE comes from the saved session in .qadaddy/session.json.`;
const BROKEN =
  "qadaddy: .qadaddy/session.json is not a session that qadaddy sign-in saved. Sign in again with qadaddy sign-in.";

/** A cookie as Playwright saves it in a storageState file. */
const cookie = (
  more: Record<string, unknown> = {}
): Record<string, unknown> => ({
  name: "sid",
  value: SAVED,
  domain: "127.0.0.1",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: false,
  sameSite: "Lax",
  ...more,
});
const stateOf = (cookies: Record<string, unknown>[]): string =>
  JSON.stringify({ cookies, origins: [] });

/** A recording made after the sign-in: the browser sent a cookie that no recorded answer set. */
const afterSignIn = (redact = false): string =>
  harOf(
    [
      call(1, "GET", "/api/rooms", {
        headers: { Cookie: RECORDED },
        response: { rooms: [] },
      }),
    ],
    {},
    { redact }
  );
/** A recording that signs in and gets its cookie from the answer. */
const SIGNS_IN = harOf(
  [
    call(1, "POST", "/api/sign-in", {
      body: { email: "demo@example.com", password: "recorded-pass-1" },
      responseHeaders: { "Set-Cookie": `${RECORDED}; Path=/` },
      response: { ok: true },
    }),
    call(2, "GET", "/api/rooms", {
      headers: { Cookie: RECORDED },
      response: { rooms: [] },
    }),
  ],
  {},
  { redact: false }
);

/** Runs the recording with this session file, or none, and gives what reached the API too. */
const runWith = async (
  recording: string,
  session: string | null,
  {
    env = {},
    status = 200,
  }: { env?: Record<string, string | undefined>; status?: number } = {}
) => {
  const folder = playerProject();
  if (session !== null) {
    write(folder, ".qadaddy/session.json", session);
  }
  const asked: Asked[] = [];
  const recorded = asRecorded(({ path }) => {
    if (path === "/api/sign-in") {
      return {
        headers: { "Set-Cookie": `sid=${LIVE}; Path=/` },
        body: { ok: true },
      };
    }
    return { status, body: { rooms: [] } };
  });
  const ran = await runAgainst(
    (one) => {
      asked.push(one);
      return recorded(one);
    },
    {
      folder,
      recordings: { [FILE]: recording },
      env: { QADADDY_COOKIE: undefined, ...env },
    }
  );
  const rooms = asked.find(({ path }) => path === "/api/rooms");
  return { ...ran, asked, cookie: rooms?.headers.cookie };
};

test("run sends the saved session as QADADDY_COOKIE for a recording made after the sign-in, and says so without the value", async () => {
  const ran = await runWith(afterSignIn(), stateOf([cookie()]));

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.cookie, `sid=${SAVED}`);
  assert.ok(ran.stderr.split("\n").includes(USED), ran.stderr);
  assert.ok(!`${ran.stdout}${ran.stderr}`.includes(SAVED));
});

test("run without a saved session sends the recorded cookie, as before, and says nothing of a session", async () => {
  const ran = await runWith(afterSignIn(), null);

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.cookie, RECORDED);
  assert.doesNotMatch(ran.stderr, /saved session/u);
});

test("a QADADDY_COOKIE that is set wins over the saved session", async () => {
  const ran = await runWith(afterSignIn(), stateOf([cookie()]), {
    env: { QADADDY_COOKIE: "sid=made-up-set-5" },
  });

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.cookie, "sid=made-up-set-5");
  assert.doesNotMatch(ran.stderr, /saved session/u);
});

test("an empty QADADDY_COOKIE counts as not set, as everywhere else, and the saved session is sent", async () => {
  const ran = await runWith(afterSignIn(), stateOf([cookie()]), {
    env: { QADADDY_COOKIE: "" },
  });

  assert.equal(ran.cookie, `sid=${SAVED}`);
});

test("a recording that signs in by itself ignores the saved session and uses the cookie its sign-in answers", async () => {
  const ran = await runWith(SIGNS_IN, stateOf([cookie()]));

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.cookie, `sid=${LIVE}`);
  assert.doesNotMatch(ran.stderr, /saved session/u);
});

test("a file without its secrets needs no QADADDY_COOKIE when the saved session gives it", async () => {
  const ran = await runWith(afterSignIn(true), stateOf([cookie()]));

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.cookie, `sid=${SAVED}`);
});

test("only the cookies of the address that the run sends to go, those of the longest path first, and none that ran out", async () => {
  const ran = await runWith(
    afterSignIn(),
    stateOf([
      cookie({ name: "theme", value: "dark" }),
      cookie({ name: "scope", value: "rooms", path: "/api" }),
      cookie({ name: "old", value: "gone", expires: 1 }),
      cookie({ name: "other", value: "site", domain: "example.com" }),
      cookie({ name: "wide", value: "site", domain: ".example.com" }),
      cookie({ name: "ends", value: "later", expires: 4_102_444_800 }),
    ])
  );

  assert.equal(ran.cookie, "scope=rooms; theme=dark; ends=later");
});

test("a cookie of a parent domain goes to its subdomains, and not to a host that only ends in the same letters", async () => {
  const ran = await runWith(
    afterSignIn(),
    stateOf([
      cookie({ domain: ".0.0.1" }),
      cookie({ name: "no", domain: ".7.0.0.1" }),
    ])
  );

  assert.equal(ran.cookie, `sid=${SAVED}`);
});

test("a saved session with no live cookie for the address is not sent, and the line says to sign in again", async () => {
  const ran = await runWith(
    afterSignIn(),
    stateOf([cookie({ expires: 1 }), cookie({ domain: "example.com" })])
  );

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.cookie, RECORDED);
  assert.ok(
    ran.stderr
      .split("\n")
      .includes(
        `qadaddy: ${FILE}: The saved session in .qadaddy/session.json has no cookie for BASE_URL that has not run out. Sign in again with qadaddy sign-in.`
      ),
    ran.stderr
  );
});

for (const [kind, text] of [
  ["not JSON", "{"],
  ["no list of cookies", '{"cookies":"sid"}'],
  ["a cookie without a value", JSON.stringify({ cookies: [{ name: "sid" }] })],
  ["null", "null"],
] as const) {
  test(`a saved session that is ${kind} stops the run with 2 before a call is sent`, async () => {
    const ran = await runWith(afterSignIn(), text);

    assert.deepEqual([ran.code, ran.stderr], [2, `${BROKEN}\n`]);
    assert.deepEqual(ran.asked, []);
  });
}

test("a failed run that used the saved session says that a refusal means it ran out", async () => {
  const ran = await runWith(afterSignIn(), stateOf([cookie()]), {
    status: 401,
  });

  assert.equal(ran.code, 1);
  assert.ok(
    ran.stderr
      .split("\n")
      .includes(
        "qadaddy: The tests sent the saved session of .qadaddy/session.json. If the server refused it with 401 or 403, it has run out: sign in again with qadaddy sign-in."
      ),
    ran.stderr
  );
});

test("a failed run that did not use the saved session says nothing of it", async () => {
  const ran = await runWith(afterSignIn(), null, { status: 401 });

  assert.equal(ran.code, 1);
  assert.doesNotMatch(ran.stderr, /saved session/u);
});

test("run --browser does not read the saved session: the browser test sends no cookie variable", async () => {
  const folder = makeProject();
  write(folder, ".qadaddy/session.json", "{");
  const { code, stderr } = await cli(
    ["run", "--browser", write(folder, FILE, clicked({}, { redact: false }))],
    { cwd: folder }
  );

  assert.deepEqual([code, stderr], [0, ""]);
});

test("a saved session that cannot be read stops the run with 2 and says why", async () => {
  const folder = playerProject();
  write(folder, ".qadaddy/session.json/inside", "");
  const { code, stderr } = await cli(
    ["run", write(folder, FILE, afterSignIn())],
    {
      cwd: folder,
    }
  );

  assert.equal(code, 2);
  assert.match(
    stderr,
    /^qadaddy: \.qadaddy\/session\.json could not be read: EISDIR: /u
  );
});
