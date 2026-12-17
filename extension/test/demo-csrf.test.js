// The fixture recorded on demo/ after it began asking for a CSRF token on writes. Pure: no server needed.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.ts';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { isSignIn, loadCsrfSessionSteps, loadCsrfSteps, loadCsrfWriteSteps, responseId } from './helpers.js';

const CSRF_HEADER = 'x-csrf-token';

const headerValues = (step) => step.headers.filter(({ name }) => name.toLowerCase() === CSRF_HEADER).map(({ value }) => value);
const isTokenCall = (step) => step.method === 'GET' && new URL(step.url).pathname === '/api/csrf';
const recordedToken = () => JSON.parse(loadCsrfSteps().find(isTokenCall).responseBody).data.csrfToken;

const scripts = (steps, options) => {
  const { links } = correlate(steps);
  return [generateBash(steps, links, options), generateTypeScript(steps, links, options)];
};

test('the CSRF recording signs in, asks for the token once and sends it on each of the three writes', () => {
  const steps = loadCsrfSteps();
  const writes = loadCsrfWriteSteps();
  const token = recordedToken();

  assert.ok(isSignIn(steps[0]), 'the first API step is the sign-in');
  assert.equal(steps.filter(isTokenCall).length, 1);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(steps.findIndex(isTokenCall) < steps.findIndex((step) => headerValues(step).length > 0), 'the token call comes before the first write');
  assert.equal(writes.length, 3);
  for (const step of writes) {
    assert.equal(step.status, 201);
    assert.deepEqual(headerValues(step), [token]);
  }
});

test('only the writes of the CSRF recording carry the token header', () => {
  for (const step of loadCsrfSteps().filter((candidate) => candidate.method === 'GET' || isSignIn(candidate))) {
    assert.deepEqual(headerValues(step), [], `${step.method} ${step.url}`);
  }
});

test('correlation on the CSRF recording links the two ids and the token header of each write to the token call', () => {
  const steps = loadCsrfSteps();
  const [assetId, roomId] = loadCsrfWriteSteps().map(responseId);
  const tokenCall = steps.findIndex(isTokenCall);

  const { links, unlinked } = correlate(steps);
  const headerLinks = links.filter(({ where }) => where === 'header');

  assert.deepEqual(unlinked, []);
  assert.deepEqual(links.filter(({ where }) => where !== 'header').map(({ value }) => value).toSorted(), [assetId, roomId].toSorted());
  assert.equal(headerLinks.length, 3);
  for (const link of headerLinks) {
    assert.equal(steps[link.toStep].headers[link.at].name.toLowerCase(), CSRF_HEADER);
    assert.deepEqual([link.fromStep, link.fromPath, link.prefix, link.value], [tokenCall, ['data', 'csrfToken'], '', recordedToken()]);
  }
});

test('scripts from the CSRF recording take the token from the token call: only PASSWORD is asked for', () => {
  const token = recordedToken();

  const [bash, ts] = scripts(loadCsrfSteps());

  for (const script of [bash, ts]) {
    assert.doesNotMatch(script, /X_CSRF_TOKEN|\bCOOKIE\b|demo-password|session_token/);
    assert.ok(!script.includes(token), 'the recorded token is not in the script');
  }
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm), ['PASSWORD']);
  assert.deepEqual(ts.match(/missing\("[^"]+"\)/g), ['missing("PASSWORD")']);
  assert.equal(bash.match(/-H "X-CSRF-Token: \$\{R6_DATA_CSRFTOKEN\}"/g).length, 3);
  assert.equal(ts.match(/"X-CSRF-Token": csrf6\.data\.csrfToken/g).length, 3);
  assert.ok(ts.includes("csrf6: 'Not printed: a later step sends a value from it in a secret header.'"));
  for (const script of scripts(loadCsrfSteps(), { redact: false })) assert.ok(!script.includes(token), 'a linked token is never in the script');
});

test('a CSRF recording that starts after the sign-in asks for COOKIE and still takes the token from the token call', () => {
  for (const script of scripts(loadCsrfSessionSteps())) {
    assert.match(script, /\bCOOKIE\b/);
    assert.doesNotMatch(script, /X_CSRF_TOKEN/);
  }
});

test('with the token call left out of the recording, the scripts read the token from X_CSRF_TOKEN', () => {
  const token = recordedToken();

  for (const script of scripts(loadCsrfWriteSteps())) {
    assert.match(script, /X_CSRF_TOKEN/);
    assert.ok(!script.includes(token), 'the recorded token is not in a redacted script');
  }
  for (const script of scripts(loadCsrfWriteSteps(), { redact: false })) assert.ok(script.includes(token));
});
