// Pure: what was done on the page, made from the events of recorder.js.
// An action is { at, page, kind } with, for all but `open`, the element { tag, name } as a person sees it.
// `fill` and `select` have a `value`, or the name of a variable in `secret`. A list that takes several has its `values` too.
// `leftAt` is when the field of a `fill` was left: some pages send a call then. `isHost` is a click somewhere inside an
// element that hides its inside, and `isBack` a page that the Back button of the browser opened. `frame` is not an
// action: it says that something in an embedded frame was not recorded. `locator` says how Playwright finds the element:
// { by, name, role, nth, of, isShown }, see recorder.js. A file saved before there were locators has none. `row` finds the element by
// the id of its record: { rows: [{ kind, in, isOwn, id, isShown }], locator }. `dialogs` are the questions of the browser that the
// action led to: [{ type, isAccepted, at }].
// While recording an action also has `ref` (which element), `field` (its name) and `isPassword`. Those are not saved.
import { SECRET_FIELD, buildPlan, fieldVariable } from './codegen.js';
import { leaves, parseJson } from './correlate.ts';
import { CLOCK_SLACK_MS, originOf, startedAt } from './har.js';

const KINDS = ['open', 'click', 'fill', 'select', 'check', 'uncheck', 'frame'];
const TYPING = ['fill', 'select'];
// ponytail: a page that began to load this soon after a click was loaded by the click. Comparing document.referrer
// would tell an address typed right after a click from a link, if that ever matters.
const LED_BY = ['click', 'select', 'check', 'uncheck'];
const LEADS_MS = 5_000;
// A click that leaves for another address is mostly lost. The click before it must not take its place.
const LEADS_AWAY_MS = 500;
const MAX_TEXT = 60;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/;
const DIALOGS = ['alert', 'confirm', 'prompt'];
const LOCATED_BY = ['testid', 'role', 'label', 'placeholder', 'text', 'css'];

const ANOTHER_ADDRESS = 'This page has another address than the one before. If a click led here, it could not be read. Go back to the first address and it is added.';
const HIDDEN_INSIDE = 'The page hides what is inside this element, so the click is noted on the whole element.';

const timeOf = ({ at }) => Date.parse(at);
const byTime = (a, b) => timeOf(a) - timeOf(b);

// ---------- from events to actions ----------

const isLedTo = (open, last) => open.kind === 'open' && !open.isBack && LED_BY.includes(last?.kind)
  && timeOf(open) - timeOf(last) <= (originOf(open.page) === originOf(last.page) ? LEADS_MS : LEADS_AWAY_MS);

// A page that a click loaded is no action. Typed text is one action: the click into the field and typing that was
// stopped for a moment become a part of it. The time and the locator are those of its beginning, when the page did not
// yet show anything about what was typed.
function withAction(actions, action) {
  const last = actions.at(-1);
  if (action.kind === 'dialog') return last === undefined ? actions : [...actions.slice(0, -1), { ...last, dialogs: [...last.dialogs ?? [], { type: action.type, isAccepted: action.isAccepted === true, at: action.at }] }];
  if (isLedTo(action, last)) return actions;
  const isSameField = action.ref !== undefined && last?.ref === action.ref && [...TYPING, 'click'].includes(last.kind);
  if (!TYPING.includes(action.kind) || !isSameField) return [...actions, action];
  const first = Object.fromEntries(['at', 'locator', 'ways'].filter((name) => last[name] !== undefined).map((name) => [name, last[name]]));
  return withAction(actions.slice(0, -1), { ...(last.leftAt === undefined ? {} : { leftAt: last.leftAt }), ...action, ...first });
}

const isText = (value) => typeof value === 'string';
const isTime = (value) => isText(value) && !Number.isNaN(Date.parse(value));
// Events come from the page and actions from a file, so neither can be trusted to be what it should.
const isDialog = (dialog) => DIALOGS.includes(dialog?.type) && typeof dialog.isAccepted === 'boolean' && isTime(dialog.at);
const isEvent = (event) => hasShape(event) || (event?.kind === 'dialog' && isDialog(event));
const hasShape = (action) => KINDS.includes(action?.kind) && isText(action.page) && isTime(action.at)
  && (action.kind === 'open' || (isText(action.element?.tag) && isText(action.element.name)))
  && (action.value === undefined || isText(action.value));

const isLocator = (locator) => LOCATED_BY.includes(locator?.by) && isText(locator.name) && locator.name !== ''
  && (locator.by !== 'role' || (isText(locator.role) && /^[a-z]+$/.test(locator.role)))
  && [locator.nth, locator.of].every((number) => number === undefined || (Number.isInteger(number) && number >= 0));
// What goes into a CSS selector of the test, so no quote or bracket may be in it.
const isRowPart = ({ kind, in: place, id }) => isText(kind) && /^([a-z][a-z0-9-]*|\[role="[a-z]+"\])$/.test(kind) && isText(place) && /^(text|id|href|data-[\w-]+)$/.test(place) && isText(id) && /^[\w.~:+/=-]{6,}$/.test(id);
const isRow = (row) => Array.isArray(row?.rows) && [1, 2].includes(row.rows.length) && row.rows.every(isRowPart) && (row.locator === undefined || isLocator(row.locator));

/**
 * `actions` with the row of each element: the first of its `ways` whose ids an answer from before the action returned.
 * Nothing else of a row is kept, as nobody knows what the other words are.
 */
export function withRows(actions, steps, kept) {
  const seen = steps.map((step, index) => ({ at: startedAt(kept[index]), values: leaves(parseJson(step.responseBody)) }));
  return actions.map(({ ways = [], ...action }) => {
    const known = ways.length === 0 ? new Set() : new Set(seen.filter(({ at }) => at < timeOf(action)).flatMap(({ values }) => values.map(({ value }) => String(value))));
    const row = ways.find((way) => isRow(way) && way.rows.every(({ id }) => known.has(id)));
    return row === undefined ? action : { ...action, row };
  });
}

/** `actions` with the events of the recorder added. An event can come late, after newer ones: it goes to its place by time. */
export const addEvents = (actions, events) => [...actions, ...events.filter(isEvent)].toSorted(byTime).reduce(withAction, []);

// "user[newPassword]" -> NEW_PASSWORD, as the scripts name the variable of such a field in a form.
function variableOf(field) {
  const keys = String(field ?? '').split(/[[\]]+/).filter(Boolean);
  const nearest = keys.findLastIndex((key) => SECRET_FIELD.test(key));
  return keys.length === 0 ? 'PASSWORD' : fieldVariable(keys.slice(nearest)); // -1 takes the last one
}

/**
 * `actions` with each typed secret replaced by the name of its variable: what a password field held, what a request of
 * `steps` sends as a secret, the address of a sign-in (EMAIL), and what was typed into a field with a secret name.
 */
export function withVariables(actions, steps, links) {
  if (actions.length === 0) return actions;
  const { secrets } = buildPlan(steps, links, true);
  return actions.map(({ value, ...action }) => {
    if (action.kind !== 'fill' || action.secret !== undefined) return value === undefined ? action : { ...action, value };
    const sent = value === '' ? undefined : secrets.find((secret) => secret.value === value)?.name;
    const isSecret = action.isPassword || (value !== '' && SECRET_FIELD.test(action.field ?? ''));
    const secret = sent ?? (isSecret ? variableOf(action.field) : undefined);
    return secret === undefined ? { ...action, value } : { ...action, secret };
  });
}

/** What was typed as a secret: the values that `withVariables` left out of `named`. Not the address of a sign-in, which is no secret. */
export const typedSecrets = (actions, named) =>
  actions.flatMap(({ value }, index) => (value !== undefined && named[index].secret !== undefined && !/^EMAIL(_\d+)?$/.test(named[index].secret) ? [value] : []));

/**
 * Which entries each action caused: the last action before a call made it. `before` are the calls before the first
 * action. Both hold places in `entries`, which are in the order they were sent.
 */
export function callsByAction(actions, entries) {
  const owners = entries.map((entry) => actions.findLastIndex((action) => timeOf(action) <= startedAt(entry) + CLOCK_SLACK_MS));
  const callsOf = (action) => owners.flatMap((owner, index) => (owner === action ? [index] : []));
  return { before: callsOf(-1), byAction: actions.map((_, index) => callsOf(index)) };
}

// ---------- in words ----------

const cut = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

const answered = ({ type, isAccepted }) => (type === 'alert' ? 'close the message' : `press ${isAccepted ? 'OK' : 'Cancel'}`);

/** What an action is, in words. */
export const actionText = (action) => [doneText(action), ...(action.dialogs ?? []).map(answered)].join(', then ');

function doneText({ kind, page, element, value, secret }) {
  if (kind === 'open') return `Open ${page}`;
  const name = element.name === '' ? `<${element.tag}>` : `"${element.name}"`;
  const typed = secret === undefined ? `"${cut(value ?? '')}"` : `the value of ${secret}`;
  switch (kind) {
    case 'fill': return value === '' ? `Empty ${name}` : `Type ${typed} in ${name}`;
    case 'select': return `Choose ${typed} in ${name}`;
    case 'check': return `Tick ${name}`;
    case 'uncheck': return `Untick ${name}`;
    case 'frame': return `Not recorded: what you did in the embedded frame ${name}`;
    default: return `Click ${name}`;
  }
}

/** What could not be recorded at the action at `index`, or ''. */
export function actionNote(actions, index) {
  const action = actions[index];
  if (action.isHost) return HIDDEN_INSIDE;
  const before = actions[index - 1];
  const isElsewhere = action.kind === 'open' && !action.isBack && before !== undefined && originOf(before.page) !== originOf(action.page);
  return isElsewhere ? ANOTHER_ADDRESS : '';
}

// ---------- in a file ----------

const savedLocator = ({ by, role, name, nth, of, isShown }) => ({ by, ...(by === 'role' ? { role } : {}), name, ...(nth === undefined ? {} : { nth }), ...(of === undefined ? {} : { of }), ...(isShown === true ? { isShown } : {}) });
const savedRow = ({ rows, locator }) => ({ rows: rows.map(({ kind, in: place, isOwn, id, isShown }) => ({ kind, in: place, ...(isOwn === true ? { isOwn } : {}), id, ...(isShown === true ? { isShown } : {}) })), ...(locator === undefined ? {} : { locator: savedLocator(locator) }) });

/** An action as it is saved, field by field, so that nothing else the recorder knew gets into the file. */
export const savedAction = ({ at, page, kind, element, locator, value, values, secret, leftAt, row, dialogs, isHost, isBack }) => ({
  at,
  page,
  kind,
  ...(element === undefined ? {} : { element: { tag: element.tag, name: element.name } }),
  ...(isLocator(locator) ? { locator: savedLocator(locator) } : {}),
  ...(value === undefined ? {} : { value }),
  ...(kind === 'select' && Array.isArray(values) && values.every(isText) ? { values } : {}),
  ...(secret === undefined ? {} : { secret }),
  ...(kind === 'fill' && isTime(leftAt) ? { leftAt } : {}),
  ...(isRow(row) ? { row: savedRow(row) } : {}),
  ...(Array.isArray(dialogs) && dialogs.every(isDialog) ? { dialogs: dialogs.map(({ type, isAccepted, at: askedAt }) => ({ type, isAccepted, at: askedAt })) } : {}),
  ...(isHost === true ? { isHost } : {}),
  ...(isBack === true ? { isBack } : {}),
});

const isAction = (action) => hasShape(action) && (action.secret === undefined || VARIABLE.test(action.secret))
  && (!TYPING.includes(action.kind) || action.value !== undefined || action.secret !== undefined);

/** The actions in a file. What is not an action is left out, as an older or a newer QADaddy may have written it. */
export const readActions = (value) => (Array.isArray(value) ? value.filter(isAction).map(savedAction).toSorted(byTime) : []);
