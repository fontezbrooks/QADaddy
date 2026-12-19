// Pure: the texts that the requests of a recording send, and what can be told of one by itself: that it is a number, a date or a link,
// that it belongs to a sign-in, or that it stands where no ending can be put. typed-values.ts finds the typed values with it.

import { isGraphql } from "./browser-calls.ts";
import { PASSWORD_FIELD } from "./codegen.ts";
import {
  formFields,
  isObject,
  leaves,
  parseJson,
  safeDecode,
} from "./correlate.ts";
import { EMAIL_ADDRESS, finderOf } from "./endings.ts";
import { holdsSecret, isContentHeader, ruleOf } from "./headers.ts";
import { fieldKey, requestFields } from "./plan-fields.ts";
import { ACCOUNT_FIELD } from "./refusal-steps.ts";
import type {
  Inside,
  Json,
  Link,
  RequestField,
  Step,
  TypedPlace,
} from "./types.ts";

/** A text that a script sends as it was recorded, with the names it stands under. `bare` is its plain() form, `holds` says how a value can stand in it. */
export interface SentText {
  place: TypedPlace;
  keys: string[];
  text: string;
  bare: string;
  holds: Exclude<Inside, undefined>;
}
interface Linked {
  steps: Step[];
  activeLinks: Link[];
}

// ---------- what a text is ----------

/** A text as it is compared: what a page makes of a typed one, such as "cafe-nord" of "Café Nord ", is the same. */
export const plain = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "") || text.trim();

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
// A number, an amount, a telephone number, a date and a time in digits.
const DIGITS_ONLY = /^\P{L}*\p{N}\P{L}*$/u;
const DATE =
  /^(?:\d(?:st|nd|rd|th)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|at|[ap]\.?m\.?|utc|gmt|[tz\s.,:/+-])+$/iu;
const MAX_DATE = 40;
const FIXED_WORD = /^(?:true|false|on|off|yes|no|null|undefined|none)$/iu;
const LINK =
  /^(?:[a-z][a-z\d+.-]*:\/\/|(?:mailto|tel|sms|data|urn|blob|gid|javascript):|\/|www\.|(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#:]\S*)?$)/iu;

/** True for a text that is never offered, whoever typed it: an id, a number, a date, a link, a secret, or several addresses. */
export const isNoName = (value: string): boolean => {
  const text = value.trim();
  return (
    UUID.test(text) ||
    DIGITS_ONLY.test(text) ||
    (text.length <= MAX_DATE && /\d/u.test(text) && DATE.test(text)) ||
    FIXED_WORD.test(text) ||
    LINK.test(text) ||
    (/\S@\S/u.test(text) && !EMAIL_ADDRESS.test(value)) ||
    typeof parseJson(text) === "object" ||
    holdsSecret({ name: "", value })
  );
};

// What a page sends by itself, as far as a name or a text can tell.
const PROGRAM_NAME =
  /(?:^|[a-z_-])(?:type|kind|status|state|role|locale|lang(?:uage)?|time_?zone|tz|currency|mode|variant|theme|sort|order(?:_?by)?|direction)$|^(?:operationName|__typename)$/iu;
// "America/Chicago" and "image/png", "en-US", "IN_USE"
const PROGRAM_TEXT =
  /^(?:\w+\/[\w.+/-]+|[a-z]{2,3}[-_][A-Z]{2}|[A-Z][A-Z\d]*(?:_[A-Z\d]+)+)$/u;
export const lastKey = ({ keys }: Pick<SentText, "keys">): string =>
  keys.at(-1) ?? "";
/** True for a text that looks like a word of a program. Only a guess: ask it when no clicks say what was typed. */
export const isProgramText = (sent: SentText): boolean =>
  PROGRAM_NAME.test(lastKey(sent)) || PROGRAM_TEXT.test(sent.text);

// ---------- what a request sends ----------

// Every offered value asks the same of every step, so each step is read once.
const oncePerStep = <T>(read: (step: Step) => T): ((step: Step) => T) => {
  const known = new WeakMap<Step, { result: T }>();
  return (step) => {
    const { result } = known.get(step) ?? { result: read(step) };
    known.set(step, { result });
    return result;
  };
};
const isJsonBody = oncePerStep((step) => {
  const json = parseJson(step.body);
  return typeof json === "object" && json !== null;
});
// A body that is neither JSON nor a form.
const rawBodyOf = oncePerStep((step) =>
  isJsonBody(step) || formFields(step) !== null ? "" : (step.body ?? "")
);
export const isInBody = ({ place }: Pick<SentText, "place">): boolean =>
  place.where === "body" || place.where === "form";
const pathOf = (step: Step): string[] =>
  new URL(step.url).pathname.split("/").map(safeDecode);

/** Every text that the steps send in their path, query or body, but for the linked ones. */
export const sentTexts = ({ steps, activeLinks }: Linked): SentText[] => {
  const linked = new Set(activeLinks.map(({ key }) => key));
  return steps.flatMap((step, toStep) => {
    if (step.leftOut) {
      return [];
    }
    const isJson = isJsonBody(step);
    // A body is sent as JSON or as a form, whatever else it could be read as.
    const isSent = ({ where }: RequestField): boolean =>
      where === "query" || (where === "body") === isJson;
    const segments = pathOf(step).map((value, at) => ({
      where: "path" as const,
      at,
      keys: [],
      value,
    }));
    return [...segments, ...requestFields(step).filter(isSent)].flatMap(
      ({ keys, value, ...place }): SentText[] => {
        const key = fieldKey(toStep, place.where, place.at);
        const isQueryText = keys.at(-1) === "query" && isGraphql(step);
        return typeof value !== "string" ||
          value.trim() === "" ||
          linked.has(key)
          ? []
          : [
              {
                place: { ...place, key, toStep },
                keys,
                text: value,
                bare: plain(value),
                holds: isQueryText ? "quotes" : "word",
              },
            ];
      }
    );
  });
};

const namesIn = (value: Json | undefined): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(namesIn);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([name, item]) => [name, ...namesIn(item)])
    : [];
};
/** The names of all fields and parameters of a request, and those of its answer. */
export const requestNames = oncePerStep(
  (step) =>
    new Set([
      ...namesIn(parseJson(step.body)),
      ...requestFields(step).flatMap(({ keys }) => keys),
    ])
);
export const answerNames = oncePerStep(
  (step) => new Set(namesIn(parseJson(step.responseBody)))
);
/** All values in the answer of a step. */
export const answerValues = oncePerStep(
  (step) =>
    new Set<unknown>(
      leaves(parseJson(step.responseBody)).map(({ value }) => value)
    )
);

// ---------- a sign-in ----------

// By a link or a code in a mail: no password says that it is a sign-in.
const SIGN_IN_PATH = /(?:sign|log)[-_]?[io]n(?![a-z])|magic[-_]?link|\botp\b/iu;

/** Says of a text whether it belongs to a sign-in: to the body with the password, or it is the account that was asked for before. */
export const signInTest = (
  texts: SentText[],
  steps: Step[]
): ((sent: SentText) => boolean) => {
  const withPassword = texts
    .filter(
      (sent) =>
        isInBody(sent) && sent.keys.some((key) => PASSWORD_FIELD.test(key))
    )
    .map(({ place }) => place.toStep);
  const byPath = steps.flatMap((step, index) =>
    SIGN_IN_PATH.test(pathOf(step).join("/")) ? [index] : []
  );
  const all = new Set([...withPassword, ...byPath]);
  const [first = -1] = withPassword;
  return (sent) =>
    isInBody(sent) &&
    (all.has(sent.place.toStep) ||
      (sent.place.toStep < first && ACCOUNT_FIELD.test(lastKey(sent))));
};

// ---------- where no ending can be put ----------

// The headers that a script sends as they were recorded.
const recordedHeaders = oncePerStep(({ headers }) =>
  headers.flatMap((header, at) =>
    !isContentHeader(header.name) && ruleOf(header) === "recorded"
      ? [{ ...header, at, text: safeDecode(header.value) }]
      : []
  )
);
const isFixedHeader =
  ({ steps, activeLinks }: Linked, from: number) =>
  (step: Step, toStep: number, holds: (text: string) => boolean): boolean =>
    recordedHeaders(step).some(({ name, value, at, text }) => {
      const key = fieldKey(toStep, "header", at);
      const isSame = (other: Step["headers"][number]): boolean =>
        other.name === name && other.value === value;
      return (
        holds(text) &&
        !activeLinks.some((link) => link.key === key) &&
        // sent before too, so it is not the typed value
        !steps.slice(0, from).some(({ headers }) => headers.some(isSame))
      );
    });

/** A value with the first step that sends it in its body, and the first one after it was typed. `isKnown`: there was a field with this name whatever was typed. */
export interface Offer {
  value: string;
  first: number;
  since: number;
  isKnown: boolean;
}
/**
 * True when the value stands after it was typed where no ending can be put: in a header, in a body that is neither JSON nor a form,
 * as the name of a field, on the way to a linked value, or at the end of the address of a call that changes the record with that name.
 */
export const isFixed = (
  { value, first, since, isKnown }: Offer,
  chain: Linked
): boolean => {
  const { steps, activeLinks } = chain;
  const isIn = finderOf(value);
  const holds = (text: string): boolean => text === value || isIn(text, "word");
  const isInHeader = isFixedHeader(chain, since);
  const isInStep = (step: Step, index: number): boolean =>
    index >= since &&
    !step.leftOut &&
    (isInHeader(step, index, holds) ||
      holds(rawBodyOf(step)) ||
      (!isKnown && requestNames(step).has(value)));
  const isChanged = steps
    .slice(first, first + 1)
    .some(
      (step) =>
        step.method !== "POST" &&
        plain(pathOf(step).at(-1) ?? "") === plain(value)
    );
  return (
    isChanged ||
    steps.some(isInStep) ||
    activeLinks.some(
      ({ fromStep, fromPath }) =>
        !isKnown && fromStep >= since && fromPath.includes(value)
    )
  );
};
