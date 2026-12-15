// The extension's panel in a real Chromium: panel.html is served as it is, with a stand-in for
// chrome.devtools that hands it recorded entries. Checks what a user sees and what a screen reader
// is given for a step the script leaves out. It lives here because it needs playwright-core.
// Skipped when there is no Chromium:   npx playwright-core install chromium   or set CHROMIUM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const EXTENSION_DIR = fileURLToPath(new URL('../../extension', import.meta.url));
const FIXTURE = join(EXTENSION_DIR, 'test/fixtures/demo-action-chain.har.json');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };
const ORIGIN = 'http://localhost:3000';
const executablePath = process.env.CHROMIUM ?? chromium.executablePath();
const skip = existsSync(executablePath) ? false : `no Chromium at ${executablePath}`;

// What panel.js uses of chrome.devtools: the listener it adds is kept, so the test can call it.
const FAKE_CHROME = `
  window.chrome = { devtools: {
    network: { onRequestFinished: { addListener: (listener) => { window.__deliver = listener; }, removeListener: () => {} } },
    inspectedWindow: { eval: (_expression, done) => done(${JSON.stringify(ORIGIN)}) },
  } };
`;

const entry = (method, path, { headers = [], mimeType = 'application/json', text = '{}' } = {}, second = 0) => ({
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

let server;
let browser;
let base;

before(async () => {
  if (skip) return;
  server = createServer((request, response) => {
    const file = join(EXTENSION_DIR, normalize(new URL(request.url, 'http://x').pathname));
    if (!file.startsWith(EXTENSION_DIR) || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
});

/** Opens the panel, records `entries` as the extension would receive them, and stops. */
async function record(entries) {
  const page = await browser.newPage();
  await page.addInitScript(FAKE_CHROME);
  await page.goto(`${base}/panel.html`);
  await page.click('#toggle');
  await page.evaluate((recorded) => {
    for (const item of recorded) window.__deliver({ ...item, getContent: (done) => done(item.response.content.text, item.response.content.encoding) });
  }, entries);
  await page.click('#toggle');
  return page;
}

test('the panel strikes a Server Action and the page fetches through and writes the reason next to each', { skip }, async () => {
  const page = await record(JSON.parse(readFileSync(FIXTURE, 'utf8')).log.entries);
  try {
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
  const page = await record(JSON.parse(readFileSync(FIXTURE, 'utf8')).log.entries);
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
    assert.match(warning[0], /^Cannot be replayed: step 3 URL path = thing-4f9a2c7e11\. Step 3 \(GET \/api\/things\/\{recorded value\}\) sends a value in its URL path that only the response of step 2 returned, and step 2 is left out \(Next\.js Server Action/);
    assert.match(warning[0], /The script stops before it sends anything\. Remove step 3 in the panel/);
    for (const language of ['typescript', 'bash']) {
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
