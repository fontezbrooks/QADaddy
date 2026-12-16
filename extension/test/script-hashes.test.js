// The TypeScript and bash scripts of the six recordings, as a SHA-256 each. The hashes were made from the
// code before a recording could be saved, and again for the name QADaddy, which is in the first lines of a script.
// A change here means that a script people already use has changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { correlate } from '../lib/correlate.js';
import { toSteps } from '../lib/har.js';

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const GENERATORS = { typescript: generateTypeScript, bash: generateBash };

/** { typescript: { redacted, kept }, bash: { redacted, kept } } for one recording, every address kept. */
function hashesOf(fixture) {
  const steps = toSteps(read(`./fixtures/${fixture}`).log.entries);
  const { links } = correlate(steps);
  return Object.fromEntries(Object.entries(GENERATORS).map(([language, generate]) =>
    [language, { redacted: sha256(generate(steps, links)), kept: sha256(generate(steps, links, { redact: false })) }]));
}

const recorded = read('./script-hashes.json');

test('there is a hash for each of the six recordings', () => {
  assert.equal(Object.keys(recorded).length, 6);
});

for (const [fixture, hashes] of Object.entries(recorded)) {
  test(`the TypeScript and bash scripts of ${fixture} are the same byte for byte, with the secrets redacted or not`, () => {
    assert.deepEqual(hashesOf(fixture), hashes);
  });
}
