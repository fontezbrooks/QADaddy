// The build of the panel and the tool into dist/, and the git hook that starts it after a pull. Each runs in a folder of its own.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HOOK = ".githooks/post-merge";

let dir = "";
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-build-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

const newFolder = (): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  return folder;
};

// In a terminal `node --test` sets FORCE_COLOR for each test file. Set here too, so that these tests run the same everywhere.
process.env["FORCE_COLOR"] = "1";

// Without what npm and git tell the processes they start: these tests also run inside `npm publish` and could run in a hook.
// Without FORCE_COLOR too: tsc would put colour codes inside the message that a test looks for.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:npm_|git_|force_color$)/iu.test(name)
  )
);

// ---------- npm run build ----------

/** A copy of what the build reads. */
const copyOfSources = (): string => {
  const folder = newFolder();
  for (const name of [
    "package.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "cli",
    "extension",
  ]) {
    cpSync(path.join(ROOT, name), path.join(folder, name), { recursive: true });
  }
  symlinkSync(
    path.join(ROOT, "node_modules"),
    path.join(folder, "node_modules")
  );
  return folder;
};

const build = (folder: string) =>
  spawnSync("npm", ["run", "build"], {
    cwd: folder,
    env: cleanEnv,
    encoding: "utf-8",
  });
const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf-8" })
    .filter((file) => statSync(path.join(folder, file)).isFile())
    .toSorted();

test("the build makes the folder that Chrome loads and the tool, with nothing in it of an earlier build and no tests", () => {
  const folder = copyOfSources();
  mkdirSync(path.join(folder, "dist/extension"), { recursive: true });
  writeFileSync(path.join(folder, "dist/extension/renamed.js"), "");

  const { status, stdout, stderr } = build(folder);

  assert.equal(status, 0, stdout + stderr);
  const lib = readdirSync(path.join(ROOT, "extension/lib")).map((file) =>
    file.replace(/\.[jt]s$/u, "")
  );
  const modules = [
    "cli/accessibility",
    "cli/answer",
    "cli/calls",
    "cli/certificate",
    "cli/ci",
    "cli/command",
    "cli/differences",
    "cli/errors",
    "cli/failed-step",
    "cli/failure",
    "cli/failure-text",
    "cli/happened",
    "cli/masked-plan",
    "cli/options",
    "cli/pictures",
    "cli/playwright",
    "cli/print",
    "cli/qadaddy",
    "cli/read",
    "cli/sealed",
    "cli/session",
    "cli/shapes",
    "cli/shown",
    "cli/sign-in",
    "cli/twice",
    "cli/twice-reporter",
    "cli/watch",
    "cli/workflow",
    "extension/devtools",
    "extension/panel",
    "extension/panel-clean-up",
    "extension/panel-mocks",
    "extension/panel-network",
    "extension/panel-openapi",
    "extension/panel-parts",
    "extension/panel-postman",
    ...lib.map((name) => `extension/lib/${name}`),
  ];
  const pages = [
    "extension/devtools.html",
    "extension/manifest.json",
    "extension/panel.html",
  ];
  assert.deepEqual(
    filesIn(path.join(folder, "dist")),
    [
      ...modules.flatMap((name) => [`${name}.js`, `${name}.d.ts`]),
      ...pages,
    ].toSorted()
  );
  for (const page of pages) {
    assert.equal(
      readFileSync(path.join(folder, "dist", page), "utf-8"),
      readFileSync(path.join(ROOT, page), "utf-8"),
      page
    );
  }
  assert.equal(existsSync(path.join(folder, "dist.new")), false);
});

test("a build that fails says so and leaves the panel of the build before in place", () => {
  const folder = copyOfSources();
  mkdirSync(path.join(folder, "dist/extension"), { recursive: true });
  writeFileSync(path.join(folder, "dist/extension/panel.js"), "the old panel");
  writeFileSync(
    path.join(folder, "extension/lib/broken.ts"),
    "export const count: number = 'one';\n"
  );

  const { status, stdout } = build(folder);

  assert.notEqual(status, 0);
  assert.match(stdout, /broken\.ts.*error TS2322/u);
  assert.deepEqual(filesIn(path.join(folder, "dist")), ["extension/panel.js"]);
  assert.equal(
    readFileSync(path.join(folder, "dist/extension/panel.js"), "utf-8"),
    "the old panel"
  );
});

// ---------- the hook ----------

// Stands in for npm: writes down what it was asked, and fails for the command in FAIL.
const FAKE_NPM =
  '#!/bin/sh\necho "$*" >> "$NPM_LOG"\ncase "$*" in "$FAIL"*) exit 1;; esac\n[ "$1" = ci ] && mkdir -p node_modules && touch node_modules/.package-lock.json\nexit 0\n';
const gitEnv = {
  ...cleanEnv,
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

/** Pulls a commit that changes `changed` into a clone with the hook on. Returns what npm was asked and what the pull printed. */
const pull = ({
  changed,
  isInstalled = true,
  fail = "nothing",
}: {
  changed: string;
  isInstalled?: boolean;
  fail?: string;
}): { asked: string[]; printed: string; status: number | null } => {
  const folder = newFolder();
  const [origin, clone, bin, log] = [
    path.join(folder, "origin"),
    path.join(folder, "clone"),
    path.join(folder, "bin"),
    path.join(folder, "npm.log"),
  ];
  mkdirSync(path.join(origin, ".githooks"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(path.join(bin, "npm"), FAKE_NPM, { mode: 0o755 });
  writeFileSync(log, "");
  copyFileSync(path.join(ROOT, HOOK), path.join(origin, HOOK));
  for (const name of ["package-lock.json", "panel.ts"]) {
    writeFileSync(path.join(origin, name), "old");
  }
  writeFileSync(path.join(origin, ".gitignore"), "node_modules\n");
  git(origin, "init", "--quiet", "--initial-branch=main");
  git(origin, "add", ".");
  git(origin, "commit", "--quiet", "-m", "one");
  git(folder, "clone", "--quiet", origin, clone);
  git(clone, "config", "core.hooksPath", ".githooks");
  if (isInstalled) {
    mkdirSync(path.join(clone, "node_modules"));
    writeFileSync(path.join(clone, "node_modules/.package-lock.json"), "{}");
  }
  writeFileSync(path.join(origin, changed), "new");
  git(origin, "commit", "--quiet", "-am", "two");

  const { status, stdout, stderr } = spawnSync("git", ["pull", "--quiet"], {
    cwd: clone,
    encoding: "utf-8",
    env: {
      ...gitEnv,
      PATH: `${bin}${path.delimiter}${process.env["PATH"]}`,
      NPM_LOG: log,
      FAIL: fail,
    },
  });
  assert.equal(
    readFileSync(path.join(clone, changed), "utf-8"),
    "new",
    "the pull itself went through"
  );
  return {
    asked: readFileSync(log, "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" --")[0] ?? ""),
    printed: stdout + stderr,
    status,
  };
};

const FAILED =
  /^QADaddy: the panel was not built, dist\/ is as it was before\. [^\n]*npm ci && npm run build[^\n]*\n$/mu;

test("git can start the hook: it is marked as a program", () => {
  assert.match(git(ROOT, "ls-files", "--stage", HOOK), /^100755 /u);
});

test("a pull builds the panel, and says nothing when that works", () => {
  assert.deepEqual(pull({ changed: "panel.ts" }), {
    asked: ["run build"],
    printed: "",
    status: 0,
  });
});

test("a pull that changes package-lock.json installs before it builds", () => {
  assert.deepEqual(pull({ changed: "package-lock.json" }).asked, [
    "ci",
    "run build",
  ]);
});

test("a pull installs first when nothing is installed, for example after an install that failed", () => {
  assert.deepEqual(pull({ changed: "panel.ts", isInstalled: false }).asked, [
    "ci",
    "run build",
  ]);
});

test("a build that fails after a pull is said in one line, and the pull stands", () => {
  const { asked, printed, status } = pull({ changed: "panel.ts", fail: "run" });

  assert.deepEqual([asked, status], [["run build"], 0]);
  assert.match(printed, FAILED);
});

test("an install that fails after a pull is said in the same line, and nothing is built", () => {
  const { asked, printed, status } = pull({
    changed: "package-lock.json",
    fail: "ci",
  });

  assert.deepEqual([asked, status], [["ci"], 0]);
  assert.match(printed, FAILED);
});
