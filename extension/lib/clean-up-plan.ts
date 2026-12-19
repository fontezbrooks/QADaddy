// Pure: what a script needs to send the calls that run as clean-up, whatever its language. clean-up.ts says which calls these are.
// Nothing of a chain that failed can be trusted to be there. So each value that the clean-up sends is kept as soon as an answer gives it.

import { expected, isObject, parseJson } from "./correlate.ts";
import { isTokenHeader } from "./headers.ts";
import {
  PASSWORD_FIELD,
  answerName,
  jsAccess,
  label,
  requestFields,
} from "./plan-fields.ts";
import { stepRefs } from "./plan.ts";
import type {
  Json,
  JsonPath,
  KeptValue,
  Link,
  Plan,
  PlanPart,
  PlannedBody,
  PlannedHeader,
  Ref,
  SentStep,
  Step,
} from "./types.ts";

/** The status with which a site says that it made a record. */
export const CREATED = 201;
const SUCCESS = 200;
const REDIRECT = 300;

export const WRITES = new Set(["POST", "PUT", "PATCH"]);
const SIGN_IN = /(?:log|sign)[-_]?(?:in|on)\b/iu;
export const signsIn = (step: Step): boolean =>
  WRITES.has(step.method) &&
  (SIGN_IN.test(new URL(step.url).pathname) ||
    requestFields(step).some(({ keys }) =>
      keys.some((key) => PASSWORD_FIELD.test(key))
    ));

/** Why a clean-up call is not sent though the site answered the step that makes its record. */
export const UNSURE =
  "it is not sure that this run made the record, because the site did not answer with 201 Created and a usable id";

/** A call that runs after the chain. `id` is the one of its record, `needs` are all values without which it is not sent, and `path` is its address without the query. */
export interface PlannedCleanUp {
  number: number;
  title: string;
  step: SentStep;
  path: PlanPart[];
  id: KeptValue;
  needs: KeptValue[];
}
export interface CleanUpPlan {
  kept: KeptValue[];
  calls: PlannedCleanUp[];
  /** True for a step that runs as clean-up and not at its place in the chain. */
  isMoved: (index: number) => boolean;
  /** The values that the answer of a step gives. */
  keptAt: (index: number) => { value: KeptValue; path: JsonPath }[];
}

const valueAt = (json: Json | undefined, path: JsonPath): unknown => {
  let inside: unknown = json;
  for (const key of path) {
    if (Array.isArray(inside) && typeof key === "number") {
      inside = inside[key];
    } else {
      inside = isObject(inside) ? inside[key] : undefined;
    }
  }
  return inside;
};

const addressOf = (step: Step): string => {
  const { origin, pathname } = new URL(step.url);
  return `${step.method} ${origin}${pathname}`;
};
const originOf = (step: Step): string => new URL(step.url).origin;

/** The parts of an address in front of its query. */
export const withoutQuery = (url: PlanPart[]): PlanPart[] => {
  const end = url.findIndex(
    (part) => typeof part === "string" && part.includes("?")
  );
  const last = url[end];
  return typeof last === "string"
    ? [...url.slice(0, end), last.slice(0, last.indexOf("?"))]
    : url;
};

type Source = KeptValue["sources"][number];

/** The places in the answers that can give the token in a header of the step at `index`, in the order in which the chain gets them. */
const tokenSources = (
  steps: Step[],
  links: Link[],
  index: number,
  header: string,
  own: Source
): Source[] => {
  const step = steps[index];
  const uses = links.filter(
    ({ where, at, toStep }) =>
      where === "header" &&
      step !== undefined &&
      steps[toStep] !== undefined &&
      originOf(steps[toStep]) === originOf(step) &&
      steps[toStep].headers[Number(at)]?.name.toLowerCase() ===
        header.toLowerCase()
  );
  // The chain can end before the answer with the own token is there: then an earlier one is the newest.
  const others = uses
    .filter(({ fromStep, toStep }) =>
      toStep < index ? fromStep < own.step : fromStep > own.step
    )
    .map(({ fromStep, fromPath }) => ({ step: fromStep, path: fromPath }));
  const known = [...others, own];
  // The same call can be sent again at any time, and its answer then has a newer token, also when no later step sends that one.
  const again = known.flatMap((source) =>
    steps.flatMap((other, at) => {
      const first = steps[source.step];
      const isSameCall =
        first !== undefined &&
        !other.leftOut &&
        other.status >= SUCCESS &&
        other.status < REDIRECT &&
        addressOf(other) === addressOf(first);
      const value = isSameCall
        ? valueAt(parseJson(other.responseBody), source.path)
        : undefined;
      return typeof value === "string" ? [{ step: at, path: source.path }] : [];
    })
  );
  // A sign-in after the own token can be the one of another user.
  const isOfAnother = ({ step: at }: Source): boolean => {
    const source = steps[at];
    return at > own.step && source !== undefined && signsIn(source);
  };
  const all = [...known, ...again]
    .filter((source) => !isOfAnother(source))
    .toSorted((a, b) => a.step - b.step);
  return all.filter(
    (source, at) =>
      all.findIndex(({ step: same }) => same === source.step) === at
  );
};

/** A list of kept values. `keep` adds one, or gives the one that is the same. */
const makeKeeper = () => {
  const kept: KeptValue[] = [];
  const keep = (
    name: string,
    isMade: boolean,
    sources: Source[]
  ): KeptValue => {
    const key = JSON.stringify(sources);
    const found = kept.find(
      (value) =>
        value.isMade === isMade && JSON.stringify(value.sources) === key
    );
    if (found !== undefined) {
      return found;
    }
    const number = kept.length + 1;
    const isTaken = kept.some((value) => value.name === name);
    const value: KeptValue = {
      name: isTaken ? `${name} ${number}` : name,
      number,
      isMade,
      sources,
    };
    kept.push(value);
    return value;
  };
  return { kept, keep };
};

/** The plan of the calls at `indexes`, which run as clean-up. `links` are the ticked ones. */
export const planCleanUp = (
  plan: Plan,
  steps: Step[],
  links: Link[],
  indexes: number[]
): CleanUpPlan => {
  const { kept, keep } = makeKeeper();
  const keepRef = (ref: Ref): Ref => {
    const { step: from, path } = ref;
    const source = steps[from];
    const isMade = source?.method === "POST" && source.status === CREATED;
    const name = `${answerName(plan, from)}${jsAccess(path)}`;
    return { ...ref, kept: keep(name, isMade, [{ step: from, path }]) };
  };
  // A value of this run can have signs that the recorded one had not.
  const keepPart = (part: PlanPart): PlanPart =>
    typeof part !== "string" && part.path !== undefined
      ? { ...keepRef(part), encoded: true }
      : part;
  const keepBody = (body: PlannedBody): PlannedBody => {
    if (body.parts) {
      return { ...body, parts: body.parts.map(keepPart) };
    }
    const refs = [...(body.refs ?? [])].map(([key, ref]): [string, Ref] => [
      key,
      keepRef(ref),
    ]);
    return body.refs ? { ...body, refs: new Map(refs) } : body;
  };
  const keepHeader = (header: PlannedHeader, index: number): PlannedHeader => {
    if (!header.ref) {
      return header;
    }
    const { name, ref } = header;
    if (!isTokenHeader(name)) {
      return { ...header, ref: keepRef(ref) };
    }
    const own = { step: ref.step, path: ref.path };
    const sources = tokenSources(steps, links, index, name, own);
    return { ...header, ref: { ...ref, kept: keep(name, false, sources) } };
  };

  const calls = indexes.flatMap((index): PlannedCleanUp[] => {
    const step = plan.steps[index];
    if (step === undefined || step.leftOut !== undefined) {
      return [];
    }
    const url = step.url.map(keepPart);
    const path = withoutQuery(url);
    const headers = step.headers.map((header) => keepHeader(header, index));
    const body = step.body === null ? null : keepBody(step.body);
    // Without a token the site refuses the call, and that is told. Without an id the call is not sent.
    const needs = stepRefs({
      url,
      headers: headers.filter(({ name }) => !isTokenHeader(name)),
      body,
    }).flatMap((ref) => ref.kept ?? []);
    const id = expected(
      stepRefs({ url: path, headers: [], body: null }).at(-1)?.kept,
      "an id in the address of a clean-up call"
    );
    return [
      {
        number: index + 1,
        title: label(step, plan),
        step: { ...step, url, headers, body },
        path,
        id,
        needs: [...new Set(needs)],
      },
    ];
  });
  return {
    kept,
    calls,
    isMoved: (index) => calls.some(({ number }) => number === index + 1),
    keptAt: (index) =>
      kept.flatMap((value) =>
        value.sources
          .filter(({ step }) => step === index)
          .map(({ path }) => ({ value, path }))
      ),
  };
};

/** What the first lines of a script say about the clean-up. */
export const cleanUpIntro = ({ calls }: CleanUpPlan): string[] => {
  const numbers = calls.map(({ number }) => number);
  if (numbers.length === 0) {
    return [];
  }
  const which =
    numbers.length === 1
      ? `Step ${numbers[0]} is`
      : `Steps ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)} are`;
  return [
    `${which} the clean-up: sent after the others, also when one of them failed, and only with ids of records that this run made.`,
  ];
};
