// `qadaddy generate --format postman`: the calls of a recording as a collection for Postman and Bruno. What is in the file is tested in extension/test/.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, postmanOf } from "../../extension/lib/recording.ts";
import { get, harEntry, listOf, parse } from "../../extension/test/helpers.ts";
import { call } from "../../extension/test/unique-shared.ts";
import { cli, makeProject, saved, write } from "./tool.ts";

const FILE = "rooms.har.json";
const ROOMS = "https://app.example.com/api/rooms";
const generate = (text: string, ...more: string[]) => {
  const folder = makeProject();
  return cli(
    ["generate", write(folder, FILE, text), "--format", "postman", ...more],
    { cwd: folder }
  );
};
const requestsIn = (text: string): unknown[] =>
  listOf(get(parse(text), "item"), "the requests");

test("it prints the file that the panel saves, and nothing else", async () => {
  const text = saved();

  const { code, stdout, stderr } = await generate(text);

  assert.equal(code, 0);
  assert.equal(stdout, postmanOf(fromHar(text)).text);
  assert.match(
    String(get(parse(stdout), "info", "schema")),
    /collection\/v2\.1\.0/u
  );
  assert.doesNotMatch(stderr, /"item"/u);
});

test("the same recording gives the same bytes in each run", async () => {
  const text = saved();

  const one = await generate(text);
  const two = await generate(text);

  assert.equal(one.code, 0);
  assert.deepEqual(one, two);
});

test("the variables that a cleaned file needs and a call that is left out are named on stderr, and the command still ends with 0", async () => {
  const { code, stdout, stderr } = await generate(
    saved({
      entries: [
        harEntry({
          url: ROOMS,
          headers: { Authorization: "Bearer marker-token" },
        }),
        harEntry({
          url: ROOMS,
          method: "POST",
          body: '{"seats":1}\n{"seats":2}',
          second: 1,
        }),
      ],
      untickedLinks: [],
    })
  );

  assert.equal(code, 0);
  assert.equal(requestsIn(stdout).length, 1);
  const lines = stderr.trimEnd().split("\n");
  assert.ok(
    lines.every((line) => line.startsWith("qadaddy: rooms.har.json: ")),
    stderr
  );
  assert.match(stderr, /Give QADADDY_AUTHORIZATION a value before a run\./u);
  assert.match(stderr, /2\. Left out: POST \/api\/rooms \(its body/u);
});

test("a file that still holds its secrets gives the panel's collection, which holds them, and stderr shows none", async () => {
  const text = saved({}, { redact: false });
  assert.match(text, /demo-password/u);

  const { code, stdout, stderr } = await generate(text);

  assert.equal(code, 0);
  assert.equal(stdout, postmanOf(fromHar(text)).text);
  const variables = listOf(get(parse(stdout), "variable"), "the variables");
  assert.deepEqual(
    variables.find((one) => get(one, "key") === "QADADDY_PASSWORD"),
    { key: "QADADDY_PASSWORD", value: "demo-password" }
  );
  assert.doesNotMatch(stderr, /demo-password/u);
  assert.doesNotMatch(stderr, /a value before a run/u);
});

test("a file of several MB comes whole through a pipe", async () => {
  const note = "x".repeat(5_000_000);

  const { code, stdout } = await generate(
    saved({
      entries: [harEntry({ url: ROOMS, method: "POST", body: { note } })],
      untickedLinks: [],
    })
  );

  assert.equal(code, 0);
  const [request] = requestsIn(stdout);
  assert.deepEqual(parse(String(get(request, "request", "body", "raw"))), {
    note,
  });
});

test("a recording without a call prints no file, says so and ends with 2", async () => {
  const { code, stdout, stderr } = await generate(
    saved({ entries: [], untickedLinks: [] })
  );

  assert.deepEqual([code, stdout], [2, ""]);
  assert.equal(
    stderr,
    "qadaddy: rooms.har.json: There are no requests to replay in this recording.\n"
  );
});

test("a broken file prints no file and ends with 2", async () => {
  const { code, stdout, stderr } = await generate('{"log":');

  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(stderr, /^qadaddy: rooms\.har\.json: /u);
});

test("two recordings, or pictures, are a wrong command", async () => {
  const folder = makeProject();
  const file = write(folder, FILE, saved());

  const two = await cli(["generate", file, file, "--format", "postman"], {
    cwd: folder,
  });
  const visual = await generate(saved(), "--visual");

  assert.deepEqual([two.code, two.stdout], [2, ""]);
  assert.match(two.stderr, /Usage:/u);
  assert.deepEqual([visual.code, visual.stdout], [2, ""]);
  assert.match(visual.stderr, /--format browser/u);
});

test("a mark for clean-up that cannot be used is named with its reason", async () => {
  const { code, stderr } = await generate(
    saved({
      entries: [call(1, "DELETE", "/rooms/5")],
      untickedLinks: [],
      cleanUp: ["0:DELETE"],
    })
  );

  assert.equal(code, 0);
  assert.match(
    stderr,
    /^qadaddy: rooms\.har\.json: Step 1, DELETE [^\n]+does not run as clean-up but at its place: /u
  );
});

test("the help and the message about an unknown format name it", async () => {
  const { stdout } = await cli(["--help"]);
  const folder = makeProject();
  const { code, stderr } = await cli(
    ["generate", write(folder, FILE, saved()), "--format", "bruno"],
    { cwd: folder }
  );

  assert.match(stdout, /--format postman .*Bruno.*variable/su);
  assert.equal(code, 2);
  assert.match(stderr, /mocks, openapi or postman\./u);
});
