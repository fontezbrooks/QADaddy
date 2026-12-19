// A small @playwright/test for the tests of `qadaddy run`: it really loads the config and the written tests, and its request context really
// sends, through node:http as Playwright does. The errors look like those of Playwright 1.66. demo/tests/cli-failure.spec.ts has the real one.
// failing.ts puts it into a project without its types, because Node takes none in node_modules.

import { once } from "node:events";
import { request as send } from "node:http";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as sendSafely } from "node:https";
import { buffer } from "node:stream/consumers";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

const COOKIE = /^(?<name>[^=]*)=(?<value>[^;]*)/u;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

interface Info {
  file: string;
  retry: number;
  repeatEachIndex: number;
  status: string;
  errors: { message: string; stack: string }[];
  timeout: number;
}
type Body = (fixtures: unknown) => Promise<void>;
interface State {
  tests: { title: string; body: Body }[];
  hooks: Body[];
  info: Info | null;
  isOver: boolean;
}
export const state: State = {
  tests: [],
  hooks: [],
  info: null,
  isOver: false,
};

// ---------- test and expect ----------

const info = (): Info => {
  if (state.info === null) {
    throw new Error("test.info() can only be called while test is running");
  }
  return state.info;
};
const declare = (title: string, body: Body): void => {
  state.tests = [...state.tests, { title, body }];
};
const step = (_title: string, body: () => Promise<unknown>) => body();
export const test = Object.assign(declare, {
  info,
  step: Object.assign(step, { skip: (title: string) => title }),
  use: (options: unknown) => options,
  afterEach: (_title: string, hook: Body): void => {
    state.hooks = [...state.hooks, hook];
  },
  setTimeout: (limit: number): void => {
    info().timeout = limit;
  },
});

const red = (value: unknown): string => `\u001B[31m${value}\u001B[39m`;
const green = (value: unknown): string => `\u001B[32m${value}\u001B[39m`;
const fail = (message: string, matcher: string, details: string): never => {
  const head = `expect(${red("received")})${matcher}`;
  throw new Error(`${message ? `${message}\n\n` : ""}${head}\n\n${details}`);
};
export const expect = (received: unknown, message = "") => ({
  toBe: (expected: unknown): void => {
    if (!Object.is(received, expected)) {
      fail(
        message,
        ".toBe(expected) // Object.is equality",
        `Expected: ${green(expected)}\nReceived: ${red(received)}`
      );
    }
  },
  toEqual: (): void => {
    const lines = [received]
      .flat()
      .map((line) => red(`+   ${JSON.stringify(line)},`));
    if (lines.length > 0) {
      fail(
        message,
        ".toEqual(expected) // deep equality",
        `- Expected  - 1\n+ Received  + ${lines.length + 2}\n\n- Array []\n+ Array [\n${lines.join("\n")}\n+ ]`
      );
    }
  },
  not: {
    toBe: (other: unknown): void => {
      if (Object.is(received, other)) {
        fail(
          message,
          ".not.toBe(expected) // Object.is equality",
          `Expected: not ${green(JSON.stringify(other))}`
        );
      }
    },
  },
});

// ---------- request ----------

const DECODERS = new Map([
  ["gzip", gunzipSync],
  ["br", brotliDecompressSync],
  ["deflate", inflateSync],
]);

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | undefined;
}
interface CallOptions {
  headers?: Record<string, string>;
  data?: unknown;
}

const makeContext = () => {
  const cookies = new Map<string, string>();
  const open = new Set<ClientRequest>();

  const sendOne = async ({
    method,
    url,
    headers,
    body,
  }: Call): Promise<[IncomingMessage, Buffer]> => {
    const cookie = [...cookies].map((pair) => pair.join("=")).join("; ");
    const start = url.protocol === "https:" ? sendSafely : send;
    const sent = start(url, {
      method,
      headers: { ...headers, ...(cookie === "" ? {} : { cookie }) },
      agent: false,
    });
    open.add(sent);
    sent.end(method === "GET" ? undefined : body);
    const [response]: IncomingMessage[] = await once(sent, "response");
    if (response === undefined) {
      throw new Error("no response");
    }
    const bytes = await buffer(response);
    for (const line of response.headers["set-cookie"] ?? []) {
      const [, name = "", value = ""] = COOKIE.exec(line) ?? [];
      cookies.set(name, value);
    }
    return [response, bytes];
  };

  const follow = async (call: Call): Promise<[IncomingMessage, Buffer]> => {
    const [response, bytes] = await sendOne(call);
    const { location } = response.headers;
    return REDIRECTS.has(response.statusCode ?? 0) && location !== undefined
      ? await follow({
          ...call,
          method: "GET",
          url: new URL(location, call.url),
        })
      : [response, bytes];
  };

  const named =
    (name: string) =>
    async (address: string, { headers = {}, data }: CallOptions = {}) => {
      const isJson = data !== undefined && typeof data !== "string";
      const method = name.toUpperCase();
      try {
        const [response, bytes] = await follow({
          method,
          url: new URL(address),
          headers,
          body: isJson ? JSON.stringify(data) : data,
        });
        const decode = DECODERS.get(response.headers["content-encoding"] ?? "");
        const text = (decode?.(bytes) ?? bytes).toString();
        const status = response.statusCode ?? 0;
        return {
          status: () => status,
          ok: () => status >= 200 && status < 300,
          text: () => Promise.resolve(text),
          json: (): Promise<unknown> =>
            Promise.resolve(text).then((json) => JSON.parse(json)),
        };
      } catch (error) {
        const reason =
          error instanceof Error && !state.isOver
            ? error.message
            : "Request context disposed.";
        throw new Error(
          `apiRequestContext.${name}: ${reason}\nCall log:\n  - → ${method} ${address}\n    - authorization: ${headers.Authorization}`,
          { cause: error }
        );
      }
    };
  return {
    get: named("get"),
    post: named("post"),
    put: named("put"),
    patch: named("patch"),
    delete: named("delete"),
    dispose: (): void => {
      for (const call of open) {
        call.destroy();
      }
    },
  };
};
export const request = { newContext: makeContext };
