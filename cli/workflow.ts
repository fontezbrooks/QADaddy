// Pure: the text of the workflow for GitHub Actions that `qadaddy ci` writes. The names of the recordings and of the folder are the only
// texts in it that somebody else can choose. A path stands in a block of text, where YAML gives no sign a meaning, as one quoted word of
// the shell. The caller refuses line ends, which would end both.

import { shellQuote } from "../extension/lib/shell.ts";

/** A variable of a job: `name` is the one that the tests read, and `from` the one that a person sets on GitHub. */
export interface Variable {
  name: string;
  from: string;
}
/**
 * What one job runs, and its variables: `secrets` the tests cannot do without, and `overrides` those that a recording holds, which a secret
 * that is set on GitHub replaces.
 */
export interface Job {
  files: string[];
  addresses: Variable[];
  secrets: string[];
  overrides: string[];
}
/** `folder` is the one of the project in the repository, or "" for its root. The paths of the files start there. */
export interface Workflow {
  folder: string;
  api: Job;
  browser?: Job | undefined;
}

// The same versions as in the workflows of this repository.
const CHECKOUT =
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
const SETUP_NODE =
  "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0";
const UPLOAD =
  "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2";
const API_MINUTES = 15;
const BROWSER_MINUTES = 30;

/** When the daily run starts, in words and as GitHub reads it. At the start of an hour GitHub is late, or leaves a run out. */
export const DAILY = "each day at 05:17 UTC";
const CRON = "17 5 * * *";

/** What GitHub works out before it starts a step. */
const expression = (text: string): string => `\${{ ${text} }}`;
const EVEN_AFTER_A_FAILURE = `if: ${expression("!cancelled()")}`;

/** A path as one word of the shell. GitHub looks for its expressions in each text, also between quotes, so their sign is taken apart: '$''{{'. */
const pathWord = (file: string): string =>
  shellQuote(file.startsWith("-") ? `./${file}` : file)
    .split("${{")
    .join("$''{{");

/**
 * The command of a job. GitHub gives '' for a value that is not set, and a test would send that. So it stops when one that the tests need
 * is not set, and takes away one that only overrides, so that the test has the recorded value.
 */
const commandOf = (
  { files, addresses, secrets, overrides }: Job,
  command: string
): string[] => {
  const variables = [
    ...addresses,
    ...secrets.map((name) => ({ name, from: name })),
  ];
  return [
    ...overrides.map((name) => `[ -n "$${name}" ] || unset ${name}`),
    'missing=""',
    ...variables.map(
      ({ name, from }) => `[ -n "$${name}" ] || missing="$missing ${from}"`
    ),
    'if [ -n "$missing" ]; then',
    '  echo "::error title=Nothing was sent::Not set on GitHub:$missing. Set it under Settings, Secrets and variables, Actions: BASE_URL as a variable, the others as secrets."',
    "  exit 1",
    "fi",
    ...[command, ...files.map(pathWord)].map(
      (word, index) => `${index === 0 ? "" : "  "}${word} \\`
    ),
    "  -- --reporter=list,github,junit",
  ];
};

const indent = (lines: string[], by: number): string[] =>
  lines.map((line) => `${" ".repeat(by)}${line}`);

/** The steps of a job, from the checkout to the report. `name` is the one of the job, its JUnit file and its artifact. */
const stepsOf = (
  name: string,
  job: Job,
  command: string,
  install: string[] = []
): string[] => {
  const report = `${expression("runner.temp")}/${name}.xml`;
  return [
    `- uses: ${CHECKOUT}`,
    "  with:",
    "    persist-credentials: false",
    `- uses: ${SETUP_NODE}`,
    "  with:",
    '    node-version: "26"',
    "    package-manager-cache: false",
    "- run: npm ci",
    ...install,
    "- name: Run the recordings",
    "  run: |",
    ...indent(commandOf(job, command), 4),
    "  env:",
    ...job.addresses.map(
      ({ name: variable, from }) =>
        `    ${variable}: ${expression(`vars.${from}`)}`
    ),
    ...[...job.secrets, ...job.overrides].map(
      (secret) => `    ${secret}: ${expression(`secrets.${secret}`)}`
    ),
    `    PLAYWRIGHT_JUNIT_OUTPUT_FILE: ${report}`,
    "# The results as JUnit, also after a failure. Who can read the repository can download them.",
    `- uses: ${UPLOAD}`,
    `  ${EVEN_AFTER_A_FAILURE}`,
    "  with:",
    `    name: ${name}`,
    `    path: ${report}`,
    "    retention-days: 7",
  ];
};

export const workflowText = ({ folder, api, browser }: Workflow): string =>
  [
    '# Made by "qadaddy ci", which never writes over it. Change it as you like.',
    "name: QADaddy",
    "",
    "on:",
    "  push:",
    "  schedule:",
    `    # Runs ${DAILY}. The first number is the minute, the second the hour. GitHub can be late at the start of an hour.`,
    `    - cron: "${CRON}"`,
    "  workflow_dispatch:",
    "",
    "permissions:",
    "  contents: read",
    "",
    "# One run at a time, because two runs on one test system get in each other's way. A new run waits, and takes the place of one that",
    "# waits already. A run under way is not stopped, because its records would stay behind.",
    "concurrency:",
    "  group: qadaddy",
    "  cancel-in-progress: false",
    "",
    ...(folder === ""
      ? []
      : [
          "defaults:",
          "  run:",
          `    working-directory: ${JSON.stringify(folder)}`,
          "",
        ]),
    "jobs:",
    "  api:",
    "    name: API test",
    "    runs-on: ubuntu-latest",
    `    timeout-minutes: ${API_MINUTES}`,
    "    steps:",
    ...indent(stepsOf("api-test", api, "npx qadaddy run"), 6),
    ...(browser === undefined
      ? []
      : [
          "",
          "  browser:",
          "    name: Browser test",
          "    # After the API test, also when that one failed: both use the same test system.",
          "    needs: api",
          `    ${EVEN_AFTER_A_FAILURE}`,
          "    runs-on: ubuntu-latest",
          `    timeout-minutes: ${BROWSER_MINUTES}`,
          "    steps:",
          ...indent(
            stepsOf("browser-test", browser, "npx qadaddy run --browser", [
              "- run: npx playwright install --with-deps chromium",
            ]),
            6
          ),
        ]),
    "",
  ].join("\n");
