// How a script or a test is run: its file name, the program, what it needs, and the command with the variables in front.

import type { CommandOptions, ExpiringToken, Output, Plan } from "./types.ts";

/** The lowest Node that runs a .mts file without a flag. Node 23 does so from 23.6: https://nodejs.org/api/typescript.html */
export const LOWEST_NODE = "22.18";
// .mts, not .ts: Node then reads the script as a module whatever package.json is nearby.
export const RUN: Record<
  Output,
  { file: string; where?: string; program: string; needs: string }
> = {
  typescript: {
    file: "chain.mts",
    program: "node",
    needs: `Node ${LOWEST_NODE} or newer (on Node 23: 23.6 or newer)`,
  },
  bash: {
    file: "chain.sh",
    program: "bash",
    needs: "curl 7.76 or newer and jq",
  },
  // 1.50 has test.step.skip. Playwright runs a test only from the project's test folder.
  playwright: {
    file: "chain.spec.ts",
    where: " in the test folder of your project",
    program: "npx playwright test",
    needs: "@playwright/test 1.50 or newer",
  },
  refusals: {
    file: "refusals.spec.ts",
    where: " in the test folder of your project",
    program: "npx playwright test",
    needs: "@playwright/test 1.50 or newer",
  },
  browser: {
    file: "clicks.spec.ts",
    where: " in the test folder of your project",
    program: "npx playwright test",
    needs:
      "@playwright/test 1.50 or newer and its Chromium (npx playwright install chromium)",
  },
};

// ---------- plan: the language-neutral shape every generator renders ----------

// The variables that must be set to run a script.
export const requiredNames = (plan: Plan, redact: boolean): string[] =>
  redact
    ? plan.secrets.filter(({ optional }) => !optional).map(({ name }) => name)
    : [];

// The command that runs a script. `token` (an entry of plan.expiring) is shown as the one to replace. A test that `qadaddy run` wrote is
// under no name of RUN: it is made and started `again`.
export const runCommand = (
  language: Output,
  plan: Plan,
  redact: boolean,
  token: ExpiringToken | null = null,
  { more = [], again }: CommandOptions = {}
): string => {
  const names = new Set([
    ...requiredNames(plan, redact),
    ...more,
    ...(token ? [token.name] : []),
  ]);
  const { program, file } = RUN[language];
  return `${[...names].map((name) => `${name}='${name === token?.name ? token.example : "..."}' `).join("")}${again ?? `${program} ${file}`}`;
};

export const runFile = (language: Output): string => RUN[language].file;

export const runIntro = (language: Output, again?: string): string =>
  `${again === undefined ? `Save as ${RUN[language].file}${RUN[language].where ?? ""} and run` : "Run it again"} with ${RUN[language].needs}:`;

// The comment beside a variable: when its recorded token expires.
export const expiryComment = (
  name: string,
  plan: Plan,
  comment: string
): string => {
  const token = plan.expiring.find((candidate) => candidate.name === name);
  return token
    ? ` ${comment} The recorded token expires at ${token.expires}.`
    : "";
};

export const renewal = (
  language: Output,
  plan: Plan,
  redact: boolean,
  token: ExpiringToken,
  options?: CommandOptions
): string =>
  `Copy the ${token.header} header of a new request from the browser's Network tab and run:  ${runCommand(language, plan, redact, token, options)}`;

// Whatever JavaScript or bash takes for the end of a line would end the comment, and the rest of the text would be code.
export const inComment = (text: string): string =>
  text.replaceAll(/[\n\r\u2028\u2029]+/gu, " ");
