// The load test on the demo site with the real k6, small: 3 users for 3 seconds. k6 is no part of this repository, so without it these tests
// are skipped. The tests in extension/test run the same script with a stand-in. Run alone:
//   node --test tests/cli-load-test.spec.ts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { get, removeAfter } from "../../extension/test/helpers.ts";
import { auth, makeClient } from "./api-client.ts";
import { recordSession } from "./clean-up-recording.ts";
import { itemsOf, ranOf } from "./reading.ts";
import { DEMO_USER, PASSWORD_ONLY, cleanEnv, run } from "./replay-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
/** What k6 ends with when a limit was crossed. */
const LIMIT_CROSSED = 99;

const hasK6 = (): boolean => {
  try {
    execFileSync("k6", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const skip = hasK6()
  ? false
  : "needs k6: https://grafana.com/docs/k6/latest/set-up/install-k6/";

let dir: string;
let app: Site;

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-load-test-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  // Each token call gives a new session, so a user that sent the cookie of another one would be refused.
  app = await start(path.join(dir, "demo.db"), {
    AUTH_RATE_LIMIT: "off",
    AUTH_ROTATE_SESSION: "on",
  });
});
after(() => removeAfter(dir, () => app?.stop()));

/** How many rooms and assets the demo user has. */
const countRecords = async (): Promise<number> => {
  const { cookie } = await auth(app.base, "/sign-in/email", DEMO_USER);
  const client = makeClient(app.base, cookie);
  let count = 0;
  for (const kind of ["rooms", "assets"]) {
    const { json } = await client("GET", `/api/${kind}`);
    count += itemsOf(get(json, "data")).length;
  }
  return count;
};

/** Runs the load test of a session on the site, and gives how many records it left behind. A file that holds the password needs no variable. */
const load = async (options: Parameters<typeof recordSession>[2]) => {
  const recording = path.join(dir, "session.har.json");
  writeFileSync(recording, await recordSession(app.base, DEMO_USER, options));
  const made = ["generate", recording, "--format", "k6"];
  const { stdout: script } = await run(process.execPath, [CLI, ...made]);
  const file = path.join(dir, "load.ts");
  writeFileSync(file, script);
  const atStart = await countRecords();

  const { code, stdout, stderr } = await ranOf(
    run("k6", ["run", "--no-color", "--quiet", file], {
      env: {
        ...cleanEnv,
        ...(options?.isKept ? {} : PASSWORD_ONLY),
        QADADDY_LOAD_USERS: "3",
        QADADDY_LOAD_TIME: "3s",
        K6_NO_USAGE_REPORT: "true",
      },
    })
  );

  const printed = stdout + stderr;
  const rounds = /\biterations\.*: (?<count>\d+)/u.exec(printed)?.groups?.count;
  return {
    code,
    printed,
    rounds: Number(rounds),
    left: (await countRecords()) - atStart,
  };
};

test(
  "each round signs in with the recorded password, makes its own records and deletes them, so the site has as many as before",
  { skip },
  async () => {
    const { code, printed, rounds, left } = await load({ isKept: true });

    assert.equal(code, 0, printed);
    assert.ok(rounds >= 3, printed);
    assert.equal(left, 0);
    assert.ok(!printed.includes(DEMO_USER.password));
  }
);

test(
  "a step that fails in each round ends the test with an error and is named, and the records are deleted all the same",
  { skip },
  async () => {
    const { code, printed, left } = await load({ isBroken: true });

    assert.equal(code, LIMIT_CROSSED, printed);
    assert.match(printed, /Step 08\. GET \/api\/rooms\/.+: got 404\./u);
    assert.equal(left, 0);
  }
);

test(
  "without a mark and with a failing step, each round leaves its two records behind",
  { skip },
  async () => {
    const { rounds, left } = await load({ isBroken: true, cleanUp: [] });

    assert.equal(left, rounds * 2);
  }
);
