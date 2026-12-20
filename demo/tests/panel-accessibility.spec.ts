// The panel in a real page: the tick box for accessibility problems under the browser test.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { browserTest, fromHar } from "../../extension/lib/recording.ts";
import { click } from "./browser-entries.ts";
import {
  executablePath,
  serveExtension,
  shownText,
  skip,
} from "./panel-page.ts";
import { FAKE_CHROME } from "./panel-shared.ts";
import type { Site } from "./site.ts";
import { recordingOf } from "./visual-shared.ts";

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

const OTHERS = ["typescript", "bash", "playwright", "k6", "refusals"];
const boxOf = (page: Page) =>
  page.getByRole("checkbox", { name: "Look for accessibility problems" });
const choose = (page: Page, language: string): Promise<void> =>
  page.check(`input[name="language"][value="${language}"]`);
const output = (page: Page): Promise<string> =>
  page.locator("#output").inputValue();

test(
  "the box is there for the browser test only and is off at the start. Ticked with the keyboard it gives the text of generate --accessibility, alone and with pictures, and no other output changes",
  { skip },
  async () => {
    const text = recordingOf([click(2, "Save")]);
    const recording = fromHar(text);
    const page = await browser.newPage();
    try {
      await page.addInitScript(FAKE_CHROME);
      await page.goto(`${extension.base}/panel.html`);
      await page.fill("#origins", "");
      await page.locator("#file").setInputFiles({
        name: "saved.har.json",
        mimeType: "application/json",
        buffer: Buffer.from(text),
      });
      await page.getByText("Opened saved.har.json.").waitFor();
      const plain = new Map<string, string>();
      for (const language of OTHERS) {
        await choose(page, language);
        assert.equal(await boxOf(page).isVisible(), false, language);
        plain.set(language, await output(page));
      }

      await choose(page, "browser");
      const box = boxOf(page);
      assert.equal(await box.isChecked(), false);
      const without = await output(page);
      assert.equal(without, browserTest(recording).text);

      await box.focus();
      await page.keyboard.press("Space");
      assert.equal(
        await output(page),
        browserTest(recording, { accessibility: {} }).text
      );
      const described = await box.getAttribute("aria-describedby");
      assert.match(
        await shownText(page.locator(`#${described}`)),
        /@axe-core\/playwright.*only a part.*does not mean that the site is accessible/su
      );
      const pictures = page.getByRole("checkbox", {
        name: "Compare pictures of the pages",
      });
      await pictures.check();
      assert.equal(
        await output(page),
        browserTest(recording, { isVisual: true, accessibility: {} }).text
      );

      for (const language of OTHERS) {
        await choose(page, language);
        assert.equal(await output(page), plain.get(language), language);
      }
      await choose(page, "browser");
      await pictures.uncheck();
      await box.uncheck();
      assert.equal(await output(page), without);
    } finally {
      await page.close();
    }
  }
);
