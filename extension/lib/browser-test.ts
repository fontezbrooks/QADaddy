// Pure: turns what was done on the page, and the calls it made, into one @playwright/test test that does the same in a
// real browser and checks the calls. The cookies, the headers and the bodies are the page's own work here.

import { actionNote, actionText } from "./actions.ts";
import {
  ANSWERS_TO,
  KEEP_ANSWERS,
  refusalHelper,
  helpersOf,
  typesOf,
} from "./browser-helpers.ts";
import type { Parts } from "./browser-helpers.ts";
import {
  PICTURE_S,
  PICTURES_NOTE,
  pictureLines,
  picturesOf,
} from "./browser-pictures.ts";
import {
  isFrame,
  isOpen,
  itemAt,
  planTest,
  sentAt,
  timeOf,
} from "./browser-plan.ts";
import type {
  CheckedCall,
  Reason,
  TestInput,
  TestPlan,
} from "./browser-plan.ts";
import { operationOf } from "./calls.ts";
import {
  ADDRESS_VARIABLE,
  cookieNote,
  escapeTemplate,
  inComment,
  label,
  requiredNames,
  runCommand,
  runFile,
  runIntro,
  stepRefs,
  tsMissing,
  tsUrl,
  tsVariables,
} from "./codegen.ts";
import { expected, isIdLike, safeDecode } from "./correlate.ts";
import { FIELD_CHANGES, responseShapes, sharedShape } from "./fields.ts";
import { CLOCK_SLACK_MS, endOf, originOf, startedAt } from "./har.ts";
import {
  fieldCheck,
  neededValues,
  statusCheck,
  valueCheck,
} from "./playwright.ts";
import { ROW_S, recordVariables, textWithIds, withRecords } from "./records.ts";
import type {
  Action,
  Entry,
  HowToRun,
  Link,
  Locator,
  NamedRecord,
  PlannedBase,
  PlanPart,
  Row,
  RowPart,
  SentStep,
  Shape,
  Step,
} from "./types.ts";

export { isGraphql, isRead } from "./browser-plan.ts";

// The time limit of the test.
const START_S = 30;
const ACTION_S = 5;

const NO_CLICKS =
  '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n';
const SIGNED_OUT =
  "This browser test starts signed out. Record from the sign-in page.";
const LOOKS_ALIKE =
  "// Several elements looked like this one. Another run may find another one here.";

const UNSURE =
  "// This record was first seen after a write, but nothing says that the write made it. The test uses the same record again.";

const MIXED =
  "// Not checked: fields that only some of the answers have. The page sends several such calls, and nothing that stays the same tells them apart.";

/** What the steps of a test are written from. `mixed` are the checked calls that stand for several, so only the fields that all of those have are checked. */
interface Context {
  actions: Action[];
  kept: Entry[];
  steps: Step[];
  plan: TestPlan;
  mixed: Set<number>;
  shapes: (Shape | null)[];
}
/** An id, and the code that stands for it. */
type IdCode = Parameters<typeof textWithIds>[1][number];

// A file can have an action without its value. The code then says undefined.
const quote = (text: string | undefined): string =>
  String(JSON.stringify(text));
const isSecret = ({ secret }: Pick<Action, "secret">): boolean =>
  secret !== undefined && !ADDRESS_VARIABLE.test(secret);

// ---------- an action ----------

const FINDERS: Record<Locator["by"], (name: string, role: string) => string> = {
  testid: (name) => `getByTestId(${name})`,
  role: (name, role) =>
    `getByRole(${quote(role)}, { name: ${name}, exact: true })`,
  label: (name) => `getByLabel(${name}, { exact: true })`,
  placeholder: (name) => `getByPlaceholder(${name}, { exact: true })`,
  text: (name) => `getByText(${name}, { exact: true })`,
  css: (name) => `locator(${name})`,
};

// Some pages keep a hidden copy of a list, which Playwright would find as well.
const COPIES =
  '[aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *';
const shownCode = ({ isShown }: { isShown?: true }): string =>
  isShown === true ? `.and(page.locator(${quote(`:not(${COPIES})`)}))` : "";
// `ids` are the ids that a name can hold, with their code, see textWithIds().
const finderCode = (locator: Locator, ids: IdCode[] = []): string =>
  `${FINDERS[locator.by](textWithIds(locator.name, ids), locator.by === "role" ? locator.role : "")}${shownCode(locator)}`;

/** A locator of recorder.ts as Playwright code: page.getByRole("button", { name: "Add", exact: true }) */
export const locatorCode = (locator: Locator, ids?: IdCode[]): string =>
  `page.${finderCode(locator, ids)}${locator.nth === undefined ? "" : `.nth(${locator.nth})`}`;

const optionCode = (text: string | undefined): string =>
  `{ label: ${quote(text)} }`;
const optionsCode = ({
  value,
  values,
}: Pick<Action, "value" | "values">): string =>
  values === undefined
    ? optionCode(value)
    : `[${values.map(optionCode).join(", ")}]`;

const doneCode = (action: Action, element: string): string => {
  switch (action.kind) {
    case "fill": {
      return isSecret(action)
        ? `fillSecret(${element}, ${action.secret})`
        : `${element}.fill(${action.secret ?? quote(action.value)})`;
    }
    case "select": {
      return `${element}.selectOption(${optionsCode(action)})`;
    }
    case "check": {
      return `${element}.check()`;
    }
    case "uncheck": {
      return `${element}.uncheck()`;
    }
    default: {
      return `${element}.click()`;
    }
  }
};

// ---------- the steps of the test ----------

const indent = (lines: string[]): string[] => lines.map((line) => `  ${line}`);

/** The steps whose answers a part of an address comes from. */
const stepsOf = (part: PlanPart): number[] => {
  if (typeof part === "string") {
    return [];
  }
  return part.path === undefined ? (part.sources ?? []) : [part.step];
};

/** The address of a step as the text of a template literal. An id of a step that `isKnown` denies is a "*". */
const addressText = (
  step: SentStep,
  plan: TestPlan,
  isKnown: (step: number) => boolean
): string =>
  withRecords(
    tsUrl(
      {
        ...step,
        url: step.url.map((part) =>
          stepsOf(part).every(isKnown) ? part : "*"
        ),
      },
      plan
    ).slice(1, -1),
    plan.records
  );

const openLines = ({ actions, plan }: Context, index: number): string[] => {
  const action = itemAt(actions, index);
  const { page } = action;
  const address = `\`${addressText(sentAt(plan, plan.placeOf(action)), plan, () => true)}${withRecords(escapeTemplate(new URL(page).hash), plan.records)}\``;
  const before = actions.slice(0, index).findLast((other) => !isFrame(other));
  const unsure = plan.unsure.has(plan.placeOf(action)) ? [UNSURE] : [];
  if (
    actionNote(actions, index) === "" ||
    before === undefined ||
    isOpen(before)
  ) {
    return [...unsure, `await page.goto(${address});`];
  }
  const base = expected(
    plan.bases.find(({ origin }) => origin === originOf(page)),
    "the address of a page"
  ).name;
  return [
    ...unsure,
    "// The click that led here may be missing. If the page does not come here by itself, the test opens it.",
    `await page.waitForURL((url) => url.origin === new URL(${base}).origin, { timeout: 5_000 }).catch(() => page.goto(${address}));`,
  ];
};

// The record of a row that was there before the recording, or undefined for one of this run.
const recordOf = (part: RowPart, plan: TestPlan): NamedRecord | undefined =>
  sentAt(plan, plan.placeOfId(part)).url.every(
    (piece) => typeof piece === "string"
  )
    ? plan.records.find(({ id }) => id === part.id)
    : undefined;

// The id of a record for a template literal: one of this run, or the variable of one that was there before.
const idText = (part: RowPart, plan: TestPlan): string => {
  const record = recordOf(part, plan);
  if (record !== undefined) {
    return `\${${record.name}}`;
  }
  const step = sentAt(plan, plan.placeOfId(part));
  return addressText(step, plan, () => true)
    .slice(`\${${step.base}}/`.length)
    .replace(/\$\{encodeURIComponent\((?<value>.*)\)\}/u, `\${$1}`);
};

// The seconds that passed in the recording between an action and the answer with the record of the row.
const rowTook = (
  { actions, kept, plan }: Pick<Context, "actions" | "kept" | "plan">,
  index: number,
  { rows }: Row
): number => {
  const isSource = (call: number): boolean =>
    plan.caused.has(call) &&
    endOf(itemAt(kept, call)) <= timeOf(itemAt(actions, index)) &&
    rows.some(({ id }) =>
      itemAt(kept, call).response?.content?.text?.includes(id)
    );
  return Math.round(
    Math.max(
      0,
      ...plan.made.flatMap((calls, at) =>
        calls
          .filter(isSource)
          .slice(0, 1)
          .map(
            (call) =>
              (endOf(itemAt(kept, call)) - timeOf(itemAt(actions, at))) / 1000
          )
      )
    )
  );
};
const rowSeconds = (took: number): number => Math.max(ROW_S, 10 + 2 * took);

/** The row of an element as Playwright code: page.locator("li").filter({ hasText: `${rooms4.data.id}` }) */
const rowCode = ({ rows }: Row, plan: TestPlan): string => {
  const codeOf = (part: RowPart): string => {
    const id = idText(part, plan);
    if (part.isOwn) {
      return `.locator(\`${part.kind}[${part.in}*="${id}"]\`)${shownCode(part)}`;
    }
    return `.locator(${quote(part.kind)}).filter({ ${part.in === "text" ? `hasText: \`${id}\`` : `has: page.locator(\`[${part.in}*="${id}"]\`)`} })${shownCode(part)}`;
  };
  return `page${rows.map(codeOf).join("")}`;
};

const doneLines = (
  { actions, kept, plan }: Context,
  index: number
): string[] => {
  const action = itemAt(actions, index);
  const { row, leftAt } = action;
  const locator = expected(action.locator, "a locator for each action");
  const took =
    row === undefined ? 0 : rowTook({ actions, kept, plan }, index, row);
  const parts = row?.rows ?? [];
  const ids = [
    ...parts.map((part) => ({ id: part.id, code: idText(part, plan) })),
    ...plan.records.map(({ id, name }) => ({ id, code: `\${${name}}` })),
  ];
  const names = parts.flatMap((part) => recordOf(part, plan)?.name ?? []);
  const element =
    row === undefined
      ? locatorCode(locator, ids)
      : `row${row.locator === undefined ? "" : `.${finderCode(row.locator, ids)}`}`;
  // fill() does not leave the field, and some pages send a call then. Only for such a call: it also closes a list of suggestions.
  const isLeft =
    leftAt !== undefined &&
    itemAt(plan.calls, index).length > 0 &&
    itemAt(plan.made, index).some(
      (call) =>
        startedAt(itemAt(kept, call)) >= Date.parse(leftAt) - CLOCK_SLACK_MS
    );
  return [
    ...(row === undefined
      ? []
      : [
          ...(row.rows.some((part) => plan.unsure.has(plan.placeOfId(part)))
            ? [UNSURE]
            : []),
          `const row = ${rowCode(row, plan)};`,
          `await showRow(row, page.locator(${quote(itemAt(row.rows, 0).kind)})${took === 0 && names.length === 0 ? "" : `, ${took}`}${names.length === 0 ? "" : `, ${quote(names.join(" and "))}`});`,
        ]),
    ...(row !== undefined || locator.nth === undefined
      ? []
      : [
          LOOKS_ALIKE,
          ...(locator.of === undefined
            ? []
            : [
                `await sameNumber(page.${finderCode(locator, ids)}, ${locator.of});`,
              ]),
        ]),
    `await ${doneCode(action, element)};`,
    ...(isLeft ? [`await ${element}.blur();`] : []),
  ];
};

/** `lines` of an action that led to a question of the browser, with the answers the person gave. */
const withAnswers = (
  { dialogs = [] }: Pick<Action, "dialogs">,
  lines: string[]
): string[] => {
  if (dialogs.length === 0) {
    return lines;
  }
  const answers = dialogs.map(({ type, isAccepted }) =>
    type === "confirm" ? `confirm: ${isAccepted ? "OK" : "Cancel"}` : type
  );
  return [
    ...(answers.includes("prompt")
      ? [
          "// The page asked for a text here. What was typed is not recorded, so the test presses Cancel.",
        ]
      : []),
    `const done = answerDialogs(page, [${answers.map(quote).join(", ")}]);`,
    ...lines,
    "done();",
  ];
};

// A redirect or a 304 depends on what the browser has kept, so any of them will do. `all` are the answers it can have got.
const statusLine = (step: SentStep, plan: TestPlan, all: number[]): string => {
  if (all.length > 1) {
    return `expect(${JSON.stringify(all)}, await refusal(response)).toContain(response.status());`;
  }
  return step.status >= 300 && step.status < 400
    ? "expect(response.status(), await refusal(response)).toBeLessThan(400);"
    : statusCheck(step, plan);
};

/** What is checked of the answer to one call, and the `name` of its body when a later address needs it. */
const checkOf = (
  { index, like }: CheckedCall,
  { steps, plan, shapes, mixed }: Context,
  isSameAction: (step: number) => boolean
): { name: string | null; lines: string[] } => {
  const step = sentAt(plan, index);
  const shape = itemAt(shapes, index);
  const needed = neededValues(index, plan);
  const isGiven = needed.length > 0 || plan.given.has(index);
  const isNewId = [
    ...stepRefs(step).map((ref) => ref.step),
    ...step.url.flatMap(stepsOf),
  ].some(isSameAction);
  const lines = [
    statusLine(step, plan, [
      ...new Set(
        [
          index,
          ...expected(plan.mixed.get(index), "a list for each checked call"),
        ].map((one) => itemAt(steps, one).status)
      ),
    ]),
    ...(isNewId
      ? [
          `expect(new URL(response.url()).pathname, "the address of the call, with the id of this run").toBe(new URL(\`${addressText(step, plan, () => true)}\`).pathname);`,
        ]
      : []),
    ...(isGiven || shape !== null
      ? ["const body = await bodyOf(response);"]
      : []),
    ...needed.map((value) => valueCheck(value, "a later step needs")),
    ...(mixed.has(index) ? [MIXED] : []),
    ...(shape === null
      ? []
      : [
          like === undefined
            ? fieldCheck(shape)
            : `if (!calls.guessed.has(response)) ${fieldCheck(shape)}`,
        ]),
    ...(isGiven ? ["return body;"] : []),
  ];
  return { name: isGiven ? step.name : null, lines };
};

const stepLines = (names: string, title: string, lines: string[]): string[] => [
  `${names === "" ? "" : `const ${names} = `}await test.step(${quote(title)}, async () => {`,
  ...indent(lines),
  "});",
];

// The address of a call for a comment: no id of the recording, and no query.
const plainCall = (step: Step): string =>
  `${step.method} ${new URL(step.url).pathname
    .split("/")
    .map((part) => (isIdLike(safeDecode(part)) ? "*" : part))
    .join("/")}${operationOf(step)}`;

const skippedLines = ({ steps, plan }: Context, index: number): string[] => [
  ...new Set(
    itemAt(plan.skipped, index).map(
      (call) =>
        `// Not checked: ${inComment(plainCall(itemAt(steps, call.index)))}. ${call.why}`
    )
  ),
];

/** What a step waits for: `POST ${BASE_URL}/api/rooms`, with what else has to hold when the call alone does not say it. */
const wantedCode = (
  { index, like, unlike, ...more }: CheckedCall,
  { steps, plan }: Context,
  isSameAction: (step: number) => boolean
): string => {
  const recorded = itemAt(steps, index);
  const call = `\`${escapeTemplate(recorded.method)} ${addressText(sentAt(plan, index), plan, (step) => !isSameAction(step))}${operationOf(recorded)}\``;
  // The id of a record that was there before is the value of its variable here too.
  const askCode = (asks: CheckedCall["like" | "unlike"]): string => {
    let code = JSON.stringify(asks);
    for (const { id, name } of plan.records) {
      code = code.replaceAll(`:${quote(id)}`, `:${name}`);
    }
    return code;
  };
  const extras = [
    ...Object.entries(more).map(([name, value]) => `${name}: ${value}`),
    ...(like === undefined
      ? []
      : [`like: ${askCode(like)}`, `unlike: ${askCode(unlike)}`]),
  ];
  return extras.length === 0
    ? call
    : `{ ${[`call: ${call}`, ...extras].join(", ")} }`;
};

/** One action as a step of the test. An action that made several calls has a step for each of them in it. */
const actionStep = (context: Context, index: number): string[] => {
  const { actions, steps, plan } = context;
  const action = itemAt(actions, index);
  const title = actionText(action);
  if (isFrame(action)) {
    return [`// ${title.replaceAll(/\s+/gu, " ")}`];
  }
  const calls = itemAt(plan.calls, index);
  const hasCalls = plan.calls.flat().length > 0;
  const isLeading = hasCalls && plan.leads.has(index) && !isOpen(action);
  const act = [
    ...(hasCalls && (isOpen(action) || (isLeading && calls.length === 0))
      ? ["newPage(calls);"]
      : []),
    ...(isOpen(action) ? openLines(context, index) : doneLines(context, index)),
  ];
  const skipped = skippedLines(context, index);
  const isWeak =
    action.kind === "click" &&
    calls.length === 0 &&
    itemAt(plan.made, index).length > 0;
  if (calls.length === 0) {
    return stepLines("", title, [
      ...withAnswers(action, act),
      ...skipped,
      ...(isWeak ? ["// No call after this click is checked."] : []),
    ]);
  }

  const isSameAction = (step: number): boolean =>
    calls.some((call) => call.index === step);
  const checks = calls.map((call) => checkOf(call, context, isSameAction));
  const doAndWait = (names: string): string[] =>
    withAnswers(action, [
      `const ${names} = await answersTo(calls, [${calls.map((call) => wantedCode(call, context, isSameAction)).join(", ")}], async () => {`,
      ...indent(act),
      "});",
      ...(isLeading ? ["newPage(calls, calls.begun);"] : []),
      ...skipped,
    ]);
  const first = itemAt(checks, 0);
  if (calls.length === 1) {
    return stepLines(first.name ?? "", title, [
      ...doAndWait("[response]"),
      ...first.lines,
    ]);
  }

  const names = checks.flatMap(({ name }) => name ?? []).join(", ");
  const inner = checks.flatMap(({ name, lines }, at) => {
    const step = itemAt(calls, at).index;
    return stepLines(
      name ?? "",
      `${step + 1}. ${withRecords(label(sentAt(plan, step), plan), plan.records, (variable) => `{${variable}}`)}${operationOf(itemAt(steps, step))}`,
      [`const response = responses[${at}];`, ...lines]
    );
  });
  return stepLines(names === "" ? "" : `{ ${names} }`, title, [
    ...doAndWait("responses"),
    ...inner,
    ...(names === "" ? [] : [`return { ${names} };`]),
  ]);
};

// ---------- the test ----------

const noLocators = (missing: number, count: number): string =>
  `// No browser test: ${missing} of the ${count} recorded actions ${missing === 1 ? "has" : "have"} no locator, which says how to find its element. An older QADaddy saved this file, or the page stopped the recorder. Record it again.\n`;

/** A browser test and what to say about it, see generateBrowserTest(). */
export interface BrowserTest {
  text: string;
  run: HowToRun | null;
  note: string;
  checked: number;
  calls: number[];
  needed: string[];
  addresses: Pick<PlannedBase, "name" | "origin">[];
  pictures: string[];
}
const noTest = (text: string): BrowserTest => ({
  text,
  run: null,
  note: "",
  checked: 0,
  calls: [],
  needed: [],
  addresses: [],
  pictures: [],
});

// The session is older than the recording: a cookie or a token was sent that no answer had given, and no password was typed.
const isSignedInBefore = (
  steps: Step[],
  links: Link[],
  actions: Action[]
): boolean => {
  if (actions.some(isSecret)) {
    return false;
  }
  const isLinked = (index: number, at: number): boolean =>
    links.some(
      (link) =>
        link.toStep === index && link.where === "header" && link.at === at
    );
  return (
    cookieNote(steps) !== "" ||
    steps.some(
      ({ headers, leftOut }, index) =>
        !leftOut &&
        headers.some(
          ({ name }, at) =>
            /^authorization$/iu.test(name) && !isLinked(index, at)
        )
    )
  );
};

// "3 reads after a write, 1 write that began late"
const countedReasons = (reasons: Reason[]): string => {
  const kinds = [...new Set(reasons.map(([one]) => one))];
  return kinds
    .map((kind) => reasons.filter(([one]) => one === kind))
    .map(
      (alike) =>
        `${alike.length} ${itemAt(alike, 0)[alike.length === 1 ? 0 : 1]}`
    )
    .join(", ");
};

const introLines = (
  done: number,
  checked: number,
  run: HowToRun,
  notes: string[],
  notChecked: Reason[]
): string[] => {
  const calls =
    checked === 0
      ? ""
      : ` and checks the ${checked === 1 ? "call" : `${checked} calls`} behind ${done === 1 ? "it" : "them"}`;
  return [
    `Generated by QADaddy: repeats ${done} recorded action${done === 1 ? "" : "s"} in a real browser${calls}.`,
    `${run.intro}  ${inComment(run.command)}`,
    "A Playwright trace holds all this test types, sends and receives, the password too. Do not share it.",
    ...(notChecked.length === 0
      ? []
      : [
          `Not checked: ${notChecked.length} of the ${notChecked.length + checked} recorded calls. ${countedReasons(notChecked)}.`,
        ]),
    ...notes.filter((note) => note !== ""),
  ].map((line) => `// ${line}`);
};

/**
 * One @playwright/test test that repeats `actions` (as saved, with their secrets named) in a real browser, as `text`. `kept`
 * are the recorded entries of `steps`. `run` is how to run it, or null when there is no test, `note` what the panel should
 * say about it, `checked` the number of calls it checks, `calls` their places in `steps`, `needed` the variables it cannot run without, and `addresses` those that can change an address, with the recorded one, and `pictures` the names of its pictures. No typed secret is in the test: each is read from the environment. `typedSecrets` are those that the calls can still hold.
 * `again` is the command line that made the test, when one did.
 */
export const generateBrowserTest = ({
  actions: recorded,
  kept,
  steps,
  links,
  skipFields = [],
  typedSecrets,
  again,
  isVisual = false,
}: TestInput & {
  skipFields?: string[];
  again?: string | undefined;
  isVisual?: boolean;
}): BrowserTest => {
  const done = recorded.filter((action) => !isOpen(action) && !isFrame(action));
  if (done.length === 0) {
    return noTest(NO_CLICKS);
  }
  const missing = done.filter(({ locator }) => locator === undefined).length;
  if (missing > 0) {
    return noTest(noLocators(missing, done.length));
  }

  const shown = recorded.filter(
    (action) => !isOpen(action) || /^https?:/u.test(action.page)
  );
  const first = itemAt(shown, 0);
  const actions: Action[] = isOpen(first)
    ? shown
    : [{ kind: "open", at: first.at, page: first.page }, ...shown];
  const plan = planTest({ actions, kept, steps, links, typedSecrets });
  const shapes = responseShapes(steps, skipFields);
  const shared = new Map(
    [...plan.mixed]
      .filter(([, others]) => others.length > 0)
      .map(([index, others]): [index: number, shape: Shape | null] => [
        index,
        sharedShape(steps, [index, ...others], skipFields),
      ])
  );
  const mixed = new Set(
    [...shared]
      .filter(
        ([index, shape]) =>
          JSON.stringify(shape) !== JSON.stringify(shapes[index])
      )
      .map(([index]) => index)
  );
  const checkedShapes = shapes.map((shape, index) => {
    const common = shared.get(index);
    return common === undefined ? shape : common;
  });
  const context: Context = {
    actions,
    kept,
    steps,
    plan,
    mixed,
    shapes: checkedShapes,
  };
  const checked = plan.calls.flat().map(({ index }) => index);
  const read = checked.filter(
    (index) =>
      context.shapes[index] !== null ||
      plan.given.has(index) ||
      neededValues(index, plan).length > 0
  );
  const addresses = [
    ...new Set(
      read.map(
        (index) => `\`${addressText(sentAt(plan, index), plan, () => false)}\``
      )
    ),
  ];
  const slowSeconds = actions
    .map(({ row }, index) =>
      Math.max(
        0,
        ...itemAt(plan.calls, index).map(({ seconds = 0 }) => seconds),
        row === undefined ? 0 : rowSeconds(rowTook(context, index, row)) - ROW_S
      )
    )
    .reduce((sum, one) => sum + one, 0);
  const parts: Parts = {
    hasSecret: actions.some(isSecret),
    hasRows: actions.some(({ row }) => row !== undefined),
    isCounted: actions.some(
      ({ row, locator }) => row === undefined && locator?.of !== undefined
    ),
    isAsked: actions.some(({ dialogs = [] }) => dialogs.length > 0),
    hasCalls: checked.length > 0,
    hasRecords: plan.records.length > 0,
    hasNewIds: plan.given.size > 0,
    hasPictures: isVisual,
  };
  const pictures = isVisual ? picturesOf(actions, plan.leads) : [];
  // What the test is given, so that no picture shows it.
  const covered = [...plan.secrets, ...plan.records].map(({ name }) => name);

  const note = isSignedInBefore(steps, links, actions) ? SIGNED_OUT : "";
  const run = {
    file: runFile("browser"),
    intro: runIntro("browser", again),
    command: runCommand("browser", plan, true, null, { again }),
  };
  const lines = [
    ...introLines(
      done.length,
      checked.length,
      run,
      [isVisual ? PICTURES_NOTE : "", note],
      plan.notChecked
    ),
    `import { ${["test", "expect", ...typesOf(parts).map((name) => `type ${name}`)].filter((name) => name !== "expect" || checked.length > 0 || isVisual).join(", ")} } from '@playwright/test';`,
    "",
    "declare const process: { env: Record<string, string | undefined> };",
    "",
    "// An element that is not there fails after 10 seconds, not at the end of the test.",
    "test.use({ actionTimeout: 10_000 });",
    "",
    "test('repeats the recorded clicks', async ({ page }) => {",
    `  test.setTimeout(${START_S + ACTION_S * actions.length + slowSeconds + PICTURE_S * pictures.length}_000);`,
    ...indent([...tsVariables(plan, true), ...recordVariables(plan.records)]),
    ...(checked.length === 0 ? [] : ["  const calls = watchCalls(page);"]),
    ...(addresses.length === 0
      ? []
      : [`  await keepAnswers(page, [${addresses.join(", ")}]);`]),
    ...(isVisual
      ? [`  const pictures = watchPictures(page, [${covered.join(", ")}]);`]
      : []),
    ...actions.flatMap((_, index) => [
      ...pictureLines(pictures, index),
      "",
      ...indent(actionStep(context, index)),
    ]),
    ...pictureLines(pictures, actions.length),
    "});",
    "",
    ...tsMissing(plan, true),
    ...helpersOf(parts),
    ...(checked.length > 0
      ? [
          ...ANSWERS_TO,
          ...(read.length > 0 ? KEEP_ANSWERS : []),
          ...refusalHelper(
            read.length > 0 ? "textOf(response)" : "response.text()"
          ),
        ]
      : []),
    ...(checked.some((index) => context.shapes[index] !== null)
      ? FIELD_CHANGES
      : []),
  ];
  return {
    text: lines.join("\n"),
    run,
    note,
    checked: checked.length,
    calls: checked,
    needed: requiredNames(plan, true),
    addresses: plan.bases.map(({ name, origin }) => ({ name, origin })),
    pictures: pictures.map(({ name }) => name),
  };
};
