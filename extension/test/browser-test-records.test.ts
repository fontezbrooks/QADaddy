// The browser test (lib/browser-test.ts) as text: the rows and the ids of records, those of this run and those that were there before,
// and how it tells calls with one name apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHar, toHar } from '../lib/recording.ts';
import type { Entry } from '../lib/types.ts';
import { ID, OTHER_ID, SITE, VERSION, at, byText, call, click, doneIn, fill, inRow, open, recordingOf, role, room, textOf, waits } from './browser-recordings.ts';
import type { More } from './browser-recordings.ts';
import { get, itemAt, listOf as listIn, parse, recordOf, there } from './helpers.ts';

// ---------- B6: rows ----------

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

  assert.ok(text.includes('page.locator(`tr[data-id*="${QADADDY_ROOM_ID}"]`)'), text);
  assert.ok(text.includes('`DELETE ${BASE_URL}/api/rooms/${encodeURIComponent(QADADDY_ROOM_ID)}`'), text);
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

test('a record is new in a list that was empty before', () => {
  const before = call(1.5, 'GET', '/api/rooms', { response: { data: null } });
  const after = call(5.5, 'GET', '/api/rooms', { response: { data: [{ id: ID, name: 'Boardroom' }] } });

  const text = textOf([before, call(5, 'POST', '/api/rooms', { status: 204, response: '' }), after], [open(1), click(4.9, 'Create'), click(9, 'Open', inRow(byText(ID)))]);

  assert.match(text, /newId\(rooms\d, rooms\d, \["data",0,"id"\], 0\)/);
});

test('a record is new in a list when a form that was sent to another address had its typed name', () => {
  const list = (seconds: number, ...names: string[]): Entry => call(seconds, 'GET', '/api/rooms', { response: { data: names.map((name) => ({ id: name === 'Boardroom' ? ID : OTHER_ID, name })) } });
  const save = call(5, 'POST', '/save', { type: 'application/x-www-form-urlencoded', body: 'title=Boardroom' });

  const text = textOf([list(1.5, 'Kitchen'), save, list(5.5, 'Boardroom', 'Kitchen')], [open(1), fill(3, 'Name', 'Boardroom'), click(4.9, 'Save'), click(9, 'Open', inRow(byText(ID)))]);

  assert.match(text, /newId\(/);
});

test('a record of a list that nobody had read before a write to its address is found by its place in the list', () => {
  const list = call(9, 'GET', '/api/rooms', { response: { data: [{ id: ID }] } });

  const text = textOf([call(5, 'POST', '/api/rooms', { status: 204, response: '' }), list], [open(1), click(4.9, 'Create'), click(8.9, 'Rooms'), click(12, 'Open', inRow(byText(ID)))]);

  assert.ok(text.includes('filter({ hasText: `${rooms2.data[0].id}` })'), text);
});

test('a read that an address needs is sent after the write that ended last, and not after the one that began last', () => {
  const write = (seconds: number, path: string, time: number): Entry => ({ ...call(seconds, 'POST', path), time });

  const text = textOf([write(5, '/api/rooms', 200), write(5.01, '/api/audit', 10), call(5.3, 'GET', '/api/rooms', { response: { data: [{ id: ID }] } }), call(19, 'DELETE', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Create'), click(18.9, 'Delete')]);

  assert.ok(text.includes('[`POST ${BASE_URL}/api/rooms`, `POST ${BASE_URL}/api/audit`, { call: `GET ${BASE_URL}/api/rooms`, isNeeded: true, after: 0 }]'), text);
});

test('a row of a slow list is awaited longer', () => {
  const slow = textOf([call(1.1, 'GET', '/api/rooms', { response: { data: [{ id: ID }] } })].map((entry) => ({ ...entry, time: 13_000 })), [open(1), click(20, 'Add', inRow(byText(ID)))]);
  assert.match(slow, /await showRow\(row, page\.locator\("li"\), 13, "QADADDY_ROOM_ID"\);/);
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
  assert.deepEqual(toldApart(old), [['{"variables.id":QADADDY_ROOM_ID}', `[{"variables.id":"${OTHER_ID}"}]`], [`{"variables.id":"${OTHER_ID}"}`, '[{"variables.id":QADADDY_ROOM_ID}]']]);
});

test('when nothing tells two calls apart, both are awaited, only what both answers have is checked, and a comment says so', () => {
  const text = textOf([call(2, 'POST', '/api/rooms', { status: 201, response: { data: [{ id: ID }, { id: OTHER_ID }] } }), ask(5, { id: ID }, { name: 'x', cards: [] }), ask(5.1, { id: OTHER_ID }, { name: 'y', cards: 7 })], [open(1), click(1.9, 'Make'), click(4.9, 'Show')]);

  assert.deepEqual(waits(text)['Click "Show"'], ['POST /graphql Cards', 'POST /graphql Cards']);
  assert.equal(there(text.match(/\/\/ Not checked: fields that only some of the answers have\./g), 'the notes').length, 2);
  assert.equal(there(doneIn(text, '2. POST /graphql Cards').match(/fieldChanges\(\[body\], (.*), ""\)/), 'the field check')[1], '{"data":{"name":"string","cards":"any"}}');
});

test('when nothing tells two calls apart that were answered differently, any of the recorded statuses will do, and no field is checked', () => {
  const answered = (seconds: number, status: number): Entry => ({ ...ask(seconds, { at: at(seconds) }), response: { status, content: { mimeType: 'text/plain', text: 'ok' } } });

  const text = textOf([answered(5, 200), answered(5.1, 202)], [open(1), click(4.9, 'Show')]);

  assert.ok(text.includes('expect([200,202], await refusal(response)).toContain(response.status());'), text);
  assert.doesNotMatch(text, /fieldChanges/);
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

test('an opened address with a record that may be new says so', () => {
  const entries = [listOf(1.5, '/api/rooms', { id: OTHER_ID }), call(5, 'POST', '/api/visited', { body: { page: '/rooms' } }), listOf(5.5, '/api/rooms', { id: ID }, { id: OTHER_ID })];

  const text = textOf(entries, [open(1), click(4.9, 'Go'), open(30, `${SITE}/rooms/${ID}`)]);

  assert.match(text, /\/\/ This record was first seen after a write, .*\n\s*await page\.goto\(`\$\{BASE_URL\}\/rooms\/\$\{encodeURIComponent\(QADADDY_ROOM_ID\)\}`\);/);
});

test('a secret that was typed and stands in an opened address too has one variable', () => {
  const text = textOf([call(3, 'POST', '/api/sign-in', { body: { password: 'hunter22-x' } })], [open(1), fill(2, 'Password', 'hunter22-x', { field: 'password', isPassword: true }), click(2.9, 'Sign in'), open(30, `${SITE}/welcome?password=hunter22-x`)]);

  assert.equal(text.match(/const QADADDY_PASSWORD\w* = /g)?.length, 1);
  assert.ok(text.includes('/welcome?password=${encodeURIComponent(QADADDY_PASSWORD)}`'), text);
});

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

  assert.deepEqual(recordsIn(text), { QADADDY_ROOM_ID: ID, QADADDY_ASSET_ID: OTHER_ID });
  assert.doesNotMatch(codeOf(text), new RegExp(`${ID}|${OTHER_ID}`));
  for (const part of [
    'filter({ hasText: `${QADADDY_ROOM_ID}` })', 'locator(`tr[data-id*="${QADADDY_ROOM_ID}"]`)', '`GET ${BASE_URL}/api/rooms/${encodeURIComponent(QADADDY_ROOM_ID)}`',
    '`DELETE ${BASE_URL}/api/rooms/${encodeURIComponent(QADADDY_ROOM_ID)}/assets/${encodeURIComponent(QADADDY_ASSET_ID)}`',
    'page.goto(`${BASE_URL}/rooms/${encodeURIComponent(QADADDY_ROOM_ID)}?from=${encodeURIComponent(QADADDY_ROOM_ID)}#/rooms/${encodeURIComponent(QADADDY_ROOM_ID)}/edit`)',
  ]) assert.ok(text.includes(part), `${part}\n${text}`);
  assert.match(text, /showRow\(row, page\.locator\("li"\), 1, "QADADDY_ROOM_ID"\)/, 'a row that is not there can name its variable');
});

test('the variable of a record is named after the address or the list it stands in', () => {
  const graphql = (path: string, value: unknown): Entry => call(1.5, 'POST', '/graphql', { body: { operationName: 'L', query: 'query L { x }' }, response: { data: { [path]: value } } });
  const nameIn = (entry: Entry, ...more: Entry[]): string => Object.keys(recordsIn(textOf([entry, ...more], [open(1), click(5, 'Open', inRow(byText(ID)))]))).join();

  assert.equal(nameIn(listOf(1.5, '/api/categories', { id: ID })), 'QADADDY_CATEGORY_ID');
  assert.equal(nameIn(listOf(1.5, '/api/v2/addresses', { id: ID })), 'QADADDY_ADDRESS_ID');
  assert.equal(nameIn(listOf(1.5, '/api/team-members', { id: ID })), 'QADADDY_TEAM_MEMBER_ID');
  assert.equal(nameIn(listOf(1.5, '/api/search', { ownerId: ID })), 'QADADDY_OWNER_ID');
  assert.equal(nameIn(graphql('meetingRooms', { edges: [{ node: { id: ID } }] })), 'QADADDY_MEETING_ROOM_ID');
  assert.equal(nameIn(graphql('items', [{ id: ID }])), 'QADADDY_RECORD_ID', 'no word says what it is');
  assert.equal(nameIn(listOf(1.5, '/api/search', { id: ID }), call(5.1, 'GET', `/api/clocks/${ID}`)), 'QADADDY_CLOCK_ID', 'an address says it best');
});

test('two records never share a name, nor does a record and a secret, and the names are the same each time', () => {
  const entries = [
    call(1.2, 'POST', '/api/sign-in', { body: { email: 'a@example.com', password: 'pass-1234', tokenId: 'tok-123' } }), listOf(1.5, '/api/rooms', { id: ID }, { id: OTHER_ID }), listOf(1.6, '/api/tokens', { id: 'key1234567890' }),
  ];
  const make = () => textOf(entries, [open(1), click(5, 'Open', inRow(byText(OTHER_ID))), click(9, 'Open', inRow(byText(ID))), click(13, 'Use', inRow(byText('key1234567890')))]);

  assert.deepEqual(recordsIn(make()), { QADADDY_ROOM_ID: OTHER_ID, QADADDY_ROOM_ID_2: ID, QADADDY_TOKEN_ID: 'key1234567890' });
  assert.equal(make(), make());
  const sent = textOf([...entries, call(17.1, 'GET', '/api/me?tokenId=tok-123')], [open(1), click(5, 'Use', inRow(byText('key1234567890'))), open(17, `${SITE}/?tokenId=tok-123`)]);
  assert.match(sent, /const QADADDY_TOKEN_ID = process\.env\.QADADDY_TOKEN_ID \?\? missing/);
  assert.deepEqual(recordsIn(sent), { QADADDY_TOKEN_ID_2: 'key1234567890' });
});

test('an id is written into an address the way it was recorded there, and as it is into a row', () => {
  const id = 'Z2lkOi8vcm9vbS8x==';
  const text = textOf([listOf(1.5, '/api/rooms', { id }), call(5.1, 'GET', `/api/rooms/${id}`), call(9.1, 'GET', `/api/rooms/${encodeURIComponent(id)}`)], [open(1), click(5, 'Open', inRow(byText(id))), click(9, 'Open', inRow(byText(id)))]);

  assert.deepEqual(recordsIn(text), { QADADDY_ROOM_ID: id });
  assert.ok(text.includes('`GET ${BASE_URL}/api/rooms/${encodeURI(QADADDY_ROOM_ID)}`') && text.includes('`GET ${BASE_URL}/api/rooms/${encodeURIComponent(QADADDY_ROOM_ID)}`'), text);
  assert.ok(text.includes('hasText: `${QADADDY_ROOM_ID}`'), text);
});

test('a locator that holds the id of its record takes the same id as the row', () => {
  const link = (id: string) => ({ ways: [{ rows: [byText(id)], locator: { by: 'css', name: `a[href="/rooms/${id}"]` } }] });
  const id = 'clx0a1b2c3d4e5';
  const old = textOf([listOf(1.5, '/api/rooms', { id })], [open(1), click(5, 'Open', link(id))]);
  const made = textOf([call(5, 'POST', '/api/rooms', { status: 201, response: { data: { id } } })], [open(1), click(4.9, 'Create'), click(9, 'Open', link(id))]);

  assert.ok(old.includes('row.locator(`a[href="/rooms/${QADADDY_ROOM_ID}"]`)'), old);
  assert.ok(made.includes('row.locator(`a[href="/rooms/${rooms1.data.id}"]`)'), made);
});

test('when the id of one record begins with the id of another, a locator takes the whole id', () => {
  const link = { locator: { by: 'css', name: 'a[href="/rooms/1234567"]' } };
  const text = textOf([listOf(1.5, '/api/rooms', { id: '123456' }, { id: '1234567' })], [open(1), open(3, `${SITE}/rooms/123456`), open(5, `${SITE}/rooms/1234567`), click(9, 'Second', link)]);

  assert.deepEqual(recordsIn(text), { QADADDY_ROOM_ID: '123456', QADADDY_ROOM_ID_2: '1234567' });
  assert.ok(text.includes('page.locator(`a[href="/rooms/${QADADDY_ROOM_ID_2}"]`)'), text);
});

test('a record of this run gets no variable, and a test without old records has no helper for them', () => {
  const text = textOf([call(5, 'POST', '/api/rooms', { status: 201, response: room }), call(9.1, 'DELETE', `/api/rooms/${ID}`)], [open(1), click(4.9, 'Create'), click(9, 'Delete', inRow(byText(ID)))]);

  assert.doesNotMatch(text, /recordId|_ID\b/);
});

test('the comment about a record that may be new stays where the record is used, not at the variable', () => {
  const visit = call(5, 'POST', '/api/visited', { body: { page: '/rooms' } });
  const text = textOf([listOf(1.5, '/api/rooms', { id: OTHER_ID }), visit, listOf(5.5, '/api/rooms', { id: ID }, { id: OTHER_ID })], [open(1), click(4.9, 'Go'), click(9, 'Open', inRow(byText(ID)))]);

  assert.match(text, /\/\/ This record was first seen after a write, .*\n\s*const row = .*QADADDY_ROOM_ID/);
  assert.equal(text.split('This record was first seen after a write').length, 2);
});
