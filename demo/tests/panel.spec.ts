// The extension's panel in a real Chromium: panel.html is served as it is, with a stand-in for
// chrome.devtools that hands it recorded entries. Checks what a user sees and what a screen reader
// is given for a step the script leaves out. It lives here because it needs playwright-core.
// Skipped when there is no Chromium: see panel-page.ts. Recording clicks is in clicks.spec.ts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type Page, chromium } from 'playwright-core';
import { fromHar, refusalTest } from '../../extension/lib/recording.ts';
import type { Entry, NamedValue } from '../../extension/lib/types.ts';
import { entriesIn, get, itemAt, parse, there } from '../../extension/test/helpers.ts';
import { FIXTURES_DIR, executablePath, serveExtension, skip } from './panel-page.ts';
import type { Site } from './site.ts';

declare global {
  interface Window {
    /** Gives the panel the answer of the call that the test held back. */
    __late: () => void;
  }
}

const FIXTURE = join(FIXTURES_DIR, 'demo-action-chain.har.json');
const ORIGIN = 'http://localhost:3000';

// What panel.ts uses of chrome.devtools: the listener it adds is kept, so the test can call it.
const FAKE_CHROME = `
  window.chrome = { runtime: { getManifest: () => ({ version: '0.1.0' }) }, devtools: {
    network: { onRequestFinished: { addListener: (listener) => { window.__deliver = listener; }, removeListener: () => {} } },
    inspectedWindow: { eval: (_expression, done) => done(${JSON.stringify(ORIGIN)}) },
  } };
`;

interface Told { headers?: NamedValue[]; mimeType?: string; text?: string }
const entry = (method: string, path: string, { headers = [], mimeType = 'application/json', text = '{}' }: Told = {}, second = 0) => ({
  _resourceType: 'fetch',
  startedDateTime: `2026-12-14T18:00:${String(second).padStart(2, '0')}.000Z`,
  request: { method, url: `${ORIGIN}${path}`, headers },
  response: { status: 200, content: { mimeType, text } },
});
// A Server Action whose answer holds an id that the next JSON call sends.
const BLOCKED_CHAIN = [
  entry('POST', '/api/projects', { text: '{"id":"project-77aa01bc"}' }, 1),
  entry('POST', '/', { headers: [{ name: 'next-action', value: 'abc' }], mimeType: 'text/x-component', text: '0:{"a":"$@1"}\n1:{"id":"thing-4f9a2c7e11"}\n' }, 2),
  entry('GET', '/api/things/thing-4f9a2c7e11', {}, 3),
];

let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) return;
  extension = await serveExtension();
  browser = await chromium.launch({ executablePath });
});

after(async () => {
  await browser?.close();
  await extension?.stop();
});

/** Opens the panel, records `entries` as the extension would receive them, and stops. */
async function record(entries: Entry[]): Promise<Page> {
  const page = await browser.newPage();
  await page.addInitScript(FAKE_CHROME);
  await page.goto(`${extension.base}/panel.html`);
  await page.click('#toggle');
  await page.evaluate((recorded) => {
    for (const item of recorded) window.__deliver({ ...item, getContent: (done) => done(item.response?.content?.text, item.response?.content?.encoding) });
  }, entries);
  await page.click('#toggle');
  return page;
}

test('the panel strikes a Server Action and the page fetches through and writes the reason next to each', { skip }, async () => {
  const page = await record(entriesIn(readFileSync(FIXTURE, 'utf8'), FIXTURE));
  try {
    // After Stop the panel asks for the last clicks and then draws its list anew: an element that was found before is gone.
    await page.locator('#save:enabled').waitFor();
    const items = page.locator('#steps li');
    const leftOut = page.locator('#steps li.left-out');
    const action = leftOut.filter({ hasText: 'POST /' });

    assert.equal(await items.count(), 18);
    assert.equal(await leftOut.count(), 3);
    assert.match(await action.innerText(), /^POST \/ → 200 Left out of the script: Next\.js Server Action: its id changes with every build/);
    assert.equal(await action.locator('s').innerText(), 'POST / → 200');
    assert.match(await action.locator('s').evaluate((node) => getComputedStyle(node).textDecorationLine), /line-through/);
    assert.equal(await page.locator('#steps li:not(.left-out) s').count(), 0, 'no other step is struck through');
    assert.equal(await page.locator('#status').innerText(), 'Stopped. 18 requests kept, 3 of them left out of the script.');
    assert.equal(await page.locator('#unlinked li').count(), 0, 'nothing of the action is reported as hard-coded');
    assert.match(await page.locator('#output').inputValue(), /\/\/ 13\. Left out: POST \/ \(Next\.js Server Action/);
  } finally {
    await page.close();
  }
});

test('a screen reader is given the reason as text in the step, and the step keeps its number and its remove button', { skip }, async () => {
  const page = await record(entriesIn(readFileSync(FIXTURE, 'utf8'), FIXTURE));
  try {
    // The accessibility tree has no trace of the strike-through, so the words have to carry it.
    const tree = await page.locator('#steps').ariaSnapshot();

    assert.match(tree, /- listitem:\n\s+- code: POST \/\n\s+- text: "→ 200 Left out of the script: Next\.js Server Action: [^"]+\."\n\s+- button "Remove step 13"/);
    assert.doesNotMatch(tree, /deletion|strikethrough/i);
    assert.equal(await page.locator('#steps li.left-out').nth(2).getByRole('button', { name: 'Remove step 13' }).count(), 1);

    await page.getByRole('button', { name: 'Remove step 13' }).click();

    assert.equal(await page.locator('#steps li.left-out').count(), 2);
    assert.doesNotMatch(await page.locator('#output').inputValue(), /Server Action/);
  } finally {
    await page.close();
  }
});

test('when a later step needs a value only a left-out step returned, the panel and the script both say the chain cannot be replayed', { skip }, async () => {
  const page = await record(BLOCKED_CHAIN);
  try {
    const warning = await page.locator('#unlinked li').allInnerTexts();

    assert.equal(warning.length, 1);
    assert.match(itemAt(warning, 0), /^Cannot be replayed: step 3 URL path = thing-4f9a2c7e11\. Step 3 \(GET \/api\/things\/\{recorded value\}\) sends a value in its URL path that only the response of step 2 returned, and step 2 is left out \(Next\.js Server Action/);
    assert.match(itemAt(warning, 0), /The script stops before it sends anything\. Remove step 3 in the panel/);
    for (const language of ['typescript', 'bash', 'playwright']) {
      await page.check(`input[name=language][value=${language}]`);
      assert.match(await page.locator('#output').inputValue(), /This chain cannot be replayed as recorded/);
    }

    await page.getByRole('button', { name: 'Remove step 3' }).click();

    assert.equal(await page.locator('#unlinked li').count(), 0);
    assert.doesNotMatch(await page.locator('#output').inputValue(), /cannot be replayed/);
  } finally {
    await page.close();
  }
});

test('the command that runs the script is shown between the copy button and the script, for the language and the secrets chosen', { skip }, async () => {
  const page = await record([entry('GET', '/api/me', { headers: [{ name: 'Authorization', value: 'Bearer demo-token' }] })]);
  try {
    const text = () => page.locator('#run').innerText();
    const nodeRun = "Save as chain.mts and run with Node 22.18 or newer (on Node 23: 23.6 or newer): QADADDY_AUTHORIZATION='...' node chain.mts";

    assert.equal(await text(), nodeRun);
    assert.ok((await page.locator('#output').inputValue()).replace(':  ', ': ').includes(nodeRun), 'the script has the same line');
    const placeOf = async (id: string) => there(await page.locator(id).boundingBox(), `the place of ${id}`);
    const [copy, run, output] = await Promise.all([placeOf('#copy'), placeOf('#run'), placeOf('#output')]);
    assert.ok(copy.y < run.y && run.y + run.height <= output.y);

    await page.uncheck('#redact');
    assert.match(await text(), /: node chain\.mts$/);
    await page.check('input[name=language][value=bash]');
    assert.match(await text(), /: bash chain\.sh$/);
    await page.click('#clear');
    assert.equal(await text(), '', 'no script, no command');
  } finally {
    await page.close();
  }
});

test('choosing Playwright shows the test and the command that runs it, and TypeScript is the default', { skip }, async () => {
  const page = await record(entriesIn(readFileSync(FIXTURE, 'utf8'), FIXTURE));
  try {
    const output = () => page.locator('#output').inputValue();

    assert.deepEqual(await page.locator('input[name=language]').evaluateAll((radios: HTMLInputElement[]) => radios.map(({ value, checked }) => [value, checked])), [['typescript', true], ['bash', false], ['playwright', false], ['browser', false], ['refusals', false]]);
    assert.match(await output(), /export async function runChain\(\)/);

    await page.getByLabel('Playwright').check();

    const text = await output();
    assert.match(text, /^import \{ test, expect, type APIResponse \} from '@playwright\/test';$/m);
    assert.equal(text.match(/await test\.step\("/g)?.length, 15);
    assert.match(text, /await test\.step\.skip\("13\. Left out: POST \/ \(Next\.js Server Action/);
    assert.equal(await page.locator('#run').innerText(), "Save as chain.spec.ts in the test folder of your project and run with @playwright/test 1.50 or newer: QADADDY_PASSWORD='...' npx playwright test chain.spec.ts");

    await page.uncheck('#redact');
    assert.match(await page.locator('#run').innerText(), /: npx playwright test chain\.spec\.ts$/);
    assert.match(await output(), /const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? "/);
  } finally {
    await page.close();
  }
});

// ---------- a page whose API is on another address ----------

const API = 'https://member-api.example.com';
const STATS = 'https://stats.example.net';
const at = (origin: string, item: Entry): Entry => ({ ...item, request: { ...item.request, url: item.request.url.replace(ORIGIN, origin) } });
// What the panel gets from a real web app: the filter holds the page's address, and no call goes there.
const ELSEWHERE = [
  at(API, entry('POST', '/posts', { text: '{"id":"post-77aa01bc9"}' }, 1)),
  at(STATS, entry('POST', '/collect', {}, 2)),
  at(API, entry('GET', '/posts/post-77aa01bc9', {}, 3)),
];

test('calls to another address than the page are counted as hidden, named, and kept with one click', { skip }, async () => {
  const page = await record(ELSEWHERE);
  try {
    assert.equal(await page.locator('#origins').inputValue(), ORIGIN, 'the page address is filled in');
    assert.equal(await page.locator('#status').innerText(), 'Stopped. 0 requests kept, 3 hidden by "Origins to keep".');
    assert.deepEqual(await page.locator('#hidden li').allInnerTexts(), [`2 hidden requests to ${API} Keep`, `1 hidden request to ${STATS} Keep`]);
    assert.match(await page.locator('#output').inputValue(), /^\/\/ No requests to replay: none was recorded, or "Origins to keep" hides them all\.\n$/);

    await page.getByRole('button', { name: `Keep ${API}` }).click();

    assert.equal(await page.locator('#origins').inputValue(), `${ORIGIN}, ${API}`);
    assert.equal(await page.locator('#status').innerText(), 'Stopped. 2 requests kept, 1 hidden by "Origins to keep".');
    assert.deepEqual(await page.locator('#hidden li').allInnerTexts(), [`1 hidden request to ${STATS} Keep`]);
    assert.equal(await page.locator('#links input').count(), 1, 'the id of the new post is linked');
    assert.match(await page.locator('#output').inputValue(), /const BASE_URL = process\.env\.BASE_URL \?\? "https:\/\/member-api\.example\.com";/);
  } finally {
    await page.close();
  }
});

test('hidden calls are counted while recording too', { skip }, async () => {
  const page = await record([]);
  try {
    await page.click('#toggle');
    await page.evaluate((item) => window.__deliver({ ...item, getContent: (done) => done('{}') }), itemAt(ELSEWHERE, 0));
    await page.locator('#hidden li').waitFor();

    assert.equal(await page.locator('#status').innerText(), 'Recording… 0 requests kept, 1 hidden by "Origins to keep".');
    assert.equal(await page.locator('#hidden li').count(), 1);
  } finally {
    await page.close();
  }
});

test('"Not recording" is said only before the first recording and after Clear', { skip }, async () => {
  const page = await record([]);
  try {
    assert.equal(await page.locator('#status').innerText(), 'Stopped. 0 requests kept. Only fetch and XHR calls are recorded.');

    await page.click('#clear');

    assert.equal(await page.locator('#status').innerText(), 'Not recording. Press Start, then use the page.');
  } finally {
    await page.close();
  }
});

test('steps to several addresses show which one, and GraphQL steps show their operation', { skip }, async () => {
  const graphql = at(API, entry('POST', '/graphql', {}, 4));
  const page = await record([entry('GET', '/config', {}, 1), { ...graphql, request: { ...graphql.request, postData: { mimeType: 'application/json', text: '{"operationName":"CreatePost","variables":{}}' } } }]);
  try {
    assert.match(await page.locator('#steps li').first().innerText(), /^GET \/config → 200/, 'one address needs no name');

    await page.getByRole('button', { name: `Keep ${API}` }).click();

    const steps = await page.locator('#steps li').allInnerTexts();
    assert.match(itemAt(steps, 0), new RegExp(`^GET ${ORIGIN}/config → 200`));
    assert.match(itemAt(steps, 1), new RegExp(`^POST ${API}/graphql CreatePost → 200`));
  } finally {
    await page.close();
  }
});

test('a call a service worker passed on is one step, and × removes it', { skip }, async () => {
  const post = entry('POST', '/api/posts', { text: '{"id":"post-77aa01bc9"}' }, 1);
  const page = await record([
    { ...post, time: 9, response: { status: 200, content: { mimeType: 'application/json', text: '' } } },
    { ...post, time: 20, response: { ...post.response, _fetchedViaServiceWorker: true } },
  ]);
  try {
    assert.equal(await page.locator('#steps li').count(), 1);

    await page.getByRole('button', { name: 'Remove step 1' }).click();

    assert.equal(await page.locator('#steps li').count(), 0);
  } finally {
    await page.close();
  }
});

test('a step whose response body Chrome did not deliver says so', { skip }, async () => {
  const page = await record([{ ...entry('POST', '/api/login'), response: { status: 200, content: { mimeType: 'application/json' } } }]);
  try {
    assert.match(await page.locator('#steps li').innerText(), /^POST \/api\/login → 200 Chrome did not deliver its response body, so no later step can take a value from it\./);
  } finally {
    await page.close();
  }
});

test('an answer that Chrome hands over in base64 is read: its id is linked to the call that sends it', { skip }, async () => {
  const page = await record([]);
  try {
    await page.click('#toggle');
    await page.evaluate(([made, read]) => {
      window.__deliver({ ...made, getContent: (done) => done(btoa('{"id":"post-77aa01bc9"}'), 'base64') });
      window.__deliver({ ...read, getContent: (done) => done('{}') });
    }, [entry('POST', '/api/posts', {}, 1), entry('GET', '/api/posts/post-77aa01bc9', {}, 2)] as const);
    await page.click('#toggle');

    assert.equal(await page.locator('#steps li').count(), 2);
    assert.equal(await page.locator('#links input').count(), 1);
  } finally {
    await page.close();
  }
});

test('a burst of calls is drawn once, not once per call, so a busy site does not freeze the panel', { skip }, async () => {
  const page = await record([]);
  try {
    await page.click('#toggle');
    const draws = await page.evaluate(async (items) => {
      let count = 0;
      const steps = document.getElementById('steps');
      if (steps === null) throw new TypeError('The panel has no list');
      new MutationObserver((changes) => { count += changes.length; }).observe(steps, { childList: true });
      for (const item of items) window.__deliver({ ...item, getContent: (done) => done('{}') });
      await new Promise((resolve) => setTimeout(resolve, 500));
      return count;
    }, Array.from({ length: 50 }, (_, index) => entry('GET', `/api/items/${index}`)));

    assert.equal(await page.locator('#steps li').count(), 50);
    assert.equal(draws, 1);
  } finally {
    await page.close();
  }
});

// ---------- saving and opening ----------

const CSRF_ENTRIES = entriesIn(readFileSync(join(FIXTURES_DIR, 'demo-csrf-chain.har.json'), 'utf8'), 'the CSRF recording');
const QADADDY_PASSWORD = 'demo-password';
const API_CALLS = 15;

/** Presses Save and returns the file name and the text of the download. */
async function save(page: Page): Promise<{ name: string; text: string }> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  return { name: download.suggestedFilename(), text: readFileSync(await download.path(), 'utf8') };
}

const open = (page: Page, text: string, name = 'saved.har.json'): Promise<void> =>
  page.locator('#file').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });

const stepTexts = (page: Page): Promise<string[]> => page.locator('#steps li code').allInnerTexts();
const isUnticked = (page: Page): Promise<boolean[]> => page.locator('#links input').evaluateAll((boxes: HTMLInputElement[]) => boxes.map((box) => !box.checked));

/** Runs `check` with the panel after a recording, and closes the page. */
async function withPanel(entries: Entry[], check: (page: Page) => Promise<void>): Promise<void> {
  const page = await record(entries);
  try {
    await check(page);
  } finally {
    await page.close();
  }
}

test('Save downloads the steps in the list: not the removed one, not the calls to a hidden address', { skip }, async () => {
  await withPanel([...CSRF_ENTRIES, at(STATS, entry('POST', '/collect'))], async (page) => {
    assert.equal(await page.locator('#hidden li').count(), 1);
    await page.getByRole('button', { name: 'Remove step 2' }).click();

    const { name, text } = await save(page);

    const entries = entriesIn(text, 'the saved file');
    assert.equal(name, 'localhost-3000.har.json');
    assert.equal(entries.length, API_CALLS - 1);
    assert.deepEqual(entries.map(({ request }) => `${request.method} ${request.url.replace(ORIGIN, '')}`), await stepTexts(page));
    assert.deepEqual(get(parse(text), 'log', '_QADaddy', 'origins'), [ORIGIN]);
    assert.doesNotMatch(text, /demo-password|stats\.example/);
    assert.equal(await page.locator('#saved').innerText(),
      'Saved 14 requests as localhost-3000.har.json. 4 secrets were removed. Names, email addresses and other values are still in it.');
  });
});

test('Save and Open are off while recording, and Save is off with nothing to save', { skip }, async () => {
  await withPanel([], async (page) => {
    const [saveButton, openButton] = [page.getByRole('button', { name: 'Save' }), page.getByRole('button', { name: 'Open' })];
    assert.equal(await saveButton.isDisabled(), true, 'an empty list');
    assert.equal(await openButton.isDisabled(), false);

    await page.click('#toggle');
    await page.evaluate((item) => window.__deliver({ ...item, getContent: (done) => done('{}') }), entry('GET', '/api/me'));
    await page.locator('#steps li').waitFor();
    assert.equal(await saveButton.isDisabled(), true, 'recording');
    assert.equal(await openButton.isDisabled(), true, 'recording');

    await page.click('#toggle');
    assert.equal(await saveButton.isDisabled(), false);
    assert.equal(await openButton.isDisabled(), false);
  });
});

test('with Redact secrets off, Save keeps the secrets and warns in red', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    await page.uncheck('#redact');

    const { text } = await save(page);

    assert.ok(text.includes(QADADDY_PASSWORD));
    assert.equal(await page.locator('#saved.error').innerText(),
      'Saved 15 requests as localhost-3000.har.json. This file holds your password, cookies and tokens. Do not share it.');
  });
});

test('a save that fails says so', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    await page.evaluate(() => { URL.createObjectURL = () => { throw new Error('no room'); }; });
    await page.getByRole('button', { name: 'Save' }).click();

    assert.equal(await page.locator('#saved.error').innerText(), 'Could not save the recording: no room');
  });
});

test('Save warns in red when a removed secret is in a text that a step sends', { skip }, async () => {
  const call = entry('POST', '/graphql', { headers: [{ name: 'Authorization', value: 'Bearer abc123def456' }] });
  const query = { mimeType: 'application/json', text: '{"query":"mutation { rename(by: \\"abc123def456\\") }"}' };
  await withPanel([{ ...call, request: { ...call.request, postData: query } }], async (page) => {
    const { text } = await save(page);

    assert.doesNotMatch(text, /abc123def456/);
    assert.match(await page.locator('#saved.error').innerText(), /A step sends a removed secret as it was recorded\. Scripts made from this file will send a stand-in there\.$/);
  });
});

test('Open brings back the steps, the origins, the unticked link and the same scripts', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    const output = async () => {
      const texts: string[] = [];
      for (const language of ['typescript', 'bash', 'playwright']) {
        await page.check(`input[name=language][value=${language}]`);
        texts.push(await page.locator('#output').inputValue());
      }
      return texts;
    };
    await page.fill('#origins', `${ORIGIN}, ${API}`);
    await page.locator('#links input').nth(1).uncheck();
    await page.check('input[name=language][value=playwright]');
    await page.getByLabel('Fields not to check').fill('data.assetIds, data[].timezone');
    const before = { steps: await stepTexts(page), unticked: await isUnticked(page), output: await output() };
    const { text } = await save(page);
    await page.click('#clear');
    await page.fill('#origins', '');
    await page.fill('#skip-fields', '');
    assert.equal(await page.locator('#steps li').count(), 0);

    await open(page, text, 'rooms.har.json');
    await page.locator('#steps li').first().waitFor();

    assert.deepEqual({ steps: await stepTexts(page), unticked: await isUnticked(page), output: await output() }, before);
    assert.equal(before.unticked.filter(Boolean).length, 1);
    assert.equal(await page.locator('#origins').inputValue(), `${ORIGIN}, ${API}`);
    assert.equal(await page.locator('#skip-fields').inputValue(), 'data.assetIds, data[].timezone');
    assert.ok(itemAt(before.output, 2).includes('{"data":{"id":"string","name":"string","createdAt":"string"}}'), 'data.assetIds is left out');
    assert.equal(await page.locator('#status').innerText(), 'Stopped. 15 requests kept, 2 of them left out of the script.');
    assert.equal(await page.locator('#saved').innerText(), 'Opened rooms.har.json.');
  });
});

test('after opening a file without secrets, Redact secrets is ticked and locked until the next recording', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    const { text } = await save(page);
    await page.uncheck('#redact');
    await open(page, text);
    await page.locator('#redact:disabled').waitFor();

    assert.equal(await page.locator('#redact').isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: 'Redact secrets' }).evaluate((box) => document.getElementById(box.getAttribute('aria-describedby') ?? '')?.innerText),
      'The opened file has no secrets to show.');
    assert.match(await page.locator('#output').inputValue(), /missing\("QADADDY_PASSWORD"\)/);

    const again = await save(page);
    assert.equal(again.text, text, 'it is not cleaned twice');
    assert.equal(await page.locator('#saved').innerText(), 'Saved 15 requests as localhost-3000.har.json. Its secrets were removed before. Names, email addresses and other values are still in it.');

    await page.click('#toggle');
    assert.equal(await page.locator('#redact').isDisabled(), false);
    await page.click('#toggle');
    await open(page, text);
    await page.locator('#redact:disabled').waitFor();
    await page.click('#clear');
    assert.equal(await page.locator('#redact').isDisabled(), false);
    assert.equal(await page.locator('#redact-note').innerText(), '');
  });
});

test('a file that cannot be opened says why, and the recording on screen stays', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    const steps = await stepTexts(page);
    for (const [text, message] of [
      ['hello', 'Could not open bad.json: This is not a HAR file.'],
      ['{"log":{"entries":[{}]}}', 'Could not open bad.json: This is not a HAR file.'],
      ['{"log":{"entries":[],"_QADaddy":{"version":2}}}', 'Could not open bad.json: This file was made by a newer QADaddy.'],
    ] as const) {
      await page.evaluate(() => {
        const saved = document.getElementById('saved');
        if (saved === null) throw new TypeError('The panel has no place for its message');
        saved.textContent = '';
      });
      await open(page, text, 'bad.json');
      await page.locator('#saved.error', { hasText: message }).waitFor();

      assert.deepEqual(await stepTexts(page), steps);
      assert.equal(await page.locator('#redact').isDisabled(), false);
    }
  });
});

test('the same file can be opened twice, and a HAR of another tool opens with every address kept', { skip }, async () => {
  await withPanel([], async (page) => {
    const text = JSON.stringify({ log: { entries: ELSEWHERE } });
    for (let time = 1; time <= 2; time += 1) {
      await open(page, text, 'network.har');
      await page.locator('#steps li').first().waitFor();

      assert.equal(await page.locator('#steps li').count(), ELSEWHERE.length);
      assert.equal(await page.locator('#origins').inputValue(), '');
      assert.equal(await page.locator('#redact').isDisabled(), false, 'its secrets are still in it');
      await page.click('#clear');
    }
  });
});

test('a call of the last recording that arrives after Open is not added to the opened one', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    const { text } = await save(page);
    await page.click('#toggle');
    await page.evaluate((item) => window.__deliver({ ...item, getContent: (done) => { window.__late = () => done('{}'); } }), entry('GET', '/api/late'));
    await page.click('#toggle');
    await open(page, text);
    await page.locator('#redact:disabled').waitFor();

    await page.evaluate(() => new Promise<void>((resolve) => { window.__late(); setTimeout(resolve, 300); }));

    assert.equal(await page.locator('#steps li').count(), API_CALLS);
  });
});

test('the message of the last file goes when the panel is cleared or records again', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    await save(page);
    await page.click('#clear');

    assert.equal(await page.locator('#saved').innerText(), '');
  });
});

// ---------- fields not to check ----------

test('Fields not to check is shown for the Playwright test only, and changes the test while you type', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    const box = page.getByRole('textbox', { name: 'Fields not to check' });
    const output = () => page.locator('#output').inputValue();
    for (const language of ['typescript', 'bash']) {
      await page.check(`input[name=language][value=${language}]`);
      assert.equal(await box.count(), 0, language);
    }
    const bash = await output();

    await page.check('input[name=language][value=playwright]');
    assert.equal(await box.inputValue(), '');
    assert.match(await output(), /"name":"string","assetIds":\[\],"createdAt":"string"/);
    await box.pressSequentially('data.assetIds');

    assert.match(await output(), /"name":"string","createdAt":"string"/);
    await box.fill('the response');
    assert.doesNotMatch(await output(), /fieldChanges/);
    await page.check('input[name=language][value=bash]');
    assert.equal(await output(), bash, 'the other scripts have no field checks');
  });
});

// ---------- the refusal test ----------

test('Refusal test: the panel shows the test, the command, what it sends and what it cannot test', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    assert.equal(await page.locator('#refusals-row').isVisible(), false);
    await page.getByRole('radio', { name: 'Refusal test' }).check();

    assert.equal(await page.locator('#output').inputValue(), refusalTest(fromHar(JSON.stringify({ log: { entries: CSRF_ENTRIES } }))).text);
    assert.equal(await page.locator('#run code').innerText(), "QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts");
    const notes = await page.getByRole('list', { name: 'What the refusal test sends' }).locator('li').allInnerTexts();
    assert.deepEqual(notes, ['Sends 6 calls without sign-in, 3 calls without the CSRF token, 3 calls as another user, with the account in QADADDY_EMAIL_2 and QADADDY_PASSWORD_2. One that is not refused does its work: use a test system only, with accounts made for testing.', 'Of 15 recorded calls 6 are tested. 6 more are exactly the same as a tested one. 1 is the sign-in. 2 cannot be replayed.']);
    assert.equal(await page.locator('#skip-fields-row').isVisible(), false);

    await page.getByRole('button', { name: 'Remove step 1', exact: true }).click();
    assert.match(await page.locator('#refusal-notes').innerText(), /^The recording holds no sign-in with a user name and a password\. .*another address.*"Origins to keep".*\n/);
    assert.match(await page.locator('#refusal-notes').innerText(), /Not tested as another user: the recording has no sign-in call/);
    await page.getByRole('radio', { name: 'Playwright test' }).check();
    assert.equal(await page.locator('#refusals-row').isVisible(), false);
  });
});

test('Refusal test: the statuses and the open calls change the test at once, and are saved and opened with the recording', { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    const text = () => page.locator('#output').inputValue();
    const status = page.getByRole('textbox', { name: "Another user's record" });
    const openCalls = page.getByRole('textbox', { name: 'Calls not to check' });
    await page.getByRole('radio', { name: 'Refusal test' }).check();
    assert.equal(await status.getAttribute('placeholder'), '403, 404');
    assert.match(await text(), /"other user": \[403, 404\]/);

    await status.fill('404, 200, 429');
    await openCalls.fill('no sign-in: GET /api/csrf');

    assert.match(await text(), /"other user": \[404\]/);
    assert.match(await page.locator('#statuses-error').innerText(), /^Not the status of a refusal: 200, 429\./);
    assert.match(await page.locator('#refusal-notes').innerText(), /Sends 5 calls without sign-in/);
    const saved = await save(page);
    assert.deepEqual(get(parse(saved.text), 'log', '_QADaddy', 'refusals'), { statuses: { otherUser: [404] }, openCalls: ['no sign-in: GET /api/csrf'] });
    await status.fill('');
    await openCalls.fill('');
    assert.match(await text(), /"other user": \[403, 404\]/);
    const before = await text();

    await open(page, saved.text);
    await page.getByText('Opened saved.har.json.').waitFor();

    assert.deepEqual([await status.inputValue(), await openCalls.inputValue()], ['404', 'no sign-in: GET /api/csrf']);
    assert.notEqual(await text(), before);
  });
});

test('Refusal test: a recording in which nobody is signed in says why there is no test', { skip }, async () => {
  await withPanel([entry('GET', '/api/open')], async (page) => {
    await page.getByRole('radio', { name: 'Refusal test' }).check();

    assert.match(await page.locator('#output').inputValue(), /^\/\/ No refusal test: no call was sent with a session, a token or a key after a sign-in\.\n$/);
    assert.equal(await page.locator('#run code').count(), 0);
  });
});
