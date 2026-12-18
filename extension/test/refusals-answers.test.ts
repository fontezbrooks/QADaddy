// What the refusal test takes for a refusal, and what it says of a call that may be open. It runs here against a small copy of the
// demo's API (mini-site.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { refusalTest } from "../lib/recording.ts";
import {
  DEFAULT_STATUSES,
  NO_CHOICES,
  parseStatuses,
} from "../lib/refusals.ts";
import type { Entry } from "../lib/types.ts";
import {
  DEMO_ORIGIN,
  get,
  harEntry,
  itemAt,
  stringOf,
  there,
  fieldOf,
} from "./helpers.ts";
import { miniSite, runRefusals } from "./mini-site.ts";
import type { SiteAnswer, SiteCall } from "./mini-site.ts";
import {
  API,
  BEARER,
  BOTH,
  MAKE,
  READ,
  REFUSE,
  SIGN_IN,
  UUID,
  callsOf,
  fixture,
  made,
  notesOf,
  runNotes,
} from "./refusal-recordings.ts";

// ---------- N4: what counts as refused ----------

const run = (answer: SiteAnswer) =>
  runNotes([SIGN_IN, MAKE, READ], (call, kind) =>
    kind === "other user" ? answer : { status: 401 }
  );

test("what counts as refused: the statuses of each kind, and never 400, 408, 422, 429, 5xx or no answer", async () => {
  for (const status of [403, 404]) {
    assert.deepEqual(
      await fieldOf(run({ status }), "problems"),
      [],
      String(status)
    );
  }
  for (const [status, reason] of [
    [400, /wrong in another way/u],
    [401, /not signed in/u],
    [422, /wrong in another way/u],
    [429, /too many calls/u],
    [500, /the site itself failed/u],
    [503, /the site itself failed/u],
    [302, /sent on to/u],
    [409, /409/u],
  ] satisfies [number, RegExp][]) {
    const { problems } = await run({ status, location: "/elsewhere?code=abc" });
    assert.equal(problems.length, 1, String(status));
    assert.match(
      itemAt(problems, 0),
      /^Step 3, GET \/notes\/\*: it is not clear whether this is refused/u
    );
    assert.match(itemAt(problems, 0), reason);
    assert.doesNotMatch(itemAt(problems, 0), /code=abc|was NOT refused/u);
  }
  const { problems } = await run({
    error:
      "connect ECONNRESET\nCall log:\n - Authorization: Bearer token-for-b",
  });
  assert.match(
    itemAt(problems, 0),
    /not clear .*no answer.*connect ECONNRESET/su
  );
  assert.doesNotMatch(itemAt(problems, 0), /token-for/u);
});

const runRedirect = (location: string | undefined) =>
  runNotes([SIGN_IN, MAKE, READ], (call, kind) =>
    kind === "no sign-in" ? { status: 302, location } : { status: 404 }
  );

test("what counts as refused: without sign-in a redirect to a sign-in page, which is not followed, and no other redirect", async () => {
  for (const location of [
    "/login?next=/notes",
    "https://id.example.com/oauth2/start",
    "/users/sign_in",
    "/Account/LogOn",
    "/auth/signin",
  ]) {
    assert.deepEqual(
      await fieldOf(runRedirect(location), "problems"),
      [],
      location
    );
  }
  for (const location of ["/notes/", "/authors", "/", undefined]) {
    const redirected = await runRedirect(location);
    assert.match(redirected.problems[0] ?? "", /not clear/u, String(location));
  }
  const signInRun = await runRedirect("/login");
  assert.ok(signInRun.sent.filter(({ status }) => status === 302).length === 2);
});

const hidden = (_call: SiteCall, kind: string): SiteAnswer => ({
  status: kind === "no sign-in" ? 404 : 410,
});

test("what counts as refused: the setting changes one kind, and takes no status that proves nothing", async () => {
  const entries = [SIGN_IN, MAKE, READ];

  const counted = await runNotes(entries, hidden);
  assert.equal(counted.problems.length, 3);
  assert.deepEqual(
    await fieldOf(
      runNotes(entries, hidden, {
        refusals: {
          statuses: { noSignIn: [404], otherUser: [410] },
          openCalls: [],
        },
      }),
      "problems"
    ),
    []
  );
  assert.deepEqual(parseStatuses("401, 404 403"), {
    statuses: [401, 404, 403],
    invalid: [],
  });
  assert.deepEqual(parseStatuses("200, 400, 422, 429, 500, x, 403"), {
    statuses: [403],
    invalid: ["200", "400", "422", "429", "500", "x"],
  });
  assert.deepEqual(DEFAULT_STATUSES, {
    noSignIn: [401, 403],
    noToken: [403, 419],
    otherUser: [403, 404],
  });
});

const ask = (
  query: string,
  operationName: string,
  second: number,
  response: unknown,
  variables: unknown = {}
): Entry =>
  harEntry({
    method: "POST",
    url: `${API}/graphql`,
    headers: BEARER,
    body: { operationName, query, variables },
    response,
    second,
  });
const GRAPHQL = [
  SIGN_IN,
  ask("mutation AddNote { addNote { id } }", "AddNote", 2, {
    data: { addNote: { id: UUID } },
  }),
  ask(
    "query Note($id: ID!) { note(id: $id) { text } }",
    "Note",
    3,
    { data: { note: { text: "hi" } } },
    { id: UUID }
  ),
];
const UNAUTHENTICATED = JSON.stringify({
  errors: [{ message: "x", extensions: { code: "UNAUTHENTICATED" } }],
  data: null,
});

const ok = (value: unknown): SiteAnswer => ({
  status: 200,
  body: JSON.stringify(value),
});

/** Runs the GraphQL chain on a site that answers with the text `alone` without sign-in, and `foreign` to the second user who asks for the first one's note. */
const runGraphql = ({
  alone = UNAUTHENTICATED,
  foreign = '{"data":{"note":null}}',
}: {
  alone?: string;
  foreign?: string;
}) => {
  let id = 0;
  const answerTo = (call: SiteCall): SiteAnswer => {
    if (call.url.endsWith("/login")) {
      return ok({
        accessToken: `token-for-${get(call.data, "password")}-0000000001`,
      });
    }
    if (!call.headers.Authorization) {
      return { status: 200, body: alone };
    }
    if (get(call.data, "operationName") === "AddNote") {
      return ok({
        data: {
          addNote: { id: `44444444-4444-4444-8444-00000000000${(id += 1)}` },
        },
      });
    }
    // The first user makes its record first: 1 is the first user's, 2 the second one's.
    const isForeign =
      call.headers.Authorization.includes("token-for-b") &&
      stringOf(get(call.data, "variables", "id"), "the id").endsWith("1");
    return isForeign
      ? { status: 200, body: foreign }
      : ok({ data: { note: { text: "hi" } } });
  };
  return runRefusals(
    made(GRAPHQL).text,
    { answerTo },
    {
      env: {
        QADADDY_PASSWORD: "a",
        QADADDY_EMAIL_2: "b@example.com",
        QADADDY_PASSWORD_2: "b",
      },
    }
  );
};

const runBody = (body: unknown) =>
  runGraphql({ foreign: JSON.stringify(body) });

test("GraphQL: errors and an empty answer are told from data", async () => {
  assert.deepEqual(callsOf(GRAPHQL), [
    "no sign-in: POST /graphql AddNote",
    "no sign-in: POST /graphql Note",
    "other user: POST /graphql Note",
  ]);
  for (const body of [
    { data: { note: null } },
    { errors: [{ message: "Not found" }], data: { note: null } },
    { errors: [{ message: "no", extensions: { code: "FORBIDDEN" } }] },
  ]) {
    assert.deepEqual(
      await fieldOf(runBody(body), "problems"),
      [],
      JSON.stringify(body)
    );
  }
  assert.match(
    itemAt(
      await fieldOf(
        runBody({ data: { note: { text: "secret" } } }),
        "problems"
      ),
      0
    ),
    /NOT refused/u
  );
  assert.doesNotMatch(
    itemAt(
      await fieldOf(
        runBody({ data: { note: { text: "secret" } } }),
        "problems"
      ),
      0
    ),
    /The answer was empty/u
  );
  for (const body of [
    { errors: [{ message: "Cannot access 'x' before initialization" }] },
    { errors: [{ message: "Forbidden" }], data: { note: { text: "x" } } },
  ]) {
    assert.match(
      itemAt(await fieldOf(runBody(body), "problems"), 0),
      /not clear/u,
      JSON.stringify(body)
    );
  }
});

const NO_GRAPHQL_ANSWER = {
  HTML: "<!doctype html><title>Sign in</title>",
  "broken JSON": '{"data":{"note":',
  "an empty body": "",
  null: "null",
  "a text": '"not allowed"',
  "an empty object": "{}",
  "an object without data and errors": '{"message":"not allowed"}',
  "an empty list": "[]",
  "a batch with one part that is no answer":
    '[{"data":{"note":null}},{"message":"x"}]',
  "a batch with one part that is null":
    '[{"errors":[{"message":"not allowed"}]},null]',
  "errors that are no list": '{"errors":"not allowed"}',
  "errors that are no list, next to null":
    '{"errors":{"message":"not allowed"},"data":null}',
  "an empty list of errors and no data": '{"errors":[]}',
  "data that is an empty list": '{"data":[]}',
};
for (const [name, body] of Object.entries(NO_GRAPHQL_ANSWER)) {
  test(`GraphQL: ${name} proves no refusal, for a query and for a mutation`, async () => {
    const { problems } = await runGraphql({ alone: body, foreign: body });

    const starts = [
      "Step 2, POST /graphql AddNote: it is not clear whether this is refused without sign-in.",
      "Step 3, POST /graphql Note: it is not clear whether this is refused without sign-in.",
      "Step 3, POST /graphql Note: it is not clear whether this is refused as another user.",
    ];
    assert.deepEqual(
      problems.map((problem) => problem.split("\n")[0]),
      starts
    );
    for (const problem of problems) {
      assert.match(problem, /It is no GraphQL answer, perhaps an error page/u);
    }
  });
}

test("GraphQL: null for all that was asked is a refusal of a query, and not clear for a mutation", async () => {
  for (const body of [
    '{"data":null}',
    '{"data":{"x":null}}',
    '{"data":null,"errors":null}',
    '[{"data":null},{"data":{"x":null}}]',
  ]) {
    const { problems } = await runGraphql({ alone: body, foreign: body });

    assert.equal(problems.length, 1, body);
    assert.match(
      itemAt(problems, 0),
      /^Step 2, POST \/graphql AddNote: it is not clear whether this is refused without sign-in\..*It holds no data and no error\./su
    );
  }
});

test('GraphQL: errors that say "not allowed" are a refusal of a query and of a mutation, and real data is let through', async () => {
  for (const body of [
    '{"errors":[{"message":"You are not allowed to do this"}]}',
    '[{"errors":[{"message":"not allowed"}],"data":null},{"data":{"x":null},"errors":[{"message":"Forbidden"}]}]',
  ]) {
    assert.deepEqual(
      await fieldOf(runGraphql({ alone: body, foreign: body }), "problems"),
      [],
      body
    );
  }
  for (const body of [
    '{"data":{"note":{"text":"secret"}}}',
    '{"data":{"note":{"text":"secret"}},"errors":[]}',
    '[{"data":{"note":{"text":"secret"}}},{"data":null}]',
  ]) {
    const { problems } = await runGraphql({ alone: body, foreign: body });
    assert.equal(
      problems.filter((problem) => /was NOT refused/u.test(problem)).length,
      3,
      body
    );
  }
});

const found = (word: string) => ({
  results: [],
  searchToken: `search-${word}-0123456789`,
});

test('the second user goes on after a search that has a field "query" and is no GraphQL', async () => {
  const search = harEntry({
    method: "POST",
    url: `${API}/search`,
    headers: BEARER,
    body: { query: "hi" },
    response: found("abcdef"),
    second: 2,
  });
  const make = harEntry({
    method: "POST",
    url: `${API}/notes`,
    headers: BEARER,
    body: { text: "hi", searchToken: found("abcdef").searchToken },
    status: 201,
    response: { id: UUID },
    second: 3,
  });
  const read = harEntry({
    url: `${API}/notes/${UUID}`,
    headers: BEARER,
    response: { id: UUID, text: "hi" },
    second: 4,
  });

  const { sent, problems } = await runNotes(
    [SIGN_IN, search, make, read],
    REFUSE,
    {
      real: (call, who) =>
        call.url.endsWith("/search")
          ? { status: 200, body: JSON.stringify(found(who)) }
          : undefined,
    }
  );

  assert.deepEqual(problems, []);
  assert.ok(
    sent.some(
      ({ data }) =>
        (data === null || data === undefined
          ? undefined
          : get(data, "searchToken")) === found("b").searchToken
    ),
    "the second user sends what its own search gave"
  );
});

test("GraphQL: an error without data is not clear, and says that nothing was given away, but not so for a mutation", async () => {
  const { problems } = await runGraphql({
    alone:
      '{"errors":[{"message":"Internal server error"}],"data":{"note":null}}',
    foreign: '{"errors":[{"message":"Internal server error"}]}',
  });

  assert.equal(problems.length, 3);
  for (const problem of problems) {
    assert.match(problem, /not clear whether/u);
  }
  const [write, ...reads] = problems;
  assert.doesNotMatch(
    there(write, "the problem of the write"),
    /nothing was given away/u
  );
  assert.match(
    there(write, "the problem of the write"),
    /GraphQL errors that do not say that the call is refused/u
  );
  for (const read of reads) {
    assert.match(
      read,
      /It holds an error of GraphQL that does not say that the call is refused, and no data\. So nothing was given away/u
    );
  }
  const next = await runGraphql({
    foreign:
      '{"errors":[{"message":"Internal server error"}],"data":{"note":{"text":"x"}}}',
  });
  assert.match(itemAt(next.problems, 0), /not clear/u);
  assert.doesNotMatch(itemAt(next.problems, 0), /nothing was given away/u);
});

// ---------- N5: calls that may be open ----------

const SESSION = harEntry({
  url: `${DEMO_ORIGIN}/api/auth/get-session`,
  headers: { Cookie: "better-auth.session_token=x" },
  response: { user: 1 },
});
const withSession = () => {
  const recording = fixture("csrf");
  return {
    ...recording,
    entries: [
      ...recording.entries,
      { ...SESSION, startedDateTime: "2027-01-01T00:00:00.000Z" },
    ],
  };
};

test("an open call is named with both explanations and the words that mark it, and a marked one is not sent", async () => {
  const recording = withSession();

  const { problems } = await runRefusals(
    refusalTest(recording).text,
    miniSite(),
    { env: BOTH }
  );

  assert.equal(problems.length, 1);
  const problem = itemAt(problems, 0);
  assert.match(
    problem,
    /^Step 16, GET \/api\/auth\/get-session, was NOT refused without sign-in\./u
  );
  assert.match(problem, /without sign-in/u);
  assert.match(problem, /answered 200/u);
  assert.match(problem, /security bug/u);
  assert.match(problem, /The answer was empty/u);
  assert.match(problem, /meant to be open/u);
  const [mark] = there(
    problem.match(/no sign-in: GET \/api\/auth\/get-session/u),
    "the mark"
  );

  const marked = refusalTest({
    ...recording,
    refusals: { ...NO_CHOICES, openCalls: [mark] },
  });
  const again = await runRefusals(marked.text, miniSite(), { env: BOTH });
  assert.deepEqual(again.problems, []);
  assert.equal(
    again.sent.filter(({ url }) => url.endsWith("/get-session")).length,
    1,
    "the real one"
  );
  assert.ok(
    marked.calls.some(({ call }) => call === "GET /api/csrf"),
    "the others are still tested"
  );
});

const ONLY_OTHERS = {
  ...NO_CHOICES,
  openCalls: ["no sign-in: POST /notes", "no sign-in: GET /notes/*"],
};

test("when only a second user is left to test, the test is named after that and sends nothing without sign-in", async () => {
  const { tests, sent, problems } = await runNotes(
    [SIGN_IN, MAKE, READ],
    REFUSE,
    { refusals: ONLY_OTHERS }
  );

  assert.deepEqual([tests, problems], [["refuses calls as another user"], []]);
  assert.deepEqual(
    sent.filter(
      ({ headers, url }) =>
        headers.Authorization === undefined && !url.endsWith("/login")
    ),
    []
  );
});

test("when only a second user is left to test and there is none, nothing is sent, and a skipped test says what is missing", async () => {
  const { tests, skippedTests, sent } = await runNotes(
    [SIGN_IN, MAKE, READ],
    REFUSE,
    { refusals: ONLY_OTHERS, env: { QADADDY_PASSWORD: "a" } }
  );

  assert.deepEqual([tests, sent], [[], []]);
  assert.deepEqual(skippedTests, [
    "NOT tested as another user: 1 call. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account.",
  ]);
});

const marks = (...openCalls: string[]) =>
  callsOf([SIGN_IN, MAKE, READ], { ...NO_CHOICES, openCalls });

test("a mark without a kind is for all kinds, one with a kind for that one, and one that fits no call is named", () => {
  assert.deepEqual(marks("GET /notes/*"), ["no sign-in: POST /notes"]);
  assert.deepEqual(marks("other user: GET  /notes/*"), [
    "no sign-in: POST /notes",
    "no sign-in: GET /notes/*",
  ]);
  assert.match(
    notesOf([SIGN_IN, MAKE, READ], { ...NO_CHOICES, openCalls: ["GET /note"] }),
    /"GET \/note" in "Calls not to check" fits no call/u
  );
});
