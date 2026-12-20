// The kinds and names of the values that were seen at one place. No value may be in it, and a key that is a value is one too.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fieldNamesOf, isValueName, schemaOf } from "../lib/openapi-schema.ts";
import type { Json } from "../lib/types.ts";
import { parse } from "./helpers.ts";

const UUID = "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69";
const STRING = { type: "string" };
const NUMBER = { type: "number" };

// ---------- kinds ----------

test("a value is told by its kind only", () => {
  assert.deepEqual(
    ["marker", 4711, true, null].map((value) => schemaOf([value])),
    [STRING, NUMBER, { type: "boolean" }, { type: "null" }]
  );
});

test("a field that was null and a text is both, in the same order whichever came first", () => {
  const both = { type: ["null", "string"] };

  assert.deepEqual(schemaOf([null, "a"]), both);
  assert.deepEqual(schemaOf(["a", null, "b"]), both);
});

// ---------- objects ----------

test("a field is required only when it was in every object seen at that place", () => {
  assert.deepEqual(
    schemaOf([
      { name: "a", id: 1 },
      { id: 2, seats: null },
    ]),
    {
      type: "object",
      properties: { id: NUMBER, name: STRING, seats: { type: "null" } },
      required: ["id"],
    }
  );
});

test("objects that share no field require none, and one without fields is just an object", () => {
  assert.deepEqual(schemaOf([{ a: 1 }, {}]), {
    type: "object",
    properties: { a: NUMBER },
  });
  assert.deepEqual(schemaOf([{}]), { type: "object" });
});

test("what was null once does not make the fields of the objects optional", () => {
  assert.deepEqual(schemaOf([null, { id: 1 }]), {
    type: ["null", "object"],
    properties: { id: NUMBER },
    required: ["id"],
  });
});

test("fields stand in the order of their names, whatever the order of the answer", () => {
  assert.equal(
    JSON.stringify(schemaOf([{ b: 1, a: 2, B: 3 }])),
    JSON.stringify(schemaOf([{ B: 1, a: 2, b: 3 }]))
  );
});

// ---------- lists ----------

test("a list has the kinds of all its items, and an empty one says nothing about them", () => {
  assert.deepEqual(schemaOf([[], ["a"], [1, { id: 1 }, {}]]), {
    type: "array",
    items: {
      type: ["number", "object", "string"],
      properties: { id: NUMBER },
    },
  });
  assert.deepEqual(schemaOf([[]]), { type: "array" });
});

test("a list at a place where an object was too keeps both", () => {
  assert.deepEqual(schemaOf([[1], { id: "a" }]), {
    type: ["array", "object"],
    items: NUMBER,
    properties: { id: STRING },
    required: ["id"],
  });
});

// ---------- keys that are values ----------

for (const [what, key] of [
  ["a UUID", UUID],
  ["a number", "42"],
  ["an opaque id", "cm4x8k2p90001"],
  ["an email address", "anna@example.com"],
  ["a date", "2026-12-20"],
  ["a slash", "a/b"],
  ["a tilde", "a~b"],
  ["quotes", 'a"b'],
  ["U+2028", "a\u2028b"],
  ["an empty name", ""],
  ["the stand-in of a secret", "qadaddy-redacted-1"],
  ["the stand-in of a short secret", "(redacted 1)"],
] as const) {
  test(`an object with a key that is ${what} has no keys in the file, only what stands under them`, () => {
    const schema = schemaOf([
      { [key]: { id: 1 }, other: { id: 2, name: "x" } },
    ]);

    assert.deepEqual(schema, {
      type: "object",
      additionalProperties: {
        type: "object",
        properties: { id: NUMBER, name: STRING },
        required: ["id"],
      },
    });
  });
}

test("one object that is keyed by ids makes a map of all at that place, also those with plain keys", () => {
  assert.deepEqual(schemaOf([{ anna: 1 }, { 42: "x" }]), {
    type: "object",
    additionalProperties: { type: ["number", "string"] },
  });
});

test("records under the names of people are a map: each has the same fields, and one name is no ordinary word", () => {
  assert.deepEqual(
    schemaOf([
      { anna: { role: "a" }, mark: { role: "b" }, zoe: { role: "c" } },
    ]),
    {
      type: "object",
      additionalProperties: {
        type: "object",
        properties: { role: STRING },
        required: ["role"],
      },
    }
  );
});

test("a record under its own name is a map too", () => {
  assert.deepEqual(schemaOf([{ oak: { name: "oak", seats: 4 } }]), {
    type: "object",
    additionalProperties: {
      type: "object",
      properties: { name: STRING, seats: NUMBER },
      required: ["name", "seats"],
    },
  });
});

test("two addresses under ordinary names stay fields", () => {
  const address = { city: "x" };

  assert.deepEqual(
    Object.keys(
      schemaOf([{ billing: address, shipping: address }]).properties ?? {}
    ),
    ["billing", "shipping"]
  );
});

test("__proto__ and the names of an object's own functions are names like any other", () => {
  const value: Json = JSON.parse(
    '{"__proto__":{"a":1},"constructor":1,"toString":"x"}'
  );

  const text = JSON.stringify(schemaOf([value]));

  assert.deepEqual(
    parse(text),
    parse(
      '{"type":"object","properties":{"__proto__":{"type":"object","properties":{"a":{"type":"number"}},"required":["a"]},"constructor":{"type":"number"},"toString":{"type":"string"}},"required":["__proto__","constructor","toString"]}'
    )
  );
  assert.deepEqual(schemaOf([{ id: 1 }, value]).required, undefined);
});

// ---------- depth ----------

const nested = (depth: number): Json =>
  JSON.parse(`${'{"in":'.repeat(depth)}"x"${"}".repeat(depth)}`);
const levelsOf = (value: Json): number =>
  JSON.stringify(schemaOf([value])).split('"in":').length - 1;

test("what lies deeper than 20 levels is anything", () => {
  assert.equal(levelsOf(nested(20)), 20);
  assert.equal(levelsOf(nested(500)), 20);
  assert.match(JSON.stringify(schemaOf([nested(500)])), /"in":\{\}/u);
});

// ---------- names ----------

test("the names of a query and a form are told apart from values, also in brackets and with dots", () => {
  for (const name of ["page", "filter[name]", "user.name", "tags[]", "_csrf"]) {
    assert.equal(isValueName(name), false, name);
  }
  for (const name of [UUID, "filter[42]", "a b", "", "1700000000000", "[]"]) {
    assert.equal(isValueName(name), true, name);
  }
});

test("a form with names in brackets keeps its fields", () => {
  assert.deepEqual(schemaOf([{ "room[name]": "x" }], isValueName), {
    type: "object",
    properties: { "room[name]": STRING },
    required: ["room[name]"],
  });
});

test("the names of fields are those that the schema shows, so none of a map", () => {
  const names = fieldNamesOf([
    { data: [{ doctorId: 1 }], byId: { [UUID]: { nurse: 1 }, zoe: { a: 1 } } },
  ]);

  assert.deepEqual([...names].toSorted(), [
    "a",
    "byId",
    "data",
    "doctorId",
    "nurse",
  ]);
});
