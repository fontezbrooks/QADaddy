// The written browser test on pages with rows and with calls of one name: each is recorded in a real Chromium, and the fourth
// output of the panel is run with the real test runner. The chain of the demo site and small sites are in browser.spec.ts.
// Run alone:   node --test tests/browser-rows.spec.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Browser, type Page, chromium } from 'playwright-core';
import { browserTest, fromHar } from '../../extension/lib/recording.ts';
import { get, itemAt, listOf, parse, text as textOf } from '../../extension/test/helpers.ts';
import { SPEEDS, html, json, play, projectIn, testIn } from './browser-project.ts';
import * as clicksPage from './clicks-page.ts';
import { executablePath, serveExtension, skip } from './panel-page.ts';
import { type Call, type Listening, listen } from './proxy.ts';
import { type Site, build, start } from './site.ts';

const { PASSWORD, create, signIn, until } = clicksPage;

let dir: string;
let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-rows-'));
  if (!process.env.SKIP_BUILD) build();
  [extension, browser] = await Promise.all([serveExtension(), chromium.launch({ executablePath })]);
});

after(async () => {
  await browser?.close();
  await extension?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const withPage = (address: string, use: (beside: clicksPage.Beside) => Promise<void>): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);
const makeProject = (text: string): string => projectIn(dir, text);

// ---------- rows ----------

test('the chain with Add on the demo passes 20 times on one database, with ever more rooms of one name', { skip }, async () => {
  const site = await start(join(dir, 'rows.db'), { AUTH_RATE_LIMIT: 'off' });
  try {
    let text = '';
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
      const actions = listOf(get(parse(await save()), 'log', '_QADaddy', 'actions'), 'the saved actions');
      assert.deepEqual(actions.filter((action) => get(action, 'row')).map((action) => [get(action, 'element', 'name'), listOf(get(action, 'row', 'rows'), 'the rows').length]), [['Add', 1], ['Share this room', 1], ['Create invite', 1], ['Revoke', 1]]);
      assert.equal(browserTest(fromHar(await save())).text, text);
    });
    const { code, printed } = await play(makeProject(text), { QADADDY_PASSWORD: PASSWORD }, ['--repeat-each=20', '--workers=2']);

    assert.equal(code, 0, printed);
    assert.match(printed, /20 passed/);
  } finally {
    await site.stop();
  }
});

/** Records `use(page)` on a small site, writes the test and gives its text and the calls the recording made. `api` is the address of its API, if that is another one. */
async function recordOnSite(site: Listening, use: (page: Page) => Promise<unknown>, api = ''): Promise<{ text: string; made: string[] }> {
  let text = '';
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
const writesOf = (site: Listening): string[] => site.received.splice(0).filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${url}`);

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
/** A site with a list of records, whose newest comes first. POST gives no id. `row(record)` is the HTML of one, `press` does its write. */
async function listSite(
  row: string, { count = 4, around = '<ul id="list"></ul>', draw = 'list.innerHTML = records.map(row).join("");' }: { count?: number; around?: string; draw?: string } = {},
): Promise<Listening & { records: { id: string; name: string }[] }> {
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
const onlyOne = (id: string): string => `[data-record="${id}"]`;

// Where the id of a row can be, and what is clicked: [the row, the target in the row of `id`].
const LISTS: Record<string, [row: string, target: (id: string) => string]> = {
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
  const teams: Record<string, number[]> = { a: [1], b: [3, 2] };
  const site = await listen((call, response) => {
    if (call.url === '/graphql') json(response, { data: { list: (teams[String(get(parse(call.body), 'variables', 'team'))] ?? []).map((n) => ({ id: uuid(n), type: 'room' })) } });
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
    setTimeout(answer, call.method === 'OPTIONS' ? 300 : call.url === '/api/me' ? 1400 : 0);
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
    const same = await play(folder, { QADADDY_RECORD_ID: '' }); // as GitHub Actions gives a variable that is not set
    assert.equal(same.code, 0, same.printed);
    assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(2)}`]);

    site.records.splice(0, 4, ...[11, 12, 13].map((n) => ({ id: uuid(n), name: 'Same' })));
    const set = await play(folder, { QADADDY_RECORD_ID: uuid(12) });
    assert.equal(set.code, 0, set.printed);
    assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(12)}`]);

    const other = await play(folder, {});
    assert.equal(other.code, 1);
    assert.match(other.printed, /› Click "Open"/);
    assert.match(other.printed, /no row with the id of this record in QADADDY_RECORD_ID\. Is this another database\? Then set QADADDY_RECORD_ID to the id of a record there/);

    for (const id of ['x"], li, [y="', `${uuid(12)}"`, 'a b c d e', '12345', 'one/../two', '${uuid}']) {
      const refused = await play(folder, { QADADDY_RECORD_ID: id });
      assert.equal(refused.code, 1, id);
      assert.match(refused.printed, /Error: QADADDY_RECORD_ID cannot be used as an id\. It must have 6 characters or more/, id);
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
    const warnings = ({ printed }: { printed: string }) => listOf(get(testIn(printed), 'annotations'), 'the notes').map((note) => `${get(note, 'type')}: ${get(note, 'description')}`);

    assert.deepEqual([same.code, warnings(same)], [0, []]);
    assert.equal(more.code, 0);
    assert.match(warnings(more).join(), /^warning: 5 elements look like this one, 4 in the recording\./);
  } finally {
    await site.stop();
  }
});

test('questions of the browser get the answer the person gave, and one that was not asked before gets Cancel', { skip }, async () => {
  const page = (isAsking: boolean) => `<button onclick="if (confirm('Delete Ann?')) fetch('/api/yes', { method: 'POST' })">Yes</button><button onclick="if (!confirm('Sure?')) fetch('/api/no', { method: 'POST' })">No</button>
    <button onclick="alert('Saved'); fetch('/api/alert', { method: 'POST' })">Tell</button><button onclick="${isAsking ? "if (!confirm('New?')) return;" : ''} fetch('/api/plain', { method: 'POST' })">Plain</button>`;
  let isAsking = false;
  const site = await listen((call, response) => (call.url.startsWith('/api/') ? json(response, {}) : html(response, page(isAsking))));
  try {
    const { text, made } = await recordOnSite(site, async (tab) => {
      const answers = [true, false, true];
      tab.on('dialog', async (dialog) => { await new Promise<void>((done) => { setTimeout(done, 1_500); }); await (answers.shift() ? dialog.accept() : dialog.dismiss()); });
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

type Kind = 'list' | 'count';
const KIND_NAMES: Kind[] = ['list', 'count'];
const CARDS = { list: { data: { cards: [{ id: 'a', title: 'One' }] } }, count: { data: { cards: 7 } } };
const gql = (kind: string, more = '') => `post('/graphql', { operationName: 'Cards', query: 'query Cards { cards }', variables: { at: new Date().toISOString(), filter: { kind: '${kind}' }${more} } })`;
const HASH = { list: 'a'.repeat(63) + '1', count: 'b'.repeat(63) + '2' };
const PAIRS: Record<string, string[]> = {
  'GraphQL variables': [gql('list'), gql('count')],
  'a query in the address': ["get('/api/cards?kind=list&_=' + Date.now())", "get('/api/cards?kind=count&_=' + Date.now())"],
  'several operations in one request': KIND_NAMES.map((kind) => `post('/graphql', [{ operationName: 'Me', query: 'query Me { me }' }, { operationName: 'Cards', query: 'query Cards { cards }', variables: { kind: '${kind}' } }])`),
  'only a hash and variables': KIND_NAMES.map((kind) => `post('/graphql', { operationName: 'Cards', variables: { session: crypto.randomUUID() }, extensions: { persistedQuery: { version: 1, sha256Hash: '${HASH[kind]}' } } })`),
};
/** Which of the two a request asks for. */
const kindOf = ({ url, body }: Call): Kind => (`${url}${body}`.includes('count') || body.includes(HASH.count) ? 'count' : 'list');

interface PairSite extends Listening { answers: Partial<Record<Kind, { status?: number; body?: unknown }>>; send: string[]; pages: number }

/**
 * A page whose button sends `pair` at once. Every page has another order of sending, and of answering. `answers` can change
 * what the site says, and `send` what the page sends.
 */
async function pairSite(pair: string[]): Promise<PairSite> {
  const site: Omit<PairSite, keyof Listening> = { answers: {}, send: pair, pages: 0 };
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

const recordPair = (site: Listening, api?: string) => recordOnSite(site, async (page) => {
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

      for (const kind of KIND_NAMES) {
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
        site.send = [itemAt(pair, left)];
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
    const annotations = listOf(get(testIn(printed), 'annotations'), 'the notes');
    assert.equal(annotations.length, 1);
    assert.match(textOf(get(annotations[0], 'description'), 'the note'), /^Not checked: the fields of an answer to POST .*\/graphql Cards\. Several calls have this name/);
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
      const isFirst = Number(textOf(get(parse(call.body), 'variables', 'id'), 'the id').slice(0, 8)) % 2 === 0;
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
