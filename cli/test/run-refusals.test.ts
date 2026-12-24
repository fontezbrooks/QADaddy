// `qadaddy run --refusals` and `generate --format refusals`, with a stand-in for Playwright that says how it was started.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { fromHar, refusalTest } from "../../extension/lib/recording.ts";
import { get, harEntry, parse, there } from "../../extension/test/helpers.ts";
import { makeProject, cli, write, saved, SECOND, signsIn } from "./tool.ts";

// ---------- run --refusals ----------

test("generate --format refusals prints the refusal test of the panel, with the secrets that a file holds and none of a cleaned one", async () => {
  const folder = makeProject();
  for (const text of [saved(), saved({}, { redact: false })]) {
    const { code, stdout, stderr } = await cli(
      ["generate", write(folder, "a.har.json", text), "--format", "refusals"],
      { cwd: folder }
    );

    const { isCleaned } = fromHar(text);

    assert.deepEqual([code, stderr], [0, signsIn("a.har.json", isCleaned)]);
    assert.equal(
      stdout,
      refusalTest(fromHar(text), { redact: isCleaned }).text
    );
    assert.equal(/demo-password/u.test(stdout), !isCleaned);
  }
});

const NUMBERS =
  "Of 15 recorded calls 6 are tested. 6 more are exactly the same as a tested one. 1 is the sign-in. 2 cannot be replayed.";

test("run --refusals writes one refusal test per file, starts the Playwright of the project and ends with its exit code", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());
  for (const exit of [0, 1]) {
    const { code, stdout, stderr } = await cli(
      ["run", "--refusals", "a.har.json", "--", "--reporter=junit"],
      {
        cwd: folder,
        env: { QADADDY_PASSWORD: "x", ...SECOND, FAKE_EXIT: String(exit) },
      }
    );

    assert.deepEqual(
      [code, stderr],
      [exit, `qadaddy: a.har.json: ${NUMBERS}\n${signsIn("a.har.json")}`]
    );
    assert.deepEqual(get(parse(stdout), "args"), [
      "test",
      "--config",
      path.join(".qadaddy", "playwright.config.mjs"),
      "--reporter=junit",
    ]);
    const [, ...rest] = readFileSync(
      path.join(folder, ".qadaddy/a.spec.ts"),
      "utf-8"
    ).split("\n");
    assert.equal(
      rest.join("\n"),
      refusalTest(fromHar(saved()), {
        again: "npx qadaddy run --refusals a.har.json -- --reporter=junit",
      }).text
    );
  }
});

test("run --refusals without a second account runs the other tests and says what is not tested and which variables are missing", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());
  for (const [env, names] of [
    [{}, "QADADDY_EMAIL_2 and QADADDY_PASSWORD_2"],
    [{ ...SECOND, QADADDY_PASSWORD_2: "" }, "QADADDY_PASSWORD_2"],
  ] satisfies [Record<string, string>, string][]) {
    const { code, stderr } = await cli(["run", "--refusals", "a.har.json"], {
      cwd: folder,
      env: {
        QADADDY_PASSWORD: "x",
        EMAIL_2: "of-the-computer@example.com",
        PASSWORD_2: "of-the-computer",
        ...env,
      },
    });

    assert.equal(code, 0);
    assert.equal(
      stderr,
      `qadaddy: a.har.json: ${NUMBERS}\nqadaddy: a.har.json: NOT tested as another user: 3 calls. Set ${names} to a second test account.\n${signsIn("a.har.json")}`
    );
  }
});

test("run --refusals without a second account speaks of one call when there is one", async () => {
  const api = "http://localhost:3000";
  const headers = { Authorization: "Bearer token-abc123def456" };
  const entries = [
    harEntry({
      method: "POST",
      url: `${api}/login`,
      body: { email: "sam@example.com", password: "secret-1" },
      response: { accessToken: "token-abc123def456" },
      second: 1,
    }),
    harEntry({
      method: "POST",
      url: `${api}/notes`,
      headers,
      body: { text: "hi" },
      response: { id: "note-4f9a2c7e11" },
      second: 2,
    }),
    harEntry({ url: `${api}/notes/note-4f9a2c7e11`, headers, second: 3 }),
  ];
  const folder = makeProject();
  write(folder, "a.har.json", saved({ entries }));

  const { stderr } = await cli(["run", "--refusals", "a.har.json"], {
    cwd: folder,
    env: { QADADDY_PASSWORD: "x" },
  });

  assert.match(
    stderr,
    /: NOT tested as another user: 1 call\. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account\.\nqadaddy: a\.har\.json: Step 1 signs in: POST \/login\. Each run signs in again with the password from QADADDY_PASSWORD\.\n$/u
  );
});

test("run --refusals says when a recording has no sign-in for a second user, and which calls are not tested", async () => {
  const folder = makeProject();
  const { entries } = fromHar(saved());
  write(
    folder,
    "late.har.json",
    saved({
      entries: entries.filter(({ request }) => !/sign-in/u.test(request.url)),
    })
  );
  const lost = entries.filter(
    ({ request }) => !request.url.endsWith("/api/rooms")
  );
  write(folder, "lost.har.json", saved({ entries: lost }));

  const { code, stderr } = await cli(
    ["run", "--refusals", "late.har.json", "lost.har.json"],
    {
      cwd: folder,
      env: { QADADDY_PASSWORD: "x", QADADDY_COOKIE: "x", ...SECOND },
    }
  );

  assert.equal(code, 0);
  // late.har.json has no sign-in, so only lost.har.json gets the line
  const [missing, lateNumbers, late, numbers, another, signIn, end] =
    stderr.split("\n");
  assert.match(
    there(missing, "the first line"),
    /^qadaddy: late\.har\.json: The recording holds no sign-in .* cannot tell for sure which calls were sent signed in.*another address.*"Origins to keep"/u
  );
  assert.match(
    there(lateNumbers, "the second line"),
    /^qadaddy: late\.har\.json: Of 14 recorded calls \d+ are tested\./u
  );
  assert.equal(
    late,
    "qadaddy: late.har.json: NOT tested as another user: the recording has no sign-in call with an address and a password. Record again from the sign-in page."
  );
  assert.match(
    there(another, "the fifth line"),
    /^qadaddy: lost\.har\.json: NOT tested as another user: no call sends the id of a record/u
  );
  assert.match(
    there(numbers, "the fourth line"),
    /^qadaddy: lost\.har\.json: Of 10 recorded calls \d+ are tested\./u
  );
  assert.ok(
    there(numbers, "the fourth line").endsWith(
      `What is not tested, and why, is at the top of ${path.join(".qadaddy", "lost.spec.ts")}.`
    )
  );
  assert.equal(`${signIn}\n`, signsIn("lost.har.json"));
  assert.equal(end, "");
});

test("run --refusals starts nothing when a value is missing, when both accounts are one, or when only a second account could test something", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());
  const { calls } = refusalTest(fromHar(saved()));
  const openCalls = calls
    .filter(({ kind }) => kind !== "other user")
    .map(({ kind, call }) => `${kind}: ${call}`);
  write(
    folder,
    "others.har.json",
    saved({ refusals: { statuses: {}, openCalls } })
  );
  const wrong: [file: string, env: Record<string, string>, message: string][] =
    [
      [
        "a.har.json",
        {},
        "Not set in the environment: QADADDY_PASSWORD. The test needs a value for each.",
      ],
      [
        "a.har.json",
        {
          QADADDY_PASSWORD: "x",
          ...SECOND,
          QADADDY_EMAIL_2: "Demo@example.com ",
        },
        "a.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.",
      ],
      [
        "a.har.json",
        {
          QADADDY_PASSWORD: "x",
          ...SECOND,
          QADADDY_EMAIL: SECOND.QADADDY_EMAIL_2,
        },
        "a.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.",
      ],
      [
        "others.har.json",
        { QADADDY_PASSWORD: "x" },
        "others.har.json: NOT tested as another user: 3 calls. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account. There is nothing else to test.",
      ],
    ];
  for (const [file, env, message] of wrong) {
    const { code, stdout, stderr } = await cli(["run", "--refusals", file], {
      cwd: folder,
      env: { QADADDY_PASSWORD: "", ...env },
    });

    assert.deepEqual([code, stdout, stderr], [2, "", `qadaddy: ${message}\n`]);
    assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
  }
});

test("run --refusals takes the recorded address for the first user when it is in no variable, whatever else the environment holds", async () => {
  const folder = makeProject();
  const entries = fromHar(saved()).entries.map((entry) =>
    entry.request.url.includes("/sign-in")
      ? {
          ...entry,
          request: {
            ...entry.request,
            postData: {
              ...entry.request.postData,
              text: '{"username":"demo@example.com","password":"demo-password"}',
            },
          },
        }
      : entry
  );
  write(folder, "a.har.json", saved({ entries }));
  const run = (env: Record<string, string>) =>
    cli(["run", "--refusals", "a.har.json"], {
      cwd: folder,
      env: { QADADDY_PASSWORD: "x", ...SECOND, ...env },
    });

  const [other, same] = [
    await run({ null: SECOND.QADADDY_EMAIL_2 }),
    await run({ QADADDY_EMAIL_2: "demo@example.com" }),
  ];

  assert.deepEqual(
    [other.code, other.stderr],
    [0, `qadaddy: a.har.json: ${NUMBERS}\n${signsIn("a.har.json")}`]
  );
  assert.deepEqual(
    [same.code, same.stderr],
    [
      2,
      "qadaddy: a.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.\n",
    ]
  );
});
