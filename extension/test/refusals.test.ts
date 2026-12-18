// The refusal test when it runs: what it sends next to the recorded calls, what it takes for a refusal, and what it says. It runs here
// against a small copy of the demo's API (mini-site.ts). demo/tests/refusals.spec.mjs runs it with the real Playwright against
// the demo itself. Which calls get a test is in refusals-steps.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { refusalTest } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  get,
  harEntry,
  itemAt,
  jwt,
  messageOf,
  parse,
  stringOf,
  there,
} from "./helpers.ts";
import { FIRST, SECOND, miniSite, runRefusals } from "./mini-site.ts";
import type { Site, SiteAnswer, SiteCall } from "./mini-site.ts";
import {
  API,
  BEARER,
  BOTH,
  ENV,
  MAKE,
  READ,
  REFUSE,
  SIGN_IN,
  UUID,
  callOf,
  fixture,
  made,
  runNotes,
} from "./refusal-recordings.ts";
import type { NotesOptions } from "./refusal-recordings.ts";

// ---------- healthy chains ----------

for (const name of ["csrf", "api-key", "share", "action"]) {
  test(`the ${name} chain passes on a healthy site, with the real calls in their order`, async () => {
    const recording = fixture(name);
    const { text, calls } = refusalTest(recording);

    const { sent, problems, skippedTests } = await runRefusals(
      text,
      miniSite(),
      { env: BOTH }
    );

    assert.deepEqual(problems, []);
    assert.deepEqual(skippedTests, []);
    assert.ok(new Set(calls.map(({ kind }) => kind)).has("other user"));
    const refused = sent.filter(({ status }) => Number(status) >= 400);
    assert.equal(
      refused.length,
      calls.length,
      "each call that should be refused was, and no other one"
    );
  });
}

// ---------- N1: the real call works in the same run ----------

test("refusals count only when the real call works: the run stops there and does not say that anything was let through", async () => {
  const { text } = refusalTest(fixture("csrf"));
  const site = miniSite({
    before: (call, who, { path }) =>
      path.endsWith("/assets") &&
      call.method === "POST" &&
      path !== "/api/assets"
        ? { status: who === undefined ? 401 : 404, body: "gone" }
        : undefined,
  });

  const { error, problems } = await runRefusals(text, site, { env: ENV });

  assert.match(
    messageOf(error),
    /The server answered 404: gone\s+Expected: 201\s+Received: 404/u
  );
  assert.equal(
    problems.filter((problem) => /NOT refused/u.test(problem)).length,
    0
  );
});

test("a real call that is sent on to the sign-in page did not work, for the first user and for the second one", async () => {
  const toSignIn = (who: string): NotesOptions => ({
    real: (call, caller) =>
      caller === who && call.method === "GET"
        ? { status: 302, location: "/login" }
        : undefined,
  });

  const first = await runNotes([SIGN_IN, MAKE, READ], REFUSE, toSignIn("a"));
  const second = await runNotes([SIGN_IN, MAKE, READ], REFUSE, toSignIn("b"));

  assert.match(
    stringOf(
      (first.error === null || first.error === undefined
        ? undefined
        : get(first.error, "message")) ?? "passed",
      "the message"
    ),
    /The server answered 302.*Expected: 200\s+Received: 302/su
  );
  assert.equal(second.problems.length, 1);
  assert.match(
    itemAt(second.problems, 0),
    /^NOT tested as another user: step 3, .*could not do step 3 \(GET \/notes\/\*\) itself: the site answered 302\./su
  );
});

test("a delete is tried while the record is still there, and the real delete comes right after", async () => {
  const { text } = refusalTest(fixture("share"));

  const { sent } = await runRefusals(text, miniSite(), { env: BOTH });

  const deletes = sent.filter(({ method }) => method === "DELETE");
  assert.deepEqual(
    deletes.map(({ status }) => status),
    [401, 403, 404, 404, 200, 200]
  );
  assert.equal(
    there(deletes.at(-2), "the delete before the last").by,
    1,
    "the first user, and then the second one with its own record"
  );
});

// ---------- N2: one thing is wrong ----------

test("without sign-in: no cookie, no key and no bearer token are sent, the rest is the same, and each call has a jar of its own", async () => {
  const { sent } = await runRefusals(
    refusalTest(fixture("csrf")).text,
    miniSite(),
    { env: ENV }
  );
  const anonymous = sent.filter(({ status }) => status === 401);

  assert.ok(anonymous.length >= 5);
  for (const { cookies, headers } of anonymous) {
    assert.deepEqual(cookies, {});
    assert.deepEqual(
      Object.keys(headers).filter((name) => /cookie|auth|key/iu.test(name)),
      []
    );
  }
  assert.equal(new Set(anonymous.map(({ by }) => by)).size, anonymous.length);
  const write = anonymous.find(({ method }) => method === "POST");
  assert.match(
    stringOf(there(write, "a write").headers["X-CSRF-Token"], "its token"),
    /^csrf-token-of-session/u,
    "or the site could refuse because of the token"
  );

  const withKey = await runRefusals(
    refusalTest(fixture("api-key")).text,
    miniSite(),
    { env: ENV }
  );
  for (const { cookies, headers } of withKey.sent.filter(
    ({ status }) => status === 401
  )) {
    assert.deepEqual([cookies, headers["X-Api-Key"]], [{}, undefined]);
  }

  const bearer = await runNotes([SIGN_IN, MAKE, READ], REFUSE);
  assert.deepEqual(bearer.problems, []);
  assert.equal(
    bearer.sent.filter(
      ({ headers, url }) =>
        headers.Authorization === undefined && !url.endsWith("/login")
    ).length,
    2
  );
});

test("without sign-in: a token in the query is taken out, and a recorded QADADDY_COOKIE is not sent", async () => {
  const entries = [
    harEntry({
      url: `${API}/feed?page=1&access_token=abcdef123456&size=2`,
      headers: { Cookie: "sid=recorded" },
    }),
    harEntry({ url: `${API}/last?api_key=abcdef123456`, second: 1 }),
  ];
  const site: Site = {
    answerTo: ({ url, cookies }) => ({
      status: cookies.sid || /token|key/u.test(url) ? 200 : 401,
      body: "{}",
    }),
  };

  const { sent, problems } = await runRefusals(made(entries).text, site, {
    env: {
      QADADDY_COOKIE: "sid=live",
      QADADDY_ACCESS_TOKEN: "live",
      QADADDY_API_KEY: "live",
    },
  });

  assert.deepEqual(problems, []);
  assert.deepEqual(
    sent
      .filter(({ status }) => status === 401)
      .map(({ url, cookies }) => [url, cookies]),
    [
      [`${API}/feed?page=1&size=2`, {}],
      [`${API}/last`, {}],
    ]
  );
});

test("without sign-in: a token in the query is taken out of an address that takes an id of this run", async () => {
  const read = harEntry({
    url: `${API}/notes/${UUID}?access_token=abcdef123456`,
    headers: BEARER,
    response: { id: UUID },
    second: 3,
  });

  const { sent } = await runNotes([SIGN_IN, MAKE, read], REFUSE, {
    env: { QADADDY_PASSWORD: "a", QADADDY_ACCESS_TOKEN: "live" },
  });

  const alone = sent
    .filter(
      ({ method, headers }) =>
        method === "GET" && headers.Authorization === undefined
    )
    .map(({ url }) => url);
  assert.deepEqual(alone, [
    `${API}/notes/33333333-3333-4333-8333-000000000001`,
  ]);
});

test("a key that the sign-in sent too belongs to the app and stays in every call", async () => {
  const app = { "X-Api-Key": "app-wide-key-1" };
  const withApp = [SIGN_IN, MAKE, READ].map((entry) => ({
    ...entry,
    request: {
      ...entry.request,
      headers: [
        ...there(entry.request.headers, "its headers"),
        { name: "X-Api-Key", value: app["X-Api-Key"] },
      ],
    },
  }));

  const { sent, problems } = await runNotes(withApp, REFUSE, {
    env: {
      QADADDY_PASSWORD: "a",
      QADADDY_EMAIL_2: "b@example.com",
      QADADDY_PASSWORD_2: "b",
      QADADDY_X_API_KEY: "live-app-key",
    },
  });

  assert.deepEqual(problems, []);
  assert.ok(
    sent.every(({ headers }) => headers["X-Api-Key"] === "live-app-key")
  );
  assert.ok(
    sent.some(
      ({ status, headers }) =>
        status === 404 &&
        headers.Authorization === "Bearer token-for-b-0000000001"
    )
  );
});

test("without the CSRF token: the call is signed in as the first user, with a copy of the cookies", async () => {
  const { sent } = await runRefusals(
    refusalTest(fixture("csrf")).text,
    miniSite(),
    { env: ENV }
  );

  const refused = sent.filter(({ status }) => status === 403);
  const session = sent.find(({ by, cookies }) => by === 1 && cookies.sid)
    ?.cookies.sid;

  assert.deepEqual(
    refused.map(callOf).map((call) => call.replace(/0000\S{32}/u, "*")),
    ["POST /api/assets", "POST /api/rooms", "POST /api/rooms/*/assets"]
  );
  for (const { cookies, headers, by } of refused) {
    assert.equal(cookies.sid, session);
    assert.equal(headers["X-CSRF-Token"], undefined);
    assert.equal(headers["Content-Type"], "application/json");
    assert.notEqual(
      by,
      1,
      "an answer that ends the session does not end the one of the run"
    );
  }
});

test("as the second user: own session and own token, and one id of the first user at a time, in the address or in the body", async () => {
  const site = miniSite();
  const { sent, problems } = await runRefusals(
    refusalTest(fixture("csrf")).text,
    site,
    { env: BOTH }
  );

  const refused = sent.filter(({ status }) => status === 404);
  const ownerOf = (id: unknown): string =>
    there(
      typeof id === "string"
        ? (site.rooms.get(id) ?? site.assets.get(id))
        : undefined,
      "the record"
    ).owner;
  const owners = refused.map(({ url, data }) => [
    ownerOf(url.split("/").at(-2)),
    ownerOf(get(data, "assetId")),
  ]);

  assert.deepEqual(problems, []);
  assert.deepEqual(
    new Set(owners.map(String)),
    new Set(
      [
        [FIRST.email, FIRST.email],
        [FIRST.email, SECOND.email],
        [SECOND.email, FIRST.email],
      ].map(String)
    )
  );
  for (const { cookies, headers } of refused) {
    assert.equal(headers["X-CSRF-Token"], `csrf-token-of-${cookies.sid}`);
  }
  assert.equal(
    sent.filter(
      ({ url, status, by }) =>
        /rooms\/.*\/assets$/u.test(url) && status === 201 && by !== 1
    ).length,
    1,
    "the second user does the same with its own records"
  );
});

test("as the second user: an API key is the second user's own", async () => {
  const { sent, problems } = await runRefusals(
    refusalTest(fixture("api-key")).text,
    miniSite(),
    { env: BOTH }
  );

  const keys = new Set(
    sent
      .filter(({ status, headers }) => status === 404 && headers["X-Api-Key"])
      .map(({ headers }) => headers["X-Api-Key"])
  );
  const first = there(
    sent.findLast(({ by }) => by === 1),
    "a call of the first user"
  ).headers["X-Api-Key"];
  assert.deepEqual(problems, []);
  assert.equal(keys.size, 1);
  assert.ok(!keys.has(first));
});

test("as the second user: an invite goes with its room, and alone into the own room", async () => {
  const healthy = await runRefusals(
    refusalTest(fixture("share")).text,
    miniSite(),
    { env: BOTH }
  );
  const open = await runRefusals(
    refusalTest(fixture("share")).text,
    miniSite({ openInvites: true }),
    { env: BOTH }
  );

  assert.deepEqual(healthy.problems, []);
  assert.ok(open.problems.length >= 2);
  assert.match(
    itemAt(open.problems, 0),
    /^Step 20, GET \/api\/rooms\/\*\/invites\/\*, was NOT refused/u
  );
  assert.match(itemAt(open.problems, 0), /step 17/u);
});

test("a token that is good for one write only does not pass as a refusal", async () => {
  // The refused call of the second user and its own call right after it send the same token. So a used one shows.
  const { problems } = await runRefusals(
    refusalTest(fixture("csrf")).text,
    miniSite({ openRooms: "write", once: true }),
    { env: BOTH }
  );

  assert.ok(problems.length > 0);
});

test("a name that only one account can use does not make the real call fail: the second user comes after it", async () => {
  const names = new Set<unknown>();
  const real = (call: SiteCall): SiteAnswer | undefined => {
    if (call.method !== "POST") {
      return undefined;
    }
    if (names.has(get(call.data, "text"))) {
      return { status: 409, body: "taken" };
    }
    names.add(get(call.data, "text"));
    return undefined;
  };

  const { error, problems } = await runNotes([SIGN_IN, MAKE, READ], REFUSE, {
    real,
  });

  assert.equal(error, null);
  assert.equal(problems.length, 1);
  assert.match(
    itemAt(problems, 0),
    /^NOT tested as another user: step 3, GET \/notes\/\*\.\s+The second user could not do step 2 \(POST \/notes\) itself: the site answered 409/u
  );
});

// The site with the number of the request in each refusal, as many sites have it.
const withRequestNumber = (site: Site, next: () => number): Site => ({
  answerTo: (call) => {
    const answer = site.answerTo(call);
    const body = parse(String(answer.body));
    return answer.status === 403
      ? {
          ...answer,
          body: JSON.stringify({ error: get(body, "error"), request: next() }),
        }
      : answer;
  },
});

test("a site that looks at the token first refuses the call without sign-in because of the token: that proves nothing, and is said", async () => {
  // The session is gone, so its token is wrong. Whether the site looks at the sign-in too, nobody can see.
  let count = 0;
  const tokenFirst = (error: string) =>
    miniSite({
      before: (_call, who, { isWrite, path }) =>
        isWrite && who === undefined && !path.startsWith("/api/auth/")
          ? {
              status: 403,
              body: JSON.stringify({ error, request: (count += 1) }),
            }
          : undefined,
    });
  const { text } = refusalTest(fixture("csrf"));
  const sameWords = await runRefusals(
    text,
    withRequestNumber(tokenFirst("Send the CSRF token"), () => (count += 1)),
    { env: ENV }
  );
  const otherWords = await runRefusals(
    text,
    withRequestNumber(tokenFirst("Sign in first"), () => (count += 1)),
    { env: ENV }
  );

  assert.equal(sameWords.problems.length, 3);
  assert.match(
    itemAt(sameWords.problems, 0),
    /^Step 7, POST \/api\/assets: it is not clear whether this is refused without sign-in\.\s.*the same answer as to the call without the CSRF token/su
  );
  assert.deepEqual(otherWords.problems, []);
});

test("a text that says it is JSON and is not is sent as bytes, in the refused call too, because Playwright would quote it", async () => {
  const lines = '{"a":1}\n{"b":2}';

  const { sent } = await runNotes(
    [
      SIGN_IN,
      {
        ...MAKE,
        request: {
          ...MAKE.request,
          postData: { mimeType: "application/json", text: lines },
        },
      },
    ],
    REFUSE
  );

  const bodies = sent
    .filter(({ url }) => url.endsWith("/notes"))
    .map(({ data }) => data);
  assert.deepEqual(
    bodies,
    Array.from({ length: 2 }).fill(Buffer.from(lines)),
    "without sign-in, and the real one"
  );
});

/** What the test of a call with a token says when the server refuses the call, and the token of this run has expired. */
const saysOfExpired = async (): Promise<string> => {
  const token = (year: number): string =>
    `Bearer ${jwt({ exp: Date.UTC(year, 0, 2, 3, 4, 5) / 1000 })}`;
  const read = harEntry({
    url: `${API}/notes`,
    headers: { Authorization: token(2100) },
    response: { ok: true },
  });
  const { error } = await runRefusals(
    made([read]).text,
    { answerTo: () => ({ status: 401, body: "no" }) },
    { env: { QADADDY_AUTHORIZATION: token(2026) } }
  );
  return messageOf(error);
};

test("a refused real call whose token has expired is named with the time, and with the variable for a new one", async () => {
  assert.match(
    await saysOfExpired(),
    /The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z\. .*QADADDY_AUTHORIZATION='Bearer <new token>' npx playwright test /u
  );
});

test("the command for a run with a new token names the file of the refusal test", async () => {
  assert.match(
    await saysOfExpired(),
    /npx playwright test refusals\.spec\.ts/u
  );
});

/** The commands in the refusal test of a recording with a token that says when it expires: the one at the top, and the one for a new token. */
const commandsOf = (entries: Entry[]): string[] => {
  const read = harEntry({
    url: `${API}/reports`,
    headers: { "X-Access-Token": jwt({ exp: Date.UTC(2100, 0, 1) / 1000 }) },
    response: { ok: true },
    second: 4,
  });
  return [
    ...made([...entries, read]).text.matchAll(
      /(?:\w+='[^']*' )+npx playwright test [\w.]+/gu
    ),
  ].map(([command]) => command);
};

test("with a second user the command for a new token holds QADADDY_EMAIL_2 and QADADDY_PASSWORD_2, as the one at the top does", () => {
  assert.deepEqual(commandsOf([SIGN_IN, MAKE, READ]), [
    "QADADDY_X_ACCESS_TOKEN='...' QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts",
    "QADADDY_X_ACCESS_TOKEN='<new token>' QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts",
  ]);
});

test("without a second user neither command holds one", () => {
  assert.deepEqual(commandsOf([]), [
    "QADADDY_X_ACCESS_TOKEN='...' npx playwright test refusals.spec.ts",
    "QADADDY_X_ACCESS_TOKEN='<new token>' npx playwright test refusals.spec.ts",
  ]);
});

test("a token that does not say when it expires puts no command for a new one into the refusal test", () => {
  const { text } = made([
    harEntry({
      url: `${API}/notes`,
      headers: { Authorization: "Bearer opaque" },
      response: { ok: true },
    }),
  ]);

  assert.match(text, /QADADDY_AUTHORIZATION/u);
  assert.doesNotMatch(text, /expire|new token/u);
  assert.deepEqual(
    text.match(/npx playwright test \S+/gu),
    ["npx playwright test refusals.spec.ts"],
    "only the one at the top"
  );
});
