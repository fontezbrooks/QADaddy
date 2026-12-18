// End-to-end: run generated scripts against two local servers on different ports (two origins)
// and check which cookies each request carried, that the jar is gone afterwards, and that the
// sign-in response is not printed.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, beforeEach, after } from "node:test";
import { promisify } from "node:util";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import type { Link, NamedValue, Step } from "../lib/types.ts";
import { get, itemAt, makeStep, portOf, text, there } from "./helpers.ts";

// The servers run in this process, so child processes must be async or they would deadlock them.
const run = promisify(execFile);
const SESSION_TOKEN = "token-that-must-not-be-printed";
const HTTP_ERROR = 500;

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

// What the first server sets, by path. A cookie with no Path belongs to the folder of the URL that set it.
const SET_COOKIES: Record<string, string[]> = {
  "/auth/login": [
    "sid=s1; Path=/; HttpOnly",
    "scoped=yes; Path=/only",
    "tmp=1; Path=/",
    "folder=auth",
    "stale=1; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "dup=root; Path=/",
    "dup=scoped; Path=/only",
  ],
  "/setter": ["foreign=from-b; Path=/"],
  "/drop": ["tmp=; Path=/; Max-Age=0", "sid=s2; Path=/; Max-Age=600"],
};

interface Received {
  server: string;
  path: string | undefined;
  cookies: Record<string, string | undefined>;
  header: string;
  origin: string | undefined;
}

let servers: Server[] = [];
let dir: string;
let received: Received[] = [];

const cookiesOf = (
  request: IncomingMessage
): Record<string, string | undefined> =>
  Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair): [string, string | undefined] => {
        const [name, value] = pair.split("=");
        return [there(name, "the name of a cookie"), value];
      })
  );

const listen = (name: string): Promise<Server> => {
  const server = createServer(async (request, response) => {
    for await (const chunk of request) {
      void chunk;
    }
    received = [
      ...received,
      {
        server: name,
        path: request.url,
        cookies: cookiesOf(request),
        header: request.headers.cookie ?? "",
        origin: request.headers.origin,
      },
    ];
    const body =
      request.url === "/auth/login" ? { token: SESSION_TOKEN } : { ok: true };
    if (request.url === "/hop") {
      // Sends the client to the other server, which sets a cookie of its own.
      response
        .writeHead(302, {
          Location: `http://127.0.0.1:${portOf(itemAt(servers, 1))}/setter`,
        })
        .end("{}");
      return;
    }
    const sets =
      (name === "A") === (request.url !== "/setter")
        ? SET_COOKIES[there(request.url, "the path of the request")]
        : undefined;
    response.writeHead(request.url === "/fail" ? HTTP_ERROR : 200, {
      "Content-Type": "application/json",
      "Set-Cookie": sets ?? [],
    });
    response.end(JSON.stringify(body));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server))
  );
};

before(async () => {
  servers = [await listen("A"), await listen("B")];
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-cookies-e2e-"));
});

beforeEach(() => {
  received = [];
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});

const A = "https://a.test";
const B = "https://b.test";
const step = (
  url: string,
  {
    sets = [],
    ...rest
  }: {
    sets?: string[];
    method?: string;
    headers?: NamedValue[];
    body?: unknown;
  } = {}
): Step => ({ ...makeStep({ url, ...rest }), setCookies: sets });
const login = step(`${A}/auth/login`, {
  method: "POST",
  headers: [{ name: "Origin", value: A }],
  body: { email: "sam@example.com", password: "recorded-pw" },
  sets: ["sid", "scoped", "tmp", "folder"],
});
const chain = [
  login,
  step(`${A}/items`),
  step(`${A}/only/x`),
  step(`${A}/auth/me`),
  step(`${A}/drop`, { method: "POST", sets: ["sid"] }),
  step(`${A}/items`),
  step(`${B}/items`),
];

const scripts: [
  language: string,
  command: string,
  file: string,
  generate: (steps: Step[], links: Link[]) => string,
  needs: string | false,
][] = [
  ["bash", "bash", "chain.sh", generateBash, skip],
  ["TypeScript", process.execPath, "chain.mts", generateTypeScript, false],
];

const environment = (name: string) => {
  const tmp = nodePath.join(dir, `tmp-${name}`);
  mkdirSync(tmp, { recursive: true });
  const [a, b] = servers.map((server) => `http://127.0.0.1:${portOf(server)}`);
  return {
    tmp,
    env: {
      ...process.env,
      TMPDIR: tmp,
      BASE_URL: a,
      BASE_URL_2: b,
      QADADDY_PASSWORD: "pw",
    },
  };
};

const writeScript = (name: string, text: string): string => {
  const script = nodePath.join(dir, name);
  writeFileSync(script, text);
  return script;
};

for (const [language, command, file, generate, needs] of scripts) {
  test(
    `${language} carries cookies between steps by origin, path, expiry and deletion`,
    { skip: needs },
    async () => {
      const { tmp, env } = environment(file);
      const { stdout, stderr } = await run(
        command,
        [writeScript(file, generate(chain, []))],
        { env }
      );

      assert.deepEqual(
        received.map(({ server, path, cookies }) => [server, path, cookies]),
        [
          ["A", "/auth/login", {}],
          ["A", "/items", { sid: "s1", tmp: "1", dup: "root" }],
          ["A", "/only/x", { sid: "s1", tmp: "1", scoped: "yes", dup: "root" }],
          [
            "A",
            "/auth/me",
            { sid: "s1", tmp: "1", folder: "auth", dup: "root" },
          ],
          ["A", "/drop", { sid: "s1", tmp: "1", dup: "root" }],
          ["A", "/items", { sid: "s2", dup: "root" }],
          ["B", "/items", {}],
        ]
      );
      assert.match(
        itemAt(received, 2).header,
        /dup=scoped.*dup=root/u,
        "of two cookies with one name, the one with the longer path comes first"
      );
      assert.equal(
        itemAt(received, 0).origin,
        env.BASE_URL,
        "Origin follows BASE_URL"
      );
      assert.ok(
        !`${stdout}${stderr}`.includes(SESSION_TOKEN),
        "the sign-in response is not printed"
      );
      assert.deepEqual(readdirSync(tmp), [], "no cookie file is left behind");
    }
  );

  test(
    `${language} leaves no cookie file behind when a step fails, and still does not print the sign-in response`,
    { skip: needs },
    async () => {
      const { tmp, env } = environment(`fail-${file}`);
      const failing = [login, step(`${A}/fail`), step(`${A}/items`)];

      const error = await run(
        command,
        [writeScript(`fail-${file}`, generate(failing, []))],
        { env }
      ).then(
        () => null,
        (error_: unknown) => error_
      );

      assert.ok(error, "the script stops on the HTTP error");
      assert.match(text(get(error, "stderr"), "its errors"), /500/u);
      assert.ok(
        !`${get(error, "stdout")}${get(error, "stderr")}`.includes(
          SESSION_TOKEN
        )
      );
      assert.deepEqual(readdirSync(tmp), []);
    }
  );

  test(
    `${language} does not take a cookie from another origin it was redirected to`,
    { skip: needs },
    async () => {
      const { env } = environment(`hop-${file}`);
      await run(
        command,
        [
          writeScript(
            `hop-${file}`,
            generate(
              [login, step(`${A}/hop`), step(`${A}/items`), step(`${B}/items`)],
              []
            )
          ),
        ],
        { env }
      );

      assert.deepEqual(
        received
          .filter(({ path }) => path === "/items")
          .map(({ server, cookies }) => [server, "foreign" in cookies]),
        [
          ["A", false],
          ["B", false],
        ]
      );
    }
  );

  test(
    `${language} prints nothing of a chain that ends with the sign-in`,
    { skip: needs },
    async () => {
      const { env } = environment(`only-${file}`);

      const { stdout, stderr } = await run(
        command,
        [writeScript(`only-${file}`, generate([login], []))],
        { env }
      );

      assert.ok(!`${stdout}${stderr}`.includes(SESSION_TOKEN));
    }
  );
}

test("the bash jar is a folder only its owner can open", { skip }, async () => {
  const { tmp, env } = environment("mode");
  const script = generateBash([login], []).replace(
    /\nprintf|\necho 'The response/u,
    `\nstat -f '%Lp' "$JAR_DIR" 2>/dev/null || stat -c '%a' "$JAR_DIR"$&`
  );

  const { stdout } = await run("bash", [writeScript("mode.sh", script)], {
    env,
  });

  assert.match(stdout, /^700$/mu);
  assert.deepEqual(readdirSync(tmp), []);
});
