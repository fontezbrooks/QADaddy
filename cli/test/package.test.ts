// The package for npm: packed, installed in an empty folder without the network, and looked through.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  get,
  itemAt,
  listOf,
  messageOf,
  parse,
  recordOf,
  stringOf,
} from "../../extension/test/helpers.ts";
import { ROOT, CSRF, dir, scriptOf } from "./tool.ts";

// ---------- the package ----------

// Everything that becomes public with `npm publish`. A published version cannot be taken back, so a new file is added here by hand.
const LIB = [
  "actions",
  "browser-test",
  "calls",
  "codegen",
  "correlate",
  "endings",
  "fields",
  "har",
  "playwright",
  "recorder",
  "recording",
  "records",
  "redact",
  "refusal-test",
  "refusals",
  "timers",
  "typed-texts",
  "typed-values",
];
const PACKED = [
  "LICENSE",
  "README.md",
  "package.json",
  ...[
    "cli/qadaddy",
    "cli/calls",
    "cli/ci",
    "cli/accessibility",
    "cli/certificate",
    "cli/errors",
    "cli/answer",
    "cli/command",
    "cli/differences",
    "cli/failed-step",
    "cli/failure",
    "cli/failure-text",
    "cli/happened",
    "cli/masked-plan",
    "cli/options",
    "cli/pictures",
    "cli/playwright",
    "cli/print",
    "cli/read",
    "cli/sealed",
    "cli/session",
    "cli/shapes",
    "cli/shown",
    "cli/sign-in",
    "cli/watch",
    "cli/twice",
    "cli/twice-reporter",
    "cli/workflow",
    "extension/lib/types",
    "extension/lib/plan",
    "extension/lib/sign-in",
    "extension/lib/headers",
    "extension/lib/k6",
    "extension/lib/left-behind",
    "extension/lib/mocks",
    "extension/lib/openapi",
    "extension/lib/openapi-calls",
    "extension/lib/openapi-links",
    "extension/lib/openapi-names",
    "extension/lib/openapi-paths",
    "extension/lib/openapi-schema",
    "extension/lib/openapi-sign-in",
    "extension/lib/postman",
    "extension/lib/postman-scripts",
    "extension/lib/postman-text",
    "extension/lib/words",
    "extension/lib/bash",
    "extension/lib/clean-up",
    "extension/lib/clean-up-bash",
    "extension/lib/clean-up-code",
    "extension/lib/clean-up-plan",
    "extension/lib/shell",
    "extension/lib/stand-ins",
    "extension/lib/browser-plan",
    "extension/lib/browser-helpers",
    "extension/lib/browser-pictures",
    "extension/lib/browser-accessibility",
    "extension/lib/browser-code",
    "extension/lib/page-ends",
    "extension/lib/page-forms",
    "extension/lib/page-inputs",
    "extension/lib/browser-calls",
    "extension/lib/plan-fields",
    "extension/lib/run-command",
    "extension/lib/saved-session",
    "extension/lib/recorder-elements",
    "extension/lib/recorder-locators",
    "extension/lib/redact-choices",
    "extension/lib/redact-text",
    "extension/lib/refusal-helpers",
    "extension/lib/refusal-steps",
    ...LIB.map((name) => `extension/lib/${name}`),
  ].flatMap((path) => [`dist/${path}.js`, `dist/${path}.d.ts`]),
].toSorted();
const EMAIL_ADDRESS = /[\w.+-]+@(?!example\.com\b)[\w-]+\.[a-z]{2,}/iu;
const HOME_FOLDER = /\/(?:Users|home)\/\w|[A-Z]:\\Users\\/u;
const REPOSITORY = "https://github.com/fontezbrooks/QADaddy";
// Also an old name of this repository: such a link works only until somebody else takes the name.
const OTHER_REPOSITORY =
  /github\.com\/(?!fontezbrooks\/QADaddy(?:\.git)?(?![\w-]|\.\w))/iu;

// These tests also run inside `npm publish`, which hands its own options down: with --dry-run, `npm pack` would write no file.
const npmEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^npm_/iu.test(name))
);
const npm = async (args: string[], cwd: string): Promise<string> => {
  try {
    const { stdout } = await promisify(execFile)("npm", args, {
      cwd,
      env: npmEnv,
      shell: process.platform === "win32",
    });
    return stdout;
  } catch (error) {
    throw new Error(`npm ${args.join(" ")}: ${get(error, "stderr")}`, {
      cause: error,
    });
  }
};
const readJson = (file: string): unknown =>
  parse(readFileSync(nodePath.join(ROOT, file), "utf-8"));

/** The tool as it was packed and installed: the folder of the project, the folder of the package in it, and the paths of the packed files. */
interface Packed {
  folder: string;
  installed: string;
  paths: string[];
}

// `npm test` has just built the tool. Without --ignore-scripts npm would build it again, under the tests that use it at the same time.
const installPacked = async (): Promise<Packed> => {
  const folder = nodePath.join(dir, randomUUID());
  mkdirSync(folder);
  const info = itemAt(
    [
      parse(
        await npm(
          ["pack", "--json", "--ignore-scripts", "--pack-destination", folder],
          ROOT
        )
      ),
    ].flat(),
    0
  );
  const [filename, files] = [
    stringOf(get(info, "filename"), "the name of the packed file"),
    listOf(get(info, "files"), "the packed files"),
  ];
  writeFileSync(nodePath.join(folder, "package.json"), '{"private":true}');
  await npm(
    ["install", "-D", "--offline", "--no-audit", "--no-fund", `./${filename}`],
    folder
  );
  return {
    folder,
    installed: nodePath.join(folder, "node_modules/qadaddy"),
    paths: files
      .map((file) => stringOf(get(file, "path"), "a packed path"))
      .toSorted(),
  };
};

let packed: Promise<Packed> | undefined;
/**
 * What each test below needs: the packed tool, installed in an empty folder. It is installed once, for all of them. When that
 * fails, each test that needs it fails with the same words, so one cause is not read as several faults.
 */
const theInstalledTool = async (): Promise<Packed> => {
  packed ??= installPacked();
  try {
    return await packed;
  } catch (error) {
    throw new Error(
      `This test needs the packed tool installed in an empty folder, and that failed: ${messageOf(error)}`,
      { cause: error }
    );
  }
};

test("the packed tool installs in an empty folder without a network or an account, and prints a script there", async () => {
  const { folder } = await theInstalledTool();

  const printed = await npm(
    ["exec", "--offline", "--", "qadaddy", "generate", CSRF],
    folder
  );

  assert.equal(printed, scriptOf(readFileSync(CSRF, "utf-8"), "playwright"));
});

test("the installed package holds the engine of the panel, file by file", async () => {
  const { installed } = await theInstalledTool();
  const lib = readdirSync(nodePath.join(ROOT, "dist/extension/lib")).toSorted();

  assert.deepEqual(
    readdirSync(nodePath.join(installed, "dist/extension/lib")).toSorted(),
    lib
  );
  for (const name of lib) {
    assert.equal(
      readFileSync(
        nodePath.join(installed, "dist/extension/lib", name),
        "utf-8"
      ),
      readFileSync(nodePath.join(ROOT, "dist/extension/lib", name), "utf-8"),
      name
    );
  }
});

test("a project can import each path that it could before the tool was built: the engine, the tool and package.json", async () => {
  const { folder, installed } = await theInstalledTool();
  const engine = LIB.map((name) => `qadaddy/extension/lib/${name}.js`);
  const code = `
    const names = await Promise.all(${JSON.stringify(engine)}.map(async (path) => Object.keys(await import(path))));
    const { default: { name } } = await import('qadaddy/package.json', { with: { type: 'json' } });
    console.log(JSON.stringify({ names, name, tool: import.meta.resolve('qadaddy/cli/qadaddy.js') }));`;

  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "--eval", code],
    { cwd: folder }
  );

  const imported = parse(stdout);
  const [names, name, tool] = [
    get(imported, "names"),
    get(imported, "name"),
    stringOf(get(imported, "tool"), "the path of the tool"),
  ];
  const own = await Promise.all(
    LIB.map(async (file) =>
      Object.keys(
        await import(
          `../../extension/lib/${file}.${existsSync(nodePath.join(ROOT, `extension/lib/${file}.ts`)) ? "ts" : "js"}`
        )
      )
    )
  );
  assert.deepEqual(names, own);
  assert.equal(name, "qadaddy");
  assert.equal(
    realpathSync(fileURLToPath(tool)),
    realpathSync(nodePath.join(installed, "dist/cli/qadaddy.js"))
  );
});

test("the package holds exactly the files that may become public", async () => {
  const { paths } = await theInstalledTool();

  assert.deepEqual(paths, PACKED);
});

test("no packed file has an email address, a home folder or a link to another repository in it", async () => {
  const { installed } = await theInstalledTool();

  for (const path of PACKED) {
    const text = readFileSync(nodePath.join(installed, path), "utf-8");
    for (const pattern of [EMAIL_ADDRESS, HOME_FOLDER, OTHER_REPOSITORY]) {
      assert.doesNotMatch(text, pattern, path);
    }
  }
});

// GitHub shows .github/README.md before the one in the root. npm reads the one in the root, for the package and for its page.
test("the packed README is the one for npm: no relative link, and it says where the panel is and how to report a security problem", async () => {
  const { installed } = await theInstalledTool();
  const text = readFileSync(nodePath.join(installed, "README.md"), "utf-8");

  assert.match(text, /^# qadaddy\n/u);
  assert.match(text, /npm install -D qadaddy @playwright\/test/u);
  assert.doesNotMatch(
    text,
    /\]\((?!https:|#)|<img|\bsrc=/u,
    "a relative link or a picture"
  );
  for (const page of ["#install", "/security/policy"]) {
    assert.ok(text.includes(`](${REPOSITORY}${page})`), page);
  }
  // What the two links lead to.
  const onGitHub = readFileSync(
    nodePath.join(ROOT, ".github/README.md"),
    "utf-8"
  );
  assert.match(
    onGitHub,
    /^<h1 align="center">\n {2}<img src="\.\.\/docs\/banner\.svg" alt="QADaddy"/u
  );
  assert.match(onGitHub, /^## Install$/mu);
  assert.ok(existsSync(nodePath.join(ROOT, "SECURITY.md")));
});

test("package.json is ready for npm: public, with links to the repository, and the tests and the build run before a publish", () => {
  const {
    private: isPrivate,
    name,
    version,
    description,
    keywords,
    author,
    license,
    engines,
    scripts,
    dependencies,
    devDependencies,
    repository,
    bugs,
    homepage,
  } = recordOf(readJson("package.json"), "package.json");

  assert.deepEqual(
    [name, isPrivate, author, license, engines],
    ["qadaddy", undefined, "appDaddy Studios", "MIT", { node: ">=22" }]
  );
  assert.ok(
    stringOf(description, "the description").length > 0 &&
      listOf(keywords, "the keywords").length > 0
  );
  assert.equal(dependencies, undefined);
  assert.deepEqual(devDependencies, {
    "@types/chrome": "0.3.10",
    "@types/node": "26.6.12",
    "lint-staged": "17.7.0",
    oxfmt: "0.80.0",
    oxlint: "1.98.0",
    typescript: "6.0.3",
    ultracite: "8.3.2",
  });
  assert.deepEqual(
    [get(scripts, "prepublishOnly"), get(scripts, "prepack")],
    ["npm test", "npm run build"]
  );
  assert.match(
    stringOf(get(scripts, "test"), "the test script"),
    /^npm run typecheck && npm run build && node --test /u
  );
  assert.deepEqual(
    { repository, bugs, homepage },
    {
      repository: { type: "git", url: `git+${REPOSITORY}.git` },
      bugs: { url: `${REPOSITORY}/issues` },
      homepage: `${REPOSITORY}#readme`,
    }
  );
  assert.equal(version, get(readJson("extension/manifest.json"), "version"));
});
