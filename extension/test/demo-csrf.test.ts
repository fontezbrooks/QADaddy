// The links and the scripts of the fixture recorded on demo/ after it began asking for a CSRF token on writes. Pure: no server
// needed. What the fixture holds is checked in fixtures.test.ts.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import {
  isTokenCall,
  itemAt,
  loadCsrfSessionSteps,
  loadCsrfSteps,
  loadCsrfWriteSteps,
  recordedToken,
  responseId,
  there,
} from "./helpers.ts";

const CSRF_HEADER = "x-csrf-token";

const scripts = (
  steps: Step[],
  options?: { redact?: boolean }
): [bash: string, ts: string] => {
  const { links } = correlate(steps);
  return [
    generateBash(steps, links, options),
    generateTypeScript(steps, links, options),
  ];
};

test("correlation on the CSRF recording links the two ids and the token header of each write to the token call", () => {
  const steps = loadCsrfSteps();
  const [assetId, roomId] = loadCsrfWriteSteps().map(responseId);
  const tokenCall = steps.findIndex(isTokenCall);

  const { links, unlinked } = correlate(steps);
  const headerLinks = links.filter((link) => link.where === "header");

  assert.deepEqual(unlinked, []);
  assert.deepEqual(
    links
      .filter(({ where }) => where !== "header")
      .map(({ value }) => value)
      .toSorted(),
    [assetId, roomId].toSorted()
  );
  assert.equal(headerLinks.length, 3);
  for (const link of headerLinks) {
    assert.equal(
      itemAt(itemAt(steps, link.toStep).headers, link.at).name.toLowerCase(),
      CSRF_HEADER
    );
    assert.deepEqual(
      [link.fromStep, link.fromPath, link.prefix, link.value],
      [tokenCall, ["data", "csrfToken"], "", recordedToken()]
    );
  }
});

test("scripts from the CSRF recording take the token from the token call: only QADADDY_PASSWORD is asked for", () => {
  const token = recordedToken();

  const [bash, ts] = scripts(loadCsrfSteps());

  for (const script of [bash, ts]) {
    assert.doesNotMatch(
      script,
      /QADADDY_X_CSRF_TOKEN|\bQADADDY_COOKIE\b|demo-password|session_token/u
    );
    assert.ok(
      !script.includes(token),
      "the recorded token is not in the script"
    );
  }
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gmu), [
    "QADADDY_PASSWORD",
  ]);
  assert.deepEqual(ts.match(/missing\("[^"]+"\)/gu), [
    'missing("QADADDY_PASSWORD")',
  ]);
  assert.equal(
    there(
      bash.match(/-H "X-CSRF-Token: \$\{R6_DATA_CSRFTOKEN\}"/gu),
      "the headers"
    ).length,
    3
  );
  assert.equal(
    there(ts.match(/"X-CSRF-Token": csrf6\.data\.csrfToken/gu), "the headers")
      .length,
    3
  );
  assert.ok(
    ts.includes(
      "csrf6: 'Not printed: a later step sends a value from it in a secret header.'"
    )
  );
  for (const script of scripts(loadCsrfSteps(), { redact: false })) {
    assert.ok(!script.includes(token), "a linked token is never in the script");
  }
});

test("a CSRF recording that starts after the sign-in asks for QADADDY_COOKIE and still takes the token from the token call", () => {
  for (const script of scripts(loadCsrfSessionSteps())) {
    assert.match(script, /\bQADADDY_COOKIE\b/u);
    assert.doesNotMatch(script, /QADADDY_X_CSRF_TOKEN/u);
  }
});

test("with the token call left out of the recording, the scripts read the token from QADADDY_X_CSRF_TOKEN", () => {
  const token = recordedToken();

  for (const script of scripts(loadCsrfWriteSteps())) {
    assert.match(script, /QADADDY_X_CSRF_TOKEN/u);
    assert.ok(
      !script.includes(token),
      "the recorded token is not in a redacted script"
    );
  }
  for (const script of scripts(loadCsrfWriteSteps(), { redact: false })) {
    assert.ok(script.includes(token));
  }
});
