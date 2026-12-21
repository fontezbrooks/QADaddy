// The clean-up of a test: its temporary folder goes, also when closing its browser or stopping its servers throws.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { removeAfter } from "./helpers.ts";

const made: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "qadaddy-remove-after-"));
  writeFileSync(path.join(dir, "test.db"), "x");
  made.push(dir);
  return dir;
};
// So that this test leaves nothing behind, also while removeAfter is broken.
after(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stop that fails still deletes the folder, and the run hears of the failure", async () => {
  const dir = folder();
  const failure = new Error("the server did not stop");

  await assert.rejects(
    removeAfter(dir, () => Promise.reject(failure)),
    failure
  );

  assert.equal(existsSync(dir), false);
});

test("a close that throws at once still deletes the folder", async () => {
  const dir = folder();

  await assert.rejects(
    removeAfter(dir, () => {
      throw new Error("no browser");
    }),
    /no browser/u
  );

  assert.equal(existsSync(dir), false);
});

test("after a clean stop the folder is gone", async () => {
  const dir = folder();

  await removeAfter(dir, async () => {});

  assert.equal(existsSync(dir), false);
});

test("the folder is still there while the servers stop, as their database is in it", async () => {
  const dir = folder();
  let wasThere = false;

  await removeAfter(dir, () => {
    wasThere = existsSync(path.join(dir, "test.db"));
  });

  assert.equal(wasThere, true);
  assert.equal(existsSync(dir), false);
});

test("without a folder, as when before() failed early, the stop still runs and nothing else happens", async () => {
  for (const dir of [undefined, ""]) {
    let isStopped = false;

    await removeAfter(dir, () => {
      isStopped = true;
    });

    assert.equal(isStopped, true);
  }
});
