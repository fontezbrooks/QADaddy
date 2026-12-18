// Which calls of a recording a refusal test sends again (lib/refusals.ts), which it leaves out, and what it says of those. What such
// a test does when it runs is in refusals.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { refusalTest } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { harEntry, there } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";
import {
  API,
  BEARER,
  MAKE,
  OTHER_UUID,
  READ,
  SIGN_IN,
  UUID,
  callsOf,
  fixture,
  made,
  notesOf,
} from "./refusal-recordings.ts";

// ---------- N3: which steps ----------

test("which steps get a test: not the sign-in, not what came before it, and the same call once", () => {
  const calls = refusalTest(fixture("csrf")).calls.map(
    ({ kind, call, index }) => `${index + 1} ${kind}: ${call}`
  );

  assert.deepEqual(calls, [
    "4 no sign-in: GET /api/assets",
    "5 no sign-in: GET /api/rooms",
    "6 no sign-in: GET /api/csrf",
    "7 no sign-in: POST /api/assets",
    "7 no CSRF token: POST /api/assets",
    "10 no sign-in: POST /api/rooms",
    "10 no CSRF token: POST /api/rooms",
    "13 no sign-in: POST /api/rooms/*/assets",
    "13 no CSRF token: POST /api/rooms/*/assets",
    ...Array.from({ length: 3 }).fill(
      "13 other user: POST /api/rooms/*/assets"
    ),
  ]);
  const before = harEntry({
    url: `${API}/config`,
    headers: { Cookie: "visit=1" },
  });
  assert.deepEqual(callsOf([before, SIGN_IN, MAKE, READ]), [
    "no sign-in: POST /notes",
    "no sign-in: GET /notes/*",
    "other user: GET /notes/*",
  ]);
});

test("which steps get a test: a cookie that is not the session's is no sign-in, and a call without any is not tested", () => {
  const signIn = harEntry({
    method: "POST",
    url: `${API}/login`,
    body: { email: "a@example.com", password: "x" },
    responseHeaders: { "Set-Cookie": "sid=abc; Path=/" },
    second: 1,
  });
  const entries = [
    signIn,
    harEntry({
      url: `${API}/mine`,
      headers: { Cookie: "visit=1; sid=abc" },
      second: 2,
    }),
    harEntry({
      url: "https://stats.example.com/seen",
      headers: { Cookie: "visit=1" },
      second: 3,
    }),
    harEntry({ url: "https://cdn.example.com/words", second: 4 }),
  ];

  assert.deepEqual(callsOf(entries), ["no sign-in: GET /mine"]);
});

test("which steps get a test: one recorded with an error gets none and is listed", () => {
  const entries = [
    SIGN_IN,
    MAKE,
    { ...READ, response: { ...READ.response, status: 404 } },
  ];

  assert.deepEqual(callsOf(entries), ["no sign-in: POST /notes"]);
  assert.match(
    notesOf(entries),
    /^GET \/notes\/\*: it was recorded with the status 404/mu
  );
});

test("which steps get a test: one that was answered with a redirect gets none, because a refusal can look the same", () => {
  const entries = [
    SIGN_IN,
    MAKE,
    { ...READ, response: { ...READ.response, status: 302 } },
  ];

  assert.deepEqual(callsOf(entries), ["no sign-in: POST /notes"]);
  assert.match(
    notesOf(entries),
    /GET \/notes\/\*: it was recorded with a redirect/u
  );
});

test("which steps get a test: a later sign-in and a sign-out are not sent without sign-in, because both work without it", () => {
  const again = { ...SIGN_IN, startedDateTime: "2026-12-14T18:00:08.000Z" };
  const out = harEntry({
    method: "POST",
    url: `${API}/auth/sign-out`,
    headers: BEARER,
    body: {},
    second: 7,
  });
  const withCookie = {
    ...again,
    request: {
      ...again.request,
      headers: [
        ...there(again.request.headers, "its headers"),
        { name: "Authorization", value: BEARER.Authorization },
      ],
    },
  };

  assert.deepEqual(callsOf([SIGN_IN, MAKE, out, withCookie]), [
    "no sign-in: POST /notes",
  ]);
  assert.match(
    notesOf([SIGN_IN, MAKE, out, withCookie]),
    /no sign-in: POST \/auth\/sign-out: it ends the session/u
  );
  assert.match(
    notesOf([SIGN_IN, MAKE, out, withCookie]),
    /no sign-in: POST \/login: it has a password/u
  );
});

test("which steps get a test: only a record that this run made is used, and the others are listed", () => {
  const list = harEntry({
    url: `${API}/notes`,
    headers: BEARER,
    response: [{ id: UUID }],
    second: 2,
  });
  const write = harEntry({
    method: "DELETE",
    url: `${API}/notes/${UUID}`,
    headers: BEARER,
    second: 4,
  });
  const old = harEntry({
    method: "DELETE",
    url: `${API}/notes/${OTHER_UUID}`,
    headers: BEARER,
    second: 5,
  });

  assert.ok(
    !callsOf([SIGN_IN, list, READ]).some((call) =>
      call.startsWith("other user")
    )
  );
  assert.match(
    notesOf([SIGN_IN, list, READ]),
    /other user: GET \/notes\/\*: .*no POST of this recording gave its id/u
  );
  assert.deepEqual(
    callsOf([SIGN_IN, MAKE, old]),
    ["no sign-in: POST /notes"],
    "nothing is sent to a record that only the recording knows"
  );
  assert.match(
    notesOf([SIGN_IN, MAKE, old]),
    /DELETE \/notes\/\*: .*id from the recording/u
  );
  assert.ok(
    callsOf([SIGN_IN, MAKE, write]).includes("other user: DELETE /notes/*")
  );
});

test("which steps get a test: a write to a record from a list is sent to nobody else, and one that makes a new record below it is", () => {
  const token = { ...BEARER, "X-CSRF-Token": "csrf-abc123def456" };
  const list = harEntry({
    url: `${API}/notes`,
    headers: BEARER,
    response: { csrfToken: "csrf-abc123def456", list: [{ id: UUID }] },
    second: 2,
  });
  const write = (
    method: string,
    path: string,
    response: unknown,
    second: number
  ): Entry =>
    harEntry({
      method,
      url: `${API}/notes/${UUID}${path}`,
      headers: token,
      response,
      second,
    });
  const changes = [
    write("DELETE", "", {}, 4),
    write("PATCH", "", { id: UUID }, 5),
    write("POST", "/archive", { id: UUID }, 6),
  ];
  const make = write("POST", "/pages", { id: OTHER_UUID }, 7);
  const change = harEntry({
    method: "DELETE",
    url: `${API}/notes/${UUID}/pages/${OTHER_UUID}`,
    headers: token,
    second: 8,
  });

  assert.deepEqual(callsOf([SIGN_IN, list, ...changes]), [
    "no sign-in: GET /notes",
  ]);
  for (const call of [
    "DELETE /notes/*",
    "PATCH /notes/*",
    "POST /notes/*/archive",
  ]) {
    for (const kind of ["no sign-in", "no CSRF token"]) {
      assert.ok(
        notesOf([SIGN_IN, list, ...changes]).includes(
          `${kind}: ${call}: it changes a record that was there before the run`
        ),
        call
      );
    }
  }
  assert.deepEqual(
    new Set(callsOf([SIGN_IN, list, make, change]).slice(1)),
    new Set([
      "no sign-in: POST /notes/*/pages",
      "no CSRF token: POST /notes/*/pages",
      "no sign-in: DELETE /notes/*/pages/*",
      "no CSRF token: DELETE /notes/*/pages/*",
      "other user: DELETE /notes/*/pages/*",
    ])
  );
});

const WITH_TOKEN = { ...BEARER, "X-CSRF-Token": "csrf-abc123def456" };
const TOKEN = harEntry({
  url: `${API}/csrf`,
  headers: BEARER,
  response: { csrfToken: "csrf-abc123def456" },
  second: 2,
});
const writeOf = (
  method: string,
  path: string,
  body: unknown,
  response: unknown,
  more: EntryMore = {}
): Entry =>
  harEntry({
    method,
    url: `${API}${path}`,
    headers: WITH_TOKEN,
    body,
    response,
    second: 4,
    ...more,
  });
const mutation = (
  operationName: string,
  text: string,
  variables: unknown = {}
) => ({
  operationName,
  query: `mutation ${operationName} { ${text} }`,
  variables,
});
const SET_THEME = mutation("SetTheme", 'setTheme(theme: "dark") { theme }');
const THEME_SET = { data: { setTheme: { theme: "dark" } } };
const CHANGE_NOTE = {
  ...mutation("ChangeNote", "changeNote(id: $id) { id }", { id: UUID }),
  query: "mutation ChangeNote($id: ID!) { changeNote(id: $id) { id } }",
};
const NOTE_CHANGED = { data: { changeNote: { id: UUID } } };
const ADD_NOTE = mutation("AddNote", "addNote { id }");
const NOTE_ADDED = { data: { addNote: { id: OTHER_UUID } } };
/** What the refusal test does with the last of these writes: the kinds it sends, and the notes about it. */
const handled = (write: Entry) => {
  const { calls, notes } = made([SIGN_IN, TOKEN, MAKE, write]);
  return {
    kinds: [
      ...new Set(
        calls.filter(({ index }) => index === 3).map(({ kind }) => kind)
      ),
    ],
    notes: notes.join("\n"),
  };
};

const NAMES_NO_RECORD: Record<string, Entry> = {
  "a PUT without an id": writeOf(
    "PUT",
    "/me/settings",
    { theme: "dark" },
    { theme: "dark" }
  ),
  "a PATCH without an id": writeOf(
    "PATCH",
    "/profile",
    { name: "Sam" },
    { name: "Sam" }
  ),
  "a PUT whose answer has an id that was not seen before": writeOf(
    "PUT",
    "/me/settings",
    { theme: "dark" },
    { id: OTHER_UUID, theme: "dark" }
  ),
  "a DELETE without an id": writeOf("DELETE", "/cart", undefined, {}),
  "a POST that saves a setting": writeOf(
    "POST",
    "/settings",
    { theme: "dark" },
    { ok: true }
  ),
  "a POST whose answer has only an id that was seen before": writeOf(
    "POST",
    "/settings",
    { theme: "dark" },
    { id: UUID }
  ),
  "a POST whose answer has only the id of a person": writeOf(
    "POST",
    "/settings",
    { theme: "dark" },
    { theme: "dark", user: { id: OTHER_UUID } }
  ),
  "a POST whose answer has only the id of the request": writeOf(
    "POST",
    "/settings",
    { theme: "dark" },
    { theme: "dark", requestId: OTHER_UUID }
  ),
  "a POST with an empty answer": writeOf("POST", "/seen", {}, "", {
    status: 204,
  }),
  "a POST whose answer was lost": writeOf("POST", "/seen", {}, undefined, {
    text: undefined,
  }),
  "a sign-out": writeOf("POST", "/auth/sign-out", {}, {}),
  "a GraphQL mutation without an id": writeOf(
    "POST",
    "/graphql",
    SET_THEME,
    THEME_SET
  ),
  "a GraphQL mutation with the id in its text": writeOf(
    "POST",
    "/graphql",
    mutation("ChangeNote", `changeNote(id: "${UUID}") { id }`),
    NOTE_CHANGED
  ),
  "a batch that changes a record of the run and a setting": writeOf(
    "POST",
    "/graphql",
    [CHANGE_NOTE, SET_THEME],
    [NOTE_CHANGED, THEME_SET]
  ),
  "a batch that makes a record and changes a setting": writeOf(
    "POST",
    "/graphql",
    [ADD_NOTE, SET_THEME],
    [NOTE_ADDED, THEME_SET]
  ),
  "a batch that makes a record and changes one whose id stands in its text":
    writeOf(
      "POST",
      "/graphql",
      [ADD_NOTE, mutation("ChangeNote", `changeNote(id: "${UUID}") { id }`)],
      [NOTE_ADDED, NOTE_CHANGED]
    ),
  "a batch that got one answer for all": writeOf(
    "POST",
    "/graphql",
    [ADD_NOTE, ADD_NOTE],
    NOTE_ADDED
  ),
};
for (const [name, write] of Object.entries(NAMES_NO_RECORD)) {
  test(`which steps get a test: ${name} names no record and makes none, so it is sent to nobody and listed`, () => {
    const { kinds, notes } = handled(write);

    assert.deepEqual(kinds, []);
    assert.match(
      notes,
      /no CSRF token: .*: it names no record that the run made, and its answer gave no id of a new one, so it can change something that was there before the run, such as a setting/u
    );
    assert.match(
      notes,
      name === "a sign-out"
        ? /no sign-in: .*: it ends the session/u
        : /no sign-in: .*: it names no record that the run made/u
    );
  });
}

const BOTH_KINDS = ["no sign-in", "no CSRF token"];
const ALL_KINDS = [...BOTH_KINDS, "other user"];
const STILL_TESTED: Record<string, [write: Entry, wanted: string[]]> = {
  "a POST that makes a record": [
    writeOf("POST", "/pages", {}, { id: OTHER_UUID }),
    BOTH_KINDS,
  ],
  "a POST that makes a record with a short number as its id, also when an earlier answer has that number in a time":
    [writeOf("POST", "/pages", {}, { id: 42 }), BOTH_KINDS],
  "a POST that makes a record below one of the run": [
    writeOf("POST", `/notes/${UUID}/pages`, {}, { id: OTHER_UUID }),
    ALL_KINDS,
  ],
  "a change of a record of the run": [
    writeOf("PATCH", `/notes/${UUID}`, { text: "ho" }, { ok: true }),
    ALL_KINDS,
  ],
  "a DELETE of a record of the run, with an empty answer": [
    writeOf("DELETE", `/notes/${UUID}`, undefined, "", { status: 204 }),
    ALL_KINDS,
  ],
  "a GraphQL mutation that makes a record": [
    writeOf("POST", "/graphql", ADD_NOTE, NOTE_ADDED),
    BOTH_KINDS,
  ],
  "a GraphQL mutation that changes a record of the run": [
    writeOf("POST", "/graphql", CHANGE_NOTE, NOTE_CHANGED),
    ALL_KINDS,
  ],
  "a batch that changes a record of the run, makes one and reads": [
    writeOf(
      "POST",
      "/graphql",
      [CHANGE_NOTE, ADD_NOTE, { query: "query Me { me { name } }" }],
      [NOTE_CHANGED, NOTE_ADDED, { data: { me: { name: "Sam" } } }]
    ),
    ALL_KINDS,
  ],
  "a GET without an id": [
    harEntry({
      url: `${API}/me/settings`,
      headers: BEARER,
      response: { theme: "dark" },
      second: 4,
    }),
    ["no sign-in"],
  ],
  "a GraphQL query sent by POST": [
    harEntry({
      method: "POST",
      url: `${API}/graphql`,
      headers: BEARER,
      body: { query: "query Me { me { name } }" },
      response: { data: { me: { name: "Sam" } } },
      second: 4,
    }),
    ["no sign-in"],
  ],
};
for (const [name, [write, wanted]] of Object.entries(STILL_TESTED)) {
  test(`which steps get a test: ${name} is tested`, () => {
    const { calls, notes } = made([
      SIGN_IN,
      {
        ...TOKEN,
        response: {
          ...TOKEN.response,
          content: {
            mimeType: "application/json",
            text: '{"csrfToken":"csrf-abc123def456","at":"2026-12-14T18:00:42Z"}',
          },
        },
      },
      MAKE,
      write,
    ]);

    assert.deepEqual(
      new Set(calls.filter(({ index }) => index === 3).map(({ kind }) => kind)),
      new Set(wanted)
    );
    assert.deepEqual(notes, []);
  });
}

test("which steps get a test: a POST whose answer has a short number as its id that a list had before makes nothing", () => {
  const list = harEntry({
    url: `${API}/pages`,
    headers: BEARER,
    response: [{ id: 42 }],
    second: 3,
  });

  assert.ok(
    !callsOf([
      SIGN_IN,
      list,
      writeOf("POST", "/settings", { theme: "dark" }, { id: 42 }),
    ]).includes("no sign-in: POST /settings")
  );
  assert.ok(
    callsOf([
      SIGN_IN,
      list,
      writeOf("POST", "/pages", {}, { id: 43 }),
    ]).includes("no sign-in: POST /pages")
  );
});
