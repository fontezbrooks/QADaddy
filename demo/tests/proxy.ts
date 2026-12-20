// Small servers for the spec files: one that answers as a test says, and one that stands before the demo site and
// changes its answers.

import { once } from "node:events";
import { readdirSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import path from "node:path";

import {
  get,
  parse,
  portOf,
  stringOf,
  there,
  listening,
  closeServer,
  fieldOf,
} from "../../extension/test/helpers.ts";
import { itemOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import type { Site } from "./site.ts";

/** A call that a server got. */
export interface Call {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}
/** A small server with the calls it got so far. */
export interface Listening extends Site {
  received: Call[];
}
/** One that stands before the demo site. `answers` are the texts and the cookies it gave. */
export interface Proxy extends Listening {
  answers: string[];
}

/** All of a request or an answer. */
const bodyOf = async (message: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of message) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

/** Starts a server for `handle(call, response)` and returns its address, the calls it got, and `stop`. */
export const listen = async (
  handle: (call: Call, response: ServerResponse) => void
): Promise<Listening> => {
  const received: Call[] = [];
  const server = createServer(async (request, response) => {
    const sent = await bodyOf(request);
    const body = sent.toString();
    const call = {
      method: there(request.method, "a method"),
      url: there(request.url, "an address"),
      headers: request.headers,
      body,
    };
    received.push(call);
    handle(call, response);
  });
  await listening(server);
  const stop = () => closeServer(server);
  return { base: `http://127.0.0.1:${portOf(server)}`, received, stop };
};

/**
 * A proxy in front of `site` that passes each JSON answer through `change(call, json)`, each page through `changePage`, and a script as it is. `answers` are the JSON
 * texts and the cookies it gave. A call that `takes` answers itself (it returns true) does not reach the site.
 */
export const changedSite = async (
  site: Pick<Site, "base">,
  change: (call: Call, json: unknown) => unknown,
  takes: (call: Call, response: ServerResponse) => boolean = () => false,
  changePage: (page: string) => string = (page) => page
): Promise<Proxy> => {
  const { hostname, port, host } = new URL(site.base);
  const answers: string[] = [];
  const proxy = await listen((call, response) => {
    if (takes(call, response)) {
      return;
    }
    // The site trusts its own address only.
    const headers = {
      ...call.headers,
      host,
      "accept-encoding": "identity",
      ...(call.headers.origin ? { origin: site.base } : {}),
    };
    const forwarded = httpRequest(
      { hostname, port, path: call.url, method: call.method, headers },
      async (answer) => {
        const given = await bodyOf(answer);
        const {
          "content-length": ignored,
          "transfer-encoding": alsoIgnored,
          ...kept
        } = answer.headers;
        const type = kept["content-type"] ?? "";
        const isJson = /json/u.test(type);
        const changed = isJson
          ? JSON.stringify(change(call, parse(given.toString())))
          : null;
        answers.push(
          ...(changed === null ? [] : [changed]),
          ...(kept["set-cookie"] ?? [])
        );
        response
          .writeHead(statusOf(answer), kept)
          .end(
            type.startsWith("text/html")
              ? changePage(given.toString())
              : (changed ?? given)
          );
      }
    );
    forwarded.end(call.body);
  });
  return { ...proxy, answers };
};

const statusOf = (answer: IncomingMessage): number =>
  there(answer.statusCode, "a status");
const isWrite = ({ method }: Call): boolean =>
  !["GET", "HEAD"].includes(method);
const ROOM = /^\/api\/rooms\/(?<room>[^/]+)/u;

/** Who makes a call: a session by its cookie, or a key. */
interface Who {
  cookie?: string | undefined;
  "x-api-key"?: string | string[] | undefined;
}
interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}
/** 'none' is the site as it is. */
export type Fault = "sign-in" | "token" | "read" | "write" | "none";

const whoIs = ({ cookie, "x-api-key": key }: IncomingHttpHeaders): Who =>
  key ? { "x-api-key": key } : { cookie };

/**
 * The demo site with one fault, for the refusal tests. The site itself has none of them: this proxy asks it again as
 * somebody who may do it, or answers in its place. `fault`:
 *   'sign-in'  a call without a session or a key may do all: it counts as one of the owner of the room, or of any user
 *   'token'    a write without its CSRF token is taken
 *   'read'     everybody can read a room when they know its id
 *   'write'    everybody can change a room when they know its id, with a token of their own and their own assets
 */
export const brokenSite = async (
  site: Pick<Site, "base">,
  fault: Fault
): Promise<Proxy> => {
  const { hostname, port, host } = new URL(site.base);
  // the cookie of a session -> its CSRF token
  const tokens = new Map<string | undefined, string>();
  // the id of a room -> { cookie, room }, or its key in place of the cookie
  const owners = new Map<string | undefined, { who: Who; room: Item }>();
  const given: string[] = [];
  // the cookie of the last session that was given out
  let session: string | null = null;

  const ask = async (
    call: Call,
    changed: OutgoingHttpHeaders = {}
  ): Promise<Answer> => {
    const { "content-length": ignored, ...headers }: OutgoingHttpHeaders = {
      ...call.headers,
      ...changed,
      host,
      "accept-encoding": "identity",
    };
    if (headers.origin) {
      headers.origin = site.base;
    }
    const forwarded = httpRequest({
      hostname,
      port,
      path: call.url,
      method: call.method,
      headers,
    });
    forwarded.end(call.body);
    const [first]: IncomingMessage[] = await once(forwarded, "response");
    const answer = there(first, "an answer");
    const body = await bodyOf(answer);
    return {
      status: statusOf(answer),
      headers: answer.headers,
      body: body.toString(),
    };
  };
  const readAs = async (who: Who, url: string): Promise<boolean> =>
    (await fieldOf(
      ask({ method: "GET", url, headers: { ...who }, body: "" }),
      "status"
    )) === 200;

  // `answer` says that a record of `owner` is not there for somebody else. With the fault to read or to write it is.
  const answerToOther = async (
    call: Call,
    answer: Answer,
    owner: { who: Who; room: Item }
  ): Promise<Answer> => {
    if (fault === "read" && !isWrite(call)) {
      return ask(call, { ...owner.who });
    }
    if (fault !== "write" || !isWrite(call)) {
      return answer;
    }
    if (!call.url.endsWith("/assets")) {
      return ask(call, {
        ...owner.who,
        "x-csrf-token": tokens.get(owner.who.cookie),
      });
    }
    const assetId = stringOf(
      get(parse(call.body), "assetId"),
      "the id of the asset"
    );
    if (!(await readAs(whoIs(call.headers), `/api/assets/${assetId}`))) {
      return answer;
    }
    return {
      status: 201,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: { ...owner.room, assetIds: [assetId] } }),
    };
  };

  const answerTo = async (call: Call): Promise<Answer> => {
    const { cookie, "x-api-key": key, "x-csrf-token": token } = call.headers;
    const isApi = !call.url.startsWith("/api/auth/");
    const [, id] = ROOM.exec(call.url) ?? [];
    const owner = owners.get(id);
    const isSignedOut = isApi && !cookie && !key;
    if (fault === "sign-in" && isSignedOut && session !== null) {
      const who = owner?.who ?? { cookie: session };
      return ask(call, {
        ...who,
        ...(tokens.has(who.cookie)
          ? { "x-csrf-token": tokens.get(who.cookie) }
          : {}),
      });
    }
    const lacksToken = isApi && isWrite(call) && !key && !token;
    if (fault === "token" && lacksToken && cookie) {
      return ask(call, { "x-csrf-token": tokens.get(cookie) });
    }

    const answer = await ask(call);
    const isForeign =
      answer.status === 404 &&
      JSON.stringify(owner?.who) !== JSON.stringify(whoIs(call.headers));
    return owner !== undefined && isForeign
      ? answerToOther(call, answer, owner)
      : answer;
  };

  const proxy = await listen(async (call, response) => {
    const answer = await answerTo(call);
    if (call.url === "/api/auth/sign-in/email" && answer.status === 200) {
      session = there(answer.headers["set-cookie"], "the cookie of the session")
        .map((line) => line.split(";")[0])
        .join("; ");
    }
    given.push(answer.body, ...(answer.headers["set-cookie"] ?? []));
    if (call.url === "/api/csrf" && answer.status === 200) {
      tokens.set(
        call.headers.cookie,
        stringOf(get(parse(answer.body), "data", "csrfToken"), "the CSRF token")
      );
    }
    if (call.url === "/api/rooms" && answer.status === 201) {
      const room = itemOf(get(parse(answer.body), "data"));
      owners.set(room.id, { who: whoIs(call.headers), room });
    }
    const {
      "content-length": ignored,
      "transfer-encoding": alsoIgnored,
      ...kept
    } = answer.headers;
    response.writeHead(answer.status, kept).end(answer.body);
  });
  return { ...proxy, answers: given };
};

/** The paths of all files in a folder and the folders in it. */
export const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
