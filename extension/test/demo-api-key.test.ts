// The links and the scripts of the fixture recorded on demo/ after it got API keys. Pure: no server needed. What the fixture holds is
// checked in fixtures.test.ts.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import {
  isDemoWrite,
  isKeyCreate,
  itemAt,
  loadApiKeySteps,
  loadKeyOnlySteps,
  recordedKey,
  responseId,
  sendsApiKey,
  there,
} from "./helpers.ts";

const requiredInBash = (script: string) =>
  script.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gmu);
const requiredInTypeScript = (script: string) =>
  script.match(/missing\("[^"]+"\)/gu);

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

test("correlation on the API key recording links the two ids and every key header to the call that created the key", () => {
  const steps = loadApiKeySteps();
  const [assetId, roomId] = steps.filter(isDemoWrite).map(responseId);
  const keyCreate = steps.findIndex(isKeyCreate);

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
  assert.equal(headerLinks.length, steps.filter(sendsApiKey).length);
  for (const link of headerLinks) {
    assert.equal(
      itemAt(itemAt(steps, link.toStep).headers, link.at).name.toLowerCase(),
      "x-api-key"
    );
    assert.deepEqual(
      [link.fromStep, link.fromPath, link.prefix, link.value],
      [keyCreate, ["key"], "", recordedKey()]
    );
  }
});

test("scripts from the API key recording take the key from the call that creates it: only QADADDY_PASSWORD is asked for", () => {
  const steps = loadApiKeySteps();
  const key = recordedKey();
  const keyCreate = steps.findIndex(isKeyCreate) + 1;
  const uses = steps.filter(sendsApiKey).length;

  const [bash, ts] = scripts(steps);

  for (const script of [bash, ts]) {
    assert.doesNotMatch(
      script,
      /QADADDY_X_API_KEY|\bQADADDY_COOKIE\b|demo-password|session_token/u
    );
    assert.ok(!script.includes(key), "the recorded key is not in the script");
  }
  assert.deepEqual(requiredInBash(bash), ["QADADDY_PASSWORD"]);
  assert.deepEqual(requiredInTypeScript(ts), ['missing("QADADDY_PASSWORD")']);
  assert.equal(
    there(
      bash.match(
        new RegExp(`-H "X-Api-Key: \\$\\{R${keyCreate}_KEY\\}"`, "gu")
      ),
      "the headers"
    ).length,
    uses
  );
  assert.equal(
    there(
      ts.match(new RegExp(`"X-Api-Key": create${keyCreate}\\.key`, "gu")),
      "the headers"
    ).length,
    uses
  );
  assert.ok(
    ts.includes(
      `create${keyCreate}: 'Not printed: a later step sends a value from it in a secret header.'`
    ),
    "the answer that holds the key is not printed"
  );
  for (const script of scripts(steps, { redact: false })) {
    assert.ok(!script.includes(key), "a linked key is never in the script");
  }
});

test("the calls made with the key, recorded alone, give a script that asks for QADADDY_X_API_KEY and keeps no cookies", () => {
  const steps = loadKeyOnlySteps();
  const key = recordedKey();

  const [bash, ts] = scripts(steps);

  assert.equal(steps.filter(isDemoWrite).length, 3);
  assert.equal(
    correlate(steps).links.length,
    2,
    "the two ids; no answer in this chain holds the key"
  );
  for (const script of [bash, ts]) {
    assert.doesNotMatch(
      script,
      /\bQADADDY_COOKIE\b|\bJAR|QADADDY_PASSWORD|[Cc]ookie/u
    );
    assert.ok(
      !script.includes(key),
      "the recorded key is not in a redacted script"
    );
  }
  assert.deepEqual(requiredInBash(bash), ["QADADDY_X_API_KEY"]);
  assert.deepEqual(requiredInTypeScript(ts), ['missing("QADADDY_X_API_KEY")']);
  assert.equal(
    there(bash.match(/-H "X-Api-Key: \$QADADDY_X_API_KEY"/gu), "the headers")
      .length,
    steps.length
  );
  for (const script of scripts(steps, { redact: false })) {
    assert.ok(script.includes(key));
  }
});
