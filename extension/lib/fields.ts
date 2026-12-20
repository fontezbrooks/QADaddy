// Pure: the fields of recorded JSON answers, as shapes, and the helper with which the Playwright test compares
// an answer to one. A shape holds names and types, never a value:
//   'string', 'number', 'boolean'   a value of that type
//   'any'                           there, of any type: null was recorded, or two types
//   'object'                        an object whose names are ids or dates, so they are not looked at
//   [shape], []                     a list, with the shape of its items when one was recorded
//   { name: shape }                 an object with these fields, and maybe others

import { expected, isIdLike, isObject, parseJson } from "./correlate.ts";
import type { Json, Shape, Step } from "./types.ts";

// The place of a whole answer in a failure and in "Fields not to check". A field has a path: data.list[].id.
const WHOLE = "the response";
const FIELD_NAME = /^[@$_A-Za-z][\w$-]*$/u;
// The fields that name a record.
const NAMING_FIELDS = ["id", "key", "name", "slug", "username"];

const kindOf = (value: Json): string => {
  if (value === null) {
    return "null";
  }
  return Array.isArray(value) ? "list" : typeof value;
};

// What redact.ts puts in the place of a token. Its digits are in one place, but the token it replaced was an id.
const STAND_IN = /qadaddy-redacted-\d/u;

// "addressLine1" is id-like too, but its digits are in one place. In an id they are not.
export const isIdName = (name: string): boolean =>
  !FIELD_NAME.test(name) ||
  (isIdLike(name) && (STAND_IN.test(name) || name.split(/\d+/u).length !== 2));

export const isUnderOwnName = ([name, value]: [string, unknown]): boolean =>
  isObject(value) && NAMING_FIELDS.some((field) => value[field] === name);

/** True for an object that is used as a lookup: { [id]: record }. Another run has other names in it. */
const isLookup = (object: Record<string, unknown>): boolean => {
  const entries = Object.entries(object);
  return (
    entries.some(([name]) => isIdName(name)) ||
    (entries.length > 0 && entries.every(isUnderOwnName))
  );
};

const below = (path: string, name: string): string =>
  path === "" ? name : `${path}.${name}`;

/** What a test does not look for: the fields at these paths, and those with these names wherever they are. */
interface Skipped {
  paths: Set<string>;
  names: Set<string>;
}

// The shape of the values recorded at one place: the items of a list, or the answers to one call.
const shapeOf = (values: Json[], path: string, skipped: Skipped): Shape => {
  const kinds = new Set(values.map(kindOf));
  const kind = expected([...kinds][0], "a recorded value");
  if (kinds.size > 1 || kind === "null") {
    return "any";
  }
  if (kind === "list") {
    const items = values.flat();
    return items.length === 0 || skipped.paths.has(`${path}[]`)
      ? []
      : [shapeOf(items, `${path}[]`, skipped)];
  }
  if (kind !== "object") {
    return kind;
  }
  const objects = values.flatMap((value) => (isObject(value) ? [value] : []));
  if (objects.some(isLookup)) {
    return "object";
  }
  const names = Object.keys(expected(objects[0], "a recorded object")).filter(
    (name) =>
      objects.every((object) => Object.hasOwn(object, name)) &&
      !skipped.names.has(name) &&
      !skipped.paths.has(below(path, name))
  );
  return Object.fromEntries(
    names.map((name) => [
      name,
      shapeOf(
        objects.map((object) =>
          expected(object[name], "a field that every object has")
        ),
        below(path, name),
        skipped
      ),
    ])
  );
};

/** "data.image, data.list[].url" as a list of paths. */
export const parseFields = (text: string): string[] => [
  ...new Set(
    text
      .split(",")
      .map((path) => path.trim())
      .filter(Boolean)
  ),
];

// Steps with the same request and status are one call. What only some of its answers had is not always there.
const callKey = ({ method, url, body, status }: Step): string =>
  JSON.stringify([method, url, body, status]);

// Playwright follows a redirect, so the test sees another answer than the recorded one.
const isRedirect = ({ status }: Step): boolean =>
  status >= 300 && status < 400 && status !== 304;

/** The shape of the answer of each step, without the fields at the paths `skipFields` and those named `names`. Null for a step whose answer is not checked. */
export const responseShapes = (
  steps: Step[],
  skipFields: string[] = [],
  names: string[] = []
): (Shape | null)[] => {
  const skipped = { paths: new Set(skipFields), names: new Set(names) };
  if (skipped.paths.has(WHOLE)) {
    return steps.map(() => null);
  }
  // call -> the JSON values it was answered with
  const answers = new Map<string, Json[]>();
  const keys = steps.map((step) => {
    const value =
      step.leftOut || isRedirect(step)
        ? undefined
        : parseJson(step.responseBody);
    if (value === undefined) {
      return null;
    }
    const key = callKey(step);
    answers.set(key, [...(answers.get(key) ?? []), value]);
    return key;
  });
  const shapes = new Map(
    [...answers].map(([key, values]) => [key, shapeOf(values, "", skipped)])
  );
  return keys.map((key) => {
    const shape =
      key === null ? "any" : expected(shapes.get(key), "a shape for each call");
    return shape === "any" ? null : shape;
  });
};

/** The shape that the answers of `members`, places in `steps`, have in common, when a test cannot tell which of them it gets. */
export const sharedShape = (
  steps: Step[],
  members: number[],
  skipFields: string[] = []
): Shape | null => {
  const keys = new Set(
    members.map((index) =>
      callKey(expected(steps[index], "a step at this place"))
    )
  );
  const alike = steps
    .filter((step) => keys.has(callKey(step)))
    .map((step) => ({ ...step, method: "", url: "", body: null, status: 0 }));
  return (
    responseShapes(alike, skipFields).find((shape) => shape !== null) ?? null
  );
};

/** The helper of the generated test, as lines of TypeScript. */
export const FIELD_CHANGES = [
  "// What changed since the recording: a field that is gone, or has another type. Values are not compared and not shown.",
  "// `found` is every value at one place: one, or one per list item. One item that has the field is enough, because a list can hold other kinds too.",
  "function fieldChanges(found: unknown[], recorded: any, path: string): string[] {",
  "  if (found.length === 0 || recorded === 'any') return [];",
  "  const kindOf = (value: unknown) => (value === null ? (path === '' ? 'not JSON' : 'null') : Array.isArray(value) ? 'list' : typeof value);",
  "  const kind = Array.isArray(recorded) ? 'list' : typeof recorded === 'string' ? recorded : 'object';",
  "  // PHP writes an object without fields as [].",
  "  const isSame = (value: unknown) => kindOf(value) === kind || (kindOf(value) === 'object' && kind === 'list' && recorded.length === 0);",
  "  const same: any[] = found.filter(isSame);",
  `  if (same.length === 0) return [\`\${path || ${JSON.stringify(WHOLE)}} is \${[...new Set(found.map(kindOf))].join(' or ')}, recorded as \${kind}\`];`,
  "  if (typeof recorded === 'string') return [];",
  `  if (kind === 'list') return recorded.length === 0 ? [] : fieldChanges(same.flat(), recorded[0], \`\${path}[]\`);`,
  "  return Object.entries(recorded).flatMap(([name, shape]) => {",
  `    const place = path === '' ? name : \`\${path}.\${name}\`;`,
  "    const having = same.filter((value) => Object.hasOwn(value, name));",
  `    return having.length === 0 ? [\`\${place} is missing\`] : fieldChanges(having.map((value) => value[name]), shape, place);`,
  "  });",
  "}",
  "",
];
