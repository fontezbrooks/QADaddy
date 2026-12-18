import assert from "node:assert/strict";
import { test } from "node:test";

import { correlate, isIdLike } from "../lib/correlate.ts";
import { isApiEntry, parseOrigins, toSteps } from "../lib/har.ts";
import {
  DEMO_ORIGIN,
  itemAt,
  loadEntries,
  loadSteps,
  loadWriteSteps,
  makeStep,
  responseId,
  there,
} from "./helpers.ts";

const UUID_A = "3f2b8c1e-9d4a-4b7f-8e21-5c6d7a8b9c0d";
const API = "https://api.test";

// ---------- har.ts ----------

test("keeps only fetch/XHR calls to the chosen origin, in the order they were sent", () => {
  const steps = toSteps(loadEntries().toReversed(), [DEMO_ORIGIN]);

  assert.equal(steps.length, 11);
  assert.ok(steps.every((step) => step.url.startsWith(`${DEMO_ORIGIN}/api/`)));
  assert.deepEqual(
    steps
      .filter((step) => step.method === "POST")
      .map((step) => new URL(step.url).pathname.split("/").length),
    [3, 3, 5]
  );
});

test("an empty origin list keeps fetch/XHR calls to every origin but still drops documents and fonts", () => {
  const steps = toSteps(loadEntries(), []);

  assert.equal(steps.length, 12);
  assert.ok(
    steps.some((step) => step.url.startsWith("https://analytics.example.com/"))
  );
});

test("drops CORS preflights and falls back to the response type when _resourceType is missing", () => {
  const entry = (overrides: Record<string, unknown>) => ({
    request: { method: "GET", url: `${API}/things` },
    response: { content: { mimeType: "application/json" } },
    ...overrides,
  });

  assert.equal(
    isApiEntry(
      entry({
        _resourceType: "fetch",
        request: { method: "OPTIONS", url: `${API}/things` },
      })
    ),
    false
  );
  assert.equal(isApiEntry(entry({})), true);
  assert.equal(
    isApiEntry(entry({ response: { content: { mimeType: "text/css" } } })),
    false
  );
});

test("decodes a base64 response body", () => {
  const [step] = toSteps([
    {
      _resourceType: "fetch",
      request: { method: "GET", url: `${API}/things`, headers: [] },
      response: {
        status: 200,
        content: {
          text: btoa('{"id":"é"}'.replace("é", "Ã©")),
          encoding: "base64",
        },
      },
    },
  ]);

  assert.equal(there(step, "the step").responseBody, '{"id":"é"}');
});

test("parses a comma or space separated origin list and reports what it cannot parse", () => {
  const result = parseOrigins(
    "http://localhost:3000/app, https://api.test  not-a-url"
  );

  assert.deepEqual(result, {
    origins: ["http://localhost:3000", "https://api.test"],
    invalid: ["not-a-url"],
  });
});

// ---------- isIdLike ----------

test("treats UUIDs, long numbers and opaque tokens as id-like", () => {
  for (const value of [
    UUID_A,
    UUID_A.toUpperCase(),
    "1234567",
    1_234_567,
    "507f1f77bcf86cd799439011",
    "V1StGXR8_Z5jdHi6B-myT",
    "eyJhbGciOi.eyJzdWIiOiIx.SflKxwRJSM5c",
  ]) {
    assert.equal(isIdLike(value), true, `expected id-like: ${value}`);
  }
});

test("skips booleans, small numbers, null and common words", () => {
  for (const value of [
    true,
    false,
    null,
    undefined,
    1,
    42,
    99_999,
    1.5,
    "1",
    "42",
    "true",
    "clock",
    "Boardroom",
    "Lobby clock",
    "America/Chicago",
    "administrator",
    "2026-12-10",
    "2026-12-10T14:12:00.000Z",
    "rtsp://10.0.0.5/stream1",
    "",
  ]) {
    assert.equal(isIdLike(value), false, `expected not id-like: ${value}`);
  }
});

// ---------- correlate ----------

test("links the demo chain: room id in the URL path and asset id in the JSON body", () => {
  const steps = loadWriteSteps();

  const { links, unlinked } = correlate(steps);

  assert.deepEqual(unlinked, []);
  assert.deepEqual(
    links.map(({ key, ...link }) => link),
    [
      {
        toStep: 2,
        where: "path",
        at: 3,
        toType: "string",
        value: responseId(itemAt(steps, 1)),
        fromStep: 1,
        fromPath: ["data", "id"],
        fromType: "string",
      },
      {
        toStep: 2,
        where: "body",
        at: ["assetId"],
        toType: "string",
        value: responseId(itemAt(steps, 0)),
        fromStep: 0,
        fromPath: ["data", "id"],
        fromType: "string",
      },
    ]
  );
  assert.equal(new Set(links.map((link) => link.key)).size, 2);
});

test("with list refreshes in between, still links to the response that first returned the id", () => {
  const steps = loadSteps();
  const posts = steps.flatMap((step, index) =>
    step.method === "POST" ? [index] : []
  );

  const { links } = correlate(steps);

  assert.deepEqual(
    links.map((link) => [
      link.toStep,
      link.where,
      link.fromStep,
      link.fromPath,
    ]),
    [
      [posts[2], "path", posts[1], ["data", "id"]],
      [posts[2], "body", posts[0], ["data", "id"]],
    ]
  );
});

test("links a query parameter and a nested numeric body field, keeping the value types", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/orders`,
      response: { order: { number: 20_261_210, ref: "ord_9f8e7d6c5b4a" } },
    }),
    makeStep({
      url: `${API}/shipments?order=ord_9f8e7d6c5b4a&page=1&active=true`,
    }),
    makeStep({
      method: "POST",
      url: `${API}/invoices`,
      body: {
        lines: [{ orderNumber: 20_261_210, quantity: 1, paid: true }],
        orderRef: "20261210",
      },
    }),
  ];

  const { links } = correlate(steps);

  assert.deepEqual(
    links.map(({ key, value, ...link }) => link),
    [
      {
        toStep: 1,
        where: "query",
        at: 0,
        toType: "string",
        fromStep: 0,
        fromPath: ["order", "ref"],
        fromType: "string",
      },
      {
        toStep: 2,
        where: "body",
        at: ["lines", 0, "orderNumber"],
        toType: "number",
        fromStep: 0,
        fromPath: ["order", "number"],
        fromType: "number",
      },
      {
        toStep: 2,
        where: "body",
        at: ["orderRef"],
        toType: "string",
        fromStep: 0,
        fromPath: ["order", "number"],
        fromType: "number",
      },
    ]
  );
});

test("never links booleans, small numbers or common words even when an earlier response holds them", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/rooms`,
      response: { id: 7, name: "Boardroom", active: true, count: 1 },
    }),
    makeStep({
      method: "POST",
      url: `${API}/rooms/7/assets?active=true`,
      body: { roomId: 7, name: "Boardroom", active: true, count: 1 },
    }),
  ];

  assert.deepEqual(correlate(steps), { links: [], unlinked: [], blocked: [] });
});

test("does not link a value to its own step or to a later response", () => {
  const steps = [
    makeStep({ url: `${API}/rooms/${UUID_A}`, response: { id: UUID_A } }),
    makeStep({ url: `${API}/rooms`, response: [{ id: UUID_A }] }),
  ];

  const { links, unlinked } = correlate(steps);

  assert.deepEqual(links, []);
  assert.deepEqual(
    unlinked.map(({ toStep, where, at, value }) => ({
      toStep,
      where,
      at,
      value,
    })),
    [{ toStep: 0, where: "path", at: 2, value: UUID_A }]
  );
});

test("ignores response and request bodies that are not JSON", () => {
  const steps = [
    { ...makeStep({ url: `${API}/page` }), responseBody: `<p>${UUID_A}</p>` },
    {
      ...makeStep({ method: "POST", url: `${API}/form` }),
      body: `id=${UUID_A}`,
    },
  ];

  assert.deepEqual(correlate(steps), { links: [], unlinked: [], blocked: [] });
});
