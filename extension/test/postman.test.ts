// The collection for Postman and Bruno as a file: which requests are in it, in which order, with which names and variables.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateTypeScript } from "../lib/codegen.ts";
import { chainOf, fromHar, postmanOf, toHar } from "../lib/recording.ts";
import {
  get,
  harEntry,
  listOf,
  loadActionEntries,
  loadApiKeyEntries,
  loadCsrfEntries,
  loadShareEntries,
} from "./helpers.ts";
import {
  collectionOf,
  namesIn,
  rawIn,
  scriptIn,
  variablesIn,
} from "./postman-shared.ts";
import { API, post, recordingOf } from "./redact-shared.ts";
import { UUID, call } from "./unique-shared.ts";

const ROOM = "room-4f9a2c7e11";
const CHAIN = [
  call(1, "POST", "/rooms", {
    body: { name: "Board room" },
    status: 201,
    response: { data: { id: ROOM } },
  }),
  call(2, "POST", `/rooms/${ROOM}/assets`, {
    body: { name: "Clock" },
    status: 201,
    response: {},
  }),
];

test("the file is a Postman collection v2.1 with one request for each call, in the recorded order", () => {
  const { file, items, count } = collectionOf(CHAIN);

  assert.equal(
    get(file, "info", "schema"),
    "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
  );
  assert.deepEqual(namesIn(items), [
    "1. POST /rooms",
    "2. POST /rooms/{rooms1.data.id}/assets",
  ]);
  assert.equal(count, 2);
  assert.deepEqual(
    items.map((item) => get(item, "request", "method")),
    ["POST", "POST"]
  );
});

test("the id of an answer is a variable that the next request has in its address", () => {
  const { file, items } = collectionOf(CHAIN);

  assert.equal(
    get(items[1], "request", "url"),
    "{{BASE_URL}}/rooms/{{rooms1_data_id}}/assets"
  );
  assert.deepEqual(variablesIn(file), {
    BASE_URL: API,
    rooms1_data_id: "",
    qadaddy_open: "",
  });
});

test("the recorded demo chains have the same calls as the TypeScript script, and their clean-up and choices", () => {
  for (const entries of [
    loadCsrfEntries(),
    loadShareEntries(),
    loadApiKeyEntries(),
  ]) {
    const { steps, activeLinks } = chainOf(recordingOf(entries));
    const script = generateTypeScript(steps, activeLinks);

    const { items } = collectionOf(entries);

    assert.deepEqual(
      items.map((item) => get(item, "request", "method")),
      [...script.matchAll(/await call\("(?<method>\w+)"/gu)].map(
        ({ groups }) => groups?.method
      )
    );
  }
});

test("a kept origin, an unticked link and the calls of other origins are as in the script", () => {
  const entries = [
    ...CHAIN,
    harEntry({ url: "https://other.test/x", second: 3 }),
  ];

  const { file, items } = collectionOf(entries, {
    origins: [API],
    untickedLinks: ["1:path:2"],
  });

  assert.equal(
    get(items[1], "request", "url"),
    `{{BASE_URL}}/rooms/${ROOM}/assets`
  );
  assert.equal(items.length, 2);
  assert.deepEqual(variablesIn(file), { BASE_URL: API, qadaddy_open: "" });
});

test("two ids with one name are two variables, and a path that gives one name twice too", () => {
  const second = "room-8b1d3e5f77";
  const third = "room-2c4e6a8b99";
  const { file } = collectionOf([
    call(1, "POST", "/rooms", {
      body: {},
      response: { data: { id: ROOM, "data.id": third } },
    }),
    call(2, "POST", "/rooms", {
      body: {},
      response: { data: { id: second }, "data id": third },
    }),
    call(3, "GET", `/pairs/${ROOM}/${second}/${third}`),
    call(4, "GET", "/odd", {
      response: { "a-b": "odd-11aa22bb33", a: { b: "odd-44cc55dd66" } },
    }),
    call(5, "GET", "/odd/odd-11aa22bb33/odd-44cc55dd66"),
  ]);

  assert.deepEqual(
    Object.keys(variablesIn(file)).filter((name) =>
      /^(?:rooms|odd)/u.test(name)
    ),
    [
      "rooms1_data_id",
      "rooms1_data_data_id",
      "rooms2_data_id",
      "odd4_a_b",
      "odd4_a_b_2",
    ]
  );
});

test("a name of a field can hold any sign, and the name of its variable only letters, digits and _", () => {
  const { file, items } = collectionOf([
    call(1, "POST", "/rooms", {
      body: {},
      response: { 'a"\u2028}} </script>': { __proto__x: ROOM } },
    }),
    call(2, "GET", `/rooms/${ROOM}`),
  ]);

  for (const name of Object.keys(variablesIn(file))) {
    assert.match(name, /^\w+$/u);
  }
  const script = scriptIn(items[0], "test");
  assert.doesNotMatch(script, /\u2028|<\/script>/u);
  assert.match(script, /\\u2028/u);
});

test("a server that is called second has an address of its own, and Origin follows the page", () => {
  const { file, items } = collectionOf([
    harEntry({
      url: `${API}/a`,
      headers: { Origin: "https://page.test" },
      second: 1,
    }),
    harEntry({ url: "https://files.test/b", second: 2 }),
  ]);

  assert.equal(get(items[1], "request", "url"), "{{BASE_URL_2}}/b");
  assert.deepEqual(get(items[0], "request", "header"), [
    { key: "Origin", value: "{{BASE_URL_3}}" },
  ]);
  assert.equal(variablesIn(file).BASE_URL_3, "https://page.test");
});

test("a GraphQL call is named by its operation, and its body is JSON as it was recorded", () => {
  const body = {
    operationName: "Room",
    query: "query Room($id: ID!) { room(id: $id) { name } }",
    variables: { id: UUID },
  };
  const { items } = collectionOf([
    call(1, "GET", "/rooms", { response: { id: UUID } }),
    call(2, "POST", "/graphql", { body }),
  ]);

  assert.deepEqual(namesIn(items)[1], "2. POST /graphql Room");
  assert.equal(
    rawIn(items[1]),
    JSON.stringify(body).replace(UUID, "{{json_of_rooms1_id}}")
  );
});

test("a body is JSON for the tools only when it is JSON, and a form or a file is text", () => {
  const multipart =
    '--X\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nline\r\n--X--\r\n';
  const { items } = collectionOf([
    post("/a", { a: 1 }),
    post("/b", "a=1&b=2", { type: "application/x-www-form-urlencoded" }),
    post("/c", multipart, { type: "multipart/form-data; boundary=X" }),
    harEntry({ url: `${API}/d` }),
  ]);

  assert.deepEqual(
    items
      .slice(0, 3)
      .map((item) => [
        get(item, "request", "body", "options", "raw", "language"),
        rawIn(item),
      ]),
    [
      ["json", '{"a":1}'],
      ["text", "a=1&b=2"],
      ["text", multipart],
    ]
  );
  assert.equal(get(items[3], "request", "body"), undefined);
});

test("a call that a script cannot send is left out, and named in the file and in the notes", () => {
  const { file, items, notes } = collectionOf(loadActionEntries());

  const line = notes.find((note) => /Left out: POST/u.test(note)) ?? "";
  assert.match(line, /^\d+\. Left out: POST .*Server Action/u);
  assert.ok(String(get(file, "info", "description")).includes(line));
  assert.equal(
    namesIn(items).some((name) => name.startsWith(line.split(" ")[0] ?? "?")),
    false
  );
});

test("a header that cannot be sent again is named in the notes and at its request", () => {
  const { items, notes } = collectionOf([
    harEntry({ url: `${API}/a`, headers: { "If-Match": '"v1"' } }),
  ]);

  const said = "The header If-Match is not sent";
  assert.ok(notes.some((note) => note.startsWith(`Step 1: ${said}`)));
  assert.ok(String(get(items[0], "request", "description")).startsWith(said));
});

test("the notes of a file that an older version cleaned name the variables that need a value before a run", () => {
  const { notes, file } = collectionOf(
    [post("/login", { email: "a@b.test", password: "marker-password" })],
    { isCleaned: true }
  );

  const said = "Give QADADDY_PASSWORD a value before a run.";
  assert.ok(notes.includes(said));
  assert.ok(String(get(file, "info", "description")).includes(said));
});

test("the same recording gives the same file, byte for byte, also after it was saved; saved without its secrets, the same requests", () => {
  for (const entries of [loadCsrfEntries(), loadShareEntries()]) {
    const recording = recordingOf(entries);
    const saved = fromHar(
      toHar(recording, { version: "0.1.0", redact: false }).text
    );
    const cleaned = fromHar(toHar(recording, { version: "0.1.0" }).text);

    assert.ok(postmanOf(recording).count > 3);
    assert.equal(postmanOf(recording).text, postmanOf(recording).text);
    assert.equal(postmanOf(saved).text, postmanOf(recording).text);
    assert.equal(postmanOf(cleaned).count, postmanOf(recording).count);
  }
});

test("a recording without a call, and one whose calls are all left out, give no file and say why", () => {
  assert.throws(
    () => collectionOf([]),
    /There are no requests to replay in this recording\./u
  );
  const action = harEntry({
    method: "POST",
    url: `${API}/page`,
    headers: { "Next-Action": "abc" },
    body: "[]",
  });
  assert.throws(
    () => collectionOf([action]),
    /There are no requests to replay.*\n?.*Left out: POST \/page/su
  );
});

test("a chain that needs a value which only a left-out call returned gives no file, and names the call", () => {
  const entries = [
    harEntry({
      method: "POST",
      url: `${API}/page`,
      headers: { "Next-Action": "abc" },
      body: "[]",
      response: `0:{"id":"${ROOM}"}`,
      mimeType: "text/x-component",
      second: 1,
    }),
    call(2, "GET", `/rooms/${ROOM}`),
  ];

  assert.throws(
    () => collectionOf(entries),
    /Step 2 .*left out.*Remove step/su
  );
});

test("a call without an answer is in the collection, and a HAR of the Network tab gives one too", () => {
  const unanswered = call(1, "GET", "/live", { status: 0, text: undefined });
  const text = JSON.stringify({
    log: { version: "1.2", entries: [unanswered, ...CHAIN] },
  });

  const { count } = postmanOf(fromHar(text));

  assert.equal(count, 3);
});

test("a long name is cut, so that a tool that makes files of the names can write them", () => {
  const { items } = collectionOf([
    call(1, "GET", `/${"a".repeat(400)}`),
    call(2, "POST", "/g", {
      body: { operationName: "x\n\u2028y".repeat(100), query: "{a}" },
    }),
  ]);

  for (const name of namesIn(items)) {
    assert.ok(name.length <= 120, name);
    assert.doesNotMatch(name, /[\n\u2028]/u);
  }
});

test("each request keeps its address as it is, follows no redirect, and uses the cookies of the tool only for a site that set some", () => {
  const { items } = collectionOf([
    call(1, "POST", "/login", {
      body: { password: "marker-password" },
      responseHeaders: { "Set-Cookie": "sid=marker-cookie; Path=/" },
    }),
    harEntry({ url: "https://files.test/b", second: 2 }),
  ]);

  const common = { followRedirects: false, disableUrlEncoding: true };
  assert.deepEqual(
    items.map((item) => get(item, "protocolProfileBehavior")),
    [common, { ...common, disableCookies: true }]
  );
});

const login = (port: number, second: number) =>
  harEntry({
    url: `http://localhost:${port}/login`,
    responseHeaders: { "Set-Cookie": "sid=marker-cookie; Path=/" },
    second,
  });
test("two addresses on one host are named, because both tools mix their cookies", () => {
  const { notes } = collectionOf([login(3000, 1), login(4000, 2)]);

  assert.ok(
    notes.some((note) =>
      /BASE_URL and BASE_URL_2 are on one host.*cookies/u.test(note)
    )
  );
  assert.equal(collectionOf([login(3000, 1)]).notes.length, 0);
});

test("the scripts of the requests hold no template that a tool would fill in", () => {
  const { items } = collectionOf(loadShareEntries());

  assert.ok(items.length > 3);
  for (const item of items) {
    for (const event of listOf(get(item, "event"), "the scripts")) {
      const lines = listOf(get(event, "script", "exec"), "the lines");
      assert.doesNotMatch(lines.join("\n"), /\{\{\w/u);
    }
  }
});
