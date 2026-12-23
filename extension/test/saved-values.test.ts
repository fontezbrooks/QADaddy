// With Redact secrets on no cookie value is in a script, the collection or the OpenAPI draft. The value the browser sent goes into the file of
// saved values (lib/saved-values.ts), which the scripts read by themselves and Postman, newman and Bruno import. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GENERATORS,
  chainOf,
  openApiOf,
  postmanOf,
  refusalTest,
  valuesOf,
} from "../lib/recording.ts";
import { get, harEntry, itemAt, listOf, parse } from "./helpers.ts";
import { FROM_NETWORK } from "./openapi-shared.ts";
import { ran } from "./postman-shared.ts";
import { TOOLS } from "./postman-stand-in.ts";
import { recordingOf } from "./redact-shared.ts";
import { CASES, SITE } from "./session-shared.ts";
import { answer, play } from "./stand-in.ts";

const FILE = "qadaddy.postman_environment.json";

/** The values of the file as key and value. */
const valuesIn = (text: string): Record<string, unknown> =>
  Object.fromEntries(
    listOf(get(parse(text), "values"), "the values").map((one) => [
      get(one, "key"),
      get(one, "value"),
    ])
  );

for (const { what, name, value, recording } of CASES) {
  const { steps, activeLinks } = chainOf(recording);

  test(`when ${what}, with Redact secrets on no output holds the cookie, and each script reads it from ${FILE}`, () => {
    const scripts = Object.entries(GENERATORS).map(
      ([language, generate]): [string, string] => [
        language,
        generate(steps, activeLinks, { redact: true, readsValues: true }),
      ]
    );
    const outputs: [string, string][] = [
      ...scripts,
      ["refusals", refusalTest(recording, { readsValues: true }).text],
      ["collection", postmanOf(recording).text],
      ["draft", openApiOf([recording]).text],
    ];

    for (const [output, text] of outputs) {
      assert.ok(!text.includes(value), output);
    }
    for (const [language, text] of scripts) {
      assert.ok(text.includes(FILE), language);
      assert.ok(text.includes("QADADDY_COOKIE"), language);
    }
  });

  test(`when ${what}, the file of saved values holds the session the browser sent, as a secret of a Postman environment`, () => {
    const file = valuesOf(recording);

    assert.equal(file?.name, FILE);
    const { values } = { values: get(parse(file?.text ?? "{}"), "values") };
    assert.deepEqual(values, [
      {
        key: "QADADDY_COOKIE",
        value: `${name}=${value}`,
        type: "secret",
        enabled: true,
      },
    ]);
  });

  for (const tool of TOOLS) {
    test(`when ${what}, ${tool} runs the collection with the saved values as its environment and sends that session`, async () => {
      const set = Object.fromEntries(
        Object.entries(valuesIn(valuesOf(recording)?.text ?? "{}")).map(
          ([key, saved]) => [String(key), String(saved)]
        )
      );

      const { sent, failures } = await ran(
        postmanOf(recording).text,
        tool,
        [
          { status: 200, body: { ok: true } },
          { status: 200, body: { ok: true } },
        ],
        { set }
      );

      assert.deepEqual(failures, []);
      assert.deepEqual(
        sent.map(({ headers }) => headers.Cookie),
        [`${name}=${value}`, `${name}=${value}`]
      );
    });
  }
}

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

test("a recorded value with quotes, a backtick, ${ and line ends stays in the file and never in a script", () => {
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
  const { steps, activeLinks } = chainOf(recording);

  assert.equal(
    valuesIn(valuesOf(recording)?.text ?? "{}").QADADDY_COOKIE,
    `sid=${marker}`
  );
  for (const generate of Object.values(GENERATORS)) {
    const script = generate(steps, activeLinks, {
      redact: true,
      readsValues: true,
    });
    assert.ok(!script.includes(`d\${e}`));
    assert.ok(!script.includes("\u2028"));
  }
});

for (const { what, name, value, recording } of CASES) {
  test(`when ${what}, the Playwright test with Redact secrets on reads the session from the file beside it`, async () => {
    const { steps, activeLinks } = chainOf(recording);
    const text = GENERATORS.playwright(steps, activeLinks, {
      redact: true,
      readsValues: true,
    });

    const { sent, error } = await play(text, {
      reply: () => answer(200, { ok: true }),
      beside: { [FILE]: valuesOf(recording)?.text ?? "" },
    });

    assert.equal(error, null);
    assert.deepEqual(
      sent.map(({ headers }) => headers.Cookie),
      [`${name}=${value}`, `${name}=${value}`]
    );
  });
}

test("a Playwright test with Redact secrets on and no file stops before it sends anything, and names the file", async () => {
  const { steps, activeLinks } = chainOf(itemAt(CASES, 2).recording);

  const { sent, error } = await play(
    GENERATORS.playwright(steps, activeLinks, {
      redact: true,
      readsValues: true,
    }),
    { reply: () => answer(200, { ok: true }) }
  );

  assert.deepEqual(sent, []);
  assert.ok(String(error).includes(FILE));
});
