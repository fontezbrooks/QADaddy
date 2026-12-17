// The TypeScript, bash and Playwright scripts of the six recordings, as a SHA-256 each, and the browser test of one with
// clicks. The hashes were made from the code before a recording could be saved, and again for the name QADaddy, which is
// in the first lines of a script. Those of the Playwright and the browser test are from before there was a refusal test.
// A change here means that a script people already use has changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { correlate } from '../lib/correlate.ts';
import { toSteps } from '../lib/har.js';
import { generatePlaywright } from '../lib/playwright.js';
import { browserTest, fromHar } from '../lib/recording.js';

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const GENERATORS = { typescript: generateTypeScript, bash: generateBash, playwright: generatePlaywright };
const recorded = read('./script-hashes.json');
const BROWSER_HASH = '2c94cdc9ead522cf442d9652020835a02a772bee7f17f87b68106223528a7877';

/** { typescript: { redacted, kept }, bash: { redacted, kept }, playwright: { redacted, kept } } for one recording, every address kept. */
function hashesOf(fixture) {
  const steps = toSteps(read(`./fixtures/${fixture}`).log.entries);
  const { links } = correlate(steps);
  return Object.fromEntries(Object.entries(GENERATORS).map(([language, generate]) =>
    [language, { redacted: sha256(generate(steps, links)), kept: sha256(generate(steps, links, { redact: false })) }]));
}

test('there is a hash for each of the six recordings', () => {
  assert.equal(Object.keys(recorded).length, 6);
});

for (const [fixture, hashes] of Object.entries(recorded)) {
  test(`the TypeScript, bash and Playwright scripts of ${fixture} are the same byte for byte, with the secrets redacted or not`, () => {
    assert.deepEqual(hashesOf(fixture), hashes);
  });
}

/** The CSRF recording with a typed password and a click on "Sign in". */
function withClicks() {
  const recording = fromHar(JSON.stringify(read('./fixtures/demo-csrf-chain.har.json')));
  const signIn = recording.entries.find(({ request }) => request.url.includes('/sign-in'));
  const at = (seconds) => new Date(Date.parse(signIn.startedDateTime) - seconds * 1000).toISOString();
  const page = 'http://localhost:3000/sign-in';
  const actions = [
    { at: at(9), page, kind: 'open' },
    { at: at(2), page, kind: 'fill', element: { tag: 'input', name: 'Password' }, field: 'password', isPassword: true, value: 'demo-password', locator: { by: 'label', name: 'Password' } },
    { at: at(0.1), page, kind: 'click', element: { tag: 'button', name: 'Sign in' }, locator: { by: 'role', role: 'button', name: 'Sign in' } },
  ];
  return { ...recording, actions };
}

test('the browser test of a recording with clicks is the same byte for byte', () => {
  assert.equal(sha256(browserTest(withClicks()).text), BROWSER_HASH);
});
