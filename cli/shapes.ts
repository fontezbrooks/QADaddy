// Pure: the only way for a recorded or a live text into the file for an AI tool (failure.ts). A value becomes its kind, such as `uuid` or
// `text, 42 characters`. A name is shown only when all its words are ordinary ones, because a secret can be a name too: an object can be keyed
// by tokens, and a path can hold one. Nothing here looks for secrets. What is not known to be harmless is not shown.

import { safeDecode } from "../extension/lib/correlate.ts";
import type { Json } from "../extension/lib/types.ts";
import { ANY, pathText } from "./differences.ts";
import type { FieldPath } from "./differences.ts";
import { ORDINARY_WORDS } from "./words.ts";

/** Gives a name as it may be shown: itself, or `{hidden 3}`. The same name has the same number in one file. */
export type NameOf = (name: string) => string;

// ---------- names ----------

const WORD = /[A-Z]+(?![a-z])\d*|[A-Z]?[a-z]+\d*/gu;
// "assetIDs" is "asset" and "IDs".
const PLURAL = /(?<first>[A-Z])(?<rest>[A-Z]+)s(?![a-z])/gu;
// The words of a name, each written as 0, and the signs that can join them.
const JOINED = /^[$@]?_{0,2}0(?:[-_.]?0)*$/u;
// Twelve ordinary words can be somebody's passphrase.
const MAX_WORDS = 6;

/** True for a name that says nothing about a person or a site, because each of its words stands in the names of many of them. */
export const isOrdinary = (name: string): boolean => {
  const plain = name
    .replace(/^x-/iu, "")
    .replaceAll("OAuth", "Oauth")
    .replaceAll(
      PLURAL,
      (_, first: string, rest: string) => `${first}${rest.toLowerCase()}s`
    );
  const words = plain.match(WORD) ?? [];
  return (
    words.length <= MAX_WORDS &&
    JOINED.test(plain.replaceAll(WORD, "0")) &&
    words.every((word) => ORDINARY_WORDS.has(word.toLowerCase()))
  );
};

/** The names of one file. */
export const makeNames = (): NameOf => {
  const hidden = new Map<string, string>();
  return (name) => {
    if (isOrdinary(name)) {
      return name;
    }
    const shown = hidden.get(name) ?? `{hidden ${hidden.size + 1}}`;
    hidden.set(name, shown);
    return shown;
  };
};

// ---------- values ----------

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const DIGITS = /^\d+$/u;
// How long a password or a PIN is helps to guess it. From here on it does not, and the length helps to find a message in the code of the API.
const TOLD_FROM = 20;

/** What is told of a value. */
export const kindOf = (value: Json): string => {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return `list of ${value.length.toLocaleString("en-US")}`;
  }
  if (typeof value === "boolean") {
    return "true or false";
  }
  if (typeof value !== "string") {
    return typeof value;
  }
  if (value === "") {
    return "empty";
  }
  if (UUID.test(value)) {
    return "uuid";
  }
  return value.length < TOLD_FROM
    ? `text, under ${TOLD_FROM} characters`
    : `text, ${value.length.toLocaleString("en-US")} characters`;
};

const TYPES = new Set([
  "application/json",
  "application/octet-stream",
  "application/pdf",
  "application/problem+json",
  "application/x-www-form-urlencoded",
  "application/xml",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "multipart/form-data",
  "text/csv",
  "text/event-stream",
  "text/html",
  "text/plain",
  "text/xml",
]);
/** What is told of the value of a header: its kind, or which of the types that everybody uses it is. */
export const headerKind = (name: string, value: string): string => {
  const [type = ""] = value.split(";");
  const known = type.trim().toLowerCase();
  return /^content-type$/iu.test(name) && TYPES.has(known)
    ? known
    : kindOf(value);
};

// ---------- addresses ----------

const ENDS = { path: /[/?]/u, name: /[=&]/u, value: /&/u };
const NEXT: Record<string, keyof typeof ENDS> = {
  "/": "path",
  "?": "name",
  "&": "name",
  "=": "value",
};

const pathPart = (part: string, nameOf: NameOf): string => {
  if (UUID.test(part)) {
    return "{uuid}";
  }
  return DIGITS.test(part) ? "{number}" : nameOf(part);
};
/** user[password] as user.password */
export const formName = (name: string, nameOf: NameOf): string =>
  name
    .split(/[[\]]+/u)
    .filter(Boolean)
    .map(nameOf)
    .join(".");

/**
 * Reads the part of an address behind its origin, or with `start` a form. It can be given in pieces, because a value of an earlier answer can
 * stand between two of them.
 */
export const makeAddress = (
  nameOf: NameOf,
  start: "path" | "name" = "path"
): ((text: string) => string) => {
  let place: keyof typeof ENDS = start;
  const shown = (part: string): string => {
    if (place === "path") {
      return pathPart(safeDecode(part), nameOf);
    }
    return place === "name"
      ? formName(safeDecode(part), nameOf)
      : `{${kindOf(safeDecode(part))}}`;
  };
  return (text) => {
    const pieces: string[] = [];
    let rest = text;
    while (rest !== "") {
      const end = rest.search(ENDS[place]);
      const part = end === -1 ? rest : rest.slice(0, end);
      const sign = end === -1 ? "" : rest.charAt(end);
      pieces.push(part === "" ? "" : shown(part), sign);
      place = NEXT[sign] ?? place;
      rest = rest.slice(part.length + sign.length);
    }
    return pieces.join("");
  };
};

// ---------- the fields of a body ----------

// The file is made to be pasted into a chat.
const MAX_LINES = 3000;
const MAX_DEPTH = 20;
// With more names than this that are not ordinary, an object is keyed by ids or the like.
const MAX_HIDDEN = 20;

interface Place {
  /** The names as they came, for a look at which places matter. */
  path: FieldPath;
  line: string;
}

const isFields = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The kinds at one place, which has a value in each item of a list. Texts of several lengths are just texts. */
const kindsOf = (values: Json[]): string => {
  const kinds = new Set(
    values.map((value) =>
      isFields(value) && Object.keys(value).length === 0
        ? "object without fields"
        : kindOf(value)
    )
  );
  const together = ["text", "list"].flatMap((word) => {
    const same = [...kinds].filter((kind) => kind.startsWith(word));
    return same.length > 1
      ? same.map((kind): [string, string] => [kind, word])
      : [];
  });
  const merged = new Map(together);
  return [...new Set([...kinds].map((kind) => merged.get(kind) ?? kind))].join(
    " or "
  );
};

/** How each name is shown. The ids that an object is keyed by are one place. */
const labelsOf = (names: Set<string>, nameOf: NameOf): Map<string, string> => {
  const hidden = new Set([...names].filter((name) => !isOrdinary(name)));
  const isKeyed = hidden.size > MAX_HIDDEN;
  return new Map(
    [...names].map((name): [string, string] => [
      name,
      isKeyed && hidden.has(name) ? "{hidden}" : nameOf(name),
    ])
  );
};

const placesOf = (
  values: Json[],
  nameOf: NameOf,
  path: FieldPath,
  shown: FieldPath
): Place[] => {
  const text = pathText(shown);
  if (path.length > MAX_DEPTH) {
    return [{ path, line: `${text}: more inside` }];
  }
  const items = values.filter((value) => Array.isArray(value)).flat();
  const fields = values
    .filter(isFields)
    .flatMap((value) => Object.entries(value));
  const labels = labelsOf(new Set(fields.map(([name]) => name)), nameOf);
  // the name as it is shown -> one of the names that are shown so, and all values that stand under them
  const groups = new Map<string, { name: string; found: Json[] }>();
  for (const [name, value] of fields) {
    const label = labels.get(name) ?? "";
    const group = groups.get(label) ?? { name, found: [] };
    group.found.push(value);
    groups.set(label, group);
  }
  const isOnlyFields =
    values.every((value) => isFields(value)) && fields.length > 0;
  return [
    ...(isOnlyFields ? [] : [{ path, line: `${text}: ${kindsOf(values)}` }]),
    ...(items.length === 0
      ? []
      : placesOf(items, nameOf, [...path, ANY], [...shown, ANY])),
    ...[...groups].flatMap(([label, { name, found }]) =>
      placesOf(found, nameOf, [...path, name], [...shown, label])
    ),
  ];
};

const isInside = (path: FieldPath, place: FieldPath): boolean =>
  place.length <= path.length && place.every((name, at) => path[at] === name);

/** The fields of a body, a line for each place with its kind. When they are too many, those at the places `keep` stay. */
export const fieldLines = (
  value: Json,
  nameOf: NameOf,
  keep: FieldPath[] = []
): string[] => {
  const places = placesOf([value], nameOf, [], []);
  const first = places.filter(({ path }) =>
    keep.some((place) => isInside(path, place))
  );
  const kept = new Set<Place>();
  let length = 0;
  for (const place of [...first, ...places]) {
    length += kept.has(place) ? 0 : place.line.length + 1;
    if (length > MAX_LINES) {
      break;
    }
    kept.add(place);
  }
  const missing = places.length - kept.size;
  return [
    ...places.filter((place) => kept.has(place)).map(({ line }) => line),
    ...(missing === 0
      ? []
      : [`… ${missing.toLocaleString("en-US")} more places`]),
  ];
};
