// Pure: which calls of a recording must be refused when something is missing, and how each is sent: without sign-in,
// without the CSRF token, or as another user. refusal-test.ts writes the test from this.
// A refusal that comes for another reason proves nothing, so a call that cannot be sent with one thing wrong only is
// left out, and `notes` says why.

import { isGraphql, isRead, itemAt } from "./browser-plan.ts";
import { fieldKey } from "./codegen.ts";
import { isObject } from "./correlate.ts";
import { ASP_NET_TOKEN, CSRF } from "./headers.ts";
import {
  SIGN_OUT,
  hasWorked,
  hasGraphqlAnswer,
  readSteps,
} from "./refusal-steps.ts";
import type { Facts } from "./refusal-steps.ts";
import type { Choices, Link, Place, Plan, Step } from "./types.ts";

export type { SignIn } from "./refusal-steps.ts";

// `mark` is what a failure prints and "Calls not to check" takes.
export const KINDS = [
  { id: "noSignIn", mark: "no sign-in" },
  { id: "noToken", mark: "no CSRF token" },
  { id: "otherUser", mark: "other user" },
] as const;
const [NO_SIGN_IN, NO_TOKEN, OTHER_USER] = KINDS;
type Kind = (typeof KINDS)[number];
export type Mark = Kind["mark"];
export const DEFAULT_STATUSES: Record<Kind["id"], number[]> = {
  noSignIn: [401, 403],
  noToken: [403, 419],
  otherUser: [403, 404],
};

// ---------- the choices of the person ----------

// What a site answers when the call was wrong in another way, too early, or when it broke.
const PROVES_NOTHING = new Set([400, 408, 422, 429]);
const canRefuse = (status: unknown): status is number =>
  typeof status === "number" &&
  Number.isInteger(status) &&
  status >= 300 &&
  status < 500 &&
  !PROVES_NOTHING.has(status);

/** "401, 404" as { statuses, invalid }. `invalid` are the words that are no status of a refusal. */
export const parseStatuses = (
  text: string
): {
  statuses: number[];
  invalid: string[];
} => {
  const words = text.split(/[\s,]+/u).filter(Boolean);
  return {
    statuses: [...new Set(words.map(Number).filter(canRefuse))],
    invalid: words.filter((word) => !canRefuse(Number(word))),
  };
};

/** No choice made: `statuses` holds only the kinds whose statuses differ from the default. */
export const NO_CHOICES: Choices = { statuses: {}, openCalls: [] };

/** The choices in a saved file. What is no choice is left out. */
export const readChoices = (field: unknown): Choices => {
  const { openCalls: marks, statuses: lists }: Record<string, unknown> =
    isObject(field) ? field : {};
  const openCalls = Array.isArray(marks)
    ? marks.filter((call) => typeof call === "string")
    : [];
  const statuses = KINDS.flatMap(
    ({ id }): [id: Kind["id"], statuses: number[]][] => {
      const list = isObject(lists) ? lists[id] : undefined;
      const usable = Array.isArray(list) ? list.filter(canRefuse) : [];
      return usable.length === 0 ? [] : [[id, usable]];
    }
  );
  return { statuses: Object.fromEntries(statuses), openCalls };
};

export const hasChoices = ({ statuses, openCalls }: Choices): boolean =>
  openCalls.length > 0 || Object.keys(statuses).length > 0;

const plain = (call: string): string => call.replaceAll(/\s+/gu, " ").trim();

// ---------- another user ----------

// The steps that made the records under which the record of a step was made: the room of an invite.
const stepsAbove = (
  index: number,
  recordLinks: Link[][],
  seen = new Set<number>()
): Set<number> => {
  for (const { fromStep } of itemAt(recordLinks, index)) {
    if (seen.has(fromStep)) {
      continue;
    }
    seen.add(fromStep);
    stepsAbove(fromStep, recordLinks, seen);
  }
  return seen;
};

/** True when a write can change a record that the run did not make. The room in the address of an invite that the run made is not changed. */
const changesOldRecord = (
  index: number,
  { recordLinks, hasOldId, isMade, makesRecord }: Facts
): boolean => {
  const own = itemAt(recordLinks, index);
  if (hasOldId[index]) {
    return true;
  }
  const isBelowOld = ({ fromStep }: Link): boolean =>
    own.some(
      (link) =>
        isMade(link) && stepsAbove(link.fromStep, recordLinks).has(fromStep)
    );
  return (
    !makesRecord(index) &&
    own.some((link) => !isMade(link) && !isBelowOld(link))
  );
};

/**
 * The records of the first user to ask for at a step, as lists of the steps that made them. In each list one record is the
 * wrong one, with those it hangs under: an invite with its room. All others are the second user's own. A room
 * without its own invite is not asked for, because such a pair is never found.
 */
const foreignSets = (
  index: number,
  { recordLinks, isMade }: Facts
): number[][] => {
  const above = (at: number): Set<number> => stepsAbove(at, recordLinks);
  const own = itemAt(recordLinks, index);
  const here = [...new Set(own.map(({ fromStep }) => fromStep))];
  const made = here.filter((step) =>
    own.filter(({ fromStep }) => fromStep === step).every(isMade)
  );
  const withParents = (step: number): number[] => [
    ...here.filter((other) => above(step).has(other)),
    step,
  ];
  const singles = made
    .filter((step) => !here.some((other) => above(other).has(step)))
    .flatMap((step): number[][] => [withParents(step), [step]]);
  const all = [...new Set(made.flatMap(withParents))];
  const sets = (made.length === 0 ? [] : [all, ...singles]).map((set) =>
    set.toSorted((a, b) => a - b)
  );
  return [
    ...new Map(
      sets.map((set): [steps: string, set: number[]] => [set.join(","), set])
    ).values(),
  ];
};

/** Why the second user cannot send a step itself, or ''. */
const secondCannot = (index: number, facts: Facts, steps: Step[]): string => {
  const { start, hasOldId, headersOf, secretsIn } = facts;
  const unknown = headersOf(index, "token", "identity").find(
    ({ name, ref }) =>
      ref === undefined &&
      !facts.isApps(
        itemAt(steps, index).headers.find((header) => header.name === name)
          ?.value
      )
  );
  if (unknown) {
    return `sends ${unknown.name}, and no recorded answer gave its value`;
  }
  if (index === start) {
    return "";
  }
  if (hasOldId[index]) {
    return "sends an id from the recording, and that record is the first user's";
  }
  if (
    [...secretsIn(index, true), ...secretsIn(index, false)].some(
      ({ link }) => !link
    )
  ) {
    return "sends a password or a token that no recorded answer gave";
  }
  return "";
};

// Every step that has to come first, so that `index` can be sent: those whose answers it takes values from.
const neededBy = (
  index: number,
  linksOf: Link[][],
  seen = new Set<number>()
): Set<number> => {
  if (seen.has(index)) {
    return seen;
  }
  seen.add(index);
  for (const { fromStep } of itemAt(linksOf, index)) {
    neededBy(fromStep, linksOf, seen);
  }
  return seen;
};

const NO_SECOND_SIGN_IN =
  "the recording has no sign-in call with an address and a password. Record again from the sign-in page.";
const NO_RECORDS =
  "no call sends the id of a record that an earlier call of the recording made.";

// Why no step can be sent by a second user, or ''.
const whyNoSecond = (facts: Facts, plan: Plan, steps: Step[]): string => {
  if (facts.signIn === null) {
    return NO_SECOND_SIGN_IN;
  }
  const reason = secondCannot(facts.signIn.index, facts, steps);
  if (reason !== "") {
    return `the sign-in ${reason}.`;
  }
  const taken = plan.secrets.find(({ name }) =>
    ["QADADDY_EMAIL_2", "QADADDY_PASSWORD_2"].includes(name)
  );
  return taken
    ? `the recording itself signs in with two accounts and needs ${taken.name}.`
    : "";
};

// ---------- all of it ----------

const OLD_RECORD =
  "it changes a record that was there before the run, and only records that the run made are used";

const NO_RECORD =
  "it names no record that the run made, and its answer gave no id of a new one, so it can change something that was there before the run, such as a setting";

const ASP_NET =
  "ASP.NET answers 400 when the token is missing, and a site answers the same to a call that is wrong in another way";

// Why a call cannot be sent without sign-in, or ''.
const whyNotAlone = (index: number, { secretsIn, names }: Facts): string => {
  if (secretsIn(index, false).length > 0) {
    return "it has a password or a token in its body";
  }
  return SIGN_OUT.test(itemAt(names, index))
    ? "it ends the session, and most sites answer the same without one"
    : "";
};

const BEFORE_SIGN_IN =
  "the page itself sent it before it had a token, with no more than a cookie that everybody gets, so it looks open on purpose";

// Why no refusal of a call could be told from its real answer, or ''.
const whyUnusable = (step: Step): string => {
  if (!hasWorked(step)) {
    return `it was recorded with the status ${step.status}, so nothing shows that the call is right`;
  }
  if (step.status >= 300 && step.status !== 304) {
    return "it was recorded with a redirect, and a refusal can look the same";
  }
  return isGraphql(step) && !hasGraphqlAnswer(step)
    ? "its recorded answer held no data, an empty list for example, so a refusal would look the same. A hole here stays unseen. Record it again when there is something in it, and it is tested"
    : "";
};

/** A kind of refusal that fits a step. `reason` is why it cannot be tested, or ''. `sets` has an item for each call to send, see foreignSets(). */
interface FittingKind {
  kind: Kind;
  reason: string;
  sets: (number[] | undefined)[];
}

/** The kinds of refusal that fit the step at `index`. */
const kindsAt = (
  index: number,
  steps: Step[],
  facts: Facts,
  noSecond: string
): FittingKind[] => {
  const { headersOf, fieldsOf, hasOldId, recordLinks, linksOf } = facts;
  const isWrite = !isRead(itemAt(steps, index));
  const old = isWrite && changesOldRecord(index, facts) ? OLD_RECORD : "";
  const unnamed = isWrite && facts.namesNoRecord(index) ? NO_RECORD : "";
  const hasTokenTwice = fieldsOf(index).some(({ keys }) =>
    keys.some((key) => CSRF.test(key))
  );
  const isAspNet = headersOf(index, "token").every(({ name }) =>
    ASP_NET_TOKEN.test(name)
  );
  const noTokenAlone = isAspNet ? ASP_NET : unnamed;
  const noToken: FittingKind[] =
    isWrite && headersOf(index, "token").length > 0
      ? [
          {
            kind: NO_TOKEN,
            reason:
              old ||
              (hasTokenTwice
                ? "it has the token in its address or its body too"
                : noTokenAlone),
            sets: [undefined],
          },
        ]
      : [];

  const blocked = [...neededBy(index, linksOf)]
    .map((at): [step: number, reason: string] => [
      at,
      noSecond === "" ? secondCannot(at, facts, steps) : "",
    ])
    .find(([, reason]) => reason !== "");
  const sets = foreignSets(index, facts);
  const noOwner =
    sets.length === 0
      ? "no POST of this recording gave its id, so nothing shows whose record it is"
      : unnamed;
  const reason = blocked ? `step ${blocked[0] + 1} ${blocked[1]}` : noOwner;
  const hasId = itemAt(recordLinks, index).length > 0 || hasOldId[index];
  return [
    {
      kind: NO_SIGN_IN,
      reason:
        old ||
        whyNotAlone(index, facts) ||
        (facts.isBeforeSignIn(index) ? BEFORE_SIGN_IN : unnamed),
      sets: [undefined],
    },
    ...noToken,
    ...(hasId && noSecond === "" ? [{ kind: OTHER_USER, reason, sets }] : []),
  ];
};

// The steps that the second user sends itself, so that it can send those at `indexes`.
const ownSteps = (
  indexes: number[],
  steps: Step[],
  facts: Facts
): Set<number> => {
  const last = indexes.at(-1);
  if (last === undefined) {
    return new Set();
  }
  const { start, linksOf } = facts;
  // A step that sets a cookie can be a part of the sign-in, or choose what the session sees.
  const setsCookie = steps
    .flatMap((step, index) =>
      index < last && hasWorked(step) && step.setCookies.length > 0
        ? [index]
        : []
    )
    .filter((index) =>
      [...neededBy(index, linksOf)].every(
        (at) => secondCannot(at, facts, steps) === ""
      )
    );
  return new Set(
    [start, ...setsCookie, ...indexes].flatMap((index) => [
      ...neededBy(index, linksOf),
    ])
  );
};

// The calls that a person marked as open. `isOpen` notes which marks were used.
const readMarks = (
  openCalls: string[]
): {
  marks: string[];
  used: Set<string>;
  isOpen: (kind: Kind, call: string) => boolean;
} => {
  const marks = openCalls.map(plain).filter(Boolean);
  const used = new Set<string>();
  const isOpen = (kind: Kind, call: string): boolean => {
    const fitting = marks.filter((mark) =>
      [call, `${kind.mark}: ${call}`].includes(mark)
    );
    for (const mark of fitting) {
      used.add(mark);
    }
    return fitting.length > 0;
  };
  return { marks, used, isOpen };
};

// What can become of a recorded step. Each step is one of these, so the numbers add up.
type State =
  | "tested"
  | "repeated"
  | "leftOut"
  | "open"
  | "early"
  | "notSignedIn"
  | "notReplayed";
/** How many steps there are, and how many became what. */
export type Counts = Record<"steps" | State, number>;

/** A call that must be refused. `index` is the place in the steps, and `foreign` are the steps whose records are the first user's. */
export interface RefusedCall {
  index: number;
  kind: Mark;
  call: string;
  foreign: number[] | undefined;
}
/** The tests and the notes for a step, or with `state` why it has none. */
interface FoundStep {
  tests: RefusedCall[];
  notes: string[];
  isMarked: boolean;
  state?: State;
}
/** What planRefusals() gives. */
export interface Refusals extends Pick<
  Facts,
  "signIn" | "names" | "headersOf" | "isAlsoBefore"
> {
  calls: RefusedCall[];
  own: Set<number>;
  notes: string[];
  counts: Counts;
  isAllOpen: boolean;
  second: { calls: number; reason: string };
  queryTokens: (index: number) => string[];
  fieldKey: (
    index: number,
    field: { where: Place["where"]; at: Place["at"] }
  ) => string;
}

/** Each note once, with the steps that it is about when they are several. */
const countedNotes = (found: FoundStep[]): string[] => {
  const numbers = new Map<string, number[]>();
  for (const [index, { notes }] of found.entries()) {
    for (const note of notes) {
      numbers.set(note, [...(numbers.get(note) ?? []), index + 1]);
    }
  }
  return [...numbers].map(([note, at]) =>
    at.length === 1
      ? note
      : `${note} (${at.length} calls: steps ${at.slice(0, -1).join(", ")} and ${at.at(-1)})`
  );
};

/**
 * What the refusal test of a recording sends. `calls` are the calls that must be refused: { index, kind, call, foreign },
 * `index` is the place in `steps` and `foreign` are the steps whose records are the first user's. `own` are the steps that the second user
 * sends itself. `second` is { calls, reason }: how many calls need the second account, and why none can be made.
 * `notes` are the calls that are not tested, with the reason. `counts` says how many steps became what, see State.
 */
export const planRefusals = (
  steps: Step[],
  links: Link[],
  plan: Plan,
  { openCalls }: Choices = NO_CHOICES
): Refusals => {
  const facts = readSteps(steps, links, plan);
  const { signIn, start, names, headersOf, sendsSession, secretsIn } = facts;
  const { marks, used, isOpen } = readMarks(openCalls);
  const noSecond = whyNoSecond(facts, plan, steps);
  const isSignedIn = (index: number): boolean =>
    headersOf(index, "identity").length > 0 ||
    secretsIn(index, true).length > 0 ||
    sendsSession(index);

  // What becomes of each step: the tests and the notes for it, or why it has none.
  const found = steps.map((step, index): FoundStep => {
    const name = itemAt(names, index);
    const none = { tests: [], notes: [], isMarked: false };
    if (step.leftOut) {
      return { ...none, state: "notReplayed" };
    }
    if (index <= start) {
      return { ...none, state: "early" };
    }
    if (!isSignedIn(index)) {
      return { ...none, state: "notSignedIn" };
    }
    const unusable = whyUnusable(step);
    if (unusable !== "") {
      return { ...none, notes: [`${name}: ${unusable}`] };
    }
    const kinds = kindsAt(index, steps, facts, noSecond).map((one) => ({
      ...one,
      isMarked: isOpen(one.kind, name),
    }));
    const unmarked = kinds.filter((one) => !one.isMarked);
    return {
      tests: unmarked
        .filter(({ reason }) => reason === "")
        .flatMap(({ kind, sets }) =>
          sets.map((foreign) => ({
            index,
            kind: kind.mark,
            call: name,
            foreign,
          }))
        ),
      notes: unmarked
        .filter(({ reason }) => reason !== "")
        .map(({ kind, reason }) => `${kind.mark}: ${name}: ${reason}`),
      isMarked: unmarked.length < kinds.length,
    };
  });

  // The same call needs one test.
  const tested = found.flatMap(({ tests }) => tests);
  const keys = tested.map(({ index, kind, foreign }) => {
    const { method, url, body } = itemAt(steps, index);
    return JSON.stringify([kind, method, url, body, foreign]);
  });
  const calls = tested.filter((_, at) => keys.indexOf(itemAt(keys, at)) === at);
  const testedSteps = new Set(calls.map(({ index }) => index));
  const stateOf = (
    { state, tests, notes }: FoundStep,
    index: number
  ): State => {
    if (state !== undefined) {
      return state;
    }
    if (testedSteps.has(index)) {
      return "tested";
    }
    if (tests.length > 0) {
      return "repeated";
    }
    return notes.length > 0 ? "leftOut" : "open";
  };
  const states = found.map(stateOf);
  const numberOf = (state: State): number =>
    states.filter((one) => one === state).length;
  const counts = {
    steps: steps.length,
    tested: numberOf("tested"),
    repeated: numberOf("repeated"),
    leftOut: numberOf("leftOut"),
    open: numberOf("open"),
    early: numberOf("early"),
    notSignedIn: numberOf("notSignedIn"),
    notReplayed: numberOf("notReplayed"),
  };
  const others = calls.filter(({ foreign }) => foreign !== undefined);
  const unused = marks
    .filter((mark) => !used.has(mark))
    .map((mark) => `"${mark}" in "Calls not to check" fits no call.`);
  const isMarked = [...used].some(
    (mark) =>
      ![NO_SIGN_IN, NO_TOKEN].some((kind) => mark.startsWith(`${kind.mark}:`))
  );
  return {
    calls,
    own: ownSteps(
      others.map(({ index }) => index),
      steps,
      facts
    ),
    signIn,
    names,
    headersOf,
    notes: [...countedNotes(found), ...unused],
    counts,
    isAlsoBefore: facts.isAlsoBefore,
    isAllOpen: calls.length === 0 && used.size > 0,
    second: {
      calls: others.length,
      reason: noSecond || (others.length === 0 && !isMarked ? NO_RECORDS : ""),
    },
    queryTokens: (index) =>
      secretsIn(index, true).map((secret) => itemAt(secret.keys, 0)),
    fieldKey: (index, { where, at }) => fieldKey(index, where, at),
  };
};
