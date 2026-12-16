// End-to-end: a generated script is started the way its own run line says, with the lowest Node version it
// names, against a local server that asks for a bearer token. Covers a token that expired since the recording.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { correlate } from '../lib/correlate.js';
import { LOWEST_NODE, generateBash, generateTypeScript, howToRun } from '../lib/codegen.js';
import { jwt, loadWriteSteps, withToken } from './helpers.js';

// The server runs in this process, so child processes must be async or they would deadlock it.
const run = promisify(execFile);
const HOUR = 3600;
const now = Math.floor(Date.now() / 1000);
const EXPIRED_AT = Date.UTC(2026, 0, 2, 3, 4, 5) / 1000;
const EXPIRED = `Bearer ${jwt({ sub: 'sam', exp: EXPIRED_AT })}`;
const VALID = `Bearer ${jwt({ sub: 'sam', exp: now + HOUR })}`;
const NOT_ALLOWED = `Bearer ${jwt({ sub: 'guest', exp: now + HOUR })}`;

// The lowest Node the script names: this one, the one nvm installed, or the one in LOWEST_NODE_BIN.
const lowest = `v${LOWEST_NODE}.0`;
const lowestNode = process.env.LOWEST_NODE_BIN
  ?? (process.version === lowest ? process.execPath : join(process.env.NVM_DIR ?? join(homedir(), '.nvm'), 'versions/node', lowest, 'bin/node'));
const noLowestNode = existsSync(lowestNode) ? false : `needs Node ${lowest}: nvm install ${LOWEST_NODE}.0, or set LOWEST_NODE_BIN`;
const missingTools = ['bash', 'curl', 'jq'].filter((tool) => {
  try {
    execFileSync(tool, ['--version'], { stdio: 'ignore' });
    return false;
  } catch {
    return true;
  }
});
const noTools = missingTools.length > 0 ? `needs ${missingTools.join(', ')}` : false;

let server;
let base;
let dir;
let received = [];

function answer({ url, authorization }) {
  if (authorization === NOT_ALLOWED) return [403, { error: 'Not allowed' }];
  if (authorization !== VALID) return [401, { error: 'Unauthorized' }];
  return [201, { data: { id: randomUUID(), url } }];
}

before(async () => {
  server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = { url: request.url, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() };
    received = [...received, call];
    const [status, body] = answer(call);
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'e2edaddy-run-e2e-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

/** Saves the script under the name its run command uses, in a folder with this package.json, and starts it with that command. */
async function start({ language, generate, node, token, packageJson = null }) {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  if (packageJson !== null) writeFileSync(join(folder, 'package.json'), packageJson);
  const steps = withToken(loadWriteSteps(), EXPIRED);
  const { links } = correlate(steps);
  const { file, command } = howToRun(language, steps, links);
  const script = generate(steps, links);
  writeFileSync(join(folder, file), script);
  received = [];
  const typed = command.replace("AUTHORIZATION='...'", `AUTHORIZATION='${token}'`);
  assert.notEqual(typed, command, 'the command has a place for the token');
  const env = { ...process.env, BASE_URL: base, PATH: `${dirname(node)}${delimiter}${process.env.PATH}` };
  const result = await run('sh', ['-c', typed], { cwd: folder, env }).then((output) => ({ ...output, code: 0 }), (error) => error);
  return { ...result, script, printed: `${result.stdout}${result.stderr}` };
}

const LANGUAGES = [
  [`TypeScript on Node ${lowest}`, { language: 'typescript', generate: generateTypeScript, node: lowestNode }, noLowestNode],
  [`TypeScript on this Node (${process.version})`, { language: 'typescript', generate: generateTypeScript, node: process.execPath }, false],
  ['bash', { language: 'bash', generate: generateBash, node: process.execPath }, noTools],
];

for (const [name, options, skip] of LANGUAGES) {
  for (const [folder, packageJson] of [['no package.json', null], ['a CommonJS package.json', '{"type":"commonjs"}'], ['an ES module package.json', '{"type":"module"}']]) {
    test(`${name}: the run command of the script starts it in a folder with ${folder}`, { skip }, async () => {
      const { code, stderr } = await start({ ...options, token: VALID, packageJson });

      assert.equal(code, 0, stderr);
      assert.equal(received.length, 3);
      assert.ok(received.every(({ authorization }) => authorization === VALID));
      assert.doesNotMatch(stderr, /warning/i);
    });
  }

  test(`${name}: a refused token that expired is named with its time and the way to pass a new one, and is not printed`, { skip }, async () => {
    const { code, stderr, printed, script } = await start({ ...options, token: EXPIRED });

    assert.equal(code, 1);
    assert.equal(received.length, 1, 'the chain stops at the refused request');
    assert.match(stderr, /401/);
    assert.match(stderr, /Unauthorized/);
    assert.ok(stderr.includes('The token in AUTHORIZATION expired at 2026-01-02T03:04:05Z.'), stderr);
    assert.match(stderr, /AUTHORIZATION='Bearer <new token>' (node chain\.mts|bash chain\.sh)/);
    for (const part of EXPIRED.replace('Bearer ', '').split('.')) {
      assert.ok(!printed.includes(part), 'no part of the token is printed');
      assert.ok(!script.includes(part), 'no part of the token is in the script');
    }
  });

  for (const [reason, token] of [['has not expired', NOT_ALLOWED], ['is not a JWT', 'Bearer opaque-token-123']]) {
    test(`${name}: a refused token that ${reason} is not said to have expired`, { skip }, async () => {
      const { code, stderr, printed } = await start({ ...options, token });

      assert.equal(code, 1);
      assert.match(stderr, /40[13]/);
      assert.doesNotMatch(stderr, /expired|jq:/);
      assert.ok(!printed.includes(token.replace('Bearer ', '')));
    });
  }
}
