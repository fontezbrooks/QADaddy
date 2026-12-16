// The command line tool, started as a person starts it. `run` is tried here with a stand-in for Playwright that
// says how it was started; demo/tests/cli.spec.mjs runs it with the real one against the built demo site.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { GENERATORS, chainOf, fromHar, toHar } from '../../extension/lib/recording.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(ROOT, 'cli/e2edaddy.js');
const FIXTURES = join(ROOT, 'extension/test/fixtures');
const CSRF = join(FIXTURES, 'demo-csrf-chain.har.json');
const USAGE = /^Usage: e2edaddy generate <file> \[--format playwright\|typescript\|bash\], or e2edaddy run <file\.\.\.> \[-- <Playwright options>\]\n$/;
const POLL_MS = 50;
const START_MS = 5_000;

// Prints what it was started with. With FAKE_WAIT it stays until a signal comes, and writes down which one.
const FAKE_PLAYWRIGHT = `
const { writeFileSync } = require('node:fs');
console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
if (process.env.FAKE_WAIT) {
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => { writeFileSync('signal.txt', name); process.exit(130); });
  setInterval(() => {}, 1000);
  writeFileSync('started.txt', String(process.pid));
}
`;

let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'e2edaddy-cli-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

/** A new folder, with the stand-in for Playwright unless `hasPlaywright` is false. */
function makeProject({ hasPlaywright = true } = {}) {
  const folder = join(dir, randomUUID());
  const fake = join(folder, 'node_modules/@playwright/test');
  mkdirSync(hasPlaywright ? fake : folder, { recursive: true });
  if (hasPlaywright) {
    writeFileSync(join(fake, 'package.json'), '{"name":"@playwright/test","version":"1.66.0","exports":{"./cli":"./cli.js"}}');
    writeFileSync(join(fake, 'cli.js'), FAKE_PLAYWRIGHT);
  }
  return folder;
}

/** Runs the tool and returns how it ended. */
const cli = (args, { cwd = dir, env = {} } = {}) => new Promise((resolve) => {
  execFile(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 1e8 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});

const write = (folder, name, text) => {
  mkdirSync(join(folder, name, '..'), { recursive: true });
  writeFileSync(join(folder, name), text);
  return name;
};
const scriptOf = (text, format) => {
  const recording = fromHar(text);
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS[format](steps, activeLinks, { redact: true, skipFields: recording.skipFields });
};
/** The CSRF recording as the panel saves it, with choices. */
const saved = (more = {}, options = {}) => toHar({ ...fromHar(readFileSync(CSRF, 'utf8')), ...more }, { version: '0.1.0', ...options }).text;

// ---------- generate ----------

for (const fixture of readdirSync(FIXTURES)) {
  test(`generate prints the script of ${fixture} in each format, Playwright by default`, async () => {
    const file = join(FIXTURES, fixture);
    for (const [args, format] of [[[], 'playwright'], ...Object.keys(GENERATORS).map((name) => [['--format', name], name])]) {
      const { code, stdout, stderr } = await cli(['generate', file, ...args]);

      assert.deepEqual([code, stderr], [0, ''], format);
      assert.equal(stdout, scriptOf(readFileSync(file, 'utf8'), format), format);
    }
  });
}

test('generate follows the choices in the file: the origins, the unticked links and the fields not to check', async () => {
  const all = saved();
  const [link] = chainOf(fromHar(all)).links;
  const text = saved({ origins: ['http://localhost:3000'], untickedLinks: [link.key], skipFields: ['data.assetIds'] });
  const folder = makeProject();

  const { stdout } = await cli(['generate', write(folder, 'rooms.har.json', text)], { cwd: folder });

  assert.equal(stdout, scriptOf(text, 'playwright'));
  assert.notEqual(stdout, scriptOf(all, 'playwright'));
});

test('a file that holds its secrets gives scripts without them', async () => {
  const folder = makeProject();
  const file = write(folder, 'kept.har.json', saved({}, { redact: false }));
  assert.match(readFileSync(join(folder, file), 'utf8'), /demo-password/);

  for (const format of Object.keys(GENERATORS)) {
    const { code, stdout } = await cli(['generate', file, '--format', format], { cwd: folder });

    assert.equal(code, 0);
    assert.doesNotMatch(stdout, /demo-password|session_token=/);
  }
});

test('a file that starts with a byte order mark opens, as it does in the panel', async () => {
  const folder = makeProject();
  write(folder, 'a.har', `\uFEFF${saved()}`);

  assert.equal((await cli(['generate', 'a.har'], { cwd: folder })).stdout, scriptOf(saved(), 'playwright'));
});

// ---------- run ----------

test('run writes one test per file and starts the Playwright of the project with them', async () => {
  const folder = makeProject();
  const files = [write(folder, 'recordings/rooms.har.json', saved()), write(folder, 'recordings/my room (2).har', saved()), write(folder, 'other/plain.json', saved())];

  const { code, stdout, stderr } = await cli(['run', ...files, '--', '--reporter=junit', '--retries', '2'], { cwd: folder });

  assert.deepEqual([code, stderr], [0, '']);
  const started = JSON.parse(stdout);
  assert.deepEqual(started.args, ['test', '--config', join('.e2edaddy', 'playwright.config.mjs'), '--reporter=junit', '--retries', '2']);
  assert.deepEqual(readdirSync(join(folder, '.e2edaddy')).sort(), ['.gitignore', 'my-room-2.spec.ts', 'plain.spec.ts', 'playwright.config.mjs', 'rooms.spec.ts']);
  const [first, ...rest] = readFileSync(join(folder, '.e2edaddy/rooms.spec.ts'), 'utf8').split('\n');
  assert.equal(first, '// Made by "e2edaddy run" from recordings/rooms.har.json, and made again on each run.');
  assert.equal(rest.join('\n'), scriptOf(saved(), 'playwright'));
  assert.match(readFileSync(join(folder, '.e2edaddy/.gitignore'), 'utf8'), /^\*$/m);
  const { default: config } = await import(join(folder, '.e2edaddy/playwright.config.mjs'));
  assert.deepEqual(config, { testDir: '.', testMatch: ['rooms.spec.ts', 'my-room-2.spec.ts', 'plain.spec.ts'], workers: 1, outputDir: './results', use: { trace: 'off' } });
});

test('run ends with the exit code of Playwright', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());

  for (const code of [0, 1, 7]) assert.equal((await cli(['run', 'a.har.json'], { cwd: folder, env: { FAKE_EXIT: String(code) } })).code, code);
});

test('run removes the tests it made before, and nothing else in its folder', async () => {
  const folder = makeProject();
  for (const name of ['a.har.json', 'b.har.json']) write(folder, name, saved());
  await cli(['run', 'a.har.json'], { cwd: folder });
  const theirs = { 'mine.spec.ts': "import { test } from '@playwright/test';", 'copied.spec.ts': scriptOf(saved(), 'playwright'), 'notes.md': 'x', 'deep/c.spec.ts': 'y', '.gitignore': 'their own' };
  for (const [name, text] of Object.entries(theirs)) write(folder, `.e2edaddy/${name}`, text);

  const { code } = await cli(['run', 'b.har.json'], { cwd: folder });

  assert.equal(code, 0);
  assert.equal(existsSync(join(folder, '.e2edaddy/a.spec.ts')), false);
  assert.equal(existsSync(join(folder, '.e2edaddy/b.spec.ts')), true);
  for (const [name, text] of Object.entries(theirs)) assert.equal(readFileSync(join(folder, '.e2edaddy', name), 'utf8'), text, name);
});

test('run does not write over a file it did not make: it says so and starts nothing', async () => {
  for (const name of ['a.spec.ts', 'playwright.config.mjs']) {
    const folder = makeProject();
    write(folder, 'a.har.json', saved());
    write(folder, `.e2edaddy/${name}`, 'their own');

    const { code, stdout, stderr } = await cli(['run', 'a.har.json'], { cwd: folder });

    assert.deepEqual([code, stdout], [2, '']);
    assert.equal(stderr, `e2edaddy: ${join('.e2edaddy', name)} is not a file that e2edaddy made. Move it away first.\n`);
    assert.deepEqual(readdirSync(join(folder, '.e2edaddy')), [name]);
    assert.equal(readFileSync(join(folder, '.e2edaddy', name), 'utf8'), 'their own');
  }
});

test('a test made from a file that holds its secrets has none on disk', async () => {
  const folder = makeProject();
  write(folder, 'kept.har.json', saved({}, { redact: false }));
  await cli(['run', 'kept.har.json'], { cwd: folder });

  for (const name of readdirSync(join(folder, '.e2edaddy'))) assert.doesNotMatch(readFileSync(join(folder, '.e2edaddy', name), 'utf8'), /demo-password|session_token=/, name);
});

/** The process of the stand-in, once it has started. */
async function startedPid(folder) {
  const file = join(folder, 'started.txt');
  for (const deadline = Date.now() + START_MS; Date.now() < deadline; await sleep(POLL_MS)) {
    if (existsSync(file) && readFileSync(file, 'utf8') !== '') return Number(readFileSync(file, 'utf8'));
  }
  throw new Error('Playwright was not started');
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} in the middle of a run is passed on to Playwright, and no process stays behind`, { skip: process.platform === 'win32' ? 'no such signals' : false }, async () => {
    const folder = makeProject();
    write(folder, 'a.har.json', saved());
    const child = spawn(process.execPath, [CLI, 'run', 'a.har.json'], { cwd: folder, env: { ...process.env, FAKE_WAIT: '1' }, stdio: 'ignore' });
    const ended = new Promise((resolve) => child.once('exit', resolve));
    const playwright = await startedPid(folder);

    child.kill(signal);

    assert.equal(await ended, 130);
    assert.equal(readFileSync(join(folder, 'signal.txt'), 'utf8'), signal);
    assert.equal(isAlive(playwright), false);
  });
}

// ---------- wrong calls ----------

const NO_STEPS = JSON.stringify({ log: { entries: [] } });

// [what is wrong, the arguments, what the tool says]. The files are made below.
const WRONG = [
  ['no command', [], USAGE],
  ['an unknown command', ['play', 'a.har.json'], USAGE],
  ['generate without a file', ['generate'], USAGE],
  ['generate with two files', ['generate', 'a.har.json', 'b.har.json'], USAGE],
  ['run without a file', ['run'], USAGE],
  ['run with Playwright options only', ['run', '--', '--headed'], USAGE],
  ['an unknown format', ['generate', 'a.har.json', '--format', 'python'], /^e2edaddy: Unknown format "python"\. Use playwright, typescript or bash\.\n$/],
  ['a format without a value', ['generate', 'a.har.json', '--format'], /^e2edaddy: .*--format.*\n$/],
  ['a name every object has', ['generate', 'a.har.json', '--format', 'constructor'], /^e2edaddy: Unknown format "constructor"/],
  ['an unknown option', ['generate', 'a.har.json', '--fast'], /^e2edaddy: .*--fast.*\n$/],
  ['a Playwright option without "--"', ['run', 'a.har.json', '--headed'], /^e2edaddy: .*--headed.*\n$/],
  ...['generate', 'run'].flatMap((command) => [
    [`${command}: a file that is missing`, [command, 'recordings/*.har.json'], /^e2edaddy: recordings\/\*\.har\.json: There is no such file\.\n$/],
    [`${command}: a folder`, [command, 'folder'], /^e2edaddy: folder: This is a folder, not a file\.\n$/],
    [`${command}: a file that is not a HAR`, [command, 'not.har.json'], /^e2edaddy: not\.har\.json: This is not a HAR file\.\n$/],
    [`${command}: a file of a newer e2eDaddy`, [command, 'newer.har.json'], /^e2edaddy: newer\.har\.json: This file was made by a newer e2eDaddy\.\n$/],
    [`${command}: a file with no requests`, [command, 'none.har.json'], /^e2edaddy: none\.har\.json: There are no requests to replay in this file\.\n$/],
    [`${command}: a file with left-out requests only`, [command, 'left-out.har.json'], /^e2edaddy: left-out\.har\.json: There are no requests to replay in this file\.\n$/],
  ]),
  ['run: a wrong file after a good one', ['run', 'a.har.json', 'not.har.json'], /^e2edaddy: not\.har\.json: This is not a HAR file\.\n$/],
  ['run: two files of one name', ['run', 'a.har.json', 'folder/a.har.json'], /^e2edaddy: a\.har\.json and folder\/a\.har\.json would both become a\.spec\.ts\. Rename one\.\n$/],
  ['run: names that differ only in case or in signs', ['run', 'my room.har.json', 'folder/My-Room.har'], /^e2edaddy: my room\.har\.json and folder\/My-Room\.har would both become My-Room\.spec\.ts\. Rename one\.\n$/],
];

for (const [reason, args, message] of WRONG) {
  test(`${reason}: one line, code 2, and nothing is written`, async () => {
    const folder = makeProject();
    const leftOut = fromHar(readFileSync(join(FIXTURES, 'demo-action-chain.har.json'), 'utf8')).entries.filter(({ request }) => request.url.includes('_rsc'));
    const files = {
      'a.har.json': saved(), 'b.har.json': saved(), 'folder/a.har.json': saved(), 'my room.har.json': saved(), 'folder/My-Room.har': saved(), 'not.har.json': 'hello',
      'newer.har.json': '{"log":{"entries":[],"_e2eDaddy":{"version":2}}}', 'none.har.json': NO_STEPS, 'left-out.har.json': JSON.stringify({ log: { entries: leftOut } }),
    };
    for (const [name, text] of Object.entries(files)) write(folder, name, text);

    const { code, stdout, stderr } = await cli(args, { cwd: folder });

    assert.deepEqual([code, stdout], [2, ''], stderr);
    assert.match(stderr, message);
    assert.equal(existsSync(join(folder, '.e2edaddy')), false);
  });
}

test('run in a folder without @playwright/test: one line, code 2, and nothing is written', async () => {
  const folder = makeProject({ hasPlaywright: false });
  write(folder, 'a.har.json', saved());

  const { code, stdout, stderr } = await cli(['run', 'a.har.json'], { cwd: folder });

  assert.deepEqual([code, stdout], [2, '']);
  assert.equal(stderr, 'e2edaddy: @playwright/test is not installed here. Run: npm install -D @playwright/test\n');
  assert.equal(existsSync(join(folder, '.e2edaddy')), false);
});

// ---------- the packed file ----------

const npm = (args, cwd) => new Promise((resolve, reject) => {
  execFile('npm', args, { cwd, shell: process.platform === 'win32' }, (error, stdout, stderr) => (error ? reject(new Error(`npm ${args.join(' ')}: ${stderr}`)) : resolve(stdout)));
});

test('the packed file installs without a network or an account, works, and holds the engine of the panel', async () => {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  const [{ filename, files }] = [JSON.parse(await npm(['pack', '--json', '--pack-destination', folder], ROOT))].flat();
  writeFileSync(join(folder, 'package.json'), '{"private":true}');

  await npm(['install', '-D', '--offline', '--no-audit', '--no-fund', `./${filename}`], folder);
  const printed = await npm(['exec', '--offline', '--', 'e2edaddy', 'generate', CSRF], folder);

  assert.equal(printed, scriptOf(readFileSync(CSRF, 'utf8'), 'playwright'));
  const lib = readdirSync(join(ROOT, 'extension/lib')).sort();
  const installed = join(folder, 'node_modules/e2edaddy');
  assert.deepEqual(readdirSync(join(installed, 'extension/lib')).sort(), lib);
  for (const name of lib) assert.equal(readFileSync(join(installed, 'extension/lib', name), 'utf8'), readFileSync(join(ROOT, 'extension/lib', name), 'utf8'), name);
  assert.deepEqual(files.map(({ path }) => path).filter((path) => !path.startsWith('extension/lib/')).sort(), ['LICENSE', 'README.md', 'cli/e2edaddy.js', 'package.json']);
});

test('the tool cannot be published by accident, and has the version of the extension', () => {
  const read = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
  const { name, private: isPrivate, version, dependencies, devDependencies } = read('package.json');

  assert.deepEqual([name, isPrivate, dependencies, devDependencies], ['e2edaddy', true, undefined, undefined]);
  assert.equal(version, read('extension/manifest.json').version);
});
