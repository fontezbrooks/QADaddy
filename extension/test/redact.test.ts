// What is taken out of a recording when it is saved (lib/redact.ts). The secrets are listed here by hand, so
// that a rule that misses one cannot hide it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  entriesIn,
  get,
  harEntry,
  itemAt,
  jwt,
  listOf,
  parse,
  stringOf,
  there,
} from "./helpers.ts";
import {
  API,
  FORM,
  MULTIPART,
  save,
  opened,
  post,
  multipart,
  checkClean,
} from "./redact-shared.ts";

const PASSWORD = "demo-password";

// ---------- the recordings ----------

const RECORDED: Record<string, string[]> = {
  "clock-room-chain": ["demo-token"],
  "demo-signin-chain": [
    PASSWORD,
    "dTkiS2C0ERxU9RbHp7rv5LLVRyZ83naL",
    "R31cfx0QvjDHY3HkT4X1mhxt5ezazwpxKG1hu6AIS64",
  ],
  "demo-csrf-chain": [
    PASSWORD,
    "WZTHswdgyXzaf3oLIdg6QeGsfeaD8DYx",
    "ZPhVLyVSZzAyyEHdkcIxDkHqUfR7Ce0A85Ref81drFQ",
    "3c3fed2d0c3e95aea990f8d2c37331dc98f28bcb74dababb8b199218fd69c6fd",
  ],
  "demo-api-key-chain": [
    PASSWORD,
    "LD2b5SNSYQfymKdj1EQSTTIJfkBUZFYY",
    "gmU1PHvBU96CzXoBDMpF0mRQDlfgpqFmkqD22fKsQRE",
    "8f010317cd0958832135bbeb9b5434b83550416af56f65f1e65eaa116247683e",
  ],
  "demo-share-chain": [
    PASSWORD,
    "b7RKCSZhtjLY37jAO3Mmq9c0n37Z4aJT",
    "ANDQCNAAtXRo0ZySUwDfECfvdEAn8JTbfdYEVMDP4G0",
    "59473d2a5a307f777decb2f3147c2b02d526a95569f07f8c4e85cd7188992061",
  ],
  "demo-action-chain": [
    PASSWORD,
    "TQXK6BNZDSEhcAAk7gSxeQS09fddlxCa",
    "krfj7qEk5uYgxZummsxS59Aioc3fREjzfrm8mgrFkPc",
    "f438c61272c6ecf8446135b20f55efe8594bec0817c354f29c3ecb24c6937def",
  ],
};
const loadFixture = (name: string): Entry[] =>
  entriesIn(
    readFileSync(
      new URL(`fixtures/${name}.har.json`, import.meta.url),
      "utf-8"
    ),
    name
  );

for (const [name, secrets] of Object.entries(RECORDED)) {
  test(`${name}: the password, the session, the tokens and the key are not in the file`, () => {
    const raw = JSON.stringify(loadFixture(name));
    for (const secret of secrets) {
      assert.ok(raw.includes(secret), `${secret} is in the recording`);
    }

    checkClean(loadFixture(name), secrets);
  });
}

test("the demo recording has four secrets, and the names, the address and the ids stay", () => {
  const { text, removed } = save(loadFixture("demo-csrf-chain"));

  assert.equal(removed, 4);
  for (const kept of [
    "demo@example.com",
    "Demo User",
    "Lobby clock",
    "e2fe888e-b0ad-48c1-b6a4-d3d28369bea6",
  ]) {
    assert.ok(text.includes(kept), kept);
  }
});

// ---------- the places the rules name ----------

test("a secret in a query string", () => {
  checkClean(
    [
      harEntry({ url: `${API}/a?x=1&&api_key=k%2B+9f%26z&y=2` }),
      harEntry({ url: `${API}/b?password=hunter2` }),
    ],
    ["k+ 9f&z", "hunter2"]
  );
});

test("secrets in a form, and the other fields stay as they were typed", () => {
  const entries = [
    post(
      "/login",
      "user%5Bpassword%5D=p%26w+1&note=a+b%2Bc&&token=ab%2B%2F9kPq2xYz%3D%3D",
      { type: FORM }
    ),
  ];

  checkClean(entries, ["p&w 1", "ab+/9kPq2xYz=="]);
  assert.match(
    stringOf(
      get(opened(entries).entries, 0, "request", "postData", "text"),
      "the body"
    ),
    /^user%5Bpassword%5D=[^&]+&note=a\+b%2Bc&&token=[^&]+$/u
  );
});

test("secrets in a multipart body", () => {
  const body = multipart([
    ['name="password"', "hunter2"],
    ['name="note"', "hello"],
    ['name="file"; filename="a.txt"', "plain text"],
  ]);
  const entries = [post("/login", body, { type: MULTIPART })];

  checkClean(entries, ["hunter2"]);
  assert.match(
    stringOf(
      get(opened(entries).entries, 0, "request", "postData", "text"),
      "the body"
    ),
    /hello[^]*plain text/u
  );
});

test("a JWT: its stand-in says when it expires and nothing else", () => {
  const token = jwt({ exp: 1_700_000_000, sub: "user-77aa01bc9d" });
  const headers = { Authorization: `Bearer ${token}` };
  const signedIn = [
    post("/login", { password: "x" }, { response: { accessToken: token } }),
    harEntry({ url: `${API}/me`, headers, second: 1 }),
  ];
  const alone = [harEntry({ url: `${API}/me`, headers })];

  checkClean(signedIn, [token, itemAt(token.split("."), 1)]);
  checkClean(alone, [token, itemAt(token.split("."), 1)]);
  const [, claims] = stringOf(
    get(opened(alone).entries, 0, "request", "headers", 0, "value"),
    "the header"
  ).split(".");
  assert.deepEqual(parse(atob(there(claims, "the claims"))), {
    exp: 1_700_000_000,
  });
});

test("a token of digits only, as a number and as text", () => {
  const entries = [
    post("/otp", {}, { response: { token: 12_345_678, id: 12_345_678 } }),
    post(
      "/check",
      { code: 12_345_678 },
      { headers: { "X-Auth-Token": "12345678" }, second: 1 }
    ),
  ];

  checkClean(entries, ["12345678"]);
  assert.equal(
    typeof get(
      parse(
        stringOf(
          get(opened(entries).entries, 0, "response", "content", "text"),
          "the answer"
        )
      ),
      "token"
    ),
    "number"
  );
});

test("a token in a path and a query keeps its kind, so the links and the encoding stay", () => {
  for (const token of [
    "ab+/9kPq2xYz==",
    "abc123def456==",
    "urn:key:7012ab34",
    "abc~123~def456",
    "e2fe888e-b0ad-48c1-b6a4-d3d28369bea6",
    "123456",
  ]) {
    const url = `${API}/x/${encodeURIComponent(token)}/y?id=${encodeURIComponent(token)}`;

    checkClean(
      [post("/t", {}, { response: { token } }), harEntry({ url, second: 1 })],
      [token]
    );
  }
});

test('headers: authorization of any kind and keys without "X-", and the scheme word stays', () => {
  const headers = {
    Authorization: 'Digest username="u", response="6629fae49393a053"',
    "Proxy-Authorization": "Basic dXNlcjpwYXNz",
    apikey: "anon-key-123456",
    "PRIVATE-TOKEN": "glpat-x1y2z3w4v5",
    "Ocp-Apim-Subscription-Key": "0011223344556677",
  };
  const entries = [
    harEntry({ url: API, headers }),
    harEntry({
      url: API,
      headers: { Authorization: "Bearer short" },
      second: 1,
    }),
  ];

  checkClean(entries, [
    "6629fae49393a053",
    "dXNlcjpwYXNz",
    "anon-key-123456",
    "glpat-x1y2z3w4v5",
    "0011223344556677",
    "short",
  ]);
  assert.match(
    stringOf(
      get(opened(entries).entries, 1, "request", "headers", 0, "value"),
      "the header"
    ),
    /^Bearer /u
  );
});

test("cookies: every value goes, the names and the rest stay, and a deleted cookie stays deleted", () => {
  const setCookie =
    "sid=s%3Aabc123def456.zz%2B1; Path=/; HttpOnly; Max-Age=60\ntheme=dark; Path=/\nold=; Max-Age=0";
  const entries = [
    harEntry({ url: API, responseHeaders: { "Set-Cookie": setCookie } }),
    harEntry({
      url: API,
      headers: { Cookie: "sid=s%3Aabc123def456.zz%2B1; theme=dark; flag" },
      second: 1,
    }),
  ];

  checkClean(entries, ["abc123def456", "dark", "flag"]);
  assert.match(
    stringOf(
      get(opened(entries).entries, 0, "response", "headers", 0, "value"),
      "the header"
    ),
    /^sid=[^;]+; Path=\/; HttpOnly; Max-Age=60\ntheme=[^;]+; Path=\/\nold=; Max-Age=0$/u
  );
});

test("in an answer: tokens under any secret name, in lists and parents, and a session id", () => {
  const response = {
    session: { id: "sess-abc123def" },
    tokens: ["t0ken-one-111", "t0ken-two-222"],
    key: "k-123456-abcdef",
    jwt: "x1y2z3w4v5u6",
    recoveryCodes: ["aaaa-1111", "bbbb-2222"],
    otp: "445566",
    name: "Lobby",
  };
  const entries = [post("/login", {}, { response })];

  checkClean(entries, [
    "sess-abc123def",
    "t0ken-one-111",
    "t0ken-two-222",
    "k-123456-abcdef",
    "x1y2z3w4v5u6",
    "aaaa-1111",
    "bbbb-2222",
    "445566",
  ]);
  assert.equal(
    get(
      parse(
        stringOf(
          get(opened(entries).entries, 0, "response", "content", "text"),
          "the answer"
        )
      ),
      "name"
    ),
    "Lobby"
  );
});

test("in an answer: a short number is a secret under the name of a code, and a count under another name", () => {
  const response = {
    otp: 4711,
    pin: 1234,
    passcode: 99,
    backupCodes: [8812, 8813],
    usage: { tokens: 42 },
    session: { views: 7 },
    key: 3,
  };
  const entries = [harEntry({ url: API, response })];
  const cleaned = parse(
    stringOf(
      get(opened(entries).entries, 0, "response", "content", "text"),
      "the answer"
    )
  );

  checkClean(entries, ["4711", "1234", "8812", "8813"]);
  assert.notEqual(get(cleaned, "passcode"), 99);
  assert.ok(
    [
      get(cleaned, "otp"),
      get(cleaned, "pin"),
      get(cleaned, "passcode"),
      ...listOf(get(cleaned, "backupCodes"), "the codes"),
    ].every(Number.isInteger),
    "a number stays a number"
  );
  assert.deepEqual(
    [
      get(cleaned, "usage", "tokens"),
      get(cleaned, "session", "views"),
      get(cleaned, "key"),
    ],
    [42, 7, 3]
  );
});

test("a plain word that is also a password is removed as the password, and where an answer repeats it", () => {
  const entries = [
    post(
      "/login",
      { password: "demo", name: "demo" },
      { response: { typed: "demo" } }
    ),
    post("/rooms", { name: "demo" }, { second: 1 }),
    harEntry({ url: `${API}/demo`, second: 2 }),
  ];
  const [login, room, page] = opened(entries).entries;

  assert.equal(save(entries).isSameScript, true);
  assert.notEqual(
    get(
      parse(stringOf(get(login, "request", "postData", "text"), "the body")),
      "password"
    ),
    "demo"
  );
  assert.equal(
    get(
      parse(stringOf(get(login, "request", "postData", "text"), "the body")),
      "name"
    ),
    "demo"
  );
  assert.notEqual(
    get(
      parse(stringOf(get(login, "response", "content", "text"), "the answer")),
      "typed"
    ),
    "demo"
  );
  assert.equal(
    get(
      parse(stringOf(get(room, "request", "postData", "text"), "the body")),
      "name"
    ),
    "demo"
  );
  assert.equal(get(page, "request", "url"), `${API}/demo`);
});

test("an empty secret stays empty", () => {
  const [entry] = opened([
    post("/login", { password: "", token: null }, { response: { token: "" } }),
  ]).entries;

  assert.deepEqual(
    parse(stringOf(get(entry, "request", "postData", "text"), "the body")),
    { password: "", token: null }
  );
  assert.deepEqual(
    parse(stringOf(get(entry, "response", "content", "text"), "the answer")),
    { token: "" }
  );
});

test("one secret has one stand-in, two secrets have two", () => {
  const entries = [
    post("/a", { password: "one" }),
    post("/b", { password: "two" }, { second: 1 }),
    post("/c", { password: "one" }, { second: 2 }),
  ];
  const [a, b, c] = chainOf(opened(entries)).steps.map(({ body }) =>
    get(parse(String(body)), "password")
  );

  assert.equal(a, c);
  assert.notEqual(a, b);
  assert.equal(save(entries).removed, 2);
});
