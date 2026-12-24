// The command line follows the marks of the panel for the clean-up. The real runs are in demo/tests/cli-clean-up.spec.ts.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { fromHar } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import { CHAIN, OLD } from "../../extension/test/clean-up-shared.ts";
import {
  get,
  omitted,
  parse,
  stringOf,
  there,
} from "../../extension/test/helpers.ts";
import { call } from "../../extension/test/unique-shared.ts";
import { clicked, cli, makeProject, saved, signsIn, write } from "./tool.ts";

const FILE = "room.har.json";
const FORMATS = ["playwright", "typescript", "bash", "k6"];
const ASSET_KEY = "4:DELETE";
const ROOM_KEY = "5:DELETE";
/** The same chain, and a delete of the record that was there before. */
const WITH_OLD = [...CHAIN, call(7, "DELETE", `/rooms/${OLD}`)];

const project = (cleanUp: string[], entries: Entry[] = CHAIN): string => {
  const folder = makeProject();
  const text = saved({ entries, cleanUp, untickedLinks: [] });
  write(folder, FILE, text);
  return folder;
};
const generate = async (
  cleanUp: string[],
  format: string,
  entries?: Entry[]
): Promise<{ stdout: string; stderr: string }> => {
  const ended = await cli(["generate", FILE, "--format", format], {
    cwd: project(cleanUp, entries),
  });
  assert.equal(ended.code, 0, ended.stderr);
  return ended;
};

for (const format of FORMATS) {
  test(`generate --format ${format} follows the marks in the file, and a wrong mark prints the same as none`, async () => {
    const plain = await generate([], format);
    const marked = await generate([ASSET_KEY, ROOM_KEY], format);
    assert.match(marked.stdout, /Steps 5 and 6 are the clean-up/u);
    assert.equal(marked.stderr, "");

    const wrong = ["1:POST", "0:DELETE", "99:DELETE", "x", "5:delete", ""];
    for (const marks of [wrong, []]) {
      const { stdout, stderr } = await generate(marks, format);
      assert.equal(stdout, plain.stdout);
      assert.equal(stderr, "");
    }
  });
}

test("a mark without effect is named with the reason, and the script is the one without it", async () => {
  const plain = await generate([], "bash", WITH_OLD);
  const { stdout, stderr } = await generate(["6:DELETE"], "bash", WITH_OLD);
  assert.equal(stdout, plain.stdout);
  assert.match(
    stderr,
    /^qadaddy: room\.har\.json: Step 7, DELETE \/rooms\/\*, does not run as clean-up but at its place: [^\n]+\.\n$/u
  );
});

for (const [format, name] of [
  ["browser", "browser"],
  ["refusals", "refusal"],
] as const) {
  test(`the ${name} test stays as it is, and that the marks do not count there is said`, async () => {
    const { entries } = fromHar(clicked());
    const made = there(
      entries.findLast(
        ({ request: { method, url } }) =>
          method === "POST" && url.endsWith("/api/rooms")
      ),
      "the call that makes a room"
    );
    const id = stringOf(
      get(parse(made.response?.content?.text ?? ""), "data", "id"),
      "its id"
    );
    const deletesRoom: Entry = {
      ...made,
      startedDateTime: entries.at(-1)?.startedDateTime ?? "",
      request: {
        ...omitted(made.request, "postData"),
        method: "DELETE",
        url: `${made.request.url}/${id}`,
      },
      response: { ...made.response, status: 200 },
    };
    const generated = async (cleanUp: string[]) => {
      const cwd = makeProject();
      const all = [...entries, deletesRoom];
      write(cwd, FILE, clicked({ entries: all, cleanUp }));
      const ended = await cli(["generate", FILE, "--format", format], { cwd });
      assert.equal(ended.code, 0, ended.stderr);
      return ended;
    };
    const key = `${entries.length}:DELETE`;
    const plain = await generated([]);
    const marked = await generated([key]);

    assert.equal(marked.stdout, plain.stdout);
    assert.equal(plain.stderr, signsIn(FILE));
    assert.equal(
      marked.stderr,
      `${signsIn(FILE)}qadaddy: room.har.json: The marks for clean-up do not count in the ${name} test. It deletes nothing after a failure.\n`
    );
    const wrong = await generated(["0:DELETE", "x"]);
    assert.equal(wrong.stderr, signsIn(FILE));
  });
}

test("run writes a test with the clean-up, and says which mark has no effect", async () => {
  const cwd = project([ASSET_KEY, ROOM_KEY, "6:DELETE"], WITH_OLD);
  const { code, stderr } = await cli(["run", FILE], { cwd });
  assert.equal(code, 0, stderr);
  const written = readFileSync(
    path.join(cwd, ".qadaddy/room.spec.ts"),
    "utf-8"
  );
  assert.match(written, /test\.afterEach\('Clean-up'/u);
  assert.match(stderr, /Step 7, DELETE \/rooms\/\*, does not run as clean-up/u);
});

// ---------- run --twice ----------

// Plays each run as FAKE_RUNS says: { step } is the step of the chain that fails, and `errors` are all errors of the test.
const FAKE = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const number = existsSync('runs.log') ? readFileSync('runs.log', 'utf-8').length : 0;
appendFileSync('runs.log', 'x');
const [, own] = process.argv.find((arg) => arg.startsWith('--reporter=')).split(',');
const { default: Reporter } = await import(pathToFileURL(path.resolve(own)).href);
const reporter = new Reporter();
const { step = 0, errors = [] } = JSON.parse(process.env.FAKE_RUNS)[number] ?? {};
const steps = [1, 2, 3, 4].slice(0, step || 4).map((at) => ({ title: at + '. CALL', category: 'test.step', ...(at === step ? { error: { message: errors[0] } } : {}) }));
const isFailed = errors.length > 0;
reporter.onTestEnd({ location: { file: path.resolve('.qadaddy/room.spec.ts') }, outcome: () => (isFailed ? 'unexpected' : 'expected') },
  { retry: 0, status: isFailed ? 'failed' : 'passed', steps, errors: errors.map((message) => ({ message })) });
reporter.onEnd();
process.exitCode = isFailed ? 1 : 0;
`;
interface FakeRun {
  step?: number;
  errors?: string[];
}
const twice = async (
  runs: FakeRun[]
): Promise<{ code: unknown; verdict: string }> => {
  const cwd = project([ASSET_KEY, ROOM_KEY]);
  write(cwd, "node_modules/@playwright/test/cli.mjs", FAKE);
  write(
    cwd,
    "node_modules/@playwright/test/package.json",
    '{"name":"@playwright/test","exports":{".":"./index.js","./cli":"./cli.mjs"}}'
  );
  const { code, stderr } = await cli(["run", "--twice", FILE], {
    cwd,
    env: { FAKE_RUNS: JSON.stringify(runs) },
  });
  return {
    code,
    verdict: there(stderr.trim().split("\n").at(-1), "a line"),
  };
};
const REFUSED = "Error: The server answered 409: {}\n\n";
const LEFT =
  "Error: Not deleted: step 5, DELETE /assets/0190a7c4, got 500.\nNot deleted: step 6, DELETE /rooms/0190a7c5, got 500.";

test("--twice names the recorded number of a clean-up call that fails, and says of no step that it was not tried", async () => {
  const second = await twice([{}, { errors: [LEFT] }]);
  assert.equal(second.code, 1);
  assert.equal(
    second.verdict,
    "qadaddy: room.har.json: Step 5, DELETE /assets/*, passed the first time, and the second run got 500 in the clean-up, so its record can still be there. All steps before the clean-up passed both times."
  );

  const first = await twice([{ errors: [LEFT] }]);
  assert.equal(first.code, 1);
  assert.match(
    first.verdict,
    /fails already the first time\. Step 5, DELETE \/assets\/\*, got 500 in the clean-up, so its record can still be there\./u
  );
});

test("--twice names the step of the chain that fails, also when the clean-up fails after it, and does not count the clean-up among the steps that were not tried", async () => {
  const { code, verdict } = await twice([
    {},
    { step: 2, errors: [REFUSED, LEFT] },
  ]);
  assert.equal(code, 1);
  assert.match(
    verdict,
    /Step 2, POST \/rooms, works once: the second run got 409\./u
  );
  assert.match(verdict, /The 2 steps after it were not tried a second time/u);

  const last = await twice([{}, { step: 4, errors: [REFUSED] }]);
  assert.match(last.verdict, /Step 4, GET \/rooms\/\*, works once/u);
  assert.doesNotMatch(last.verdict, /not tried/u);
});

test("--twice passes when both runs and their clean-up pass", async () => {
  const { code, verdict } = await twice([{}, {}]);
  assert.equal(code, 0);
  assert.match(verdict, /passed both times/u);
});
