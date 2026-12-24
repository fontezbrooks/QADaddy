// The TypeScript, bash and Playwright scripts of the six recordings, as a SHA-256 each, and the browser test of one with
// clicks. The hashes were made from the code before a recording could be saved, and again for the name QADaddy, which is
// in the first lines of a script. Those of the Playwright and the browser test are from before there was a refusal test.
// All were made again for the prefix of the variables. Without QADADDY_ each new text has the hash of before.
// A change here means that a script people already use has changed.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { toSteps } from "../lib/har.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import { browserTest, fromHar } from "../lib/recording.ts";
import type { RecordedAction } from "../lib/types.ts";
import { get, listOf, parse, recordOf, there } from "./helpers.ts";

const read = (file: string): unknown =>
  parse(readFileSync(new URL(file, import.meta.url), "utf-8"));
const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
const GENERATORS = {
  typescript: generateTypeScript,
  bash: generateBash,
  playwright: generatePlaywright,
};
const recorded = recordOf(read("./script-hashes.json"), "the recorded hashes");
const BROWSER_HASH =
  "1fb2f620a3f87927e2db47abed6b783eeb12c97604fee4b966f43b575ae5c70f";

/** { typescript: { redacted, kept }, bash: { redacted, kept }, playwright: { redacted, kept } } for one recording, every address kept. */
const hashesOf = (fixture: string) => {
  const steps = toSteps(
    listOf(get(read(`./fixtures/${fixture}`), "log", "entries"), "the entries")
  );
  const { links } = correlate(steps);
  return Object.fromEntries(
    Object.entries(GENERATORS).map(([language, generate]) => [
      language,
      {
        redacted: sha256(generate(steps, links)),
        kept: sha256(generate(steps, links, { redact: false })),
      },
    ])
  );
};

test("there is a hash for each of the six recordings", () => {
  assert.equal(Object.keys(recorded).length, 6);
});

for (const [fixture, hashes] of Object.entries(recorded)) {
  test(`the TypeScript, bash and Playwright scripts of ${fixture} are the same byte for byte, with the secrets redacted or not`, () => {
    assert.deepEqual(hashesOf(fixture), hashes);
  });
}

/** The CSRF recording with a typed password and a click on "Sign in". */
const withClicks = () => {
  const recording = fromHar(
    JSON.stringify(read("./fixtures/demo-csrf-chain.har.json"))
  );
  const signIn = recording.entries.find(({ request }) =>
    request.url.includes("/sign-in")
  );
  const at = (seconds: number): string =>
    new Date(
      Date.parse(String(there(signIn, "the sign-in").startedDateTime)) -
        seconds * 1000
    ).toISOString();
  const page = "http://localhost:3000/sign-in";
  const actions: RecordedAction[] = [
    { at: at(9), page, kind: "open" },
    {
      at: at(2),
      page,
      kind: "fill",
      element: { tag: "input", name: "Password" },
      field: "password",
      isPassword: true,
      value: "demo-password",
      locator: { by: "label", name: "Password" },
    },
    {
      at: at(0.1),
      page,
      kind: "click",
      element: { tag: "button", name: "Sign in" },
      locator: { by: "role", role: "button", name: "Sign in" },
    },
  ];
  return { ...recording, actions };
};

test("the browser test of a recording with clicks is the same byte for byte", () => {
  assert.equal(sha256(browserTest(withClicks()).text), BROWSER_HASH);
});
