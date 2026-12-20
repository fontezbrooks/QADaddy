// `qadaddy generate --format mocks` with the real Playwright: the room list is recorded on the demo site, and the test that docs/outputs.md
// shows then runs on the same page while each call to the API dies. Run alone:   node --test tests/mocks.spec.ts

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
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";

import { there } from "../../extension/test/helpers.ts";
import { PASSWORD, create, signIn, until, withPage } from "./clicks-page.ts";
import { executablePath, serveExtension, skip } from "./panel-page.ts";
import { NODE_MODULES, run } from "./playwright-shared.ts";
import { changedSite, filesUnder } from "./proxy.ts";
import type { Proxy } from "./proxy.ts";
import { ranOf } from "./reading.ts";
import type { Ran } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const DOCS = fileURLToPath(new URL("../../docs/outputs.md", import.meta.url));
const TIMES = 10;
// The last line of the test in the docs, before which a test here does more on the page.
const LAST_CHECK = "  expect(missing)";

let dir: string;
let app: Site;
let extension: Site;
let browser: Browser;
/** The site as the tests know it. While `isDead`, a call to its API gets no answer, and `tried` names it. */
let site: Proxy;
let isDead = false;
let tried: string[] = [];
/** The recording with its secrets, and a session for the page itself, which the server of the page looks at. */
let recording = "";
let session = "";

/** Records the room list, with a new room, as the panel saves it with Redact secrets off. */
const record = async (): Promise<void> => {
  await withPage(
    { browser, extension },
    `${site.base}/sign-in`,
    async ({ page, panel, begin, toggle, save }) => {
      await begin();
      await signIn(page);
      await create(page, "Boardroom", "Create room");
      // the last calls reach the panel
      await sleep(500);
      await toggle();
      await until(() => panel.locator("#save").isEnabled(), "the last click");
      await panel.uncheck("#redact");
      recording = await save();
    }
  );
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${site.base}/sign-in`);
  await signIn(page);
  session = JSON.stringify(await context.storageState());
  await context.close();
};

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-mocks-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  [app, extension, browser] = await Promise.all([
    start(path.join(dir, "demo.db"), { AUTH_RATE_LIMIT: "off" }),
    serveExtension(),
    chromium.launch({ executablePath }),
  ]);
  site = await changedSite(
    app,
    (_call, json) => json,
    ({ method, url }, response) => {
      if (!isDead || !url.startsWith("/api/")) {
        return false;
      }
      tried.push(`${method} ${url}`);
      response.destroy();
      return true;
    }
  );
  await record();
  isDead = true;
});

after(async () => {
  await browser?.close();
  await Promise.all([site?.stop(), extension?.stop()]);
  await app?.stop();
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The test in docs/outputs.md, for the address of the demo site. `more` happens on the page before its last check. */
const testInDocs = (more: string): string => {
  const { text } = there(
    /^```ts\n(?<text>(?:(?!^```)[\s\S])*routeFromHAR[\s\S]*?)^```$/mu.exec(
      readFileSync(DOCS, "utf-8")
    )?.groups,
    "a test with routeFromHAR() in the docs"
  );
  const code = there(text, "its text");
  assert.ok(code.includes("http://localhost:3000"));
  assert.ok(code.includes(LAST_CHECK));
  return code
    .replaceAll("http://localhost:3000", site.base)
    .replace(LAST_CHECK, () => `${more}\n${LAST_CHECK}`);
};

/** Writes the mocks with the tool as a person does it, and runs the test of the docs with them. */
const play = async (
  more = "",
  ...options: string[]
): Promise<Ran & { mocks: string; folder: string }> => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(path.join(folder, "mocks"), { recursive: true });
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  writeFileSync(path.join(folder, "rooms.har.json"), recording);
  writeFileSync(path.join(folder, "session.json"), session);
  writeFileSync(
    path.join(folder, "playwright.config.ts"),
    'export default { timeout: 10_000, use: { storageState: "session.json" } };\n'
  );
  writeFileSync(path.join(folder, "rooms.spec.ts"), testInDocs(more));
  const made = await ranOf(
    run(
      process.execPath,
      [CLI, "generate", "rooms.har.json", "--format", "mocks"],
      { cwd: folder }
    )
  );
  assert.equal(made.code, 0, made.stderr);
  writeFileSync(path.join(folder, "mocks/rooms.mocks.har"), made.stdout);
  tried = [];
  const ran = await ranOf(
    run(
      process.execPath,
      [
        path.join(NODE_MODULES, "@playwright/test/cli.js"),
        "test",
        "--reporter=list",
        ...options,
      ],
      { cwd: folder, env: { ...process.env, PLAYWRIGHT_HTML_OPEN: "never" } }
    )
  );
  return { ...ran, mocks: made.stdout + made.stderr, folder };
};

const creating = (name: string): string => `
  const form = page.locator("form", { has: page.getByRole("button", { name: "Create room" }) });
  await form.getByLabel("Name").fill("${name}");
  await form.getByRole("button", { name: "Create room" }).click();
  await expect(form.getByLabel("Name")).toHaveValue(${name === "Boardroom" ? '""' : `"${name}"`});
  await page.waitForTimeout(300);`;

test(
  `the test in the docs shows the recorded room ${TIMES} times in a row while the API is dead, and no call reaches it`,
  { skip },
  async () => {
    const { code, stdout } = await play("", `--repeat-each=${TIMES}`);

    assert.equal(code, 0, stdout);
    assert.match(stdout, new RegExp(`${TIMES} passed`, "u"));
    assert.deepEqual(tried, []);
  }
);

test(
  "without the mocks the same test fails, so it is the file that answers",
  { skip },
  async () => {
    const { code, stdout } = await play(
      '  await page.unrouteAll();\n  await page.reload();\n  await expect(page.getByRole("heading", { name: "Boardroom" })).toBeVisible();'
    );

    assert.equal(code, 1, stdout);
    assert.ok(tried.includes("GET /api/rooms"), "it asked the dead API");
  }
);

test(
  "a POST with the recorded body is answered, and the token it needs comes from the file too",
  { skip },
  async () => {
    const { code, stdout } = await play(creating("Boardroom"));

    assert.equal(code, 0, stdout);
    assert.deepEqual(tried, []);
  }
);

test(
  "a call that is not in the file fails the test, is named in its output and does not go to the API",
  { skip },
  async () => {
    const { code, stdout } = await play(creating("Another room"));

    assert.equal(code, 1, stdout);
    assert.match(stdout, /\+ .*"POST http:\/\/127\.0\.0\.1:\d+\/api\/rooms"/u);
    assert.deepEqual(tried, []);
  }
);

test(
  "the password, the cookies and the tokens of the recording are in no mocks, no output and no file of the run, also encoded",
  { skip },
  async () => {
    const { stdout, stderr, mocks, folder } = await play();
    const written = filesUnder(folder)
      .filter((file) => !/(?:rooms\.har|session)\.json$/u.test(file))
      .map((file) => readFileSync(file, "latin1"));
    const all = [mocks, stdout, stderr, ...written].join("\n");
    const given = site.answers.flatMap((answer) => [
      ...answer.matchAll(
        /(?:"(?:csrfToken|token)":"|session_token=)(?<secret>[^";]+)/gu
      ),
    ]);
    const secrets = [PASSWORD, ...given.map(([, secret]) => there(secret, ""))];

    assert.ok(secrets.length > 4, "the site gave cookies and tokens");
    for (const secret of secrets) {
      const plain = decodeURIComponent(secret);
      for (const form of [
        plain,
        encodeURIComponent(plain),
        Buffer.from(plain).toString("base64").replaceAll("=", ""),
        Buffer.from(plain).toString("hex"),
      ]) {
        assert.ok(!all.includes(form), "a secret of the recording is in it");
      }
    }
  }
);
