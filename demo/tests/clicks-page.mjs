// What the tests of recorded clicks share: a page in one tab and the panel beside it in another. The stand-in for
// chrome.devtools runs each `eval` of the panel in the page, and hands the panel every call the page makes. What only a
// real DevTools does (holding an `eval` while a page loads) is done here by `hold`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { locatorCode } from '../../extension/lib/browser-test.ts';
import { recorderCall } from '../../extension/lib/recorder.js';
import { serve } from './panel-page.mjs';

// The seeded user's password. Local test credentials, printed in the README; not a secret.
export const PASSWORD = 'demo-password';
const POLL_MS = 50;
const WAIT_MS = 10_000;
const LANGUAGES = ['typescript', 'bash', 'playwright'];

const FAKE_CHROME = `
  window.chrome = { runtime: { getManifest: () => ({ version: '0.1.0' }) }, devtools: {
    network: { onRequestFinished: { addListener: (listener) => { window.__deliver = listener; }, removeListener: () => { window.__deliver = null; } } },
    inspectedWindow: { eval: (expression, done) => window.__eval(expression).then(({ value, failure }) => done?.(value, failure)) },
  } };
`;

/** A site of small `pages`: path -> (url) => HTML. With `csp` it sends the strictest Content-Security-Policy that still lets the page run. */
export const smallSite = (pages) => serve((request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    return;
  }
  const page = pages[url.pathname];
  const csp = url.searchParams.has('csp') || /csp/.test(request.headers.referer ?? '') ? { 'Content-Security-Policy': "default-src 'none'; require-trusted-types-for 'script'" } : {};
  response.writeHead(page ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8', ...csp }).end(page ? `<!doctype html><title>x</title>${page(url)}` : '');
});

export async function until(check, what) {
  const deadline = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Waited ${WAIT_MS} ms for: ${what}`);
    await sleep(POLL_MS);
  }
}

const asList = (headers) => Object.entries(headers).map(([name, value]) => ({ name, value }));

/**
 * Gives a function that says when the page asked for a finished call. The `startTime` of Playwright is when the call was sent, and
 * that can be later: the browser may first ask another address for leave. But `responseEnd` counts from when the page asked.
 */
async function watchAsked(devtools) {
  const requests = new Map();
  const answered = [];
  devtools.on('Network.requestWillBeSent', ({ requestId, timestamp, wallTime }) => requests.set(requestId, { timestamp, wallTime }));
  devtools.on('Network.responseReceived', ({ requestId, response: { url, timing } }) => {
    const { timestamp, wallTime } = requests.get(requestId) ?? {};
    if (timing && wallTime) answered.push({ url, sentAt: (timing.requestTime - timestamp + wallTime) * 1000, askedAt: wallTime * 1000 });
  });
  await devtools.send('Network.enable');
  // Chrome reads the clock for each listener, so the times of one call differ by a part of a millisecond.
  return (request) => answered.find(({ url, sentAt }) => url === request.url() && Math.abs(sentAt - request.timing().startTime) < 1)?.askedAt ?? request.timing().startTime;
}

/** What Chrome's DevTools hands an extension for a finished call. `askedAt` comes from watchAsked(). */
async function entryOf(request, askedAt) {
  const response = await request.response();
  const type = (await response.allHeaders())['content-type'] ?? '';
  const text = await response.text().catch(() => undefined);
  const { responseEnd } = request.timing();
  const body = request.postData();
  return {
    _resourceType: request.resourceType(),
    startedDateTime: new Date(askedAt(request)).toISOString(),
    time: Math.max(0, responseEnd),
    request: { method: request.method(), url: request.url(), headers: asList(await request.allHeaders()), ...(body === null ? {} : { postData: { mimeType: 'application/json', text: body } }) },
    response: { status: response.status(), headers: asList(await response.allHeaders()), content: { mimeType: type.split(';')[0], text } },
  };
}

/**
 * Opens `address` and the panel beside it, and runs `use` with (`written` only while `isStorageWatched`):
 * page, panel, evals (each `eval` as { expression, value }), written() (all that was ever written to the page's storage),
 * hold(isHeld) (an `eval` fails while held, as in DevTools while a page loads), recorded() (waits until the recorder is in
 * the page: a click in the first tenth of a second is missed), and helpers to read the panel.
 */
export async function withPage({ browser, extension, isStorageWatched = true }, address, use) {
  const [pageContext, panelContext] = await Promise.all([browser.newContext(), browser.newContext()]);
  const evals = [];
  let isHeld = false;
  try {
    const page = await pageContext.newPage();
    const panel = await panelContext.newPage();
    const problems = [];
    panel.on('pageerror', (error) => problems.push(error.message));
    // window.name stays when the next page loads, so it can keep what was written just before.
    if (isStorageWatched) await page.addInitScript(() => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (name, text) {
        window.name += `${name} ${text}\n`;
        return setItem.call(this, name, text);
      };
    });
    await page.goto(address);
    // As DevTools does it. page.evaluate() uses the page's own eval(), which a Content-Security-Policy can forbid.
    const devtools = await pageContext.newCDPSession(page);
    const askedAt = await watchAsked(devtools);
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
      const entry = await entryOf(request, askedAt).catch(() => null);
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

/**
 * Records `use(page)` on a page with `html`, without the panel, and gives `check` the events, `find` (what Playwright finds
 * for a locator) and the page.
 */
export async function recordOn(browser, html, use, check) {
  const page = await browser.newPage();
  try {
    await page.setContent(`<!doctype html><title>x</title>${html}`);
    const call = recorderCall({ startedAt: Date.now() });
    await page.evaluate(call);
    await use(page);
    const events = await page.evaluate(call);
    await check(events, (locator) => new Function('page', `return ${locatorCode(locator)}`)(page), page);
  } finally {
    await page.close();
  }
}

/**
 * What Playwright finds for a locator of the recorder: 'right' is `element` and nothing else, 'none', 'several', 'wrong' is
 * another element, and 'missing' is no locator at all. `element` is a handle.
 */
export async function checkFound(page, locator, element) {
  if (locator === undefined) return 'missing';
  const written = new Function('page', `return ${locatorCode(locator)}`)(page);
  const count = await written.count();
  if (count !== 1) return count === 0 ? 'none' : 'several';
  // getByText finds the words inside the element, and a drawn checkbox is clicked by its label.
  const isRight = await written.evaluate((found, used) => found === used || used.contains(found) || found.closest('label')?.control === used, element);
  return isRight ? 'right' : 'wrong';
}

/**
 * Checks the locator the recorder has for `target`, before the target is used: the page is then as it will be when the
 * browser test looks for it. Returns { locator, tag, role, result }, see checkFound().
 */
export async function checkLocator(page, target) {
  const handle = await target.elementHandle();
  const looked = await handle.evaluateHandle((el) => window[Symbol.for('QADaddy recorder')].lookUp(el));
  const { locator, tag, role } = await looked.evaluate(({ locator: found, element }) => ({ locator: found, tag: element.localName, role: element.getAttribute('role') ?? '' }));
  return { locator, tag, role, result: await checkFound(page, locator, await looked.getProperty('element')) };
}

const USABLE = ['a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
  ...['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox', 'treeitem'].map((role) => `[role=${role}]`)].join(', ');

/**
 * Checks the locators of all visible elements of a page that can be used, as usual and as if there were no test ids. It only
 * reads the page. Returns a list of { hasTestIds, locator, tag, role, result }, see checkFound().
 */
export async function surveyLocators(page) {
  const looked = await page.evaluateHandle((usable) => {
    const { lookUp } = window[Symbol.for('QADaddy recorder')];
    const within = (root) => [...root.querySelectorAll('*')].flatMap((el) => [el, ...(el.shadowRoot ? within(el.shadowRoot) : [])]);
    const isShown = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
    return within(document).filter((el) => el.matches(usable) && isShown(el)).flatMap((el) => [true, false].map((hasTestIds) => ({ hasTestIds, ...lookUp(el, { hasTestIds }) })));
  }, USABLE);
  const list = await looked.evaluate((items) => items.map(({ hasTestIds, locator, element }) => ({ hasTestIds, locator, tag: element.localName, role: element.getAttribute('role') ?? '' })));
  const checked = [];
  for (const [at, item] of list.entries()) {
    const element = await looked.evaluateHandle((items, index) => items[index].element, at);
    const result = await checkFound(page, item.locator, element).catch(() => 'wrong');
    const isThere = await element.evaluate((el) => el.isConnected); // the page can have drawn it anew meanwhile
    if (result === 'right' || isThere) checked.push({ ...item, result });
    await element.dispose();
  }
  return checked;
}

/** The row of one of the recorder's ways as a Playwright locator, as the browser test writes it. */
const rowLocator = (page, { rows, locator }) => {
  const row = rows.reduce((around, { kind, in: place, isOwn, id, isShown }) => {
    const found = isOwn ? around.locator(`${kind}[${place}*="${id}"]`) : around.locator(kind).filter(place === 'text' ? { hasText: id } : { has: page.locator(`[${place}*="${id}"]`) });
    return isShown ? found.and(page.locator(':not([aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *)')) : found;
  }, page);
  return locator === undefined ? row : new Function('page', `return ${locatorCode(locator)}`)(row);
};

/**
 * The visible rows of a page. `known` are the values of the answers so far. Returns a list of { kind, places, isKnown, hasCopy, result }:
 * where ids stand ('text', 'link', 'attribute'), whether one of them is known, whether a hidden part of the page has a row with
 * such an id too, and what the way through that id finds for the first thing in the row that can be used: 'right', 'none',
 * 'several', 'wrong', 'no way', or 'nothing to use'. Only reads.
 */
export async function surveyRows(page, known, limit = 80) {
  const looked = await page.evaluateHandle(([usable, most]) => {
    const { lookUp } = window[Symbol.for('QADaddy recorder')];
    const idsIn = (text) => [...text.match(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? [], ...text.split(/[^\w.~:+=-]+/), ...text.split(/[^A-Za-z0-9]+/)].filter((word) => /^\d{6,}$/.test(word) || (word.length >= 12 && /\d/.test(word) && /[a-z]/i.test(word)));
    const { copy = [], real = [] } = Object.groupBy(document.querySelectorAll('li, tr, article, [role=listitem], [role=row], [role=treeitem]'), (row) => (row.closest('[aria-hidden="true"], [inert]') ? 'copy' : 'real'));
    const copies = copy.map((row) => row.outerHTML).join();
    return real.filter((row) => row.checkVisibility() && row.getBoundingClientRect().height > 0).slice(0, most).map((row) => {
      const all = [row, ...row.querySelectorAll('*')];
      const attributes = (test) => all.flatMap((node) => node.getAttributeNames().filter(test).flatMap((name) => idsIn(node.getAttribute(name))));
      const used = all.find((node) => node !== row && node.matches(usable) && node.checkVisibility() && node.getBoundingClientRect().width > 0 && node.closest('li, tr, article, [role=listitem], [role=row], [role=treeitem]') === row);
      const ids = { text: idsIn(row.textContent), link: attributes((name) => name === 'href'), attribute: attributes((name) => /^(id|data-.*)$/.test(name)) };
      return { kind: row.getAttribute('role') ?? row.localName, ids, copied: Object.values(ids).flat().filter((id) => copies.includes(id)), ...(used ? lookUp(used, { hasWays: true }) : {}) };
    });
  }, [USABLE, limit]);
  const list = await looked.evaluate((items) => items.map(({ kind, ids, copied, ways }) => ({ kind, ids, copied, ways })));
  const checked = [];
  for (const [at, { kind, ids, copied, ways }] of list.entries()) {
    const way = ways?.find(({ rows }) => rows.every(({ id }) => known.has(id)));
    let result = ways === undefined ? 'nothing to use' : 'no way';
    if (way !== undefined) {
      const element = await looked.evaluateHandle((items, index) => items[index].element, at);
      const written = rowLocator(page, way);
      const count = await written.count();
      const isRight = count === 1 && await written.evaluate((found, used) => found === used || used.contains(found) || found.closest('label')?.control === used, element);
      result = count === 1 ? (isRight ? 'right' : 'wrong') : count === 0 ? 'none' : 'several';
      if (result !== 'right' && !await element.evaluate((el) => el.isConnected)) continue; // drawn anew meanwhile
    }
    checked.push({ kind, places: Object.keys(ids).filter((place) => ids[place].length > 0), isKnown: Object.values(ids).flat().some((id) => known.has(id)), hasCopy: copied.some((id) => known.has(id)), result });
  }
  return checked;
}

/** Signs in with the keyboard: types the password and presses Enter. */
export async function signIn(page) {
  await page.getByLabel('Password').click();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Assets and Rooms' }).waitFor();
}

export async function create(page, name, button) {
  await page.locator('form', { has: page.getByRole('button', { name: button }) }).getByLabel('Name').click();
  await page.keyboard.type(name);
  await page.getByRole('button', { name: button }).click();
  await page.getByText(`Created ${name}`).waitFor();
}
