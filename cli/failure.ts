// After a run that failed: writes one file for each recording whose test failed, next to the test. A person gives it to an AI tool, which then has
// what it needs to find the cause. No value of the recording or of an answer gets into it: each text goes through shapes.ts, the plan of the
// test through masked-plan.ts, and the error is told in the words of happened.ts. failure-text.ts has all other words.

import { writeFileSync } from "node:fs";
import nodePath from "node:path";

import { planCleanUp } from "../extension/lib/clean-up-plan.ts";
import { buildPlan } from "../extension/lib/codegen.ts";
import { correlate, isObject, parseJson } from "../extension/lib/correlate.ts";
import { responseShapes } from "../extension/lib/fields.ts";
import { jsAccess } from "../extension/lib/plan-fields.ts";
import { hardCoded } from "../extension/lib/plan.ts";
import { cleanUpCall, testStep, title } from "../extension/lib/playwright.ts";
import {
  chainOf,
  tickedValues,
  usedCleanUps,
} from "../extension/lib/recording.ts";
import { runCommand } from "../extension/lib/run-command.ts";
import type {
  Entry,
  Plan,
  Recording,
  Shape,
  Step,
  Target,
} from "../extension/lib/types.ts";
import { bodyOf } from "./answer.ts";
import { shellWord } from "./command.ts";
import { ANY, differencesOf, pathText } from "./differences.ts";
import type { Difference } from "./differences.ts";
import { failedStepOf } from "./failed-step.ts";
import type { FailedStep } from "./failed-step.ts";
import { failureText } from "./failure-text.ts";
import type { Failure, Origin } from "./failure-text.ts";
import { LATE, errorWords, whatHappened } from "./happened.ts";
import { maskPlan, maskShape, pathOf, statusOf } from "./masked-plan.ts";
import type { Masked } from "./masked-plan.ts";
import type { PlayedTry } from "./sealed.ts";
import { kindOf, makeNames } from "./shapes.ts";
import type { NameOf } from "./shapes.ts";
import { listed, ofNow, ofRecording, ofRequest } from "./shown.ts";

/** A recording of a run: its file, and the name and the text of its test. */
export interface PlayedTest {
  file: string;
  name: string;
  text: string;
  recording: Recording;
  /** The run was started with options for Playwright. */
  hasOptions: boolean;
}

// The file is made to be pasted into a chat.
const MAX_CODE_LINE = 1500;
const MAX_CODE = 4000;

/** What is known of one failure, as it was recorded and answered, and `masked`, the plan as it may be shown. */
interface Facts {
  test: PlayedTest;
  entries: Entry[];
  steps: Step[];
  plan: Plan;
  masked: Masked;
  failed: FailedStep;
  nameOf: NameOf;
}

/** The day of a call, or "" when the recording does not say it. */
const dayOf = (time: string | undefined): string => {
  const date = new Date(time ?? "");
  const day = Number.isNaN(date.getTime()) ? "" : date.toISOString();
  return /^\d{4}-\d\d-\d\d/u.exec(day)?.[0] ?? "";
};

// ---------- where the values came from ----------

const titleOf = ({ plan }: Masked, index: number): string => {
  const step = plan.steps[index];
  return step === undefined
    ? String(index + 1)
    : (step.leftOut ?? title(step, index, plan));
};

const placeOf = (target: Target, step: Step, nameOf: NameOf): string => {
  const { where, at } = target;
  if (where === "path") {
    return "in the address";
  }
  if (where === "header") {
    return `in the header ${nameOf(step.headers[at]?.name ?? "")}`;
  }
  if (where === "body") {
    return `in the body, ${jsAccess(pathOf(at, nameOf)).replace(/^\./u, "")}`;
  }
  return where === "query" ? "in the query of the address" : "in the form";
};

const originsOf = (
  { test, steps, masked, nameOf }: Facts,
  index: number,
  step: Step
): Origin[] => {
  const { links, activeLinks } = chainOf(test.recording);
  const { unlinked } = correlate(steps);
  const isHere = ({ toStep }: Target): boolean => toStep === index;
  return [
    ...activeLinks.filter(isHere).map((link) => ({
      place: placeOf(link, step, nameOf),
      from: `from the answer of step ${titleOf(masked, link.fromStep)}, field ${jsAccess(pathOf(link.fromPath, nameOf)).replace(/^\./u, "") || "the whole answer"}`,
    })),
    ...links
      .filter((link) => isHere(link) && !activeLinks.includes(link))
      .map((link) => ({
        place: placeOf(link, step, nameOf),
        from: `${kindOf(link.value)}, fixed in the recording. Step ${titleOf(masked, link.fromStep)} answered it too, but a person has switched that link off`,
      })),
    ...hardCoded(unlinked, steps, activeLinks)
      .filter(isHere)
      .map((target) => ({
        place: placeOf(target, step, nameOf),
        from: `${kindOf(target.value)}, fixed in the recording: no earlier answer has it`,
      })),
    ...(masked.plan.steps[index]?.headers ?? []).flatMap(({ name, secret }) =>
      secret === undefined
        ? []
        : [{ place: `in the header ${name}`, from: `the variable ${secret}` }]
    ),
  ];
};

// ---------- what a person chose ----------

const EXTENSION = /(?:\.har)?\.json$|\.har$|\.spec\.ts$/u;
const NO_NAME = /^(?:[\\/]|\.{0,2})$/u;
/** The name of a file, with the folders in front of it. */
const fileOf = (file: string, nameOf: NameOf): string => {
  const extension = EXTENSION.exec(file)?.[0] ?? "";
  const parts = file
    .slice(0, file.length - extension.length)
    .split(/(?<sign>[\\/])/u);
  return `${parts.map((part) => (NO_NAME.test(part) ? part : nameOf(part))).join("")}${extension}`;
};

/** The command that makes and plays this one test again. The addresses that the run was given are named, and the options are not shown. */
const commandOf = ({ plan }: Masked, file: string): string => {
  const given = plan.bases.filter(({ name }) =>
    Object.hasOwn(process.env, name)
  );
  const again = [
    ...given.map(({ name }) => `${name}='...'`),
    `npx qadaddy run ${shellWord(file)}`,
  ].join(" ");
  return runCommand("playwright", plan, true, null, { again });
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
  const nameOf = makeNames();
  return {
    test,
    entries: kept,
    steps,
    plan,
    masked: maskPlan(plan, cleaning, steps, nameOf),
    failed: failedStepOf(played, text, plan.steps, cleaning),
    nameOf,
  };
};

/** The fields that are named as a typed value. They have another name in each run. */
const typedNames = (recording: Recording): string[] =>
  tickedValues(recording).flatMap(({ value, isFieldName }) =>
    isFieldName ? [value] : []
  );
/** The shape of the recorded answer, without what a person said not to check. */
const shapeAt = (
  { test: { recording }, steps }: Facts,
  index: number
): Shape | null =>
  responseShapes(steps, recording.skipFields, typedNames(recording))[index] ??
  null;

/** The code of the step, written as that of the test is, from the plan that may be shown. */
const codeOf = (facts: Facts, index: number): string[] => {
  const { plan, cleaning } = facts.masked;
  const step = plan.steps[index];
  const call = cleaning.calls.find(({ number }) => number === index + 1);
  if (step === undefined) {
    return [];
  }
  const shape = shapeAt(facts, index);
  const lines =
    call === undefined
      ? testStep(step, index, plan, {
          shape: shape === null ? null : maskShape(shape, facts.nameOf),
          cleaning,
        }).map((line) => line.replace(/^ {2}/u, ""))
      : cleanUpCall(call, plan, cleaning).lines;
  return listed(
    lines
      .filter((line) => line !== "")
      .map((line) =>
        line.length > MAX_CODE_LINE ? `${line.slice(0, MAX_CODE_LINE)} …` : line
      ),
    MAX_CODE
  );
};

const earlierOf = ({
  masked,
  steps,
  failed,
}: Facts): Pick<Failure, "earlier" | "hidden"> => {
  const { index, before, isCleanUp } = failed;
  const all = steps.flatMap((step, at) => {
    const isEarlier = isCleanUp || (index !== null && at < index);
    if (!isEarlier || masked.cleaning.isMoved(at)) {
      return [];
    }
    const answer = before.get(at);
    const recorded = statusOf(step.status);
    const now =
      answer === undefined
        ? "not sent"
        : `${answer.status}${answer.status === recorded ? ", as recorded" : `, recorded ${recorded}`}`;
    return [{ title: titleOf(masked, at), now }];
  });
  const lines = all.map((step) => `${step.title}${step.now}`).toReversed();
  const kept = listed(lines);
  const hidden = kept === lines ? 0 : lines.length - kept.length + 1;
  return { earlier: all.slice(hidden), hidden };
};

const differenceText = (
  { path, kind, now, recorded }: Difference,
  nameOf: NameOf
): string => {
  const place = pathText(
    path.map((name) => (name === ANY ? ANY : nameOf(name)))
  );
  if (kind === "missing") {
    return `${place}: missing now`;
  }
  return kind === "new"
    ? `${place}: new, the recording does not have it`
    : `${place}: ${now} now, recorded as ${recorded}`;
};

const fieldsOf = (
  facts: Facts,
  index: number
): { found: Difference[]; note: string } => {
  const { test, steps, failed } = facts;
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
  const names = typedNames(test.recording);
  // also what is new inside a field that is not checked
  const isSkipped = ({ path }: Difference): boolean =>
    path.some(
      (name, at) =>
        names.includes(name) ||
        skipFields.includes(pathText(path.slice(0, at + 1)))
    );
  return {
    found: differencesOf(now.json, [recorded], shapeAt(facts, index)).filter(
      (difference) => !isSkipped(difference)
    ),
    note: `None: both answers have the same fields with the same types.${skipFields.length > 0 ? " Fields that the recording says not to check are not compared." : ""}`,
  };
};

const describe = (facts: Facts): Failure => {
  const { test, entries, plan, masked, steps, failed, nameOf } = facts;
  const { index, answer, isCleanUp, isLate } = failed;
  const file = fileOf(test.file, nameOf);
  const plans = { plan, masked: masked.plan };
  const common = {
    file,
    test: `.qadaddy/${fileOf(test.name, nameOf)}`,
    isCleanUp,
    command: commandOf(masked, file),
    hasOptions: test.hasOptions,
    ...earlierOf(facts),
  };
  const entry = entries[index ?? -1];
  const step = steps[index ?? -1];
  const planned = plan.steps[index ?? -1];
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
      error: errorWords({ ...failed, index: null }, plans, {
        recorded: 0,
        hasChanged: false,
      }),
      request: null,
      recorded: null,
      now: null,
      differences: [],
      differenceNote: "There is no answer of now to compare.",
      origins: [],
      code: [],
    };
  }
  const { found, note } = fieldsOf(facts, index);
  const recorded = statusOf(step.status);
  const hasChanged = found.some(({ kind }) => kind !== "new");
  const keep = found.map(({ path }) => path);
  const differences = found.map((one) => differenceText(one, nameOf));
  return {
    ...common,
    title: titleOf(masked, index),
    what: whatHappened(failed, recorded, hasChanged),
    recordedOn: dayOf(entry.startedDateTime),
    error: errorWords(failed, plans, { recorded, hasChanged }),
    request: ofRequest(step, planned, nameOf),
    recorded: ofRecording(entry, nameOf, keep),
    now: answer === null ? null : ofNow(answer, nameOf, keep),
    differences: listed([...new Set(differences)]),
    differenceNote: note,
    origins: originsOf(facts, index, step),
    code: codeOf(facts, index),
  };
};

/** The text of the file for a test that failed so. */
export const describeFailure = (test: PlayedTest, played: PlayedTry): string =>
  failureText(describe(factsOf(test, played)));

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
): string[] =>
  tests.flatMap((test) => {
    const own = tries.filter(
      ({ file }) => nodePath.basename(file).normalize("NFC") === test.name
    );
    const played = failedTry(own);
    if (played === undefined) {
      return [];
    }
    const path = nodePath.join(folder, nameOfFile(test.name));
    try {
      const text = describeFailure(test, played);
      // "wx": a file that is there is a person's, because those of an earlier run are gone by now.
      writeFileSync(path, text, { flag: "wx" });
      return [
        `${test.file} failed. For the AI tool that you use, ${path} holds what is known about it. It shows no values, only names of fields, parts of addresses and kinds. Read it before you pass it on.`,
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
