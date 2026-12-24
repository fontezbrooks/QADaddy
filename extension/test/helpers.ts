import { once } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import type { Server } from "node:net";

import { toSteps } from "../lib/har.ts";
import type { Entry, NamedValue, Step } from "../lib/types.ts";
import type { Finished } from "../panel-network.ts";

export const DEMO_ORIGIN = "http://localhost:3000";

// ---------- reading what the code did not make: checked, not cast ----------

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrMissing = (value: unknown): boolean =>
  value === undefined || isText(value);
const isNumberOrMissing = (value: unknown): boolean =>
  value === undefined || typeof value === "number";
const isNamedValues = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) &&
    value.every(
      (item) => isObject(item) && isText(item.name) && isText(item.value)
    ));

/** The value of a JSON text. It is `unknown` until a test has looked at it. */
export const parse = (json: string): unknown => JSON.parse(json);

/** What `value.a.b` reads: `get(value, 'a', 'b')`. A step into null or undefined throws a TypeError, as in JavaScript. */
export const get = (value: unknown, ...path: (string | number)[]): unknown => {
  let inside = value;
  for (const key of path) {
    if (inside === null || inside === undefined) {
      throw new TypeError(
        `Cannot read properties of ${inside} (reading '${key}')`
      );
    }
    inside = Reflect.get(new Object(inside), key);
  }
  return inside;
};

/** A value that the test knows is text. */
export const stringOf = (value: unknown, what: string): string => {
  if (typeof value !== "string") {
    throw new TypeError(`Expected ${what} to be text, got ${typeof value}.`);
  }
  return value;
};

/** The message of what a test threw, which the test knows is an error with one. */
export const messageOf = (error: unknown): string =>
  stringOf(get(error, "message"), "the message of the error");

/** A value that the test knows is a list. */
export const listOf = (value: unknown, what: string): unknown[] => {
  if (!Array.isArray(value)) {
    throw new TypeError(`Expected ${what} to be a list.`);
  }
  return value;
};

/** A value that the test knows is an object, with its fields still to be looked at. */
export const recordOf = (
  value: unknown,
  what: string
): Record<string, unknown> => {
  if (!isObject(value)) {
    throw new TypeError(`Expected ${what} to be an object.`);
  }
  return value;
};

/** One field of what `work` gives. */
export const fieldOf = async <Value, Field extends keyof Value>(
  work: Promise<Value>,
  field: Field
): Promise<Value[Field]> => {
  const value = await work;
  return value[field];
};

/** What stopped `work`, or null when nothing did. */
export const failureOf = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
    return null;
  } catch (error) {
    return error;
  }
};

/** How a program ended that execFile() started: its output with the code 0, or the error, which has an output and a code too. */
export const endOf = async (running: Promise<object>): Promise<unknown> => {
  try {
    const output = await running;
    return { ...output, code: 0 };
  } catch (error) {
    return error;
  }
};

/** Starts `server` on a free port of this computer. */
export const listening = async (
  server: Server,
  host = "127.0.0.1"
): Promise<void> => {
  server.listen(0, host);
  await once(server, "listening");
};

/** Stops `server`, also when somebody still holds a connection to it. */
export const closeServer = async (
  server: Server & { closeAllConnections: () => void }
): Promise<void> => {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
};

/** Runs `close`, such as stopping the servers of a test, then deletes its folder `dir`, also when `close` throws. */
export const removeAfter = async (
  dir: string | undefined,
  close: () => unknown
): Promise<void> => {
  try {
    await close();
  } finally {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
};

/** The port of a server that listens on one. */
export const portOf = (server: Server): number => {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new TypeError("Expected a server that listens on a port.");
  }
  return address.port;
};

/**
 * A copy of `value` without the fields `names`, though its type still says it has them: for a test of what the code does
 * when a caller leaves them out. No cast: the fields are deleted from the copy.
 */
export const omitted = <T extends object>(
  value: T,
  ...names: (keyof T)[]
): T => {
  const copy = { ...value };
  for (const name of names) {
    Reflect.deleteProperty(copy, name);
  }
  return copy;
};

/** A value that the test knows is there. */
export const there = <T>(value: T, what: string): NonNullable<T> => {
  if (value === null || value === undefined) {
    throw new TypeError(`Expected ${what}.`);
  }
  return value;
};

/** The item at `index` of `list`, which the test knows is there. As `list[index]`: -1 is no index. */
export const itemAt = <T>(list: readonly T[], index: number): NonNullable<T> =>
  there(list[index], `an item at ${index}`);

const isPostData = (value: unknown): boolean =>
  isObject(value) &&
  isTextOrMissing(value.mimeType) &&
  isTextOrMissing(value.text);
const isRequest = (value: unknown): boolean =>
  isObject(value) &&
  isText(value.method) &&
  isText(value.url) &&
  isTextOrMissing(value.httpVersion) &&
  isNamedValues(value.headers) &&
  (value.postData === undefined || isPostData(value.postData));
const isContent = (value: unknown): boolean =>
  isObject(value) &&
  isNumberOrMissing(value.size) &&
  isTextOrMissing(value.mimeType) &&
  isTextOrMissing(value.text) &&
  isTextOrMissing(value.encoding);
const isResponse = (value: unknown): boolean =>
  isObject(value) &&
  isNumberOrMissing(value.status) &&
  isNamedValues(value.headers) &&
  isNamedValues(value.cookies) &&
  (value.content === undefined || isContent(value.content));

/** True for an entry of a HAR file with the fields that `Entry` names, each of its type where it is there. */
export const isEntry = (value: unknown): value is Entry =>
  isObject(value) &&
  isRequest(value.request) &&
  (value.response === undefined || isResponse(value.response)) &&
  isTextOrMissing(value.startedDateTime) &&
  isNumberOrMissing(value.time) &&
  isTextOrMissing(value._resourceType);

/** The entries of the HAR file in `text`. */
export const entriesIn = (text: string, what: string): Entry[] => {
  const entries = get(parse(text), "log", "entries");
  if (!Array.isArray(entries) || !entries.every(isEntry)) {
    throw new TypeError(`Expected the entries of a HAR file in ${what}.`);
  }
  return entries;
};

// ---------- the recordings ----------

const loadFixture = (name: string): Entry[] =>
  entriesIn(
    readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf-8"),
    name
  );

/** HAR entries recorded from the demo page: create clock -> create room -> add clock to room, plus noise. */
export const loadEntries = (): Entry[] =>
  loadFixture("clock-room-chain.har.json");

export const loadSteps = (): Step[] => toSteps(loadEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ (the Next.js site) by demo/tests/record-fixture.ts:
 * sign in -> create clock -> create room -> add clock to room, plus noise.
 */
export const loadDemoEntries = (): Entry[] =>
  loadFixture("demo-signin-chain.har.json");

export const loadDemoSteps = (): Step[] =>
  toSteps(loadDemoEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after it began asking for a CSRF token on writes: the same chain,
 * plus GET /api/csrf, whose token each write sends back in the X-CSRF-Token header.
 */
export const loadCsrfEntries = (): Entry[] =>
  loadFixture("demo-csrf-chain.har.json");

export const loadCsrfSteps = (): Step[] =>
  toSteps(loadCsrfEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after it got API keys: sign in -> create a key -> tick "use this key"
 * -> create clock -> create room -> add clock to room. From the tick on, the page sends the key in
 * X-Api-Key and no cookie.
 */
export const loadApiKeyEntries = (): Entry[] =>
  loadFixture("demo-api-key-chain.har.json");

export const loadApiKeySteps = (): Step[] =>
  toSteps(loadApiKeyEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after a room could be shared: sign in -> create clock -> create room
 * -> add clock to room -> create an invite to the room -> read the invite by its id -> revoke it.
 * Four ids deep: the invite's id comes from a call that itself needed the room's id.
 */
export const loadShareEntries = (): Entry[] =>
  loadFixture("demo-share-chain.har.json");

export const loadShareSteps = (): Step[] =>
  toSteps(loadShareEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after a room could be renamed: sign in -> create clock -> create room
 * -> rename the room -> add clock to room. The rename is a Next.js Server Action, not a JSON call.
 */
export const loadActionEntries = (): Entry[] =>
  loadFixture("demo-action-chain.har.json");

export const loadActionSteps = (): Step[] =>
  toSteps(loadActionEntries(), [DEMO_ORIGIN]);

export const sendsApiKey = (step: Step): boolean =>
  step.headers.some(({ name }) => name.toLowerCase() === "x-api-key");

/** Only the calls made with the key, as if recording had started after the key was created. */
export const loadKeyOnlySteps = (): Step[] =>
  loadApiKeySteps().filter(sendsApiKey);

const pathOf = (step: Step): string => new URL(step.url).pathname;

export const isSignIn = (step: Step): boolean =>
  step.method === "POST" && pathOf(step) === "/api/auth/sign-in/email";

export const isKeyCreate = (step: Step): boolean =>
  step.method === "POST" && pathOf(step) === "/api/auth/api-key/create";

/** The three writes of the demo/ recording, without the sign-in and the list refreshes. */
export const isDemoWrite = (step: Step): boolean =>
  step.method === "POST" && !pathOf(step).startsWith("/api/auth/");

export const loadDemoWriteSteps = (): Step[] =>
  loadDemoSteps().filter(isDemoWrite);

/** The recording with the CSRF token as if it had started after the sign-in: the token call is in it, the sign-in is not. */
export const loadCsrfSessionSteps = (): Step[] =>
  loadCsrfSteps().filter((step) => !isSignIn(step));

/** The three writes of the recording with the CSRF token, without the sign-in, the token call and the list refreshes. */
export const loadCsrfWriteSteps = (): Step[] =>
  loadCsrfSteps().filter(isDemoWrite);

/** The values of the headers of a step with this name, which is given in small letters. */
export const headerValues = (step: Step, wanted: string): string[] =>
  step.headers
    .filter(({ name }) => name.toLowerCase() === wanted)
    .map(({ value }) => value);

/** The call that gets the CSRF token, and the token that the recording with it holds. */
export const isTokenCall = (step: Step): boolean =>
  step.method === "GET" && pathOf(step) === "/api/csrf";
export const recordedToken = (): string =>
  stringOf(
    get(
      parse(
        String(
          there(loadCsrfSteps().find(isTokenCall), "the token call")
            .responseBody
        )
      ),
      "data",
      "csrfToken"
    ),
    "the token"
  );

/** The API key that the recording with one holds. */
export const recordedKey = (): string =>
  stringOf(
    get(
      parse(
        String(
          there(
            loadApiKeySteps().find(isKeyCreate),
            "the call that creates the key"
          ).responseBody
        )
      ),
      "key"
    ),
    "the key"
  );

/** The three writes only, without the page's list refreshes. */
export const loadWriteSteps = (): Step[] =>
  loadSteps().filter((step) => step.method === "POST");

export const responseId = (step: Step): string =>
  stringOf(
    get(parse(String(step.responseBody)), "data", "id"),
    "the id in the response"
  );

interface HandStep {
  method?: string;
  url: string;
  body?: unknown;
  response?: unknown;
  headers?: NamedValue[];
}

/** A minimal step for hand-built cases. It sets no cookie, is not left out and has its answer. */
export const makeStep = ({
  method = "GET",
  url,
  body = null,
  response = null,
  headers = [],
}: HandStep): Step => ({
  method,
  url,
  headers,
  body: body === null ? null : JSON.stringify(body),
  status: 200,
  responseBody: response === null ? null : JSON.stringify(response),
  bodyLost: false,
  setCookies: [],
  leftOut: null,
});

const asHeaders = (headers: Record<string, string>): NamedValue[] =>
  Object.entries(headers).map(([name, value]) => ({ name, value }));

interface HandEntry {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  type?: string;
  status?: number;
  response?: unknown;
  responseHeaders?: Record<string, string>;
  second?: number;
  resourceType?: string;
  mimeType?: string;
  text?: string | undefined;
  encoding?: string;
  size?: number;
}

const asText = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/** A HAR entry as Chrome delivers it, for hand-built cases. `body` and `response` are JSON values, or text that is used as it is. */
export const harEntry = ({
  method = "GET",
  url,
  headers = {},
  body,
  type = "application/json",
  status = 200,
  response = {},
  responseHeaders = {},
  second = 0,
  resourceType = "fetch",
  ...content
}: HandEntry): Entry => ({
  _resourceType: resourceType,
  startedDateTime: new Date(
    Date.UTC(2026, 11, 14, 18, 0, second)
  ).toISOString(),
  time: 5,
  request: {
    method,
    url,
    headers: asHeaders({
      ...(body === undefined ? {} : { "Content-Type": type }),
      ...headers,
    }),
    ...(body === undefined
      ? {}
      : { postData: { mimeType: type, text: asText(body) } }),
  },
  response: {
    status,
    headers: asHeaders(responseHeaders),
    content: {
      mimeType: "application/json",
      text: asText(response),
      ...content,
    },
  },
});

/** An unsigned JWT with these claims. */
export const jwt = (claims: unknown): string =>
  `${[{ alg: "none", typ: "JWT" }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".")}.c2lnbmF0dXJl`;

/** The steps with this value in their Authorization header. */
export const withToken = (steps: Step[], value: string): Step[] =>
  steps.map((step) => ({
    ...step,
    headers: step.headers.map((header) =>
      /^authorization$/iu.test(header.name) ? { ...header, value } : header
    ),
  }));
/** What harEntry() takes next to the address. */
export type EntryMore = Omit<Parameters<typeof harEntry>[0], "url">;

// An entry as Chrome hands it to the listener, with every field of HAR 1.2: it gives its answer only through getContent.
export const fromChrome = ({
  _resourceType,
  startedDateTime = "",
  time = 0,
  request,
  response,
}: Entry): Finished => {
  const { mimeType = "", text } = response?.content ?? {};
  return {
    _resourceType: _resourceType === "document" ? "document" : "xhr",
    startedDateTime,
    time,
    request: {
      method: request.method,
      url: request.url,
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: request.headers ?? [],
      queryString: [],
      headersSize: -1,
      bodySize: -1,
      ...(request.postData
        ? {
            postData: {
              mimeType: request.postData.mimeType ?? "",
              text: request.postData.text ?? "",
            },
          }
        : {}),
    },
    response: {
      status: response?.status ?? 200,
      statusText: "",
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: response?.headers ?? [],
      content: { size: 0, mimeType },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    getContent: (give) => {
      give(text ?? null, "");
    },
  };
};
