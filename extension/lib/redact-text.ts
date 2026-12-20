// Secrets inside a text: how they are found by the name next to them, and the stand-in that takes their place. redact.ts walks
// through a recording with it.

import { PLAIN_SEGMENT, SECRET_FIELD } from "./codegen.ts";
import { expected, isIdLike, isLinkable } from "./correlate.ts";
import type { Json } from "./types.ts";

// Names that hold a secret in an answer. Not in a request: a script sends such a value as it was recorded.
const SECRET_ANSWER_FIELD =
  /session|jwt|signature|csrf|xsrf|cookie|(?:backup|recovery).?code|^(?:authorization|key|otp|pin|sid|sig)$/iu;
export const DIGITS = /^\d{6,}$/u;
const FIRST_STAND_IN_NUMBER = 900_000_000_000;

/** What is known of a secret. `isTyped`: it is a password or a header. `isWeak`: only its name in an answer says that it is a secret. See noting(). */
export interface Secret {
  isTyped: boolean;
  isWeak: boolean;
}
export interface StandIn {
  isTyped: boolean;
  standIn: string;
}
export type Convert = (text: string) => string;
/** What is done with each value of an entry or an action: it is noted, or replaced by its stand-in. */
export interface Visit {
  secret: (value: string, about?: Partial<Secret>) => string;
  secretNumber: (value: number, about?: Partial<Secret>) => number;
  cookie: Convert;
  known: (value: string, place?: { isAnswer?: boolean }) => string;
  knownNumber: (value: number) => number;
}

// ---------- stand-ins ----------

const toBase64Url = (value: Json): string =>
  btoa(JSON.stringify(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

const expiryOf = (token: string): number | null => {
  try {
    const { exp }: { exp?: unknown } = JSON.parse(
      atob(
        expected(token.split(".")[1], "the claims of a token")
          .replaceAll("-", "+")
          .replaceAll("_", "/")
      )
    );
    return typeof exp === "number" ? exp : null;
  } catch {
    // not a JWT
    return null;
  }
};

/** The stand-in for secret number `number`. The engine treats it as it treats the secret: it links, is encoded and expires the same. */
export const standInFor = (value: string | number, number: number): string => {
  if (typeof value === "number" || DIGITS.test(value)) {
    return String(FIRST_STAND_IN_NUMBER + number);
  }
  const expiry = expiryOf(value);
  if (expiry !== null && isLinkable(value)) {
    return `${toBase64Url({ redacted: number })}.${toBase64Url({ exp: expiry })}.redacted`;
  }
  const isSameKind = (candidate: string): boolean =>
    [isIdLike, isLinkable, (text: string) => PLAIN_SEGMENT.test(text)].every(
      (is) => is(candidate) === is(value)
    );
  const idLike = [
    `qadaddy-redacted-${number}`,
    `qadaddy-redacted-${number}=`,
    `qadaddy~redacted-${number}`,
    `qadaddy:redacted-${number}`,
  ];
  return (
    (isLinkable(value) && idLike.find(isSameKind)) || `(redacted ${number})`
  );
};

// Each kind of stand-in that standInFor() gives.
const STAND_INS =
  /qadaddy[-~:]redacted-\d+=?|\(redacted \d+\)|eyJyZWRhY3RlZCI6[\w-]+\.[\w-]+\.redacted|(?<!\d)9000000\d{5}(?!\d)/gu;
// The signs in them that an address or a form writes in another way, also when it is encoded twice.
const ENCODED_SIGN = /%(?:25)?(?<code>2[089]|3[AD]|7E)/giu;
const STAND_IN_NUMBER = /redacted[- ](?<number>\d{1,6})(?!\d)/gu;

/** The stand-ins in a text, each once, as standInFor() gave them. */
export const standInsIn = (text: string): string[] => [
  ...new Set(
    text
      .replaceAll("+", " ")
      .replaceAll(ENCODED_SIGN, (_sign, code: string) =>
        String.fromCodePoint(Number.parseInt(code, 16))
      )
      .match(STAND_INS)
  ),
];
/** The highest number of a stand-in in a text, or 0. */
export const lastStandIn = (text: string): number => {
  let last = 0;
  for (const match of text.matchAll(STAND_IN_NUMBER)) {
    last = Math.max(last, Number(match[1]));
  }
  return last;
};

// ---------- secrets inside a text ----------

// `"name": `, `name=`, `\"name\":`: a name and what separates it from its value.
const NAME =
  /(?<![\w.$%[\]-])(?<name>[\w.$%[\]-]+)\\*["']?\s*(?<sign>[:=])\s*/gu;
// <name>value</name>, and <input name="name" value="value"> or <meta name="name" content="value">.
const ELEMENT =
  /(?<before><(?<name>[\w:.-]+)(?:\s[^<>]*)?>\s*(?:<!\[CDATA\[)?)(?<value>[^<]+?)(?=(?:\]\]>)?\s*<\/)/gu;
const ATTRIBUTE =
  /(?<before>\bname=["'](?<name>[^"'<>]+)["'][^<>]{0,200}?\s(?:value|content)=["'])(?<value>[^"'<>]+)/gu;
// "://user:password@", and "Bearer abc123": a value with a digit, so that "basic plan" is not one.
const USER_INFO = /(?<before>:\/\/[^\s/:@"']*:)(?<value>[^\s/@"']+)(?=@)/gu;
const AFTER_SCHEME =
  /\b(?<before>(?:bearer|basic)\s+)(?=[^\s"']*\d)(?<value>[\w.~+/-]{6,}=*)/giu;
// JSON in which every quote is written as %22.
const ENCODED_JSON = /^[^\s"&=?]*%22[^\s"&=?]*$/u;

const tryTo =
  (convert: Convert): Convert =>
  (text) => {
    try {
      return convert(text);
    } catch {
      return text;
    }
  };
export const decodePercent = tryTo(decodeURIComponent);
export const encodePercent = tryTo(encodeURIComponent);
export const same = (text: string): string => text;
export const inQuotes = (text: string): string =>
  JSON.stringify(text).slice(1, -1);

// How a value after a name is written. `\"` is a quote of a JSON text inside a JSON text.
const VALUES: {
  pattern: RegExp;
  quote: Convert;
  decode: Convert;
  encode: Convert;
  isBare?: true;
}[] = [
  {
    pattern: /"(?<value>(?:[^"\\]|\\.)*)"/uy,
    quote: () => '"',
    decode: tryTo((text) => JSON.parse(`"${text}"`)),
    encode: inQuotes,
  },
  {
    pattern: /'(?<value>(?:[^'\\]|\\.)*)'/uy,
    quote: () => "'",
    decode: (text) => text.replaceAll(/\\(?<character>.)/gu, "$1"),
    encode: same,
  },
  {
    pattern: /\\+"(?<value>[^"\\]*)\\+"/uy,
    quote: (match) => match.slice(0, match.indexOf('"') + 1),
    decode: same,
    encode: same,
  },
  {
    pattern: /(?<value>\d{6,})(?![\w.-])/uy,
    quote: () => "",
    decode: same,
    encode: same,
  },
  {
    pattern: /(?!=)(?<value>[^&\s"'<>#;,\\]+)/uy,
    quote: () => "",
    decode: decodePercent,
    encode: encodePercent,
    isBare: true,
  },
];

// What follows a name and is no value: `token: null`, `data: {`, `authorization: Bearer abc`.
const NO_VALUE = /^(?:null|true|false|undefined|bearer|basic|[{[(].*)$/iu;

/** A value in a text: where it ends, what it is, and how another one is written in its place. */
interface FoundValue {
  end: number;
  value: string;
  write: Convert;
}

const valueAt = (
  text: string,
  index: number,
  isBareAllowed: boolean
): FoundValue | null => {
  for (const { pattern, quote, decode, encode, isBare } of VALUES) {
    if (isBare && !isBareAllowed) {
      continue;
    }
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    if (match === null) {
      continue;
    }
    const raw = expected(match[1], "the value in a match");
    if (isBare && NO_VALUE.test(raw)) {
      continue;
    }
    const mark = quote(match[0]);
    return {
      end: pattern.lastIndex,
      value: decode(raw),
      write: (value) => `${mark}${encode(value)}${mark}`,
    };
  }
  return null;
};

/** Which names hold a secret there. */
interface TextPlace {
  isSecretName: (name: string) => boolean;
  isAnswer: boolean;
}

/**
 * `text` with the value after each secret name given to `visit.secret`: JSON, a query string, code or XML inside a text.
 * In a request `password: $password` is GraphQL and has no value. In an answer `password: abc` is YAML or a log line.
 */
const cleanNamed = (
  text: string,
  visit: Visit,
  { isSecretName, isAnswer }: TextPlace
): string => {
  const pieces: string[] = [];
  let done = 0;
  for (const match of text.matchAll(NAME)) {
    const start = match.index + match[0].length;
    const found =
      match.index >= done &&
      isSecretName(expected(match[1], "a name before a value"))
        ? valueAt(text, start, isAnswer || match[2] === "=")
        : null;
    if (found === null || found.value === "") {
      continue;
    }
    const value = visit.secret(found.value);
    pieces.push(
      text.slice(done, start),
      value === found.value ? text.slice(start, found.end) : found.write(value)
    );
    done = found.end;
  }
  const inMarkup = (
    whole: string,
    before: string,
    name: string,
    value: string
  ): string => (isSecretName(name) ? `${before}${visit.secret(value)}` : whole);
  const always = (whole: string, before: string, value: string): string =>
    `${before}${visit.secret(value)}`;
  return [...pieces, text.slice(done)]
    .join("")
    .replaceAll(ELEMENT, inMarkup)
    .replaceAll(ATTRIBUTE, inMarkup)
    .replaceAll(USER_INFO, always)
    .replaceAll(AFTER_SCHEME, always);
};

// A value that is written in another way there. Text that does not change keeps its exact form.
export const recode = (
  raw: string,
  decode: Convert,
  encode: Convert,
  clean: Convert
): string => {
  const value = decode(raw);
  const cleaned = clean(value);
  return cleaned === value ? raw : encode(cleaned);
};

export const isRequestSecretName = (name: string): boolean =>
  SECRET_FIELD.test(name);
export const isAnswerSecretName = (name: string): boolean =>
  SECRET_FIELD.test(name) || SECRET_ANSWER_FIELD.test(name);

export const REQUEST = { isSecretName: isRequestSecretName, isAnswer: false };
export const ANSWER = { isSecretName: isAnswerSecretName, isAnswer: true };

/** `text` with the secrets in it given to `visit`, those with a name and those known from elsewhere. `place` is REQUEST or ANSWER. */
export const cleanText = (
  text: string,
  visit: Visit,
  place: TextPlace
): string => {
  if (ENCODED_JSON.test(text)) {
    return recode(text, decodePercent, encodePercent, (json) =>
      visit.known(cleanNamed(json, visit, place), place)
    );
  }
  return visit.known(cleanNamed(text, visit, place), place);
};
