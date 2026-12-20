// No value of a recording may be in its description of the API, nor in what is said about it. Every place of a call gets a value that can be
// searched for, plain and in each way that it can be written.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, openApiOf, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  jwt,
  loadActionEntries,
  loadApiKeyEntries,
  loadCsrfEntries,
  loadShareEntries,
} from "./helpers.ts";
import { draft, draftOf, inOrder, read } from "./openapi-shared.ts";
import {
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
