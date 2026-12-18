// Pure: which recorded calls are equal, and how the browser test tells calls with one name apart. A name is the method, the
// address without its query, and for GraphQL the operation. A page can send several calls with one name at once, with
// other variables and other answers.

import { SECRET_FIELD, secretFields } from "./codegen.ts";
import {
  expected,
  formFields,
  isIdLike,
  isLinkable,
  isObject,
  isQueryHash,
  leaves,
  parseJson,
} from "./correlate.ts";
import type { JsonScalar, Link, Step } from "./types.ts";

const OPERATION_NAME = /^\w+$/u;
// What another run has another one of: a date, a time, the seconds since 1970, a long random number.
const IS_TIME =
  /\d{4}-\d\d-\d\d|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\d{1,2}:\d\d|^1\d{9}(?:\d{3})?$|^0\.\d{8,}$/u;
const HAS_UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu;
const IS_PLACE_IN_LIST = /cursor|(?:^|\.)(?:after|before)$/iu;
// redact.ts puts it where a secret was
const STAND_IN = /qadaddy-redacted-\d/u;
const CHANGES = "~";
const MAX_TEXT = 60;

export const withoutQuery = (url: string): string =>
  `${new URL(url).origin}${new URL(url).pathname}`;
export const operationOf = (step: Step): string => {
  const json = parseJson(step.body);
  const name = isObject(json) ? json.operationName : undefined;
  return typeof name === "string" && OPERATION_NAME.test(name)
    ? ` ${name}`
    : "";
};
export const callOf = (step: Step): string =>
  `${step.method} ${withoutQuery(step.url)}${operationOf(step)}`;
// As isCall() of the test sees it: a wanted call without an operation can be any call to that address.
const hasNameOf = (wanted: Step, other: Step): boolean =>
  callOf(other) === callOf(wanted) ||
  (operationOf(wanted) === "" &&
    `${other.method} ${withoutQuery(other.url)}` === callOf(wanted));

// A long text, such as a GraphQL query, stands in the test as a number that is made of it. short() of ASKS_FOR does the same.
const short = (text: string): string =>
  text.length <= MAX_TEXT
    ? text
    : `#${[...text].reduce((sum, char) => (sum * 31 + expected(char.codePointAt(0), "the number of a character")) % 4_294_967_291, 7)}`;

/** What a call asks for, as a Map: "?type" for the query of the address, "variables.type" for a JSON body, "type" for a form. */
const asked = (step: Step): Map<string, string> => {
  const found = new Map<string, string>();
  const add = (path: string, value: JsonScalar | undefined): void => {
    if (value !== null && value !== undefined) {
      found.set(
        path,
        found.has(path) ? `${found.get(path)},${value}` : String(value)
      );
    }
  };
  for (const [name, value] of new URL(step.url).searchParams) {
    add(`?${name}`, value);
  }
  const json = parseJson(step.body);
  const form = json === undefined ? (formFields(step)?.fields ?? []) : [];
  if (json !== undefined) {
    for (const { path, value } of leaves(json)) {
      add(path.join("."), value);
    }
  }
  for (const { name, value } of form) {
    add(name, value);
  }
  if (json === undefined && form.length === 0 && step.body) {
    add("", step.body);
  }
  return found;
};

/** How the test tells a call from others, see comparedCalls(). */
export interface ToldApart {
  like: Record<string, string>;
  unlike: Record<string, string>[];
  mixed: number[];
}
export interface ComparedCalls {
  keyOf: (index: number) => string;
  timerKeyOf: (index: number) => string;
  hasNameOf: (index: number, other: number) => boolean;
  toldApart: (index: number, others: number[]) => ToldApart;
}

/**
 * The recorded calls `steps`, compared. `ownIds` are the ids that each run has others of, and `typed` what was typed as a secret.
 * keyOf(index): equal for two calls that ask for the same. Dates, times and random values do not count.
 * timerKeyOf(index): the same, without the numbers: a page that asks again by a timer can count its calls.
 * toldApart(index, others): how the test tells the call from `others`, as { like, unlike, mixed }. `like` holds what it asks for, as
 * { path: text }, and `unlike` the same for each other call. Only what stays the same in another run is used, and no secret. `mixed` are
 * those of `others` that look the same then.
 */
export const comparedCalls = (
  steps: Step[],
  links: Link[],
  {
    ownIds = new Set(),
    typed = [],
  }: { ownIds?: Set<string>; typed?: string[] } = {}
): ComparedCalls => {
  const firstSeen = new Map<string, number>();
  for (const [index, step] of steps.entries()) {
    for (const { value } of leaves(parseJson(step.responseBody))) {
      if (isLinkable(value) && !firstSeen.has(String(value))) {
        firstSeen.set(String(value), index);
      }
    }
  }
  const secrets = [
    ...new Set([
      ...secretFields(steps, links).map(({ value }) => value),
      ...typed,
    ]),
  ];
  const all = steps.map(asked);
  const stepAt = (index: number): Step =>
    expected(steps[index], "a call at this place");
  const askedBy = (index: number): Map<string, string> =>
    expected(all[index], "a call at this place");
  const keyOf = (index: number): string =>
    expected(keys[index], "a call at this place");

  const isHash = (path: string): boolean =>
    isQueryHash({ path: path.split(".") });
  const isReturned = (value: string, index: number): boolean =>
    (firstSeen.get(value) ?? Infinity) < index;
  // A random value is an id that no answer gave before.
  const isNoise = (path: string, value: string, index: number): boolean =>
    !isHash(path) &&
    !isReturned(value, index) &&
    (IS_TIME.test(value) || isIdLike(value));
  const isSecret = (path: string, value: string): boolean =>
    SECRET_FIELD.test(path) ||
    STAND_IN.test(value) ||
    secrets.some((secret) => value.includes(secret));
  // The test reads JSON and plain forms, no files and no other text.
  const isReadable = steps.map(
    (step) =>
      parseJson(step.body) !== undefined || formFields(step)?.encoded === true
  );
  const isStable = (path: string, value: string, index: number): boolean =>
    (isReadable[index] || path.startsWith("?")) &&
    !isNoise(path, value, index) &&
    !isSecret(path, value) &&
    !IS_PLACE_IN_LIST.test(path) &&
    !ownIds.has(value) &&
    !(HAS_UUID.test(value) && !isIdLike(value)) &&
    ![...ownIds].some((id) => value.includes(id));

  const keys = steps.map((step, index) =>
    JSON.stringify([
      callOf(step),
      ...[...askedBy(index)]
        .map(([path, value]): [path: string, value: string] => [
          path,
          isNoise(path, value, index) ? CHANGES : value,
        ])
        .toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ])
  );
  const timerKeys = keys.map((key) =>
    key.replaceAll(/"-?\d+(?:\.\d+)?"/gu, `"${CHANGES}"`)
  );

  // The paths that differ between two calls and stay as they are in both, the plainest values first.
  const rankOf = (path: string, index: number): number => {
    const value = askedBy(index).get(path) ?? "";
    if (isReturned(value, index)) {
      return 2;
    }
    return value.length > MAX_TEXT ? 1 : 0;
  };
  const isSteady = (path: string, index: number): boolean => {
    const value = askedBy(index).get(path);
    return value === undefined || isStable(path, value, index);
  };
  const differing = (a: number, b: number): string[] =>
    [...new Set([...askedBy(a).keys(), ...askedBy(b).keys()])].filter(
      (path) =>
        [a, b].every((index) => isSteady(path, index)) &&
        (askedBy(a).get(path) ?? "") !== (askedBy(b).get(path) ?? "")
    );

  // The fewest paths that tell a call from each of `others`.
  const likeOf = (index: number, others: number[]): Record<string, string> => {
    const open = others
      .map((other) => differing(index, other))
      .filter((paths) => paths.length > 0);
    const picked: string[] = [];
    while (open.some((paths) => !paths.some((path) => picked.includes(path)))) {
      const left = open.filter(
        (paths) => !paths.some((path) => picked.includes(path))
      );
      const weight = (path: string): number =>
        left.filter((paths) => paths.includes(path)).length -
        left.length * rankOf(path, index);
      const [first = "", ...more] = new Set(left.flat());
      let best = first;
      for (const path of more) {
        best = weight(path) > weight(best) ? path : best;
      }
      picked.push(best);
    }
    return Object.fromEntries(
      picked.map((path) => [path, short(askedBy(index).get(path) ?? "")])
    );
  };

  return {
    keyOf,
    timerKeyOf: (index) => expected(timerKeys[index], "a call at this place"),
    hasNameOf: (index, other) => hasNameOf(stepAt(index), stepAt(other)),
    toldApart: (index, others) => {
      const named = others.filter(
        (other) => other !== index && hasNameOf(stepAt(index), stepAt(other))
      );
      const apart = named.filter(
        (other) =>
          keyOf(other) !== keyOf(index) && differing(index, other).length > 0
      );
      const unlike = apart.map((other) =>
        JSON.stringify(
          likeOf(other, [index, ...named.filter((one) => one !== other)])
        )
      );
      return {
        like: likeOf(index, apart),
        unlike: [...new Set(unlike)].map((text) => JSON.parse(text)),
        mixed: named.filter((other) => !apart.includes(other)),
      };
    },
  };
};

// ---------- the helpers of the test ----------

export const IS_CALL = [
  "function isCall(request: Request, call: string): boolean {",
  "  const [method, address = '', operation] = call.split(' ');",
  "  if (request.method() !== method) return false;",
  "  const own = new URL(request.url());",
  "  const wanted = new URL(address);",
  "  const parts = own.pathname.split('/');",
  "  const wantedParts = wanted.pathname.split('/');",
  "  if (own.origin !== wanted.origin || parts.length !== wantedParts.length) return false;",
  "  const isSamePath = wantedParts.every((part, at) => part === '*' || part === parts[at]);",
  "  return isSamePath && (operation === undefined || operationOf(request) === operation);",
  "}",
  "",
  "function operationOf(request: Request): unknown {",
  "  try {",
  "    return JSON.parse(request.postData() ?? '')?.operationName;",
  "  } catch {",
  "    return undefined; // not JSON",
  "  }",
  "}",
  "",
];

export const ASKS_FOR = [
  '// Whether a request asks for this: { "?type": "a" } in its address, { "variables.type": "a" } in its JSON body. \'\' is for what is not there.',
  "// A long text stands here as a number that is made of it.",
  "function asksFor(request: Request, wanted: Record<string, string>): boolean {",
  "  const found = new Map<string, string>();",
  "  const add = (path: string, value: unknown) => {",
  `    if (value !== null && typeof value === 'object') for (const [key, item] of Object.entries(value)) add(path === '' ? key : \`\${path}.\${key}\`, item);`,
  `    else if (value !== null && value !== undefined) found.set(path, found.has(path) ? \`\${found.get(path)},\${value}\` : String(value));`,
  "  };",
  `  for (const [name, value] of new URL(request.url()).searchParams) add(\`?\${name}\`, value);`,
  "  const body = request.postData() ?? '';",
  "  try {",
  "    add('', JSON.parse(body));",
  "  } catch {",
  "    for (const [name, value] of new URLSearchParams(body)) add(name, value);",
  "  }",
  `  const short = (text: string) => (text.length <= ${MAX_TEXT} ? text : \`#\${[...text].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 4294967291, 7)}\`);`,
  "  return Object.entries(wanted).every(([path, value]) => short(found.get(path) ?? '') === value);",
  "}",
  "",
];
