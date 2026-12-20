// The fields of a planned request: what goes into its address and its body, which of them are secret, how their variables are named,
// and how a value of an earlier answer is written. plan.ts makes the plan of the whole script with them.

import {
  expected,
  formFields,
  leaves,
  parseJson,
  safeDecode,
} from "./correlate.ts";
import { withEnding } from "./endings.ts";
import { SECRET_FIELD } from "./headers.ts";
import type {
  EndedText,
  JsonPath,
  Link,
  NamedValue,
  Place,
  Plan,
  PlanPart,
  PlannedBody,
  PlannedSecret,
  Ref,
  RequestField,
  SecretField,
  SentStep,
  Step,
  TypedValue,
} from "./types.ts";

/**
 * Begins the name of each variable whose value goes to the site, so that a script never takes a value that the computer has for something
 * else, such as GITHUB_TOKEN. Always put in front, also of a name that begins with it: so two names that differ stay apart.
 */
export const PREFIX = "QADADDY_";
// Names a secret field must not take: bash sets PWD and OLDPWD itself, so they are never "not
// set", and the bash script keeps responses and the values read from them in R1, R1_DATA_ID...
// The script's own variables are out too: the cookie jar, the base URLs, the cookie and the address. Since there is PREFIX, only the
// last two could still meet a field. The others stay, so that each name is the one of before with PREFIX in front.
const TAKEN_VARIABLE =
  /^(?:PWD|OLDPWD|R\d+(?:_.*)?|JAR(?:_\d+|_DIR)?|(?:BASE_URL|COOKIE|EMAIL)(?:_\d+)?)$/u;
// A step that sends one of these signs in: its address becomes QADADDY_EMAIL and its response is not printed.
export const PASSWORD_FIELD = /pass(?:word|wd|phrase|code)|pwd/iu;
export const EMAIL = `${PREFIX}EMAIL`;
const EMAIL_FIELD = /^e-?mail(?:_?address)?$/iu;
export const PLAIN_SEGMENT = /^[A-Za-z0-9_.~-]*$/u;
export const JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

// ---------- plan: the language-neutral shape every generator renders ----------

export const pathKey = (path: JsonPath | number): string =>
  JSON.stringify(path);

// A ref is "the value at `path` in the response of step `step`".
export const toRef = (link: Link): Ref => {
  const inBody = link.where === "body";
  return {
    step: link.fromStep,
    path: link.fromPath,
    cast: inBody && link.toType !== link.fromType ? link.toType : null,
    asNumber: inBody && link.toType === "number",
  };
};

const mergeStrings = (parts: PlanPart[]): PlanPart[] => {
  const merged: PlanPart[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (typeof part === "string" && typeof last === "string") {
      merged.splice(-1, 1, last + part);
    } else {
      merged.push(part);
    }
  }
  return merged;
};

const joinParts = (groups: PlanPart[][], separator: string): PlanPart[] =>
  groups.flatMap((group, index) =>
    index === 0 ? group : [separator, ...group]
  );

// The variable for the value at a place of a step, when that is a secret.
export type SecretAt = (
  where: Place["where"],
  at: JsonPath | number
) => string | undefined;

/** The text at a place of a step with the ending in it, when a ticked value stands there. */
export type PiecesAt = (
  where: Place["where"],
  at: JsonPath | number,
  text: string
) => EndedText | undefined;
/** Says it for the step `toStep`. `typed` are the ticked values. */
export const piecesOf =
  (typed: TypedValue[], toStep: number): PiecesAt =>
  (where, at, text) => {
    const key = fieldKey(toStep, where, at);
    const values = typed.flatMap(({ value, places }) =>
      places
        .filter((place) => place.key === key)
        .map(({ inside }) => ({ value, inside }))
    );
    return values.length === 0 ? undefined : withEnding(text, values);
  };
const encoded = (
  pieces: EndedText,
  encode: (text: string) => string
): EndedText =>
  pieces.map((piece) => (typeof piece === "string" ? encode(piece) : piece));

// The URL after the origin as a list of literal strings, refs and secrets ({ secret: variable name }).
export const urlParts = (
  step: Step,
  stepLinks: Link[],
  secretAt: SecretAt,
  piecesAt: PiecesAt
): PlanPart[] => {
  const url = new URL(step.url);
  const refAt = (where: "path" | "query", at: number): Ref | null => {
    const link = stepLinks.find(
      (candidate) => candidate.where === where && candidate.at === at
    );
    if (!link) {
      return null;
    }
    // A plain id is put into a path as it is. One with "/" or ":" in it is percent-encoded, as it was recorded.
    return where === "path" && !PLAIN_SEGMENT.test(link.value)
      ? { ...toRef(link), encoded: true }
      : toRef(link);
  };
  const segments = url.pathname.split("/").map((segment, index): PlanPart[] => {
    const pieces = piecesAt("path", index, safeDecode(segment));
    return pieces
      ? encoded(pieces, encodeURIComponent)
      : [refAt("path", index) ?? segment];
  });
  const params = [...url.searchParams].map(
    ([name, value], index): PlanPart[] => {
      const pieces = piecesAt("query", index, value);
      if (pieces) {
        return [
          `${encodeURIComponent(name)}=`,
          ...encoded(pieces, encodeURIComponent),
        ];
      }
      const ref = refAt("query", index);
      const secret = secretAt("query", index);
      const fixed = secret ? { secret } : encodeURIComponent(value);
      // A linked value is percent-encoded like a secret: the value a replay gets back may hold "&" or "+".
      return [
        `${encodeURIComponent(name)}=`,
        ref ? { ...ref, encoded: true } : fixed,
      ];
    }
  );
  return mergeStrings([
    ...joinParts(segments, "/"),
    ...(params.length > 0 ? ["?", ...joinParts(params, "&")] : []),
  ]);
};

export const planBody = (
  step: Step,
  stepLinks: Link[],
  secretAt: SecretAt,
  piecesAt: PiecesAt = piecesOf([], 0)
): PlannedBody | null => {
  if (step.body === null || step.body === "") {
    return null;
  }
  const json = parseJson(step.body);
  if (json === null || typeof json !== "object") {
    return planForm(step, step.body, stepLinks, secretAt, piecesAt);
  }
  const refs = new Map(
    stepLinks
      .filter((link) => link.where === "body")
      .map((link): [key: string, ref: Ref] => [pathKey(link.at), toRef(link)])
  );
  const secrets = new Map(
    leaves(json).flatMap(({ path }): [key: string, variable: string][] => {
      const secret = secretAt("body", path);
      return secret ? [[pathKey(path), secret]] : [];
    })
  );
  const endings = new Map(
    leaves(json).flatMap(
      ({ value, path }): [key: string, pieces: EndedText][] => {
        const pieces =
          typeof value === "string" ? piecesAt("body", path, value) : undefined;
        return pieces ? [[pathKey(path), pieces]] : [];
      }
    )
  );
  return { json, refs, secrets, endings };
};

// A form or multipart body as literal text, refs, secrets and endings. Text that is not replaced stays as recorded.
const planForm = (
  step: Step,
  body: string,
  stepLinks: Link[],
  secretAt: SecretAt,
  piecesAt: PiecesAt
): PlannedBody => {
  const form = formFields(step);
  const replaced = (form?.fields ?? []).flatMap(
    ({ start, end, value: text }, at) => {
      const pieces = piecesAt("form", at, text);
      if (pieces) {
        const values: PlanPart[] = form?.encoded
          ? encoded(pieces, encodeURIComponent)
          : pieces;
        return [{ start, end, values }];
      }
      const link = stepLinks.find(
        (candidate) => candidate.where === "form" && candidate.at === at
      );
      const secret = secretAt("form", at);
      const hidden = secret ? { secret } : null;
      const value = link ? toRef(link) : hidden;
      return value === null ? [] : [{ start, end, values: [value] }];
    }
  );
  if (form === null || replaced.length === 0) {
    return { raw: body };
  }
  const endOf = (index: number): number =>
    expected(replaced.at(index), "a value that is replaced").end;
  const parts = replaced.flatMap(({ start, values }, index) => [
    body.slice(index === 0 ? 0 : endOf(index - 1), start),
    ...values,
  ]);
  return {
    parts: mergeStrings([...parts, body.slice(endOf(-1))]),
    encoded: form.encoded,
  };
};

const plainName = (text: string): string =>
  text.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_");
// "apiKey" -> API_KEY
const wordsName = (text: string): string =>
  plainName(text.replaceAll(/(?<end>[a-z0-9])(?<start>[A-Z])/gu, "$1_$2"));
const withoutEnds = (name: string): string => name.replaceAll(/^_+|_+$/gu, "");
/** How a text stands in the name of a variable: first as the name of a field gives it, then as that of a header. */
export const inVariable = (text: string): [field: string, header: string] => [
  withoutEnds(wordsName(text)),
  withoutEnds(plainName(text)),
];
/** What stands in front of the name of a field or a header in a variable. */
export const VARIABLE_START = new RegExp(`^${PREFIX}(?:SECRET_)?`, "u");

// A header must not take the variable of the cookie or of the address either.
export const secretName = (header: string): string => {
  const name = plainName(header);
  return `${PREFIX}${TAKEN_VARIABLE.test(name) ? "SECRET_" : ""}${name}`;
};

// ["user", "apiKey"] -> QADADDY_USER_API_KEY. Always a name both bash and TypeScript accept.
export const fieldVariable = (keys: string[]): string => {
  const [name] = inVariable(keys.join("_"));
  return `${PREFIX}${/^[A-Z]/u.test(name) && !TAKEN_VARIABLE.test(name) ? name : `SECRET_${name}`}`;
};

export const fieldKey = (
  stepIndex: number,
  where: Place["where"],
  at: JsonPath | number
): string => `${stepIndex}:${where}:${pathKey(at)}`;

/** Every value in the query, the JSON body and the form of a step, with the names it stands under: the form field user[password] has two. */
export const requestFields = (step: Step): RequestField[] => [
  ...[...new URL(step.url).searchParams].map(
    ([name, value], at): RequestField => ({
      where: "query",
      at,
      keys: [name],
      value,
    })
  ),
  ...leaves(parseJson(step.body)).map(({ value, path }): RequestField => ({
    where: "body",
    at: path,
    keys: path.filter((key) => typeof key === "string"),
    value,
  })),
  ...(formFields(step)?.fields ?? []).map(
    ({ name, value }, at): RequestField => ({
      where: "form",
      at,
      keys: name.split(/[[\]]+/u).filter(Boolean),
      value,
    })
  ),
];

const isSecret = ({ keys }: RequestField): boolean =>
  keys.some((key) => SECRET_FIELD.test(key));

/**
 * The query parameters, JSON body fields and form fields that hold a secret: a non-empty string
 * under a secret-looking name. A linked value is never one, because it comes from an earlier response.
 * `name` is built from the nearest secret-looking key outwards: { tokens: { access } } -> QADADDY_TOKENS_ACCESS,
 * and the form field user[password] -> QADADDY_PASSWORD.
 * In the body of a step that sends a password, the address (email) is listed too, as `optional`:
 * it is not hidden, it is a variable whose default is the recorded address.
 */
export const secretFields = (steps: Step[], links: Link[]): SecretField[] =>
  steps.flatMap((step, index) => {
    const isLinked = ({ where, at }: RequestField): boolean =>
      links.some(
        (link) =>
          link.toStep === index &&
          link.where === where &&
          pathKey(link.at) === pathKey(at)
      );
    const isUsable = (
      field: RequestField
    ): field is RequestField & { value: string } =>
      typeof field.value === "string" && field.value !== "" && !isLinked(field);
    const usable = requestFields(step).filter(isUsable);
    const signsIn = usable.some(
      (field) =>
        field.where !== "query" &&
        isSecret(field) &&
        field.keys.some((key) => PASSWORD_FIELD.test(key))
    );
    return usable.flatMap((field): SecretField[] => {
      const { where, at, keys, value } = field;
      const key = fieldKey(index, where, at);
      if (isSecret(field)) {
        return [
          {
            key,
            name: fieldVariable(
              keys.slice(keys.findLastIndex((name) => SECRET_FIELD.test(name)))
            ),
            value,
          },
        ];
      }
      // Not a secret: the address a sign-in was recorded with, which a replay may want to change.
      return signsIn && where !== "query" && EMAIL_FIELD.test(keys.at(-1) ?? "")
        ? [{ key, name: EMAIL, value, optional: true }]
        : [];
    });
  });

// One variable per (name, value): the same secret sent twice shares a variable, and a different
// value under a taken name gets NAME_2, NAME_3... so a replay never sends the wrong one.
export const nameSecrets = (
  headerSecrets: NamedValue[],
  fields: SecretField[]
): { secrets: PlannedSecret[]; variables: Map<string, string> } => {
  const values = new Map(
    headerSecrets.map(({ name, value }) => [name, { value, optional: false }])
  );
  const variables = new Map<string, string>();
  const hasOther = (variable: string, value: string): boolean =>
    values.has(variable) && values.get(variable)?.value !== value;
  for (const { key, name, value, optional = false } of fields) {
    let variable = name;
    for (let suffix = 2; hasOther(variable, value); suffix += 1) {
      variable = `${name}_${suffix}`;
    }
    values.set(variable, { value, optional });
    variables.set(key, variable);
  }
  return {
    secrets: [...values].map(([name, { value, optional }]) => ({
      name,
      value,
      optional,
    })),
    variables,
  };
};

/** The name of the variable that holds the answer of the step at `index`. */
export const answerName = (plan: Plan, index: number): string =>
  expected(plan.steps[index], "a step for each linked value").name;

export const jsAccess = (path: JsonPath): string =>
  path
    .map((key) =>
      typeof key === "string" && JS_IDENTIFIER.test(key)
        ? `.${key}`
        : `[${JSON.stringify(key)}]`
    )
    .join("");

// A response may lack the value, so the path to it is read with "?.".
export const optionalAccess = (path: JsonPath): string =>
  path
    .map((key) =>
      typeof key === "string" && JS_IDENTIFIER.test(key)
        ? `?.${key}`
        : `?.[${JSON.stringify(key)}]`
    )
    .join("");

export const label = (step: SentStep, plan: Plan): string => {
  const path = step.url.map((part) => {
    if (typeof part === "string") {
      return part;
    }
    if (part.isEnding) {
      return `{${plan.ending}}`;
    }
    return `{${part.secret ?? `${answerName(plan, part.step)}${jsAccess(part.path)}`}}`;
  });
  return `${step.method} ${path.join("")}`;
};
