// The panel has no "Redact secrets" switch: a script that it makes holds the session and the secrets that were recorded, and runs with no
// file beside it. A recording opened from a cleaned file still makes scripts that ask for them. The collection, the mocks and the OpenAPI
// draft hold no found secret, as before. The command line is not the panel: it leaves the secrets out (script-hashes.test.ts). All values
// are made up.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { howToRun } from "../lib/codegen.ts";
import {
  GENERATORS,
  chainOf,
  mocksOf,
  openApiOf,
  postmanOf,
  refusalTest,
} from "../lib/recording.ts";
import { harEntry } from "./helpers.ts";
import { FROM_NETWORK } from "./openapi-shared.ts";
import { recordingOf } from "./redact-shared.ts";
import { CASES } from "./session-shared.ts";
import { answer, play } from "./stand-in.ts";

const SITE = "https://app.test";
const COOKIE = "sid=fake-session-from-the-browser";
const PASSWORD = "fake-password-9x";
const TOKEN = "fake-bearer-token-7q";
const VALUES = [COOKIE, PASSWORD, TOKEN];
const LANGUAGES = ["typescript", "bash", "playwright", "k6"] as const;

// A session the browser had before the recording, a sign-in that sends a password, and a token that no response gave.
const RECORDING = {
  ...recordingOf([
    harEntry({
      method: "POST",
      url: `${SITE}/api/sign-in`,
      second: 1,
      headers: { ...FROM_NETWORK, Cookie: COOKIE },
      body: { email: "sam@example.test", password: PASSWORD },
      response: { ok: true },
    }),
    harEntry({
      url: `${SITE}/api/notes`,
      second: 2,
      headers: {
        ...FROM_NETWORK,
        Cookie: COOKIE,
        Authorization: `Bearer ${TOKEN}`,
      },
      response: { notes: [] },
    }),
  ]),
  origins: [SITE],
};
const { steps, activeLinks } = chainOf(RECORDING);

/** The outputs as the panel makes them from a recording that was not cleaned. */
const panelScripts = (): [string, string][] => [
  ...LANGUAGES.map((language): [string, string] => [
    language,
    GENERATORS[language](steps, activeLinks, { redact: false }),
  ]),
  ["refusals", refusalTest(RECORDING, { redact: false }).text],
];

test("each script the panel makes holds the recorded cookie, password and token", () => {
  for (const [language, text] of panelScripts()) {
    for (const value of VALUES) {
      assert.ok(text.includes(value), `${language}: ${value}`);
    }
  }
});

test("no script the panel makes reads a file of saved values", () => {
  for (const [language, text] of panelScripts()) {
    assert.ok(!text.includes("postman_environment"), language);
    assert.ok(!text.includes("savedValues"), language);
  }
});

test("the run command of each script the panel makes asks for no secret", () => {
  for (const language of [...LANGUAGES, "refusals"] as const) {
    const command = String(
      howToRun(language, steps, activeLinks, { redact: false })?.command
    );
    for (const name of ["COOKIE", "PASSWORD", "AUTHORIZATION"]) {
      assert.ok(!command.includes(`QADADDY_${name}=`), `${language}: ${name}`);
    }
  }
  assert.ok(
    !refusalTest(RECORDING, { redact: false }).run?.command.includes(
      "QADADDY_COOKIE="
    )
  );
});

test("a recording opened from a cleaned file still makes scripts that ask for the secrets", () => {
  for (const language of LANGUAGES) {
    const text = GENERATORS[language](steps, activeLinks, { redact: true });

    for (const value of VALUES) {
      assert.ok(!text.includes(value), `${language}: ${value}`);
    }
    assert.ok(text.includes("QADADDY_COOKIE"), language);
  }
});

test("the collection, the mocks and the OpenAPI draft hold none of the recorded secrets", () => {
  const outputs: [string, string][] = [
    ["collection", postmanOf(RECORDING).text],
    ["mocks", mocksOf(RECORDING).text],
    ["draft", openApiOf([RECORDING]).text],
  ];

  for (const [output, text] of outputs) {
    for (const value of VALUES) {
      assert.ok(!text.includes(value), `${output}: ${value}`);
    }
  }
});

const source = (file: string): string =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf-8");

test("the panel has no Redact secrets switch, and makes its scripts with the recorded values unless the file was cleaned", () => {
  const html = source("panel.html");
  const panel = source("panel.ts");

  assert.ok(!html.includes('id="redact"'));
  assert.ok(!/redact secrets/iu.test(html));
  assert.ok(!panel.includes("ui.redact"));
  assert.ok(!panel.includes("readsValues"));
  assert.ok(panel.includes("redact: recording.isCleaned"));
  assert.ok(!source("panel-parts.ts").includes("readsValues"));
});

for (const { what, name, value, recording } of CASES) {
  test(`when ${what}, the Playwright test the panel makes sends that session with nothing set and no file beside it`, async () => {
    const chain = chainOf(recording);

    const { sent, error } = await play(
      GENERATORS.playwright(chain.steps, chain.activeLinks, { redact: false }),
      { reply: () => answer(200, { ok: true }) }
    );

    assert.equal(error, null);
    assert.deepEqual(
      sent.map(({ headers }) => headers.Cookie),
      [`${name}=${value}`, `${name}=${value}`]
    );
  });
}
