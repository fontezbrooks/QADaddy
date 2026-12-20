// Pure: what happened to the step that failed, in words of this tool only. The error of a test can hold any text of the site, so nothing is taken
// from it: it is only compared with what this tool and Node say.

import { constants } from "node:os";

import { UNSURE } from "../extension/lib/clean-up-plan.ts";
import { neededText, neededValues } from "../extension/lib/playwright.ts";
import type { Plan } from "../extension/lib/types.ts";
import type { FailedStep } from "./failed-step.ts";
import { statusText } from "./failure-text.ts";
import { NO_ANSWER, NO_VALUE } from "./twice-reporter.ts";

export const LATE = "The time limit of the test was over";
const IN_THE_OUTPUT =
  "The test says more in the output of the run. It is not shown here, because a text of the site can stand in it.";
const REASONS = new RegExp(
  `\\b(?:${[...Object.keys(constants.errno), "ENOTFOUND", "EAI_AGAIN", "socket hang up", "Invalid URL"].join("|")})\\b`,
  "u"
);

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

export const whatHappened = (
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

/** Why a test failed before its first step. `masked` is the plan with the names that may be shown. */
const beforeFirstStep = (message: string, plan: Plan, masked: Plan): string => {
  const unset = plan.secrets.findIndex(({ name }) =>
    message.startsWith(`Error: Set the ${name} environment variable`)
  );
  if (unset !== -1) {
    return `The variable ${masked.secrets[unset]?.name} is not set.`;
  }
  const [blocked] = plan.blocked;
  return blocked !== undefined && message.startsWith(`Error: ${blocked}`)
    ? masked.blocked.join(" ")
    : IN_THE_OUTPUT;
};

/** What the error says beyond what whatHappened() tells, or "". */
export const errorWords = (
  { index, answer, message, isLate }: FailedStep,
  { plan, masked }: { plan: Plan; masked: Plan },
  { recorded, hasChanged }: { recorded: number; hasChanged: boolean }
): string => {
  const expired = plan.expiring.findIndex(({ name }) =>
    message.includes(`\nThe token in ${name} expired at `)
  );
  if (expired !== -1) {
    return `The token in ${masked.expiring[expired]?.name} has expired.`;
  }
  if (message.includes(UNSURE)) {
    return `It was not sent: ${UNSURE}.`;
  }
  if (index === null) {
    return isLate ? "" : beforeFirstStep(message, plan, masked);
  }
  if (NO_VALUE.test(message)) {
    const [line] = message.split("\n");
    const missing = neededValues(index, plan).findIndex(
      (value) => line === `Error: ${neededText(value)}`
    );
    const value = neededValues(index, masked)[missing];
    return value === undefined ? "" : `It is ${neededText(value)}.`;
  }
  const reason = NO_ANSWER.exec(message)?.groups?.reason;
  if (reason !== undefined) {
    const [known] = REASONS.exec(reason) ?? [];
    return known === undefined ? IN_THE_OUTPUT : `The reason: ${known}.`;
  }
  const isTold =
    isLate ||
    answer === null ||
    hasChanged ||
    !answer.isWhole ||
    !isRightStatus(answer.status, recorded);
  return isTold ? "" : IN_THE_OUTPUT;
};
