// Pure: turns what was done on the page, and the calls it made, into one @playwright/test test that does the same in a
// real browser and checks the calls. The cookies, the headers and the bodies are the page's own work here.
import { actionNote, actionText } from './actions.ts';
import { ANSWERS_TO, ANSWER_DIALOGS, FILL_SECRET, KEEP_ANSWERS, SAME_NUMBER, WAIT_UNTIL, refusalHelper } from './browser-helpers.js';
import { isFrame, isOpen, planTest, timeOf } from './browser-plan.js';
import { operationOf } from './calls.ts';
import { cookieNote, escapeTemplate, label, requiredNames, runCommand, runFile, runIntro, stepRefs, tsMissing, tsUrl, tsVariables } from './codegen.ts';
import { isIdLike, safeDecode } from './correlate.ts';
import { FIELD_CHANGES, responseShapes, sharedShape } from './fields.ts';
import { CLOCK_SLACK_MS, endOf, originOf, startedAt } from './har.ts';
import { fieldCheck, neededValues, statusCheck, valueCheck } from './playwright.ts';
import { NEW_ID, RECORD_ID, ROW_S, SHOW_ROW, recordVariables, textWithIds, withRecords } from './records.ts';

export { isGraphql, isRead } from './browser-plan.js';

// The time limit of the test.
const START_S = 30;
const ACTION_S = 5;
const ADDRESS_OF_SIGN_IN = /^EMAIL(_\d+)?$/;

const NO_CLICKS = '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n';
const SIGNED_OUT = 'This browser test starts signed out. Record from the sign-in page.';
const LOOKS_ALIKE = '// Several elements looked like this one. Another run may find another one here.';

const UNSURE = '// This record was first seen after a write, but nothing says that the write made it. The test uses the same record again.';

const MIXED = '// Not checked: fields that only some of the answers have. The page sends several such calls, and nothing that stays the same tells them apart.';

const quote = (text) => JSON.stringify(text);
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
