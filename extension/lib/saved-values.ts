// Pure: the file that holds the recorded values of the secrets a script reads from the environment, and the code by which each script reads
// it. With Redact secrets on, no value is in a script, a collection or an OpenAPI draft. The browser had the session all the same, so nobody
// copies it by hand: the panel saves the values into this file, the user puts it beside the script, and the script reads it by itself. It is
// a Postman environment, which Postman, newman (-e) and Bruno also read. The values stay in JSON, read at run time: a recorded text never
// becomes code.

import type { Plan } from "./types.ts";

/** The name of the file. No leading dot: Chrome takes it away from a download. */
export const VALUES_FILE = "qadaddy.postman_environment.json";

/** Where a script that reads the file stands, and so how it finds the file beside it. */
export type Reader = "module" | "test" | "k6";

const NAME = JSON.stringify(VALUES_FILE);

/** The variables of `plan` that must have a value and the recorded one of each: the secrets a script without them asks for. */
export const savedValues = (plan: Plan): { name: string; value: string }[] =>
  plan.secrets
    .filter(({ optional }) => !optional)
    .map(({ name, value }) => ({ name, value }));

/** The text of the file for `values`, or null when there is none. */
export const valuesFile = (
  values: { name: string; value: string }[]
): string | null =>
  values.length === 0
    ? null
    : `${JSON.stringify(
        {
          name: "QADaddy recorded values",
          values: values.map(({ name, value }) => ({
            key: name,
            value,
            type: "secret",
            enabled: true,
          })),
          _postman_variable_scope: "environment",
        },
        null,
        2
      )}\n`;

/** The reader of a script that stands in a Playwright test, or null when it does not read the file. */
export const testReader = (readsValues: boolean): Reader | null =>
  readsValues ? "test" : null;

/** How a script of `reader` gets the values of the file. */
export const SAVED_FROM: Record<Reader, string> = {
  module: "await savedValues(import.meta.url)",
  test: "await savedValues(test.info().file)",
  k6: "savedValues()",
};

/** What a script says when a value is in neither the environment nor the file. */
export const missingText = `or put ${VALUES_FILE} from Save values in the panel beside this script (its recorded value was redacted)`;

// Reads the list of the file. A file that is not one of these stops the script, so that a wrong file is not taken for no file.
const VALUES_IN = [
  "function valuesIn(text: string): Record<string, string> {",
  "  const { values } = JSON.parse(text);",
  `  if (!Array.isArray(values)) throw new Error(${JSON.stringify(`${VALUES_FILE} has no list of values.`)});`,
  "  return Object.fromEntries(values.filter((one) => typeof one?.key === 'string' && typeof one?.value === 'string').map((one) => [one.key, one.value]));",
  "}",
];

const NODE_READER = [
  `// The values that QADaddy recorded, from ${VALUES_FILE} beside this script (Save values in the panel). None when it is not there.`,
  "async function savedValues(script: string): Promise<Record<string, string>> {",
  "  const { existsSync, readFileSync } = await import('node:fs');",
  "  const { pathToFileURL } = await import('node:url');",
  `  const file = new URL(${NAME}, script.startsWith('file:') ? script : pathToFileURL(script));`,
  "  return existsSync(file) ? valuesIn(readFileSync(file, 'utf8')) : {};",
  "}",
];

// k6 reads a file only with open(), and only while the script starts. It finds the file beside the script.
const K6_READER = [
  "declare function open(path: string): string;",
  `// The values that QADaddy recorded, from ${VALUES_FILE} beside this script (Save values in the panel). None when it is not there.`,
  "function savedValues(): Record<string, string> {",
  "  let text: string;",
  "  try {",
  `    text = open(${JSON.stringify(`./${VALUES_FILE}`)});`,
  "  } catch {",
  "    return {};",
  "  }",
  "  return valuesIn(text);",
  "}",
];

/** The functions that read the file, for a TypeScript script of `reader`. */
export const tsReader = (reader: Reader): string[] => [
  ...(reader === "k6" ? K6_READER : NODE_READER),
  ...VALUES_IN,
  "",
];

/** The bash function that prints the value of a name from the file beside the script, or nothing. */
export const BASH_READER = [
  `# The values that QADaddy recorded, from ${VALUES_FILE} beside this script (Save values in the panel).`,
  "saved() {",
  "  local file",
  `  file="$(dirname "$0")/${VALUES_FILE}"`,
  `  if [ -f "$file" ]; then jq -r --arg key "$1" '.values[] | select(.key == $key) | .value' "$file"; fi`,
  "}",
];
