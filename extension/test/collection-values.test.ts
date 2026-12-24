// The collection for Postman and Bruno holds the recorded values, as the scripts do: it runs with no second file. A file that an older
// version cleaned keeps empty variables, and a value that Postman or Bruno would read as a variable stays out and is named. All values here
// are made up.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { fromHar, postmanOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { get, harEntry, parse } from "./helpers.ts";
import { collectionOf, ran, variablesIn } from "./postman-shared.ts";
import { TOOLS } from "./postman-stand-in.ts";
import { API, FORM, post } from "./redact-shared.ts";

const TOKEN = "marker-token-1a2b3c4d5e";
const PASSWORD = 'marker "pass" wörd';
const OLD_FILE = new URL("saved/share-with-clicks.har.json", import.meta.url);

const SIGN_IN: Entry[] = [
  post("/login", { email: "jane@example.com", password: PASSWORD }),
  harEntry({
    url: `${API}/me`,
    second: 1,
    headers: { Cookie: "sid=marker-cookie-9" },
  }),
];

test("a file with secrets gives a collection whose variables hold the recorded values", () => {
  const { file, notes } = collectionOf([
    post("/login", { email: "jane@example.com", password: PASSWORD }),
    post("/form", `password=${encodeURIComponent(PASSWORD)}&x=1`, {
      type: FORM,
    }),
    harEntry({
      url: `${API}/me?api_key=${TOKEN}`,
      headers: {
        Authorization: `Bearer ${TOKEN}-2`,
        Cookie: "sid=marker-cookie-9",
      },
    }),
  ]);

  assert.deepEqual(variablesIn(file), {
    BASE_URL: API,
    QADADDY_AUTHORIZATION: `Bearer ${TOKEN}-2`,
    QADADDY_COOKIE: "sid=marker-cookie-9",
    QADADDY_EMAIL: "jane@example.com",
    QADADDY_PASSWORD: PASSWORD,
    QADADDY_API_KEY: TOKEN,
    qadaddy_open: "",
  });
  assert.ok(
    notes.every((note) => !note.includes("a value before a run")),
    notes.join("\n")
  );
});

test("the collection says that it holds recorded secrets only when it does", () => {
  assert.equal(collectionOf(SIGN_IN).hasSecrets, true);
  assert.equal(
    collectionOf([harEntry({ url: `${API}/rooms` })]).hasSecrets,
    false
  );
});

for (const tool of TOOLS) {
  test(`${tool}: the collection runs with nothing set, signs in with the recorded password and sends the recorded cookie`, async () => {
    const { text } = collectionOf(SIGN_IN);

    const { sent, failures } = await ran(text, tool, [
      { status: 200, body: { ok: true } },
      { status: 200, body: { ok: true } },
    ]);

    assert.deepEqual(failures, []);
    assert.deepEqual(parse(String(sent[0]?.body)), {
      email: "jane@example.com",
      password: PASSWORD,
    });
    assert.equal(sent[1]?.headers.Cookie, "sid=marker-cookie-9");
  });

  test(`${tool}: a value that the person sets wins over the recorded one`, async () => {
    const { text } = collectionOf(SIGN_IN);

    const { sent } = await ran(
      text,
      tool,
      [
        { status: 200, body: { ok: true } },
        { status: 200, body: { ok: true } },
      ],
      { set: { QADADDY_PASSWORD: "other-made-up" } }
    );

    assert.equal(
      get(parse(String(sent[0]?.body)), "password"),
      "other-made-up"
    );
  });
}

test("a file that an older version cleaned keeps empty variables, and the notes ask for each", () => {
  const recording = fromHar(readFileSync(OLD_FILE, "utf-8"));
  assert.equal(recording.isCleaned, true, "the fixture is a cleaned file");

  const { text, notes, hasSecrets } = postmanOf(recording);

  assert.equal(variablesIn(parse(text)).QADADDY_PASSWORD, "");
  assert.equal(hasSecrets, false);
  assert.ok(
    notes.some((note) =>
      /^Give .*QADADDY_PASSWORD.* a value before a run\.$/u.test(note)
    ),
    notes.join("\n")
  );
});

// Postman and Bruno read {{name}} in a value as a variable, Bruno also one of the computer ({{process.env.GITHUB_TOKEN}}). Such a recorded
// value stays out of the file, so the site never gets a value of the runner (Codex P1 on PR 99).
const RUNNER = "{{process.env.GITHUB_TOKEN}}{{GITHUB_TOKEN}}";
const RUNNER_TOKEN = "fake-token-of-the-runner";
/** What the Bruno stand-in gives for a variable of the computer. */
const COMPUTER = "the-environment-of-the-computer";

interface Place {
  name: string;
  entries: (value: string) => Entry[];
}
const PASSWORD_PLACE: Place = {
  name: "QADADDY_PASSWORD",
  entries: (value) => [
    post("/login", { email: "someone@example.test", password: value }),
    harEntry({ url: `${API}/me`, second: 1 }),
  ],
};
const PLACES: [where: string, place: Place][] = [
  [
    "cookie",
    {
      name: "QADADDY_COOKIE",
      entries: (value) => [
        harEntry({ url: `${API}/me`, headers: { Cookie: `sid=${value}` } }),
      ],
    },
  ],
  ["password", PASSWORD_PLACE],
  [
    "token",
    {
      name: "QADADDY_AUTHORIZATION",
      entries: (value) => [
        harEntry({
          url: `${API}/me`,
          headers: { Authorization: `Bearer ${value}` },
        }),
      ],
    },
  ],
];

for (const [where, { name, entries }] of PLACES) {
  test(`a recorded ${where} that holds double braces stays out of the collection, and the notes name its variable and not the value`, () => {
    const { text, file, notes } = collectionOf(entries(RUNNER));

    assert.equal(variablesIn(file)[name], "");
    assert.ok(!text.includes("GITHUB_TOKEN"), text);
    assert.ok(!notes.join("\n").includes("GITHUB_TOKEN"), notes.join("\n"));
    assert.ok(
      notes.some(
        (note) =>
          note.startsWith(`${name} has no value:`) && note.includes("braces")
      ),
      notes.join("\n")
    );
    assert.ok(
      notes.some((note) =>
        new RegExp(`^Give .*${name}.* a value before a run\\.$`, "u").test(note)
      ),
      notes.join("\n")
    );
  });

  for (const tool of TOOLS) {
    test(`${tool}: a run never sends a value of the runner for a recorded ${where} in double braces, and stops at the value it lacks`, async () => {
      const { text } = collectionOf(entries(RUNNER));

      const { sent, failures } = await ran(
        text,
        tool,
        [
          { status: 200, body: { ok: true } },
          { status: 200, body: { ok: true } },
        ],
        { set: { GITHUB_TOKEN: RUNNER_TOKEN } }
      );

      const all = JSON.stringify(sent);
      assert.ok(!all.includes(RUNNER_TOKEN), all);
      assert.ok(!all.includes(COMPUTER), all);
      assert.ok(
        failures.some((one) => one.includes(`Not sent: no value for ${name}.`)),
        failures.join("\n")
      );
    });
  }
}

test("a value with a brace at its start or end, or two in a row, stays out; one with a brace inside it is held", () => {
  for (const value of ["a}}b", "a{{b", "}ab", "ab{", "{ab", "ab}"]) {
    const { file } = collectionOf(PASSWORD_PLACE.entries(value));

    assert.equal(variablesIn(file).QADADDY_PASSWORD, "", value);
  }
  const { file } = collectionOf(PASSWORD_PLACE.entries("a{b}c"));

  assert.equal(variablesIn(file).QADADDY_PASSWORD, "a{b}c");
});

// ---------- a refused sign-in ----------

const REFUSED =
  "The sign-in (step 1) was refused with STATUS. The recorded password may have changed: set QADADDY_PASSWORD, or record again.";

for (const tool of TOOLS) {
  for (const status of [401, 403]) {
    test(`${tool}: a sign-in that answers ${status} stops the collection there, and says so with the variable and no value`, async () => {
      const { text } = collectionOf(SIGN_IN);

      const { sent, failures } = await ran(text, tool, [
        { status, body: { message: "Invalid email or password" } },
        { status: 200, body: { ok: true } },
      ]);

      assert.equal(sent.length, 1, "nothing after the sign-in is sent");
      const message = REFUSED.replace("STATUS", String(status));
      assert.ok(
        failures.some((one) => one.includes(message)),
        failures.join("\n")
      );
      assert.ok(!failures.join("\n").includes(PASSWORD));
    });
  }

  test(`${tool}: a 401 of a later step and a 500 of the sign-in do not say that the sign-in was refused`, async () => {
    const { text } = collectionOf(SIGN_IN);

    const later = await ran(text, tool, [
      { status: 200, body: { ok: true } },
      { status: 401, body: {} },
    ]);
    const broken = await ran(text, tool, [
      { status: 500, body: {} },
      { status: 200, body: { ok: true } },
    ]);

    assert.ok(later.failures.length > 0);
    assert.ok(broken.failures.length > 0);
    for (const { failures } of [later, broken]) {
      assert.ok(
        failures.every((one) => !one.includes("was refused")),
        failures.join("\n")
      );
    }
  });
}

test("a collection with no sign-in has no check for a refused one", () => {
  const { text } = collectionOf([
    harEntry({
      url: `${API}/rooms`,
      headers: { Cookie: "sid=marker-cookie-9" },
    }),
  ]);

  assert.ok(!text.includes("was refused"), text);
});
