// What the tests of the API share: a client that keeps its cookie and its CSRF token, and bodies to send.

import assert from "node:assert/strict";

import {
  get,
  parse,
  stringOf as textOf,
} from "../../extension/test/helpers.ts";

export const PASSWORD = "correct-horse-battery";

export const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** An answer of the site. `json` is null when its body is none. */
interface Answer {
  status: number;
  json: unknown;
  setCookie: string[];
}
/** Sends a call and gives the answer. `body` is sent as JSON, or as it is when it is text. */
export type Client = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>
) => Promise<Answer>;

export const errorOf = ({ json }: Answer): string =>
  textOf(get(json, "error"), "the error");

const parseJson = (text: string): unknown => {
  try {
    return parse(text);
  } catch {
    // Next.js answers 405 and unknown routes without a JSON body
    return null;
  }
};

export const request = async (
  base: string,
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string>
): Promise<Answer> => {
  const hasBody = body !== undefined;
  const response = await fetch(base + path, {
    method,
    // A browser sends Origin on every POST; Better Auth checks it.
    headers: {
      Origin: base,
      ...headers,
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(hasBody
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
  return {
    status: response.status,
    json: parseJson(await response.text()),
    setCookie: response.headers.getSetCookie(),
  };
};

/** Sends the session cookie, and the CSRF token when one is given. Without the token only reads work. */
export const makeClient = (
  base: string,
  cookie: string | null,
  csrfToken?: string
): Client => {
  const defaults: Record<string, string> = {
    ...(cookie ? { Cookie: cookie } : {}),
    ...(csrfToken === undefined ? {} : { "X-CSRF-Token": csrfToken }),
  };
  return (method, path, body, headers = defaults) =>
    request(base, method, path, body, headers);
};

export const fetchCsrfToken = async (
  base: string,
  cookie: string
): Promise<string> => {
  const { status, json } = await makeClient(base, cookie)("GET", "/api/csrf");
  assert.equal(status, 200, `no CSRF token: ${JSON.stringify(json)}`);
  return textOf(get(json, "data", "csrfToken"), "the CSRF token");
};

/** A client that can write: it sends the session's own CSRF token. */
export const clientFor = async (
  base: string,
  cookie: string
): Promise<Client> =>
  makeClient(base, cookie, await fetchCsrfToken(base, cookie));

/** Calls a Better Auth endpoint and returns the cookies it set as a Cookie header value. */
export const auth = async (
  base: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Answer & { cookie: string }> => {
  const result = await request(base, "POST", `/api/auth${path}`, body, headers);
  return {
    ...result,
    cookie: result.setCookie.map((line) => line.split(";")[0]).join("; "),
  };
};

export const signUp = async (base: string, email: string): Promise<string> => {
  const result = await auth(base, "/sign-up/email", {
    name: email.split("@")[0],
    email,
    password: PASSWORD,
  });
  assert.equal(
    result.status,
    200,
    `sign-up failed: ${JSON.stringify(result.json)}`
  );
  return result.cookie;
};

export const CLOCK = {
  type: "clock",
  name: "Lobby clock",
  timezone: "America/Chicago",
};
export const STREAM = {
  type: "ip_stream",
  name: "Door camera",
  url: "rtsp://10.0.0.5/stream1",
};
export const VIDEO = {
  type: "video",
  name: "Welcome loop",
  url: "https://example.com/welcome.mp4",
  durationSeconds: 90,
};
