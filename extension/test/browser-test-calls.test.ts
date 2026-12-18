// Which recorded calls the browser test checks after an action, and how long it waits for them.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry } from "../lib/types.ts";
import {
  ID,
  OTHER_ID,
  SITE,
  at,
  call,
  click,
  fill,
  open,
  refresh,
  room,
  textOf,
  waits,
} from "./browser-recordings.ts";

// ---------- B7: which calls are checked ----------

test("a write is always checked, and the reads that the page makes again around it are not", () => {
  const text = textOf(
    [
      call(1.2, "GET", "/api/csrf"),
      refresh(1.3),
      call(5, "GET", "/api/csrf"),
      call(5.1, "POST", "/api/rooms"),
      refresh(5.2),
      refresh(5.3),
    ],
    [open(1), click(4.9, "Create")]
  );

  assert.deepEqual(waits(text)['Click "Create"'], ["POST /api/rooms"]);
});

test("without a write, the reads that started within a second are checked", () => {
  const text = textOf(
    [
      call(1.1, "GET", "/api/me"),
      call(5.9, "GET", "/api/a"),
      call(6.2, "GET", "/api/late"),
      call(40, "HEAD", "/api/poll"),
    ],
    [open(1), click(4.95, "Menu")]
  );

  assert.deepEqual(waits(text), {
    [`Open ${SITE}/`]: ["GET /api/me"],
    'Click "Menu"': ["GET /api/a"],
  });
});

test("a read that the page sends as soon as it has another answer is checked, however late, and one that comes a moment after is not", () => {
  const slow = (seconds: number, path: string, time: number): Entry => ({
    ...call(seconds, "GET", path),
    time,
  });
  const text = textOf(
    [
      slow(5, "/api/me", 1500),
      slow(6.55, "/api/teams", 300),
      slow(6.9, "/api/team", 300),
      slow(7.6, "/api/more", 100),
    ],
    [open(1), click(4.9, "Menu")]
  );

  assert.deepEqual(waits(text)['Click "Menu"'], [
    "GET /api/me",
    "GET /api/teams",
    "GET /api/team",
  ]);
  assert.match(
    text,
    /Not checked: 1 of the 4 recorded calls\. 1 read that began late\./u
  );
});

test("a read is checked when a later address needs an id from its answer, also next to a write", () => {
  const text = textOf(
    [
      call(5, "POST", "/api/rooms", { status: 204, response: "" }),
      refresh(9),
      call(19, "DELETE", `/api/rooms/${ID}`),
    ],
    [open(1), click(4.9, "Create"), click(18.9, "Delete")]
  );

  assert.deepEqual(waits(text)['Click "Create"'], [
    "POST /api/rooms",
    "GET /api/rooms",
  ]);
  assert.deepEqual(waits(text)['Click "Delete"'], [
    `DELETE /api/rooms/\${rooms2.data[0].id}`,
  ]);
});

test("a write that began long after its action is not awaited, and a comment says so: the page may have made it by itself", () => {
  const text = textOf(
    [
      call(5, "POST", "/api/rooms"),
      call(12, "POST", `/api/lists/${ID}`),
      call(13.2, "GET", "/api/late"),
    ],
    [open(1), click(4.9, "Create")]
  );

  assert.deepEqual(waits(text)['Click "Create"'], ["POST /api/rooms"]);
  assert.match(
    text,
    /\/\/ Not checked: POST \/api\/lists\/\*\. It began 7 s after this action, so the page may have made it by itself\.\n/u
  );
  assert.equal(text.includes(ID), false);
  assert.doesNotMatch(
    text,
    /api\/late/u,
    "a read of that kind is noise, as before"
  );
});

test("a call with an address that cannot be decoded is named as it is", () => {
  const text = textOf(
    [call(5, "POST", "/api/rooms"), call(12, "POST", "/api/100%/%FF")],
    [open(1), click(4.9, "Create")]
  );

  assert.match(text, /\/\/ Not checked: POST \/api\/100%\/%FF\. It began/u);
});

test("a write that follows on another call of the action is awaited, however long that one took", () => {
  const slow = { ...call(5, "GET", "/api/csrf"), time: 6000 };
  const text = textOf(
    [slow, call(11.5, "POST", "/api/rooms")],
    [open(1), click(4.9, "Create")]
  );

  assert.deepEqual(waits(text)['Click "Create"'], [
    "GET /api/csrf",
    "POST /api/rooms",
  ]);
  assert.match(
    text,
    /GET \$\{BASE_URL\}\/api\/csrf`, seconds: 12 \}/u,
    "a slow answer gets more time"
  );
});

test("a write while typing, or shortly after the field was left, belongs to the typing", () => {
  const text = textOf(
    [call(8, "POST", "/api/draft")],
    [open(1), fill(2, "Text", "long", { leftAt: at(7.5) })]
  );

  assert.deepEqual(waits(text)['Type "long" in "Text"'], ["POST /api/draft"]);
});

test("a call that the page repeats by itself is not awaited, also when it fell together with a click", () => {
  const poll = (seconds: number): Entry => call(seconds, "POST", "/api/poll");
  const text = textOf(
    [poll(6), poll(11), poll(16), call(16.1, "POST", "/api/rooms")],
    [open(1), click(15.9, "Create")]
  );

  assert.deepEqual(waits(text)['Click "Create"'], ["POST /api/rooms"]);
  assert.match(
    text,
    /\/\/ Not checked: POST \/api\/poll\. The page repeats it by itself\.\n/u
  );
});

test("a call that one page repeats by itself is still awaited after a click on another page", () => {
  const save = (seconds: number): Entry => call(seconds, "POST", "/api/save");
  const away = { page: `${SITE}/review` };
  const text = textOf(
    [save(6), save(11), save(30)],
    [open(1), click(14, "Review"), click(29.9, "Save", away)]
  );

  assert.deepEqual(waits(text)['Click "Save"'], ["POST /api/save"]);
});

// The sign-in counts to the page before it, so what the next page repeats then is known of that page only.
const signedIn = (more: Entry[], events: Record<string, unknown>[]): string =>
  textOf(
    [call(3, "POST", "/api/sign-in"), ...more],
    [
      open(1),
      click(2.9, "Sign in"),
      ...events.map((one) => ({ ...one, page: `${SITE}/home` })),
    ]
  );
const unread = (seconds: number, time = 5): Entry => ({
  ...call(seconds, "GET", "/api/unread"),
  time,
});
const TIMERS: Record<
  string,
  [before: Entry[], seconds: number, after: Entry[]]
> = {
  "from the page before on": [
    [unread(13.3), unread(23.3)],
    33.27,
    [unread(33.3)],
  ],
  "anew on the next page, and the click came one period after it was loaded": [
    [unread(5), unread(15), unread(18)],
    27.97,
    [unread(28)],
  ],
  "after each answer, and the answers take longer or shorter": [
    [unread(4, 100), unread(14.1, 900), unread(25, 1800)],
    36.77,
    [unread(36.8)],
  ],
};
for (const [name, [before, seconds, after]] of Object.entries(TIMERS)) {
  test(`a read by a timer that runs ${name}, is not awaited when it fell together with a click on another page`, () => {
    const text = signedIn(
      [...before, call(seconds + 0.01, "GET", "/api/menu"), ...after],
      [click(seconds, "Menu")]
    );

    assert.deepEqual(waits(text)['Click "Menu"'], ["GET /api/menu"]);
    assert.match(text, /repeated by the page/u);
  });
}

test("a timer is known too when a click came between each two of its calls, so that every page saw one of them", () => {
  const to = (seconds: number, name: string) => ({
    ...click(seconds, name),
    page: `${SITE}/${name}`,
  });
  const text = textOf(
    [unread(5), unread(15), unread(25), unread(35)],
    [open(1), to(4.97, "a"), to(8, "b"), to(18, "c"), to(34.97, "d")]
  );

  assert.deepEqual(
    [waits(text)['Click "a"'], waits(text)['Click "d"']],
    [[], []]
  );
});

test("a call that only clicks make is awaited, also when they came at equal distances, and so is one that came once more by itself on the next page", () => {
  const list = (seconds: number): Entry => call(seconds, "GET", "/api/lists");
  const clicked = signedIn(
    [list(10), list(20), list(30)],
    [click(9.97, "A"), click(19.97, "B"), click(29.97, "C")]
  );
  const again = textOf(
    [list(10), list(22)],
    [open(1), click(9.97, "A"), { ...click(19.97, "B"), page: `${SITE}/next` }]
  );

  assert.deepEqual(
    ["A", "B", "C"].map((name) => waits(clicked)[`Click "${name}"`]),
    [["GET /api/lists"], ["GET /api/lists"], ["GET /api/lists"]]
  );
  assert.deepEqual(waits(again), {
    [`Open ${SITE}/`]: [],
    'Click "A"': ["GET /api/lists"],
    'Click "B"': [],
  });
});

test("the parts of a list that came while it was scrolled do not make a timer of the part that a click on another page reads", () => {
  const part = (seconds: number, from: unknown): Entry =>
    call(seconds, "GET", `/api/records?from=${from}`);
  const text = signedIn(
    [
      part(5.2, 0),
      part(6.5, 20),
      part(7.9, 40),
      part(7.902, 60),
      part(9.6, 80),
      part(9.602, 100),
    ],
    [click(9.57, "Next")]
  );

  assert.deepEqual(waits(text)['Click "Next"'], [
    "GET /api/records",
    "GET /api/records",
  ]);
});

test("a click on another page that makes the call of a slow timer two seconds off its time is still awaited", () => {
  const save = (seconds: number): Entry => call(seconds, "POST", "/api/save");
  const text = textOf(
    [save(65), save(125), save(187)],
    [
      open(1),
      click(130, "Review"),
      click(186.97, "Save", { page: `${SITE}/review` }),
    ]
  );

  assert.deepEqual(waits(text)['Click "Save"'], ["POST /api/save"]);
});

test("a call that can have been sent before the click says which one since the page opened it is", () => {
  const list = (seconds: number): Entry => call(seconds, "GET", "/api/lists");
  const text = textOf(
    [list(1.5), list(5), list(9), call(9.1, "GET", "/api/menu")],
    [open(1), click(4.9, "Again"), click(8.9, "Menu")]
  );

  assert.ok(text.includes("newPage(calls);\n      await page.goto("), text);
  assert.ok(
    text.includes(
      `answersTo(calls, [{ call: \`GET \${BASE_URL}/api/lists\`, nth: 2 }], `
    ),
    text
  );
  assert.ok(
    text.includes(
      `answersTo(calls, [{ call: \`GET \${BASE_URL}/api/lists\`, nth: 3 }, \`GET \${BASE_URL}/api/menu\`], `
    ),
    text
  );
});

test("on a new page the count begins again, and the action that led there still belongs to the page before", () => {
  const list = (seconds: number): Entry => call(seconds, "GET", "/api/lists");
  const away = { page: `${SITE}/rooms` };
  const text = textOf(
    [list(1.5), list(5), list(9)],
    [open(1), click(4.9, "Rooms"), click(8.9, "Again", away)]
  );

  assert.ok(
    text.includes(
      `answersTo(calls, [{ call: \`GET \${BASE_URL}/api/lists\`, nth: 2 }], async () => {\n      await page.getByRole("button", { name: "Rooms", exact: true }).click();\n    });\n    newPage(calls, calls.begun);`
    ),
    text
  );
  assert.ok(
    text.includes(
      `answersTo(calls, [{ call: \`GET \${BASE_URL}/api/lists\`, nth: 2 }], async () => {\n      await page.getByRole("button", { name: "Again"`
    ),
    "the first one after that click, and this one"
  );
});

test("an answer that gives an id says so, and a read after a write must be sent after it", () => {
  const created = call(5, "POST", "/api/rooms", { status: 204, response: "" });
  const text = textOf(
    [
      refresh(1.5),
      created,
      refresh(5.2),
      call(19, "DELETE", `/api/rooms/${OTHER_ID}`),
    ].map((entry, index) =>
      index === 2
        ? {
            ...entry,
            response: {
              ...entry.response,
              content: {
                mimeType: "application/json",
                text: JSON.stringify({ data: [{ id: OTHER_ID }] }),
              },
            },
          }
        : entry
    ),
    [open(1), click(4.9, "Create"), click(18.9, "Delete")]
  );

  assert.ok(
    text.includes(
      `[\`POST \${BASE_URL}/api/rooms\`, { call: \`GET \${BASE_URL}/api/rooms\`, nth: 2, isNeeded: true, after: 0 }]`
    ),
    text
  );
  assert.ok(
    text.includes(
      `\`DELETE \${BASE_URL}/api/rooms/\${encodeURIComponent(newId(rooms3, rooms1, ["data",0,"id"], 0))}\``
    ),
    `the one that the list before did not have: ${text.match(/.*DELETE.*/u)}`
  );
});

test("a read that followed on one of two writes says on which, and one in a later step that it came after all of them", () => {
  const audit = {
    ...call(5.01, "POST", "/api/audit", { body: { name: "Boardroom" } }),
    time: 3000,
  };
  const show = call(30, "GET", `/api/rooms/${ID}`);
  const own = textOf(
    [call(5, "POST", "/api/create"), audit, refresh(5.1), show],
    [open(1), click(4.9, "Create"), click(29.9, "Show")]
  );
  const later = textOf(
    [
      call(5, "POST", "/api/create"),
      audit,
      call(12, "GET", "/api/last", { response: { id: ID } }),
      show,
    ],
    [open(1), click(4.9, "Create"), click(11.9, "Menu"), click(29.9, "Show")]
  );

  assert.ok(
    own.includes(
      `\`POST \${BASE_URL}/api/audit\`, { call: \`GET \${BASE_URL}/api/rooms\`, isNeeded: true, after: 0 }]`
    ),
    own
  );
  assert.ok(
    later.includes(
      `[{ call: \`GET \${BASE_URL}/api/last\`, isNeeded: true, isFresh: true }]`
    ),
    later
  );
});

test("an answer that a later address needs is awaited longer when it took long in the recording", () => {
  const job = call(24.9, "GET", "/api/job", { response: { roomId: ID } });
  const text = textOf(
    [call(5, "POST", "/api/start"), job, call(30, "GET", `/api/rooms/${ID}`)],
    [open(1), click(4.9, "Start"), click(29.9, "Show")]
  );

  assert.match(
    text,
    /\{ call: `GET \$\{BASE_URL\}\/api\/job`, isNeeded: true, after: 0, seconds: 40 \}/u
  );
});

test("an id that only a body sends is not needed: the page chooses it", () => {
  const text = textOf(
    [
      refresh(1.1),
      call(1.5, "POST", "/api/seen"),
      call(5, "POST", "/api/add", { body: { roomId: ID } }),
    ],
    [open(1), click(4.9, "Add")]
  );

  assert.deepEqual(waits(text)[`Open ${SITE}/`], [
    "GET /api/rooms",
    "POST /api/seen",
  ]);
  assert.doesNotMatch(text, /which a later step needs/u);
});

test("an opened address takes an id of this run too, and keeps its query and its hash", () => {
  const text = textOf(
    [call(3, "POST", "/api/rooms", { response: room })],
    [open(1), click(2.9, "Create"), open(30, `${SITE}/rooms/${ID}?tab=two#top`)]
  );

  assert.ok(
    text.includes(
      `await page.goto(\`\${BASE_URL}/rooms/\${rooms1.data.id}?tab=two#top\`);`
    ),
    text
  );
});

test("equal calls after one action are checked once. Another query makes another call, a date in it does not", () => {
  const text = textOf(
    [
      call(5, "GET", "/api/a?x=1"),
      call(5.1, "GET", "/api/a?x=2"),
      call(5.15, "GET", "/api/b?at=2026-12-16T18:00"),
      call(5.2, "GET", "/api/b?at=2026-12-16T18:01"),
    ],
    [open(1), click(4.9, "Menu")]
  );

  assert.deepEqual(waits(text)['Click "Menu"'], [
    "GET /api/a",
    "GET /api/a",
    "GET /api/b",
  ]);
});

test("two equal writes are both awaited when a later address needs an id of the second", () => {
  const second = { data: { id: OTHER_ID, name: "B" } };
  const text = textOf(
    [
      call(5, "POST", "/api/rooms", { response: room }),
      call(5.1, "POST", "/api/rooms", { response: second }),
      call(9, "DELETE", `/api/rooms/${OTHER_ID}`),
    ],
    [open(1), click(4.9, "Create two"), click(8.9, "Delete")]
  );

  assert.deepEqual(waits(text)['Click "Create two"'], [
    "POST /api/rooms",
    "POST /api/rooms",
  ]);
  assert.deepEqual(waits(text)['Click "Delete"'], [
    `DELETE /api/rooms/\${rooms2.data.id}`,
  ]);
});

test("an id that another call of the same action returned is checked after both answers are there", () => {
  const text = textOf(
    [
      call(5, "POST", "/api/rooms", { response: room }),
      call(5.2, "POST", `/api/rooms/${ID}/assets`),
    ],
    [open(1), click(4.9, "Create with clock")]
  );

  assert.deepEqual(waits(text)['Click "Create with clock"'], [
    "POST /api/rooms",
    "POST /api/rooms/*/assets",
  ]);
  assert.ok(
    text.includes(
      'const rooms1 = await test.step("1. POST /api/rooms", async () => {'
    ),
    text
  );
  assert.ok(
    text.includes(
      `expect(new URL(response.url()).pathname, "the address of the call, with the id of this run").toBe(new URL(\`\${BASE_URL}/api/rooms/\${rooms1.data.id}/assets\`).pathname);`
    ),
    text
  );
});
