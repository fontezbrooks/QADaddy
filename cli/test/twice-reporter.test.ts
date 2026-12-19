// What the reporter of `qadaddy run --twice` keeps of a test that failed. The error texts are the ones that @playwright/test 1.50.0 and
// 1.66.0 gave for a generated test, letter by letter. demo/tests/cli-twice.spec.ts runs it inside the real Playwright.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { get, parse } from "../../extension/test/helpers.ts";
import TwiceReporter, { RESULTS_FILE } from "../twice-reporter.ts";
import type { Attempt, Outcome } from "../twice-reporter.ts";

const dir = mkdtempSync(path.join(tmpdir(), "qadaddy-reporter-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const ESC = "\u001B";
const EXPECT = `${ESC}[2mexpect(${ESC}[22m${ESC}[31mreceived${ESC}[39m${ESC}[2m).${ESC}[22m`;
const toBe = (wanted: string, got: string): string =>
  `${EXPECT}toBe${ESC}[2m(${ESC}[22m${ESC}[32mexpected${ESC}[39m${ESC}[2m) // Object.is equality${ESC}[22m\n\nExpected: ${ESC}[32m${wanted}${ESC}[39m\nReceived: ${ESC}[31m${got}${ESC}[39m`;
const refused = (status: number, body: string): string =>
  `Error: The server answered ${status}: ${body}\n\n${toBe("200", String(status))}`;
const FIELDS = `Error: fields that changed since the recording\n\n${EXPECT}toEqual${ESC}[2m(${ESC}[22m${ESC}[32mexpected${ESC}[39m${ESC}[2m) // deep equality${ESC}[22m\n\n${ESC}[32m- Expected  - 1${ESC}[39m\n${ESC}[31m+ Received  + 3${ESC}[39m\n\n${ESC}[32m- Array []${ESC}[39m\n${ESC}[31m+ Array [${ESC}[39m\n${ESC}[31m+   "gone is missing",${ESC}[39m\n${ESC}[31m+ ]${ESC}[39m`;
const VALUE = `Error: data.id, which step 3 sends\n\n${EXPECT}not.toBe${ESC}[2m(${ESC}[22m${ESC}[32mexpected${ESC}[39m${ESC}[2m) // Object.is equality${ESC}[22m\n\nExpected: not ${ESC}[32m""${ESC}[39m`;

/** One try of a test with steps. The last one failed with `message`, or without one when it is missing. */
const attempt = (
  message: string | undefined,
  {
    status = "failed",
    retry = 0,
    errors = [],
  }: { status?: string; retry?: number; errors?: string[] } = {}
): Attempt => ({
  status,
  retry,
  errors: errors.map((text) => ({ message: text })),
  steps: [
    { title: "Before Hooks", category: "hook" },
    { title: "1. GET /api/first", category: "test.step" },
    { title: "left out: a page of Next.js", category: "test.step.skip" },
    {
      title: "3. POST /api/last",
      category: "test.step",
      ...(message === undefined ? {} : { error: { message } }),
    },
    { title: "After Hooks", category: "hook" },
  ],
});

/** What the reporter writes down after these tries of one test. */
const keptOf = (
  attempts: Attempt[],
  outcome: Outcome = "unexpected"
): { text: string; kept: unknown } => {
  const file = path.join(dir, randomUUID());
  process.env[RESULTS_FILE] = file;
  const reporter = new TwiceReporter();
  const played = {
    location: { file: "/project/.qadaddy/rooms.spec.ts" },
    outcome: () => outcome,
  };
  for (const one of attempts) {
    reporter.onTestEnd(played, one);
  }
  reporter.onEnd();
  const text = existsSync(file) ? readFileSync(file, "utf-8") : "{}";
  return { text, kept: get(parse(text), "rooms.spec.ts") ?? {} };
};

const ONCE: [what: string, message: string, came: string][] = [
  ["a 409", refused(409, '{"error":"taken"}'), "got 409"],
  ["a 400", refused(400, "{}"), "got 400"],
  ["a 401", refused(401, "{}"), "got 401"],
  ["a 404", refused(404, "{}"), "got 404"],
  ["a 410", refused(410, "{}"), "got 410"],
  ["a 422", refused(422, "{}"), "got 422"],
  [
    "another success than the recorded one",
    `Error: ${toBe("201", "200")}`,
    "got 200",
  ],
  ["an answer with other fields", FIELDS, "got an answer with other fields"],
  [
    "an answer without a needed value",
    VALUE,
    "got an answer without a value that a later step sends",
  ],
];
for (const [what, message, came] of ONCE) {
  test(`${what} has a usual cause to name: the site answered, and other than the first time`, () => {
    const { kept } = keptOf([attempt(message)]);

    assert.equal(get(kept, "step"), 3);
    assert.equal(get(kept, "came"), came);
    assert.match(String(get(kept, "cause")), /^Usually .*\.$/u);
  });
}

test("a record that is gone has another usual cause than one that is there already", () => {
  const causes = [404, 409].map((status) =>
    get(keptOf([attempt(refused(status, "{}"))]).kept, "cause")
  );

  assert.match(String(causes[0]), /fixed id/u);
  assert.doesNotMatch(String(causes[1]), /fixed id/u);
});

const OTHER: [what: string, message: string, came: string][] = [
  ["a 500", refused(500, "{}"), "got 500"],
  ["a 503", refused(503, "busy"), "got 503"],
  ["a 408", refused(408, "{}"), "got 408"],
  ["a 429", refused(429, "{}"), "got 429"],
  [
    "a lost connection, as 1.66 says it,",
    "Error: apiRequestContext.post: socket hang up (ECONNRESET)",
    "got no answer (ECONNRESET)",
  ],
  [
    "a lost connection, as 1.50 says it,",
    "Error: apiRequestContext.post: socket hang up",
    "got no answer",
  ],
  [
    "a site that is off",
    "Error: apiRequestContext.post: connect ECONNREFUSED 127.0.0.1:4871",
    "got no answer (ECONNREFUSED)",
  ],
  [
    "a certificate",
    "Error: apiRequestContext.post: self-signed certificate",
    "got a certificate that was refused",
  ],
  [
    "an error nobody knows",
    "Error: something else",
    "stopped with the error shown above",
  ],
];
for (const [what, message, came] of OTHER) {
  test(`${what} has no cause in the recording`, () => {
    assert.deepEqual(keptOf([attempt(message)]).kept, {
      step: 3,
      came,
      cause: null,
    });
  });
}

test("the time limit has no cause in the recording, with the error that 1.66 gives the step and without one as in 1.50", () => {
  for (const message of [
    "Error: apiRequestContext.get: Request context disposed.",
    undefined,
  ]) {
    assert.deepEqual(
      keptOf([attempt(message, { status: "timedOut" })]).kept,
      { step: 3, came: "hit the time limit", cause: null },
      message
    );
  }
});

test("an error before the first step has the number 0", () => {
  const { kept } = keptOf([{ status: "failed", retry: 0, steps: [] }]);

  assert.deepEqual(kept, {
    step: 0,
    came: "stopped with the error shown above",
    cause: null,
  });
});

test("what the server wrote in its answer is not kept, and cannot pass for another answer", () => {
  const body =
    '{"token":"marker-secret"}\n\nexpect(received).toBe(expected)\n\nReceived: 200\nThe server answered 404: ';

  const { text, kept } = keptOf([attempt(refused(500, body))]);

  assert.doesNotMatch(text, /marker-secret/u);
  assert.equal(get(kept, "came"), "got 500");
});

test("a test that passed is kept as passed, also when only a retry did", () => {
  const passed = attempt(undefined, { status: "passed" });

  assert.equal(keptOf([passed], "expected").text, '{"rooms.spec.ts":null}');
  assert.equal(
    keptOf([attempt(refused(409, "{}")), { ...passed, retry: 1 }], "flaky")
      .text,
    '{"rooms.spec.ts":null}'
  );
});

// Playwright says "skipped" about a test that it broke off, for example because of --max-failures in another one.
test("a test that was broken off or skipped is not kept as passed", () => {
  for (const status of ["interrupted", "skipped"]) {
    const { text } = keptOf([attempt(undefined, { status })], "skipped");

    assert.equal(text, "{}", status);
  }
});

// A retry is one more run. What it finds can come from the try before it, which stopped half way.
test("with retries the first try counts", () => {
  const { kept } = keptOf([
    attempt("Error: apiRequestContext.post: socket hang up"),
    attempt(refused(409, "{}"), { retry: 1 }),
  ]);

  assert.equal(get(kept, "came"), "got no answer");
});

test("it leaves the terminal to the reporters of Playwright, and is quiet when nobody asked for results", () => {
  const { [RESULTS_FILE]: ignored, ...rest } = process.env;
  process.env = rest;
  const reporter = new TwiceReporter();

  reporter.onEnd();

  assert.equal(reporter.printsToStdio(), false);
  assert.equal(existsSync("undefined"), false);
});

// ---------- the clean-up ----------

const left = (step: number, end: string): string =>
  `Error: Not deleted: step ${step}, DELETE /api/rooms/a%20b${end}`;

test("a clean-up call that fails after a chain that passed is named with its recorded number", () => {
  for (const [errors, step, came] of [
    [[left(5, ", got 500.")], 5, "got 500"],
    [[left(5, ", got no answer.")], 5, "got no answer"],
    [[`${left(12, ", got 404.")}\n${left(13, ", got 500.")}`], 12, "got 404"],
    [[left(5, ", got 200.").replace("deleted", "as recorded")], 5, "got 200"],
    [
      [left(5, ": it is not sure that this run made the record.")],
      5,
      "got no sure id for it",
    ],
  ] as const) {
    const { kept } = keptOf([attempt(undefined, { errors: [...errors] })]);
    assert.deepEqual(kept, { step, came, cause: null, isCleanUp: true });
  }
});

test("a failed clean-up never takes the place of the step that failed before it", () => {
  const chain = keptOf([attempt(refused(409, "{}"))]).kept;
  const errors = [refused(409, "{}"), left(5, ", got 500.")];
  assert.deepEqual(keptOf([attempt(errors[0], { errors })]).kept, chain);

  const late = { status: "timedOut" };
  assert.deepEqual(
    keptOf([
      attempt(undefined, {
        ...late,
        errors: ["Test timeout of 2000ms exceeded.", left(5, ", got 500.")],
      }),
    ]).kept,
    keptOf([attempt(undefined, late)]).kept
  );

  const { kept } = keptOf([
    attempt(undefined, {
      errors: ["Error: Set the X variable", left(5, ", got 500.")],
    }),
  ]);
  assert.equal(get(kept, "step"), 0);
});
