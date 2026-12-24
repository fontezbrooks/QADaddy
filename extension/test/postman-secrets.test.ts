// The collection holds the recorded secrets, as the scripts do, but no found secret is in what is said about it: the notes that the panel
// shows and that the command prints on stderr, and the description of the file, which repeats them.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, postmanOf, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  get,
  harEntry,
  loadApiKeyEntries,
  loadCsrfEntries,
  parse,
  recordedKey,
  recordedToken,
} from "./helpers.ts";
import { collectionOf } from "./postman-shared.ts";
import { API, post, recordingOf } from "./redact-shared.ts";

// Made up, and made so that no scanner takes one for a real secret.
const TOKEN = "marker-token-1a2b3c4d5e";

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
/** The collection of a recording that has its secrets, whose notes and description hold none of `secrets`. */
const said = (entries: Entry[], secrets: string[]) => {
  const made = collectionOf(entries);
  const description = String(get(made.file, "info", "description"));
  for (const secret of secrets) {
    assert.ok(!holds(made.notes.join("\n"), secret), `${secret} is in a note`);
    assert.ok(!holds(description, secret), `${secret} is in the description`);
  }
  return made;
};

test("the demo chains with a password, a CSRF token and an API key hold the recorded password, and say none of their secrets", () => {
  const csrf = said(loadCsrfEntries(), ["demo-password", recordedToken()]);
  const key = said(loadApiKeyEntries(), ["demo-password", recordedKey()]);

  assert.ok(holds(csrf.text, "demo-password"));
  assert.ok(holds(key.text, "demo-password"));
});

test("a secret in a path, in the name of a header, a field or a parameter is sent as recorded, and no note shows it", () => {
  const { items } = said(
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
  assert.equal(
    get(items[1], "request", "url"),
    `{{BASE_URL}}/invites/${TOKEN}/pages`
  );
});

test("a secret in the address of a call that is left out is hidden in its note, which still names the call", () => {
  const { notes } = said(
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

  assert.ok(
    notes.some((note) =>
      note.startsWith("2. Left out: POST /page/{recorded value} (")
    ),
    notes.join("\n")
  );
});

test("a secret that only a call of another address shows is hidden too", () => {
  const entries = [
    harEntry({
      url: "https://other.test/me",
      headers: { Authorization: `Bearer ${TOKEN}` },
      second: 1,
    }),
    harEntry({ url: `${API}/rooms`, second: 2 }),
    harEntry({
      method: "POST",
      url: `${API}/log/${TOKEN}/x`,
      headers: { "Next-Action": "abc" },
      body: "[]",
      second: 3,
    }),
  ];
  const { notes } = postmanOf({ ...recordingOf(entries), origins: [API] });

  assert.ok(
    notes.some((note) =>
      note.startsWith("2. Left out: POST /log/{recorded value}/x (")
    ),
    notes.join("\n")
  );
});

test("a file saved with its secrets gives the collection of the recording that the panel has, byte for byte", () => {
  const recording = recordingOf(loadCsrfEntries());
  const saved = fromHar(
    toHar(recording, { version: "0.1.0", redact: false }).text
  );

  assert.equal(postmanOf(saved).text, postmanOf(recording).text);
  assert.ok(parse(postmanOf(saved).text));
});

/** A Server Action that sends the token in its path and its header: the collection leaves it out and names it. */
const action = (second: number): Entry =>
  harEntry({
    method: "POST",
    url: `${API}/page/${TOKEN}`,
    headers: { "Next-Action": "abc", Authorization: `Bearer ${TOKEN}` },
    body: "[]",
    second,
  });

/** The message of the Error that postmanOf throws for these calls, or "" when it throws none. */
const failureOf = (entries: Entry[]): string => {
  try {
    postmanOf(recordingOf(entries));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
};

test("when no call can be sent, the message that says why hides the secrets too (Codex P1 on PR 104)", () => {
  const message = failureOf([action(1)]);

  assert.match(message, /POST \/page\/\{recorded value\}/u);
  assert.ok(!holds(message, TOKEN), message);
});

test("a secret that stays only in a path makes the collection one that holds secrets (Codex P2 on PR 104)", () => {
  const { hasSecrets, text } = postmanOf(
    recordingOf([
      action(1),
      harEntry({ url: `${API}/invites/${TOKEN}/pages`, second: 2 }),
    ])
  );

  assert.ok(text.includes(TOKEN));
  assert.equal(hasSecrets, true);
});

test("a short secret of digits is hidden where it is a whole part of an address, as the clean-up replaces it (Codex P2 on PR 104)", () => {
  const digits = "73914852";
  const { notes } = said(
    [
      harEntry({ url: `${API}/rooms`, second: 1 }),
      harEntry({
        method: "POST",
        url: `${API}/page/${digits}/x${digits}`,
        headers: { "Next-Action": "abc", Authorization: `Bearer ${digits}` },
        body: "[]",
        second: 2,
      }),
    ],
    []
  );

  assert.ok(
    notes.some((note) =>
      note.startsWith(`2. Left out: POST /page/{recorded value}/x${digits} (`)
    ),
    notes.join("\n")
  );
});

test("a short password that a path names is hidden in the notes, and makes the collection one that holds secrets (Codex P2 on PR 104)", () => {
  const short = "hunter";
  const { notes } = said(
    [
      harEntry({ url: `${API}/rooms`, second: 1 }),
      harEntry({
        method: "POST",
        url: `${API}/page/password=${short}`,
        headers: { "Next-Action": "abc" },
        body: "[]",
        second: 2,
      }),
    ],
    []
  );
  const kept = postmanOf(
    recordingOf([harEntry({ url: `${API}/x/password=${short}` })])
  );

  assert.ok(
    notes.some((note) =>
      note.startsWith("2. Left out: POST /page/password={recorded value} (")
    ),
    notes.join("\n")
  );
  assert.ok(kept.text.includes(short));
  assert.equal(kept.hasSecrets, true);
});
