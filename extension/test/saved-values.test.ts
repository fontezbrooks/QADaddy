// No script, collection or OpenAPI draft of the panel gives the collection for Postman and Bruno a found secret: it names a variable without a
// value. Save values gives those values in a Postman environment (lib/saved-values.ts), named like the collection, with the origin of each
// address beside them, so that a cookie goes only to the origin it was recorded from. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { chainOf, fileName, postmanOf, valuesOf } from "../lib/recording.ts";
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
