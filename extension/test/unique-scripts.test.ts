// What a script makes of a ticked value (lib/endings.ts and the generators). The scripts are run in unique-scripts.e2e.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { withEnding } from "../lib/endings.ts";
import type { Ended } from "../lib/types.ts";
import { click, fill } from "./action-events.ts";
import {
  EVERYWHERE,
  LANGUAGES,
  NAME,
  TYPED,
  call,
  scriptOf,
  typing,
} from "./unique-shared.ts";

/** A text with the ending in it, when `E` is the ending. */
const ended = (text: string, ...values: (string | Ended)[]): string =>
  withEnding(
    text,
    values.map((value) => (typeof value === "string" ? { value } : value))
  )
    .map((piece) => (typeof piece === "string" ? piece : "E"))
    .join("");
const word = (value: string): Ended => ({ value, inside: "word" });

// ---------- where the ending goes ----------

test("the ending stands behind the value with a space, and with a hyphen behind a value that can be a part of a link", () => {
  assert.deepEqual(
    [
      "Boardroom",
      "Board room",
      "Room (2nd)",
      "board-room",
      "lobby",
      "会議室",
    ].map((value) => ended(value, value)),
    [
      "Boardroom E",
      "Board room E",
      "Room (2nd) E",
      "board-room-E",
      "lobby-E",
      "会議室-E",
    ]
  );
});

test("a value that ends with a space or a line end gets no second space", () => {
  assert.equal(ended("Board room\n", "Board room\n"), "Board room\nE");
});

test("in an email the ending goes before the @, so it stays an email and goes to the same mailbox", () => {
  assert.equal(
    ended("jane@example.com", "jane@example.com"),
    "jane+E@example.com"
  );
  assert.equal(
    ended("jane+work@example.com", "jane+work@example.com"),
    "jane+work-E@example.com"
  );
});

test("in a longer text each value gets the ending where it stands, the longest one first", () => {
  assert.equal(
    ended(
      "Boardroom North, Boardroom and jane@example.com (Boardroom)",
      word("Boardroom"),
      word("Boardroom North"),
      word("jane@example.com")
    ),
    "Boardroom North E, Boardroom E and jane+E@example.com (Boardroom E)"
  );
});

test("in a JSON text inside of a JSON text the value is found with its quotes escaped", () => {
  const value = 'The "big" room';

  assert.equal(
    ended(JSON.stringify({ name: value }), word(value)),
    String.raw`{"name":"The \"big\" room E"}`
  );
});

// ---------- the scripts ----------

for (const language of LANGUAGES) {
  test(`${language}: nothing ticked gives the same text as before`, () => {
    const events = typing(...TYPED);
    for (const redact of [true, false]) {
      const before = scriptOf(language, EVERYWHERE, [], [], { redact });

      assert.equal(
        scriptOf(language, EVERYWHERE, events, [], { redact }),
        before
      );
      assert.equal(
        scriptOf(language, EVERYWHERE, events, ["nowhere", "12"], { redact }),
        before
      );
      assert.ok(!before.includes("ENDING"));
    }
  });

  test(`${language}: the recorded value is nowhere without the ending, also not in a title or a comment`, () => {
    const script = scriptOf(language, EVERYWHERE, typing(NAME), [NAME]);
    const alone = script
      .split("\n")
      .filter((line) =>
        /Board(?: |%20|\+)room(?!(?: |%20)(?:\$\{ENDING\}|\{ENDING\}))/u.test(
          line
        )
      );

    assert.deepEqual(alone, []);
    assert.ok(script.includes("ENDING"));
  });

  test(`${language}: one run makes one ending and prints it once, before the first call`, () => {
    const script = scriptOf(language, EVERYWHERE, typing(...TYPED), TYPED);

    assert.equal(script.match(/ENDING ?= ?/gu)?.length, 1);
    assert.equal(script.match(/This run marks its test data/gu)?.length, 1);
    assert.ok(
      script.indexOf("This run marks") < script.indexOf("/free?name="),
      "before the first call"
    );
  });

  test(`${language}: only the ticked value changes`, () => {
    const entries = [
      call(1, "POST", "/rooms", { body: { a: "One", b: "Two" } }),
    ];
    const script = scriptOf(language, entries, typing("One", "Two"), ["Two"]);

    assert.match(script, /Two \$\{ENDING\}/u);
    assert.doesNotMatch(script, /One \$\{ENDING\}/u);
  });
}

test("the failure message of a script keeps the query, because an ending is no secret", () => {
  const script = scriptOf("typescript", EVERYWHERE, typing(NAME), [NAME]);

  assert.match(script, /\$\{method\} \$\{url\} failed/u);
});

test("the Playwright test does not look for a field that is named as the value, and still looks for the others", () => {
  const entries = [
    call(1, "POST", "/rooms", {
      body: { name: "Boardroom" },
      response: {
        rooms: { Boardroom: { seats: 4 }, count: 1 },
        name: "Boardroom",
      },
    }),
  ];
  const events = [fill(0, "Name", "Boardroom"), click(0.5, "Create")];
  const shapeOf = (ticked: string[]): string | undefined =>
    /fieldChanges\(\[body\], (?<shape>.*), ""\)/u.exec(
      scriptOf("playwright", entries, events, ticked)
    )?.[1];

  assert.equal(
    shapeOf([]),
    '{"rooms":{"Boardroom":{"seats":"number"},"count":"number"},"name":"string"}'
  );
  assert.equal(
    shapeOf(["Boardroom"]),
    '{"rooms":{"count":"number"},"name":"string"}'
  );
});
