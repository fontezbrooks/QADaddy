// Pure: turns steps + links (from correlate.ts) into a load test for k6. What it says as the TypeScript script does comes from codegen.ts
// and clean-up-code.ts.
//
// k6 loads the file once for each user and calls its default function again and again. So all that belongs to one round stands in round().

import {
  keepAnswer,
  keptHelpers,
  scriptBody,
  scriptKeeps,
} from "./clean-up-code.ts";
import type { CodeCall } from "./clean-up-code.ts";
import { cleanUpIntro, planCleanUp, withoutQuery } from "./clean-up-plan.ts";
import type { CleanUpPlan, PlannedCleanUp } from "./clean-up-plan.ts";
import {
  EMPTY,
  buildPlan,
  inComment,
  intro,
  nothingToReplay,
  optionalAccess,
  runCommand,
  runIntro,
  tsBody,
  tsEnding,
  tsHeaders,
  tsMissing,
  tsNewValues,
  tsUrl,
  tsVariables,
  tsWhat,
} from "./codegen.ts";
import { recordsOf } from "./left-behind.ts";
import { inputsOfHelper } from "./page-inputs.ts";
import { neededText, neededValues, readsPage, title } from "./playwright.ts";
import { LOAD_HOST, LOCAL_HOSTS, calledBases } from "./run-command.ts";
import { refusedAdvice, refusedSignIn } from "./sign-in.ts";
import type {
  Link,
  Plan,
  PlannedStep,
  SentStep,
  Step,
  TypedValue,
} from "./types.ts";

// How long k6 waits for one answer, and for the last round of a test without a clean-up, which is also its own standard.
const ANSWER_S = 30;
const PAUSE_S = 1;
// 12 random digits and a dash. The 6 of a single run would come twice in some thousand rounds.
const ENDING_CHARS = 13;

// ---------- the first lines ----------

const WRITES = new Set(["POST", "PUT", "PATCH"]);
const stepList = (numbers: number[]): string =>
  numbers.length === 1
    ? `step ${numbers[0]} was`
    : `steps ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)} were`;
const records = (count: number): string =>
  `${count} record${count === 1 ? "" : "s"}`;

/** What a round leaves behind, as far as the recording says it. */
const leftBehind = (
  steps: Step[],
  plan: Plan,
  { calls }: CleanUpPlan
): string[] => {
  const { made, left } = recordsOf(steps, plan);
  if (made.length === 0) {
    return plan.sent.some(({ method }) => WRITES.has(method))
      ? [
          "The recording does not say how many records a round leaves behind: no step was answered with 201 Created for a new record.",
        ]
      : [];
  }
  const isSure = calls.length >= made.length;
  return [
    left.length === 0
      ? `Each round deletes the ${records(made.length)} that it makes${isSure ? "" : ", when no step fails"}.`
      : `Each round leaves ${records(left.length)} behind: ${stepList(left)} answered with 201 Created, and no step deletes what ${left.length === 1 ? "it" : "they"} made.`,
  ];
};

const head = (
  steps: Step[],
  plan: Plan,
  cleaning: CleanUpPlan,
  redact: boolean
): string[] => [
  ...intro(plan),
  ...cleanUpIntro(cleaning),
  "A load test: many users repeat this chain at the same time, each round with an empty cookie jar and records of its own.",
  "It makes real records and can bring a site down. Use a test system only.",
  ...leftBehind(steps, plan, cleaning),
  ...(cleaning.calls.length > 0
    ? [
        "Ctrl-C stops k6 at once, so the rounds under way then leave their records behind.",
      ]
    : []),
  `${runIntro("k6")}  ${inComment(runCommand("k6", plan, redact))}`,
  "5 users for 30 seconds, when nothing else is set. For more, put this in front:  QADADDY_LOAD_USERS=50 QADADDY_LOAD_TIME=2m",
  `QADADDY_LOAD_LIMIT=3s is the time in which 99% of the calls need their answer. A host that is not this computer must be named in ${LOAD_HOST}.`,
];

// ---------- the steps ----------

const UNREADABLE = /[,"'\p{Cc}\u2028\u2029]/gu;
/**
 * The name under which k6 counts the calls of a step: its number, its method and its path, with a placeholder for each id. k6 reads a comma,
 * a quote and "::" in its own way. It sorts the names as text, so the numbers are all of one length.
 */
const nameOf = (step: PlannedStep, index: number, plan: Plan): string => {
  if (step.leftOut !== undefined) {
    return "";
  }
  const digits = String(plan.steps.length).length;
  return title({ ...step, url: withoutQuery(step.url) }, index, plan)
    .replace(/^\d+/u, (number) => number.padStart(digits, "0"))
    .replaceAll(UNREADABLE, "")
    .replaceAll(/:{2,}/gu, ":")
    .trim();
};

/**
 * The jar of an address in the script. Each address has its own, as in the TypeScript script: k6 sends a cookie to every port of a host, so
 * two sites on one test computer would get the sessions of each other.
 */
const jarOf = (jar: string | null): string =>
  jar?.toLowerCase() ?? "new http.CookieJar()";

/** What call() gets in front of the request. Without a jar of its own, a call starts with an empty one. */
const countedAs = (
  step: Exclude<PlannedStep, { leftOut: string }>,
  name: string,
  plan?: Plan
): string =>
  `{ name: ${JSON.stringify(name)}, recorded: ${step.status}, jar: ${jarOf(step.jar)}${step.name === plan?.signIn?.name ? ", signIn: true" : ""} }`;

const asText = (expression: string): string => `String(${expression})`;

const stepLines = (
  step: PlannedStep,
  index: number,
  plan: Plan,
  cleaning: CleanUpPlan
): string[] => {
  if (cleaning.isMoved(index)) {
    return [];
  }
  if (step.leftOut !== undefined) {
    return [`  // ${inComment(step.leftOut)}`];
  }
  const name = nameOf(step, index, plan);
  const needed = neededValues(index, plan).map(
    (value) =>
      `${JSON.stringify(neededText(value))}: ${step.name}${optionalAccess(value.path)}`
  );
  const isSeen = cleaning.keptAt(index).some(({ value }) => value.isMade);
  const args = [
    countedAs(step, name, plan),
    JSON.stringify(step.method),
    tsUrl(step, plan),
    tsHeaders(step, plan, asText),
    step.body === null ? "undefined" : tsBody(step.body, plan),
    ...(isSeen ? ["seen"] : []),
  ];
  const keeps = scriptKeeps(cleaning, index, step.name);
  const isRead = needed.length > 0 || keeps.length > 0;
  return [
    ...step.notSent.map((line) => `  // ${inComment(line)}`),
    `  ${isRead ? `const ${step.name} = ` : ""}${pageRead(step, isRead, `await call(${args.join(", ")})`)};`,
    ...keeps,
    `  passed(${[JSON.stringify(name), ...(needed.length > 0 ? [`{ ${needed.join(", ")} }`] : [])].join(", ")});`,
  ];
};

// The answer of a page load is a page: a later step reads the fields of its forms.
const pageRead = (
  { isPageLoad, forms }: SentStep,
  isRead: boolean,
  sent: string
): string =>
  isPageLoad && isRead
    ? `inputsOf(${sent}${forms === undefined ? "" : `, ${JSON.stringify(forms)}`})`
    : sent;

const cleanUpCall = (
  planned: PlannedCleanUp,
  plan: Plan,
  cleaning: CleanUpPlan
): CodeCall => {
  const { step, number } = planned;
  const args = [
    tsWhat(planned, plan),
    countedAs(step, nameOf(step, number - 1, plan)),
    tsUrl(step, plan),
    tsHeaders(step, plan, asText),
    step.body === null ? "undefined" : tsBody(step.body, plan),
    ...keepAnswer(cleaning, planned),
  ];
  return {
    planned,
    lines: [`left.push(...await remove(${args.join(", ")}));`],
  };
};

// ---------- the code around them ----------

const SETTINGS = [
  "// How large the test is. An empty variable counts as one that is not set.",
  "function setting(name: string, standard: string, form: RegExp, what: string): string {",
  "  const value = __ENV[name] || standard;",
  `  if (!form.test(value)) throw new Error(\`\${name} must be \${what}.\`);`,
  "  return value;",
  "}",
  "const USERS = setting('QADADDY_LOAD_USERS', '5', /^[1-9]\\d*$/, 'a whole number such as 50');",
  "const TIME = setting('QADADDY_LOAD_TIME', '30s', /^(\\d+h)?(\\d+m)?(\\d+s)?$/, 'a time such as 30s, 2m or 1m30s');",
  "const LIMIT = setting('QADADDY_LOAD_LIMIT', '3s', /^\\d+(\\.\\d+)?m?s$/, 'a time such as 3s or 500ms');",
  "",
];

const lock = (plan: Plan): string[] => [
  "// The lock: nothing is sent to a host that is not this computer until a person has named it.",
  `const HERE = [${LOCAL_HOSTS.map((host) => `'${host}'`).join(", ")}];`,
  `const NAMED = (__ENV.${LOAD_HOST} ?? '').toLowerCase().split(',').map((name) => name.trim());`,
  `const LOCKED = Object.entries({ ${calledBases(plan)
    .map(({ name }) => name)
    .join(", ")} }).flatMap(([name, address]) => {`,
  "  const [, host, port = ''] = /^https?:\\/\\/(\\[[\\da-f:.]+\\]|[\\w.-]+)(:\\d+)?(?:\\/[^\\s?#\\\\]*)?$/.exec(address.toLowerCase()) ?? [];",
  `  if (host === undefined) throw new Error(\`\${name} is not an address such as https://test.example.com, so nothing was sent.\`);`,
  `  return [...HERE, ...NAMED].some((one) => one === host || one === \`\${host}\${port}\`) ? [] : [host];`,
  "});",
  "if (LOCKED.length > 0) {",
  `  throw new Error(\`Nothing was sent. This load test would go to \${[...new Set(LOCKED)].join(' and ')}, and that is not this computer. A load test makes many records and can bring a site down. When it is a test system that you may use so, name each host in ${LOAD_HOST}, with commas between them.\`);`,
  "}",
  "",
];

const options = (
  names: string[],
  cleaning: CleanUpPlan,
  plan: Plan
): string[] => {
  const grace =
    cleaning.calls.length > 0 ? ANSWER_S * plan.sent.length : ANSWER_S;
  return [
    "export const options = {",
    "  // A call without an answer is an error for call() below. k6 itself would print its address, which can hold a secret.",
    "  throw: true,",
    "  scenarios: {",
    ...(cleaning.calls.length > 0
      ? [
          "    // k6 cuts off a round that is not over after gracefulStop, and then its clean-up does not run. So there is time for each call.",
        ]
      : []),
    `    rounds: { executor: 'constant-vus', vus: Number(USERS), duration: TIME, gracefulStop: '${grace}s' },`,
    "  },",
    "  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],",
    "  thresholds: {",
    `    http_req_duration: [\`p(99)<\${Number.parseFloat(LIMIT) * (LIMIT.endsWith('ms') ? 1 : 1000)}\`],`,
    "    checks: ['rate>=0.99'],",
    "    rounds_passed: ['rate>0'],",
    "    // No limits: they make k6 show the times of each step.",
    ...names.map(
      (name) => `    ${JSON.stringify(`http_req_duration{name:${name}}`)}: [],`
    ),
    "  },",
    "};",
    "const roundsPassed = new Rate('rounds_passed');",
    "",
  ];
};

// What call() does when the server refuses the step that signs in: it says why, with the variable of the password and never a value.
const refusedLines = ({ signIn }: Plan): string[] =>
  signIn === null
    ? []
    : [
        "  if (signIn && (status === 401 || status === 403)) {",
        "    check(null, { [name]: () => false });",
        `    throw new Error(\`${refusedSignIn(signIn.number)} \${status}. \` + ${JSON.stringify(refusedAdvice(signIn.passwords))});`,
        "  }",
      ];

const callLines = (plan: Plan): string[] => {
  const isSignIn = plan.signIn !== null;
  const lines = CALL.flatMap((line) => {
    if (line === CALL_TYPE) {
      return [
        isSignIn ? CALL_TYPE.replace(" };", "; signIn?: boolean };") : line,
      ];
    }
    if (line === CALL_HEAD) {
      return [isSignIn ? CALL_HEAD.replace("jar }", "jar, signIn }") : line];
    }
    return line === CALL_CHECK ? [...refusedLines(plan), line] : [line];
  });
  return lines;
};

const CALL_TYPE =
  "type Counted = { name: string; recorded: number; jar: any };";
const CALL_HEAD =
  "async function call({ name, recorded, jar }: Counted, method: string, url: string, headers: Record<string, string>, body: unknown, seen = { status: 0 }): Promise<any> {";
const CALL_CHECK =
  "  if (status === 0 || (status !== recorded && (status < 200 || status > 299))) {";

const CALL = [
  CALL_TYPE,
  "",
  "// Sends one request and returns the parsed answer. It passes with a success or with the recorded status, and throws otherwise, so the round ends there.",
  "// A redirect is not followed: its target is the next step. No message holds the address or the answer: both can hold a secret.",
  CALL_HEAD,
  "  const payload = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);",
  "  const responseCallback = http.expectedStatuses({ min: 200, max: 299 }, recorded);",
  "  let response: any;",
  "  let reason = '';",
  "  try {",
  `    response = await http.asyncRequest(method, url, payload ?? null, { headers, jar, redirects: 0, timeout: '${ANSWER_S}s', tags: { name }, responseCallback });`,
  "  } catch (error) {",
  '    // Such as: Get "http://...": dial tcp: connection refused. Only the part behind the address is told.',
  "    const parts = String(error).split('\": ');",
  `    reason = parts.length > 1 ? \` (\${parts.at(-1)})\` : '';`,
  "  }",
  "  const status = response?.status ?? 0;",
  "  seen.status = status;",
  CALL_CHECK,
  "    check(null, { [name]: () => false });",
  `    throw new Error(\`Step \${name}: got \${status || \`no answer\${reason}\`}.\`);`,
  "  }",
  "  try {",
  "    return JSON.parse(response.body);",
  "  } catch {",
  "    return response.body;",
  "  }",
  "}",
  "",
  "// Counts a step as passed when its answer has all that later steps send. Otherwise the round ends here.",
  "function passed(name: string, needed: Record<string, unknown> = {}): void {",
  "  const missed = Object.keys(needed).filter((what) => (needed[what] ?? '') === '');",
  "  check(null, { [name]: () => missed.length === 0 });",
  `  if (missed.length > 0) throw new Error(\`Step \${name}: the answer has no \${missed.join(', and no ')}.\`);`,
  "}",
  "",
];

// The rule of the TypeScript script for a text that is no id, without \p{Cc}: k6 2.0 reads that as the letters p, C and c, and then the
// clean-up leaves out nearly every record.
const UNUSABLE = String.raw`/^\.{0,2}$|[\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffd]/u`;

const REMOVE = [
  "// Sends one call of the clean-up, and returns what it could not delete.",
  "async function remove(what: string, counted: Counted, url: string, headers: Record<string, string>, body: unknown, keep: (answer: any) => void = () => {}): Promise<string[]> {",
  "  const seen = { status: 0 };",
  "  try {",
  "    const answer = await call(counted, 'DELETE', url, headers, body, seen);",
  "    passed(counted.name);",
  "    keep(answer);",
  "    return [];",
  "  } catch {",
  `    return [\`Not deleted: \${what}, got \${seen.status || 'no answer'}.\`];`,
  "  }",
  "}",
  "",
];

const USER = [
  "// What a user does again and again. A failed round does not end the test: it is told and counted, and the next one starts.",
  "export default async function () {",
  "  let hasPassed = false;",
  "  try {",
  "    await round();",
  "    hasPassed = true;",
  "  } catch (error: any) {",
  "    console.error(error.message);",
  "  }",
  "  roundsPassed.add(hasPassed);",
  `  sleep(${PAUSE_S});`,
  "}",
  "",
];

/**
 * A load test for k6. `typed` are the typed values: a ticked one gets an ending that is new in each round. `cleanUp` are the indexes of the
 * steps that run as clean-up, see clean-up.ts. With `redact` (the default) the values of secrets are left out and read from the variables of the
 * other scripts. The panel and the command line keep them for a file that holds them, as in their other scripts.
 */
export const generateK6 = (
  steps: Step[],
  links: Link[],
  {
    redact = true,
    typed,
    cleanUp = [],
  }: { redact?: boolean; typed?: TypedValue[]; cleanUp?: number[] } = {}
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
  const names = plan.steps
    .map((step, index) => nameOf(step, index, plan))
    .filter(Boolean);
  const chain = plan.steps.flatMap((step, index) =>
    stepLines(step, index, plan, cleaning)
  );
  const jars = new Set(plan.sent.flatMap(({ jar }) => jar ?? []));
  return [
    ...head(steps, plan, cleaning, redact).map((line) => `// ${line}`),
    "import { check, sleep } from 'k6';",
    "import http from 'k6/http';",
    "import { Rate } from 'k6/metrics';",
    "",
    "declare const __ENV: Record<string, string | undefined>;",
    "",
    ...(plan.blocked.length > 0
      ? [
          "// The script stops here, before it sends anything.",
          `throw new Error(${JSON.stringify(plan.blocked.join("\n"))});`,
          "",
        ]
      : []),
    ...tsVariables(plan, redact, "__ENV"),
    "",
    ...tsMissing(plan, redact),
    ...lock(plan),
    ...SETTINGS,
    ...options(names, cleaning, plan),
    ...callLines(plan),
    ...(cleans ? [...keptHelpers(cleaning, UNUSABLE), ...REMOVE] : []),
    ...(readsPage(plan) ? [...inputsOfHelper(true), ""] : []),
    "// One round of one user: the recorded chain. Nothing in it is shared with another round or another user.",
    "async function round(): Promise<void> {",
    ...[...jars].map((jar) => `  const ${jarOf(jar)} = ${jarOf(null)};`),
    ...[...tsEnding(plan, undefined, ENDING_CHARS), ...tsNewValues(plan)].map(
      (line) => `  ${line}`
    ),
    ...(cleans
      ? scriptBody(
          cleaning,
          cleaning.calls.map((planned) => cleanUpCall(planned, plan, cleaning)),
          { steps: chain }
        )
      : chain),
    "}",
    "",
    ...USER,
  ].join("\n");
};
