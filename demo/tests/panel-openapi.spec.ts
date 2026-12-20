// The panel in a real page: the button "Export OpenAPI", which writes a draft of the description of the API from the calls of the list.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, before, after } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Locator, Page } from "playwright-core";

import { fromHar, openApiOf } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import { entriesIn, get, parse } from "../../extension/test/helpers.ts";
import { pathsIn } from "../../extension/test/openapi-shared.ts";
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
const GRAPHQL = entry("POST", "/graphql", { text: "{}" }, 1);
const CSRF_TEXT = readFileSync(
  path.join(FIXTURES_DIR, "demo-csrf-chain.har.json"),
  "utf-8"
);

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

/** Records `entries` in the panel, stops, and runs `check`. */
const withPanel = async (
  entries: Entry[],
  check: (page: Page, button: Locator) => Promise<void>
): Promise<void> => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(FAKE_CHROME);
    await page.goto(`${extension.base}/panel.html`);
    const button = page.getByRole("button", { name: "Export OpenAPI" });
    assert.equal(await button.isDisabled(), true, "an empty list");
    await page.click("#toggle");
    await page.evaluate((recorded) => {
      for (const item of recorded) {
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
    await page.locator("#steps li").first().waitFor();
    assert.equal(await button.isDisabled(), true, "recording");
    await page.click("#toggle");
    await check(page, button);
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
  "Export OpenAPI downloads the calls of the list: not the removed one, not those to a hidden address",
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

        assert.equal(name, "localhost-3000.openapi.json");
        assert.deepEqual(pathsIn(parse(text)), ["/api/rooms"]);
        assert.deepEqual(get(parse(text), "servers"), [{ url: ORIGIN }]);
        assert.equal(
          await shownText(page.locator("#saved:not(.error)")),
          "Exported a draft of 1 call as localhost-3000.openapi.json. It has no values. The names of fields and the fixed parts of the addresses are in it."
        );
      }
    );
  }
);

test(
  "the panel writes the file that the command writes, also with Redact secrets off",
  { skip },
  async () => {
    await withPanel(
      entriesIn(CSRF_TEXT, "the CSRF recording"),
      async (page, button) => {
        await page.uncheck("#redact");

        const { text } = await exported(page, button);

        assert.equal(text, openApiOf([fromHar(CSRF_TEXT)]).text);
      }
    );
  }
);

test(
  "a call that is not in the file is named under the buttons, on its own line",
  { skip },
  async () => {
    await withPanel([ROOMS, GRAPHQL], async (page, button) => {
      await exported(page, button);

      const said = await shownText(page.locator("#saved"));

      assert.match(said, /^Exported [^\n]+\nPOST \/graphql: GraphQL [^\n]+$/u);
    });
  }
);

test(
  "when no call can be described, nothing is downloaded, and the panel says it in red",
  { skip },
  async () => {
    await withPanel([GRAPHQL], async (page, button) => {
      let downloads = 0;
      page.on("download", () => {
        downloads += 1;
      });

      await button.click();

      assert.match(
        await shownText(page.locator("#saved.error")),
        /^No OpenAPI file: there is no call that it can describe\.\nPOST \/graphql/u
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
      "Could not export the OpenAPI file: no room"
    );
  });
});
