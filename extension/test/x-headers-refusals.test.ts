// What a header with "X-" says in the refusal test: whether it can be the sign-in, and whether it is taken away with it. An id says the
// same without "X-".

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";
import { API, BEARER, SIGN_IN, callsOf, made } from "./refusal-recordings.ts";

const HEX = "8f010317cd0958832135bbeb9b5434b83550416af56f65f1";

const read = (headers: Record<string, string>, second = 2): Entry =>
  harEntry({ url: `${API}/notes`, headers, second });

/** The call to /notes without sign-in that the test of `entries` sends. */
const refusedRead = (entries: Entry[]): string =>
  /await mustRefuse\(run, "no sign-in", call, async \(\) => \(await nobody\(\)\)\.get\(`\$\{BASE_URL\}\/notes`[\s\S]*?\);\n/u.exec(
    made(entries).text
  )?.[0] ?? "";

for (const [name, value] of [
  ["X-Session-Id", "recorded-7q"],
  ["X-Sid", "recorded-7q"],
  ["X-Signature", "recorded-7q"],
  ["X-Ticket", HEX],
  // named as an id, and all the same a secret by its name
  ["session-id", "recorded-7q"],
  ["api-key-id", "recorded-7q"],
  ["apikey", "recorded-7q"],
] as const) {
  test(`${name} can be the sign-in: a call with nothing else is tested without it`, () => {
    assert.deepEqual(callsOf([read({ [name]: value })]), [
      "no sign-in: GET /notes",
    ]);
    assert.ok(!refusedRead([read({ [name]: value })]).includes(name));
  });

  test(`${name} is taken away with the sign-in, and a plain header stays`, () => {
    const call = refusedRead([
      SIGN_IN,
      read({ ...BEARER, [name]: value, "X-Requested-With": "XMLHttpRequest" }),
    ]);

    assert.match(call, /"X-Requested-With": "XMLHttpRequest"/u);
    assert.ok(!call.includes(name), call);
  });

  test(`${name} that the sign-in call sent too belongs to the app, and stays`, () => {
    const signIn = {
      ...SIGN_IN,
      request: {
        ...SIGN_IN.request,
        headers: [...(SIGN_IN.request.headers ?? []), { name, value }],
      },
    };

    assert.ok(
      refusedRead([signIn, read({ ...BEARER, [name]: value })])
        .replaceAll('"', "")
        .includes(`${name}: QADADDY_${name.toUpperCase().replaceAll("-", "_")}`)
    );
  });
}

// Nobody is signed in with one of these. A test of such a call would name a page that is open to everybody as a hole.
for (const [name, value] of [
  ["X-CSRF-Token", HEX],
  ["X-XSRF-TOKEN", HEX],
  ["X-Request-Id", HEX],
  ["X-Trace-Id", HEX],
  ["X-Device-Id", HEX],
  ["X-ClientId", HEX],
  ["device-id", HEX],
  ["Device-ID", HEX],
  ["clientId", HEX],
  ["correlation-id", HEX],
  ["trace-id", HEX],
  ["X-Tenant-Id", "7d444840-9dc0-41d1-b245-5ffdce74fad2"],
  ["X-Idempotency-Key", "key-a"],
  ["X-Requested-With", "XMLHttpRequest"],
] as const) {
  test(`a call with nothing but ${name} was not sent signed in, so it is not tested`, () => {
    assert.deepEqual(callsOf([read({ [name]: value })]), []);
  });
}

for (const [name, variable] of [
  ["X-Device-Id", "QADADDY_X_DEVICE_ID"],
  ["device-id", "QADADDY_DEVICE_ID"],
] as const) {
  test(`${name} that is a variable stays in the call without sign-in, so that the site cannot refuse because of that`, () => {
    assert.ok(
      refusedRead([SIGN_IN, read({ ...BEARER, [name]: HEX })]).includes(
        `"${name}": ${variable}`
      )
    );
  });
}
