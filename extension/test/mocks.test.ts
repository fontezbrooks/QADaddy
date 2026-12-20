// The mocks of a recording: which calls the file answers, with what, and which it names as left out. What is taken out of it is in mocks-secrets.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, mocksOf, toHar } from "../lib/recording.ts";
import type { RecordedAction } from "../lib/types.ts";
import { entriesIn, harEntry, itemAt, parse } from "./helpers.ts";
import { answerTo, jsonTo, mocks } from "./mocks-shared.ts";
import {
  API,
  MULTIPART,
  multipart,
  post,
  recordingOf,
} from "./redact-shared.ts";

const ROOMS = `${API}/rooms`;
const OTHER = "https://stats.test";
const MAX_WRITE_MS = 5000;
/** The body of a GraphQL call. */
const query = (name: string, id: number): string =>
  JSON.stringify({ operationName: name, query: "{ x }", variables: { id } });
const get = (
  url: string,
  more: Omit<Parameters<typeof harEntry>[0], "url"> = {}
) => harEntry({ url, ...more });

// ---------- what is in the file ----------

test("the calls to a kept origin are in the file, and those to another one are not", () => {
  const { text, count, leftOut } = mocks(
    [
      get(ROOMS, { response: { data: ["Boardroom"] } }),
      get(`${OTHER}/collect`),
    ],
    { origins: [API] }
  );

  assert.deepEqual(jsonTo(text, "GET", ROOMS), { data: ["Boardroom"] });
  assert.doesNotMatch(text, /stats\.test/u);
  assert.equal(count, 1);
  assert.deepEqual(leftOut, [], "nobody asked for the calls of another origin");
});

test("an entry holds the method, the address, the status, the kind and the body of the answer, and nothing else of the recording", () => {
  const actions: RecordedAction[] = [
    { at: "2026-12-14T18:00:00.000Z", page: `${API}/page`, kind: "open" },
  ];
  const entry = get(ROOMS, {
    headers: { "X-Trace": "trace-1", Accept: "text/x-marker" },
    responseHeaders: {
      "content-type": "application/json",
      "set-cookie": "theme=dark",
      "x-powered-by": "marker",
      "access-control-allow-origin": "https://app.marker",
    },
    response: { data: [] },
    second: 7,
  });

  const { text } = mocks([entry], { actions, skipFields: ["data.marker"] });

  assert.deepEqual(parse(text), {
    log: {
      version: "1.2",
      creator: { name: "QADaddy", version: "1" },
      entries: [
        {
          startedDateTime: "1970-01-01T00:00:00.000Z",
          time: 0,
          request: {
            method: "GET",
            url: ROOMS,
            httpVersion: "HTTP/1.1",
            headers: [],
            queryString: [],
            cookies: [],
            headersSize: -1,
            bodySize: -1,
          },
          response: {
            status: 200,
            statusText: "",
            httpVersion: "HTTP/1.1",
            headers: [{ name: "Content-Type", value: "application/json" }],
            cookies: [],
            content: {
              size: -1,
              mimeType: "application/json",
              text: '{"data":[]}',
            },
            redirectURL: "",
            headersSize: -1,
            bodySize: -1,
          },
          cache: {},
          timings: { send: 0, wait: 0, receive: 0 },
        },
      ],
    },
  });
});

test("the kind of the answer comes from the header, or from the entry when no header says it", () => {
  const json = { name: "content-type", value: "application/problem+json" };
  const { text } = mocks([
    get(`${API}/a`, { responseHeaders: { [json.name]: json.value } }),
    get(`${API}/b`, { mimeType: "application/json" }),
    get(`${API}/c`, { mimeType: "" }),
  ]);

  assert.equal(answerTo(text, "GET", `${API}/a`)?.type, json.value);
  assert.equal(answerTo(text, "GET", `${API}/b`)?.type, "application/json");
  assert.equal(answerTo(text, "GET", `${API}/c`)?.type, undefined);
});

// ---------- one address, several answers ----------

test("the same address twice gives the newest answer, and the older one is not in the file", () => {
  const { text, count, leftOut } = mocks([
    get(ROOMS, { response: { data: ["older"] }, second: 1 }),
    get(ROOMS, { response: { data: ["newest"] }, second: 3 }),
    get(ROOMS, { response: { data: ["middle"] }, second: 2 }),
  ]);

  assert.deepEqual(jsonTo(text, "GET", ROOMS), { data: ["newest"] });
  assert.doesNotMatch(text, /older|middle/u);
  assert.equal(count, 1);
  assert.deepEqual(leftOut, []);
});

test("a call that was broken off does not hide the answer before it, and is not named, because the file answers it", () => {
  const { text, leftOut } = mocks([
    get(ROOMS, { response: { data: ["there"] }, second: 1 }),
    get(ROOMS, { status: 0, text: undefined, second: 2 }),
  ]);

  assert.deepEqual(jsonTo(text, "GET", ROOMS), { data: ["there"] });
  assert.deepEqual(leftOut, []);
});

test("a query in another order is another address, and each keeps its own answer", () => {
  const { text } = mocks([
    get(`${ROOMS}?a=1&b=2`, { response: { n: 1 } }),
    get(`${ROOMS}?b=2&a=1`, { response: { n: 2 } }),
  ]);

  assert.deepEqual(jsonTo(text, "GET", `${ROOMS}?a=1&b=2`), { n: 1 });
  assert.deepEqual(jsonTo(text, "GET", `${ROOMS}?b=2&a=1`), { n: 2 });
});

test("an address is as the browser sends it: with an empty query, in its own encoding, and without the part after #", () => {
  const odd = `${ROOMS}?q=a+b%20c&empty=&x=%c3%a9`;
  const { text } = mocks([get(`${ROOMS}?`), get(odd), get(`${API}/a#part`)]);

  for (const url of [`${ROOMS}?`, odd, `${API}/a`]) {
    assert.notEqual(answerTo(text, "GET", url), null, url);
  }
});

test("a GraphQL API: each body of the one address has its own answer, and the newest when one was sent twice", () => {
  const { text, count } = mocks([
    post("/graphql", query("Rooms", 1), { response: { n: 1 }, second: 1 }),
    post("/graphql", query("Rooms", 2), { response: { n: 2 }, second: 2 }),
    post("/graphql", query("Rooms", 1), { response: { n: 3 }, second: 3 }),
  ]);
  const url = `${API}/graphql`;

  assert.deepEqual(jsonTo(text, "POST", url, query("Rooms", 1)), { n: 3 });
  assert.deepEqual(jsonTo(text, "POST", url, query("Rooms", 2)), { n: 2 });
  assert.equal(answerTo(text, "POST", url, query("Rooms", 9)), null);
  assert.equal(count, 2);
});

test("Playwright compares the body of a POST only, so the body of a PUT or PATCH is not in the file and the newest answer counts", () => {
  const { text } = mocks(
    ["PUT", "PATCH"].flatMap((method) => [
      post("/rooms/1", { name: "marker-1" }, { method, response: { n: 1 } }),
      post("/rooms/1", { name: "marker-2" }, { method, response: { n: 2 } }),
    ])
  );

  for (const method of ["PUT", "PATCH"]) {
    const url = `${API}/rooms/1`;
    assert.deepEqual(jsonTo(text, method, url, '{"name":"new"}'), { n: 2 });
  }
  assert.doesNotMatch(text, /marker-/u);
});

test("a POST that was sent without a body answers only one without a body", () => {
  const { text } = mocks([
    post("/refresh", { all: true }, { response: { n: 1 }, second: 1 }),
    get(`${API}/refresh`, { method: "POST", response: { n: 2 }, second: 0 }),
  ]);
  const url = `${API}/refresh`;

  assert.deepEqual(jsonTo(text, "POST", url), { n: 2 });
  assert.deepEqual(jsonTo(text, "POST", url, '{"all":true}'), { n: 1 });
  assert.equal(answerTo(text, "POST", url, '{"all":false}'), null);
});

test("a multipart POST keeps its boundary, without which Playwright cannot compare the body", () => {
  const body = multipart([['name="title"', "Boardroom"]]);
  const { text } = mocks([post("/rooms", body, { type: MULTIPART })]);
  const [entry] = entriesIn(text, "the mocks");

  assert.deepEqual(entry?.request.headers, [
    { name: "Content-Type", value: MULTIPART },
  ]);
  assert.equal(entry?.request.postData?.text, body);
});

// ---------- answers of every kind ----------

test("an answer without a body, a 204 and a HEAD are answers, and so is an error", () => {
  const { text, leftOut } = mocks([
    get(`${API}/empty`, { text: "" }),
    get(`${API}/1`, { method: "DELETE", status: 204, text: undefined }),
    get(ROOMS, { method: "HEAD", text: undefined, size: 12 }),
    get(`${API}/gone`, { status: 404, response: { error: "gone" } }),
    get(`${API}/down`, {
      status: 503,
      response: "down",
      mimeType: "text/html",
    }),
  ]);

  assert.deepEqual(leftOut, []);
  assert.equal(answerTo(text, "GET", `${API}/empty`)?.body, "");
  assert.equal(answerTo(text, "DELETE", `${API}/1`)?.status, 204);
  assert.equal(answerTo(text, "HEAD", ROOMS)?.status, 200);
  assert.deepEqual(answerTo(text, "GET", `${API}/gone`), {
    status: 404,
    type: "application/json",
    body: '{"error":"gone"}',
  });
  assert.equal(answerTo(text, "GET", `${API}/down`)?.status, 503);
});

test("an answer from the cache of the browser, which the page saw as a 200, is a 200", () => {
  const { text, leftOut } = mocks([
    get(ROOMS, { status: 304, response: { data: ["cached"] } }),
    get(`${API}/gone`, { status: 304, text: undefined }),
  ]);

  assert.equal(answerTo(text, "GET", ROOMS)?.status, 200);
  assert.equal(answerTo(text, "GET", `${API}/gone`), null);
  assert.deepEqual(leftOut, [
    "GET /gone: the recording does not have its answer",
  ]);
});

test("a redirect is answered with what it led to, over two steps too", () => {
  const { text, leftOut } = mocks([
    get(`${API}/old?x=1`, {
      status: 302,
      responseHeaders: { Location: "/newer#top" },
      text: "",
      second: 1,
    }),
    get(`${API}/newer`, {
      status: 307,
      responseHeaders: { location: `${API}/newest` },
      text: undefined,
      second: 2,
    }),
    get(`${API}/newest`, { response: { n: 1 }, second: 3 }),
  ]);

  for (const path of ["/old?x=1", "/newer", "/newest"]) {
    assert.deepEqual(
      answerTo(text, "GET", `${API}${path}`),
      { status: 200, type: "application/json", body: '{"n":1}' },
      path
    );
  }
  assert.deepEqual(leftOut, []);
  assert.doesNotMatch(text, /location|30[27]/iu);
});

test("a redirect is named when the recording does not say where to, or does not have the answer there", () => {
  const { count, leftOut } = mocks([
    get(`${API}/a`, { status: 302, text: "" }),
    get(`${API}/b`, {
      status: 302,
      responseHeaders: { location: `${OTHER}/login` },
      text: "",
    }),
    get(`${API}/c`, {
      status: 302,
      responseHeaders: { location: "http://" },
      text: "",
    }),
  ]);
  const why =
    "it is a redirect, and the recording does not have the answer that it leads to";

  assert.equal(count, 0);
  assert.deepEqual(leftOut, [
    `GET /a: ${why}`,
    `GET /b: ${why}`,
    `GET /c: ${why}`,
  ]);
});

test("a base64 body that is text is in the file as text", () => {
  const body = JSON.stringify({ name: "Café 🪴" });
  const { text } = mocks([
    get(ROOMS, {
      text: Buffer.from(body).toString("base64"),
      encoding: "base64",
    }),
  ]);

  assert.equal(answerTo(text, "GET", ROOMS)?.body, body);
});

test("an answer that is no text is named, because no secret can be looked for in it", () => {
  const { text, leftOut } = mocks([
    get(`${API}/logo.png`, {
      mimeType: "image/png",
      text: Buffer.from([137, 80, 78, 71, 0, 255]).toString("base64"),
      encoding: "base64",
    }),
  ]);

  assert.equal(answerTo(text, "GET", `${API}/logo.png`), null);
  assert.deepEqual(leftOut, [
    "GET /logo.png: its answer is no text, so no secret can be looked for in it",
  ]);
});

test("a compressed answer is in the file unpacked, without the headers that say how it was sent", () => {
  const { text } = mocks([
    get(ROOMS, {
      responseHeaders: {
        "content-encoding": "br",
        "content-length": "17",
        "transfer-encoding": "chunked",
      },
      response: { data: ["Boardroom"] },
    }),
  ]);

  assert.deepEqual(jsonTo(text, "GET", ROOMS), { data: ["Boardroom"] });
  assert.doesNotMatch(text, /content-encoding|content-length|transfer/iu);
});

test("the file is UTF-8, so an answer that came in another charset says UTF-8", () => {
  const { text } = mocks([
    get(ROOMS, {
      responseHeaders: { "Content-Type": "text/plain; charset=ISO-8859-1" },
      response: "Café",
    }),
  ]);

  assert.equal(answerTo(text, "GET", ROOMS)?.type, "text/plain; charset=utf-8");
});

test("emoji, U+2028, quotes and line ends come back as they were, in an answer and in the body of a POST", () => {
  const name = `Plant 🪴 \u2028\u2029 "'\`\${x} \r\n \\ </script>`;
  const body = JSON.stringify({ name });
  const { text } = mocks([post("/rooms", body, { response: { data: name } })]);

  assert.deepEqual(jsonTo(text, "POST", ROOMS, body), { data: name });
});

test("an answer of several MB is whole, and is written in a few seconds", () => {
  const rooms = Array.from({ length: 40_000 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: `Room ${index}`,
    note: "A room with a window, a door and a table for ten people.",
  }));
  const body = JSON.stringify({ data: rooms });
  assert.ok(body.length > 5_000_000);
  const started = performance.now();

  const { text } = mocks([get(ROOMS, { text: body })]);

  assert.equal(answerTo(text, "GET", ROOMS)?.body, body);
  assert.ok(performance.now() - started < MAX_WRITE_MS);
});

// ---------- what cannot be answered ----------

test("a call without an answer, or whose answer Chrome did not deliver, is named by method and path", () => {
  const { text, count, leftOut } = mocks([
    get(`${API}/slow?page=2`, { status: 0, text: undefined }),
    get(`${API}/lost?page=2`, { text: undefined }),
  ]);

  assert.equal(count, 0);
  assert.deepEqual(entriesIn(text, "the mocks"), [], "the file stays valid");
  assert.deepEqual(leftOut, [
    "GET /slow: it got no answer",
    "GET /lost: the recording does not have its answer",
  ]);
});

test("an answer that was no text is also named from a saved recording, which holds it empty", () => {
  const entry = get(`${API}/logo.png`, {
    mimeType: "image/png",
    text: Buffer.from([255, 216]).toString("base64"),
    encoding: "base64",
    size: 2,
  });
  const saved = toHar(recordingOf([entry]), { version: "0.1.0" }).text;

  const { count, leftOut } = mocksOf(fromHar(saved));

  assert.equal(count, 0);
  assert.deepEqual(leftOut, [
    "GET /logo.png: the recording does not have its answer",
  ]);
});

test("a POST whose body the recording does not have is named, because no call could be compared with it", () => {
  const { text, leftOut } = mocks([
    get(`${API}/files`, {
      method: "POST",
      headers: { "Content-Length": "52" },
    }),
  ]);

  assert.equal(answerTo(text, "POST", `${API}/files`), null);
  assert.deepEqual(leftOut, [
    "POST /files: the recording does not have its body",
  ]);
});

test("a POST with JSON that JSON.stringify does not write is named, because its exact text cannot be searched for secrets", () => {
  const { leftOut } = mocks([
    post("/rooms", '{"name": "Boardroom"}'),
    post("/rooms", '{"note":"first","note":"second"}'),
  ]);

  assert.deepEqual(leftOut, [
    "POST /rooms: its body is not written as JSON.stringify writes it, so it cannot be kept exactly",
  ]);
});

test("a Server Action and a page fetch of Next.js are named: they belong to the server of the page", () => {
  const rsc = { mimeType: "text/x-component", response: "0:{}" };
  const { count, leftOut } = mocks([
    get(`${API}/?_rsc=1a2b3`, rsc),
    post("/", "[]", { ...rsc, headers: { "Next-Action": "abc" } }),
  ]);

  assert.equal(count, 0);
  assert.equal(leftOut.length, 2);
  assert.match(itemAt(leftOut, 0), /^GET \/: Next\.js page fetch/u);
  assert.match(itemAt(leftOut, 1), /^POST \/: Next\.js Server Action/u);
});

test("the same reason for the same method and path is said once", () => {
  const { leftOut } = mocks([
    get(`${API}/slow?page=1`, { status: 0, text: undefined }),
    get(`${API}/slow?page=2`, { status: 0, text: undefined }),
  ]);

  assert.deepEqual(leftOut, ["GET /slow: it got no answer"]);
});

// ---------- other files ----------

test("a HAR of the Network tab gives its fetch and XHR calls, not its pages and pictures", () => {
  const recording = fromHar(
    JSON.stringify({
      log: {
        version: "1.2",
        creator: { name: "WebInspector", version: "537.36" },
        pages: [],
        entries: [
          get(`${API}/page`, { resourceType: "document" }),
          get(`${API}/logo.svg`, { resourceType: "image" }),
          get(ROOMS, { resourceType: "xhr", response: { n: 1 } }),
        ],
      },
    })
  );

  const { text, count, leftOut } = mocksOf(recording);

  assert.deepEqual(jsonTo(text, "GET", ROOMS), { n: 1 });
  assert.deepEqual([count, leftOut], [1, []]);
});

test("a recording without calls gives a valid file that answers nothing", () => {
  const { text, count, leftOut } = mocks([]);

  assert.deepEqual(entriesIn(text, "the mocks"), []);
  assert.deepEqual([count, leftOut], [0, []]);
});

test("a recording gives the same mocks before it is saved and after, as far as the saved file has the answers", () => {
  const recording = recordingOf([
    post("/sign-in", { password: "marker-password" }),
    get(ROOMS, { response: { data: ["Boardroom"] } }),
  ]);
  const saved = toHar(recording, { version: "0.1.0" }).text;

  assert.deepEqual(mocksOf(fromHar(saved)), mocksOf(recording));
});
