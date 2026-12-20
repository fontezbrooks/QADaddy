// No found secret is in the collection or in what is said about it, also when the recording still has them.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, postmanOf, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  harEntry,
  loadApiKeyEntries,
  loadCsrfEntries,
  recordedKey,
  recordedToken,
} from "./helpers.ts";
import { collectionOf, variablesIn } from "./postman-shared.ts";
import { API, FORM, post, recordingOf } from "./redact-shared.ts";

// Made up, and made so that no scanner takes one for a real secret.
const TOKEN = "marker-token-1a2b3c4d5e";
const PASSWORD = 'marker "pass" wörd';

/** Each way that a value can stand in the file or in a message. */
const formsOf = (value: string): string[] => {
  const quoted = JSON.stringify(value).slice(1, -1);
  return [
    value,
    quoted,
    JSON.stringify(quoted).slice(1, -1),
    encodeURIComponent(value),
    new URLSearchParams([["", value]]).toString().slice(1),
    Buffer.from(value).toString("base64").replace(/[=]+$/u, ""),
    Buffer.from(value).toString("hex"),
  ];
};
const holds = (text: string, secret: string): boolean =>
  formsOf(secret).some((form) => text.includes(form));
/** The collection of a recording that has its secrets, in which none of `secrets` may stand, nor in its notes. */
const clean = (entries: Entry[], secrets: string[]) => {
  const recorded = toHar(recordingOf(entries), {
    version: "0.1.0",
    redact: false,
  }).text;
  const made = collectionOf(entries);
  for (const secret of secrets) {
    assert.ok(holds(recorded, secret), "the search finds it where it is");
    assert.ok(!holds(made.text, secret), `${secret} is in the collection`);
    assert.ok(!holds(made.notes.join("\n"), secret), `${secret} is in a note`);
  }
  return made;
};

test("each secret that the scripts read from the environment is a variable with that name and no value", () => {
  const { file } = clean(
    [
      post("/login", { email: "jane@example.com", password: PASSWORD }),
      post("/form", `password=${encodeURIComponent(PASSWORD)}&x=1`, {
        type: FORM,
      }),
      harEntry({
        url: `${API}/me?api_key=${TOKEN}`,
        headers: {
          Authorization: `Bearer ${TOKEN}-2`,
          Cookie: "sid=marker-cookie-9",
        },
      }),
    ],
    [PASSWORD, TOKEN, `${TOKEN}-2`, "marker-cookie-9"]
  );

  assert.deepEqual(variablesIn(file), {
    BASE_URL: API,
    QADADDY_AUTHORIZATION: "",
    QADADDY_COOKIE: "",
    QADADDY_EMAIL: "jane@example.com",
    QADADDY_PASSWORD: "",
    QADADDY_API_KEY: "",
    qadaddy_open: "",
  });
});

test("the demo chains with a password, a CSRF token and an API key give a file without them", () => {
  clean(loadCsrfEntries(), ["demo-password", recordedToken()]);
  clean(loadApiKeyEntries(), ["demo-password", recordedKey()]);
});

test("a secret in a path, in the name of a header, a field or a parameter is not in the file, and the notes name the step", () => {
  const { notes, items } = clean(
    [
      harEntry({
        url: `${API}/me`,
        headers: { Authorization: `Bearer ${TOKEN}` },
        second: 1,
      }),
      harEntry({ url: `${API}/invites/${TOKEN}/pages`, second: 2 }),
      harEntry({
        url: `${API}/a`,
        headers: { [`X-${TOKEN}`]: "1" },
        second: 3,
      }),
      post("/b", { [TOKEN]: 1 }, { second: 4 }),
      harEntry({ url: `${API}/c?${TOKEN}=1`, second: 5 }),
    ],
    [TOKEN]
  );

  assert.equal(items.length, 5);
  for (const step of [2, 4, 5]) {
    assert.ok(
      notes.some((note) =>
        note.startsWith(`Step ${step} sends a stand-in for a secret`)
      ),
      `step ${step}`
    );
  }
  assert.ok(
    notes.some((note) => /^Step 3: The header .* is not sent/u.test(note))
  );
});

test("a secret in the text of a call that is left out or in an answer is in no note, name or description", () => {
  clean(
    [
      harEntry({
        url: `${API}/me`,
        headers: { Authorization: `Bearer ${TOKEN}` },
        response: { hint: TOKEN },
        second: 1,
      }),
      harEntry({
        method: "POST",
        url: `${API}/page/${TOKEN}`,
        headers: { "Next-Action": "abc" },
        body: "[]",
        second: 2,
      }),
      post("/log", `a {{BASE_URL}} ${TOKEN}`, {
        type: "text/plain",
        second: 3,
      }),
      post("/graphql", { operationName: TOKEN, query: "{a}" }, { second: 4 }),
    ],
    [TOKEN]
  );
});

test("a secret that only a call of another address shows is found too", () => {
  const entries = [
    harEntry({
      url: "https://other.test/me",
      headers: { Authorization: `Bearer ${TOKEN}` },
      second: 1,
    }),
    harEntry({ url: `${API}/log/${TOKEN}/x`, second: 2 }),
  ];
  const { text } = postmanOf({ ...recordingOf(entries), origins: [API] });

  assert.ok(!holds(text, TOKEN));
});

test("a recording that was cleaned and one with its secrets give the same file", () => {
  const recording = recordingOf(loadCsrfEntries());
  const open = (redact: boolean) =>
    postmanOf(fromHar(toHar(recording, { version: "0.1.0", redact }).text));

  assert.deepEqual(open(true), open(false));
});
