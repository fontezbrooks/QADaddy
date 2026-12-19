// What the tests of the load test share: a recording with a sign-in, a token, ids in each kind of place and a clean-up, and a site that
// knows its users apart.

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { text as textOf } from "node:stream/consumers";

import { generateK6 } from "../lib/k6.ts";
import { chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { ASSET, ROOM, TOKEN } from "./clean-up-shared.ts";
import { closeServer, listening, portOf } from "./helpers.ts";
import { call, typedOf, typing } from "./unique-shared.ts";

export const PASSWORD = "marker-password-123456";
export const MAIL = "load@example.com";
const FORM = "application/x-www-form-urlencoded";
const withToken = (more = {}) => ({
  headers: { "X-CSRF-Token": TOKEN, Cookie: "sid=marker-2" },
  ...more,
});

/** Sign in, take a token, which gives a new cookie too, make a room and an asset, use both, and delete both with the steps 7 and 8. */
export const SHOP: Entry[] = [
  call(1, "POST", "/sign-in", {
    body: { email: MAIL, password: PASSWORD },
    response: { user: { name: "Load" } },
    responseHeaders: { "Set-Cookie": "sid=marker-1; Path=/; HttpOnly" },
  }),
  call(2, "GET", "/csrf", {
    headers: { Cookie: "sid=marker-1" },
    response: { data: { csrfToken: TOKEN } },
    responseHeaders: { "Set-Cookie": "sid=marker-2; Path=/; HttpOnly" },
  }),
  call(3, "POST", "/rooms", {
    ...withToken({ body: { name: "Board room" } }),
    status: 201,
    response: { data: { id: ROOM, name: "Board room" } },
  }),
  call(4, "POST", "/assets", {
    ...withToken({ body: `name=Clock&roomId=${ROOM}`, type: FORM }),
    status: 201,
    response: { data: { id: ASSET } },
  }),
  call(5, "GET", `/rooms/${ROOM}?asset=${ASSET}`, {
    headers: { Cookie: "sid=marker-2" },
    response: { data: { id: ROOM } },
  }),
  call(6, "PATCH", `/rooms/${ROOM}`, {
    ...withToken({ body: { assetIds: [ASSET] } }),
    response: { data: { id: ROOM } },
  }),
  call(7, "DELETE", `/assets/${ASSET}`, withToken()),
  call(8, "DELETE", `/rooms/${ROOM}`, withToken()),
];
export const CLEAN_UP = [7, 8];
export const SECRETS = { QADADDY_PASSWORD: PASSWORD };

interface Options {
  redact?: boolean | undefined;
  cleanUp?: number[];
  ticked?: string[];
}
/** The load test of these calls. `cleanUp` are the numbers of the marked steps, and `ticked` the typed values that get an ending. */
export const loadScript = (
  entries: Entry[],
  { redact, cleanUp = [], ticked = [] }: Options = {}
): string => {
  const { steps, activeLinks } = chainOf({
    entries,
    origins: [],
    untickedLinks: [],
  });
  return generateK6(steps, activeLinks, {
    ...(redact === undefined ? {} : { redact }),
    typed: typedOf(entries, typing(...ticked), ticked),
    cleanUp: cleanUp.map((number) => number - 1),
  });
};

// ---------- a site on this computer ----------

export interface SiteCall {
  method: string;
  path: string;
  query: string;
  headers: IncomingHttpHeaders;
  text: string;
}
export interface SiteReply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const open: Server[] = [];
/** Answers each call on this computer with `reply`, and gives the address. */
export const serve = async (
  reply: (call: SiteCall) => SiteReply | Promise<SiteReply>
): Promise<string> => {
  const server = createServer(async (request, response) => {
    const text = await textOf(request);
    const { method = "", headers } = request;
    const { pathname, search } = new URL(request.url ?? "", "http://site");
    const answered = await reply({
      method,
      path: pathname,
      query: search,
      headers,
      text,
    });
    response
      .writeHead(answered.status, answered.headers)
      .end(JSON.stringify(answered.body ?? {}));
  });
  await listening(server);
  open.push(server);
  return `http://127.0.0.1:${portOf(server)}`;
};
export const stopSites = async (): Promise<void> => {
  for (const server of open.splice(0)) {
    await closeServer(server);
  }
};

const SID = /\bsid=(?<sid>[^;]+)/u;
interface Session {
  user: string;
  token: string;
}
/**
 * A site for SHOP. A sign-in starts a new user with a cookie, and a token gives that user another one, after which the first is worth
 * nothing. `foreign` are the calls that named a record of another user. `refuse` gives the status for calls that start like this.
 */
export const makeShop = (refuse: Record<string, number> = {}) => {
  const sessions = new Map<string, Session>();
  const records = new Map<string, string>();
  const calls: (SiteCall & { user: string })[] = [];
  const foreign: string[] = [];

  const newCookie = (session: Session): Record<string, string> => {
    const sid = randomUUID();
    sessions.set(sid, session);
    return { "Set-Cookie": `sid=${sid}; Path=/; HttpOnly` };
  };
  const reply = (one: SiteCall): SiteReply => {
    const { method, path, query, headers, text } = one;
    const sid = SID.exec(headers.cookie ?? "")?.groups?.sid ?? "";
    const session = sessions.get(sid);
    const user = session?.user ?? randomUUID();
    calls.push({ ...one, user });
    const refused = Object.entries(refuse).find(([start]) =>
      `${method} ${path}`.startsWith(start)
    );
    if (refused) {
      return { status: refused[1], body: { error: `no ${TOKEN}` } };
    }
    if (path === "/sign-in") {
      return { status: 200, headers: newCookie({ user, token: "" }) };
    }
    if (session === undefined) {
      return { status: 401 };
    }
    if (path === "/csrf") {
      sessions.delete(sid);
      const token = `token-${randomUUID()}`;
      return {
        status: 200,
        body: { data: { csrfToken: token } },
        headers: newCookie({ user, token }),
      };
    }
    if (method !== "GET" && headers["x-csrf-token"] !== session.token) {
      return { status: 403 };
    }
    const named = [...records].filter(([id]) =>
      `${path}${query}${text}`.includes(id)
    );
    if (named.some(([, owner]) => owner !== user)) {
      foreign.push(`${method} ${path}`);
    }
    if (method === "POST") {
      const id = randomUUID();
      records.set(id, user);
      return { status: 201, body: { data: { id } } };
    }
    const id = path.split("/").at(-1) ?? "";
    if (!records.has(id)) {
      return { status: 404 };
    }
    if (method === "DELETE") {
      records.delete(id);
    }
    return { status: 200, body: { data: { id } } };
  };
  return { reply, calls, foreign, left: () => [...records.keys()] };
};
