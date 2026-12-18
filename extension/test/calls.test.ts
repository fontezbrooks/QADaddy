// How calls with one name are told apart (lib/calls.ts). What the browser test writes from that is in browser-test-records.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { comparedCalls } from "../lib/calls.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import { makeStep } from "./helpers.ts";

const API = "https://api.test";
const ask = (variables: unknown): Step =>
  makeStep({
    method: "POST",
    url: `${API}/graphql`,
    body: { operationName: "Cards", variables },
  });
/** How the call at `index` is told from the one after it. */
const toldApart = (steps: Step[], index = 0) =>
  comparedCalls(steps, correlate(steps).links).toldApart(index, [index + 1]);

// The place up to which a list was read is another one in each run.
for (const name of ["cursor", "endCursor", "cursorId", "after", "before"]) {
  test(`two calls that differ in "${name}" only are not told apart by it: it is a place in a list`, () => {
    const { like, mixed } = toldApart([
      ask({ page: { [name]: "abc" } }),
      ask({ page: { [name]: "def" } }),
    ]);

    assert.deepEqual([like, mixed], [{}, [1]]);
  });
}

for (const name of ["course", "hereafter", "beforehand"]) {
  test(`two calls that differ in "${name}" are told apart by it: it only looks like a place in a list`, () => {
    const { like, mixed } = toldApart([
      ask({ page: { [name]: "abc" } }),
      ask({ page: { [name]: "def" } }),
    ]);

    assert.deepEqual(
      [like, mixed],
      [{ [`variables.page.${name}`]: "abc" }, []]
    );
  });
}

test("two calls are told apart by a plain word rather than by an id that an answer returned", () => {
  const [room, other] = ["room-4f9a2c7e11", "room-0b1c2d3e44"];
  const steps = [
    makeStep({ url: `${API}/rooms`, response: [room, other] }),
    ask({ room, kind: "list" }),
    ask({ room: other, kind: "count" }),
  ];

  assert.deepEqual(toldApart(steps, 1).like, { "variables.kind": "list" });
});

test("two calls are told apart by a short text rather than by a long one", () => {
  const steps = [
    ask({ note: "one ".repeat(20), kind: "list" }),
    ask({ note: "two ".repeat(20), kind: "count" }),
  ];

  assert.deepEqual(toldApart(steps).like, { "variables.kind": "list" });
});
