// What `qadaddy generate` printed before the port to TypeScript, recorded from the code of 4ad760e: for each recording and
// each format a SHA-256 of [exit code, stdout, stderr]. It starts the built tool, the file that users get.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(ROOT, 'dist/cli/qadaddy.js');
const TESTS = join(ROOT, 'extension/test');
const baseline: Record<string, { cli: Record<string, string> }> = JSON.parse(readFileSync(join(TESTS, 'baseline.json'), 'utf8'));

for (const [name, { cli }] of Object.entries(baseline)) {
  for (const [format, hash] of Object.entries(cli)) {
    test(`generate --format ${format} prints the same for ${name} and ends the same, byte for byte`, () => {
      const cwd = existsSync(join(TESTS, 'fixtures', name)) ? join(TESTS, 'fixtures') : join(TESTS, 'saved');

      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, 'generate', name, '--format', format], { cwd, encoding: 'utf8', maxBuffer: 1e8 });

      assert.equal(createHash('sha256').update(JSON.stringify([status, stdout, stderr])).digest('hex'), hash, stderr);
    });
  }
}
