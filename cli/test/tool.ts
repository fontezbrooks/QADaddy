// What the tests of the command line tool share: the paths, the recordings they give it and what it must print for them.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { Accessibility } from "../../extension/lib/browser-accessibility.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  toHar,
} from "../../extension/lib/recording.ts";
import type { RecordedAction, Recording } from "../../extension/lib/types.ts";
import { itemAt, endOf, get, stringOf } from "../../extension/test/helpers.ts";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const CLI = path.join(ROOT, "dist/cli/qadaddy.js");

/** The line that `generate` says on stderr for a recording that starts at its sign-in, in the words of the panel. */
export const signsIn = (
  file: string,
  isCleaned = true,
  call = "POST /api/auth/sign-in/email"
): string =>
  `qadaddy: ${file}: Step 1 signs in: ${call}. Each run signs in again with ${isCleaned ? "the password from QADADDY_PASSWORD" : "the recorded user name and password"}.\n`;
export const FIXTURES = path.join(ROOT, "extension/test/fixtures");
export const CSRF = path.join(FIXTURES, "demo-csrf-chain.har.json");

// Prints what it was started with, and the QADADDY_COOKIE it got. FAKE_WRITE are files that it writes, as { path: text }. With FAKE_WAIT it stays until a signal comes, and writes down which one. With FAKE_KILL it is killed at once.
const FAKE_PLAYWRIGHT = `
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
for (const [file, text] of Object.entries(JSON.parse(process.env.FAKE_WRITE ?? '{}'))) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), accept: process.env.QADADDY_ACCEPT_PROBLEMS, cookie: process.env.QADADDY_COOKIE }));
process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
if (process.env.FAKE_KILL) process.kill(process.pid, process.env.FAKE_KILL);
if (process.env.FAKE_WAIT) {
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => { writeFileSync('signal.txt', name); process.exit(130); });
  setInterval(() => {}, 1000);
  writeFileSync('started.txt', String(process.pid));
}
`;

// What the tool asks of Playwright itself: to start a browser once, and for sign-in a page that the person closes. FAKE_LAUNCH is what goes
// wrong at the start. launched.txt holds the options of the start, opened.txt the page, closed.txt that the browser was closed. The page
// closes as soon as it is opened, and the context then has the storageState FAKE_STATE. FAKE_QUIT quits the browser in place of closing the
// page, and FAKE_GOTO is what goes wrong when the page is opened. FAKE_LINK puts a link to it in the place of the session while the
// window is open.
const FAKE_LIBRARY = `
const { mkdirSync, symlinkSync, writeFileSync } = require('node:fs');
const { EventEmitter } = require('node:events');
const contextOf = (browser) => {
  const context = new EventEmitter();
  const pages = [];
  context.pages = () => [...pages];
  context.storageState = async () => JSON.parse(process.env.FAKE_STATE ?? '{"cookies":[],"origins":[]}');
  context.newPage = async () => {
    const page = new EventEmitter();
    page.goto = async (url) => {
      writeFileSync('opened.txt', url);
      if (process.env.FAKE_GOTO) throw new Error(process.env.FAKE_GOTO);
      setTimeout(() => {
        if (process.env.FAKE_QUIT) return browser.emit('disconnected');
        if (process.env.FAKE_LINK) {
          mkdirSync('.qadaddy', { recursive: true });
          symlinkSync(process.env.FAKE_LINK, '.qadaddy/session.json');
        }
        pages.splice(pages.indexOf(page), 1);
        page.emit('close', page);
      }, 10);
    };
    pages.push(page);
    context.emit('page', page);
    return page;
  };
  return context;
};
const launch = async (options) => {
  writeFileSync('launched.txt', JSON.stringify(options ?? {}));
  if (process.env.FAKE_LAUNCH) throw new Error(process.env.FAKE_LAUNCH);
  const browser = new EventEmitter();
  browser.newContext = async () => contextOf(browser);
  browser.close = async () => writeFileSync('closed.txt', 'x');
  return browser;
};
module.exports = { chromium: { launch, executablePath: () => process.env.FAKE_HEADED ?? __filename } };
`;

export const dir = mkdtempSync(path.join(tmpdir(), "qadaddy-cli-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A new folder, with the stand-in for Playwright unless `hasPlaywright` is false, and with one for axe when `hasAxe` is true. */
export const makeProject = ({
  hasPlaywright = true,
  hasAxe = false,
}: { hasPlaywright?: boolean; hasAxe?: boolean } = {}): string => {
  const folder = path.join(dir, randomUUID());
  const fake = path.join(folder, "node_modules/@playwright/test");
  mkdirSync(hasPlaywright ? fake : folder, { recursive: true });
  if (hasPlaywright) {
    writeFileSync(
      path.join(fake, "package.json"),
      '{"name":"@playwright/test","version":"1.66.0","exports":{".":"./index.js","./cli":"./cli.js"}}'
    );
    writeFileSync(path.join(fake, "index.js"), FAKE_LIBRARY);
    writeFileSync(path.join(fake, "cli.js"), FAKE_PLAYWRIGHT);
  }
  if (hasAxe) {
    const axe = path.join(folder, "node_modules/@axe-core/playwright");
    mkdirSync(axe, { recursive: true });
    writeFileSync(path.join(axe, "package.json"), '{"main":"index.js"}');
    writeFileSync(path.join(axe, "index.js"), "");
  }
  return folder;
};

/** How the tool ended: its exit code, or the error code when it could not start, and what it printed. */
interface Ended {
  code: unknown;
  stdout: string;
  stderr: string;
}
/** Runs the tool and returns how it ended. */
export const cli = async (
  args: string[],
  {
    cwd = dir,
    env = {},
  }: { cwd?: string; env?: Record<string, string | undefined> } = {}
): Promise<Ended> => {
  const ended = await endOf(
    promisify(execFile)(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, ...env },
      maxBuffer: 1e8,
    })
  );
  return {
    code: get(ended, "code"),
    stdout: stringOf(get(ended, "stdout"), "its output"),
    stderr: stringOf(get(ended, "stderr"), "its errors"),
  };
};

export const write = (folder: string, name: string, text: string): string => {
  mkdirSync(path.join(folder, name, ".."), { recursive: true });
  writeFileSync(path.join(folder, name), text);
  return name;
};
const isFormat = (name: string): name is keyof typeof GENERATORS =>
  Object.hasOwn(GENERATORS, name);
export const scriptOf = (
  text: string,
  format: string,
  again?: string
): string => {
  if (!isFormat(format)) {
    throw new TypeError(`Expected a format, got ${format}.`);
  }
  const recording = fromHar(text);
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS[format](steps, activeLinks, {
    redact: recording.isCleaned,
    skipFields: recording.skipFields,
    again,
  });
};
/** The CSRF recording as the panel saves it, with choices. */
export const saved = (
  more: Partial<Recording> = {},
  options: { redact?: boolean } = {}
): string =>
  toHar(
    { ...fromHar(readFileSync(CSRF, "utf-8")), ...more },
    { version: "0.1.0", ...options }
  ).text;

/** The CSRF recording with clicks, as the panel saves it: the password is typed, then "Sign in" is pressed. */
export const clicked = (
  more: Partial<Recording> = {},
  options: { redact?: boolean } = {}
): string => {
  const { entries } = fromHar(readFileSync(CSRF, "utf-8"));
  const signIn = entries.findIndex(({ request }) =>
    request.url.includes("/sign-in")
  );
  const at = (seconds: number): string =>
    new Date(
      Date.parse(String(itemAt(entries, signIn).startedDateTime)) -
        seconds * 1000
    ).toISOString();
  const page = "http://localhost:3000/sign-in";
  const actions: RecordedAction[] = [
    { at: at(9), page, kind: "open" },
    {
      at: at(2),
      page,
      kind: "fill",
      element: { tag: "input", name: "Password" },
      field: "password",
      isPassword: true,
      value: "demo-password",
      locator: { by: "label", name: "Password" },
    },
    {
      at: at(0.1),
      page,
      kind: "click",
      element: { tag: "button", name: "Sign in" },
      locator: { by: "role", role: "button", name: "Sign in" },
    },
  ];
  return saved({ actions, ...more }, options);
};
// The command line makes it as the panel does: with the recorded values for a file that holds them.
export const browserTextOf = (
  text: string,
  again?: string,
  isVisual = false,
  accessibility?: Accessibility
): string => {
  const recording = fromHar(text);
  return browserTest(recording, {
    redact: recording.isCleaned,
    again,
    isVisual,
    accessibility,
  }).text;
};

// ---------- run --refusals ----------

export const SECOND = {
  QADADDY_EMAIL_2: "second@example.com",
  QADADDY_PASSWORD_2: "y",
};
