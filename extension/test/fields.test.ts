// The field checks of the Playwright test (lib/fields.ts): names and types, never values. Each case makes the
// test from a recorded answer and runs it against another one.

import assert from "node:assert/strict";
import { test } from "node:test";

import { correlate } from "../lib/correlate.ts";
import { parseFields } from "../lib/fields.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import type { Step } from "../lib/types.ts";
import { get, makeStep, messageOf, there, fieldOf } from "./helpers.ts";
import { answer, play } from "./stand-in.ts";

const API = "https://api.example.com";
const CHANGED = "fields that changed since the recording";
const ROOM = "e2fe888e-b0ad-48c1-b6a4-d3d28369bea6";
const CLOCK = "3ba58178-1f39-4887-9d7c-5839833a77d4";

const generate = (steps: Step[], options?: { skipFields?: string[] }): string =>
  generatePlaywright(steps, correlate(steps).links, options);

/** The differences the test reports when `recorded` was recorded and the server now answers `now`. Empty when it passes. */
const changes = async (
  recorded: unknown,
  now: unknown,
  options?: { skipFields?: string[] }
): Promise<string[]> => {
  const { error } = await play(
    generate([makeStep({ url: `${API}/x`, response: recorded })], options),
    { reply: () => answer(200, now) }
  );
  if (error === null) {
    return [];
  }
  const [title, ...lines] = messageOf(error).split("\n");
  assert.equal(title, CHANGED);
  return lines;
};

// ---------- the rules, one by one: [rule, recorded, now, what the test says] ----------

const RULES: [
  rule: string,
  recorded: unknown,
  now: unknown,
  expected: string[],
][] = [
  ["a text with another value", { a: "x" }, { a: "y" }, []],
  [
    "a text that became a number",
    { a: "5" },
    { a: 5 },
    ["a is number, recorded as string"],
  ],
  [
    "a number that became a text",
    { a: 5 },
    { a: "5" },
    ["a is string, recorded as number"],
  ],
  ["a whole number and a fraction", { a: 5 }, { a: 5.5 }, []],
  ["true and false", { a: true }, { a: false }, []],
  [
    "true that became 1",
    { a: true },
    { a: 1 },
    ["a is number, recorded as boolean"],
  ],
  ["a field that is gone", { a: 1, b: 2 }, { a: 1 }, ["b is missing"]],
  ["an empty text and 0 are values", { a: "x", b: 1 }, { a: "", b: 0 }, []],

  ["null, and now a value", { a: null }, { a: "x" }, []],
  ["null, and now an object", { a: null }, { a: { b: 1 } }, []],
  ["null, and now gone", { a: null }, {}, ["a is missing"]],
  [
    "a value, and now null",
    { data: { name: "x" } },
    { data: { name: null } },
    ["data.name is null, recorded as string"],
  ],

  [
    "an object with a new field",
    { a: { b: 1 } },
    { a: { b: 1, c: 2 }, d: 3 },
    [],
  ],
  [
    "an object that lost two fields",
    { a: { b: 1, c: 2, d: 3 } },
    { a: { c: 2 } },
    ["a.b is missing", "a.d is missing"],
  ],
  [
    "an object that is gone is named once",
    { a: { b: 1, c: 2 } },
    {},
    ["a is missing"],
  ],
  [
    "an object that became a list",
    { a: { b: 1 } },
    { a: [1] },
    ["a is list, recorded as object"],
  ],
  ["an empty object, and now a full one", { a: {} }, { a: { b: 1 } }, []],

  [
    "a lookup by id",
    { rooms: { [ROOM]: { name: "x" } } },
    { rooms: { [CLOCK]: { title: "y" } } },
    [],
  ],
  ["a lookup by number", { rooms: { 42: "x" } }, { rooms: {} }, []],
  [
    "a lookup by day",
    { days: { "2026-12-14": 3 } },
    { days: { "2026-12-16": 1 } },
    [],
  ],
  [
    "a lookup that became a list",
    { rooms: { [ROOM]: 1 } },
    { rooms: [1] },
    ["rooms is list, recorded as object"],
  ],

  ["an empty list, and now a full one", { a: [] }, { a: [{ b: 1 }] }, []],
  [
    "an empty list that became a text",
    { a: [] },
    { a: "" },
    ["a is string, recorded as list"],
  ],
  [
    "an empty list that became null",
    { a: [] },
    { a: null },
    ["a is null, recorded as list"],
  ],
  ["a list, and now empty", { a: [{ b: 1 }] }, { a: [] }, []],
  [
    "a list that became an object",
    { a: [1] },
    { a: { 0: 1 } },
    ["a is object, recorded as list"],
  ],
  [
    "a list whose items all lost a field",
    { a: [{ b: 1, c: 2 }] },
    { a: [{ b: 1 }, { b: 2 }] },
    ["a[].c is missing"],
  ],
  [
    "a list with items of another kind next to it",
    { a: [{ type: "clock", zone: "x" }] },
    {
      a: [
        { type: "video", url: "y" },
        { type: "clock", zone: "x" },
      ],
    },
    [],
  ],
  [
    "a list whose field has another type in every item",
    { a: [{ b: "x" }] },
    { a: [{ b: 1 }, { b: null }] },
    ["a[].b is number or null, recorded as string"],
  ],
  [
    "a list of texts that became numbers",
    { ids: ["x"] },
    { ids: [1, 2] },
    ["ids[] is number, recorded as string"],
  ],
  [
    "a list in a list",
    { a: [{ tags: [] }, { tags: [{ id: 1 }] }] },
    { a: [{ tags: [{ name: "x" }] }] },
    ["a[].tags[].id is missing"],
  ],
  [
    "an answer that is a list",
    [{ id: 1, b: 2 }],
    [{ id: 1 }],
    ["[].b is missing"],
  ],

  ["items of mixed types", { a: ["x", 1] }, { a: [true] }, []],
  ["one item null", { a: [null, { b: 1 }] }, { a: ["x"] }, []],
  [
    "a field that is mixed over the items",
    { a: [{ b: 1 }, { b: "x" }] },
    { a: [{ b: true }] },
    [],
  ],
  [
    "a field that is mixed over the items is still a field",
    { a: [{ b: 1 }, { b: "x" }] },
    { a: [{}] },
    ["a[].b is missing"],
  ],
  [
    "a field that one recorded item lacks",
    { a: [{ b: 1, c: 2 }, { b: 1 }] },
    { a: [{ b: 1 }] },
    [],
  ],

  [
    "an answer that is one value",
    5,
    '"x"',
    ["the response is string, recorded as number"],
  ],
  [
    "an answer that is an object, and now a list",
    { a: 1 },
    [1],
    ["the response is list, recorded as object"],
  ],
  [
    "an answer that is no longer JSON",
    { a: 1 },
    "<html>Sign in</html>",
    ["the response is not JSON, recorded as object"],
  ],
];

for (const [rule, recorded, now, expected] of RULES) {
  test(`${rule}: ${expected.length === 0 ? "passes" : expected.join(", ")}`, async () => {
    assert.deepEqual(await changes(recorded, now), expected);
    assert.deepEqual(
      await changes(recorded, recorded),
      [],
      "the recorded answer passes"
    );
  });
}

test("an ordinary name with a digit in it is checked, also a long one", async () => {
  for (const name of [
    "addressLine1",
    "sha256Checksum",
    "iso8601Timestamp",
    "oauth2ClientId",
    "@type",
    "$ref",
    "x-request-id",
    "_id",
  ]) {
    assert.deepEqual(await changes({ [name]: "x" }, {}), [
      `${name} is missing`,
    ]);
  }
});

test("names that are not field names make a lookup, and none of them is in the file", async () => {
  for (const name of [
    ROOM,
    "abcdefab-abcd-abcd-abcd-abcdefabcdef",
    "42",
    "2026-12-14",
    "ann@example.com",
    "Lobby clock",
    "l1wG7nsCYAPWjuV9RdYDkw6Cpcwl99Ox",
    "a.b",
    "é",
    "",
    `"\`\${1}`,
    "room:7",
  ]) {
    const text = generate([
      makeStep({ url: `${API}/x`, response: { by: { [name]: { a: 1 } } } }),
    ]);

    assert.ok(text.includes('{"by":"object"}'), name);
    assert.deepEqual(
      await changes({ by: { [name]: 1 } }, { by: {} }),
      [],
      name
    );
  }
});

test("an answer that is not JSON, is empty or was not delivered is not checked", async () => {
  const steps = ["<html></html>", "", null].map((responseBody) => ({
    ...makeStep({ url: `${API}/x` }),
    responseBody,
  }));
  const text = generate(steps);

  assert.doesNotMatch(text, /fieldChanges|response\.json/u);
  assert.equal(
    await fieldOf(
      play(text, { reply: () => answer(200, "anything") }),
      "error"
    ),
    null
  );
});

test("a recorded error is checked like any other answer", async () => {
  const text = generate([
    {
      ...makeStep({ url: `${API}/gone`, response: { error: "Not found" } }),
      status: 404,
    },
  ]);

  assert.equal(
    await fieldOf(
      play(text, { reply: () => answer(404, { error: "No such room" }) }),
      "error"
    ),
    null
  );
  assert.match(
    messageOf(
      await fieldOf(
        play(text, { reply: () => answer(404, { message: "x" }) }),
        "error"
      )
    ),
    /error is missing$/u
  );
});

test("a GraphQL error with status 200 fails at its own step", async () => {
  const steps = [
    makeStep({
      url: `${API}/graphql`,
      method: "POST",
      response: { data: { createPost: { title: "x" } } },
    }),
    makeStep({ url: `${API}/next` }),
  ];

  const { sent, error } = await play(generate(steps), {
    reply: () => answer(200, { errors: [{ message: "No" }], data: null }),
  });

  assert.equal(sent.length, 1);
  assert.equal(
    messageOf(error),
    `${CHANGED}\ndata is null, recorded as object`
  );
});

test("a failure holds names and types, and no value", async () => {
  const secret = "live-token-123456";
  const steps = [
    makeStep({
      url: `${API}/x`,
      response: {
        token: "recorded-token-1",
        list: [{ id: 1 }],
        by: { [ROOM]: 1 },
      },
    }),
  ];

  const { error } = await play(generate(steps), {
    reply: () =>
      answer(200, {
        token: { value: secret },
        list: [{ id: secret }],
        by: secret,
        [secret]: 1,
      }),
  });

  assert.deepEqual(messageOf(error).split("\n").slice(1), [
    "token is object, recorded as string",
    "list[].id is string, recorded as number",
    "by is string, recorded as object",
  ]);
});

// ---------- answers that must not fail ----------

const poll = (response: unknown): Step =>
  makeStep({ url: `${API}/jobs/7`, response });

test("the same call with two different answers in the recording: only what both have is checked", async () => {
  const steps = [
    poll({ status: "pending", result: null }),
    poll({ status: "done", result: { url: "x" }, took: 5 }),
  ];
  const run = (...answers: unknown[]) =>
    play(generate(steps), {
      reply: (_call, index) => answer(200, answers[index]),
    }).then(({ error }) =>
      error === null || error === undefined
        ? null
        : (get(error, "message") ?? null)
    );

  assert.equal(
    await run(
      { status: "pending", result: null },
      { status: "pending", result: null }
    ),
    null,
    "the replay asks sooner than the person did"
  );
  assert.equal(
    await run(
      { status: "done", result: { url: "x" }, took: 5 },
      { status: "done", result: { url: "x" }, took: 5 }
    ),
    null
  );
  assert.equal(
    await run({ result: null }, {}),
    `${CHANGED}\nstatus is missing`
  );
});

const ask = (more: Partial<Step>, response: unknown): Step => ({
  ...makeStep({ url: `${API}/x`, method: "POST", body: { q: 1 }, response }),
  ...more,
});

test("a call counts as the same only with the same method, address, body and status", async () => {
  for (const more of [
    { method: "PUT" },
    { url: `${API}/y` },
    { body: '{"q":2}' },
    { status: 201 },
  ]) {
    const steps = [ask({}, { a: 1, b: 2 }), ask(more, { a: 1 })];

    const { error } = await play(generate(steps), {
      reply: () => answer(200, { a: 1 }),
    });

    assert.match(messageOf(error), /\nb is missing$/u, JSON.stringify(more));
  }
});

test("a redirect with a JSON body is not checked, because the test sees the answer it leads to, and a 304 is", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    assert.doesNotMatch(
      generate([
        { ...makeStep({ url: `${API}/x`, response: { a: 1 } }), status },
      ]),
      /fieldChanges/u
    );
  }

  assert.match(
    generate([
      { ...makeStep({ url: `${API}/x`, response: { a: 1 } }), status: 304 },
    ]),
    /fieldChanges\(\[body\]/u
  );
});

test("an answer of which nothing is known is not checked", () => {
  assert.doesNotMatch(
    generate([{ ...makeStep({ url: `${API}/x` }), responseBody: "null" }]),
    /fieldChanges|response\.json/u
  );
});

test("PHP writes an empty object as []: a full object later is no change", async () => {
  assert.deepEqual(
    await changes({ settings: [] }, { settings: { theme: "dark" } }),
    []
  );
  assert.deepEqual(
    await changes(
      { settings: [], list: [1] },
      { settings: [], list: { 0: 1 } }
    ),
    ["list is object, recorded as list"]
  );
});

test("objects kept under their own id or name are a lookup, whatever the id looks like", async () => {
  assert.deepEqual(
    await changes(
      { users: { ann: { id: "ann", age: 5 } } },
      { users: { bob: { id: "bob", age: 5 } } }
    ),
    []
  );
  assert.deepEqual(
    await changes(
      { user: { name: "ann", role: "x" } },
      { user: { name: "bob" } }
    ),
    ["user.role is missing"],
    "an ordinary object is not"
  );
  assert.deepEqual(
    await changes(
      { room: { type: "room", size: 1 } },
      { room: { type: "room" } }
    ),
    ["room.size is missing"],
    "nor one that says what it is"
  );
});

// Each of these names a record. Any other one, such as a title, can be the same text as its key by chance.
for (const field of ["id", "key", "name", "slug", "username"]) {
  test(`objects kept under their own "${field}" are a lookup, in which another run has other names`, async () => {
    assert.deepEqual(
      await changes(
        { by: { ann: { [field]: "ann" } } },
        { by: { bob: { [field]: "bob" } } }
      ),
      []
    );
  });
}

test('objects kept under their own "title" are no lookup, so each of them is looked for', async () => {
  assert.deepEqual(
    await changes(
      { by: { ann: { title: "ann" } } },
      { by: { bob: { title: "bob" } } }
    ),
    ["by.ann is missing"]
  );
});

test("a field name that every object has by itself is looked for in the answer", async () => {
  assert.deepEqual(await changes({ constructor: "x", toString: "y" }, {}), [
    "constructor is missing",
    "toString is missing",
  ]);
  assert.deepEqual(
    await changes(JSON.parse('{"__proto__":{"a":1},"b":1}'), { b: 1 }),
    []
  );
});

// ---------- fields not to check ----------

test("a field that is left out is not checked, with all below it, in every step", async () => {
  const recorded = {
    data: {
      image: "x",
      owner: { name: "y", id: 1 },
      list: [{ url: "z", id: 1 }],
    },
  };
  const leave = (...skipFields: string[]) =>
    changes(recorded, { data: { owner: {}, list: [{}] } }, { skipFields });

  assert.deepEqual(await leave(), [
    "data.image is missing",
    "data.owner.name is missing",
    "data.owner.id is missing",
    "data.list[].url is missing",
    "data.list[].id is missing",
  ]);
  assert.deepEqual(await leave("data.image", "data.owner", "data.list[].url"), [
    "data.list[].id is missing",
  ]);
  assert.deepEqual(await leave("data.image", "data.owner", "data.list[]"), []);
  assert.deepEqual(await leave("data"), []);
  assert.deepEqual(
    await leave("image", "data.ima", "data.image.x", "data.owner", "data.list"),
    ["data.image is missing"],
    "a path is whole"
  );
});

test("every path a failure prints can be left out", async () => {
  for (const [, recorded, now, expected] of RULES) {
    const skipFields = expected.map((line) => line.replace(/ is .*/u, ""));
    assert.deepEqual(
      await changes(recorded, now, { skipFields }),
      [],
      skipFields.join(",")
    );
  }
});

test('with "the response" left out there is no field check, and the file is as it was before there were any', () => {
  const steps = [
    makeStep({ url: `${API}/rooms`, response: { data: { id: ROOM } } }),
    makeStep({ url: `${API}/rooms/${ROOM}`, response: { a: 1 } }),
  ];
  const text = generate(steps, { skipFields: ["the response"] });

  assert.doesNotMatch(text, /fieldChanges|toEqual/u);
  assert.equal(
    there(text.match(/response\.json\(\)/gu), "the reads").length,
    1,
    "read for the linked id only"
  );
});

test("the text of the box is split at commas", () => {
  assert.deepEqual(
    parseFields(" data.image , data[].url,, the response ,data.image"),
    ["data.image", "data[].url", "the response"]
  );
  assert.deepEqual(parseFields(""), []);
});
