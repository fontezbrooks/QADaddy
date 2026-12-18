// The Playwright test, run by the real Playwright against a local server: failing runs, and the bytes that are sent.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import { howToRun } from "../../extension/lib/codegen.ts";
import { correlate } from "../../extension/lib/correlate.ts";
import { generatePlaywright } from "../../extension/lib/playwright.ts";
import type { Step } from "../../extension/lib/types.ts";
import {
  get,
  itemAt,
  jwt,
  loadActionSteps,
  loadApiKeySteps,
  loadCsrfSessionSteps,
  loadCsrfSteps,
  loadShareSteps,
  loadWriteSteps,
  makeStep,
  parse,
  recordOf,
  stringOf as textOf,
  there,
} from "../../extension/test/helpers.ts";
import { run, NODE_MODULES, CONFIG, play } from "./playwright-shared.ts";
import type { Project } from "./playwright-shared.ts";
import { filesUnder, listen } from "./proxy.ts";
import { ranOf } from "./reading.ts";
import { freePort } from "./site.ts";

let dir: string;

before(() => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-playwright-e2e-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** A new Playwright project that holds the test made from `steps`. */
const makeProject = (
  steps: Step[],
  options: { redact?: boolean } = {}
): Project => {
  const folder = nodePath.join(dir, randomUUID());
  const { links } = correlate(steps);
  const { file, command } = there(
    howToRun("playwright", steps, links, options),
    "a way to run the test"
  );
  const text = generatePlaywright(steps, links, options);
  mkdirSync(nodePath.join(folder, "tests"), { recursive: true });
  symlinkSync(NODE_MODULES, nodePath.join(folder, "node_modules"));
  writeFileSync(nodePath.join(folder, "package.json"), '{"private":true}');
  writeFileSync(nodePath.join(folder, "playwright.config.ts"), CONFIG);
  writeFileSync(nodePath.join(folder, "tests", file), text);
  return { folder, command, text };
};

// ---------- a local server: failing runs, and the bytes that are sent ----------

const reply = (
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): unknown =>
  response
    .writeHead(status, { "Content-Type": "application/json", ...headers })
    .end(JSON.stringify(body));

// Every kind of secret: a password in a body, a key in a query string, a token in a header, a session cookie the server sets.
const SECRETS = {
  QADADDY_PASSWORD: "live-password",
  QADADDY_API_KEY: "live-api-key",
  QADADDY_AUTHORIZATION: "Bearer live-token",
};
const API = "https://api.example.com";
const secretChain = [
  {
    ...makeStep({
      url: `${API}/login`,
      method: "POST",
      headers: [{ name: "Content-Type", value: "application/json" }],
      body: { password: "recorded-password" },
      response: { csrf: "recorded-csrf-1" },
    }),
    setCookies: ["sid"],
  },
  makeStep({
    url: `${API}/me?api_key=recorded-api-key`,
    method: "POST",
    headers: [
      { name: "Authorization", value: "Bearer recorded-token" },
      { name: "X-CSRF-Token", value: "recorded-csrf-1" },
    ],
    body: { password: "recorded-password" },
  }),
];
// How the second step goes wrong. The first one always signs in.
const FAILURES: Record<
  string,
  [answer: (response: ServerResponse) => unknown, message: RegExp]
> = {
  "is refused": [
    (response) => reply(response, 401, { error: "Not signed in" }),
    /The server answered 401: \{"error":"Not signed in"\}/u,
  ],
  "answers with another success": [
    (response) => reply(response, 202, { token: "live-token-2" }),
    /Expected: 200\s+Received: 202/u,
  ],
  "gets no answer": [(response) => response.destroy(), /socket hang up/u],
  "times out": [() => {}, /Test timeout of 5000ms exceeded/u],
};

for (const [name, [answer, message]] of Object.entries(FAILURES)) {
  test(`a request that ${name} fails with a reason, and no password, key, token or cookie is printed or written`, async () => {
    const server = await listen((call, response) => {
      if (call.url === "/login") {
        reply(
          response,
          200,
          { csrf: "live-csrf-12" },
          { "Set-Cookie": "sid=live-session; Path=/; HttpOnly" }
        );
      } else {
        answer(response);
      }
    });
    try {
      const project = makeProject(secretChain);

      const { code, printed } = await play(project, SECRETS, {
        BASE_URL: server.base,
      });

      assert.equal(code, 1);
      assert.match(printed, message);
      assert.match(
        printed,
        /› 2\. POST \/me\?api_key=\{QADADDY_API_KEY\}/u,
        "the failing step is named"
      );
      assert.equal(server.received.length, 2);
      const { headers, url, body } = itemAt(server.received, 1);
      assert.deepEqual(
        [
          headers.cookie,
          headers.authorization,
          headers["x-csrf-token"],
          url,
          body,
        ],
        [
          "sid=live-session",
          SECRETS.QADADDY_AUTHORIZATION,
          "live-csrf-12",
          "/me?api_key=live-api-key",
          '{"password":"live-password"}',
        ]
      );
      const written = filesUnder(nodePath.join(project.folder, "test-results"))
        .map((file) => readFileSync(file, "utf-8"))
        .join("\n");
      assert.doesNotMatch(
        printed + written + project.text,
        /live-(?:password|api-key|token|session|csrf)|recorded-(?:password|api-key|token|csrf)/u
      );
    } finally {
      await server.stop();
    }
  });
}

test("a step that no longer returns a value fails itself, and the step that sends the value is not reached", async () => {
  const server = await listen((call, response) =>
    reply(
      response,
      201,
      call.url === "/api/rooms"
        ? { data: {} }
        : {
            data: {
              ...recordOf(
                get(
                  parse(
                    textOf(
                      itemAt(loadWriteSteps(), 0).responseBody,
                      "the recorded answer"
                    )
                  ),
                  "data"
                ),
                "the asset"
              ),
              id: "asset-0001-new",
            },
          }
    )
  );
  try {
    const { code, printed } = await play(
      makeProject(loadWriteSteps()),
      { QADADDY_AUTHORIZATION: "Bearer x" },
      { BASE_URL: server.base }
    );

    assert.equal(code, 1);
    assert.equal(server.received.length, 2);
    assert.match(printed, /› 2\. POST \/api\/rooms/u);
    assert.match(printed, /data\.id, which step 3 sends/u);
  } finally {
    await server.stop();
  }
});

test("an expired token is named with the command that passes a new one", async () => {
  const server = await listen((_call, response) =>
    reply(response, 401, { error: "Unauthorized" })
  );
  try {
    const expired = `Bearer ${jwt({ exp: Date.UTC(2026, 0, 2, 3, 4, 5) / 1000 })}`;
    const steps = [
      makeStep({
        url: `${API}/me`,
        headers: [{ name: "Authorization", value: expired }],
      }),
    ];

    const { printed } = await play(
      makeProject(steps),
      { QADADDY_AUTHORIZATION: expired },
      { BASE_URL: server.base }
    );

    assert.match(
      printed,
      /The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z\..* QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test chain\.spec\.ts/u
    );
    assert.ok(!printed.includes(itemAt(expired.split("."), 1)));
  } finally {
    await server.stop();
  }
});

test("bodies and hostile names arrive as recorded, with the recorded type", async () => {
  const hostile = `'"\`\${process.exit(7)}\\ \r\n */ // é`;
  const url = new URL(`${API}/it's/\`\${1}\``);
  url.searchParams.set(hostile, hostile);
  const typed = (type: string, body: string, path: string): Step => ({
    ...makeStep({
      url: `${API}/${path}`,
      method: "POST",
      headers: [{ name: "Content-Type", value: type }],
    }),
    body,
  });
  const steps = [
    makeStep({
      url: url.href,
      method: "POST",
      headers: [{ name: "Content-Type", value: "application/json" }],
      body: { [hostile]: hostile },
    }),
    typed("text/plain;charset=UTF-8", hostile, "text"),
    typed("application/json", "not {json}", "not-json"),
    typed("application/x-www-form-urlencoded", "a=1+2&b=%C3%A9&a=3", "form"),
    typed(
      "multipart/form-data; boundary=XX",
      `--XX\r\nContent-Disposition: form-data; name="a"\r\n\r\n${hostile}\r\n--XX--\r\n`,
      "multipart"
    ),
    makeStep({ url: `${API}/purge`, method: "PURGE" }),
  ];
  const server = await listen((_call, response) => reply(response, 200, {}));
  try {
    const { code, printed } = await play(
      makeProject(steps),
      {},
      { BASE_URL: server.base }
    );

    assert.equal(code, 0, printed);
    const sent = new URL(itemAt(server.received, 0).url, API);
    assert.equal(sent.pathname, url.pathname);
    assert.deepEqual([...sent.searchParams], [[hostile, hostile]]);
    assert.deepEqual(parse(itemAt(server.received, 0).body), {
      [hostile]: hostile,
    });
    assert.deepEqual(
      server.received
        .slice(1)
        .map(({ method, headers, body }) => [
          method,
          headers["content-type"],
          body,
        ]),
      [
        ...steps
          .slice(1, 5)
          .map(({ headers, body }) => ["POST", itemAt(headers, 0).value, body]),
        ["PURGE", undefined, ""],
      ]
    );
  } finally {
    await server.stop();
  }
});

test("a number from a response is sent in a header, which Playwright takes as text only", async () => {
  const server = await listen((_call, response) =>
    reply(response, 200, { id: 777_777 })
  );
  try {
    const steps = [
      makeStep({ url: `${API}/items`, response: { id: 123_456 } }),
      makeStep({
        url: `${API}/next`,
        headers: [{ name: "X-Item-Id", value: "123456" }],
      }),
    ];

    const { code, printed } = await play(
      makeProject(steps),
      {},
      { BASE_URL: server.base }
    );

    assert.equal(code, 0, printed);
    assert.equal(itemAt(server.received, 1).headers["x-item-id"], "777777");
  } finally {
    await server.stop();
  }
});

test("a chain that cannot be replayed sends nothing and says why", async () => {
  const id = "thing-4f9a2c7e11";
  const server = await listen((_call, response) => reply(response, 200, {}));
  try {
    const steps = [
      makeStep({ url: `${API}/a` }),
      {
        ...makeStep({ url: `${API}/`, method: "POST" }),
        responseBody: `1:{"id":"${id}"}`,
        leftOut: "Next.js Server Action",
      },
      makeStep({ url: `${API}/things/${id}` }),
    ];

    const { code, printed } = await play(
      makeProject(steps),
      {},
      { BASE_URL: server.base }
    );

    assert.equal(code, 1);
    assert.match(printed, /This chain cannot be replayed as recorded\./u);
    assert.equal(server.received.length, 0);
  } finally {
    await server.stop();
  }
});

test("a site that is down is reported without the headers of the request", async () => {
  const steps = [
    makeStep({
      url: `${API}/me`,
      headers: [{ name: "Authorization", value: "Bearer recorded" }],
    }),
  ];

  const { code, printed } = await play(
    makeProject(steps),
    { QADADDY_AUTHORIZATION: "Bearer live-token" },
    { BASE_URL: `http://127.0.0.1:${await freePort()}` }
  );

  assert.equal(code, 1);
  assert.match(printed, /ECONNREFUSED/u);
  assert.doesNotMatch(printed, /live-token/u);
});

// ---------- types ----------

test("the generated files pass a strict type check, with secrets redacted or not", async () => {
  const folder = nodePath.join(dir, "types");
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, nodePath.join(folder, "node_modules"));
  const token = {
    name: "Authorization",
    value: `Bearer ${jwt({ exp: 4_102_444_800 })}`,
  };
  const chains = [
    loadCsrfSteps(),
    loadCsrfSessionSteps(),
    loadApiKeySteps(),
    loadShareSteps(),
    loadActionSteps(),
    loadWriteSteps(),
    secretChain,
    [
      makeStep({
        url: `${API}/shapes`,
        response: {
          none: null,
          list: [],
          mixed: [1, "a"],
          deep: [{ a: [{ "b-c": true }] }],
          by: { 42: 1 },
          "@type": "x",
          empty: {},
        },
      }),
    ],
    [
      {
        ...makeStep({
          url: `${API}/raw`,
          method: "POST",
          headers: [{ name: "Content-Type", value: "application/json" }, token],
        }),
        body: "not json",
      },
    ],
  ];
  for (const [index, steps] of chains.entries()) {
    for (const redact of [true, false]) {
      writeFileSync(
        nodePath.join(folder, `chain-${index}-${redact}.spec.ts`),
        generatePlaywright(steps, correlate(steps).links, { redact })
      );
    }
  }
  writeFileSync(
    nodePath.join(folder, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
        skipLibCheck: true,
        module: "nodenext",
        types: [],
      },
      include: ["*.spec.ts"],
    })
  );

  const result = await ranOf(
    run(process.execPath, [
      nodePath.join(NODE_MODULES, "typescript/bin/tsc"),
      "-p",
      folder,
    ])
  );

  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
