// Pure: the JSON Schema of the values that were seen at one place, for the description of an API (openapi.ts). It holds kinds and names, never a
// value, and a name that is itself a value, such as an id that a record stands under, is none of them.

import { isObject } from "./correlate.ts";
import { isIdName, isUnderOwnName } from "./fields.ts";
import type { Json } from "./types.ts";
import { isOrdinary } from "./words.ts";

/** What is used of JSON Schema. Without a `type` it is anything. */
export interface Schema {
  type?: string | string[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: Schema;
}
type Fields = Record<string, Json>;

const MAX_DEPTH = 20;

export const isFields = (value: Json): value is Fields => isObject(value);
const kindOf = (value: Json): string => {
  if (value === null) {
    return "null";
  }
  return Array.isArray(value) ? "array" : typeof value;
};

/** True for a name in a query or a form that is, or has in it, a value: `filter[name]` and `user.name` have none, and `seat[42]` has one. */
export const isValueName = (name: string): boolean => {
  const parts = name.split(/[[\].]/u).filter(Boolean);
  return parts.length === 0 || parts.some(isIdName);
};

// "anna" and "bob" with a record of one kind under each. Such a pair as "billing" and "shipping" has ordinary names, and stays.
const areNamesOfRecords = (object: Fields): boolean => {
  const kinds = new Set(
    Object.values(object).map((value) =>
      isFields(value) ? JSON.stringify(Object.keys(value).toSorted()) : ""
    )
  );
  return (
    Object.keys(object).length > 1 &&
    kinds.size === 1 &&
    !kinds.has("") &&
    !kinds.has("[]") &&
    !Object.keys(object).every(isOrdinary)
  );
};

const isMap = (object: Fields, isValue: (name: string) => boolean): boolean => {
  const entries = Object.entries(object);
  return (
    entries.some(([name]) => isValue(name)) ||
    (entries.length > 0 && entries.every(isUnderOwnName)) ||
    areNamesOfRecords(object)
  );
};

/** The schema of all of `values`. `isValue` says which names are no names: one of them makes a map of every object at its place. */
export const schemaOf = (
  values: Json[],
  isValue: (name: string) => boolean = isIdName,
  depth = 0
): Schema => {
  if (depth >= MAX_DEPTH || values.length === 0) {
    return {};
  }
  const below = (found: Json[]): Schema => schemaOf(found, isValue, depth + 1);
  const kinds = [...new Set(values.map(kindOf))].toSorted();
  const [kind = ""] = kinds;
  const type = kinds.length === 1 ? kind : kinds;
  const items = values.flatMap((value) => (Array.isArray(value) ? value : []));
  const objects = values.filter(isFields);
  const ofList = items.length === 0 ? {} : { items: below(items) };
  if (objects.some((object) => isMap(object, isValue))) {
    const found = objects.flatMap((object) => Object.values(object));
    return { type, ...ofList, additionalProperties: below(found) };
  }
  // name -> what stands under it in each object that has it
  const fields = new Map<string, Json[]>();
  for (const [name, value] of objects.flatMap((one) => Object.entries(one))) {
    const found = fields.get(name) ?? [];
    found.push(value);
    fields.set(name, found);
  }
  const names = [...fields.keys()].toSorted();
  const required = names.filter(
    (name) => fields.get(name)?.length === objects.length
  );
  return {
    type,
    ...ofList,
    ...(names.length === 0
      ? {}
      : {
          properties: Object.fromEntries(
            names.map((name) => [name, below(fields.get(name) ?? [])])
          ),
        }),
    ...(required.length === 0 ? {} : { required }),
  };
};

const namesIn = (schema: Schema | undefined): string[] =>
  schema === undefined
    ? []
    : [
        ...namesIn(schema.items),
        ...namesIn(schema.additionalProperties),
        ...Object.entries(schema.properties ?? {}).flatMap(([name, field]) => [
          name,
          ...namesIn(field),
        ]),
      ];
/** The names of fields that the schemas of `values` show. */
export const fieldNamesOf = (values: Json[]): Set<string> =>
  new Set(values.flatMap((value) => namesIn(schemaOf([value]))));
