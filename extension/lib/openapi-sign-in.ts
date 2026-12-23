// Pure: the kinds of sign-in that recorded calls had, and what they prove for the description of an API (openapi.ts). A call that worked without
// one is open. A call that was refused without one and worked with one needs it. Anything else proves nothing, and is said in words.

import {
  isContentHeader,
  isSecretHeaderName,
  isSignInCookie,
  ruleOf,
} from "./headers.ts";
import { compare, isSignInHeader } from "./openapi-calls.ts";
import type { Call } from "./openapi-calls.ts";
import { isValueName } from "./openapi-schema.ts";
import type { NamedValue, Step } from "./types.ts";

export interface Scheme {
  type: "http" | "apiKey";
  scheme?: string;
  in?: "header" | "cookie";
  name?: string;
}
/** What the file says of the sign-in of an operation. */
export interface SignIn {
  schemes: Map<string, Scheme>;
  security?: Record<string, string[]>[];
  description?: string;
}
/** The sign-in of one call: its kinds by their name in the file, and whether it had cookies, of any name. */
interface Seen {
  schemes: Map<string, Scheme>;
  hasCookies: boolean;
}

const COOKIE = /^cookie$/iu;
const AUTHORIZATION = /^authorization$/iu;
// The token is not looked at: what stands in its place can have a space.
const HTTP_SCHEME = /^(?<scheme>basic|bearer)(?:\s|$)/iu;
// What a name in `components` may have.
const NOT_IN_NAME = /[^\w.-]/gu;
const UNAUTHORIZED = 401;

// A cookie that the site handed to anyone who loaded its page (`handedOut`) is no sign-in.
const cookieSchemes = (
  value: string,
  handedOut: string[]
): [string, Scheme][] =>
  value.split(";").flatMap((pair): [string, Scheme][] => {
    const [name = ""] = pair.trim().split("=", 1);
    return isSignInCookie(name) &&
      !handedOut.includes(name) &&
      !isValueName(name)
      ? [
          [
            `cookie-${name.replaceAll(NOT_IN_NAME, "_")}`,
            { type: "apiKey", in: "cookie", name },
          ],
        ]
      : [];
  });

const headerSchemes = (
  { name, value }: NamedValue,
  spelling: Map<string, string>,
  handedOut: string[]
): [string, Scheme][] => {
  if (COOKIE.test(name)) {
    return cookieSchemes(value, handedOut);
  }
  if (!isSignInHeader(name) || isValueName(name)) {
    return [];
  }
  const scheme = HTTP_SCHEME.exec(value)?.groups?.scheme?.toLowerCase();
  if (AUTHORIZATION.test(name) && scheme !== undefined) {
    return [[scheme, { type: "http", scheme }]];
  }
  const written = spelling.get(name.toLowerCase()) ?? name;
  return [
    [
      written.replaceAll(NOT_IN_NAME, "_"),
      { type: "apiKey", in: "header", name: written },
    ],
  ];
};

/** Each header name in small letters, with one way of writing it for all calls. */
export const spellingOf = (steps: Step[]): Map<string, string> => {
  const names = steps.flatMap(({ headers }) => headers.map(({ name }) => name));
  return new Map(
    names
      .toSorted(compare)
      .toReversed()
      .map((name) => [name.toLowerCase(), name])
  );
};

const isOk = ({ status }: Step): boolean => status >= 200 && status < 300;
// The browser adds this one after the page: it is missing when only what the page had set was recorded, and then a cookie can be missing too.
const isWhole = ({ headers }: Step): boolean =>
  headers.some(({ name }) => /^accept-encoding$/iu.test(name));

/** True when nothing in the request can say who is calling. */
const isAnonymous = (call: Call): boolean =>
  isWhole(call.step) &&
  !call.query.some((name) => name === "" || isSecretHeaderName(name)) &&
  call.step.headers.every((header) => {
    const rule = ruleOf(header);
    return (
      !COOKIE.test(header.name) &&
      (isContentHeader(header.name) ||
        rule === "browser" ||
        rule === "recorded")
    );
  });

/** Chrome takes the cookies and the Authorization header out of a HAR that it exports. A recording that has one anywhere was not changed like that. */
export const showsSignIn = (steps: Step[]): boolean =>
  steps.some(
    ({ headers, setCookies }) =>
      setCookies.length > 0 ||
      headers.some(({ name }) => COOKIE.test(name) || AUTHORIZATION.test(name))
  );

const words = (names: string[], wasRefused: boolean): string => {
  const what =
    names.length === 0 ? "cookies" : `a sign-in: ${names.join(", ")}`;
  return `It was recorded with ${what}. ${
    wasRefused
      ? "Without one it was refused."
      : "No recording shows whether it works without one."
  }`;
};

/** What the calls of one operation prove. `canProve` says of a call that its recording shows a sign-in when there is one. */
export const signInOf = (
  calls: Call[],
  spelling: Map<string, string>,
  canProve: (call: Call) => boolean
): SignIn => {
  const seen = new Map(
    calls.map((call): [Call, Seen] => {
      const { headers, pageCookies = [] } = call.step;
      const schemes = new Map(
        headers.flatMap((header) =>
          headerSchemes(header, spelling, pageCookies)
        )
      );
      const hasCookies = headers.some(({ name }) => COOKIE.test(name));
      return [call, { schemes, hasCookies }];
    })
  );
  const schemes = new Map(
    [...seen.values()]
      .flatMap((one) => [...one.schemes])
      .toSorted(([a], [b]) => compare(a, b))
  );
  const anonymous = calls.filter((call) => canProve(call) && isAnonymous(call));
  if (anonymous.some(({ step }) => isOk(step))) {
    return { schemes, security: [] };
  }
  const worked = calls.filter(({ step }) => isOk(step));
  const wasRefused = anonymous.some(({ step }) => step.status === UNAUTHORIZED);
  const [only, ...others] = schemes.keys();
  const isProven =
    wasRefused &&
    only !== undefined &&
    others.length === 0 &&
    worked.length > 0 &&
    worked.every(
      (call) => isWhole(call.step) && seen.get(call)?.schemes.has(only)
    );
  if (isProven) {
    return { schemes, security: [{ [only]: [] }] };
  }
  const hadOne =
    schemes.size > 0 || [...seen.values()].some(({ hasCookies }) => hasCookies);
  return hadOne
    ? { schemes, description: words([...schemes.keys()], wasRefused) }
    : { schemes };
};
