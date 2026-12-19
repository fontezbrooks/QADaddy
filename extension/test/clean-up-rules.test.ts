// Which recorded DELETE calls can run as clean-up. The rule behind all of it: when in doubt, do not delete.

import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanUpCalls } from "../lib/clean-up.ts";
import { chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { ASSET, CHAIN, NOTE, OLD, ROOM, TOKEN } from "./clean-up-shared.ts";
import { harEntry, itemAt } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";
import { call } from "./unique-shared.ts";

interface Choices {
  marks?: number[];
  unticked?: string[];
}
/** What is said of the DELETE calls of a recording: the number of the step, and the reason why not, or null. */
const judge = (entries: Entry[], { marks = [], unticked = [] }: Choices = {}) =>
  cleanUpCalls(
    chainOf({ entries, origins: [], untickedLinks: unticked }),
    marks.map((number) => `${number - 1}:DELETE`)
  ).map(({ index, reason, isMarked, isUsed }) => ({
    number: index + 1,
    reason,
    isMarked,
    isUsed,
  }));
/** Why the first DELETE, or the one with this number, cannot be used. Null when it can. */
const reasonOf = (
  entries: Entry[],
  number?: number,
  choices: Choices = {}
): string | null =>
  itemAt(
    judge(entries, choices).filter(
      (one) => number === undefined || one.number === number
    ),
    0
  ).reason;

const makesRoom = (more: EntryMore = {}): Entry =>
  call(2, "POST", "/rooms", {
    body: { name: "Board room" },
    status: 201,
    response: { data: { id: ROOM } },
    ...more,
  });
const deletes = (path: string, more: EntryMore = {}): Entry =>
  call(6, "DELETE", path, more);
const deletesRoom = (more: EntryMore = {}): Entry =>
  deletes(`/rooms/${ROOM}`, more);

const WAITS =
  "step 6 deletes what it belongs to. Use that one as clean-up first";
test("a DELETE of a record that a step of the chain created can be used, and without a mark it is not", () => {
  assert.deepEqual(judge(CHAIN), [
    { number: 5, reason: WAITS, isMarked: false, isUsed: false },
    { number: 6, reason: null, isMarked: false, isUsed: false },
  ]);
  assert.deepEqual(judge(CHAIN, { marks: [6] }), [
    { number: 5, reason: null, isMarked: false, isUsed: false },
    { number: 6, reason: null, isMarked: true, isUsed: true },
  ]);
  assert.deepEqual(judge(CHAIN, { marks: [5, 6] }), [
    { number: 5, reason: null, isMarked: true, isUsed: true },
    { number: 6, reason: null, isMarked: true, isUsed: true },
  ]);
});

test("only a DELETE is offered: no delete by POST or GraphQL, and no step that is left out", () => {
  const leftOut = deletesRoom({ headers: { "Next-Action": "a1b2c3" } });
  assert.deepEqual(
    judge([
      makesRoom(),
      call(3, "POST", `/rooms/${ROOM}/delete`, { body: {} }),
      call(4, "POST", "/graphql", {
        body: {
          query: "mutation ($id: ID!) { deleteRoom(id: $id) { id } }",
          variables: { id: ROOM },
        },
      }),
      leftOut,
    ]),
    []
  );
});

// ---------- created by this run ----------

const notMade: [title: string, entries: Entry[], reason: RegExp][] = [
  [
    "an id that stays as it was recorded",
    [makesRoom(), deletes(`/rooms/${OLD}`)],
    /no earlier answer gave the id/u,
  ],
  [
    "a short id, which is never linked",
    [makesRoom({ response: { data: { id: 42 } } }), deletes("/rooms/42")],
    /no earlier answer gave the id/u,
  ],
  [
    "an id from a list",
    [
      call(1, "GET", "/rooms", { response: { data: [{ id: OLD }] } }),
      deletes(`/rooms/${OLD}`),
    ],
    /step 1, which did not create/u,
  ],
  [
    "an id from a read of one record",
    [
      call(1, "GET", "/rooms/first", { response: { data: { id: OLD } } }),
      deletes(`/rooms/${OLD}`),
    ],
    /step 1, which did not create/u,
  ],
  [
    "an id from a PUT, which can change an old record",
    [
      call(1, "PUT", "/rooms", {
        body: { name: "x" },
        status: 201,
        response: { data: { id: OLD } },
      }),
      deletes(`/rooms/${OLD}`),
    ],
    /step 1, which did not create/u,
  ],
  [
    "a POST that answered 200, which can be an old record that it found",
    [makesRoom({ status: 200 }), deletesRoom()],
    /answered 200 and not 201 Created/u,
  ],
  [
    "a POST that was refused and named an old record",
    [makesRoom({ status: 409 }), deletesRoom()],
    /answered 409 and not 201 Created/u,
  ],
  [
    "the id of the owner in the answer of the creating step",
    [
      makesRoom({ response: { data: { id: ROOM, owner: { id: OLD } } } }),
      deletes(`/rooms/${OLD}`),
    ],
    /not the id of the record that step 1 created/u,
  ],
  [
    "another id of the new record, such as the one it was copied from",
    [
      makesRoom({ response: { data: { id: ROOM, copiedFrom: OLD } } }),
      deletes(`/rooms/${OLD}`),
    ],
    /not the id of the record that step 1 created/u,
  ],
  [
    "an id from a list in the answer of the creating step",
    [
      makesRoom({ response: { data: [{ id: OLD }, { id: ROOM }] } }),
      deletes(`/rooms/${OLD}`),
    ],
    /not the id of the record that step 1 created/u,
  ],
  [
    "an id that the page made itself: a run sends the recorded one again",
    [makesRoom({ body: { id: ROOM, name: "x" } }), deletesRoom()],
    /was known before step 1 answered/u,
  ],
  [
    "an id that stood in an earlier answer, which is no JSON",
    [
      call(1, "GET", "/page", { response: `<a href="/rooms/${ROOM}">` }),
      makesRoom(),
      deletesRoom(),
    ],
    /was known before step 2 answered/u,
  ],
  [
    "a record that was only added to another one: it can be an old one",
    [
      makesRoom(),
      call(3, "POST", `/rooms/${ROOM}/assets`, {
        body: { name: "Clock" },
        status: 201,
        response: { data: { id: ASSET } },
      }),
      deletes(`/assets/${ASSET}`),
    ],
    /step 2 created its record at another address/u,
  ],
  [
    "a record of another collection",
    [
      call(1, "POST", "/users/login", {
        body: { code: "a" },
        status: 201,
        response: { data: { id: OLD } },
      }),
      deletes(`/users/${OLD}`),
    ],
    /step 1 created its record at another address/u,
  ],
  [
    "the same path on another site",
    [
      makesRoom(),
      harEntry({
        method: "DELETE",
        url: `https://other.example.com/rooms/${ROOM}`,
        second: 6,
      }),
    ],
    /step 1 created its record at another address/u,
  ],
  [
    "an address that does not end with the id, so something else is deleted",
    [makesRoom(), deletes(`/rooms/${ROOM}/assets/projector`)],
    /no earlier answer gave the id/u,
  ],
  [
    "an old record that is named by a word, with an id of this run beside it",
    [makesRoom(), deletes(`/users/jane?room=${ROOM}`)],
    /no earlier answer gave the id/u,
  ],
  [
    "a whole collection",
    [makesRoom(), deletes("/rooms")],
    /no earlier answer gave the id/u,
  ],
  [
    "an old id below a record of this run",
    [makesRoom(), deletes(`/rooms/${ROOM}/assets/${OLD}`)],
    /no earlier answer gave the id/u,
  ],
  [
    "a record of this run below an old one that the creating step did not name",
    [
      call(1, "POST", "/assets", {
        body: { name: "Clock" },
        status: 201,
        response: { data: { id: ASSET } },
      }),
      deletes(`/rooms/${OLD}/assets/${ASSET}`),
    ],
    /another id in its address/u,
  ],
  [
    "old ids in the body beside the one in the address",
    [makesRoom(), deletesRoom({ body: { ids: [OLD, ROOM] } })],
    /also sends "ids"/u,
  ],
  [
    "an id in the body that was a number: an id of a run can be a text, and is then sent as null",
    [
      makesRoom({ response: { data: { id: 12_345_678 } } }),
      deletes("/rooms/12345678", { body: { id: 12_345_678 } }),
    ],
    /also sends "id"/u,
  ],
  [
    "a value in the query that can choose more records",
    [makesRoom(), deletes(`/rooms/${ROOM}?tenant=acme`)],
    /also sends "tenant"/u,
  ],
  [
    "a body that cannot be read",
    [makesRoom(), deletesRoom({ body: "all", type: "text/plain" })],
    /also sends a body/u,
  ],
  [
    "a header with an id that the creating step did not send",
    [
      call(1, "GET", "/orgs", { response: { data: [{ id: OLD }] } }),
      makesRoom(),
      deletesRoom({ headers: { "X-Org": OLD } }),
    ],
    /also sends "X-Org"/u,
  ],
];
for (const [title, entries, reason] of notMade) {
  test(`not possible: ${title}`, () => {
    const number = entries.length;
    assert.match(reasonOf(entries, number) ?? "possible", reason);
    assert.equal(
      judge(entries, { marks: [number] }).some(({ isUsed }) => isUsed),
      false
    );
  });
}

const BELOW: Entry[] = [
  makesRoom(),
  call(3, "POST", `/rooms/${ROOM}/notes`, {
    body: {},
    status: 201,
    response: { note: { id: NOTE } },
  }),
  deletes(`/rooms/${ROOM}/notes/${NOTE}`),
];
const made: [title: string, entries: Entry[]][] = [
  ["a record below one of this run, at the address it was created at", BELOW],
  [
    "a new record below an old one, at the address it was created at",
    [
      call(1, "POST", `/rooms/${OLD}/notes`, {
        body: {},
        status: 201,
        response: { id: NOTE },
      }),
      deletes(`/rooms/${OLD}/notes/${NOTE}`),
    ],
  ],
  [
    "a record of this run that is taken out of another one of this run",
    [
      makesRoom(),
      call(3, "POST", "/assets", {
        body: {},
        status: 201,
        response: { data: { id: ASSET } },
      }),
      call(4, "POST", `/rooms/${ROOM}/assets`, { body: { assetId: ASSET } }),
      deletes(`/rooms/${ROOM}/assets/${ASSET}`),
    ],
  ],
  [
    "an address that says create, and flags in the query",
    [
      call(1, "POST", "/rooms/create", {
        body: {},
        status: 201,
        response: { roomId: ROOM },
      }),
      deletes(`/rooms/${ROOM}?force=true&dry=`),
    ],
  ],
  [
    "a header that the creating step sent too",
    [
      call(1, "GET", "/orgs", { response: { data: [{ id: OLD }] } }),
      makesRoom({ headers: { "X-Org": OLD } }),
      deletesRoom({ headers: { "X-Org": OLD } }),
    ],
  ],
  [
    "an empty JSON body, and a key in the query",
    [makesRoom(), deletes(`/rooms/${ROOM}?api_key=${TOKEN}`, { body: {} })],
  ],
];
for (const [title, entries] of made) {
  test(`possible: ${title}`, () => {
    assert.equal(reasonOf(entries, entries.length), null);
  });
}

test("an unticked link: not possible, and a mark that was set before has no effect and stays", () => {
  assert.deepEqual(judge(CHAIN, { marks: [6], unticked: ["5:path:2"] }), [
    {
      number: 5,
      reason: "step 6 deletes what it belongs to",
      isMarked: false,
      isUsed: false,
    },
    {
      number: 6,
      reason:
        "the link of an id in its address is unticked, so it would delete the recorded record",
      isMarked: true,
      isUsed: false,
    },
  ]);
});
test("the unticked link of a parent in the address is not enough either", () => {
  assert.match(
    reasonOf(BELOW, 3, { unticked: ["2:path:2"] }) ?? "possible",
    /unticked/u
  );
});

// ---------- what cannot move to the end ----------

const after = (...more: Entry[]): Entry[] => [
  makesRoom(),
  deletesRoom(),
  ...more,
];
const cannotMove: [title: string, entries: Entry[], reason: RegExp][] = [
  [
    "a DELETE that was refused in the recording",
    [makesRoom(), deletesRoom({ status: 403 })],
    /recorded with 403/u,
  ],
  [
    "a DELETE that got no answer in the recording",
    [makesRoom(), deletesRoom({ status: 0 })],
    /recorded without an answer/u,
  ],
  [
    "a later step sends a value of its answer",
    [
      makesRoom(),
      deletesRoom({ response: { receipt: NOTE } }),
      call(7, "GET", `/receipts/${NOTE}`),
    ],
    /step 3 sends a value from its answer/u,
  ],
  [
    "a later step sends a cookie that only its answer set",
    [
      makesRoom(),
      deletesRoom({ responseHeaders: { "Set-Cookie": "undo=marker1" } }),
      call(7, "GET", "/undo", { headers: { Cookie: "undo=marker1" } }),
    ],
    /step 3 sends a cookie that its answer set/u,
  ],
  [
    "a later read expects that the record is gone",
    after(call(7, "GET", `/rooms/${ROOM}`, { status: 404 })),
    /step 3 was recorded with 404/u,
  ],
  [
    "a later read by its name expects that the record is gone",
    after(call(7, "GET", "/rooms/by-name/Board", { status: 410 })),
    /step 3 was recorded with 410/u,
  ],
  [
    "a later step sends the id again",
    after(call(7, "POST", `/rooms/${ROOM}/restore`, { body: {} })),
    /step 3 sends its id again/u,
  ],
  [
    "the same DELETE is sent two times",
    after(call(7, "DELETE", `/rooms/${ROOM}`)),
    /step 3 sends its id again/u,
  ],
  [
    "the name is used again after the DELETE",
    after(
      call(7, "POST", "/rooms", {
        body: { name: "Board room", size: 4 },
        status: 201,
        response: { data: { id: NOTE } },
      })
    ),
    /step 3 uses "Board room" again/u,
  ],
  [
    "a later step takes a record by its place in a list",
    after(
      call(7, "GET", "/rooms", { response: { data: [{ id: OLD }] } }),
      call(8, "GET", `/rooms/${OLD}`)
    ),
    /step 4 takes a value from a list/u,
  ],
  [
    "a later step that is not marked deletes the record it belongs to",
    [...BELOW, call(7, "DELETE", `/rooms/${ROOM}`)],
    /step 4 deletes what it belongs to/u,
  ],
];
for (const [title, entries, reason] of cannotMove) {
  test(`cannot move to the end: ${title}`, () => {
    assert.match(reasonOf(entries) ?? "possible", reason);
  });
}

test("what belongs to another record can move when both are marked, and cannot when the other mark has no effect", () => {
  const entries = [
    makesRoom(),
    call(3, "POST", "/assets", {
      body: { roomId: ROOM },
      status: 201,
      response: { id: ASSET },
    }),
    call(5, "DELETE", `/assets/${ASSET}`),
    deletesRoom(),
  ];
  const belongs = /step 4 deletes what it belongs to/u;
  assert.match(reasonOf(entries, 3) ?? "possible", belongs);
  assert.equal(reasonOf(entries, 3, { marks: [4] }), null);
  assert.match(
    reasonOf(entries, 3, { marks: [4], unticked: ["3:path:2"] }) ?? "possible",
    belongs
  );
});

test("a later step that has nothing to do with the record is no reason against it", () => {
  assert.equal(
    reasonOf(
      after(
        call(7, "GET", "/rooms", { response: { data: [] } }),
        call(8, "POST", "/log", { body: { name: "opened", size: 4 } }),
        call(9, "GET", "/me/picture", { status: 404 })
      )
    ),
    null
  );
});

// ---------- the session ----------

const signIn = (second: number): Entry =>
  call(second, "POST", "/sign-in", {
    body: { email: "jane@example.com", password: TOKEN },
    responseHeaders: { "Set-Cookie": "sid=marker1; Path=/" },
  });
const COOKIE = { Cookie: "sid=marker1" };
const sessionEnds: [title: string, last: Entry, reason: RegExp][] = [
  [
    "a sign-out",
    call(7, "POST", "/auth/sign-out", { body: {} }),
    /step 4 signs out/u,
  ],
  ["a sign-out by DELETE", call(7, "DELETE", "/session"), /step 4 signs out/u],
  [
    "a sign-out in GraphQL",
    call(7, "POST", "/graphql", { body: { operationName: "Logout" } }),
    /step 4 signs out/u,
  ],
  [
    "a step that takes the cookie of the session away",
    call(7, "POST", "/bye", {
      body: {},
      responseHeaders: { "Set-Cookie": "sid=; Max-Age=0; Path=/" },
    }),
    /step 4 takes a cookie away/u,
  ],
  [
    "a step that was recorded without a session",
    call(7, "GET", "/me", { status: 401 }),
    /step 4 was recorded with 401/u,
  ],
  ["another sign-in", signIn(7), /step 4 signs in/u],
];
for (const [title, last, reason] of sessionEnds) {
  test(`cannot run after ${title}`, () => {
    const entries = [
      signIn(1),
      makesRoom({ headers: COOKIE }),
      deletesRoom({ headers: COOKIE }),
      last,
    ];
    assert.match(reasonOf(entries, 3) ?? "possible", reason);
  });
}

test("a sign-out between the two: the clean-up after a failure in the middle would have no session", () => {
  const entries = [
    signIn(1),
    makesRoom(),
    call(3, "POST", "/auth/sign-out", { body: {} }),
    signIn(4),
    deletesRoom(),
  ];
  assert.match(reasonOf(entries) ?? "possible", /step 3 signs out/u);
});
test("a sign-out before the record was created does no harm", () => {
  const entries = [
    call(0, "POST", "/auth/sign-out", { body: {} }),
    signIn(1),
    makesRoom(),
    deletesRoom(),
  ];
  assert.equal(reasonOf(entries), null);
});
test("the DELETE of a session is a sign-out and no clean-up, also when the sign-in created it", () => {
  const entries = [
    call(1, "POST", "/sessions", {
      body: {},
      status: 201,
      response: { id: NOTE },
    }),
    deletes(`/sessions/${NOTE}`),
  ];
  assert.match(reasonOf(entries) ?? "possible", /ends the session/u);
});
test("a cookie that is renewed, and a message cookie that is taken away, are no end of the session", () => {
  const entries = [
    signIn(1),
    makesRoom({ headers: COOKIE }),
    deletesRoom({ headers: COOKIE }),
    call(7, "GET", "/rooms", {
      responseHeaders: { "Set-Cookie": "sid=marker2; Path=/" },
    }),
    call(8, "GET", "/rooms", {
      responseHeaders: { "Set-Cookie": "flash=; Max-Age=0" },
    }),
  ];
  assert.equal(reasonOf(entries), null);
});

// ---------- the mark ----------

test("a mark that names no DELETE of the recording is ignored", () => {
  const marks = ["0:DELETE", "99:DELETE", "5", "5:path:2", "-1:DELETE", ""];
  assert.equal(
    cleanUpCalls(
      chainOf({ entries: CHAIN, origins: [], untickedLinks: [] }),
      marks
    ).some(({ isMarked }) => isMarked),
    false
  );
});
