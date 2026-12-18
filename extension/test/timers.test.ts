// Which calls a timer of the page made (lib/timers.ts). What the browser test does with that is in browser-test.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { timerCalls } from "../lib/timers.ts";
import type { Entry } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";

/** Equal calls, sent this many ms after the start of the recording. */
const callsAt = (...times: number[]): Entry[] =>
  times.map((time) => ({
    ...harEntry({ url: "https://api.test/unread" }),
    startedDateTime: new Date(Date.UTC(2026, 11, 14, 18) + time).toISOString(),
  }));
/** Which of three equal calls at this distance come from a timer, when the last one was sent right after a click. */
const byTimer = (distance: number): number[] => [
  ...timerCalls(
    callsAt(0, distance, 2 * distance),
    new Set([2]),
    () => "GET /unread"
  ),
];

test("equal calls that follow each other after more than a second come from a timer", () => {
  assert.deepEqual(byTimer(1001), [2]);
});

test("equal calls that follow each other after a second or less come from no timer: a page can send two at once", () => {
  assert.deepEqual(byTimer(1000), []);
});
