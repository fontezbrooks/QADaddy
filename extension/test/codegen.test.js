import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.js';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { loadSteps, loadWriteSteps, makeStep, responseId } from './helpers.js';

const API = 'https://api.test';
const AUTH = { name: 'Authorization', value: 'Bearer demo-token' };
const JSON_TYPE = { name: 'Content-Type', value: 'application/json' };

const generateBoth = (steps, options) => {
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

  assert.ok(ts.includes(`\${BASE_URL}/api/rooms/${responseId(steps[1])}/assets`));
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
  assert.ok(ts.includes('const exports2 = await call("GET", `${BASE_URL_2}/v1/exports?order=${orders1.items[0]["order-ref"]}&format=csv%20v2`, { "X-Api-Key": X_API_KEY, "X-Trace": "on" });'));
  assert.ok(ts.includes('{ lines: [{ orderNumber: Number(orders1.items[0].number) }] }'));
  assert.ok(!ts.includes('k-123'));

  assert.ok(bash.includes(`--data-raw '{"note":"it'\\''s \`new\` \${x}"}'`));
  assert.ok(bash.includes(`R1_ITEMS_0_ORDER_REF=$(jq -er '.items[0]["order-ref"]' <<<"$R1")`));
  assert.ok(bash.includes('R2=$(call -X GET "${BASE_URL_2}/v1/exports?order=${R1_ITEMS_0_ORDER_REF}&format=csv%20v2" \\\n  -H "X-Api-Key: $X_API_KEY" \\\n  -H \'X-Trace: on\')'));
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
