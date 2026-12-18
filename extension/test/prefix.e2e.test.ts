// No script takes a value that the computer has for something else, such as GITHUB_TOKEN: the name of each variable whose value goes
// to the site begins with QADADDY_. The bash and the TypeScript script are started as a person starts them, against a local
// server. The Playwright, the refusal and the browser test run against stand-ins.

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";

import { buildPlan } from "../lib/codegen.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
  toHar,
} from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  ID,
  SITE,
  call,
  click,
  fill,
  open,
  password,
  recordingOf as visitOf,
} from "./browser-recordings.ts";
import {
  get,
  harEntry,
  itemAt,
  listOf,
  messageOf,
  parse,
  portOf,
  text,
} from "./helpers.ts";
import {
  API,
  BEARER,
  MAKE,
  READ,
  REFUSE,
  SIGN_IN,
  UUID,
  recordingOf,
  runNotes,
} from "./refusal-recordings.ts";
import { answer, play, withLoaded } from "./stand-in.ts";

// the file that a command in a name would make
const RAN = "ran-a-command";
const CONNECT = harEntry({
  method: "POST",
  url: `${API}/connect`,
  headers: { ...BEARER, "X-App-Token": "app-recorded" },
  body: { github_token: "gh-recorded" },
  status: 201,
  second: 4,
});
const CHAIN = [SIGN_IN, MAKE, READ, CONNECT];
const GIVEN = {
  QADADDY_PASSWORD: "a",
  QADADDY_X_APP_TOKEN: "app-live",
  QADADDY_GITHUB_TOKEN: "gh-live",
};
// What a computer can have for something else, under the names that the scripts used before.
const MARKER = "MARKER";
const OF_THE_COMPUTER = Object.fromEntries(
  [
    "GITHUB_TOKEN",
    "X_APP_TOKEN",
    "PASSWORD",
    "EMAIL",
    "EMAIL_2",
    "PASSWORD_2",
    "AUTHORIZATION",
    "COOKIE",
    "ROOM_ID",
  ].map((name) => [name, `${MARKER}-${name}`])
);

// ---------- each kind of script, run ----------

type Env = Record<string, string>;
/** What a script did: whether it passed, what it said, and all that the site got, as one text. */
interface Ran {
  isPassed: boolean;
  said: string;
  got: string;
}

let server: Server;
let base = "";
let dir = "";
let got: unknown[] = [];

const siteAnswer = (
  method: string,
  path: string
): [status: number, body: unknown] =>
  path === "/login"
    ? [200, { accessToken: "token-of-this-run-0001" }]
    : method === "POST"
      ? [201, { id: UUID }]
      : [200, { id: UUID, text: "hi" }];

before(async () => {
  server = createServer((request, response) => {
    const { method = "", url = "", headers } = request;
    let body = "";
    request
      .on("data", (chunk) => {
        body += String(chunk);
      })
      .on("end", () => {
        got = [
          ...got,
          { method, url, headers, data: body === "" ? null : parse(body) },
        ];
        const [status, value] = siteAnswer(method, url);
        response.writeHead(status).end(JSON.stringify(value));
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-prefix-"));
});

beforeEach(() => {
  got = [];
  rmSync(nodePath.join(dir, RAN), { force: true });
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const scriptOf = (
  language: keyof typeof GENERATORS,
  entries: Entry[]
): string => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return GENERATORS[language](steps, activeLinks);
};

const start = async (
  program: string,
  script: string,
  env: Env
): Promise<Ran> => {
  // bash does not look at the name
  const file = nodePath.join(dir, `${randomUUID()}.mts`);
  writeFileSync(file, script);
  const ended: unknown = await promisify(execFile)(program, [file], {
    cwd: dir,
    env: { PATH: process.env.PATH, BASE_URL: base, ...env },
  }).then(
    (output) => ({ ...output, code: 0 }),
    (error: unknown) => error
  );
  return {
    isPassed: get(ended, "code") === 0,
    said: text(get(ended, "stderr"), "its errors"),
    got: JSON.stringify(got),
  };
};

const outcome = (problem: string, sent: unknown): Ran => ({
  isPassed: problem === "",
  said: problem,
  got: JSON.stringify(sent),
});

const playTest = async (script: string, env: Env): Promise<Ran> => {
  const { sent, error } = await play(script, {
    env,
    reply: ({ method, url }) =>
      answer(...siteAnswer(method, new URL(url).pathname)),
  });
  return outcome(error === null ? "" : messageOf(error), sent);
};

const playRefusals = async (entries: Entry[], env: Env): Promise<Ran> => {
  const { sent, problems, skippedTests } = await runNotes(entries, REFUSE, {
    env,
  });
  return outcome([...problems, ...skippedTests].join("\n"), sent);
};

const OPENED = "the page was opened";
/** Runs a browser test up to the place where it opens its first page. It has read its variables then. `got` is the address. */
const playBrowser = async (env: Env): Promise<Ran> => {
  const opened: string[] = [];
  const page = {
    on: () => page,
    context: () => ({
      on: () => page,
      newCDPSession: async () => ({ send: async () => {}, on: () => {} }),
    }),
    route: async () => {},
    goto: async (address: string) => {
      opened.push(address);
      throw new Error(OPENED);
    },
  };
  const error = await withLoaded(
    browserTest(visitOf(CLICKED, CLICKS)).text,
    env,
    ({ tests }) =>
      itemAt(tests, 0)
        .body({ page })
        .then(
          () => null,
          (error_: unknown) => error_
        )
  );
  const said = messageOf(error);
  return outcome(said === OPENED ? "" : said, opened);
};

// A visit to the page of an old room, where somebody signs in and types a token.
const CLICKS = [
  open(1, `${SITE}/rooms/${ID}`),
  fill(2, "Email", "sam@example.com"),
  password(3),
  fill(4, "GitHub_token", "gh-recorded"),
  click(5, "Connect"),
];
const CLICKED = [
  call(0.5, "GET", "/api/rooms", { response: { data: [{ id: ID }] } }),
  call(5.1, "POST", "/api/connect", {
    body: {
      email: "sam@example.com",
      password: "secret-1",
      github_token: "gh-recorded",
    },
  }),
];
const TYPED = { QADADDY_PASSWORD: "a", QADADDY_GITHUB_TOKEN: "gh-live" };

const missingTools = ["bash", "curl", "jq"].filter(
  (tool) => spawnSync(tool, ["--version"]).error !== undefined
);
const NO_BASH =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

/** The scripts that send the calls of `entries`. */
const SENDERS: Record<
  string,
  { run: (entries: Entry[], env: Env) => Promise<Ran>; skip: string | false }
> = {
  bash: {
    run: (entries, env) => start("bash", scriptOf("bash", entries), env),
    skip: NO_BASH,
  },
  TypeScript: {
    run: (entries, env) =>
      start(process.execPath, scriptOf("typescript", entries), env),
    skip: false,
  },
  Playwright: {
    run: (entries, env) => playTest(scriptOf("playwright", entries), env),
    skip: false,
  },
};
const KINDS: Record<
  string,
  { run: (env: Env) => Promise<Ran>; given: Env; skip: string | false }
> = {
  ...Object.fromEntries(
    Object.entries(SENDERS).map(([kind, { run, skip }]) => [
      kind,
      { run: (env: Env) => run(CHAIN, env), given: GIVEN, skip },
    ])
  ),
  refusal: {
    run: (env) => playRefusals(CHAIN, env),
    given: {
      ...GIVEN,
      QADADDY_EMAIL_2: "b@example.com",
      QADADDY_PASSWORD_2: "b",
    },
    skip: false,
  },
  browser: { run: playBrowser, given: TYPED, skip: false },
};
const without = (env: Env, name: string): Env =>
  Object.fromEntries(Object.entries(env).filter(([other]) => other !== name));

for (const [kind, { run, given, skip }] of Object.entries(KINDS)) {
  test(
    `${kind}: a GITHUB_TOKEN of the computer is not sent, and the message names the variable to set`,
    { skip },
    async () => {
      const ran = await run({
        ...without(given, "QADADDY_GITHUB_TOKEN"),
        ...OF_THE_COMPUTER,
      });

      assert.ok(!ran.got.includes(MARKER), ran.got);
      assert.equal(ran.isPassed, false);
      assert.match(ran.said, /\bQADADDY_GITHUB_TOKEN\b/u);
      assert.ok(!ran.said.includes(MARKER), ran.said);
    }
  );

  test(
    `${kind}: with the new names set it passes, and nothing of the computer is sent`,
    { skip },
    async () => {
      const ran = await run({ ...given, ...OF_THE_COMPUTER });

      assert.ok(ran.isPassed, ran.said);
      assert.ok(ran.got !== "[]" && !ran.got.includes(MARKER), ran.got);
    }
  );

  // its values are typed into a page: demo/tests/cli-browser.spec.ts does that
  if (kind === "browser") {
    continue;
  }
  test(
    `${kind}: the site gets the values of the new names, and the recorded address when none is set`,
    { skip },
    async () => {
      const plain = await run(given);
      got = [];
      const other = await run({ ...given, QADADDY_EMAIL: "ann@example.com" });

      for (const value of [
        '"gh-live"',
        '"app-live"',
        '"password":"a"',
        '"email":"sam@example.com"',
      ]) {
        assert.ok(plain.got.includes(value), `${value} in ${plain.got}`);
      }
      assert.ok(
        other.got.includes('"email":"ann@example.com"') &&
          !other.got.includes("sam@example.com"),
        other.got
      );
    }
  );
}

test("refusal: an account of the computer is not taken for the second user, and the skipped test names what to set", async () => {
  const { got: sent, said } = await playRefusals(CHAIN, {
    ...GIVEN,
    ...OF_THE_COMPUTER,
  });

  assert.equal(
    said,
    "NOT tested as another user: 1 call. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account."
  );
  assert.ok(!sent.includes(MARKER), sent);
});

test("browser: the id of an old record is the recorded one, or the one in the new name", async () => {
  const plain = await playBrowser({ ...TYPED, ROOM_ID: "of-the-computer" });
  const other = await playBrowser({
    ...TYPED,
    QADADDY_ROOM_ID: "room-of-this-test",
  });

  assert.deepEqual(
    [plain.got, other.got],
    [ID, "room-of-this-test"].map((id) =>
      JSON.stringify([`${SITE}/rooms/${id}`])
    )
  );
});

// A session that is older than the recording.
const SESSION = [
  harEntry({
    url: `${API}/notes`,
    headers: { Cookie: "sid=recorded", Authorization: "Bearer recorded-1" },
    second: 1,
  }),
];
for (const [kind, { run, skip }] of Object.entries(SENDERS)) {
  test(
    `${kind}: the cookie and the token of a session are read from the new names only`,
    { skip },
    async () => {
      const noCookie = await run(SESSION, {
        ...OF_THE_COMPUTER,
        QADADDY_AUTHORIZATION: "Bearer live",
      });
      const noToken = await run(SESSION, {
        ...OF_THE_COMPUTER,
        QADADDY_COOKIE: "sid=live",
      });
      const both = await run(SESSION, {
        ...OF_THE_COMPUTER,
        QADADDY_COOKIE: "sid=live",
        QADADDY_AUTHORIZATION: "Bearer live",
      });

      assert.match(noCookie.said, /\bQADADDY_COOKIE\b/u);
      assert.match(noToken.said, /\bQADADDY_AUTHORIZATION\b/u);
      assert.ok(both.isPassed, both.said);
      assert.ok(
        both.got.includes('"sid=live"') &&
          both.got.includes('"Bearer live"') &&
          !both.got.includes(MARKER),
        both.got
      );
    }
  );
}

// ---------- names that could get out of their place ----------

/** The names under which a script reads the secrets of `entries`. */
const namesOf = (entries: Entry[]): string[] => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return buildPlan(steps, activeLinks, true).secrets.map(({ name }) => name);
};
const sends = (body: unknown, headers: Env = {}): Entry[] => [
  harEntry({
    method: "POST",
    url: `${API}/connect`,
    headers,
    body,
    status: 201,
    second: 1,
  }),
];
// A name that bash, TypeScript and a YAML file all take as it is.
const PLAIN_NAME = /^QADADDY_[A-Z0-9_]+$/u;
const ODD: Record<string, Entry[]> = {
  "a single quote": sends({ [`token';touch ${RAN};'`]: "recorded" }),
  "a double quote": sends({ [`token";touch ${RAN};"`]: "recorded" }),
  "a backtick": sends({ [`token\`touch ${RAN}\``]: "recorded" }),
  "a command in $()": sends({ [`token$(touch ${RAN})`]: "recorded" }),
  "a line end": sends({ [`token\ntouch ${RAN}\n`]: "recorded" }),
  "U+2028": sends({ [`token\u2028touch ${RAN}//\u2028`]: "recorded" }),
  "U+2029": sends({ [`token\u2029touch ${RAN}//\u2029`]: "recorded" }),
  "a digit in front": sends({ "2fa_token": "recorded" }),
  "only signs, under a secret name": sends({ token: { "!$`'\"": "recorded" } }),
  "signs, in a header": sends({}, { "X-$'`-Token": "recorded" }),
};
for (const [what, entries] of Object.entries(ODD)) {
  test(`a recorded name with ${what} gives one plain name with the prefix`, () => {
    const names = namesOf(entries);

    assert.equal(names.length, 1);
    assert.match(itemAt(names, 0), PLAIN_NAME);
  });

  for (const [kind, { run, skip }] of Object.entries(SENDERS)) {
    test(
      `${kind}: a recorded name with ${what} is read from its variable, and runs nothing`,
      { skip },
      async () => {
        const {
          isPassed,
          said,
          got: sent,
        } = await run(entries, { [itemAt(namesOf(entries), 0)]: "live-value" });

        assert.ok(isPassed, said);
        assert.ok(sent.includes("live-value"), sent);
        assert.equal(existsSync(nodePath.join(dir, RAN)), false);
      }
    );
  }
}

test("a password field whose name has only signs, or that has none, gives a plain name in the browser test", () => {
  const readFor = (field: string) =>
    browserTest(
      visitOf([], [open(1), { ...password(2), field }, click(3, "Go")])
    ).text.match(/(?<=missing\(")[^"]*(?="\))/gu);

  assert.deepEqual(["!$`", ""].map(readFor), [
    ["QADADDY_SECRET_"],
    ["QADADDY_PASSWORD"],
  ]);
});

// ---------- names that meet ----------

const PAIRS: [what: string, body: Env, names: [string, string]][] = [
  [
    "a name that begins with the prefix keeps apart from the one without it",
    { token: "one", qadaddy_token: "two" },
    ["QADADDY_TOKEN", "QADADDY_QADADDY_TOKEN"],
  ],
  [
    "two names that become one variable get a variable each when their values differ",
    { "api-key": "one", api_key: "two" },
    ["QADADDY_API_KEY", "QADADDY_API_KEY_2"],
  ],
  [
    "two names that become one variable share it when their value is the same",
    { "api-key": "same", api_key: "same" },
    ["QADADDY_API_KEY", "QADADDY_API_KEY"],
  ],
];
for (const [what, body, names] of PAIRS) {
  for (const [kind, { run, skip }] of Object.entries(SENDERS)) {
    test(`${kind}: ${what}`, { skip }, async () => {
      const { got: sent, said } = await run(
        sends(body),
        Object.fromEntries(names.map((name) => [name, `for ${name}`]))
      );

      assert.deepEqual(namesOf(sends(body)), [...new Set(names)]);
      assert.equal(said.includes("Set "), false, said);
      assert.deepEqual(
        get(parse(sent), 0, "data"),
        Object.fromEntries(
          Object.keys(body).map((key, index) => [key, `for ${names[index]}`])
        )
      );
    });
  }
}

// ---------- a saved recording ----------

test("a file that names a variable of the computer, as an older QADaddy saved it, gives a browser test that reads the new name", () => {
  const recorded = visitOf(CLICKED, CLICKS);
  const saved = toHar(recorded, { version: "0.1.0" }).text;
  const namedIn = listOf(
    get(parse(saved), "log", "_QADaddy", "actions"),
    "the actions"
  ).flatMap((action) => get(action, "secret") ?? []);

  const opened = fromHar(saved);

  assert.deepEqual(
    namedIn,
    ["EMAIL", "PASSWORD", "GITHUB_TOKEN"],
    "a file has the names of before, so an older QADaddy can read it"
  );
  assert.deepEqual(
    opened.actions.flatMap(({ secret }) => secret ?? []),
    ["QADADDY_EMAIL", "QADADDY_PASSWORD", "QADADDY_GITHUB_TOKEN"]
  );
  assert.equal(browserTest(opened).text, browserTest(recorded).text);
  assert.equal(
    toHar(opened, { version: "0.1.0" }).text,
    saved,
    "saved again it is the same file"
  );
});

// ---------- every script of every recording ----------

/** The names that a script reads from the environment. */
const readIn = (script: string): string[] =>
  [
    ...script.matchAll(/process\.env\.(?<name>\w+)/gu),
    ...script.matchAll(/\$\{(?<name>\w+):[-?]/gu),
    ...script.matchAll(/(?:missing|recordId)\("(?<name>\w+)"/gu),
  ].map(([, name = ""]) => name);

test("no script of a recording in this repository reads a name without the prefix, but for the addresses", () => {
  const folders = ["fixtures", "saved"].map(
    (name) => new URL(`./${name}/`, import.meta.url)
  );
  const recordings = folders.flatMap((folder) =>
    readdirSync(folder).map((name) =>
      fromHar(readFileSync(new URL(name, folder), "utf-8"))
    )
  );
  const scripts = recordings.flatMap((recording) =>
    [true, false].flatMap((redact) => {
      const { steps, activeLinks } = chainOf(recording);
      return [
        ...Object.values(GENERATORS).map((generate) =>
          generate(steps, activeLinks, { redact })
        ),
        refusalTest(recording, { redact }).text,
        browserTest(recording, { redact }).text,
      ];
    })
  );

  const names = new Set(scripts.flatMap(readIn));

  assert.equal(scripts.length, 70);
  assert.deepEqual(
    [...names].filter(
      (name) => !/^(?:QADADDY_[A-Z0-9_]+|BASE_URL(?:_\d+)?)$/u.test(name)
    ),
    []
  );
  assert.ok(
    names.has("QADADDY_PASSWORD") &&
      names.has("QADADDY_EMAIL") &&
      names.has("BASE_URL")
  );
});

test("the command in a script shows the new names, and BASE_URL keeps its own", () => {
  const script = scriptOf("typescript", CHAIN);

  assert.ok(
    script.includes(
      ":  QADADDY_X_APP_TOKEN='...' QADADDY_PASSWORD='...' QADADDY_GITHUB_TOKEN='...' node chain.mts"
    ),
    script.slice(0, 600)
  );
  assert.ok(
    script.includes(`const BASE_URL = process.env.BASE_URL ?? "${API}";`)
  );
});
