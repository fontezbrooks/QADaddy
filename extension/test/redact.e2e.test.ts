// End-to-end: run generated scripts whose secrets sit in a query string, a JSON body, a form body
// or a multipart body against a server that records what it was sent. Checks that awkward values arrive intact in both
// languages and that a failing request does not print a query-string secret.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, beforeEach, after } from "node:test";
import { promisify } from "node:util";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import type { Link, Step } from "../lib/types.ts";
import { get, itemAt, makeStep, portOf, text } from "./helpers.ts";

// The server runs in this process, so child processes must be async or they would deadlock it.
const run = promisify(execFile);
const HTTP_ERROR = 500;
/** [language, command, file, generate] */
type Generator = [
  language: string,
  command: string,
  file: string,
  generate: (
    steps: Step[],
    links: Link[],
    options?: { redact?: boolean }
  ) => string,
];
// Characters that break a naive script: quotes, shell and template syntax, URL separators, non-ASCII.
const QUERY_SECRET = `k 1&x=y/+%'"$(id)\`\${z}é`;
const BODY_SECRET = `p'w"d \\ $(id) \`x\` \${y} é`;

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

interface Received {
  path: string;
  query: Record<string, string>;
  body: string;
}

let server: Server;
let base: string;
let dir: string;
let received: Received[] = [];

before(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(String(request.url), "http://localhost");
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    received = [
      ...received,
      { path: url.pathname, query: Object.fromEntries(url.searchParams), body },
    ];
    const reply =
      url.pathname === "/token"
        ? JSON.stringify({ refresh_token: AWKWARD_TOKEN })
        : '{"ok":true}';
    response
      .writeHead(url.pathname === "/fail" ? HTTP_ERROR : 200, {
        "Content-Type": "application/json",
      })
      .end(reply);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-redact-e2e-"));
});

beforeEach(() => {
  received = [];
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const stepTo = (path: string): Step =>
  makeStep({
    method: "POST",
    url: `https://api.test${path}?page=2&api_key=recorded-key&sort=name`,
    body: { user: "sam", login: { password: "recorded-pw" } },
  });

const env = () => ({
  ...process.env,
  BASE_URL: base,
  QADADDY_API_KEY: QUERY_SECRET,
  QADADDY_PASSWORD: BODY_SECRET,
});

const writeScript = (name: string, text: string): string => {
  const script = nodePath.join(dir, name);
  writeFileSync(script, text);
  return script;
};

const checkDelivery = async (
  command: string,
  script: string
): Promise<void> => {
  await run(command, [script], { env: env() });

  assert.deepEqual(received, [
    {
      path: "/login",
      query: { page: "2", api_key: QUERY_SECRET, sort: "name" },
      body: JSON.stringify({ user: "sam", login: { password: BODY_SECRET } }),
    },
  ]);
};

test(
  "bash sends query and body secrets from the environment exactly as given",
  { skip },
  async () => {
    await checkDelivery(
      "bash",
      writeScript("chain.sh", generateBash([stepTo("/login")], []))
    );
  }
);

test("TypeScript sends query and body secrets from the environment exactly as given", async () => {
  await checkDelivery(
    process.execPath,
    writeScript("chain.mts", generateTypeScript([stepTo("/login")], []))
  );
});

test(
  "a failing request does not print the query-string secret",
  { skip },
  async () => {
    const leaked = /k 1|k%201|x=y/u;
    for (const [command, script] of [
      ["bash", writeScript("fail.sh", generateBash([stepTo("/fail")], []))],
      [
        process.execPath,
        writeScript("fail.mts", generateTypeScript([stepTo("/fail")], [])),
      ],
    ] satisfies [command: string, script: string][]) {
      const error = await run(command, [script], { env: env() }).then(
        () => null,
        (error_: unknown) => error_
      );

      assert.ok(error, "the script stops on the HTTP error");
      assert.match(text(get(error, "stderr"), "its errors"), /500/u);
      assert.doesNotMatch(
        text(get(error, "stderr"), "its errors") +
          text(get(error, "stdout"), "its output"),
        leaked
      );
    }
  }
);

// ---------- form-encoded and multipart bodies ----------

// Everything a form encoder can get wrong: separators, "+", "%", quotes, spaces, shell and template syntax, non-ASCII.
const FORM_SECRET = `p w+d&x=y%41%'"\\ $(id) \`x\` \${y} é日本`;
const BOUNDARY = "----WebKitFormBoundaryNrp7LWDDNDLuz8GN";
const multipartBody = (password: string): string =>
  `${(
    [
      ["user", "sam"],
      ["password", password],
    ] satisfies [name: string, value: string][]
  )
    .map(
      ([name, value]) =>
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
    )
    .join("")}--${BOUNDARY}--\r\n`;

const bodyStep = (type: string, body: string): Step => ({
  ...makeStep({
    method: "POST",
    url: "https://api.test/login",
    headers: [{ name: "Content-Type", value: type }],
  }),
  body,
});
const formStep = bodyStep(
  "application/x-www-form-urlencoded; charset=UTF-8",
  "user=sam+smith&user%5Bpassword%5D=recorded-pw&remember=1"
);
const multipartStep = bodyStep(
  `multipart/form-data; boundary=${BOUNDARY}`,
  multipartBody("recorded-pw")
);

const runWithPassword = (command: string, script: string) =>
  run(command, [script], {
    env: { ...process.env, BASE_URL: base, QADADDY_PASSWORD: FORM_SECRET },
  });

for (const [language, command, file, generate] of [
  ["bash", "bash", "chain.sh", generateBash],
  ["TypeScript", process.execPath, "chain.mts", generateTypeScript],
] satisfies Generator[]) {
  const needs = language === "bash" ? skip : false;

  test(
    `${language} sends a form password typed at run time unchanged`,
    { skip: needs },
    async () => {
      const script = generate([formStep], []);

      await runWithPassword(command, writeScript(`form-${file}`, script));

      assert.ok(!script.includes("recorded-pw"));
      assert.equal(received.length, 1);
      assert.deepEqual(
        [...new URLSearchParams(itemAt(received, 0).body)],
        [
          ["user", "sam smith"],
          ["user[password]", FORM_SECRET],
          ["remember", "1"],
        ]
      );
      assert.ok(
        itemAt(received, 0).body.startsWith(
          "user=sam+smith&user%5Bpassword%5D="
        ),
        "the other fields are sent as recorded"
      );
    }
  );

  test(
    `${language} sends a multipart password typed at run time unchanged`,
    { skip: needs },
    async () => {
      const script = generate([multipartStep], []);

      await runWithPassword(command, writeScript(`multipart-${file}`, script));

      assert.ok(!script.includes("recorded-pw"));
      assert.deepEqual(
        received.map(({ body }) => body),
        [multipartBody(FORM_SECRET)]
      );
    }
  );

  test(
    `${language} replays a form recorded with redaction off exactly as the browser sent it`,
    { skip: needs },
    async () => {
      await run(
        command,
        [
          writeScript(
            `form-unredacted-${file}`,
            generate([formStep], [], { redact: false })
          ),
        ],
        { env: { ...process.env, BASE_URL: base } }
      );

      assert.deepEqual(
        received.map(({ body }) => [...new URLSearchParams(body)]),
        [
          [
            ["user", "sam smith"],
            ["user[password]", "recorded-pw"],
            ["remember", "1"],
          ],
        ]
      );
    }
  );
}

// A value the server returns on replay need not look like the recorded one.
const AWKWARD_TOKEN = "rt_new+token&scope=admin%41 é";
const tokenSteps: [Step, Step] = [
  {
    ...bodyStep("application/x-www-form-urlencoded", "grant_type=client"),
    url: "https://api.test/token",
    responseBody: '{"refresh_token":"rt_9f8e7d6c5b4a"}',
  },
  {
    ...bodyStep(
      "application/x-www-form-urlencoded",
      "grant_type=refresh_token&refresh_token=rt_9f8e7d6c5b4a"
    ),
    url: "https://api.test/token",
  },
];
const tokenLinks: Link[] = [
  {
    key: "1:form:1",
    toStep: 1,
    where: "form",
    at: 1,
    toType: "string",
    value: "rt_9f8e7d6c5b4a",
    fromStep: 0,
    fromPath: ["refresh_token"],
    fromType: "string",
  },
];

for (const [language, command, file, generate] of [
  ["bash", "bash", "linked.sh", generateBash],
  ["TypeScript", process.execPath, "linked.mts", generateTypeScript],
] satisfies Generator[]) {
  test(
    `${language} percent-encodes a linked value put into a form`,
    { skip: language === "bash" ? skip : false },
    async () => {
      await run(
        command,
        [writeScript(file, generate(tokenSteps, tokenLinks))],
        { env: { ...process.env, BASE_URL: base } }
      );

      assert.deepEqual(
        received.map(({ body }) => [...new URLSearchParams(body)]),
        [
          [["grant_type", "client"]],
          [
            ["grant_type", "refresh_token"],
            ["refresh_token", AWKWARD_TOKEN],
          ],
        ]
      );
    }
  );
}

const queryLinkSteps = [
  tokenSteps[0],
  {
    ...makeStep({ url: "https://api.test/items?page=2&after=rt_9f8e7d6c5b4a" }),
  },
];
const queryLinks: Link[] = [
  {
    key: "1:query:1",
    toStep: 1,
    where: "query",
    at: 1,
    toType: "string",
    value: "rt_9f8e7d6c5b4a",
    fromStep: 0,
    fromPath: ["refresh_token"],
    fromType: "string",
  },
];

for (const [language, command, file, generate] of [
  ["bash", "bash", "linked-query.sh", generateBash],
  ["TypeScript", process.execPath, "linked-query.mts", generateTypeScript],
] satisfies Generator[]) {
  test(
    `${language} percent-encodes a linked value put into a query string`,
    { skip: language === "bash" ? skip : false },
    async () => {
      await run(
        command,
        [writeScript(file, generate(queryLinkSteps, queryLinks))],
        { env: { ...process.env, BASE_URL: base } }
      );

      assert.deepEqual(itemAt(received, 1).query, {
        page: "2",
        after: AWKWARD_TOKEN,
      });
    }
  );
}
