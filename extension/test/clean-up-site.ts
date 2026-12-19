// A small API for the tests of the clean-up. It makes records, gives and deletes them, and says which ones are left.

import { randomUUID } from "node:crypto";

import { isObject, parseJson } from "../lib/correlate.ts";
import { OLD } from "./clean-up-shared.ts";

/** What a test changes on the site. */
export interface Rules {
  /** The status for the calls that start like this, such as "GET /rooms/". They change nothing. */
  refuse?: Record<string, number>;
  /** The status for a new record. */
  created?: number;
  /** The ids of the new records, in place of random ones. */
  ids?: unknown[];
  /** A write needs the newest token of GET /csrf, and its cookie when `hasCookies`. */
  needsToken?: boolean;
  hasCookies?: boolean;
}
export interface SiteCall {
  method: string;
  /** The path without the query, as it was sent. */
  path: string;
  headers: Record<string, unknown>;
  text: string;
}
export interface SiteReply {
  status: number;
  body: unknown;
  cookie?: string;
}

const headerOf = ({ headers }: SiteCall, wanted: string): string =>
  String(
    Object.entries(headers).find(
      ([name]) => name.toLowerCase() === wanted
    )?.[1] ?? ""
  );

/** The same text for each way to escape a path: jq escapes more signs than JavaScript. */
const samePath = (path: string): string =>
  path
    .split("/")
    .map((part) => encodeURIComponent(decodeURIComponent(part)))
    .join("/");

/** A site with one old record. `calls` are the ones that it got, and `left` are the ids of its records. */
export const makeSite = (rules: Rules = {}) => {
  const ids = [...(rules.ids ?? [])];
  const records = new Map<string, { id: unknown; name: unknown }>([
    [`/rooms/${OLD}`, { id: OLD, name: "Board room" }],
  ]);
  const calls: string[] = [];
  const sent: SiteCall[] = [];
  let token = "";

  const isAllowed = (call: SiteCall): boolean =>
    !rules.needsToken ||
    call.method === "GET" ||
    (headerOf(call, "x-csrf-token") === token &&
      (!rules.hasCookies || headerOf(call, "cookie") === `sid=${token}`));

  const reply = (call: SiteCall): SiteReply => {
    const { method, path, text } = call;
    calls.push(`${method} ${path}`);
    sent.push(call);
    const refused = Object.entries(rules.refuse ?? {}).find(([start]) =>
      `${method} ${path}`.startsWith(start)
    );
    if (refused) {
      return { status: refused[1], body: { error: "the text of the server" } };
    }
    if (!isAllowed(call)) {
      return { status: 403, body: { error: "an old token" } };
    }
    if (path.startsWith("/csrf")) {
      token = `token-${randomUUID()}`;
      return {
        status: 200,
        body: { data: { csrfToken: token } },
        cookie: `sid=${token}; Path=/; HttpOnly`,
      };
    }
    if (method === "POST") {
      const id = ids.length > 0 ? ids.shift() : randomUUID();
      const fields = parseJson(text);
      const record = { id, name: isObject(fields) ? fields.name : undefined };
      records.set(`${path}/${encodeURIComponent(String(id))}`, record);
      return { status: rules.created ?? 201, body: { data: record } };
    }
    if (path === "/rooms") {
      return { status: 200, body: { data: [...records.values()] } };
    }
    const found = records.get(samePath(path));
    if (found === undefined) {
      return { status: 404, body: { error: "not found" } };
    }
    if (method === "DELETE") {
      records.delete(samePath(path));
    }
    return { status: 200, body: { data: found } };
  };
  return { reply, calls, sent, left: () => [...records.keys()] };
};
export type Site = ReturnType<typeof makeSite>;
