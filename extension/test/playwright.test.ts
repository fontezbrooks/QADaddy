// The Playwright test: its text, and what it does when it runs. Here it runs against a stand-in for
// @playwright/test, so nothing has to be installed. demo/tests/playwright.spec.mjs runs it for real.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { generateTypeScript, howToRun } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { toSteps } from "../lib/har.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import {
  get,
  itemAt,
  jwt,
  listOf,
  loadActionSteps,
  loadApiKeySteps,
  loadCsrfSessionSteps,
  loadCsrfSteps,
  loadWriteSteps,
  makeStep,
  messageOf,
  parse,
  responseId,
  stringOf,
  there,
  fieldOf,
} from "./helpers.ts";
import { API, APP, ID, JSON_TYPE, generate } from "./playwright-shared.ts";
import { answer, asRecorded, play } from "./stand-in.ts";

const FORM_TYPE = {
  name: "Content-Type",
  value: "application/x-www-form-urlencoded",
};

declare global {
  var pwned: unknown;
}

// ---------- the file ----------

test("the demo chain becomes one test with one named step per request, and needs only @playwright/test", async () => {
  const text = generate(loadWriteSteps());

  const { tests, titles } = await play(text, {
    env: { QADADDY_AUTHORIZATION: "Bearer x" },
    reply: asRecorded(loadWriteSteps()),
  });

  assert.deepEqual(text.match(/from '.*'/gu), ["from '@playwright/test'"]);
  assert.equal(tests.length, 1);
  assert.deepEqual(titles, [
    "1. POST /api/assets",
    "2. POST /api/rooms",
    "3. POST /api/rooms/{rooms2.data.id}/assets",
  ]);
  assert.doesNotMatch(
    text,
    /\bfetch\(|jar/iu,
    "Playwright's own request context sends the requests and keeps the cookies"
  );
});

test("a step is written as a person would write it", () => {
  const text = generate(loadWriteSteps());

  assert.ok(
    text.includes(
      [
        '  const assets1 = await test.step("1. POST /api/assets", async () => {',
        `    const response = await request.post(\`\${BASE_URL}/api/assets\`, {`,
        '      headers: { Authorization: QADADDY_AUTHORIZATION, "Content-Type": "application/json" },',
        '      data: { type: "clock", name: "Lobby clock", timezone: "America/Chicago" },',
        "    }).catch(reasonOnly);",
        "    expect(response.status(), await refusal(response)).toBe(201);",
        "    const body = await response.json().catch(() => null);",
        '    expect(body?.data?.id ?? "", "data.id, which step 3 sends").not.toBe("");',
        '    expect(fieldChanges([body], {"data":{"id":"string","type":"string","name":"string","timezone":"string","createdAt":"string"}}, ""), "fields that changed since the recording").toEqual([]);',
        "    return body;",
        "  });",
      ].join("\n")
    ),
    text
  );
});

test("the run command names the file, what it needs and a place for each variable that must be set", () => {
  const steps = loadCsrfSteps();
  const { links } = correlate(steps);

  const run = howToRun("playwright", steps, links);
  const open = howToRun("playwright", steps, links, { redact: false });

  assert.deepEqual(run, {
    file: "chain.spec.ts",
    intro:
      "Save as chain.spec.ts in the test folder of your project and run with @playwright/test 1.50 or newer:",
    command: "QADADDY_PASSWORD='...' npx playwright test chain.spec.ts",
  });
  assert.equal(
    there(open, "how to run it").command,
    "npx playwright test chain.spec.ts"
  );
  assert.ok(
    generatePlaywright(steps, links).includes(
      `// ${run.intro}  ${run.command}\n`
    ),
    "the file has the same line"
  );
});

test("every fixture gives a file that runs against the recorded answers, with secrets redacted or not", async () => {
  const folder = new URL("fixtures/", import.meta.url);
  for (const name of readdirSync(folder)) {
    const steps = toSteps(
      listOf(
        get(
          parse(readFileSync(new URL(name, folder), "utf-8")),
          "log",
          "entries"
        ),
        name
      )
    );
    for (const redact of [true, false]) {
      const { sent, error } = await play(generate(steps, { redact }), {
        env: redact
          ? { QADADDY_PASSWORD: "p", QADADDY_AUTHORIZATION: "a" }
          : {},
        reply: asRecorded(steps),
      });

      assert.equal(error, null, name);
      assert.equal(sent.length, steps.filter(({ leftOut }) => !leftOut).length);
    }
  }
});

test("a recording with nothing to replay says so", () => {
  const leftOut = loadActionSteps().filter((step) => step.leftOut);

  assert.equal(generate([]), generateTypeScript([], []));
  assert.equal(generate(leftOut), generateTypeScript(leftOut, []));
  assert.equal(howToRun("playwright", leftOut, []), null);
});

// ---------- what each step checks ----------

test("each step checks the recorded status, an error too, and stops the chain at the step that answers another", async () => {
  const steps = [
    makeStep({ url: `${API}/a` }),
    { ...makeStep({ url: `${API}/gone` }), status: 404 },
    makeStep({ url: `${API}/c` }),
  ];
  const text = generate(steps);

  const good = await play(text, {
    reply: (_call, index) => answer(itemAt([200, 404, 200], index), ""),
  });
  const bad = await play(text, {
    reply: () => answer(200, "a response that worked"),
  });

  assert.equal(good.error, null);
  assert.equal(good.sent.length, 3);
  assert.equal(bad.sent.length, 2);
  assert.match(messageOf(bad.error), /Expected: 404\nReceived: 200/u);
  assert.doesNotMatch(
    messageOf(bad.error),
    /worked/u,
    "a success is not shown: it can hold a token"
  );
});

test("where a replay can rightly differ (a redirect, a 304, no answer) any success will do", async () => {
  for (const status of [302, 304, 0]) {
    const text = generate([{ ...makeStep({ url: `${API}/a` }), status }]);

    const good = await play(text, { reply: () => answer(204, "") });
    const bad = await play(text, { reply: () => answer(500, "It broke") });

    assert.equal(good.error, null);
    assert.match(messageOf(bad.error), /The server answered 500: It broke/u);
  }
});

test("a value a later step needs is checked where it is returned, and named with the steps that send it", async () => {
  const steps = [
    makeStep({
      url: `${API}/rooms`,
      method: "POST",
      response: { list: [{ "room-id": ID }] },
    }),
    makeStep({ url: `${API}/rooms/${ID}` }),
    makeStep({ url: `${API}/other` }),
    makeStep({ url: `${API}/rooms/${ID}/assets?again=${ID}` }),
  ];
  const text = generate(steps);

  for (const body of [
    {},
    { list: [] },
    { list: [{ "room-id": null }] },
    { list: [{ "room-id": "" }] },
    "null",
    [],
  ]) {
    const { sent, error } = await play(text, {
      reply: () => answer(200, body),
    });

    assert.equal(sent.length, 1);
    assert.match(
      messageOf(error),
      /^list\[0\]\["room-id"\], which steps 2 and 4 send\n/u
    );
  }
  assert.equal(
    there(text.match(/which steps? /gu), "the checks").length,
    1,
    "one value, one check"
  );
  assert.equal(
    there(text.match(/response\.json\(\)/gu), "the reads").length,
    1,
    "a response no step needs is not read"
  );
});

test('an answer that is nothing but an id gives it to the later steps, and is checked as "the response"', async () => {
  const steps = [
    makeStep({ url: `${API}/rooms`, method: "POST", response: ID }),
    makeStep({ url: `${API}/rooms/${ID}` }),
  ];

  const good = await play(generate(steps), {
    reply: () => answer(200, '"room-new0001"'),
  });
  const bad = await play(generate(steps), { reply: () => answer(200, '""') });

  assert.equal(itemAt(good.sent, 1).url, `${API}/rooms/room-new0001`);
  assert.match(messageOf(bad.error), /^the response, which step 2 sends\n/u);
});

test("a text whose content type an earlier answer gave is sent with the type of this run, and as it was recorded", async () => {
  const type = "application/vnd.api2+text";
  const steps = [
    makeStep({ url: `${API}/uploads`, response: { type } }),
    {
      ...makeStep({
        url: `${API}/raw`,
        method: "POST",
        headers: [{ name: "Content-Type", value: type }],
      }),
      body: "not {json}",
    },
  ];

  const { sent } = await play(generate(steps), {
    reply: () => answer(200, { type: "application/vnd.api3+text" }),
  });

  assert.deepEqual(
    [itemAt(sent, 1).headers, itemAt(sent, 1).data],
    [{ "Content-Type": "application/vnd.api3+text" }, "not {json}"]
  );
});

test("a new id of 0 is a value and is sent", async () => {
  const steps = [
    makeStep({ url: `${API}/items`, response: { id: 123_456 } }),
    makeStep({ url: `${API}/items/123456` }),
  ];

  const { sent, error } = await play(generate(steps), {
    reply: () => answer(200, { id: 0 }),
  });

  assert.equal(error, null);
  assert.equal(itemAt(sent, 1).url, `${API}/items/0`);
});

test("a success that is no longer JSON fails the value check, and is not shown", async () => {
  const steps = [
    makeStep({ url: `${API}/token`, response: { id: ID } }),
    makeStep({ url: `${API}/rooms/${ID}` }),
  ];

  const { sent, error } = await play(generate(steps), {
    reply: () => answer(200, "live_token_1"),
  });

  assert.equal(sent.length, 1);
  assert.match(messageOf(error), /^id, which step 2 sends\n/u);
  assert.doesNotMatch(messageOf(error), /live_token/u);
});

test("a refused request shows the answer of the server, and not the request", async () => {
  const steps = [
    makeStep({
      url: `${API}/me?api_key=recorded-key`,
      headers: [{ name: "Authorization", value: "Bearer recorded" }],
    }),
  ];

  const { error } = await play(generate(steps), {
    env: {
      QADADDY_AUTHORIZATION: "Bearer live-token",
      QADADDY_API_KEY: "live-key",
    },
    reply: () => answer(401, { error: "Not signed in" }),
  });

  assert.match(
    messageOf(error),
    /The server answered 401: \{"error":"Not signed in"\}/u
  );
  assert.doesNotMatch(messageOf(error), /live-/u);
});

const reply = () => {
  throw new Error(
    "apiRequestContext.get: connect ECONNREFUSED\nCall log:\n  - → GET https://api.example.com/me\n    - Authorization: Bearer live-token"
  );
};

test("a request that gets no answer fails with the reason only: Playwright adds the headers it sent", async () => {
  const steps = [
    makeStep({
      url: `${API}/me`,
      headers: [{ name: "Authorization", value: "Bearer recorded" }],
    }),
  ];

  const { error } = await play(generate(steps), {
    env: { QADADDY_AUTHORIZATION: "Bearer live-token" },
    reply,
  });

  assert.equal(messageOf(error), "apiRequestContext.get: connect ECONNREFUSED");
  assert.doesNotMatch(
    stringOf(get(error, "stack"), "its stack"),
    /live-token/u
  );
});

// ---------- linked values ----------

test("ids from this run are put into the path, the query, a JSON body, a form and a header with its scheme word", async () => {
  const recorded = {
    id: ID,
    number: 1_234_567,
    text: "7654321",
    gid: "gid://shop/Product/1234567",
    token: "abc123def456",
  };
  const live = {
    id: "room-new0001",
    number: 7_777_777,
    text: "8888888",
    gid: "gid://shop/Product/9&+",
    token: "new123new456",
  };
  const steps = [
    makeStep({
      url: `${API}/start`,
      method: "POST",
      response: { data: recorded },
    }),
    makeStep({
      url: `${API}/rooms/${recorded.id}?after=${encodeURIComponent(recorded.gid)}`,
      headers: [{ name: "Authorization", value: `Bearer ${recorded.token}` }],
    }),
    makeStep({
      url: `${API}/json`,
      method: "POST",
      headers: [JSON_TYPE],
      body: {
        a: [recorded.id],
        same: recorded.number,
        asText: String(recorded.number),
        asNumber: Number(recorded.text),
      },
    }),
    {
      ...makeStep({ url: `${API}/form`, method: "POST", headers: [FORM_TYPE] }),
      body: `x=1+2&product=${encodeURIComponent(recorded.gid)}`,
    },
  ];

  const text = generate(steps);
  const { sent, error } = await play(text, {
    reply: () => answer(200, { data: live }),
  });

  assert.equal(error, null);
  assert.equal(
    itemAt(sent, 1).url,
    `${API}/rooms/room-new0001?after=${encodeURIComponent(live.gid)}`
  );
  assert.deepEqual(itemAt(sent, 1).headers, {
    Authorization: "Bearer new123new456",
  });
  assert.deepEqual(itemAt(sent, 2).data, {
    a: ["room-new0001"],
    same: 7_777_777,
    asText: "7777777",
    asNumber: 8_888_888,
  });
  assert.equal(
    itemAt(sent, 3).data,
    `x=1+2&product=${encodeURIComponent(live.gid)}`
  );
  for (const value of Object.values(recorded)) {
    assert.ok(!text.includes(String(value)), `${value} is not in the file`);
  }
});

test("a number from a response is sent as text in a header", async () => {
  const steps = [
    makeStep({ url: `${API}/items`, response: { id: 123_456 } }),
    makeStep({
      url: `${API}/next`,
      headers: [{ name: "X-Item-Id", value: "123456" }],
    }),
  ];

  const { sent, error } = await play(generate(steps), {
    reply: () => answer(200, { id: 777_777 }),
  });

  assert.equal(error, null);
  assert.deepEqual(itemAt(sent, 1).headers, { "X-Item-Id": "777777" });
});

test("the ids of the demo recording are not in the file", () => {
  const steps = loadWriteSteps();

  const text = generate(steps);

  assert.ok(text.includes("data: { assetId: assets1.data.id }"));
  for (const step of steps.slice(0, 2)) {
    assert.ok(!text.includes(responseId(step)));
  }
});

// ---------- secrets, sign-in, cookies ----------

const variables = (text: string) =>
  text.match(/const \w+ = process\.env\.\w+ \?\? .*/gu);

test("secrets have the names the TypeScript script gives them, and none is in the file", () => {
  for (const load of [
    loadWriteSteps,
    loadCsrfSteps,
    loadCsrfSessionSteps,
    loadApiKeySteps,
    loadActionSteps,
  ]) {
    const steps = load();
    const { links } = correlate(steps);

    const text = generatePlaywright(steps, links);

    assert.deepEqual(
      variables(text),
      variables(generateTypeScript(steps, links))
    );
    assert.doesNotMatch(
      text,
      /demo-password|demo-token|session_token|[0-9a-f]{64}/u
    );
  }
});

test("a missing variable is asked for when the test runs, before it sends anything, and not when the file is loaded", async () => {
  const { tests, sent, error } = await play(generate(loadCsrfSteps()), {
    reply: () => answer(200, {}),
  });

  assert.equal(tests.length, 1, "the other tests of the project can still run");
  assert.equal(sent.length, 0);
  assert.match(
    messageOf(error),
    /Set the QADADDY_PASSWORD environment variable/u
  );
});

test("a sign-in sends QADADDY_PASSWORD and the recorded address, or QADADDY_EMAIL, and leaves the cookies to Playwright", async () => {
  const steps = loadCsrfSteps();
  const text = generate(steps);

  const plain = await play(text, {
    env: { QADADDY_PASSWORD: "typed" },
    reply: asRecorded(steps),
  });
  const other = await play(text, {
    env: { QADADDY_PASSWORD: "typed", QADADDY_EMAIL: "sam@example.com" },
    reply: asRecorded(steps),
  });

  assert.deepEqual(itemAt(plain.sent, 0).data, {
    email: "demo@example.com",
    password: "typed",
  });
  assert.deepEqual(itemAt(other.sent, 0).data, {
    email: "sam@example.com",
    password: "typed",
  });
  assert.ok(
    plain.sent.every(
      ({ headers }) =>
        !Object.keys(headers).some((name) => /^cookie$/iu.test(name))
    )
  );
});

test("a session older than the recording is read from QADADDY_COOKIE and sent on every step to its address only", async () => {
  const cookie = { name: "Cookie", value: "sid=recorded" };
  const steps = [
    makeStep({ url: `${API}/a`, headers: [cookie] }),
    makeStep({ url: `${API}/b` }),
    makeStep({ url: `${APP}/c` }),
  ];

  const { sent } = await play(generate(steps), {
    env: { QADADDY_COOKIE: "sid=live" },
    reply: () => answer(200, ""),
  });

  assert.deepEqual(
    sent.map(({ headers }) => headers.Cookie),
    ["sid=live", "sid=live", undefined]
  );
});

test("each address has its base URL, and Origin follows the one of the page", async () => {
  const steps = [
    makeStep({
      url: `${API}/a`,
      method: "POST",
      headers: [{ name: "Origin", value: APP }],
    }),
    makeStep({ url: "https://other.example.com/b" }),
  ];

  const { sent } = await play(generate(steps), {
    env: {
      BASE_URL: "http://localhost:1",
      BASE_URL_2: "http://localhost:2",
      BASE_URL_3: "http://localhost:3",
    },
    reply: () => answer(200, ""),
  });

  assert.deepEqual(
    sent.map(({ url }) => url),
    ["http://localhost:1/a", "http://localhost:2/b"]
  );
  assert.equal(itemAt(sent, 0).headers.Origin, "http://localhost:3");
});

test("a refused token that expired is named with its time and the way to pass a new one, and is not shown", async () => {
  const later = `Bearer ${jwt({ exp: Date.UTC(2100, 0, 1) / 1000 })}`;
  const expired = `Bearer ${jwt({ exp: Date.UTC(2026, 0, 2, 3, 4, 5) / 1000 })}`;
  const text = generate([
    makeStep({
      url: `${API}/me`,
      headers: [{ name: "Authorization", value: later }],
    }),
  ]);
  const failure = async (token: string, status: number): Promise<string> =>
    messageOf(
      await fieldOf(
        play(text, {
          env: { QADADDY_AUTHORIZATION: token },
          reply: () => answer(status, "no"),
        }),
        "error"
      )
    );

  assert.match(
    text,
    /missing\("QADADDY_AUTHORIZATION"\); \/\/ The recorded token expires at 2100-01-01T00:00:00Z\./u
  );
  for (const status of [401, 403]) {
    const message = await failure(expired, status);
    assert.match(
      message,
      /The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z\. Copy the Authorization header/u
    );
    assert.match(
      message,
      /QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test chain\.spec\.ts/u
    );
    assert.ok(!message.includes(itemAt(expired.split("."), 1)));
  }
  for (const [token, status] of [
    [expired, 500],
    [later, 401],
    ["Bearer opaque", 401],
  ] satisfies [string, number][]) {
    assert.doesNotMatch(await failure(token, status), /expired/u);
  }
});

test("each command in the Playwright test, the one for a new token too, names the file of the Playwright test", () => {
  const text = generate([
    makeStep({
      url: `${API}/me`,
      headers: [
        {
          name: "Authorization",
          value: `Bearer ${jwt({ exp: Date.UTC(2100, 0, 1) / 1000 })}`,
        },
      ],
    }),
  ]);

  assert.deepEqual(
    text.match(/QADADDY_AUTHORIZATION='.*?' npx playwright test [\w.]+/gu),
    [
      "QADADDY_AUTHORIZATION='...' npx playwright test chain.spec.ts",
      "QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test chain.spec.ts",
    ]
  );
});
