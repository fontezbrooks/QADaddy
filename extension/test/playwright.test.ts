// The Playwright test: its text, and what it does when it runs. Here it runs against a stand-in for
// @playwright/test, so nothing has to be installed. demo/tests/playwright.spec.mjs runs it for real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { correlate } from '../lib/correlate.ts';
import { generateTypeScript, howToRun } from '../lib/codegen.ts';
import { toSteps } from '../lib/har.ts';
import { generatePlaywright } from '../lib/playwright.ts';
import type { Step } from '../lib/types.ts';
import { get, itemAt, jwt, listOf, loadActionSteps, loadApiKeySteps, loadCsrfSessionSteps, loadCsrfSteps, loadWriteSteps, makeStep, messageOf, parse, responseId, text, there } from './helpers.ts';
import { answer, asRecorded, play } from './stand-in.ts';

const API = 'https://api.example.com';
const APP = 'https://app.example.com';
const ID = 'room-77aa01bc9d';
const JSON_TYPE = { name: 'Content-Type', value: 'application/json' };
const FORM_TYPE = { name: 'Content-Type', value: 'application/x-www-form-urlencoded' };

declare global {
  var pwned: unknown;
}

const generate = (steps: Step[], options?: { redact?: boolean; skipFields?: string[] }): string => generatePlaywright(steps, correlate(steps).links, options);

// ---------- the file ----------

test('the demo chain becomes one test with one named step per request, and needs only @playwright/test', async () => {
  const text = generate(loadWriteSteps());

  const { tests, titles } = await play(text, { env: { QADADDY_AUTHORIZATION: 'Bearer x' }, reply: asRecorded(loadWriteSteps()) });

  assert.deepEqual(text.match(/from '.*'/g), ["from '@playwright/test'"]);
  assert.equal(tests.length, 1);
  assert.deepEqual(titles, ['1. POST /api/assets', '2. POST /api/rooms', '3. POST /api/rooms/{rooms2.data.id}/assets']);
  assert.doesNotMatch(text, /\bfetch\(|jar/i, "Playwright's own request context sends the requests and keeps the cookies");
});

test('a step is written as a person would write it', () => {
  const text = generate(loadWriteSteps());

  assert.ok(text.includes([
    '  const assets1 = await test.step("1. POST /api/assets", async () => {',
    '    const response = await request.post(`${BASE_URL}/api/assets`, {',
    '      headers: { Authorization: QADADDY_AUTHORIZATION, "Content-Type": "application/json" },',
    '      data: { type: "clock", name: "Lobby clock", timezone: "America/Chicago" },',
    '    }).catch(reasonOnly);',
    '    expect(response.status(), await refusal(response)).toBe(201);',
    '    const body = await response.json().catch(() => null);',
    '    expect(body?.data?.id ?? "", "data.id, which step 3 sends").not.toBe("");',
    '    expect(fieldChanges([body], {"data":{"id":"string","type":"string","name":"string","timezone":"string","createdAt":"string"}}, ""), "fields that changed since the recording").toEqual([]);',
    '    return body;',
    '  });',
  ].join('\n')), text);
});

test('the run command names the file, what it needs and a place for each variable that must be set', () => {
  const steps = loadCsrfSteps();
  const { links } = correlate(steps);

  const run = howToRun('playwright', steps, links);
  const open = howToRun('playwright', steps, links, { redact: false });

  assert.deepEqual(run, {
    file: 'chain.spec.ts',
    intro: 'Save as chain.spec.ts in the test folder of your project and run with @playwright/test 1.50 or newer:',
    command: "QADADDY_PASSWORD='...' npx playwright test chain.spec.ts",
  });
  assert.equal(there(open, 'how to run it').command, 'npx playwright test chain.spec.ts');
  assert.ok(generatePlaywright(steps, links).includes(`// ${run.intro}  ${run.command}\n`), 'the file has the same line');
});

test('every fixture gives a file that runs against the recorded answers, with secrets redacted or not', async () => {
  const folder = new URL('./fixtures/', import.meta.url);
  for (const name of readdirSync(folder)) {
    const steps = toSteps(listOf(get(parse(readFileSync(new URL(name, folder), 'utf8')), 'log', 'entries'), name));
    for (const redact of [true, false]) {
      const { sent, error } = await play(generate(steps, { redact }), { env: redact ? { QADADDY_PASSWORD: 'p', QADADDY_AUTHORIZATION: 'a' } : {}, reply: asRecorded(steps) });

      assert.equal(error, null, name);
      assert.equal(sent.length, steps.filter(({ leftOut }) => !leftOut).length);
    }
  }
});

test('a recording with nothing to replay says so', () => {
  const leftOut = loadActionSteps().filter((step) => step.leftOut);

  assert.equal(generate([]), generateTypeScript([], []));
  assert.equal(generate(leftOut), generateTypeScript(leftOut, []));
  assert.equal(howToRun('playwright', leftOut, []), null);
});

// ---------- what each step checks ----------

test('each step checks the recorded status, an error too, and stops the chain at the step that answers another', async () => {
  const steps = [makeStep({ url: `${API}/a` }), { ...makeStep({ url: `${API}/gone` }), status: 404 }, makeStep({ url: `${API}/c` })];
  const text = generate(steps);

  const good = await play(text, { reply: (_call, index) => answer(itemAt([200, 404, 200], index), '') });
  const bad = await play(text, { reply: () => answer(200, 'a response that worked') });

  assert.equal(good.error, null);
  assert.equal(good.sent.length, 3);
  assert.equal(bad.sent.length, 2);
  assert.match(messageOf(bad.error), /Expected: 404\nReceived: 200/);
  assert.doesNotMatch(messageOf(bad.error), /worked/, 'a success is not shown: it can hold a token');
});

test('where a replay can rightly differ (a redirect, a 304, no answer) any success will do', async () => {
  for (const status of [302, 304, 0]) {
    const text = generate([{ ...makeStep({ url: `${API}/a` }), status }]);

    const good = await play(text, { reply: () => answer(204, '') });
    const bad = await play(text, { reply: () => answer(500, 'It broke') });

    assert.equal(good.error, null);
    assert.match(messageOf(bad.error), /The server answered 500: It broke/);
  }
});

test('a value a later step needs is checked where it is returned, and named with the steps that send it', async () => {
  const steps = [
    makeStep({ url: `${API}/rooms`, method: 'POST', response: { list: [{ 'room-id': ID }] } }),
    makeStep({ url: `${API}/rooms/${ID}` }),
    makeStep({ url: `${API}/other` }),
    makeStep({ url: `${API}/rooms/${ID}/assets?again=${ID}` }),
  ];
  const text = generate(steps);

  for (const body of [{}, { list: [] }, { list: [{ 'room-id': null }] }, { list: [{ 'room-id': '' }] }, 'null', []]) {
    const { sent, error } = await play(text, { reply: () => answer(200, body) });

    assert.equal(sent.length, 1);
    assert.match(messageOf(error), /^list\[0\]\["room-id"\], which steps 2 and 4 send\n/);
  }
  assert.equal(there(text.match(/which steps? /g), 'the checks').length, 1, 'one value, one check');
  assert.equal(there(text.match(/response\.json\(\)/g), 'the reads').length, 1, 'a response no step needs is not read');
});

test('an answer that is nothing but an id gives it to the later steps, and is checked as "the response"', async () => {
  const steps = [makeStep({ url: `${API}/rooms`, method: 'POST', response: ID }), makeStep({ url: `${API}/rooms/${ID}` })];

  const good = await play(generate(steps), { reply: () => answer(200, '"room-new0001"') });
  const bad = await play(generate(steps), { reply: () => answer(200, '""') });

  assert.equal(itemAt(good.sent, 1).url, `${API}/rooms/room-new0001`);
  assert.match(messageOf(bad.error), /^the response, which step 2 sends\n/);
});

test('a text whose content type an earlier answer gave is sent with the type of this run, and as it was recorded', async () => {
  const type = 'application/vnd.api2+text';
  const steps = [makeStep({ url: `${API}/uploads`, response: { type } }), { ...makeStep({ url: `${API}/raw`, method: 'POST', headers: [{ name: 'Content-Type', value: type }] }), body: 'not {json}' }];

  const { sent } = await play(generate(steps), { reply: () => answer(200, { type: 'application/vnd.api3+text' }) });

  assert.deepEqual([itemAt(sent, 1).headers, itemAt(sent, 1).data], [{ 'Content-Type': 'application/vnd.api3+text' }, 'not {json}']);
});

test('a new id of 0 is a value and is sent', async () => {
  const steps = [makeStep({ url: `${API}/items`, response: { id: 123456 } }), makeStep({ url: `${API}/items/123456` })];

  const { sent, error } = await play(generate(steps), { reply: () => answer(200, { id: 0 }) });

  assert.equal(error, null);
  assert.equal(itemAt(sent, 1).url, `${API}/items/0`);
});

test('a success that is no longer JSON fails the value check, and is not shown', async () => {
  const steps = [makeStep({ url: `${API}/token`, response: { id: ID } }), makeStep({ url: `${API}/rooms/${ID}` })];

  const { sent, error } = await play(generate(steps), { reply: () => answer(200, 'live_token_1') });

  assert.equal(sent.length, 1);
  assert.match(messageOf(error), /^id, which step 2 sends\n/);
  assert.doesNotMatch(messageOf(error), /live_token/);
});

test('a refused request shows the answer of the server, and not the request', async () => {
  const steps = [makeStep({ url: `${API}/me?api_key=recorded-key`, headers: [{ name: 'Authorization', value: 'Bearer recorded' }] })];

  const { error } = await play(generate(steps), { env: { QADADDY_AUTHORIZATION: 'Bearer live-token', QADADDY_API_KEY: 'live-key' }, reply: () => answer(401, { error: 'Not signed in' }) });

  assert.match(messageOf(error), /The server answered 401: \{"error":"Not signed in"\}/);
  assert.doesNotMatch(messageOf(error), /live-/);
});

test('a request that gets no answer fails with the reason only: Playwright adds the headers it sent', async () => {
  const steps = [makeStep({ url: `${API}/me`, headers: [{ name: 'Authorization', value: 'Bearer recorded' }] })];
  const reply = () => { throw new Error('apiRequestContext.get: connect ECONNREFUSED\nCall log:\n  - → GET https://api.example.com/me\n    - Authorization: Bearer live-token'); };

  const { error } = await play(generate(steps), { env: { QADADDY_AUTHORIZATION: 'Bearer live-token' }, reply });

  assert.equal(messageOf(error), 'apiRequestContext.get: connect ECONNREFUSED');
  assert.doesNotMatch(text(get(error, 'stack'), 'its stack'), /live-token/);
});

// ---------- linked values ----------

test('ids from this run are put into the path, the query, a JSON body, a form and a header with its scheme word', async () => {
  const recorded = { id: ID, number: 1234567, text: '7654321', gid: 'gid://shop/Product/1234567', token: 'abc123def456' };
  const live = { id: 'room-new0001', number: 7777777, text: '8888888', gid: 'gid://shop/Product/9&+', token: 'new123new456' };
  const steps = [
    makeStep({ url: `${API}/start`, method: 'POST', response: { data: recorded } }),
    makeStep({ url: `${API}/rooms/${recorded.id}?after=${encodeURIComponent(recorded.gid)}`, headers: [{ name: 'Authorization', value: `Bearer ${recorded.token}` }] }),
    makeStep({ url: `${API}/json`, method: 'POST', headers: [JSON_TYPE], body: { a: [recorded.id], same: recorded.number, asText: String(recorded.number), asNumber: Number(recorded.text) } }),
    { ...makeStep({ url: `${API}/form`, method: 'POST', headers: [FORM_TYPE] }), body: `x=1+2&product=${encodeURIComponent(recorded.gid)}` },
  ];

  const text = generate(steps);
  const { sent, error } = await play(text, { reply: () => answer(200, { data: live }) });

  assert.equal(error, null);
  assert.equal(itemAt(sent, 1).url, `${API}/rooms/room-new0001?after=${encodeURIComponent(live.gid)}`);
  assert.deepEqual(itemAt(sent, 1).headers, { Authorization: 'Bearer new123new456' });
  assert.deepEqual(itemAt(sent, 2).data, { a: ['room-new0001'], same: 7777777, asText: '7777777', asNumber: 8888888 });
  assert.equal(itemAt(sent, 3).data, `x=1+2&product=${encodeURIComponent(live.gid)}`);
  for (const value of Object.values(recorded)) assert.ok(!text.includes(String(value)), `${value} is not in the file`);
});

test('a number from a response is sent as text in a header', async () => {
  const steps = [makeStep({ url: `${API}/items`, response: { id: 123456 } }), makeStep({ url: `${API}/next`, headers: [{ name: 'X-Item-Id', value: '123456' }] })];

  const { sent, error } = await play(generate(steps), { reply: () => answer(200, { id: 777777 }) });

  assert.equal(error, null);
  assert.deepEqual(itemAt(sent, 1).headers, { 'X-Item-Id': '777777' });
});

test('the ids of the demo recording are not in the file', () => {
  const steps = loadWriteSteps();

  const text = generate(steps);

  assert.ok(text.includes('data: { assetId: assets1.data.id }'));
  for (const step of steps.slice(0, 2)) assert.ok(!text.includes(responseId(step)));
});

// ---------- secrets, sign-in, cookies ----------

test('secrets have the names the TypeScript script gives them, and none is in the file', () => {
  for (const load of [loadWriteSteps, loadCsrfSteps, loadCsrfSessionSteps, loadApiKeySteps, loadActionSteps]) {
    const steps = load();
    const { links } = correlate(steps);
    const variables = (text: string) => text.match(/const \w+ = process\.env\.\w+ \?\? .*/g);

    const text = generatePlaywright(steps, links);

    assert.deepEqual(variables(text), variables(generateTypeScript(steps, links)));
    assert.doesNotMatch(text, /demo-password|demo-token|session_token|[0-9a-f]{64}/);
  }
});

test('a missing variable is asked for when the test runs, before it sends anything, and not when the file is loaded', async () => {
  const { tests, sent, error } = await play(generate(loadCsrfSteps()), { reply: () => answer(200, {}) });

  assert.equal(tests.length, 1, 'the other tests of the project can still run');
  assert.equal(sent.length, 0);
  assert.match(messageOf(error), /Set the QADADDY_PASSWORD environment variable/);
});

test('a sign-in sends QADADDY_PASSWORD and the recorded address, or QADADDY_EMAIL, and leaves the cookies to Playwright', async () => {
  const steps = loadCsrfSteps();
  const text = generate(steps);

  const plain = await play(text, { env: { QADADDY_PASSWORD: 'typed' }, reply: asRecorded(steps) });
  const other = await play(text, { env: { QADADDY_PASSWORD: 'typed', QADADDY_EMAIL: 'sam@example.com' }, reply: asRecorded(steps) });

  assert.deepEqual(itemAt(plain.sent, 0).data, { email: 'demo@example.com', password: 'typed' });
  assert.deepEqual(itemAt(other.sent, 0).data, { email: 'sam@example.com', password: 'typed' });
  assert.ok(plain.sent.every(({ headers }) => !Object.keys(headers).some((name) => /^cookie$/i.test(name))));
});

test('a session older than the recording is read from QADADDY_COOKIE and sent on every step to its address only', async () => {
  const cookie = { name: 'Cookie', value: 'sid=recorded' };
  const steps = [makeStep({ url: `${API}/a`, headers: [cookie] }), makeStep({ url: `${API}/b` }), makeStep({ url: `${APP}/c` })];

  const { sent } = await play(generate(steps), { env: { QADADDY_COOKIE: 'sid=live' }, reply: () => answer(200, '') });

  assert.deepEqual(sent.map(({ headers }) => headers.Cookie), ['sid=live', 'sid=live', undefined]);
});

test('each address has its base URL, and Origin follows the one of the page', async () => {
  const steps = [makeStep({ url: `${API}/a`, method: 'POST', headers: [{ name: 'Origin', value: APP }] }), makeStep({ url: 'https://other.example.com/b' })];

  const { sent } = await play(generate(steps), { env: { BASE_URL: 'http://localhost:1', BASE_URL_2: 'http://localhost:2', BASE_URL_3: 'http://localhost:3' }, reply: () => answer(200, '') });

  assert.deepEqual(sent.map(({ url }) => url), ['http://localhost:1/a', 'http://localhost:2/b']);
  assert.equal(itemAt(sent, 0).headers.Origin, 'http://localhost:3');
});

test('a refused token that expired is named with its time and the way to pass a new one, and is not shown', async () => {
  const later = `Bearer ${jwt({ exp: Date.UTC(2100, 0, 1) / 1000 })}`;
  const expired = `Bearer ${jwt({ exp: Date.UTC(2026, 0, 2, 3, 4, 5) / 1000 })}`;
  const text = generate([makeStep({ url: `${API}/me`, headers: [{ name: 'Authorization', value: later }] })]);
  const failure = async (token: string, status: number): Promise<string> => messageOf((await play(text, { env: { QADADDY_AUTHORIZATION: token }, reply: () => answer(status, 'no') })).error);

  assert.match(text, /missing\("QADADDY_AUTHORIZATION"\); \/\/ The recorded token expires at 2100-01-01T00:00:00Z\./);
  for (const status of [401, 403]) {
    const message = await failure(expired, status);
    assert.match(message, /The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z\. Copy the Authorization header/);
    assert.match(message, /QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test chain\.spec\.ts/);
    assert.ok(!message.includes(itemAt(expired.split('.'), 1)));
  }
  for (const [token, status] of [[expired, 500], [later, 401], ['Bearer opaque', 401]] satisfies [string, number][]) assert.doesNotMatch(await failure(token, status), /expired/);
});

test('each command in the Playwright test, the one for a new token too, names the file of the Playwright test', () => {
  const text = generate([makeStep({ url: `${API}/me`, headers: [{ name: 'Authorization', value: `Bearer ${jwt({ exp: Date.UTC(2100, 0, 1) / 1000 })}` }] })]);

  assert.deepEqual(text.match(/QADADDY_AUTHORIZATION='.*?' npx playwright test [\w.]+/g), [
    "QADADDY_AUTHORIZATION='...' npx playwright test chain.spec.ts",
    "QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test chain.spec.ts",
  ]);
});

// ---------- left-out steps ----------

test('a left-out step sends nothing and is a skipped step at its place', async () => {
  const steps = loadActionSteps();
  const text = generate(steps);

  const { titles, skipped, sent } = await play(text, { env: { QADADDY_PASSWORD: 'p' }, reply: asRecorded(steps) });

  assert.equal(sent.length, 15);
  assert.equal(titles.length, 15);
  assert.equal(skipped.length, 3);
  assert.match(itemAt(skipped, 2), /^13\. Left out: POST \/ \(Next\.js Server Action/);
  assert.ok(text.indexOf('"12. ') < text.indexOf('"13. Left out') && text.indexOf('"13. Left out') < text.indexOf('"14. '));
});

test('a chain that cannot be replayed fails with the reason before its first request', async () => {
  const steps = [
    makeStep({ url: `${API}/a` }),
    { ...makeStep({ url: `${APP}/`, method: 'POST' }), responseBody: `1:{"id":"${ID}"}`, leftOut: 'Next.js Server Action' },
    makeStep({ url: `${API}/rooms/${ID}` }),
  ];

  const { sent, error } = await play(generate(steps), { reply: () => answer(200, '') });

  assert.equal(sent.length, 0);
  assert.match(messageOf(error), /^This chain cannot be replayed as recorded\.\nStep 3 .* step 2 is left out/);
});

// ---------- recorded values are data ----------

const HOSTILE = '\'"`${globalThis.pwned = 1}\\ \r\n */ // </script>';

test('quotes, backticks, ${, backslashes and line breaks in any recorded value arrive unchanged', async () => {
  const boundary = 'XX';
  const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="password"\r\n\r\nrecorded\r\n--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\n${HOSTILE}\r\n--${boundary}--\r\n`;
  const url = new URL(`${API}/it's/\`\${globalThis.pwned = 1}\`/x`);
  url.searchParams.set(HOSTILE, HOSTILE);
  const steps = [
    makeStep({ url: url.href, method: 'POST', headers: [JSON_TYPE, { name: 'X-Note', value: '\'"`${1}\\' }], body: { [HOSTILE]: [HOSTILE], operationName: HOSTILE }, response: { [HOSTILE]: ID } }),
    { ...makeStep({ url: `${API}/raw`, method: 'POST', headers: [{ name: 'Content-Type', value: 'text/plain' }] }), body: HOSTILE },
    { ...makeStep({ url: `${API}/multi`, method: 'POST', headers: [{ name: 'Content-Type', value: `multipart/form-data; boundary=${boundary}` }] }), body: multipart },
    makeStep({ url: `${API}/use/${ID}` }),
  ];

  const { sent, error } = await play(generate(steps), { env: { QADADDY_PASSWORD: 'typed' }, reply: asRecorded(steps) });

  assert.equal(error, null);
  assert.equal(globalThis.pwned, undefined);
  assert.equal(new URL(itemAt(sent, 0).url).searchParams.get(HOSTILE), HOSTILE);
  assert.equal(new URL(itemAt(sent, 0).url).pathname, url.pathname);
  assert.equal(itemAt(sent, 0).headers['X-Note'], '\'"`${1}\\');
  assert.deepEqual(itemAt(sent, 0).data, { [HOSTILE]: [HOSTILE], operationName: HOSTILE });
  assert.equal(itemAt(sent, 1).data, HOSTILE);
  assert.equal(itemAt(sent, 2).data, multipart.replace('recorded', 'typed'));
  assert.equal(itemAt(sent, 3).url, `${API}/use/${ID}`);
});

test('a text body sent as application/json is passed as bytes, because Playwright would quote it', async () => {
  const raw = (body: string, type: string): Step => ({ ...makeStep({ url: `${API}/raw`, method: 'POST', headers: [{ name: 'content-type', value: type }] }), body });
  const steps = [raw('not {json}', 'Application/json; charset=utf-8'), raw('"text"', 'application/json'), raw('{"a":1}\n{"b":2}\n', 'application/x-ndjson')];

  const { sent } = await play(generate(steps), { reply: () => answer(200, '') });

  assert.ok(Buffer.isBuffer(itemAt(sent, 0).data));
  assert.equal(String(itemAt(sent, 0).data), 'not {json}');
  assert.equal(itemAt(sent, 1).data, '"text"');
  assert.equal(itemAt(sent, 2).data, '{"a":1}\n{"b":2}\n');
});

test('every method is sent, also one Playwright has no function for, and a step without headers or body has no options', async () => {
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'PROPFIND'];
  const text = generate(methods.map((method) => makeStep({ url: `${API}/a`, method })));

  const { sent } = await play(text, { reply: () => answer(200, '') });

  assert.deepEqual(sent.map(({ method }) => method), methods);
  assert.ok(text.includes('await request.get(`${BASE_URL}/a`).catch(reasonOnly);'));
});

test('a GraphQL step is named after its operation', async () => {
  const steps = [makeStep({ url: `${API}/graphql`, method: 'POST', headers: [JSON_TYPE], body: { operationName: 'CreatePost', query: 'mutation CreatePost { id }' } })];

  const { titles } = await play(generate(steps), { reply: () => answer(200, '') });

  assert.deepEqual(titles, ['1. POST /graphql CreatePost']);
});

// ---------- the time limit ----------

const manySteps = (count: number): Step[] => Array.from({ length: count }, (_, at) => makeStep({ url: `https://api.example.com/things/${at}x`, response: { a: 1 } }));

test('a test of up to 30 calls has the time limit of Playwright, and a longer one a limit that grows with its calls', () => {
  assert.doesNotMatch(generatePlaywright(manySteps(30), []), /setTimeout/);
  for (const [count, wanted] of [[31, '92_000'], [100, '230_000'], [400, '830_000']] satisfies [number, string][]) assert.ok(generatePlaywright(manySteps(count), []).includes(`  test.setTimeout(test.info().timeout && Math.max(test.info().timeout, ${wanted}));\n`), String(count));
});

test('a step that is left out counts for no time', () => {
  const steps = [...manySteps(30), { ...makeStep({ url: 'https://api.example.com/page' }), leftOut: 'a page' }];
  assert.doesNotMatch(generatePlaywright(steps, []), /setTimeout/);
});

test('the limit of a long test is never lower than the one of the project, and none stays none', async () => {
  const steps = manySteps(31);
  for (const [timeout, wanted] of [[30_000, 92_000], [600_000, 600_000], [0, 0]] satisfies [number, number][]) {
    const { limits, error } = await play(generatePlaywright(steps, []), { reply: asRecorded(steps), timeout });

    assert.equal(error, null);
    assert.deepEqual(limits, [wanted]);
  }
});
