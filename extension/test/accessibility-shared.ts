// Runs the written browser test with stand-ins for Playwright and axe: every step of the page works, and axe gives what the test says. What
// the real ones do is in demo/tests/accessibility*.spec.ts.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { promisify } from "node:util";

import { endOf, get, listOf, parse, stringOf } from "./helpers.ts";

export const dir = mkdtempSync(path.join(tmpdir(), "qadaddy-accessibility-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// `test` runs the test at once and prints what Playwright would: the failed checks, and an error that stopped it.
const PLAYWRIGHT = `
const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const failed = [];
const check = (message) => (value) => ({
  toBe: (other) => { if (value !== other) failed.push(message); },
  not: { toBeNull: () => { if (value === null) failed.push(message); } },
});
const expect = () => { throw new Error('only expect.soft is here'); };
expect.soft = (value, message) => check(message)(value);
const any = () => new Proxy(function () {}, { get: (target, name) => (name === 'then' ? undefined : any()), apply: () => any() });
const page = new Proxy({}, { get: (target, name) => (name === 'on' ? () => page : name === 'evaluate' ? async () => {} : any()) });
const test = async (title, body) => {
  await new Promise(setImmediate); // the file is read to its end first
  let stopped = null;
  try { await body({ page }); } catch (error) { stopped = error.message; }
  writeFileSync('ended.json', JSON.stringify({ failed, stopped }));
};
test.use = () => {};
test.setTimeout = () => {};
test.afterEach = () => {};
test.info = () => ({ file: resolve(process.argv[1]) });
test.step = async (title, body) => {
  if (title.includes(process.env.FAKE_STOP ?? '\\n')) throw new Error('the step failed');
  return body();
};
module.exports = { test, expect };
`;
// scans.json holds what each scan gives, one after the other. A text is an error, and NEVER has no end.
const AXE_PLAYWRIGHT = `
const { appendFileSync, readFileSync } = require('node:fs');
const scans = JSON.parse(readFileSync('scans.json', 'utf-8'));
class AxeBuilder {
  constructor(given) { this.asked = { given: Object.keys(given) }; }
  options(options) { this.asked.options = options; return this; }
  setLegacyMode(isLegacy = true) { this.asked.isLegacy = isLegacy; return this; }
  async analyze() {
    appendFileSync('asked.jsonl', JSON.stringify(this.asked) + '\\n');
    const scan = scans.length > 1 ? scans.shift() : scans[0];
    if (scan === 'never') return new Promise(() => {});
    if (typeof scan === 'string') throw new Error(scan);
    return scan;
  }
}
module.exports = { AxeBuilder };
`;
/** A scan that never ends. */
export const NEVER = "never";
const RULES = [
  ["label", "Form elements must have labels"],
  ["button-name", "Buttons must have discernible text"],
  ["color-contrast", "Elements must meet minimum color contrast"],
];
const AXE = `module.exports = { getRules: (tags) => ${JSON.stringify(
  RULES.map(([ruleId, help]) => ({
    ruleId,
    help,
    helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${ruleId}?application=axeAPI`,
  }))
)}.filter(() => tags.includes('wcag2a')) };`;

/** A project that holds `text` as its test, with the stand-ins. */
export const projectOf = (text: string): string => {
  const folder = path.join(dir, randomUUID());
  for (const [name, code] of [
    ["@playwright/test", PLAYWRIGHT],
    ["@axe-core/playwright", AXE_PLAYWRIGHT],
    // As pnpm installs it: only the package that needs it finds it.
    ["@axe-core/playwright/node_modules/axe-core", AXE],
  ] as const) {
    const place = path.join(folder, "node_modules", name);
    mkdirSync(place, { recursive: true });
    writeFileSync(path.join(place, "package.json"), '{"main":"index.js"}');
    writeFileSync(path.join(place, "index.js"), code);
  }
  writeFileSync(path.join(folder, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(folder, "clicks.spec.ts"), text);
  return folder;
};

/** An element as axe finds it, by the paths that lead to it. */
export const at = (...ancestry: unknown[]): object => ({
  ancestry,
  html: '<input id="SECRET-HTML" value="SECRET-VALUE">',
  target: ["#SECRET-ID"],
  failureSummary: "SECRET-SUMMARY",
});
/** A problem as axe gives it. */
export const violation = (id: string, ...nodes: object[]): object => ({
  id,
  help: "SECRET-HELP",
  helpUrl: "https://elsewhere.test/SECRET-LINK",
  nodes,
});
/** What one scan of axe gives. */
export const scanOf = (violations: object[], incomplete: object[] = []) => ({
  violations,
  incomplete,
});

export interface Played {
  /** The messages of the checks that failed. */
  failed: string[];
  /** The error that stopped the test, or null. */
  stopped: unknown;
  stdout: string;
  stderr: string;
}
/** Runs the test of a project once. Each scan of axe gives the next of `scans`, and the last one again and again. */
export const play = async (
  folder: string,
  scans: unknown[],
  env: Record<string, string> = {}
): Promise<Played> => {
  writeFileSync(path.join(folder, "scans.json"), JSON.stringify(scans));
  const ended = await endOf(
    promisify(execFile)(process.execPath, ["clicks.spec.ts"], {
      cwd: folder,
      env: {
        ...process.env,
        NO_COLOR: "1",
        QADADDY_ACCEPT_PROBLEMS: "",
        ...env,
      },
    })
  );
  const stderr = stringOf(get(ended, "stderr"), "its errors");
  const file = path.join(folder, "ended.json");
  if (!existsSync(file)) {
    throw new Error(`The test did not run: ${stderr}`);
  }
  const result = parse(readFileSync(file, "utf-8"));
  rmSync(file);
  return {
    failed: listOf(get(result, "failed"), "the failed checks").map(String),
    stopped: get(result, "stopped"),
    stdout: stringOf(get(ended, "stdout"), "its output"),
    stderr,
  };
};
