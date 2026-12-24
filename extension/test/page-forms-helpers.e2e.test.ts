// End-to-end: the helper that each output runs to read a page finds the form as pageInputs() does: by its address, else by the names
// of the fields that the recorded POST sent, else by its recorded place. The TypeScript helper (the script, the Playwright test, the
// load test and the refusal test), the JavaScript one of the collection and the jq one of the bash script each read every page of
// page-forms-shared.ts. All values are made up.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";

import {
  INPUTS_OF_BASH,
  foundInputs,
  inputsOfHelper,
  pageInputs,
} from "../lib/page-inputs.ts";
import { FORM_CASES } from "./page-forms-shared.ts";

const run = promisify(execFile);

const missingTools = ["bash", "jq"].filter((tool) => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
});
const noTools =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

let dir: string;
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-page-forms-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

// As the helpers print it in JSON: a place that no form fills is null there.
const expectedInputs = FORM_CASES.map(({ html, found }) =>
  foundInputs(html, found).map((inputs) => inputs ?? null)
);

/** What a helper gives for each case: the fields of each form, null for a place that no form fills. */
type Inputs = (Record<string, string> | null)[][];

/** The token at the recorded place of each case, in what a helper gave. */
const tokensOf = (inputs: Inputs): (string | undefined)[] =>
  inputs.map(
    (forms, index) =>
      forms[FORM_CASES[index]?.found.forms[0]?.place ?? 0]?.form_token
  );
const TOKENS = FORM_CASES.map(({ token }) => token);

/** What the script helper of `isTyped` gives for each case, run by Node. */
const scriptInputs = async (isTyped: boolean): Promise<Inputs> => {
  const file = path.join(dir, isTyped ? "inputs.mts" : "inputs.mjs");
  writeFileSync(
    file,
    [
      ...inputsOfHelper(isTyped),
      `const cases = ${JSON.stringify(FORM_CASES)};`,
      "console.log(JSON.stringify(cases.map(({ html, found }) => inputsOf(html, found))));",
    ].join("\n")
  );
  const { stdout } = await run(process.execPath, [file]);
  return JSON.parse(stdout);
};

for (const [name, isTyped] of [
  ["TypeScript", true],
  ["JavaScript of the collection", false],
] as const) {
  test(`${name}: the page helper finds each form as the recorder does`, async () => {
    const inputs = await scriptInputs(isTyped);

    assert.deepEqual(tokensOf(inputs), TOKENS);
    assert.deepEqual(inputs, expectedInputs);
  });
}

test(
  "bash: the page helper finds each form as the recorder does",
  { skip: noTools },
  async () => {
    const file = path.join(dir, "inputs.sh");
    writeFileSync(
      file,
      [
        ...INPUTS_OF_BASH,
        'while [[ $# -gt 0 ]]; do inputs_of "$2" <<<"$1"; shift 2; done',
      ].join("\n")
    );
    const pairs = FORM_CASES.flatMap(({ html, found }) => [
      html,
      JSON.stringify(found),
    ]);

    const { stdout } = await run("bash", [file, ...pairs]);

    const inputs: Inputs = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    assert.deepEqual(tokensOf(inputs), TOKENS);
    assert.deepEqual(inputs, expectedInputs);
  }
);

test(
  "bash: without finders, the page helper reads the forms by their place, as before",
  { skip: noTools },
  async () => {
    const file = path.join(dir, "plain.sh");
    writeFileSync(file, [...INPUTS_OF_BASH, 'inputs_of <<<"$1"'].join("\n"));
    const [first] = FORM_CASES;

    const { stdout } = await run("bash", [file, first?.html ?? ""]);

    assert.deepEqual(JSON.parse(stdout), pageInputs(first?.html ?? ""));
  }
);

test("the expected inputs are those of the token each case names, so that a helper that only agrees with a wrong rule fails", () => {
  assert.deepEqual(tokensOf(expectedInputs), TOKENS);
});
