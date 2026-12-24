// `qadaddy run --browser` and `generate --format browser` make the clicks test as the panel does: a file that holds its secrets gives a
// test that types the recorded password, so the run starts with nothing set. A file that an older version cleaned still stops before
// it starts and names the variable. With a stand-in for Playwright; all values are made up.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { browserTest, fromHar } from "../../extension/lib/recording.ts";
import { cli, clicked, makeProject, signsIn, write } from "./tool.ts";

const DEFAULT =
  /const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? "demo-password";/u;

test("generate --format browser prints the clicks test of the panel for a file with its secrets, with the recorded password as default", async () => {
  const folder = makeProject();
  const text = clicked({}, { redact: false });
  assert.equal(fromHar(text).isCleaned, false);

  const { code, stdout, stderr } = await cli(
    ["generate", write(folder, "kept.har.json", text), "--format", "browser"],
    { cwd: folder }
  );

  assert.deepEqual([code, stderr], [0, signsIn("kept.har.json", false)]);
  assert.equal(stdout, browserTest(fromHar(text), { redact: false }).text);
  assert.match(stdout, DEFAULT);
  assert.doesNotMatch(stdout, /missing\("QADADDY_PASSWORD"\)/u);
});

test("run --browser of a file with its secrets starts Playwright with no QADADDY_PASSWORD set, and its test types the recorded one", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", clicked({}, { redact: false }));

  const { code, stderr } = await cli(["run", "--browser", "a.har.json"], {
    cwd: folder,
    env: { QADADDY_PASSWORD: undefined },
  });

  assert.deepEqual([code, stderr], [0, signsIn("a.har.json", false)]);
  assert.ok(existsSync(path.join(folder, "launched.txt")));
  assert.match(
    readFileSync(path.join(folder, ".qadaddy/a.spec.ts"), "utf-8"),
    DEFAULT
  );
});

test("run --browser of a file that an older version cleaned still stops before it starts a browser and names QADADDY_PASSWORD", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", clicked());

  const { code, stdout, stderr } = await cli(
    ["run", "--browser", "a.har.json"],
    { cwd: folder, env: { QADADDY_PASSWORD: undefined } }
  );

  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(
    stderr,
    /^qadaddy: Not set in the environment: QADADDY_PASSWORD\./u
  );
  assert.equal(existsSync(path.join(folder, "launched.txt")), false);
});
