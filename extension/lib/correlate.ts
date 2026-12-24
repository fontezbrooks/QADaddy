// Pure: finds values in later requests that came from earlier responses.

import { pageInputs } from "./page-inputs.ts";
import type {
  Blocked,
  FormBody,
  FormField,
  Json,
  JsonPath,
  Leaf,
  Link,
  Place,
  Source,
  Step,
  Target,
} from "./types.ts";

/** `value`, which is always there by construction. Throws when it is not, so that a wrong assumption is seen at once. */
export const expected = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) {
    throw new Error(`Expected ${what}.`);
  }
  return value;
};

/** True for an object with fields: no list and not null. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MIN_NUMBER_DIGITS = 6;
const MIN_TOKEN_LENGTH = 12;
const LONG_NUMBER = new RegExp(`^\\d{${MIN_NUMBER_DIGITS},}$`, "u");
const TOKEN_CHARS = new RegExp(
  `^[A-Za-z0-9_.-]{${MIN_TOKEN_LENGTH},}={0,2}$`,
  "u"
);
// Also a base64 token ("+/9kPq2...=="), a URN and a "gid://shop/Product/1". URLs and timestamps have the same letters.
const LINKABLE_CHARS = new RegExp(
  `^[A-Za-z0-9_.~:+/-]{${MIN_TOKEN_LENGTH},}={0,2}$`,
  "u"
);
const URL_OR_TIME = /^(?:https?:|\d{4}-\d\d-\d\dT)/iu;
const hasLetterAndDigit = (text: string): boolean =>
  /\d/u.test(text) && /[A-Za-z]/u.test(text);

/**
 * True for values worth linking: UUIDs, long numbers and opaque tokens.
 * Booleans, small numbers and ordinary words are not id-like, so they never link by chance.
 */
export const isIdLike = (value: unknown): boolean => {
  if (typeof value === "number") {
    return Number.isInteger(value) && LONG_NUMBER.test(String(value));
  }
  if (typeof value !== "string") {
    return false;
  }
  if (UUID.test(value) || LONG_NUMBER.test(value)) {
    return true;
  }
  // ponytail: "opaque token" = 12+ url-safe chars with a letter and a digit. A slug like
  // "quarterly-report-2026" passes too; it only links if an earlier response returned exactly
  // that value, and the panel lets the user untick a wrong link. Use entropy scoring if this bites.
  return TOKEN_CHARS.test(value) && hasLetterAndDigit(value);
};

// Wider than isIdLike: such a value is linked when an earlier response returned exactly it. It is never
// reported as hard-coded, because a path or a media type ("application/vnd.api2+json") looks like this too.
export const isLinkable = (value: unknown): boolean =>
  isIdLike(value) ||
  (typeof value === "string" &&
    LINKABLE_CHARS.test(value) &&
    hasLetterAndDigit(value) &&
    !URL_OR_TIME.test(value));

/** The JSON value in `text`, or undefined when there is none. */
export const parseJson = (text: unknown): Json | undefined => {
  if (typeof text !== "string" || text === "") {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** What a later step can take a value from: the JSON of an answer, or the fields of the forms of a page load, by their names. */
export const answerOf = (step: Step): Json | undefined =>
  step.isPageLoad
    ? pageInputs(step.responseBody)
    : parseJson(step.responseBody);

/** Every leaf of a JSON value with its path, e.g. [{ value: 'x', path: ['data', 0, 'id'] }]. */
export const leaves = (
  value: Json | undefined,
  path: JsonPath = []
): Leaf[] => {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => leaves(item, [...path, index]));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) =>
      leaves(item, [...path, key])
    );
  }
  return [{ value, path }];
};

/** `text` without its percent-encoding, or as it is when that is broken. */
export const safeDecode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const FORM_TYPE = /^\s*application\/x-www-form-urlencoded\s*(?:;|$)/iu;
const MULTIPART_TYPE =
  /^\s*multipart\/form-data\s*;.*\bboundary=(?<boundary>"(?<quoted>[^"]+)"|[^;\s]+)/iu;

// Decoded as a form parser does it: "+" is a space and a malformed "%" is kept as it is.
const decode = (raw: string): string =>
  expected(
    new URLSearchParams(`v=${raw}`).get("v") ?? undefined,
    "the value of v"
  );

// "a=1&b=two+words": each field with the place of its value in the text. Names and values are decoded.
const urlencodedFields = (text: string): FormField[] => {
  let offset = 0;
  return text.split("&").map((pair) => {
    const equals = pair.indexOf("=");
    const nameEnd = equals === -1 ? pair.length : equals;
    const field = {
      name: decode(pair.slice(0, nameEnd)),
      value: decode(pair.slice(nameEnd + 1)),
      start: offset + Math.min(nameEnd + 1, pair.length),
      end: offset + pair.length,
    };
    offset += pair.length + 1;
    return field;
  });
};

// The text fields of a multipart body, each with the place of its value. Uploaded files are skipped.
const multipartFields = (text: string, boundary: string): FormField[] => {
  const delimiter = `--${boundary}`;
  const partStarts = [
    ...text.matchAll(
      new RegExp(
        `(?<=^|\\r\\n)${delimiter.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\r\\n`,
        "gu"
      )
    ),
  ].map((match) => match.index);
  return partStarts.flatMap((partStart) => {
    const headEnd = text.indexOf("\r\n\r\n", partStart);
    const end =
      headEnd === -1 ? -1 : text.indexOf(`\r\n${delimiter}`, headEnd + 2);
    // also when either search found nothing
    if (end < headEnd + 4) {
      return [];
    }
    const head = text.slice(partStart, headEnd);
    const name = /\bname="(?<name>[^"]*)"/iu.exec(head);
    return name === null || /\bfilename\*?=/iu.test(head)
      ? []
      : [
          {
            name: expected(name[1], "the name of a form field"),
            value: text.slice(headEnd + 4, end),
            start: headEnd + 4,
            end,
          },
        ];
  });
};

/**
 * The fields of a form-encoded or multipart body, chosen by the request's Content-Type:
 * `{ encoded, fields: [{ name, value, start, end }] }`, where the value sits at body.slice(start, end)
 * and `encoded` says it is percent-encoded there. Null for any other body.
 */
export const formFields = (
  step: Pick<Step, "headers" | "body">
): FormBody | null => {
  if (typeof step.body !== "string" || step.body === "") {
    return null;
  }
  const type =
    step.headers.find(({ name }) => name.toLowerCase() === "content-type")
      ?.value ?? "";
  if (FORM_TYPE.test(type)) {
    return { encoded: true, fields: urlencodedFields(step.body) };
  }
  const boundary = MULTIPART_TYPE.exec(type);
  return boundary === null
    ? null
    : {
        encoded: false,
        fields: multipartFields(
          step.body,
          expected(
            boundary[2] ?? boundary[1],
            "the boundary of a multipart body"
          )
        ),
      };
};

// Headers that are never linked: the cookie jar or QADADDY_COOKIE replays cookies, Origin follows its base URL, and
// the client works out the rest. ":authority" and ":path" are how HTTP/2 writes the host and the path.
const UNLINKED_HEADER = /^(?:cookie|content-length|host|origin|referer|:.*)$/iu;
// "Bearer abc123": one scheme word, one space, then the value. The scheme is kept as the link's `prefix`.
export const SCHEME = /^(?<scheme>[A-Za-z][A-Za-z0-9_-]* )(?<token>\S+)$/u;

/** A value that a request sends, with its place. */
type RequestValue = Place & { value: Leaf["value"] };

// Each header with the part of its value that can come from a response: all of it, or what follows a scheme word.
const headerValues = (step: Step): RequestValue[] =>
  step.headers.flatMap(({ name, value }, index): RequestValue[] => {
    if (UNLINKED_HEADER.test(name)) {
      return [];
    }
    const [, prefix = "", token = value] = SCHEME.exec(value) ?? [];
    return [{ where: "header", at: index, value: token, prefix }];
  });

// The hash that stands for a GraphQL query is part of the page's code, not a record.
export const isQueryHash = ({ path }: { path: JsonPath }): boolean =>
  path.at(-2) === "persistedQuery";

// The places in a request where a value from an earlier response can show up.
// `at` is the path-segment index, the query-parameter index, the JSON path in the body, the form-field index,
// or the index of the header in `step.headers`.
const requestValues = (step: Step): RequestValue[] => {
  const url = new URL(step.url);
  const fromPath = url.pathname
    .split("/")
    .map((segment, index): RequestValue => ({
      where: "path",
      at: index,
      value: safeDecode(segment),
    }));
  const fromQuery = [...url.searchParams].map(
    ([, value], index): RequestValue => ({ where: "query", at: index, value })
  );
  const body = parseJson(step.body);
  const fromBody =
    body === undefined
      ? []
      : leaves(body)
          .filter((leaf) => !isQueryHash(leaf))
          .map(({ value, path }): RequestValue => ({
            where: "body",
            at: path,
            value,
          }));
  const fromForm = (formFields(step)?.fields ?? []).map(
    ({ value }, index): RequestValue => ({ where: "form", at: index, value })
  );
  return [
    ...fromPath,
    ...fromQuery,
    ...fromBody,
    ...fromForm,
    ...headerValues(step),
  ].filter(({ value }) => isLinkable(value));
};

// Everything a request sends, as one text: a value found here was known to the client when it sent the request.
const requestText = (step: Step): string =>
  [step.url, step.body ?? "", ...step.headers.map(({ value }) => value)].join(
    "\n"
  );

/**
 * Looks at the URL path, the query, the body and the headers of each request.
 * Returns `links` (a request value that an earlier response returned: an id or a token),
 * `unlinked` (an id-like request value no earlier response returned, so it stays hard-coded) and
 * `blocked` (an unlinked value that came from a step the script leaves out: see below).
 * When several earlier responses hold the value, the earliest wins: that is the step that created it.
 *
 * A step with `leftOut` set is not replayed, so it is neither the source nor the target of a link.
 * A later value that its response held, and that no request had sent by then, is `blocked` with
 * that step as `fromStep`: a replay has no way to get it.
 * ponytail: "held" is a plain text search of the response, which is not JSON. A short number could
 * match by chance; id-like values are long enough that this has not been seen.
 */
export const correlate = (
  steps: Step[]
): {
  links: Link[];
  unlinked: Target[];
  blocked: Blocked[];
} => {
  // by the value as a string
  const firstSeen = new Map<string, Source>();
  const links: Link[] = [];
  const unlinked: Target[] = [];
  const blocked: Blocked[] = [];
  const leftOut: { fromStep: number; response: string; sentByThen: string }[] =
    [];
  let sent = "";
  for (const [index, step] of steps.entries()) {
    sent = `${sent}\n${requestText(step)}`;
    if (step.leftOut) {
      leftOut.push({
        fromStep: index,
        response: step.responseBody ?? "",
        sentByThen: sent,
      });
      continue;
    }
    for (const { value, ...place } of requestValues(step)) {
      const target: Target = {
        key: `${index}:${place.where}:${JSON.stringify(place.at)}`,
        toStep: index,
        ...place,
        toType: typeof value,
        value: String(value),
      };
      const source = firstSeen.get(target.value);
      const lost = source
        ? undefined
        : leftOut.find(
            ({ response, sentByThen }) =>
              response.includes(target.value) &&
              !sentByThen.includes(target.value)
          );
      if (source) {
        links.push({ ...target, ...source });
      } else if (!isIdLike(value)) {
        continue;
      } else if (lost) {
        blocked.push({ ...target, fromStep: lost.fromStep });
      } else {
        unlinked.push(target);
      }
    }
    for (const { value, path } of leaves(answerOf(step))) {
      if (isLinkable(value) && !firstSeen.has(String(value))) {
        firstSeen.set(String(value), {
          fromStep: index,
          fromPath: path,
          fromType: typeof value,
        });
      }
    }
  }
  return { links, unlinked, blocked };
};
