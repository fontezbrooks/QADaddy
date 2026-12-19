// Pure: which step of a test failed, and how, from what Playwright says of the try and from the written test.

import { stripVTControlCharacters } from "node:util";

import type { CleanUpPlan } from "../extension/lib/clean-up-plan.ts";
import type { PlannedStep } from "../extension/lib/types.ts";
import { answersOf } from "./answer.ts";
import type { Answer } from "./answer.ts";
import type { PlayedTry } from "./sealed.ts";
import { LEFT, NO_ANSWER } from "./twice-reporter.ts";

export interface FailedStep {
  /** The place of the step in the recording, or null when the test failed before its first step. */
  index: number | null;
  /** The answer of now to that step, or null when none came. */
  answer: Answer | null;
  /** The answers to the steps before it, by the place of the step. */
  before: Map<number, Answer>;
  /** The error without colours. The text of the server can stand in it. */
  message: string;
  isLate: boolean;
  isCleanUp: boolean;
  /** Where the code of the step stands in the test: the first line and the one behind the last, from 0. */
  lines: [start: number, end: number];
}

interface Block {
  index: number;
  lines: [start: number, end: number];
}

const STEP = /^ {2}(?:const \w+ = )?await test\.step\("(?<number>\d+)\. /u;
const STATUS = /\d{3}/u;
const CLEAN_UP = /^\s+left\.push\(\.\.\.await remove\("(?<number>\d+)\. /u;

/** Where each step stands in the written test. */
const blocksOf = (lines: string[]): Block[] =>
  lines.flatMap((line, start) => {
    const step = STEP.exec(line)?.[1];
    const number = step ?? CLEAN_UP.exec(line)?.[1];
    if (number === undefined) {
      return [];
    }
    const isEnd = (text: string): boolean =>
      step === undefined ? text.endsWith("));") : text === "  });";
    const length = lines.slice(start).findIndex(isEnd) + 1;
    return [{ index: Number(number) - 1, lines: [start, start + length] }];
  });

/** The lines of the test at `file` that a stack names, from 0. The message in front of it can hold anything, so it is not read. */
const framesOf = (
  { message, stack }: PlayedTry["errors"][number],
  file: string
): number[] =>
  (stack.startsWith(message) ? stack.slice(message.length) : "")
    .split("\n")
    .flatMap((line) => {
      const [, path, number] =
        /^\s+at (?:.*\()?(?<path>.*):(?<line>\d+):\d+\)?$/u.exec(line) ?? [];
      return path === file ? [Number(number) - 1] : [];
    });

/** The answer to a call of the clean-up: the one with its method and its path, apart from the ids in it. */
const cleanUpAnswer = (
  answers: Answer[],
  step: PlannedStep,
  status: string | undefined
): Answer | null => {
  const fixed = step.url
    .map((part) => (typeof part === "string" ? part : "\0"))
    .join("")
    .split("/");
  const isItsPath = ({ url }: Answer): boolean => {
    const { pathname, search } = new URL(url);
    const parts = `${pathname}${search}`.split("/");
    return (
      parts.length === fixed.length &&
      fixed.every((part, at) => part.includes("\0") || part === parts[at])
    );
  };
  const found = answers.filter(isItsPath);
  return (
    found.find((answer) => String(answer.status) === status) ??
    found.at(-1) ??
    null
  );
};

/** The steps that the test sends one after the other, by their places in the recording. */
const chainOf = (steps: PlannedStep[], cleaning: CleanUpPlan): number[] =>
  steps.flatMap((step, index) =>
    step.leftOut === undefined && !cleaning.isMoved(index) ? [index] : []
  );
/** The answers to the first `count` steps of the chain, by the places of the steps. */
const firstAnswers = (
  chain: number[],
  answers: Answer[],
  count: number
): Map<number, Answer> =>
  new Map(
    chain.slice(0, count).flatMap((place, at) => {
      const answer = answers[at];
      return answer === undefined ? [] : [[place, answer]];
    })
  );

type Found = Pick<FailedStep, "index" | "answer" | "before" | "isCleanUp">;

/** A failure of the clean-up, whose error names the call. The steps before it all passed. */
const inCleanUp = (
  left: Record<string, string | undefined>,
  steps: PlannedStep[],
  chain: number[],
  answers: Answer[]
): Found => {
  const index = Number(left.step) - 1;
  const step = steps[index];
  const status = STATUS.exec(left.came ?? "")?.[0];
  return {
    index,
    answer:
      step === undefined || left.came?.endsWith("no answer")
        ? null
        : cleanUpAnswer(answers.slice(chain.length), step, status),
    before: firstAnswers(chain, answers, chain.length),
    isCleanUp: true,
  };
};

/** A failure of a step, which the stack names, or of what stands before the first one. */
const inChain = (
  { file, errors, calls }: PlayedTry,
  {
    blocks,
    isLate,
    isUnanswered,
  }: {
    blocks: Block[];
    isLate: boolean;
    isUnanswered: boolean;
  },
  chain: number[],
  answers: Answer[]
): Found => {
  const lines = errors.flatMap((thrown) => framesOf(thrown, file));
  const named = lines.flatMap((line) =>
    blocks.filter(({ lines: [start, end] }) => line >= start && line < end)
  )[0]?.index;
  const isBefore = calls.length === 0 && !isLate;
  // A stack without a step of the test: then the calls that were answered say how far it came.
  const guess = isBefore
    ? undefined
    : chain[isLate ? answers.length : answers.length - 1];
  const index = named ?? guess ?? null;
  const at = index === null ? 0 : chain.indexOf(index);
  const own = index === null ? undefined : answers[at];
  // After a step without an answer comes the clean-up, and its answers are not that of the step.
  const isOwn = !isUnanswered || own?.isWhole === false || own?.isOnTheWay;
  return {
    index,
    answer: own !== undefined && isOwn ? own : null,
    before: firstAnswers(chain, answers, at),
    isCleanUp: false,
  };
};

/** `test` is the written test, whose steps are `steps`. */
export const failedStepOf = (
  played: PlayedTry,
  test: string,
  steps: PlannedStep[],
  cleaning: CleanUpPlan
): FailedStep => {
  const blocks = blocksOf(test.split("\n"));
  const answers = answersOf(played.calls);
  const chain = chainOf(steps, cleaning);
  const message = stripVTControlCharacters(played.errors[0]?.message ?? "");
  const isLate = played.status === "timedOut";
  const isUnanswered = isLate || NO_ANSWER.test(message);
  const left = LEFT.exec(message)?.groups;
  const found =
    left === undefined
      ? inChain(played, { blocks, isLate, isUnanswered }, chain, answers)
      : inCleanUp(left, steps, chain, answers);
  return {
    ...found,
    message,
    isLate,
    lines: blocks.find(({ index }) => index === found.index)?.lines ?? [0, 0],
  };
};
