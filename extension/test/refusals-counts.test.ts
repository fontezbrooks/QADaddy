// The numbers of the steps that get a refusal test, the same call sent twice, and the rarer kinds of steps.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { fromHar, refusalTest } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { harEntry, itemAt, there } from "./helpers.ts";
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
  recordingOf,
  runNotes,
} from "./refusal-recordings.ts";

// ---------- the same call before the sign-in and after it ----------

test("a call that the page sent before the sign-in too, with other values, is tested, and its failure says so", async () => {
  const before = harEntry({
    url: `${API}/flags?of=page`,
    response: { a: 1 },
    second: 0,
  });
  const after = harEntry({
    url: `${API}/flags?of=team`,
    headers: BEARER,
    response: { a: 1 },
    second: 3,
  });
  const { problems } = await runNotes(
    [
      before,
      SIGN_IN,
      after,
      { ...READ, request: { ...READ.request, url: `${API}/mine` } },
    ],
    () => ({ status: 200, body: '{"a":1}' })
  );

  assert.equal(problems.length, 2);
  assert.match(
    itemAt(problems, 0),
    /^Step 3, GET \/flags, was NOT refused without sign-in/u
  );
  assert.match(
    itemAt(problems, 0),
    /The page sends this call before the sign-in too, so it may be open on purpose\. Look whether it answers more for these values than anybody may see\./u
  );
  assert.doesNotMatch(itemAt(problems, 1), /before the sign-in too/u);
});

test("the same call before the sign-in is known by the operation of GraphQL, not by the address alone", () => {
  const query = (
    operation: Record<string, unknown>,
    second: number,
    headers: Record<string, string>,
    variables: unknown
  ): Entry =>
    harEntry({
      method: "POST",
      url: `${API}/graphql`,
      headers,
      body: { ...operation, variables },
      response: { data: { a: 1 } },
      second,
    });
  const isMarked = (
    first: Record<string, unknown>,
    then: Record<string, unknown>
  ): boolean =>
    made([
      query(first, 0, {}, { of: 1 }),
      SIGN_IN,
      query(then, 3, BEARER, { of: 2 }),
    ]).text.includes("isAlsoBefore: true");
  const [flags, me] = [
    { operationName: "Flags", query: "query Flags { a }" },
    { operationName: "Me", query: "query Me { a }" },
  ];

  assert.ok(isMarked(flags, flags));
  assert.ok(!isMarked(flags, me));
  assert.ok(
    isMarked({ query: "{ a }" }, { query: "{ a }" }),
    "without a name its text tells"
  );
  assert.ok(!isMarked({ query: "{ a }" }, { query: "{ a b }" }));
  assert.ok(isMarked({ query: "{ a }" }, { query: "{ a }" }));
});

// ---------- the numbers ----------

test("the numbers of the steps add up: tested, the same again, left out, and not signed in", () => {
  const list = (second: number): Entry =>
    harEntry({
      url: `${API}/notes`,
      headers: BEARER,
      response: [{ id: UUID }],
      second,
    });
  const error = (second: number): Entry => ({
    ...harEntry({ url: `${API}/broken?at=${second}`, headers: BEARER, second }),
    response: { status: 500, headers: [], content: {} },
  });
  const entries = [
    harEntry({ url: `${API}/open`, second: 0 }),
    SIGN_IN,
    MAKE,
    READ,
    list(4),
    list(5),
    list(6),
    error(7),
    error(8),
    harEntry({ url: `${API}/marked`, headers: BEARER, second: 9 }),
    harEntry({ url: "https://cdn.example.com/words", second: 10 }),
  ];
  const { counts, summary, notes, text } = made(entries, {
    statuses: {},
    openCalls: ["GET /marked"],
  });

  assert.deepEqual(counts, {
    steps: 11,
    tested: 3,
    repeated: 2,
    leftOut: 2,
    open: 1,
    early: 2,
    notSignedIn: 1,
    notReplayed: 0,
  });
  const { steps, ...parts } = counts;
  assert.equal(
    Object.values(parts).reduce((sum, number) => sum + number, 0),
    steps
  );
  assert.equal(
    summary,
    'Of 11 recorded calls 3 are tested. 2 more are exactly the same as a tested one. 2 are left out, and the reasons are listed. 1 is in "Calls not to check". 2 came before the sign-in or are the sign-in. 1 was sent without a session, a token or a key.'
  );
  assert.deepEqual(notes, [
    "GET /broken: it was recorded with the status 500, so nothing shows that the call is right (2 calls: steps 8 and 9)",
  ]);
  assert.ok(text.includes(`// ${summary}`));
});

for (const name of [
  "csrf",
  "api-key",
  "share",
  "action",
  "signin",
  "clock-room",
]) {
  test(`the numbers of the ${name} recording add up`, () => {
    const recording =
      name === "clock-room"
        ? fromHar(
            readFileSync(
              new URL("fixtures/clock-room-chain.har.json", import.meta.url),
              "utf-8"
            )
          )
        : fixture(name);
    const { counts, calls } = refusalTest(recording);
    const { steps, ...parts } = there(counts, "the counts");

    assert.equal(
      Object.values(parts).reduce((sum, number) => sum + number, 0),
      steps
    );
    assert.equal(parts.tested, new Set(calls.map(({ index }) => index)).size);
  });
}

test("a GraphQL read whose recorded answer held no data is left out, and the reason says what stays unseen and how to get it tested", () => {
  const empty = harEntry({
    method: "POST",
    url: `${API}/graphql`,
    headers: BEARER,
    body: { operationName: "Notes", query: "query Notes { notes { id } }" },
    response: { data: { notes: [] } },
    second: 3,
  });

  assert.deepEqual(callsOf([SIGN_IN, MAKE, empty]), [
    "no sign-in: POST /notes",
  ]);
  assert.match(
    notesOf([SIGN_IN, MAKE, empty]),
    /POST \/graphql Notes: its recorded answer held no data, an empty list for example, so a refusal would look the same\. A hole here stays unseen\. Record it again when there is something in it, and it is tested$/u
  );
});

for (const [what, response] of Object.entries({
  "errors next to its data": {
    errors: [{ message: "slow" }],
    data: { notes: [{ id: UUID }] },
  },
  "no JSON at all": "<html>Sign in</html>",
})) {
  test(`a GraphQL read whose recorded answer held ${what} is left out, because a refusal would look the same`, () => {
    const read = harEntry({
      method: "POST",
      url: `${API}/graphql`,
      headers: BEARER,
      body: { operationName: "Notes", query: "query Notes { notes { id } }" },
      response,
      second: 3,
    });

    assert.deepEqual(callsOf([SIGN_IN, MAKE, read]), [
      "no sign-in: POST /notes",
    ]);
    assert.match(
      notesOf([SIGN_IN, MAKE, read]),
      /POST \/graphql Notes: its recorded answer held no data/u
    );
  });
}

test("which steps get a test: a record whose answer was nothing but its id is asked for by the second user", () => {
  const make = {
    ...MAKE,
    response: {
      ...MAKE.response,
      content: { mimeType: "application/json", text: JSON.stringify(UUID) },
    },
  };

  assert.ok(
    callsOf([SIGN_IN, make, READ]).includes("other user: GET /notes/*")
  );
});

test("which steps get a test: a form with a field without a name before the user name is a sign-in too", () => {
  const signIn = {
    ...SIGN_IN,
    request: {
      ...SIGN_IN.request,
      headers: [
        { name: "Content-Type", value: "application/x-www-form-urlencoded" },
      ],
      postData: {
        mimeType: "application/x-www-form-urlencoded",
        text: "=1&username=sam&password=secret-1",
      },
    },
  };

  assert.ok(callsOf([signIn, MAKE, READ]).includes("other user: GET /notes/*"));
});

test("which steps get a test: a record is new also when the answer to a call before it was lost", () => {
  const lost = harEntry({
    url: `${API}/me`,
    headers: BEARER,
    text: undefined,
    second: 2,
  });

  assert.ok(callsOf([SIGN_IN, lost, MAKE]).includes("no sign-in: POST /notes"));
});

test("which steps get a test: a write that has its CSRF token in its body too is not sent without the token, and is listed", () => {
  const token = harEntry({
    url: `${API}/csrf`,
    headers: BEARER,
    response: { csrfToken: "csrf-abc123def456" },
    second: 2,
  });
  const make = harEntry({
    method: "POST",
    url: `${API}/notes`,
    headers: { ...BEARER, "X-CSRF-Token": "csrf-abc123def456" },
    body: { _csrf: "csrf-abc123def456" },
    response: { id: UUID },
    second: 3,
  });

  assert.deepEqual(callsOf([SIGN_IN, token, make]), [
    "no sign-in: GET /csrf",
    "no sign-in: POST /notes",
  ]);
  assert.match(
    notesOf([SIGN_IN, token, make]),
    /no CSRF token: POST \/notes: it has the token in its address or its body too/u
  );
});

test("a long chain in which each record hangs under the two before it is planned at once", () => {
  const id = (number: number): string =>
    `11111111-1111-4111-8111-${String(number).padStart(12, "0")}`;
  const chain = Array.from({ length: 45 }, (_, at) =>
    harEntry({
      method: "POST",
      url: `${API}/notes`,
      headers: BEARER,
      body: {
        firstId: at > 0 ? id(at - 1) : "none",
        secondId: at > 1 ? id(at - 2) : "none",
      },
      response: { id: id(at) },
      second: at + 2,
    })
  );
  const started = performance.now();

  assert.ok(
    callsOf([SIGN_IN, ...chain]).some((call) => call.startsWith("other user"))
  );
  assert.ok(performance.now() - started < 5000);
});

test("which steps get a test: the id of a person in the answer to a write is not a record that the write made", () => {
  for (const response of [
    { id: OTHER_UUID, ownerId: UUID },
    { id: OTHER_UUID, owner: { id: UUID } },
  ]) {
    const make = harEntry({
      method: "POST",
      url: `${API}/notes`,
      headers: BEARER,
      body: {},
      response,
      second: 2,
    });
    const remove = harEntry({
      method: "DELETE",
      url: `${API}/users/${UUID}`,
      headers: BEARER,
      second: 3,
    });

    assert.ok(
      !callsOf([SIGN_IN, make, remove]).some((call) =>
        call.startsWith("other user")
      )
    );
  }
});

test("which steps get a test: ids in a query, a form and a JSON body, and an unticked link is an id from the recording", () => {
  const query = harEntry({
    url: `${API}/search?note=${UUID}`,
    headers: BEARER,
    second: 3,
  });
  const form = harEntry({
    method: "POST",
    url: `${API}/share`,
    headers: BEARER,
    type: "application/x-www-form-urlencoded",
    body: `noteId=${UUID}&to=x`,
    second: 4,
  });
  const json = harEntry({
    method: "POST",
    url: `${API}/copy`,
    headers: BEARER,
    body: { noteId: UUID },
    second: 5,
  });

  const others = callsOf([SIGN_IN, MAKE, query, form, json]).filter((call) =>
    call.startsWith("other user")
  );
  assert.deepEqual(others, [
    "other user: GET /search",
    "other user: POST /share",
    "other user: POST /copy",
  ]);

  const unticked = refusalTest({
    ...recordingOf([SIGN_IN, MAKE, json]),
    untickedLinks: ['2:body:["noteId"]'],
  });
  assert.ok(unticked.calls.every(({ call }) => call !== "POST /copy"));
});

test("a call with a password or a token in its body is not sent without sign-in, and the reason is listed", () => {
  const renew = harEntry({
    method: "POST",
    url: `${API}/renew`,
    headers: BEARER,
    body: { refreshToken: "abcdef123456" },
    second: 3,
  });

  assert.deepEqual(callsOf([SIGN_IN, MAKE, renew]), [
    "no sign-in: POST /notes",
  ]);
  assert.match(
    notesOf([SIGN_IN, MAKE, renew]),
    /no sign-in: POST \/renew: .*password or a token in its body/u
  );
});
