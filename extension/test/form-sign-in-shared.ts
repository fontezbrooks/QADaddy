// A recording of a sign-in form that the browser sends with a full page load, as Chrome's DevTools hands it over (the shape that was
// seen in Chrome for Testing 160 on the demo): the page with the form, its POST (303 with the session cookie), the page the redirect
// led to, and an API call that sends the cookie. With `token`, the page holds a hidden token that the form sends. All values are made up.

import type { Entry } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";

export const SITE = "https://forms.test";
export const PASSWORD = "made-up-pass-1";
export const TOKEN = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
export const SESSION = "made-up-session-9f8e7d6c";
const FORM_TYPE = "application/x-www-form-urlencoded";

// A form of the same page before the sign-in, with a token of its own under the same name: the sign-in form must not send this one.
export const REGISTER_TOKEN = "f0e1d2c3-b4a5-4968-8776-655443322110";

/** The HTML of the page with the form, after a form to register. `hidden` is written into the sign-in form as it is. */
export const formPage = (
  hidden: string,
  registerToken = REGISTER_TOKEN
): string =>
  `<!doctype html><html><body><form method="post" action="/register"><input type="hidden" name="form_token" value="${registerToken}"><input name="email" type="email"><button>Register</button></form><form method="post" action="/login">${hidden}<input name="email" type="email" value="sam@example.com"><input name="password" type="password"><button>Sign in</button></form></body></html>`;

export const TOKEN_INPUT = `<input type="hidden" name="form_token" value="${TOKEN}">`;

interface Options {
  token?: boolean;
  status?: number;
  site?: string;
  /** With rooms: the recording makes a room and reads it back, in place of listing the rooms. */
  rooms?: boolean;
}

export const ROOM = "11111111-2222-4333-8444-555555555555";

/** The body of the form as the browser sends it. */
export const formBody = ({ token = true }: Options = {}): string =>
  `${token ? `form_token=${TOKEN}&` : ""}email=sam%40example.com&password=${PASSWORD}`;

/** The entries of the recording, in the order Chrome hands them over. */
export const formRecording = (options: Options = {}): Entry[] => {
  const { token = true, status = 303, site = SITE, rooms = false } = options;
  const page = harEntry({
    url: `${site}/login`,
    resourceType: "document",
    response: formPage(token ? TOKEN_INPUT : ""),
    mimeType: "text/html",
    responseHeaders: { "Content-Type": "text/html; charset=utf-8" },
  });
  const post = harEntry({
    method: "POST",
    url: `${site}/login`,
    resourceType: "document",
    type: FORM_TYPE,
    body: formBody({ token }),
    status,
    second: 1,
    responseHeaders: {
      Location: "/",
      "Set-Cookie": `sid=${SESSION}; Path=/; HttpOnly; SameSite=Lax`,
    },
    mimeType: "x-unknown",
    text: "",
  });
  const landing = harEntry({
    url: `${site}/`,
    resourceType: "document",
    headers: { Cookie: `sid=${SESSION}` },
    response: "<!doctype html><p>Hello</p>",
    mimeType: "text/html",
    second: 2,
  });
  const cookie = { Cookie: `sid=${SESSION}` };
  const calls = rooms
    ? [
        harEntry({
          method: "POST",
          url: `${site}/api/rooms`,
          headers: cookie,
          body: { name: "Boardroom" },
          response: { id: ROOM },
          second: 3,
        }),
        harEntry({
          url: `${site}/api/rooms/${ROOM}`,
          headers: cookie,
          response: { id: ROOM, name: "Boardroom" },
          second: 4,
        }),
      ]
    : [
        harEntry({
          url: `${site}/api/rooms`,
          headers: cookie,
          response: { rooms: [] },
          second: 3,
        }),
      ];
  return [page, post, landing, ...calls];
};

// ---------- a site with such a form ----------

export const SECOND = { email: "kim@example.com", password: "made-up-pass-2" };

/** A request as the site reads it: `sid` is the session cookie it came with, `type` its Content-Type. */
export interface FormRequest {
  method: string;
  path: string;
  sid: string | undefined;
  type: string;
  body: string;
}
/** The answer: a text body, and the session cookie and the address of a redirect when there are. */
export interface FormAnswer {
  status: number;
  body: string;
  sid?: string;
  location?: string;
}

const json = (status: number, value: unknown): FormAnswer => ({
  status,
  body: JSON.stringify(value),
});
const FORM_TYPE_SENT = /^application\/x-www-form-urlencoded\b/u;
const ROOM_PATH = /^\/api\/rooms\/(?<id>[^/]+)$/u;

/**
 * A form that the site adds before the forms of the recorded page, with a hidden token of the same name that the sign-in refuses. With
 * "address" it has the fields of the sign-in form too, and only its address tells them apart. With "names" it has no password field, and
 * the sign-in form posts to another address than it did, so only the names of its fields tell them apart.
 */
export type Extra = "none" | "address" | "names";

const extraForm = (extra: Extra, value: string): string => {
  const password =
    extra === "address" ? '<input name="password" type="password">' : "";
  return extra === "none"
    ? ""
    : `<form method="post" action="/news"><input type="hidden" name="form_token" value="${value}"><input name="email" type="email">${password}<button>Join</button></form>`;
};

/** The page of the site: the recorded page, with the extra form before its forms, and the sign-in form moved for "names". */
const sitePage = (
  hidden: string,
  register: string,
  extra: Extra,
  news: string
): string => {
  const page = formPage(hidden, register).replace(
    "<body>",
    `<body>${extraForm(extra, news)}`
  );
  return extra === "names"
    ? page.replace('action="/login"', 'action="/login?next=%2F"')
    : page;
};

/**
 * The site of the recording: GET /login gives a page with a new token when `token` is on (each good once), POST /login takes the form
 * only form-encoded, with a token it gave out and a right password, and answers 303 to / with a new session. The rooms need a session and
 * belong to its user. `seen` notes each request. `extra` adds a form before the forms of the page.
 */
export const formSite = ({
  token = true,
  extra = "none",
}: { token?: boolean; extra?: Extra } = {}) => {
  const users = new Map([
    ["sam@example.com", PASSWORD],
    [SECOND.email, SECOND.password],
  ]);
  const tokens = new Set<string>();
  const sessions = new Map<string, string>();
  const rooms = new Map<string, string>();
  const seen: FormRequest[] = [];
  let count = 0;
  const madeUp = (what: string): string => {
    count += 1;
    return `${what}-${String(count).padStart(4, "0")}-made-up`;
  };

  const page = (): FormAnswer => {
    const fresh = madeUp("token");
    tokens.add(fresh);
    const hidden = token
      ? `<input type="hidden" name="form_token" value="${fresh}">`
      : "";
    return {
      status: 200,
      body: sitePage(
        hidden,
        madeUp("register"),
        extra,
        extra === "none" ? "" : madeUp("news")
      ),
    };
  };
  const signIn = ({ type, body }: FormRequest): FormAnswer => {
    if (!FORM_TYPE_SENT.test(type)) {
      return { status: 415, body: "<p>A form, please.</p>" };
    }
    const form = new URLSearchParams(body);
    if (token && !tokens.delete(form.get("form_token") ?? "")) {
      return { status: 403, body: "<p>This form is too old.</p>" };
    }
    const email = form.get("email") ?? "";
    if (users.get(email) !== form.get("password")) {
      return { status: 401, body: "<p>Wrong email or password.</p>" };
    }
    const fresh = madeUp("session");
    sessions.set(fresh, email);
    return { status: 303, body: "", sid: fresh, location: "/" };
  };
  const api = ({ method, path }: FormRequest, user: string): FormAnswer => {
    if (path === "/api/rooms") {
      if (method === "GET") {
        return json(200, { rooms: [] });
      }
      const id = `${ROOM.slice(0, -4)}${madeUp("room").slice(5, 9)}`;
      rooms.set(id, user);
      return json(200, { id });
    }
    const room = ROOM_PATH.exec(path)?.groups?.id ?? "";
    return rooms.get(room) === user
      ? json(200, { id: room, name: "Boardroom" })
      : json(404, { error: "No such room" });
  };

  const answer = (request: FormRequest): FormAnswer => {
    seen.push(request);
    const route = `${request.method} ${request.path}`;
    if (route === "GET /login") {
      return page();
    }
    if (route === "POST /login") {
      return signIn(request);
    }
    if (route === "GET /") {
      return { status: 200, body: "<p>Hello</p>" };
    }
    const user = sessions.get(request.sid ?? "");
    return user === undefined
      ? json(401, { error: "Not signed in" })
      : api(request, user);
  };
  return { answer, seen };
};

/** The form bodies that reached the site, each as its fields. */
export const formsSent = (seen: FormRequest[]): URLSearchParams[] =>
  seen
    .filter(({ method, path }) => method === "POST" && path === "/login")
    .map(({ body }) => new URLSearchParams(body));
