// Pure: a recording as the panel holds it, the chain it gives, and the HAR file it is saved to and opened from.
// A recording is { entries, origins, untickedLinks, skipFields, uniqueValues, cleanUp, refusals, actions, isCleaned }: the HAR entries, the addresses to
// keep (none keeps all), the keys of the links that are unticked, the paths of the response fields the Playwright test
// does not check, the typed values that get an ending, the marks of the calls that run as clean-up, the choices for the refusal test (see refusals.ts), what was done on the page, and whether its secrets were
// taken out when it was saved.

import {
  actionInFile,
  readActions,
  savedAction,
  namedTypedSecrets,
  withRows,
  withVariables,
} from "./actions.ts";
import type { Accessibility } from "./browser-accessibility.ts";
import { generateBrowserTest } from "./browser-test.ts";
import type { BrowserTest } from "./browser-test.ts";
import { cleanUpCalls } from "./clean-up.ts";
import type { CleanUpCall } from "./clean-up.ts";
import { generateBash, generateTypeScript } from "./codegen.ts";
import { correlate, expected, isObject } from "./correlate.ts";
import { entryToStep, originOf, selectEntries } from "./har.ts";
import { generateK6 } from "./k6.ts";
import { generateMocks } from "./mocks.ts";
import type { Mocks } from "./mocks.ts";
import { secretFinder } from "./openapi-names.ts";
import { generateOpenApi } from "./openapi.ts";
import type { ApiDraft } from "./openapi.ts";
import { generatePlaywright } from "./playwright.ts";
import { collectionPlan, generatePostman } from "./postman.ts";
import type { Collection } from "./postman.ts";
import type { Secret } from "./redact-text.ts";
import { removeSecrets } from "./redact.ts";
import { generateRefusalTest } from "./refusal-test.ts";
import type { RefusalTest } from "./refusal-test.ts";
import { NO_CHOICES, hasChoices, readChoices } from "./refusals.ts";
import { savedValues, valuesFile } from "./saved-values.ts";
import { findTypedValues } from "./typed-values.ts";
import type {
  Action,
  Cookie,
  Entry,
  EntryResponse,
  Link,
  NamedValue,
  Plan,
  Recording,
  SavedEntry,
  SavedFile,
  Step,
  Target,
  TypedValue,
} from "./types.ts";

// The scripts made from the calls. browserTest() below makes the one from the clicks, and refusalTest() the one that asks for what must be refused.
export const GENERATORS = {
  typescript: generateTypeScript,
  bash: generateBash,
  playwright: generatePlaywright,
  k6: generateK6,
};

// The number changes only when an older QADaddy could no longer read the file. A new name in the field does not change it.
const FILE_VERSION = 1;
const NOT_A_HAR = "This is not a HAR file.";
const TOO_NEW = "This file was made by a newer QADaddy.";
// The only response headers the engine reads.
const SAVED_RESPONSE_HEADER = /^(?:content-type|set-cookie)$/iu;
// What TextDecoder puts where the bytes are not text.
const NOT_TEXT = "�";

/** `kept` are the entries of `steps`, and `activeLinks` the links that are ticked. */
interface Chain {
  kept: Entry[];
  steps: Step[];
  links: Link[];
  activeLinks: Link[];
  unlinked: Target[];
}

/** The steps of a recording with the entry each one came from, all links, the ticked ones, and the values no earlier response returned. */
export const chainOf = ({
  entries,
  origins,
  untickedLinks,
}: Pick<Recording, "entries" | "origins" | "untickedLinks">): Chain => {
  const kept = selectEntries(entries, origins);
  const steps = kept.map(entryToStep);
  const { links, unlinked } = correlate(steps);
  return {
    kept,
    steps,
    links,
    activeLinks: links.filter(({ key }) => !untickedLinks.includes(key)),
    unlinked,
  };
};

/** The values that a person typed, see typed-values.ts. The ticked ones get an ending that is new in each run. */
export const typedValues = (recording: Recording): TypedValue[] =>
  findTypedValues(recording, chainOf(recording));
/** The ones that a script puts an ending behind. Nothing is looked for when nothing is ticked, so no script can change then. */
export const tickedValues = (recording: Recording): TypedValue[] =>
  recording.uniqueValues.length === 0
    ? []
    : typedValues(recording).filter(({ isTicked }) => isTicked);

/** What can be said of each DELETE of a recording as clean-up, see clean-up.ts. */
export const cleanUps = (recording: Recording): CleanUpCall[] =>
  cleanUpCalls(chainOf(recording), recording.cleanUp);
/** The indexes of the steps that a script sends as clean-up. */
export const usedCleanUps = (recording: Recording): number[] =>
  recording.cleanUp.length === 0
    ? []
    : cleanUps(recording).flatMap(({ index, isUsed }) =>
        isUsed ? [index] : []
      );

// ---------- saving ----------

/** The name to save a recording as: the address of its first step, or of its first page when it has no step. */
export const fileName = (recording: Recording): string => {
  const [first] = chainOf(recording).steps;
  const { host } = new URL(
    first?.url ?? expected(recording.actions[0], "a step or an action").page
  );
  return `${host.replaceAll(":", "-") || "recording"}.har.json`;
};

// The text of a response as the engine reads it, or undefined when Chrome did not deliver it.
// Binary data is left out: no step can take a value from it, and it cannot be searched for secrets.
const savedText = (entry: Entry, step: Step): string | undefined => {
  if (typeof entry.response?.content?.text !== "string") {
    return undefined;
  }
  const text = step.responseBody ?? "";
  return entry.response.content.encoding === "base64" && text.includes(NOT_TEXT)
    ? ""
    : text;
};

const plainHeaders = (headers: NamedValue[] | null | undefined): NamedValue[] =>
  (headers ?? []).map(({ name, value }) => ({ name, value }));

// A cookie of `response.cookies` as a Set-Cookie line.
const cookieLine = ({ name, value, path, expires }: Cookie): string => {
  const time = Date.parse(expires ?? "");
  return [
    `${name}=${value}`,
    ...(path ? [`Path=${path}`] : []),
    ...(Number.isNaN(time) ? [] : [`Expires=${new Date(time).toUTCString()}`]),
  ].join("; ");
};

// Chrome gives the cookies a response set twice, as headers and as a list. A HAR of another tool can have the list only.
const savedResponseHeaders = (
  response: EntryResponse | undefined
): NamedValue[] => {
  const headers = plainHeaders(response?.headers).filter(({ name }) =>
    SAVED_RESPONSE_HEADER.test(name)
  );
  if (headers.some(({ name }) => /^set-cookie$/iu.test(name))) {
    return headers;
  }
  return [
    ...headers,
    ...(response?.cookies ?? []).map((cookie) => ({
      name: "Set-Cookie",
      value: cookieLine(cookie),
    })),
  ];
};

// One entry with every field HAR 1.2 asks for and nothing else Chrome recorded. Field by field on purpose:
// a field that is not named here cannot carry a secret into the file.
const savedEntry = (entry: Entry): SavedEntry => {
  const { request, response } = entry;
  const step = entryToStep(entry);
  const { origin, pathname, search } = new URL(request.url);
  const text = savedText(entry, step);
  const time = entry.time ?? 0;
  return {
    ...(entry._resourceType ? { _resourceType: entry._resourceType } : {}),
    startedDateTime: entry.startedDateTime ?? "",
    time,
    request: {
      method: request.method,
      url: `${origin}${pathname}${search}`,
      httpVersion: request.httpVersion ?? "",
      headers: plainHeaders(request.headers),
      queryString: [],
      // the Cookie and Set-Cookie headers hold them
      cookies: [],
      headersSize: -1,
      bodySize: -1,
      ...(step.body === null
        ? {}
        : {
            postData: {
              mimeType: request.postData?.mimeType ?? "",
              text: step.body,
            },
          }),
    },
    response: {
      status: step.status,
      statusText: response?.statusText ?? "",
      httpVersion: response?.httpVersion ?? "",
      headers: savedResponseHeaders(response),
      cookies: [],
      content: {
        size: response?.content?.size ?? 0,
        mimeType: response?.content?.mimeType ?? "",
        ...(text === undefined ? {} : { text }),
      },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
  };
};

const withQueryString = (entry: SavedEntry): SavedEntry => ({
  ...entry,
  request: {
    ...entry.request,
    queryString: [...new URL(entry.request.url).searchParams].map(
      ([name, value]) => ({ name, value })
    ),
  },
});

const playwrightTest = (recording: Recording): string => {
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS.playwright(steps, activeLinks, {
    skipFields: recording.skipFields,
    typed: tickedValues(recording),
    cleanUp: usedCleanUps(recording),
  });
};

/** The entries, the actions and the choices of a recording as they are saved, without the secrets unless `redact` is false. `removed` is how many that were, and `typed` are the ones that were typed. `kept` are the entries as they were recorded. */
const savedParts = (
  recording: Recording,
  redact: boolean,
  { isForScript = true }: { isForScript?: boolean } = {}
): {
  kept: Entry[];
  entries: SavedEntry[];
  actions: Action[];
  choices: Recording;
  removed: number;
  typed: string[];
  typedByName: Map<string, string>;
  secrets: Map<string | number, Secret>;
} => {
  const { kept, steps, activeLinks } = chainOf(recording);
  const entries = kept.map(savedEntry);
  const named = withVariables(recording.actions ?? [], steps, activeLinks);
  const actions = withRows(named, steps, kept).map(savedAction);
  // A file that was cleaned before is written as it is. It can still hold what a script needs.
  const pairs = namedTypedSecrets(recording.actions ?? [], named);
  const typed = pairs.map(([, value]) => value);
  // the last one typed for a variable is the one that counts
  const typedByName = new Map(pairs);
  const choices = {
    ...recording,
    refusals: recording.refusals ?? NO_CHOICES,
  };
  const parts = { entries, actions, choices };
  if (!redact || (recording.isCleaned && isForScript)) {
    return {
      kept,
      ...parts,
      removed: 0,
      typed,
      typedByName,
      secrets: new Map(),
    };
  }
  return {
    kept,
    ...removeSecrets(parts, typed, isForScript),
    typed,
    typedByName,
  };
};

/**
 * The browser test of a recording: { text, run, note, checked, calls, needed }, see browser-test.ts. It is made from what Save would write,
 * so a secret that the page showed, in the name of a button for example, is not in it, and the saved file gives the same test.
 * With `isVisual` it also compares pictures of the pages, see browser-pictures.ts. With `accessibility` it also looks for accessibility
 * problems, see browser-accessibility.ts. With `redact` false, as for a file that holds its secrets, a typed secret has its recorded value
 * as default, and a variable that is set wins.
 */
export const browserTest = (
  recording: Recording,
  {
    redact = true,
    again,
    isVisual = false,
    accessibility,
  }: {
    redact?: boolean;
    again?: string | undefined;
    isVisual?: boolean | undefined;
    accessibility?: Accessibility | undefined;
  } = {}
): BrowserTest => {
  const { entries, actions, choices, typed, typedByName } = savedParts(
    recording,
    redact
  );
  const { kept, steps, activeLinks } = chainOf({ ...choices, entries });
  return generateBrowserTest({
    actions,
    kept,
    steps,
    links: activeLinks,
    skipFields: choices.skipFields,
    typedSecrets: typed,
    typedValues: typedByName,
    again,
    // the stand-ins of a cleaned file must not become defaults
    redact: redact || recording.isCleaned,
    isVisual,
    accessibility,
  });
};

/** The refusal test of a recording: { text, run, calls, notes, second, needed }, see refusal-test.ts. */
export const refusalTest = (
  recording: Recording,
  {
    redact = true,
    again,
  }: { redact?: boolean; again?: string | undefined } = {}
): RefusalTest => {
  const { steps, activeLinks } = chainOf(recording);
  return generateRefusalTest(steps, activeLinks, {
    redact,
    choices: recording.refusals,
    typed: tickedValues(recording),
    again,
  });
};

/**
 * The steps of a recording as the text of a HAR file, without the secrets unless `redact` is false.
 * `removed` is the number of secrets taken out. `isSameScript` is false when the file cannot give the script
 * the recording gives, because a step sends a removed secret as it was recorded.
 */
export const toHar = (
  recording: Recording,
  { version, redact = true }: { version: string; redact?: boolean }
): { text: string; removed: number; isSameScript: boolean } => {
  const { entries, actions, choices, removed } = savedParts(recording, redact);
  const saved = { ...choices, entries, actions };
  // A key holds the field names of a body, so only keys the saved steps have are written.
  const keys = new Set(chainOf(saved).links.map(({ key }) => key));
  // Only what the saved steps offer.
  const uniqueValues = tickedValues(saved).map(({ value }) => value);
  const cleanUp = cleanUps(saved)
    .filter(({ isMarked }) => isMarked)
    .map(({ key }) => key);
  const log: SavedFile["log"] = {
    version: "1.2",
    creator: { name: "QADaddy", version },
    entries: entries.map(withQueryString),
    _QADaddy: {
      version: FILE_VERSION,
      secrets: redact || recording.isCleaned ? "removed" : "kept",
      origins: saved.origins,
      untickedLinks: saved.untickedLinks.filter((key) => keys.has(key)),
      skipFields: saved.skipFields,
      ...(uniqueValues.length === 0 ? {} : { uniqueValues }),
      ...(cleanUp.length === 0 ? {} : { cleanUp }),
      ...(hasChoices(saved.refusals) ? { refusals: saved.refusals } : {}),
      ...(actions.length === 0 ? {} : { actions: actions.map(actionInFile) }),
    },
  };
  const text = `${JSON.stringify({ log }, null, 2)}\n`;
  return {
    text,
    removed,
    isSameScript: playwrightTest(fromHar(text)) === playwrightTest(recording),
  };
};

/**
 * The answers of a recording as a file for Playwright's routeFromHAR(), see mocks.ts. Its secrets are always taken out. The calls that are not
 * kept are searched too, because one of them can show that a value is a secret.
 */
export const mocksOf = (recording: Recording): Mocks => {
  const { kept, entries } = savedParts({ ...recording, origins: [] }, true, {
    isForScript: false,
  });
  return generateMocks(kept, entries, recording.origins);
};

/**
 * A draft of the OpenAPI description of the API in some recordings, see openapi.ts. It holds no value, and the secrets are taken out before: in a
 * path or in a name one could look like an ordinary word.
 */
export const openApiOf = (recordings: Recording[]): ApiDraft => {
  const cleaned = recordings.map((recording) => {
    const { entries, secrets } = savedParts(
      { ...recording, origins: [] },
      true,
      { isForScript: false }
    );
    return { chain: chainOf({ ...recording, entries }), secrets: [...secrets] };
  });
  return generateOpenApi(
    cleaned.map(({ chain }) => chain),
    secretFinder(cleaned.flatMap(({ secrets }) => secrets))
  );
};

/**
 * A collection for Postman and Bruno, see postman.ts. It is a file to share, so it is made from the cleaned recording, also when this one has its
 * secrets. The calls that are not kept are searched too, because one of them can show that a value is a secret.
 */
export const postmanOf = (recording: Recording): Collection => {
  const { entries, actions, choices } = savedParts(
    { ...recording, origins: [] },
    true,
    { isForScript: false }
  );
  const cleaned = {
    ...choices,
    origins: recording.origins,
    entries,
    actions,
  };
  const { steps, activeLinks } = chainOf(cleaned);
  return generatePostman(steps, activeLinks, {
    typed: tickedValues(cleaned),
    cleanUp: usedCleanUps(cleaned),
  });
};

// ---------- opening ----------

const isText = (value: unknown): value is string => typeof value === "string";
const isNamedValue = (item: unknown): item is NamedValue =>
  isObject(item) && isText(item.name) && isText(item.value);
const isNamedValues = (
  value: unknown
): value is NamedValue[] | null | undefined =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) && value.every(isNamedValue));

const isNumberOrMissing = (
  value: unknown
): value is number | null | undefined =>
  value === undefined || value === null || typeof value === "number";

// The signs that HTTP allows in a method. It goes into each script.
const METHOD = /^[\w!#$%&'*+.^`|~-]+$/u;

// Only what the engine reads is checked. A response that is no object is one without headers. The status becomes code in a test.
const isEntry = (entry: unknown): entry is Entry =>
  isObject(entry) &&
  isObject(entry.request) &&
  isNumberOrMissing(entry.time) &&
  isText(entry.request.method) &&
  METHOD.test(entry.request.method) &&
  isText(entry.request.url) &&
  originOf(entry.request.url) !== null &&
  isNamedValues(entry.request.headers) &&
  (!isObject(entry.response) ||
    (isNumberOrMissing(entry.response.status) &&
      isNamedValues(entry.response.headers) &&
      isNamedValues(entry.response.cookies)));

// A version that is no number and no text says nothing, and not each such value can be made a number.
const isNewer = (version: unknown): boolean =>
  (typeof version === "number" || isText(version)) &&
  Number(version) > FILE_VERSION;

const textsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(isText) : [];

const parseHar = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(NOT_A_HAR);
  }
};

/** The recording in the text of a HAR file, QADaddy's own or another one. Throws an Error with a message for the user when it cannot be opened. */
export const fromHar = (text: string): Recording => {
  const file = parseHar(text);
  const log: Record<string, unknown> =
    isObject(file) && isObject(file.log) ? file.log : {};
  const field: Record<string, unknown> = isObject(log._QADaddy)
    ? log._QADaddy
    : {};
  const { entries } = log;
  if (isNewer(field.version)) {
    throw new Error(TOO_NEW);
  }
  if (!Array.isArray(entries) || !entries.every(isEntry)) {
    throw new Error(NOT_A_HAR);
  }
  return {
    entries,
    origins: textsOf(field.origins),
    untickedLinks: textsOf(field.untickedLinks),
    skipFields: textsOf(field.skipFields),
    uniqueValues: textsOf(field.uniqueValues),
    cleanUp: textsOf(field.cleanUp),
    refusals: readChoices(field.refusals),
    actions: readActions(field.actions),
    isCleaned: field.secrets === "removed",
  };
};

/**
 * The plan of the collection of a recording, with its choices, but from the recorded values: a step that it leaves out gives no origin and
 * no secret. Null when the recording gives no collection: Export Postman says why.
 */
const finalPlanOf = (recording: Recording): Plan | null => {
  const { steps, activeLinks } = chainOf(recording);
  try {
    return collectionPlan(steps, activeLinks, {
      typed: tickedValues(recording),
      cleanUp: usedCleanUps(recording),
    });
  } catch {
    return null;
  }
};

/**
 * The environment for the collection of a recording (saved-values.ts): the recorded values of the variables that it names without a value,
 * and the origin of each address, from the final plan of the collection. It has the name of the collection, and its file is named like the
 * collection's. Null when there is none, also when there is no collection. `leftOut` names the values that are not in it, see saved-values.ts.
 */
export const valuesOf = (
  recording: Recording
): { name: string; text: string; leftOut: string[] } | null => {
  // A cleaned file holds only stand-ins.
  if (recording.isCleaned) {
    return null;
  }
  const plan = finalPlanOf(recording);
  if (plan === null) {
    return null;
  }
  const { kept, leftOut } = savedValues(plan);
  if (kept.length === 0 && leftOut.length === 0) {
    return null;
  }
  const [first] = plan.bases;
  return {
    name: fileName(recording).replace(
      /\.har\.json$/u,
      ".postman_environment.json"
    ),
    text: valuesFile(
      `QADaddy ${first === undefined ? "" : new URL(first.origin).host}`,
      plan.bases,
      kept
    ),
    leftOut,
  };
};
