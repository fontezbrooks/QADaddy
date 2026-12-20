// The choices of a person in a saved file: no found secret is in them, and each one still fits its call when the file is opened again.

import assert from "node:assert/strict";
import { test } from "node:test";

import { addEvents } from "../lib/actions.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
  typedValues,
} from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { click, fill, open, recordingOf, save } from "./action-events.ts";
import { get, harEntry, itemAt, jwt, parse } from "./helpers.ts";
import { API } from "./redact-shared.ts";

const TOKEN = "MarkerAbcDefgh1234";
const WORDS = "marker-secret-words";
const SIGNED = jwt({ sub: "marker", exp: 1_900_000_000 });
const SECRETS = [
  ["a token", TOKEN],
  ["a token that looks like words", WORDS],
  ["a token of digits", "471147471147"],
  ["a short code of digits", "471147"],
  ["a signed token", SIGNED],
] as const;

const signIn = (secret: string): Entry =>
  harEntry({
    url: `${API}/me`,
    headers: { Authorization: `Bearer ${secret}` },
    response: { room: "made-up-room-1a2b3c" },
  });
const openRooms = click(0, "Open", {
  locator: { by: "role", role: "button", name: "Open" },
});
const bearer = (secret: string) => ({ Authorization: `Bearer ${secret}` });
const opened = (recording: Recording): Recording =>
  fromHar(save(recording).text);
const choicesIn = (recording: Recording): string =>
  JSON.stringify(get(parse(save(recording).text), "log", "_QADaddy"));
const playwright = (recording: Recording): string => {
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS.playwright(steps, activeLinks, {
    skipFields: recording.skipFields,
  });
};
/** The names of the fields in the answer of the second call, each with the one under it. */
const fieldsIn = (recording: Recording): string[] =>
  Object.entries(
    JSON.parse(recording.entries[1]?.response?.content?.text ?? "{}").data
  ).map(
    ([name, value]) => `data.${name}.${Object.keys(value ?? {}).join(",")}`
  );

// ---------- fields not to check ----------

for (const [what, secret] of SECRETS) {
  test(`${what} in the name of a field not to check is not in a saved file, and the path is the one of the saved answer`, () => {
    const recording = recordingOf(
      [
        signIn(secret),
        harEntry({
          url: `${API}/rooms`,
          response: { data: { [secret]: { url: "a" } } },
        }),
      ],
      { skipFields: [`data.${secret}.url`, "data.list[].image"] }
    );

    const again = opened(recording);

    assert.ok(!save(recording).text.includes(secret));
    assert.deepEqual(again.skipFields, [
      ...fieldsIn(again),
      "data.list[].image",
    ]);
    assert.doesNotMatch(playwright(again), /"?url"?: ["']string/u);
  });
}

test("a secret inside the name of a field not to check is replaced too, also in a list", () => {
  const { skipFields } = opened(
    recordingOf([signIn(TOKEN)], {
      skipFields: [`list[].a-${TOKEN}-b[].url`],
    })
  );

  assert.deepEqual(skipFields, ["list[].a-qadaddy-redacted-1-b[].url"]);
});

test("the browser test of a recording leaves out the same fields as that of its saved file", () => {
  const code = "471147471147";
  const recording = recordingOf(
    [
      signIn(code),
      harEntry({
        url: `${API}/rooms`,
        response: { [`a${code}b`]: "x", near: "y" },
        second: 1,
      }),
    ],
    { skipFields: [`a${code}b`], actions: [openRooms] }
  );

  const { text } = browserTest(recording);

  assert.match(text, /test\.step\(/u);
  assert.equal(text, browserTest(opened(recording)).text);
  assert.doesNotMatch(text, /471147|9000000/u);
  assert.match(text, /near/u);
});

// ---------- calls not to check ----------

for (const [what, secret] of SECRETS) {
  for (const mark of ["", "no sign-in: "]) {
    test(`${what} in a call not to check${mark === "" ? "" : ", for one kind only,"} is not in a saved file, and the call stays open`, () => {
      const recording = recordingOf(
        [
          signIn(secret),
          harEntry({
            url: `${API}/share/${secret}/page`,
            headers: bearer(secret),
          }),
          harEntry({ url: `${API}/share/other`, headers: bearer(secret) }),
        ],
        {
          refusals: {
            statuses: { noSignIn: [401] },
            openCalls: [
              `${mark}${/\d/u.test(secret) ? "GET /share/*/page" : `GET /share/${secret}/page`}`,
            ],
          },
        }
      );
      const again = opened(recording);

      assert.ok(!choicesIn(recording).includes(secret));
      assert.deepEqual(again.refusals.statuses, { noSignIn: [401] });
      const { calls, notes } = refusalTest(again);
      assert.deepEqual(
        calls.map(({ index }) => index),
        refusalTest(recording).calls.map(({ index }) => index)
      );
      assert.ok(!calls.some(({ index }) => index === 1));
      assert.ok(calls.some(({ index }) => index === 2));
      assert.ok(!notes.some((note) => note.includes("fits no call")));
    });
  }
}

test("a secret in the operation of a GraphQL call not to check is replaced as in the call", () => {
  const operationName = `Load${TOKEN}`;
  const recording = recordingOf(
    [
      signIn(TOKEN),
      harEntry({
        method: "POST",
        url: `${API}/graphql`,
        headers: bearer(TOKEN),
        body: { operationName, query: `query ${operationName} { a }` },
        response: { data: { a: 1 } },
      }),
    ],
    {
      refusals: {
        statuses: {},
        openCalls: [`POST /graphql ${operationName}`],
      },
    }
  );
  const again = opened(recording);

  assert.ok(!save(recording).text.includes(TOKEN));
  assert.deepEqual(
    refusalTest(again).calls.map(({ index }) => index),
    [0]
  );
  assert.deepEqual(refusalTest(again).notes, refusalTest(recording).notes);
});

test("a call not to check that fits no call is cleaned too, and the refusal test still says that it fits none", () => {
  const recording = recordingOf(
    [signIn(WORDS), harEntry({ url: `${API}/rooms`, headers: bearer(WORDS) })],
    {
      refusals: {
        statuses: {},
        openCalls: [`GET /gone/${WORDS}`, `GET /gone/${SIGNED}/a`],
      },
    }
  );

  assert.doesNotMatch(choicesIn(recording), /marker|eyJhbGci/u);
  assert.equal(
    refusalTest(opened(recording)).notes.filter((note) =>
      note.includes("fits no call")
    ).length,
    2
  );
});

// ---------- links, typed values and addresses ----------

for (const [what, secret] of SECRETS) {
  test(`a link into a field with ${what} as its name stays unticked after saving`, () => {
    const entries = [
      signIn(secret),
      harEntry({
        method: "POST",
        url: `${API}/rooms`,
        body: { [secret]: [{ room: "made-up-room-1a2b3c" }] },
      }),
    ];
    const link = itemAt(chainOf(recordingOf(entries)).links, 0);
    assert.ok(link.key.includes(secret));
    const recording = recordingOf(entries, { untickedLinks: [link.key] });
    const again = opened(recording);

    assert.ok(!save(recording).text.includes(secret));
    assert.equal(chainOf(again).links.length, 1);
    assert.equal(chainOf(again).activeLinks.length, 0);
  });
}

test("a typed value with a secret in it stays ticked after saving", () => {
  const code = "471147471147";
  const value = `Room ${code} b`;
  const entries = [
    harEntry({ url: `${API}/me`, response: { accessToken: code } }),
    harEntry({
      method: "POST",
      url: `${API}/rooms`,
      body: { name: value },
      second: 1,
    }),
  ];
  const recording = recordingOf(entries, {
    uniqueValues: [value],
    actions: addEvents([], [open(0), fill(0.5, "Name", value)]),
  });
  assert.equal(
    typedValues(recording).filter(({ isTicked }) => isTicked).length,
    1
  );

  const again = opened(recording);

  assert.ok(!save(recording).text.includes(code));
  assert.equal(typedValues(again).filter(({ isTicked }) => isTicked).length, 1);
});

test("a secret in an address to keep that no call has is not in a saved file", () => {
  const origins = [API, `https://${TOKEN.toLowerCase()}.example.test`];
  const recording = recordingOf([signIn(TOKEN)], { origins });

  const again = opened(recording);

  assert.ok(!save(recording).text.toLowerCase().includes(TOKEN.toLowerCase()));
  assert.equal(again.origins[0], API);
  assert.equal(again.origins.length, 2);
  assert.equal(chainOf(again).steps.length, 1);
});

test("an address to keep stays as its calls have it, because the addresses of calls are not cleaned", () => {
  const site = `https://${WORDS}.example.test`;
  const recording = recordingOf(
    [harEntry({ url: `${site}/me`, headers: bearer(WORDS) })],
    { origins: [site] }
  );

  assert.deepEqual(opened(recording).origins, [site]);
  assert.equal(chainOf(opened(recording)).steps.length, 1);
});

// ---------- what stays ----------

test("choices without a found secret are saved as they are, and so are all of them with the secrets kept", () => {
  const choices = {
    origins: [API],
    skipFields: ["data.image", "list[].a.b", "the response", "a,b", ""],
    refusals: {
      statuses: { noToken: [419] },
      openCalls: ["GET  /rooms ", "other user: GET /rooms/*", "GET /a%2Cb/é"],
    },
  };
  const plain = opened(recordingOf([signIn(TOKEN)], choices));
  const secret = {
    ...choices,
    skipFields: [TOKEN],
    refusals: { statuses: {}, openCalls: [`GET /${TOKEN}`] },
  };
  const kept = fromHar(
    save(recordingOf([signIn(TOKEN)], secret), { redact: false }).text
  );

  for (const [got, wanted] of [
    [plain, choices],
    [kept, secret],
  ] as const) {
    assert.deepEqual(got.origins, wanted.origins);
    assert.deepEqual(got.skipFields, wanted.skipFields);
    assert.deepEqual(got.refusals, wanted.refusals);
  }
});
