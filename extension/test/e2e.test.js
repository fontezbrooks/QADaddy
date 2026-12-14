// End-to-end: fixture -> correlate -> generate -> run the bash and TypeScript scripts twice each
// against a real demo server, then check the server state. Run alone for the full transcript:
//   node extension/test/e2e.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createApp, API_TOKEN } from '../../server.mjs';
import { correlate } from '../lib/correlate.js';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { loadSteps, responseId } from './helpers.js';

// The server runs in this process, so child processes must be async or they would deadlock it.
const run = promisify(execFile);
const RUNS = 2;
const MAX_OUTPUT_LINES = 24;

// The TypeScript script prints every response; keep the transcript readable.
function clip(text) {
  const lines = text.trimEnd().split('\n');
  if (lines.length <= MAX_OUTPUT_LINES) return lines.join('\n');
  return [...lines.slice(0, MAX_OUTPUT_LINES), `... (${lines.length - MAX_OUTPUT_LINES} more lines)`].join('\n');
}

const hasTool = (tool) => {
  try {
    execFileSync(tool, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const missingTools = ['bash', 'curl', 'jq'].filter((tool) => !hasTool(tool));
const skip = missingTools.length > 0 ? `needs ${missingTools.join(', ')}` : false;

const steps = loadSteps();
const { links } = correlate(steps);
const recordedIds = steps.filter((step) => step.method === 'POST').slice(0, 2).map(responseId);

let server;
let base;
let dir;

before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'chain-recorder-e2e-'));
  console.log(`demo server (server.mjs createApp, in memory) listening on ${base}`);
  console.log(`fixture: ${steps.length} API steps, ${links.length} links; recorded ids: ${recordedIds.join(', ')}`);
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

async function serverState() {
  const get = async (path) => (await (await fetch(base + path, { headers: { Authorization: `Bearer ${API_TOKEN}` } })).json()).data;
  return { assets: await get('/api/assets'), rooms: await get('/api/rooms') };
}

async function checkTwoRuns(command, script) {
  const env = { ...process.env, BASE_URL: base, AUTHORIZATION: `Bearer ${API_TOKEN}` };
  const created = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState();
    console.log(`\n$ BASE_URL=${base} AUTHORIZATION='Bearer ${API_TOKEN}' ${command} ${script}   # run ${attempt}`);
    const { stdout, stderr } = await run(command, [script], { env });
    console.log(clip(stderr + stdout));

    const afterRun = await serverState();
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, 'each run creates exactly one clock');
    assert.equal(newRooms.length, 1, 'each run creates exactly one room');
    assert.deepEqual(newRooms[0].assetIds, [newAssets[0].id], 'the new clock is in the new room');
    console.log(`=> server now has new clock ${newAssets[0].id} in new room ${newRooms[0].id}`);
    created.push(newAssets[0].id, newRooms[0].id);
  }
  assert.equal(new Set(created).size, RUNS * 2, 'every run got fresh ids');
  for (const id of created) assert.ok(!recordedIds.includes(id), 'no recorded id was reused');
}

test('the generated bash script runs twice against the demo server with fresh ids', { skip }, async () => {
  const script = join(dir, 'chain.sh');
  writeFileSync(script, generateBash(steps, links));
  await checkTwoRuns('bash', script);
});

test('the generated TypeScript script runs twice against the demo server with fresh ids', async () => {
  const script = join(dir, 'chain.ts');
  writeFileSync(script, generateTypeScript(steps, links));
  await checkTwoRuns(process.execPath, script);
});

test('a script with a redacted token refuses to run until the token is supplied', { skip }, async () => {
  const script = join(dir, 'redacted.sh');
  writeFileSync(script, generateBash(steps, links));
  const { AUTHORIZATION, ...env } = { ...process.env, BASE_URL: base };

  await assert.rejects(run('bash', [script], { env }), /Set AUTHORIZATION/);
});
