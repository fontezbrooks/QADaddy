// The refusal test when it runs: what it sends next to the recorded calls, what it takes for a refusal, and what it says. It runs here
// against a small copy of the demo's API (mini-site.ts). demo/tests/refusals.spec.mjs runs it with the real Playwright against
// the demo itself. Which calls get a test is in refusals-steps.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STATUSES, NO_CHOICES, parseStatuses } from '../lib/refusals.ts';
import { fromHar, refusalTest, toHar } from '../lib/recording.ts';
import type { Entry } from '../lib/types.ts';
import { DEMO_ORIGIN, get, harEntry, itemAt, jwt, messageOf, parse, recordOf, text, there } from './helpers.ts';
import { FIRST, SECOND, miniSite, runRefusals } from './mini-site.ts';
import type { Site, SiteAnswer, SiteCall } from './mini-site.ts';
import { API, BEARER, BOTH, ENV, MAKE, READ, REFUSE, SIGN_IN, UUID, callOf, callsOf, fixture, made, notesOf, runNotes } from './refusal-recordings.ts';
import type { NotesOptions } from './refusal-recordings.ts';

/** The share chain, and after its room was made a `GET` of that room. */
function withRoomRead() {
  const recording = fixture('share');
  const at = recording.entries.findIndex(({ request }) => /\/api\/rooms\/[^/]+\/assets$/.test(request.url));
  const { request, response, ...rest } = itemAt(recording.entries, at);
  const read = { ...rest, request: { method: 'GET', url: request.url.replace(/\/assets$/, ''), headers: there(request.headers, 'its headers').filter(({ name }) => /^cookie$/i.test(name)) }, response: { ...response, status: 200 } };
  return { ...recording, entries: recording.entries.toSpliced(at + 1, 0, read) };
}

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

test('without sign-in: a token in the query is taken out, and a recorded QADADDY_COOKIE is not sent', async () => {
  const entries = [harEntry({ url: `${API}/feed?page=1&access_token=abcdef123456&size=2`, headers: { Cookie: 'sid=recorded' } }), harEntry({ url: `${API}/last?api_key=abcdef123456`, second: 1 })];
  const site: Site = { answerTo: ({ url, cookies }) => ({ status: cookies.sid || /token|key/.test(url) ? 200 : 401, body: '{}' }) };

  const { sent, problems } = await runRefusals(made(entries).text, site, { env: { QADADDY_COOKIE: 'sid=live', QADADDY_ACCESS_TOKEN: 'live', QADADDY_API_KEY: 'live' } });

  assert.deepEqual(problems, []);
  assert.deepEqual(sent.filter(({ status }) => status === 401).map(({ url, cookies }) => [url, cookies]), [[`${API}/feed?page=1&size=2`, {}], [`${API}/last`, {}]]);
});

test('without sign-in: a token in the query is taken out of an address that takes an id of this run', async () => {
  const read = harEntry({ url: `${API}/notes/${UUID}?access_token=abcdef123456`, headers: BEARER, response: { id: UUID }, second: 3 });

  const { sent } = await runNotes([SIGN_IN, MAKE, read], REFUSE, { env: { QADADDY_PASSWORD: 'a', QADADDY_ACCESS_TOKEN: 'live' } });

  const alone = sent.filter(({ method, headers }) => method === 'GET' && headers.Authorization === undefined).map(({ url }) => url);
  assert.deepEqual(alone, [`${API}/notes/33333333-3333-4333-8333-000000000001`]);
});

test('a key that the sign-in sent too belongs to the app and stays in every call', async () => {
  const app = { 'X-Api-Key': 'app-wide-key-1' };
  const withApp = [SIGN_IN, MAKE, READ].map((entry) => ({ ...entry, request: { ...entry.request, headers: [...there(entry.request.headers, 'its headers'), { name: 'X-Api-Key', value: app['X-Api-Key'] }] } }));

  const { sent, problems } = await runNotes(withApp, REFUSE, { env: { QADADDY_PASSWORD: 'a', QADADDY_EMAIL_2: 'b@example.com', QADADDY_PASSWORD_2: 'b', QADADDY_X_API_KEY: 'live-app-key' } });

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

test('a text that says it is JSON and is not is sent as bytes, in the refused call too, because Playwright would quote it', async () => {
  const lines = '{"a":1}\n{"b":2}';

  const { sent } = await runNotes([SIGN_IN, { ...MAKE, request: { ...MAKE.request, postData: { mimeType: 'application/json', text: lines } } }], REFUSE);

  const bodies = sent.filter(({ url }) => url.endsWith('/notes')).map(({ data }) => data);
  assert.deepEqual(bodies, Array(2).fill(Buffer.from(lines)), 'without sign-in, and the real one');
});

/** What the test of a call with a token says when the server refuses the call, and the token of this run has expired. */
async function saysOfExpired(): Promise<string> {
  const token = (year: number): string => `Bearer ${jwt({ exp: Date.UTC(year, 0, 2, 3, 4, 5) / 1000 })}`;
  const read = harEntry({ url: `${API}/notes`, headers: { Authorization: token(2100) }, response: { ok: true } });
  const { error } = await runRefusals(made([read]).text, { answerTo: () => ({ status: 401, body: 'no' }) }, { env: { QADADDY_AUTHORIZATION: token(2026) } });
  return messageOf(error);
}

test('a refused real call whose token has expired is named with the time, and with the variable for a new one', async () => {
  assert.match(await saysOfExpired(), /The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z\. .*QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test /);
});

test('the command for a run with a new token names the file of the refusal test', async () => {
  assert.match(await saysOfExpired(), /npx playwright test refusals\.spec\.ts/);
});

/** The commands in the refusal test of a recording with a token that says when it expires: the one at the top, and the one for a new token. */
const commandsOf = (entries: Entry[]): string[] => {
  const read = harEntry({ url: `${API}/reports`, headers: { 'X-Access-Token': jwt({ exp: Date.UTC(2100, 0, 1) / 1000 }) }, response: { ok: true }, second: 4 });
  return [...made([...entries, read]).text.matchAll(/(?:\w+='[^']*' )+npx playwright test [\w.]+/g)].map(([command]) => command);
};

test('with a second user the command for a new token holds QADADDY_EMAIL_2 and QADADDY_PASSWORD_2, as the one at the top does', () => {
  assert.deepEqual(commandsOf([SIGN_IN, MAKE, READ]), [
    "QADADDY_X_ACCESS_TOKEN='...' QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts",
    "QADADDY_X_ACCESS_TOKEN='<new token>' QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts",
  ]);
});

test('without a second user neither command holds one', () => {
  assert.deepEqual(commandsOf([]), [
    "QADADDY_X_ACCESS_TOKEN='...' npx playwright test refusals.spec.ts",
    "QADADDY_X_ACCESS_TOKEN='<new token>' npx playwright test refusals.spec.ts",
  ]);
});

test('a token that does not say when it expires puts no command for a new one into the refusal test', () => {
  const { text } = made([harEntry({ url: `${API}/notes`, headers: { Authorization: 'Bearer opaque' }, response: { ok: true } })]);

  assert.match(text, /QADADDY_AUTHORIZATION/);
  assert.doesNotMatch(text, /expire|new token/);
  assert.deepEqual(text.match(/npx playwright test \S+/g), ['npx playwright test refusals.spec.ts'], 'only the one at the top');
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
  return runRefusals(made(GRAPHQL).text, { answerTo }, { env: { QADADDY_PASSWORD: 'a', QADADDY_EMAIL_2: 'b@example.com', QADADDY_PASSWORD_2: 'b' } });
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

const ONLY_OTHERS = { ...NO_CHOICES, openCalls: ['no sign-in: POST /notes', 'no sign-in: GET /notes/*'] };

test('when only a second user is left to test, the test is named after that and sends nothing without sign-in', async () => {
  const { tests, sent, problems } = await runNotes([SIGN_IN, MAKE, READ], REFUSE, { refusals: ONLY_OTHERS });

  assert.deepEqual([tests, problems], [['refuses calls as another user'], []]);
  assert.deepEqual(sent.filter(({ headers, url }) => headers.Authorization === undefined && !url.endsWith('/login')), []);
});

test('when only a second user is left to test and there is none, nothing is sent, and a skipped test says what is missing', async () => {
  const { tests, skippedTests, sent } = await runNotes([SIGN_IN, MAKE, READ], REFUSE, { refusals: ONLY_OTHERS, env: { QADADDY_PASSWORD: 'a' } });

  assert.deepEqual([tests, sent], [[], []]);
  assert.deepEqual(skippedTests, ['NOT tested as another user: 1 call. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account.']);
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

  const { error, problems } = await runNotes([SIGN_IN, MAKE, READ], refused, { env: { QADADDY_PASSWORD: 'a' }, real: (call) => (call.method === 'POST' && isFull ? { status: 409, body: 'one only' } : undefined) });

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

  for (const [env, names] of [[ENV, 'QADADDY_EMAIL_2 and QADADDY_PASSWORD_2'], [{ ...ENV, QADADDY_EMAIL_2: 'x@example.com' }, 'QADADDY_PASSWORD_2'], [{ ...BOTH, QADADDY_EMAIL_2: '' }, 'QADADDY_EMAIL_2']] satisfies [Record<string, string>, string][]) {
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
  for (const env of [{ ...BOTH, QADADDY_EMAIL_2: ' Demo@Example.com' }, { ...BOTH, QADADDY_EMAIL: SECOND.email }]) {
    const { sent, error } = await runRefusals(text, miniSite(), { env });

    assert.equal(sent.length, 0);
    assert.match(messageOf(error), /^QADADDY_EMAIL_2 is the account of the first user\. Set it to another account/);
  }
});

test('a recording without a sign-in says so in one line, and the rest is tested', async () => {
  const recording = fixture('csrf');
  const { text, second, calls } = refusalTest({ ...recording, entries: recording.entries.filter(({ request }) => !request.url.includes('sign-in')) });

  assert.ok(calls.some(({ kind }) => kind === 'no sign-in') && calls.every(({ kind }) => kind !== 'other user'));
  assert.match(second.reason, /^the recording has no sign-in/);
  const site = miniSite();
  const { cookies } = site.answerTo({ method: 'POST', url: `${DEMO_ORIGIN}/api/auth/sign-in/email`, headers: {}, cookies: {}, data: FIRST });
  const { problems, skippedTests } = await runRefusals(text, site, { env: { ...BOTH, QADADDY_COOKIE: `sid=${there(cookies, 'the cookies of the sign-in').sid}` } });
  assert.deepEqual(problems, []);
  assert.match(itemAt(skippedTests, 0), /^NOT tested as another user: the recording has no sign-in/);
});

test('a second account that cannot sign in or cannot do the same itself is said, and its refusals prove nothing', async () => {
  const { text } = refusalTest(fixture('csrf'));
  const wrong = await runRefusals(text, miniSite(), { env: { ...BOTH, QADADDY_PASSWORD_2: 'wrong' } });
  const readOnly = await runRefusals(text, miniSite({ before: (call, who, { isWrite }) => (isWrite && who === SECOND.email ? { status: 403 } : undefined) }), { env: BOTH });

  for (const { problems } of [wrong, readOnly]) assert.equal(problems.length, 1);
  assert.match(itemAt(wrong.problems, 0), /^NOT tested as another user: .*could not do step 1 .*401.*QADADDY_EMAIL_2 and QADADDY_PASSWORD_2/s);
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

    const { sent } = await runRefusals(text, site, { env: { QADADDY_PASSWORD: 'a', QADADDY_EMAIL_2: 'b@x', QADADDY_PASSWORD_2: 'b' } });

    assert.equal(second.reason, '');
    assert.deepEqual(sent.filter(({ url }) => url.endsWith('/login')).map(({ data }) => data), [typeof expected === 'string' ? 'grant_type=password&username=sam&password=a' : { username: 'sam', password: 'a' }, expected]);
  }
});

/** A site with a sign-in page that gives a new token each time, and the bodies of the sign-ins that it got. */
function pageWithToken(nameOnPage: string) {
  let given = 0;
  const signIns: unknown[] = [];
  const answerTo = (call: SiteCall): SiteAnswer => {
    if (call.url.endsWith('/page')) return { status: 200, body: JSON.stringify({ csrfToken: `csrf-page-${(given += 1)}-0000`, lastUser: nameOnPage }) };
    if (call.url.endsWith('/login')) { signIns.push(call.data); return { status: 200, body: '{"accessToken":"token-abc123def457"}' }; }
    return { status: call.headers.Authorization === undefined ? 401 : 200, body: JSON.stringify({ id: `33333333-3333-4333-8333-${String(signIns.length).padStart(12, '0')}` }) };
  };
  return { site: { answerTo }, signIns };
}

test('the second user signs in with the token of its own sign-in page, and with its own name also when an answer had that of the first', async () => {
  const name = 'sam-4f9a2c7e11';
  const page = harEntry({ url: `${API}/page`, response: { csrfToken: 'csrf-abc123def456', lastUser: name }, second: 0 });
  const signIn = harEntry({ method: 'POST', url: `${API}/login`, body: { csrfToken: 'csrf-abc123def456', username: name, password: 'secret-1' }, response: { accessToken: 'token-abc123def456' }, second: 1 });
  const { site, signIns } = pageWithToken(name);

  await runRefusals(made([page, signIn, MAKE, READ]).text, site, { env: { QADADDY_PASSWORD: 'a', QADADDY_EMAIL_2: 'b@x', QADADDY_PASSWORD_2: 'b' } });

  assert.deepEqual(signIns, [{ csrfToken: 'csrf-page-1-0000', username: name, password: 'a' }, { csrfToken: 'csrf-page-2-0000', username: 'b@x', password: 'b' }]);
});

test('the second user is sent on to another page only where the recording was', async () => {
  const cookie = { Cookie: 'sid=abc' };
  const signIn = harEntry({ method: 'POST', url: `${API}/login`, body: { email: 'sam@example.com', password: 'secret-1' }, status: 303, responseHeaders: { 'Set-Cookie': 'sid=abc; Path=/' }, second: 1 });
  const make = { ...MAKE, request: { ...MAKE.request, headers: [{ name: 'Cookie', value: 'sid=abc' }] } };
  const entries = [signIn, make, harEntry({ url: `${API}/notes/${UUID}`, headers: cookie, status: 304, second: 3 })];
  let count = 0;
  const site: Site = { answerTo: (call) => (call.url.endsWith('/login') ? { status: 303, location: '/', cookies: { sid: String(get(call.data, 'email')) } } : { status: call.method === 'POST' ? 201 : 200, body: JSON.stringify({ id: `33333333-3333-4333-8333-${String((count += 1)).padStart(12, '0')}` }) }) };

  const { sent } = await runRefusals(made(entries).text, site, { env: { QADADDY_PASSWORD: 'a', QADADDY_EMAIL_2: 'b@x', QADADDY_PASSWORD_2: 'b' } });

  const own = sent.filter(({ url, data, cookies }) => (url.endsWith('/login') ? get(data, 'email') : cookies.sid) === 'b@x').map(({ method, url, options }) => [callOf({ method, url }).replace(/33333333\S+/, '*'), options.maxRedirects]);
  assert.deepEqual(own, [['POST /login', undefined], ['POST /notes', 0], ['GET /notes/*', 0], ['GET /notes/*', 0]]);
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
  assert.equal(there(run, 'how to run it').command, "QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts");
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
