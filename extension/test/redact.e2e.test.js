// End-to-end: run generated scripts whose secrets sit in a query string and a JSON body against a
// server that records what it was sent. Checks that awkward values arrive intact in both
// languages and that a failing request does not print a query-string secret.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { generateBash, generateTypeScript } from '../lib/codegen.js';
import { makeStep } from './helpers.js';

// The server runs in this process, so child processes must be async or they would deadlock it.
const run = promisify(execFile);
const HTTP_ERROR = 500;
// Characters that break a naive script: quotes, shell and template syntax, URL separators, non-ASCII.
const QUERY_SECRET = `k 1&x=y/+%'"$(id)\`\${z}é`;
const BODY_SECRET = `p'w"d \\ $(id) \`x\` \${y} é`;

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

let server;
let base;
let dir;
let received = [];

before(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    let body = '';
    for await (const chunk of request) body += chunk;
    received = [...received, { path: url.pathname, query: Object.fromEntries(url.searchParams), body }];
    response.writeHead(url.pathname === '/fail' ? HTTP_ERROR : 200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'chain-recorder-redact-e2e-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const stepTo = (path) =>
  makeStep({ method: 'POST', url: `https://api.test${path}?page=2&api_key=recorded-key&sort=name`, body: { user: 'sam', login: { password: 'recorded-pw' } } });

const env = () => ({ ...process.env, BASE_URL: base, API_KEY: QUERY_SECRET, PASSWORD: BODY_SECRET });

function writeScript(name, text) {
  const script = join(dir, name);
  writeFileSync(script, text);
  return script;
}

async function checkDelivery(command, script) {
  received = [];

  await run(command, [script], { env: env() });

  assert.deepEqual(received, [{
    path: '/login',
    query: { page: '2', api_key: QUERY_SECRET, sort: 'name' },
    body: JSON.stringify({ user: 'sam', login: { password: BODY_SECRET } }),
  }]);
}

test('bash sends query and body secrets from the environment exactly as given', { skip }, async () => {
  await checkDelivery('bash', writeScript('chain.sh', generateBash([stepTo('/login')], [])));
});

test('TypeScript sends query and body secrets from the environment exactly as given', async () => {
  await checkDelivery(process.execPath, writeScript('chain.mts', generateTypeScript([stepTo('/login')], [])));
});

test('a failing request does not print the query-string secret', { skip }, async () => {
  const leaked = /k 1|k%201|x=y/;
  for (const [command, script] of [
    ['bash', writeScript('fail.sh', generateBash([stepTo('/fail')], []))],
    [process.execPath, writeScript('fail.mts', generateTypeScript([stepTo('/fail')], []))],
  ]) {
    const error = await run(command, [script], { env: env() }).then(() => null, (failure) => failure);

    assert.ok(error, 'the script stops on the HTTP error');
    assert.match(error.stderr, /500/);
    assert.doesNotMatch(error.stderr + error.stdout, leaked);
  }
});
