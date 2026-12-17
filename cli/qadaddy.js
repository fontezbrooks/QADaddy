#!/usr/bin/env node
// The command line tool: reads saved recordings, prints their scripts and runs them with the Playwright of the
// current project, as API tests or in a browser. It holds arguments, files and messages only. The engine is the one of the panel, in extension/lib/.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { GENERATORS, browserTest, chainOf, fromHar } from '../extension/lib/recording.js';

const USAGE = 'Usage: qadaddy generate <file> [--format playwright|typescript|bash|browser], or qadaddy run [--browser] <file...> [-- <Playwright options>]';
const WRONG_CALL = 2; // Playwright ends with 1 when a test fails
const FOLDER = '.qadaddy';
const CONFIG = 'playwright.config.mjs';
// The first words of each file `run` writes. Only a file that starts with them is removed or written over.
const MADE = '// Made by "qadaddy run"';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const FILE_ERRORS = { ENOENT: 'There is no such file.', EISDIR: 'This is a folder, not a file.', EACCES: 'This file may not be read.' };

const FORMATS = [...Object.keys(GENERATORS), 'browser'];

// { text, needed }: the script, and the variables it cannot do without. Secrets are read from the environment, also when the
// file still holds them.
function scriptOf(recording, format) {
  if (format === 'browser') {
    const { text, run: howToRun, needed } = browserTest(recording);
    if (howToRun === null) throw new Error(text.replace('// ', '').trim());
    return { text, needed };
  }
  const { steps, activeLinks } = chainOf(recording);
  if (steps.every(({ leftOut }) => leftOut)) throw new Error('There are no requests to replay in this file.');
  return { text: GENERATORS[format](steps, activeLinks, { redact: true, skipFields: recording.skipFields }), needed: [] };
}

/** The script of the recording in a file. Throws an Error that names the file. */
function readScript(file, format) {
  try {
    // TextDecoder drops a byte order mark, as the panel does.
    return scriptOf(fromHar(new TextDecoder().decode(readFileSync(file))), format);
  } catch (error) {
    throw new Error(`${file}: ${FILE_ERRORS[error.code] ?? error.message}`);
  }
}

// ---------- generate ----------

function generate(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { format: { type: 'string', default: 'playwright' } } });
  if (positionals.length !== 1) throw new Error(USAGE);
  if (!FORMATS.includes(values.format)) throw new Error(`Unknown format "${values.format}". Use playwright, typescript, bash or browser.`);
  process.stdout.write(readScript(positionals[0], values.format).text);
}

// ---------- run ----------

/** "recordings/my room.har.json" -> "my-room.spec.ts", with no sign that has a meaning in a Playwright pattern. */
function testName(file) {
  const name = basename(file).replace(/(\.har)?\.json$|\.har$/i, '').normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|-+$/g, '');
  return `${name || 'recording'}.spec.ts`;
}

/** [{ file, name }] for the files of a run. Throws when two would become one test. A Mac does not tell "A" from "a" in a file name. */
function nameTests(files) {
  return files.map((file, index) => {
    const name = testName(file);
    const other = files.slice(0, index).find((earlier) => testName(earlier).toLowerCase() === name.toLowerCase());
    if (other !== undefined) throw new Error(`${other} and ${file} would both become ${name}. Rename one.`);
    return { file, name };
  });
}

const projectRequire = createRequire(join(process.cwd(), 'package.json'));

function findPlaywright() {
  try {
    return projectRequire.resolve('@playwright/test/cli');
  } catch {
    throw new Error('@playwright/test is not installed here. Run: npm install -D @playwright/test');
  }
}

/** Whether Playwright has no browser to start. Only a start tells for sure. What else is wrong with it, Playwright says itself. */
async function lacksBrowser(isHeaded) {
  const { chromium } = projectRequire('@playwright/test');
  if (isHeaded) return !existsSync(chromium.executablePath()); // another program than the one without a window
  try {
    await (await chromium.launch()).close();
    return false;
  } catch (error) {
    return error.message.includes("Executable doesn't exist");
  }
}

async function checkBrowser(options) {
  if (options.some((option) => /^--browser(=|$)/.test(option))) return; // another one than Chromium
  if (await lacksBrowser(options.some((option) => /^--(headed|ui|debug)\b/.test(option)))) throw new Error('The browser of Playwright is not installed. Run: npx playwright install chromium');
}

function checkVariables(tests) {
  const missing = [...new Set(tests.flatMap(({ needed }) => needed))].filter((name) => !process.env[name]); // GitHub Actions gives '' for a secret that is not set
  if (missing.length > 0) throw new Error(`Not set in the environment: ${missing.join(', ')}. A recorded secret is never in a test.`);
}

const isMadeByRun = (path) => readFileSync(path, 'utf8').startsWith(MADE);

/** Writes the tests and their config into FOLDER. `tests` are [{ file, name, text }]. Files that `run` did not make are left alone. */
function writeTests(tests) {
  const inFolder = (name) => join(FOLDER, name);
  const foreign = [CONFIG, ...tests.map(({ name }) => name)].map(inFolder).find((path) => existsSync(path) && !isMadeByRun(path));
  if (foreign) throw new Error(`${foreign} is not a file that qadaddy made. Move it away first.`);

  mkdirSync(FOLDER, { recursive: true });
  const old = readdirSync(FOLDER, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts')).map(({ name }) => inFolder(name));
  for (const path of old.filter(isMadeByRun)) rmSync(path);

  if (!existsSync(inFolder('.gitignore'))) writeFileSync(inFolder('.gitignore'), '*\n');
  for (const { file, name, text } of tests) writeFileSync(inFolder(name), `${MADE} from ${file.replace(/\s+/g, ' ')}, and made again on each run.\n${text}`);
  // The config of the project is not used: its test folder would hide these tests, and a trace would hold the password.
  // One worker, because recordings often share an account.
  const config = { testDir: '.', testMatch: tests.map(({ name }) => name), workers: 1, outputDir: './results', use: { trace: 'off' } };
  writeFileSync(inFolder(CONFIG), `${MADE}, and made again on each run.\nexport default ${JSON.stringify(config, null, 2)};\n`);
  return inFolder(CONFIG);
}

/** Starts Playwright and ends as it ends. A signal is passed on, so that no process stays behind. */
function play(playwright, config, options) {
  const child = spawn(process.execPath, [playwright, 'test', '--config', config, ...options], { stdio: 'inherit' });
  for (const signal of SIGNALS) process.on(signal, () => child.kill(signal));
  child.on('error', stop);
  child.on('exit', (code, signal) => { process.exitCode = code ?? 128 + constants.signals[signal]; });
}

async function run(args) {
  const end = args.indexOf('--');
  const [own, options] = end === -1 ? [args, []] : [args.slice(0, end), args.slice(end + 1)];
  const { values, positionals: files } = parseArgs({ args: own, allowPositionals: true, options: { browser: { type: 'boolean' } } });
  if (files.length === 0) throw new Error(USAGE);
  // All of it is checked before anything is written or started.
  const tests = nameTests(files).map((test) => ({ ...test, ...readScript(test.file, values.browser ? 'browser' : 'playwright') }));
  checkVariables(tests);
  const playwright = findPlaywright();
  if (values.browser) await checkBrowser(options);
  play(playwright, writeTests(tests), options);
}

// ---------- start ----------

/** Says in one line what is wrong. */
function stop(error) {
  console.error(error.message === USAGE ? USAGE : `qadaddy: ${error.message.split('\n')[0]}`);
  process.exitCode = WRONG_CALL;
}

const [command, ...args] = process.argv.slice(2);
try {
  if (['--help', '-h', 'help'].includes(command)) console.log(USAGE);
  else if (command === 'generate') generate(args);
  else if (command === 'run') await run(args);
  else throw new Error(USAGE);
} catch (error) {
  stop(error);
}
