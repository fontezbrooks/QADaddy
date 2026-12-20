// What counts as known when the secrets are taken out of the file for an AI tool: every secret of the whole run, also a part of one, searched for
// before anything cuts a text into pieces. Each run goes through the tool. All secrets are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { isObject } from "../../extension/lib/correlate.ts";
import {
  LIVE_TOKEN,
  TOKEN,
  asRecorded,
  call,
  fileOf,
  harOf,
  runAgainst,
  section,
  thirdIs,
} from "./failing.ts";
import type { Answered } from "./failing.ts";

const UUID = "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69";
// the signature is short, so nothing but its form says what it is
const SHORT_JWT = "eyJhbGciOiJub25lIn0.eyJhIjoxfQ.x1";
const base64 = (text: string): string => Buffer.from(text).toString("base64");
const hasNot = (text: string, part: string): void => {
  const lines = text.split("\n").filter((line) => line.includes(part));
  assert.deepEqual(lines, [], `${part} stands in the file`);
};
const answered = async (
  answer: Answered,
  env: Record<string, string>
): Promise<string> =>
  fileOf(await runAgainst(thirdIs({ status: 401, ...answer }), { env }));
/** The third call gets `error`, after a sign-in that answered `more`. */
const afterSignIn = async (more: Answered, error: string): Promise<string> =>
  fileOf(
    await runAgainst(
      asRecorded(({ method, path }) => {
        if (path === "/api/sign-in") {
          const body = { token: LIVE_TOKEN, user: { id: 7, name: "Demo" } };
          return {
            ...more,
            body: { ...body, ...(isObject(more.body) ? more.body : {}) },
          };
        }
        return method === "GET" ? { status: 403, body: { error } } : undefined;
      })
    )
  );

// ---------- searched for before the text is cut ----------

const PASSWORDS: [password: string, rest: string][] = [
  ["correct horse battery staple", "horse"],
  ["open sesame", "sesame"],
  ["P@ss,w0rdTail#1", "w0rdTail"],
  ["Blue;w0rdTail9", "w0rdTail"],
  ["Blue&w0rdTail9", "w0rdTail"],
];
for (const [password, rest] of PASSWORDS) {
  test(`the whole password goes when a name stands in front of it: ${password}`, async () => {
    for (const message of [
      `Login failed (password: ${password})`,
      `bad login user=demo password=${password}`,
    ]) {
      const env = { QADADDY_PASSWORD: password };
      const asJson = await answered({ body: { message } }, env);
      const headers = { "Content-Type": "text/plain" };
      const asText = await answered({ headers, body: message }, env);

      for (const text of [asJson, asText]) {
        hasNot(text, rest);
        assert.match(
          section(text, 3),
          /password[:=] ?redacted-QADADDY_PASSWORD/u
        );
      }
    }
  });
}

test("the password goes from an address too when a slash is in it", async () => {
  const path = "/welcome/marker-Secret/7Qx2/end";
  const text = fileOf(
    await runAgainst(() => ({ status: 404 }), {
      recordings: {
        "a.har.json": harOf([call(1, "GET", path)], {}, { redact: false }),
      },
    })
  );

  hasNot(text, "marker-Secret");
  hasNot(text, "7Qx2");
  assert.match(
    section(text, 2),
    /GET \/welcome\/redacted-QADADDY_PASSWORD\/end/u
  );
});

test("the first words of a passphrase go when the connection ends inside it", async () => {
  const env = { QADADDY_PASSWORD: "correct horse battery staple" };
  for (const body of [
    "you sent correct horse batt",
    "you sent correct horse ",
    '{"message":"you sent correct horse batt',
  ]) {
    const headers = { "Content-Type": "text/plain" };
    const text = await answered({ headers, body, end: "cut" }, env);

    hasNot(text, "correct");
    assert.match(section(text, 3), /you sent/u);
  }
});

// ---------- the parts of a secret ----------

const PARTS: [
  what: string,
  header: string,
  env: Record<string, string>,
  part: string,
][] = [
  [
    "the token after Bearer",
    "Authorization",
    { QADADDY_AUTHORIZATION: "Bearer dev-token-1" },
    "dev-token-1",
  ],
  [
    "a token that is a UUID",
    "Authorization",
    { QADADDY_AUTHORIZATION: `Bearer ${UUID}` },
    UUID,
  ],
  [
    "the password in Basic",
    "Authorization",
    { QADADDY_AUTHORIZATION: `Basic ${base64("demo:hunter2")}` },
    "hunter2",
  ],
  [
    "the password in an address",
    "Accept",
    { QADADDY_SOURCE: "https://demo:hunter2%21@files.example.com/a?x=1" },
    "hunter2!",
  ],
  [
    "a token in an address",
    "Accept",
    { QADADDY_SOURCE: "https://files.example.com/a?x=dev-token-1" },
    "dev-token-1",
  ],
  [
    "a JWT after Bearer",
    "Authorization",
    { QADADDY_AUTHORIZATION: `Bearer ${SHORT_JWT}` },
    SHORT_JWT,
  ],
  [
    "one of several cookies",
    "Cookie",
    { QADADDY_COOKIE: `sid=${UUID}; theme=dark` },
    UUID,
  ],
];
for (const [what, header, env, part] of PARTS) {
  test(`a part of a variable is a secret too: ${what}`, async () => {
    const recorded = call(1, "GET", "/api/me", {
      headers: { [header]: "sid=abcdefabcdef123456" },
      response: { ok: true },
    });
    const text = fileOf(
      await runAgainst(
        () => ({ status: 401, body: { error: `Unknown: ${part} of demo` } }),
        { recordings: { "a.har.json": harOf([recorded]) }, env }
      )
    );

    hasNot(text, part);
    assert.match(section(text, 3), /Unknown: redacted-\S+ of demo/u);
  });
}

test("the id inside a signed cookie is a secret too", async () => {
  const text = await afterSignIn(
    { headers: { "Set-Cookie": "sid=s%3AXk7pQ2.a8fj3kd9; Path=/" } },
    "Session Xk7pQ2 is closed"
  );

  hasNot(text, "Xk7pQ2");
});

// ---------- letters only ----------

test("a session of random letters is known where a later answer repeats it, an ordinary word is not blotted out", async () => {
  const cookie = await afterSignIn(
    { headers: { "Set-Cookie": "sid=kqzvwxjhgfdplm; Path=/" } },
    "Session kqzvwxjhgfdplm is closed"
  );
  hasNot(cookie, "kqzvwxjhgfdplm");

  const code = await afterSignIn(
    { body: { recoveryCode: "kqzv-wxjh-gfdp" } },
    "Code kqzv-wxjh-gfdp was used"
  );
  hasNot(code, "kqzv-wxjh");

  const word = await afterSignIn(
    { body: { session: "active", tokenType: "bearer" } },
    "The room is not active"
  );
  assert.match(section(word, 3), /The room is not active/u);
});

test("a password that is an ordinary word goes from the texts in the code, and stays only as the name of a field", async () => {
  const query =
    'mutation { login(email: "demo@example.com", password: "open-sesame") { token } }';
  const body = { query, note: "my open-sesame", "open-sesame": 1 };
  const recording = harOf(
    [
      call(1, "POST", "/graphql/open-sesame", {
        body,
        response: { ok: TOKEN },
      }),
    ],
    {},
    { redact: false }
  );
  const text = fileOf(
    await runAgainst(() => ({ status: 500 }), {
      recordings: { "a.har.json": recording },
      env: { QADADDY_PASSWORD: "open-sesame" },
    })
  );

  assert.equal(section(text, 7).split("open-sesame").length - 1, 1);
  assert.match(section(text, 7), /"open-sesame": 1/u);
});

const PART = 'Content-Disposition: form-data; name="note"';
const LINES: [type: string, text: string][] = [
  ["text/plain", 'say "hi"\nexpect(open-sesame)\nopen-sesame `it'],
  [
    "multipart/form-data; boundary=xx",
    `--xx\r\n${PART}\r\n\r\nsay "hi\nexpect(open-sesame)\nopen-sesame \`it\r\n--xx--\r\n`,
  ],
];
for (const [type, body] of LINES) {
  test(`a password that is an ordinary word goes from a body of several lines in the code: ${type}`, async () => {
    const entry = call(1, "POST", "/api/notes", {
      headers: { "Content-Type": type },
      response: { ok: true },
    });
    const postData = { mimeType: type, text: body };
    const recording = harOf(
      [{ ...entry, request: { ...entry.request, postData } }],
      {},
      { redact: false }
    );
    const text = fileOf(
      await runAgainst(() => ({ status: 500 }), {
        recordings: { "a.har.json": recording },
        env: { QADADDY_PASSWORD: "open-sesame" },
      })
    );

    hasNot(text, "open-sesame");
    assert.match(section(text, 7), /expect\(redacted-QADADDY_PASSWORD\)/u);
  });
}

test("a password that is in the recording only, as an ordinary word, goes from the code too", async () => {
  const query = 'mutation { login(password: "sesamopen") { token } }';
  const recording = harOf(
    [call(1, "POST", "/graphql", { body: { query }, response: { ok: 1 } })],
    {},
    { redact: false }
  );
  const text = fileOf(
    await runAgainst(() => ({ status: 500 }), {
      recordings: { "a.har.json": recording },
    })
  );

  hasNot(text, "sesamopen");
  assert.match(section(text, 7), /login\(password: /u);
});

test("a password that is a word of the tool leaves no gap in what the tool writes itself", async () => {
  for (const password of ["test", "recording", "step", "string", "over"]) {
    const text = fileOf(
      await runAgainst(thirdIs({ status: 404 }), {
        env: { QADADDY_PASSWORD: password },
      })
    );
    const [, code = ""] = section(text, 7).split("```");

    assert.match(code, /fieldChanges/u);
    assert.doesNotMatch(code, /redacted-QADADDY_PASSWORD/u);
  }
});

// ---------- every secret of the run ----------

const SIGN_IN = call(1, "POST", "/api/sign-in", {
  body: { password: "Old-Pw9" },
  response: { sessionId: "recSes1" },
});

for (const [signIn, other] of [
  ["a", "b"],
  ["b", "a"],
]) {
  test(`a secret of the recording ${signIn} is known in the file of ${other}`, async () => {
    const recorded = harOf([SIGN_IN], {}, { redact: false });
    const jobs = call(1, "GET", "/api/jobs", { response: { ok: true } });
    const text = fileOf(
      await runAgainst(
        ({ path }) =>
          path === "/api/sign-in"
            ? { body: { sessionId: "Xk7pQ2" } }
            : { status: 409, body: { error: "Open: recSes1, Old-Pw9" } },
        {
          // a is played first
          recordings: {
            "a.har.json": signIn === "a" ? recorded : harOf([jobs]),
            "b.har.json": signIn === "b" ? recorded : harOf([jobs]),
          },
        }
      )
    );

    hasNot(text, "recSes1");
    hasNot(text, "Old-Pw9");
  });
}

test("what another recording got in this run is known too", async () => {
  const jobs = call(1, "GET", "/api/jobs", { response: { ok: true } });
  const text = fileOf(
    await runAgainst(
      ({ path }) =>
        path === "/api/sign-in"
          ? { body: { sessionId: "Xk7pQ2" } }
          : { status: 409, body: { error: "Open: Xk7pQ2" } },
      {
        recordings: {
          "a.har.json": harOf([SIGN_IN]),
          "b.har.json": harOf([jobs]),
        },
      }
    )
  );

  hasNot(text, "Xk7pQ2");
});

for (const option of ["--retries=1", "--repeat-each=2"]) {
  test(`a secret of another try is known too: ${option}`, async () => {
    let made = 0;
    const entries = [
      SIGN_IN,
      call(2, "GET", "/api/jobs", { response: { ok: true } }),
    ];
    const isRepeat = option.startsWith("--repeat");
    const text = fileOf(
      await runAgainst(
        ({ path }) => {
          if (path === "/api/sign-in") {
            made += 1;
            return { body: { sessionId: `Xk7pQ${made}` } };
          }
          return isRepeat && made === 1
            ? { body: { ok: true } }
            : { status: 409, body: { error: "Open: Xk7pQ1, Xk7pQ2" } };
        },
        { recordings: { "a.har.json": harOf(entries) }, args: ["--", option] }
      )
    );

    hasNot(text, "Xk7pQ");
  });
}

// ---------- JSON in lines ----------

test("in NDJSON and in a stream of events a name says what is a secret, as in JSON", async () => {
  const text = await answered(
    {
      headers: { "Content-Type": "text/event-stream" },
      body: '{"pin":48291}\n{"error":"48291 is used"}\ndata: {"session":{"id":"Xk7pQ2"}}\n\nno JSON {\n',
    },
    {}
  );

  hasNot(text, "48291");
  hasNot(text, "Xk7pQ2");
  assert.match(section(text, 3), /"error":"redacted-\d+-text is used"/u);
});

test("a session in the recorded request goes, also from the code", async () => {
  const path = "/api/jobs?session=Xk7pQ2&page=2";
  const body = {
    sessionId: "recSes1",
    note: "for recSes1 and recSes2",
    session: { id: "recSes2" },
  };
  const text = fileOf(
    await runAgainst(() => ({ status: 500 }), {
      recordings: { "a.har.json": harOf([call(1, "POST", path, { body })]) },
    })
  );

  hasNot(text, "Xk7pQ2");
  hasNot(text, "recSes1");
  hasNot(text, "recSes2");
  assert.match(section(text, 7), /page=2/u);
});

// ---------- where an answer leads ----------

test("a session in the address that an answer leads to is hidden in each line", async () => {
  const sentOn = fileOf(
    await runAgainst(
      asRecorded(({ method, path }) => {
        if (path.startsWith("/welcome")) {
          return { status: 403, body: { error: "Xk7pQ2 is closed" } };
        }
        return method === "GET"
          ? { status: 302, headers: { Location: "/welcome?session=Xk7pQ2" } }
          : undefined;
      })
    )
  );
  hasNot(sentOn, "Xk7pQ2");
  assert.match(section(sentOn, 3), /GET \/welcome\?session=redacted/u);

  const made = await answered(
    { status: 201, headers: { Location: "/api/open?session=Xk7pQ2" } },
    {}
  );
  hasNot(made, "Xk7pQ2");
  assert.match(section(made, 3), /Location: \/api\/open\?session=redacted/u);
});

// ---------- written in another way ----------

const WRITTEN: [what: string, secret: string, body: unknown, part: string][] = [
  [
    "in small letters",
    "Jane.Doe@Example.com",
    { error: "No user jane.doe@example.com" },
    "jane.doe",
  ],
  [
    "in capital letters",
    UUID,
    { error: `No key ${UUID.toUpperCase()}` },
    "3F0C2A5E",
  ],
  ["as a number below zero", "739261", { balance: -739_261 }, "739261"],
  [
    "as the number below zero that it is",
    "-739261",
    { got: -739_261 },
    "739261",
  ],
  ["as a number without its first zero", "048291", { got: 48_291 }, "48291"],
  [
    "as a number that JSON cannot hold",
    "12345678901234567890",
    '{"account":12345678901234567890}',
    "1234567890123456",
  ],
  [
    "as a name",
    "open the sesame",
    { error: "no field open_the_sesame" },
    "the_sesame",
  ],
  ["after a low line", "Xk7pQ2", { error: "no key sess_Xk7pQ2" }, "Xk7pQ2"],
  [
    "with its accents as signs of their own",
    "Grün7w0rdTail",
    { error: "wrong Grün7w0rdTail".normalize("NFD") },
    "w0rdTail",
  ],
];
for (const [what, secret, body, part] of WRITTEN) {
  test(`a secret is found when it is written ${what}`, async () => {
    hasNot(await answered({ body }, { QADADDY_KEY: secret }), part);
  });
}

test("of two secrets that share some signs both go", async () => {
  const text = await answered(
    { body: { error: "got acme-dev-2024xyz789." } },
    { QADADDY_FIRST: "acme-dev-2024", QADADDY_SECOND: "2024xyz789" }
  );

  hasNot(text, "acme");
  hasNot(text, "xyz789");
});

// ---------- known before the first word is written ----------

test("a session that only a header of the answer names goes from its body too", async () => {
  for (const id of ["Xk7pQ2", "48291"]) {
    const headers = { Location: `/welcome?session=${id}` };
    const body = { error: `Open: ${id}` };

    hasNot(await answered({ headers, body }, {}), id);
  }
});

const CUT: [what: string, body: string, parts: string[]][] = [
  ["in a field", '{"password":"Pa55 phrase batt', ["Pa55", "phrase"]],
  [
    "in an object with such a name",
    '{"a":[1,{"session":{"id":"Xk7pQ2"},"note":"open Xk7pQ2 and more',
    ["Xk7pQ2"],
  ],
  [
    "in JSON inside of JSON",
    JSON.stringify({ log: '{"password":"Pa55 phrase battery"}' }).slice(0, -8),
    ["Pa55", "phrase"],
  ],
  [
    "in front of a name that is cut",
    '{"session":{"id":"Xk7pQ2","note":"is Xk7pQ2","oth',
    ["Xk7pQ2"],
  ],
];
for (const [what, body, parts] of CUT) {
  test(`when the connection ends, a secret that only this answer has goes: ${what}`, async () => {
    const text = await answered({ body, end: "cut" }, {});

    for (const part of parts) {
      hasNot(text, part);
    }
    assert.match(section(text, 3), /\{/u);
  });
}

test("JSON inside of a text is read with the names around a field", async () => {
  const inner = JSON.stringify({ session: { id: "Xk7pQ2" } });
  for (const body of [
    { log: inner, error: "Open: Xk7pQ2" },
    { error: `Refused ${inner}, because Xk7pQ2 is open` },
  ]) {
    hasNot(await answered({ body }, {}), "Xk7pQ2");
  }
  const headers = { "Content-Type": "text/javascript" };
  hasNot(await answered({ headers, body: `cb(${inner})` }, {}), "Xk7pQ2");
});

// ---------- what a variable holds ----------

const HELD: [what: string, value: string, part: string][] = [
  [
    "the id in a signed cookie",
    "sid=s%3AXk7pQ2.a8fj3kd9; theme=dark",
    "Xk7pQ2",
  ],
  ["a cookie of letters", "sid=sesamopen; theme=dark", "sesamopen"],
  ["a cookie in quotes", 'theme=dark; sid="sesamopen"', "sesamopen"],
  ["a token of letters", "Bearer sesamopen", "sesamopen"],
  ["a password of letters after a user", "demo:sesamopen", "sesamopen"],
  [
    "a word in an address",
    "https://files.example.com/a?token=sesamopen",
    "sesamopen",
  ],
  [
    "a word behind the # of an address",
    "https://example.com/a#token=sesamopen&x=1",
    "sesamopen",
  ],
  ["a piece of a path", "https://example.com/hooks/T0kn-9/x", "T0kn-9"],
  ["a word in a form", "user=demo&token=sesamopen", "sesamopen"],
  ["a word in a list", "user: demo, token: sesamopen", "sesamopen"],
  ["a cookie with & in it", "a=1; sid=kq&7!zx,9; b=2", "kq&7!zx,9"],
  ["an encoded cookie with & in it", "a=1; sid=kq%267!zx; b=2", "kq&7!zx"],
  ["an encoded cookie with ; in it", "a=1; sid=kq%3B7!zx; b=2", "kq;7!zx"],
  ["a form with & in a value", "a=1&token=kq%267!zx&b=2", "kq&7!zx"],
  ["a list with ; in a value", "a=1,token=kq;7!zx,b=2", "kq;7!zx"],
  ["cookies on several lines", "a=1; sid=kq&7!zx\nb=2; c=3", "kq&7!zx"],
  ["an encoded path", "https://example.com/hooks/kq%267!zx/x", "kq&7!zx"],
  ["an encoded user", "https://kq%267!zx@example.com/a", "kq&7!zx"],
  ["a word behind a name and spaces", "token = sesamopen", "sesamopen"],
  ["a word in XML", "<token>sesamopen</token>", "sesamopen"],
  ["a word in a nested form", "user[token]=sesamopen", "sesamopen"],
  ["a word in words", "host=db password=sesamopen user=demo", "sesamopen"],
  [
    "a word in an address of two servers",
    "mongodb://demo:sesamopen@a.example:1,b.example:2/x",
    "sesamopen",
  ],
  ["a word in front of a server", "demo:sesamopen@example.com", "sesamopen"],
  ["a word between two colons", "demo:sesamopen:x", "sesamopen"],
  ["a word behind a scheme", 'Token token="sesamopen", x="1"', "sesamopen"],
  ["a word in a header", "Authorization: Bearer sesamopen", "sesamopen"],
  ["a word as a user", "https://sesamopen@example.com/x", "sesamopen"],
  ["a token in JSON", '{"token":"dev-token-1"}', "dev-token-1"],
  ["a phrase in JSON", '{"a":[{"b":"open sesame now"}]}', "open sesame now"],
];
for (const [what, value, part] of HELD) {
  test(`what a variable holds is a secret, also a word: ${what}`, async () => {
    const body = { error: `Open: ${part}` };

    hasNot(await answered({ body }, { QADADDY_KEY: value }), part);
  });
}

// ---------- every place in the file ----------

test("a password that is a word goes from the name of the recording and from an option, and the command stays one", async () => {
  const ran = await runAgainst(() => ({ status: 500 }), {
    recordings: {
      "sesamopen.har.json": harOf([
        call(1, "GET", "/api/a", { response: { ok: true } }),
      ]),
    },
    args: ["--", "--grep=sesamopen"],
    env: { QADADDY_PASSWORD: "sesamopen" },
  });
  const text = fileOf(ran);

  hasNot(text, "sesamopen");
  assert.match(
    section(text, 7),
    /npx qadaddy run redacted-QADADDY_PASSWORD\.har\.json -- --grep=redacted-QADADDY_PASSWORD/u
  );
});

test("a password goes from the name of the test, which has no signs of its own", async () => {
  const entry = call(1, "GET", "/api/a", { response: { ok: true } });
  for (const [password, left] of [
    ["Summer2024!", "Summer2024"],
    ["open the sesame", "open-the-sesame"],
  ] as const) {
    const text = fileOf(
      await runAgainst(() => ({ status: 500 }), {
        recordings: { [`${password}.har.json`]: harOf([entry]) },
        env: { QADADDY_PASSWORD: password },
      })
    );

    hasNot(text, password);
    hasNot(text, left);
  }
});

test("a password that is a word of the command leaves no gap in it", async () => {
  for (const password of ["qadaddy", "json", "grep"]) {
    const text = fileOf(
      await runAgainst(thirdIs({ status: 404 }), {
        args: ["--", "--grep=rooms"],
        env: { QADADDY_PASSWORD: password },
      })
    );

    assert.match(
      section(text, 7),
      /npx qadaddy run rooms\.har\.json -- --grep=rooms/u
    );
  }
});

test("a secret in the name of a header goes", async () => {
  const headers = { "X-Xk7pQ2": "yes", "X-Key-Xk7pQ2": "a1b2" };
  const recorded = call(1, "GET", "/api/a", { headers, response: { ok: 1 } });
  const text = fileOf(
    await runAgainst(() => ({ status: 500 }), {
      recordings: { "a.har.json": harOf([recorded]) },
      env: { QADADDY_TOKEN: "Xk7pQ2", QADADDY_X_KEY_XK7PQ2: "a1b2" },
    })
  );

  hasNot(text, "Xk7pQ2");
  hasNot(text, "XK7PQ2");
});

test("a password in an address does not stay as the name of a variable in the code", async () => {
  for (const [password, name] of [
    ["open-sesame", "openSesame"],
    ["sesame", "sesame"],
  ] as const) {
    const recording = harOf(
      [
        call(1, "POST", `/api/${password}`, { response: { id: TOKEN } }),
        call(2, "GET", `/api/x/${TOKEN}`, { response: { ok: true } }),
      ],
      {},
      { redact: false }
    );
    const text = fileOf(
      await runAgainst(
        ({ method }) =>
          method === "GET" ? { status: 500 } : { body: { id: LIVE_TOKEN } },
        {
          recordings: { "a.har.json": recording },
          env: { QADADDY_PASSWORD: password },
        }
      )
    );

    hasNot(text, password);
    hasNot(text, name);
    assert.match(section(text, 7), /\$\{step1\.id\}/u);
  }
});

test("a secret that is a number leaves no gap in what the tool says about the status", async () => {
  const env = { QADADDY_PIN: "404" };
  const text = await answered({ status: 404, body: { got: 404 } }, env);

  assert.match(section(text, 1), /^It got 404 Not Found\./mu);
  assert.match(section(text, 3), /"got": 900000000\d+/u);
});

// ---------- JSON that is none ----------

const SESSION = '{"session":{"id":"Xk7pQ2"}}';
test("wherever the connection ends behind a session, its id goes", async () => {
  const whole = `{"a":[{"session":{"id":"Xk7pQ2","open":true},"b":[1]}],"c":"is Xk7pQ2","d":{}}`;
  const ends = Array.from(
    { length: whole.length - whole.indexOf('Q2"') - 4 },
    (_, index) => whole.indexOf('Q2"') + 3 + index
  );
  for (const end of ends) {
    const body = whole.slice(0, end);
    hasNot(await answered({ body, end: "cut" }, {}), "Xk7pQ2");
  }
});

const PIECES: [what: string, text: string][] = [
  ["two pieces in a line", `before=${SESSION} after={"status":"ok"}`],
  ["a piece behind a word in brackets", `[warn] 'it's "open ${SESSION}`],
  ["a piece that is broken, and one that is not", `{"a": "b\n${SESSION}`],
  ["a comma too many", '{"session":{"id":"Xk7pQ2",},}'],
  ["names without quotes", "{ session: { id: 'Xk7pQ2' } }"],
  ["as Python prints it", "{'session': {'id': 'Xk7pQ2', 'a': None}}"],
  ["a list", '{"session":["a",["Xk7pQ2"]]}'],
  ["a list of Ruby", '{"session"=>{"id"=>"Xk7pQ2"}}'],
  ["a list of Ruby with symbols", '{:session=>{:id=>"Xk7pQ2"}}'],
  ["a list of PHP", "array('session' => array('id' => 'Xk7pQ2'))"],
  ["a list as PHP prints it", "Array\n(\n  [session] => Xk7pQ2\n)\n"],
  ["a number", '{"ok":1} {"session":{"id":"Xk7pQ2","pin":48291}} 48291'],
];
for (const [what, piece] of PIECES) {
  test(`a session goes from a text with ${what}`, async () => {
    const text = `${piece} and Xk7pQ2`;
    const headers = { "Content-Type": "text/plain" };

    for (const answer of [{ body: { error: text } }, { headers, body: text }]) {
      const file = await answered(answer, {});
      hasNot(file, "Xk7pQ2");
      hasNot(file, "48291");
      assert.match(section(file, 3), / and redacted-/u);
    }
  });
}

test("the names and schemes in a variable are no secrets", async () => {
  const error = "Bearer, Authorization, password, planner, postgresql";
  const file = await answered(
    { body: { error } },
    {
      QADADDY_HEADER: "Authorization: Bearer sesamopen",
      QADADDY_DSN: "host=db password=sesamopen",
      QADADDY_USER: '{"password":"sesamopen"}',
      QADADDY_DB: "url=postgresql://demo:sesamopen@a.example:1,b.example:2/x",
      QADADDY_FORM: "user[password]=sesamopen",
      QADADDY_SOURCE: "https://planner:sesamopen@example.com/x",
    }
  );

  assert.ok(section(file, 3).includes(error));
});

test("a secret with the signs of a list of Ruby in it goes as a whole", async () => {
  const error = `${JSON.stringify({ session: { id: "kq=>7z" } })} and kq=>7z`;
  const file = await answered({ body: { error } }, {});

  hasNot(file, "kq=>7z");
  hasNot(file, ">7z");
});

test("a secret in single quotes goes as a whole, also when it holds a comma", async () => {
  const error = "{'session': {'id': 'kq, 7zxw-91'}} and kq, 7zxw-91";
  const file = await answered({ body: { error } }, {});

  hasNot(file, "7zxw-91");
  hasNot(file, "kq,");
});
