// `qadaddy run` gives the Playwright test and the clicks test the path of the session that `qadaddy sign-in` saved, so that a recording
// made after the sign-in starts with it as storageState. Without the file the tests are as before, and `generate` never loads it. A file
// that is no saved session stops the run before a test is written. All values are made up.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { toHar } from "../../extension/lib/recording.ts";
import {
  call as browserCall,
  click,
  open,
  recordingOf,
} from "../../extension/test/browser-recordings.ts";
import {
  asRecorded,
  call,
  harOf,
  playerProject,
  runAgainst,
} from "./failing.ts";
import { clicked, cli, makeProject, write } from "./tool.ts";

const LOADS = 'test.use({ storageState: ".qadaddy/session.json" });';
const STATE = JSON.stringify({
  cookies: [
    {
      name: "sid",
      value: "made-up-saved-9",
      domain: "127.0.0.1",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ],
  origins: [],
});
const HINT =
  "qadaddy: If a page of the clicks test asked to sign in, or the server refused it with 401 or 403, the saved session of .qadaddy/session.json has run out: sign in again with qadaddy sign-in.";
const FAILS = { FAKE_EXIT: "1" };
const BROKEN =
  "qadaddy: .qadaddy/session.json is not a session that qadaddy sign-in saved. Remove it, then sign in with qadaddy sign-in.";

/** A recording made after the sign-in: the browser sent a cookie that no recorded answer set. */
const AFTER_SIGN_IN = harOf(
  [
    call(1, "GET", "/api/rooms", {
      headers: { Cookie: "sid=made-up-recorded-1" },
      response: { rooms: [] },
    }),
  ],
  {},
  { redact: false }
);
/** A recording that signs in with a password and gets its cookie from the answer. */
const SIGNS_IN = harOf(
  [
    call(1, "POST", "/api/sign-in", {
      body: { email: "demo@example.com", password: "made-up-pass-1" },
      responseHeaders: { "Set-Cookie": "sid=made-up-recorded-1; Path=/" },
      response: { ok: true },
    }),
    call(2, "GET", "/api/rooms", {
      headers: { Cookie: "sid=made-up-recorded-1" },
      response: { rooms: [] },
    }),
  ],
  {},
  { redact: false }
);
/** Clicks recorded after the sign-in: the call behind them sent a cookie, and no password was typed. */
const CLICKED_AFTER_SIGN_IN = toHar(
  recordingOf(
    [
      browserCall(1.1, "GET", "/api/rooms", {
        headers: { Cookie: "sid=made-up-recorded-1" },
        response: { data: [] },
      }),
    ],
    [open(1), click(5, "Menu")]
  ),
  { version: "0.1.0", redact: false }
).text;

/** Clicks that sign in with a typed password. */
const CLICKED_SIGNS_IN = clicked({}, { redact: false });

/** Runs the Playwright test of the recording, with this session file or none, and gives the test that was written. */
const runApi = async (recording: string, session: string | null) => {
  const folder = playerProject();
  if (session !== null) {
    write(folder, ".qadaddy/session.json", session);
  }
  const ran = await runAgainst(
    asRecorded(({ path: called }) =>
      called === "/api/sign-in"
        ? {
            headers: { "Set-Cookie": "sid=made-up-live-3; Path=/" },
            body: { ok: true },
          }
        : { body: { rooms: [] } }
    ),
    {
      folder,
      recordings: { "rooms.har.json": recording },
      env: { QADADDY_COOKIE: undefined },
    }
  );
  return {
    ...ran,
    text: readFileSync(path.join(folder, ".qadaddy/rooms.spec.ts"), "utf-8"),
  };
};

/** Runs the clicks test of the recording with the stand-in for Playwright, with this session file or none. */
const runClicks = async (
  session: string | null,
  {
    recording = CLICKED_AFTER_SIGN_IN,
    env = {},
  }: { recording?: string; env?: Record<string, string> } = {}
) => {
  const folder = makeProject();
  write(folder, "clicks.har.json", recording);
  if (session !== null) {
    write(folder, ".qadaddy/session.json", session);
  }
  const ran = await cli(["run", "--browser", "clicks.har.json"], {
    cwd: folder,
    env,
  });
  const file = path.join(folder, ".qadaddy/clicks.spec.ts");
  return {
    ...ran,
    folder,
    text: existsSync(file) ? readFileSync(file, "utf-8") : null,
  };
};

test("run gives the Playwright test of a recording made after the sign-in the saved session as storageState", async () => {
  const ran = await runApi(AFTER_SIGN_IN, STATE);

  assert.equal(ran.code, 0, ran.stderr);
  assert.ok(ran.text.split("\n").includes(LOADS), ran.text);
});

test("run without a saved session writes the Playwright test as before, with no storageState", async () => {
  const ran = await runApi(AFTER_SIGN_IN, null);

  assert.equal(ran.code, 0, ran.stderr);
  assert.ok(!ran.text.includes("storageState"), ran.text);
});

test("run does not give the saved session to the Playwright test of a recording that signs in by itself", async () => {
  const ran = await runApi(SIGNS_IN, STATE);

  assert.equal(ran.code, 0, ran.stderr);
  assert.ok(!ran.text.includes("storageState"), ran.text);
});

test("run --browser gives the clicks test of a recording made after the sign-in the saved session, and no longer says it starts signed out", async () => {
  const ran = await runClicks(STATE);

  assert.equal(ran.code, 0, ran.stderr);
  assert.ok(ran.text?.split("\n").includes(LOADS), ran.text ?? "");
  assert.doesNotMatch(ran.text ?? "", /starts signed out/u);
});

test("run --browser without a saved session writes the clicks test as before: it starts signed out and loads nothing", async () => {
  const ran = await runClicks(null);

  assert.equal(ran.code, 0, ran.stderr);
  assert.match(ran.text ?? "", /starts signed out/u);
  assert.ok(!ran.text?.includes("storageState"), ran.text ?? "");
});

test("a failed run --browser whose clicks test loaded the saved session says once, in one line, to sign in again", async () => {
  const ran = await runClicks(STATE, { env: FAILS });

  assert.equal(ran.code, 1, ran.stderr);
  const lines = ran.stderr.split("\n");
  assert.deepEqual(
    lines.filter((line) => /saved session|sign in again/iu.test(line)),
    [HINT]
  );
});

test("a failed run --browser that loaded no saved session says nothing of it", async () => {
  for (const [session, recording] of [
    [null, CLICKED_AFTER_SIGN_IN],
    [STATE, CLICKED_SIGNS_IN],
  ] as const) {
    const ran = await runClicks(session, { recording, env: FAILS });

    assert.equal(ran.code, 1, ran.stderr);
    assert.ok(!ran.text?.includes("storageState"), ran.text ?? "");
    assert.doesNotMatch(ran.stderr, /saved session|sign in again/iu);
  }
});

test("run --browser with a file that is no saved session ends with 2 before it writes a test or starts a browser", async () => {
  const ran = await runClicks('{"made-up": true}');

  assert.deepEqual([ran.code, ran.stderr.trim()], [2, BROKEN]);
  assert.equal(ran.text, null);
  assert.ok(!existsSync(path.join(ran.folder, "launched.txt")));
});

test("generate never loads the saved session, also when the file is there", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", AFTER_SIGN_IN);
  write(folder, "clicks.har.json", CLICKED_AFTER_SIGN_IN);
  write(folder, ".qadaddy/session.json", STATE);

  for (const [file, format] of [
    ["rooms.har.json", "playwright"],
    ["clicks.har.json", "browser"],
  ] as const) {
    const { code, stdout } = await cli(["generate", file, "--format", format], {
      cwd: folder,
    });

    assert.equal(code, 0);
    assert.ok(!stdout.includes("storageState"), stdout);
  }
});
