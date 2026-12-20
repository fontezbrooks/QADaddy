// The command line of a run, as a test and the tool show it to a person, without the value of a secret.

import { SECRET_FIELD, SECRET_HEADER } from "../extension/lib/plan.ts";
import { shellQuote } from "../extension/lib/shell.ts";

export const shellWord = (text: string): string =>
  /^[\w./-][\w./:=@%+,-]*$/u.test(text) ? text : shellQuote(text);
const isSecretName = (name: string): boolean =>
  SECRET_FIELD.test(name) || SECRET_HEADER.test(name);
const HIDDEN = "'...'";

/** The options for Playwright as the command in a test shows them, without the value of one whose name says that it is a secret. */
const shownOptions = (options: string[]): string[] =>
  options.flatMap((option, index) => {
    const before = options[index - 1] ?? "";
    // It shares out the recordings of a run, and the command has only one: each part but the first would be empty.
    if (/^--shard(?:=|$)/u.test(option) || before === "--shard") {
      return [];
    }
    if (
      /^--?[\w-]+$/u.test(before) &&
      isSecretName(before.replace(/^-+/u, ""))
    ) {
      return [HIDDEN];
    }
    const [, dashes = "", name = ""] =
      /^(?<dashes>-*)(?<name>[\w-]+)\s*[=:]/u.exec(option) ?? [];
    return [
      isSecretName(name) ? `${dashes}${name}=${HIDDEN}` : shellWord(option),
    ];
  });

// The addresses that this run was given, BASE_URL, BASE_URL_2 and so on, without their values: one can name an internal system. An empty
// one is among them, because the test does not take the recorded address for it either.
const givenAddresses = (): string[] =>
  Object.keys(process.env)
    .filter((name) => /^BASE_URL(?:_\d+)?$/u.test(name))
    .toSorted()
    .map((name) => `${name}=${HIDDEN}`);

/** The command that makes and starts the tests of these recordings again, as a person types it. `kind` is what stands before the files. */
export const commandOf = (
  files: string[],
  kind: string[],
  options: string[]
): string => {
  const shown = shownOptions(options);
  return [
    ...givenAddresses(),
    "npx qadaddy run",
    ...kind,
    ...files.map(shellWord),
    ...(shown.length === 0 ? [] : ["--", ...shown]),
  ].join(" ");
};
