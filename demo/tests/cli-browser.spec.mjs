// `qadaddy run --browser` with the real Playwright: clicks are recorded on the demo site in a real Chromium, saved as the
// panel saves them, and run from the command line as a CI job runs them. What the tool says about wrong calls is in
// cli/test/cli.test.js, and what the test itself does in browser.spec.mjs. Run alone:
//   node --test tests/cli-browser.spec.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import * as clicksPage from './clicks-page.mjs';
import { executablePath, serveExtension, skip } from './panel-page.mjs';
import { filesUnder, listen } from './proxy.mjs';
import { build, start } from './site.mjs';

const { PASSWORD, create, signIn, until } = clicksPage;
const CLI = fileURLToPath(new URL('../../dist/cli/qadaddy.js', import.meta.url));
const NODE_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url));
const { PASSWORD: ignored, EMAIL: ignoredEmail, BASE_URL: ignoredBase, ROOM_ID: ignoredRoom, CI: ignoredCi, ...cleanEnv } = process.env;

const startSite = (name) => start(join(dir, `${name}.db`), { AUTH_RATE_LIMIT: 'off' });

let dir;
let app;
let extension;
let browser;

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-cli-browser-'));
  if (!process.env.SKIP_BUILD) build();
  [app, extension, browser] = await Promise.all([startSite('first'), serveExtension(), chromium.launch({ executablePath })]);
});

after(async () => {
  await browser?.close();
  await Promise.all([app?.stop(), extension?.stop()]);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** What the panel saves of `use` on the demo site, which begins at the sign-in. */
async function record(site, use) {
  let text;
  await clicksPage.withPage({ browser, extension }, `${site.base}/sign-in`, async ({ page, panel, begin, toggle, save }) => {
    await begin();
    await signIn(page);
    await use(page);
    await sleep(500); // the last calls reach the panel
    await toggle();
    await until(() => panel.locator('#save').isEnabled(), 'the last click');
    text = await save();
  });
  return text;
}

const cardOf = (page, name) => page.locator('li.card', { hasText: name });
async function addTo(page, name) {
  await cardOf(page, name).getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByText(`Added to ${name}`).waitFor();
}
const newRoom = async (page) => {
  await create(page, 'Lobby clock', 'Create asset');
  await create(page, 'Boardroom', 'Create room');
  await addTo(page, 'Boardroom');
};

/** Makes a room and a clock on the site without recording it. Returns the id of the room. */
async function makeRoom(site, name) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${site.base}/sign-in`);
    await signIn(page);
    await create(page, 'Wall clock', 'Create asset');
    await create(page, name, 'Create room');
    return (await page.evaluate(async () => (await fetch('/api/rooms')).json())).data.find((room) => room.name === name).id;
  } finally {
    await context.close();
  }
}

/** A project with Playwright and `recordings`, { name: text }. */
function makeProject(recordings) {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, join(folder, 'node_modules'));
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  for (const [name, text] of Object.entries(recordings)) writeFileSync(join(folder, `${name}.har.json`), text);
  return folder;
}

/** Starts the tool in `folder`. `ended` gives its exit code and what it printed. */
function startRun(folder, args, env) {
  const child = spawn(process.execPath, [CLI, 'run', '--browser', ...args], { cwd: folder, env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: 'never', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { printed += chunk; });
  return { child, ended: new Promise((resolve) => child.once('close', (code) => resolve({ code, printed }))) };
}
const runTool = (folder, args, env) => startRun(folder, args, env).ended;
const writtenIn = (folder) => ['.qadaddy', 'playwright-report'].map((name) => join(folder, name)).filter(existsSync).flatMap(filesUnder).map((file) => readFileSync(file, 'latin1')).join('\n');

test('two recordings run twice in a browser with only PASSWORD and BASE_URL set, and the password is in no output, report or file', { skip }, async () => {
  const folder = makeProject({ rooms: await record(app, newRoom), clocks: await record(app, (page) => create(page, 'Door clock', 'Create asset')) });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { code, printed } = await runTool(folder, ['rooms.har.json', 'clocks.har.json', '--', '--reporter=list,html'], { PASSWORD, BASE_URL: app.base });

    assert.equal(code, 0, printed);
    assert.match(printed, /2 passed/);
    const written = writtenIn(folder);
    assert.match(written, /<!DOCTYPE html>/i, 'the HTML report is there');
    assert.ok(!(printed + written + reportOf(folder)).includes(PASSWORD));
  }
});

/** The data of the HTML report as text: it is a ZIP file in the page. */
function reportOf(folder) {
  const [, zip] = /data:application\/zip;base64,([^"<]+)/.exec(readFileSync(join(folder, 'playwright-report/index.html'), 'utf8'));
  writeFileSync(join(folder, 'report.zip'), Buffer.from(zip, 'base64'));
  const text = execFileSync('unzip', ['-p', 'report.zip'], { cwd: folder, encoding: 'utf8' });
  assert.match(text, /Sign in/, 'the steps are in it');
  return text;
}

test('a wrong password ends with code 1 at the click, with the answer of the server, and is neither printed nor written', { skip }, async () => {
  const folder = makeProject({ clocks: await record(app, (page) => create(page, 'Door clock', 'Create asset')) });

  const { code, printed } = await runTool(folder, ['clocks.har.json', '--', '--reporter=list,html'], { PASSWORD: 'wrong-password', BASE_URL: app.base });

  assert.equal(code, 1, printed);
  assert.match(printed, /clocks\.spec\.ts.*› Click "Sign in"|clocks\.spec\.ts.*› Type the value of PASSWORD/);
  assert.match(printed, /The server answered 401/);
  assert.ok(!(printed + writtenIn(folder) + reportOf(folder)).includes('wrong-password'));
});

test('a room that was there before: on another database its id is set from the environment, and without that the run says why it fails', { skip }, async () => {
  await makeRoom(app, 'Old room');
  const folder = makeProject({ old: await record(app, (page) => addTo(page, 'Old room')) });
  const other = await startSite('second');
  try {
    const id = await makeRoom(other, 'Another room');

    const same = await runTool(folder, ['old.har.json'], { PASSWORD, BASE_URL: app.base });
    const set = await runTool(folder, ['old.har.json'], { PASSWORD, BASE_URL: other.base, ROOM_ID: id });
    const missed = await runTool(folder, ['old.har.json'], { PASSWORD, BASE_URL: other.base });

    assert.equal(same.code, 0, same.printed);
    assert.equal(set.code, 0, set.printed);
    assert.equal(missed.code, 1, missed.printed);
    assert.match(missed.printed, /› Click "Add"/);
    assert.match(missed.printed, /no row with the id of this record in ROOM_ID\. Is this another database\? Then set ROOM_ID/);
  } finally {
    await other.stop();
  }
});

/** The running processes as { pid: parent pid }. */
const processes = () => Object.fromEntries(execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/)));
function startedBy(pid, all = processes()) {
  const children = Object.keys(all).filter((child) => all[child] === String(pid));
  return children.flatMap((child) => [child, ...startedBy(child, all)]);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} in the middle of a run ends Playwright, its worker and the browser`, { skip: skip || (process.platform === 'win32' ? 'needs ps' : false) }, async () => {
    const folder = makeProject({ clocks: await record(app, (page) => create(page, 'Door clock', 'Create asset')) });
    const silent = await listen(() => {}); // never answers, so the run hangs at the first page
    try {
      const { child, ended } = startRun(folder, ['clocks.har.json'], { PASSWORD, BASE_URL: silent.base });
      await until(() => silent.received.length > 0, 'the browser asks for the page');
      const started = startedBy(child.pid);
      assert.ok(started.length >= 4, 'Playwright, its worker and the processes of the browser run');

      child.kill(signal);
      const { code, printed } = await ended;

      assert.ok(code >= 128, `${code} ${printed}`);
      const areGone = () => started.every((pid) => processes()[pid] === undefined);
      await until(areGone, 'the end of all of them');
      assert.ok(!(printed + writtenIn(folder)).includes(PASSWORD));
    } finally {
      await silent.stop();
    }
  });
}
