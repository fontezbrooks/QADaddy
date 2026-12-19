// The headers that a page added to its calls, in each kind of script that sends the calls itself. The site here refuses a call without
// `apikey`, as Supabase does. The bash and the TypeScript script are started as a person starts them, against a local server. The
// Playwright and the refusal test run against stand-ins.

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";

import { GENERATORS, chainOf, refusalTest } from "../lib/recording.ts";
import type { Entry, NamedValue } from "../lib/types.ts";
import {
  get,
  itemAt,
  messageOf,
  portOf,
  stringOf,
  listening,
  endOf,
} from "./helpers.ts";
import {
  MAKE,
  READ,
  REFUSE,
  SIGN_IN,
  UUID,
  recordingOf,
  runNotes,
} from "./refusal-recordings.ts";
import { answer, play } from "./stand-in.ts";

// the file that a command in a marker value would make
const RAN = "ran-a-command";
const CHAIN = [SIGN_IN, MAKE, READ];
const KEY = { name: "apikey", value: "pk-recorded-1" };
const SESSION = "8f010317cd0958832135bbeb9b5434b83550416af56f65f1";
const LIVE = { QADADDY_PASSWORD: "a", QADADDY_APIKEY: "pk-live-2" };

/** The entry with these headers before its own. */
const withHeaders = (entry: Entry, headers: NamedValue[]): Entry => ({
  ...entry,
  request: {
    ...entry.request,
    headers: [...headers, ...(entry.request.headers ?? [])],
  },
});
/** The chain with `apikey` in each call, and `headers` in the one that makes the record. */
const chainWith = (...headers: NamedValue[]): Entry[] =>
  CHAIN.map((entry) =>
    withHeaders(entry, entry === MAKE ? [KEY, ...headers] : [KEY])
  );

// ---------- each kind of script, run ----------

type Env = Record<string, string>;
type Headers = Record<string, unknown>;
interface Call {
  method: string;
  path: string;
  headers: Headers;
}
/** What a script did: whether it passed, what it said, and the calls that the site got, with the names of the headers in small letters. */
interface Ran {
  isPassed: boolean;
  said: string;
  calls: Call[];
}

let server: Server;
let base = "";
let dir = "";
let calls: Call[] = [];

const small = (headers: Headers): Headers =>
  Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])
  );
const notesAnswer = (
  method: string,
  path: string
): [status: number, body: unknown] => {
  if (path === "/login") {
    return [200, { accessToken: "token-of-this-run-0001" }];
  }
  return method === "POST"
    ? [201, { id: UUID }]
    : [200, { id: UUID, text: "hi" }];
};
const siteAnswer = ({
  method,
  path,
  headers,
}: Call): [status: number, body: unknown] => {
  if (headers.apikey === undefined) {
    return [401, { message: "No API key found in request" }];
  }
  return notesAnswer(method, path);
};

before(async () => {
  server = createServer((request, response) => {
    const call = {
      method: request.method ?? "",
      path: request.url ?? "",
      headers: request.headers,
    };
    calls = [...calls, call];
    const [status, body] = siteAnswer(call);
    request
      .resume()
      .on("end", () => response.writeHead(status).end(JSON.stringify(body)));
  });
  await listening(server);
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-page-headers-"));
});

beforeEach(() => {
  calls = [];
  rmSync(nodePath.join(dir, RAN), { force: true });
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const scriptOf = (
  language: keyof typeof GENERATORS,
  entries: Entry[],
  redact = true
): string => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return GENERATORS[language](steps, activeLinks, { redact });
};

const start = async (
  program: string,
  script: string,
  env: Env
): Promise<Ran> => {
  // bash does not look at the name
  const file = nodePath.join(dir, `${randomUUID()}.mts`);
  writeFileSync(file, script);
  calls = [];
  const ended: unknown = await endOf(
    promisify(execFile)(program, [file], {
      cwd: dir,
      env: { PATH: process.env.PATH, BASE_URL: base, ...env },
    })
  );
  return {
    isPassed: get(ended, "code") === 0,
    said: stringOf(get(ended, "stderr"), "its errors"),
    calls,
  };
};

const callOf = ({
  method,
  url,
  headers,
}: {
  method: string;
  url: string;
  headers: Headers;
}): Call => ({
  method,
  path: new URL(url).pathname,
  headers: small(headers),
});

const playTest = async (script: string, env: Env): Promise<Ran> => {
  const { sent, error } = await play(script, {
    env,
    reply: (call) => answer(...siteAnswer(callOf(call))),
  });
  return {
    isPassed: error === null,
    said: error === null ? "" : messageOf(error),
    calls: sent.map(callOf),
  };
};

/** The refusal test. Its calls without sign-in are among `calls`. */
const playRefusals = async (entries: Entry[], env: Env): Promise<Ran> => {
  const { sent, problems, skippedTests } = await runNotes(entries, REFUSE, {
    env,
    real: ({ headers }) =>
      small(headers).apikey === undefined ? { status: 401 } : undefined,
  });
  return {
    isPassed: problems.length === 0,
    said: [...problems, ...skippedTests].join("\n"),
    calls: sent.map(({ method, url, headers }) => ({
      method,
      path: new URL(url).pathname,
      headers: small(headers),
    })),
  };
};

const missingTools = ["bash", "curl", "jq"].filter(
  (tool) => spawnSync(tool, ["--version"]).error !== undefined
);

interface Kind {
  textOf: (entries: Entry[]) => string;
  run: (entries: Entry[], env: Env, redact?: boolean) => Promise<Ran>;
  skip: string | false;
}
const KINDS: Record<string, Kind> = {
  bash: {
    textOf: (entries) => scriptOf("bash", entries),
    run: (entries, env, redact) =>
      start("bash", scriptOf("bash", entries, redact), env),
    skip: missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false,
  },
  TypeScript: {
    textOf: (entries) => scriptOf("typescript", entries),
    run: (entries, env, redact) =>
      start(process.execPath, scriptOf("typescript", entries, redact), env),
    skip: false,
  },
  Playwright: {
    textOf: (entries) => scriptOf("playwright", entries),
    run: (entries, env, redact) =>
      playTest(scriptOf("playwright", entries, redact), env),
    skip: false,
  },
  refusal: {
    textOf: (entries) => refusalTest(recordingOf(entries)).text,
    run: playRefusals,
    skip: false,
  },
};

/** The calls that make the record, which hold the headers under test. */
const makers = ({ calls: all }: Ran): Call[] =>
  all.filter(({ method, path }) => method === "POST" && path === "/notes");
/** The values of a header in those calls, each once. */
const sentAs = (ran: Ran, name: string): unknown[] => [
  ...new Set(makers(ran).map(({ headers }) => headers[name.toLowerCase()])),
];

// What a page adds to a call, with a name and a value that say nothing of a secret.
const PLAIN: Record<string, string> = {
  Prefer: "return=representation",
  "Accept-Profile": "sales",
  "Content-Profile": "sales",
  "trpc-accept": "application/jsonl",
  "api-version": "2024-06-01-preview",
  "tenant-id": "7d444840-9dc0-41d1-b245-5ffdce74fad2",
  "apollo-require-preflight": "true",
  Range: "bytes=0-10",
  "hx-current-url":
    "http://a.test/rooms/7d444840-9dc0-41d1-b245-5ffdce74fad2?tab=all",
  traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "Cache-Control": "no-store",
  "If-Match": "*",
  "X-Requested-With": "XMLHttpRequest",
  "X-Tenant-Id": "7d444840-9dc0-41d1-b245-5ffdce74fad2",
  "X-Request-Id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "correlation-id": "5cf92f3577b34da6a3ce929d0e0e4737",
  "Trace-Id": "6df92f3577b34da6a3ce929d0e0e4738",
  "X-Amz-Date": "20261218T152922Z",
};

// What a name or a value can hold to get out of its place.
const ODD: Record<string, string> = {
  "a single quote": `a';touch ${RAN};'`,
  "a double quote": `a";touch ${RAN};"`,
  "a backtick": `a\`touch ${RAN}\``,
  "a command in $()": `a$(touch ${RAN})`,
  "a template expression": `a\${process.exit(7)}`,
  "a backslash": `a\\';touch ${RAN};\\";\\`,
};
const UNSENDABLE: Record<string, string> = {
  "a line end": `a\ntouch ${RAN}\n`,
  "a line end and a header of its own": "a\r\nX-Role: admin",
  "U+2028": `a\u2028touch ${RAN}//\u2028`,
  "U+2029": `a\u2029touch ${RAN}//\u2029`,
  "a letter that is not ASCII": "é",
  "no text": "",
  "only a space": " ",
};

for (const [kind, { textOf, run, skip }] of Object.entries(KINDS)) {
  test(
    `${kind}: a call that the site refuses without apikey passes`,
    { skip },
    async () => {
      const ran = await run(chainWith(), LIVE);

      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(
        [...new Set(ran.calls.map(({ headers }) => headers.apikey))],
        ["pk-live-2"]
      );
    }
  );

  test(
    `${kind}: each header that the page added is sent as it was recorded`,
    { skip },
    async () => {
      const ran = await run(
        chainWith(
          ...Object.entries(PLAIN).map(([name, value]) => ({ name, value }))
        ),
        LIVE
      );

      assert.ok(ran.isPassed, ran.said);
      assert.ok(makers(ran).length > 0);
      for (const [name, value] of Object.entries(PLAIN)) {
        assert.deepEqual(sentAs(ran, name), [value], name);
      }
    }
  );

  test(`${kind}: the headers have their recorded names and stand in their recorded order`, () => {
    const script = textOf(
      chainWith(
        { name: "Prefer", value: "1" },
        { name: "X-Second", value: "2" },
        { name: "aThird", value: "3" }
      )
    );

    assert.match(
      script.replaceAll(" \\\n", " "),
      /\bapikey: .*\bPrefer: .*\bX-Second"?: .*\baThird: .*\bAuthorization: /u
    );
  });

  test(
    `${kind}: a secret is read from the new name only, and the message names it`,
    { skip },
    async () => {
      const ran = await run(chainWith(), {
        QADADDY_PASSWORD: "a",
        APIKEY: "MARKER",
        apikey: "MARKER",
      });

      assert.equal(ran.isPassed, false);
      assert.match(ran.said, /\bQADADDY_APIKEY\b/u);
      assert.ok(!JSON.stringify([ran.calls, ran.said]).includes("MARKER"));
    }
  );

  for (const [what, value] of Object.entries(ODD)) {
    test(
      `${kind}: a header value with ${what} is sent as it was recorded, and runs nothing`,
      { skip },
      async () => {
        const ran = await run(chainWith({ name: "Prefer", value }), LIVE);

        assert.ok(ran.isPassed, ran.said);
        assert.deepEqual(sentAs(ran, "Prefer"), [value]);
        assert.equal(existsSync(nodePath.join(dir, RAN)), false);
      }
    );

    test(
      `${kind}: a header name with ${what} breaks no script, and runs nothing`,
      { skip },
      async () => {
        const entries = chainWith({ name: value, value: "recorded" });

        const ran = await run(entries, LIVE);

        assert.ok(ran.isPassed, ran.said);
        assert.equal(existsSync(nodePath.join(dir, RAN)), false);
        assert.match(
          textOf(entries),
          /^ *(?:#|\/\/) The header a.* is not sent: /mu
        );
      }
    );

    // its helper makes the test without the recorded secrets
    if (kind === "refusal") {
      continue;
    }
    test(
      `${kind}: a secret header value with ${what} that is kept in the script is sent as it was recorded, and runs nothing`,
      { skip },
      async () => {
        const ran = await run(
          chainWith({ name: "api-key", value }),
          { QADADDY_PASSWORD: "a" },
          false
        );

        assert.ok(ran.isPassed, ran.said);
        assert.deepEqual(sentAs(ran, "api-key"), [value]);
        assert.equal(existsSync(nodePath.join(dir, RAN)), false);
      }
    );
  }

  test(
    `${kind}: a name of odd signs that HTTP allows is sent`,
    { skip },
    async () => {
      const ran = await run(
        chainWith({ name: "a'`$&*!b", value: "recorded" }),
        LIVE
      );

      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(sentAs(ran, "a'`$&*!b"), ["recorded"]);
    }
  );

  for (const [what, value] of Object.entries(UNSENDABLE)) {
    for (const [part, header] of Object.entries({
      value: { name: "Prefer", value },
      "secret value": { name: "api-key", value },
      name: { name: value, value: "recorded" },
    })) {
      test(
        `${kind}: a header whose ${part} is or has ${what} is not sent, and a line says so`,
        { skip },
        async () => {
          const entries = chainWith(header);

          const ran = await run(entries, LIVE);

          assert.ok(ran.isPassed, ran.said);
          assert.equal(existsSync(nodePath.join(dir, RAN)), false);
          assert.deepEqual(
            [
              sentAs(ran, "Prefer"),
              sentAs(ran, "api-key"),
              sentAs(ran, "X-Role"),
            ],
            [[undefined], [undefined], [undefined]]
          );
          assert.match(
            textOf(entries),
            /^ *(?:#|\/\/) The header .*is not sent: /mu
          );
        }
      );
    }
  }

  test(
    `${kind}: one header recorded in two cases is one variable`,
    { skip },
    async () => {
      const entries = CHAIN.map((entry, index) =>
        withHeaders(entry, [
          { name: index === 1 ? "APIKey" : "apikey", value: "pk-recorded-1" },
        ])
      );

      const ran = await run(entries, LIVE);

      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(
        [...new Set(ran.calls.map(({ headers }) => headers.apikey))],
        ["pk-live-2"]
      );
    }
  );

  test(
    `${kind}: a header that is there twice in one call is sent as HTTP reads it, the values after each other`,
    { skip },
    async () => {
      const twice = [
        { name: "Prefer", value: "return=minimal" },
        { name: "prefer", value: "count=exact" },
      ];

      const ran = await run(
        chainWith(
          ...twice,
          { name: "api-key", value: "same" },
          { name: "api-key", value: "same" }
        ),
        { ...LIVE, QADADDY_API_KEY: "live-key" }
      );

      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(
        [
          sentAs(ran, "Prefer"),
          sentAs(ran, "api-key").filter((value) => value !== undefined),
        ],
        [["return=minimal, count=exact"], ["live-key"]]
      );
    }
  );

  test(
    `${kind}: two headers whose names become one variable get a variable each when their values differ`,
    { skip },
    async () => {
      const ran = await run(
        chainWith(
          { name: "api-key", value: "one" },
          { name: "api.key", value: "two" }
        ),
        { ...LIVE, QADADDY_API_KEY: "live-1", QADADDY_API_KEY_2: "live-2" }
      );

      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(
        ["api-key", "api.key"].map((name) =>
          sentAs(ran, name).filter((value) => value !== undefined)
        ),
        [["live-1"], ["live-2"]]
      );
    }
  );

  for (const keyName of ["Idempotency-Key", "X-Idempotency-Key"]) {
    test(
      `${kind}: an ${keyName} is a new UUID in each run`,
      { skip },
      async () => {
        const recorded = "992c7f4e-7223-4389-93e6-58cf282da066";
        const entries = chainWith({ name: keyName, value: recorded });

        const runs = [await run(entries, LIVE), await run(entries, LIVE)];

        for (const ran of runs) {
          assert.ok(ran.isPassed, ran.said);
        }
        const keys = runs.flatMap((ran) =>
          makers(ran).map(({ headers }) =>
            String(headers[keyName.toLowerCase()])
          )
        );
        for (const key of keys) {
          assert.match(
            key,
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
          );
        }
        assert.equal(
          new Set([recorded, ...keys]).size,
          keys.length + 1,
          "no call has the key of another one"
        );
        assert.ok(!textOf(entries).includes(recorded));
      }
    );

    test(
      `${kind}: an ${keyName} that was recorded in quotes, as the standard writes it, is sent in quotes`,
      { skip },
      async () => {
        const ran = await run(
          chainWith({
            name: keyName.toLowerCase(),
            value: '"992c7f4e-7223-4389-93e6-58cf282da066"',
          }),
          LIVE
        );

        assert.ok(ran.isPassed, ran.said);
        for (const { headers } of makers(ran)) {
          assert.match(
            String(headers[keyName.toLowerCase()]),
            /^"[0-9a-f-]{36}"$/u
          );
        }
      }
    );

    test(
      `${kind}: a call that the page sent again with the same ${keyName} has the same key again, and another one has its own`,
      { skip },
      async () => {
        const make = (key: string, second: number): Entry => ({
          ...withHeaders(MAKE, [KEY, { name: keyName, value: key }]),
          startedDateTime: new Date(
            Date.UTC(2026, 11, 14, 18, 0, second)
          ).toISOString(),
        });
        const entries = [
          withHeaders(SIGN_IN, [KEY]),
          make("key-a", 2),
          make("key-a", 3),
          make("key-b", 4),
        ];

        const ran = await run(entries, LIVE);

        assert.ok(ran.isPassed, ran.said);
        // The refusal test also sends calls without sign-in.
        const [first, again, other] = makers(ran)
          .filter(({ headers }) => headers.authorization !== undefined)
          .map(({ headers }) => headers[keyName.toLowerCase()]);
        assert.match(String(first), /^[0-9a-f-]{36}$/u);
        assert.equal(again, first);
        assert.notEqual(other, first);
      }
    );
  }

  test(
    `${kind}: a secret X- header is read from its variable, and without it nothing is sent`,
    { skip },
    async () => {
      const entries = chainWith({ name: "X-Session-Id", value: SESSION });

      const without = await run(entries, {
        ...LIVE,
        X_SESSION_ID: "MARKER",
        SESSION_ID: "MARKER",
      });
      const ran = await run(entries, {
        ...LIVE,
        QADADDY_X_SESSION_ID: "session-live",
      });

      assert.equal(without.isPassed, false);
      assert.match(without.said, /\bQADADDY_X_SESSION_ID\b/u);
      assert.deepEqual(without.calls, []);
      assert.ok(!without.said.includes("MARKER"));
      assert.ok(ran.isPassed, ran.said);
      assert.ok(sentAs(ran, "X-Session-Id").includes("session-live"));
      assert.ok(
        !JSON.stringify([ran.calls, textOf(entries)]).includes(SESSION)
      );
    }
  );

  test(
    `${kind}: an X- header with a name of odd signs that HTTP allows is one variable, and runs nothing`,
    { skip },
    async () => {
      const name = `X-a'\`$&*!session`;

      const ran = await run(chainWith({ name, value: "recorded" }), {
        ...LIVE,
        QADADDY_X_A_SESSION: "session-live",
      });

      assert.ok(ran.isPassed, ran.said);
      assert.ok(sentAs(ran, name).includes("session-live"));
      assert.equal(existsSync(nodePath.join(dir, RAN)), false);
    }
  );

  // its helper makes the test without the recorded secrets
  for (const [what, value] of Object.entries(kind === "refusal" ? {} : ODD)) {
    test(
      `${kind}: a secret X- header value with ${what} that is kept in the script is sent as it was recorded, and runs nothing`,
      { skip },
      async () => {
        const ran = await run(
          chainWith({ name: "X-Session-Id", value }),
          { QADADDY_PASSWORD: "a" },
          false
        );

        assert.ok(ran.isPassed, ran.said);
        assert.deepEqual(sentAs(ran, "X-Session-Id"), [value]);
        assert.equal(existsSync(nodePath.join(dir, RAN)), false);
      }
    );
  }
}

test("refusal: a call that must be refused and the call of the second user have an Idempotency-Key of their own", async () => {
  const ran = await playRefusals(
    chainWith({ name: "Idempotency-Key", value: "key-a" }),
    { ...LIVE, QADADDY_EMAIL_2: "b@example.com", QADADDY_PASSWORD_2: "b" }
  );

  const keys = makers(ran).map(({ headers }) => headers["idempotency-key"]);

  assert.ok(ran.isPassed, ran.said);
  assert.equal(
    keys.length,
    3,
    "without sign-in, the real call, and the second user"
  );
  assert.equal(new Set(keys).size, 3);
});

test("refusal: a key that the sign-in call sends too belongs to the app and stays, and another one is taken away with the sign-in", async () => {
  const entries = chainWith({ name: "api-key", value: "user-key-1" });

  const ran = await playRefusals(entries, {
    ...LIVE,
    QADADDY_API_KEY: "user-key-live",
  });

  const alone = itemAt(
    makers(ran).filter(({ headers }) => headers.authorization === undefined),
    0
  );
  assert.ok(ran.isPassed, ran.said);
  assert.deepEqual(
    [alone.headers.apikey, alone.headers["api-key"]],
    ["pk-live-2", undefined]
  );
});
