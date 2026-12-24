// Pure: what was done on the page, made from the events of recorder.ts.
// An action is { at, page, kind } with, for all but `open`, the element { tag, name } as a person sees it.
// `fill` and `select` have a `value`, or the name of a variable in `secret`. A list that takes several has its `values` too.
// `leftAt` is when the field of a `fill` was left: some pages send a call then. `isHost` is a click somewhere inside an
// element that hides its inside, and `isBack` a page that the Back button of the browser opened. `frame` is not an
// action: it says that something in an embedded frame was not recorded. `locator` says how Playwright finds the element:
// { by, name, role, nth, of, isShown }, see recorder.ts. A file saved before there were locators has none. `row` finds the element by
// the id of its record: { rows: [{ kind, in, isOwn, id, isShown }], locator }. `dialogs` are the questions of the browser that the
// action led to: [{ type, isAccepted, at }].
// While recording an action also has `ref` (which element), `field` (its name) and `isPassword`. Those are not saved.

import {
  ADDRESS_VARIABLE,
  PREFIX,
  SECRET_FIELD,
  buildPlan,
  fieldVariable,
} from "./codegen.ts";
import { expected, isObject, leaves, parseJson } from "./correlate.ts";
import { CLOCK_SLACK_MS, originOf, startedAt } from "./har.ts";
import type {
  Action,
  Dialog,
  DialogEvent,
  Entry,
  Link,
  Locator,
  RecordedAction,
  Row,
  RowPart,
  Step,
} from "./types.ts";

const KINDS = new Set<unknown>([
  "open",
  "click",
  "fill",
  "select",
  "check",
  "uncheck",
  "frame",
]);
const TYPING = ["fill", "select"];
// ponytail: a page that began to load this soon after a click was loaded by the click. Comparing document.referrer
// would tell an address typed right after a click from a link, if that ever matters.
const LED_BY = new Set(["click", "select", "check", "uncheck"]);
const LEADS_MS = 5000;
// A click that leaves for another address is mostly lost. The click before it must not take its place.
const LEADS_AWAY_MS = 500;
const MAX_TEXT = 60;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/u;
const DIALOGS = new Set<unknown>(["alert", "confirm", "prompt"]);
const LOCATED_BY = new Set<unknown>([
  "testid",
  "role",
  "label",
  "placeholder",
  "text",
  "css",
]);

const ANOTHER_ADDRESS =
  "This page has another address than the one before. If a click led here, it could not be read. Go back to the first address and it is added.";
const HIDDEN_INSIDE =
  "The page hides what is inside this element, so the click is noted on the whole element.";

type Timed = Pick<RecordedAction, "at">;
const timeOf = ({ at }: Timed): number => Date.parse(at);
const byTime = (a: Timed, b: Timed): number => timeOf(a) - timeOf(b);

// ---------- from events to actions ----------

const isLedTo = (
  open: RecordedAction,
  last: RecordedAction | undefined
): boolean =>
  last !== undefined &&
  open.kind === "open" &&
  !open.isBack &&
  LED_BY.has(last.kind) &&
  timeOf(open) - timeOf(last) <=
    (originOf(open.page) === originOf(last.page) ? LEADS_MS : LEADS_AWAY_MS);

// The questions of the browser in an action. What is none is passed over: the action itself still happened.
const dialogsOf = ({ dialogs }: RecordedAction): Dialog[] =>
  Array.isArray(dialogs) ? dialogs.filter(isDialog) : [];

// A page that a click loaded is no action. Typed text is one action: the click into the field and typing that was
// stopped for a moment become a part of it. The time and the locator are those of its beginning, when the page did not
// yet show anything about what was typed.
const withAction = (
  actions: RecordedAction[],
  action: RecordedAction | DialogEvent
): RecordedAction[] => {
  const last = actions.at(-1);
  if (action.kind === "dialog") {
    return last === undefined
      ? actions
      : [
          ...actions.slice(0, -1),
          {
            ...last,
            dialogs: [
              ...dialogsOf(last),
              {
                type: action.type,
                isAccepted: action.isAccepted === true,
                at: action.at,
              },
            ],
          },
        ];
  }
  if (isLedTo(action, last)) {
    return actions;
  }
  const isSameField =
    action.ref !== undefined &&
    last?.ref === action.ref &&
    [...TYPING, "click"].includes(last.kind);
  if (!TYPING.includes(action.kind) || !isSameField) {
    return [...actions, action];
  }
  const first = {
    at: last.at,
    ...(last.locator === undefined ? {} : { locator: last.locator }),
    ...(last.ways === undefined ? {} : { ways: last.ways }),
  };
  return withAction(actions.slice(0, -1), {
    ...(last.leftAt === undefined ? {} : { leftAt: last.leftAt }),
    ...action,
    ...first,
  });
};

const isText = (value: unknown): value is string => typeof value === "string";
const isTime = (value: unknown): value is string =>
  isText(value) && !Number.isNaN(Date.parse(value));
// Events come from the page and actions from a file, so neither can be trusted to be what it should.
const isDialog = (dialog: unknown): dialog is Dialog =>
  isObject(dialog) &&
  DIALOGS.has(dialog.type) &&
  typeof dialog.isAccepted === "boolean" &&
  isTime(dialog.at);
const isDialogEvent = (event: unknown): event is DialogEvent =>
  isObject(event) && event.kind === "dialog" && isDialog(event);
// The recorder sends no `secret`: withVariables() makes it, and it becomes code in the browser test. The page is an address everywhere.
const isEvent = (event: unknown): event is RecordedAction | DialogEvent =>
  isObject(event) &&
  event.secret === undefined &&
  (isDialogEvent(event) || (hasShape(event) && originOf(event.page) !== null));
const isElement = (
  element: unknown
): element is { tag: string; name: string } =>
  isObject(element) && isText(element.tag) && isText(element.name);
const hasShape = (action: unknown): action is RecordedAction =>
  isObject(action) &&
  KINDS.has(action.kind) &&
  isText(action.page) &&
  isTime(action.at) &&
  (action.kind === "open" || isElement(action.element)) &&
  (action.value === undefined || isText(action.value));

// `isShown` of a locator and of a row, and `isOwn` of a row, can be anything here. They are saved only when they are true.
const isLocator = (locator: unknown): locator is Locator =>
  isObject(locator) &&
  LOCATED_BY.has(locator.by) &&
  isText(locator.name) &&
  locator.name !== "" &&
  (locator.by !== "role" ||
    (isText(locator.role) && /^[a-z]+$/u.test(locator.role))) &&
  [locator.nth, locator.of].every(
    (number) =>
      number === undefined ||
      (typeof number === "number" && Number.isInteger(number) && number >= 0)
  );
// What goes into a CSS selector of the test, so no quote or bracket may be in it.
const isRowPart = (part: unknown): part is RowPart =>
  isObject(part) &&
  isText(part.kind) &&
  /^(?:[a-z][a-z0-9-]*|\[role="[a-z]+"\])$/u.test(part.kind) &&
  isText(part.in) &&
  /^(?:text|id|href|data-[\w-]+)$/u.test(part.in) &&
  isText(part.id) &&
  /^[\w.~:+/=-]{6,}$/u.test(part.id);
const isRow = (row: unknown): row is Row =>
  isObject(row) &&
  Array.isArray(row.rows) &&
  [1, 2].includes(row.rows.length) &&
  row.rows.every(isRowPart) &&
  (row.locator === undefined || isLocator(row.locator));

/**
 * `actions` with the row of each element: the first of its `ways` whose ids an answer from before the action returned.
 * Nothing else of a row is kept, as nobody knows what the other words are.
 */
export const withRows = (
  actions: RecordedAction[],
  steps: Step[],
  kept: Entry[]
): RecordedAction[] => {
  const seen = steps.map((step, index) => ({
    at: startedAt(expected(kept[index], "an entry for each step")),
    values: leaves(parseJson(step.responseBody)),
  }));
  return actions.map(({ ways: given, ...action }) => {
    const ways: unknown[] = Array.isArray(given) ? given : [];
    const known =
      ways.length === 0
        ? new Set<string>()
        : new Set(
            seen
              .filter(({ at }) => at < timeOf(action))
              .flatMap(({ values }) => values.map(({ value }) => String(value)))
          );
    const row = ways.find(
      (way): way is Row =>
        isRow(way) && way.rows.every(({ id }) => known.has(id))
    );
    return row === undefined ? action : { ...action, row };
  });
};

/** `actions` with the events of the recorder added. An event can come late, after newer ones: it goes to its place by time. */
export const addEvents = (
  actions: RecordedAction[],
  events: unknown[]
): RecordedAction[] => {
  let added: RecordedAction[] = [];
  for (const action of [...actions, ...events.filter(isEvent)].toSorted(
    byTime
  )) {
    added = withAction(added, action);
  }
  return added;
};

// "user[newPassword]" -> QADADDY_NEW_PASSWORD, as the scripts name the variable of such a field in a form.
const variableOf = (field: string): string => {
  const keys = field.split(/[[\]]+/u).filter(Boolean);
  const nearest = keys.findLastIndex((key) => SECRET_FIELD.test(key));
  // -1 takes the last one
  return keys.length === 0
    ? `${PREFIX}PASSWORD`
    : fieldVariable(keys.slice(nearest));
};

/**
 * `actions` with each typed secret replaced by the name of its variable: what a password field held, what a request of
 * `steps` sends as a secret, the address of a sign-in (QADADDY_EMAIL), and what was typed into a field with a secret name.
 */
export const withVariables = (
  actions: RecordedAction[],
  steps: Step[],
  links: Link[]
): RecordedAction[] => {
  if (actions.length === 0) {
    return actions;
  }
  const { secrets } = buildPlan(steps, links, true);
  return actions.map(({ value, ...action }) => {
    const unchanged = value === undefined ? action : { ...action, value };
    if (action.kind !== "fill" || action.secret !== undefined) {
      return unchanged;
    }
    const sent =
      value === ""
        ? undefined
        : secrets.find((secret) => secret.value === value)?.name;
    const field = isText(action.field) ? action.field : "";
    const isSecret =
      action.isPassword || (value !== "" && SECRET_FIELD.test(field));
    const secret = sent ?? (isSecret ? variableOf(field) : undefined);
    return secret === undefined ? unchanged : { ...action, secret };
  });
};

/** What was typed as a secret, with the name of its variable: the values that `withVariables` left out of `named`. Not the address of a sign-in, which is no secret. */
export const namedTypedSecrets = (
  actions: RecordedAction[],
  named: RecordedAction[]
): [name: string, value: string][] =>
  actions.flatMap(({ value }, index) => {
    const { secret } = expected(named[index], "the same actions in both lists");
    return value !== undefined &&
      secret !== undefined &&
      !ADDRESS_VARIABLE.test(String(secret))
      ? [[String(secret), value]]
      : [];
  });
/** What was typed as a secret, see namedTypedSecrets(). */
export const typedSecrets = (
  actions: RecordedAction[],
  named: RecordedAction[]
): string[] => namedTypedSecrets(actions, named).map(([, value]) => value);

/**
 * Which entries each action caused: the last action before a call made it. `before` are the calls before the first
 * action. Both hold places in `entries`, which are in the order they were sent.
 */
export const callsByAction = (
  actions: Timed[],
  entries: Entry[]
): { before: number[]; byAction: number[][] } => {
  const owners = entries.map((entry) =>
    actions.findLastIndex(
      (action) => timeOf(action) <= startedAt(entry) + CLOCK_SLACK_MS
    )
  );
  const callsOf = (action: number): number[] =>
    owners.flatMap((owner, index) => (owner === action ? [index] : []));
  return {
    before: callsOf(-1),
    byAction: actions.map((_, index) => callsOf(index)),
  };
};

// ---------- in words ----------

const cut = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;

const answered = ({ type, isAccepted }: Dialog): string =>
  type === "alert"
    ? "close the message"
    : `press ${isAccepted ? "OK" : "Cancel"}`;

/** What an action is, in words. */
export const actionText = (action: RecordedAction): string =>
  [doneText(action), ...dialogsOf(action).map(answered)].join(", then ");

const doneText = (action: RecordedAction): string => {
  if (action.kind === "open") {
    return `Open ${action.page}`;
  }
  const { kind, element, value, secret } = action;
  const name = element.name === "" ? `<${element.tag}>` : `"${element.name}"`;
  const typed =
    secret === undefined ? `"${cut(value ?? "")}"` : `the value of ${secret}`;
  switch (kind) {
    case "fill": {
      return value === "" ? `Empty ${name}` : `Type ${typed} in ${name}`;
    }
    case "select": {
      return `Choose ${typed} in ${name}`;
    }
    case "check": {
      return `Tick ${name}`;
    }
    case "uncheck": {
      return `Untick ${name}`;
    }
    case "frame": {
      return `Not recorded: what you did in the embedded frame ${name}`;
    }
    default: {
      return `Click ${name}`;
    }
  }
};

/** What could not be recorded at the action at `index`, or ''. */
export const actionNote = (
  actions: RecordedAction[],
  index: number
): string => {
  const action = expected(actions[index], "an action at this place");
  if (action.isHost) {
    return HIDDEN_INSIDE;
  }
  const before = actions[index - 1];
  const isElsewhere =
    action.kind === "open" &&
    !action.isBack &&
    before !== undefined &&
    originOf(before.page) !== originOf(action.page);
  return isElsewhere ? ANOTHER_ADDRESS : "";
};

// ---------- in a file ----------

const savedLocator = (locator: Locator): Locator => {
  const { name, nth, of, isShown } = locator;
  const found = {
    name,
    ...(nth === undefined ? {} : { nth }),
    ...(of === undefined ? {} : { of }),
    ...(isShown === true ? { isShown } : {}),
  };
  return locator.by === "role"
    ? { by: locator.by, role: locator.role, ...found }
    : { by: locator.by, ...found };
};
const savedRow = ({ rows, locator }: Row): Row => ({
  rows: rows.map(({ kind, in: place, isOwn, id, isShown }) => ({
    kind,
    in: place,
    ...(isOwn === true ? { isOwn } : {}),
    id,
    ...(isShown === true ? { isShown } : {}),
  })),
  ...(locator === undefined ? {} : { locator: savedLocator(locator) }),
});

/** An action as it is saved, field by field, so that nothing else the recorder knew gets into the file. */
export const savedAction = (action: RecordedAction): Action => {
  const {
    at,
    page,
    kind,
    locator,
    value,
    values,
    secret,
    leftAt,
    row,
    dialogs,
    isHost,
    isBack,
  } = action;
  const more = {
    ...(isLocator(locator) ? { locator: savedLocator(locator) } : {}),
    ...(value === undefined ? {} : { value }),
    ...(kind === "select" && Array.isArray(values) && values.every(isText)
      ? { values }
      : {}),
    ...(secret === undefined ? {} : { secret: String(secret) }),
    ...(kind === "fill" && isTime(leftAt) ? { leftAt } : {}),
    ...(isRow(row) ? { row: savedRow(row) } : {}),
    ...(Array.isArray(dialogs) && dialogs.every(isDialog)
      ? {
          dialogs: dialogs.map(({ type, isAccepted, at: askedAt }) => ({
            type,
            isAccepted,
            at: askedAt,
          })),
        }
      : {}),
    ...(isHost === true ? { isHost: true as const } : {}),
    ...(isBack === true ? { isBack: true as const } : {}),
  };
  if (action.kind !== "open") {
    return {
      at,
      page,
      kind: action.kind,
      element: { tag: action.element.tag, name: action.element.name },
      ...more,
    };
  }
  // The page itself has no element. One that a file gives it all the same is kept.
  const { element } = action;
  return {
    at,
    page,
    kind: action.kind,
    ...(isElement(element)
      ? { element: { tag: element.tag, name: element.name } }
      : {}),
    ...more,
  };
};

// A file has the names without the prefix, as before there was one. So an older QADaddy can read it, and no file can name a variable of the computer.
const withSecret = (action: Action, change: (name: string) => string): Action =>
  action.secret === undefined
    ? action
    : { ...action, secret: change(action.secret) };
export const actionInFile = (action: Action): Action =>
  withSecret(action, (name) => name.slice(PREFIX.length));
const actionFromFile = (action: Action): Action =>
  withSecret(action, (name) => `${PREFIX}${name}`);

// Only what was typed can be a secret, so a choice needs its value.
const isAction = (action: unknown): action is RecordedAction =>
  hasShape(action) &&
  originOf(action.page) !== null &&
  (action.secret === undefined ||
    (isText(action.secret) && VARIABLE.test(action.secret))) &&
  (!TYPING.includes(action.kind) ||
    action.value !== undefined ||
    (action.kind === "fill" && action.secret !== undefined));

/** The actions in a file. What is not an action is left out, as an older or a newer QADaddy may have written it. */
export const readActions = (value: unknown): Action[] =>
  Array.isArray(value)
    ? value
        .filter(isAction)
        .map(savedAction)
        .map(actionFromFile)
        .toSorted(byTime)
    : [];
