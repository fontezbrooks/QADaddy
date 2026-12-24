import { getAuth } from "../../../lib/auth";
import { takeFormToken } from "../../../lib/form-token";

const SEE_OTHER = 303;
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;

const textOf = (value: FormDataEntryValue | null): string =>
  typeof value === "string" ? value : "";

// An answer that the browser shows as a page. The words are fixed: nothing the form sent is written back.
const page = (status: number, message: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><title>Sign in</title><main><h1>Sign in</h1><p>${message}</p><p><a href="/form-sign-in">Try again</a></p></main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );

/**
 * Takes the form of /form-sign-in: 303 to / with the session cookie, 401 for a wrong email or password, and 403 when the hidden
 * token is missing, used or too old.
 */
export const POST = async (request: Request): Promise<Response> => {
  const form = await request.formData();
  if (!takeFormToken(textOf(form.get("form_token")))) {
    return page(FORBIDDEN, "This form is too old. Load the page again.");
  }
  try {
    const { headers } = await getAuth().api.signInEmail({
      body: {
        email: textOf(form.get("email")),
        password: textOf(form.get("password")),
      },
      headers: request.headers,
      returnHeaders: true,
    });
    const answer = new Headers({ Location: "/", "Cache-Control": "no-store" });
    for (const line of headers.getSetCookie()) {
      answer.append("Set-Cookie", line);
    }
    return new Response(null, { status: SEE_OTHER, headers: answer });
  } catch (error) {
    // Better Auth's error is told by its status code: in the build, `instanceof APIError` does not match it.
    if (
      (error as { statusCode?: unknown } | null)?.statusCode === UNAUTHORIZED
    ) {
      return page(UNAUTHORIZED, "Wrong email or password.");
    }
    throw error;
  }
};
