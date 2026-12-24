// `qadaddy run` with a file that holds the value of `X-Session-Id` in clear, as version 0.2.0 saved it: the test reads it from its variable,
// with the recorded value as the default, as the panel's does. A recorded idempotency key is never written: it must be new in each run.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { toHar } from "../../extension/lib/recording.ts";
import { callWith } from "../../extension/test/page-headers-shared.ts";
import { cli, makeProject, write } from "./tool.ts";

const SESSION = "8f010317cd0958aa41b7";
const KEY = "recorded-key-1";
const FILE = toHar(
  callWith({ "X-Session-Id": SESSION, "X-Idempotency-Key": KEY }),
  { version: "0.2.0", redact: false }
).text;

test("run and run --refusals read an X- secret from its variable with the recorded value as default, and write no recorded idempotency key", async () => {
  assert.ok(FILE.includes(SESSION));
  for (const flags of [[], ["--refusals"]]) {
    const folder = makeProject();
    write(folder, "a.har.json", FILE);

    const { code, stderr } = await cli(["run", ...flags, "a.har.json"], {
      cwd: folder,
      env: {
        QADADDY_AUTHORIZATION: "Bearer x",
        QADADDY_X_SESSION_ID: "new",
        QADADDY_X_IDEMPOTENCY_KEY: undefined,
      },
    });
    const text = readFileSync(path.join(folder, ".qadaddy/a.spec.ts"), "utf-8");

    assert.equal(code, 0, stderr);
    assert.ok(text.includes(SESSION), "the session is not the default");
    assert.ok(!text.includes(KEY), "the recorded key is in the test");
    assert.match(text, /QADADDY_X_SESSION_ID/u);
    assert.doesNotMatch(text, /QADADDY_X_IDEMPOTENCY_KEY/u);
  }
});

test("run --refusals of a cleaned file without the variable of an X- secret names it and starts nothing", async () => {
  const folder = makeProject();
  write(
    folder,
    "a.har.json",
    toHar(callWith({ "X-Session-Id": SESSION, "X-Idempotency-Key": KEY }), {
      version: "0.2.0",
    }).text
  );

  const { code, stdout, stderr } = await cli(
    ["run", "--refusals", "a.har.json"],
    {
      cwd: folder,
      env: { QADADDY_AUTHORIZATION: "Bearer x", QADADDY_X_SESSION_ID: "" },
    }
  );

  assert.deepEqual(
    [code, stdout, stderr],
    [
      2,
      "",
      "qadaddy: Not set in the environment: QADADDY_X_SESSION_ID. The test needs a value for each.\n",
    ]
  );
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});
