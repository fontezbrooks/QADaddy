import { route } from '../../../lib/http';

// The page reads the token here and sends it back in the X-CSRF-Token header of every write.
export const GET = route(({ csrfToken }) => [200, { csrfToken }]);
