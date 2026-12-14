import { route } from '../../../lib/http';
import { HttpError } from '../../../lib/validation';

// The page reads the token here and sends it back in the X-CSRF-Token header of every write.
export const GET = route(({ csrfToken }) => {
  if (csrfToken === null) throw new HttpError(400, 'A request with an API key has no CSRF token and needs none.');
  return [200, { csrfToken }];
});
