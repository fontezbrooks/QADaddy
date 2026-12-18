// What the runs of the two scripts share.

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

import {
  generateBash,
  generateTypeScript,
} from "../../extension/lib/codegen.ts";
import {
  loadCsrfWriteSteps,
  responseId,
} from "../../extension/test/helpers.ts";

// Async, so the test process can go on reading the server's output while a script runs.
export const run = promisify(execFile);
export const RUNS = 2;
// The seeded user. Local test credentials, printed in the README; not a secret.
export const DEMO_USER = {
  email: "demo@example.com",
  password: "demo-password",
};
/** What the environment of a script needs when its sign-in was recorded. */
export const PASSWORD_ONLY = { QADADDY_PASSWORD: DEMO_USER.password };

const hasTool = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const missingTools = ["bash", "curl", "jq"].filter((tool) => !hasTool(tool));
export const skip =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;
export const csrfWrites = loadCsrfWriteSteps();
export const recordedIds = csrfWrites.slice(0, 2).map(responseId);

export const post = (
  base: string,
  path: string,
  body: object,
  headers: Record<string, string> = {}
): Promise<Response> =>
  fetch(`${base}/api/auth${path}`, {
    method: "POST",
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: { "Content-Type": "application/json", Origin: base, ...headers },
    body: JSON.stringify(body),
  });

// The scripts get nothing from the caller's shell that they could use in place of a value they should find themselves.
export const {
  QADADDY_COOKIE: ignoredCookie,
  QADADDY_EMAIL: ignoredEmail,
  QADADDY_PASSWORD: ignoredPassword,
  QADADDY_X_API_KEY: ignoredKey,
  QADADDY_X_CSRF_TOKEN: ignoredToken,
  ...cleanEnv
} = process.env;

// ---------- the whole chain, sign-in included ----------

export const languages = [
  ["bash", "bash", "whole.sh", generateBash, skip],
  ["TypeScript", process.execPath, "whole.mts", generateTypeScript, false],
] as const;
