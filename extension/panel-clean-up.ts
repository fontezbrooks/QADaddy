// The mark "Use as clean-up" on the recorded DELETE calls, as panel.ts shows it. clean-up.ts says which calls can be used. Nothing here keeps state.
// The panel holds a marked call as its HAR entry: the number of a step changes when another one is removed or hidden.

import { markOf } from "./lib/clean-up.ts";
import type { CleanUpCall } from "./lib/clean-up.ts";
import { selectEntries } from "./lib/har.ts";
import { chainOf, cleanUps } from "./lib/recording.ts";
import type { Entry, Recording } from "./lib/types.ts";
import { el, isChecked, ui } from "./panel-parts.ts";

/** The marks as a file holds them. */
export const marksOf = (
  marked: Set<Entry>,
  entries: Entry[],
  origins: string[]
): string[] =>
  marked.size === 0
    ? []
    : selectEntries(entries, origins).flatMap((entry, index) =>
        marked.has(entry) ? [markOf(index)] : []
      );

/** The marked calls of an opened file. A mark that belongs to no DELETE is dropped. */
export const markedEntries = (recording: Recording): Set<Entry> => {
  const { kept } = chainOf(recording);
  return new Set(
    cleanUps(recording).flatMap(({ index, isMarked }) =>
      isMarked ? (kept[index] ?? []) : []
    )
  );
};

/** The marked calls after a tick. */
export const withMark = (
  marked: Set<Entry>,
  entry: Entry,
  isMarked: boolean
): Set<Entry> => {
  const others = [...marked].filter((other) => other !== entry);
  return new Set(isMarked ? [...others, entry] : others);
};

/** What is said next to the box. */
const noteOf = ({ reason, isMarked }: CleanUpCall): string => {
  if (reason !== null) {
    return isMarked
      ? `The mark has no effect: ${reason}.`
      : `Cannot be used as clean-up: ${reason}.`;
  }
  return isMarked ? "Runs after the last step, also when a step failed." : "";
};

/** The box of a DELETE. A mark without effect can still be taken away, so only a box that is not ticked is ever disabled. */
export const cleanUpBox = (
  call: CleanUpCall,
  onMark: (isMarked: boolean) => void
): HTMLDivElement => {
  const { index, reason, isMarked } = call;
  const id = `clean-up-${index + 1}`;
  const box = el("input", {
    type: "checkbox",
    value: String(index),
    checked: isMarked,
    disabled: reason !== null && !isMarked,
    ariaLabel: `Use as clean-up, step ${index + 1}`,
    onchange: (event) => onMark(isChecked(event.target)),
  });
  box.setAttribute("aria-describedby", id);
  return el(
    "div",
    { className: "clean-up" },
    el(
      "label",
      { className: "inline" },
      box,
      el("span", {}, "Use as clean-up")
    ),
    el(
      "span",
      { id, className: reason !== null && isMarked ? "error" : "muted" },
      noteOf(call)
    )
  );
};

const boxes = (): HTMLInputElement[] => [...ui.steps.querySelectorAll("input")];
/** Draws the steps with `draw`. The box that has the focus keeps it, because a mark draws the list again. */
export const keepingFocus = (draw: () => void): void => {
  const focused = boxes().find((one) => one === document.activeElement)?.value;
  draw();
  boxes()
    .find(({ value }) => value === focused)
    ?.focus();
};

/** What is said of the marks under the list of steps. `isFollowed` is false for an output that follows no mark. */
export const cleanUpNote = (
  calls: CleanUpCall[],
  isFollowed: boolean
): string => {
  if (calls.some(({ isMarked }) => isMarked) && !isFollowed) {
    return "The marks for clean-up do not count in this output. It deletes nothing after a failure.";
  }
  return calls.some(({ reason }) => reason === null)
    ? "Use a DELETE as clean-up, and the script sends it after the last step, also when a step failed. It deletes only what the same run made."
    : "";
};
