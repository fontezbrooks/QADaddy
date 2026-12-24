// The workflow that `qadaddy ci` writes, read with a YAML reader, and its commands run in bash. A name of a file is the only text in it
// that somebody else can choose, so nothing of one may ever be a command, a key of the YAML or an expression of GitHub.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  get,
  itemAt,
  listOf,
  recordOf,
  stringOf,
  there,
} from "../../extension/test/helpers.ts";
import { workflowText } from "../workflow.ts";
import type { Job, Workflow } from "../workflow.ts";
import {
  NO_ACTIONLINT,
  NO_YAML,
  lint,
  readYaml,
  runAsGitHub,
  runStepOf,
  stepsOf,
} from "./actions.ts";
import { ROOT, dir } from "./tool.ts";

const API: Job = {
  files: ["recordings/rooms.har.json"],
  addresses: [{ name: "BASE_URL", from: "BASE_URL" }],
  secrets: ["QADADDY_PASSWORD"],
  overrides: [],
};
const BROWSER: Job = { ...API, files: ["recordings/clicks.har.json"] };
const VALUES = {
  "vars.BASE_URL": "https://test.example.com",
  "secrets.QADADDY_PASSWORD": "marker-password",
  "runner.temp": "/tmp/runner",
};
const textOf = (more: Partial<Workflow> = {}): string =>
  workflowText({ folder: "", api: API, ...more });
const jobsOf = (text: string): Record<string, unknown> =>
  recordOf(readYaml(text).jobs, "the jobs");
const newFolder = (): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  return folder;
};
const actionOf = (
  text: string,
  job: string,
  name: string
): Record<string, unknown> =>
  there(
    stepsOf(text, job).find(({ uses }) =>
      String(uses).startsWith(`actions/${name}@`)
    ),
    `a step with ${name}`
  );

const expression = (what: string): string => `\${{ ${what} }}`;
const commandIn = (text: string): string => runStepOf(text, "api").run;

const REPORTERS = ["--", "--reporter=list,github,junit"];

// ---------- when, and with which rights ----------

test(
  "it runs on each push, once a day and by hand, and on no pull request",
  { skip: NO_YAML },
  () => {
    const on = recordOf(readYaml(textOf()).on, "the events");

    assert.deepEqual(Object.keys(on), [
      "push",
      "schedule",
      "workflow_dispatch",
    ]);
    assert.deepEqual([on.push, on.workflow_dispatch], [null, null]);
    assert.equal(listOf(on.schedule, "the schedule").length, 1);
  }
);

test(
  "the daily run starts at a minute that is not full, and the comment names the same time in UTC",
  { skip: NO_YAML },
  () => {
    const text = textOf();
    const cron = stringOf(
      get(readYaml(text), "on", "schedule", 0, "cron"),
      "the time"
    );
    const [, minute = "", hour = ""] =
      /^(?<minute>\d+) (?<hour>\d+) \* \* \*$/u.exec(cron) ?? [];

    assert.notEqual(Number(minute) % 5, 0, cron);
    assert.ok(
      text.includes(`${hour.padStart(2, "0")}:${minute.padStart(2, "0")} UTC`),
      text
    );
    assert.match(text, /# .*minute.*hour/u);
  }
);

test(
  "it may only read the repository, and the checkout keeps no key for later steps",
  { skip: NO_YAML },
  () => {
    const text = textOf({ browser: BROWSER });

    assert.deepEqual(readYaml(text).permissions, { contents: "read" });
    for (const job of ["api", "browser"]) {
      assert.equal(get(jobsOf(text), job, "permissions"), undefined);
      assert.equal(
        get(actionOf(text, job, "checkout"), "with", "persist-credentials"),
        false
      );
    }
  }
);

test(
  "one run at a time, and a run under way is never stopped, because it would leave its records behind",
  { skip: NO_YAML },
  () => {
    const { concurrency } = readYaml(textOf());

    assert.deepEqual(concurrency, {
      group: "qadaddy",
      "cancel-in-progress": false,
    });
  }
);

test(
  "the two jobs do not use the test system at the same time, and the browser test also runs after a failed API test",
  { skip: NO_YAML },
  () => {
    const { browser } = jobsOf(textOf({ browser: BROWSER }));

    assert.equal(get(browser, "needs"), "api");
    assert.equal(get(browser, "if"), "$".concat("{{ !cancelled() }}"));
  }
);

test("each job has a time limit", { skip: NO_YAML }, () => {
  const jobs = Object.values(jobsOf(textOf({ browser: BROWSER })));

  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    const minutes = Number(get(job, "timeout-minutes"));
    assert.ok(minutes > 0 && minutes <= 60, String(minutes));
  }
});

// ---------- what it uses and runs ----------

test("it uses official actions only, each by its commit with its version beside it, the same ones as this repository", () => {
  const text = textOf({ browser: BROWSER });
  const own = readdirSync(path.join(ROOT, ".github/workflows"))
    .map((name) =>
      readFileSync(path.join(ROOT, ".github/workflows", name), "utf-8")
    )
    .join("\n");
  const used = [...text.matchAll(/uses: (?<action>.*)/gu)].map(
    ([, action = ""]) => action
  );

  assert.equal(used.length, 6);
  for (const action of used) {
    assert.match(
      action,
      /^actions\/(?:checkout|setup-node|upload-artifact)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/u
    );
    assert.ok(
      action.startsWith("actions/upload-artifact@") ||
        own.includes(`uses: ${action}\n`),
      action
    );
  }
});

test(
  "without clicks there is the API test only, and no browser is installed",
  { skip: NO_YAML },
  () => {
    const text = textOf();

    assert.deepEqual(Object.keys(jobsOf(text)), ["api"]);
    assert.doesNotMatch(text, /--browser|playwright install/u);
  }
);

test(
  "with clicks the browser test is a job of its own, which installs the browser before the run",
  { skip: NO_YAML },
  () => {
    const text = textOf({ browser: BROWSER });
    const commands = stepsOf(text, "browser").flatMap(({ run }) =>
      run === undefined ? [] : [String(run)]
    );

    assert.deepEqual(Object.keys(jobsOf(text)), ["api", "browser"]);
    assert.deepEqual(commands.slice(0, 2), [
      "npm ci",
      "npx playwright install --with-deps chromium",
    ]);
    assert.match(itemAt(commands, 2), /qadaddy run --browser/u);
    assert.doesNotMatch(
      stepsOf(text, "api")
        .map(({ run }) => String(run))
        .join("\n"),
      /--browser|playwright install/u
    );
  }
);

test("it runs neither the refusal test, the second run nor the load test, and turns on no trace", () => {
  assert.doesNotMatch(
    textOf({ browser: BROWSER }),
    /--refusals|--twice|k6|trace/u
  );
});

test(
  "a project in a subfolder is installed and run there",
  { skip: NO_YAML },
  () => {
    const text = textOf({ folder: 'apps/my "web": #1' });

    assert.equal(
      get(readYaml(text), "defaults", "run", "working-directory"),
      'apps/my "web": #1'
    );
    assert.equal(readYaml(textOf()).defaults, undefined);
  }
);

// ---------- the variables ----------

test(
  "each job has the variables of its own recordings, addresses as variables and secrets as secrets",
  { skip: NO_YAML },
  () => {
    const text = textOf({
      browser: {
        ...BROWSER,
        addresses: [
          { name: "BASE_URL", from: "BASE_URL_2" },
          { name: "BASE_URL_2", from: "BASE_URL" },
        ],
        secrets: ["QADADDY_PASSWORD", "QADADDY_PIN"],
      },
    });
    const own = (job: string) =>
      Object.entries(runStepOf(text, job).env).filter(
        ([name]) => !name.startsWith("PLAYWRIGHT_")
      );

    assert.deepEqual(own("api"), [
      ["BASE_URL", expression("vars.BASE_URL")],
      ["QADADDY_PASSWORD", expression("secrets.QADADDY_PASSWORD")],
    ]);
    assert.deepEqual(own("browser"), [
      ["BASE_URL", expression("vars.BASE_URL_2")],
      ["BASE_URL_2", expression("vars.BASE_URL")],
      ["QADADDY_PASSWORD", expression("secrets.QADADDY_PASSWORD")],
      ["QADADDY_PIN", expression("secrets.QADADDY_PIN")],
    ]);
  }
);

test(
  "only the step that runs the recordings gets the secrets, not the install with the code of other people",
  { skip: NO_YAML },
  () => {
    const text = textOf({ browser: BROWSER });
    const places = text
      .split("\n")
      .filter((line) => line.includes("{{ secrets."));
    const read = readYaml(text);

    assert.equal(places.length, 2);
    assert.equal(read.env, undefined);
    for (const job of ["api", "browser"]) {
      assert.equal(get(read, "jobs", job, "env"), undefined);
      assert.ok(Object.hasOwn(runStepOf(text, job).env, "QADADDY_PASSWORD"));
    }
  }
);

for (const job of ["api", "browser"]) {
  test(
    `${job}: with all values set it runs the recordings with the three reports`,
    { skip: NO_YAML },
    async () => {
      const text = textOf({ browser: BROWSER });

      const { code, args } = await runAsGitHub(
        runStepOf(text, job),
        newFolder(),
        VALUES
      );

      assert.equal(code, 0);
      assert.deepEqual(
        args,
        job === "api"
          ? ["qadaddy", "run", "recordings/rooms.har.json", ...REPORTERS]
          : [
              "qadaddy",
              "run",
              "--browser",
              "recordings/clicks.har.json",
              ...REPORTERS,
            ]
      );
    }
  );

  for (const missing of [
    "vars.BASE_URL",
    "secrets.QADADDY_PASSWORD",
  ] as const) {
    test(
      `${job}: without ${missing} it stops before the first call and names it, and no value`,
      { skip: NO_YAML },
      async () => {
        const text = textOf({ browser: BROWSER });
        const name = missing.replace(/^\w+\./u, "");

        const { code, stdout, args } = await runAsGitHub(
          runStepOf(text, job),
          newFolder(),
          { ...VALUES, [missing]: "" }
        );

        assert.deepEqual([code, args], [1, null]);
        assert.match(
          stdout,
          new RegExp(
            `^::error [^\\n]*::[^\\n]*: ${name}\\. [^\\n]*Secrets and variables[^\\n]*\\n$`,
            "u"
          )
        );
        assert.doesNotMatch(stdout, /marker-password|test\.example\.com/u);
      }
    );
  }
}

// A recording that holds its secrets: the run takes the recorded values, and a secret that is set on GitHub wins.
const KEPT: Job = { ...API, secrets: [], overrides: ["QADADDY_PASSWORD"] };

for (const job of ["api", "browser"]) {
  test(
    `${job}: a secret that the recording holds is not asked for, and when GitHub gives '' for it the test does not get the variable at all`,
    { skip: NO_YAML },
    async () => {
      const text = textOf({
        api: KEPT,
        browser: { ...KEPT, files: BROWSER.files },
      });

      const { code, stdout, args, variables } = await runAsGitHub(
        runStepOf(text, job),
        newFolder(),
        {
          "vars.BASE_URL": "https://test.example.com",
          "runner.temp": "/tmp/runner",
        }
      );

      assert.deepEqual([code, stdout], [0, ""]);
      assert.ok(args?.includes("run"));
      assert.deepEqual(variables, { BASE_URL: "https://test.example.com" });
    }
  );

  test(
    `${job}: a secret that the recording holds and that is set on GitHub wins, and the test gets it`,
    { skip: NO_YAML },
    async () => {
      const text = textOf({
        api: KEPT,
        browser: { ...KEPT, files: BROWSER.files },
      });

      const { code, variables } = await runAsGitHub(
        runStepOf(text, job),
        newFolder(),
        VALUES
      );

      assert.equal(code, 0);
      assert.deepEqual(variables, {
        BASE_URL: "https://test.example.com",
        QADADDY_PASSWORD: "marker-password",
      });
      assert.equal(
        runStepOf(text, job).env.QADADDY_PASSWORD,
        expression("secrets.QADADDY_PASSWORD")
      );
    }
  );
}

test(
  "a secret that one recording needs and one that another holds: only the first stops the run, and only it is named",
  { skip: NO_YAML },
  async () => {
    const text = textOf({
      api: {
        ...API,
        secrets: ["QADADDY_PIN"],
        overrides: ["QADADDY_PASSWORD"],
      },
    });

    const { code, stdout, args } = await runAsGitHub(
      runStepOf(text, "api"),
      newFolder(),
      { "vars.BASE_URL": "x", "secrets.QADADDY_PASSWORD": "marker-password" }
    );

    assert.deepEqual([code, args], [1, null]);
    assert.match(stdout, /Not set on GitHub: QADADDY_PIN\. /u);
    assert.doesNotMatch(stdout, /QADADDY_PASSWORD|marker-password/u);
  }
);

test(
  "it names all values that are not set at once, by the names that they have on GitHub",
  { skip: NO_YAML },
  async () => {
    const text = textOf({
      api: {
        ...API,
        addresses: [{ name: "BASE_URL", from: "BASE_URL_2" }],
        secrets: ["QADADDY_PASSWORD", "QADADDY_PIN"],
      },
    });

    const { stdout } = await runAsGitHub(runStepOf(text, "api"), newFolder(), {
      "vars.BASE_URL": "x",
    });

    assert.match(stdout, /: BASE_URL_2 QADADDY_PASSWORD QADADDY_PIN\. /u);
  }
);

test(
  "a recording that needs no secret asks for its address only",
  { skip: NO_YAML },
  async () => {
    const text = textOf({ api: { ...API, secrets: [] } });

    const { code } = await runAsGitHub(runStepOf(text, "api"), newFolder(), {
      "vars.BASE_URL": "x",
    });

    assert.equal(code, 0);
    assert.doesNotMatch(text, /\{\{ secrets\./u);
  }
);

// ---------- the report ----------

for (const job of ["api", "browser"]) {
  test(
    `${job}: the JUnit file is kept for a short time, also after a failed run, and it is the one that the run writes`,
    { skip: NO_YAML },
    () => {
      const text = textOf({ browser: BROWSER });
      const upload = actionOf(text, job, "upload-artifact");
      const steps = stepsOf(text, job);

      assert.equal(upload.if, "$".concat("{{ !cancelled() }}"));
      assert.equal(steps.at(-1)?.uses, upload.uses);
      assert.equal(
        get(upload, "with", "path"),
        runStepOf(text, job).env.PLAYWRIGHT_JUNIT_OUTPUT_FILE
      );
      assert.match(
        String(get(upload, "with", "path")),
        /^\$\{\{ runner\.temp \}\}\/[\w-]+\.xml$/u
      );
      assert.ok(Number(get(upload, "with", "retention-days")) <= 7);
    }
  );
}

test(
  "the two jobs give their artifacts two names, or the second one could not be kept",
  { skip: NO_YAML },
  () => {
    const text = textOf({ browser: BROWSER });

    assert.notEqual(
      get(actionOf(text, "api", "upload-artifact"), "with", "name"),
      get(actionOf(text, "browser", "upload-artifact"), "with", "name")
    );
  }
);

test("no HTML report is made or kept, because it can hold the headers of a call", () => {
  assert.doesNotMatch(textOf({ browser: BROWSER }), /html/iu);
});

// ---------- names that somebody else has chosen ----------

const NASTY = [
  "my recordings/my room (1).har.json",
  "recordings/it's.har.json",
  'recordings/"quoted".har.json',
  "recordings/$(touch hacked).har.json",
  "recordings/`touch hacked`.har.json",
  "recordings/$HOME;touch hacked;.har.json",
  "recordings/'; touch hacked; echo '.har.json",
  "recordings/$".concat("{{ secrets.QADADDY_PASSWORD }}.har.json"),
  "recordings/'$".concat("{{ github.token }}'.har.json"),
  "recordings/$$".concat("{{{ 1 }}}.har.json"),
  "recordings/a: b #c.har.json",
  "recordings/back\\slash\\.har.json",
  "recordings/ends with \\",
  " recordings/space in front.har.json",
  "-rooms.har.json",
  "--browser",
  "recordings/*.har.json",
  "~/rooms.har.json",
  "recordings/会議室 Zürich.har.json",
  "!rooms & | > < ?.har.json",
];
for (const name of NASTY) {
  test(
    `a file with the name ${JSON.stringify(name)} is started by exactly that name, and nothing else runs`,
    { skip: NO_YAML },
    async () => {
      const folder = newFolder();
      const text = textOf({ api: { ...API, files: [name, "b.har.json"] } });
      const step = runStepOf(text, "api");

      const { code, args } = await runAsGitHub(step, folder, VALUES);

      const path1 = name.startsWith("-") ? `./${name}` : name;
      assert.deepEqual(
        [code, args],
        [0, ["qadaddy", "run", path1, "b.har.json", ...REPORTERS]]
      );
      assert.equal(existsSync(path.join(folder, "hacked")), false);
      assert.doesNotMatch(step.run, /\$\{\{/u);
    }
  );
}

test(
  "no name of a file changes anything else in the workflow",
  { skip: NO_YAML },
  () => {
    const plain = readYaml(textOf({ api: { ...API, files: ["a"] } }));

    for (const name of NASTY) {
      const text = textOf({ api: { ...API, files: [name] } });
      const read = JSON.stringify(readYaml(text));
      assert.equal(
        read.replace(JSON.stringify(commandIn(text)), ""),
        JSON.stringify(plain).replace(
          JSON.stringify(commandIn(textOf({ api: { ...API, files: ["a"] } }))),
          ""
        ),
        name
      );
    }
  }
);

// ---------- actionlint ----------

for (const [what, workflow] of [
  ["one job", {}],
  ["both jobs", { browser: BROWSER }],
  ["a project in a subfolder", { folder: "apps/my web", browser: BROWSER }],
] satisfies [string, Partial<Workflow>][]) {
  test(
    `actionlint finds nothing wrong with ${what}`,
    { skip: NO_ACTIONLINT },
    () => {
      assert.equal(lint(textOf(workflow)), "");
    }
  );
}

// Without its look at the shell, which only says of such names that they do nothing between these quotes. The tests above run them.
test(
  "actionlint finds no expression and no fault in the names of files with every sign",
  { skip: NO_ACTIONLINT },
  () => {
    const text = textOf({ api: { ...API, files: NASTY } });

    assert.equal(lint(text, ["-shellcheck="]), "");
  }
);
