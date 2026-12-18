// The browser test, run by the real Playwright against small sites that each do one thing.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type Locator, chromium } from 'playwright-core';
import { browserTest } from '../../extension/lib/recording.ts';
import type { Entry, Locator as Written, RecordedAction } from '../../extension/lib/types.ts';
import { get, harEntry, parse, there } from '../../extension/test/helpers.ts';
import { NODE_MODULES, SPEEDS, html, json, play, projectIn, run } from './browser-project.ts';
import * as clicksPage from './clicks-page.ts';
import { executablePath, serveExtension, skip, shownText } from './panel-page.ts';
import { type Listening, filesUnder, listen } from './proxy.ts';
import { ranOf } from './reading.ts';
import { type Site, build, start } from './site.ts';
import { PASSWORD, checkLocator, until } from './clicks-page.ts';
import { stepsOf, actionsIn } from './browser-shared.ts';
import type { Chain } from './browser-shared.ts';

const TIMES = 5; // how often a run that could go wrong by chance is repeated

let dir: string;
let app: Site;
let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-browser-'));
  if (!process.env.SKIP_BUILD) build();
  [app, extension, browser] = await Promise.all([start(join(dir, 'browser.db'), { AUTH_RATE_LIMIT: 'off' }), serveExtension(), chromium.launch({ executablePath })]);
});

after(async () => {
  await browser?.close();
  await Promise.all([app?.stop(), extension?.stop()]);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const withPage = (address: string, use: (beside: clicksPage.Beside) => Promise<void>): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);

const makeProject = (text: string): string => projectIn(dir, text);

// ---------- the demo ----------

let recorded: Promise<Chain> | undefined; // the chain, recorded once for all the tests

/** Signs in, makes a clock, a room and a key on the demo, and takes the browser test from the panel. No repeated row is used. */
const recordChain = (): Promise<Chain> => (recorded ??= (async () => {
  let result: Chain | undefined;
  await withPage(`${app.base}/sign-in`, async ({ page, panel, begin, toggle, list, save }) => {
    await begin();
    const form = (button: string): Locator => page.locator('form', { has: page.getByRole('button', { name: button }) });
    const used: (Written | undefined)[] = [];
    const step = async (target: Locator, act = () => target.click()): Promise<void> => {
      const { locator, result } = await checkLocator(page, target);
      assert.equal(result, 'right', JSON.stringify(locator));
      used.push(locator);
      await act();
    };
    const type = (target: Locator, text: string): Promise<void> => step(target, async () => {
      await target.click();
      await page.keyboard.type(text);
    });
    await type(page.getByLabel('Password'), PASSWORD);
    await step(form('Sign in').getByRole('button'));
    await page.getByRole('heading', { name: 'Assets and Rooms' }).waitFor();
    await type(form('Create asset').getByLabel('Name'), 'Lobby clock');
    await step(form('Create asset').getByRole('button'));
    await page.getByText('Created Lobby clock').waitFor();
    await type(form('Create room').getByLabel('Name'), 'Boardroom');
    await step(form('Create room').getByRole('button'));
    await page.getByText('Created Boardroom').waitFor();
    await step(page.locator('.keys > summary'));
    await type(form('Create key').getByLabel('Name'), 'Robot');
    await step(form('Create key').getByRole('button'));
    await page.getByText('Created the key Robot').waitFor();
    await step(page.getByRole('checkbox'));
    await page.getByText('This page now calls the API with the key').waitFor();
    await step(page.getByLabel('Type'), async () => {
      await page.getByLabel('Type').focus();
      await page.keyboard.press('v');
    });
    await until(async () => (await list()).some(([text]) => text === 'Choose "Video" in "Type"'), 'the choice');
    await toggle();
    await until(() => panel.locator('#save').isEnabled(), 'the last click');
    await panel.check('input[name=language][value=browser]');
    const text = await panel.locator('#output').inputValue();
    const file = await save();

    assert.deepEqual(actionsIn(file).flatMap((action) => (get(action, 'kind') === 'open' ? [] : [get(action, 'locator')])), used, 'what was recorded at the event');
    result = { text, file, list: await list(), run: await shownText(panel.locator('#run')), note: await shownText(panel.locator('#note')), hint: await shownText(panel.locator('#browser-note')), hasSkipFields: await panel.locator('#skip-fields').isVisible() };
  });
  return there<Chain | undefined>(result, 'the recorded chain');
})());

// ---------- small sites ----------

const SITE = 'http://localhost:3000';
const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 14, 18, 0, 0, seconds * 1000)).toISOString();
type More = Omit<Parameters<typeof harEntry>[0], 'method' | 'url' | 'response'> & { time?: number };
const entry = (seconds: number, method: string, path: string, response: unknown, { time = 5, ...more }: More = {}): Entry => ({ ...harEntry({ method, url: `${SITE}${path}`, response, ...more }), startedDateTime: at(seconds), time });
const role = (kind: string, name: string): Written => ({ by: 'role', role: kind, name });
/** An action `seconds` after the start, with the fields `more`. testOf() takes it only when it is a whole one. */
const action = <Kind extends RecordedAction['kind'], More extends object>(kind: Kind, seconds: number, more: More) => ({ kind, at: at(seconds), page: `${SITE}/sign-in`, ...more });
const click = (seconds: number, name: string) => action('click', seconds, { element: { tag: 'button', name }, locator: role('button', name) });
const typed = action('fill', 2, { element: { tag: 'input', name: 'Password' }, secret: 'QADADDY_PASSWORD', locator: { by: 'label', name: 'Password' } });
const testOf = (entries: Entry[], actions: RecordedAction[]): string =>
  browserTest({ entries, actions: [action('open', 0, {}), ...actions], origins: [], untickedLinks: [], skipFields: [], refusals: { statuses: {}, openCalls: [] }, isCleaned: false }).text;

const ID = '0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab';
const NEW_ID = '9f8e7d6c-bbbb-4ccc-9ddd-ba0987654321';
// The page goes to the next one as soon as the answer is there: without reading it, or after it.
const LEAVING = { 'without reading the answer': "then(() => { location.href = '/home'; })", 'right after reading the answer': "then((r) => r.json()).then(() => { location.href = '/home'; })" };

for (const [name, leave] of Object.entries(LEAVING)) {
  test(`a page that signs in and moves on at once, ${name}: the answer is read every time, and its id is used later`, { skip }, async () => {
    const site = await listen((call, response) => {
      if (call.url === '/api/sign-in') json(response, { user: { id: NEW_ID, name: 'Ann' } });
      else if (call.url.startsWith('/api/')) json(response, { ok: true });
      else if (call.url === '/home') html(response, `<button onclick="fetch('/api/users/${NEW_ID}')">Profile</button>`);
      else html(response, `<label>Password <input type="password"></label><button onclick="fetch('/api/sign-in', { method: 'POST' }).${leave}">Sign in</button>`);
    });
    try {
      const text = testOf([entry(3, 'POST', '/api/sign-in', { user: { id: ID, name: 'Ann' } }), entry(9, 'GET', `/api/users/${ID}`, { ok: true })], [typed, click(2.9, 'Sign in'), click(8.9, 'Profile')]);
      const folder = makeProject(text);

      const { code, printed } = await play(folder, { QADADDY_PASSWORD: 'x', BASE_URL: site.base }, [`--repeat-each=${TIMES}`]);

      assert.equal(code, 0, printed);
      assert.match(printed, new RegExp(`${TIMES} passed`));
      assert.equal(site.received.filter(({ url }) => url === `/api/users/${NEW_ID}`).length, TIMES);
    } finally {
      await site.stop();
    }
  });
}

test('a call that does not come fails after 10 seconds with its method and address', { skip }, async () => {
  const site = await listen((call, response) => html(response, '<button>Save</button>'));
  try {
    const { code, printed } = await play(makeProject(testOf([entry(3, 'POST', '/api/save', {})], [click(2.9, 'Save')])), { BASE_URL: site.base });

    assert.equal(code, 1);
    assert.match(printed, /› Click "Save"/);
    assert.match(printed, /no answer to POST http:\/\/127\.0\.0\.1:\d+\/api\/save/);
  } finally {
    await site.stop();
  }
});

test('an element that is gone, or a field that takes no text, fails at its action, and the password is neither printed nor written', { skip }, async () => {
  const site = await listen((call, response) => html(response, call.url === '/sign-in' ? '<label>Password <input type="password" disabled></label>' : ''));
  const secret = 'never-print-this-1';
  try {
    const folder = makeProject(testOf([], [typed, click(3, 'Sign in')]));
    const { code, printed } = await play(folder, { QADADDY_PASSWORD: secret, BASE_URL: site.base }, ['--reporter=list,./steps.cjs']);

    assert.equal(code, 1);
    assert.match(printed, /› Type the value of QADADDY_PASSWORD in "Password"/);
    assert.match(printed, /element is not enabled/);
    assert.equal(printed.includes(secret), false, printed);
    const written = filesUnder(folder).filter((file) => !file.includes('node_modules')).map((file) => readFileSync(file, 'utf8')).join('\n');
    assert.equal(written.includes(secret), false);

    const gone = await play(makeProject(testOf([entry(3, 'POST', '/api/in', {})], [click(2.9, 'Sign in')])), { BASE_URL: site.base });
    assert.match(gone.printed, /waiting for getByRole\('button', \{ name: 'Sign in', exact: true \}\)/, 'not "the call did not come"');
  } finally {
    await site.stop();
  }
});

test('a click that leads to another address by itself is followed, and else the test opens that address', { skip }, async () => {
  const to = await listen((_call, response) => html(response, '<button>Pay</button>'));
  const from = await listen((call, response) => html(response, call.url === '/sign-in' ? `<button onclick="setTimeout(() => { location.href = '${to.base}/auto'; }, 700)">Go</button><button>Stay</button>` : ''));
  try {
    for (const [name, opened] of [['Go', '/auto'], ['Stay', '/checkout']] as const) {
      const actions = [click(2, name), action('open', 4, { page: 'https://pay.test/checkout' }), { ...click(6, 'Pay'), page: 'https://pay.test/checkout' }];
      const { code, printed } = await play(makeProject(testOf([], actions)), { BASE_URL: from.base, BASE_URL_2: to.base });

      assert.equal(code, 0, printed);
      assert.deepEqual(to.received.map(({ url }) => url).filter((url) => url !== '/favicon.ico'), [opened]);
      to.received.length = 0;
    }
  } finally {
    await Promise.all([from.stop(), to.stop()]);
  }
});

test('a GraphQL call, two calls of one action and an id between them, a form, a 304 and a choice of several run as written', { skip }, async () => {
  const page = `<label>Days <select multiple><option>Mon, early</option><option>Tue</option><option>Wed</option></select></label><label>Nick <input onchange="fetch('/api/check', { method: 'POST' })"></label>
    <button onclick="go()">Create</button><script>
    const send = (operationName) => fetch('/graphql', { method: 'POST', body: JSON.stringify({ operationName, query: 'x' }, null, 2) });
    const go = async () => { await send('Noise'); await send('Add'); const { id } = await (await fetch('/api/rooms', { method: 'POST' })).json(); await fetch('/api/rooms/' + id + '/assets?x=1', { method: 'POST' }); };</script>`;
  const site = await listen((call, response) => {
    if (call.url === '/graphql') json(response, { data: { [String(get(parse(call.body), 'operationName'))]: 1 } });
    else if (call.url === '/api/rooms') json(response, { id: NEW_ID }, 201);
    else if (call.url.startsWith('/api/')) json(response, {});
    else html(response, page);
  });
  const graphql = (seconds: number, name: string) => entry(seconds, 'POST', '/graphql', { data: { [name]: 1 } }, { body: { operationName: name, query: 'x' } });
  const pick = action('select', 1, { element: { tag: 'select', name: 'Days' }, value: 'Mon, early, Wed', values: ['Mon, early', 'Wed'], locator: role('listbox', 'Days') });
  const nick = action('fill', 2, { element: { tag: 'input', name: 'Nick' }, value: 'Ann', leftAt: at(4.94), locator: role('textbox', 'Nick') });
  const entries = [entry(4.95, 'POST', '/api/check', {}), graphql(5.1, 'Add'), entry(5.2, 'POST', '/api/rooms', { id: ID }, { status: 201 }), entry(5.3, 'POST', `/api/rooms/${ID}/assets?x=1`, {})];
  try {
    const { code, printed } = await play(makeProject(testOf(entries, [pick, nick, click(5, 'Create')])), { BASE_URL: site.base }, ['--reporter=json']);

    assert.equal(code, 0, printed);
    assert.deepEqual(stepsOf(printed).at(-1), ['Click "Create"', '2. POST /graphql Add', '3. POST /api/rooms', '4. POST /api/rooms/{rooms3.id}/assets']);
  } finally {
    await site.stop();
  }
});

test('a field that saves itself when it is left, as the last thing that was done: recorded, written and run', { skip }, async () => {
  const site = await listen((call, response) => (call.url.startsWith('/api/') ? json(response, { ok: true }) : html(response, `<label>Nick <input onchange="fetch('/api/save', { method: 'POST' })"></label>`)));
  try {
    await withPage(`${site.base}/`, async ({ page, panel, begin, toggle, list }) => {
      await begin();
      await page.getByLabel('Nick').click();
      await page.keyboard.type('Ann');
      await page.keyboard.press('Tab');
      await until(async () => (await list()).at(-1)?.[1].length === 1, 'the call');
      await toggle();
      await panel.check('input[name=language][value=browser]');

      const { code, printed } = await play(makeProject(await panel.locator('#output').inputValue()), {});

      assert.equal(code, 0, printed);
    });
  } finally {
    await site.stop();
  }
});

test('calls to one address at the same time each keep their own answer, in the order they were sent', { skip }, async () => {
  const ids = [NEW_ID, 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'];
  const page = `<button onclick="go()">Create two</button><button onclick="fetch('/api/rooms/${ids[1]}', { method: 'DELETE' })">Delete</button><script>
    const send = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
    const go = () => { send('/graphql', { operationName: 'Slow' }); send('/graphql', { operationName: 'Fast' }); send('/api/rooms', { n: 0 }); send('/api/rooms', { n: 1 }); };</script>`;
  const site = await listen((call, response) => {
    const body = call.body === '' ? {} : parse(call.body);
    const [operationName, n] = [get(body, 'operationName'), get(body, 'n')];
    const isSlow = operationName === 'Slow' || n === 0;
    const answer = call.url === '/graphql' ? { data: { [String(operationName)]: 1 } } : call.method === 'DELETE' ? {} : { id: ids[Number(n)], [`only${n}`]: 1 };
    if (call.url === '/sign-in') html(response, page);
    else setTimeout(() => json(response, answer), isSlow ? 300 : 0);
  });
  const graphql = (seconds: number, name: string) => entry(seconds, 'POST', '/graphql', { data: { [name]: 1 } }, { body: { operationName: name } });
  const rooms = [ID, 'cccccccc-1111-4222-8333-dddddddddddd'].map((id, n) => entry(3.1 + n / 100, 'POST', '/api/rooms', { id, [`only${n}`]: 1 }, { body: { n } }));
  const entries = [graphql(3, 'Slow'), graphql(3.01, 'Fast'), ...rooms, entry(9, 'DELETE', '/api/rooms/cccccccc-1111-4222-8333-dddddddddddd', {})];
  try {
    const { code, printed } = await play(makeProject(testOf(entries, [click(2.9, 'Create two'), click(8.9, 'Delete')])), { BASE_URL: site.base }, [`--repeat-each=${TIMES}`]);

    assert.equal(code, 0, printed);
  } finally {
    await site.stop();
  }
});

// ---------- calls that come earlier or later than in the recording ----------

// A page that loads its lists one second after it opens, by GET and by a POST that only reads, and sends two calls on timers.
const OLD = { id: ID, name: 'Old' };
const NEW = { id: NEW_ID, name: 'New' };
function timedSite(broken = ''): Promise<Listening> {
  const rooms = [OLD];
  const page = `<button onclick="fetch('/api/menu')">Menu</button><button onclick="${broken === 'no write' ? '' : "fetch('/api/save', { method: 'POST' })"}">Save</button>
    <button onclick="fetch('/api/done', { method: 'POST' })">Done</button><button onclick="create()">Create</button><button onclick="remove(1)">Delete new</button><button onclick="remove(0)">Delete old</button><script>
    let rooms = [];
    const list = async () => { rooms = (await (await fetch('/api/rooms')).json()).data; };
    const create = async () => { await fetch('/api/rooms', { method: 'POST' }); await list(); };
    const remove = (at) => fetch('/api/rooms/' + rooms[at].id, { method: 'DELETE' });
    setTimeout(() => { list(); fetch('/api/search', { method: 'POST' }); }, 1000);
    setTimeout(() => fetch('/api/ping', { method: 'POST' }), 3000);
    setTimeout(() => fetch('/api/late', { method: 'POST' }), 7000);</script>`;
  return listen((call, response) => {
    if (call.url === '/sign-in') html(response, page);
    else if (call.method === 'POST' && call.url === '/api/rooms') setTimeout(() => { rooms.push(NEW); json(response, {}, 201); }, 1500);
    else if (call.url === '/api/rooms') json(response, { data: [...rooms] });
    else if (call.url === '/api/search') json(response, broken === 'no field' ? {} : { hits: 1 }, broken === 'other status' ? 500 : 200);
    else json(response, {});
  });
}

// As a person was recorded on it: the click came just before the lists, and the timers fell under clicks that have nothing to do with them.
const lists = [entry(1.02, 'GET', '/api/rooms', { data: [OLD] }), entry(1.03, 'POST', '/api/search', { hits: 1 })];
const TIMED = testOf([entry(0.82, 'GET', '/api/menu', {}), ...lists, entry(2.52, 'POST', '/api/save', {}), entry(3.02, 'POST', '/api/ping', {}), entry(4.02, 'POST', '/api/done', {}), entry(7.02, 'POST', '/api/late', {})],
  [click(0.8, 'Menu'), click(2.5, 'Save'), click(4, 'Done')]);

for (const [speed, env] of Object.entries(SPEEDS)) {
  test(`a ${speed} run passes on a page that makes calls on load and on timers, and does not wait for one that is far away`, { skip }, async () => {
    const site = await timedSite();
    try {
      const startedAt = Date.now();
      const { code, printed } = await play(makeProject(TIMED), { BASE_URL: site.base, ...env }, ['--reporter=json']);

      assert.equal(code, 0, printed);
      assert.deepEqual(stepsOf(printed).map(([title]) => title).slice(1), ['Click "Menu"', 'Click "Save"', 'Click "Done"']);
      assert.ok(speed === 'slow' || Date.now() - startedAt < 7_000, `it took ${Date.now() - startedAt} ms`);
    } finally {
      await site.stop();
    }
  });

  const BROKEN: Record<string, [name: string, message: RegExp]> = { 'no write': ['Save', /no answer to POST .*\/api\/save/], 'other status': ['Menu', /Expected: 200\s+Received: 500/], 'no field': ['Menu', /"hits is missing"/] };
  for (const [broken, [name, message]] of Object.entries(BROKEN)) {
    test(`a ${speed} run on that page still fails at the right step when there is ${broken}`, { skip }, async () => {
      const site = await timedSite(broken);
      try {
        const { code, printed } = await play(makeProject(TIMED), { BASE_URL: site.base, ...env });

        assert.equal(code, 1);
        assert.match(printed, new RegExp(`› Click "${name}"`));
        assert.match(printed, message);
      } finally {
        await site.stop();
      }
    });
  }

  test(`a ${speed} run takes an id from the answer after the write, not from the one that the page loads by itself`, { skip }, async () => {
    const site = await timedSite();
    const rooms = `/api/rooms/${ID}`;
    const made = [...lists, entry(5, 'POST', '/api/rooms', {}, { status: 201, time: 1500 }), entry(6.6, 'GET', '/api/rooms', { data: [OLD, { id: NEW_ID.replace('9f', '8a'), name: 'New' }] }), entry(9, 'DELETE', `/api/rooms/${NEW_ID.replace('9f', '8a')}`, {})];
    try {
      const created = await play(makeProject(testOf(made, [click(4.9, 'Create'), click(8.9, 'Delete new')])), { BASE_URL: site.base, ...env });
      assert.equal(created.code, 0, created.printed);

      // An id of the list that the page loads by itself, recorded under the click that came just before it.
      const loaded = [entry(0.82, 'GET', '/api/menu', {}), ...lists, entry(5, 'DELETE', rooms, {})];
      const deleted = await play(makeProject(testOf(loaded, [click(0.8, 'Menu'), click(4.9, 'Delete old')])), { BASE_URL: site.base, ...env });
      assert.equal(deleted.code, 0, deleted.printed);
      assert.deepEqual(site.received.filter(({ method }) => method === 'DELETE').map(({ url }) => url), [`/api/rooms/${NEW_ID}`, rooms]);
    } finally {
      await site.stop();
    }
  });
}

// The sign-in leads to a page that reads and notes something every 12 seconds. The clicks came right before the timer fired. The page
// before it notes the same thing every 5 seconds, and on the new page a button does.
function homeSite(isBroken = false): Promise<Listening> {
  const every = (seconds: number, calls: string) => `<script>setInterval(() => { ${calls} }, ${seconds * 1000});</script>`;
  const note = "fetch('/api/note', { method: 'POST' })";
  return listen((call, response) => {
    if (call.url.startsWith('/api/')) json(response, {});
    else if (call.url === '/home') html(response, `<button onclick="fetch('/api/menu')">Menu</button><button onclick="fetch('/api/more')">More</button><button onclick="${isBroken ? '' : note}">Note</button>${every(12, "fetch('/api/unread')")}`);
    else html(response, `<button onclick="fetch('/api/sign-in', { method: 'POST' }).then(() => { location.href = '/home'; })">Sign in</button>${every(5, note)}`);
  });
}
const atHome = (seconds: number, name: string) => ({ ...click(seconds, name), page: `${SITE}/home` });
const HOME = testOf([
  ...[5, 10].map((seconds) => entry(seconds, 'POST', '/api/note', {})), entry(13, 'POST', '/api/sign-in', {}), ...[25.3, 37.3, 49.3, 61.3].map((seconds) => entry(seconds, 'GET', '/api/unread', {})),
  entry(49.28, 'GET', '/api/menu', {}), entry(61.28, 'GET', '/api/more', {}), entry(70, 'POST', '/api/note', {}),
], [click(12.9, 'Sign in'), atHome(49.27, 'Menu'), atHome(61.27, 'More'), atHome(69.9, 'Note')]);

for (const [speed, env] of Object.entries(SPEEDS)) {
  test(`a ${speed} run does not wait for a timer of the page behind the sign-in that fired right after a click, and still checks what a click there makes`, { skip }, async () => {
    const [site, broken] = await Promise.all([homeSite(), homeSite(true)]);
    const folder = makeProject(HOME);
    try {
      const { code, printed } = await play(folder, { BASE_URL: site.base, ...env });
      assert.equal(code, 0, printed);
      assert.doesNotMatch(HOME, /api\/unread/);

      const failed = await play(folder, { BASE_URL: broken.base, ...env });
      assert.equal(failed.code, 1);
      assert.match(failed.printed, /› Click "Note"/);
      assert.match(failed.printed, /no answer to POST .*\/api\/note/);
    } finally {
      await Promise.all([site.stop(), broken.stop()]);
    }
  });
}

test('a list that is read after one write, while another write is still under way, is taken as it comes', { skip }, async () => {
  const site = await listen((call, response) => {
    if (call.url === '/sign-in') html(response, `<button onclick="go()">Create</button><button onclick="fetch('/api/rooms/' + room)">Show</button><script>let room;
      const go = async () => { const created = fetch('/api/create', { method: 'POST' }); fetch('/api/audit', { method: 'POST' }); await created; room = (await (await fetch('/api/rooms')).json()).data[0].id; };</script>`);
    else if (call.url === '/api/audit') setTimeout(() => json(response, {}), 1500);
    else json(response, call.url === '/api/rooms' ? { data: [{ ...NEW, name: 'Hall' }] } : {});
  });
  const made = [entry(3, 'POST', '/api/create', {}, { body: { name: 'Hall' } }), entry(3.01, 'POST', '/api/audit', {}, { time: 1500 }), entry(3.05, 'GET', '/api/rooms', { data: [{ ...OLD, name: 'Hall' }] }), entry(9, 'GET', `/api/rooms/${ID}`, {})];
  try {
    const { code, printed } = await play(makeProject(testOf(made, [click(2.9, 'Create'), click(8.9, 'Show')])), { BASE_URL: site.base });

    assert.equal(code, 0, printed);
  } finally {
    await site.stop();
  }
});

// ---------- types ----------

test('the written tests pass a strict type check', { skip }, async () => {
  const folder = join(dir, 'types');
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  const elsewhere = action('open', 9, { page: 'https://pay.test/a' });
  const all = [typed, click(2.9, 'Sign in'), action('frame', 3, { element: { tag: 'iframe', name: 'x' } }), { ...click(4, 'Add'), locator: { ...role('button', 'Add'), nth: 1 } }, elsewhere];
  const texts = [
    (await recordChain()).text,
    testOf([], all),
    testOf([entry(3, 'POST', '/api/a', { id: ID }), entry(3.1, 'POST', `/api/a/${ID}`, { id: 1 }), entry(3.2, 'POST', '/api/c', '', { status: 204 })], all),
    testOf([entry(3, 'POST', '/api/a', '', { status: 204 })], all),
    testOf(['a', 'b'].map((type, at) => entry(3 + at / 10, 'GET', `/api/a?type=${type}`, { [type]: 1 })), [click(2.9, 'Go')]),
    testOf([entry(1, 'GET', '/api/rooms', { data: [OLD] }), entry(5, 'DELETE', `/api/rooms/${ID}`, {})], [{ ...click(4.9, 'Delete'), row: { rows: [{ kind: 'li', in: 'text', id: ID }], locator: role('button', 'Delete') } }]),
    testOf([entry(1, 'GET', '/api/r', { data: [OLD] }), entry(3, 'POST', '/api/r', '', { status: 204 }), entry(3.1, 'GET', '/api/r', { data: [NEW, OLD] }), entry(5, 'POST', '/graphql', {}, { body: { query: '{ a }' } })], [
      { ...click(2.9, 'Go'), dialogs: [{ type: 'confirm', isAccepted: true, at: at(2.95) }] }, { ...click(4.9, 'Open'), row: { rows: [{ kind: 'li', in: 'text', id: NEW_ID }], locator: role('button', 'Open') } }, { ...click(6, 'Add'), locator: { ...role('button', 'Add'), nth: 1, of: 2 } },
    ]),
  ];
  texts.forEach((text, index) => writeFileSync(join(folder, `clicks-${index}.spec.ts`), text));
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noUnusedLocals: true, noEmit: true, skipLibCheck: true, module: 'nodenext', types: [] }, include: ['*.spec.ts'],
  }));

  const result = await ranOf(run(process.execPath, [join(NODE_MODULES, 'typescript/bin/tsc'), '-p', folder]));

  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});
