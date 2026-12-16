// Pure: turns what was done on the page, and the calls it made, into one @playwright/test test that does the same in a
// real browser and checks the calls. The cookies, the headers and the bodies are the page's own work here.
import { actionNote, actionText, callsByAction } from './actions.js';
import { buildPlan, cookieNote, escapeTemplate, label, numbered, runCommand, runFile, runIntro, stepRefs, tsMissing, tsUrl, tsVariables } from './codegen.js';
import { correlate, parseJson } from './correlate.js';
import { FIELD_CHANGES, responseShapes } from './fields.js';
import { CLOCK_SLACK_MS, originOf, startedAt } from './har.js';
import { fieldCheck, neededValues, statusCheck, valueCheck } from './playwright.js';

const READS = ['GET', 'HEAD'];
// A read that starts later than this after a click is most likely made by a timer.
const EARLY_READ_MS = 1_000;
// A call that starts this shortly before the next action is made because the field was left for it.
const LEAVING_MS = 500;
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

/**
 * The calls each action waits for, as lists of places in `steps`: writes, reads that a later address needs an id from,
 * and, when the action made no write, the reads that started right after it. `neededByPages` are the steps that opened
 * addresses need an id from. Equal calls are one, unless a later address needs an id of the second one.
 */
function checkedCalls({ actions, kept, steps, links, neededByPages }) {
  const { before, byAction } = callsByAction(actions, kept);
  const made = byAction.map((calls, index) => (index === 0 ? [...before, ...calls] : calls));
  const isWrite = (index) => !READS.includes(steps[index].method);
  const isEarly = (index, action) => startedAt(kept[index]) - timeOf(action) <= EARLY_READ_MS + CLOCK_SLACK_MS;
  const needed = new Set(neededByPages);

  // From the last call to the first: an address can need an id that an earlier call returned.
  const chosen = steps.map((_, index) => index).toReversed().filter((index) => {
    const owner = made.findIndex((calls) => calls.includes(index));
    // Nobody repeats what was done in a frame, and a call without an answer has nothing to wait for.
    if (steps[index].leftOut || steps[index].status === 0 || isFrame(actions[owner])) return false;
    const isItsRead = !made[owner].some(isWrite) && isEarly(index, actions[owner]);
    if (!isWrite(index) && !needed.has(index) && !isItsRead) return false;
    for (const { fromStep } of links.filter(({ toStep }) => toStep === index)) needed.add(fromStep);
    return true;
  });

  // ponytail: a call that a page repeats until it has its answer may be repeated another number of times in a run.
  const isOnce = (index, calls) => {
    const equal = calls.filter((other) => callOf(steps[other]) === callOf(steps[index]));
    return equal.indexOf(index) <= Math.max(0, equal.findLastIndex((other) => needed.has(other)));
  };
  return made.map((calls) => calls.filter((index) => chosen.includes(index))).map((calls) => calls.filter((index) => isOnce(index, calls)));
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
  const calls = checkedCalls({ actions, kept, steps, links: callLinks, neededByPages: pageLinks.map(({ fromStep }) => fromStep) });

  const isPlanned = (index) => index >= steps.length || calls.some((own) => own.includes(index));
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
  const next = actions[index + 1];
  // fill() does not leave the field, and some pages wait for that. Only when the calls say so: it also closes a list of suggestions.
  const isLeft = action.kind === 'fill' && next !== undefined && plan.calls[index].some((call) => startedAt(kept[call]) > timeOf(next) - LEAVING_MS);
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

/** One action as a step of the test. An action that made several calls has a step for each of them in it. */
function actionStep(context, index) {
  const { actions, steps, plan } = context;
  const action = actions[index];
  const title = actionText(action);
  if (isFrame(action)) return [`// ${title.replace(/\s+/g, ' ')}`];
  const act = isOpen(action) ? openLines(context, index) : doneLines(context, index);
  const calls = plan.calls[index];
  if (calls.length === 0) return stepLines('', title, act);

  const isSameAction = (step) => calls.includes(step);
  const wanted = calls.map((call) => `\`${steps[call].method} ${addressText(plan.steps[call], plan, (step) => !isSameAction(step))}${operationOf(steps[call])}\``);
  const checks = calls.map((call) => checkOf(call, context, isSameAction));
  const doAndWait = (names) => [`const ${names} = await answersTo(page, [${wanted.join(', ')}], async () => {`, ...indent(act), '});'];
  if (calls.length === 1) return stepLines(checks[0].name ?? '', title, [...doAndWait('[response]'), ...checks[0].lines]);

  const names = checks.flatMap(({ name }) => name ?? []).join(', ');
  const inner = checks.flatMap(({ name, lines }, at) =>
    stepLines(name ?? '', `${calls[at] + 1}. ${label(plan.steps[calls[at]], plan)}${operationOf(steps[calls[at]])}`, [`const response = responses[${at}];`, ...lines]));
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
  '// Does `act` and returns the answer to each call in `wanted` that it makes: "POST https://example.com/api/rooms", and for',
  '// GraphQL the operation. A "*" stands for an id that is not known yet. Only calls that were sent after `act` began count,',
  '// and of equal calls the one that was sent first is the first.',
  'async function answersTo<T extends string[]>(page: Page, wanted: [...T], act: () => Promise<void>): Promise<{ [K in keyof T]: Response }> {',
  '  const sent: Request[] = [];',
  '  const answers = new Map<Request, Response>();',
  '  const onRequest = (request: Request) => { sent.push(request); };',
  '  const onResponse = (response: Response) => { answers.set(response.request(), response); };',
  "  page.on('request', onRequest).on('response', onResponse);",
  '  try {',
  '    await act();',
  '    const found: Request[] = [];',
  '    for (const call of wanted) {',
  '      const next = () => sent.find((request) => !found.includes(request) && isCall(request, call));',
  '      await expect.poll(() => answers.has(next()!), { message: `no answer to ${call}`, timeout: 10_000, intervals: [50] }).toBe(true);',
  '      found.push(next()!);',
  '    }',
  '    return found.map((request) => answers.get(request)) as { [K in keyof T]: Response };',
  '  } finally {',
  "    page.off('request', onRequest).off('response', onResponse);",
  '  }',
  '}',
  '',
  'function isCall(request: Request, call: string): boolean {',
  "  const [method, address = '', operation] = call.split(' ');",
  "  if (request.method() !== method || !['fetch', 'xhr'].includes(request.resourceType())) return false;",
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
  const checked = plan.calls.flat();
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
