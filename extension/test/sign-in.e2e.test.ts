// End-to-end: when the server refuses the step that signs in, each runnable output stops there and says so in words: the step, the
// status, and the variable that holds the password, never its value. A refusal of another step says nothing of a sign-in. The
// TypeScript and the bash script run against a local server, the Playwright test and the refusal test in their stand-ins, the load test in
// its own. All values are made up.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import { browserTest, chainOf, refusalTest } from "../lib/recording.ts";
import type { Step } from "../lib/types.ts";
import {
  SITE,
  call,
  click,
  fill,
  open,
  password,
  recordingOf,
} from "./browser-recordings.ts";
import {
  endOf,
  get,
  itemAt,
  listening,
  makeStep,
  messageOf,
  portOf,
  stringOf,
} from "./helpers.ts";
import {
  SECRETS,
  SHOP,
  loadScript,
  makeShop,
  serve,
  stopSites,
} from "./k6-shared.ts";
import { play as playLoad } from "./k6-stand-in.ts";
import { miniSite, runRefusals } from "./mini-site.ts";
import { fixture } from "./refusal-recordings.ts";
import { answer, play } from "./stand-in.ts";

const run = promisify(execFile);
const API = "https://api.test";
const RECORDED = "recorded-pass-1";
const WRONG = "wrong-made-up-value";
const MESSAGE = (status: number, step = 1): string =>
  `The sign-in (step ${step}) was refused with ${status}. The recorded password may have changed: set QADADDY_PASSWORD, or record again.`;
const startsWith = (text: string): RegExp =>
  new RegExp(`^${text.replaceAll(/[().]/gu, String.raw`\$&`)}`, "u");
const JSON_TYPE = { name: "Content-Type", value: "application/json" };

const STEPS: Step[] = [
  {
    ...makeStep({
      method: "POST",
      url: `${API}/api/sign-in`,
      headers: [JSON_TYPE],
      body: { email: "sam@example.com", password: RECORDED },
      response: { ok: true },
    }),
    setCookies: ["sid"],
  },
  makeStep({
    url: `${API}/api/rooms`,
    headers: [{ name: "Cookie", value: "sid=made-up-session-1" }],
    response: { rooms: [] },
  }),
];
const LINKS = correlate(STEPS).links;

const missingTools = ["bash", "curl", "jq"].filter((tool) => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
});
const noTools =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

// What the server refuses next: a path and the status it answers there.
let refused: { path: string; status: number } = { path: "", status: 0 };
let server: Server;
let base: string;
let dir: string;

before(async () => {
  server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      // the body is not needed
    }
    const status = request.url === refused.path ? refused.status : 200;
    response
      .writeHead(status, {
        "Content-Type": "application/json",
        ...(request.url === "/api/sign-in"
          ? { "Set-Cookie": "sid=made-up-session-2; Path=/" }
          : {}),
      })
      .end(JSON.stringify(status < 400 ? { rooms: [] } : { error: "No" }));
  });
  await listening(server);
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-sign-in-e2e-"));
});

beforeEach(() => {
  refused = { path: "", status: 0 };
});

afterEach(stopSites);

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const started = async (
  file: string,
  text: string,
  command: string[]
): Promise<{ code: number; stderr: string }> => {
  writeFileSync(path.join(dir, file), text);
  const ended = await endOf(
    run(command[0] ?? "", command.slice(1), {
      cwd: dir,
      env: { PATH: process.env.PATH, BASE_URL: base },
    })
  );
  return {
    code: Number(get(ended, "code")),
    stderr: stringOf(get(ended, "stderr"), "what the script printed"),
  };
};

const SCRIPTS = [
  {
    name: "TypeScript",
    skip: false,
    start: () =>
      started(
        "chain.mts",
        generateTypeScript(STEPS, LINKS, { redact: false }),
        [process.execPath, "chain.mts"]
      ),
  },
  {
    name: "bash",
    skip: noTools,
    start: () =>
      started("chain.sh", generateBash(STEPS, LINKS, { redact: false }), [
        "bash",
        "chain.sh",
      ]),
  },
];

for (const { name, skip, start } of SCRIPTS) {
  for (const status of [401, 403]) {
    test(
      `${name}: a sign-in refused with ${status} stops the script and says why, with the variable and no value`,
      { skip },
      async () => {
        refused = { path: "/api/sign-in", status };

        const { code, stderr } = await start();

        assert.equal(code, 1);
        assert.ok(stderr.includes(MESSAGE(status)), stderr);
        assert.ok(!stderr.includes(RECORDED));
      }
    );
  }

  test(
    `${name}: a refusal of a step that does not sign in says nothing of a sign-in`,
    { skip },
    async () => {
      refused = { path: "/api/rooms", status: 401 };

      const { code, stderr } = await start();

      assert.equal(code, 1);
      assert.match(stderr, /401/u);
      assert.doesNotMatch(stderr, /The sign-in/u);
    }
  );

  test(
    `${name}: a sign-in that fails with another status says nothing of a refused sign-in`,
    { skip },
    async () => {
      refused = { path: "/api/sign-in", status: 500 };

      const { code, stderr } = await start();

      assert.equal(code, 1);
      assert.doesNotMatch(stderr, /The sign-in/u);
    }
  );
}

test("Playwright: a refused sign-in fails its step with the reason, and a refused later step does not", async () => {
  const text = generatePlaywright(STEPS, LINKS, { redact: false });

  const signIn = await play(text, {
    reply: (_call, index) =>
      index === 0 ? answer(401, { error: "No" }) : answer(200, {}),
  });
  assert.match(messageOf(signIn.error), startsWith(MESSAGE(401)));
  assert.ok(!messageOf(signIn.error).includes(RECORDED));

  const rooms = await play(text, {
    reply: (_call, index) =>
      index === 0 ? answer(200, { ok: true }) : answer(401, { error: "No" }),
  });
  assert.match(messageOf(rooms.error), /The server answered 401/u);
  assert.doesNotMatch(messageOf(rooms.error), /The sign-in/u);
});

test("refusal test: a refused sign-in of the first account says why before anything else", async () => {
  const recording = fixture("share");
  const { steps } = chainOf(recording);
  const number = steps.findIndex(
    ({ url, method }) =>
      method === "POST" && url.endsWith("/api/auth/sign-in/email")
  );

  const { problems } = await runRefusals(
    refusalTest(recording, { redact: false }).text,
    miniSite(),
    { env: { QADADDY_PASSWORD: WRONG } }
  );

  assert.match(itemAt(problems, 0), startsWith(MESSAGE(401, number + 1)));
  assert.ok(!problems.join("\n").includes(WRONG));
});

test("load test: a refused sign-in fails its check, ends the round and says why", async () => {
  const site = makeShop({ "POST /sign-in": 401 });
  const address = await serve(site.reply);

  const { checks, rates, said } = await playLoad(loadScript(SHOP), {
    env: { BASE_URL: address, ...SECRETS },
  });

  assert.deepEqual(
    checks.filter(({ passed }) => !passed).map(({ name }) => name),
    ["1. POST /sign-in"]
  );
  assert.deepEqual(rates, { rounds_passed: [false] });
  assert.equal(said, MESSAGE(401));
});

test("clicks test: the check of the call that signs in says why when the server refuses it, and no other check does", () => {
  const { text } = browserTest(
    recordingOf(
      [
        call(1, "POST", "/api/login", {
          body: { email: "ann@example.com", password: RECORDED },
          responseHeaders: { "Set-Cookie": "sid=made-up-sid; Path=/" },
        }),
        call(2, "GET", "/api/rooms"),
      ],
      [
        open(0, `${SITE}/sign-in`),
        fill(0.2, "Email", "ann@example.com"),
        password(0.5),
        click(0.9, "Sign in"),
      ]
    ),
    { redact: false }
  );

  assert.equal(text.split("refusedSignIn(response)").length - 1, 1, text);
  assert.ok(
    text.includes(
      `The sign-in (step 1) was refused with \${response.status()}. The recorded password may have changed: set QADADDY_PASSWORD, or record again.`
    ),
    text
  );
});
