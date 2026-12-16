// Recording clicks, in a real Chromium: a page of the demo site (or a small page made here) in one tab, the panel in
// another. The stand-in for chrome.devtools runs each `eval` of the panel in the page, and hands the panel every call the
// page makes. What only a real DevTools does (holding an `eval` while a page loads) is done here by `hold`.
// Run alone:   node --test tests/clicks.spec.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { recorderCall } from '../../extension/lib/recorder.js';
import { EXTENSION_DIR, executablePath, serve, serveExtension, skip } from './panel-page.mjs';
import { build, start } from './site.mjs';

// The seeded user's password. Local test credentials, printed in the README; not a secret.
const PASSWORD = 'demo-password';
const POLL_MS = 50;
const WAIT_MS = 10_000;
const SETTLE_MS = 400; // a few reads of the recorder, which runs every 100 ms
const LANGUAGES = ['typescript', 'bash', 'playwright'];
const ANOTHER_ADDRESS = 'This page has another address than the one before. If a click led here, it could not be read. Go back to the first address and it is added.';

const FAKE_CHROME = `
  window.chrome = { runtime: { getManifest: () => ({ version: '0.1.0' }) }, devtools: {
    network: { onRequestFinished: { addListener: (listener) => { window.__deliver = listener; }, removeListener: () => { window.__deliver = null; } } },
    inspectedWindow: { eval: (expression, done) => window.__eval(expression).then(({ value, failure }) => done?.(value, failure)) },
  } };
`;

// ---------- small pages ----------

const PAGES = {
  '/links': (url) => `<h1>Page ${url.searchParams.get('n')}</h1><a href="/links?n=${Number(url.searchParams.get('n')) + 1}">Next of ${url.searchParams.get('n')}</a>
    <button onclick="history.pushState(null, '', '/moved')">Move</button><button>Stay</button>`,
  '/frame': () => '<button>Outside</button><iframe title="Payment" srcdoc="<button>Inside</button>"></iframe>',
  '/shadow': () => `<open-box></open-box><closed-box style="display:block;width:200px;height:40px"></closed-box><script>
    document.querySelector('open-box').attachShadow({ mode: 'open' }).innerHTML = '<label>Nick <input name="nick"></label><label><input type="checkbox"> News</label><button>Open inner</button>';
    document.querySelector('closed-box').attachShadow({ mode: 'closed' }).innerHTML = '<button style="width:200px;height:40px">Closed inner</button>';</script>`,
  '/leave': (url) => `<a href="${url.searchParams.get('to')}">Pay elsewhere</a>`,
  '/search': () => '<label>Search <input name="q" oninput="fetch(`/api/search?q=${this.value}`)"></label><button onclick="fetch(`/api/buy`, { method: `POST` })">Buy</button>',
  '/passwords': () => `<label>Plain <input name="a1" type="password"></label><button onclick="document.querySelector('[name=a1]').type = 'text'">Show</button>
    <label>Second <input name="a2" autocomplete="current-password"></label><label>Third <input name="userPassword"></label><label>Other <input name="other"></label>`,
  '/inner-password': () => `<sign-in></sign-in><script>
    const form = document.querySelector('sign-in').attachShadow({ mode: 'open' });
    form.innerHTML = '<pass-field></pass-field><button>Show</button>';
    const inner = form.querySelector('pass-field').attachShadow({ mode: 'open' });
    inner.innerHTML = '<label>Plain <input name="a1" type="password"></label>';
    form.querySelector('button').onclick = () => { inner.querySelector('input').type = 'text'; };</script>`,
  '/names': () => `<button aria-label="Close">x</button><span id="t">Delete it</span><button aria-labelledby="t">x</button><button><img alt="Print" width="20" height="20"></button>
    <input type="submit" value="Send"><input placeholder="City"><a href="#a"> Two
    words </a><div onclick="0">Card</div><div onclick="0" title="Star"><svg width="20" height="20"><rect width="20" height="20"/></svg></div><details><summary>More</summary></details>
    <label><input type="radio" name="size" value="s"> Small</label><textarea aria-label="Notes"></textarea><p contenteditable title="Letter">Dear Ann</p>`,
};

/** A site of small pages. With `csp` it sends the strictest Content-Security-Policy that still lets the page run. */
const smallSite = () => serve((request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    return;
  }
  const page = PAGES[url.pathname];
  const csp = url.searchParams.has('csp') || /csp/.test(request.headers.referer ?? '') ? { 'Content-Security-Policy': "default-src 'none'; require-trusted-types-for 'script'" } : {};
  response.writeHead(page ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8', ...csp }).end(page ? `<!doctype html><title>x</title>${page(url)}` : '');
});

let dir;
let app;
let site;
let elsewhere;
let extension;
let browser;

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-clicks-'));
  if (!process.env.SKIP_BUILD) build();
  [app, site, elsewhere, extension, browser] = await Promise.all([
    start(join(dir, 'clicks.db'), { AUTH_RATE_LIMIT: 'off' }), smallSite(), smallSite(), serveExtension(), chromium.launch({ executablePath }),
  ]);
});

after(async () => {
  await browser?.close();
  await Promise.all([app?.stop(), site?.stop(), elsewhere?.stop(), extension?.stop()]);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function until(check, what) {
  const deadline = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Waited ${WAIT_MS} ms for: ${what}`);
    await sleep(POLL_MS);
  }
}

const asList = (headers) => Object.entries(headers).map(([name, value]) => ({ name, value }));

/** What Chrome's DevTools hands an extension for a finished call. */
async function entryOf(request) {
  const response = await request.response();
  const type = (await response.allHeaders())['content-type'] ?? '';
  const text = await response.text().catch(() => undefined);
  const { startTime, responseEnd } = request.timing();
  const body = request.postData();
  return {
    _resourceType: request.resourceType(),
    startedDateTime: new Date(startTime).toISOString(),
    time: Math.max(0, responseEnd),
    request: { method: request.method(), url: request.url(), headers: asList(await request.allHeaders()), ...(body === null ? {} : { postData: { mimeType: 'application/json', text: body } }) },
    response: { status: response.status(), headers: asList(await response.allHeaders()), content: { mimeType: type.split(';')[0], text } },
  };
}

/**
 * Opens `address` and the panel beside it, and runs `use` with:
 * page, panel, evals (each `eval` as { expression, value }), written() (all that was ever written to the page's storage),
 * hold(isHeld) (an `eval` fails while held, as in DevTools while a page loads), recorded() (waits until the recorder is in
 * the page: a click in the first tenth of a second is missed), and helpers to read the panel.
 */
async function withPage(address, use) {
  const [pageContext, panelContext] = await Promise.all([browser.newContext(), browser.newContext()]);
  const evals = [];
  let isHeld = false;
  try {
    const page = await pageContext.newPage();
    const panel = await panelContext.newPage();
    const problems = [];
    panel.on('pageerror', (error) => problems.push(error.message));
    // window.name stays when the next page loads, so it can keep what was written just before.
    await page.addInitScript(() => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (name, text) {
        window.name += `${name} ${text}\n`;
        return setItem.call(this, name, text);
      };
    });
    await page.goto(address);
    // As DevTools does it. page.evaluate() uses the page's own eval(), which a Content-Security-Policy can forbid.
    const devtools = await pageContext.newCDPSession(page);
    const evaluate = (expression) => devtools.send('Runtime.evaluate', { expression, returnByValue: true }).then(
      ({ result, exceptionDetails }) => (exceptionDetails ? { failure: { isException: true, value: exceptionDetails.exception.description } } : { value: result.value }),
      () => ({ failure: { isError: true, code: 'E_FAILED' } }),
    );
    const recorded = () => until(async () => (await evaluate("window[Symbol.for('QADaddy recorder')] !== undefined")).value, 'the recorder in the page');
    await panel.exposeFunction('__eval', async (expression) => {
      if (isHeld) return { failure: { isError: true, code: 'E_FAILED' } };
      const result = await evaluate(expression);
      evals.push({ expression, ...result });
      return result;
    });
    page.on('requestfinished', async (request) => {
      if (!['fetch', 'xhr'].includes(request.resourceType())) return;
      const entry = await entryOf(request).catch(() => null);
      if (entry === null || panel.isClosed()) return;
      await panel.evaluate((item) => window.__deliver?.({ ...item, getContent: (done) => done(item.response.content.text) }), entry).catch(() => {});
    });
    await panel.addInitScript(FAKE_CHROME);
    await panel.goto(`${extension.base}/panel.html`);
    await until(async () => (await panel.locator('#origins').inputValue()) !== '', 'the address of the page');

    /** The list as [text of the action, [its calls]]. Calls before the first action stand under ''. */
    const list = () => panel.locator('#steps').evaluate((node) => {
      const calls = (parent) => [...parent.querySelectorAll(':scope > li:not(.action)')].map((item) => item.querySelector('code').textContent);
      const first = calls(node);
      return [...(first.length > 0 ? [['', first]] : []), ...[...node.querySelectorAll(':scope > li.action')].map((item) =>
        [item.querySelector('.what').textContent, item.querySelector('ol') ? calls(item.querySelector('ol')) : []])];
    });
    const actions = async () => (await list()).map(([text]) => text);
    const seen = (text) => until(async () => (await actions()).includes(text), `"${text}" in the list`);
    const toggle = () => panel.click('#toggle');
    const begin = async () => {
      await toggle();
      await seen(`Open ${page.url()}`);
    };
    const save = async () => {
      const [download] = await Promise.all([panel.waitForEvent('download'), panel.click('#save')]);
      return readFileSync(await download.path(), 'utf8');
    };
    const outputs = async () => {
      const texts = [];
      for (const language of LANGUAGES) {
        await panel.check(`input[name=language][value=${language}]`);
        texts.push(await panel.locator('#output').inputValue());
      }
      return texts;
    };
    const written = async () => (await evaluate('window.name')).value;
    await use({ page, panel, evals, written, recorded, hold: (value) => { isHeld = value; }, list, actions, seen, toggle, begin, save, outputs });
    assert.deepEqual(problems, [], 'errors in the panel');
  } finally {
    await pageContext.close();
    await panelContext.close();
  }
}

/** Signs in with the keyboard: types the password and presses Enter. */
async function signIn(page) {
  await page.getByLabel('Password').click();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Assets and Rooms' }).waitFor();
}

async function create(page, name, button) {
  await page.locator('form', { has: page.getByRole('button', { name: button }) }).getByLabel('Name').click();
  await page.keyboard.type(name);
  await page.getByRole('button', { name: button }).click();
  await page.getByText(`Created ${name}`).waitFor();
}

// ---------- B1: what is noted ----------

test('clicks, typed text, choices and ticks on the demo are noted, each once, with the calls they made', { skip }, async () => {
  await withPage(`${app.base}/sign-in`, async ({ page, begin, toggle, list, actions, seen }) => {
    await begin();
    await signIn(page);
    await create(page, 'Lobby clock', 'Create asset');
    await create(page, 'Boardroom', 'Create room');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Added to Boardroom').waitFor();
    await page.getByText('Settings: API keys').click();
    await page.locator('.keys').getByLabel('Name').click();
    await page.keyboard.type('Robot');
    await page.keyboard.press('Enter');
    await page.getByText('Created the key Robot').waitFor();
    await page.getByText('Use this key, not the session cookie').click(); // the label, not the box
    await page.getByText('This page now calls the API with the key').waitFor();
    await page.getByRole('checkbox').click();
    await page.getByText('with the session cookie again').waitFor();
    await page.getByLabel('Type').focus();
    await page.keyboard.press('v');
    await page.evaluate(() => [...document.querySelectorAll('button')].find(({ textContent }) => textContent === 'Create room').click());
    await page.getByLabel('Type').selectOption('clock');
    await seen('Choose "Video" in "Type"');
    await sleep(SETTLE_MS);
    await toggle();

    const tick = '"Use this key, not the session cookie, for the calls on this page"';
    assert.deepEqual(await actions(), [
      `Open ${app.base}/sign-in`, 'Type the value of PASSWORD in "Password"', 'Click "Sign in"',
      'Type "Lobby clock" in "Name"', 'Click "Create asset"', 'Type "Boardroom" in "Name"', 'Click "Create room"', 'Click "Add"',
      'Click "Settings: API keys"', 'Type "Robot" in "Name"', 'Click "Create key"', `Tick ${tick}`, `Untick ${tick}`, 'Choose "Video" in "Type"',
    ]);
    const calls = Object.fromEntries(await list());
    assert.ok(calls['Click "Sign in"'].includes('POST /api/auth/sign-in/email'));
    assert.deepEqual(calls['Click "Create asset"'].slice(0, 2), ['GET /api/csrf', 'POST /api/assets']);
    assert.equal(calls['Click "Create room"'][0], 'POST /api/rooms');
    assert.match(calls['Click "Add"'][0], /^POST \/api\/rooms\/[\w-]+\/assets$/);
    assert.deepEqual(calls['Click "Settings: API keys"'], ['GET /api/auth/api-key/list']);
    assert.equal(calls['Click "Create key"'][0], 'POST /api/auth/api-key/create');
    assert.deepEqual(calls['Type "Boardroom" in "Name"'], [], 'typing made no call');
  });
});

test('an element is named as a person sees it', { skip }, async () => {
  await withPage(`${site.base}/names`, async ({ page, begin, actions, seen }) => {
    await begin();
    for (const target of ['[aria-label=Close]', '[aria-labelledby=t]', 'button:has(img)', 'input[type=submit]']) await page.click(target);
    await page.click('[placeholder=City]');
    await page.keyboard.type('Rome');
    for (const target of ['a', 'div', 'rect', 'p', 'summary', 'label:has(input[type=radio])']) await page.click(target);
    await page.click('textarea');
    await page.keyboard.type('one');
    await page.mouse.click(600, 700);
    await seen('Type "one" in "Notes"');

    assert.deepEqual((await actions()).slice(1), [
      'Click "Close"', 'Click "Delete it"', 'Click "Print"', 'Click "Send"', 'Type "Rome" in "City"', 'Click "Two words"', 'Click "Card"', 'Click "Star"', 'Click "Letter"', 'Click "More"', 'Tick "Small"', 'Type "one" in "Notes"',
    ]);
  });
});

test('calls made while you type belong to the typing, not to the click before it', { skip }, async () => {
  await withPage(`${site.base}/search`, async ({ page, begin, list, seen }) => {
    await begin();
    await page.click('button');
    await until(async () => (await list()).length === 2, 'the click');
    await page.focus('input');
    await page.keyboard.type('ab');
    await sleep(SETTLE_MS);
    await page.click('button');
    await seen('Type "ab" in "Search"');
    await until(async () => (await list()).at(-1)[1].length === 1, 'the last call');

    assert.deepEqual((await list()).slice(1), [['Click "Buy"', ['POST /api/buy']], ['Type "ab" in "Search"', ['GET /api/search?q=a', 'GET /api/search?q=ab']], ['Click "Buy"', ['POST /api/buy']]]);
  });
});

// ---------- B2: page loads ----------

for (const [name, query] of [['', ''], [' with a strict Content-Security-Policy', '&csp']]) {
  test(`ten clicks on links to pages of one address are ten clicks${name}`, { skip }, async () => {
    await withPage(`${site.base}/links?n=1${query}`, async ({ page, begin, actions, seen, recorded }) => {
      await begin();
      for (let n = 1; n <= 10; n += 1) {
        await recorded();
        await page.getByRole('link', { name: `Next of ${n}`, exact: true }).click();
        await page.getByRole('heading', { name: `Page ${n + 1}`, exact: true }).waitFor();
      }
      await seen('Click "Next of 10"');

      assert.deepEqual(await actions(), [`Open ${site.base}/links?n=1${query}`, ...Array.from({ length: 10 }, (_, index) => `Click "Next of ${index + 1}"`)]);
    });
  });
}

test('recording goes on after the page changed its address itself, and that is no new page', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, begin, actions, seen, toggle, save }) => {
    await begin();
    await page.getByRole('button', { name: 'Move' }).click();
    await page.getByRole('button', { name: 'Stay' }).click();
    await seen('Click "Stay"');
    await toggle();

    assert.deepEqual((await actions()).slice(1), ['Click "Move"', 'Click "Stay"']);
    assert.deepEqual(JSON.parse(await save()).log._QADaddy.actions.map(({ page: address }) => address.replace(site.base, '')), ['/links?n=1', '/links?n=1', '/moved']);
  });
});

test('an address that is typed in is an opening, and so is the Back button', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, begin, actions, seen }) => {
    await begin();
    await page.goto(`${site.base}/search`);
    await seen(`Open ${site.base}/search`);
    await page.goBack();
    await until(async () => (await actions()).length === 3, 'the page before');

    assert.deepEqual(await actions(), [`Open ${site.base}/links?n=1`, `Open ${site.base}/search`, `Open ${site.base}/links?n=1`]);
  });
});

// ---------- B3: what cannot be recorded ----------

test('a click inside an embedded frame is said to be missing', { skip }, async () => {
  await withPage(`${site.base}/frame`, async ({ page, begin, actions, seen }) => {
    await begin();
    await page.click('button');
    await page.frameLocator('iframe').locator('button').click();
    await seen('Not recorded: what you did in the embedded frame "Payment"');
    await page.click('button');
    await until(async () => (await actions()).length === 4, 'the second click');

    assert.deepEqual((await actions()).slice(1), ['Click "Outside"', 'Not recorded: what you did in the embedded frame "Payment"', 'Click "Outside"']);
  });
});

test('in an open shadow root the inner element is noted, in a closed one the element around it, with a note', { skip }, async () => {
  await withPage(`${site.base}/shadow`, async ({ page, panel, begin, actions, seen }) => {
    await begin();
    await page.locator('open-box input[name=nick]').click();
    await page.keyboard.type('Ann');
    await page.locator('open-box input[type=checkbox]').click();
    await page.locator('open-box button').click();
    await page.locator('closed-box').click();
    await seen('Click <closed-box>');

    assert.deepEqual((await actions()).slice(1), ['Type "Ann" in "Nick"', 'Tick "News"', 'Click "Open inner"', 'Click <closed-box>']);
    assert.deepEqual(await panel.locator('#steps .note').allInnerTexts(), ['The page hides what is inside this element, so the click is noted on the whole element.']);
  });
});

test('a click that left for another address is missing until you come back, and then it is at its right place', { skip }, async () => {
  const to = `${elsewhere.base}/links?n=1`;
  const from = `${site.base}/leave?to=${encodeURIComponent(to)}`;
  await withPage(from, async ({ page, panel, hold, begin, actions, seen }) => {
    await begin();
    hold(true);
    await page.click('a');
    await page.getByRole('heading', { name: 'Page 1' }).waitFor();
    hold(false);
    await seen(`Open ${to}`);
    assert.deepEqual(await actions(), [`Open ${from}`, `Open ${to}`]);
    assert.deepEqual(await panel.locator('#steps .note').allInnerTexts(), [ANOTHER_ADDRESS]);
    await page.getByRole('button', { name: 'Stay' }).click();
    await seen('Click "Stay"');

    await page.goBack();
    await seen('Click "Pay elsewhere"');

    assert.deepEqual(await actions(), [`Open ${from}`, 'Click "Pay elsewhere"', 'Click "Stay"', `Open ${from}`]);
    assert.equal(await panel.locator('#steps .note').count(), 0);
  });
});

test('when the page does not let the recorder run, the panel says so, and stops saying so when it does', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, panel, seen }) => {
    await page.evaluate(() => { window.__weakMap = window.WeakMap; window.WeakMap = null; });
    await panel.click('#toggle');
    await panel.locator('#clicks-note', { hasText: 'Clicks on this page are not recorded: TypeError: WeakMap is not a constructor' }).waitFor();

    await page.evaluate(() => { window.WeakMap = window.__weakMap; });
    await seen(`Open ${page.url()}`);

    assert.equal(await panel.locator('#clicks-note').innerText(), '');
  });
});

// ---------- B4: the password is never read ----------

for (const isRedacted of [true, false]) {
  test(`after signing in on the demo with Redact secrets ${isRedacted ? 'on' : 'off'}, the password is in no list, no storage and nothing the page handed over`, { skip }, async () => {
    await withPage(`${app.base}/sign-in`, async ({ page, panel, evals, written, hold, recorded, begin, toggle, list, seen, save, outputs }) => {
      await panel.locator('#redact').setChecked(isRedacted);
      await begin();
      // Typed, and the page is loaded again before the panel could read it: now it goes through the page's storage.
      hold(true);
      await page.getByLabel('Password').click();
      await page.keyboard.type(PASSWORD);
      await page.getByLabel('Email').click();
      await page.reload();
      hold(false);
      await seen('Type the value of PASSWORD in "Password"');
      await recorded();
      await signIn(page);
      await create(page, 'Boardroom', 'Create room');
      await seen('Click "Create room"');
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL('**/sign-in');
      await until(async () => (await list()).flatMap(([, calls]) => calls).some((call) => call === 'POST /api/auth/sign-out'), 'the sign-out');
      await toggle();
      await sleep(SETTLE_MS);

      assert.match(await written(), /^qadaddy-recorder .*"isPassword":true/, 'the recorder did use the storage');
      assert.doesNotMatch(await written(), new RegExp(PASSWORD));
      assert.ok(evals.some(({ value }) => JSON.stringify(value ?? '').includes('isPassword')));
      assert.doesNotMatch(JSON.stringify(evals), new RegExp(PASSWORD));
      assert.doesNotMatch(await panel.locator('#steps').innerHTML(), new RegExp(PASSWORD));
      const inStorage = await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]));
      assert.equal(inStorage, '[{},{}]');

      const file = await save();
      const { actions } = JSON.parse(file).log._QADaddy;
      assert.ok(actions.some(({ secret }) => secret === 'PASSWORD'));
      assert.doesNotMatch(JSON.stringify(actions), new RegExp(PASSWORD));
      // With the secrets kept, the recorded request of the sign-in holds it, in the file and in the script, as before.
      assert.equal(file.includes(PASSWORD), !isRedacted);
      const whole = `${await panel.locator('html').innerHTML()}${(await outputs()).join('')}`;
      assert.equal(whole.includes(PASSWORD), !isRedacted);
    });
  });
}

test('a password in a field that is no longer, or never was, of the type password is not read either', { skip }, async () => {
  await withPage(`${site.base}/passwords`, async ({ page, evals, begin, actions, seen }) => {
    await begin();
    await page.click('button'); // shows the first one
    for (const name of ['a1', 'a2', 'userPassword']) {
      await page.click(`[name=${name}]`);
      await page.keyboard.type(`open-${name}-sesame`);
    }
    await page.click('[name=other]');
    await page.keyboard.type('plain');
    await page.mouse.click(600, 700);
    await seen('Type "plain" in "Other"');

    assert.deepEqual((await actions()).slice(1), ['Click "Show"', 'Type the value of A1 in "Plain"', 'Type the value of A2 in "Second"', 'Type the value of USER_PASSWORD in "Third"', 'Type "plain" in "Other"']);
    assert.doesNotMatch(JSON.stringify(evals), /sesame/);
  });
});

test('a password field inside open shadow roots that was shown before typing is not read either', { skip }, async () => {
  await withPage(`${site.base}/inner-password`, async ({ page, evals, begin, actions, seen }) => {
    await begin();
    await page.getByRole('button', { name: 'Show' }).click();
    await page.getByLabel('Plain').click();
    await page.keyboard.type('open-inner-sesame');
    await page.getByRole('button', { name: 'Show' }).click();
    await until(async () => (await actions()).length === 4, 'the typing and two clicks');
    await seen('Type the value of A1 in "Plain"');

    assert.doesNotMatch(JSON.stringify(evals), /sesame/);
  });
});

// ---------- B11: the box ----------

test('with Record clicks off, the page is not touched: the only eval is the one for the address', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, panel, evals, toggle, list }) => {
    const box = panel.getByRole('checkbox', { name: 'Record clicks' });
    assert.equal(await box.isChecked(), true, 'on by default');
    await box.uncheck();
    await toggle();
    assert.equal(await box.isDisabled(), true, 'while recording');
    await page.getByRole('button', { name: 'Stay' }).click();
    await page.evaluate(() => fetch('/api/x'));
    await until(async () => (await list()).length === 1, 'the call');
    await sleep(SETTLE_MS);
    await toggle();
    await sleep(SETTLE_MS);

    assert.deepEqual(evals.map(({ expression }) => expression), ['location.origin']);
    assert.deepEqual(await list(), [['', ['GET /api/x']]]);
    assert.equal(await box.isDisabled(), false);
  });
});

test('the three outputs are the same byte for byte with the box on and off', { skip }, async () => {
  const { entries } = JSON.parse(readFileSync(join(EXTENSION_DIR, 'test/fixtures/demo-csrf-chain.har.json'), 'utf8')).log;
  const results = [];
  for (const isOn of [true, false]) {
    await withPage(`${site.base}/links?n=1`, async ({ page, panel, toggle, actions, outputs, seen }) => {
      await panel.fill('#origins', 'http://localhost:3000');
      await panel.locator('#clicks').setChecked(isOn);
      await toggle();
      if (isOn) await seen(`Open ${page.url()}`);
      await page.getByRole('button', { name: 'Stay' }).click();
      await panel.evaluate((items) => { for (const item of items) window.__deliver({ ...item, getContent: (done) => done(item.response.content.text, item.response.content.encoding) }); }, entries);
      if (isOn) await seen('Click "Stay"');
      await toggle();
      const redacted = await outputs();
      await panel.uncheck('#redact');
      results.push([...redacted, ...(await outputs())]);
      assert.equal((await actions()).some((text) => text.startsWith('Click')), isOn);
    });
  }

  const [on, off] = results;
  assert.equal(on.length, 6);
  assert.ok(on.every((text) => text.length > 1000));
  assert.deepEqual(on, off);
});

// ---------- B14: nothing is left behind ----------

const leftBehind = (page) => page.evaluate(() => ({ recorder: window[Symbol.for('QADaddy recorder')] !== undefined, storage: { ...sessionStorage } }));

test('after Stop the recorder is gone, a click adds nothing and nothing is written when the page is left', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, written, begin, toggle, actions, seen }) => {
    await begin();
    await page.getByRole('button', { name: 'Stay' }).click();
    await toggle();
    await seen('Click "Stay"'); // also the click just before Stop
    await until(async () => !(await leftBehind(page)).recorder, 'the recorder to go');
    const before = await actions();

    await page.getByRole('button', { name: 'Stay' }).click();
    await page.getByRole('link').click();
    await page.getByRole('heading', { name: 'Page 2' }).waitFor();
    await sleep(SETTLE_MS);

    assert.deepEqual(await actions(), before);
    assert.deepEqual(await leftBehind(page), { recorder: false, storage: {} });
    assert.equal(await written(), '');
  });
});

test('Stop while a page is loading still gets the last click and empties the storage', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, panel, hold, begin, toggle, seen, save }) => {
    await begin();
    hold(true);
    await page.getByRole('link').click();
    await page.getByRole('heading', { name: 'Page 2' }).waitFor();
    await toggle();
    assert.equal(Object.keys((await leftBehind(page)).storage).length, 1);
    assert.equal(await panel.locator('#save').isDisabled(), true, 'a file saved now would miss the last click');
    hold(false);

    await seen('Click "Next of 1"');
    await until(() => panel.locator('#save').isEnabled(), 'Save');
    assert.equal(JSON.parse(await save()).log._QADaddy.actions.at(-1).kind, 'click');
    assert.deepEqual(await leftBehind(page), { recorder: false, storage: {} });
  });
});

test('Clear right after Stop, while a page is loading, still empties the storage', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, panel, hold, begin, toggle, actions }) => {
    await begin();
    hold(true);
    await page.getByRole('link').click();
    await page.getByRole('heading', { name: 'Page 2' }).waitFor();
    await toggle();
    await panel.click('#clear');
    hold(false);

    await until(async () => Object.keys((await leftBehind(page)).storage).length === 0, 'an empty storage');
    await sleep(SETTLE_MS);
    assert.deepEqual(await actions(), []);
  });
});

test('a recorder that nobody reads any more takes itself away: DevTools was closed', { skip }, async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${site.base}/links?n=1`);
    const started = await page.evaluate(recorderCall({ startedAt: Date.now() }));
    assert.deepEqual(started.map(({ kind }) => kind), ['open']);

    await page.evaluate(() => {
      const later = Date.now() + 120_000;
      Date.now = () => later;
    });
    await page.getByRole('button', { name: 'Stay' }).click();

    assert.deepEqual(await leftBehind(page), { recorder: false, storage: {} });
  } finally {
    await page.close();
  }
});

test('a new recording does not get the clicks of the one before', { skip }, async () => {
  await withPage(`${site.base}/links?n=1`, async ({ page, hold, begin, toggle, actions }) => {
    await begin();
    hold(true);
    await page.getByRole('button', { name: 'Stay' }).click();
    await toggle();
    await toggle();
    hold(false);
    await until(async () => (await actions()).length > 0, 'the page');
    await sleep(SETTLE_MS);

    assert.deepEqual(await actions(), [`Open ${page.url()}`]);
  });
});

// ---------- the list ----------

test('each action and each request has its ×, the requests keep their numbers, and Clear starts again on the page you are on', { skip }, async () => {
  await withPage(`${site.base}/search`, async ({ page, panel, begin, list, seen }) => {
    await begin();
    await page.evaluate(() => fetch('/api/first'));
    await page.click('button');
    await page.focus('input');
    await page.keyboard.type('a');
    await page.click('button');
    await until(async () => (await list()).flatMap(([, calls]) => calls).length === 4, 'four calls');
    await seen('Type "a" in "Search"');

    const tree = await panel.locator('#steps').ariaSnapshot();
    assert.match(tree, /- listitem:\n\s+- text: Click "Buy"\n\s+- 'button "Remove: Click \\"Buy\\""': ×\n\s+- list:\n\s+- listitem:\n\s+- code: POST \/api\/buy/);
    assert.deepEqual(await panel.locator('#steps ol').evaluateAll((lists) => lists.map(({ start }) => start)), [1, 2, 3, 4]);

    await panel.getByRole('button', { name: 'Remove: Type "a" in "Search"' }).click();
    assert.deepEqual((await list()).slice(1), [['Click "Buy"', ['POST /api/buy', 'GET /api/search?q=a']], ['Click "Buy"', ['POST /api/buy']]], 'its call now follows the action before');
    await panel.getByRole('button', { name: 'Remove step 3' }).click();
    assert.deepEqual((await list()).slice(1), [['Click "Buy"', ['POST /api/buy']], ['Click "Buy"', ['POST /api/buy']]]);

    await panel.click('#clear');
    await seen(`Open ${page.url()}`);
    assert.deepEqual(await list(), [[`Open ${page.url()}`, []]]);
  });
});

test('Save says how many actions are in the file, and Open brings the same list back', { skip }, async () => {
  await withPage(`${site.base}/search`, async ({ page, panel, begin, toggle, list, save }) => {
    await begin();
    await page.click('button');
    await until(async () => (await list()).at(-1)[1].length === 1, 'the call');
    await toggle();
    const before = await list();
    const text = await save();
    assert.match(await panel.locator('#saved').innerText(), /^Saved 1 request and 2 actions as 127\.0\.0\.1-\d+\.har\.json\. 0 secrets were removed\./);
    await panel.click('#clear');
    assert.deepEqual(await list(), []);

    await panel.locator('#file').setInputFiles({ name: 'clicks.har.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await until(async () => (await list()).length > 0, 'the opened list');

    assert.deepEqual(await list(), before);
    assert.equal(await save(), text);
  });
});
