// What the refusal test does with a write that slips through, with the second account and with a saved file. It runs here against a
// small copy of the demo's API (mini-site.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, refusalTest, toHar } from "../lib/recording.ts";
import { NO_CHOICES } from "../lib/refusals.ts";
import type { Entry } from "../lib/types.ts";
import {
  DEMO_ORIGIN,
  get,
  harEntry,
  itemAt,
  messageOf,
  parse,
  recordOf,
  there,
  fieldOf,
} from "./helpers.ts";
import { FIRST, SECOND, miniSite, runRefusals } from "./mini-site.ts";
import type { Site, SiteAnswer, SiteCall } from "./mini-site.ts";
import {
  API,
  BOTH,
  ENV,
  MAKE,
  READ,
  REFUSE,
  SIGN_IN,
  UUID,
  callOf,
  callsOf,
  fixture,
  made,
  notesOf,
  runNotes,
} from "./refusal-recordings.ts";

/** The share chain, and after its room was made a `GET` of that room. */
const withRoomRead = () => {
  const recording = fixture("share");
  const at = recording.entries.findIndex(({ request }) =>
    /\/api\/rooms\/[^/]+\/assets$/u.test(request.url)
  );
  const { request, response, ...rest } = itemAt(recording.entries, at);
  const read = {
    ...rest,
    request: {
      method: "GET",
      url: request.url.replace(/\/assets$/u, ""),
      headers: there(request.headers, "its headers").filter(({ name }) =>
        /^cookie$/iu.test(name)
      ),
    },
    response: { ...response, status: 200 },
  };
  return {
    ...recording,
    entries: recording.entries.toSpliced(at + 1, 0, read),
  };
};

// ---------- N6: a write that slips through ----------

test("a write that slips through is reported first, its step is not blamed, and the run goes on to name every hole", async () => {
  const { text, calls } = refusalTest(fixture("share"));

  const { error, problems, steps } = await runRefusals(
    text,
    miniSite({ noToken: true }),
    { env: ENV }
  );

  assert.equal(error, null);
  assert.equal(
    there(steps.at(-1), "the last step").startsWith("25.") ||
      steps.includes("25. GET /api/rooms"),
    true,
    "the chain runs to its end"
  );
  const open = problems.filter((problem) => /was NOT refused/u.test(problem));
  assert.equal(
    open.length,
    calls.filter(({ kind }) => kind === "no CSRF token").length
  );
  assert.match(
    itemAt(problems, 0),
    /^Step 7, POST \/api\/assets, was NOT refused/u
  );
  const [later, ...more] = problems.filter(
    (problem) => !/was NOT refused/u.test(problem)
  );
  assert.match(
    there(later, "the problem after it"),
    /^Step 13 itself then answered 409 instead of 201\. .*went through before it: step 13 without the CSRF token/su
  );
  assert.equal(more.length, 1, "the delete");
  assert.ok(
    problems.findIndex((problem) => problem.startsWith("Step 13, ")) <
      problems.indexOf(there(later, "the problem after it"))
  );
});

test("a write that slips through and takes away what a later step needs stops the run with the hole as the reason", async () => {
  // Without sign-in the one note this account may have is made, so the real call is refused.
  let isFull = false;
  const refused = (call: SiteCall, kind: string): SiteAnswer =>
    call.method === "POST" && kind === "no sign-in"
      ? ((isFull = true), { status: 201, body: "{}" })
      : REFUSE(call, kind);

  const { error, problems } = await runNotes([SIGN_IN, MAKE, READ], refused, {
    env: { QADADDY_PASSWORD: "a" },
    real: (call) =>
      call.method === "POST" && isFull
        ? { status: 409, body: "one only" }
        : undefined,
  });

  assert.match(itemAt(problems, 0), /^Step 2, POST \/notes, was NOT refused/u);
  assert.match(
    itemAt(problems, 1),
    /^Step 2 itself then answered 409 instead of 201/u
  );
  assert.match(messageOf(error), /stops here/u);
});

const FAULTS: Record<
  string,
  [
    faults: NonNullable<Parameters<typeof miniSite>[0]>,
    first: RegExp,
    words: RegExp,
  ]
> = {
  "sign-in is not checked": [
    { noSignIn: true },
    /^Step 4, GET \/api\/assets, was NOT refused/u,
    /anyone/iu,
  ],
  "the CSRF token is not checked": [
    { noToken: true },
    /^Step 7, POST \/api\/assets, was NOT refused/u,
    /another website/iu,
  ],
  "a room can be read by another user": [
    { openRooms: "read" },
    /^Step 14, GET \/api\/rooms\/\*, was NOT refused/u,
    /one user can read/iu,
  ],
  "a room can be changed by another user": [
    { openRooms: "write" },
    /^Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused/u,
    /one user can change/iu,
  ],
  "the asset of another user can be put into the own room": [
    { openAssets: true },
    /^Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused/u,
    /step 7/u,
  ],
};
for (const [fault, [faults, first, words]] of Object.entries(FAULTS)) {
  test(`${fault}: the first thing the run names is the right step, in words for everybody`, async () => {
    const { problems } = await runRefusals(
      refusalTest(withRoomRead()).text,
      miniSite(faults),
      { env: BOTH }
    );

    assert.match(problems[0] ?? "nothing", first);
    assert.match(itemAt(problems, 0), words);
    assert.doesNotMatch(
      problems.join("\n"),
      /csrf-token-of|session0|password"|second-password|0000-4000/u,
      "no token, session, password or id"
    );
  });
}

// ---------- N7: the second account ----------

test("without a second account the other kinds run, and a skipped test names what is missing", async () => {
  const { text, second } = refusalTest(fixture("csrf"));

  for (const [env, names] of [
    [ENV, "QADADDY_EMAIL_2 and QADADDY_PASSWORD_2"],
    [{ ...ENV, QADADDY_EMAIL_2: "x@example.com" }, "QADADDY_PASSWORD_2"],
    [{ ...BOTH, QADADDY_EMAIL_2: "" }, "QADADDY_EMAIL_2"],
  ] satisfies [Record<string, string>, string][]) {
    const { sent, problems, tests, skippedTests } = await runRefusals(
      text,
      miniSite(),
      { env }
    );

    assert.deepEqual(problems, []);
    assert.equal(skippedTests.length, 1);
    assert.match(
      itemAt(skippedTests, 0),
      new RegExp(`^NOT tested as another user: 3 calls\\. Set ${names} `, "u")
    );
    assert.doesNotMatch(itemAt(tests, 0), /another user/u);
    assert.ok(
      sent.some(({ status }) => status === 401) &&
        sent.some(({ status }) => status === 403)
    );
  }
  assert.deepEqual([second.calls, second.reason], [3, ""]);
  assert.match(
    itemAt(
      await fieldOf(runRefusals(text, miniSite(), { env: BOTH }), "tests"),
      0
    ),
    /another user/u
  );
});

test("the same account twice is refused before anything is sent", async () => {
  const { text } = refusalTest(fixture("csrf"));
  for (const env of [
    { ...BOTH, QADADDY_EMAIL_2: " Demo@Example.com" },
    { ...BOTH, QADADDY_EMAIL: SECOND.email },
  ]) {
    const { sent, error } = await runRefusals(text, miniSite(), { env });

    assert.equal(sent.length, 0);
    assert.match(
      messageOf(error),
      /^QADADDY_EMAIL_2 is the account of the first user\. Set it to another account/u
    );
  }
});

test("a recording without a sign-in says so in one line, and the rest is tested", async () => {
  const recording = fixture("csrf");
  const { text, second, calls } = refusalTest({
    ...recording,
    entries: recording.entries.filter(
      ({ request }) => !request.url.includes("sign-in")
    ),
  });

  assert.ok(
    calls.some(({ kind }) => kind === "no sign-in") &&
      calls.every(({ kind }) => kind !== "other user")
  );
  assert.match(second.reason, /^the recording has no sign-in/u);
  const site = miniSite();
  const { cookies } = site.answerTo({
    method: "POST",
    url: `${DEMO_ORIGIN}/api/auth/sign-in/email`,
    headers: {},
    cookies: {},
    data: FIRST,
  });
  const { problems, skippedTests } = await runRefusals(text, site, {
    env: {
      ...BOTH,
      QADADDY_COOKIE: `sid=${there(cookies, "the cookies of the sign-in").sid}`,
    },
  });
  assert.deepEqual(problems, []);
  assert.match(
    itemAt(skippedTests, 0),
    /^NOT tested as another user: the recording has no sign-in/u
  );
});

test("a second account that cannot sign in or cannot do the same itself is said, and its refusals prove nothing", async () => {
  const { text } = refusalTest(fixture("csrf"));
  const wrong = await runRefusals(text, miniSite(), {
    env: { ...BOTH, QADADDY_PASSWORD_2: "wrong" },
  });
  const readOnly = await runRefusals(
    text,
    miniSite({
      before: (call, who, { isWrite }) =>
        isWrite && who === SECOND.email ? { status: 403 } : undefined,
    }),
    { env: BOTH }
  );

  for (const { problems } of [wrong, readOnly]) {
    assert.equal(problems.length, 1);
  }
  assert.match(
    itemAt(wrong.problems, 0),
    /^NOT tested as another user: .*could not do step 1 .*401.*QADADDY_EMAIL_2 and QADADDY_PASSWORD_2/su
  );
  assert.match(
    itemAt(readOnly.problems, 0),
    /^NOT tested as another user: .*step 13.*could not do step 7 .*403/su
  );
});

test("a hole is named also when the second account cannot do the same itself", async () => {
  const site = miniSite({
    openRooms: "write",
    openAssets: true,
    before: (call, who, { path }) =>
      who === SECOND.email && call.method === "POST" && path === "/api/assets"
        ? { status: 403 }
        : undefined,
  });
  const { problems } = await runRefusals(
    refusalTest(fixture("csrf")).text,
    site,
    { env: BOTH }
  );

  assert.match(
    problems.join("\n"),
    /Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused/u
  );
  assert.match(problems.join("\n"), /NOT tested as another user/u);
});

test("a record that both accounts were given is not the first user's alone, and is no hole", async () => {
  const { problems } = await runNotes([SIGN_IN, MAKE, READ], REFUSE, {
    real: (call) =>
      call.method === "POST" && call.url.endsWith("/notes")
        ? { status: 201, body: JSON.stringify({ id: UUID }) }
        : undefined,
  });

  assert.equal(problems.length, 1);
  assert.match(
    itemAt(problems, 0),
    /Both accounts were given the same record by step 2/u
  );
});

test("the second account is signed in with a user name too, in JSON and in a form", async () => {
  const json = harEntry({
    method: "POST",
    url: `${API}/login`,
    body: { username: "sam", password: "secret-1" },
    response: { accessToken: "token-abc123def456" },
    second: 1,
  });
  const form = harEntry({
    method: "POST",
    url: `${API}/login`,
    type: "application/x-www-form-urlencoded",
    body: "grant_type=password&username=sam&password=secret-1",
    response: { accessToken: "token-abc123def456" },
    second: 1,
  });
  for (const [signIn, expected] of [
    [json, { username: "b@x", password: "b" }],
    [form, "grant_type=password&username=b%40x&password=b"],
  ] satisfies [Entry, unknown][]) {
    const { text, second } = made([signIn, MAKE, READ]);
    const site: Site = {
      answerTo: () => ({
        status: 200,
        body: '{"accessToken":"token-abc123def457"}',
      }),
    };

    const { sent } = await runRefusals(text, site, {
      env: {
        QADADDY_PASSWORD: "a",
        QADADDY_EMAIL_2: "b@x",
        QADADDY_PASSWORD_2: "b",
      },
    });

    assert.equal(second.reason, "");
    assert.deepEqual(
      sent.filter(({ url }) => url.endsWith("/login")).map(({ data }) => data),
      [
        typeof expected === "string"
          ? "grant_type=password&username=sam&password=a"
          : { username: "sam", password: "a" },
        expected,
      ]
    );
  }
});

/** A site with a sign-in page that gives a new token each time, and the bodies of the sign-ins that it got. */
const pageWithToken = (nameOnPage: string) => {
  let given = 0;
  const signIns: unknown[] = [];
  const answerTo = (call: SiteCall): SiteAnswer => {
    if (call.url.endsWith("/page")) {
      return {
        status: 200,
        body: JSON.stringify({
          csrfToken: `csrf-page-${(given += 1)}-0000`,
          lastUser: nameOnPage,
        }),
      };
    }
    if (call.url.endsWith("/login")) {
      signIns.push(call.data);
      return { status: 200, body: '{"accessToken":"token-abc123def457"}' };
    }
    return {
      status: call.headers.Authorization === undefined ? 401 : 200,
      body: JSON.stringify({
        id: `33333333-3333-4333-8333-${String(signIns.length).padStart(12, "0")}`,
      }),
    };
  };
  return { site: { answerTo }, signIns };
};

test("the second user signs in with the token of its own sign-in page, and with its own name also when an answer had that of the first", async () => {
  const name = "sam-4f9a2c7e11";
  const page = harEntry({
    url: `${API}/page`,
    response: { csrfToken: "csrf-abc123def456", lastUser: name },
    second: 0,
  });
  const signIn = harEntry({
    method: "POST",
    url: `${API}/login`,
    body: {
      csrfToken: "csrf-abc123def456",
      username: name,
      password: "secret-1",
    },
    response: { accessToken: "token-abc123def456" },
    second: 1,
  });
  const { site, signIns } = pageWithToken(name);

  await runRefusals(made([page, signIn, MAKE, READ]).text, site, {
    env: {
      QADADDY_PASSWORD: "a",
      QADADDY_EMAIL_2: "b@x",
      QADADDY_PASSWORD_2: "b",
    },
  });

  assert.deepEqual(signIns, [
    { csrfToken: "csrf-page-1-0000", username: name, password: "a" },
    { csrfToken: "csrf-page-2-0000", username: "b@x", password: "b" },
  ]);
});

test("the second user is sent on to another page only where the recording was", async () => {
  const cookie = { Cookie: "sid=abc" };
  const signIn = harEntry({
    method: "POST",
    url: `${API}/login`,
    body: { email: "sam@example.com", password: "secret-1" },
    status: 303,
    responseHeaders: { "Set-Cookie": "sid=abc; Path=/" },
    second: 1,
  });
  const make = {
    ...MAKE,
    request: {
      ...MAKE.request,
      headers: [{ name: "Cookie", value: "sid=abc" }],
    },
  };
  const entries = [
    signIn,
    make,
    harEntry({
      url: `${API}/notes/${UUID}`,
      headers: cookie,
      status: 304,
      second: 3,
    }),
  ];
  let count = 0;
  const site: Site = {
    answerTo: (call) =>
      call.url.endsWith("/login")
        ? {
            status: 303,
            location: "/",
            cookies: { sid: String(get(call.data, "email")) },
          }
        : {
            status: call.method === "POST" ? 201 : 200,
            body: JSON.stringify({
              id: `33333333-3333-4333-8333-${String((count += 1)).padStart(12, "0")}`,
            }),
          },
  };

  const { sent } = await runRefusals(made(entries).text, site, {
    env: {
      QADADDY_PASSWORD: "a",
      QADADDY_EMAIL_2: "b@x",
      QADADDY_PASSWORD_2: "b",
    },
  });

  const own = sent
    .filter(
      ({ url, data, cookies }) =>
        (url.endsWith("/login") ? get(data, "email") : cookies.sid) === "b@x"
    )
    .map(({ method, url, options }) => [
      callOf({ method, url }).replace(/33333333\S+/u, "*"),
      options.maxRedirects,
    ]);
  assert.deepEqual(own, [
    ["POST /login", undefined],
    ["POST /notes", 0],
    ["GET /notes/*", 0],
    ["GET /notes/*", 0],
  ]);
});

test("a token of the first user that no answer gave is never sent by the second, and the step is listed", () => {
  const entries = [
    SIGN_IN,
    MAKE,
    {
      ...READ,
      request: {
        ...READ.request,
        headers: [
          ...there(READ.request.headers, "its headers"),
          { name: "X-Tenant-Key", value: "only-in-the-page" },
        ],
      },
    },
  ];

  assert.ok(!callsOf(entries).some((call) => call.startsWith("other user")));
  assert.match(
    notesOf(entries),
    /other user: GET \/notes\/\*: .*X-Tenant-Key/u
  );
});

// ---------- N8, N9: a file without refusal tests, and saved files ----------

test("a recording for which no refusal test can be written says why", () => {
  const reasons: [entries: Entry[], reason: RegExp][] = [
    [[], /No requests to replay/u],
    [
      [harEntry({ url: `${API}/open` })],
      /No refusal test: no call was sent with a session, a token or a key/u,
    ],
    [[SIGN_IN], /No refusal test: no call was sent/u],
  ];
  for (const [entries, reason] of reasons) {
    const { text, run, calls } = made(entries);
    assert.match(itemAt(text.split("\n"), 0), reason);
    assert.deepEqual([run, calls], [null, []]);
  }
  const marked = made([SIGN_IN, MAKE], {
    ...NO_CHOICES,
    openCalls: ["POST /notes"],
  });
  assert.match(marked.text, /No refusal test: .*"Calls not to check"/u);
  const blocked = [
    harEntry({
      method: "POST",
      url: `${API}/`,
      headers: { "next-action": "a" },
      response: `1:{"id":"${UUID}"}`,
      mimeType: "text/x-component",
    }),
    { ...READ },
  ];
  assert.match(
    made(blocked).text,
    /No refusal test: This chain cannot be replayed as recorded/u
  );
});

test("the run command has a place for both accounts, and the file says what it does", () => {
  const { text, run } = refusalTest(fixture("csrf"));

  assert.equal(there(run, "how to run it").file, "refusals.spec.ts");
  assert.equal(
    there(run, "how to run it").command,
    "QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts"
  );
  assert.match(text, /test system/u);
  assert.deepEqual(text.match(/from '.*'/gu), ["from '@playwright/test'"]);
  assert.doesNotMatch(
    text,
    /demo-password|session_token|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-/u
  );
});

test("a saved recording keeps the choices and gives the same refusal test, with its secrets removed", () => {
  const refusals = {
    statuses: { otherUser: [404, 410] },
    openCalls: ["no sign-in: GET /api/csrf"],
  };
  for (const name of ["csrf", "api-key", "share", "action"]) {
    const recording = { ...fixture(name), refusals };
    const file = toHar(recording, { version: "0.1.0" }).text;

    assert.deepEqual(fromHar(file).refusals, refusals);
    assert.equal(
      refusalTest(fromHar(file)).text,
      refusalTest(recording).text,
      name
    );
  }
});

test("a file without choices is written as before, and choices in a file that nobody can use are left out", () => {
  const recording = fixture("csrf");
  const log = recordOf(
    get(parse(toHar(recording, { version: "0.1.0" }).text), "log"),
    "the log"
  );
  assert.equal(
    Object.hasOwn(recordOf(log._QADaddy, "the field of QADaddy"), "refusals"),
    false
  );
  assert.equal(get(log._QADaddy, "version"), 1);
  assert.deepEqual(recording.refusals, NO_CHOICES);

  const read = (refusals: unknown) =>
    fromHar(
      JSON.stringify({
        log: {
          ...log,
          _QADaddy: {
            ...recordOf(log._QADaddy, "the field of QADaddy"),
            refusals,
          },
        },
      })
    ).refusals;
  for (const broken of [
    null,
    5,
    "x",
    [],
    { statuses: 5, openCalls: "x" },
    { statuses: { noSignIn: [200, 400, "401"], other: [403] }, openCalls: [5] },
  ]) {
    assert.deepEqual(read(broken), NO_CHOICES, JSON.stringify(broken));
  }
  assert.deepEqual(
    read({ statuses: { noToken: [400, 418] }, openCalls: ["GET /x", null] }),
    { statuses: { noToken: [418] }, openCalls: ["GET /x"] }
  );
});
