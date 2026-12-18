// What the recordings in fixtures/ hold. These tests check no code: they make sure that a recording still has in it what the other tests
// take from it, also after it was recorded again (demo/README.md, "Re-record the fixtures").

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Entry, Step } from "../lib/types.ts";
import {
  get,
  headerValues,
  isDemoWrite,
  isKeyCreate,
  isSignIn,
  isTokenCall,
  itemAt,
  loadActionEntries,
  loadActionSteps,
  loadApiKeySteps,
  loadCsrfSteps,
  loadCsrfWriteSteps,
  loadDemoEntries,
  loadDemoSteps,
  loadDemoWriteSteps,
  loadShareSteps,
  parse,
  recordedKey,
  recordedToken,
  responseId,
  sendsApiKey,
  stringOf,
  there,
} from "./helpers.ts";

const SHA256_HEX = /^[0-9a-f]{64}$/u;
const pathOf = (step: Step): string => new URL(step.url).pathname;
// A step in words, with a "*" for each id: "POST /api/rooms/*/assets".
const callOf = (step: Step): string =>
  `${step.method} ${pathOf(step).replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "*")}`;
const answerOf = (step: Step): unknown => parse(String(step.responseBody));

for (const [name, load] of Object.entries({
  "demo-signin": loadDemoSteps,
  "demo-csrf": loadCsrfSteps,
  "demo-api-key": loadApiKeySteps,
  "demo-share": loadShareSteps,
  "demo-action": loadActionSteps,
})) {
  test(`fixture ${name}: the first API call is the sign-in, and it worked`, () => {
    const first = itemAt(load(), 0);

    assert.deepEqual([isSignIn(first), first.status], [true, 200]);
  });
}

// ---------- demo-signin ----------

test("fixture demo-signin: the sign-in sends the password of the demo user, and its answer holds a token", () => {
  const signIn = itemAt(loadDemoSteps(), 0);

  // printed in demo/README.md, so no secret
  assert.equal(get(parse(String(signIn.body)), "password"), "demo-password");
  assert.equal(typeof get(answerOf(signIn), "token"), "string");
});

test("fixture demo-signin: the answer to the sign-in sets the session cookie, which no script of the page can read", () => {
  const entry = there(
    loadDemoEntries().find(({ request }) =>
      request.url.endsWith("/api/auth/sign-in/email")
    ),
    "the sign-in entry"
  );

  const lines = there(
    there(entry.response, "its response").headers,
    "its headers"
  )
    .filter(({ name }) => name.toLowerCase() === "set-cookie")
    .map(({ value }) => value);

  assert.match(
    lines.join("\n"),
    /better-auth\.session_token=[^;]+;.*HttpOnly/iu
  );
});

test("fixture demo-signin: the three writes make a clock, make a room and put the clock into the room", () => {
  assert.deepEqual(
    loadDemoWriteSteps().map((step) => [callOf(step), step.status]),
    [
      ["POST /api/assets", 201],
      ["POST /api/rooms", 201],
      ["POST /api/rooms/*/assets", 201],
    ]
  );
});

test("fixture demo-signin: each write was sent with the session cookie", () => {
  for (const step of loadDemoWriteSteps()) {
    assert.match(
      headerValues(step, "cookie").join(","),
      /better-auth\.session_token=/u
    );
  }
});

test("fixture demo-signin: two or three entries are no API calls, and none of those has a body", () => {
  const isApi = ({ _resourceType: type }: Entry): boolean =>
    type === "fetch" || type === "xhr";

  const noise = loadDemoEntries().filter((entry) => !isApi(entry));

  assert.ok(
    noise.length === 2 || noise.length === 3,
    `${noise.length} entries`
  );
  assert.deepEqual(
    noise.filter(
      ({ response }) =>
        there(there(response, "its response").content, "its content").text !==
        undefined
    ),
    []
  );
});

// ---------- demo-csrf ----------

test("fixture demo-csrf: the token is asked for once, before the first call that sends it", () => {
  const steps = loadCsrfSteps();

  assert.equal(steps.filter(isTokenCall).length, 1);
  assert.ok(
    steps.findIndex(isTokenCall) <
      steps.findIndex((step) => headerValues(step, "x-csrf-token").length > 0)
  );
});

test("fixture demo-csrf: the token is 64 hex digits", () => {
  assert.match(recordedToken(), SHA256_HEX);
});

test("fixture demo-csrf: each of the three writes made a record and sent the token", () => {
  const token = recordedToken();

  assert.deepEqual(
    loadCsrfWriteSteps().map((step) => [
      step.status,
      headerValues(step, "x-csrf-token"),
    ]),
    Array.from({ length: 3 }, () => [201, [token]])
  );
});

test("fixture demo-csrf: no read and no sign-in sent the token", () => {
  const others = loadCsrfSteps().filter(
    (step) => step.method === "GET" || isSignIn(step)
  );

  assert.deepEqual(
    others
      .filter((step) => headerValues(step, "x-csrf-token").length > 0)
      .map(callOf),
    []
  );
});

// ---------- demo-api-key ----------

/** The calls from the first one that sends the key on. */
const stepsWithKey = (): Step[] => {
  const steps = loadApiKeySteps();
  return steps.slice(steps.findIndex(sendsApiKey));
};

test("fixture demo-api-key: one key is created, before the first call that sends it", () => {
  const steps = loadApiKeySteps();

  assert.equal(steps.filter(isKeyCreate).length, 1);
  assert.ok(steps.findIndex(isKeyCreate) < steps.findIndex(sendsApiKey));
});

test("fixture demo-api-key: the key is 64 hex digits, which correlate.ts links by itself", () => {
  assert.match(recordedKey(), SHA256_HEX);
});

test("fixture demo-api-key: each of the three writes made a record", () => {
  assert.deepEqual(
    loadApiKeySteps()
      .filter(isDemoWrite)
      .map(({ status }) => status),
    [201, 201, 201]
  );
});

test("fixture demo-api-key: from its first use on, every call sends the key", () => {
  const key = recordedKey();

  assert.deepEqual(
    stepsWithKey()
      .filter((step) => headerValues(step, "x-api-key").join(",") !== key)
      .map(callOf),
    []
  );
});

test("fixture demo-api-key: no call with the key sends a cookie or a CSRF token too", () => {
  assert.deepEqual(
    stepsWithKey().flatMap((step) => [
      ...headerValues(step, "cookie"),
      ...headerValues(step, "x-csrf-token"),
    ]),
    []
  );
});

test("fixture demo-api-key: no answer to a call with the key sets a cookie", () => {
  assert.deepEqual(
    stepsWithKey().flatMap(({ setCookies }) => setCookies),
    []
  );
});

// ---------- demo-share ----------

const SHARE_CALLS = [
  "POST /api/assets",
  "POST /api/rooms",
  "POST /api/rooms/*/assets",
  "POST /api/rooms/*/invites",
  "GET /api/rooms/*/invites/*",
  "DELETE /api/rooms/*/invites/*",
];
const shareStep = (call: string): Step =>
  there(
    loadShareSteps().find((step) => callOf(step) === call),
    call
  );
const shareIds = () => ({
  asset: responseId(shareStep("POST /api/assets")),
  room: responseId(shareStep("POST /api/rooms")),
  invite: responseId(shareStep("POST /api/rooms/*/invites")),
});

test("fixture demo-share: its six calls are made once each, in this order", () => {
  assert.deepEqual(
    loadShareSteps()
      .map(callOf)
      .filter((call) => SHARE_CALLS.includes(call)),
    SHARE_CALLS
  );
});

test("fixture demo-share: the clock, the room and the invite have an id of their own", () => {
  const ids = Object.values(shareIds());

  assert.equal(new Set(ids).size, 3);
});

test("fixture demo-share: the clock is put into the room by its id", () => {
  assert.deepEqual(parse(String(shareStep("POST /api/rooms/*/assets").body)), {
    assetId: shareIds().asset,
  });
});

test("fixture demo-share: the invite is made below the room, and its answer names the room", () => {
  const { room } = shareIds();

  const make = shareStep("POST /api/rooms/*/invites");

  assert.deepEqual(
    [pathOf(make), get(answerOf(make), "data", "roomId")],
    [`/api/rooms/${room}/invites`, room]
  );
});

test("fixture demo-share: the invite is read and taken back by its own id, below its room", () => {
  const { room, invite } = shareIds();

  const last = [
    shareStep("GET /api/rooms/*/invites/*"),
    shareStep("DELETE /api/rooms/*/invites/*"),
  ];

  assert.deepEqual(
    last.map((step) => [pathOf(step), step.status]),
    Array.from({ length: 2 }, () => [
      `/api/rooms/${room}/invites/${invite}`,
      200,
    ])
  );
});

// ---------- demo-action ----------

const isAction = (step: Step): boolean =>
  headerValues(step, "next-action").length > 0;
const action = (): Step =>
  there(loadActionSteps().find(isAction), "the Server Action");

test("fixture demo-action: one call is a Server Action, a POST to the page that worked", () => {
  const actions = loadActionSteps().filter(isAction);

  assert.deepEqual(
    actions.map((step) => [callOf(step), step.status]),
    [["POST /", 200]]
  );
});

test("fixture demo-action: Chrome calls the Server Action a fetch, like a JSON call, and its answer is text/x-component", () => {
  const entry = there(
    loadActionEntries().find(({ request }) =>
      there(request.headers, "its headers").some(
        ({ name }) => name.toLowerCase() === "next-action"
      )
    ),
    "the entry of the action"
  );

  assert.deepEqual(
    [entry._resourceType, entry.response?.content?.mimeType],
    ["fetch", "text/x-component"]
  );
});

test("fixture demo-action: the id of the Server Action is 42 hex digits", () => {
  assert.match(
    headerValues(action(), "next-action").join(","),
    /^[0-9a-f]{42}$/u
  );
});

test("fixture demo-action: the body of the Server Action is the room and its new name in the encoding of React", () => {
  const room = responseId(
    there(
      loadActionSteps().find((step) => callOf(step) === "POST /api/rooms"),
      "the call that makes the room"
    )
  );

  const body = stringOf(action().body, "its body");

  assert.match(
    headerValues(action(), "content-type").join(","),
    /^multipart\/form-data; boundary=/u
  );
  assert.ok(
    body.includes(`["${room}","$K1"]`) && body.includes('name="_1_name"'),
    "renameRoom(roomId, formData)"
  );
});

test("fixture demo-action: the answer to the Server Action is a stream of rows of React, with the new name in it", () => {
  assert.match(
    stringOf(action().responseBody, "its answer"),
    /^0:\{.*\}\n1:\{"name":"Main boardroom"\}\n$/u
  );
});
