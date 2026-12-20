// After a run that failed: writes one file for each recording whose test failed, next to the test. A person gives it to an AI tool, which then has
// what it needs to find the cause. failure-text.ts has the words, hide.ts takes the secrets out.

import { writeFileSync } from "node:fs";
import nodePath from "node:path";

import { planCleanUp } from "../extension/lib/clean-up-plan.ts";
import type { CleanUpPlan } from "../extension/lib/clean-up-plan.ts";
import { buildPlan } from "../extension/lib/codegen.ts";
import { correlate, isObject, parseJson } from "../extension/lib/correlate.ts";
import { responseShapes } from "../extension/lib/fields.ts";
import { jsAccess } from "../extension/lib/plan-fields.ts";
import { hardCoded } from "../extension/lib/plan.ts";
import { title } from "../extension/lib/playwright.ts";
import {
  chainOf,
  savedEntry,
  tickedValues,
  usedCleanUps,
} from "../extension/lib/recording.ts";
import { runCommand } from "../extension/lib/run-command.ts";
import type {
  Entry,
  Plan,
  Recording,
  Step,
  Target,
} from "../extension/lib/types.ts";
import { bodyOf } from "./answer.ts";
import { ANY, differencesOf, pathText } from "./differences.ts";
import type { Difference } from "./differences.ts";
import { failedStepOf } from "./failed-step.ts";
import type { FailedStep } from "./failed-step.ts";
import { failureText, statusText } from "./failure-text.ts";
import type { Failure, Origin } from "./failure-text.ts";
import { makeHider } from "./hide.ts";
import type { Hider } from "./hide.ts";
import type { PlayedTry } from "./sealed.ts";
import { clip, shortenText } from "./shorten.ts";
import { liveEntry, ofNow, ofRecording, ofRequest } from "./shown.ts";
import { NO_ANSWER, NO_VALUE } from "./twice-reporter.ts";

/** A recording of a run: its file, the name and the text of its test, and the command that plays it again. */
export interface PlayedTest {
  file: string;
  name: string;
  text: string;
  recording: Recording;
  again: string;
}

// See shown.ts for why the file is short.
const MAX_CODE = 4000;
const MAX_LIST = 2500;
const MAX_ERROR = 600;
const MAX_TITLE = 160;
const EXPIRED = /^The token in QADADDY_\w+ expired at [\dT:.-]+Z\.[^\n]*$/mu;

/** What is known of one failure, with its secrets still in it. */
interface Facts {
  test: PlayedTest;
  entries: Entry[];
  steps: Step[];
  plan: Plan;
  cleaning: CleanUpPlan;
  failed: FailedStep;
}

// ---------- what failed ----------

/** The status of now in words, next to the recorded one. Any success will do where the recorded one is a redirect, a 304 or none. */
const statusWords = (now: number, recorded: number): string => {
  if (now === recorded) {
    return `It got ${statusText(now)}, as recorded`;
  }
  if (recorded === 0) {
    return `It got ${statusText(now)}. The recording has no answer for it`;
  }
  return `It got ${statusText(now)}. The recording has ${statusText(recorded)}`;
};
const isRightStatus = (now: number, recorded: number): boolean =>
  recorded < 200 || (recorded >= 300 && recorded < 400)
    ? now >= 200 && now < 300
    : now === recorded;

/** The day of a call, or "" when the recording does not say it. */
const dayOf = (time: string | undefined): string => {
  const date = new Date(time ?? "");
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
};

const LATE = "The time limit of the test was over";
const whatHappened = (
  { answer, message, isLate }: FailedStep,
  recorded: number,
  hasChanged: boolean
): string => {
  if (answer === null) {
    if (isLate) {
      return `${LATE}, and this step had no answer yet.`;
    }
    return message.includes("certificate")
      ? "It got no answer: the certificate of the server was refused."
      : "It got no answer.";
  }
  const status = statusWords(answer.status, recorded);
  if (!answer.isWhole) {
    return `${status}, but the connection ended in the middle of the answer.`;
  }
  if (!isRightStatus(answer.status, recorded)) {
    return `${status}.`;
  }
  if (isLate) {
    return `${status}. ${LATE} after that.`;
  }
  if (NO_VALUE.test(message)) {
    return `${status}, but a value that a later step sends is not in the answer.`;
  }
  return hasChanged
    ? `${status}, but the answer has other fields, see section 4.`
    : `${status}.`;
};

/** What the error says beyond what is told in words of our own. The answer, which can stand in it too, has a section of its own. */
const errorOf = (
  { index, answer, message, isCleanUp }: FailedStep,
  recorded: number,
  hasChanged: boolean
): string => {
  const text = message.replace(/^Error: /u, "");
  const expired = EXPIRED.exec(text)?.[0];
  if (expired !== undefined) {
    return expired;
  }
  if (NO_ANSWER.test(message) || NO_VALUE.test(message)) {
    return text.split("\n")[0] ?? "";
  }
  const isTold =
    index !== null &&
    !isCleanUp &&
    answer !== null &&
    (hasChanged || !isRightStatus(answer.status, recorded));
  return isTold ? "" : text;
};

/** Shortened only after the secrets are out: the first half of one would not be found. */
const shownError = (error: string, hider: Hider): string =>
  clip(hider.text(error), MAX_ERROR);

const differenceText = (
  { path, kind, now, recorded }: Difference,
  hider: Hider
): string => {
  const place = pathText(
    path.map((name) => (name === ANY ? ANY : hider.name(name)))
  );
  if (kind === "missing") {
    return `${place}: missing now`;
  }
  return kind === "new"
    ? `${place}: new, the recording does not have it`
    : `${place}: ${now} now, recorded as ${recorded}`;
};

/** As many of `lines` as fit into `limit`, the first ones or the last ones. */
const fitting = (lines: string[], limit: number): string[] => {
  let length = 0;
  const end = lines.findIndex((line) => {
    length += line.length + 1;
    return length > limit;
  });
  return end === -1 ? lines : lines.slice(0, end);
};
const listed = (lines: string[]): string[] => {
  const kept = fitting(lines, MAX_LIST);
  return kept.length === lines.length
    ? lines
    : [...kept, `… ${lines.length - kept.length} more`];
};

// ---------- where the values came from ----------

const placeOf = (target: Target, step: Step): string => {
  const { where, at } = target;
  if (where === "path") {
    return "in the address";
  }
  if (where === "header") {
    return `in the header ${step.headers[at]?.name ?? ""}`;
  }
  if (where === "body") {
    return `in the body, ${jsAccess(at).replace(/^\./u, "")}`;
  }
  return where === "query" ? "in the query of the address" : "in the form";
};

const originsOf = (
  { test, steps, plan }: Facts,
  index: number,
  hider: Hider
): Origin[] => {
  const step = steps[index];
  const planned = plan.steps[index];
  if (step === undefined || planned === undefined) {
    return [];
  }
  const { links, activeLinks } = chainOf(test.recording);
  const { unlinked } = correlate(steps);
  const nameOf = (at: number): string => titleOf(plan, at, hider);
  return [
    ...activeLinks
      .filter(({ toStep }) => toStep === index)
      .map((link) => ({
        place: hider.known(placeOf(link, step)),
        from: `from the answer of step ${nameOf(link.fromStep)}, field ${hider.known(jsAccess(link.fromPath).replace(/^\./u, "")) || "the whole answer"}`,
      })),
    ...links
      .filter((link) => link.toStep === index && !activeLinks.includes(link))
      .map((link) => ({
        place: hider.known(placeOf(link, step)),
        from: `${hider.text(link.value)}, fixed in the recording. Step ${nameOf(link.fromStep)} answered it too, but a person has switched that link off`,
      })),
    ...hardCoded(unlinked, steps, activeLinks)
      .filter(({ toStep }) => toStep === index)
      .map((target) => ({
        place: hider.known(placeOf(target, step)),
        from: `${hider.text(target.value)}, fixed in the recording: no earlier answer has it`,
      })),
    ...planned.headers.flatMap(({ name, secret }) =>
      secret === undefined
        ? []
        : [{ place: `in the header ${name}`, from: `the variable ${secret}` }]
    ),
  ];
};

const titleOf = (plan: Plan, index: number, hider: Hider): string => {
  const step = plan.steps[index];
  if (step === undefined) {
    return String(index + 1);
  }
  return clip(hider.text(step.leftOut ?? title(step, index, plan)), MAX_TITLE);
};

// ---------- what a person chose ----------

// The words of this tool in a command and in the name of a file, and the names of options.
const OWN_WORDS =
  /(?<own>^.*?npx qadaddy run |^\.qadaddy\/|(?<![\w-])--[\w-]+|(?:\.har)?\.json\b|\.har\b|\.spec\.ts$)/u;
/** A command or the name of a file without secrets. In the words of this tool, a gap would tell one. */
const cleanArguments = (text: string, hider: Hider): string =>
  hider
    .known(text)
    .split(OWN_WORDS)
    .map((part, at) => (at % 2 === 0 ? hider.argument(part) : part))
    .join("");

const IDENTIFIER = /[\p{ID_Start}$_][\p{ID_Continue}$]*/gu;
/** `hider` for the texts that name the variable of a step. The address of the step gave it its name, so a secret can stand in it. */
const withStepNames = (plan: Plan, hider: Hider): Hider => {
  const renamed = new Map(
    plan.steps.flatMap(({ name }, index): [string, string][] => {
      const number = String(index + 1);
      const words = name.endsWith(number)
        ? name.slice(0, -number.length)
        : name;
      return hider.argument(words) === words ? [] : [[name, `step${number}`]];
    })
  );
  const rename = (text: string): string =>
    text.replaceAll(IDENTIFIER, (word) => renamed.get(word) ?? word);
  return {
    ...hider,
    text: (text) => hider.text(rename(text)),
    code: (code) => hider.code(rename(code)),
  };
};

// ---------- the file ----------

const factsOf = (test: PlayedTest, played: PlayedTry): Facts => {
  const { recording, text } = test;
  const { kept, steps, activeLinks } = chainOf(recording);
  const plan = buildPlan(steps, activeLinks, true, tickedValues(recording));
  const cleaning = planCleanUp(
    plan,
    steps,
    activeLinks,
    usedCleanUps(recording)
  );
  return {
    test,
    entries: kept,
    steps,
    plan,
    cleaning,
    failed: failedStepOf(played, text, plan.steps, cleaning),
  };
};

const codeOf = ({ test, failed }: Facts, hider: Hider): string => {
  const [start, end] = failed.lines;
  const code = test.text
    .split("\n")
    .slice(start, end)
    .map((line) => line.replace(/^ {2}/u, ""))
    .join("\n");
  return shortenText(hider.code(code), MAX_CODE);
};

const earlierOf = (
  { plan, steps, failed, cleaning }: Facts,
  hider: Hider
): Pick<Failure, "earlier" | "hidden"> => {
  const { index, before, isCleanUp } = failed;
  const all = steps.flatMap((step, at) => {
    const isEarlier = isCleanUp || (index !== null && at < index);
    if (!isEarlier || cleaning.isMoved(at)) {
      return [];
    }
    const answer = before.get(at);
    const now =
      answer === undefined
        ? "not sent"
        : `${answer.status}${answer.status === step.status ? ", as recorded" : `, recorded ${step.status}`}`;
    return [{ title: titleOf(plan, at, hider), now }];
  });
  const kept = fitting(
    all.toReversed().map((step) => `${step.title}${step.now}`),
    MAX_LIST
  ).length;
  return {
    earlier: all.slice(all.length - kept),
    hidden: all.length - kept,
  };
};

const fieldsOf = (
  { test, steps, entries, failed }: Facts,
  index: number
): { found: Difference[]; note: string } => {
  const { answer } = failed;
  const { skipFields } = test.recording;
  const recorded = parseJson(steps[index]?.responseBody ?? undefined);
  const now = answer === null ? undefined : bodyOf(answer);
  if (now === undefined) {
    return { found: [], note: "There is no answer of now to compare." };
  }
  if (recorded === undefined || now.kind !== "json") {
    return {
      found: [],
      note: "Not compared: one of the two answers is not JSON.",
    };
  }
  const names = tickedValues(test.recording).flatMap(({ value, isFieldName }) =>
    isFieldName ? [value] : []
  );
  const shape = responseShapes(steps, skipFields, names)[index] ?? null;
  // also what is new inside a field that is not checked
  const isSkipped = ({ path }: Difference): boolean =>
    path.some(
      (name, at) =>
        names.includes(name) ||
        skipFields.includes(pathText(path.slice(0, at + 1)))
    );
  const found = differencesOf(now.json, [recorded], shape).filter(
    (difference) => !isSkipped(difference)
  );
  return {
    found,
    note: `None: both answers have the same fields with the same types.${entries.length > 0 && skipFields.length > 0 ? " Fields that the recording says not to check are not compared." : ""}`,
  };
};

const describe = (facts: Facts, hider: Hider): Failure => {
  const { test, entries, plan, steps, failed } = facts;
  const { index, answer, isCleanUp, isLate } = failed;
  const common = {
    file: cleanArguments(test.file, hider),
    test: cleanArguments(`.qadaddy/${test.name}`, hider),
    isCleanUp,
    command: cleanArguments(
      runCommand("playwright", plan, true, null, { again: test.again }),
      hider
    ),
    ...earlierOf(facts, hider),
  };
  const entry = index === null ? undefined : entries[index];
  const step = index === null ? undefined : steps[index];
  const planned = index === null ? undefined : plan.steps[index];
  if (
    index === null ||
    entry === undefined ||
    step === undefined ||
    planned === undefined
  ) {
    return {
      ...common,
      title: null,
      recordedOn: "",
      what: isLate ? `${LATE}.` : "",
      error: shownError(failed.message.replace(/^Error: /u, ""), hider),
      request: null,
      recorded: null,
      now: null,
      differences: [],
      differenceNote: "There is no answer of now to compare.",
      origins: [],
      code: "",
    };
  }
  const { found, note } = fieldsOf(facts, index);
  const hasChanged = found.some(({ kind }) => kind !== "new");
  const clean = hider.entry(savedEntry(entry));
  const keep = found.map(({ path }) =>
    path.map((name) => (name === ANY ? ANY : hider.name(name)))
  );
  const nowText =
    answer === null
      ? ""
      : (hider.entry(liveEntry(answer)).response.content.text ?? "");
  const recordedText = clean.response.content.text ?? "";
  return {
    ...common,
    title: titleOf(plan, index, hider),
    what: whatHappened(failed, step.status, hasChanged),
    recordedOn: dayOf(entry.startedDateTime),
    error: shownError(errorOf(failed, step.status, hasChanged), hider),
    request: ofRequest(clean, planned),
    recorded: ofRecording(clean, hider, { keep, other: nowText }),
    now:
      answer === null
        ? null
        : ofNow(answer, hider, { keep, other: recordedText }),
    differences: listed(found.map((one) => differenceText(one, hider))),
    differenceNote: note,
    origins: originsOf(facts, index, hider),
    code: codeOf(facts, hider),
  };
};

/**
 * What hides the secrets of a whole run. An answer can repeat one of another recording or of another try, so all of them count. `env` are the
 * variables of the run.
 */
export const hiderOf = (
  tests: PlayedTest[],
  tries: PlayedTry[],
  env: Record<string, string | undefined>
): Hider => {
  // A file of another tool can have calls to addresses that are none, such as data:.
  const recorded = tests
    .flatMap(({ recording }) => recording.entries)
    .filter(({ request }) => /^https?:/iu.test(request.url));
  const calls = tries.flatMap((one) => one.calls);
  return makeHider([...recorded.map(savedEntry), ...calls.map(liveEntry)], env);
};

/** The text of the file for a test that failed so. */
export const describeFailure = (
  test: PlayedTest,
  played: PlayedTry,
  hider: Hider
): string => {
  const facts = factsOf(test, played);
  return hider.file(
    failureText(describe(facts, withStepNames(facts.plan, hider)))
  );
};

const NOT_FAILED = new Set(["passed", "skipped", "interrupted"]);
/** The try that counts: the first one of a test that did not pass in the end. */
const failedTry = (tries: PlayedTry[]): PlayedTry | undefined => {
  const repeats = [...new Set(tries.map(({ repeat }) => repeat))].toSorted(
    (a, b) => a - b
  );
  for (const repeat of repeats) {
    const own = tries.filter((one) => one.repeat === repeat);
    const isBroken = own.some(({ status }) => NOT_FAILED.has(status));
    if (!isBroken) {
      return own.toSorted((a, b) => a.retry - b.retry)[0];
    }
  }
  return undefined;
};

const nameOfFile = (name: string): string =>
  name.replace(/\.spec\.ts$/u, ".failure.md");

/**
 * Writes the files for the tests that failed into `folder`, and returns a line for each, with what became of it. A fault in one is told, and
 * never thrown: it must not hide why the test failed.
 */
export const writeFailures = (
  tests: PlayedTest[],
  tries: PlayedTry[],
  folder: string
): string[] => {
  // Made for the first file, in its try block, and then the same one for all: what is the same value has the same stand-in in each.
  let hider: Hider | undefined;
  return tests.flatMap((test) => {
    const own = tries.filter(
      ({ file }) => nodePath.basename(file).normalize("NFC") === test.name
    );
    const played = failedTry(own);
    if (played === undefined) {
      return [];
    }
    const path = nodePath.join(folder, nameOfFile(test.name));
    try {
      hider ??= hiderOf(tests, tries, process.env);
      const text = describeFailure(test, played, hider);
      // "wx": a file that is there is a person's, because those of an earlier run are gone by now.
      writeFileSync(path, text, { flag: "wx" });
      return [
        `${test.file} failed. For the AI tool that you use, ${path} holds what is known about it. Read it before you pass it on: personal data can be in it.`,
      ];
    } catch (error) {
      // Not the message: what could not be read can stand in it.
      const { code, name } = isObject(error) ? error : {};
      const why =
        code === "EEXIST"
          ? "there is a file of this name that qadaddy did not make"
          : String(code ?? name);
      return [
        `${path} was not written: ${why}. The result of the test is the same.`,
      ];
    }
  });
};
