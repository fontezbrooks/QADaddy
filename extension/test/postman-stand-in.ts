// A stand-in for the runners of Postman and Bruno, so that a collection can run with nothing installed. It does what Newman 6.2.3 and the
// command line tool of Bruno 4.4.0 were seen to do, with their differences:
// - Postman sends a request also when its first script throws, and runs the tests also when no answer came.
// - Bruno does neither. It forgets setNextRequest() of a skipped request, writes collection variables into its files, and puts its own cookies
//   in the place of a Cookie header.

import { randomUUID } from "node:crypto";
import vm from "node:vm";

import { get, listOf, parse, stringOf } from "./helpers.ts";

export type Tool = "postman" | "bruno";
export const TOOLS = ["postman", "bruno"] as const;

export interface PostmanCall {
  /** The name of the request in the collection. */
  name: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}
/** `body` is sent as JSON, or as it is when it is text. */
export interface PostmanReply {
  status: number;
  body: unknown;
  cookie?: string | undefined;
}
export interface PlayedCollection {
  sent: PostmanCall[];
  /** Each check with what it said when it failed, and each script that threw. */
  failures: string[];
  passed: string[];
  said: string[];
  /** What the tool wrote into the collection. */
  written: Record<string, string>;
  isPassed: boolean;
}

const PASSES = 19;
const RUNAWAY = 100;
const DYNAMIC = "a-dynamic-value";
/** The names that Bruno allows. */
const VARIABLE = /^[\w.-]+$/u;
const LEAK = "the-environment-of-the-computer";

const until = (text: string, change: (text: string) => string): string => {
  let now = text;
  for (let pass = 0; pass < PASSES; pass += 1) {
    const next = change(now);
    if (next === now) {
      break;
    }
    now = next;
  }
  return now;
};

type Values = Map<string, string>;
const postmanText = (text: string, values: Values): string =>
  until(text, (now) =>
    now.replaceAll(
      /\{\{(?<name>[^{}]*?)\}\}/gu,
      (whole, name: string) =>
        values.get(name) ?? (name.startsWith("$") ? DYNAMIC : whole)
    )
  );
const brunoText = (text: string, values: Values): string =>
  until(text.replaceAll(/\{\{\$\w+\}\}/gu, DYNAMIC), (now) =>
    now.replaceAll(
      /\{\{(?<name>[^}]+)\}\}/gu,
      (whole, name: string) =>
        (name === "process" ? undefined : values.get(name)) ??
        (/^process\b/u.test(name) ? LEAK : whole)
    )
  );

export interface Play {
  tool: Tool;
  reply: (
    call: PostmanCall
  ) => PostmanReply | null | Promise<PostmanReply | null>;
  /** The values that the person gives. */
  set?: Record<string, string>;
  /** The places of the requests to send by hand, in this order. Then nothing decides which one is next. */
  only?: number[];
  /** A cookie that the tool still has from an older run. With `isRefused` no script may delete it. */
  older?: { host: string; cookie: string; isRefused: boolean };
}

class SkippedError extends Error {
  override name = "SkippedError";
}

/** Both tools keep the cookies by host, and look at no port. */
const keepCookie = (
  jar: Map<string, Map<string, string>>,
  hostname: string,
  cookie: string
): void => {
  const [pair = ""] = cookie.split(";");
  const [key = "", ...value] = pair.split("=");
  const own = jar.get(hostname) ?? new Map<string, string>();
  own.set(key, value.join("="));
  jar.set(hostname, own);
};

/** Runs a collection once, from its first request on. */
export const playCollection = async (
  text: string,
  { tool, reply, set = {}, only, older }: Play
): Promise<PlayedCollection> => {
  const file = parse(text);
  const items = listOf(get(file, "item"), "the requests");
  const collection: Values = new Map(
    listOf(get(file, "variable"), "the variables").map((one) => [
      String(get(one, "key")),
      String(get(one, "value")),
    ])
  );
  for (const [name, value] of Object.entries(set)) {
    if (tool === "postman" || VARIABLE.test(name)) {
      collection.set(name, value);
    }
  }
  const local: Values = new Map();
  const jar = new Map<string, Map<string, string>>();
  if (older !== undefined) {
    keepCookie(jar, older.host, older.cookie);
  }
  const result: PlayedCollection = {
    sent: [],
    failures: [],
    passed: [],
    said: [],
    written: {},
    isPassed: false,
  };
  const isBruno = tool === "bruno";
  const filled = (one: string): string =>
    (isBruno ? brunoText : postmanText)(
      one,
      new Map([...collection, ...local])
    );
  const fail = (name: string, error: unknown): void => {
    result.failures.push(`${name}: ${String(get(error, "message"))}`);
  };

  const play = async (item: unknown): Promise<string | null | undefined> => {
    const name = stringOf(get(item, "name"), "the name of a request");
    let next: string | null | undefined;
    let isSkipped = false;
    let isBroken = false;
    const scriptOf = (listen: string): string => {
      const event = listOf(get(item, "event"), "the scripts").find(
        (one) => get(one, "listen") === listen
      );
      return event === undefined
        ? ""
        : listOf(get(event, "script", "exec"), "the lines").join("\n");
    };
    const run = (listen: string, answer: PostmanReply | null): void => {
      const body = answer?.body;
      const context = {
        pm: {
          variables: {
            replaceIn: filled,
            set: (key: string, value: unknown) => {
              if (isBruno && !VARIABLE.test(key)) {
                throw new Error(`"${key}" is no name for a variable`);
              }
              local.set(key, String(value));
            },
          },
          collectionVariables: {
            set: (key: string, value: unknown) => {
              collection.set(key, String(value));
              result.written[key] = String(value);
            },
          },
          cookies: {
            jar: () => ({
              clear: (url: string, done: (error: Error | null) => void) => {
                const isRefused = older?.isRefused === true;
                if (!isRefused) {
                  jar.delete(new URL(url).hostname);
                }
                done(isRefused ? new Error("no access") : null);
              },
            }),
          },
          execution: {
            setNextRequest: (to: string | null) => {
              next = to;
            },
            skipRequest: () => {
              isSkipped = true;
              if (!isBruno) {
                throw new SkippedError("skipped");
              }
            },
          },
          test: (title: string, check: () => void) => {
            try {
              check();
              result.passed.push(title);
            } catch (error) {
              fail(title, error);
            }
          },
          response:
            answer === null
              ? undefined
              : {
                  code: answer.status,
                  // As the tools do: Postman throws for a text that is no JSON, and Bruno gives the text.
                  json: () => {
                    if (typeof body === "string" && !isBruno) {
                      throw new SyntaxError("no JSON");
                    }
                    return typeof body === "string"
                      ? body
                      : parse(JSON.stringify(body));
                  },
                  // Bruno turns text() into JSON.stringify(res.getBody()): the text of a page comes back in quotes.
                  text: () =>
                    typeof body === "string" && !isBruno
                      ? body
                      : JSON.stringify(body),
                },
        },
        ...(isBruno
          ? {
              bru: {
                cookies: {
                  jar: () => ({
                    deleteCookies: (url: string) => {
                      jar.delete(new URL(url).hostname);
                    },
                  }),
                },
              },
            }
          : {}),
        require: (module: string) => {
          if (module !== "uuid") {
            throw new Error(`There is no ${module} in both tools.`);
          }
          return { v4: () => randomUUID() };
        },
        console: {
          log: (...parts: unknown[]) => {
            result.said.push(parts.map(String).join(" "));
          },
        },
      };
      vm.runInNewContext(scriptOf(listen), context);
    };

    try {
      run("prerequest", null);
    } catch (error) {
      if (!(error instanceof SkippedError)) {
        fail(name, error);
        isBroken = isBruno;
      }
    }
    if (isSkipped || isBroken) {
      return isBruno && !isBroken ? undefined : next;
    }

    const behavior = get(item, "protocolProfileBehavior");
    const url = filled(stringOf(get(item, "request", "url"), "the address"));
    const { hostname } = new URL(url);
    const headers = Object.fromEntries(
      listOf(get(item, "request", "header"), "the headers").map((one) => [
        String(get(one, "key")),
        filled(String(get(one, "value"))),
      ])
    );
    const cookies = [...(jar.get(hostname) ?? [])]
      .map((pair) => pair.join("="))
      .join("; ");
    const usesJar =
      cookies !== "" && (isBruno || get(behavior, "disableCookies") !== true);
    const body = get(item, "request", "body");
    const call: PostmanCall = {
      name,
      method: stringOf(get(item, "request", "method"), "the method"),
      url:
        isBruno && get(behavior, "disableUrlEncoding") !== true
          ? url.replaceAll("%", "%25")
          : url,
      headers: usesJar ? { ...headers, Cookie: cookies } : headers,
      body: body === undefined ? null : filled(String(get(body, "raw"))),
    };
    result.sent.push(call);
    const answer = await reply(call);
    if (answer === null) {
      result.failures.push(`${name}: no answer`);
      if (isBruno) {
        return next;
      }
    }
    if (answer?.cookie !== undefined) {
      keepCookie(jar, hostname, answer.cookie);
    }
    try {
      run("test", answer);
    } catch (error) {
      fail(name, error);
    }
    return next;
  };

  if (only === undefined) {
    for (let at = 0, count = 0; at < items.length; count += 1) {
      if (count > RUNAWAY) {
        throw new Error("The collection never ends.");
      }
      const next = await play(items[at]);
      if (next === null) {
        break;
      }
      at =
        next === undefined
          ? at + 1
          : items.findIndex((item) => get(item, "name") === next);
      if (at === -1) {
        throw new Error(`There is no request with the name ${next}.`);
      }
    }
  } else {
    for (const at of only) {
      await play(items[at]);
    }
  }
  return { ...result, isPassed: result.failures.length === 0 };
};
