// `qadaddy ci` with the real Playwright: a session is recorded on the demo site, the command writes the workflow, and the step that runs
// the recordings is started as GitHub starts it, with the values put in. GitHub gives '' for a secret that is not set. What stands in the workflow is tested in cli/test/workflow.test.ts.
// Needs no browser. Run alone:
//   node --test tests/cli-ci.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { NO_YAML, filledIn, runStepOf } from "../../cli/test/actions.ts";
import { removeAfter } from "../../extension/test/helpers.ts";
import { recordSession } from "./clean-up-recording.ts";
import { ranOf } from "./reading.ts";
import { DEMO_USER, cleanEnv, run } from "./replay-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const FILE = "session.har.json";
const { BASE_URL: ignoredBase, CI: ignoredCi, ...env } = cleanEnv;

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-ci-e2e-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(path.join(dir, "app.db"), { AUTH_RATE_LIMIT: "off" });
});
after(() => removeAfter(dir, () => app?.stop()));

/** A repository with the recording, Playwright and the tool in it, so that npx finds both without the network. */
const makeRepository = (recording: string): string => {
  const cwd = path.join(dir, randomUUID());
  const bin = path.join(cwd, "node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(path.join(cwd, ".git"));
  symlinkSync(
    path.join(NODE_MODULES, "@playwright"),
    path.join(cwd, "node_modules/@playwright")
  );
  const tool = path.join(bin, "qadaddy");
  writeFileSync(tool, `#!/bin/sh\nexec '${process.execPath}' '${CLI}' "$@"\n`);
  chmodSync(tool, 0o755);
  writeFileSync(path.join(cwd, "package.json"), '{"private":true}');
  writeFileSync(path.join(cwd, FILE), recording);
  return cwd;
};

interface Job {
  code: unknown;
  printed: string;
  /** The text of the JUnit file, or null when there is none. */
  results: string | null;
}
/** Writes the workflow for a recording, and runs the step of its API job with these values of GitHub. */
const runJob = async (
  recording: string,
  values: Record<string, string>
): Promise<Job> => {
  const cwd = makeRepository(recording);
  await run(process.execPath, [CLI, "ci", FILE], { cwd, env });
  const step = runStepOf(
    readFileSync(path.join(cwd, ".github/workflows/qadaddy.yml"), "utf-8"),
    "api"
  );
  const all = { ...values, "runner.temp": cwd };
  writeFileSync(path.join(cwd, "step.sh"), filledIn(step.run, all));
  const variables = Object.fromEntries(
    Object.entries(step.env).map(([name, text]) => [name, filledIn(text, all)])
  );
  const { code, stdout, stderr } = await ranOf(
    run("bash", ["-e", "step.sh"], { cwd, env: { ...env, ...variables } })
  );
  const file = path.join(cwd, "api-test.xml");
  return {
    code,
    printed: stdout + stderr,
    results: existsSync(file) ? readFileSync(file, "utf-8") : null,
  };
};

test(
  "the API job passes with the values of GitHub, and the password is in no output and not in the JUnit file",
  { skip: NO_YAML },
  async () => {
    const { code, printed, results } = await runJob(
      await recordSession(app.base, DEMO_USER),
      {
        "vars.BASE_URL": app.base,
        "secrets.QADADDY_PASSWORD": DEMO_USER.password,
      }
    );

    assert.equal(code, 0, printed);
    assert.match(printed, /1 passed/u);
    assert.match(String(results), /<testsuites .*tests="1" failures="0"/u);
    assert.ok(!(printed + String(results)).includes(DEMO_USER.password));
  }
);

test(
  "a step that fails ends the API job with an error, a comment for GitHub that names it, and a JUnit file with it",
  { skip: NO_YAML },
  async () => {
    const { code, printed, results } = await runJob(
      await recordSession(app.base, DEMO_USER, { isBroken: true }),
      {
        "vars.BASE_URL": app.base,
        "secrets.QADADDY_PASSWORD": DEMO_USER.password,
      }
    );

    assert.equal(code, 1, printed);
    assert.match(printed, /^::error .*404/mu);
    assert.match(String(results), /<testsuites .*tests="1" failures="1"/u);
    assert.match(String(results), /404/u);
    assert.ok(!(printed + String(results)).includes(DEMO_USER.password));
  }
);

test(
  "without the password on GitHub the API job stops before the first call and names it",
  { skip: NO_YAML },
  async () => {
    const { code, printed, results } = await runJob(
      await recordSession(app.base, DEMO_USER),
      { "vars.BASE_URL": app.base }
    );

    assert.equal(code, 1, printed);
    assert.match(
      printed,
      /^::error title=Nothing was sent::.*QADADDY_PASSWORD/mu
    );
    assert.equal(results, null);
  }
);

test(
  "a recording that holds its password: the API job passes with no secret set on GitHub, and the password is in no output",
  { skip: NO_YAML },
  async () => {
    const { code, printed, results } = await runJob(
      await recordSession(app.base, DEMO_USER, { isKept: true }),
      { "vars.BASE_URL": app.base }
    );

    assert.equal(code, 0, printed);
    assert.match(printed, /1 passed/u);
    assert.match(String(results), /<testsuites .*tests="1" failures="0"/u);
    assert.ok(!(printed + String(results)).includes(DEMO_USER.password));
  }
);

test(
  "a recording that holds its password: a secret that is set on GitHub wins, so a wrong one fails the API job at the sign-in",
  { skip: NO_YAML },
  async () => {
    const wrong = "wrong-made-up-value";
    const { code, printed } = await runJob(
      await recordSession(app.base, DEMO_USER, { isKept: true }),
      { "vars.BASE_URL": app.base, "secrets.QADADDY_PASSWORD": wrong }
    );

    assert.equal(code, 1, printed);
    assert.match(printed, /^::error .*sign-in.*401/mu);
    assert.ok(!printed.includes(DEMO_USER.password));
    assert.ok(!printed.includes(wrong));
  }
);
