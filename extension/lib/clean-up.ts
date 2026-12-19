// Pure: which recorded DELETE calls can run as clean-up, after the chain and also when a step of it failed. A wrong guess here deletes what
// somebody needs, so a call is taken only when the recording proves that the chain created the record. When in doubt, it is not.
//
// "Created" is told by all of this together:
// - The address ends with the id, and a ticked link takes that id from the answer to a POST.
// - The POST answered 201 Created. After a 200 the site can have found an old record. A run looks at the status again, see clean-up-plan.ts.
// - The id is the own one of the new record: not the one of its owner, of what it was copied from, or of an item of a list.
// - Nobody knew the id before: no call had sent it, and no earlier answer had it.
// - The DELETE goes to the place where the POST created the record. POST /rooms/1/assets can add an old asset to a room, so
//   what it answers does not allow DELETE /assets/2.

import { CREATED, WRITES, signsIn } from "./clean-up-plan.ts";
import { SECRET_FIELD, requestFields } from "./codegen.ts";
import {
  SCHEME,
  expected,
  formFields,
  isIdLike,
  leaves,
  parseJson,
  safeDecode,
} from "./correlate.ts";
import { isTokenHeader } from "./headers.ts";
import { SIGN_OUT } from "./refusal-steps.ts";
import type { JsonPath, Link, RequestField, Step } from "./types.ts";

/** What is said of one recorded DELETE. `key` is its mark in a file, and `reason` says why it cannot run as clean-up, or is null. */
export interface CleanUpCall {
  index: number;
  key: string;
  reason: string | null;
  isMarked: boolean;
  /** Marked and possible: it runs as clean-up. */
  isUsed: boolean;
}
/** The mark of the step at this index, as a file holds it. */
export const markOf = (index: number): string => `${index}:DELETE`;
/** The steps with all links and with the ticked ones, as chainOf() gives them. */
export interface LinkedSteps {
  steps: Step[];
  links: Link[];
  activeLinks: Link[];
}

const SUCCESS = 200;
const REDIRECT = 300;
const REFUSED = 400;
const NO_SESSION = 401;

// ---------- what a call is ----------

const DIGITS = /^\d+$/u;
// POST /rooms/create makes a record of /rooms.
const CREATE_WORD = /^(?:create|new|add)$/iu;
// What an API puts around the record that it answers.
const WRAPPER = /^(?:data|result|item|record|payload|response|entity)$/iu;
const OWN_ID = /^(?:_?id|uuid|guid|gid|slug)$/iu;
const SESSION = /^(?:sessions?|auth|log-?in|sign-?in)$/iu;
const NAMING_FIELD =
  /^(?:(?:\w*_)?(?:name|title|label|slug|handle|e-?mail)|\w*(?:Name|Title))$/u;
const FLAG = /^(?:true|false)?$/iu;

/** The parts of the path, decoded, without the empty ones. */
const partsOf = (step: Step): string[] =>
  new URL(step.url).pathname.split("/").filter(Boolean).map(safeDecode);
const isId = (part: string): boolean => DIGITS.test(part) || isIdLike(part);
const originOf = (step: Step): string => new URL(step.url).origin;

/**
 * False when no cookie can go to both: the hosts have not the same two last names.
 * ponytail: a.co.uk and b.co.uk count as one site, so a mark can be refused there without need.
 */
const canShareCookies = (one: Step, other: Step): boolean => {
  const [site, otherSite] = [one, other].map(({ url }) =>
    new URL(url).hostname.split(".").slice(-2).join(".")
  );
  return site === otherSite;
};

/** Where a POST creates its records: its path, without a word that says create. */
const collectionOf = (step: Step): string[] => {
  const parts = partsOf(step);
  return CREATE_WORD.test(parts.at(-1) ?? "") ? parts.slice(0, -1) : parts;
};
const letters = (text: string): string =>
  text.toLowerCase().replaceAll(/[^a-z]/gu, "");
/** One record of "rooms" is a "room". */
const singulars = (word: string): string[] => {
  const all = letters(word);
  return [
    all,
    all.replace(/ies$/u, "y"),
    all.replace(/es$/u, ""),
    all.replace(/s$/u, ""),
  ];
};

/** True when `path` leads to the id of the record itself in the answer to a POST to `collection`. */
const isOwnId = (path: JsonPath, collection: string[]): boolean => {
  const words = singulars(collection.at(-1) ?? "");
  const last = path.at(-1);
  if (typeof last !== "string") {
    return false;
  }
  const stem = /^(?<stem>.+?)_?(?:id|uuid|guid)$/iu.exec(last)?.[1];
  const isNamed =
    OWN_ID.test(last) || (stem !== undefined && words.includes(letters(stem)));
  return (
    isNamed &&
    path
      .slice(0, -1)
      .every(
        (key) =>
          typeof key === "string" &&
          (WRAPPER.test(key) || words.includes(letters(key)))
      )
  );
};

/**
 * True when a step answers with a record that its address goes through: POST /rooms/1/assets that answers room 1 made no new record.
 * A small number is no proof, because note 5 of room 5 has the same one.
 */
export const answersItsParent = (step: Step): boolean => {
  const parents = new Set(partsOf(step).slice(0, -1));
  const collection = collectionOf(step);
  return leaves(parseJson(step.responseBody)).some(
    ({ value, path }) =>
      isIdLike(value) && parents.has(String(value)) && isOwnId(path, collection)
  );
};

/** All that a step sends, as one text, also without the encoding of its address. */
const sentText = (step: Step): string =>
  [
    step.url,
    safeDecode(step.url),
    step.body ?? "",
    ...step.headers.map(({ value }) => value),
  ].join("\n");

const signsOut = (step: Step): boolean =>
  SIGN_OUT.test(`${safeDecode(step.url)}\n${step.body ?? ""}`) ||
  (step.method === "DELETE" &&
    partsOf(step).some((part) => SESSION.test(part)));

const sentCookies = (step: Step): string[] =>
  step.headers
    .filter(({ name }) => /^cookie$/iu.test(name))
    .flatMap(({ value }) => value.split(";"))
    .map((pair) => pair.replace(/[=].*$/su, "").trim());

/** The tokens that a step sends in its headers, its query and its body, without a word such as "Bearer". Cookies are not among them. */
const sentTokens = (step: Step): string[] => [
  ...step.headers
    .filter(({ name }) => isTokenHeader(name) && !/^cookie$/iu.test(name))
    .map(({ value }) => SCHEME.exec(value)?.[2] ?? value),
  ...requestFields(step).flatMap(({ keys, value }) =>
    typeof value === "string" && keys.some((key) => SECRET_FIELD.test(key))
      ? [value]
      : []
  ),
];

const nameOf = ({ keys }: RequestField): string => keys[0] ?? "";
const isEmpty = (value: RequestField["value"]): boolean =>
  value === undefined ||
  value === null ||
  typeof value === "boolean" ||
  (typeof value === "string" && FLAG.test(value));

const inPath = ({ where }: Link): boolean => where === "path";

// ---------- the rules ----------

const stepName = (index: number): string => `step ${index + 1}`;
/** Said when a later DELETE is in the way that can be a clean-up call too, at once or after the one that it waits for itself. */
const USE_FIRST = ". Use that one as clean-up first";

/**
 * What can be said of each DELETE that the scripts send, in the order of the recording. `marks` are the keys of the marked ones: one that
 * belongs to no such call is ignored.
 */
export const cleanUpCalls = (
  { steps, links, activeLinks }: LinkedSteps,
  marks: string[]
): CleanUpCall[] => {
  const stepAt = (index: number): Step =>
    expected(steps[index], "a step at this place");
  const linksOf = (index: number, among = activeLinks): Link[] =>
    among.filter(({ toStep }) => toStep === index);

  /** Why the link does not prove that the chain created what it names, or null when it does. */
  const whyNotMade = (link: Link): string | null => {
    const { fromStep, fromPath, value } = link;
    const source = stepAt(fromStep);
    const from = stepName(fromStep);
    if (source.method !== "POST") {
      return `the id in its address comes from ${from}, which did not create the record`;
    }
    if (source.status !== CREATED) {
      return `${from} answered ${source.status} and not 201 Created, so the record can be an old one`;
    }
    if (!isOwnId(fromPath, collectionOf(source))) {
      return `the id in its address is not the id of the record that ${from} created`;
    }
    const wasKnown =
      sentText(source).includes(value) ||
      steps
        .slice(0, fromStep)
        .some(
          (step) =>
            sentText(step).includes(value) ||
            (step.responseBody ?? "").includes(value)
        );
    return wasKnown
      ? `the id in its address was known before ${from} answered, so the record can be an old one`
      : null;
  };

  /** Why the DELETE at `index` is not the one for the record that its last id names, or null. */
  const whyOtherPlace = (index: number, link: Link): string | null => {
    const source = stepAt(link.fromStep);
    const collection = collectionOf(source);
    const place = partsOf(stepAt(index)).slice(0, -1);
    const isSameSite = originOf(source) === originOf(stepAt(index));
    if (isSameSite && JSON.stringify(place) === JSON.stringify(collection)) {
      return null;
    }
    const isSameKind =
      place.length > 0 &&
      !collection.some(isId) &&
      place.at(-1) === collection.at(-1);
    if (!isSameSite || !isSameKind) {
      return `${stepName(link.fromStep)} created its record at another address`;
    }
    const own = new Set(
      linksOf(index)
        .filter((other) => other.where === "path" && !whyNotMade(other))
        .map(({ value }) => value)
    );
    return place.some((part) => isId(part) && !own.has(part))
      ? "this run did not make the record of another id in its address"
      : null;
  };

  /** Why what the DELETE sends beside its address can choose another record, or null. */
  const whyMoreSent = (index: number, maker: number): string | null => {
    const step = stepAt(index);
    // A number is sent as a number again. An id of a run that is a text would then be sent as null.
    const isMadeAt = ({ where, at, value }: RequestField): boolean =>
      typeof value !== "number" &&
      linksOf(index).some(
        (link) =>
          link.where === where &&
          JSON.stringify(link.at) === JSON.stringify(at) &&
          whyNotMade(link) === null
      );
    const isLinkedAt = ({ where, at }: RequestField): boolean =>
      linksOf(index).some(
        (link) =>
          link.where === where && JSON.stringify(link.at) === JSON.stringify(at)
      );
    const more = requestFields(step).find(
      (field) =>
        !isEmpty(field.value) &&
        !isMadeAt(field) &&
        (isLinkedAt(field) || !field.keys.some((key) => SECRET_FIELD.test(key)))
    );
    const isUnread =
      Boolean(step.body) &&
      parseJson(step.body) === undefined &&
      formFields(step) === null;
    if (isUnread || (more !== undefined && nameOf(more) === "")) {
      return "it also sends a body, which can name another record";
    }
    if (more !== undefined) {
      return `it also sends "${nameOf(more)}", which can name another record`;
    }
    const header = linksOf(index, links)
      .filter(({ where }) => where === "header")
      .map(({ at }) => step.headers[Number(at)])
      .find(
        (one) =>
          one !== undefined &&
          !isTokenHeader(one.name) &&
          !stepAt(maker).headers.some(
            ({ name, value }) => name === one.name && value === one.value
          )
      );
    return header === undefined
      ? null
      : `it also sends "${header.name}", which ${stepName(maker)} did not send so`;
  };

  /** The link of the id at the end of the address, or why there is none that counts. */
  const findTarget = (index: number): Link | string => {
    const step = stepAt(index);
    const { pathname } = new URL(step.url);
    const ticked = linksOf(index).filter(inPath);
    if (linksOf(index, links).filter(inPath).length > ticked.length) {
      return "the link of an id in its address is unticked, so it would delete the recorded record";
    }
    const last = pathname.split("/").findLastIndex(Boolean);
    return (
      ticked.find(({ at }) => at === last) ??
      "no earlier answer gave the id at the end of its address, so it can be an old record"
    );
  };

  /** The values that name what a step belongs to: the ids that it sends, and those that the steps that made these records sent. */
  const ancestorsOf = (maker: number): Set<string> => {
    const needed = new Set([maker]);
    for (let index = maker; index >= 0; index -= 1) {
      if (needed.has(index)) {
        for (const { fromStep } of linksOf(index)) {
          needed.add(fromStep);
        }
      }
    }
    return new Set(
      [...needed].flatMap((index) => [
        ...linksOf(index).map(({ value }) => value),
        ...(stepAt(index).method === "POST"
          ? partsOf(stepAt(index)).filter(isId)
          : []),
      ])
    );
  };

  /** Why the step at `later`, which stays in the chain, would not work with the record still there, or null. */
  const whyNeeded = (
    index: number,
    { fromStep: maker, value: id }: Link,
    later: number
  ): string | null => {
    const step = stepAt(later);
    const name = stepName(later);
    const isNamed = sentText(step).includes(id);
    const kind = collectionOf(stepAt(maker)).at(-1) ?? "";
    if (linksOf(later).some(({ fromStep }) => fromStep === index)) {
      return `${name} sends a value from its answer`;
    }
    if (
      step.status >= REFUSED &&
      step.status !== NO_SESSION &&
      (isNamed || partsOf(step).includes(kind))
    ) {
      return `${name} was recorded with ${step.status}, perhaps because the record was gone`;
    }
    if (isNamed) {
      return `${name} sends its id again`;
    }
    const names = new Set(
      requestFields(stepAt(maker))
        .filter(({ keys }) => NAMING_FIELD.test(keys.at(-1) ?? ""))
        .map(({ value }) => value)
        .filter(Boolean)
    );
    const again = WRITES.has(step.method)
      ? requestFields(step).find(
          ({ keys, value }) =>
            NAMING_FIELD.test(keys.at(-1) ?? "") && names.has(value)
        )
      : undefined;
    if (again !== undefined) {
      return `${name} uses "${String(again.value)}" again, which the record still has then`;
    }
    const isFromList = linksOf(later).some(
      ({ fromStep, fromPath }) =>
        fromStep > index && fromPath.some((key) => typeof key === "number")
    );
    if (isFromList) {
      return `${name} takes a value from a list that the record would still be in`;
    }
    const isParent =
      step.method === "DELETE" &&
      ancestorsOf(maker).has(partsOf(step).at(-1) ?? "");
    return isParent ? `${name} deletes what it belongs to` : null;
  };

  /** Why the session of the DELETE can be over after the chain, or null. */
  const whySessionOver = (index: number, maker: number): string | null => {
    const own = sentCookies(stepAt(index));
    for (const [later, step] of steps.entries()) {
      if (step.leftOut || later <= maker || later === index) {
        continue;
      }
      const name = stepName(later);
      if (signsOut(step)) {
        return `${name} signs out, and the clean-up needs the session`;
      }
      if (later < index) {
        continue;
      }
      if (step.status === NO_SESSION) {
        return `${name} was recorded with 401, so the session was over`;
      }
      if (signsIn(step)) {
        return `${name} signs in, perhaps as somebody else`;
      }
      const taken = step.endedCookies ?? [];
      if (taken.some((cookie) => own.length === 0 || own.includes(cookie))) {
        return `${name} takes a cookie away, and the clean-up needs the session`;
      }
    }
    return null;
  };

  /**
   * True when nobody knew this value before the DELETE at `index` answered, and no other answer gave it to the step at `later`.
   * A step does not hold the headers of its answer, so a value that came in one of them is known only by this.
   */
  const isNewSince = (index: number, later: number, value: string): boolean => {
    const answers = (from: number, to: number): boolean =>
      steps
        .slice(from, to)
        .some(({ responseBody }) => (responseBody ?? "").includes(value));
    const wasKnown =
      steps
        .slice(0, index + 1)
        .some((step) => sentText(step).includes(value)) || answers(0, index);
    return (
      !wasKnown && (answers(index, index + 1) || !answers(index + 1, later))
    );
  };

  /** Why the step at `later`, which stays in the chain, would not get the cookie or the token that it had in the recording, or null. */
  const whyHanded = (index: number, later: number): string | null => {
    const { setCookies, endedCookies = [] } = stepAt(index);
    const step = stepAt(later);
    const name = stepName(later);
    const sent = sentCookies(step);
    const isSameSite = canShareCookies(stepAt(index), step);
    if (isSameSite && setCookies.some((cookie) => sent.includes(cookie))) {
      return `${name} sends a cookie that its answer set`;
    }
    if (isSameSite && endedCookies.length > 0) {
      return `its answer takes a cookie away, and ${name} comes after it`;
    }
    return sentTokens(step).some((token) => isNewSince(index, later, token))
      ? `${name} sends a new token, perhaps one from its answer`
      : null;
  };

  /** `others` are the DELETE calls after the one at `index`. */
  const whyNot = (index: number, others: CleanUpCall[]): string | null => {
    const step = stepAt(index);
    if (step.status < SUCCESS || step.status >= REDIRECT) {
      return step.status === 0
        ? "it was recorded without an answer"
        : `it was recorded with ${step.status}, so it did not delete the record`;
    }
    if (signsOut(step)) {
      return "it ends the session";
    }
    const target = findTarget(index);
    if (typeof target === "string") {
      return target;
    }
    const maker = target.fromStep;
    const whyStays = (later: number): string | null => {
      const other = others.find((one) => one.index === later);
      if (later <= index || stepAt(later).leftOut || other?.isUsed) {
        return null;
      }
      const why = whyNeeded(index, target, later) ?? whyHanded(index, later);
      const canBeUsed =
        other !== undefined && (other.reason?.endsWith(USE_FIRST) ?? true);
      return why !== null && canBeUsed ? `${why}${USE_FIRST}` : why;
    };
    return (
      whyNotMade(target) ??
      whyOtherPlace(index, target) ??
      whyMoreSent(index, maker) ??
      whySessionOver(index, maker) ??
      steps.map((_, later) => whyStays(later)).find((why) => why !== null) ??
      null
    );
  };

  // From the last one to the first: what a DELETE may leave behind it depends on the later ones that run as clean-up too.
  const found: CleanUpCall[] = [];
  for (const [index, step] of [...steps.entries()].toReversed()) {
    if (step.method !== "DELETE" || step.leftOut) {
      continue;
    }
    const key = markOf(index);
    const isMarked = marks.includes(key);
    const reason = whyNot(index, found);
    found.unshift({
      index,
      key,
      reason,
      isMarked,
      isUsed: isMarked && reason === null,
    });
  }
  return found;
};
