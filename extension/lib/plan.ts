// Pure: the plan of a script, made from steps + links (from correlate.ts), and what every generator says of it: how to run it, which
// variables it needs, and a step in words. The generators turn the plan into a language: codegen.ts, bash.ts and playwright.ts.

import {
  correlate,
  expected,
  isIdLike,
  leaves,
  parseJson,
  safeDecode,
} from "./correlate.ts";
import { isSecretWhateverValue, isSendable, ruleOf } from "./headers.ts";
import { formsOf } from "./page-forms.ts";
import {
  PREFIX,
  PASSWORD_FIELD,
  EMAIL,
  toRef,
  urlParts,
  planBody,
  secretName,
  fieldKey,
  secretFields,
  nameSecrets,
  piecesOf,
} from "./plan-fields.ts";
import type { SecretAt } from "./plan-fields.ts";
import { RUN, runCommand, runIntro, inComment } from "./run-command.ts";
import { findSignIn } from "./sign-in.ts";
import { hasStandIn } from "./stand-ins.ts";
import type {
  Blocked,
  HowToRun,
  Link,
  NamedValue,
  Output,
  Place,
  Plan,
  PlannedSignIn,
  PlannedBase,
  PlannedHeader,
  PlannedStep,
  Ref,
  SecretField,
  SentStep,
  Step,
  Target,
  TypedValue,
} from "./types.ts";

export {
  PREFIX,
  PASSWORD_FIELD,
  PLAIN_SEGMENT,
  JS_IDENTIFIER,
  pathKey,
  planBody,
  piecesOf,
  fieldVariable,
  fieldKey,
  requestFields,
  secretFields,
  answerName,
  jsAccess,
  optionalAccess,
  label,
} from "./plan-fields.ts";
export type { PiecesAt, SecretAt } from "./plan-fields.ts";
export {
  LOWEST_NODE,
  RUN,
  requiredNames,
  runCommand,
  runFile,
  runIntro,
  expiryComment,
  renewal,
  inComment,
} from "./run-command.ts";

export { SECRET_FIELD, SECRET_HEADER } from "./headers.ts";
const COOKIE = `${PREFIX}COOKIE`;
/** The variable for the address of a sign-in, which is no secret. */
export const ADDRESS_VARIABLE = new RegExp(`^${EMAIL}(_\\d+)?$`, "u");
const COOKIE_HEADER = /^cookie$/iu;
const ORIGIN_HEADER = /^origin$/iu;
const HIDDEN_RESPONSE = "it can hold a session token";
const HIDDEN_SOURCE = "a later step sends a value from it in a secret header";
const ACCEPT_HEADER = /^accept$/iu;
const HTTP_ORIGIN = /^https?:\/\//iu;

/** True for a header the script sends exactly as recorded, and does not read from an environment variable. */
export const isHardCodedHeader = (header: NamedValue): boolean =>
  ruleOf(header) === "recorded";
const isSecretHeader = (header: NamedValue): boolean =>
  ruleOf(header) === "secret";

// "*/*" is what curl, fetch and Playwright send by themselves.
const isWorthSending = (accept: string): boolean =>
  isSendable(accept) && accept.trim() !== "*/*";

export const EMPTY =
  'No requests to replay: none was recorded, or "Origins to keep" hides them all.';
const ALL_LEFT_OUT =
  "No requests to replay: every recorded request was left out.";
const BLOCKED = "This chain cannot be replayed as recorded.";
// Where a request holds a value, in words.
const PLACES: Record<Place["where"], string> = {
  path: "URL path",
  query: "query string",
  body: "body",
  form: "body",
  header: "headers",
};

// ---------- plan: the language-neutral shape every generator renders ----------

const stepName = (step: Step, index: number, stepLinks: Link[]): string => {
  const linked = new Set(
    stepLinks.filter((link) => link.where === "path").map((link) => link.at)
  );
  const segments = new URL(step.url).pathname.split("/");
  const word =
    segments.findLast(
      (segment, at) => segment !== "" && !linked.has(at) && !isIdLike(segment)
    ) ?? "";
  const camel = word
    .replaceAll(/[^A-Za-z0-9]+(?<next>.)?/gu, (_, next?: string) =>
      next ? next.toUpperCase() : ""
    )
    .replace(/^[^A-Za-z]+/u, "");
  return camel === ""
    ? `step${index + 1}`
    : `${camel.charAt(0).toLowerCase()}${camel.slice(1)}${index + 1}`;
};
const NEW_KEY = "IDEMPOTENCY_KEY";
/** Why a script makes such a key itself, for a comment. */
export const NEW_IN_EACH_RUN =
  "New in each run: to the recorded key the site gives the recorded answer again, or it refuses the call.";

/** The variable for the ending that is put behind the ticked values. */
const ENDING = "ENDING";
/** What a script says of it, for a comment and for a message. */
export const ENDING_COMMENT =
  "New in each run, and put behind the typed values that are ticked: so a name that must be unique is.";
export const ENDING_MESSAGE = "This run marks its test data with";

const originOf = (step: Pick<Step, "url">): string => new URL(step.url).origin;
const isLeftOut = (step: Pick<Step, "leftOut">): boolean =>
  Boolean(step.leftOut);

type ReplayedStep = Step & { lostCookies?: string[] };

// A left-out step sends nothing. It keeps its place and its number, and none of its URL, headers,
// body, cookies or response reaches the plan: no variable, no cookie jar and no link comes from it.
// The names of the cookies it set are kept apart as `lostCookies`: a replay never gets those cookies.
const withoutLeftOut = (steps: Step[]): ReplayedStep[] =>
  steps.map((step) =>
    isLeftOut(step)
      ? {
          ...step,
          url: `${originOf(step)}/`,
          headers: [],
          body: null,
          responseBody: null,
          setCookies: [],
          lostCookies: step.setCookies,
        }
      : step
  );

// A step in words, for a comment or a message: the method and the path as recorded. Query values are
// not shown (one may be a secret), and the path segment `hiddenSegment` is shown as a placeholder.
const plainLabel = (
  step: Step,
  hiddenSegment = -1,
  hiddenTexts: ReadonlySet<string> = new Set()
): string => {
  const url = new URL(step.url);
  const path = url.pathname
    .split("/")
    .map((segment, index) =>
      index === hiddenSegment || hiddenTexts.has(safeDecode(segment))
        ? "{recorded value}"
        : segment
    )
    .join("/");
  const query = [...url.searchParams.keys()]
    .map((name) => `${encodeURIComponent(name)}=…`)
    .join("&");
  return `${step.method} ${path}${query === "" ? "" : `?${query}`}`;
};

const leftOutLine = (step: Step, index: number): string =>
  `${index + 1}. Left out: ${plainLabel(step)} (${step.leftOut})`;

const cookieNames = (header: string): string[] =>
  header
    .split(";")
    .map((pair) => expected(pair.split("=")[0], "the name of a cookie").trim())
    .filter(Boolean);
const sentCookies = (step: Step): string[] =>
  step.headers
    .filter(({ name }) => COOKIE_HEADER.test(name))
    .flatMap(({ value }) => cookieNames(value));
const sameOrigin = (a: Step, b: Step): boolean => originOf(a) === originOf(b);

// The first left-out step that set a cookie which a later step to its origin sends, and which no step
// that is sent had set by then. -1 when there is none. `steps` come from withoutLeftOut.
const lostCookieSetter = (steps: ReplayedStep[]): number =>
  steps.findIndex((setter, at) =>
    (setter.lostCookies ?? []).some((name) =>
      steps.some(
        (step, index) =>
          index > at &&
          sameOrigin(step, setter) &&
          sentCookies(step).includes(name) &&
          !steps
            .slice(0, index)
            .some(
              (earlier) =>
                sameOrigin(earlier, setter) && earlier.setCookies.includes(name)
            )
      )
    )
  );

type CookieMode = "jar" | "variable";

/**
 * How each origin's cookies are replayed, as a Map of origin -> 'jar' or 'variable':
 * - 'jar': a response set the session's cookies during the recording, so the script keeps what the server sets.
 * - 'variable': cookies were sent that the recording does not explain (it started after the sign-in), so
 *   the script reads them from QADADDY_COOKIE. Also when a cookie that responses set was already sent before
 *   the first response set it: the session is older than the recording.
 *   And when a step needs a cookie that only a left-out step set: a jar would never hold it.
 * A cookie no response ever sets (set by the page's own JavaScript) decides nothing, and is not replayed by a jar.
 */
const cookieModes = (steps: ReplayedStep[]): Map<string, CookieMode> => {
  const origins = [...new Set(steps.map(originOf))];
  return new Map(
    origins.flatMap((origin): [origin: string, mode: CookieMode][] => {
      const own = steps.filter((step) => originOf(step) === origin);
      if (lostCookieSetter(own) !== -1) {
        return [[origin, "variable"]];
      }
      const fromServer = new Set(own.flatMap((step) => step.setCookies));
      if (fromServer.size === 0) {
        return own.some((step) => sentCookies(step).length > 0)
          ? [[origin, "variable"]]
          : [];
      }
      const isOlder = own.some((step, index) => {
        const setBefore = new Set(
          own.slice(0, index).flatMap((earlier) => earlier.setCookies)
        );
        return sentCookies(step).some(
          (name) => fromServer.has(name) && !setBefore.has(name)
        );
      });
      return [[origin, isOlder ? "variable" : "jar"]];
    })
  );
};

// The addresses that are sent requests, in the order of their first one: BASE_URL, BASE_URL_2...
const baseOrigins = (steps: Step[]): string[] => [
  ...new Set(steps.filter((step) => !isLeftOut(step)).map(originOf)),
];

/** A note for the panel when the script will send the session the browser had as QADADDY_COOKIE, or '' when it will not. */
export const cookieNote = (steps: Step[]): string => {
  const sent = withoutLeftOut(steps);
  const modes = cookieModes(sent);
  const origins = baseOrigins(sent);
  const needed = origins
    .flatMap((origin, index) =>
      modes.get(origin) === "variable"
        ? [
            origins.length === 1
              ? COOKIE
              : `${numbered(COOKIE, index)} (for ${origin})`,
          ]
        : []
    )
    .join(" and ");
  if (needed === "") {
    return "";
  }
  // A sign-in that is a Server Action sets the cookie in a step the script cannot send.
  const setter = lostCookieSetter(sent);
  const why =
    setter === -1
      ? `No sign-in call was recorded before the session was used, so the script sends the session cookie that the browser had, as ${needed}.`
      : `Step ${setter + 1}, which set a cookie, is left out of the script, so the script sends the cookie that the browser had then, as ${needed}.`;
  return `${why} ${COOKIE_RUNS_OUT}`;
};

const COOKIE_RUNS_OUT =
  "That cookie runs out: record again from the sign-in page.";
const AGAIN: Record<PlannedSignIn["rule"], string> = {
  password: "Each run signs in again with the recorded user name and password.",
  cookie: "Each run sends it again and uses the cookie it answers.",
  token: "Each run sends it again and uses the token it answers.",
};

const stepAt = (steps: Step[], index: number): Step =>
  expected(steps[index], "a step at this place");
const headerAt = (
  steps: Step[],
  { toStep, at }: { toStep: number; at: number }
): NamedValue =>
  expected(stepAt(steps, toStep).headers[at], "a header at this place");

// Why each response is not printed, or null when it is. One can hold a session token: to a step that sends a
// password, or the first one to set a cookie. And when secrets are redacted, one that holds a value a later
// step sends in a secret header (a CSRF token, a bearer token), whether it is the linked response or repeats it.
const hiddenResponses = (
  steps: Step[],
  fields: SecretField[],
  links: Link[],
  redact: boolean
): (string | null)[] => {
  const isSecret = (link: Link): boolean =>
    link.where === "header" &&
    isSecretWhateverValue(headerAt(steps, link).name);
  const sent = new Set(
    redact ? links.filter(isSecret).map(({ value }) => value) : []
  );
  return steps.map((step, index) => {
    const inBody = new RegExp(`^${index}:(body|form):`, "u");
    const sendsPassword = fields.some(
      ({ key, name, optional }) =>
        !optional && inBody.test(key) && PASSWORD_FIELD.test(name)
    );
    const earlier = new Set(
      steps
        .slice(0, index)
        .filter((other) => originOf(other) === originOf(step))
        .flatMap((other) => other.setCookies)
    );
    if (sendsPassword || step.setCookies.some((name) => !earlier.has(name))) {
      return HIDDEN_RESPONSE;
    }
    return sent.size > 0 &&
      leaves(parseJson(step.responseBody)).some(({ value }) =>
        sent.has(String(value))
      )
      ? HIDDEN_SOURCE
      : null;
  });
};

export const numbered = (name: string, index: number): string =>
  index === 0 ? name : `${name}_${index + 1}`;

/**
 * The targets among `targets` (from correlate's `unlinked` or `blocked`) whose recorded value the script
 * sends as it is. A secret-named value is read from an environment variable, and a header is sent as
 * recorded only when it is kept and is not a secret.
 */
export const hardCoded = <T extends Target>(
  targets: T[],
  steps: Step[],
  links: Link[]
): T[] => {
  const secretKeys = new Set(secretFields(steps, links).map(({ key }) => key));
  return targets.filter((target) =>
    target.where === "header"
      ? isHardCodedHeader(headerAt(steps, target))
      : !secretKeys.has(target.key)
  );
};

/**
 * Why the chain cannot be replayed, one entry per value: a step that is sent needs a value that only
 * the response of a left-out step returned. Each is correlate's `blocked` target plus `message`.
 * Empty when the script can run. The scripts stop before their first request when it is not.
 */
export const blockers = (
  steps: Step[],
  links: Link[]
): (Blocked & { message: string })[] =>
  hardCoded(correlate(steps).blocked, steps, links).map((target) => {
    const { toStep, fromStep, where, at } = target;
    const label = plainLabel(stepAt(steps, toStep), where === "path" ? at : -1);
    return {
      ...target,
      message: `Step ${toStep + 1} (${label}) sends a value in its ${PLACES[where]} that only the response of step ${fromStep + 1} returned, and step ${fromStep + 1} is left out (${stepAt(steps, fromStep).leftOut}).`,
    };
  });

/** What to do about `blockers`, in one sentence. */
export const blockerAdvice = (found: Pick<Blocked, "toStep">[]): string => {
  const numbers = [...new Set(found.map(({ toStep }) => toStep + 1))];
  return `Remove step${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")} in the panel to get a script that runs the rest.`;
};

// A JWT, after its scheme word if it has one ("Bearer ").
const JWT = /^(?<scheme>[A-Za-z]+ +)?[\w-]+\.(?<claims>[\w-]+)\.[\w-]*$/u;

// When the JWT in a header value expires, as 2026-12-15T17:30:00Z. null when it is not a JWT or does not say.
const tokenExpiry = (value: string): string | null => {
  const claims = JWT.exec(value)?.[2];
  if (claims === undefined) {
    return null;
  }
  try {
    const { exp }: { exp?: unknown } = JSON.parse(
      atob(claims.replaceAll("-", "+").replaceAll("_", "/"))
    );
    return typeof exp === "number" && exp > 0
      ? new Date(exp * 1000).toISOString().replace(/\.\d+/u, "")
      : null;
  } catch {
    // no JSON after all, or a time no date can hold
    return null;
  }
};

interface Token {
  name: string;
  value: string;
  variable: string;
}
interface SentSecret extends NamedValue {
  origin: string;
  header: string;
}
// Two names can give one variable (api-key and api.key), and are two headers all the same.
const tokenKey = (origin: string, header: string): string =>
  `${origin} ${header.toLowerCase()}`;

/**
 * The variable of each unlinked secret header, per address, so that a token goes only where it was
 * recorded: QADADDY_AUTHORIZATION, and QADADDY_AUTHORIZATION_2 when BASE_URL_2 was sent another value. One value
 * sent to two addresses is one variable. The number is a higher one when a header has that name itself.
 * ponytail: it holds the first value recorded for the address. A token that rotates between steps and
 * that no recorded response returned is sent as that one value.
 */
const nameTokens = (
  secretHeaders: SentSecret[],
  bases: PlannedBase[]
): Map<string, Token> => {
  const tokens = new Map<string, Token>();
  const headerNames = new Set(secretHeaders.map(({ name }) => name));
  const freeName = (name: string, index: number): string => {
    const variable = numbered(name, index);
    const isTaken =
      headerNames.has(variable) ||
      [...tokens.values()].some((token) => token.variable === variable);
    return isTaken ? freeName(name, index + 1) : variable;
  };
  for (const [index, { origin }] of bases.entries()) {
    for (const { name, value, header } of secretHeaders.filter(
      (secret) => secret.origin === origin
    )) {
      if (tokens.has(tokenKey(origin, header))) {
        continue;
      }
      const taken = [...tokens.values()].filter((token) => token.name === name);
      const variable =
        taken.find((token) => token.value === value)?.variable ??
        (taken.length === 0 ? name : freeName(name, index));
      tokens.set(tokenKey(origin, header), { name, value, variable });
    }
  }
  return tokens;
};

type HeaderLink = Extract<Link, { where: "header" }>;
/** True for a link into a header that is not sent, because its name is not known. */
const isLinkLost = (link: Link, steps: Step[]): boolean =>
  link.where === "header" &&
  hasStandIn(stepAt(steps, link.toStep).headers[link.at]?.name ?? "");

// The variables of the password fields that step `index` sends, each once: as `nameSecrets` named them, so a second password
// that differs from an earlier one is QADADDY_PASSWORD_2.
const passwordVariables = (
  fields: SecretField[],
  index: number,
  variables: Map<string, string>
): string[] => {
  const inBody = new RegExp(`^${index}:(body|form):`, "u");
  return [
    ...new Set(
      fields
        .filter(
          ({ key, name }) => inBody.test(key) && PASSWORD_FIELD.test(name)
        )
        .map(({ key, name }) => variables.get(key) ?? name)
    ),
  ];
};

export const buildPlan = (
  allSteps: Step[],
  allLinks: Link[],
  redact: boolean,
  typed: TypedValue[] = []
): Plan => {
  const ticked = typed.filter(({ isTicked }) => isTicked);
  const steps = withoutLeftOut(allSteps);
  const links = allLinks.filter(
    (link) =>
      !isLeftOut(stepAt(steps, link.toStep)) &&
      !isLeftOut(stepAt(steps, link.fromStep)) &&
      !isLinkLost(link, steps)
  );
  const modes = cookieModes(steps);
  // A page whose API is on another address shows up only in the Origin header. It gets a variable too.
  const pageOrigins = steps
    .flatMap((step) => step.headers)
    .filter(
      ({ name, value }) => ORIGIN_HEADER.test(name) && HTTP_ORIGIN.test(value)
    )
    .map(({ value }) => value);
  const bases = [...new Set([...baseOrigins(steps), ...pageOrigins])].map(
    (origin, index): PlannedBase => ({
      name: numbered("BASE_URL", index),
      origin,
      jar:
        modes.get(origin) === "jar"
          ? { name: numbered("JAR", index), file: index + 1 }
          : null,
      cookie: modes.get(origin) === "variable" ? numbered(COOKIE, index) : null,
    })
  );
  const baseOf = (step: Step): PlannedBase =>
    expected(
      bases.find(({ origin }) => origin === originOf(step)),
      "the address of a step that is sent"
    );
  const headerLink = (stepIndex: number, at: number): HeaderLink | undefined =>
    links.find(
      (link): link is HeaderLink =>
        link.toStep === stepIndex && link.where === "header" && link.at === at
    );
  // A linked header takes its value from an earlier response, so it needs no variable.
  const secretHeaders = steps.flatMap((step, stepIndex) =>
    step.headers
      .filter(
        (header, at) =>
          isSecretHeader(header) &&
          !COOKIE_HEADER.test(header.name) &&
          !headerLink(stepIndex, at)
      )
      .map(({ name, value }): SentSecret => ({
        origin: originOf(step),
        header: name,
        name: secretName(name),
        value,
      }))
  );
  const tokens = nameTokens(secretHeaders, bases);
  // A Cookie header is a secret of its own origin (QADADDY_COOKIE, QADADDY_COOKIE_2...), and of no variable at all when that origin has a jar.
  const headerVariable = (step: Step, name: string): string | undefined =>
    COOKIE_HEADER.test(name)
      ? (baseOf(step).cookie ?? undefined)
      : tokens.get(tokenKey(originOf(step), name))?.variable;
  const recordedSecrets = steps.flatMap((step, stepIndex) =>
    step.headers.flatMap((header, at) => {
      const { name, value } = header;
      const variable =
        isSecretHeader(header) && !headerLink(stepIndex, at)
          ? headerVariable(step, name)
          : undefined;
      return variable ? [{ name: variable, header: name, value }] : [];
    })
  );
  const headerSecrets = recordedSecrets.filter(
    ({ name }, index) =>
      recordedSecrets.findIndex((other) => other.name === name) === index
  );
  const fields = secretFields(steps, links);
  const { secrets, variables } = nameSecrets(headerSecrets, fields);
  // One new key for each recorded one: a call that the page sent again has the same key again.
  const newValues = new Map(
    [
      ...new Set(
        steps.flatMap((step, stepIndex) =>
          step.headers
            .filter(
              (header, at) =>
                ruleOf(header) === "new" && !headerLink(stepIndex, at)
            )
            .map(({ value }) => value)
        )
      ),
    ].map((value, index) => [
      value,
      { name: numbered(NEW_KEY, index), isQuoted: /^".*"$/u.test(value) },
    ])
  );
  const expiring = headerSecrets.flatMap(({ name, header, value }) => {
    const expires = tokenExpiry(value);
    return expires === null
      ? []
      : [
          {
            name,
            header,
            expires,
            example: `${JWT.exec(value)?.[1] ?? ""}<new token>`,
          },
        ];
  });

  const hidden = hiddenResponses(steps, fields, links, redact);
  const planned = steps.map((step, index): PlannedStep => {
    const stepLinks = links.filter((link) => link.toStep === index);
    if (isLeftOut(step)) {
      return {
        name: stepName(step, index, []),
        leftOut: leftOutLine(stepAt(allSteps, index), index),
        hidden: null,
        url: [],
        headers: [],
        body: null,
      };
    }
    const secretAt: SecretAt = (where, at) =>
      variables.get(fieldKey(index, where, at));
    const piecesAt = piecesOf(ticked, index);
    const base = baseOf(step);
    const { cookie } = base;
    const recorded = step.headers.flatMap((header, at): PlannedHeader[] => {
      const { name, value } = header;
      if (COOKIE_HEADER.test(name)) {
        return cookie ? [{ name, secret: cookie }] : [];
      }
      // A linked header is sent whatever its name: the server gave the value out to get it back.
      const link = headerLink(index, at);
      if (link) {
        return [{ name, ref: toRef(link), prefix: link.prefix }];
      }
      // Origin follows the base URL it was recorded as, so it stays right when BASE_URL points elsewhere.
      if (ORIGIN_HEADER.test(name)) {
        return [
          {
            name,
            base: bases.find(({ origin }) => origin === value)?.name,
            value,
          },
        ];
      }
      if (ACCEPT_HEADER.test(name) && !isWorthSending(value)) {
        return [];
      }
      const rule = ruleOf(header);
      if (rule === "secret") {
        return [{ name, secret: headerVariable(step, name) }];
      }
      if (rule === "new") {
        return [{ name, newValue: newValues.get(value) }];
      }
      return rule === "recorded" ? [{ name, value }] : [];
    });
    const notSent = step.headers.flatMap((header, at) => {
      const rule = headerLink(index, at) ? "recorded" : ruleOf(header);
      return typeof rule === "object"
        ? [`The header ${header.name} is not sent: ${rule.notSent}.`]
        : [];
    });
    // QADADDY_COOKIE goes on every step to its origin: Chrome records some requests without their Cookie header.
    const lacksCookie =
      cookie !== null && !recorded.some(({ name }) => COOKIE_HEADER.test(name));
    return {
      name: stepName(step, index, stepLinks),
      method: step.method,
      status: step.status,
      base: base.name,
      jar: base.jar?.name ?? null,
      hidden: expected(hidden[index], "a reason or null for each step"),
      url: urlParts(step, stepLinks, secretAt, piecesAt),
      headers: lacksCookie
        ? [...recorded, { name: "Cookie", secret: cookie }]
        : recorded,
      notSent,
      body: planBody(step, stepLinks, secretAt, piecesAt),
      ...(step.isPageLoad ? { isPageLoad: true } : {}),
      ...formsOf(steps, links, index, redact),
    };
  });
  // A secret in a URL must be percent-encoded, and the URL must then stay out of error messages.
  const hasUrlSecret = planned.some((step) =>
    step.url.some(
      (part) => typeof part !== "string" && part.secret !== undefined
    )
  );
  // Every value put into a form-encoded body is percent-encoded, a linked one too: the replay's value may hold "+" or "&".
  const fillsForm = planned.some((step) => step.body?.encoded === true);
  const fillsQuery = planned.some((step) =>
    step.url.some((part) => typeof part !== "string" && part.encoded === true)
  );
  const found = blockers(allSteps, allLinks);
  const call = findSignIn(steps, links);
  const blocked =
    found.length === 0
      ? []
      : [BLOCKED, ...found.map(({ message }) => message), blockerAdvice(found)];
  return {
    bases,
    secrets,
    variables,
    newValues: [...newValues.values()],
    expiring,
    steps: planned,
    sent: planned.filter((step): step is SentStep => !step.leftOut),
    blocked,
    hasUrlSecret,
    needsUrlencode: hasUrlSecret || fillsForm || fillsQuery,
    ending: ticked.length > 0 ? ENDING : "",
    signIn:
      call === null
        ? null
        : {
            name: expected(planned[call.index], "the sign-in step").name,
            number: call.index + 1,
            rule: call.rule,
            passwords: passwordVariables(fields, call.index, variables),
          },
  };
};

/** The line for the panel and the command that names the step that signs in, or '' when none does. `redact`: the file was cleaned. */
export const signInNote = (
  steps: Step[],
  links: Link[],
  redact = false
): string => {
  const { signIn, secrets } = buildPlan(steps, links, redact);
  if (signIn === null) {
    return "";
  }
  // The line goes to stderr too: a secret that the address repeats, also a token without its scheme, is not shown.
  const secretTexts = new Set(
    secrets
      .flatMap(({ value }) => [value, value.split(" ").at(-1) ?? ""])
      .filter((text) => text !== "")
  );
  const { number, rule, passwords } = signIn;
  const again =
    rule === "password" && redact && passwords.length > 0
      ? `Each run signs in again with the password from ${passwords.join(" and ")}.`
      : AGAIN[rule];
  const label = plainLabel(stepAt(steps, number - 1), -1, secretTexts);
  return `Step ${number} signs in: ${label}. ${again}`;
};

export const stepRefs = (
  step: Pick<PlannedStep, "url" | "headers" | "body">
): Ref[] =>
  [
    ...step.url,
    ...step.headers.flatMap(({ ref }) => ref ?? []),
    ...(step.body?.parts ?? []),
    ...(step.body?.refs?.values() ?? []),
  ].filter(
    (part): part is Ref => typeof part !== "string" && part.path !== undefined
  );

// The first lines of a script, without the comment sign.
export const intro = (plan: Plan): string[] => {
  const leftOut = plan.steps.length - plan.sent.length;
  return [
    `Generated by QADaddy: replays ${plan.sent.length} recorded request${plan.sent.length === 1 ? "" : "s"}.`,
    ...(leftOut > 0
      ? [
          `${leftOut} more ${leftOut === 1 ? "was" : "were"} left out, because a script cannot replay ${leftOut === 1 ? "it" : "them"}. Each is named below, at its place in the chain.`,
        ]
      : []),
    "Values returned by earlier steps are passed to later steps instead of being hard-coded.",
  ];
};

/** How to run the script that the generator of `language` ('typescript', 'bash' or 'playwright') writes, or null when there is nothing to run. */
export const howToRun = (
  language: Output,
  steps: Step[],
  links: Link[],
  { redact = true }: { redact?: boolean } = {}
): HowToRun | null => {
  if (steps.every(isLeftOut)) {
    return null;
  }
  return {
    file: RUN[language].file,
    intro: runIntro(language),
    command: runCommand(language, buildPlan(steps, links, redact), redact),
  };
};

// For a recording with nothing a script can send.
export const nothingToReplay = (plan: Plan, comment: string): string =>
  `${[ALL_LEFT_OUT, ...plan.steps.map((step) => step.leftOut)].map((line) => `${comment} ${inComment(line ?? "")}`).join("\n")}\n`;
