// What the two spec files of the written browser test share: a Playwright project for the test, its run with the real test
// runner, and the answers of small sites.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { get, parse } from "../../extension/test/helpers.ts";
import { ranOf } from "./reading.ts";

export const run = promisify(execFile);
export const NODE_MODULES = fileURLToPath(
  new URL("../node_modules", import.meta.url)
);
const {
  QADADDY_PASSWORD: ignored,
  QADADDY_EMAIL: alsoIgnored,
  ...cleanEnv
} = process.env;
export const SPEEDS: Record<string, NodeJS.ProcessEnv> = {
  fast: {},
  slow: { SLOW_MS: "1300" },
};

// Prints each step with the words the HTML report has for it, such as: Fill "Lobby clock" getByPlaceholder('Lobby clock').
const STEPS_REPORTER = `module.exports = class { printsToStdio() { return true; } onStepBegin(test, result, step) { console.log(step.title); } onTestEnd(test, { errors }) { console.log(errors.map(({ message }) => message).join()); } };`;

/** A new Playwright project in `dir` that holds `text` as its test. */
export const projectIn = (dir: string, text: string): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(path.join(folder, "tests"), { recursive: true });
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  writeFileSync(
    path.join(folder, "playwright.config.ts"),
    "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', use: { launchOptions: { slowMo: Number(process.env.SLOW_MS ?? 0) } } });\n"
  );
  writeFileSync(path.join(folder, "steps.cjs"), STEPS_REPORTER);
  writeFileSync(path.join(folder, "tests/clicks.spec.ts"), text);
  return folder;
};

export const play = async (
  folder: string,
  env: NodeJS.ProcessEnv,
  args: string[] = []
): Promise<{ code: unknown; printed: string }> => {
  const cli = path.join(NODE_MODULES, "@playwright/test/cli.js");
  const result = await ranOf(
    run(process.execPath, [cli, "test", "clicks.spec.ts", ...args], {
      cwd: folder,
      env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: "never", ...env },
    })
  );
  return { code: result.code, printed: `${result.stdout}${result.stderr}` };
};

/** An id that tells its number. */
export const uuid = (n: number): string =>
  `${String(n).padStart(8, "0")}-1111-4222-8333-444455556666`;

/** The first test in what the JSON report printed. */
export const testIn = (printed: string): unknown =>
  get(parse(printed), "suites", 0, "specs", 0, "tests", 0);

export const html = (response: ServerResponse, body: string): ServerResponse =>
  response
    .writeHead(200, { "Content-Type": "text/html" })
    .end(`<!doctype html>${body}`);
export const json = (
  response: ServerResponse,
  body: unknown,
  status = 200
): ServerResponse =>
  response
    .writeHead(status, { "Content-Type": "application/json" })
    .end(JSON.stringify(body));
