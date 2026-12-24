// The command line makes its scripts as the panel does: a file that holds its secrets gives scripts whose variables have the recorded values
// as their defaults, and a variable that is set wins. A file that an older version cleaned still asks for each variable. All values are
// made up.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  GENERATORS,
  chainOf,
  fromHar,
  refusalTest,
  typedValues,
  usedCleanUps,
} from "../../extension/lib/recording.ts";
import {
  CHAIN,
  asRecorded,
  fileOf,
  harOf,
  runAgainst,
  section,
} from "./failing.ts";
import { cli, makeProject, saved, write } from "./tool.ts";

const FORMATS = ["typescript", "bash", "playwright", "k6"] as const;
const RECORDED_PASSWORD = "recorded-pass-1";
const WRONG_PASSWORD = "wrong-made-up-value";

/** The script the panel makes of this file, with the options of extension/panel.ts. */
const panelScript = (
  text: string,
  format: (typeof FORMATS)[number]
): string => {
  const recording = fromHar(text);
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS[format](steps, activeLinks, {
    redact: recording.isCleaned,
    skipFields: recording.skipFields,
    typed: typedValues(recording),
    cleanUp: usedCleanUps(recording),
  });
};

const generated = async (text: string, format: string): Promise<string> => {
  const folder = makeProject();
  const { code, stdout, stderr } = await cli(
    ["generate", write(folder, "rooms.har.json", text), "--format", format],
    { cwd: folder }
  );
  assert.equal(code, 0, stderr);
  return stdout;
};

// The sign-in answers 401 to any other password, as a real site does.
const signInChecks = asRecorded(({ path: url, body }) =>
  url === "/api/sign-in" && !body.includes(RECORDED_PASSWORD)
    ? { status: 401, body: { error: "Wrong password" } }
    : undefined
);

test("generate prints the same script as the panel for a file that holds its secrets, in each format", async () => {
  const text = saved({}, { redact: false });
  assert.equal(fromHar(text).isCleaned, false);

  for (const format of FORMATS) {
    const stdout = await generated(text, format);

    assert.equal(stdout, panelScript(text, format), format);
    assert.match(stdout, /demo-password/u, format);
    assert.doesNotMatch(stdout, /missing\("QADADDY_PASSWORD"\)/u, format);
  }
});

test("generate still asks for each variable of a file that an older version cleaned, and holds no recorded value", async () => {
  const text = saved();
  assert.equal(fromHar(text).isCleaned, true);

  for (const format of FORMATS) {
    const stdout = await generated(text, format);

    assert.equal(stdout, panelScript(text, format), format);
    assert.doesNotMatch(stdout, /demo-password/u, format);
    assert.match(stdout, /QADADDY_PASSWORD/u, format);
  }
  assert.match(
    await generated(text, "bash"),
    /\$\{QADADDY_PASSWORD:\?/u,
    "bash stops and names the variable"
  );
});

test("run passes with no QADADDY_ variable set when the file holds the recorded password", async () => {
  const ran = await runAgainst(signInChecks, {
    recordings: { "rooms.har.json": harOf(CHAIN, {}, { redact: false }) },
    env: { QADADDY_PASSWORD: undefined },
  });

  assert.equal(ran.code, 0, `${ran.stdout}${ran.stderr}`);
  assert.deepEqual(ran.files, {});
});

test("a QADADDY_PASSWORD that is set wins over the recorded one: a wrong one fails the run at the sign-in", async () => {
  const ran = await runAgainst(signInChecks, {
    recordings: { "rooms.har.json": harOf(CHAIN, {}, { redact: false }) },
    env: { QADADDY_PASSWORD: WRONG_PASSWORD },
  });
  const text = fileOf(ran);

  assert.match(section(text, 1), /POST \S*\/api\/sign-in/u);
  assert.match(section(text, 1), /401/u);
  assert.ok(!text.includes(WRONG_PASSWORD));
  assert.ok(!text.includes(RECORDED_PASSWORD));
});

test("run of a file that an older version cleaned stops before it starts and names the variable", async () => {
  const folder = makeProject();
  write(folder, "rooms.har.json", harOf(CHAIN));

  const { code, stdout, stderr } = await cli(["run", "rooms.har.json"], {
    cwd: folder,
    env: { QADADDY_PASSWORD: undefined },
  });

  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(
    stderr,
    /^qadaddy: Not set in the environment: QADADDY_PASSWORD\./u
  );
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});

test("the test that run writes for a file with its secrets reads each variable with the recorded value as default", async () => {
  const ran = await runAgainst(signInChecks, {
    recordings: { "rooms.har.json": harOf(CHAIN, {}, { redact: false }) },
    env: { QADADDY_PASSWORD: undefined },
  });
  const spec = readFileSync(
    path.join(ran.folder, ".qadaddy", "rooms.spec.ts"),
    "utf-8"
  );

  assert.match(
    spec,
    /QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? "recorded-pass-1"/u
  );
});

// ---------- the refusal test ----------

test("generate --format refusals signs the first account in with the recorded values, and the second still from the environment", async () => {
  const text = saved({}, { redact: false });
  const stdout = await generated(text, "refusals");

  assert.equal(stdout, refusalTest(fromHar(text), { redact: false }).text);
  assert.match(stdout, /demo-password/u);
  assert.doesNotMatch(stdout, /missing\("QADADDY_PASSWORD"\)/u);
  assert.match(
    stdout,
    /const QADADDY_PASSWORD_2 = process\.env\.QADADDY_PASSWORD_2 \?\? '';/u
  );
});

test("run --refusals of a file with its secrets starts with no QADADDY_PASSWORD, and still names the second account it lacks", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved({}, { redact: false }));

  const { code, stderr } = await cli(["run", "--refusals", "a.har.json"], {
    cwd: folder,
    env: {
      QADADDY_PASSWORD: undefined,
      QADADDY_EMAIL_2: undefined,
      QADADDY_PASSWORD_2: undefined,
    },
  });

  assert.equal(code, 0, stderr);
  assert.match(
    stderr,
    /NOT tested as another user: .*Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2/u
  );
  assert.ok(existsSync(path.join(folder, ".qadaddy", "a.spec.ts")));
});

test("run --refusals of a file that an older version cleaned stops before it starts and names QADADDY_PASSWORD", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());

  const { code, stdout, stderr } = await cli(
    ["run", "--refusals", "a.har.json"],
    { cwd: folder, env: { QADADDY_PASSWORD: undefined } }
  );

  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(
    stderr,
    /^qadaddy: Not set in the environment: QADADDY_PASSWORD\./u
  );
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});
