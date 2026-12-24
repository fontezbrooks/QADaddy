// `qadaddy generate --format k6`: the load test that the panel shows, with the choices in the file. No test here needs k6.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ASSET,
  CHAIN,
  OLD,
  ROOM,
} from "../../extension/test/clean-up-shared.ts";
import { PASSWORD, SHOP } from "../../extension/test/k6-shared.ts";
import { call } from "../../extension/test/unique-shared.ts";
import { cli, makeProject, saved, scriptOf, signsIn, write } from "./tool.ts";

const FILE = "room.har.json";
const generate = (text: string) => {
  const folder = makeProject();
  return cli(["generate", write(folder, FILE, text), "--format", "k6"], {
    cwd: folder,
  });
};
const generateAs = (format: string) =>
  cli(["generate", "a.har.json", "--format", format]);

test("it prints the load test that the panel shows, and nothing else", async () => {
  const text = saved({ entries: SHOP, untickedLinks: [] });

  const { code, stdout, stderr } = await generate(text);

  assert.deepEqual(
    [code, stderr],
    [0, signsIn("room.har.json", true, "POST /sign-in")]
  );
  assert.equal(stdout, scriptOf(text, "k6"));
  assert.match(stdout, /^import http from 'k6\/http';$/mu);
  assert.doesNotMatch(stdout, new RegExp(`${ROOM}|${ASSET}`, "u"));
});

test("it follows the marks for clean-up and the ticked values in the file", async () => {
  const { stdout, stderr } = await generate(
    saved({
      entries: SHOP,
      untickedLinks: [],
      cleanUp: ["6:DELETE", "7:DELETE"],
      uniqueValues: ["Board room"],
    })
  );

  assert.equal(stderr, signsIn("room.har.json", true, "POST /sign-in"));
  assert.match(stdout, /Steps 7 and 8 are the clean-up/u);
  assert.match(stdout, /Each round deletes the 2 records that it makes\./u);
  assert.match(stdout, /name: `Board room \$\{ENDING\}`/u);
});

test("a mark without effect is named with the reason", async () => {
  const { code, stderr } = await generate(
    saved({
      entries: [...CHAIN, call(7, "DELETE", `/rooms/${OLD}`)],
      untickedLinks: [],
      cleanUp: ["6:DELETE"],
    })
  );

  assert.equal(code, 0);
  assert.match(stderr, /Step 7, DELETE \/rooms\/\*, does not run as clean-up/u);
});

test("a file that holds its password gives a load test with it as the default, as the panel does, and a cleaned file one without it", async () => {
  const kept = saved({ entries: SHOP, untickedLinks: [] }, { redact: false });
  const cleaned = saved({ entries: SHOP, untickedLinks: [] });
  assert.ok(kept.includes(PASSWORD));

  const [withIt, without] = await Promise.all([
    generate(kept),
    generate(cleaned),
  ]);

  assert.ok(withIt.stdout.includes(PASSWORD));
  assert.ok(!without.stdout.includes("marker-"));
});

test("the help says what it is for and that qadaddy does not start it, and the message about an unknown format names it", async () => {
  const { stdout: help } = await cli(["--help"]);
  const { stderr: unknown } = await generateAs("k7");

  assert.match(
    help,
    /--format k6 .*k6 run.*at the same time.*test system only/su
  );
  assert.match(unknown, /Unknown format "k7"\. Use .*\bk6\b/u);
});
