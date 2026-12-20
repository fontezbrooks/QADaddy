// The header with the number of the build, which the TypeScript script sends when it is asked to.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { makeStep } from "./helpers.ts";

const API_KEY = "k-7f3a9b2c4d5e6f708192a3b4";
const steps = [
  makeStep({
    method: "GET",
    url: "https://api.test/rooms",
    headers: [{ name: "X-Api-Key", value: API_KEY }],
  }),
];
const { links } = correlate(steps);

test("with a build label each call sends the number of the build", () => {
  const script = generateTypeScript(steps, links, { buildLabel: true });

  assert.match(script, /'X-Build': BUILD_NUMBER/u);
  assert.match(script, /process\.env\.BUILD_NUMBER \?\? "local"/u);
  assert.ok(!script.includes(API_KEY));
});

test("without it the script is the one of before", () => {
  const script = generateTypeScript(steps, links);

  assert.doesNotMatch(script, /X-Build|BUILD_NUMBER/u);
  assert.equal(script, generateTypeScript(steps, links, { buildLabel: false }));
});
