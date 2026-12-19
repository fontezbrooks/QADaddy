// `qadaddy run --twice` with the real Playwright: an invite of the demo site that can be accepted once, the recordings that run again and again,
// and a small site of its own that answers the second run in another way. The texts of Playwright's errors are its own here.
// Needs no browser. Run alone:
//   node --test tests/cli-twice.spec.ts

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import {
  fieldOf,
  get,
  harEntry,
  itemAt,
} from "../../extension/test/helpers.ts";
import { PASSWORD, auth, clientFor, signUp } from "./api-client.ts";
import { filesUnder, listen } from "./proxy.ts";
import { itemOf, ranOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const SITE = "http://localhost:3000";
const GUEST = "guest@example.com";
// The seeded user's password. Local test credentials, printed in the README; not a secret.
const DEMO_PASSWORD = "demo-password";
const {
  QADADDY_PASSWORD: ignoredPassword,
  BASE_URL: ignoredBase,
  CI: ignoredCi,
  ...cleanEnv
} = process.env;

let dir: string;
let app: Site;
before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-twice-e2e-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(path.join(dir, "twice.db"), { AUTH_RATE_LIMIT: "off" });
});
after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const saved = (entries: Entry[]): string =>
  toHar({ ...fromHar('{"log":{"entries":[]}}'), entries }, { version: "0.1.0" })
    .text;

/** Runs the recordings twice in a new project. */
const twice = async (
  recordings: Record<string, string>,
  env: NodeJS.ProcessEnv,
  options: string[] = []
): Promise<{ code: unknown; printed: string; said: string[] }> => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  for (const [name, text] of Object.entries(recordings)) {
    writeFileSync(path.join(folder, name), text);
  }
  const { code, stdout, stderr } = await ranOf(
    promisify(execFile)(
      process.execPath,
      [CLI, "run", "--twice", ...Object.keys(recordings), "--", ...options],
      { cwd: folder, env: { ...cleanEnv, ...env } }
    )
  );
  for (const file of filesUnder(path.join(folder, ".qadaddy"))) {
    assert.ok(!readFileSync(file, "utf-8").includes(PASSWORD), file);
  }
  return {
    code,
    printed: stdout + stderr,
    said: stderr.split("\n").filter((line) => line.startsWith("qadaddy: ")),
  };
};

// ---------- the demo site ----------

/** A guest signs in and accepts an invite that was there before: the invite is new, so the first run can accept it. */
const acceptRecording = async (): Promise<string> => {
  const { cookie } = await auth(app.base, "/sign-in/email", {
    email: "demo@example.com",
    password: DEMO_PASSWORD,
  });
  const owner = await clientFor(app.base, cookie);
  const makeOne = async (address: string, body?: unknown): Promise<Item> =>
    itemOf(get(await fieldOf(owner("POST", address, body), "json"), "data"));
  const room = await makeOne("/api/rooms", { name: "Boardroom" });
  const invite = await makeOne(`/api/rooms/${room.id}/invites`);
  await signUp(app.base, GUEST);
  const token = "marker-csrf-token-of-the-recording-0123456789";
  return saved([
    harEntry({
      method: "POST",
      url: `${SITE}/api/auth/sign-in/email`,
      body: { email: GUEST, password: PASSWORD },
      response: {},
      responseHeaders: { "Set-Cookie": "session=marker-cookie; Path=/" },
    }),
    harEntry({
      url: `${SITE}/api/csrf`,
      response: { data: { csrfToken: token } },
      second: 1,
    }),
    harEntry({
      method: "POST",
      url: `${SITE}/api/rooms/${room.id}/invites/${invite.id}/accept`,
      headers: { "X-CSRF-Token": token },
      response: { data: { id: invite.id, acceptedAt: "2026-12-14" } },
      second: 2,
    }),
    harEntry({ url: `${SITE}/api/rooms`, response: { data: [] }, second: 3 }),
  ]);
};

test("an invite of the demo site is accepted once: the second run gets 409, and the step is named", async () => {
  const { code, printed, said } = await twice(
    { "invite.har.json": await acceptRecording() },
    { QADADDY_PASSWORD: PASSWORD, BASE_URL: app.base }
  );

  assert.equal(code, 1, printed);
  assert.match(
    itemAt(said, said.length - 1),
    /^qadaddy: invite\.har\.json: Step 3, POST \/api\/rooms\/\*\/invites\/\*\/accept, works once: the second run got 409\. Usually .* The step after it was not tried a second time/u
  );
  assert.ok(!printed.includes(PASSWORD));
});

test("the recordings that make their own records pass both times, and end with 0", async () => {
  const recordings = Object.fromEntries(
    ["csrf", "share"].map((chain) => [
      `${chain}.har.json`,
      toHar(
        fromHar(
          readFileSync(
            new URL(
              `../../extension/test/fixtures/demo-${chain}-chain.har.json`,
              import.meta.url
            ),
            "utf-8"
          )
        ),
        { version: "0.1.0" }
      ).text,
    ])
  );

  const { code, printed, said } = await twice(recordings, {
    QADADDY_PASSWORD: DEMO_PASSWORD,
    BASE_URL: app.base,
  });

  assert.equal(code, 0, printed);
  assert.equal(printed.match(/2 passed/gu)?.length, 2);
  assert.deepEqual(said.slice(-2), [
    "qadaddy: csrf.har.json: passed both times.",
    "qadaddy: share.har.json: passed both times.",
  ]);
});

// ---------- a site of its own, which answers the second run in another way ----------

const ID = "0190a7c4-1c33-7c7a-9c55-1d1f3e8a2b4c";
const CALLS = saved([
  harEntry({ url: `${SITE}/api/first`, response: { ok: true } }),
  harEntry({
    method: "POST",
    url: `${SITE}/api/things`,
    status: 201,
    body: { name: "Lobby" },
    response: { id: ID, name: "Lobby" },
    second: 1,
  }),
  harEntry({
    url: `${SITE}/api/things/${ID}`,
    response: { ok: true },
    second: 2,
  }),
]);
const json = (
  response: ServerResponse,
  status: number,
  body: unknown
): void => {
  response
    .writeHead(status, {
      "Content-Type": "application/json",
      "Set-Cookie": "session=marker; Path=/",
    })
    .end(JSON.stringify(body));
};

const SECOND_ANSWERS: [
  what: string,
  answer: (response: ServerResponse) => void,
  said: RegExp,
][] = [
  [
    "404",
    (response) => json(response, 404, { error: "gone" }),
    /works once: the second run got 404\. Usually it sends a fixed id/u,
  ],
  [
    "200 in place of 201",
    (response) => json(response, 200, { id: ID, name: "Lobby" }),
    /works once: the second run got 200\. Usually/u,
  ],
  [
    "an answer without a field",
    (response) => json(response, 201, { id: ID }),
    /works once: the second run got an answer with other fields\. Usually/u,
  ],
  [
    "an answer without the id that step 3 sends",
    (response) => json(response, 201, { name: "Lobby" }),
    /works once: the second run got an answer without a value that a later step sends\. Usually/u,
  ],
  [
    "500",
    (response) => json(response, 500, { error: "down" }),
    /passed the first time, and the second run got 500\. That says nothing/u,
  ],
  [
    "a lost connection",
    (response) => response.destroy(),
    /passed the first time, and the second run got no answer.*\. That says nothing/u,
  ],
  [
    "silence until the time limit",
    () => {},
    /passed the first time, and the second run hit the time limit\. That says nothing/u,
  ],
];
for (const [what, answer, wanted] of SECOND_ANSWERS) {
  test(`${what} in the second run: the tool says what it is`, async () => {
    const site = await listen((call, response) => {
      const posts = site.received.filter(({ method }) => method === "POST");
      if (call.method === "POST" && posts.length === 2) {
        answer(response);
        return;
      }
      json(
        response,
        call.method === "POST" ? 201 : 200,
        call.method === "POST" ? { id: ID, name: "Lobby" } : { ok: true }
      );
    });
    try {
      const { code, printed, said } = await twice(
        { "things.har.json": CALLS },
        { BASE_URL: site.base },
        ["--timeout=3000"]
      );

      assert.equal(code, 1, printed);
      const line = itemAt(said, said.length - 1);
      assert.match(
        line,
        /^qadaddy: things\.har\.json: Step 2, POST \/api\/things, /u
      );
      assert.match(line, wanted);
      assert.match(line, /The step after it was not tried a second time/u);
      // A new run: the cookie that the first one got is not sent.
      assert.deepEqual(
        site.received.map(({ url, headers }) => [url, headers.cookie]),
        [
          ["/api/first", undefined],
          ["/api/things", "session=marker"],
          [`/api/things/${ID}`, "session=marker"],
          ["/api/first", undefined],
          ["/api/things", "session=marker"],
        ]
      );
    } finally {
      await site.stop();
    }
  });
}

// ---------- a name that must be unique ----------

const NAME = "Boardroom";
/** A room is made, looked for by its name and read. Nothing in it can be done twice with the same name. */
const roomRecording = (uniqueValues: string[]): string => {
  const room = { id: ID, name: NAME };
  const entries = [
    harEntry({
      method: "POST",
      url: `${SITE}/api/rooms`,
      body: { name: NAME, seats: 4 },
      status: 201,
      response: room,
    }),
    harEntry({
      url: `${SITE}/api/rooms?name=${NAME}`,
      response: [room],
      second: 1,
    }),
    harEntry({ url: `${SITE}/api/rooms/${ID}`, response: room, second: 2 }),
  ];
  return toHar(
    { ...fromHar('{"log":{"entries":[]}}'), entries, uniqueValues },
    { version: "0.1.0" }
  ).text;
};

/** A site that takes each name once and finds a room only by its whole name. */
const roomSite = () => {
  const rooms = new Map<string, { id: string; name: string }>();
  return listen(({ method, url, body }, response) => {
    if (method === "POST") {
      const name = String(get(JSON.parse(body), "name"));
      const room = { id: randomUUID(), name };
      if (rooms.has(name)) {
        json(response, 409, { error: "name taken" });
        return;
      }
      rooms.set(name, room);
      json(response, 201, room);
      return;
    }
    const { pathname, searchParams } = new URL(url, SITE);
    const asked = searchParams.get("name");
    const all = [...rooms.values()];
    json(
      response,
      200,
      asked === null
        ? all.find(({ id }) => pathname.endsWith(id))
        : all.filter(({ name }) => name === asked)
    );
  });
};

test("a name that must be unique works once, and passes both times when it is ticked", async () => {
  const site = await roomSite();
  const run = (uniqueValues: string[]) =>
    twice(
      { "rooms.har.json": roomRecording(uniqueValues) },
      { BASE_URL: site.base }
    );
  try {
    const plain = await run([]);
    const ticked = await run([NAME]);

    assert.equal(plain.code, 1, plain.printed);
    assert.match(
      plain.said.join("\n"),
      /Step 1, POST \/api\/rooms, works once: the second run got 409/u
    );
    assert.equal(ticked.code, 0, ticked.printed);
    const endings = [
      ...ticked.printed.matchAll(
        /marks its test data with (?<one>qadaddy-\w+)/gu
      ),
    ].map(({ groups }) => groups?.one);
    assert.equal(new Set(endings).size, 2, ticked.printed);
    // The calls of the two ticked runs: the name is sent and looked for with the ending of its run.
    assert.deepEqual(
      site.received
        .slice(-6)
        .filter(({ body, url }) => body !== "" || url.includes("?"))
        .map(({ body, url }) =>
          body === ""
            ? new URL(url, SITE).searchParams.get("name")
            : get(JSON.parse(body), "name")
        ),
      endings.flatMap((one) => [`${NAME} ${one}`, `${NAME} ${one}`])
    );
  } finally {
    await site.stop();
  }
});

const oneCall = (name: string): string =>
  saved([harEntry({ url: `${SITE}/api/${name}`, response: { ok: true } })]);
for (const brokenOff of [1, 2]) {
  test(`--max-failures breaks off another recording in run ${brokenOff}: it is not said to have passed`, async () => {
    const site = await listen((call, response) => {
      const { length: runs } = site.received.filter(
        ({ url }) => url === call.url
      );
      if (runs < brokenOff) {
        json(response, 200, { ok: true });
      } else if (call.url === "/api/fails") {
        // Late enough for the other recording to be under way.
        setTimeout(() => json(response, 500, { error: "down" }), 2000);
      }
      // The other one gets no answer, so it still waits when the first one has failed.
    });
    try {
      const { code, printed, said } = await twice(
        {
          "fails.har.json": oneCall("fails"),
          "waits.har.json": oneCall("waits"),
        },
        { BASE_URL: site.base },
        ["--workers=2", "--max-failures=1"]
      );

      assert.equal(code, 1, printed);
      assert.ok(site.received.some(({ url }) => url === "/api/waits"));
      assert.match(
        itemAt(said, said.length - 1),
        brokenOff === 1
          ? /^qadaddy: waits\.har\.json: was not run to the end\./u
          : /^qadaddy: waits\.har\.json: passed the first time and was not run to the end a second time\./u
      );
      assert.equal(
        said.filter((line) => line.includes("Second run")).length,
        brokenOff - 1
      );
    } finally {
      await site.stop();
    }
  });
}

test("a reporter of one's own still prints, for both runs", async () => {
  const site = await listen((call, response) =>
    json(
      response,
      call.method === "POST" ? 201 : 200,
      call.method === "POST" ? { id: ID, name: "Lobby" } : { ok: true }
    )
  );
  try {
    const { code, printed } = await twice(
      { "things.har.json": CALLS },
      { BASE_URL: site.base },
      ["--reporter=junit"]
    );

    assert.equal(code, 0, printed);
    assert.equal(
      printed.match(/<testsuites [^>]*tests="1" failures="0"/gu)?.length,
      2
    );
  } finally {
    await site.stop();
  }
});
