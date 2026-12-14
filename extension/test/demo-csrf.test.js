// The fixture recorded on demo/ after it began asking for a CSRF token on writes. Pure: no server needed.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.js';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { isSignIn, loadCsrfSteps, loadCsrfWriteSteps, responseId } from './helpers.js';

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

test('correlation on the CSRF recording still links the room id and the asset id, and not yet the token header', () => {
  const writes = loadCsrfWriteSteps();
  const [assetId, roomId] = writes.map(responseId);

  const { links } = correlate(loadCsrfSteps());

  assert.deepEqual(links.map(({ value }) => value).toSorted(), [assetId, roomId].toSorted());
});

test('scripts from the CSRF recording read the token from X_CSRF_TOKEN and leave its recorded value out', () => {
  const token = recordedToken();

  for (const script of [...scripts(loadCsrfWriteSteps()), ...scripts(loadCsrfSteps())]) {
    assert.match(script, /X_CSRF_TOKEN/);
    assert.ok(!script.includes(token), 'the recorded token is not in a redacted script');
  }
  for (const script of scripts(loadCsrfWriteSteps(), { redact: false })) assert.ok(script.includes(token));
});
