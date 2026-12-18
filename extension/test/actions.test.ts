// What was done on the page (lib/actions.ts), and how it is saved with a recording. The recorder that runs in the
// page is tried in a real Chromium, in demo/tests/clicks.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { actionNote, actionText, addEvents, callsByAction, withVariables } from '../lib/actions.ts';
import { generateBash, generateTypeScript } from '../lib/codegen.ts';
import { GENERATORS, browserTest, chainOf, fileName, fromHar, toHar } from '../lib/recording.ts';
import type { Entry, RecordedAction, Recording } from '../lib/types.ts';
import { entriesIn, get, harEntry, itemAt, jwt, omitted, parse, recordOf, there } from './helpers.ts';

const SITE = 'http://localhost:3000';
const API = 'https://api.test';
const VERSION = '0.1.0';
const PASSWORD = 'demo-password';
const read = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8');
const HASHES = recordOf(parse(read('./script-hashes.json')), 'the recorded hashes');
const fixtureEntries = (name: string): Entry[] => entriesIn(read(`./fixtures/${name}`), name);

/** The time `seconds` after the first one of the hand-built entries. */
const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 14, 18, 0, 0, Math.round(seconds * 1000))).toISOString();
type More = Record<string, unknown>;
const event = <K extends string, M extends More>(kind: K, seconds: number, more: M) => ({ kind, at: at(seconds), page: `${SITE}/`, ...more });
const open = (seconds: number, page = `${SITE}/`, more: More = {}) => event('open', seconds, { page, ...more });
const click = (seconds: number, name: string, more: More = {}) => event('click', seconds, { element: { tag: 'button', name }, ref: `click:${name}`, ...more });
const fill = (seconds: number, name: string, value: unknown, more: More = {}) => event('fill', seconds, { element: { tag: 'input', name }, ref: `field:${name}`, field: name.toLowerCase(), value, ...more });
const password = (seconds: number, field: unknown = 'password') => event('fill', seconds, { element: { tag: 'input', name: 'Password' }, ref: 'field:Password', field, isPassword: true });
const kinds = (actions: RecordedAction[]): string[] => actions.map(({ kind }) => kind);

const recordingOf = (entries: Entry[], more: Partial<Recording> = {}): Recording => ({ entries, origins: [], untickedLinks: [], skipFields: [], refusals: { statuses: {}, openCalls: [] }, actions: [], isCleaned: false, ...more });
const save = (recording: Recording, options?: { redact?: boolean }) => toHar(recording, { version: VERSION, ...options });
const savedActions = (recording: Recording, options?: { redact?: boolean }): unknown => get(parse(save(recording, options).text), 'log', '_QADaddy', 'actions');
const named = (actions: RecordedAction[], entries: Entry[]): RecordedAction[] => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return withVariables(actions, steps, activeLinks);
};

// ---------- B1 and B2: from events to actions ----------

test('actions are in the order of their times, also when one arrives late', () => {
  const first = addEvents([], [open(1), click(5, 'Last')]);

  assert.deepEqual(addEvents(first, [click(3, 'Late')]).map(({ element }) => (element === null || element === undefined ? undefined : get(element, 'name'))), [undefined, 'Late', 'Last']);
  assert.equal(first.length, 2, 'the list that was given is not changed');
});

test('an event that is not one is dropped: the page could have written it', () => {
  const bad = [null, 5, { kind: 'click' }, click(1, 'x', { element: null }), fill(2, 'Name', 5), { ...open(3), at: 'soon' }, { ...open(3), kind: 'hover' }];

  assert.deepEqual(addEvents([], [...bad, click(4, 'Add')]).map(actionText), ['Click "Add"']);
  assert.equal(itemAt(withVariables(addEvents([], [password(1, null)]), [], []), 0).secret, 'QADADDY_PASSWORD');
});

test('a click into a field and typing in it are one action with the final value, at the time of the click', () => {
  const clicked = addEvents([], [click(1, 'x', { ref: 'field:Name', element: { tag: 'input', name: 'Name' } })]);
  assert.deepEqual(kinds(clicked), ['click'], 'it shows before anything is typed');

  const [typed, ...rest] = addEvents(clicked, [fill(2, 'Name', 'Lob'), click(2.5, 'x', { ref: 'field:Name' }), fill(3, 'Name', 'Lobby clock')]);

  assert.deepEqual(rest, []);
  assert.deepEqual([there(typed, 'the action').kind, there(typed, 'the action').value, there(typed, 'the action').at], ['fill', 'Lobby clock', at(1)]);
});

test('typing in one field, another and the first again are three actions', () => {
  assert.deepEqual(addEvents([], [fill(1, 'Name', 'a'), fill(2, 'Zone', 'b'), fill(3, 'Name', 'c')]).map(({ value }) => value), ['a', 'b', 'c']);
});

test('a page that a click loaded is not an opening of its own, and one without a click is', () => {
  const pages = (events: unknown[]): number => addEvents([], events).filter(({ kind }) => kind === 'open').length;

  assert.equal(pages([open(1), click(2, 'Rooms'), open(2.1, `${SITE}/rooms`)]), 1);
  assert.equal(pages([open(1), click(2, 'Sign out'), open(2.1, `${SITE}/`), open(2.3, `${SITE}/sign-in`)]), 1, 'a redirect by the page');
  assert.equal(pages([open(1), open(2, `${SITE}/rooms`)]), 2, 'an address that was typed');
  assert.equal(pages([open(1), click(2, 'Save'), open(60, `${SITE}/rooms`)]), 2, 'long after the click');
  assert.equal(pages([open(1), fill(2, 'Search', 'x'), open(2.1, `${SITE}/search?q=x`)]), 2, 'Enter in a form without a button: no click is there to repeat');
  assert.equal(pages([open(1), click(2, 'Rooms'), open(2.1, `${SITE}/rooms`), open(3, `${SITE}/`, { isBack: true })]), 2, 'the Back button of the browser');
});

// How long after a click a page can begin to load and still have been opened by it. To another address it is shorter, because most
// clicks that lead there are lost, and then the click before must not take their place.
const LED_BY_CLICK: [where: string, page: string, seconds: number, kinds: string[]][] = [
  ['at the same address 5 s after a click was opened by it', `${SITE}/rooms`, 5, ['click']],
  ['at the same address more than 5 s after a click is an opening of its own', `${SITE}/rooms`, 5.001, ['click', 'open']],
  ['at another address 0.5 s after a click was opened by it', 'https://pay.test/checkout', 0.5, ['click']],
  ['at another address more than 0.5 s after a click is an opening of its own', 'https://pay.test/checkout', 0.501, ['click', 'open']],
];
for (const [where, page, seconds, wanted] of LED_BY_CLICK) {
  test(`a page ${where}`, () => {
    assert.deepEqual(kinds(addEvents([], [click(2, 'Go'), open(2 + seconds, page)])), wanted);
  });
}

test('a question of the browser that came before any action belongs to none, and is dropped', () => {
  assert.deepEqual(addEvents([], [{ kind: 'dialog', type: 'alert', isAccepted: true, at: at(1) }]), []);
});

test('typing keeps the row of the field as it was at the click into it, before the typing changed the page', () => {
  const waysTo = (id: string) => [{ rows: [{ kind: 'li', in: 'text', id }] }];

  const [typed] = addEvents([], [click(1, 'x', { ref: 'field:Name', ways: waysTo('before-1234') }), fill(2, 'Name', 'Lobby', { ways: waysTo('after-1234') })]);

  assert.deepEqual(there(typed, 'the action').ways, waysTo('before-1234'));
});

// ---------- what a page can send: an event is only as good as the page it comes from ----------

// Ends a string, a template literal and a comment, also with the line breaks that are none to everybody.
const ODD_TEXT = 'leaked"\'`${leaked()}\\\n\r  leaked(); */ leaked();';
const NO_TEXT: unknown[] = [5, true, null, {}, [null], { toString: 1, valueOf: 1 }];
const ANSWERED = harEntry({ url: `${API}/rooms`, response: { id: 'room-4f9a2c7e11' }, second: 0 });
const SIGN_IN = harEntry({ method: 'POST', url: `${API}/login`, body: { password: 'correct-horse-battery' }, second: 9 });
const located = { locator: { by: 'role', role: 'button', name: 'Add' } };
const typedIn = { locator: { by: 'label', name: 'Name' } };

/** What becomes of the events of a page: the list as the panel shows it, the saved actions and the browser test. */
function madeOf(events: unknown[], entries: Entry[] = [ANSWERED, SIGN_IN]) {
  const actions = addEvents([], events);
  const recording = recordingOf(entries, { actions });
  const { text, run } = browserTest(recording);
  return { words: named(actions, entries).map((action, index, all) => `${actionText(action)}${actionNote(all, index)}`), name: fileName(recording), saved: savedActions(recording), text, run };
}

const SECRETS = ['QADADDY_PASSWORD', 'QADADDY_EMAIL_2', '', ODD_TEXT, ...NO_TEXT];

test('an event with a secret is refused, whatever the secret is: the recorder never sends one', () => {
  const events = [open(1), ...SECRETS.flatMap((secret) => [click(2, 'Bad', { secret }), fill(3, 'Bad', 'x', { secret }), open(60, `${SITE}/bad`, { secret })]), click(4, 'Add')];

  assert.deepEqual(addEvents([], events).map(actionText), [`Open ${SITE}/`, 'Click "Add"']);
});

test('no text of an event with a secret is in the browser test or in the command that runs it', () => {
  const bad = fill(2, 'Name', undefined, { ...typedIn, secret: ODD_TEXT });

  const { text, run } = madeOf([open(1), bad, click(4, 'Add', located)]);

  assert.doesNotMatch(text, /leaked/);
  assert.doesNotMatch(there(run, 'how to run it').command, /leaked/);
  assert.equal(text, madeOf([open(1), click(4, 'Add', located)]).text);
});

for (const part of ['dialogs', 'ways']) {
  for (const value of ['ab', ODD_TEXT, { length: 1 }, ...NO_TEXT, [5, 'a', {}]]) {
    test(`an event whose ${part} are ${JSON.stringify(value).slice(0, 12)} is an action without them, and the list, Save and the browser test go on`, () => {
      const asked = { kind: 'dialog', type: 'confirm', isAccepted: true, at: at(5) };
      const good = madeOf([open(1), click(4, 'Add', located), asked]);

      assert.deepEqual(madeOf([open(1), click(4, 'Add', { ...located, [part]: value }), asked]), good);
      assert.deepEqual(madeOf([open(1), click(4, 'Add', { ...located, [part]: value })]), madeOf([open(1), click(4, 'Add', located)]));
    });
  }
}

test('an event of a page that has no address is refused, and Save and the browser test go on', () => {
  const good = [open(1), click(4, 'Add', located)];
  const bad = ['', 'rooms', 'http://', ODD_TEXT].flatMap((page) => [open(0, page), click(2, 'Bad', { ...located, page })]);

  assert.deepEqual(madeOf([...bad, ...good]), madeOf(good));
  assert.deepEqual(madeOf([...bad, ...good], []), madeOf(good, []), 'without a call the file has its name from the page');
});

test('a method is text in the browser test: in what a step waits for, and in the comment on a call that is not checked', () => {
  const method = 'GET`${leaked()}`\nLEAKED()';
  const entries = [harEntry({ method, url: `${SITE}/api/rooms`, second: 2 }), harEntry({ method, url: `${SITE}/api/late`, second: 20 })];

  const { text } = browserTest(recordingOf(entries, { actions: addEvents([], [open(1), click(2, 'Add', located)]) }));

  assert.ok(text.includes('answersTo(calls, [`GET\\`\\${LEAKED()}\\`\nLEAKED() ${BASE_URL}/api/rooms`]'), text);
  assert.match(text, /\/\/ Not checked: GET`\$\{LEAKED\(\)\}` LEAKED\(\) \/api\/late\. /);
});

test('a password field whose name is no text gives the variable of a field without a name', () => {
  for (const field of NO_TEXT) assert.equal(itemAt(withVariables(addEvents([], [password(1, field)]), [], []), 0).secret, 'QADADDY_PASSWORD', JSON.stringify(field));
});

test('an opened page has no element, so one that is no element is not saved', () => {
  const good = [open(1), click(4, 'Add', located)];

  for (const element of [...NO_TEXT, ...NO_TEXT.flatMap((value) => [{ tag: 'a', name: value }, { tag: value, name: 'x' }])]) {
    assert.deepEqual(madeOf([open(1, undefined, { element }), click(4, 'Add', located)]), madeOf(good), JSON.stringify(element));
  }
});

/** The names that stand in a script as code, not in a string or a comment. Fails when it is no TypeScript. */
function codeOf(script: string): string {
  const { diagnostics } = ts.transpileModule(script, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest } });
  assert.deepEqual(there(diagnostics, 'the diagnostics').map(({ messageText }) => messageText), [], 'the script can be read');
  const names = (node: ts.Node): string[] => [...(ts.isIdentifier(node) ? [node.text] : []), ...node.getChildren().flatMap(names)];
  return names(ts.createSourceFile('clicks.spec.ts', script, ts.ScriptTarget.Latest, true)).join(' ');
}

const WITH_TEXT: Record<string, unknown[]> = {
  'the address of a page': [open(1, `${SITE}/${ODD_TEXT}?a=${ODD_TEXT}#${ODD_TEXT}`)],
  'the tag of an element': [click(2, '', { ...located, element: { tag: ODD_TEXT, name: '' } })],
  'the name of an element': [click(2, ODD_TEXT, located)],
  'the name of a frame': [event('frame', 2, { element: { tag: 'iframe', name: ODD_TEXT } })],
  'the tag of a frame': [event('frame', 2, { element: { tag: ODD_TEXT, name: '' } })],
  'typed text': [fill(2, 'Name', ODD_TEXT, typedIn)],
  'the name of a password field': [event('fill', 2, { element: { tag: 'input', name: 'P' }, field: `x${ODD_TEXT}`, isPassword: true, ...typedIn })],
  'the name of a field': [fill(2, 'Name', 'x', { ...typedIn, field: ODD_TEXT })],
  'a chosen value': [event('select', 2, { element: { tag: 'select', name: 'S' }, value: ODD_TEXT, ...typedIn })],
  'a list of chosen values': [event('select', 2, { element: { tag: 'select', name: 'S' }, value: 'a', values: [ODD_TEXT, 'b'], ...typedIn })],
  ...Object.fromEntries(['testid', 'role', 'label', 'placeholder', 'text', 'css'].map((by) => [`the name in a locator by ${by}`, [click(2, 'A', { locator: { by, name: ODD_TEXT, ...(by === 'role' ? { role: 'button' } : {}) } })]])),
  'the role in a locator': [click(2, 'A', { locator: { by: 'role', role: ODD_TEXT, name: 'A' } })],
  'the numbers of a locator': [click(2, 'A', { locator: { ...located.locator, nth: ODD_TEXT, of: ODD_TEXT } })],
  ...Object.fromEntries(['kind', 'in', 'id', 'isOwn', 'isShown'].map((key) => [`"${key}" of a row`, [click(2, 'A', { ...located, ways: [{ rows: [{ kind: 'li', in: 'text', id: 'room-4f9a2c7e11', [key]: ODD_TEXT }] }] })]])),
  'the locator in a row': [click(2, 'A', { ...located, ways: [{ rows: [{ kind: 'li', in: 'text', id: 'room-4f9a2c7e11' }], locator: { by: 'text', name: ODD_TEXT } }] })],
  ...Object.fromEntries(['ref', 'leftAt', 'isHost', 'isBack', 'isPassword', 'row', 'dialogs', 'ways', 'values'].map((key) => [`"${key}" of an event`, [click(2, 'A', { ...located, [key]: ODD_TEXT }), fill(3, 'B', 'x', { ...typedIn, [key]: ODD_TEXT })]])),
};
for (const [what, events] of Object.entries(WITH_TEXT)) {
  test(`${what} is never code in the browser test nor a part of its command, whatever the page writes there`, () => {
    const { text, run } = madeOf([open(1), ...events, click(4, 'Add', located)]);

    assert.doesNotMatch(codeOf(text), /leaked/);
    assert.doesNotMatch(run?.command ?? '', /leaked/); // there is no test when no locator is left
  });
}

// ---------- B3: what could not be recorded ----------

test('a click that left for another address: the new page is an opening with a note, until the click arrives', () => {
  const actions = addEvents([], [open(1), open(3, 'https://pay.test/checkout')]);
  assert.deepEqual(kinds(actions), ['open', 'open']);
  assert.equal(actionNote(actions, 0), '');
  assert.equal(actionNote(actions, 1), 'This page has another address than the one before. If a click led here, it could not be read. Go back to the first address and it is added.');

  const back = addEvents(actions, [click(2.99, 'Pay'), open(9, `${SITE}/`, { isBack: true })]);

  assert.deepEqual(kinds(back), ['open', 'click', 'open']);
  assert.equal(get(itemAt(back, 1), 'element', 'name'), 'Pay');
  assert.equal(actionNote(back, 2), '', 'the click is there, so nothing is missing');
});

test('another click shortly before does not hide that the click to another address is missing', () => {
  const agree = event('check', 2, { element: { tag: 'input', name: 'I agree' }, ref: 'c', field: '' });
  const actions = addEvents([], [open(1), agree, open(3, 'https://pay.test/checkout')]);

  assert.deepEqual(kinds(actions), ['open', 'check', 'open']);
  assert.match(actionNote(actions, 2), /^This page has another address/);
  assert.deepEqual(kinds(addEvents(actions, [click(2.99, 'Pay')])), ['open', 'check', 'click']);
});

test('a page opened by hand ends what a click can have loaded', () => {
  const actions = addEvents([], [open(1), click(2, 'Save'), open(9, `${SITE}/typed`), open(9.5, `${SITE}/again`)]);

  assert.deepEqual(kinds(actions), ['open', 'click', 'open', 'open']);
});

test('a late click lands at its right place with two pages in between', () => {
  const actions = addEvents([], [open(1), open(3, 'https://pay.test/a'), open(20, 'https://bank.test/b')]);

  const back = addEvents(actions, [click(2.99, 'Pay'), open(30, `${SITE}/`, { isBack: true })]);

  assert.deepEqual(back.map(({ kind, page }) => `${kind} ${new URL(page).host}`), ['open localhost:3000', 'click localhost:3000', 'open bank.test', 'open localhost:3000']);
});

test('a frame and a closed shadow root are said in words', () => {
  const actions = addEvents([], [open(1), event('frame', 2, { element: { tag: 'iframe', name: 'Payment' }, ref: 'f' }), click(3, '', { element: { tag: 'color-box', name: '' }, isHost: true })]);

  assert.equal(actionText(itemAt(actions, 1)), 'Not recorded: what you did in the embedded frame "Payment"');
  assert.equal(actionText(itemAt(actions, 2)), 'Click <color-box>');
  assert.equal(actionNote(actions, 2), 'The page hides what is inside this element, so the click is noted on the whole element.');
});

// ---------- B4: secrets in what was typed ----------

test('a password field gives the name of a variable, made from the name of the field as the scripts make it', () => {
  const nameFor = (field: unknown) => itemAt(withVariables(addEvents([], [password(1, field)]), [], []), 0).secret;

  assert.deepEqual(['password', 'newPassword', 'user[password]', 'pw', ''].map(nameFor), ['QADADDY_PASSWORD', 'QADADDY_NEW_PASSWORD', 'QADADDY_PASSWORD', 'QADADDY_PW', 'QADADDY_PASSWORD']);
});

test('typed text that a request sends as a secret becomes the variable of that secret, and the address of a sign-in QADADDY_EMAIL', () => {
  const entries = [harEntry({ method: 'POST', url: `${API}/login`, headers: { 'X-Api-Key': 'key-5f5f5f5f5f' }, body: { email: 'ann@example.com', password: 'hunter22', label: 'Desk' }, second: 9 })];
  const actions = named(addEvents([], [fill(1, 'Address', 'ann@example.com'), fill(2, 'Shown', 'hunter22'), fill(3, 'Code', 'key-5f5f5f5f5f'), fill(4, 'Label', 'Desk')]), entries);

  assert.deepEqual(actions.map(({ secret, value }) => secret ?? `text ${value}`), ['QADADDY_EMAIL', 'QADADDY_PASSWORD', 'QADADDY_X_API_KEY', 'text Desk']);
  assert.doesNotMatch(JSON.stringify(actions), /ann@example|hunter22|key-5f/);
});

test('a field with a secret name stays a variable when the request that sent it is removed', () => {
  const [action] = named(addEvents([], [fill(1, 'Token', 'abc123def456', { field: 'apiToken' })]), []);

  assert.equal(there(action, 'the action').secret, 'QADADDY_API_TOKEN');
  assert.equal(there(action, 'the action').value, undefined);
});

test('what an action says: text in quotes, a variable by its name, and long text cut', () => {
  const say = (more: { kind?: 'fill' | 'select' | 'check' | 'uncheck'; value?: string; secret?: string }) => actionText({ kind: 'fill', at: at(1), page: `${SITE}/`, element: { tag: 'input', name: 'Name' }, ...more });

  assert.equal(actionText(open(1, `${SITE}/sign-in`)), `Open ${SITE}/sign-in`);
  assert.equal(actionText(click(1, 'Create room')), 'Click "Create room"');
  assert.equal(actionText(click(1, '', { element: { tag: 'a', name: '' } })), 'Click <a>');
  assert.equal(say({ value: 'Lobby clock' }), 'Type "Lobby clock" in "Name"');
  assert.equal(say({ value: '' }), 'Empty "Name"');
  assert.equal(say({ secret: 'QADADDY_PASSWORD' }), 'Type the value of QADADDY_PASSWORD in "Name"');
  assert.equal(say({ kind: 'select', value: 'Video' }), 'Choose "Video" in "Name"');
  assert.equal(say({ kind: 'check' }), 'Tick "Name"');
  assert.equal(say({ kind: 'uncheck' }), 'Untick "Name"');
  assert.equal(say({ value: 'x'.repeat(200) }), `Type "${'x'.repeat(60)}…" in "Name"`);
});

// ---------- which click made which call ----------

test('a call belongs to the last action before it, with 2 ms of slack between the two clocks', () => {
  const entries = [0.5, 2, 3.998, 4.5, 9].map((seconds) => ({ ...harEntry({ url: API }), startedDateTime: at(seconds) }));
  const actions = addEvents([], [open(1), click(4, 'Create'), click(5, 'Nothing'), click(8, 'Add')]);

  assert.deepEqual(callsByAction(actions, entries), { before: [0], byAction: [[1], [2, 3], [], [4]] });
  assert.deepEqual(callsByAction([], entries), { before: [0, 1, 2, 3, 4], byAction: [] });
});

// ---------- B9: the actions in the file ----------

const CHAIN = addEvents([], [
  open(0, `${SITE}/sign-in`), password(1), click(2, 'Sign in'), fill(3, 'Name', 'Lobby clock'),
  event('select', 4, { element: { tag: 'select', name: 'Type' }, ref: 's', field: 'type', value: 'Clock' }),
  event('check', 5, { element: { tag: 'input', name: 'Use this key' }, ref: 'c', field: '' }), click(6, '', { element: { tag: 'my-box', name: '' }, isHost: true }),
  event('frame', 7, { element: { tag: 'iframe', name: 'Map' }, ref: 'f' }),
  open(8, 'https://pay.test/', { isBack: true }),
]);
const CSRF = fixtureEntries('demo-csrf-chain.har.json');

test('actions are saved field by field and come back, and the file is the same when it is saved again', () => {
  for (const redact of [true, false]) {
    const recording = recordingOf(CSRF, { actions: CHAIN });
    const { text } = save(recording, { redact });
    const opened = fromHar(text);

    assert.equal(opened.actions.length, CHAIN.length);
    assert.deepEqual(opened.actions.slice(0, 3), [
      { at: at(0), page: `${SITE}/sign-in`, kind: 'open' },
      { at: at(1), page: `${SITE}/`, kind: 'fill', element: { tag: 'input', name: 'Password' }, secret: 'QADADDY_PASSWORD' },
      { at: at(2), page: `${SITE}/`, kind: 'click', element: { tag: 'button', name: 'Sign in' } },
    ]);
    const { steps, activeLinks } = chainOf(recording);
    assert.deepEqual(opened.actions.map(actionText), withVariables(CHAIN, steps, activeLinks).map(actionText));
    assert.deepEqual(opened.actions.map((_, index) => actionNote(opened.actions, index)), CHAIN.map((_, index) => actionNote(CHAIN, index)));
    assert.equal(save(opened, { redact }).text, text);
  }
});

test('a recording without actions gives the file it gave before, and such a file opens', () => {
  const { text } = save(recordingOf(CSRF));

  assert.equal(Object.hasOwn(recordOf(get(parse(text), 'log', '_QADaddy'), 'the field of QADaddy'), 'actions'), false);
  assert.deepEqual(fromHar(text).actions, []);
  assert.equal(save(omitted(recordingOf(CSRF), 'refusals', 'actions')).text, text);
});

test('a recording of clicks without a call can be saved too, under the address of its page', () => {
  const recording = recordingOf([], { actions: addEvents([], [open(1), click(2, 'Menu')]) });

  assert.equal(fileName(recording), 'localhost-3000.har.json');
  assert.equal(fileName(recordingOf([], { actions: addEvents([], [open(1, 'about:blank')]) })), 'recording.har.json');
  assert.deepEqual(kinds(fromHar(save(recording).text).actions), ['open', 'click']);
});

test('an action that is not one is left out, and the file still opens', () => {
  const good = { at: at(1), page: `${SITE}/`, kind: 'click', element: { tag: 'button', name: 'Add' } };
  const bad = [
    null, 'click', { kind: 'click' }, { ...good, kind: 'hover' }, { ...good, at: 'soon' }, { ...good, page: 5 }, { ...good, element: undefined }, { ...good, element: { tag: 'a' } },
    { ...good, kind: 'fill' }, { ...good, kind: 'fill', secret: 'X; process.exit()' }, { ...good, kind: 'select', value: 5 },
  ];
  const openWith = (actions: unknown) => fromHar(JSON.stringify({ log: { entries: CSRF, _QADaddy: { version: 1, actions } } })).actions;

  assert.deepEqual(openWith([...bad, { ...good, more: 'x' }]), [good]);
  assert.deepEqual(openWith('x'), []);
});

// What a file can hold and neither the recorder nor Save writes. The other actions of the file stay.
const ODD_IN_FILE: Record<string, Record<string, unknown>> = {
  'an action whose page is no address': { page: 'rooms' },
  'an opening whose page is no address': { kind: 'open', page: 'http://' },
  'an action whose secret is an object without a text form': { kind: 'fill', secret: { toString: 1, valueOf: 1 } },
  'an action whose secret is a list': { kind: 'fill', secret: ['PASSWORD'] },
  'a choice that has a secret and no value': { kind: 'select', secret: 'PASSWORD' },
};
for (const [what, odd] of Object.entries(ODD_IN_FILE)) {
  test(`${what} is left out, and the file opens and gives its browser test`, () => {
    const good = [{ at: at(1), page: `${SITE}/`, kind: 'open' }, { at: at(3), page: `${SITE}/`, kind: 'click', element: { tag: 'button', name: 'Add' }, locator: { by: 'text', name: 'Add' } }];
    const bad = { ...good[1], at: at(2), ...odd };
    const opened = (actions: unknown[]) => fromHar(JSON.stringify({ log: { entries: CSRF, _QADaddy: { version: 1, actions } } }));

    const recording = opened([good[0], bad, good[1]]);

    assert.deepEqual(recording.actions, good);
    assert.equal(browserTest(recording).text, browserTest(opened(good)).text);
    assert.match(browserTest(recording).text, /repeats the recorded clicks/);
  });
}

test('an element that a file gives to an opening stays in the file', () => {
  const actions = [{ at: at(1), page: `${SITE}/`, kind: 'open', element: { tag: 'a', name: 'Rooms' } }];

  assert.deepEqual(fromHar(JSON.stringify({ log: { entries: CSRF, _QADaddy: { version: 1, actions } } })).actions, actions);
});

test('a typed secret without a value, and a choice with a value and a secret, stay when a file is opened', () => {
  const element = { tag: 'input', name: 'N' };
  const actionsWith = (secret: string) => [{ at: at(1), page: `${SITE}/`, kind: 'fill', element, secret }, { at: at(2), page: `${SITE}/`, kind: 'select', element, value: 'a', secret }];

  const { actions } = fromHar(JSON.stringify({ log: { entries: CSRF, _QADaddy: { version: 1, actions: actionsWith('PASSWORD') } } }));

  assert.deepEqual(actions, actionsWith('QADADDY_PASSWORD'));
});

// ---------- B4: the saved file ----------

test('with Redact secrets on, no secret is in the saved actions: typed, in an address, or in the text of a button', () => {
  const token = jwt({ sub: 'ann' });
  const entries = [
    harEntry({ method: 'POST', url: `${API}/login`, body: { password: 'correct-horse-battery' }, response: { token: 'tok-99aa88bb77cc' }, second: 3 }),
    harEntry({ url: `${API}/me`, headers: { Authorization: 'Bearer tok-99aa88bb77cc' }, second: 4 }),
  ];
  const actions = addEvents([], [
    open(0, `${SITE}/reset?token=reset-12ab34cd&tab=2#access_token=${token}`), fill(1, 'Note', 'my tok-99aa88bb77cc here'),
    click(2, 'Copy tok-99aa88bb77cc'), click(2.5, 'Password: correct-horse-battery'),
  ]);
  const recording = recordingOf(entries, { actions });
  const { text, removed } = save(recording);

  for (const secret of ['reset-12ab34cd', token, 'tok-99aa88bb77cc', 'correct-horse-battery']) assert.equal(text.includes(secret), false, secret);
  assert.equal(removed, 4);
  const [opened, note] = fromHar(text).actions;
  assert.match(there(opened, 'the opening').page, /^http:\/\/localhost:3000\/reset\?token=[^&]+&tab=2#access_token=/);
  const standIn = there(there(itemAt(fromHar(text).entries, 1).request.headers, 'its headers').find(({ name }) => name === 'Authorization'), 'its Authorization header').value.replace('Bearer ', '');
  assert.equal(there(note, 'the note').value, `my ${standIn} here`, 'one secret has one stand-in in the whole file');

  assert.match(save(recording, { redact: false }).text, /my tok-99aa88bb77cc here/);
});

test('a secret that was only typed, and sent by no request in the list, is taken out wherever the actions repeat it', () => {
  const actions = addEvents([], [
    fill(1, 'Token', 'private-api-key-82ab56cd', { field: 'apiToken' }), click(2, 'Copy private-api-key-82ab56cd'), fill(3, 'Note', 'use private-api-key-82ab56cd'),
    open(20, `${SITE}/keys/private-api-key-82ab56cd`), fill(21, 'Address', 'ann@example.com', { ref: 'a' }),
  ]);
  const { text, removed } = save(recordingOf([], { actions }));

  assert.doesNotMatch(text, /82ab56cd/);
  assert.equal(removed, 1);
  assert.match(text, /ann@example\.com/, 'what is no secret stays');
  assert.match(save(recordingOf([], { actions }), { redact: false }).text, /Copy private-api-key-82ab56cd/);
});

test('the address of a sign-in is a variable, not a secret: it stays elsewhere in the file', () => {
  const entries = [harEntry({ method: 'POST', url: `${API}/login`, body: { email: 'ann@example.com', password: 'hunter22' }, second: 9 })];
  const { text } = save(recordingOf(entries, { actions: addEvents([], [fill(1, 'Email', 'ann@example.com'), click(2, 'Signed in as ann@example.com')]) }));

  assert.match(text, /"secret": "EMAIL"/);
  assert.match(text, /Signed in as ann@example\.com/);
});

test('the password of the recording is not in the actions of a file, with the secrets kept too', () => {
  for (const redact of [true, false]) assert.doesNotMatch(JSON.stringify(savedActions(recordingOf(CSRF, { actions: CHAIN }), { redact })), new RegExp(PASSWORD));
});

// ---------- B11: the three scripts do not change ----------

for (const [fixture, hashes] of Object.entries(HASHES)) {
  test(`${fixture}: the three scripts are the same byte for byte with and without actions, also after saving`, () => {
    const entries = fixtureEntries(fixture);
    const [without, withActions] = [recordingOf(entries), recordingOf(entries, { actions: CHAIN })];
    const scripts = (recording: Recording, options?: { redact?: boolean }): string[] => Object.values(GENERATORS).map((generate) => generate(chainOf(recording).steps, chainOf(recording).activeLinks, options));
    const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

    for (const redact of [true, false]) assert.deepEqual(scripts(withActions, { redact }), scripts(without, { redact }));
    assert.deepEqual(scripts(fromHar(save(withActions).text)), scripts(without));
    const { steps, links } = chainOf(withActions);
    assert.equal(sha256(generateTypeScript(steps, links)), get(hashes, 'typescript', 'redacted'));
    assert.equal(sha256(generateBash(steps, links, { redact: false })), get(hashes, 'bash', 'kept'));
    assert.equal(save(withActions).isSameScript, true);
  });
}
