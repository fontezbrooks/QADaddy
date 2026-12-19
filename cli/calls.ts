// What the tool says of the calls of a recording: their names without ids, and which marks for clean-up have no effect in a run.

import { chainOf, cleanUps } from "../extension/lib/recording.ts";
import { callName } from "../extension/lib/refusal-steps.ts";
import type { Recording } from "../extension/lib/types.ts";

/** The calls of a recording in words without ids: POST /api/rooms/*. undefined for one that is left out. */
export const callsOf = (recording: Recording): (string | undefined)[] => {
  const { steps, activeLinks } = chainOf(recording);
  return steps.map((step, index) => {
    const linked = activeLinks
      .filter(({ toStep, where }) => toStep === index && where === "path")
      .map(({ at }) => at);
    return step.leftOut ? undefined : callName(step, new Set(linked));
  });
};

/** One line for each mark that changes nothing, and why. `other` is the name of an output that follows no mark. */
export const cleanUpNotes = (
  recording: Recording,
  other?: string
): string[] => {
  if (recording.cleanUp.length === 0) {
    return [];
  }
  const marked = cleanUps(recording).filter(({ isMarked }) => isMarked);
  if (other !== undefined) {
    return marked.length === 0
      ? []
      : [
          `The marks for clean-up do not count in the ${other} test. It deletes nothing after a failure.`,
        ];
  }
  const calls = callsOf(recording);
  return marked
    .filter(({ isUsed }) => !isUsed)
    .map(
      ({ index, reason }) =>
        `Step ${index + 1}, ${calls[index]}, does not run as clean-up but at its place: ${reason}.`
    );
};
