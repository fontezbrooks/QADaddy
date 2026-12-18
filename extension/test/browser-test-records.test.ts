// The browser test (lib/browser-test.ts) as text: the rows and the ids of records, those of this run and those that were there before,
// and how it tells calls with one name apart.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  ID,
  OTHER_ID,
  VERSION,
  byText,
  call,
  click,
  doneIn,
  fill,
  inRow,
  open,
  recordingOf,
  role,
  room,
  textOf,
  waits,
} from "./browser-recordings.ts";
import { get, listOf as listIn, parse, recordOf } from "./helpers.ts";

// ---------- B6: rows ----------

test("a row of a record that was made in the recording is found by the id of this run", () => {
  const text = textOf(
    [call(5, "POST", "/api/rooms", { status: 201, response: room })],
    [
      open(1),
      click(4.9, "Create"),
      click(9, "Add", inRow(byText("unknown-id-1234"), byText(ID))),
    ]
  );

  assert.ok(
    doneIn(text, 'Click "Add"').includes(
      [
        `    const row = page.locator("li").filter({ hasText: \`\${rooms1.data.id}\` });`,
        '    await showRow(row, page.locator("li"));',
        '    await row.getByRole("button", { name: "Add", exact: true }).click();',
      ].join("\n")
    ),
    text
  );
  assert.equal(text.includes(ID) || text.includes("unknown-id"), false);
});

const list = (seconds: number): Entry =>
  call(seconds, "GET", "/api/rooms", {
    response: { data: [{ id: OTHER_ID }, { id: ID }] },
  });

test("a record that was there before is found again by its own id, in its row and in the address of a call", () => {
  const text = textOf(
    [list(1.5), call(9.1, "DELETE", `/api/rooms/${ID}`)],
    [
      open(1),
      click(9, "Delete", {
        ways: [
          {
            rows: [{ kind: "tr", in: "data-id", isOwn: true, id: ID }],
            locator: role("Delete"),
          },
        ],
      }),
    ]
  );

  assert.ok(
    text.includes(`page.locator(\`tr[data-id*="\${QADADDY_ROOM_ID}"]\`)`),
    text
  );
  assert.ok(
    text.includes(
      `\`DELETE \${BASE_URL}/api/rooms/\${encodeURIComponent(QADADDY_ROOM_ID)}\``
    ),
    text
  );
  assert.doesNotMatch(text, /data\[1\]/u);
});

const answer = (...ids: string[]) => ({
  response: { data: ids.map((id) => ({ id })) },
});

const isOfThisRun = (...calls: Entry[]): boolean => {
  const text = textOf(
    [...calls, call(9.1, "DELETE", `/api/rooms/${ID}`)],
    [open(1), click(4.9, "Go"), click(9, "Delete", inRow(byText(ID)))]
  );
  assert.equal(text.includes(ID), !/data\[\d\]\.id/u.test(text));
  return !text.includes(ID);
};

test("a list that a write answers with 200 holds new records when it made them, and old ones when it only searched", () => {
  assert.equal(
    isOfThisRun(
      call(5, "POST", "/api/rooms", { body: { name: "A" }, ...answer(ID) })
    ),
    true
  );
  assert.equal(
    isOfThisRun(
      call(5, "POST", "/api/rooms", {
        body: [{ name: "A" }, { name: "B" }],
        ...answer(OTHER_ID, ID),
      })
    ),
    true
  );
  assert.equal(
    isOfThisRun(
      call(5, "POST", "/graphql", {
        body: { query: "mutation M { add { id } }" },
        ...answer(ID),
      })
    ),
    true
  );
  assert.equal(
    isOfThisRun(
      call(5, "POST", "/graphql", {
        body: { query: "mutation M { visited { id } }" },
        ...answer(OTHER_ID, ID),
      })
    ),
    false
  );
  assert.equal(
    isOfThisRun(
      call(5, "POST", "/api/search", {
        body: { name: "A" },
        ...answer(OTHER_ID, ID),
      })
    ),
    false
  );
  assert.equal(
    isOfThisRun(
      call(1.5, "POST", "/api/search", { body: {}, ...answer(ID) }),
      call(5, "POST", "/api/search", { body: {}, ...answer(ID) })
    ),
    false
  );
});

test("a row in a row, an id in a link, and a row that is clicked itself", () => {
  const made = [
    call(5, "POST", "/api/rooms", { status: 201, response: room }),
    call(6, "POST", "/api/assets", {
      status: 201,
      response: { data: { id: OTHER_ID } },
    }),
  ];
  const nested = textOf(made, [
    open(1),
    click(4.9, "Create"),
    click(
      9,
      "Remove",
      inRow([
        byText(ID),
        { kind: '[role="listitem"]', in: "href", id: OTHER_ID },
      ])
    ),
  ]);
  const whole = textOf(made, [
    open(1),
    click(4.9, "Create"),
    click(9, "Boardroom", {
      ways: [{ rows: [{ kind: "a", in: "href", isOwn: true, id: ID }] }],
    }),
  ]);

  assert.ok(
    nested.includes(
      `page.locator("li").filter({ hasText: \`\${rooms1.data.id}\` }).locator("[role=\\"listitem\\"]").filter({ has: page.locator(\`[href*="\${assets2.data.id}"]\`) });`
    ),
    nested
  );
  assert.ok(
    whole.includes(
      `const row = page.locator(\`a[href*="\${rooms1.data.id}"]\`);`
    ) && whole.includes("await row.click();"),
    whole
  );
});

test("of a row the file keeps the ids that an earlier answer returned, and nothing else", () => {
  const events = [
    open(1),
    click(4.9, "Create"),
    click(
      9,
      "Add",
      inRow(
        [byText("unknown-id-1234"), byText(ID)],
        byText(ID),
        byText(OTHER_ID)
      )
    ),
  ];
  const { text } = toHar(
    recordingOf(
      [
        call(5, "POST", "/api/rooms", { response: room }),
        call(12, "GET", "/api/late", { response: { id: OTHER_ID } }),
      ],
      events
    ),
    { version: VERSION }
  );

  assert.deepEqual(get(fromHar(text).actions, 2, "row"), {
    rows: [byText(ID)],
    locator: role("Add"),
  });
  assert.doesNotMatch(text, /unknown-id|ways/u);
  const bad = [
    { rows: [] },
    { rows: [{ kind: 'li"] ,x', in: "text", id: ID }] },
    { rows: [{ kind: "li", in: "onclick", id: ID }] },
    { rows: [{ kind: "li", in: "text", id: `\`\${x}\`` }] },
  ];
  for (const row of bad) {
    const log = recordOf(get(parse(text), "log"), "the log");
    const field = recordOf(log._QADaddy, "the field of QADaddy");
    const changed = {
      log: {
        ...log,
        _QADaddy: {
          ...field,
          actions: listIn(field.actions, "the actions").map((action) => ({
            ...recordOf(action, "an action"),
            row,
          })),
        },
      },
    };
    assert.equal(
      get(fromHar(JSON.stringify(changed)).actions, 2, "row"),
      undefined,
      JSON.stringify(row)
    );
  }
});

test("without an id, look-alikes are counted, and the report says when their number has changed", () => {
  const text = textOf(
    [],
    [open(1), click(2, "Add", { locator: { ...role("Add"), nth: 1, of: 3 } })]
  );

  assert.ok(
    text.includes(
      'await sameNumber(page.getByRole("button", { name: "Add", exact: true }), 3);'
    ),
    text
  );
});

// ---------- reads next to a write, and what is new in a list ----------

const listFor = (seconds: number, query = ""): Entry =>
  call(seconds, "GET", `/api/rooms${query}`);

test("a read that was not made before is checked next to a write, and the refresh of a list is not", () => {
  const visit = call(5, "POST", "/api/visited", { body: { page: "x" } });
  const text = textOf(
    [
      listFor(1.5),
      visit,
      listFor(5.1),
      listFor(5.2, "?archived=1"),
      call(5.3, "GET", "/api/me"),
      call(7, "GET", "/api/slow"),
    ],
    [open(1), click(4.9, "Open")]
  );

  assert.deepEqual(waits(text)['Click "Open"'], [
    "POST /api/visited",
    "GET /api/rooms",
    "GET /api/me",
  ]);
  assert.match(
    text,
    /Not checked: 2 of the 6 recorded calls\. 1 refresh after a write, 1 read that began late\./u
  );
});

const gql = (
  seconds: number,
  query: string,
  variables: unknown,
  ids: string[]
): Entry =>
  call(seconds, "POST", "/graphql", {
    body: { operationName: "L", query, variables },
    response: {
      data: {
        list: ids.map((id) => ({
          id,
          type: "room",
          name: id === ID ? "Boardroom" : "Kitchen",
        })),
      },
    },
  });

const open2 = (...entries: Entry[]): string =>
  textOf(
    [...entries, call(9.1, "GET", `/api/rooms/${ID}`)],
    [open(1), click(4.9, "Go"), click(9, "Open", inRow(byText(ID)))]
  );

const listNamed = (seconds: number, team: unknown, ids: string[]): Entry =>
  gql(seconds, "query L { list { id } }", { team }, ids);

const visitWith = (variables: unknown): Entry =>
  gql(5, "mutation V { v }", variables, []);

test("a record is new in a list only for the same list and after a write that can have made it", () => {
  const visit = visitWith({ page: "/rooms", type: "room" });
  for (const text of [
    open2(
      listNamed(1.5, "a", [OTHER_ID]),
      visit,
      listNamed(5.5, "b", [ID, OTHER_ID])
    ),
    open2(
      listNamed(1.5, "a", [OTHER_ID]),
      visit,
      listNamed(5.5, "a", [ID, OTHER_ID])
    ),
  ]) {
    assert.doesNotMatch(text, /newId\(/u);
    assert.ok(text.includes(ID));
    assert.match(
      text,
      /\/\/ This record was first seen after a write, but nothing says that the write made it\. The test uses the same record again\./u
    );
  }
  assert.match(
    open2(
      listNamed(1.5, "a", [OTHER_ID]),
      visitWith({ name: "Boardroom" }),
      listNamed(5.5, "a", [ID, OTHER_ID])
    ),
    /newId\(/u
  );
});

test("a record is new in a list that was empty before", () => {
  const before = call(1.5, "GET", "/api/rooms", { response: { data: null } });
  const after = call(5.5, "GET", "/api/rooms", {
    response: { data: [{ id: ID, name: "Boardroom" }] },
  });

  const text = textOf(
    [
      before,
      call(5, "POST", "/api/rooms", { status: 204, response: "" }),
      after,
    ],
    [open(1), click(4.9, "Create"), click(9, "Open", inRow(byText(ID)))]
  );

  assert.match(text, /newId\(rooms\d, rooms\d, \["data",0,"id"\], 0\)/u);
});

const listByName = (seconds: number, ...names: string[]): Entry =>
  call(seconds, "GET", "/api/rooms", {
    response: {
      data: names.map((name) => ({
        id: name === "Boardroom" ? ID : OTHER_ID,
        name,
      })),
    },
  });

test("a record is new in a list when a form that was sent to another address had its typed name", () => {
  const save = call(5, "POST", "/save", {
    type: "application/x-www-form-urlencoded",
    body: "title=Boardroom",
  });

  const text = textOf(
    [listByName(1.5, "Kitchen"), save, listByName(5.5, "Boardroom", "Kitchen")],
    [
      open(1),
      fill(3, "Name", "Boardroom"),
      click(4.9, "Save"),
      click(9, "Open", inRow(byText(ID))),
    ]
  );

  assert.match(text, /newId\(/u);
});

test("a record of a list that nobody had read before a write to its address is found by its place in the list", () => {
  const listed = call(9, "GET", "/api/rooms", {
    response: { data: [{ id: ID }] },
  });

  const text = textOf(
    [call(5, "POST", "/api/rooms", { status: 204, response: "" }), listed],
    [
      open(1),
      click(4.9, "Create"),
      click(8.9, "Rooms"),
      click(12, "Open", inRow(byText(ID))),
    ]
  );

  assert.ok(
    text.includes(`filter({ hasText: \`\${rooms2.data[0].id}\` })`),
    text
  );
});

const write = (seconds: number, path: string, time: number): Entry => ({
  ...call(seconds, "POST", path),
  time,
});

test("a read that an address needs is sent after the write that ended last, and not after the one that began last", () => {
  const text = textOf(
    [
      write(5, "/api/rooms", 200),
      write(5.01, "/api/audit", 10),
      call(5.3, "GET", "/api/rooms", { response: { data: [{ id: ID }] } }),
      call(19, "DELETE", `/api/rooms/${ID}`),
    ],
    [open(1), click(4.9, "Create"), click(18.9, "Delete")]
  );

  assert.ok(
    text.includes(
      `[\`POST \${BASE_URL}/api/rooms\`, \`POST \${BASE_URL}/api/audit\`, { call: \`GET \${BASE_URL}/api/rooms\`, isNeeded: true, after: 0 }]`
    ),
    text
  );
});

test("a row of a slow list is awaited longer", () => {
  const slow = textOf(
    [call(1.1, "GET", "/api/rooms", { response: { data: [{ id: ID }] } })].map(
      (entry) => ({ ...entry, time: 13_000 })
    ),
    [open(1), click(20, "Add", inRow(byText(ID)))]
  );
  assert.match(
    slow,
    /await showRow\(row, page\.locator\("li"\), 13, "QADADDY_ROOM_ID"\);/u
  );
  assert.match(
    slow,
    /test\.setTimeout\(82_000\);/u,
    "the test has that time too"
  );
});
