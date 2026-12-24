// The command line tool as `npm run build` makes it, started as a person starts it. `run` is tried here with a stand-in for Playwright that
// says how it was started; demo/tests/cli.spec.mjs runs it with the real one against the built demo site.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { GENERATORS, chainOf, fromHar } from "../../extension/lib/recording.ts";
import { get, itemAt, parse, fieldOf } from "../../extension/test/helpers.ts";
import {
  CLI,
  FIXTURES,
  makeProject,
  cli,
  write,
  scriptOf,
  saved,
  clicked,
  browserTextOf,
  signsIn,
} from "./tool.ts";

const POLL_MS = 50;
const START_MS = 5000;

// ---------- generate ----------

for (const fixture of readdirSync(FIXTURES)) {
  test(`generate prints the script of ${fixture} in each format, Playwright by default`, async () => {
    const file = path.join(FIXTURES, fixture);
    for (const [args, format] of [
      [[], "playwright"],
      ...Object.keys(GENERATORS).map((name): [string[], string] => [
        ["--format", name],
        name,
      ]),
    ] satisfies [string[], string][]) {
      const { code, stdout, stderr } = await cli(["generate", file, ...args]);

      // The demo's recordings start at its sign-in; the clock room has none.
      const said = fixture.startsWith("demo-") ? signsIn(file, false) : "";
      assert.deepEqual([code, stderr], [0, said], format);
      assert.equal(
        stdout,
        scriptOf(readFileSync(file, "utf-8"), format),
        format
      );
    }
  });
}

test("generate follows the choices in the file: the origins, the unticked links and the fields not to check", async () => {
  const all = saved();
  const link = itemAt(chainOf(fromHar(all)).links, 0);
  const text = saved({
    origins: ["http://localhost:3000"],
    untickedLinks: [link.key],
    skipFields: ["data.assetIds"],
  });
  const folder = makeProject();

  const { stdout } = await cli(
    ["generate", write(folder, "rooms.har.json", text)],
    { cwd: folder }
  );

  assert.equal(stdout, scriptOf(text, "playwright"));
  assert.notEqual(stdout, scriptOf(all, "playwright"));
});

test("a file that holds its secrets gives scripts that hold them, as in the panel", async () => {
  const folder = makeProject();
  const file = write(folder, "kept.har.json", saved({}, { redact: false }));
  assert.match(
    readFileSync(path.join(folder, file), "utf-8"),
    /demo-password/u
  );

  for (const format of Object.keys(GENERATORS)) {
    const { code, stdout } = await cli(["generate", file, "--format", format], {
      cwd: folder,
    });

    assert.equal(code, 0);
    assert.match(stdout, /demo-password/u, format);
  }
});

test("a file that starts with a byte order mark opens, as it does in the panel", async () => {
  const folder = makeProject();
  write(folder, "a.har", `\uFEFF${saved()}`);

  assert.equal(
    await fieldOf(cli(["generate", "a.har"], { cwd: folder }), "stdout"),
    scriptOf(saved(), "playwright")
  );
});

test("generate --format browser prints the browser test that the panel shows: with the recorded password for a file that holds its secrets", async () => {
  const folder = makeProject();
  for (const [name, text] of [
    ["cleaned.har.json", clicked()],
    ["kept.har.json", clicked({}, { redact: false })],
  ] satisfies [string, string][]) {
    const { code, stdout, stderr } = await cli(
      ["generate", write(folder, name, text), "--format", "browser"],
      { cwd: folder }
    );

    assert.deepEqual(
      [code, stderr],
      [0, signsIn(name, name === "cleaned.har.json")],
      name
    );
    assert.equal(stdout, browserTextOf(text), name);
    assert.match(stdout, /test\('repeats the recorded clicks'/u);
    assert.doesNotMatch(stdout, /session_token=/u, name);
    assert.equal(stdout.includes("demo-password"), name === "kept.har.json");
  }
});

// ---------- run ----------

// saved() is a file that an older version cleaned: a run of it needs its password
const PASSWORD_SET = { QADADDY_PASSWORD: "made-up-pass" };

test("run writes one test per file and starts the Playwright of the project with them", async () => {
  const folder = makeProject();
  const files = [
    write(folder, "recordings/rooms.har.json", saved()),
    write(folder, "recordings/my room (2).har", saved()),
    write(folder, "other/plain.json", saved()),
  ];

  const { code, stdout, stderr } = await cli(
    ["run", ...files, "--", "--reporter=junit", "--retries", "2"],
    { cwd: folder, env: PASSWORD_SET }
  );

  assert.deepEqual(
    [code, stderr],
    [0, files.map((file) => signsIn(file)).join("")]
  );
  const started = parse(stdout);
  assert.deepEqual(get(started, "args"), [
    "test",
    "--config",
    path.join(".qadaddy", "playwright.config.mjs"),
    "--reporter=junit",
    "--retries",
    "2",
  ]);
  assert.deepEqual(readdirSync(path.join(folder, ".qadaddy")).toSorted(), [
    ".gitignore",
    "my-room-2.spec.ts",
    "plain.spec.ts",
    "playwright.config.mjs",
    "rooms.spec.ts",
  ]);
  const [first, ...rest] = readFileSync(
    path.join(folder, ".qadaddy/rooms.spec.ts"),
    "utf-8"
  ).split("\n");
  assert.equal(
    first,
    '// Made by "qadaddy run" from recordings/rooms.har.json, and made again on each run.'
  );
  assert.equal(
    rest.join("\n"),
    scriptOf(
      saved(),
      "playwright",
      "npx qadaddy run recordings/rooms.har.json -- --reporter=junit --retries 2"
    )
  );
  assert.match(
    readFileSync(path.join(folder, ".qadaddy/.gitignore"), "utf-8"),
    /^\*$/mu
  );
  const config = get(
    await import(path.join(folder, ".qadaddy/playwright.config.mjs")),
    "default"
  );
  assert.deepEqual(config, {
    testDir: ".",
    testMatch: ["rooms.spec.ts", "my-room-2.spec.ts", "plain.spec.ts"],
    workers: 1,
    outputDir: "./results",
    use: { trace: "off" },
  });
});

test("run ends with the exit code of Playwright", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());

  for (const code of [0, 1, 7]) {
    assert.equal(
      await fieldOf(
        cli(["run", "a.har.json"], {
          cwd: folder,
          env: { ...PASSWORD_SET, FAKE_EXIT: String(code) },
        }),
        "code"
      ),
      code
    );
  }
});

test(
  "run ends with 128 and the number of the signal when Playwright was killed",
  { skip: process.platform === "win32" ? "no such signals" : false },
  async () => {
    const folder = makeProject();
    write(folder, "a.har.json", saved());

    const { code } = await cli(["run", "a.har.json"], {
      cwd: folder,
      env: { ...PASSWORD_SET, FAKE_KILL: "SIGKILL" },
    });

    assert.equal(code, 128 + 9);
  }
);

test("run removes the tests it made before, and nothing else in its folder", async () => {
  const folder = makeProject();
  for (const name of ["a.har.json", "b.har.json"]) {
    write(folder, name, saved());
  }
  await cli(["run", "a.har.json"], { cwd: folder, env: PASSWORD_SET });
  const theirs = {
    "mine.spec.ts": "import { test } from '@playwright/test';",
    "copied.spec.ts": scriptOf(saved(), "playwright"),
    "notes.md": "x",
    "deep/c.spec.ts": "y",
    ".gitignore": "their own",
  };
  for (const [name, text] of Object.entries(theirs)) {
    write(folder, `.qadaddy/${name}`, text);
  }

  const { code } = await cli(["run", "b.har.json"], {
    cwd: folder,
    env: PASSWORD_SET,
  });

  assert.equal(code, 0);
  assert.equal(existsSync(path.join(folder, ".qadaddy/a.spec.ts")), false);
  assert.equal(existsSync(path.join(folder, ".qadaddy/b.spec.ts")), true);
  for (const [name, text] of Object.entries(theirs)) {
    assert.equal(
      readFileSync(path.join(folder, ".qadaddy", name), "utf-8"),
      text,
      name
    );
  }
});

test("run does not write over a file it did not make: it says so and starts nothing", async () => {
  for (const name of ["a.spec.ts", "playwright.config.mjs"]) {
    const folder = makeProject();
    write(folder, "a.har.json", saved());
    write(folder, `.qadaddy/${name}`, "their own");

    const { code, stdout, stderr } = await cli(["run", "a.har.json"], {
      cwd: folder,
      env: PASSWORD_SET,
    });

    assert.deepEqual([code, stdout], [2, ""]);
    assert.equal(
      stderr,
      `qadaddy: ${path.join(".qadaddy", name)} is not a file that qadaddy made. Move it away first.\n`
    );
    assert.deepEqual(readdirSync(path.join(folder, ".qadaddy")), [name]);
    assert.equal(
      readFileSync(path.join(folder, ".qadaddy", name), "utf-8"),
      "their own"
    );
  }
});

// The password as a quoted value, also escaped in a JSON body; never a word of the checkout's path in playwright.config.mjs.
const QUOTED_PASSWORD = /"demo-password\\?"/u;

test("a test made from a file that holds its secrets holds them as the panel's does, and one made from a cleaned file has none on disk", async () => {
  for (const [text, isKept] of [
    [saved({}, { redact: false }), true],
    [saved(), false],
  ] as const) {
    const folder = makeProject();
    write(folder, "a.har.json", text);
    await cli(["run", "a.har.json"], {
      cwd: folder,
      env: { QADADDY_PASSWORD: "x" },
    });
    const files = readdirSync(path.join(folder, ".qadaddy")).map((name) =>
      readFileSync(path.join(folder, ".qadaddy", name), "utf-8")
    );

    assert.equal(
      files.some((file) => QUOTED_PASSWORD.test(file)),
      isKept
    );
  }
});

/** The process of the stand-in, once it has started. */
const startedPid = async (folder: string): Promise<number> => {
  const file = path.join(folder, "started.txt");
  for (
    const deadline = Date.now() + START_MS;
    Date.now() < deadline;
    await sleep(POLL_MS)
  ) {
    if (existsSync(file) && readFileSync(file, "utf-8") !== "") {
      return Number(readFileSync(file, "utf-8"));
    }
  }
  throw new Error("Playwright was not started");
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const signal of [
  "SIGINT",
  "SIGTERM",
  "SIGHUP",
] satisfies NodeJS.Signals[]) {
  test(
    `${signal} in the middle of a run is passed on to Playwright, and no process stays behind`,
    { skip: process.platform === "win32" ? "no such signals" : false },
    async () => {
      const folder = makeProject();
      write(folder, "a.har.json", saved());
      const child = spawn(process.execPath, [CLI, "run", "a.har.json"], {
        cwd: folder,
        env: { ...process.env, ...PASSWORD_SET, FAKE_WAIT: "1" },
        stdio: "ignore",
      });
      const ended = once(child, "exit");
      const playwright = await startedPid(folder);

      child.kill(signal);

      assert.deepEqual(await ended, [130, null]);
      assert.equal(
        readFileSync(path.join(folder, "signal.txt"), "utf-8"),
        signal
      );
      assert.equal(isAlive(playwright), false);
    }
  );
}
