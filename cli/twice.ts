// `qadaddy run --twice`: plays the tests of the recordings, plays them once more when that run has ended, and says which step passed the first
// time and failed the second. Such a step depends on the recording: a fixed id, a name that must be new, a record that can be accepted once.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { expected, isObject } from "../extension/lib/correlate.ts";
import { usedCleanUps } from "../extension/lib/recording.ts";
import type { Recording } from "../extension/lib/types.ts";
import { callsOf } from "./calls.ts";
import { RESULTS_FILE } from "./twice-reporter.ts";
import type { Failure } from "./twice-reporter.ts";

/** A recording with the name of its test. */
interface Judged {
  file: string;
  name: string;
  recording: Recording;
}
/** How Playwright ended. */
export interface Ended {
  code: number;
  /** A signal came while it ran. */
  wasStopped: boolean;
}
/** Starts Playwright with the tests of these names, and waits for its end. */
type Play = (
  names: string[],
  options: string[],
  env: NodeJS.ProcessEnv
) => Promise<Ended>;
/** null for a test that passed. A test that did not run to its end has no entry. */
type Results = Map<string, Failure | null>;
interface Round extends Ended {
  results: Results;
}
interface Verdict {
  text: string;
  kind: "passed" | "failed" | "not run";
}

const FAILED = 1;

const say = (text: string): void =>
  // A recorded name must not start a line of its own or steer the terminal.
  console.error(`qadaddy: ${text.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, " ")}`);

// ---------- one run ----------

/** The last value of an option, which is the one that Playwright takes, and the options without it. */
const takeOption = (
  options: string[],
  name: string
): { value: string | undefined; rest: string[] } => {
  const isValue = (index: number): boolean => options[index - 1] === name;
  const isNamed = (option: string, index: number): boolean =>
    !isValue(index) && (option === name || option.startsWith(`${name}=`));
  const value = options
    .filter((option, index) => isValue(index) || isNamed(option, index))
    .findLast((option) => option !== name);
  return {
    value: value?.startsWith(`${name}=`) ? value.slice(name.length + 1) : value,
    rest: options.filter(
      (option, index) => !isValue(index) && !isNamed(option, index)
    ),
  };
};

/** The options with our reporter next to the one that was asked for, or next to the one that Playwright takes by itself. */
const withReporter = (options: string[]): string[] => {
  const { value, rest } = takeOption(options, "--reporter");
  const own = nodePath.relative(
    process.cwd(),
    fileURLToPath(new URL("twice-reporter.js", import.meta.url))
  );
  return [
    `--reporter=${value || (process.env.CI ? "dot" : "list")},${own}`,
    ...rest,
  ];
};

const failureIn = (value: unknown): Failure | null => {
  if (value === null) {
    return null;
  }
  const { step, came, cause, isCleanUp } = expected(
    isObject(value) ? value : undefined,
    "a failure"
  );
  return {
    step: Number(step),
    came: String(came),
    cause: cause === null ? null : String(cause),
    ...(isCleanUp === true ? { isCleanUp } : {}),
  };
};

// There is no file when Playwright ended before it ran a test, for example because of a wrong option.
const readResults = (file: string): Results => {
  const results: unknown = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf-8"))
    : {};
  return new Map(
    Object.entries(
      expected(isObject(results) ? results : undefined, "the results")
    ).map(([name, value]) => [name, failureIn(value)])
  );
};

const playRound = async (
  names: string[],
  options: string[],
  play: Play
): Promise<Round> => {
  const folder = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-"));
  const file = nodePath.join(folder, "results.json");
  try {
    const ended = await play(names, options, {
      ...process.env,
      [RESULTS_FILE]: file,
      // After a failure the HTML report would open and wait for Ctrl+C, and the second run would never start.
      PLAYWRIGHT_HTML_OPEN: "never",
    });
    return { ...ended, results: readResults(file) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

// ---------- what the runs say ----------

const placeOf = (step: number, calls: (string | undefined)[]): string =>
  step === 0
    ? "What comes before step 1"
    : `Step ${step}, ${expected(calls[step - 1], "the call of a step")},`;

/** `isMoved` tells the steps that run as clean-up: after the others, and also when one of those fails. */
interface Calls {
  calls: (string | undefined)[];
  isMoved: (index: number) => boolean;
}
const readCalls = (recording: Recording): Calls => {
  const moved = new Set(usedCleanUps(recording));
  return { calls: callsOf(recording), isMoved: (index) => moved.has(index) };
};

const notTried = (step: number, { calls, isMoved }: Calls): string => {
  const count = calls.filter(
    (call, index) => index >= step && call !== undefined && !isMoved(index)
  ).length;
  if (count === 0) {
    return "";
  }
  return ` The ${count === 1 ? "step after it was" : `${count} steps after it were`} not tried a second time: the test stops at the first step that fails.`;
};

const ofFirst = (
  { step, came, cause, isCleanUp }: Failure,
  { calls }: Calls
): string =>
  `fails already the first time. ${placeOf(step, calls)} ${came}${isCleanUp ? " in the clean-up, so its record can still be there" : ""}. So it was not run a second time, and this is no finding of --twice.${cause === null ? "" : " If this call can work only once, the recording has used that up: set the test system back first."}`;

const ofSecond = (
  { step, came, cause, isCleanUp }: Failure,
  read: Calls
): string => {
  const place = placeOf(step, read.calls);
  if (isCleanUp) {
    return `${place} passed the first time, and the second run ${came} in the clean-up, so its record can still be there. All steps before the clean-up passed both times.`;
  }
  const what =
    cause === null
      ? `passed the first time, and the second run ${came}. That says nothing about the recording: look at the site, and run it again.`
      : `works once: the second run ${came}. ${cause}`;
  return `${place} ${what}${notTried(step, read)}`;
};

const NOT_RUN =
  'An option after "--" can leave it out, or Playwright ended first.';

const verdictOn = (
  { name, recording }: Judged,
  first: Results,
  second: Results
): Verdict => {
  const before = first.get(name);
  const after = second.get(name);
  if (before === undefined) {
    return { kind: "not run", text: `was not run to the end. ${NOT_RUN}` };
  }
  if (before !== null) {
    return { kind: "failed", text: ofFirst(before, readCalls(recording)) };
  }
  if (after === undefined) {
    return {
      kind: "failed",
      text: `passed the first time and was not run to the end a second time. ${NOT_RUN}`,
    };
  }
  return after === null
    ? { kind: "passed", text: "passed both times." }
    : { kind: "failed", text: ofSecond(after, readCalls(recording)) };
};

/** Plays the recordings twice, says what came out, and gives the exit code. */
export const runTwice = async (
  tests: Judged[],
  given: string[],
  play: Play
): Promise<number> => {
  // It would play each test many times within one run, at once when there is more than one worker.
  const { value: repeats, rest } = takeOption(given, "--repeat-each");
  if (repeats !== undefined) {
    say("--repeat-each is left out: --twice needs one run after the other.");
  }
  const options = withReporter(rest);

  say("First run of two.");
  const names = tests.map(({ name }) => name);
  const first = await playRound(names, options, play);
  if (first.wasStopped || first.code > FAILED) {
    return first.code || FAILED;
  }

  const passed = names.filter((name) => first.results.get(name) === null);
  let second: Round = { code: 0, wasStopped: false, results: new Map() };
  if (passed.length > 0) {
    say("Second run of two. It starts anew, with nothing of the first.");
    // These are the ones that the first run had in its share.
    const { rest: all } = takeOption(options, "--shard");
    second = await playRound(passed, all, play);
  }
  if (second.wasStopped || second.code > FAILED) {
    return second.code || FAILED;
  }

  const verdicts = tests.map((judged) => ({
    ...verdictOn(judged, first.results, second.results),
    file: judged.file,
  }));
  for (const { file, text } of verdicts) {
    say(`${file}: ${text}`);
  }
  if (verdicts.some(({ kind }) => kind === "failed")) {
    return FAILED;
  }
  if (first.code === FAILED || second.code === FAILED) {
    say("Playwright ended with an error that is no failed test, see above.");
    return FAILED;
  }
  return passed.length > 0 ? 0 : FAILED;
};
