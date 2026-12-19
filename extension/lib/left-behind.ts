// Pure: the records that a chain makes, and those of them that stay on the site, as far as the recording says it.

import { CREATED, withoutQuery } from "./clean-up-plan.ts";
import { answersItsParent } from "./clean-up.ts";
import type { Plan, Step } from "./types.ts";

const SUCCESS = 200;
const REDIRECT = 300;

/** The numbers of the steps that make a record, and of those whose record no step deletes. A record is deleted by a call whose address ends with its id. */
export const recordsOf = (
  steps: Step[],
  { sent }: Plan
): { made: number[]; left: number[] } => {
  const made = steps.flatMap((step, index) =>
    step.leftOut === null && step.status === CREATED && !answersItsParent(step)
      ? [index + 1]
      : []
  );
  const deleted = new Set(
    sent
      .filter(
        ({ method, status }) =>
          method === "DELETE" && status >= SUCCESS && status < REDIRECT
      )
      .map(({ url }) =>
        withoutQuery(url).findLast((part) => part !== "/" && part !== "")
      )
      .flatMap((part) =>
        typeof part === "object" && part.path !== undefined
          ? [part.step + 1]
          : []
      )
  );
  return { made, left: made.filter((number) => !deleted.has(number)) };
};
