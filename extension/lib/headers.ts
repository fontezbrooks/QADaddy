// Pure: which of the recorded request headers a script sends, and how. A recording holds the headers that the page added next to
// those that the browser added by itself, and does not say which is which. redact.ts reads from here which headers a saved file hides.

import { safeDecode } from "./correlate.ts";
import { hasStandIn } from "./stand-ins.ts";
import type { NamedValue } from "./types.ts";

export const CSRF = /csrf|xsrf/iu;
// The CSRF token of ASP.NET.
export const ASP_NET_TOKEN = /^requestverificationtoken$/iu;
export const SECRET_HEADER =
  /^(?:authorization|cookie|x-.*(?:token|key|secret|auth|csrf).*)$/iu;
// ponytail: a query parameter, JSON body field or form field is a secret by its name alone. "tokenType" is
// caught too, and a secret under a plain name ("key", "pin") is not. Score the value if this bites.
export const SECRET_FIELD =
  /pass(?:word|wd|phrase|code)|pwd|secret|token|credential|(?:api|access|private)[-_]?key/iu;
// Always read from a variable.
const SIGN_IN_HEADER = /^(?:authorization|cookie)$/iu;
// Sent as recorded, whatever the value. Other headers have the rules below.
const KEPT_HEADER = /^(?:accept|content-type)$/iu;
/** True for a header that says only which kind of text is sent or wanted. */
// The names of cookies that can say who is signed in.
const SIGN_IN_COOKIE = /sess|sid|auth|token|jwt|sign|login/iu;
/** True for the name of a cookie that can say who is signed in, such as a session or a token, and is not one against forged requests. */
export const isSignInCookie = (name: string): boolean =>
  SIGN_IN_COOKIE.test(name) && !CSRF.test(name) && !ASP_NET_TOKEN.test(name);

export const isContentHeader = (name: string): boolean =>
  KEPT_HEADER.test(name);
const X_HEADER = /^x-.+$/iu;
// More names count for a header than for a field. A header can be nearly anything, and its name is all that a reader sees of it.
// ":authority" is the host in HTTP/2.
const SECRET_OTHER_HEADER =
  /^(?!:).*(?:auth|key|session|signature|credential|csrf|xsrf|jwt)|^(?:x-)?(?:otp|pin|sid|sig)$/iu;
/** True for a name that says that the header holds a secret. */
export const isSecretHeaderName = (name: string): boolean =>
  SECRET_HEADER.test(name) ||
  SECRET_FIELD.test(name) ||
  SECRET_OTHER_HEADER.test(name);

// What a page cannot set: https://fetch.spec.whatwg.org/#forbidden-request-header. Cookie and Origin are there too: plan.ts sends them in its own way.
const FORBIDDEN_HEADER =
  /^(?:accept-(?:charset|encoding)|access-control-request-(?:headers|method)|connection|content-length|cookie2?|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|(?:proxy|sec)-.*)$/iu;
// What a browser adds to a fetch too, though a page could set it: the language and the name of the browser, the priority of HTTP/2, hints about
// the device and the network, compression dictionaries, and what it reports for adverts. Names with ":" are those of HTTP/2.
const BROWSER_HEADER =
  /^(?::.*|accept-language|user-agent|priority|pragma|upgrade-insecure-requests|save-data|device-memory|dpr|viewport-width|downlink|ect|rtt|available-dictionary|dictionary-id|attribution-reporting-.+|alt-used)$/iu;
// What a browser writes into Cache-Control for fetch() with a cache mode. Any other value is the page's.
const BROWSER_CACHE = /^(?:no-cache|max-age=0)$/iu;
const isBrowsers = ({ name, value }: NamedValue): boolean =>
  FORBIDDEN_HEADER.test(name) ||
  BROWSER_HEADER.test(name) ||
  (/^cache-control$/iu.test(name) && BROWSER_CACHE.test(value.trim()));

const HEADER_NAME = /^[\w!#$%&'*+.^`|~-]+$/u;
// A line end would end the header, and a sign that is not ASCII each of curl, fetch and Playwright sends in its own way, or not at all.
const HEADER_TEXT = /^[\u0020-\u007E]+$/u;
export const isSendable = (value: string): boolean =>
  HEADER_TEXT.test(value) && value.trim() !== "";

const OLD_VERSION =
  "it names a version of the record from the recording, and the site refuses a version that is not the newest";
const UNCHANGED =
  "it asks only for what has changed since the recording, and the answer would be empty";
const REASONS: [name: RegExp, why: string][] = [
  [
    /^dpop$/iu,
    "it is a proof that the page signed for this one call at that moment, and the site refuses it a second time",
  ],
  [/^if-(?:match|unmodified-since|range)$/iu, OLD_VERSION],
  [/^if-(?:none-match|modified-since)$/iu, UNCHANGED],
];
/** Why a header cannot be sent again as it was recorded, or undefined. "*" in a condition names no version. */
const whyNotAgain = ({ name, value }: NamedValue): string | undefined => {
  if (!HEADER_NAME.test(name) || !isSendable(value)) {
    return "its name or its value is empty, or has a sign that curl, fetch and Playwright do not all send";
  }
  return value.trim() === "*"
    ? undefined
    : REASONS.find(([pattern]) => pattern.test(name))?.[1];
};

// ---------- a secret by its value ----------

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu;
const TOKENS: RegExp[] = [
  // a JWT
  /(?<![\w-])eyJ[\w-]{6,}(?:\.[\w-]*){2,4}/u,
  /\bbearer\s+\S|\bbasic\s+(?=\S*\d)\S{6}/iu,
  // an address with a password
  /:\/\/[^\s/:@]*:[^\s/@]+@/u,
  // what redact.ts writes for a secret
  /qadaddy[-~:]redacted-\d|\(redacted \d+\)/u,
];
// `name=value`, `"name":"value"`, and `\"name\":\"value\"` as JSON in a JSON text has it.
const NAMED_VALUE =
  /(?<name>[\w.$[\]-]+)\\*["']?\s*[=:]\s*\\*["']?[^\s"'&;,\\]/gu;
// These hold random numbers that are no secret: what tells one request from another for a tracing tool, and the id of a Server Action of Next.js.
const KNOWN_RANDOM_HEADER =
  /^(?:traceparent|tracestate|sentry-trace|baggage|b3|uber-trace-id|(?:x-)?(?:request|correlation|trace|span)-id|newrelic|next-action|x-newrelic-id|x-b3-(?:trace|span|parentspan)id|x-amzn-trace-id|x-cloud-trace-context)$/iu;
// A text of letters, digits and the signs of base64 without a space: as long as that a key or a token is written in one piece.
const PIECE = /[\w+/=.~-]+/gu;
const MIN_RANDOM = 12;
const MIN_MIXED = 5;
const MAX_WORD = 23;
const TIME = /^\d{8}T\d{6}Z?$/u;
const WORD = /[A-Z]?[a-z]{2,}|[A-Z]{2,}(?![a-z])/gu;

/** True when letters and digits are mixed, or capital and small letters as in no word. */
const isMixed = (part: string): boolean => {
  if (part.length < MIN_MIXED || /^\d+$/u.test(part) || TIME.test(part)) {
    return false;
  }
  return (
    /\d/u.test(part) ||
    part.replaceAll(WORD, "").length * 3 >= part.length ||
    (part.length > MAX_WORD && !/[a-z][A-Z]/u.test(part))
  );
};
/** True for a long random text, such as "sk-live-abc123def456". A date, a version, words and a UUID are none. */
const isRandom = (value: string): boolean =>
  (value.replaceAll(UUID, " ").match(PIECE) ?? []).some(
    (piece) =>
      piece
        .split(/[^A-Za-z0-9]+/u)
        .filter(isMixed)
        .join("").length >= MIN_RANDOM
  );

/** True for a value that has a token, a key or a named secret in it, whatever it is called. */
export const holdsSecret = ({ name, value }: NamedValue): boolean => {
  const text = safeDecode(value);
  return (
    TOKENS.some((pattern) => pattern.test(text)) ||
    [...text.matchAll(NAMED_VALUE)].some(([, word = ""]) =>
      SECRET_FIELD.test(word)
    ) ||
    (!KNOWN_RANDOM_HEADER.test(name) && isRandom(text))
  );
};

// ---------- what a script does with a header ----------

/**
 * What a script does with a header that takes no value from an earlier answer: it reads a variable ('secret'), sends it as it was recorded,
 * makes a 'new' value for each run, or leaves it out, because it is the browser's, or with a reason that the script says (`notSent`).
 */
export type HeaderRule =
  | "secret"
  | "recorded"
  | "new"
  | "browser"
  | { notSent: string };

export const ruleOf = (header: NamedValue): HeaderRule => {
  const { name, value } = header;
  if (SIGN_IN_HEADER.test(name)) {
    return "secret";
  }
  if (KEPT_HEADER.test(name)) {
    return "recorded";
  }
  if (isBrowsers(header)) {
    return "browser";
  }
  // The site knows only the name from before the recording was saved.
  if (hasStandIn(name)) {
    return {
      notSent:
        "its name had a secret in it, which was taken out when the recording was saved",
    };
  }
  const rule =
    isSecretHeaderName(name) || holdsSecret(header) ? "secret" : "recorded";
  // A header with "X-" was sent whatever its value before there was this rule, and still is. Only a secret without a value is not: nobody could set it.
  const isSentAnyway =
    X_HEADER.test(name) && (rule === "recorded" || value.trim() !== "");
  const why = isSentAnyway ? undefined : whyNotAgain(header);
  if (why !== undefined) {
    return { notSent: why };
  }
  // With the recorded key a site gives the answer of the recording again, or refuses the call.
  return /^(?:x-)?idempotency-key$/iu.test(name) ? "new" : rule;
};

/** True for a header that is a secret whatever its value. For one that takes its value from an earlier answer: that is often an id as random as a token. */
export const isSecretWhateverValue = (name: string): boolean =>
  ruleOf({ name, value: "any" }) === "secret";
/** True for a header that says who is calling. */
export const isTokenHeader = (name: string): boolean =>
  isSecretWhateverValue(name) || CSRF.test(name) || ASP_NET_TOKEN.test(name);

const isOther = ({ name }: NamedValue): boolean =>
  !KEPT_HEADER.test(name) &&
  !X_HEADER.test(name) &&
  !SIGN_IN_HEADER.test(name) &&
  !FORBIDDEN_HEADER.test(name);

const isSame = (a: NamedValue, b: NamedValue): boolean =>
  a.name.toLowerCase() === b.name.toLowerCase();

/**
 * `headers` with a name that is there twice as one header with both values, which means the same in HTTP. A script in TypeScript can hold a name only once.
 * ponytail: not for the headers that were sent before there was this rule, such as X-Note, so that their scripts stay as they are.
 */
export const joinRepeated = (headers: NamedValue[]): NamedValue[] =>
  headers.flatMap((header, index) => {
    if (!isOther(header)) {
      return [header];
    }
    if (headers.findIndex((other) => isSame(other, header)) < index) {
      return [];
    }
    return [
      {
        name: header.name,
        value: [
          ...new Set(
            headers
              .filter((other) => isSame(other, header))
              .map(({ value }) => value)
          ),
        ].join(", "),
      },
    ];
  });
