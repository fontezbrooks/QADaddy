// No script, collection or OpenAPI draft of the panel gives the collection for Postman and Bruno a found secret: it names a variable without a
// value. Save values gives those values in a Postman environment (lib/saved-values.ts), named like the collection, with the origin of each
// address beside them, so that a cookie goes only to the origin it was recorded from. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { chainOf, fileName, postmanOf, valuesOf } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { get, harEntry, listOf, parse } from "./helpers.ts";
import { FROM_NETWORK } from "./openapi-shared.ts";
import { ran } from "./postman-shared.ts";
import { TOOLS } from "./postman-stand-in.ts";
import { recordingOf } from "./redact-shared.ts";
import { CASES, SITE } from "./session-shared.ts";

/** The values of the file as key and value. */
const valuesIn = (text: string): Record<string, string> =>
  Object.fromEntries(
    listOf(get(parse(text), "values"), "the values").map((one) => [
      String(get(one, "key")),
      String(get(one, "value")),
    ])
  );

for (const { what, name, value, recording } of CASES) {
  test(`when ${what}, the file of saved values holds the session the browser sent and its origin, as a Postman environment`, () => {
    const file = valuesOf(recording);

    assert.deepEqual(get(parse(file?.text ?? "{}"), "values"), [
      { key: "BASE_URL", value: SITE, type: "default", enabled: true },
      {
        key: "QADADDY_COOKIE",
        value: `${name}=${value}`,
        type: "secret",
        enabled: true,
      },
    ]);
    assert.equal(
      get(parse(file?.text ?? "{}"), "_postman_variable_scope"),
      "environment"
    );
  });

  for (const tool of TOOLS) {
    test(`when ${what}, ${tool} runs the collection with the saved values as its environment and sends that session`, async () => {
      const { sent, failures } = await ran(
        postmanOf(recording).text,
        tool,
        [
          { status: 200, body: { ok: true } },
          { status: 200, body: { ok: true } },
        ],
        { set: valuesIn(valuesOf(recording)?.text ?? "{}") }
      );

      assert.deepEqual(failures, []);
      assert.deepEqual(
        sent.map(({ headers }) => headers.Cookie),
        [`${name}=${value}`, `${name}=${value}`]
      );
    });
  }
}

test("the file is named like the collection, so the file of another recording or other origins is not taken for it", () => {
  const { recording } = CASES[0] ?? { recording: recordingOf([]) };
  const file = valuesOf(recording);
  const collection = parse(postmanOf(recording).text);

  assert.equal(
    file?.name,
    fileName(recording).replace(/\.har\.json$/u, ".postman_environment.json")
  );
  assert.equal(file?.name, "app.test.postman_environment.json");
  assert.equal(
    get(parse(file?.text ?? "{}"), "name"),
    get(collection, "info", "name")
  );
});

const A = "https://a.test";
const B = "https://b.test";
const TWO = {
  ...recordingOf([
    harEntry({
      url: `${A}/api/me`,
      second: 1,
      headers: { ...FROM_NETWORK, Cookie: "sa=fake-cookie-of-a" },
      response: { ok: true },
    }),
    harEntry({
      url: `${B}/api/me`,
      second: 2,
      headers: { ...FROM_NETWORK, Cookie: "sb=fake-cookie-of-b" },
      response: { ok: true },
    }),
  ]),
  origins: [A, B],
};

for (const tool of TOOLS) {
  test(`${tool}: the file saved for origins A and B, given to a collection of B alone, sends A's cookie only to A (Codex P1 on PR 99)`, async () => {
    const values = valuesIn(valuesOf(TWO)?.text ?? "{}");
    const alone = { ...TWO, origins: [B] };

    const { sent } = await ran(
      postmanOf(alone).text,
      tool,
      [{ status: 200, body: { ok: true } }],
      { set: values }
    );

    assert.equal(sent.length, 1);
    for (const { url, headers } of sent) {
      const host = new URL(url).origin;
      assert.ok(
        headers.Cookie === undefined ||
          headers.Cookie ===
            (host === A ? "sa=fake-cookie-of-a" : "sb=fake-cookie-of-b"),
        `${host} got ${headers.Cookie}`
      );
    }
  });
}

test("the file saved for two origins names the origin of each cookie", () => {
  const values = valuesIn(valuesOf(TWO)?.text ?? "{}");

  assert.deepEqual(values, {
    BASE_URL: A,
    BASE_URL_2: B,
    QADADDY_COOKIE: "sa=fake-cookie-of-a",
    QADADDY_COOKIE_2: "sb=fake-cookie-of-b",
  });
  assert.equal(valuesOf(TWO)?.name, "a.test.postman_environment.json");
  assert.equal(
    valuesOf({ ...TWO, origins: [B] })?.name,
    "b.test.postman_environment.json"
  );
});

test("a recording without a secret has no file of saved values", () => {
  const recording = {
    ...recordingOf([
      harEntry({ url: `${SITE}/api/open`, resourceType: "xhr" }),
    ]),
    origins: [SITE],
  };

  assert.equal(valuesOf(recording), null);
});

test("a recording opened from a cleaned file has no file of saved values: it holds only stand-ins", () => {
  for (const { recording } of CASES) {
    assert.equal(valuesOf({ ...recording, isCleaned: true }), null);
  }
});

test("a recorded value with quotes, a backtick, ${ and line ends is kept as it is in the file", () => {
  const marker = `a'b"c\`d\${e}\nf\u2028g\\h`;
  const recording = {
    ...recordingOf([
      harEntry({
        url: `${SITE}/api/me`,
        resourceType: "xhr",
        headers: { ...FROM_NETWORK, Cookie: `sid=${marker}` },
      }),
    ]),
    origins: [SITE],
  };
  chainOf(recording);

  assert.equal(
    valuesIn(valuesOf(recording)?.text ?? "{}").QADADDY_COOKIE,
    `sid=${marker}`
  );
});

/** The variables of the collection that have a value (each origin), and those that must get one from the environment (each secret). */
const boundIn = (
  recording: Recording
): { bases: Record<string, string>; secrets: string[] } => {
  const variables = listOf(
    get(parse(postmanOf(recording).text), "variable"),
    "the variables"
  ).map((one) => ({
    key: String(get(one, "key")),
    value: String(get(one, "value")),
  }));
  return {
    bases: Object.fromEntries(
      variables
        .filter(({ key }) => /^BASE_URL(?:_\d+)?$/u.test(key))
        .map(({ key, value }) => [key, value])
    ),
    secrets: variables
      .filter(({ key }) => key.startsWith("QADADDY_"))
      .map(({ key }) => key),
  };
};

// The collection leaves a step to A out (withReasons in postman.ts); the environment must be made from that same final plan.
const LEFT_OUT = [
  {
    why: "a POST to A whose body says it is JSON and is not (Codex P1 on PR 99)",
    first: harEntry({
      method: "POST",
      url: `${A}/api/log`,
      body: '{"a":1}\n{"b":2}',
      headers: { ...FROM_NETWORK, Cookie: "sa=fake-cookie-of-a" },
    }),
  },
  {
    why: "a call to A with double braces in the name of a header",
    first: harEntry({
      url: `${A}/api/named`,
      headers: {
        ...FROM_NETWORK,
        Cookie: "sa=fake-cookie-of-a",
        "X-{{QADADDY_PASSWORD}}": "1",
      },
    }),
  },
];

for (const { why, first } of LEFT_OUT) {
  const recording = {
    ...recordingOf([
      first,
      harEntry({
        url: `${B}/api/me`,
        second: 2,
        headers: { ...FROM_NETWORK, Cookie: "sb=fake-cookie-of-b" },
        response: { ok: true },
      }),
    ]),
    origins: [A, B],
  };

  test(`when the collection leaves out ${why}, the saved values give each origin and secret the name the collection gives it`, () => {
    const values = valuesIn(valuesOf(recording)?.text ?? "{}");
    const { bases, secrets } = boundIn(recording);

    assert.deepEqual(bases, { BASE_URL: B });
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(values).filter(([key]) => key.startsWith("BASE_URL"))
      ),
      bases
    );
    assert.deepEqual(
      Object.keys(values).filter((key) => key.startsWith("QADADDY_")),
      secrets
    );
    assert.equal(values.QADADDY_COOKIE, "sb=fake-cookie-of-b");
  });

  for (const tool of TOOLS) {
    test(`${tool}: when the collection leaves out ${why}, its run with the saved values sends B's call to B with B's cookie`, async () => {
      const { sent } = await ran(
        postmanOf(recording).text,
        tool,
        [{ status: 200, body: { ok: true } }],
        { set: valuesIn(valuesOf(recording)?.text ?? "{}") }
      );

      assert.deepEqual(
        sent.map(({ url, headers }) => [new URL(url).origin, headers.Cookie]),
        [[B, "sb=fake-cookie-of-b"]]
      );
    });
  }
}

test("a recording whose collection sends nothing has no file of saved values, and Save values is off", () => {
  const recording = {
    ...recordingOf([
      harEntry({
        method: "POST",
        url: `${A}/api/log`,
        body: '{"a":1}\n{"b":2}',
        headers: { ...FROM_NETWORK, Cookie: "sa=fake-cookie-of-a" },
      }),
    ]),
    origins: [A],
  };

  assert.throws(() => postmanOf(recording), /no requests to replay/u);
  assert.equal(valuesOf(recording), null);
});

// Postman and Bruno read {{name}} in a value of the environment as a variable, Bruno also one of the computer ({{process.env.GITHUB_TOKEN}}).
// A recorded value that could make one is left out of the file, so the site never gets a value of the runner (Codex P1 on PR 99).
const RUNNER = "{{process.env.GITHUB_TOKEN}}{{GITHUB_TOKEN}}";
const RUNNER_TOKEN = "fake-token-of-the-runner";
/** What the Bruno stand-in gives for a variable of the computer. */
const COMPUTER = "the-environment-of-the-computer";

const recordingWith = (value: string, where: string) => {
  const places: Record<string, Entry[]> = {
    cookie: [
      harEntry({
        url: `${SITE}/api/me`,
        resourceType: "xhr",
        headers: { ...FROM_NETWORK, Cookie: `sid=${value}` },
      }),
    ],
    password: [
      harEntry({
        method: "POST",
        url: `${SITE}/api/login`,
        body: { email: "someone@example.test", password: value },
        response: { ok: true },
      }),
      harEntry({ url: `${SITE}/api/me`, second: 1, response: { ok: true } }),
    ],
    token: [
      harEntry({
        url: `${SITE}/api/me`,
        headers: { ...FROM_NETWORK, Authorization: `Bearer ${value}` },
        response: { ok: true },
      }),
    ],
  };
  return { ...recordingOf(places[where] ?? []), origins: [SITE] };
};

for (const where of ["cookie", "password", "token"]) {
  const recording = recordingWith(RUNNER, where);

  test(`a recorded ${where} that holds double braces is left out of the saved values and named`, () => {
    const file = valuesOf(recording);

    assert.ok(file !== null, "the file is still saved, with the origins");
    assert.ok(!file.text.includes("{{"), file.text);
    assert.ok(!file.text.includes("GITHUB_TOKEN"), file.text);
    assert.equal(valuesIn(file.text).BASE_URL, SITE);
    assert.ok(file.leftOut.length > 0);
    assert.ok(file.leftOut.every((name) => name.startsWith("QADADDY_")));
  });

  for (const tool of TOOLS) {
    test(`${tool}: a run of the collection with the saved values never sends a value of the runner for a recorded ${where} in double braces, and stops at the value it lacks`, async () => {
      const { sent, failures } = await ran(
        postmanOf(recording).text,
        tool,
        [
          { status: 200, body: { ok: true } },
          { status: 200, body: { ok: true } },
        ],
        {
          set: {
            ...valuesIn(valuesOf(recording)?.text ?? "{}"),
            GITHUB_TOKEN: RUNNER_TOKEN,
          },
        }
      );

      const all = JSON.stringify(sent);
      assert.ok(!all.includes(RUNNER_TOKEN), all);
      assert.ok(!all.includes(COMPUTER), all);
      const [name] = valuesOf(recording)?.leftOut ?? [];
      assert.ok(
        failures.some((one) => one.includes(`Not sent: no value for ${name}.`)),
        failures.join("\n")
      );
    });
  }
}

test("a value with a brace at its start or end, or two in a row, is left out; one with a brace inside it stays", () => {
  for (const value of ["a}}b", "a{{b", "}ab", "ab{", "{ab", "ab}"]) {
    const file = valuesOf(recordingWith(value, "password"));

    assert.deepEqual(file?.leftOut, ["QADADDY_PASSWORD"], value);
    assert.equal(valuesIn(file?.text ?? "{}").QADADDY_PASSWORD, undefined);
  }
  const kept = valuesOf(recordingWith("a{b}c", "password"));

  assert.deepEqual(kept?.leftOut, []);
  assert.equal(valuesIn(kept?.text ?? "{}").QADADDY_PASSWORD, "a{b}c");
});
