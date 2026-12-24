// `qadaddy run --browser` with the real Playwright: clicks are recorded on the demo site in a real Chromium, saved as the
// panel saves them, and run from the command line as a CI job runs them. What the tool says about wrong calls is in
// cli/test/cli.test.ts, and what the test itself does in browser.spec.ts. Run alone:
//   node --test tests/cli-browser.spec.ts

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import type { Browser, Locator, Page } from "playwright-core";

import { get, there, removeAfter } from "../../extension/test/helpers.ts";
import * as clicksPage from "./clicks-page.ts";
import { executablePath, serveExtension, skip } from "./panel-page.ts";
import { filesUnder, listen } from "./proxy.ts";
import { itemsOf } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const { PASSWORD, create, signIn, until } = clicksPage;
const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const {
  QADADDY_PASSWORD: ignored,
  QADADDY_EMAIL: ignoredEmail,
  BASE_URL: ignoredBase,
  QADADDY_ROOM_ID: ignoredRoom,
  CI: ignoredCi,
  ...cleanEnv
} = process.env;

const startSite = (name: string): Promise<Site> =>
  start(path.join(dir, `${name}.db`), { AUTH_RATE_LIMIT: "off" });

let dir: string;
let app: Site;
let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-cli-browser-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  [app, extension, browser] = await Promise.all([
    startSite("first"),
    serveExtension(),
    chromium.launch({ executablePath }),
  ]);
});

after(() =>
  removeAfter(dir, async () => {
    await browser?.close();
    await Promise.all([app?.stop(), extension?.stop()]);
  })
);

/** What the panel saves of `use` on the demo site, which begins at the sign-in. */
const record = async (
  site: Site,
  use: (page: Page) => Promise<void>
): Promise<string> => {
  let text: string | undefined;
  await clicksPage.withPage(
    { browser, extension },
    `${site.base}/sign-in`,
    async ({ page, panel, begin, toggle, save }) => {
      await begin();
      await signIn(page);
      await use(page);
      // the last calls reach the panel
      await sleep(500);
      await toggle();
      await until(() => panel.locator("#save").isEnabled(), "the last click");
      text = await save();
    }
  );
  return there<string | undefined>(text, "the saved file");
};

const cardOf = (page: Page, name: string): Locator =>
  page.locator("li.card", { hasText: name });
const addTo = async (page: Page, name: string): Promise<void> => {
  await cardOf(page, name)
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await page.getByText(`Added to ${name}`).waitFor();
};
const newRoom = async (page: Page): Promise<void> => {
  await create(page, "Lobby clock", "Create asset");
  await create(page, "Boardroom", "Create room");
  await addTo(page, "Boardroom");
};

/** Makes a room and a clock on the site without recording it. Returns the id of the room. */
const makeRoom = async (site: Site, name: string): Promise<string> => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${site.base}/sign-in`);
    await signIn(page);
    await create(page, "Wall clock", "Create asset");
    await create(page, name, "Create room");
    const rooms = itemsOf(
      get(
        await page.evaluate(async (): Promise<unknown> => {
          const response = await fetch("/api/rooms");
          return response.json();
        }),
        "data"
      )
    );
    return there(
      rooms.find((room) => room.name === name),
      "the new room"
    ).id;
  } finally {
    await context.close();
  }
};

/** A project with Playwright and `recordings`, { name: text }. */
const makeProject = (recordings: Record<string, string>): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  for (const [name, text] of Object.entries(recordings)) {
    writeFileSync(path.join(folder, `${name}.har.json`), text);
  }
  return folder;
};

interface Ended {
  code: number | null;
  printed: string;
}

/** Starts the tool in `folder`. `ended` gives its exit code and what it printed. */
const startRun = (
  folder: string,
  args: string[],
  env: NodeJS.ProcessEnv
): { child: ChildProcess; ended: Promise<Ended> } => {
  const child = spawn(process.execPath, [CLI, "run", "--browser", ...args], {
    cwd: folder,
    env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: "never", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let printed = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      printed += chunk;
    });
  }
  const end = async (): Promise<Ended> => {
    await once(child, "close");
    return { code: child.exitCode, printed };
  };
  return { child, ended: end() };
};
const runTool = (
  folder: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<Ended> => startRun(folder, args, env).ended;
const writtenIn = (folder: string): string =>
  [".qadaddy", "playwright-report"]
    .map((name) => path.join(folder, name))
    .filter(existsSync)
    .flatMap(filesUnder)
    .map((file) => readFileSync(file, "latin1"))
    .join("\n");
// The tests that the tool wrote hold the recorded password as the default of QADADDY_PASSWORD, and after a failure Playwright copies lines
// of the test into error-context.md. No other line that a run writes holds it.
const PASSWORD_DEFAULT = `const QADADDY_PASSWORD = process.env.QADADDY_PASSWORD ?? ${JSON.stringify(PASSWORD)};`;
const otherPasswordLines = (folder: string): string[] =>
  writtenIn(folder)
    .split("\n")
    .filter(
      (line) => line.includes(PASSWORD) && !line.includes(PASSWORD_DEFAULT)
    );

test(
  "two recordings run twice in a browser with only QADADDY_PASSWORD and BASE_URL set, and the password is in no output, report or file",
  { skip },
  async () => {
    const folder = makeProject({
      rooms: await record(app, newRoom),
      clocks: await record(app, (page) =>
        create(page, "Door clock", "Create asset")
      ),
    });
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const { code, printed } = await runTool(
        folder,
        ["rooms.har.json", "clocks.har.json", "--", "--reporter=list,html"],
        { QADADDY_PASSWORD: PASSWORD, BASE_URL: app.base }
      );

      assert.equal(code, 0, printed);
      assert.match(printed, /2 passed/u);
      const written = writtenIn(folder);
      assert.match(written, /<!DOCTYPE html>/iu, "the HTML report is there");
      assert.ok(!(printed + reportOf(folder)).includes(PASSWORD));
      assert.deepEqual(otherPasswordLines(folder), []);
      assert.ok(written.includes(PASSWORD_DEFAULT), "the test types it");
    }
  }
);

/** The data of the HTML report as text: it is a ZIP file in the page. */
const reportOf = (folder: string): string => {
  const zip = there(
    /data:application\/zip;base64,(?<zip>[^"<]+)/u.exec(
      readFileSync(path.join(folder, "playwright-report/index.html"), "utf-8")
    )?.[1],
    "the data of the report"
  );
  writeFileSync(path.join(folder, "report.zip"), Buffer.from(zip, "base64"));
  const text = execFileSync("unzip", ["-p", "report.zip"], {
    cwd: folder,
    encoding: "utf-8",
  });
  assert.match(text, /Sign in/u, "the steps are in it");
  return text;
};

test(
  "a wrong password ends with code 1 at the click, with the answer of the server, and is neither printed nor written",
  { skip },
  async () => {
    const folder = makeProject({
      clocks: await record(app, (page) =>
        create(page, "Door clock", "Create asset")
      ),
    });

    const { code, printed } = await runTool(
      folder,
      ["clocks.har.json", "--", "--reporter=list,html"],
      { QADADDY_PASSWORD: "wrong-password", BASE_URL: app.base }
    );

    assert.equal(code, 1, printed);
    assert.match(
      printed,
      /clocks\.spec\.ts.*› Click "Sign in"|clocks\.spec\.ts.*› Type the value of QADADDY_PASSWORD/u
    );
    assert.match(printed, /The server answered 401/u);
    assert.ok(
      !(printed + writtenIn(folder) + reportOf(folder)).includes(
        "wrong-password"
      )
    );
  }
);

test(
  "with nothing set, the test types the recorded password and passes; a QADADDY_PASSWORD that is set wins",
  { skip },
  async () => {
    const folder = makeProject({
      clocks: await record(app, (page) =>
        create(page, "Desk clock", "Create asset")
      ),
    });

    const recorded = await runTool(folder, ["clocks.har.json"], {
      BASE_URL: app.base,
    });
    const wrong = await runTool(folder, ["clocks.har.json"], {
      QADADDY_PASSWORD: "wrong-made-up-value",
      BASE_URL: app.base,
    });

    assert.equal(recorded.code, 0, recorded.printed);
    assert.match(recorded.printed, /1 passed/u);
    assert.ok(!recorded.printed.includes(PASSWORD));
    assert.equal(wrong.code, 1, wrong.printed);
    assert.match(
      wrong.printed,
      /› Click "Sign in"|› Type the value of QADADDY_PASSWORD/u
    );
    assert.match(wrong.printed, /The server answered 401/u);
  }
);

test(
  "a room that was there before: on another database its id is set from the environment, and without that the run says why it fails",
  { skip },
  async () => {
    await makeRoom(app, "Old room");
    const folder = makeProject({
      old: await record(app, (page) => addTo(page, "Old room")),
    });
    const other = await startSite("second");
    try {
      const id = await makeRoom(other, "Another room");

      const same = await runTool(folder, ["old.har.json"], {
        QADADDY_PASSWORD: PASSWORD,
        BASE_URL: app.base,
      });
      const set = await runTool(folder, ["old.har.json"], {
        QADADDY_PASSWORD: PASSWORD,
        BASE_URL: other.base,
        QADADDY_ROOM_ID: id,
      });
      const missed = await runTool(folder, ["old.har.json"], {
        QADADDY_PASSWORD: PASSWORD,
        BASE_URL: other.base,
      });

      assert.equal(same.code, 0, same.printed);
      assert.equal(set.code, 0, set.printed);
      assert.equal(missed.code, 1, missed.printed);
      assert.match(missed.printed, /› Click "Add"/u);
      assert.match(
        missed.printed,
        /no row with the id of this record in QADADDY_ROOM_ID\. Is this another database\? Then set QADADDY_ROOM_ID/u
      );
    } finally {
      await other.stop();
    }
  }
);

/** The running processes as { pid: parent pid }. */
const processes = (): Record<string, string | undefined> =>
  Object.fromEntries(
    execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf-8" })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/u))
  );
const startedBy = (pid: number | string, all = processes()): string[] => {
  const children = Object.keys(all).filter(
    (child) => all[child] === String(pid)
  );
  return children.flatMap((child) => [child, ...startedBy(child, all)]);
};

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  test(
    `${signal} in the middle of a run ends Playwright, its worker and the browser`,
    { skip: skip || (process.platform === "win32" ? "needs ps" : false) },
    async () => {
      const folder = makeProject({
        clocks: await record(app, (page) =>
          create(page, "Door clock", "Create asset")
        ),
      });
      // never answers, so the run hangs at the first page
      const silent = await listen(() => {});
      try {
        const { child, ended } = startRun(folder, ["clocks.har.json"], {
          QADADDY_PASSWORD: PASSWORD,
          BASE_URL: silent.base,
        });
        await until(
          () => silent.received.length > 0,
          "the browser asks for the page"
        );
        const started = startedBy(
          there(child.pid, "the number of the process")
        );
        assert.ok(
          started.length >= 4,
          "Playwright, its worker and the processes of the browser run"
        );

        child.kill(signal);
        const { code, printed } = await ended;

        assert.ok(code !== null && code >= 128, `${code} ${printed}`);
        const areGone = () =>
          started.every((pid) => processes()[pid] === undefined);
        await until(areGone, "the end of all of them");
        assert.ok(!printed.includes(PASSWORD));
        assert.deepEqual(otherPasswordLines(folder), []);
      } finally {
        await silent.stop();
      }
    }
  );
}
