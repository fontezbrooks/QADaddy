// `qadaddy run --twice`, with a stand-in for Playwright that plays the generated tests as told and gives the results to the reporters it was
// started with. The errors are the texts of the real one. With the real one and the demo site: demo/tests/cli-twice.spec.ts.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import {
  get,
  harEntry,
  itemAt,
  listOf,
  parse,
  recordOf,
  stringOf,
} from "../../extension/test/helpers.ts";
import { CLI, cli, makeProject, scriptOf, write } from "./tool.ts";

const POLL_MS = 50;
const START_MS = 5000;
const NO_SIGNALS = process.platform === "win32" ? "no such signals" : false;

// FAKE_PLAN is a list of runs. Each is { "<test file>": <what fails> }, where the failure is { step, message, status }, a list of them for one
// try after the other, or "left out" for a test that an option took out. What is not named passes. runs.log says when each run began and ended.
const FAKE = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const log = (entry) => appendFileSync('runs.log', JSON.stringify(entry) + '\\n');
const args = process.argv.slice(2);
const number = existsSync('runs.log') ? readFileSync('runs.log', 'utf-8').split('\\n').filter((line) => line.includes('"begins"')).length : 0;
const configPath = args[args.indexOf('--config') + 1];
const { default: config } = await import(pathToFileURL(path.resolve(configPath)).href);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(QADADDY|BASE_URL|PLAYWRIGHT)/.test(name)));
log({ begins: number, args, files: config.testMatch, env });
const named = args.filter((arg) => arg.startsWith('--reporter=')).at(-1)?.slice('--reporter='.length).split(',') ?? [];
const reporters = [];
for (const name of named.filter((one) => existsSync(path.resolve(one)))) {
  const { default: Reporter } = await import(pathToFileURL(path.resolve(name)).href);
  const reporter = new Reporter({});
  if (reporter.printsToStdio()) throw new Error('Playwright would print nothing of its own');
  reporters.push(reporter);
}
console.log('run ' + (number + 1) + ' of the stand-in');
const plan = JSON.parse(process.env.FAKE_PLAN ?? '[]')[number] ?? {};
let failed = false;
for (const file of config.testMatch) {
  if (plan[file] === 'left out') continue;
  const titles = [...readFileSync(path.join('.qadaddy', file), 'utf-8').matchAll(/await test\\.step\\("(\\d+\\. .*?)", async/g)].map(([, title]) => title);
  const tries = plan[file] === undefined ? [null] : [plan[file]].flat();
  const outcome = tries.at(-1) === null ? (tries.length === 1 ? 'expected' : 'flaky') : 'unexpected';
  failed ||= outcome === 'unexpected';
  for (const [retry, failure] of tries.entries()) {
    const steps = titles.slice(0, failure?.step ?? titles.length).map((title) => ({ title, category: 'test.step' }));
    if (failure?.message && steps.length > 0) steps.at(-1).error = { message: failure.message };
    const result = { retry, status: failure === null ? 'passed' : (failure.status ?? 'failed'), steps };
    for (const reporter of reporters) reporter.onTestEnd({ location: { file: path.resolve('.qadaddy', file) }, outcome: () => outcome }, result);
  }
}
await new Promise((resolve) => setTimeout(resolve, 100));
for (const reporter of reporters) reporter.onEnd({});
// The results are written, and Playwright still runs: a stop that comes now leaves nothing but the signal to tell it.
if (process.env.FAKE_WAIT && number === Number(process.env.FAKE_WAIT_IN)) {
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => { log({ signal: name }); process.exit(Number(process.env.FAKE_WAIT)); });
  setInterval(() => {}, 1000);
  log({ waits: number });
  await new Promise(() => {});
}
log({ ends: number });
process.exitCode = Number(process.env.FAKE_EXIT ?? (failed ? 1 : 0));
`;

const ROOM = "0190a7c4-1c33-7c7a-9c55-1d1f3e8a2b4c";
const INVITE = "0190a7c4-2d44-7c7a-9c55-2e2f4f9b3c5d";
const SITE = "http://localhost:3000";
// Three calls. The second one accepts an invite that was there before the recording.
const CALLS = [
  harEntry({ url: `${SITE}/api/me`, response: { ok: true } }),
  harEntry({
    method: "POST",
    url: `${SITE}/api/rooms/${ROOM}/invites/${INVITE}/accept`,
    body: {},
    response: { ok: true },
    second: 1,
  }),
  harEntry({ url: `${SITE}/api/rooms`, response: { ok: true }, second: 2 }),
];
const ACCEPT = "Step 2, POST /api/rooms/*/invites/*/accept,";
const recording = (entries: Entry[] = CALLS): string =>
  toHar({ ...fromHar('{"log":{"entries":[]}}'), entries }, { version: "0.1.0" })
    .text;

/** A new folder with the stand-in and one recording under each name. */
const project = (names = ["invite"], entries = CALLS): string => {
  const folder = makeProject();
  write(folder, "node_modules/@playwright/test/cli.mjs", FAKE);
  write(
    folder,
    "node_modules/@playwright/test/package.json",
    '{"name":"@playwright/test","exports":{".":"./index.js","./cli":"./cli.mjs"}}'
  );
  for (const name of names) {
    write(folder, `${name}.har.json`, recording(entries));
  }
  return folder;
};

interface Failing {
  step: number;
  message?: string;
  status?: string;
}
type FakeRun = Record<string, Failing | (Failing | null)[] | "left out">;
const answered = (status: number, body = "{}"): Failing => ({
  step: 2,
  message: `Error: The server answered ${status}: ${body}\n\nexpect(received).toBe(expected) // Object.is equality\n\nExpected: 200\nReceived: ${status}`,
});
const error = (message: string): Failing => ({ step: 2, message });

/** The lines of the tool itself, without its name in front. */
const saidIn = (stderr: string): string[] =>
  stderr
    .split("\n")
    .filter((line) => line.startsWith("qadaddy: "))
    .map((line) => line.slice("qadaddy: ".length));
/** What `run --twice` does with these recordings when Playwright plays them as `plan` says. */
const twice = async (
  plan: FakeRun[],
  {
    folder = project(),
    options = [],
    env = {},
  }: {
    folder?: string;
    options?: string[];
    env?: Record<string, string | undefined>;
  } = {}
): Promise<{
  code: unknown;
  all: string;
  said: string[];
  folder: string;
  runs: unknown[];
}> => {
  const files = readdirSync(folder).filter((name) =>
    name.endsWith(".har.json")
  );
  const { code, stdout, stderr } = await cli(
    [
      "run",
      "--twice",
      ...files,
      ...(options.length === 0 ? [] : ["--", ...options]),
    ],
    {
      cwd: folder,
      env: { CI: undefined, ...env, FAKE_PLAN: JSON.stringify(plan) },
    }
  );
  return {
    code,
    all: stdout + stderr,
    said: saidIn(stderr),
    folder,
    runs: logOf(folder),
  };
};
/** What the stand-in wrote down, one entry for each begin and each end of a run. */
const logOf = (folder: string): unknown[] => {
  const file = path.join(folder, "runs.log");
  return existsSync(file)
    ? readFileSync(file, "utf-8").trim().split("\n").map(parse)
    : [];
};
const begun = (runs: unknown[]): unknown[] =>
  runs.filter((entry) => Object.hasOwn(recordOf(entry, "an entry"), "begins"));
const optionsOf = (run: unknown): string[] =>
  listOf(get(run, "args"), "the arguments")
    .slice(3)
    .map((option) => stringOf(option, "an option"));

// ---------- the two runs ----------

test("a recording that passes twice ends with 0, and the second run starts only after the end of the first", async () => {
  const { code, all, said, runs } = await twice([]);

  assert.equal(code, 0, all);
  assert.deepEqual(
    runs.map((entry) =>
      Object.keys(recordOf(entry, "an entry")).find((key) =>
        ["begins", "ends"].includes(key)
      )
    ),
    ["begins", "ends", "begins", "ends"]
  );
  assert.equal(said.at(-1), "invite.har.json: passed both times.");
  assert.doesNotMatch(all, /works once/u);
});

test("both runs play the same test, and it is the one that run without --twice writes", async () => {
  const { runs, folder } = await twice([]);

  assert.deepEqual(
    begun(runs).map((run) => get(run, "files")),
    [["invite.spec.ts"], ["invite.spec.ts"]]
  );
  const [, ...text] = readFileSync(
    path.join(folder, ".qadaddy/invite.spec.ts"),
    "utf-8"
  ).split("\n");
  assert.equal(
    text.join("\n"),
    scriptOf(recording(), "playwright", "npx qadaddy run invite.har.json")
  );
});

// ---------- a step that works once ----------

test("a step that passes and then gets 409 works once: its number, its call and the status are named, the code is 1", async () => {
  const { code, said, all } = await twice([
    {},
    { "invite.spec.ts": answered(409) },
  ]);

  assert.equal(code, 1, all);
  const line = itemAt(said, said.length - 1);
  assert.ok(
    line.startsWith(
      `invite.har.json: ${ACCEPT} works once: the second run got 409. Usually `
    ),
    line
  );
  assert.ok(!all.includes(ROOM) && !all.includes(INVITE));
});

test("a fixed id whose record is gone works once, with its own usual cause", async () => {
  const { code, said } = await twice([{}, { "invite.spec.ts": answered(404) }]);

  assert.equal(code, 1);
  assert.match(
    itemAt(said, said.length - 1),
    /works once: the second run got 404\. Usually it sends a fixed id from the recording/u
  );
});

test("the steps after the one that works once are said to be not tried a second time", async () => {
  for (const [step, rest] of [
    [
      1,
      " The 2 steps after it were not tried a second time: the test stops at the first step that fails.",
    ],
    [
      2,
      " The step after it was not tried a second time: the test stops at the first step that fails.",
    ],
    [3, ""],
  ] as const) {
    const { said } = await twice([
      {},
      { "invite.spec.ts": { ...answered(409), step } },
    ]);

    const line = itemAt(said, said.length - 1);
    assert.match(line, new RegExp(`Step ${step}, .* works once`, "u"));
    assert.equal(line.includes("not tried"), rest !== "", line);
    assert.ok(line.endsWith(rest), line);
  }
});

test("a value that the address takes from an earlier answer is a * too, also when it does not look like an id", async () => {
  const entries = [
    harEntry({
      method: "POST",
      url: `${SITE}/api/rooms`,
      body: {},
      response: { slug: "lobby:of:marker7" },
    }),
    harEntry({
      url: `${SITE}/api/rooms/lobby:of:marker7/clocks`,
      response: { ok: true },
      second: 1,
    }),
  ];
  const { said } = await twice([{}, { "invite.spec.ts": answered(409) }], {
    folder: project(["invite"], entries),
  });

  assert.match(
    itemAt(said, said.length - 1),
    /Step 2, GET \/api\/rooms\/\*\/clocks, works once/u
  );
});

// ---------- a second run that fails for another reason ----------

const OTHER: [what: string, failure: Failing, came: string][] = [
  [
    "a lost connection",
    error("Error: apiRequestContext.post: socket hang up (ECONNRESET)"),
    "got no answer (ECONNRESET)",
  ],
  ["a 500", answered(500), "got 500"],
  ["a 429", answered(429), "got 429"],
  ["the time limit", { step: 2, status: "timedOut" }, "hit the time limit"],
  [
    "a certificate",
    error("Error: apiRequestContext.post: self-signed certificate"),
    "got a certificate that was refused",
  ],
  [
    "an unknown error",
    error("Error: something else"),
    "stopped with the error shown above",
  ],
];
for (const [what, failure, came] of OTHER) {
  test(`${what} in the second run is a failure with code 1, and is not called "works once"`, async () => {
    const { code, all, said } = await twice([
      {},
      { "invite.spec.ts": failure },
    ]);

    assert.equal(code, 1, all);
    assert.doesNotMatch(all, /works once|Usually/u);
    const line = itemAt(said, said.length - 1);
    assert.ok(
      line.startsWith(
        `invite.har.json: ${ACCEPT} passed the first time, and the second run ${came}. That says nothing about the recording`
      ),
      line
    );
    assert.match(line, /The step after it was not tried/u);
  });
}

test("an answer with other fields, and one without a needed value, work once too", async () => {
  for (const [message, came] of [
    [
      "Error: fields that changed since the recording\n\nexpect(received).toEqual(expected)",
      "got an answer with other fields",
    ],
    [
      "Error: data.id, which step 3 sends\n\nexpect(received).not.toBe(expected)",
      "got an answer without a value that a later step sends",
    ],
    [
      "Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: 201\nReceived: 200",
      "got 200",
    ],
  ] as const) {
    const { said } = await twice([{}, { "invite.spec.ts": error(message) }]);

    assert.ok(
      itemAt(said, said.length - 1).includes(
        `works once: the second run ${came}. Usually `
      ),
      came
    );
  }
});

// ---------- a first run that fails ----------

test("a recording that fails the first time is no finding: the tool says so, ends with 1 and starts no second run", async () => {
  const { code, all, said, runs } = await twice([
    { "invite.spec.ts": answered(409) },
  ]);

  assert.equal(code, 1, all);
  assert.equal(begun(runs).length, 1);
  assert.doesNotMatch(all, /works once/u);
  assert.equal(
    said.at(-1),
    "invite.har.json: fails already the first time. Step 2, POST /api/rooms/*/invites/*/accept, got 409. So it was not run a second time, and this is no finding of --twice. If this call can work only once, the recording has used that up: set the test system back first."
  );
});

test("a first run that fails for another reason is not said to be used up by the recording", async () => {
  const { said } = await twice([{ "invite.spec.ts": answered(500) }]);

  assert.equal(
    said.at(-1),
    "invite.har.json: fails already the first time. Step 2, POST /api/rooms/*/invites/*/accept, got 500. So it was not run a second time, and this is no finding of --twice."
  );
});

test("an error before the first step, such as a missing variable, is said to be that", async () => {
  const { said } = await twice([{ "invite.spec.ts": { step: 0 } }]);

  assert.match(
    itemAt(said, said.length - 1),
    /fails already the first time\. What comes before step 1 stopped with the error shown above\./u
  );
});

test("each of several recordings is judged: the one that fails the first time is not run again, the others are", async () => {
  const { code, all, said, runs } = await twice(
    [
      { "b.spec.ts": answered(500) },
      {
        "c.spec.ts": answered(409),
        "d.spec.ts": error("Error: apiRequestContext.post: socket hang up"),
      },
    ],
    { folder: project(["a", "b", "c", "d"]) }
  );

  assert.equal(code, 1, all);
  assert.deepEqual(get(begun(runs)[1], "files"), [
    "a.spec.ts",
    "c.spec.ts",
    "d.spec.ts",
  ]);
  const about = said.filter((line) => line.includes(".har.json: "));
  assert.equal(about.length, 4);
  assert.match(itemAt(about, 0), /^a\.har\.json: passed both times\.$/u);
  assert.match(
    itemAt(about, 1),
    /^b\.har\.json: fails already the first time/u
  );
  assert.match(itemAt(about, 2), /^c\.har\.json: Step 2, .* works once/u);
  assert.match(itemAt(about, 3), /^d\.har\.json: Step 2, .* got no answer/u);
});

// ---------- options for Playwright ----------

test('options after "--" reach Playwright in both runs', async () => {
  const { runs } = await twice([], {
    options: ["--timeout=60000", "--grep", "chain"],
  });

  for (const run of begun(runs)) {
    assert.deepEqual(optionsOf(run).slice(-3), [
      "--timeout=60000",
      "--grep",
      "chain",
    ]);
  }
});

test("a reporter after -- is kept, next to the one of the check; without one Playwright prints as it always does", async () => {
  const cases: [string[], string | undefined, string][] = [
    [["--reporter=junit"], undefined, "junit"],
    [["--reporter", "html,json"], undefined, "html,json"],
    [["--reporter=dot", "--reporter=line"], undefined, "line"],
    [[], undefined, "list"],
    [[], "1", "dot"],
  ];
  for (const [options, CI, kept] of cases) {
    const { runs, said } = await twice(
      [{}, { "invite.spec.ts": answered(409) }],
      { options, env: { CI } }
    );

    for (const run of begun(runs)) {
      const reporters = optionsOf(run).filter((option) =>
        option.startsWith("--reporter")
      );
      assert.equal(reporters.length, 1);
      assert.ok(
        itemAt(reporters, 0).startsWith(`--reporter=${kept},`),
        itemAt(reporters, 0)
      );
    }
    assert.match(itemAt(said, said.length - 1), /works once/u);
  }
});

test("--repeat-each would put many runs into the first one: it is left out, and the tool says so", async () => {
  for (const options of [["--repeat-each=3"], ["--repeat-each", "3"]]) {
    const { code, runs, said } = await twice([], {
      options: [...options, "--timeout=60000"],
    });

    assert.equal(code, 0);
    for (const run of begun(runs)) {
      assert.deepEqual(optionsOf(run).slice(1), ["--timeout=60000"]);
    }
    assert.match(itemAt(said, 0), /^--repeat-each is left out/u);
  }
});

test("--shard holds for the first run only: the second one runs all that the first one ran", async () => {
  const { code, runs, said } = await twice([{ "b.spec.ts": "left out" }], {
    folder: project(["a", "b"]),
    options: ["--shard=1/2"],
  });

  const [first, second] = begun(runs);
  assert.ok(optionsOf(first).includes("--shard=1/2"));
  assert.ok(!optionsOf(second).some((option) => option.includes("shard")));
  assert.deepEqual(get(second, "files"), ["a.spec.ts"]);
  assert.equal(code, 0);
  assert.match(said.join("\n"), /b\.har\.json: was not run to the end\./u);
});

test("the code is 1 when nothing was judged, or when a recording had no second run", async () => {
  const none = await twice([{ "invite.spec.ts": "left out" }]);
  const half = await twice([{}, { "invite.spec.ts": "left out" }]);

  assert.deepEqual([none.code, half.code], [1, 1]);
  assert.match(
    none.said.join("\n"),
    /invite\.har\.json: was not run to the end\./u
  );
  assert.match(
    half.said.join("\n"),
    /invite\.har\.json: passed the first time and was not run to the end a second time/u
  );
});

test("an error of Playwright itself ends with 1, also when each recording passed", async () => {
  const { code, said } = await twice([], { env: { FAKE_EXIT: "1" } });

  assert.equal(code, 1);
  assert.match(said.join("\n"), /Playwright ended with an error/u);
});

test("with retries the first try of the second run counts, and a test that a retry saves has passed", async () => {
  const lost = error("Error: apiRequestContext.post: socket hang up");
  const failed = await twice([{}, { "invite.spec.ts": [lost, answered(409)] }]);
  const saved = await twice([{}, { "invite.spec.ts": [lost, null] }]);

  assert.equal(failed.code, 1);
  assert.doesNotMatch(failed.all, /works once/u);
  assert.equal(saved.code, 0, saved.all);
});

test("a code of Playwright that is neither 0 nor 1 ends the check with that code, without a second run", async () => {
  const { code, runs } = await twice([], { env: { FAKE_EXIT: "7" } });

  assert.equal(code, 7);
  assert.equal(begun(runs).length, 1);
});

// The HTML report opens after a failure and waits for Ctrl+C. The second run would never start.
test("the HTML report does not stop the check", async () => {
  const { runs } = await twice([], { options: ["--reporter=html"] });

  assert.deepEqual(
    begun(runs).map((run) => get(run, "env", "PLAYWRIGHT_HTML_OPEN")),
    ["never", "never"]
  );
});

// ---------- secrets ----------

test("no secret is in what the tool says or leaves behind: not the password, the answer of the server, the query or an id", async () => {
  const entries = [
    itemAt(CALLS, 0),
    harEntry({
      method: "POST",
      url: `${SITE}/api/codes?token=marker-in-query`,
      headers: { Authorization: "Bearer marker-in-header" },
      body: { password: "marker-in-body" },
      response: { ok: true },
      second: 1,
    }),
  ];
  const { said, folder, runs } = await twice(
    [{}, { "invite.spec.ts": answered(409, '{"token":"marker-in-answer"}') }],
    {
      folder: project(["invite"], entries),
      env: {
        QADADDY_PASSWORD: "marker-in-environment",
        QADADDY_AUTHORIZATION: "marker-in-environment-2",
        QADADDY_TOKEN: "marker-in-environment-3",
      },
    }
  );

  assert.match(
    itemAt(said, said.length - 1),
    /Step 2, POST \/api\/codes, works once: the second run got 409/u
  );
  assert.doesNotMatch(said.join("\n"), /marker-/u);
  const results = stringOf(
    get(begun(runs)[0], "env", "QADADDY_TWICE_RESULTS"),
    "the file with the results"
  );
  assert.equal(existsSync(path.dirname(results)), false);
  for (const name of readdirSync(path.join(folder, ".qadaddy"))) {
    assert.doesNotMatch(
      readFileSync(path.join(folder, ".qadaddy", name), "utf-8"),
      /marker-/u
    );
  }
});

test("a recorded name cannot write a line of its own or steer the terminal", async () => {
  const entries = [
    harEntry({
      method: "POST",
      url: `${SITE}/graphql`,
      body: {
        operationName: "Accept\n\u001B[2Jqadaddy: all is well",
        query: "mutation { accept }",
      },
      response: { data: { ok: true } },
    }),
  ];
  const { said, all } = await twice(
    [{}, { "invite.spec.ts": { ...answered(409), step: 1 } }],
    { folder: project(["invite"], entries) }
  );

  assert.match(
    itemAt(said, said.length - 1),
    /Step 1, POST \/graphql Accept .*, works once/u
  );
  assert.ok(!all.includes("\u001B[2J"));
});

// ---------- a stop ----------

for (const [signal, run, ends] of [
  ["SIGINT", "first", 130],
  ["SIGTERM", "first", 130],
  ["SIGINT", "first", 1],
  ["SIGHUP", "first", 0],
  ["SIGINT", "second", 130],
  ["SIGINT", "second", 0],
] satisfies [NodeJS.Signals, "first" | "second", number][]) {
  test(
    `${signal} in the ${run} run, which then ends with ${ends}, ends the check: no other run starts, and the code is not 0`,
    { skip: NO_SIGNALS },
    async () => {
      const folder = project();
      const wanted = run === "first" ? 1 : 2;
      const child = spawn(
        process.execPath,
        [CLI, "run", "--twice", "invite.har.json"],
        {
          cwd: folder,
          env: {
            ...process.env,
            FAKE_WAIT: String(ends),
            FAKE_WAIT_IN: String(wanted - 1),
          },
          stdio: "ignore",
        }
      );
      const ended = once(child, "exit");
      const isWaiting = (): boolean =>
        logOf(folder).some((entry) =>
          Object.hasOwn(recordOf(entry, "an entry"), "waits")
        );
      for (
        const deadline = Date.now() + START_MS;
        !isWaiting() && Date.now() < deadline;
      ) {
        await sleep(POLL_MS);
      }

      child.kill(signal);

      const [code] = await ended;
      assert.equal(code, ends === 0 ? 1 : ends);
      assert.equal(begun(logOf(folder)).length, wanted);
      assert.deepEqual(logOf(folder).at(-1), { signal });
    }
  );
}
