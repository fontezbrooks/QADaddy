// `qadaddy ci`: what it writes into a project and what it says. It runs the built tool in a folder that looks like a repository. What stands
// in the workflow itself is tested in workflow.test.ts.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { cleanUps, fromHar } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import {
  API,
  at,
  click,
  open,
  recordingOf,
} from "../../extension/test/browser-recordings.ts";
import { CHAIN } from "../../extension/test/clean-up-shared.ts";
import { itemAt, harEntry } from "../../extension/test/helpers.ts";
import { SHOP } from "../../extension/test/k6-shared.ts";
import {
  NO_YAML,
  lint,
  NO_ACTIONLINT,
  readYaml,
  runStepOf,
} from "./actions.ts";
import {
  FILE,
  LOCK,
  READS,
  filesOf,
  harOf,
  makeRepository,
  variablesOf,
  workflowIn,
} from "./repository.ts";
import { cli, clicked, dir, makeProject, saved, write } from "./tool.ts";

// ---------- what it writes ----------

test(
  "it writes the workflow for one recording, says what it runs and when, and starts nothing",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({ "recordings/rooms.har.json": READS });

    const { code, stdout, stderr } = await cli(
      ["ci", "recordings/rooms.har.json"],
      { cwd: folder }
    );

    assert.deepEqual([code, stderr], [0, ""]);
    assert.deepEqual(filesOf(folder, "api"), ["recordings/rooms.har.json"]);
    assert.match(
      stdout,
      /^Wrote \.github\/workflows\/qadaddy\.yml\. .*each push.*each day at 05:17 UTC.*by hand/u
    );
    assert.match(stdout, /API test: recordings\/rooms\.har\.json\n/u);
    assert.match(
      stdout,
      /Then commit \.github\/workflows\/qadaddy\.yml, package\.json, package-lock\.json and the recordings\.\n$/u
    );
    assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
    assert.deepEqual(readdirSync(path.join(folder, ".github/workflows")), [
      "qadaddy.yml",
    ]);
  }
);

test(
  "several recordings: all are in the API test, and only those with clicks in the browser test",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "a.har.json": saved(),
      "recordings/b.har.json": clicked(),
      "c.har.json": saved(),
    });

    const { code, stdout } = await cli(
      ["ci", "a.har.json", "recordings/b.har.json", "c.har.json"],
      { cwd: folder }
    );

    assert.equal(code, 0);
    assert.deepEqual(filesOf(folder, "api"), [
      "a.har.json",
      "recordings/b.har.json",
      "c.har.json",
    ]);
    assert.deepEqual(filesOf(folder, "browser"), ["recordings/b.har.json"]);
    assert.match(stdout, /Browser test: recordings\/b\.har\.json\n/u);
  }
);

test("without clicks there is no browser test", { skip: NO_YAML }, async () => {
  const folder = makeRepository({ "a.har.json": saved() });

  const { stdout } = await cli(["ci", "a.har.json"], { cwd: folder });

  assert.doesNotMatch(stdout + workflowIn(folder), /browser/iu);
});

test(
  "clicks that give no browser test, from before there were locators, give no job, and it says why",
  { skip: NO_YAML },
  async () => {
    const { actions, ...rest } = fromHar(clicked());
    const old = {
      ...rest,
      actions: actions.map((action) => ({ ...action, locator: undefined })),
    };
    const folder = makeRepository({ "a.har.json": harOf(old) });

    const { code, stderr } = await cli(["ci", "a.har.json"], { cwd: folder });

    assert.equal(code, 0);
    assert.match(
      stderr,
      /^qadaddy: a\.har\.json: No browser test: .*no locator.*\n/u
    );
    assert.doesNotMatch(workflowIn(folder), /browser/iu);
  }
);

// ---------- the variables ----------

/** The variables that a generated test stops without: the ones with no recorded value. */
const neededBy = (script: string): string[] =>
  [...script.matchAll(/process\.env\.(?<name>\w+) \?\? missing\(/gu)].map(
    ([, name = ""]) => name
  );
const addressesIn = (script: string): string[] =>
  [...script.matchAll(/process\.env\.(?<name>BASE_URL\w*)/gu)].map(
    ([, name = ""]) => name
  );

const SECRET_HEADERS = ["X-Api-Key", "X-Session-Id", "X-Webhook-Token"].map(
  (name, index) => ({
    name,
    value: `marker-header-${index}-0123456789abcdef`,
  })
);
for (const [what, text] of [
  [
    "none",
    harOf(recordingOf([harEntry({ method: "GET", url: `${API}/rooms` })], [])),
  ],
  ["one", saved()],
  [
    "many",
    harOf(
      recordingOf(
        [
          harEntry({
            method: "POST",
            url: `${API}/sign-in`,
            body: {
              email: "a@example.com",
              password: "marker-password",
              pin: "marker-pin",
            },
          }),
          {
            ...harEntry({ method: "GET", url: `${API}/rooms` }),
            request: {
              method: "GET",
              url: `${API}/rooms?api_key=marker-query`,
              headers: SECRET_HEADERS,
            },
          },
        ],
        []
      )
    ),
  ],
] as const) {
  test(
    `the secrets in the file and in the list are the ones that the test of the run stops without: ${what}`,
    { skip: NO_YAML },
    async () => {
      const folder = makeRepository({ "a.har.json": text });
      const script = await cli(["generate", "a.har.json"], { cwd: folder });

      const { stdout } = await cli(["ci", "a.har.json"], { cwd: folder });

      const needed = neededBy(script.stdout);
      const own = variablesOf(folder, "api");
      assert.equal(needed.length > 1, what === "many");
      assert.deepEqual(Object.keys(own), [
        ...addressesIn(script.stdout),
        ...needed,
      ]);
      for (const name of needed) {
        assert.equal(own[name], `\${{ secrets.${name} }}`);
        assert.match(stdout, new RegExp(`^ {2}Secret {3}${name}$`, "mu"));
      }
      assert.equal(stdout.match(/^ {2}Secret /gmu)?.length ?? 0, needed.length);
      assert.match(stdout, /Settings, Secrets and variables, Actions/u);
    }
  );
}

test(
  "a secret that only the second recording needs is in both jobs, and once in the list",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "a.har.json": READS,
      "b.har.json": clicked(),
    });

    const { stdout } = await cli(["ci", "a.har.json", "b.har.json"], {
      cwd: folder,
    });

    for (const job of ["api", "browser"]) {
      assert.equal(
        variablesOf(folder, job).QADADDY_PASSWORD,
        "$".concat("{{ secrets.QADADDY_PASSWORD }}")
      );
    }
    assert.equal(
      stdout.match(/^ {2}Secret {3}QADADDY_PASSWORD$/gmu)?.length,
      1
    );
  }
);

test("no recorded value of a secret is in the file or in what is printed, also when the recording holds it", async () => {
  const text = harOf(recordingOf(SHOP, []), false);
  const folder = makeRepository({ "a.har.json": text });
  const markers = [...new Set(text.match(/marker-[\w-]+/gu))];

  const { code, stdout, stderr } = await cli(["ci", "a.har.json"], {
    cwd: folder,
    env: { QADADDY_PASSWORD: "marker-set-now" },
  });

  assert.equal(code, 0);
  assert.ok(markers.length > 2, markers.join(" "));
  for (const marker of [...markers, "marker-set-now"]) {
    assert.equal(
      (stdout + stderr + workflowIn(folder)).includes(marker),
      false,
      marker
    );
  }
});

test(
  "a recording that holds its secrets: none is asked for, each is passed when it is set, and it says who can read them once committed",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "a.har.json": clicked({}, { redact: false }),
    });

    const { code, stdout, stderr } = await cli(["ci", "a.har.json"], {
      cwd: folder,
    });

    assert.equal(code, 0);
    for (const job of ["api", "browser"]) {
      assert.equal(
        variablesOf(folder, job).QADADDY_PASSWORD,
        "$".concat("{{ secrets.QADADDY_PASSWORD }}")
      );
      assert.doesNotMatch(
        runStepOf(workflowIn(folder), job).run,
        /missing="\$missing QADADDY_PASSWORD"/u
      );
    }
    assert.doesNotMatch(stdout, /^ {2}Secret {3}QADADDY_PASSWORD$/mu);
    assert.match(
      stdout,
      /^ {2}Secret {3}QADADDY_PASSWORD \(optional: the run takes the recorded value unless it is set\)$/mu
    );
    assert.match(
      stderr,
      /^qadaddy: a\.har\.json: It holds its recorded passwords, cookies and tokens\. Once it is committed, whoever can read the repository can read them, /mu
    );
    assert.equal(
      (stdout + stderr + workflowIn(folder)).includes("demo-password"),
      false
    );
  }
);

test(
  "a recording that an older version cleaned gives no warning about what it holds",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({ "a.har.json": clicked() });

    const { stdout, stderr } = await cli(["ci", "a.har.json"], { cwd: folder });

    assert.match(stdout, /^ {2}Secret {3}QADADDY_PASSWORD$/mu);
    assert.doesNotMatch(stderr, /It holds its recorded/u);
  }
);

// ---------- where it writes ----------

test(
  "started in a subfolder it writes into the root of the repository, and the paths start at the project",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({ "recordings/rooms.har.json": saved() });
    const cwd = path.join(folder, "recordings");

    const { code, stdout } = await cli(["ci", "rooms.har.json"], { cwd });

    assert.equal(code, 0);
    assert.deepEqual(filesOf(folder, "api"), ["recordings/rooms.har.json"]);
    assert.equal(readYaml(workflowIn(folder)).defaults, undefined);
    assert.match(stdout, /^Wrote \.\.\/\.github\/workflows\/qadaddy\.yml\./u);
    assert.equal(existsSync(path.join(cwd, ".github")), false);
  }
);

test(
  "a project in a subfolder, with its own package-lock.json, runs there",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "apps/my web/package-lock.json": LOCK,
      "apps/my web/tests/a.har.json": saved(),
      "recordings/b.har.json": saved(),
    });

    const { code } = await cli(
      ["ci", "a.har.json", "../../../recordings/b.har.json"],
      { cwd: path.join(folder, "apps/my web/tests") }
    );

    assert.equal(code, 0);
    assert.deepEqual(readYaml(workflowIn(folder)).defaults, {
      run: { "working-directory": "apps/my web" },
    });
    assert.deepEqual(filesOf(folder, "api"), [
      "tests/a.har.json",
      "../../recordings/b.har.json",
    ]);
  }
);

test(
  "a package of a workspace has no package-lock.json of its own, so the root is installed",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "apps/web/package.json": "{}",
      "apps/web/a.har.json": READS,
    });

    const { stderr } = await cli(["ci", "a.har.json"], {
      cwd: path.join(folder, "apps/web"),
    });

    assert.equal(stderr, "");
    assert.deepEqual(filesOf(folder, "api"), ["apps/web/a.har.json"]);
  }
);

test(
  "an absolute path and a link to a recording in the repository work",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "recordings/a.har.json": saved(),
      "recordings/b.har.json": saved(),
    });
    symlinkSync("b.har.json", path.join(folder, "recordings/link.har.json"));

    const { code } = await cli(
      [
        "ci",
        path.join(folder, "recordings/a.har.json"),
        "recordings/link.har.json",
      ],
      { cwd: folder }
    );

    assert.equal(code, 0);
    assert.deepEqual(filesOf(folder, "api"), [
      "recordings/a.har.json",
      "recordings/b.har.json",
    ]);
  }
);

test(
  "a name that differs in case from the one on the disk is written as it is on the disk, because Linux tells them apart",
  { skip: NO_YAML },
  async (t) => {
    const folder = makeRepository({ "recordings/Rooms.har.json": saved() });
    if (!existsSync(path.join(folder, "recordings/rooms.har.json"))) {
      t.skip("this disk tells the two names apart itself");
      return;
    }

    await cli(["ci", "recordings/rooms.har.json"], { cwd: folder });

    assert.deepEqual(filesOf(folder, "api"), ["recordings/Rooms.har.json"]);
  }
);

test(
  "a name with every sign gives a workflow that actionlint can read",
  { skip: NO_ACTIONLINT },
  async () => {
    const name = "recordings/it's $(id) `id` $".concat(
      '{{ secrets.A }} "x" #.har.json'
    );
    const folder = makeRepository({ [name]: saved() });

    const { code } = await cli(["ci", name], { cwd: folder });

    assert.equal(code, 0);
    assert.equal(lint(workflowIn(folder), ["-shellcheck="]), "");
  }
);

// ---------- what it refuses ----------

/** Starts the tool, which has to end with 2, one line and nothing written. */
const refused = async (
  args: string[],
  cwd: string,
  root = cwd
): Promise<string> => {
  const had = existsSync(path.join(root, ".github"));
  const { code, stdout, stderr } = await cli(["ci", ...args], { cwd });

  assert.deepEqual([code, stdout], [2, ""], stderr);
  assert.match(stderr, /^qadaddy: [^\n]*\n$/u);
  assert.equal(existsSync(path.join(root, ".github")), had);
  return stderr;
};

test("a workflow that is there already: nothing is changed, and the file is named", async () => {
  const folder = makeRepository({
    "a.har.json": saved(),
    [FILE]: "name: mine\n",
  });

  const said = await refused(["a.har.json"], folder);

  assert.match(
    said,
    /\.github\/workflows\/qadaddy\.yml is there already, so nothing was written/u
  );
  assert.equal(workflowIn(folder), "name: mine\n");
  assert.deepEqual(readdirSync(path.join(folder, ".github/workflows")), [
    "qadaddy.yml",
  ]);
});

test("a second call changes nothing either", async () => {
  const folder = makeRepository({
    "a.har.json": saved(),
    "b.har.json": saved(),
  });
  await cli(["ci", "a.har.json"], { cwd: folder });
  const before = workflowIn(folder);

  await refused(["b.har.json"], folder);

  assert.equal(workflowIn(folder), before);
});

test("a link at the place of the workflow is not followed", async () => {
  const folder = makeRepository({ "a.har.json": saved() });
  mkdirSync(path.join(folder, ".github/workflows"), { recursive: true });
  symlinkSync(path.join(folder, "elsewhere.yml"), path.join(folder, FILE));

  assert.match(await refused(["a.har.json"], folder), /is there already/u);
  assert.equal(existsSync(path.join(folder, "elsewhere.yml")), false);
});

test("other workflows stay as they are", async () => {
  const folder = makeRepository({
    "a.har.json": saved(),
    ".github/workflows/test.yml": "name: mine\n",
  });

  const { code } = await cli(["ci", "a.har.json"], { cwd: folder });

  assert.equal(code, 0);
  assert.equal(
    readFileSync(path.join(folder, ".github/workflows/test.yml"), "utf-8"),
    "name: mine\n"
  );
});

test("a folder that is in no git repository", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());

  assert.match(
    await refused(["a.har.json"], folder),
    /not in a git repository.*git init/u
  );
});

test("a recording outside the repository, also by a link, and one in another repository", async () => {
  const folder = makeRepository({
    "a.har.json": saved(),
    "other/b.har.json": saved(),
    "other/.git": "gitdir: x",
  });
  const outside = write(dir, "outside.har.json", saved());
  symlinkSync(path.join(dir, outside), path.join(folder, "link.har.json"));

  for (const file of [
    `../${outside}`,
    path.join(dir, outside),
    "link.har.json",
    "other/b.har.json",
  ]) {
    const said = await refused(["a.har.json", file], folder);
    assert.ok(
      said.includes(
        `${file} is not in this repository, so GitHub would not have it`
      ),
      said
    );
  }
});

test("two links whose recordings have one name, so that the run on GitHub would refuse them", async () => {
  const folder = makeRepository({
    "a/one.har.json": READS,
    "b/one.har.json": READS,
  });
  symlinkSync("a/one.har.json", path.join(folder, "first.har.json"));
  symlinkSync("b/one.har.json", path.join(folder, "second.har.json"));

  const said = await refused(["first.har.json", "second.har.json"], folder);

  assert.match(
    said,
    /a\/one\.har\.json and .*b\/one\.har\.json would both become one\.spec\.ts\. Rename one\.\n$/u
  );
});

for (const [what, name] of [
  ["a line end", "a\nrun: id.har.json"],
  ["a carriage return", "a\rb.har.json"],
  ["an escape sign", "a\u001B[31m.har.json"],
  ["a line separator", "a\u2028b.har.json"],
] as const) {
  test(`a name with ${what} is refused, and what is said of it is one plain line`, async () => {
    const folder = makeRepository({ [name]: saved() });

    const said = await refused([name], folder);

    assert.match(
      said,
      /^qadaddy: a [^\n]*: The name has a line end or another control character in it\. Rename the file first\.\n$/u
    );
    assert.doesNotMatch(said.trimEnd(), /[\p{Cc}\u2028\u2029]/u);
  });
}

test("a folder of the project whose name GitHub would work out", async () => {
  const name = "$".concat("{{ github.token }}");
  const folder = makeRepository({
    [`${name}/package-lock.json`]: LOCK,
    [`${name}/a.har.json`]: saved(),
  });

  const said = await refused(["a.har.json"], path.join(folder, name), folder);

  assert.match(
    said,
    /folder .* cannot stand in a workflow\. Rename it first\./u
  );
});

const isRoot = process.getuid?.() === 0;
test(
  "a folder that cannot be written to",
  { skip: isRoot && "root can write everywhere" },
  async (t) => {
    const folder = makeRepository({ "a.har.json": saved() });
    chmodSync(folder, 0o555);
    t.after(() => chmodSync(folder, 0o755));

    assert.match(
      await refused(["a.har.json"], folder),
      /\.github\/workflows\/qadaddy\.yml cannot be written here \(EACCES\)/u
    );
  }
);

test("a file in the place of a folder", async () => {
  const folder = makeRepository({ "a.har.json": saved() });
  writeFileSync(path.join(folder, ".github"), "mine");

  const { code, stderr } = await cli(["ci", "a.har.json"], { cwd: folder });

  assert.equal(code, 2);
  assert.match(
    stderr,
    /^qadaddy: \.github\/workflows\/qadaddy\.yml cannot be written here \((?:EEXIST|ENOTDIR)\)\.\n$/u
  );
  assert.equal(readFileSync(path.join(folder, ".github"), "utf-8"), "mine");
});

// ---------- what it warns of ----------

/** The marks for all DELETE calls, as the panel saves them. */
const deletesOf = (entries: Entry[]): string[] =>
  cleanUps(recordingOf(entries, [])).map(({ key }) => key);
const said = async (text: string): Promise<string> => {
  const folder = makeRepository({ "a.har.json": text });
  const { code, stderr } = await cli(["ci", "a.har.json"], { cwd: folder });
  assert.equal(code, 0);
  return stderr;
};

test("a recording that leaves records behind: it says how many each run leaves, and what helps", async () => {
  const stderr = await said(harOf(recordingOf(CHAIN.slice(0, 4), [])));

  assert.match(
    stderr,
    /^qadaddy: a\.har\.json: Each run of the API test leaves 2 records behind, on each push and each day\. .*use as clean-up.*\n$/u
  );
});

test("one record is one record", async () => {
  assert.match(
    await said(harOf(recordingOf(CHAIN.slice(0, 2), []))),
    /leaves 1 record behind/u
  );
});

test("a recording whose DELETE calls are not marked: the records stay when a step fails", async () => {
  const stderr = await said(harOf(recordingOf(CHAIN, [])));

  assert.match(
    stderr,
    /^qadaddy: a\.har\.json: Each run of the API test makes 2 records, and deletes them only when no step fails\. .*use as clean-up.*\n$/u
  );
});

test("a recording whose API test cannot pass: it says so and names the two steps", async () => {
  const room = "5d1e9b3c-7a42-4c1e-9f60-2b8d4e6f1a35";
  const action = harEntry({
    method: "POST",
    url: `${API}/events`,
    headers: { "Next-Action": "abc" },
    response: { id: room },
  });
  const uses = harEntry({ method: "GET", url: `${API}/rooms/${room}` });

  const stderr = await said(harOf(recordingOf([action, uses], [])));

  assert.match(
    stderr,
    /^qadaddy: a\.har\.json: The API test cannot pass\. .*step 2.*step 1.*\n$/iu
  );
  assert.ok(!stderr.includes(room));
});

test("a recording with marks for the clean-up of all its records needs no warning", async () => {
  assert.equal(
    await said(harOf(recordingOf(CHAIN, [], { cleanUp: deletesOf(CHAIN) }))),
    ""
  );
});

test("a recording that only reads or only signs in needs no warning", async () => {
  assert.equal(await said(harOf(recordingOf(SHOP.slice(0, 2), []))), "");
});

test("writes that were not answered with 201: it says that the number is not known", async () => {
  const entry = harEntry({
    method: "POST",
    url: `${API}/rooms`,
    body: { name: "x" },
  });

  assert.match(
    await said(harOf(recordingOf([entry], []))),
    /^qadaddy: a\.har\.json: The recording does not say how many records each run of the API test leaves behind: .*201 Created.*\n$/u
  );
});

test("the browser test follows no marks, so its records are counted on their own", async () => {
  const entries = CHAIN.map((entry, index) => ({
    ...entry,
    startedDateTime: at(5 + index),
  }));
  const recording = recordingOf(entries, [open(1), click(4.9, "Create")], {
    cleanUp: deletesOf(entries),
  });

  const stderr = await said(harOf(recording));

  assert.match(
    stderr,
    /Each run of the browser test makes 2 records, and deletes them only when no step fails\./u
  );
  assert.doesNotMatch(stderr, /run of the API test/u);
});

for (const [what, lock, missing] of [
  ["no package-lock.json", null, "qadaddy and @playwright/test"],
  [
    "one without the tool",
    JSON.stringify({ packages: { "node_modules/@playwright/test": {} } }),
    "qadaddy",
  ],
  [
    "one without Playwright",
    JSON.stringify({ packages: { "node_modules/qadaddy": {} } }),
    "@playwright/test",
  ],
] as const) {
  test(`${what}: the workflow is written, and it says that the install on GitHub would fail`, async () => {
    const folder = makeProject();
    mkdirSync(path.join(folder, ".git"));
    write(folder, "a.har.json", saved());
    if (lock !== null) {
      write(folder, "package-lock.json", lock);
    }

    const { code, stderr } = await cli(["ci", "a.har.json"], { cwd: folder });

    assert.equal(code, 0);
    assert.match(
      stderr,
      new RegExp(
        `^qadaddy: .*package-lock\\.json.* ${missing.replace("/", "\\/")}[, ].*npm install -D qadaddy @playwright/test`,
        "mu"
      )
    );
  });
}

test(
  "the workflow of each saved recording of the tests has its one or two jobs and nothing in it that is undefined",
  { skip: NO_YAML },
  async () => {
    const folder = makeRepository({
      "a.har.json": saved(),
      "b.har.json": clicked(),
    });

    await cli(["ci", "a.har.json", "b.har.json"], { cwd: folder });

    assert.doesNotMatch(workflowIn(folder), /undefined|null|\[object/u);
    assert.equal(itemAt(filesOf(folder, "browser"), 0), "b.har.json");
  }
);
