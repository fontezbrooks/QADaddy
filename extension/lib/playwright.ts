// Pure: turns steps + links (from correlate.ts) into one @playwright/test API test.

import {
  ANSWER_LIMIT,
  OVER,
  keepAnswer,
  testEnd,
  testHelpers,
  testHook,
  testKeeps,
  testStart,
} from "./clean-up-code.ts";
import type { CodeCall } from "./clean-up-code.ts";
import { cleanUpIntro, planCleanUp } from "./clean-up-plan.ts";
import type { CleanUpPlan, PlannedCleanUp } from "./clean-up-plan.ts";
import {
  EMPTY,
  buildPlan,
  escapeTemplate,
  inComment,
  intro,
  jsAccess,
  label,
  nothingToReplay,
  optionalAccess,
  pathKey,
  renewal,
  runCommand,
  runIntro,
  stepRefs,
  tsBody,
  tsEnding,
  tsHeaders,
  tsMissing,
  tsNewValues,
  tsUrl,
  tsVariables,
  tsWhat,
} from "./codegen.ts";
import { expected, isObject, parseJson } from "./correlate.ts";
import { FIELD_CHANGES, responseShapes } from "./fields.ts";
import { inputsOfHelper } from "./page-inputs.ts";
import { sessionLines } from "./saved-session.ts";
import { findSignIn, refusedAdvice, refusedSignIn } from "./sign-in.ts";
import type {
  CommandOptions,
  Link,
  NeededValue,
  Output,
  Plan,
  PlannedStep,
  SentStep,
  Shape,
  Step,
  TypedValue,
} from "./types.ts";

// The methods Playwright's request context has a function for. Any other one goes through request.fetch().
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const JSON_TYPE = /^\s*application\/json\s*(?:;|$)/iu;

// Playwright quotes a text body that is sent as application/json and is not JSON. Bytes are sent as they are.
export const needsBytes = ({ headers, body }: PlannedStep): boolean =>
  body?.raw !== undefined &&
  parseJson(body.raw) === undefined &&
  headers.some(
    ({ name, value }) =>
      /^content-type$/iu.test(name) && JSON_TYPE.test(value ?? "")
  );

// Playwright gives a whole test 30 seconds. That is a second for each of 30 calls; with more of them a slow but healthy API can need longer.
const START_S = 30;
const CALL_S = 2;
const CALLS_WITHOUT_LIMIT = 30;

/** The line that gives a test time for this many calls. A longer limit of the project stays, and 0, which is none. */
export const timeLimit = (calls: number): string =>
  `test.setTimeout(test.info().timeout && Math.max(test.info().timeout, ${START_S + CALL_S * calls}_000));`;

const inWords = (numbers: number[]): string =>
  numbers.length === 1
    ? `step ${numbers[0]} sends`
    : `steps ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)} send`;

/** The values of a response that later steps send, as [{ path, senders: [step number] }]. */
export const neededValues = (index: number, plan: Plan): NeededValue[] => {
  const uses = plan.steps.flatMap((step, at) =>
    stepRefs(step)
      .filter((ref) => ref.step === index)
      .map(({ path }) => ({ path, number: at + 1 }))
  );
  const paths = new Map(uses.map(({ path }) => [pathKey(path), path]));
  return [...paths].map(([key, path]) => ({
    path,
    senders: [
      ...new Set(
        uses
          .filter((use) => pathKey(use.path) === key)
          .map(({ number }) => number)
      ),
    ],
  }));
};

/** A needed value in words. `use` says what it is needed for. */
export const neededText = (
  { path, senders }: NeededValue,
  use = inWords(senders)
): string =>
  `${jsAccess(path).replace(/^\./u, "") || "the response"}, which ${use}`;

// Not toBeTruthy(): 0 can be an id.
export const valueCheck = (value: NeededValue, use?: string): string =>
  `expect(body${optionalAccess(value.path)} ?? "", ${JSON.stringify(neededText(value, use))}).not.toBe("");`;

export const fieldCheck = (shape: Shape): string =>
  `expect(fieldChanges([body], ${JSON.stringify(shape)}, ""), "fields that changed since the recording").toEqual([]);`;

// The recorded status, an error too. But a redirect is followed, a 304 answered the browser's cache, and 0 is
// a call that got no answer: there any success will do. A page load follows no redirect, so its own is the answer.
export const statusCheck = (step: SentStep, plan: Plan): string => {
  const tokens = plan.expiring.filter(({ name }) =>
    step.headers.some(({ secret }) => secret === name)
  );
  const message = [
    ...(step.name === plan.signIn?.name ? ["refusedSignIn(response)"] : []),
    "await refusal(response)",
    ...tokens.map(
      ({ name }) => `expiredToken(response, ${JSON.stringify(name)}, ${name})`
    ),
  ].join(" + ");
  const canDiffer =
    !step.isPageLoad &&
    (step.status < 200 || (step.status >= 300 && step.status < 400));
  return canDiffer
    ? `expect(response.ok(), ${message}).toBe(true);`
    : `expect(response.status(), ${message}).toBe(${step.status});`;
};

// A page load is sent as the browser sent it: its redirect is its answer, and the browser asked for the next page itself.
const PAGE_REDIRECTS = "maxRedirects: 0";
// The options that already say what happens with a redirect.
const REDIRECTS = /^maxRedirects:|^\.\.\.ONCE$/u;

/** The line that reads the answer as `body`: JSON, or the fields of the forms of a page. */
export const bodyLine = (step: SentStep): string =>
  step.isPageLoad
    ? `const body = inputsOf(await response.text()${step.forms === undefined ? "" : `, ${JSON.stringify(step.forms)}`});`
    : "const body = await response.json().catch(() => null);";

/** Whether a step reads the answer of a page load: then the script needs inputsOf(). */
export const readsPage = (plan: Plan): boolean =>
  plan.sent.some(
    (step) =>
      step.isPageLoad && neededValues(plan.steps.indexOf(step), plan).length > 0
  );

// Every path of a GraphQL API is the same, so the operation is named.
export const title = (step: SentStep, index: number, plan: Plan): string => {
  const json = step.body?.json;
  const operation = isObject(json) ? json.operationName : undefined;
  return `${index + 1}. ${label(step, plan)}${typeof operation === "string" ? ` ${operation}` : ""}`;
};

interface CallOptions {
  client?: string | undefined;
  more?: string[] | undefined;
  headerPlan?: Plan;
}

/**
 * The call that sends a step, as lines: `request.post(url, { ... })`. `client` sends it, `more` are options of its own. The
 * headers take their linked values from `headerPlan`, which can be another user's.
 */
export const requestCall = (
  step: SentStep,
  plan: Plan,
  { client = "request", more = [], headerPlan = plan }: CallOptions = {}
): string[] => {
  const hasFunction = METHODS.has(step.method);
  const body =
    step.body === null
      ? []
      : [
          needsBytes(step)
            ? `Buffer.from(${tsBody(step.body, plan)})`
            : tsBody(step.body, plan),
        ];
  const options = [
    ...(hasFunction ? [] : [`method: ${JSON.stringify(step.method)}`]),
    ...(step.headers.length > 0
      ? [
          `headers: ${tsHeaders(step, headerPlan, (expression) => `String(${expression})`)}`,
        ]
      : []),
    ...body.map((data) => `data: ${data}`),
    ...more,
    ...(step.isPageLoad && !more.some((option) => REDIRECTS.test(option))
      ? [PAGE_REDIRECTS]
      : []),
  ];
  const call = `${client}.${hasFunction ? step.method.toLowerCase() : "fetch"}(${tsUrl(step, plan)}`;
  return options.length === 0
    ? [`${call})`]
    : [`${call}, {`, ...options.map((option) => `  ${option},`), "})"];
};

/** `lines` with `before` in front of the first one and `after` behind the last one. */
export const around = (
  before: string,
  lines: string[],
  after: string
): string[] =>
  lines.map(
    (line, index) =>
      `${index === 0 ? before : ""}${line}${index === lines.length - 1 ? after : ""}`
  );

export const requestLines = (
  step: SentStep,
  plan: Plan,
  client?: string,
  more?: string[]
): string[] =>
  around(
    "const response = await ",
    requestCall(step, plan, { client, more }),
    ".catch(reasonOnly);"
  );

/** A comment for each recorded header that cannot be sent again. */
export const notSentLines = ({ notSent }: SentStep): string[] =>
  notSent.map((line) => `// ${inComment(line)}`);

// The call, and the lines that keep its answer for the clean-up, when that needs it.
const sendLines = (step: SentStep, plan: Plan, keeps: string[]): string[] =>
  keeps.length === 0
    ? requestLines(step, plan)
    : [
        ...around("const sent = ", requestCall(step, plan), ";"),
        ...keeps,
        "const response = await sent.catch(reasonOnly);",
      ];

/** A call of the clean-up, as it stands in the test. */
export const cleanUpCall = (
  planned: PlannedCleanUp,
  plan: Plan,
  cleaning: CleanUpPlan
): CodeCall => {
  const { step, number, title: name } = planned;
  const send = requestCall(step, plan, { more: [ANSWER_LIMIT] });
  return {
    planned,
    lines: around(
      `left.push(...await remove(${JSON.stringify(`${number}. ${name}`)}, ${tsWhat(planned, plan)}, ${step.status}, () => `,
      send,
      `${keepAnswer(cleaning, planned)
        .map((keep) => `, ${keep}`)
        .join("")}));`
    ),
  };
};

// An answer that is not JSON reads as null: the error of json() quotes the answer, which can be a token.
// `shape` is the one of the recorded answer, or null when its fields are not checked.
export const testStep = (
  step: PlannedStep,
  index: number,
  plan: Plan,
  { shape, cleaning }: { shape: Shape | null; cleaning: CleanUpPlan }
): string[] => {
  if (cleaning.isMoved(index)) {
    return [];
  }
  if (step.leftOut !== undefined) {
    return [
      `  await test.step.skip(${JSON.stringify(step.leftOut)}, async () => {});`,
      "",
    ];
  }
  const needed = neededValues(index, plan);
  const lines = [
    ...notSentLines(step),
    ...(cleaning.calls.length > 0 ? [OVER] : []),
    ...sendLines(step, plan, testKeeps(cleaning, index)),
    statusCheck(step, plan),
    ...(needed.length > 0 || shape !== null ? [bodyLine(step)] : []),
    ...needed.map((value) => valueCheck(value)),
    ...(shape === null ? [] : [fieldCheck(shape)]),
    ...(needed.length > 0 ? ["return body;"] : []),
  ];
  return [
    `  ${needed.length > 0 ? `const ${step.name} = ` : ""}await test.step(${JSON.stringify(title(step, index, plan))}, async () => {`,
    ...lines.map((line) => `    ${line}`),
    "  });",
    "",
  ];
};

export const expiryHelper = (
  language: Output,
  plan: Plan,
  redact: boolean,
  options?: CommandOptions
): string[] => [
  "",
  "// Says that a token has expired when the server refused it. The token itself is not shown.",
  "function expiredToken(response: APIResponse, name: string, token: string): string {",
  "  if (![401, 403].includes(response.status())) return '';",
  "  const renewals: Record<string, string> = {",
  ...plan.expiring.map(
    (token) =>
      `    ${token.name}: ${JSON.stringify(renewal(language, plan, redact, token, options))},`
  ),
  "  };",
  "  try {",
  "    const [, claims = ''] = token.split('.');",
  "    const { exp } = JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/')));",
  "    if (typeof exp !== 'number' || exp <= 0 || exp * 1000 > Date.now()) return '';",
  `    return \`\\nThe token in \${name} expired at \${new Date(exp * 1000).toISOString().replace(/\\.\\d+/, '')}. \${renewals[name]}\`;`,
  "  } catch {",
  "    return ''; // not a token that says when it expires",
  "  }",
  "}",
];

/** The helper that says why the sign-in failed when the server refused it: the step, the status and the variable of the password, never a value. */
export const signInHelper = ({ signIn }: Plan): string[] =>
  signIn === null
    ? []
    : [
        "// Says why the sign-in failed when the server refused it. Empty when it did not.",
        "function refusedSignIn(response: { status(): number }): string {",
        "  if (![401, 403].includes(response.status())) return '';",
        `  return \`${refusedSignIn(signIn.number)} \${response.status()}. ${escapeTemplate(refusedAdvice(signIn.passwords))}\\n\`;`,
        "}",
        "",
      ];

export const REFUSAL = [
  "// What the server answered to a request it refused. Empty for a success: that answer can hold a token.",
  "async function refusal(response: APIResponse): Promise<string> {",
  `  return response.ok() ? '' : \`The server answered \${response.status()}: \${await response.text()}\`;`,
  "}",
];

export const REASON_ONLY = [
  "",
  "// When a request gets no answer, Playwright lists the headers it sent, tokens and cookies too. Only the first line, the reason, is kept.",
  "function reasonOnly(error: Error): never {",
  "  throw new Error(error.message.split('\\n')[0]);",
  "}",
  "",
];

// The fields of an answer that are named as a ticked value: they have another name in each run.
const ownNames = (typed: TypedValue[]): string[] =>
  typed.flatMap(({ value, isTicked, isFieldName }) =>
    isTicked && isFieldName ? [value] : []
  );

/** One @playwright/test test that replays the chain. With `redact` (the default) the values of secret headers, query parameters, JSON body fields and form fields are left out. `skipFields` are the paths of response fields that are not checked. `typed` are the typed values: a ticked one gets an ending that is new in each run. `cleanUp` are the indexes of the steps that run as clean-up, see clean-up.ts. `again` is the command line that made the test, when one did. `session` is the path of the session that `qadaddy sign-in` saved: a recording that sends the recorded cookie and has no sign-in starts with it. */
export const generatePlaywright = (
  steps: Step[],
  links: Link[],
  {
    redact = true,
    skipFields = [],
    typed = [],
    cleanUp = [],
    again,
    session,
  }: {
    redact?: boolean;
    skipFields?: string[];
    typed?: TypedValue[];
    cleanUp?: number[];
    again?: string | undefined;
    session?: string | undefined;
  } = {}
): string => {
  if (steps.length === 0) {
    return `// ${EMPTY}\n`;
  }
  const plan = buildPlan(steps, links, redact, typed);
  if (plan.sent.length === 0) {
    return nothingToReplay(plan, "//");
  }
  const cleaning = planCleanUp(plan, steps, links, cleanUp);
  const cleans = cleaning.calls.length > 0;
  const missing = tsMissing(plan, redact);
  const shapes = responseShapes(steps, skipFields, ownNames(typed));
  return [
    ...[...intro(plan), ...cleanUpIntro(cleaning)].map((line) => `// ${line}`),
    `// ${runIntro("playwright", again)}  ${inComment(runCommand("playwright", plan, redact, null, { again }))}`,
    "// A Playwright trace holds all this test sends and receives, secrets too, and its HTML report can hold request headers. Share neither.",
    "import { test, expect, type APIResponse } from '@playwright/test';",
    "",
    "declare const process: { env: Record<string, string | undefined> };",
    ...(plan.sent.some(needsBytes)
      ? ["declare const Buffer: { from(text: string): any };"]
      : []),
    "",
    ...sessionLines(
      findSignIn(steps, links) === null &&
        plan.bases.some(({ cookie }) => cookie !== null)
        ? session
        : undefined
    ),
    ...(cleans ? testHook(cleaning) : []),
    "test('replays the recorded chain', async ({ request }) => {",
    ...(plan.sent.length > CALLS_WITHOUT_LIMIT
      ? [`  ${timeLimit(plan.sent.length)}`]
      : []),
    ...(plan.blocked.length > 0
      ? [
          "  // The test stops here, before it sends anything.",
          `  throw new Error(${JSON.stringify(plan.blocked.join("\n"))});`,
          "",
        ]
      : []),
    ...[
      ...tsVariables(plan, redact),
      ...tsEnding(plan, "console.log"),
      ...tsNewValues(plan),
    ].map((line) => `  ${line}`),
    "",
    ...(cleans ? testStart() : []),
    ...plan.steps
      .flatMap((step, index) =>
        testStep(step, index, plan, {
          shape: expected(shapes[index], "a shape or null for each step"),
          cleaning,
        })
      )
      .slice(0, -1),
    ...(cleans
      ? testEnd(
          cleaning,
          cleaning.calls.map((planned) => cleanUpCall(planned, plan, cleaning))
        )
      : []),
    "});",
    "",
    ...missing,
    ...(cleans ? testHelpers(cleaning) : []),
    ...(shapes.some((shape) => shape !== null) ? FIELD_CHANGES : []),
    ...signInHelper(plan),
    ...REFUSAL,
    ...(plan.expiring.length > 0
      ? expiryHelper("playwright", plan, redact, { again })
      : []),
    ...REASON_ONLY,
    ...(readsPage(plan) ? [...inputsOfHelper(true), ""] : []),
  ].join("\n");
};
