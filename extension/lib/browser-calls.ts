// Which recorded calls the browser test checks after an action, and how long it waits for each. browser-plan.ts makes the plan of the
// whole test with them.

import { callsByAction } from "./actions.ts";
import { withoutQuery } from "./calls.ts";
import type { ComparedCalls, ToldApart } from "./calls.ts";
import { expected, isObject, parseJson } from "./correlate.ts";
import { CLOCK_SLACK_MS, endOf, startedAt } from "./har.ts";
import { timerCalls } from "./timers.ts";
import type {
  Action,
  Entry,
  Json,
  Link,
  Plan,
  SentStep,
  Step,
} from "./types.ts";

const READ_METHODS = new Set(["GET", "HEAD"]);
// A call that starts later than this after an action, and after the calls the action made, is most likely made by a timer.
const CAUSED_MS = 1000 + CLOCK_SLACK_MS;
// for a read after the end of another call
const PROMPT_MS = 200;
// What took longer than this in the recording may take twice that time, and 10 seconds more, in a run.
const SLOW_S = 5;

export const timeOf = ({ at }: Pick<Action, "at">): number => Date.parse(at);
export const isOpen = ({ kind }: Pick<Action, "kind">): boolean =>
  kind === "open";
export const isFrame = ({ kind }: Pick<Action, "kind">): boolean =>
  kind === "frame";
/** The item of `list` at `index`, which is there by construction: the calls and the actions are known by their places. */
export const itemAt = <T>(list: T[], index: number): T =>
  expected(list[index], "an item at this place");
/** The step at `index` of the plan, which is one that the test waits for or opens. */
export const sentAt = (plan: Plan, index: number): SentStep => {
  const step = itemAt(plan.steps, index);
  return expected(
    step.leftOut === undefined ? step : undefined,
    "a step that is not left out"
  );
};

/** A call that an action waits for, see checkedCalls(). */
export interface CheckedCall extends Partial<
  Pick<ToldApart, "like" | "unlike">
> {
  index: number;
  nth?: number;
  isNeeded?: true;
  isFresh?: true;
  after?: number;
  seconds?: number;
  isRead?: true;
  beside?: number;
  page?: number;
  status?: number;
}
/** Why a call is not checked, in words for one such call and for several. */
export type Reason = [one: string, several: string];
/** What checkedCalls() gives. `calls`, `skipped` and `made` have a list for each action, and the numbers are places in the steps. */
export interface ChosenCalls {
  calls: CheckedCall[][];
  skipped: { index: number; why: string }[][];
  leads: Set<number>;
  made: number[][];
  caused: Set<number>;
  notChecked: Reason[];
  mixed: Map<number, number[]>;
}
/** A link to a record that another run has another id for. With `before` the id is the `nth` new one in the list, compared with the answer of that step. */
export type LastingLink = Link & {
  before?: number;
  nth?: number;
  isUnsure?: true;
};

// ---------- what a call is ----------

// The words of a GraphQL text outside all brackets: "query A" or "fragment F on T mutation B".
const outerWords = (text: string): string => {
  const bare = text.replaceAll(
    /"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n]*/gu,
    " "
  );
  let [depth, words] = [0, ""];
  for (const char of bare) {
    const isOpening = "{([".includes(char);
    const isClosing = "})]".includes(char);
    if (depth === 0 && !isClosing) {
      words += isOpening ? " " : char;
    }
    depth += Number(isOpening) - Number(isClosing);
  }
  return words;
};

// A GraphQL operation that only reads. Without its text, as when a page sends only a hash, nobody can tell.
const isQuery = (operation: Json): boolean => {
  if (!isObject(operation) || typeof operation.query !== "string") {
    return false;
  }
  const found = [
    ...outerWords(operation.query).matchAll(
      /\b(?<kind>query|mutation|subscription)\b\s*(?<name>\w*)/gu
    ),
  ].map(([, type, name]) => ({ type, name }));
  const named = found.find(
    ({ name }) => name !== "" && name === operation.operationName
  );
  if (named !== undefined) {
    return named.type === "query";
  }
  return found.length === 0
    ? /^\s*\{/u.test(operation.query.replaceAll(/#[^\n]*/gu, ""))
    : found.every(({ type }) => type === "query");
};

const operationsOf = (step: Pick<Step, "body">): Json[] =>
  [parseJson(step.body) ?? []].flat();
export const isGraphql = (step: Pick<Step, "body">): boolean =>
  operationsOf(step).some(
    (operation) =>
      isObject(operation) &&
      (typeof operation.query === "string" ||
        typeof operation.operationName === "string")
  );
export const isRead = (step: Pick<Step, "method" | "body">): boolean =>
  READ_METHODS.has(step.method) ||
  (step.method === "POST" &&
    operationsOf(step).length > 0 &&
    operationsOf(step).every(isQuery));

// ---------- which calls are checked ----------

// When the last part of an action was done: the field was left, or a question of the browser was answered.
const doneAt = (action: Action): number =>
  Math.max(
    ...[
      action.leftAt ?? action.at,
      ...(action.dialogs ?? []).map((dialog) => dialog.at),
    ].map(Date.parse)
  );

/** Which calls followed from their action: right after it, or right after a call that did. `made` are the calls of each action. */
const causedCalls = (
  actions: Action[],
  made: number[][],
  kept: Entry[]
): Set<number> => {
  const caused = new Set<number>();
  for (const [at, calls] of made.entries()) {
    let until = doneAt(itemAt(actions, at));
    for (const index of calls) {
      const entry = itemAt(kept, index);
      if (startedAt(entry) <= until + CAUSED_MS) {
        caused.add(index);
        until = Math.max(until, endOf(entry));
      }
    }
  }
  return caused;
};

/**
 * The same for reads, with less time after a call. A page also reads when it is scrolled or when the mouse is over a link, and
 * the recorder sees neither. A page that needed an answer for its next read sends it at once, and a person takes longer.
 */
const promptCalls = (
  actions: Action[],
  made: number[][],
  kept: Entry[],
  caused: Set<number>,
  isWrite: (index: number) => boolean
): Set<number> => {
  const promptOf = (calls: number[], at: number): number[] => {
    const action = itemAt(actions, at);
    const prompt: number[] = [];
    for (const index of calls) {
      const start = startedAt(itemAt(kept, index));
      const isAfterAction = [timeOf(action), doneAt(action)].some(
        (time) => start <= time + CAUSED_MS
      );
      const isAfterCall = prompt.some(
        (other) =>
          start >= endOf(itemAt(kept, other)) - CLOCK_SLACK_MS &&
          start <= endOf(itemAt(kept, other)) + PROMPT_MS
      );
      if (isWrite(index) ? caused.has(index) : isAfterAction || isAfterCall) {
        prompt.push(index);
      }
    }
    return prompt;
  };
  return new Set(made.flatMap(promptOf));
};

// Where a page is, without what changes in it. Some pages keep their place after a "#".
const placeOfPage = ({ page }: Pick<Action, "page">): string =>
  `${withoutQuery(page)}${/^#!?\//u.test(new URL(page).hash) ? new URL(page).hash : ""}`;

/** For each action the one that opened its page: an opening, or an earlier action after which the address was another one. */
const pageOpeners = (
  actions: Action[]
): {
  leads: Set<number>;
  openers: number[];
} => {
  const done = actions
    .map((action, at) => ({ action, at }))
    .filter(({ action }) => !isFrame(action));
  const leads = new Set(
    done.flatMap(({ action, at }, index) =>
      index + 1 < done.length &&
      placeOfPage(itemAt(done, index + 1).action) !== placeOfPage(action)
        ? [at]
        : []
    )
  );
  return {
    leads,
    openers: actions.map((action, at) =>
      isOpen(action)
        ? at
        : Math.max(
            0,
            actions.findLastIndex(
              (other, index) =>
                index < at && (isOpen(other) || leads.has(index))
            )
          )
    ),
  };
};

/**
 * The calls each action waits for, as lists of { index, nth, isNeeded, isFresh, after, seconds, isRead, beside, page, status, like, unlike }, `index` is the place in `steps`:
 * what followed from the action, and any call that a later address needs an id from.
 * Not a read that the page had made before a write of the same action: how often a page refreshes depends on the speed.
 * `neededByPages` are the steps that opened addresses need an id from. `skipped` are the writes that are
 * not awaited, as { index, why }: the page made them by itself, as far as the times tell.
 * `nth` counts the calls that look like this one since the page was opened: at another speed a page can send a call before the
 * click. `like` and `unlike` tell it from others of its name, see comparedCalls(). `compared` comes from there.
 * `after` is the place in the list of the write of the same action that a needed read followed on, and `isFresh` says that it
 * came after the writes of the actions before. `page` is the number of a step that is a page load, which only a page load of the browser is, and `status` its recorded status.
 */
export const checkedCalls = ({
  actions,
  kept,
  steps,
  links,
  neededByPages,
  compared,
}: {
  actions: Action[];
  kept: Entry[];
  steps: Step[];
  links: LastingLink[];
  neededByPages: number[];
  compared: ComparedCalls;
}): ChosenCalls => {
  const { before, byAction } = callsByAction(actions, kept);
  const made = byAction.map((calls, at) =>
    at === 0 ? [...before, ...calls] : calls
  );
  const ownerOf = (index: number): number =>
    made.findIndex((calls) => calls.includes(index));
  const { leads, openers } = pageOpeners(actions);
  const isWrite = (index: number): boolean => !isRead(itemAt(steps, index));
  const caused = causedCalls(actions, made, kept);
  const prompt = promptCalls(actions, made, kept, caused, isWrite);
  const { keyOf, timerKeyOf, hasNameOf, toldApart } = compared;
  const sinceOpened = (index: number): number[] =>
    made.slice(openers[ownerOf(index)], ownerOf(index) + 1).flat();
  // The first call of a kind can be a page that loads slowly. One more that followed from nothing is a timer.
  // Only on that page: on another one the same call can be what a click makes. There its distance to the others tells.
  const onItsPage = (index: number): string =>
    `${openers[ownerOf(index)]} ${timerKeyOf(index)}`;
  const isAgain = (index: number): boolean =>
    sinceOpened(index).some(
      (other) =>
        other < index &&
        itemAt(steps, other).status !== 0 &&
        timerKeyOf(other) === timerKeyOf(index)
    );
  const repeated = new Set(
    steps.flatMap((_, index) =>
      !caused.has(index) && isAgain(index) ? [onItsPage(index)] : []
    )
  );
  const timed = timerCalls(kept, caused, timerKeyOf);
  const isRepeated = (index: number): boolean =>
    repeated.has(onItsPage(index)) || timed.has(index);
  // Since the page was loaded: a click that shows another page of the site leaves its data in place.
  const isRefresh = (index: number): boolean => {
    const owner = ownerOf(index);
    const loaded = Math.max(
      0,
      actions.findLastIndex((action, at) => at <= owner && isOpen(action))
    );
    const first = expected(
      made
        .slice(loaded, owner + 1)
        .flat()
        .find((other) => keyOf(other) === keyOf(index)),
      "the call itself, or one like it"
    );
    return (
      !isWrite(index) &&
      itemAt(made, owner).some((other) => isWrite(other) && first < other) &&
      first !== index
    );
  };
  const needed = new Set(neededByPages);

  // From the last call to the first: an address can need an id that an earlier call returned.
  const chosen = new Set(
    steps
      .map((_, index) => index)
      .toReversed()
      .filter((index) => {
        const owner = ownerOf(index);
        // Nobody repeats what was done in a frame, and a call without an answer has nothing to wait for. A page load is
        // a step only when a sign-in form sent it, and the test checks it like a call.
        if (
          itemAt(steps, index).leftOut ||
          itemAt(steps, index).status === 0 ||
          isFrame(itemAt(actions, owner))
        ) {
          return false;
        }
        const isItsOwn =
          !isRepeated(index) && prompt.has(index) && !isRefresh(index);
        if (!isItsOwn && !needed.has(index)) {
          return false;
        }
        for (const source of links
          .filter(({ toStep }) => toStep === index)
          .flatMap(sourcesOf)) {
          needed.add(source);
        }
        return true;
      })
  );

  // ponytail: a call that a page repeats until it has its answer may be repeated another number of times in a run.
  const isOnce = (index: number, calls: number[]): boolean => {
    const equal = calls.filter((other) => keyOf(other) === keyOf(index));
    return (
      equal.indexOf(index) <=
      Math.max(
        0,
        equal.findLastIndex((other) => needed.has(other))
      )
    );
  };
  // A read by POST, as a search or a GraphQL query is.
  const isReadBySending = (index: number): boolean =>
    !isWrite(index) && !READ_METHODS.has(itemAt(steps, index).method);
  // How many of `calls` have the name of the call at `index`, next to those that nothing tells apart from it.
  const sameNameCount = (
    index: number,
    calls: number[],
    mixed: number[]
  ): number =>
    calls.filter(
      (other) =>
        other !== index && hasNameOf(index, other) && !mixed.includes(other)
    ).length;
  // The number and the status of a step that is a page load.
  const pageOf = (index: number): Pick<CheckedCall, "page" | "status"> =>
    itemAt(steps, index).isPageLoad
      ? { page: index + 1, status: itemAt(steps, index).status }
      : {};
  const awaited = (index: number, at: number, list: number[]): CheckedCall => {
    const isFromBefore = openers[at] !== at;
    const { like, unlike, mixed } = toldApart(index, sinceOpened(index));
    const beside =
      unlike.length === 0 ? 0 : sameNameCount(index, itemAt(made, at), mixed);
    const nth =
      1 +
      mixed.filter(
        (other) => other < index && itemAt(steps, other).status !== 0
      ).length;
    const isBefore = (other: number): boolean =>
      endOf(itemAt(kept, other)) <= startedAt(itemAt(kept, index));
    const isNeededRead = needed.has(index) && !isWrite(index);
    const writesBefore = list
      .filter((other) => isWrite(other) && isBefore(other))
      .toSorted((a, b) => endOf(itemAt(kept, b)) - endOf(itemAt(kept, a)));
    const followed = isNeededRead ? writesBefore : [];
    const earlier = [...chosen].filter(
      (other) =>
        isWrite(other) &&
        ownerOf(other) < at &&
        ownerOf(other) >= itemAt(openers, at)
    );
    const delay = Math.round(
      (startedAt(itemAt(kept, index)) - timeOf(itemAt(actions, at))) / 1000
    );
    const took =
      (endOf(itemAt(kept, index)) - timeOf(itemAt(actions, at))) / 1000;
    const isFresh =
      isNeededRead &&
      followed.length === 0 &&
      earlier.length > 0 &&
      earlier.every(isBefore);
    const neededSeconds = needed.has(index) && delay > 1 ? delay : 0;
    const seconds = took > SLOW_S ? Math.round(2 * took) : neededSeconds;
    return {
      index,
      ...(isFromBefore && nth > 1 ? { nth } : {}),
      ...(needed.has(index) && isFromBefore ? { isNeeded: true } : {}),
      ...(isFresh ? { isFresh } : {}),
      ...(followed.length > 0
        ? { after: list.indexOf(itemAt(followed, 0)) }
        : {}),
      ...(seconds > 0 ? { seconds } : {}),
      ...(isReadBySending(index) ? { isRead: true } : {}),
      ...(beside > 0 ? { beside } : {}),
      ...pageOf(index),
      ...(unlike.length > 0 ? { like, unlike } : {}),
    };
  };
  const calls = made.map((own, at) =>
    own
      .filter((index) => chosen.has(index))
      .filter((index, _, list) => isOnce(index, list))
      .map((index, _, list) => awaited(index, at, list))
  );
  const skipped = made.map((own, at) =>
    own
      .filter(
        (index) =>
          isWrite(index) &&
          !chosen.has(index) &&
          !itemAt(steps, index).leftOut &&
          itemAt(steps, index).status !== 0 &&
          !isFrame(itemAt(actions, at))
      )
      .map((index) => ({
        index,
        why: isRepeated(index)
          ? "The page repeats it by itself."
          : `It began ${Math.round((startedAt(itemAt(kept, index)) - timeOf(itemAt(actions, at))) / 1000)} s after this action, so the page may have made it by itself.`,
      }))
  );
  const whyNot = (index: number): Reason => {
    const [owner, kind] = [ownerOf(index), isWrite(index) ? "write" : "read"];
    if (itemAt(steps, index).leftOut) {
      return ["that no script can replay", "that no script can replay"];
    }
    if (itemAt(steps, index).status === 0) {
      return ["without an answer", "without an answer"];
    }
    if (isFrame(itemAt(actions, owner))) {
      return ["from an embedded frame", "from an embedded frame"];
    }
    if (chosen.has(index)) {
      return ["equal to a checked one", "equal to a checked one"];
    }
    if (isRepeated(index)) {
      return ["repeated by the page", "repeated by the page"];
    }
    if (isRefresh(index)) {
      return ["refresh after a write", "refreshes after a write"];
    }
    return [`${kind} that began late`, `${kind}s that began late`];
  };
  const checked = new Set(calls.flat().map(({ index }) => index));
  const notChecked = steps.flatMap((_, index) =>
    checked.has(index) ? [] : [whyNot(index)]
  );
  const mixed = new Map(
    [...checked].map((index): [index: number, others: number[]] => [
      index,
      toldApart(index, sinceOpened(index)).mixed.filter(
        (other) =>
          itemAt(steps, other).status !== 0 && !itemAt(steps, other).leftOut
      ),
    ])
  );
  return { calls, skipped, leads, made, caused, notChecked, mixed };
};

// ---------- where an id comes from ----------

export const sourcesOf = ({
  fromStep,
  before,
}: Pick<LastingLink, "fromStep" | "before">): number[] =>
  before === undefined ? [fromStep] : [fromStep, before];
