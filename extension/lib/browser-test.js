// Pure: turns what was done on the page, and the calls it made, into one @playwright/test test that does the same in a
// real browser and checks the calls. The cookies, the headers and the bodies are the page's own work here.
import { actionNote, actionText, callsByAction } from './actions.js';
import { ASKS_FOR, IS_CALL, callOf, comparedCalls, operationOf, withoutQuery } from './calls.js';
import { buildPlan, cookieNote, escapeTemplate, label, numbered, pathKey, requiredNames, runCommand, runFile, runIntro, stepRefs, tsMissing, tsUrl, tsVariables } from './codegen.js';
import { correlate, isIdLike, isLinkable, leaves, parseJson, safeDecode } from './correlate.ts';
import { FIELD_CHANGES, responseShapes, sharedShape } from './fields.js';
import { CLOCK_SLACK_MS, endOf, originOf, startedAt } from './har.ts';
import { fieldCheck, neededValues, statusCheck, valueCheck } from './playwright.js';
import { NEW_ID, RECORD_ID, ROW_S, SHOW_ROW, namedRecords, recordVariables, textWithIds, withRecords } from './records.js';
import { timerCalls } from './timers.ts';

const READ_METHODS = ['GET', 'HEAD'];
// A call that starts later than this after an action, and after the calls the action made, is most likely made by a timer.
const CAUSED_MS = 1_000 + CLOCK_SLACK_MS;
const PROMPT_MS = 200; // for a read after the end of another call
// The time limit of the test.
const START_S = 30;
const ACTION_S = 5;
// What took longer than this in the recording may take twice that time, and 10 seconds more, in a run.
const SLOW_S = 5;
const ADDRESS_OF_SIGN_IN = /^EMAIL(_\d+)?$/;

const NO_CLICKS = '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n';
const SIGNED_OUT = 'This browser test starts signed out. Record from the sign-in page.';
const LOOKS_ALIKE = '// Several elements looked like this one. Another run may find another one here.';

const UNSURE = '// This record was first seen after a write, but nothing says that the write made it. The test uses the same record again.';

const MIXED = '// Not checked: fields that only some of the answers have. The page sends several such calls, and nothing that stays the same tells them apart.';

const timeOf = ({ at }) => Date.parse(at);
const quote = (text) => JSON.stringify(text);
const isOpen = ({ kind }) => kind === 'open';
const isFrame = ({ kind }) => kind === 'frame';
const isSecret = ({ secret }) => secret !== undefined && !ADDRESS_OF_SIGN_IN.test(secret);

// ---------- an action ----------

const FINDERS = {
  testid: (name) => `getByTestId(${name})`,
  role: (name, { role }) => `getByRole(${quote(role)}, { name: ${name}, exact: true })`,
  label: (name) => `getByLabel(${name}, { exact: true })`,
  placeholder: (name) => `getByPlaceholder(${name}, { exact: true })`,
  text: (name) => `getByText(${name}, { exact: true })`,
  css: (name) => `locator(${name})`,
};

// Some pages keep a hidden copy of a list, which Playwright would find as well.
const COPIES = '[aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *';
const shownCode = ({ isShown }) => (isShown === true ? `.and(page.locator(${quote(`:not(${COPIES})`)}))` : '');
// `ids` are the ids that a name can hold, with their code, see textWithIds().
const finderCode = (locator, ids = []) => `${FINDERS[locator.by](textWithIds(locator.name, ids), locator)}${shownCode(locator)}`;

/** A locator of recorder.js as Playwright code: page.getByRole("button", { name: "Add", exact: true }) */
export const locatorCode = (locator, ids) => `page.${finderCode(locator, ids)}${locator.nth === undefined ? '' : `.nth(${locator.nth})`}`;

const optionCode = (text) => `{ label: ${quote(text)} }`;
const optionsCode = ({ value, values }) => (values === undefined ? optionCode(value) : `[${values.map(optionCode).join(', ')}]`);

function doneCode(action, element) {
  switch (action.kind) {
    case 'fill': return isSecret(action) ? `fillSecret(${element}, ${action.secret})` : `${element}.fill(${action.secret ?? quote(action.value)})`;
    case 'select': return `${element}.selectOption(${optionsCode(action)})`;
    case 'check': return `${element}.check()`;
    case 'uncheck': return `${element}.uncheck()`;
    default: return `${element}.click()`;
  }
}

// ---------- what a call is ----------

// The words of a GraphQL text outside all brackets: "query A" or "fragment F on T mutation B".
function outerWords(text) {
  const bare = text.replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n]*/g, ' ');
  return [...bare].reduce(({ depth, words }, char) => {
    if ('{(['.includes(char)) return { depth: depth + 1, words: depth === 0 ? `${words} ` : words };
    if ('})]'.includes(char)) return { depth: depth - 1, words };
    return { depth, words: depth === 0 ? words + char : words };
  }, { depth: 0, words: '' }).words;
}

// A GraphQL operation that only reads. Without its text, as when a page sends only a hash, nobody can tell.
function isQuery(operation) {
  if (typeof operation?.query !== 'string') return false;
  const found = [...outerWords(operation.query).matchAll(/\b(query|mutation|subscription)\b\s*(\w*)/g)].map(([, type, name]) => ({ type, name }));
  const named = found.find(({ name }) => name !== '' && name === operation.operationName);
  if (named !== undefined) return named.type === 'query';
  return found.length === 0 ? /^\s*\{/.test(operation.query.replace(/#[^\n]*/g, '')) : found.every(({ type }) => type === 'query');
}

const operationsOf = (step) => [parseJson(step.body) ?? []].flat();
export const isGraphql = (step) => operationsOf(step).some((operation) => typeof operation?.query === 'string' || typeof operation?.operationName === 'string');
export const isRead = (step) => READ_METHODS.includes(step.method) || (step.method === 'POST' && operationsOf(step).length > 0 && operationsOf(step).every(isQuery));

// ---------- which calls are checked ----------

// When the last part of an action was done: the field was left, or a question of the browser was answered.
const doneAt = (action) => Math.max(...[action.leftAt ?? action.at, ...(action.dialogs ?? []).map((dialog) => dialog.at)].map(Date.parse));

/** Which calls followed from their action: right after it, or right after a call that did. `made` are the calls of each action. */
function causedCalls(actions, made, kept) {
  return new Set(made.flatMap((calls, at) => calls.reduce(({ caused, until }, index) => {
    const isCaused = startedAt(kept[index]) <= until + CAUSED_MS;
    return { caused: isCaused ? [...caused, index] : caused, until: isCaused ? Math.max(until, endOf(kept[index])) : until };
  }, { caused: [], until: doneAt(actions[at]) }).caused));
}

/**
 * The same for reads, with less time after a call. A page also reads when it is scrolled or when the mouse is over a link, and
 * the recorder sees neither. A page that needed an answer for its next read sends it at once, and a person takes longer.
 */
function promptCalls(actions, made, kept, caused, isWrite) {
  return new Set(made.flatMap((calls, at) => calls.reduce((prompt, index) => {
    const start = startedAt(kept[index]);
    const isAfterAction = [timeOf(actions[at]), doneAt(actions[at])].some((time) => start <= time + CAUSED_MS);
    const isAfterCall = prompt.some((other) => start >= endOf(kept[other]) - CLOCK_SLACK_MS && start <= endOf(kept[other]) + PROMPT_MS);
    return (isWrite(index) ? caused.has(index) : isAfterAction || isAfterCall) ? [...prompt, index] : prompt;
  }, [])));
}

// Where a page is, without what changes in it. Some pages keep their place after a "#".
const placeOfPage = ({ page }) => `${withoutQuery(page)}${/^#!?\//.test(new URL(page).hash) ? new URL(page).hash : ''}`;

/** For each action the one that opened its page: an opening, or an earlier action after which the address was another one. */
function pageOpeners(actions) {
  const done = actions.map((action, at) => ({ action, at })).filter(({ action }) => !isFrame(action));
  const leads = new Set(done.flatMap(({ action, at }, index) => (index + 1 < done.length && placeOfPage(done[index + 1].action) !== placeOfPage(action) ? [at] : [])));
  return { leads, openers: actions.map((action, at) => (isOpen(action) ? at : Math.max(0, actions.findLastIndex((other, index) => index < at && (isOpen(other) || leads.has(index)))))) };
}

/**
 * The calls each action waits for, as lists of { index, nth, isNeeded, isFresh, after, seconds, isRead, beside, like, unlike }, `index` is the place in `steps`:
 * what followed from the action, and any call that a later address needs an id from.
 * Not a read that the page had made before a write of the same action: how often a page refreshes depends on the speed.
 * `neededByPages` are the steps that opened addresses need an id from. `skipped` are the writes that are
 * not awaited, as { index, why }: the page made them by itself, as far as the times tell.
 * `nth` counts the calls that look like this one since the page was opened: at another speed a page can send a call before the
 * click. `like` and `unlike` tell it from others of its name, see comparedCalls(). `compared` comes from there.
 * `after` is the place in the list of the write of the same action that a needed read followed on, and `isFresh` says that it
 * came after the writes of the actions before.
 */
function checkedCalls({ actions, kept, steps, links, neededByPages, compared }) {
  const { before, byAction } = callsByAction(actions, kept);
  const made = byAction.map((calls, at) => (at === 0 ? [...before, ...calls] : calls));
  const ownerOf = (index) => made.findIndex((calls) => calls.includes(index));
  const { leads, openers } = pageOpeners(actions);
  const isWrite = (index) => !isRead(steps[index]);
  const caused = causedCalls(actions, made, kept);
  const prompt = promptCalls(actions, made, kept, caused, isWrite);
  const { keyOf, timerKeyOf, hasNameOf, toldApart } = compared;
  const sinceOpened = (index) => made.slice(openers[ownerOf(index)], ownerOf(index) + 1).flat();
  // The first call of a kind can be a page that loads slowly. One more that followed from nothing is a timer.
  // Only on that page: on another one the same call can be what a click makes. There its distance to the others tells.
  const onItsPage = (index) => `${openers[ownerOf(index)]} ${timerKeyOf(index)}`;
  const isAgain = (index) => sinceOpened(index).some((other) => other < index && steps[other].status !== 0 && timerKeyOf(other) === timerKeyOf(index));
  const repeated = new Set(steps.flatMap((_, index) => (!caused.has(index) && isAgain(index) ? [onItsPage(index)] : [])));
  const timed = timerCalls(kept, caused, timerKeyOf);
  const isRepeated = (index) => repeated.has(onItsPage(index)) || timed.has(index);
  // Since the page was loaded: a click that shows another page of the site leaves its data in place.
  const isRefresh = (index) => {
    const owner = ownerOf(index);
    const loaded = Math.max(0, actions.findLastIndex((action, at) => at <= owner && isOpen(action)));
    const first = made.slice(loaded, owner + 1).flat().find((other) => keyOf(other) === keyOf(index));
    return !isWrite(index) && made[owner].some((other) => isWrite(other) && first < other) && first !== index;
  };
  const needed = new Set(neededByPages);

  // From the last call to the first: an address can need an id that an earlier call returned.
  const chosen = new Set(steps.map((_, index) => index).toReversed().filter((index) => {
    const owner = ownerOf(index);
    // Nobody repeats what was done in a frame, and a call without an answer has nothing to wait for.
    if (steps[index].leftOut || steps[index].status === 0 || isFrame(actions[owner])) return false;
    const isItsOwn = !isRepeated(index) && prompt.has(index) && !isRefresh(index);
    if (!isItsOwn && !needed.has(index)) return false;
    for (const source of links.filter(({ toStep }) => toStep === index).flatMap(sourcesOf)) needed.add(source);
    return true;
  }));

  // ponytail: a call that a page repeats until it has its answer may be repeated another number of times in a run.
  const isOnce = (index, calls) => {
    const equal = calls.filter((other) => keyOf(other) === keyOf(index));
    return equal.indexOf(index) <= Math.max(0, equal.findLastIndex((other) => needed.has(other)));
  };
  const awaited = (index, at, list) => {
    const isFromBefore = openers[at] !== at;
    const { like, unlike, mixed } = toldApart(index, sinceOpened(index));
    const beside = unlike.length === 0 ? 0 : made[at].filter((other) => other !== index && hasNameOf(index, other) && !mixed.includes(other)).length;
    const nth = 1 + mixed.filter((other) => other < index && steps[other].status !== 0).length;
    const isBefore = (other) => endOf(kept[other]) <= startedAt(kept[index]);
    const followed = needed.has(index) && !isWrite(index) ? list.filter((other) => isWrite(other) && isBefore(other)).toSorted((a, b) => endOf(kept[b]) - endOf(kept[a])) : [];
    const earlier = [...chosen].filter((other) => isWrite(other) && ownerOf(other) < at && ownerOf(other) >= openers[at]);
    const delay = Math.round((startedAt(kept[index]) - timeOf(actions[at])) / 1000);
    const took = (endOf(kept[index]) - timeOf(actions[at])) / 1000;
    const seconds = took > SLOW_S ? Math.round(2 * took) : needed.has(index) && delay > 1 ? delay : 0;
    return {
      index,
      ...(isFromBefore && nth > 1 ? { nth } : {}),
      ...(needed.has(index) && isFromBefore ? { isNeeded: true } : {}),
      ...(needed.has(index) && !isWrite(index) && followed.length === 0 && earlier.length > 0 && earlier.every(isBefore) ? { isFresh: true } : {}),
      ...(followed.length > 0 ? { after: list.indexOf(followed[0]) } : {}),
      ...(seconds > 0 ? { seconds } : {}),
      ...(!isWrite(index) && !READ_METHODS.includes(steps[index].method) ? { isRead: true } : {}),
      ...(beside > 0 ? { beside } : {}),
      ...(unlike.length > 0 ? { like, unlike } : {}),
    };
  };
  const calls = made.map((own, at) => own.filter((index) => chosen.has(index)).filter((index, _, list) => isOnce(index, list)).map((index, _, list) => awaited(index, at, list)));
  const skipped = made.map((own, at) => own.filter((index) => isWrite(index) && !chosen.has(index) && !steps[index].leftOut && steps[index].status !== 0 && !isFrame(actions[at]))
    .map((index) => ({ index, why: isRepeated(index) ? 'The page repeats it by itself.' : `It began ${Math.round((startedAt(kept[index]) - timeOf(actions[at])) / 1000)} s after this action, so the page may have made it by itself.` })));
  const whyNot = (index) => {
    const [owner, kind] = [ownerOf(index), isWrite(index) ? 'write' : 'read'];
    if (steps[index].leftOut) return ['that no script can replay', 'that no script can replay'];
    if (steps[index].status === 0) return ['without an answer', 'without an answer'];
    if (isFrame(actions[owner])) return ['from an embedded frame', 'from an embedded frame'];
    if (chosen.has(index)) return ['equal to a checked one', 'equal to a checked one'];
    if (isRepeated(index)) return ['repeated by the page', 'repeated by the page'];
    if (isRefresh(index)) return ['refresh after a write', 'refreshes after a write'];
    return [`${kind} that began late`, `${kind}s that began late`];
  };
  const checked = new Set(calls.flat().map(({ index }) => index));
  const notChecked = steps.flatMap((_, index) => (checked.has(index) ? [] : [whyNot(index)]));
  const mixed = new Map([...checked].map((index) => [index, toldApart(index, sinceOpened(index)).mixed.filter((other) => steps[other].status !== 0 && !steps[other].leftOut)]));
  return { calls, skipped, leads, made, caused, notChecked, mixed };
}

// ---------- the plan ----------

const pageStep = ({ page }) => ({ method: 'GET', url: page, headers: [], body: null, status: 200, responseBody: null });

// What was typed as a secret is asked for when the test runs. The address of a sign-in has the recorded one as its default.
function typedVariables(actions, steps, links) {
  const { secrets } = buildPlan(steps, links, true);
  return [...new Set(actions.flatMap(({ secret }) => secret ?? []))].map((name) => {
    const address = secrets.find((secret) => secret.name === name && secret.optional);
    return { name, value: address?.value, optional: address !== undefined };
  });
}

// ---------- where an id comes from ----------

const sourcesOf = ({ fromStep, before }) => (before === undefined ? [fromStep] : [fromStep, before]);
/** All values at `path` of a JSON value, whatever their place in its lists. */
const valuesAt = (body, path) => path.reduce((found, key) => found.flatMap((value) => (typeof key === 'number' ? (Array.isArray(value) ? value : []) : value?.[key] === undefined ? [] : [value[key]])), [body]);

/**
 * Whether the list at `path` of the answer of a step holds records that the step made. A search can be sent by POST too, and
 * answer 200 like a creation. It returns another number of records than were sent, or is sent again.
 */
function madeRecords(index, path, steps, typed) {
  const step = steps[index];
  if (isRead(step)) return false;
  if (step.status === 201) return true;
  const [sent, answer] = [parseJson(step.body), parseJson(step.responseBody)];
  const count = valuesAt(answer, path).length;
  if (isGraphql(step)) return count === 1 || isMadeBy(step, answer, path, typed); // a visit can be answered with all visits
  const isAgain = steps.some((other, at) => at !== index && callOf(other) === callOf(step));
  return !isAgain && count === (Array.isArray(sent) ? sent.length : 1);
}

const textsIn = (value) => new Set(leaves(value).map((leaf) => leaf.value).filter((text) => typeof text === 'string' && text.trim() !== '' && !isIdLike(text)).map((text) => text.trim()));

/**
 * Whether a write to another address than the list made the record that holds the id at `path` of the answer `body`: the
 * record has a text that the write sent. One that all records of the list have, such as a type, says nothing, unless it was
 * typed. Many pages note each visit with a small write, and that one makes nothing.
 */
function isMadeBy(step, body, path, typed) {
  const at = path.findLastIndex((key) => typeof key === 'number');
  const records = path.slice(0, at).reduce((value, key) => value?.[key], body);
  const [own, ...others] = [records[path[at]], ...records.filter((_, index) => index !== path[at])].map(textsIn);
  const sent = parseJson(step.body);
  const texts = sent === undefined ? [...new URLSearchParams(step.body ?? '').values(), ...typed.filter((text) => step.body?.includes(text))] : [...textsIn(sent)];
  return texts.map((text) => text.trim()).some((text) => own.has(text) && (typed.includes(text) || others.length === 0 || !others.every((other) => other.has(text))));
}

/**
 * `links` without those to a record that was there before the recording: the same one has the same id in every run, and its
 * place in a list can change. An id that is new in a list, compared with the answer `before`, is the `nth` new one.
 * `unsure` are the steps whose id was first seen after a write that may have made it, or not. They keep the recorded id: a
 * record that is gone fails the test, and a wrong "new" one would open another record without a word.
 */
function lastingLinks(links, steps, actionOf, typed, { keyOf }) {
  const judged = links.flatMap((link) => {
    const { fromStep, fromPath, value } = link;
    const source = steps[fromStep];
    if (!fromPath.some((key) => typeof key === 'number') || madeRecords(fromStep, fromPath, steps, typed)) return [link];
    const valuesOf = (index) => valuesAt(parseJson(steps[index].responseBody), fromPath).map(String);
    const before = steps.findLastIndex((step, index) => index < fromStep && !step.leftOut && keyOf(index) === keyOf(fromStep) && parseJson(step.responseBody) !== undefined);
    // Not by a sign-in, after which a page shows what was there. When nobody read the list before, it can have been written
    // just then: to that very address, or by the same action.
    const isSignIn = (step) => (step.setCookies ?? []).length > 0 || /password/i.test(step.body ?? '');
    const isToList = (step) => !isGraphql(source) && withoutQuery(step.url) === withoutQuery(source.url);
    const isNear = (step, index) => actionOf(index) === actionOf(fromStep) || isToList(step);
    const writes = steps.filter((step, index) => index > before && (index < fromStep || (index === fromStep && isGraphql(step))) && !isRead(step) && !isSignIn(step) && step.status !== 0 && (before !== -1 || isNear(step, index)));
    if (writes.length === 0) return [];
    if (!writes.some((step) => isToList(step) || isMadeBy(step, parseJson(source.responseBody), fromPath, typed))) return [{ ...link, isUnsure: true }];
    if (before === -1) return [link]; // its place has to do
    return [{ ...link, before, nth: valuesOf(fromStep).filter((id) => !valuesOf(before).includes(id)).indexOf(String(value)) }];
  });
  return { links: judged.filter(({ isUnsure }) => !isUnsure), unsure: new Set(judged.filter(({ isUnsure }) => isUnsure).map(({ toStep }) => toStep)) };
}

/**
 * The plan of codegen.js for the checked calls, the opened pages and the ids of the rows. Those two stand after the steps, so
 * that the steps keep their numbers. Only ids in addresses are linked: the page itself fills its headers and bodies.
 */
function planTest({ actions, kept, steps, links, typedSecrets = [] }) {
  const pages = actions.filter(isOpen);
  const ids = actions.flatMap((action) => (action.row?.rows ?? []).map((part) => ({ action, part, page: `${originOf(pages[0].page)}/${encodeURIComponent(part.id)}` })));
  const all = [...steps, ...pages.map(pageStep), ...ids.map(pageStep)];
  const timeAt = (index) => timeOf(index < steps.length + pages.length ? pages[index - steps.length] : ids[index - steps.length - pages.length].action);
  const isEarlier = ({ toStep, fromStep }) => startedAt(kept[fromStep]) < timeAt(toStep);
  const { byAction } = callsByAction(actions, kept);
  const actionOf = (index) => byAction.findIndex((calls) => calls.includes(index));
  const typed = actions.flatMap(({ kind, value }) => (kind === 'fill' && value?.trim() ? [value.trim()] : []));
  const equal = comparedCalls(steps, links);
  const { links: ownLinks, unsure } = lastingLinks(correlate(all).links.filter((link) => link.toStep >= steps.length && isEarlier(link)), steps, actionOf, typed, equal);
  const { links: newLinks } = lastingLinks(links, steps, actionOf, typed, equal);
  const callLinks = newLinks.filter(({ where }) => where === 'path');
  const compared = comparedCalls(steps, links, { ownIds: new Set(newLinks.map(({ value }) => String(value))), typed: typedSecrets });
  const chosen = checkedCalls({ actions, kept, steps, links: callLinks, neededByPages: ownLinks.flatMap(sourcesOf), compared });

  const isPlanned = (index) => index >= steps.length || chosen.calls.some((own) => own.some((call) => call.index === index));
  const planned = all.map((step, index) => {
    if (!isPlanned(index)) return { ...step, leftOut: step.leftOut || 'not checked' };
    return index >= steps.length ? step : { ...step, url: withoutQuery(step.url), headers: [], body: null, setCookies: [] };
  });
  const used = [...callLinks, ...ownLinks].filter(({ toStep }) => isPlanned(toStep));
  const plan = buildPlan(planned, used, true);

  // The page is BASE_URL, also when its API is at another address.
  const origins = [...new Set([...pages.map(({ page }) => originOf(page)), ...plan.bases.map(({ origin }) => origin)])];
  const baseOf = (name) => numbered('BASE_URL', origins.indexOf(plan.bases.find((base) => base.name === name).origin));
  const nameOf = (index) => plan.steps[index].name;
  const withNewIds = (parts, toStep) => parts.map((part) => {
    const link = part.path === undefined ? undefined : used.find((one) => one.toStep === toStep && one.before !== undefined && one.fromStep === part.step && pathKey(one.fromPath) === pathKey(part.path));
    return link === undefined ? part : { secret: `newId(${nameOf(link.fromStep)}, ${nameOf(link.before)}, ${JSON.stringify(link.fromPath)}, ${link.nth})`, sources: sourcesOf(link) };
  });
  const ownSecrets = typedVariables(actions, steps, links);
  const secrets = [...ownSecrets, ...plan.secrets.filter(({ name }) => !ownSecrets.some((secret) => secret.name === name))];
  const bases = origins.map((origin, index) => ({ name: numbered('BASE_URL', index), origin }));
  const placeOf = (action) => steps.length + pages.indexOf(action);
  const placeOfId = (part) => steps.length + pages.length + ids.findIndex((one) => one.part === part);

  // The ids that no answer of this run gives. Each is the id of a record that was there before.
  const literalOf = (index) => plan.steps[index].url.filter((part) => typeof part === 'string').join(' ');
  const places = actions.flatMap((action, at) => [
    ...(isOpen(action) ? [{ address: `${literalOf(placeOf(action))}${new URL(action.page).hash}` }] : []),
    ...(action.row?.rows ?? []).filter((part) => plan.steps[placeOfId(part)].url.every((piece) => typeof piece === 'string')).map(({ id }) => ({ id })),
    ...chosen.calls[at].map(({ index }) => ({ address: literalOf(index) })),
  ]);
  const returned = new Set(steps.flatMap((step) => leaves(parseJson(step.responseBody)).map(({ value }) => String(value)).filter(isLinkable)));
  const records = namedRecords(places, { steps, isOld: (value) => returned.has(value), taken: [...bases, ...secrets].map(({ name }) => name) });
  return {
    ...plan,
    ...chosen,
    given: new Set(used.filter(({ before }) => before !== undefined).flatMap(sourcesOf)), // whose whole answers newId() compares
    placeOf,
    placeOfId,
    bases,
    records,
    steps: plan.steps.map((step, index) => (step.leftOut ? step : { ...step, base: baseOf(step.base), url: withNewIds(step.url, index) })),
    secrets,
    unsure,
  };
}

// ---------- the steps of the test ----------

const indent = (lines) => lines.map((line) => `  ${line}`);

/** The address of a step as the text of a template literal. An id of a step that `isKnown` denies is a "*". */
const addressText = (step, plan, isKnown) =>
  withRecords(tsUrl({ ...step, url: step.url.map((part) => ((part.sources ?? (part.path === undefined ? [] : [part.step])).every(isKnown) ? part : '*')) }, plan).slice(1, -1), plan.records);

function openLines({ actions, plan }, index) {
  const { page } = actions[index];
  const address = `\`${addressText(plan.steps[plan.placeOf(actions[index])], plan, () => true)}${withRecords(escapeTemplate(new URL(page).hash), plan.records)}\``;
  const before = actions.slice(0, index).findLast((action) => !isFrame(action));
  const unsure = plan.unsure.has(plan.placeOf(actions[index])) ? [UNSURE] : [];
  if (actionNote(actions, index) === '' || before === undefined || isOpen(before)) return [...unsure, `await page.goto(${address});`];
  const base = plan.bases.find(({ origin }) => origin === originOf(page)).name;
  return [
    ...unsure,
    '// The click that led here may be missing. If the page does not come here by itself, the test opens it.',
    `await page.waitForURL((url) => url.origin === new URL(${base}).origin, { timeout: 5_000 }).catch(() => page.goto(${address}));`,
  ];
}

// The record of a row that was there before the recording, or undefined for one of this run.
const recordOf = (part, plan) => (plan.steps[plan.placeOfId(part)].url.every((piece) => typeof piece === 'string') ? plan.records.find(({ id }) => id === part.id) : undefined);

// The id of a record for a template literal: one of this run, or the variable of one that was there before.
function idText(part, plan) {
  const record = recordOf(part, plan);
  if (record !== undefined) return `\${${record.name}}`;
  const step = plan.steps[plan.placeOfId(part)];
  return addressText(step, plan, () => true).slice(`\${${step.base}}/`.length).replace(/\$\{encodeURIComponent\((.*)\)\}/, '${$1}');
}

// The seconds that passed in the recording between an action and the answer with the record of the row.
function rowTook({ actions, kept, plan }, index) {
  const { rows } = actions[index].row;
  const isSource = (call) => plan.caused.has(call) && endOf(kept[call]) <= timeOf(actions[index]) && rows.some(({ id }) => kept[call].response?.content?.text?.includes(id));
  return Math.round(Math.max(0, ...plan.made.flatMap((calls, at) => calls.filter(isSource).slice(0, 1).map((call) => (endOf(kept[call]) - timeOf(actions[at])) / 1000))));
}
const rowSeconds = (took) => Math.max(ROW_S, 10 + 2 * took);

/** The row of an element as Playwright code: page.locator("li").filter({ hasText: `${rooms4.data.id}` }) */
const rowCode = ({ rows }, plan) => rows.reduce((around, part) => {
  const id = idText(part, plan);
  if (part.isOwn) return `${around}.locator(\`${part.kind}[${part.in}*="${id}"]\`)${shownCode(part)}`;
  return `${around}.locator(${quote(part.kind)}).filter({ ${part.in === 'text' ? `hasText: \`${id}\`` : `has: page.locator(\`[${part.in}*="${id}"]\`)`} })${shownCode(part)}`;
}, 'page');

function doneLines({ actions, kept, plan }, index) {
  const action = actions[index];
  const { row, locator } = action;
  const took = row === undefined ? 0 : rowTook({ actions, kept, plan }, index);
  const parts = row?.rows ?? [];
  const ids = [...parts.map((part) => ({ id: part.id, code: idText(part, plan) })), ...plan.records.map(({ id, name }) => ({ id, code: `\${${name}}` }))];
  const names = parts.flatMap((part) => recordOf(part, plan)?.name ?? []);
  const element = row === undefined ? locatorCode(locator, ids) : `row${row.locator === undefined ? '' : `.${finderCode(row.locator, ids)}`}`;
  // fill() does not leave the field, and some pages send a call then. Only for such a call: it also closes a list of suggestions.
  const isLeft = action.leftAt !== undefined && plan.calls[index].length > 0 && plan.made[index].some((call) => startedAt(kept[call]) >= Date.parse(action.leftAt) - CLOCK_SLACK_MS);
  return [
    ...(row === undefined ? [] : [
      ...(row.rows.some((part) => plan.unsure.has(plan.placeOfId(part))) ? [UNSURE] : []),
      `const row = ${rowCode(row, plan)};`,
      `await showRow(row, page.locator(${quote(row.rows[0].kind)})${took === 0 && names.length === 0 ? '' : `, ${took}`}${names.length === 0 ? '' : `, ${quote(names.join(' and '))}`});`,
    ]),
    ...(row !== undefined || locator.nth === undefined ? [] : [LOOKS_ALIKE, ...(locator.of === undefined ? [] : [`await sameNumber(${locatorCode({ ...locator, nth: undefined }, ids)}, ${locator.of});`])]),
    `await ${doneCode(action, element)};`,
    ...(isLeft ? [`await ${element}.blur();`] : []),
  ];
}

/** `lines` of an action that led to a question of the browser, with the answers the person gave. */
function withAnswers({ dialogs = [] }, lines) {
  if (dialogs.length === 0) return lines;
  const answers = dialogs.map(({ type, isAccepted }) => (type === 'confirm' ? `confirm: ${isAccepted ? 'OK' : 'Cancel'}` : type));
  return [
    ...(answers.includes('prompt') ? ['// The page asked for a text here. What was typed is not recorded, so the test presses Cancel.'] : []),
    `const done = answerDialogs(page, [${answers.map(quote).join(', ')}]);`, ...lines, 'done();',
  ];
}

// A redirect or a 304 depends on what the browser has kept, so any of them will do. `all` are the answers it can have got.
const statusLine = (step, plan, all) => (all.length > 1 ? `expect(${JSON.stringify(all)}, await refusal(response)).toContain(response.status());` : step.status >= 300 && step.status < 400 ? 'expect(response.status(), await refusal(response)).toBeLessThan(400);' : statusCheck(step, plan));

/** What is checked of the answer to one call, and the `name` of its body when a later address needs it. */
function checkOf({ index, like }, { steps, plan, shapes, mixed }, isSameAction) {
  const step = plan.steps[index];
  const needed = neededValues(index, plan);
  const isGiven = needed.length > 0 || plan.given.has(index);
  const isNewId = [...stepRefs(step).map((ref) => ref.step), ...step.url.flatMap(({ sources }) => sources ?? [])].some(isSameAction);
  const lines = [
    statusLine(step, plan, [...new Set([index, ...plan.mixed.get(index)].map((one) => steps[one].status))]),
    ...(isNewId ? [`expect(new URL(response.url()).pathname, "the address of the call, with the id of this run").toBe(new URL(\`${addressText(step, plan, () => true)}\`).pathname);`] : []),
    ...(isGiven || shapes[index] !== null ? ['const body = await bodyOf(response);'] : []),
    ...needed.map((value) => valueCheck(value, 'a later step needs')),
    ...(mixed.has(index) ? [MIXED] : []),
    ...(shapes[index] === null ? [] : [like === undefined ? fieldCheck(shapes[index]) : `if (!calls.guessed.has(response)) ${fieldCheck(shapes[index])}`]),
    ...(isGiven ? ['return body;'] : []),
  ];
  return { name: isGiven ? step.name : null, lines };
}

const stepLines = (names, title, lines) => [`${names === '' ? '' : `const ${names} = `}await test.step(${quote(title)}, async () => {`, ...indent(lines), '});'];

// The address of a call for a comment: no id of the recording, and no query.
const plainCall = (step) => `${step.method} ${new URL(step.url).pathname.split('/').map((part) => (isIdLike(safeDecode(part)) ? '*' : part)).join('/')}${operationOf(step)}`;

const skippedLines = ({ steps, plan }, index) => [...new Set(plan.skipped[index].map((call) => `// Not checked: ${plainCall(steps[call.index])}. ${call.why}`))];

/** What a step waits for: `POST ${BASE_URL}/api/rooms`, with what else has to hold when the call alone does not say it. */
function wantedCode({ index, like, unlike, ...more }, { steps, plan }, isSameAction) {
  const call = `\`${steps[index].method} ${addressText(plan.steps[index], plan, (step) => !isSameAction(step))}${operationOf(steps[index])}\``;
  // The id of a record that was there before is the value of its variable here too.
  const askCode = (asks) => plan.records.reduce((code, { id, name }) => code.replaceAll(`:${quote(id)}`, `:${name}`), JSON.stringify(asks));
  const extras = [...Object.entries(more).map(([name, value]) => `${name}: ${value}`), ...(like === undefined ? [] : [`like: ${askCode(like)}`, `unlike: ${askCode(unlike)}`])];
  return extras.length === 0 ? call : `{ ${[`call: ${call}`, ...extras].join(', ')} }`;
}

/** One action as a step of the test. An action that made several calls has a step for each of them in it. */
function actionStep(context, index) {
  const { actions, steps, plan } = context;
  const action = actions[index];
  const title = actionText(action);
  if (isFrame(action)) return [`// ${title.replace(/\s+/g, ' ')}`];
  const calls = plan.calls[index];
  const hasCalls = plan.calls.flat().length > 0;
  const isLeading = hasCalls && plan.leads.has(index) && !isOpen(action);
  const act = [...(hasCalls && (isOpen(action) || (isLeading && calls.length === 0)) ? ['newPage(calls);'] : []), ...(isOpen(action) ? openLines(context, index) : doneLines(context, index))];
  const skipped = skippedLines(context, index);
  const isWeak = action.kind === 'click' && calls.length === 0 && plan.made[index].length > 0;
  if (calls.length === 0) return stepLines('', title, [...withAnswers(action, act), ...skipped, ...(isWeak ? ['// No call after this click is checked.'] : [])]);

  const isSameAction = (step) => calls.some((call) => call.index === step);
  const checks = calls.map((call) => checkOf(call, context, isSameAction));
  const doAndWait = (names) => withAnswers(action, [
    `const ${names} = await answersTo(calls, [${calls.map((call) => wantedCode(call, context, isSameAction)).join(', ')}], async () => {`, ...indent(act), '});',
    ...(isLeading ? ['newPage(calls, calls.begun);'] : []), ...skipped,
  ]);
  if (calls.length === 1) return stepLines(checks[0].name ?? '', title, [...doAndWait('[response]'), ...checks[0].lines]);

  const names = checks.flatMap(({ name }) => name ?? []).join(', ');
  const inner = checks.flatMap(({ name, lines }, at) => {
    const step = calls[at].index;
    return stepLines(name ?? '', `${step + 1}. ${withRecords(label(plan.steps[step], plan), plan.records, (name) => `{${name}}`)}${operationOf(steps[step])}`, [`const response = responses[${at}];`, ...lines]);
  });
  return stepLines(names === '' ? '' : `{ ${names} }`, title, [...doAndWait('responses'), ...inner, ...(names === '' ? [] : [`return { ${names} };`])]);
}

// ---------- the helpers of the test ----------

const FILL_SECRET = [
  '// The HTML report of Playwright shows what fill() typed, and so does its error. So a secret is typed another way.',
  'async function fillSecret(field: Locator, secret: string): Promise<void> {',
  "  await field.fill(''); // waits until the field takes text, and puts the cursor in it",
  "  const isTyped = await field.evaluate((element, text) => element.ownerDocument.execCommand('insertText', false, text), secret);",
  "  if (!isTyped) throw new Error('The field did not take the text.');",
  '  secretFields.push(await field.elementHandle());',
  '}',
  '',
  '// After a failure Playwright writes down what the page shows, with what is in its fields.',
  'const secretFields: (ElementHandle | null)[] = [];',
  'test.afterEach(async () => {',
  '  for (const field of secretFields.splice(0)) {',
  "    await field?.evaluate((element) => { (element as HTMLInputElement).value = ''; }).catch(() => {}); // the page has moved on",
  '  }',
  '});',
  '',
];

// Not expect.poll(): its report has an entry for each try, and now and then one of them hides which step failed.
const WAIT_UNTIL = [
  'async function waitUntil(isSo: () => boolean | Promise<boolean>, message: string, timeout: number): Promise<void> {',
  '  for (const end = Date.now() + timeout; !(await isSo()); await new Promise((done) => setTimeout(done, 50))) {',
  '    if (Date.now() > end) throw new Error(message);',
  '  }',
  '}',
  '',
];

const ANSWERS_TO = [
  '// The calls of the page, in the order they were sent. `opened` is the place in `sent` where the open page begins, and `begun`',
  '// where the last step that waits began. `fresh` is the time the last write was answered.',
  'type Calls = { page: Page; sent: Request[]; answers: Map<Request, Response>; done: Set<Request>; failed: Set<Request>; guessed: Set<Response>; opened: number; openedAt: number; begun: number; fresh: number };',
  '',
  'function watchCalls(page: Page): Calls {',
  '  const calls: Calls = { page, sent: [], answers: new Map(), done: new Set(), failed: new Set(), guessed: new Set(), opened: 0, openedAt: Date.now(), begun: 0, fresh: 0 };',
  "  page.on('request', (request) => { if (['fetch', 'xhr'].includes(request.resourceType())) calls.sent.push(request); });",
  "  page.on('response', (response) => { calls.answers.set(response.request(), response); });",
  "  page.on('requestfailed', (request) => { if (!calls.answers.has(request)) calls.failed.add(request); });",
  '  return calls;',
  '}',
  '',
  'function newPage(calls: Calls, opened = calls.sent.length): void {',
  '  calls.opened = opened;',
  '  calls.openedAt = Date.now();',
  '}',
  '',
  '// By the clock of the browser. Playwright can report an answer after the call that followed on it.',
  'const answeredAt = (request: Request): number => request.timing().startTime + Math.max(request.timing().responseStart, 0) - 5; // the times differ a little',
  '',
  '// A call is "POST https://example.com/api/rooms", and for GraphQL the operation too. A "*" is an id that is not known yet.',
  '// nth: which one since the page was opened. isNeeded: a later address takes an id from the answer. isFresh: sent after the',
  '// writes of the steps before. after: sent after the answer to that one of the same list. seconds: it took long in the recording.',
  '// isRead: a GraphQL query, which changes nothing. like: what tells it from the other calls of its name, which are in unlike.',
  '// beside: how many of those the same step sent.',
  'type Wanted = string | { call: string; nth?: number; isNeeded?: true; isFresh?: true; after?: number; seconds?: number; isRead?: true; beside?: number; like?: Record<string, string>; unlike?: Record<string, string>[] };',
  '',
  '// Does `act` and returns the answer to each call in `wanted`. A call counts when it was sent after `act` began. The page can',
  '// also have sent it before, when it makes the call by itself and this run is slower than the person was. Then there are as',
  '// many of them as in the recording, and the last one counts. When `act` no longer makes its call, there is one too few.',
  'async function answersTo<T extends Wanted[]>(calls: Calls, wanted: [...T], act: () => Promise<void>): Promise<{ [K in keyof T]: Response }> {',
  '  const begun = calls.sent.length;',
  '  calls.begun = begun;',
  '  await act();',
  '  const actedAt = Date.now();',
  '  const found: Request[] = [];',
  '  const { fresh } = calls;',
  '  for (const item of wanted) {',
  "    const { call, nth = 1, isNeeded = false, isFresh = false, after, seconds = 0, isRead = false, beside = 0, like = {}, unlike = [] } = typeof item === 'string' ? { call: item } : item;",
  '    const earliest = after === undefined ? (isFresh ? fresh : 0) : answeredAt(found[after]!);',
  '    const next = () => {',
  '      const named = calls.sent.flatMap((request, at) => (at >= calls.opened && !calls.failed.has(request) && isCall(request, call) ? [{ request, at }] : []));',
  '      const alike = named.filter(({ request }) => !unlike.some((other) => asksFor(request, other)));',
  '      const isFree = ({ request }: { request: Request }) => !calls.done.has(request) && (!calls.answers.has(request) || request.timing().startTime >= earliest);',
  '      const free = alike.filter(isFree);',
  '      // An older answer can hold an old id, so for an id the test first looks a moment for a newer one.',
  "      const isFromBefore = alike.length >= nth && !call.includes('*') && (!isNeeded || Date.now() > actedAt + 2_000);",
  '      const first = (found: typeof free) => (found.find(({ at }) => at >= begun) ?? (isFromBefore ? found.at(-1) : undefined))?.request;',
  '      const wantedOne = first(free.filter(({ request }) => asksFor(request, like)));',
  '      if (wantedOne !== undefined || Date.now() < actedAt + 2_000) return wantedOne;',
  '      // What a page asks for can have changed. So after a moment any call will do that is none of the others, or that is one more than those.',
  '      const inStep = named.filter(({ at }) => at >= begun);',
  '      return first(free) ?? (inStep.length > beside ? inStep.find(isFree)?.request : undefined);',
  '    };',
  '    // A call that the page makes some time after it was opened can be still to come.',
  '    const timeout = Math.max(actedAt + 10_000 + seconds * 1_000, calls.openedAt + 20_000) - Date.now();',
  '    try {',
  '      await waitUntil(() => calls.answers.has(next()!), `no answer to ${call}${unlike.length === 0 ? \'\' : ` with ${JSON.stringify(like)}`}`, timeout);',
  '    } catch (error) {',
  '      const refused = await Promise.all(found.map((request) => refusal(calls.answers.get(request)!)));',
  "      throw new Error([...refused.filter(Boolean), (error as Error).message].join('\\n')); // a refused call can be why the next one did not come",
  '    }',
  '    const request = next()!;',
  '    calls.done.add(request);',
  '    if (!asksFor(request, like)) {',
  '      calls.guessed.add(calls.answers.get(request)!);',
  "      test.info().annotations.push({ type: 'warning', description: `Not checked: the fields of an answer to ${call}. Several calls have this name, and this one asks for something else than in the recording.` });",
  '    }',
  "    if (!isRead && !['GET', 'HEAD'].includes(request.method())) calls.fresh = Math.max(calls.fresh, answeredAt(request));",
  '    found.push(request);',
  '  }',
  '  return found.map((request) => calls.answers.get(request)) as { [K in keyof T]: Response };',
  '}',
  '',
  ...IS_CALL,
  ...ASKS_FOR,
];

// Tried with Playwright 1.66: when a page moves on right after a call, Chrome has dropped the answer before Playwright can
// ask for it, in nearly every run. Holding back the page load does not help. Reading it at the response stage does.
const KEEP_ANSWERS = [
  '// The JSON answers of the calls that are checked. When a page moves on right after a call, Chrome drops the answer before',
  '// Playwright can read it. So in Chromium each one is read here before the page gets it.',
  'const texts = new WeakMap<Response, string>();',
  '',
  'async function keepAnswers(page: Page, addresses: string[]): Promise<void> {',
  '  const devtools = await page.context().newCDPSession(page).catch(() => null);',
  '  if (devtools === null) return; // another browser',
  '  // What the page gets next, by method and address: equal calls can be under way at the same time.',
  '  const next = new Map<string, { text: string | null; body?: string }[]>();',
  '  const take = (request: Request) => {',
  '    const kept = next.get(`${request.method()} ${request.url()}`) ?? [];',
  '    return kept.splice(Math.max(0, kept.findIndex(({ body }) => body === (request.postData() ?? undefined))), 1)[0];',
  '  };',
  "  page.on('response', (response) => {",
  '    const text = take(response.request())?.text ?? null;',
  '    answered.add(response.request());',
  '    if (text !== null) texts.set(response, text);',
  '  });',
  '  const answered = new WeakSet<Request>();',
  "  page.on('requestfailed', (request) => { if (!answered.has(request)) take(request); }); // the page was left before it got the answer",
  "  devtools.on('Fetch.requestPaused', async ({ requestId, request, responseHeaders = [], responseErrorReason }) => {",
  '    const kept: { text: string | null; body?: string } = { text: null, body: request.postData };',
  '    const key = `${request.method} ${request.url}`;',
  '    if (responseErrorReason === undefined) next.set(key, [...(next.get(key) ?? []), kept]);',
  "    const isJson = responseHeaders.some(({ name, value }) => /^content-type$/i.test(name) && /json/i.test(value));",
  "    const answer = isJson ? await devtools.send('Fetch.getResponseBody', { requestId }).catch(() => null) : null;",
  '    const bytes = (body: string) => Uint8Array.from(atob(body), (char) => char.charCodeAt(0));',
  '    kept.text = answer?.base64Encoded ? new TextDecoder().decode(bytes(answer.body)) : answer?.body ?? null;',
  "    await devtools.send('Fetch.continueRequest', { requestId }).catch(() => {}); // the page can be closed by now",
  '  });',
  "  await devtools.send('Fetch.enable', { patterns: addresses.map((address) => ({ urlPattern: `${address}*`, requestStage: 'Response' as const })) });",
  '}',
  '',
  'const textOf = async (response: Response): Promise<string> => texts.get(response) ?? response.text();',
  '',
  '// An answer that is not JSON reads as null: the error of JSON.parse() quotes the answer, which can be a token.',
  'async function bodyOf(response: Response): Promise<any> {',
  '  const text = await textOf(response);',
  '  try {',
  '    return JSON.parse(text);',
  '  } catch {',
  '    return null;',
  '  }',
  '}',
  '',
];

const SAME_NUMBER = [
  '// The element was found by its number. When there are more or fewer than in the recording, it may be another one: the report says so.',
  'async function sameNumber(alike: Locator, recorded: number): Promise<void> {',
  "  await alike.first().waitFor({ state: 'attached' }); // some of them can be hidden",
  '  const found = await alike.count();',
  "  if (found !== recorded) test.info().annotations.push({ type: 'warning', description: `${found} elements look like this one, ${recorded} in the recording. The test may have used another one: ${alike}` });",
  '}',
  '',
];

const ANSWER_DIALOGS = [
  '// Answers the questions of the browser as the person did. One that was not asked in the recording gets Cancel.',
  'function answerDialogs(page: Page, answers: string[]): () => void {',
  '  const left = [...answers];',
  '  const onDialog = async (dialog: Dialog) => {',
  '    const at = left.findIndex((answer) => answer.startsWith(dialog.type()));',
  "    const [answer = ''] = at === -1 ? [] : left.splice(at, 1);",
  "    await (dialog.type() === 'alert' || answer === 'confirm: OK' ? dialog.accept() : dialog.dismiss());",
  '  };',
  "  page.on('dialog', onDialog);",
  "  return () => { page.off('dialog', onDialog); };",
  '}',
  '',
];

const refusalHelper = (text) => [
  '// What the server answered to a request it refused. Empty for a success: that answer can hold a token.',
  'async function refusal(response: Response): Promise<string> {',
  `  return response.ok() ? '' : \`The server answered \${response.status()}: \${await ${text}.catch(() => '')}\`;`,
  '}',
  '',
];

// ---------- the test ----------

const noLocators = (missing, count) =>
  `// No browser test: ${missing} of the ${count} recorded actions ${missing === 1 ? 'has' : 'have'} no locator, which says how to find its element. An older QADaddy saved this file, or the page stopped the recorder. Record it again.\n`;
const noTest = (text) => ({ text, run: null, note: '', checked: 0, calls: [], needed: [] });

// The session is older than the recording: a cookie or a token was sent that no answer had given, and no password was typed.
function isSignedInBefore(steps, links, actions) {
  if (actions.some(isSecret)) return false;
  const isLinked = (index, at) => links.some((link) => link.toStep === index && link.where === 'header' && link.at === at);
  return cookieNote(steps) !== '' || steps.some(({ headers, leftOut }, index) => !leftOut && headers.some(({ name }, at) => /^authorization$/i.test(name) && !isLinked(index, at)));
}

// "3 reads after a write, 1 write that began late"
function countedReasons(reasons) {
  const kinds = [...new Set(reasons.map(([one]) => one))];
  return kinds.map((kind) => reasons.filter(([one]) => one === kind)).map((alike) => `${alike.length} ${alike[0][alike.length === 1 ? 0 : 1]}`).join(', ');
}

function introLines(done, checked, run, note, notChecked) {
  const calls = checked === 0 ? '' : ` and checks the ${checked === 1 ? 'call' : `${checked} calls`} behind ${done === 1 ? 'it' : 'them'}`;
  return [
    `Generated by QADaddy: repeats ${done} recorded action${done === 1 ? '' : 's'} in a real browser${calls}.`,
    `${run.intro}  ${run.command}`,
    'A Playwright trace holds all this test types, sends and receives, the password too. Do not share it.',
    ...(notChecked.length === 0 ? [] : [`Not checked: ${notChecked.length} of the ${notChecked.length + checked} recorded calls. ${countedReasons(notChecked)}.`]),
    ...(note === '' ? [] : [note]),
  ].map((line) => `// ${line}`);
}

/**
 * One @playwright/test test that repeats `actions` (as saved, with their secrets named) in a real browser, as `text`. `kept`
 * are the recorded entries of `steps`. `run` is how to run it, or null when there is no test, `note` what the panel should
 * say about it, `checked` the number of calls it checks, `calls` their places in `steps`, and `needed` the variables it cannot run without. No typed secret is in the test: each is read from the environment. `typedSecrets` are those that the calls can still hold.
 */
export function generateBrowserTest({ actions: recorded, kept, steps, links, skipFields = [], typedSecrets }) {
  const done = recorded.filter((action) => !isOpen(action) && !isFrame(action));
  if (done.length === 0) return noTest(NO_CLICKS);
  const missing = done.filter(({ locator }) => locator === undefined).length;
  if (missing > 0) return noTest(noLocators(missing, done.length));

  const shown = recorded.filter((action) => !isOpen(action) || /^https?:/.test(action.page));
  const actions = isOpen(shown[0]) ? shown : [{ kind: 'open', at: shown[0].at, page: shown[0].page }, ...shown];
  const plan = planTest({ actions, kept, steps, links, typedSecrets });
  const shapes = responseShapes(steps, skipFields);
  const shared = new Map([...plan.mixed].filter(([, others]) => others.length > 0).map(([index, others]) => [index, sharedShape(steps, [index, ...others], skipFields)]));
  const mixed = new Set([...shared].filter(([index, shape]) => JSON.stringify(shape) !== JSON.stringify(shapes[index])).map(([index]) => index));
  const context = { actions, kept, steps, plan, mixed, shapes: shapes.map((shape, index) => (shared.has(index) ? shared.get(index) : shape)) };
  const checked = plan.calls.flat().map(({ index }) => index);
  const read = checked.filter((index) => context.shapes[index] !== null || plan.given.has(index) || neededValues(index, plan).length > 0);
  const addresses = [...new Set(read.map((index) => `\`${addressText(plan.steps[index], plan, () => false)}\``))];
  const slowSeconds = actions.map(({ row }, index) => Math.max(0, ...plan.calls[index].map(({ seconds = 0 }) => seconds), row === undefined ? 0 : rowSeconds(rowTook(context, index)) - ROW_S)).reduce((sum, one) => sum + one, 0);
  const hasSecret = actions.some(isSecret);
  const hasRows = actions.some(({ row }) => row !== undefined);
  const isCounted = actions.some(({ row, locator }) => row === undefined && locator?.of !== undefined);
  const isAsked = actions.some(({ dialogs = [] }) => dialogs.length > 0);
  const types = [...(isAsked ? ['Dialog'] : []), ...(hasSecret ? ['ElementHandle'] : []), ...(hasSecret || hasRows || isCounted ? ['Locator'] : []), ...(checked.length > 0 || isAsked ? ['Page'] : []), ...(checked.length > 0 || hasRows ? ['Request'] : []), ...(checked.length > 0 ? ['Response'] : [])];

  const note = isSignedInBefore(steps, links, actions) ? SIGNED_OUT : '';
  const run = { file: runFile('browser'), intro: runIntro('browser'), command: runCommand('browser', plan, true) };
  const lines = [
    ...introLines(done.length, checked.length, run, note, plan.notChecked),
    `import { ${['test', 'expect', ...types.map((name) => `type ${name}`)].filter((name) => name !== 'expect' || checked.length > 0).join(', ')} } from '@playwright/test';`,
    '',
    'declare const process: { env: Record<string, string | undefined> };',
    '',
    '// An element that is not there fails after 10 seconds, not at the end of the test.',
    'test.use({ actionTimeout: 10_000 });',
    '',
    "test('repeats the recorded clicks', async ({ page }) => {",
    `  test.setTimeout(${START_S + ACTION_S * actions.length + slowSeconds}_000);`,
    ...indent([...tsVariables(plan, true), ...recordVariables(plan.records)]),
    ...(checked.length === 0 ? [] : ['  const calls = watchCalls(page);']),
    ...(addresses.length === 0 ? [] : [`  await keepAnswers(page, [${addresses.join(', ')}]);`]),
    ...actions.flatMap((_, index) => ['', ...indent(actionStep(context, index))]),
    '});',
    '',
    ...tsMissing(plan, true),
    ...(plan.records.length > 0 ? RECORD_ID : []),
    ...(hasSecret ? FILL_SECRET : []),
    ...(hasRows || checked.length > 0 ? WAIT_UNTIL : []),
    ...(hasRows ? SHOW_ROW : []),
    ...(isCounted ? SAME_NUMBER : []),
    ...(plan.given.size > 0 ? NEW_ID : []),
    ...(isAsked ? ANSWER_DIALOGS : []),
    ...(checked.length > 0 ? [...ANSWERS_TO, ...(read.length > 0 ? KEEP_ANSWERS : []), ...refusalHelper(read.length > 0 ? 'textOf(response)' : 'response.text()')] : []),
    ...(checked.some((index) => context.shapes[index] !== null) ? FIELD_CHANGES : []),
  ];
  return { text: lines.join('\n'), run, note, checked: checked.length, calls: checked, needed: requiredNames(plan, true) };
}
