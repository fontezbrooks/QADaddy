// Pure: the plan of the browser test: which calls each action waits for, and where the ids in the addresses and the rows come from.
// browser-test.ts writes the test from it.

import { callsByAction } from "./actions.ts";
import {
  timeOf,
  isOpen,
  itemAt,
  isGraphql,
  isRead,
  checkedCalls,
  sourcesOf,
} from "./browser-calls.ts";
import type { ChosenCalls, LastingLink } from "./browser-calls.ts";
import { callOf, comparedCalls, withoutQuery } from "./calls.ts";
import type { ComparedCalls } from "./calls.ts";
import { buildPlan, numbered, pathKey } from "./codegen.ts";
import {
  correlate,
  expected,
  isIdLike,
  isLinkable,
  isObject,
  leaves,
  parseJson,
} from "./correlate.ts";
import { originOf, startedAt } from "./har.ts";
import { namedRecords } from "./records.ts";
import type {
  Action,
  Entry,
  Json,
  JsonPath,
  Link,
  NamedRecord,
  Plan,
  PlannedSecret,
  PlannedSignIn,
  PlanPart,
  RowPart,
  Step,
} from "./types.ts";

export {
  timeOf,
  isOpen,
  isFrame,
  itemAt,
  sentAt,
  isGraphql,
  isRead,
} from "./browser-calls.ts";
export type { CheckedCall, Reason } from "./browser-calls.ts";

/** The plan of a browser test, see planTest(). */
export interface TestPlan extends Plan, ChosenCalls {
  given: Set<number>;
  placeOf: (action: Action) => number;
  placeOfId: (part: RowPart) => number;
  records: NamedRecord[];
  unsure: Set<number>;
}
/** What a browser test is made from. `kept` are the recorded entries of `steps`. */
export interface TestInput {
  actions: Action[];
  kept: Entry[];
  steps: Step[];
  links: Link[];
  typedSecrets?: string[] | undefined;
  /** What was typed as a secret, by the name of its variable, when the test may hold it. */
  typedValues?: ReadonlyMap<string, string> | undefined;
}

// ---------- the plan ----------

const pageStep = ({ page }: { page: string }): Step => ({
  method: "GET",
  url: page,
  headers: [],
  body: null,
  status: 200,
  responseBody: null,
  bodyLost: false,
  setCookies: [],
  leftOut: null,
});

// What was typed as a secret, with its recorded value: the one a recorded call sent, else the one that was typed (`typedValues`). "" when
// neither is known, as in a file that an older version cleaned. The address of a sign-in has the recorded one as its default, also where
// secrets are asked for.
const typedVariables = (
  { actions, steps, links }: Pick<TestInput, "actions" | "steps" | "links">,
  typedValues: ReadonlyMap<string, string>
): PlannedSecret[] => {
  const { secrets } = buildPlan(steps, links, true);
  return [...new Set(actions.flatMap(({ secret }) => secret ?? []))].map(
    (name) => {
      const sent = secrets.find((secret) => secret.name === name);
      return {
        name,
        value: sent?.value ?? typedValues.get(name) ?? "",
        optional: sent?.optional === true,
      };
    }
  );
};

// ---------- where an id comes from ----------

/** The item of a list, or the field of an object. */
export const childOf = (
  value: Json | undefined,
  key: string | number
): Json | undefined => {
  if (Array.isArray(value) && typeof key === "number") {
    return value[key];
  }
  return isObject(value) ? value[key] : undefined;
};
const childrenOf = (
  value: Json | undefined,
  key: string | number
): (Json | undefined)[] => {
  if (typeof key === "string") {
    return [childOf(value, key)];
  }
  return Array.isArray(value) ? value : [];
};
/** All values at `path` of a JSON value, whatever their place in its lists. */
const valuesAt = (body: Json | undefined, path: JsonPath): Json[] => {
  let found = [body];
  for (const key of path) {
    found = found.flatMap((value) => childrenOf(value, key));
  }
  return found.filter((value) => value !== undefined);
};

/**
 * Whether the list at `path` of the answer of a step holds records that the step made. A search can be sent by POST too, and
 * answer 200 like a creation. It returns another number of records than were sent, or is sent again.
 */
const madeRecords = (
  index: number,
  path: JsonPath,
  steps: Step[],
  typed: string[]
): boolean => {
  const step = itemAt(steps, index);
  if (isRead(step)) {
    return false;
  }
  if (step.status === 201) {
    return true;
  }
  const [sent, answer] = [parseJson(step.body), parseJson(step.responseBody)];
  const count = valuesAt(answer, path).length;
  // a visit can be answered with all visits
  if (isGraphql(step)) {
    return count === 1 || isMadeBy(step, answer, path, typed);
  }
  const isAgain = steps.some(
    (other, at) => at !== index && callOf(other) === callOf(step)
  );
  return !isAgain && count === (Array.isArray(sent) ? sent.length : 1);
};

const textsIn = (value: Json | undefined): Set<string> =>
  new Set(
    leaves(value).flatMap(({ value: text }) =>
      typeof text === "string" && text.trim() !== "" && !isIdLike(text)
        ? [text.trim()]
        : []
    )
  );

/**
 * Whether a write to another address than the list made the record that holds the id at `path` of the answer `body`: the
 * record has a text that the write sent. One that all records of the list have, such as a type, says nothing, unless it was
 * typed. Many pages note each visit with a small write, and that one makes nothing.
 */
const isMadeBy = (
  step: Step,
  body: Json | undefined,
  path: JsonPath,
  typed: string[]
): boolean => {
  const at = path.findLastIndex((key) => typeof key === "number");
  let list = body;
  for (const key of path.slice(0, at)) {
    list = childOf(list, key);
  }
  const records = expected(
    Array.isArray(list) ? list : undefined,
    "the list with the record"
  );
  const own = textsIn(childOf(records, itemAt(path, at)));
  const others = records.filter((_, index) => index !== path[at]).map(textsIn);
  const sent = parseJson(step.body);
  const texts =
    sent === undefined
      ? [
          ...new URLSearchParams(step.body ?? "").values(),
          ...typed.filter((text) => step.body?.includes(text)),
        ]
      : [...textsIn(sent)];
  return texts
    .map((text) => text.trim())
    .some(
      (text) =>
        own.has(text) &&
        (typed.includes(text) ||
          others.length === 0 ||
          !others.every((other) => other.has(text)))
    );
};

// Not by a sign-in, after which a page shows what was there. When nobody read the list before, it can have been written
// just then: to that very address, or by the same action.
const isSignIn = (step: Step): boolean =>
  step.setCookies.length > 0 || /password/iu.test(step.body ?? "");

/**
 * `links` without those to a record that was there before the recording: the same one has the same id in every run, and its
 * place in a list can change. An id that is new in a list, compared with the answer `before`, is the `nth` new one.
 * `unsure` are the steps whose id was first seen after a write that may have made it, or not. They keep the recorded id: a
 * record that is gone fails the test, and a wrong "new" one would open another record without a word.
 */
const lastingLinks = (
  links: Link[],
  steps: Step[],
  actionOf: (index: number) => number,
  typed: string[],
  { keyOf }: ComparedCalls
): { links: LastingLink[]; unsure: Set<number> } => {
  const judged = links.flatMap((link): LastingLink[] => {
    const { fromStep, fromPath, value } = link;
    const source = itemAt(steps, fromStep);
    if (
      !fromPath.some((key) => typeof key === "number") ||
      madeRecords(fromStep, fromPath, steps, typed)
    ) {
      return [link];
    }
    const valuesOf = (index: number): string[] =>
      valuesAt(parseJson(itemAt(steps, index).responseBody), fromPath).map(
        String
      );
    const before = steps.findLastIndex(
      (step, index) =>
        index < fromStep &&
        !step.leftOut &&
        keyOf(index) === keyOf(fromStep) &&
        parseJson(step.responseBody) !== undefined
    );
    const isToList = (step: Step): boolean =>
      !isGraphql(source) && withoutQuery(step.url) === withoutQuery(source.url);
    const isNear = (step: Step, index: number): boolean =>
      actionOf(index) === actionOf(fromStep) || isToList(step);
    const writes = steps.filter(
      (step, index) =>
        index > before &&
        (index < fromStep || (index === fromStep && isGraphql(step))) &&
        !isRead(step) &&
        !isSignIn(step) &&
        step.status !== 0 &&
        (before !== -1 || isNear(step, index))
    );
    if (writes.length === 0) {
      return [];
    }
    if (
      !writes.some(
        (step) =>
          isToList(step) ||
          isMadeBy(step, parseJson(source.responseBody), fromPath, typed)
      )
    ) {
      return [{ ...link, isUnsure: true }];
    }
    // its place has to do
    if (before === -1) {
      return [link];
    }
    return [
      {
        ...link,
        before,
        nth: valuesOf(fromStep)
          .filter((id) => !valuesOf(before).includes(id))
          .indexOf(String(value)),
      },
    ];
  });
  return {
    links: judged.filter(({ isUnsure }) => !isUnsure),
    unsure: new Set(
      judged.filter(({ isUnsure }) => isUnsure).map(({ toStep }) => toStep)
    ),
  };
};

// The sign-in of the recorded calls, when its call is checked. The plan of the checked calls cannot find it: it has no bodies.
const checkedSignIn = (
  steps: Step[],
  links: Link[],
  isPlanned: (index: number) => boolean,
  nameOf: (index: number) => string
): PlannedSignIn | null => {
  const { signIn } = buildPlan(steps, links, true);
  return signIn !== null && isPlanned(signIn.number - 1)
    ? { ...signIn, name: nameOf(signIn.number - 1) }
    : null;
};

/**
 * The plan of plan.ts for the checked calls, the opened pages and the ids of the rows. Those two stand after the steps, so
 * that the steps keep their numbers. Only ids in addresses are linked: the page itself fills its headers and bodies.
 */
export const planTest = ({
  actions,
  kept,
  steps,
  links,
  typedSecrets = [],
  typedValues = new Map(),
}: TestInput): TestPlan => {
  const pages = actions.filter(isOpen);
  const ids = actions.flatMap((action) =>
    (action.row?.rows ?? []).map((part) => ({
      action,
      part,
      page: `${originOf(itemAt(pages, 0).page)}/${encodeURIComponent(part.id)}`,
    }))
  );
  const all = [...steps, ...pages.map(pageStep), ...ids.map(pageStep)];
  const timeAt = (index: number): number =>
    timeOf(
      index < steps.length + pages.length
        ? itemAt(pages, index - steps.length)
        : itemAt(ids, index - steps.length - pages.length).action
    );
  const isEarlier = ({ toStep, fromStep }: Link): boolean =>
    startedAt(itemAt(kept, fromStep)) < timeAt(toStep);
  const { byAction } = callsByAction(actions, kept);
  const actionOf = (index: number): number =>
    byAction.findIndex((calls) => calls.includes(index));
  const typed = actions.flatMap(({ kind, value }) =>
    kind === "fill" && value?.trim() ? [value.trim()] : []
  );
  const equal = comparedCalls(steps, links);
  const { links: ownLinks, unsure } = lastingLinks(
    correlate(all).links.filter(
      (link) => link.toStep >= steps.length && isEarlier(link)
    ),
    steps,
    actionOf,
    typed,
    equal
  );
  const { links: newLinks } = lastingLinks(
    links,
    steps,
    actionOf,
    typed,
    equal
  );
  const callLinks = newLinks.filter(({ where }) => where === "path");
  const compared = comparedCalls(steps, links, {
    ownIds: new Set(newLinks.map(({ value }) => String(value))),
    typed: typedSecrets,
  });
  const chosen = checkedCalls({
    actions,
    kept,
    steps,
    links: callLinks,
    neededByPages: ownLinks.flatMap(sourcesOf),
    compared,
  });

  const isPlanned = (index: number): boolean =>
    index >= steps.length ||
    chosen.calls.some((own) => own.some((call) => call.index === index));
  const planned = all.map((step, index): Step => {
    if (!isPlanned(index)) {
      return { ...step, leftOut: step.leftOut || "not checked" };
    }
    return index >= steps.length
      ? step
      : {
          ...step,
          url: withoutQuery(step.url),
          headers: [],
          body: null,
          setCookies: [],
        };
  });
  const used = [...callLinks, ...ownLinks].filter(({ toStep }) =>
    isPlanned(toStep)
  );
  const plan = buildPlan(planned, used, true);

  // The page is BASE_URL, also when its API is at another address.
  const origins = [
    ...new Set([
      ...pages.map(({ page }) => new URL(page).origin),
      ...plan.bases.map(({ origin }) => origin),
    ]),
  ];
  const baseOf = (name: string): string =>
    numbered(
      "BASE_URL",
      origins.indexOf(
        expected(
          plan.bases.find((base) => base.name === name),
          "the address of a step"
        ).origin
      )
    );
  const nameOf = (index: number): string => itemAt(plan.steps, index).name;
  const withNewIds = (parts: PlanPart[], toStep: number): PlanPart[] =>
    parts.map((part) => {
      const link =
        typeof part === "string" || part.path === undefined
          ? undefined
          : used.find(
              (one) =>
                one.toStep === toStep &&
                one.before !== undefined &&
                one.fromStep === part.step &&
                pathKey(one.fromPath) === pathKey(part.path)
            );
      return link?.before === undefined
        ? part
        : {
            secret: `newId(${nameOf(link.fromStep)}, ${nameOf(link.before)}, ${JSON.stringify(link.fromPath)}, ${link.nth})`,
            sources: sourcesOf(link),
          };
    });
  const ownSecrets = typedVariables({ actions, steps, links }, typedValues);
  const secrets = [
    ...ownSecrets,
    ...plan.secrets.filter(
      ({ name }) => !ownSecrets.some((secret) => secret.name === name)
    ),
  ];
  // the browser keeps its cookies itself
  const bases = origins.map((origin, index) => ({
    name: numbered("BASE_URL", index),
    origin,
    jar: null,
    cookie: null,
  }));
  const placeOf = (action: Action): number =>
    steps.length + pages.indexOf(action);
  const placeOfId = (part: RowPart): number =>
    steps.length + pages.length + ids.findIndex((one) => one.part === part);

  // The ids that no answer of this run gives. Each is the id of a record that was there before.
  const literalOf = (index: number): string =>
    itemAt(plan.steps, index)
      .url.filter((part) => typeof part === "string")
      .join(" ");
  const places = actions.flatMap((action, at) => [
    ...(isOpen(action)
      ? [
          {
            address: `${literalOf(placeOf(action))}${new URL(action.page).hash}`,
          },
        ]
      : []),
    ...(action.row?.rows ?? [])
      .filter((part) =>
        itemAt(plan.steps, placeOfId(part)).url.every(
          (piece) => typeof piece === "string"
        )
      )
      .map(({ id }) => ({ id })),
    ...itemAt(chosen.calls, at).map(({ index }) => ({
      address: literalOf(index),
    })),
  ]);
  const returned = new Set(
    steps.flatMap((step) =>
      leaves(parseJson(step.responseBody))
        .map(({ value }) => String(value))
        .filter(isLinkable)
    )
  );
  const records = namedRecords(places, {
    steps,
    isOld: (value) => returned.has(value),
    taken: [...bases, ...secrets].map(({ name }) => name),
  });
  return {
    ...plan,
    ...chosen,
    // whose whole answers newId() compares
    given: new Set(
      used.filter(({ before }) => before !== undefined).flatMap(sourcesOf)
    ),
    placeOf,
    placeOfId,
    bases,
    records,
    steps: plan.steps.map((step, index) =>
      step.leftOut === undefined
        ? { ...step, base: baseOf(step.base), url: withNewIds(step.url, index) }
        : step
    ),
    secrets,
    unsure,
    signIn: checkedSignIn(steps, links, isPlanned, nameOf),
  };
};
