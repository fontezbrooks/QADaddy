import { isRotatingSessions, replaceSession, route } from "../../../lib/http";
import { HttpError } from "../../../lib/validation";

// The page reads the token here and sends it back in the X-CSRF-Token header of every write.
// With AUTH_ROTATE_SESSION=on (a setting for tests) the answer is a new session: its cookie and its token.
// This is the one call where that is safe for the page, which takes the token and the cookie from the same response.
export const GET = route(async ({ csrfToken, request }) => {
  if (csrfToken === null) {
    throw new HttpError(
      400,
      "A request with an API key has no CSRF token and needs none."
    );
  }
  if (!isRotatingSessions()) {
    return [200, { csrfToken }];
  }
  const fresh = await replaceSession(request);
  return [200, { csrfToken: fresh.csrfToken }, fresh.setCookies];
});
