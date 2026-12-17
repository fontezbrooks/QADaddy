// Pure: the plan of the browser test: which calls each action waits for, and where the ids in the addresses and the rows come from.
// browser-test.js writes the test from it.
import { callsByAction } from './actions.ts';
import { callOf, comparedCalls, withoutQuery } from './calls.ts';
import { buildPlan, numbered, pathKey } from './codegen.ts';
import { correlate, isIdLike, isLinkable, leaves, parseJson } from './correlate.ts';
import { CLOCK_SLACK_MS, endOf, originOf, startedAt } from './har.ts';
import { namedRecords } from './records.ts';
import { timerCalls } from './timers.ts';

const READ_METHODS = ['GET', 'HEAD'];
// A call that starts later than this after an action, and after the calls the action made, is most likely made by a timer.
const CAUSED_MS = 1_000 + CLOCK_SLACK_MS;
const PROMPT_MS = 200; // for a read after the end of another call
// What took longer than this in the recording may take twice that time, and 10 seconds more, in a run.
const SLOW_S = 5;

export const timeOf = ({ at }) => Date.parse(at);
export const isOpen = ({ kind }) => kind === 'open';
export const isFrame = ({ kind }) => kind === 'frame';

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
export function planTest({ actions, kept, steps, links, typedSecrets = [] }) {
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
