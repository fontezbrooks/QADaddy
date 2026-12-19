// What the recorded calls are, for the refusal test: which one signs in, what each request holds that proves who sends it, whose
// record an id is, and what each step gives to the later ones. refusals.ts decides with it which calls must be refused.

import { childOf, isGraphql, isRead, itemAt } from "./browser-plan.ts";
import { PASSWORD_FIELD, SECRET_FIELD, requestFields } from "./codegen.ts";
import {
  SCHEME,
  expected,
  formFields,
  isIdLike,
  leaves,
  parseJson,
  safeDecode,
} from "./correlate.ts";
import { X_HEADER, isSecretWhateverValue } from "./headers.ts";
import type {
  Json,
  JsonPath,
  Leaf,
  Link,
  Place,
  Plan,
  PlannedHeader,
  RequestField,
  Step,
} from "./types.ts";

// ---------- what a request holds ----------

export const CSRF = /csrf|xsrf/iu;
// The CSRF token of ASP.NET.
export const ASP_NET_TOKEN = /^requestverificationtoken$/iu;
const COOKIE = /^cookie$/iu;
// An address, or the name of a field, with which somebody can be signed in without a password.
const SIGNS_IN =
  /(?:log|sign)[-_]?(?:in|on)|auth|sso|saml|callback|session|token|verif|activat|magic|invit/iu;
const CODE_FIELD = /code|otp|pin|ticket|nonce|sess|sid$|hash|sig|^t$/iu;
export const SIGN_OUT = /(?:log|sign)[-_]?(?:out|off)\b/iu;
// A header that can say who is calling.
const IDENTITY = /auth|key|token|session|secret|jwt|credential/iu;
const ACCOUNT_FIELD =
  /^(?:e-?mail(?:_?address)?|user(?:_?(?:name|id|email))?|login(?:_?(?:id|name|email))?|identifier|account(?:_?name)?|phone(?:_?number)?)$/iu;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const DIGITS = /^\d+$/u;
const isIdName = (name: string): boolean =>
  /(?:^|[_-])(?:id|uuid|guid|gid)s?$/iu.test(name) ||
  /[a-z](?:Id|ID|Uuid|UUID|Guid)s?$/u.test(name);
const lastName = (path: JsonPath): string =>
  String(path.findLast((key) => typeof key === "string") ?? "");
const isSecretName = (name: string): boolean =>
  SECRET_FIELD.test(name) || CSRF.test(name);

const segmentsOf = (step: Step): string[] =>
  new URL(step.url).pathname.split("/");
const isGiven = (value: Leaf["value"]): boolean =>
  value !== "" && value !== null && typeof value !== "boolean";

/** Every value that a step sends, as text: to tell what was known before an answer gave it. */
const sentValues = (step: Step): string[] => [
  ...segmentsOf(step).map(safeDecode),
  ...requestFields(step).map(({ value }) => String(value)),
  ...step.headers.flatMap(({ value }) => [
    value,
    SCHEME.exec(value)?.[2] ?? value,
  ]),
];

// The places of the writes in a batch of GraphQL. Any other write is one as a whole: [null].
const writePlaces = (step: Step): (number | null)[] => {
  const body = parseJson(step.body);
  if (!Array.isArray(body) || !isGraphql(step)) {
    return [null];
  }
  return body.flatMap((operation, place) =>
    isRead({ ...step, body: JSON.stringify(operation) }) ? [] : [place]
  );
};
const isAt = (place: number | null, path: JsonPath): boolean =>
  place === null || path[0] === place;

const operationNames = (step: Step): string[] =>
  [parseJson(step.body) ?? []]
    .flat()
    .map((operation) => childOf(operation, "operationName"))
    .filter((name) => typeof name === "string");

/** A call in words that stay the same in the next recording: GET /api/rooms/*, and the operation of GraphQL. */
const callName = (step: Step, linked: Set<Place["at"]>): string => {
  const path = segmentsOf(step)
    .map((segment, at) =>
      linked.has(at) || isIdLike(safeDecode(segment)) || DIGITS.test(segment)
        ? "*"
        : segment.replaceAll(",", "%2C")
    )
    .join("/");
  return [step.method, path, ...operationNames(step)].join(" ");
};

// ---------- what surely holds no secret ----------

// Only what is known to be harmless counts as such. What cannot be read, or is not known, can be a secret: a call is then tested, which at worst
// is a false alarm. The other way round a hole would stay unseen.

// What a browser adds by itself. Cookies are looked at on their own.
const BROWSER_HEADER =
  /^(?::.*|accept(?:-.*)?|cache-control|connection|content-(?:length|type)|cookie|dnt|host|if-(?:modified-since|none-match)|origin|pragma|priority|referer|sec-.*|te|upgrade-insecure-requests|user-agent)$/iu;
// The network adds it, and the Cookie with it. Chrome records some requests without both, and then nobody knows whether there was a cookie.
const FROM_NETWORK = /^accept-encoding$/iu;

// One or two words, or a number below 1000. A code, an address for mail, a sentence or JSON is none of these.
const isPlain = (value: Leaf["value"]): boolean =>
  value === null ||
  value === undefined ||
  typeof value === "boolean" ||
  /^(?:\d{1,3}|[a-z]{1,20}(?:[-_][a-z]{1,20})?)$/iu.test(String(value));
const isPlainPart = (segment: string): boolean =>
  /^(?:[a-z._-]*|v\d{1,3})$/iu.test(segment);
const isPlainName = (name: string): boolean =>
  !isIdLike(name) &&
  !isSecretName(name) &&
  !IDENTITY.test(name) &&
  !CODE_FIELD.test(name);

// Where a field holds the text of a GraphQL operation: in the body, in a part of a batch, or in the address.
const isTextField = ({ where, at, keys }: RequestField): boolean =>
  keys.length === 1 &&
  keys[0] === "query" &&
  (where !== "body" ||
    at.length === 1 ||
    (at.length === 2 && typeof at[0] === "number"));
const graphqlTexts = (step: Step): string[] =>
  requestFields(step)
    .filter(isTextField)
    .map(({ value }) => String(value));

/** True for a GraphQL query in which every argument is a variable. A text, a number or a word in it can be a secret, and so can what is no query. */
const isPlainQuery = (text: string): boolean => {
  const outside = text.replaceAll(/\([^()]*\)/gu, " ");
  const inside = (text.match(/\([^()]*\)/gu) ?? []).map((list) =>
    list.slice(1, -1)
  );
  const rest = inside.map((list) =>
    list
      .replaceAll(/\$\w+\s*:\s*\[*[a-z_]\w*[\]!]*/giu, "")
      .replaceAll(/\b\w+\s*:\s*\$\w+/gu, "")
  );
  return (
    /^\s*(?:query\b|fragment\b|\{)/u.test(text) &&
    /^[\w\s{},:.@]*$/u.test(outside) &&
    rest.every((list) => /^[\s,]*$/u.test(list)) &&
    inside.every((list) =>
      (list.match(/\b\w+(?=\s*:)/gu) ?? []).every(isPlainName)
    )
  );
};

const isPlainField = (field: RequestField): boolean => {
  const { keys, value } = field;
  const name = keys.at(-1) ?? "";
  if (!keys.every(isPlainName)) {
    return false;
  }
  // "?x7Kp": the name itself can be a code
  if (value === "") {
    return /^[a-z_-]+$/iu.test(name);
  }
  if (name === "operationName") {
    return /^\w+$/u.test(String(value));
  }
  return isPlain(value) || (isTextField(field) && isPlainQuery(String(value)));
};

/** True when every part of a call can be read and none of them can say who is calling. Its cookies are not looked at. */
const isHarmless = (step: Step): boolean => {
  const canBeRead =
    !step.body ||
    parseJson(step.body) !== undefined ||
    formFields(step)?.encoded === true;
  return (
    canBeRead &&
    segmentsOf(step).map(safeDecode).every(isPlainPart) &&
    requestFields(step).every(isPlainField) &&
    step.headers.every(
      ({ name, value }) =>
        BROWSER_HEADER.test(name) ||
        (!IDENTITY.test(name) && !CSRF.test(name) && isPlain(value))
    )
  );
};

// ---------- whose record an id is ----------

// Parts of an answer that name somebody or something else than the record that the call made.
const OTHERS =
  /^(?:owner|user|author|creator|createdby|updatedby|member|account|org|organi[sz]ation|tenant|team|workspace|company|customer|parent|profile|me|viewer)s?$/iu;
const bare = (text: string): string =>
  text.toLowerCase().replaceAll(/[^a-z]/gu, "");

/** True when the value at `path` of the answer to `step` is the id of what the step made, and not of its owner. */
const isOwnId = (path: JsonPath, step: Step): boolean => {
  const address = bare(
    [segmentsOf(step).join(" "), ...operationNames(step)].join(" ")
  );
  const names = path.filter((key) => typeof key === "string");
  const last = names.at(-1) ?? "id";
  const [, stem] = /^(?<stem>.+?)_?(?:id|uuid|guid|gid)$/iu.exec(last) ?? [];
  if (
    stem !== undefined &&
    bare(stem) !== "" &&
    !address.includes(bare(stem))
  ) {
    return false;
  }
  return names
    .slice(0, -1)
    .every(
      (name) =>
        !OTHERS.test(bare(name)) ||
        address.includes(bare(name).replace(/s$/u, ""))
    );
};

// ---------- the steps ----------

export const hasWorked = (step: Step): boolean =>
  !step.leftOut && step.status < 400;

/** The sign-in of a recording: its place in the steps, and the fields with the user name and the password. */
export interface SignIn {
  index: number;
  account: RequestField;
  passwords: RequestField[];
}

const typed = (step: Step): RequestField[] =>
  requestFields(step).filter(
    ({ where, value }) =>
      where !== "query" && typeof value === "string" && value !== ""
  );

const passwordsOf = (step: Step): RequestField[] =>
  typed(step).filter(({ keys }) =>
    keys.some((key) => PASSWORD_FIELD.test(key))
  );

const accountOf = (step: Step): RequestField | undefined =>
  typed(step).find(({ keys }) => ACCOUNT_FIELD.test(keys.at(-1) ?? ""));

// A sign-in sends a password and an address. Without the address nobody else can be signed in.
const findSignIn = (steps: Step[]): SignIn | null => {
  const index = steps.findIndex(
    (step) =>
      hasWorked(step) &&
      step.status > 0 &&
      passwordsOf(step).length > 0 &&
      accountOf(step) !== undefined
  );
  if (index === -1) {
    return null;
  }
  const step = itemAt(steps, index);
  return {
    index,
    account: expected(accountOf(step), "the user name of a sign-in"),
    passwords: passwordsOf(step),
  };
};

const cookieNames = (step: Step): string[] =>
  step.headers
    .filter(({ name }) => COOKIE.test(name))
    .flatMap(({ value }) =>
      value.split(";").map((pair) => itemAt(pair.split("="), 0).trim())
    );

// What GraphQL answers to a call that worked. Without data a refusal could not be told from it.
const givesValue = (value: Json | undefined): boolean =>
  value !== null && typeof value === "object"
    ? Object.entries(value).some(
        ([key, item]) => key !== "__typename" && givesValue(item)
      )
    : value !== null && value !== undefined;
const hasErrors = (errors: Json | undefined): boolean =>
  Boolean(
    typeof errors === "string" || Array.isArray(errors)
      ? errors.length
      : childOf(errors, "length")
  );
export const hasGraphqlAnswer = (step: Step): boolean =>
  [parseJson(step.responseBody) ?? {}]
    .flat()
    .every(
      (answer) =>
        !hasErrors(childOf(answer, "errors")) &&
        givesValue(childOf(answer, "data"))
    );

/** What a header says: a cookie, the CSRF token, who is calling, the same for the app and not for the user, or none of these. */
type HeaderKind = "cookie" | "token" | "identity" | "app" | "plain";
type HeadersOf = (index: number, ...kinds: HeaderKind[]) => PlannedHeader[];
type LinkedField = RequestField & { link: Link | undefined };
/** What readSteps() tells. An `index` is the place of a step, and the lists have an item for each step. `start` is the place of the sign-in, or -1. */
export interface Facts {
  signIn: SignIn | null;
  start: number;
  names: string[];
  linksOf: Link[][];
  recordLinks: Link[][];
  hasOldId: boolean[];
  headersOf: HeadersOf;
  fieldsOf: (index: number) => LinkedField[];
  secretsIn: (index: number, inQuery: boolean) => LinkedField[];
  sendsSession: (index: number) => boolean;
  isBeforeSignIn: (index: number) => boolean;
  isAlsoBefore: (index: number) => boolean;
  isMade: (link: Link) => boolean;
  makesRecord: (index: number) => boolean;
  namesNoRecord: (index: number) => boolean;
  isApps: (value: unknown, link?: Link) => boolean;
}

/** What the cookies of a step say: 'none', 'everybody' (only such as everybody gets), or 'unknown'. */
const whatCookiesSay = (
  sent: string[],
  known: Set<string>
): "none" | "everybody" | "unknown" => {
  if (sent.length === 0) {
    return known.size > 0 ? "unknown" : "none";
  }
  return sent.every((name) => known.has(name)) ? "everybody" : "unknown";
};

const originOf = (step: Step): string => new URL(step.url).origin;

// A short id, such as 42, stands in many texts by chance. It counts as given before only under the name of an id.
const namedIds = (step: Step): Leaf[] =>
  leaves(parseJson(step.responseBody)).filter(
    ({ value, path }) => isGiven(value) && isIdName(lastName(path))
  );

/** What the steps of a recording tell, as questions about the step at a place. `plan` comes from buildPlan(). */
export const readSteps = (steps: Step[], links: Link[], plan: Plan): Facts => {
  const signIn = findSignIn(steps);
  const start = signIn?.index ?? -1;
  const stepAt = (index: number): Step => itemAt(steps, index);
  const linksOf = steps.map((_, index) =>
    itemAt(plan.steps, index).leftOut
      ? []
      : links.filter(
          ({ toStep, fromStep }) =>
            toStep === index && !stepAt(fromStep).leftOut
        )
  );
  const linkAt = (
    index: number,
    where: Place["where"],
    at: Place["at"]
  ): Link | undefined =>
    itemAt(linksOf, index).find(
      (link) =>
        link.where === where && JSON.stringify(link.at) === JSON.stringify(at)
    );
  const names = steps.map((step, index) =>
    callName(
      step,
      new Set(
        itemAt(linksOf, index)
          .filter(({ where }) => where === "path")
          .map(({ at }) => at)
      )
    )
  );

  // What was sent with the sign-in, or before it, belongs to the app and not to the user.
  const early = new Set(
    steps
      .slice(0, start + 1)
      .filter((step) => !step.leftOut)
      .flatMap(sentValues)
  );
  const isApps = (value: unknown, link?: Link): boolean =>
    link ? link.fromStep < start : early.has(String(value));

  // The headers of a step, in the words of `plan`, by what they say.
  const headerKind = (
    index: number,
    { name, value, secret, newValue }: PlannedHeader
  ): HeaderKind => {
    if (COOKIE.test(name)) {
      return "cookie";
    }
    if (CSRF.test(name) || ASP_NET_TOKEN.test(name)) {
      return "token";
    }
    // What is read from a variable looks like a key or a token, by its name or by its value. One named as an id, such as X-Device-Id, only
    // looks like one by its value: alone it signs nobody in, and without it an open call would be named as a hole.
    const isPlainId = X_HEADER.test(name) && isIdName(name);
    const saysNothing =
      (secret === undefined || isPlainId) &&
      !IDENTITY.test(name) &&
      !isSecretWhateverValue(name);
    if (newValue !== undefined || saysNothing) {
      return "plain";
    }
    const { headers } = stepAt(index);
    const at = headers.findIndex(
      (header) => header.name.toLowerCase() === name.toLowerCase()
    );
    return isApps(
      value ?? itemAt(headers, at).value,
      linkAt(index, "header", at)
    )
      ? "app"
      : "identity";
  };
  const headersOf: HeadersOf = (index, ...kinds) =>
    itemAt(plan.steps, index).headers.filter((header) =>
      kinds.includes(headerKind(index, header))
    );

  // The cookies of the session: those that the sign-in or a later answer set. When none did, any cookie can be it, but
  // after a sign-in that gave a token the cookies are something else.
  const session =
    start === -1
      ? new Set<string>()
      : new Set(
          steps
            .slice(start)
            .filter((step) => !step.leftOut)
            .flatMap((step) => step.setCookies)
        );
  const hasTokens =
    start !== -1 &&
    steps.some(
      (step, index) =>
        index > start &&
        !step.leftOut &&
        headersOf(index, "identity").length > 0
    );
  const isSession = (name: string): boolean =>
    session.size > 0 ? session.has(name) : !hasTokens;
  const sendsSession = (index: number): boolean => {
    const sent = cookieNames(stepAt(index));
    if (sent.length > 0) {
      return sent.some(isSession);
    }
    // Chrome records some requests without their Cookie header.
    if (headersOf(index, "cookie").length > 0) {
      return session.size > 0 || !hasTokens;
    }
    return steps
      .slice(0, index)
      .some(
        (step, at) =>
          at >= start &&
          !step.leftOut &&
          originOf(step) === originOf(stepAt(index)) &&
          step.setCookies.length > 0
      );
  };

  const fieldsOf = (index: number): LinkedField[] =>
    requestFields(stepAt(index))
      .filter(({ value }) => isGiven(value))
      .map((field) => ({
        ...field,
        link: linkAt(index, field.where, field.at),
      }));
  // Tokens in the address are taken out of a call without sign-in. A body without its token would be another call.
  const secretsIn = (index: number, inQuery: boolean): LinkedField[] =>
    fieldsOf(index).filter(
      ({ where, keys, value, link }) =>
        (where === "query") === inQuery &&
        typeof value === "string" &&
        keys.some((key) => SECRET_FIELD.test(key) && !CSRF.test(key)) &&
        (keys.some((key) => PASSWORD_FIELD.test(key)) || !isApps(value, link))
    );

  const isToken = ({ where, at, fromPath, toStep }: Link): boolean =>
    where === "header" ||
    isSecretName(lastName(fromPath)) ||
    (where !== "path" &&
      fieldsOf(toStep).some(
        (field) =>
          field.where === where &&
          JSON.stringify(field.at) === JSON.stringify(at) &&
          field.keys.some(isSecretName)
      ));
  const recordLinks = linksOf.map((own) =>
    own.filter((link) => !isToken(link))
  );

  // An id that the recording sends as it was: the record was there before this run.
  const hasOldId = steps.map((step, index) => {
    if (itemAt(plan.steps, index).leftOut) {
      return false;
    }
    const inPath = segmentsOf(step).some(
      (segment, at) =>
        segment !== "" &&
        !linkAt(index, "path", at) &&
        (DIGITS.test(segment) || isIdLike(safeDecode(segment))) &&
        !isApps(safeDecode(segment))
    );
    return (
      inPath ||
      fieldsOf(index).some(
        ({ keys, value, link }) =>
          !link &&
          !isApps(value) &&
          (UUID.test(String(value)) ||
            (isIdName(keys.at(-1) ?? "") &&
              (DIGITS.test(String(value)) || isIdLike(value))))
      )
    );
  });

  // The record was made by this run: the answer to a POST gave its id, and no call had sent the id before.
  const isMade = ({ fromStep, fromPath, value }: Link): boolean =>
    fromStep > start &&
    hasWorked(stepAt(fromStep)) &&
    stepAt(fromStep).method === "POST" &&
    !isRead(stepAt(fromStep)) &&
    isOwnId(fromPath, stepAt(fromStep)) &&
    !steps
      .slice(0, fromStep + 1)
      .some((step) => !step.leftOut && sentValues(step).includes(value));
  const idsGiven = steps.map(
    (step) =>
      new Set(
        step.leftOut ? [] : namedIds(step).map(({ value }) => String(value))
      )
  );
  const wasGiven = (id: string, index: number): boolean =>
    steps
      .slice(0, index)
      .some(
        (step, at) =>
          itemAt(idsGiven, at).has(id) ||
          (isIdLike(id) &&
            !step.leftOut &&
            (step.responseBody ?? "").includes(id))
      );

  // A POST that gave the id of something new. It adds a record and changes none, also below an old one. `place` is that of a write in a batch.
  const makesRecord = (index: number, place: number | null = null): boolean =>
    stepAt(index).method === "POST" &&
    namedIds(stepAt(index)).some(({ value, path }) => {
      const id = String(value);
      return (
        isAt(place, path) &&
        isOwnId(path, stepAt(index)) &&
        !wasGiven(id, index) &&
        !steps
          .slice(0, index + 1)
          .some((step) => !step.leftOut && sentValues(step).includes(id))
      );
    });

  // A write that names no record of this run and makes none, such as one that saves a setting. In a batch one such part is enough.
  const namesNoRecord = (index: number): boolean =>
    writePlaces(stepAt(index)).some(
      (place) =>
        !makesRecord(index, place) &&
        !itemAt(recordLinks, index).some(
          (link) =>
            isMade(link) && (link.where !== "body" || isAt(place, link.at))
        )
    );

  // ---------- a recording without its sign-in ----------

  // A read of which every part is known to be harmless cannot sign anybody in. So a cookie that its answer sets is one that everybody gets.
  const canSignIn = (index: number): boolean =>
    !isRead(stepAt(index)) ||
    SIGNS_IN.test(itemAt(names, index)) ||
    graphqlTexts(stepAt(index)).some((text) => SIGNS_IN.test(text)) ||
    !isHarmless(stepAt(index));
  /** For each step what its cookies say: 'none', 'everybody' (only such as everybody gets), or 'unknown'. */
  const cookiesSay = (() => {
    // address -> the names of the cookies that everybody gets
    const given = new Map<string, Set<string>>();
    return steps.map((step, index) => {
      const known = given.get(originOf(step)) ?? new Set<string>();
      const sent = cookieNames(step);
      const says = whatCookiesSay(sent, known);
      const hadNone =
        says === "none" &&
        step.headers.some(({ name }) => FROM_NETWORK.test(name));
      const isForEverybody =
        !step.leftOut && (says === "everybody" || hadNone) && !canSignIn(index);
      const set = step.setCookies;
      given.set(
        originOf(step),
        new Set(
          isForEverybody
            ? [...known, ...set]
            : [...known].filter((name) => !set.includes(name))
        )
      );
      return says;
    });
  })();

  // The steps that the page surely sent before it was signed in, when the recording holds no sign-in. All of this has to be so, or the step stays
  // in the test: its cookies are such as everybody gets; every later call to the address, reads too, has a token or a key; and no recorded
  // answer gave that one, so it came from a sign-in elsewhere.
  // Nothing else in it can say who is calling.
  const withTokens = steps.map(
    (_, index) => headersOf(index, "token", "identity").length > 0
  );
  const hasToken = (index: number): boolean => itemAt(withTokens, index);
  const isBeforeToken = (index: number): boolean => {
    const later = steps.flatMap((step, at) =>
      at > index && !step.leftOut && originOf(step) === originOf(stepAt(index))
        ? [at]
        : []
    );
    const from = later.findIndex(hasToken);
    if (from === -1) {
      return false;
    }
    const withToken = later.slice(from);
    return (
      withToken.every(hasToken) &&
      withToken.filter((at) => isRead(stepAt(at))).length > 1 &&
      headersOf(itemAt(withToken, 0), "token", "identity").every(
        ({ ref }) => ref === undefined
      )
    );
  };
  const isBeforeSignIn = (index: number): boolean =>
    start === -1 &&
    cookiesSay[index] === "everybody" &&
    isHarmless(stepAt(index)) &&
    isBeforeToken(index);

  // Without a name its text tells one GraphQL operation from another.
  const callKeys = steps.map((step, index) =>
    JSON.stringify([
      originOf(step),
      names[index],
      ...(isGraphql(step) && operationNames(step).length === 0
        ? [parseJson(step.body)]
            .flat()
            .map((operation) => childOf(operation, "query"))
        : []),
    ])
  );
  // True when the page sent the same call, perhaps with other values, while surely nobody was signed in.
  const isAlsoBefore = (index: number): boolean =>
    steps
      .slice(0, index)
      .some(
        (step, at) =>
          !step.leftOut &&
          callKeys[at] === callKeys[index] &&
          !hasToken(at) &&
          (start === -1
            ? cookiesSay[at] === "none" || isBeforeSignIn(at)
            : at < start && cookiesSay[at] !== "unknown")
      );

  return {
    isBeforeSignIn,
    isAlsoBefore,
    signIn,
    start,
    names,
    linksOf,
    recordLinks,
    headersOf,
    sendsSession,
    secretsIn,
    fieldsOf,
    hasOldId,
    isMade,
    makesRecord,
    namesNoRecord,
    isApps,
  };
};
