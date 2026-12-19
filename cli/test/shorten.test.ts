// A long answer becomes short, and says where something is left out.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Json } from "../../extension/lib/types.ts";
import { get, parse } from "../../extension/test/helpers.ts";
import { clip, firstDifference, shortenJson, shortenText } from "../shorten.ts";

test("an answer that fits stays as it is", () => {
  const value = { a: [1, 2, { b: null }], c: "x" };

  assert.equal(shortenJson(value, 1000), JSON.stringify(value, null, 2));
  assert.equal(shortenText("abc", 3), "abc");
  assert.equal(clip("abc", 3), "abc");
});

test("lists, objects and texts are cut until it fits, and each says how much is missing", () => {
  const value = {
    list: Array.from({ length: 1200 }, (_, index) => index),
    object: Object.fromEntries(
      Array.from({ length: 90 }, (_, index) => [`f${index}`, index])
    ),
    text: "x".repeat(5000),
  };

  const short = shortenJson(value, 3000);

  assert.ok(short.length <= 3000);
  const read = parse(short);
  assert.match(String(get(read, "list", 20)), /^… 1,180 more items$/u);
  assert.equal(get(read, "object", "…"), "30 more fields");
  assert.match(String(get(read, "text")), /^x+… \(4,000 more characters\)$/u);
});

test("what differs stays, however far behind it stands", () => {
  const items = Array.from({ length: 500 }, (_, index) => ({
    id: index,
    ...(index === 400 ? { late: "marker" } : {}),
  }));
  const value = {
    ...Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`f${index}`, "y".repeat(99)])
    ),
    items,
    last: { deep: 7 },
  };

  const read = parse(
    shortenJson(value, 2000, [
      ["items", "[]", "late"],
      ["last", "deep"],
      ["is", "not", "there"],
    ])
  );

  assert.equal(get(read, "last", "deep"), 7);
  assert.match(JSON.stringify(get(read, "items")), /"id":400,"late":"marker"/u);
});

test("a value that no level makes short enough is cut as a text", () => {
  let value: Json = "end";
  for (let depth = 0; depth < 300; depth += 1) {
    value = { [`level${depth}`]: value };
  }

  const short = shortenJson(value, 1000);

  assert.ok(short.length < 1100);
  assert.match(short, /more characters\)$/u);
});

test("a piece of a text is taken around the place that matters", () => {
  const text = `${"a".repeat(5000)}marker${"b".repeat(5000)}`;

  const piece = shortenText(text, 1000, 5000);
  assert.match(
    piece,
    /^… \(4,700 characters before\)\na+markerb+\n… \(4,306 more characters\)$/u
  );
  assert.match(shortenText(text, 1000, 10_006), /characters before\)\nb+$/u);
  assert.match(shortenText(text, 1000), /^a+\n… \(9,006 more/u);
});

test("the place where two texts begin to differ", () => {
  assert.equal(firstDifference("abcd", "abxd"), 2);
  assert.equal(firstDifference("ab", "abcd"), 2);
  assert.equal(firstDifference("", "x"), 0);
});
