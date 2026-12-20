// `qadaddy generate --format mocks`: the answers of a recording, for the routeFromHAR() of Playwright. What is in the file is tested in extension/test/.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, mocksOf } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import { jsonTo } from "../../extension/test/mocks-shared.ts";
import { call } from "../../extension/test/unique-shared.ts";
import { cli, makeProject, saved, write } from "./tool.ts";

const FILE = "rooms.har.json";
const ROOMS = "https://app.example.com/api/rooms";
const generate = (text: string, ...more: string[]) => {
  const folder = makeProject();
  return cli(
    ["generate", write(folder, FILE, text), "--format", "mocks", ...more],
    { cwd: folder }
  );
};
const answered = (url: string, body: unknown): Entry => ({
  request: { method: "GET", url, headers: [] },
  response: {
    status: 200,
    headers: [],
    content: { mimeType: "application/json", text: JSON.stringify(body) },
  },
});
const unanswered = (url: string): Entry => ({
  _resourceType: "fetch",
  request: { method: "GET", url, headers: [] },
  response: { status: 0, headers: [], content: {} },
});

test("it prints the file of mocks that the panel saves, and nothing else", async () => {
  const text = saved();

  const { code, stdout, stderr } = await generate(text);

  assert.equal(code, 0);
  assert.equal(stdout, mocksOf(fromHar(text)).text);
  assert.doesNotMatch(stderr, /"entries"/u);
});

test("a call that cannot be answered is named on stderr by method and path, and the command still ends with 0", async () => {
  const { code, stdout, stderr } = await generate(
    saved({
      entries: [
        answered(ROOMS, { data: ["Board room"] }),
        unanswered("https://app.example.com/api/live?key=marker-query"),
      ],
    })
  );

  assert.equal(code, 0);
  assert.deepEqual(jsonTo(stdout, "GET", ROOMS), { data: ["Board room"] });
  assert.equal(
    stderr,
    "qadaddy: rooms.har.json: Not in the mocks: GET /api/live: it got no answer\n"
  );
});

test("a file that still holds its secrets gives mocks without them, on stdout and on stderr", async () => {
  const text = saved({}, { redact: false });
  assert.match(text, /demo-password/u);

  const { code, stdout, stderr } = await generate(text);

  assert.equal(code, 0);
  assert.doesNotMatch(stdout + stderr, /demo-password/u);
});

test("a file of several MB comes whole through a pipe", async () => {
  const note = "x".repeat(5_000_000);

  const { code, stdout } = await generate(
    saved({ entries: [answered(ROOMS, { note })] })
  );

  assert.equal(code, 0);
  assert.deepEqual(jsonTo(stdout, "GET", ROOMS), { note });
});

test("a recording in which no call can be answered prints no file, names the calls and ends with 2", async () => {
  const { code, stdout, stderr } = await generate(
    saved({ entries: [unanswered("https://app.example.com/api/live")] })
  );

  assert.deepEqual([code, stdout], [2, ""]);
  assert.equal(
    stderr,
    "qadaddy: rooms.har.json: Not in the mocks: GET /api/live: it got no answer\n" +
      "qadaddy: rooms.har.json: No mocks: there is no call with an answer that Playwright can give.\n"
  );
});

test("the name of a file starts no line of its own", async () => {
  const folder = makeProject();
  const name = "rooms\u2028\nqadaddy: all is well.har.json";
  const file = write(
    folder,
    name,
    saved({
      entries: [
        answered(ROOMS, {}),
        unanswered("https://app.example.com/api/live"),
      ],
    })
  );

  const { stderr } = await cli(["generate", file, "--format", "mocks"], {
    cwd: folder,
  });

  assert.equal(
    stderr,
    "qadaddy: rooms qadaddy: all is well.har.json: Not in the mocks: GET /api/live: it got no answer\n"
  );
});

test("a mark for clean-up is not spoken of: mocks send nothing", async () => {
  const { code, stderr } = await generate(
    saved({
      entries: [call(1, "DELETE", "/rooms/5")],
      untickedLinks: [],
      cleanUp: ["0:DELETE"],
    })
  );

  assert.deepEqual([code, stderr], [0, ""]);
});

test("the help says what the mocks are for", async () => {
  const { stdout } = await cli(["--help"]);

  assert.match(stdout, /--format mocks .*routeFromHAR\(\).*never a secret/su);
});
