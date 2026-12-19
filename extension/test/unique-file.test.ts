// The ticks of the typed values in a saved file (lib/recording.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { addEvents } from "../lib/actions.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
  typedValues,
} from "../lib/recording.ts";
import type { Recording } from "../lib/types.ts";
import { click, password, recordingOf, save } from "./action-events.ts";
import { get, itemAt, parse, recordOf } from "./helpers.ts";
import {
  EVERYWHERE,
  LANGUAGES,
  MAIL,
  NAME,
  TYPED,
  call,
  typing,
} from "./unique-shared.ts";

/** Every output of a recording that follows the ticks. */
const outputsOf = (recording: Recording): string[] => {
  const { steps, activeLinks } = chainOf(recording);
  const typed = typedValues(recording);
  return [
    ...LANGUAGES.map((language) =>
      GENERATORS[language](steps, activeLinks, { typed })
    ),
    refusalTest(recording).text,
  ];
};
const SIGN_IN = call(0, "POST", "/session", {
  body: { email: "sam@example.com", password: "secret-1" },
  response: { accessToken: "token-abc123def456" },
});
/** The calls after the sign-in, with its token: so there is something for a refusal test. */
const SIGNED_IN = EVERYWHERE.map((entry) => ({
  ...entry,
  request: {
    ...entry.request,
    headers: [
      ...(entry.request.headers ?? []),
      { name: "Authorization", value: "Bearer token-abc123def456" },
    ],
  },
}));
const ticked = (...uniqueValues: string[]): Recording =>
  recordingOf([SIGN_IN, ...SIGNED_IN], {
    actions: addEvents(
      [],
      [...typing(...TYPED, "secret-1"), password(0.5), click(0.6, "Create")]
    ),
    uniqueValues,
  });
const fieldOf = (text: string): Record<string, unknown> =>
  recordOf(get(parse(text), "log", "_QADaddy"), "the field of QADaddy");
/** The saved file with something else in the place of the ticks. */
const withTicks = (uniqueValues: unknown): string => {
  const { log } = JSON.parse(save(ticked()).text);
  return JSON.stringify({
    log: { ...log, _QADaddy: { ...log._QADaddy, uniqueValues } },
  });
};

test("the ticks come back from the file, and every script is the same as before", () => {
  for (const redact of [true, false]) {
    const recording = ticked(NAME, MAIL);
    const { text, isSameScript } = save(recording, { redact });
    const opened = fromHar(text);

    assert.deepEqual(opened.uniqueValues, [NAME, MAIL]);
    assert.ok(isSameScript);
    assert.deepEqual(outputsOf(opened), outputsOf(recording));
    for (const output of outputsOf(opened)) {
      assert.ok(output.includes("ENDING"));
    }
  }
});

test("nothing ticked leaves nothing in the file, and an older QADaddy opens one with ticks: its version is the same", () => {
  assert.ok(!Object.hasOwn(fieldOf(save(ticked()).text), "uniqueValues"));
  assert.ok(
    !Object.hasOwn(fieldOf(save(ticked("nowhere")).text), "uniqueValues")
  );
  assert.deepEqual(
    { ...fieldOf(save(ticked(NAME)).text), uniqueValues: undefined },
    { ...fieldOf(save(ticked()).text), uniqueValues: undefined }
  );
  assert.equal(fieldOf(save(ticked(NAME)).text).version, 1);
});

test("only a tick for a value that the file offers is saved: no secret, and nothing of a removed step", () => {
  const { text } = save(ticked("secret-1", "token-abc123def456", NAME));

  assert.deepEqual(fieldOf(text).uniqueValues, [NAME]);
  assert.doesNotMatch(text, /secret-1|token-abc123def456/u);

  const rest = { ...ticked(NAME, MAIL), entries: [SIGN_IN] };
  assert.ok(!Object.hasOwn(fieldOf(save(rest).text), "uniqueValues"));
});

test("a wrong or an unknown tick in a file changes nothing and stops nothing", () => {
  const without = outputsOf(fromHar(save(ticked()).text));
  for (const wrong of [
    "Board room",
    7,
    null,
    {},
    [7, null, {}, ["Board room"]],
    ["nowhere", "", "secret-1", "12"],
  ]) {
    assert.deepEqual(
      outputsOf(fromHar(withTicks(wrong))),
      without,
      JSON.stringify(wrong)
    );
  }
  assert.notDeepEqual(outputsOf(fromHar(withTicks([NAME]))), without);
});

test("the browser test is the same with ticks: it sends and looks for what was recorded", () => {
  const recording = ticked(NAME);

  assert.equal(
    browserTest(recording).text,
    browserTest({ ...recording, uniqueValues: [] }).text
  );
});

test("the typed values are listed in the order in which they are sent, with what is ticked", () => {
  const found = typedValues(ticked(MAIL));

  assert.deepEqual(
    found.map(({ value }) => value),
    [NAME, ...TYPED.filter((value) => value !== NAME)]
  );
  assert.deepEqual(
    found.filter(({ isTicked }) => isTicked).map(({ value }) => value),
    [MAIL]
  );
  assert.ok(itemAt(found, 0).places.length > 1);
});
