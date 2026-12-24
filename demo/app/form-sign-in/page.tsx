import { randomUUID } from "node:crypto";

import { connection } from "next/server";

import { issueFormToken } from "../../lib/form-token";

interface FormSignInProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

// With ?extra-form=1, or on a server started with DEMO_EXTRA_FORM=1, the page has another form above the sign-in form, as a site adds
// one later: a newsletter form with a hidden token of the same name that the sign-in refuses. A script recorded without it, which loads
// /form-sign-in as recorded, must still send the token of the sign-in form.
const NewsletterForm = () => (
  <form method="get" action="/">
    <input type="hidden" name="form_token" value={randomUUID()} />
    <label>
      Newsletter email <input name="email" type="email" autoComplete="off" />
    </label>
    <button type="submit">Subscribe</button>
  </form>
);

// A sign-in form as older sites have it: no JavaScript of its own, so the browser sends it with a full page load, and the
// answer is a redirect with the session cookie. QADaddy records this one call, and reads the hidden token from this page.
// The demo's own sign-in at /sign-in uses fetch and stays as it is.
export default async function FormSignInPage({
  searchParams,
}: FormSignInProps) {
  // Each visit gets its own token, so this page is never rendered ahead of time.
  await connection();
  const token = issueFormToken();
  const params = await searchParams;
  const hasExtraForm =
    params["extra-form"] === "1" || process.env.DEMO_EXTRA_FORM === "1";
  return (
    <main className="narrow">
      <h1>Sign in with a form</h1>
      <p className="lede">The same account, sent as a classic HTML form.</p>
      {hasExtraForm ? <NewsletterForm /> : null}
      <form method="post" action="/form-sign-in/submit">
        <input type="hidden" name="form_token" value={token} />
        <label>
          Email{" "}
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue="demo@example.com"
          />
        </label>
        <label>
          Password{" "}
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete="current-password"
          />
        </label>
        <button type="submit">Sign in</button>
      </form>
      <p className="detail">
        Demo user: demo@example.com, password demo-password. Local test
        credentials.
      </p>
    </main>
  );
}
