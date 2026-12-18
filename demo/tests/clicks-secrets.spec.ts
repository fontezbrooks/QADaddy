// Recorded clicks in a real page: the password is never read, nothing is left behind, and what the list of the panel does.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { recorderCall } from "../../extension/lib/recorder.ts";
import {
  entriesIn,
  get,
  itemAt,
  fieldOf,
} from "../../extension/test/helpers.ts";
import * as clicksPage from "./clicks-page.ts";
import { PASSWORD, create, signIn, smallSite, until } from "./clicks-page.ts";
import { SETTLE_MS, PAGES, savedActions } from "./clicks-shared.ts";
import {
  FIXTURES_DIR,
  executablePath,
  serveExtension,
  skip,
  shownText,
} from "./panel-page.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

// ---------- small pages ----------

let dir: string;
let app: Site;
let site: Site;
let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-clicks-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  [app, site, extension, browser] = await Promise.all([
    start(path.join(dir, "clicks.db"), { AUTH_RATE_LIMIT: "off" }),
    smallSite(PAGES),
    serveExtension(),
    chromium.launch({ executablePath }),
  ]);
});

after(async () => {
  await browser?.close();
  await Promise.all([app?.stop(), site?.stop(), extension?.stop()]);
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const withPage = (
  address: string,
  use: (beside: clicksPage.Beside) => Promise<void>
): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);

// ---------- B4: the password is never read ----------

for (const isRedacted of [true, false]) {
  test(
    `after signing in on the demo with Redact secrets ${isRedacted ? "on" : "off"}, the password is in no list, no storage and nothing the page handed over`,
    { skip },
    async () => {
      await withPage(
        `${app.base}/sign-in`,
        async ({
          page,
          panel,
          evals,
          written,
          hold,
          recorded,
          begin,
          toggle,
          list,
          seen,
          save,
          outputs,
        }) => {
          await panel.locator("#redact").setChecked(isRedacted);
          await begin();
          // Typed, and the page is loaded again before the panel could read it: now it goes through the page's storage.
          hold(true);
          await page.getByLabel("Password").click();
          await page.keyboard.type(PASSWORD);
          await page.getByLabel("Email").click();
          await page.reload();
          hold(false);
          await seen('Type the value of QADADDY_PASSWORD in "Password"');
          await recorded();
          await signIn(page);
          await create(page, "Boardroom", "Create room");
          await seen('Click "Create room"');
          await page.getByRole("button", { name: "Sign out" }).click();
          await page.waitForURL("**/sign-in");
          await until(async () => {
            const listed = await list();
            return listed
              .flatMap(([, calls]) => calls)
              .some((call) => call === "POST /api/auth/sign-out");
          }, "the sign-out");
          await toggle();
          await sleep(SETTLE_MS);

          assert.match(
            await written(),
            /^qadaddy-recorder .*"isPassword":true/u,
            "the recorder did use the storage"
          );
          assert.doesNotMatch(await written(), new RegExp(PASSWORD, "u"));
          assert.ok(
            evals.some(({ value }) =>
              JSON.stringify(value ?? "").includes("isPassword")
            )
          );
          assert.doesNotMatch(JSON.stringify(evals), new RegExp(PASSWORD, "u"));
          assert.doesNotMatch(
            await panel.locator("#steps").innerHTML(),
            new RegExp(PASSWORD, "u")
          );
          const inStorage = await page.evaluate(() =>
            JSON.stringify([{ ...sessionStorage }, { ...localStorage }])
          );
          assert.equal(inStorage, "[{},{}]");

          const file = await save();
          const actions = savedActions(file);
          assert.ok(
            actions.some((action) => get(action, "secret") === "PASSWORD")
          );
          assert.doesNotMatch(
            JSON.stringify(actions),
            new RegExp(PASSWORD, "u")
          );
          // With the secrets kept, the recorded request of the sign-in holds it, in the file and in the script, as before.
          assert.equal(file.includes(PASSWORD), !isRedacted);
          const texts = await outputs();
          const whole = `${await panel.locator("html").innerHTML()}${texts.join("")}`;
          assert.equal(whole.includes(PASSWORD), !isRedacted);
        }
      );
    }
  );
}

test(
  "a password in a field that is no longer, or never was, of the type password is not read either",
  { skip },
  async () => {
    await withPage(
      `${site.base}/passwords`,
      async ({ page, evals, begin, actions, seen }) => {
        await begin();
        // shows the first one
        await page.click("button");
        for (const name of ["a1", "a2", "userPassword"]) {
          await page.click(`[name=${name}]`);
          await page.keyboard.type(`open-${name}-sesame`);
        }
        await page.click("[name=other]");
        await page.keyboard.type("plain");
        await page.mouse.click(600, 700);
        await seen('Type "plain" in "Other"');

        const noted = await actions();
        assert.deepEqual(noted.slice(1), [
          'Click "Show"',
          'Type the value of QADADDY_A1 in "Plain"',
          'Type the value of QADADDY_A2 in "Second"',
          'Type the value of QADADDY_USER_PASSWORD in "Third"',
          'Type "plain" in "Other"',
        ]);
        assert.doesNotMatch(JSON.stringify(evals), /sesame/u);
      }
    );
  }
);

test(
  "a password field inside open shadow roots that was shown before typing is not read either",
  { skip },
  async () => {
    await withPage(
      `${site.base}/inner-password`,
      async ({ page, evals, begin, actions, seen }) => {
        await begin();
        await page.getByRole("button", { name: "Show" }).click();
        await page.getByLabel("Plain").click();
        await page.keyboard.type("open-inner-sesame");
        await page.getByRole("button", { name: "Show" }).click();
        await until(
          async () => (await fieldOf(actions(), "length")) === 4,
          "the typing and two clicks"
        );
        await seen('Type the value of QADADDY_A1 in "Plain"');

        assert.doesNotMatch(JSON.stringify(evals), /sesame/u);
      }
    );
  }
);

// ---------- B11: the box ----------

test(
  "with Record clicks off, the page is not touched: the only eval is the one for the address",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, panel, evals, toggle, list }) => {
        const box = panel.getByRole("checkbox", { name: "Record clicks" });
        assert.equal(await box.isChecked(), true, "on by default");
        await box.uncheck();
        await toggle();
        assert.equal(await box.isDisabled(), true, "while recording");
        await page.getByRole("button", { name: "Stay" }).click();
        await page.evaluate(() => fetch("/api/x"));
        await until(
          async () => (await fieldOf(list(), "length")) === 1,
          "the call"
        );
        await sleep(SETTLE_MS);
        await toggle();
        await sleep(SETTLE_MS);

        assert.deepEqual(
          evals.map(({ expression }) => expression),
          ["location.origin"]
        );
        assert.deepEqual(await list(), [["", ["GET /api/x"]]]);
        assert.equal(await box.isDisabled(), false);
      }
    );
  }
);

test(
  "the three outputs are the same byte for byte with the box on and off",
  { skip },
  async () => {
    const entries = entriesIn(
      readFileSync(
        path.join(FIXTURES_DIR, "demo-csrf-chain.har.json"),
        "utf-8"
      ),
      "the CSRF recording"
    );
    const results: string[][] = [];
    for (const isOn of [true, false]) {
      await withPage(
        `${site.base}/links?n=1`,
        async ({ page, panel, toggle, actions, outputs, seen }) => {
          await panel.fill("#origins", "http://localhost:3000");
          await panel.locator("#clicks").setChecked(isOn);
          await toggle();
          if (isOn) {
            await seen(`Open ${page.url()}`);
          }
          await page.getByRole("button", { name: "Stay" }).click();
          await panel.evaluate((items) => {
            for (const item of items) {
              window.__deliver({
                ...item,
                getContent: (done) =>
                  done(
                    item.response?.content?.text,
                    item.response?.content?.encoding
                  ),
              });
            }
          }, entries);
          if (isOn) {
            await seen('Click "Stay"');
          }
          await toggle();
          const redacted = await outputs();
          await panel.uncheck("#redact");
          results.push([...redacted, ...(await outputs())]);
          const noted = await actions();
          assert.equal(
            noted.some((text) => text.startsWith("Click")),
            isOn
          );
        }
      );
    }

    const [on, off] = [itemAt(results, 0), itemAt(results, 1)];
    assert.equal(on.length, 6);
    assert.ok(on.every((text) => text.length > 1000));
    assert.deepEqual(on, off);
  }
);

// ---------- B14: nothing is left behind ----------

const leftBehind = (
  page: Page
): Promise<{ recorder: boolean; storage: Record<string, unknown> }> =>
  page.evaluate(() => ({
    recorder: Reflect.get(window, Symbol.for("QADaddy recorder")) !== undefined,
    storage: { ...sessionStorage },
  }));

test(
  "after Stop the recorder is gone, a click adds nothing and nothing is written when the page is left",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, written, begin, toggle, actions, seen }) => {
        await begin();
        await page.getByRole("button", { name: "Stay" }).click();
        await toggle();
        // also the click just before Stop
        await seen('Click "Stay"');
        await until(
          async () => !(await fieldOf(leftBehind(page), "recorder")),
          "the recorder to go"
        );
        const actionsBefore = await actions();

        await page.getByRole("button", { name: "Stay" }).click();
        await page.getByRole("link").click();
        await page.getByRole("heading", { name: "Page 2" }).waitFor();
        await sleep(SETTLE_MS);

        assert.deepEqual(await actions(), actionsBefore);
        assert.deepEqual(await leftBehind(page), {
          recorder: false,
          storage: {},
        });
        assert.equal(await written(), "");
      }
    );
  }
);

test(
  "Stop while a page is loading still gets the last click and empties the storage",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, panel, hold, begin, toggle, seen, save }) => {
        await begin();
        hold(true);
        await page.getByRole("link").click();
        await page.getByRole("heading", { name: "Page 2" }).waitFor();
        await toggle();
        assert.equal(
          Object.keys(await fieldOf(leftBehind(page), "storage")).length,
          1
        );
        assert.equal(
          await panel.locator("#save").isDisabled(),
          true,
          "a file saved now would miss the last click"
        );
        hold(false);

        await seen('Click "Next of 1"');
        await until(() => panel.locator("#save").isEnabled(), "Save");
        assert.equal(get(savedActions(await save()).at(-1), "kind"), "click");
        assert.deepEqual(await leftBehind(page), {
          recorder: false,
          storage: {},
        });
      }
    );
  }
);

test(
  "Clear right after Stop, while a page is loading, still empties the storage",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, panel, hold, begin, toggle, actions }) => {
        await begin();
        hold(true);
        await page.getByRole("link").click();
        await page.getByRole("heading", { name: "Page 2" }).waitFor();
        await toggle();
        await panel.click("#clear");
        hold(false);

        await until(
          async () =>
            Object.keys(await fieldOf(leftBehind(page), "storage")).length ===
            0,
          "an empty storage"
        );
        await sleep(SETTLE_MS);
        assert.deepEqual(await actions(), []);
      }
    );
  }
);

test(
  "a recorder that nobody reads any more takes itself away: DevTools was closed",
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${site.base}/links?n=1`);
      const started = clicksPage.eventsIn(
        await page.evaluate(recorderCall({ startedAt: Date.now() }))
      );
      assert.deepEqual(
        started.map(({ kind }) => kind),
        ["open"]
      );

      await page.evaluate(() => {
        const later = Date.now() + 120_000;
        Date.now = () => later;
      });
      await page.getByRole("button", { name: "Stay" }).click();

      assert.deepEqual(await leftBehind(page), {
        recorder: false,
        storage: {},
      });
    } finally {
      await page.close();
    }
  }
);

test(
  "a new recording does not get the clicks of the one before",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, hold, begin, toggle, actions }) => {
        await begin();
        hold(true);
        await page.getByRole("button", { name: "Stay" }).click();
        await toggle();
        await toggle();
        hold(false);
        await until(
          async () => (await fieldOf(actions(), "length")) > 0,
          "the page"
        );
        await sleep(SETTLE_MS);

        assert.deepEqual(await actions(), [`Open ${page.url()}`]);
      }
    );
  }
);

// ---------- the list ----------

test(
  "each action and each request has its ×, the requests keep their numbers, and Clear starts again on the page you are on",
  { skip },
  async () => {
    await withPage(
      `${site.base}/search`,
      async ({ page, panel, begin, list, seen }) => {
        await begin();
        await page.evaluate(() => fetch("/api/first"));
        await page.click("button");
        // Two actions within the 2 ms that the clocks may differ cannot be told apart. No person is that fast.
        await until(
          async () => (await fieldOf(list(), "length")) === 2,
          "the click"
        );
        await page.focus("input");
        await page.keyboard.type("a");
        await page.click("button");
        await until(async () => {
          const listed = await list();
          return listed.flatMap(([, calls]) => calls).length === 4;
        }, "four calls");
        await until(
          async () => (await fieldOf(list(), "length")) === 4,
          "the opening, two clicks and the typing"
        );

        const tree = await panel.locator("#steps").ariaSnapshot();
        assert.match(
          tree,
          /- listitem:\n\s+- text: Click "Buy"\n\s+- 'button "Remove: Click \\"Buy\\""': ×\n\s+- list:\n\s+- listitem:\n\s+- code: POST \/api\/buy/u
        );
        assert.deepEqual(
          await panel
            .locator("#steps ol")
            .evaluateAll((lists: HTMLOListElement[]) =>
              lists.map((one) => one.start)
            ),
          [1, 2, 3, 4]
        );

        await panel
          .getByRole("button", { name: 'Remove: Type "a" in "Search"' })
          .click();
        const left = await list();
        assert.deepEqual(
          left.slice(1),
          [
            ['Click "Buy"', ["POST /api/buy", "GET /api/search?q=a"]],
            ['Click "Buy"', ["POST /api/buy"]],
          ],
          "its call now follows the action before"
        );
        await panel.getByRole("button", { name: "Remove step 3" }).click();
        const kept = await list();
        assert.deepEqual(kept.slice(1), [
          ['Click "Buy"', ["POST /api/buy"]],
          ['Click "Buy"', ["POST /api/buy"]],
        ]);

        await panel.click("#clear");
        await seen(`Open ${page.url()}`);
        assert.deepEqual(await list(), [[`Open ${page.url()}`, []]]);
      }
    );
  }
);

test(
  "Save says how many actions are in the file, and Open brings the same list back",
  { skip },
  async () => {
    await withPage(
      `${site.base}/search`,
      async ({ page, panel, begin, toggle, list, save }) => {
        await begin();
        await page.click("button");
        await until(async () => {
          const listed = await list();
          return listed.at(-1)?.[1].length === 1;
        }, "the call");
        await toggle();
        const listBefore = await list();
        const text = await save();
        assert.match(
          await shownText(panel.locator("#saved")),
          /^Saved 1 request and 2 actions as 127\.0\.0\.1-\d+\.har\.json\. 0 secrets were removed\./u
        );
        await panel.click("#clear");
        assert.deepEqual(await list(), []);

        await panel.locator("#file").setInputFiles({
          name: "clicks.har.json",
          mimeType: "application/json",
          buffer: Buffer.from(text),
        });
        await until(
          async () => (await fieldOf(list(), "length")) > 0,
          "the opened list"
        );

        assert.deepEqual(await list(), listBefore);
        assert.equal(await save(), text);
      }
    );
  }
);
