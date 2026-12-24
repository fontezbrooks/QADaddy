// Which step of a recording signs in. The scripts need no such name: they send every call in its recorded order. The panel and the command
// name it in one line, and each runnable output says why it stopped when the server refuses it. The rules, in this order, on the steps
// that are sent and got an answer below 400:
// 1. the first that sends a password;
// 2. else the first that sets a cookie which a later step to its address sends, and which no step had sent or set before;
// 3. else the first whose answer gives the token that a later Authorization header sends.

import { expected } from "./correlate.ts";
import { PASSWORD_FIELD, requestFields } from "./plan-fields.ts";
import type { Link, PlannedSignIn, RequestField, Step } from "./types.ts";

export type SignInRule = PlannedSignIn["rule"];
/** The sign-in: its place in the steps, and the rule that found it. */
export interface SignInCall {
  index: number;
  rule: SignInRule;
}

const COOKIE_HEADER = /^cookie$/iu;
const AUTHORIZATION = /^authorization$/iu;

const hasWorked = (step: Step): boolean =>
  !step.leftOut && step.status > 0 && step.status < 400;

const typedFields = (step: Step): RequestField[] =>
  requestFields(step).filter(
    ({ where, value }) =>
      where !== "query" && typeof value === "string" && value !== ""
  );

/** The fields of a step that send a password. */
export const passwordsOf = (step: Step): RequestField[] =>
  typedFields(step).filter(({ keys }) =>
    keys.some((key) => PASSWORD_FIELD.test(key))
  );

const originOf = (step: Step): string => new URL(step.url).origin;
const sentCookies = (step: Step): string[] =>
  step.headers
    .filter(({ name }) => COOKIE_HEADER.test(name))
    .flatMap(({ value }) =>
      value.split(";").map((pair) => (pair.split("=")[0] ?? "").trim())
    );

// A cookie that this step set first, for its own address, and that a later step to that address sends.
const startsSession = (steps: Step[], index: number): boolean => {
  const setter = expected(steps[index], "a step");
  const own = (step: Step): boolean =>
    !step.leftOut && originOf(step) === originOf(setter);
  const earlier = steps.slice(0, index).filter(own);
  const later = steps.slice(index + 1).filter(own);
  return setter.setCookies.some(
    (name) =>
      later.some((step) => sentCookies(step).includes(name)) &&
      !earlier.some(
        (step) =>
          step.setCookies.includes(name) || sentCookies(step).includes(name)
      )
  );
};

const givesToken = (steps: Step[], links: Link[], index: number): boolean =>
  links.some(
    (link) =>
      link.fromStep === index &&
      link.where === "header" &&
      AUTHORIZATION.test(steps[link.toStep]?.headers[link.at]?.name ?? "")
  );

/** The place of the first step that rule 1 names, or -1. The refusal test signs in with it, so it names the step that the panel names. */
export const passwordStep = (steps: Step[]): number =>
  steps.findIndex((step) => hasWorked(step) && passwordsOf(step).length > 0);

/** The step that signs in, by the rules above, or null when none does. `links` are the ticked ones. */
export const findSignIn = (steps: Step[], links: Link[]): SignInCall | null => {
  const stepAt = (index: number): Step => expected(steps[index], "a step");
  const rules: [rule: SignInRule, isFound: (index: number) => boolean][] = [
    ["password", (index) => passwordsOf(stepAt(index)).length > 0],
    ["cookie", (index) => startsSession(steps, index)],
    ["token", (index) => givesToken(steps, links, index)],
  ];
  for (const [rule, isFound] of rules) {
    const index = steps.findIndex((step, at) => hasWorked(step) && isFound(at));
    if (index !== -1) {
      return { index, rule };
    }
  }
  return null;
};

/** The beginning of the message of a refused sign-in, without the status and what follows it. */
export const refusedSignIn = (number: number): string =>
  `The sign-in (step ${number}) was refused with`;

/** What to do about a refused sign-in. `passwords` are the variables of its password fields: names, never values. */
export const refusedAdvice = (passwords: string[]): string =>
  passwords.length === 0
    ? "Record again from the sign-in page."
    : `The recorded password may have changed: set ${passwords.join(" and ")}, or record again.`;
