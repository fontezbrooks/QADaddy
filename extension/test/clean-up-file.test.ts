// The clean-up marks in a saved file (lib/recording.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanUps, fromHar } from "../lib/recording.ts";
import type { Recording } from "../lib/types.ts";
import { recordingOf, save } from "./action-events.ts";
import { CHAIN, OLD, TOKEN } from "./clean-up-shared.ts";
import { get, parse, recordOf } from "./helpers.ts";
import { call } from "./unique-shared.ts";

const MARKS = ["4:DELETE", "5:DELETE"];
const marked = (cleanUp: string[], more: Partial<Recording> = {}): Recording =>
  recordingOf(CHAIN, { cleanUp, ...more });
const fieldOf = (text: string): Record<string, unknown> =>
  recordOf(get(parse(text), "log", "_QADaddy"), "the field of QADaddy");
/** The saved file with something else in the place of the marks. */
const withMarks = (cleanUp: unknown): string => {
  const { log } = JSON.parse(save(marked([])).text);
  return JSON.stringify({
    log: { ...log, _QADaddy: { ...log._QADaddy, cleanUp } },
  });
};
const usedIn = (recording: Recording): number[] =>
  cleanUps(recording)
    .filter(({ isUsed }) => isUsed)
    .map(({ index }) => index + 1);

test("the marks come back from the file and take effect again, with and without the secrets", () => {
  for (const redact of [true, false]) {
    const saved = save(marked(MARKS), { redact });
    const opened = fromHar(saved.text);
    assert.deepEqual(opened.cleanUp, MARKS);
    assert.deepEqual(usedIn(opened), [5, 6]);
    assert.equal(save(opened, { redact }).text, saved.text);
  }
});

test("a recording without a mark gives the file of before, and a file without one has no mark", () => {
  const { text } = save(marked([]));
  assert.equal("cleanUp" in fieldOf(text), false);
  assert.deepEqual(fromHar(text).cleanUp, []);
});

test("an older QADaddy still opens a file with a mark: the version of the file is the same", () => {
  assert.equal(fieldOf(save(marked(MARKS)).text).version, 1);
});

test("only marks of calls that the file has are written", () => {
  const wrong = ["0:DELETE", "99:DELETE", `5:${TOKEN}`, "5", ""];
  assert.deepEqual(
    fieldOf(save(marked([...wrong, ...MARKS])).text).cleanUp,
    MARKS
  );
  assert.equal("cleanUp" in fieldOf(save(marked(wrong)).text), false);
});

test("a mark without effect is kept in the file: the link can be ticked again", () => {
  const recording = marked(MARKS, { untickedLinks: ["5:path:2"] });
  const opened = fromHar(save(recording).text);
  assert.deepEqual(opened.cleanUp, MARKS);
  assert.deepEqual(usedIn(opened), []);
});

test("a wrong mark in a file is ignored, whatever it is", () => {
  const wrong: unknown[] = [
    ["1:DELETE"],
    ["99:DELETE"],
    ["-1:DELETE"],
    ["5:delete"],
    ["__proto__"],
    [5, null, { index: 5 }],
    "5:DELETE",
    { 5: "DELETE" },
    null,
    7,
  ];
  for (const marks of wrong) {
    assert.deepEqual(usedIn(fromHar(withMarks(marks))), [], String(marks));
  }
});

test("a mark that was put on a DELETE of an old record by hand has no effect", () => {
  const recording = recordingOf(
    [...CHAIN, call(7, "DELETE", `/rooms/${OLD}`)],
    { cleanUp: ["6:DELETE"] }
  );
  assert.deepEqual(usedIn(recording), []);
  assert.deepEqual(usedIn(fromHar(save(recording).text)), []);
});

test("the addresses to keep decide which calls there are, and so which marks", () => {
  const recording = marked(MARKS, { origins: ["https://other.example.com"] });
  assert.deepEqual(cleanUps(recording), []);
});
