// A small copy of the demo's API in memory, with two users, for the refusal tests. `faults` breaks it on purpose. Its
// request contexts are stand-ins for Playwright's: each has a cookie jar of its own.

import { get, stringOf, there, failureOf, parse } from "./helpers.ts";
import { withLoaded } from "./stand-in.ts";

/** The options a refusal test gives a call, as Playwright's request context takes them. */
interface CallOptions {
  method?: string;
  headers?: Record<string, string>;
  data?: unknown;
  maxRedirects?: number;
}
/** A call that reached the site. `by` is the number of its request context. */
export interface SiteCall {
  by: number;
  method: string;
  url: string;
  headers: Record<string, string>;
  data: unknown;
  cookies: Record<string, string | undefined>;
  options: CallOptions;
}
/** The answer of the site, or with `error` none: then the call fails, as when the site cannot be reached. */
export type SiteAnswer =
  | {
      status: number;
      body?: string;
      cookies?: Record<string, string>;
      location?: string | undefined;
      error?: undefined;
    }
  | {
      error: string;
      status?: undefined;
      body?: undefined;
      cookies?: undefined;
      location?: undefined;
    };
/** What the mini site reads of a call. */
type SiteRequest = Pick<
  SiteCall,
  "method" | "url" | "headers" | "cookies" | "data"
>;
/** A site: anything that answers calls. */
export interface Site {
  answerTo: (call: SiteCall) => SiteAnswer;
}
/** A call as it is noted: with the status that the test got, unless it failed. */
export type SentCall = SiteCall & { status?: number };
/** Who made a call: the user, and the session or the key it came with. */
interface Caller {
  user: string;
  session?: string | undefined;
  key?: string;
}
interface Faults {
  noSignIn?: boolean;
  noToken?: boolean;
  openRooms?: "read" | "write";
  openAssets?: boolean;
  openInvites?: boolean;
  once?: boolean;
  before?: (
    call: SiteRequest,
    who: string | undefined,
    about: { isWrite: boolean; path: string }
  ) => SiteAnswer | undefined;
}
interface Owned {
  id: string;
  owner: string;
  assetIds: string[];
}
interface Invite {
  id: string;
  roomId: string;
}
type Handle = (
  caller: Caller & { isWrite: boolean; body: unknown },
  match: RegExpExecArray
) => SiteAnswer;

export const FIRST = { email: "demo@example.com", password: "first-password" };
export const SECOND = {
  email: "second@example.com",
  password: "second-password",
};
const USERS = [FIRST, SECOND];

const json = (
  status: number,
  body: unknown,
  more: { cookies?: Record<string, string> } = {}
): SiteAnswer => ({ status, body: JSON.stringify(body), ...more });
const refuse = (status: number, error: string): SiteAnswer =>
  json(status, { error });

const tokenOf = (session: string | undefined): string =>
  `csrf-token-of-${session}`;

/**
 * The site. Faults: `noSignIn` (a call without a session counts as the first user's), `noToken` (the CSRF token is not
 * checked), `openRooms` ('read' or 'write': a room is open to everybody), `openAssets`, `openInvites` (the room of an invite is
 * not looked at), `once` (a token is good for one write), `before(call, who)` (an answer of its own, or undefined).
 */
export const miniSite = (faults: Faults = {}) => {
  const [sessions, keys, rooms, assets, invites] = [
    new Map<string, string>(),
    new Map<string, string>(),
    new Map<string, Owned>(),
    new Map<string, Owned>(),
    new Map<string, Invite>(),
  ];
  const used = new Set<string | undefined>();
  let count = 0;
  const newId = () =>
    `00000000-0000-4000-8000-${String((count += 1)).padStart(12, "0")}`;

  // { user, session } of a call, or null.
  const callerOf = ({ headers, cookies }: SiteRequest): Caller | null => {
    const key = headers["X-Api-Key"];
    if (key !== undefined) {
      return keys.has(key)
        ? { user: there(keys.get(key), "the owner of the key"), key }
        : null;
    }
    const session = cookies.sid;
    const user = session === undefined ? undefined : sessions.get(session);
    if (user) {
      return { user, session };
    }
    return faults.noSignIn ? { user: FIRST.email, key: "nobody" } : null;
  };

  const routes: [method: string, pattern: RegExp, handle: Handle][] = [
    [
      "GET",
      /^\/api\/auth\/api-key\/list$/u,
      ({ user }) =>
        json(200, {
          apiKeys: [...keys]
            .filter(([, owner]) => owner === user)
            .map(() => ({})),
          total: 1,
        }),
    ],
    [
      "POST",
      /^\/api\/auth\/api-key\/create$/u,
      ({ user }) => {
        const key = `key${newId()}`;
        keys.set(key, user);
        return json(200, { id: newId(), key });
      },
    ],
    [
      "GET",
      /^\/api\/csrf$/u,
      ({ session }) => json(200, { data: { csrfToken: tokenOf(session) } }),
    ],
    [
      "GET",
      /^\/api\/(?<kind>assets|rooms)$/u,
      ({ user }, [, kind]) =>
        json(200, {
          data: [...(kind === "rooms" ? rooms : assets).values()].filter(
            ({ owner }) => owner === user
          ),
        }),
    ],
    [
      "POST",
      /^\/api\/(?<kind>assets|rooms)$/u,
      ({ user }, [, kind]) => {
        const record = { id: newId(), owner: user, assetIds: [] };
        (kind === "rooms" ? rooms : assets).set(record.id, record);
        return json(201, { data: record });
      },
    ],
    [
      "*",
      /^\/api\/rooms\/(?<room>[^/]+)(?:\/(?<kind>assets|invites)(?:\/(?<id>[^/]+))?)?$/u,
      ({ user, isWrite, body }, [, matched, kind, id]) => {
        const roomId = there(matched, "the id of a room");
        const room = rooms.get(roomId);
        const isOpen = isWrite
          ? faults.openRooms === "write"
          : faults.openRooms !== undefined;
        if (!room || (room.owner !== user && !isOpen)) {
          return refuse(404, `Room not found: ${roomId}`);
        }
        if (kind === "assets" && isWrite) {
          const asset = assets.get(
            stringOf(get(body, "assetId"), "the id of an asset")
          );
          if (!asset || (asset.owner !== user && !faults.openAssets)) {
            return refuse(404, "Asset not found");
          }
          if (room.assetIds.includes(asset.id)) {
            return refuse(409, "The asset is in the room");
          }
          room.assetIds.push(asset.id);
          return json(201, { data: room });
        }
        if (kind === "invites" && id === undefined) {
          if (!isWrite) {
            return json(200, {
              data: [...invites.values()].filter(
                (invite) => invite.roomId === roomId
              ),
            });
          }
          const invite = { id: newId(), roomId };
          invites.set(invite.id, invite);
          return json(201, { data: invite });
        }
        if (kind === "invites") {
          const invite = invites.get(there(id, "the id of an invite"));
          if (!invite || (invite.roomId !== roomId && !faults.openInvites)) {
            return refuse(404, "Invite not found");
          }
          if (isWrite) {
            invites.delete(invite.id);
          }
          return json(200, { data: invite });
        }
        return json(200, { data: room });
      },
    ],
  ];

  const signIn = ({ data }: SiteRequest): SiteAnswer => {
    const user = USERS.find(
      ({ email, password }) =>
        email === get(data, "email") && password === get(data, "password")
    );
    if (!user) {
      return refuse(401, "Invalid email or password");
    }
    const session = `session${newId()}`;
    sessions.set(session, user.email);
    return json(
      200,
      { user: { email: user.email } },
      { cookies: { sid: session } }
    );
  };

  const answerTo = (call: SiteRequest): SiteAnswer => {
    const path = new URL(call.url).pathname;
    const isWrite = !["GET", "HEAD"].includes(call.method);
    if (path === "/api/auth/sign-in/email") {
      return signIn(call);
    }
    const caller = callerOf(call);
    const own = faults.before?.(call, caller?.user, { isWrite, path });
    if (own) {
      return own;
    }
    if (path === "/api/auth/get-session") {
      return json(200, caller && { user: caller.user });
    }
    if (!caller) {
      return refuse(401, "Not signed in");
    }
    const token = call.headers["X-CSRF-Token"];
    if (
      isWrite &&
      caller.session &&
      !path.startsWith("/api/auth/") &&
      !faults.noToken &&
      (token !== tokenOf(caller.session) || used.has(token))
    ) {
      return refuse(403, "Send the CSRF token");
    }
    if (faults.once && isWrite) {
      used.add(token);
    }
    for (const [method, pattern, handle] of routes) {
      const match =
        (method === "*" || method === call.method) && pattern.exec(path);
      if (match) {
        return handle({ ...caller, isWrite, body: call.data }, match);
      }
    }
    return refuse(404, "No such route");
  };

  return { answerTo, rooms, assets, invites };
};

const METHODS = ["get", "post", "put", "patch", "delete", "head"];

/** Playwright's `request.newContext` against `site`. Each call is noted in `sent`, with the number of its context as `by`. */
const contexts = (site: Site, sent: SentCall[]) => {
  let made = 0;
  return ({
    storageState,
    extraHTTPHeaders,
  }: {
    storageState?: { cookies: { name: string; value: string }[] };
    extraHTTPHeaders?: Record<string, string>;
  } = {}) => {
    if (extraHTTPHeaders === undefined || storageState === undefined) {
      throw new Error("a context that takes over the settings of the project");
    }
    const jar = new Map(
      storageState.cookies.map(({ name, value }) => [name, value])
    );
    made += 1;
    const by = made;
    const send =
      (method: string) =>
      async (url: string, options: CallOptions = {}) => {
        const inHeader = options.headers?.Cookie?.split("; ").map(
          (pair): [string, string | undefined] => {
            const [name, value] = pair.split("=");
            return [there(name, "the name of a cookie"), value];
          }
        );
        const call: SiteCall = {
          by,
          method: options.method ?? method,
          url,
          headers: options.headers ?? {},
          data: options.data,
          cookies: Object.fromEntries(inHeader ?? jar),
          options,
        };
        const given = await site.answerTo(call);
        if (given.error !== undefined) {
          sent.push(call);
          throw new Error(given.error);
        }
        for (const [name, value] of Object.entries(given.cookies ?? {})) {
          jar.set(name, value);
        }
        const isFollowed =
          given.status >= 300 &&
          given.status < 400 &&
          options.maxRedirects !== 0;
        const { status, body = "" } = isFollowed
          ? { status: 200, body: "<html>" }
          : given;
        sent.push({ ...call, status });
        return {
          status: () => status,
          ok: () => status >= 200 && status < 300,
          text: () => Promise.resolve(body),
          json: (): Promise<unknown> => Promise.resolve(body).then(parse),
          headers: () => (given.location ? { location: given.location } : {}),
          url: () => url,
        };
      };
    return Promise.resolve({
      ...Object.fromEntries(
        METHODS.map((name) => [name, send(name.toUpperCase())])
      ),
      fetch: send("GET"),
      storageState: () =>
        Promise.resolve({
          cookies: [...jar].map(([name, value]) => ({ name, value })),
          origins: [],
        }),
    });
  };
};

/**
 * Runs the refusal test in `text` against `site`. Returns what it sent, the problems it named (`soft`, and `error` when it
 * stopped) as one list `problems`, and the titles of its tests.
 */
export const runRefusals = (
  script: string,
  site: Site,
  { env = {} }: { env?: Record<string, string> } = {}
) => {
  const sent: SentCall[] = [];
  return withLoaded(script, env, async (noted) => {
    let error: unknown = null;
    for (const { body } of noted.tests) {
      error ??= await failureOf(
        body({
          playwright: { request: { newContext: contexts(site, sent) } },
        })
      );
    }
    return {
      sent,
      error,
      problems: [
        ...noted.soft,
        ...(error
          ? [stringOf(get(error, "message"), "the message of the error")]
          : []),
      ],
      steps: noted.titles,
      tests: noted.tests.map(({ title }) => title),
      skippedTests: noted.skippedTests,
    };
  });
};
