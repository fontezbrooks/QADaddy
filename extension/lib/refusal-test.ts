// Pure: turns steps + links into one @playwright/test test that sends the recorded chain, and next to its steps the calls
// that the API must refuse. refusals.ts says which. What the test does at a step, in this order: the refused calls, the real call, and
// the same call by the second user with its own records. So a delete is tried while the record is there, and the calls after it
// prove that the refusal was about the one thing that was wrong.

import { isGraphql, isRead, itemAt, sentAt } from "./browser-plan.ts";
import {
  EMPTY,
  buildPlan,
  inComment,
  jsAccess,
  nothingToReplay,
  pathKey,
  planBody,
  requiredNames,
  runCommand,
  runFile,
  runIntro,
  stepRefs,
  tsEnding,
  tsMissing,
  tsNewValue,
  tsNewValues,
  tsVariables,
  optionalAccess,
} from "./codegen.ts";
import { expected } from "./correlate.ts";
import { inputsOfHelper } from "./page-inputs.ts";
import type { SecretAt } from "./plan.ts";
import {
  REASON_ONLY,
  REFUSAL,
  signInHelper,
  around,
  bodyLine,
  expiryHelper,
  needsBytes,
  neededValues,
  notSentLines,
  readsPage,
  requestCall,
  requestLines,
  statusCheck,
  timeLimit,
  title,
  valueCheck,
} from "./playwright.ts";
import { HELPERS, SECOND_HELPERS, withPages } from "./refusal-helpers.ts";
import {
  DEFAULT_STATUSES,
  KINDS,
  NO_CHOICES,
  planRefusals,
} from "./refusals.ts";
import type {
  Counts,
  Mark,
  RefusedCall,
  Refusals,
  SignIn,
} from "./refusals.ts";
import type {
  EndedText,
  EndingPart,
  Choices,
  HowToRun,
  Link,
  Plan,
  PlannedHeader,
  PlannedStep,
  PlanPart,
  Ref,
  SentStep,
  Step,
  TypedValue,
} from "./types.ts";

const SECOND_VARIABLES = ["QADADDY_EMAIL_2", "QADADDY_PASSWORD_2"];
const NOTHING_SIGNED_IN =
  "no call was sent with a session, a token or a key after a sign-in.";
const ALL_OPEN = 'every call that could be tested is in "Calls not to check".';
const NO_SIGN_IN_RECORDED =
  'The recording holds no sign-in with a user name and a password. So QADaddy cannot tell for sure which calls were sent signed in, and takes a call with any cookie, token or key for one. A call that is then named as open may be one that the page sends before anybody signs in. If the site signs in at another address, add that address to "Origins to keep". Then record again from the sign-in page.';
const USE_TEST_SYSTEM =
  "A call that is not refused does its work. Use a test system only, and two accounts that were made for testing and share nothing.";

/** What the steps of the test are written from. `names` are the calls in words, see callName() in refusals.ts. */
interface Context {
  steps: Step[];
  links: Link[];
  plan: Plan;
  refusals: Refusals;
  names: string[];
}

const quote = (text: string): string => JSON.stringify(text);
const indent = (lines: string[]): string[] =>
  lines.map((line) => (line === "" ? "" : `  ${line}`));
const count = (number: number, word: string): string =>
  `${number} ${word}${number === 1 ? "" : "s"}`;

/** The sign-in, which is there when a second user is. */
const signInOf = ({ signIn }: Refusals): SignIn =>
  expected(signIn ?? undefined, "a sign-in");

// ---------- one step, sent by somebody else ----------

// The URL parts of a step without the query parameters in `names`.
const withoutParameters = (parts: PlanPart[], names: string[]): PlanPart[] => {
  if (names.length === 0) {
    return parts;
  }
  const text = parts
    .map((part, index) => (typeof part === "string" ? part : `\0${index}\0`))
    .join("");
  const [path, query = ""] = text.split("?");
  const kept = query
    .split("&")
    .filter(
      (parameter) =>
        !names.includes(decodeURIComponent(itemAt(parameter.split("="), 0)))
    );
  return `${path}${kept.length === 0 ? "" : `?${kept.join("&")}`}`
    .split("\0")
    .map((piece, index) =>
      index % 2 === 1 ? itemAt(parts, Number(piece)) : piece
    )
    .filter((piece) => piece !== "");
};

const SECOND_ENDING = "SECOND_ENDING";
/**
 * The plan as the second user sees it: the answers it got itself are in `own`. Those of the steps in `foreign` are the first user's.
 * Its records have an ending of their own, because a name can be taken by the first user.
 */
const secondPlan = (plan: Plan, foreign: number[] = []): Plan => ({
  ...plan,
  ending: SECOND_ENDING,
  steps: plan.steps.map((step, index) =>
    foreign.includes(index) ? step : { ...step, name: `own.${step.name}` }
  ),
});

// The sign-in with the second account.
const secondSignIn = ({ plan, steps, links, refusals }: Context): SentStep => {
  const { fieldKey } = refusals;
  const signIn = signInOf(refusals);
  const names = new Map([
    ...signIn.passwords.map((field): [key: string, variable: string] => [
      fieldKey(signIn.index, field),
      "QADADDY_PASSWORD_2",
    ]),
    [fieldKey(signIn.index, signIn.account), "QADADDY_EMAIL_2"],
  ]);
  const secretAt: SecretAt = (where, at) =>
    names.get(fieldKey(signIn.index, { where, at })) ??
    plan.variables.get(fieldKey(signIn.index, { where, at }));
  const isTyped = ({ toStep, where, at }: Link): boolean =>
    toStep === signIn.index && names.has(fieldKey(signIn.index, { where, at }));
  return {
    ...sentAt(plan, signIn.index),
    body: planBody(
      itemAt(steps, signIn.index),
      links.filter((link) => link.toStep === signIn.index && !isTyped(link)),
      secretAt
    ),
  };
};

const refCode = ({ step, path }: Ref, { steps }: Plan): string =>
  `${itemAt(steps, step).name}${optionalAccess(path)}`;
// The values that a request takes from answers to the second user.
const ownValues = (
  step: SentStep,
  bodyPlan: Plan,
  headerPlan: Plan
): string[] =>
  [
    ...new Set([
      ...stepRefs({ ...step, headers: [] }).map((ref) =>
        refCode(ref, bodyPlan)
      ),
      ...stepRefs({ url: [], headers: step.headers, body: null }).map((ref) =>
        refCode(ref, headerPlan)
      ),
    ]),
  ].filter((code) => code.startsWith("own."));

// What finds the forms of a page load that a later step reads, for inputsOf().
const formsCode = (step: PlannedStep | undefined): string =>
  step?.forms === undefined ? "" : `, forms: ${JSON.stringify(step.forms)}`;

// What a refused call is, for the report: { step: 13, call: "POST /api/rooms/*/assets", isWrite: true }
const callCode = (index: number, context: Context): string => {
  const step = itemAt(context.steps, index);
  const { call } = context.refusals.calls.find(
    (one) => one.index === index
  ) ?? { call: itemAt(context.names, index) };
  return `{ step: ${index + 1}, call: ${quote(call)}, isWrite: ${!isRead(step)}${isGraphql(step) ? ", isGraphql: true" : ""}${context.refusals.isAlsoBefore(index) ? ", isAlsoBefore: true" : ""}${step.isPageLoad ? ", isPage: true" : ""}${formsCode(context.plan.steps[index])} }`;
};

const ONCE = ["...ONCE"];

// A call next to the real one has an Idempotency-Key of its own. With the same key the site could answer one of the two with the answer to the other.
const withOwnKeys = (headers: PlannedHeader[]): PlannedHeader[] =>
  headers.map((header) =>
    header.newValue
      ? {
          ...header,
          newValue: { ...header.newValue, name: tsNewValue(header.newValue) },
        }
      : header
  );

// Followed, a redirect to the sign-in page would look like a call that worked. Only a step that was recorded with a redirect follows one.
const isRedirect = ({ status }: SentStep): boolean =>
  status >= 300 && status < 400 && status !== 304;
const answeredItself = (step: SentStep): string[] =>
  isRedirect(step) ? [] : ["maxRedirects: 0"];

const firstUsersAttempt = (
  { index, kind }: RefusedCall,
  context: Context
): string[] => {
  const { plan, refusals } = context;
  const step = sentAt(plan, index);
  const isWithoutSignIn = kind === KINDS[0].mark;
  const dropped = isWithoutSignIn
    ? refusals.headersOf(index, "cookie", "identity")
    : refusals.headersOf(index, "token");
  const sent = {
    ...step,
    url: isWithoutSignIn
      ? withoutParameters(step.url, refusals.queryTokens(index))
      : step.url,
    headers: withOwnKeys(
      step.headers.filter((header) => !dropped.includes(header))
    ),
  };
  const client = isWithoutSignIn ? "(await nobody())" : "(await sameAsFirst())";
  return around(
    `await mustRefuse(run, ${quote(kind)}, call, async () => `,
    requestCall(sent, plan, { client, more: ONCE }),
    ");"
  );
};

const typedIn = (parts: PlanPart[]): string[] =>
  parts.flatMap((part) =>
    typeof part !== "string" && part.isEnding ? [part.value] : []
  );
const namesIn = ({ body }: SentStep): string[] =>
  body?.json === undefined
    ? typedIn(body?.parts ?? [])
    : typedIn([...body.endings.values()].flat());

/** Which steps made the records that a step sends the ids of: first the one that its address ends with. */
const askedAt = (step: SentStep): number[] =>
  [
    ...stepRefs({ url: [], headers: [], body: step.body }),
    ...stepRefs({ url: step.url, headers: [], body: null }),
  ]
    .map((ref) => ref.step)
    .toReversed();

/**
 * A step as the second user sends it to ask for the records of the first that the steps `foreign` made. Each ticked name goes with its
 * record: it is the first user's when the record is. A name that no step before has sent is a new one, and the second user's own.
 */
const withNamesOf = (
  step: SentStep,
  index: number,
  foreign: number[],
  plan: Plan
): SentStep => {
  const asked = new Set(askedAt(step));
  const isOwn = (value: string): boolean => {
    const senders = plan.steps.flatMap((one, at) =>
      at < index && one.leftOut === undefined && namesIn(one).includes(value)
        ? [{ one, at }]
        : []
    );
    // The first that sent the name made the record or, when it has an id in its address, gave it the name. A later one only names it.
    const [record] = senders.flatMap(({ one, at }) =>
      [at, ...askedAt(one)].filter((maker) => asked.has(maker)).slice(0, 1)
    );
    return record === undefined
      ? senders.length === 0
      : !foreign.includes(record);
  };
  const chosen = (part: EndingPart): EndingPart =>
    isOwn(part.value) ? part : { ...part, variable: plan.ending };
  const named = (part: PlanPart): PlanPart =>
    typeof part !== "string" && part.isEnding ? chosen(part) : part;
  const namedText = (text: EndedText): EndedText =>
    text.map((part) => (typeof part === "string" ? part : chosen(part)));
  const bodyOf = ({ body }: SentStep): SentStep["body"] => {
    if (body?.parts) {
      return { ...body, parts: body.parts.map(named) };
    }
    if (!body || body.json === undefined) {
      return body;
    }
    const endings = [...body.endings].map(
      ([key, text]): [key: string, text: EndedText] => [key, namedText(text)]
    );
    return { ...body, endings: new Map(endings) };
  };
  return { ...step, url: step.url.map(named), body: bodyOf(step) };
};

// { before, after }: what the second user sends before the real call, for records of the first user, and after it, for its own.
const secondUsersCalls = (
  index: number,
  context: Context
): { before: string[]; after: string[] } => {
  const { plan, refusals } = context;
  const attempts = refusals.calls.flatMap((call) =>
    call.index === index && call.foreign !== undefined ? [call.foreign] : []
  );
  if (!refusals.own.has(index)) {
    return { before: [], after: [] };
  }
  const own = secondPlan(plan);
  const sent =
    index === signInOf(refusals).index
      ? secondSignIn(context)
      : sentAt(plan, index);
  // QADADDY_COOKIE belongs to the first user. When the site cannot do without it, the second user's own call fails and says so.
  const cookies = refusals.headersOf(index, "cookie");
  const step = {
    ...sent,
    headers: withOwnKeys(
      sent.headers.filter((header) => !cookies.includes(header))
    ),
  };
  const lines = attempts.flatMap((foreign) => {
    const mixed = secondPlan(plan, foreign);
    const pairs = [
      ...new Map(
        stepRefs({ ...step, headers: [] })
          .filter((ref) => foreign.includes(ref.step))
          .map((ref): [place: string, ref: Ref] => [
            `${ref.step} ${pathKey(ref.path)}`,
            ref,
          ])
      ).values(),
    ].map(
      (ref) =>
        `[${itemAt(plan.steps, ref.step).name}${jsAccess(ref.path)}, ${refCode(ref, own)}]`
    );
    return [
      "{",
      `  of: [${foreign.map((at) => at + 1).join(", ")}], same: [${pairs.join(", ")}], needs: [${ownValues(step, mixed, own).join(", ")}],`,
      ...around(
        "  send: () => ",
        requestCall(withNamesOf(step, index, foreign, plan), mixed, {
          client: "second",
          headerPlan: own,
          more: ONCE,
        }),
        ","
      ).map((line, at) => (at === 0 ? line : `  ${line}`)),
      "},",
    ];
  });
  const start = `if (hasSecond) own.${step.name} = await asSecond(run, call, [${ownValues(step, own, own).join(", ")}], () => `;
  return {
    before:
      attempts.length === 0
        ? []
        : [
            "const isAsked = hasSecond && await askForOthers(run, call, [",
            ...indent(lines),
            "]);",
          ],
    after: around(
      start,
      requestCall(step, own, {
        client: "second",
        headerPlan: own,
        more: answeredItself(step),
      }),
      attempts.length === 0 ? ");" : ", isAsked);"
    ),
  };
};

// ---------- one step ----------

const stepLines = (
  step: PlannedStep,
  index: number,
  context: Context
): string[] => {
  const { plan, refusals, steps } = context;
  if (step.leftOut !== undefined) {
    return [
      `await test.step.skip(${quote(step.leftOut)}, async () => {});`,
      "",
    ];
  }
  const attempts = refusals.calls.filter((call) => call.index === index);
  const needed = neededValues(index, plan);
  const isAnySuccess =
    !step.isPageLoad &&
    (step.status < 200 || (step.status >= 300 && step.status < 400));
  const [isRight, isWrong, wanted] = isAnySuccess
    ? ["response.ok()", "!response.ok()", "a success"]
    : [
        `response.status() === ${step.status}`,
        `response.status() !== ${step.status}`,
        String(step.status),
      ];
  const afterLeak = `cameAfterALeak(run, ${index + 1}, response.status(), ${quote(wanted)})`;
  const second = secondUsersCalls(index, context);
  const lines = [
    ...notSentLines(step),
    ...(attempts.length > 0 || refusals.own.has(index)
      ? [`const call = ${callCode(index, context)};`]
      : []),
    ...attempts
      .filter(({ foreign }) => foreign === undefined)
      .flatMap((attempt) => firstUsersAttempt(attempt, context)),
    ...second.before,
    ...requestLines(
      step,
      plan,
      "first",
      attempts.length > 0 ? answeredItself(step) : []
    ),
    ...(needed.length > 0
      ? [
          `if (${isWrong} && ${afterLeak}) throw new Error(${quote(`The test stops here: later steps need the answer of step ${index + 1}.`)});`,
          statusCheck(step, plan),
        ]
      : [`if (${isRight} || !${afterLeak}) ${statusCheck(step, plan)}`]),
    ...(attempts.length > 0 && isGraphql(itemAt(steps, index))
      ? [
          'expect(await graphqlResult(response), "what GraphQL answered to the real call").toBe("data");',
        ]
      : []),
    ...(needed.length > 0
      ? [bodyLine(step), ...needed.map((value) => valueCheck(value))]
      : []),
    ...second.after,
    ...(needed.length > 0 ? ["return body;"] : []),
  ];
  return [
    `${needed.length > 0 ? `const ${step.name} = ` : ""}await test.step(${quote(title(step, index, plan))}, async () => {`,
    ...indent(lines),
    "});",
    "",
  ];
};

// ---------- the helpers of the test ----------

const hasPages = (plan: Plan): boolean =>
  plan.sent.some(({ isPageLoad }) => isPageLoad);

// The helpers that report, and those of the second user when it does a step. A page load changes some of them, see withPages().
const helperLines = (plan: Plan, hasOthers: boolean): string[] => {
  const helpers = [...HELPERS, ...(hasOthers ? SECOND_HELPERS.slice(1) : [])];
  return hasPages(plan) ? withPages(helpers) : helpers;
};

// inputsOf() reads the page of a page load, for the first user when a later step sends a field of it, and for the second user.
const pageHelper = (plan: Plan, hasOthers: boolean): string[] =>
  hasPages(plan) && (hasOthers || readsPage(plan))
    ? [...inputsOfHelper(true), ""]
    : [];

const statusesCode = (statuses: Choices["statuses"]): string =>
  `const REFUSED = { ${KINDS.map(({ id, mark }) => `${quote(mark)}: [${(statuses[id] ?? DEFAULT_STATUSES[id]).join(", ")}]`).join(", ")} };`;

// ---------- the test ----------

const noTest = (reason: string): RefusalTest => ({
  text: `// No refusal test: ${inComment(reason)}\n`,
  run: null,
  calls: [],
  notes: [],
  noSignIn: "",
  counts: null,
  summary: "",
  second: { calls: 0, reason: "", firstAddress: null },
  needed: [],
});

/** Who the first user is: the `name` of the variable for the address, or null, and the address as it was recorded. */
interface FirstAddress {
  name: string | null;
  value: string;
}
/** A refusal test and what to say about it, see generateRefusalTest(). */
export interface RefusalTest {
  text: string;
  run: HowToRun | null;
  calls: RefusedCall[];
  notes: string[];
  noSignIn: string;
  counts: Counts | null;
  summary: string;
  second: { calls: number; reason: string; firstAddress: FirstAddress | null };
  needed: string[];
}

const listed = (words: string[]): string =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
const ABOUT_KIND: Record<Mark, string> = {
  "no sign-in": "without sign-in",
  "no CSRF token": "without the CSRF token",
  "other user": "as another user",
};

const are = (number: number, word = ""): string =>
  `${number}${word} ${number === 1 ? "is" : "are"}`;

const were = (number: number): string =>
  `${number} ${number === 1 ? "was" : "were"}`;

// How many of the recorded calls are tested, and what became of the others.
const summaryOf = ({
  steps,
  tested,
  repeated,
  leftOut,
  open,
  early,
  notSignedIn,
  notReplayed,
}: Counts): string =>
  [
    `Of ${count(steps, "recorded call")} ${are(tested)} tested.`,
    ...(repeated > 0
      ? [`${are(repeated, " more")} exactly the same as a tested one.`]
      : []),
    ...(leftOut > 0
      ? [`${are(leftOut)} left out, and the reasons are listed.`]
      : []),
    ...(open > 0 ? [`${are(open)} in "Calls not to check".`] : []),
    ...(early > 0
      ? [
          early === 1
            ? "1 is the sign-in."
            : `${early} came before the sign-in or are the sign-in.`,
        ]
      : []),
    ...(notSignedIn > 0
      ? [`${were(notSignedIn)} sent without a session, a token or a key.`]
      : []),
    ...(notReplayed > 0 ? [`${notReplayed} cannot be replayed.`] : []),
  ].join(" ");

// Who the first user is: a variable, or the user name as it was recorded.
const firstAddress = ({ plan, refusals }: Context): FirstAddress => {
  const signIn = signInOf(refusals);
  const name = plan.variables.get(
    refusals.fieldKey(signIn.index, signIn.account)
  );
  return { name: name ?? null, value: String(signIn.account.value) };
};

const skipped = (words: string): string => `test.skip(${words}, () => {});`;

/**
 * The refusal test of a chain: { text, run, calls, notes, noSignIn, counts, summary, second, needed }. `calls` are those it sends that must be refused, as
 * { index, kind, call }. `notes` are lines about what is not tested. `noSignIn` says what it means that
 * the recording holds no sign-in, or is ''. `counts` are the recorded calls by what became of them, and `summary` is that in words. `second` is { calls, reason, firstAddress }: how many calls need a second
 * account, why there can be none, and the address it must differ from. `again` is the command line that made the test, when one did. `run` is null when there is nothing to test, and `text` then says why.
 */
const noteLines = (noSignIn: string, notes: string[]): string[] => [
  ...(noSignIn === "" ? [] : [`// ${noSignIn}`]),
  ...(notes.length > 0
    ? ["// Not tested:", ...notes.map((note) => `//   ${inComment(note)}`)]
    : []),
];

// What the test says of the second account before it begins, when there are calls for it.
const secondAccountLines = (refusals: Refusals): string[] =>
  refusals.second.calls === 0
    ? []
    : [
        `const SIGN_IN_STEP = ${signInOf(refusals).index + 1};`,
        `const missingNames = [${SECOND_VARIABLES.map(quote).join(", ")}].filter((name) => !process.env[name]);`,
        "const hasSecond = missingNames.length === 0;",
        `if (!hasSecond) ${skipped(`\`NOT tested as another user: ${count(refusals.second.calls, "call")}. Set \${missingNames.join(' and ')} to a second test account.\``)}`,
      ];

// The contexts that the calls are sent from, one for each kind of caller.
const contextLines = (kinds: string[], hasOthers: boolean): string[] => [
  "const newContext = playwright.request.newContext.bind(playwright.request);",
  "const first = await newContext(CLEAN);",
  ...(kinds.includes("no sign-in")
    ? ["const nobody = () => newContext(CLEAN);"]
    : []),
  ...(kinds.includes("no CSRF token")
    ? [
        "// A copy of the cookies, so that an answer that ends the session does not end the one of this test.",
        "const sameAsFirst = async () => newContext({ ...CLEAN, storageState: await first.storageState() });",
      ]
    : []),
  ...(hasOthers
    ? [
        "const second = await newContext(CLEAN);",
        "// What the API answered to the second user, by step.",
        "const own: Record<string, any> = {};",
      ]
    : []),
];

const endingLines = (plan: Plan, hasOthers: boolean): string[] => [
  ...tsEnding(plan, "console.log"),
  ...(plan.ending !== "" && hasOthers
    ? [`const ${SECOND_ENDING} = \`\${${plan.ending}}-2\`;`]
    : []),
];

// The first line of the test. `alone` are the kinds that need no second user, in words.
const testLine = (alone: string[], hasOthers: boolean): string => {
  const name = `refuses calls ${listed(alone)}`;
  if (!hasOthers) {
    return `test(${quote(name)}, async ({ playwright }) => {`;
  }
  return alone.length > 0
    ? `test(\`${name}\${hasSecond ? ', and as another user' : ''}\`, async ({ playwright }) => {`
    : `if (hasSecond) test(\`refuses calls\${hasSecond ? ' as another user' : ''}\`, async ({ playwright }) => {`;
};

export const generateRefusalTest = (
  steps: Step[],
  links: Link[],
  {
    redact = true,
    choices = NO_CHOICES,
    typed,
    again,
  }: {
    redact?: boolean;
    choices?: Choices;
    typed?: TypedValue[];
    again?: string | undefined;
  } = {}
): RefusalTest => {
  if (steps.length === 0) {
    return { ...noTest(""), text: `// ${EMPTY}\n` };
  }
  const plan = buildPlan(steps, links, redact, typed);
  if (plan.sent.length === 0) {
    return { ...noTest(""), text: nothingToReplay(plan, "//") };
  }
  if (plan.blocked.length > 0) {
    return noTest(plan.blocked.join(" "));
  }
  const refusals = planRefusals(steps, links, plan, choices);
  const { calls, notes, second, own, counts } = refusals;
  const noSignIn = refusals.signIn === null ? NO_SIGN_IN_RECORDED : "";
  if (calls.length === 0) {
    return {
      ...noTest(refusals.isAllOpen ? ALL_OPEN : NOTHING_SIGNED_IN),
      notes,
      noSignIn,
    };
  }

  const context: Context = {
    steps,
    links,
    plan,
    refusals,
    names: refusals.names,
  };
  const kinds = KINDS.map(({ mark }) => mark).filter((mark) =>
    calls.some(({ kind }) => kind === mark)
  );
  const alone = kinds
    .filter((kind) => kind !== "other user")
    .map((kind) => ABOUT_KIND[kind]);
  const hasOthers = second.calls > 0;
  const address = hasOthers ? firstAddress(context) : null;
  const options = { more: hasOthers ? SECOND_VARIABLES : [], again };
  const run = {
    file: runFile("refusals"),
    intro: runIntro("refusals", again),
    command: runCommand("refusals", plan, redact, null, options),
  };
  const summary = summaryOf(counts);

  const text = [
    `// Generated by QADaddy: replays ${count(plan.sent.length, "recorded request")}, and sends ${count(calls.length, "call")} next to them that the API must refuse.`,
    `// ${USE_TEST_SYSTEM}`,
    `// ${run.intro}  ${inComment(run.command)}`,
    "// A Playwright trace holds all this test sends and receives, secrets too, and its HTML report can hold request headers. Share neither.",
    `// ${summary}`,
    ...noteLines(noSignIn, notes),
    "import { test, expect, type APIResponse } from '@playwright/test';",
    "",
    "declare const process: { env: Record<string, string | undefined> };",
    ...(plan.sent.some(needsBytes)
      ? ["declare const Buffer: { from(text: string): any };"]
      : []),
    "",
    statusesCode(choices.statuses),
    ...secondAccountLines(refusals),
    ...(second.reason === ""
      ? []
      : [skipped(quote(`NOT tested as another user: ${second.reason}`))]),
    "",
    testLine(alone, hasOthers),
    ...indent([
      timeLimit(plan.sent.length + calls.length + own.size),
      ...tsVariables(plan, redact),
      ...endingLines(plan, hasOthers),
      ...tsNewValues(plan),
      ...(address === null
        ? []
        : [
            "const QADADDY_EMAIL_2 = process.env.QADADDY_EMAIL_2 ?? '';",
            "const QADADDY_PASSWORD_2 = process.env.QADADDY_PASSWORD_2 ?? '';",
            `if (QADADDY_EMAIL_2.trim().toLowerCase() === ${address.name ?? quote(address.value)}.trim().toLowerCase()) throw new Error(${quote(SAME_ACCOUNT)});`,
          ]),
      "const run: Run = { alone: '', leaks: [], untested: [], problem: '', isSecondOut: false };",
      ...contextLines(kinds, hasOthers),
      "",
      ...plan.steps
        .flatMap((step, index) => stepLines(step, index, context))
        .slice(0, -1),
      ...(hasOthers
        ? [
            "",
            `if (run.untested.length > 0) report('not checked', \`NOT tested as another user: \${run.untested.join('; ')}.\\n\${run.problem}\`);`,
          ]
        : []),
    ]),
    "});",
    ...helperLines(plan, hasOthers),
    ...tsMissing(plan, redact),
    ...signInHelper(plan),
    ...REFUSAL,
    ...(plan.expiring.length > 0
      ? expiryHelper("refusals", plan, redact, options)
      : []),
    ...REASON_ONLY,
    ...pageHelper(plan, hasOthers),
  ].join("\n");
  return {
    text,
    run,
    calls,
    notes,
    noSignIn,
    counts,
    summary,
    second: { ...second, firstAddress: address },
    needed: requiredNames(plan, redact),
  };
};

export const SAME_ACCOUNT =
  "QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.";
