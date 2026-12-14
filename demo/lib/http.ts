// Shared plumbing for the JSON route handlers: session check, CSRF token check, JSON bodies and the response envelope.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getAuth } from './auth';
import { HttpError, type JsonObject } from './validation';

const MAX_BODY_BYTES = 100_000;
const CSRF_HEADER = 'X-CSRF-Token';
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

type Params = Record<string, string>;

interface RouteInput {
  /** The signed-in user. Every query must be limited to this id. */
  userId: string;
  /** The token this session must send in X-CSRF-Token on every write. */
  csrfToken: string;
  params: Params;
  request: Request;
}

type RouteResult = [status: number, data: unknown];
type RouteHandler = (input: RouteInput) => RouteResult | Promise<RouteResult>;

function json(status: number, payload: unknown): Response {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function readJsonBody(request: Request): Promise<JsonObject> {
  const tooLarge = new HttpError(413, `Request body is larger than ${MAX_BODY_BYTES} bytes`);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) throw tooLarge;
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw tooLarge;

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return body as JsonObject;
}

/**
 * The CSRF token of one session: an HMAC of the session's own token under the server secret.
 * Nothing is stored. It lasts as long as the session, and a new sign-in gets a new one.
 */
async function csrfTokenFor(sessionToken: string): Promise<string> {
  const { secret } = await getAuth().$context;
  return createHmac('sha256', secret).update(`csrf:${sessionToken}`).digest('hex');
}

/** Compares in constant time, so a wrong token does not show how much of it was right. */
function isSameToken(given: string | null, expected: string): boolean {
  const [a, b] = [Buffer.from(given ?? ''), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Wraps a handler as a Next.js route: 401 without a session, 403 for a write without the
 * session's CSRF token, `{ data }` on success, `{ error }` for an HttpError, and a logged 500
 * for anything else. CSRF_CHECK=off turns the token check off, for the replay of a recording
 * made before the site asked for the token.
 */
export function route(handler: RouteHandler) {
  return async (request: Request, context: { params: Promise<Params> }): Promise<Response> => {
    try {
      const session = await getAuth().api.getSession({ headers: request.headers });
      if (!session) throw new HttpError(401, 'Not signed in. Sign in at /sign-in, or send the session cookie.');
      const csrfToken = await csrfTokenFor(session.session.token);
      const mustCheck = !SAFE_METHODS.includes(request.method) && process.env.CSRF_CHECK !== 'off';
      if (mustCheck && !isSameToken(request.headers.get(CSRF_HEADER), csrfToken)) {
        throw new HttpError(403, `Send this session's CSRF token in the ${CSRF_HEADER} header. GET /api/csrf returns it.`);
      }
      const [status, data] = await handler({ userId: session.user.id, csrfToken, params: await context.params, request });
      return json(status, { data });
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      console.error(`${request.method} ${new URL(request.url).pathname} failed:`, error);
      return json(500, { error: 'Internal server error' });
    }
  };
}
