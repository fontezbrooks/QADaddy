// No secret may stand in the file for an AI tool, wherever the answer, the recording or the error has it. Each run here goes through the tool as a
// person starts it. The rules one by one are in hide.test.ts. All secrets are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromHar } from "../../extension/lib/recording.ts";
import { jwt } from "../../extension/test/helpers.ts";
import { describeFailure, hiderOf, writeFailures } from "../failure.ts";
import {
  CHAIN,
  LIVE_TOKEN,
  PASSWORD,
  TOKEN,
  asRecorded,
  call,
  fileOf,
  harOf,
  runAgainst,
  section,
  thirdIs,
} from "./failing.ts";
import type { Answered, Asked } from "./failing.ts";

const hex = (code: number, length: number): string =>
  code.toString(16).padStart(length, "0");
const escapeEach = (text: string, write: (code: number) => string): string =>
  [...text].map((sign) => write(sign.codePointAt(0) ?? 0)).join("");
const percent = (sign: string): string =>
  `%${hex(sign.codePointAt(0) ?? 0, 2)}`;
const percentAll = (text: string): string =>
  text.replaceAll(/[^a-z0-9]/giu, percent);
const NEW = "n3w-T0k3n-kqp456wvu654";
/** Every sequence of base64 signs of a text, decoded from each place where it can begin. */
const decoded = (text: string): string[] =>
  (text.match(/[\w+/=-]{8,}/gu) ?? []).flatMap((piece) =>
    [0, 1, 2, 3].map((from) =>
      Buffer.from(piece.slice(from), "base64").toString("latin1")
    )
  );
/** Fails when a middle part of one of `secrets` can be read in `text`, as it is or in base64. */
const hasNone = (text: string, secrets: string[]): void => {
  const readings = [text, decodeURIComponent(text.replaceAll("%", "%25"))];
  for (const secret of secrets) {
    const part = secret.slice(3, -3);
    assert.ok(part.length >= 6);
    for (const reading of [...readings, ...decoded(text)]) {
      assert.ok(!reading.includes(part), `${part} in ${reading}`);
    }
  }
};
const RAW = { redact: false };
const ALL = [PASSWORD, TOKEN, LIVE_TOKEN, NEW, "recorded-pass-1"];

test("the search finds a secret that is planted, as it is and in base64", () => {
  const inBase64 = Buffer.from(`x ${NEW} y`).toString("base64");
  for (const planted of [NEW, inBase64]) {
    assert.throws(() => hasNone(`a ${planted} b`, [NEW]));
  }
});

const LEAKS: [what: string, answered: Answered][] = [
  ["in a field", { body: { accessToken: NEW } }],
  ["in a field with a plain name", { body: { note: NEW } }],
  [
    "in a header and again in the answer",
    { headers: { "X-Auth-Token": NEW }, body: { seen: NEW } },
  ],
  [
    "in a cookie and again in the answer",
    {
      headers: { "Set-Cookie": `sid=${NEW}; HttpOnly` },
      body: { session: `s:${NEW}.abc` },
    },
  ],
  ["inside a longer text", { body: { message: `Use ${NEW} now.` } }],
  [
    "in base64",
    { body: { blob: Buffer.from(`{"t":"${NEW}"}`).toString("base64") } },
  ],
  [
    "in a plain text",
    { headers: { "Content-Type": "text/plain" }, body: `new key ${NEW}` },
  ],
  ["in a link", { body: { next: `https://example.com/join/${NEW}` } }],
];
for (const [what, answered] of LEAKS) {
  test(`a new token of this run is not in the file: ${what}`, async () => {
    const text = fileOf(
      await runAgainst(thirdIs({ status: 400, ...answered }))
    );

    hasNone(text, ALL);
    assert.match(section(text, 3), /redacted-\d+-/u);
  });
}

/** An API that gives back what it was sent. */
const echo = ({ headers, path: url }: Asked): Answered | undefined =>
  url.startsWith("/api/rooms/")
    ? {
        status: 401,
        body: {
          got: headers.authorization,
          message: `Wrong password ${PASSWORD}`,
          url: `/retry?p=${encodeURIComponent(PASSWORD)}`,
          basic: Buffer.from(`demo:${PASSWORD}`).toString("base64"),
        },
      }
    : undefined;

test("an answer that repeats the password, the token of the sign-in and the header it was sent shows none of them", async () => {
  const text = fileOf(await runAgainst(asRecorded(echo)));

  hasNone(text, ALL);
  assert.ok(!text.includes(encodeURIComponent(PASSWORD)));
  assert.match(
    section(text, 3),
    /"message": "Wrong password redacted-QADADDY_PASSWORD"/u
  );
  assert.match(section(text, 3), /"got": "Bearer redacted-\d+-text"/u);
});

test("what came in an answer to an earlier step is known as a secret in a later one", async () => {
  const short = "Xk7pQ2";
  const text = fileOf(
    await runAgainst(
      asRecorded(({ path: url }) => {
        if (url === "/api/sign-in") {
          return {
            headers: { "Set-Cookie": `sid=${short}; Path=/` },
            body: { token: LIVE_TOKEN, user: { id: 7, name: "Demo" } },
          };
        }
        return url.startsWith("/api/rooms/")
          ? { status: 403, body: { detail: `session ${short} may not` } }
          : undefined;
      })
    )
  );

  assert.ok(!text.includes(short));
  assert.match(section(text, 3), /session redacted-\d+-text may not/u);
});

test("a recording that was saved with its secrets in it gives none of them away", async () => {
  const recorded = call(1, "POST", "/api/login?api_key=k3y-in-query-abc123", {
    headers: { "X-Api-Key": "h3ader-key-abc12345" },
    body: { password: "recorded-pass-1", name: "Demo" },
    response: { refreshToken: TOKEN, ok: true },
    responseHeaders: { "Set-Cookie": "sid=rec0rded-cookie-99" },
  });

  const text = fileOf(
    await runAgainst(() => ({ status: 500, body: { seen: TOKEN } }), {
      recordings: { "a.har.json": harOf([recorded], {}, RAW) },
      env: {
        QADADDY_API_KEY: "l1ve-query-key-777",
        QADADDY_X_API_KEY: "l1ve-header-key-888",
      },
    })
  );

  hasNone(text, [
    ...ALL,
    "k3y-in-query-abc123",
    "h3ader-key-abc12345",
    "rec0rded-cookie-99",
    "l1ve-query-key-777",
    "l1ve-header-key-888",
  ]);
  assert.match(section(text, 2), /"name": "Demo"/u);
});

test("a short secret that only the recording shows is known in the answer of now", async () => {
  const short = "Xk7pQ2";
  const recorded = call(1, "POST", "/api/login", {
    body: { password: short, name: "Demo" },
    response: { ok: true },
  });

  const text = fileOf(
    await runAgainst(
      () => ({ status: 401, body: { detail: `${short} was used before` } }),
      { recordings: { "a.har.json": harOf([recorded], {}, RAW) } }
    )
  );

  assert.ok(!text.includes(short));
  assert.match(section(text, 3), /redacted-\d+-text was used before/u);
});

test("the code of the step and the titles do not show a value that a variable has now", async () => {
  const key = "k3y-in-a-path";
  const text = fileOf(
    await runAgainst(() => ({ status: 404 }), {
      recordings: {
        "a.har.json": harOf([call(1, "GET", `/api/of/${key}/rooms`)]),
      },
      env: { QADADDY_ROOM_KEY: key },
    })
  );

  assert.match(
    section(text, 7),
    /\/api\/of\/redacted-QADADDY_ROOM_KEY\/rooms/u
  );
  assert.ok(!text.includes(key));
});

test("a secret that is a number is in no part of the file", async () => {
  const pin = 739_261;
  const answer = { door: { opensWith: pin, [`door${pin}x`]: [pin] } };
  const text = fileOf(
    await runAgainst(
      () => ({ status: 200, body: { door: { opensWith: `${pin}` }, pin } }),
      {
        recordings: {
          "a.har.json": harOf(
            [
              call(1, "POST", `/api/doors/${pin}?pin=${pin}`, {
                body: { opensWith: pin, tries: [pin, 3] },
                response: answer,
              }),
            ],
            {},
            RAW
          ),
        },
        env: { QADADDY_PIN: String(pin) },
      }
    )
  );

  assert.match(section(text, 7), /opensWith: redacted-QADADDY_PIN/u);
  assert.deepEqual(
    text.split("\n").filter((line) => /(?<![a-z])739261(?![a-z])/u.test(line)),
    []
  );
});

test("a secret that the server names as the type of its answer is not in the file", async () => {
  for (const type of [PASSWORD, `image/${LIVE_TOKEN}`]) {
    const text = fileOf(
      await runAgainst(
        thirdIs({
          status: 502,
          headers: { "Content-Type": type },
          body: "<html></html>",
        })
      )
    );

    assert.match(section(text, 3), /The body is left out/u);
    hasNone(text, ALL);
  }
});

test("an address that is none does not stop the file, and is not shown", async () => {
  const text = fileOf(
    await runAgainst(asRecorded(), {
      env: { BASE_URL: "marker-host.example/api" },
    })
  );

  assert.match(section(text, 1), /It got no answer\./u);
  assert.ok(!text.includes("marker-host"));
});

test("the error of a test is cleaned too: an answer stands in it, and an expired token is named by its variable only", async () => {
  const old = jwt({ sub: "marker-person", exp: 1_700_000_000 });
  const chain = [
    call(1, "GET", "/api/me", {
      headers: { Authorization: `Bearer ${jwt({ exp: 1_900_000_000 })}` },
      response: { ok: true },
    }),
  ];

  const text = fileOf(
    await runAgainst(() => ({ status: 401, body: { got: old } }), {
      recordings: { "a.har.json": harOf(chain) },
      env: { QADADDY_AUTHORIZATION: `Bearer ${old}` },
    })
  );

  hasNone(text, [old]);
  assert.ok(!text.includes(old.slice(0, 30)));
  assert.match(
    section(text, 1),
    /The token in QADADDY_AUTHORIZATION expired at 2023-11-14T22:13:20Z/u
  );
  assert.match(section(text, 5), /the variable QADADDY_AUTHORIZATION/u);
});

test("a reason that comes with no answer is cleaned", async () => {
  const text = fileOf(
    await runAgainst(() => ({}), {
      env: { BASE_URL: "http://user:pw-in-address-1@127.0.0.1:1" },
    })
  );

  hasNone(text, ["pw-in-address-1"]);
});

test("the address that was given to the run is not in the file", async () => {
  const text = fileOf(
    await runAgainst(() => ({}), {
      env: { BASE_URL: "http://intern.invalid:81" },
    })
  );

  assert.doesNotMatch(text, /intern\.invalid/u);
  assert.match(section(text, 7), /BASE_URL='\.\.\.'/u);
});

test("a secret that the shortening cuts in two is gone before", async () => {
  for (let before = 900; before < 1100; before += 20) {
    const body = {
      text: `${"a b ".repeat(before / 4)}${NEW}${" c".repeat(9000)}`,
    };
    const text = fileOf(await runAgainst(thirdIs({ status: 400, body })));
    assert.doesNotMatch(text, /n3w-/u);
  }
});

test("a secret that the end of a long error cuts in two is gone before", () => {
  const own = {
    file: "a.har.json",
    name: "a.spec.ts",
    text: "",
    again: "",
    recording: fromHar(harOf(CHAIN)),
  };
  for (let before = 580; before <= 600; before += 1) {
    const message = `Error: ${"-".repeat(before)} ${PASSWORD} end`;
    const played = {
      file: "/a.spec.ts",
      retry: 0,
      repeat: 0,
      status: "failed",
      errors: [{ message, stack: message }],
      calls: [],
    };
    const hider = hiderOf([own], [played], { QADADDY_PASSWORD: PASSWORD });
    const text = describeFailure(own, played, hider);
    assert.match(section(text, 1), /-{580}/u);
    assert.doesNotMatch(text, /mark/u, String(before));
  }
});

test("a test that was skipped gets no file", () => {
  const own = {
    file: "a.har.json",
    name: "a.spec.ts",
    text: "",
    again: "",
    recording: fromHar(harOf(CHAIN)),
  };
  const skipped = {
    file: "/a.spec.ts",
    retry: 0,
    repeat: 0,
    status: "skipped",
    errors: [],
    calls: [],
  };

  assert.deepEqual(writeFailures([own], [skipped], "/no-such-folder"), []);
});

test("a secret in the middle of which the connection ended is gone, also its first half", async () => {
  for (const body of [
    `{"note":"use ${PASSWORD.slice(0, -4)}`,
    `use ${PASSWORD.slice(0, 8)}`,
  ]) {
    const text = fileOf(
      await runAgainst(
        thirdIs({
          status: 400,
          headers: { "Content-Type": "text/plain" },
          body,
          end: "cut",
        })
      )
    );
    assert.match(section(text, 3), /use …/u);
    assert.doesNotMatch(text, /marker/u);
  }
});

/** Ways to write a secret that the server can have used. */
const WRITTEN: [how: string, write: (text: string) => string][] = [
  ["percent-encoded", (text) => text.replaceAll(/[^a-z]/gu, percent)],
  ["percent-encoded twice", (text) => percentAll(percentAll(text))],
  ["with \\u", (text) => escapeEach(text, (code) => `\\u${hex(code, 4)}`)],
  ["with \\x", (text) => escapeEach(text, (code) => `\\x${hex(code, 2)}`)],
  ["as HTML, decimal", (text) => escapeEach(text, (code) => `&#${code};`)],
  ["as HTML, hex", (text) => escapeEach(text, (code) => `&#x${hex(code, 2)};`)],
];
for (const [how, write] of WRITTEN) {
  test(`the password in an answer is found when it is written ${how}`, async () => {
    const written = write(PASSWORD);
    const text = fileOf(
      await runAgainst(
        thirdIs({
          status: 400,
          headers: { "Content-Type": "text/plain" },
          body: `a &lt;b&gt; \\n tells ${written} and %E9 goes on`,
        })
      )
    );

    assert.ok(!text.includes(written));
    assert.match(
      section(text, 3),
      /tells redacted-QADADDY_PASSWORD and %E9 goes on/u
    );
  });
}

test("the stand-in says what kind of value stood there", async () => {
  const kinds = {
    digits: 4_815_162_342_108,
    uuid: "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69",
    hex: "9f86d081884c7d659a2feaa0c55ad015",
    jwt: jwt({ sub: "marker-person" }),
    text: NEW,
  };
  for (const [kind, value] of Object.entries(kinds)) {
    const body = { secret: String(value) };
    const text = fileOf(await runAgainst(thirdIs({ status: 400, body })));

    assert.ok(!text.includes(String(value)), kind);
    assert.match(
      section(text, 3),
      new RegExp(`"secret": "redacted-\\d+-${kind}"`, "u")
    );
  }
});

test("the lines on the terminal hold nothing of an answer", async () => {
  const { stderr } = await runAgainst(
    thirdIs({ status: 400, body: { token: NEW } })
  );

  hasNone(stderr, ALL);
  assert.equal(stderr.split("\n").length, 2);
});
