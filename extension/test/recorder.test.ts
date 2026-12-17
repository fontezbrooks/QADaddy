// The recorder is sent to the page as text, so nothing from outside that text may be used in it. It is checked as it is
// written and as the build gives it to the panel: a helper function that a compiler adds would break it in every page.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const FOLDERS = { 'as it is written': '../lib/', 'as the build gives it to the panel': '../../dist/extension/lib/' };

for (const [which, folder] of Object.entries(FOLDERS)) {
  test(`the recorder, ${which}, stands alone: it parses, and has no import, require or compiler helper in it`, async () => {
    const { recorderCall } = await import(new URL(`${folder}recorder.js`, import.meta.url).href);

    const text: string = recorderCall({ startedAt: 0 });

    assert.doesNotThrow(() => new Function(`return ${text};`));
    assert.doesNotMatch(text, /\bimport\b|\brequire\s*\(|\b__\w/);
  });
}
