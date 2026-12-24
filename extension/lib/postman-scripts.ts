// Pure: the two scripts of a request in a collection for Postman and Bruno. The first one runs before the request and can hold it back, the
// second one looks at the answer. Recorded text stands in them only as a JSON string.
//
// Bruno turns pm.* into its own commands when it imports the file. What it does otherwise than Postman is asked with `typeof bru`:
// - It writes pm.collectionVariables into its files, and these often go into git. So a value of this run is a runtime variable there.
// - Only a script that throws holds a request back and can still say what comes next. In Postman that takes skipRequest().
// - It runs no second script when no answer came. So the next request looks whether one is open.

import { inputsOfHelper } from "./page-inputs.ts";
import { variableOf } from "./postman-text.ts";
import type { RequestText } from "./postman-text.ts";
import type { FoundForms, NewValue } from "./types.ts";

/** The variable with the name of the request that waits for its answer. */
export const OPEN = "qadaddy_open";

/** What a script says when it is not sent. "QADADDY_" begins the name of each value that a person gives. */
const ADVICE =
  "A value that begins with QADADDY_ is yours to give, in the variables of the collection. The others come from the requests before this one.";

const json = (value: unknown): string => JSON.stringify(value);
/** The lines as the file has them. A line end of another kind, or the end of a script in a page, can only be in a JSON string here. */
const asLines = (lines: string[]): string[] =>
  lines.map((line) =>
    line
      .replaceAll("\u2028", String.raw`\u2028`)
      .replaceAll("\u2029", String.raw`\u2029`)
      .replaceAll("</", String.raw`<\/`)
  );

const READ = [
  'const read = (name) => pm.variables.replaceIn("{{" + name + "}}");',
  'const isEmpty = (name) => ["", "{{" + name + "}}"].includes(read(name));',
];
const KEEP = [
  "// Bruno writes the variables of a collection into its files, and a value of this run does not belong there.",
  "const keep = (name, value) => {",
  '  if (typeof bru === "undefined") { pm.collectionVariables.set(name, value); } else { pm.variables.set(name, value); }',
  "};",
];
const refuse = (next: string | null | undefined): string[] => [
  "const refuse = (message) => {",
  ...(next === undefined
    ? []
    : [`  pm.execution.setNextRequest(${json(next)});`]),
  '  if (typeof bru === "undefined") { pm.test(message, () => { throw new Error(message); }); pm.execution.skipRequest(); }',
  "  throw new Error(message);",
  "};",
];
const guard = (needed: string[]): string[] => [
  `const missing = ${json(needed)}.filter(isEmpty);`,
  `if (missing.length > 0) { refuse("Not sent: no value for " + missing.join(", ") + ${json(`. ${ADVICE}`)}); }`,
];

const FORMS = {
  json_of: (value: string) => `JSON.stringify(${value}).slice(1, -1)`,
  number_of: (value: string) => `JSON.stringify(Number(${value}))`,
  url_of: (value: string) => `encodeURIComponent(${value})`,
};
/** The forms of the values that this request needs. */
const forms = ({ filled }: RequestText): string[] => [
  ...new Set(
    filled.flatMap((one) =>
      one.form === "raw"
        ? []
        : [
            `pm.variables.set(${json(variableOf(one))}, ${FORMS[one.form](`read(${json(one.name)})`)});`,
          ]
    )
  ),
];
/** A recorded text in double braces gets itself as its value, whatever variable of that name the person has. */
const recordedBraces = ({ tokens }: RequestText): string[] =>
  tokens.length === 0
    ? []
    : [
        "// These were recorded in double braces and are no variables. Bruno refuses some of the names, and leaves such a text as it is.",
        `for (const name of ${json(tokens)}) { try { pm.variables.set(name, "{{" + name + "}}"); } catch (error) { continue; } }`,
      ];
/** Bruno sends its own cookies in the place of a Cookie header, so it must have none for a site whose cookie the person gives. */
const withoutCookies = (base: string | null): string[] =>
  base === null
    ? []
    : [
        `if (typeof bru !== "undefined") { bru.cookies.jar().deleteCookies(read(${json(base)})); }`,
      ];

const namesIn = ({ filled }: RequestText): string[] => [
  ...new Set(filled.map(({ name }) => name)),
];

// ---------- a request of the chain ----------

/** What is made at the start of a run. */
export interface RunStart {
  /** The variables that must have a value in some request of the run. */
  needed: string[];
  /** The addresses whose cookies the tool keeps. */
  jars: string[];
  /** The variables for values of the answers. */
  ids: string[];
  newValues: NewValue[];
  ending: string;
  endingMessage: string;
}
const ENDING_CHARS = 6;
/** Postman asks for a permission before a script may touch its cookies. */
const KEPT_COOKIES =
  "The cookies of an older run are still there. Delete them under Cookies, or add this domain to the allowlist there.";
const startLines = (start: RunStart): string[] => [
  "// A new run: nothing of an older one is sent.",
  `for (const name of ${json([...start.ids, OPEN])}) { keep(name, ""); }`,
  ...(start.newValues.length > 0 || start.ending !== ""
    ? ['const { v4 } = require("uuid");']
    : []),
  ...start.newValues.map(
    ({ name, isQuoted }) =>
      `keep(${json(name)}, ${isQuoted ? String.raw`"\"" + v4() + "\""` : "v4()"});`
  ),
  ...(start.ending === ""
    ? []
    : [
        `keep(${json(start.ending)}, "qadaddy-" + v4().slice(0, ${ENDING_CHARS}));`,
        `console.log(${json(`${start.endingMessage} `)} + read(${json(start.ending)}) + ".");`,
      ]),
];

/** Deletes the cookies of an older run. It comes after the guard, which says when there is no address. */
const withoutOlderCookies = (jars: string[]): string[] =>
  jars.map(
    (base) =>
      `pm.cookies.jar().clear(read(${json(base)}), (error) => { if (error) { console.log(${json(KEPT_COOKIES)}); } });`
  );

export interface Before {
  name: string;
  text: RequestText;
  /** The address whose cookies Bruno must forget, or null. */
  forgets: string | null;
}

/** The script before a request of the chain. `next` is what follows when it is not sent, `own` are the variables that its answer fills, and only the first one has a `start`. */
export const beforeScript = (
  { name, text, forgets }: Before,
  {
    next,
    own,
    start,
  }: { next: string | null; own: string[]; start: RunStart | undefined }
): string[] =>
  asLines([
    ...READ,
    ...KEEP,
    ...refuse(next),
    ...(start
      ? startLines(start)
      : [
          ...(own.length === 0
            ? []
            : [`for (const name of ${json(own)}) { keep(name, ""); }`]),
          `const open = isEmpty(${json(OPEN)}) ? "" : read(${json(OPEN)});`,
          `if (open !== "" && open !== ${json(name)}) { keep(${json(OPEN)}, ""); refuse("Not sent: there was no answer to " + open); }`,
        ]),
    ...guard([...new Set([...(start?.needed ?? []), ...namesIn(text)])]),
    ...forms(text),
    ...recordedBraces(text),
    ...withoutCookies(forgets),
    `keep(${json(OPEN)}, ${json(name)});`,
    ...withoutOlderCookies(start?.jars ?? []),
  ]);

/** A value of an answer. `access` is the code that reads it, and `what` says in words what it is and who sends it. */
export interface Wanted {
  name: string;
  access: string;
  what: string;
}

// What no request can send: nothing, one or two dots, a control character, half of a character, and what a tool would take for a variable.
const UNUSABLE = String.raw`/^\.{0,2}$|\{\{|[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u`;
// What the clean-up does not delete, as in clean-up-code.ts: a number that counts no record, and a text that was read wrongly.
const UNSAFE = String.raw`/^(?:0|-\d+|-?\d+\.\d+)$|\ufffd/u`;
const STATUS =
  'const status = typeof bru === "undefined" && !pm.response ? 0 : pm.response.code;';
const ANSWER = [
  "let answer = null;",
  "try { answer = pm.response.json(); } catch (error) { answer = null; }",
  "// A text or a number that can be sent again. Anything else is empty, also a number that JSON has rounded.",
  "const usable = (value) => {",
  `  const isText = typeof value === "string" && !${UNUSABLE}.test(value);`,
  '  return isText || (typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER) ? String(value) : "";',
  "};",
];
// The answer of a page load is a page, and what a later request sends of it is a field of its forms. Postman reads the text with
// text(); Bruno has json() give the text of an answer that is no JSON.
// `found` is what finds the forms that a later request sends a field of, see inputsOf().
const pageAnswer = (found: FoundForms | undefined): string[] => [
  ...inputsOfHelper(false),
  "let answer = null;",
  `try { answer = inputsOf(typeof bru === "undefined" ? pm.response.text() : pm.response.json()${found === undefined ? "" : `, ${json(found)}`}); } catch (error) { answer = null; }`,
  ...ANSWER.slice(2),
];
const answerLines = ({ isPage, forms: found }: Expected): string[] =>
  isPage ? pageAnswer(found) : ANSWER;
const statusTest = (title: string): string =>
  `pm.test(${json(title)}, () => { if (!isRight) { throw new Error("got " + (status || "no answer")); } });`;
const IS_SUCCESS = "(status >= 200 && status < 300)";
/** Keeps a token when the answer has a new one. */
const renewing = (newest: Wanted[]): string[] =>
  newest.map(
    ({ name, access }) =>
      `if (isRight && usable(${access}) !== "") { keep(${json(name)}, usable(${access})); }`
  );

export interface Expected {
  /** The recorded status. 0 is a call that got no answer. */
  status: number;
  wanted: Wanted[];
  newest: Wanted[];
  /** For the request that signs in: the message when it is refused, before and after its status. Names, never a value. */
  refused?: { head: string; advice: string } | undefined;
  /** A page load: its own status is the answer, as its redirect is not followed, and its answer is a page. */
  isPage?: true;
  /** A page load that a later request sends a field of a form of: what finds that form. */
  forms?: FoundForms;
}

/** A refused sign-in fails with its message and ends the run: no later request has a session. Last, so that no other next request wins. */
const refusing = (refused: Expected["refused"]): string[] =>
  refused === undefined
    ? []
    : [
        "if (status === 401 || status === 403) {",
        `  const refused = ${json(`${refused.head} `)} + status + ${json(`. ${refused.advice}`)};`,
        "  pm.test(refused, () => { throw new Error(refused); });",
        "  pm.execution.setNextRequest(null);",
        "}",
      ];

/** Keeps each value that a later request sends, and ends the chain when one is not there. */
const finding = (wanted: Wanted[], next: string | null): string[] => [
  "const found = [",
  ...wanted.map(
    ({ name, access, what }) =>
      `  { name: ${json(name)}, value: usable(${access}), what: ${json(what)} },`
  ),
  "];",
  "for (const { name, value, what } of isRight ? found : []) {",
  '  if (value !== "") { keep(name, value); }',
  '  pm.test("The answer has " + what, () => { if (value === "") { throw new Error("The answer has no usable " + what); } });',
  "}",
  `if (!isRight || found.some(({ value }) => value === "")) { pm.execution.setNextRequest(${json(next)}); }`,
];

/** The script after a request of the chain. A redirect, a 304 and a call without an answer were recorded under other conditions, so there a success will do too. */
export const afterScript = (
  expected: Expected,
  next: string | null
): string[] => {
  const { status, wanted, newest, refused, isPage } = expected;
  const canDiffer =
    !isPage && (status < 200 || (status >= 300 && status < 400));
  const isRecorded = `status === ${status}`;
  const title =
    status === 0
      ? "The status is a success"
      : `The status is ${canDiffer ? "a success or " : ""}${status}, as recorded`;
  const condition =
    status === 0 ? IS_SUCCESS : `${isRecorded} || ${IS_SUCCESS}`;
  return asLines([
    ...KEEP,
    STATUS,
    `const isRight = ${canDiffer ? condition : isRecorded};`,
    `if (status !== 0) { keep(${json(OPEN)}, ""); }`,
    statusTest(title),
    ...(wanted.length + newest.length === 0 ? [] : answerLines(expected)),
    ...renewing(newest),
    ...(wanted.length === 0
      ? [`if (!isRight) { pm.execution.setNextRequest(${json(next)}); }`]
      : finding(wanted, next)),
    ...refusing(refused),
  ]);
};

// ---------- a call of the clean-up ----------

/** The script before a call of the clean-up. Without one of its `ids`, or when one is not safe, nothing is sent or told as a failure. */
export const beforeCleanUp = (
  { text, forgets }: Before,
  ids: string[]
): string[] =>
  asLines([
    ...READ,
    ...refuse(undefined),
    `if (${json(ids)}.some((name) => isEmpty(name) || ${UNSAFE}.test(read(name)))) {`,
    '  console.log("Not sent: this run has no safe id of such a record.");',
    "  pm.execution.skipRequest();",
    "} else {",
    ...[
      ...guard(namesIn(text)),
      ...forms(text),
      ...recordedBraces(text),
      ...withoutCookies(forgets),
    ].map((line) => `  ${line}`),
    "}",
  ]);

export const afterCleanUp = (newest: Wanted[]): string[] =>
  asLines([
    STATUS,
    `const isRight = ${IS_SUCCESS};`,
    statusTest("The record is deleted"),
    ...(newest.length === 0 ? [] : [...KEEP, ...ANSWER, ...renewing(newest)]),
  ]);
