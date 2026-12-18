import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.ts';
import { generateBash, generateTypeScript } from '../lib/codegen.ts';
import type { Step } from '../lib/types.ts';
import { itemAt, loadSteps, loadWriteSteps, makeStep, responseId, there } from './helpers.ts';

const API = 'https://api.test';
const AUTH = { name: 'Authorization', value: 'Bearer demo-token' };
const JSON_TYPE = { name: 'Content-Type', value: 'application/json' };

const generateBoth = (steps: Step[], options?: { redact?: boolean }) => {
  const { links } = correlate(steps);
  return { ts: generateTypeScript(steps, links, options), bash: generateBash(steps, links, options) };
};

test('TypeScript for the demo chain passes ids from earlier steps instead of hard-coding them', () => {
  const steps = loadWriteSteps();

  const { ts } = generateBoth(steps);

  assert.match(ts, /^const BASE_URL = process\.env\.BASE_URL \?\? "http:\/\/localhost:3000";$/m);
  assert.match(ts, /^const AUTHORIZATION = process\.env\.AUTHORIZATION \?\? missing\("AUTHORIZATION"\);$/m);
  assert.match(ts, /^export async function runChain\(\) \{$/m);
  assert.ok(ts.includes('const assets1 = await call("POST", `${BASE_URL}/api/assets`, { Authorization: AUTHORIZATION, "Content-Type": "application/json" }, { type: "clock", name: "Lobby clock", timezone: "America/Chicago" });'));
  assert.ok(ts.includes('const rooms2 = await call("POST", `${BASE_URL}/api/rooms`, { Authorization: AUTHORIZATION, "Content-Type": "application/json" }, { name: "Boardroom" });'));
  assert.ok(ts.includes('const assets3 = await call("POST", `${BASE_URL}/api/rooms/${rooms2.data.id}/assets`, { Authorization: AUTHORIZATION, "Content-Type": "application/json" }, { assetId: assets1.data.id });'));
  assert.ok(ts.includes('// 3. POST /api/rooms/{rooms2.data.id}/assets'));
  assert.ok(ts.includes('return { assets1, rooms2, assets3 };'));
});

test('bash for the demo chain extracts ids with jq and reuses them', () => {
  const steps = loadWriteSteps();

  const { bash } = generateBoth(steps);

  assert.match(bash, /^#!\/usr\/bin\/env bash\n/);
  assert.match(bash, /^BASE_URL=\$\{BASE_URL:-'http:\/\/localhost:3000'\}$/m);
  assert.match(bash, /^AUTHORIZATION=\$\{AUTHORIZATION:\?Set AUTHORIZATION \(its recorded value was redacted\)\}$/m);
  assert.ok(bash.includes(`R1=$(call -X POST "\${BASE_URL}/api/assets" \\\n  -H "Authorization: $AUTHORIZATION" \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '{"type":"clock","name":"Lobby clock","timezone":"America/Chicago"}')`));
  assert.ok(bash.includes(`R1_DATA_ID=$(jq -er '.data.id' <<<"$R1")`));
  assert.ok(bash.includes(`R2_DATA_ID=$(jq -er '.data.id' <<<"$R2")`));
  assert.ok(bash.includes(`BODY=$(jq -c --arg v1 "$R1_DATA_ID" 'setpath(["assetId"]; $v1)' <<<'{"assetId":null}')`));
  assert.ok(bash.includes('R3=$(call -X POST "${BASE_URL}/api/rooms/${R2_DATA_ID}/assets" \\'));
  assert.ok(bash.includes('--data-raw "$BODY")'));
});

test('generated scripts contain no recorded id and, by default, no token', () => {
  const steps = loadSteps();
  const recordedIds = steps.filter((step) => step.method === 'POST').slice(0, 2).map(responseId);

  const { ts, bash } = generateBoth(steps);

  for (const script of [ts, bash]) {
    for (const id of recordedIds) assert.ok(!script.includes(id), `recorded id ${id} leaked into the script`);
    assert.ok(!script.includes('demo-token'));
    assert.ok(!/user-agent|referer|sec-ch-ua/i.test(script), 'browser noise headers should be dropped');
  }
});

test('redact: false keeps the recorded token as the default value', () => {
  const { ts, bash } = generateBoth(loadWriteSteps(), { redact: false });

  assert.match(ts, /^const AUTHORIZATION = process\.env\.AUTHORIZATION \?\? "Bearer demo-token";$/m);
  assert.ok(!ts.includes('function missing'));
  assert.match(bash, /^AUTHORIZATION=\$\{AUTHORIZATION:-'Bearer demo-token'\}$/m);
});

test('an unticked link is left out, so that value stays hard-coded', () => {
  const steps = loadWriteSteps();
  const { links } = correlate(steps);
  const bodyOnly = links.filter((link) => link.where === 'body');

  const ts = generateTypeScript(steps, bodyOnly);

  assert.ok(ts.includes(`\${BASE_URL}/api/rooms/${responseId(itemAt(steps, 1))}/assets`));
  assert.ok(ts.includes('{ assetId: assets1.data.id }'));
});

test('query links, numeric casts, awkward keys, array paths and a second origin', () => {
  const steps = [
    makeStep({ method: 'POST', url: `${API}/orders`, headers: [AUTH, JSON_TYPE], body: { note: "it's `new` ${x}" }, response: { items: [{ 'order-ref': 'ord_9f8e7d6c5b4a', number: '20261210' }] } }),
    makeStep({ url: `https://files.test/v1/exports?order=ord_9f8e7d6c5b4a&format=csv%20v2`, headers: [{ name: 'X-Api-Key', value: 'k-123' }, { name: 'X-Trace', value: 'on' }] }),
    makeStep({ method: 'POST', url: `${API}/invoices`, headers: [AUTH], body: { lines: [{ orderNumber: 20261210 }] } }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.match(ts, /^const BASE_URL_2 = process\.env\.BASE_URL_2 \?\? "https:\/\/files\.test";$/m);
  assert.match(ts, /^const X_API_KEY = process\.env\.X_API_KEY \?\? missing\("X_API_KEY"\);$/m);
  assert.ok(ts.includes('{ note: "it\'s `new` ${x}" }'));
  assert.ok(ts.includes('const exports2 = await call("GET", `${BASE_URL_2}/v1/exports?order=${encodeURIComponent(orders1.items[0]["order-ref"])}&format=csv%20v2`, { "X-Api-Key": X_API_KEY, "X-Trace": "on" });'));
  assert.ok(ts.includes('{ lines: [{ orderNumber: Number(orders1.items[0].number) }] }'));
  assert.ok(!ts.includes('k-123'));

  assert.ok(bash.includes(`--data-raw '{"note":"it'\\''s \`new\` \${x}"}'`));
  assert.ok(bash.includes(`R1_ITEMS_0_ORDER_REF=$(jq -er '.items[0]["order-ref"]' <<<"$R1")`));
  assert.ok(bash.includes('R2=$(call -X GET "${BASE_URL_2}/v1/exports?order=$(urlencode "${R1_ITEMS_0_ORDER_REF}")&format=csv%20v2" \\\n  -H "X-Api-Key: $X_API_KEY" \\\n  -H \'X-Trace: on\')'));
  assert.ok(bash.includes(`'setpath(["lines",0,"orderNumber"]; ($v1|tonumber))' <<<'{"lines":[{"orderNumber":null}]}'`));
});

test('a non-JSON body is sent as recorded', () => {
  const steps = [{ ...makeStep({ method: 'POST', url: `${API}/login` }), body: 'user=sam&remember=1' }];

  const { ts, bash } = generateBoth(steps);

  assert.ok(ts.includes('await call("POST", `${BASE_URL}/login`, {}, "user=sam&remember=1");'));
  assert.ok(bash.includes(`--data-raw 'user=sam&remember=1'`));
});

test('no steps gives a comment, not a broken script', () => {
  assert.match(generateTypeScript([], []), /^\/\/ No requests to replay/);
  assert.match(generateBash([], []), /^# No requests to replay/);
});

// ---------- secrets in JSON bodies and query strings ----------

const REDACTED = 'its recorded value was redacted';

test('a secret-named JSON body field becomes an environment variable in both languages', () => {
  const steps = [makeStep({ method: 'POST', url: `${API}/login`, headers: [JSON_TYPE], body: { email: 'sam@example.com', password: 'hunter2 pw' } })];

  const { ts, bash } = generateBoth(steps);

  assert.match(ts, /^const PASSWORD = process\.env\.PASSWORD \?\? missing\("PASSWORD"\);$/m);
  assert.ok(ts.includes('await call("POST", `${BASE_URL}/login`, { "Content-Type": "application/json" }, { email: EMAIL, password: PASSWORD });'));
  assert.ok(ts.includes("PASSWORD='...' node chain.mts"));
  assert.ok(bash.includes(`PASSWORD=\${PASSWORD:?Set PASSWORD (${REDACTED})}`));
  assert.ok(bash.includes(`BODY=$(jq -c --arg v1 "$EMAIL" --arg v2 "$PASSWORD" 'setpath(["email"]; $v1) | setpath(["password"]; $v2)' <<<'{"email":null,"password":null}')`));
  for (const script of [ts, bash]) assert.ok(!script.includes('hunter2'), 'the password is not in the script');
});

test('a secret-named query parameter becomes a URL-encoded environment variable; _rsc is left alone', () => {
  const steps = [makeStep({ url: `${API}/feed?api_key=k%2F123%3D&page=2&_rsc=gGxD5YEG8D6u3SPq` })];

  const { ts, bash } = generateBoth(steps);

  assert.match(ts, /^const API_KEY = process\.env\.API_KEY \?\? missing\("API_KEY"\);$/m);
  assert.ok(ts.includes('await call("GET", `${BASE_URL}/feed?api_key=${encodeURIComponent(API_KEY)}&page=2&_rsc=gGxD5YEG8D6u3SPq`, {});'));
  assert.ok(ts.includes('// 1. GET /feed?api_key={API_KEY}&page=2&_rsc=gGxD5YEG8D6u3SPq'));
  assert.ok(bash.includes(`API_KEY=\${API_KEY:?Set API_KEY (${REDACTED})}`));
  assert.ok(bash.includes('R1=$(call -X GET "${BASE_URL}/feed?api_key=$(urlencode "$API_KEY")&page=2&_rsc=gGxD5YEG8D6u3SPq")'));
  assert.ok(bash.includes(`echo '1. GET /feed?api_key={API_KEY}&page=2&_rsc=gGxD5YEG8D6u3SPq' >&2`));
  for (const script of [ts, bash]) {
    assert.ok(!script.includes('k%2F123') && !script.includes('k/123'), 'the key is not in the script');
    assert.doesNotMatch(script, /\bRSC\b/);
  }
});

test('nested secret fields are found, named after the nearest secret-looking key', () => {
  const body = { user: { credentials: { password: 'p-1' } }, tokens: { access: 'a-1', refresh: 'r-1' }, items: [{ apiKey: 'k-1' }] };
  const steps = [makeStep({ method: 'POST', url: `${API}/session`, body })];

  const { ts, bash } = generateBoth(steps);

  assert.ok(ts.includes('{ user: { credentials: { password: PASSWORD } }, tokens: { access: TOKENS_ACCESS, refresh: TOKENS_REFRESH }, items: [{ apiKey: API_KEY }] }'));
  assert.ok(bash.includes('--arg v1 "$PASSWORD" --arg v2 "$TOKENS_ACCESS" --arg v3 "$TOKENS_REFRESH" --arg v4 "$API_KEY"'));
  assert.ok(bash.includes(`'setpath(["user","credentials","password"]; $v1) | setpath(["tokens","access"]; $v2) | setpath(["tokens","refresh"]; $v3) | setpath(["items",0,"apiKey"]; $v4)'`));
  assert.ok(bash.includes(`<<<'{"user":{"credentials":{"password":null}},"tokens":{"access":null,"refresh":null},"items":[{"apiKey":null}]}'`));
  for (const script of [ts, bash]) assert.doesNotMatch(script, /p-1|a-1|r-1|k-1/);
});

test('redact: false keeps the recorded body and query secrets as default values', () => {
  const steps = [makeStep({ method: 'POST', url: `${API}/login?token=q%201`, body: { password: "it's" } })];

  const { ts, bash } = generateBoth(steps, { redact: false });

  assert.match(ts, /^const TOKEN = process\.env\.TOKEN \?\? "q 1";$/m);
  assert.match(ts, /^const PASSWORD = process\.env\.PASSWORD \?\? "it's";$/m);
  assert.ok(!ts.includes('function missing'));
  assert.match(bash, /^TOKEN=\$\{TOKEN:-'q 1'\}$/m);
  assert.match(bash, /^PASSWORD=\$\{PASSWORD:-'it'\\''s'\}$/m);
});

test('a linked value is never treated as a secret: correlation wins', () => {
  const steps = [
    makeStep({ method: 'POST', url: `${API}/session`, response: { csrfToken: 'tok_9f8e7d6c5b4a' } }),
    makeStep({ method: 'POST', url: `${API}/orders?token=tok_9f8e7d6c5b4a`, body: { csrfToken: 'tok_9f8e7d6c5b4a' } }),
  ];
  const { links } = correlate(steps);

  const linked: [ts: string, bash: string] = [generateTypeScript(steps, links), generateBash(steps, links)];
  const unticked = [generateTypeScript(steps, []), generateBash(steps, [])];

  assert.equal(links.length, 2);
  assert.ok(linked[0].includes('`${BASE_URL}/orders?token=${encodeURIComponent(session1.csrfToken)}`, {}, { csrfToken: session1.csrfToken });'));
  assert.ok(linked[1].includes('"${BASE_URL}/orders?token=$(urlencode "${R1_CSRFTOKEN}")"'));
  assert.ok(linked[1].includes('urlencode() {'), 'a linked query value alone still gets the helper');
  for (const script of linked) assert.doesNotMatch(script, /redacted|CSRF_TOKEN|\bTOKEN\b/);
  // With the links unticked the values are ordinary secrets again.
  for (const script of unticked) {
    assert.match(script, /\bCSRF_TOKEN\b/);
    assert.match(script, /\bTOKEN\b/);
    assert.ok(!script.includes('tok_9f8e7d6c5b4a'));
  }
});

test('two different secret fields get two variables; one value under one name gets one', () => {
  const steps = [
    makeStep({ method: 'POST', url: `${API}/password`, body: { currentPassword: 'old-pw', newPassword: 'new-pw' } }),
    makeStep({ method: 'POST', url: `${API}/login`, body: { password: 'new-pw' } }),
    makeStep({ method: 'POST', url: `${API}/login`, body: { password: 'new-pw' } }),
    makeStep({ method: 'POST', url: `${API}/admin/login`, body: { password: 'admin-pw' } }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(ts.includes('{ currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }'));
  assert.equal(there(ts.match(/\{ password: PASSWORD \}/g), 'the bodies').length, 2, 'the same value under the same name shares a variable');
  assert.ok(ts.includes('{ password: PASSWORD_2 }'), 'a different value under the same name gets its own variable');
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm), ['CURRENT_PASSWORD', 'NEW_PASSWORD', 'PASSWORD', 'PASSWORD_2']);
  for (const script of [ts, bash]) assert.doesNotMatch(script, /old-pw|new-pw|admin-pw/);
});

test('a body secret named like a secret header with another value does not share its variable', () => {
  const steps = [makeStep({ method: 'POST', url: `${API}/keys`, headers: [{ name: 'X-Api-Key', value: 'k-header' }], body: { 'x-api-key': 'k-body' } })];

  const { ts } = generateBoth(steps);

  assert.ok(ts.includes('{ "X-Api-Key": X_API_KEY }, { "x-api-key": X_API_KEY_2 });'));
});

test('only non-empty strings are secrets, and a variable never takes a name bash sets itself', () => {
  const steps = [makeStep({ method: 'POST', url: `${API}/chat?token=`, body: { max_tokens: 1024, rememberPassword: true, secret: null, password: '', pwd: 'p-1', '2fa_token': 't-1' } })];

  const { ts, bash } = generateBoth(steps);

  assert.ok(ts.includes('`${BASE_URL}/chat?token=`, {}, { max_tokens: 1024, rememberPassword: true, secret: null, password: "", pwd: SECRET_PWD, "2fa_token": SECRET_2FA_TOKEN });'));
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm), ['SECRET_PWD', 'SECRET_2FA_TOKEN']);
});

test('scripts without body or query secrets are unchanged: no urlencode helper, full URL in errors', () => {
  const { ts, bash } = generateBoth(loadSteps());

  assert.ok(!bash.includes('urlencode'));
  assert.ok(ts.includes('throw new Error(`${method} ${url} failed with ${response.status}: ${text}`);'));
});

test('a secret field never takes the name of a variable the bash script uses for a response value', () => {
  const steps = [
    makeStep({ method: 'POST', url: `${API}/session`, response: { token: 'server_token_12345' } }),
    makeStep({ method: 'POST', url: `${API}/orders`, body: { token: 'server_token_12345', r1_token: 'my-own-secret', r2Secret: 's-2' } }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(bash.includes(`R1_TOKEN=$(jq -er '.token' <<<"$R1")`));
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm), ['SECRET_R1_TOKEN', 'SECRET_R2_SECRET']);
  assert.ok(bash.includes('--arg v1 "$R1_TOKEN" --arg v2 "$SECRET_R1_TOKEN" --arg v3 "$SECRET_R2_SECRET"'));
  assert.ok(ts.includes('{ token: session1.token, r1_token: SECRET_R1_TOKEN, r2Secret: SECRET_R2_SECRET }'));
});

// ---------- no recorded value is code: recorded-values.e2e.test.ts tries every field, these say how it looks ----------

test('a method of letters stays as it is in the bash script, and one with a sign that means something to bash is quoted', () => {
  const methodOf = (method: string) => there(/^R1=\$\(call -X (.*) "\$\{BASE_URL\}/m.exec(generateBoth([makeStep({ method, url: `${API}/a` })]).bash), 'the call')[1];

  assert.deepEqual(['GET', 'M-SEARCH', 'GET|ID', 'GET`ID`', "IT'S", 'GET MARKER'].map(methodOf), ['GET', 'M-SEARCH', "'GET|ID'", "'GET`ID`'", "'IT'\\''S'", "'GET MARKER'"]);
});

for (const [what, end] of Object.entries({ 'a line end': '\n', 'a carriage return': '\r', 'a line separator': '\u2028', 'a paragraph separator': '\u2029' })) {
  test(`${what} in a method or in the name of a linked field does not end the comment of a step`, () => {
    const first = makeStep({ method: 'POST', url: `${API}/a`, response: { [`k${end}leaked()`]: 'room-4f9a2c7e11' } });
    const method = `GET${end}LEAKED()`;
    const steps = [first, makeStep({ method, url: `${API}/a/room-4f9a2c7e11` }), { ...makeStep({ method, url: `${API}/b` }), leftOut: 'a reason' }];

    const { ts } = generateBoth(steps);
    const nothing = generateBoth(steps.slice(2));

    const comments = ts.split('\n').filter((line) => /^  \/\/ \d/.test(line));
    assert.equal(comments.length, 3, 'a comment for each step');
    assert.match(itemAt(comments, 1), /^  \/\/ 2\. GET LEAKED\(\) \/a\//);
    assert.equal(comments[2], '  // 3. Left out: GET LEAKED() /b (a reason)');
    assert.doesNotMatch(comments.join(''), /[\r\u2028\u2029]/);
    for (const text of [nothing.ts, nothing.bash]) assert.match(text, /^(\/\/|#) .*\n(\/\/|#) 1\. Left out: GET LEAKED\(\) \/b \(a reason\)\n$/);
  });
}
