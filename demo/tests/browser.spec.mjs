// The browser test, from the recording to the run: a chain is recorded on the demo site in a real Chromium, the fourth
// output of the panel is saved in a Playwright project and started with the real test runner. Then against answers that
// changed, and against small sites that move on at once, never answer or have lost an element.
// Run alone:   node --test tests/browser.spec.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { browserTest, fromHar } from '../../extension/lib/recording.ts';
import { harEntry } from '../../extension/test/helpers.ts';
import * as clicksPage from './clicks-page.mjs';
import { executablePath, serveExtension, skip } from './panel-page.mjs';
import { changedSite, filesUnder, listen } from './proxy.mjs';
import { build, start } from './site.mjs';

const { PASSWORD, checkLocator, create, signIn, surveyLocators, surveyRows, until } = clicksPage;
const run = promisify(execFile);
const NODE_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url));
const { PASSWORD: ignored, EMAIL: alsoIgnored, ...cleanEnv } = process.env;
const SIGNED_OUT = 'This browser test starts signed out. Record from the sign-in page.';
const TIMES = 5; // how often a run that could go wrong by chance is repeated

let dir;
let app;
let extension;
let browser;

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

const withPage = (address, use) => clicksPage.withPage({ browser, extension }, address, use);

// Prints each step with the words the HTML report has for it, such as: Fill "Lobby clock" getByPlaceholder('Lobby clock').
const STEPS_REPORTER = `module.exports = class { printsToStdio() { return true; } onStepBegin(test, result, step) { console.log(step.title); } onTestEnd(test, { errors }) { console.log(errors.map(({ message }) => message).join()); } };`;

/** A new Playwright project that holds `text` as its test. */
function makeProject(text) {
  const folder = join(dir, randomUUID());
  mkdirSync(join(folder, 'tests'), { recursive: true });
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  writeFileSync(join(folder, 'playwright.config.ts'), "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', use: { launchOptions: { slowMo: Number(process.env.SLOW_MS ?? 0) } } });\n");
  writeFileSync(join(folder, 'steps.cjs'), STEPS_REPORTER);
  writeFileSync(join(folder, 'tests/clicks.spec.ts'), text);
  return folder;
}

async function play(folder, env, args = []) {
  const cli = join(NODE_MODULES, '@playwright/test/cli.js');
  const result = await run(process.execPath, [cli, 'test', 'clicks.spec.ts', ...args], { cwd: folder, env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: 'never', ...env } })
    .then((output) => ({ ...output, code: 0 }), (error) => error);
  return { code: result.code, printed: `${result.stdout}${result.stderr}` };
}

/** The steps of the last run as the JSON report has them: [title, ...titles of the steps in it]. */
const stepsOf = (printed) => JSON.parse(printed).suites[0].specs[0].tests[0].results[0].steps.map(({ title, steps = [] }) => [title, ...steps.map((step) => step.title)]);

// ---------- the demo ----------

let recorded; // the chain, recorded once for all the tests: { text, run, file, list }

/** Signs in, makes a clock, a room and a key on the demo, and takes the browser test from the panel. No repeated row is used. */
const recordChain = () => (recorded ??= (async () => {
  let result;
  await withPage(`${app.base}/sign-in`, async ({ page, panel, begin, toggle, list, save }) => {
    await begin();
    const form = (button) => page.locator('form', { has: page.getByRole('button', { name: button }) });
    const used = [];
    const step = async (target, act = () => target.click()) => {
      const { locator, result } = await checkLocator(page, target);
      assert.equal(result, 'right', JSON.stringify(locator));
      used.push(locator);
      await act();
    };
    const type = (target, text) => step(target, async () => {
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

    assert.deepEqual(JSON.parse(file).log._QADaddy.actions.flatMap(({ kind, locator }) => (kind === 'open' ? [] : [locator])), used, 'what was recorded at the event');
    result = { text, file, list: await list(), run: await panel.locator('#run').innerText(), note: await panel.locator('#note').innerText(), hint: await panel.locator('#browser-note').innerText(), hasSkipFields: await panel.locator('#skip-fields').isVisible() };
  });
  return result;
})());

test('a chain recorded on the demo: each locator finds the one element that was used, and the browser test passes on its first run and on the next', { skip }, async () => {
  const { text, run: shown, note, hint, hasSkipFields } = await recordChain();
  const folder = makeProject(text);

  assert.match(shown, /^Save as clicks\.spec\.ts in the test folder of your project .*PASSWORD='\.\.\.' npx playwright test clicks\.spec\.ts$/);
  assert.equal(note, '');
  assert.match(hint, /is found by the id of its record\. The file keeps that id and nothing else of the row\./);
  assert.equal(hasSkipFields, true);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const { code, printed } = await play(folder, { PASSWORD }, ['--reporter=json']);

    assert.equal(code, 0, printed);
    const steps = stepsOf(printed);
    assert.equal(steps.length, 12);
    assert.deepEqual(steps.find(([title]) => title === 'Click "Create room"'), ['Click "Create room"']);
  }
  assert.match(text, /`POST \$\{BASE_URL\}\/api\/rooms`/);
  assert.match(text, /`POST \$\{BASE_URL\}\/api\/auth\/sign-in\/email`/);
  assert.match(text, /`POST \$\{BASE_URL\}\/api\/auth\/api-key\/create`/);
});

test('every element of the demo that can be used has a locator that finds it alone', { skip }, async () => {
  await withPage(`${app.base}/sign-in`, async ({ page, begin }) => {
    await begin();
    const all = [await surveyLocators(page)];
    await signIn(page);
    await create(page, 'Lobby clock', 'Create asset');
    await create(page, 'Boardroom', 'Create room');
    await page.locator('.keys > summary').click();
    all.push(await surveyLocators(page));
    const { data } = await (await page.request.get(`${app.base}/api/rooms`)).json();
    const rows = await surveyRows(page, new Set(data.map(({ id }) => id)));
    assert.ok(rows.some(({ kind, places, isKnown, result }) => kind === 'li' && places.includes('text') && isKnown && result === 'right'), JSON.stringify(rows));
    assert.deepEqual(rows.filter(({ result }) => ['none', 'several', 'wrong'].includes(result)), []);

    assert.ok(all[0].length >= 8 && all[1].length >= 30, `${all.map(({ length }) => length)}`);
    assert.deepEqual(all.flat().filter(({ result }) => result !== 'right'), []);
  });
});

const isCall = (call, method, url) => call.method === method && call.url === url;
/** A site before the demo that passes pages on as they are, and JSON answers through `change`. */
const changedDemo = (change) => changedSite(app, change);

test('when an answer loses a field, the browser test fails at the action that made the call and names the field, and prints no value', { skip }, async () => {
  const { text } = await recordChain();
  const proxy = await changedDemo((call, json) => {
    const { assetIds, ...room } = json.data ?? {};
    return isCall(call, 'POST', '/api/rooms') ? { data: room } : json;
  });
  try {
    const folder = makeProject(text);
    const { code, printed } = await play(folder, { PASSWORD, BASE_URL: proxy.base });

    assert.equal(code, 1);
    assert.match(printed, /› Click "Create room"/);
    assert.match(printed, /fields that changed since the recording/);
    assert.match(printed, /"data\.assetIds is missing"/);
    const given = new Set(proxy.answers.join('\n').match(/[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32,}/g));
    assert.ok(given.size >= 4);
    for (const value of [...given, PASSWORD]) assert.equal(printed.includes(value), false, `${value} is printed`);
  } finally {
    await proxy.stop();
  }
});

test('when an answer has another status, the browser test fails at its action and shows what the server said', { skip }, async () => {
  const { text } = await recordChain();

  const folder = makeProject(text);
  const { code, printed } = await play(folder, { PASSWORD: 'wrong-password' });

  assert.equal(code, 1);
  assert.match(printed, /› Click "Sign in"/);
  assert.match(printed, /The server answered 401: .*Invalid email or password/);
  const written = filesUnder(join(folder, 'test-results')).map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.match(written, /textbox "Password"/, 'the picture of the page that Playwright writes');
  assert.doesNotMatch(printed + written, /wrong-password/);
});

test('the password is in no step title: the HTML report shows those, also of a run that passed', { skip }, async () => {
  const { text } = await recordChain();

  const { code, printed } = await play(makeProject(text), { PASSWORD }, ['--reporter=./steps.cjs']);

  assert.equal(code, 0, printed);
  assert.match(printed, /Fill "Lobby clock"/, 'the report has what else was typed');
  assert.equal(printed.includes(PASSWORD), false);
});

test('the password is in no locator, not in the saved file and not in the browser test, with Redact secrets on or off', { skip }, async () => {
  const { text, file } = await recordChain();
  const recording = fromHar(file);

  assert.equal(file.includes(PASSWORD), false);
  assert.equal(text.includes(PASSWORD), false);
  assert.equal(JSON.stringify(recording.actions).includes(PASSWORD), false);
  assert.equal(browserTest(recording, { redact: true }).text, text, 'the reopened file gives the same test');
  assert.equal(browserTest(recording, { redact: false }).text.includes(PASSWORD), false);
});

test('the browser test is the fourth output: it is missing when the box was off, and says why', { skip }, async () => {
  await withPage(`${app.base}/sign-in`, async ({ page, panel, toggle, begin, save }) => {
    const output = () => panel.locator('#output').inputValue();
    await panel.check('input[name=language][value=browser]');
    await panel.uncheck('#clicks');
    await toggle();
    await toggle();
    assert.equal(await output(), '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n');
    assert.equal(await panel.locator('#run').innerText(), '');

    await signIn(page);
    await panel.check('#clicks');
    await begin();
    await create(page, 'Late room', 'Create room');
    await until(async () => (await output()).includes('Click \\"Create room\\"'), 'the test');
    assert.equal(await panel.locator('#note').innerText(), SIGNED_OUT);
    await panel.check('input[name=language][value=playwright]');
    assert.match(await panel.locator('#note').innerText(), /the script will need COOKIE/, 'the API test has a variable for that');
    assert.equal(await panel.locator('#browser-note').innerText(), '');

    await toggle();
    await until(() => panel.locator('#save').isEnabled(), 'the last click');
    const { log } = JSON.parse(await save());
    const old = { log: { ...log, _QADaddy: { ...log._QADaddy, actions: log._QADaddy.actions.map(({ locator, ...action }) => action) } } };
    await panel.check('input[name=language][value=browser]');
    await panel.locator('#file').setInputFiles({ name: 'old.har.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(old)) });
    await until(async () => (await output()).startsWith('// No browser test: 2 of the 2 recorded actions have no locator'), 'the comment');
  });
});

// ---------- small sites ----------

const SITE = 'http://localhost:3000';
const at = (seconds) => new Date(Date.UTC(2026, 11, 14, 18, 0, 0, seconds * 1000)).toISOString();
const entry = (seconds, method, path, response, { time = 5, ...more } = {}) => ({ ...harEntry({ method, url: `${SITE}${path}`, response, ...more }), startedDateTime: at(seconds), time });
const role = (kind, name) => ({ by: 'role', role: kind, name });
const action = (kind, seconds, more = {}) => ({ kind, at: at(seconds), page: `${SITE}/sign-in`, ...more });
const click = (seconds, name) => action('click', seconds, { element: { tag: 'button', name }, locator: role('button', name) });
const typed = action('fill', 2, { element: { tag: 'input', name: 'Password' }, secret: 'PASSWORD', locator: { by: 'label', name: 'Password' } });
const testOf = (entries, actions) => browserTest({ entries, actions: [action('open', 0), ...actions], origins: [], untickedLinks: [], skipFields: [], isCleaned: false }).text;
const html = (response, body) => response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>${body}`);
const json = (response, body, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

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

      const { code, printed } = await play(folder, { PASSWORD: 'x', BASE_URL: site.base }, [`--repeat-each=${TIMES}`]);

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
    const { code, printed } = await play(folder, { PASSWORD: secret, BASE_URL: site.base }, ['--reporter=list,./steps.cjs']);

    assert.equal(code, 1);
    assert.match(printed, /› Type the value of PASSWORD in "Password"/);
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
  const [from, to] = [{}, {}];
  Object.assign(to, await listen((call, response) => html(response, '<button>Pay</button>')));
  Object.assign(from, await listen((call, response) => html(response, call.url === '/sign-in' ? `<button onclick="setTimeout(() => { location.href = '${to.base}/auto'; }, 700)">Go</button><button>Stay</button>` : '')));
  try {
    for (const [name, opened] of [['Go', '/auto'], ['Stay', '/checkout']]) {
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
    if (call.url === '/graphql') json(response, { data: { [JSON.parse(call.body).operationName]: 1 } });
    else if (call.url === '/api/rooms') json(response, { id: NEW_ID }, 201);
    else if (call.url.startsWith('/api/')) json(response, {});
    else html(response, page);
  });
  const graphql = (seconds, name) => entry(seconds, 'POST', '/graphql', { data: { [name]: 1 } }, { body: { operationName: name, query: 'x' } });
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
      await until(async () => (await list()).at(-1)[1].length === 1, 'the call');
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
    const body = call.body === '' ? {} : JSON.parse(call.body);
    const isSlow = body.operationName === 'Slow' || body.n === 0;
    const answer = call.url === '/graphql' ? { data: { [body.operationName]: 1 } } : call.method === 'DELETE' ? {} : { id: ids[body.n], [`only${body.n}`]: 1 };
    if (call.url === '/sign-in') html(response, page);
    else setTimeout(() => json(response, answer), isSlow ? 300 : 0);
  });
  const graphql = (seconds, name) => entry(seconds, 'POST', '/graphql', { data: { [name]: 1 } }, { body: { operationName: name } });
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
function timedSite(broken = '') {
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
const SPEEDS = { fast: {}, slow: { SLOW_MS: '1300' } };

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

  const BROKEN = { 'no write': ['Save', /no answer to POST .*\/api\/save/], 'other status': ['Menu', /Expected: 200\s+Received: 500/], 'no field': ['Menu', /"hits is missing"/] };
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
function homeSite(isBroken = false) {
  const every = (seconds, calls) => `<script>setInterval(() => { ${calls} }, ${seconds * 1000});</script>`;
  const note = "fetch('/api/note', { method: 'POST' })";
  return listen((call, response) => {
    if (call.url.startsWith('/api/')) json(response, {});
    else if (call.url === '/home') html(response, `<button onclick="fetch('/api/menu')">Menu</button><button onclick="fetch('/api/more')">More</button><button onclick="${isBroken ? '' : note}">Note</button>${every(12, "fetch('/api/unread')")}`);
    else html(response, `<button onclick="fetch('/api/sign-in', { method: 'POST' }).then(() => { location.href = '/home'; })">Sign in</button>${every(5, note)}`);
  });
}
const atHome = (seconds, name) => ({ ...click(seconds, name), page: `${SITE}/home` });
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

// ---------- rows ----------

test('the chain with Add on the demo passes 20 times on one database, with ever more rooms of one name', { skip }, async () => {
  const site = await start(join(dir, 'rows.db'), { AUTH_RATE_LIMIT: 'off' });
  try {
    let text;
    await withPage(`${site.base}/sign-in`, async ({ page, panel, begin, toggle, seen, save }) => {
      await begin();
      await signIn(page);
      await create(page, 'Lobby clock', 'Create asset');
      await create(page, 'Boardroom', 'Create room');
      const card = page.locator('li.card', { hasText: 'Boardroom' });
      await card.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByText('Added to Boardroom').waitFor();
      await card.getByText('Share this room').click();
      await card.getByRole('button', { name: 'Create invite' }).click();
      await card.getByRole('button', { name: 'Revoke' }).click();
      await page.getByText('Revoked an invite to Boardroom').waitFor();
      await seen('Click "Revoke"');
      await toggle();
      await until(() => panel.locator('#save').isEnabled(), 'the last click');
      await panel.check('input[name=language][value=browser]');
      text = await panel.locator('#output').inputValue();
      const { actions } = JSON.parse(await save()).log._QADaddy;
      assert.deepEqual(actions.filter(({ row }) => row).map(({ element, row }) => [element.name, row.rows.length]), [['Add', 1], ['Share this room', 1], ['Create invite', 1], ['Revoke', 1]]);
      assert.equal(browserTest(fromHar(await save())).text, text);
    });
    const { code, printed } = await play(makeProject(text), { PASSWORD }, ['--repeat-each=20', '--workers=2']);

    assert.equal(code, 0, printed);
    assert.match(printed, /20 passed/);
  } finally {
    await site.stop();
  }
});

/** Records `use(page)` on a small site, writes the test and gives its text and the calls the recording made. `api` is the address of its API, if that is another one. */
async function recordOnSite(site, use, api = '') {
  let text;
  await withPage(`${site.base}/`, async ({ page, panel, begin, toggle }) => {
    if (api) await panel.fill('#origins', `${site.base}, ${api}`);
    await begin();
    await page.reload(); // what the page loaded before the recording is in no recorded answer
    await page.getByRole('button').first().waitFor();
    await page.waitForLoadState('networkidle');
    await use(page);
    await sleep(500); // the last calls reach the panel
    await toggle();
    await until(() => panel.locator('#save').isEnabled(), 'the last click');
    await panel.check('input[name=language][value=browser]');
    text = await panel.locator('#output').inputValue();
  });
  return { text, made: site.received.splice(0).filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${url}`) };
}
const writesOf = (site) => site.received.splice(0).filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${url}`);

const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
/** A site with a list of records, whose newest comes first. POST gives no id. `row(record)` is the HTML of one, `press` does its write. */
async function listSite(row, { count = 4, around = '<ul id="list"></ul>', draw = 'list.innerHTML = records.map(row).join("");' } = {}) {
  const records = Array.from({ length: count }, (_, n) => ({ id: uuid(n + 1), name: 'Same' }));
  const site = await listen((call, response) => {
    if (call.url === '/api/records' && call.method === 'POST') {
      records.unshift({ id: uuid(records.length + 1), name: 'Same' });
      json(response, {}, 204);
    } else if (call.url === '/api/records') json(response, { data: [...records] });
    else if (call.url.startsWith('/api/')) json(response, {});
    else html(response, `<button onclick="make()">New</button>${around}<script>let records = []; const list = document.querySelector('#list'); const row = ${row};
      const press = (id) => fetch('/api/records/' + id, { method: 'PUT' });
      const load = async () => { records = (await (await fetch('/api/records')).json()).data; ${draw} };
      const make = async () => { await fetch('/api/records', { method: 'POST' }); await load(); }; load();</script>`);
  });
  return { ...site, records };
}
const onlyOne = (id) => `[data-record="${id}"]`;

// Where the id of a row can be, and what is clicked: [the row, the target in the row of `id`].
const LISTS = {
  'in its text': ["(r) => `<li data-x=\"1\"><b>${r.name}</b><i>${r.id}</i><button onclick=\"press('${r.id}')\">Open</button></li>`", (id) => `li:has-text("${id}") button`],
  'in a link': ["(r) => `<li><a href=\"#/records/${r.id}/edit\">${r.name}</a><button onclick=\"press('${r.id}')\">Open</button></li>`", (id) => `li:has([href*="${id}"]) button`],
  'in an attribute of the row': ["(r) => `<li data-record=\"${r.id}\">${r.name}<button onclick=\"press('${r.id}')\">Open</button></li>`", (id) => `${onlyOne(id)} button`],
  'in a test id of the button itself': ["(r) => `<div>${r.name}<button data-testid=\"open-${r.id}\" onclick=\"press('${r.id}')\">Open</button></div>`", (id) => `[data-testid="open-${id}"]`],
  'in a row that is clicked itself': ["(r) => `<li data-record=\"${r.id}\" onclick=\"press('${r.id}')\"><span>${r.name}</span> <small>${Math.random()}</small></li>`", (id) => `${onlyOne(id)} small`],
};

for (const [name, [row, target]] of Object.entries(LISTS)) {
  test(`with the id ${name}, an old record is found again and a new one is the new one, also with more records in front`, { skip }, async () => {
    const site = await listSite(row);
    try {
      const { text, made } = await recordOnSite(site, async (page) => {
        await page.locator(target(uuid(2))).click();
        await page.getByRole('button', { name: 'New' }).click();
        await page.locator(target(uuid(5))).click();
      });
      assert.deepEqual(made, [`PUT /api/records/${uuid(2)}`, 'POST /api/records', `PUT /api/records/${uuid(5)}`]);

      for (let run = 1; run <= 2; run += 1) {
        const { code, printed } = await play(makeProject(text), {});
        assert.equal(code, 0, printed);
        assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(2)}`, 'POST /api/records', `PUT /api/records/${uuid(5 + run)}`]);
      }
    } finally {
      await site.stop();
    }
  });
}

test('a list that draws only the rows in sight is scrolled until the row is there', { skip }, async () => {
  const site = await listSite("(r) => `<div role=\"row\" data-record=\"${r.id}\" style=\"height:30px\">${r.name}<button onclick=\"press('${r.id}')\">Open</button></div>`", {
    count: 300,
    around: '<div id="scroll" style="height:200px;overflow:auto"><div id="list" style="position:relative"></div></div><div style="height:60px;overflow:auto"><div role="row" style="height:200px">Another list</div></div>',
    draw: `const box = document.querySelector('#scroll'); const show = () => { const from = Math.floor(box.scrollTop / 30); list.style.height = records.length * 30 + 'px'; list.innerHTML = '<div style="position:absolute;top:' + from * 30 + 'px">' + records.slice(from, from + 8).map(row).join('') + '</div>'; }; box.onscroll = show; show();`,
  });
  try {
    const { text } = await recordOnSite(site, async (page) => {
      await page.locator('#scroll').evaluate((box) => { box.scrollTop = 4_000; });
      await page.locator(`${onlyOne(uuid(136))} button`).click();
    });
    const { code, printed } = await play(makeProject(text), {});

    assert.equal(code, 0, printed);
    assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(136)}`]);
  } finally {
    await site.stop();
  }
});

for (const broken of ['', 'status', 'field']) {
  test(`on a page that opens with a small write and reads, the reads are checked${broken && `: the test fails when one has another ${broken}`}`, { skip }, async () => {
    let isBroken = false;
    const site = await listen((call, response) => {
      if (call.url === '/api/me') json(response, isBroken && broken === 'field' ? {} : { name: 'Ann' }, isBroken && broken === 'status' ? 500 : 200);
      else if (call.url.startsWith('/api/')) json(response, { ok: true });
      else html(response, "<button onclick=\"fetch('/api/visited', { method: 'POST' }); fetch('/api/me'); fetch('/api/plan')\">Open</button>");
    });
    try {
      const { text } = await recordOnSite(site, (page) => page.getByRole('button').click());
      isBroken = true;
      const { code, printed } = await play(makeProject(text), {});

      assert.equal(code, broken === '' ? 0 : 1, printed);
      if (broken) assert.match(printed, /› Click "Open" › \d+\. GET \/api\/me/);
    } finally {
      await site.stop();
    }
  });
}

test('a page that notes each visit and reads one GraphQL list for two teams: no record counts as a new one, and the same row is opened', { skip }, async () => {
  const teams = { a: [1], b: [3, 2] };
  const site = await listen((call, response) => {
    if (call.url === '/graphql') json(response, { data: { list: (teams[JSON.parse(call.body).variables.team] ?? []).map((n) => ({ id: uuid(n), type: 'room' })) } });
    else if (call.url.startsWith('/api/')) json(response, {});
    else html(response, `<button onclick="show('b')">Other team</button><ul id="list"></ul><script>
      const send = async (query, variables) => (await fetch('/graphql', { method: 'POST', body: JSON.stringify({ operationName: 'List', query, variables }) })).json();
      const show = async (team) => { send('mutation List { visited }', { type: 'room' }); const { data } = await send('query List { list { id } }', { team });
        list.innerHTML = data.list.map(({ id }) => '<li>' + id + '<button onclick="fetch(\\'/api/records/' + id + '\\', { method: \\'PUT\\' })">Open</button></li>').join(''); };
      show('a');</script>`);
  });
  try {
    const { text, made } = await recordOnSite(site, async (page) => {
      await page.getByRole('button', { name: 'Other team' }).click();
      await page.locator('li', { hasText: uuid(2) }).getByRole('button').click();
    });
    assert.ok(made.includes(`PUT /api/records/${uuid(2)}`));
    teams.b = [4, 3, 2]; // somebody made one meanwhile
    site.received.length = 0;
    const { code, printed } = await play(makeProject(text), {});

    assert.equal(code, 0, printed);
    assert.equal(writesOf(site).at(-1), `PUT /api/records/${uuid(2)}`);
    assert.match(text, /nothing says that the write made it/);
  } finally {
    await site.stop();
  }
});

test('a row of a list that has a hidden copy is found by its id, and one without an id by its number', { skip }, async () => {
  // A button is found by its role, and Playwright looks for those only outside of hidden parts. A text is found everywhere.
  const site = await listSite("(r) => `<li data-record=\"${r.id}\">${r.name}<i onclick=\"press('${r.id}')\">Open</i></li><li><i onclick=\"press('none')\">Plain</i></li>`", {
    count: 3, around: '<div aria-hidden="true"><ul id="copy"></ul></div><ul id="list"></ul>',
    draw: "copy.innerHTML = list.innerHTML = records.map(row).join('');",
  });
  try {
    const { text } = await recordOnSite(site, async (page) => {
      await page.locator(`#list ${onlyOne(uuid(2))} i`).click();
      await page.locator('#list i', { hasText: 'Plain' }).nth(1).click();
    });
    site.received.length = 0;
    const { code, printed } = await play(makeProject(text), {});

    assert.equal(code, 0, printed);
    assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(2)}`, 'PUT /api/records/none']);
    assert.match(text, /const row = /);
    assert.match(text, /, 3\);/, 'the copy is not counted');
  } finally {
    await site.stop();
  }
});

test('the reads that a slow page sends after its first answer are checked, at both speeds, and the test fails when one of them does', { skip }, async () => {
  let isBroken = false;
  const site = await listen((call, response) => {
    if (call.url === '/api/me') setTimeout(() => json(response, { id: 1 }), 1400);
    else if (call.url.startsWith('/api/')) json(response, { ok: true }, isBroken && call.url === '/api/team' ? 500 : 200);
    else html(response, `<button onclick="go()">Open</button><p></p><script>const get = (path) => fetch('/api/' + path).then((r) => r.json());
      const go = async () => { await get('me'); await Promise.all([get('team'), get('plan')]); document.querySelector('p').textContent = 'Done'; };</script>`);
  });
  try {
    const { text } = await recordPair(site);
    assert.match(text, /checks the 3 calls behind/);
    const folder = makeProject(text);
    for (const [speed, env] of Object.entries(SPEEDS)) {
      const { code, printed } = await play(folder, env, ['--repeat-each=3']);
      assert.equal(code, 0, `${speed} ${printed}`);
    }
    isBroken = true;
    assert.match((await play(folder, {})).printed, /› Click "Open" › \d\. GET \/api\/team/);
  } finally {
    await site.stop();
  }
});

test('reads that follow an answer from another address are checked, also when the browser first had to ask that address for leave', { skip }, async () => {
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  const api = await listen((call, response) => {
    const answer = () => response.writeHead(200, { ...CORS, 'Content-Type': 'application/json' }).end('{"ok":true}');
    setTimeout(answer, { OPTIONS: 300 }[call.method] ?? (call.url === '/api/me' ? 1400 : 0));
  });
  const site = await listen((call, response) => html(response, `<button onclick="go()">Open</button><p></p><script>const get = (path, headers) => fetch('${api.base}/api/' + path, { headers }).then((r) => r.json());
    const go = async () => { await get('me', { 'X-Team': '1' }); await Promise.all(['team', 'plan', 'menu'].map((path) => get(path))); document.querySelector('p').textContent = 'Done'; };</script>`));
  try {
    const { text } = await recordPair(site, api.base);
    assert.match(text, /checks the 4 calls behind/);
    const { code, printed } = await play(makeProject(text), {});
    assert.equal(code, 0, printed);
  } finally {
    await Promise.all([site.stop(), api.stop()]);
  }
});

test('a list that loads each part as it comes into sight is not scrolled past faster than it loads, and its hidden copy is left alone', { skip }, async () => {
  const site = await listen((call, response) => {
    const from = Number(new URL(call.url, 'http://x').searchParams.get('from'));
    if (call.url.startsWith('/api/records?')) setTimeout(() => json(response, { data: Array.from({ length: 20 }, (_, i) => ({ id: uuid(from + i) })) }), from === 0 ? 2500 : 600);
    else if (call.url.startsWith('/api/')) json(response, { ok: true });
    else html(response, `<div inert><div class="box" style="height:400px;overflow:auto"><ul style="height:8000px;position:relative;margin:0"></ul></div></div><div class="box" id="box" style="height:400px;overflow:auto"><ul style="height:8000px;position:relative;margin:0"></ul></div><script>
      for (const box of document.querySelectorAll('.box')) { const list = box.firstChild; list.innerHTML = '<li>Wait</li>'; let shown; const draw = async () => { const from = Math.floor(box.scrollTop / 800) * 20; if (from === shown) return; shown = from;
        const { data } = await (await fetch('/api/records?from=' + from)).json(); if (from !== shown) return;
        list.innerHTML = data.map(({ id }, at) => '<li style="position:absolute;top:' + (from + at) * 40 + 'px">' + id + '<button onclick="fetch(\\'/api/records/' + id + '\\', { method: \\'PUT\\' })">Open</button></li>').join(''); };
      draw(); box.onscroll = draw; }</script>`);
  });
  try {
    const { text } = await recordOnSite(site, async (page) => {
      await page.locator('#box li', { hasText: uuid(0) }).waitFor();
      await page.locator('#box').evaluate((box) => { box.scrollTop = 1600; });
      await page.locator('#box li', { hasText: uuid(45) }).getByRole('button').click();
    });
    const { code, printed } = await play(makeProject(text), {});
    assert.equal(code, 0, printed);
  } finally {
    await site.stop();
  }
});

test('a record that was there before: on another database its id is set from the environment, and without that its row is missed by name', { skip }, async () => {
  const site = await listSite("(r) => `<li data-record=\"${r.id}\">${r.name}<button onclick=\"press('${r.id}')\">Open</button></li>`");
  try {
    const { text } = await recordOnSite(site, (page) => page.locator(`${onlyOne(uuid(2))} button`).click());
    const folder = makeProject(text);
    const same = await play(folder, { RECORD_ID: '' }); // as GitHub Actions gives a variable that is not set
    assert.equal(same.code, 0, same.printed);
    assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(2)}`]);

    site.records.splice(0, 4, ...[11, 12, 13].map((n) => ({ id: uuid(n), name: 'Same' })));
    const set = await play(folder, { RECORD_ID: uuid(12) });
    assert.equal(set.code, 0, set.printed);
    assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(12)}`]);

    const other = await play(folder, {});
    assert.equal(other.code, 1);
    assert.match(other.printed, /› Click "Open"/);
    assert.match(other.printed, /no row with the id of this record in RECORD_ID\. Is this another database\? Then set RECORD_ID to the id of a record there/);

    for (const id of ['x"], li, [y="', `${uuid(12)}"`, 'a b c d e', '12345', 'one/../two', '${uuid}']) {
      const refused = await play(folder, { RECORD_ID: id });
      assert.equal(refused.code, 1, id);
      assert.match(refused.printed, /Error: RECORD_ID cannot be used as an id\. It must have 6 characters or more/, id);
    }
    assert.deepEqual(writesOf(site), [], 'nothing was pressed');
  } finally {
    await site.stop();
  }
});

test('rows without an id: the test presses the same number, and the report warns when there are more of them', { skip }, async () => {
  const site = await listSite("(r) => `<li>${r.name}<button onclick=\"press('x')\">Open</button></li>`", { around: '<p hidden><a>Open</a></p><ul id="list"></ul>' });
  try {
    const { text } = await recordOnSite(site, (page) => page.locator('li:has-text("Same") button >> nth=2').click());
    const same = await play(makeProject(text), {}, ['--reporter=json']);
    site.records.unshift({ id: uuid(99), name: 'Same' });
    const more = await play(makeProject(text), {}, ['--reporter=json']);
    const warnings = ({ printed }) => JSON.parse(printed).suites[0].specs[0].tests[0].annotations.map(({ type, description }) => `${type}: ${description}`);

    assert.deepEqual([same.code, warnings(same)], [0, []]);
    assert.equal(more.code, 0);
    assert.match(warnings(more).join(), /^warning: 5 elements look like this one, 4 in the recording\./);
  } finally {
    await site.stop();
  }
});

test('questions of the browser get the answer the person gave, and one that was not asked before gets Cancel', { skip }, async () => {
  const page = (isAsking) => `<button onclick="if (confirm('Delete Ann?')) fetch('/api/yes', { method: 'POST' })">Yes</button><button onclick="if (!confirm('Sure?')) fetch('/api/no', { method: 'POST' })">No</button>
    <button onclick="alert('Saved'); fetch('/api/alert', { method: 'POST' })">Tell</button><button onclick="${isAsking ? "if (!confirm('New?')) return;" : ''} fetch('/api/plain', { method: 'POST' })">Plain</button>`;
  let isAsking = false;
  const site = await listen((call, response) => (call.url.startsWith('/api/') ? json(response, {}) : html(response, page(isAsking))));
  try {
    const { text, made } = await recordOnSite(site, async (tab) => {
      const answers = [true, false, true];
      tab.on('dialog', async (dialog) => { await new Promise((done) => { setTimeout(done, 1_500); }); await (answers.shift() ? dialog.accept() : dialog.dismiss()); });
      for (const name of ['Yes', 'No', 'Tell', 'Plain']) {
        await tab.getByRole('button', { name }).click();
        await until(() => site.received.filter(({ method }) => method === 'POST').length === ['Yes', 'No', 'Tell', 'Plain'].indexOf(name) + 1, name);
      }
    });
    assert.doesNotMatch(text, /Ann|Sure/);
    assert.match(text, /Click \\"Yes\\", then press OK/);
    const { code, printed } = await play(makeProject(text), {});
    assert.equal(code, 0, printed);
    assert.deepEqual(writesOf(site), made);

    isAsking = true;
    const asked = await play(makeProject(text), {});
    assert.equal(asked.code, 1);
    assert.match(asked.printed, /› Click "Plain"/);
    assert.deepEqual(writesOf(site), made.slice(0, 3));
  } finally {
    await site.stop();
  }
});

// ---------- calls with one name ----------

const CARDS = { list: { data: { cards: [{ id: 'a', title: 'One' }] } }, count: { data: { cards: 7 } } };
const gql = (kind, more = '') => `post('/graphql', { operationName: 'Cards', query: 'query Cards { cards }', variables: { at: new Date().toISOString(), filter: { kind: '${kind}' }${more} } })`;
const HASH = { list: 'a'.repeat(63) + '1', count: 'b'.repeat(63) + '2' };
const PAIRS = {
  'GraphQL variables': [gql('list'), gql('count')],
  'a query in the address': ["get('/api/cards?kind=list&_=' + Date.now())", "get('/api/cards?kind=count&_=' + Date.now())"],
  'several operations in one request': ['list', 'count'].map((kind) => `post('/graphql', [{ operationName: 'Me', query: 'query Me { me }' }, { operationName: 'Cards', query: 'query Cards { cards }', variables: { kind: '${kind}' } }])`),
  'only a hash and variables': ['list', 'count'].map((kind) => `post('/graphql', { operationName: 'Cards', variables: { session: crypto.randomUUID() }, extensions: { persistedQuery: { version: 1, sha256Hash: '${HASH[kind]}' } } })`),
};
/** Which of the two a request asks for. */
const kindOf = ({ url, body }) => (`${url}${body}`.includes('count') || body.includes(HASH.count) ? 'count' : 'list');

/**
 * A page whose button sends `pair` at once. Every page has another order of sending, and of answering. `answers` can change
 * what the site says, and `send` what the page sends.
 */
async function pairSite(pair) {
  const site = { answers: {}, send: pair, pages: 0 };
  const server = await listen((call, response) => {
    if (call.url === '/') {
      site.pages += 1;
      const calls = site.pages % 2 === 0 ? site.send : site.send.toReversed();
      html(response, `<button onclick="go()">Show</button><p></p><script>
        const get = (url) => fetch(url).then((r) => r.json());
        const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
        const go = async () => { await Promise.all([${calls.join(', ')}]); document.querySelector('p').textContent = 'Done'; };</script>`);
      return;
    }
    const kind = kindOf(call);
    const { status = 200, body = CARDS[kind] } = site.answers[kind] ?? {};
    const isLate = (site.pages % 4 < 2) === (kind === 'list');
    setTimeout(() => json(response, body, status), isLate ? 40 : 0);
  });
  return Object.assign(site, { base: server.base, received: server.received, stop: server.stop });
}

const recordPair = (site, api) => recordOnSite(site, async (page) => {
  await page.getByRole('button').click();
  await page.getByText('Done').waitFor();
}, api);

for (const [name, pair] of Object.entries(PAIRS)) {
  test(`two calls with one name, told apart by ${name}: both are checked, and a healthy site passes 50 times`, { skip }, async () => {
    const site = await pairSite(pair);
    try {
      const { text } = await recordPair(site);
      const folder = makeProject(text);
      const { code, printed } = await play(folder, {}, ['--repeat-each=50', '--workers=5']);

      assert.equal(code, 0, printed.slice(0, 3000));
      assert.match(printed, /50 passed/);
      assert.match(text, /checks the 2 calls behind/);

      for (const kind of ['list', 'count']) {
        site.answers = { [kind]: { status: 500, body: {} } };
        const failed = await play(folder, {}, ['--repeat-each=4']);
        assert.match(failed.printed, /4 failed/, `${kind} fails: ${failed.printed.slice(0, 2000)}`);
        assert.match(failed.printed, /› Click "Show" › \d\. .*\n[^]*The server answered 500/);
      }
      site.answers = { list: { body: { data: { cards: [{ id: 'a' }] } } } };
      const lost = await play(folder, {}, ['--repeat-each=4']);
      assert.match(lost.printed, /4 failed/, lost.printed.slice(0, 2000));
      assert.match(lost.printed, /cards\[\]\.title/);

      site.answers = {};
      for (const left of name === 'GraphQL variables' ? [0, 1] : []) { // waits 10 seconds each time
        site.send = [pair[left]];
        const gone = await play(folder, {}, ['--repeat-each=2', '--workers=2']);
        assert.match(gone.printed, /2 failed/, gone.printed.slice(0, 2000));
        assert.match(gone.printed, /› Click "Show"[^]*no answer to (POST|GET) /);
      }
    } finally {
      await site.stop();
    }
  });
}

test('a call whose variables are others than in the recording is still taken, and the report says that its fields are not checked', { skip }, async () => {
  const site = await pairSite([gql('list'), gql('count')]);
  try {
    const { text } = await recordPair(site);
    const folder = makeProject(text);
    site.send = [gql('lists'), gql('count')]; // neither of the two
    site.answers = { list: { body: { data: { cards: null } } } };
    const { code, printed } = await play(folder, {}, ['--reporter=json', '--repeat-each=4']);

    assert.equal(code, 0, printed.slice(0, 3000));
    const { annotations } = JSON.parse(printed).suites[0].specs[0].tests[0];
    assert.equal(annotations.length, 1);
    assert.match(annotations[0].description, /^Not checked: the fields of an answer to POST .*\/graphql Cards\. Several calls have this name/);
  } finally {
    await site.stop();
  }
});

test('the only call of its name is taken, also when it asks for what another one asked for before, and so are two that ask for the same', { skip }, async () => {
  let isByDate = false; // the site remembers how the list was sorted
  const toggling = await listen((call, response) => {
    if (call.url.startsWith('/api/')) json(response, { names: [] });
    else {
      html(response, `<button onclick="sort()">Sort</button><script>let isByDate = ${isByDate}; const load = () => fetch('/api/list?by=' + (isByDate ? 'date' : 'name')); load(); const sort = () => { isByDate = !isByDate; load(); };</script>`);
      isByDate = !isByDate;
    }
  });
  const site = await pairSite([gql('list'), gql('count')]);
  try {
    const { text } = await recordOnSite(toggling, (page) => page.getByRole('button').click());
    assert.match(text, /like: \{"\?by"/);
    const sorted = await play(makeProject(text), {}, ['--repeat-each=2']);
    assert.equal(sorted.code, 0, sorted.printed.slice(0, 2000));

    const pair = makeProject((await recordPair(site)).text);
    for (const kind of ['list', 'count']) {
      site.send = [gql(kind), gql(kind)];
      const same = await play(pair, {}, ['--repeat-each=2']);
      assert.equal(same.code, 0, `${kind}: ${same.printed.slice(0, 2000)}`);
    }
  } finally {
    await Promise.all([toggling.stop(), site.stop()]);
  }
});

test('two calls that only ids of this run tell apart: a healthy site passes, whichever answer comes first', { skip }, async () => {
  let made = 0;
  const site = await listen((call, response) => {
    if (call.url === '/') html(response, `<button onclick="go()">Make</button><p></p><script>
      const post = async (url, body) => (await fetch(url, { method: 'POST', body: JSON.stringify(body) })).json();
      const go = async () => { const { ids } = await post('/api/make', { name: 'x' }); if (Math.random() < 0.5) ids.reverse();
        await Promise.all(ids.map((id) => post('/graphql', { operationName: 'Card', query: 'query Card { card }', variables: { id } }))); document.querySelector('p').textContent = 'Done'; };</script>`);
    else if (call.url === '/api/make') json(response, { ids: [uuid((made += 2)), uuid(made + 1)] }, 201);
    else if (call.url !== '/graphql') json(response, {});
    else {
      const isFirst = Number(JSON.parse(call.body).variables.id.slice(0, 8)) % 2 === 0;
      setTimeout(() => json(response, { data: { title: 'x', parts: isFirst ? [1] : null } }), Math.random() * 40);
    }
  });
  try {
    const { text } = await recordPair(site);
    const { code, printed } = await play(makeProject(text), {}, ['--repeat-each=20', '--workers=5']);

    assert.equal(code, 0, printed.slice(0, 3000));
    assert.match(text, /\/\/ Not checked: fields that only some of the answers have/);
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

  const result = await run(process.execPath, [join(NODE_MODULES, 'typescript/bin/tsc'), '-p', folder]).catch((error) => error);

  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});
