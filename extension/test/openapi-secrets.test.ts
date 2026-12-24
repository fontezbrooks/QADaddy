// No value of a recording may be in its description of the API, nor in what is said about it. Every place of a call gets a value that can be
// searched for, plain and in each way that it can be written.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, openApiOf, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  get,
  harEntry,
  jwt,
  loadActionEntries,
  loadApiKeyEntries,
  loadCsrfEntries,
  loadShareEntries,
} from "./helpers.ts";
import {
  FROM_NETWORK,
  draft,
  draftOf,
  inCall,
  inOrder,
  parametersOf,
  pathsIn,
  read,
} from "./openapi-shared.ts";
import {
  API,
  FORM,
  MULTIPART,
  multipart,
  post,
  recordingOf,
} from "./redact-shared.ts";

const EVIL = `marker"'\`\${x}\u2028\n*/ ~/{a}`;
const SECRET = "marker-token-1a2b3c4d5e";

const formsOf = (value: string): string[] => [
  value,
  encodeURIComponent(value),
  JSON.stringify(value).slice(1, -1),
  Buffer.from(value).toString("base64").replace(/[=]+$/u, ""),
  Buffer.from(value).toString("base64url"),
  Buffer.from(value).toString("hex"),
];
const foundIn = (text: string, values: string[]): string[] =>
  values.flatMap(formsOf).filter((form) => text.includes(form));

const entriesWith = (value: string): Entry[] => {
  const inUrl = encodeURIComponent(value);
  return inOrder(
    read(`/rooms/${inUrl}/assets?name=${inUrl}&${inUrl}=1`, {
      headers: {
        Cookie: `sid=${inUrl}`,
        Authorization: `Bearer ${inUrl}`,
        "X-Note": inUrl,
        "X-Api-Key": inUrl,
      },
      response: {
        name: value,
        list: [value, { note: value }],
        [value]: { [value]: value },
      },
      responseHeaders: { "Set-Cookie": `sid=${inUrl}`, "X-Back": inUrl },
    }),
    post("/rooms", { name: value, [value]: value }, { status: 422 }),
    post("/forms", `a=${inUrl}&${inUrl}=b`, { type: FORM }),
    post(
      "/files",
      multipart([
        [`name="note"`, value],
        [`name="${inUrl}"`, "x"],
        [`name="photo"; filename="${inUrl}"`, value],
        [`name="${inUrl}"; filename="x"`, "x"],
      ]),
      { type: MULTIPART }
    ),
    post("/text", value, { type: "text/plain" }),
    read("/page", { mimeType: "text/html", text: value }),
    post("/graphql", { query: `{ a(b: "${value}") }` }),
    read(`/${inUrl}`, { status: 0, text: undefined })
  );
};

for (const [what, value] of [
  ["a name", "Marker Anna"],
  ["an email address", "marker.anna@example.com"],
  ["a token", SECRET],
  ["a signed token", jwt({ sub: "marker", exp: 1_900_000_000 })],
  ["a UUID", "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69"],
  ["a number", "471147"],
  ["quotes, a backtick, braces and line ends", EVIL],
] as const) {
  test(`${what} at each place of a call is neither in the file nor in what is said about it`, () => {
    const entries = entriesWith(value);
    const { text, notes, count } = draftOf([entries]);

    assert.deepEqual(foundIn(`${text}\n${notes.join("\n")}`, [value]), []);
    assert.ok(count > 4, "the calls are in it");
    // The same search finds it in what was recorded.
    assert.ok(foundIn(JSON.stringify(entries), [value]).length > 0);
  });
}

test("a secret that only another call shows as one is no part of a path, also when it looks like a word", () => {
  const { text } = draft(
    read("/me", { headers: { Authorization: "Bearer marker-secret-words" } }),
    read("/share/marker-secret-words"),
    read("/share", { response: { "marker-secret-words": 1 } })
  );

  assert.ok(!text.includes("marker"));
});

test("a file that was cleaned gives the same description as the recording: no stand-in is taken for a name or a kind", () => {
  for (const entries of [
    loadCsrfEntries(),
    loadShareEntries(),
    loadApiKeyEntries(),
    loadActionEntries(),
    entriesWith(SECRET),
  ]) {
    const recording = recordingOf(entries);
    const cleaned = fromHar(toHar(recording, { version: "1" }).text);

    const made = openApiOf([recording]);

    assert.deepEqual(openApiOf([cleaned]), made);
    assert.ok(cleaned.isCleaned);
    assert.doesNotMatch(
      made.text + made.notes.join("\n"),
      /redacted|900000000/iu
    );
  }
});

// A found secret in each name that gets into the file. The value alone looks like a name: its digits stand in one place.
const callsWithName = (secret: string, host = "api"): Entry[] => {
  const url = `https://${host}.test`;
  return inOrder(
    read("/me", { headers: { Authorization: `Bearer ${secret}` } }),
    read("/headers", {
      headers: {
        [`X-${secret}`]: "1",
        [`X-${secret}-Token`]: "2",
        "X-Near": "3",
      },
    }),
    read("/cookies", { headers: { Cookie: `sid-${secret}=1; sid=2` } }),
    read(`/query?near=1&by-${secret}=2`),
    post("/forms", `near=1&a-${secret}=2`, { type: FORM }),
    post(
      "/files",
      multipart([
        [`name="a-${secret}"`, "x"],
        [`name="b-${secret}"; filename="x"`, "x"],
      ]),
      { type: MULTIPART }
    ),
    post(
      "/fields",
      { [`a-${secret}`]: 1 },
      { response: { [secret]: { a: 1 } } }
    ),
    read(`/type`, { mimeType: `application/x-${secret}`, text: "a" }),
    read(`/parts/a-${secret}/near`),
    // The answer is a list, so this would be the name of a collection.
    read(`/${secret}`, { response: [] }),
    harEntry({ url: `${url}/host` })
  );
};

for (const [what, secret] of [
  ["a token with its digits in one place", "markerabcdefgh1"],
  ["a token with capital letters", "MarkerAbcDefgh1"],
  ["a token of digits", "471147471147"],
  ["a short key", "marker7"],
  ["a word", "markerword"],
] as const) {
  for (const [how, written] of [
    ["as it is", secret],
    ["in small letters", secret.toLowerCase()],
  ] as const) {
    test(`${what} that another call sends as its sign-in is in no name of the file, written ${how}`, () => {
      const [signIn, ...others] = callsWithName(written, `a-${written}`);
      assert.ok(signIn);
      const { text, notes, file } = draft(
        read("/me", { headers: { Authorization: `Bearer ${secret}` } }),
        ...others
      );

      const said = `${text}\n${notes.join("\n")}`.toLowerCase();
      assert.deepEqual(foundIn(said, [secret.toLowerCase()]), []);
      assert.doesNotMatch(said, /redacted|9000000/u);
      // What stands beside it stays.
      assert.deepEqual(parametersOf(file, "get", "/headers"), [
        "header X-Near",
      ]);
      assert.deepEqual(parametersOf(file, "get", "/query"), ["query near"]);
      assert.ok(pathsIn(file).includes("/parts/{partId}/near"));
      assert.ok(pathsIn(file).includes("/host"));
    });
  }
}

for (const secret of ["markerabcdefgh1", "marker7", "markerword"]) {
  test(`a secret that only one recording shows as one is in no name of another recording: ${secret}`, () => {
    const signIn = inOrder(
      read("/me", { headers: { Authorization: `Bearer ${secret}` } })
    );
    const others = callsWithName(secret, `a-${secret}`).slice(1);

    const made = draftOf([signIn, others]);

    assert.deepEqual(
      foundIn(`${made.text}\n${made.notes.join("\n")}`.toLowerCase(), [secret]),
      []
    );
    // The same as from one recording with all of these calls, and in any order.
    assert.equal(made.text, draftOf([[...signIn, ...others]]).text);
    assert.equal(made.text, draftOf([others, signIn]).text);
  });
}

test("a server whose name has a found secret is not in the file, and that is said without its name", () => {
  const { file, notes } = draft(
    ...callsWithName("markerabcdefgh1", "a-markerabcdefgh1")
  );

  assert.deepEqual(get(file, "servers"), [{ url: API }]);
  // Without this the path would seem to be on the other server.
  assert.deepEqual(get(file, "paths", "/host", "servers"), []);
  assert.ok(
    notes.includes(
      "The address of a server has a secret in it, so it is not in the file."
    )
  );
});

test("a method that OpenAPI does not have is told without its text: it can be a secret", () => {
  const { text, notes } = draft(
    read("/me", { headers: { Authorization: "Bearer MARKERSECRET" } }),
    read("/rooms", { method: "MARKERSECRET" })
  );

  assert.ok(!text.includes("MARKER"));
  assert.deepEqual(notes, [
    "A call to /rooms: OpenAPI has no such method. It is not in the file.",
  ]);
});

test("a long secret is found inside a name too", () => {
  const { text } = draft(
    read("/me", { headers: { Authorization: "Bearer markerabcdefgh1" } }),
    read("/rooms", {
      headers: { XmarkerAbcdefgh1x: "1" },
      response: { amarkerabcdefgh1b: 1 },
    })
  );

  assert.doesNotMatch(text, /marker/iu);
});

test("a name with a secret of digits between other digits is not in the file, and neither is what stands for it", () => {
  const { text } = draft(
    read("/me", { headers: { Authorization: "Bearer 471147471147" } }),
    read("/rooms?q14711474711472=1", {
      headers: {
        "X-14711474711472": "1",
        Cookie: "sid14711474711472=a",
      },
      response: { a14711474711472: 1 },
    })
  );

  assert.doesNotMatch(text, /471147|9000000/u);
});

for (const [where, call] of [
  [
    "a header",
    read("/rooms", { headers: { ...FROM_NETWORK, "X-marker7": "1" } }),
  ],
  ["a query", read("/rooms?marker7=1", { headers: FROM_NETWORK })],
] as const) {
  test(`a found secret in the name of ${where} does not make the call an open one`, () => {
    const { file } = draft(
      read("/me", { headers: { Authorization: "Bearer marker7" } }),
      call
    );

    assert.equal(inCall(file, "get", "/rooms", "security"), undefined);
  });
}

test("a found secret that is an ordinary word takes no name out of the file", () => {
  const { file } = draft(
    read("/rooms?name=1", {
      headers: { Cookie: "tab=rooms; by=name", "X-Api-Key": "rooms" },
      response: { rooms: [{ name: "a" }] },
    })
  );

  assert.deepEqual(parametersOf(file, "get", "/rooms"), ["query name"]);
  assert.deepEqual(
    get(
      inCall(file, "get", "/rooms", "responses", "200"),
      "content",
      "application/json",
      "schema",
      "required"
    ),
    ["rooms"]
  );
});

test("a secret in the name of a program file is no part of a path", () => {
  const { text } = draft(
    read("/me", { headers: { Authorization: "Bearer markersecretwords" } }),
    read("/markersecretwords.php")
  );

  assert.ok(!text.includes("marker"));
});
