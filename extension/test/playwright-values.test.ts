// The Playwright test: steps that are left out, recorded values that must stay data, and the time limit.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generatePlaywright } from "../lib/playwright.ts";
import type { Step } from "../lib/types.ts";
import { itemAt, loadActionSteps, makeStep, messageOf } from "./helpers.ts";
import { API, APP, ID, JSON_TYPE, generate } from "./playwright-shared.ts";
import { answer, asRecorded, play } from "./stand-in.ts";

// ---------- left-out steps ----------

test("a left-out step sends nothing and is a skipped step at its place", async () => {
  const steps = loadActionSteps();
  const text = generate(steps);

  const { titles, skipped, sent } = await play(text, {
    env: { QADADDY_PASSWORD: "p" },
    reply: asRecorded(steps),
  });

  assert.equal(sent.length, 15);
  assert.equal(titles.length, 15);
  assert.equal(skipped.length, 3);
  assert.match(
    itemAt(skipped, 2),
    /^13\. Left out: POST \/ \(Next\.js Server Action/u
  );
  assert.ok(
    text.indexOf('"12. ') < text.indexOf('"13. Left out') &&
      text.indexOf('"13. Left out') < text.indexOf('"14. ')
  );
});

test("a chain that cannot be replayed fails with the reason before its first request", async () => {
  const steps = [
    makeStep({ url: `${API}/a` }),
    {
      ...makeStep({ url: `${APP}/`, method: "POST" }),
      responseBody: `1:{"id":"${ID}"}`,
      leftOut: "Next.js Server Action",
    },
    makeStep({ url: `${API}/rooms/${ID}` }),
  ];

  const { sent, error } = await play(generate(steps), {
    reply: () => answer(200, ""),
  });

  assert.equal(sent.length, 0);
  assert.match(
    messageOf(error),
    /^This chain cannot be replayed as recorded\.\nStep 3 .* step 2 is left out/u
  );
});

// ---------- recorded values are data ----------

const HOSTILE = `'"\`\${globalThis.pwned = 1}\\ \r\n */ // </script>`;

test("quotes, backticks, ${, backslashes and line breaks in any recorded value arrive unchanged", async () => {
  const boundary = "XX";
  const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="password"\r\n\r\nrecorded\r\n--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\n${HOSTILE}\r\n--${boundary}--\r\n`;
  const url = new URL(`${API}/it's/\`\${globalThis.pwned = 1}\`/x`);
  url.searchParams.set(HOSTILE, HOSTILE);
  const steps = [
    makeStep({
      url: url.href,
      method: "POST",
      headers: [JSON_TYPE, { name: "X-Note", value: `'"\`\${1}\\` }],
      body: { [HOSTILE]: [HOSTILE], operationName: HOSTILE },
      response: { [HOSTILE]: ID },
    }),
    {
      ...makeStep({
        url: `${API}/raw`,
        method: "POST",
        headers: [{ name: "Content-Type", value: "text/plain" }],
      }),
      body: HOSTILE,
    },
    {
      ...makeStep({
        url: `${API}/multi`,
        method: "POST",
        headers: [
          {
            name: "Content-Type",
            value: `multipart/form-data; boundary=${boundary}`,
          },
        ],
      }),
      body: multipart,
    },
    makeStep({ url: `${API}/use/${ID}` }),
  ];

  const { sent, error } = await play(generate(steps), {
    env: { QADADDY_PASSWORD: "typed" },
    reply: asRecorded(steps),
  });

  assert.equal(error, null);
  assert.equal(globalThis.pwned, undefined);
  assert.equal(new URL(itemAt(sent, 0).url).searchParams.get(HOSTILE), HOSTILE);
  assert.equal(new URL(itemAt(sent, 0).url).pathname, url.pathname);
  assert.equal(itemAt(sent, 0).headers["X-Note"], `'"\`\${1}\\`);
  assert.deepEqual(itemAt(sent, 0).data, {
    [HOSTILE]: [HOSTILE],
    operationName: HOSTILE,
  });
  assert.equal(itemAt(sent, 1).data, HOSTILE);
  assert.equal(itemAt(sent, 2).data, multipart.replace("recorded", "typed"));
  assert.equal(itemAt(sent, 3).url, `${API}/use/${ID}`);
});

test("a text body sent as application/json is passed as bytes, because Playwright would quote it", async () => {
  const raw = (body: string, type: string): Step => ({
    ...makeStep({
      url: `${API}/raw`,
      method: "POST",
      headers: [{ name: "content-type", value: type }],
    }),
    body,
  });
  const steps = [
    raw("not {json}", "Application/json; charset=utf-8"),
    raw('"text"', "application/json"),
    raw('{"a":1}\n{"b":2}\n', "application/x-ndjson"),
  ];

  const { sent } = await play(generate(steps), {
    reply: () => answer(200, ""),
  });

  assert.ok(Buffer.isBuffer(itemAt(sent, 0).data));
  assert.equal(String(itemAt(sent, 0).data), "not {json}");
  assert.equal(itemAt(sent, 1).data, '"text"');
  assert.equal(itemAt(sent, 2).data, '{"a":1}\n{"b":2}\n');
});

test("every method is sent, also one Playwright has no function for, and a step without headers or body has no options", async () => {
  const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "PROPFIND"];
  const text = generate(
    methods.map((method) => makeStep({ url: `${API}/a`, method }))
  );

  const { sent } = await play(text, { reply: () => answer(200, "") });

  assert.deepEqual(
    sent.map(({ method }) => method),
    methods
  );
  assert.ok(
    text.includes(`await request.get(\`\${BASE_URL}/a\`).catch(reasonOnly);`)
  );
});

test("a GraphQL step is named after its operation", async () => {
  const steps = [
    makeStep({
      url: `${API}/graphql`,
      method: "POST",
      headers: [JSON_TYPE],
      body: {
        operationName: "CreatePost",
        query: "mutation CreatePost { id }",
      },
    }),
  ];

  const { titles } = await play(generate(steps), {
    reply: () => answer(200, ""),
  });

  assert.deepEqual(titles, ["1. POST /graphql CreatePost"]);
});

// ---------- the time limit ----------

const manySteps = (count: number): Step[] =>
  Array.from({ length: count }, (_, at) =>
    makeStep({
      url: `https://api.example.com/things/${at}x`,
      response: { a: 1 },
    })
  );

test("a test of up to 30 calls has the time limit of Playwright, and a longer one a limit that grows with its calls", () => {
  assert.doesNotMatch(generatePlaywright(manySteps(30), []), /setTimeout/u);
  for (const [count, wanted] of [
    [31, "92_000"],
    [100, "230_000"],
    [400, "830_000"],
  ] satisfies [number, string][]) {
    assert.ok(
      generatePlaywright(manySteps(count), []).includes(
        `  test.setTimeout(test.info().timeout && Math.max(test.info().timeout, ${wanted}));\n`
      ),
      String(count)
    );
  }
});

test("a step that is left out counts for no time", () => {
  const steps = [
    ...manySteps(30),
    { ...makeStep({ url: "https://api.example.com/page" }), leftOut: "a page" },
  ];
  assert.doesNotMatch(generatePlaywright(steps, []), /setTimeout/u);
});

test("the limit of a long test is never lower than the one of the project, and none stays none", async () => {
  const steps = manySteps(31);
  for (const [timeout, wanted] of [
    [30_000, 92_000],
    [600_000, 600_000],
    [0, 0],
  ] satisfies [number, number][]) {
    const { limits, error } = await play(generatePlaywright(steps, []), {
      reply: asRecorded(steps),
      timeout,
    });

    assert.equal(error, null);
    assert.deepEqual(limits, [wanted]);
  }
});
