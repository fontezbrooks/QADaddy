// The description of an API that is written from recordings: its paths, what each call sends and answers, and what is left out.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry } from "../lib/types.ts";
import {
  get,
  harEntry,
  loadCsrfEntries,
  loadDemoEntries,
  recordOf,
} from "./helpers.ts";
import {
  draft,
  draftOf,
  inCall,
  inOrder,
  parametersOf,
  pathsIn,
  read,
} from "./openapi-shared.ts";
import { API, FORM, MULTIPART, multipart, post } from "./redact-shared.ts";

const UUID = "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69";
const STRING = { type: "string" };
const JSON_TYPE = "application/json";

const keysOf = (value: unknown): string[] =>
  Object.keys(recordOf(value, "an object"));
const answerIn = (
  file: unknown,
  method: string,
  path: string,
  status: number,
  type = JSON_TYPE
): unknown =>
  inCall(file, method, path, "responses", String(status), "content", type);

// ---------- the file ----------

test("it is OpenAPI 3.1, says that it is a draft, and has the address that was recorded", () => {
  const { file, text, count } = draft(read("/rooms"));

  assert.match(String(get(file, "openapi")), /^3\.1\.\d+$/u);
  assert.match(String(get(file, "info", "description")), /draft/iu);
  assert.deepEqual(get(file, "servers"), [{ url: API }]);
  assert.equal(count, 1);
  assert.ok(text.endsWith("}\n"));
});

test("a recording without calls gives no operation", () => {
  assert.equal(draft().count, 0);
  assert.equal(draftOf([]).count, 0);
});

// ---------- paths ----------

test("the calls to one path with other ids are one operation, and a fixed word beside them is another one", () => {
  const { file, count } = draft(
    read("/rooms/42"),
    read(`/rooms/${UUID}`),
    read("/rooms/new"),
    read("/rooms/42", { method: "DELETE", status: 204, text: "" })
  );

  assert.deepEqual(pathsIn(file), ["/rooms/new", "/rooms/{roomId}"]);
  assert.deepEqual(parametersOf(file, "get", "/rooms/{roomId}"), [
    "path roomId",
  ]);
  assert.equal(count, 3);
});

test("a part in doubt is told by its place and not by its value", () => {
  const { notes, text } = draft(read("/users/marker-anna/rooms"));

  assert.deepEqual(notes, [
    "/users/{userId}: part 2 of this path can also be a fixed word. It is a parameter, to be safe.",
  ]);
  assert.ok(!text.includes("marker"));
});

test("a user name that an answer gave is a parameter, though it is an ordinary word", () => {
  const { file, notes } = draft(
    read("/search", { response: [{ username: "grace" }] }),
    read("/users/grace", { method: "DELETE", status: 204, text: "" })
  );

  assert.deepEqual(pathsIn(file), ["/search", "/users/{userId}"]);
  assert.deepEqual(notes, []);
});

test("a name that is also the key of an answer is no fixed word when a noun stands before it", () => {
  const { file } = draft(
    read("/stats", { response: { anna: 3, bob: 1 } }),
    read("/users/anna", { method: "DELETE", status: 204, text: "" })
  );

  assert.deepEqual(pathsIn(file), ["/stats", "/users/{userId}"]);
});

test("two collections with unusual names stay two paths when their answers are lists", () => {
  const { file } = draft(
    read("/api/doctors", { response: { data: { list: [] } } }),
    read("/api/flights", { response: [] })
  );

  assert.deepEqual(pathsIn(file), ["/api/doctors", "/api/flights"]);
});

// ---------- the query and the headers ----------

test("a parameter of the query is required only when each call had it, and one that is there twice is a list", () => {
  const { file } = draft(
    read("/rooms?page=1&tag=a&tag=b"),
    read("/rooms?page=2&size=10")
  );

  assert.deepEqual(inCall(file, "get", "/rooms", "parameters"), [
    { name: "page", in: "query", required: true, schema: STRING },
    { name: "size", in: "query", required: false, schema: STRING },
    {
      name: "tag",
      in: "query",
      required: false,
      schema: { type: "array", items: STRING },
    },
  ]);
});

test("a name in the query that is a value is left out and told by the place", () => {
  const { file, notes, text } = draft(
    read("/rooms?filter[name]=a&1799999999999=&marker%40example.com=1")
  );

  assert.deepEqual(parametersOf(file, "get", "/rooms"), ["query filter[name]"]);
  assert.deepEqual(notes, [
    "GET /rooms: a name in its query is an id or another value, so it is not in the file.",
  ]);
  assert.ok(!text.includes("marker"));
});

test("a header that the page adds is a parameter, and what the browser adds or the body says is none", () => {
  const { file } = draft(
    read("/rooms", {
      headers: {
        "x-client-version": "marker",
        "User-Agent": "marker",
        Accept: "*/*",
        Referer: "marker",
        "If-None-Match": "marker",
      },
    }),
    read("/rooms", {
      headers: { "X-Client-Version": "marker", "X-Tenant": "m" },
    })
  );

  assert.deepEqual(parametersOf(file, "get", "/rooms"), [
    "header X-Client-Version",
    "header X-Tenant?",
  ]);
});

// ---------- bodies ----------

test("a JSON body is told with its fields, and it is required only when each call had one", () => {
  const body = { name: "marker", seats: 4 };
  const { file } = draft(post("/rooms", body), post("/rooms", { name: null }));
  const optional = draft(
    post("/rooms", body),
    read("/rooms", { method: "POST" })
  );

  assert.deepEqual(inCall(file, "post", "/rooms", "requestBody"), {
    required: true,
    content: {
      [JSON_TYPE]: {
        schema: {
          type: "object",
          properties: {
            name: { type: ["null", "string"] },
            seats: { type: "number" },
          },
          required: ["name"],
        },
      },
    },
  });
  assert.equal(
    inCall(optional.file, "post", "/rooms", "requestBody", "required"),
    false
  );
});

test("a form has its fields as texts, and a list for a name that is there twice", () => {
  const { file } = draft(
    post("/rooms", "room%5Bname%5D=marker&tag=a&tag=b", { type: FORM })
  );

  assert.deepEqual(
    inCall(file, "post", "/rooms", "requestBody", "content", FORM),
    {
      schema: {
        type: "object",
        properties: {
          "room[name]": STRING,
          tag: { type: "array", items: STRING },
        },
        required: ["room[name]", "tag"],
      },
    }
  );
});

test("a multipart body has its fields and its files, without the boundary, the name or the text of a file", () => {
  const body = multipart([
    ['name="note"', "marker"],
    ['name="photo"; filename="marker.txt"', 'x; name="marker"; filename="y"'],
  ]);

  const { file, text } = draft(post("/rooms", body, { type: MULTIPART }));

  assert.deepEqual(inCall(file, "post", "/rooms", "requestBody", "content"), {
    "multipart/form-data": {
      schema: {
        type: "object",
        properties: { note: STRING, photo: {} },
        required: ["note", "photo"],
      },
    },
  });
  assert.ok(!text.includes("marker"));
});

test("a body that is no JSON and no form has its type only", () => {
  const { file } = draft(
    post("/notes", "marker", { type: "text/plain;charset=UTF-8" }),
    post("/raw", "marker", { type: "no type" })
  );

  assert.deepEqual(inCall(file, "post", "/notes", "requestBody", "content"), {
    "text/plain": {},
  });
  assert.deepEqual(inCall(file, "post", "/raw", "requestBody", "content"), {
    "*/*": {},
  });
});

test("a body that Chrome did not record is there without its fields, and told, also an upload without its length", () => {
  const { file, notes } = draft(
    read("/rooms", {
      method: "POST",
      headers: { "Content-Type": "text/csv", "Content-Length": "10" },
    }),
    read("/rooms", { method: "POST", headers: { "Content-Type": MULTIPART } }),
    read("/assets", { headers: { "Content-Type": "application/json" } })
  );

  assert.deepEqual(inCall(file, "post", "/rooms", "requestBody", "content"), {
    "multipart/form-data": {},
    "text/csv": {},
  });
  assert.equal(inCall(file, "get", "/assets", "requestBody"), undefined);
  assert.deepEqual(notes, [
    "POST /rooms: the recording does not have its body, so only the type of the body is in the file.",
  ]);
});

// ---------- answers ----------

test("only the statuses that came are there, each with its own kinds", () => {
  const { file } = draft(
    read("/rooms/1", { response: { id: 1 } }),
    read("/rooms/2", { status: 404, response: { error: "marker" } }),
    read("/old", { status: 302, text: "", mimeType: "text/html" }),
    read("/rooms/1", { method: "DELETE", status: 204, text: "" }),
    read("/rooms", { method: "HEAD", text: "" })
  );
  const responses = inCall(file, "get", "/rooms/{roomId}", "responses");

  assert.deepEqual(keysOf(responses), ["200", "404"]);
  assert.deepEqual(answerIn(file, "get", "/rooms/{roomId}", 404), {
    schema: {
      type: "object",
      properties: { error: STRING },
      required: ["error"],
    },
  });
  for (const [method, path, status] of [
    ["get", "/old", 302],
    ["delete", "/rooms/{roomId}", 204],
    ["head", "/rooms", 200],
  ] as const) {
    const answer = inCall(file, method, path, "responses", String(status));
    assert.deepEqual(keysOf(answer), ["description"], path);
  }
});

test("an answer that is a list, also an empty one, has the kinds of its items", () => {
  const { file } = draft(
    read("/rooms", { response: [] }),
    read("/rooms", { response: [{ id: 1 }, { id: "a", name: "b" }] }),
    read("/assets", { response: [] })
  );

  assert.deepEqual(answerIn(file, "get", "/rooms", 200), {
    schema: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: ["number", "string"] }, name: STRING },
        required: ["id"],
      },
    },
  });
  assert.deepEqual(answerIn(file, "get", "/assets", 200), {
    schema: { type: "array" },
  });
});

test("an answer that is no JSON has its type only: a page, a picture and broken JSON", () => {
  const { file } = draft(
    read("/page", { mimeType: "text/html; charset=utf-8", text: "<p>marker" }),
    read("/photo", {
      mimeType: "image/png",
      text: "//79",
      encoding: "base64",
      size: 3,
    }),
    read("/rooms", { text: '{"a":1}' }),
    read("/rooms", { text: '{"a":' })
  );

  assert.deepEqual(answerIn(file, "get", "/page", 200, "text/html"), {});
  assert.deepEqual(answerIn(file, "get", "/photo", 200, "image/png"), {});
  assert.deepEqual(answerIn(file, "get", "/rooms", 200), {});
});

test("an answer that Chrome did not deliver is told, unless another call has it", () => {
  const lost = read("/rooms", { text: undefined });
  const { file, notes } = draft(lost);

  assert.deepEqual(answerIn(file, "get", "/rooms", 200), {});
  assert.deepEqual(notes, [
    "GET /rooms: the recording does not have its answer with 200, so only the type of the answer is in the file.",
  ]);
  assert.deepEqual(draft(lost, read("/rooms")).notes, []);
});

test("an answer that is nested very deep is cut", () => {
  const { text } = draft(
    read("/tree", { text: `${'{"in":'.repeat(300)}1${"}".repeat(300)}` })
  );

  assert.equal(text.split('"in": {').length - 1, 20);
});

// ---------- what does not fit ----------

test("GraphQL, a Server Action, a call without an answer and a method that OpenAPI lacks are left out and told", () => {
  const { file, notes, count } = draft(
    post("/graphql", { query: "query Rooms { rooms { marker } }" }),
    post("/api/data", { query: "{ rooms { id } }", variables: {} }),
    post("/api/data", [{ operationName: "marker", extensions: {} }]),
    post("/rooms/42", "[]", { headers: { "next-action": "marker" } }),
    read("/live/marker-anna", { status: 0, text: undefined }),
    read("/files", { method: "PROPFIND", status: 207 }),
    post("/search", { query: "oak" })
  );

  assert.deepEqual(pathsIn(file), ["/search"]);
  assert.equal(count, 1);
  assert.deepEqual(
    notes.map((note) => note.replace(/: .*$/su, "")),
    [
      "A call to /files",
      "GET /live/{liveId}",
      "POST /api/data",
      "POST /graphql",
      "POST /rooms/{roomId}",
    ]
  );
  assert.match(notes.join("\n"), /GraphQL has one address for all its calls/u);
  assert.ok(!notes.join("\n").includes("marker"));
});

test("only the calls to the kept addresses are in the file", () => {
  const other = harEntry({ url: "https://stats.test/rooms?marker=1" });

  const { text, file } = draftOf([[read("/rooms"), other]], { origins: [API] });

  assert.deepEqual(get(file, "servers"), [{ url: API }]);
  assert.ok(!text.includes("marker"));
});

// ---------- servers ----------

test("with two servers each path names its own, and a call that both have is one with both", () => {
  const B = "http://localhost:4000";
  const { file, notes } = draft(
    read("/rooms"),
    harEntry({ url: `${B}/assets` }),
    read("/health"),
    harEntry({ url: `${B}/health` })
  );

  assert.deepEqual(get(file, "servers"), [{ url: B }, { url: API }]);
  assert.deepEqual(get(file, "paths", "/rooms", "servers"), [{ url: API }]);
  assert.deepEqual(get(file, "paths", "/assets", "servers"), [{ url: B }]);
  assert.deepEqual(get(file, "paths", "/health", "servers"), [
    { url: B },
    { url: API },
  ]);
  assert.deepEqual(notes, [
    "/health: 2 servers have this path. The file describes it once, for all of them.",
  ]);
});

test("a user name and a password in an address are not in the file", () => {
  const { text } = draft(
    harEntry({ url: "https://marker:marker@api.test/rooms" })
  );

  assert.ok(!text.includes("marker"));
  assert.ok(text.includes(API));
});

// ---------- several recordings ----------

test("recordings that contradict each other are merged, and their order does not change a byte", () => {
  const first = inOrder(
    read("/rooms/oak?page=1", { response: { id: 1, owner: null } }),
    post("/rooms", { name: "a" }, { status: 201, headers: { "x-app": "1" } }),
    read("/users/anna", { response: { zoe: 1 } })
  );
  const second = inOrder(
    read("/search", { response: [{ slug: "oak" }] }),
    read("/rooms/oak", { response: { id: "a", name: "x" } }),
    post("/rooms", "name=a", { type: FORM, headers: { "X-App": "1" } }),
    read("/graphql", { response: [] })
  );

  const made = draftOf([first, second]);
  const turned = draftOf([second, first]);

  assert.equal(made.text, turned.text);
  assert.deepEqual(made.notes, turned.notes);
  assert.deepEqual(answerIn(made.file, "get", "/rooms/{roomId}", 200), {
    schema: {
      type: "object",
      properties: {
        id: { type: ["number", "string"] },
        name: STRING,
        owner: { type: "null" },
      },
      required: ["id"],
    },
  });
  assert.deepEqual(parametersOf(made.file, "get", "/rooms/{roomId}"), [
    "path roomId",
    "query page?",
  ]);
  assert.deepEqual(
    keysOf(inCall(made.file, "post", "/rooms", "requestBody", "content")),
    [JSON_TYPE, FORM]
  );
});

test("the same recording twice gives what it gives once", () => {
  const entries = loadCsrfEntries();

  assert.equal(draftOf([entries, entries]).text, draftOf([entries]).text);
});

test("each operation has an id of its own", () => {
  const { file } = draft(
    read("/sign-in"),
    read("/sign/in"),
    read("/"),
    read("/rooms/42/assets")
  );

  assert.deepEqual(
    pathsIn(file).map((path) => inCall(file, "get", path, "operationId")),
    ["get", "getRoomsByRoomIdAssets", "getSignIn", "getSignIn2"]
  );
});

// ---------- a HAR of the Network tab ----------

test("a HAR of the Network tab gives the calls to the API and not the page, its pictures or its scripts", () => {
  const { file } = draftOf([loadDemoEntries()]);
  const paths = pathsIn(file);
  const withoutTypes = loadDemoEntries().map((entry): Entry => ({
    ...entry,
    _resourceType: undefined,
  }));

  assert.ok(paths.includes("/api/rooms/{roomId}/assets"), paths.join(" "));
  assert.deepEqual(
    paths.filter((path) => !path.startsWith("/api/")),
    []
  );
  assert.ok(draftOf([withoutTypes]).count > 0);
});
