// Pure: what the description of an API (openapi.ts) needs of each recorded call: the kinds of its bodies, the names of its parameters, and why
// it cannot be described at all.

import { formFields, isObject, parseJson, safeDecode } from "./correlate.ts";
import { originOf } from "./har.ts";
import {
  ASP_NET_TOKEN,
  CSRF,
  isContentHeader,
  isSecretWhateverValue,
  ruleOf,
} from "./headers.ts";
import { maskFields, maskHeader, maskName } from "./openapi-names.ts";
import type { HasSecret } from "./openapi-names.ts";
import type { Template } from "./openapi-paths.ts";
import { isValueName, schemaOf } from "./openapi-schema.ts";
import type { Schema } from "./openapi-schema.ts";
import type { Entry, Json, NamedValue, Step } from "./types.ts";

/** The body of a request or an answer. `json` is its value, also for a form. Without it only the type is known, and `isLost` says that Chrome did not record it. */
export interface Payload {
  type: string;
  json?: Json | undefined;
  isForm: boolean;
  /** The names of the fields that are files. */
  files: string[];
  isLost: boolean;
}
/**
 * A recorded call. `index` is its place in the recording, and `sent` and `answer` are null when there was no body. `query` are the names in its
 * query. A name with a secret is empty, also in the headers of `step`, and a server with one has no `origin`.
 */
export interface ReadCall {
  step: Step;
  index: number;
  origin: string | null;
  segments: string[];
  query: string[];
  sent: Payload | null;
  answer: Payload | null;
}
/** A call with the path that the file has for it. `recording` is the number of its recording, and `operation` is the method with that path, the name of the operation in what is said about it. */
export interface Call extends ReadCall {
  recording: number;
  template: Template;
  operation: string;
}
/** One name in the query or the headers of some calls. */
export interface Named {
  name: string;
  isInEach: boolean;
  isRepeated: boolean;
}

const METHODS = new Set([
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "TRACE",
]);
const ANY_TYPE = "*/*";
const MEDIA_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/u;
const JSON_TYPE = /[/+]json$/u;
const GRAPHQL_TEXT =
  /^(?:\s|#[^\n]*\n)*(?:\{|(?:query|mutation|subscription|fragment)\b[^{]*\{)/u;
const NO_BODY = new Set([204, 205, 304]);
const FIRST_STATUS = 100;
const LAST_STATUS = 599;

export const compare = (a: string, b: string): number =>
  Number(a > b) - Number(a < b);

// ---------- bodies ----------

const headerOf = ({ headers }: Step, wanted: string): string =>
  headers.find(({ name }) => name.toLowerCase() === wanted)?.value ?? "";

const mediaType = (text: string): string => {
  const [type = ""] = text.toLowerCase().split(";");
  return MEDIA_TYPE.test(type.trim()) ? type.trim() : ANY_TYPE;
};

// formFields() leaves the files out. The first line of a multipart body is what stands between its parts.
const fileNames = (body: string): string[] => {
  const [line = ""] = body.split("\r\n", 1);
  return body.split(line).flatMap((part) => {
    const [head = ""] = part.split("\r\n\r\n", 1);
    const name = /\bname="(?<name>[^"]*)"/iu.exec(head)?.groups?.name;
    return name && /\bfilename\*?=/iu.test(head) ? [name] : [];
  });
};

const payload = (type: string, more: Partial<Payload> = {}): Payload => ({
  type: mediaType(type),
  isForm: false,
  files: [],
  isLost: false,
  ...more,
});

const sentBy = (step: Step): Payload | null => {
  const type = headerOf(step, "content-type");
  if (!step.body) {
    // Only an upload has a multipart type. Chrome can leave out its body and its length.
    return Number(headerOf(step, "content-length")) > 0 ||
      mediaType(type).startsWith("multipart/")
      ? payload(type, { isLost: true })
      : null;
  }
  const form = formFields(step);
  if (form === null) {
    const json = JSON_TYPE.test(mediaType(type))
      ? parseJson(step.body)
      : undefined;
    return payload(type, { json });
  }
  const files = form.encoded ? [] : fileNames(step.body);
  const values = new Map<string, string[]>(files.map((name) => [name, [""]]));
  for (const { name, value } of form.fields.filter((field) => field.name)) {
    values.set(name, [...(values.get(name) ?? []), value]);
  }
  const json = Object.fromEntries(
    [...values].map(([name, all]): [string, Json] => [
      name,
      all.length === 1 ? "" : all.map(() => ""),
    ])
  );
  return payload(type, { json, isForm: true, files });
};

const answerTo = (step: Step, entry: Entry): Payload | null => {
  const { size = 0, mimeType = "" } = entry.response?.content ?? {};
  if (step.method === "HEAD" || NO_BODY.has(step.status)) {
    return null;
  }
  if (step.bodyLost) {
    return payload(mimeType, { isLost: true });
  }
  // A body that is no text has only its size here.
  if (!step.responseBody) {
    return size > 0 ? payload(mimeType) : null;
  }
  const json = JSON_TYPE.test(mediaType(mimeType))
    ? parseJson(step.responseBody)
    : undefined;
  return payload(mimeType, { json });
};

const masked = (body: Payload | null, hasSecret: HasSecret): Payload | null =>
  body === null
    ? null
    : {
        ...body,
        type: hasSecret(body.type) ? ANY_TYPE : body.type,
        json:
          body.json === undefined
            ? undefined
            : maskFields(body.json, hasSecret),
      };

export const readCall = (
  step: Step,
  entry: Entry,
  index: number,
  hasSecret: HasSecret
): ReadCall => {
  const { host, pathname, searchParams } = new URL(step.url);
  return {
    step: {
      ...step,
      headers: step.headers.map((header) => maskHeader(header, hasSecret)),
    },
    index,
    origin: hasSecret(host) ? null : originOf(step.url),
    segments: pathname.split("/").map(safeDecode),
    query: [...searchParams.keys()].map((name) => maskName(name, hasSecret)),
    sent: masked(sentBy(step), hasSecret),
    answer: masked(answerTo(step, entry), hasSecret),
  };
};

/** The schema of `payloads`, which have one type. Undefined when one of them could not be read. */
export const payloadSchema = (payloads: Payload[]): Schema | undefined => {
  const seen = payloads.filter(({ isLost }) => !isLost);
  const values = seen.flatMap(({ json }) => (json === undefined ? [] : [json]));
  if (values.length === 0 || values.length < seen.length) {
    return undefined;
  }
  const files = new Set(seen.flatMap((one) => one.files));
  const schema = seen.some(({ isForm }) => isForm)
    ? schemaOf(values, isValueName)
    : schemaOf(values);
  const { properties, additionalProperties } = schema;
  if (files.size === 0) {
    return schema;
  }
  return {
    ...schema,
    ...(additionalProperties === undefined ? {} : { additionalProperties: {} }),
    ...(properties === undefined
      ? {}
      : {
          properties: Object.fromEntries(
            Object.entries(properties).map(([name, field]) => [
              name,
              files.has(name) ? {} : field,
            ])
          ),
        }),
  };
};

// ---------- parameters ----------

/** True for the name of a token that belongs to a page, and not to a person. */
export const isCsrf = (name: string): boolean =>
  CSRF.test(name) || ASP_NET_TOKEN.test(name);
/** True for a header that says who is calling. */
export const isSignInHeader = (name: string): boolean =>
  isSecretWhateverValue(name) && !isCsrf(name);
/** True for a header that the page added and that says nothing about who is calling or which kind of text is sent. */
export const isPagesHeader = (header: NamedValue): boolean => {
  const rule = ruleOf(header);
  return (
    !isContentHeader(header.name) &&
    !isValueName(header.name) &&
    !isSignInHeader(header.name) &&
    rule !== "browser" &&
    typeof rule === "string"
  );
};

/** The names that `namesOf` finds in each of `calls`, sorted. */
export const namedIn = (
  calls: Call[],
  namesOf: (call: Call) => string[]
): Named[] => {
  const found = calls.map(namesOf);
  return [...new Set(found.flat())].toSorted(compare).map((name) => {
    const counts = found.map(
      (names) => names.filter((other) => other === name).length
    );
    return {
      name,
      isInEach: !counts.includes(0),
      isRepeated: counts.some((count) => count > 1),
    };
  });
};

// ---------- what cannot be described ----------

const isGraphql = ({ step, segments }: ReadCall): boolean => {
  const { searchParams } = new URL(step.url);
  const body = parseJson(step.body);
  const isOperation = (value: unknown): boolean =>
    isObject(value) &&
    ((typeof value.query === "string" && GRAPHQL_TEXT.test(value.query)) ||
      (typeof value.operationName === "string" &&
        ["query", "variables", "extensions"].some((name) =>
          Object.hasOwn(value, name)
        )));
  return (
    /^graphql$/iu.test(segments.at(-1) ?? "") ||
    GRAPHQL_TEXT.test(searchParams.get("query") ?? "") ||
    [body].flat().some(isOperation)
  );
};

/** The method as it can be said. Only one that OpenAPI has is named: a file can have any text there, also a secret. */
export const methodName = ({ step }: ReadCall): string =>
  METHODS.has(step.method) ? step.method : "A call to";

/** Why a call is not in the file, or undefined. */
export const whyLeftOut = (call: ReadCall): string | undefined => {
  const { leftOut, status, method } = call.step;
  if (leftOut !== null) {
    return leftOut;
  }
  if (isGraphql(call)) {
    return "GraphQL has one address for all its calls, and OpenAPI describes a call by its address";
  }
  if (!METHODS.has(method)) {
    return "OpenAPI has no such method";
  }
  return status < FIRST_STATUS || status > LAST_STATUS
    ? "it got no answer"
    : undefined;
};
