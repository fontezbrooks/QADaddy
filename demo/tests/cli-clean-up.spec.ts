// The clean-up after a run, on the demo site: a session is recorded, its two DELETE calls are marked, and the command line tool writes
// and runs it. After each run, also one in which a step failed, the site has the records that it had before.
// Needs no browser. Run alone:
//   node --test tests/cli-clean-up.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { get, stringOf } from "../../extension/test/helpers.ts";
import { auth, makeClient } from "./api-client.ts";
import { ROOM_NAME, recordSession } from "./clean-up-recording.ts";
import { itemsOf, ranOf } from "./reading.ts";
import {
  DEMO_USER,
  PASSWORD_ONLY,
  cleanEnv,
  run,
  skip,
} from "./replay-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const FILE = "session.har.json";
// Every way to run a recording. The site gives a new session and token with each GET /api/csrf on the second one.
const SITES = ["the same session", "a session that changes"] as const;
const WAYS = ["run", "run --twice", "bash", "typescript"] as const;

let dir: string;
let apps: Site[] = [];

/** The ids of all records of the demo user. */
const recordsOf = async ({ base }: Site): Promise<string[]> => {
  const { cookie } = await auth(base, "/sign-in/email", DEMO_USER);
  const client = makeClient(base, cookie);
  const found: string[] = [];
  for (const kind of ["rooms", "assets"]) {
    const { json } = await client("GET", `/api/${kind}`);
    found.push(...itemsOf(get(json, "data")).map(({ id }) => id));
  }
  return found;
};

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-clean-up-e2e-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  apps = [
    await start(path.join(dir, "same.db"), { AUTH_RATE_LIMIT: "off" }),
    await start(path.join(dir, "new.db"), {
      AUTH_RATE_LIMIT: "off",
      AUTH_ROTATE_SESSION: "on",
    }),
  ];
  for (const { base } of apps) {
    const { cookie } = await auth(base, "/sign-in/email", DEMO_USER);
    const token = await makeClient(base, cookie)("GET", "/api/csrf");
    const [fresh = cookie] = token.setCookie.map((line) => line.split(";")[0]);
    const client = makeClient(
      base,
      fresh,
      stringOf(get(token.json, "data", "csrfToken"), "the CSRF token")
    );
    const { status } = await client("POST", "/api/rooms", { name: ROOM_NAME });
    assert.equal(status, 201);
  }
});
after(async () => {
  for (const app of apps) {
    await app.stop();
  }
  rmSync(dir, { recursive: true, force: true });
});

/** A project of its own with the recording in it. */
const projectWith = (recording: string): string => {
  const cwd = path.join(dir, randomUUID());
  mkdirSync(cwd);
  symlinkSync(NODE_MODULES, path.join(cwd, "node_modules"));
  writeFileSync(path.join(cwd, "package.json"), '{"private":true}');
  writeFileSync(path.join(cwd, FILE), recording);
  return cwd;
};

/** Runs the recording, and gives the exit code and all that was printed. */
const play = async (
  way: (typeof WAYS)[number],
  recording: string,
  { base }: Site
): Promise<{ code: unknown; printed: string }> => {
  const cwd = projectWith(recording);
  const options = {
    cwd,
    env: { ...cleanEnv, ...PASSWORD_ONLY, BASE_URL: base, CI: undefined },
  };
  if (way === "run" || way === "run --twice") {
    const args = [CLI, ...way.split(" "), FILE];
    const ran = await ranOf(run(process.execPath, args, options));
    return { code: ran.code, printed: ran.stdout + ran.stderr };
  }
  const { stdout } = await run(
    process.execPath,
    [CLI, "generate", FILE, "--format", way],
    options
  );
  writeFileSync(path.join(cwd, "chain.mts"), stdout);
  const program = way === "bash" ? "bash" : process.execPath;
  const ran = await ranOf(run(program, ["chain.mts"], options));
  return { code: ran.code, printed: ran.stdout + ran.stderr };
};

for (const [index, name] of SITES.entries()) {
  for (const way of WAYS) {
    const isSkipped = way === "bash" ? skip : false;

    test(
      `${way}, ${name}: the records of the run are deleted when it passes, and the older ones stay`,
      { skip: isSkipped },
      async () => {
        const app = apps.at(index);
        assert.ok(app);
        const recording = await recordSession(app.base, DEMO_USER);
        const atStart = await recordsOf(app);

        const { code, printed } = await play(way, recording, app);

        assert.equal(code, 0, printed);
        assert.doesNotMatch(printed, /Not deleted/u);
        assert.deepEqual(await recordsOf(app), atStart);
      }
    );

    test(
      `${way}, ${name}: the records of the run are deleted when a step in the middle fails, and that step is the one that is told`,
      { skip: isSkipped },
      async () => {
        const app = apps.at(index);
        assert.ok(app);
        const recording = await recordSession(app.base, DEMO_USER, {
          isBroken: true,
        });
        const atStart = await recordsOf(app);

        const { code, printed } = await play(way, recording, app);

        assert.notEqual(code, 0, printed);
        assert.match(printed, /404/u);
        assert.doesNotMatch(printed, /Not deleted/u);
        assert.deepEqual(await recordsOf(app), atStart);
      }
    );
  }
}

test("without the marks a run in which a step fails leaves its records on the site", async () => {
  const [app] = apps;
  assert.ok(app);
  const recording = await recordSession(app.base, DEMO_USER, {
    isBroken: true,
    cleanUp: [],
  });
  const atStart = await recordsOf(app);
  const { code, printed } = await play("run", recording, app);
  assert.notEqual(code, 0, printed);
  const left = await recordsOf(app);
  assert.equal(left.length, atStart.length + 2);
});

test("the written files with a clean-up pass a strict type check", async () => {
  const [, app] = apps;
  assert.ok(app);
  const cwd = projectWith(await recordSession(app.base, DEMO_USER));
  for (const [format, name] of [
    ["typescript", "chain.mts"],
    ["playwright", "chain.spec.ts"],
  ] as const) {
    const args = [CLI, "generate", FILE, "--format", format];
    const { stdout } = await run(process.execPath, args, { cwd });
    assert.match(stdout, /the clean-up/u);
    writeFileSync(path.join(cwd, name), stdout);
  }
  const checks =
    "--strict --noEmit --skipLibCheck --target es2024 --module nodenext";
  const { code, stdout } = await ranOf(
    run(
      process.execPath,
      [
        path.join(NODE_MODULES, "typescript/bin/tsc"),
        ...checks.split(" "),
        "chain.mts",
        "chain.spec.ts",
      ],
      { cwd }
    )
  );
  assert.equal(stdout, "");
  assert.equal(code, 0);
});
