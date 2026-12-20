// `qadaddy run --browser --accessibility`: where the known problems lie, what the tool checks before it starts and what it tells the test,
// with a stand-in for Playwright. What the real one and axe do is in demo/tests/accessibility*.spec.ts.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { get, parse } from "../../extension/test/helpers.ts";
import { browserTextOf, cli, clicked, makeProject, write } from "./tool.ts";

const CHECK = ["run", "--browser", "--accessibility"];
const run = (
  folder: string,
  args: string[],
  env: Record<string, string> = {}
) => cli(args, { cwd: folder, env: { QADADDY_PASSWORD: "x", ...env } });
/** A project with these recordings, with the stand-ins for Playwright and axe. */
const projectWith = (...files: string[]): string => {
  const folder = makeProject({ hasAxe: true });
  for (const file of files) {
    write(folder, file, clicked());
  }
  return folder;
};
const writtenTest = (folder: string, name: string): string =>
  readFileSync(path.join(folder, ".qadaddy", name), "utf-8")
    .split("\n")
    .slice(1)
    .join("\n");
const KNOWN = JSON.stringify({
  problems: [{ page: "/", rule: "label", place: "form input", count: 1 }],
});

// ---------- the written test ----------

test("run --browser --accessibility writes the test with scans, whose command names --accessibility too, and never --accept-problems", async () => {
  for (const accept of [[], ["--accept-problems"]]) {
    const folder = projectWith("recordings/rooms.har.json");

    const { code, stdout, stderr } = await run(folder, [
      ...CHECK,
      ...accept,
      "recordings/rooms.har.json",
      "--",
      "--retries=2",
    ]);

    assert.deepEqual([code, stderr], [0, ""]);
    assert.deepEqual(get(parse(stdout), "args"), [
      "test",
      "--config",
      path.join(".qadaddy", "playwright.config.mjs"),
      "--retries=2",
    ]);
    assert.equal(
      writtenTest(folder, "rooms.spec.ts"),
      browserTextOf(
        clicked(),
        "npx qadaddy run --browser --accessibility recordings/rooms.har.json -- --retries=2",
        false,
        { known: "../recordings/rooms.har.json-accessibility.json" }
      )
    );
  }
});

test("--visual and --accessibility go together", async () => {
  const folder = projectWith("rooms.har.json");

  const { code, stderr } = await run(folder, [
    ...CHECK,
    "--visual",
    "rooms.har.json",
  ]);

  assert.deepEqual([code, stderr], [0, ""]);
  assert.equal(
    writtenTest(folder, "rooms.spec.ts"),
    browserTextOf(
      clicked(),
      "npx qadaddy run --browser --visual --accessibility rooms.har.json",
      true,
      { known: "../rooms.har.json-accessibility.json" }
    )
  );
});

test("generate --format browser --accessibility prints the test with scans and needs no package, and without the option the one without", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());
  for (const [args, accessibility] of [
    [["--accessibility"], {}],
    [[], undefined],
  ] as const) {
    const { code, stdout, stderr } = await cli(
      ["generate", "--format", "browser", ...args, "rooms.har.json"],
      { cwd: folder }
    );

    assert.deepEqual([code, stderr], [0, ""]);
    assert.equal(
      stdout,
      browserTextOf(clicked(), undefined, false, accessibility)
    );
  }
});

test("two recordings of one name in two folders have each a file of their own", async () => {
  const folder = projectWith("a/rooms.har.json", "b/rooms.har.json");
  const places: (string | undefined)[] = [];

  for (const name of ["a", "b"]) {
    await run(folder, [...CHECK, `${name}/rooms.har.json`]);
    places.push(
      /watchProblems\(page, "(?<place>[^"]+)"\)/u.exec(
        writtenTest(folder, "rooms.spec.ts")
      )?.[1]
    );
  }

  assert.deepEqual(places, [
    "../a/rooms.har.json-accessibility.json",
    "../b/rooms.har.json-accessibility.json",
  ]);
});

// ---------- accepting ----------

test("only --accept-problems lets the test write: a variable that is left in the terminal does not", async () => {
  const folder = projectWith("rooms.har.json");
  for (const [args, accept] of [
    [[], ""],
    [["--accept-problems"], "1"],
  ] as const) {
    const { stdout } = await run(
      folder,
      [...CHECK, ...args, "rooms.har.json"],
      { QADADDY_ACCEPT_PROBLEMS: args.length === 0 ? "1" : "" }
    );

    assert.equal(get(parse(stdout), "accept"), accept);
  }
});

test("the tool itself writes no file beside the recording, and leaves the one that is there as it is", async () => {
  const folder = projectWith("a.har.json", "b.har.json");
  write(folder, "b.har.json-accessibility.json", KNOWN);

  for (const args of [[], ["--accept-problems"]]) {
    const { code, stderr } = await run(folder, [
      ...CHECK,
      ...args,
      "a.har.json",
      "b.har.json",
    ]);

    assert.deepEqual([code, stderr], [0, ""]);
  }

  assert.equal(
    existsSync(path.join(folder, "a.har.json-accessibility.json")),
    false
  );
  assert.equal(
    readFileSync(path.join(folder, "b.har.json-accessibility.json"), "utf-8"),
    KNOWN
  );
});

// ---------- what is checked before anything is written or started ----------

test("the package is missing: one line with the command that installs it, code 2, and nothing is written or started", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());

  const { code, stdout, stderr } = await run(folder, [
    ...CHECK,
    "rooms.har.json",
  ]);

  assert.deepEqual([code, stdout], [2, ""]);
  assert.equal(
    stderr,
    "qadaddy: @axe-core/playwright is not installed here. Run: npm install -D @axe-core/playwright\n"
  );
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});

test("without --accessibility the package is not asked for", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", clicked());

  const { code } = await run(folder, ["run", "--browser", "rooms.har.json"]);

  assert.equal(code, 0);
});

const problems = (change: object): string =>
  JSON.stringify({
    problems: [
      { page: "/", rule: "label", place: "form input", count: 1, ...change },
    ],
  });
const BROKEN: [reason: string, text: string][] = [
  ["empty", ""],
  ["cut off", KNOWN.slice(0, 30)],
  ["another JSON", "[]"],
  ["no list", '{"problems":{}}'],
  ["a problem that is none", '{"problems":[null]}'],
  ["a problem without a page", problems({ page: undefined })],
  ["a rule that is no text", problems({ rule: 5 })],
  ["a place that is no text", problems({ place: ["form"] })],
  ["a number below one", problems({ count: 0 })],
  ["half a place", problems({ count: 1.5 })],
  ["a number as a text", problems({ count: "1" })],
  ["the recording itself", clicked()],
];

test("a file of known problems that is broken, empty or another one: one line, code 2, and it stays as it is, also when problems are accepted", async () => {
  const folder = projectWith("rooms.har.json");
  for (const [reason, text] of BROKEN) {
    write(folder, "rooms.har.json-accessibility.json", text);
    for (const args of [[], ["--accept-problems"]]) {
      const { code, stdout, stderr } = await run(folder, [
        ...CHECK,
        ...args,
        "rooms.har.json",
      ]);

      assert.deepEqual([code, stdout], [2, ""], reason);
      assert.equal(
        stderr,
        "qadaddy: rooms.har.json-accessibility.json: This is not a list of known problems. Repair it, or remove it and accept the problems again.\n"
      );
    }
    assert.equal(
      readFileSync(
        path.join(folder, "rooms.har.json-accessibility.json"),
        "utf-8"
      ),
      text
    );
  }
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});

test("a file of known problems with a byte order mark, no problems, and any in place of a number is read", async () => {
  const folder = projectWith("rooms.har.json");
  for (const text of [
    `\uFEFF${KNOWN}`,
    '{"problems":[]}',
    problems({ count: "any" }),
  ]) {
    write(folder, "rooms.har.json-accessibility.json", text);

    const { code, stderr } = await run(folder, [...CHECK, "rooms.har.json"]);

    assert.deepEqual([code, stderr], [0, ""]);
  }
});

test("a folder in the place of the file: one line and code 2", async () => {
  const folder = projectWith("rooms.har.json");
  mkdirSync(path.join(folder, "rooms.har.json-accessibility.json"));

  const { code, stderr } = await run(folder, [...CHECK, "rooms.har.json"]);

  assert.equal(code, 2);
  assert.equal(
    stderr,
    "qadaddy: rooms.har.json-accessibility.json: This is a folder, not a file.\n"
  );
});

test("a file of known problems that may not be read: one line and code 2", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("no file is closed to this user");
    return;
  }
  const folder = projectWith("rooms.har.json");
  write(folder, "rooms.har.json-accessibility.json", KNOWN);
  chmodSync(path.join(folder, "rooms.har.json-accessibility.json"), 0o000);

  const { code, stderr } = await run(folder, [...CHECK, "rooms.har.json"]);

  assert.equal(code, 2);
  assert.equal(
    stderr,
    "qadaddy: rooms.har.json-accessibility.json: This file may not be read.\n"
  );
});

test("a folder or a file that cannot be written to: one line and code 2 when problems are accepted, and a run that writes nothing is fine there", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("no folder is closed to this user");
    return;
  }
  const folder = projectWith("closed/a.har.json", "open/a.har.json");
  write(folder, "open/a.har.json-accessibility.json", KNOWN);
  const closed = [
    path.join(folder, "closed"),
    path.join(folder, "open/a.har.json-accessibility.json"),
  ];
  for (const place of closed) {
    chmodSync(place, 0o555);
  }
  try {
    for (const name of ["closed", "open"]) {
      const accepted = await run(folder, [
        ...CHECK,
        "--accept-problems",
        `${name}/a.har.json`,
      ]);

      assert.deepEqual([accepted.code, accepted.stdout], [2, ""]);
      assert.equal(
        accepted.stderr,
        `qadaddy: ${path.join(name, "a.har.json-accessibility.json")}: The known problems cannot be written there.\n`
      );
      assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
    }
    for (const name of ["closed", "open"]) {
      const { code, stderr } = await run(folder, [
        ...CHECK,
        `${name}/a.har.json`,
      ]);

      assert.deepEqual([code, stderr], [0, ""]);
    }
  } finally {
    for (const place of closed) {
      chmodSync(place, 0o755);
    }
  }
});

test("a link in the place of the file that leads to a file that is not there: no file is written there", async (t) => {
  if (process.platform === "win32") {
    t.skip("a link needs more rights there");
    return;
  }
  const folder = projectWith("rooms.har.json");
  symlinkSync(
    path.join(folder, "elsewhere.json"),
    path.join(folder, "rooms.har.json-accessibility.json")
  );

  const { code, stdout, stderr } = await run(folder, [
    ...CHECK,
    "--accept-problems",
    "rooms.har.json",
  ]);

  assert.deepEqual([code, stdout], [2, ""]);
  assert.equal(
    stderr,
    "qadaddy: rooms.har.json-accessibility.json: The known problems cannot be written there.\n"
  );
});
