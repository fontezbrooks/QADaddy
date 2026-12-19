// The records that a chain makes and leaves behind, by the numbers of their steps. The load test writes them in words, see k6.test.ts, and
// `qadaddy ci` says them of a workflow that runs each day. And the addresses of a browser test, which a workflow has to set.

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPlan } from "../lib/codegen.ts";
import { recordsOf } from "../lib/left-behind.ts";
import { browserTest, chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  API,
  SITE,
  at,
  click,
  open,
  recordingOf,
} from "./browser-recordings.ts";
import { ASSET, CHAIN, NOTE, ROOM } from "./clean-up-shared.ts";
import { harEntry } from "./helpers.ts";
import { call } from "./unique-shared.ts";

const countOf = (entries: Entry[]) => {
  const { steps, activeLinks } = chainOf({
    entries,
    origins: [],
    untickedLinks: [],
  });
  return recordsOf(steps, buildPlan(steps, activeLinks, true));
};
const makes = (second: number, path: string, id: string, status = 201): Entry =>
  call(second, "POST", path, { body: {}, status, response: { data: { id } } });

for (const [what, entries, made, left] of [
  ["only reads make nothing", [call(1, "GET", "/rooms")], [], []],
  [
    "each record of a chain without a DELETE stays",
    CHAIN.slice(0, 4),
    [2, 3],
    [2, 3],
  ],
  ["a record that a later step deletes does not stay", CHAIN, [2, 3], []],
  [
    "a refused DELETE leaves its record",
    [
      makes(1, "/rooms", ROOM),
      call(2, "DELETE", `/rooms/${ROOM}`, { status: 403 }),
    ],
    [1],
    [1],
  ],
  [
    "a step that adds to a record makes no new one",
    [makes(1, "/rooms", ROOM), makes(2, `/rooms/${ROOM}/assets`, ROOM)],
    [1],
    [1],
  ],
  [
    "an answer with 200 does not say that a record is new",
    [makes(1, "/rooms", NOTE, 200), makes(2, "/assets", ASSET)],
    [2],
    [2],
  ],
] satisfies [string, Entry[], number[], number[]][]) {
  test(`the records of a chain: ${what}`, () => {
    assert.deepEqual(countOf(entries), { made, left });
  });
}

test("a browser test names the addresses that it reads, the one of the page first", () => {
  const recording = recordingOf(
    [
      {
        ...harEntry({ method: "POST", url: `${API}/rooms` }),
        startedDateTime: at(5),
      },
    ],
    [open(1), click(4.9, "Create")]
  );

  assert.deepEqual(browserTest(recording).addresses, [
    { name: "BASE_URL", origin: SITE },
    { name: "BASE_URL_2", origin: API },
  ]);
});

test("without clicks there is no browser test, and so no address", () => {
  const recording = recordingOf([call(1, "GET", "/rooms")], []);

  assert.deepEqual(browserTest(recording).addresses, []);
});
