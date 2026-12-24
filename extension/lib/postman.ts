// Pure: turns steps + links (from correlate.ts) into a Postman collection v2.1, which Bruno imports too. The calls, their order and their
// secrets are those of the TypeScript script: the plan is the same. postman-text.ts writes the requests, and postman-scripts.ts their scripts.

import { cleanUpIntro, planCleanUp, withoutQuery } from "./clean-up-plan.ts";
import type { CleanUpPlan } from "./clean-up-plan.ts";
import { parseJson } from "./correlate.ts";
import {
  ENDING_MESSAGE,
  buildPlan,
  inComment,
  intro,
  optionalAccess,
  requiredNames,
} from "./plan.ts";
import { neededText, neededValues, title } from "./playwright.ts";
import {
  OPEN,
  afterCleanUp,
  afterScript,
  beforeCleanUp,
  beforeScript,
} from "./postman-scripts.ts";
import type { Before, RunStart, Wanted } from "./postman-scripts.ts";
import { BRACE, namesOf, requestText } from "./postman-text.ts";
import type { Names, RequestText } from "./postman-text.ts";
import { calledBases } from "./run-command.ts";
import { refusedAdvice, refusedSignIn } from "./sign-in.ts";
import { standInsIn } from "./stand-ins.ts";
import type {
  KeptValue,
  Link,
  Plan,
  PlannedBase,
  Ref,
  SentStep,
  Step,
  TypedValue,
} from "./types.ts";

/**
 * `text` is the file, `count` the number of requests in it, and `notes` are lines about what is not in it and what it needs. `hasSecrets`:
 * a variable holds a recorded secret, so the file is not for sharing.
 */
export interface Collection {
  text: string;
  count: number;
  notes: string[];
  hasSecrets: boolean;
}

/** The plan of the chain and of its clean-up, with the names of the variables. */
interface Whole {
  plan: Plan;
  cleaning: CleanUpPlan;
  names: Names;
}

const SCHEMA =
  "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
const NOTHING = "There are no requests to replay in this recording.";

// ---------- what cannot be in a collection ----------

const AS_VARIABLE =
  "it sends a text in double braces that has the name of a variable";
const NOT_JSON =
  "its body says that it is JSON and is not, and Bruno changes such a body";
const BRACES_IN_NAME =
  "its method or the name of a header has double braces, and Postman and Bruno read a variable there";
/**
 * Postman and Bruno fill in {{name}} in the value of a variable, Bruno also from the environment of the computer ({{process.env.HOME}}). The
 * collection writes no "{" before a variable that could join one, so a value is safe unless it has two braces in a row, or a brace at its
 * start or end that a recorded text beside it could complete.
 */
const MAKES_VARIABLE = /\{\{|\}\}|^[{}]|[{}]$/u;
/** The names that a collection uses itself, and the one under which Bruno gives the environment of the computer. */
const OWN_NAME =
  /\bprocess\b|BASE_URL|QADADDY_|qadaddy_|(?:json|number|url)_of_|newest_/u;
const JSON_TYPE = /application\/json/iu;

const saysJson = ({ headers }: Pick<Step, "headers">): boolean =>
  headers.some(
    ({ name, value }) => /^content-type$/iu.test(name) && JSON_TYPE.test(value)
  );

/** What a script of the collection makes itself at the start of a run. */
const madeNames = ({ newValues, ending }: Plan): string[] => [
  ...newValues.map(({ name }) => name),
  ...(ending === "" ? [] : [ending]),
];

const wholeOf = (
  steps: Step[],
  links: Link[],
  typed: TypedValue[],
  cleanUp: number[]
): Whole => {
  const plan = buildPlan(steps, links, true, typed);
  if (plan.sent.length === 0) {
    const leftOut = plan.steps.flatMap((step) => step.leftOut ?? []);
    throw new Error([NOTHING, ...leftOut].join("\n"));
  }
  if (plan.blocked.length > 0) {
    throw new Error(plan.blocked.join("\n"));
  }
  // The id of a clean-up call can come from a step that is left out only here.
  const hasId = (index: number): boolean =>
    links.some(
      ({ toStep, fromStep, where }) =>
        toStep === index && where === "path" && !steps[fromStep]?.leftOut
    );
  const cleaning = planCleanUp(plan, steps, links, cleanUp.filter(hasId));
  return { plan, cleaning, names: namesOf(plan, cleaning) };
};

/** The steps with a reason at each one that a collection cannot send as it was recorded. */
const withReasons = (steps: Step[], { plan, names }: Whole): Step[] => {
  const own = [...names.all, ...madeNames(plan)];
  return steps.map((step, index) => {
    const planned = plan.steps[index];
    if (planned === undefined || planned.leftOut !== undefined) {
      return step;
    }
    if (
      step.body !== null &&
      step.body !== "" &&
      saysJson(step) &&
      parseJson(step.body) === undefined
    ) {
      return { ...step, leftOut: NOT_JSON };
    }
    const asNames = [step.method, ...planned.headers.map(({ name }) => name)];
    if (asNames.some((name) => name.includes("{{"))) {
      return { ...step, leftOut: BRACES_IN_NAME };
    }
    const isRead = requestText(planned, plan, names).tokens.some(
      (token) =>
        OWN_NAME.test(token) || own.some((name) => token.includes(name))
    );
    return isRead ? { ...step, leftOut: AS_VARIABLE } : step;
  });
};

// ---------- what is said about it ----------

const inList = (names: string[]): string =>
  names.length === 1
    ? String(names[0])
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const hostOf = ({ origin }: Pick<PlannedBase, "origin">): string =>
  new URL(origin).hostname;
/** The addresses on one host, when one of them keeps a session there. The cookies of both tools know no port. */
const sharedHosts = (plan: Plan): string[] => {
  const bases = calledBases(plan);
  return [...new Set(bases.map(hostOf))].flatMap((host) => {
    const same = bases.filter((base) => hostOf(base) === host);
    return same.length > 1 && same.some(({ jar }) => jar !== null)
      ? [
          `${inList(same.map(({ name }) => name))} are on one host, and Postman and Bruno send the cookies of one to the other.`,
        ]
      : [];
  });
};

/** A secret that stands where no variable can: in a path or in a name. The recording was cleaned, so only its stand-in is left. */
const standInNote = (number: number, text: RequestText): string[] => {
  const found = standInsIn(
    [text.url, text.body ?? "", ...text.headers.map(({ value }) => value)].join(
      "\n"
    )
  );
  return found.length === 0
    ? []
    : [
        `Step ${number} sends a stand-in for a secret that was taken out: ${found.join(", ")}. Put the right value into the request before a run.`,
      ];
};

// ---------- the file ----------

const MAX_NAME = 120;
/** The name of a request. Bruno makes a file of it, so it is short. It begins with the number, so there is none twice. */
const nameOf = (step: SentStep, index: number, plan: Plan): string =>
  [...inComment(title({ ...step, url: withoutQuery(step.url) }, index, plan))]
    .slice(0, MAX_NAME)
    .join("")
    .trim();

const event = (listen: "prerequest" | "test", exec: string[]) => ({
  listen,
  script: { type: "text/javascript", exec },
});

const requestOf = (
  { name, text }: Before,
  step: SentStep,
  scripts: { before: string[]; after: string[] }
) => ({
  name,
  // The address is written as it goes out. A redirect is not followed: its target is the next request.
  protocolProfileBehavior: {
    followRedirects: false,
    disableUrlEncoding: true,
    ...(step.jar === null ? { disableCookies: true } : {}),
  },
  event: [event("prerequest", scripts.before), event("test", scripts.after)],
  request: {
    method: step.method,
    header: text.headers,
    ...(text.body === null
      ? {}
      : {
          body: {
            mode: "raw",
            raw: text.body,
            options: {
              raw: {
                // Both tools take comments out of what is called JSON.
                language: step.body?.json === undefined ? "text" : "json",
              },
            },
          },
        }),
    url: text.url,
    ...(step.notSent.length === 0
      ? {}
      : { description: step.notSent.map(inComment).join("\n") }),
  },
});

/** A request of the chain, or a call of the clean-up, with its texts. */
interface Ready {
  step: SentStep;
  index: number;
  before: Before;
  /** The values without which a call of the clean-up is not sent. Undefined for a request of the chain. */
  ids?: string[];
}

const refTo = (
  { step, path }: KeptValue["sources"][number],
  kept: KeptValue
): Ref => ({ step, path, cast: null, asNumber: false, kept });

const wantedAt = (index: number, { plan, names }: Whole): Wanted[] =>
  neededValues(index, plan).map((value) => ({
    name: names.at(index, value.path),
    access: `answer${optionalAccess(value.path)}`,
    what: neededText(value),
  }));
const newestAt = (index: number, { cleaning, names }: Whole): Wanted[] =>
  cleaning
    .keptAt(index)
    .map(({ value, path }) => ({
      name: names.of(refTo({ step: index, path }, value)),
      access: `answer${optionalAccess(path)}`,
      what: "",
    }))
    .filter(({ name }) => names.newest.includes(name));

/** The requests in the order in which they are sent: the chain, and then the clean-up. */
const readyOf = ({ plan, cleaning, names }: Whole): Ready[] => {
  const bases = calledBases(plan);
  const hostsWithJar = new Set(
    bases.filter(({ jar }) => jar !== null).map(hostOf)
  );
  const beforeOf = (step: SentStep, index: number): Before => {
    const base = bases.find(({ name }) => name === step.base);
    const keepsJar = base !== undefined && hostsWithJar.has(hostOf(base));
    return {
      name: nameOf(step, index, plan),
      text: requestText(step, plan, names),
      forgets: keepsJar ? null : step.base,
    };
  };
  const chain = plan.steps.flatMap((step, index) =>
    step.leftOut !== undefined || cleaning.isMoved(index)
      ? []
      : [{ step, index, before: beforeOf(step, index) }]
  );
  const cleans = cleaning.calls.map(({ step, number, needs }) => ({
    step,
    index: number - 1,
    before: beforeOf(step, number - 1),
    ids: needs.flatMap((value) =>
      value.sources.map((source) => names.of(refTo(source, value)))
    ),
  }));
  return [...chain, ...cleans];
};

/** The message of a refused sign-in, for the request that signs in. */
const refusedOf = (
  { name }: SentStep,
  { signIn }: Plan
): { head: string; advice: string } | undefined =>
  signIn === null || signIn.name !== name
    ? undefined
    : {
        head: refusedSignIn(signIn.number),
        advice: refusedAdvice(signIn.passwords),
      };

const itemsOf = (ready: Ready[], whole: Whole) => {
  const { plan, names } = whole;
  const start: RunStart = {
    needed: requiredNames(plan, true),
    jars: calledBases(plan).flatMap(({ name, jar }) =>
      jar === null ? [] : [name]
    ),
    ids: names.all,
    newValues: plan.newValues,
    ending: plan.ending,
    endingMessage: ENDING_MESSAGE,
  };
  const next = ready.find(({ ids }) => ids !== undefined)?.before.name ?? null;
  return ready.map(({ step, index, before, ids }, at) => {
    const wanted = wantedAt(index, whole);
    const newest = newestAt(index, whole);
    if (ids !== undefined) {
      return requestOf(before, step, {
        before: beforeCleanUp(before, ids),
        after: afterCleanUp([...newest, ...wanted]),
      });
    }
    return requestOf(before, step, {
      before: beforeScript(before, {
        next,
        own: wanted.map(({ name }) => name),
        start: at === 0 ? start : undefined,
      }),
      after: afterScript(
        {
          status: step.status,
          wanted,
          newest,
          refused: refusedOf(step, plan),
          ...(step.isPageLoad ? { isPage: true } : {}),
          ...(step.forms === undefined ? {} : { forms: step.forms }),
        },
        next
      ),
    });
  });
};

/** The secrets that the collection holds with no value: all of a file that an older version cleaned, and those that would make a variable. */
const emptySecrets = ({ secrets }: Plan, redact: boolean): string[] =>
  secrets
    .filter(
      ({ value, optional }) =>
        !optional && (redact || MAKES_VARIABLE.test(value))
    )
    .map(({ name }) => name);
const bracesNote = (name: string): string =>
  `${name} has no value: the recorded one has braces that Postman and Bruno would read as a variable, also one of your computer, and send to the site.`;

const notesOf = (
  ready: Ready[],
  plan: Plan,
  { redact, hide }: Shown
): string[] => {
  const empty = emptySecrets(plan, redact);
  return [
    ...(redact ? [] : empty.map(bracesNote)),
    ...(empty.length === 0
      ? []
      : [`Give ${inList(empty)} a value before a run.`]),
    ...plan.steps.flatMap((step) => step.leftOut ?? []),
    ...plan.steps.flatMap((step, index) =>
      step.leftOut === undefined
        ? step.notSent.map((line) => `Step ${index + 1}: ${line}`)
        : []
    ),
    ...ready.flatMap(({ index, before }) =>
      standInNote(index + 1, before.text)
    ),
    ...sharedHosts(plan),
  ].map((note) => inComment(hide(note)));
};

/** The variables with their values: each secret has its recorded one, apart from those that `emptySecrets` names. */
const variablesOf = (
  { plan, names }: Whole,
  hasBrace: boolean,
  redact: boolean
): { key: string; value: string }[] => {
  const empty = new Set(emptySecrets(plan, redact));
  return [
    ...plan.bases.map(({ name, origin }) => ({ key: name, value: origin })),
    ...plan.secrets.map(({ name, value }) => ({
      key: name,
      value: empty.has(name) ? "" : value,
    })),
    ...[...madeNames(plan), ...names.all, OPEN].map((key) => ({
      key,
      value: "",
    })),
    ...(hasBrace ? [{ key: BRACE, value: "{" }] : []),
  ];
};

/** How the collection treats the recorded secrets. `redact`: the file was cleaned by an older version, so they are stand-ins and get no value. `hide` takes each secret out of a note. */
interface Shown {
  redact: boolean;
  hide: (text: string) => string;
}
/** What a collection is made from: the typed values and the indexes of the steps that run as clean-up, and how it shows its secrets. */
interface Choices extends Partial<Shown> {
  typed: TypedValue[];
  cleanUp: number[];
}

/** The final plan of a collection: the steps that it cannot send as recorded are left out first. */
const finalWhole = (
  recorded: Step[],
  links: Link[],
  { typed, cleanUp }: Choices
): Whole => {
  const steps = withReasons(recorded, wholeOf(recorded, links, typed, cleanUp));
  return wholeOf(steps, links, typed, cleanUp);
};

/** Runs `make`, and takes the secrets out of the message of the Error it throws: it names the calls that are left out. */
const hidingIn = <T>(hide: (text: string) => string, make: () => T): T => {
  try {
    return make();
  } catch (error) {
    throw new Error(
      hide(error instanceof Error ? error.message : String(error)),
      { cause: error }
    );
  }
};

/**
 * The collection of a chain. `typed` are the typed values: a ticked one gets an ending that is new in each run. `cleanUp` are the indexes of
 * the steps that run as clean-up, see clean-up.ts. Throws an Error with the reason when there is nothing that a collection can send.
 */
export const generatePostman = (
  recorded: Step[],
  links: Link[],
  choices: Choices
): Collection => {
  const { redact = true, hide = (text: string) => text } = choices;
  const whole = hidingIn(hide, () => finalWhole(recorded, links, choices));
  const { plan, cleaning } = whole;
  const ready = readyOf(whole);
  const items = itemsOf(ready, whole);
  const notes = notesOf(ready, plan, { redact, hide });
  const hasBrace = JSON.stringify(items).includes(`{{${BRACE}}}`);
  const [first] = plan.bases;
  const collection = {
    info: {
      name: `QADaddy ${first === undefined ? "" : new URL(first.origin).host}`,
      description: [
        ...intro(plan),
        ...cleanUpIntro(cleaning),
        "Run the whole collection, from its first request on.",
        "json_of_, number_of_ and url_of_ in front of the name of a variable mean the same value, written for a JSON text or for an address.",
        ...notes,
      ].join("\n\n"),
      schema: SCHEMA,
    },
    item: items,
    variable: variablesOf(whole, hasBrace, redact),
  };
  const empty = emptySecrets(plan, redact);
  const text = `${JSON.stringify(collection, null, 2)}\n`;
  return {
    text,
    count: items.length,
    notes,
    // A secret can also stay as it was recorded, in a path or a name.
    hasSecrets:
      plan.secrets.some(
        ({ name, optional }) => !optional && !empty.includes(name)
      ) || hide(text) !== text,
  };
};
