// The types that more than one module uses. Types only: nothing here runs, and the built file is empty.

// ---------- JSON ----------

export type JsonScalar = string | number | boolean | null;
export type Json = JsonScalar | Json[] | { [key: string]: Json };
/** The keys and places that lead to a value: ['data', 0, 'id']. */
export type JsonPath = (string | number)[];
/** A value that holds no others, with its path. `undefined` is the one leaf of a text that is not JSON. */
export interface Leaf {
  value: JsonScalar | undefined;
  path: JsonPath;
}

// ---------- a recorded call, as Chrome and HAR files have it ----------
// Only what is read. A list can be null: some tools write that for an empty one, and such a file opens.

export interface NamedValue {
  name: string;
  value: string;
}
export interface Cookie extends NamedValue {
  path?: string;
  expires?: string;
}
export interface PostData {
  mimeType?: string;
  text?: string;
  params?: Partial<NamedValue>[];
}
export interface Content {
  size?: number;
  mimeType?: string;
  text?: string | undefined;
  encoding?: string | undefined;
}

export interface EntryRequest {
  method: string;
  url: string;
  httpVersion?: string;
  headers?: NamedValue[] | null;
  postData?: PostData;
}

export interface EntryResponse {
  status?: number;
  statusText?: string;
  httpVersion?: string;
  headers?: NamedValue[] | null;
  cookies?: Cookie[] | null;
  content?: Content | undefined;
  _fetchedViaServiceWorker?: boolean;
  _serviceWorkerResponseSource?: string;
}

/** An entry of a HAR file. `isMerged` is ours: the page's call and the copy of it that a service worker sent, see addEntry(). */
export interface Entry {
  request: EntryRequest;
  response?: EntryResponse;
  startedDateTime?: string;
  time?: number;
  _resourceType?: string | undefined;
  /** The page of a HAR log that the call belongs to. */
  pageref?: string;
  isMerged?: true;
}

// ---------- a step, and the links between steps ----------

/** One call of the chain. `leftOut` says why a script cannot send it, and `bodyLost` that Chrome did not deliver its answer. */
export interface Step {
  method: string;
  url: string;
  headers: NamedValue[];
  body: string | null;
  status: number;
  responseBody: string | null;
  bodyLost: boolean;
  setCookies: string[];
  /** The cookies that the answer took away. Only there when it did. */
  endedCookies?: string[];
  leftOut: string | null;
  /** A page load (a document of Chrome), not a call of the page's code: a form sign-in, or the page it took a value from. Only there then. */
  isPageLoad?: true;
}

/** A field of a form body. Its value sits at body.slice(start, end). */
export interface FormField extends NamedValue {
  start: number;
  end: number;
}
/** `encoded` says that the values are percent-encoded in the body. */
export interface FormBody {
  encoded: boolean;
  fields: FormField[];
}

/**
 * Where a request holds a value. `at` is the path-segment index, the query-parameter index, the JSON path in the body, the
 * form-field index, or the index of the header in `step.headers`. `prefix` is the scheme word before the value ("Bearer "), or ''.
 */
export type Place =
  | { where: "path"; at: number }
  | { where: "query"; at: number }
  | { where: "form"; at: number }
  | { where: "body"; at: JsonPath }
  | { where: "header"; at: number; prefix: string };

/** A value that a request sends. `key` names its place in the whole chain, and `toType` is the type it has there. */
export type Target = Place & {
  key: string;
  toStep: number;
  toType: string;
  value: string;
};
/** The answer that gave a value. */
export interface Source {
  fromStep: number;
  fromPath: JsonPath;
  fromType: string;
}
export type Link = Target & Source;
/**
 * What finds a form of a page load at run time, when the page has more or fewer forms than when it was recorded: `place` is its
 * number on the recorded page (1 is the first form), `action` the address it posted to (path and query, see addressOf() in
 * page-inputs.ts), and `names` the fields that the recorded POST sent and the form had.
 */
export interface FormFinder {
  place: number;
  action: string;
  names: string[];
}
/** The finders of the forms of a page load that later steps read, with the recorded path and query of the page (the path alone without the secrets). */
export interface FoundForms {
  page: string;
  /** Without the secrets: the page and each action hold no query, so the address of a live form is compared without its query too. */
  pathOnly?: true;
  forms: FormFinder[];
}
/** A value that only the answer of a left-out step gave. */
export type Blocked = Target & Pick<Source, "fromStep">;

/** A value that a request sends in its query, its JSON body or its form, with the names it stands under. */
export type RequestField = (
  | { where: "query" | "form"; at: number }
  | { where: "body"; at: JsonPath }
) & { keys: string[]; value: Leaf["value"] };
/** A field that a script reads from the variable `name`. `key` names its place in the whole chain. An `optional` one has the recorded value as its default. */
export interface SecretField {
  key: string;
  name: string;
  value: string;
  optional?: true;
}

/** How a value stands in a longer text: as a word of its own, or directly in quotes. Undefined when it is the whole text. */
export type Inside = "word" | "quotes" | undefined;
/** A value that gets the ending in a text, see endings.ts. */
export interface Ended {
  value: string;
  inside?: Inside;
}
/** A place of a request that is sent a value that a person typed. */
export type TypedPlace = (
  | { where: "path" | "query" | "form"; at: number }
  | { where: "body"; at: JsonPath }
) & { key: string; toStep: number; inside?: Inside };
/**
 * A value that a person typed, see typed-values.ts, with every place that is sent it. With `isTicked` it gets an ending that is new in each run.
 * `isFieldName`: an answer has a field with this name, which then has another one in each run too.
 */
export interface TypedValue {
  value: string;
  isTicked: boolean;
  isFieldName: boolean;
  places: TypedPlace[];
}

// ---------- the plan of a script, see buildPlan() in plan.ts ----------

/** The value at `path` in the response of step `step`. */
export interface Ref {
  step: number;
  path: JsonPath;
  cast: string | null;
  asNumber: boolean;
  encoded?: boolean;
  /** In a call that runs as clean-up: where the script keeps the value. */
  kept?: KeptValue;
  secret?: undefined;
  isEnding?: undefined;
}
/** A value that the clean-up sends, see clean-up-plan.ts. An `isMade` one is the id of a record that this run made. `sources` are the answers that give it, and the newest one counts. `number` is its place among the kept values, from 1. */
export interface KeptValue {
  name: string;
  number: number;
  isMade: boolean;
  sources: Pick<Ref, "step" | "path">[];
}
/** A value that the script reads from the variable `secret`. In a browser test it can also be code that takes a new id from the answers of the steps `sources`. */
export interface SecretPart {
  secret: string;
  sources?: number[];
  path?: undefined;
  encoded?: undefined;
  isEnding?: undefined;
}
/** The place of the ending that is new in each run, see endings.ts. `value` is the typed value it belongs to, and `variable` is there when it is not the one of the plan. */
export interface EndingPart {
  isEnding: true;
  value: string;
  variable?: string;
  secret?: undefined;
  sources?: undefined;
  path?: undefined;
  encoded?: undefined;
}
/** A text with an ending in it. */
export type EndedText = (string | EndingPart)[];
export type PlanPart = string | Ref | SecretPart | EndingPart;

/** A header whose value an earlier answer gave. */
export interface LinkedHeader {
  name: string;
  ref: Ref;
  prefix: string;
  value?: undefined;
  secret?: undefined;
  base?: undefined;
  newValue?: undefined;
}
/** A value that the script makes itself, a UUID, and keeps in `name`. `isQuoted`: it was recorded in double quotes. */
export interface NewValue {
  name: string;
  isQuoted: boolean;
}
/** A header that reads a variable (`secret`), is the address of the page (`base`), gets a new value in each run (`newValue`), or is sent as it was recorded (`value`). */
export interface OwnHeader {
  name: string;
  value?: string;
  secret?: string | undefined;
  base?: string | undefined;
  newValue?: NewValue | undefined;
  ref?: undefined;
  prefix?: undefined;
}
export type PlannedHeader = LinkedHeader | OwnHeader;

/**
 * The value of a JSON body. `refs` and `secrets` say by pathKey() what is put into it. `endings` has the texts with an ending.
 */
export interface JsonBody {
  json: Json;
  refs: Map<string, Ref>;
  secrets: Map<string, string>;
  endings: Map<string, EndedText>;
  raw?: undefined;
  parts?: undefined;
  encoded?: undefined;
}
/** A form or multipart body with values put into it. */
export interface PartsBody {
  parts: PlanPart[];
  encoded: boolean;
  json?: undefined;
  refs?: undefined;
  raw?: undefined;
}
/** A body that is sent as it was recorded. */
export interface RawBody {
  raw: string;
  json?: undefined;
  refs?: undefined;
  parts?: undefined;
  encoded?: undefined;
}
export type PlannedBody = JsonBody | PartsBody | RawBody;

/** `name` is the variable for the answer, and `hidden` says why that is not printed. `notSent` are lines about the recorded headers that cannot be sent again. */
export interface SentStep {
  name: string;
  method: string;
  status: number;
  base: string;
  jar: string | null;
  hidden: string | null;
  url: PlanPart[];
  headers: PlannedHeader[];
  notSent: string[];
  body: PlannedBody | null;
  /** A page load: its redirect is its answer and is not followed, and its answer is a page, read with inputsOf(). Only there then. */
  isPageLoad?: true;
  /** A page load that later steps read a form of: what finds each such form on the page. Only there then. */
  forms?: FoundForms;
  leftOut?: undefined;
}
/** `leftOut` is the line that says which step it is and why. */
export interface LeftOutStep {
  name: string;
  leftOut: string;
  hidden: null;
  isPageLoad?: undefined;
  forms?: undefined;
  url: PlanPart[];
  headers: PlannedHeader[];
  body: null;
}
export type PlannedStep = SentStep | LeftOutStep;

/** A token with the time it ends. `example` is how a new one looks in a command. */
export interface ExpiringToken {
  name: string;
  header: string;
  expires: string;
  example: string;
}

/** An address that is sent requests. Its cookies are kept in a `jar`, or read from the variable `cookie`, or there are none. */
export interface PlannedBase {
  name: string;
  origin: string;
  jar: { name: string; file: number } | null;
  cookie: string | null;
}
/** A variable with its recorded value. */
export interface PlannedSecret {
  name: string;
  value: string;
  optional: boolean;
}

export interface Plan {
  bases: PlannedBase[];
  secrets: PlannedSecret[];
  variables: Map<string, string>;
  newValues: NewValue[];
  expiring: ExpiringToken[];
  steps: PlannedStep[];
  sent: SentStep[];
  blocked: string[];
  hasUrlSecret: boolean;
  needsUrlencode: boolean;
  /** The variable for the ending that is new in each run, or "" when nothing is ticked. */
  ending: string;
  /** The step that signs in, see sign-in.ts, or null when none does. */
  signIn: PlannedSignIn | null;
}
/** The step that signs in: the `name` of its step, its `number`, the `rule` that found it, and the variables of the `passwords` it sends. */
export interface PlannedSignIn {
  name: string;
  number: number;
  rule: "password" | "cookie" | "token";
  passwords: string[];
}

/** The scripts and tests that QADaddy writes. */
export type Output =
  | "typescript"
  | "bash"
  | "playwright"
  | "k6"
  | "refusals"
  | "browser";
/** How a person runs a script: the file to save it as, a sentence, and the command. */
export interface HowToRun {
  file: string;
  intro: string;
  command: string;
}
/** What only some commands have: `more` are variables that only some outputs read, and `again` is the command line that made the test, when one did. */
export interface CommandOptions {
  more?: string[];
  again?: string | undefined;
}

// ---------- the Playwright tests ----------

/** The fields of an answer, see fields.ts: the name of a type, a list with the shape of its items, or an object. */
export type Shape = string | Shape[] | { [name: string]: Shape };
/** A value of an answer that later steps send, and the numbers of those steps. */
export interface NeededValue {
  path: JsonPath;
  senders: number[];
}
/** A record that was there before the recording, and the variable for its id. */
export interface NamedRecord {
  id: string;
  name: string;
}

// ---------- what was done on the page, see actions.ts ----------

interface Found {
  name: string;
  nth?: number;
  of?: number;
  isShown?: true;
}
/** How Playwright finds an element. */
export type Locator =
  | (Found & { by: "role"; role: string })
  | (Found & { by: "testid" | "label" | "placeholder" | "text" | "css" });

/** An element around the one that was used, with the id of its record: in its text, or in the attribute `in`. */
export interface RowPart {
  kind: string;
  in: string;
  isOwn?: true;
  id: string;
  isShown?: true;
}
export interface Row {
  rows: RowPart[];
  locator?: Locator;
}
/** A question of the browser that an action led to. */
export interface Dialog {
  type: "alert" | "confirm" | "prompt";
  isAccepted: boolean;
  at: string;
}

interface PageElement {
  tag: string;
  name: string;
}
type ElementKind = "click" | "fill" | "select" | "check" | "uncheck" | "frame";

interface Done {
  at: string;
  page: string;
  locator?: Locator;
  value?: string;
  values?: string[];
  secret?: string;
  leftAt?: string;
  row?: Row;
  dialogs?: Dialog[];
  isHost?: true;
}
/** An action as it is saved. The recorder gives an `open` no element, no locator and no value. A file can, and then they are kept. */
export type Action = Done &
  (
    | { kind: "open"; element?: PageElement; isBack?: true }
    | { kind: ElementKind; element: PageElement }
  );

/**
 * What else can be in an event of the page or in an action of a file. Any page can send anything, and nobody has checked these, so
 * each is looked at where it is used. The first four are never saved: which element it was, the name of its field, whether that
 * is for a password, and the ways to find its row.
 */
interface Unchecked {
  ref?: unknown;
  field?: unknown;
  isPassword?: unknown;
  ways?: unknown;
  locator?: unknown;
  values?: unknown;
  secret?: unknown;
  leftAt?: unknown;
  row?: unknown;
  dialogs?: unknown;
  isHost?: unknown;
  isBack?: unknown;
}
/** An action while it is recorded. It is no `Action`: only savedAction() makes one of it, field by field. */
export type RecordedAction = Unchecked & {
  at: string;
  page: string;
  value?: string;
} & (
    | { kind: "open"; element?: unknown }
    | { kind: ElementKind; element: PageElement }
  );
/** The event of a question of the browser. It belongs to the action before it. */
export interface DialogEvent extends Dialog {
  kind: "dialog";
}

// ---------- a recording ----------

/** The choices for the refusal test, see refusals.ts. `statuses` has only the kinds whose statuses differ from the default. */
export interface Choices {
  statuses: { noSignIn?: number[]; noToken?: number[]; otherUser?: number[] };
  openCalls: string[];
}

export interface Recording {
  entries: Entry[];
  origins: string[];
  untickedLinks: string[];
  skipFields: string[];
  uniqueValues: string[];
  cleanUp: string[];
  refusals: Choices;
  actions: RecordedAction[];
  isCleaned: boolean;
}

/** An entry as it is saved: every field HAR 1.2 asks for, and the type that Chrome gives a call. */
export interface SavedEntry extends Entry {
  startedDateTime: string;
  time: number;
  request: {
    method: string;
    url: string;
    httpVersion: string;
    headers: NamedValue[];
    queryString: NamedValue[];
    cookies: [];
    headersSize: number;
    bodySize: number;
    postData?: { mimeType: string; text: string };
  };
  response: {
    status: number;
    statusText: string;
    httpVersion: string;
    headers: NamedValue[];
    cookies: [];
    content: { size: number; mimeType: string; text?: string };
    redirectURL: string;
    headersSize: number;
    bodySize: number;
  };
  cache: Record<string, never>;
  timings: { send: number; wait: number; receive: number };
}

/** A recording as it is saved: a HAR file with one field of our own. */
export interface SavedFile {
  log: {
    version: "1.2";
    creator: { name: "QADaddy"; version: string };
    entries: SavedEntry[];
    _QADaddy: {
      version: 1;
      secrets: "removed" | "kept";
      origins: string[];
      untickedLinks: string[];
      skipFields: string[];
      uniqueValues?: string[];
      cleanUp?: string[];
      refusals?: Choices;
      actions?: Action[];
    };
  };
}
