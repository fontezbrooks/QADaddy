// Pure: the links of the description of an API (openapi.ts). A link says which value of an answer goes into which parameter of a later call. The
// place of the value is a pointer into the answer, so it is only written when each name in it is in the schema of the answer.

import { formFields, isObject } from "./correlate.ts";
import {
  compare,
  isPagesHeader,
  payloadSchema,
  queryNames,
} from "./openapi-calls.ts";
import type { Call, Payload } from "./openapi-calls.ts";
import { isValueName } from "./openapi-schema.ts";
import type { Schema } from "./openapi-schema.ts";
import type { Json, JsonPath, Link } from "./types.ts";

export interface ApiLink {
  operationId: string;
  parameters: Record<string, string>;
}
/** The calls of one recording by their place in it, with its links. */
export interface LinkedCalls {
  calls: Map<number, Call>;
  links: Link[];
}
/** Where a link leads: the key of its parameter, or null when OpenAPI has none for it. `label` names the place in a sentence. */
interface Goal {
  key: string | null;
  label: string;
}
/** The schema that the file has for the body of a call or of its answer. */
type SchemaFor = (call: Call, part: "sent" | "answer") => Schema | undefined;
export interface Operations {
  schemaFor: SchemaFor;
  ids: Map<string, string>;
  spelling: Map<string, string>;
}

/** The key of the links of one answer. */
export const answerKey = (operation: string, status: number): string =>
  `${status} ${operation}`;

const schemaKey = (call: Call, part: "sent" | "answer"): string => {
  const status = part === "answer" ? call.step.status : 0;
  return `${part} ${call[part]?.type} ${answerKey(call.operation, status)}`;
};
/** The schemas of `calls`. Each one is worked out once: a recording can have thousands of links from the same list. */
export const schemasOf = (calls: Call[]): SchemaFor => {
  const payloads = new Map<string, Payload[]>();
  for (const call of calls) {
    for (const part of ["sent", "answer"] as const) {
      const body = call[part];
      const key = schemaKey(call, part);
      const same = payloads.get(key) ?? [];
      payloads.set(key, same);
      if (body !== null) {
        same.push(body);
      }
    }
  }
  const schemas = new Map(
    [...payloads].map(([key, same]) => [key, payloadSchema(same)])
  );
  return (call, part) => schemas.get(schemaKey(call, part));
};

/** True when each name in `path` is a field of `schema`, and no key of a map. */
const isNamed = (path: JsonPath, schema: Schema | undefined): boolean => {
  let at = schema;
  for (const part of path) {
    if (typeof part === "number") {
      at = at?.items;
    } else {
      const fields = at?.properties ?? {};
      at = Object.hasOwn(fields, part) ? fields[part] : undefined;
    }
  }
  return at !== undefined;
};

const valueAt = (value: Json | undefined, path: JsonPath): unknown => {
  let at: unknown = value;
  for (const part of path) {
    if (Array.isArray(at) && typeof part === "number") {
      at = at[part];
    } else {
      at =
        isObject(at) && typeof part === "string" && Object.hasOwn(at, part)
          ? at[part]
          : undefined;
    }
  }
  return at;
};

/** The expression for the value at `path` in an answer, or undefined. The place in a list is a matter of the recording, so the first item is taken. */
const expressionOf = (
  path: JsonPath,
  answer: Json | undefined,
  schema: Schema | undefined
): string | undefined => {
  const first = path.map((part) => (typeof part === "number" ? 0 : part));
  const value = valueAt(answer, first);
  const isThere = typeof value === "string" || typeof value === "number";
  if (!isThere || !isNamed(first, schema)) {
    return undefined;
  }
  const pointer = first
    .map(
      (part) => `/${String(part).replaceAll("~", "~0").replaceAll("/", "~1")}`
    )
    .join("");
  return pointer === "" ? "$response.body" : `$response.body#${pointer}`;
};

const bodyLabel = (path: JsonPath, schema: Schema | undefined): string => {
  if (path.length === 0 || !isNamed(path, schema)) {
    return "a field in its body";
  }
  const name = path
    .map((part) => (typeof part === "number" ? "[]" : `.${part}`))
    .join("");
  return `its body field ${name.replace(/^\./u, "")}`;
};

/** Where `link` leads in `call`. */
const goalOf = (
  link: Link,
  call: Call,
  { schemaFor, spelling }: Operations
): Goal => {
  if (link.where === "path") {
    const name = call.template.parameters[link.at] ?? "";
    return { key: `path.${name}`, label: `{${name}}` };
  }
  if (link.where === "query") {
    const name = queryNames(call)[link.at] ?? "";
    return isValueName(name)
      ? { key: null, label: "a parameter of its query" }
      : { key: `query.${name}`, label: `its query parameter ${name}` };
  }
  if (link.where === "header") {
    const header = call.step.headers[link.at] ?? { name: "", value: "" };
    const name = spelling.get(header.name.toLowerCase()) ?? "";
    const isParameter = link.prefix === "" && isPagesHeader(header);
    return isValueName(name)
      ? { key: null, label: "a header" }
      : {
          key: isParameter ? `header.${name}` : null,
          label: `its header ${name}`,
        };
  }
  const schema = schemaFor(call, "sent");
  if (link.where === "body") {
    return { key: null, label: bodyLabel(link.at, schema) };
  }
  const name = formFields(call.step)?.fields[link.at]?.name ?? "";
  return {
    key: null,
    label: isNamed([name], schema)
      ? `its form field ${name}`
      : "a field in its form",
  };
};

/** What one answer gives to one later call: the expressions by the key of the parameter. */
interface Pair {
  from: Call;
  to: Call;
  given: Map<string, string>;
}
/** The ids that both addresses have under one name. Without the one of the room, the link from a new invite would lead to an invite of any room. */
const sharedIds = (from: Call, to: Call): [string, string][] =>
  to.template.parameters.flatMap((name, place): [string, string][] => {
    const same = from.template.parameters.indexOf(name);
    return name !== undefined &&
      same !== -1 &&
      from.segments[same] === to.segments[place]
      ? [[`path.${name}`, `$request.path.${name}`]]
      : [];
  });
const pairsOf = (
  { calls, links }: LinkedCalls,
  operations: Operations
): { pairs: Pair[]; notes: string[] } => {
  const pairs = new Map<string, Pair>();
  const notes: string[] = [];
  for (const link of links) {
    const from = calls.get(link.fromStep);
    const to = calls.get(link.toStep);
    if (from === undefined || to === undefined) {
      continue;
    }
    const { key, label } = goalOf(link, to, operations);
    const source = `comes from the answer of ${from.operation}`;
    if (key === null) {
      notes.push(
        `${to.operation}: the value of ${label} ${source}. OpenAPI has no link for that.`
      );
      continue;
    }
    const expression = expressionOf(
      link.fromPath,
      from.answer?.json,
      operations.schemaFor(from, "answer")
    );
    if (expression === undefined) {
      notes.push(
        `${to.operation}: ${label} ${source}, from a place that the file cannot name.`
      );
      continue;
    }
    const place = `${link.fromStep} ${link.toStep}`;
    const pair = pairs.get(place) ?? { from, to, given: new Map() };
    // A name that is twice in the query gets the first value.
    pair.given.set(key, pair.given.get(key) ?? expression);
    pairs.set(place, pair);
  }
  return { pairs: [...pairs.values()], notes };
};

/** The links of each answer, by answerKey(), and what could not be one. */
export const apiLinks = (
  recordings: LinkedCalls[],
  operations: Operations
): { links: Map<string, ApiLink[]>; notes: string[] } => {
  const found = recordings.map((one) => pairsOf(one, operations));
  // answer -> its links as text, so that the same one from two calls is there once
  const texts = new Map<string, Set<string>>();
  for (const { from, to, given } of found.flatMap(({ pairs }) => pairs)) {
    const parameters = new Map([...sharedIds(from, to), ...given]);
    const key = answerKey(from.operation, from.step.status);
    const link: ApiLink = {
      operationId: operations.ids.get(to.operation) ?? "",
      parameters: Object.fromEntries(
        [...parameters].toSorted(([a], [b]) => compare(a, b))
      ),
    };
    texts.set(key, (texts.get(key) ?? new Set()).add(JSON.stringify(link)));
  }
  return {
    links: new Map(
      [...texts].map(([key, all]) => [
        key,
        [...all].toSorted(compare).map((text): ApiLink => JSON.parse(text)),
      ])
    ),
    notes: found.flatMap(({ notes }) => notes),
  };
};
