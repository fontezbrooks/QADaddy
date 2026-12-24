// Pages whose sign-in form is not where it was recorded, with what finds it: the recorded page, the address the form had, and the
// names of the fields its POST sent. Each case names the token that the chosen form holds. Shared by the test of the rule and the tests
// of the helpers that each output runs. All values are made up.

import type { FoundForms } from "../lib/types.ts";

const NAMES = ["form_token", "email", "password"];

/** A form with a hidden token, an email and a password field. `action` is written into the tag as it is. */
const signIn = (action: string, token: string): string =>
  `<form method="post"${action}><input type="hidden" name="form_token" value="${token}"><input name="email"><input name="password" type="password"><button>Sign in</button></form>`;
/** A form to subscribe: a hidden token of the same name and an email, no password. */
const news = (action: string, token: string): string =>
  `<form method="post"${action}><input type="hidden" name="form_token" value="${token}"><input name="email"><button>Subscribe</button></form>`;

const found = (
  place: number,
  action: string,
  page = "/login",
  names = NAMES
): FoundForms => ({ page, forms: [{ place, action, names }] });

export interface FormCase {
  title: string;
  html: string;
  found: FoundForms;
  /** The token of the form that the recorded place gets. */
  token: string | undefined;
}

export const FORM_CASES: FormCase[] = [
  {
    title:
      "a form added before, with the same field names, is passed over by the address",
    html: `<p>Hi</p>${signIn(' action="/register"', "register")}${signIn(' action="/login"', "sign-in")}`,
    found: found(1, "/login"),
    token: "sign-in",
  },
  {
    title:
      "a form added before is passed over by the names when the address of the sign-in changed",
    html: `${news(' action="/news"', "news")}${signIn(' action="/login?next=%2F"', "sign-in")}`,
    found: found(1, "/login"),
    token: "sign-in",
  },
  {
    title:
      "a form added before is passed over by the names when the sign-in form lost its action",
    html: `${news(' action="/news"', "news")}${signIn("", "sign-in")}`,
    found: found(1, "/login", "/sign-in"),
    token: "sign-in",
  },
  {
    title:
      "a form without an action posts to its own page, and is found by that address",
    html: `${signIn(' action="/register"', "register")}${signIn("", "sign-in")}`,
    found: found(1, "/login"),
    token: "sign-in",
  },
  {
    title:
      "of two forms with the same names and the same address, the one at the recorded place is taken",
    html: `${signIn("", "first")}${signIn("", "second")}`,
    found: found(2, "/login"),
    token: "second",
  },
  {
    title:
      "of two forms with the same names, the one nearest the recorded place is taken, the later one on a tie",
    html: `${signIn(' action="/a"', "before")}${news(' action="/b"', "news")}${signIn(' action="/c"', "after")}`,
    found: found(2, "/login"),
    token: "after",
  },
  {
    title:
      "of forms with the same address, the one with all the names wins over a nearer one without",
    html: `${news(' action="/login"', "news")}${signIn(' action="/register"', "register")}${signIn(' action="/login"', "sign-in")}`,
    found: found(1, "/login"),
    token: "sign-in",
  },
  {
    title:
      "with no form of the address and none with all the names, the recorded place is taken",
    html: `${news(' action="/news"', "news")}${news(' action="/other"', "other")}`,
    found: found(2, "/login"),
    token: "other",
  },
  {
    title: "a page with one form reads it as before",
    html: signIn(' action="/login"', "sign-in"),
    found: found(1, "/login"),
    token: "sign-in",
  },
  {
    title:
      "an address written in full, with entities, spaces and a fragment, is the same address",
    html: `${signIn(' action="/x"', "register")}${signIn(' action=" https://other.test/login?a=1&amp;b=2#top "', "sign-in")}`,
    found: found(1, "/login?a=1&b=2"),
    token: "sign-in",
  },
  {
    title:
      "an address without its scheme, or with nothing after the host, keeps only the path",
    html: `${signIn(' action="/x"', "register")}${signIn(" action='//cdn.test'", "root")}${signIn(" action=//cdn.test/login", "sign-in")}`,
    found: found(1, "/login"),
    token: "sign-in",
  },
  {
    title: "a relative address is read from the folder of the page",
    html: `${signIn(' action="/login"', "register")}${signIn(' action="login"', "sign-in")}`,
    found: found(1, "/account/login", "/account/sign-in?x=1"),
    token: "sign-in",
  },
  {
    title: "an address of only a query goes onto the path of the page",
    html: `${signIn(' action="/login"', "register")}${signIn(' action="?step=2"', "sign-in")}`,
    found: found(1, "/account/sign-in?step=2", "/account/sign-in?x=1"),
    token: "sign-in",
  },
  {
    title:
      "an address with only a query after the host is the root with that query",
    html: `${signIn(' action="/login"', "register")}${signIn(' action="https://site.test?x=1"', "sign-in")}`,
    found: found(1, "/?x=1"),
    token: "sign-in",
  },
  {
    title: "an address of another scheme stays as it is written",
    html: `${signIn(' action="/login"', "register")}${signIn(' action="mailto:team@site.test"', "sign-in")}`,
    found: found(1, "mailto:team@site.test"),
    token: "sign-in",
  },
  {
    title: "without names, a form of another address is not chosen by them",
    html: `${news(' action="/news"', "news")}${signIn(' action="/other"', "sign-in")}`,
    found: found(1, "/login", "/login", []),
    token: "news",
  },
  {
    title:
      "a form recorded at place 2 is found when the form before it is gone, past the forms of the page",
    html: `<p>Hi</p>${signIn(' action="/login"', "sign-in")}`,
    found: found(2, "/login"),
    token: "sign-in",
  },
  {
    title:
      "a form recorded past the forms of the page is found by its names when its address changed",
    html: `${news(' action="/news"', "news")}${signIn(' action="/sign-in"', "sign-in")}`,
    found: found(4, "/login"),
    token: "sign-in",
  },
  {
    title:
      "without the secrets, the query of a live address is not compared, so a form of the bare path does not win over the sign-in",
    html: `${news(' action="/login"', "news")}${signIn(' action="/login?mode=sign-in"', "sign-in")}`,
    found: { ...found(2, "/login"), pathOnly: true },
    token: "sign-in",
  },
  {
    title:
      "without the secrets and without names, of the forms of the path, the one at the recorded place is taken",
    html: `${news(' action="/login"', "news")}${signIn(' action="/login?mode=sign-in"', "sign-in")}`,
    found: { ...found(2, "/login", "/login", []), pathOnly: true },
    token: "sign-in",
  },
  {
    title: "a recorded place past the forms of the page has no form",
    html: news(' action="/news"', "news"),
    found: found(3, "/login", "/login", ["password"]),
    token: undefined,
  },
];
