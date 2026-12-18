// The less obvious places that a secret is taken out of, and the secrets that the script itself holds.

import assert from "node:assert/strict";
import { test } from "node:test";

import { chainOf, toHar } from "../lib/recording.ts";
import type { Entry, NamedValue } from "../lib/types.ts";
import {
  get,
  harEntry,
  itemAt,
  jwt,
  parse,
  recordOf,
  stringOf,
  there,
} from "./helpers.ts";
import {
  API,
  FORM,
  MULTIPART,
  recordingOf,
  save,
  opened,
  post,
  multipart,
  checkGone,
  checkClean,
} from "./redact-shared.ts";

const APP = "https://app.test";
const TEXT = { mimeType: "text/plain" };
const MAX_SEARCH_MS = 2000;

/** The same, for a secret the script itself holds: saving must say that the script differs. */
const checkReported = (entries: Entry[], secrets: string[]): void => {
  assert.equal(
    checkGone(entries, secrets).isSameScript,
    false,
    "saving says that the script differs"
  );
};

// ---------- less obvious places ----------

test("the address of the page in Referer, and the HTTP/2 path, hold the query string too", () => {
  const headers = {
    Referer: `${APP}/reset?token=abc&lang=en`,
    ":path": "/b?password=hunter2",
    ":authority": "api.test",
  };
  const entries = [harEntry({ url: `${API}/b?password=hunter2`, headers })];
  const [referer, , authority]: (NamedValue | undefined)[] = there(
    itemAt(opened(entries).entries, 0).request.headers,
    "the headers"
  );

  checkClean(entries, ["token=abc", "hunter2"]);
  assert.match(
    there(referer, "Referer").value,
    /^https:\/\/app\.test\/reset\?token=[^&]+&lang=en$/u
  );
  assert.equal(there(authority, ":authority").value, "api.test");
});

test('a name and password in the address itself, and what follows "#"', () => {
  checkClean(
    [
      harEntry({
        url: "https://ann:s3cretpw@api.test/a?b=1#access_token=abc123def456",
      }),
    ],
    ["s3cretpw", "abc123def456"]
  );
});

test("a signed link in an answer", () => {
  const entries = [
    harEntry({
      url: API,
      response: {
        url: "https://files.test/a.png?X-Amz-Credential=AKIA123%2Fx&X-Amz-Signature=deadbeef0011&w=5",
      },
    }),
  ];

  checkClean(entries, ["AKIA123", "deadbeef0011"]);
  assert.match(
    stringOf(
      get(opened(entries).entries, 0, "response", "content", "text"),
      "the answer"
    ),
    /files\.test\/a\.png[^"]*w=5/u
  );
});

test("JSON inside a text of an answer", () => {
  const state = JSON.stringify({
    password: "hunter2",
    deep: JSON.stringify({ accessToken: "qq11" }),
  });

  checkClean(
    [harEntry({ url: API, response: { state } })],
    ["hunter2", "qq11"]
  );
});

test("of an answer in XML only the elements with a secret name lose their text", () => {
  const answer =
    "<user><name>Ann</name><accessToken>qq11ww22</accessToken></user>";

  const saved = checkGone(
    [harEntry({ url: API, response: answer, mimeType: "text/xml" })],
    ["qq11ww22"]
  );

  assert.match(saved.text, /<name>Ann<\/name>/u);
});

test("an answer that is nearly JSON: a guard before it, one object per line, server-sent events, JavaScript, XML, a form", () => {
  const answers = [
    ')]}\',\n{"accessToken":"qq11ww22"}',
    '{"a":1}\n{"refresh_token":"qq11ww22"}',
    'event: x\ndata: {"token":"qq11ww22"}\n\n',
    "window.__STATE__ = { csrfToken: 'qq11ww22' };",
    '<r><accessToken type="x">qq11ww22</accessToken></r>',
    "access_token=qq11ww22&token_type=bearer",
  ];
  for (const text of answers) {
    checkClean([harEntry({ url: API, response: text, ...TEXT })], ["qq11ww22"]);
  }
});

test("such a text with a number, without quotes, or as HTML", () => {
  checkClean(
    [harEntry({ url: API, response: '{"a":1}\n{"token":12345678}', ...TEXT })],
    ["12345678"]
  );
  checkClean(
    [
      harEntry({
        url: API,
        response: "user: ann\npassword: hunter2\n",
        ...TEXT,
      }),
    ],
    ["hunter2"]
  );
  checkClean(
    [
      harEntry({
        url: API,
        response:
          '<input type="hidden" name="authenticity_token" value="qq11ww22"><meta name="csrf-token" content="zz99">',
        ...TEXT,
      }),
    ],
    ["qq11ww22", "zz99"]
  );
});

test("in a text: a password in an address, and a token after its scheme word", () => {
  checkClean(
    [
      harEntry({
        url: API,
        response: { db: "postgres://ann:hunter2@db.test/x" },
      }),
    ],
    ["hunter2"]
  );
  checkClean(
    [
      harEntry({
        url: API,
        response: { curl: 'curl -H "Authorization: Bearer qq11ww22"' },
      }),
    ],
    ["qq11ww22"]
  );
  checkReported(
    [post("/run", { command: "curl -H 'Authorization: Basic cXExMXd3MjI='" })],
    ["cXExMXd3MjI"]
  );

  const { text, isSameScript } = save([
    post("/plans", { name: "basic subscription" }),
  ]);
  assert.ok(
    isSameScript && text.includes("basic subscription"),
    'an ordinary word after "basic" stays'
  );
});

test("a JSON name that is there twice: the first value is dropped, not left", () => {
  checkClean(
    [post("/login", '{"password":"hunter2","password":""}')],
    ["hunter2"]
  );
});

test("a CSRF token and repeated request headers in an answer", () => {
  checkClean(
    [
      harEntry({
        url: API,
        response: {
          csrf: "qq11ww22",
          _xsrf: "zz99",
          headers: { Cookie: "sid=yy88", authorization: "Bearer xx77" },
        },
      }),
    ],
    ["qq11ww22", "zz99", "yy88", "xx77"]
  );
});

test('a known token in every encoding: lower-case and double percent signs, and "/" written as "\\/"', () => {
  const token = "ab/12cd+34ef==";
  const headers = { Authorization: `Bearer ${token}` };
  const lower = encodeURIComponent(token).toLowerCase();
  const double = encodeURIComponent(encodeURIComponent(token));

  checkClean(
    [
      harEntry({
        url: API,
        headers: { ...headers, Referer: `${APP}/cb/${lower}` },
      }),
    ],
    [token, "12cd%2b34ef"]
  );
  checkClean(
    [
      harEntry({
        url: API,
        headers: { ...headers, Referer: `${APP}/?next=%2Fcb%2F${double}` },
      }),
    ],
    [token, "12cd%252B34ef"]
  );
  checkClean(
    [
      harEntry({
        url: API,
        headers,
        response: 'x {"id":"ab\\/12cd+34ef=="}',
        ...TEXT,
      }),
    ],
    [token, "12cd+34ef"]
  );
});

test("a header that is percent-encoded JSON, as Next.js sends one", () => {
  const tree = encodeURIComponent(
    JSON.stringify([
      "",
      { children: [`__PAGE__?${JSON.stringify({ token: "qq11" })}`, {}] },
    ])
  );

  checkClean(
    [harEntry({ url: API, headers: { "Next-Router-State-Tree": tree } })],
    ["qq11"]
  );
});

test("a long token that is not id-like is still found where an answer repeats it", () => {
  for (const token of [
    "765684872637638683668157==",
    "cbZZaaAYccYcXXqwe",
    "cX+YY+Xbb///c",
  ]) {
    checkClean(
      [
        post(
          "/login",
          {},
          {
            response: {
              accessToken: token,
              again: token,
              text: `see ${token}`,
            },
          }
        ),
      ],
      [token]
    );
  }
});

test("a long password from a query string, repeated in an answer", () => {
  checkClean(
    [
      harEntry({
        url: `${API}/x?password=correct+horse+battery`,
        response: { message: "not correct horse battery" },
      }),
    ],
    ["correct horse battery"]
  );
});

test("a password that is no valid text does not stop saving", () => {
  checkClean(
    [post("/login", { password: "abcdefghijkl\uD800" })],
    ["abcdefghijkl"]
  );
});

test("the key of an unticked link does not hold a token that is a field name", () => {
  const token = "abc123def456";
  const entries = [
    harEntry({
      url: API,
      headers: { Authorization: `Bearer ${token}` },
      response: { id: "room-77aa01bc9d" },
    }),
    post("/b", { [token]: "room-77aa01bc9d" }, { second: 1 }),
  ];
  const recording = recordingOf(entries);
  const { text } = toHar(
    {
      ...recording,
      untickedLinks: chainOf(recording).links.map(({ key }) => key),
    },
    { version: "0.1.0" }
  );

  assert.ok(!text.includes(token));
});

test("a secret that is in the file in two ways is counted once", () => {
  assert.equal(
    save([
      harEntry({
        url: API,
        headers: { Authorization: "Bearer abc123def456" },
        response: { id: "abc123def456", text: "see abc123def456" },
      }),
    ]).removed,
    1
  );
});

test("a value with quotes and backslashes in such a text", () => {
  const secret = 'q"1\\w';

  checkClean(
    [
      harEntry({
        url: API,
        response: `x\n${JSON.stringify({ password: secret })}`,
        ...TEXT,
      }),
    ],
    [secret]
  );
});

test("an answer that is only a token", () => {
  checkClean(
    [
      post(
        "/login",
        { password: "x" },
        { response: JSON.stringify("abc123def456") }
      ),
    ],
    ["abc123def456"]
  );
  checkClean(
    [
      post(
        "/login",
        { password: "x" },
        { response: "abc123def456\n", ...TEXT }
      ),
    ],
    ["abc123def456"]
  );
});

test("a part of a secret under a plain name: the id in a signed cookie", () => {
  const entries = [
    harEntry({
      url: API,
      response: { id: "abc123def456ghi" },
      responseHeaders: { "set-cookie": "sid=s%3Aabc123def456ghi.sIgn4ture" },
    }),
  ];

  checkClean(entries, ["abc123def456ghi"]);
});

test("a cookie value that an answer holds decoded", () => {
  const entries = [
    harEntry({
      url: API,
      response: { value: "ab/12cd+34ef==" },
      responseHeaders: { "set-cookie": "XSRF=ab%2F12cd%2B34ef%3D%3D" },
    }),
  ];

  checkClean(entries, ["ab/12cd+34ef=="]);
});

test("a known token as a field name in an answer, as the first and as the tenth secret", () => {
  const entry = harEntry({
    url: API,
    headers: { Authorization: "Bearer abc123def456" },
    response: {
      users: { abc123def456: { name: "x" } },
      carts: { cart_abc123def456: { size: 1 } },
    },
    second: 9,
  });
  const others = Array.from({ length: 9 }, (_, index) =>
    harEntry({
      url: `${API}/${index}`,
      headers: { Authorization: `Bearer other${index}abc1` },
      second: index,
    })
  );

  for (const [entries, standIn] of [
    [[entry], "qadaddy-redacted-1"],
    [[...others, entry], "qadaddy-redacted-10"],
  ] satisfies [Entry[], string][]) {
    checkClean(entries, ["abc123def456"]);
    const answer = parse(
      stringOf(
        get(opened(entries).entries.at(-1), "response", "content", "text"),
        "the answer"
      )
    );
    assert.deepEqual(
      [
        Object.keys(recordOf(get(answer, "users"), "the users")),
        Object.keys(recordOf(get(answer, "carts"), "the carts")),
      ],
      [[standIn], [`cart_${standIn}`]]
    );
  }
});

test("a token with no digit in it, repeated in an answer", () => {
  const token = "AbcdefGhijklMnopqr";

  checkClean(
    [
      harEntry({
        url: API,
        headers: { Authorization: `Bearer ${token}` },
        response: { message: `bad token ${token}!` },
      }),
    ],
    [token]
  );
});

test("a JWT under a plain name in an answer, also inside a longer text", () => {
  const token = jwt({ sub: "user-77aa01bc9d" });

  checkClean(
    [
      harEntry({
        url: API,
        response: { id: token, message: `use ${token} now` },
      }),
    ],
    [token]
  );
});

test("names that look like a value stay, and so does the same word elsewhere", () => {
  const entries = [
    post("/t", {
      token_type_hint: "refresh_token",
      refresh_token: "rrr111sss222",
    }),
    post("/t", { grant_type: "refresh_token" }, { second: 1 }),
  ];

  assert.equal(save(entries).isSameScript, true);
  assert.deepEqual(
    Object.keys(
      recordOf(
        parse(
          stringOf(
            get(opened(entries).entries, 0, "request", "postData", "text"),
            "the body"
          )
        ),
        "the body"
      )
    ),
    ["token_type_hint", "refresh_token"]
  );
});

test("a value the script has to send stays when only its name in an answer looks secret", () => {
  const entries = [
    harEntry({
      url: `${API}/flags?key=new-menu-2026`,
      response: { key: "new-menu-2026", on: true },
    }),
    harEntry({ url: `${API}/log/new-menu-2026`, second: 1 }),
  ];

  assert.equal(save(entries).isSameScript, true);
  assert.equal(save(entries).removed, 0);
});

// ---------- a secret that the script itself holds ----------

test("a password typed as a number", () => {
  checkReported([post("/unlock", { passcode: 4711 })], ["4711"]);
});

test("a JWT under a plain name in a request, and in a path", () => {
  const token = jwt({ sub: "user-77aa01bc9d" });

  checkReported([post("/a", { t: token })], [token]);
  checkReported([harEntry({ url: `${API}/confirm/${token}` })], [token]);
});

test("a named secret inside a longer text or another kind of body", () => {
  checkReported(
    [
      post("/graphql", {
        query: 'mutation { login(password: "hunter2") { id } }',
      }),
    ],
    ["hunter2"]
  );
  checkReported(
    [post("/graphql", { variables: '{"password":"hunter2"}' })],
    ["hunter2"]
  );
  checkReported(
    [
      post("/soap", "<Login><Password>hunter2</Password></Login>", {
        type: "text/xml",
      }),
    ],
    ["hunter2"]
  );
  checkReported(
    [
      post(
        "/soap",
        '<w:Login><w:Password Type="t">\n<![CDATA[hunter2]]>\n</w:Password></w:Login>',
        { type: "text/xml" }
      ),
    ],
    ["hunter2"]
  );
  checkReported(
    [
      post("/go", `to=${encodeURIComponent(`${APP}/?token=qq11`)}`, {
        type: FORM,
      }),
    ],
    ["qq11"]
  );
  checkReported(
    [
      post(
        "/up",
        multipart([['name="f"; filename=".env"', "DB_PASSWORD=hunter2\nA=1"]]),
        { type: MULTIPART }
      ),
    ],
    ["hunter2"]
  );
});

test("a password that is sent again inside another text", () => {
  const entries = [
    post("/login", { password: "correct horse battery" }),
    post("/log", { line: "typed correct horse battery here" }, { second: 1 }),
  ];

  checkReported(entries, ["correct horse battery"]);
});

test("a GraphQL variable named like a secret is not one", () => {
  const entries = [
    post("/graphql", {
      query:
        "mutation L($password: String!) { login(password: $password) { id } }",
      variables: { password: "hunter2" },
    }),
  ];

  checkClean(entries, ["hunter2"]);
});

test("a long text is searched quickly", () => {
  const text = `${"A1b2".repeat(250_000)} ${'"token" '.repeat(50_000)}${"\\".repeat(50_000)}${"<a ".repeat(50_000)}`;
  const started = Date.now();
  save([harEntry({ url: API, response: text, ...TEXT })]);

  assert.ok(Date.now() - started < MAX_SEARCH_MS, `${Date.now() - started} ms`);
});
