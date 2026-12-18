// Which steps get a refusal test when the recording does not hold the sign-in.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry } from "../lib/types.ts";
import { harEntry, there } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";
import {
  API,
  MAKE,
  READ,
  SIGN_IN,
  UUID,
  callsOf,
  made,
  notesOf,
} from "./refusal-recordings.ts";

// ---------- a recording without its sign-in ----------

// The page asks for its settings before anybody is signed in, and its first answer sets a cookie. The sign-in goes to another address, which is
// not in the recording. From then on every call has a token that no recorded answer gave.
const VISIT = { Cookie: "visit=abc" };
const OUTSIDE = { ...VISIT, Authorization: "Bearer token-from-elsewhere-123" };
// Accept-Encoding comes from the network, as Cookie does: a call that was recorded with it and without a Cookie had none.
const WHOLE = { "Accept-Encoding": "gzip" };
const GIVES = {
  responseHeaders: { "Set-Cookie": "visit=abc; Path=/" },
  second: 1,
};
const helloOf = (path: string, more: EntryMore = {}): Entry =>
  harEntry({
    url: `${API}${path}`,
    headers: WHOLE,
    response: { ok: true },
    ...GIVES,
    ...more,
  });
const HELLO = helloOf("/hello");
/** The first call as a GraphQL query sent by POST, with the body as it is. */
const askHello = (body: unknown, more: EntryMore = {}): Entry =>
  helloOf("/graphql", {
    method: "POST",
    body,
    response: { data: { ok: true } },
    ...more,
  });
const asked = (
  path: string,
  headers: Record<string, string>,
  second: number,
  more: EntryMore = {}
): Entry =>
  harEntry({
    url: `${API}${path}`,
    headers,
    response: { text: path },
    second,
    ...more,
  });
const EARLY = asked("/settings?of=page", VISIT, 2);
const LATER = [asked("/me", OUTSIDE, 4), asked("/notes", OUTSIDE, 5)];

test("no sign-in in the recording: it is said, with what it means and what to do", () => {
  const { noSignIn, text } = made([HELLO, EARLY, ...LATER]);

  assert.match(noSignIn, /^The recording holds no sign-in/u);
  assert.match(
    noSignIn,
    /cannot tell for sure which calls were sent signed in/u
  );
  assert.match(noSignIn, /another address.*"Origins to keep"/u);
  assert.ok(
    text
      .split("\n")
      .filter((line) => line.startsWith("//"))
      .join("\n")
      .includes(noSignIn)
  );
  assert.equal(made([SIGN_IN, MAKE, READ]).noSignIn, "");
});

test("no sign-in in the recording: a call that the page sent without a session, a token or a key is listed and not tested", () => {
  assert.deepEqual(callsOf([HELLO, EARLY, ...LATER]), [
    "no sign-in: GET /me",
    "no sign-in: GET /notes",
  ]);
  assert.match(
    notesOf([HELLO, EARLY, ...LATER]),
    /no sign-in: GET \/settings: the page itself sent it before it had a token, with no more than a cookie that everybody gets/u
  );
});

// Each of these could be a call that was signed in, so it has to stay in the test.
const NOT_CERTAIN: Record<string, Entry[]> = {
  "no later call has a token: the cookie can be the session": [
    HELLO,
    EARLY,
    asked("/me", VISIT, 4),
  ],
  "a later call has no token: not every signed-in call needs one": [
    HELLO,
    EARLY,
    ...LATER,
    asked("/team", VISIT, 6),
  ],
  "only writes have the token: the reads are signed in by the cookie": [
    HELLO,
    EARLY,
    asked("/notes", { ...VISIT, "X-CSRF-Token": "csrf-from-the-page-1" }, 4, {
      method: "POST",
      body: {},
      response: { id: UUID },
    }),
  ],
  "a recorded answer gave the token: it is no sign of a sign-in elsewhere": [
    HELLO,
    EARLY,
    asked("/token", VISIT, 3, {
      response: { accessToken: "token-from-elsewhere-123" },
    }),
    ...LATER,
  ],
  "it has a cookie that no recorded answer set: that can be an older session": [
    HELLO,
    asked("/settings?of=page", { Cookie: "visit=abc; sid=old" }, 2),
    ...LATER,
  ],
  "its cookies were not recorded": [
    HELLO,
    asked("/settings?of=page", {}, 2),
    ...LATER,
  ],
  "the cookie came from a write: that can be a sign-in with a code": [
    helloOf("/hello", { method: "POST", body: { pin: "x" } }),
    EARLY,
    ...LATER,
  ],
  "the cookie came from an address with a code in it: that can be a link from a mail":
    [helloOf("/hello?t=abc123def456ghi"), EARLY, ...LATER],
  "the cookie came from a short code in the address": [
    helloOf("/hello?code=1234"),
    EARLY,
    ...LATER,
  ],
  "the cookie came from a sign-in page": [
    helloOf("/auth/callback"),
    EARLY,
    ...LATER,
  ],
  "the cookie came from a call with a cookie of its own": [
    helloOf("/hello", { headers: { ...WHOLE, Cookie: "old=1" } }),
    EARLY,
    ...LATER,
  ],
  "it has a token in its address": [
    HELLO,
    asked("/settings?token=abc123def456", VISIT, 2),
    ...LATER,
  ],
};
for (const [why, entries] of Object.entries(NOT_CERTAIN)) {
  test(`no sign-in in the recording: the call stays in the test when ${why}`, () => {
    assert.ok(callsOf(entries).includes("no sign-in: GET /settings"));
  });
}

// What the first call holds, whose answer set the cookie. With each of these somebody could have been signed in, or nobody can read it.
const TEXT = "query { ok: check";
const CAN_SIGN_IN: Record<string, Entry> = {
  "a text in the query": askHello({
    query: 'query { verify(code: "1234") { ok } }',
  }),
  "a text in a query whose names say nothing": askHello({
    operationName: "Load",
    query: 'query Load { a(b: "fluffy") { c } }',
  }),
  "a number in the query": askHello({ query: `${TEXT}(b: 1234) }` }),
  "a small number in the query": askHello({ query: `${TEXT}(b: 7) }` }),
  "a word without quotes in the query": askHello({
    query: `${TEXT}(b: FLUFFY) }`,
  }),
  "a block text in the query": askHello({
    query: `${TEXT}(b: """\n1234\n""") }`,
  }),
  "a text in an input object": askHello({
    query: `${TEXT}(input: { b: { c: "x" } }) }`,
  }),
  "a word in an input object next to a variable": askHello({
    query: `query Q($a: ID) { check(input: { a: $a, b: FLUFFY }) }`,
    variables: { a: "x" },
  }),
  "a text in a list": askHello({ query: `${TEXT}(list: ["x", "y"]) }` }),
  "a text behind a variable": askHello({
    query: 'query Q($a: ID) { check(a: $a, b: "x") }',
    variables: { a: "x" },
  }),
  "a value that a variable has by itself": askHello({
    query: "query Q($a: Int = 1234) { check(a: $a) }",
  }),
  "a text in a directive": askHello({
    query: 'query { me @as(who: "x") { ok } }',
  }),
  "a comment in the query": askHello({ query: "query { # 1234\n me }" }),
  "a query that is cut off": askHello({ query: "query { check(a: $a" }),
  "a text in the second part of a batch": askHello(
    [{ query: "query { a }" }, { query: 'query { b(c: "x") }' }],
    { response: [{ data: { a: 1 } }, { data: { b: 1 } }] }
  ),
  "a field that signs in, without a value": askHello({
    query: "query { loginAsGuest { ok } }",
  }),
  "a text in a query in the address": helloOf(
    `/graphql?query=${encodeURIComponent('{ check(b: "x") }')}`
  ),
  "a word in a query in the address": helloOf(
    `/graphql?query=${encodeURIComponent("query { check(b: FLUFFY) }")}`
  ),
  "a persisted query without its text": askHello({
    operationName: "Load",
    extensions: { persistedQuery: { version: 1, sha256Hash: "ab" } },
  }),
  "a persisted query in the address, with its variables": helloOf(
    `/graphql?operationName=Load&variables=${encodeURIComponent('{"a":"1234"}')}`
  ),
  "a persisted query in the address, with its hash": helloOf(
    `/graphql?operationName=Load&extensions=${encodeURIComponent('{"persistedQuery":{"sha256Hash":"ab"}}')}`
  ),
  "a variable with a short code": askHello({
    query: "query Q($a: String) { check(a: $a) }",
    variables: { a: "x7Kp" },
  }),
  "a variable with an address for mail": askHello({
    query: "query Q($a: String) { check(a: $a) }",
    variables: { a: "sam@example.com" },
  }),
  "a variable with several words": askHello({
    query: "query Q($a: String) { check(a: $a) }",
    variables: { a: "correct horse battery" },
  }),
  "a variable with JSON in it": askHello({
    query: "query Q($a: String) { check(a: $a) }",
    variables: { a: '{"b":"c"}' },
  }),
  "a short code in the address": helloOf("/hello?of=x7Kp"),
  "a code as the name of a parameter": helloOf("/hello?x7Kp9"),
  "a short code in the path": helloOf("/j/x7Kp"),
  "a body that is neither JSON nor a form": helloOf("/hello", {
    method: "GET",
    body: "x7Kp",
    type: "text/plain",
  }),
  "a header with a name of its own": helloOf("/hello", {
    headers: { ...WHOLE, "Session-Id": "abc" },
  }),
  "a header with a value of its own": helloOf("/hello", {
    headers: { ...WHOLE, "My-Thing": "x7Kp9" },
  }),
  "a key of the app in a header": helloOf("/hello", {
    headers: { ...WHOLE, "X-Api-Key": "abc" },
  }),
  "headers that Chrome did not record whole": helloOf("/hello", {
    headers: {},
  }),
};
for (const [what, first] of Object.entries(CAN_SIGN_IN)) {
  test(`no sign-in in the recording: a read after it stays in the test when the first call had ${what}`, () => {
    const { calls } = made([first, EARLY, ...LATER]);
    assert.ok(calls.some(({ call }) => call === "GET /settings"));
  });
}

// The same for the call itself that would be left out: what it sends can be a session.
const CAN_BE_SESSION: Record<string, Entry> = {
  "a header with a name of its own": asked(
    "/settings",
    { ...VISIT, "Session-Id": "abc" },
    2
  ),
  "a session in its address": asked("/settings?sid=x7Kp9", VISIT, 2),
  "a session in its address that is a plain word": asked(
    "/settings?sid=abc",
    VISIT,
    2
  ),
  "a key in its address that is a plain word": asked(
    "/settings?key=abc",
    VISIT,
    2
  ),
  "a body of several parts, of which one can be a file": asked(
    "/settings",
    VISIT,
    2,
    {
      type: "multipart/form-data; boundary=x",
      body: '--x\r\nContent-Disposition: form-data; name="a"; filename="b"\r\n\r\nx7Kp\r\n--x--\r\n',
    }
  ),
  "a text in its query": harEntry({
    method: "POST",
    url: `${API}/settings`,
    headers: VISIT,
    body: { query: '{ me(session: "x") }' },
    response: { data: { me: 1 } },
    second: 2,
  }),
  "a body that nobody can read": asked("/settings", VISIT, 2, {
    body: "x7Kp",
    type: "text/plain",
  }),
};
for (const [what, entry] of Object.entries(CAN_BE_SESSION)) {
  test(`no sign-in in the recording: a call stays in the test when it has ${what}`, () => {
    assert.ok(
      made([HELLO, entry, ...LATER]).calls.some(({ index }) => index === 1)
    );
  });
}

test("no sign-in in the recording: a very long text in a query is looked through at once", () => {
  const started = performance.now();
  made([
    askHello({ query: `query { a(b: ${"x".repeat(300_000)}) }` }),
    EARLY,
    ...LATER,
  ]);
  assert.ok(performance.now() - started < 2000);
});

const HARMLESS: Record<string, Entry> = {
  "a read without anything": HELLO,
  "a query without an argument": askHello({
    operationName: "Settings2",
    query:
      "query Settings2 { settings { theme ...Words } } fragment Words on Settings { words { title } }",
  }),
  "a query without a name, and an alias in it": askHello({
    query: "{ mine: settings { theme } }",
  }),
  "a query with variables that hold nothing secret": askHello({
    operationName: "Settings",
    query:
      "query Settings($of: Place!, $langs: [String!]!, $n: Int, $on: Boolean) { settings(of: $of, langs: $langs, n: $n) @include(if: $on) { theme } }",
    variables: {
      of: "PAGE",
      langs: ["en-US", "de"],
      n: 20,
      on: true,
      at: null,
    },
  }),
  "a batch of such queries": askHello(
    [
      { query: "query { a }" },
      {
        query: "query Q($of: Place) { b(of: $of) }",
        variables: { of: "page" },
      },
    ],
    { response: [{ data: { a: 1 } }, { data: { b: 1 } }] }
  ),
  "a query in the address without an argument": helloOf(
    `/graphql?query=${encodeURIComponent("{ settings { theme } }")}`
  ),
  "words in the address, and a version in the path": helloOf(
    "/api/v2/page-settings.json?of=page&lang=en-US&n=20"
  ),
  "the headers of a browser, and one of its own with a word": helloOf(
    "/hello",
    {
      headers: {
        ...WHOLE,
        "User-Agent": "Mozilla/5.0",
        "sec-ch-ua": '"Chromium";v="140"',
        Referer: `${API}/start?x=7Kp9`,
        "X-Requested-With": "XMLHttpRequest",
      },
    }
  ),
};
for (const [what, first] of Object.entries(HARMLESS)) {
  test(`no sign-in in the recording: the call before the token is listed and not tested when the first call was ${what}`, () => {
    const { calls, notes } = made([first, EARLY, ...LATER]);
    assert.ok(!calls.some(({ call }) => call === "GET /settings"));
    assert.ok(
      notes.some((note) =>
        note.startsWith("no sign-in: GET /settings: the page itself sent it")
      )
    );
  });
}

const SENT_BEFORE: [had: string, entries: Entry[]][] = [
  [
    "no cookie and no token",
    [helloOf("/flags"), ...LATER, asked("/flags", OUTSIDE, 6)],
  ],
  [
    "only a cookie that everybody gets",
    [HELLO, asked("/flags", VISIT, 2), ...LATER, asked("/flags", OUTSIDE, 6)],
  ],
];
for (const [had, entries] of SENT_BEFORE) {
  test(`no sign-in in the recording: a call that the page also sent with ${had} says so when it is named as open`, () => {
    const { text } = made(entries);

    assert.deepEqual(
      text.match(/\{ step: \d+, call: "[^"]*"[^}]*isAlsoBefore: true \}/gu),
      [
        `{ step: ${entries.length}, call: "GET /flags", isWrite: false, isAlsoBefore: true }`,
      ]
    );
  });
}

test("a recording with its sign-in is not changed by that rule", () => {
  const entries = [
    HELLO,
    { ...SIGN_IN, startedDateTime: there(EARLY.startedDateTime, "its time") },
    asked("/settings", VISIT, 3),
    ...LATER,
  ];

  assert.ok(callsOf(entries).includes("no sign-in: GET /me"));
  assert.doesNotMatch(notesOf(entries), /the page itself sent it/u);
});
