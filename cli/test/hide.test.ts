// What is taken out of a text before it goes into the file for an AI tool. It is stricter than the cleaning of a saved recording: nobody has
// seen these answers before, and no script needs them. All secrets here are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { savedEntry } from "../../extension/lib/recording.ts";
import type { SavedEntry } from "../../extension/lib/types.ts";
import { get, harEntry, jwt, parse } from "../../extension/test/helpers.ts";
import type { EntryMore } from "../../extension/test/helpers.ts";
import { makeHider } from "../hide.ts";
import type { Hider } from "../hide.ts";

const PASSWORD = "marker-Secret/7Qx2+é";
const ENV = { QADADDY_PASSWORD: PASSWORD, HOME: "/home/somebody" };
const entryOf = ({
  url = "http://localhost:3000/api/rooms",
  ...more
}: EntryMore & { url?: string }): SavedEntry =>
  savedEntry(harEntry({ url, ...more }));
const withHeaders = (
  entry: SavedEntry,
  headers: Record<string, string>
): SavedEntry => ({
  ...entry,
  response: {
    ...entry.response,
    headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
  },
});

/** What is left of an answer with this body. */
const leftOf = (
  response: unknown,
  {
    env = ENV,
    others = [],
    headers = {},
  }: {
    env?: Record<string, string>;
    others?: SavedEntry[];
    headers?: Record<string, string>;
  } = {}
): string => {
  const entry = withHeaders(entryOf({ response }), headers);
  const hider = makeHider([...others, entry], env);
  return hider.entry(entry).response.content.text ?? "";
};
const hiderWith = (env: Record<string, string>): Hider => makeHider([], env);

const base64 = (text: string): string => Buffer.from(text).toString("base64");
const base64url = (text: string): string =>
  Buffer.from(text).toString("base64url");

// ---------- the value of a variable ----------

const WRITTEN: [how: string, text: string][] = [
  ["as it is", `${PASSWORD}`],
  ["inside a sentence", `The password ${PASSWORD} is too old.`],
  ["glued to other letters", `x${PASSWORD}x`],
  ["percent-encoded", `/login?again=${encodeURIComponent(PASSWORD)}`],
  [
    "percent-encoded twice",
    `/a?to=${encodeURIComponent(encodeURIComponent(PASSWORD))}`,
  ],
  [
    "as a form field",
    `x=${new URLSearchParams({ q: PASSWORD }).toString().slice(2)}`,
  ],
  ["in JSON inside a text", JSON.stringify({ note: `"${PASSWORD}"` })],
  ["with escaped slashes", PASSWORD.replaceAll("/", "\\/")],
  ["with the escapes of PHP", PASSWORD.replaceAll("é", "\\u00e9")],
  ["in base64", base64(PASSWORD)],
  ["in base64 for addresses", base64url(PASSWORD)],
  ["in base64 behind one sign", base64(`u:${PASSWORD}:end`)],
  ["in base64 behind two signs", base64(`ab:${PASSWORD}:end`)],
  ["in base64 behind three signs", base64(`abc${PASSWORD}`)],
];
/** Every way in which the password can be read in `text`. */
const readable = (text: string): boolean =>
  /7Qx2|Secret/u.test(text) ||
  (text.match(/[\w+/=-]{8,}/gu) ?? []).some((piece) =>
    [0, 1, 2, 3].some((from) =>
      /7Qx2|Secret/u.test(
        Buffer.from(piece.slice(from), "base64").toString("latin1")
      )
    )
  );
for (const [how, text] of WRITTEN) {
  test(`the value of a QADADDY_ variable does not stay in an answer: ${how}`, () => {
    assert.ok(readable(decodeURIComponent(text)) || readable(text));

    const left = leftOf({ message: text, list: [{ deep: text }] });

    assert.ok(!readable(left), left);
    assert.match(left, /redacted-QADADDY_PASSWORD/u);
  });
}

test("a value with the signs of HTML does not stay when an answer escapes them", () => {
  const env = { QADADDY_PASSWORD: `a<b>&"c'd` };
  for (const text of [
    "Wrong: a&lt;b&gt;&amp;&quot;c&#39;d",
    "Wrong: a&lt;b&gt;&amp;&#34;c&#x27;d",
  ]) {
    assert.equal(
      hiderWith(env).text(text),
      "Wrong: redacted-QADADDY_PASSWORD",
      text
    );
  }
});

test("a short value is replaced as a word of its own, also as a number, and not inside other words", () => {
  const env = { QADADDY_PIN: "4711", QADADDY_PASSWORD: "cat" };

  const left = parse(
    leftOf(
      { a: "pin 4711, cat.", b: "concatenate 47110", c: 4711, d: 47_110 },
      { env }
    )
  );

  assert.deepEqual(get(left, "b"), "concatenate 47110");
  assert.equal(get(left, "d"), 47_110);
  assert.doesNotMatch(String(get(left, "a")), /4711|cat/u);
  assert.equal(typeof get(left, "c"), "number");
  assert.notEqual(get(left, "c"), 4711);
});

test("a value too short to be looked for inside other base64 is found when it stands there alone", () => {
  const hider = hiderWith({ QADADDY_PIN: "4?71" });

  assert.equal(
    hider.text(`pin ${base64("4?71")}!`),
    "pin redacted-QADADDY_PIN!"
  );
  assert.equal(
    hider.text(`pin=${base64url("4?71")}`),
    "pin=redacted-QADADDY_PIN"
  );
});

test("a value is found in the base64 for addresses, where two signs are others", () => {
  const value = "ab?>~~cd";
  assert.notEqual(base64(value), base64url(value));

  assert.equal(
    hiderWith({ QADADDY_KEY: value }).text(`join with ${base64url(value)}!`),
    "join with redacted-QADADDY_KEY!"
  );
});

test("every variable whose name begins with QADADDY_ counts, and others do not", () => {
  const hider = hiderWith({
    QADADDY_EMAIL: "jane@example.com",
    QADADDY_ROOM_ID: "0190a7c4-1c33-7c7a-9c55-1d1f3e8a2b4c",
    QADADDY_EMPTY: "",
    LANG: "en_US.UTF-8",
  });

  assert.equal(
    hider.text(
      "jane@example.com in 0190a7c4-1c33-7c7a-9c55-1d1f3e8a2b4c, en_US.UTF-8"
    ),
    "redacted-QADADDY_EMAIL in redacted-QADADDY_ROOM_ID, en_US.UTF-8"
  );
});

test("the address that a run was given is not told, nor its host, nor a password in it", () => {
  const hider = hiderWith({
    BASE_URL: "https://me:marker-pw@intern.example.com:8443",
  });

  const left = hider.text(
    "See https://me:marker-pw@intern.example.com:8443/api and https://intern.example.com:8443/b, marker-pw at intern.example.com:8443"
  );

  assert.doesNotMatch(left, /intern\.example|marker-pw/u);
  assert.match(left, /^See \{BASE_URL\}\/api and /u);
});

// ---------- what was secret in the recording, and what comes new ----------

test("a secret of the recording does not stay in an answer of now, and is the same one in both", () => {
  const token = "rec0rded-T0ken-abcdef123456";
  const recorded = entryOf({ response: { data: { csrfToken: token } } });
  const now = entryOf({
    response: { error: `Unknown token ${token}`, at: base64(token) },
  });
  const hider = makeHider([recorded, now], {});

  const [before, after] = [recorded, now].map((entry) =>
    parse(hider.entry(entry).response.content.text ?? "")
  );

  const standIn = String(get(before, "data", "csrfToken"));
  assert.match(standIn, /^redacted-\d+-\w+$/u);
  assert.equal(get(after, "error"), `Unknown token ${standIn}`);
  assert.doesNotMatch(String(get(after, "at")), /^cmVj/u);
});

const NEW = "n3w-T0k3n-zyx987wvu654";
const PLACES: [
  where: string,
  response: unknown,
  headers?: Record<string, string>,
][] = [
  ["in a field with such a name", { access_token: NEW }],
  ["in a field with a plain name", { value: NEW }],
  ["in a list", { data: [{ items: [NEW] }] }],
  ["inside a longer text", { message: `Use ${NEW} from now on.` }],
  ["inside a link", { next: `http://localhost:3000/join/${NEW}/accept?x=1` }],
  ["in base64 alone", { blob: base64(NEW) }],
  [
    "in base64 with other data",
    { blob: base64(JSON.stringify({ token: NEW })) },
  ],
  ["as a field name", { sessions: { [NEW]: { open: true } } }],
  ["as the whole answer", NEW],
  ["in a plain text", `token: ${NEW}\nbye`],
  [
    "in a header, repeated under a plain name",
    { note: `it is ${NEW}` },
    { "X-Auth-Token": NEW },
  ],
];
for (const [where, response, headers = {}] of PLACES) {
  test(`a new token does not stay in an answer: ${where}`, () => {
    const left = leftOf(response, { headers });

    for (const form of [NEW, base64(NEW).slice(0, 20), "zyx987"]) {
      assert.ok(!left.includes(form), left);
    }
    assert.match(left, /redacted-\d+-/u);
  });
}

test("a short cookie and a password that only this run has are found again elsewhere in the answer", () => {
  const left = leftOf(
    { hint: "sid is a1b2c3", text: "now use Xy7-pass" },
    {
      headers: { "Set-Cookie": "sid=a1b2c3; Path=/", "X-Password": "Xy7-pass" },
    }
  );

  assert.doesNotMatch(left, /a1b2c3|Xy7-pass/u);
});

test("a stand-in says which kind of value it was, and the same value has the same one", () => {
  const token = jwt({ sub: "somebody", exp: 1_900_000_000 });
  const left = parse(
    leftOf({
      a: token,
      again: `Bearer ${token}`,
      hex: "9f8e7d6c5b4a39281706f5e4d3c2b1a0",
      apiKey: 1_234_567,
    })
  );

  assert.match(String(get(left, "a")), /^redacted-\d+-jwt$/u);
  assert.equal(get(left, "again"), `Bearer ${String(get(left, "a"))}`);
  assert.match(String(get(left, "hex")), /^redacted-\d+-hex$/u);
  assert.equal(typeof get(left, "apiKey"), "number");
  assert.notEqual(get(left, "apiKey"), 1_234_567);
});

test("a part of one variable that is another variable has the name of that one", () => {
  const hider = hiderWith({
    QADADDY_AUTHORIZATION: "Bearer dev-token-1",
    QADADDY_TOKEN: "dev-token-1",
  });

  assert.equal(
    hider.text("no dev-token-1 here"),
    "no redacted-QADADDY_TOKEN here"
  );
});

test("two tokens that begin with the same signs have two stand-ins", () => {
  const [mine, other] = ["somebody", "another"].map((sub) =>
    jwt({ sub, exp: 1_900_000_000 })
  );
  const hider = hiderWith({ QADADDY_AUTHORIZATION: `Bearer ${mine}` });

  assert.match(
    hider.text(`${mine} is not ${other}`),
    /^redacted-QADADDY_AUTHORIZATION is not redacted-\d+-jwt$/u
  );
});

/** JSON with a session in it, as a text in JSON so many times. */
const wrapped = (times: number): string => {
  let text = JSON.stringify({ session: { id: "Xk7pQ2" } });
  for (let time = 0; time < times; time += 1) {
    text = JSON.stringify({ log: text });
  }
  return text;
};

test("JSON in JSON is read some levels deep, and one that never ends is no reason to stop", () => {
  assert.doesNotMatch(leftOf({ a: wrapped(3), b: "is Xk7pQ2" }), /Xk7pQ2/u);
  assert.match(leftOf({ a: wrapped(9), b: "is open" }), /is open/u);
});

// ---------- what has to stay ----------

test("what is needed to find the fault stays: words, ids, times, numbers and the names of fields", () => {
  const plain = {
    error: "Room not found: 0190a7c4-1c33-7c7a-9c55-1d1f3e8a2b4c",
    status: "active",
    createdAt: "2026-12-19T18:14:01.123Z",
    addressLine1Extra: "Main Street 5",
    sha256Checksum: null,
    count: 42,
    total: 1_250_000,
    isOpen: true,
    version: "2.14.0",
    path: "/api/rooms/0190a7c4-1c33-7c7a-9c55-1d1f3e8a2b4c/assets",
    kind: "MEETING_ROOM_LARGE",
  };

  assert.deepEqual(parse(leftOf(plain)), plain);
});

test("an ordinary word under a secret name is replaced there, and nowhere else", () => {
  const left = parse(
    leftOf({ tokenType: "Bearer", text: "Bearer of good news", key: "name" })
  );

  assert.match(String(get(left, "tokenType")), /^redacted-/u);
  assert.equal(get(left, "text"), "Bearer of good news");
});

// A password such as "status" must not be told by a gap in a text that everybody knows.
test("a password that is an ordinary word leaves no gap in the code and in the names of fields", () => {
  const entry = entryOf({ response: { status: "wrong status" } });
  const hider = makeHider([entry], { QADADDY_PASSWORD: "status" });

  assert.equal(
    hider.entry(entry).response.content.text,
    '{"status":"wrong redacted-QADADDY_PASSWORD"}'
  );
  const code = 'expect(response.status(), "the status").toBe(200);';
  assert.equal(hider.code(code), code);
});

test("in code the names of the variables stay", () => {
  const entry = entryOf({
    method: "POST",
    url: "http://localhost:3000/api/rooms/k3y9x8w7v6u5t4/assets",
    body: { ref: "r4nd0m-abc123def456" },
  });
  const hider = makeHider([entry], ENV);

  const code = hider.code(
    `const createSession12 = await request.post(\`\${BASE_URL}/api/rooms/k3y9x8w7v6u5t4/\${createSession12.data.sessionId}\`, { data: { ref: "r4nd0m-abc123def456", sha256Checksum: "string" } });`
  );

  assert.match(
    code,
    /^const createSession12 = await request\.post\(`\$\{BASE_URL\}\/api\/rooms\/redacted-\d+-text\/\$\{createSession12\.data\.sessionId\}`, \{ data: \{ ref: "redacted-\d+-text", sha256Checksum: "string" \} \}\);$/u
  );
});

// Values that look like what a template inserts, or that hold the sign that ends a text.
const ODD_VALUES = [
  `marker-\${Secret}-7Qx2`,
  `\${markerSecret7Qx2}`,
  "marker-`Secret`-7Qx2",
  "marker-//Secret-\"7Q'x2",
];

for (const value of ODD_VALUES) {
  const inTemplate = value.replaceAll(/[\\`]|\$\{/gu, "\\$&");
  const places: [where: string, before: string, after: string][] = [
    ["a text", "data: { note: ", ", size: 2 }"],
    ["the name of a field", "data: { ", ": 2 }"],
    ["a name inside a template", `\`\${BASE_URL}/\${made.data[`, "]}/end`"],
  ];
  for (const [where, before, after] of places) {
    test(`in code the value ${value} does not stay as ${where}`, () => {
      const code = hiderWith({ QADADDY_KEY: value }).code(
        `${before}${JSON.stringify(value)}${after}`
      );

      assert.equal(code, `${before}"redacted-QADADDY_KEY"${after}`);
    });
  }

  test(`in code the value ${value} does not stay in a template or a comment`, () => {
    const hider = hiderWith({ QADADDY_KEY: value });

    assert.equal(
      hider.code(
        `get(\`\${BASE_URL}/${inTemplate}/\${made.id}\`); // ${value}`
      ),
      `get(\`\${BASE_URL}/redacted-QADADDY_KEY/\${made.id}\`); // redacted-QADADDY_KEY`
    );
  });
}

const BARE: [where: string, secret: string, code: string][] = [
  ["a number", "739261", "data: { passcode: 739261, size: 12 }"],
  ["a number in a list", "739261", "data: [1, 739261, -2]"],
  ["a number with a point", "7392.61", "data: { limit: 7392.61 }"],
  ["the bare name of a field", "mrkPass7Qx2", "data: { mrkPass7Qx2: 1 }"],
  ["a field that is read", "mrkPass7Qx2", "String(made3.data.mrkPass7Qx2)"],
  [
    "a field that a template reads",
    "mrkPass7Qx2",
    `\`\${BASE_URL}/\${made3.data.mrkPass7Qx2}/end\``,
  ],
];

for (const [where, secret, code] of BARE) {
  test(`in code a secret does not stay as ${where}`, () => {
    assert.equal(
      hiderWith({ QADADDY_KEY: secret }).code(code),
      code.replace(secret, "redacted-QADADDY_KEY")
    );
  });
}

test("a number that only the recording shows as a secret does not stay in code", () => {
  const entry = entryOf({
    method: "POST",
    body: { password: 739_261, size: 12 },
  });

  assert.match(
    makeHider([entry], {}).code("data: { password: 739261, size: 12 }"),
    /^data: \{ password: redacted-\d+-digits, size: 12 \}$/u
  );
});

test("in code the status that is checked stays, also when it is somebody's secret", () => {
  const hider = hiderWith({ QADADDY_PIN: "201" });

  assert.equal(
    hider.code(
      "  data: { pin: 201 },\n  expect(response.status(), await refusal(response)).toBe(201);\n  expect(body);"
    ),
    "  data: { pin: redacted-QADADDY_PIN },\n  expect(response.status(), await refusal(response)).toBe(201);\n  expect(body);"
  );
});

test("the recorded request is cleaned too: its headers, its address and its body", () => {
  const entry = entryOf({
    method: "POST",
    url: `http://localhost:3000/api/rooms?api_key=${NEW}`,
    headers: { Authorization: `Bearer ${NEW}`, Cookie: "sid=a1b2c3d4" },
    body: { password: "open-Sesame-1", name: "Lobby" },
  });

  const { request } = makeHider([entry], {}).entry(entry);

  const all = JSON.stringify(request);
  assert.doesNotMatch(all, /zyx987|a1b2c3d4|open-Sesame/u);
  assert.match(all, /Lobby/u);
  assert.match(all, /Bearer redacted-\d+-text/u);
});

test("thousands of tokens in one answer are all replaced", () => {
  const items = Array.from({ length: 3000 }, (_, index) => ({
    token: `t0k-${index}-${(index * 7919).toString(36).padStart(8, "x9")}`,
  }));

  const left = leftOf(items);

  assert.doesNotMatch(left, /t0k-/u);
});
