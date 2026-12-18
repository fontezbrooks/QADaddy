// Which request headers a script sends, which become variables and which are left out: the texts, the saved file and the panel.
// page-headers.e2e.test.ts runs the scripts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPlan, hardCoded } from "../lib/codegen.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
  toHar,
} from "../lib/recording.ts";
import type { Entry, NamedValue, Recording } from "../lib/types.ts";
import { get, harEntry, jwt, parse } from "./helpers.ts";
import {
  API,
  MAKE,
  READ,
  SIGN_IN,
  UUID,
  recordingOf,
} from "./refusal-recordings.ts";

const named = (headers: Record<string, string>): NamedValue[] =>
  Object.entries(headers).map(([name, value]) => ({ name, value }));
/** A recording of one call with these headers. */
const callWith = (headers: Record<string, string>): Recording =>
  recordingOf([
    harEntry({
      url: `${API}/notes`,
      headers: { Authorization: "Bearer recorded-1", ...headers },
      second: 1,
    }),
  ]);

/** Each script of a recording that sends its calls. */
const scriptsOf = (
  recording: Recording,
  redact = true
): Record<string, string> => {
  const { steps, activeLinks } = chainOf(recording);
  return {
    ...Object.fromEntries(
      Object.entries(GENERATORS).map(([language, generate]) => [
        language,
        generate(steps, activeLinks, { redact }),
      ])
    ),
    refusal: refusalTest(recording, { redact }).text,
  };
};
/** The variables that a script of the recording needs. */
const variablesOf = (recording: Recording): string[] => {
  const { steps, activeLinks } = chainOf(recording);
  return buildPlan(steps, activeLinks, true).secrets.map(({ name }) => name);
};
const save = (recording: Recording): { text: string; isSameScript: boolean } =>
  toHar(recording, { version: "0.2.0" });

// ---------- left out ----------

// The names that a page cannot set: https://fetch.spec.whatwg.org/#forbidden-request-header. Cookie and Origin are sent in their own way.
const FORBIDDEN = [
  "Accept-Charset",
  "Accept-Encoding",
  "Access-Control-Request-Headers",
  "Access-Control-Request-Method",
  "Connection",
  "Content-Length",
  "Cookie2",
  "Date",
  "DNT",
  "Expect",
  "Host",
  "Keep-Alive",
  "Referer",
  "Set-Cookie",
  "TE",
  "Trailer",
  "Transfer-Encoding",
  "Upgrade",
  "Via",
  "Proxy-Authorization",
  "Sec-Fetch-Mode",
  "sec-ch-ua",
];
// The names that a browser adds too, though a page can set them.
const ADDED = [
  "Accept-Language",
  "User-Agent",
  "Pragma",
  "priority",
  "Upgrade-Insecure-Requests",
  "Save-Data",
  "device-memory",
  "dpr",
  "viewport-width",
  "downlink",
  "ect",
  "rtt",
  "Available-Dictionary",
  "Dictionary-ID",
  "Attribution-Reporting-Eligible",
  "Alt-Used",
  ":authority",
  ":method",
  ":path",
  ":scheme",
];

for (const name of [...FORBIDDEN, ...ADDED]) {
  test(`${name} is in no script, because a browser adds it`, () => {
    assert.deepEqual(
      scriptsOf(callWith({ [name]: "browser-made" })),
      scriptsOf(callWith({}))
    );
  });
}

test("the Cache-Control that a browser adds for fetch() with a cache mode is in no script", () => {
  for (const value of ["no-cache", "max-age=0"]) {
    assert.deepEqual(
      scriptsOf(callWith({ "Cache-Control": value })),
      scriptsOf(callWith({}))
    );
  }
});

const NOT_SENT: [name: string, value: string, why: RegExp][] = [
  [
    "DPoP",
    `${jwt({ jti: "proof-1", htm: "GET" })}`,
    /signed for this one call/u,
  ],
  ["If-Match", '"642453ea3dc5f2efc9e844d61ab1f6eaf4cef34c"', /version/u],
  ["If-Unmodified-Since", "Fri, 18 Dec 2026 10:00:00 GMT", /version/u],
  ["If-Range", '"642453ea3dc5f2efc9e844d61ab1f6eaf4cef34c"', /version/u],
  [
    "If-None-Match",
    'W/"642453ea3dc5f2efc9e844d61ab1f6eaf4cef34c"',
    /changed since the recording/u,
  ],
  [
    "If-Modified-Since",
    "Fri, 18 Dec 2026 10:00:00 GMT",
    /changed since the recording/u,
  ],
];
for (const [name, value, why] of NOT_SENT) {
  test(`${name} cannot be sent again: one line in each script says so, and nothing else changes`, () => {
    const without = scriptsOf(callWith({}));

    for (const [kind, script] of Object.entries(
      scriptsOf(callWith({ [name]: value }))
    )) {
      const lines = script.split("\n");
      const [line = "", ...more] = lines.filter((text) =>
        /^ *(?:#|\/\/) The header /u.test(text)
      );
      assert.deepEqual(more, []);
      assert.ok(
        line.includes(`The header ${name} is not sent: `),
        `${kind}: ${line}`
      );
      assert.match(line, why);
      assert.equal(
        lines.filter((text) => text !== line).join("\n"),
        without[kind]
      );
      assert.ok(!script.includes(value));
    }
  });
}

test('a condition that names no version, "*", is sent', () => {
  for (const script of Object.values(
    scriptsOf(callWith({ "If-None-Match": "*" }))
  )) {
    assert.match(script, /If-None-Match["']?: ["']?\*/u);
    assert.doesNotMatch(script, /The header .* is not sent/u);
  }
});

// ---------- secrets ----------

const HEX = "8f010317cd0958832135bbeb9b5434b83550416af56f65f1";
// By its name.
const SECRET_NAMES = [
  "apikey",
  "api-key",
  "Ocp-Apim-Subscription-Key",
  "csrf-token",
  "XSRF-TOKEN",
  "RequestVerificationToken",
  "access_token",
  "Session-Id",
  "client-secret",
  "password",
  "Signature",
  "jwt",
  "otp",
  "sid",
  "auth",
];
// By its value, under a name that says nothing.
const SECRET_VALUES: Record<string, string> = {
  "a JWT": jwt({ sub: "42" }),
  "a JWT after a word": `Token ${jwt({ sub: "42" })}`,
  "a bearer token": "Bearer abcdef",
  "basic credentials": "Basic YW5uOnBhc3M6MQ==",
  "a hex text": HEX,
  "a key with a word in front": "sk-live-abc123def456",
  "base64url with signs between": "V1StGXR8_Z5jdHi6B-myT",
  "letters of any case": "kJhGfDsAqWeRtYuIoP",
  "small letters in no word": "qwhjzxkvbnmasdfghjklpoiuytrewq",
  "an address with a token": "https://app.test/next?lang=en&token=short1",
  "an address with a password": "https://ann:short1@app.test/",
  "JSON with a key": '{"apiKey":"short1"}',
  "JSON with a key, percent-encoded": "%7B%22apiKey%22%3A%22short1%22%7D",
  "JSON with a key, in a text of a JSON text":
    '["page?{\\"token\\":\\"short1\\"}"]',
  "what a saved file has for a secret": "qadaddy-redacted-7",
  "what a saved file has for another secret": "(redacted 7)",
};

/** Nothing in the scripts and the saved file says the value, and a variable has its place. */
const checkSecret = (
  headers: Record<string, string>,
  secret: string,
  variable: string
): void => {
  const recording = callWith(headers);
  const saved = save(recording);

  assert.ok(
    variablesOf(recording).includes(variable),
    String(variablesOf(recording))
  );
  for (const script of Object.values(scriptsOf(recording))) {
    assert.ok(!script.includes(secret), "the value is in a script");
    assert.ok(script.includes(variable));
  }
  assert.ok(saved.isSameScript);
  assert.deepEqual(
    scriptsOf(fromHar(saved.text)),
    scriptsOf(recording),
    "the saved file gives the same scripts"
  );
  if (!secret.includes("redacted")) {
    assert.ok(!saved.text.includes(secret), "the value is in the saved file");
  }
};
for (const name of SECRET_NAMES) {
  test(`${name} is a secret by its name: a variable in each script, and hidden in the saved file`, () => {
    checkSecret(
      { [name]: "recorded-7q" },
      "recorded-7q",
      `QADADDY_${name.toUpperCase().replaceAll("-", "_")}`
    );
  });
}
for (const [what, value] of Object.entries(SECRET_VALUES)) {
  test(`a header with a plain name and ${what} is a secret: a variable in each script, and hidden in the saved file`, () => {
    checkSecret({ "app-data": value }, value, "QADADDY_APP_DATA");
  });
}

const NO_SECRETS: Record<string, string> = {
  "tenant-id": UUID,
  "api-version": "2024-06-01-preview",
  "client-version": "1.4.2-9f8e7d6",
  Prefer: "return=representation,resolution=merge-duplicates",
  "client-name": "myClientAppName",
  locale: "de-CH",
  "trpc-accept": "application/jsonl",
  time: "20261218T152922Z",
  since: "2026-12-18T15:29:22.123Z",
  number: "1797626362123",
  features: "h264, mp4, es2022, utf8, vnd.api2",
  build: "HTTPRequestHandler",
  discount: "100% of %zz",
  traceparent: `00-${HEX.slice(0, 32)}-${HEX.slice(0, 16)}-01`,
  "sentry-trace": `${HEX.slice(0, 32)}-${HEX.slice(0, 16)}-1`,
  baggage: `sentry-environment=production,sentry-public_key=${HEX.slice(0, 32)},sentry-trace_id=${HEX.slice(0, 32)}`,
};
for (const [name, value] of Object.entries(NO_SECRETS)) {
  test(`${name}: ${value.slice(0, 40)} is no secret, so it is sent and saved as it was recorded`, () => {
    const recording = callWith({ [name]: value });

    for (const script of Object.values(scriptsOf(recording))) {
      assert.ok(script.includes(value), script);
    }
    assert.deepEqual(variablesOf(recording), ["QADADDY_AUTHORIZATION"]);
    assert.ok(save(recording).text.includes(JSON.stringify(value)));
  });
}

test("a trace header that holds a token all the same is a secret", () => {
  checkSecret(
    { baggage: "user=ann,token=short1" },
    "short1",
    "QADADDY_BAGGAGE"
  );
});

test("with the secrets kept, the recorded value is the default of the variable", () => {
  for (const script of Object.values(
    scriptsOf(callWith({ apikey: "recorded-7q" }), false)
  )) {
    assert.match(script, /QADADDY_APIKEY.*recorded-7q/u);
  }
});

// bash, TypeScript and a YAML file all take such a name as it is.
test("a header name with odd signs gives a plain name with the prefix", () => {
  const variables = [
    "a'$(x)-key",
    "`key`",
    "!key",
    "2fa-key",
    "~token~",
  ].flatMap((name) =>
    variablesOf(
      recordingOf([harEntry({ url: API, headers: { [name]: "recorded" } })])
    )
  );

  assert.deepEqual(
    variables,
    ["QADADDY__KEY_", "QADADDY__KEY", "QADADDY_2FA_KEY", "QADADDY__TOKEN_"],
    "the first is no name that HTTP allows"
  );
});

test("a secret header never takes the variable of the cookie, also when its name would", () => {
  const recording = recordingOf([
    harEntry({
      url: `${API}/notes`,
      headers: { Cookie: "sid=abc", cookie: "sid=abc", "cookie-2": HEX },
      second: 1,
    }),
  ]);

  assert.deepEqual(variablesOf(recording), [
    "QADADDY_COOKIE",
    "QADADDY_SECRET_COOKIE_2",
  ]);
});

test("a token in a header goes only to the address that it was recorded for", () => {
  const recording = recordingOf(
    ["https://a.test", "https://b.test"].map((origin, index) =>
      harEntry({
        url: `${origin}/x`,
        headers: { apikey: `key-of-${index}` },
        second: index,
      })
    )
  );

  const { bash = "" } = scriptsOf(recording);

  assert.match(bash, /BASE_URL\}\/x" \\\n {2}-H "apikey: \$QADADDY_APIKEY"/u);
  assert.match(
    bash,
    /BASE_URL_2\}\/x" \\\n {2}-H "apikey: \$QADADDY_APIKEY_2"/u
  );
});

// ---------- linked ----------

const TOKEN = "3c3fed2d0c3e95aea990f8d2c37331dc";
const csrfChain = (name: string): Entry[] => [
  SIGN_IN,
  harEntry({
    url: `${API}/csrf`,
    headers: { Authorization: "Bearer token-abc123def456" },
    response: { requestToken: TOKEN },
    second: 2,
  }),
  {
    ...MAKE,
    startedDateTime: "2026-12-14T18:00:03.000Z",
    request: {
      ...MAKE.request,
      headers: [...(MAKE.request.headers ?? []), { name, value: TOKEN }],
    },
  },
  { ...READ, startedDateTime: "2026-12-14T18:00:04.000Z" },
];
for (const name of [
  "csrf-token",
  "RequestVerificationToken",
  "If-Match",
  "Idempotency-Key",
  "app-data",
]) {
  test(`${name} with a value that an earlier answer gave takes it from that answer, and needs no variable`, () => {
    const recording = recordingOf(csrfChain(name));

    assert.deepEqual(
      variablesOf(recording).filter(
        (variable) => !/PASSWORD|EMAIL/u.test(variable)
      ),
      []
    );
    for (const script of Object.values(scriptsOf(recording))) {
      assert.match(script, /requestToken|R2_REQUESTTOKEN/u);
      assert.doesNotMatch(
        script,
        /The header .* is not sent|randomUUID|urandom/u
      );
      assert.ok(!script.includes(TOKEN));
    }
  });
}

const hiddenFor = (name: string) => {
  const { steps, activeLinks } = chainOf(recordingOf(csrfChain(name)));
  return buildPlan(steps, activeLinks, true).steps[1]?.hidden;
};

test("the answer that gave the value of a header is not printed when the name says that it is a secret", () => {
  assert.deepEqual(["csrf-token", "app-data", "If-Match"].map(hiddenFor), [
    "a later step sends a value from it in a secret header",
    null,
    null,
  ]);
});

// ---------- the refusal test ----------

test("the antiforgery token of ASP.NET stays in a call without sign-in, and is not taken away alone, because its refusal is a 400", () => {
  const { calls, notes, text } = refusalTest(
    recordingOf(csrfChain("RequestVerificationToken"))
  );

  assert.deepEqual(
    calls.filter(({ call }) => call === "POST /notes").map(({ kind }) => kind),
    ["no sign-in"]
  );
  assert.match(notes.join("\n"), /no CSRF token: POST \/notes: .*400/u);
  const [refused = ""] =
    /await mustRefuse\(run, "no sign-in", call, async \(\) => \(await nobody\(\)\)\.post[\s\S]*?\}\)/u.exec(
      text
    ) ?? [];
  assert.match(
    refused,
    /RequestVerificationToken: String\(csrf2\.requestToken\)/u
  );
});

test("csrf-token is taken away in a call of its own", () => {
  const { calls } = refusalTest(recordingOf(csrfChain("csrf-token")));

  assert.ok(
    calls.some(
      ({ kind, call }) => kind === "no CSRF token" && call === "POST /notes"
    )
  );
});

const callsWith = (name: string): string[] =>
  refusalTest(
    recordingOf([
      harEntry({
        url: `${API}/notes`,
        headers: { [name]: "recorded-7q" },
        second: 1,
      }),
    ])
  ).calls.map(({ kind, call }) => `${kind}: ${call}`);

test("a call that was sent with nothing but an api key counts as signed in, as one with X-Api-Key does", () => {
  assert.deepEqual(callsWith("apikey"), ["no sign-in: GET /notes"]);
  assert.deepEqual(callsWith("apikey"), callsWith("X-Api-Key"));
});

/** The call without sign-in that the refusal test sends at the step of `GET /notes`. */
const refusedNotes = (entries: Entry[]): string =>
  /await mustRefuse\(run, "no sign-in", call, async \(\) => \(await nobody\(\)\)\.get\(`\$\{BASE_URL\}\/notes`[\s\S]*?\);\n/u.exec(
    refusalTest(recordingOf(entries)).text
  )?.[0] ?? "";
for (const [name, value] of [
  ["sid", "recorded-7q"],
  ["Signature", "recorded-7q"],
  ["app-data", HEX],
] as const) {
  test(`${name} with a secret can be the sign-in: it is taken away with the sign-in, and a call with nothing else is tested`, () => {
    const alone = refusedNotes([
      harEntry({ url: `${API}/notes`, headers: { [name]: value }, second: 1 }),
    ]);
    const both = refusedNotes([
      harEntry({
        url: `${API}/notes`,
        headers: {
          Authorization: "Bearer recorded-1",
          [name]: value,
          Prefer: "count=exact",
        },
        second: 1,
      }),
    ]);

    assert.notEqual(alone, "");
    assert.match(both, /Prefer: "count=exact"/u);
    for (const call of [alone, both]) {
      assert.doesNotMatch(call, /QADADDY_/u);
    }
  });

  test(`${name} with a secret that the sign-in call sent too belongs to the app, and stays`, () => {
    const signIn = {
      ...SIGN_IN,
      request: {
        ...SIGN_IN.request,
        headers: [...(SIGN_IN.request.headers ?? []), { name, value }],
      },
    };
    const read = harEntry({
      url: `${API}/notes`,
      headers: { Authorization: "Bearer token-abc123def456", [name]: value },
      second: 2,
    });

    assert.match(
      refusedNotes([signIn, read]),
      new RegExp(`QADADDY_${name.toUpperCase().replace("-", "_")} `, "u")
    );
  });
}

test("sid with a value that an earlier answer gave is taken away with the sign-in, and an id in a header with a plain name stays", () => {
  const refused = ["sid", "app-data"].map((name) =>
    refusedNotes([
      SIGN_IN,
      harEntry({
        url: `${API}/me`,
        headers: { Authorization: "Bearer token-abc123def456" },
        response: { given: TOKEN },
        second: 2,
      }),
      harEntry({
        url: `${API}/notes`,
        headers: { Authorization: "Bearer token-abc123def456", [name]: TOKEN },
        second: 3,
      }),
    ])
  );

  assert.deepEqual(
    refused.map((call) => [call !== "", call.includes("me2.given")]),
    [
      [true, false],
      [true, true],
    ]
  );
});

// ---------- saved files, the browser test and the panel ----------

test("a file that an older QADaddy saved gives the new headers, with no secret in clear", () => {
  // As 0.2.0 wrote it: the value under a name with "key" is hidden, and one under a plain name is not.
  const file = save(callWith({ Prefer: "count=exact" })).text.replace(
    '"name": "Prefer"',
    `"name": "ticket", "value": "${HEX}" }, { "name": "apikey", "value": "qadaddy-redacted-2" }, { "name": "Prefer"`
  );
  const opened = fromHar(file);

  assert.equal(opened.isCleaned, true);
  assert.deepEqual(variablesOf(opened), [
    "QADADDY_AUTHORIZATION",
    "QADADDY_TICKET",
    "QADADDY_APIKEY",
  ]);
  for (const script of Object.values(scriptsOf(opened))) {
    assert.ok(
      !script.includes(HEX) && !script.includes("qadaddy-redacted"),
      script
    );
    assert.ok(script.includes("count=exact"));
  }
});

test("the saved file keeps the id of a Server Action, which is no secret though it is as random as one", () => {
  const id = "60b8824684eafee0e3de6f1af24522fe52c038ae69";

  assert.ok(
    save(
      recordingOf([
        SIGN_IN,
        harEntry({
          method: "POST",
          url: `${API}/act`,
          headers: { "Next-Action": id },
          second: 2,
        }),
      ])
    ).text.includes(id)
  );
});

test("an Idempotency-Key in quotes is hidden in the saved file and keeps its quotes, so the file gives the same script", () => {
  for (const [value, isQuoted] of [
    ['"key-of-the-recording-1"', true],
    ["key-of-the-recording-1", false],
  ] as const) {
    const recording = callWith({ "Idempotency-Key": value });
    const saved = save(recording);
    const { steps, activeLinks } = chainOf(fromHar(saved.text));

    assert.deepEqual(
      buildPlan(steps, activeLinks, true).newValues.map((one) => one.isQuoted),
      [isQuoted]
    );
    assert.ok(saved.isSameScript);
    assert.deepEqual(scriptsOf(fromHar(saved.text)), scriptsOf(recording));
    assert.ok(!saved.text.includes("key-of-the-recording"));
  }
});

test("a key that was hidden in the saved file has the same stand-in in each call", () => {
  const entries = [1, 2].map((second) =>
    harEntry({
      url: `${API}/${second}`,
      headers: { apikey: "recorded-7q" },
      second,
    })
  );
  const values = [0, 1].map((index) =>
    get(
      parse(save(recordingOf(entries)).text),
      "log",
      "entries",
      index,
      "request",
      "headers",
      0,
      "value"
    )
  );

  assert.equal(values[0], values[1]);
  assert.match(String(values[0]), /redacted/u);
});

const visit = (headers: Record<string, string>): Recording => ({
  ...recordingOf(
    [SIGN_IN, MAKE, READ].map((entry) => ({
      ...entry,
      request: {
        ...entry.request,
        headers: [...named(headers), ...(entry.request.headers ?? [])],
      },
    }))
  ),
  actions: [{ kind: "open", page: `${API}/`, at: "2026-12-14T18:00:00.000Z" }],
});

test("the browser test is the same with and without the headers of the page: there the page sends them", () => {
  assert.equal(
    browserTest(
      visit({
        apikey: "recorded-7q",
        Prefer: "count=exact",
        DPoP: "a.b.c",
        "Idempotency-Key": "k-1",
      })
    ).text,
    browserTest(visit({})).text
  );
});

test("the panel names an id in a header that is sent as recorded, and none in a header that is not", () => {
  const { steps, activeLinks, unlinked } = chainOf(
    callWith({
      "tenant-id": UUID,
      apikey: HEX,
      "Idempotency-Key": "22222222-2222-4222-8222-222222222222",
      "If-None-Match": "v17-0000000000aa",
      "User-Agent": "agent-0000000000aa",
    })
  );

  assert.deepEqual(
    hardCoded(unlinked, steps, activeLinks).map(({ value }) => value),
    [UUID]
  );
});

test("a header with the id of a left-out step blocks the script, as an id in the address does", () => {
  const action = harEntry({
    method: "POST",
    url: `${API}/act`,
    headers: { "Next-Action": "a1" },
    mimeType: "text/x-component",
    response: UUID,
    second: 1,
  });
  const { bash = "" } = scriptsOf(
    recordingOf([
      action,
      harEntry({
        url: `${API}/notes`,
        headers: { "tenant-id": UUID },
        second: 2,
      }),
    ])
  );

  assert.match(
    bash,
    /sends a value in its headers that only the response of step 1 returned/u
  );
});
