// A recording saved to a HAR file and opened again (lib/recording.ts).
// What is taken out of the file is in redact.test.ts.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import { blockers, cookieNote, hardCoded } from "../lib/codegen.ts";
import { toSteps } from "../lib/har.ts";
import {
  GENERATORS,
  chainOf,
  fileName,
  fromHar,
  toHar,
} from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import {
  entriesIn,
  get,
  harEntry,
  itemAt,
  listOf,
  parse,
  stringOf,
  there,
} from "./helpers.ts";

const API = "https://api.test";
const VERSION = "0.1.0";
const read = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf-8");
const FIXTURES = readdirSync(new URL("fixtures/", import.meta.url))
  .filter((name) => name.endsWith(".har.json"))
  .toSorted();

/** A recording as the panel holds it after a recording with every address kept. */
const recordingOf = (
  entries: Entry[],
  more: Partial<Recording> = {}
): Recording => ({
  entries,
  origins: [],
  untickedLinks: [],
  skipFields: [],
  uniqueValues: [],
  cleanUp: [],
  isCleaned: false,
  refusals: { statuses: {}, openCalls: [] },
  actions: [],
  ...more,
});
const loadFixture = (name: string): Recording =>
  recordingOf(entriesIn(read(`./fixtures/${name}`), name));
const save = (recording: Recording, options?: { redact?: boolean }) =>
  toHar(recording, { version: VERSION, ...options });
const reopen = (
  recording: Recording,
  options?: { redact?: boolean }
): Recording => fromHar(save(recording, options).text);

const places = <T extends { value: unknown }>(targets: T[]) =>
  targets.map(({ value, ...target }) => target);

/** All that the panel shows for a recording, but not the recorded values, which a removed secret changes. */
const shown = (recording: Recording) => {
  const { steps, links, activeLinks, unlinked } = chainOf(recording);
  return {
    ...Object.fromEntries(
      Object.entries(GENERATORS).map(([language, generate]) => [
        language,
        generate(steps, activeLinks, { skipFields: recording.skipFields }),
      ])
    ),
    links: places(links),
    hardCoded: places(hardCoded(unlinked, steps, activeLinks)),
    blockers: places(blockers(steps, activeLinks)),
    cookieNote: cookieNote(steps),
  };
};

// ---------- A2: the same scripts ----------

test("there are six recordings to try", () => {
  assert.equal(FIXTURES.length, 6);
});

const kept = (from: Recording): string[] =>
  Object.values(GENERATORS).map((generate) =>
    generate(chainOf(from).steps, chainOf(from).activeLinks, {
      redact: false,
    })
  );

for (const fixture of FIXTURES) {
  test(`${fixture}: the reopened file gives the same three scripts, links, red lines and note`, () => {
    const recording = loadFixture(fixture);

    assert.deepEqual(shown(reopen(recording)), shown(recording));
  });

  test(`${fixture}: with the first link unticked, the reopened file gives the same`, () => {
    const recording = loadFixture(fixture);
    const first = itemAt(chainOf(recording).links, 0);
    const unticked = { ...recording, untickedLinks: [first.key] };
    const opened = reopen(unticked);

    assert.deepEqual(opened.untickedLinks, [first.key]);
    assert.equal(
      chainOf(opened).activeLinks.length,
      chainOf(opened).links.length - 1
    );
    assert.deepEqual(shown(opened), shown(unticked));
  });

  test(`${fixture}: saving the opened file again gives the same file`, () => {
    const first = save(loadFixture(fixture));
    const second = save(fromHar(first.text));

    assert.equal(second.text, first.text);
    assert.equal(second.removed, 0, "nothing is cleaned twice");
  });

  test(`${fixture}: with the secrets kept, the scripts are the same with the secrets in them too`, () => {
    const recording = loadFixture(fixture);
    const opened = reopen(recording, { redact: false });

    assert.equal(opened.isCleaned, false);
    assert.deepEqual(kept(opened), kept(recording));
  });
}

// ---------- A1 and A10: what is in the file ----------

test("the file holds the steps only, in the order they were sent, without the hidden calls", () => {
  const entries = [
    harEntry({ url: `${API}/second`, second: 2 }),
    harEntry({ url: "https://stats.test/collect", second: 3 }),
    harEntry({ url: `${API}/first`, second: 1 }),
    harEntry({ url: `${API}/page`, second: 4, resourceType: "document" }),
  ];
  const log = get(
    parse(save(recordingOf(entries, { origins: [API] })).text),
    "log"
  );

  assert.deepEqual(
    listOf(get(log, "entries"), "the entries").map((entry) =>
      get(entry, "request", "url")
    ),
    [`${API}/first`, `${API}/second`]
  );
  assert.deepEqual(get(log, "_QADaddy"), {
    version: 1,
    secrets: "removed",
    origins: [API],
    untickedLinks: [],
    skipFields: [],
  });
});

test("the file says whether the secrets were kept", () => {
  assert.equal(
    get(
      parse(
        save(recordingOf([harEntry({ url: API })]), { redact: false }).text
      ),
      "log",
      "_QADaddy",
      "secrets"
    ),
    "kept"
  );
});

test("a link that is no longer there is not saved as unticked", () => {
  const recording = {
    ...loadFixture("demo-csrf-chain.har.json"),
    untickedLinks: ["99:path:3"],
  };

  assert.deepEqual(reopen(recording).untickedLinks, []);
});

const has = (object: unknown, names: string[]) =>
  assert.deepEqual(
    names.filter((name) => get(object, name) === undefined),
    [],
    "no field is missing"
  );

test("every entry has the fields HAR 1.2 asks for", () => {
  const log = get(
    parse(save(loadFixture("demo-csrf-chain.har.json")).text),
    "log"
  );

  assert.equal(get(log, "version"), "1.2");
  assert.deepEqual(get(log, "creator"), { name: "QADaddy", version: VERSION });
  for (const entry of listOf(get(log, "entries"), "the entries")) {
    has(entry, [
      "startedDateTime",
      "time",
      "request",
      "response",
      "cache",
      "timings",
    ]);
    has(get(entry, "request"), [
      "method",
      "url",
      "httpVersion",
      "cookies",
      "headers",
      "queryString",
      "headersSize",
      "bodySize",
    ]);
    has(get(entry, "response"), [
      "status",
      "statusText",
      "httpVersion",
      "cookies",
      "headers",
      "content",
      "redirectURL",
      "headersSize",
      "bodySize",
    ]);
    has(get(entry, "response", "content"), ["size", "mimeType"]);
    has(get(entry, "timings"), ["send", "wait", "receive"]);
  }
  const [signIn] = listOf(get(log, "entries"), "the entries");
  assert.equal(
    get(signIn, "startedDateTime"),
    "2026-12-14T22:07:20.095Z",
    "kept to the millisecond"
  );
  assert.equal(get(signIn, "timings", "wait"), get(signIn, "time"));
});

test("an entry with nothing but a method and a URL is saved with every field too", () => {
  const [entry] = listOf(
    get(
      parse(
        save(
          recordingOf([
            {
              _resourceType: "xhr",
              request: { method: "GET", url: `${API}/a?x=1` },
            },
          ])
        ).text
      ),
      "log",
      "entries"
    ),
    "the entries"
  );

  assert.deepEqual(get(entry, "request", "queryString"), [
    { name: "x", value: "1" },
  ]);
  assert.equal(get(entry, "response", "status"), 0);
  assert.equal(get(entry, "time"), 0);
});

test("an entry of another tool that does not say what kind of call it was is saved without that, and opens as the same step", () => {
  const { _resourceType, ...entry } = harEntry({
    url: `${API}/a`,
    response: { id: "thing-4f9a2c7e11" },
  });
  const recording = recordingOf([entry]);

  const [saved] = listOf(
    get(parse(save(recording).text), "log", "entries"),
    "the entries"
  );

  assert.equal(get(saved, "_resourceType"), undefined);
  assert.deepEqual(chainOf(reopen(recording)).steps, chainOf(recording).steps);
});

test("a body of which nobody said the type is saved with an empty type", () => {
  const entry = harEntry({ method: "POST", url: `${API}/a` });
  const recording = recordingOf([
    { ...entry, request: { ...entry.request, postData: { text: "x=1" } } },
  ]);

  const [saved] = listOf(
    get(parse(save(recording).text), "log", "entries"),
    "the entries"
  );

  assert.deepEqual(get(saved, "request", "postData"), {
    mimeType: "",
    text: "x=1",
  });
});

test("an answer in base64 that cannot be read is saved empty", () => {
  const opened = reopen(
    recordingOf([
      harEntry({ url: API, text: "eyJpZCI6MX0*", encoding: "base64" }),
    ])
  );

  assert.equal(get(opened.entries, 0, "response", "content", "text"), "");
});

test("only the fields the engine reads are written, so nothing else Chrome recorded can slip in", () => {
  const recorded = harEntry({
    url: API,
    responseHeaders: {
      "X-Internal": "abc123def456",
      "Set-Cookie": "a=b",
      "Content-Type": "application/json",
    },
  });
  const withMore = {
    ...recorded,
    isMerged: true as const,
    _initiator: { url: "x" },
    request: { ...recorded.request, comment: "note" },
  };
  const [entry] = listOf(
    get(parse(save(recordingOf([withMore])).text), "log", "entries"),
    "the entries"
  );

  assert.equal(get(entry, "isMerged"), undefined);
  assert.equal(get(entry, "_initiator"), undefined);
  assert.equal(get(entry, "request", "comment"), undefined);
  assert.deepEqual(
    listOf(get(entry, "response", "headers"), "its headers").map((header) =>
      get(header, "name")
    ),
    ["Set-Cookie", "Content-Type"]
  );
});

test("an answer Chrome did not deliver is still marked so after opening, and a base64 answer is saved as text", () => {
  const lost = harEntry({ url: `${API}/lost`, text: undefined, second: 1 });
  const encoded = harEntry({
    url: `${API}/encoded`,
    text: btoa('{"id":"thing-4f9a2c7e11"}'),
    encoding: "base64",
    second: 2,
  });
  const { steps } = chainOf(reopen(recordingOf([lost, encoded])));

  assert.equal(itemAt(steps, 0).bodyLost, true);
  assert.equal(itemAt(steps, 1).bodyLost, false);
  assert.equal(itemAt(steps, 1).responseBody, '{"id":"thing-4f9a2c7e11"}');
});

test("a binary answer is saved empty: no script uses it, and its text cannot be searched for secrets", () => {
  const binary = harEntry({
    url: API,
    text: btoa("\u00FF\u00FE\u0000token-abc123def456"),
    encoding: "base64",
  });
  const opened = reopen(recordingOf([binary]));

  assert.equal(get(opened.entries, 0, "response", "content", "text"), "");
  assert.equal(itemAt(chainOf(opened).steps, 0).bodyLost, false);
});

test("cookies that another tool lists without a Set-Cookie header are saved as one, so the script still keeps them itself", () => {
  const signIn = harEntry({
    method: "POST",
    url: `${API}/login`,
    body: { password: "x" },
    second: 1,
  });
  const cookies = [
    {
      name: "sid",
      value: "abc123def456",
      path: "/",
      expires: "2027-01-01T00:00:00.000Z",
    },
    { name: "plain", value: "p1" },
    { name: "gone", value: "x", expires: "2020-01-01T00:00:00.000Z" },
  ];
  const recording = recordingOf([
    { ...signIn, response: { ...signIn.response, cookies } },
    harEntry({
      url: `${API}/me`,
      headers: { Cookie: "sid=abc123def456; plain=p1" },
      second: 2,
    }),
  ]);
  const opened = reopen(recording);

  assert.deepEqual(itemAt(chainOf(opened).steps, 0).setCookies, [
    "sid",
    "plain",
  ]);
  assert.deepEqual(shown(opened), shown(recording));
  assert.equal(
    cookieNote(chainOf(opened).steps),
    "",
    "no QADADDY_COOKIE is asked for"
  );
  assert.doesNotMatch(save(recording).text, /abc123def456/u);
  assert.match(
    save(recording, { redact: false }).text,
    /sid=abc123def456; Path=\/; Expires=Fri, 01 Jan 2027 00:00:00 GMT/u
  );
});

test("the file is named after the address of the first step", () => {
  assert.equal(
    fileName(loadFixture("demo-csrf-chain.har.json")),
    "localhost-3000.har.json"
  );
  assert.equal(
    fileName(recordingOf([harEntry({ url: `${API}/a` })])),
    "api.test.har.json"
  );
});

// ---------- A6: a file that cannot give the same script ----------

test("saving says when a step sends a removed secret as it was recorded", () => {
  const query = 'mutation { rename(by: "abc123def456", to: "Lobby") }';
  const recording = recordingOf([
    harEntry({
      method: "POST",
      url: `${API}/graphql`,
      headers: { Authorization: "Bearer abc123def456" },
      body: { query },
    }),
  ]);

  assert.equal(save(recording).isSameScript, false);
  assert.doesNotMatch(save(recording).text, /abc123def456/u);
  assert.equal(save(recording, { redact: false }).isSameScript, true);
});

test("saving the six recordings reports no difference", () => {
  for (const fixture of FIXTURES) {
    assert.equal(save(loadFixture(fixture)).isSameScript, true, fixture);
  }
});

// ---------- A7 to A9: opening ----------

test("the origins and the state of the secrets come back", () => {
  const recording = recordingOf([harEntry({ url: API })], {
    origins: [API, "https://app.test"],
  });

  assert.deepEqual(reopen(recording).origins, [API, "https://app.test"]);
  assert.equal(reopen(recording).isCleaned, true);
  assert.equal(reopen(recording, { redact: false }).isCleaned, false);
});

test("the fields not to check come back, and the Playwright test is the same without them", () => {
  const recording = {
    ...loadFixture("demo-csrf-chain.har.json"),
    skipFields: ["data.assetIds", "user"],
  };
  const opened = reopen(recording);

  assert.deepEqual(opened.skipFields, ["data.assetIds", "user"]);
  assert.deepEqual(shown(opened), shown(recording));
  assert.ok(
    stringOf(get(shown(opened), "playwright"), "the Playwright test").includes(
      '{"data":{"id":"string","name":"string","createdAt":"string"}}'
    ),
    "without assetIds"
  );
  assert.ok(
    stringOf(get(shown(opened), "playwright"), "the Playwright test").includes(
      '{"data":[{"id":"string","name":"string","assetIds":["string"]'
    ),
    "data[].assetIds is another field"
  );
  assert.doesNotMatch(
    stringOf(get(shown(opened), "playwright"), "the Playwright test"),
    /"user"/u
  );
  assert.equal(save(recording).isSameScript, true);
});

for (const fixture of FIXTURES) {
  test(`${fixture}: a HAR without QADaddy's field opens with the same steps and no origins`, () => {
    const file = read(`./fixtures/${fixture}`);
    const opened = fromHar(file);

    assert.deepEqual(opened.origins, []);
    assert.deepEqual(opened.untickedLinks, []);
    assert.deepEqual(opened.skipFields, []);
    assert.equal(opened.isCleaned, false);
    assert.deepEqual(
      chainOf(opened).steps,
      toSteps(listOf(get(parse(file), "log", "entries"), "the entries"))
    );
  });
}

const har = (entries: unknown[], field?: Record<string, unknown>): string =>
  JSON.stringify({ log: { entries, ...(field ? { _QADaddy: field } : {}) } });

// What a file can say of an answer without a word about cookies. Not each tool writes every list that HAR 1.2 asks for.
const SILENT_ANSWERS: Record<string, unknown> = {
  "no answer": undefined,
  "an answer that is null": null,
  "an answer without lists": {},
  "an answer whose lists are null": { headers: null, cookies: null },
};
const EMPTY_LISTS = { headers: [], cookies: [] };

/** A file in which a read and a Server Action, which the scripts leave out, have `answer`, before the calls in `more`. */
const opensWith = (answer: unknown, more: Entry[]): Recording =>
  fromHar(
    har([
      { ...harEntry({ url: `${API}/start`, second: 1 }), response: answer },
      {
        ...harEntry({
          method: "POST",
          url: `${API}/act`,
          headers: { "Next-Action": "a1" },
          second: 2,
        }),
        response: answer,
      },
      ...more,
    ])
  );
const withSession = harEntry({
  url: `${API}/me`,
  headers: { Cookie: "sid=abc123def456" },
  second: 4,
});

for (const [what, answer] of Object.entries(SILENT_ANSWERS)) {
  test(`a file with ${what} opens, its calls set no cookie, and the scripts still keep the one that the sign-in sets`, () => {
    const signIn = harEntry({
      method: "POST",
      url: `${API}/login`,
      responseHeaders: { "Set-Cookie": "sid=abc123def456" },
      second: 3,
    });

    const opened = opensWith(answer, [signIn, withSession]);

    assert.deepEqual(
      chainOf(opened).steps.map(({ setCookies }) => setCookies),
      [[], [], ["sid"], []]
    );
    assert.equal(
      cookieNote(chainOf(opened).steps),
      "",
      "no QADADDY_COOKIE is asked for"
    );
    assert.deepEqual(
      shown(opened),
      shown(opensWith(EMPTY_LISTS, [signIn, withSession]))
    );
  });

  test(`a file with ${what} opens, and the scripts still ask for the cookie that only a left-out step sets`, () => {
    const action = harEntry({
      method: "POST",
      url: `${API}/login`,
      headers: { "Next-Action": "a1" },
      responseHeaders: { "Set-Cookie": "sid=abc123def456" },
      second: 3,
    });

    const opened = opensWith(answer, [action, withSession]);

    assert.match(
      cookieNote(chainOf(opened).steps),
      /^Step 3, which set a cookie, is left out of the script, so the script sends the cookie that the browser had then, as QADADDY_COOKIE\./u
    );
    assert.deepEqual(
      shown(opened),
      shown(opensWith(EMPTY_LISTS, [action, withSession]))
    );
  });
}

test("a file that is not a HAR is refused", () => {
  const good = harEntry({ url: API });
  const request = (more: Record<string, unknown>) => ({
    ...good,
    request: { ...good.request, ...more },
  });
  const refused: Record<string, string> = {
    "not JSON": "hello",
    empty: "",
    null: "null",
    "no log": "{}",
    "entries is no list": '{"log":{"entries":{}}}',
    "an empty entry": har([null]),
    "no request": har([{}]),
    "no method": har([request({ method: undefined })]),
    "no valid URL": har([request({ url: "/api/rooms" })]),
    "headers is no list": har([request({ headers: {} })]),
    "a header without a value": har([
      request({ headers: [{ name: "Cookie" }] }),
    ]),
    "cookies is no list": har([
      { ...good, response: { ...good.response, cookies: 5 } },
    ]),
    "one bad entry after a good one": har([good, {}]),
  };
  for (const [reason, file] of Object.entries(refused)) {
    assert.throws(
      () => fromHar(file),
      { message: "This is not a HAR file." },
      reason
    );
  }
});

// A method goes into each script. HTTP allows letters, digits and these signs in it.
for (const method of [
  "",
  "GET MARKER",
  "GET;ID",
  "GET\nID",
  "GET\n",
  "GET\u2028ID",
  "$(ID)",
  `\${ID}`,
  'G"T',
  "G\\T",
  "GÉT",
  "(GET)",
  "GET/",
]) {
  test(`a file with a call whose method is ${JSON.stringify(method)} is refused`, () => {
    assert.throws(
      () =>
        fromHar(har([harEntry({ url: API }), harEntry({ url: API, method })])),
      { message: "This is not a HAR file." }
    );
  });
}

test("a file with any method that HTTP allows opens", () => {
  const methods = ["GET", "get", "M-SEARCH", "X_1", "!#$%&'*+-.^_`|~"];

  assert.deepEqual(
    fromHar(
      har(methods.map((method) => harEntry({ url: API, method })))
    ).entries.map(({ request }) => request.method),
    methods
  );
});

// JSON can hold an object that JavaScript cannot make a text or a number of.
const WITHOUT_TEXT = { toString: 1, valueOf: 1 };
const NO_NUMBERS = ["12", "", true, [12], {}, WITHOUT_TEXT];

for (const time of NO_NUMBERS) {
  test(`a file with a call whose time is ${JSON.stringify(time)} is refused: the end of the call would be wrong`, () => {
    assert.throws(
      () =>
        fromHar(
          har([harEntry({ url: API }), { ...harEntry({ url: API }), time }])
        ),
      { message: "This is not a HAR file." }
    );
  });
}

// The status goes into the code of a test as it is.
const withStatus = (status: unknown) => {
  const entry = harEntry({ url: API });
  return { ...entry, response: { ...entry.response, status } };
};
for (const status of [...NO_NUMBERS, "200); leaked(); ("]) {
  test(`a file with an answer whose status is ${JSON.stringify(status)} is refused, as the status becomes code in a test`, () => {
    assert.throws(
      () => fromHar(har([harEntry({ url: API }), withStatus(status)])),
      { message: "This is not a HAR file." }
    );
  });
}

test("a call without a time or a status opens, also when it says null, and is saved with 0", () => {
  const { time, ...call } = harEntry({ url: API });
  const { status, ...response } = there(call.response, "its response");
  const entries = [
    { ...call, response },
    { ...call, time: null, response: { ...response, status: null } },
    { ...call, time: 0.5, response: { ...response, status: 0 } },
  ];

  const saved = listOf(
    get(parse(save(fromHar(har(entries))).text), "log", "entries"),
    "the entries"
  );

  assert.deepEqual(
    saved.map((entry) => [
      get(entry, "time"),
      get(entry, "response", "status"),
    ]),
    [
      [0, 0],
      [0, 0],
      [0.5, 0],
    ]
  );
});

for (const version of [WITHOUT_TEXT, [WITHOUT_TEXT]]) {
  test(`a file whose version is ${JSON.stringify(version)} opens, as one with another version that says nothing does`, () => {
    const entries = [harEntry({ url: API })];

    assert.deepEqual(
      fromHar(har(entries, { version })),
      fromHar(har(entries, { version: {} }))
    );
  });
}

test("a version that is a number in a text counts as that number", () => {
  const entries = [harEntry({ url: API })];

  assert.throws(() => fromHar(har(entries, { version: "2" })), {
    message: "This file was made by a newer QADaddy.",
  });
  assert.equal(fromHar(har(entries, { version: "1" })).entries.length, 1);
});

test("a file from a newer QADaddy is refused, and a name this version does not know is ignored", () => {
  const entries = [harEntry({ url: API })];

  assert.throws(() => fromHar(har(entries, { version: 2 })), {
    message: "This file was made by a newer QADaddy.",
  });
  assert.equal(
    fromHar(har(entries, { version: 1, later: [{ kind: "click" }] })).entries
      .length,
    1
  );
});

test("choices that are not what they should be count as missing", () => {
  const opened = fromHar(
    har([harEntry({ url: API })], {
      version: 1,
      origins: "x",
      untickedLinks: [1, "0:path:1"],
    })
  );

  assert.deepEqual(opened.origins, []);
  assert.deepEqual(opened.untickedLinks, ["0:path:1"]);
  assert.equal(opened.isCleaned, false);
});
