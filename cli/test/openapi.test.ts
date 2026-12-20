// `qadaddy generate <file...> --format openapi`: a draft of the OpenAPI description of an API. What is in the file is tested in extension/test/.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, openApiOf } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import { harEntry, parse } from "../../extension/test/helpers.ts";
import { inCall, pathsIn } from "../../extension/test/openapi-shared.ts";
import { cli, makeProject, saved, write } from "./tool.ts";

const APP = "https://app.example.com";
const read = (path: string, more = {}): Entry =>
  harEntry({ url: `${APP}${path}`, ...more });

/** Runs the command on files with these texts, by name and in this order. */
const generate = (files: Record<string, string>, ...more: string[]) => {
  const folder = makeProject();
  const names = Object.entries(files).map(([name, text]) =>
    write(folder, name, text)
  );
  return cli(["generate", ...names, "--format", "openapi", ...more], {
    cwd: folder,
  });
};
const rooms = (...entries: Entry[]): string => saved({ entries });

test("it prints the file that the panel saves, and nothing else", async () => {
  const text = saved();

  const { code, stdout, stderr } = await generate({ "a.har.json": text });

  assert.equal(code, 0);
  assert.equal(stdout, openApiOf([fromHar(text)]).text);
  assert.doesNotMatch(stderr, /"openapi"/u);
});

test("several recordings give one file, and their order does not change a byte of what is printed", async () => {
  const a = rooms(read("/api/rooms/42", { response: { id: 42 } }));
  const b = rooms(
    read("/api/rooms/43", { response: { id: 43, name: "Board room" } }),
    read("/api/assets", { response: [] }),
    read("/api/live/marker-anna")
  );

  const one = await generate({ "a.har.json": a, "b.har.json": b });
  const two = await generate({ "b.har.json": b, "a.har.json": a });

  assert.deepEqual(one, two);
  assert.equal(one.code, 0);
  assert.deepEqual(pathsIn(parse(one.stdout)), [
    "/api/assets",
    "/api/live/{liveId}",
    "/api/rooms/{roomId}",
  ]);
});

test("what is in doubt or left out is named on stderr by its place, and the command still ends with 0", async () => {
  const { code, stderr } = await generate({
    "a.har.json": rooms(
      read("/api/users/marker-anna"),
      read("/api/live", { status: 0, text: undefined })
    ),
  });

  assert.equal(code, 0);
  assert.equal(
    stderr,
    "qadaddy: /api/users/{userId}: part 3 of this path can also be a fixed word. It is a parameter, to be safe.\n" +
      "qadaddy: GET /api/live: it got no answer. It is not in the file.\n"
  );
});

test("a recording without calls next to one with calls is named, and the file is still made", async () => {
  const { code, stdout, stderr } = await generate({
    "empty.har.json": rooms(),
    "a.har.json": rooms(read("/api/rooms")),
  });

  assert.equal(code, 0);
  assert.ok(inCall(parse(stdout), "get", "/api/rooms"));
  assert.equal(stderr, "qadaddy: empty.har.json: There is no call in it.\n");
});

test("when no call can be described it prints no file, says why and ends with 2", async () => {
  const { code, stdout, stderr } = await generate({
    "a.har.json": rooms(read("/api/live", { status: 0, text: undefined })),
  });

  assert.deepEqual([code, stdout], [2, ""]);
  assert.equal(
    stderr,
    "qadaddy: GET /api/live: it got no answer. It is not in the file.\n" +
      "qadaddy: No OpenAPI file: there is no call that it can describe.\n"
  );
});

test("a broken file among good ones is named, and nothing is printed", async () => {
  const { code, stdout, stderr } = await generate({
    "a.har.json": rooms(read("/api/rooms")),
    "broken.har.json": '{"log":',
  });

  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(stderr, /^qadaddy: broken\.har\.json: [^\n]+\n$/u);
});

test("a file that still holds its secrets gives a description without them, on stdout and on stderr", async () => {
  const text = saved({}, { redact: false });
  assert.match(text, /demo-password/u);

  const { code, stdout, stderr } = await generate({ "a.har.json": text });

  assert.equal(code, 0);
  assert.doesNotMatch(stdout + stderr, /demo-password/u);
});

test("a file of more than a MB comes whole through a pipe", async () => {
  const entries = Array.from({ length: 200 }, (_, index) =>
    read(`/api/rooms?${"x".repeat(5000 + index)}=1`)
  );

  const { code, stdout } = await generate({ "a.har.json": rooms(...entries) });

  assert.equal(code, 0);
  assert.ok(stdout.length > 1_000_000);
  assert.ok(inCall(parse(stdout), "get", "/api/rooms"));
});

test("the help says what the file is for and what stays in it", async () => {
  const { stdout } = await cli(["--help"]);

  assert.match(
    stdout,
    /--format openapi .*one or more recordings.*links.*no value.*names of fields/su
  );
});
