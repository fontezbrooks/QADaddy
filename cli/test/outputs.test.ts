// What `qadaddy generate` printed before the port to TypeScript, recorded from the code of 4ad760e: for each recording and
// each format a SHA-256 of [exit code, stdout, stderr]. Made again for the prefix of the
// variables: without QADADDY_ each new output has the hash of before. Made again for the scripts of a file that Chrome exported, when the
// command line took the recorded values as defaults, as the panel does. It starts the built tool, the file that users get.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  get,
  parse,
  recordOf,
  stringOf,
} from "../../extension/test/helpers.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI = path.join(ROOT, "dist/cli/qadaddy.js");
const TESTS = path.join(ROOT, "extension/test");
const baseline = recordOf(
  parse(readFileSync(path.join(TESTS, "baseline.json"), "utf-8")),
  "the baseline"
);

for (const [name, outputs] of Object.entries(baseline)) {
  for (const [format, hash] of Object.entries(
    recordOf(get(outputs, "cli"), "the hashes of the tool")
  )) {
    test(`generate --format ${format} prints the same for ${name} and ends the same, byte for byte`, () => {
      const cwd = existsSync(path.join(TESTS, "fixtures", name))
        ? path.join(TESTS, "fixtures")
        : path.join(TESTS, "saved");

      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [CLI, "generate", name, "--format", format],
        { cwd, encoding: "utf-8", maxBuffer: 1e8 }
      );

      assert.equal(
        createHash("sha256")
          .update(JSON.stringify([status, stdout, stderr]))
          .digest("hex"),
        stringOf(hash, "a hash"),
        stderr
      );
    });
  }
}
