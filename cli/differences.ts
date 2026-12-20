// Pure: which fields of an answer are not as recorded. The rules are those of the generated test (FIELD_CHANGES in fields.ts), which says it only
// when the status was right. Here it is also said for an answer with another status, and what is new is said too.

import { isObject } from "../extension/lib/correlate.ts";
import { isIdName } from "../extension/lib/fields.ts";
import type { Json, Shape } from "../extension/lib/types.ts";

/** The names that lead to a field. ANY stands for each item of a list. */
export type FieldPath = string[];
export const ANY = "[]";
export interface Difference {
  path: FieldPath;
  kind: "missing" | "type" | "new";
  /** The types that it has now, and the recorded one. */
  now?: string;
  recorded?: string;
}

const typeOf = (value: unknown, path: FieldPath): string => {
  if (value === null) {
    return path.length === 0 ? "not JSON" : "null";
  }
  return Array.isArray(value) ? "list" : typeof value;
};
const typeOfShape = (shape: Shape): string => {
  if (typeof shape === "string") {
    return shape;
  }
  return Array.isArray(shape) ? "list" : "object";
};

/** What is gone or has another type. `found` is every value at one place: one, or one for each item of a list. */
export const changedFields = (
  found: unknown[],
  recorded: Shape,
  path: FieldPath = []
): Difference[] => {
  if (found.length === 0 || recorded === "any") {
    return [];
  }
  const wanted = typeOfShape(recorded);
  const isEmptyList = Array.isArray(recorded) && recorded.length === 0;
  const same = found.filter((value) => {
    const type = typeOf(value, path);
    // PHP writes an object without fields as [].
    return type === wanted || (type === "object" && isEmptyList);
  });
  if (same.length === 0) {
    const types = new Set(found.map((value) => typeOf(value, path)));
    return [
      { path, kind: "type", now: [...types].join(" or "), recorded: wanted },
    ];
  }
  if (typeof recorded === "string") {
    return [];
  }
  if (Array.isArray(recorded)) {
    const [item] = recorded;
    return item === undefined
      ? []
      : changedFields(same.flat(), item, [...path, ANY]);
  }
  return Object.entries(recorded).flatMap(([name, shape]): Difference[] => {
    const place = [...path, name];
    const having = same.flatMap((value) =>
      isObject(value) && Object.hasOwn(value, name) ? [value[name]] : []
    );
    return having.length === 0
      ? [{ path: place, kind: "missing" }]
      : changedFields(having, shape, place);
  });
};

const valuesOf = (all: Record<string, unknown>[], name: string): unknown[] =>
  all.flatMap((value) => (Object.hasOwn(value, name) ? [value[name]] : []));

/** The fields that no recorded answer to this call had. Nothing is said of what stands in a new field. */
export const newFields = (
  found: unknown[],
  recorded: unknown[],
  path: FieldPath = []
): Difference[] => {
  const lists = recorded.filter((value) => Array.isArray(value));
  const objects = recorded.filter(isObject);
  const items = found.filter((value) => Array.isArray(value)).flat();
  const inLists =
    lists.flat().length === 0
      ? []
      : newFields(items, lists.flat(), [...path, ANY]);
  if (objects.length === 0) {
    return inLists;
  }
  const now = found.filter(isObject);
  const names = new Set(now.flatMap((value) => Object.keys(value)));
  const inObjects = [...names]
    // An id as a name is another one in each run.
    .filter((name) => !isIdName(name))
    .flatMap((name): Difference[] => {
      const before = valuesOf(objects, name);
      const place = [...path, name];
      return before.length === 0
        ? [{ path: place, kind: "new" }]
        : newFields(valuesOf(now, name), before, place);
    });
  return [...inLists, ...inObjects];
};

/** A path as the generated test writes it: data.list[].id */
export const pathText = (path: FieldPath): string => {
  const text = path.map((name) => (name === ANY ? ANY : `.${name}`)).join("");
  return text.replace(/^\./u, "") || "the whole answer";
};

/** The differences of one answer, those with which a test fails first. */
export const differencesOf = (
  now: Json,
  recorded: Json[],
  shape: Shape | null
): Difference[] => [
  ...(shape === null ? [] : changedFields([now], shape)),
  ...newFields([now], recorded),
];
