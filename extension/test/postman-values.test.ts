// What arrives at the server: recorded text as it was recorded, and each value of this run written so that it fits its place.
// Each test runs the collection on the stand-ins for both tools.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry } from "../lib/types.ts";
import { get, harEntry, parse, recordOf } from "./helpers.ts";
import { collectionOf, pathOf, ran } from "./postman-shared.ts";
import { TOOLS } from "./postman-stand-in.ts";
import type { PostmanCall, Tool } from "./postman-stand-in.ts";
import { API, FORM, MULTIPART, multipart, post } from "./redact-shared.ts";
import { call } from "./unique-shared.ts";

const ROOM = "room-4f9a2c7e11";
const NUMBER = 4_711_234_567;
const made = (response: unknown): Entry =>
  call(1, "POST", "/rooms", { body: {}, status: 201, response });

/** The last call of a chain of two, when the first one answers with `answer` in place of the recorded one. */
const second = async (
  tool: Tool,
  recorded: unknown,
  next: Entry,
  answer: unknown
): Promise<PostmanCall> => {
  const { text } = collectionOf([made(recorded), next]);
  const { sent, failures } = await ran(text, tool, [
    { status: 201, body: answer },
    { status: 200, body: {} },
  ]);
  assert.deepEqual(failures, []);
  const last = sent.at(1);
  assert.ok(last);
  return last;
};
/** The only call of a chain of one. */
const only = async (
  tool: Tool,
  entry: Entry,
  set: Record<string, string> = {}
): Promise<PostmanCall> => {
  const { text } = collectionOf([entry]);
  const { sent, failures } = await ran(
    text,
    tool,
    [{ status: 200, body: {} }],
    {
      set,
    }
  );
  assert.deepEqual(failures, []);
  const [first] = sent;
  assert.ok(first);
  return first;
};

for (const tool of TOOLS) {
  // ---------- an id of this run ----------

  test(`${tool}: an id goes into a path, a query and a header of later requests`, async () => {
    const one = { id: ROOM };
    const other = { id: "room-new-1" };
    const inPath = await second(
      tool,
      one,
      call(2, "GET", `/rooms/${ROOM}/assets`),
      other
    );
    const inQuery = await second(
      tool,
      one,
      call(2, "GET", `/assets?room=${ROOM}&size=4`),
      { id: "a b&c=+/ü" }
    );
    const inHeader = await second(
      tool,
      one,
      call(2, "GET", "/assets", { headers: { "X-Room": ROOM } }),
      other
    );

    assert.equal(pathOf(inPath), "/rooms/room-new-1/assets");
    assert.equal(
      pathOf(inQuery),
      "/assets?room=a%20b%26c%3D%2B%2F%C3%BC&size=4"
    );
    assert.equal(inHeader.headers["X-Room"], "room-new-1");
  });

  test(`${tool}: an id goes into a JSON body, as a text with its signs escaped and as a number`, async () => {
    const odd = 'a"b\\c\u2028 ü';
    const asText = await second(
      tool,
      { id: ROOM },
      call(2, "POST", "/assets", { body: { room: { id: ROOM }, n: 1 } }),
      { id: odd }
    );
    const asNumber = await second(
      tool,
      { id: NUMBER },
      call(2, "POST", "/assets", { body: { room: NUMBER, list: [NUMBER] } }),
      { id: 99 }
    );
    const asBoth = await second(
      tool,
      { id: String(NUMBER) },
      call(2, "POST", "/assets", { body: { room: NUMBER } }),
      { id: "99" }
    );

    assert.deepEqual(parse(asText.body ?? ""), { room: { id: odd }, n: 1 });
    assert.equal(asNumber.body, '{"room":99,"list":[99]}');
    assert.equal(asBoth.body, '{"room":99}');
  });

  test(`${tool}: an id goes into a form percent-encoded, and into a multipart body as it is`, async () => {
    const other = "x&y=1 +";
    const form = await second(
      tool,
      { id: ROOM },
      call(2, "POST", "/assets", { body: `a=1+2&room=${ROOM}`, type: FORM }),
      { id: other }
    );
    const parts = await second(
      tool,
      { id: ROOM },
      call(2, "POST", "/assets", {
        body: multipart([
          ['name="room"', ROOM],
          ['name="file"; filename="a.txt"', "line 1\nline 2"],
        ]),
        type: MULTIPART,
      }),
      { id: other }
    );

    assert.equal(form.body, "a=1+2&room=x%26y%3D1%20%2B");
    assert.equal(
      parts.body,
      multipart([
        ['name="room"', other],
        ['name="file"; filename="a.txt"', "line 1\nline 2"],
      ])
    );
  });

  test(`${tool}: an id inside a longer text stays as it was recorded, as in the scripts`, async () => {
    const { body } = await second(
      tool,
      { id: ROOM },
      call(2, "POST", "/log", { body: { text: `made ${ROOM} today` } }),
      { id: "room-new-1" }
    );

    assert.equal(body, `{"text":"made ${ROOM} today"}`);
  });

  test(`${tool}: one id that three requests use is the new one in each of them`, async () => {
    const { text } = collectionOf([
      made({ id: ROOM }),
      call(2, "GET", `/rooms/${ROOM}`),
      call(3, "PUT", `/rooms/${ROOM}`, { body: { id: ROOM } }),
      call(4, "GET", `/rooms?after=${ROOM}`),
    ]);

    const { sent } = await ran(text, tool, [
      { status: 201, body: { id: "room-new-1" } },
      ...[1, 2, 3].map(() => ({ status: 200, body: {} })),
    ]);

    assert.equal(sent.length, 4);
    assert.doesNotMatch(JSON.stringify(sent), new RegExp(ROOM, "u"));
    assert.equal(JSON.stringify(sent).split("room-new-1").length - 1, 4);
  });

  test(`${tool}: a token of an answer goes behind its scheme word`, async () => {
    const { headers } = await second(
      tool,
      { token: "marker-token-123456" },
      call(2, "GET", "/me", {
        headers: { Authorization: "Bearer marker-token-123456" },
      }),
      { token: "marker-token-new" }
    );

    assert.equal(headers.Authorization, "Bearer marker-token-new");
  });

  // ---------- a secret that the person gives ----------

  test(`${tool}: a secret is sent in a query, a header, a JSON body, a form and a path-like place with all its signs`, async () => {
    const secret = `p"w\\1&x=%+ ü`;
    const query = await only(
      tool,
      harEntry({ url: `${API}/a?api_key=marker-key-1` }),
      { QADADDY_API_KEY: secret }
    );
    const header = await only(
      tool,
      harEntry({ url: `${API}/a`, headers: { "X-Api-Key": "marker-key-1" } }),
      { QADADDY_X_API_KEY: secret }
    );
    const json = await only(tool, post("/a", { password: "marker-1" }), {
      QADADDY_PASSWORD: secret,
    });
    const form = await only(
      tool,
      post("/a", "user=x&password=marker-1", { type: FORM }),
      { QADADDY_PASSWORD: secret }
    );

    assert.equal(pathOf(query), `/a?api_key=${encodeURIComponent(secret)}`);
    assert.equal(header.headers["X-Api-Key"], secret);
    assert.deepEqual(parse(json.body ?? ""), { password: secret });
    assert.equal(form.body, `user=x&password=${encodeURIComponent(secret)}`);
  });

  // ---------- recorded text ----------

  test(`${tool}: {{name}} and {{$guid}} in a recorded text arrive as they were recorded, also when a variable has that name`, async () => {
    const odd = "{{name}} {{$guid}} {{{x}}} {{ a b }} {{?ask}} {{}} {";
    const set = { name: "WRONG", x: "WRONG", " a b ": "WRONG" };
    const path = encodeURIComponent(odd);

    const json = await only(tool, post("/a", { [odd]: odd, b: [odd] }), set);
    const text = await only(tool, post("/a", odd, { type: "text/plain" }), set);
    const parts = await only(
      tool,
      post("/a", multipart([['name="a"', odd]]), { type: MULTIPART }),
      set
    );
    const url = await only(
      tool,
      harEntry({ url: `${API}/${path}?q=${path}` }),
      set
    );
    const header = await only(
      tool,
      harEntry({ url: `${API}/a`, headers: { "X-Note": odd } }),
      set
    );

    assert.deepEqual(parse(json.body ?? ""), { [odd]: odd, b: [odd] });
    assert.equal(text.body, odd);
    assert.equal(parts.body, multipart([['name="a"', odd]]));
    assert.equal(pathOf(url), `/${path}?q=${path}`);
    assert.equal(header.headers["X-Note"], odd);
  });

  test(`${tool}: a brace in front of a value of this run stays in front of it`, async () => {
    const { body, headers } = await second(
      tool,
      { id: ROOM },
      call(2, "POST", "/a", {
        body: multipart([
          ['name="note"', "{"],
          ['name="room"', ROOM],
        ]),
        type: MULTIPART,
      }),
      { id: "room-new-1" }
    );

    assert.equal(
      body,
      multipart([
        ['name="note"', "{"],
        ['name="room"', "room-new-1"],
      ])
    );
    assert.equal(headers["Content-Type"], MULTIPART);
  });

  test(`${tool}: quotes, backslashes, line ends, U+2028 and __proto__ arrive as they were recorded`, async () => {
    const odd = `'"\\ \r\n\t\u2028\u2029 </script> \${x} \` \u0000 \uD800`;
    const body = `{"__proto__":{"a":1},${JSON.stringify(odd)}:${JSON.stringify(odd)},"constructor":null,"n":1.5e300}`;

    const json = await only(tool, post("/a", body));
    const text = await only(tool, post("/a", odd, { type: "text/plain" }));

    assert.deepEqual(
      Object.entries(recordOf(parse(json.body ?? ""), "the body")),
      Object.entries(recordOf(parse(body), "the body"))
    );
    assert.equal(text.body, odd);
  });

  test(`${tool}: the name of a GraphQL operation ends no string in a script and starts no code`, async () => {
    const operationName = `x"); throw new Error("from the recording"); ("\\\u2028\` \${y} </script> {{$guid}}`;

    const { text } = collectionOf([
      post("/graphql", { operationName, query: "{a}" }),
    ]);
    const { sent, failures } = await ran(text, tool, [
      { status: 200, body: {} },
    ]);

    assert.deepEqual(failures, []);
    assert.equal(sent.length, 1);
    assert.deepEqual(parse(sent[0]?.body ?? ""), {
      operationName,
      query: "{a}",
    });
  });
}

test("a recorded text that names a variable of the collection or the environment of the computer is left out by name, and never filled in", () => {
  for (const name of [
    "QADADDY_PASSWORD",
    "BASE_URL",
    "login1_id",
    "process.env.HOME",
    "{process",
  ]) {
    const { items, notes } = collectionOf([
      call(1, "POST", "/login", {
        body: { password: "marker-password" },
        response: { id: ROOM },
      }),
      call(2, "GET", `/me/${ROOM}`),
      call(3, "POST", "/log", { body: `a {{${name}}}`, type: "text/plain" }),
    ]);

    assert.equal(items.length, 2, name);
    assert.ok(
      notes.some((note) =>
        /^3\. Left out: POST \/log \(.*variable/u.test(note)
      ),
      name
    );
  }
});

test("a method or the name of a header in double braces is left out by name, because it would be filled in", () => {
  const { items, notes } = collectionOf([
    harEntry({
      url: `${API}/named`,
      headers: { "X-{{QADADDY_PASSWORD}}": "1" },
    }),
    harEntry({ url: `${API}/method`, method: "{{$guid}}", second: 1 }),
    harEntry({ url: `${API}/last`, second: 2 }),
  ]);

  assert.equal(items.length, 1);
  assert.equal(
    notes.filter((note) => note.includes("has double braces")).length,
    2
  );
});

test("a body that says it is JSON and is not is left out by name, because Bruno would change it", () => {
  const { items, notes } = collectionOf([
    post("/a", { a: 1 }),
    post("/b", '{"a":1}\n{"b":2}'),
  ]);

  assert.equal(items.length, 1);
  assert.ok(
    notes.some((note) => /^2\. Left out: POST \/b \(.*Bruno/u.test(note))
  );
});

test("a JSON body in the file can be read: only a brace that would begin a variable is escaped", () => {
  const { items } = collectionOf([
    post("/a", { query: "query A { a }", x: { y: {} }, t: "{{x}}" }),
  ]);

  assert.equal(
    get(items[0], "request", "body", "raw"),
    String.raw`{"query":"query A { a }","x":{"y":{}},"t":"\u007b{x}}"}`
  );
});
