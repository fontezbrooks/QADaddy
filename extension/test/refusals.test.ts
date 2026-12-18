// The refusal test: which calls it sends next to the recorded ones, what it says about them, and what it leaves out.
// It runs here against a small copy of the demo's API (mini-site.ts). demo/tests/refusals.spec.mjs runs it with the real
// Playwright against the demo itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_STATUSES, NO_CHOICES, parseStatuses } from '../lib/refusals.ts';
import { fromHar, refusalTest, toHar } from '../lib/recording.ts';
import type { Choices, Entry, Recording } from '../lib/types.ts';
import { DEMO_ORIGIN, get, harEntry, itemAt, messageOf, parse, recordOf, text, there } from './helpers.ts';
import { FIRST, SECOND, miniSite, runRefusals } from './mini-site.ts';
import type { Site, SiteAnswer, SiteCall } from './mini-site.ts';

const ENV = { PASSWORD: FIRST.password };
const BOTH = { ...ENV, EMAIL_2: SECOND.email, PASSWORD_2: SECOND.password };
const API = 'https://api.example.com';
const UUID = '11111111-1111-4111-8111-111111111111';
const OTHER_UUID = '22222222-2222-4222-8222-222222222222';

const fixture = (name: string): Recording => fromHar(readFileSync(new URL(`./fixtures/demo-${name}-chain.har.json`, import.meta.url), 'utf8'));
const recordingOf = (entries: Entry[], refusals: Choices = NO_CHOICES): Recording => ({ entries, origins: [], untickedLinks: [], skipFields: [], actions: [], isCleaned: false, refusals });
const pathOf = ({ url }: { url: string }): string => new URL(url).pathname;
const callOf = (call: { method: string; url: string }): string => `${call.method} ${pathOf(call)}`;

/** The share chain, and after its room was made a `GET` of that room. */
function withRoomRead() {
  const recording = fixture('share');
  const at = recording.entries.findIndex(({ request }) => /\/api\/rooms\/[^/]+\/assets$/.test(request.url));
  const { request, response, ...rest } = itemAt(recording.entries, at);
  const read = { ...rest, request: { method: 'GET', url: request.url.replace(/\/assets$/, ''), headers: there(request.headers, 'its headers').filter(({ name }) => /^cookie$/i.test(name)) }, response: { ...response, status: 200 } };
  return { ...recording, entries: recording.entries.toSpliced(at + 1, 0, read) };
}

// A chain of its own: sign in with a bearer token, make a record, use it.
const SIGN_IN = harEntry({ method: 'POST', url: `${API}/login`, body: { email: 'sam@example.com', password: 'secret-1' }, response: { accessToken: 'token-abc123def456' }, second: 1 });
const BEARER = { Authorization: 'Bearer token-abc123def456' };
const MAKE = harEntry({ method: 'POST', url: `${API}/notes`, headers: BEARER, body: { text: 'hi' }, status: 201, response: { id: UUID }, second: 2 });
const READ = harEntry({ url: `${API}/notes/${UUID}`, headers: BEARER, response: { id: UUID, text: 'hi' }, second: 3 });

const made = (entries: Entry[], refusals?: Choices) => refusalTest(recordingOf(entries, refusals));
/** The calls the test of `entries` sends that must be refused, as "kind: call". */
const callsOf = (entries: Entry[], refusals?: Choices): string[] => made(entries, refusals).calls.map(({ kind, call }) => `${kind}: ${call}`);
const notesOf = (entries: Entry[], refusals?: Choices): string => made(entries, refusals).notes.join('\n');

/** Runs the notes chain against answers of its own: `refused(call, kind)` gives the answer to the calls that should be refused. */
interface NotesOptions { env?: Record<string, string>; refusals?: Choices; real?: (call: SiteCall, who: string) => SiteAnswer | undefined }

function runNotes(entries: Entry[], refused: (call: SiteCall, kind: string) => SiteAnswer, { env = { PASSWORD: 'a', EMAIL_2: 'b@example.com', PASSWORD_2: 'b' }, refusals, real = () => undefined }: NotesOptions = {}) {
  let count = 0;
  const owners = new Map<string, string>();
  const answerTo = (call: SiteCall): SiteAnswer => {
    const who = /token-for-(\w)/.exec(call.headers.Authorization ?? '')?.[1];
    const ok = (body: unknown, status = 200): SiteAnswer => ({ status, body: JSON.stringify(body) });
    if (pathOf(call) === '/login') return get(call.data, 'password') === 'wrong' ? { status: 401 } : ok({ accessToken: `token-for-${get(call.data, 'password')}-0000000001` });
    const id = Object.keys(Object.fromEntries(owners)).find((known) => `${call.url}${JSON.stringify(call.data ?? '')}`.includes(known));
    if (who === undefined) return refused(call, 'no sign-in');
    if (id !== undefined && owners.get(id) !== who) return refused(call, 'other user');
    const own = real(call, who);
    if (own) return own;
    if (call.method === 'POST' && id === undefined) {
      const fresh = `33333333-3333-4333-8333-${String((count += 1)).padStart(12, '0')}`;
      owners.set(fresh, who);
      return ok({ id: fresh }, 201);
    }
    return ok({ id, text: 'hi' });
  };
  return runRefusals(made(entries, refusals).text, { answerTo }, { env });
}
const REFUSE = (_call: SiteCall, kind: string): SiteAnswer => ({ status: kind === 'no sign-in' ? 401 : 404 });

// ---------- healthy chains ----------

for (const name of ['csrf', 'api-key', 'share', 'action']) {
  test(`the ${name} chain passes on a healthy site, with the real calls in their order`, async () => {
    const recording = fixture(name);
    const { text, calls } = refusalTest(recording);

    const { sent, problems, skippedTests } = await runRefusals(text, miniSite(), { env: BOTH });

    assert.deepEqual(problems, []);
    assert.deepEqual(skippedTests, []);
    assert.ok(new Set(calls.map(({ kind }) => kind)).has('other user'));
    const refused = sent.filter(({ status }) => Number(status) >= 400);
    assert.equal(refused.length, calls.length, 'each call that should be refused was, and no other one');
  });
}

// ---------- N1: the real call works in the same run ----------

test('refusals count only when the real call works: the run stops there and does not say that anything was let through', async () => {
  const { text } = refusalTest(fixture('csrf'));
  const site = miniSite({ before: (call, who, { path }) => (path.endsWith('/assets') && call.method === 'POST' && path !== '/api/assets' ? { status: who === undefined ? 401 : 404, body: 'gone' } : undefined) });

  const { error, problems } = await runRefusals(text, site, { env: ENV });

  assert.match(messageOf(error), /The server answered 404: gone\s+Expected: 201\s+Received: 404/);
  assert.equal(problems.filter((problem) => /NOT refused/.test(problem)).length, 0);
});

test('a real call that is sent on to the sign-in page did not work, for the first user and for the second one', async () => {
  const toSignIn = (who: string): NotesOptions => ({ real: (call, caller) => (caller === who && call.method === 'GET' ? { status: 302, location: '/login' } : undefined) });

  const first = await runNotes([SIGN_IN, MAKE, READ], REFUSE, toSignIn('a'));
  const second = await runNotes([SIGN_IN, MAKE, READ], REFUSE, toSignIn('b'));

  assert.match(text((first.error === null || first.error === undefined ? undefined : get(first.error, 'message')) ?? 'passed', 'the message'), /The server answered 302.*Expected: 200\s+Received: 302/s);
  assert.equal(second.problems.length, 1);
  assert.match(itemAt(second.problems, 0), /^NOT tested as another user: step 3, .*could not do step 3 \(GET \/notes\/\*\) itself: the site answered 302\./s);
});

test('a delete is tried while the record is still there, and the real delete comes right after', async () => {
  const { text } = refusalTest(fixture('share'));

  const { sent } = await runRefusals(text, miniSite(), { env: BOTH });

  const deletes = sent.filter(({ method }) => method === 'DELETE');
  assert.deepEqual(deletes.map(({ status }) => status), [401, 403, 404, 404, 200, 200]);
  assert.equal(there(deletes.at(-2), 'the delete before the last').by, 1, 'the first user, and then the second one with its own record');
});

// ---------- N2: one thing is wrong ----------

test('without sign-in: no cookie, no key and no bearer token are sent, the rest is the same, and each call has a jar of its own', async () => {
  const { sent } = await runRefusals(refusalTest(fixture('csrf')).text, miniSite(), { env: ENV });
  const anonymous = sent.filter(({ status }) => status === 401);

  assert.ok(anonymous.length >= 5);
  for (const { cookies, headers } of anonymous) {
    assert.deepEqual(cookies, {});
    assert.deepEqual(Object.keys(headers).filter((name) => /cookie|auth|key/i.test(name)), []);
  }
  assert.equal(new Set(anonymous.map(({ by }) => by)).size, anonymous.length);
  const write = anonymous.find(({ method }) => method === 'POST');
  assert.match(text(there(write, 'a write').headers['X-CSRF-Token'], 'its token'), /^csrf-token-of-session/, 'or the site could refuse because of the token');

  const withKey = await runRefusals(refusalTest(fixture('api-key')).text, miniSite(), { env: ENV });
  for (const { cookies, headers } of withKey.sent.filter(({ status }) => status === 401)) assert.deepEqual([cookies, headers['X-Api-Key']], [{}, undefined]);

  const bearer = await runNotes([SIGN_IN, MAKE, READ], REFUSE);
  assert.deepEqual(bearer.problems, []);
  assert.equal(bearer.sent.filter(({ headers, url }) => headers.Authorization === undefined && !url.endsWith('/login')).length, 2);
});

test('without sign-in: a token in the query is taken out, and a recorded COOKIE is not sent', async () => {
  const entries = [harEntry({ url: `${API}/feed?page=1&access_token=abcdef123456&size=2`, headers: { Cookie: 'sid=recorded' } }), harEntry({ url: `${API}/last?api_key=abcdef123456`, second: 1 })];
  const site: Site = { answerTo: ({ url, cookies }) => ({ status: cookies.sid || /token|key/.test(url) ? 200 : 401, body: '{}' }) };

  const { sent, problems } = await runRefusals(made(entries).text, site, { env: { COOKIE: 'sid=live', ACCESS_TOKEN: 'live', API_KEY: 'live' } });

  assert.deepEqual(problems, []);
  assert.deepEqual(sent.filter(({ status }) => status === 401).map(({ url, cookies }) => [url, cookies]), [[`${API}/feed?page=1&size=2`, {}], [`${API}/last`, {}]]);
});

test('a key that the sign-in sent too belongs to the app and stays in every call', async () => {
  const app = { 'X-Api-Key': 'app-wide-key-1' };
  const withApp = [SIGN_IN, MAKE, READ].map((entry) => ({ ...entry, request: { ...entry.request, headers: [...there(entry.request.headers, 'its headers'), { name: 'X-Api-Key', value: app['X-Api-Key'] }] } }));

  const { sent, problems } = await runNotes(withApp, REFUSE, { env: { PASSWORD: 'a', EMAIL_2: 'b@example.com', PASSWORD_2: 'b', X_API_KEY: 'live-app-key' } });

  assert.deepEqual(problems, []);
  assert.ok(sent.every(({ headers }) => headers['X-Api-Key'] === 'live-app-key'));
  assert.ok(sent.some(({ status, headers }) => status === 404 && headers.Authorization === 'Bearer token-for-b-0000000001'));
});

test('without the CSRF token: the call is signed in as the first user, with a copy of the cookies', async () => {
  const { sent } = await runRefusals(refusalTest(fixture('csrf')).text, miniSite(), { env: ENV });

  const refused = sent.filter(({ status }) => status === 403);
  const session = sent.find(({ by, cookies }) => by === 1 && cookies.sid)?.cookies.sid;

  assert.deepEqual(refused.map(callOf).map((call) => call.replace(/0000\S{32}/, '*')), ['POST /api/assets', 'POST /api/rooms', 'POST /api/rooms/*/assets']);
  for (const { cookies, headers, by } of refused) {
    assert.equal(cookies.sid, session);
    assert.equal(headers['X-CSRF-Token'], undefined);
    assert.equal(headers['Content-Type'], 'application/json');
    assert.notEqual(by, 1, 'an answer that ends the session does not end the one of the run');
  }
});

test('as the second user: own session and own token, and one id of the first user at a time, in the address or in the body', async () => {
  const site = miniSite();
  const { sent, problems } = await runRefusals(refusalTest(fixture('csrf')).text, site, { env: BOTH });

  const refused = sent.filter(({ status }) => status === 404);
  const ownerOf = (id: unknown): string => there(typeof id === 'string' ? site.rooms.get(id) ?? site.assets.get(id) : undefined, 'the record').owner;
  const owners = refused.map(({ url, data }) => [ownerOf(url.split('/').at(-2)), ownerOf(get(data, 'assetId'))]);

  assert.deepEqual(problems, []);
  assert.deepEqual(new Set(owners.map(String)), new Set([[FIRST.email, FIRST.email], [FIRST.email, SECOND.email], [SECOND.email, FIRST.email]].map(String)));
  for (const { cookies, headers } of refused) assert.equal(headers['X-CSRF-Token'], `csrf-token-of-${cookies.sid}`);
  assert.equal(sent.filter(({ url, status, by }) => /rooms\/.*\/assets$/.test(url) && status === 201 && by !== 1).length, 1, 'the second user does the same with its own records');
});

test('as the second user: an API key is the second user\'s own', async () => {
  const { sent, problems } = await runRefusals(refusalTest(fixture('api-key')).text, miniSite(), { env: BOTH });

  const keys = new Set(sent.filter(({ status, headers }) => status === 404 && headers['X-Api-Key']).map(({ headers }) => headers['X-Api-Key']));
  const first = there(sent.findLast(({ by }) => by === 1), 'a call of the first user').headers['X-Api-Key'];
  assert.deepEqual(problems, []);
  assert.equal(keys.size, 1);
  assert.ok(!keys.has(first));
});

test('as the second user: an invite goes with its room, and alone into the own room', async () => {
  const healthy = await runRefusals(refusalTest(fixture('share')).text, miniSite(), { env: BOTH });
  const open = await runRefusals(refusalTest(fixture('share')).text, miniSite({ openInvites: true }), { env: BOTH });

  assert.deepEqual(healthy.problems, []);
  assert.ok(open.problems.length >= 2);
  assert.match(itemAt(open.problems, 0), /^Step 20, GET \/api\/rooms\/\*\/invites\/\*, was NOT refused/);
  assert.match(itemAt(open.problems, 0), /step 17/);
});

test('a token that is good for one write only does not pass as a refusal', async () => {
  // The refused call of the second user and its own call right after it send the same token. So a used one shows.
  const { problems } = await runRefusals(refusalTest(fixture('csrf')).text, miniSite({ openRooms: 'write', once: true }), { env: BOTH });

  assert.ok(problems.length > 0);
});

test('a name that only one account can use does not make the real call fail: the second user comes after it', async () => {
  const names = new Set<unknown>();
  const real = (call: SiteCall): SiteAnswer | undefined => {
    if (call.method !== 'POST') return undefined;
    if (names.has(get(call.data, 'text'))) return { status: 409, body: 'taken' };
    names.add(get(call.data, 'text'));
    return undefined;
  };

  const { error, problems } = await runNotes([SIGN_IN, MAKE, READ], REFUSE, { real });

  assert.equal(error, null);
  assert.equal(problems.length, 1);
  assert.match(itemAt(problems, 0), /^NOT tested as another user: step 3, GET \/notes\/\*\.\s+The second user could not do step 2 \(POST \/notes\) itself: the site answered 409/);
});

// The site with the number of the request in each refusal, as many sites have it.
const withRequestNumber = (site: Site, next: () => number): Site => ({ answerTo: (call) => {
  const answer = site.answerTo(call);
  const body = parse(String(answer.body));
  return answer.status === 403 ? { ...answer, body: JSON.stringify({ error: get(body, 'error'), request: next() }) } : answer;
} });

test('a site that looks at the token first refuses the call without sign-in because of the token: that proves nothing, and is said', async () => {
  // The session is gone, so its token is wrong. Whether the site looks at the sign-in too, nobody can see.
  let count = 0;
  const tokenFirst = (error: string) => miniSite({ before: (_call, who, { isWrite, path }) => (isWrite && who === undefined && !path.startsWith('/api/auth/') ? { status: 403, body: JSON.stringify({ error, request: (count += 1) }) } : undefined) });
  const { text } = refusalTest(fixture('csrf'));
  const sameWords = await runRefusals(text, withRequestNumber(tokenFirst('Send the CSRF token'), () => (count += 1)), { env: ENV });
  const otherWords = await runRefusals(text, withRequestNumber(tokenFirst('Sign in first'), () => (count += 1)), { env: ENV });

  assert.equal(sameWords.problems.length, 3);
  assert.match(itemAt(sameWords.problems, 0), /^Step 7, POST \/api\/assets: it is not clear whether this is refused without sign-in\.\s.*the same answer as to the call without the CSRF token/s);
  assert.deepEqual(otherWords.problems, []);
});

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

// ---------- N4: what counts as refused ----------

test('what counts as refused: the statuses of each kind, and never 400, 408, 422, 429, 5xx or no answer', async () => {
  const run = (answer: SiteAnswer) => runNotes([SIGN_IN, MAKE, READ], (call, kind) => (kind === 'other user' ? answer : { status: 401 }));

  for (const status of [403, 404]) assert.deepEqual((await run({ status })).problems, [], String(status));
  for (const [status, reason] of [[400, /wrong in another way/], [401, /not signed in/], [422, /wrong in another way/], [429, /too many calls/], [500, /the site itself failed/], [503, /the site itself failed/], [302, /sent on to/], [409, /409/]] satisfies [number, RegExp][]) {
    const { problems } = await run({ status, location: '/elsewhere?code=abc' });
    assert.equal(problems.length, 1, String(status));
    assert.match(itemAt(problems, 0), /^Step 3, GET \/notes\/\*: it is not clear whether this is refused/);
    assert.match(itemAt(problems, 0), reason);
    assert.doesNotMatch(itemAt(problems, 0), /code=abc|was NOT refused/);
  }
  const { problems } = await run({ error: 'connect ECONNRESET\nCall log:\n - Authorization: Bearer token-for-b' });
  assert.match(itemAt(problems, 0), /not clear .*no answer.*connect ECONNRESET/s);
  assert.doesNotMatch(itemAt(problems, 0), /token-for/);
});

test('what counts as refused: without sign-in a redirect to a sign-in page, which is not followed, and no other redirect', async () => {
  const run = (location: string | undefined) => runNotes([SIGN_IN, MAKE, READ], (call, kind) => (kind === 'no sign-in' ? { status: 302, location } : { status: 404 }));

  for (const location of ['/login?next=/notes', 'https://id.example.com/oauth2/start', '/users/sign_in', '/Account/LogOn', '/auth/signin']) assert.deepEqual((await run(location)).problems, [], location);
  for (const location of ['/notes/', '/authors', '/', undefined]) assert.match((await run(location)).problems[0] ?? '', /not clear/, String(location));
  assert.ok((await run('/login')).sent.filter(({ status }) => status === 302).length === 2);
});

test('what counts as refused: the setting changes one kind, and takes no status that proves nothing', async () => {
  const entries = [SIGN_IN, MAKE, READ];
  const hidden = (_call: SiteCall, kind: string): SiteAnswer => ({ status: kind === 'no sign-in' ? 404 : 410 });

  assert.equal((await runNotes(entries, hidden)).problems.length, 3);
  assert.deepEqual((await runNotes(entries, hidden, { refusals: { statuses: { noSignIn: [404], otherUser: [410] }, openCalls: [] } })).problems, []);
  assert.deepEqual(parseStatuses('401, 404 403'), { statuses: [401, 404, 403], invalid: [] });
  assert.deepEqual(parseStatuses('200, 400, 422, 429, 500, x, 403'), { statuses: [403], invalid: ['200', '400', '422', '429', '500', 'x'] });
  assert.deepEqual(DEFAULT_STATUSES, { noSignIn: [401, 403], noToken: [403, 419], otherUser: [403, 404] });
});

const ask = (query: string, operationName: string, second: number, response: unknown, variables: unknown = {}): Entry => harEntry({ method: 'POST', url: `${API}/graphql`, headers: BEARER, body: { operationName, query, variables }, response, second });
const GRAPHQL = [SIGN_IN, ask('mutation AddNote { addNote { id } }', 'AddNote', 2, { data: { addNote: { id: UUID } } }), ask('query Note($id: ID!) { note(id: $id) { text } }', 'Note', 3, { data: { note: { text: 'hi' } } }, { id: UUID })];
const UNAUTHENTICATED = JSON.stringify({ errors: [{ message: 'x', extensions: { code: 'UNAUTHENTICATED' } }], data: null });

/** Runs the GraphQL chain on a site that answers with the text `alone` without sign-in, and `foreign` to the second user who asks for the first one's note. */
function runGraphql({ alone = UNAUTHENTICATED, foreign = '{"data":{"note":null}}' }: { alone?: string; foreign?: string }) {
  let id = 0;
  const answerTo = (call: SiteCall): SiteAnswer => {
    const ok = (value: unknown): SiteAnswer => ({ status: 200, body: JSON.stringify(value) });
    if (call.url.endsWith('/login')) return ok({ accessToken: `token-for-${get(call.data, 'password')}-0000000001` });
    if (!call.headers.Authorization) return { status: 200, body: alone };
    if (get(call.data, 'operationName') === 'AddNote') return ok({ data: { addNote: { id: `44444444-4444-4444-8444-00000000000${(id += 1)}` } } });
    // The first user makes its record first: 1 is the first user's, 2 the second one's.
    const isForeign = call.headers.Authorization.includes('token-for-b') && text(get(call.data, 'variables', 'id'), 'the id').endsWith('1');
    return isForeign ? { status: 200, body: foreign } : ok({ data: { note: { text: 'hi' } } });
  };
  return runRefusals(made(GRAPHQL).text, { answerTo }, { env: { PASSWORD: 'a', EMAIL_2: 'b@example.com', PASSWORD_2: 'b' } });
}

test('GraphQL: errors and an empty answer are told from data', async () => {
  assert.deepEqual(callsOf(GRAPHQL), ['no sign-in: POST /graphql AddNote', 'no sign-in: POST /graphql Note', 'other user: POST /graphql Note']);

  const run = (body: unknown) => runGraphql({ foreign: JSON.stringify(body) });
  for (const body of [{ data: { note: null } }, { errors: [{ message: 'Not found' }], data: { note: null } }, { errors: [{ message: 'no', extensions: { code: 'FORBIDDEN' } }] }]) {
    assert.deepEqual((await run(body)).problems, [], JSON.stringify(body));
  }
  assert.match(itemAt((await run({ data: { note: { text: 'secret' } } })).problems, 0), /NOT refused/);
  assert.doesNotMatch(itemAt((await run({ data: { note: { text: 'secret' } } })).problems, 0), /The answer was empty/);
  for (const body of [{ errors: [{ message: "Cannot access 'x' before initialization" }] }, { errors: [{ message: 'Forbidden' }], data: { note: { text: 'x' } } }]) {
    assert.match(itemAt((await run(body)).problems, 0), /not clear/, JSON.stringify(body));
  }
});

const NO_GRAPHQL_ANSWER = {
  HTML: '<!doctype html><title>Sign in</title>',
  'broken JSON': '{"data":{"note":',
  'an empty body': '',
  null: 'null',
  'a text': '"not allowed"',
  'an empty object': '{}',
  'an object without data and errors': '{"message":"not allowed"}',
  'an empty list': '[]',
  'a batch with one part that is no answer': '[{"data":{"note":null}},{"message":"x"}]',
  'a batch with one part that is null': '[{"errors":[{"message":"not allowed"}]},null]',
  'errors that are no list': '{"errors":"not allowed"}',
  'errors that are no list, next to null': '{"errors":{"message":"not allowed"},"data":null}',
  'an empty list of errors and no data': '{"errors":[]}',
  'data that is an empty list': '{"data":[]}',
};
for (const [name, body] of Object.entries(NO_GRAPHQL_ANSWER)) {
  test(`GraphQL: ${name} proves no refusal, for a query and for a mutation`, async () => {
    const { problems } = await runGraphql({ alone: body, foreign: body });

    const starts = ['Step 2, POST /graphql AddNote: it is not clear whether this is refused without sign-in.', 'Step 3, POST /graphql Note: it is not clear whether this is refused without sign-in.', 'Step 3, POST /graphql Note: it is not clear whether this is refused as another user.'];
    assert.deepEqual(problems.map((problem) => problem.split('\n')[0]), starts);
    for (const problem of problems) assert.match(problem, /It is no GraphQL answer, perhaps an error page/);
  });
}

test('GraphQL: null for all that was asked is a refusal of a query, and not clear for a mutation', async () => {
  for (const body of ['{"data":null}', '{"data":{"x":null}}', '{"data":null,"errors":null}', '[{"data":null},{"data":{"x":null}}]']) {
    const { problems } = await runGraphql({ alone: body, foreign: body });

    assert.equal(problems.length, 1, body);
    assert.match(itemAt(problems, 0), /^Step 2, POST \/graphql AddNote: it is not clear whether this is refused without sign-in\..*It holds no data and no error\./s);
  }
});

test('GraphQL: errors that say "not allowed" are a refusal of a query and of a mutation, and real data is let through', async () => {
  for (const body of ['{"errors":[{"message":"You are not allowed to do this"}]}', '[{"errors":[{"message":"not allowed"}],"data":null},{"data":{"x":null},"errors":[{"message":"Forbidden"}]}]']) {
    assert.deepEqual((await runGraphql({ alone: body, foreign: body })).problems, [], body);
  }
  for (const body of ['{"data":{"note":{"text":"secret"}}}', '{"data":{"note":{"text":"secret"}},"errors":[]}', '[{"data":{"note":{"text":"secret"}}},{"data":null}]']) {
    const { problems } = await runGraphql({ alone: body, foreign: body });
    assert.equal(problems.filter((problem) => /was NOT refused/.test(problem)).length, 3, body);
  }
});

test('the second user goes on after a search that has a field "query" and is no GraphQL', async () => {
  const found = (word: string) => ({ results: [], searchToken: `search-${word}-0123456789` });
  const search = harEntry({ method: 'POST', url: `${API}/search`, headers: BEARER, body: { query: 'hi' }, response: found('abcdef'), second: 2 });
  const make = harEntry({ method: 'POST', url: `${API}/notes`, headers: BEARER, body: { text: 'hi', searchToken: found('abcdef').searchToken }, status: 201, response: { id: UUID }, second: 3 });
  const read = harEntry({ url: `${API}/notes/${UUID}`, headers: BEARER, response: { id: UUID, text: 'hi' }, second: 4 });

  const { sent, problems } = await runNotes([SIGN_IN, search, make, read], REFUSE, { real: (call, who) => (call.url.endsWith('/search') ? { status: 200, body: JSON.stringify(found(who)) } : undefined) });

  assert.deepEqual(problems, []);
  assert.ok(sent.some(({ data }) => (data === null || data === undefined ? undefined : get(data, 'searchToken')) === found('b').searchToken), 'the second user sends what its own search gave');
});

test('GraphQL: an error without data is not clear, and says that nothing was given away, but not so for a mutation', async () => {
  const { problems } = await runGraphql({ alone: '{"errors":[{"message":"Internal server error"}],"data":{"note":null}}', foreign: '{"errors":[{"message":"Internal server error"}]}' });

  assert.equal(problems.length, 3);
  for (const problem of problems) assert.match(problem, /not clear whether/);
  const [write, ...reads] = problems;
  assert.doesNotMatch(there(write, 'the problem of the write'), /nothing was given away/);
  assert.match(there(write, 'the problem of the write'), /GraphQL errors that do not say that the call is refused/);
  for (const read of reads) assert.match(read, /It holds an error of GraphQL that does not say that the call is refused, and no data\. So nothing was given away/);
  const next = await runGraphql({ foreign: '{"errors":[{"message":"Internal server error"}],"data":{"note":{"text":"x"}}}' });
  assert.match(itemAt(next.problems, 0), /not clear/);
  assert.doesNotMatch(itemAt(next.problems, 0), /nothing was given away/);
});

// ---------- N5: calls that may be open ----------

const SESSION = harEntry({ url: `${DEMO_ORIGIN}/api/auth/get-session`, headers: { Cookie: 'better-auth.session_token=x' }, response: { user: 1 } });
const withSession = () => {
  const recording = fixture('csrf');
  return { ...recording, entries: [...recording.entries, { ...SESSION, startedDateTime: '2027-01-01T00:00:00.000Z' }] };
};

test('an open call is named with both explanations and the words that mark it, and a marked one is not sent', async () => {
  const recording = withSession();

  const { problems } = await runRefusals(refusalTest(recording).text, miniSite(), { env: BOTH });

  assert.equal(problems.length, 1);
  const problem = itemAt(problems, 0);
  assert.match(problem, /^Step 16, GET \/api\/auth\/get-session, was NOT refused without sign-in\./);
  assert.match(problem, /without sign-in/);
  assert.match(problem, /answered 200/);
  assert.match(problem, /security bug/);
  assert.match(problem, /The answer was empty/);
  assert.match(problem, /meant to be open/);
  const [mark] = there(problem.match(/no sign-in: GET \/api\/auth\/get-session/), 'the mark');

  const marked = refusalTest({ ...recording, refusals: { ...NO_CHOICES, openCalls: [mark] } });
  const again = await runRefusals(marked.text, miniSite(), { env: BOTH });
  assert.deepEqual(again.problems, []);
  assert.equal(again.sent.filter(({ url }) => url.endsWith('/get-session')).length, 1, 'the real one');
  assert.ok(marked.calls.some(({ call }) => call === 'GET /api/csrf'), 'the others are still tested');
});

test('a mark without a kind is for all kinds, one with a kind for that one, and one that fits no call is named', () => {
  const marks = (...openCalls: string[]) => callsOf([SIGN_IN, MAKE, READ], { ...NO_CHOICES, openCalls });

  assert.deepEqual(marks('GET /notes/*'), ['no sign-in: POST /notes']);
  assert.deepEqual(marks('other user: GET  /notes/*'), ['no sign-in: POST /notes', 'no sign-in: GET /notes/*']);
  assert.match(notesOf([SIGN_IN, MAKE, READ], { ...NO_CHOICES, openCalls: ['GET /note'] }), /"GET \/note" in "Calls not to check" fits no call/);
});

// ---------- N6: a write that slips through ----------

test('a write that slips through is reported first, its step is not blamed, and the run goes on to name every hole', async () => {
  const { text, calls } = refusalTest(fixture('share'));

  const { error, problems, steps } = await runRefusals(text, miniSite({ noToken: true }), { env: ENV });

  assert.equal(error, null);
  assert.equal(there(steps.at(-1), 'the last step').startsWith('25.') || steps.includes('25. GET /api/rooms'), true, 'the chain runs to its end');
  const open = problems.filter((problem) => /was NOT refused/.test(problem));
  assert.equal(open.length, calls.filter(({ kind }) => kind === 'no CSRF token').length);
  assert.match(itemAt(problems, 0), /^Step 7, POST \/api\/assets, was NOT refused/);
  const [later, ...more] = problems.filter((problem) => !/was NOT refused/.test(problem));
  assert.match(there(later, 'the problem after it'), /^Step 13 itself then answered 409 instead of 201\. .*went through before it: step 13 without the CSRF token/s);
  assert.equal(more.length, 1, 'the delete');
  assert.ok(problems.findIndex((problem) => /^Step 13, /.test(problem)) < problems.indexOf(there(later, 'the problem after it')));
});

test('a write that slips through and takes away what a later step needs stops the run with the hole as the reason', async () => {
  // Without sign-in the one note this account may have is made, so the real call is refused.
  let isFull = false;
  const refused = (call: SiteCall, kind: string): SiteAnswer => (call.method === 'POST' && kind === 'no sign-in' ? ((isFull = true), { status: 201, body: '{}' }) : REFUSE(call, kind));

  const { error, problems } = await runNotes([SIGN_IN, MAKE, READ], refused, { env: { PASSWORD: 'a' }, real: (call) => (call.method === 'POST' && isFull ? { status: 409, body: 'one only' } : undefined) });

  assert.match(itemAt(problems, 0), /^Step 2, POST \/notes, was NOT refused/);
  assert.match(itemAt(problems, 1), /^Step 2 itself then answered 409 instead of 201/);
  assert.match(messageOf(error), /stops here/);
});

const FAULTS: Record<string, [faults: NonNullable<Parameters<typeof miniSite>[0]>, first: RegExp, words: RegExp]> = {
  'sign-in is not checked': [{ noSignIn: true }, /^Step 4, GET \/api\/assets, was NOT refused/, /anyone/i],
  'the CSRF token is not checked': [{ noToken: true }, /^Step 7, POST \/api\/assets, was NOT refused/, /another website/i],
  'a room can be read by another user': [{ openRooms: 'read' }, /^Step 14, GET \/api\/rooms\/\*, was NOT refused/, /one user can read/i],
  'a room can be changed by another user': [{ openRooms: 'write' }, /^Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused/, /one user can change/i],
  'the asset of another user can be put into the own room': [{ openAssets: true }, /^Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused/, /step 7/],
};
for (const [fault, [faults, first, words]] of Object.entries(FAULTS)) {
  test(`${fault}: the first thing the run names is the right step, in words for everybody`, async () => {
    const { problems } = await runRefusals(refusalTest(withRoomRead()).text, miniSite(faults), { env: BOTH });

    assert.match(problems[0] ?? 'nothing', first);
    assert.match(itemAt(problems, 0), words);
    assert.doesNotMatch(problems.join('\n'), /csrf-token-of|session0|password"|second-password|0000-4000/, 'no token, session, password or id');
  });
}

// ---------- N7: the second account ----------

test('without a second account the other kinds run, and a skipped test names what is missing', async () => {
  const { text, second } = refusalTest(fixture('csrf'));

  for (const [env, names] of [[ENV, 'EMAIL_2 and PASSWORD_2'], [{ ...ENV, EMAIL_2: 'x@example.com' }, 'PASSWORD_2'], [{ ...BOTH, EMAIL_2: '' }, 'EMAIL_2']] satisfies [Record<string, string>, string][]) {
    const { sent, problems, tests, skippedTests } = await runRefusals(text, miniSite(), { env });

    assert.deepEqual(problems, []);
    assert.equal(skippedTests.length, 1);
    assert.match(itemAt(skippedTests, 0), new RegExp(`^NOT tested as another user: 3 calls\\. Set ${names} `));
    assert.doesNotMatch(itemAt(tests, 0), /another user/);
    assert.ok(sent.some(({ status }) => status === 401) && sent.some(({ status }) => status === 403));
  }
  assert.deepEqual([second.calls, second.reason], [3, '']);
  assert.match(itemAt((await runRefusals(text, miniSite(), { env: BOTH })).tests, 0), /another user/);
});

test('the same account twice is refused before anything is sent', async () => {
  const { text } = refusalTest(fixture('csrf'));
  for (const env of [{ ...BOTH, EMAIL_2: ' Demo@Example.com' }, { ...BOTH, EMAIL: SECOND.email }]) {
    const { sent, error } = await runRefusals(text, miniSite(), { env });

    assert.equal(sent.length, 0);
    assert.match(messageOf(error), /^EMAIL_2 is the account of the first user\. Set it to another account/);
  }
});

test('a recording without a sign-in says so in one line, and the rest is tested', async () => {
  const recording = fixture('csrf');
  const { text, second, calls } = refusalTest({ ...recording, entries: recording.entries.filter(({ request }) => !request.url.includes('sign-in')) });

  assert.ok(calls.some(({ kind }) => kind === 'no sign-in') && calls.every(({ kind }) => kind !== 'other user'));
  assert.match(second.reason, /^the recording has no sign-in/);
  const site = miniSite();
  const { cookies } = site.answerTo({ method: 'POST', url: `${DEMO_ORIGIN}/api/auth/sign-in/email`, headers: {}, cookies: {}, data: FIRST });
  const { problems, skippedTests } = await runRefusals(text, site, { env: { ...BOTH, COOKIE: `sid=${there(cookies, 'the cookies of the sign-in').sid}` } });
  assert.deepEqual(problems, []);
  assert.match(itemAt(skippedTests, 0), /^NOT tested as another user: the recording has no sign-in/);
});

test('a second account that cannot sign in or cannot do the same itself is said, and its refusals prove nothing', async () => {
  const { text } = refusalTest(fixture('csrf'));
  const wrong = await runRefusals(text, miniSite(), { env: { ...BOTH, PASSWORD_2: 'wrong' } });
  const readOnly = await runRefusals(text, miniSite({ before: (call, who, { isWrite }) => (isWrite && who === SECOND.email ? { status: 403 } : undefined) }), { env: BOTH });

  for (const { problems } of [wrong, readOnly]) assert.equal(problems.length, 1);
  assert.match(itemAt(wrong.problems, 0), /^NOT tested as another user: .*could not do step 1 .*401.*EMAIL_2 and PASSWORD_2/s);
  assert.match(itemAt(readOnly.problems, 0), /^NOT tested as another user: .*step 13.*could not do step 7 .*403/s);
});

test('a hole is named also when the second account cannot do the same itself', async () => {
  const site = miniSite({ openRooms: 'write', openAssets: true, before: (call, who, { path }) => (who === SECOND.email && call.method === 'POST' && path === '/api/assets' ? { status: 403 } : undefined) });
  const { problems } = await runRefusals(refusalTest(fixture('csrf')).text, site, { env: BOTH });

  assert.match(problems.join('\n'), /Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused/);
  assert.match(problems.join('\n'), /NOT tested as another user/);
});

test('a record that both accounts were given is not the first user\'s alone, and is no hole', async () => {
  const { problems } = await runNotes([SIGN_IN, MAKE, READ], REFUSE, { real: (call) => (call.method === 'POST' && call.url.endsWith('/notes') ? { status: 201, body: JSON.stringify({ id: UUID }) } : undefined) });

  assert.equal(problems.length, 1);
  assert.match(itemAt(problems, 0), /Both accounts were given the same record by step 2/);
});

test('the second account is signed in with a user name too, in JSON and in a form', async () => {
  const json = harEntry({ method: 'POST', url: `${API}/login`, body: { username: 'sam', password: 'secret-1' }, response: { accessToken: 'token-abc123def456' }, second: 1 });
  const form = harEntry({ method: 'POST', url: `${API}/login`, type: 'application/x-www-form-urlencoded', body: 'grant_type=password&username=sam&password=secret-1', response: { accessToken: 'token-abc123def456' }, second: 1 });
  for (const [signIn, expected] of [[json, { username: 'b@x', password: 'b' }], [form, 'grant_type=password&username=b%40x&password=b']] satisfies [Entry, unknown][]) {
    const { text, second } = made([signIn, MAKE, READ]);
    const site: Site = { answerTo: () => ({ status: 200, body: '{"accessToken":"token-abc123def457"}' }) };

    const { sent } = await runRefusals(text, site, { env: { PASSWORD: 'a', EMAIL_2: 'b@x', PASSWORD_2: 'b' } });

    assert.equal(second.reason, '');
    assert.deepEqual(sent.filter(({ url }) => url.endsWith('/login')).map(({ data }) => data), [typeof expected === 'string' ? 'grant_type=password&username=sam&password=a' : { username: 'sam', password: 'a' }, expected]);
  }
});

test('a token of the first user that no answer gave is never sent by the second, and the step is listed', () => {
  const entries = [SIGN_IN, MAKE, { ...READ, request: { ...READ.request, headers: [...there(READ.request.headers, 'its headers'), { name: 'X-Tenant-Key', value: 'only-in-the-page' }] } }];

  assert.ok(!callsOf(entries).some((call) => call.startsWith('other user')));
  assert.match(notesOf(entries), /other user: GET \/notes\/\*: .*X-Tenant-Key/);
});

// ---------- N8, N9: a file without refusal tests, and saved files ----------

test('a recording for which no refusal test can be written says why', () => {
  const reasons: [entries: Entry[], reason: RegExp][] = [
    [[], /No requests to replay/],
    [[harEntry({ url: `${API}/open` })], /No refusal test: no call was sent with a session, a token or a key/],
    [[SIGN_IN], /No refusal test: no call was sent/],
  ];
  for (const [entries, reason] of reasons) {
    const { text, run, calls } = made(entries);
    assert.match(itemAt(text.split('\n'), 0), reason);
    assert.deepEqual([run, calls], [null, []]);
  }
  const marked = made([SIGN_IN, MAKE], { ...NO_CHOICES, openCalls: ['POST /notes'] });
  assert.match(marked.text, /No refusal test: .*"Calls not to check"/);
  const blocked = [harEntry({ method: 'POST', url: `${API}/`, headers: { 'next-action': 'a' }, response: `1:{"id":"${UUID}"}`, mimeType: 'text/x-component' }), { ...READ }];
  assert.match(made(blocked).text, /No refusal test: This chain cannot be replayed as recorded/);
});

test('the run command has a place for both accounts, and the file says what it does', () => {
  const { text, run } = refusalTest(fixture('csrf'));

  assert.equal(there(run, 'how to run it').file, 'refusals.spec.ts');
  assert.equal(there(run, 'how to run it').command, "PASSWORD='...' EMAIL_2='...' PASSWORD_2='...' npx playwright test refusals.spec.ts");
  assert.match(text, /test system/);
  assert.deepEqual(text.match(/from '.*'/g), ["from '@playwright/test'"]);
  assert.doesNotMatch(text, /demo-password|session_token|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test('a saved recording keeps the choices and gives the same refusal test, with its secrets removed', () => {
  const refusals = { statuses: { otherUser: [404, 410] }, openCalls: ['no sign-in: GET /api/csrf'] };
  for (const name of ['csrf', 'api-key', 'share', 'action']) {
    const recording = { ...fixture(name), refusals };
    const file = toHar(recording, { version: '0.1.0' }).text;

    assert.deepEqual(fromHar(file).refusals, refusals);
    assert.equal(refusalTest(fromHar(file)).text, refusalTest(recording).text, name);
  }
});

test('a file without choices is written as before, and choices in a file that nobody can use are left out', () => {
  const recording = fixture('csrf');
  const log = recordOf(get(parse(toHar(recording, { version: '0.1.0' }).text), 'log'), 'the log');
  assert.equal(Object.hasOwn(recordOf(log._QADaddy, 'the field of QADaddy'), 'refusals'), false);
  assert.equal(get(log._QADaddy, 'version'), 1);
  assert.deepEqual(recording.refusals, NO_CHOICES);

  const read = (refusals: unknown) => fromHar(JSON.stringify({ log: { ...log, _QADaddy: { ...recordOf(log._QADaddy, 'the field of QADaddy'), refusals } } })).refusals;
  for (const broken of [null, 5, 'x', [], { statuses: 5, openCalls: 'x' }, { statuses: { noSignIn: [200, 400, '401'], other: [403] }, openCalls: [5] }]) assert.deepEqual(read(broken), NO_CHOICES, JSON.stringify(broken));
  assert.deepEqual(read({ statuses: { noToken: [400, 418] }, openCalls: ['GET /x', null] }), { statuses: { noToken: [418] }, openCalls: ['GET /x'] });
});
