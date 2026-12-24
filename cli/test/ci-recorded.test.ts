// `qadaddy ci` for a recording that holds its secrets: the step of the workflow, run as GitHub runs it, starts the real tool, which runs with
// the recorded values when no secret is set on GitHub (GitHub then gives ''), and with the secret when one is set. A file that an older
// version cleaned still stops before the tool starts and names the secret. All values are made up.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { NO_YAML, runAsGitHub, runStepOf } from "./actions.ts";
import {
  CHAIN,
  address,
  answerWith,
  asRecorded,
  filesIn,
  harOf,
  playerProject,
} from "./failing.ts";
import { LOCK, workflowIn } from "./repository.ts";
import { CLI, cli, clicked, makeProject, write } from "./tool.ts";

const RECORDED_PASSWORD = "recorded-pass-1";
const WRONG_PASSWORD = "wrong-made-up-value";

// The sign-in answers 401 to any other password, as a real site does.
const signInChecks = asRecorded(({ path: url, body }) =>
  url === "/api/sign-in" && !body.includes(RECORDED_PASSWORD)
    ? { status: 401, body: { error: "Wrong password" } }
    : undefined
);

/** npx, after it has noted how it was started, runs the built tool with the words after "qadaddy". */
const RUNS_THE_TOOL = `const { status } = require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(CLI)}, ...process.argv.slice(3)], { stdio: 'inherit' });
process.exitCode = status ?? 1;`;

/** `folder` as a repository with these recordings, and the workflow that `qadaddy ci` wrote there for them. */
const ciIn = async (
  folder: string,
  recordings: Record<string, string>
): Promise<string> => {
  mkdirSync(path.join(folder, ".git"));
  write(folder, "package.json", "{}");
  write(folder, "package-lock.json", LOCK);
  for (const [name, text] of Object.entries(recordings)) {
    write(folder, name, text);
  }
  const { code, stderr } = await cli(["ci", ...Object.keys(recordings)], {
    cwd: folder,
  });
  assert.equal(code, 0, stderr);
  return workflowIn(folder);
};

/** Runs the step of `job` as GitHub does, with `secrets` as they are set on GitHub. */
const runJob = (
  folder: string,
  workflow: string,
  job: string,
  secrets: Record<string, string> = {}
): ReturnType<typeof runAsGitHub> =>
  runAsGitHub(
    runStepOf(workflow, job),
    folder,
    {
      "vars.BASE_URL": address(),
      "runner.temp": path.join(folder, "tmp"),
      ...Object.fromEntries(
        Object.entries(secrets).map(([name, value]) => [
          `secrets.${name}`,
          value,
        ])
      ),
    },
    RUNS_THE_TOOL
  );

test(
  "the API test of a recording that holds its password passes on GitHub with no secret set, with the recorded password",
  { skip: NO_YAML },
  async () => {
    const folder = playerProject();
    const workflow = await ciIn(folder, {
      "rooms.har.json": harOf(CHAIN, {}, { redact: false }),
    });
    answerWith(signInChecks);

    const ran = await runJob(folder, workflow, "api");

    assert.equal(ran.code, 0, ran.stdout);
    assert.deepEqual(ran.variables, { BASE_URL: address() });
    assert.deepEqual(filesIn(folder), {});
  }
);

test(
  "a secret that is set on GitHub wins over the recorded password: a wrong one fails the API test at the sign-in",
  { skip: NO_YAML },
  async () => {
    const folder = playerProject();
    const workflow = await ciIn(folder, {
      "rooms.har.json": harOf(CHAIN, {}, { redact: false }),
    });
    answerWith(signInChecks);

    const ran = await runJob(folder, workflow, "api", {
      QADADDY_PASSWORD: WRONG_PASSWORD,
    });
    const failure = Object.values(filesIn(folder)).join("\n");

    assert.equal(ran.code, 1, ran.stdout);
    assert.equal(ran.variables?.QADADDY_PASSWORD, WRONG_PASSWORD);
    assert.match(failure, /POST \S*\/api\/sign-in/u);
    assert.match(failure, /401/u);
    assert.ok(!failure.includes(WRONG_PASSWORD));
    assert.ok(!failure.includes(RECORDED_PASSWORD));
  }
);

test(
  "the browser test of a recording that holds its password starts on GitHub with no secret set, and types the recorded one",
  { skip: NO_YAML },
  async () => {
    const folder = makeProject();
    const workflow = await ciIn(folder, {
      "a.har.json": clicked({}, { redact: false }),
    });

    const ran = await runJob(folder, workflow, "browser");

    assert.equal(ran.code, 0, ran.stdout);
    assert.deepEqual(ran.variables, { BASE_URL: address() });
    assert.ok(existsSync(path.join(folder, "launched.txt")));
    assert.match(
      readFileSync(path.join(folder, ".qadaddy/a.spec.ts"), "utf-8"),
      /const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? "demo-password";/u
    );
  }
);

for (const job of ["api", "browser"]) {
  test(
    `${job}: a recording that an older version cleaned still stops on GitHub before the tool starts, and names the secret`,
    { skip: NO_YAML },
    async () => {
      const folder = makeProject();
      const workflow = await ciIn(folder, { "a.har.json": clicked() });

      const ran = await runJob(folder, workflow, job);

      assert.deepEqual([ran.code, ran.args], [1, null]);
      assert.match(
        ran.stdout,
        /^::error [^\n]*::Not set on GitHub: QADADDY_PASSWORD\. /u
      );
    }
  );
}
