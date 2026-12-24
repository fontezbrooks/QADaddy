// Pure: a copy of the plan of a test in which each text from the recording is a name that may be shown or a kind, see shapes.ts. The functions that
// write the test then write its titles and its code from the copy, for the file of failure.ts. Each object is built field by field, so that a
// field that is new in a plan cannot come along without a look at it.

import { METHODS } from "node:http";

import type {
  CleanUpPlan,
  PlannedCleanUp,
} from "../extension/lib/clean-up-plan.ts";
import { isObject } from "../extension/lib/correlate.ts";
import { PREFIX, label, pathKey } from "../extension/lib/plan.ts";
import type {
  EndedText,
  Json,
  JsonPath,
  KeptValue,
  Plan,
  PlanPart,
  PlannedBody,
  PlannedHeader,
  PlannedStep,
  Ref,
  SentStep,
  Shape,
  Step,
} from "../extension/lib/types.ts";
import { isOrdinary } from "../extension/lib/words.ts";
import { headerKind, kindOf, makeAddress } from "./shapes.ts";
import type { NameOf } from "./shapes.ts";

/** The copies of a plan and of its clean-up. */
export interface Masked {
  plan: Plan;
  cleaning: CleanUpPlan;
}

const KNOWN_METHODS = new Set(METHODS);
export const methodOf = (method: string): string =>
  KNOWN_METHODS.has(method) ? method : "{method}";
/** The part of an address behind its origin. */
export const addressOf = (url: string, nameOf: NameOf): string => {
  const { pathname, search } = new URL(url);
  return makeAddress(nameOf)(`${pathname}${search}`);
};
export const pathOf = (path: JsonPath, nameOf: NameOf): JsonPath =>
  path.map((key) => (typeof key === "string" ? nameOf(key) : key));

/** QADADDY_API_KEY_2: the number behind a name is of this tool when it is a small one. */
const VARIABLE = /^(?<name>.*?)(?<number>_[2-9])?$/su;
export const variableOf = (variable: string, nameOf: NameOf): string => {
  const { name = "", number = "" } =
    VARIABLE.exec(variable.slice(PREFIX.length))?.groups ?? {};
  const isShown = isOrdinary(name.toLowerCase().replaceAll("_", "-"));
  return `${PREFIX}${isShown ? name : nameOf(name)}${number}`;
};

/** The variable for an answer, such as rooms2. Its word is from the address, and its number is that of the step. */
const answerOf = (name: string, index: number): string => {
  const number = String(index + 1);
  return isOrdinary(name.slice(0, -number.length)) ? name : `step${number}`;
};

// ---------- what a request sends ----------

const maskKept = ({ number, isMade }: KeptValue): KeptValue => ({
  name: `value ${number}`,
  number,
  isMade,
  sources: [],
});
const maskRef = (ref: Ref, nameOf: NameOf): Ref => ({
  step: ref.step,
  path: pathOf(ref.path, nameOf),
  cast: ref.cast,
  asNumber: ref.asNumber,
  ...(ref.encoded === undefined ? {} : { encoded: ref.encoded }),
  ...(ref.kept === undefined ? {} : { kept: maskKept(ref.kept) }),
});
const maskParts = (
  parts: PlanPart[],
  nameOf: NameOf,
  text: (piece: string) => string
): PlanPart[] =>
  parts.map((part): PlanPart => {
    if (typeof part === "string") {
      return text(part);
    }
    if (part.isEnding) {
      return { isEnding: true, value: "" };
    }
    return part.secret === undefined
      ? maskRef(part, nameOf)
      : { secret: variableOf(part.secret, nameOf) };
  });
const kindText = (piece: string): string =>
  piece === "" ? "" : `{${kindOf(piece)}}`;

const maskHeader = (header: PlannedHeader, nameOf: NameOf): PlannedHeader => {
  const name = nameOf(header.name);
  if (header.ref) {
    const scheme = header.prefix.trim();
    const prefix = scheme === "" ? "" : `${nameOf(scheme)} `;
    return { name, ref: maskRef(header.ref, nameOf), prefix };
  }
  const { secret, base, newValue, value } = header;
  if (secret !== undefined) {
    return { name, secret: variableOf(secret, nameOf) };
  }
  // The names of these two are of this tool.
  return newValue === undefined && base === undefined
    ? { name, value: headerKind(header.name, value ?? "") }
    : { name, newValue, base };
};

const maskJson = (value: Json, nameOf: NameOf): Json => {
  if (Array.isArray(value)) {
    return value.map((item) => maskJson(item, nameOf));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        nameOf(name),
        maskJson(item, nameOf),
      ])
    );
  }
  return value === null ? null : kindOf(value);
};
/** What is put into a body, at the places as they are shown. */
const maskPlaces = <Value>(
  places: Map<string, Value>,
  nameOf: NameOf,
  mask: (value: Value) => Value
): Map<string, Value> =>
  new Map(
    [...places].map(([key, value]): [string, Value] => [
      pathKey(pathOf(JSON.parse(key), nameOf)),
      mask(value),
    ])
  );
const maskBody = (body: PlannedBody, nameOf: NameOf): PlannedBody => {
  if (body.raw !== undefined) {
    return { raw: kindOf(body.raw) };
  }
  if (body.parts) {
    const { encoded } = body;
    const text = encoded ? makeAddress(nameOf, "name") : kindText;
    return { parts: maskParts(body.parts, nameOf, text), encoded };
  }
  const json = maskJson(body.json, nameOf);
  // The title names the operation of a GraphQL call.
  const operation = isObject(body.json) ? body.json.operationName : undefined;
  return {
    json:
      isObject(json) && typeof operation === "string"
        ? { ...json, operationName: nameOf(operation) }
        : json,
    refs: maskPlaces(body.refs, nameOf, (ref) => maskRef(ref, nameOf)),
    secrets: maskPlaces(body.secrets, nameOf, (name) =>
      variableOf(name, nameOf)
    ),
    endings: maskPlaces(body.endings, nameOf, (pieces): EndedText =>
      pieces.map((piece) =>
        typeof piece === "string"
          ? kindText(piece)
          : { isEnding: true, value: "" }
      )
    ),
  };
};

// ---------- the steps ----------

// The reason is one of headers.ts. It stands behind the last of these words, whatever the name of the header is.
const NOT_SENT = /^The header (?<name>.*) is not sent: (?<reason>.*)$/su;
const maskNotSent = (line: string, nameOf: NameOf): string => {
  const { name = "", reason = "" } = NOT_SENT.exec(line)?.groups ?? {};
  return `The header ${nameOf(name)} is not sent: ${reason}`;
};

/** A status has three digits. Another number in a recording is none. */
export const statusOf = (status: number): number =>
  /^[1-9]\d\d$/u.test(String(status)) ? status : 0;
const maskSent = (step: SentStep, index: number, nameOf: NameOf): SentStep => ({
  name: answerOf(step.name, index),
  method: methodOf(step.method),
  status: statusOf(step.status),
  base: step.base,
  jar: step.jar,
  hidden: step.hidden,
  url: maskParts(step.url, nameOf, makeAddress(nameOf)),
  headers: step.headers.map((header) => maskHeader(header, nameOf)),
  notSent: step.notSent.map((line) => maskNotSent(line, nameOf)),
  body: step.body === null ? null : maskBody(step.body, nameOf),
});
const maskStep = (
  step: PlannedStep,
  index: number,
  recorded: Step[],
  nameOf: NameOf
): PlannedStep => {
  if (step.leftOut === undefined) {
    return maskSent(step, index, nameOf);
  }
  const { method = "", url = "", leftOut = "" } = recorded[index] ?? {};
  return {
    name: `step${index + 1}`,
    // The reason is one of har.ts.
    leftOut: `${index + 1}. Left out: ${methodOf(method)} ${addressOf(url, nameOf)} (${leftOut})`,
    hidden: null,
    url: [],
    headers: [],
    body: null,
  };
};

const maskCleaning = (
  cleaning: CleanUpPlan,
  plan: Plan,
  nameOf: NameOf
): CleanUpPlan => ({
  kept: cleaning.kept.map(maskKept),
  calls: cleaning.calls.map((planned): PlannedCleanUp => {
    const { number, path, id, needs } = planned;
    const step = maskSent(planned.step, number - 1, nameOf);
    return {
      number,
      title: label(step, plan),
      step,
      path: maskParts(path, nameOf, makeAddress(nameOf)),
      id: maskKept(id),
      needs: needs.map(maskKept),
    };
  }),
  isMoved: cleaning.isMoved,
  keptAt: (index) =>
    cleaning.keptAt(index).map(({ value, path }) => ({
      value: maskKept(value),
      path: pathOf(path, nameOf),
    })),
});

/** `steps` are the recorded ones, and `cleaning` is the clean-up of `plan`. */
export const maskPlan = (
  plan: Plan,
  cleaning: CleanUpPlan,
  steps: Step[],
  nameOf: NameOf
): Masked => {
  const planned = plan.steps.map((step, index) =>
    maskStep(step, index, steps, nameOf)
  );
  const masked: Plan = {
    bases: plan.bases.map(({ name, jar, cookie }) => ({
      name,
      origin: "",
      jar,
      cookie,
    })),
    secrets: plan.secrets.map(({ name, optional }) => ({
      name: variableOf(name, nameOf),
      value: "",
      optional,
    })),
    variables: new Map(),
    newValues: plan.newValues,
    expiring: plan.expiring.map(({ name, header }) => ({
      name: variableOf(name, nameOf),
      header: nameOf(header),
      expires: "",
      example: "",
    })),
    steps: planned,
    sent: planned.filter((step): step is SentStep => !step.leftOut),
    // The first one says that the chain is blocked, and the last one what to do. Those between them name addresses.
    blocked: plan.blocked.filter(
      (_, at) => at === 0 || at === plan.blocked.length - 1
    ),
    hasUrlSecret: plan.hasUrlSecret,
    needsUrlencode: plan.needsUrlencode,
    ending: plan.ending,
    signIn:
      plan.signIn === null
        ? null
        : {
            ...plan.signIn,
            name: planned[plan.signIn.number - 1]?.name ?? "",
            passwords: plan.signIn.passwords.map((name) =>
              variableOf(name, nameOf)
            ),
          },
  };
  return { plan: masked, cleaning: maskCleaning(cleaning, masked, nameOf) };
};

export const maskShape = (shape: Shape, nameOf: NameOf): Shape => {
  if (typeof shape === "string") {
    return shape;
  }
  return Array.isArray(shape)
    ? shape.map((item) => maskShape(item, nameOf))
    : Object.fromEntries(
        Object.entries(shape).map(([name, inside]) => [
          nameOf(name),
          maskShape(inside, nameOf),
        ])
      );
};
