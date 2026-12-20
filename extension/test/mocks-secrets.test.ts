// What the mocks of a recording must not hold. The file is made to go into git, so no secret that QADaddy finds stays in it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, mocksOf, toHar } from "../lib/recording.ts";
import type { Entry, RecordedAction } from "../lib/types.ts";
import { get, harEntry, jwt, parse, recordOf, stringOf } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";
import { answerTo, jsonTo, mocks } from "./mocks-shared.ts";
import { API, FORM, post, recordingOf } from "./redact-shared.ts";

// Made up, and made so that no scanner takes one for a real secret.
const TOKEN = "marker-token-1a2b3c4d5e";
const OTHER_TOKEN = "marker-token-9z8y7x6w5v";
const PASSWORD = "marker-password";
const WHY =
  "it sent a secret, and no page sends the stand-in that takes its place";

const read = (path: string, more: EntryMore = {}): Entry =>
  harEntry({ url: `${API}${path}`, ...more });

/** Each way that a value can stand in the file or in a message. */
const formsOf = (value: string): string[] => [
  value,
  encodeURIComponent(value),
  JSON.stringify(value).slice(1, -1),
  Buffer.from(value).toString("base64").replace(/[=]+$/u, ""),
  Buffer.from(value).toString("hex"),
];
/** The mocks of `entries`, in which none of `secrets` may stand, nor in what is said about them. */
const clean = (
  entries: Entry[],
  secrets: string[],
  more: Parameters<typeof mocks>[1] = {}
): ReturnType<typeof mocks> => {
  const made = mocks(entries, more);
  for (const form of secrets.flatMap(formsOf)) {
    assert.ok(!JSON.stringify(made).includes(form), `${form} is in the mocks`);
  }
  return made;
};
const tokenIn = (value: unknown): string =>
  stringOf(get(value, "token"), "a token");

// ---------- a secret in the call ----------

test("a POST whose body held a password is left out and named", () => {
  const { count, leftOut } = clean(
    [
      post("/sign-in", { email: "a@b.test", password: PASSWORD }),
      post("/login", `user=a&password=${PASSWORD}`, { type: FORM }),
    ],
    [PASSWORD]
  );

  assert.equal(count, 0);
  assert.deepEqual(leftOut, [`POST /sign-in: ${WHY}`, `POST /login: ${WHY}`]);
});

test("a secret that the page itself put into an address is left out and named, without the query", () => {
  const { count, leftOut } = clean(
    [read(`/weather?api_key=${TOKEN}&city=Rome`)],
    [TOKEN]
  );

  assert.equal(count, 0);
  assert.deepEqual(leftOut, [`GET /weather: ${WHY}`]);
});

test("a token in a header is in no entry, also where an answer repeats it or a later address has it in its path", () => {
  const { leftOut } = clean(
    [
      read("/me", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        response: { note: `signed in with ${TOKEN}` },
      }),
      read(`/reports/${TOKEN}/pages`),
    ],
    [TOKEN]
  );

  assert.deepEqual(leftOut, []);
});

test("the cookies of a call and of an answer are in no entry, and no cookie is set", () => {
  const { text } = clean(
    [
      read("/me", {
        headers: { Cookie: `sid=${TOKEN}; theme=marker-dark` },
        responseHeaders: { "Set-Cookie": `sid=${OTHER_TOKEN}; Path=/` },
        response: { echo: OTHER_TOKEN },
      }),
    ],
    [TOKEN, OTHER_TOKEN, "marker-dark"]
  );

  assert.doesNotMatch(text, /cookie"|sid=|Path=/iu);
});

test("a password that was typed on the page is in no answer that repeats it", () => {
  const actions: RecordedAction[] = [
    {
      at: "2026-12-14T17:59:59.000Z",
      page: `${API}/sign-in`,
      kind: "fill",
      element: { tag: "input", name: "Password" },
      field: "password",
      isPassword: true,
      value: PASSWORD,
    },
  ];

  clean([read("/me", { response: { hint: PASSWORD } })], [PASSWORD], {
    actions,
  });
});

// ---------- a secret that an answer gives ----------

test("a token from an answer has the same stand-in in a later address and a later POST, so the page gets both answered", () => {
  const { text, count, leftOut } = clean(
    [
      read("/csrf", { response: { token: TOKEN }, second: 1 }),
      read(`/files/${TOKEN}`, { response: { n: 1 }, second: 2 }),
      read(`/files?page_token=${TOKEN}`, { response: { n: 2 }, second: 3 }),
      post("/rooms", { _csrf: TOKEN }, { response: { n: 3 }, second: 4 }),
      post("/form", `_csrf=${TOKEN}&a=1`, {
        type: FORM,
        response: { n: 4 },
        second: 5,
      }),
    ],
    [TOKEN]
  );
  const token = tokenIn(jsonTo(text, "GET", `${API}/csrf`));

  assert.deepEqual(jsonTo(text, "GET", `${API}/files/${token}`), { n: 1 });
  assert.deepEqual(jsonTo(text, "GET", `${API}/files?page_token=${token}`), {
    n: 2,
  });
  assert.deepEqual(
    jsonTo(text, "POST", `${API}/rooms`, JSON.stringify({ _csrf: token })),
    { n: 3 }
  );
  assert.deepEqual(jsonTo(text, "POST", `${API}/form`, `_csrf=${token}&a=1`), {
    n: 4,
  });
  assert.deepEqual([count, leftOut], [5, []]);
});

test("a token that an answer only repeats later was not from there, so the call is named", () => {
  const { leftOut } = clean(
    [
      read(`/keys?api_key=${TOKEN}`, { second: 1 }),
      read("/key", { response: { api_key: TOKEN }, second: 2 }),
    ],
    [TOKEN]
  );

  assert.equal(leftOut.length, 1);
  assert.match(leftOut.join(""), /^GET \/keys: it sent a secret/u);
});

test("a token whose answer is not in the file is nothing the page can send, so the call is named", () => {
  const { text, leftOut } = clean(
    [
      read("/csrf", { response: { token: TOKEN }, second: 1 }),
      read(`/first/${TOKEN}`, {
        response: { next_token: OTHER_TOKEN },
        second: 2,
      }),
      read(`/second/${OTHER_TOKEN}`, { second: 3 }),
      read("/csrf", {
        response: { token: "marker-token-5t6y7u8i9o" },
        second: 4,
      }),
    ],
    [TOKEN, OTHER_TOKEN]
  );

  assert.notEqual(answerTo(text, "GET", `${API}/csrf`), null);
  assert.equal(leftOut.length, 2, "the second call needs what the first gives");
  assert.match(leftOut.join("\n"), /^GET \/first\/.*\nGET \/second\//u);
});

test("a token with signs that an address can have in two forms is named, because the file can hold one form only", () => {
  const odd = "marker token (1)";
  const { leftOut } = clean(
    [
      read("/start", { response: { token: odd }, second: 1 }),
      read(`/list?token=${encodeURIComponent(odd)}`, { second: 2 }),
    ],
    [odd]
  );

  assert.equal(leftOut.length, 1);
  assert.match(leftOut.join(""), /^GET \/list: it sent a secret/u);
});

test("a number and a JWT get a stand-in of their own kind, which a later call can send", () => {
  const signed = jwt({ sub: "marker-user", exp: 1_900_000_000 });
  const { text, leftOut } = clean(
    [
      read("/start", { response: { token: signed, otp_token: 73_918_264 } }),
      read(`/a/${signed}`, { second: 1 }),
      post("/b", { otp_token: 73_918_264 }, { second: 2 }),
    ],
    [signed, "73918264", "marker-user"]
  );
  const start = jsonTo(text, "GET", `${API}/start`);

  assert.deepEqual(leftOut, []);
  assert.notEqual(answerTo(text, "GET", `${API}/a/${tokenIn(start)}`), null);
  assert.equal(typeof get(start, "otp_token"), "number");
});

// ---------- where a saved recording keeps a value, and the mocks do not ----------

test("a session id that only an answer names as one is taken out, also when a script would have to send it", () => {
  const entries = [
    read(`/audit?of=${TOKEN}`, { second: 1 }),
    read("/me", { response: { sessionId: TOKEN }, second: 2 }),
  ];
  const saved = toHar(recordingOf(entries), { version: "0.1.0" }).text;
  assert.ok(saved.includes(TOKEN), "a script made from the file needs it");

  clean(entries, [TOKEN]);
  assert.doesNotMatch(JSON.stringify(mocksOf(fromHar(saved))), /marker-/u);
});

test("a file that an older version cleaned can hold a session in a header: it is taken out of the answers", () => {
  const { log } = JSON.parse(
    toHar(recordingOf([read("/me")]), { version: "0.1.0" }).text
  );
  const old = JSON.stringify({
    log: {
      ...log,
      entries: [
        read("/me", {
          headers: { "X-Session-Id": TOKEN },
          response: { trace: TOKEN, token: "qadaddy-redacted-1" },
        }),
        read("/next/qadaddy-redacted-1", { second: 1 }),
      ],
    },
  });

  const made = mocksOf(fromHar(old));

  assert.doesNotMatch(JSON.stringify(made), /marker-/u);
  assert.deepEqual(made.leftOut, []);
  const answer = jsonTo(made.text, "GET", `${API}/me`);
  assert.equal(tokenIn(answer), "qadaddy-redacted-1");
  assert.notEqual(get(answer, "trace"), "qadaddy-redacted-1", "another secret");
});

// Two secrets of each kind that has a stand-in of its own.
const KINDS: [kind: string, removed: string, kept: string][] = [
  ["number", "481516234201", "481516234202"],
  [
    "JWT",
    jwt({ sub: "marker-one", exp: 1_900_000_000 }),
    jwt({ sub: "marker-two", exp: 1_900_000_000 }),
  ],
  ["id", "7f3a9c1e5b2d8046aa01", "7f3a9c1e5b2d8046aa02"],
  ["token in base64", "bWFya2VyLW9uZS0xMjM0NQ==", "bWFya2VyLXR3by0xMjM0NQ=="],
  ["short word", "pineapple", "blueberry"],
  ["token with ~", "marker~one~12345", "marker~two~12345"],
  ["token with :", "marker:one:12345", "marker:two:12345"],
];
for (const [kind, removed, kept] of KINDS) {
  test(`a secret that a cleaned file still holds gets another stand-in than the one that is in it: ${kind}`, () => {
    const first = read("/me", { response: { token: removed } });
    const { log } = JSON.parse(
      toHar(recordingOf([first]), { version: "0.1.0" }).text
    );
    const second = read("/other", { response: { token: kept }, second: 1 });
    const file = JSON.stringify({
      log: { ...log, entries: [...log.entries, second] },
    });
    assert.ok(!file.includes(removed), "one is taken out");

    const { text } = mocksOf(fromHar(file));

    const standIn = tokenIn(jsonTo(text, "GET", `${API}/me`));
    assert.ok(!text.includes(kept));
    assert.ok(file.includes(standIn), "it stays as it was");
    assert.notEqual(tokenIn(jsonTo(text, "GET", `${API}/other`)), standIn);
  });
}

test("a cleaned file with thousands of stand-ins gives new ones in a moment", () => {
  const tokens = Array.from({ length: 20_000 }, (_, index) => ({
    token: `qadaddy-redacted-${index + 1}`,
  }));
  const { text } = mocks([
    read("/many", { response: { tokens } }),
    read("/one", { response: { token: TOKEN }, second: 1 }),
  ]);

  assert.equal(
    tokenIn(jsonTo(text, "GET", `${API}/one`)),
    "qadaddy-redacted-20001"
  );
});

test("a number that a script needs is not mixed up with one that was taken out of the saved file", () => {
  const [code, session] = ["481516234201", "481516234202"];
  const { text } = toHar(
    recordingOf([
      read(`/lookup/${session}`, { second: 1 }),
      read("/me", { response: { otp: code, sessionId: session }, second: 2 }),
      read(`/lookup/${code}`, { response: { name: "the code" }, second: 3 }),
    ]),
    { version: "0.1.0" }
  );
  assert.ok(!text.includes(code) && text.includes(session));

  const made = mocksOf(fromHar(text));

  const { otp, sessionId } = recordOf(
    jsonTo(made.text, "GET", `${API}/me`),
    "the answer"
  );
  assert.notEqual(otp, sessionId);
  assert.deepEqual(jsonTo(made.text, "GET", `${API}/lookup/${String(otp)}`), {
    name: "the code",
  });
  assert.equal(
    answerTo(made.text, "GET", `${API}/lookup/${String(sessionId)}`),
    null
  );
});

test("a token that only a call to another origin shows as one is taken out of the calls that are kept", () => {
  const { text } = clean(
    [
      harEntry({
        url: "https://id.test/token",
        response: { access_token: TOKEN },
      }),
      read("/me", { response: { trace: TOKEN }, second: 1 }),
    ],
    [TOKEN],
    { origins: [API] }
  );

  assert.doesNotMatch(text, /id\.test/u);
});

test("a HAR of the Network tab, with its cookies and tokens, gives mocks without them", () => {
  const har = JSON.stringify({
    log: {
      version: "1.2",
      creator: { name: "WebInspector", version: "537.36" },
      entries: [
        post(
          "/sign-in",
          { password: PASSWORD },
          { response: { token: TOKEN } }
        ),
        read("/rooms", {
          headers: {
            Authorization: `Bearer ${TOKEN}`,
            Cookie: `s=${OTHER_TOKEN}`,
          },
          response: { data: [], trace: OTHER_TOKEN },
        }),
      ],
    },
  });

  const { text, leftOut } = mocksOf(fromHar(har));

  assert.doesNotMatch(text + leftOut.join(""), /marker-/u);
  assert.notEqual(answerTo(text, "GET", `${API}/rooms`), null);
});

test("names, email addresses and ids of the answers stay: the page needs them, and the docs say it", () => {
  const user = { id: "u1", name: "Demo User", email: "demo@example.com" };
  const { text } = mocks([read("/me", { response: user })]);

  assert.deepEqual(jsonTo(text, "GET", `${API}/me`), user);
  assert.equal(get(parse(text), "log", "_QADaddy"), undefined);
});
