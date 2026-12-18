// What QADaddy wrote before the port to TypeScript, recorded from the code of 4ad760e: the refusal test and the browser test
// as SHA-256 values (the other scripts are in script-hashes.test.ts), and a file that it saved. The hashes
// were made again for the prefix of the variables: without QADADDY_ each new text has the hash of before. A change here means that
// a script people already use has changed, or that a file they saved no longer opens as it did.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { browserTest, fromHar, refusalTest, toHar } from "../lib/recording.ts";
import { get, parse, recordOf, stringOf } from "./helpers.ts";

interface Hashes {
  redacted: string;
  kept: string;
}
interface Baseline {
  refusals: Hashes;
  browser: Hashes | undefined;
}

const SAVED = "share-with-clicks.har.json";
const read = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf-8");
const textOf = (name: string): string =>
  read(name === SAVED ? `./saved/${name}` : `./fixtures/${name}`);
const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
const hashesIn = (value: unknown): Hashes => ({
  redacted: stringOf(get(value, "redacted"), "a hash"),
  kept: stringOf(get(value, "kept"), "a hash"),
});
const baseline = new Map(
  Object.entries(recordOf(parse(read("./baseline.json")), "the baseline")).map(
    ([name, value]): [name: string, hashes: Baseline] => {
      const browser = get(value, "browser");
      return [
        name,
        {
          refusals: hashesIn(get(value, "refusals")),
          browser: browser === undefined ? undefined : hashesIn(browser),
        },
      ];
    }
  )
);

test("there is a baseline for the six recordings and the saved file", () => {
  assert.equal(baseline.size, 7);
  assert.notEqual(baseline.get(SAVED)?.browser, undefined);
});

for (const [name, { refusals, browser }] of baseline) {
  test(`the refusal test of ${name} is the same byte for byte, with the secrets redacted or not`, () => {
    const recording = fromHar(textOf(name));

    const found = {
      redacted: sha256(refusalTest(recording).text),
      kept: sha256(refusalTest(recording, { redact: false }).text),
    };

    assert.deepEqual(found, refusals);
  });

  if (browser === undefined) {
    continue;
  }
  test(`the browser test of ${name} is the same byte for byte, with the secrets redacted or not`, () => {
    const recording = fromHar(textOf(name));

    const found = {
      redacted: sha256(browserTest(recording).text),
      kept: sha256(browserTest(recording, { redact: false }).text),
    };

    assert.deepEqual(found, browser);
  });
}

test("a file saved before the port, with clicks, refusal choices and fields not to check, comes back byte for byte", () => {
  const saved = textOf(SAVED);

  const { text: again, removed } = toHar(fromHar(saved), { version: "0.1.0" });

  assert.equal(again, saved);
  assert.equal(removed, 0);
});

test("the saved file has every kind of action and every choice in it, so that the test above proves something", () => {
  const { actions, refusals, skipFields, untickedLinks, origins } = fromHar(
    textOf(SAVED)
  );

  const kinds = new Set(actions.map(({ kind }: { kind: string }) => kind));
  const fields = new Set(
    actions.flatMap((action: object) => Object.keys(action))
  );

  assert.deepEqual([...kinds].toSorted(), [
    "check",
    "click",
    "fill",
    "frame",
    "open",
    "select",
    "uncheck",
  ]);
  assert.deepEqual([...fields].toSorted(), [
    "at",
    "dialogs",
    "element",
    "isBack",
    "isHost",
    "kind",
    "leftAt",
    "locator",
    "page",
    "row",
    "secret",
    "value",
    "values",
  ]);
  assert.deepEqual(refusals, {
    statuses: { noSignIn: [401], otherUser: [403, 404, 410] },
    openCalls: ["no sign-in: GET /api/rooms"],
  });
  assert.deepEqual(
    [skipFields, untickedLinks.length, origins],
    [["data.assetIds", "data.createdAt"], 1, ["http://localhost:3000"]]
  );
});
