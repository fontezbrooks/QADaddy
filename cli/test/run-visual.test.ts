// `qadaddy run --browser --visual`: where the pictures lie and what the tool says about them, with a stand-in for Playwright that
// writes the files that Playwright would write. What the real one does is in demo/tests/visual.spec.ts.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { get, listOf, parse } from "../../extension/test/helpers.ts";
import {
  browserTextOf,
  cli,
  clicked,
  makeProject,
  signsIn,
  write,
} from "./tool.ts";

const PICTURE = "01-sign-in-end";
const ON = `chromium-${process.platform}.png`;
const visual = (
  folder: string,
  args: string[],
  env: Record<string, string> = {}
) =>
  cli(["run", "--browser", "--visual", ...args], {
    cwd: folder,
    env: { QADADDY_PASSWORD: "x", ...env },
  });
const writes = (files: Record<string, string>): Record<string, string> => ({
  FAKE_WRITE: JSON.stringify(files),
});
const configIn = async (folder: string): Promise<unknown> => {
  const { default: config } = await import(
    `${path.join(folder, ".qadaddy/playwright.config.mjs")}?${randomUUID()}`
  );
  return config;
};
/** Where Playwright finds the pictures of each recording: from the path in the config, as Playwright reads it. */
const placesIn = async (folder: string): Promise<string[]> =>
  listOf(get(await configIn(folder), "projects"), "the projects").map(
    (project) =>
      path.relative(
        folder,
        path.resolve(
          folder,
          ".qadaddy",
          String(get(project, "snapshotPathTemplate"))
        )
      )
  );

test("run --browser --visual writes the test with pictures, whose command names --visual too", async () => {
  const folder = makeProject();
  write(folder, "recordings/rooms.har.json", clicked());

  const { code, stdout, stderr } = await visual(folder, [
    "recordings/rooms.har.json",
    "--",
    "--retries=2",
  ]);

  assert.deepEqual([code, stderr], [0, signsIn("recordings/rooms.har.json")]);
  assert.deepEqual(get(parse(stdout), "args"), [
    "test",
    "--config",
    path.join(".qadaddy", "playwright.config.mjs"),
    "--retries=2",
  ]);
  assert.equal(
    readFileSync(path.join(folder, ".qadaddy/rooms.spec.ts"), "utf-8")
      .split("\n")
      .slice(1)
      .join("\n"),
    browserTextOf(
      clicked(),
      "npx qadaddy run --browser --visual recordings/rooms.har.json -- --retries=2",
      true
    )
  );
});

test("without --visual the config has no place for pictures", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());

  await cli(["run", "--browser", "rooms.har.json"], {
    cwd: folder,
    env: { QADADDY_PASSWORD: "x" },
  });

  assert.deepEqual(await configIn(folder), {
    testDir: ".",
    testMatch: ["rooms.spec.ts"],
    workers: 1,
    outputDir: "./results",
    use: { trace: "off" },
  });
});

test("generate --format browser --visual prints the test with pictures, and without --visual the one without", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  for (const [args, isVisual] of [
    [["--visual"], true],
    [[], false],
  ] as const) {
    const { code, stdout, stderr } = await cli(
      ["generate", "--format", "browser", ...args, "rooms.har.json"],
      { cwd: folder }
    );

    assert.deepEqual([code, stderr], [0, signsIn("rooms.har.json")]);
    assert.equal(stdout, browserTextOf(clicked(), undefined, isVisual));
  }
});

// ---------- where the pictures lie ----------

test("the pictures of each recording lie beside it, in a folder with its whole name: two recordings never share one", async () => {
  const folder = makeProject();
  const files = ["a/rooms.har.json", "b/rooms.har", "rooms.json"];
  for (const file of files) {
    write(folder, file, clicked());
  }
  const places: string[] = [];
  for (const file of files) {
    await visual(folder, [file]);
    places.push(...(await placesIn(folder)));
  }

  assert.deepEqual(
    places,
    files.map((file) =>
      path.join(`${file}-pictures`, "{arg}-chromium-{platform}{ext}")
    )
  );
});

test("two recordings of one run have two places, and each test looks only in its own", async () => {
  const folder = makeProject();
  const files = ["a/rooms.har.json", "b/clocks.har.json"];
  for (const file of files) {
    write(folder, file, clicked());
  }

  await visual(folder, files);

  assert.deepEqual(
    listOf(get(await configIn(folder), "projects"), "the projects").map(
      (project) => get(project, "testMatch")
    ),
    ["rooms.spec.ts", "clocks.spec.ts"]
  );
  assert.equal(new Set(await placesIn(folder)).size, 2);
});

test("another browser has pictures of its own, and Playwright gets it in the config, because it takes no --browser beside projects", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  for (const [option, names] of [
    [["--browser=firefox"], ["firefox"]],
    [["--browser", "webkit"], ["webkit"]],
    [["--browser=all"], ["chromium", "firefox", "webkit"]],
  ] as const) {
    const { code, stdout } = await visual(folder, [
      "rooms.har.json",
      "--",
      ...option,
      "--retries=1",
    ]);

    assert.equal(code, 0);
    assert.deepEqual(
      listOf(get(parse(stdout), "args"), "the options").slice(3),
      ["--retries=1"]
    );
    const projects = listOf(
      get(await configIn(folder), "projects"),
      "the projects"
    );
    assert.deepEqual(
      projects.map((project) => get(project, "use", "browserName")),
      names
    );
    assert.deepEqual(
      await placesIn(folder),
      names.map((name) =>
        path.join("rooms.har.json-pictures", `{arg}-${name}-{platform}{ext}`)
      )
    );
  }
});

test("cover.css beside the pictures is the style of each picture, when it is there", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", clicked());
  write(folder, "b.har.json", clicked());
  write(folder, "a.har.json-pictures/cover.css", ".clock { color: red }");

  await visual(folder, ["a.har.json", "b.har.json"]);

  assert.deepEqual(
    listOf(get(await configIn(folder), "projects"), "the projects").map(
      (project) => {
        const style = get(
          get(project, "expect") ?? { toHaveScreenshot: {} },
          "toHaveScreenshot",
          "stylePath"
        );
        return style === undefined
          ? style
          : path.relative(
              folder,
              path.resolve(folder, ".qadaddy", String(style))
            );
      }
    ),
    [path.join("a.har.json-pictures", "cover.css"), undefined]
  );
});

test("a folder that cannot be written to: one line, code 2, and nothing is written or started, but pictures that are all there need no writing", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("no folder is closed to this user");
    return;
  }
  const folder = makeProject();
  const closed = path.join(folder, "closed");
  write(folder, "closed/a.har.json", clicked());
  write(folder, `full/a.har.json-pictures/${PICTURE}-${ON}`, "x");
  write(folder, "full/a.har.json", clicked());
  write(folder, "file/a.har.json", clicked());
  write(folder, "file/a.har.json-pictures", "a file");
  const full = path.join(folder, "full/a.har.json-pictures");
  chmodSync(closed, 0o555);
  chmodSync(full, 0o555);
  try {
    for (const name of ["closed", "file"]) {
      const { code, stdout, stderr } = await visual(folder, [
        `${name}/a.har.json`,
      ]);

      assert.deepEqual([code, stdout], [2, ""]);
      assert.equal(
        stderr,
        `qadaddy: ${path.join(name, "a.har.json-pictures")}: The pictures cannot be written there.\n`
      );
      assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
    }
    const { code, stderr } = await visual(folder, ["full/a.har.json"]);
    assert.deepEqual([code, stderr], [0, signsIn("full/a.har.json")]);
  } finally {
    chmodSync(closed, 0o755);
    chmodSync(full, 0o755);
  }
});

// ---------- what the tool says ----------

test("the first run names each new picture and where it lies, and says to look at it before it is committed. The code stays that of Playwright", async () => {
  const folder = makeProject();
  write(folder, "recordings/rooms.har.json", clicked());
  const place = `recordings/rooms.har.json-pictures/${PICTURE}-${ON}`;

  const { code, stderr } = await visual(folder, ["recordings/rooms.har.json"], {
    FAKE_EXIT: "1",
    ...writes({
      [place]: "new",
      [`.qadaddy/results/rooms/${PICTURE}-actual.png`]: "new",
    }),
  });

  assert.equal(code, 1);
  const signIn = signsIn("recordings/rooms.har.json");
  assert.ok(stderr.startsWith(signIn), stderr);
  assert.match(
    stderr.slice(signIn.length),
    /^qadaddy: 1 new picture, with nothing to compare it with yet\. Look at it before you commit it, because personal data can be in it\. The next run compares with it\.\nqadaddy: {3}\S+\n$/u
  );
  assert.ok(stderr.includes(path.normalize(place)), stderr);
});

test("a run that changes nothing says only which step signs in, and pictures of another system count as none", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  write(folder, `rooms.har.json-pictures/${PICTURE}-chromium-other.png`, "x");

  const { code, stderr } = await visual(folder, ["rooms.har.json"]);

  assert.deepEqual([code, stderr], [0, signsIn("rooms.har.json")]);
});

test("a page that looks different: where the old, the new and the difference are, and the command that accepts the new look", async () => {
  const folder = makeProject();
  for (const file of ["my rooms.har.json", "b.har.json"]) {
    write(folder, file, clicked());
  }
  write(folder, `my rooms.har.json-pictures/${PICTURE}-${ON}`, "old");
  const shown = ".qadaddy/results/my-rooms-repeats";

  const { code, stderr } = await visual(
    folder,
    ["my rooms.har.json", "b.har.json", "--", "--retries=1"],
    {
      FAKE_EXIT: "1",
      BASE_URL: "http://127.0.0.1:9",
      ...writes({
        [`${shown}/${PICTURE}-expected.png`]: "old",
        [`${shown}/${PICTURE}-actual.png`]: "new",
        [`${shown}/${PICTURE}-diff.png`]: "both",
      }),
    }
  );

  assert.equal(code, 1);
  const lines = stderr.trimEnd().split("\n");
  assert.deepEqual(lines, [
    ...signsIn("my rooms.har.json").split("\n", 1),
    ...signsIn("b.har.json").split("\n", 1),
    "qadaddy: 1 picture looks different. The old one ends with -expected.png, the new one with -actual.png and the difference with -diff.png:",
    `qadaddy:   ${path.normalize(`${shown}/${PICTURE}-diff.png`)}`,
    "qadaddy: Is the new look right? Then take it over with: BASE_URL='...' npx qadaddy run --browser --visual 'my rooms.har.json' b.har.json -- --retries=1 --update-snapshots",
  ]);
  assert.equal(
    readFileSync(
      path.join(folder, `my rooms.har.json-pictures/${PICTURE}-${ON}`),
      "utf-8"
    ),
    "old"
  );
});

test("pictures of an earlier run that still lie in the results are not told again", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  const shown = `.qadaddy/results/rooms/${PICTURE}`;
  const old = {
    [`${shown}-expected.png`]: "old",
    [`${shown}-actual.png`]: "new",
    [`${shown}-diff.png`]: "both",
  };
  await visual(folder, ["rooms.har.json"], writes(old));

  const { stderr } = await visual(folder, ["rooms.har.json"], {
    FAKE_EXIT: "1",
  });

  assert.equal(stderr, signsIn("rooms.har.json"));
});

test("after --update-snapshots the tool names the pictures that were replaced", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  const place = `rooms.har.json-pictures/${PICTURE}-${ON}`;
  write(folder, place, "old");

  const { code, stdout, stderr } = await visual(
    folder,
    ["rooms.har.json", "--", "--update-snapshots"],
    writes({ [place]: "another" })
  );

  assert.equal(code, 0);
  assert.match(stdout, /"--update-snapshots"/u);
  assert.equal(
    stderr,
    `${signsIn("rooms.har.json")}qadaddy: 1 picture replaced. Look at it before you commit it, because personal data can be in it.\nqadaddy:   ${path.normalize(place)}\n`
  );
});

test("the tool itself writes, changes and removes nothing in the folder of the pictures", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  mkdirSync(path.join(folder, "rooms.har.json-pictures"));
  write(folder, "rooms.har.json-pictures/99-gone-chromium-other.png", "mine");

  await visual(folder, ["rooms.har.json"]);

  assert.deepEqual(readdirSync(path.join(folder, "rooms.har.json-pictures")), [
    "99-gone-chromium-other.png",
  ]);
  assert.equal(
    readFileSync(
      path.join(folder, "rooms.har.json-pictures/99-gone-chromium-other.png"),
      "utf-8"
    ),
    "mine"
  );
});

test("a line end in the name of a recording starts no line of its own", async (t) => {
  if (process.platform === "win32") {
    t.skip("no such file names there");
    return;
  }
  const folder = makeProject();
  const name = "a\nqadaddy: all is well\u2028.har.json";
  write(folder, name, clicked());

  const { stderr } = await visual(folder, [name], {
    FAKE_EXIT: "1",
    ...writes({ [`${name}-pictures/${PICTURE}-${ON}`]: "new" }),
  });

  // the line of the sign-in and the two of the new picture
  assert.equal(stderr.trimEnd().split("\n").length, 3);
  assert.doesNotMatch(stderr, /^qadaddy: all is well|\u2028/mu);
});
