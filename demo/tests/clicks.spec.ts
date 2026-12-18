// Recording clicks, in a real Chromium: a page of the demo site (or a small page made here) in one tab, the panel in
// another. See clicks-page.ts.
// Run alone:   node --test tests/clicks.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";

import { get, itemAt, there, fieldOf } from "../../extension/test/helpers.ts";
import * as clicksPage from "./clicks-page.ts";
import { create, signIn, smallSite, until } from "./clicks-page.ts";
import { SETTLE_MS, PAGES, savedActions } from "./clicks-shared.ts";
import {
  executablePath,
  serveExtension,
  skip,
  shownText,
} from "./panel-page.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const ANOTHER_ADDRESS =
  "This page has another address than the one before. If a click led here, it could not be read. Go back to the first address and it is added.";

// ---------- small pages ----------

let dir: string;
let app: Site;
let site: Site;
let elsewhere: Site;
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
  [app, site, elsewhere, extension, browser] = await Promise.all([
    start(path.join(dir, "clicks.db"), { AUTH_RATE_LIMIT: "off" }),
    smallSite(PAGES),
    smallSite(PAGES),
    serveExtension(),
    chromium.launch({ executablePath }),
  ]);
});

after(async () => {
  await browser?.close();
  await Promise.all([
    app?.stop(),
    site?.stop(),
    elsewhere?.stop(),
    extension?.stop(),
  ]);
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const withPage = (
  address: string,
  use: (beside: clicksPage.Beside) => Promise<void>
): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);

// ---------- B1: what is noted ----------

test(
  "clicks, typed text, choices and ticks on the demo are noted, each once, with the calls they made",
  { skip },
  async () => {
    await withPage(
      `${app.base}/sign-in`,
      async ({ page, begin, toggle, list, actions, seen }) => {
        await begin();
        await signIn(page);
        await create(page, "Lobby clock", "Create asset");
        await create(page, "Boardroom", "Create room");
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await page.getByText("Added to Boardroom").waitFor();
        await page.getByText("Settings: API keys").click();
        await page.locator(".keys").getByLabel("Name").click();
        await page.keyboard.type("Robot");
        await page.keyboard.press("Enter");
        await page.getByText("Created the key Robot").waitFor();
        // the label, not the box
        await page.getByText("Use this key, not the session cookie").click();
        await page
          .getByText("This page now calls the API with the key")
          .waitFor();
        await page.getByRole("checkbox").click();
        await page.getByText("with the session cookie again").waitFor();
        await page.getByLabel("Type").focus();
        await page.keyboard.press("v");
        await page.evaluate(() => {
          const button = [...document.querySelectorAll("button")].find(
            ({ textContent }) => textContent === "Create room"
          );
          if (button === undefined) {
            throw new TypeError("The page has no such button");
          }
          button.click();
        });
        await page.getByLabel("Type").selectOption("clock");
        await seen('Choose "Video" in "Type"');
        await sleep(SETTLE_MS);
        await toggle();

        const tick =
          '"Use this key, not the session cookie, for the calls on this page"';
        assert.deepEqual(await actions(), [
          `Open ${app.base}/sign-in`,
          'Type the value of QADADDY_PASSWORD in "Password"',
          'Click "Sign in"',
          'Type "Lobby clock" in "Name"',
          'Click "Create asset"',
          'Type "Boardroom" in "Name"',
          'Click "Create room"',
          'Click "Add"',
          'Click "Settings: API keys"',
          'Type "Robot" in "Name"',
          'Click "Create key"',
          `Tick ${tick}`,
          `Untick ${tick}`,
          'Choose "Video" in "Type"',
        ]);
        const all = Object.fromEntries(await list());
        const callsOf = (action: string): string[] =>
          there(all[action], `${action} in the list`);
        assert.ok(
          callsOf('Click "Sign in"').includes("POST /api/auth/sign-in/email")
        );
        assert.deepEqual(callsOf('Click "Create asset"').slice(0, 2), [
          "GET /api/csrf",
          "POST /api/assets",
        ]);
        assert.equal(callsOf('Click "Create room"')[0], "POST /api/rooms");
        assert.match(
          itemAt(callsOf('Click "Add"'), 0),
          /^POST \/api\/rooms\/[\w-]+\/assets$/u
        );
        assert.deepEqual(callsOf('Click "Settings: API keys"'), [
          "GET /api/auth/api-key/list",
        ]);
        assert.equal(
          callsOf('Click "Create key"')[0],
          "POST /api/auth/api-key/create"
        );
        assert.deepEqual(
          callsOf('Type "Boardroom" in "Name"'),
          [],
          "typing made no call"
        );
      }
    );
  }
);

test("an element is named as a person sees it", { skip }, async () => {
  await withPage(
    `${site.base}/names`,
    async ({ page, begin, actions, seen }) => {
      await begin();
      for (const target of [
        "[aria-label=Close]",
        "[aria-labelledby=t]",
        "button:has(img)",
        "input[type=submit]",
      ]) {
        await page.click(target);
      }
      await page.click("[placeholder=City]");
      await page.keyboard.type("Rome");
      for (const target of [
        "a",
        "div",
        "rect",
        "p",
        "summary",
        "label:has(input[type=radio])",
      ]) {
        await page.click(target);
      }
      await page.click("textarea");
      await page.keyboard.type("one");
      await page.mouse.click(600, 700);
      await seen('Type "one" in "Notes"');

      const noted = await actions();
      assert.deepEqual(noted.slice(1), [
        'Click "Close"',
        'Click "Delete it"',
        'Click "Print"',
        'Click "Send"',
        'Type "Rome" in "City"',
        'Click "Two words"',
        'Click "Card"',
        'Click "Star"',
        'Click "Letter"',
        'Click "More"',
        'Tick "Small"',
        'Type "one" in "Notes"',
      ]);
    }
  );
});

test(
  "the name of an element holds no hidden text, and is found by an id that is no selector",
  { skip },
  async () => {
    await withPage(
      `${site.base}/parts`,
      async ({ page, begin, actions, seen }) => {
        await begin();
        await page.click("button:has(span)");
        await page.click("[data-testid=labelled]");
        await seen('Click "Delete it"');

        const noted = await actions();
        assert.deepEqual(noted.slice(1), ['Click "Go"', 'Click "Delete it"']);
      }
    );
  }
);

test(
  "calls made while you type belong to the typing, not to the click before it",
  { skip },
  async () => {
    await withPage(
      `${site.base}/search`,
      async ({ page, begin, list, seen }) => {
        await begin();
        await page.click("button");
        await until(
          async () => (await fieldOf(list(), "length")) === 2,
          "the click"
        );
        await page.focus("input");
        await page.keyboard.type("ab");
        await sleep(SETTLE_MS);
        await page.click("button");
        await seen('Type "ab" in "Search"');
        await until(async () => {
          const listed = await list();
          return listed.at(-1)?.[1].length === 1;
        }, "the last call");

        const listed = await list();
        assert.deepEqual(listed.slice(1), [
          ['Click "Buy"', ["POST /api/buy"]],
          [
            'Type "ab" in "Search"',
            ["GET /api/search?q=a", "GET /api/search?q=ab"],
          ],
          ['Click "Buy"', ["POST /api/buy"]],
        ]);
      }
    );
  }
);

// ---------- B2: page loads ----------

for (const [name, query] of [
  ["", ""],
  [" with a strict Content-Security-Policy", "&csp"],
]) {
  test(
    `ten clicks on links to pages of one address are ten clicks${name}`,
    { skip },
    async () => {
      await withPage(
        `${site.base}/links?n=1${query}`,
        async ({ page, begin, actions, seen, recorded }) => {
          await begin();
          for (let n = 1; n <= 10; n += 1) {
            await recorded();
            await page
              .getByRole("link", { name: `Next of ${n}`, exact: true })
              .click();
            await page
              .getByRole("heading", { name: `Page ${n + 1}`, exact: true })
              .waitFor();
          }
          await seen('Click "Next of 10"');

          assert.deepEqual(await actions(), [
            `Open ${site.base}/links?n=1${query}`,
            ...Array.from(
              { length: 10 },
              (_, index) => `Click "Next of ${index + 1}"`
            ),
          ]);
        }
      );
    }
  );
}

test(
  "recording goes on after the page changed its address itself, and that is no new page",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, begin, actions, seen, toggle, save }) => {
        await begin();
        await page.getByRole("button", { name: "Move" }).click();
        await page.getByRole("button", { name: "Stay" }).click();
        await seen('Click "Stay"');
        await toggle();

        const noted = await actions();
        assert.deepEqual(noted.slice(1), ['Click "Move"', 'Click "Stay"']);
        assert.deepEqual(
          savedActions(await save()).map((action) =>
            String(get(action, "page")).replace(site.base, "")
          ),
          ["/links?n=1", "/links?n=1", "/moved"]
        );
      }
    );
  }
);

test(
  "an address that is typed in is an opening, and so is the Back button",
  { skip },
  async () => {
    await withPage(
      `${site.base}/links?n=1`,
      async ({ page, begin, actions, seen }) => {
        await begin();
        await page.goto(`${site.base}/search`);
        await seen(`Open ${site.base}/search`);
        await page.goBack();
        await until(
          async () => (await fieldOf(actions(), "length")) === 3,
          "the page before"
        );

        assert.deepEqual(await actions(), [
          `Open ${site.base}/links?n=1`,
          `Open ${site.base}/search`,
          `Open ${site.base}/links?n=1`,
        ]);
      }
    );
  }
);

// ---------- B3: what cannot be recorded ----------

test(
  "a click inside an embedded frame is said to be missing",
  { skip },
  async () => {
    await withPage(
      `${site.base}/frame`,
      async ({ page, begin, actions, seen }) => {
        await begin();
        await page.click("button");
        await page.frameLocator("iframe").locator("button").click();
        await seen(
          'Not recorded: what you did in the embedded frame "Payment"'
        );
        await page.click("button");
        await until(
          async () => (await fieldOf(actions(), "length")) === 4,
          "the second click"
        );

        const noted = await actions();
        assert.deepEqual(noted.slice(1), [
          'Click "Outside"',
          'Not recorded: what you did in the embedded frame "Payment"',
          'Click "Outside"',
        ]);
      }
    );
  }
);

test(
  "in an open shadow root the inner element is noted, in a closed one the element around it, with a note",
  { skip },
  async () => {
    await withPage(
      `${site.base}/shadow`,
      async ({ page, panel, begin, actions, seen }) => {
        await begin();
        await page.locator("open-box input[name=nick]").click();
        await page.keyboard.type("Ann");
        await page.locator("open-box input[type=checkbox]").click();
        await page.locator("open-box button").click();
        await page.locator("closed-box").click();
        await seen("Click <closed-box>");

        const noted = await actions();
        assert.deepEqual(noted.slice(1), [
          'Type "Ann" in "Nick"',
          'Tick "News"',
          'Click "Open inner"',
          "Click <closed-box>",
        ]);
        assert.deepEqual(await panel.locator("#steps .note").allInnerTexts(), [
          "The page hides what is inside this element, so the click is noted on the whole element.",
        ]);
      }
    );
  }
);

test(
  "a click that left for another address is missing until you come back, and then it is at its right place",
  { skip },
  async () => {
    const to = `${elsewhere.base}/links?n=1`;
    const from = `${site.base}/leave?to=${encodeURIComponent(to)}`;
    await withPage(
      from,
      async ({ page, panel, hold, begin, actions, seen }) => {
        await begin();
        hold(true);
        await page.click("a");
        await page.getByRole("heading", { name: "Page 1" }).waitFor();
        hold(false);
        await seen(`Open ${to}`);
        assert.deepEqual(await actions(), [`Open ${from}`, `Open ${to}`]);
        assert.deepEqual(await panel.locator("#steps .note").allInnerTexts(), [
          ANOTHER_ADDRESS,
        ]);
        await page.getByRole("button", { name: "Stay" }).click();
        await seen('Click "Stay"');

        await page.goBack();
        await seen('Click "Pay elsewhere"');

        assert.deepEqual(await actions(), [
          `Open ${from}`,
          'Click "Pay elsewhere"',
          'Click "Stay"',
          `Open ${from}`,
        ]);
        assert.equal(await panel.locator("#steps .note").count(), 0);
      }
    );
  }
);

test(
  "when the page does not let the recorder run, the panel says so, and stops saying so when it does",
  { skip },
  async () => {
    await withPage(`${site.base}/links?n=1`, async ({ page, panel, seen }) => {
      await page.evaluate(() => {
        Reflect.set(window, "__weakMap", window.WeakMap);
        Reflect.set(window, "WeakMap", null);
      });
      await panel.click("#toggle");
      await panel
        .locator("#clicks-note", {
          hasText:
            "Clicks on this page are not recorded: TypeError: WeakMap is not a constructor",
        })
        .waitFor();

      await page.evaluate(() => {
        Reflect.set(window, "WeakMap", Reflect.get(window, "__weakMap"));
      });
      await seen(`Open ${page.url()}`);

      assert.equal(await shownText(panel.locator("#clicks-note")), "");
    });
  }
);
