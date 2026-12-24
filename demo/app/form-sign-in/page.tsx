import { connection } from "next/server";

import { issueFormToken } from "../../lib/form-token";

// A sign-in form as older sites have it: no JavaScript of its own, so the browser sends it with a full page load, and the
// answer is a redirect with the session cookie. QADaddy records this one call, and reads the hidden token from this page.
// The demo's own sign-in at /sign-in uses fetch and stays as it is.
export default async function FormSignInPage() {
  // Each visit gets its own token, so this page is never rendered ahead of time.
  await connection();
  const token = issueFormToken();
  return (
    <main className="narrow">
      <h1>Sign in with a form</h1>
      <p className="lede">The same account, sent as a classic HTML form.</p>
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
