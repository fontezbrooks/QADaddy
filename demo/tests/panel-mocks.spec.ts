// The panel in a real page: the button "Export mocks", which writes the answers of the list for the routeFromHAR() of Playwright.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, before, after } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Locator, Page } from "playwright-core";

import type { Entry } from "../../extension/lib/types.ts";
import { entriesIn } from "../../extension/test/helpers.ts";
import { answerTo, jsonTo } from "../../extension/test/mocks-shared.ts";
import {
  FIXTURES_DIR,
  executablePath,
  serveExtension,
  shownText,
  skip,
} from "./panel-page.ts";
import { FAKE_CHROME, ORIGIN, STATS, at, entry } from "./panel-shared.ts";
import type { Site } from "./site.ts";

const ROOMS = entry("GET", "/api/rooms?page=1", { text: '{"rooms":["Oak"]}' });
// A picture, as Chrome gives it: in base64.
const PHOTO: Entry = {
  ...entry("GET", "/api/photo?key=marker-query", {}, 1),
  response: {
    status: 200,
    content: { mimeType: "image/png", text: "//79", encoding: "base64" },
  },
};
const CSRF_ENTRIES = entriesIn(
  readFileSync(path.join(FIXTURES_DIR, "demo-csrf-chain.har.json"), "utf-8"),
  "the CSRF recording"
);
// What each recording of it holds: the password, and the cookie of the session.
const SECRETS = /demo-password|session_token/u;

let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  extension = await serveExtension();
  browser = await chromium.launch({ executablePath });
});

after(async () => {
  await browser?.close();
  await extension?.stop();
});

const deliver = (page: Page, entries: Entry[]): Promise<void> =>
  page.evaluate((recorded) => {
    for (const item of recorded) {
      window.__deliver({
        ...item,
        getContent: (done) =>
          done(item.response?.content?.text, item.response?.content?.encoding),
      });
    }
  }, entries);

/** Records `entries` in the panel, stops, and runs `check`. */
const withPanel = async (
  entries: Entry[],
  check: (page: Page, button: Locator) => Promise<void>
): Promise<void> => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(FAKE_CHROME);
    await page.goto(`${extension.base}/panel.html`);
    await page.click("#toggle");
    await deliver(page, entries);
    await page.click("#toggle");
    await check(page, page.getByRole("button", { name: "Export mocks" }));
  } finally {
    await page.close();
  }
};

/** Presses the button and returns the file name and the text of the download. */
const exported = async (
  page: Page,
  button: Locator
): Promise<{ name: string; text: string }> => {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  return {
    name: download.suggestedFilename(),
    text: readFileSync(await download.path(), "utf-8"),
  };
};

test(
  "Export mocks downloads the answers of the list: not the removed call, not those to a hidden address",
  { skip },
  async () => {
    await withPanel(
      [
        ROOMS,
        entry("GET", "/api/me", {}, 1),
        at(STATS, entry("GET", "/collect", {}, 2)),
      ],
      async (page, button) => {
        await page.getByRole("button", { name: "Remove step 2" }).click();

        const { name, text } = await exported(page, button);

        assert.equal(name, "localhost-3000.mocks.har");
        assert.deepEqual(jsonTo(text, "GET", `${ORIGIN}/api/rooms?page=1`), {
          rooms: ["Oak"],
        });
        assert.equal(answerTo(text, "GET", `${ORIGIN}/api/me`), null);
        assert.equal(answerTo(text, "GET", `${STATS}/collect`), null);
        assert.equal(
          await shownText(page.locator("#saved:not(.error)")),
          "Exported 1 answer as localhost-3000.mocks.har, for routeFromHAR() of Playwright. Names, email addresses and other values are still in it."
        );
      }
    );
  }
);

test(
  "the mocks hold no secret, also with Redact secrets off",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page, button) => {
      await page.uncheck("#redact");

      const { text } = await exported(page, button);

      assert.ok(entriesIn(text, "the mocks").length > 0);
      assert.doesNotMatch(text, SECRETS);
      assert.doesNotMatch(await shownText(page.locator("#saved")), SECRETS);
    });
  }
);

test(
  "a call that is not in the mocks is named under the buttons, on its own line, by method and path",
  { skip },
  async () => {
    await withPanel([ROOMS, PHOTO], async (page, button) => {
      await exported(page, button);

      const said = await shownText(page.locator("#saved"));

      assert.deepEqual(said.split("\n").slice(1), [
        "Not in the mocks: GET /api/photo: its answer is no text, so no secret can be looked for in it",
      ]);
    });
  }
);

test(
  "when no call can be answered, nothing is downloaded, and the panel says it in red",
  { skip },
  async () => {
    await withPanel([PHOTO], async (page, button) => {
      let downloads = 0;
      page.on("download", () => {
        downloads += 1;
      });

      await button.click();

      assert.match(
        await shownText(page.locator("#saved.error")),
        /^No mocks: there is no call with an answer that Playwright can give\.\nNot in the mocks: GET \/api\/photo/u
      );
      assert.equal(downloads, 0);
    });
  }
);

test("an export that fails says so", { skip }, async () => {
  await withPanel([ROOMS], async (page, button) => {
    await page.evaluate(() => {
      URL.createObjectURL = () => {
        throw new Error("no room");
      };
    });

    await button.click();

    assert.equal(
      await shownText(page.locator("#saved.error")),
      "Could not export the mocks: no room"
    );
  });
});

test(
  "the button is off while recording, and without a request in the list",
  { skip },
  async () => {
    await withPanel([], async (page, button) => {
      assert.equal(await button.isDisabled(), true, "an empty list");

      await page.click("#toggle");
      await deliver(page, [ROOMS]);
      await page.locator("#steps li").waitFor();
      assert.equal(await button.isDisabled(), true, "recording");

      await page.click("#toggle");
      assert.equal(await button.isDisabled(), false);
    });
  }
);
