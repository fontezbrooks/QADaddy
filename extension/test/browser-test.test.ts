// The browser test (lib/browser-test.ts) as text, and how locators are saved. demo/tests/browser.spec.mjs records on the
// demo site, runs the written test with the real Playwright and checks its types.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addEvents } from '../lib/actions.ts';
import { browserTest, chainOf, fromHar, toHar } from '../lib/recording.ts';
import type { Entry, Recording } from '../lib/types.ts';
import { get, harEntry, itemAt, listOf as listIn, parse, recordOf, text, there } from './helpers.ts';

const SITE = 'http://localhost:3000';
const API = 'https://api.test';
const VERSION = '0.1.0';
const ID = 'e2fe888e-b0ad-48c1-b6a4-d3d28369bea6';
const OTHER_ID = '0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab';
const SIGNED_OUT = 'This browser test starts signed out. Record from the sign-in page.';

/** The time `seconds` after the start of the recording. */
const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 14, 18, 0, 0, Math.round(seconds * 1000))).toISOString();
const role = (name: string, kind = 'button') => ({ by: 'role', role: kind, name });
type More = Record<string, unknown>;
const event = <K extends string, M extends More>(kind: K, seconds: number, more: M) => ({ kind, at: at(seconds), page: `${SITE}/`, ...more });
const open = (seconds: number, page = `${SITE}/`, more: More = {}) => event('open', seconds, { page, ...more });
const click = (seconds: number, name: string, more: More = {}) => event('click', seconds, { element: { tag: 'button', name }, ref: `click:${name}`, locator: role(name), ...more });
const fill = (seconds: number, name: string, value: unknown, more: More = {}) => event('fill', seconds, { element: { tag: 'input', name }, ref: `field:${name}`, field: name.toLowerCase(), value, locator: role(name, 'textbox'), ...more });
const password = (seconds: number) => event('fill', seconds, { element: { tag: 'input', name: 'Password' }, ref: 'field:Password', field: 'password', isPassword: true, locator: { by: 'label', name: 'Password' } });
/** A call to the site `seconds` after the start. */
const call = (seconds: number, method: string, path: string, more: Omit<Parameters<typeof harEntry>[0], 'method' | 'url'> = {}): Entry => ({ ...harEntry({ method, url: `${SITE}${path}`, ...more }), startedDateTime: at(seconds) });

const recordingOf = (entries: Entry[], events: unknown[], more: Partial<Recording> = {}): Recording => ({ entries, origins: [], untickedLinks: [], skipFields: [], isCleaned: false, refusals: { statuses: {}, openCalls: [] }, actions: addEvents([], events), ...more });
const textOf = (entries: Entry[], events: unknown[], options?: { redact?: boolean }): string => browserTest(recordingOf(entries, events), options).text;
/** The calls each step of a test waits for, as { title of the step: [call] }. */
const waits = (text: string) => Object.fromEntries(text.split('test.step(').slice(1).map((part) => [
  String(parse(part.slice(0, part.indexOf(', async')))),
  [...part.matchAll(/`([A-Z]+ \$\{BASE_URL[^`]*)`/g)].map(([, wanted]) => there(wanted, 'the call').replace(/\$\{BASE_URL(_\d)?\}/, '')),
]));
const refresh = (seconds: number): Entry => call(seconds, 'GET', '/api/rooms', { response: { data: [{ id: ID, name: 'Boardroom' }] } });
const room = { data: { id: ID, name: 'Boardroom' } };

// ---------- the file ----------

test('an action is a step with its locator, and the call it made is awaited and checked', () => {
  const text = textOf([call(5, 'POST', '/api/rooms', { status: 201, response: room }), call(9, 'DELETE', `/api/rooms/${ID}`)], [open(1), fill(2, 'Name', 'Boardroom'), click(4.9, 'Create room'), click(8.9, 'Delete room')]);

  assert.deepEqual(text.match(/from '.*'/g), ["from '@playwright/test'"]);
  assert.ok(text.includes([
    '  await test.step("Open http://localhost:3000/", async () => {',
    '    newPage(calls);',
    '    await page.goto(`${BASE_URL}/`);',
    '  });',
    '',
    '  await test.step("Type \\"Boardroom\\" in \\"Name\\"", async () => {',
    '    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Boardroom");',
    '  });',
    '',
    '  const rooms1 = await test.step("Click \\"Create room\\"", async () => {',
    '    const [response] = await answersTo(calls, [{ call: `POST ${BASE_URL}/api/rooms`, isNeeded: true }], async () => {',
    '      await page.getByRole("button", { name: "Create room", exact: true }).click();',
    '    });',
    '    expect(response.status(), await refusal(response)).toBe(201);',
    '    const body = await bodyOf(response);',
    '    expect(body?.data?.id ?? "", "data.id, which a later step needs").not.toBe("");',
    '    expect(fieldChanges([body], {"data":{"id":"string","name":"string"}}, ""), "fields that changed since the recording").toEqual([]);',
    '    return body;',
    '  });',
  ].join('\n')), text);
  assert.ok(text.includes('answersTo(calls, [`DELETE ${BASE_URL}/api/rooms/${rooms1.data.id}`]'), text);
  assert.equal(text.includes(ID), false, 'no id of the recording');
});

test('each kind of locator and of action is written as Playwright has it', () => {
  const one = (action: unknown) => there(/\n {4}await (page\..*);\n/.exec(itemAt(textOf([], [open(1), action]).split('test.step('), 2)), 'the action')[1];
  const by = (locator: unknown) => one(click(2, 'x', { locator }));

  assert.equal(by({ by: 'testid', name: 'save-room' }), 'page.getByTestId("save-room").click()');
  assert.equal(by({ by: 'role', role: 'link', name: 'Say "hi"' }), 'page.getByRole("link", { name: "Say \\"hi\\"", exact: true }).click()');
  assert.equal(by({ by: 'label', name: 'Password' }), 'page.getByLabel("Password", { exact: true }).click()');
  assert.equal(by({ by: 'placeholder', name: 'Search' }), 'page.getByPlaceholder("Search", { exact: true }).click()');
  assert.equal(by({ by: 'text', name: 'Settings' }), 'page.getByText("Settings", { exact: true }).click()');
  assert.equal(by({ by: 'css', name: '#nav > a' }), 'page.locator("#nav > a").click()');
  const news = { element: { tag: 'input', name: 'News' }, locator: role('News', 'checkbox') };
  assert.equal(one(event('check', 2, news)), 'page.getByRole("checkbox", { name: "News", exact: true }).check()');
  assert.equal(one(event('uncheck', 2, news)), 'page.getByRole("checkbox", { name: "News", exact: true }).uncheck()');
  const choose = (more: More) => one(event('select', 2, { element: { tag: 'select', name: 'Days' }, locator: { by: 'testid', name: 'days' }, ...more }));
  assert.equal(choose({ value: 'Mon, early' }), 'page.getByTestId("days").selectOption({ label: "Mon, early" })');
  assert.equal(choose({ value: 'Mon, early, Tue', values: ['Mon, early', 'Tue'] }), 'page.getByTestId("days").selectOption([{ label: "Mon, early" }, { label: "Tue" }])');
  assert.equal(choose({ value: '', values: [] }), 'page.getByTestId("days").selectOption([])');
  assert.equal(one(fill(2, 'Name', '')), 'page.getByRole("textbox", { name: "Name", exact: true }).fill("")');
});

test('an element that looked like others is taken by its number, and a comment says that another run may find another one', () => {
  const text = textOf([], [open(1), click(2, 'Add', { locator: { ...role('Add'), nth: 1 } })]);

  assert.ok(text.includes('    // Several elements looked like this one. Another run may find another one here.\n    await page.getByRole("button", { name: "Add", exact: true }).nth(1).click();\n'), text);
});

test('the run command names the file, the browser it needs and the variables', () => {
  const { text, run } = browserTest(recordingOf([], [open(1), password(2), click(3, 'Sign in')]));

  assert.deepEqual(run, {
    file: 'clicks.spec.ts',
    intro: 'Save as clicks.spec.ts in the test folder of your project and run with @playwright/test 1.50 or newer and its Chromium (npx playwright install chromium):',
    command: "PASSWORD='...' npx playwright test clicks.spec.ts",
  });
  assert.ok(text.includes(`// ${run.intro}  ${run.command}\n`));
  assert.match(text, /\/\/ A Playwright trace holds all this test types, sends and receives, the password too/);
});

test('typing that goes on in one field is found by the name the field had at first', () => {
  const search = (seconds: number, value: unknown, name: string) => fill(seconds, 'Search', value, { locator: role(name, 'textbox') });
  const events = [open(1), click(2, 'x', { ref: 'field:Search', locator: role('Search', 'textbox') }), search(3, 'a', 'Search'), click(4, 'x', { ref: 'field:Search', locator: role('Search, 2 found', 'textbox') }), search(5, 'ab', 'Search, 2 found')];
  const text = textOf([], events);

  assert.ok(text.includes('await page.getByRole("textbox", { name: "Search", exact: true }).fill("ab");'), text);
  assert.doesNotMatch(text, /2 found/);
});

// ---------- B7: which calls are checked ----------

test('a write is always checked, and the reads that the page makes again around it are not', () => {
  const text = textOf([call(1.2, 'GET', '/api/csrf'), refresh(1.3), call(5, 'GET', '/api/csrf'), call(5.1, 'POST', '/api/rooms'), refresh(5.2), refresh(5.3)], [open(1), click(4.9, 'Create')]);

  assert.deepEqual(waits(text)['Click "Create"'], ['POST /api/rooms']);
});

test('without a write, the reads that started within a second are checked', () => {
  const text = textOf([call(1.1, 'GET', '/api/me'), call(5.9, 'GET', '/api/a'), call(6.2, 'GET', '/api/late'), call(40, 'HEAD', '/api/poll')], [open(1), click(4.95, 'Menu')]);

  assert.deepEqual(waits(text), { [`Open ${SITE}/`]: ['GET /api/me'], 'Click "Menu"': ['GET /api/a'] });
});

test('a read that the page sends as soon as it has another answer is checked, however late, and one that comes a moment after is not', () => {
  const slow = (seconds: number, path: string, time: number): Entry => ({ ...call(seconds, 'GET', path), time });
  const text = textOf([slow(5, '/api/me', 1_500), slow(6.55, '/api/teams', 300), slow(6.9, '/api/team', 300), slow(7.6, '/api/more', 100)], [open(1), click(4.9, 'Menu')]);

  assert.deepEqual(waits(text)['Click "Menu"'], ['GET /api/me', 'GET /api/teams', 'GET /api/team']);
  assert.match(text, /Not checked: 1 of the 4 recorded calls\. 1 read that began late\./);
});

test('a read is checked when a later address needs an id from its answer, also next to a write', () => {
  const text = textOf([call(5, 'POST', '/api/rooms', { status: 204, response: '' }), refresh(9), call(19, 'DELETE', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Create'), click(18.9, 'Delete')]);

  assert.deepEqual(waits(text)['Click "Create"'], ['POST /api/rooms', 'GET /api/rooms']);
  assert.deepEqual(waits(text)['Click "Delete"'], ['DELETE /api/rooms/${rooms2.data[0].id}']);
});

test('a write that began long after its action is not awaited, and a comment says so: the page may have made it by itself', () => {
  const text = textOf([call(5, 'POST', '/api/rooms'), call(12, 'POST', `/api/lists/${ID}`), call(13.2, 'GET', '/api/late')], [open(1), click(4.9, 'Create')]);

  assert.deepEqual(waits(text)['Click "Create"'], ['POST /api/rooms']);
  assert.match(text, /\/\/ Not checked: POST \/api\/lists\/\*\. It began 7 s after this action, so the page may have made it by itself\.\n/);
  assert.equal(text.includes(ID), false);
  assert.doesNotMatch(text, /api\/late/, 'a read of that kind is noise, as before');
});

test('a call with an address that cannot be decoded is named as it is', () => {
  const text = textOf([call(5, 'POST', '/api/rooms'), call(12, 'POST', '/api/100%/%FF')], [open(1), click(4.9, 'Create')]);

  assert.match(text, /\/\/ Not checked: POST \/api\/100%\/%FF\. It began/);
});

test('a write that follows on another call of the action is awaited, however long that one took', () => {
  const slow = { ...call(5, 'GET', '/api/csrf'), time: 6_000 };
  const text = textOf([slow, call(11.5, 'POST', '/api/rooms')], [open(1), click(4.9, 'Create')]);

  assert.deepEqual(waits(text)['Click "Create"'], ['GET /api/csrf', 'POST /api/rooms']);
  assert.match(text, /GET \$\{BASE_URL\}\/api\/csrf`, seconds: 12 \}/, 'a slow answer gets more time');
});

test('a write while typing, or shortly after the field was left, belongs to the typing', () => {
  const text = textOf([call(8, 'POST', '/api/draft')], [open(1), fill(2, 'Text', 'long', { leftAt: at(7.5) })]);

  assert.deepEqual(waits(text)['Type "long" in "Text"'], ['POST /api/draft']);
});

test('a call that the page repeats by itself is not awaited, also when it fell together with a click', () => {
  const poll = (seconds: number): Entry => call(seconds, 'POST', '/api/poll');
  const text = textOf([poll(6), poll(11), poll(16), call(16.1, 'POST', '/api/rooms')], [open(1), click(15.9, 'Create')]);

  assert.deepEqual(waits(text)['Click "Create"'], ['POST /api/rooms']);
  assert.match(text, /\/\/ Not checked: POST \/api\/poll\. The page repeats it by itself\.\n/);
});

test('a call that one page repeats by itself is still awaited after a click on another page', () => {
  const save = (seconds: number): Entry => call(seconds, 'POST', '/api/save');
  const away = { page: `${SITE}/review` };
  const text = textOf([save(6), save(11), save(30)], [open(1), click(14, 'Review'), click(29.9, 'Save', away)]);

  assert.deepEqual(waits(text)['Click "Save"'], ['POST /api/save']);
});

// The sign-in counts to the page before it, so what the next page repeats then is known of that page only.
const signedIn = (more: Entry[], events: Record<string, unknown>[]): string => textOf([call(3, 'POST', '/api/sign-in'), ...more], [open(1), click(2.9, 'Sign in'), ...events.map((one) => ({ ...one, page: `${SITE}/home` }))]);
const unread = (seconds: number, time = 5): Entry => ({ ...call(seconds, 'GET', '/api/unread'), time });
const TIMERS: Record<string, [before: Entry[], seconds: number, after: Entry[]]> = {
  'from the page before on': [[unread(13.3), unread(23.3)], 33.27, [unread(33.3)]],
  'anew on the next page, and the click came one period after it was loaded': [[unread(5), unread(15), unread(18)], 27.97, [unread(28)]],
  'after each answer, and the answers take longer or shorter': [[unread(4, 100), unread(14.1, 900), unread(25, 1_800)], 36.77, [unread(36.8)]],
};
for (const [name, [before, seconds, after]] of Object.entries(TIMERS)) {
  test(`a read by a timer that runs ${name}, is not awaited when it fell together with a click on another page`, () => {
    const text = signedIn([...before, call(seconds + 0.01, 'GET', '/api/menu'), ...after], [click(seconds, 'Menu')]);

    assert.deepEqual(waits(text)['Click "Menu"'], ['GET /api/menu']);
    assert.match(text, /repeated by the page/);
  });
}

test('a timer is known too when a click came between each two of its calls, so that every page saw one of them', () => {
  const to = (seconds: number, name: string) => ({ ...click(seconds, name), page: `${SITE}/${name}` });
  const text = textOf([unread(5), unread(15), unread(25), unread(35)], [open(1), to(4.97, 'a'), to(8, 'b'), to(18, 'c'), to(34.97, 'd')]);

  assert.deepEqual([waits(text)['Click "a"'], waits(text)['Click "d"']], [[], []]);
});

test('a call that only clicks make is awaited, also when they came at equal distances, and so is one that came once more by itself on the next page', () => {
  const list = (seconds: number): Entry => call(seconds, 'GET', '/api/lists');
  const clicked = signedIn([list(10), list(20), list(30)], [click(9.97, 'A'), click(19.97, 'B'), click(29.97, 'C')]);
  const again = textOf([list(10), list(22)], [open(1), click(9.97, 'A'), { ...click(19.97, 'B'), page: `${SITE}/next` }]);

  assert.deepEqual(['A', 'B', 'C'].map((name) => waits(clicked)[`Click "${name}"`]), [['GET /api/lists'], ['GET /api/lists'], ['GET /api/lists']]);
  assert.deepEqual(waits(again), { [`Open ${SITE}/`]: [], 'Click "A"': ['GET /api/lists'], 'Click "B"': [] });
});

test('the parts of a list that came while it was scrolled do not make a timer of the part that a click on another page reads', () => {
  const part = (seconds: number, from: unknown): Entry => call(seconds, 'GET', `/api/records?from=${from}`);
  const text = signedIn([part(5.2, 0), part(6.5, 20), part(7.9, 40), part(7.902, 60), part(9.6, 80), part(9.602, 100)], [click(9.57, 'Next')]);

  assert.deepEqual(waits(text)['Click "Next"'], ['GET /api/records', 'GET /api/records']);
});

test('a click on another page that makes the call of a slow timer two seconds off its time is still awaited', () => {
  const save = (seconds: number): Entry => call(seconds, 'POST', '/api/save');
  const text = textOf([save(65), save(125), save(187)], [open(1), click(130, 'Review'), click(186.97, 'Save', { page: `${SITE}/review` })]);

  assert.deepEqual(waits(text)['Click "Save"'], ['POST /api/save']);
});

test('a call that can have been sent before the click says which one since the page opened it is', () => {
  const list = (seconds: number): Entry => call(seconds, 'GET', '/api/lists');
  const text = textOf([list(1.5), list(5), list(9), call(9.1, 'GET', '/api/menu')], [open(1), click(4.9, 'Again'), click(8.9, 'Menu')]);

  assert.ok(text.includes('newPage(calls);\n      await page.goto('), text);
  assert.ok(text.includes('answersTo(calls, [{ call: `GET ${BASE_URL}/api/lists`, nth: 2 }], '), text);
  assert.ok(text.includes('answersTo(calls, [{ call: `GET ${BASE_URL}/api/lists`, nth: 3 }, `GET ${BASE_URL}/api/menu`], '), text);
});

test('on a new page the count begins again, and the action that led there still belongs to the page before', () => {
  const list = (seconds: number): Entry => call(seconds, 'GET', '/api/lists');
  const away = { page: `${SITE}/rooms` };
  const text = textOf([list(1.5), list(5), list(9)], [open(1), click(4.9, 'Rooms'), click(8.9, 'Again', away)]);

  assert.ok(text.includes('answersTo(calls, [{ call: `GET ${BASE_URL}/api/lists`, nth: 2 }], async () => {\n      await page.getByRole("button", { name: "Rooms", exact: true }).click();\n    });\n    newPage(calls, calls.begun);'), text);
  assert.ok(text.includes('answersTo(calls, [{ call: `GET ${BASE_URL}/api/lists`, nth: 2 }], async () => {\n      await page.getByRole("button", { name: "Again"'), 'the first one after that click, and this one');
});

test('an answer that gives an id says so, and a read after a write must be sent after it', () => {
  const created = call(5, 'POST', '/api/rooms', { status: 204, response: '' });
  const text = textOf([refresh(1.5), created, refresh(5.2), call(19, 'DELETE', `/api/rooms/${OTHER_ID}`)].map((entry, index) => (index === 2 ? { ...entry, response: { ...entry.response, content: { mimeType: 'application/json', text: JSON.stringify({ data: [{ id: OTHER_ID }] }) } } } : entry)), [open(1), click(4.9, 'Create'), click(18.9, 'Delete')]);

  assert.ok(text.includes('[`POST ${BASE_URL}/api/rooms`, { call: `GET ${BASE_URL}/api/rooms`, nth: 2, isNeeded: true, after: 0 }]'), text);
  assert.ok(text.includes('`DELETE ${BASE_URL}/api/rooms/${encodeURIComponent(newId(rooms3, rooms1, ["data",0,"id"], 0))}`'), `the one that the list before did not have: ${text.match(/.*DELETE.*/)}`);
});

test('a read that followed on one of two writes says on which, and one in a later step that it came after all of them', () => {
  const audit = { ...call(5.01, 'POST', '/api/audit', { body: { name: 'Boardroom' } }), time: 3_000 };
  const show = call(30, 'GET', `/api/rooms/${ID}`);
  const own = textOf([call(5, 'POST', '/api/create'), audit, refresh(5.1), show], [open(1), click(4.9, 'Create'), click(29.9, 'Show')]);
  const later = textOf([call(5, 'POST', '/api/create'), audit, call(12, 'GET', '/api/last', { response: { id: ID } }), show], [open(1), click(4.9, 'Create'), click(11.9, 'Menu'), click(29.9, 'Show')]);

  assert.ok(own.includes('`POST ${BASE_URL}/api/audit`, { call: `GET ${BASE_URL}/api/rooms`, isNeeded: true, after: 0 }]'), own);
  assert.ok(later.includes('[{ call: `GET ${BASE_URL}/api/last`, isNeeded: true, isFresh: true }]'), later);
});

test('an answer that a later address needs is awaited longer when it took long in the recording', () => {
  const job = call(24.9, 'GET', '/api/job', { response: { roomId: ID } });
  const text = textOf([call(5, 'POST', '/api/start'), job, call(30, 'GET', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Start'), click(29.9, 'Show')]);

  assert.match(text, /\{ call: `GET \$\{BASE_URL\}\/api\/job`, isNeeded: true, after: 0, seconds: 40 \}/);
});

test('an id that only a body sends is not needed: the page chooses it', () => {
  const text = textOf([refresh(1.1), call(1.5, 'POST', '/api/seen'), call(5, 'POST', '/api/add', { body: { roomId: ID } })], [open(1), click(4.9, 'Add')]);

  assert.deepEqual(waits(text)[`Open ${SITE}/`], ['GET /api/rooms', 'POST /api/seen']);
  assert.doesNotMatch(text, /which a later step needs/);
});

test('an opened address takes an id of this run too, and keeps its query and its hash', () => {
  const text = textOf([call(3, 'POST', '/api/rooms', { response: room })], [open(1), click(2.9, 'Create'), open(30, `${SITE}/rooms/${ID}?tab=two#top`)]);

  assert.ok(text.includes('await page.goto(`${BASE_URL}/rooms/${rooms1.data.id}?tab=two#top`);'), text);
});

test('equal calls after one action are checked once. Another query makes another call, a date in it does not', () => {
  const text = textOf([call(5, 'GET', '/api/a?x=1'), call(5.1, 'GET', '/api/a?x=2'), call(5.15, 'GET', '/api/b?at=2026-12-16T18:00'), call(5.2, 'GET', '/api/b?at=2026-12-16T18:01')], [open(1), click(4.9, 'Menu')]);

  assert.deepEqual(waits(text)['Click "Menu"'], ['GET /api/a', 'GET /api/a', 'GET /api/b']);
});

test('two equal writes are both awaited when a later address needs an id of the second', () => {
  const second = { data: { id: OTHER_ID, name: 'B' } };
  const text = textOf([call(5, 'POST', '/api/rooms', { response: room }), call(5.1, 'POST', '/api/rooms', { response: second }), call(9, 'DELETE', `/api/rooms/${OTHER_ID}`)], [open(1), click(4.9, 'Create two'), click(8.9, 'Delete')]);

  assert.deepEqual(waits(text)['Click "Create two"'], ['POST /api/rooms', 'POST /api/rooms']);
  assert.deepEqual(waits(text)['Click "Delete"'], ['DELETE /api/rooms/${rooms2.data.id}']);
});

test('an id that another call of the same action returned is checked after both answers are there', () => {
  const text = textOf([call(5, 'POST', '/api/rooms', { response: room }), call(5.2, 'POST', `/api/rooms/${ID}/assets`)], [open(1), click(4.9, 'Create with clock')]);

  assert.deepEqual(waits(text)['Click "Create with clock"'], ['POST /api/rooms', 'POST /api/rooms/*/assets']);
  assert.ok(text.includes('const rooms1 = await test.step("1. POST /api/rooms", async () => {'), text);
  assert.ok(text.includes('expect(new URL(response.url()).pathname, "the address of the call, with the id of this run").toBe(new URL(`${BASE_URL}/api/rooms/${rooms1.data.id}/assets`).pathname);'), text);
});

test('a GraphQL call is recognised by its operation too', () => {
  const send = (seconds: number, operationName: string): Entry => call(seconds, 'POST', '/graphql', { body: { operationName, query: 'x' } });
  const text = textOf([send(5, 'Me'), send(5.1, 'AddRoom')], [open(1), click(4.9, 'Create')]);

  assert.deepEqual(waits(text)['Click "Create"'], ['POST /graphql Me', 'POST /graphql AddRoom']);
});

test('a left-out step and a call that got no answer are not awaited, and the click still happens', () => {
  const action = call(5, 'POST', '/', { headers: { 'Next-Action': 'abc' } });
  const gone = { ...call(5.1, 'POST', '/api/gone'), response: { status: 0, headers: [], content: {} } };
  const text = textOf([action, gone], [open(1), click(4.9, 'Rename')]);

  assert.deepEqual(waits(text)['Click "Rename"'], []);
  assert.match(text, /name: "Rename", exact: true \}\)\.click\(\)/);
  assert.doesNotMatch(text, /keepAnswers|answersTo/, 'a helper that nothing uses is left out');
});

test('a redirect or a 304 may be another one now, and any other status is the recorded one', () => {
  const text = textOf([call(5, 'POST', '/api/go', { status: 303 }), call(9, 'POST', '/api/bad', { status: 422 })], [open(1), click(4.9, 'Go'), click(8.9, 'Bad')]);

  assert.match(text, /expect\(response\.status\(\), await refusal\(response\)\)\.toBeLessThan\(400\);/);
  assert.match(text, /expect\(response\.status\(\), await refusal\(response\)\)\.toBe\(422\);/);
});

test('a call made when a field was left makes the test leave the field, also when nothing was done after it', () => {
  const name = (more?: More) => fill(2, 'Name', 'Ann', more);
  const save = call(4.9, 'POST', '/api/check-name');
  const leaves = (script: string): boolean => /\.fill\("Ann"\);\n {6}await page\.getByRole\("textbox", \{ name: "Name", exact: true \}\)\.blur\(\);/.test(script);

  assert.equal(leaves(textOf([save], [open(1), name({ leftAt: at(4.9) }), click(5, 'Next')])), true);
  assert.equal(leaves(textOf([save], [open(1), name({ leftAt: at(4.9) })])), true, 'the last action');
  assert.equal(leaves(textOf([save], [open(1), name({ leftAt: at(4.9) }), click(60, 'Next')])), true, 'long before the next one');
  assert.equal(leaves(textOf([save, call(8, 'POST', '/api/check-name')], [open(1), name({ leftAt: at(4.9) }), fill(6, 'Name', 'Ann', { leftAt: at(7.9) })])), true, 'typing that went on');
  assert.doesNotMatch(textOf([call(2.5, 'GET', '/api/suggest')], [open(1), name({ leftAt: at(5) }), click(5.1, 'Ann Lee')]), /blur/, 'that would close the list of suggestions');
  const recording = recordingOf([save], [open(1), name({ leftAt: at(4.9) })]);
  assert.equal(leaves(browserTest(fromHar(toHar(recording, { version: VERSION }).text)).text), true, 'from a file');
  assert.equal(get(fromHar(toHar(recordingOf([save], [name({ leftAt: 'soon' })]), { version: VERSION }).text).actions, 0, 'leftAt'), undefined);
});

test('Fields not to check holds for the browser test too', () => {
  const recording = recordingOf([call(5, 'POST', '/api/rooms', { response: room })], [open(1), click(4.9, 'Create')]);

  assert.match(browserTest({ ...recording, skipFields: ['data.id'] }).text, /fieldChanges\(\[body\], \{"data":\{"name":"string"\}\}/);
  assert.doesNotMatch(browserTest({ ...recording, skipFields: ['the response'] }).text, /fieldChanges|keepAnswers/);
});

// ---------- B6: rows ----------

const inRow = (...rows: unknown[]) => ({ ways: rows.map((path) => ({ rows: [path].flat(), locator: role('Add') })) });
const byText = (id: string) => ({ kind: 'li', in: 'text', id });
const doneIn = (script: string, title: string) => there(script.split('test.step(').find((part) => part.startsWith(JSON.stringify(title))), `the step ${title}`);

test('a row of a record that was made in the recording is found by the id of this run', () => {
  const text = textOf([call(5, 'POST', '/api/rooms', { status: 201, response: room })], [open(1), click(4.9, 'Create'), click(9, 'Add', inRow(byText('unknown-id-1234'), byText(ID)))]);

  assert.ok(doneIn(text, 'Click "Add"').includes([
    '    const row = page.locator("li").filter({ hasText: `${rooms1.data.id}` });',
    '    await showRow(row, page.locator("li"));',
    '    await row.getByRole("button", { name: "Add", exact: true }).click();',
  ].join('\n')), text);
  assert.equal(text.includes(ID) || text.includes('unknown-id'), false);
});

test('a record that was there before is found again by its own id, in its row and in the address of a call', () => {
  const list = (seconds: number): Entry => call(seconds, 'GET', '/api/rooms', { response: { data: [{ id: OTHER_ID }, { id: ID }] } });
  const text = textOf([list(1.5), call(9.1, 'DELETE', `/api/rooms/${ID}`)], [open(1), click(9, 'Delete', { ways: [{ rows: [{ kind: 'tr', in: 'data-id', isOwn: true, id: ID }], locator: role('Delete') }] })]);

  assert.ok(text.includes('page.locator(`tr[data-id*="${ROOM_ID}"]`)'), text);
  assert.ok(text.includes('`DELETE ${BASE_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}`'), text);
  assert.doesNotMatch(text, /data\[1\]/);
});

test('a list that a write answers with 200 holds new records when it made them, and old ones when it only searched', () => {
  const answer = (...ids: string[]) => ({ response: { data: ids.map((id) => ({ id })) } });
  const isOfThisRun = (...calls: Entry[]): boolean => {
    const text = textOf([...calls, call(9.1, 'DELETE', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Go'), click(9, 'Delete', inRow(byText(ID)))]);
    assert.equal(text.includes(ID), !/data\[\d\]\.id/.test(text));
    return !text.includes(ID);
  };

  assert.equal(isOfThisRun(call(5, 'POST', '/api/rooms', { body: { name: 'A' }, ...answer(ID) })), true);
  assert.equal(isOfThisRun(call(5, 'POST', '/api/rooms', { body: [{ name: 'A' }, { name: 'B' }], ...answer(OTHER_ID, ID) })), true);
  assert.equal(isOfThisRun(call(5, 'POST', '/graphql', { body: { query: 'mutation M { add { id } }' }, ...answer(ID) })), true);
  assert.equal(isOfThisRun(call(5, 'POST', '/graphql', { body: { query: 'mutation M { visited { id } }' }, ...answer(OTHER_ID, ID) })), false);
  assert.equal(isOfThisRun(call(5, 'POST', '/api/search', { body: { name: 'A' }, ...answer(OTHER_ID, ID) })), false);
  assert.equal(isOfThisRun(call(1.5, 'POST', '/api/search', { body: {}, ...answer(ID) }), call(5, 'POST', '/api/search', { body: {}, ...answer(ID) })), false);
});

test('a row in a row, an id in a link, and a row that is clicked itself', () => {
  const made = [call(5, 'POST', '/api/rooms', { status: 201, response: room }), call(6, 'POST', '/api/assets', { status: 201, response: { data: { id: OTHER_ID } } })];
  const nested = textOf(made, [open(1), click(4.9, 'Create'), click(9, 'Remove', inRow([byText(ID), { kind: '[role="listitem"]', in: 'href', id: OTHER_ID }]))]);
  const whole = textOf(made, [open(1), click(4.9, 'Create'), click(9, 'Boardroom', { ways: [{ rows: [{ kind: 'a', in: 'href', isOwn: true, id: ID }] }] })]);

  assert.ok(nested.includes('page.locator("li").filter({ hasText: `${rooms1.data.id}` }).locator("[role=\\"listitem\\"]").filter({ has: page.locator(`[href*="${assets2.data.id}"]`) });'), nested);
  assert.ok(whole.includes('const row = page.locator(`a[href*="${rooms1.data.id}"]`);') && whole.includes('await row.click();'), whole);
});

test('of a row the file keeps the ids that an earlier answer returned, and nothing else', () => {
  const events = [open(1), click(4.9, 'Create'), click(9, 'Add', inRow([byText('unknown-id-1234'), byText(ID)], byText(ID), byText(OTHER_ID)))];
  const { text } = toHar(recordingOf([call(5, 'POST', '/api/rooms', { response: room }), call(12, 'GET', '/api/late', { response: { id: OTHER_ID } })], events), { version: VERSION });

  assert.deepEqual(get(fromHar(text).actions, 2, 'row'), { rows: [byText(ID)], locator: role('Add') });
  assert.doesNotMatch(text, /unknown-id|ways/);
  const bad = [{ rows: [] }, { rows: [{ kind: 'li"] ,x', in: 'text', id: ID }] }, { rows: [{ kind: 'li', in: 'onclick', id: ID }] }, { rows: [{ kind: 'li', in: 'text', id: '`${x}`' }] }];
  for (const row of bad) {
    const log = recordOf(get(parse(text), 'log'), 'the log');
    const field = recordOf(log._QADaddy, 'the field of QADaddy');
    const changed = { log: { ...log, _QADaddy: { ...field, actions: listIn(field.actions, 'the actions').map((action) => ({ ...recordOf(action, 'an action'), row })) } } };
    assert.equal(get(fromHar(JSON.stringify(changed)).actions, 2, 'row'), undefined, JSON.stringify(row));
  }
});

test('without an id, look-alikes are counted, and the report says when their number has changed', () => {
  const text = textOf([], [open(1), click(2, 'Add', { locator: { ...role('Add'), nth: 1, of: 3 } })]);

  assert.ok(text.includes('await sameNumber(page.getByRole("button", { name: "Add", exact: true }), 3);'), text);
});

// ---------- questions of the browser ----------

test('a question is answered as the person did, and the call after it belongs to the click however long that took', () => {
  const dialogs = (...list: [type: string, isAccepted: boolean][]) => ({ dialogs: list.map(([type, isAccepted]) => ({ type, isAccepted, at: at(8) })) });
  const text = textOf([call(8.1, 'DELETE', '/api/rooms/1'), call(19, 'POST', '/api/x')], [open(1), click(4.9, 'Delete', dialogs(['alert', true], ['confirm', true])), click(18.9, 'Ask', dialogs(['confirm', false], ['prompt', true]))]);

  assert.deepEqual(waits(text)['Click "Delete", then close the message, then press OK'], ['DELETE /api/rooms/1']);
  assert.match(text, /const done = answerDialogs\(page, \["alert", "confirm: OK"\]\);/);
  assert.match(text, /const done = answerDialogs\(page, \["confirm: Cancel", "prompt"\]\);/);
  assert.match(text, /\/\/ The page asked for a text here\. What was typed is not recorded, so the test presses Cancel\./);
  assert.doesNotMatch(textOf([], [open(1), click(2, 'Menu')]), /ialog/);
});

// ---------- GraphQL reads, and what is not checked ----------

test('a GraphQL query is a read, and everything else that is sent to it is a write', () => {
  const send = (seconds: number, body: unknown): Entry => call(seconds, 'POST', '/graphql', { body });
  const READS = [{ query: 'query A($query: String) { a(mutation: "x") { id } }' }, { query: '{ me { id } }' }, { query: '# mutation\nfragment F on T { mutation } query B { ...F }' }, [{ query: 'query A { a }' }, { query: '{ b }' }], { operationName: 'A', query: 'query A { a } mutation B { b }' }];
  const WRITES = [{ query: 'mutation A { a }' }, { operationName: 'A', extensions: { persistedQuery: { sha256Hash: 'x' } } }, [{ query: '{ a }' }, { query: 'mutation B { b }' }], { operationName: 'B', query: 'query A { a } mutation B { b }' }, { query: 'subscription S { s }' }];
  const isAwaited = (body: unknown): boolean => there(waits(textOf([send(1.5, body), call(5, 'POST', '/api/save'), send(5.1, body)], [open(1), click(4.9, 'Go')]))['Click "Go"'], 'the step').length === 2;

  assert.deepEqual(READS.map(isAwaited), READS.map(() => false), 'a refresh next to a write is noise');
  assert.deepEqual(WRITES.map(isAwaited), WRITES.map(() => true));
});

test('one line says how many calls are not checked and why, and a click of whose calls none is checked says so', () => {
  const text = textOf([refresh(1.5), call(5, 'POST', '/api/rooms'), refresh(5.1), refresh(5.2), call(8, 'GET', '/api/late'), call(20, 'GET', '/api/slow'), call(30, 'POST', '/api/late')], [open(1), click(4.9, 'Create'), click(15, 'Menu')]);

  assert.match(text, /\/\/ Not checked: 5 of the 7 recorded calls\. 2 refreshes after a write, 2 reads that began late, 1 write that began late\.\n/);
  assert.match(doneIn(text, 'Click "Menu"'), /\/\/ No call after this click is checked\./);
  assert.doesNotMatch(doneIn(text, 'Click "Create"'), /No call/);
});

// ---------- reads next to a write, and what is new in a list ----------

test('a read that was not made before is checked next to a write, and the refresh of a list is not', () => {
  const visit = call(5, 'POST', '/api/visited', { body: { page: 'x' } });
  const list = (seconds: number, query = ''): Entry => call(seconds, 'GET', `/api/rooms${query}`);
  const text = textOf([list(1.5), visit, list(5.1), list(5.2, '?archived=1'), call(5.3, 'GET', '/api/me'), call(7, 'GET', '/api/slow')], [open(1), click(4.9, 'Open')]);

  assert.deepEqual(waits(text)['Click "Open"'], ['POST /api/visited', 'GET /api/rooms', 'GET /api/me']);
  assert.match(text, /Not checked: 2 of the 6 recorded calls\. 1 refresh after a write, 1 read that began late\./);
});

test('a record is new in a list only for the same list and after a write that can have made it', () => {
  const gql = (seconds: number, query: string, variables: unknown, ids: string[]): Entry => call(seconds, 'POST', '/graphql', { body: { operationName: 'L', query, variables }, response: { data: { list: ids.map((id) => ({ id, type: 'room', name: id === ID ? 'Boardroom' : 'Kitchen' })) } } });
  const list = (seconds: number, team: unknown, ids: string[]): Entry => gql(seconds, 'query L { list { id } }', { team }, ids);
  const write = (variables: unknown): Entry => gql(5, 'mutation V { v }', variables, []);
  const open2 = (...entries: Entry[]): string => textOf([...entries, call(9.1, 'GET', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Go'), click(9, 'Open', inRow(byText(ID)))]);

  const visit = write({ page: '/rooms', type: 'room' });
  for (const text of [open2(list(1.5, 'a', [OTHER_ID]), visit, list(5.5, 'b', [ID, OTHER_ID])), open2(list(1.5, 'a', [OTHER_ID]), visit, list(5.5, 'a', [ID, OTHER_ID]))]) {
    assert.doesNotMatch(text, /newId\(/);
    assert.ok(text.includes(ID));
    assert.match(text, /\/\/ This record was first seen after a write, but nothing says that the write made it\. The test uses the same record again\./);
  }
  assert.match(open2(list(1.5, 'a', [OTHER_ID]), write({ name: 'Boardroom' }), list(5.5, 'a', [ID, OTHER_ID])), /newId\(/);
});

test('a row of a slow list is awaited longer', () => {
  const slow = textOf([call(1.1, 'GET', '/api/rooms', { response: { data: [{ id: ID }] } })].map((entry) => ({ ...entry, time: 13_000 })), [open(1), click(20, 'Add', inRow(byText(ID)))]);
  assert.match(slow, /await showRow\(row, page\.locator\("li"\), 13, "ROOM_ID"\);/);
  assert.match(slow, /test\.setTimeout\(82_000\);/, 'the test has that time too');
});

// ---------- calls with one name ----------

/** What tells each call after `click` from the others of its name, as [{ like, unlike }], with the ids of records as they stand in the code. */
const toldApart = (script: string) => [...script.matchAll(/like: (\{.*?\}), unlike: (\[.*?\]) \}/g)].map(([, like, unlike]) => [like, unlike]);
const ask = (seconds: number, variables: unknown, data: unknown = {}, more: More = {}): Entry => call(seconds, 'POST', '/graphql', { body: { operationName: 'Cards', query: 'query Cards { cards }', variables, ...more }, response: { data } });

test('two calls with one name are told apart by the fewest variables that stay the same, and never by a date, a random value or a cursor', () => {
  const text = textOf([
    ask(5, { at: '2026-12-16T18:00:00Z', run: 'a1b2c3d4e5f6', kind: 'list', size: 10, page: { after: 'abc' } }, { cards: [] }),
    ask(5.1, { at: '2026-12-16T18:00:01Z', run: 'b1b2c3d4e5f6', kind: 'count', size: 20, page: { after: 'def' } }, { cards: 7 }),
  ], [open(1), click(4.9, 'Show')]);

  assert.deepEqual(toldApart(text), [['{"variables.kind":"list"}', '[{"variables.kind":"count"}]'], ['{"variables.kind":"count"}', '[{"variables.kind":"list"}]']]);
  assert.match(text, /if \(!calls\.guessed\.has\(response\)\) expect\(fieldChanges/);
  assert.match(text, /checks the 2 calls behind/);
});

test('a variable that one of the two does not send tells them apart too, and a long text stands in the test as a number', () => {
  const long = `query Cards { cards ${'x'.repeat(80)} }`;
  const told = toldApart(textOf([ask(5, { filter: 'open' }, { cards: [] }), ask(5.1, {}, { cards: 7 })], [open(1), click(4.9, 'Show')]));
  const [[first], [second]] = [itemAt(told, 0), itemAt(told, 1)];
  const texts = toldApart(textOf([ask(5, {}, { cards: [] }), ask(5.1, {}, { cards: 7 }, { query: long })], [open(1), click(4.9, 'Show')]));

  assert.deepEqual([first, second], ['{"variables.filter":"open"}', '{"variables.filter":""}']);
  assert.match(itemAt(itemAt(texts, 1), 0), /^\{"query":"#\d+"\}$/);
});

test('one call is told from those of its name that the page sent before, and nth counts only the ones that look the same', () => {
  const text = textOf([ask(1.5, { kind: 'list' }), ask(1.6, { kind: 'count' }), ask(5, { kind: 'count' }), ask(9, { kind: 'list' })], [open(1), click(4.9, 'Again'), click(8.9, 'List')]);

  assert.match(doneIn(text, 'Click "Again"'), /nth: 2, isRead: true, like: \{"variables\.kind":"count"\}/);
  assert.match(doneIn(text, 'Click "List"'), /nth: 2, isRead: true, like: \{"variables\.kind":"list"\}/);
});

test('an id of this run tells nothing apart, and the id of a record that was there before does so by its variable', () => {
  const room = (seconds: number, id: string, data: unknown): Entry => ask(seconds, { id }, data);
  const made = textOf([call(2, 'POST', '/api/rooms', { status: 201, response: { data: { id: ID } } }), room(5, ID, { cards: [] }), room(5.1, 'x', { cards: 7 })], [open(1), click(1.9, 'Make'), click(4.9, 'Show')]);
  const old = textOf([listOf(1.5, '/api/rooms', { id: ID }, { id: OTHER_ID }), room(5, ID, { cards: [] }), room(5.1, OTHER_ID, { cards: 7 })], [open(1), click(4.9, 'Show', inRow(byText(ID)))]);

  assert.deepEqual(toldApart(made), []);
  assert.deepEqual(toldApart(old), [['{"variables.id":ROOM_ID}', `[{"variables.id":"${OTHER_ID}"}]`], [`{"variables.id":"${OTHER_ID}"}`, '[{"variables.id":ROOM_ID}]']]);
});

test('when nothing tells two calls apart, both are awaited, only what both answers have is checked, and a comment says so', () => {
  const text = textOf([call(2, 'POST', '/api/rooms', { status: 201, response: { data: [{ id: ID }, { id: OTHER_ID }] } }), ask(5, { id: ID }, { name: 'x', cards: [] }), ask(5.1, { id: OTHER_ID }, { name: 'y', cards: 7 })], [open(1), click(1.9, 'Make'), click(4.9, 'Show')]);

  assert.deepEqual(waits(text)['Click "Show"'], ['POST /graphql Cards', 'POST /graphql Cards']);
  assert.equal(there(text.match(/\/\/ Not checked: fields that only some of the answers have\./g), 'the notes').length, 2);
  assert.equal(there(doneIn(text, '2. POST /graphql Cards').match(/fieldChanges\(\[body\], (.*), ""\)/), 'the field check')[1], '{"data":{"name":"string","cards":"any"}}');
});

test('no secret tells calls apart, also one under a plain name that was typed into a password field', () => {
  const events = [open(1), fill(2, 'Pin', '9-8-7-6', { isPassword: true, field: 'pin' }), click(4.9, 'Show')];
  for (const redact of [true, false]) {
    const text = textOf([ask(5, { pin: '9-8-7-6', apiKey: 'one' }, { cards: [] }), ask(5.1, { pin: '', apiKey: 'two' }, { cards: 7 })], events, { redact });
    assert.deepEqual(toldApart(text), []);
    assert.doesNotMatch(text, /9-8-7-6/);
  }
});

test('a refresh and a timer are recognised when only a date, a random value or a count differs', () => {
  const list = (seconds: number): Entry => ask(seconds, { at: `2026-12-16T18:00:0${Math.floor(seconds)}Z`, kind: 'list' });
  const refreshed = textOf([list(1.5), call(5, 'POST', '/api/save'), list(5.1)], [open(1), click(4.9, 'Save')]);
  const ping = (seconds: number, n: number): Entry => call(seconds, 'POST', '/api/ping', { body: { n } });
  const timed = textOf([ping(6, 1), ping(11, 2), ping(16, 3), call(16.1, 'POST', '/api/save')], [open(1), click(15.9, 'Save')]);

  assert.deepEqual(waits(refreshed)['Click "Save"'], ['POST /api/save']);
  assert.match(refreshed, /1 refresh after a write/);
  assert.deepEqual(waits(timed)['Click "Save"'], ['POST /api/save']);
});

// ---------- records that were there before ----------

/** The variables for records at the top of a test, as { name: recorded id }. */
const recordsIn = (script: string) => Object.fromEntries([...script.matchAll(/^ {2}const (\w+) = recordId\("(\w+)", "(.*)"\);$/gm)].map(([, name, read, id]) => {
  assert.equal(name, read);
  return [there(name, 'the name of a record'), id];
}));
/** The code of a test without its comments, the titles of its steps and the variables at the top. */
const codeOf = (script: string): string => script.split('\n').filter((line) => !/^\s*\/\/|= recordId\(/.test(line)).map((line) => line.replace(/test\.step\("(?:[^"\\]|\\.)*"/, 'test.step(')).join('\n');
const listOf = (seconds: number, path: string, ...records: unknown[]): Entry => call(seconds, 'GET', path, { response: { data: records } });

test('a record that was there before is one variable, with the recorded id as its default, in all rows and addresses', () => {
  const entries = [listOf(1.5, '/api/rooms', { id: ID }), call(5.1, 'GET', `/api/rooms/${ID}`), call(9.1, 'DELETE', `/api/rooms/${ID}/assets/${OTHER_ID}`)];
  const text = textOf(entries, [open(1), click(5, 'Open', inRow(byText(ID))), click(9, 'Remove', inRow({ kind: 'tr', in: 'data-id', isOwn: true, id: ID })), open(30, `${SITE}/rooms/${ID}?from=${ID}#/rooms/${ID}/edit`)]);

  assert.deepEqual(recordsIn(text), { ROOM_ID: ID, ASSET_ID: OTHER_ID });
  assert.doesNotMatch(codeOf(text), new RegExp(`${ID}|${OTHER_ID}`));
  for (const part of [
    'filter({ hasText: `${ROOM_ID}` })', 'locator(`tr[data-id*="${ROOM_ID}"]`)', '`GET ${BASE_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}`',
    '`DELETE ${BASE_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}/assets/${encodeURIComponent(ASSET_ID)}`',
    'page.goto(`${BASE_URL}/rooms/${encodeURIComponent(ROOM_ID)}?from=${encodeURIComponent(ROOM_ID)}#/rooms/${encodeURIComponent(ROOM_ID)}/edit`)',
  ]) assert.ok(text.includes(part), `${part}\n${text}`);
  assert.match(text, /showRow\(row, page\.locator\("li"\), 1, "ROOM_ID"\)/, 'a row that is not there can name its variable');
});

test('the variable of a record is named after the address or the list it stands in', () => {
  const graphql = (path: string, value: unknown): Entry => call(1.5, 'POST', '/graphql', { body: { operationName: 'L', query: 'query L { x }' }, response: { data: { [path]: value } } });
  const nameIn = (entry: Entry, ...more: Entry[]): string => Object.keys(recordsIn(textOf([entry, ...more], [open(1), click(5, 'Open', inRow(byText(ID)))]))).join();

  assert.equal(nameIn(listOf(1.5, '/api/categories', { id: ID })), 'CATEGORY_ID');
  assert.equal(nameIn(listOf(1.5, '/api/v2/addresses', { id: ID })), 'ADDRESS_ID');
  assert.equal(nameIn(listOf(1.5, '/api/team-members', { id: ID })), 'TEAM_MEMBER_ID');
  assert.equal(nameIn(listOf(1.5, '/api/search', { ownerId: ID })), 'OWNER_ID');
  assert.equal(nameIn(graphql('meetingRooms', { edges: [{ node: { id: ID } }] })), 'MEETING_ROOM_ID');
  assert.equal(nameIn(graphql('items', [{ id: ID }])), 'RECORD_ID', 'no word says what it is');
  assert.equal(nameIn(listOf(1.5, '/api/search', { id: ID }), call(5.1, 'GET', `/api/clocks/${ID}`)), 'CLOCK_ID', 'an address says it best');
});

test('two records never share a name, nor does a record and a secret, and the names are the same each time', () => {
  const entries = [
    call(1.2, 'POST', '/api/sign-in', { body: { email: 'a@example.com', password: 'pass-1234', tokenId: 'tok-123' } }), listOf(1.5, '/api/rooms', { id: ID }, { id: OTHER_ID }), listOf(1.6, '/api/tokens', { id: 'key1234567890' }),
  ];
  const make = () => textOf(entries, [open(1), click(5, 'Open', inRow(byText(OTHER_ID))), click(9, 'Open', inRow(byText(ID))), click(13, 'Use', inRow(byText('key1234567890')))]);

  assert.deepEqual(recordsIn(make()), { ROOM_ID: OTHER_ID, ROOM_ID_2: ID, TOKEN_ID: 'key1234567890' });
  assert.equal(make(), make());
  const sent = textOf([...entries, call(17.1, 'GET', '/api/me?tokenId=tok-123')], [open(1), click(5, 'Use', inRow(byText('key1234567890'))), open(17, `${SITE}/?tokenId=tok-123`)]);
  assert.match(sent, /const TOKEN_ID = process\.env\.TOKEN_ID \?\? missing/);
  assert.deepEqual(recordsIn(sent), { TOKEN_ID_2: 'key1234567890' });
});

test('an id is written into an address the way it was recorded there, and as it is into a row', () => {
  const id = 'Z2lkOi8vcm9vbS8x==';
  const text = textOf([listOf(1.5, '/api/rooms', { id }), call(5.1, 'GET', `/api/rooms/${id}`), call(9.1, 'GET', `/api/rooms/${encodeURIComponent(id)}`)], [open(1), click(5, 'Open', inRow(byText(id))), click(9, 'Open', inRow(byText(id)))]);

  assert.deepEqual(recordsIn(text), { ROOM_ID: id });
  assert.ok(text.includes('`GET ${BASE_URL}/api/rooms/${encodeURI(ROOM_ID)}`') && text.includes('`GET ${BASE_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}`'), text);
  assert.ok(text.includes('hasText: `${ROOM_ID}`'), text);
});

test('a locator that holds the id of its record takes the same id as the row', () => {
  const link = (id: string) => ({ ways: [{ rows: [byText(id)], locator: { by: 'css', name: `a[href="/rooms/${id}"]` } }] });
  const id = 'clx0a1b2c3d4e5';
  const old = textOf([listOf(1.5, '/api/rooms', { id })], [open(1), click(5, 'Open', link(id))]);
  const made = textOf([call(5, 'POST', '/api/rooms', { status: 201, response: { data: { id } } })], [open(1), click(4.9, 'Create'), click(9, 'Open', link(id))]);

  assert.ok(old.includes('row.locator(`a[href="/rooms/${ROOM_ID}"]`)'), old);
  assert.ok(made.includes('row.locator(`a[href="/rooms/${rooms1.data.id}"]`)'), made);
});

test('when the id of one record begins with the id of another, a locator takes the whole id', () => {
  const link = { locator: { by: 'css', name: 'a[href="/rooms/1234567"]' } };
  const text = textOf([listOf(1.5, '/api/rooms', { id: '123456' }, { id: '1234567' })], [open(1), open(3, `${SITE}/rooms/123456`), open(5, `${SITE}/rooms/1234567`), click(9, 'Second', link)]);

  assert.deepEqual(recordsIn(text), { ROOM_ID: '123456', ROOM_ID_2: '1234567' });
  assert.ok(text.includes('page.locator(`a[href="/rooms/${ROOM_ID_2}"]`)'), text);
});

test('a record of this run gets no variable, and a test without old records has no helper for them', () => {
  const text = textOf([call(5, 'POST', '/api/rooms', { status: 201, response: room }), call(9.1, 'DELETE', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Create'), click(9, 'Delete', inRow(byText(ID)))]);

  assert.doesNotMatch(text, /recordId|_ID\b/);
});

test('the comment about a record that may be new stays where the record is used, not at the variable', () => {
  const visit = call(5, 'POST', '/api/visited', { body: { page: '/rooms' } });
  const text = textOf([listOf(1.5, '/api/rooms', { id: OTHER_ID }), visit, listOf(5.5, '/api/rooms', { id: ID }, { id: OTHER_ID })], [open(1), click(4.9, 'Go'), click(9, 'Open', inRow(byText(ID)))]);

  assert.match(text, /\/\/ This record was first seen after a write, .*\n\s*const row = .*ROOM_ID/);
  assert.equal(text.split('This record was first seen after a write').length, 2);
});

// ---------- addresses ----------

test('the page is BASE_URL, and an API at another address BASE_URL_2', () => {
  const entries = [{ ...harEntry({ method: 'POST', url: `${API}/rooms`, response: room }), startedDateTime: at(5) }];
  const text = textOf(entries, [open(1), click(4.9, 'Create')]);

  assert.match(text, /const BASE_URL = process\.env\.BASE_URL \?\? "http:\/\/localhost:3000";\n {2}const BASE_URL_2 = process\.env\.BASE_URL_2 \?\? "https:\/\/api\.test";/);
  assert.ok(text.includes('[`POST ${BASE_URL_2}/rooms`]'));
});

test('a page at another address that a click may lead to is waited for before it is opened', () => {
  const text = textOf([], [open(1), click(2, 'Pay'), open(4, 'https://pay.test/checkout'), open(30, `${SITE}/done`)]);

  assert.ok(text.includes('    // The click that led here may be missing. If the page does not come here by itself, the test opens it.\n'), text);
  assert.ok(text.includes('await page.waitForURL((url) => url.origin === new URL(BASE_URL_2).origin, { timeout: 5_000 }).catch(() => page.goto(`${BASE_URL_2}/checkout`));'), text);
  assert.ok(text.includes('    await page.goto(`${BASE_URL}/done`);'), 'after an opened page there is no click to wait for');
});

test('when the first opening was removed, the test still opens the page of the first action', () => {
  const recording = recordingOf([call(0.5, 'GET', '/api/me')], [click(1, 'Menu', { page: `${SITE}/home` })]);

  assert.match(browserTest(recording).text, /await page\.goto\(`\$\{BASE_URL\}\/home`\)/);
});

test('what was done in an embedded frame is a comment', () => {
  const text = textOf([], [open(1), event('frame', 2, { element: { tag: 'iframe', name: 'Pay */ now\nx' } }), click(3, 'Done')]);

  assert.match(text, /\n {2}\/\/ Not recorded: what you did in the embedded frame "Pay \*\/ now x"\n/);
});

// ---------- B12: what cannot give a test ----------

test('a recording that starts after the sign-in says so, in the test and for the panel', () => {
  const withCookie = call(1.1, 'GET', '/api/rooms', { headers: { Cookie: 'sid=abc123def456' } });
  const withToken = call(1.1, 'GET', '/api/rooms', { headers: { Authorization: 'Bearer abc123def456' } });
  for (const entry of [withCookie, withToken]) {
    const { text, note } = browserTest(recordingOf([entry], [open(1), click(5, 'Menu')]));

    assert.equal(note, SIGNED_OUT);
    assert.ok(text.includes(`// ${SIGNED_OUT}\n`));
  }
  assert.equal(browserTest(recordingOf([withCookie], [open(0), password(0.5), click(1, 'Sign in'), click(5, 'Menu')])).note, '', 'the password was typed: Chrome only did not deliver the sign-in');
  assert.equal(browserTest(recordingOf([call(1.1, 'GET', '/api/rooms')], [open(1), click(5, 'Menu')])).note, '');
});

test('without clicks the output is a comment that says so, and there is nothing to run', () => {
  for (const events of [[], [open(1)]]) {
    const { text, run } = browserTest(recordingOf([refresh(1.1)], events));

    assert.equal(text, '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n');
    assert.equal(run, null);
  }
});

test('a file saved before locators were recorded says so in a comment', () => {
  const { text, run } = browserTest(recordingOf([], [open(1), click(2, 'Menu', { locator: undefined }), click(3, 'Add')]));

  assert.equal(text, '// No browser test: 1 of the 2 recorded actions has no locator, which says how to find its element. An older QADaddy saved this file, or the page stopped the recorder. Record it again.\n');
  assert.equal(run, null);
});

// ---------- B9: the file ----------

const SECRET_TEXT = 'tok-99aa88bb77cc';
const SESSION = { Authorization: `Bearer ${SECRET_TEXT}`, Cookie: 'sid=0f9e8d7c6b5a' };
const CHAIN = recordingOf([
  call(3, 'POST', '/api/login', { body: { email: 'ann@example.com', password: 'correct-horse-battery' }, response: { token: SECRET_TEXT }, responseHeaders: { 'Set-Cookie': 'sid=0f9e8d7c6b5a; Path=/' } }),
  call(9, 'POST', '/api/rooms', { status: 201, headers: SESSION, response: room }),
  call(12, 'DELETE', `/api/rooms/${ID}`, { headers: SESSION }),
], [
  open(0, `${SITE}/sign-in`), fill(0.5, 'Email', 'ann@example.com'), password(1), click(2.9, 'Sign in'), fill(8, 'Name', 'Boardroom'), click(8.9, 'Create room', { locator: { ...role('Create room'), nth: 1 } }),
  click(11.9, 'Delete room', { locator: { by: 'testid', name: 'delete' } }), click(13, `Copy ${SECRET_TEXT}`), click(14, 'correct-horse-battery', { locator: { by: 'css', name: '[title="correct-horse-battery"]' } }),
]);

test('a reopened file gives the same browser test byte for byte, and the locators are in the file', () => {
  for (const redact of [true, false]) {
    const { text } = toHar(CHAIN, { version: VERSION, redact });
    const opened = fromHar(text);

    assert.equal(browserTest(opened, { redact }).text, browserTest(CHAIN, { redact }).text);
    assert.equal(toHar(opened, { version: VERSION, redact }).text, text);
    assert.deepEqual(opened.actions.slice(2, 7).map(({ locator }) => locator), [
      { by: 'label', name: 'Password' }, role('Sign in'), role('Name', 'textbox'), { ...role('Create room'), nth: 1 }, { by: 'testid', name: 'delete' },
    ]);
  }
});

test('no password, token or cookie is in the test, and with Redact secrets on in no locator of the file either', () => {
  const { text } = browserTest(CHAIN);
  const file = toHar(CHAIN, { version: VERSION }).text;
  for (const secret of ['correct-horse-battery', SECRET_TEXT, '0f9e8d7c6b5a']) {
    assert.equal(text.includes(secret), false, secret);
    assert.equal(file.includes(secret), false, secret);
  }
  assert.match(text, /const PASSWORD = process\.env\.PASSWORD \?\? missing\("PASSWORD"\);/);
  assert.match(text, /const EMAIL = process\.env\.EMAIL \?\? "ann@example\.com";/);
  // With the secrets kept, what was typed into a password field is asked for all the same.
  assert.match(browserTest(CHAIN, { redact: false }).text, /const PASSWORD = process\.env\.PASSWORD \?\? missing\("PASSWORD"\);/);
});

test('a locator that is not one is dropped, from the page and from a file, and the action stays', () => {
  const bad = [null, 'x', {}, { by: 'xpath', name: '//a' }, { by: 'text', name: '' }, { by: 'text', name: 5 }, { by: 'role', name: 'Add' }, { by: 'role', role: 'a");process.exit(', name: 'x' }, { by: 'text', name: 'x', nth: -1 }, { by: 'text', name: 'x', nth: '0);x(' }];
  for (const locator of bad) {
    const { actions } = fromHar(toHar(recordingOf([], [open(1), click(2, 'Add', { locator })]), { version: VERSION }).text);

    assert.deepEqual([actions.length, get(actions, 1, 'locator')], [2, undefined], JSON.stringify(locator));
  }
  const [action] = fromHar(toHar(recordingOf([], [click(2, 'Add', { locator: { ...role('Add'), typed: 'secret' } })]), { version: VERSION }).text).actions;
  assert.deepEqual(there(action, 'the action').locator, role('Add'));
});

test('the choices of a list that takes several are saved one by one, without the secrets in them', () => {
  const select = (values: unknown) => event('select', 13, { element: { tag: 'select', name: 'Days' }, value: 'x', locator: role('Days', 'listbox'), values });
  const saved = (values: unknown) => fromHar(toHar({ ...CHAIN, actions: addEvents(CHAIN.actions, [select(values)]) }, { version: VERSION }).text).actions.find(({ kind }) => kind === 'select');

  assert.deepEqual(get(saved(['Mon, early', 'Tue']), 'values'), ['Mon, early', 'Tue']);
  assert.doesNotMatch(text(get(saved([`Key ${SECRET_TEXT}`]), 'values', 0), 'the value'), /99aa88/);
  for (const values of ['Mon', [5], {}]) assert.equal(Object.hasOwn(saved(values) ?? {}, 'values'), false, JSON.stringify(values));
});

test('hostile names stay inside their quotes', () => {
  const hostile = '\'"`${process.exit(7)}\\ \n */ // é';
  const { text } = browserTest(recordingOf([], [open(1, `${SITE}/\`\${x}?a=\${process.exit(7)}#\`\${process.exit(7)}`), click(2, hostile, { locator: { by: 'text', name: hostile } }), fill(3, 'Name', hostile)]));

  assert.ok(text.includes(`page.getByText(${JSON.stringify(hostile)}, { exact: true })`));
  assert.doesNotMatch(text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replaceAll('\\$', ''), /\$\{process/);
});

// ---------- what was there before ----------

test('a recording without actions gives a browser test that says why there is none', () => {
  const { entries } = JSON.parse(readFileSync(new URL('./fixtures/demo-csrf-chain.har.json', import.meta.url), 'utf8')).log;
  const recording = recordingOf(entries, []);

  assert.ok(chainOf(recording).steps.length > 5);
  assert.match(browserTest(recording).text, /^\/\/ No browser test: no clicks were recorded/);
});
