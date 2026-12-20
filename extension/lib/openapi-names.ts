// Pure: which names are no names for the description of an API (openapi.ts), because a secret of the recording is in them. Every name that gets
// into the file goes through maskName() first: of a header, a cookie, a parameter, a field, a server and a type.

import { isLinkable } from "./correlate.ts";
import { isFields } from "./openapi-schema.ts";
import { standInsIn } from "./redact-text.ts";
import type { Secret } from "./redact-text.ts";
import { ENCODINGS, isLong } from "./redact.ts";
import type { Json, NamedValue } from "./types.ts";
import { isOrdinary } from "./words.ts";

/** True when a secret is in a name. */
export type HasSecret = (name: string) => boolean;

// A shorter one, such as "1" or "en", is in many names by chance.
const MIN_SHORT = 4;
const NOT_IN_WORD = /[^\p{L}\p{N}]+/u;

/**
 * Looks for `secrets`, as removeSecrets() found them in all recordings of the file, and for what stands for one. Capital letters make no
 * difference: a browser writes the names of headers and servers in small ones. A long secret is found inside a name too, and a short one only as
 * a whole word of it that is not an ordinary one.
 */
export const secretFinder = (
  secrets: [string | number, Secret][]
): HasSecret => {
  const found = secrets.map(([value, about]) => ({
    ...about,
    value: String(value),
  }));
  const long = found
    .filter(({ value, isTyped }) => isLong(value, isTyped))
    .flatMap(({ value }) =>
      ENCODINGS.map((encode) => encode(value).toLowerCase())
    );
  const short = new Set(
    found
      .filter(
        ({ value, isWeak }) =>
          value.length >= MIN_SHORT &&
          (!isWeak || isLinkable(value)) &&
          !isOrdinary(value)
      )
      .map(({ value }) => value.toLowerCase())
  );
  // The same names come in every call.
  const known = new Map<string, boolean>();
  const look = (name: string): boolean => {
    const text = name.toLowerCase();
    return (
      standInsIn(name).length > 0 ||
      [text, ...text.split(NOT_IN_WORD)].some((word) => short.has(word)) ||
      long.some((form) => text.includes(form))
    );
  };
  return (name) => {
    const has = known.get(name) ?? look(name);
    known.set(name, has);
    return has;
  };
};

/** `name`, or an empty one when it has a secret. An empty name is none, see isValueName(). */
export const maskName = (name: string, hasSecret: HasSecret): string =>
  hasSecret(name) ? "" : name;

export const maskFields = (value: Json, hasSecret: HasSecret): Json => {
  if (Array.isArray(value)) {
    return value.map((item) => maskFields(item, hasSecret));
  }
  return isFields(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, item]) => [
          maskName(name, hasSecret),
          maskFields(item, hasSecret),
        ])
      )
    : value;
};

/** A header, and the cookies in it, without the names that have a secret. */
export const maskHeader = (
  { name, value }: NamedValue,
  hasSecret: HasSecret
): NamedValue => ({
  name: maskName(name, hasSecret),
  value: /^cookie$/iu.test(name)
    ? value
        .split(";")
        .map((pair) => {
          const [cookie = ""] = pair.trim().split("=", 1);
          return hasSecret(cookie) ? "=" : pair;
        })
        .join(";")
    : value,
});
