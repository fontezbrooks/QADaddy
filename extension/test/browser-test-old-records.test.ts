// The browser test for calls that have one name, and for records that were there before the recording.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry } from "../lib/types.ts";
import {
  ID,
  OTHER_ID,
  SITE,
  at,
  byText,
  call,
  click,
  doneIn,
  fill,
  inRow,
  open,
  room,
  textOf,
  waits,
} from "./browser-recordings.ts";
import type { More } from "./browser-recordings.ts";
import { itemAt, there } from "./helpers.ts";

// ---------- calls with one name ----------

/** What tells each call after `click` from the others of its name, as [{ like, unlike }], with the ids of records as they stand in the code. */
const toldApart = (script: string) =>
  [
    ...script.matchAll(
      /like: (?<like>\{.*?\}), unlike: (?<unlike>\[.*?\]) \}/gu
    ),
  ].map(([, like, unlike]) => [like, unlike]);
const ask = (
  seconds: number,
  variables: unknown,
  data: unknown = {},
  more: More = {}
): Entry =>
  call(seconds, "POST", "/graphql", {
    body: {
      operationName: "Cards",
      query: "query Cards { cards }",
      variables,
      ...more,
    },
    response: { data },
  });

test("two calls with one name are told apart by the fewest variables that stay the same, and never by a date, a random value or a cursor", () => {
  const text = textOf(
    [
      ask(
        5,
        {
          at: "2026-12-16T18:00:00Z",
          run: "a1b2c3d4e5f6",
          kind: "list",
          size: 10,
          page: { after: "abc" },
        },
        { cards: [] }
      ),
      ask(
        5.1,
        {
          at: "2026-12-16T18:00:01Z",
          run: "b1b2c3d4e5f6",
          kind: "count",
          size: 20,
          page: { after: "def" },
        },
        { cards: 7 }
      ),
    ],
    [open(1), click(4.9, "Show")]
  );

  assert.deepEqual(toldApart(text), [
    ['{"variables.kind":"list"}', '[{"variables.kind":"count"}]'],
    ['{"variables.kind":"count"}', '[{"variables.kind":"list"}]'],
  ]);
  assert.match(
    text,
    /if \(!calls\.guessed\.has\(response\)\) expect\(fieldChanges/u
  );
  assert.match(text, /checks the 2 calls behind/u);
});

test("a variable that one of the two does not send tells them apart too, and a long text stands in the test as a number", () => {
  const long = `query Cards { cards ${"x".repeat(80)} }`;
  const told = toldApart(
    textOf(
      [ask(5, { filter: "open" }, { cards: [] }), ask(5.1, {}, { cards: 7 })],
      [open(1), click(4.9, "Show")]
    )
  );
  const [[first], [second]] = [itemAt(told, 0), itemAt(told, 1)];
  const texts = toldApart(
    textOf(
      [ask(5, {}, { cards: [] }), ask(5.1, {}, { cards: 7 }, { query: long })],
      [open(1), click(4.9, "Show")]
    )
  );

  assert.deepEqual(
    [first, second],
    ['{"variables.filter":"open"}', '{"variables.filter":""}']
  );
  assert.match(itemAt(itemAt(texts, 1), 0), /^\{"query":"#\d+"\}$/u);
});

test("one call is told from those of its name that the page sent before, and nth counts only the ones that look the same", () => {
  const text = textOf(
    [
      ask(1.5, { kind: "list" }),
      ask(1.6, { kind: "count" }),
      ask(5, { kind: "count" }),
      ask(9, { kind: "list" }),
    ],
    [open(1), click(4.9, "Again"), click(8.9, "List")]
  );

  assert.match(
    doneIn(text, 'Click "Again"'),
    /nth: 2, isRead: true, like: \{"variables\.kind":"count"\}/u
  );
  assert.match(
    doneIn(text, 'Click "List"'),
    /nth: 2, isRead: true, like: \{"variables\.kind":"list"\}/u
  );
});

const cardsOf = (seconds: number, id: string, data: unknown): Entry =>
  ask(seconds, { id }, data);

test("an id of this run tells nothing apart, and the id of a record that was there before does so by its variable", () => {
  const made = textOf(
    [
      call(2, "POST", "/api/rooms", {
        status: 201,
        response: { data: { id: ID } },
      }),
      cardsOf(5, ID, { cards: [] }),
      cardsOf(5.1, "x", { cards: 7 }),
    ],
    [open(1), click(1.9, "Make"), click(4.9, "Show")]
  );
  const old = textOf(
    [
      listOf(1.5, "/api/rooms", { id: ID }, { id: OTHER_ID }),
      cardsOf(5, ID, { cards: [] }),
      cardsOf(5.1, OTHER_ID, { cards: 7 }),
    ],
    [open(1), click(4.9, "Show", inRow(byText(ID)))]
  );

  assert.deepEqual(toldApart(made), []);
  assert.deepEqual(toldApart(old), [
    ['{"variables.id":QADADDY_ROOM_ID}', `[{"variables.id":"${OTHER_ID}"}]`],
    [`{"variables.id":"${OTHER_ID}"}`, '[{"variables.id":QADADDY_ROOM_ID}]'],
  ]);
});

test("when nothing tells two calls apart, both are awaited, only what both answers have is checked, and a comment says so", () => {
  const text = textOf(
    [
      call(2, "POST", "/api/rooms", {
        status: 201,
        response: { data: [{ id: ID }, { id: OTHER_ID }] },
      }),
      ask(5, { id: ID }, { name: "x", cards: [] }),
      ask(5.1, { id: OTHER_ID }, { name: "y", cards: 7 }),
    ],
    [open(1), click(1.9, "Make"), click(4.9, "Show")]
  );

  assert.deepEqual(waits(text)['Click "Show"'], [
    "POST /graphql Cards",
    "POST /graphql Cards",
  ]);
  assert.equal(
    there(
      text.match(
        /\/\/ Not checked: fields that only some of the answers have\./gu
      ),
      "the notes"
    ).length,
    2
  );
  assert.equal(
    there(
      doneIn(text, "2. POST /graphql Cards").match(
        /fieldChanges\(\[body\], (?<shape>.*), ""\)/u
      ),
      "the field check"
    )[1],
    '{"data":{"name":"string","cards":"any"}}'
  );
});

const answered = (seconds: number, status: number): Entry => ({
  ...ask(seconds, { at: at(seconds) }),
  response: { status, content: { mimeType: "text/plain", text: "ok" } },
});

test("when nothing tells two calls apart that were answered differently, any of the recorded statuses will do, and no field is checked", () => {
  const text = textOf(
    [answered(5, 200), answered(5.1, 202)],
    [open(1), click(4.9, "Show")]
  );

  assert.ok(
    text.includes(
      "expect([200,202], await refusal(response)).toContain(response.status());"
    ),
    text
  );
  assert.doesNotMatch(text, /fieldChanges/u);
});

test("no secret tells calls apart, also one under a plain name that was typed into a password field", () => {
  const events = [
    open(1),
    fill(2, "Pin", "9-8-7-6", { isPassword: true, field: "pin" }),
    click(4.9, "Show"),
  ];
  for (const redact of [true, false]) {
    const text = textOf(
      [
        ask(5, { pin: "9-8-7-6", apiKey: "one" }, { cards: [] }),
        ask(5.1, { pin: "", apiKey: "two" }, { cards: 7 }),
      ],
      events,
      { redact }
    );
    assert.deepEqual(toldApart(text), []);
    // with the secrets kept, the recorded value is only the default of its variable
    assert.deepEqual(
      text.split("\n").filter((line) => line.includes("9-8-7-6")),
      redact
        ? []
        : ['  const QADADDY_PIN = process.env.QADADDY_PIN ?? "9-8-7-6";']
    );
  }
});

const list = (seconds: number): Entry =>
  ask(seconds, {
    at: `2026-12-16T18:00:0${Math.floor(seconds)}Z`,
    kind: "list",
  });

const ping = (seconds: number, n: number): Entry =>
  call(seconds, "POST", "/api/ping", { body: { n } });

test("a refresh and a timer are recognised when only a date, a random value or a count differs", () => {
  const refreshed = textOf(
    [list(1.5), call(5, "POST", "/api/save"), list(5.1)],
    [open(1), click(4.9, "Save")]
  );
  const timed = textOf(
    [ping(6, 1), ping(11, 2), ping(16, 3), call(16.1, "POST", "/api/save")],
    [open(1), click(15.9, "Save")]
  );

  assert.deepEqual(waits(refreshed)['Click "Save"'], ["POST /api/save"]);
  assert.match(refreshed, /1 refresh after a write/u);
  assert.deepEqual(waits(timed)['Click "Save"'], ["POST /api/save"]);
});

// ---------- records that were there before ----------

test("an opened address with a record that may be new says so", () => {
  const entries = [
    listOf(1.5, "/api/rooms", { id: OTHER_ID }),
    call(5, "POST", "/api/visited", { body: { page: "/rooms" } }),
    listOf(5.5, "/api/rooms", { id: ID }, { id: OTHER_ID }),
  ];

  const text = textOf(entries, [
    open(1),
    click(4.9, "Go"),
    open(30, `${SITE}/rooms/${ID}`),
  ]);

  assert.match(
    text,
    /\/\/ This record was first seen after a write, .*\n\s*await page\.goto\(`\$\{BASE_URL\}\/rooms\/\$\{encodeURIComponent\(QADADDY_ROOM_ID\)\}`\);/u
  );
});

test("a secret that was typed and stands in an opened address too has one variable", () => {
  const text = textOf(
    [call(3, "POST", "/api/sign-in", { body: { password: "hunter22-x" } })],
    [
      open(1),
      fill(2, "Password", "hunter22-x", {
        field: "password",
        isPassword: true,
      }),
      click(2.9, "Sign in"),
      open(30, `${SITE}/welcome?password=hunter22-x`),
    ]
  );

  assert.equal(text.match(/const QADADDY_PASSWORD\w* = /gu)?.length, 1);
  assert.ok(
    text.includes(
      `/welcome?password=\${encodeURIComponent(QADADDY_PASSWORD)}\``
    ),
    text
  );
});

/** The variables for records at the top of a test, as { name: recorded id }. */
const recordsIn = (script: string) =>
  Object.fromEntries(
    [
      ...script.matchAll(
        /^ {2}const (?<constant>\w+) = recordId\("(?<variable>\w+)", "(?<recorded>.*)"\);$/gmu
      ),
    ].map(([, name, read, id]) => {
      assert.equal(name, read);
      return [there(name, "the name of a record"), id];
    })
  );
/** The code of a test without its comments, the titles of its steps and the variables at the top. */
const codeOf = (script: string): string =>
  script
    .split("\n")
    .filter((line) => !/^\s*\/\/|= recordId\(/u.test(line))
    .map((line) => line.replace(/test\.step\("(?:[^"\\]|\\.)*"/u, "test.step("))
    .join("\n");
const listOf = (seconds: number, path: string, ...records: unknown[]): Entry =>
  call(seconds, "GET", path, { response: { data: records } });

test("a record that was there before is one variable, with the recorded id as its default, in all rows and addresses", () => {
  const entries = [
    listOf(1.5, "/api/rooms", { id: ID }),
    call(5.1, "GET", `/api/rooms/${ID}`),
    call(9.1, "DELETE", `/api/rooms/${ID}/assets/${OTHER_ID}`),
  ];
  const text = textOf(entries, [
    open(1),
    click(5, "Open", inRow(byText(ID))),
    click(
      9,
      "Remove",
      inRow({ kind: "tr", in: "data-id", isOwn: true, id: ID })
    ),
    open(30, `${SITE}/rooms/${ID}?from=${ID}#/rooms/${ID}/edit`),
  ]);

  assert.deepEqual(recordsIn(text), {
    QADADDY_ROOM_ID: ID,
    QADADDY_ASSET_ID: OTHER_ID,
  });
  assert.doesNotMatch(codeOf(text), new RegExp(`${ID}|${OTHER_ID}`, "u"));
  for (const part of [
    `filter({ hasText: \`\${QADADDY_ROOM_ID}\` })`,
    `locator(\`tr[data-id*="\${QADADDY_ROOM_ID}"]\`)`,
    `\`GET \${BASE_URL}/api/rooms/\${encodeURIComponent(QADADDY_ROOM_ID)}\``,
    `\`DELETE \${BASE_URL}/api/rooms/\${encodeURIComponent(QADADDY_ROOM_ID)}/assets/\${encodeURIComponent(QADADDY_ASSET_ID)}\``,
    `page.goto(\`\${BASE_URL}/rooms/\${encodeURIComponent(QADADDY_ROOM_ID)}?from=\${encodeURIComponent(QADADDY_ROOM_ID)}#/rooms/\${encodeURIComponent(QADADDY_ROOM_ID)}/edit\`)`,
  ]) {
    assert.ok(text.includes(part), `${part}\n${text}`);
  }
  assert.match(
    text,
    /showRow\(row, page\.locator\("li"\), 1, "QADADDY_ROOM_ID"\)/u,
    "a row that is not there can name its variable"
  );
});

const graphql = (path: string, value: unknown): Entry =>
  call(1.5, "POST", "/graphql", {
    body: { operationName: "L", query: "query L { x }" },
    response: { data: { [path]: value } },
  });

const nameIn = (entry: Entry, ...more: Entry[]): string =>
  Object.keys(
    recordsIn(
      textOf([entry, ...more], [open(1), click(5, "Open", inRow(byText(ID)))])
    )
  ).join(",");

test("the variable of a record is named after the address or the list it stands in", () => {
  assert.equal(
    nameIn(listOf(1.5, "/api/categories", { id: ID })),
    "QADADDY_CATEGORY_ID"
  );
  assert.equal(
    nameIn(listOf(1.5, "/api/v2/addresses", { id: ID })),
    "QADADDY_ADDRESS_ID"
  );
  assert.equal(
    nameIn(listOf(1.5, "/api/team-members", { id: ID })),
    "QADADDY_TEAM_MEMBER_ID"
  );
  assert.equal(
    nameIn(listOf(1.5, "/api/search", { ownerId: ID })),
    "QADADDY_OWNER_ID"
  );
  assert.equal(
    nameIn(graphql("meetingRooms", { edges: [{ node: { id: ID } }] })),
    "QADADDY_MEETING_ROOM_ID"
  );
  assert.equal(
    nameIn(graphql("items", [{ id: ID }])),
    "QADADDY_RECORD_ID",
    "no word says what it is"
  );
  assert.equal(
    nameIn(
      listOf(1.5, "/api/search", { id: ID }),
      call(5.1, "GET", `/api/clocks/${ID}`)
    ),
    "QADADDY_CLOCK_ID",
    "an address says it best"
  );
});

test("two records never share a name, nor does a record and a secret, and the names are the same each time", () => {
  const entries = [
    call(1.2, "POST", "/api/sign-in", {
      body: {
        email: "a@example.com",
        password: "pass-1234",
        tokenId: "tok-123",
      },
    }),
    listOf(1.5, "/api/rooms", { id: ID }, { id: OTHER_ID }),
    listOf(1.6, "/api/tokens", { id: "key1234567890" }),
  ];
  const make = () =>
    textOf(entries, [
      open(1),
      click(5, "Open", inRow(byText(OTHER_ID))),
      click(9, "Open", inRow(byText(ID))),
      click(13, "Use", inRow(byText("key1234567890"))),
    ]);

  assert.deepEqual(recordsIn(make()), {
    QADADDY_ROOM_ID: OTHER_ID,
    QADADDY_ROOM_ID_2: ID,
    QADADDY_TOKEN_ID: "key1234567890",
  });
  assert.equal(make(), make());
  const sent = textOf(
    [...entries, call(17.1, "GET", "/api/me?tokenId=tok-123")],
    [
      open(1),
      click(5, "Use", inRow(byText("key1234567890"))),
      open(17, `${SITE}/?tokenId=tok-123`),
    ]
  );
  assert.match(
    sent,
    /const QADADDY_TOKEN_ID = process\.env\.QADADDY_TOKEN_ID \?\? missing/u
  );
  assert.deepEqual(recordsIn(sent), { QADADDY_TOKEN_ID_2: "key1234567890" });
});

test("an id is written into an address the way it was recorded there, and as it is into a row", () => {
  const id = "Z2lkOi8vcm9vbS8x==";
  const text = textOf(
    [
      listOf(1.5, "/api/rooms", { id }),
      call(5.1, "GET", `/api/rooms/${id}`),
      call(9.1, "GET", `/api/rooms/${encodeURIComponent(id)}`),
    ],
    [
      open(1),
      click(5, "Open", inRow(byText(id))),
      click(9, "Open", inRow(byText(id))),
    ]
  );

  assert.deepEqual(recordsIn(text), { QADADDY_ROOM_ID: id });
  assert.ok(
    text.includes(
      `\`GET \${BASE_URL}/api/rooms/\${encodeURI(QADADDY_ROOM_ID)}\``
    ) &&
      text.includes(
        `\`GET \${BASE_URL}/api/rooms/\${encodeURIComponent(QADADDY_ROOM_ID)}\``
      ),
    text
  );
  assert.ok(text.includes(`hasText: \`\${QADADDY_ROOM_ID}\``), text);
});

const link = (id: string) => ({
  ways: [
    {
      rows: [byText(id)],
      locator: { by: "css", name: `a[href="/rooms/${id}"]` },
    },
  ],
});

test("a locator that holds the id of its record takes the same id as the row", () => {
  const id = "clx0a1b2c3d4e5";
  const old = textOf(
    [listOf(1.5, "/api/rooms", { id })],
    [open(1), click(5, "Open", link(id))]
  );
  const made = textOf(
    [
      call(5, "POST", "/api/rooms", {
        status: 201,
        response: { data: { id } },
      }),
    ],
    [open(1), click(4.9, "Create"), click(9, "Open", link(id))]
  );

  assert.ok(
    old.includes(`row.locator(\`a[href="/rooms/\${QADADDY_ROOM_ID}"]\`)`),
    old
  );
  assert.ok(
    made.includes(`row.locator(\`a[href="/rooms/\${rooms1.data.id}"]\`)`),
    made
  );
});

test("when the id of one record begins with the id of another, a locator takes the whole id", () => {
  const linked = { locator: { by: "css", name: 'a[href="/rooms/1234567"]' } };
  const text = textOf(
    [listOf(1.5, "/api/rooms", { id: "123456" }, { id: "1234567" })],
    [
      open(1),
      open(3, `${SITE}/rooms/123456`),
      open(5, `${SITE}/rooms/1234567`),
      click(9, "Second", linked),
    ]
  );

  assert.deepEqual(recordsIn(text), {
    QADADDY_ROOM_ID: "123456",
    QADADDY_ROOM_ID_2: "1234567",
  });
  assert.ok(
    text.includes(`page.locator(\`a[href="/rooms/\${QADADDY_ROOM_ID_2}"]\`)`),
    text
  );
});

test("a record of this run gets no variable, and a test without old records has no helper for them", () => {
  const text = textOf(
    [
      call(5, "POST", "/api/rooms", { status: 201, response: room }),
      call(9.1, "DELETE", `/api/rooms/${ID}`),
    ],
    [open(1), click(4.9, "Create"), click(9, "Delete", inRow(byText(ID)))]
  );

  assert.doesNotMatch(text, /recordId|_ID\b/u);
});

test("the comment about a record that may be new stays where the record is used, not at the variable", () => {
  const visit = call(5, "POST", "/api/visited", { body: { page: "/rooms" } });
  const text = textOf(
    [
      listOf(1.5, "/api/rooms", { id: OTHER_ID }),
      visit,
      listOf(5.5, "/api/rooms", { id: ID }, { id: OTHER_ID }),
    ],
    [open(1), click(4.9, "Go"), click(9, "Open", inRow(byText(ID)))]
  );

  assert.match(
    text,
    /\/\/ This record was first seen after a write, .*\n\s*const row = .*QADADDY_ROOM_ID/u
  );
  assert.equal(
    text.split("This record was first seen after a write").length,
    2
  );
});
