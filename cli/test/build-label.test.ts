// The number of a build: in the script of `generate --build-label`, and in the note that a run leaves behind.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { get, parse } from "../../extension/test/helpers.ts";
import { cli, makeProject, saved, write } from "./tool.ts";

const PASSWORD = "correct-horse-battery";
const NOTE = "qadaddy-last-run.json";

test("generate --build-label prints a TypeScript script that sends the number of the build", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());

  const { code, stdout, stderr } = await cli(
    ["generate", "a.har.json", "--format", "typescript", "--build-label"],
    { cwd: folder }
  );

  assert.deepEqual([code, stderr], [0, ""]);
  assert.match(stdout, /'X-Build': BUILD_NUMBER/u);
});

test("--build-label is refused for another format, and nothing is printed", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());

  const { code, stdout, stderr } = await cli(
    ["generate", "a.har.json", "--build-label"],
    { cwd: folder }
  );

  assert.deepEqual([code, stdout], [1, ""]);
  assert.match(stderr, /needs --format typescript/u);
});

test("run notes the build and its recordings, with the same key for the same set", async () => {
  const folder = makeProject();
  for (const name of ["a.har.json", "b.har.json"]) {
    write(folder, name, saved());
  }
  const keys: unknown[] = [];
  for (const files of [
    ["a.har.json", "b.har.json"],
    ["b.har.json", "a.har.json"],
  ]) {
    const { code } = await cli(["run", ...files], {
      cwd: folder,
      env: { BUILD_NUMBER: "318", QADADDY_PASSWORD: PASSWORD },
    });
    const note = parse(readFileSync(path.join(folder, NOTE), "utf-8"));

    assert.equal(code, 0);
    assert.equal(get(note, "build"), "318");
    assert.deepEqual(get(note, "recordings"), files);
    keys.push(get(note, "key"));
  }
  assert.equal(keys[0], keys[1]);
});

test("run writes no note without a build, and refuses a number with other signs", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());

  await cli(["run", "a.har.json"], {
    cwd: folder,
    env: { BUILD_NUMBER: undefined },
  });
  const { code, stderr } = await cli(["run", "a.har.json"], {
    cwd: folder,
    env: { BUILD_NUMBER: "318 / main" },
  });

  assert.equal(code, 2);
  assert.match(stderr, /BUILD_NUMBER can have letters/u);
  assert.ok(!existsSync(path.join(folder, NOTE)));
});
