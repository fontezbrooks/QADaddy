// What the runs of the Playwright test share.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ranOf } from "./reading.ts";

/** A Playwright project with the test in it, and the command that the panel shows for it. */
export interface Project {
  folder: string;
  command: string;
  text: string;
}
export type Values = Record<string, string>;

export const run = promisify(execFile);
export const NODE_MODULES = fileURLToPath(
  new URL("../node_modules", import.meta.url)
);
// A project as `npm init playwright` makes it: a test folder, and an address of its own that the test must not use.
export const CONFIG = `import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests', timeout: 5_000, use: { baseURL: 'http://127.0.0.1:1' } });
`;
// Nothing of the caller's shell may stand in for a value the test should find itself.
const {
  QADADDY_COOKIE: ignoredCookie,
  QADADDY_EMAIL: ignoredEmail,
  QADADDY_PASSWORD: ignoredPassword,
  QADADDY_X_API_KEY: ignoredKey,
  QADADDY_X_CSRF_TOKEN: ignoredToken,
  ...cleanEnv
} = process.env;

/** Starts the test with its own run command, with `values` typed in place of each '...'. */
export const play = async (
  { folder, command }: Pick<Project, "folder" | "command">,
  values: Values,
  base: NodeJS.ProcessEnv,
  args = ""
): Promise<{ code: unknown; printed: string }> => {
  const typed = Object.entries(values).reduce((line, [name, value]) => {
    assert.ok(
      line.includes(`${name}='...'`),
      `the command has a place for ${name}`
    );
    return line.replace(`${name}='...'`, () => `${name}='${value}'`);
  }, command);
  const env = { ...cleanEnv, ...base, PLAYWRIGHT_HTML_OPEN: "never" };
  const result = await ranOf(
    run("sh", ["-c", `${typed} ${args}`], { cwd: folder, env })
  );
  return { code: result.code, printed: `${result.stdout}${result.stderr}` };
};
