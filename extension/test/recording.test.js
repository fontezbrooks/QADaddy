// A recording saved to a HAR file and opened again (lib/recording.js).
// What is taken out of the file is in redact.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { blockers, cookieNote, hardCoded } from '../lib/codegen.ts';
import { toSteps } from '../lib/har.ts';
import { GENERATORS, chainOf, fileName, fromHar, toHar } from '../lib/recording.ts';
import { harEntry } from './helpers.ts';

const API = 'https://api.test';
const VERSION = '0.1.0';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const FIXTURES = readdirSync(new URL('./fixtures/', import.meta.url)).filter((name) => name.endsWith('.har.json')).sort();

/** A recording as the panel holds it after a recording with every address kept. */
const recordingOf = (entries, more = {}) => ({ entries, origins: [], untickedLinks: [], skipFields: [], isCleaned: false, ...more });
const loadFixture = (name) => recordingOf(JSON.parse(read(`./fixtures/${name}`)).log.entries);
const save = (recording, options) => toHar(recording, { version: VERSION, ...options });
const reopen = (recording, options) => fromHar(save(recording, options).text);

/** All that the panel shows for a recording, but not the recorded values, which a removed secret changes. */
function shown(recording) {
  const { steps, links, activeLinks, unlinked } = chainOf(recording);
  const places = (targets) => targets.map(({ value, ...target }) => target);
  return {
    ...Object.fromEntries(Object.entries(GENERATORS).map(([language, generate]) => [language, generate(steps, activeLinks, { skipFields: recording.skipFields })])),
    links: places(links),
    hardCoded: places(hardCoded(unlinked, steps, activeLinks)),
    blockers: places(blockers(steps, activeLinks)),
    cookieNote: cookieNote(steps),
  };
}

// ---------- A2: the same scripts ----------

test('there are six recordings to try', () => {
  assert.equal(FIXTURES.length, 6);
});

for (const fixture of FIXTURES) {
  test(`${fixture}: the reopened file gives the same three scripts, links, red lines and note`, () => {
    const recording = loadFixture(fixture);

    assert.deepEqual(shown(reopen(recording)), shown(recording));
  });

  test(`${fixture}: with the first link unticked, the reopened file gives the same`, () => {
    const recording = loadFixture(fixture);
    const [first] = chainOf(recording).links;
    const unticked = { ...recording, untickedLinks: [first.key] };
    const opened = reopen(unticked);

    assert.deepEqual(opened.untickedLinks, [first.key]);
    assert.equal(chainOf(opened).activeLinks.length, chainOf(opened).links.length - 1);
    assert.deepEqual(shown(opened), shown(unticked));
  });

  test(`${fixture}: saving the opened file again gives the same file`, () => {
    const first = save(loadFixture(fixture));
    const second = save(fromHar(first.text));

    assert.equal(second.text, first.text);
    assert.equal(second.removed, 0, 'nothing is cleaned twice');
  });

  test(`${fixture}: with the secrets kept, the scripts are the same with the secrets in them too`, () => {
    const recording = loadFixture(fixture);
    const opened = reopen(recording, { redact: false });
    const kept = (from) => Object.values(GENERATORS).map((generate) => generate(chainOf(from).steps, chainOf(from).activeLinks, { redact: false }));

    assert.equal(opened.isCleaned, false);
    assert.deepEqual(kept(opened), kept(recording));
  });
}

// ---------- A1 and A10: what is in the file ----------

test('the file holds the steps only, in the order they were sent, without the hidden calls', () => {
  const entries = [
    harEntry({ url: `${API}/second`, second: 2 }),
    harEntry({ url: 'https://stats.test/collect', second: 3 }),
    harEntry({ url: `${API}/first`, second: 1 }),
    harEntry({ url: `${API}/page`, second: 4, resourceType: 'document' }),
  ];
  const { log } = JSON.parse(save(recordingOf(entries, { origins: [API] })).text);

  assert.deepEqual(log.entries.map(({ request }) => request.url), [`${API}/first`, `${API}/second`]);
  assert.deepEqual(log._QADaddy, { version: 1, secrets: 'removed', origins: [API], untickedLinks: [], skipFields: [] });
});

test('the file says whether the secrets were kept', () => {
  assert.equal(JSON.parse(save(recordingOf([harEntry({ url: API })]), { redact: false }).text).log._QADaddy.secrets, 'kept');
});

test('a link that is no longer there is not saved as unticked', () => {
  const recording = { ...loadFixture('demo-csrf-chain.har.json'), untickedLinks: ['99:path:3'] };

  assert.deepEqual(reopen(recording).untickedLinks, []);
});

test('every entry has the fields HAR 1.2 asks for', () => {
  const { log } = JSON.parse(save(loadFixture('demo-csrf-chain.har.json')).text);
  const has = (object, names) => assert.deepEqual(names.filter((name) => object[name] === undefined), [], 'no field is missing');

  assert.equal(log.version, '1.2');
  assert.deepEqual(log.creator, { name: 'QADaddy', version: VERSION });
  for (const entry of log.entries) {
    has(entry, ['startedDateTime', 'time', 'request', 'response', 'cache', 'timings']);
    has(entry.request, ['method', 'url', 'httpVersion', 'cookies', 'headers', 'queryString', 'headersSize', 'bodySize']);
    has(entry.response, ['status', 'statusText', 'httpVersion', 'cookies', 'headers', 'content', 'redirectURL', 'headersSize', 'bodySize']);
    has(entry.response.content, ['size', 'mimeType']);
    has(entry.timings, ['send', 'wait', 'receive']);
  }
  const [signIn] = log.entries;
  assert.equal(signIn.startedDateTime, '2026-12-14T22:07:20.095Z', 'kept to the millisecond');
  assert.equal(signIn.timings.wait, signIn.time);
});

test('an entry with nothing but a method and a URL is saved with every field too', () => {
  const [entry] = JSON.parse(save(recordingOf([{ _resourceType: 'xhr', request: { method: 'GET', url: `${API}/a?x=1` } }])).text).log.entries;

  assert.deepEqual(entry.request.queryString, [{ name: 'x', value: '1' }]);
  assert.equal(entry.response.status, 0);
  assert.equal(entry.time, 0);
});

test('only the fields the engine reads are written, so nothing else Chrome recorded can slip in', () => {
  const recorded = harEntry({ url: API, responseHeaders: { 'X-Internal': 'abc123def456', 'Set-Cookie': 'a=b', 'Content-Type': 'application/json' } });
  const [entry] = JSON.parse(save(recordingOf([{ ...recorded, isMerged: true, _initiator: { url: 'x' }, request: { ...recorded.request, comment: 'note' } }])).text).log.entries;

  assert.equal(entry.isMerged, undefined);
  assert.equal(entry._initiator, undefined);
  assert.equal(entry.request.comment, undefined);
  assert.deepEqual(entry.response.headers.map(({ name }) => name), ['Set-Cookie', 'Content-Type']);
});

test('an answer Chrome did not deliver is still marked so after opening, and a base64 answer is saved as text', () => {
  const lost = harEntry({ url: `${API}/lost`, text: undefined, second: 1 });
  const encoded = harEntry({ url: `${API}/encoded`, text: btoa('{"id":"thing-4f9a2c7e11"}'), encoding: 'base64', second: 2 });
  const { steps } = chainOf(reopen(recordingOf([lost, encoded])));

  assert.equal(steps[0].bodyLost, true);
  assert.equal(steps[1].bodyLost, false);
  assert.equal(steps[1].responseBody, '{"id":"thing-4f9a2c7e11"}');
});

test('a binary answer is saved empty: no script uses it, and its text cannot be searched for secrets', () => {
  const binary = harEntry({ url: API, text: btoa('\xff\xfe\x00token-abc123def456'), encoding: 'base64' });
  const opened = reopen(recordingOf([binary]));

  assert.equal(opened.entries[0].response.content.text, '');
  assert.equal(chainOf(opened).steps[0].bodyLost, false);
});

test('cookies that another tool lists without a Set-Cookie header are saved as one, so the script still keeps them itself', () => {
  const signIn = harEntry({ method: 'POST', url: `${API}/login`, body: { password: 'x' }, second: 1 });
  const cookies = [
    { name: 'sid', value: 'abc123def456', path: '/', expires: '2027-01-01T00:00:00.000Z' },
    { name: 'plain', value: 'p1' },
    { name: 'gone', value: 'x', expires: '2020-01-01T00:00:00.000Z' },
  ];
  const recording = recordingOf([{ ...signIn, response: { ...signIn.response, cookies } }, harEntry({ url: `${API}/me`, headers: { Cookie: 'sid=abc123def456; plain=p1' }, second: 2 })]);
  const opened = reopen(recording);

  assert.deepEqual(chainOf(opened).steps[0].setCookies, ['sid', 'plain']);
  assert.deepEqual(shown(opened), shown(recording));
  assert.equal(cookieNote(chainOf(opened).steps), '', 'no COOKIE is asked for');
  assert.doesNotMatch(save(recording).text, /abc123def456/);
  assert.match(save(recording, { redact: false }).text, /sid=abc123def456; Path=\/; Expires=Fri, 01 Jan 2027 00:00:00 GMT/);
});

test('the file is named after the address of the first step', () => {
  assert.equal(fileName(loadFixture('demo-csrf-chain.har.json')), 'localhost-3000.har.json');
  assert.equal(fileName(recordingOf([harEntry({ url: `${API}/a` })])), 'api.test.har.json');
});

// ---------- A6: a file that cannot give the same script ----------

test('saving says when a step sends a removed secret as it was recorded', () => {
  const query = 'mutation { rename(by: "abc123def456", to: "Lobby") }';
  const recording = recordingOf([harEntry({ method: 'POST', url: `${API}/graphql`, headers: { Authorization: 'Bearer abc123def456' }, body: { query } })]);

  assert.equal(save(recording).isSameScript, false);
  assert.doesNotMatch(save(recording).text, /abc123def456/);
  assert.equal(save(recording, { redact: false }).isSameScript, true);
});

test('saving the six recordings reports no difference', () => {
  for (const fixture of FIXTURES) assert.equal(save(loadFixture(fixture)).isSameScript, true, fixture);
});

// ---------- A7 to A9: opening ----------

test('the origins and the state of the secrets come back', () => {
  const recording = recordingOf([harEntry({ url: API })], { origins: [API, 'https://app.test'] });

  assert.deepEqual(reopen(recording).origins, [API, 'https://app.test']);
  assert.equal(reopen(recording).isCleaned, true);
  assert.equal(reopen(recording, { redact: false }).isCleaned, false);
});

test('the fields not to check come back, and the Playwright test is the same without them', () => {
  const recording = { ...loadFixture('demo-csrf-chain.har.json'), skipFields: ['data.assetIds', 'user'] };
  const opened = reopen(recording);

  assert.deepEqual(opened.skipFields, ['data.assetIds', 'user']);
  assert.deepEqual(shown(opened), shown(recording));
  assert.ok(shown(opened).playwright.includes('{"data":{"id":"string","name":"string","createdAt":"string"}}'), 'without assetIds');
  assert.ok(shown(opened).playwright.includes('{"data":[{"id":"string","name":"string","assetIds":["string"]'), 'data[].assetIds is another field');
  assert.doesNotMatch(shown(opened).playwright, /"user"/);
  assert.equal(save(recording).isSameScript, true);
});

for (const fixture of FIXTURES) {
  test(`${fixture}: a HAR without QADaddy's field opens with the same steps and no origins`, () => {
    const text = read(`./fixtures/${fixture}`);
    const opened = fromHar(text);

    assert.deepEqual(opened.origins, []);
    assert.deepEqual(opened.untickedLinks, []);
    assert.deepEqual(opened.skipFields, []);
    assert.equal(opened.isCleaned, false);
    assert.deepEqual(chainOf(opened).steps, toSteps(JSON.parse(text).log.entries));
  });
}

const har = (entries, field) => JSON.stringify({ log: { entries, ...(field ? { _QADaddy: field } : {}) } });

test('a file that is not a HAR is refused', () => {
  const good = harEntry({ url: API });
  const request = (more) => ({ ...good, request: { ...good.request, ...more } });
  const refused = {
    'not JSON': 'hello',
    empty: '',
    null: 'null',
    'no log': '{}',
    'entries is no list': '{"log":{"entries":{}}}',
    'an empty entry': har([null]),
    'no request': har([{}]),
    'no method': har([request({ method: undefined })]),
    'no valid URL': har([request({ url: '/api/rooms' })]),
    'headers is no list': har([request({ headers: {} })]),
    'a header without a value': har([request({ headers: [{ name: 'Cookie' }] })]),
    'cookies is no list': har([{ ...good, response: { ...good.response, cookies: 5 } }]),
    'one bad entry after a good one': har([good, {}]),
  };
  for (const [reason, text] of Object.entries(refused)) assert.throws(() => fromHar(text), { message: 'This is not a HAR file.' }, reason);
});

// A method goes into each script. HTTP allows letters, digits and these signs in it.
for (const method of ['', 'GET MARKER', 'GET;ID', 'GET\nID', 'GET\n', 'GET\u2028ID', '$(ID)', '${ID}', 'G"T', 'G\\T', 'GÉT', '(GET)', 'GET/']) {
  test(`a file with a call whose method is ${JSON.stringify(method)} is refused`, () => {
    assert.throws(() => fromHar(har([harEntry({ url: API }), harEntry({ url: API, method })])), { message: 'This is not a HAR file.' });
  });
}

test('a file with any method that HTTP allows opens', () => {
  const methods = ['GET', 'get', 'M-SEARCH', 'X_1', "!#$%&'*+-.^_`|~"];

  assert.deepEqual(fromHar(har(methods.map((method) => harEntry({ url: API, method })))).entries.map(({ request }) => request.method), methods);
});

// JSON can hold an object that JavaScript cannot make a text or a number of.
const WITHOUT_TEXT = { toString: 1, valueOf: 1 };
const NO_NUMBERS = ['12', '', true, [12], {}, WITHOUT_TEXT];

for (const time of NO_NUMBERS) {
  test(`a file with a call whose time is ${JSON.stringify(time)} is refused: the end of the call would be wrong`, () => {
    assert.throws(() => fromHar(har([harEntry({ url: API }), { ...harEntry({ url: API }), time }])), { message: 'This is not a HAR file.' });
  });
}

// The status goes into the code of a test as it is.
for (const status of [...NO_NUMBERS, '200); leaked(); (']) {
  test(`a file with an answer whose status is ${JSON.stringify(status)} is refused, as the status becomes code in a test`, () => {
    assert.throws(() => fromHar(har([harEntry({ url: API }), harEntry({ url: API, status })])), { message: 'This is not a HAR file.' });
  });
}

test('a call without a time or a status opens, also when it says null, and is saved with 0', () => {
  const { time, ...call } = harEntry({ url: API });
  const { status, ...response } = call.response;
  const entries = [{ ...call, response }, { ...call, time: null, response: { ...response, status: null } }, { ...call, time: 0.5, response: { ...response, status: 0 } }];

  const saved = JSON.parse(save(fromHar(har(entries))).text).log.entries;

  assert.deepEqual(saved.map((entry) => [entry.time, entry.response.status]), [[0, 0], [0, 0], [0.5, 0]]);
});

for (const version of [WITHOUT_TEXT, [WITHOUT_TEXT]]) {
  test(`a file whose version is ${JSON.stringify(version)} opens, as one with another version that says nothing does`, () => {
    const entries = [harEntry({ url: API })];

    assert.deepEqual(fromHar(har(entries, { version })), fromHar(har(entries, { version: {} })));
  });
}

test('a version that is a number in a text counts as that number', () => {
  const entries = [harEntry({ url: API })];

  assert.throws(() => fromHar(har(entries, { version: '2' })), { message: 'This file was made by a newer QADaddy.' });
  assert.equal(fromHar(har(entries, { version: '1' })).entries.length, 1);
});

test('a file from a newer QADaddy is refused, and a name this version does not know is ignored', () => {
  const entries = [harEntry({ url: API })];

  assert.throws(() => fromHar(har(entries, { version: 2 })), { message: 'This file was made by a newer QADaddy.' });
  assert.equal(fromHar(har(entries, { version: 1, later: [{ kind: 'click' }] })).entries.length, 1);
});

test('choices that are not what they should be count as missing', () => {
  const opened = fromHar(har([harEntry({ url: API })], { version: 1, origins: 'x', untickedLinks: [1, '0:path:1'] }));

  assert.deepEqual(opened.origins, []);
  assert.deepEqual(opened.untickedLinks, ['0:path:1']);
  assert.equal(opened.isCleaned, false);
});
