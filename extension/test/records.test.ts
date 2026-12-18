// The names of the variables for records that were there before the recording (lib/records.ts). What a browser test does with them is
// in browser-test-records.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { namedRecords } from "../lib/records.ts";
import type { Step } from "../lib/types.ts";
import { makeStep } from "./helpers.ts";

const ID = "e2fe888e-b0ad-48c1-b6a4-d3d28369bea6";
/** The name of the one record in `place`, when an answer of `steps` returned its id. */
const nameOf = (
  place: { id: string } | { address: string },
  steps: Step[] = []
): string =>
  namedRecords([place], { steps, isOld: (value) => value === ID, taken: [] })
    .map(({ name }) => name)
    .join(",");

const IN_ADDRESS: [what: string, address: string, name: string][] = [
  ["the folder before it", `/api/rooms/${ID}`, "QADADDY_ROOM_ID"],
  [
    'a folder that ends with "s" and is no plural',
    `/api/status/${ID}`,
    "QADADDY_STATUS_ID",
  ],
  [
    'the parameter that holds it, without its "Id"',
    `/api/search?roomId=${ID}`,
    "QADADDY_ROOM_ID",
  ],
  [
    'the folder before it, without its "_id"',
    `/api/room_id/${ID}`,
    "QADADDY_ROOM_ID",
  ],
];
for (const [what, address, name] of IN_ADDRESS) {
  test(`a record in an address is named after ${what}`, () => {
    assert.equal(nameOf({ address }), name);
  });
}

test("a record after a folder that says nothing is named after the answer that returned it", () => {
  const steps = [
    makeStep({
      url: "https://api.test/api/clocks",
      response: { data: [{ id: ID }] },
    }),
  ];

  assert.equal(nameOf({ address: `/api/v2/${ID}` }, steps), "QADADDY_CLOCK_ID");
});

test("a record from an answer that is a plain list of ids is named after the address of that answer", () => {
  const steps = [
    makeStep({ url: "https://api.test/api/rooms", response: [ID] }),
  ];

  assert.equal(nameOf({ id: ID }, steps), "QADADDY_ROOM_ID");
});

test('a record that no answer returned and no word stands before is a "record"', () => {
  const steps = [
    makeStep({
      url: "https://api.test/api/rooms",
      response: [{ id: "another-1234" }],
    }),
  ];

  assert.equal(nameOf({ address: `/api/${ID}` }, steps), "QADADDY_RECORD_ID");
});
