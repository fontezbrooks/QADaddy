// Pure: the clean-up of the TypeScript script and of the Playwright test, as lines. codegen.ts and playwright.ts write the calls
// themselves, and clean-up-plan.ts says what they need.

import { UNSURE } from "./clean-up-plan.ts";
import type { CleanUpPlan, PlannedCleanUp } from "./clean-up-plan.ts";
import { optionalAccess } from "./plan.ts";
import type { KeptValue } from "./types.ts";

/** A call of the clean-up, and the code that sends it and adds to `left` what it could not delete. */
export interface CodeCall {
  planned: PlannedCleanUp;
  lines: string[];
}

/** The expression with a kept value. */
export const keptAccess = ({ name }: Pick<KeptValue, "name">): string =>
  `kept[${JSON.stringify(name)}]`;

/** What is kept before the first answer. An id is not there, so that its call is skipped when no step made the record. */
const startValues = ({ kept }: CleanUpPlan): string => {
  const others = kept.filter(({ isMade }) => !isMade);
  return others.length === 0
    ? "{}"
    : `{ ${others.map(({ name }) => `${JSON.stringify(name)}: ''`).join(", ")} }`;
};

/** A call that is sent only with all its ids. Without them it is skipped, or told when the site answered the step that makes the record. */
const callLines = ({ planned, lines }: CodeCall): string[] => {
  const { number, title, id, needs } = planned;
  const unsure = `Not deleted: step ${number}, ${title}: ${UNSURE}.`;
  return [
    `if (${needs.map(keptAccess).join(" && ")}) {`,
    ...lines.map((line) => `  ${line}`),
    `} else if (${keptAccess(id)} !== undefined) {`,
    `  left.push(${JSON.stringify(unsure)});`,
    "}",
  ];
};

const indented = (lines: string[], by: string): string[] =>
  lines.map((line) => (line === "" ? "" : `${by}${line}`));

// What cannot stand in an address: nothing, one or two dots, a control character, or half of a character.
const UNUSABLE = String.raw`/^\.{0,2}$|[\p{Cc}\p{Cs}\uFFFD]/u`;
const madeId = (unusable: string): string[] => [
  "// A value that the clean-up may send: a text or a whole number that can stand in an address. Anything else is '', and then nothing is deleted.",
  "function usable(value: unknown): string | number {",
  `  const isText = typeof value === 'string' && !${unusable}.test(value);`,
  "  const isNumber = typeof value === 'number' && Number.isSafeInteger(value) && value > 0;",
  "  return isText || isNumber ? value : '';",
  "}",
  "",
  `// An id says that this run made its record only when it comes from a "201 Created".`,
  "function madeId(status: number, id: unknown): string | number {",
  "  return status === 201 ? usable(id) : '';",
  "}",
  "",
];
const NEWER = [
  "// The newest value wins, and an answer without one changes nothing.",
  "function newer(value: unknown, before: unknown): unknown {",
  "  return usable(value) === '' ? before : value;",
  "}",
  "",
];
/** The argument with which a clean-up call keeps what the next ones need from its answer, such as a new token, or no argument. */
export const keepAnswer = (
  cleaning: CleanUpPlan,
  { number }: PlannedCleanUp
): string[] => {
  const lines = cleaning
    .keptAt(number - 1)
    .map(
      ({ value, path }) =>
        `${keptAccess(value)} = newer(answer${optionalAccess(path)}, ${keptAccess(value)});`
    );
  return lines.length === 0 ? [] : [`(answer) => { ${lines.join(" ")} }`];
};
const hasOthers = ({ kept }: CleanUpPlan): boolean =>
  kept.some(({ isMade }) => !isMade);

// ---------- the TypeScript script and the load test ----------

/** The functions that say which values of an answer the clean-up may send. `unusable` is the rule for a text that it may not. */
export const keptHelpers = (
  cleaning: CleanUpPlan,
  unusable = UNUSABLE
): string[] => [...madeId(unusable), ...(hasOthers(cleaning) ? NEWER : [])];
/** The functions that the clean-up of the TypeScript script needs. */
export const scriptHelpers = (cleaning: CleanUpPlan): string[] => [
  ...keptHelpers(cleaning),
  "// Sends one call of the clean-up, and returns what it could not delete. The answer of the server is not told: it can hold a secret.",
  "async function remove(what: string, url: string, headers: Record<string, string>, body?: unknown, keep: (answer: any) => void = () => {}): Promise<string[]> {",
  "  const seen = { status: 0 };",
  "  const answer = await call('DELETE', url, headers, body, seen).catch(() => null);",
  "  const isDeleted = seen.status >= 200 && seen.status < 300;",
  "  if (isDeleted) keep(answer);",
  `  return isDeleted ? [] : [\`Not deleted: \${what}, got \${seen.status || 'no answer'}.\`];`,
  "}",
  "",
];

/** The lines after the step `name` that keep what the clean-up needs from its answer. */
export const scriptKeeps = (
  cleaning: CleanUpPlan,
  index: number,
  name: string
): string[] =>
  cleaning.keptAt(index).map(({ value, path }) => {
    const answered = `${name}${optionalAccess(path)}`;
    return value.isMade
      ? `  ${keptAccess(value)} = madeId(seen.status, ${answered});`
      : `  ${keptAccess(value)} = newer(${answered}, ${keptAccess(value)});`;
  });

/** The steps and the line that returns their results, if any, with the clean-up behind them. Both are lines of a function body. */
export const scriptBody = (
  cleaning: CleanUpPlan,
  calls: CodeCall[],
  { steps, result }: { steps: string[]; result?: string }
): string[] => [
  "  // What the clean-up sends, as the answers of this run gave it.",
  `  const kept: Record<string, any> = ${startValues(cleaning)};`,
  "  const seen = { status: 0 };",
  "  let hasPassed = false;",
  "  try {",
  ...indented(steps, "  "),
  "    hasPassed = true;",
  ...(result === undefined ? [] : [`  ${result}`]),
  "  } finally {",
  "    // The clean-up. A call that fails does not stop the next one.",
  "    const left: string[] = [];",
  ...indented(calls.flatMap(callLines), "    "),
  "    // A failure of the chain stays the one that is thrown.",
  String.raw`    if (left.length > 0 && hasPassed) throw new Error(left.join('\n'));`,
  String.raw`    if (left.length > 0) console.error(left.join('\n'));`,
  "  }",
];

// ---------- the Playwright test ----------

// Playwright waits 30 seconds for an answer. So long can a call need that was under way when the test ended, and so long each call of the clean-up.
const ANSWER_S = 30;
const SPARE_S = 5;
/** The option with which a call of the clean-up is sent. */
export const ANSWER_LIMIT = `timeout: ${ANSWER_S}_000`;

/** What stands in front of the test. */
export const testHook = ({ calls }: CleanUpPlan): string[] => {
  const limit = ANSWER_S * (calls.length + 1) + SPARE_S;
  return [
    "// Deletes what the test made. The test sets it, and it runs also when a step failed or the time of the test was over.",
    "let cleanUp = async (): Promise<void> => {};",
    "test.afterEach('Clean-up', async () => {",
    `  test.setTimeout(test.info().timeout && Math.max(test.info().timeout, ${limit}_000));`,
    "  const run = cleanUp;",
    "  cleanUp = async () => {};",
    "  await run();",
    "});",
    "",
  ];
};

/** What stands in the test in front of its steps. */
export const testStart = (): string[] => [
  "  // What the clean-up sends, as the answers of this run give it.",
  "  const found: Record<string, Promise<unknown>> = {};",
  "  let isOver = false;",
  "  cleanUp = deleteWhatThisRunMade;",
  "",
];

/** The first line of each step. Playwright does not stop the body of a test whose time is over, and then a step would make a record after the clean-up. */
export const OVER =
  "if (isOver) throw new Error('The test is over, so this step is not sent.');";

/** The lines behind a call that is sent as `sent`. They keep what the clean-up needs from its answer, also when nobody waits for it any more. */
export const testKeeps = (cleaning: CleanUpPlan, index: number): string[] =>
  cleaning.keptAt(index).map(({ value, path }) => {
    const place = `found[${JSON.stringify(value.name)}]`;
    const read = `(body) => body${optionalAccess(path)}`;
    return value.isMade
      ? `${place} = keepId(sent, ${read});`
      : `${place} = keepValue(sent, ${read}, ${place});`;
  });

/** What stands in the test behind its steps. */
export const testEnd = (cleaning: CleanUpPlan, calls: CodeCall[]): string[] => [
  "",
  "  // The clean-up. A call that fails does not stop the next one.",
  "  async function deleteWhatThisRunMade(): Promise<void> {",
  "    isOver = true;",
  `    const kept: Record<string, any> = ${startValues(cleaning)};`,
  "    for (const [name, value] of Object.entries(found)) kept[name] = await value;",
  "    const left: string[] = [];",
  ...indented(calls.flatMap(callLines), "    "),
  String.raw`    if (left.length > 0) throw new Error(left.join('\n'));`,
  "  }",
];

/** The functions that the clean-up of the test needs. */
export const testHelpers = (cleaning: CleanUpPlan): string[] => [
  ...madeId(UNUSABLE),
  "// The id in an answer. undefined when the site refused the call or gave no answer.",
  "async function keepId(sent: Promise<APIResponse>, read: (body: any) => unknown): Promise<unknown> {",
  "  const response = await sent.catch(() => null);",
  "  if (!response?.ok()) return undefined;",
  "  return madeId(response.status(), await response.json().then(read).catch(() => undefined));",
  "}",
  "",
  ...(hasOthers(cleaning)
    ? [
        ...NEWER,
        "async function keepValue(sent: Promise<APIResponse>, read: (body: any) => unknown, before: Promise<unknown> | undefined): Promise<unknown> {",
        "  const response = await sent.catch(() => null);",
        "  const value = response?.ok() ? await response.json().then(read).catch(() => undefined) : undefined;",
        "  return newer(value, (await before) ?? '');",
        "}",
        "",
      ]
    : []),
  "// Sends one call of the clean-up as a step, and returns what it could not delete. The answer of the server is not told: it can hold a secret.",
  "async function remove(title: string, what: string, recorded: number, send: () => Promise<APIResponse>, keep: (answer: any) => void = () => {}): Promise<string[]> {",
  "  let failure = '';",
  "  const step = test.step(title, async () => {",
  "    const response = await send().catch(() => null);",
  "    const got = response?.status() ?? 'no answer';",
  `    failure = \`\${response?.ok() ? 'Not as recorded' : 'Not deleted'}: \${what}, got \${got}.\`;`,
  "    if (response?.ok()) keep(await response.json().catch(() => null));",
  "    expect(got, what).toBe(recorded);",
  "  });",
  "  return step.then(() => [], () => [failure]);",
  "}",
  "",
];
