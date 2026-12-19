// The comparison of two answers finds what the generated test finds, and what is new. The text of the generated helper is run next to it.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { FIELD_CHANGES } from "../../extension/lib/fields.ts";
import type { Json, Shape } from "../../extension/lib/types.ts";
import { changedFields, newFields, pathText } from "../differences.ts";
import type { Difference } from "../differences.ts";

const folder = mkdtempSync(path.join(tmpdir(), "qadaddy-differences-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const helper = path.join(folder, "helper.mts");
writeFileSync(
  helper,
  FIELD_CHANGES.join("\n").replace("function ", "export function ")
);
const {
  fieldChanges,
}: {
  fieldChanges: (found: unknown[], shape: Shape, path: string) => string[];
} = await import(pathToFileURL(helper).href);

/** A difference in the words of the generated test. */
const inItsWords = ({
  path: place,
  kind,
  now,
  recorded,
}: Difference): string => {
  const name = place.length === 0 ? "the response" : pathText(place);
  return kind === "missing"
    ? `${name} is missing`
    : `${name} is ${now}, recorded as ${recorded}`;
};

const CASES: [what: string, now: Json, shape: Shape][] = [
  ["the same", { a: 1 }, { a: "number" }],
  ["a field that is gone", { b: 1 }, { a: "number", b: "number" }],
  ["another type", { a: "1" }, { a: "number" }],
  ["null in place of a text", { a: null }, { a: "string" }],
  ["any", { a: null }, { a: "any" }],
  ["a whole answer that is no JSON", null, { a: "string" }],
  ["a list in place of an object", [], { a: "string" }],
  [
    "a list whose items lack a field",
    { l: [{ a: 1 }, { a: 2 }] },
    { l: [{ a: "number", b: "string" }] },
  ],
  [
    "a list in which one item has the field",
    { l: [{ a: 1 }, { a: 2, b: "x" }] },
    { l: [{ a: "number", b: "string" }] },
  ],
  ["a list with two wrong types", { l: [1, "a"] }, { l: ["boolean"] }],
  ["an empty list", { l: [] }, { l: [{ a: "number" }] }],
  ["a list that was empty", { l: [1] }, { l: [] }],
  ["an object where PHP wrote a list", { l: {} }, { l: [] }],
  ["a lookup", { l: { x: 1 } }, { l: "object" }],
  ["lists in lists", [[1], ["a"]], [["string"]]],
  ["deep", { a: { b: { c: [] } } }, { a: { b: { c: "string", d: "number" } } }],
];
for (const [what, now, shape] of CASES) {
  test(`the fields that changed are those that the test names: ${what}`, () => {
    assert.deepEqual(
      changedFields([now], shape).map(inItsWords),
      fieldChanges([now], shape, "")
    );
  });
}

test("a field that the recording does not have is new, at any depth, and an id as a name is not", () => {
  const recorded = { a: 1, l: [{ id: 1 }], deep: { x: 1 }, none: [] };
  const now = {
    a: 1,
    b: 2,
    l: [{ id: 1 }, { id: 2, extra: { more: 1 } }],
    deep: { x: 1, y: null },
    none: [{ z: 1 }],
    "11111111-1111-4111-8111-111111111111": 1,
  };

  assert.deepEqual(
    newFields([now], [recorded]).map(({ path: place }) => pathText(place)),
    ["b", "l[].extra", "deep.y"]
  );
});
