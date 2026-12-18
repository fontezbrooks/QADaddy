// Reading what Chrome or another tool wrote of a call (lib/har.ts), where it is broken or where something is missing in it. The usual
// cases are in correlate.test.ts, real-site.test.ts and left-out.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { addEntry, endOf, entryToStep, isApiEntry } from "../lib/har.ts";
import type { Entry, EntryResponse } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";

const API = "https://api.test";
const START = Date.UTC(2026, 11, 14, 18);
const ANSWER = btoa('{"id":1}'); // eyJpZCI6MX0=

const answerIn = (text: string) =>
  entryToStep(harEntry({ url: API, text, encoding: "base64" })).responseBody;

test("an answer in base64 is read also without the signs that fill it up at its end", () => {
  assert.equal(answerIn(ANSWER.replace("=", "")), '{"id":1}');
});

for (const [what, text] of Object.entries({
  "a sign that is not in the alphabet": `${ANSWER}*`,
  "one letter too many": `${ANSWER.replace("=", "")}AA`,
})) {
  test(`an answer in base64 with ${what} cannot be read, so the step has no answer`, () => {
    assert.equal(answerIn(text), null);
  });
}

for (const [what, value] of Object.entries({
  "a number": 5,
  "an object without a request": {},
  "a request without an address": { request: { method: "GET" } },
})) {
  test(`${what} is no entry, and asking for its step says so`, () => {
    assert.throws(() => entryToStep(value), {
      message: "This is not an entry of a HAR file.",
    });
  });
}

test("an entry that says neither what kind of call it was nor of what type its answer is, is no API call", () => {
  assert.equal(
    isApiEntry({
      request: { method: "GET", url: API },
      response: { status: 200, content: {} },
    }),
    false
  );
});

test("a call of which no duration is known ended when it started", () => {
  const { time, ...entry } = harEntry({ url: API });

  assert.equal(endOf(entry), START);
});

// ---------- the copy of a call that a service worker sent ----------

/** An entry without a duration and without a text in its answer. */
const bare = (afterMs: number, response: EntryResponse): Entry => ({
  request: { method: "GET", url: API },
  startedDateTime: new Date(START + afterMs).toISOString(),
  response,
});
const mergedAfter = (afterMs: number): boolean =>
  addEntry(
    [bare(0, { _fetchedViaServiceWorker: true, content: {} })],
    bare(afterMs, { content: {} })
  ).length === 1;

test("the copy of a call is found up to 2 ms after the end of the call, when neither has a duration or a text", () => {
  assert.equal(mergedAfter(2), true);
});

test("a like call 3 ms after the end of another one is a call of its own", () => {
  assert.equal(mergedAfter(3), false);
});

// ---------- a form that is listed and not written out ----------

const formBody = (postData: NonNullable<Entry["request"]["postData"]>) =>
  entryToStep({ request: { method: "POST", url: API, postData } }).body;

test("a listed field without a name or without a value stands in the body with that part empty", () => {
  assert.equal(
    formBody({
      mimeType: "application/x-www-form-urlencoded",
      params: [{ name: "user" }, { value: "sam" }],
    }),
    "user=&=sam"
  );
});

test("listed fields of which nobody says that they are a form are no body", () => {
  assert.equal(formBody({ params: [{ name: "user", value: "sam" }] }), null);
});
