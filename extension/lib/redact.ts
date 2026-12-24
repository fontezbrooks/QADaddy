// Pure: takes the secrets out of the entries of a recording that is saved. Each secret is replaced by a stand-in,
// the same one everywhere, so the engine still finds where a value came from and the file gives the same script.
// The entries are walked twice by the same code: once to note the secrets, once to replace them.

import {
  PASSWORD_FIELD,
  buildPlan,
  hardCoded,
  secretFields,
} from "./codegen.ts";
import {
  SCHEME,
  correlate,
  expected,
  formFields,
  isLinkable,
  leaves,
  parseJson,
} from "./correlate.ts";
import { entryToStep } from "./har.ts";
import { isSecretHeaderName, ruleOf } from "./headers.ts";
import { SECRET_START, PREFIX, inVariable } from "./plan-fields.ts";
import { choiceTexts, cleanChoices } from "./redact-choices.ts";
import type { SavedChoices } from "./redact-choices.ts";
import {
  DIGITS,
  standInFor,
  decodePercent,
  encodePercent,
  same,
  inQuotes,
  recode,
  isRequestSecretName,
  isAnswerSecretName,
  REQUEST,
  ANSWER,
  cleanText,
  cleanPath,
} from "./redact-text.ts";
import type { Secret, StandIn, Convert, Visit } from "./redact-text.ts";
import { standInsIn } from "./stand-ins.ts";
import type {
  Action,
  Json,
  JsonPath,
  Locator,
  NamedValue,
  SavedEntry,
  Step,
} from "./types.ts";

// Names under which a number of any length is a secret, as under that of a password. Elsewhere a short one is a count: `tokens: 42`.
const SECRET_CODE_FIELD = /(?:backup|recovery).?code|^(?:otp|pin)$/iu;
// A token or a password this long is also replaced inside a longer text. A shorter one is too likely to be a part of a word.
const MIN_LONG = 12;
const JWTS = /(?<![\w-])eyJ[\w-]{6,}(?:\.[\w-]*){2,4}/gu;

// ---------- secrets inside a text ----------

// What to do with the value of a parameter or a form field: the engine takes it for a secret, or it is a text.
const fieldCleaner =
  (name: string, isSecret: boolean, visit: Visit): Convert =>
  (value) =>
    isSecret
      ? visit.secret(value, { isTyped: PASSWORD_FIELD.test(name) })
      : cleanText(value, visit, REQUEST);

// ---------- walking an entry ----------

/** A secret out of a JSON value. */
const cleanSecret = (
  value: string | number,
  visit: Visit,
  about: Partial<Secret>
): string | number =>
  typeof value === "number"
    ? visit.secretNumber(value, about)
    : visit.secret(value, about);

/** A JSON value with each string and number given to `clean(value, path)`, and each field name to `visit.known`. */
const mapJson = (
  value: Json,
  visit: Visit,
  clean: (value: string | number, path: JsonPath) => Json,
  path: JsonPath = []
): Json => {
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      mapJson(item, visit, clean, [...path, index])
    );
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        visit.known(key),
        mapJson(item, visit, clean, [...path, key]),
      ])
    );
  }
  return typeof value === "string" || typeof value === "number"
    ? clean(value, path)
    : value;
};

// Always written anew: a text in which a name is there twice holds a value that the parsed JSON does not have.
const cleanJson = (
  json: Json,
  visit: Visit,
  clean: Parameters<typeof mapJson>[2]
): string => JSON.stringify(mapJson(json, visit, clean));

const decodeQuery = (raw: string): string =>
  expected([...new URLSearchParams(`v=${raw}`).values()][0], "the value of v");

/** What the group `group` of `pattern`, which matches any text, finds in `text`. */
const groupOf = (pattern: RegExp, text: string, group: number): string =>
  expected(pattern.exec(text)?.[group], "a match");
// the name with its "=", and the value
const PARAMETER = /^(?<name>[^=]*=?)(?<value>.*)$/su;

// `isField(at)` says whether the engine takes the parameter at that index for a secret.
const cleanUrl = (
  text: string,
  visit: Visit,
  isField: (at: number) => boolean
): string => {
  const { origin, pathname, search } = new URL(text);
  let at = -1;
  const query = search
    .slice(1)
    .split("&")
    .map((parameter) => {
      // URLSearchParams does not count these
      if (parameter === "") {
        return parameter;
      }
      at += 1;
      const name = groupOf(PARAMETER, parameter, 1);
      return `${visit.known(name)}${recode(groupOf(PARAMETER, parameter, 2), decodeQuery, encodePercent, fieldCleaner(name, isField(at), visit))}`;
    })
    .join("&");
  return `${origin}${cleanPath(pathname, visit)}${search === "" ? "" : `?${query}`}`;
};

// "a=1; b=2", or the first part of a Set-Cookie line.
const cleanCookies = (text: string, visit: Visit): string =>
  text.replaceAll(
    /(?<start>\s*)(?:(?<name>[^=;]*)=)?(?<value>[^;]*)/gu,
    (_pair: string, start: string, name: string | undefined, value: string) => {
      const space = groupOf(/^\s*/u, value, 0);
      const before = name === undefined ? "" : `${visit.known(name)}=`;
      return `${start}${before}${space}${visit.cookie(value.slice(space.length))}`;
    }
  );
const cleanSetCookie = (text: string, visit: Visit): string =>
  text
    .split("\n")
    .map((line) => line.replace(/^[^;]*/u, (pair) => cleanCookies(pair, visit)))
    .join("\n");

// What a script reads from a variable is hidden, and so is a header with a secret name that a script leaves out.
const isSecretHeader = (header: NamedValue): boolean =>
  isSecretHeaderName(header.name) || ruleOf(header) === "secret";

const cleanHeaderValue = (header: NamedValue, visit: Visit): string => {
  const { name, value } = header;
  if (/^cookie$/iu.test(name)) {
    return cleanCookies(value, visit);
  }
  if (/^set-cookie$/iu.test(name)) {
    return cleanSetCookie(value, visit);
  }
  if (!isSecretHeader(header)) {
    return cleanText(value, visit, REQUEST);
  }
  const [, scheme = "", token = value] = SCHEME.exec(value) ?? [];
  // A script makes such a key itself, in quotes when it was recorded in quotes.
  const quoted =
    ruleOf(header) === "new"
      ? /^"(?<key>.+)"$/u.exec(value)?.groups?.key
      : undefined;
  if (quoted !== undefined) {
    return `"${visit.secret(quoted, { isTyped: true })}"`;
  }
  return `${scheme}${visit.secret(token, { isTyped: true })}`;
};
const cleanHeader = (header: NamedValue, visit: Visit): NamedValue => ({
  name: visit.knownInAnyCase(header.name),
  value: cleanHeaderValue(header, visit),
});

const isPasswordPath = (path: JsonPath): boolean =>
  path.some((key) => typeof key === "string" && PASSWORD_FIELD.test(key));

type IsField = (
  where: "query" | "body" | "form",
  at: number | JsonPath
) => boolean;

// `body` is the body of the step. `isField(where, at)` says whether the engine takes the field for a secret.
const cleanRequestBody = (
  step: Step,
  body: string,
  visit: Visit,
  isField: IsField
): string => {
  const json = parseJson(body);
  if (json !== null && typeof json === "object") {
    return cleanJson(json, visit, (value, path) => {
      const isTyped = isPasswordPath(path);
      if (isField("body", path) || (isTyped && typeof value === "number")) {
        return cleanSecret(value, visit, { isTyped });
      }
      return typeof value === "string"
        ? cleanText(value, visit, REQUEST)
        : visit.knownNumber(value);
    });
  }
  const form = formFields(step);
  if (form === null) {
    return cleanText(body, visit, REQUEST);
  }
  const encode = form.encoded ? encodePercent : same;
  const pieces = form.fields.flatMap(({ name, value, start, end }, at) => {
    const before = body.slice(
      at === 0 ? 0 : expected(form.fields[at - 1], "the field before").end,
      start
    );
    return [
      cleanText(before, visit, REQUEST),
      recode(
        body.slice(start, end),
        () => value,
        encode,
        fieldCleaner(name, isField("form", at), visit)
      ),
    ];
  });
  return [
    ...pieces,
    cleanText(body.slice(form.fields.at(-1)?.end ?? 0), visit, REQUEST),
  ].join("");
};

const cleanAnswer = (text: string, visit: Visit): string => {
  const json = parseJson(text);
  const only = text.trim();
  // An answer that is one value and nothing else: a token, as some sign-ins return it.
  if (json === undefined && isLinkable(only)) {
    return text.replace(only, () => visit.secret(only, { isWeak: true }));
  }
  if (json === undefined) {
    return cleanText(text, visit, ANSWER);
  }
  return cleanJson(json, visit, (value, path) => {
    const names = path.filter((key) => typeof key === "string");
    const isNamed =
      names.some(isAnswerSecretName) &&
      (typeof value === "string" ||
        DIGITS.test(String(value)) ||
        isPasswordPath(path) ||
        names.some((name) => SECRET_CODE_FIELD.test(name)));
    if (isNamed || (path.length === 0 && isLinkable(value))) {
      return cleanSecret(value, visit, {
        isWeak: !names.some(isRequestSecretName),
      });
    }
    return typeof value === "string"
      ? cleanText(value, visit, ANSWER)
      : visit.knownNumber(value);
  });
};

/** A saved entry (from recording.ts) with all its text walked by `visit`. */
const cleanEntry = (
  entry: SavedEntry,
  index: number,
  fieldKeys: Set<string>,
  visit: Visit
): SavedEntry => {
  const { request, response } = entry;
  const isField: IsField = (where, at) =>
    fieldKeys.has(`${index}:${where}:${JSON.stringify(at)}`);
  const clean = (header: NamedValue): NamedValue => cleanHeader(header, visit);
  return {
    ...entry,
    request: {
      ...request,
      url: cleanUrl(request.url, visit, (at) => isField("query", at)),
      headers: request.headers.map(clean),
      ...(request.postData
        ? {
            postData: {
              ...request.postData,
              text: cleanRequestBody(
                entryToStep(entry),
                request.postData.text,
                visit,
                isField
              ),
            },
          }
        : {}),
    },
    response: {
      ...response,
      headers: response.headers.map(clean),
      content:
        response.content.text === undefined
          ? response.content
          : {
              ...response.content,
              text: cleanAnswer(response.content.text, visit),
            },
    },
  };
};

// HTML writes the names of tags and attributes in small letters, and a selector has them. No other sign may be in the name of an attribute, see isRowPart().
const cleanAttribute = (name: string, visit: Visit): string =>
  visit.knownInAnyCase(name).replaceAll(/[^\w-]/gu, "-");
const cleanLocator = (locator: Locator, visit: Visit): Locator => {
  const name = visit.known(locator.name, ANSWER);
  return {
    ...locator,
    name: locator.by === "css" ? visit.knownInAnyCase(name) : name,
  };
};

// An action of the page (from actions.ts): its address, what was typed, and the words on the element, which its locator
// repeats. The words are a text for people, not data: only what is known as a secret from elsewhere is replaced in them.
const cleanAction = (action: Action, visit: Visit): Action => ({
  ...action,
  page: cleanText(action.page, visit, REQUEST),
  ...(action.value === undefined
    ? {}
    : { value: cleanText(action.value, visit, REQUEST) }),
  ...(action.values === undefined
    ? {}
    : {
        values: action.values.map((value) => cleanText(value, visit, REQUEST)),
      }),
  ...(action.element === undefined
    ? {}
    : {
        element: {
          tag: visit.knownInAnyCase(action.element.tag),
          name: visit.known(action.element.name, ANSWER),
        },
      }),
  ...(action.row === undefined
    ? {}
    : {
        row: {
          rows: action.row.rows.map((part) => ({
            ...part,
            in: cleanAttribute(part.in, visit),
            id: visit.known(part.id),
          })),
          ...(action.row.locator === undefined
            ? {}
            : { locator: cleanLocator(action.row.locator, visit) }),
        },
      }),
  ...(action.locator === undefined
    ? {}
    : { locator: cleanLocator(action.locator, visit) }),
});

// ---------- the two visits ----------

// Digits are one secret whether an answer gives them as a number or as text. A short number is not its text: "1" is no password because 1 is.
const keyOf = (value: string | number): string | number =>
  DIGITS.test(String(value)) ? String(value) : value;

/**
 * The visit that changes nothing and notes each secret in `notes`: value -> { isTyped, isWeak }.
 * `isTyped`: a password or a header, so an answer that repeats it is cleaned too. `isWeak`: only its name in an answer
 * says that it is a secret, so it is none when a script has to send it as it was recorded (`stays`). `isDone` says that a value is
 * a stand-in from before.
 */
const noting = (
  notes: Map<string | number, Secret>,
  stays: Set<string>,
  isDone: (value: string | number) => boolean
): Visit => {
  const note = <V extends string | number>(
    value: V,
    { isTyped = false, isWeak = false }: Partial<Secret> = {}
  ): V => {
    if (value === "" || (isWeak && stays.has(String(value))) || isDone(value)) {
      return value;
    }
    const before = notes.get(keyOf(value)) ?? { isTyped: false, isWeak: true };
    notes.set(keyOf(value), {
      isTyped: isTyped || before.isTyped,
      isWeak: isWeak && before.isWeak,
    });
    return value;
  };
  const known = (value: string): string => {
    for (const [token] of value.matchAll(JWTS)) {
      note(token);
    }
    return value;
  };
  return {
    secret: note,
    secretNumber: note,
    // An answer can hold the same value without the encoding or the quotes of a cookie.
    cookie: (value) => {
      for (const form of [
        value,
        decodePercent(value),
        value.replace(/^"(?<text>.*)"$/u, "$1"),
      ]) {
        note(form);
      }
      return value;
    },
    known,
    knownInAnyCase: known,
    knownNumber: (value) => value,
  };
};

const escapePattern = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
const formEncode = (text: string): string =>
  new URLSearchParams([["", text]]).toString().slice(1);

// The ways a secret can be written inside a longer text.
export const ENCODINGS: Convert[] = [
  same,
  inQuotes,
  (text) => text.replaceAll("/", "\\/"),
  formEncode,
  encodePercent,
  (text) =>
    encodePercent(text).replaceAll(/%../gu, (code) => code.toLowerCase()),
  (text) => encodePercent(encodePercent(text)),
];

// A sentence, or a name such as "refresh_token" or "ACCESS_TOKEN": a field with a secret-looking name can hold one.
const WORDS = /\s|^[a-z_:.-]+$|^[A-Z_:.-]+$/u;
// A secret that can be told from ordinary words, so that it can be looked for inside a longer text.
export const isLong = (
  value: string | number,
  isTyped: boolean
): value is string =>
  typeof value === "string" &&
  value.length >= MIN_LONG &&
  (isTyped || !WORDS.test(value));

/** The ways to write each secret, with the secret and what is written in its place. */
type Forms = Map<string, { value: string; text: string }>;
/** Replaces each of `forms` in a text, the longest first. */
const replacerOf = (forms: Forms, use: (secret: string) => void): Convert => {
  if (forms.size === 0) {
    return same;
  }
  const pattern = new RegExp(
    [...forms.keys()]
      .toSorted((a, b) => b.length - a.length)
      .map(escapePattern)
      .join("|"),
    "gu"
  );
  return (text) =>
    text.replaceAll(pattern, (form) => {
      const found = expected(forms.get(form), "the secret that was found");
      use(found.value);
      return found.text;
    });
};

const HIDDEN = "{recorded value}";
const nothing = (): void => undefined;
type Secrets = ReadonlyMap<string | number, Secret>;
/** Hides each secret that the clean-up looks for inside a longer text, in each way it can be written. */
const inLongerText = (secrets: Secrets): Convert =>
  replacerOf(
    new Map(
      [...secrets].flatMap(([value, { isTyped }]) =>
        isLong(value, isTyped)
          ? ENCODINGS.map(
              (
                encode
              ): [form: string, secret: { value: string; text: string }] => [
                encode(value),
                { value, text: HIDDEN },
              ]
            )
          : []
      )
    ),
    nothing
  );
/**
 * Hides a shorter secret where it is a whole part of an address or a name, behind "/", "?", "&" or "=", also in the JSON of a file: there the clean-up replaces it too,
 * an id-like one such as a number by its value, and a password by the name in front of it. Elsewhere a short one could be an ordinary word.
 */
const asWholePart = (secrets: Secrets): Convert => {
  const short = [...secrets]
    .filter(
      ([value, { isTyped }]) => String(value) !== "" && !isLong(value, isTyped)
    )
    .map(([value]) => escapePattern(encodePercent(String(value))))
    .toSorted((a, b) => b.length - a.length);
  if (short.length === 0) {
    return same;
  }
  const whole = new RegExp(
    String.raw`(?<=[/?&=])(?:${short.join("|")})(?=$|[\s/?&=;).,"])`,
    "gu"
  );
  return (text) => text.replaceAll(whole, HIDDEN);
};
/**
 * Hides each of `secrets` (as removeSecrets finds them) in a text that QADaddy shows, such as a note about a collection that holds the recorded
 * values, wherever the clean-up would have put a stand-in.
 */
export const secretHider = (secrets: Secrets): Convert => {
  const inText = inLongerText(secrets);
  const inParts = asWholePart(secrets);
  return (text) => inParts(inText(text));
};

/** The visit that puts a stand-in in the place of each secret. `use` is told each secret it replaced. */
const replacing = (
  standIns: Map<string | number, StandIn>,
  use: (secret: string | number) => void
): Visit => {
  const forms = new Map(
    [...standIns].flatMap(([value, { isTyped, standIn }]) =>
      isLong(value, isTyped)
        ? ENCODINGS.map(
            (
              encode
            ): [form: string, secret: { value: string; text: string }] => [
              encode(value),
              { value, text: encode(standIn) },
            ]
          )
        : []
    )
  );
  const inText = replacerOf(forms, use);
  const textFor = (value: string, { standIn }: StandIn): string => {
    use(keyOf(value));
    return standIn;
  };
  const numberFor = (value: number, { standIn }: StandIn): number => {
    use(keyOf(value));
    return Number(standIn);
  };
  const known = (
    value: string,
    { isAnswer = false }: { isAnswer?: boolean } = {}
  ): string => {
    const found = standIns.get(keyOf(value));
    // A plain word is replaced only where an answer repeats what was typed. Elsewhere it is just a word.
    if (found && (isLinkable(value) || (isAnswer && found.isTyped))) {
      return textFor(value, found);
    }
    return inText(value);
  };
  const inSmallText = replacerOf(
    new Map([...forms].map(([form, secret]) => [form.toLowerCase(), secret])),
    use
  );
  const knownInAnyCase = (name: string): string => {
    const cleaned = known(name);
    const small = cleaned.toLowerCase();
    return inSmallText(small) === small
      ? cleaned
      : inSmallText(name.toLowerCase());
  };
  const knownNumber = (value: number): number => {
    const found = standIns.get(keyOf(value));
    return found && isLinkable(value) ? numberFor(value, found) : value;
  };
  const secret = (value: string): string => {
    const found = standIns.get(keyOf(value));
    return value === "" || found === undefined
      ? known(value)
      : textFor(value, found);
  };
  const secretNumber = (value: number): number => {
    const found = standIns.get(keyOf(value));
    return found === undefined ? knownNumber(value) : numberFor(value, found);
  };
  return {
    secret,
    secretNumber,
    cookie: secret,
    known,
    knownInAnyCase,
    knownNumber,
  };
};

/**
 * Cleans the name of the variable of a typed secret, which is made of the name of its field, in capital letters. That hides the letter case, so a
 * name that the cleaned calls have (`inCalls`) stays, and a short secret is found only when it is a code of digits and the whole name.
 */
const variableCleaner = (
  standIns: Map<string | number, StandIn>,
  inCalls: Set<string>,
  use: (secret: string) => void
): Convert => {
  const forms: Forms = new Map(
    [...standIns].flatMap(([value, { isTyped, standIn }]) =>
      typeof value === "string" &&
      (DIGITS.test(value) || isLong(value, isTyped))
        ? inVariable(value).map(
            (form): [form: string, secret: { value: string; text: string }] => [
              form,
              { value, text: inVariable(standIn)[0] },
            ]
          )
        : []
    )
  );
  const inName = replacerOf(
    new Map([...forms].filter(([form]) => form.length >= MIN_LONG)),
    use
  );
  return (name) => {
    if (inCalls.has(name)) {
      return name;
    }
    // The prefix is ours. A name that would begin with a digit has SECRET_ in front, and a secret can begin with that word too.
    const own = name.slice(PREFIX.length);
    const start = own.startsWith(SECRET_START) ? SECRET_START : "";
    const whole = forms.get(own.slice(start.length));
    if (whole === undefined) {
      return `${PREFIX}${inName(own)}`;
    }
    use(whole.value);
    return `${PREFIX}${start}${whole.text}`;
  };
};
/** The names of the variables that the scripts of `entries` can read. */
const variablesOf = (entries: SavedEntry[]): Set<string> =>
  new Set(
    buildPlan(entries.map(entryToStep), [], true).secrets.map(
      ({ name }) => name
    )
  );

// The id-like values of an answer that are a part of a secret: the session id inside a signed cookie.
const partsOfSecrets = (
  entries: SavedEntry[],
  notes: Map<string | number, Secret>
): string[] => {
  const secrets = [...notes].flatMap(([value, { isWeak }]) =>
    typeof value === "string" && !isWeak ? [value] : []
  );
  const values = new Set(
    entries.flatMap(({ response }) =>
      leaves(parseJson(response.content.text)).map(({ value }) => value)
    )
  );
  return [...values].filter(
    (value): value is string =>
      typeof value === "string" &&
      value.length >= MIN_LONG &&
      isLinkable(value) &&
      secrets.some((secret) => secret.includes(value))
  );
};

/**
 * `entries` (as recording.ts writes them), `actions` (as actions.ts saves them) and `choices` with a stand-in for each secret, and
 * `removed`, how many secrets that were. `secrets` are the secrets themselves. `typed` are the secrets that were typed: the actions no longer hold them, but
 * another one can repeat them. What counts as a secret is written in extension/README.md.
 * A file that gives a script (`isForScript`) keeps what that script has to send as it was recorded. One that gives none keeps nothing,
 * and the entries can then be of a file that was cleaned before: its stand-ins stay, and a new one is never one of them.
 */
export const removeSecrets = <Choices extends SavedChoices>(
  {
    entries,
    actions,
    choices,
  }: { entries: SavedEntry[]; actions: Action[]; choices: Choices },
  typed: string[],
  isForScript: boolean
): {
  entries: SavedEntry[];
  actions: Action[];
  choices: Choices;
  removed: number;
  secrets: Map<string | number, Secret>;
} => {
  const steps = entries.map(entryToStep);
  const { links, unlinked } = correlate(steps);
  const stays = new Set(
    isForScript
      ? hardCoded(unlinked, steps, links).map(({ value }) => value)
      : []
  );
  const isDone = (value: string | number): boolean =>
    !isForScript && standInsIn(String(value))[0] === String(value);
  // Without the links: a linked password or token is a secret here too. The address of a sign-in (`optional`) is not.
  const fieldKeys = new Set(
    secretFields(steps, [])
      .filter(({ optional }) => !optional)
      .map(({ key }) => key)
  );

  const notes = new Map<string | number, Secret>();
  const visit = noting(notes, stays, isDone);
  for (const [index, entry] of entries.entries()) {
    cleanEntry(entry, index, fieldKeys, visit);
  }
  for (const value of typed) {
    visit.secret(value, { isTyped: true });
  }
  for (const action of actions) {
    cleanAction(action, visit);
  }
  for (const part of partsOfSecrets(entries, notes)) {
    visit.secret(part, { isWeak: true });
  }
  // A signed token that only a choice has. Behind one that is known can be the next name of a path.
  const signed = [...notes.keys()]
    .map(String)
    .filter((value) => value.startsWith("eyJ"));
  for (const [token] of choiceTexts(choices).matchAll(JWTS)) {
    if (!signed.some((known) => token.startsWith(known))) {
      visit.known(token);
    }
  }

  const taken = new Set(isForScript ? [] : standInsIn(JSON.stringify(entries)));
  let number = 0;
  const newStandIn = (value: string | number): string => {
    let standIn: string;
    do {
      number += 1;
      standIn = standInFor(value, number);
    } while (taken.has(standIn));
    return standIn;
  };
  const standIns = new Map(
    [...notes].map(
      ([value, { isTyped }]): [secret: string | number, standIn: StandIn] => [
        value,
        { isTyped, standIn: newStandIn(value) },
      ]
    )
  );
  const replaced = new Set<string | number>();
  const use = (secret: string | number): void => {
    replaced.add(secret);
  };
  const replacer = replacing(standIns, use);
  const cleanedEntries = entries.map((entry, index) =>
    cleanEntry(entry, index, fieldKeys, replacer)
  );
  const cleanVariable = variableCleaner(
    standIns,
    variablesOf(cleanedEntries),
    use
  );
  const cleaned = {
    entries: cleanedEntries,
    actions: actions.map((action) => ({
      ...cleanAction(action, replacer),
      ...(action.secret === undefined
        ? {}
        : { secret: cleanVariable(action.secret) }),
    })),
    choices: cleanChoices(
      choices,
      replacer,
      new Set(entries.map(({ request }) => new URL(request.url).origin))
    ),
  };
  return { ...cleaned, removed: replaced.size, secrets: notes };
};
