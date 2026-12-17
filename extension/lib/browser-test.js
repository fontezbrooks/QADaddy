// Pure: turns what was done on the page, and the calls it made, into one @playwright/test test that does the same in a
// real browser and checks the calls. The cookies, the headers and the bodies are the page's own work here.
import { actionNote, actionText, callsByAction } from './actions.js';
import { buildPlan, cookieNote, escapeTemplate, label, numbered, runCommand, runFile, runIntro, stepRefs, tsMissing, tsUrl, tsVariables } from './codegen.js';
import { correlate, isIdLike, parseJson, safeDecode } from './correlate.js';
import { FIELD_CHANGES, responseShapes } from './fields.js';
import { CLOCK_SLACK_MS, originOf, startedAt } from './har.js';
import { fieldCheck, neededValues, statusCheck, valueCheck } from './playwright.js';

const READS = ['GET', 'HEAD'];
// A call that starts later than this after an action, and after the calls the action made, is most likely made by a timer.
const CAUSED_MS = 1_000 + CLOCK_SLACK_MS;
// The time limit of the test.
const START_S = 30;
const ACTION_S = 5;
const OPERATION_NAME = /^\w+$/;
const ADDRESS_OF_SIGN_IN = /^EMAIL(_\d+)?$/;

const NO_CLICKS = '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n';
const SIGNED_OUT = 'This browser test starts signed out. Record from the sign-in page.';
const LOOKS_ALIKE = '// Several elements looked like this one. Another run may find another one here.';

const timeOf = ({ at }) => Date.parse(at);
const quote = (text) => JSON.stringify(text);
const isOpen = ({ kind }) => kind === 'open';
const isFrame = ({ kind }) => kind === 'frame';
const isSecret = ({ secret }) => secret !== undefined && !ADDRESS_OF_SIGN_IN.test(secret);

// ---------- an action ----------

const FINDERS = {
  testid: ({ name }) => `getByTestId(${quote(name)})`,
  role: ({ role, name }) => `getByRole(${quote(role)}, { name: ${quote(name)}, exact: true })`,
  label: ({ name }) => `getByLabel(${quote(name)}, { exact: true })`,
  placeholder: ({ name }) => `getByPlaceholder(${quote(name)}, { exact: true })`,
  text: ({ name }) => `getByText(${quote(name)}, { exact: true })`,
  css: ({ name }) => `locator(${quote(name)})`,
};

/** A locator of recorder.js as Playwright code: page.getByRole("button", { name: "Add", exact: true }) */
export const locatorCode = (locator) => `page.${FINDERS[locator.by](locator)}${locator.nth === undefined ? '' : `.nth(${locator.nth})`}`;

const optionCode = (text) => `{ label: ${quote(text)} }`;
const optionsCode = ({ value, values }) => (values === undefined ? optionCode(value) : `[${values.map(optionCode).join(', ')}]`);

function doneCode(action) {
  const element = locatorCode(action.locator);
  switch (action.kind) {
    case 'fill': return isSecret(action) ? `fillSecret(${element}, ${action.secret})` : `${element}.fill(${action.secret ?? quote(action.value)})`;
    case 'select': return `${element}.selectOption(${optionsCode(action)})`;
    case 'check': return `${element}.check()`;
    case 'uncheck': return `${element}.uncheck()`;
    default: return `${element}.click()`;
  }
}

// ---------- which calls are checked ----------

const operationOf = (step) => {
  const name = parseJson(step.body)?.operationName;
  return typeof name === 'string' && OPERATION_NAME.test(name) ? ` ${name}` : '';
};
const withoutQuery = (url) => `${new URL(url).origin}${new URL(url).pathname}`;
const callOf = (step) => `${step.method} ${withoutQuery(step.url)}${operationOf(step)}`;

const endOf = (entry) => startedAt(entry) + (entry.time ?? 0);

/** Which calls followed from their action: right after it, or right after a call that did. `made` are the calls of each action. */
function causedCalls(actions, made, kept) {
  return new Set(made.flatMap((calls, at) => calls.reduce(({ caused, until }, index) => {
    const isCaused = startedAt(kept[index]) <= until + CAUSED_MS;
    return { caused: isCaused ? [...caused, index] : caused, until: isCaused ? Math.max(until, endOf(kept[index])) : until };
  }, { caused: [], until: Date.parse(actions[at].leftAt ?? actions[at].at) }).caused));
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
 * The calls each action waits for, as lists of { index, nth, isNeeded, isFresh, after, seconds } with `index` the place in `steps`:
 * the writes that followed from the action, the reads right after it when it made no write, and any call that a later address
 * needs an id from. `neededByPages` are the steps that opened addresses need an id from. `skipped` are the writes that are
 * not awaited, as { index, why }: the page made them by itself, as far as the times tell.
 * `nth` counts the equal calls since the page was opened: at another speed a page can send a call before the click.
 * `after` is the place in the list of the write of the same action that a needed read followed on, and `isFresh` says that it
 * came after the writes of the actions before.
 */
function checkedCalls({ actions, kept, steps, links, neededByPages }) {
  const { before, byAction } = callsByAction(actions, kept);
  const made = byAction.map((calls, at) => (at === 0 ? [...before, ...calls] : calls));
  const ownerOf = (index) => made.findIndex((calls) => calls.includes(index));
  const { leads, openers } = pageOpeners(actions);
  const isWrite = (index) => !READS.includes(steps[index].method);
  const caused = causedCalls(actions, made, kept);
  const equalSinceOpened = (index) => made.slice(openers[ownerOf(index)], ownerOf(index) + 1).flat()
    .filter((other) => other <= index && steps[other].status !== 0 && callOf(steps[other]) === callOf(steps[index]));
  // The first call of a kind can be a page that loads slowly. One more that followed from nothing is a timer.
  // Only on that page: on another one the same call can be what a click makes.
  const onItsPage = (index) => `${openers[ownerOf(index)]} ${callOf(steps[index])}`;
  const repeated = new Set(steps.flatMap((_, index) => (!caused.has(index) && equalSinceOpened(index).length > 1 ? [onItsPage(index)] : [])));
  const isEarly = (index) => startedAt(kept[index]) - timeOf(actions[ownerOf(index)]) <= CAUSED_MS;
  const needed = new Set(neededByPages);

  // From the last call to the first: an address can need an id that an earlier call returned.
  const chosen = new Set(steps.map((_, index) => index).toReversed().filter((index) => {
    const owner = ownerOf(index);
    // Nobody repeats what was done in a frame, and a call without an answer has nothing to wait for.
    if (steps[index].leftOut || steps[index].status === 0 || isFrame(actions[owner])) return false;
    const isItsOwn = !repeated.has(onItsPage(index)) && (isWrite(index) ? caused.has(index) : isEarly(index) && !made[owner].some(isWrite));
    if (!isItsOwn && !needed.has(index)) return false;
    for (const { fromStep } of links.filter(({ toStep }) => toStep === index)) needed.add(fromStep);
    return true;
  }));

  // ponytail: a call that a page repeats until it has its answer may be repeated another number of times in a run.
  const isOnce = (index, calls) => {
    const equal = calls.filter((other) => callOf(steps[other]) === callOf(steps[index]));
    return equal.indexOf(index) <= Math.max(0, equal.findLastIndex((other) => needed.has(other)));
  };
  const awaited = (index, at, list) => {
    const isFromBefore = openers[at] !== at;
    const isBefore = (other) => endOf(kept[other]) <= startedAt(kept[index]);
    const followed = needed.has(index) && !isWrite(index) ? list.filter((other) => isWrite(other) && isBefore(other)).toSorted((a, b) => endOf(kept[b]) - endOf(kept[a])) : [];
    const earlier = [...chosen].filter((other) => isWrite(other) && ownerOf(other) < at && ownerOf(other) >= openers[at]);
    const delay = Math.round((startedAt(kept[index]) - timeOf(actions[at])) / 1000);
    return {
      index,
      ...(isFromBefore && equalSinceOpened(index).length > 1 ? { nth: equalSinceOpened(index).length } : {}),
      ...(needed.has(index) && isFromBefore ? { isNeeded: true } : {}),
      ...(needed.has(index) && !isWrite(index) && followed.length === 0 && earlier.length > 0 && earlier.every(isBefore) ? { isFresh: true } : {}),
      ...(followed.length > 0 ? { after: list.indexOf(followed[0]) } : {}),
      ...(needed.has(index) && delay > 1 ? { seconds: delay } : {}),
    };
  };
  const calls = made.map((own, at) => own.filter((index) => chosen.has(index)).filter((index, _, list) => isOnce(index, list)).map((index, _, list) => awaited(index, at, list)));
  const skipped = made.map((own, at) => own.filter((index) => isWrite(index) && !chosen.has(index) && !steps[index].leftOut && steps[index].status !== 0 && !isFrame(actions[at]))
    .map((index) => ({ index, why: repeated.has(onItsPage(index)) ? 'The page repeats it by itself.' : `It began ${Math.round((startedAt(kept[index]) - timeOf(actions[at])) / 1000)} s after this action, so the page may have made it by itself.` })));
  return { calls, skipped, leads, made };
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

/**
 * The plan of codegen.js for the checked calls and the opened pages. The pages stand after the steps, so that the
 * steps keep their numbers. Only ids in addresses are linked: the page itself fills its headers and bodies.
 */
function planTest({ actions, kept, steps, links }) {
  const pages = actions.filter(isOpen);
  const all = [...steps, ...pages.map(pageStep)];
  const isEarlier = ({ toStep, fromStep }) => startedAt(kept[fromStep]) < timeOf(pages[toStep - steps.length]);
  const pageLinks = correlate(all).links.filter((link) => link.toStep >= steps.length && isEarlier(link));
  const callLinks = links.filter(({ where }) => where === 'path');
  const { calls, skipped, leads, made } = checkedCalls({ actions, kept, steps, links: callLinks, neededByPages: pageLinks.map(({ fromStep }) => fromStep) });

  const isPlanned = (index) => index >= steps.length || calls.some((own) => own.some((call) => call.index === index));
  const planned = all.map((step, index) => {
    if (!isPlanned(index)) return { ...step, leftOut: step.leftOut || 'not checked' };
    return index >= steps.length ? step : { ...step, url: withoutQuery(step.url), headers: [], body: null, setCookies: [] };
  });
  const plan = buildPlan(planned, [...callLinks, ...pageLinks].filter(({ toStep }) => isPlanned(toStep)), true);

  // The page is BASE_URL, also when its API is at another address.
  const origins = [...new Set([...pages.map(({ page }) => originOf(page)), ...plan.bases.map(({ origin }) => origin)])];
  const baseOf = (name) => numbered('BASE_URL', origins.indexOf(plan.bases.find((base) => base.name === name).origin));
  const typed = typedVariables(actions, steps, links);
  return {
    ...plan,
    calls,
    skipped,
    leads,
    made,
    placeOf: (action) => steps.length + pages.indexOf(action),
    bases: origins.map((origin, index) => ({ name: numbered('BASE_URL', index), origin })),
    steps: plan.steps.map((step) => (step.leftOut ? step : { ...step, base: baseOf(step.base) })),
    secrets: [...typed, ...plan.secrets.filter(({ name }) => !typed.some((secret) => secret.name === name))],
  };
}

// ---------- the steps of the test ----------

const indent = (lines) => lines.map((line) => `  ${line}`);

/** The address of a step as the text of a template literal. An id of a step that `isKnown` denies is a "*". */
const addressText = (step, plan, isKnown) =>
  tsUrl({ ...step, url: step.url.map((part) => (part.path === undefined || isKnown(part.step) ? part : '*')) }, plan).slice(1, -1);

function openLines({ actions, plan }, index) {
  const { page } = actions[index];
  const address = `\`${addressText(plan.steps[plan.placeOf(actions[index])], plan, () => true)}${escapeTemplate(new URL(page).hash)}\``;
  const before = actions.slice(0, index).findLast((action) => !isFrame(action));
  if (actionNote(actions, index) === '' || before === undefined || isOpen(before)) return [`await page.goto(${address});`];
  const base = plan.bases.find(({ origin }) => origin === originOf(page)).name;
  return [
    '// The click that led here may be missing. If the page does not come here by itself, the test opens it.',
    `await page.waitForURL((url) => url.origin === new URL(${base}).origin, { timeout: 5_000 }).catch(() => page.goto(${address}));`,
  ];
}

function doneLines({ actions, kept, plan }, index) {
  const action = actions[index];
  // fill() does not leave the field, and some pages send a call then. Only for such a call: it also closes a list of suggestions.
  const isLeft = action.leftAt !== undefined && plan.calls[index].length > 0 && plan.made[index].some((call) => startedAt(kept[call]) >= Date.parse(action.leftAt) - CLOCK_SLACK_MS);
  return [
    ...(action.locator.nth === undefined ? [] : [LOOKS_ALIKE]),
    `await ${doneCode(action)};`,
    ...(isLeft ? [`await ${locatorCode(action.locator)}.blur();`] : []),
  ];
}

// A redirect or a 304 depends on what the browser has kept, so any of them will do.
const statusLine = (step, plan) => (step.status >= 300 && step.status < 400 ? 'expect(response.status(), await refusal(response)).toBeLessThan(400);' : statusCheck(step, plan));

/** What is checked of the answer to one call, and the `name` of its body when a later address needs it. */
function checkOf(index, { plan, shapes }, isSameAction) {
  const step = plan.steps[index];
  const needed = neededValues(index, plan);
  const isNewId = stepRefs(step).some((ref) => isSameAction(ref.step));
  const lines = [
    statusLine(step, plan),
    ...(isNewId ? [`expect(new URL(response.url()).pathname, "the address of the call, with the id of this run").toBe(new URL(${tsUrl(step, plan)}).pathname);`] : []),
    ...(needed.length > 0 || shapes[index] !== null ? ['const body = await bodyOf(response);'] : []),
    ...needed.map((value) => valueCheck(value, 'a later step needs')),
    ...(shapes[index] === null ? [] : [fieldCheck(shapes[index])]),
    ...(needed.length > 0 ? ['return body;'] : []),
  ];
  return { name: needed.length > 0 ? step.name : null, lines };
}

const stepLines = (names, title, lines) => [`${names === '' ? '' : `const ${names} = `}await test.step(${quote(title)}, async () => {`, ...indent(lines), '});'];

// The address of a call for a comment: no id of the recording, and no query.
const plainCall = (step) => `${step.method} ${new URL(step.url).pathname.split('/').map((part) => (isIdLike(safeDecode(part)) ? '*' : part)).join('/')}${operationOf(step)}`;

const skippedLines = ({ steps, plan }, index) => [...new Set(plan.skipped[index].map((call) => `// Not checked: ${plainCall(steps[call.index])}. ${call.why}`))];

/** What a step waits for: `POST ${BASE_URL}/api/rooms`, with what else has to hold when the call alone does not say it. */
function wantedCode({ index, ...more }, { steps, plan }, isSameAction) {
  const call = `\`${steps[index].method} ${addressText(plan.steps[index], plan, (step) => !isSameAction(step))}${operationOf(steps[index])}\``;
  const extras = Object.entries(more).map(([name, value]) => `${name}: ${value}`);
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
  if (calls.length === 0) return stepLines('', title, [...act, ...skipped]);

  const isSameAction = (step) => calls.some((call) => call.index === step);
  const checks = calls.map((call) => checkOf(call.index, context, isSameAction));
  const doAndWait = (names) => [
    `const ${names} = await answersTo(calls, [${calls.map((call) => wantedCode(call, context, isSameAction)).join(', ')}], async () => {`, ...indent(act), '});',
    ...(isLeading ? ['newPage(calls, calls.begun);'] : []), ...skipped,
  ];
  if (calls.length === 1) return stepLines(checks[0].name ?? '', title, [...doAndWait('[response]'), ...checks[0].lines]);

  const names = checks.flatMap(({ name }) => name ?? []).join(', ');
  const inner = checks.flatMap(({ name, lines }, at) => {
    const step = calls[at].index;
    return stepLines(name ?? '', `${step + 1}. ${label(plan.steps[step], plan)}${operationOf(steps[step])}`, [`const response = responses[${at}];`, ...lines]);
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

const ANSWERS_TO = [
  '// The calls of the page, in the order they were sent. `opened` is the place in `sent` where the open page begins, and `begun`',
  '// where the last step that waits began. `fresh` is the time the last write was answered.',
  'type Calls = { page: Page; sent: Request[]; answers: Map<Request, Response>; done: Set<Request>; failed: Set<Request>; opened: number; openedAt: number; begun: number; fresh: number };',
  '',
  'function watchCalls(page: Page): Calls {',
  '  const calls: Calls = { page, sent: [], answers: new Map(), done: new Set(), failed: new Set(), opened: 0, openedAt: Date.now(), begun: 0, fresh: 0 };',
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
  '// writes of the steps before. after: sent after the answer to that one of the same list. seconds: how long it took in the recording.',
  'type Wanted = string | { call: string; nth?: number; isNeeded?: true; isFresh?: true; after?: number; seconds?: number };',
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
  "    const { call, nth = 1, isNeeded = false, isFresh = false, after, seconds = 0 } = typeof item === 'string' ? { call: item } : item;",
  '    const earliest = after === undefined ? (isFresh ? fresh : 0) : answeredAt(found[after]!);',
  '    const next = () => {',
  '      const alike = calls.sent.flatMap((request, at) => (at >= calls.opened && !calls.failed.has(request) && isCall(request, call) ? [{ request, at }] : []));',
  '      const free = alike.filter(({ request }) => !calls.done.has(request) && (!calls.answers.has(request) || request.timing().startTime >= earliest));',
  '      // An older answer can hold an old id, so for an id the test first looks a moment for a newer one.',
  "      const isFromBefore = alike.length >= nth && !call.includes('*') && (!isNeeded || Date.now() > actedAt + 2_000);",
  '      return (free.find(({ at }) => at >= begun) ?? (isFromBefore ? free.at(-1) : undefined))?.request;',
  '    };',
  '    // A call that the page makes some time after it was opened can be still to come.',
  '    const timeout = Math.max(actedAt + 10_000 + seconds * 1_000, calls.openedAt + 20_000) - Date.now();',
  '    await expect.poll(() => calls.answers.has(next()!), { message: `no answer to ${call}`, timeout: Math.max(timeout, 1), intervals: [50] }).toBe(true);',
  '    const request = next()!;',
  '    calls.done.add(request);',
  "    if (!['GET', 'HEAD'].includes(request.method())) calls.fresh = Math.max(calls.fresh, answeredAt(request));",
  '    found.push(request);',
  '  }',
  '  return found.map((request) => calls.answers.get(request)) as { [K in keyof T]: Response };',
  '}',
  '',
  'function isCall(request: Request, call: string): boolean {',
  "  const [method, address = '', operation] = call.split(' ');",
  '  if (request.method() !== method) return false;',
  '  const own = new URL(request.url());',
  '  const wanted = new URL(address);',
  "  const parts = own.pathname.split('/');",
  "  const wantedParts = wanted.pathname.split('/');",
  '  if (own.origin !== wanted.origin || parts.length !== wantedParts.length) return false;',
  "  const isSamePath = wantedParts.every((part, at) => part === '*' || part === parts[at]);",
  '  return isSamePath && (operation === undefined || operationOf(request) === operation);',
  '}',
  '',
  'function operationOf(request: Request): unknown {',
  '  try {',
  "    return JSON.parse(request.postData() ?? '')?.operationName;",
  '  } catch {',
  '    return undefined; // not JSON',
  '  }',
  '}',
  '',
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
  '  const next = new Map<string, (string | null)[]>();',
  "  page.on('response', (response) => {",
  '    const text = next.get(`${response.request().method()} ${response.url()}`)?.shift();',
  "    if (typeof text === 'string') texts.set(response, text);",
  '  });',
  "  devtools.on('Fetch.requestPaused', async ({ requestId, request, responseHeaders = [], responseErrorReason }) => {",
  "    const isJson = responseHeaders.some(({ name, value }) => /^content-type$/i.test(name) && /json/i.test(value));",
  "    const answer = isJson ? await devtools.send('Fetch.getResponseBody', { requestId }).catch(() => null) : null;",
  '    const bytes = (body: string) => Uint8Array.from(atob(body), (char) => char.charCodeAt(0));',
  '    const text = answer?.base64Encoded ? new TextDecoder().decode(bytes(answer.body)) : answer?.body ?? null;',
  '    const key = `${request.method} ${request.url}`;',
  '    if (responseErrorReason === undefined) next.set(key, [...(next.get(key) ?? []), text]);',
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
const noTest = (text) => ({ text, run: null, note: '', checked: 0 });

// The session is older than the recording: a cookie or a token was sent that no answer had given, and no password was typed.
function isSignedInBefore(steps, links, actions) {
  if (actions.some(isSecret)) return false;
  const isLinked = (index, at) => links.some((link) => link.toStep === index && link.where === 'header' && link.at === at);
  return cookieNote(steps) !== '' || steps.some(({ headers, leftOut }, index) => !leftOut && headers.some(({ name }, at) => /^authorization$/i.test(name) && !isLinked(index, at)));
}

function introLines(done, checked, run, note) {
  const calls = checked === 0 ? '' : ` and checks the ${checked === 1 ? 'call' : `${checked} calls`} behind ${done === 1 ? 'it' : 'them'}`;
  return [
    `Generated by QADaddy: repeats ${done} recorded action${done === 1 ? '' : 's'} in a real browser${calls}.`,
    `${run.intro}  ${run.command}`,
    'A Playwright trace holds all this test types, sends and receives, the password too. Do not share it.',
    ...(note === '' ? [] : [note]),
  ].map((line) => `// ${line}`);
}

/**
 * One @playwright/test test that repeats `actions` (as saved, with their secrets named) in a real browser, as `text`. `kept`
 * are the recorded entries of `steps`. `run` is how to run it, or null when there is no test, `note` what the panel should
 * say about it, and `checked` the number of calls it checks. No typed secret is in the test: each is read from the environment.
 */
export function generateBrowserTest({ actions: recorded, kept, steps, links, skipFields = [] }) {
  const done = recorded.filter((action) => !isOpen(action) && !isFrame(action));
  if (done.length === 0) return noTest(NO_CLICKS);
  const missing = done.filter(({ locator }) => locator === undefined).length;
  if (missing > 0) return noTest(noLocators(missing, done.length));

  const shown = recorded.filter((action) => !isOpen(action) || /^https?:/.test(action.page));
  const actions = isOpen(shown[0]) ? shown : [{ kind: 'open', at: shown[0].at, page: shown[0].page }, ...shown];
  const plan = planTest({ actions, kept, steps, links });
  const context = { actions, kept, steps, plan, shapes: responseShapes(steps, skipFields) };
  const checked = plan.calls.flat().map(({ index }) => index);
  const read = checked.filter((index) => context.shapes[index] !== null || neededValues(index, plan).length > 0);
  const addresses = [...new Set(read.map((index) => `\`${addressText(plan.steps[index], plan, () => false)}\``))];
  const hasSecret = actions.some(isSecret);
  const types = [...(hasSecret ? ['ElementHandle', 'Locator'] : []), ...(checked.length > 0 ? ['Page', 'Request', 'Response'] : [])];

  const note = isSignedInBefore(steps, links, actions) ? SIGNED_OUT : '';
  const run = { file: runFile('browser'), intro: runIntro('browser'), command: runCommand('browser', plan, true) };
  const lines = [
    ...introLines(done.length, checked.length, run, note),
    `import { ${['test', 'expect', ...types.map((name) => `type ${name}`)].filter((name) => name !== 'expect' || checked.length > 0).join(', ')} } from '@playwright/test';`,
    '',
    'declare const process: { env: Record<string, string | undefined> };',
    '',
    '// An element that is not there fails after 10 seconds, not at the end of the test.',
    'test.use({ actionTimeout: 10_000 });',
    '',
    "test('repeats the recorded clicks', async ({ page }) => {",
    `  test.setTimeout(${START_S + ACTION_S * actions.length}_000);`,
    ...indent(tsVariables(plan, true)),
    ...(checked.length === 0 ? [] : ['  const calls = watchCalls(page);']),
    ...(addresses.length === 0 ? [] : [`  await keepAnswers(page, [${addresses.join(', ')}]);`]),
    ...actions.flatMap((_, index) => ['', ...indent(actionStep(context, index))]),
    '});',
    '',
    ...tsMissing(plan, true),
    ...(hasSecret ? FILL_SECRET : []),
    ...(checked.length > 0 ? [...ANSWERS_TO, ...(read.length > 0 ? KEEP_ANSWERS : []), ...refusalHelper(read.length > 0 ? 'textOf(response)' : 'response.text()')] : []),
    ...(checked.some((index) => context.shapes[index] !== null) ? FIELD_CHANGES : []),
  ];
  return { text: lines.join('\n'), run, note, checked: checked.length };
}
