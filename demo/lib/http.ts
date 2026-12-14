// Shared plumbing for the JSON route handlers: session check, JSON bodies and the response envelope.
import { getAuth } from './auth';
import { HttpError, type JsonObject } from './validation';

const MAX_BODY_BYTES = 100_000;

type Params = Record<string, string>;

interface RouteInput {
  /** The signed-in user. Every query must be limited to this id. */
  userId: string;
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
 * Wraps a handler as a Next.js route: 401 without a session, `{ data }` on success,
 * `{ error }` for an HttpError, and a logged 500 for anything else.
 */
export function route(handler: RouteHandler) {
  return async (request: Request, context: { params: Promise<Params> }): Promise<Response> => {
    try {
      const session = await getAuth().api.getSession({ headers: request.headers });
      if (!session) throw new HttpError(401, 'Not signed in. Sign in at /sign-in, or send the session cookie.');
      const [status, data] = await handler({ userId: session.user.id, params: await context.params, request });
      return json(status, { data });
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      console.error(`${request.method} ${new URL(request.url).pathname} failed:`, error);
      return json(500, { error: 'Internal server error' });
    }
  };
}
