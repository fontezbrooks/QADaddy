// What is taken out of a recording when it is saved (lib/redact.ts). The secrets are listed here by hand, so
// that a rule that misses one cannot hide it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chainOf, fromHar, toHar } from '../lib/recording.ts';
import type { Entry, NamedValue, Recording } from '../lib/types.ts';
import { entriesIn, get, harEntry, itemAt, jwt, listOf, parse, recordOf, text, there } from './helpers.ts';

const API = 'https://api.test';
const APP = 'https://app.test';
const PASSWORD = 'demo-password';
const FORM = 'application/x-www-form-urlencoded';
const BOUNDARY = '----WebKitFormBoundaryNrp7LWDDNDLuz8GN';
const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`;
const TEXT = { mimeType: 'text/plain' };
const MAX_SEARCH_MS = 2_000;

const recordingOf = (entries: Entry[]): Recording => ({ entries, origins: [], untickedLinks: [], skipFields: [], isCleaned: false, refusals: { statuses: {}, openCalls: [] }, actions: [] });
const save = (entries: Entry[]) => toHar(recordingOf(entries), { version: '0.1.0' });
const opened = (entries: Entry[]): Recording => fromHar(save(entries).text);
const post = (path: string, body: unknown, more: Omit<Parameters<typeof harEntry>[0], 'url'> = {}): Entry => harEntry({ method: 'POST', url: `${API}${path}`, body, ...more });
const multipart = (fields: [disposition: string, value: string][]): string =>
  `${fields.map(([disposition, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n${value}\r\n`).join('')}--${BOUNDARY}--\r\n`;

// Every form a value can have in the file: plain, in a JSON text inside the JSON file, and percent-encoded.
const formsOf = (value: string): string[] => {
  const quoted = JSON.stringify(value).slice(1, -1);
  return [value, quoted, JSON.stringify(quoted).slice(1, -1), encodeURIComponent(value), new URLSearchParams([['', value]]).toString().slice(1)];
};

/** Fails when a secret is anywhere in the saved file, and returns what saving said. */
function checkGone(entries: Entry[], secrets: string[]) {
  const saved = save(entries);
  for (const secret of secrets) {
    for (const form of formsOf(secret)) assert.ok(!saved.text.includes(form), `${form} is still in the file`);
  }
  return saved;
}

/** The same, and the file still gives the script the recording gives. */
function checkClean(entries: Entry[], secrets: string[]): void {
  assert.equal(checkGone(entries, secrets).isSameScript, true, 'the file gives the same script');
}

/** The same, for a secret the script itself holds: saving must say that the script differs. */
function checkReported(entries: Entry[], secrets: string[]): void {
  assert.equal(checkGone(entries, secrets).isSameScript, false, 'saving says that the script differs');
}

// ---------- the recordings ----------

const RECORDED: Record<string, string[]> = {
  'clock-room-chain': ['demo-token'],
  'demo-signin-chain': [PASSWORD, 'dTkiS2C0ERxU9RbHp7rv5LLVRyZ83naL', 'R31cfx0QvjDHY3HkT4X1mhxt5ezazwpxKG1hu6AIS64'],
  'demo-csrf-chain': [PASSWORD, 'WZTHswdgyXzaf3oLIdg6QeGsfeaD8DYx', 'ZPhVLyVSZzAyyEHdkcIxDkHqUfR7Ce0A85Ref81drFQ', '3c3fed2d0c3e95aea990f8d2c37331dc98f28bcb74dababb8b199218fd69c6fd'],
  'demo-api-key-chain': [PASSWORD, 'LD2b5SNSYQfymKdj1EQSTTIJfkBUZFYY', 'gmU1PHvBU96CzXoBDMpF0mRQDlfgpqFmkqD22fKsQRE', '8f010317cd0958832135bbeb9b5434b83550416af56f65f1e65eaa116247683e'],
  'demo-share-chain': [PASSWORD, 'b7RKCSZhtjLY37jAO3Mmq9c0n37Z4aJT', 'ANDQCNAAtXRo0ZySUwDfECfvdEAn8JTbfdYEVMDP4G0', '59473d2a5a307f777decb2f3147c2b02d526a95569f07f8c4e85cd7188992061'],
  'demo-action-chain': [PASSWORD, 'TQXK6BNZDSEhcAAk7gSxeQS09fddlxCa', 'krfj7qEk5uYgxZummsxS59Aioc3fREjzfrm8mgrFkPc', 'f438c61272c6ecf8446135b20f55efe8594bec0817c354f29c3ecb24c6937def'],
};
const loadFixture = (name: string): Entry[] => entriesIn(readFileSync(new URL(`./fixtures/${name}.har.json`, import.meta.url), 'utf8'), name);

for (const [name, secrets] of Object.entries(RECORDED)) {
  test(`${name}: the password, the session, the tokens and the key are not in the file`, () => {
    const raw = JSON.stringify(loadFixture(name));
    for (const secret of secrets) assert.ok(raw.includes(secret), `${secret} is in the recording`);

    checkClean(loadFixture(name), secrets);
  });
}

test('the demo recording has four secrets, and the names, the address and the ids stay', () => {
  const { text, removed } = save(loadFixture('demo-csrf-chain'));

  assert.equal(removed, 4);
  for (const kept of ['demo@example.com', 'Demo User', 'Lobby clock', 'e2fe888e-b0ad-48c1-b6a4-d3d28369bea6']) assert.ok(text.includes(kept), kept);
});

// ---------- the places the rules name ----------

test('a secret in a query string', () => {
  checkClean([harEntry({ url: `${API}/a?x=1&&api_key=k%2B+9f%26z&y=2` }), harEntry({ url: `${API}/b?password=hunter2` })], ['k+ 9f&z', 'hunter2']);
});

test('secrets in a form, and the other fields stay as they were typed', () => {
  const entries = [post('/login', 'user%5Bpassword%5D=p%26w+1&note=a+b%2Bc&&token=ab%2B%2F9kPq2xYz%3D%3D', { type: FORM })];

  checkClean(entries, ['p&w 1', 'ab+/9kPq2xYz==']);
  assert.match(text(get(opened(entries).entries, 0, 'request', 'postData', 'text'), 'the body'), /^user%5Bpassword%5D=[^&]+&note=a\+b%2Bc&&token=[^&]+$/);
});

test('secrets in a multipart body', () => {
  const body = multipart([['name="password"', 'hunter2'], ['name="note"', 'hello'], ['name="file"; filename="a.txt"', 'plain text']]);
  const entries = [post('/login', body, { type: MULTIPART })];

  checkClean(entries, ['hunter2']);
  assert.match(text(get(opened(entries).entries, 0, 'request', 'postData', 'text'), 'the body'), /hello[^]*plain text/);
});

test('a JWT: its stand-in says when it expires and nothing else', () => {
  const token = jwt({ exp: 1700000000, sub: 'user-77aa01bc9d' });
  const headers = { Authorization: `Bearer ${token}` };
  const signedIn = [post('/login', { password: 'x' }, { response: { accessToken: token } }), harEntry({ url: `${API}/me`, headers, second: 1 })];
  const alone = [harEntry({ url: `${API}/me`, headers })];

  checkClean(signedIn, [token, itemAt(token.split('.'), 1)]);
  checkClean(alone, [token, itemAt(token.split('.'), 1)]);
  const [, claims] = text(get(opened(alone).entries, 0, 'request', 'headers', 0, 'value'), 'the header').split('.');
  assert.deepEqual(parse(atob(there(claims, 'the claims'))), { exp: 1700000000 });
});

test('a token of digits only, as a number and as text', () => {
  const entries = [
    post('/otp', {}, { response: { token: 12345678, id: 12345678 } }),
    post('/check', { code: 12345678 }, { headers: { 'X-Auth-Token': '12345678' }, second: 1 }),
  ];

  checkClean(entries, ['12345678']);
  assert.equal(typeof get(parse(text(get(opened(entries).entries, 0, 'response', 'content', 'text'), 'the answer')), 'token'), 'number');
});

test('a token in a path and a query keeps its kind, so the links and the encoding stay', () => {
  for (const token of ['ab+/9kPq2xYz==', 'abc123def456==', 'urn:key:7012ab34', 'abc~123~def456', 'e2fe888e-b0ad-48c1-b6a4-d3d28369bea6', '123456']) {
    const url = `${API}/x/${encodeURIComponent(token)}/y?id=${encodeURIComponent(token)}`;

    checkClean([post('/t', {}, { response: { token } }), harEntry({ url, second: 1 })], [token]);
  }
});

test('headers: authorization of any kind and keys without "X-", and the scheme word stays', () => {
  const headers = {
    Authorization: 'Digest username="u", response="6629fae49393a053"',
    'Proxy-Authorization': 'Basic dXNlcjpwYXNz',
    apikey: 'anon-key-123456',
    'PRIVATE-TOKEN': 'glpat-x1y2z3w4v5',
    'Ocp-Apim-Subscription-Key': '0011223344556677',
  };
  const entries = [harEntry({ url: API, headers }), harEntry({ url: API, headers: { Authorization: 'Bearer short' }, second: 1 })];

  checkClean(entries, ['6629fae49393a053', 'dXNlcjpwYXNz', 'anon-key-123456', 'glpat-x1y2z3w4v5', '0011223344556677', 'short']);
  assert.match(text(get(opened(entries).entries, 1, 'request', 'headers', 0, 'value'), 'the header'), /^Bearer /);
});

test('cookies: every value goes, the names and the rest stay, and a deleted cookie stays deleted', () => {
  const setCookie = 'sid=s%3Aabc123def456.zz%2B1; Path=/; HttpOnly; Max-Age=60\ntheme=dark; Path=/\nold=; Max-Age=0';
  const entries = [
    harEntry({ url: API, responseHeaders: { 'Set-Cookie': setCookie } }),
    harEntry({ url: API, headers: { Cookie: 'sid=s%3Aabc123def456.zz%2B1; theme=dark; flag' }, second: 1 }),
  ];

  checkClean(entries, ['abc123def456', 'dark', 'flag']);
  assert.match(text(get(opened(entries).entries, 0, 'response', 'headers', 0, 'value'), 'the header'), /^sid=[^;]+; Path=\/; HttpOnly; Max-Age=60\ntheme=[^;]+; Path=\/\nold=; Max-Age=0$/);
});

test('in an answer: tokens under any secret name, in lists and parents, and a session id', () => {
  const response = {
    session: { id: 'sess-abc123def' }, tokens: ['t0ken-one-111', 't0ken-two-222'], key: 'k-123456-abcdef', jwt: 'x1y2z3w4v5u6',
    recoveryCodes: ['aaaa-1111', 'bbbb-2222'], otp: '445566', name: 'Lobby',
  };
  const entries = [post('/login', {}, { response })];

  checkClean(entries, ['sess-abc123def', 't0ken-one-111', 't0ken-two-222', 'k-123456-abcdef', 'x1y2z3w4v5u6', 'aaaa-1111', 'bbbb-2222', '445566']);
  assert.equal(get(parse(text(get(opened(entries).entries, 0, 'response', 'content', 'text'), 'the answer')), 'name'), 'Lobby');
});

test('in an answer: a short number is a secret under the name of a code, and a count under another name', () => {
  const response = { otp: 4711, pin: 1234, passcode: 99, backupCodes: [8812, 8813], usage: { tokens: 42 }, session: { views: 7 }, key: 3 };
  const entries = [harEntry({ url: API, response })];
  const cleaned = parse(text(get(opened(entries).entries, 0, 'response', 'content', 'text'), 'the answer'));

  checkClean(entries, ['4711', '1234', '8812', '8813']);
  assert.notEqual(get(cleaned, 'passcode'), 99);
  assert.ok([get(cleaned, 'otp'), get(cleaned, 'pin'), get(cleaned, 'passcode'), ...listOf(get(cleaned, 'backupCodes'), 'the codes')].every(Number.isInteger), 'a number stays a number');
  assert.deepEqual([get(cleaned, 'usage', 'tokens'), get(cleaned, 'session', 'views'), get(cleaned, 'key')], [42, 7, 3]);
});

test('a plain word that is also a password is removed as the password, and where an answer repeats it', () => {
  const entries = [
    post('/login', { password: 'demo', name: 'demo' }, { response: { typed: 'demo' } }),
    post('/rooms', { name: 'demo' }, { second: 1 }),
    harEntry({ url: `${API}/demo`, second: 2 }),
  ];
  const [login, room, page] = opened(entries).entries;

  assert.equal(save(entries).isSameScript, true);
  assert.notEqual(get(parse(text(get(login, 'request', 'postData', 'text'), 'the body')), 'password'), 'demo');
  assert.equal(get(parse(text(get(login, 'request', 'postData', 'text'), 'the body')), 'name'), 'demo');
  assert.notEqual(get(parse(text(get(login, 'response', 'content', 'text'), 'the answer')), 'typed'), 'demo');
  assert.equal(get(parse(text(get(room, 'request', 'postData', 'text'), 'the body')), 'name'), 'demo');
  assert.equal(get(page, 'request', 'url'), `${API}/demo`);
});

test('an empty secret stays empty', () => {
  const [entry] = opened([post('/login', { password: '', token: null }, { response: { token: '' } })]).entries;

  assert.deepEqual(parse(text(get(entry, 'request', 'postData', 'text'), 'the body')), { password: '', token: null });
  assert.deepEqual(parse(text(get(entry, 'response', 'content', 'text'), 'the answer')), { token: '' });
});

test('one secret has one stand-in, two secrets have two', () => {
  const entries = [post('/a', { password: 'one' }), post('/b', { password: 'two' }, { second: 1 }), post('/c', { password: 'one' }, { second: 2 })];
  const [a, b, c] = chainOf(opened(entries)).steps.map(({ body }) => get(parse(String(body)), 'password'));

  assert.equal(a, c);
  assert.notEqual(a, b);
  assert.equal(save(entries).removed, 2);
});

// ---------- less obvious places ----------

test('the address of the page in Referer, and the HTTP/2 path, hold the query string too', () => {
  const headers = { Referer: `${APP}/reset?token=abc&lang=en`, ':path': '/b?password=hunter2', ':authority': 'api.test' };
  const entries = [harEntry({ url: `${API}/b?password=hunter2`, headers })];
  const [referer, , authority]: (NamedValue | undefined)[] = there(itemAt(opened(entries).entries, 0).request.headers, 'the headers');

  checkClean(entries, ['token=abc', 'hunter2']);
  assert.match(there(referer, 'Referer').value, /^https:\/\/app\.test\/reset\?token=[^&]+&lang=en$/);
  assert.equal(there(authority, ':authority').value, 'api.test');
});

test('a name and password in the address itself, and what follows "#"', () => {
  checkClean([harEntry({ url: 'https://ann:s3cretpw@api.test/a?b=1#access_token=abc123def456' })], ['s3cretpw', 'abc123def456']);
});

test('a signed link in an answer', () => {
  const entries = [harEntry({ url: API, response: { url: 'https://files.test/a.png?X-Amz-Credential=AKIA123%2Fx&X-Amz-Signature=deadbeef0011&w=5' } })];

  checkClean(entries, ['AKIA123', 'deadbeef0011']);
  assert.match(text(get(opened(entries).entries, 0, 'response', 'content', 'text'), 'the answer'), /files\.test\/a\.png[^"]*w=5/);
});

test('JSON inside a text of an answer', () => {
  const state = JSON.stringify({ password: 'hunter2', deep: JSON.stringify({ accessToken: 'qq11' }) });

  checkClean([harEntry({ url: API, response: { state } })], ['hunter2', 'qq11']);
});

test('of an answer in XML only the elements with a secret name lose their text', () => {
  const answer = '<user><name>Ann</name><accessToken>qq11ww22</accessToken></user>';

  const saved = checkGone([harEntry({ url: API, response: answer, mimeType: 'text/xml' })], ['qq11ww22']);

  assert.match(saved.text, /<name>Ann<\/name>/);
});

test('an answer that is nearly JSON: a guard before it, one object per line, server-sent events, JavaScript, XML, a form', () => {
  const answers = [
    ')]}\',\n{"accessToken":"qq11ww22"}',
    '{"a":1}\n{"refresh_token":"qq11ww22"}',
    'event: x\ndata: {"token":"qq11ww22"}\n\n',
    "window.__STATE__ = { csrfToken: 'qq11ww22' };",
    '<r><accessToken type="x">qq11ww22</accessToken></r>',
    'access_token=qq11ww22&token_type=bearer',
  ];
  for (const text of answers) checkClean([harEntry({ url: API, response: text, ...TEXT })], ['qq11ww22']);
});

test('such a text with a number, without quotes, or as HTML', () => {
  checkClean([harEntry({ url: API, response: '{"a":1}\n{"token":12345678}', ...TEXT })], ['12345678']);
  checkClean([harEntry({ url: API, response: 'user: ann\npassword: hunter2\n', ...TEXT })], ['hunter2']);
  checkClean([harEntry({ url: API, response: '<input type="hidden" name="authenticity_token" value="qq11ww22"><meta name="csrf-token" content="zz99">', ...TEXT })], ['qq11ww22', 'zz99']);
});

test('in a text: a password in an address, and a token after its scheme word', () => {
  checkClean([harEntry({ url: API, response: { db: 'postgres://ann:hunter2@db.test/x' } })], ['hunter2']);
  checkClean([harEntry({ url: API, response: { curl: 'curl -H "Authorization: Bearer qq11ww22"' } })], ['qq11ww22']);
  checkReported([post('/run', { command: "curl -H 'Authorization: Basic cXExMXd3MjI='" })], ['cXExMXd3MjI']);

  const { text, isSameScript } = save([post('/plans', { name: 'basic subscription' })]);
  assert.ok(isSameScript && text.includes('basic subscription'), 'an ordinary word after "basic" stays');
});

test('a JSON name that is there twice: the first value is dropped, not left', () => {
  checkClean([post('/login', '{"password":"hunter2","password":""}')], ['hunter2']);
});

test('a CSRF token and repeated request headers in an answer', () => {
  checkClean([harEntry({ url: API, response: { csrf: 'qq11ww22', _xsrf: 'zz99', headers: { Cookie: 'sid=yy88', authorization: 'Bearer xx77' } } })], ['qq11ww22', 'zz99', 'yy88', 'xx77']);
});

test('a known token in every encoding: lower-case and double percent signs, and "/" written as "\\/"', () => {
  const token = 'ab/12cd+34ef==';
  const headers = { Authorization: `Bearer ${token}` };
  const lower = encodeURIComponent(token).toLowerCase();
  const double = encodeURIComponent(encodeURIComponent(token));

  checkClean([harEntry({ url: API, headers: { ...headers, Referer: `${APP}/cb/${lower}` } })], [token, '12cd%2b34ef']);
  checkClean([harEntry({ url: API, headers: { ...headers, Referer: `${APP}/?next=%2Fcb%2F${double}` } })], [token, '12cd%252B34ef']);
  checkClean([harEntry({ url: API, headers, response: 'x {"id":"ab\\/12cd+34ef=="}', ...TEXT })], [token, '12cd+34ef']);
});

test('a header that is percent-encoded JSON, as Next.js sends one', () => {
  const tree = encodeURIComponent(JSON.stringify(['', { children: [`__PAGE__?${JSON.stringify({ token: 'qq11' })}`, {}] }]));

  checkClean([harEntry({ url: API, headers: { 'Next-Router-State-Tree': tree } })], ['qq11']);
});

test('a long token that is not id-like is still found where an answer repeats it', () => {
  for (const token of ['765684872637638683668157==', 'cbZZaaAYccYcXXqwe', 'cX+YY+Xbb///c']) {
    checkClean([post('/login', {}, { response: { accessToken: token, again: token, text: `see ${token}` } })], [token]);
  }
});

test('a long password from a query string, repeated in an answer', () => {
  checkClean([harEntry({ url: `${API}/x?password=correct+horse+battery`, response: { message: 'not correct horse battery' } })], ['correct horse battery']);
});

test('a password that is no valid text does not stop saving', () => {
  checkClean([post('/login', { password: 'abcdefghijkl\ud800' })], ['abcdefghijkl']);
});

test('the key of an unticked link does not hold a token that is a field name', () => {
  const token = 'abc123def456';
  const entries = [harEntry({ url: API, headers: { Authorization: `Bearer ${token}` }, response: { id: 'room-77aa01bc9d' } }), post('/b', { [token]: 'room-77aa01bc9d' }, { second: 1 })];
  const recording = recordingOf(entries);
  const { text } = toHar({ ...recording, untickedLinks: chainOf(recording).links.map(({ key }) => key) }, { version: '0.1.0' });

  assert.ok(!text.includes(token));
});

test('a secret that is in the file in two ways is counted once', () => {
  assert.equal(save([harEntry({ url: API, headers: { Authorization: 'Bearer abc123def456' }, response: { id: 'abc123def456', text: 'see abc123def456' } })]).removed, 1);
});

test('a value with quotes and backslashes in such a text', () => {
  const secret = 'q"1\\w';

  checkClean([harEntry({ url: API, response: `x\n${JSON.stringify({ password: secret })}`, ...TEXT })], [secret]);
});

test('an answer that is only a token', () => {
  checkClean([post('/login', { password: 'x' }, { response: JSON.stringify('abc123def456') })], ['abc123def456']);
  checkClean([post('/login', { password: 'x' }, { response: 'abc123def456\n', ...TEXT })], ['abc123def456']);
});

test('a part of a secret under a plain name: the id in a signed cookie', () => {
  const entries = [harEntry({ url: API, response: { id: 'abc123def456ghi' }, responseHeaders: { 'set-cookie': 'sid=s%3Aabc123def456ghi.sIgn4ture' } })];

  checkClean(entries, ['abc123def456ghi']);
});

test('a cookie value that an answer holds decoded', () => {
  const entries = [harEntry({ url: API, response: { value: 'ab/12cd+34ef==' }, responseHeaders: { 'set-cookie': 'XSRF=ab%2F12cd%2B34ef%3D%3D' } })];

  checkClean(entries, ['ab/12cd+34ef==']);
});

test('a known token as a field name in an answer, as the first and as the tenth secret', () => {
  const entry = harEntry({ url: API, headers: { Authorization: 'Bearer abc123def456' }, response: { users: { abc123def456: { name: 'x' } }, carts: { cart_abc123def456: { size: 1 } } }, second: 9 });
  const others = Array.from({ length: 9 }, (_, index) => harEntry({ url: `${API}/${index}`, headers: { Authorization: `Bearer other${index}abc1` }, second: index }));

  for (const [entries, standIn] of [[[entry], 'qadaddy-redacted-1'], [[...others, entry], 'qadaddy-redacted-10']] satisfies [Entry[], string][]) {
    checkClean(entries, ['abc123def456']);
    const answer = parse(text(get(opened(entries).entries.at(-1), 'response', 'content', 'text'), 'the answer'));
    assert.deepEqual([Object.keys(recordOf(get(answer, 'users'), 'the users')), Object.keys(recordOf(get(answer, 'carts'), 'the carts'))], [[standIn], [`cart_${standIn}`]]);
  }
});

test('a token with no digit in it, repeated in an answer', () => {
  const token = 'AbcdefGhijklMnopqr';

  checkClean([harEntry({ url: API, headers: { Authorization: `Bearer ${token}` }, response: { message: `bad token ${token}!` } })], [token]);
});

test('a JWT under a plain name in an answer, also inside a longer text', () => {
  const token = jwt({ sub: 'user-77aa01bc9d' });

  checkClean([harEntry({ url: API, response: { id: token, message: `use ${token} now` } })], [token]);
});

test('names that look like a value stay, and so does the same word elsewhere', () => {
  const entries = [post('/t', { token_type_hint: 'refresh_token', refresh_token: 'rrr111sss222' }), post('/t', { grant_type: 'refresh_token' }, { second: 1 })];

  assert.equal(save(entries).isSameScript, true);
  assert.deepEqual(Object.keys(recordOf(parse(text(get(opened(entries).entries, 0, 'request', 'postData', 'text'), 'the body')), 'the body')), ['token_type_hint', 'refresh_token']);
});

test('a value the script has to send stays when only its name in an answer looks secret', () => {
  const entries = [harEntry({ url: `${API}/flags?key=new-menu-2026`, response: { key: 'new-menu-2026', on: true } }), harEntry({ url: `${API}/log/new-menu-2026`, second: 1 })];

  assert.equal(save(entries).isSameScript, true);
  assert.equal(save(entries).removed, 0);
});

// ---------- a secret that the script itself holds ----------

test('a password typed as a number', () => {
  checkReported([post('/unlock', { passcode: 4711 })], ['4711']);
});

test('a JWT under a plain name in a request, and in a path', () => {
  const token = jwt({ sub: 'user-77aa01bc9d' });

  checkReported([post('/a', { t: token })], [token]);
  checkReported([harEntry({ url: `${API}/confirm/${token}` })], [token]);
});

test('a named secret inside a longer text or another kind of body', () => {
  checkReported([post('/graphql', { query: 'mutation { login(password: "hunter2") { id } }' })], ['hunter2']);
  checkReported([post('/graphql', { variables: '{"password":"hunter2"}' })], ['hunter2']);
  checkReported([post('/soap', '<Login><Password>hunter2</Password></Login>', { type: 'text/xml' })], ['hunter2']);
  checkReported([post('/soap', '<w:Login><w:Password Type="t">\n<![CDATA[hunter2]]>\n</w:Password></w:Login>', { type: 'text/xml' })], ['hunter2']);
  checkReported([post('/go', `to=${encodeURIComponent(`${APP}/?token=qq11`)}`, { type: FORM })], ['qq11']);
  checkReported([post('/up', multipart([['name="f"; filename=".env"', 'DB_PASSWORD=hunter2\nA=1']]), { type: MULTIPART })], ['hunter2']);
});

test('a password that is sent again inside another text', () => {
  const entries = [post('/login', { password: 'correct horse battery' }), post('/log', { line: 'typed correct horse battery here' }, { second: 1 })];

  checkReported(entries, ['correct horse battery']);
});

test('a GraphQL variable named like a secret is not one', () => {
  const entries = [post('/graphql', { query: 'mutation L($password: String!) { login(password: $password) { id } }', variables: { password: 'hunter2' } })];

  checkClean(entries, ['hunter2']);
});

test('a long text is searched quickly', () => {
  const text = `${'A1b2'.repeat(250_000)} ${'"token" '.repeat(50_000)}${'\\'.repeat(50_000)}${'<a '.repeat(50_000)}`;
  const started = Date.now();
  save([harEntry({ url: API, response: text, ...TEXT })]);

  assert.ok(Date.now() - started < MAX_SEARCH_MS, `${Date.now() - started} ms`);
});
