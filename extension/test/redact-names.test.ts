// A secret that was found, in the name of a header or of a cookie: a site can make such a name from a token.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { harEntry, itemAt, jwt, there } from "./helpers.ts";
import { API, opened, recordingOf, save } from "./redact-shared.ts";

const SECRETS = [
  ["a token", "MarkerAbcDefgh1234"],
  ["a token in small letters", "marker-abcdefgh-1234"],
  ["a token of digits", "471147471147"],
  ["a signed token", jwt({ sub: "marker", exp: 1_900_000_000 })],
] as const;

const signIn = (secret: string): Entry =>
  harEntry({
    url: `${API}/me`,
    headers: { Authorization: `Bearer ${secret}` },
  });
const withHeader = (name: string): Entry =>
  harEntry({ url: `${API}/rooms`, headers: { [name]: "1" } });
const withCookies = (sent: string, set: string): Entry =>
  harEntry({
    url: `${API}/rooms`,
    headers: { Cookie: sent },
    responseHeaders: { "Set-Cookie": set },
  });

/** The only request header of the second call of the saved file, and the header of its answer. */
const savedHeaders = (entries: Entry[]) => {
  const { request, response } = there(
    itemAt(opened(entries).entries, 1),
    "the second call"
  );
  return {
    sent: there(itemAt(request.headers ?? [], 0), "a request header"),
    got: (response?.headers ?? []).find(({ name }) => name === "Set-Cookie"),
  };
};

for (const [what, secret] of SECRETS) {
  for (const [how, written] of [
    ["as it is", secret],
    ["in small letters", secret.toLowerCase()],
  ] as const) {
    test(`${what} in the name of a header, written ${how}, is not in a saved file`, () => {
      const entries = [signIn(secret), withHeader(`X-${written}-Trace`)];

      const { text, removed } = save(entries);

      assert.ok(!text.toLowerCase().includes(secret.toLowerCase()));
      assert.equal(removed, 1);
      // What stands around it stays. Its letter case has no meaning in the name of a header.
      assert.match(savedHeaders(entries).sent.name, /^x-.+-trace$/iu);
    });
  }

  test(`${what} in the name of a cookie is not in a saved file`, () => {
    const name = `sid-${secret}`;
    const entries = [
      signIn(secret),
      withCookies(
        `theme=dark; ${name}=a1`,
        `${name}=a2; Path=/; HttpOnly\nlang=en; Path=/`
      ),
    ];

    const { text } = save(entries);
    const { sent, got } = savedHeaders(entries);

    assert.ok(!text.toLowerCase().includes(secret.toLowerCase()));
    // The same stand-in in both, so a script still sees that the answer sets the cookie that is sent.
    const inSent = /; (?<name>sid-[^=]+)/u.exec(sent.value)?.groups?.name;
    assert.ok(inSent);
    assert.ok(there(got, "Set-Cookie").value.startsWith(`${inSent}=`));
    assert.match(there(got, "Set-Cookie").value, /; Path=\/; HttpOnly\nlang=/u);
  });
}

// A page load is not saved: each call keeps the names of the cookies it handed out (_pageCookies).
const handedOut = (name: string): Entry[] => [
  harEntry({
    url: `${API}/home`,
    resourceType: "document",
    responseHeaders: { "Set-Cookie": `${name}=a1; Path=/` },
    mimeType: "text/html",
    text: "<html></html>",
  }),
  harEntry({
    url: `${API}/rooms`,
    second: 1,
    headers: { Cookie: `${name}=a1` },
  }),
];

for (const [what, secret] of SECRETS) {
  test(`${what} in the name of a cookie that a page load handed out is not in a saved file, also when it is opened and saved again`, () => {
    const entries = [signIn(secret), ...handedOut(`sid-${secret}`)];

    const saved = save(entries).text;
    const again = fromHar(saved);
    const rooms = there(itemAt(again.entries, 1), "the second call");
    const sent = there(itemAt(rooms.request.headers ?? [], 0), "the cookies");

    for (const text of [saved, toHar(again, { version: "1" }).text]) {
      assert.ok(!text.toLowerCase().includes(secret.toLowerCase()));
    }
    // The same stand-in as in the Cookie header, so the opened file still knows that the page load handed it out.
    assert.deepEqual(rooms._pageCookies, [sent.value.split("=")[0]]);
  });
}

test("a short code of digits that is the whole name of a header or a cookie is not in a saved file", () => {
  const entries = [
    signIn("471147"),
    withHeader("471147"),
    withCookies("a=1; 471147=1", "471147=2; Path=/"),
  ];

  assert.ok(!save(entries).text.includes("471147"));
});

test("two secrets in one name are both taken out, also when only one is written in small letters", () => {
  const signed = jwt({ sub: "marker" });
  const entries = [
    signIn("MarkerAbcDefgh1234"),
    signIn(signed),
    withHeader(`X-${signed}.markerabcdefgh1234`),
  ];

  const { text } = save(entries);

  assert.doesNotMatch(text, /markerabcdefgh1234/iu);
  assert.ok(!text.includes(signed));
});

test("a letter that only Unicode takes for a letter of the secret does not stop saving", () => {
  const entries = [
    signIn("markersabc1234"),
    withHeader("X-marker\u017Fabc1234"),
  ];

  assert.equal(savedHeaders(entries).sent.name, "X-marker\u017Fabc1234");
});

test("a signed token that stands only in the name of a header or a cookie is not in a saved file", () => {
  const token = jwt({ sub: "marker" });

  for (const entry of [
    withHeader(`X.${token}`),
    withCookies(`a.${token}=1`, `b.${token}=2`),
  ]) {
    assert.ok(!save([entry]).text.includes(token));
  }
});

test("names without a found secret stay as they are, also in a Cookie header that is not well-formed", () => {
  const cookies = "a=; =;  d = ; sid-Markers=;e";
  const entry = harEntry({
    url: `${API}/rooms`,
    headers: { "X-Marker-Abc": "1", "x-dark": "2", Cookie: cookies },
  });

  const { request } = there(
    itemAt(opened([signIn("MarkerAbcDefgh1234"), entry]).entries, 1),
    "the second call"
  );

  assert.deepEqual(
    (request.headers ?? []).map(({ name }) => name),
    ["X-Marker-Abc", "x-dark", "Cookie"]
  );
  // Only the last one is a value, and each value of a cookie is a secret.
  assert.ok(
    there(itemAt(request.headers ?? [], 2), "the cookies").value.startsWith(
      "a=; =;  d = ; sid-Markers=;"
    )
  );
});

test("with Redact secrets off the names stay", () => {
  const entries = [
    signIn("MarkerAbcDefgh1234"),
    withHeader("X-MarkerAbcDefgh1234"),
  ];

  const { text } = toHar(recordingOf(entries), { version: "1", redact: false });

  assert.ok(text.includes(`"X-MarkerAbcDefgh1234"`));
});
