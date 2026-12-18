// Better Auth's own endpoints: /api/auth/sign-up/email, /sign-in/email, /sign-out, /get-session.

import { getAuth } from "../../../../lib/auth";

const handler = (request: Request): Promise<Response> =>
  getAuth().handler(request);

export { handler as GET, handler as POST };
