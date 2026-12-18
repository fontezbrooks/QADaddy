// Shared plumbing for the JSON route handlers: API key or session check, CSRF token check, JSON bodies and the response envelope.

import { createHmac, timingSafeEqual } from "node:crypto";

import { getAuth } from "./auth";
import { HttpError } from "./validation";
import type { JsonObject } from "./validation";

const MAX_BODY_BYTES = 100_000;
const CSRF_HEADER = "X-CSRF-Token";
const API_KEY_HEADER = "X-Api-Key";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const UNAUTHORIZED = 401;

type Params = Record<string, string>;

const notSignedIn = () =>
  new HttpError(
    UNAUTHORIZED,
    `Not signed in. Sign in at /sign-in, or send the session cookie or an API key in ${API_KEY_HEADER}.`
  );

interface RouteInput {
  /** The signed-in user, or the owner of the API key. Every query must be limited to this id. */
  userId: string;
  /** The token this session must send in X-CSRF-Token on every write. Null for a request with an API key. */
  csrfToken: string | null;
  params: Params;
  request: Request;
}

/** `setCookies` are Set-Cookie lines for the response. Only the token call sends any, and only when it replaces the session. */
type RouteResult = [status: number, data: unknown, setCookies?: string[]];
type RouteHandler = (input: RouteInput) => RouteResult | Promise<RouteResult>;

const json = (
  status: number,
  payload: unknown,
  setCookies: string[] = []
): Response => {
  const headers = new Headers({ "Cache-Control": "no-store" });
  for (const line of setCookies) {
    headers.append("Set-Cookie", line);
  }
  return Response.json(payload, { status, headers });
};

export const readJsonBody = async (request: Request): Promise<JsonObject> => {
  const tooLarge = new HttpError(
    413,
    `Request body is larger than ${MAX_BODY_BYTES} bytes`
  );
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    throw tooLarge;
  }
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw tooLarge;
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return body as JsonObject;
};

/**
 * The CSRF token of one session: an HMAC of the session's own token under the server secret.
 * Nothing is stored. It lasts as long as the session, and a new sign-in gets a new one.
 */
const csrfTokenFor = async (sessionToken: string): Promise<string> => {
  const { secret } = await getAuth().$context;
  return createHmac("sha256", secret)
    .update(`csrf:${sessionToken}`)
    .digest("hex");
};

/** True when AUTH_ROTATE_SESSION=on: a setting for tests, off by default. GET /api/csrf then answers with a new session. */
export const isRotatingSessions = (): boolean =>
  process.env.AUTH_ROTATE_SESSION === "on";

/**
 * Replaces the session a request came with: the Set-Cookie lines of the new one, and its CSRF token.
 * The old session is deleted, so its cookie and its token are refused from then on. That includes a
 * request made at the same moment with the same cookie: when it arrives second, it is not signed in.
 */
export const replaceSession = async (
  request: Request
): Promise<{ csrfToken: string; setCookies: string[] }> => {
  const rotated = await getAuth()
    .api.rotateSession({ headers: request.headers, returnHeaders: true })
    .catch((error: unknown) => {
      // Better Auth's error is told by its status code: in the build, `instanceof APIError` does not match it.
      throw (error as { statusCode?: unknown } | null)?.statusCode ===
        UNAUTHORIZED
        ? notSignedIn()
        : error;
    });
  return {
    csrfToken: await csrfTokenFor(rotated.response.token),
    setCookies: rotated.headers.getSetCookie(),
  };
};

/** Compares in constant time, so a wrong token does not show how much of it was right. */
const isSameToken = (given: string | null, expected: string): boolean => {
  const [a, b] = [Buffer.from(given ?? ""), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Who a request is from. A request that sends X-Api-Key is decided by the key alone: its owner when
 * the key is good, 401 when it is not, and the cookie next to it is never looked at. A page on
 * another site can make a browser send the cookie, but it cannot send a key it does not have, and
 * with a key of its own it only reaches its own data. So a key needs no CSRF token.
 * Without the header it is the session cookie, and a write must send that session's CSRF token.
 */
const identify = async (
  request: Request
): Promise<Pick<RouteInput, "userId" | "csrfToken">> => {
  const key = request.headers.get(API_KEY_HEADER);
  if (key !== null) {
    const { valid, key: found } = await getAuth().api.verifyApiKey({
      body: { key },
    });
    if (!valid || !found) {
      throw new HttpError(
        UNAUTHORIZED,
        `The API key in ${API_KEY_HEADER} is unknown or revoked.`
      );
    }
    return { userId: found.referenceId, csrfToken: null };
  }
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) {
    throw notSignedIn();
  }
  const csrfToken = await csrfTokenFor(session.session.token);
  if (
    !SAFE_METHODS.has(request.method) &&
    !isSameToken(request.headers.get(CSRF_HEADER), csrfToken)
  ) {
    throw new HttpError(
      403,
      `Send this session's CSRF token in the ${CSRF_HEADER} header. GET /api/csrf returns it.`
    );
  }
  return { userId: session.user.id, csrfToken };
};

/**
 * Wraps a handler as a Next.js route: 401 without a good API key or a session, 403 for a write
 * with the cookie and without the session's CSRF token, `{ data }` on success, `{ error }` for an
 * HttpError, and a logged 500 for anything else.
 */
export const route = (handler: RouteHandler) => {
  return async (
    request: Request,
    context: { params: Promise<Params> }
  ): Promise<Response> => {
    try {
      const [status, data, setCookies] = await handler({
        ...(await identify(request)),
        params: await context.params,
        request,
      });
      return json(status, { data }, setCookies);
    } catch (error) {
      if (error instanceof HttpError) {
        return json(error.status, { error: error.message });
      }
      console.error(
        `${request.method} ${new URL(request.url).pathname} failed:`,
        error
      );
      return json(500, { error: "Internal server error" });
    }
  };
};
