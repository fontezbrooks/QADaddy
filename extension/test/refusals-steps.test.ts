// Which calls of a recording a refusal test sends again (lib/refusals.ts), which it leaves out, and what it says of those. What such
// a test does when it runs is in refusals.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromHar, refusalTest } from '../lib/recording.ts';
import type { Entry } from '../lib/types.ts';
import { harEntry, itemAt, there } from './helpers.ts';
import { API, BEARER, MAKE, OTHER_UUID, READ, SIGN_IN, UUID, callsOf, fixture, made, notesOf, recordingOf, runNotes } from './refusal-recordings.ts';

// ---------- N3: which steps ----------

test('which steps get a test: not the sign-in, not what came before it, and the same call once', () => {
  const calls = refusalTest(fixture('csrf')).calls.map(({ kind, call, index }) => `${index + 1} ${kind}: ${call}`);

  assert.deepEqual(calls, [
    '4 no sign-in: GET /api/assets', '5 no sign-in: GET /api/rooms', '6 no sign-in: GET /api/csrf',
    '7 no sign-in: POST /api/assets', '7 no CSRF token: POST /api/assets',
    '10 no sign-in: POST /api/rooms', '10 no CSRF token: POST /api/rooms',
    '13 no sign-in: POST /api/rooms/*/assets', '13 no CSRF token: POST /api/rooms/*/assets',
    ...Array(3).fill('13 other user: POST /api/rooms/*/assets'),
  ]);
  const before = harEntry({ url: `${API}/config`, headers: { Cookie: 'visit=1' } });
  assert.deepEqual(callsOf([before, SIGN_IN, MAKE, READ]), ['no sign-in: POST /notes', 'no sign-in: GET /notes/*', 'other user: GET /notes/*']);
});

test('which steps get a test: a cookie that is not the session\'s is no sign-in, and a call without any is not tested', () => {
  const signIn = harEntry({ method: 'POST', url: `${API}/login`, body: { email: 'a@example.com', password: 'x' }, responseHeaders: { 'Set-Cookie': 'sid=abc; Path=/' }, second: 1 });
  const entries = [signIn,
    harEntry({ url: `${API}/mine`, headers: { Cookie: 'visit=1; sid=abc' }, second: 2 }),
    harEntry({ url: 'https://stats.example.com/seen', headers: { Cookie: 'visit=1' }, second: 3 }),
    harEntry({ url: 'https://cdn.example.com/words', second: 4 })];

  assert.deepEqual(callsOf(entries), ['no sign-in: GET /mine']);
});

test('which steps get a test: one recorded with an error gets none and is listed', () => {
  const entries = [SIGN_IN, MAKE, { ...READ, response: { ...READ.response, status: 404 } }];

  assert.deepEqual(callsOf(entries), ['no sign-in: POST /notes']);
  assert.match(notesOf(entries), /^GET \/notes\/\*: it was recorded with the status 404/m);
});

test('which steps get a test: one that was answered with a redirect gets none, because a refusal can look the same', () => {
  const entries = [SIGN_IN, MAKE, { ...READ, response: { ...READ.response, status: 302 } }];

  assert.deepEqual(callsOf(entries), ['no sign-in: POST /notes']);
  assert.match(notesOf(entries), /GET \/notes\/\*: it was recorded with a redirect/);
});

test('which steps get a test: a later sign-in and a sign-out are not sent without sign-in, because both work without it', () => {
  const again = { ...SIGN_IN, startedDateTime: '2026-12-14T18:00:08.000Z' };
  const out = harEntry({ method: 'POST', url: `${API}/auth/sign-out`, headers: BEARER, body: {}, second: 7 });
  const withCookie = { ...again, request: { ...again.request, headers: [...there(again.request.headers, 'its headers'), { name: 'Authorization', value: BEARER.Authorization }] } };

  assert.deepEqual(callsOf([SIGN_IN, MAKE, out, withCookie]), ['no sign-in: POST /notes']);
  assert.match(notesOf([SIGN_IN, MAKE, out, withCookie]), /no sign-in: POST \/auth\/sign-out: it ends the session/);
  assert.match(notesOf([SIGN_IN, MAKE, out, withCookie]), /no sign-in: POST \/login: it has a password/);
});

test('which steps get a test: only a record that this run made is used, and the others are listed', () => {
  const list = harEntry({ url: `${API}/notes`, headers: BEARER, response: [{ id: UUID }], second: 2 });
  const write = harEntry({ method: 'DELETE', url: `${API}/notes/${UUID}`, headers: BEARER, second: 4 });
  const old = harEntry({ method: 'DELETE', url: `${API}/notes/${OTHER_UUID}`, headers: BEARER, second: 5 });

  assert.ok(!callsOf([SIGN_IN, list, READ]).some((call) => call.startsWith('other user')));
  assert.match(notesOf([SIGN_IN, list, READ]), /other user: GET \/notes\/\*: .*no POST of this recording gave its id/);
  assert.deepEqual(callsOf([SIGN_IN, MAKE, old]), ['no sign-in: POST /notes'], 'nothing is sent to a record that only the recording knows');
  assert.match(notesOf([SIGN_IN, MAKE, old]), /DELETE \/notes\/\*: .*id from the recording/);
  assert.ok(callsOf([SIGN_IN, MAKE, write]).includes('other user: DELETE /notes/*'));
});

test('which steps get a test: a write to a record from a list is sent to nobody else, and one that makes a new record below it is', () => {
  const token = { ...BEARER, 'X-CSRF-Token': 'csrf-abc123def456' };
  const list = harEntry({ url: `${API}/notes`, headers: BEARER, response: { csrfToken: 'csrf-abc123def456', list: [{ id: UUID }] }, second: 2 });
  const write = (method: string, path: string, response: unknown, second: number): Entry => harEntry({ method, url: `${API}/notes/${UUID}${path}`, headers: token, response, second });
  const changes = [write('DELETE', '', {}, 4), write('PATCH', '', { id: UUID }, 5), write('POST', '/archive', { id: UUID }, 6)];
  const make = write('POST', '/pages', { id: OTHER_UUID }, 7);
  const change = harEntry({ method: 'DELETE', url: `${API}/notes/${UUID}/pages/${OTHER_UUID}`, headers: token, second: 8 });

  assert.deepEqual(callsOf([SIGN_IN, list, ...changes]), ['no sign-in: GET /notes']);
  for (const call of ['DELETE /notes/*', 'PATCH /notes/*', 'POST /notes/*/archive']) {
    for (const kind of ['no sign-in', 'no CSRF token']) assert.ok(notesOf([SIGN_IN, list, ...changes]).includes(`${kind}: ${call}: it changes a record that was there before the run`), call);
  }
  assert.deepEqual(new Set(callsOf([SIGN_IN, list, make, change]).slice(1)), new Set([
    'no sign-in: POST /notes/*/pages', 'no CSRF token: POST /notes/*/pages', 'no sign-in: DELETE /notes/*/pages/*', 'no CSRF token: DELETE /notes/*/pages/*', 'other user: DELETE /notes/*/pages/*',
  ]));
});

const WITH_TOKEN = { ...BEARER, 'X-CSRF-Token': 'csrf-abc123def456' };
const TOKEN = harEntry({ url: `${API}/csrf`, headers: BEARER, response: { csrfToken: 'csrf-abc123def456' }, second: 2 });
/** A write at second 4, after a sign-in, a token and a note with the id UUID. */
type EntryMore = Omit<Parameters<typeof harEntry>[0], 'url'>;
const writeOf = (method: string, path: string, body: unknown, response: unknown, more: EntryMore = {}): Entry => harEntry({ method, url: `${API}${path}`, headers: WITH_TOKEN, body, response, second: 4, ...more });
const mutation = (operationName: string, text: string, variables: unknown = {}) => ({ operationName, query: `mutation ${operationName} { ${text} }`, variables });
const SET_THEME = mutation('SetTheme', 'setTheme(theme: "dark") { theme }');
const THEME_SET = { data: { setTheme: { theme: 'dark' } } };
const CHANGE_NOTE = { ...mutation('ChangeNote', 'changeNote(id: $id) { id }', { id: UUID }), query: 'mutation ChangeNote($id: ID!) { changeNote(id: $id) { id } }' };
const NOTE_CHANGED = { data: { changeNote: { id: UUID } } };
const ADD_NOTE = mutation('AddNote', 'addNote { id }');
const NOTE_ADDED = { data: { addNote: { id: OTHER_UUID } } };
/** What the refusal test does with the last of these writes: the kinds it sends, and the notes about it. */
function handled(write: Entry) {
  const { calls, notes } = made([SIGN_IN, TOKEN, MAKE, write]);
  return { kinds: [...new Set(calls.filter(({ index }) => index === 3).map(({ kind }) => kind))], notes: notes.join('\n') };
}

const NAMES_NO_RECORD: Record<string, Entry> = {
  'a PUT without an id': writeOf('PUT', '/me/settings', { theme: 'dark' }, { theme: 'dark' }),
  'a PATCH without an id': writeOf('PATCH', '/profile', { name: 'Sam' }, { name: 'Sam' }),
  'a PUT whose answer has an id that was not seen before': writeOf('PUT', '/me/settings', { theme: 'dark' }, { id: OTHER_UUID, theme: 'dark' }),
  'a DELETE without an id': writeOf('DELETE', '/cart', undefined, {}),
  'a POST that saves a setting': writeOf('POST', '/settings', { theme: 'dark' }, { ok: true }),
  'a POST whose answer has only an id that was seen before': writeOf('POST', '/settings', { theme: 'dark' }, { id: UUID }),
  'a POST whose answer has only the id of a person': writeOf('POST', '/settings', { theme: 'dark' }, { theme: 'dark', user: { id: OTHER_UUID } }),
  'a POST whose answer has only the id of the request': writeOf('POST', '/settings', { theme: 'dark' }, { theme: 'dark', requestId: OTHER_UUID }),
  'a POST with an empty answer': writeOf('POST', '/seen', {}, '', { status: 204 }),
  'a POST whose answer was lost': writeOf('POST', '/seen', {}, undefined, { text: undefined }),
  'a sign-out': writeOf('POST', '/auth/sign-out', {}, {}),
  'a GraphQL mutation without an id': writeOf('POST', '/graphql', SET_THEME, THEME_SET),
  'a GraphQL mutation with the id in its text': writeOf('POST', '/graphql', mutation('ChangeNote', `changeNote(id: "${UUID}") { id }`), NOTE_CHANGED),
  'a batch that changes a record of the run and a setting': writeOf('POST', '/graphql', [CHANGE_NOTE, SET_THEME], [NOTE_CHANGED, THEME_SET]),
  'a batch that makes a record and changes a setting': writeOf('POST', '/graphql', [ADD_NOTE, SET_THEME], [NOTE_ADDED, THEME_SET]),
  'a batch that makes a record and changes one whose id stands in its text': writeOf('POST', '/graphql', [ADD_NOTE, mutation('ChangeNote', `changeNote(id: "${UUID}") { id }`)], [NOTE_ADDED, NOTE_CHANGED]),
  'a batch that got one answer for all': writeOf('POST', '/graphql', [ADD_NOTE, ADD_NOTE], NOTE_ADDED),
};
for (const [name, write] of Object.entries(NAMES_NO_RECORD)) {
  test(`which steps get a test: ${name} names no record and makes none, so it is sent to nobody and listed`, () => {
    const { kinds, notes } = handled(write);

    assert.deepEqual(kinds, []);
    assert.match(notes, /no CSRF token: .*: it names no record that the run made, and its answer gave no id of a new one, so it can change something that was there before the run, such as a setting/);
    assert.match(notes, name === 'a sign-out' ? /no sign-in: .*: it ends the session/ : /no sign-in: .*: it names no record that the run made/);
  });
}

const BOTH_KINDS = ['no sign-in', 'no CSRF token'];
const ALL_KINDS = [...BOTH_KINDS, 'other user'];
const STILL_TESTED: Record<string, [write: Entry, wanted: string[]]> = {
  'a POST that makes a record': [writeOf('POST', '/pages', {}, { id: OTHER_UUID }), BOTH_KINDS],
  'a POST that makes a record with a short number as its id, also when an earlier answer has that number in a time': [writeOf('POST', '/pages', {}, { id: 42 }), BOTH_KINDS],
  'a POST that makes a record below one of the run': [writeOf('POST', `/notes/${UUID}/pages`, {}, { id: OTHER_UUID }), ALL_KINDS],
  'a change of a record of the run': [writeOf('PATCH', `/notes/${UUID}`, { text: 'ho' }, { ok: true }), ALL_KINDS],
  'a DELETE of a record of the run, with an empty answer': [writeOf('DELETE', `/notes/${UUID}`, undefined, '', { status: 204 }), ALL_KINDS],
  'a GraphQL mutation that makes a record': [writeOf('POST', '/graphql', ADD_NOTE, NOTE_ADDED), BOTH_KINDS],
  'a GraphQL mutation that changes a record of the run': [writeOf('POST', '/graphql', CHANGE_NOTE, NOTE_CHANGED), ALL_KINDS],
  'a batch that changes a record of the run, makes one and reads': [writeOf('POST', '/graphql', [CHANGE_NOTE, ADD_NOTE, { query: 'query Me { me { name } }' }], [NOTE_CHANGED, NOTE_ADDED, { data: { me: { name: 'Sam' } } }]), ALL_KINDS],
  'a GET without an id': [harEntry({ url: `${API}/me/settings`, headers: BEARER, response: { theme: 'dark' }, second: 4 }), ['no sign-in']],
  'a GraphQL query sent by POST': [harEntry({ method: 'POST', url: `${API}/graphql`, headers: BEARER, body: { query: 'query Me { me { name } }' }, response: { data: { me: { name: 'Sam' } } }, second: 4 }), ['no sign-in']],
};
for (const [name, [write, wanted]] of Object.entries(STILL_TESTED)) {
  test(`which steps get a test: ${name} is tested`, () => {
    const { calls, notes } = made([SIGN_IN, { ...TOKEN, response: { ...TOKEN.response, content: { mimeType: 'application/json', text: '{"csrfToken":"csrf-abc123def456","at":"2026-12-14T18:00:42Z"}' } } }, MAKE, write]);

    assert.deepEqual(new Set(calls.filter(({ index }) => index === 3).map(({ kind }) => kind)), new Set(wanted));
    assert.deepEqual(notes, []);
  });
}

test('which steps get a test: a POST whose answer has a short number as its id that a list had before makes nothing', () => {
  const list = harEntry({ url: `${API}/pages`, headers: BEARER, response: [{ id: 42 }], second: 3 });

  assert.ok(!callsOf([SIGN_IN, list, writeOf('POST', '/settings', { theme: 'dark' }, { id: 42 })]).includes('no sign-in: POST /settings'));
  assert.ok(callsOf([SIGN_IN, list, writeOf('POST', '/pages', {}, { id: 43 })]).includes('no sign-in: POST /pages'));
});

// ---------- a recording without its sign-in ----------

// The page asks for its settings before anybody is signed in, and its first answer sets a cookie. The sign-in goes to another address, which is
// not in the recording. From then on every call has a token that no recorded answer gave.
const VISIT = { Cookie: 'visit=abc' };
const OUTSIDE = { ...VISIT, Authorization: 'Bearer token-from-elsewhere-123' };
// Accept-Encoding comes from the network, as Cookie does: a call that was recorded with it and without a Cookie had none.
const WHOLE = { 'Accept-Encoding': 'gzip' };
const GIVES = { responseHeaders: { 'Set-Cookie': 'visit=abc; Path=/' }, second: 1 };
const helloOf = (path: string, more: EntryMore = {}): Entry => harEntry({ url: `${API}${path}`, headers: WHOLE, response: { ok: true }, ...GIVES, ...more });
const HELLO = helloOf('/hello');
/** The first call as a GraphQL query sent by POST, with the body as it is. */
const askHello = (body: unknown, more: EntryMore = {}): Entry => helloOf('/graphql', { method: 'POST', body, response: { data: { ok: true } }, ...more });
const asked = (path: string, headers: Record<string, string>, second: number, more: EntryMore = {}): Entry => harEntry({ url: `${API}${path}`, headers, response: { text: path }, second, ...more });
const EARLY = asked('/settings?of=page', VISIT, 2);
const LATER = [asked('/me', OUTSIDE, 4), asked('/notes', OUTSIDE, 5)];

test('no sign-in in the recording: it is said, with what it means and what to do', () => {
  const { noSignIn, text } = made([HELLO, EARLY, ...LATER]);

  assert.match(noSignIn, /^The recording holds no sign-in/);
  assert.match(noSignIn, /cannot tell for sure which calls were sent signed in/);
  assert.match(noSignIn, /another address.*"Origins to keep"/);
  assert.ok(text.split('\n').filter((line) => line.startsWith('//')).join('\n').includes(noSignIn));
  assert.equal(made([SIGN_IN, MAKE, READ]).noSignIn, '');
});

test('no sign-in in the recording: a call that the page sent without a session, a token or a key is listed and not tested', () => {
  assert.deepEqual(callsOf([HELLO, EARLY, ...LATER]), ['no sign-in: GET /me', 'no sign-in: GET /notes']);
  assert.match(notesOf([HELLO, EARLY, ...LATER]), /no sign-in: GET \/settings: the page itself sent it before it had a token, with no more than a cookie that everybody gets/);
});

// Each of these could be a call that was signed in, so it has to stay in the test.
const NOT_CERTAIN: Record<string, Entry[]> = {
  'no later call has a token: the cookie can be the session': [HELLO, EARLY, asked('/me', VISIT, 4)],
  'a later call has no token: not every signed-in call needs one': [HELLO, EARLY, ...LATER, asked('/team', VISIT, 6)],
  'only writes have the token: the reads are signed in by the cookie': [HELLO, EARLY, asked('/notes', { ...VISIT, 'X-CSRF-Token': 'csrf-from-the-page-1' }, 4, { method: 'POST', body: {}, response: { id: UUID } })],
  'a recorded answer gave the token: it is no sign of a sign-in elsewhere': [HELLO, EARLY, asked('/token', VISIT, 3, { response: { accessToken: 'token-from-elsewhere-123' } }), ...LATER],
  'it has a cookie that no recorded answer set: that can be an older session': [HELLO, asked('/settings?of=page', { Cookie: 'visit=abc; sid=old' }, 2), ...LATER],
  'its cookies were not recorded': [HELLO, asked('/settings?of=page', {}, 2), ...LATER],
  'the cookie came from a write: that can be a sign-in with a code': [helloOf('/hello', { method: 'POST', body: { pin: 'x' } }), EARLY, ...LATER],
  'the cookie came from an address with a code in it: that can be a link from a mail': [helloOf('/hello?t=abc123def456ghi'), EARLY, ...LATER],
  'the cookie came from a short code in the address': [helloOf('/hello?code=1234'), EARLY, ...LATER],
  'the cookie came from a sign-in page': [helloOf('/auth/callback'), EARLY, ...LATER],
  'the cookie came from a call with a cookie of its own': [helloOf('/hello', { headers: { ...WHOLE, Cookie: 'old=1' } }), EARLY, ...LATER],
  'it has a token in its address': [HELLO, asked('/settings?token=abc123def456', VISIT, 2), ...LATER],
};
for (const [why, entries] of Object.entries(NOT_CERTAIN)) {
  test(`no sign-in in the recording: the call stays in the test when ${why}`, () => {
    assert.ok(callsOf(entries).includes('no sign-in: GET /settings'));
  });
}

// What the first call holds, whose answer set the cookie. With each of these somebody could have been signed in, or nobody can read it.
const TEXT = 'query { ok: check';
const CAN_SIGN_IN: Record<string, Entry> = {
  'a text in the query': askHello({ query: 'query { verify(code: "1234") { ok } }' }),
  'a text in a query whose names say nothing': askHello({ operationName: 'Load', query: 'query Load { a(b: "fluffy") { c } }' }),
  'a number in the query': askHello({ query: `${TEXT}(b: 1234) }` }),
  'a small number in the query': askHello({ query: `${TEXT}(b: 7) }` }),
  'a word without quotes in the query': askHello({ query: `${TEXT}(b: FLUFFY) }` }),
  'a block text in the query': askHello({ query: `${TEXT}(b: """\n1234\n""") }` }),
  'a text in an input object': askHello({ query: `${TEXT}(input: { b: { c: "x" } }) }` }),
  'a word in an input object next to a variable': askHello({ query: `query Q($a: ID) { check(input: { a: $a, b: FLUFFY }) }`, variables: { a: 'x' } }),
  'a text in a list': askHello({ query: `${TEXT}(list: ["x", "y"]) }` }),
  'a text behind a variable': askHello({ query: 'query Q($a: ID) { check(a: $a, b: "x") }', variables: { a: 'x' } }),
  'a value that a variable has by itself': askHello({ query: 'query Q($a: Int = 1234) { check(a: $a) }' }),
  'a text in a directive': askHello({ query: 'query { me @as(who: "x") { ok } }' }),
  'a comment in the query': askHello({ query: 'query { # 1234\n me }' }),
  'a query that is cut off': askHello({ query: 'query { check(a: $a' }),
  'a text in the second part of a batch': askHello([{ query: 'query { a }' }, { query: 'query { b(c: "x") }' }], { response: [{ data: { a: 1 } }, { data: { b: 1 } }] }),
  'a field that signs in, without a value': askHello({ query: 'query { loginAsGuest { ok } }' }),
  'a text in a query in the address': helloOf(`/graphql?query=${encodeURIComponent('{ check(b: "x") }')}`),
  'a word in a query in the address': helloOf(`/graphql?query=${encodeURIComponent('query { check(b: FLUFFY) }')}`),
  'a persisted query without its text': askHello({ operationName: 'Load', extensions: { persistedQuery: { version: 1, sha256Hash: 'ab' } } }),
  'a persisted query in the address, with its variables': helloOf(`/graphql?operationName=Load&variables=${encodeURIComponent('{"a":"1234"}')}`),
  'a persisted query in the address, with its hash': helloOf(`/graphql?operationName=Load&extensions=${encodeURIComponent('{"persistedQuery":{"sha256Hash":"ab"}}')}`),
  'a variable with a short code': askHello({ query: 'query Q($a: String) { check(a: $a) }', variables: { a: 'x7Kp' } }),
  'a variable with an address for mail': askHello({ query: 'query Q($a: String) { check(a: $a) }', variables: { a: 'sam@example.com' } }),
  'a variable with several words': askHello({ query: 'query Q($a: String) { check(a: $a) }', variables: { a: 'correct horse battery' } }),
  'a variable with JSON in it': askHello({ query: 'query Q($a: String) { check(a: $a) }', variables: { a: '{"b":"c"}' } }),
  'a short code in the address': helloOf('/hello?of=x7Kp'),
  'a code as the name of a parameter': helloOf('/hello?x7Kp9'),
  'a short code in the path': helloOf('/j/x7Kp'),
  'a body that is neither JSON nor a form': helloOf('/hello', { method: 'GET', body: 'x7Kp', type: 'text/plain' }),
  'a header with a name of its own': helloOf('/hello', { headers: { ...WHOLE, 'Session-Id': 'abc' } }),
  'a header with a value of its own': helloOf('/hello', { headers: { ...WHOLE, 'My-Thing': 'x7Kp9' } }),
  'a key of the app in a header': helloOf('/hello', { headers: { ...WHOLE, 'X-Api-Key': 'abc' } }),
  'headers that Chrome did not record whole': helloOf('/hello', { headers: {} }),
};
for (const [what, first] of Object.entries(CAN_SIGN_IN)) {
  test(`no sign-in in the recording: a read after it stays in the test when the first call had ${what}`, () => {
    const { calls } = made([first, EARLY, ...LATER]);
    assert.ok(calls.some(({ call }) => call === 'GET /settings'));
  });
}

// The same for the call itself that would be left out: what it sends can be a session.
const CAN_BE_SESSION: Record<string, Entry> = {
  'a header with a name of its own': asked('/settings', { ...VISIT, 'Session-Id': 'abc' }, 2),
  'a session in its address': asked('/settings?sid=x7Kp9', VISIT, 2),
  'a session in its address that is a plain word': asked('/settings?sid=abc', VISIT, 2),
  'a key in its address that is a plain word': asked('/settings?key=abc', VISIT, 2),
  'a body of several parts, of which one can be a file': asked('/settings', VISIT, 2, { type: 'multipart/form-data; boundary=x', body: '--x\r\nContent-Disposition: form-data; name="a"; filename="b"\r\n\r\nx7Kp\r\n--x--\r\n' }),
  'a text in its query': harEntry({ method: 'POST', url: `${API}/settings`, headers: VISIT, body: { query: '{ me(session: "x") }' }, response: { data: { me: 1 } }, second: 2 }),
  'a body that nobody can read': asked('/settings', VISIT, 2, { body: 'x7Kp', type: 'text/plain' }),
};
for (const [what, entry] of Object.entries(CAN_BE_SESSION)) {
  test(`no sign-in in the recording: a call stays in the test when it has ${what}`, () => {
    assert.ok(made([HELLO, entry, ...LATER]).calls.some(({ index }) => index === 1));
  });
}

test('no sign-in in the recording: a very long text in a query is looked through at once', () => {
  const started = performance.now();
  made([askHello({ query: `query { a(b: ${'x'.repeat(300_000)}) }` }), EARLY, ...LATER]);
  assert.ok(performance.now() - started < 2_000);
});

const HARMLESS: Record<string, Entry> = {
  'a read without anything': HELLO,
  'a query without an argument': askHello({ operationName: 'Settings2', query: 'query Settings2 { settings { theme ...Words } } fragment Words on Settings { words { title } }' }),
  'a query without a name, and an alias in it': askHello({ query: '{ mine: settings { theme } }' }),
  'a query with variables that hold nothing secret': askHello({ operationName: 'Settings', query: 'query Settings($of: Place!, $langs: [String!]!, $n: Int, $on: Boolean) { settings(of: $of, langs: $langs, n: $n) @include(if: $on) { theme } }', variables: { of: 'PAGE', langs: ['en-US', 'de'], n: 20, on: true, at: null } }),
  'a batch of such queries': askHello([{ query: 'query { a }' }, { query: 'query Q($of: Place) { b(of: $of) }', variables: { of: 'page' } }], { response: [{ data: { a: 1 } }, { data: { b: 1 } }] }),
  'a query in the address without an argument': helloOf(`/graphql?query=${encodeURIComponent('{ settings { theme } }')}`),
  'words in the address, and a version in the path': helloOf('/api/v2/page-settings.json?of=page&lang=en-US&n=20'),
  'the headers of a browser, and one of its own with a word': helloOf('/hello', { headers: { ...WHOLE, 'User-Agent': 'Mozilla/5.0', 'sec-ch-ua': '"Chromium";v="140"', Referer: `${API}/start?x=7Kp9`, 'X-Requested-With': 'XMLHttpRequest' } }),
};
for (const [what, first] of Object.entries(HARMLESS)) {
  test(`no sign-in in the recording: the call before the token is listed and not tested when the first call was ${what}`, () => {
    const { calls, notes } = made([first, EARLY, ...LATER]);
    assert.ok(!calls.some(({ call }) => call === 'GET /settings'));
    assert.ok(notes.some((note) => note.startsWith('no sign-in: GET /settings: the page itself sent it')));
  });
}

const SENT_BEFORE: [had: string, entries: Entry[]][] = [
  ['no cookie and no token', [helloOf('/flags'), ...LATER, asked('/flags', OUTSIDE, 6)]],
  ['only a cookie that everybody gets', [HELLO, asked('/flags', VISIT, 2), ...LATER, asked('/flags', OUTSIDE, 6)]],
];
for (const [had, entries] of SENT_BEFORE) {
  test(`no sign-in in the recording: a call that the page also sent with ${had} says so when it is named as open`, () => {
    const { text } = made(entries);

    assert.deepEqual(text.match(/\{ step: \d+, call: "[^"]*"[^}]*isAlsoBefore: true \}/g), [`{ step: ${entries.length}, call: "GET /flags", isWrite: false, isAlsoBefore: true }`]);
  });
}

test('a recording with its sign-in is not changed by that rule', () => {
  const entries = [HELLO, { ...SIGN_IN, startedDateTime: there(EARLY.startedDateTime, 'its time') }, asked('/settings', VISIT, 3), ...LATER];

  assert.ok(callsOf(entries).includes('no sign-in: GET /me'));
  assert.doesNotMatch(notesOf(entries), /the page itself sent it/);
});

// ---------- the same call before the sign-in and after it ----------

test('a call that the page sent before the sign-in too, with other values, is tested, and its failure says so', async () => {
  const before = harEntry({ url: `${API}/flags?of=page`, response: { a: 1 }, second: 0 });
  const after = harEntry({ url: `${API}/flags?of=team`, headers: BEARER, response: { a: 1 }, second: 3 });
  const { problems } = await runNotes([before, SIGN_IN, after, { ...READ, request: { ...READ.request, url: `${API}/mine` } }], () => ({ status: 200, body: '{"a":1}' }));

  assert.equal(problems.length, 2);
  assert.match(itemAt(problems, 0), /^Step 3, GET \/flags, was NOT refused without sign-in/);
  assert.match(itemAt(problems, 0), /The page sends this call before the sign-in too, so it may be open on purpose\. Look whether it answers more for these values than anybody may see\./);
  assert.doesNotMatch(itemAt(problems, 1), /before the sign-in too/);
});

test('the same call before the sign-in is known by the operation of GraphQL, not by the address alone', () => {
  const query = (operation: Record<string, unknown>, second: number, headers: Record<string, string>, variables: unknown): Entry => harEntry({ method: 'POST', url: `${API}/graphql`, headers, body: { ...operation, variables }, response: { data: { a: 1 } }, second });
  const isMarked = (first: Record<string, unknown>, then: Record<string, unknown>): boolean => made([query(first, 0, {}, { of: 1 }), SIGN_IN, query(then, 3, BEARER, { of: 2 })]).text.includes('isAlsoBefore: true');
  const [flags, me] = [{ operationName: 'Flags', query: 'query Flags { a }' }, { operationName: 'Me', query: 'query Me { a }' }];

  assert.ok(isMarked(flags, flags));
  assert.ok(!isMarked(flags, me));
  assert.ok(isMarked({ query: '{ a }' }, { query: '{ a }' }), 'without a name its text tells');
  assert.ok(!isMarked({ query: '{ a }' }, { query: '{ a b }' }));
  assert.ok(isMarked({ query: '{ a }' }, { query: '{ a }' }));
});

// ---------- the numbers ----------

test('the numbers of the steps add up: tested, the same again, left out, and not signed in', () => {
  const list = (second: number): Entry => harEntry({ url: `${API}/notes`, headers: BEARER, response: [{ id: UUID }], second });
  const error = (second: number): Entry => ({ ...harEntry({ url: `${API}/broken?at=${second}`, headers: BEARER, second }), response: { status: 500, headers: [], content: {} } });
  const entries = [harEntry({ url: `${API}/open`, second: 0 }), SIGN_IN, MAKE, READ, list(4), list(5), list(6), error(7), error(8), harEntry({ url: `${API}/marked`, headers: BEARER, second: 9 }), harEntry({ url: 'https://cdn.example.com/words', second: 10 })];
  const { counts, summary, notes, text } = made(entries, { statuses: {}, openCalls: ['GET /marked'] });

  assert.deepEqual(counts, { steps: 11, tested: 3, repeated: 2, leftOut: 2, open: 1, early: 2, notSignedIn: 1, notReplayed: 0 });
  const { steps, ...parts } = counts;
  assert.equal(Object.values(parts).reduce((sum, number) => sum + number, 0), steps);
  assert.equal(summary, 'Of 11 recorded calls 3 are tested. 2 more are exactly the same as a tested one. 2 are left out, and the reasons are listed. 1 is in "Calls not to check". 2 came before the sign-in or are the sign-in. 1 was sent without a session, a token or a key.');
  assert.deepEqual(notes, ['GET /broken: it was recorded with the status 500, so nothing shows that the call is right (2 calls: steps 8 and 9)']);
  assert.ok(text.includes(`// ${summary}`));
});

for (const name of ['csrf', 'api-key', 'share', 'action', 'signin', 'clock-room']) {
  test(`the numbers of the ${name} recording add up`, () => {
    const recording = name === 'clock-room' ? fromHar(readFileSync(new URL('./fixtures/clock-room-chain.har.json', import.meta.url), 'utf8')) : fixture(name);
    const { counts, calls } = refusalTest(recording);
    const { steps, ...parts } = there(counts, 'the counts');

    assert.equal(Object.values(parts).reduce((sum, number) => sum + number, 0), steps);
    assert.equal(parts.tested, new Set(calls.map(({ index }) => index)).size);
  });
}

test('a GraphQL read whose recorded answer held no data is left out, and the reason says what stays unseen and how to get it tested', () => {
  const empty = harEntry({ method: 'POST', url: `${API}/graphql`, headers: BEARER, body: { operationName: 'Notes', query: 'query Notes { notes { id } }' }, response: { data: { notes: [] } }, second: 3 });

  assert.deepEqual(callsOf([SIGN_IN, MAKE, empty]), ['no sign-in: POST /notes']);
  assert.match(notesOf([SIGN_IN, MAKE, empty]), /POST \/graphql Notes: its recorded answer held no data, an empty list for example, so a refusal would look the same\. A hole here stays unseen\. Record it again when there is something in it, and it is tested$/);
});

for (const [what, response] of Object.entries({ 'errors next to its data': { errors: [{ message: 'slow' }], data: { notes: [{ id: UUID }] } }, 'no JSON at all': '<html>Sign in</html>' })) {
  test(`a GraphQL read whose recorded answer held ${what} is left out, because a refusal would look the same`, () => {
    const read = harEntry({ method: 'POST', url: `${API}/graphql`, headers: BEARER, body: { operationName: 'Notes', query: 'query Notes { notes { id } }' }, response, second: 3 });

    assert.deepEqual(callsOf([SIGN_IN, MAKE, read]), ['no sign-in: POST /notes']);
    assert.match(notesOf([SIGN_IN, MAKE, read]), /POST \/graphql Notes: its recorded answer held no data/);
  });
}

test('which steps get a test: a record whose answer was nothing but its id is asked for by the second user', () => {
  const make = { ...MAKE, response: { ...MAKE.response, content: { mimeType: 'application/json', text: JSON.stringify(UUID) } } };

  assert.ok(callsOf([SIGN_IN, make, READ]).includes('other user: GET /notes/*'));
});

test('which steps get a test: a form with a field without a name before the user name is a sign-in too', () => {
  const signIn = { ...SIGN_IN, request: { ...SIGN_IN.request, headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }], postData: { mimeType: 'application/x-www-form-urlencoded', text: '=1&username=sam&password=secret-1' } } };

  assert.ok(callsOf([signIn, MAKE, READ]).includes('other user: GET /notes/*'));
});

test('which steps get a test: a record is new also when the answer to a call before it was lost', () => {
  const lost = harEntry({ url: `${API}/me`, headers: BEARER, text: undefined, second: 2 });

  assert.ok(callsOf([SIGN_IN, lost, MAKE]).includes('no sign-in: POST /notes'));
});

test('which steps get a test: a write that has its CSRF token in its body too is not sent without the token, and is listed', () => {
  const token = harEntry({ url: `${API}/csrf`, headers: BEARER, response: { csrfToken: 'csrf-abc123def456' }, second: 2 });
  const make = harEntry({ method: 'POST', url: `${API}/notes`, headers: { ...BEARER, 'X-CSRF-Token': 'csrf-abc123def456' }, body: { _csrf: 'csrf-abc123def456' }, response: { id: UUID }, second: 3 });

  assert.deepEqual(callsOf([SIGN_IN, token, make]), ['no sign-in: GET /csrf', 'no sign-in: POST /notes']);
  assert.match(notesOf([SIGN_IN, token, make]), /no CSRF token: POST \/notes: it has the token in its address or its body too/);
});

test('a long chain in which each record hangs under the two before it is planned at once', () => {
  const id = (number: number): string => `11111111-1111-4111-8111-${String(number).padStart(12, '0')}`;
  const chain = Array.from({ length: 45 }, (_, at) => harEntry({ method: 'POST', url: `${API}/notes`, headers: BEARER, body: { firstId: at > 0 ? id(at - 1) : 'none', secondId: at > 1 ? id(at - 2) : 'none' }, response: { id: id(at) }, second: at + 2 }));
  const started = performance.now();

  assert.ok(callsOf([SIGN_IN, ...chain]).some((call) => call.startsWith('other user')));
  assert.ok(performance.now() - started < 5_000);
});

test('which steps get a test: the id of a person in the answer to a write is not a record that the write made', () => {
  for (const response of [{ id: OTHER_UUID, ownerId: UUID }, { id: OTHER_UUID, owner: { id: UUID } }]) {
    const make = harEntry({ method: 'POST', url: `${API}/notes`, headers: BEARER, body: {}, response, second: 2 });
    const remove = harEntry({ method: 'DELETE', url: `${API}/users/${UUID}`, headers: BEARER, second: 3 });

    assert.ok(!callsOf([SIGN_IN, make, remove]).some((call) => call.startsWith('other user')));
  }
});

test('which steps get a test: ids in a query, a form and a JSON body, and an unticked link is an id from the recording', () => {
  const query = harEntry({ url: `${API}/search?note=${UUID}`, headers: BEARER, second: 3 });
  const form = harEntry({ method: 'POST', url: `${API}/share`, headers: BEARER, type: 'application/x-www-form-urlencoded', body: `noteId=${UUID}&to=x`, second: 4 });
  const json = harEntry({ method: 'POST', url: `${API}/copy`, headers: BEARER, body: { noteId: UUID }, second: 5 });

  const others = callsOf([SIGN_IN, MAKE, query, form, json]).filter((call) => call.startsWith('other user'));
  assert.deepEqual(others, ['other user: GET /search', 'other user: POST /share', 'other user: POST /copy']);

  const unticked = refusalTest({ ...recordingOf([SIGN_IN, MAKE, json]), untickedLinks: ['2:body:["noteId"]'] });
  assert.ok(unticked.calls.every(({ call }) => call !== 'POST /copy'));
});

test('a call with a password or a token in its body is not sent without sign-in, and the reason is listed', () => {
  const renew = harEntry({ method: 'POST', url: `${API}/renew`, headers: BEARER, body: { refreshToken: 'abcdef123456' }, second: 3 });

  assert.deepEqual(callsOf([SIGN_IN, MAKE, renew]), ['no sign-in: POST /notes']);
  assert.match(notesOf([SIGN_IN, MAKE, renew]), /no sign-in: POST \/renew: .*password or a token in its body/);
});
