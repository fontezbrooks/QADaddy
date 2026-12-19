// A reporter for Playwright. `qadaddy run --twice` starts it next to the one that prints, in the process of Playwright, to learn at which step
// the test of each recording failed and what came back. What the server wrote stays out of it: an answer can hold a token.

import { writeFileSync } from "node:fs";
import nodePath from "node:path";
import { stripVTControlCharacters } from "node:util";

/** The variable with the path of the file that the results go into. */
export const RESULTS_FILE = "QADADDY_TWICE_RESULTS";

/** Where a test failed, in words that hold nothing of the answer. Step 0 is what comes before the first step. */
export interface Failure {
  step: number;
  /** What came back, as in "the second run got 409". */
  came: string;
  /** The usual cause and what to do, when a step fails so after it has passed once. null when it says nothing about the recording. */
  cause: string | null;
  /** The chain passed, and a call of the clean-up after it failed. */
  isCleanUp?: true;
}

// What is used of Playwright's reporter API. It is the Playwright of the project, so its own types are not here.
export type Outcome = "skipped" | "expected" | "unexpected" | "flaky";
export interface Attempt {
  status: string;
  retry: number;
  steps: { title: string; category: string; error?: { message?: string } }[];
  /** All errors of the try, the first one first. */
  errors?: { message?: string }[];
}
interface PlayedTest {
  location: { file: string };
  outcome: () => Outcome;
}

const NOT_NEW =
  "Usually it sends a value that must be new each time, or uses something that works only once. Record it again so that an earlier step makes what it needs, or set the test system back before each run.";
const GONE =
  "Usually it sends a fixed id from the recording, and the first run used that record up. Record it again so that an earlier step makes the record.";
const GONE_STATUS = new Set([404, 410]);
// Too slow and too many calls: the site is busy, and the recording is not at fault. Nor is it with 500 and above.
const BUSY_STATUS = new Set([408, 429]);
const SERVER_ERROR = 500;

// The messages that the generated test gives its checks, see playwright.ts. Each is matched from its start, because the text of the server
// stands behind it and can hold anything.
const REFUSED = /^Error: The server answered (?<status>\d{3}): /u;
const OTHER_STATUS =
  /^Error: expect\(received\)\.toBe\(expected\)[^\n]*\n\nExpected: \d{3}\nReceived: (?<status>\d{3})\b/u;
const OTHER_FIELDS = /^Error: fields that changed since the recording\n/u;
export const NO_VALUE = /^Error: [^\n]*, which steps? \d[^\n]* sends?\n/u;
export const NO_ANSWER = /^Error: apiRequestContext\.\w+: (?<reason>[^\n]*)/u;
// What the clean-up throws when the chain passed, see clean-up-code.ts. The first line is the first call that failed.
export const LEFT =
  /^Error: Not (?:deleted|as recorded): step (?<step>\d+), [^\n]*?(?:, (?<came>got (?:\d{3}|no answer))\.)?(?:\n|$)/u;
const ERROR_CODE = /\bE[A-Z]{4,}\b/u;

const ofStatus = (status: number): Omit<Failure, "step"> => {
  const came = `got ${status}`;
  if (status >= SERVER_ERROR || BUSY_STATUS.has(status)) {
    return { came, cause: null };
  }
  return { came, cause: GONE_STATUS.has(status) ? GONE : NOT_NEW };
};

const ofNoAnswer = (reason: string): Omit<Failure, "step"> => {
  if (reason.includes("certificate")) {
    return { came: "got a certificate that was refused", cause: null };
  }
  const code = ERROR_CODE.exec(reason)?.[0];
  return {
    came: `got no answer${code === undefined ? "" : ` (${code})`}`,
    cause: null,
  };
};

/** What the error of a step says. */
const ofMessage = (message: string): Omit<Failure, "step"> => {
  const status = (REFUSED.exec(message) ?? OTHER_STATUS.exec(message))?.[1];
  if (status !== undefined) {
    return ofStatus(Number(status));
  }
  if (OTHER_FIELDS.test(message)) {
    return { came: "got an answer with other fields", cause: NOT_NEW };
  }
  if (NO_VALUE.test(message)) {
    return {
      came: "got an answer without a value that a later step sends",
      cause: NOT_NEW,
    };
  }
  const reason = NO_ANSWER.exec(message)?.[1];
  return reason === undefined
    ? { came: "stopped with the error shown above", cause: null }
    : ofNoAnswer(reason);
};

const numberOf = (title: string | undefined): number =>
  Number(/^(?<number>\d+)\. /u.exec(title ?? "")?.[1] ?? 0);

const failureOf = ({ status, steps, errors }: Attempt): Failure => {
  const own = steps.filter(({ category }) => category === "test.step");
  // The step that runs when the time is up is the last one. Not each version of Playwright gives it an error.
  if (status === "timedOut") {
    return {
      step: numberOf(own.at(-1)?.title),
      came: "hit the time limit",
      cause: null,
    };
  }
  const failed = own.find(({ error }) => error !== undefined);
  const left = LEFT.exec(
    stripVTControlCharacters(errors?.[0]?.message ?? "")
  )?.groups;
  if (failed === undefined && left !== undefined) {
    return {
      step: Number(left.step),
      came: left.came ?? "got no sure id for it",
      cause: null,
      isCleanUp: true,
    };
  }
  return {
    step: numberOf(failed?.title),
    ...ofMessage(stripVTControlCharacters(failed?.error?.message ?? "")),
  };
};

const printsNothing = (): boolean => false;

export default class TwiceReporter {
  /** Asked by Playwright, which then keeps a reporter of its own for the terminal. */
  readonly printsToStdio = printsNothing;
  readonly #played = new Map<string, { test: PlayedTest; first: Attempt }>();

  // The first try counts. A retry is one more run, and what it finds can come from the try before it, which stopped half way.
  onTestEnd(test: PlayedTest, attempt: Attempt): void {
    if (attempt.retry === 0) {
      const name = nodePath.basename(test.location.file).normalize("NFC");
      this.#played.set(name, { test, first: attempt });
    }
  }

  onEnd(): void {
    const { [RESULTS_FILE]: file } = process.env;
    if (file === undefined) {
      return;
    }
    const results = [...this.#played]
      // One that was broken off, for example because of --max-failures in another one, has neither passed nor failed.
      .filter(([, { test }]) => test.outcome() !== "skipped")
      .map(([name, { test, first }]) => [
        name,
        test.outcome() === "unexpected" ? failureOf(first) : null,
      ]);
    writeFileSync(file, JSON.stringify(Object.fromEntries(results)));
  }
}
