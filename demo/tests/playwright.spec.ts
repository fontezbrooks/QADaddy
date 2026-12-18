// End-to-end: the fixtures recorded on this site -> correlate -> generate -> save as chain.spec.ts in a
// Playwright project and start it with the command the panel shows, with the real test runner.
//
// - The recorded chains run twice each against `next start`, and the server must hold new records after
//   each run. One of them runs against a site that replaces the session cookie part-way.
// - Against a small local server: what a failing run prints and writes, and the exact bytes that are sent.
// Needs no browser. Run alone:
//   node --test tests/playwright.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import { howToRun } from "../../extension/lib/codegen.ts";
import { correlate } from "../../extension/lib/correlate.ts";
import { generatePlaywright } from "../../extension/lib/playwright.ts";
import type { Step } from "../../extension/lib/types.ts";
import {
  get,
  isDemoWrite,
  itemAt,
  listOf,
  loadActionSteps,
  loadApiKeySteps,
  loadCsrfSessionSteps,
  loadCsrfSteps,
  loadKeyOnlySteps,
  loadShareSteps,
  parse,
  recordOf,
  responseId,
  stringOf as textOf,
  there,
} from "../../extension/test/helpers.ts";
import { NODE_MODULES, CONFIG, play } from "./playwright-shared.ts";
import type { Project, Values } from "./playwright-shared.ts";
import { changedSite, filesUnder } from "./proxy.ts";
import type { Call } from "./proxy.ts";
import { itemsOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const RUNS = 2;
// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: "demo@example.com", password: "demo-password" };

let dir: string;
let app: Site;
let rotating: Site;

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-playwright-e2e-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(nodePath.join(dir, "replay.db"), {
    AUTH_RATE_LIMIT: "off",
  });
  rotating = await start(nodePath.join(dir, "rotating.db"), {
    AUTH_RATE_LIMIT: "off",
    AUTH_ROTATE_SESSION: "on",
  });
});

after(async () => {
  await app?.stop();
  await rotating?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A new Playwright project that holds the test made from `steps`. */
const makeProject = (
  steps: Step[],
  options: { redact?: boolean } = {}
): Project => {
  const folder = nodePath.join(dir, randomUUID());
  const { links } = correlate(steps);
  const { file, command } = there(
    howToRun("playwright", steps, links, options),
    "a way to run the test"
  );
  const text = generatePlaywright(steps, links, options);
  mkdirSync(nodePath.join(folder, "tests"), { recursive: true });
  symlinkSync(NODE_MODULES, nodePath.join(folder, "node_modules"));
  writeFileSync(nodePath.join(folder, "package.json"), '{"private":true}');
  writeFileSync(nodePath.join(folder, "playwright.config.ts"), CONFIG);
  writeFileSync(nodePath.join(folder, "tests", file), text);
  return { folder, command, text };
};

const signIn = async (site: Site): Promise<string> => {
  const response = await fetch(`${site.base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: site.base },
    body: JSON.stringify(DEMO_USER),
  });
  assert.equal(
    response.status,
    200,
    `sign-in failed: ${await response.text()}`
  );
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
};

const getJson = async (
  site: Site,
  path: string,
  cookie: string
): Promise<unknown> =>
  (await fetch(site.base + path, { headers: { Cookie: cookie } })).json();
const serverState = async (
  site: Site,
  cookie: string
): Promise<{ assets: Item[]; rooms: Item[] }> => ({
  assets: itemsOf(get(await getJson(site, "/api/assets", cookie), "data")),
  rooms: itemsOf(get(await getJson(site, "/api/rooms", cookie), "data")),
});

interface TwoRuns {
  recorded: string[];
  site?: Site;
  values?: (cookie: string) => Promise<Values>;
  moreIds?: (room: Item, cookie: string) => Promise<string[]>;
}

/** Runs the project twice and checks that each run left a new clock in a new room. */
const checkTwoRuns = async (
  project: Project,
  {
    site = app,
    values = () => Promise.resolve({ QADADDY_PASSWORD: DEMO_USER.password }),
    recorded,
    moreIds = () => Promise.resolve([]),
  }: TwoRuns
): Promise<void> => {
  const cookie = await signIn(site);
  const created: string[] = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(site, cookie);
    const { code, printed } = await play(project, await values(cookie), {
      BASE_URL: site.base,
    });
    assert.equal(code, 0, printed);
    assert.match(printed, /1 passed/u);

    const afterRun = await serverState(site, cookie);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, "each run creates exactly one clock");
    assert.equal(newRooms.length, 1, "each run creates exactly one room");
    const [asset, room] = [itemAt(newAssets, 0), itemAt(newRooms, 0)];
    assert.deepEqual(
      room.assetIds,
      [asset.id],
      "the new clock is in the new room"
    );
    created.push(asset.id, room.id, ...(await moreIds(room, cookie)));
  }
  assert.equal(
    new Set(created).size,
    created.length,
    "every run got fresh ids"
  );
  for (const id of created) {
    assert.ok(!recorded.includes(id), "no recorded id was reused");
  }
};

const recordedIds = (steps: Step[]): string[] =>
  steps
    .filter((step) => isDemoWrite(step) && !step.leftOut)
    .slice(0, 2)
    .map(responseId);

// ---------- the recorded chains, against the built site ----------

test("the whole chain, sign-in included, runs twice with only QADADDY_PASSWORD set, with fresh ids", async () => {
  const steps = loadCsrfSteps();
  const project = makeProject(steps);

  assert.equal(
    project.command,
    "QADADDY_PASSWORD='...' npx playwright test chain.spec.ts"
  );
  assert.doesNotMatch(
    project.text,
    /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/u
  );
  await checkTwoRuns(project, { recorded: recordedIds(steps) });
});

test("the whole chain runs twice against a site that replaces the session cookie part-way", async () => {
  const steps = loadCsrfSteps();

  await checkTwoRuns(makeProject(steps), {
    site: rotating,
    recorded: recordedIds(steps),
  });
});

test("the chain recorded after the sign-in runs twice with only QADADDY_COOKIE set", async () => {
  const steps = loadCsrfSessionSteps();

  await checkTwoRuns(makeProject(steps), {
    values: (cookie) => Promise.resolve({ QADADDY_COOKIE: cookie }),
    recorded: recordedIds(steps),
  });
});

test("the chain that creates an API key and then uses it runs twice, and each run makes its own key", async () => {
  const steps = loadApiKeySteps();
  const cookie = await signIn(app);
  const keyCount = async () =>
    listOf(
      get(await getJson(app, "/api/auth/api-key/list", cookie), "apiKeys"),
      "the keys"
    ).length;
  const keysBefore = await keyCount();

  await checkTwoRuns(makeProject(steps), { recorded: recordedIds(steps) });

  assert.equal(await keyCount(), keysBefore + RUNS);
});

test("the calls recorded with the key run twice with only QADADDY_X_API_KEY set", async () => {
  const steps = loadKeyOnlySteps();
  const createKey = async (cookie: string): Promise<string> => {
    const response = await fetch(`${app.base}/api/auth/api-key/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: app.base,
        Cookie: cookie,
      },
      body: '{"name":"Playwright test"}',
    });
    return textOf(get(await response.json(), "key"), "the key");
  };

  await checkTwoRuns(makeProject(steps), {
    values: async (cookie) => ({ QADADDY_X_API_KEY: await createKey(cookie) }),
    recorded: recordedIds(steps),
  });
});

test("the chain four ids deep runs twice and each run revokes the invite it made", async () => {
  const steps = loadShareSteps();
  const noInviteLeft = async (
    room: Item,
    cookie: string
  ): Promise<string[]> => {
    assert.deepEqual(
      get(await getJson(app, `/api/rooms/${room.id}/invites`, cookie), "data"),
      []
    );
    return [];
  };

  await checkTwoRuns(makeProject(steps), {
    recorded: recordedIds(steps),
    moreIds: noInviteLeft,
  });
});

test("the JSON calls around a Server Action run twice, and the action is a skipped step of the report", async () => {
  const steps = loadActionSteps();
  const project = makeProject(steps);

  await checkTwoRuns(project, { recorded: recordedIds(steps) });

  const { printed } = await play(
    project,
    { QADADDY_PASSWORD: DEMO_USER.password },
    { BASE_URL: app.base },
    "--reporter=json"
  );
  const reported = listOf(
    get(
      parse(printed),
      "suites",
      0,
      "specs",
      0,
      "tests",
      0,
      "results",
      0,
      "steps"
    ),
    "the steps of the report"
  );
  const titles = reported.map((step) =>
    textOf(get(step, "title"), "the title of a step")
  );
  assert.equal(titles.length, 18);
  assert.match(
    itemAt(titles, 12),
    /^13\. Left out: POST \/ \(Next\.js Server Action/u
  );
});

test("a wrong password fails at step 1 with the server's answer, a missing one is asked for, and nothing is created", async () => {
  const project = makeProject(loadCsrfSteps());
  const cookie = await signIn(app);
  const beforeRun = await serverState(app, cookie);

  const wrong = await play(
    project,
    { QADADDY_PASSWORD: "wrong-password" },
    { BASE_URL: app.base }
  );
  const missing = await play(
    {
      ...project,
      command: project.command.replace("QADADDY_PASSWORD='...' ", ""),
    },
    {},
    { BASE_URL: app.base }
  );

  assert.equal(wrong.code, 1);
  assert.match(wrong.printed, /› 1\. POST \/api\/auth\/sign-in\/email/u);
  assert.match(
    wrong.printed,
    /The server answered 401: .*Invalid email or password/u
  );
  assert.match(wrong.printed, /Expected: 200\s+Received: 401/u);
  assert.doesNotMatch(wrong.printed, /wrong-password/u);
  assert.equal(missing.code, 1);
  assert.match(
    missing.printed,
    /Set the QADADDY_PASSWORD environment variable/u
  );
  assert.deepEqual(await serverState(app, cookie), beforeRun);
});

// ---------- the fields of the answers, against the built site ----------

const CHAINS = {
  csrf: loadCsrfSteps,
  "API key": loadApiKeySteps,
  share: loadShareSteps,
  action: loadActionSteps,
};

/** Creates an asset as the page does, with the cookie of a session. */
const createAsset = async (
  site: Site,
  cookie: string,
  body: object
): Promise<void> => {
  const csrfToken = textOf(
    get(await getJson(site, "/api/csrf", cookie), "data", "csrfToken"),
    "the CSRF token"
  );
  const response = await fetch(`${site.base}/api/assets`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: site.base,
      Cookie: cookie,
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, await response.text());
};

test("four chains run three times on one database, also when the lists hold other kinds of items, and no field check fails", async () => {
  const site = await start(nodePath.join(dir, "fields.db"), {
    AUTH_RATE_LIMIT: "off",
  });
  try {
    const projects = Object.entries(CHAINS).map(
      ([name, load]): [string, Project] => [name, makeProject(load())]
    );
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (attempt === 3) {
        const cookie = await signIn(site);
        await createAsset(site, cookie, {
          type: "video",
          name: "Welcome",
          url: "https://media.example.com/a.mp4",
          durationSeconds: 30,
        });
        await createAsset(site, cookie, {
          type: "ip_stream",
          name: "Door",
          url: "rtsp://10.0.0.5/stream1",
        });
      }
      for (const [name, project] of projects) {
        assert.match(project.text, /fieldChanges\(\[body\]/u);
        const { code, printed } = await play(
          project,
          { QADADDY_PASSWORD: DEMO_USER.password },
          { BASE_URL: site.base }
        );
        assert.equal(code, 0, `${name}, run ${attempt}: ${printed}`);
      }
    }
  } finally {
    await site.stop();
  }
});

const isCall = (call: Call, method: string, url: string): boolean =>
  call.method === method && call.url === url;
// How an answer changes while its status stays the same: [change, the step that fails, what it says]. No step for a change that is fine.
const CHANGES: Record<
  string,
  [
    change: (call: Call, json: unknown) => unknown,
    step?: string,
    message?: string,
  ]
> = {
  "a field is gone from one answer": [
    (call, json) => {
      if (!isCall(call, "POST", "/api/rooms")) {
        return json;
      }
      const { assetIds, ...room } = recordOf(get(json, "data"), "the new room");
      return { data: room };
    },
    "10. POST /api/rooms",
    "data.assetIds is missing",
  ],
  "a field has another type in a list": [
    (call, json) =>
      isCall(call, "GET", "/api/assets")
        ? {
            data: itemsOf(get(json, "data")).map((asset) => ({
              ...asset,
              name: 5,
            })),
          }
        : json,
    "8. GET /api/assets",
    "data[].name is number, recorded as string",
  ],
  "every answer has a new field": [
    (_call, json) => {
      const data = get(json, "data");
      return Array.isArray(data)
        ? {
            ...recordOf(json, "the answer"),
            total: 1,
            data: itemsOf(data).map((item) => ({ ...item, extra: 1 })),
          }
        : { ...recordOf(json, "the answer"), extra: { a: 1 } };
    },
  ],
};

for (const [name, [change, step, message]] of Object.entries(CHANGES)) {
  test(`when ${name}, the chain ${step ? `fails at step ${step} with the name of the field and no value` : "passes"}`, async () => {
    const site = await start(nodePath.join(dir, `${randomUUID()}.db`), {
      AUTH_RATE_LIMIT: "off",
    });
    const proxy = await changedSite(site, change);
    try {
      const project = makeProject(loadCsrfSteps());

      const { code, printed } = await play(
        project,
        { QADADDY_PASSWORD: DEMO_USER.password },
        { BASE_URL: proxy.base }
      );

      assert.equal(code, step ? 1 : 0, printed);
      if (!step) {
        return;
      }
      assert.ok(
        printed.includes(`› ${step} `) || printed.includes(`› ${step}\n`),
        printed
      );
      assert.match(printed, /fields that changed since the recording/u);
      assert.ok(printed.includes(`"${message}"`), printed);
      // Every id, token and cookie the test was given, none of which may be in what it prints or writes.
      const given = new Set(
        proxy.answers
          .join("\n")
          .match(/[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32,}/gu)
      );
      assert.ok(given.size >= 4);
      const written = filesUnder(nodePath.join(project.folder, "test-results"))
        .map((file) => readFileSync(file, "utf-8"))
        .join("\n");
      for (const value of [...given, DEMO_USER.password]) {
        assert.ok(
          !(printed + written).includes(value),
          `${value} is printed or written`
        );
      }
    } finally {
      await proxy.stop();
      await site.stop();
    }
  });
}
