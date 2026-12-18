// The command line tool as `npm run build` makes it, started as a person starts it. `run` is tried here with a stand-in for Playwright that
// says how it was started; demo/tests/cli.spec.mjs runs it with the real one against the built demo site.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { GENERATORS, browserTest, chainOf, fromHar, refusalTest, toHar } from '../../extension/lib/recording.ts';
import type { RecordedAction, Recording } from '../../extension/lib/types.ts';
import { get, harEntry, itemAt, listOf, messageOf, parse, portOf, recordOf, text, there } from '../../extension/test/helpers.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(ROOT, 'dist/cli/qadaddy.js');
const FIXTURES = join(ROOT, 'extension/test/fixtures');
const CSRF = join(FIXTURES, 'demo-csrf-chain.har.json');
const USAGE = /^Usage: qadaddy generate <file> \[--format playwright\|typescript\|bash\|browser\|refusals\], or qadaddy run \[--browser\|--refusals\] <file\.\.\.> \[-- <Playwright options>\]\n$/;
const POLL_MS = 50;
const START_MS = 5_000;

// Prints what it was started with. With FAKE_WAIT it stays until a signal comes, and writes down which one. With FAKE_KILL it is killed at once.
const FAKE_PLAYWRIGHT = `
const { writeFileSync } = require('node:fs');
console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
if (process.env.FAKE_KILL) process.kill(process.pid, process.env.FAKE_KILL);
if (process.env.FAKE_WAIT) {
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => { writeFileSync('signal.txt', name); process.exit(130); });
  setInterval(() => {}, 1000);
  writeFileSync('started.txt', String(process.pid));
}
`;

// What the tool asks of Playwright itself: to start a browser once. FAKE_LAUNCH is what goes wrong then.
const FAKE_LIBRARY = `
const { writeFileSync } = require('node:fs');
const launch = async () => {
  writeFileSync('launched.txt', 'x');
  if (process.env.FAKE_LAUNCH) throw new Error(process.env.FAKE_LAUNCH);
  return { close: async () => {} };
};
module.exports = { chromium: { launch, executablePath: () => process.env.FAKE_HEADED ?? __filename } };
`;

let dir: string;
before(() => { dir = mkdtempSync(join(tmpdir(), 'qadaddy-cli-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

/** A new folder, with the stand-in for Playwright unless `hasPlaywright` is false. */
function makeProject({ hasPlaywright = true }: { hasPlaywright?: boolean } = {}): string {
  const folder = join(dir, randomUUID());
  const fake = join(folder, 'node_modules/@playwright/test');
  mkdirSync(hasPlaywright ? fake : folder, { recursive: true });
  if (hasPlaywright) {
    writeFileSync(join(fake, 'package.json'), '{"name":"@playwright/test","version":"1.66.0","exports":{".":"./index.js","./cli":"./cli.js"}}');
    writeFileSync(join(fake, 'index.js'), FAKE_LIBRARY);
    writeFileSync(join(fake, 'cli.js'), FAKE_PLAYWRIGHT);
  }
  return folder;
}

/** Runs the tool and returns how it ended. */
/** How the tool ended: its exit code, or the error code when it could not start, and what it printed. */
interface Ended { code: number | string | null | undefined; stdout: string; stderr: string }
const cli = (args: string[], { cwd = dir, env = {} }: { cwd?: string; env?: Record<string, string | undefined> } = {}) => new Promise<Ended>((resolve) => {
  execFile(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 1e8 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});

const write = (folder: string, name: string, text: string): string => {
  mkdirSync(join(folder, name, '..'), { recursive: true });
  writeFileSync(join(folder, name), text);
  return name;
};
const isFormat = (name: string): name is keyof typeof GENERATORS => Object.hasOwn(GENERATORS, name);
const scriptOf = (text: string, format: string, again?: string): string => {
  if (!isFormat(format)) throw new TypeError(`Expected a format, got ${format}.`);
  const recording = fromHar(text);
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS[format](steps, activeLinks, { redact: true, skipFields: recording.skipFields, again });
};
/** The CSRF recording as the panel saves it, with choices. */
const saved = (more: Partial<Recording> = {}, options: { redact?: boolean } = {}): string => toHar({ ...fromHar(readFileSync(CSRF, 'utf8')), ...more }, { version: '0.1.0', ...options }).text;

/** The CSRF recording with clicks, as the panel saves it: the password is typed, then "Sign in" is pressed. */
const clicked = (more: Partial<Recording> = {}, options: { redact?: boolean } = {}): string => {
  const { entries } = fromHar(readFileSync(CSRF, 'utf8'));
  const signIn = entries.findIndex(({ request }) => request.url.includes('/sign-in'));
  const at = (seconds: number): string => new Date(Date.parse(String(itemAt(entries, signIn).startedDateTime)) - seconds * 1000).toISOString();
  const page = 'http://localhost:3000/sign-in';
  const actions: RecordedAction[] = [
    { at: at(9), page, kind: 'open' },
    { at: at(2), page, kind: 'fill', element: { tag: 'input', name: 'Password' }, field: 'password', isPassword: true, value: 'demo-password', locator: { by: 'label', name: 'Password' } },
    { at: at(0.1), page, kind: 'click', element: { tag: 'button', name: 'Sign in' }, locator: { by: 'role', role: 'button', name: 'Sign in' } },
  ];
  return saved({ actions, ...more }, options);
};
/** A recording of step 1, when the clicks had no locators yet. */
const withoutLocators = (): string => {
  const log = recordOf(get(parse(clicked()), 'log'), 'the log');
  const field = recordOf(log._QADaddy, 'the field of QADaddy');
  return JSON.stringify({ log: { ...log, _QADaddy: { ...field, actions: listOf(field.actions, 'the actions').map((action) => {
    const { locator, ...rest } = recordOf(action, 'an action');
    return rest;
  }) } } });
};
const browserTextOf = (text: string, again?: string): string => browserTest(fromHar(text), { again }).text;

// ---------- generate ----------

for (const fixture of readdirSync(FIXTURES)) {
  test(`generate prints the script of ${fixture} in each format, Playwright by default`, async () => {
    const file = join(FIXTURES, fixture);
    for (const [args, format] of [[[], 'playwright'], ...Object.keys(GENERATORS).map((name): [string[], string] => [['--format', name], name])] satisfies [string[], string][]) {
      const { code, stdout, stderr } = await cli(['generate', file, ...args]);

      assert.deepEqual([code, stderr], [0, ''], format);
      assert.equal(stdout, scriptOf(readFileSync(file, 'utf8'), format), format);
    }
  });
}

test('generate follows the choices in the file: the origins, the unticked links and the fields not to check', async () => {
  const all = saved();
  const link = itemAt(chainOf(fromHar(all)).links, 0);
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

test('generate --format browser prints the browser test that the panel shows with Redact secrets on, also for a file that holds its secrets', async () => {
  const folder = makeProject();
  for (const [name, text] of [['cleaned.har.json', clicked()], ['kept.har.json', clicked({}, { redact: false })]] satisfies [string, string][]) {
    const { code, stdout, stderr } = await cli(['generate', write(folder, name, text), '--format', 'browser'], { cwd: folder });

    assert.deepEqual([code, stderr], [0, ''], name);
    assert.equal(stdout, browserTextOf(text), name);
    assert.match(stdout, /test\('repeats the recorded clicks'/);
    assert.doesNotMatch(stdout, /demo-password|session_token=/, name);
  }
});

// ---------- run ----------

test('run writes one test per file and starts the Playwright of the project with them', async () => {
  const folder = makeProject();
  const files = [write(folder, 'recordings/rooms.har.json', saved()), write(folder, 'recordings/my room (2).har', saved()), write(folder, 'other/plain.json', saved())];

  const { code, stdout, stderr } = await cli(['run', ...files, '--', '--reporter=junit', '--retries', '2'], { cwd: folder });

  assert.deepEqual([code, stderr], [0, '']);
  const started = parse(stdout);
  assert.deepEqual(get(started, 'args'), ['test', '--config', join('.qadaddy', 'playwright.config.mjs'), '--reporter=junit', '--retries', '2']);
  assert.deepEqual(readdirSync(join(folder, '.qadaddy')).sort(), ['.gitignore', 'my-room-2.spec.ts', 'plain.spec.ts', 'playwright.config.mjs', 'rooms.spec.ts']);
  const [first, ...rest] = readFileSync(join(folder, '.qadaddy/rooms.spec.ts'), 'utf8').split('\n');
  assert.equal(first, '// Made by "qadaddy run" from recordings/rooms.har.json, and made again on each run.');
  assert.equal(rest.join('\n'), scriptOf(saved(), 'playwright', 'npx qadaddy run recordings/rooms.har.json -- --reporter=junit --retries 2'));
  assert.match(readFileSync(join(folder, '.qadaddy/.gitignore'), 'utf8'), /^\*$/m);
  const config = get(await import(join(folder, '.qadaddy/playwright.config.mjs')), 'default');
  assert.deepEqual(config, { testDir: '.', testMatch: ['rooms.spec.ts', 'my-room-2.spec.ts', 'plain.spec.ts'], workers: 1, outputDir: './results', use: { trace: 'off' } });
});

test('run ends with the exit code of Playwright', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());

  for (const code of [0, 1, 7]) assert.equal((await cli(['run', 'a.har.json'], { cwd: folder, env: { FAKE_EXIT: String(code) } })).code, code);
});

test('run ends with 128 and the number of the signal when Playwright was killed', { skip: process.platform === 'win32' ? 'no such signals' : false }, async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());

  const { code } = await cli(['run', 'a.har.json'], { cwd: folder, env: { FAKE_KILL: 'SIGKILL' } });

  assert.equal(code, 128 + 9);
});

test('run removes the tests it made before, and nothing else in its folder', async () => {
  const folder = makeProject();
  for (const name of ['a.har.json', 'b.har.json']) write(folder, name, saved());
  await cli(['run', 'a.har.json'], { cwd: folder });
  const theirs = { 'mine.spec.ts': "import { test } from '@playwright/test';", 'copied.spec.ts': scriptOf(saved(), 'playwright'), 'notes.md': 'x', 'deep/c.spec.ts': 'y', '.gitignore': 'their own' };
  for (const [name, text] of Object.entries(theirs)) write(folder, `.qadaddy/${name}`, text);

  const { code } = await cli(['run', 'b.har.json'], { cwd: folder });

  assert.equal(code, 0);
  assert.equal(existsSync(join(folder, '.qadaddy/a.spec.ts')), false);
  assert.equal(existsSync(join(folder, '.qadaddy/b.spec.ts')), true);
  for (const [name, text] of Object.entries(theirs)) assert.equal(readFileSync(join(folder, '.qadaddy', name), 'utf8'), text, name);
});

test('run does not write over a file it did not make: it says so and starts nothing', async () => {
  for (const name of ['a.spec.ts', 'playwright.config.mjs']) {
    const folder = makeProject();
    write(folder, 'a.har.json', saved());
    write(folder, `.qadaddy/${name}`, 'their own');

    const { code, stdout, stderr } = await cli(['run', 'a.har.json'], { cwd: folder });

    assert.deepEqual([code, stdout], [2, '']);
    assert.equal(stderr, `qadaddy: ${join('.qadaddy', name)} is not a file that qadaddy made. Move it away first.\n`);
    assert.deepEqual(readdirSync(join(folder, '.qadaddy')), [name]);
    assert.equal(readFileSync(join(folder, '.qadaddy', name), 'utf8'), 'their own');
  }
});

test('a test made from a file that holds its secrets has none on disk', async () => {
  const folder = makeProject();
  write(folder, 'kept.har.json', saved({}, { redact: false }));
  await cli(['run', 'kept.har.json'], { cwd: folder });

  for (const name of readdirSync(join(folder, '.qadaddy'))) assert.doesNotMatch(readFileSync(join(folder, '.qadaddy', name), 'utf8'), /demo-password|session_token=/, name);
});

/** The process of the stand-in, once it has started. */
async function startedPid(folder: string): Promise<number> {
  const file = join(folder, 'started.txt');
  for (const deadline = Date.now() + START_MS; Date.now() < deadline; await sleep(POLL_MS)) {
    if (existsSync(file) && readFileSync(file, 'utf8') !== '') return Number(readFileSync(file, 'utf8'));
  }
  throw new Error('Playwright was not started');
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] satisfies NodeJS.Signals[]) {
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

// ---------- run --browser ----------

const NO_BROWSER = "browserType.launch: Executable doesn't exist at /somewhere/chrome-headless-shell\\n║ Please run the following command ║";

test('run --browser writes one browser test per file and starts the Playwright of the project with them', async () => {
  const folder = makeProject();
  const files = [write(folder, 'recordings/rooms.har.json', clicked()), write(folder, 'recordings/more.har.json', clicked({}, { redact: false }))];
  await cli(['run', itemAt(files, 0)], { cwd: folder });

  for (const args of [['run', '--browser', ...files], ['run', ...files, '--browser']]) {
    const { code, stdout, stderr } = await cli([...args, '--', '--retries', '2'], { cwd: folder, env: { QADADDY_PASSWORD: 'x' } });

    assert.deepEqual([code, stderr], [0, '']);
    assert.deepEqual(get(parse(stdout), 'args'), ['test', '--config', join('.qadaddy', 'playwright.config.mjs'), '--retries', '2']);
    assert.deepEqual(readdirSync(join(folder, '.qadaddy')).sort(), ['.gitignore', 'more.spec.ts', 'playwright.config.mjs', 'rooms.spec.ts']);
    const [first, ...rest] = readFileSync(join(folder, '.qadaddy/rooms.spec.ts'), 'utf8').split('\n');
    assert.equal(first, '// Made by "qadaddy run" from recordings/rooms.har.json, and made again on each run.');
    assert.equal(rest.join('\n'), browserTextOf(clicked(), 'npx qadaddy run --browser recordings/rooms.har.json -- --retries 2'));
    assert.doesNotMatch(readFileSync(join(folder, '.qadaddy/more.spec.ts'), 'utf8'), /demo-password|session_token=/);
    const { default: config } = await import(`${join(folder, '.qadaddy/playwright.config.mjs')}?${randomUUID()}`);
    assert.deepEqual([config.workers, config.use], [1, { trace: 'off' }]);
  }
});

test('run --browser ends with the exit code of Playwright, and run without it needs no browser', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', clicked());

  for (const code of [0, 1, 7]) assert.equal((await cli(['run', '--browser', 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', FAKE_EXIT: String(code) } })).code, code);
  rmSync(join(folder, 'launched.txt'));
  assert.equal((await cli(['run', 'a.har.json'], { cwd: folder, env: { FAKE_LAUNCH: NO_BROWSER } })).code, 0);
  assert.equal(existsSync(join(folder, 'launched.txt')), false);
});

test('run --browser without the browser of Playwright: one line with the command that installs it, code 2, and nothing is written', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', clicked());
  for (const [args, env] of [[[], { FAKE_LAUNCH: NO_BROWSER }], [['--', '--headed'], { FAKE_HEADED: '/not/there' }]] satisfies [string[], Record<string, string>][]) {
    const { code, stdout, stderr } = await cli(['run', '--browser', 'a.har.json', ...args], { cwd: folder, env: { QADADDY_PASSWORD: 'x', ...env } });

    assert.deepEqual([code, stdout], [2, '']);
    assert.equal(stderr, 'qadaddy: The browser of Playwright is not installed. Run: npx playwright install chromium\n');
    assert.equal(existsSync(join(folder, '.qadaddy')), false);
  }
});

test('a browser that does not start for another reason, or another browser, is left to Playwright, which says what is wrong', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', clicked());
  assert.equal((await cli(['run', '--browser', 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', FAKE_LAUNCH: 'Host system is missing dependencies' } })).code, 0);
  assert.equal((await cli(['run', '--browser', 'a.har.json', '--', '--browser=firefox'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', FAKE_LAUNCH: NO_BROWSER } })).code, 0);
});

test('run --browser names a value that is not set before it starts a browser, also an empty one: code 2, and nothing is written', async () => {
  const folder = makeProject();
  for (const name of ['a.har.json', 'b.har.json']) write(folder, name, clicked());
  for (const QADADDY_PASSWORD of [undefined, '']) {
    const { code, stdout, stderr } = await cli(['run', '--browser', 'a.har.json', 'b.har.json'], { cwd: folder, env: { QADADDY_PASSWORD, PASSWORD: 'of-the-computer' } });

    assert.deepEqual([code, stdout], [2, '']);
    assert.equal(stderr, 'qadaddy: Not set in the environment: QADADDY_PASSWORD. A recorded secret is never in a test.\n');
    assert.equal(existsSync(join(folder, 'launched.txt')) || existsSync(join(folder, '.qadaddy')), false);
  }
});

// ---------- run --refusals ----------

const SECOND = { QADADDY_EMAIL_2: 'second@example.com', QADADDY_PASSWORD_2: 'y' };

test('generate --format refusals prints the refusal test of the panel, without the secrets that a file holds', async () => {
  const folder = makeProject();
  for (const text of [saved(), saved({}, { redact: false })]) {
    const { code, stdout, stderr } = await cli(['generate', write(folder, 'a.har.json', text), '--format', 'refusals'], { cwd: folder });

    assert.deepEqual([code, stderr], [0, '']);
    assert.equal(stdout, refusalTest(fromHar(text)).text);
    assert.doesNotMatch(stdout, /demo-password|session_token=/);
  }
});

const NUMBERS = 'Of 15 recorded calls 6 are tested. 6 more are exactly the same as a tested one. 1 is the sign-in. 2 cannot be replayed.';

test('run --refusals writes one refusal test per file, starts the Playwright of the project and ends with its exit code', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());
  for (const exit of [0, 1]) {
    const { code, stdout, stderr } = await cli(['run', '--refusals', 'a.har.json', '--', '--reporter=junit'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', ...SECOND, FAKE_EXIT: String(exit) } });

    assert.deepEqual([code, stderr], [exit, `qadaddy: a.har.json: ${NUMBERS}\n`]);
    assert.deepEqual(get(parse(stdout), 'args'), ['test', '--config', join('.qadaddy', 'playwright.config.mjs'), '--reporter=junit']);
    const [, ...rest] = readFileSync(join(folder, '.qadaddy/a.spec.ts'), 'utf8').split('\n');
    assert.equal(rest.join('\n'), refusalTest(fromHar(saved()), { again: 'npx qadaddy run --refusals a.har.json -- --reporter=junit' }).text);
  }
});

test('run --refusals without a second account runs the other tests and says what is not tested and which variables are missing', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());
  for (const [env, names] of [[{}, 'QADADDY_EMAIL_2 and QADADDY_PASSWORD_2'], [{ ...SECOND, QADADDY_PASSWORD_2: '' }, 'QADADDY_PASSWORD_2']] satisfies [Record<string, string>, string][]) {
    const { code, stderr } = await cli(['run', '--refusals', 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', EMAIL_2: 'of-the-computer@example.com', PASSWORD_2: 'of-the-computer', ...env } });

    assert.equal(code, 0);
    assert.equal(stderr, `qadaddy: a.har.json: ${NUMBERS}\nqadaddy: a.har.json: NOT tested as another user: 3 calls. Set ${names} to a second test account.\n`);
  }
});

test('run --refusals without a second account speaks of one call when there is one', async () => {
  const api = 'http://localhost:3000';
  const headers = { Authorization: 'Bearer token-abc123def456' };
  const entries = [
    harEntry({ method: 'POST', url: `${api}/login`, body: { email: 'sam@example.com', password: 'secret-1' }, response: { accessToken: 'token-abc123def456' }, second: 1 }),
    harEntry({ method: 'POST', url: `${api}/notes`, headers, body: { text: 'hi' }, response: { id: 'note-4f9a2c7e11' }, second: 2 }),
    harEntry({ url: `${api}/notes/note-4f9a2c7e11`, headers, second: 3 }),
  ];
  const folder = makeProject();
  write(folder, 'a.har.json', saved({ entries }));

  const { stderr } = await cli(['run', '--refusals', 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x' } });

  assert.match(stderr, /: NOT tested as another user: 1 call\. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account\.\n$/);
});

test('run --refusals says when a recording has no sign-in for a second user, and which calls are not tested', async () => {
  const folder = makeProject();
  const { entries } = fromHar(saved());
  write(folder, 'late.har.json', saved({ entries: entries.filter(({ request }) => !/sign-in/.test(request.url)) }));
  const lost = entries.filter(({ request }) => !/\/api\/rooms$/.test(request.url));
  write(folder, 'lost.har.json', saved({ entries: lost }));

  const { code, stderr } = await cli(['run', '--refusals', 'late.har.json', 'lost.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', QADADDY_COOKIE: 'x', ...SECOND } });

  assert.equal(code, 0);
  const [missing, lateNumbers, late, numbers, another, end] = stderr.split('\n');
  assert.match(there(missing, 'the first line'), /^qadaddy: late\.har\.json: The recording holds no sign-in .* cannot tell for sure which calls were sent signed in.*another address.*"Origins to keep"/);
  assert.match(there(lateNumbers, 'the second line'), /^qadaddy: late\.har\.json: Of 14 recorded calls \d+ are tested\./);
  assert.equal(late, 'qadaddy: late.har.json: NOT tested as another user: the recording has no sign-in call with an address and a password. Record again from the sign-in page.');
  assert.match(there(another, 'the fifth line'), /^qadaddy: lost\.har\.json: NOT tested as another user: no call sends the id of a record/);
  assert.match(there(numbers, 'the fourth line'), /^qadaddy: lost\.har\.json: Of 10 recorded calls \d+ are tested\./);
  assert.ok(there(numbers, 'the fourth line').endsWith(`What is not tested, and why, is at the top of ${join('.qadaddy', 'lost.spec.ts')}.`));
  assert.equal(end, '');
});

test('run --refusals starts nothing when a value is missing, when both accounts are one, or when only a second account could test something', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());
  const { calls } = refusalTest(fromHar(saved()));
  const openCalls = calls.filter(({ kind }) => kind !== 'other user').map(({ kind, call }) => `${kind}: ${call}`);
  write(folder, 'others.har.json', saved({ refusals: { statuses: {}, openCalls } }));
  const wrong: [file: string, env: Record<string, string>, message: string][] = [
    ['a.har.json', {}, 'Not set in the environment: QADADDY_PASSWORD. A recorded secret is never in a test.'],
    ['a.har.json', { QADADDY_PASSWORD: 'x', ...SECOND, QADADDY_EMAIL_2: 'Demo@example.com ' }, 'a.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.'],
    ['a.har.json', { QADADDY_PASSWORD: 'x', ...SECOND, QADADDY_EMAIL: SECOND.QADADDY_EMAIL_2 }, 'a.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.'],
    ['others.har.json', { QADADDY_PASSWORD: 'x' }, 'others.har.json: NOT tested as another user: 3 calls. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account. There is nothing else to test.'],
  ];
  for (const [file, env, message] of wrong) {
    const { code, stdout, stderr } = await cli(['run', '--refusals', file], { cwd: folder, env: { QADADDY_PASSWORD: '', ...env } });

    assert.deepEqual([code, stdout, stderr], [2, '', `qadaddy: ${message}\n`]);
    assert.equal(existsSync(join(folder, '.qadaddy')), false);
  }
});

test('run --refusals takes the recorded address for the first user when it is in no variable, whatever else the environment holds', async () => {
  const folder = makeProject();
  const entries = fromHar(saved()).entries.map((entry) => (entry.request.url.includes('/sign-in')
    ? { ...entry, request: { ...entry.request, postData: { ...entry.request.postData, text: '{"username":"demo@example.com","password":"demo-password"}' } } }
    : entry));
  write(folder, 'a.har.json', saved({ entries }));
  const run = (env: Record<string, string>) => cli(['run', '--refusals', 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', ...SECOND, ...env } });

  const [other, same] = [await run({ null: SECOND.QADADDY_EMAIL_2 }), await run({ QADADDY_EMAIL_2: 'demo@example.com' })];

  assert.deepEqual([other.code, other.stderr], [0, `qadaddy: a.har.json: ${NUMBERS}\n`]);
  assert.deepEqual([same.code, same.stderr], [2, 'qadaddy: a.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.\n']);
});

// ---------- a certificate that Node does not trust ----------

/** A server with a certificate of its own, made for this run by openssl. Nobody trusts it unless told to. */
async function ownCertificate(folder: string) {
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_request, response) => response.end('{}'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `https://localhost:${portOf(server)}`, cert, stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
}

test('a run that failed names an address whose certificate Node does not trust, and the setting that helps', async () => {
  const folder = makeProject();
  const site = await ownCertificate(folder);
  write(folder, 'a.har.json', saved());
  const run = (args: string[], env?: Record<string, string>) => cli(['run', ...args, 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', FAKE_EXIT: '1', BASE_URL: site.base, NODE_USE_SYSTEM_CA: '', NODE_EXTRA_CA_CERTS: '', NODE_OPTIONS: undefined, ...SECOND, ...env } });
  try {
    for (const args of [[], ['--refusals']]) {
      const { code, stderr } = await run(args);

      assert.equal(code, 1);
      assert.match(stderr, /qadaddy: Node does not trust the certificate of localhost:\d+, so no call got through to it\. .*(NODE_USE_SYSTEM_CA=1|NODE_OPTIONS=--use-system-ca).*NODE_EXTRA_CA_CERTS=<file>.*\.\n$/);
      assert.doesNotMatch(stderr, /REJECT_UNAUTHORIZED|ignoreHTTPSErrors/);
    }
    assert.match((await run([], { NODE_USE_SYSTEM_CA: '1' })).stderr, /The computer does not trust it either\. Set NODE_EXTRA_CA_CERTS=<file>/);

    const trusted = await run([], { NODE_EXTRA_CA_CERTS: site.cert });
    const passed = await run([], { FAKE_EXIT: '0' });
    const inBrowser = await cli(['run', '--browser', write(folder, 'b.har.json', clicked())], { cwd: folder, env: { QADADDY_PASSWORD: 'x', FAKE_EXIT: '1', BASE_URL: site.base } });
    for (const { stderr } of [trusted, passed, inBrowser]) assert.equal(stderr, '');
  } finally {
    await site.stop();
  }
});

test('a run that failed for another reason says nothing about certificates: no answer, no such host, a page without one, an address that is none', async () => {
  const folder = makeProject();
  write(folder, 'a.har.json', saved());
  for (const BASE_URL of ['https://127.0.0.1:1', 'https://no-such-host.invalid', 'http://127.0.0.1:1', 'not-an-address']) {
    const { code, stderr } = await cli(['run', 'a.har.json'], { cwd: folder, env: { QADADDY_PASSWORD: 'x', FAKE_EXIT: '1', BASE_URL } });

    assert.deepEqual([code, stderr], [1, ''], BASE_URL);
  }
});

test('the help says what each command sends, and that refusal tests belong on a test system', async () => {
  for (const word of ['--help', '-h', 'help']) {
    const { code, stdout, stderr } = await cli([word]);

    assert.deepEqual([code, stderr], [0, '']);
    assert.match(stdout.split('\n')[0] + '\n', USAGE);
    assert.match(stdout, /--refusals .*must refuse.*QADADDY_EMAIL_2 and QADADDY_PASSWORD_2.*test system only, with accounts made for testing/s);
  }
});

// ---------- wrong calls ----------

const NO_STEPS = JSON.stringify({ log: { entries: [] } });

// [what is wrong, the arguments, what the tool says]. The files are made below.
type Wrong = [reason: string, args: string[], message: RegExp];
const WRONG: Wrong[] = [
  ['no command', [], USAGE],
  ['an unknown command', ['play', 'a.har.json'], USAGE],
  ['generate without a file', ['generate'], USAGE],
  ['generate with two files', ['generate', 'a.har.json', 'b.har.json'], USAGE],
  ['run without a file', ['run'], USAGE],
  ['run with Playwright options only', ['run', '--', '--headed'], USAGE],
  ['an unknown format', ['generate', 'a.har.json', '--format', 'python'], /^qadaddy: Unknown format "python"\. Use playwright, typescript, bash, browser or refusals\.\n$/],
  ['a format without a value', ['generate', 'a.har.json', '--format'], /^qadaddy: .*--format.*\n$/],
  ['a name every object has', ['generate', 'a.har.json', '--format', 'constructor'], /^qadaddy: Unknown format "constructor"/],
  ['an unknown option', ['generate', 'a.har.json', '--fast'], /^qadaddy: .*--fast.*\n$/],
  ['a Playwright option without "--"', ['run', 'a.har.json', '--headed'], /^qadaddy: .*--headed.*\n$/],
  ['an option for Playwright before "--", with --browser', ['run', '--browser', 'clicks.har.json', '--headed'], /^qadaddy: .*--headed.*\n$/],
  ...[['generate', '--format', 'browser'], ['run', '--browser']].flatMap((command): Wrong[] => [
    [`${command.join(' ')}: a file without clicks`, [...command, 'a.har.json'], /^qadaddy: a\.har\.json: No browser test: no clicks were recorded\. Tick "Record clicks" and record again\.\n$/],
    [`${command.join(' ')}: clicks from before there were locators`, [...command, 'old.har.json'], /^qadaddy: old\.har\.json: No browser test: 2 of the 2 recorded actions have no locator, .* Record it again\.\n$/],
    [`${command.join(' ')}: a file that is not a HAR`, [...command, 'not.har.json'], /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/],
  ]),
  ...[['generate', '--format', 'refusals'], ['run', '--refusals']].flatMap((command): Wrong[] => [
    [`${command.join(' ')}: a file in which nobody is signed in`, [...command, 'open.har.json'], /^qadaddy: open\.har\.json: No refusal test: no call was sent with a session, a token or a key after a sign-in\.\n$/],
    [`${command.join(' ')}: a file with no requests`, [...command, 'none.har.json'], /^qadaddy: none\.har\.json: No requests to replay: [^\n]*\n$/],
    [`${command.join(' ')}: a file that is not a HAR`, [...command, 'not.har.json'], /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/],
  ]),
  ['run --refusals: a file without a refusal test after a good one', ['run', '--refusals', 'a.har.json', 'open.har.json'], /^qadaddy: open\.har\.json: No refusal test/],
  ['run with --browser and --refusals', ['run', '--browser', '--refusals', 'clicks.har.json'], /^qadaddy: Use --browser or --refusals, not both\.\n$/],
  ['run --browser: a file without clicks after a good one', ['run', '--browser', 'clicks.har.json', 'a.har.json'], /^qadaddy: a\.har\.json: No browser test: no clicks/],
  ['run --browser: two files of one name', ['run', '--browser', 'clicks.har.json', 'folder/clicks.har.json'], /would both become clicks\.spec\.ts/],
  ...['generate', 'run'].flatMap((command): Wrong[] => [
    [`${command}: a file that is missing`, [command, 'recordings/*.har.json'], /^qadaddy: recordings\/\*\.har\.json: There is no such file\.\n$/],
    [`${command}: a folder`, [command, 'folder'], /^qadaddy: folder: This is a folder, not a file\.\n$/],
    [`${command}: a file that is not a HAR`, [command, 'not.har.json'], /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/],
    [`${command}: a file of a newer QADaddy`, [command, 'newer.har.json'], /^qadaddy: newer\.har\.json: This file was made by a newer QADaddy\.\n$/],
    [`${command}: a file with no requests`, [command, 'none.har.json'], /^qadaddy: none\.har\.json: There are no requests to replay in this file\.\n$/],
    [`${command}: a file with left-out requests only`, [command, 'left-out.har.json'], /^qadaddy: left-out\.har\.json: There are no requests to replay in this file\.\n$/],
  ]),
  ['run: a wrong file after a good one', ['run', 'a.har.json', 'not.har.json'], /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/],
  ['run: two files of one name', ['run', 'a.har.json', 'folder/a.har.json'], /^qadaddy: a\.har\.json and folder\/a\.har\.json would both become a\.spec\.ts\. Rename one\.\n$/],
  ['run: names that differ only in case or in signs', ['run', 'my room.har.json', 'folder/My-Room.har'], /^qadaddy: my room\.har\.json and folder\/My-Room\.har would both become My-Room\.spec\.ts\. Rename one\.\n$/],
];

for (const [reason, args, message] of WRONG) {
  test(`${reason}: one line, code 2, and nothing is written`, async () => {
    const folder = makeProject();
    const leftOut = fromHar(readFileSync(join(FIXTURES, 'demo-action-chain.har.json'), 'utf8')).entries.filter(({ request }) => request.url.includes('_rsc'));
    const files: Record<string, string> = {
      'a.har.json': saved(), 'b.har.json': saved(), 'folder/a.har.json': saved(), 'my room.har.json': saved(), 'folder/My-Room.har': saved(), 'not.har.json': 'hello',
      'clicks.har.json': clicked(), 'folder/clicks.har.json': clicked(), 'old.har.json': withoutLocators(),
      'open.har.json': saved({ entries: fromHar(saved()).entries.filter(({ request }) => request.url.includes('/sign-in')) }),
      'newer.har.json': '{"log":{"entries":[],"_QADaddy":{"version":2}}}', 'none.har.json': NO_STEPS, 'left-out.har.json': JSON.stringify({ log: { entries: leftOut } }),
    };
    for (const [name, text] of Object.entries(files)) write(folder, name, text);

    const { code, stdout, stderr } = await cli(args, { cwd: folder, env: { QADADDY_PASSWORD: 'x' } });

    assert.deepEqual([code, stdout], [2, ''], stderr);
    assert.match(stderr, message);
    assert.equal(existsSync(join(folder, '.qadaddy')), false);
  });
}

test('run in a folder without @playwright/test: one line, code 2, and nothing is written', async () => {
  const folder = makeProject({ hasPlaywright: false });
  write(folder, 'a.har.json', saved());

  const { code, stdout, stderr } = await cli(['run', 'a.har.json'], { cwd: folder });

  assert.deepEqual([code, stdout], [2, '']);
  assert.equal(stderr, 'qadaddy: @playwright/test is not installed here. Run: npm install -D @playwright/test\n');
  assert.equal(existsSync(join(folder, '.qadaddy')), false);
});

// ---------- the package ----------

// Everything that becomes public with `npm publish`. A published version cannot be taken back, so a new file is added here by hand.
const LIB = ['actions', 'browser-test', 'calls', 'codegen', 'correlate', 'fields', 'har', 'playwright', 'recorder', 'recording', 'records', 'redact', 'refusal-test', 'refusals', 'timers'];
const PACKED = ['LICENSE', 'README.md', 'package.json', ...['cli/qadaddy', 'extension/lib/types', 'extension/lib/plan', 'extension/lib/headers', 'extension/lib/bash', 'extension/lib/browser-plan', 'extension/lib/browser-helpers', ...LIB.map((name) => `extension/lib/${name}`)].flatMap((path) => [`dist/${path}.js`, `dist/${path}.d.ts`])].sort();
const EMAIL_ADDRESS = /[\w.+-]+@(?!example\.com\b)[\w-]+\.[a-z]{2,}/i;
const HOME_FOLDER = /\/(Users|home)\/\w|[A-Z]:\\Users\\/;
const REPOSITORY_LINK = /github\.com\//i;

// These tests also run inside `npm publish`, which hands its own options down: with --dry-run, `npm pack` would write no file.
const npmEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));
const npm = (args: string[], cwd: string) => new Promise<string>((resolve, reject) => {
  execFile('npm', args, { cwd, env: npmEnv, shell: process.platform === 'win32' }, (error, stdout, stderr) => (error ? reject(new Error(`npm ${args.join(' ')}: ${stderr}`)) : resolve(stdout)));
});
const readJson = (file: string): unknown => parse(readFileSync(join(ROOT, file), 'utf8'));

/** The tool as it was packed and installed: the folder of the project, the folder of the package in it, and the paths of the packed files. */
interface Packed { folder: string; installed: string; paths: string[] }

// `npm test` has just built the tool. Without --ignore-scripts npm would build it again, under the tests that use it at the same time.
async function installPacked(): Promise<Packed> {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  const info = itemAt([parse(await npm(['pack', '--json', '--ignore-scripts', '--pack-destination', folder], ROOT))].flat(), 0);
  const [filename, files] = [text(get(info, 'filename'), 'the name of the packed file'), listOf(get(info, 'files'), 'the packed files')];
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  await npm(['install', '-D', '--offline', '--no-audit', '--no-fund', `./${filename}`], folder);
  return { folder, installed: join(folder, 'node_modules/qadaddy'), paths: files.map((file) => text(get(file, 'path'), 'a packed path')).sort() };
}

let packed: Promise<Packed> | undefined;
/**
 * What each test below needs: the packed tool, installed in an empty folder. It is installed once, for all of them. When that
 * fails, each test that needs it fails with the same words, so one cause is not read as several faults.
 */
async function theInstalledTool(): Promise<Packed> {
  packed ??= installPacked();
  return packed.catch((cause: unknown) => { throw new Error(`This test needs the packed tool installed in an empty folder, and that failed: ${messageOf(cause)}`); });
}

test('the packed tool installs in an empty folder without a network or an account, and prints a script there', async () => {
  const { folder } = await theInstalledTool();

  const printed = await npm(['exec', '--offline', '--', 'qadaddy', 'generate', CSRF], folder);

  assert.equal(printed, scriptOf(readFileSync(CSRF, 'utf8'), 'playwright'));
});

test('the installed package holds the engine of the panel, file by file', async () => {
  const { installed } = await theInstalledTool();
  const lib = readdirSync(join(ROOT, 'dist/extension/lib')).sort();

  assert.deepEqual(readdirSync(join(installed, 'dist/extension/lib')).sort(), lib);
  for (const name of lib) assert.equal(readFileSync(join(installed, 'dist/extension/lib', name), 'utf8'), readFileSync(join(ROOT, 'dist/extension/lib', name), 'utf8'), name);
});

test('a project can import each path that it could before the tool was built: the engine, the tool and package.json', async () => {
  const { folder, installed } = await theInstalledTool();
  const engine = LIB.map((name) => `qadaddy/extension/lib/${name}.js`);
  const code = `
    const names = await Promise.all(${JSON.stringify(engine)}.map(async (path) => Object.keys(await import(path))));
    const { default: { name } } = await import('qadaddy/package.json', { with: { type: 'json' } });
    console.log(JSON.stringify({ names, name, tool: import.meta.resolve('qadaddy/cli/qadaddy.js') }));`;

  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', code], { cwd: folder });

  const imported = parse(stdout);
  const [names, name, tool] = [get(imported, 'names'), get(imported, 'name'), text(get(imported, 'tool'), 'the path of the tool')];
  const own = await Promise.all(LIB.map(async (file) => Object.keys(await import(`../../extension/lib/${file}.${existsSync(join(ROOT, `extension/lib/${file}.ts`)) ? 'ts' : 'js'}`))));
  assert.deepEqual(names, own);
  assert.equal(name, 'qadaddy');
  assert.equal(realpathSync(fileURLToPath(tool)), realpathSync(join(installed, 'dist/cli/qadaddy.js')));
});

test('the package holds exactly the files that may become public', async () => {
  const { paths } = await theInstalledTool();

  assert.deepEqual(paths, PACKED);
});

test('no packed file has an email address, a home folder or a link to the private repository in it', async () => {
  const { installed } = await theInstalledTool();

  for (const path of PACKED) {
    const text = readFileSync(join(installed, path), 'utf8');
    for (const pattern of [EMAIL_ADDRESS, HOME_FOLDER, REPOSITORY_LINK]) assert.doesNotMatch(text, pattern, path);
  }
});

// GitHub shows .github/README.md before the one in the root. npm reads the one in the root, for the package and for its page.
test('the packed README is the one for npm, and nothing in it needs the repository', async () => {
  const { installed } = await theInstalledTool();
  const text = readFileSync(join(installed, 'README.md'), 'utf8');

  assert.match(text, /^# qadaddy\n/);
  assert.match(text, /npm install -D qadaddy @playwright\/test/);
  assert.doesNotMatch(text, /\]\((?!https:|#)|<img|\bsrc=/, 'a relative link or a picture');
  assert.match(readFileSync(join(ROOT, '.github/README.md'), 'utf8'), /^<h1 align="center">\n  <img src="\.\.\/docs\/banner\.svg" alt="QADaddy"/);
});

test('package.json is ready for npm: public, without links to a private page, and the tests and the build run before a publish', () => {
  const { private: isPrivate, name, version, description, keywords, author, license, engines, scripts, dependencies, devDependencies, ...rest } = recordOf(readJson('package.json'), 'package.json');

  assert.deepEqual([name, isPrivate, author, license, engines], ['qadaddy', undefined, 'appDaddy Studios', 'MIT', { node: '>=22' }]);
  assert.ok(text(description, 'the description').length > 0 && listOf(keywords, 'the keywords').length > 0);
  assert.equal(dependencies, undefined);
  assert.deepEqual(devDependencies, { '@types/chrome': '0.3.10', '@types/node': '26.6.12', typescript: '6.0.3' });
  assert.deepEqual([get(scripts, 'prepublishOnly'), get(scripts, 'prepack')], ['npm test', 'npm run build']);
  assert.match(text(get(scripts, 'test'), 'the test script'), /^npm run typecheck && npm run build && node --test /);
  for (const field of ['repository', 'bugs', 'homepage']) assert.equal(Object.hasOwn(rest, field), false, field);
  assert.equal(version, get(readJson('extension/manifest.json'), 'version'));
});
