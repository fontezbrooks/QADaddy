// The command names the step that signs in, as the panel does, in one line on stderr: stdout holds only the script. Without a sign-in it
// prints the panel's note on the recorded cookie instead, when the script sends one, and nothing when it does not. `qadaddy run` prints
// the same line, once for each recording that signs in and before Playwright starts, but no cookie note: it has its own lines on a saved
// session. No text of an answer is in it. A refused sign-in in `qadaddy run` says why. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHAIN,
  TOKEN,
  asRecorded,
  call,
  harOf,
  runAgainst,
  thirdIs,
} from "./failing.ts";
import { SECOND, clicked, cli, makeProject, write } from "./tool.ts";

const FILE = "rooms.har.json";
const LINE =
  "qadaddy: rooms.har.json: Step 1 signs in: POST /api/sign-in. Each run signs in again with the recorded user name and password.";
const COOKIE_NOTE =
  "qadaddy: rooms.har.json: No sign-in call was recorded before the session was used, so the script sends the session cookie that the browser had, as QADADDY_COOKIE. That cookie runs out: record again from the sign-in page.";
const KEPT = harOf(CHAIN, {}, { redact: false });
const AFTER_SIGN_IN = harOf(
  [
    call(1, "GET", "/api/rooms", {
      headers: { Cookie: "sid=made-up-session-1" },
      response: { rooms: [] },
    }),
  ],
  {},
  { redact: false }
);
const NO_SIGN_IN = harOf([call(1, "GET", "/api/rooms")], {}, { redact: false });

const generated = (text: string, format: string) => {
  const folder = makeProject();
  return cli(["generate", write(folder, FILE, text), "--format", format], {
    cwd: folder,
  });
};

for (const format of ["typescript", "bash", "playwright", "k6", "refusals"]) {
  test(`generate --format ${format} names the step that signs in on stderr, and stdout holds only the script`, async () => {
    const { code, stdout, stderr } = await generated(KEPT, format);

    assert.equal(code, 0, stderr);
    assert.ok(stderr.split("\n").includes(LINE), stderr);
    assert.ok(!stdout.includes("signs in:"));
    assert.ok(!stderr.includes("recorded-pass-1"));
  });
}

test("generate --format browser names the step that signs in too, and no cookie note: the browser keeps its cookies", async () => {
  const { code, stderr } = await generated(
    clicked({}, { redact: false }),
    "browser"
  );

  assert.equal(code, 0, stderr);
  assert.match(
    stderr,
    /^qadaddy: rooms\.har\.json: Step \d+ signs in: POST \/api\/auth\/sign-in\/email\. Each run signs in again with the recorded user name and password\.$/mu
  );
  assert.doesNotMatch(stderr, /That cookie runs out/u);
});

test("generate of a file that an older version cleaned says where the password comes from", async () => {
  const { stderr } = await generated(harOf(CHAIN), "typescript");

  assert.ok(
    stderr
      .split("\n")
      .includes(
        "qadaddy: rooms.har.json: Step 1 signs in: POST /api/sign-in. Each run signs in again with the password from QADADDY_PASSWORD."
      ),
    stderr
  );
});

test("a script from a file that an older version cleaned stops at a refused sign-in and names the password variable", async () => {
  const { code, stdout, stderr } = await generated(harOf(CHAIN), "typescript");

  assert.equal(code, 0, stderr);
  assert.match(
    stdout,
    /^ {2}const \w+ = await call\("POST", `\$\{BASE_URL\}\/api\/sign-in`, .*\)\.catch\(refusedSignIn\);$/mu
  );
  assert.match(
    stdout,
    /throw new Error\(`The sign-in \(step 1\) was refused with \$\{error\.status\}\. ` \+ "The recorded password may have changed: set QADADDY_PASSWORD, or record again\."/u
  );
});

test("generate of a recording made after the sign-in prints the cookie note on stderr, with how to get a new cookie", async () => {
  const { code, stdout, stderr } = await generated(AFTER_SIGN_IN, "typescript");

  assert.equal(code, 0, stderr);
  assert.ok(stderr.split("\n").includes(COOKIE_NOTE), stderr);
  assert.doesNotMatch(stderr, /signs in:/u);
  assert.ok(!stdout.includes("That cookie runs out"));
});

test("generate of a recording with no sign-in and no cookie prints nothing on stderr", async () => {
  const { code, stderr } = await generated(NO_SIGN_IN, "typescript");

  assert.equal(code, 0, stderr);
  assert.equal(stderr, "");
});

for (const format of ["mocks", "openapi"]) {
  test(`generate --format ${format} prints no sign-in line: it sends nothing`, async () => {
    const { stderr } = await generated(KEPT, format);

    assert.doesNotMatch(stderr, /signs in:|That cookie runs out/u);
  });
}

test("run names the step that signs in once on stderr, before the line of the test that failed", async () => {
  const ran = await runAgainst(
    thirdIs({ status: 404, body: { error: "Room not found" } }),
    { recordings: { [FILE]: KEPT } }
  );

  assert.equal(ran.code, 1);
  const [first, second, ...rest] = ran.stderr.split("\n");
  assert.equal(first, LINE, ran.stderr);
  assert.match(second ?? "", /^qadaddy: rooms\.har\.json failed\. /u);
  assert.deepEqual(rest, [""]);
  assert.doesNotMatch(ran.stdout, /signs in:/u);
});

test("run of a recording that signs in and passes prints the line and nothing else on stderr", async () => {
  const ran = await runAgainst(asRecorded(), { recordings: { [FILE]: KEPT } });

  assert.equal(ran.code, 0, ran.stdout);
  assert.equal(ran.stderr, `${LINE}\n`);
});

for (const args of [[], ["--twice"], ["--refusals"]]) {
  test(`${["run", ...args].join(" ")} of two recordings names the sign-in of each once`, async () => {
    const ran = await runAgainst(asRecorded(), {
      recordings: { [FILE]: KEPT, "users.har.json": KEPT },
      args,
      env: SECOND,
    });

    for (const file of [FILE, "users.har.json"]) {
      const line = LINE.replace(FILE, file);
      assert.equal(
        ran.stderr.split("\n").filter((one) => one === line).length,
        1,
        ran.stderr
      );
    }
    assert.equal(ran.stderr.match(/signs in:/gu)?.length, 2, ran.stderr);
  });
}

const NO_ROOMS = asRecorded(() => ({ body: { rooms: [] } }));
for (const [name, text, api] of [
  ["no sign-in and no cookie", NO_SIGN_IN, asRecorded()],
  ["no sign-in and the cookie of the browser", AFTER_SIGN_IN, NO_ROOMS],
] as const) {
  test(`run of a recording with ${name} prints no sign-in line and no cookie note`, async () => {
    const ran = await runAgainst(api, {
      recordings: { [FILE]: text },
    });

    assert.equal(ran.code, 0, `${ran.stdout}${ran.stderr}`);
    assert.equal(ran.stderr, "");
  });
}

test("no text of an answer reaches the terminal next to the sign-in line", async () => {
  const signedIn = {
    body: {
      token: "made-up-answer-token-5521",
      user: { id: 7, name: "Made-up Answer Name" },
    },
  };
  const answer = (failed?: string) =>
    asRecorded(({ method, path: url }) => {
      if (url === "/api/sign-in") {
        return signedIn;
      }
      return failed !== undefined && method === "GET"
        ? { status: 500, body: { error: failed } }
        : undefined;
    });

  const passed = await runAgainst(answer(), { recordings: { [FILE]: KEPT } });
  const failed = await runAgainst(answer("made-up-answer-error-8812"), {
    recordings: { [FILE]: KEPT },
  });

  assert.equal(passed.code, 0, passed.stdout);
  assert.equal(failed.code, 1, failed.stdout);
  for (const ran of [passed, failed]) {
    assert.ok(ran.stderr.startsWith(`${LINE}\n`), ran.stderr);
    for (const text of [
      "made-up-answer-token-5521",
      "Made-up Answer Name",
      "made-up-answer-error-8812",
      TOKEN,
      "recorded-pass-1",
    ]) {
      assert.ok(!ran.stderr.includes(text), `${text} in ${ran.stderr}`);
    }
  }
  for (const text of ["made-up-answer-token-5521", "Made-up Answer Name"]) {
    assert.ok(!passed.stdout.includes(text), passed.stdout);
  }
});

test("a refused sign-in in run says why, with the variable and no value", async () => {
  const ran = await runAgainst(
    asRecorded(({ path }) =>
      path === "/api/sign-in"
        ? { status: 401, body: { error: "Wrong password" } }
        : undefined
    ),
    {
      recordings: { [FILE]: KEPT },
      env: { QADADDY_PASSWORD: "wrong-made-up-value" },
    }
  );

  assert.equal(ran.code, 1);
  assert.equal(ran.stderr.match(/signs in:/gu)?.length, 1, ran.stderr);
  assert.doesNotMatch(ran.stderr, /That cookie runs out/u);
  assert.ok(
    `${ran.stdout}${ran.stderr}`.includes(
      "The sign-in (step 1) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again."
    ),
    `${ran.stdout}${ran.stderr}`
  );
  assert.ok(!`${ran.stdout}${ran.stderr}`.includes("wrong-made-up-value"));
});
