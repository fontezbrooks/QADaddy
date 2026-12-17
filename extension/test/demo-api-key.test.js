// The fixture recorded on demo/ after it got API keys. Pure: no server needed.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.ts';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { isDemoWrite, isKeyCreate, isSignIn, loadApiKeySteps, loadKeyOnlySteps, responseId, sendsApiKey } from './helpers.js';

const headerValues = (step, header) => step.headers.filter(({ name }) => name.toLowerCase() === header).map(({ value }) => value);
const recordedKey = () => JSON.parse(loadApiKeySteps().find(isKeyCreate).responseBody).key;
const requiredInBash = (script) => script.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm);
const requiredInTypeScript = (script) => script.match(/missing\("[^"]+"\)/g);

const scripts = (steps, options) => {
  const { links } = correlate(steps);
  return [generateBash(steps, links, options), generateTypeScript(steps, links, options)];
};

test('the API key recording signs in, creates one key and makes its three writes with the key and no cookie', () => {
  const steps = loadApiKeySteps();
  const key = recordedKey();
  const firstWithKey = steps.findIndex(sendsApiKey);

  assert.ok(isSignIn(steps[0]), 'the first API step is the sign-in');
  assert.equal(steps.filter(isKeyCreate).length, 1);
  // 12 or more URL-safe characters with a letter and a digit: what correlate.js links by itself.
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.ok(steps.findIndex(isKeyCreate) < firstWithKey, 'the key is created before it is used');
  assert.equal(steps.filter(isDemoWrite).length, 3);
  for (const step of steps.slice(firstWithKey)) {
    assert.deepEqual(headerValues(step, 'x-api-key'), [key], `${step.method} ${step.url}`);
    assert.deepEqual(headerValues(step, 'cookie'), [], 'no cookie next to the key');
    assert.deepEqual(headerValues(step, 'x-csrf-token'), [], 'no CSRF token next to the key');
    assert.deepEqual(step.setCookies ?? [], []);
  }
  for (const step of steps.filter(isDemoWrite)) assert.equal(step.status, 201);
});

test('correlation on the API key recording links the two ids and every key header to the call that created the key', () => {
  const steps = loadApiKeySteps();
  const [assetId, roomId] = steps.filter(isDemoWrite).map(responseId);
  const keyCreate = steps.findIndex(isKeyCreate);

  const { links, unlinked } = correlate(steps);
  const headerLinks = links.filter(({ where }) => where === 'header');

  assert.deepEqual(unlinked, []);
  assert.deepEqual(links.filter(({ where }) => where !== 'header').map(({ value }) => value).toSorted(), [assetId, roomId].toSorted());
  assert.equal(headerLinks.length, steps.filter(sendsApiKey).length);
  for (const link of headerLinks) {
    assert.equal(steps[link.toStep].headers[link.at].name.toLowerCase(), 'x-api-key');
    assert.deepEqual([link.fromStep, link.fromPath, link.prefix, link.value], [keyCreate, ['key'], '', recordedKey()]);
  }
});

test('scripts from the API key recording take the key from the call that creates it: only PASSWORD is asked for', () => {
  const steps = loadApiKeySteps();
  const key = recordedKey();
  const keyCreate = steps.findIndex(isKeyCreate) + 1;
  const uses = steps.filter(sendsApiKey).length;

  const [bash, ts] = scripts(steps);

  for (const script of [bash, ts]) {
    assert.doesNotMatch(script, /X_API_KEY|\bCOOKIE\b|demo-password|session_token/);
    assert.ok(!script.includes(key), 'the recorded key is not in the script');
  }
  assert.deepEqual(requiredInBash(bash), ['PASSWORD']);
  assert.deepEqual(requiredInTypeScript(ts), ['missing("PASSWORD")']);
  assert.equal(bash.match(new RegExp(`-H "X-Api-Key: \\$\\{R${keyCreate}_KEY\\}"`, 'g')).length, uses);
  assert.equal(ts.match(new RegExp(`"X-Api-Key": create${keyCreate}\\.key`, 'g')).length, uses);
  assert.ok(ts.includes(`create${keyCreate}: 'Not printed: a later step sends a value from it in a secret header.'`), 'the answer that holds the key is not printed');
  for (const script of scripts(steps, { redact: false })) assert.ok(!script.includes(key), 'a linked key is never in the script');
});

test('the calls made with the key, recorded alone, give a script that asks for X_API_KEY and keeps no cookies', () => {
  const steps = loadKeyOnlySteps();
  const key = recordedKey();

  const [bash, ts] = scripts(steps);

  assert.equal(steps.filter(isDemoWrite).length, 3);
  assert.equal(correlate(steps).links.length, 2, 'the two ids; no answer in this chain holds the key');
  for (const script of [bash, ts]) {
    assert.doesNotMatch(script, /\bCOOKIE\b|\bJAR|PASSWORD|[Cc]ookie/);
    assert.ok(!script.includes(key), 'the recorded key is not in a redacted script');
  }
  assert.deepEqual(requiredInBash(bash), ['X_API_KEY']);
  assert.deepEqual(requiredInTypeScript(ts), ['missing("X_API_KEY")']);
  assert.equal(bash.match(/-H "X-Api-Key: \$X_API_KEY"/g).length, steps.length);
  for (const script of scripts(steps, { redact: false })) assert.ok(script.includes(key));
});
