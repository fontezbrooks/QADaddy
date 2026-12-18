// The git hook that fixes the staged files before a commit. A stand-in takes the place of lint-staged, so these tests need no linter.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HOOK = ".githooks/pre-commit";

const dir = mkdtempSync(path.join(tmpdir(), "qadaddy-commit-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// Without what git tells the processes it starts: these tests could run in a hook.
const gitEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^git_/iu.test(name))
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    env: gitEnv,
    encoding: "utf-8",
    stdio: "pipe",
  });

/** Commits one file in a new repository with the hook on. `lintStaged` is a shell script in place of lint-staged, or null when nothing is installed. */
const commit = (
  lintStaged: string | null
): { isCommitted: boolean; text: string; printed: string } => {
  const folder = mkdtempSync(path.join(dir, "repo-"));
  mkdirSync(path.join(folder, ".githooks"));
  copyFileSync(path.join(ROOT, HOOK), path.join(folder, HOOK));
  git(folder, "init", "--quiet", "--initial-branch=main");
  git(folder, "config", "core.hooksPath", ".githooks");
  if (lintStaged !== null) {
    mkdirSync(path.join(folder, "node_modules/.bin"), { recursive: true });
    writeFileSync(
      path.join(folder, "node_modules/.bin/lint-staged"),
      `#!/bin/sh\n${lintStaged}\n`,
      { mode: 0o755 }
    );
  }
  writeFileSync(path.join(folder, "file.ts"), "staged");
  git(folder, "add", "file.ts");

  const { status, stdout, stderr } = spawnSync(
    "git",
    ["commit", "--quiet", "-m", "one"],
    { cwd: folder, env: gitEnv, encoding: "utf-8" }
  );

  const isCommitted = status === 0;
  return {
    isCommitted,
    text: git(folder, "show", isCommitted ? "HEAD:file.ts" : ":file.ts"),
    printed: stdout + stderr,
  };
};

test("git can start the hook: it is marked as a program", () => {
  assert.match(git(ROOT, "ls-files", "--stage", HOOK), /^100755 /u);
});

test("a commit holds what lint-staged made of the staged files", () => {
  assert.deepEqual(commit("printf fixed > file.ts && git add file.ts"), {
    isCommitted: true,
    text: "fixed",
    printed: "",
  });
});

test("a commit is refused when lint-staged finds something that it cannot fix", () => {
  const { isCommitted, printed } = commit(
    'echo "file.ts: a finding" >&2; exit 1'
  );

  assert.equal(isCommitted, false);
  assert.match(printed, /file\.ts: a finding/u);
});

test("a commit is refused when nothing is installed, and the message says what to do", () => {
  const { isCommitted, printed } = commit(null);

  assert.equal(isCommitted, false);
  assert.match(printed, /^QADaddy: [^\n]*npm ci[^\n]*\n$/u);
});
