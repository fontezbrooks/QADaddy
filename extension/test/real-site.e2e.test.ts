// End-to-end: a web app whose page is on one address and whose API is on another (two servers on two
// ports). The page's calls are recorded while it signs in and writes posts, over REST and GraphQL, and both
// generated scripts are run twice against the same servers.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, beforeEach, after } from "node:test";
import { promisify } from "node:util";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { hiddenOrigins, toSteps } from "../lib/har.ts";
import type { Entry, Link, NamedValue, Step } from "../lib/types.ts";
import { get, itemAt, parse, portOf, text, there } from "./helpers.ts";

// The servers run in this process, so child processes must be async or they would deadlock them.
const run = promisify(execFile);
const PASSWORD = "recorded-password";
const JSON_TYPE = { "content-type": "application/json" };

const hasTool = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const missingTools = ["bash", "curl", "jq"].filter((tool) => !hasTool(tool));
const skip =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

interface Call {
  server: string;
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}
interface Post {
  title: unknown;
  comments: unknown[];
}
/** [status, body, headers] */
type Answer = [status: number, body: unknown, headers?: Record<string, string>];

let servers: Server[] = [];
let dir: string;
// the page's address
let app: string;
// the API's address
let api: string;
let received: Call[] = [];
// id -> { title, comments }
let posts = new Map<string, Post>();
let tokens = new Set<string>();

const addPost = (id: string, title: unknown): string => {
  posts = new Map([...posts, [id, { title, comments: [] }]]);
  return id;
};

const graphql = (request: unknown) => {
  const [operationName, variables] = [
    get(request, "operationName"),
    get(request, "variables"),
  ];
  if (operationName === "CreatePost") {
    // A global id as many GraphQL servers make it: base64, here with padding.
    return {
      createPost: {
        post: {
          id: addPost(
            btoa(`Post:${randomUUID()}`),
            get(variables, "input", "title")
          ),
        },
      },
    };
  }
  const postId = get(variables, "postId");
  const post = typeof postId === "string" ? posts.get(postId) : undefined;
  if (!post) {
    return null;
  }
  posts = new Map([
    ...posts,
    [
      String(postId),
      { ...post, comments: [...post.comments, get(variables, "text")] },
    ],
  ]);
  return { addComment: { post: { id: postId } } };
};

// Each answers [status, body, headers].
const answerPage = (): Answer => {
  return [
    200,
    { apiUrl: api },
    { "set-cookie": `page-session=${randomUUID()}; Path=/; HttpOnly` },
  ];
};
const answerApi = ({ method, url, headers, body }: Call): Answer => {
  if (headers.origin !== app) {
    return [403, { error: `Origin ${headers.origin} is not allowed` }];
  }
  if (url === "/login") {
    // Not url-safe, and padded with "==". With a digit in it, as only such a token is linked: about 1 in 2,100 random ones has none.
    const accessToken = `+/9${randomBytes(34).toString("base64")}`;
    tokens = new Set([...tokens, accessToken]);
    return [
      200,
      { accessToken, tokenType: "Bearer" },
      { "set-cookie": `api-session=${randomUUID()}; Path=/; HttpOnly` },
    ];
  }
  const token = headers.authorization?.replace("Bearer ", "");
  if (token === undefined || !tokens.has(token)) {
    return [401, { error: "No token" }];
  }
  if (!headers.cookie?.includes("api-session=")) {
    return [401, { error: "No session" }];
  }
  if (url === "/graphql") {
    return [200, { data: graphql(parse(body)) }];
  }
  if (url === "/posts" && method === "POST") {
    return [
      201,
      { data: { id: addPost(randomUUID(), get(parse(body), "title")) } },
    ];
  }
  const post = posts.get(String(there(url, "the path").split("/")[2]));
  return post ? [200, { data: post }] : [404, { error: "No such post" }];
};

const listen = (
  name: string,
  answer: (call: Call) => Answer
): Promise<Server> => {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    const { method, url, headers } = request;
    const call = {
      server: name,
      method,
      url,
      headers,
      body: Buffer.concat(chunks).toString(),
    };
    received = [...received, call];
    const [status, body, extra = {}] = answer(call);
    response
      .writeHead(status, { ...JSON_TYPE, ...extra })
      .end(JSON.stringify(body));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server))
  );
};

/** Uses the app as its page does, and returns the calls as the HAR entries Chrome hands to the panel. */
const recordVisit = async () => {
  let entries: Entry[] = [];
  // one jar per address, as for two real host names
  const cookies = new Map<string, string>();
  const call = async (
    method: string,
    url: string,
    body?: Record<string, unknown>,
    token?: string
  ): Promise<unknown> => {
    const { origin } = new URL(url);
    const headers = {
      ...(origin === app ? {} : { Origin: app }),
      ...(body ? JSON_TYPE : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookies.has(origin)
        ? { Cookie: there(cookies.get(origin), "the cookies of the address") }
        : {}),
    };
    const response = await fetch(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) {
      cookies.set(
        origin,
        setCookie.map((line) => line.split(";")[0]).join("; ")
      );
    }
    const list = (pairs: Record<string, string>): NamedValue[] =>
      Object.entries(pairs).map(([name, value]) => ({ name, value }));
    entries = [
      ...entries,
      {
        _resourceType: "fetch",
        startedDateTime: new Date(
          Date.UTC(2026, 11, 15, 10, 0, entries.length)
        ).toISOString(),
        request: {
          method,
          url,
          headers: list(headers),
          ...(body
            ? {
                postData: {
                  mimeType: "application/json",
                  text: JSON.stringify(body),
                },
              }
            : {}),
        },
        response: {
          status: response.status,
          headers: setCookie.map((value) => ({ name: "Set-Cookie", value })),
          content: { mimeType: "application/json", text },
        },
      },
    ];
    return parse(text);
  };

  await call("GET", `${app}/config`);
  const accessToken = text(
    get(
      await call("POST", `${api}/login`, {
        email: "sam@example.com",
        password: PASSWORD,
      }),
      "accessToken"
    ),
    "the access token"
  );
  const id = get(
    await call("POST", `${api}/posts`, { title: "REST post" }, accessToken),
    "data",
    "id"
  );
  await call("GET", `${api}/posts/${id}`, undefined, accessToken);
  const operation = (operationName: string, variables: unknown) =>
    call(
      "POST",
      `${api}/graphql`,
      { operationName, query: `mutation ${operationName} { … }`, variables },
      accessToken
    );
  const post = get(
    await operation("CreatePost", { input: { title: "GraphQL post" } }),
    "data",
    "createPost",
    "post"
  );
  await operation("AddComment", { postId: get(post, "id"), text: "First" });
  return { entries, accessToken };
};

before(async () => {
  servers = [await listen("page", answerPage), await listen("api", answerApi)];
  const addressOf = (server: Server): string =>
    `http://127.0.0.1:${portOf(server)}`;
  [app, api] = [addressOf(itemAt(servers, 0)), addressOf(itemAt(servers, 1))];
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-real-site-e2e-"));
});

beforeEach(() => {
  received = [];
  posts = new Map();
  tokens = new Set();
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});

test("with only the page's address kept, every API call is counted as hidden", async () => {
  const { entries } = await recordVisit();

  assert.equal(toSteps(entries, [app]).length, 1);
  assert.deepEqual(hiddenOrigins(entries, [app]), [{ origin: api, count: 5 }]);
});

for (const [language, command, file, generate, needs] of [
  ["bash", "bash", "chain.sh", generateBash, skip],
  ["TypeScript", process.execPath, "chain.mts", generateTypeScript, false],
] satisfies [
  language: string,
  command: string,
  file: string,
  generate: (steps: Step[], links: Link[]) => string,
  needs: string | false,
][]) {
  test(
    `${language}: a page on one address with its API on another replays twice, with new posts and a new token each time`,
    { skip: needs },
    async () => {
      const { entries, accessToken } = await recordVisit();
      const steps = toSteps(entries, [app, api]);
      const { links, unlinked } = correlate(steps);
      const text = generate(steps, links);
      const script = path.join(dir, file);
      writeFileSync(script, text);

      assert.deepEqual(unlinked, []);
      for (const secret of [
        PASSWORD,
        accessToken,
        "page-session",
        "api-session",
      ]) {
        assert.ok(!text.includes(secret), `${secret} is not in the script`);
      }
      const recordedIds = new Set(posts.keys());
      for (const attempt of [1, 2]) {
        received = [];
        posts = new Map();

        const { stdout, stderr } = await run(command, [script], {
          env: { ...process.env, QADADDY_PASSWORD: "replay-password" },
        });

        assert.deepEqual(
          [...posts.values()],
          [
            { title: "REST post", comments: [] },
            { title: "GraphQL post", comments: ["First"] },
          ],
          `run ${attempt}`
        );
        assert.ok([...posts.keys()].every((id) => !recordedIds.has(id)));
        assert.equal(received.length, steps.length);
        const sentTo = (name: string): Call[] =>
          received.filter(({ server }) => server === name);
        const [toPage, toApi] = [sentTo("page"), sentTo("api")];
        assert.ok(
          toApi.every(({ headers }) => headers.origin === app),
          "the API is sent the address of the page as Origin"
        );
        assert.ok(
          toApi.every(
            ({ headers }) => !headers.cookie?.includes("page-session")
          ),
          "the API is not sent the cookie of the page"
        );
        assert.ok(
          toPage.every(
            ({ headers }) =>
              headers.authorization === undefined &&
              !headers.cookie?.includes("api-session")
          ),
          "the page is sent neither the token nor the cookie of the API"
        );
        for (const token of tokens) {
          assert.ok(
            !`${stdout}${stderr}`.includes(token),
            "no token is printed"
          );
        }
      }
    }
  );
}
